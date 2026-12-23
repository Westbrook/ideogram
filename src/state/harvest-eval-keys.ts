/**
 * Stable, SSR-safe keys for System 1 judgements. Shared by the scorer, the fidelity builder and the
 * runner's post-drain pass so a verdict computed once can be looked up from any of them.
 */
import type { SidecarSemanticField } from '../schema/harvest-types.js';

export function normalizeJudgementText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function buildSidecarPairKey(
  field: SidecarSemanticField,
  predicted: string,
  groundTruth: string,
): string {
  return `${field}::${normalizeJudgementText(predicted)}::${normalizeJudgementText(groundTruth)}`;
}
