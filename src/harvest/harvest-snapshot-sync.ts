/**
 * Leaf-only cross-DB entity snapshot sync and shared payload builder.
 *
 * Strictly isolated from `ideogram-harvest-store.ts`, `pasteboard-*`, `stage0-*`,
 * and `fflate` so non-harvest Vite bundles remain unaffected.
 */
import { mapHarvestEntityKindToPaletteKind } from '../schema/elements-registry.js';
import {
  type AssetVisualRef,
  type HarvestEntity,
  type HarvestObservationRecord,
  type HarvestReferenceCard,
  MAX_ASSET_VISUAL_REFS,
  type RefreshSnapshotOutcome,
  type SnapshotFreshnessState,
} from '../schema/harvest-types.js';
import type { ElementFormDraft } from '../schema/ideogram-types.js';
import { listBoxedElements } from '../state/harvest-eval-color.js';
import { HARVEST_STORES, harvestIndexGetAll } from '../state/harvest-storage.js';
import { type SharedPaletteItem, saveSharedPaletteItem } from '../state/workspace-storage.js';
import { buildRawBBoxCropRecipe, computeCropKey, evaluateCropQuality } from './crop-quality.js';

const QUALITY_RANK: Readonly<Record<'good' | 'fair' | 'poor', number>> = {
  good: 3,
  fair: 2,
  poor: 1,
};

function defaultObjElement(desc: string, colorPalette: readonly string[] = []): ElementFormDraft {
  return {
    id: 'el_0',
    type: 'obj',
    bboxEnabled: true,
    yMin: '150',
    xMin: '250',
    yMax: '850',
    xMax: '750',
    desc,
    text: '',
    colorPalette: [...colorPalette],
  };
}

function stableHashString(input: string): string {
  // FNV-1a 32-bit deterministic hash encoded as base36 (fast, SSR-safe, zero WebCrypto dependency).
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `sd_${(hash >>> 0).toString(36)}`;
}

/**
 * Cycle-safe resolution along `HarvestEntity.mergedIntoId` chains.
 */
export function resolveCanonicalEntity(
  entitiesById: ReadonlyMap<string, HarvestEntity>,
  entityId: string,
): { readonly entity: HarvestEntity | null; readonly followedMerge: boolean } {
  const visited = new Set<string>();
  let currentId: string | null = entityId;
  let lastFound: HarvestEntity | null = null;
  let followedMerge = false;

  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const found = entitiesById.get(currentId);
    if (!found) break;
    lastFound = found;
    if (found.mergedIntoId && found.mergedIntoId !== currentId) {
      followedMerge = true;
      currentId = found.mergedIntoId;
    } else {
      break;
    }
  }

  return { entity: lastFound, followedMerge };
}

/**
 * Selects up to `MAX_ASSET_VISUAL_REFS` (3) metadata-only visual references for a
 * `HarvestEntity`, ranked by `CropQualityReport.grade` then `sharpness`, falling back
 * to full-frame references when `memberRef.elementIndex` is absent (e.g. `compareBatch`).
 */
export function selectTopEntityVisualRefs(
  entity: HarvestEntity,
  cardsById: ReadonlyMap<string, HarvestReferenceCard>,
  obsByHash: ReadonlyMap<string, HarvestObservationRecord>,
): { readonly refs: readonly AssetVisualRef[]; readonly measuredPalette: readonly string[] } {
  interface RankedCandidate {
    readonly ref: AssetVisualRef;
    readonly rank: number;
    readonly sharpness: number;
    readonly palette: readonly string[];
  }

  const candidates: RankedCandidate[] = [];
  const seenHashes = new Set<string>();

  for (const member of entity.memberRefs) {
    if (!member.contentHash || seenHashes.has(member.contentHash)) continue;
    const card = cardsById.get(member.itemId);
    const obsRec = obsByHash.get(member.contentHash);

    if (typeof member.elementIndex === 'number' && card && obsRec) {
      const boxed = listBoxedElements(obsRec.observation);
      const boxedIdx = boxed.findIndex((b) => b.elementIndex === member.elementIndex);
      const boxedEntry = boxedIdx >= 0 ? boxed[boxedIdx] : undefined;
      if (boxedEntry) {
        const cropRecipe = buildRawBBoxCropRecipe(member.contentHash, boxedEntry.bbox);
        const quality = evaluateCropQuality(
          boxedEntry.bbox,
          card.stage0Report.normalizedWidth,
          card.stage0Report.normalizedHeight,
          card.stage0Report.laplacianSharpness,
        );
        const measured =
          obsRec.measuredElementPalettes[boxedIdx] ?? card.stage0Report.globalPalette;
        candidates.push({
          ref: { contentHash: member.contentHash, cropRecipe, role: 'supporting' },
          rank: QUALITY_RANK[quality.grade],
          sharpness: quality.sharpness,
          palette: measured.slice(0, 5),
        });
        seenHashes.add(member.contentHash);
        continue;
      }
    }

    candidates.push({
      ref: { contentHash: member.contentHash, role: 'supporting' },
      rank: 0,
      sharpness: card?.stage0Report.laplacianSharpness ?? 0,
      palette: card?.stage0Report.globalPalette.slice(0, 5) ?? [],
    });
    seenHashes.add(member.contentHash);
  }

  candidates.sort((a, b) => b.rank - a.rank || b.sharpness - a.sharpness);
  const top = candidates.slice(0, MAX_ASSET_VISUAL_REFS);
  const refs: AssetVisualRef[] = top.map((c, idx) => ({
    ...c.ref,
    role: idx === 0 ? 'primary' : 'supporting',
  }));
  const measuredPalette = top[0]?.palette ?? [];
  return { refs, measuredPalette };
}

