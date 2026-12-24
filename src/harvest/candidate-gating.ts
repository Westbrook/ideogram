/**
 * Pure SSR-safe zero-LLM candidate pre-gating and `N=4` comparison batch packer.
 *
 * Keeps cross-image discovery strictly local/zero-LLM by combining sidecar identity
 * token overlap, OKLab palette similarity, and perceptual `dHash` distance before
 * packing uncompared card pairs into `N=4` (cap `N=6`) comparison waves.
 */
import {
  HARVEST_PHASE2_DEFAULTS,
  type HarvestObservationRecord,
  type HarvestReferenceCard,
} from '../schema/harvest-types.js';
import { computeMeanMinPaletteDeltaE, hammingDistanceHex64 } from './oklab-color.js';

export interface CandidateAffinityWeights {
  readonly identityWeight: number;
  readonly colorWeight: number;
  readonly dHashWeight: number;
}

export const DEFAULT_AFFINITY_WEIGHTS: CandidateAffinityWeights = Object.freeze({
  identityWeight: 0.45,
  colorWeight: 0.3,
  dHashWeight: 0.25,
});

export interface CandidateBatchPackOptions {
  readonly scope: 'collection' | 'project';
  readonly batchSize?: number;
  readonly batchCap?: number;
  readonly minAffinityScore?: number;
  readonly maxBatches?: number;
  readonly alreadyComparedPairKeys?: ReadonlySet<string>;
  readonly weights?: CandidateAffinityWeights;
}

export interface PackedComparisonBatch {
  readonly cards: readonly HarvestReferenceCard[];
  readonly pairKeys: readonly string[];
  readonly meanAffinity: number;
}

export function canonicalPairKey(hashA: string, hashB: string): string {
  return hashA < hashB ? `${hashA}::${hashB}` : `${hashB}::${hashA}`;
}

function normalizePhraseTokens(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2);
}

function collectIdentityTokens(obs: HarvestObservationRecord | null): Set<string> {
  const tokens = new Set<string>();
  if (!obs) return tokens;
  const sidecar = obs.observation.sidecar;
  for (const el of sidecar.elements) {
    if (el.identity) {
      for (const tok of normalizePhraseTokens(el.identity)) tokens.add(tok);
    }
  }
  for (const phrase of [...sidecar.characters, ...sidecar.costumes, ...sidecar.locations]) {
    for (const tok of normalizePhraseTokens(phrase)) tokens.add(tok);
  }
  return tokens;
}

