/**
 * Signal-driven (`/harvest`) state store using `signal-polyfill`.
 *
 * Strictly SSR-safe: zero browser globals accessed at module evaluation time.
 * - Pure `Signal.Computed` transient view lenses (`Highlight` / `Filtered`, `Match all` /
 *   `Match any`, text, OKLab color ΔE, visual fingerprint OKLab + `dHash`, `This Collection` /
 *   `All Collections`) never mutate persisted `(x, y)` coordinates.
 * - Bounded client feeder (`<= 16` in-flight jobs) submits Stage 0 proxies from IndexedDB.
 * - Wave-triggered Collection `N=4` comparison waves fire when pending extractions hit `0`
 *   (or every `autoCompareWatermark = 12` cards).
 * - Immutable `observations` remain strictly isolated from mutable `entities`.
 */
import { Signal } from 'signal-polyfill';
import type {
  HarvestStageEdge,
  HarvestStageElementSelection,
  HarvestStageGroup,
  HarvestStageNode,
  PasteboardImageSource,
  PasteboardSpotlightConfig,
} from '../canvas/pasteboard-types.js';
import { canonicalPairKey, packComparisonBatches } from '../harvest/candidate-gating.js';
import { buildRawBBoxCropRecipe, evaluateCropQuality } from '../harvest/crop-quality.js';
import {
  resolveImageUrlToValidatedBlob,
  sendSourceToHarvestBoard,
} from '../harvest/harvest-board-ingest.js';
import { reconcileGenerationSnapshots } from '../harvest/harvest-generation-sync.js';
import { computeMeanMinPaletteDeltaE, hammingDistanceHex64 } from '../harvest/oklab-color.js';
import {
  createStage0WorkerClient,
  getSharedStage0WorkerClient,
  type Stage0WorkerClient,
} from '../harvest/stage0-worker-client.js';
import type { GenerationSnapshotRecord } from '../schema/harvest-types.js';
import {
  type BatchComparisonResult,
  type CandidateConfirmationResult,
  HARVEST_PHASE2_DEFAULTS,
  type HarvestCollectionRecord,
  type HarvestEntity,
  type HarvestEntityKind,
  type HarvestJobRecord,
  type HarvestObservation,
  type HarvestObservationRecord,
  type HarvestProjectRecord,
  type HarvestReferenceCard,
  SIDECAR_EQUIVALENCE_THRESHOLD,
  VISION_QUEUE_LIMITS,
  type VisionBatchSplitReason,
  type VisionJobConfigPayload,
  type VisionJobResponseEnvelope,
  type VisionQueueSnapshot,
  type VisionStatusResponse,
} from '../schema/harvest-types.js';
import { listBoxedElements } from './harvest-eval-color.js';
import {
  checkStorageQuotaBeforeImport,
  deleteCardsAndGcBlobs,
  deleteHarvestJob,
  getGenerationSnapshot,
  HARVEST_STORES,
  type HarvestDerivativeRecord,
  harvestGet,
  harvestIndexGetAll,
  harvestPut,
  listGenerationSnapshots,
  listHarvestProjects,
  putMediaBlobsWithRef,
  saveHarvestEntity,
  saveHarvestJob,
  saveObservationIfAbsentByJobId,
  subscribeHarvestSyncDeltas,
} from './harvest-storage.js';
import { listStoredGenerations } from './workspace-storage.js';

export type HarvestLensMode = 'highlight' | 'filtered';
export type HarvestLensMatchLogic = 'all' | 'any';
export type HarvestLensScope = 'collection' | 'project';

export interface HarvestFilterState {
  readonly query: string;
  readonly colorHex: string | null;
  readonly colorThreshold: number;
  readonly similarToCardId: string | null;
  readonly similarityThreshold: number;
  readonly entityId: string | null;
  readonly statusFilter: 'all' | 'extracted' | 'pending';
  readonly mode: HarvestLensMode;
  readonly matchLogic: HarvestLensMatchLogic;
  readonly scope: HarvestLensScope;
  readonly spotlightEnabled: boolean;
  readonly includeGenerations: boolean;
}

export const STUDIO_GENERATIONS_GROUP_ID = '__studio-generations__';
export const GEN_NODE_PREFIX = 'gen:';
export const GEN_THUMB_PREFIX = 'gen-thumb:';

export interface HarvestInitialBootstrap {
  readonly visionStatus?: VisionStatusResponse | null;
  readonly initialProjectId?: string;
  readonly initialItemId?: string;
}

const DEFAULT_FILTER_STATE: HarvestFilterState = Object.freeze({
  query: '',
  colorHex: null,
  colorThreshold: 0.14,
  similarToCardId: null,
  similarityThreshold: 0.35,
  entityId: null,
  statusFilter: 'all',
  mode: 'highlight',
  matchLogic: 'all',
  scope: 'project',
  spotlightEnabled: false,
  includeGenerations: false,
});

const CARD_WIDTH = 240;
const CARD_GAP = 24;
const COLLECTION_PAD = 28;
const COLLECTION_HEADER_H = 38;
const DEFAULT_COLLECTION_COLS = 4;

