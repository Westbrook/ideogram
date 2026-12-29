/**
 * Deterministic, step-resumable wave executor engine for `/evals` jobs executed by
 * `EvalJobOrchestrator`.
 *
 * Groups work into model-homogeneous waves, journals `activeStep` before each dispatch,
 * adopts in-flight ComfyUI `prompt_id`s via `resumePromptId`, persists dirty trials atomically
 * via `EvalResultsStorage.saveRun(..., { dirtyTrialIds })`, and supports cooperative pause.
 */
import {
  type EvalActiveStepKind,
  type EvalQueueJob,
  type EvalRunInputBundle,
  isExecutionErrorTrialStatus,
} from '../../evals/eval-queue-types.js';
import {
  expandGenerationWorkItems,
  scoreGenerationTrial,
} from '../../evals/generation-eval-scorer.js';
import {
  DEFAULT_EVAL_SUCCESS_CRITERIA,
  type EvalRunRecord,
  type EvalTrialRecord,
  summarizeEvalTrials,
} from '../../state/eval-metrics.js';
import { attachLiftAcrossTrials } from '../../state/reference-fidelity-eval-runner.js';
import type { EvalExecutionPort, EvalStepContext } from './eval-execution-port.js';

export interface PlannedWaveStep {
  readonly stepKey: string;
  readonly stepKind: EvalActiveStepKind;
  readonly waveIndex: number;
  readonly waveLabel: string;
  readonly affectedTrialIds: readonly string[];
  readonly seed: number;
  readonly runtimeTag: string;
  readonly domain: 'ollama' | 'comfy' | 'cpu';
  readonly run: (ctx: EvalStepContext, currentRun: EvalRunRecord, job: EvalQueueJob) => Promise<{
    readonly trials: readonly EvalTrialRecord[];
    readonly dirtyTrialIds?: ReadonlySet<string>;
    readonly waveIntermediatesPatch?: Readonly<Record<string, unknown>>;
    readonly adoptedComfyPromptId?: string;
  }>;
}

export interface EvalWavePlan {
  readonly totalWaves: number;
  readonly steps: readonly PlannedWaveStep[];
}

function buildStepKey(waveIndex: number, suffix: string): string {
  return `w${waveIndex}:${suffix}`;
}

function upsertTrials(
  existing: readonly EvalTrialRecord[],
  updates: readonly EvalTrialRecord[],
): readonly EvalTrialRecord[] {
  if (updates.length === 0) return existing;
  const byId = new Map(existing.map((t) => [t.id, t]));
  for (const u of updates) {
    byId.set(u.id, u);
  }
  return Array.from(byId.values());
}

/**
 * Builds an ordered wave plan for an `EvalQueueJob` targeting `bundle` and `run`.
 */
