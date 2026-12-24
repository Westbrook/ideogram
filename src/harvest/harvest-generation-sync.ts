/**
 * Shared SSR-safe background generation snapshot & cold-start reconciliation service.
 *
 * Keeps compact `GenerationSnapshotRecord` fingerprints (OKLab palette, `dHash`, `thumb_256`
 * Blob, normalized search text) inside `ideogram-harvest-v1` so `/harvest` can cross-reference
 * studio generations even after `ideogram-studio-workspace` FIFO-evicts records past 64.
 *
 * Strictly forbids importing `pasteboard-gpu-plane.ts`, `ideogram-pasteboard-stage.ts`,
 * `ideogram-harvest-store.ts`, or `fflate`.
 */
import {
  type GenerationSnapshotRecord,
  MAX_EVICTED_GENERATION_SNAPSHOTS,
} from '../schema/harvest-types.js';
import {
  deleteGenerationSnapshot,
  getGenerationSnapshot,
  listGenerationSnapshots,
  markGenerationSnapshotsEvicted,
  pruneEvictedGenerationSnapshots,
  putGenerationSnapshot,
  reconcileGenerationSnapshotEvictionFlags,
} from '../state/harvest-storage.js';
import {
  extractDraftColors,
  listStoredGenerations,
  type StoredGenerationRecord,
} from '../state/workspace-storage.js';
import { resolveImageUrlToValidatedBlob } from './harvest-board-ingest.js';
import {
  disposeIdleSharedStage0Worker,
  getSharedStage0WorkerClient,
} from './stage0-worker-client.js';

export { deleteGenerationSnapshot, markGenerationSnapshotsEvicted };

const EAGER_QUEUE_SPACING_MS = 100;
const RECONCILE_BATCH_SIZE = 4;
const RECONCILE_BATCH_DELAY_MS = 50;

let hookEnabled = true;
const eagerQueue: Array<{
  readonly record: StoredGenerationRecord;
  readonly preloadedBlob: Blob | null;
}> = [];
const queuedIds = new Set<string>();
let drainingPromise: Promise<void> | null = null;
let reconcilePromise: Promise<readonly GenerationSnapshotRecord[]> | null = null;

function normalizeSearchToken(value: string | null | undefined): string {
  if (!value) return '';
  return value.normalize('NFKC').trim().toLowerCase();
}

