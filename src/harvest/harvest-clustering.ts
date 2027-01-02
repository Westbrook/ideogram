/**
 * Pure SSR-safe clustering reducer shared by live `/harvest` (`IdeogramHarvestStore`)
 * and `/evals` Suite 14 (`harvest-clustering-v1`).
 *
 * Zero DOM, IndexedDB, `node:*`, `Signal`, or `fetch` dependencies.
 */
import {
  type BatchComparisonResult,
  type CandidateConfirmationOutcome,
  type HarvestEntity,
  type HarvestEntityConflictFlag,
  type HarvestEntityKind,
  type HarvestEntityMemberRef,
  SIDECAR_EQUIVALENCE_THRESHOLD,
} from '../schema/harvest-types.js';

export interface CompareLinksReducerOptions {
  readonly cardsByHash: ReadonlyMap<
    string,
    { readonly itemId: string; readonly contentHash: string }
  >;
  readonly projectId: string;
  readonly nowIso: string;
  readonly idFactory: () => string;
}

export interface CompareLinksReducerResult {
  readonly entities: readonly HarvestEntity[];
  readonly createdIds: readonly string[];
  readonly updatedIds: readonly string[];
}

export interface ConfirmOutcomesReducerOptions {
  readonly confirmThreshold?: number;
  readonly pruneConflicts?: boolean;
  readonly nowIso: string;
}

export interface ConfirmOutcomesReducerResult {
  readonly entities: readonly HarvestEntity[];
  readonly updatedIds: readonly string[];
  readonly droppedEntityIds: readonly string[];
  readonly conflictFlagCount: number;
  readonly prunedMemberCount: number;
  readonly nullConfirmOutcomeCount: number;
}

function normalizeClusterText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Applies ordered `BatchComparisonResult.entityLinks` into an existing cluster list using
 * `/harvest`'s normalized `(kind, canonicalName | aliases)` matching rule.
 *
 * Callers must feed links in deterministic batch order so `canonicalName` and
 * `visualDescriptor` assignment is reproducible.
 */
export function applyCompareLinksToClusters(
  existingEntities: readonly HarvestEntity[],
  entityLinks: BatchComparisonResult['entityLinks'],
  options: CompareLinksReducerOptions,
): CompareLinksReducerResult {
  const nextEntities = [...existingEntities];
  const createdIds: string[] = [];
  const updatedIdSet = new Set<string>();

  for (const link of entityLinks) {
    const normLabel = normalizeClusterText(link.label);
    const existingIdx = nextEntities.findIndex(
      (e) =>
        e.mergedIntoId === null &&
        e.kind === link.kind &&
        (normalizeClusterText(e.canonicalName) === normLabel ||
          e.aliases.some((al) => normalizeClusterText(al) === normLabel)),
    );

    const newRefs: HarvestEntityMemberRef[] = [];
    const seenIncoming = new Set<string>();
    for (const hash of link.imageIds) {
      const card = options.cardsByHash.get(hash);
      if (!card || seenIncoming.has(card.itemId)) continue;
      seenIncoming.add(card.itemId);
      newRefs.push({ itemId: card.itemId, contentHash: card.contentHash });
    }
    if (newRefs.length === 0) continue;

    if (existingIdx >= 0) {
      const existing = nextEntities[existingIdx]!;
      const seen = new Set(existing.memberRefs.map((m) => m.itemId));
      const added = newRefs.filter((r) => !seen.has(r.itemId));
      const updated: HarvestEntity = {
        ...existing,
        memberRefs: [...existing.memberRefs, ...added],
        updatedAt: options.nowIso,
      };
      nextEntities[existingIdx] = updated;
      updatedIdSet.add(updated.entityId);
    } else {
      const created: HarvestEntity = {
        entityId: options.idFactory(),
        projectId: options.projectId,
        kind: link.kind as HarvestEntityKind,
        canonicalName: link.label.trim(),
        visualDescriptor: link.evidence?.trim() || link.label.trim(),
        aliases: [],
        status: 'tentative',
        memberRefs: newRefs,
        mergedIntoId: null,
        conflictFlags: [],
        updatedAt: options.nowIso,
      };
      nextEntities.push(created);
      createdIds.push(created.entityId);
    }
  }

  return {
    entities: nextEntities,
    createdIds,
    updatedIds: [...updatedIdSet],
  };
}

/**
 * Applies `d1-omni:2b` confirmation outcomes keyed by `entityId`.
 *
 * - An outcome is a conflict when `confirmed === false` or
 *   `(confidence !== null && confidence < confirmThreshold)`.
 * - Outcomes where both `confirmed === null` and `confidence === null` (parse/model error)
 *   are not flagged or pruned; they are counted in `nullConfirmOutcomeCount`.
 * - When `pruneConflicts` is true, flagged members are removed from `memberRefs` and any
 *   cluster falling below 2 members is omitted from `entities` and listed in `droppedEntityIds`.
 */
export function applyConfirmOutcomesToClusters(
  entities: readonly HarvestEntity[],
  outcomesByEntityId: Readonly<Record<string, readonly CandidateConfirmationOutcome[]>>,
  options: ConfirmOutcomesReducerOptions,
): ConfirmOutcomesReducerResult {
  const threshold = options.confirmThreshold ?? SIDECAR_EQUIVALENCE_THRESHOLD;
  const prune = options.pruneConflicts === true;
  const nextEntities: HarvestEntity[] = [];
  const updatedIds: string[] = [];
  const droppedEntityIds: string[] = [];
  let conflictFlagCount = 0;
  let prunedMemberCount = 0;
  let nullConfirmOutcomeCount = 0;

  for (const entity of entities) {
    const outcomes = outcomesByEntityId[entity.entityId];
    if (!outcomes) {
      nextEntities.push(entity);
      continue;
    }

    const nextFlags: HarvestEntityConflictFlag[] = [...entity.conflictFlags];
    const flaggedHashes = new Set<string>();

    for (const outcome of outcomes) {
      if (outcome.confirmed === null && outcome.confidence === null) {
        nullConfirmOutcomeCount += 1;
        continue;
      }
      const isConflict =
        outcome.confirmed === false ||
        (outcome.confidence !== null && outcome.confidence < threshold);
      if (!isConflict) continue;
      const member = entity.memberRefs.find((m) => m.contentHash === outcome.imageId);
      if (!member) continue;
      flaggedHashes.add(member.contentHash);
      nextFlags.push({
        itemId: member.itemId,
        source: 'd1-omni',
        confirmed: outcome.confirmed,
        confidence: outcome.confidence,
        checkedAt: options.nowIso,
      });
      conflictFlagCount += 1;
    }

    if (prune && flaggedHashes.size > 0) {
      const remainingMembers = entity.memberRefs.filter((m) => !flaggedHashes.has(m.contentHash));
      prunedMemberCount += entity.memberRefs.length - remainingMembers.length;
      if (remainingMembers.length < 2) {
        droppedEntityIds.push(entity.entityId);
        continue;
      }
      const updated: HarvestEntity = {
        ...entity,
        memberRefs: remainingMembers,
        conflictFlags: nextFlags,
        updatedAt: options.nowIso,
      };
      nextEntities.push(updated);
      updatedIds.push(updated.entityId);
      continue;
    }

    const updated: HarvestEntity = {
      ...entity,
      conflictFlags: nextFlags,
      updatedAt: options.nowIso,
    };
    nextEntities.push(updated);
    updatedIds.push(updated.entityId);
  }

  return {
    entities: nextEntities,
    updatedIds,
    droppedEntityIds,
    conflictFlagCount,
    prunedMemberCount,
    nullConfirmOutcomeCount,
  };
}
