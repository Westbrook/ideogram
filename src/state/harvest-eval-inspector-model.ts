/**
 * Pure view-models for the `/evals` Harvest Inspector: box match states and sidecar tag pairing,
 * derived only from a stored `HarvestExtractionAuditMetrics` so old and new runs render the same.
 */
import type { HarvestGroundTruthBox } from '../schema/harvest-types.js';
import type { HarvestExtractionAuditMetrics } from './eval-metrics.js';
import {
  matchBoundingBoxes,
  pairSidecarTags,
  type SidecarFieldPairing,
  type SidecarVerdict,
} from './harvest-eval-scoring.js';

export interface InspectorBox {
  /** 1-based display number, rendered as `G1` (ground truth) or `P1` (predicted). */
  readonly number: number;
  readonly source: 'ground-truth' | 'predicted';
  readonly box: HarvestGroundTruthBox;
  /** `matched` boxes have a counterpart; the rest are `missed` (GT) or `extra` (predicted). */
  readonly state: 'matched' | 'missed' | 'extra';
  readonly iou: number | null;
  /** Display number of the counterpart box (`P2` for a GT box, `G1` for a predicted box). */
  readonly counterpart: number | null;
}

export interface InspectorBoxModel {
  readonly groundTruth: readonly InspectorBox[];
  readonly predicted: readonly InspectorBox[];
  readonly exhaustive: boolean;
}

export function buildInspectorBoxModel(audit: HarvestExtractionAuditMetrics): InspectorBoxModel {
  const matches =
    audit.boxMatches ??
    matchBoundingBoxes(audit.predictedBoxes, audit.groundTruthBoxes).matched.map((m) => ({
      predIndex: m.predIdx,
      gtIndex: m.gtIdx,
      iou: m.iou,
    }));
  const byPred = new Map(matches.map((m) => [m.predIndex, m]));
  const byGt = new Map(matches.map((m) => [m.gtIndex, m]));

  return {
    exhaustive: audit.bboxExhaustive !== false,
    groundTruth: audit.groundTruthBoxes.map((box, i) => {
      const m = byGt.get(i);
      return {
        number: i + 1,
        source: 'ground-truth' as const,
        box,
        state: m ? ('matched' as const) : ('missed' as const),
        iou: m ? m.iou : null,
        counterpart: m ? m.predIndex + 1 : null,
      };
    }),
    predicted: audit.predictedBoxes.map((box, i) => {
      const m = byPred.get(i);
      return {
        number: i + 1,
        source: 'predicted' as const,
        box,
        state: m ? ('matched' as const) : ('extra' as const),
        iou: m ? m.iou : null,
        counterpart: m ? m.gtIndex + 1 : null,
      };
    }),
  };
}

/** Rebuilds the scorer's System 1 verdict map from stored semantic outcomes. */
export function buildSidecarVerdictMap(
  audit: HarvestExtractionAuditMetrics,
): ReadonlyMap<string, SidecarVerdict> {
  const map = new Map<string, SidecarVerdict>();
  for (const outcome of audit.sidecarSemanticMatches ?? []) {
    if (typeof outcome.equivalent === 'boolean') {
      map.set(outcome.pairId, { equivalent: outcome.equivalent, confidence: outcome.confidence });
    }
  }
  return map;
}

export function buildInspectorSidecarPairing(
  audit: HarvestExtractionAuditMetrics,
): readonly SidecarFieldPairing[] {
  if (!audit.predictedSidecar || !audit.groundTruthSidecar) return [];
  return pairSidecarTags(
    audit.predictedSidecar,
    audit.groundTruthSidecar,
    buildSidecarVerdictMap(audit),
  );
}