function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const tok of a) {
    if (b.has(tok)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function scoreCardPairAffinity(
  cardA: HarvestReferenceCard,
  obsA: HarvestObservationRecord | null,
  cardB: HarvestReferenceCard,
  obsB: HarvestObservationRecord | null,
  weights: CandidateAffinityWeights = DEFAULT_AFFINITY_WEIGHTS,
): number {
  const identityScore = jaccardSimilarity(collectIdentityTokens(obsA), collectIdentityTokens(obsB));
  const deltaE = computeMeanMinPaletteDeltaE(
    cardA.stage0Report.globalPalette,
    cardB.stage0Report.globalPalette,
  );
  const colorScore = deltaE === null ? 0 : 1 - clamp01(deltaE / 0.2);
  const hamming = hammingDistanceHex64(
    cardA.stage0Report.dHashHex64,
    cardB.stage0Report.dHashHex64,
  );
  const dHashScore = 1 - clamp01(hamming / 64);

  const wSum = weights.identityWeight + weights.colorWeight + weights.dHashWeight;
  if (wSum <= 0) return 0;
  return (
    (identityScore * weights.identityWeight +
      colorScore * weights.colorWeight +
      dHashScore * weights.dHashWeight) /
    wSum
  );
}

/**
 * Greedily packs highest-affinity uncompared cards into `N=4` (cap `N=6`) comparison batches.
 * Skips pairs already recorded in `alreadyComparedPairKeys` and respects `minAffinityScore`.
 */
export function packComparisonBatches(
  cards: readonly HarvestReferenceCard[],
  observationsByHash: ReadonlyMap<string, HarvestObservationRecord>,
  options: CandidateBatchPackOptions,
): readonly PackedComparisonBatch[] {
  const batchCap = Math.min(
    HARVEST_PHASE2_DEFAULTS.compareBatchCap,
    Math.max(2, options.batchCap ?? HARVEST_PHASE2_DEFAULTS.compareBatchCap),
  );
  const batchSize = Math.min(
    batchCap,
    Math.max(2, options.batchSize ?? HARVEST_PHASE2_DEFAULTS.compareBatchSize),
  );
  const minAffinity = options.minAffinityScore ?? HARVEST_PHASE2_DEFAULTS.minAffinityScore;
  const maxBatches = options.maxBatches ?? HARVEST_PHASE2_DEFAULTS.maxAutoCompareBatchesPerWave;
  const compared = options.alreadyComparedPairKeys ?? new Set<string>();
  const weights = options.weights ?? DEFAULT_AFFINITY_WEIGHTS;

  // Deduplicate by contentHash so identical images never waste comparison slots
  const uniqueCards: HarvestReferenceCard[] = [];
  const seenHashes = new Set<string>();
  for (const card of cards) {
    if (seenHashes.has(card.contentHash)) continue;
    seenHashes.add(card.contentHash);
    uniqueCards.push(card);
  }
  if (uniqueCards.length < 2) return [];

  interface ScoredEdge {
    readonly a: HarvestReferenceCard;
    readonly b: HarvestReferenceCard;
    readonly key: string;
    readonly score: number;
  }

  const edges: ScoredEdge[] = [];
  for (let i = 0; i < uniqueCards.length; i += 1) {
    const a = uniqueCards[i]!;
    const obsA = observationsByHash.get(a.contentHash) ?? null;
    for (let j = i + 1; j < uniqueCards.length; j += 1) {
      const b = uniqueCards[j]!;
      if (options.scope === 'collection' && a.collectionId !== b.collectionId) {
        continue;
      }
      const key = canonicalPairKey(a.contentHash, b.contentHash);
      if (compared.has(key)) continue;
      const obsB = observationsByHash.get(b.contentHash) ?? null;
      const score = scoreCardPairAffinity(a, obsA, b, obsB, weights);
      if (score >= minAffinity) {
        edges.push({ a, b, key, score });
      }
    }
  }

  edges.sort((x, y) => y.score - x.score);

  const batches: PackedComparisonBatch[] = [];
  const scheduledPairKeys = new Set<string>();

  for (const seed of edges) {
    if (batches.length >= maxBatches) break;
    if (scheduledPairKeys.has(seed.key)) continue;

    const group: HarvestReferenceCard[] = [seed.a, seed.b];
    const groupHashes = new Set<string>([seed.a.contentHash, seed.b.contentHash]);

    // Greedily add highest-affinity neighbors sharing the scope
    for (const candidate of uniqueCards) {
      if (group.length >= batchSize) break;
      if (groupHashes.has(candidate.contentHash)) continue;
      if (options.scope === 'collection' && candidate.collectionId !== seed.a.collectionId) {
        continue;
      }

      let total = 0;
      let uncomparedCount = 0;
      const obsCand = observationsByHash.get(candidate.contentHash) ?? null;
      for (const member of group) {
        const key = canonicalPairKey(member.contentHash, candidate.contentHash);
        if (!compared.has(key) && !scheduledPairKeys.has(key)) {
          const obsMem = observationsByHash.get(member.contentHash) ?? null;
          total += scoreCardPairAffinity(member, obsMem, candidate, obsCand, weights);
          uncomparedCount += 1;
        }
      }
      if (uncomparedCount > 0 && total / uncomparedCount >= minAffinity) {
        group.push(candidate);
        groupHashes.add(candidate.contentHash);
      }
    }

    const pairKeys: string[] = [];
    let scoreSum = 0;
    let scoreCount = 0;
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const gA = group[i]!;
        const gB = group[j]!;
        const key = canonicalPairKey(gA.contentHash, gB.contentHash);
        pairKeys.push(key);
        scheduledPairKeys.add(key);
        scoreSum += scoreCardPairAffinity(
          gA,
          observationsByHash.get(gA.contentHash) ?? null,
          gB,
          observationsByHash.get(gB.contentHash) ?? null,
          weights,
        );
        scoreCount += 1;
      }
    }

    batches.push({
      cards: group,
      pairKeys,
      meanAffinity: scoreCount > 0 ? scoreSum / scoreCount : 0,
    });
  }

  return batches;
}
