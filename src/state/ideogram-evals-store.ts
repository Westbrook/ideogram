/**
 * Signal-backed reactive state store and batch runner for the `/evals` workbench.
 * Executes real non-deterministic LLM tool calls (Ollama `qwen4:latest`, ComfyUI `Ideogram46MagicPrompt`),
 * renders Before & After images via local ComfyUI (`POST /api/generate` + `/api/jobs/:id`),
 * audits output PNGs (`POST /api/evals/audit`), and checkpoints results to `evals-results/`.
 *
 * Strictly SSR-safe: never touches `window`, `document`, or `indexedDB` at module evaluation.
 */
import { Signal } from 'signal-polyfill';
import type {
  ClientSubmissionPhase,
  EvalCreateJobRequest,
  EvalGpuState,
  EvalQueueSnapshotResponse,
  EvalQueueSseEvent,
  EvalRunInputBundle,
  EvalStagedBlobRole,
  EvalStagedFixtureAsset,
  QueueJobSummary,
  StagingPreflightItem,
  StagingPreflightResponse,
} from '../evals/eval-queue-types.js';
import { parseIdeogramFormData } from '../form/ideogram-form-codec.js';
import { encodeNormalizedPng8Plate, runStage0PixelPass } from '../harvest/stage0-pixel-pass.js';
import type {
  HarvestFixturesApiResponse,
  MultiRefManifest,
  MultiRefManifestCase,
  ReferenceFidelityManifest,
  ReferenceFidelityManifestCase,
  VisionQueueSnapshot,
  VisionStatusResponse,
} from '../schema/harvest-types.js';
import type {
  DiffusionBearModelsStatus,
  GenerationJobStatusResponse,
  IdeogramBBox,
  IdeogramFormDraft,
  IdeogramTextToImageCaption,
} from '../schema/ideogram-types.js';
import {
  compileAndValidateFormDraft,
  validateCaptionPayload,
} from '../schema/ideogram-validator.js';
import type {
  MagicElementResult,
  OllamaServiceStatus,
  PromptExpansionResult,
  PromptNormalizationResult,
} from '../server/ollama-client.js';
import {
  CANONICAL_SEED_BANK,
  computeTrialCacheKey,
  DEFAULT_EVAL_SUCCESS_CRITERIA,
  EVAL_RUN_PRESETS,
  type EvalBatchMode,
  type EvalCaseSpec,
  type EvalPixelAuditMetrics,
  type EvalRunConfig,
  type EvalRunPresetId,
  type EvalRunRecord,
  type EvalScoreCheck,
  type EvalSeedPolicy,
  type EvalStimulusMode,
  type EvalStrategySpec,
  type EvalStrategySummary,
  type EvalSuccessCriteria,
  type EvalSuiteBaseline,
  type EvalSuiteSpec,
  type EvalTrackKind,
  type EvalTrialRecord,
  SEEDED_EVAL_SUITES,
  summarizeEvalTrials,
  syncHarvestSuitesWithFixtures,
} from './eval-metrics.js';
import {
  pollQueueSnapshot,
  runHarvestExtractionSuite,
  runSemanticSidecarPassForTrials,
} from './harvest-eval-runner.js';
import { createFocusedPhotoStudioDraft } from './ideogram-presets.js';
import {
  analyzePromptCoherency,
  buildRemovedElementRecord,
  createLedgerFromDraft,
} from './prompt-coherency.js';
import {
  attachLiftAcrossTrials,
  type ExplicitReferenceWorkItem,
  extractTimedOutRenderJobId,
  rescoreReferenceFidelityRun,
  runReferenceFidelitySuite,
} from './reference-fidelity-eval-runner.js';
import {
  buildReferenceFidelitySuiteSpec,
  REFERENCE_FIDELITY_SUITE_ID,
  type ReferenceFidelityArmId,
} from './reference-fidelity-eval-suite.js';
import {
  buildHarvestClusteringSuiteSpec,
  HARVEST_CLUSTERING_SUITE_ID,
  type HarvestClusteringManifest,
  type HarvestClusteringManifestSet,
  type HarvestClusteringValidationIssue,
} from './harvest-clustering-eval-suite.js';
import {
  buildMultiRefSuiteSpec,
  MULTI_REF_SUITE_ID,
} from './reference-multi-fidelity-eval-suite.js';
import { runSeedMergeEvalSuite } from './seed-merge-eval-runner.js';

export interface IdeogramEvalsBootstrap {
  readonly modelsStatus?: DiffusionBearModelsStatus;
  readonly ollamaStatus?: OllamaServiceStatus;
  readonly visionStatus?: VisionStatusResponse | null;
  readonly initialRuns?: readonly EvalRunRecord[];
  readonly initialBaselines?: Readonly<Record<string, EvalSuiteBaseline>>;
  readonly evalQueueSupported?: boolean;
  readonly initialQueue?: EvalQueueSnapshotResponse | null;
}

export interface EvalRunnerProgress {
  readonly phase: 'idle' | 'running' | 'paused';
  readonly completedTrials: number;
  readonly totalTrials: number;
  readonly cacheHits: number;
  readonly currentLabel: string;
  readonly stageLabel: string;
  readonly startedAtMs: number;
}

export interface IdeogramEvalsSnapshot {
  readonly suites: readonly EvalSuiteSpec[];
  readonly trackFilter: 'all' | EvalTrackKind;
  readonly selectedSuiteId: string;
  readonly stimulusFilter: 'all' | EvalStimulusMode;
  readonly searchQuery: string;
  readonly config: EvalRunConfig;
  readonly modelsStatus: DiffusionBearModelsStatus | null;
  readonly ollamaStatus: OllamaServiceStatus | null;
  readonly visionStatus: VisionStatusResponse | null;
  readonly visionQueueSnapshot: VisionQueueSnapshot | null;
  readonly fixturesResponse: HarvestFixturesApiResponse | null;
  readonly referenceManifestCases: readonly ReferenceFidelityManifestCase[];
  readonly multiRefManifestCases: readonly MultiRefManifestCase[];
  readonly clusteringManifestSets: readonly HarvestClusteringManifestSet[];
  readonly clusteringValidationIssues: readonly HarvestClusteringValidationIssue[];
  readonly matchedBlobCount: number;
  readonly customVisionModelId: string;
  readonly promptOverrides: Readonly<Record<string, string>>;
  readonly runs: readonly EvalRunRecord[];
  readonly selectedRunId: string | null;
  readonly baselines: Readonly<Record<string, EvalSuiteBaseline>>;
  readonly activeRun: EvalRunRecord | null;
  readonly activeSummaries: readonly EvalStrategySummary[];
  readonly filteredCases: readonly EvalCaseSpec[];
  readonly runnerProgress: EvalRunnerProgress;
  readonly inspectedKey: string | null;
  readonly generatingTrialId: string | null;
  readonly retryingTrialId: string | null;
  readonly runningSidecarCheck: boolean;
  readonly statusMessage: string | null;
  readonly evalQueueSupported: boolean;
  readonly queueSeq: number;
  readonly queueGpuState: EvalGpuState;
  readonly queueActiveRouteTags: readonly string[];
  readonly queueJobs: readonly QueueJobSummary[];
  readonly followLiveRun: boolean;
  readonly clientSubmissionPhase: ClientSubmissionPhase;
  readonly clientSubmissionMessage: string;
  readonly clientSubmissionProgress: number;
}

interface ScheduledTrialWork {
  readonly suite: EvalSuiteSpec;
  readonly evalCase: EvalCaseSpec;
  readonly strategy: EvalStrategySpec;
  readonly trialIndex: number;
  readonly seed: number;
}

const DEFAULT_CONFIG: EvalRunConfig = Object.freeze({
  presetId: 'smoke',
  trialsN: 1,
  targetK: 1,
  seedPolicy: 'canonical-bank',
  batchMode: 'vram-two-phase',
  megapixelTier: '1mp',
  criteria: DEFAULT_EVAL_SUCCESS_CRITERIA,
});

function draftFromPromptJson(rawJson: string): IdeogramFormDraft {
  const fd = new FormData();
  fd.set('prompt_json', rawJson);
  const parsed = parseIdeogramFormData(fd);
  return parsed.draft;
}

async function fetchImageAsBase64(imageUrl: string): Promise<string | null> {
  if (typeof fetch === 'undefined') return null;
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    let binary = '';
    for (let i = 0; i < buf.length; i += 1) {
      binary += String.fromCharCode(buf[i] ?? 0);
    }
    return btoa(binary);
  } catch {
    return null;
  }
}

