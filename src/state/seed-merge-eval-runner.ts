/**
 * Dedicated LLM-only `/evals` runner for the Phase 3B Seed-Modifier Merge suite.
 *
 * Phase 1: Calls `POST /api/ollama/merge-seed` (`qwen4:latest`) for all trials
 * with zero ComfyUI renders. Never falls back to the unmerged base prompt on HTTP errors:
 * - HTTP `503`, network error, or abort -> `status: 'infra_error'`
 * - HTTP `422` -> `status: 'schema_reject'`
 *
 * Phase 2 (batched): Calls `POST /api/ollama/judge-seed-merge` (`d1-omni:2b` via
 * Ollama `/v1/systemone`) once per trial that produced a merged prompt so Ollama
 * only swaps `qwen4:latest -> d1-omni:2b` once per run. Gracefully preserves
 * deterministic scoring if `d1-omni:2b` is unavailable.
 */
import { compileAndValidateFormDraft } from '../schema/ideogram-validator.js';
import type { SeedMergeJudgeQuestionId, SeedMergeJudgeResult } from '../server/ollama-client.js';
import type { SeedMergeResponse } from '../server/seed-merge-engine.js';
import { applySuggestedBboxAdjustmentsToDraft } from './draft-field-diff.js';
import {
  type EvalRunConfig,
  type EvalRunRecord,
  type EvalScoreCheck,
  type EvalSuiteBaseline,
  type EvalSuiteSpec,
  type EvalTrialRecord,
  summarizeEvalTrials,
} from './eval-metrics.js';
import {
  SEED_MERGE_EVAL_FIXTURES,
  SEED_MERGE_SUITE_ID,
  type SeedMergeEvalFixture,
  scoreSeedMergeTrial,
} from './seed-merge-eval-suite.js';

type SeedMergeTrialScore = ReturnType<typeof scoreSeedMergeTrial>;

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

const SYSTEM_ONE_OUTPUT_WEIGHTS: readonly {
  readonly key: SeedMergeJudgeQuestionId;
  readonly label: string;
  readonly weight: number;
}[] = [
  { key: 'seed_applied_descriptions', label: 'System 1 · seed_applied_descriptions', weight: 25 },
  { key: 'seed_applied_elements', label: 'System 1 · seed_applied_elements', weight: 20 },
  { key: 'seed_applied_bboxes', label: 'System 1 · seed_applied_bboxes', weight: 10 },
  { key: 'seed_prompting_applied', label: 'System 1 · seed_prompting_applied', weight: 25 },
];

const SYSTEM_ONE_CRITIQUE_META: readonly {
  readonly key: SeedMergeJudgeQuestionId;
  readonly label: string;
  readonly lowerIsBetter: boolean;
  readonly hint: string;
}[] = [
  {
    key: 'seed_prompting_quality',
    label: 'Prompt critique · seed_prompting_quality',
    lowerIsBetter: false,
    hint: 'instructions adequate for this merge',
  },
  {
    key: 'seed_prompting_alterations',
    label: 'Prompt critique · seed_prompting_alterations',
    lowerIsBetter: true,
    hint: 'lower is better (general prompt edits needed?)',
  },
  {
    key: 'seed_prompting_alterations_descriptions',
    label: 'Prompt critique · seed_prompting_alterations_descriptions',
    lowerIsBetter: true,
    hint: 'lower is better (description rules needed?)',
  },
  {
    key: 'seed_prompting_alterations_bboxes',
    label: 'Prompt critique · seed_prompting_alterations_bboxes',
    lowerIsBetter: true,
    hint: 'lower is better (bbox rules needed?)',
  },
];

const SYSTEM_ONE_OUTPUT_PASS_THRESHOLD = 0.65;
const SYSTEM_ONE_COMPOSITE_PASS_THRESHOLD = 75;

