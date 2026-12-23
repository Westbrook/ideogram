/**
 * Pure SSR-safe evaluation rubric and geometry scoring module for the
 * `/evals` `harvest-extraction` track.
 *
 * Strictly zero browser-only or Node filesystem globals.
 */
import { computeMeanMinPaletteDeltaE, hammingDistanceHex64 } from '../harvest/oklab-color.js';
import type {
  BatchComparisonResult,
  CandidateConfirmationResult,
  HarvestEvalFixtureEntry,
  HarvestGroundTruthBox,
  HarvestObservation,
  SidecarExtractionMetadata,
} from '../schema/harvest-types.js';
import type { IdeogramBBox, IdeogramElement } from '../schema/ideogram-types.js';
import { normalizeHexColor, validateCaptionPayload } from '../schema/ideogram-validator.js';
import type { EvalScoreCheck } from './eval-metrics.js';
import {
  buildFidelityUnits,
  buildIdentityUnits,
  type FidelityVerdict,
  type HarvestFidelityUnit,
  type HarvestFidelityUnitResult,
  type HarvestIdentityUnit,
  type HarvestIdentityUnitResult,
  resolveFidelity,
  resolveIdentity,
} from './harvest-eval-fidelity.js';
import { buildSidecarPairKey } from './harvest-eval-keys.js';
import { isSpanningSurfaceElementDesc } from './prompt-coherency.js';

export { buildSidecarPairKey };

export interface BBoxMatchResult {
  readonly matched: readonly {
    readonly predIdx: number;
    readonly gtIdx: number;
    readonly iou: number;
  }[];
  readonly unmatchedPredIndices: readonly number[];
  readonly unmatchedGtIndices: readonly number[];
  readonly hallucinatedCount: number;
  readonly spanningSurfaceCount: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  readonly meanMatchedIoU: number;
}

export interface HarvestSingleScoreOptions {
  /** Measured Stage 0 OKLab palette; its ΔE vs GT is recorded as a diagnostic. */
  readonly stage0Palette?: readonly string[];
  /**
   * System 1 verdicts keyed by `buildSidecarPairKey` for `attribute` and `identity` pairs. Absent
   * verdicts leave those checks at their provisional lexical score.
   */
  readonly verdicts?: ReadonlyMap<string, FidelityVerdict>;
}

export interface HarvestElementPaletteResult {
  readonly gtIndex: number;
  readonly predIndex: number | null;
  readonly deltaE: number | null;
  /** `0..1`; `0` when the box was missed or the prediction carries no palette. */
  readonly score: number;
}

/** `caption-fidelity` (30 pts) from resolved units; `unjudged` units keep the lexical score. */
export function buildCaptionFidelityCheck(
  results: readonly HarvestFidelityUnitResult[],
  score: number,
  draft: boolean,
): EvalScoreCheck {
  const satisfied = results.filter((r) => r.satisfied).length;
  const unjudged = results.filter((r) => r.status === 'unjudged').length;
  return {
    id: 'caption-fidelity',
    label: 'Caption fidelity (mustMention)',
    earned: Number((30 * score).toFixed(2)),
    max: 30,
    kind: 'points',
    passed: score >= 0.6,
    reason: `${satisfied}/${results.length} required attribute(s) stated${
      unjudged > 0 ? ` (${unjudged} awaiting System 1; provisional lexical score)` : ''
    }.${draft ? ' mustMention is a draft.' : ''}`,
  };
}

/** `identity-agreement` (10 pts) from resolved units. */
export function buildIdentityAgreementCheck(
  results: readonly HarvestIdentityUnitResult[],
  score: number,
): EvalScoreCheck {
  const agreed = results.filter((r) => r.agreed >= 1).length;
  return {
    id: 'identity-agreement',
    label: 'Element identity agreement',
    earned: Number((10 * score).toFixed(2)),
    max: 10,
    kind: 'points',
    passed: score >= 0.5,
    reason: `${agreed}/${results.length} required element(s) described as the same subject as the ground-truth descriptor (System 1; a missed box counts as disagreement).`,
  };
}

export interface HarvestSingleScoreResult {
  readonly compositeScore: number;
  readonly activeWeightSum: number;
  readonly schemaValid: boolean;
  /** `false` when a gate check (schema validity) failed. */
  readonly gatesPassed: boolean;
  readonly bboxMatch: BBoxMatchResult;
  readonly bboxExhaustive: boolean;
  readonly boxMatches: readonly {
    readonly predIndex: number;
    readonly gtIndex: number;
    readonly iou: number;
  }[];
  readonly stage0PaletteDeltaE: number | null;
  readonly globalPaletteDeltaE: number | null;
  readonly ocrCharAccuracy: number | null;
  readonly sidecarTagF1: number | null;
  readonly checks: readonly EvalScoreCheck[];
  readonly predictedBoxes: readonly HarvestGroundTruthBox[];
  /** Caption element index of each predicted box (sidecar `elementIndex` space). */
  readonly predictedElementIndices: readonly number[];
  readonly predictedPalette: readonly string[];
  readonly elementPalettes: readonly HarvestElementPaletteResult[];
  readonly fidelityUnits: readonly HarvestFidelityUnit[];
  readonly fidelityResults: readonly HarvestFidelityUnitResult[];
  readonly fidelityScore: number | null;
  readonly identityUnits: readonly HarvestIdentityUnit[];
  readonly identityResults: readonly HarvestIdentityUnitResult[];
  readonly identityScore: number | null;
}

export interface HarvestBatchPair {
  readonly kind: string;
  readonly imageA: string;
  readonly imageB: string;
}

export interface HarvestBatchScoreResult {
  readonly compositeScore: number;
  readonly activeWeightSum: number;
  readonly gatesPassed: boolean;
  readonly cooccurrenceF1: number;
  readonly precision: number;
  readonly recall: number;
  readonly bisectCount: number;
  readonly invalidImageIdCount: number;
  readonly truePositives: readonly HarvestBatchPair[];
  readonly falsePositives: readonly HarvestBatchPair[];
  readonly falseNegatives: readonly HarvestBatchPair[];
  /**
   * Predicted links that connect the right images under the wrong kind (for example a costume
   * labelled as a character). They count as correct linking and cost points only through
   * `kindAccuracy`.
   */
  readonly kindMismatches: readonly {
    readonly predictedKind: string;
    readonly groundTruthKind: string;
    readonly imageA: string;
    readonly imageB: string;
  }[];
  /** Exact-kind share of correctly linked pairs; `null` when nothing linked correctly. */
  readonly kindAccuracy: number | null;
  readonly groundTruthClusters: readonly {
    readonly clusterId: string;
    readonly kind: string;
    readonly label: string;
    readonly imageIds: readonly string[];
  }[];
  readonly checks: readonly EvalScoreCheck[];
}

