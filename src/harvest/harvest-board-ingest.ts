/**
 * Shared SSR-safe Harvest board ingestion helper decoupled from the WebGPU pasteboard.
 *
 * Used by `<ideogram-harvest-drawer>` ("Send to /harvest Board"), `/harvest` ("Add to Collection"
 * on virtual generation cards), and `IdeogramHarvestStore.ingestFiles()`.
 *
 * Strictly forbids importing `pasteboard-gpu-plane.ts`, `ideogram-pasteboard-stage.ts`,
 * `ideogram-harvest-store.ts`, or `fflate`.
 */
import {
  detectRasterImageMimeType,
  HARVEST_PHASE2_DEFAULTS,
  type HarvestCardStudioProvenance,
  type HarvestCollectionRecord,
  type HarvestObservationRecord,
  type HarvestProjectRecord,
  type HarvestReferenceCard,
} from '../schema/harvest-types.js';
import {
  checkStorageQuotaBeforeImport,
  emitHarvestSyncDelta,
  HARVEST_STORES,
  type HarvestBlobRecord,
  type HarvestDerivativeRecord,
  idbBatchTx,
  listHarvestProjects,
} from '../state/harvest-storage.js';
import type { Stage0RunResult } from './stage0-worker.js';

export const HARVEST_CARD_WIDTH = 240;
export const HARVEST_CARD_GAP = 24;
export const HARVEST_COLLECTION_PAD = 28;
export const HARVEST_COLLECTION_HEADER_H = 38;
export const HARVEST_DEFAULT_COLLECTION_COLS = 4;
export const MAX_DRAWER_IMAGE_BYTES = 25 * 1024 * 1024;

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function isAllowedImageUrl(imageUrl: string): boolean {
  const trimmed = imageUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('data:')) {
    return /^data:image\/(png|jpeg|jpg|webp|gif|avif|bmp)[;,]/i.test(trimmed);
  }
  if (trimmed.startsWith('blob:')) return true;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  if (typeof window !== 'undefined' && window.location?.origin) {
    try {
      const parsed = new URL(trimmed, window.location.origin);
      return parsed.origin === window.location.origin;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Validates that `imageUrl` is a `data:`, `blob:`, or same-origin URL (never following cross-origin
 * redirects), enforces a `25 MB` pre-decode byte ceiling, and validates raster magic bytes
 * (rejecting raw SVGs and corrupt payloads).
 */
export async function resolveImageUrlToValidatedBlob(
  imageUrl: string,
  signal?: AbortSignal,
): Promise<Blob> {
  if (!isAllowedImageUrl(imageUrl)) {
    throw new Error('Image URL rejected: only data:, blob:, or same-origin URLs are permitted.');
  }
  if (signal?.aborted) {
    throw new DOMException('Image load aborted.', 'AbortError');
  }

  let blob: Blob;
  if (imageUrl.startsWith('data:')) {
    // Reject oversized data URLs before base64 decoding.
    const estimatedBytes = Math.ceil((imageUrl.length * 3) / 4);
    if (estimatedBytes > MAX_DRAWER_IMAGE_BYTES + 1024) {
      throw new Error('Image payload exceeds the 25 MB limit.');
    }
    const resp = await fetch(imageUrl, { signal });
    blob = await resp.blob();
  } else if (imageUrl.startsWith('blob:')) {
    const resp = await fetch(imageUrl, { signal });
    if (!resp.ok) throw new Error(`Failed to read blob image (${resp.status}).`);
    blob = await resp.blob();
  } else {
    const resp = await fetch(imageUrl, {
      redirect: 'error',
      credentials: 'same-origin',
      signal,
    });
    if (!resp.ok) {
      throw new Error(`Failed to fetch image (${resp.status}).`);
    }
    const contentLengthHeader = resp.headers.get('content-length');
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_DRAWER_IMAGE_BYTES) {
        throw new Error('Image payload exceeds the 25 MB limit.');
      }
    }
    blob = await resp.blob();
  }

  if (blob.size <= 0 || blob.size > MAX_DRAWER_IMAGE_BYTES) {
    throw new Error(
      blob.size <= 0 ? 'Image payload is empty.' : 'Image payload exceeds the 25 MB limit.',
    );
  }

  const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
  const detectedMime = detectRasterImageMimeType(head);
  if (!detectedMime) {
    throw new Error('Unsupported or non-raster image payload (SVGs are rejected).');
  }
  return blob.type === detectedMime ? blob : new Blob([blob], { type: detectedMime });
}