/**
 * Deterministic digest of upstream `HarvestEntity` fields and top-3 visual refs.
 */
export function computeEntitySourceDigest(
  entity: HarvestEntity,
  topRefs: readonly AssetVisualRef[],
): string {
  const refKeys = topRefs
    .map((r) => (r.cropRecipe ? computeCropKey(r.cropRecipe) : `full:${r.contentHash}`))
    .join(',');
  const aliases = [...entity.aliases]
    .map((a) => a.trim().toLowerCase())
    .sort()
    .join(',');
  const payload = [
    entity.entityId,
    entity.kind,
    entity.canonicalName.trim(),
    entity.visualDescriptor.trim(),
    aliases,
    entity.status,
    entity.mergedIntoId ?? '',
    refKeys,
  ].join('|');
  return stableHashString(payload);
}

export interface EntitySnapshotFields {
  readonly paletteKind: ReturnType<typeof mapHarvestEntityKindToPaletteKind>;
  readonly name: string;
  readonly descriptor: string;
  readonly aliases: readonly string[];
  readonly visualRefs: readonly AssetVisualRef[];
  readonly measuredPalette: readonly string[];
  readonly pinnedContentHashes: readonly string[];
  readonly sourceDigest: string;
  readonly primaryItemId: string;
  readonly primaryContentHash: string;
  readonly elementDraft: ElementFormDraft;
}

/**
 * Pure entity-to-snapshot projection shared by both `harvest-promotion.ts` and
 * `refreshPromotedSnapshotFromHarvest()` so field extraction never drifts.
 */
export function buildEntitySnapshotFields(
  entity: HarvestEntity,
  cardsById: ReadonlyMap<string, HarvestReferenceCard>,
  obsByHash: ReadonlyMap<string, HarvestObservationRecord>,
): EntitySnapshotFields {
  const paletteKind = mapHarvestEntityKindToPaletteKind(entity.kind);
  const { refs, measuredPalette } = selectTopEntityVisualRefs(entity, cardsById, obsByHash);
  const pinnedContentHashes = [...new Set(refs.map((r) => r.contentHash))].slice(
    0,
    MAX_ASSET_VISUAL_REFS,
  );
  const primaryRef = refs[0];
  const primaryMember = entity.memberRefs[0];
  const primaryContentHash = primaryRef?.contentHash ?? primaryMember?.contentHash ?? '';
  const primaryItemId =
    entity.memberRefs.find((m) => m.contentHash === primaryContentHash)?.itemId ??
    primaryMember?.itemId ??
    '';
  const descriptor = entity.visualDescriptor.trim() || entity.canonicalName.trim();
  const sourceDigest = computeEntitySourceDigest(entity, refs);
  const elementDraft = defaultObjElement(descriptor, measuredPalette);

  return {
    paletteKind,
    name: entity.canonicalName.trim() || 'Untitled Entity',
    descriptor,
    aliases: [...entity.aliases],
    visualRefs: refs,
    measuredPalette,
    pinnedContentHashes,
    sourceDigest,
    primaryItemId,
    primaryContentHash,
    elementDraft,
  };
}

/**
 * Loads all `HarvestEntity` records for the distinct `projectId`s referenced by
 * `entityId`-linked `/elements` snapshots via the existing `by_project` IDB index.
 * Never opens `ideogram-harvest-v1` when zero snapshots carry `promotedFrom.entityId`.
 */
export async function loadEntitiesForSnapshots(
  items: readonly SharedPaletteItem[],
): Promise<ReadonlyMap<string, HarvestEntity>> {
  const projectIds = new Set<string>();
  for (const item of items) {
    if (item.promotedFrom?.entityId && item.promotedFrom.projectId) {
      projectIds.add(item.promotedFrom.projectId);
    }
  }
  const byId = new Map<string, HarvestEntity>();
  if (projectIds.size === 0) return byId;

  for (const projectId of projectIds) {
    try {
      const entities = await harvestIndexGetAll<HarvestEntity>(
        HARVEST_STORES.entities,
        'by_project',
        projectId,
      );
      for (const ent of entities) {
        byId.set(ent.entityId, ent);
      }
    } catch {
      // Non-fatal: Harvest DB may be unavailable or cleared.
    }
  }
  return byId;
}

