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
import { isSpanningSurfaceElementDesc } from './prompt-coherency.js';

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

export interface HarvestSingleScoreResult {
  readonly compositeScore: number;
  readonly activeWeightSum: number;
  readonly schemaValid: boolean;
  readonly bboxMatch: BBoxMatchResult;
  readonly globalPaletteDeltaE: number | null;
  readonly ocrCharAccuracy: number | null;
  readonly sidecarTagF1: number | null;
  readonly checks: readonly EvalScoreCheck[];
  readonly predictedBoxes: readonly HarvestGroundTruthBox[];
  readonly predictedPalette: readonly string[];
}

export interface HarvestBatchScoreResult {
  readonly compositeScore: number;
  readonly activeWeightSum: number;
  readonly cooccurrenceF1: number;
  readonly precision: number;
  readonly recall: number;
  readonly bisectCount: number;
  readonly checks: readonly EvalScoreCheck[];
}

export interface HarvestConfirmationScoreResult {
  readonly compositeScore: number;
  readonly activeWeightSum: number;
  readonly completedOutcomeRatio: number;
  readonly agreementRate: number;
  readonly f1: number;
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
    if (maxAnyIoU < 0.15) hallucinatedCount += 1;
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

export function buildSidecarPairKey(
  field: (typeof SIDECAR_SEMANTIC_FIELDS)[number],
  predicted: string,
  groundTruth: string,
): string {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  return `${field}::${norm(predicted)}::${norm(groundTruth)}`;
}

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

export function computeSemanticSidecarTagF1(
  predicted: Omit<SidecarExtractionMetadata, 'elements'>,
  groundTruth: Omit<SidecarExtractionMetadata, 'elements'>,
  verdicts: ReadonlyMap<string, boolean>,
): number | null {
  const scores: number[] = [];
  for (const field of SIDECAR_SEMANTIC_FIELDS) {
    const gtSet = normalizeTagSet(groundTruth[field]);
    if (gtSet.size === 0) continue;
    const predSet = normalizeTagSet(predicted[field]);
    if (predSet.size === 0) {
      scores.push(0);
      continue;
    }

    const usedPred = new Set<string>();
    const usedGt = new Set<string>();
    let overlap = 0;

    // 1. Exact matches always take priority
    for (const p of predSet) {
      if (gtSet.has(p)) {
        usedPred.add(p);
        usedGt.add(p);
        overlap += 1;
      }
    }

    // 2. Greedy 1-to-1 System 1 semantic matches for remaining tags
    for (const p of predSet) {
      if (usedPred.has(p)) continue;
      for (const g of gtSet) {
        if (usedGt.has(g)) continue;
        if (verdicts.get(buildSidecarPairKey(field, p, g)) === true) {
          usedPred.add(p);
          usedGt.add(g);
          overlap += 1;
          break;
        }
      }
    }

    if (overlap === 0) {
      scores.push(0);
    } else {
      const precision = overlap / predSet.size;
      const recall = overlap / gtSet.size;
      scores.push((2 * precision * recall) / (precision + recall));
    }
  }
  if (scores.length === 0) return null;
  return scores.reduce((sum, s) => sum + s, 0) / scores.length;
}

function extractPredictedElements(observation: HarvestObservation): {
  readonly boxes: readonly HarvestGroundTruthBox[];
  readonly palette: readonly string[];
} {
  if (observation.outputKind !== 't2i-caption' || !observation.captionPayload) {
    return { boxes: [], palette: [] };
  }
  if ('instruction_caption' in observation.captionPayload) {
    return { boxes: [], palette: [] };
  }
  const t2i = observation.captionPayload;
  const palette = (t2i.style_description?.color_palette ?? []).map(normalizeHexColor);
  const rawElements: readonly IdeogramElement[] = t2i.compositional_deconstruction?.elements ?? [];
  const boxes: HarvestGroundTruthBox[] = [];
  for (const el of rawElements) {
    if (!el.bbox || el.bbox.length !== 4) continue;
    boxes.push({
      type: el.type,
      bbox: el.bbox,
      desc: el.desc,
      ...(el.type === 'text' ? { text: el.text } : {}),
      ...(el.color_palette ? { colorPalette: el.color_palette.map(normalizeHexColor) } : {}),
    });
  }
  return { boxes, palette };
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
 * Single-image grounding rubric (`100 pts` before missing-section re-normalization).
 * Records `activeWeightSum` alongside the re-normalized `0..100` score.
 */
export function scoreSingleImageHarvestTrial(
  observation: HarvestObservation,
  fixture: HarvestEvalFixtureEntry,
): HarvestSingleScoreResult {
  const checks: EvalScoreCheck[] = [];
  const extracted = extractPredictedElements(observation);
  const gtBoxes = fixture.groundTruthBoxes;
  const gtPalette = fixture.expectedPalette.map(normalizeHexColor);

  // 1. Schema & validator survival (20 pts)
  let parseOk = false;
  let validatorErrors = observation.validationErrors;
  if (observation.captionPayload !== null) {
    parseOk = true;
    const validation = validateCaptionPayload(observation.captionPayload);
    validatorErrors = validation.errors.map((issue) => issue.message);
  }

  let schemaPts = 0;
  let schemaValid = false;
  if (observation.outputKind === 't2i-caption' && parseOk) {
    schemaValid = validatorErrors.length === 0;
    schemaPts = schemaValid ? 20 : 10;
  } else if (observation.outputKind === 'instruction-caption' && parseOk) {
    schemaValid = validatorErrors.length === 0;
    // Valid edit-only envelope earns 10 pts parse/envelope survival and 0 on T2I grounding checks
    schemaPts = schemaValid ? 10 : 5;
  }

  checks.push({
    id: 'schema-survival',
    label: 'Schema & validator survival',
    earned: schemaPts,
    max: 20,
    passed: schemaPts >= 10 && schemaValid,
    reason: schemaValid
      ? `outputKind=${observation.outputKind} passed schema validation.`
      : `outputKind=${observation.outputKind} (${validatorErrors.length} validation error(s)).`,
  });

  let earnedTotal = schemaPts;
  let activeWeightSum = 20;

  // 2. Bounding-box grounding (30 pts, active when gtBoxes.length > 0)
  const bboxMatch = matchBoundingBoxes(extracted.boxes, gtBoxes, 0.5);
  if (gtBoxes.length > 0) {
    activeWeightSum += 30;
    let bboxPts = 0;
    if (observation.outputKind === 't2i-caption') {
      const raw = 30 * (0.7 * bboxMatch.f1 + 0.3 * bboxMatch.meanMatchedIoU);
      bboxPts = clamp(
        raw - bboxMatch.hallucinatedCount * 3 - bboxMatch.spanningSurfaceCount * 3,
        0,
        30,
      );
    }
    earnedTotal += bboxPts;
    checks.push({
      id: 'bbox-grounding',
      label: 'Bounding-box IoU/F1',
      earned: Number(bboxPts.toFixed(2)),
      max: 30,
      passed: bboxMatch.f1 >= 0.5,
      reason: `F1=${bboxMatch.f1.toFixed(2)}, meanIoU=${bboxMatch.meanMatchedIoU.toFixed(2)}, hallucinations=${bboxMatch.hallucinatedCount}, spanning=${bboxMatch.spanningSurfaceCount}.`,
    });
  }

  // 3. OKLab palette match (15 pts, active when gtPalette.length > 0)
  const globalPaletteDeltaE =
    observation.outputKind === 't2i-caption'
      ? computeMeanMinPaletteDeltaE(extracted.palette, gtPalette)
      : null;
  if (gtPalette.length > 0) {
    activeWeightSum += 15;
    const palettePts =
      globalPaletteDeltaE !== null ? 15 * clamp(1 - globalPaletteDeltaE / 0.2, 0, 1) : 0;
    earnedTotal += palettePts;
    checks.push({
      id: 'oklab-palette',
      label: 'OKLab palette ΔE',
      earned: Number(palettePts.toFixed(2)),
      max: 15,
      passed: globalPaletteDeltaE !== null && globalPaletteDeltaE <= 0.1,
      reason:
        globalPaletteDeltaE !== null
          ? `Symmetric mean-min OKLab ΔE=${globalPaletteDeltaE.toFixed(4)} (0..0.20 linear scale).`
          : 'No T2I palette emitted.',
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
      passed: sidecarTagF1 >= 0.5,
      reason: `Macro-averaged 6-field sidecar F1=${sidecarTagF1.toFixed(2)}.`,
    });
  }

  const normalizedScore =
    activeWeightSum > 0 ? clamp((earnedTotal / activeWeightSum) * 100, 0, 100) : 0;

  return {
    compositeScore: Number(normalizedScore.toFixed(2)),
    activeWeightSum,
    schemaValid,
    bboxMatch,
    globalPaletteDeltaE:
      globalPaletteDeltaE !== null ? Number(globalPaletteDeltaE.toFixed(4)) : null,
    ocrCharAccuracy: ocrCharAccuracy !== null ? Number(ocrCharAccuracy.toFixed(4)) : null,
    sidecarTagF1: sidecarTagF1 !== null ? Number(sidecarTagF1.toFixed(4)) : null,
    checks,
    predictedBoxes: extracted.boxes,
    predictedPalette: extracted.palette,
  };
}

function buildCanonicalPairKey(kind: string, a: string, b: string): string {
  return a < b ? `${kind}::${a}::${b}` : `${kind}::${b}::${a}`;
}

/**
 * Batch co-occurrence rubric for VLM `compareBatch` strategies (`100 pts`):
 * - `30 pts` JSON parse & valid image-ID attribution minus `5 pts` per `bisectCount`
 * - `70 * pairwiseClusterF1` over GT recurring `(kind, clusterId)` image pairs
 * `uncomparedPairs` count as false negatives when positive in GT.
 */
export function scoreBatchCooccurrenceHarvestTrial(
  result: BatchComparisonResult,
  fixtures: readonly HarvestEvalFixtureEntry[],
): HarvestBatchScoreResult {
  const validIds = new Set(fixtures.map((f) => f.fixtureId));
  const gtPairs = new Set<string>();

  const clusterMembers = new Map<string, { kind: string; ids: Set<string> }>();
  for (const fx of fixtures) {
    for (const tag of fx.entityClusters) {
      const k = `${tag.kind}::${tag.clusterId}`;
      const entry = clusterMembers.get(k) ?? { kind: tag.kind, ids: new Set<string>() };
      entry.ids.add(fx.fixtureId);
      clusterMembers.set(k, entry);
    }
  }
  for (const entry of clusterMembers.values()) {
    const list = [...entry.ids];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        gtPairs.add(buildCanonicalPairKey(entry.kind, list[i]!, list[j]!));
      }
    }
  }

