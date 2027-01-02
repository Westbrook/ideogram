/**
 * SSR-safe suite specification, manifest validation, ground-truth derivation, and
 * entity-aligned pairwise scoring for Phase 4B Suite 14 (`harvest-clustering-v1`).
 *
 * Uses greedy best-first Jaccard cluster-to-GT alignment (mirroring `matchBoundingBoxes`
 * in `harvest-eval-scoring.ts`) so multi-entity fixtures do not mask false merges/splits.
 */
import type { HarvestEntity, HarvestEvalFixtureEntry } from '../schema/harvest-types.js';
import type {
  EvalCaseSpec,
  EvalScoreCheck,
  EvalStrategySpec,
  EvalSuiteSpec,
} from './eval-metrics.js';

export const HARVEST_CLUSTERING_SUITE_ID = 'harvest-clustering-v1';
export const HARVEST_CLUSTERING_PASS_THRESHOLD = 75;
export const MAX_CLUSTERING_CONFIRM_PROBES_PER_SET = 96;

export const CLUSTERING_EVALUATED_KINDS = ['character', 'costume', 'location'] as const;
export type ClusteringEvaluatedKind = (typeof CLUSTERING_EVALUATED_KINDS)[number];

export type HarvestClusteringArmId =
  | 'harvest-default'
  | 'batch-n6'
  | 'confirm-prune'
  | 'batch-n6-prune'
  | 'batch-n6-label-merge';

export const MAX_CLUSTERING_LABEL_PAIRS_PER_SET = 64;

export interface HarvestClusteringArmSpec {
  readonly id: HarvestClusteringArmId;
  readonly label: string;
  readonly description: string;
  readonly batchSize: 4 | 6;
  readonly minAffinityScore: number;
  readonly confirmThreshold: number;
  readonly pruneConflicts: boolean;
  readonly mergeSimilarLabels?: boolean;
  readonly labelMergeThreshold?: number;
}

export const HARVEST_CLUSTERING_ARMS: readonly HarvestClusteringArmSpec[] = Object.freeze([
  {
    id: 'harvest-default',
    label: 'Harvest Default (N=4, Flag)',
    description:
      'Mirror of live /harvest defaults (HARVEST_PHASE2_DEFAULTS): batchSize=4, minAffinity=0.35, confirm=0.70, flag-only.',
    batchSize: 4,
    minAffinityScore: 0.35,
    confirmThreshold: 0.7,
    pruneConflicts: false,
  },
  {
    id: 'batch-n6',
    label: 'Batch N=6 (Flag)',
    description:
      'Tests packing up to the N=6 comparison batch cap (minAffinity=0.35, confirm=0.70, flag-only).',
    batchSize: 6,
    minAffinityScore: 0.35,
    confirmThreshold: 0.7,
    pruneConflicts: false,
  },
  {
    id: 'confirm-prune',
    label: 'Confirm Prune (N=4, Prune)',
    description:
      'Drops d1-omni:2b-flagged conflicts (confirmed === false or confidence < 0.70) and clusters falling below 2 members.',
    batchSize: 4,
    minAffinityScore: 0.35,
    confirmThreshold: 0.7,
    pruneConflicts: true,
  },
  {
    id: 'batch-n6-prune',
    label: 'Batch N=6 + Prune',
    description:
      'Combines N=6 comparison batching with d1-omni:2b conflict pruning (minAffinity=0.35, confirm=0.70, prune=true).',
    batchSize: 6,
    minAffinityScore: 0.35,
    confirmThreshold: 0.7,
    pruneConflicts: true,
  },
  {
    id: 'batch-n6-label-merge',
    label: 'Batch N=6 + Prune + Label Merge',
    description:
      'Adds d1-omni:2b text-only label-proximity merging (threshold >= 0.70) after N=6 compare + conflict pruning to collapse duplicate cross-batch clusters.',
    batchSize: 6,
    minAffinityScore: 0.35,
    confirmThreshold: 0.7,
    pruneConflicts: true,
    mergeSimilarLabels: true,
    labelMergeThreshold: 0.7,
  },
]);