export interface HarvestConfirmationKindCounts {
  readonly tp: number;
  readonly fp: number;
  readonly fn: number;
  readonly tn: number;
}

export interface HarvestConfirmationScoreResult {
  readonly compositeScore: number;
  readonly activeWeightSum: number;
  readonly gatesPassed: boolean;
  readonly completedOutcomeRatio: number;
  readonly agreementRate: number;
  readonly f1: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly specificity: number | null;
  readonly balancedAccuracy: number | null;
  readonly byKind: Readonly<Record<string, HarvestConfirmationKindCounts>>;
  readonly checks: readonly EvalScoreCheck[];
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function computeBBoxIoU(a: IdeogramBBox, b: IdeogramBBox): number {
  const y0 = Math.max(a[0], b[0]);
  const x0 = Math.max(a[1], b[1]);
  const y1 = Math.min(a[2], b[2]);
  const x1 = Math.min(a[3], b[3]);
  const inter = Math.max(0, y1 - y0) * Math.max(0, x1 - x0);
  if (inter === 0) return 0;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function bboxAreaFraction(box: IdeogramBBox): number {
  const h = Math.max(0, box[2] - box[0]) / 1000;
  const w = Math.max(0, box[3] - box[1]) / 1000;
  return h * w;
}

/**
 * Greedy best-first bipartite IoU matching (matching element `type`).
 * Sorts candidate pairs by descending IoU, breaking ties by `gtIdx` then `predIdx`,
 * and matches pairs with `IoU >= 0.50`.
 */
export function matchBoundingBoxes(
  predicted: readonly HarvestGroundTruthBox[],
  groundTruth: readonly HarvestGroundTruthBox[],
  iouThreshold = 0.5,
): BBoxMatchResult {
  const candidates: Array<{ predIdx: number; gtIdx: number; iou: number }> = [];
  for (let p = 0; p < predicted.length; p += 1) {
    const predEl = predicted[p]!;
    for (let g = 0; g < groundTruth.length; g += 1) {
      const gtEl = groundTruth[g]!;
      if (predEl.type !== gtEl.type) continue;
      const iou = computeBBoxIoU(predEl.bbox, gtEl.bbox);
      candidates.push({ predIdx: p, gtIdx: g, iou });
    }
  }

  candidates.sort((a, b) => {
    if (b.iou !== a.iou) return b.iou - a.iou;
    if (a.gtIdx !== b.gtIdx) return a.gtIdx - b.gtIdx;
    return a.predIdx - b.predIdx;
  });

  const usedPred = new Set<number>();
  const usedGt = new Set<number>();
  const matched: Array<{ predIdx: number; gtIdx: number; iou: number }> = [];
  for (const cand of candidates) {
    if (cand.iou < iouThreshold) break;
    if (usedPred.has(cand.predIdx) || usedGt.has(cand.gtIdx)) continue;
    usedPred.add(cand.predIdx);
    usedGt.add(cand.gtIdx);
    matched.push(cand);
  }

  const unmatchedPredIndices: number[] = [];
  let hallucinatedCount = 0;
  for (let p = 0; p < predicted.length; p += 1) {
    if (usedPred.has(p)) continue;
    unmatchedPredIndices.push(p);
    const predBox = predicted[p]!.bbox;
    let maxAnyIoU = 0;
    for (const gt of groundTruth) {
      const iou = computeBBoxIoU(predBox, gt.bbox);
      if (iou > maxAnyIoU) maxAnyIoU = iou;
    }
    const centerY = (predBox[0] + predBox[2]) / 2;
    const centerX = (predBox[1] + predBox[3]) / 2;
    const centerInsideGt = groundTruth.some(
      (gt) =>
        centerY >= gt.bbox[0] &&
        centerY <= gt.bbox[2] &&
        centerX >= gt.bbox[1] &&
        centerX <= gt.bbox[3],
    );
    // A box whose center sits inside a GT region is a sub-part of something labelled, not invented.
    if (maxAnyIoU < 0.15 && !centerInsideGt) hallucinatedCount += 1;
  }

  const unmatchedGtIndices: number[] = [];
  for (let g = 0; g < groundTruth.length; g += 1) {
    if (!usedGt.has(g)) unmatchedGtIndices.push(g);
  }

  let spanningSurfaceCount = 0;
  for (const pred of predicted) {
    if (
      pred.type === 'obj' &&
      isSpanningSurfaceElementDesc(pred.desc) &&
      bboxAreaFraction(pred.bbox) > 0.55
    ) {
      spanningSurfaceCount += 1;
    }
  }

  const precision = predicted.length > 0 ? matched.length / predicted.length : 0;
  const recall = groundTruth.length > 0 ? matched.length / groundTruth.length : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const meanMatchedIoU =
    matched.length > 0 ? matched.reduce((sum, item) => sum + item.iou, 0) / matched.length : 0;

  return {
    matched,
    unmatchedPredIndices,
    unmatchedGtIndices,
    hallucinatedCount,
    spanningSurfaceCount,
    precision,
    recall,
    f1,
    meanMatchedIoU,
  };
}

function normalizeOcrString(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Uint32Array(n + 1);
  const curr = new Uint32Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    prev.set(curr);
  }
  return prev[n] ?? 0;
}

function setF1(predSet: Set<string>, gtSet: Set<string>): number {
  if (gtSet.size === 0 && predSet.size === 0) return 1;
  if (gtSet.size === 0 || predSet.size === 0) return 0;
  let overlap = 0;
  for (const item of predSet) {
    if (gtSet.has(item)) overlap += 1;
  }
  if (overlap === 0) return 0;
  const precision = overlap / predSet.size;
  const recall = overlap / gtSet.size;
  return (2 * precision * recall) / (precision + recall);
}

function normalizeTagSet(values: readonly string[] | string | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!values) return out;
  const list = Array.isArray(values) ? values : [values];
  for (const raw of list) {
    const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    if (cleaned) out.add(cleaned);
  }
  return out;
}