  const predPairs = new Set<string>();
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
        predPairs.add(buildCanonicalPairKey(link.kind, unique[i]!, unique[j]!));
      }
    }
  }

  let tp = 0;
  for (const p of predPairs) {
    if (gtPairs.has(p)) tp += 1;
  }
  let fn = 0;
  for (const g of gtPairs) {
    if (!predPairs.has(g)) fn += 1;
  }
  const fp = Math.max(0, predPairs.size - tp);
  const precision = tp + fp > 0 ? tp / (tp + fp) : gtPairs.size === 0 ? 1 : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : gtPairs.size === 0 ? 1 : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  const parsePts = clamp(30 - result.bisectCount * 5 - invalidIdCount * 5, 0, 30);
  const clusterPts = 70 * f1;
  const total = clamp(parsePts + clusterPts, 0, 100);

  const checks: EvalScoreCheck[] = [
    {
      id: 'batch-parse-attribution',
      label: 'Batch parse, attribution & bisect penalty',
      earned: Number(parsePts.toFixed(2)),
      max: 30,
      passed: result.bisectCount <= 1 && invalidIdCount === 0,
      reason: `bisectCount=${result.bisectCount}, invalidImageIds=${invalidIdCount}, uncomparedPairs=${result.uncomparedPairs.length}.`,
    },
    {
      id: 'pairwise-cluster-f1',
      label: 'Pairwise co-occurrence F1',
      earned: Number(clusterPts.toFixed(2)),
      max: 70,
      passed: f1 >= 0.5,
      reason: `TP=${tp}, FP=${fp}, FN=${fn} (P=${precision.toFixed(2)}, R=${recall.toFixed(2)}, F1=${f1.toFixed(2)}).`,
    },
  ];

  return {
    compositeScore: Number(total.toFixed(2)),
    activeWeightSum: 100,
    cooccurrenceF1: Number(f1.toFixed(4)),
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    bisectCount: result.bisectCount,
    checks,
  };
}