export function buildEvalWavePlan(
  job: EvalQueueJob,
  bundle: EvalRunInputBundle,
  initialRun: EvalRunRecord,
  port: EvalExecutionPort,
): EvalWavePlan {
  const criteria = job.rescoreCriteria ?? bundle.criteria ?? DEFAULT_EVAL_SUCCESS_CRITERIA;
  const targetSet =
    job.targetTrialIds && job.targetTrialIds.length > 0 ? new Set(job.targetTrialIds) : null;

  // Rescore job: pure CPU recomputation against persisted run outputs
  if (job.kind === 'eval-rescore') {
    const step: PlannedWaveStep = {
      stepKey: buildStepKey(0, 'rescore'),
      stepKind: 'post-run-enrichment',
      waveIndex: 0,
      waveLabel: 'Wave 1/1 (CPU): Rescoring trials',
      affectedTrialIds: [],
      seed: 0,
      runtimeTag: 'cpu:rescore',
      domain: 'cpu',
      async run(_ctx, currentRun) {
        const dirty = new Set<string>();
        const rescored = currentRun.trials.map((trial) => {
          if (trial.status === 'infra_error' || trial.status === 'skipped') {
            return trial;
          }
          if (
            currentRun.trackKind === 'generation' ||
            bundle.trackKind === 'generation'
          ) {
            const scored = scoreGenerationTrial({
              compiledPrompt: trial.compiledPrompt,
              schemaValid: trial.schemaValid,
              compactChars: trial.compactChars,
              coherencyConflictCount: trial.coherencyConflictCount,
              criteria,
              pixelAudit: trial.pixelAudit,
              preflightOnly: currentRun.config.batchMode === 'preflight-only',
            });
            dirty.add(trial.id);
            return {
              ...trial,
              status: scored.status,
              compositeScore: scored.compositeScore,
              scoreBreakdown: scored.scoreBreakdown,
              estimatedTokens: scored.estimatedTokens,
            };
          }
          return trial;
        });
        const finalTrials =
          bundle.trackKind === 'reference-fidelity'
            ? attachLiftAcrossTrials([...rescored])
            : rescored;
        return { trials: finalTrials, dirtyTrialIds: dirty };
      },
    };
    return { totalWaves: 1, steps: [step] };
  }

  // Sidecar pass: non-destructive enrichment step (`affectedTrialIds: []`)
  if (job.kind === 'eval-sidecar-pass') {
    const step: PlannedWaveStep = {
      stepKey: buildStepKey(0, 'sidecar'),
      stepKind: 'post-run-enrichment',
      waveIndex: 0,
      waveLabel: 'Wave 1/1 (Ollama): System 1 sidecar check',
      affectedTrialIds: [],
      seed: 0,
      runtimeTag: 'ollama:d1-omni:2b',
      domain: 'ollama',
      async run(ctx, currentRun) {
        if (!port.runSidecarEquivalenceCheck) {
          return { trials: currentRun.trials };
        }
        const nextTrials = await port.runSidecarEquivalenceCheck(bundle, currentRun.trials, ctx);
        return { trials: nextTrials };
      },
    };
    return { totalWaves: 1, steps: [step] };
  }

  // Initial or retry execution for generation track (Suites 1-8)
  const { items } = expandGenerationWorkItems(bundle.suites, bundle.config, bundle.seedsByTrialKey);
  const activeItems = targetSet
    ? items.filter((item) => targetSet.has(item.trialId))
    : job.kind === 'eval-retry-trials'
      ? items.filter((item) => {
          const existing = initialRun.trials.find((t) => t.id === item.trialId);
          return !existing || isExecutionErrorTrialStatus(existing.status);
        })
      : items;

  const isPreflightOnly = bundle.config.batchMode === 'preflight-only' && !job.forceRender;
  const totalWaves = isPreflightOnly ? 3 : 5;
  const steps: PlannedWaveStep[] = [];

  // Wave 1: Ollama prompt generation (qwen4:latest)
  for (const item of activeItems.filter((it) => it.waveGroup === 'ollama')) {
    const stepKey = buildStepKey(0, `ollama:${item.trialId}`);
    steps.push({
      stepKey,
      stepKind: 'trial',
      waveIndex: 0,
      waveLabel: `Wave 1/${totalWaves} (Ollama): Generating prompts`,
      affectedTrialIds: [item.trialId],
      seed: item.seed,
      runtimeTag: `ollama:${item.strategy.modelId ?? 'qwen4:latest'}`,
      domain: 'ollama',
      async run(ctx, currentRun) {
        const prompt =
          bundle.promptOverrides?.[item.testCase.id] ??
          item.strategy.promptTemplate ??
          item.testCase.description;
        const expanded = await port.expandPromptToDraft(prompt, item.strategy.modelId, ctx);
        const scored = scoreGenerationTrial({
          compiledPrompt: expanded.compactJson,
          schemaValid: expanded.schemaValid,
          compactChars: expanded.compactJson.length,
          criteria,
          preflightOnly: isPreflightOnly,
        });
        const trial: EvalTrialRecord = {
          id: item.trialId,
          runId: currentRun.runId,
          suiteId: item.suite.id,
          caseId: item.testCase.id,
          strategyId: item.strategy.id,
          ...(item.strategy.modelId ? { modelId: item.strategy.modelId } : {}),
          trialIndex: item.trialIndex,
          seed: item.seed,
          stimulus: item.strategy.stimulus,
          status: scored.status,
          schemaValid: expanded.schemaValid,
          coherencyConflictCount: scored.coherencyConflictCount,
          compactChars: expanded.compactJson.length,
          estimatedTokens: scored.estimatedTokens,
          durationMs: expanded.durationMs,
          llmDurationMs: expanded.durationMs,
          cacheHit: false,
          compositeScore: scored.compositeScore,
          scoreBreakdown: scored.scoreBreakdown,
          compiledPrompt: expanded.compactJson,
          completedAt: new Date().toISOString(),
        };
        return {
          trials: upsertTrials(currentRun.trials, [trial]),
          dirtyTrialIds: new Set([trial.id]),
          waveIntermediatesPatch: {
            [`draft:${item.trialId}`]: {
              compiledPrompt: expanded.compactJson,
              schemaValid: expanded.schemaValid,
            },
          },
        };
      },
    });
  }

  // Wave 2: ComfyUI MagicPrompt LoRA text expansion
  for (const item of activeItems.filter((it) => it.waveGroup === 'comfy-magic-prompt')) {
    const stepKey = buildStepKey(1, `magic:${item.trialId}`);
    steps.push({
      stepKey,
      stepKind: 'trial',
      waveIndex: 1,
      waveLabel: `Wave 2/${totalWaves} (ComfyUI): Magic Prompt expansion`,
      affectedTrialIds: [item.trialId],
      seed: item.seed,
      runtimeTag: 'comfy:magic-prompt',
      domain: 'comfy',
      async run(ctx, currentRun) {
        const prompt =
          bundle.promptOverrides?.[item.testCase.id] ??
          item.strategy.promptTemplate ??
          item.testCase.description;
        const expanded = await port.runComfyMagicPrompt(prompt, 1024, 1024, ctx);
        let schemaValid = false;
        try {
          JSON.parse(expanded.caption);
          schemaValid = true;
        } catch {
          schemaValid = false;
        }
        const scored = scoreGenerationTrial({
          compiledPrompt: expanded.caption,
          schemaValid,
          compactChars: expanded.caption.length,
          criteria,
          preflightOnly: isPreflightOnly,
        });
        const trial: EvalTrialRecord = {
          id: item.trialId,
          runId: currentRun.runId,
          suiteId: item.suite.id,
          caseId: item.testCase.id,
          strategyId: item.strategy.id,
          ...(item.strategy.modelId ? { modelId: item.strategy.modelId } : {}),
          trialIndex: item.trialIndex,
          seed: item.seed,
          stimulus: item.strategy.stimulus,
          status: scored.status,
          schemaValid,
          coherencyConflictCount: scored.coherencyConflictCount,
          compactChars: expanded.caption.length,
          estimatedTokens: scored.estimatedTokens,
          durationMs: expanded.durationMs,
          llmDurationMs: expanded.durationMs,
          cacheHit: false,
          compositeScore: scored.compositeScore,
          scoreBreakdown: scored.scoreBreakdown,
          compiledPrompt: expanded.caption,
          upstreamJobId: expanded.promptId,
          completedAt: new Date().toISOString(),
        };
        return {
          trials: upsertTrials(currentRun.trials, [trial]),
          dirtyTrialIds: new Set([trial.id]),
          adoptedComfyPromptId: expanded.promptId,
          waveIntermediatesPatch: {
            [`draft:${item.trialId}`]: {
              compiledPrompt: expanded.caption,
              schemaValid,
            },
          },
        };
      },
    });
  }

  // Wave 3: CPU static/schema compile
  for (const item of activeItems.filter((it) => it.waveGroup === 'cpu')) {
    const stepKey = buildStepKey(2, `cpu:${item.trialId}`);
    steps.push({
      stepKey,
      stepKind: 'trial',
      waveIndex: 2,
      waveLabel: `Wave 3/${totalWaves} (CPU): Compiling & validating prompts`,
      affectedTrialIds: [item.trialId],
      seed: item.seed,
      runtimeTag: 'cpu:compile',
      domain: 'cpu',
      async run(_ctx, currentRun) {
        const compiled =
          bundle.promptOverrides?.[item.testCase.id] ??
          item.strategy.samplePromptJson ??
          item.strategy.promptTemplate ??
          JSON.stringify({ high_level_description: item.testCase.description });
        let schemaValid = false;
        try {
          const parsed = JSON.parse(compiled) as Record<string, unknown>;
          schemaValid = Boolean(parsed && typeof parsed === 'object');
        } catch {
          schemaValid = false;
        }
        const scored = scoreGenerationTrial({
          compiledPrompt: compiled,
          schemaValid,
          compactChars: compiled.length,
          criteria,
          preflightOnly: isPreflightOnly,
        });
        const trial: EvalTrialRecord = {
          id: item.trialId,
          runId: currentRun.runId,
          suiteId: item.suite.id,
          caseId: item.testCase.id,
          strategyId: item.strategy.id,
          ...(item.strategy.modelId ? { modelId: item.strategy.modelId } : {}),
          trialIndex: item.trialIndex,
          seed: item.seed,
          stimulus: item.strategy.stimulus,
          status: scored.status,
          schemaValid,
          coherencyConflictCount: scored.coherencyConflictCount,
          compactChars: compiled.length,
          estimatedTokens: scored.estimatedTokens,
          durationMs: 1,
          cacheHit: false,
          compositeScore: scored.compositeScore,
          scoreBreakdown: scored.scoreBreakdown,
          compiledPrompt: compiled,
          completedAt: new Date().toISOString(),
        };
        return {
          trials: upsertTrials(currentRun.trials, [trial]),
          dirtyTrialIds: new Set([trial.id]),
        };
      },
    });
  }

  // Wave 4 & 5: ComfyUI Ideogram renders + pixel audit (unless preflight-only)
  if (!isPreflightOnly) {
    for (const item of activeItems) {
      const renderStepKey = buildStepKey(3, `render:${item.trialId}`);
      steps.push({
        stepKey: renderStepKey,
        stepKind: 'trial',
        waveIndex: 3,
        waveLabel: `Wave 4/${totalWaves} (ComfyUI): Rendering images`,
        affectedTrialIds: [item.trialId],
        seed: item.seed,
        runtimeTag: 'comfy:ideogram',
        domain: 'comfy',
        async run(ctx, currentRun) {
          const existing = currentRun.trials.find((t) => t.id === item.trialId);
          if (!existing || existing.status === 'infra_error') {
            return { trials: currentRun.trials };
          }
          const is2mp = bundle.config.megapixelTier === '2mp';
          const width = is2mp ? 1408 : 1024;
          const height = is2mp ? 1408 : 1024;
          const renderRes = await port.submitAndWaitImageRender(
            existing.compiledPrompt,
            {
              width,
              height,
              steps: 12,
              seed: item.seed,
              operation: 'generate',
              useMagicPromptLora: item.strategy.usesMagicPromptLora,
            },
            ctx,
          );
          const fileName = `${item.trialId.replace(/[^a-zA-Z0-9._-]/g, '_')}.png`;
          const artifact = await port.saveTrialArtifact(
            currentRun.runId,
            fileName,
            renderRes.pngBytes,
            currentRun.startedAt,
          );
          const pixelAudit = await port.auditPng(renderRes.pngBytes, []);
          const scored = scoreGenerationTrial({
            compiledPrompt: existing.compiledPrompt,
            schemaValid: existing.schemaValid,
            compactChars: existing.compactChars,
            coherencyConflictCount: existing.coherencyConflictCount,
            criteria,
            pixelAudit,
            preflightOnly: false,
          });
          const updated: EvalTrialRecord = {
            ...existing,
            status: scored.status,
            compositeScore: scored.compositeScore,
            scoreBreakdown: scored.scoreBreakdown,
            upstreamJobId: renderRes.promptId,
            ...(artifact.url ? { imageUrl: artifact.url } : {}),
            ...(artifact.diskImagePath ? { diskImagePath: artifact.diskImagePath } : {}),
            ...(pixelAudit ? { pixelAudit } : {}),
            completedAt: new Date().toISOString(),
          };
          return {
            trials: upsertTrials(currentRun.trials, [updated]),
            dirtyTrialIds: new Set([updated.id]),
            adoptedComfyPromptId: renderRes.promptId,
          };
        },
      });
    }
  }

  return { totalWaves, steps };
}

/**
 * Recomputes summary rollups using `bundle.strategyLabels` fallback for reattaching tabs.
 */
export function recomputeRunSummaries(
  run: EvalRunRecord,
  bundle: EvalRunInputBundle,
): EvalRunRecord {
  const summaries = summarizeEvalTrials(
    run.trials,
    run.config.targetK,
    bundle.suites,
    undefined,
    bundle.strategyLabels,
  );
  return { ...run, summaries };
}
