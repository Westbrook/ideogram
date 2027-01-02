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

export interface ClusterLabelCandidatePair {
  readonly pairKey: string;
  readonly kind: string;
  readonly labelA: string;
  readonly descA: string;
  readonly labelB: string;
  readonly descB: string;
}

export function makeClusterLabelPairKey(kind: string, labelA: string, labelB: string): string {
  const a = labelA.trim().toLowerCase().replace(/\s+/g, ' ');
  const b = labelB.trim().toLowerCase().replace(/\s+/g, ' ');
  return a <= b ? `${kind}::${a}||${b}` : `${kind}::${b}||${a}`;
}

function sharesAnyMember(a: HarvestEntity, b: HarvestEntity): boolean {
  const hashesA = new Set(a.memberRefs.map((m) => m.contentHash));
  for (const m of b.memberRefs) {
    if (hashesA.has(m.contentHash)) return true;
  }
  return false;
}

/**
 * Collects unique same-kind, member-overlapping cluster pairs whose labels differ
 * so `d1-omni:2b` can score whether they describe the same specific entity.
 */
export function buildLabelMergeCandidatePairs(
  entities: readonly HarvestEntity[],
  maxPairs = 64,
): readonly ClusterLabelCandidatePair[] {
  const active = entities.filter((e) => e.status !== 'rejected' && !e.mergedIntoId);
  const out: ClusterLabelCandidatePair[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < active.length; i += 1) {
    const a = active[i]!;
    for (let j = i + 1; j < active.length; j += 1) {
      const b = active[j]!;
      if (a.kind !== b.kind) continue;
      if (!sharesAnyMember(a, b)) continue;
      const key = makeClusterLabelPairKey(a.kind, a.canonicalName, b.canonicalName);
      if (seen.has(key)) continue;
      seen.add(key);
      if (out.length >= maxPairs) return out;
      out.push({
        pairKey: key,
        kind: a.kind,
        labelA: a.canonicalName,
        descA: a.visualDescriptor,
        labelB: b.canonicalName,
        descB: b.visualDescriptor,
      });
    }
  }
  return out;
}

export interface MergeSimilarClustersResult {
  readonly entities: readonly HarvestEntity[];
  readonly mergedPairCount: number;
  readonly absorbedEntityCount: number;
}

/**
 * Union-find merge for duplicate same-kind overlapping clusters whose `d1-omni:2b`
 * label proximity score meets or exceeds `mergeThreshold` (default `0.70`).
 */
export function mergeSimilarClustersByLabelScores(
  entities: readonly HarvestEntity[],
  labelScores: Readonly<Record<string, number>>,
  options: { readonly mergeThreshold?: number; readonly nowIso: string },
): MergeSimilarClustersResult {
  const threshold = options.mergeThreshold ?? 0.7;
  const active = entities.filter((e) => e.status !== 'rejected' && !e.mergedIntoId);
  const parent = active.map((_, idx) => idx);

  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]!]!;
      cur = parent[cur]!;
    }
    return cur;
  };
  const union = (a: number, b: number): boolean => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return false;
    parent[rb] = ra;
    return true;
  };

  let mergedPairCount = 0;
  for (let i = 0; i < active.length; i += 1) {
    const a = active[i]!;
    for (let j = i + 1; j < active.length; j += 1) {
      const b = active[j]!;
      if (a.kind !== b.kind) continue;
      if (!sharesAnyMember(a, b)) continue;
      const normA = a.canonicalName.trim().toLowerCase().replace(/\s+/g, ' ');
      const normB = b.canonicalName.trim().toLowerCase().replace(/\s+/g, ' ');
      const score =
        normA === normB
          ? 1
          : labelScores[makeClusterLabelPairKey(a.kind, a.canonicalName, b.canonicalName)];
      if (typeof score === 'number' && score >= threshold) {
        if (union(i, j)) mergedPairCount += 1;
      }
    }
  }

  if (mergedPairCount === 0) {
    return { entities, mergedPairCount: 0, absorbedEntityCount: 0 };
  }

  const groups = new Map<number, HarvestEntity[]>();
  for (let i = 0; i < active.length; i += 1) {
    const root = find(i);
    let list = groups.get(root);
    if (!list) {
      list = [];
      groups.set(root, list);
    }
    list.push(active[i]!);
  }

  const mergedEntities: HarvestEntity[] = [];
  let absorbedEntityCount = 0;

  for (const group of groups.values()) {
    if (group.length === 1) {
      mergedEntities.push(group[0]!);
      continue;
    }
    absorbedEntityCount += group.length - 1;
    // Prefer confirmed, then largest member count, then richest canonicalName
    const sorted = [...group].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'confirmed' ? -1 : 1;
      if (a.memberRefs.length !== b.memberRefs.length) {
        return b.memberRefs.length - a.memberRefs.length;
      }
      return b.canonicalName.length - a.canonicalName.length;
    });
    const winner = sorted[0]!;
    const memberByHash = new Map<string, HarvestEntity['memberRefs'][number]>();
    const aliases = new Set<string>(winner.aliases);
    const conflictByKey = new Map<string, HarvestEntity['conflictFlags'][number]>();
    let bestDesc = winner.visualDescriptor;

    for (const item of sorted) {
      if (item.canonicalName !== winner.canonicalName) aliases.add(item.canonicalName);
      for (const alias of item.aliases) {
        if (alias !== winner.canonicalName) aliases.add(alias);
      }
      if (item.visualDescriptor.length > bestDesc.length) {
        bestDesc = item.visualDescriptor;
      }
      for (const m of item.memberRefs) {
        const prev = memberByHash.get(m.contentHash);
        if (!prev || (prev.elementIndex === undefined && m.elementIndex !== undefined)) {
          memberByHash.set(m.contentHash, m);
        }
      }
      for (const f of item.conflictFlags) {
        conflictByKey.set(`${f.itemId}::${f.source}`, f);
      }
    }

    mergedEntities.push({
      ...winner,
      visualDescriptor: bestDesc,
      aliases: [...aliases],
      memberRefs: [...memberByHash.values()],
      conflictFlags: [...conflictByKey.values()],
      updatedAt: options.nowIso,
    });
  }

  // Keep rejected/merged entities untouched
  const inactive = entities.filter((e) => e.status === 'rejected' || Boolean(e.mergedIntoId));
  return {
    entities: [...mergedEntities, ...inactive],
    mergedPairCount,
    absorbedEntityCount,
  };
}