/**
 * Computes freshness state for an `entityId`-linked snapshot against loaded Harvest entities.
 * Returns `null` for non-entity items (freshness/refresh in Phase 3A is strictly entity-scoped).
 */
export function checkSnapshotFreshness(
  item: SharedPaletteItem,
  entitiesById: ReadonlyMap<string, HarvestEntity>,
): {
  readonly state: SnapshotFreshnessState;
  readonly canonicalEntity: HarvestEntity | null;
} | null {
  const entityId = item.promotedFrom?.entityId;
  if (!entityId) return null;

  const { entity: canonical, followedMerge } = resolveCanonicalEntity(entitiesById, entityId);
  if (!canonical) {
    return { state: 'missing-source', canonicalEntity: null };
  }
  if (canonical.status === 'rejected') {
    return { state: 'rejected', canonicalEntity: canonical };
  }
  if (followedMerge && canonical.entityId !== entityId) {
    return { state: 'merged', canonicalEntity: canonical };
  }
  const currentDigest = computeEntitySourceDigest(canonical, []);
  const storedDigest = item.promotedFrom?.sourceDigest;
  // When stored digest was computed with refs, compare metadata prefix via matching entityId + updated fields.
  if (storedDigest && storedDigest !== currentDigest) {
    // Re-check using memberRefs hashes (without needing to load cards/obs just for badge state).
    const fallbackRefs: AssetVisualRef[] = canonical.memberRefs
      .slice(0, MAX_ASSET_VISUAL_REFS)
      .map((m, idx) => ({
        contentHash: m.contentHash,
        role: idx === 0 ? 'primary' : 'supporting',
      }));
    const approxDigest = computeEntitySourceDigest(canonical, fallbackRefs);
    if (storedDigest === approxDigest) {
      return { state: 'synced', canonicalEntity: canonical };
    }
    return { state: 'stale', canonicalEntity: canonical };
  }
  return { state: 'synced', canonicalEntity: canonical };
}

export interface StagedRefreshPromotedSnapshot {
  readonly outcome: RefreshSnapshotOutcome;
  readonly previousItem: SharedPaletteItem;
  readonly nextItem: SharedPaletteItem | null;
  readonly changed: boolean;
}

/**
 * Pure non-persisting refresh staging step: computes `{ previousItem, nextItem, changed }`
 * without mutating `ideogram-studio-workspace` so `/elements` can open the propagation dialog
 * before committing storage writes.
 */