export function computeSidecarTagF1(
  predicted: Omit<SidecarExtractionMetadata, 'elements'>,
  groundTruth: Omit<SidecarExtractionMetadata, 'elements'>,
): number | null {
  const fields: Array<{
    pred: readonly string[] | string | null;
    gt: readonly string[] | string | null;
  }> = [
    { pred: predicted.characters, gt: groundTruth.characters },
    { pred: predicted.costumes, gt: groundTruth.costumes },
    { pred: predicted.locations, gt: groundTruth.locations },
    { pred: predicted.timeOfDay, gt: groundTruth.timeOfDay },
    { pred: predicted.season, gt: groundTruth.season },
    { pred: predicted.composition, gt: groundTruth.composition },
  ];

  const scores: number[] = [];
  for (const f of fields) {
    const gtSet = normalizeTagSet(f.gt);
    if (gtSet.size === 0) continue;
    const predSet = normalizeTagSet(f.pred);
    scores.push(setF1(predSet, gtSet));
  }
  if (scores.length === 0) return null;
  return scores.reduce((sum, s) => sum + s, 0) / scores.length;
}

const SIDECAR_SEMANTIC_FIELDS = [
  'characters',
  'costumes',
  'locations',
  'timeOfDay',
  'season',
  'composition',
] as const;

export function collectNonExactSidecarPairs(
  predicted: Omit<SidecarExtractionMetadata, 'elements'>,
  groundTruth: Omit<SidecarExtractionMetadata, 'elements'>,
): readonly {
  readonly pairId: string;
  readonly field: (typeof SIDECAR_SEMANTIC_FIELDS)[number];
  readonly predicted: string;
  readonly groundTruth: string;
}[] {
  const out: Array<{
    pairId: string;
    field: (typeof SIDECAR_SEMANTIC_FIELDS)[number];
    predicted: string;
    groundTruth: string;
  }> = [];
  const seen = new Set<string>();

  for (const field of SIDECAR_SEMANTIC_FIELDS) {
    const gtSet = normalizeTagSet(groundTruth[field]);
    if (gtSet.size === 0) continue;
    const predSet = normalizeTagSet(predicted[field]);
    if (predSet.size === 0) continue;

    const unmatchedPred = [...predSet].filter((p) => !gtSet.has(p));
    const unmatchedGt = [...gtSet].filter((g) => !predSet.has(g));
    for (const p of unmatchedPred) {
      for (const g of unmatchedGt) {
        const pairId = buildSidecarPairKey(field, p, g);
        if (seen.has(pairId)) continue;
        seen.add(pairId);
        out.push({ pairId, field, predicted: p, groundTruth: g });
      }
    }
  }
  return out;
}

export type SidecarVerdict =
  | boolean
  | { readonly equivalent: boolean | null; readonly confidence: number | null };

function readVerdict(verdict: SidecarVerdict | undefined): {
  readonly equivalent: boolean;
  readonly confidence: number;
} {
  if (verdict === undefined) return { equivalent: false, confidence: 0 };
  if (typeof verdict === 'boolean') return { equivalent: verdict, confidence: 0.5 };
  return { equivalent: verdict.equivalent === true, confidence: verdict.confidence ?? 0.5 };
}

export interface SidecarFieldPairing {
  readonly field: (typeof SIDECAR_SEMANTIC_FIELDS)[number];
  /** Tags present (after normalization) in both predicted and ground truth. */
  readonly exact: readonly string[];
  /** One-to-one System 1 pairings of the remaining tags, strongest confidence first. */
  readonly semantic: readonly {
    readonly predicted: string;
    readonly groundTruth: string;
    readonly confidence: number;
  }[];
  readonly unmatchedPredicted: readonly string[];
  readonly unmatchedGroundTruth: readonly string[];
  readonly f1: number;
}

/**
 * Pairs predicted and ground-truth sidecar tags per field exactly as the scorer does: exact
 * (normalized) matches win first, then the remaining tags pair one-to-one by **descending System 1
 * confidence**. Fields with no ground-truth tags are skipped (they are not scored).
 */
export function pairSidecarTags(
  predicted: Omit<SidecarExtractionMetadata, 'elements'>,
  groundTruth: Omit<SidecarExtractionMetadata, 'elements'>,
  verdicts: ReadonlyMap<string, SidecarVerdict>,
): readonly SidecarFieldPairing[] {
  const out: SidecarFieldPairing[] = [];
  for (const field of SIDECAR_SEMANTIC_FIELDS) {
    const gtSet = normalizeTagSet(groundTruth[field]);
    if (gtSet.size === 0) continue;
    const predSet = normalizeTagSet(predicted[field]);

    const usedPred = new Set<string>();
    const usedGt = new Set<string>();
    const exact: string[] = [];
    for (const p of predSet) {
      if (gtSet.has(p)) {
        usedPred.add(p);
        usedGt.add(p);
        exact.push(p);
      }
    }

    const candidates: Array<{ p: string; g: string; confidence: number; order: number }> = [];
    let order = 0;
    for (const p of predSet) {
      if (usedPred.has(p)) continue;
      for (const g of gtSet) {
        if (usedGt.has(g)) continue;
        const verdict = readVerdict(verdicts.get(buildSidecarPairKey(field, p, g)));
        order += 1;
        if (verdict.equivalent) candidates.push({ p, g, confidence: verdict.confidence, order });
      }
    }
    candidates.sort((x, y) => y.confidence - x.confidence || x.order - y.order);
    const semantic: Array<{ predicted: string; groundTruth: string; confidence: number }> = [];
    for (const cand of candidates) {
      if (usedPred.has(cand.p) || usedGt.has(cand.g)) continue;
      usedPred.add(cand.p);
      usedGt.add(cand.g);
      semantic.push({ predicted: cand.p, groundTruth: cand.g, confidence: cand.confidence });
    }

    const overlap = exact.length + semantic.length;
    let f1 = 0;
    if (overlap > 0) {
      const precision = overlap / predSet.size;
      const recall = overlap / gtSet.size;
      f1 = (2 * precision * recall) / (precision + recall);
    }
    out.push({
      field,
      exact,
      semantic,
      unmatchedPredicted: [...predSet].filter((p) => !usedPred.has(p)),
      unmatchedGroundTruth: [...gtSet].filter((g) => !usedGt.has(g)),
      f1,
    });
  }
  return out;
}