/**
 * Rubric for `ollama-systemone` (`d1-omni:2b`) confirmation strategies scored against
 * manifest ground-truth entity labels (never VLM predictions):
 * `20 * completedOutcomeRatio + 80 * binaryF1VsGroundTruth`.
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

  for (const outcome of result.outcomes) {
    if (outcome.confirmed === null || outcome.error) continue;
    completed += 1;
    const expected = expectedPresenceByPairId[outcome.pairId];
    if (expected === undefined) continue;
    if (outcome.confirmed === expected) correctMatches += 1;
    if (outcome.confirmed && expected) tp += 1;
    else if (outcome.confirmed && !expected) fp += 1;
    else if (!outcome.confirmed && expected) fn += 1;
  }

  const completedOutcomeRatio = totalItems > 0 ? completed / totalItems : 0;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const agreementRate = completed > 0 ? correctMatches / completed : 0;
  const total = clamp(20 * completedOutcomeRatio + 80 * f1, 0, 100);

  const checks: EvalScoreCheck[] = [
    {
      id: 'confirm-completion',
      label: 'Confirmation completion ratio',
      earned: Number((20 * completedOutcomeRatio).toFixed(2)),
      max: 20,
      passed: completedOutcomeRatio >= 0.9,
      reason: `${completed}/${totalItems} confirmation pairs returned without error.`,
    },
    {
      id: 'confirm-binary-f1',
      label: 'Presence F1 vs. ground truth',
      earned: Number((80 * f1).toFixed(2)),
      max: 80,
      passed: f1 >= 0.6,
      reason: `TP=${tp}, FP=${fp}, FN=${fn}, accuracy=${(agreementRate * 100).toFixed(1)}%, F1=${f1.toFixed(2)}.`,
    },
  ];

  return {
    compositeScore: Number(total.toFixed(2)),
    activeWeightSum: 100,
    completedOutcomeRatio: Number(completedOutcomeRatio.toFixed(4)),
    agreementRate: Number(agreementRate.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    checks,
  };
}