const ENTITY_LINK_KINDS = new Set<string>(['character', 'costume', 'location', 'text']);

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function defaultProjectRecord(): HarvestProjectRecord {
  const now = new Date().toISOString();
  const colId = 'col-main';
  return {
    projectId: 'proj-default',
    name: 'Default Harvest Project',
    collections: [
      {
        collectionId: colId,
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

function normalizeText(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}

export class IdeogramHarvestStore {
  readonly projects = new Signal.State<readonly HarvestProjectRecord[]>([]);
  readonly activeProject = new Signal.State<HarvestProjectRecord | null>(null);
  readonly activeCollectionId = new Signal.State<string | null>(null);
  readonly cards = new Signal.State<readonly HarvestReferenceCard[]>([]);
  readonly observations = new Signal.State<readonly HarvestObservationRecord[]>([]);
  readonly entities = new Signal.State<readonly HarvestEntity[]>([]);
  readonly generationSnapshots = new Signal.State<readonly GenerationSnapshotRecord[]>([]);
  readonly jobs = new Signal.State<readonly HarvestJobRecord[]>([]);
  readonly visionStatus = new Signal.State<VisionStatusResponse | null>(null);
  readonly queueSnapshot = new Signal.State<VisionQueueSnapshot | null>(null);
  readonly selectedCardIds = new Signal.State<ReadonlySet<string>>(new Set());
  readonly selectedElementRef = new Signal.State<HarvestStageElementSelection | null>(null);
  readonly filter = new Signal.State<HarvestFilterState>(DEFAULT_FILTER_STATE);
  readonly addedJustNowIds = new Signal.State<readonly string[]>([]);
  readonly alerts = new Signal.State<
    readonly {
      readonly id: string;
      readonly variant: 'warning' | 'danger' | 'neutral';
      readonly message: string;
      readonly href?: string;
      readonly linkLabel?: string;
    }[]
  >([]);
  readonly loading = new Signal.State<boolean>(false);

  #workerClient: Stage0WorkerClient | null = null;
  #pollTimer: ReturnType<typeof setTimeout> | null = null;
  #unsubscribeSync: (() => void) | null = null;
  #extractedSinceAutoCompareByCol = new Map<string, number>();
  #submittingLocalIds = new Set<string>();

  readonly imageSource: PasteboardImageSource = {
    getThumbBitmap: async (key: string) => {
      if (typeof createImageBitmap !== 'function') return null;
      if (key.startsWith(GEN_THUMB_PREFIX)) {
        const genId = key.slice(GEN_THUMB_PREFIX.length);
        const snap =
          this.generationSnapshots.get().find((s) => s.generationId === genId) ??
          (await getGenerationSnapshot(genId));
        if (!snap?.thumbBlob) return null;
        try {
          return await createImageBitmap(snap.thumbBlob);
        } catch {
          return null;
        }
      }
      const rec = await harvestGet<HarvestDerivativeRecord>(HARVEST_STORES.thumbs, key);
      if (!rec?.blob) return null;
      try {
        return await createImageBitmap(rec.blob);
      } catch {
        return null;
      }
    },
    getHiResBitmap: async (key: string) => {
      if (typeof createImageBitmap !== 'function') return null;
      if (key.startsWith(GEN_THUMB_PREFIX)) return null;
      const rec = await harvestGet<HarvestDerivativeRecord>(HARVEST_STORES.proxies, key);
      if (!rec?.blob) return null;
      try {
        return await createImageBitmap(rec.blob);
      } catch {
        return null;
      }
    },
  };

  readonly observationsByHash = new Signal.Computed<ReadonlyMap<string, HarvestObservationRecord>>(
    () => {
      const map = new Map<string, HarvestObservationRecord>();
      // Prefer newest observation per contentHash
      const sorted = [...this.observations.get()].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      );
      for (const obs of sorted) {
        if (!map.has(obs.contentHash)) map.set(obs.contentHash, obs);
      }
      return map;
    },
  );

  readonly activeEntities = new Signal.Computed<readonly HarvestEntity[]>(() =>
    this.entities.get().filter((e) => e.mergedIntoId === null),
  );

  readonly isTransientLensActive = new Signal.Computed<boolean>(() => {
    const f = this.filter.get();
    return Boolean(
      f.query.trim() ||
        f.colorHex ||
        f.similarToCardId ||
        f.entityId ||
        f.statusFilter !== 'all' ||
        f.mode === 'filtered' ||
        f.scope === 'collection',
    );
  });

  readonly spotlightConfig = new Signal.Computed<PasteboardSpotlightConfig | null>(() => {
    const f = this.filter.get();
    if (!f.spotlightEnabled || !f.colorHex) return null;
    return { targetHex: f.colorHex, threshold: f.colorThreshold };
  });

  readonly gpuIdle = new Signal.Computed<boolean>(() => {
    const snap = this.queueSnapshot.get();
    if (!snap) return true;
    const comfyActive =
      snap.daemonVram.comfyRunningCount > 0 || snap.daemonVram.comfyPendingCount > 0;
    return !snap.running && !comfyActive && snap.pausedReason !== 'yielding_to_generation';
  });

  readonly isCrossReferenceViewActive = new Signal.Computed<boolean>(
    () => this.filter.get().includeGenerations,
  );

  readonly matchedGenerationSnapshots = new Signal.Computed<readonly GenerationSnapshotRecord[]>(
    () => {
      const f = this.filter.get();
      if (!f.includeGenerations) return [];
      // Omit unimported generations when filtering by HarvestEntity cluster or extracted-only status.
      if (f.entityId || f.statusFilter === 'extracted') return [];

      const query = normalizeText(f.query);
      const similarCard = f.similarToCardId
        ? this.cards.get().find((c) => c.itemId === f.similarToCardId)
        : null;

      const results: GenerationSnapshotRecord[] = [];
      for (const snap of this.generationSnapshots.get()) {
        const ruleResults: boolean[] = [];
        if (query) {
          ruleResults.push(
            snap.searchText.includes(query) || normalizeText(snap.title).includes(query),
          );
        }
        if (f.colorHex) {
          const dist = computeMeanMinPaletteDeltaE(snap.palette, [f.colorHex]);
          ruleResults.push(dist !== null && dist <= f.colorThreshold);
        }
        if (similarCard) {
          // Fall back to OKLab palette distance only when dHashHex64 is null.
          const palDist = computeMeanMinPaletteDeltaE(
            snap.palette,
            similarCard.stage0Report.globalPalette,
          );
          const palSim = palDist !== null ? Math.max(0, 1 - palDist / 0.5) : 0;
          const dhashDist =
            snap.dHashHex64 && similarCard.stage0Report.dHashHex64
              ? hammingDistanceHex64(snap.dHashHex64, similarCard.stage0Report.dHashHex64)
              : null;
          const score = dhashDist !== null ? 0.5 * (1 - dhashDist / 64) + 0.5 * palSim : palSim;
          ruleResults.push(score >= 1 - f.similarityThreshold);
        }
        const matched =
          ruleResults.length === 0
            ? true
            : f.matchLogic === 'all'
              ? ruleResults.every(Boolean)
              : ruleResults.some(Boolean);
        if (matched) results.push(snap);
      }
      return results.sort((a, b) => {
        if (a.evictedFromWorkspace !== b.evictedFromWorkspace) {
          return a.evictedFromWorkspace ? 1 : -1;
        }
        return b.createdAt.localeCompare(a.createdAt);
      });
    },
  );

  readonly selectedGenerationSnapshot = new Signal.Computed<GenerationSnapshotRecord | null>(() => {
    const selected = this.selectedCardIds.get();
    if (selected.size !== 1) return null;
    const [first] = selected;
    if (!first || !first.startsWith(GEN_NODE_PREFIX)) return null;
    const genId = first.slice(GEN_NODE_PREFIX.length);
    return this.generationSnapshots.get().find((s) => s.generationId === genId) ?? null;
  });

  readonly projectedGroups = new Signal.Computed<readonly HarvestStageGroup[]>(() => {
    const proj = this.activeProject.get();
    const f = this.filter.get();
    if (!proj) return [];
    const baseGroups: HarvestStageGroup[] =
      f.mode === 'filtered' && this.isTransientLensActive.get()
        ? []
        : (f.scope === 'collection' && this.activeCollectionId.get()
            ? proj.collections.filter((c) => c.collectionId === this.activeCollectionId.get())
            : proj.collections
          ).map((col) => ({
            id: col.collectionId,
            title: col.name,
            x: col.x,
            y: col.y,
            width: col.width,
            height: col.height,
            accentColor: col.accentToken,
          }));

    const matchedGens = this.matchedGenerationSnapshots.get();
    if (f.includeGenerations && matchedGens.length > 0) {
      const maxCols = 5;
      const cap = Math.min(64, Math.max(0, 320 - this.cards.get().length));
      const shownCount = Math.min(matchedGens.length, cap);
      if (shownCount > 0) {
        let maxCollectionBottom = 60;
        for (const g of baseGroups) {
          maxCollectionBottom = Math.max(maxCollectionBottom, g.y + g.height);
        }
        let maxVisibleCardBottom = 60;
        for (const c of this.cards.get()) {
          maxVisibleCardBottom = Math.max(maxVisibleCardBottom, c.y + c.height);
        }
        const rows = Math.ceil(shownCount / maxCols);
        const cols = Math.min(shownCount, maxCols);
        const width = COLLECTION_PAD * 2 + cols * CARD_WIDTH + Math.max(0, cols - 1) * CARD_GAP;
        const height =
          COLLECTION_HEADER_H + COLLECTION_PAD * 2 + rows * 240 + Math.max(0, rows - 1) * CARD_GAP;
        const title =
          shownCount < matchedGens.length
            ? `Studio Generations (${shownCount} of ${matchedGens.length} — refine filter)`
            : `Studio Generations (${shownCount})`;
        baseGroups.push({
          id: STUDIO_GENERATIONS_GROUP_ID,
          title,
          x: 60,
          y: Math.max(maxCollectionBottom, maxVisibleCardBottom, 60) + 80,
          width,
          height,
          virtual: true,
        });
      }
    }
    return baseGroups;
  });

  readonly projectedNodes = new Signal.Computed<readonly HarvestStageNode[]>(() => {
    const allCards = this.cards.get();
    const obsMap = this.observationsByHash.get();
    const f = this.filter.get();
    const activeColId = this.activeCollectionId.get();
    const selEl = this.selectedElementRef.get();
    const entitiesList = this.activeEntities.get();

    const scopedCards =
      f.scope === 'collection' && activeColId
        ? allCards.filter((c) => c.collectionId === activeColId)
        : allCards;

    const queryNorm = normalizeText(f.query);
    const similarCard = f.similarToCardId
      ? (allCards.find((c) => c.itemId === f.similarToCardId) ?? null)
      : null;
    const targetEntity = f.entityId
      ? (entitiesList.find((e) => e.entityId === f.entityId) ?? null)
      : null;
    const targetEntityHashes = targetEntity
      ? new Set(targetEntity.memberRefs.map((m) => m.contentHash))
      : null;

    const hasRules =
      Boolean(queryNorm) ||
      Boolean(f.colorHex) ||
      Boolean(similarCard) ||
      Boolean(targetEntityHashes) ||
      f.statusFilter !== 'all';

    const evaluateCard = (
      card: HarvestReferenceCard,
    ): { matched: boolean; matchedCount: number; ruleCount: number; spotlightScore: number } => {
      const obsRec = obsMap.get(card.contentHash) ?? null;
      let ruleCount = 0;
      let matchedCount = 0;
      let spotlightScore = 1;

      if (queryNorm) {
        ruleCount += 1;
        const sidecar = obsRec?.observation.sidecar;
        const haystack = [
          card.title,
          obsRec?.observation.captionPayload &&
          'high_level_description' in obsRec.observation.captionPayload
            ? obsRec.observation.captionPayload.high_level_description
            : '',
          ...(sidecar?.characters ?? []),
          ...(sidecar?.costumes ?? []),
          ...(sidecar?.locations ?? []),
          sidecar?.timeOfDay ?? '',
          sidecar?.season ?? '',
          sidecar?.composition ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (haystack.includes(queryNorm)) matchedCount += 1;
      }

      if (f.colorHex) {
        ruleCount += 1;
        const deltaE = computeMeanMinPaletteDeltaE(card.stage0Report.globalPalette, [f.colorHex]);
        if (deltaE !== null) {
          spotlightScore = Math.max(
            0,
            Math.min(1, 1 - deltaE / Math.max(0.05, f.colorThreshold * 1.4)),
          );
          if (deltaE <= f.colorThreshold) matchedCount += 1;
        } else {
          spotlightScore = 0;
        }
      }

      if (similarCard) {
        ruleCount += 1;
        const deltaE = computeMeanMinPaletteDeltaE(
          card.stage0Report.globalPalette,
          similarCard.stage0Report.globalPalette,
        );
        const colorDist = deltaE === null ? 1 : Math.min(1, deltaE / 0.25);
        const hashDist =
          hammingDistanceHex64(card.stage0Report.dHashHex64, similarCard.stage0Report.dHashHex64) /
          64;
        const visualDist = 0.5 * colorDist + 0.5 * hashDist;
        if (visualDist <= f.similarityThreshold) matchedCount += 1;
      }

      if (targetEntityHashes) {
        ruleCount += 1;
        if (targetEntityHashes.has(card.contentHash)) matchedCount += 1;
      }

      if (f.statusFilter !== 'all') {
        ruleCount += 1;
        const extracted = Boolean(obsRec);
        if (f.statusFilter === 'extracted' ? extracted : !extracted) {
          matchedCount += 1;
        }
      }

      if (ruleCount === 0) {
        return { matched: true, matchedCount: 0, ruleCount: 0, spotlightScore };
      }
      const matched = f.matchLogic === 'all' ? matchedCount === ruleCount : matchedCount > 0;
      return { matched, matchedCount, ruleCount, spotlightScore };
    };

    const evaluated = scopedCards.map((card) => ({ card, eval: evaluateCard(card) }));
    const visible =
      f.mode === 'filtered' && hasRules ? evaluated.filter((item) => item.eval.matched) : evaluated;

    const cardNodes: HarvestStageNode[] = visible.map(({ card, eval: ev }, index) => {
      const obsRec = obsMap.get(card.contentHash) ?? null;
      const boxed = obsRec ? listBoxedElements(obsRec.observation) : [];
      const payload = obsRec?.observation.captionPayload;
      const elements =
        payload && 'compositional_deconstruction' in payload
          ? (payload.compositional_deconstruction?.elements ?? [])
          : [];

      const overlayBoxes = boxed.map(({ elementIndex, bbox }) => {
        const el = elements[elementIndex];
        return {
          elementIndex,
          bbox,
          type: (el?.type ?? 'obj') as 'obj' | 'text',
          label: (el?.type === 'text' ? el.text : el?.desc) ?? `Element ${elementIndex + 1}`,
          color: el?.type === 'text' ? '#10b981' : '#38bdf8',
          selected: selEl?.cardId === card.itemId && selEl.elementIndex === elementIndex,
        };
      });

      let x = card.x;
      let y = card.y;
      if (f.mode === 'filtered' && hasRules) {
        const col = index % 5;
        const row = Math.floor(index / 5);
        x = 60 + col * (CARD_WIDTH + CARD_GAP);
        y = 60 + row * (CARD_WIDTH + CARD_GAP + 28);
      }

      return {
        id: card.itemId,
        groupId: card.collectionId,
        x,
        y,
        width: card.width,
        height: card.height,
        imageKey: card.contentHash,
        title: card.title,
        statusLabel: obsRec ? 'Extracted' : 'Stage 0 only',
        aspectRatio:
          card.stage0Report.normalizedHeight > 0
            ? card.stage0Report.normalizedWidth / card.stage0Report.normalizedHeight
            : 1,
        opacity: f.mode === 'highlight' && hasRules && !ev.matched ? 0.22 : 1,
        spotlightScore: ev.spotlightScore,
        matchBadge: hasRules && ev.ruleCount > 1 ? `${ev.matchedCount}/${ev.ruleCount}` : undefined,
        palette: card.stage0Report.globalPalette,
        overlayBoxes,
      };
    });

    const genGroup = this.projectedGroups.get().find((g) => g.id === STUDIO_GENERATIONS_GROUP_ID);
    const matchedGens = this.matchedGenerationSnapshots.get();
    if (!genGroup || matchedGens.length === 0) return cardNodes;

    const cap = Math.min(64, Math.max(0, 320 - this.cards.get().length));
    const genNodes: HarvestStageNode[] = matchedGens.slice(0, cap).map((snap, idx) => {
      const col = idx % 5;
      const row = Math.floor(idx / 5);
      const ratio =
        snap.normalizedWidth > 0 && snap.normalizedHeight > 0
          ? snap.normalizedHeight / snap.normalizedWidth
          : 0.75;
      const height = Math.max(120, Math.min(240, Math.round(CARD_WIDTH * ratio)));
      return {
        id: `${GEN_NODE_PREFIX}${snap.generationId}`,
        groupId: STUDIO_GENERATIONS_GROUP_ID,
        x: genGroup.x + COLLECTION_PAD + col * (CARD_WIDTH + CARD_GAP),
        y: genGroup.y + COLLECTION_HEADER_H + COLLECTION_PAD + row * (240 + CARD_GAP),
        width: CARD_WIDTH,
        height,
        imageKey: `${GEN_THUMB_PREFIX}${snap.generationId}`,
        title: snap.title,
        statusLabel: snap.evictedFromWorkspace ? 'Evicted snapshot' : 'Studio generation',
        aspectRatio: snap.normalizedHeight > 0 ? snap.normalizedWidth / snap.normalizedHeight : 1,
        opacity: 1,
        spotlightScore: 0,
        palette: snap.palette,
        overlayBoxes: [],
        readonly: true,
        nodeKind: 'generation',
        generationId: snap.generationId,
        evicted: snap.evictedFromWorkspace,
      };
    });

    return [...cardNodes, ...genNodes];
  });

  readonly projectedEdges = new Signal.Computed<readonly HarvestStageEdge[]>(() => {
    const visibleIds = new Set(this.projectedNodes.get().map((n) => n.id));
    const edges: HarvestStageEdge[] = [];
    for (const entity of this.activeEntities.get()) {
      if (entity.status === 'rejected') continue;
      const memberItemIds = entity.memberRefs
        .map((m) => m.itemId)
        .filter((id) => visibleIds.has(id));
      const uniqueIds = [...new Set(memberItemIds)];
      for (let i = 0; i < uniqueIds.length - 1; i += 1) {
        const fromNodeId = uniqueIds[i]!;
        const toNodeId = uniqueIds[i + 1]!;
        edges.push({
          id: `${entity.entityId}:${fromNodeId}:${toNodeId}`,
          fromNodeId,
          toNodeId,
          color: entity.status === 'confirmed' ? '#10b981' : '#f59e0b',
          dashed: entity.status !== 'confirmed',
        });
      }
    }
    return edges;
  });

  constructor(bootstrap?: HarvestInitialBootstrap) {
    if (bootstrap?.visionStatus) {
      this.visionStatus.set(bootstrap.visionStatus);
    }
  }

  #getWorkerClient(): Stage0WorkerClient {
    if (!this.#workerClient) {
      this.#workerClient = createStage0WorkerClient();
    }
    return this.#workerClient;
  }

  pushAlert(
    variant: 'warning' | 'danger' | 'neutral',
    message: string,
    link?: { readonly href: string; readonly label?: string },
  ): void {
    const id = createId('alert');
    this.alerts.set([
      ...this.alerts.get(),
      {
        id,
        variant,
        message,
        ...(link?.href ? { href: link.href } : {}),
        ...(link?.label ? { linkLabel: link.label } : {}),
      },
    ]);
  }

  dismissAlert(id: string): void {
    this.alerts.set(this.alerts.get().filter((a) => a.id !== id));
  }

  async initialize(bootstrap?: HarvestInitialBootstrap): Promise<void> {
    this.loading.set(true);
    try {
      let existingProjects = await listHarvestProjects();
      if (existingProjects.length === 0) {
        const def = defaultProjectRecord();
        await harvestPut(HARVEST_STORES.boards, def, def.projectId);
        existingProjects = [def];
      }
      this.projects.set(existingProjects);

      const urlParams =
        typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const wantedProjectId =
        bootstrap?.initialProjectId ??
        urlParams?.get('projectId') ??
        existingProjects[0]!.projectId;
      const wantedItemId = bootstrap?.initialItemId ?? urlParams?.get('itemId') ?? null;

      const active =
        existingProjects.find((p) => p.projectId === wantedProjectId) ?? existingProjects[0]!;
      await this.selectProject(active.projectId);

      if (wantedItemId && this.cards.get().some((c) => c.itemId === wantedItemId)) {
        this.selectedCardIds.set(new Set([wantedItemId]));
      }

      if (!this.#unsubscribeSync) {
        this.#unsubscribeSync = subscribeHarvestSyncDeltas((delta) => {
          const proj = this.activeProject.get();
          if (delta.store === HARVEST_STORES.boards) {
            void listHarvestProjects().then((all) => {
              this.projects.set(all);
              if (proj) {
                const updated = all.find((p) => p.projectId === proj.projectId);
                if (updated) this.activeProject.set(updated);
              }
            });
            return;
          }
          if (delta.store === HARVEST_STORES.generationSnapshots) {
            void listGenerationSnapshots().then((snaps) => {
              this.generationSnapshots.set(snaps);
            });
            return;
          }
          if (!proj) return;
          if (
            delta.store === HARVEST_STORES.items ||
            delta.store === HARVEST_STORES.observations ||
            delta.store === HARVEST_STORES.entities ||
            delta.store === HARVEST_STORES.jobs
          ) {
            void this.reloadActiveProjectData(proj.projectId);
          }
        });
      }

      // Single-owner cold-start snapshot load + reconciliation (no duplicate 'generations' broadcast loop).
      void listGenerationSnapshots().then((snaps) => {
        this.generationSnapshots.set(snaps);
        return reconcileGenerationSnapshots((progress) => {
          this.generationSnapshots.set(progress);
        }).then((finalSnaps) => {
          this.generationSnapshots.set(finalSnaps);
        });
      });

      await this.refreshVisionStatus();
      await this.pollQueueAndReplay();
      await this.#pumpClientFeeder();
    } finally {
      this.loading.set(false);
    }
  }

  dispose(): void {
    if (this.#pollTimer) {
      clearTimeout(this.#pollTimer);
      this.#pollTimer = null;
    }
    this.#unsubscribeSync?.();
    this.#unsubscribeSync = null;
    this.#workerClient?.dispose();
    this.#workerClient = null;
  }

  async selectProject(projectId: string): Promise<void> {
    const project = await harvestGet<HarvestProjectRecord>(HARVEST_STORES.boards, projectId);
    if (!project) return;
    this.activeProject.set(project);
    this.activeCollectionId.set(project.collections[0]?.collectionId ?? null);
    this.selectedCardIds.set(new Set());
    this.selectedElementRef.set(null);
    await this.reloadActiveProjectData(projectId);
  }

  async reloadActiveProjectData(projectId: string): Promise<void> {
    const [cards, entities, jobs] = await Promise.all([
      harvestIndexGetAll<HarvestReferenceCard>(HARVEST_STORES.items, 'by_project', projectId),
      harvestIndexGetAll<HarvestEntity>(HARVEST_STORES.entities, 'by_project', projectId),
      harvestIndexGetAll<HarvestJobRecord>(HARVEST_STORES.jobs, 'by_project', projectId),
    ]);
    this.cards.set(cards);
    this.entities.set(entities);
    this.jobs.set([...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));

    const hashes = new Set(cards.map((c) => c.contentHash));
    const obsRecords: HarvestObservationRecord[] = [];
    for (const hash of hashes) {
      const list = await harvestIndexGetAll<HarvestObservationRecord>(
        HARVEST_STORES.observations,
        'by_hash',
        hash,
      );
      obsRecords.push(...list);
    }
    this.observations.set(obsRecords);
  }

  async createProject(name: string): Promise<void> {
    const now = new Date().toISOString();
    const colId = createId('col');
    const project: HarvestProjectRecord = {
      projectId: createId('proj'),
      name: name.trim() || 'Untitled Harvest Project',
      collections: [
        {
          collectionId: colId,
          name: 'Collection 1',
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
    await harvestPut(HARVEST_STORES.boards, project, project.projectId);
    this.projects.set([project, ...this.projects.get()]);
    await this.selectProject(project.projectId);
  }

  async createCollection(name: string): Promise<void> {
    const proj = this.activeProject.get();
    if (!proj) return;
    const lastCol = proj.collections[proj.collections.length - 1];
    const col: HarvestCollectionRecord = {
      collectionId: createId('col'),
      name: name.trim() || `Collection ${proj.collections.length + 1}`,
      x: lastCol ? lastCol.x + lastCol.width + 80 : 60,
      y: lastCol ? lastCol.y : 60,
      width: 1120,
      height: 620,
      createdAt: new Date().toISOString(),
    };
    const updated: HarvestProjectRecord = {
      ...proj,
      collections: [...proj.collections, col],
      updatedAt: new Date().toISOString(),
    };
    await harvestPut(HARVEST_STORES.boards, updated, updated.projectId);
    this.activeProject.set(updated);
    this.activeCollectionId.set(col.collectionId);
  }

  setFilter(patch: Partial<HarvestFilterState>): void {
    this.filter.set({ ...this.filter.get(), ...patch });
  }

  resetFilters(): void {
    this.filter.set(DEFAULT_FILTER_STATE);
    this.addedJustNowIds.set([]);
  }

  async moveCards(
    moves: readonly { readonly id: string; readonly x: number; readonly y: number }[],
  ): Promise<void> {
    if (moves.length === 0) return;
    const moveMap = new Map(moves.map((m) => [m.id, m]));
    const nextCards: HarvestReferenceCard[] = [];
    for (const card of this.cards.get()) {
      const m = moveMap.get(card.itemId);
      if (m) {
        const updated = { ...card, x: m.x, y: m.y };
        nextCards.push(updated);
        void harvestPut(HARVEST_STORES.items, updated, updated.itemId);
      } else {
        nextCards.push(card);
      }
    }
    this.cards.set(nextCards);
  }

  async deleteSelectedCards(): Promise<void> {
    const ids = [...this.selectedCardIds.get()].filter((id) => !id.startsWith(GEN_NODE_PREFIX));
    if (ids.length === 0) return;
    await deleteCardsAndGcBlobs(ids);
    this.selectedCardIds.set(new Set());
    this.selectedElementRef.set(null);
    const proj = this.activeProject.get();
    if (proj) await this.reloadActiveProjectData(proj.projectId);
  }

  /**
   * Imports a virtual studio generation snapshot onto the active Harvest Project + Collection
   * using the 4-tier recovery cascade:
   * 1) `HARVEST_STORES.blobs[snap.contentHash]`
   * 2) live `StoredGenerationRecord` (`imageDataUrl` / `imageUrl`)
   * 3) same-origin `snap.imageUrlFallback`
   * 4) `snap.thumbBlob` (low-res warning; suppresses automatic VLM enqueue)
   */
  async importGenerationSnapshotToActiveCollection(generationId: string): Promise<void> {
    const proj = this.activeProject.get();
    if (!proj) return;
    const snap =
      this.generationSnapshots.get().find((s) => s.generationId === generationId) ??
      (await getGenerationSnapshot(generationId));
    if (!snap) return;

    let resolvedBlob: Blob | null = null;
    let usedLowResThumb = false;

    if (snap.contentHash) {
      const storedBlob = await harvestGet<{ readonly blob?: Blob }>(
        HARVEST_STORES.blobs,
        snap.contentHash,
      );
      if (storedBlob?.blob) resolvedBlob = storedBlob.blob;
    }

    if (!resolvedBlob && !snap.evictedFromWorkspace) {
      try {
        const live = (await listStoredGenerations()).find((g) => g.id === generationId);
        const liveUrl = live?.imageDataUrl || live?.introspection.imageUrl || null;
        if (liveUrl) resolvedBlob = await resolveImageUrlToValidatedBlob(liveUrl);
      } catch {
        resolvedBlob = null;
      }
    }

    if (!resolvedBlob && snap.imageUrlFallback) {
      try {
        resolvedBlob = await resolveImageUrlToValidatedBlob(snap.imageUrlFallback);
      } catch {
        resolvedBlob = null;
      }
    }

    if (!resolvedBlob && snap.thumbBlob) {
      resolvedBlob = snap.thumbBlob;
      usedLowResThumb = true;
    }

    if (!resolvedBlob) {
      this.pushAlert('warning', 'Source image unavailable offline for this generation snapshot.');
      return;
    }

    const stage0 = await getSharedStage0WorkerClient().runStage0(resolvedBlob);
    const res = await sendSourceToHarvestBoard({
      projectId: proj.projectId,
      collectionId: this.activeCollectionId.get() ?? proj.collections[0]?.collectionId ?? null,
      title: snap.title,
      blob: resolvedBlob,
      stage0Result: stage0,
      studioProvenance: {
        surface: snap.sourceSurface,
        generationId: snap.generationId,
      },
    });

    await this.reloadActiveProjectData(res.projectId);
    this.selectedCardIds.set(new Set([res.itemId]));
    if (usedLowResThumb) {
      this.pushAlert(
        'warning',
        'Imported using 256 px cached thumbnail (original evicted). Automatic Vision Pass was skipped.',
      );
    }
  }

  async ingestFiles(files: readonly File[]): Promise<void> {
    const proj = this.activeProject.get();
    if (!proj || files.length === 0) return;

    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    const quota = await checkStorageQuotaBeforeImport(totalBytes);
    if (quota.warning) {
      this.pushAlert(
        'warning',
        `Browser storage is at ${Math.round(quota.projectedRatio * 100)}% of quota. Back up this project via Folder Sync or .harvest.zip.`,
      );
    }

    const colId = this.activeCollectionId.get() ?? proj.collections[0]?.collectionId ?? null;
    const worker = this.#getWorkerClient();
    const existingCards = [...this.cards.get()];
    const existingHashes = new Set(existingCards.map((c) => c.contentHash));
    const newlyAddedIds: string[] = [];
    const newCardsNeedingExtract: HarvestReferenceCard[] = [];

    let updatedProject = proj;

    for (const file of files) {
      try {
        const stage0 = await worker.runStage0(file);
        const { report, mid1024Blob, thumb256Blob, embeddedMeta } = stage0;
        const alreadyPresent = existingHashes.has(report.contentHash);

        const proxyBlob = mid1024Blob ?? file;
        await putMediaBlobsWithRef({
          contentHash: report.contentHash,
          originalBlob: file,
          mimeType: report.mimeType,
          proxyBlob,
          proxyMimeType: proxyBlob.type || 'image/webp',
          proxyWidth: Math.min(1024, report.normalizedWidth),
          proxyHeight: Math.min(1024, report.normalizedHeight),
          thumbBlob: thumb256Blob,
          thumbMimeType: thumb256Blob.type || 'image/webp',
          thumbWidth: Math.min(256, report.normalizedWidth),
          thumbHeight: Math.min(256, report.normalizedHeight),
        });

        // Compute row-major slot inside active Collection
        const col = updatedProject.collections.find((c) => c.collectionId === colId);
        const colCards = existingCards.filter((c) => c.collectionId === colId);
        const slotIndex = colCards.length;
        const gridCol = slotIndex % DEFAULT_COLLECTION_COLS;
        const gridRow = Math.floor(slotIndex / DEFAULT_COLLECTION_COLS);
        const aspect =
          report.normalizedHeight > 0 ? report.normalizedWidth / report.normalizedHeight : 1;
        const width = CARD_WIDTH;
        const height = Math.max(120, Math.min(340, Math.round(CARD_WIDTH / aspect)));
        const x = (col?.x ?? 60) + COLLECTION_PAD + gridCol * (CARD_WIDTH + CARD_GAP);
        const y =
          (col?.y ?? 60) +
          COLLECTION_HEADER_H +
          COLLECTION_PAD +
          gridRow * (CARD_WIDTH + CARD_GAP + 28);

        if (col) {
          const neededW = x + width + COLLECTION_PAD - col.x;
          const neededH = y + height + COLLECTION_PAD - col.y;
          if (neededW > col.width || neededH > col.height) {
            updatedProject = {
              ...updatedProject,
              collections: updatedProject.collections.map((c) =>
                c.collectionId === col.collectionId
                  ? { ...c, width: Math.max(c.width, neededW), height: Math.max(c.height, neededH) }
                  : c,
              ),
              updatedAt: new Date().toISOString(),
            };
          }
        }

        const card: HarvestReferenceCard = {
          itemId: createId('card'),
          projectId: updatedProject.projectId,
          collectionId: colId,
          contentHash: report.contentHash,
          x,
          y,
          width,
          height,
          title: file.name.replace(/\.[^.]+$/, '') || 'Untitled Card',
          stage0Report: report,
          embeddedMeta,
          createdAt: new Date().toISOString(),
        };
        await harvestPut(HARVEST_STORES.items, card, card.itemId);
        existingCards.push(card);
        existingHashes.add(card.contentHash);
        newlyAddedIds.push(card.itemId);

        if (!alreadyPresent && !this.observationsByHash.get().has(card.contentHash)) {
          newCardsNeedingExtract.push(card);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.pushAlert('danger', `Skipped '${file.name}': ${msg}`);
      }
    }

    if (updatedProject !== proj) {
      await harvestPut(HARVEST_STORES.boards, updatedProject, updatedProject.projectId);
      this.activeProject.set(updatedProject);
    }
    this.cards.set(existingCards);

    if (this.isTransientLensActive.get() && newlyAddedIds.length > 0) {
      this.addedJustNowIds.set([...this.addedJustNowIds.get(), ...newlyAddedIds]);
    }

    if (newCardsNeedingExtract.length > 0) {
      await this.enqueueExtractions(newCardsNeedingExtract);
    }
  }

  async enqueueExtractions(cards: readonly HarvestReferenceCard[]): Promise<void> {
    const proj = this.activeProject.get();
    if (!proj) return;
    const now = new Date().toISOString();
    const newJobs: HarvestJobRecord[] = cards.map((card) => ({
      jobId: createId('pending'),
      projectId: proj.projectId,
      collectionId: card.collectionId,
      operation: 'extract',
      provider: 'ollama-chat',
      modelId: proj.settings.extractModelId,
      itemIds: [card.itemId],
      contentHashes: [card.contentHash],
      batchReason: 'initial',
      phase: 'queued',
      elapsedMs: 0,
      bisectCount: 0,
      acknowledged: false,
      createdAt: now,
    }));
    for (const job of newJobs) {
      await saveHarvestJob(job);
    }
    this.jobs.set([...newJobs, ...this.jobs.get()]);
    await this.#pumpClientFeeder();
  }

  async refreshVisionStatus(): Promise<void> {
    if (typeof fetch !== 'function') return;
    try {
      const res = await fetch('/api/vision/status');
      if (res.ok) {
        this.visionStatus.set((await res.json()) as VisionStatusResponse);
      }
    } catch {
      // Offline / unreachable
    }
  }

  async #pumpClientFeeder(): Promise<void> {
    const status = this.visionStatus.get();
    if (status && !status.asyncQueueSupported) return;

    const currentJobs = this.jobs.get();
    const activeCount =
      currentJobs.filter(
        (j) =>
          !j.jobId.startsWith('pending-') &&
          (j.phase === 'queued' ||
            j.phase === 'loading_weights' ||
            j.phase === 'generating_tokens' ||
            j.phase === 'bisect_retry'),
      ).length + this.#submittingLocalIds.size;

    const slots = HARVEST_PHASE2_DEFAULTS.maxClientInFlightJobs - activeCount;
    if (slots <= 0) return;

    const waitingLocal = currentJobs
      .filter(
        (j) =>
          j.jobId.startsWith('pending-') &&
          j.phase === 'queued' &&
          !this.#submittingLocalIds.has(j.jobId),
      )
      .slice(0, slots);
    if (waitingLocal.length === 0) return;

    for (const localJob of waitingLocal) {
      await this.#submitLocalJob(localJob);
    }
    this.#schedulePoll();
  }

  async #submitLocalJob(localJob: HarvestJobRecord): Promise<void> {
    const proj = this.activeProject.get();
    if (!proj || this.#submittingLocalIds.has(localJob.jobId)) return;
    this.#submittingLocalIds.add(localJob.jobId);
    const failLocalJob = async (message: string): Promise<void> => {
      const failed: HarvestJobRecord = {
        ...localJob,
        phase: 'failed',
        errorMessage: message,
        completedAt: new Date().toISOString(),
      };
      await saveHarvestJob(failed);
      this.jobs.set(this.jobs.get().map((j) => (j.jobId === localJob.jobId ? failed : j)));
    };
    try {
      const runId = `harvest-board:${proj.projectId}`;
      const formData = new FormData();

      if (localJob.operation === 'extract') {
        const hash = localJob.contentHashes[0];
        const card = this.cards.get().find((c) => c.contentHash === hash);
        const proxy = hash
          ? await harvestGet<HarvestDerivativeRecord>(HARVEST_STORES.proxies, hash)
          : null;
        if (!hash || !card || !proxy?.blob) {
          await failLocalJob('Missing reference card or proxy image for extraction.');
          return;
        }

        const config: VisionJobConfigPayload = {
          operation: 'extract',
          provider: 'ollama-chat',
          modelId: localJob.modelId,
          contentHash: hash,
          width: proxy.width,
          height: proxy.height,
          promptVersion: HARVEST_PHASE2_DEFAULTS.extractPromptVersion,
          measuredPalette: card.stage0Report.globalPalette,
          runId,
          batchReason: localJob.batchReason,
          allowFallback: false,
        };
        formData.set('config', JSON.stringify(config));
        formData.append('image', proxy.blob, `${hash}.webp`);
      } else if (localJob.operation === 'compare') {
        const worker = this.#getWorkerClient();
        const imageIds: string[] = [];
        const imageLabels: string[] = [];
        for (let i = 0; i < localJob.contentHashes.length; i += 1) {
          const hash = localJob.contentHashes[i]!;
          const proxy = await harvestGet<HarvestDerivativeRecord>(HARVEST_STORES.proxies, hash);
          if (!proxy?.blob) continue;
          const label = `[IMG_${i + 1}]`;
          const labeled = await worker.renderLabeledComparisonThumb(proxy.blob, label, 512);
          imageIds.push(hash);
          imageLabels.push(label);
          formData.append('images', labeled, `compare-${i + 1}.webp`);
        }
        if (imageIds.length < 2) {
          await failLocalJob('Fewer than 2 proxy images available for comparison.');
          return;
        }
        const config: VisionJobConfigPayload = {
          operation: 'compare',
          provider: 'ollama-chat',
          modelId: localJob.modelId,
          promptVersion: HARVEST_PHASE2_DEFAULTS.comparePromptVersion,
          imageIds,
          imageLabels,
          runId,
          batchReason: localJob.batchReason,
          allowFallback: false,
        };
        formData.set('config', JSON.stringify(config));
      } else {
        const entity = localJob.entityId
          ? this.entities.get().find((e) => e.entityId === localJob.entityId)
          : null;
        if (!entity) {
          await failLocalJob('Target entity no longer exists for confirmation.');
          return;
        }
        const confirmItems: {
          pairId: string;
          imageId: string;
          queryLabel: string;
          kind: 'character' | 'costume' | 'location' | 'text';
          imageIndex: number;
        }[] = [];
        const kind = ENTITY_LINK_KINDS.has(entity.kind)
          ? (entity.kind as 'character' | 'costume' | 'location' | 'text')
          : 'character';

        const uniqueHashes = [...new Set(localJob.contentHashes)].slice(
          0,
          VISION_QUEUE_LIMITS.maxConfirmFiles,
        );
        for (let i = 0; i < uniqueHashes.length; i += 1) {
          const hash = uniqueHashes[i]!;
          const proxy = await harvestGet<HarvestDerivativeRecord>(HARVEST_STORES.proxies, hash);
          if (!proxy?.blob) continue;
          formData.append('images', proxy.blob, `confirm-${i}.webp`);
          confirmItems.push({
            pairId: `${entity.entityId}::${hash}`,
            imageId: hash,
            queryLabel: entity.visualDescriptor || entity.canonicalName,
            kind,
            imageIndex: i,
          });
        }
        if (confirmItems.length === 0) {
          await failLocalJob('No proxy images available for entity confirmation.');
          return;
        }
        const config: VisionJobConfigPayload = {
          operation: 'confirm',
          provider: 'ollama-systemone',
          modelId: localJob.modelId,
          confirmItems,
          runId,
          batchReason: localJob.batchReason,
          allowFallback: false,
        };
        formData.set('config', JSON.stringify(config));
      }

      const res = await fetch('/api/vision/jobs', { method: 'POST', body: formData });
      if (!res.ok) {
        const text = await res.text();
        await failLocalJob(`HTTP ${res.status}: ${text.slice(0, 160)}`);
        return;
      }
      const data = (await res.json()) as { readonly jobId: string };
      const submitted: HarvestJobRecord = {
        ...localJob,
        jobId: data.jobId,
        phase: 'queued',
      };
      // Replace temporary pending-* ID in both IndexedDB and in-memory state
      await saveHarvestJob(submitted);
      await deleteHarvestJob(localJob.jobId);
      this.jobs.set([submitted, ...this.jobs.get().filter((j) => j.jobId !== localJob.jobId)]);
    } catch (err) {
      await failLocalJob(err instanceof Error ? err.message : String(err));
    } finally {
      this.#submittingLocalIds.delete(localJob.jobId);
    }
  }

  #schedulePoll(): void {
    if (this.#pollTimer || typeof window === 'undefined') return;
    this.#pollTimer = setTimeout(() => {
      this.#pollTimer = null;
      void this.pollQueueAndReplay();
    }, 1500);
  }

  async pollQueueAndReplay(): Promise<void> {
    if (typeof fetch !== 'function') return;
    try {
      const res = await fetch('/api/vision/queue');
      if (!res.ok) return;
      const snap = (await res.json()) as VisionQueueSnapshot;
      this.queueSnapshot.set(snap);

      const toAck: string[] = [];
      for (const completed of snap.completedBuffer) {
        const known = this.jobs.get().find((j) => j.jobId === completed.jobId);
        // Never steal or ACK jobs owned by <ideogram-harvest-drawer> or /evals.
        if (completed.runId && !completed.runId.startsWith('harvest-board:')) {
          continue;
        }
        if (known?.acknowledged) {
          toAck.push(completed.jobId);
          continue;
        }
        const detailRes = await fetch(`/api/vision/jobs/${encodeURIComponent(completed.jobId)}`);
        if (!detailRes.ok) continue;
        const envelope = (await detailRes.json()) as VisionJobResponseEnvelope;
        await this.#applyCompletedEnvelope(envelope);
        toAck.push(completed.jobId);
      }

      if (toAck.length > 0) {
        await fetch('/api/vision/jobs/ack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobIds: toAck }),
        });
      }

      await this.#pumpClientFeeder();

      const hasWork =
        Boolean(snap.running) ||
        snap.pending.length > 0 ||
        this.jobs.get().some((j) => j.phase === 'queued');
      if (hasWork && !snap.paused) {
        this.#schedulePoll();
      }
    } catch {
      // Daemon offline
    }
  }

  async #applyCompletedEnvelope(envelope: VisionJobResponseEnvelope): Promise<void> {
    const { summary, result, error } = envelope;
    const known = this.jobs.get().find((j) => j.jobId === summary.jobId);
    const updatedJob: HarvestJobRecord = {
      jobId: summary.jobId,
      projectId: known?.projectId ?? this.activeProject.get()?.projectId ?? 'proj-default',
      collectionId: known?.collectionId ?? null,
      operation: summary.operation,
      provider: summary.provider,
      modelId: summary.modelId,
      itemIds: known?.itemIds ?? [],
      contentHashes: known?.contentHashes ?? [],
      entityId: known?.entityId,
      batchReason: summary.batchReason ?? known?.batchReason ?? 'initial',
      phase: summary.phase,
      queueWaitMs: summary.queueWaitMs,
      elapsedMs: summary.elapsedMs,
      bisectCount: summary.bisectCount,
      errorCode: error?.code ?? summary.errorCode,
      errorMessage: error?.message,
      acknowledged: true,
      createdAt: known?.createdAt ?? summary.enqueuedAt,
      completedAt: summary.completedAt ?? new Date().toISOString(),
    };
    await saveHarvestJob(updatedJob);
    this.jobs.set([updatedJob, ...this.jobs.get().filter((j) => j.jobId !== updatedJob.jobId)]);

    if (summary.phase !== 'completed' || !result) return;

    if (summary.operation === 'extract') {
      const obs = result as HarvestObservation;
      const card = this.cards.get().find((c) => c.contentHash === obs.contentHash);
      const boxed = listBoxedElements(obs);
      const proxy = await harvestGet<HarvestDerivativeRecord>(
        HARVEST_STORES.proxies,
        obs.contentHash,
      );
      let measuredElementPalettes: readonly (readonly string[])[] = [];
      if (proxy?.blob && boxed.length > 0) {
        measuredElementPalettes = await this.#getWorkerClient().measureElementPalettes(
          proxy.blob,
          boxed.map((b) => b.bbox),
        );
      }
      const cropQualityByIndex: Record<number, ReturnType<typeof evaluateCropQuality>> = {};
      if (card) {
        for (const b of boxed) {
          const recipe = buildRawBBoxCropRecipe(card.contentHash, b.bbox);
          cropQualityByIndex[b.elementIndex] = evaluateCropQuality(
            recipe.bbox,
            card.stage0Report.normalizedWidth,
            card.stage0Report.normalizedHeight,
            card.stage0Report.laplacianSharpness,
          );
        }
      }
      const record: HarvestObservationRecord = {
        observationId: obs.observationId,
        contentHash: obs.contentHash,
        jobId: summary.jobId,
        promptHash: obs.inferenceParams.promptHash,
        observation: obs,
        measuredElementPalettes,
        cropQualityByIndex,
        createdAt: obs.createdAt,
      };
      const inserted = await saveObservationIfAbsentByJobId(record);
      if (inserted) {
        this.observations.set([record, ...this.observations.get()]);
      }
      if (updatedJob.collectionId) {
        await this.#maybeTriggerCollectionCompareWave(updatedJob.collectionId);
      }
    } else if (summary.operation === 'compare') {
      await this.#applyCompareResult(result as BatchComparisonResult, updatedJob);
    } else if (summary.operation === 'confirm') {
      await this.#applyConfirmResult(result as CandidateConfirmationResult, updatedJob);
    }
  }

  async #maybeTriggerCollectionCompareWave(collectionId: string): Promise<void> {
    const count = (this.#extractedSinceAutoCompareByCol.get(collectionId) ?? 0) + 1;
    this.#extractedSinceAutoCompareByCol.set(collectionId, count);

    const pendingExtracts = this.jobs
      .get()
      .filter(
        (j) =>
          j.collectionId === collectionId &&
          j.operation === 'extract' &&
          (j.phase === 'queued' ||
            j.phase === 'loading_weights' ||
            j.phase === 'generating_tokens'),
      ).length;

    const hitWatermark = count >= HARVEST_PHASE2_DEFAULTS.autoCompareWatermark;
    if (pendingExtracts > 0 && !hitWatermark) return;

    this.#extractedSinceAutoCompareByCol.set(collectionId, 0);
    await this.#enqueueCompareWave('collection', collectionId, 'batch_limit');
  }

  async findLinksAcrossProject(): Promise<number> {
    return this.#enqueueCompareWave('project', null, 'initial');
  }

  async #enqueueCompareWave(
    scope: 'collection' | 'project',
    collectionId: string | null,
    reason: VisionBatchSplitReason,
  ): Promise<number> {
    const proj = this.activeProject.get();
    if (!proj) return 0;

    const pool =
      scope === 'collection' && collectionId
        ? this.cards.get().filter((c) => c.collectionId === collectionId)
        : this.cards.get();
    const batches = packComparisonBatches(pool, this.observationsByHash.get(), {
      scope,
      alreadyComparedPairKeys: new Set(proj.comparedPairKeys),
    });
    if (batches.length === 0) return 0;

    const newPairKeys = new Set(proj.comparedPairKeys);
    const now = new Date().toISOString();
    const jobsToAdd: HarvestJobRecord[] = [];
    for (const batch of batches) {
      for (const pk of batch.pairKeys) newPairKeys.add(pk);
      jobsToAdd.push({
        jobId: createId('pending'),
        projectId: proj.projectId,
        collectionId,
        operation: 'compare',
        provider: 'ollama-chat',
        modelId: proj.settings.compareModelId,
        itemIds: batch.cards.map((c) => c.itemId),
        contentHashes: batch.cards.map((c) => c.contentHash),
        batchReason: reason,
        phase: 'queued',
        elapsedMs: 0,
        bisectCount: 0,
        acknowledged: false,
        createdAt: now,
      });
    }

    const updatedProj: HarvestProjectRecord = {
      ...proj,
      comparedPairKeys: [...newPairKeys],
      updatedAt: now,
    };
    await harvestPut(HARVEST_STORES.boards, updatedProj, updatedProj.projectId);
    this.activeProject.set(updatedProj);

    for (const job of jobsToAdd) {
      await saveHarvestJob(job);
    }
    this.jobs.set([...jobsToAdd, ...this.jobs.get()]);
    await this.#pumpClientFeeder();
    return batches.length;
  }

  async #applyCompareResult(result: BatchComparisonResult, job: HarvestJobRecord): Promise<void> {
    const proj = this.activeProject.get();
    if (!proj) return;

    // Retain uncompared pairs so they remain eligible for future scans
    if (result.uncomparedPairs.length > 0) {
      const drop = new Set(result.uncomparedPairs.map(([a, b]) => canonicalPairKey(a, b)));
      const nextProj: HarvestProjectRecord = {
        ...proj,
        comparedPairKeys: proj.comparedPairKeys.filter((k) => !drop.has(k)),
        updatedAt: new Date().toISOString(),
      };
      await harvestPut(HARVEST_STORES.boards, nextProj, nextProj.projectId);
      this.activeProject.set(nextProj);
    }

    const nextEntities = [...this.entities.get()];
    const cardsByHash = new Map(this.cards.get().map((c) => [c.contentHash, c]));
    const now = new Date().toISOString();

    for (const link of result.entityLinks) {
      const normLabel = normalizeText(link.label);
      const existingIdx = nextEntities.findIndex(
        (e) =>
          e.mergedIntoId === null &&
          e.kind === link.kind &&
          (normalizeText(e.canonicalName) === normLabel ||
            e.aliases.some((al) => normalizeText(al) === normLabel)),
      );

      const newRefs = link.imageIds
        .map((hash) => cardsByHash.get(hash))
        .filter((c): c is HarvestReferenceCard => Boolean(c))
        .map((c) => ({ itemId: c.itemId, contentHash: c.contentHash }));
      if (newRefs.length === 0) continue;

      if (existingIdx >= 0) {
        const existing = nextEntities[existingIdx]!;
        const seen = new Set(existing.memberRefs.map((m) => m.itemId));
        const mergedRefs = [...existing.memberRefs, ...newRefs.filter((r) => !seen.has(r.itemId))];
        const updated: HarvestEntity = {
          ...existing,
          memberRefs: mergedRefs,
          updatedAt: now,
        };
        nextEntities[existingIdx] = updated;
        await saveHarvestEntity(updated);
      } else {
        const created: HarvestEntity = {
          entityId: createId('ent'),
          projectId: job.projectId,
          kind: link.kind as HarvestEntityKind,
          canonicalName: link.label.trim(),
          visualDescriptor: link.evidence?.trim() || link.label.trim(),
          aliases: [],
          status: 'tentative',
          memberRefs: newRefs,
          mergedIntoId: null,
          conflictFlags: [],
          updatedAt: now,
        };
        nextEntities.push(created);
        await saveHarvestEntity(created);
      }
    }

    this.entities.set(nextEntities);
  }

  async verifyEntityWithD1Omni(entityId: string): Promise<void> {
    const proj = this.activeProject.get();
    const entity = this.entities.get().find((e) => e.entityId === entityId);
    if (!proj || !entity) return;

    const job: HarvestJobRecord = {
      jobId: createId('pending'),
      projectId: proj.projectId,
      collectionId: null,
      operation: 'confirm',
      provider: 'ollama-systemone',
      modelId: proj.settings.confirmModelId,
      itemIds: entity.memberRefs.map((m) => m.itemId),
      contentHashes: entity.memberRefs.map((m) => m.contentHash),
      entityId: entity.entityId,
      batchReason: 'initial',
      phase: 'queued',
      elapsedMs: 0,
      bisectCount: 0,
      acknowledged: false,
      createdAt: new Date().toISOString(),
    };
    await saveHarvestJob(job);
    this.jobs.set([job, ...this.jobs.get()]);
    await this.#pumpClientFeeder();
  }

  async #applyConfirmResult(
    result: CandidateConfirmationResult,
    job: HarvestJobRecord,
  ): Promise<void> {
    if (!job.entityId) return;
    const entity = this.entities.get().find((e) => e.entityId === job.entityId);
    if (!entity) return;

    const now = new Date().toISOString();
    const nextFlags = [...entity.conflictFlags];
    for (const outcome of result.outcomes) {
      const isConflict =
        outcome.confirmed === false ||
        (outcome.confidence !== null && outcome.confidence < SIDECAR_EQUIVALENCE_THRESHOLD);
      if (!isConflict) continue;
      const member = entity.memberRefs.find((m) => m.contentHash === outcome.imageId);
      if (!member) continue;
      nextFlags.push({
        itemId: member.itemId,
        source: 'd1-omni',
        confirmed: outcome.confirmed,
        confidence: outcome.confidence,
        checkedAt: now,
      });
    }

    const updated: HarvestEntity = {
      ...entity,
      conflictFlags: nextFlags,
      updatedAt: now,
    };
    await saveHarvestEntity(updated);
    this.entities.set(
      this.entities.get().map((e) => (e.entityId === updated.entityId ? updated : e)),
    );
  }

  async setQueuePaused(paused: boolean): Promise<void> {
    try {
      const res = await fetch('/api/vision/queue/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: paused ? 'pause' : 'resume' }),
      });
      if (res.ok) {
        this.queueSnapshot.set((await res.json()) as VisionQueueSnapshot);
        if (!paused) this.#schedulePoll();
      }
    } catch {
      this.pushAlert('danger', 'Unable to reach local vision queue control endpoint.');
    }
  }

  async cancelJob(jobId: string): Promise<void> {
    if (jobId.startsWith('pending-')) {
      const job = this.jobs.get().find((j) => j.jobId === jobId);
      if (!job) return;
      const cancelled: HarvestJobRecord = {
        ...job,
        phase: 'cancelled',
        acknowledged: true,
        completedAt: new Date().toISOString(),
      };
      await saveHarvestJob(cancelled);
      this.jobs.set(this.jobs.get().map((j) => (j.jobId === jobId ? cancelled : j)));
      return;
    }
    try {
      await fetch(`/api/vision/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
      await this.pollQueueAndReplay();
    } catch {
      this.pushAlert('danger', 'Unable to cancel job on local server.');
    }
  }

  async retryJob(job: HarvestJobRecord): Promise<void> {
    const fresh: HarvestJobRecord = {
      ...job,
      jobId: createId('pending'),
      phase: 'queued',
      elapsedMs: 0,
      bisectCount: 0,
      errorCode: undefined,
      errorMessage: undefined,
      acknowledged: false,
      createdAt: new Date().toISOString(),
      completedAt: undefined,
    };
    await saveHarvestJob(fresh);
    this.jobs.set([fresh, ...this.jobs.get()]);
    await this.#pumpClientFeeder();
  }

  // --- Entity Curation (Immutable Observations Never Mutated) ---

  async confirmEntity(entityId: string): Promise<void> {
    await this.#patchEntity(entityId, { status: 'confirmed' });
  }

  async rejectEntity(entityId: string): Promise<void> {
    await this.#patchEntity(entityId, { status: 'rejected' });
  }

  async renameEntity(entityId: string, name: string): Promise<void> {
    const entity = this.entities.get().find((e) => e.entityId === entityId);
    if (!entity || !name.trim()) return;
    const aliases = entity.aliases.includes(entity.canonicalName)
      ? entity.aliases
      : [...entity.aliases, entity.canonicalName];
    await this.#patchEntity(entityId, { canonicalName: name.trim(), aliases });
  }

  async removeEntityMember(entityId: string, itemId: string): Promise<void> {
    const entity = this.entities.get().find((e) => e.entityId === entityId);
    if (!entity) return;
    await this.#patchEntity(entityId, {
      memberRefs: entity.memberRefs.filter((m) => m.itemId !== itemId),
      conflictFlags: entity.conflictFlags.filter((f) => f.itemId !== itemId),
    });
  }

  async mergeEntities(targetEntityId: string, sourceEntityIds: readonly string[]): Promise<void> {
    const target = this.entities.get().find((e) => e.entityId === targetEntityId);
    if (!target) return;
    const sources = this.entities
      .get()
      .filter((e) => sourceEntityIds.includes(e.entityId) && e.entityId !== targetEntityId);
    if (sources.length === 0) return;

    const now = new Date().toISOString();
    const seenItems = new Set(target.memberRefs.map((m) => m.itemId));
    const mergedRefs = [...target.memberRefs];
    const aliases = new Set(target.aliases);
    const mergedConflicts = [...target.conflictFlags];

    for (const src of sources) {
      aliases.add(src.canonicalName);
      for (const a of src.aliases) aliases.add(a);
      for (const ref of src.memberRefs) {
        if (!seenItems.has(ref.itemId)) {
          seenItems.add(ref.itemId);
          mergedRefs.push(ref);
        }
      }
      mergedConflicts.push(...src.conflictFlags);
      const archived: HarvestEntity = {
        ...src,
        mergedIntoId: targetEntityId,
        updatedAt: now,
      };
      await saveHarvestEntity(archived);
    }

    const updatedTarget: HarvestEntity = {
      ...target,
      aliases: [...aliases],
      memberRefs: mergedRefs,
      conflictFlags: mergedConflicts,
      updatedAt: now,
    };
    await saveHarvestEntity(updatedTarget);

    this.entities.set(
      this.entities.get().map((e) => {
        if (e.entityId === targetEntityId) return updatedTarget;
        if (sourceEntityIds.includes(e.entityId)) {
          return { ...e, mergedIntoId: targetEntityId, updatedAt: now };
        }
        return e;
      }),
    );
  }

  async undoEntityMerge(sourceEntityId: string): Promise<void> {
    const src = this.entities.get().find((e) => e.entityId === sourceEntityId);
    if (!src || !src.mergedIntoId) return;
    await this.#patchEntity(sourceEntityId, { mergedIntoId: null });
  }

  async #patchEntity(entityId: string, patch: Partial<HarvestEntity>): Promise<void> {
    const existing = this.entities.get().find((e) => e.entityId === entityId);
    if (!existing) return;
    const updated: HarvestEntity = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    await saveHarvestEntity(updated);
    this.entities.set(this.entities.get().map((e) => (e.entityId === entityId ? updated : e)));
  }
}