export function getHarvestClusteringArmSpec(
  armId: HarvestClusteringArmId,
): HarvestClusteringArmSpec | undefined {
  return HARVEST_CLUSTERING_ARMS.find((a) => a.id === armId);
}

export interface HarvestGroundTruthCluster {
  readonly entityId: string;
  readonly kind: string;
  readonly canonicalLabel: string;
  readonly fixtureIds: readonly string[];
  readonly recurring: boolean;
}

export interface HarvestClusteringManifestSet {
  readonly setId: string;
  readonly title: string;
  readonly description: string;
  readonly sourceManifest?: string;
  readonly fixtureIds: readonly string[];
  readonly groundTruthClusters?: readonly HarvestGroundTruthCluster[];
  readonly availableFixtureIds?: readonly string[];
  readonly missingFixtureIds?: readonly string[];
  readonly availableOnDisk?: boolean;
}

export interface HarvestClusteringManifest {
  readonly manifestKind: 'harvest-clustering-v1';
  readonly description: string;
  readonly sets: readonly HarvestClusteringManifestSet[];
}

export interface HarvestClusteringValidationIssue {
  readonly setId: string;
  readonly message: string;
}

export interface HarvestClusteringFalseMerge {
  readonly kind: ClusteringEvaluatedKind;
  readonly fixtureA: string;
  readonly fixtureB: string;
  readonly predictedClusterLabel: string;
  readonly matchedGroundTruthEntityId: string | null;
  readonly minConfirmConfidence: number | null;
}

export interface HarvestClusteringFalseSplit {
  readonly kind: ClusteringEvaluatedKind;
  readonly fixtureA: string;
  readonly fixtureB: string;
  readonly groundTruthEntityId: string;
  readonly splitClusterLabels: readonly string[];
}

export interface HarvestClusteringKindMetrics {
  readonly kind: ClusteringEvaluatedKind;
  readonly tp: number;
  readonly fp: number;
  readonly fn: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
}

export interface HarvestClusteringPredictedCluster {
  readonly entityId: string;
  readonly kind: string;
  readonly canonicalName: string;
  readonly visualDescriptor: string;
  readonly memberFixtureIds: readonly string[];
  readonly matchedGroundTruthEntityId: string | null;
  readonly jaccardToMatchedGt: number;
  readonly memberConfirmConfidence: Readonly<Record<string, number | null>>;
  readonly conflictCount: number;
}

export interface HarvestClusteringAuditMetrics {
  readonly setId: string;
  readonly armId: HarvestClusteringArmId;
  readonly batchSize: 4 | 6;
  readonly pruneConflicts: boolean;
  readonly compareBatchCount: number;
  readonly uncomparedPairCount: number;
  readonly crossBatchSplitCount: number;
  readonly conflictFlagCount: number;
  readonly prunedMemberCount: number;
  readonly nullConfirmOutcomeCount: number;
  readonly truncatedConfirmProbes: number;
  readonly labelProbePairCount?: number;
  readonly labelMergeCount?: number;
  readonly microPrecision: number;
  readonly microRecall: number;
  readonly microF1: number;
  readonly macroF1: number;
  readonly singletonDecoyResistance: number;
  readonly byKind: readonly HarvestClusteringKindMetrics[];
  readonly predictedClusters: readonly HarvestClusteringPredictedCluster[];
  readonly falseMerges: readonly HarvestClusteringFalseMerge[];
  readonly falseSplits: readonly HarvestClusteringFalseSplit[];
  readonly ungradedLinkCount: number;
}

/**
 * Raw manifest fixture shape supporting both `harvest-phase1-manifest.json` (`entities[]`)
 * and `HarvestEvalFixtureEntry` (`entityClusters[]`).
 */