export class IdeogramEvalsStore {
  readonly #suites = new Signal.State<readonly EvalSuiteSpec[]>(SEEDED_EVAL_SUITES);
  readonly #trackFilter = new Signal.State<'all' | EvalTrackKind>('all');
  readonly #selectedSuiteId = new Signal.State<string>('all');
  readonly #stimulusFilter = new Signal.State<'all' | EvalStimulusMode>('all');
  readonly #searchQuery = new Signal.State<string>('');
  readonly #config = new Signal.State<EvalRunConfig>(DEFAULT_CONFIG);
  readonly #modelsStatus = new Signal.State<DiffusionBearModelsStatus | null>(null);
  readonly #ollamaStatus = new Signal.State<OllamaServiceStatus | null>(null);
  readonly #visionStatus = new Signal.State<VisionStatusResponse | null>(null);
  readonly #visionQueueSnapshot = new Signal.State<VisionQueueSnapshot | null>(null);
  readonly #fixturesResponse = new Signal.State<HarvestFixturesApiResponse | null>(null);
  readonly #referenceManifestCases = new Signal.State<readonly ReferenceFidelityManifestCase[]>([]);
  readonly #multiRefManifestCases = new Signal.State<readonly MultiRefManifestCase[]>([]);
  readonly #clusteringManifestSets = new Signal.State<readonly HarvestClusteringManifestSet[]>([]);
  readonly #clusteringValidationIssues = new Signal.State<
    readonly HarvestClusteringValidationIssue[]
  >([]);
  readonly #matchedBlobCount = new Signal.State<number>(0);
  readonly #customVisionModelId = new Signal.State<string>('');
  readonly #promptOverrides = new Signal.State<Readonly<Record<string, string>>>({});
  readonly #runs = new Signal.State<readonly EvalRunRecord[]>([]);
  readonly #selectedRunId = new Signal.State<string | null>(null);
  readonly #baselines = new Signal.State<Readonly<Record<string, EvalSuiteBaseline>>>({});
  readonly #runnerProgress = new Signal.State<EvalRunnerProgress>({
    phase: 'idle',
    completedTrials: 0,
    totalTrials: 0,
    cacheHits: 0,
    currentLabel: '',
    stageLabel: '',
    startedAtMs: 0,
  });
  readonly #inspectedKey = new Signal.State<string | null>(null);
  readonly #generatingTrialId = new Signal.State<string | null>(null);
  readonly #retryingTrialId = new Signal.State<string | null>(null);
  readonly #runningSidecarCheck = new Signal.State<boolean>(false);
  readonly #statusMessage = new Signal.State<string | null>(null);
  readonly #evalQueueSupported = new Signal.State<boolean>(true);
  readonly #queueSeq = new Signal.State<number>(0);
  readonly #queueGpuState = new Signal.State<EvalGpuState>('idle');
  readonly #queueActiveRouteTags = new Signal.State<readonly string[]>([]);
  readonly #queueJobs = new Signal.State<readonly QueueJobSummary[]>([]);
  readonly #followLiveRun = new Signal.State<boolean>(true);
  readonly #clientSubmissionPhase = new Signal.State<ClientSubmissionPhase>('idle');
  readonly #clientSubmissionMessage = new Signal.State<string>('');
  readonly #clientSubmissionProgress = new Signal.State<number>(0);

  readonly #trialCache = new Map<string, EvalTrialRecord>();
  readonly #beforeImageCache = new Map<string, string>();
  readonly #droppedBlobsByHash = new Map<string, Blob>();
  readonly #droppedBlobUrlsByHash = new Map<string, string>();
  #pauseRequested = false;
  #cancelRequested = false;
  #eventSource: EventSource | null = null;
  #uploadAbortController: AbortController | null = null;

  readonly filteredCases: Signal.Computed<readonly EvalCaseSpec[]>;
  readonly activeRun: Signal.Computed<EvalRunRecord | null>;
  readonly activeSummaries: Signal.Computed<readonly EvalStrategySummary[]>;
  readonly snapshot: Signal.Computed<IdeogramEvalsSnapshot>;

  constructor(bootstrap?: IdeogramEvalsBootstrap) {
    if (bootstrap?.modelsStatus) this.#modelsStatus.set(bootstrap.modelsStatus);
    if (bootstrap?.ollamaStatus) this.#ollamaStatus.set(bootstrap.ollamaStatus);
    if (bootstrap?.visionStatus !== undefined) this.#visionStatus.set(bootstrap.visionStatus);
    if (bootstrap?.initialRuns && bootstrap.initialRuns.length > 0) {
      this.#runs.set([...bootstrap.initialRuns]);
      this.#selectedRunId.set(bootstrap.initialRuns[0]?.runId ?? null);
    }
    if (bootstrap?.initialBaselines) {
      this.#baselines.set({ ...bootstrap.initialBaselines });
    }
    if (bootstrap?.evalQueueSupported !== undefined) {
      this.#evalQueueSupported.set(bootstrap.evalQueueSupported);
    }
    if (bootstrap?.initialQueue) {
      this.#applyQueueSnapshot(bootstrap.initialQueue);
    }

    this.filteredCases = new Signal.Computed(() => {
      const track = this.#trackFilter.get();
      const suiteId = this.#selectedSuiteId.get();
      const stim = this.#stimulusFilter.get();
      const q = this.#searchQuery.get().trim().toLowerCase();
      const out: EvalCaseSpec[] = [];
      for (const suite of this.#suites.get()) {
        const suiteTrack: EvalTrackKind = suite.trackKind ?? 'generation';
        if (track !== 'all' && suiteTrack !== track) continue;
        if (suiteId !== 'all' && suite.id !== suiteId) continue;
        for (const c of suite.cases) {
          if (stim !== 'all' && !c.strategies.some((s) => s.stimulus === stim)) continue;
          if (q) {
            const haystack =
              `${suite.title} ${c.title} ${c.description} ${c.strategies.map((s) => s.label).join(' ')}`.toLowerCase();
            if (!haystack.includes(q)) continue;
          }
          out.push(c);
        }
      }
      return out;
    });

    this.activeRun = new Signal.Computed(() => {
      const runs = this.#runs.get();
      if (runs.length === 0) return null;
      const sel = this.#selectedRunId.get();
      return runs.find((r) => r.runId === sel) ?? runs[0] ?? null;
    });

    this.activeSummaries = new Signal.Computed(() => {
      const run = this.activeRun.get();
      if (!run) return [];
      return summarizeEvalTrials(
        run.trials,
        run.config.targetK,
        this.#suites.get(),
        this.#baselines.get(),
        run.strategyLabels,
      );
    });

    this.snapshot = new Signal.Computed<IdeogramEvalsSnapshot>(() => ({
      suites: this.#suites.get(),
      trackFilter: this.#trackFilter.get(),
      selectedSuiteId: this.#selectedSuiteId.get(),
      stimulusFilter: this.#stimulusFilter.get(),
      searchQuery: this.#searchQuery.get(),
      config: this.#config.get(),
      modelsStatus: this.#modelsStatus.get(),
      ollamaStatus: this.#ollamaStatus.get(),
      visionStatus: this.#visionStatus.get(),
      visionQueueSnapshot: this.#visionQueueSnapshot.get(),
      fixturesResponse: this.#fixturesResponse.get(),
      referenceManifestCases: this.#referenceManifestCases.get(),
      multiRefManifestCases: this.#multiRefManifestCases.get(),
      clusteringManifestSets: this.#clusteringManifestSets.get(),
      clusteringValidationIssues: this.#clusteringValidationIssues.get(),
      matchedBlobCount: this.#matchedBlobCount.get(),
      customVisionModelId: this.#customVisionModelId.get(),
      promptOverrides: this.#promptOverrides.get(),
      runs: this.#runs.get(),
      selectedRunId: this.#selectedRunId.get(),
      baselines: this.#baselines.get(),
      activeRun: this.activeRun.get(),
      activeSummaries: this.activeSummaries.get(),
      filteredCases: this.filteredCases.get(),
      runnerProgress: this.#runnerProgress.get(),
      inspectedKey: this.#inspectedKey.get(),
      generatingTrialId: this.#generatingTrialId.get(),
      retryingTrialId: this.#retryingTrialId.get(),
      runningSidecarCheck: this.#runningSidecarCheck.get(),
      statusMessage: this.#statusMessage.get(),
      evalQueueSupported: this.#evalQueueSupported.get(),
      queueSeq: this.#queueSeq.get(),
      queueGpuState: this.#queueGpuState.get(),
      queueActiveRouteTags: this.#queueActiveRouteTags.get(),
      queueJobs: this.#queueJobs.get(),
      followLiveRun: this.#followLiveRun.get(),
      clientSubmissionPhase: this.#clientSubmissionPhase.get(),
      clientSubmissionMessage: this.#clientSubmissionMessage.get(),
      clientSubmissionProgress: this.#clientSubmissionProgress.get(),
    }));
  }

  #applyQueueSnapshot(snapshot: EvalQueueSnapshotResponse): void {
    this.#evalQueueSupported.set(snapshot.evalQueueSupported);
    this.#queueSeq.set(snapshot.seq);
    this.#queueGpuState.set(snapshot.gpuState);
    this.#queueActiveRouteTags.set(snapshot.activeRouteTags);
    this.#queueJobs.set(snapshot.jobs);
  }

  #upsertRunRecord(run: EvalRunRecord): void {
    const current = this.#runs.get();
    const idx = current.findIndex((r) => r.runId === run.runId);
    const next = idx >= 0 ? current.map((r, i) => (i === idx ? run : r)) : [run, ...current];
    this.#runs.set(next);
    if (this.#followLiveRun.get() && (run.status === 'running' || run.status === 'queued')) {
      this.#selectedRunId.set(run.runId);
    }
  }

  #handleSseEvent(event: EvalQueueSseEvent): void {
    if (event.seq > this.#queueSeq.get()) {
      this.#queueSeq.set(event.seq);
    }
    if (event.type === 'resync_required') {
      void this.refreshQueueSnapshot();
      void this.refreshRunsFromDisk();
      return;
    }
    if (event.type === 'queue_updated') {
      this.#queueGpuState.set(event.gpuState);
      this.#queueActiveRouteTags.set(event.activeRouteTags);
      this.#queueJobs.set(event.jobs);
      return;
    }
    if (event.type === 'job_progress') {
      const jobs = this.#queueJobs.get();
      const idx = jobs.findIndex((j) => j.jobId === event.job.jobId);
      const next =
        idx >= 0 ? jobs.map((j, i) => (i === idx ? event.job : j)) : [...jobs, event.job];
      this.#queueJobs.set(next);
      return;
    }
    if (event.type === 'trial_checkpointed') {
      const runs = this.#runs.get();
      const idx = runs.findIndex((r) => r.runId === event.runId);
      if (idx < 0) return;
      const run = runs[idx]!;
      const tIdx = run.trials.findIndex((t) => t.id === event.trial.id);
      const trials =
        tIdx >= 0
          ? run.trials.map((t, i) => (i === tIdx ? event.trial : t))
          : [...run.trials, event.trial];
      const updatedRun: EvalRunRecord = {
        ...run,
        trials,
        ...(event.inputsState ? { inputsState: event.inputsState } : {}),
      };
      this.#upsertRunRecord(updatedRun);
      return;
    }
    if (event.type === 'run_updated') {
      this.#upsertRunRecord(event.run);
    }
  }

  async refreshQueueSnapshot(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    try {
      const res = await fetch('/api/evals/queue', { headers: { Accept: 'application/json' } });
      if (!res.ok) return;
      const data = (await res.json()) as EvalQueueSnapshotResponse;
      if (data && typeof data.evalQueueSupported === 'boolean') {
        this.#applyQueueSnapshot(data);
      }
    } catch {
      // Ignore transient network errors during poll/resync
    }
  }

  async refreshRunsFromDisk(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    try {
      const res = await fetch('/api/evals/runs', { headers: { Accept: 'application/json' } });
      if (!res.ok) return;
      const data = (await res.json()) as {
        readonly runs?: readonly EvalRunRecord[];
        readonly baselines?: Readonly<Record<string, EvalSuiteBaseline>>;
      };
      if (Array.isArray(data.runs)) {
        this.#runs.set([...data.runs]);
      }
      if (data.baselines) {
        this.#baselines.set({ ...data.baselines });
      }
    } catch {
      // Ignore transient network errors during resync
    }
  }

  /**
   * Opens one multiplexed SSE connection (`/api/evals/events`) in browser contexts when
   * local server queueing is supported. Safe no-op during Node SSR or unit tests.
   */
  connectLiveQueue(): void {
    if (typeof EventSource === 'undefined' || !this.#evalQueueSupported.get()) return;
    if (this.#eventSource) return;

    const since = this.#queueSeq.get();
    const url = since > 0 ? `/api/evals/events?sinceSeq=${since}` : '/api/evals/events';
    const es = new EventSource(url);
    this.#eventSource = es;

    const onEvent = (raw: Event): void => {
      const msg = raw as MessageEvent<string>;
      if (!msg.data) return;
      try {
        const parsed = JSON.parse(msg.data) as EvalQueueSseEvent;
        if (parsed && typeof parsed.type === 'string') {
          this.#handleSseEvent(parsed);
        }
      } catch {
        // Ignore malformed frame
      }
    };

    for (const type of [
      'queue_updated',
      'job_progress',
      'trial_checkpointed',
      'run_updated',
      'resync_required',
    ] as const) {
      es.addEventListener(type, onEvent);
    }

    es.onerror = () => {
      // EventSource automatically reconnects with Last-Event-ID.
    };
  }

  disconnectLiveQueue(): void {
    if (this.#eventSource) {
      this.#eventSource.close();
      this.#eventSource = null;
    }
  }

  setFollowLiveRun(checked: boolean): void {
    this.#followLiveRun.set(checked);
    if (checked) {
      const jobs = this.#queueJobs.get();
      const target =
        jobs.find((j) => j.status === 'running') ??
        jobs.find((j) => j.status === 'paused') ??
        jobs.find((j) => j.status === 'queued');
      if (target) {
        this.#selectedRunId.set(target.runId);
      }
    }
  }

  inspectQueueRun(runId: string): void {
    this.#selectedRunId.set(runId);
    const isActive = this.#queueJobs
      .get()
      .some((j) => j.runId === runId && (j.status === 'running' || j.status === 'queued'));
    this.#followLiveRun.set(isActive);
  }

  abortClientUpload(): void {
    this.#uploadAbortController?.abort();
    this.#uploadAbortController = null;
    this.#clientSubmissionPhase.set('idle');
    this.#clientSubmissionMessage.set('');
    this.#clientSubmissionProgress.set(0);
  }

  async pauseServerJob(jobId: string): Promise<void> {
    try {
      const res = await fetch(`/api/evals/jobs/${encodeURIComponent(jobId)}/pause`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (res.ok) {
        await this.refreshQueueSnapshot();
      }
    } catch {
      // Ignore network error
    }
  }

  async resumeServerJob(jobId: string): Promise<void> {
    try {
      const res = await fetch(`/api/evals/jobs/${encodeURIComponent(jobId)}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (res.ok) {
        await this.refreshQueueSnapshot();
      }
    } catch {
      // Ignore network error
    }
  }

  async cancelServerJob(jobId: string): Promise<void> {
    try {
      const res = await fetch(`/api/evals/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (res.ok) {
        await this.refreshQueueSnapshot();
      }
    } catch {
      // Ignore network error
    }
  }

  /**
   * 3-phase browser input packaging:
   * 1. Encode normalized 8-bit PNG measurement plates & compact WebP vision proxies locally.
   * 2. POST `/api/evals/staging/preflight` to deduplicate by SHA-256 and obtain `uploadSessionId`.
   * 3. PUT raw binary bytes only for missing hashes, then return the committed manifest metadata.
   */
  async packageAndStageInputs(
    fixtures: readonly {
      readonly fixtureId: string;
      readonly blob: Blob;
      readonly diskFixtureId?: string;
    }[],
    signal: AbortSignal,
  ): Promise<{
    readonly uploadSessionId: string;
    readonly fixturesById: Record<string, EvalStagedFixtureAsset>;
    readonly referencedBlobHashes: readonly string[];
    readonly previewBlobHashes: readonly string[];
    readonly reusedCount: number;
    readonly uploadedCount: number;
  }> {
    this.#clientSubmissionPhase.set('packaging');
    this.#clientSubmissionProgress.set(5);
    this.#clientSubmissionMessage.set(
      `Preparing & uploading inputs (0/${fixtures.length} packaged) — keep this tab open`,
    );

    const items: StagingPreflightItem[] = [];
    const bytesByHash = new Map<string, { role: EvalStagedBlobRole; bytes: Uint8Array }>();
    const fixturesById: Record<string, EvalStagedFixtureAsset> = {};
    const heavyHashes = new Set<string>();
    const previewHashes = new Set<string>();

    for (let i = 0; i < fixtures.length; i += 1) {
      if (signal.aborted) throw new DOMException('Upload aborted.', 'AbortError');
      const fx = fixtures[i]!;
      const pngPlate = await encodeNormalizedPng8Plate(fx.blob, 1024);
      heavyHashes.add(pngPlate.sha256);
      items.push({
        sha256: pngPlate.sha256,
        role: 'measure_png8',
        bytes: pngPlate.pngBytes.byteLength,
        normalizedWidth: pngPlate.width,
        normalizedHeight: pngPlate.height,
      });
      bytesByHash.set(pngPlate.sha256, { role: 'measure_png8', bytes: pngPlate.pngBytes });

      let visionHash: string | undefined;
      let stage0Report: EvalStagedFixtureAsset['stage0Report'];
      try {
        const s0 = await runStage0PixelPass(fx.blob, { maxPaletteColors: 8 });
        stage0Report = s0.report;
        if (s0.mid1024Blob) {
          const webpBytes = new Uint8Array(await s0.mid1024Blob.arrayBuffer());
          const digest = await crypto.subtle.digest('SHA-256', webpBytes);
          visionHash = Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
          previewHashes.add(visionHash);
          items.push({
            sha256: visionHash,
            role: 'vision_webp1024',
            bytes: webpBytes.byteLength,
          });
          bytesByHash.set(visionHash, { role: 'vision_webp1024', bytes: webpBytes });
        }
      } catch {
        // Optional WebP proxy failure does not block measure_png8 staging
      }

      fixturesById[fx.fixtureId] = {
        fixtureId: fx.fixtureId,
        ...(fx.diskFixtureId ? { diskFixtureId: fx.diskFixtureId } : {}),
        measurePng8Sha256: pngPlate.sha256,
        ...(visionHash ? { visionWebp1024Sha256: visionHash } : {}),
        normalizedWidth: pngPlate.width,
        normalizedHeight: pngPlate.height,
        ...(stage0Report ? { stage0Report } : {}),
      };

      this.#clientSubmissionProgress.set(Math.round(((i + 1) / Math.max(1, fixtures.length)) * 45));
    }

    if (items.length === 0) {
      return {
        uploadSessionId: '',
        fixturesById,
        referencedBlobHashes: [],
        previewBlobHashes: [],
        reusedCount: 0,
        uploadedCount: 0,
      };
    }

    this.#clientSubmissionPhase.set('uploading');
    const preflightRes = await fetch('/api/evals/staging/preflight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
      signal,
    });
    if (!preflightRes.ok) {
      throw new Error(`Staging preflight failed (HTTP ${preflightRes.status}).`);
    }
    const preflight = (await preflightRes.json()) as StagingPreflightResponse;
    const missing = preflight.missingHashes;
    const reusedCount = Math.max(0, items.length - missing.length);
    let uploadedCount = 0;

    for (let i = 0; i < missing.length; i += 1) {
      if (signal.aborted) throw new DOMException('Upload aborted.', 'AbortError');
      const sha256 = missing[i]!;
      const payload = bytesByHash.get(sha256);
      if (!payload) continue;
      this.#clientSubmissionMessage.set(
        `Preparing & uploading inputs (${i}/${missing.length} staged, ${reusedCount} reused by SHA-256) — keep this tab open`,
      );
      const mime = payload.role === 'measure_png8' ? 'image/png' : 'image/webp';
      const url = `/api/evals/staging/blobs/${encodeURIComponent(sha256)}?role=${encodeURIComponent(payload.role)}&uploadSessionId=${encodeURIComponent(preflight.uploadSessionId)}`;
      const bodyCopy = new Uint8Array(payload.bytes.byteLength);
      bodyCopy.set(payload.bytes);
      const putRes = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': mime },
        body: bodyCopy,
        signal,
      });
      if (!putRes.ok) {
        throw new Error(`Staging blob upload failed for ${sha256} (HTTP ${putRes.status}).`);
      }
      uploadedCount += 1;
      this.#clientSubmissionProgress.set(
        45 + Math.round(((i + 1) / Math.max(1, missing.length)) * 50),
      );
    }

    return {
      uploadSessionId: preflight.uploadSessionId,
      fixturesById,
      referencedBlobHashes: [...heavyHashes],
      previewBlobHashes: [...previewHashes],
      reusedCount,
      uploadedCount,
    };
  }

  /**
   * Packages any local dropped fixtures via 3-phase SHA-256 staging and enqueues the
   * currently selected suite/filter slice onto the local Node server FIFO queue.
   */
  async enqueueSelectedSuiteOnServer(): Promise<{
    readonly job: QueueJobSummary;
    readonly run: EvalRunRecord;
  } | null> {
    if (!this.#evalQueueSupported.get()) {
      this.#statusMessage.set('Background eval queue requires the local Node server.');
      return null;
    }
    const work = this.#buildWorkQueue();
    if (work.length === 0) {
      this.#statusMessage.set('No evaluation cases match the current filters.');
      return null;
    }

    const abortController = new AbortController();
    this.#uploadAbortController = abortController;
    const cfg = this.#config.get();
    const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const nowIso = new Date().toISOString();

    const uniqueSuites = Array.from(new Map(work.map((w) => [w.suite.id, w.suite])).values());
    const trackKind: EvalTrackKind = uniqueSuites[0]?.trackKind ?? 'generation';
    const strategyLabels: Record<string, string> = {};
    for (const suite of uniqueSuites) {
      for (const c of suite.cases) {
        for (const s of c.strategies) {
          strategyLabels[s.id] = s.label;
          strategyLabels[`${suite.id}::${c.id}::${s.id}`] = s.label;
        }
      }
    }

    try {
      const localFixtures: Array<{ fixtureId: string; blob: Blob }> = [];
      for (const [hash, blob] of this.#droppedBlobsByHash.entries()) {
        localFixtures.push({ fixtureId: hash, blob });
      }
      const staged = await this.packageAndStageInputs(localFixtures, abortController.signal);
      this.#clientSubmissionProgress.set(98);

      const harvestFixtures =
        trackKind === 'harvest-extraction' || trackKind === 'harvest-clustering'
          ? (this.#fixturesResponse.get()?.fixtures ?? [])
          : [];
      const referenceCases =
        trackKind === 'reference-fidelity' ? this.#referenceManifestCases.get() : [];
      const multiRefCases =
        trackKind === 'reference-multi-fidelity' ? this.#multiRefManifestCases.get() : [];
      const clusteringSets =
        trackKind === 'harvest-clustering' ? this.#clusteringManifestSets.get() : [];

      const mergedFixturesById = { ...staged.fixturesById };
      if (trackKind === 'harvest-clustering') {
        for (const set of clusteringSets) {
          for (const fxId of set.fixtureIds) {
            if (!mergedFixturesById[fxId]) {
              mergedFixturesById[fxId] = { fixtureId: fxId, diskFixtureId: fxId };
            }
          }
        }
      }

      const inputBundle: EvalRunInputBundle = {
        version: 1,
        runId,
        trackKind,
        suites: uniqueSuites,
        config: cfg,
        criteria: cfg.criteria ?? DEFAULT_EVAL_SUCCESS_CRITERIA,
        modelLabel: this.#ollamaStatus.get()?.normalizeModel ?? 'local-server',
        strategyLabels,
        promptOverrides: this.#promptOverrides.get(),
        ...(this.#customVisionModelId.get()
          ? { customVisionModelId: this.#customVisionModelId.get() }
          : {}),
        seedsByTrialKey: {},
        referencedBlobHashes: staged.referencedBlobHashes,
        previewBlobHashes: staged.previewBlobHashes,
        fixturesById: mergedFixturesById,
        ...(harvestFixtures.length > 0 ? { harvestFixtures } : {}),
        ...(referenceCases.length > 0 ? { referenceCases } : {}),
        ...(multiRefCases.length > 0 ? { multiRefCases } : {}),
        ...(clusteringSets.length > 0 ? { clusteringSets } : {}),
        createdAt: nowIso,
      };

      const reqBody: EvalCreateJobRequest = {
        kind: 'eval-initial-run',
        ...(staged.uploadSessionId ? { uploadSessionId: staged.uploadSessionId } : {}),
        inputBundle,
      };

      const res = await fetch('/api/evals/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
        signal: abortController.signal,
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(err?.message ?? `Failed to enqueue job (HTTP ${res.status}).`);
      }
      const created = (await res.json()) as {
        readonly seq: number;
        readonly job: QueueJobSummary;
        readonly run: EvalRunRecord;
      };
      this.#upsertRunRecord(created.run);
      this.#selectedRunId.set(created.run.runId);
      this.#followLiveRun.set(true);
      await this.refreshQueueSnapshot();
      this.#statusMessage.set(`Enqueued ${created.run.runId} on server (safe to close tab).`);
      return { job: created.job, run: created.run };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        this.#statusMessage.set('Input upload aborted.');
        return null;
      }
      this.#statusMessage.set(
        error instanceof Error ? error.message : 'Failed to enqueue server eval job.',
      );
      return null;
    } finally {
      if (this.#uploadAbortController === abortController) {
        this.#uploadAbortController = null;
      }
      this.#clientSubmissionPhase.set('idle');
      this.#clientSubmissionMessage.set('');
      this.#clientSubmissionProgress.set(0);
    }
  }

  setTrackFilter(track: 'all' | EvalTrackKind): void {
    this.#trackFilter.set(track);
    const currentSuiteId = this.#selectedSuiteId.get();
    if (currentSuiteId !== 'all' && track !== 'all') {
      const currentSuite = this.#suites.get().find((s) => s.id === currentSuiteId);
      if (currentSuite && (currentSuite.trackKind ?? 'generation') !== track) {
        this.#selectedSuiteId.set('all');
      }
    }
    if (track === 'reference-fidelity') {
      const cfg = this.#config.get();
      if (cfg.presetId !== 'smoke' || cfg.trialsN !== 1 || cfg.targetK !== 1) {
        this.#config.set({
          ...cfg,
          presetId: 'smoke',
          trialsN: 1,
          targetK: 1,
          seedPolicy: 'canonical-bank',
        });
      }
      void this.refreshReferenceManifest();
    } else if (track === 'reference-multi-fidelity') {
      const cfg = this.#config.get();
      if (cfg.presetId !== 'smoke' || cfg.trialsN !== 1 || cfg.targetK !== 1) {
        this.#config.set({
          ...cfg,
          presetId: 'smoke',
          trialsN: 1,
          targetK: 1,
          seedPolicy: 'canonical-bank',
        });
      }
      void this.refreshMultiRefManifest();
    } else if (track === 'harvest-clustering') {
      const cfg = this.#config.get();
      if (cfg.presetId !== 'smoke' || cfg.trialsN !== 1 || cfg.targetK !== 1) {
        this.#config.set({
          ...cfg,
          presetId: 'smoke',
          trialsN: 1,
          targetK: 1,
          seedPolicy: 'canonical-bank',
        });
      }
      void this.refreshClusteringManifest();
    }
  }

  async refreshReferenceManifest(): Promise<readonly ReferenceFidelityManifestCase[]> {
    if (typeof fetch === 'undefined') return this.#referenceManifestCases.get();
    try {
      const res = await fetch('/api/evals/reference-manifest', { cache: 'no-store' });
      if (!res.ok) return this.#referenceManifestCases.get();
      const data = (await res.json()) as ReferenceFidelityManifest;
      const cases = Array.isArray(data.cases) ? data.cases : [];
      this.#referenceManifestCases.set(cases);
      const updatedSuite = buildReferenceFidelitySuiteSpec(cases);
      this.#suites.set(
        this.#suites.get().map((s) => (s.id === REFERENCE_FIDELITY_SUITE_ID ? updatedSuite : s)),
      );
      return cases;
    } catch {
      return this.#referenceManifestCases.get();
    }
  }

  async refreshMultiRefManifest(): Promise<readonly MultiRefManifestCase[]> {
    if (typeof fetch === 'undefined') return this.#multiRefManifestCases.get();
    try {
      const res = await fetch('/api/evals/multi-reference-manifest', { cache: 'no-store' });
      if (!res.ok) return this.#multiRefManifestCases.get();
      const data = (await res.json()) as MultiRefManifest;
      const cases = Array.isArray(data.cases) ? data.cases : [];
      this.#multiRefManifestCases.set(cases);
      const updatedSuite = buildMultiRefSuiteSpec(cases);
      this.#suites.set(
        this.#suites.get().map((s) => (s.id === MULTI_REF_SUITE_ID ? updatedSuite : s)),
      );
      return cases;
    } catch {
      return this.#multiRefManifestCases.get();
    }
  }

  async refreshClusteringManifest(): Promise<readonly HarvestClusteringManifestSet[]> {
    if (typeof fetch === 'undefined') return this.#clusteringManifestSets.get();
    try {
      const res = await fetch('/api/evals/clustering-manifest', { cache: 'no-store' });
      if (!res.ok) return this.#clusteringManifestSets.get();
      const data = (await res.json()) as HarvestClusteringManifest & {
        readonly validationIssues?: readonly HarvestClusteringValidationIssue[];
      };
      const sets = Array.isArray(data.sets) ? data.sets : [];
      const issues = Array.isArray(data.validationIssues) ? data.validationIssues : [];
      this.#clusteringManifestSets.set(sets);
      this.#clusteringValidationIssues.set(issues);
      const updatedSuite = buildHarvestClusteringSuiteSpec(sets);
      this.#suites.set(
        this.#suites.get().map((s) => (s.id === HARVEST_CLUSTERING_SUITE_ID ? updatedSuite : s)),
      );
      return sets;
    } catch {
      return this.#clusteringManifestSets.get();
    }
  }

  async rescoreSelectedReferenceRun(): Promise<EvalRunRecord | null> {
    const active = this.activeRun.get();
    if (!active || this.#runnerProgress.get().phase === 'running') return null;
    if (!active.suiteIds.includes(REFERENCE_FIDELITY_SUITE_ID)) return null;

    this.#runnerProgress.set({
      phase: 'running',
      completedTrials: 0,
      totalTrials: active.trials.length,
      cacheHits: 0,
      currentLabel: `Re-scoring ${active.runId}…`,
      stageLabel: 'Wave 5/5 (OKLab + d1-omni:2b): Re-probing persisted artifacts',
      startedAtMs: Date.now(),
    });
    try {
      const rescored = await rescoreReferenceFidelityRun({
        run: active,
        allSuites: this.#suites.get(),
        baselines: this.#baselines.get(),
        onProgress: (label) => {
          this.#runnerProgress.set({
            ...this.#runnerProgress.get(),
            currentLabel: label,
          });
        },
      });
      const diskResult = await this.#persistRunToServer(rescored);
      const persisted: EvalRunRecord = {
        ...rescored,
        persistedToDisk: diskResult.persistedToDisk,
        ...(diskResult.diskPath ? { diskPath: diskResult.diskPath } : {}),
      };
      this.#runs.set(this.#runs.get().map((r) => (r.runId === persisted.runId ? persisted : r)));
      this.#statusMessage.set('Re-scored Reference Fidelity run from persisted artifacts.');
      return persisted;
    } finally {
      this.#runnerProgress.set({
        phase: 'idle',
        completedTrials: 0,
        totalTrials: 0,
        cacheHits: 0,
        currentLabel: '',
        stageLabel: '',
        startedAtMs: 0,
      });
    }
  }

  setSelectedSuite(suiteId: string): void {
    this.#selectedSuiteId.set(suiteId);
  }

  setStimulusFilter(filter: 'all' | EvalStimulusMode): void {
    this.#stimulusFilter.set(filter);
  }

  setSearchQuery(query: string): void {
    this.#searchQuery.set(query);
  }

  setSelectedRun(runId: string): void {
    this.#selectedRunId.set(runId);
    const isActive = this.#queueJobs
      .get()
      .some((j) => j.runId === runId && (j.status === 'running' || j.status === 'queued'));
    this.#followLiveRun.set(isActive);
  }

  setInspectedKey(key: string | null): void {
    this.#inspectedKey.set(key);
  }

  setModelsStatus(status: DiffusionBearModelsStatus): void {
    this.#modelsStatus.set(status);
  }

  setOllamaStatus(status: OllamaServiceStatus): void {
    this.#ollamaStatus.set(status);
  }

  setVisionStatus(status: VisionStatusResponse | null): void {
    this.#visionStatus.set(status);
  }

  setVisionQueueSnapshot(snapshot: VisionQueueSnapshot | null): void {
    this.#visionQueueSnapshot.set(snapshot);
  }

  #applyFixturesResponse(response: HarvestFixturesApiResponse | null): void {
    this.#fixturesResponse.set(response);
    if (!response || response.fixtures.length === 0) return;
    const refs = response.fixtures.map((fx) => ({
      fixtureId: fx.fixtureId,
      hasTextBoxes: fx.groundTruthBoxes.some((box) => box.type === 'text'),
    }));
    this.#suites.set(syncHarvestSuitesWithFixtures(this.#suites.get(), refs));
  }

  setFixturesResponse(response: HarvestFixturesApiResponse | null): void {
    this.#applyFixturesResponse(response);
  }

  async refreshFixtures(): Promise<HarvestFixturesApiResponse | null> {
    if (typeof fetch === 'undefined') return this.#fixturesResponse.get();
    try {
      const res = await fetch('/api/evals/harvest-fixtures', { cache: 'no-store' });
      if (!res.ok) return this.#fixturesResponse.get();
      const data = (await res.json()) as HarvestFixturesApiResponse;
      this.#applyFixturesResponse(data);
      return data;
    } catch {
      return this.#fixturesResponse.get();
    }
  }

  setCustomVisionModelId(modelId: string): void {
    this.#customVisionModelId.set(modelId);
  }

  setPromptOverride(caseId: string, strategyId: string, template: string): void {
    const key = `${caseId}::${strategyId}`;
    const next = { ...this.#promptOverrides.get() };
    if (template.trim().length === 0) delete next[key];
    else next[key] = template;
    this.#promptOverrides.set(next);
  }

  async attachFixtureFiles(files: FileList | readonly File[]): Promise<number> {
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      this.#statusMessage.set('SHA-256 hashing unavailable in this environment.');
      return 0;
    }
    const manifestHashes = new Set(
      (this.#fixturesResponse.get()?.fixtures ?? []).map((f) => f.contentHash.toLowerCase()),
    );
    let newlyMatched = 0;
    for (const file of Array.from(files)) {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      const hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      if (manifestHashes.size === 0 || manifestHashes.has(hex)) {
        this.#droppedBlobsByHash.set(hex, file);
        newlyMatched += 1;
      }
    }
    this.#matchedBlobCount.set(this.#droppedBlobsByHash.size);
    this.#statusMessage.set(
      newlyMatched > 0
        ? `Attached ${newlyMatched} fixture image(s) by SHA-256 (${this.#droppedBlobsByHash.size} total bound).`
        : 'No dropped file matched the manifest SHA-256 hashes.',
    );
    return newlyMatched;
  }

  getFixturePreview(fixtureId: string): {
    readonly fixtureImageUrl: string | null;
    readonly aspectRatio: string | null;
  } {
    const entry = this.#fixturesResponse.get()?.fixtures.find((f) => f.fixtureId === fixtureId);
    if (!entry) return { fixtureImageUrl: null, aspectRatio: null };

    const aspectRatio =
      entry.normalizedWidth > 0 && entry.normalizedHeight > 0
        ? `${entry.normalizedWidth} / ${entry.normalizedHeight}`
        : null;

    const hashKey = entry.contentHash.toLowerCase();
    const droppedBlob = this.#droppedBlobsByHash.get(hashKey);
    if (droppedBlob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      let url = this.#droppedBlobUrlsByHash.get(hashKey);
      if (!url) {
        url = URL.createObjectURL(droppedBlob);
        this.#droppedBlobUrlsByHash.set(hashKey, url);
      }
      return { fixtureImageUrl: url, aspectRatio };
    }

    if (entry.availableOnDisk) {
      return {
        fixtureImageUrl: `/api/evals/harvest-fixtures/${encodeURIComponent(entry.fixtureId)}/file`,
        aspectRatio,
      };
    }

    return { fixtureImageUrl: null, aspectRatio };
  }

  async refreshVisionQueue(): Promise<VisionQueueSnapshot | null> {
    if (typeof fetch === 'undefined') return null;
    const snap = await pollQueueSnapshot();
    if (snap) this.#visionQueueSnapshot.set(snap);
    return snap;
  }

  async cancelVisionJob(jobId: string): Promise<boolean> {
    if (typeof fetch === 'undefined') return false;
    try {
      const res = await fetch(`/api/vision/jobs/${encodeURIComponent(jobId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        this.#statusMessage.set(`Cancelled vision job ${jobId}.`);
        await this.refreshVisionQueue();
        return true;
      }
      this.#statusMessage.set(`Could not cancel job ${jobId} (HTTP ${res.status}).`);
      return false;
    } catch {
      this.#statusMessage.set(`Network error cancelling job ${jobId}.`);
      return false;
    }
  }

  async reattachActiveHarvestRun(): Promise<void> {
    const snap = await this.refreshVisionQueue();
    if (!snap) return;
    const activeRunId = snap.running?.runId ?? snap.pending[0]?.runId;
    if (!activeRunId) return;
    const matching =
      (snap.running?.runId === activeRunId ? 1 : 0) +
      snap.pending.filter((j) => j.runId === activeRunId).length;
    if (matching > 0) {
      this.#selectedRunId.set(activeRunId);
      this.#statusMessage.set(
        `Reattached to active harvest run ${activeRunId} (${matching} job(s) remaining in queue).`,
      );
    }
  }

  updateCriteria(patch: Partial<EvalSuccessCriteria>): void {
    const current = this.#config.get();
    const nextCriteria: EvalSuccessCriteria = {
      ...(current.criteria ?? DEFAULT_EVAL_SUCCESS_CRITERIA),
      ...patch,
    };
    this.#config.set({
      ...current,
      criteria: nextCriteria,
    });
    // Live-reevaluate active run trials against the updated criteria
    const active = this.activeRun.get();
    if (!active) return;
    const isHarvestRun = active.trackKind === 'harvest-extraction';
    const updatedTrials = active.trials.map((t) => {
      if (t.status === 'error' || t.status === 'skipped' || t.status === 'cancelled') return t;
      const passes = isHarvestRun
        ? t.compositeScore >= nextCriteria.minCompositeScore &&
          (!nextCriteria.requireSchemaValid || t.harvestAudit?.schemaValid === true)
        : (!nextCriteria.requireSchemaValid || t.schemaValid) &&
          t.coherencyConflictCount <= nextCriteria.maxCoherencyConflicts &&
          t.compactChars <= nextCriteria.maxChars &&
          t.compositeScore >= nextCriteria.minCompositeScore;
      const nextStatus: EvalTrialRecord['status'] =
        !isHarvestRun && active.config.batchMode === 'preflight-only'
          ? passes
            ? 'preflight-only'
            : 'failed'
          : passes
            ? 'passed'
            : 'failed';
      return { ...t, status: nextStatus };
    });
    const nextSummaries = summarizeEvalTrials(
      updatedTrials,
      active.config.targetK,
      this.#suites.get(),
      this.#baselines.get(),
    );
    const updatedRun: EvalRunRecord = {
      ...active,
      config: { ...active.config, criteria: nextCriteria },
      trials: updatedTrials,
      summaries: nextSummaries,
    };
    this.#runs.set(this.#runs.get().map((r) => (r.runId === active.runId ? updatedRun : r)));
  }

  addCustomStrategy(
    suiteId: string,
    caseId: string,
    input: {
      readonly label: string;
      readonly description?: string;
      readonly stimulus: EvalStimulusMode;
      readonly samplePromptJson: string;
    },
  ): void {
    const id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const newStrategy: EvalStrategySpec = {
      id,
      label: input.label.trim() || 'Custom Prompt Variant',
      description: input.description?.trim() || 'User-defined alternative prompt strategy.',
      stimulus: input.stimulus,
      samplePromptJson: input.samplePromptJson,
    };
    this.#suites.set(
      this.#suites.get().map((suite) => {
        if (suite.id !== suiteId) return suite;
        return {
          ...suite,
          cases: suite.cases.map((c) => {
            if (c.id !== caseId) return c;
            return {
              ...c,
              strategies: [...c.strategies, newStrategy],
            };
          }),
        };
      }),
    );
    this.#statusMessage.set(`Added strategy "${newStrategy.label}" to ${caseId}.`);
  }

  async deleteRun(runId: string): Promise<void> {
    if (this.#runnerProgress.get().phase === 'running' || this.#retryingTrialId.get()) {
      this.#cancelRequested = true;
    }
    const remaining = this.#runs.get().filter((r) => r.runId !== runId);
    this.#runs.set(remaining);
    if (this.#selectedRunId.get() === runId) {
      this.#selectedRunId.set(remaining[0]?.runId ?? null);
    }
    this.#inspectedKey.set(null);
    let purgedSummary = '';
    if (typeof fetch !== 'undefined') {
      try {
        const res = await fetch(`/api/evals/runs/${encodeURIComponent(runId)}`, {
          method: 'DELETE',
        });
        if (res.ok) {
          const payload = (await res.json()) as {
            readonly purgedComfyPending?: number;
            readonly interruptedComfyRunning?: boolean;
          };
          const parts: string[] = [];
          if (payload.purgedComfyPending && payload.purgedComfyPending > 0) {
            parts.push(`purged ${payload.purgedComfyPending} queued ComfyUI job(s)`);
          }
          if (payload.interruptedComfyRunning) {
            parts.push('interrupted running ComfyUI job');
          }
          if (parts.length > 0) {
            purgedSummary = ` (${parts.join(', ')})`;
          }
        }
      } catch {
        // Non-fatal
      }
    }
    this.#statusMessage.set(`Deleted evaluation run ${runId}${purgedSummary}.`);
  }

  applyPreset(presetId: Exclude<EvalRunPresetId, 'custom'>): void {
    const preset = EVAL_RUN_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const current = this.#config.get();
    this.#config.set({
      ...current,
      presetId: preset.id,
      trialsN: preset.trialsN,
      targetK: preset.targetK,
      seedPolicy: preset.seedPolicy,
    });
  }

  updateConfig(patch: Partial<EvalRunConfig>): void {
    const current = this.#config.get();
    const nextN = Math.max(1, Math.min(20, Math.floor(patch.trialsN ?? current.trialsN)));
    const nextK = Math.max(1, Math.min(nextN, Math.floor(patch.targetK ?? current.targetK)));
    const presetId: EvalRunPresetId =
      patch.presetId ??
      (patch.trialsN !== undefined || patch.targetK !== undefined ? 'custom' : current.presetId);
    this.#config.set({
      ...current,
      ...patch,
      presetId,
      trialsN: nextN,
      targetK: nextK,
    });
  }

  setBatchMode(batchMode: EvalBatchMode): void {
    this.updateConfig({ batchMode });
  }

  setSeedPolicy(seedPolicy: EvalSeedPolicy): void {
    this.updateConfig({ seedPolicy });
  }

  hydrateFromDisk(payload: {
    readonly runs: readonly EvalRunRecord[];
    readonly baselines: Readonly<Record<string, EvalSuiteBaseline>>;
  }): void {
    if (payload.runs.length > 0) {
      this.#runs.set([...payload.runs]);
      if (!this.#selectedRunId.get()) {
        this.#selectedRunId.set(payload.runs[0]?.runId ?? null);
      }
    }
    this.#baselines.set({ ...payload.baselines });
  }

  pauseRun(): void {
    if (this.#runnerProgress.get().phase === 'running') {
      this.#pauseRequested = true;
      this.#runnerProgress.set({
        ...this.#runnerProgress.get(),
        phase: 'paused',
      });
      this.#statusMessage.set('Batch paused at current checkpoint.');
    }
  }

  resumeRun(): void {
    if (this.#runnerProgress.get().phase === 'paused') {
      this.#pauseRequested = false;
      this.#runnerProgress.set({
        ...this.#runnerProgress.get(),
        phase: 'running',
      });
      this.#statusMessage.set('Resumed batch execution.');
    }
  }

  cancelRun(): void {
    this.#cancelRequested = true;
    this.#pauseRequested = false;
  }

  voteTrial(trialId: string, vote: 'pass' | 'fail'): void {
    const active = this.activeRun.get();
    if (!active) return;
    const updatedTrials = active.trials.map((t) =>
      t.id === trialId
        ? {
            ...t,
            humanVote: vote,
            status: vote === 'pass' ? ('passed' as const) : ('failed' as const),
          }
        : t,
    );
    const updatedSummaries = summarizeEvalTrials(
      updatedTrials,
      active.config.targetK,
      this.#suites.get(),
      this.#baselines.get(),
    );
    const nextRun: EvalRunRecord = {
      ...active,
      trials: updatedTrials,
      summaries: updatedSummaries,
    };
    this.#runs.set(this.#runs.get().map((r) => (r.runId === nextRun.runId ? nextRun : r)));
    if (this.#evalQueueSupported.get()) {
      void fetch(
        `/api/evals/runs/${encodeURIComponent(active.runId)}/trials/${encodeURIComponent(trialId)}/vote`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ humanVote: vote }),
        },
      )
        .then(async (res) => {
          if (res.status === 404) {
            await this.#persistRunToServer(nextRun);
          }
        })
        .catch(() => {
          // Keep optimistic UI state; server queue may be temporarily offline.
        });
      return;
    }
    void this.#persistRunToServer(nextRun);
  }

  #updateActiveRunTrials(active: EvalRunRecord, updatedTrials: readonly EvalTrialRecord[]): void {
    const updatedSummaries = summarizeEvalTrials(
      updatedTrials,
      active.config.targetK,
      this.#suites.get(),
      this.#baselines.get(),
    );
    const nextRun: EvalRunRecord = {
      ...active,
      trials: updatedTrials,
      summaries: updatedSummaries,
    };
    this.#runs.set(this.#runs.get().map((r) => (r.runId === nextRun.runId ? nextRun : r)));
    void this.#persistRunToServer(nextRun);
  }

  /**
   * Manually re-runs a single harvest extraction trial in-place inside the active run,
   * recomputes summaries, and persists the updated run without creating a separate run folder.
   */
  async retryHarvestTrial(trialId: string): Promise<EvalTrialRecord | null> {
    const active = this.activeRun.get();
    if (!active || active.trackKind !== 'harvest-extraction' || this.#retryingTrialId.get()) {
      return null;
    }
    const trialIdx = active.trials.findIndex((t) => t.id === trialId);
    const trial = trialIdx >= 0 ? active.trials[trialIdx] : undefined;
    if (!trial) return null;

    const suite = this.#suites.get().find((s) => s.id === trial.suiteId);
    const evalCase = suite?.cases.find((c) => c.id === trial.caseId);
    const baseStrategy = evalCase?.strategies.find((st) => st.id === trial.strategyId);
    if (!suite || !evalCase || !baseStrategy) {
      this.#statusMessage.set(
        `Cannot retry Trial #${trial.trialIndex + 1}: suite/case/strategy definition not found.`,
      );
      return null;
    }

    const retryStrategy: EvalStrategySpec = trial.modelId
      ? { ...baseStrategy, modelId: trial.modelId }
      : baseStrategy;
    const singleSuite: EvalSuiteSpec = {
      ...suite,
      cases: [{ ...evalCase, strategies: [retryStrategy] }],
    };

    this.#retryingTrialId.set(trialId);
    this.#statusMessage.set(
      `Retrying Trial #${trial.trialIndex + 1} (${trial.modelId ?? trial.strategyId})…`,
    );

    try {
      const latestFixtures = await this.refreshFixtures();
      const retryRun = await runHarvestExtractionSuite({
        runId: `${active.runId}_retry`,
        suites: [singleSuite],
        allSuites: this.#suites.get(),
        config: { ...active.config, trialsN: 1, targetK: 1 },
        baselines: this.#baselines.get(),
        fixtures: latestFixtures?.fixtures ?? this.#fixturesResponse.get()?.fixtures ?? [],
        droppedBlobsByHash: this.#droppedBlobsByHash,
        promptOverrides: this.#promptOverrides.get(),
        customModelId: trial.modelId ?? (this.#customVisionModelId.get() || undefined),
        skipPersist: true,
        callbacks: {
          onQueueSnapshot: (snap) => this.#visionQueueSnapshot.set(snap),
          onRunUpdated: () => {},
          onProgress: (info) => {
            this.#statusMessage.set(
              `Retrying Trial #${trial.trialIndex + 1}: ${info.stageLabel} (${info.currentLabel})`,
            );
          },
          onStatusMessage: () => {},
        },
      });

      const fresh = retryRun.trials[0];
      if (!fresh) {
        this.#statusMessage.set(`Retry produced no result for Trial #${trial.trialIndex + 1}.`);
        return null;
      }

      const replacement: EvalTrialRecord = {
        ...fresh,
        id: trial.id,
        runId: trial.runId,
        trialIndex: trial.trialIndex,
        seed: trial.seed,
        attempt: (trial.attempt ?? 1) + 1,
        retriedFrom: {
          status: trial.status,
          compositeScore: trial.compositeScore,
          error: trial.error ?? null,
          completedAt: trial.completedAt,
        },
      };
      const updatedTrials = active.trials.map((t, idx) => (idx === trialIdx ? replacement : t));
      const updatedSummaries = summarizeEvalTrials(
        updatedTrials,
        active.config.targetK,
        this.#suites.get(),
        this.#baselines.get(),
      );
      const nextRun: EvalRunRecord = {
        ...active,
        completedAt: new Date().toISOString(),
        trials: updatedTrials,
        summaries: updatedSummaries,
      };
      this.#runs.set(this.#runs.get().map((r) => (r.runId === nextRun.runId ? nextRun : r)));
      await this.#persistRunToServer(nextRun);
      this.#statusMessage.set(
        `Retried Trial #${trial.trialIndex + 1} (${replacement.status} · ${replacement.compositeScore}/100).`,
      );
      return replacement;
    } catch (err) {
      this.#statusMessage.set(
        `Retry failed for Trial #${trial.trialIndex + 1}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    } finally {
      this.#retryingTrialId.set(null);
    }
  }

  /**
   * Manually re-runs a single Phase 4A ReferenceMultiLatent trial in-place inside the active run
   * using its original seed and trialIndex, recomputes lift & summaries, and persists to disk.
   */
  async retryReferenceFidelityTrial(trialId: string): Promise<EvalTrialRecord | null> {
    const active = this.activeRun.get();
    if (
      !active ||
      !active.suiteIds.includes(REFERENCE_FIDELITY_SUITE_ID) ||
      this.#retryingTrialId.get() ||
      this.#runnerProgress.get().phase === 'running'
    ) {
      return null;
    }
    const trialIdx = active.trials.findIndex((t) => t.id === trialId);
    const trial = trialIdx >= 0 ? active.trials[trialIdx] : undefined;
    if (!trial) return null;

    const suite = this.#suites.get().find((s) => s.id === trial.suiteId);
    const evalCase = suite?.cases.find((c) => c.id === trial.caseId);
    const baseStrategy = evalCase?.strategies.find((st) => st.id === trial.strategyId);
    if (!suite || !evalCase || !baseStrategy) {
      this.#statusMessage.set(
        `Cannot retry Trial #${trial.trialIndex + 1} (${trial.strategyId}): suite/case/arm definition not found.`,
      );
      return null;
    }

    const singleSuite: EvalSuiteSpec = {
      ...suite,
      cases: [{ ...evalCase, strategies: [baseStrategy] }],
    };

    this.#retryingTrialId.set(trialId);
    this.#statusMessage.set(
      `Retrying ${trial.caseId} · ${trial.strategyId} (Trial #${trial.trialIndex + 1}, Seed ${trial.seed})…`,
    );

    try {
      const manifestCases =
        this.#referenceManifestCases.get().length > 0
          ? this.#referenceManifestCases.get()
          : await this.refreshReferenceManifest();
      const recoverRenderJobId = extractTimedOutRenderJobId(trial.error) ?? undefined;
      const retryRun = await runReferenceFidelitySuite({
        runId: active.runId,
        startedAtOverride: active.startedAt,
        explicitSeeds: [trial.seed],
        explicitTrialIndex: trial.trialIndex,
        ...(recoverRenderJobId ? { recoverRenderJobId } : {}),
        suites: [singleSuite],
        allSuites: this.#suites.get(),
        config: { ...active.config, trialsN: 1, targetK: 1, batchMode: 'vram-two-phase' },
        baselines: this.#baselines.get(),
        manifestCases,
        modelsStatus: this.#modelsStatus.get(),
        existingRuns: this.#runs.get(),
        callbacks: {
          isCancelled: () => this.#cancelRequested,
          onRunUpdated: () => {},
          onProgress: (info) => {
            this.#statusMessage.set(
              `Retrying ${trial.caseId} · ${trial.strategyId}: ${info.stageLabel}`,
            );
          },
        },
      });

      const fresh = retryRun.trials[0];
      if (!fresh) {
        this.#statusMessage.set(
          `Retry produced no result for ${trial.caseId} · ${trial.strategyId}.`,
        );
        return null;
      }

      const replacement: EvalTrialRecord = {
        ...fresh,
        id: trial.id,
        runId: trial.runId,
        trialIndex: trial.trialIndex,
        seed: trial.seed,
        attempt: (trial.attempt ?? 1) + 1,
        retriedFrom: {
          status: trial.status,
          compositeScore: trial.compositeScore,
          error: trial.error ?? null,
          completedAt: trial.completedAt,
        },
      };
      const updatedTrials = attachLiftAcrossTrials(
        active.trials.map((t, idx) => (idx === trialIdx ? replacement : t)),
      );
      const updatedSummaries = summarizeEvalTrials(
        updatedTrials,
        active.config.targetK,
        this.#suites.get(),
        this.#baselines.get(),
      );
      const nextRun: EvalRunRecord = {
        ...active,
        completedAt: new Date().toISOString(),
        trials: updatedTrials,
        summaries: updatedSummaries,
      };
      this.#runs.set(this.#runs.get().map((r) => (r.runId === nextRun.runId ? nextRun : r)));
      await this.#persistRunToServer(nextRun);
      this.#statusMessage.set(
        `Retried ${trial.caseId} · ${trial.strategyId} (${replacement.status} · ${replacement.compositeScore.toFixed(1)}/100).`,
      );
      return replacement;
    } catch (err) {
      this.#statusMessage.set(
        `Retry failed for ${trial.caseId} · ${trial.strategyId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    } finally {
      this.#retryingTrialId.set(null);
    }
  }

  /**
   * Batches every `infra_error` / `cancelled` / `error` trial in the active Phase 4A run
   * into a single 5-wave VRAM-ordered pass (Qwen4 -> unload -> BiRefNet -> free -> Ideogram -> free -> d1-omni)
   * so models load at most once across all retried trials instead of thrashing VRAM per trial.
   */
  async retryFailedReferenceFidelityTrials(): Promise<number> {
    const active = this.activeRun.get();
    if (
      !active ||
      !active.suiteIds.includes(REFERENCE_FIDELITY_SUITE_ID) ||
      this.#retryingTrialId.get() ||
      this.#runnerProgress.get().phase === 'running'
    ) {
      return 0;
    }
    const failedTrials = active.trials.filter(
      (t) => t.status === 'infra_error' || t.status === 'cancelled' || t.status === 'error',
    );
    if (failedTrials.length === 0) return 0;
    if (failedTrials.length === 1 && failedTrials[0]) {
      const res = await this.retryReferenceFidelityTrial(failedTrials[0].id);
      return res ? 1 : 0;
    }

    const suite = this.#suites.get().find((s) => s.id === REFERENCE_FIDELITY_SUITE_ID);
    if (!suite) return 0;

    const explicitWorkItems: ExplicitReferenceWorkItem[] = failedTrials.map((t) => {
      const recoverRenderJobId = extractTimedOutRenderJobId(t.error) ?? undefined;
      return {
        trialId: t.id,
        caseId: t.caseId,
        armId: t.strategyId as ReferenceFidelityArmId,
        trialIndex: t.trialIndex,
        seed: t.seed,
        ...(recoverRenderJobId ? { recoverRenderJobId } : {}),
      };
    });

    this.#cancelRequested = false;
    this.#retryingTrialId.set('__batch__');
    this.#statusMessage.set(
      `Retrying ${failedTrials.length} error(s) in a single 5-wave VRAM-batched pass…`,
    );

    try {
      const manifestCases =
        this.#referenceManifestCases.get().length > 0
          ? this.#referenceManifestCases.get()
          : await this.refreshReferenceManifest();
      const batchRun = await runReferenceFidelitySuite({
        runId: active.runId,
        startedAtOverride: active.startedAt,
        explicitWorkItems,
        suites: [suite],
        allSuites: this.#suites.get(),
        config: { ...active.config, batchMode: 'vram-two-phase' },
        baselines: this.#baselines.get(),
        manifestCases,
        modelsStatus: this.#modelsStatus.get(),
        existingRuns: this.#runs.get(),
        callbacks: {
          isCancelled: () => this.#cancelRequested,
          onRunUpdated: () => {},
          onProgress: (info) => {
            this.#statusMessage.set(`Batch retry (${failedTrials.length}): ${info.stageLabel}`);
          },
        },
      });

      const freshById = new Map(batchRun.trials.map((t) => [t.id, t]));
      let replacedCount = 0;
      const updatedTrials = attachLiftAcrossTrials(
        active.trials.map((orig) => {
          const fresh = freshById.get(orig.id);
          if (!fresh) return orig;
          replacedCount += 1;
          return {
            ...fresh,
            id: orig.id,
            runId: orig.runId,
            trialIndex: orig.trialIndex,
            seed: orig.seed,
            attempt: (orig.attempt ?? 1) + 1,
            retriedFrom: {
              status: orig.status,
              compositeScore: orig.compositeScore,
              error: orig.error ?? null,
              completedAt: orig.completedAt,
            },
          };
        }),
      );
      const updatedSummaries = summarizeEvalTrials(
        updatedTrials,
        active.config.targetK,
        this.#suites.get(),
        this.#baselines.get(),
      );
      const nextRun: EvalRunRecord = {
        ...active,
        completedAt: new Date().toISOString(),
        trials: updatedTrials,
        summaries: updatedSummaries,
      };
      this.#runs.set(this.#runs.get().map((r) => (r.runId === nextRun.runId ? nextRun : r)));
      await this.#persistRunToServer(nextRun);
      const remainingErrors = updatedTrials.filter(
        (t) => t.status === 'infra_error' || t.status === 'cancelled' || t.status === 'error',
      ).length;
      this.#statusMessage.set(
        `Batch-retried ${replacedCount} trial(s) in 5-wave order (${remainingErrors} error(s) remaining).`,
      );
      return replacedCount;
    } catch (err) {
      this.#statusMessage.set(
        `Batch retry failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 0;
    } finally {
      this.#retryingTrialId.set(null);
    }
  }

  /**
   * Runs the batched text-only System 1 (`d1-omni:2b`) sidecar tag equivalence pass across all
   * trials in the currently selected harvest run — works on both new and previously saved runs.
   */
  async runSystemOneSidecarComparisonOnActiveRun(): Promise<void> {
    const active = this.activeRun.get();
    if (!active || active.trackKind !== 'harvest-extraction' || this.#runningSidecarCheck.get()) {
      return;
    }

    this.#runningSidecarCheck.set(true);
    this.#statusMessage.set('Comparing non-exact sidecar tags via Ollama System 1 (d1-omni:2b)…');
    try {
      const result = await runSemanticSidecarPassForTrials(active.trials, undefined, {
        minScore: active.config.criteria?.minCompositeScore ?? 70,
        requireSchemaValid: active.config.criteria?.requireSchemaValid ?? true,
      });
      if (result.error) {
        this.#statusMessage.set(`System 1 sidecar check failed: ${result.error}`);
        return;
      }
      if (result.updatedCount === 0) {
        this.#statusMessage.set('No single-image harvest trials had sidecar tags to compare.');
        return;
      }
      const nextRun: EvalRunRecord = {
        ...active,
        trials: result.trials,
        summaries: summarizeEvalTrials(
          result.trials,
          active.config.targetK,
          this.#suites.get(),
          this.#baselines.get(),
        ),
      };
      this.#runs.set(this.#runs.get().map((r) => (r.runId === nextRun.runId ? nextRun : r)));
      await this.#persistRunToServer(nextRun);
      this.#statusMessage.set(
        `System 1 checked ${result.pairCount} unique non-exact tag pair(s) across ${result.updatedCount} trial(s) and saved to disk.`,
      );
    } finally {
      this.#runningSidecarCheck.set(false);
    }
  }

  /**
   * Generates (or regenerates) ComfyUI images directly for an inspected trial — rendering both
   * Before (if present) and After images and auditing pixel adherence + outside-bbox PSNR.
   */
  async generateImagesForTrial(trialId: string): Promise<void> {
    const active = this.activeRun.get();
    if (!active || this.#generatingTrialId.get()) return;
    const trial = active.trials.find((t) => t.id === trialId);
    if (!trial) return;

    this.#generatingTrialId.set(trialId);
    this.#statusMessage.set(
      `Rendering ComfyUI image(s) for Trial #${trial.trialIndex + 1} (Seed ${trial.seed})…`,
    );

    try {
      const dim =
        active.config.megapixelTier === '4mp'
          ? 2048
          : active.config.megapixelTier === '2mp'
            ? 1408
            : 1024;
      const startMs = Date.now();

      let beforeImageUrl = trial.beforeImageUrl;
      if (trial.beforePrompt && trial.beforePrompt !== trial.compiledPrompt && !beforeImageUrl) {
        const beforeRes = await this.#renderViaComfy({
          compactPrompt: JSON.stringify(JSON.parse(trial.beforePrompt)),
          model: active.modelLabel,
          width: dim,
          height: dim,
          seed: trial.seed,
          operation: 'generate',
        });
        if (beforeRes.imageUrl) {
          beforeImageUrl = beforeRes.imageUrl;
        }
      }

      const parsedAfter = JSON.parse(trial.compiledPrompt) as Record<string, unknown>;
      const isInstruction = 'instruction_caption' in parsedAfter;
      const afterRes = await this.#renderViaComfy({
        compactPrompt: JSON.stringify(parsedAfter),
        model: active.modelLabel,
        width: dim,
        height: dim,
        seed: trial.seed,
        operation: isInstruction ? 'edit' : 'generate',
        referenceImageUrl: isInstruction ? beforeImageUrl : undefined,
      });

      if (!afterRes.imageUrl) {
        throw new Error(afterRes.error ?? 'ComfyUI did not return an image.');
      }

      const audit = await this.#auditImages(afterRes.imageUrl, beforeImageUrl, parsedAfter);
      const renderDurationMs = Date.now() - startMs;

      const updatedTrials = active.trials.map((t) =>
        t.id === trialId
          ? {
              ...t,
              beforeImageUrl: beforeImageUrl ?? t.beforeImageUrl,
              imageUrl: afterRes.imageUrl,
              pixelAudit: audit ?? t.pixelAudit,
              renderDurationMs,
              status: t.schemaValid ? ('passed' as const) : ('failed' as const),
              error: null,
            }
          : t,
      );
      this.#updateActiveRunTrials(active, updatedTrials);
      this.#statusMessage.set(
        `Generated ComfyUI image for Trial #${trial.trialIndex + 1} in ${(renderDurationMs / 1000).toFixed(1)}s.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate image via ComfyUI.';
      this.#statusMessage.set(msg);
    } finally {
      this.#generatingTrialId.set(null);
    }
  }

  async pinCurrentSuiteBaseline(suiteId: string): Promise<void> {
    const active = this.activeRun.get();
    if (!active) return;
    const relevant = this.activeSummaries.get().filter((s) => s.suiteId === suiteId);
    if (relevant.length === 0) return;

    const strategyPassPowK: Record<string, number> = {};
    const strategyComposite: Record<string, number> = {};
    for (const item of relevant) {
      const key = `${item.caseId}::${item.strategyId}`;
      strategyPassPowK[key] = item.passPowK;
      strategyComposite[key] = item.avgCompositeScore;
    }

    const baseline: EvalSuiteBaseline = {
      suiteId,
      pinnedAt: new Date().toISOString(),
      sourceRunId: active.runId,
      strategyPassPowK,
      strategyComposite,
    };

    this.#baselines.set({
      ...this.#baselines.get(),
      [suiteId]: baseline,
    });

    if (typeof fetch !== 'undefined') {
      try {
        const res = await fetch(`/api/evals/baselines/${encodeURIComponent(suiteId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(baseline),
        });
        if (res.ok) {
          this.#statusMessage.set(
            `Pinned baseline for "${suiteId}" to evals-results/baselines/${suiteId}.baseline.json.`,
          );
          return;
        }
      } catch {
        // fallback message below
      }
    }
    this.#statusMessage.set(`Pinned baseline for "${suiteId}" in session memory.`);
  }

  #shouldIncludeStrategy(strategy: EvalStrategySpec): boolean {
    if (!strategy.optIn) return true;
    const cfg = this.#config.get();
    if (cfg.includeMagicPromptProbe) return true;
    return this.#stimulusFilter.get() === strategy.stimulus;
  }

  #buildWorkQueue(): ScheduledTrialWork[] {
    const cfg = this.#config.get();
    const cases = this.filteredCases.get();
    const suitesById = new Map(this.#suites.get().map((s) => [s.id, s]));
    const queue: ScheduledTrialWork[] = [];

    const pickSeed = (trialIndex: number): number =>
      cfg.seedPolicy === 'canonical-bank'
        ? (CANONICAL_SEED_BANK[trialIndex % CANONICAL_SEED_BANK.length] ?? 1104 + trialIndex * 997)
        : Math.floor(Math.random() * 1_000_000);

    if (cfg.batchMode === 'progressive-k') {
      for (let tIdx = 0; tIdx < cfg.trialsN; tIdx += 1) {
        for (const evalCase of cases) {
          const suite = suitesById.get(evalCase.suiteId);
          if (!suite) continue;
          for (const strategy of evalCase.strategies) {
            if (!this.#shouldIncludeStrategy(strategy)) continue;
            queue.push({ suite, evalCase, strategy, trialIndex: tIdx, seed: pickSeed(tIdx) });
          }
        }
      }
    } else if (cfg.batchMode === 'vram-two-phase') {
      const llmWork: ScheduledTrialWork[] = [];
      const staticWork: ScheduledTrialWork[] = [];
      for (const evalCase of cases) {
        const suite = suitesById.get(evalCase.suiteId);
        if (!suite) continue;
        for (const strategy of evalCase.strategies) {
          if (!this.#shouldIncludeStrategy(strategy)) continue;
          const bucket =
            strategy.stimulus === 'ollama-qwen4' || strategy.stimulus === 'comfy-magic-prompt'
              ? llmWork
              : staticWork;
          for (let tIdx = 0; tIdx < cfg.trialsN; tIdx += 1) {
            bucket.push({ suite, evalCase, strategy, trialIndex: tIdx, seed: pickSeed(tIdx) });
          }
        }
      }
      queue.push(...llmWork, ...staticWork);
    } else {
      for (const evalCase of cases) {
        const suite = suitesById.get(evalCase.suiteId);
        if (!suite) continue;
        for (const strategy of evalCase.strategies) {
          if (!this.#shouldIncludeStrategy(strategy)) continue;
          for (let tIdx = 0; tIdx < cfg.trialsN; tIdx += 1) {
            queue.push({ suite, evalCase, strategy, trialIndex: tIdx, seed: pickSeed(tIdx) });
          }
        }
      }
    }

    return queue;
  }

  #setStage(stageLabel: string): void {
    this.#runnerProgress.set({
      ...this.#runnerProgress.get(),
      stageLabel,
    });
  }

  async runSelectedSuite(): Promise<EvalRunRecord | null> {
    if (this.#runnerProgress.get().phase === 'running') return null;
    const work = this.#buildWorkQueue();
    if (work.length === 0) {
      this.#statusMessage.set('No evaluation cases match the current filters.');
      return null;
    }

    this.#pauseRequested = false;
    this.#cancelRequested = false;

    const cfg = this.#config.get();
    const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const startedAt = new Date().toISOString();

    const referenceFidelitySuites = Array.from(
      new Map(
        work
          .filter((w) => (w.suite.trackKind ?? 'generation') === 'reference-fidelity')
          .map((w) => [w.suite.id, w.suite]),
      ).values(),
    );
    const seedMergeSuites = Array.from(
      new Map(
        work
          .filter((w) => (w.suite.trackKind ?? 'generation') === 'seed-merge')
          .map((w) => [w.suite.id, w.suite]),
      ).values(),
    );
    const harvestSuites = Array.from(
      new Map(
        work
          .filter((w) => (w.suite.trackKind ?? 'generation') === 'harvest-extraction')
          .map((w) => [w.suite.id, w.suite]),
      ).values(),
    );
    const generationWork = work.filter((w) => (w.suite.trackKind ?? 'generation') === 'generation');

    if (
      referenceFidelitySuites.length > 0 &&
      seedMergeSuites.length === 0 &&
      harvestSuites.length === 0 &&
      generationWork.length === 0
    ) {
      const refSuiteIds = new Set(referenceFidelitySuites.map((s) => s.id));
      const caseIds = new Set(
        this.filteredCases
          .get()
          .filter((c) => refSuiteIds.has(c.suiteId))
          .map((c) => c.id),
      );
      const filteredRefSuites = referenceFidelitySuites.map((s) => ({
        ...s,
        cases: s.cases
          .filter((c) => caseIds.has(c.id))
          .map((c) => ({
            ...c,
            strategies: c.strategies.filter((st) => this.#shouldIncludeStrategy(st)),
          }))
          .filter((c) => c.strategies.length > 0),
      }));
      this.#runnerProgress.set({
        phase: 'running',
        completedTrials: 0,
        totalTrials: work.length,
        cacheHits: 0,
        currentLabel: `Starting ${work.length} reference-fidelity trial(s)…`,
        stageLabel: 'Wave 1/5 (CPU): Preparing raw-bbox source crops',
        startedAtMs: Date.now(),
      });
      this.#selectedRunId.set(runId);
      const manifestCases =
        this.#referenceManifestCases.get().length > 0
          ? this.#referenceManifestCases.get()
          : await this.refreshReferenceManifest();
      const finalRun = await runReferenceFidelitySuite({
        runId,
        suites: filteredRefSuites,
        allSuites: this.#suites.get(),
        config: cfg,
        baselines: this.#baselines.get(),
        manifestCases,
        modelsStatus: this.#modelsStatus.get(),
        existingRuns: this.#runs.get(),
        callbacks: {
          isCancelled: () => this.#cancelRequested,
          onRunUpdated: (run) => {
            const exists = this.#runs.get().some((r) => r.runId === run.runId);
            this.#runs.set(
              exists
                ? this.#runs.get().map((r) => (r.runId === run.runId ? run : r))
                : [run, ...this.#runs.get()],
            );
          },
          onProgress: (info) => {
            this.#runnerProgress.set({
              ...this.#runnerProgress.get(),
              phase: 'running',
              completedTrials: info.completedTrials,
              totalTrials: info.totalTrials,
              ...(info.cacheHits !== undefined ? { cacheHits: info.cacheHits } : {}),
              currentLabel: info.currentLabel,
              stageLabel: info.stageLabel,
            });
          },
        },
      });
      const diskResult = await this.#persistRunToServer(finalRun);
      const persistedRun: EvalRunRecord = {
        ...finalRun,
        persistedToDisk: diskResult.persistedToDisk,
        ...(diskResult.diskPath ? { diskPath: diskResult.diskPath } : {}),
      };
      this.#runs.set(
        this.#runs.get().map((r) => (r.runId === persistedRun.runId ? persistedRun : r)),
      );
      this.#runnerProgress.set({
        phase: 'idle',
        completedTrials: persistedRun.trials.length,
        totalTrials: work.length,
        cacheHits: 0,
        currentLabel: '',
        stageLabel: '',
        startedAtMs: 0,
      });
      return persistedRun;
    }

    if (
      seedMergeSuites.length > 0 &&
      harvestSuites.length === 0 &&
      generationWork.length === 0 &&
      referenceFidelitySuites.length === 0
    ) {
      const seedSuiteIds = new Set(seedMergeSuites.map((s) => s.id));
      const caseIds = new Set(
        this.filteredCases
          .get()
          .filter((c) => seedSuiteIds.has(c.suiteId))
          .map((c) => c.id),
      );
      const filteredSeedSuites = seedMergeSuites.map((s) => ({
        ...s,
        cases: s.cases
          .filter((c) => caseIds.has(c.id))
          .map((c) => ({
            ...c,
            strategies: c.strategies.filter((st) => this.#shouldIncludeStrategy(st)),
          }))
          .filter((c) => c.strategies.length > 0),
      }));
      this.#runnerProgress.set({
        phase: 'running',
        completedTrials: 0,
        totalTrials: work.length,
        cacheHits: 0,
        currentLabel: `Starting ${work.length} seed-merge LLM trial(s)…`,
        stageLabel: 'Calling POST /api/ollama/merge-seed',
        startedAtMs: Date.now(),
      });
      this.#selectedRunId.set(runId);
      const finalRun = await runSeedMergeEvalSuite({
        runId,
        suites: filteredSeedSuites,
        allSuites: this.#suites.get(),
        config: cfg,
        baselines: this.#baselines.get(),
        callbacks: {
          isCancelled: () => this.#cancelRequested,
          onRunUpdated: (run) => {
            const exists = this.#runs.get().some((r) => r.runId === run.runId);
            this.#runs.set(
              exists
                ? this.#runs.get().map((r) => (r.runId === run.runId ? run : r))
                : [run, ...this.#runs.get()],
            );
          },
          onProgress: (info) => {
            this.#runnerProgress.set({
              ...this.#runnerProgress.get(),
              phase: 'running',
              completedTrials: info.completedTrials,
              totalTrials: info.totalTrials,
              currentLabel: info.currentLabel,
              stageLabel: info.stageLabel,
            });
          },
        },
      });
      const diskResult = await this.#persistRunToServer(finalRun);
      const persistedRun: EvalRunRecord = {
        ...finalRun,
        persistedToDisk: diskResult.persistedToDisk,
        ...(diskResult.diskPath ? { diskPath: diskResult.diskPath } : {}),
      };
      this.#runs.set(
        this.#runs.get().map((r) => (r.runId === persistedRun.runId ? persistedRun : r)),
      );
      this.#runnerProgress.set({
        phase: 'idle',
        completedTrials: persistedRun.trials.length,
        totalTrials: work.length,
        cacheHits: 0,
        currentLabel: '',
        stageLabel: '',
        startedAtMs: 0,
      });
      return persistedRun;
    }

    if (
      harvestSuites.length > 0 &&
      seedMergeSuites.length === 0 &&
      generationWork.length === 0 &&
      referenceFidelitySuites.length === 0
    ) {
      const harvestSuiteIds = new Set(harvestSuites.map((s) => s.id));
      const caseIds = new Set(
        this.filteredCases
          .get()
          .filter((c) => harvestSuiteIds.has(c.suiteId))
          .map((c) => c.id),
      );
      const filteredHarvestSuites = harvestSuites.map((s) => ({
        ...s,
        cases: s.cases
          .filter((c) => caseIds.has(c.id))
          .map((c) => ({
            ...c,
            strategies: c.strategies.filter((st) => this.#shouldIncludeStrategy(st)),
          }))
          .filter((c) => c.strategies.length > 0),
      }));
      this.#runnerProgress.set({
        phase: 'running',
        completedTrials: 0,
        totalTrials: work.length,
        cacheHits: 0,
        currentLabel: `Starting ${work.length} harvest extraction trial(s)…`,
        stageLabel: 'Running Stage 0 pixel analysis',
        startedAtMs: Date.now(),
      });
      this.#selectedRunId.set(runId);
      const latestFixtures = await this.refreshFixtures();
      const finalRun = await runHarvestExtractionSuite({
        runId,
        suites: filteredHarvestSuites,
        allSuites: this.#suites.get(),
        config: cfg,
        baselines: this.#baselines.get(),
        fixtures: latestFixtures?.fixtures ?? this.#fixturesResponse.get()?.fixtures ?? [],
        droppedBlobsByHash: this.#droppedBlobsByHash,
        promptOverrides: this.#promptOverrides.get(),
        customModelId: this.#customVisionModelId.get() || undefined,
        callbacks: {
          onQueueSnapshot: (snap) => this.#visionQueueSnapshot.set(snap),
          onRunUpdated: (run) => {
            const exists = this.#runs.get().some((r) => r.runId === run.runId);
            this.#runs.set(
              exists
                ? this.#runs.get().map((r) => (r.runId === run.runId ? run : r))
                : [run, ...this.#runs.get()],
            );
          },
          onProgress: (info) => {
            this.#runnerProgress.set({
              ...this.#runnerProgress.get(),
              phase: 'running',
              completedTrials: info.completedTrials,
              totalTrials: info.totalTrials,
              currentLabel: info.currentLabel,
              stageLabel: info.stageLabel,
            });
          },
          onStatusMessage: (msg) => this.#statusMessage.set(msg),
        },
      });
      this.#runnerProgress.set({
        phase: 'idle',
        completedTrials: finalRun.trials.length,
        totalTrials: work.length,
        cacheHits: 0,
        currentLabel: '',
        stageLabel: '',
        startedAtMs: 0,
      });
      return finalRun;
    }

    const activeTrackCount =
      (generationWork.length > 0 ? 1 : 0) +
      (harvestSuites.length > 0 ? 1 : 0) +
      (seedMergeSuites.length > 0 ? 1 : 0) +
      (referenceFidelitySuites.length > 0 ? 1 : 0);
    if (activeTrackCount > 1) {
      this.#statusMessage.set(
        'Select a single track (Generation, Harvest Extraction, Seed Merge, or Reference Fidelity) before running a batch.',
      );
      return null;
    }

    const suiteIds = Array.from(new Set(work.map((w) => w.suite.id)));
    const modelLabel =
      this.#modelsStatus.get()?.recommendedModel ?? 'ideogram_4.6_bf16.safetensors';

    const trials: EvalTrialRecord[] = [];
    let cacheHits = 0;

    let currentRun: EvalRunRecord = {
      runId,
      startedAt,
      status: 'running',
      suiteIds,
      config: cfg,
      modelLabel,
      trials: [],
      summaries: [],
    };
    this.#runs.set([currentRun, ...this.#runs.get()]);
    this.#selectedRunId.set(runId);

    this.#runnerProgress.set({
      phase: 'running',
      completedTrials: 0,
      totalTrials: work.length,
      cacheHits: 0,
      currentLabel: `Starting ${work.length} trial(s)…`,
      stageLabel:
        cfg.batchMode === 'preflight-only'
          ? 'Preflight validation'
          : 'Preparing LLM + ComfyUI pipeline',
      startedAtMs: Date.now(),
    });

    for (let i = 0; i < work.length; i += 1) {
      while (this.#pauseRequested && !this.#cancelRequested) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (this.#cancelRequested) break;

      const item = work[i]!;
      this.#runnerProgress.set({
        ...this.#runnerProgress.get(),
        phase: 'running',
        completedTrials: i,
        totalTrials: work.length,
        cacheHits,
        currentLabel: `${item.evalCase.title} · ${item.strategy.label} (Seed ${item.seed})`,
      });

      const trial = await this.#executeSingleTrial(runId, item, cfg, modelLabel);
      if (trial.cacheHit) cacheHits += 1;
      trials.push(trial);

      const summaries = summarizeEvalTrials(
        trials,
        cfg.targetK,
        this.#suites.get(),
        this.#baselines.get(),
      );
      currentRun = {
        ...currentRun,
        trials: [...trials],
        summaries,
      };
      this.#runs.set(this.#runs.get().map((r) => (r.runId === runId ? currentRun : r)));
    }

    const finalStatus: EvalRunRecord['status'] = this.#cancelRequested ? 'cancelled' : 'completed';
    currentRun = {
      ...currentRun,
      status: finalStatus,
      completedAt: new Date().toISOString(),
    };

    const diskResult = await this.#persistRunToServer(currentRun);
    if (diskResult.persistedToDisk) {
      currentRun = {
        ...currentRun,
        persistedToDisk: true,
        diskPath: diskResult.diskPath,
      };
    }

    this.#runs.set(this.#runs.get().map((r) => (r.runId === runId ? currentRun : r)));
    this.#runnerProgress.set({
      phase: 'idle',
      completedTrials: trials.length,
      totalTrials: work.length,
      cacheHits,
      currentLabel: '',
      stageLabel: '',
      startedAtMs: 0,
    });

    const renderedCount = trials.filter((t) => Boolean(t.imageUrl)).length;
    this.#statusMessage.set(
      diskResult.persistedToDisk
        ? `Completed ${trials.length} trial(s) (${renderedCount} images rendered) and saved to ${diskResult.diskPath}.`
        : `Completed ${trials.length} trial(s) (${renderedCount} images rendered, ${cacheHits} cache hits).`,
    );
    return currentRun;
  }

  async #processPromptForStrategy(
    item: ScheduledTrialWork,
    cfg: EvalRunConfig,
  ): Promise<{
    readonly beforePrompt?: string;
    readonly afterPrompt: string;
    readonly llmProvider: string;
    readonly llmDurationMs: number;
    readonly llmSummary?: string;
    readonly coherencyCount: number;
  }> {
    const t0 = Date.now();
    const baseRaw = item.strategy.samplePromptJson ?? '{}';
    const basePretty = (() => {
      try {
        return JSON.stringify(JSON.parse(baseRaw), null, 2);
      } catch {
        return baseRaw;
      }
    })();

    // Fast path for static golden prompts
    if (item.strategy.stimulus === 'static-json') {
      return {
        afterPrompt: basePretty,
        llmProvider: 'static-json',
        llmDurationMs: 0,
        coherencyCount: 0,
      };
    }

    // Deterministic compiler mutations (always record before -> after)
    if (item.strategy.stimulus === 'compiler-edit') {
      if (item.strategy.id === 'raw-array-delete') {
        const baseDraft = draftFromPromptJson(baseRaw);
        const mutated: IdeogramFormDraft = {
          ...baseDraft,
          caption: {
            ...baseDraft.caption,
            elements: baseDraft.caption.elements.slice(0, 1),
          },
        };
        const removed = baseDraft.caption.elements[1];
        const ledger = createLedgerFromDraft(baseDraft);
        const advisories = analyzePromptCoherency(mutated, {
          ...ledger,
          removedElements: removed ? [buildRemovedElementRecord(removed, 1)] : [],
        });
        const compiled = compileAndValidateFormDraft(mutated);
        return {
          beforePrompt: basePretty,
          afterPrompt: compiled.prettyPrompt,
          llmProvider: 'compiler:raw-delete',
          llmDurationMs: Date.now() - t0,
          llmSummary: `Removed element without scrubbing narrative (${advisories.length} coherency conflict(s)).`,
          coherencyCount: advisories.length,
        };
      }

      if (item.strategy.id === 'global-palette-only') {
        const baseDraft = draftFromPromptJson(baseRaw);
        const stripped: IdeogramFormDraft = {
          ...baseDraft,
          caption: {
            ...baseDraft.caption,
            elements: baseDraft.caption.elements.map((el) => ({ ...el, colorPalette: [] })),
          },
        };
        const compiled = compileAndValidateFormDraft(stripped);
        return {
          beforePrompt: basePretty,
          afterPrompt: compiled.prettyPrompt,
          llmProvider: 'compiler:global-palette-only',
          llmDurationMs: Date.now() - t0,
          llmSummary: 'Stripped per-element palettes to test global palette conditioning alone.',
          coherencyCount: 0,
        };
      }

      const baselineForBefore =
        item.suite.id === 'global-as-element-ref' || item.suite.id === 'norm-remove-element'
          ? compileAndValidateFormDraft(createFocusedPhotoStudioDraft()).prettyPrompt
          : undefined;
      return {
        ...(baselineForBefore && baselineForBefore !== basePretty
          ? { beforePrompt: baselineForBefore }
          : {}),
        afterPrompt: basePretty,
        llmProvider: item.strategy.usesSnapback ? 'comfyui:snapback-compiler' : 'compiler',
        llmDurationMs: Date.now() - t0,
        coherencyCount: 0,
      };
    }

    // ComfyUI Vision-Aware Magic Prompt LoRA
    if (item.strategy.stimulus === 'comfy-magic-prompt' && typeof fetch !== 'undefined') {
      this.#setStage(`Calling ComfyUI Ideogram46MagicPrompt LoRA (Seed ${item.seed})…`);
      try {
        const res = await fetch('/api/comfy/magic-prompt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            prompt:
              'Moody midnight neon-lit ceramicist workbench with deep shadows, glowing cobalt and crimson highlights, stoneware carafe and dripper cone.',
            width: cfg.megapixelTier === '2mp' ? 1408 : 1024,
            height: cfg.megapixelTier === '2mp' ? 1408 : 1024,
            seed: item.seed,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            readonly caption?: string;
            readonly parsed?: unknown;
          };
          const afterText =
            data.parsed && typeof data.parsed === 'object'
              ? JSON.stringify(data.parsed, null, 2)
              : (data.caption ?? basePretty);
          return {
            beforePrompt: basePretty,
            afterPrompt: afterText,
            llmProvider: 'comfyui:Ideogram46MagicPrompt',
            llmDurationMs: Date.now() - t0,
            llmSummary: 'Rewritten non-deterministically via ComfyUI Qwen3-VL Magic Prompt LoRA.',
            coherencyCount: 0,
          };
        }
      } catch {
        // Fall through to basePretty with error note
      }
      return {
        beforePrompt: basePretty,
        afterPrompt: basePretty,
        llmProvider: 'comfyui:Ideogram46MagicPrompt (offline fallback)',
        llmDurationMs: Date.now() - t0,
        llmSummary: 'ComfyUI Magic Prompt LoRA unavailable; kept baseline JSON.',
        coherencyCount: 1,
      };
    }

    // Live Ollama qwen4:latest non-deterministic LLM tool calls
    if (item.strategy.stimulus === 'ollama-qwen4' && typeof fetch !== 'undefined') {
      const baseDraft = draftFromPromptJson(baseRaw);

      if (item.suite.id === 'element-scaling') {
        const targetN = item.strategy.targetElementCount ?? 3;
        this.#setStage(`Calling Ollama qwen4:latest (expand + scale to ${targetN} elements)…`);
        try {
          const expandRes = await fetch('/api/ollama/expand-prompt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              prompt: `Sunlit ceramicist workbench with ${targetN === 0 ? 'minimal vessels and no isolated props' : `${targetN} distinct craft objects and typographic studio labels`}, editorial 35mm photography (variation seed ${item.seed}).`,
              styleBranch: 'photo',
              aspectPreset: '1:1',
              seed: String(item.seed),
              allowFallback: true,
            }),
          });
          let workingDraft = baseDraft;
          let provider = 'ollama:qwen4';
          if (expandRes.ok) {
            const exp = (await expandRes.json()) as PromptExpansionResult;
            if (exp.expandedDraft) {
              workingDraft = exp.expandedDraft;
              provider = `ollama:${exp.provider ?? 'qwen4'}`;
            }
          }

          // Scale elements to targetN using live /api/ollama/magic-element
          let elements = [...workingDraft.caption.elements];
          if (targetN === 0) {
            elements = [];
          } else if (elements.length > targetN) {
            elements = elements.slice(0, targetN);
          } else {
            const maxToAdd = Math.min(targetN - elements.length, 6);
            for (let addIdx = 0; addIdx < maxToAdd; addIdx += 1) {
              this.#setStage(
                `Calling Ollama qwen4:latest magic-element (${elements.length + 1}/${targetN})…`,
              );
              const kind = addIdx % 3 === 2 ? 'text' : 'obj';
              const magicRes = await fetch('/api/ollama/magic-element', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({
                  draft: { ...workingDraft, caption: { ...workingDraft.caption, elements } },
                  kind,
                  idea:
                    kind === 'text'
                      ? `STUDIO LOT 0${addIdx + 1}`
                      : `Handcrafted ceramic studio prop #${addIdx + 1}`,
                  allowFallback: true,
                }),
              });
              if (magicRes.ok) {
                const magic = (await magicRes.json()) as MagicElementResult;
                if (magic.element) {
                  elements.push({
                    id: `eval-el-${elements.length + 1}`,
                    type: magic.element.type,
                    bboxEnabled: true,
                    yMin: String(magic.element.bbox[0]),
                    xMin: String(magic.element.bbox[1]),
                    yMax: String(magic.element.bbox[2]),
                    xMax: String(magic.element.bbox[3]),
                    text: magic.element.text,
                    desc: magic.element.desc,
                    colorPalette: [...magic.element.colorPalette],
                  });
                }
              }
            }
          }

          const finalDraft: IdeogramFormDraft = {
            ...workingDraft,
            caption: { ...workingDraft.caption, elements },
          };
          const compiled = compileAndValidateFormDraft(finalDraft);
          return {
            beforePrompt: basePretty,
            afterPrompt: compiled.prettyPrompt,
            llmProvider: provider,
            llmDurationMs: Date.now() - t0,
            llmSummary: `Scaled from ${baseDraft.caption.elements.length} → ${elements.length} elements via ${provider}.`,
            coherencyCount: compiled.warnings.length,
          };
        } catch {
          // fallback below
        }
      }

      if (item.suite.id === 'norm-remove-element' || item.suite.id === 'norm-edit-overall') {
        const isRemove = item.suite.id === 'norm-remove-element';
        this.#setStage(
          isRemove
            ? 'Calling Ollama qwen4:latest (/api/ollama/normalize after element removal)…'
            : 'Calling Ollama qwen4:latest (/api/ollama/normalize after concept rewrite)…',
        );
        const removed = isRemove ? baseDraft.caption.elements[1] : undefined;
        const mutatedDraft: IdeogramFormDraft = isRemove
          ? {
              ...baseDraft,
              caption: {
                ...baseDraft.caption,
                elements: baseDraft.caption.elements.slice(0, 1),
              },
            }
          : {
              ...baseDraft,
              caption: {
                ...baseDraft.caption,
                highLevelDescription:
                  'Moody midnight neon-lit ceramicist workbench: one stoneware pour-over carafe and one dripper cone glow under deep cobalt and magenta neon reflections.',
              },
            };

        const beforeMutatedPretty = compileAndValidateFormDraft(mutatedDraft).prettyPrompt;
        try {
          const normRes = await fetch('/api/ollama/normalize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              draft: mutatedDraft,
              removedElements: removed ? [buildRemovedElementRecord(removed, 1)] : [],
              allowFallback: true,
            }),
          });
          if (normRes.ok) {
            const norm = (await normRes.json()) as PromptNormalizationResult;
            if (norm.normalizedDraft) {
              const compiled = compileAndValidateFormDraft(norm.normalizedDraft);
              const remainingAdvisories = analyzePromptCoherency(
                norm.normalizedDraft,
                createLedgerFromDraft(norm.normalizedDraft),
              );
              return {
                beforePrompt: isRemove ? basePretty : beforeMutatedPretty,
                afterPrompt: compiled.prettyPrompt,
                llmProvider: `ollama:${norm.provider ?? 'qwen4'}`,
                llmDurationMs: Date.now() - t0,
                llmSummary: norm.summaryOfChanges?.join(' ') || 'Normalized via Ollama.',
                coherencyCount: remainingAdvisories.length,
              };
            }
          }
        } catch {
          // fallback
        }
      }
    }

    return {
      beforePrompt: basePretty,
      afterPrompt: basePretty,
      llmProvider: item.strategy.stimulus,
      llmDurationMs: Date.now() - t0,
      coherencyCount: 0,
    };
  }

  async #renderViaComfy(params: {
    readonly compactPrompt: string;
    readonly model: string;
    readonly width: number;
    readonly height: number;
    readonly seed: number;
    readonly operation: 'generate' | 'edit' | 'remix';
    readonly referenceImageUrl?: string;
  }): Promise<{ readonly imageUrl?: string; readonly error?: string }> {
    if (typeof fetch === 'undefined') return {};
    try {
      const fd = new FormData();
      fd.set('operation', params.operation);
      fd.set('model', params.model);
      fd.set('width', String(params.width));
      fd.set('height', String(params.height));
      fd.set('steps', '12');
      fd.set('seed', String(params.seed));
      fd.set('wait', 'false');
      fd.set('prompt_json', params.compactPrompt);

      if (params.referenceImageUrl && params.operation !== 'generate') {
        const refRes = await fetch(params.referenceImageUrl);
        if (refRes.ok) {
          const blob = await refRes.blob();
          if (blob.size > 0) {
            fd.append(
              'reference_images',
              new File([blob], `eval_before_${params.seed}.png`, {
                type: blob.type || 'image/png',
              }),
            );
          }
        }
      }

      const submitRes = await fetch('/api/generate', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: fd,
      });
      const submitData = (await submitRes.json()) as {
        readonly status?: string;
        readonly jobId?: string;
        readonly result?: { readonly imageUrl?: string };
        readonly error?: string;
      };
      if (!submitRes.ok) {
        return { error: submitData.error ?? `ComfyUI returned HTTP ${submitRes.status}.` };
      }
      if (submitData.result?.imageUrl) {
        return { imageUrl: submitData.result.imageUrl };
      }
      if (!submitData.jobId) {
        return { error: 'No jobId returned from /api/generate.' };
      }

      // Poll /api/jobs/:jobId until done
      for (let poll = 0; poll < 240; poll += 1) {
        if (this.#cancelRequested) return { error: 'Cancelled' };
        await new Promise((r) => setTimeout(r, 1200));
        const pollRes = await fetch(`/api/jobs/${encodeURIComponent(submitData.jobId)}`);
        if (!pollRes.ok) continue;
        const pollData = (await pollRes.json()) as GenerationJobStatusResponse;
        if (pollData.status === 'done' && pollData.imageUrl) {
          return { imageUrl: pollData.imageUrl };
        }
        if (pollData.status === 'error' || pollData.status === 'cancelled') {
          return { error: pollData.error ?? `Job ${submitData.jobId} failed.` };
        }
      }
      return { error: 'Timed out waiting for ComfyUI render.' };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'ComfyUI render failed.' };
    }
  }

  async #auditImages(
    afterUrl: string,
    beforeUrl: string | undefined,
    parsedCaption: Record<string, unknown>,
  ): Promise<EvalPixelAuditMetrics | null> {
    if (typeof fetch === 'undefined') return null;
    try {
      const [afterB64, beforeB64] = await Promise.all([
        fetchImageAsBase64(afterUrl),
        beforeUrl ? fetchImageAsBase64(beforeUrl) : Promise.resolve(null),
      ]);
      if (!afterB64) return null;

      const t2i = parsedCaption as Partial<IdeogramTextToImageCaption>;
      const globalPalette = t2i.style_description?.color_palette ?? [];
      const bboxes = (t2i.compositional_deconstruction?.elements ?? [])
        .filter((el) => Array.isArray(el.bbox) && el.bbox.length === 4)
        .map((el) => ({
          bbox: el.bbox as IdeogramBBox,
          colorPalette: el.color_palette,
        }));

      const res = await fetch('/api/evals/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          pngBase64: afterB64,
          beforePngBase64: beforeB64,
          globalPalette,
          bboxes,
        }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { readonly audit?: EvalPixelAuditMetrics };
      return data.audit ?? null;
    } catch {
      return null;
    }
  }

  async #executeSingleTrial(
    runId: string,
    item: ScheduledTrialWork,
    cfg: EvalRunConfig,
    modelLabel: string,
  ): Promise<EvalTrialRecord> {
    const startMs = Date.now();
    const dim = cfg.megapixelTier === '4mp' ? 2048 : cfg.megapixelTier === '2mp' ? 1408 : 1024;
    const rawPrompt = item.strategy.samplePromptJson ?? '{}';

    const cacheKey = computeTrialCacheKey({
      model: modelLabel,
      prompt: rawPrompt,
      width: dim,
      height: dim,
      steps: 12,
      seed: item.seed,
      strategyId: item.strategy.id,
    });

    if (cfg.batchMode === 'cache-resume') {
      const cached = this.#trialCache.get(cacheKey);
      if (cached) {
        return {
          ...cached,
          id: `${runId}_${item.evalCase.id}_${item.strategy.id}_${item.trialIndex}`,
          runId,
          cacheHit: true,
          durationMs: 1,
          completedAt: new Date().toISOString(),
        };
      }
    }

    // 1. Run non-deterministic LLM / LoRA / Compiler prompt processing
    const processed = await this.#processPromptForStrategy(item, cfg);

    let parsedAfter: Record<string, unknown> = {};
    try {
      parsedAfter = JSON.parse(processed.afterPrompt) as Record<string, unknown>;
    } catch {
      parsedAfter = {};
    }

    const validation = validateCaptionPayload(parsedAfter);
    const schemaValid = validation.valid;
    const compactChars = validation.stats.compactChars;
    const estimatedTokens = validation.stats.estimatedTokens;
    const coherencyConflictCount = processed.coherencyCount + validation.warnings.length;

    let beforeImageUrl: string | undefined;
    let imageUrl: string | undefined;
    let pixelAudit: EvalPixelAuditMetrics | null = null;
    let renderDurationMs = 0;
    let errorMsg: string | null = null;

    // 2. Render Before & After images on ComfyUI whenever not preflight-only and ComfyUI is reachable
    const comfyReachable = Boolean(this.#modelsStatus.get()?.reachable);
    if (cfg.batchMode !== 'preflight-only' && comfyReachable && schemaValid) {
      const renderStart = Date.now();

      // Render Before baseline image (cached by prompt+seed) when there is a before/after prompt delta
      if (processed.beforePrompt && processed.beforePrompt !== processed.afterPrompt) {
        const beforeKey = computeTrialCacheKey({
          model: modelLabel,
          prompt: processed.beforePrompt,
          width: dim,
          height: dim,
          steps: 12,
          seed: item.seed,
          strategyId: 'before-baseline',
        });
        const cachedBefore = this.#beforeImageCache.get(beforeKey);
        if (cachedBefore) {
          beforeImageUrl = cachedBefore;
        } else {
          this.#setStage(`Rendering Before image on ComfyUI (Seed ${item.seed})…`);
          const beforeCompact = JSON.stringify(JSON.parse(processed.beforePrompt));
          const beforeRes = await this.#renderViaComfy({
            compactPrompt: beforeCompact,
            model: modelLabel,
            width: dim,
            height: dim,
            seed: item.seed,
            operation: 'generate',
          });
          if (beforeRes.imageUrl) {
            beforeImageUrl = beforeRes.imageUrl;
            this.#beforeImageCache.set(beforeKey, beforeRes.imageUrl);
          }
        }
      }

      // Render After (processed) image
      this.#setStage(`Rendering After image on ComfyUI (Seed ${item.seed})…`);
      const isInstruction = 'instruction_caption' in parsedAfter;
      const afterRes = await this.#renderViaComfy({
        compactPrompt: validation.compactPrompt,
        model: modelLabel,
        width: dim,
        height: dim,
        seed: item.seed,
        operation: isInstruction ? 'edit' : 'generate',
        referenceImageUrl: isInstruction ? beforeImageUrl : undefined,
      });
      if (afterRes.imageUrl) {
        imageUrl = afterRes.imageUrl;
        this.#setStage('Auditing rendered pixels & palette coverage…');
        pixelAudit = await this.#auditImages(imageUrl, beforeImageUrl, parsedAfter);
      } else if (afterRes.error) {
        errorMsg = afterRes.error;
      }

      renderDurationMs = Date.now() - renderStart;
    }

    // 3. Compute transparent composite score & itemized breakdown from real schema + coherency + pixel audit metrics
    const criteria = cfg.criteria ?? DEFAULT_EVAL_SUCCESS_CRITERIA;
    const scoreBreakdown: EvalScoreCheck[] = [];

    const schemaPts = schemaValid ? 55 : 15;
    scoreBreakdown.push({
      id: 'schema',
      label: 'Schema & Key Order',
      earned: schemaPts,
      max: 55,
      passed: schemaValid,
      reason: schemaValid
        ? 'Valid Ideogram 4.6 Dev sequential JSON grammar.'
        : `Schema validation failed (${validation.errors.length} error${validation.errors.length === 1 ? '' : 's'}): ${validation.errors[0]?.message ?? 'invalid structure'}.`,
    });

    const budgetOk = compactChars <= criteria.maxChars;
    const budgetPts = budgetOk ? 15 : 0;
    scoreBreakdown.push({
      id: 'budget',
      label: 'Char / Token Budget',
      earned: budgetPts,
      max: 15,
      passed: budgetOk,
      reason: budgetOk
        ? `${compactChars.toLocaleString()} / ${criteria.maxChars.toLocaleString()} chars (~${estimatedTokens} tokens).`
        : `Exceeded limit: ${compactChars.toLocaleString()} > ${criteria.maxChars.toLocaleString()} chars.`,
    });

    const coherencyOk = coherencyConflictCount <= criteria.maxCoherencyConflicts;
    const coherencyPts = Math.max(0, 15 - coherencyConflictCount * 5);
    scoreBreakdown.push({
      id: 'coherency',
      label: 'Prompt Coherency',
      earned: coherencyPts,
      max: 15,
      passed: coherencyOk,
      reason:
        coherencyConflictCount === 0
          ? 'Zero stale or conflicting references.'
          : `${coherencyConflictCount} coherency conflict(s) detected (max allowed: ${criteria.maxCoherencyConflicts}).`,
    });

    if (pixelAudit) {
      const palettePts =
        pixelAudit.globalPaletteHitPct !== null
          ? Math.round((pixelAudit.globalPaletteHitPct / 100) * 10)
          : 5;
      scoreBreakdown.push({
        id: 'palette-audit',
        label: 'Pixel Palette Adherence',
        earned: palettePts,
        max: 10,
        passed: palettePts >= 6,
        reason:
          pixelAudit.globalPaletteHitPct !== null
            ? `${Math.round(pixelAudit.globalPaletteHitPct)}% of rendered pixels matched target hex palette.`
            : 'No target hex palette declared; neutral pixel audit.',
      });
      const psnrOk =
        typeof pixelAudit.outsideBBoxPsnrDb === 'number'
          ? pixelAudit.outsideBBoxPsnrDb >= 30
          : true;
      const psnrPts =
        typeof pixelAudit.outsideBBoxPsnrDb === 'number'
          ? pixelAudit.outsideBBoxPsnrDb >= 35
            ? 5
            : pixelAudit.outsideBBoxPsnrDb >= 28
              ? 3
              : 0
          : 5;
      scoreBreakdown.push({
        id: 'locality-audit',
        label: 'Edit Locality (Outside-BBox PSNR)',
        earned: psnrPts,
        max: 5,
        passed: psnrOk,
        reason:
          typeof pixelAudit.outsideBBoxPsnrDb === 'number'
            ? `Outside-BBox PSNR ${pixelAudit.outsideBBoxPsnrDb.toFixed(1)} dB (higher preserves unedited regions).`
            : 'Single-pass generation (no locality comparison required).',
      });
    } else {
      const featurePts =
        (item.strategy.usesSnapback ? 7 : 0) +
        (item.strategy.usesBBoxMask ? 5 : 0) +
        (item.strategy.usesReferenceMultiLatent ? 3 : 0);
      const preflightPts =
        item.strategy.id === 'raw-array-delete' || item.strategy.id === 'no-snapback'
          ? 0
          : Math.min(15, 10 + featurePts);
      scoreBreakdown.push({
        id: 'strategy-controls',
        label: 'Strategy Controls (Pre-Render)',
        earned: preflightPts,
        max: 15,
        passed: preflightPts >= 10,
        reason:
          item.strategy.id === 'raw-array-delete' || item.strategy.id === 'no-snapback'
            ? 'Control baseline intentionally omits Snapback / Coherency normalization.'
            : 'No ComfyUI image audited yet; scored on structural & conditioning configuration.',
      });
    }

    const score = Math.min(
      100,
      Math.max(
        0,
        scoreBreakdown.reduce((acc, c) => acc + c.earned, 0),
      ),
    );

    const meetsCriteria =
      (!criteria.requireSchemaValid || schemaValid) &&
      coherencyConflictCount <= criteria.maxCoherencyConflicts &&
      compactChars <= criteria.maxChars &&
      score >= criteria.minCompositeScore;

    const status: EvalTrialRecord['status'] = errorMsg
      ? 'error'
      : cfg.batchMode === 'preflight-only'
        ? meetsCriteria
          ? 'preflight-only'
          : 'failed'
        : meetsCriteria
          ? 'passed'
          : 'failed';

    const record: EvalTrialRecord = {
      id: `${runId}_${item.evalCase.id}_${item.strategy.id}_${item.trialIndex}`,
      runId,
      suiteId: item.suite.id,
      caseId: item.evalCase.id,
      strategyId: item.strategy.id,
      trialIndex: item.trialIndex,
      seed: item.seed,
      stimulus: item.strategy.stimulus,
      status,
      schemaValid,
      coherencyConflictCount,
      compactChars,
      estimatedTokens,
      durationMs: Math.max(1, Date.now() - startMs),
      llmDurationMs: processed.llmDurationMs,
      renderDurationMs,
      llmProvider: processed.llmProvider,
      ...(processed.llmSummary ? { llmSummary: processed.llmSummary } : {}),
      cacheHit: false,
      compositeScore: score,
      scoreBreakdown,
      ...(processed.beforePrompt ? { beforePrompt: processed.beforePrompt } : {}),
      compiledPrompt: validation.prettyPrompt || processed.afterPrompt,
      ...(beforeImageUrl ? { beforeImageUrl } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      ...(pixelAudit ? { pixelAudit } : {}),
      error: errorMsg,
      completedAt: new Date().toISOString(),
    };

    this.#trialCache.set(cacheKey, record);
    return record;
  }

  async #persistRunToServer(
    run: EvalRunRecord,
  ): Promise<{ readonly persistedToDisk: boolean; readonly diskPath?: string }> {
    if (typeof fetch === 'undefined') return { persistedToDisk: false };
    try {
      const res = await fetch('/api/evals/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ run }),
      });
      if (!res.ok) return { persistedToDisk: false };
      return (await res.json()) as {
        readonly persistedToDisk: boolean;
        readonly diskPath?: string;
      };
    } catch {
      return { persistedToDisk: false };
    }
  }
}
