/**
 * Dedicated LLM-only `/evals` runner for the Phase 3B Seed-Modifier Merge suite.
 *
 * Calls `POST /api/ollama/merge-seed` directly with zero ComfyUI renders.
 * Never falls back to the unmerged base prompt on HTTP errors:
 * - HTTP `503`, network error, or abort -> `status: 'infra_error'`
 * - HTTP `422` -> `status: 'schema_reject'`
 */
import { compileAndValidateFormDraft } from '../schema/ideogram-validator.js';
import type { SeedMergeResponse } from '../server/seed-merge-engine.js';
import {
  type EvalRunConfig,
  type EvalRunRecord,
  type EvalSuiteBaseline,
  type EvalSuiteSpec,
  type EvalTrialRecord,
  summarizeEvalTrials,
} from './eval-metrics.js';
import {
  SEED_MERGE_EVAL_FIXTURES,
  SEED_MERGE_SUITE_ID,
  scoreSeedMergeTrial,
} from './seed-merge-eval-suite.js';

export interface SeedMergeEvalRunnerCallbacks {
  readonly onRunUpdated?: (run: EvalRunRecord) => void;
  readonly onProgress?: (info: {
    readonly completedTrials: number;
    readonly totalTrials: number;
    readonly currentLabel: string;
    readonly stageLabel: string;
  }) => void;
  readonly isCancelled?: () => boolean;
}

export interface RunSeedMergeEvalParams {
  readonly runId: string;
  readonly suites: readonly EvalSuiteSpec[];
  readonly allSuites: readonly EvalSuiteSpec[];
  readonly config: EvalRunConfig;
  readonly baselines?: Readonly<Record<string, EvalSuiteBaseline>>;
  readonly fetchImpl?: typeof fetch;
  readonly callbacks?: SeedMergeEvalRunnerCallbacks;
}