export interface RawManifestFixtureLike {
  readonly fixtureId: string;
  readonly entities?: readonly {
    readonly entityId: string;
    readonly kind: string;
    readonly visualDescriptor?: string;
    readonly identityName?: string;
  }[];
  readonly entityClusters?: readonly {
    readonly clusterId: string;
    readonly kind: string;
    readonly label: string;
  }[];
}

/**
 * Derives ground-truth clusters directly from the source manifest's fixture annotations
 * filtered to `setFixtureIds`. Never duplicates Harbor ground truth.
 */
export function deriveGroundTruthClustersFromFixtures(
  fixtures: readonly RawManifestFixtureLike[],
  setFixtureIds: readonly string[],
): readonly HarvestGroundTruthCluster[] {
  const allowed = new Set(setFixtureIds);
  const grouped = new Map<
    string,
    { entityId: string; kind: string; canonicalLabel: string; fixtureIds: Set<string> }
  >();

  for (const fx of fixtures) {
    if (!allowed.has(fx.fixtureId)) continue;
    if (Array.isArray(fx.entities)) {
      for (const e of fx.entities) {
        const entry = grouped.get(e.entityId) ?? {
          entityId: e.entityId,
          kind: e.kind,
          canonicalLabel: e.identityName?.trim() || e.visualDescriptor?.trim() || e.entityId,
          fixtureIds: new Set<string>(),
        };
        entry.fixtureIds.add(fx.fixtureId);
        grouped.set(e.entityId, entry);
      }
    } else if (Array.isArray(fx.entityClusters)) {
      for (const c of fx.entityClusters) {
        const entry = grouped.get(c.clusterId) ?? {
          entityId: c.clusterId,
          kind: c.kind,
          canonicalLabel: c.label || c.clusterId,
          fixtureIds: new Set<string>(),
        };
        entry.fixtureIds.add(fx.fixtureId);
        grouped.set(c.clusterId, entry);
      }
    }
  }

  return [...grouped.values()]
    .map((entry) => {
      const sortedIds = [...entry.fixtureIds].sort();
      return {
        entityId: entry.entityId,
        kind: entry.kind,
        canonicalLabel: entry.canonicalLabel,
        fixtureIds: sortedIds,
        recurring: sortedIds.length >= 2,
      };
    })
    .sort((a, b) => a.entityId.localeCompare(b.entityId));
}

export function validateHarvestClusteringManifest(
  sets: readonly HarvestClusteringManifestSet[],
  availableFixtureIds?: ReadonlySet<string>,
): readonly HarvestClusteringValidationIssue[] {
  const issues: HarvestClusteringValidationIssue[] = [];
  const seenSetIds = new Set<string>();

  for (const set of sets) {
    if (!set.setId.trim()) {
      issues.push({ setId: '(empty)', message: 'Set is missing a setId.' });
      continue;
    }
    if (seenSetIds.has(set.setId)) {
      issues.push({ setId: set.setId, message: `Duplicate setId "${set.setId}".` });
    }
    seenSetIds.add(set.setId);

    const uniqueIds = new Set(set.fixtureIds);
    if (uniqueIds.size < 2) {
      issues.push({
        setId: set.setId,
        message: `Set "${set.setId}" must contain at least 2 unique fixtureIds (got ${uniqueIds.size}).`,
      });
    }

    if (availableFixtureIds) {
      for (const fxId of uniqueIds) {
        if (!availableFixtureIds.has(fxId)) {
          issues.push({
            setId: set.setId,
            message: `Fixture "${fxId}" not found in source manifest.`,
          });
        }
      }
    }

    if (set.groundTruthClusters) {
      const seenEntityIds = new Set<string>();
      for (const gt of set.groundTruthClusters) {
        if (seenEntityIds.has(gt.entityId)) {
          issues.push({
            setId: set.setId,
            message: `Duplicate ground-truth entityId "${gt.entityId}".`,
          });
        }
        seenEntityIds.add(gt.entityId);
        const gtUnique = new Set(gt.fixtureIds);
        if (gt.recurring && gtUnique.size < 2) {
          issues.push({
            setId: set.setId,
            message: `Recurring cluster "${gt.entityId}" has fewer than 2 unique fixtureIds.`,
          });
        }
      }
    }
  }

  return issues;
}

