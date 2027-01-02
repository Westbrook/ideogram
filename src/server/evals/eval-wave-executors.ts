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
import { packComparisonBatches } from '../../harvest/candidate-gating.js';
import {
  applyCompareLinksToClusters,
  applyConfirmOutcomesToClusters,
  buildLabelMergeCandidatePairs,
  mergeSimilarClustersByLabelScores,
} from '../../harvest/harvest-clustering.js';
import { computeDHashHex64, extractOkLabPalette } from '../../harvest/oklab-color.js';
import {
  type BatchComparisonResult,
  type CandidateConfirmationOutcome,
  HARVEST_PROMPT_VERSION,
  type HarvestEntity,
  type HarvestEvalFixtureEntry,
  type HarvestObservation,
  type HarvestObservationRecord,
  type HarvestReferenceCard,
  type MultiRefArmId,
  type MultiRefManifestCase,
  type MultiRefSlotAudit,
  type ReferenceDerivationMode,
  type ReferenceFidelityArmId,
  type ReferenceFidelityManifestCase,
  VISION_QUEUE_LIMITS,
  type VisionProviderId,
} from '../../schema/harvest-types.js';
import { compileAndValidateFormDraft } from '../../schema/ideogram-validator.js';
import { applySuggestedBboxAdjustmentsToDraft } from '../../state/draft-field-diff.js';
import {
  CANONICAL_SEED_BANK,
  DEFAULT_EVAL_SUCCESS_CRITERIA,
  type EvalRunRecord,
  type EvalStrategySpec,
  type EvalTrialRecord,
  summarizeEvalTrials,
} from '../../state/eval-metrics.js';
import {
  getHarvestClusteringArmSpec,
  HARVEST_CLUSTERING_ARMS,
  HARVEST_CLUSTERING_SUITE_ID,
  type HarvestClusteringArmId,
  type HarvestClusteringManifestSet,
  MAX_CLUSTERING_CONFIRM_PROBES_PER_SET,
  MAX_CLUSTERING_LABEL_PAIRS_PER_SET,
  scoreHarvestClusteringTrial,
} from '../../state/harvest-clustering-eval-suite.js';
import {
  computeStage0NearestNeighborHitRate,
  scoreBatchCooccurrenceHarvestTrial,
  scoreConfirmationHarvestTrial,
  scoreSingleImageHarvestTrial,
} from '../../state/harvest-eval-scoring.js';
import { attachLiftAcrossTrials } from '../../state/reference-fidelity-eval-runner.js';
import {
  buildReferenceConditionedInstructionPrompt,
  getReferenceFidelityArmSpec,
  REFERENCE_FIDELITY_ARMS,
  REFERENCE_FIDELITY_SUITE_ID,
  scoreReferenceFidelityTrial,
} from '../../state/reference-fidelity-eval-suite.js';
import {
  attachMultiRefLiftAcrossTrials,
  getMultiRefArmSpec,
  MULTI_REF_ARMS,
  MULTI_REF_SUITE_ID,
  scoreMultiRefTrial,
} from '../../state/reference-multi-fidelity-eval-suite.js';
import { buildBlendedSeedMergeScoring } from '../../state/seed-merge-eval-runner.js';
import {
  SEED_MERGE_EVAL_FIXTURES,
  SEED_MERGE_SUITE_ID,
  scoreSeedMergeTrial,
} from '../../state/seed-merge-eval-suite.js';
import { decodePngToRgba } from '../png-codec.js';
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
  readonly run: (
    ctx: EvalStepContext,
    currentRun: EvalRunRecord,
    job: EvalQueueJob,
  ) => Promise<{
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
          if (trial.clusteringAudit && bundle.trackKind === 'harvest-clustering') {
            const arm = getHarvestClusteringArmSpec(trial.clusteringAudit.armId);
            const set = (bundle.clusteringSets ?? []).find(
              (s) => s.setId === trial.clusteringAudit?.setId,
            );
            const savedCmp = job.waveIntermediates?.[
              `hc:cmp:${trial.clusteringAudit.setId}:${trial.seed}:n${trial.clusteringAudit.batchSize}`
            ] as
              | {
                  batchCount: number;
                  uncomparedPairCount: number;
                  clusters: readonly HarvestEntity[];
                }
              | undefined;
            const savedCfm = job.waveIntermediates?.[
              `hc:cfm:${trial.clusteringAudit.setId}:${trial.seed}`
            ] as Record<string, CandidateConfirmationOutcome> | undefined;
            if (arm && set && savedCmp) {
              const outcomesByEntityId: Record<string, CandidateConfirmationOutcome[]> = {};
              const confByClusterHash: Record<string, Record<string, number | null>> = {};
              for (const entity of savedCmp.clusters) {
                const queryLabel = entity.visualDescriptor || entity.canonicalName;
                const list: CandidateConfirmationOutcome[] = [];
                const hashMap: Record<string, number | null> = {};
                for (const member of entity.memberRefs) {
                  const key = `${queryLabel}::${entity.kind}::${member.itemId}`;
                  const out = savedCfm?.[key];
                  if (out) {
                    list.push(out);
                    hashMap[member.contentHash] = out.confidence;
                  }
                }
                outcomesByEntityId[entity.entityId] = list;
                confByClusterHash[entity.entityId] = hashMap;
              }
              const confirmed = applyConfirmOutcomesToClusters(
                savedCmp.clusters,
                outcomesByEntityId,
                {
                  confirmThreshold: arm.confirmThreshold,
                  pruneConflicts: arm.pruneConflicts,
                  nowIso: new Date().toISOString(),
                },
              );
              const rescoredCluster = scoreHarvestClusteringTrial({
                setId: set.setId,
                arm,
                predictedEntities: confirmed.entities,
                groundTruthClusters: set.groundTruthClusters ?? [],
                confirmConfidenceByClusterHash: confByClusterHash,
                compareBatchCount: savedCmp.batchCount,
                uncomparedPairCount: savedCmp.uncomparedPairCount,
                conflictFlagCount: confirmed.conflictFlagCount,
                prunedMemberCount: confirmed.prunedMemberCount,
                nullConfirmOutcomeCount: confirmed.nullConfirmOutcomeCount,
                truncatedConfirmProbes: trial.clusteringAudit.truncatedConfirmProbes,
              });
              dirty.add(trial.id);
              const updated: EvalTrialRecord = {
                ...trial,
                status: rescoredCluster.passed ? 'passed' : 'failed',
                compositeScore: rescoredCluster.compositeScore,
                scoreBreakdown: rescoredCluster.scoreBreakdown,
                clusteringAudit: rescoredCluster.audit,
              };
              return updated;
            }
          }
          if (currentRun.trackKind === 'generation' || bundle.trackKind === 'generation') {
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
            : bundle.trackKind === 'reference-multi-fidelity'
              ? attachMultiRefLiftAcrossTrials([...rescored])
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

  // Suite 11: Seed-Modifier Merge (2-wave Ollama plan: qwen4:latest -> d1-omni:2b)
  if (bundle.trackKind === 'seed-merge') {
    const fixtureById = new Map(SEED_MERGE_EVAL_FIXTURES.map((f) => [f.id, f]));
    const work: {
      readonly trialId: string;
      readonly suiteId: string;
      readonly caseId: string;
      readonly strategyId: string;
      readonly fixtureId: string;
      readonly trialIndex: number;
    }[] = [];

    for (const suite of bundle.suites) {
      if (suite.id !== SEED_MERGE_SUITE_ID && suite.trackKind !== 'seed-merge') continue;
      for (const c of suite.cases) {
        for (const st of c.strategies) {
          for (let t = 0; t < Math.max(1, bundle.config.trialsN); t += 1) {
            for (const fixtureId of c.fixtureIds ?? []) {
              if (!fixtureById.has(fixtureId)) continue;
              const trialId = `${bundle.runId}_${fixtureId}_${t}`;
              if (targetSet && !targetSet.has(trialId)) continue;
              if (job.kind === 'eval-retry-trials' && !targetSet) {
                const existing = initialRun.trials.find((tr) => tr.id === trialId);
                if (existing && !isExecutionErrorTrialStatus(existing.status)) continue;
              }
              work.push({
                trialId,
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

    const steps: PlannedWaveStep[] = [];
    // Wave 1/2: qwen4:latest merge
    for (const item of work) {
      const fixture = fixtureById.get(item.fixtureId)!;
      steps.push({
        stepKey: buildStepKey(0, `sm-merge:${item.trialId}`),
        stepKind: 'trial',
        waveIndex: 0,
        waveLabel: 'Wave 1/2 (Ollama): Merging seed modifiers',
        affectedTrialIds: [item.trialId],
        seed: 0,
        runtimeTag: 'ollama:qwen4:latest',
        domain: 'ollama',
        async run(ctx, currentRun) {
          if (!port.mergeSeed) {
            throw new Error('Execution port does not support seed merging.');
          }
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
          const outcome = await port.mergeSeed(
            {
              draft: fixture.baseDraft,
              seed: fixture.seed,
              mode: fixture.mode,
              ...(fixture.previousSeed ? { previousSeed: fixture.previousSeed } : {}),
              ...(fixture.targetElementId ? { targetElementId: fixture.targetElementId } : {}),
              allowBboxSuggestions: Boolean(fixture.allowBboxSuggestions),
            },
            ctx,
          );
          let trial: EvalTrialRecord;
          if (!outcome.ok) {
            const status =
              outcome.statusCode === 422
                ? 'schema_reject'
                : outcome.statusCode === 503 || outcome.statusCode >= 500
                  ? 'infra_error'
                  : 'failed';
            trial = {
              id: item.trialId,
              runId: currentRun.runId,
              suiteId: item.suiteId,
              caseId: item.caseId,
              strategyId: item.strategyId,
              trialIndex: item.trialIndex,
              seed: 0,
              stimulus: 'ollama-qwen4',
              status,
              schemaValid: false,
              coherencyConflictCount: 0,
              compactChars: 0,
              estimatedTokens: 0,
              durationMs: outcome.durationMs,
              llmDurationMs: outcome.durationMs,
              llmProvider: 'ollama-qwen4',
              ...(outcome.rejectReason ? { llmSummary: outcome.rejectReason } : {}),
              cacheHit: false,
              compositeScore: 0,
              beforePrompt,
              compiledPrompt: '',
              seedMergeMeta,
              error: outcome.error,
              completedAt: new Date().toISOString(),
            };
          } else {
            const payload = outcome.response;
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
              id: item.trialId,
              runId: currentRun.runId,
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
              durationMs: outcome.durationMs,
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
          }
          return {
            trials: upsertTrials(currentRun.trials, [trial]),
            dirtyTrialIds: new Set([trial.id]),
          };
        },
      });
    }

    // Wave 2/2: batched d1-omni:2b System 1 judge pass (optional / non-fatal)
    if (port.judgeSeedMerge) {
      for (const item of work) {
        const fixture = fixtureById.get(item.fixtureId)!;
        steps.push({
          stepKey: buildStepKey(1, `sm-judge:${item.trialId}`),
          stepKind: 'post-run-enrichment',
          waveIndex: 1,
          waveLabel: 'Wave 2/2 (Ollama): System 1 seed-merge judging',
          affectedTrialIds: [],
          seed: 0,
          runtimeTag: 'ollama:d1-omni:2b',
          domain: 'ollama',
          async run(ctx, currentRun) {
            const existing = currentRun.trials.find((t) => t.id === item.trialId);
            if (!existing || !existing.compiledPrompt || !port.judgeSeedMerge) {
              return { trials: currentRun.trials };
            }
            const compiledBefore = compileAndValidateFormDraft(fixture.baseDraft);
            const judge = await port.judgeSeedMerge(
              {
                seed: fixture.seed,
                mode: fixture.mode,
                ...(fixture.previousSeed ? { previousSeed: fixture.previousSeed } : {}),
                ...(fixture.targetElementId ? { targetElementId: fixture.targetElementId } : {}),
                allowBboxSuggestions: Boolean(fixture.allowBboxSuggestions),
                inputPrompt: compiledBefore.compactPrompt,
                outputPrompt: existing.compiledPrompt,
              },
              ctx,
            );
            if (!judge) {
              return { trials: currentRun.trials };
            }
            const deterministicChecks = (existing.scoreBreakdown ?? []).map((c) => ({
              label: c.label,
              passed: c.passed,
              detail: c.reason ?? '',
            }));
            const detScore = {
              passed: existing.status === 'passed',
              schemaValid: existing.schemaValid,
              nonTargetImmutable: deterministicChecks[2]?.passed ?? true,
              compactChars: existing.compactChars,
              estimatedTokens: existing.estimatedTokens,
              compositeScore: existing.compositeScore,
              compiledPrompt: existing.compiledPrompt,
              checks: deterministicChecks,
            };
            const blended = buildBlendedSeedMergeScoring(detScore, judge);
            if (!blended) {
              return { trials: currentRun.trials };
            }
            const updated: EvalTrialRecord = {
              ...existing,
              status: blended.passed ? 'passed' : 'failed',
              compositeScore: blended.compositeScore,
              scoreBreakdown: blended.scoreBreakdown,
            };
            return {
              trials: upsertTrials(currentRun.trials, [updated]),
              dirtyTrialIds: new Set([updated.id]),
            };
          },
        });
      }
    }

    return { totalWaves: port.judgeSeedMerge ? 2 : 1, steps };
  }

  // Suites 9-10: Harvest Extraction (model-homogeneous waves sorted by provider::modelId)
  if (bundle.trackKind === 'harvest-extraction') {
    const fixtureById = new Map<string, HarvestEvalFixtureEntry>(
      (bundle.harvestFixtures ?? []).map((f) => [f.fixtureId, f]),
    );
    const strategyToProvider = (strategy: EvalStrategySpec): VisionProviderId => {
      if (strategy.stimulus === 'ollama-systemone') return 'ollama-systemone';
      if (strategy.stimulus === 'comfy-magic-prompt' || strategy.usesMagicPromptLora) {
        return 'comfyui-magic-prompt';
      }
      return 'ollama-chat';
    };

    const work: {
      readonly trialId: string;
      readonly suiteId: string;
      readonly caseId: string;
      readonly caseTitle: string;
      readonly topology: 'single-quality' | 'batch-cooccurrence';
      readonly batchSize?: number;
      readonly fixtureIds: readonly string[];
      readonly strategy: EvalStrategySpec;
      readonly provider: VisionProviderId;
      readonly modelId: string;
      readonly trialIndex: number;
      readonly seed: number;
    }[] = [];

    for (const suite of bundle.suites) {
      if (suite.trackKind !== 'harvest-extraction') continue;
      for (const c of suite.cases) {
        for (const st of c.strategies) {
          const provider = strategyToProvider(st);
          const modelId =
            st.modelId ??
            bundle.customVisionModelId?.trim() ??
            (provider === 'ollama-systemone'
              ? 'd1-omni:2b'
              : provider === 'comfyui-magic-prompt'
                ? 'Ideogram46MagicPrompt'
                : 'qwen4:latest');
          for (let t = 0; t < Math.max(1, bundle.config.trialsN); t += 1) {
            const trialId = `${suite.id}::${c.id}::${st.id}::${modelId}::t${t}`;
            if (targetSet && !targetSet.has(trialId)) continue;
            if (job.kind === 'eval-retry-trials' && !targetSet) {
              const existing = initialRun.trials.find((tr) => tr.id === trialId);
              if (existing && !isExecutionErrorTrialStatus(existing.status)) continue;
            }
            work.push({
              trialId,
              suiteId: suite.id,
              caseId: c.id,
              caseTitle: c.title,
              topology: c.topology === 'single-quality' ? 'single-quality' : 'batch-cooccurrence',
              ...(c.batchSize ? { batchSize: c.batchSize } : {}),
              fixtureIds: c.fixtureIds ?? [],
              strategy: { ...st, modelId },
              provider,
              modelId,
              trialIndex: t,
              seed: 1104 + t * 1009,
            });
          }
        }
      }
    }

    work.sort((a, b) => `${a.provider}::${a.modelId}`.localeCompare(`${b.provider}::${b.modelId}`));

    const waveKeys = Array.from(new Set(work.map((w) => `${w.provider}::${w.modelId}`)));
    const waveIndexByKey = new Map(waveKeys.map((k, idx) => [k, idx]));
    const totalWaves = Math.max(1, waveKeys.length);
    const steps: PlannedWaveStep[] = [];

    for (const item of work) {
      const waveKey = `${item.provider}::${item.modelId}`;
      const waveIndex = waveIndexByKey.get(waveKey) ?? 0;
      const domain: 'ollama' | 'comfy' =
        item.provider === 'comfyui-magic-prompt' ? 'comfy' : 'ollama';
      const runtimeTag =
        item.provider === 'comfyui-magic-prompt' ? 'comfy:magic-prompt' : `ollama:${item.modelId}`;

      steps.push({
        stepKey: buildStepKey(waveIndex, `harvest:${item.trialId}`),
        stepKind: 'trial',
        waveIndex,
        waveLabel: `Wave ${waveIndex + 1}/${totalWaves} (${domain === 'comfy' ? 'ComfyUI' : 'Ollama'}): ${item.modelId}`,
        affectedTrialIds: [item.trialId],
        seed: item.seed,
        runtimeTag,
        domain,
        async run(ctx, currentRun) {
          const caseFixtures = item.fixtureIds
            .map((id) => fixtureById.get(id))
            .filter((f): f is HarvestEvalFixtureEntry => Boolean(f));

          const makeSkipped = (reason: string): EvalTrialRecord => ({
            id: item.trialId,
            runId: currentRun.runId,
            suiteId: item.suiteId,
            caseId: item.caseId,
            strategyId: item.strategy.id,
            modelId: item.modelId,
            trialIndex: item.trialIndex,
            seed: item.seed,
            stimulus: item.strategy.stimulus,
            status: 'skipped',
            schemaValid: false,
            coherencyConflictCount: 0,
            compactChars: 0,
            estimatedTokens: 0,
            durationMs: 0,
            cacheHit: false,
            compositeScore: 0,
            compiledPrompt: '',
            error: reason,
            completedAt: new Date().toISOString(),
          });

          if (caseFixtures.length === 0) {
            const skipped = makeSkipped('No matching fixture manifests found for case.');
            return {
              trials: upsertTrials(currentRun.trials, [skipped]),
              dirtyTrialIds: new Set([skipped.id]),
            };
          }

          const loadedFixtures: {
            readonly fx: HarvestEvalFixtureEntry;
            readonly bytes: Uint8Array;
            readonly mimeType: string;
            readonly width: number;
            readonly height: number;
            readonly palette: readonly string[];
            readonly dHashHex64: string;
          }[] = [];

          for (const fx of caseFixtures) {
            const asset = bundle.fixturesById[fx.fixtureId];
            if (!asset) continue;
            const visionBytes = await port.loadFixtureBytes(asset, 'vision_webp1024');
            const fallbackBytes =
              visionBytes ?? (await port.loadFixtureBytes(asset, 'measure_png8'));
            if (!fallbackBytes) continue;
            const mimeType = visionBytes ? 'image/webp' : 'image/png';
            loadedFixtures.push({
              fx,
              bytes: fallbackBytes,
              mimeType,
              width: asset.normalizedWidth ?? asset.stage0Report?.normalizedWidth ?? 1024,
              height: asset.normalizedHeight ?? asset.stage0Report?.normalizedHeight ?? 1024,
              palette: asset.stage0Report?.globalPalette ?? fx.expectedPalette,
              dHashHex64: asset.stage0Report?.dHashHex64 ?? '',
            });
          }

          if (loadedFixtures.length === 0) {
            const skipped = makeSkipped(
              'Fixture image(s) missing from staging store and local disk.',
            );
            return {
              trials: upsertTrials(currentRun.trials, [skipped]),
              dirtyTrialIds: new Set([skipped.id]),
            };
          }

          const promptTemplate =
            bundle.promptOverrides?.[`${item.caseId}::${item.strategy.id}`] ??
            item.strategy.promptTemplate;
          const startedAt = Date.now();

          if (item.topology === 'single-quality') {
            if (!port.extractVisionSingle) {
              throw new Error('Execution port does not support single-image vision extraction.');
            }
            const first = loadedFixtures[0]!;
            const singleProvider: 'ollama-chat' | 'comfyui-magic-prompt' =
              item.provider === 'comfyui-magic-prompt' ? 'comfyui-magic-prompt' : 'ollama-chat';
            const observation = await port.extractVisionSingle(
              {
                provider: singleProvider,
                modelId: item.modelId,
                imageBytes: first.bytes,
                mimeType: first.mimeType,
                contentHash: first.fx.contentHash,
                width: first.width,
                height: first.height,
                promptTemplate,
                promptVersion: HARVEST_PROMPT_VERSION,
                measuredPalette: first.palette,
                seed: item.seed,
                allowFallback: false,
              },
              ctx,
            );
            const scored = scoreSingleImageHarvestTrial(observation, first.fx, {
              stage0Palette: first.palette,
            });
            const compiledPrompt = observation.captionPayload
              ? JSON.stringify(observation.captionPayload)
              : observation.rawText;
            const passed =
              scored.gatesPassed &&
              scored.compositeScore >= criteria.minCompositeScore &&
              (!criteria.requireSchemaValid || scored.schemaValid);
            const trial: EvalTrialRecord = {
              id: item.trialId,
              runId: currentRun.runId,
              suiteId: item.suiteId,
              caseId: item.caseId,
              strategyId: item.strategy.id,
              modelId: item.modelId,
              trialIndex: item.trialIndex,
              seed: item.seed,
              stimulus: item.strategy.stimulus,
              status: passed ? 'passed' : 'failed',
              schemaValid: scored.schemaValid,
              coherencyConflictCount: 0,
              compactChars: compiledPrompt.length,
              estimatedTokens: Math.ceil(compiledPrompt.length / 3.4),
              durationMs: (observation.loadDurationMs ?? 0) + observation.inferenceDurationMs,
              llmDurationMs: observation.inferenceDurationMs,
              llmProvider: observation.provider,
              llmSummary: `${scored.predictedBoxes.length} box(es) · ${scored.bboxMatch.matched.length}/${first.fx.groundTruthBoxes.length} GT matched`,
              cacheHit: false,
              compositeScore: scored.compositeScore,
              scoreBreakdown: scored.checks,
              compiledPrompt,
              harvestAudit: {
                fixtureId: first.fx.fixtureId,
                batchSize: 1,
                outputKind: observation.outputKind,
                schemaValid: scored.schemaValid,
                bboxPrecision: Number(scored.bboxMatch.precision.toFixed(4)),
                bboxRecall: Number(scored.bboxMatch.recall.toFixed(4)),
                bboxF1: Number(scored.bboxMatch.f1.toFixed(4)),
                meanMatchedIoU: Number(scored.bboxMatch.meanMatchedIoU.toFixed(4)),
                hallucinatedElementCount: scored.bboxMatch.hallucinatedCount,
                spanningSurfaceBoxCount: scored.bboxMatch.spanningSurfaceCount,
                globalPaletteDeltaE: scored.globalPaletteDeltaE,
                ocrCharAccuracy: scored.ocrCharAccuracy,
                sidecarTagF1: scored.sidecarTagF1,
                cooccurrenceF1: null,
                d1AgreementRate: null,
                stage0Recall: null,
                bisectCount: 0,
                activeWeightSum: scored.activeWeightSum,
                bboxExhaustive: scored.bboxExhaustive,
                boxMatches: scored.boxMatches,
                stage0PaletteDeltaE: scored.stage0PaletteDeltaE,
                seedSent: observation.inferenceParams.seed ?? null,
                promptVersion: HARVEST_PROMPT_VERSION,
                vlmPalette: [],
                vlmPaletteDeltaE: null,
                elementPalettes: scored.elementPalettes,
                fidelityUnits: scored.fidelityResults,
                fidelityScore: scored.fidelityScore,
                identityUnits: scored.identityResults,
                identityScore: scored.identityScore,
                mustMentionStatus: first.fx.mustMentionStatus ?? 'draft',
                predictedElementIndices: scored.predictedElementIndices,
                loadDurationMs: observation.loadDurationMs,
                inferenceDurationMs: observation.inferenceDurationMs,
                predictedBoxes: scored.predictedBoxes,
                groundTruthBoxes: first.fx.groundTruthBoxes,
                stage0Palette: first.palette,
                predictedPalette: scored.predictedPalette,
                groundTruthPalette: first.fx.expectedPalette,
                predictedSidecar: {
                  characters: observation.sidecar.characters,
                  costumes: observation.sidecar.costumes,
                  locations: observation.sidecar.locations,
                  timeOfDay: observation.sidecar.timeOfDay,
                  season: observation.sidecar.season,
                  composition: observation.sidecar.composition,
                },
                groundTruthSidecar: first.fx.groundTruthSidecar,
              },
              ...(observation.validationErrors.length > 0
                ? { error: observation.validationErrors.join('; ') }
                : {}),
              completedAt: new Date().toISOString(),
            };
            return {
              trials: upsertTrials(currentRun.trials, [trial]),
              dirtyTrialIds: new Set([trial.id]),
            };
          }

          if (item.strategy.stimulus === 'ollama-systemone') {
            if (!port.confirmVisionCandidates) {
              throw new Error('Execution port does not support System 1 candidate confirmation.');
            }
            const targetClusters = new Map<
              string,
              {
                kind: HarvestEvalFixtureEntry['entityClusters'][number]['kind'];
                label: string;
                query: string;
                presentIn: Set<string>;
              }
            >();
            for (const s of loadedFixtures) {
              for (const tag of s.fx.entityClusters) {
                const entry = targetClusters.get(tag.clusterId) ?? {
                  kind: tag.kind,
                  label: tag.label,
                  query: tag.visualDescriptor?.trim() || tag.label,
                  presentIn: new Set<string>(),
                };
                entry.presentIn.add(s.fx.fixtureId);
                targetClusters.set(tag.clusterId, entry);
              }
            }
            if (targetClusters.size === 0) {
              const skipped = makeSkipped('No entity clusters available for confirmation suite.');
              return {
                trials: upsertTrials(currentRun.trials, [skipped]),
                dirtyTrialIds: new Set([skipped.id]),
              };
            }
            const confirmItems: {
              pairId: string;
              imageId: string;
              queryLabel: string;
              kind: HarvestEvalFixtureEntry['entityClusters'][number]['kind'];
              imageBytes: Uint8Array;
              mimeType: string;
            }[] = [];
            const confirmMeta: Record<
              string,
              { clusterId: string; clusterLabel: string; query: string }
            > = {};
            const expectedPresenceByPairId: Record<string, boolean> = {};
            for (const [clusterId, cluster] of targetClusters) {
              for (const s of loadedFixtures) {
                const pairId = `${s.fx.fixtureId}::${clusterId}`;
                confirmItems.push({
                  pairId,
                  imageId: s.fx.fixtureId,
                  queryLabel: cluster.query,
                  kind: cluster.kind,
                  imageBytes: s.bytes,
                  mimeType: s.mimeType,
                });
                confirmMeta[pairId] = {
                  clusterId,
                  clusterLabel: cluster.label,
                  query: cluster.query,
                };
                expectedPresenceByPairId[pairId] = cluster.presentIn.has(s.fx.fixtureId);
              }
            }
            const result = await port.confirmVisionCandidates(
              {
                provider: 'ollama-systemone',
                modelId: item.modelId,
                items: confirmItems,
                allowFallback: false,
              },
              ctx,
            );
            const scored = scoreConfirmationHarvestTrial(result, expectedPresenceByPairId);
            const stage0Recall = computeStage0NearestNeighborHitRate(
              loadedFixtures.map((s) => ({
                fixtureId: s.fx.fixtureId,
                palette: s.palette,
                dHashHex64: s.dHashHex64,
                clusterIds: s.fx.entityClusters.map((c) => c.clusterId),
              })),
            );
            const confirmProbes = result.outcomes.map((o) => {
              const meta = confirmMeta[o.pairId];
              return {
                pairId: o.pairId,
                imageId: o.imageId,
                clusterId: meta?.clusterId ?? '',
                kind: o.kind,
                clusterLabel: meta?.clusterLabel ?? o.queryLabel,
                query: meta?.query ?? o.queryLabel,
                expected: expectedPresenceByPairId[o.pairId] ?? false,
                confirmed: o.confirmed,
                confidence: o.confidence,
                ...(o.error ? { error: o.error } : {}),
              };
            });
            const passed =
              scored.gatesPassed && scored.compositeScore >= criteria.minCompositeScore;
            const trial: EvalTrialRecord = {
              id: item.trialId,
              runId: currentRun.runId,
              suiteId: item.suiteId,
              caseId: item.caseId,
              strategyId: item.strategy.id,
              modelId: item.modelId,
              trialIndex: item.trialIndex,
              seed: item.seed,
              stimulus: item.strategy.stimulus,
              status: passed ? 'passed' : 'failed',
              schemaValid: scored.gatesPassed,
              coherencyConflictCount: 0,
              compactChars: 0,
              estimatedTokens: 0,
              durationMs: result.inferenceDurationMs,
              llmDurationMs: result.inferenceDurationMs,
              llmProvider: 'ollama-systemone',
              llmSummary: `d1-omni presence probe · balanced accuracy ${
                scored.balancedAccuracy === null
                  ? 'n/a'
                  : `${Math.round(scored.balancedAccuracy * 100)}%`
              } over ${confirmProbes.length} probe(s)`,
              cacheHit: false,
              compositeScore: scored.compositeScore,
              scoreBreakdown: scored.checks,
              compiledPrompt: '',
              harvestAudit: {
                fixtureId: loadedFixtures.map((f) => f.fx.fixtureId).join(','),
                batchSize: loadedFixtures.length,
                outputKind: 'confirmation',
                schemaValid: scored.gatesPassed,
                bboxPrecision: null,
                bboxRecall: null,
                bboxF1: null,
                meanMatchedIoU: null,
                hallucinatedElementCount: 0,
                spanningSurfaceBoxCount: 0,
                globalPaletteDeltaE: null,
                ocrCharAccuracy: null,
                sidecarTagF1: null,
                cooccurrenceF1: null,
                d1AgreementRate: scored.agreementRate,
                d1Precision: scored.precision,
                d1Recall: scored.recall,
                d1Specificity: scored.specificity,
                d1BalancedAccuracy: scored.balancedAccuracy,
                confirmProbes,
                seedSent: null,
                stage0Recall,
                bisectCount: 0,
                activeWeightSum: scored.activeWeightSum,
                loadDurationMs: result.loadDurationMs,
                inferenceDurationMs: result.inferenceDurationMs,
                predictedBoxes: [],
                groundTruthBoxes: [],
                stage0Palette: [],
                predictedPalette: [],
                groundTruthPalette: [],
                predictedSidecar: null,
                groundTruthSidecar: null,
              },
              completedAt: new Date().toISOString(),
            };
            return {
              trials: upsertTrials(currentRun.trials, [trial]),
              dirtyTrialIds: new Set([trial.id]),
            };
          }

          if (!port.compareVisionBatch) {
            throw new Error('Execution port does not support batch vision comparison.');
          }
          const subset = loadedFixtures.slice(0, item.batchSize ?? loadedFixtures.length);
          const result = await port.compareVisionBatch(
            {
              provider: 'ollama-chat',
              modelId: item.modelId,
              images: subset.map((s, idx) => ({
                imageId: s.fx.fixtureId,
                label: `[IMG_${idx + 1}]`,
                imageBytes: s.bytes,
                mimeType: s.mimeType,
              })),
              promptTemplate,
              promptVersion: HARVEST_PROMPT_VERSION,
              seed: item.seed,
              allowFallback: false,
            },
            ctx,
          );
          const scored = scoreBatchCooccurrenceHarvestTrial(
            result,
            subset.map((s) => s.fx),
          );
          const stage0Recall = computeStage0NearestNeighborHitRate(
            subset.map((s) => ({
              fixtureId: s.fx.fixtureId,
              palette: s.palette,
              dHashHex64: s.dHashHex64,
              clusterIds: s.fx.entityClusters.map((c) => c.clusterId),
            })),
          );
          const compiledPrompt = JSON.stringify(result.entityLinks);
          const passed = scored.gatesPassed && scored.compositeScore >= criteria.minCompositeScore;
          const trial: EvalTrialRecord = {
            id: item.trialId,
            runId: currentRun.runId,
            suiteId: item.suiteId,
            caseId: item.caseId,
            strategyId: item.strategy.id,
            modelId: item.modelId,
            trialIndex: item.trialIndex,
            seed: item.seed,
            stimulus: item.strategy.stimulus,
            status: passed ? 'passed' : 'failed',
            schemaValid: scored.gatesPassed,
            coherencyConflictCount: 0,
            compactChars: compiledPrompt.length,
            estimatedTokens: Math.ceil(compiledPrompt.length / 4),
            durationMs: Date.now() - startedAt,
            llmDurationMs: result.inferenceDurationMs,
            llmProvider: 'ollama-chat',
            cacheHit: false,
            compositeScore: scored.compositeScore,
            scoreBreakdown: scored.checks,
            compiledPrompt,
            harvestAudit: {
              fixtureId: subset.map((f) => f.fx.fixtureId).join(','),
              batchSize: subset.length,
              outputKind: 'batch-compare',
              schemaValid: scored.gatesPassed,
              bboxPrecision: null,
              bboxRecall: null,
              bboxF1: null,
              meanMatchedIoU: null,
              hallucinatedElementCount: 0,
              spanningSurfaceBoxCount: 0,
              globalPaletteDeltaE: null,
              ocrCharAccuracy: null,
              sidecarTagF1: null,
              cooccurrenceF1: scored.cooccurrenceF1,
              d1AgreementRate: null,
              stage0Recall,
              bisectCount: scored.bisectCount,
              promptVersion: HARVEST_PROMPT_VERSION,
              kindAccuracy: scored.kindAccuracy,
              kindMismatches: scored.kindMismatches,
              activeWeightSum: scored.activeWeightSum,
              seedSent: item.seed,
              batchPrediction: {
                links: result.entityLinks.map((l) => ({
                  label: l.label,
                  kind: l.kind,
                  imageIds: l.imageIds,
                })),
                truePositives: scored.truePositives,
                falsePositives: scored.falsePositives,
                falseNegatives: scored.falseNegatives,
                uncomparedPairs: result.uncomparedPairs,
                groundTruthClusters: scored.groundTruthClusters,
                rawText: result.rawText.slice(0, 4000),
              },
              loadDurationMs: result.loadDurationMs,
              inferenceDurationMs: result.inferenceDurationMs,
              predictedBoxes: [],
              groundTruthBoxes: [],
              stage0Palette: [],
              predictedPalette: [],
              groundTruthPalette: [],
              predictedSidecar: null,
              groundTruthSidecar: null,
            },
            completedAt: new Date().toISOString(),
          };
          return {
            trials: upsertTrials(currentRun.trials, [trial]),
            dirtyTrialIds: new Set([trial.id]),
          };
        },
      });
    }

    return { totalWaves, steps };
  }

  // Suite 12: Reference Fidelity (5-wave shootout: raw-bbox -> ComfyUI derive -> Qwen expand -> ComfyUI render -> d1-omni probe)
  if (bundle.trackKind === 'reference-fidelity') {
    const manifestCases = bundle.referenceCases ?? [];
    const caseById = new Map<string, ReferenceFidelityManifestCase>(
      manifestCases.map((c) => [c.id, c]),
    );
    const derivedCacheMap = new Map<
      string,
      { readonly cacheKey: string; readonly artifactUrl?: string }
    >();

    const getSeed = (trialIndex: number): number =>
      CANONICAL_SEED_BANK[trialIndex % CANONICAL_SEED_BANK.length] ?? 1001 + trialIndex * 997;

    interface RefWorkItem {
      readonly trialId: string;
      readonly suiteId: string;
      readonly caseId: string;
      readonly manifestCase: ReferenceFidelityManifestCase;
      readonly armId: ReferenceFidelityArmId;
      readonly trialIndex: number;
      readonly seed: number;
    }

    const work: RefWorkItem[] = [];
    for (const suite of bundle.suites) {
      if (suite.trackKind !== 'reference-fidelity' && suite.id !== REFERENCE_FIDELITY_SUITE_ID) {
        continue;
      }
      for (const c of suite.cases) {
        const mc = caseById.get(c.id);
        if (!mc) continue;
        const arms = c.strategies
          .map((s) => getReferenceFidelityArmSpec(s.id as ReferenceFidelityArmId))
          .filter((a): a is NonNullable<typeof a> => Boolean(a));
        const activeArms = arms.length > 0 ? arms : REFERENCE_FIDELITY_ARMS;
        for (let t = 0; t < Math.max(1, bundle.config.trialsN); t += 1) {
          const seed = getSeed(t);
          for (const arm of activeArms) {
            const trialId = `${bundle.runId}_${mc.id}_${arm.id}_t${t}`;
            if (targetSet && !targetSet.has(trialId)) continue;
            if (job.kind === 'eval-retry-trials' && !targetSet) {
              const existing = initialRun.trials.find((tr) => tr.id === trialId);
              if (existing && !isExecutionErrorTrialStatus(existing.status)) continue;
            }
            work.push({
              trialId,
              suiteId: suite.id,
              caseId: mc.id,
              manifestCase: mc,
              armId: arm.id,
              trialIndex: t,
              seed,
            });
          }
        }
      }
    }

    const steps: PlannedWaveStep[] = [];
    const uniqueCases = Array.from(new Map(work.map((w) => [w.caseId, w.manifestCase])).values());

    // Wave 1/5 (CPU): derive raw-bbox source crop (+ optional wearer crop) once per case
    for (const mc of uniqueCases) {
      steps.push({
        stepKey: buildStepKey(0, `ref-raw-bbox:${mc.id}`),
        stepKind: 'shared-derivation',
        waveIndex: 0,
        waveLabel: 'Wave 1/5 (CPU): Cropping source plates',
        affectedTrialIds: [],
        seed: 0,
        runtimeTag: 'cpu:raw-bbox',
        domain: 'cpu',
        async run(ctx) {
          if (!port.deriveReferencePlate) return { trials: initialRun.trials };
          const derived = await port.deriveReferencePlate(
            {
              fixtureId: mc.fixtureId,
              bbox: mc.bbox,
              mode: 'raw-bbox',
              entityKind: mc.entityKind,
              entityLabel: mc.entityLabel,
            },
            ctx,
          );
          const entry = { cacheKey: derived.cacheKey, artifactUrl: derived.artifactUrl };
          derivedCacheMap.set(`raw-bbox:${mc.id}`, entry);
          const patch: Record<string, unknown> = { [`raw-bbox:${mc.id}`]: entry };
          if (mc.wearerBBox) {
            const wearerDerived = await port.deriveReferencePlate(
              {
                fixtureId: mc.fixtureId,
                bbox: mc.wearerBBox,
                mode: 'raw-bbox',
                entityKind: 'character',
                entityLabel: `${mc.entityLabel} wearer`,
              },
              ctx,
            );
            const wearerEntry = {
              cacheKey: wearerDerived.cacheKey,
              artifactUrl: wearerDerived.artifactUrl,
            };
            derivedCacheMap.set(`wearer:${mc.id}`, wearerEntry);
            patch[`wearer:${mc.id}`] = wearerEntry;
          }
          return {
            trials: initialRun.trials,
            waveIntermediatesPatch: patch,
          };
        },
      });
    }

    // Wave 2/5 (ComfyUI): derive BiRefNet cutout / rerender-edit plates once per (case, mode)
    const neededComfyModes = new Set<ReferenceDerivationMode>();
    for (const item of work) {
      const arm = getReferenceFidelityArmSpec(item.armId);
      if (arm?.referenceMode === 'cutout' || arm?.referenceMode === 'rerender-edit') {
        neededComfyModes.add(arm.referenceMode);
      }
    }
    for (const mode of neededComfyModes) {
      for (const mc of uniqueCases) {
        steps.push({
          stepKey: buildStepKey(1, `ref-${mode}:${mc.id}`),
          stepKind: 'shared-derivation',
          waveIndex: 1,
          waveLabel: `Wave 2/5 (ComfyUI): Deriving ${mode} plates`,
          affectedTrialIds: [],
          seed: 0,
          runtimeTag: `comfy:${mode}`,
          domain: 'comfy',
          async run(ctx, currentRun) {
            if (!port.deriveReferencePlate) return { trials: currentRun.trials };
            const derived = await port.deriveReferencePlate(
              {
                fixtureId: mc.fixtureId,
                bbox: mc.bbox,
                mode,
                entityKind: mc.entityKind,
                entityLabel: mc.entityLabel,
              },
              ctx,
            );
            const entry = { cacheKey: derived.cacheKey, artifactUrl: derived.artifactUrl };
            derivedCacheMap.set(`${mode}:${mc.id}`, entry);
            return {
              trials: currentRun.trials,
              waveIntermediatesPatch: { [`${mode}:${mc.id}`]: entry },
            };
          },
        });
      }
    }

    // Wave 3/5 (Ollama): expand input prompt with "image 1" reference once per (caseId, armId) for -qwen arms
    const promptByCaseArm = new Map<string, string>();
    const seenPromptKeys = new Set<string>();
    for (const item of work) {
      const arm = getReferenceFidelityArmSpec(item.armId);
      if (arm?.promptMode !== 'qwen-json') continue;
      const caseArmKey = `${item.caseId}:${item.armId}`;
      if (seenPromptKeys.has(caseArmKey)) continue;
      seenPromptKeys.add(caseArmKey);
      steps.push({
        stepKey: buildStepKey(2, `ref-qwen:${caseArmKey}`),
        stepKind: 'shared-derivation',
        waveIndex: 2,
        waveLabel: 'Wave 3/5 (Ollama): Expanding reference-bound JSON prompts',
        affectedTrialIds: [],
        seed: 0,
        runtimeTag: 'ollama:qwen4:latest',
        domain: 'ollama',
        async run(ctx, currentRun) {
          const shortPrompt = `Bind image 1 (${item.manifestCase.entityLabel}, ${item.manifestCase.entityKind}) into this target scene JSON prompt while preserving all target setting, lighting, and framing: ${item.manifestCase.targetPrompt}`;
          const expanded = await port.expandPromptToDraft(shortPrompt, undefined, ctx);
          promptByCaseArm.set(caseArmKey, expanded.compactJson);
          return {
            trials: currentRun.trials,
            waveIntermediatesPatch: { [`prompt:${caseArmKey}`]: expanded.compactJson },
          };
        },
      });
    }

    // Wave 4/5 (ComfyUI): render target images (generate for control, remix for qwen-json, edit for edit-instruction)
    for (const item of work) {
      const arm = getReferenceFidelityArmSpec(item.armId);
      if (!arm) continue;
      steps.push({
        stepKey: buildStepKey(3, `ref-render:${item.trialId}`),
        stepKind: 'trial',
        waveIndex: 3,
        waveLabel: 'Wave 4/5 (ComfyUI): Rendering ReferenceMultiLatent matrix',
        affectedTrialIds: [item.trialId],
        seed: item.seed,
        runtimeTag: 'comfy:ideogram',
        domain: 'comfy',
        async run(ctx, currentRun, currentJob) {
          const rawInter =
            derivedCacheMap.get(`raw-bbox:${item.caseId}`) ??
            (currentJob.waveIntermediates?.[`raw-bbox:${item.caseId}`] as
              | { cacheKey: string; artifactUrl?: string }
              | undefined);
          const refInter = arm.referenceMode
            ? (derivedCacheMap.get(`${arm.referenceMode}:${item.caseId}`) ??
              (currentJob.waveIntermediates?.[`${arm.referenceMode}:${item.caseId}`] as
                | { cacheKey: string; artifactUrl?: string }
                | undefined))
            : undefined;
          const caseArmKey = `${item.caseId}:${item.armId}`;
          const prompt =
            arm.promptMode === 'control'
              ? item.manifestCase.targetPrompt
              : arm.promptMode === 'edit-instruction'
                ? buildReferenceConditionedInstructionPrompt(
                    item.manifestCase,
                    arm.referenceMode ?? 'raw-bbox',
                  )
                : (promptByCaseArm.get(caseArmKey) ??
                  (currentJob.waveIntermediates?.[`prompt:${caseArmKey}`] as string | undefined) ??
                  item.manifestCase.targetPrompt);

          const referencePngBytes: Uint8Array[] = [];
          if (arm.usesReferenceMultiLatent) {
            if (!refInter?.cacheKey || !port.readDerivedPlateBytes) {
              throw new Error(
                `Expected derived plate bytes for arm "${arm.id}" on case "${item.caseId}".`,
              );
            }
            const plateBytes = await port.readDerivedPlateBytes(refInter.cacheKey, 'rgb.png');
            if (!plateBytes) {
              throw new Error(
                `Derived plate missing in cache (${refInter.cacheKey}) for arm "${arm.id}".`,
              );
            }
            referencePngBytes.push(plateBytes);
          }

          const operation: 'generate' | 'edit' | 'remix' =
            arm.promptMode === 'control'
              ? 'generate'
              : arm.promptMode === 'edit-instruction'
                ? 'edit'
                : 'remix';

          const renderRes = await port.submitAndWaitImageRender(
            prompt,
            {
              width: 1024,
              height: 1024,
              steps: 12,
              seed: item.seed,
              operation,
              ...(referencePngBytes.length > 0 ? { referencePngBytes } : {}),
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
          const trial: EvalTrialRecord = {
            id: item.trialId,
            runId: currentRun.runId,
            suiteId: item.suiteId,
            caseId: item.caseId,
            strategyId: arm.id,
            trialIndex: item.trialIndex,
            seed: item.seed,
            stimulus: arm.promptMode === 'qwen-json' ? 'ollama-qwen4' : 'static-json',
            status: 'passed',
            schemaValid: true,
            coherencyConflictCount: 0,
            compactChars: prompt.length,
            estimatedTokens: Math.ceil(prompt.length / 3.4),
            durationMs: 1,
            cacheHit: false,
            compositeScore: 0,
            compiledPrompt: prompt,
            upstreamJobId: renderRes.promptId,
            ...(artifact.url ? { imageUrl: artifact.url } : {}),
            ...(artifact.diskImagePath ? { diskImagePath: artifact.diskImagePath } : {}),
            referenceFidelityAudit: {
              caseId: item.caseId,
              fixtureId: item.manifestCase.fixtureId,
              armId: arm.id,
              entityKind: item.manifestCase.entityKind,
              entityLabel: item.manifestCase.entityLabel,
              sourceSettingSummary: item.manifestCase.sourceSettingSummary,
              targetSettingSummary: item.manifestCase.targetSettingSummary,
              promptMode: arm.promptMode,
              ...(arm.referenceMode ? { mode: arm.referenceMode } : {}),
              workflowKind: arm.usesReferenceMultiLatent ? 'ReferenceMultiLatent' : 'T2I',
              referenceImageCount: referencePngBytes.length,
              promptSchemaKind:
                arm.promptMode === 'edit-instruction' ? 'instruction-caption' : 't2i-caption',
              sourceCacheKey: rawInter?.cacheKey ?? '',
              ...(rawInter?.artifactUrl ? { sourceCropUrl: rawInter.artifactUrl } : {}),
              ...(refInter?.cacheKey ? { derivedCacheKey: refInter.cacheKey } : {}),
              ...(refInter?.artifactUrl ? { derivedRefUrl: refInter.artifactUrl } : {}),
              renderFileName: fileName,
              targetBBox: item.manifestCase.targetBBox,
              identityNoul: null,
              garmentFidelityNoul: null,
              wearerFaceBleedNoul: null,
              backgroundBleedNoul: null,
              framingBleedNoul: null,
              layoutLeakageNoul: null,
              oklabChromaDrift: null,
              oklabFullDeltaE: null,
              identityLiftVsNoRef: null,
            },
            completedAt: new Date().toISOString(),
          };
          return {
            trials: upsertTrials(currentRun.trials, [trial]),
            dirtyTrialIds: new Set([trial.id]),
            adoptedComfyPromptId: renderRes.promptId,
          };
        },
      });
    }

    // Wave 5/5 (Ollama): System 1 fidelity probe + OKLab chroma drift + lift vs no-ref
    if (port.probeReferenceFidelity) {
      for (const item of work) {
        steps.push({
          stepKey: buildStepKey(4, `ref-probe:${item.trialId}`),
          stepKind: 'post-run-enrichment',
          waveIndex: 4,
          waveLabel: 'Wave 5/5 (Ollama): System 1 reference fidelity probe',
          affectedTrialIds: [],
          seed: item.seed,
          runtimeTag: 'ollama:d1-omni:2b',
          domain: 'ollama',
          async run(ctx, currentRun, currentJob) {
            const existing = currentRun.trials.find((t) => t.id === item.trialId);
            const audit = existing?.referenceFidelityAudit;
            if (
              !existing ||
              !audit?.sourceCacheKey ||
              !audit.renderFileName ||
              !port.probeReferenceFidelity
            ) {
              return { trials: currentRun.trials };
            }
            const wearerInter =
              derivedCacheMap.get(`wearer:${item.caseId}`) ??
              (currentJob.waveIntermediates?.[`wearer:${item.caseId}`] as
                | { cacheKey: string; artifactUrl?: string }
                | undefined);
            const probe = await port.probeReferenceFidelity(
              {
                evalRunId: currentRun.runId,
                sourceCacheKey: audit.sourceCacheKey,
                ...(wearerInter?.cacheKey ? { wearerCacheKey: wearerInter.cacheKey } : {}),
                runId: currentRun.runId,
                renderFileName: audit.renderFileName,
                targetBBox: audit.targetBBox,
                entityKind: audit.entityKind,
                entityLabel: audit.entityLabel,
                sourceSettingSummary: item.manifestCase.sourceSettingSummary,
                targetSettingSummary: item.manifestCase.targetSettingSummary,
              },
              ctx,
            );
            const scored = scoreReferenceFidelityTrial({
              entityKind: audit.entityKind,
              hasWearerBBox: Boolean(item.manifestCase.wearerBBox),
              probe,
            });
            const updated: EvalTrialRecord = {
              ...existing,
              status: scored.passed ? 'passed' : 'failed',
              compositeScore: scored.compositeScore,
              scoreBreakdown: scored.scoreBreakdown,
              referenceFidelityAudit: {
                ...audit,
                ...scored.auditPatch,
                identityNoul: probe.identityNoul ?? null,
                garmentFidelityNoul: probe.garmentFidelityNoul ?? null,
                wearerFaceBleedNoul: probe.wearerFaceBleedNoul ?? null,
                backgroundBleedNoul: probe.backgroundBleedNoul ?? null,
                framingBleedNoul: probe.framingBleedNoul ?? null,
                layoutLeakageNoul: probe.layoutLeakageNoul ?? null,
              },
            };
            const withLift = attachLiftAcrossTrials([
              ...upsertTrials(currentRun.trials, [updated]),
            ]);
            return {
              trials: withLift,
              dirtyTrialIds: new Set([updated.id]),
            };
          },
        });
      }
    }

    return { totalWaves: port.probeReferenceFidelity ? 5 : 4, steps };
  }

  // Suite 13: Combined Multi-Reference Fidelity (5-wave shootout: raw-bbox -> cutout -> dedup Qwen expand -> 2-ref remix render -> unified 3-image d1-omni probe)
  if (bundle.trackKind === 'reference-multi-fidelity') {
    const manifestCases = bundle.multiRefCases ?? [];
    const caseById = new Map<string, MultiRefManifestCase>(manifestCases.map((c) => [c.id, c]));
    const derivedCacheMap = new Map<
      string,
      { readonly cacheKey: string; readonly artifactUrl?: string }
    >();
    const promptByCaseArm = new Map<string, string>();

    const getSeed = (trialIndex: number): number =>
      CANONICAL_SEED_BANK[trialIndex % CANONICAL_SEED_BANK.length] ?? 1001 + trialIndex * 997;

    interface MultiRefWorkItem {
      readonly trialId: string;
      readonly suiteId: string;
      readonly caseId: string;
      readonly manifestCase: MultiRefManifestCase;
      readonly armId: MultiRefArmId;
      readonly trialIndex: number;
      readonly seed: number;
    }

    const work: MultiRefWorkItem[] = [];
    for (const suite of bundle.suites) {
      if (suite.trackKind !== 'reference-multi-fidelity' && suite.id !== MULTI_REF_SUITE_ID) {
        continue;
      }
      for (const c of suite.cases) {
        const mc = caseById.get(c.id);
        if (!mc) continue;
        const arms = c.strategies
          .map((s) => getMultiRefArmSpec(s.id as MultiRefArmId))
          .filter((a): a is NonNullable<typeof a> => Boolean(a));
        const activeArms = arms.length > 0 ? arms : MULTI_REF_ARMS;
        for (let t = 0; t < Math.max(1, bundle.config.trialsN); t += 1) {
          const seed = getSeed(t);
          for (const arm of activeArms) {
            const trialId = `${bundle.runId}_${mc.id}_${arm.id}_t${t}`;
            if (targetSet && !targetSet.has(trialId)) continue;
            if (job.kind === 'eval-retry-trials' && !targetSet) {
              const existing = initialRun.trials.find((tr) => tr.id === trialId);
              if (existing && !isExecutionErrorTrialStatus(existing.status)) continue;
            }
            work.push({
              trialId,
              suiteId: suite.id,
              caseId: mc.id,
              manifestCase: mc,
              armId: arm.id,
              trialIndex: t,
              seed,
            });
          }
        }
      }
    }

    const steps: PlannedWaveStep[] = [];
    const uniqueCases = Array.from(new Map(work.map((w) => [w.caseId, w.manifestCase])).values());

    // Wave 1/5 (CPU): derive raw-bbox source crops for both slots (+ optional costume wearer crop)
    for (const mc of uniqueCases) {
      for (const slot of mc.slots) {
        steps.push({
          stepKey: buildStepKey(0, `mrf-raw-bbox:${mc.id}:s${slot.slotIndex}`),
          stepKind: 'shared-derivation',
          waveIndex: 0,
          waveLabel: 'Wave 1/5 (CPU): Cropping multi-ref source plates',
          affectedTrialIds: [],
          seed: 0,
          runtimeTag: 'cpu:raw-bbox',
          domain: 'cpu',
          async run(ctx) {
            if (!port.deriveReferencePlate) return { trials: initialRun.trials };
            const derived = await port.deriveReferencePlate(
              {
                fixtureId: slot.fixtureId,
                bbox: slot.bbox,
                mode: 'raw-bbox',
                entityKind: slot.role,
                entityLabel: slot.entityLabel,
                ...(slot.paddingPct !== undefined ? { paddingPct: slot.paddingPct } : {}),
              },
              ctx,
            );
            const key = `mrf:raw-bbox:${mc.id}:s${slot.slotIndex}`;
            const entry = { cacheKey: derived.cacheKey, artifactUrl: derived.artifactUrl };
            derivedCacheMap.set(key, entry);
            const patch: Record<string, unknown> = { [key]: entry };

            if (slot.wearerBBox) {
              const wearerDerived = await port.deriveReferencePlate(
                {
                  fixtureId: slot.fixtureId,
                  bbox: slot.wearerBBox,
                  mode: 'raw-bbox',
                  entityKind: 'character',
                  entityLabel: `${slot.entityLabel} wearer`,
                },
                ctx,
              );
              const wKey = `mrf:wearer:${mc.id}:s${slot.slotIndex}`;
              const wEntry = {
                cacheKey: wearerDerived.cacheKey,
                artifactUrl: wearerDerived.artifactUrl,
              };
              derivedCacheMap.set(wKey, wEntry);
              patch[wKey] = wEntry;
            }

            return { trials: initialRun.trials, waveIntermediatesPatch: patch };
          },
        });
      }
    }

    // Wave 2/5 (ComfyUI): derive BiRefNet cutout plates for both slots when cutout-qwen is active
    const needsCutout = work.some((w) => getMultiRefArmSpec(w.armId)?.referenceMode === 'cutout');
    if (needsCutout) {
      for (const mc of uniqueCases) {
        for (const slot of mc.slots) {
          steps.push({
            stepKey: buildStepKey(1, `mrf-cutout:${mc.id}:s${slot.slotIndex}`),
            stepKind: 'shared-derivation',
            waveIndex: 1,
            waveLabel: 'Wave 2/5 (ComfyUI): Deriving BiRefNet cutout plates',
            affectedTrialIds: [],
            seed: 0,
            runtimeTag: 'comfy:cutout',
            domain: 'comfy',
            async run(ctx, currentRun) {
              if (!port.deriveReferencePlate) return { trials: currentRun.trials };
              const derived = await port.deriveReferencePlate(
                {
                  fixtureId: slot.fixtureId,
                  bbox: slot.bbox,
                  mode: 'cutout',
                  entityKind: slot.role,
                  entityLabel: slot.entityLabel,
                  ...(slot.paddingPct !== undefined ? { paddingPct: slot.paddingPct } : {}),
                },
                ctx,
              );
              const key = `mrf:cutout:${mc.id}:s${slot.slotIndex}`;
              const entry = { cacheKey: derived.cacheKey, artifactUrl: derived.artifactUrl };
              derivedCacheMap.set(key, entry);
              return {
                trials: currentRun.trials,
                waveIntermediatesPatch: { [key]: entry },
              };
            },
          });
        }
      }
    }

    // Wave 3/5 (Ollama): deduplicated Qwen4 multi-ref JSON expansion once per (caseId, armId)
    const seenExpandKeys = new Set<string>();
    for (const item of work) {
      const arm = getMultiRefArmSpec(item.armId);
      if (arm?.promptMode !== 'qwen-json' || !arm.referenceMode) continue;
      const caseArmKey = `${item.caseId}:${item.armId}`;
      if (seenExpandKeys.has(caseArmKey)) continue;
      seenExpandKeys.add(caseArmKey);
      const refMode = arm.referenceMode;
      steps.push({
        stepKey: buildStepKey(2, `mrf-qwen:${caseArmKey}`),
        stepKind: 'shared-derivation',
        waveIndex: 2,
        waveLabel: 'Wave 3/5 (Ollama): Expanding multi-ref JSON prompts',
        affectedTrialIds: [],
        seed: 0,
        runtimeTag: 'ollama:qwen4:latest',
        domain: 'ollama',
        async run(ctx, currentRun) {
          if (!port.expandMultiReferencePrompt) {
            const fallback = item.manifestCase.targetPrompt;
            promptByCaseArm.set(caseArmKey, fallback);
            return {
              trials: currentRun.trials,
              waveIntermediatesPatch: { [`mrf:prompt:${caseArmKey}`]: fallback },
            };
          }
          const expanded = await port.expandMultiReferencePrompt(
            {
              inputPromptJson: item.manifestCase.targetPrompt,
              bindingMode: item.manifestCase.bindingMode,
              references: item.manifestCase.slots.map((slot) => ({
                slotIndex: slot.slotIndex,
                role: slot.role,
                entityLabel: slot.entityLabel,
                targetElementIndex: slot.targetElementIndex,
                referenceMode: refMode,
                sourceSettingSummary: slot.sourceSettingSummary,
              })),
              targetSettingSummary: item.manifestCase.targetSettingSummary,
              evalRunId: currentRun.runId,
            },
            ctx,
          );
          promptByCaseArm.set(caseArmKey, expanded.expandedPromptJson);
          return {
            trials: currentRun.trials,
            waveIntermediatesPatch: { [`mrf:prompt:${caseArmKey}`]: expanded.expandedPromptJson },
          };
        },
      });
    }

    // Wave 4/5 (ComfyUI): render target images (generate for no-ref, remix with 2 positional refs for qwen arms)
    for (const item of work) {
      const arm = getMultiRefArmSpec(item.armId);
      if (!arm) continue;
      steps.push({
        stepKey: buildStepKey(3, `mrf-render:${item.trialId}`),
        stepKind: 'trial',
        waveIndex: 3,
        waveLabel: 'Wave 4/5 (ComfyUI): Rendering multi-ref matrix',
        affectedTrialIds: [item.trialId],
        seed: item.seed,
        runtimeTag: 'comfy:ideogram',
        domain: 'comfy',
        async run(ctx, currentRun, currentJob) {
          const caseArmKey = `${item.caseId}:${item.armId}`;
          const prompt =
            arm.promptMode === 'control'
              ? item.manifestCase.targetPrompt
              : (promptByCaseArm.get(caseArmKey) ??
                (currentJob.waveIntermediates?.[`mrf:prompt:${caseArmKey}`] as
                  | string
                  | undefined) ??
                item.manifestCase.targetPrompt);

          const orderedSlots = [...item.manifestCase.slots].sort(
            (a, b) => a.slotIndex - b.slotIndex,
          );
          const referencePngBytes: Uint8Array[] = [];
          const slotAudits: MultiRefSlotAudit[] = [];

          for (const slot of orderedSlots) {
            const rawKey = `mrf:raw-bbox:${item.caseId}:s${slot.slotIndex}`;
            const rawInter =
              derivedCacheMap.get(rawKey) ??
              (currentJob.waveIntermediates?.[rawKey] as
                | { cacheKey: string; artifactUrl?: string }
                | undefined);
            const wearerKey = `mrf:wearer:${item.caseId}:s${slot.slotIndex}`;
            const wearerInter =
              derivedCacheMap.get(wearerKey) ??
              (currentJob.waveIntermediates?.[wearerKey] as
                | { cacheKey: string; artifactUrl?: string }
                | undefined);
            const derivedKey = arm.referenceMode
              ? `mrf:${arm.referenceMode}:${item.caseId}:s${slot.slotIndex}`
              : undefined;
            const refInter = derivedKey
              ? (derivedCacheMap.get(derivedKey) ??
                (currentJob.waveIntermediates?.[derivedKey] as
                  | { cacheKey: string; artifactUrl?: string }
                  | undefined))
              : undefined;

            if (arm.usesReferenceMultiLatent) {
              if (!refInter?.cacheKey || !port.readDerivedPlateBytes) {
                throw new Error(
                  `Expected derived plate bytes for arm "${arm.id}" slot ${slot.slotIndex} on case "${item.caseId}".`,
                );
              }
              const plateBytes = await port.readDerivedPlateBytes(refInter.cacheKey, 'rgb.png');
              if (!plateBytes) {
                throw new Error(
                  `Derived plate missing in cache (${refInter.cacheKey}) for arm "${arm.id}" slot ${slot.slotIndex}.`,
                );
              }
              referencePngBytes.push(plateBytes);
            }

            slotAudits.push({
              slotIndex: slot.slotIndex,
              role: slot.role,
              entityLabel: slot.entityLabel,
              fixtureId: slot.fixtureId,
              ...(arm.referenceMode ? { mode: arm.referenceMode } : {}),
              sourceCacheKey: rawInter?.cacheKey ?? '',
              ...(refInter?.cacheKey ? { derivedCacheKey: refInter.cacheKey } : {}),
              ...(wearerInter?.cacheKey ? { wearerCacheKey: wearerInter.cacheKey } : {}),
              ...(rawInter?.artifactUrl ? { sourceCropUrl: rawInter.artifactUrl } : {}),
              ...(refInter?.artifactUrl ? { derivedRefUrl: refInter.artifactUrl } : {}),
              targetElementIndex: slot.targetElementIndex,
              targetBBox: slot.targetBBox,
            });
          }

          const renderRes = await port.submitAndWaitImageRender(
            prompt,
            {
              width: item.manifestCase.width ?? 1024,
              height: item.manifestCase.height ?? 1024,
              steps: 12,
              seed: item.seed,
              operation: arm.usesReferenceMultiLatent ? 'remix' : 'generate',
              ...(referencePngBytes.length > 0 ? { referencePngBytes } : {}),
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

          const trial: EvalTrialRecord = {
            id: item.trialId,
            runId: currentRun.runId,
            suiteId: item.suiteId,
            caseId: item.caseId,
            strategyId: arm.id,
            trialIndex: item.trialIndex,
            seed: item.seed,
            stimulus: arm.promptMode === 'qwen-json' ? 'ollama-qwen4' : 'static-json',
            status: 'passed',
            schemaValid: true,
            coherencyConflictCount: 0,
            compactChars: prompt.length,
            estimatedTokens: Math.ceil(prompt.length / 3.4),
            durationMs: 1,
            cacheHit: false,
            compositeScore: 0,
            compiledPrompt: prompt,
            upstreamJobId: renderRes.promptId,
            ...(artifact.url ? { imageUrl: artifact.url } : {}),
            ...(artifact.diskImagePath ? { diskImagePath: artifact.diskImagePath } : {}),
            multiRefAudit: {
              caseId: item.caseId,
              bindingMode: item.manifestCase.bindingMode,
              armId: arm.id,
              workflowKind: arm.usesReferenceMultiLatent ? 'ReferenceMultiLatent' : 'T2I',
              referenceImageCount: referencePngBytes.length,
              slots: slotAudits,
              renderFileName: fileName,
              inputPromptJson: item.manifestCase.targetPrompt,
              ...(arm.promptMode === 'qwen-json' ? { expandedPromptJson: prompt } : {}),
              bindingLiftVsNoRef: null,
            },
            completedAt: new Date().toISOString(),
          };

          return {
            trials: upsertTrials(currentRun.trials, [trial]),
            dirtyTrialIds: new Set([trial.id]),
            adoptedComfyPromptId: renderRes.promptId,
          };
        },
      });
    }

    // Wave 5/5 (Ollama): unified single-call 3-image d1-omni probe + lift vs no-ref
    if (port.probeMultiReferenceFidelity) {
      for (const item of work) {
        steps.push({
          stepKey: buildStepKey(4, `mrf-probe:${item.trialId}`),
          stepKind: 'post-run-enrichment',
          waveIndex: 4,
          waveLabel: 'Wave 5/5 (Ollama): Unified 3-image multi-ref probe',
          affectedTrialIds: [],
          seed: item.seed,
          runtimeTag: 'ollama:d1-omni:2b',
          domain: 'ollama',
          async run(ctx, currentRun) {
            const existing = currentRun.trials.find((t) => t.id === item.trialId);
            const audit = existing?.multiRefAudit;
            if (
              !existing ||
              !audit ||
              !audit.renderFileName ||
              audit.slots.length < 2 ||
              !port.probeMultiReferenceFidelity
            ) {
              return { trials: currentRun.trials };
            }
            const probe = await port.probeMultiReferenceFidelity(
              {
                evalRunId: currentRun.runId,
                runId: currentRun.runId,
                renderFileName: audit.renderFileName,
                bindingMode: audit.bindingMode,
                inputPromptJson: audit.inputPromptJson,
                outputPromptJson: audit.expandedPromptJson ?? existing.compiledPrompt,
                slots: audit.slots.map((slot) => {
                  const mcSlot = item.manifestCase.slots.find(
                    (s) => s.slotIndex === slot.slotIndex,
                  );
                  return {
                    slotIndex: slot.slotIndex,
                    role: slot.role,
                    entityLabel: slot.entityLabel,
                    sourceCacheKey: slot.sourceCacheKey,
                    ...(slot.wearerCacheKey ? { wearerCacheKey: slot.wearerCacheKey } : {}),
                    targetBBox: slot.targetBBox,
                    sourceSettingSummary: mcSlot?.sourceSettingSummary ?? '',
                  };
                }),
                targetSettingSummary: item.manifestCase.targetSettingSummary,
              },
              ctx,
            );
            const driftParts = probe.slotDrift
              .filter((d) => typeof d.oklabChromaDrift === 'number')
              .map((d) => `img${d.slotIndex} Δ${(d.oklabChromaDrift ?? 0).toFixed(3)}`);
            const scored = scoreMultiRefTrial(audit.bindingMode, probe.scores, {
              slotDriftSummary: driftParts.length > 0 ? driftParts.join(' · ') : undefined,
            });
            const updatedSlots: MultiRefSlotAudit[] = audit.slots.map((slot) => {
              const drift = probe.slotDrift.find((d) => d.slotIndex === slot.slotIndex);
              if (!drift) return slot;
              return {
                ...slot,
                oklabChromaDrift: drift.oklabChromaDrift,
                oklabFullDeltaE: drift.oklabFullDeltaE,
                sourceSwatches: drift.sourceSwatches,
                targetSwatches: drift.targetSwatches,
              };
            });
            const updated: EvalTrialRecord = {
              ...existing,
              status: scored.passed ? 'passed' : 'failed',
              compositeScore: scored.compositeScore,
              scoreBreakdown: scored.scoreBreakdown,
              multiRefAudit: {
                ...audit,
                slots: updatedSlots,
                scores: probe.scores,
                estimatedPromptTokens: probe.estimatedPromptTokens,
                imageCountSentToJudge: probe.imageCount,
                probeErrors: probe.errors,
                phaseDurationsMs: {
                  ...audit.phaseDurationsMs,
                  probeMs: probe.durationMs,
                },
              },
            };
            const withLift = attachMultiRefLiftAcrossTrials([
              ...upsertTrials(currentRun.trials, [updated]),
            ]);
            return {
              trials: withLift,
              dirtyTrialIds: new Set([updated.id]),
            };
          },
        });
      }
    }

    return { totalWaves: port.probeMultiReferenceFidelity ? 5 : 4, steps };
  }

  // Suite 14: Multi-Image Ontology Clustering (3-wave: qwen4 extract -> qwen4 compare + reduce -> d1-omni confirm + score)
  if (bundle.trackKind === 'harvest-clustering') {
    const sets = bundle.clusteringSets ?? [];
    const setById = new Map<string, HarvestClusteringManifestSet>(sets.map((s) => [s.setId, s]));
    const fixtureById = new Map<string, HarvestEvalFixtureEntry>(
      (bundle.harvestFixtures ?? []).map((f) => [f.fixtureId, f]),
    );
    const getSeed = (trialIndex: number): number =>
      CANONICAL_SEED_BANK[trialIndex % CANONICAL_SEED_BANK.length] ?? 1104 + trialIndex * 1009;

    const resolveFixtureAsset = (fixtureId: string) =>
      bundle.fixturesById[fixtureId] ?? { fixtureId, diskFixtureId: fixtureId };

    interface ClusteringSetSeedWork {
      readonly suiteId: string;
      readonly set: HarvestClusteringManifestSet;
      readonly trialIndex: number;
      readonly seed: number;
      readonly arms: readonly {
        readonly armId: HarvestClusteringArmId;
        readonly trialId: string;
      }[];
    }

    const workBySetSeed: ClusteringSetSeedWork[] = [];
    for (const suite of bundle.suites) {
      if (suite.trackKind !== 'harvest-clustering' && suite.id !== HARVEST_CLUSTERING_SUITE_ID) {
        continue;
      }
      for (const c of suite.cases) {
        const set = setById.get(c.id);
        if (!set) continue;
        const activeArms = c.strategies
          .map((s) => getHarvestClusteringArmSpec(s.id as HarvestClusteringArmId))
          .filter((a): a is NonNullable<typeof a> => Boolean(a));
        const armsList = activeArms.length > 0 ? activeArms : HARVEST_CLUSTERING_ARMS;

        for (let t = 0; t < Math.max(1, bundle.config.trialsN); t += 1) {
          const seed = getSeed(t);
          const arms: { armId: HarvestClusteringArmId; trialId: string }[] = [];
          for (const arm of armsList) {
            const trialId = `${bundle.runId}_${set.setId}_${arm.id}_t${t}`;
            if (targetSet && !targetSet.has(trialId)) continue;
            if (job.kind === 'eval-retry-trials' && !targetSet) {
              const existing = initialRun.trials.find((tr) => tr.id === trialId);
              if (existing && !isExecutionErrorTrialStatus(existing.status)) continue;
            }
            arms.push({ armId: arm.id, trialId });
          }
          if (arms.length > 0) {
            workBySetSeed.push({ suiteId: suite.id, set, trialIndex: t, seed, arms });
          }
        }
      }
    }

    const steps: PlannedWaveStep[] = [];
    const obsCache = new Map<string, HarvestObservation>();
    const cardCache = new Map<string, HarvestReferenceCard>();

    const makeSyntheticCard = async (
      fixtureId: string,
      bytes: Uint8Array | null,
    ): Promise<HarvestReferenceCard> => {
      const existing = cardCache.get(fixtureId);
      if (existing) return existing;
      const asset = bundle.fixturesById[fixtureId];
      const fxMeta = fixtureById.get(fixtureId);
      let globalPalette: readonly string[] =
        asset?.stage0Report?.globalPalette ?? fxMeta?.expectedPalette ?? [];
      let dHashHex64 = asset?.stage0Report?.dHashHex64 ?? '';
      let width = asset?.normalizedWidth ?? fxMeta?.normalizedWidth ?? 1024;
      let height = asset?.normalizedHeight ?? fxMeta?.normalizedHeight ?? 1024;

      if ((!dHashHex64 || globalPalette.length === 0) && bytes) {
        try {
          const decoded = decodePngToRgba(bytes);
          width = decoded.width;
          height = decoded.height;
          if (globalPalette.length === 0) {
            globalPalette = extractOkLabPalette(decoded.rgba, decoded.width, decoded.height, {
              maxColors: 8,
            }).palette;
          }
          if (!dHashHex64) {
            dHashHex64 = computeDHashHex64(decoded.rgba, decoded.width, decoded.height);
          }
        } catch {
          // Non-PNG or unreadable buffer; keep fallback palette/dHash
        }
      }

      const card: HarvestReferenceCard = {
        itemId: fixtureId,
        projectId: bundle.runId,
        collectionId: null,
        contentHash: fxMeta?.contentHash || fixtureId,
        x: 0,
        y: 0,
        width,
        height,
        title: fxMeta?.filename || `${fixtureId}.png`,
        stage0Report: {
          contentHash: fxMeta?.contentHash || fixtureId,
          mimeType: 'image/png',
          normalizedWidth: width,
          normalizedHeight: height,
          aspectRatioPreset: '1:1',
          globalPalette,
          temperatureBand: 'neutral',
          chromaSpread: 0,
          hueHistogram12: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          meanLuminance: 0.5,
          p5: 0,
          p50: 128,
          p95: 255,
          deepShadowLt40Pct: 0,
          highlightGt200Pct: 0,
          dHashHex64: dHashHex64 || '0000000000000000',
          aHashHex64: '0000000000000000',
          edgeGrid3x3: [0, 0, 0, 0, 0, 0, 0, 0, 0],
          negativeSpaceRatio: 0,
          laplacianSharpness: 0,
          computeDurationMs: 0,
        },
        embeddedMeta: null,
        createdAt: bundle.createdAt,
      };
      cardCache.set(fixtureId, card);
      return card;
    };

    // Wave 1/3 (Ollama qwen4:latest): shared single-image extract once per (setId, fixtureId, seed)
    for (const ss of workBySetSeed) {
      for (const fixtureId of ss.set.fixtureIds) {
        const obsKey = `hc:obs:${ss.set.setId}:${ss.seed}:${fixtureId}`;
        steps.push({
          stepKey: buildStepKey(0, obsKey),
          stepKind: 'shared-derivation',
          waveIndex: 0,
          waveLabel: 'Wave 1/3 (Ollama qwen4:latest): Extracting per-image observations',
          affectedTrialIds: [],
          seed: ss.seed,
          runtimeTag: 'ollama:qwen4:latest',
          domain: 'ollama',
          async run(ctx, currentRun) {
            if (!port.extractVisionSingle) {
              return { trials: currentRun.trials };
            }
            const asset = resolveFixtureAsset(fixtureId);
            const pngBytes = await port.loadFixtureBytes(asset, 'measure_png8');
            if (!pngBytes) {
              return {
                trials: currentRun.trials,
                waveIntermediatesPatch: { [obsKey]: null },
              };
            }
            const card = await makeSyntheticCard(fixtureId, pngBytes);
            const obs = await port.extractVisionSingle(
              {
                imageBytes: pngBytes,
                mimeType: 'image/png',
                contentHash: card.contentHash,
                width: card.stage0Report.normalizedWidth,
                height: card.stage0Report.normalizedHeight,
                provider: 'ollama-chat',
                modelId: 'qwen4:latest',
                promptVersion: HARVEST_PROMPT_VERSION,
                measuredPalette: card.stage0Report.globalPalette,
                seed: ss.seed,
              },
              ctx,
            );
            obsCache.set(obsKey, obs);
            return {
              trials: currentRun.trials,
              waveIntermediatesPatch: { [obsKey]: obs },
            };
          },
        });
      }
    }

    // Wave 2/3 (Ollama qwen4:latest): packComparisonBatches + compareBatch once per (setId, batchSize, seed)
    interface SavedCompareWave {
      readonly batchCount: number;
      readonly uncomparedPairCount: number;
      readonly entityLinks: BatchComparisonResult['entityLinks'];
      readonly clusters: readonly HarvestEntity[];
    }

    for (const ss of workBySetSeed) {
      const uniqueBatchSizes = [
        ...new Set(
          ss.arms
            .map((a) => getHarvestClusteringArmSpec(a.armId)?.batchSize)
            .filter((n): n is 4 | 6 => n === 4 || n === 6),
        ),
      ].sort((a, b) => a - b);

      for (const batchSize of uniqueBatchSizes) {
        const cmpKey = `hc:cmp:${ss.set.setId}:${ss.seed}:n${batchSize}`;
        steps.push({
          stepKey: buildStepKey(1, cmpKey),
          stepKind: 'shared-derivation',
          waveIndex: 1,
          waveLabel: `Wave 2/3 (Ollama qwen4:latest): Comparing batches (N=${batchSize})`,
          affectedTrialIds: [],
          seed: ss.seed,
          runtimeTag: 'ollama:qwen4:latest',
          domain: 'ollama',
          async run(ctx, currentRun, currentJob) {
            const cards: HarvestReferenceCard[] = [];
            const bytesById = new Map<string, Uint8Array>();
            const obsByHash = new Map<string, HarvestObservationRecord>();

            for (const fixtureId of ss.set.fixtureIds) {
              const asset = resolveFixtureAsset(fixtureId);
              const bytes = await port.loadFixtureBytes(asset, 'measure_png8');
              if (!bytes) continue;
              bytesById.set(fixtureId, bytes);
              const card = await makeSyntheticCard(fixtureId, bytes);
              cards.push(card);
              const obsKey = `hc:obs:${ss.set.setId}:${ss.seed}:${fixtureId}`;
              const obs =
                obsCache.get(obsKey) ??
                (currentJob.waveIntermediates?.[obsKey] as HarvestObservation | null | undefined);
              if (obs) {
                obsByHash.set(card.contentHash, {
                  observationId: obs.observationId,
                  contentHash: card.contentHash,
                  jobId: currentJob.jobId,
                  promptHash: obs.inferenceParams.promptHash,
                  observation: obs,
                  measuredElementPalettes: [],
                  cropQualityByIndex: {},
                  createdAt: obs.createdAt,
                });
              }
            }

            const packed = packComparisonBatches(cards, obsByHash, {
              scope: 'project',
              batchSize,
              batchCap: 6,
              minAffinityScore: 0.35,
            });

            const allLinks: BatchComparisonResult['entityLinks'][number][] = [];
            let uncomparedPairCount = 0;
            const cardsByHash = new Map(cards.map((c) => [c.contentHash, c]));
            const cardsById = new Map(cards.map((c) => [c.itemId, c]));

            if (port.compareVisionBatch) {
              for (let bIdx = 0; bIdx < packed.length; bIdx += 1) {
                const batch = packed[bIdx]!;
                const images = batch.cards.map((c) => ({
                  imageBytes: bytesById.get(c.itemId) ?? new Uint8Array(),
                  mimeType: 'image/png',
                  imageId: c.itemId,
                  label: `IMG_${c.itemId}`,
                }));
                const cmp = await port.compareVisionBatch(
                  {
                    images,
                    provider: 'ollama-chat',
                    modelId: 'qwen4:latest',
                    promptVersion: HARVEST_PROMPT_VERSION,
                    seed: ss.seed + bIdx,
                  },
                  ctx,
                );
                uncomparedPairCount += cmp.uncomparedPairs.length;
                for (const link of cmp.entityLinks) {
                  // Map returned fixtureIds to contentHash for applyCompareLinksToClusters
                  const mappedIds = link.imageIds.map((id) => cardsById.get(id)?.contentHash ?? id);
                  allLinks.push({ ...link, imageIds: mappedIds });
                }
              }
            }

            let seq = 0;
            const reduced = applyCompareLinksToClusters([], allLinks, {
              cardsByHash,
              projectId: currentRun.runId,
              nowIso: bundle.createdAt,
              idFactory: () => {
                seq += 1;
                return `ent_${ss.set.setId}_n${batchSize}_${seq}`;
              },
            });

            const saved: SavedCompareWave = {
              batchCount: packed.length,
              uncomparedPairCount,
              entityLinks: allLinks,
              clusters: reduced.entities,
            };
            return {
              trials: currentRun.trials,
              waveIntermediatesPatch: { [cmpKey]: saved },
            };
          },
        });
      }
    }

    // Wave 3/3 (Ollama d1-omni:2b): deduplicated confirmCandidates + applyConfirmOutcomesToClusters + score (all 3 arms)
    for (const ss of workBySetSeed) {
      const affectedTrialIds = ss.arms.map((a) => a.trialId);
      const cfmKey = `hc:cfm:${ss.set.setId}:${ss.seed}`;
      steps.push({
        stepKey: buildStepKey(2, cfmKey),
        stepKind: 'trial',
        waveIndex: 2,
        waveLabel: 'Wave 3/3 (Ollama d1-omni:2b): Confirming & scoring clusters',
        affectedTrialIds,
        seed: ss.seed,
        runtimeTag: 'ollama:d1-omni:2b',
        domain: 'ollama',
        async run(ctx, currentRun, currentJob) {
          const missingFixtures: string[] = [];
          const bytesById = new Map<string, Uint8Array>();
          const hashById = new Map<string, string>();
          for (const fxId of ss.set.fixtureIds) {
            const bytes = await port.loadFixtureBytes(resolveFixtureAsset(fxId), 'measure_png8');
            if (!bytes) {
              missingFixtures.push(fxId);
            } else {
              bytesById.set(fxId, bytes);
              hashById.set(fxId, fixtureById.get(fxId)?.contentHash || fxId);
            }
          }

          if (missingFixtures.length > 0) {
            const skippedTrials: EvalTrialRecord[] = ss.arms.map((a) => ({
              id: a.trialId,
              runId: currentRun.runId,
              suiteId: ss.suiteId,
              caseId: ss.set.setId,
              strategyId: a.armId,
              trialIndex: ss.trialIndex,
              seed: ss.seed,
              stimulus: 'ollama-vision',
              status: 'skipped',
              schemaValid: true,
              coherencyConflictCount: 0,
              compactChars: 0,
              estimatedTokens: 0,
              durationMs: 0,
              cacheHit: false,
              compositeScore: 0,
              compiledPrompt: '',
              errorMessage: `Missing fixture(s) on disk: ${missingFixtures.join(', ')}`,
              completedAt: new Date().toISOString(),
            }));
            return {
              trials: upsertTrials(currentRun.trials, skippedTrials),
              dirtyTrialIds: new Set(skippedTrials.map((t) => t.id)),
            };
          }

          const compareBySize = new Map<4 | 6, SavedCompareWave>();
          for (const size of [4, 6] as const) {
            const saved = currentJob.waveIntermediates?.[
              `hc:cmp:${ss.set.setId}:${ss.seed}:n${size}`
            ] as SavedCompareWave | undefined;
            if (saved) compareBySize.set(size, saved);
          }

          // Deduplicate confirmation items by (queryLabel, kind, fixtureId) using live /harvest query string
          interface ConfirmQueryItem {
            readonly key: string;
            readonly pairId: string;
            readonly queryLabel: string;
            readonly kind: string;
            readonly fixtureId: string;
            readonly contentHash: string;
          }
          const uniqueItems: ConfirmQueryItem[] = [];
          const seenKeys = new Set<string>();
          let truncatedConfirmProbes = 0;

          for (const saved of compareBySize.values()) {
            for (const entity of saved.clusters) {
              const queryLabel = entity.visualDescriptor || entity.canonicalName;
              for (const member of entity.memberRefs) {
                const key = `${queryLabel}::${entity.kind}::${member.itemId}`;
                if (seenKeys.has(key)) continue;
                seenKeys.add(key);
                if (uniqueItems.length >= MAX_CLUSTERING_CONFIRM_PROBES_PER_SET) {
                  truncatedConfirmProbes += 1;
                  continue;
                }
                uniqueItems.push({
                  key,
                  pairId: `hc_${uniqueItems.length}`,
                  queryLabel,
                  kind: entity.kind,
                  fixtureId: member.itemId,
                  contentHash: member.contentHash,
                });
              }
            }
          }

          const outcomeByQueryKey = new Map<string, CandidateConfirmationOutcome>();
          if (port.confirmVisionCandidates && uniqueItems.length > 0) {
            const chunkSize = VISION_QUEUE_LIMITS.maxConfirmItems;
            for (let i = 0; i < uniqueItems.length; i += chunkSize) {
              const chunk = uniqueItems.slice(i, i + chunkSize);
              const res = await port.confirmVisionCandidates(
                {
                  provider: 'ollama-systemone',
                  modelId: 'd1-omni:2b',
                  items: chunk.map((it) => ({
                    pairId: it.pairId,
                    imageId: it.fixtureId,
                    queryLabel: it.queryLabel,
                    kind: (it.kind === 'character' ||
                    it.kind === 'costume' ||
                    it.kind === 'location' ||
                    it.kind === 'text'
                      ? it.kind
                      : 'character') as 'character' | 'costume' | 'location' | 'text',
                    imageBytes: bytesById.get(it.fixtureId) ?? new Uint8Array(),
                    mimeType: 'image/png',
                  })),
                },
                ctx,
              );
              for (const outcome of res.outcomes) {
                const match = chunk.find((it) => it.pairId === outcome.pairId);
                if (match) {
                  outcomeByQueryKey.set(match.key, {
                    ...outcome,
                    imageId: match.contentHash,
                  });
                }
              }
            }
          }

          const gtClusters = ss.set.groundTruthClusters ?? [];
          const outTrials: EvalTrialRecord[] = [];
          const confirmCacheObj: Record<string, CandidateConfirmationOutcome> = {};
          for (const [k, v] of outcomeByQueryKey.entries()) confirmCacheObj[k] = v;

          const wave3StartedAt = Date.now();
          const lblKey = `hc:lbl:${ss.set.setId}:${ss.seed}`;
          const needsLabelMerge = ss.arms.some((a) => getHarvestClusteringArmSpec(a.armId)?.mergeSimilarLabels);
          const labelScores: Record<string, number> = {};
          const confirmedByArm = new Map<
            string,
            ReturnType<typeof applyConfirmOutcomesToClusters>
          >();

          for (const armRef of ss.arms) {
            const arm = getHarvestClusteringArmSpec(armRef.armId);
            if (!arm) continue;
            const savedCmp = compareBySize.get(arm.batchSize) ?? {
              batchCount: 0,
              uncomparedPairCount: 0,
              entityLinks: [],
              clusters: [],
            };

            const outcomesByEntityId: Record<string, CandidateConfirmationOutcome[]> = {};
            for (const entity of savedCmp.clusters) {
              const queryLabel = entity.visualDescriptor || entity.canonicalName;
              const list: CandidateConfirmationOutcome[] = [];
              for (const member of entity.memberRefs) {
                const key = `${queryLabel}::${entity.kind}::${member.itemId}`;
                const out = outcomeByQueryKey.get(key);
                if (out) list.push(out);
              }
              outcomesByEntityId[entity.entityId] = list;
            }

            confirmedByArm.set(
              armRef.trialId,
              applyConfirmOutcomesToClusters(savedCmp.clusters, outcomesByEntityId, {
                confirmThreshold: arm.confirmThreshold,
                pruneConflicts: arm.pruneConflicts,
                nowIso: new Date().toISOString(),
              }),
            );
          }

          let labelProbePairCount = 0;
          if (needsLabelMerge && port.judgeClusterLabelPairs) {
            const candidateEntities: HarvestEntity[] = [];
            for (const armRef of ss.arms) {
              if (!getHarvestClusteringArmSpec(armRef.armId)?.mergeSimilarLabels) continue;
              const confirmed = confirmedByArm.get(armRef.trialId);
              if (confirmed) candidateEntities.push(...confirmed.entities);
            }
            const labelPairs = buildLabelMergeCandidatePairs(
              candidateEntities,
              MAX_CLUSTERING_LABEL_PAIRS_PER_SET,
            );
            labelProbePairCount = labelPairs.length;
            if (labelPairs.length > 0) {
              const judgeRes = await port.judgeClusterLabelPairs(labelPairs, ctx);
              if (judgeRes?.scores) {
                for (const [k, v] of Object.entries(judgeRes.scores)) {
                  labelScores[k] = v;
                }
              }
            }
          }

          const wave3DurationMs = Math.max(1, Date.now() - wave3StartedAt);

          for (const armRef of ss.arms) {
            const arm = getHarvestClusteringArmSpec(armRef.armId);
            if (!arm) continue;
            const savedCmp = compareBySize.get(arm.batchSize) ?? {
              batchCount: 0,
              uncomparedPairCount: 0,
              entityLinks: [],
              clusters: [],
            };

            const confByClusterHash: Record<string, Record<string, number | null>> = {};
            for (const entity of savedCmp.clusters) {
              const queryLabel = entity.visualDescriptor || entity.canonicalName;
              const hashMap: Record<string, number | null> = {};
              for (const member of entity.memberRefs) {
                const key = `${queryLabel}::${entity.kind}::${member.itemId}`;
                const out = outcomeByQueryKey.get(key);
                if (out) hashMap[member.contentHash] = out.confidence;
              }
              confByClusterHash[entity.entityId] = hashMap;
            }

            const confirmed = confirmedByArm.get(armRef.trialId)!;
            let finalEntities = confirmed.entities;
            let labelMergeCount: number | undefined;
            if (arm.mergeSimilarLabels) {
              const merged = mergeSimilarClustersByLabelScores(finalEntities, labelScores, {
                mergeThreshold: arm.labelMergeThreshold ?? 0.7,
                nowIso: new Date().toISOString(),
              });
              finalEntities = merged.entities;
              labelMergeCount = merged.absorbedEntityCount;
            }

            const scored = scoreHarvestClusteringTrial({
              setId: ss.set.setId,
              arm,
              predictedEntities: finalEntities,
              groundTruthClusters: gtClusters,
              confirmConfidenceByClusterHash: confByClusterHash,
              compareBatchCount: savedCmp.batchCount,
              uncomparedPairCount: savedCmp.uncomparedPairCount,
              conflictFlagCount: confirmed.conflictFlagCount,
              prunedMemberCount: confirmed.prunedMemberCount,
              nullConfirmOutcomeCount: confirmed.nullConfirmOutcomeCount,
              truncatedConfirmProbes,
              ...(arm.mergeSimilarLabels
                ? {
                    labelProbePairCount,
                    labelMergeCount,
                  }
                : {}),
            });

            outTrials.push({
              id: armRef.trialId,
              runId: currentRun.runId,
              suiteId: ss.suiteId,
              caseId: ss.set.setId,
              strategyId: arm.id,
              trialIndex: ss.trialIndex,
              seed: ss.seed,
              stimulus: 'ollama-vision',
              status: scored.passed ? 'passed' : 'failed',
              schemaValid: true,
              coherencyConflictCount: 0,
              compactChars: 0,
              estimatedTokens: 0,
              durationMs: wave3DurationMs,
              cacheHit: false,
              compositeScore: scored.compositeScore,
              scoreBreakdown: scored.scoreBreakdown,
              compiledPrompt: JSON.stringify(scored.audit.predictedClusters),
              clusteringAudit: scored.audit,
              completedAt: new Date().toISOString(),
            });
          }

          return {
            trials: upsertTrials(currentRun.trials, outTrials),
            dirtyTrialIds: new Set(outTrials.map((t) => t.id)),
            waveIntermediatesPatch: {
              [cfmKey]: confirmCacheObj,
              ...(needsLabelMerge ? { [lblKey]: labelScores } : {}),
            },
          };
        },
      });
    }

    return { totalWaves: 3, steps };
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
          const strategyIs2mp =
            item.strategy.id === 'static-2mp'
              ? true
              : item.strategy.id === 'static-1mp'
                ? false
                : bundle.config.megapixelTier === '2mp';
          const width = strategyIs2mp ? 1408 : 1024;
          const height = strategyIs2mp ? 1408 : 1024;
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