function delay(ms: number): Promise<void> {
  if (ms <= 0 || typeof setTimeout !== 'function') return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deriveGenerationTitle(record: StoredGenerationRecord): string {
  const fromPrompt = record.draftAtSubmission.caption.highLevelDescription.trim();
  if (fromPrompt) {
    return fromPrompt.length > 64 ? `${fromPrompt.slice(0, 61)}...` : fromPrompt;
  }
  const fromArtboard = record.provenance?.artboardTitle?.trim();
  if (fromArtboard) return fromArtboard;
  return `Generation ${record.id.slice(0, 8)}`;
}

/**
 * Builds normalized lowercase searchable text from a stored generation's prompt, style,
 * background, element descriptions/text, and provenance labels.
 */
export function buildSearchTextFromGeneration(record: StoredGenerationRecord): string {
  const caption = record.draftAtSubmission.caption;
  const parts: string[] = [
    caption.highLevelDescription,
    caption.photo,
    caption.artStyle,
    caption.aesthetics,
    caption.lighting,
    caption.medium,
    caption.background,
    record.provenance?.canvasName ?? '',
    record.provenance?.artboardTitle ?? '',
    record.sourceSurface,
  ];
  for (const el of caption.elements) {
    parts.push(el.desc, el.text);
  }
  return parts.map(normalizeSearchToken).filter(Boolean).join(' ');
}

function resolveFallbackPalette(record: StoredGenerationRecord): readonly string[] {
  const merged = new Set<string>();
  const colors: string[] = [];
  const push = (hex: string) => {
    const clean = hex.trim().toUpperCase();
    if (!clean || merged.has(clean)) return;
    merged.add(clean);
    colors.push(clean);
  };
  for (const hex of record.provenance?.colorsUsed ?? []) push(hex);
  for (const hex of extractDraftColors(record.draftAtSubmission)) push(hex);
  return colors.slice(0, 16);
}

function resolveFallbackUrl(record: StoredGenerationRecord): string | null {
  const url = record.introspection.imageUrl?.trim() ?? '';
  if (!url || url.startsWith('data:') || url.startsWith('blob:')) return null;
  return url;
}

async function buildSnapshotFromRecord(
  record: StoredGenerationRecord,
  preloadedBlob?: Blob | null,
): Promise<GenerationSnapshotRecord> {
  const title = deriveGenerationTitle(record);
  const searchText = buildSearchTextFromGeneration(record);
  const fallbackPalette = resolveFallbackPalette(record);
  const imageUrlFallback = resolveFallbackUrl(record);
  const fallbackWidth = record.introspection.width || 0;
  const fallbackHeight = record.introspection.height || 0;

  let blob: Blob | null = preloadedBlob && preloadedBlob.size > 0 ? preloadedBlob : null;
  if (!blob) {
    const candidateUrl = record.imageDataUrl ?? record.introspection.imageUrl ?? null;
    if (candidateUrl) {
      try {
        blob = await resolveImageUrlToValidatedBlob(candidateUrl);
      } catch {
        blob = null;
      }
    }
  }

  if (blob) {
    try {
      const stage0 = await getSharedStage0WorkerClient().runStage0(blob, { skipMidProxy: true });
      return {
        generationId: record.id,
        contentHash: stage0.report.contentHash,
        sourceSurface: record.sourceSurface,
        title,
        searchText,
        palette:
          stage0.report.globalPalette.length > 0 ? stage0.report.globalPalette : fallbackPalette,
        paletteSource:
          stage0.report.globalPalette.length > 0 ? 'stage0-measured' : 'authored-draft',
        dHashHex64: stage0.report.dHashHex64,
        normalizedWidth: stage0.report.normalizedWidth || fallbackWidth,
        normalizedHeight: stage0.report.normalizedHeight || fallbackHeight,
        thumbBlob: stage0.thumb256Blob,
        imageUrlFallback,
        evictedFromWorkspace: false,
        createdAt: record.createdAt,
      };
    } catch (err) {
      console.warn(
        '[harvest-generation-sync] Stage 0 failed; writing metadata-only snapshot.',
        err,
      );
    }
  }

  return {
    generationId: record.id,
    contentHash: null,
    sourceSurface: record.sourceSurface,
    title,
    searchText,
    palette: fallbackPalette,
    paletteSource: 'authored-draft',
    dHashHex64: null,
    normalizedWidth: fallbackWidth,
    normalizedHeight: fallbackHeight,
    thumbBlob: null,
    imageUrlFallback,
    evictedFromWorkspace: false,
    createdAt: record.createdAt,
  };
}

function drainEagerQueue(): Promise<void> {
  if (drainingPromise) return drainingPromise;
  drainingPromise = (async () => {
    try {
      while (eagerQueue.length > 0) {
        const next = eagerQueue.shift()!;
        queuedIds.delete(next.record.id);
        try {
          const snapshot = await buildSnapshotFromRecord(next.record, next.preloadedBlob);
          await putGenerationSnapshot(snapshot);
        } catch (err) {
          console.warn('[harvest-generation-sync] Failed to persist generation snapshot.', err);
        }
        if (eagerQueue.length > 0) {
          await delay(EAGER_QUEUE_SPACING_MS);
        }
      }
    } finally {
      drainingPromise = null;
      disposeIdleSharedStage0Worker(10_000);
    }
  })();
  return drainingPromise;
}

/**
 * Enqueues a studio generation for throttled, serialized snapshotting (`concurrency = 1`,
 * `100 ms` spacing). Safe to call fire-and-forget from `archiveGenerationToStorage()`.
 */
export function enqueueGenerationSnapshot(
  record: StoredGenerationRecord,
  preloadedBlob?: Blob | null,
): void {
  if (!hookEnabled || typeof indexedDB === 'undefined') return;
  if (queuedIds.has(record.id)) return;
  queuedIds.add(record.id);
  eagerQueue.push({ record, preloadedBlob: preloadedBlob ?? null });
  void drainEagerQueue();
}

/**
 * Cold-start reconciliation run by `/harvest` (`initialize()`). Uses an in-tab single-flight
 * promise guard to avoid duplicate runs, backfills missing live records and performs one-shot
 * visual re-hydration for live records stuck at `thumbBlob === null` in throttled batches of 4,
 * reconciles eviction flags, prunes oldest evicted snapshots past `MAX_EVICTED_GENERATION_SNAPSHOTS`,
 * and returns snapshots sorted live-first then `createdAt` descending.
 */
export function reconcileGenerationSnapshots(
  onBatchProgress?: (snapshots: readonly GenerationSnapshotRecord[]) => void,
): Promise<readonly GenerationSnapshotRecord[]> {
  if (reconcilePromise) return reconcilePromise;
  reconcilePromise = (async () => {
    try {
      if (typeof indexedDB === 'undefined') return [];
      const [liveGenerations, existingSnapshots] = await Promise.all([
        listStoredGenerations(),
        listGenerationSnapshots(),
      ]);

      const liveIds = new Set(liveGenerations.map((g) => g.id));
      const existingById = new Map(existingSnapshots.map((s) => [s.generationId, s]));

      const needsWork = liveGenerations.filter((gen) => {
        const existing = existingById.get(gen.id);
        return !existing || existing.thumbBlob === null;
      });

      for (let i = 0; i < needsWork.length; i += RECONCILE_BATCH_SIZE) {
        const batch = needsWork.slice(i, i + RECONCILE_BATCH_SIZE);
        for (const gen of batch) {
          try {
            const snap = await buildSnapshotFromRecord(gen);
            const prev = await getGenerationSnapshot(gen.id);
            if (!prev || prev.thumbBlob === null || snap.thumbBlob !== null) {
              await putGenerationSnapshot(snap);
            }
          } catch (err) {
            console.warn('[harvest-generation-sync] Reconciliation snapshot failed.', err);
          }
        }
        if (onBatchProgress) {
          onBatchProgress(await listGenerationSnapshots());
        }
        if (i + RECONCILE_BATCH_SIZE < needsWork.length) {
          await delay(RECONCILE_BATCH_DELAY_MS);
        }
      }

      await reconcileGenerationSnapshotEvictionFlags(liveIds);
      await pruneEvictedGenerationSnapshots(MAX_EVICTED_GENERATION_SNAPSHOTS);
      return await listGenerationSnapshots();
    } finally {
      reconcilePromise = null;
      disposeIdleSharedStage0Worker(10_000);
    }
  })();
  return reconcilePromise;
}

/**
 * Deterministic test hook: awaits any in-flight eager queue drain.
 */
export async function flushGenerationSnapshotQueueForTests(): Promise<void> {
  while (drainingPromise) {
    await drainingPromise;
  }
}

/**
 * Deterministic test hook: enables/disables the eager hook in unit tests.
 */
export function setGenerationSnapshotHookEnabledForTests(enabled: boolean): void {
  hookEnabled = enabled;
}