export function buildDefaultHarvestProjectRecord(): HarvestProjectRecord {
  const now = new Date().toISOString();
  return {
    projectId: 'proj-default',
    name: 'Default Harvest Project',
    collections: [
      {
        collectionId: 'col-main',
        name: 'Main Collection',
        x: 60,
        y: 60,
        width: 1120,
        height: 620,
        createdAt: now,
      },
    ],
    comparedPairKeys: [],
    settings: {
      extractModelId: HARVEST_PHASE2_DEFAULTS.extractModelId,
      compareModelId: HARVEST_PHASE2_DEFAULTS.compareModelId,
      confirmModelId: HARVEST_PHASE2_DEFAULTS.confirmModelId,
    },
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Returns the most recently updated `Harvest Project` from the `boards` object store,
 * or creates and persists `proj-default` / `col-main` when empty.
 */
export async function ensureDefaultHarvestProject(): Promise<HarvestProjectRecord> {
  const projects = await listHarvestProjects();
  if (projects.length > 0) return projects[0]!;
  const created = buildDefaultHarvestProjectRecord();
  await idbBatchTx([HARVEST_STORES.boards], 'readwrite', async (tx) => {
    tx.objectStore(HARVEST_STORES.boards).put(created);
  });
  emitHarvestSyncDelta(HARVEST_STORES.boards, [created.projectId]);
  return created;
}

export interface SendSourceToHarvestBoardParams {
  readonly projectId?: string | null;
  readonly collectionId?: string | null;
  readonly title: string;
  readonly blob: Blob;
  readonly stage0Result: Stage0RunResult;
  readonly observation?: HarvestObservationRecord | null;
  readonly studioProvenance?: HarvestCardStudioProvenance;
}

export interface SendSourceToHarvestBoardResult {
  readonly projectId: string;
  readonly collectionId: string;
  readonly itemId: string;
  readonly deduplicated: boolean;
  readonly card: HarvestReferenceCard;
  readonly project: HarvestProjectRecord;
  readonly quotaWarning: boolean;
  readonly observationSaved: boolean;
}

/**
 * Atomically persists a validated raster image, Stage 0 derivatives, optional observation,
 * expanded `Collection` bounds, and `HarvestReferenceCard` in a single multi-store transaction.
 *
 * Checks for an existing `(projectId, collectionId, contentHash)` card FIRST so deduplicated
 * hits never leak `blobs.refCount`.
 */
export async function sendSourceToHarvestBoard(
  params: SendSourceToHarvestBoardParams,
): Promise<SendSourceToHarvestBoardResult> {
  const quota = await checkStorageQuotaBeforeImport(params.blob.size);
  const ensuredProject = params.projectId
    ? ((await listHarvestProjects()).find((p) => p.projectId === params.projectId) ??
      (await ensureDefaultHarvestProject()))
    : await ensureDefaultHarvestProject();

  const { report, mid1024Blob, thumb256Blob, embeddedMeta } = params.stage0Result;
  const now = new Date().toISOString();
  const contentHash = report.contentHash;
  const targetCollectionId =
    params.collectionId &&
    ensuredProject.collections.some((c) => c.collectionId === params.collectionId)
      ? params.collectionId
      : (ensuredProject.collections[0]?.collectionId ?? 'col-main');

  const proxyBlob = mid1024Blob ?? params.blob;
  const txResult = await idbBatchTx(
    [
      HARVEST_STORES.boards,
      HARVEST_STORES.items,
      HARVEST_STORES.blobs,
      HARVEST_STORES.proxies,
      HARVEST_STORES.thumbs,
      HARVEST_STORES.observations,
    ],
    'readwrite',
    async (tx) => {
      const boardsStore = tx.objectStore(HARVEST_STORES.boards);
      const itemsStore = tx.objectStore(HARVEST_STORES.items);
      const blobsStore = tx.objectStore(HARVEST_STORES.blobs);
      const proxiesStore = tx.objectStore(HARVEST_STORES.proxies);
      const thumbsStore = tx.objectStore(HARVEST_STORES.thumbs);
      const obsStore = tx.objectStore(HARVEST_STORES.observations);

      const storedProject =
        ((await idbReq(boardsStore.get(ensuredProject.projectId))) as
          | HarvestProjectRecord
          | undefined) ?? ensuredProject;

      const projectCards = (await idbReq(
        itemsStore.index('by_project').getAll(storedProject.projectId),
      )) as HarvestReferenceCard[];

      // Helper to persist an observation idempotently by jobId inside the same transaction.
      let observationSaved = false;
      const saveObsIfAbsent = async () => {
        if (!params.observation) return;
        const existingByJob = (await idbReq(
          obsStore.index('by_jobId').getAll(params.observation.jobId),
        )) as HarvestObservationRecord[];
        if (existingByJob.length === 0) {
          obsStore.put(params.observation);
          observationSaved = true;
        }
      };

      // Deduplicate BEFORE touching blobs.refCount.
      const existingCard = projectCards.find(
        (c) => c.collectionId === targetCollectionId && c.contentHash === contentHash,
      );
      if (existingCard) {
        await saveObsIfAbsent();
        return {
          deduplicated: true,
          card: existingCard,
          project: storedProject,
          boardUpdated: false,
          observationSaved,
        };
      }

      // Write / increment blobs only when inserting a new Reference Card.
      const existingBlob = (await idbReq(blobsStore.get(contentHash))) as
        | HarvestBlobRecord
        | undefined;
      if (existingBlob) {
        blobsStore.put({ ...existingBlob, refCount: existingBlob.refCount + 1 });
      } else {
        const blobRecord: HarvestBlobRecord = {
          contentHash,
          blob: params.blob,
          mimeType: report.mimeType,
          byteLength: params.blob.size,
          refCount: 1,
          pinnedByPaletteItemIds: [],
          createdAt: now,
        };
        blobsStore.put(blobRecord);
      }

      const existingProxy = (await idbReq(proxiesStore.get(contentHash))) as
        | HarvestDerivativeRecord
        | undefined;
      if (!existingProxy) {
        proxiesStore.put({
          contentHash,
          blob: proxyBlob,
          mimeType: proxyBlob.type || report.mimeType,
          width: Math.min(1024, report.normalizedWidth || 1024),
          height: Math.min(1024, report.normalizedHeight || 1024),
        } satisfies HarvestDerivativeRecord);
      }

      const existingThumb = (await idbReq(thumbsStore.get(contentHash))) as
        | HarvestDerivativeRecord
        | undefined;
      if (!existingThumb) {
        thumbsStore.put({
          contentHash,
          blob: thumb256Blob,
          mimeType: thumb256Blob.type || 'image/webp',
          width: Math.min(256, report.normalizedWidth || 256),
          height: Math.min(256, report.normalizedHeight || 256),
        } satisfies HarvestDerivativeRecord);
      }

      // Compute non-overlapping row-major placement and expand Collection bounds when needed.
      const targetCol: HarvestCollectionRecord | undefined = storedProject.collections.find(
        (c) => c.collectionId === targetCollectionId,
      );
      const colCards = projectCards.filter((c) => c.collectionId === targetCollectionId);
      const idx = colCards.length;
      const col = idx % HARVEST_DEFAULT_COLLECTION_COLS;
      const row = Math.floor(idx / HARVEST_DEFAULT_COLLECTION_COLS);
      const ratio =
        report.normalizedWidth > 0 && report.normalizedHeight > 0
          ? report.normalizedHeight / report.normalizedWidth
          : 0.75;
      const cardH = Math.max(120, Math.min(340, Math.round(HARVEST_CARD_WIDTH * ratio)));

      const baseX = (targetCol?.x ?? 60) + HARVEST_COLLECTION_PAD;
      const baseY = (targetCol?.y ?? 60) + HARVEST_COLLECTION_HEADER_H + HARVEST_COLLECTION_PAD;
      const x = baseX + col * (HARVEST_CARD_WIDTH + HARVEST_CARD_GAP);
      const y = baseY + row * (260 + HARVEST_CARD_GAP);

      const newCard: HarvestReferenceCard = {
        itemId: createId('hv'),
        projectId: storedProject.projectId,
        collectionId: targetCollectionId,
        contentHash,
        x,
        y,
        width: HARVEST_CARD_WIDTH,
        height: cardH,
        title: params.title.trim() || 'Reference Image',
        stage0Report: report,
        embeddedMeta: embeddedMeta ?? null,
        ...(params.studioProvenance ? { studioProvenance: params.studioProvenance } : {}),
        createdAt: now,
      };
      itemsStore.put(newCard);

      let nextProject = storedProject;
      let boardUpdated = false;
      if (targetCol) {
        const neededW = Math.max(
          targetCol.width,
          x + HARVEST_CARD_WIDTH + HARVEST_COLLECTION_PAD - targetCol.x,
        );
        const neededH = Math.max(
          targetCol.height,
          y + cardH + HARVEST_COLLECTION_PAD - targetCol.y,
        );
        if (neededW > targetCol.width || neededH > targetCol.height) {
          nextProject = {
            ...storedProject,
            collections: storedProject.collections.map((c) =>
              c.collectionId === targetCol.collectionId
                ? { ...c, width: neededW, height: neededH }
                : c,
            ),
            updatedAt: now,
          };
          boardsStore.put(nextProject);
          boardUpdated = true;
        }
      }

      await saveObsIfAbsent();

      return {
        deduplicated: false,
        card: newCard,
        project: nextProject,
        boardUpdated,
        observationSaved,
      };
    },
  );

  if (!txResult) {
    throw new Error('IndexedDB unavailable: could not save card to /harvest.');
  }

  if (txResult.boardUpdated) {
    emitHarvestSyncDelta(HARVEST_STORES.boards, [txResult.project.projectId]);
  }
  if (!txResult.deduplicated) {
    emitHarvestSyncDelta(HARVEST_STORES.items, [txResult.card.itemId]);
  }
  if (txResult.observationSaved && params.observation) {
    emitHarvestSyncDelta(HARVEST_STORES.observations, [params.observation.observationId]);
  }

  return {
    projectId: txResult.project.projectId,
    collectionId: targetCollectionId,
    itemId: txResult.card.itemId,
    deduplicated: txResult.deduplicated,
    card: txResult.card,
    project: txResult.project,
    quotaWarning: quota.warning,
    observationSaved: txResult.observationSaved,
  };
}