export async function stageRefreshPromotedSnapshotFromHarvest(
  item: SharedPaletteItem,
): Promise<StagedRefreshPromotedSnapshot> {
  const prov = item.promotedFrom;
  if (!prov?.entityId || !prov.projectId) {
    return {
      outcome: {
        status: 'source_missing',
        entityId: prov?.entityId ?? '',
        addedHashes: [],
        removedHashes: [],
        renamedPreserved: false,
      },
      previousItem: item,
      nextItem: null,
      changed: false,
    };
  }

  const entities = await harvestIndexGetAll<HarvestEntity>(
    HARVEST_STORES.entities,
    'by_project',
    prov.projectId,
  );
  const entitiesById = new Map(entities.map((e) => [e.entityId, e]));
  const { entity: canonical, followedMerge } = resolveCanonicalEntity(entitiesById, prov.entityId);

  if (!canonical) {
    return {
      outcome: {
        status: 'source_missing',
        entityId: prov.entityId,
        addedHashes: [],
        removedHashes: [],
        renamedPreserved: false,
      },
      previousItem: item,
      nextItem: null,
      changed: false,
    };
  }
  if (canonical.status === 'rejected') {
    return {
      outcome: {
        status: 'source_rejected',
        entityId: prov.entityId,
        resolvedEntityId: canonical.entityId,
        addedHashes: [],
        removedHashes: [],
        renamedPreserved: false,
      },
      previousItem: item,
      nextItem: null,
      changed: false,
    };
  }

  const projectCards = await harvestIndexGetAll<HarvestReferenceCard>(
    HARVEST_STORES.items,
    'by_project',
    canonical.projectId,
  );
  const cardsById = new Map(projectCards.map((c) => [c.itemId, c]));
  const projectObs = await harvestIndexGetAll<HarvestObservationRecord>(
    HARVEST_STORES.observations,
    'by_project',
    canonical.projectId,
  );
  const obsByHash = new Map<string, HarvestObservationRecord>();
  for (const obs of projectObs) {
    if (!obsByHash.has(obs.contentHash)) obsByHash.set(obs.contentHash, obs);
  }

  const fields = buildEntitySnapshotFields(canonical, cardsById, obsByHash);
  const prevHashes = new Set(prov.pinnedContentHashes ?? []);
  const nextHashes = new Set(fields.pinnedContentHashes);
  const addedHashes = fields.pinnedContentHashes.filter((h) => !prevHashes.has(h));
  const removedHashes = [...prevHashes].filter((h) => !nextHashes.has(h));

  const isUpToDate =
    !followedMerge &&
    prov.sourceDigest === fields.sourceDigest &&
    addedHashes.length === 0 &&
    removedHashes.length === 0;
  if (isUpToDate) {
    return {
      outcome: {
        status: 'up_to_date',
        entityId: prov.entityId,
        resolvedEntityId: canonical.entityId,
        addedHashes: [],
        removedHashes: [],
        renamedPreserved: false,
      },
      previousItem: item,
      nextItem: null,
      changed: false,
    };
  }

  const shouldUpdateName =
    prov.sourceCanonicalName !== undefined && item.name === prov.sourceCanonicalName;
  const nextName = shouldUpdateName ? fields.name : item.name;
  const renamedPreserved = !shouldUpdateName && item.name !== fields.name;
  const now = new Date().toISOString();

  const nextProvenance = {
    ...prov,
    itemId: fields.primaryItemId || prov.itemId,
    contentHash: fields.primaryContentHash || prov.contentHash,
    entityId: canonical.entityId,
    sourceCanonicalName: fields.name,
    sourceDigest: fields.sourceDigest,
    lastSyncedAt: now,
    pinnedContentHashes: fields.pinnedContentHashes,
    ...(fields.visualRefs[0]?.cropRecipe ? { cropRecipe: fields.visualRefs[0].cropRecipe } : {}),
  };

  let nextItem: SharedPaletteItem;
  switch (item.kind) {
    case 'character':
    case 'costume':
      nextItem = {
        ...item,
        name: nextName,
        descriptor: fields.descriptor,
        aliases: fields.aliases,
        element: {
          ...item.element,
          desc: fields.descriptor,
          ...(fields.measuredPalette.length > 0
            ? { colorPalette: [...fields.measuredPalette] }
            : {}),
        },
        visualRefs: fields.visualRefs,
        promotedFrom: nextProvenance,
      };
      break;
    case 'location':
      nextItem = {
        ...item,
        name: nextName,
        descriptor: fields.descriptor,
        aliases: fields.aliases,
        ...(fields.measuredPalette.length > 0 ? { palette: [...fields.measuredPalette] } : {}),
        visualRefs: fields.visualRefs,
        promotedFrom: nextProvenance,
      };
      break;
    case 'composition':
      nextItem = {
        ...item,
        name: nextName,
        descriptor: fields.descriptor,
        visualRefs: fields.visualRefs,
        promotedFrom: nextProvenance,
      };
      break;
    case 'time_of_day':
    case 'season':
      nextItem = {
        ...item,
        name: nextName,
        descriptor: fields.descriptor,
        promotedFrom: nextProvenance,
      };
      break;
    case 'element':
      nextItem = {
        ...item,
        name: nextName,
        element: {
          ...item.element,
          desc: fields.descriptor,
          ...(fields.measuredPalette.length > 0
            ? { colorPalette: [...fields.measuredPalette] }
            : {}),
        },
        visualRefs: fields.visualRefs,
        promotedFrom: nextProvenance,
      };
      break;
    case 'style':
    case 'background':
    case 'color-palette':
      nextItem = {
        ...item,
        name: nextName,
        promotedFrom: nextProvenance,
      };
      break;
  }

  return {
    outcome: {
      status: followedMerge ? 'followed_merge' : 'updated',
      entityId: prov.entityId,
      resolvedEntityId: canonical.entityId,
      addedHashes,
      removedHashes,
      renamedPreserved,
    },
    previousItem: item,
    nextItem,
    changed: true,
  };
}

/**
 * Explicitly refreshes an `entityId`-linked `/elements` snapshot from `ideogram-harvest-v1`.
 * Preserves `item.id`, `useCount`, `canvasScopeId`, and custom user renames (detected via
 * `promotedFrom.sourceCanonicalName`). Delegates pin delta + persistence to `saveSharedPaletteItem()`.
 */
export async function refreshPromotedSnapshotFromHarvest(
  item: SharedPaletteItem,
): Promise<RefreshSnapshotOutcome> {
  const staged = await stageRefreshPromotedSnapshotFromHarvest(item);
  if (staged.changed && staged.nextItem) {
    await saveSharedPaletteItem(staged.nextItem);
  }
  return staged.outcome;
}