/** Macro-averaged sidecar tag F1 over {@link pairSidecarTags}. */
export function computeSemanticSidecarTagF1(
  predicted: Omit<SidecarExtractionMetadata, 'elements'>,
  groundTruth: Omit<SidecarExtractionMetadata, 'elements'>,
  verdicts: ReadonlyMap<string, SidecarVerdict>,
): number | null {
  const scores = pairSidecarTags(predicted, groundTruth, verdicts).map((f) => f.f1);
  if (scores.length === 0) return null;
  return scores.reduce((sum, s) => sum + s, 0) / scores.length;
}

function extractPredictedElements(observation: HarvestObservation): {
  readonly boxes: readonly HarvestGroundTruthBox[];
  readonly elementIndices: readonly number[];
  readonly palette: readonly string[];
} {
  if (observation.outputKind !== 't2i-caption' || !observation.captionPayload) {
    return { boxes: [], elementIndices: [], palette: [] };
  }
  if ('instruction_caption' in observation.captionPayload) {
    return { boxes: [], elementIndices: [], palette: [] };
  }
  const t2i = observation.captionPayload;
  const palette = (t2i.style_description?.color_palette ?? []).map(normalizeHexColor);
  const rawElements: readonly IdeogramElement[] = t2i.compositional_deconstruction?.elements ?? [];
  const boxes: HarvestGroundTruthBox[] = [];
  const elementIndices: number[] = [];
  for (const [elementIndex, el] of rawElements.entries()) {
    if (!el.bbox || el.bbox.length !== 4) continue;
    elementIndices.push(elementIndex);
    boxes.push({
      type: el.type,
      bbox: el.bbox,
      desc: el.desc,
      ...(el.type === 'text' ? { text: el.text } : {}),
      ...(el.color_palette ? { colorPalette: el.color_palette.map(normalizeHexColor) } : {}),
    });
  }
  return { boxes, elementIndices, palette };
}

/**
 * Computes standalone Stage 0 top-K (`K = 5`) neighbor recall against manifest entity clusters
 * using strictly pixel fingerprints (`0.5 * normalizedOkLabDeltaE + 0.5 * dHashDistNorm`).
 */
export function computeStage0TopKRecall(
  entries: readonly {
    readonly fixtureId: string;
    readonly palette: readonly string[];
    readonly dHashHex64: string;
    readonly clusterIds: readonly string[];
  }[],
  k = 5,
): number | null {
  if (entries.length < 2) return null;

  const positivePairs = new Set<string>();
  for (let i = 0; i < entries.length; i += 1) {
    const a = entries[i]!;
    const setA = new Set(a.clusterIds);
    for (let j = i + 1; j < entries.length; j += 1) {
      const b = entries[j]!;
      if (b.clusterIds.some((id) => setA.has(id))) {
        positivePairs.add(`${a.fixtureId}::${b.fixtureId}`);
      }
    }
  }
  if (positivePairs.size === 0) return null;

  const retrievedPairs = new Set<string>();
  for (let i = 0; i < entries.length; i += 1) {
    const a = entries[i]!;
    const ranked: Array<{ id: string; dist: number }> = [];
    for (let j = 0; j < entries.length; j += 1) {
      if (i === j) continue;
      const b = entries[j]!;
      const deltaE = computeMeanMinPaletteDeltaE(a.palette, b.palette) ?? 0.5;
      const normDeltaE = clamp(deltaE / 0.5, 0, 1);
      const normHash = hammingDistanceHex64(a.dHashHex64, b.dHashHex64) / 64;
      ranked.push({ id: b.fixtureId, dist: 0.5 * normDeltaE + 0.5 * normHash });
    }
    ranked.sort((x, y) => x.dist - y.dist);
    for (const neighbor of ranked.slice(0, k)) {
      const pairKey =
        a.fixtureId < neighbor.id
          ? `${a.fixtureId}::${neighbor.id}`
          : `${neighbor.id}::${a.fixtureId}`;
      retrievedPairs.add(pairKey);
    }
  }

  let hits = 0;
  for (const key of positivePairs) {
    if (retrievedPairs.has(key)) hits += 1;
  }
  return hits / positivePairs.size;
}

/**
 * Fraction of images whose single nearest pixel-fingerprint neighbour (`0.5 * ΔE + 0.5 * dHash`)
 * shares at least one GT entity cluster with them. Unlike top-K recall with `K >= n - 1` (always
 * 1.0 for the 2-6 image batches used here) this stays discriminative at small `n`.
 */
export function computeStage0NearestNeighborHitRate(
  entries: readonly {
    readonly fixtureId: string;
    readonly palette: readonly string[];
    readonly dHashHex64: string;
    readonly clusterIds: readonly string[];
  }[],
): number | null {
  if (entries.length < 2) return null;
  let eligible = 0;
  let hits = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const a = entries[i]!;
    const setA = new Set(a.clusterIds);
    const hasAnyPositive = entries.some(
      (b, j) => j !== i && b.clusterIds.some((id) => setA.has(id)),
    );
    if (!hasAnyPositive) continue;
    eligible += 1;
    let best: { readonly entry: (typeof entries)[number]; readonly dist: number } | null = null;
    for (let j = 0; j < entries.length; j += 1) {
      if (i === j) continue;
      const b = entries[j]!;
      const deltaE = computeMeanMinPaletteDeltaE(a.palette, b.palette) ?? 0.5;
      const dist =
        0.5 * clamp(deltaE / 0.5, 0, 1) +
        0.5 * (hammingDistanceHex64(a.dHashHex64, b.dHashHex64) / 64);
      if (!best || dist < best.dist) best = { entry: b, dist };
    }
    if (best && best.entry.clusterIds.some((id) => setA.has(id))) hits += 1;
  }
  return eligible > 0 ? hits / eligible : null;
}

