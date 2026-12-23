/**
 * Pure per-model aggregation of `harvest-extraction` trials for the `/evals` rollup table.
 *
 * Rows are grouped by task (`single` grounding, batch `compare`, d1-omni presence `probe`), model
 * and batch size so a model's result at N=2 is never averaged with its result at N=6. Metric
 * columns that do not apply to a task are `null`.
 */
import type { EvalTrialRecord } from './eval-metrics.js';

export type HarvestRollupTask = 'single' | 'compare' | 'probe';

export interface HarvestRollupRow {
  readonly key: string;
  readonly task: HarvestRollupTask;
  readonly modelId: string;
  readonly batchSize: number;
  /** Trials with a terminal status (passed, failed or error); skipped/cancelled are ignored. */
  readonly trials: number;
  readonly errors: number;
  readonly passed: number;
  readonly meanScore: number | null;
  readonly bboxRecall: number | null;
  readonly bboxPrecision: number | null;
  /** System 1 semantic sidecar F1 when available, otherwise the exact-string F1. */
  readonly sidecarF1: number | null;
  /** Mean System 1 identity agreement over matched required elements (single task). */
  readonly identityAgreement: number | null;
  /** Mean share of must-mention attributes the caption states (single task). */
  readonly captionFidelity: number | null;
  readonly cooccurrenceF1: number | null;
  /** Share of correctly linked pairs that carry the right kind (compare task). */
  readonly kindAccuracy: number | null;
  readonly d1BalancedAccuracy: number | null;
  readonly warmMsP50: number | null;
  readonly warmMsP95: number | null;
  readonly meanColdLoadMs: number | null;
  /** Fraction of compare trials that bisected at least once. */
  readonly bisectRate: number | null;
  readonly stage0NearestNeighborHit: number | null;
}

function taskOf(trial: EvalTrialRecord): HarvestRollupTask | null {
  const kind = trial.harvestAudit?.outputKind;
  if (!kind) return null;
  if (kind === 'batch-compare') return 'compare';
  if (kind === 'confirmation') return 'probe';
  return 'single';
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Nearest-rank percentile (`p` in 0..1) of an unsorted list. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length)));
  return sorted[rank - 1] ?? null;
}

function present(values: readonly (number | null | undefined)[]): number[] {
  return values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
}

const TASK_ORDER: Readonly<Record<HarvestRollupTask, number>> = {
  single: 0,
  compare: 1,
  probe: 2,
};

export function buildHarvestRollup(
  trials: readonly EvalTrialRecord[],
): readonly HarvestRollupRow[] {
  const groups = new Map<
    string,
    { task: HarvestRollupTask; modelId: string; batchSize: number; trials: EvalTrialRecord[] }
  >();

  for (const trial of trials) {
    const task = taskOf(trial);
    if (!task || !trial.harvestAudit) continue;
    if (trial.status === 'skipped' || trial.status === 'cancelled') continue;
    const modelId = trial.modelId ?? trial.strategyId;
    const batchSize = task === 'single' ? 1 : trial.harvestAudit.batchSize;
    const key = `${task}::${modelId}::${batchSize}`;
    const group = groups.get(key) ?? { task, modelId, batchSize, trials: [] };
    group.trials.push(trial);
    groups.set(key, group);
  }

  const rows: HarvestRollupRow[] = [];
  for (const [key, group] of groups) {
    const scored = group.trials.filter((t) => t.status !== 'error');
    const audits = scored.flatMap((t) => (t.harvestAudit ? [t.harvestAudit] : []));
    const warm = present(audits.map((a) => a.inferenceDurationMs));
    const bisecting =
      group.task === 'compare' ? audits.map((a) => (a.bisectCount > 0 ? 1 : 0)) : [];
    const meanScore = mean(scored.map((t) => t.compositeScore));
    rows.push({
      key,
      task: group.task,
      modelId: group.modelId,
      batchSize: group.batchSize,
      trials: group.trials.length,
      errors: group.trials.length - scored.length,
      passed: group.trials.filter((t) => t.status === 'passed').length,
      meanScore: meanScore === null ? null : Number(meanScore.toFixed(1)),
      bboxRecall: group.task === 'single' ? mean(present(audits.map((a) => a.bboxRecall))) : null,
      bboxPrecision:
        group.task === 'single' ? mean(present(audits.map((a) => a.bboxPrecision))) : null,
      sidecarF1:
        group.task === 'single'
          ? mean(present(audits.map((a) => a.semanticSidecarTagF1 ?? a.sidecarTagF1)))
          : null,
      identityAgreement:
        group.task === 'single' ? mean(present(audits.map((a) => a.identityScore))) : null,
      captionFidelity:
        group.task === 'single' ? mean(present(audits.map((a) => a.fidelityScore))) : null,
      cooccurrenceF1:
        group.task === 'compare' ? mean(present(audits.map((a) => a.cooccurrenceF1))) : null,
      kindAccuracy:
        group.task === 'compare' ? mean(present(audits.map((a) => a.kindAccuracy))) : null,
      d1BalancedAccuracy:
        group.task === 'probe' ? mean(present(audits.map((a) => a.d1BalancedAccuracy))) : null,
      warmMsP50: percentile(warm, 0.5),
      warmMsP95: percentile(warm, 0.95),
      meanColdLoadMs: mean(present(audits.map((a) => a.loadDurationMs))),
      bisectRate: group.task === 'compare' ? mean(bisecting) : null,
      stage0NearestNeighborHit:
        group.task === 'single' ? null : mean(present(audits.map((a) => a.stage0Recall))),
    });
  }

  rows.sort(
    (a, b) =>
      TASK_ORDER[a.task] - TASK_ORDER[b.task] ||
      a.batchSize - b.batchSize ||
      (b.meanScore ?? -1) - (a.meanScore ?? -1) ||
      a.modelId.localeCompare(b.modelId),
  );
  return rows;
}