function armToStrategy(arm: HarvestClusteringArmSpec): EvalStrategySpec {
  return {
    id: arm.id,
    label: arm.label,
    description: arm.description,
    stimulus: 'ollama-vision',
  };
}

export function buildHarvestClusteringSuiteSpec(
  sets: readonly HarvestClusteringManifestSet[] = [],
): EvalSuiteSpec {
  const cases: EvalCaseSpec[] = sets.map((set) => {
    const gt = set.groundTruthClusters ?? [];
    const recurringCount = gt.filter(
      (c) => c.recurring && CLUSTERING_EVALUATED_KINDS.includes(c.kind as ClusteringEvaluatedKind),
    ).length;
    return {
      id: set.setId,
      suiteId: HARVEST_CLUSTERING_SUITE_ID,
      title: set.title,
      description: `${set.fixtureIds.length} fixtures · ${recurringCount} recurring clusters (character/costume/location)`,
      topology: 'strategy-shootout',
      fixtureIds: set.fixtureIds,
      targetAssertions: [
        'Entity-aligned micro-averaged pairwise F1 (50 pts)',
        'Micro-averaged pairwise precision penalizing false merges (25 pts)',
        'Micro-averaged pairwise recall penalizing false splits (15 pts)',
        'Singleton decoy resistance (10 pts)',
      ],
      strategies: HARVEST_CLUSTERING_ARMS.map(armToStrategy),
    };
  });

  return {
    id: HARVEST_CLUSTERING_SUITE_ID,
    title: '14. Multi-Image Ontology Clustering',
    category: 'harvest',
    trackKind: 'harvest-clustering',
    summary:
      '3-wave set-level clustering evaluation over the shared /harvest reducer comparing harvest-default (N=4, flag), batch-n6 (N=6, flag), and confirm-prune (N=4, prune) with entity-aligned pairwise Precision, Recall, F1, and singleton decoy resistance.',
    cases,
  };
}

function canonicalFixturePairKey(a: string, b: string): readonly [string, string, string] {
  const first = a <= b ? a : b;
  const second = a <= b ? b : a;
  return [first, second, `${first}::${second}`];
}

function unorderedPairs(ids: readonly string[]): Map<string, readonly [string, string]> {
  const unique = [...new Set(ids)].sort();
  const out = new Map<string, readonly [string, string]>();
  for (let i = 0; i < unique.length; i += 1) {
    for (let j = i + 1; j < unique.length; j += 1) {
      const [a, b, key] = canonicalFixturePairKey(unique[i]!, unique[j]!);
      out.set(key, [a, b]);
    }
  }
  return out;
}

