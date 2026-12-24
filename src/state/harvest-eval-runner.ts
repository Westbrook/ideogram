/**
 * Extracted `harvest-extraction` run coordinator and MPA `runId` reattach controller.
 *
 * Runs Stage 0 locally in the browser, batches jobs by `(provider, modelId)`, submits to
 * `POST /api/vision/jobs` (`allowFallback: false`), polls `GET /api/vision/queue` +
 * `GET /api/vision/jobs/:jobId`, persists `EvalRunRecord` incrementally after each finished
 * trial via `POST /api/evals/runs`, and ACKs `completedBuffer` only after `persistedToDisk === true`.
 */

import { computeMeanMinPaletteDeltaE } from '../harvest/oklab-color.js';
import {
  measureElementPalettes,
  renderLabeledComparisonThumb,
  runStage0PixelPass,
} from '../harvest/stage0-pixel-pass.js';
import type {
  BatchComparisonResult,
  CandidateConfirmationItem,
  CandidateConfirmationResult,
  HarvestEvalFixtureEntry,
  HarvestObservation,
  SidecarSemanticPairOutcome,
  SidecarSemanticPairRequest,
  SidecarTagComparisonResult,
  Stage0PixelReport,
  VisionJobConfigPayload,
  VisionJobResponseEnvelope,
  VisionQueueSnapshot,
} from '../schema/harvest-types.js';
import {
  HARVEST_PROMPT_VERSION,
  MAX_SIDECAR_PAIRS_PER_REQUEST,
  SIDECAR_EQUIVALENCE_THRESHOLD,
} from '../schema/harvest-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import {
  type EvalCaseSpec,
  type EvalRunConfig,
  type EvalRunRecord,
  type EvalStrategySpec,
  type EvalSuiteBaseline,
  type EvalSuiteSpec,
  type EvalTrialRecord,
  type HarvestConfirmProbeRecord,
  type HarvestExtractionAuditMetrics,
  summarizeEvalTrials,
} from './eval-metrics.js';
import {
  injectMeasuredColor,
  listBoxedElements,
  type MeasuredColorInjection,
} from './harvest-eval-color.js';
import { collectFidelityPairs, resolveFidelity, resolveIdentity } from './harvest-eval-fidelity.js';
import {
  buildCaptionFidelityCheck,
  buildIdentityAgreementCheck,
  collectNonExactSidecarPairs,
  computeSemanticSidecarTagF1,
  computeStage0NearestNeighborHitRate,
  scoreBatchCooccurrenceHarvestTrial,
  scoreConfirmationHarvestTrial,
  scoreSingleImageHarvestTrial,
} from './harvest-eval-scoring.js';

export const ACTIVE_HARVEST_RUN_STORAGE_KEY = 'ideogram.evals.activeHarvestRunId';

export interface HarvestRunCallbacks {
  readonly onQueueSnapshot: (snapshot: VisionQueueSnapshot) => void;
  readonly onRunUpdated: (run: EvalRunRecord) => void;
  readonly onProgress: (info: {
    readonly completedTrials: number;
    readonly totalTrials: number;
    readonly currentLabel: string;
    readonly stageLabel: string;
  }) => void;
  readonly onStatusMessage: (message: string | null) => void;
}

interface PendingJobDescriptor {
  readonly jobId: string;
  readonly suite: EvalSuiteSpec;
  readonly evalCase: EvalCaseSpec;
  readonly strategy: EvalStrategySpec;
  readonly trialIndex: number;
  readonly seed: number;
  readonly fixture?: HarvestEvalFixtureEntry;
  readonly fixtures?: readonly HarvestEvalFixtureEntry[];
  readonly stage0Report?: Stage0PixelReport;
  /** Full-resolution fixture image, used to measure per-element crop palettes after extraction. */
  readonly sourceBlob?: Blob;
  readonly stage0TopKRecall?: number | null;
  readonly expectedPresenceByPairId?: Readonly<Record<string, boolean>>;
  readonly confirmMeta?: Readonly<
    Record<
      string,
      {
        readonly clusterId: string;
        readonly clusterLabel: string;
        readonly query: string;
        readonly kind: string;
        readonly imageId: string;
      }
    >
  >;
}