/**
 * Single-image grounding rubric (weights are re-normalized by `activeWeightSum`):
 * - `schema-survival` is a **gate** (no points): a trial cannot pass without a valid caption.
 * - `bbox-grounding` (25): recall of *required* GT boxes + IoU; F1 when GT is exhaustive. Optional GT
 *   boxes never cost anything; extras are reported and only penalized when GT is exhaustive.
 * - `palette-global` (5) and `palette-elements` (10): the palette in the caption is measured from
 *   pixels (Stage 0 for the whole frame, a center-weighted crop of each predicted box for elements),
 *   then compared with GT in OKLab. The global part is a pipeline regression check; the element part
 *   depends on where the model put its boxes, so box quality turns into color accuracy.
 * - `caption-fidelity` (30): share of GT `mustMention` attributes the caption states (lexical
 *   shortcut, then System 1 text containment).
 * - `identity-agreement` (10): for matched boxes, does the model's identity phrase describe the same
 *   subject as the GT `visualDescriptor` (System 1 equivalence)?
 * - `sidecar-tag-f1` (20) and `ocr-accuracy` (15, active only when GT has text boxes).
 */
export function scoreSingleImageHarvestTrial(
  observation: HarvestObservation,
  fixture: HarvestEvalFixtureEntry,
  options?: HarvestSingleScoreOptions,
): HarvestSingleScoreResult {
  const checks: EvalScoreCheck[] = [];
  const extracted = extractPredictedElements(observation);
  const gtBoxes = fixture.groundTruthBoxes;
  const gtPalette = fixture.expectedPalette.map(normalizeHexColor);
  const exhaustive = fixture.exhaustive !== false;

  // 1. Schema & validator survival (gate)
  let parseOk = false;
  let validatorErrors = observation.validationErrors;
  if (observation.captionPayload !== null) {
    parseOk = true;
    const validation = validateCaptionPayload(observation.captionPayload);
    validatorErrors = validation.errors.map((issue) => issue.message);
  }
  const schemaValid =
    parseOk &&
    (observation.outputKind === 't2i-caption' ||
      observation.outputKind === 'instruction-caption') &&
    validatorErrors.length === 0;

  checks.push({
    id: 'schema-survival',
    label: 'Schema & validator survival',
    earned: 0,
    max: 0,
    kind: 'gate',
    passed: schemaValid,
    reason: schemaValid
      ? `outputKind=${observation.outputKind} passed schema validation.`
      : `outputKind=${observation.outputKind} (${validatorErrors.length} validation error(s)).`,
  });

  let earnedTotal = 0;
  let activeWeightSum = 0;

  // 2. Bounding-box grounding (25 pts, active when gtBoxes.length > 0)
  const rawMatch = matchBoundingBoxes(extracted.boxes, gtBoxes, 0.5);
  const requiredCount = gtBoxes.filter((b) => b.required !== false).length;
  const matchedRequired = rawMatch.matched.filter(
    (m) => gtBoxes[m.gtIdx]?.required !== false,
  ).length;
  const hasOptional = requiredCount < gtBoxes.length;
  const requiredRecall = requiredCount > 0 ? matchedRequired / requiredCount : 1;
  const bboxMatch: BBoxMatchResult = hasOptional
    ? {
        ...rawMatch,
        recall: requiredRecall,
        f1:
          rawMatch.precision + requiredRecall > 0
            ? (2 * rawMatch.precision * requiredRecall) / (rawMatch.precision + requiredRecall)
            : 0,
      }
    : rawMatch;
  if (gtBoxes.length > 0) {
    activeWeightSum += 25;
    let bboxPts = 0;
    const extraCount = bboxMatch.unmatchedPredIndices.length;
    if (observation.outputKind === 't2i-caption') {
      const core = exhaustive
        ? 0.7 * bboxMatch.f1 + 0.3 * bboxMatch.meanMatchedIoU
        : 0.7 * bboxMatch.recall + 0.3 * bboxMatch.meanMatchedIoU;
      const spamAllowance = Math.max(8, gtBoxes.length * 4);
      const penalty =
        (exhaustive
          ? bboxMatch.hallucinatedCount * 3
          : Math.max(0, extracted.boxes.length - spamAllowance)) +
        bboxMatch.spanningSurfaceCount * 3;
      bboxPts = clamp(25 * core - penalty, 0, 25);
    }
    earnedTotal += bboxPts;
    const optionalNote = hasOptional
      ? ` ${gtBoxes.length - requiredCount} optional box(es) cost nothing when missed.`
      : '';
    checks.push({
      id: 'bbox-grounding',
      label: 'Bounding-box IoU/F1',
      earned: Number(bboxPts.toFixed(2)),
      max: 25,
      kind: 'points',
      passed: (exhaustive ? bboxMatch.f1 : bboxMatch.recall) >= 0.5,
      reason: exhaustive
        ? `F1=${bboxMatch.f1.toFixed(2)}, meanIoU=${bboxMatch.meanMatchedIoU.toFixed(2)}, ungrounded=${bboxMatch.hallucinatedCount}, spanning=${bboxMatch.spanningSurfaceCount}.${optionalNote}`
        : `Recall=${bboxMatch.recall.toFixed(2)} (${matchedRequired}/${requiredCount} required boxes), meanIoU=${bboxMatch.meanMatchedIoU.toFixed(2)}, extra boxes=${extraCount} (not penalized: GT labels a salient subset), spanning=${bboxMatch.spanningSurfaceCount}.${optionalNote}`,
    });
  }

  // 3. Palette: measured colors in the final caption vs GT (global 5 pts + per-element 10 pts)
  const globalPaletteDeltaE =
    observation.outputKind === 't2i-caption'
      ? computeMeanMinPaletteDeltaE(extracted.palette, gtPalette)
      : null;
  const stage0PaletteDeltaE =
    options?.stage0Palette && options.stage0Palette.length > 0
      ? computeMeanMinPaletteDeltaE(options.stage0Palette.map(normalizeHexColor), gtPalette)
      : null;
  const fmt = (v: number | null): string => (v === null ? 'n/a' : v.toFixed(3));
  const deltaEToUnit = (deltaE: number | null): number =>
    deltaE === null ? 0 : clamp(1 - deltaE / 0.2, 0, 1);
  if (gtPalette.length > 0) {
    activeWeightSum += 5;
    const pts = 5 * deltaEToUnit(globalPaletteDeltaE);
    earnedTotal += pts;
    checks.push({
      id: 'palette-global',
      label: 'Whole-image palette ΔE',
      earned: Number(pts.toFixed(2)),
      max: 5,
      kind: 'points',
      passed: globalPaletteDeltaE !== null && globalPaletteDeltaE <= 0.1,
      reason:
        globalPaletteDeltaE !== null
          ? `Caption palette vs ground truth ΔE=${fmt(globalPaletteDeltaE)} (0 = identical, 0.20 = unrelated). The caption palette is measured from pixels, so this checks the measurement pipeline.`
          : 'No palette in the caption.',
    });
  }

  const elementPalettes: HarvestElementPaletteResult[] = [];
  const matchedPredByGt = new Map(bboxMatch.matched.map((m) => [m.gtIdx, m.predIdx]));
  gtBoxes.forEach((gt, gtIndex) => {
    if (gt.required === false || !gt.colorPalette || gt.colorPalette.length === 0) return;
    const predIndex = matchedPredByGt.get(gtIndex);
    const predPalette =
      predIndex !== undefined ? extracted.boxes[predIndex]?.colorPalette : undefined;
    const deltaE =
      predPalette && predPalette.length > 0
        ? computeMeanMinPaletteDeltaE(predPalette, gt.colorPalette.map(normalizeHexColor))
        : null;
    elementPalettes.push({
      gtIndex,
      predIndex: predIndex ?? null,
      deltaE: deltaE !== null ? Number(deltaE.toFixed(4)) : null,
      score: deltaEToUnit(deltaE),
    });
  });
  if (elementPalettes.length > 0) {
    activeWeightSum += 10;
    const meanUnit = elementPalettes.reduce((sum, e) => sum + e.score, 0) / elementPalettes.length;
    const pts = 10 * meanUnit;
    earnedTotal += pts;
    const measured = elementPalettes.filter((e) => e.deltaE !== null);
    checks.push({
      id: 'palette-elements',
      label: 'Per-element palette ΔE',
      earned: Number(pts.toFixed(2)),
      max: 10,
      kind: 'points',
      passed: meanUnit >= 0.5,
      reason: `${measured.length}/${elementPalettes.length} required box(es) matched and measured; mean ΔE=${fmt(
        measured.length > 0
          ? measured.reduce((sum, e) => sum + (e.deltaE ?? 0), 0) / measured.length
          : null,
      )}. A missed box scores 0 for its colors.`,
    });
  }

  // 4. Verbatim OCR accuracy (15 pts, active when GT has text boxes)
  const gtTextIndices: number[] = [];
  for (let i = 0; i < gtBoxes.length; i += 1) {
    if (gtBoxes[i]!.type === 'text' && (gtBoxes[i]!.text ?? '').trim().length > 0) {
      gtTextIndices.push(i);
    }
  }
  let ocrCharAccuracy: number | null = null;
  if (gtTextIndices.length > 0) {
    activeWeightSum += 15;
    const matchByGt = new Map<number, number>();
    for (const m of bboxMatch.matched) matchByGt.set(m.gtIdx, m.predIdx);
    let accSum = 0;
    for (const gtIdx of gtTextIndices) {
      const predIdx = matchByGt.get(gtIdx);
      if (predIdx === undefined) continue;
      const gtStr = normalizeOcrString(gtBoxes[gtIdx]!.text ?? '');
      const predStr = normalizeOcrString(extracted.boxes[predIdx]?.text ?? '');
      const dist = levenshteinDistance(predStr, gtStr);
      accSum += clamp(1 - dist / Math.max(1, gtStr.length), 0, 1);
    }
    ocrCharAccuracy = accSum / gtTextIndices.length;
    const ocrPts = 15 * ocrCharAccuracy;
    earnedTotal += ocrPts;
    checks.push({
      id: 'ocr-accuracy',
      label: 'Verbatim OCR accuracy',
      earned: Number(ocrPts.toFixed(2)),
      max: 15,
      kind: 'points',
      passed: ocrCharAccuracy >= 0.8,
      reason: `Mean normalized Levenshtein accuracy=${(ocrCharAccuracy * 100).toFixed(1)}% across ${gtTextIndices.length} text box(es).`,
    });
  }

  // 5. Sidecar world-building tag F1 (20 pts, active when GT populates any of 6 core fields)
  const sidecarTagF1 = computeSidecarTagF1(observation.sidecar, fixture.groundTruthSidecar);
  if (sidecarTagF1 !== null) {
    activeWeightSum += 20;
    const sidecarPts = 20 * sidecarTagF1;
    earnedTotal += sidecarPts;
    checks.push({
      id: 'sidecar-tag-f1',
      label: 'Sidecar world-building tag F1',
      earned: Number(sidecarPts.toFixed(2)),
      max: 20,
      kind: 'points',
      passed: sidecarTagF1 >= 0.5,
      reason: `Macro-averaged 6-field sidecar F1=${sidecarTagF1.toFixed(2)} (exact string match; System 1 may refine).`,
    });
  }

  // 6. Caption fidelity (30 pts) and identity agreement (10 pts), judged by lexical shortcut then System 1
  const unitInput = {
    observation,
    fixture,
    matches: bboxMatch.matched.map((m) => ({ predIndex: m.predIdx, gtIndex: m.gtIdx })),
    elementIndexByPredBox: extracted.elementIndices,
    predictedDescs: extracted.boxes.map((b) => b.desc),
  };
  const verdicts = options?.verdicts ?? new Map<string, FidelityVerdict>();
  const fidelityUnits = buildFidelityUnits(unitInput);
  const fidelity = resolveFidelity(fidelityUnits, verdicts);
  if (fidelity.score !== null) {
    const check = buildCaptionFidelityCheck(
      fidelity.results,
      fidelity.score,
      fixture.mustMentionStatus === 'draft',
    );
    activeWeightSum += check.max;
    earnedTotal += check.earned;
    checks.push(check);
  }

  const identityUnits = buildIdentityUnits(unitInput);
  const identity = resolveIdentity(identityUnits, verdicts);
  if (identity.score !== null) {
    const check = buildIdentityAgreementCheck(identity.results, identity.score);
    activeWeightSum += check.max;
    earnedTotal += check.earned;
    checks.push(check);
  }

  const normalizedScore =
    activeWeightSum > 0 ? clamp((earnedTotal / activeWeightSum) * 100, 0, 100) : 0;

  return {
    compositeScore: Number(normalizedScore.toFixed(2)),
    activeWeightSum,
    schemaValid,
    gatesPassed: schemaValid,
    bboxMatch,
    bboxExhaustive: exhaustive,
    boxMatches: bboxMatch.matched.map((m) => ({
      predIndex: m.predIdx,
      gtIndex: m.gtIdx,
      iou: Number(m.iou.toFixed(4)),
    })),
    stage0PaletteDeltaE:
      stage0PaletteDeltaE !== null ? Number(stage0PaletteDeltaE.toFixed(4)) : null,
    globalPaletteDeltaE:
      globalPaletteDeltaE !== null ? Number(globalPaletteDeltaE.toFixed(4)) : null,
    ocrCharAccuracy: ocrCharAccuracy !== null ? Number(ocrCharAccuracy.toFixed(4)) : null,
    sidecarTagF1: sidecarTagF1 !== null ? Number(sidecarTagF1.toFixed(4)) : null,
    checks,
    predictedBoxes: extracted.boxes,
    predictedElementIndices: extracted.elementIndices,
    predictedPalette: extracted.palette,
    elementPalettes,
    fidelityUnits,
    fidelityResults: fidelity.results,
    fidelityScore: fidelity.score !== null ? Number(fidelity.score.toFixed(4)) : null,
    identityUnits,
    identityResults: identity.results,
    identityScore: identity.score !== null ? Number(identity.score.toFixed(4)) : null,
  };
}