export function buildBlendedSeedMergeScoring(
  deterministicScore: SeedMergeTrialScore,
  judge: SeedMergeJudgeResult,
): {
  readonly compositeScore: number;
  readonly passed: boolean;
  readonly scoreBreakdown: readonly EvalScoreCheck[];
} | null {
  const presentOutputs = SYSTEM_ONE_OUTPUT_WEIGHTS.filter(
    (item) => typeof judge.scores[item.key] === 'number',
  );
  if (presentOutputs.length === 0) return null;

  const breakdown: EvalScoreCheck[] = [];

  // First 3 deterministic checks are structural invariants -> hard gates (0 pts, must pass).
  const gateChecks = deterministicScore.checks.slice(0, 3);
  gateChecks.forEach((check, idx) => {
    breakdown.push({
      id: `sm_gate_${idx}`,
      label: check.label,
      earned: 0,
      max: 0,
      passed: check.passed,
      reason: check.detail,
      kind: 'gate',
    });
  });

  // Remaining deterministic checks are cue adoption + stale cue removal -> 20 pts total.
  const cueChecks = deterministicScore.checks.slice(3);
  const cuePassedCount = cueChecks.filter((c) => c.passed).length;
  const cueRatio = cueChecks.length > 0 ? cuePassedCount / cueChecks.length : 1;
  const cueEarned = Math.round(cueRatio * 20);
  const missedCueSummary = cueChecks
    .filter((c) => !c.passed)
    .map((c) => `${c.label} (${c.detail})`)
    .join('; ');
  breakdown.push({
    id: 'sm_deterministic_cues',
    label: 'Deterministic cues (adopted + stale removed)',
    earned: cueEarned,
    max: 20,
    passed: cueRatio >= 1,
    reason:
      cueRatio >= 1
        ? `${cuePassedCount}/${cueChecks.length} deterministic cue checks satisfied`
        : `${cuePassedCount}/${cueChecks.length} satisfied — missed: ${missedCueSummary}`,
    kind: 'points',
  });

  // System 1 output grading checks -> 80 pts total (normalized if a subset answered).
  const rawWeightSum = presentOutputs.reduce((sum, item) => sum + item.weight, 0);
  const weightScale = rawWeightSum > 0 ? 80 / rawWeightSum : 1;
  let outputEarned = 0;
  for (const item of presentOutputs) {
    const prob = judge.scores[item.key]!;
    const scaledMax = Math.round(item.weight * weightScale);
    const earned = Math.round(prob * scaledMax);
    outputEarned += earned;
    breakdown.push({
      id: `s1_${item.key}`,
      label: item.label,
      earned,
      max: scaledMax,
      passed: prob >= SYSTEM_ONE_OUTPUT_PASS_THRESHOLD,
      reason: `noul ${(prob * 100).toFixed(0)}% (${judge.model})`,
      kind: 'points',
    });
  }

  // System 1 meta-prompt critique checks -> diagnostic info only (0 pts).
  for (const item of SYSTEM_ONE_CRITIQUE_META) {
    const prob = judge.scores[item.key];
    if (typeof prob !== 'number') continue;
    breakdown.push({
      id: `s1_${item.key}`,
      label: item.label,
      earned: 0,
      max: 0,
      passed: item.lowerIsBetter ? prob <= 0.45 : prob >= SYSTEM_ONE_OUTPUT_PASS_THRESHOLD,
      reason: `noul ${(prob * 100).toFixed(0)}% · ${item.hint}`,
      kind: 'info',
    });
  }

  if (judge.note) {
    breakdown.push({
      id: 's1_note',
      label: 'System 1 judge note',
      earned: 0,
      max: 0,
      passed: true,
      reason: judge.note,
      kind: 'info',
    });
  }

  const compositeScore = Math.max(0, Math.min(100, cueEarned + outputEarned));
  const allGatesPassed = gateChecks.every((g) => g.passed);
  const passed =
    allGatesPassed && cueRatio >= 1 && compositeScore >= SYSTEM_ONE_COMPOSITE_PASS_THRESHOLD;

  return {
    compositeScore,
    passed,
    scoreBreakdown: breakdown,
  };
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
  let systemOneUsed = false;
  const makeRun = (status: EvalRunRecord['status']): EvalRunRecord => ({
    runId,
    trackKind: 'seed-merge',
    startedAt,
    ...(status !== 'running' ? { completedAt: new Date().toISOString() } : {}),
    status,
    suiteIds: [...new Set(work.map((w) => w.suiteId))],
    config,
    modelLabel: systemOneUsed
      ? 'qwen4:latest + d1-omni:2b (seed-merge + System 1)'
      : 'qwen4:latest (seed-merge LLM)',
    trials: [...trials],
    summaries: summarizeEvalTrials(trials, config.targetK, allSuites, baselines),
  });

  callbacks?.onRunUpdated?.(makeRun('running'));

  const judgedCandidates: {
    readonly trialArrayIdx: number;
    readonly fixture: SeedMergeEvalFixture;
    readonly deterministicScore: SeedMergeTrialScore;
    readonly inputCompact: string;
    readonly outputCompact: string;
  }[] = [];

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
    const compiledBefore = compileAndValidateFormDraft(fixture.baseDraft);
    const beforePrompt = compiledBefore.prettyPrompt;
    const seedMergeMeta = {
      fixtureId: fixture.id,
      fixtureTitle: fixture.title,
      mode: fixture.mode,
      seed: fixture.seed,
      ...(fixture.previousSeed ? { previousSeed: fixture.previousSeed } : {}),
      ...(fixture.targetElementId ? { targetElementId: fixture.targetElementId } : {}),
      allowBboxSuggestions: Boolean(fixture.allowBboxSuggestions),
    };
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
          seedMergeMeta,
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
          seedMergeMeta,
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
          seedMergeMeta,
          error: errPayload.error ?? `Seed merge request failed (HTTP ${res.status}).`,
          completedAt: new Date().toISOString(),
        };
      } else {
        const payload = (await res.json()) as SeedMergeResponse;
        const score = scoreSeedMergeTrial(fixture, payload.mergedDraft);
        const suggestedBboxes =
          fixture.allowBboxSuggestions && payload.suggestedBboxAdjustments?.length
            ? payload.suggestedBboxAdjustments
            : [];
        const evaluatedDraft =
          suggestedBboxes.length > 0
            ? applySuggestedBboxAdjustmentsToDraft(payload.mergedDraft, suggestedBboxes)
            : payload.mergedDraft;
        const evaluatedCompiled =
          suggestedBboxes.length > 0
            ? compileAndValidateFormDraft(evaluatedDraft).compactPrompt
            : score.compiledPrompt;
        const bboxSummary =
          suggestedBboxes.length > 0
            ? ` + ${suggestedBboxes.length} bbox suggestion${suggestedBboxes.length === 1 ? '' : 's'}`
            : fixture.allowBboxSuggestions
              ? ' + 0 bbox suggestions'
              : '';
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
          llmSummary: `${payload.telemetry.patchedFields.join(', ') || 'no fields'}${bboxSummary} (${payload.telemetry.promptTokens}→${payload.telemetry.completionTokens} tok)`,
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
          compiledPrompt: evaluatedCompiled,
          seedMergeMeta,
          completedAt: new Date().toISOString(),
        };
        if (evaluatedCompiled) {
          judgedCandidates.push({
            trialArrayIdx: trials.length,
            fixture,
            deterministicScore: score,
            inputCompact: compiledBefore.compactPrompt,
            outputCompact: evaluatedCompiled,
          });
        }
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
        seedMergeMeta,
        error: err instanceof Error ? err.message : 'Network error calling /api/ollama/merge-seed.',
        completedAt: new Date().toISOString(),
      };
    }

    trials.push(trial);
    callbacks?.onRunUpdated?.(makeRun('running'));
  }

  // Phase 2 (batched): run System 1 (d1-omni:2b) judge pass over all merged trials
  // so Ollama swaps qwen4:latest -> d1-omni:2b at most once per run.
  if (!cancelled && judgedCandidates.length > 0) {
    let judgeUnavailableNote: string | null = null;
    for (let j = 0; j < judgedCandidates.length; j += 1) {
      if (callbacks?.isCancelled?.()) {
        cancelled = true;
        break;
      }
      const cand = judgedCandidates[j]!;
      const existing = trials[cand.trialArrayIdx]!;

      if (judgeUnavailableNote) {
        trials[cand.trialArrayIdx] = {
          ...existing,
          scoreBreakdown: [
            ...(existing.scoreBreakdown ?? []),
            {
              id: 's1_unavailable',
              label: 'System 1 judge (d1-omni:2b)',
              earned: 0,
              max: 0,
              passed: true,
              reason: judgeUnavailableNote,
              kind: 'info',
            },
          ],
        };
        continue;
      }

      callbacks?.onProgress?.({
        completedTrials: work.length,
        totalTrials: work.length,
        currentLabel: `${cand.fixture.title} (System 1 ${j + 1}/${judgedCandidates.length})`,
        stageLabel: 'Running System 1 (d1-omni:2b) judge pass',
      });

      try {
        const res = await doFetch('/api/ollama/judge-seed-merge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            seed: cand.fixture.seed,
            mode: cand.fixture.mode,
            ...(cand.fixture.previousSeed ? { previousSeed: cand.fixture.previousSeed } : {}),
            ...(cand.fixture.targetElementId
              ? { targetElementId: cand.fixture.targetElementId }
              : {}),
            allowBboxSuggestions: Boolean(cand.fixture.allowBboxSuggestions),
            inputPrompt: cand.inputCompact,
            outputPrompt: cand.outputCompact,
          }),
        });

        if (!res.ok) {
          judgeUnavailableNote = `System 1 judge endpoint returned HTTP ${res.status}; kept deterministic score.`;
          trials[cand.trialArrayIdx] = {
            ...existing,
            scoreBreakdown: [
              ...(existing.scoreBreakdown ?? []),
              {
                id: 's1_unavailable',
                label: 'System 1 judge (d1-omni:2b)',
                earned: 0,
                max: 0,
                passed: true,
                reason: judgeUnavailableNote,
                kind: 'info',
              },
            ],
          };
          continue;
        }

        const judgeResult = (await res.json()) as SeedMergeJudgeResult;
        const blended = judgeResult.available
          ? buildBlendedSeedMergeScoring(cand.deterministicScore, judgeResult)
          : null;

        if (!blended) {
          judgeUnavailableNote =
            judgeResult.note ??
            `System 1 judge (${judgeResult.model || 'd1-omni:2b'}) unavailable; kept deterministic score.`;
          trials[cand.trialArrayIdx] = {
            ...existing,
            scoreBreakdown: [
              ...(existing.scoreBreakdown ?? []),
              {
                id: 's1_unavailable',
                label: 'System 1 judge (d1-omni:2b)',
                earned: 0,
                max: 0,
                passed: true,
                reason: judgeUnavailableNote,
                kind: 'info',
              },
            ],
          };
          continue;
        }

        systemOneUsed = true;
        trials[cand.trialArrayIdx] = {
          ...existing,
          status: blended.passed ? 'passed' : 'failed',
          compositeScore: blended.compositeScore,
          scoreBreakdown: blended.scoreBreakdown,
          durationMs: existing.durationMs + judgeResult.durationMs,
          llmSummary: `${existing.llmSummary ?? 'merged'} · ${judgeResult.model} ${blended.compositeScore}/100`,
        };
      } catch (err) {
        judgeUnavailableNote =
          err instanceof Error
            ? `System 1 judge request failed (${err.message}); kept deterministic score.`
            : 'System 1 judge request failed; kept deterministic score.';
        trials[cand.trialArrayIdx] = {
          ...existing,
          scoreBreakdown: [
            ...(existing.scoreBreakdown ?? []),
            {
              id: 's1_unavailable',
              label: 'System 1 judge (d1-omni:2b)',
              earned: 0,
              max: 0,
              passed: true,
              reason: judgeUnavailableNote,
              kind: 'info',
            },
          ],
        };
      }

      callbacks?.onRunUpdated?.(makeRun('running'));
    }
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