function saveActiveRunId(runId: string | null): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    if (runId) window.sessionStorage.setItem(ACTIVE_HARVEST_RUN_STORAGE_KEY, runId);
    else window.sessionStorage.removeItem(ACTIVE_HARVEST_RUN_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

export function readStoredActiveHarvestRunId(): string | null {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    return window.sessionStorage.getItem(ACTIVE_HARVEST_RUN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function strategyToProvider(strategy: EvalStrategySpec): VisionJobConfigPayload['provider'] {
  if (strategy.stimulus === 'comfy-magic-prompt') return 'comfyui-magic-prompt';
  if (strategy.stimulus === 'ollama-systemone') return 'ollama-systemone';
  return 'ollama-chat';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function persistRunIncrementally(run: EvalRunRecord): Promise<boolean> {
  try {
    const res = await fetch('/api/evals/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { readonly persistedToDisk?: boolean };
    return data.persistedToDisk === true;
  } catch {
    return false;
  }
}

async function acknowledgeVisionJobs(jobIds: readonly string[]): Promise<void> {
  if (jobIds.length === 0) return;
  try {
    await fetch('/api/vision/jobs/ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobIds }),
    });
  } catch {
    // Leave unACKed entries in buffer for next cleanup
  }
}

function buildTrialId(
  runId: string,
  suiteId: string,
  caseId: string,
  strategyId: string,
  modelId: string | undefined,
  trialIndex: number,
  seed: number,
): string {
  return `${runId}__${suiteId}__${caseId}__${strategyId}__${modelId ?? 'default'}__t${trialIndex}_s${seed}`;
}

function makeSkippedOrErrorTrial(
  runId: string,
  desc: PendingJobDescriptor,
  status: 'skipped' | 'cancelled' | 'error',
  reason: string,
): EvalTrialRecord {
  const modelId = desc.strategy.modelId;
  return {
    id: buildTrialId(
      runId,
      desc.suite.id,
      desc.evalCase.id,
      desc.strategy.id,
      modelId,
      desc.trialIndex,
      desc.seed,
    ),
    runId,
    suiteId: desc.suite.id,
    caseId: desc.evalCase.id,
    strategyId: desc.strategy.id,
    ...(modelId ? { modelId } : {}),
    trialIndex: desc.trialIndex,
    seed: desc.seed,
    stimulus: desc.strategy.stimulus,
    status,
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
  };
}

interface TrialColorInjection extends MeasuredColorInjection {
  /** `false` when crop measurement failed and per-element palettes were dropped rather than guessed. */
  readonly elementColorsMeasured: boolean;
}

/**
 * Replaces the model's guessed palettes with measured ones (Stage 0 global palette and a
 * center-weighted OKLab crop for each predicted box). Returns `null` for anything that is not a
 * completed single-image extraction. A decode failure keeps the global palette and drops element
 * palettes, which the rubric then scores as missing, so a measurement problem is never hidden.
 */
async function measureTrialColor(
  desc: PendingJobDescriptor,
  envelope: VisionJobResponseEnvelope,
): Promise<TrialColorInjection | null> {
  if (desc.evalCase.topology !== 'single-quality' || !desc.fixture) return null;
  if (envelope.summary.phase !== 'completed' || !envelope.result) return null;
  const obs = envelope.result as HarvestObservation;
  const boxed = listBoxedElements(obs);
  const globalPalette = desc.stage0Report?.globalPalette ?? [];
  let elementPalettes = new Map<number, readonly string[]>();
  let measured = true;
  if (boxed.length > 0) {
    try {
      if (!desc.sourceBlob) throw new Error('source image unavailable');
      const palettes = await measureElementPalettes(
        desc.sourceBlob,
        boxed.map((b) => b.bbox),
      );
      elementPalettes = new Map(boxed.map((b, i) => [b.elementIndex, palettes[i] ?? []]));
    } catch {
      measured = false;
    }
  }
  const injection = injectMeasuredColor(obs, { globalPalette, elementPalettes });
  return { ...injection, elementColorsMeasured: measured };
}

function scoreTerminalEnvelope(
  runId: string,
  desc: PendingJobDescriptor,
  envelope: VisionJobResponseEnvelope,
  minScore: number,
  requireSchemaValid: boolean,
  injection: TrialColorInjection | null = null,
): EvalTrialRecord {
  const { summary, result, error } = envelope;
  const modelId = desc.strategy.modelId ?? summary.modelId;

  if (summary.phase === 'cancelled') {
    return makeSkippedOrErrorTrial(runId, desc, 'cancelled', 'Job cancelled before completion.');
  }
  if (summary.phase === 'failed' || !result) {
    return makeSkippedOrErrorTrial(
      runId,
      desc,
      'error',
      error
        ? `${error.code}: ${error.message}`
        : `Vision job failed (${summary.errorCode ?? 'unknown'}).`,
    );
  }

  if (desc.evalCase.topology === 'single-quality' && desc.fixture) {
    // Score the caption as delivered: model-guessed palettes were replaced by measured ones.
    const obs = injection?.observation ?? (result as HarvestObservation);
    const vlmPalette = injection?.vlmPalette ?? [];
    const gtPalette = desc.fixture.expectedPalette.map(normalizeHexColor);
    const vlmPaletteDeltaE =
      vlmPalette.length > 0
        ? computeMeanMinPaletteDeltaE(vlmPalette.map(normalizeHexColor), gtPalette)
        : null;
    const scored = scoreSingleImageHarvestTrial(obs, desc.fixture, {
      stage0Palette: desc.stage0Report?.globalPalette,
    });
    const passes =
      scored.compositeScore >= minScore &&
      scored.gatesPassed &&
      (!requireSchemaValid || scored.schemaValid);
    const compiled = obs.captionPayload ? JSON.stringify(obs.captionPayload) : '';
    const audit: HarvestExtractionAuditMetrics = {
      fixtureId: desc.fixture.fixtureId,
      batchSize: 1,
      outputKind: obs.outputKind,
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
      seedSent: obs.inferenceParams.seed ?? null,
      promptVersion: HARVEST_PROMPT_VERSION,
      vlmPalette,
      vlmPaletteDeltaE: vlmPaletteDeltaE !== null ? Number(vlmPaletteDeltaE.toFixed(4)) : null,
      elementPalettes: scored.elementPalettes,
      fidelityUnits: scored.fidelityResults,
      fidelityScore: scored.fidelityScore,
      identityUnits: scored.identityResults,
      identityScore: scored.identityScore,
      mustMentionStatus: desc.fixture.mustMentionStatus ?? 'draft',
      predictedElementIndices: scored.predictedElementIndices,
      loadDurationMs: obs.loadDurationMs,
      inferenceDurationMs: obs.inferenceDurationMs,
      predictedBoxes: scored.predictedBoxes,
      groundTruthBoxes: desc.fixture.groundTruthBoxes,
      stage0Palette: desc.stage0Report?.globalPalette ?? [],
      predictedPalette: scored.predictedPalette,
      groundTruthPalette: desc.fixture.expectedPalette,
      predictedSidecar: {
        characters: obs.sidecar.characters,
        costumes: obs.sidecar.costumes,
        locations: obs.sidecar.locations,
        timeOfDay: obs.sidecar.timeOfDay,
        season: obs.sidecar.season,
        composition: obs.sidecar.composition,
      },
      groundTruthSidecar: desc.fixture.groundTruthSidecar,
    };

    return {
      id: buildTrialId(
        runId,
        desc.suite.id,
        desc.evalCase.id,
        desc.strategy.id,
        modelId,
        desc.trialIndex,
        desc.seed,
      ),
      runId,
      suiteId: desc.suite.id,
      caseId: desc.evalCase.id,
      strategyId: desc.strategy.id,
      ...(modelId ? { modelId } : {}),
      trialIndex: desc.trialIndex,
      seed: desc.seed,
      stimulus: desc.strategy.stimulus,
      status: passes ? 'passed' : 'failed',
      schemaValid: scored.schemaValid,
      coherencyConflictCount: 0,
      compactChars: compiled.length,
      estimatedTokens: Math.ceil(compiled.length / 3.4),
      durationMs: (obs.loadDurationMs ?? 0) + obs.inferenceDurationMs,
      llmDurationMs: obs.inferenceDurationMs,
      llmProvider: obs.provider,
      llmSummary: `${scored.predictedBoxes.length} box(es) · ${scored.bboxMatch.matched.length}/${desc.fixture.groundTruthBoxes.length} GT matched${
        injection?.elementColorsMeasured === false ? ' · element colors unmeasured' : ''
      }`,
      cacheHit: false,
      compositeScore: scored.compositeScore,
      scoreBreakdown: scored.checks,
      compiledPrompt: compiled,
      harvestAudit: audit,
      completedAt: new Date().toISOString(),
    };
  }

  if (desc.strategy.stimulus === 'ollama-systemone') {
    const confirmRes = result as CandidateConfirmationResult;
    const scored = scoreConfirmationHarvestTrial(confirmRes, desc.expectedPresenceByPairId ?? {});
    const passes = scored.compositeScore >= minScore && scored.gatesPassed;
    const confirmProbes: HarvestConfirmProbeRecord[] = confirmRes.outcomes.map((o) => {
      const meta = desc.confirmMeta?.[o.pairId];
      return {
        pairId: o.pairId,
        imageId: o.imageId,
        clusterId: meta?.clusterId ?? '',
        kind: o.kind,
        clusterLabel: meta?.clusterLabel ?? o.queryLabel,
        query: meta?.query ?? o.queryLabel,
        expected: desc.expectedPresenceByPairId?.[o.pairId] ?? false,
        confirmed: o.confirmed,
        confidence: o.confidence,
        ...(o.error ? { error: o.error } : {}),
      };
    });
    const audit: HarvestExtractionAuditMetrics = {
      fixtureId: desc.fixtures?.map((f) => f.fixtureId).join(',') ?? 'batch',
      batchSize: desc.fixtures?.length ?? 0,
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
      stage0Recall: desc.stage0TopKRecall ?? null,
      bisectCount: 0,
      activeWeightSum: scored.activeWeightSum,
      loadDurationMs: confirmRes.loadDurationMs,
      inferenceDurationMs: confirmRes.inferenceDurationMs,
      predictedBoxes: [],
      groundTruthBoxes: [],
      stage0Palette: [],
      predictedPalette: [],
      groundTruthPalette: [],
      predictedSidecar: null,
      groundTruthSidecar: null,
    };

    return {
      id: buildTrialId(
        runId,
        desc.suite.id,
        desc.evalCase.id,
        desc.strategy.id,
        modelId,
        desc.trialIndex,
        desc.seed,
      ),
      runId,
      suiteId: desc.suite.id,
      caseId: desc.evalCase.id,
      strategyId: desc.strategy.id,
      ...(modelId ? { modelId } : {}),
      trialIndex: desc.trialIndex,
      seed: desc.seed,
      stimulus: desc.strategy.stimulus,
      status: passes ? 'passed' : 'failed',
      schemaValid: scored.gatesPassed,
      coherencyConflictCount: 0,
      compactChars: 0,
      estimatedTokens: 0,
      durationMs: confirmRes.inferenceDurationMs,
      llmDurationMs: confirmRes.inferenceDurationMs,
      llmProvider: 'ollama-systemone',
      llmSummary: `d1-omni presence probe · balanced accuracy ${
        scored.balancedAccuracy === null ? 'n/a' : `${Math.round(scored.balancedAccuracy * 100)}%`
      } over ${confirmProbes.length} probe(s)`,
      cacheHit: false,
      compositeScore: scored.compositeScore,
      scoreBreakdown: scored.checks,
      compiledPrompt: '',
      harvestAudit: audit,
      completedAt: new Date().toISOString(),
    };
  }

  const batchRes = result as BatchComparisonResult;
  const fixtures = desc.fixtures ?? [];
  const scored = scoreBatchCooccurrenceHarvestTrial(batchRes, fixtures);
  const passes = scored.compositeScore >= minScore && scored.gatesPassed;
  const audit: HarvestExtractionAuditMetrics = {
    fixtureId: fixtures.map((f) => f.fixtureId).join(','),
    batchSize: fixtures.length,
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
    stage0Recall: desc.stage0TopKRecall ?? null,
    bisectCount: scored.bisectCount,
    promptVersion: HARVEST_PROMPT_VERSION,
    kindAccuracy: scored.kindAccuracy,
    kindMismatches: scored.kindMismatches,
    activeWeightSum: scored.activeWeightSum,
    seedSent: desc.seed,
    batchPrediction: {
      links: batchRes.entityLinks.map((l) => ({
        label: l.label,
        kind: l.kind,
        imageIds: l.imageIds,
      })),
      truePositives: scored.truePositives,
      falsePositives: scored.falsePositives,
      falseNegatives: scored.falseNegatives,
      uncomparedPairs: batchRes.uncomparedPairs,
      groundTruthClusters: scored.groundTruthClusters,
      rawText: batchRes.rawText.slice(0, 4000),
    },
    loadDurationMs: batchRes.loadDurationMs,
    inferenceDurationMs: batchRes.inferenceDurationMs,
    predictedBoxes: [],
    groundTruthBoxes: [],
    stage0Palette: [],
    predictedPalette: [],
    groundTruthPalette: [],
    predictedSidecar: null,
    groundTruthSidecar: null,
  };

  return {
    id: buildTrialId(
      runId,
      desc.suite.id,
      desc.evalCase.id,
      desc.strategy.id,
      modelId,
      desc.trialIndex,
      desc.seed,
    ),
    runId,
    suiteId: desc.suite.id,
    caseId: desc.evalCase.id,
    strategyId: desc.strategy.id,
    ...(modelId ? { modelId } : {}),
    trialIndex: desc.trialIndex,
    seed: desc.seed,
    stimulus: desc.strategy.stimulus,
    status: passes ? 'passed' : 'failed',
    schemaValid: scored.gatesPassed,
    coherencyConflictCount: 0,
    compactChars: batchRes.rawText.length,
    estimatedTokens: Math.ceil(batchRes.rawText.length / 3.4),
    durationMs: (batchRes.loadDurationMs ?? 0) + batchRes.inferenceDurationMs,
    llmDurationMs: batchRes.inferenceDurationMs,
    llmProvider: 'ollama-chat',
    llmSummary: `${batchRes.entityLinks.length} link(s) · pairwise F1 ${scored.cooccurrenceF1.toFixed(2)} (TP ${scored.truePositives.length} / FP ${scored.falsePositives.length} / FN ${scored.falseNegatives.length}) · kind ${
      scored.kindAccuracy === null ? 'n/a' : `${Math.round(scored.kindAccuracy * 100)}%`
    }`,
    cacheHit: false,
    compositeScore: scored.compositeScore,
    scoreBreakdown: scored.checks,
    compiledPrompt: '',
    harvestAudit: audit,
    completedAt: new Date().toISOString(),
  };
}

/**
 * Reattaches `/evals` to an active `runId` stored in `sessionStorage` after MPA navigation.
 */
export async function pollQueueSnapshot(): Promise<VisionQueueSnapshot | null> {
  try {
    const res = await fetch('/api/vision/queue');
    if (!res.ok) return null;
    return (await res.json()) as VisionQueueSnapshot;
  } catch {
    return null;
  }
}

export async function runHarvestExtractionSuite(params: {
  readonly runId: string;
  readonly suites: readonly EvalSuiteSpec[];
  readonly allSuites: readonly EvalSuiteSpec[];
  readonly config: EvalRunConfig;
  readonly baselines: Readonly<Record<string, EvalSuiteBaseline>>;
  readonly fixtures: readonly HarvestEvalFixtureEntry[];
  readonly droppedBlobsByHash: ReadonlyMap<string, Blob>;
  readonly promptOverrides: Readonly<Record<string, string>>;
  readonly customModelId?: string;
  readonly skipPersist?: boolean;
  readonly callbacks: HarvestRunCallbacks;
}): Promise<EvalRunRecord> {
  const { runId, suites, allSuites, config, baselines, fixtures, callbacks } = params;
  const minScore = config.criteria?.minCompositeScore ?? 70;
  const requireSchemaValid = config.criteria?.requireSchemaValid ?? true;
  const startedAt = new Date().toISOString();
  const fixtureById = new Map(fixtures.map((f) => [f.fixtureId, f]));

  const trials: EvalTrialRecord[] = [];
  const pendingJobs: PendingJobDescriptor[] = [];

  const updateRun = (status: EvalRunRecord['status']): EvalRunRecord => {
    const summaries = summarizeEvalTrials(trials, config.targetK, allSuites, baselines);
    const run: EvalRunRecord = {
      runId,
      trackKind: 'harvest-extraction',
      startedAt,
      ...(status !== 'running' ? { completedAt: new Date().toISOString() } : {}),
      status,
      suiteIds: suites.map((s) => s.id),
      config,
      modelLabel: params.customModelId?.trim() || 'multi-model-vision',
      trials: [...trials],
      summaries,
    };
    callbacks.onRunUpdated(run);
    return run;
  };

  if (!params.skipPersist) saveActiveRunId(runId);
  updateRun('running');

  // Gather and run Stage 0 once per needed fixture blob
  const stage0Cache = new Map<string, { blob: Blob; report: Stage0PixelReport; mid1024: Blob }>();
  const loadFixtureBlob = async (entry: HarvestEvalFixtureEntry): Promise<Blob | null> => {
    const dropped = params.droppedBlobsByHash.get(entry.contentHash.toLowerCase());
    if (dropped) return dropped;
    try {
      const res = await fetch(
        `/api/evals/harvest-fixtures/${encodeURIComponent(entry.fixtureId)}/file`,
      );
      if (!res.ok) return null;
      return await res.blob();
    } catch {
      return null;
    }
  };

  // Build worklist grouped by `(provider, modelId)` for model-sticky submission
  interface WorkItem {
    readonly suite: EvalSuiteSpec;
    readonly evalCase: EvalCaseSpec;
    readonly strategy: EvalStrategySpec;
    readonly modelId: string;
    readonly provider: VisionJobConfigPayload['provider'];
    readonly trialIndex: number;
    readonly seed: number;
  }

  const workItems: WorkItem[] = [];
  for (const suite of suites) {
    for (const evalCase of suite.cases) {
      for (const strategy of evalCase.strategies) {
        const provider = strategyToProvider(strategy);
        const modelId =
          strategy.modelId ??
          params.customModelId?.trim() ??
          (provider === 'ollama-systemone'
            ? 'd1-omni:2b'
            : provider === 'comfyui-magic-prompt'
              ? 'Ideogram46MagicPrompt'
              : 'qwen4:latest');
        for (let t = 0; t < config.trialsN; t += 1) {
          workItems.push({
            suite,
            evalCase,
            strategy: { ...strategy, modelId },
            modelId,
            provider,
            trialIndex: t,
            seed: 1104 + t * 1009,
          });
        }
      }
    }
  }

  workItems.sort((a, b) =>
    `${a.provider}::${a.modelId}`.localeCompare(`${b.provider}::${b.modelId}`),
  );

  for (let i = 0; i < workItems.length; i += 1) {
    const item = workItems[i]!;
    callbacks.onProgress({
      completedTrials: trials.length,
      totalTrials: workItems.length,
      currentLabel: `${item.evalCase.title} · ${item.modelId}`,
      stageLabel: 'Preparing Stage 0 & enqueuing job',
    });

    const fixtureIds = item.evalCase.fixtureIds ?? [];
    const caseFixtures = fixtureIds
      .map((id) => fixtureById.get(id))
      .filter((f): f is HarvestEvalFixtureEntry => Boolean(f));

    if (caseFixtures.length === 0) {
      trials.push(
        makeSkippedOrErrorTrial(
          runId,
          { jobId: 'skipped', ...item },
          'skipped',
          'No matching fixture manifests found for case.',
        ),
      );
      continue;
    }

    const stage0Loaded: Array<{
      fx: HarvestEvalFixtureEntry;
      report: Stage0PixelReport;
      mid1024: Blob;
    }> = [];
    for (const fx of caseFixtures) {
      let cached = stage0Cache.get(fx.fixtureId);
      if (!cached) {
        const blob = await loadFixtureBlob(fx);
        if (!blob) continue;
        try {
          const out = await runStage0PixelPass(blob);
          cached = { blob, report: out.report, mid1024: out.mid1024Blob ?? blob };
          stage0Cache.set(fx.fixtureId, cached);
        } catch {
          continue;
        }
      }
      stage0Loaded.push({ fx, report: cached.report, mid1024: cached.mid1024 });
    }

    if (stage0Loaded.length === 0) {
      trials.push(
        makeSkippedOrErrorTrial(
          runId,
          { jobId: 'skipped', ...item },
          'skipped',
          'Fixture image(s) missing locally — place images in evals-fixtures/images/ or drop them into the banner.',
        ),
      );
      continue;
    }

    const promptTemplate =
      params.promptOverrides[`${item.evalCase.id}::${item.strategy.id}`] ??
      item.strategy.promptTemplate;

    try {
      const fd = new FormData();
      let descBase: Omit<PendingJobDescriptor, 'jobId'>;

      if (item.evalCase.topology === 'single-quality') {
        const first = stage0Loaded[0]!;
        const cfg: VisionJobConfigPayload = {
          operation: 'extract',
          provider: item.provider,
          modelId: item.modelId,
          runId,
          contentHash: first.report.contentHash,
          width: first.report.normalizedWidth,
          height: first.report.normalizedHeight,
          promptTemplate,
          promptVersion: HARVEST_PROMPT_VERSION,
          measuredPalette: first.report.globalPalette,
          seed: item.seed,
          allowFallback: false,
        };
        fd.set('config', JSON.stringify(cfg));
        fd.set(
          'image',
          new File([first.mid1024], `${first.fx.fixtureId}.webp`, {
            type: first.mid1024.type || 'image/webp',
          }),
        );
        const sourceBlob = stage0Cache.get(first.fx.fixtureId)?.blob;
        descBase = {
          ...item,
          fixture: first.fx,
          stage0Report: first.report,
          ...(sourceBlob ? { sourceBlob } : {}),
        };
      } else if (item.strategy.stimulus === 'ollama-systemone') {
        const targetClusters = new Map<
          string,
          {
            kind: HarvestEvalFixtureEntry['entityClusters'][number]['kind'];
            label: string;
            query: string;
            presentIn: Set<string>;
          }
        >();
        for (const s of stage0Loaded) {
          for (const tag of s.fx.entityClusters) {
            const entry = targetClusters.get(tag.clusterId) ?? {
              kind: tag.kind,
              label: tag.label,
              // Prefer a name-free visual description: a 2B model cannot know who "Wyck" is.
              query: tag.visualDescriptor?.trim() || tag.label,
              presentIn: new Set<string>(),
            };
            entry.presentIn.add(s.fx.fixtureId);
            targetClusters.set(tag.clusterId, entry);
          }
        }
        if (targetClusters.size === 0) {
          trials.push(
            makeSkippedOrErrorTrial(
              runId,
              { jobId: 'skipped', ...item },
              'skipped',
              'No entity clusters available for confirmation suite.',
            ),
          );
          continue;
        }
        // Probe every (cluster, image) pair so negatives are measured; each image is uploaded
        // once and referenced by `imageIndex`.
        const confirmItems: Array<
          Omit<CandidateConfirmationItem, 'imageBytes' | 'mimeType'> & { imageIndex?: number }
        > = [];
        const confirmMeta: Record<
          string,
          {
            clusterId: string;
            clusterLabel: string;
            query: string;
            kind: string;
            imageId: string;
          }
        > = {};
        const expectedPresenceByPairId: Record<string, boolean> = {};
        for (let idx = 0; idx < stage0Loaded.length; idx += 1) {
          const s = stage0Loaded[idx]!;
          fd.append(
            'images',
            new File([s.mid1024], `${s.fx.fixtureId}.webp`, {
              type: s.mid1024.type || 'image/webp',
            }),
          );
        }
        for (const [clusterId, cluster] of targetClusters) {
          for (let idx = 0; idx < stage0Loaded.length; idx += 1) {
            const s = stage0Loaded[idx]!;
            const pairId = `${s.fx.fixtureId}::${clusterId}`;
            confirmItems.push({
              pairId,
              imageId: s.fx.fixtureId,
              queryLabel: cluster.query,
              kind: cluster.kind,
              imageIndex: idx,
            });
            confirmMeta[pairId] = {
              clusterId,
              clusterLabel: cluster.label,
              query: cluster.query,
              kind: cluster.kind,
              imageId: s.fx.fixtureId,
            };
            expectedPresenceByPairId[pairId] = cluster.presentIn.has(s.fx.fixtureId);
          }
        }
        const cfg: VisionJobConfigPayload = {
          operation: 'confirm',
          provider: 'ollama-systemone',
          modelId: item.modelId,
          runId,
          confirmItems,
          allowFallback: false,
        };
        fd.set('config', JSON.stringify(cfg));
        const stage0Recall = computeStage0NearestNeighborHitRate(
          stage0Loaded.map((s) => ({
            fixtureId: s.fx.fixtureId,
            palette: s.report.globalPalette,
            dHashHex64: s.report.dHashHex64,
            clusterIds: s.fx.entityClusters.map((c) => c.clusterId),
          })),
        );
        descBase = {
          ...item,
          fixtures: stage0Loaded.map((s) => s.fx),
          stage0TopKRecall: stage0Recall,
          expectedPresenceByPairId,
          confirmMeta,
        };
      } else {
        const subset = stage0Loaded.slice(0, item.evalCase.batchSize ?? stage0Loaded.length);
        const imageIds: string[] = [];
        const imageLabels: string[] = [];
        for (let idx = 0; idx < subset.length; idx += 1) {
          const s = subset[idx]!;
          const label = `[IMG_${idx + 1}]`;
          const thumb = await renderLabeledComparisonThumb(s.mid1024, label, 512);
          imageIds.push(s.fx.fixtureId);
          imageLabels.push(label);
          fd.append(
            'images',
            new File([thumb], `${s.fx.fixtureId}_labeled.webp`, {
              type: thumb.type || 'image/webp',
            }),
          );
        }
        const cfg: VisionJobConfigPayload = {
          operation: 'compare',
          provider: 'ollama-chat',
          modelId: item.modelId,
          runId,
          imageIds,
          imageLabels,
          promptTemplate,
          promptVersion: HARVEST_PROMPT_VERSION,
          seed: item.seed,
          allowFallback: false,
        };
        fd.set('config', JSON.stringify(cfg));
        const stage0Recall = computeStage0NearestNeighborHitRate(
          subset.map((s) => ({
            fixtureId: s.fx.fixtureId,
            palette: s.report.globalPalette,
            dHashHex64: s.report.dHashHex64,
            clusterIds: s.fx.entityClusters.map((c) => c.clusterId),
          })),
        );
        descBase = {
          ...item,
          fixtures: subset.map((s) => s.fx),
          stage0TopKRecall: stage0Recall,
        };
      }

      const enqueueRes = await fetch('/api/vision/jobs', { method: 'POST', body: fd });
      if (!enqueueRes.ok) {
        const errText = await enqueueRes.text().catch(() => '');
        trials.push(
          makeSkippedOrErrorTrial(
            runId,
            { jobId: 'enqueue-failed', ...item },
            'error',
            `HTTP ${enqueueRes.status} enqueueing vision job: ${errText.slice(0, 160)}`,
          ),
        );
        continue;
      }
      const accepted = (await enqueueRes.json()) as { readonly jobId: string };
      pendingJobs.push({ jobId: accepted.jobId, ...descBase });
    } catch (err) {
      trials.push(
        makeSkippedOrErrorTrial(
          runId,
          { jobId: 'enqueue-error', ...item },
          'error',
          err instanceof Error ? err.message : String(err),
        ),
      );
    }
  }

  // Poll queue + jobs until every enqueued job reaches a terminal state
  const remaining = new Map(pendingJobs.map((j) => [j.jobId, j]));
  while (remaining.size > 0) {
    const queueSnap = await pollQueueSnapshot();
    if (queueSnap) callbacks.onQueueSnapshot(queueSnap);

    for (const [jobId, desc] of [...remaining.entries()]) {
      try {
        const res = await fetch(`/api/vision/jobs/${encodeURIComponent(jobId)}`);
        if (!res.ok) {
          if (res.status === 404) {
            trials.push(
              makeSkippedOrErrorTrial(
                runId,
                desc,
                'error',
                'Vision job disappeared before collection.',
              ),
            );
            remaining.delete(jobId);
          }
          continue;
        }
        const env = (await res.json()) as VisionJobResponseEnvelope;
        const phase = env.summary.phase;
        if (phase === 'completed' || phase === 'failed' || phase === 'cancelled') {
          const injection = await measureTrialColor(desc, env);
          const scoredTrial = scoreTerminalEnvelope(
            runId,
            desc,
            env,
            minScore,
            requireSchemaValid,
            injection,
          );
          trials.push(scoredTrial);
          remaining.delete(jobId);
          const updated = updateRun(remaining.size > 0 ? 'running' : 'completed');
          if (params.skipPersist) {
            await acknowledgeVisionJobs([jobId]);
          } else {
            const persisted = await persistRunIncrementally(updated);
            if (persisted) {
              await acknowledgeVisionJobs([jobId]);
            }
          }
        }
      } catch {
        // Retry next poll interval
      }
    }

    callbacks.onProgress({
      completedTrials: trials.length,
      totalTrials: workItems.length,
      currentLabel: queueSnap?.running
        ? `${queueSnap.running.modelId} (${queueSnap.running.phase})`
        : 'Draining vision queue',
      stageLabel: `${remaining.size} job(s) remaining`,
    });

    if (remaining.size > 0) await sleep(650);
  }

  // Batched post-drain System 1 pass: loads d1-omni:2b once across all non-exact sidecar tag pairs
  if (trials.length > 0) {
    callbacks.onProgress({
      completedTrials: trials.length,
      totalTrials: workItems.length,
      currentLabel: 'd1-omni:2b (text-only sidecar equivalence)',
      stageLabel: 'Comparing non-exact sidecar tags via System 1',
    });
    const enriched = await runSemanticSidecarPassForTrials(trials, undefined, {
      minScore,
      requireSchemaValid,
    });
    if (enriched.updatedCount > 0) {
      trials.splice(0, trials.length, ...enriched.trials);
    }
  }

  if (!params.skipPersist) saveActiveRunId(null);
  const finalRun = updateRun('completed');
  if (!params.skipPersist) await persistRunIncrementally(finalRun);
  callbacks.onStatusMessage(`Harvest extraction run finished (${trials.length} trial(s)).`);
  return finalRun;
}

/**
 * Deduplicates the text-only judgements a run needs from System 1 (`d1-omni:2b`) and settles them in
 * batched calls to `POST /api/vision/compare-sidecar`:
 *
 * - non-exact sidecar tag pairs (`sidecar-tag-f1`),
 * - caption-fidelity `attribute` pairs that the lexical shortcut did not satisfy (`caption-fidelity`),
 * - element `identity` pairs (`identity-agreement`).
 *
 * Verdicts are stored in run metadata (`harvestAudit`), the three checks and the composite are
 * recomputed from them, and `status` is re-derived. Exact-string `harvestAudit.sidecarTagF1` and the
 * lexical (provisional) fidelity/identity scores stay recoverable from the stored units.
 */
export async function runSemanticSidecarPassForTrials(
  trials: readonly EvalTrialRecord[],
  modelId?: string,
  options?: {
    readonly minScore?: number;
    readonly requireSchemaValid?: boolean;
  },
): Promise<{
  readonly trials: readonly EvalTrialRecord[];
  readonly updatedCount: number;
  readonly pairCount: number;
  readonly error?: string;
}> {
  if (typeof fetch === 'undefined') {
    return { trials, updatedCount: 0, pairCount: 0 };
  }

  const minScore = options?.minScore ?? 70;
  const requireSchemaValid = options?.requireSchemaValid ?? true;

  const dedupedPairs = new Map<string, SidecarSemanticPairRequest>();
  for (const trial of trials) {
    const audit = trial.harvestAudit;
    if (!audit) continue;
    if (audit.predictedSidecar && audit.groundTruthSidecar) {
      for (const pair of collectNonExactSidecarPairs(
        audit.predictedSidecar,
        audit.groundTruthSidecar,
      )) {
        if (!dedupedPairs.has(pair.pairId)) dedupedPairs.set(pair.pairId, pair);
      }
    }
    for (const pair of collectFidelityPairs(audit.fidelityUnits ?? [], audit.identityUnits ?? [])) {
      if (!dedupedPairs.has(pair.pairId)) dedupedPairs.set(pair.pairId, pair);
    }
  }

  const pairList = [...dedupedPairs.values()];
  const outcomeByPairId = new Map<string, SidecarSemanticPairOutcome>();
  const verdictByPairId = new Map<
    string,
    { readonly equivalent: boolean; readonly confidence: number }
  >();
  let usedModelId = modelId?.trim() || 'd1-omni:2b';

  // The route rejects more than `MAX_SIDECAR_PAIRS_PER_REQUEST` pairs, so large runs are chunked.
  for (let start = 0; start < pairList.length; start += MAX_SIDECAR_PAIRS_PER_REQUEST) {
    const chunk = pairList.slice(start, start + MAX_SIDECAR_PAIRS_PER_REQUEST);
    try {
      const res = await fetch('/api/vision/compare-sidecar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          ...(modelId?.trim() ? { modelId: modelId.trim() } : {}),
          pairs: chunk,
        }),
      });
      if (!res.ok) {
        return {
          trials,
          updatedCount: 0,
          pairCount: pairList.length,
          error: `HTTP ${res.status} from /api/vision/compare-sidecar`,
        };
      }
      const result = (await res.json()) as SidecarTagComparisonResult;
      usedModelId = result.modelId || usedModelId;
      for (const outcome of result.outcomes) {
        // Equivalence is decided by a fixed confidence threshold rather than the model's own
        // boolean, so borderline verdicts are reproducible and re-scorable from stored metadata.
        const equivalent =
          outcome.confidence !== null
            ? outcome.confidence >= SIDECAR_EQUIVALENCE_THRESHOLD
            : outcome.equivalent;
        outcomeByPairId.set(outcome.pairId, { ...outcome, equivalent });
        if (typeof equivalent === 'boolean') {
          verdictByPairId.set(outcome.pairId, {
            equivalent,
            confidence: outcome.confidence ?? (equivalent ? 1 : 0),
          });
        }
      }
    } catch (err) {
      return {
        trials,
        updatedCount: 0,
        pairCount: pairList.length,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  let updatedCount = 0;
  const updatedTrials = trials.map((trial) => {
    const audit = trial.harvestAudit;
    if (!audit) return trial;

    const hasSidecar = Boolean(audit.predictedSidecar && audit.groundTruthSidecar);
    const trialMatches: SidecarSemanticPairOutcome[] = [];
    let semanticF1: number | null = null;
    if (hasSidecar && audit.predictedSidecar && audit.groundTruthSidecar) {
      for (const pair of collectNonExactSidecarPairs(
        audit.predictedSidecar,
        audit.groundTruthSidecar,
      )) {
        const outcome = outcomeByPairId.get(pair.pairId);
        if (outcome) trialMatches.push(outcome);
      }
      semanticF1 = computeSemanticSidecarTagF1(
        audit.predictedSidecar,
        audit.groundTruthSidecar,
        verdictByPairId,
      );
    }
    const fidelity =
      audit.fidelityUnits && audit.fidelityUnits.length > 0
        ? resolveFidelity(audit.fidelityUnits, verdictByPairId)
        : null;
    const identity =
      audit.identityUnits && audit.identityUnits.length > 0
        ? resolveIdentity(audit.identityUnits, verdictByPairId)
        : null;
    if (semanticF1 === null && !fidelity && !identity) return trial;
    updatedCount += 1;

    const exactLabel = audit.sidecarTagF1 !== null ? audit.sidecarTagF1.toFixed(2) : '—';
    const nextBreakdown = trial.scoreBreakdown?.map((chk) => {
      if (chk.id === 'sidecar-tag-f1' && semanticF1 !== null) {
        return {
          ...chk,
          earned: Number((chk.max * semanticF1).toFixed(2)),
          passed: semanticF1 >= 0.5,
          reason: `Macro-averaged 6-field sidecar F1=${semanticF1.toFixed(2)} (exact=${exactLabel}; System 1 ${usedModelId} equivalence at confidence ≥ ${SIDECAR_EQUIVALENCE_THRESHOLD}).`,
        };
      }
      if (chk.id === 'caption-fidelity' && fidelity && fidelity.score !== null) {
        return buildCaptionFidelityCheck(
          fidelity.results,
          fidelity.score,
          audit.mustMentionStatus === 'draft',
        );
      }
      if (chk.id === 'identity-agreement' && identity && identity.score !== null) {
        return buildIdentityAgreementCheck(identity.results, identity.score);
      }
      return chk;
    });

    let nextComposite = trial.compositeScore;
    if (nextBreakdown && nextBreakdown.length > 0) {
      const totalEarned = nextBreakdown.reduce((sum, chk) => sum + chk.earned, 0);
      const totalMax = nextBreakdown.reduce((sum, chk) => sum + chk.max, 0);
      if (totalMax > 0) {
        nextComposite = Number(
          Math.max(0, Math.min(100, (totalEarned / totalMax) * 100)).toFixed(2),
        );
      }
    }

    const nextStatus: EvalTrialRecord['status'] =
      trial.status === 'error' || trial.status === 'skipped' || trial.status === 'cancelled'
        ? trial.status
        : nextComposite >= minScore && (!requireSchemaValid || audit.schemaValid)
          ? 'passed'
          : 'failed';

    return {
      ...trial,
      status: nextStatus,
      compositeScore: nextComposite,
      ...(nextBreakdown ? { scoreBreakdown: nextBreakdown } : {}),
      harvestAudit: {
        ...audit,
        ...(hasSidecar
          ? {
              semanticSidecarTagF1: semanticF1 !== null ? Number(semanticF1.toFixed(4)) : null,
              sidecarSemanticMatches: trialMatches,
              sidecarSemanticModelId: usedModelId,
              sidecarSemanticThreshold: SIDECAR_EQUIVALENCE_THRESHOLD,
            }
          : {}),
        ...(fidelity
          ? {
              fidelityUnits: fidelity.results,
              fidelityScore: fidelity.score !== null ? Number(fidelity.score.toFixed(4)) : null,
            }
          : {}),
        ...(identity
          ? {
              identityUnits: identity.results,
              identityScore: identity.score !== null ? Number(identity.score.toFixed(4)) : null,
            }
          : {}),
      },
    };
  });

  return {
    trials: updatedTrials,
    updatedCount,
    pairCount: pairList.length,
  };
}