function buildCanonicalPair(kind: string, a: string, b: string): HarvestBatchPair {
  return a < b ? { kind, imageA: a, imageB: b } : { kind, imageA: b, imageB: a };
}

function pairKey(pair: HarvestBatchPair): string {
  return `${pair.kind}::${pair.imageA}::${pair.imageB}`;
}

/**
 * Batch co-occurrence rubric for VLM `compareBatch` strategies:
 * - `batch-parse-attribution` is a **gate**: every returned image ID must be valid.
 * - `pairwise-cluster-f1` (85): pairwise F1 over GT recurring `(kind, clusterId)` image pairs. A link
 *   that joins the right images under the wrong kind still counts as a correct link.
 * - `link-kind-accuracy` (15): exact-kind share of the correctly linked pairs.
 * - Bisect count and link count are informational (the plan targets a bisect rate, not a penalty).
 * Link `label` text is deliberately ignored so naming drift cannot be punished.
 */
export function scoreBatchCooccurrenceHarvestTrial(
  result: BatchComparisonResult,
  fixtures: readonly HarvestEvalFixtureEntry[],
): HarvestBatchScoreResult {
  const validIds = new Set(fixtures.map((f) => f.fixtureId));
  const gtPairs = new Map<string, HarvestBatchPair>();

  const clusterMembers = new Map<
    string,
    { clusterId: string; kind: string; label: string; ids: Set<string> }
  >();
  for (const fx of fixtures) {
    for (const tag of fx.entityClusters) {
      const k = `${tag.kind}::${tag.clusterId}`;
      const entry = clusterMembers.get(k) ?? {
        clusterId: tag.clusterId,
        kind: tag.kind,
        label: tag.label,
        ids: new Set<string>(),
      };
      entry.ids.add(fx.fixtureId);
      clusterMembers.set(k, entry);
    }
  }
  for (const entry of clusterMembers.values()) {
    const list = [...entry.ids];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const pair = buildCanonicalPair(entry.kind, list[i]!, list[j]!);
        gtPairs.set(pairKey(pair), pair);
      }
    }
  }

  const predPairs = new Map<string, HarvestBatchPair>();
  let invalidIdCount = 0;
  for (const link of result.entityLinks) {
    const filtered: string[] = [];
    for (const id of link.imageIds) {
      if (validIds.has(id)) filtered.push(id);
      else invalidIdCount += 1;
    }
    const unique = [...new Set(filtered)];
    for (let i = 0; i < unique.length; i += 1) {
      for (let j = i + 1; j < unique.length; j += 1) {
        const pair = buildCanonicalPair(link.kind, unique[i]!, unique[j]!);
        predPairs.set(pairKey(pair), pair);
      }
    }
  }

  const truePositives: HarvestBatchPair[] = [];
  const falsePositives: HarvestBatchPair[] = [];
  const falseNegatives: HarvestBatchPair[] = [];
  const kindMismatches: HarvestBatchScoreResult['kindMismatches'][number][] = [];
  const consumedGt = new Set<string>();
  const unmatchedPred: HarvestBatchPair[] = [];
  for (const [key, pair] of predPairs) {
    if (gtPairs.has(key)) {
      truePositives.push(pair);
      consumedGt.add(key);
    } else {
      unmatchedPred.push(pair);
    }
  }
  // Right images, wrong kind: link correctly, charge the kind separately.
  for (const pair of unmatchedPred) {
    let found: HarvestBatchPair | null = null;
    for (const [key, gt] of gtPairs) {
      if (consumedGt.has(key)) continue;
      if (gt.imageA === pair.imageA && gt.imageB === pair.imageB) {
        found = gt;
        consumedGt.add(key);
        break;
      }
    }
    if (found) {
      kindMismatches.push({
        predictedKind: pair.kind,
        groundTruthKind: found.kind,
        imageA: pair.imageA,
        imageB: pair.imageB,
      });
    } else {
      falsePositives.push(pair);
    }
  }
  for (const [key, pair] of gtPairs) {
    if (!consumedGt.has(key)) falseNegatives.push(pair);
  }
  const exactTp = truePositives.length;
  const tp = exactTp + kindMismatches.length;
  const fp = falsePositives.length;
  const fn = falseNegatives.length;
  const kindAccuracy = tp > 0 ? exactTp / tp : null;
  const precision = tp + fp > 0 ? tp / (tp + fp) : gtPairs.size === 0 ? 1 : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : gtPairs.size === 0 ? 1 : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  const gatesPassed = invalidIdCount === 0;
  const clusterPts = 85 * f1;
  const kindPts = 15 * (kindAccuracy ?? 0);

  const checks: EvalScoreCheck[] = [
    {
      id: 'batch-parse-attribution',
      label: 'Valid image attribution',
      earned: 0,
      max: 0,
      kind: 'gate',
      passed: gatesPassed,
      reason: `invalidImageIds=${invalidIdCount}, uncomparedPairs=${result.uncomparedPairs.length}.`,
    },
    {
      id: 'pairwise-cluster-f1',
      label: 'Pairwise co-occurrence F1',
      earned: Number(clusterPts.toFixed(2)),
      max: 85,
      kind: 'points',
      passed: f1 >= 0.5,
      reason: `TP=${tp} (${kindMismatches.length} under the wrong kind), FP=${fp}, FN=${fn} (P=${precision.toFixed(2)}, R=${recall.toFixed(2)}, F1=${f1.toFixed(2)}) from ${result.entityLinks.length} returned link(s).`,
    },
    {
      id: 'link-kind-accuracy',
      label: 'Link kind accuracy',
      earned: Number(kindPts.toFixed(2)),
      max: 15,
      kind: 'points',
      passed: kindAccuracy !== null && kindAccuracy >= 0.8,
      reason:
        kindAccuracy !== null
          ? `${exactTp}/${tp} correctly linked pair(s) carry the right kind (character, costume, location or text).`
          : 'No pair was linked correctly, so kind accuracy is not defined (0 points).',
    },
    {
      id: 'batch-bisects',
      label: 'Bisection count (diagnostic)',
      earned: 0,
      max: 0,
      kind: 'info',
      passed: result.bisectCount <= 1,
      reason: `bisectCount=${result.bisectCount}.`,
    },
  ];

  return {
    compositeScore: Number(clamp(clusterPts + kindPts, 0, 100).toFixed(2)),
    activeWeightSum: 100,
    gatesPassed,
    cooccurrenceF1: Number(f1.toFixed(4)),
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    bisectCount: result.bisectCount,
    invalidImageIdCount: invalidIdCount,
    truePositives,
    falsePositives,
    falseNegatives,
    kindMismatches,
    kindAccuracy: kindAccuracy !== null ? Number(kindAccuracy.toFixed(4)) : null,
    groundTruthClusters: [...clusterMembers.values()].map((entry) => ({
      clusterId: entry.clusterId,
      kind: entry.kind,
      label: entry.label,
      imageIds: [...entry.ids],
    })),
    checks,
  };
}