function fixtureSetJaccard(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): {
  readonly jaccard: number;
  readonly intersection: number;
} {
  let intersection = 0;
  for (const id of a) {
    if (b.has(id)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return { jaccard: union > 0 ? intersection / union : 0, intersection };
}

function computePrf(
  tp: number,
  fp: number,
  fn: number,
): {
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
} {
  if (tp + fp === 0 && tp + fn === 0) {
    return { precision: 1, recall: 1, f1: 1 };
  }
  if (tp + fp === 0 && tp + fn > 0) {
    return { precision: 1, recall: 0, f1: 0 };
  }
  if (tp + fp > 0 && tp + fn === 0) {
    return { precision: 0, recall: 1, f1: 0 };
  }
  const precision = tp / (tp + fp);
  const recall = tp / (tp + fn);
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1 };
}

export interface ScoreHarvestClusteringInput {
  readonly setId: string;
  readonly arm: HarvestClusteringArmSpec;
  readonly predictedEntities: readonly HarvestEntity[];
  readonly groundTruthClusters: readonly HarvestGroundTruthCluster[];
  readonly confirmConfidenceByClusterHash?: Readonly<
    Record<string, Readonly<Record<string, number | null>>>
  >;
  readonly compareBatchCount: number;
  readonly uncomparedPairCount: number;
  readonly conflictFlagCount: number;
  readonly prunedMemberCount: number;
  readonly nullConfirmOutcomeCount: number;
  readonly truncatedConfirmProbes: number;
  readonly labelProbePairCount?: number;
  readonly labelMergeCount?: number;
}

export interface ScoreHarvestClusteringOutput {
  readonly compositeScore: number;
  readonly passed: boolean;
  readonly scoreBreakdown: readonly EvalScoreCheck[];
  readonly audit: HarvestClusteringAuditMetrics;
}

export function scoreHarvestClusteringTrial(
  input: ScoreHarvestClusteringInput,
): ScoreHarvestClusteringOutput {
  const validPreds = input.predictedEntities.filter(
    (e) => e.mergedIntoId === null && e.memberRefs.length >= 2,
  );
  const evaluatedKindSet = new Set<string>(CLUSTERING_EVALUATED_KINDS);
  const ungradedLinkCount = validPreds.filter((e) => !evaluatedKindSet.has(e.kind)).length;

  let totalTp = 0;
  let totalFp = 0;
  let totalFn = 0;
  let crossBatchSplitCount = 0;

  const byKind: HarvestClusteringKindMetrics[] = [];
  const falseMerges: HarvestClusteringFalseMerge[] = [];
  const falseSplits: HarvestClusteringFalseSplit[] = [];
  const predictedClusterSummaries: HarvestClusteringPredictedCluster[] = [];

  let singletonTotal = 0;
  let singletonLinked = 0;

  for (const kind of CLUSTERING_EVALUATED_KINDS) {
    const predsOfKind = validPreds.filter((e) => e.kind === kind);
    const gtRecurring = input.groundTruthClusters.filter((g) => g.kind === kind && g.recurring);
    const gtSingletons = input.groundTruthClusters.filter((g) => g.kind === kind && !g.recurring);

    const predSets = predsOfKind.map((p) => new Set(p.memberRefs.map((m) => m.itemId)));
    const gtSets = gtRecurring.map((g) => new Set(g.fixtureIds));

    // Deterministic greedy best-first Jaccard alignment (mirrors matchBoundingBoxes)
    const candidates: Array<{
      pIdx: number;
      gIdx: number;
      jaccard: number;
      intersection: number;
      gtId: string;
      predName: string;
    }> = [];

    for (let p = 0; p < predsOfKind.length; p += 1) {
      for (let g = 0; g < gtRecurring.length; g += 1) {
        const { jaccard, intersection } = fixtureSetJaccard(predSets[p]!, gtSets[g]!);
        if (jaccard > 0) {
          candidates.push({
            pIdx: p,
            gIdx: g,
            jaccard,
            intersection,
            gtId: gtRecurring[g]!.entityId,
            predName: predsOfKind[p]!.canonicalName,
          });
        }
      }
    }

    candidates.sort((a, b) => {
      if (b.jaccard !== a.jaccard) return b.jaccard - a.jaccard;
      if (b.intersection !== a.intersection) return b.intersection - a.intersection;
      if (a.gtId !== b.gtId) return a.gtId.localeCompare(b.gtId);
      return a.predName.localeCompare(b.predName);
    });

    const usedPred = new Set<number>();
    const usedGt = new Set<number>();
    const predToGt = new Map<number, number>();
    const predToJaccard = new Map<number, number>();

    for (const c of candidates) {
      if (usedPred.has(c.pIdx) || usedGt.has(c.gIdx)) continue;
      usedPred.add(c.pIdx);
      usedGt.add(c.gIdx);
      predToGt.set(c.pIdx, c.gIdx);
      predToJaccard.set(c.pIdx, c.jaccard);
    }

    let kindTp = 0;
    let kindFp = 0;
    let kindFn = 0;

    // Cross-batch split count: unmatched predicted clusters overlapping an already-matched GT
    for (let p = 0; p < predsOfKind.length; p += 1) {
      const pred = predsOfKind[p]!;
      const pSet = predSets[p]!;
      const confMap = input.confirmConfidenceByClusterHash?.[pred.entityId] ?? {};
      const memberConfByFixture: Record<string, number | null> = {};
      for (const m of pred.memberRefs) {
        memberConfByFixture[m.itemId] = confMap[m.contentHash] ?? null;
      }
      const matchedGtIdx = predToGt.get(p);
      predictedClusterSummaries.push({
        entityId: pred.entityId,
        kind: pred.kind,
        canonicalName: pred.canonicalName,
        visualDescriptor: pred.visualDescriptor,
        memberFixtureIds: [...pSet].sort(),
        matchedGroundTruthEntityId:
          matchedGtIdx !== undefined ? gtRecurring[matchedGtIdx]!.entityId : null,
        jaccardToMatchedGt: Number((predToJaccard.get(p) ?? 0).toFixed(4)),
        memberConfirmConfidence: memberConfByFixture,
        conflictCount: pred.conflictFlags.length,
      });

      if (matchedGtIdx !== undefined) {
        const gt = gtRecurring[matchedGtIdx]!;
        const pPairs = unorderedPairs([...pSet]);
        const gPairs = unorderedPairs(gt.fixtureIds);
        const minConfVals = Object.values(memberConfByFixture).filter(
          (v): v is number => typeof v === 'number' && Number.isFinite(v),
        );
        const minConfirmConfidence = minConfVals.length > 0 ? Math.min(...minConfVals) : null;

        for (const [key, [fxA, fxB]] of pPairs.entries()) {
          if (gPairs.has(key)) {
            kindTp += 1;
          } else {
            kindFp += 1;
            falseMerges.push({
              kind,
              fixtureA: fxA,
              fixtureB: fxB,
              predictedClusterLabel: pred.canonicalName,
              matchedGroundTruthEntityId: gt.entityId,
              minConfirmConfidence,
            });
          }
        }
        for (const [key, [fxA, fxB]] of gPairs.entries()) {
          if (!pPairs.has(key)) {
            kindFn += 1;
            const splitLabels = predsOfKind
              .filter((_, idx) => {
                const matchedIdx = predToGt.get(idx);
                if (matchedIdx !== undefined && matchedIdx !== matchedGtIdx) return false;
                return predSets[idx]!.has(fxA) || predSets[idx]!.has(fxB);
              })
              .map((other) => other.canonicalName);
            falseSplits.push({
              kind,
              fixtureA: fxA,
              fixtureB: fxB,
              groundTruthEntityId: gt.entityId,
              splitClusterLabels: [...new Set(splitLabels)],
            });
          }
        }
      } else {
        // Unmatched predicted cluster -> all pairs are false merges
        const pPairs = unorderedPairs([...pSet]);
        const minConfVals = Object.values(memberConfByFixture).filter(
          (v): v is number => typeof v === 'number' && Number.isFinite(v),
        );
        const minConfirmConfidence = minConfVals.length > 0 ? Math.min(...minConfVals) : null;
        for (const [, [fxA, fxB]] of pPairs.entries()) {
          kindFp += 1;
          falseMerges.push({
            kind,
            fixtureA: fxA,
            fixtureB: fxB,
            predictedClusterLabel: pred.canonicalName,
            matchedGroundTruthEntityId: null,
            minConfirmConfidence,
          });
        }
        const overlapsMatchedGt = gtRecurring.some(
          (_, gIdx) => usedGt.has(gIdx) && fixtureSetJaccard(pSet, gtSets[gIdx]!).intersection >= 1,
        );
        if (overlapsMatchedGt) crossBatchSplitCount += 1;
      }
    }

    // Unmatched recurring GT clusters -> all pairs are false splits
    for (let g = 0; g < gtRecurring.length; g += 1) {
      if (usedGt.has(g)) continue;
      const gt = gtRecurring[g]!;
      const gPairs = unorderedPairs(gt.fixtureIds);
      for (const [, [fxA, fxB]] of gPairs.entries()) {
        kindFn += 1;
        const splitLabels = predsOfKind
          .filter((_, idx) => {
            if (predToGt.get(idx) !== undefined) return false;
            return predSets[idx]!.has(fxA) || predSets[idx]!.has(fxB);
          })
          .map((other) => other.canonicalName);
        falseSplits.push({
          kind,
          fixtureA: fxA,
          fixtureB: fxB,
          groundTruthEntityId: gt.entityId,
          splitClusterLabels: [...new Set(splitLabels)],
        });
      }
    }

    // Singleton decoy resistance: singletons on fixtures that have NO recurring entity of this kind
    const recurringFixturesOfKind = new Set<string>();
    for (const gt of gtRecurring) {
      for (const fxId of gt.fixtureIds) recurringFixturesOfKind.add(fxId);
    }
    const allPredFixturesOfKind = new Set<string>();
    for (const pSet of predSets) {
      for (const fxId of pSet) allPredFixturesOfKind.add(fxId);
    }
    for (const sg of gtSingletons) {
      const fxId = sg.fixtureIds[0];
      if (!fxId || recurringFixturesOfKind.has(fxId)) continue;
      singletonTotal += 1;
      if (allPredFixturesOfKind.has(fxId)) singletonLinked += 1;
    }

    const prf = computePrf(kindTp, kindFp, kindFn);
    byKind.push({
      kind,
      tp: kindTp,
      fp: kindFp,
      fn: kindFn,
      precision: Number(prf.precision.toFixed(4)),
      recall: Number(prf.recall.toFixed(4)),
      f1: Number(prf.f1.toFixed(4)),
    });
    totalTp += kindTp;
    totalFp += kindFp;
    totalFn += kindFn;
  }

  const micro = computePrf(totalTp, totalFp, totalFn);
  const macroF1 = byKind.length > 0 ? byKind.reduce((acc, k) => acc + k.f1, 0) / byKind.length : 1;
  const singletonDecoyResistance =
    singletonTotal > 0 ? Math.max(0, Math.min(1, 1 - singletonLinked / singletonTotal)) : 1;

  const f1Pts = Number((micro.f1 * 50).toFixed(2));
  const precPts = Number((micro.precision * 25).toFixed(2));
  const recPts = Number((micro.recall * 15).toFixed(2));
  const decoyPts = Number((singletonDecoyResistance * 10).toFixed(2));
  const compositeScore = Number((f1Pts + precPts + recPts + decoyPts).toFixed(1));
  const passed = compositeScore >= HARVEST_CLUSTERING_PASS_THRESHOLD;

  const scoreBreakdown: EvalScoreCheck[] = [
    {
      id: 'micro_f1',
      label: 'Micro Pairwise F1',
      earned: f1Pts,
      max: 50,
      passed: micro.f1 >= 0.75,
      kind: 'points',
      reason: `F1=${micro.f1.toFixed(3)} (TP=${totalTp}, FP=${totalFp}, FN=${totalFn})`,
    },
    {
      id: 'micro_precision',
      label: 'Micro Pairwise Precision',
      earned: precPts,
      max: 25,
      passed: micro.precision >= 0.8,
      kind: 'points',
      reason: `P=${micro.precision.toFixed(3)} (${totalFp} false merges)`,
    },
    {
      id: 'micro_recall',
      label: 'Micro Pairwise Recall',
      earned: recPts,
      max: 15,
      passed: micro.recall >= 0.7,
      kind: 'points',
      reason: `R=${micro.recall.toFixed(3)} (${totalFn} false splits)`,
    },
    {
      id: 'singleton_decoy_resistance',
      label: 'Singleton Decoy Resistance',
      earned: decoyPts,
      max: 10,
      passed: singletonDecoyResistance >= 0.85,
      kind: 'points',
      reason:
        singletonTotal > 0
          ? `${singletonTotal - singletonLinked}/${singletonTotal} singleton-only decoys unlinked`
          : 'No singleton-only decoys in set (default 1.00)',
    },
    {
      id: 'compare-batch-summary',
      label: 'Compare Batches',
      earned: 0,
      max: 0,
      passed: input.compareBatchCount > 0,
      kind: 'info',
      reason: `${input.compareBatchCount} batch(es), ${input.uncomparedPairCount} uncompared pair(s)`,
    },
    {
      id: 'cross-batch-splits',
      label: 'Cross-Batch Splits',
      earned: 0,
      max: 0,
      passed: crossBatchSplitCount === 0,
      kind: 'info',
      reason: `${crossBatchSplitCount} unmatched overlapping cluster(s)`,
    },
    {
      id: 'confirm-diagnostics',
      label: 'd1-omni:2b Confirm Diagnostics',
      earned: 0,
      max: 0,
      passed: input.nullConfirmOutcomeCount === 0 && input.truncatedConfirmProbes === 0,
      kind: 'info',
      reason: `${input.conflictFlagCount} flag(s), ${input.prunedMemberCount} pruned, ${input.nullConfirmOutcomeCount} null, ${input.truncatedConfirmProbes} truncated`,
    },
    ...(input.arm.mergeSimilarLabels
      ? [
          {
            id: 'label-merge-diagnostics',
            label: 'd1-omni:2b Label-Proximity Merge',
            earned: 0,
            max: 0,
            passed: true,
            kind: 'info' as const,
            reason: `${input.labelMergeCount ?? 0} cluster pair(s) merged from ${input.labelProbePairCount ?? 0} scored label pair(s)`,
          },
        ]
      : []),
  ];

  return {
    compositeScore,
    passed,
    scoreBreakdown,
    audit: {
      setId: input.setId,
      armId: input.arm.id,
      batchSize: input.arm.batchSize,
      pruneConflicts: input.arm.pruneConflicts,
      compareBatchCount: input.compareBatchCount,
      uncomparedPairCount: input.uncomparedPairCount,
      crossBatchSplitCount,
      conflictFlagCount: input.conflictFlagCount,
      prunedMemberCount: input.prunedMemberCount,
      nullConfirmOutcomeCount: input.nullConfirmOutcomeCount,
      truncatedConfirmProbes: input.truncatedConfirmProbes,
      ...(input.labelProbePairCount !== undefined
        ? { labelProbePairCount: input.labelProbePairCount }
        : {}),
      ...(input.labelMergeCount !== undefined ? { labelMergeCount: input.labelMergeCount } : {}),
      microPrecision: Number(micro.precision.toFixed(4)),
      microRecall: Number(micro.recall.toFixed(4)),
      microF1: Number(micro.f1.toFixed(4)),
      macroF1: Number(macroF1.toFixed(4)),
      singletonDecoyResistance: Number(singletonDecoyResistance.toFixed(4)),
      byKind,
      predictedClusters: predictedClusterSummaries,
      falseMerges,
      falseSplits,
      ungradedLinkCount,
    },
  };
}

/**
 * Convenience helper converting a `HarvestEvalFixtureEntry[]` manifest list into a
 * `RawManifestFixtureLike[]` array for `deriveGroundTruthClustersFromFixtures`.
 */
export function asRawManifestFixtures(
  entries: readonly HarvestEvalFixtureEntry[],
): readonly RawManifestFixtureLike[] {
  return entries;
}