export async function runSeedMergeEvalSuite(
  params: RunSeedMergeEvalParams,
): Promise<EvalRunRecord> {
  const { runId, suites, allSuites, config, baselines, callbacks } = params;
  const doFetch = params.fetchImpl ?? fetch;
  const startedAt = new Date().toISOString();

  const fixtureById = new Map(SEED_MERGE_EVAL_FIXTURES.map((f) => [f.id, f]));
  const work: {
    readonly suiteId: string;
    readonly caseId: string;
    readonly strategyId: string;
    readonly fixtureId: string;
    readonly trialIndex: number;
  }[] = [];

  for (const suite of suites) {
    if (suite.id !== SEED_MERGE_SUITE_ID && suite.trackKind !== 'seed-merge') continue;
    for (const c of suite.cases) {
      const fids = c.fixtureIds ?? [];
      for (const st of c.strategies) {
        for (let t = 0; t < Math.max(1, config.trialsN); t += 1) {
          for (const fixtureId of fids) {
            if (!fixtureById.has(fixtureId)) continue;
            work.push({
              suiteId: suite.id,
              caseId: c.id,
              strategyId: st.id,
              fixtureId,
              trialIndex: t,
            });
          }
        }
      }
    }
  }

  const trials: EvalTrialRecord[] = [];
  const makeRun = (status: EvalRunRecord['status']): EvalRunRecord => ({
    runId,
    trackKind: 'seed-merge',
    startedAt,
    ...(status !== 'running' ? { completedAt: new Date().toISOString() } : {}),
    status,
    suiteIds: [...new Set(work.map((w) => w.suiteId))],
    config,
    modelLabel: 'qwen4:latest (seed-merge LLM)',
    trials: [...trials],
    summaries: summarizeEvalTrials(trials, config.targetK, allSuites, baselines),
  });

  callbacks?.onRunUpdated?.(makeRun('running'));

  let cancelled = false;
  for (let i = 0; i < work.length; i += 1) {
    if (callbacks?.isCancelled?.()) {
      cancelled = true;
      break;
    }
    const item = work[i]!;
    const fixture = fixtureById.get(item.fixtureId)!;
    callbacks?.onProgress?.({
      completedTrials: i,
      totalTrials: work.length,
      currentLabel: `${fixture.title} (trial ${item.trialIndex + 1})`,
      stageLabel: 'Calling POST /api/ollama/merge-seed',
    });

    const t0 = Date.now();
    const baseTrialId = `${runId}_${item.fixtureId}_${item.trialIndex}`;
    const beforePrompt = compileAndValidateFormDraft(fixture.baseDraft).prettyPrompt;
    let trial: EvalTrialRecord;

    try {
      const res = await doFetch('/api/ollama/merge-seed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          draft: fixture.baseDraft,
          seed: fixture.seed,
          mode: fixture.mode,
          ...(fixture.previousSeed ? { previousSeed: fixture.previousSeed } : {}),
          ...(fixture.targetElementId ? { targetElementId: fixture.targetElementId } : {}),
          allowBboxSuggestions: Boolean(fixture.allowBboxSuggestions),
        }),
      });
      const durationMs = Date.now() - t0;

      if (res.status === 422) {
        const errPayload = (await res.json().catch(() => ({}))) as {
          readonly error?: string;
          readonly rejectReason?: string;
        };
        trial = {
          id: baseTrialId,
          runId,
          suiteId: item.suiteId,
          caseId: item.caseId,
          strategyId: item.strategyId,
          trialIndex: item.trialIndex,
          seed: 0,
          stimulus: 'ollama-qwen4',
          status: 'schema_reject',
          schemaValid: false,
          coherencyConflictCount: 0,
          compactChars: 0,
          estimatedTokens: 0,
          durationMs,
          llmDurationMs: durationMs,
          llmProvider: 'ollama-qwen4',
          llmSummary: errPayload.rejectReason ?? 'HTTP 422 schema reject',
          cacheHit: false,
          compositeScore: 0,
          beforePrompt,
          compiledPrompt: '',
          error: errPayload.error ?? 'Server rejected LLM seed merge patch (HTTP 422).',
          completedAt: new Date().toISOString(),
        };
      } else if (res.status === 503 || res.status >= 500) {
        const errPayload = (await res.json().catch(() => ({}))) as { readonly error?: string };
        trial = {
          id: baseTrialId,
          runId,
          suiteId: item.suiteId,
          caseId: item.caseId,
          strategyId: item.strategyId,
          trialIndex: item.trialIndex,
          seed: 0,
          stimulus: 'ollama-qwen4',
          status: 'infra_error',
          schemaValid: false,
          coherencyConflictCount: 0,
          compactChars: 0,
          estimatedTokens: 0,
          durationMs,
          llmDurationMs: durationMs,
          llmProvider: 'ollama-qwen4',
          cacheHit: false,
          compositeScore: 0,
          beforePrompt,
          compiledPrompt: '',
          error: errPayload.error ?? `Ollama seed-merge unavailable (HTTP ${res.status}).`,
          completedAt: new Date().toISOString(),
        };
      } else if (!res.ok) {
        const errPayload = (await res.json().catch(() => ({}))) as { readonly error?: string };
        trial = {
          id: baseTrialId,
          runId,
          suiteId: item.suiteId,
          caseId: item.caseId,
          strategyId: item.strategyId,
          trialIndex: item.trialIndex,
          seed: 0,
          stimulus: 'ollama-qwen4',
          status: 'failed',
          schemaValid: false,
          coherencyConflictCount: 0,
          compactChars: 0,
          estimatedTokens: 0,
          durationMs,
          llmDurationMs: durationMs,
          llmProvider: 'ollama-qwen4',
          cacheHit: false,
          compositeScore: 0,
          beforePrompt,
          compiledPrompt: '',
          error: errPayload.error ?? `Seed merge request failed (HTTP ${res.status}).`,
          completedAt: new Date().toISOString(),
        };
      } else {
        const payload = (await res.json()) as SeedMergeResponse;
        const score = scoreSeedMergeTrial(fixture, payload.mergedDraft);
        trial = {
          id: baseTrialId,
          runId,
          suiteId: item.suiteId,
          caseId: item.caseId,
          strategyId: item.strategyId,
          trialIndex: item.trialIndex,
          seed: 0,
          stimulus: 'ollama-qwen4',
          status: score.passed ? 'passed' : 'failed',
          schemaValid: score.schemaValid,
          coherencyConflictCount: 0,
          compactChars: score.compactChars,
          estimatedTokens: score.estimatedTokens,
          durationMs,
          llmDurationMs: payload.telemetry.ollamaEvalMs,
          llmProvider: payload.telemetry.model,
          llmSummary: `${payload.telemetry.patchedFields.join(', ') || 'no fields'} (${payload.telemetry.promptTokens}→${payload.telemetry.completionTokens} tok)`,
          cacheHit: false,
          compositeScore: score.compositeScore,
          scoreBreakdown: score.checks.map((c, idx) => ({
            id: `sm_${idx}`,
            label: c.label,
            earned: c.passed ? 1 : 0,
            max: 1,
            passed: c.passed,
            reason: c.detail,
          })),
          beforePrompt,
          compiledPrompt: score.compiledPrompt,
          completedAt: new Date().toISOString(),
        };
      }
    } catch (err) {
      const durationMs = Date.now() - t0;
      trial = {
        id: baseTrialId,
        runId,
        suiteId: item.suiteId,
        caseId: item.caseId,
        strategyId: item.strategyId,
        trialIndex: item.trialIndex,
        seed: 0,
        stimulus: 'ollama-qwen4',
        status: 'infra_error',
        schemaValid: false,
        coherencyConflictCount: 0,
        compactChars: 0,
        estimatedTokens: 0,
        durationMs,
        llmDurationMs: durationMs,
        llmProvider: 'ollama-qwen4',
        cacheHit: false,
        compositeScore: 0,
        beforePrompt,
        compiledPrompt: '',
        error: err instanceof Error ? err.message : 'Network error calling /api/ollama/merge-seed.',
        completedAt: new Date().toISOString(),
      };
    }

    trials.push(trial);
    callbacks?.onRunUpdated?.(makeRun('running'));
  }

  const finalRun = makeRun(cancelled ? 'cancelled' : 'completed');
  callbacks?.onProgress?.({
    completedTrials: trials.length,
    totalTrials: work.length,
    currentLabel: cancelled ? 'Cancelled' : 'Completed seed-merge eval suite',
    stageLabel: 'Done',
  });
  callbacks?.onRunUpdated?.(finalRun);
  return finalRun;
}