/**
 * Rubric for `ollama-systemone` (`d1-omni:2b`) presence probes scored against manifest
 * ground-truth entity clusters (never VLM predictions). Every `(cluster, image)` pair is probed, so
 * negatives are included:
 * - `confirm-completion` is a **gate** (`>= 90%` of probes returned without error).
 * - `confirm-balanced-accuracy` carries all `100` points: `(recall + specificity) / 2`, which does
 *   not reward answering "present" for everything.
 * Precision, recall, specificity, F1 and per-kind counts are reported as diagnostics.
 */
export function scoreConfirmationHarvestTrial(
  result: CandidateConfirmationResult,
  expectedPresenceByPairId: Readonly<Record<string, boolean>>,
): HarvestConfirmationScoreResult {
  const totalItems = result.outcomes.length;
  let completed = 0;
  let correctMatches = 0;
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  const byKind: Record<string, { tp: number; fp: number; fn: number; tn: number }> = {};

  for (const outcome of result.outcomes) {
    if (outcome.confirmed === null || outcome.error) continue;
    const expected = expectedPresenceByPairId[outcome.pairId];
    if (expected === undefined) continue;
    completed += 1;
    let counts = byKind[outcome.kind];
    if (counts === undefined) {
      counts = { tp: 0, fp: 0, fn: 0, tn: 0 };
      byKind[outcome.kind] = counts;
    }
    if (outcome.confirmed === expected) correctMatches += 1;
    if (outcome.confirmed && expected) {
      tp += 1;
      counts.tp += 1;
    } else if (outcome.confirmed && !expected) {
      fp += 1;
      counts.fp += 1;
    } else if (!outcome.confirmed && expected) {
      fn += 1;
      counts.fn += 1;
    } else {
      tn += 1;
      counts.tn += 1;
    }
  }

  const completedOutcomeRatio = totalItems > 0 ? completed / totalItems : 0;
  const precision = tp + fp > 0 ? tp / (tp + fp) : null;
  const recall = tp + fn > 0 ? tp / (tp + fn) : null;
  const specificity = tn + fp > 0 ? tn / (tn + fp) : null;
  const f1 =
    precision !== null && recall !== null && precision + recall > 0
      ? (2 * precision * recall) / (precision + recall)
      : 0;
  const rates = [recall, specificity].filter((v): v is number => v !== null);
  const balancedAccuracy =
    rates.length > 0 ? rates.reduce((sum, v) => sum + v, 0) / rates.length : null;
  const agreementRate = completed > 0 ? correctMatches / completed : 0;
  const points = clamp(100 * (balancedAccuracy ?? 0), 0, 100);
  const gatesPassed = completedOutcomeRatio >= 0.9;
  const pct = (v: number | null): string => (v === null ? 'n/a' : `${(v * 100).toFixed(0)}%`);

  const checks: EvalScoreCheck[] = [
    {
      id: 'confirm-completion',
      label: 'Probes completed',
      earned: 0,
      max: 0,
      kind: 'gate',
      passed: gatesPassed,
      reason: `${completed}/${totalItems} presence probes returned without error.`,
    },
    {
      id: 'confirm-balanced-accuracy',
      label: 'Presence balanced accuracy vs. ground truth',
      earned: Number(points.toFixed(2)),
      max: 100,
      kind: 'points',
      passed: (balancedAccuracy ?? 0) >= 0.7,
      reason: `Recall=${pct(recall)} (${tp}/${tp + fn} present), specificity=${pct(specificity)} (${tn}/${tn + fp} absent), accuracy=${(agreementRate * 100).toFixed(1)}%.`,
    },
    {
      id: 'confirm-detail',
      label: 'Precision / F1 (diagnostic)',
      earned: 0,
      max: 0,
      kind: 'info',
      passed: true,
      reason: `Precision=${pct(precision)}, F1=${f1.toFixed(2)}, TP=${tp}, FP=${fp}, FN=${fn}, TN=${tn}.`,
    },
  ];

  return {
    compositeScore: Number(points.toFixed(2)),
    activeWeightSum: 100,
    gatesPassed,
    completedOutcomeRatio: Number(completedOutcomeRatio.toFixed(4)),
    agreementRate: Number(agreementRate.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    precision: precision !== null ? Number(precision.toFixed(4)) : null,
    recall: recall !== null ? Number(recall.toFixed(4)) : null,
    specificity: specificity !== null ? Number(specificity.toFixed(4)) : null,
    balancedAccuracy: balancedAccuracy !== null ? Number(balancedAccuracy.toFixed(4)) : null,
    byKind,
    checks,
  };
}
