/**
 * Signal-backed reactive state store and batch runner for the `/evals` workbench.
 * Strictly SSR-safe: never touches `window`, `document`, or `indexedDB` at module evaluation.
 */
import { Signal } from 'signal-polyfill';
import type { DiffusionBearModelsStatus } from '../schema/ideogram-types.js';
import { validateCaptionPayload } from '../schema/ideogram-validator.js';
import type { OllamaServiceStatus } from '../server/ollama-client.js';
import {
  CANONICAL_SEED_BANK,
  computeTrialCacheKey,
  EVAL_RUN_PRESETS,
  type EvalBatchMode,
  type EvalCaseSpec,
  type EvalRunConfig,
  type EvalRunPresetId,
  type EvalRunRecord,
  type EvalSeedPolicy,
  type EvalStimulusMode,
  type EvalStrategySpec,
  type EvalStrategySummary,
  type EvalSuiteBaseline,
  type EvalSuiteSpec,
  type EvalTrialRecord,
  SEEDED_EVAL_SUITES,
  summarizeEvalTrials,
} from './eval-metrics.js';

export interface IdeogramEvalsBootstrap {
  readonly modelsStatus?: DiffusionBearModelsStatus;
  readonly ollamaStatus?: OllamaServiceStatus;
  readonly initialRuns?: readonly EvalRunRecord[];
  readonly initialBaselines?: Readonly<Record<string, EvalSuiteBaseline>>;
}

export interface EvalRunnerProgress {
  readonly phase: 'idle' | 'running' | 'paused';
  readonly completedTrials: number;
  readonly totalTrials: number;
  readonly cacheHits: number;
  readonly currentLabel: string;
}

export interface IdeogramEvalsSnapshot {
  readonly suites: readonly EvalSuiteSpec[];
  readonly selectedSuiteId: string;
  readonly stimulusFilter: 'all' | EvalStimulusMode;
  readonly searchQuery: string;
  readonly config: EvalRunConfig;
  readonly modelsStatus: DiffusionBearModelsStatus | null;
  readonly ollamaStatus: OllamaServiceStatus | null;
  readonly runs: readonly EvalRunRecord[];
  readonly selectedRunId: string | null;
  readonly baselines: Readonly<Record<string, EvalSuiteBaseline>>;
  readonly activeRun: EvalRunRecord | null;
  readonly activeSummaries: readonly EvalStrategySummary[];
  readonly filteredCases: readonly EvalCaseSpec[];
  readonly runnerProgress: EvalRunnerProgress;
  readonly inspectedKey: string | null;
  readonly statusMessage: string | null;
}

interface ScheduledTrialWork {
  readonly suite: EvalSuiteSpec;
  readonly evalCase: EvalCaseSpec;
  readonly strategy: EvalStrategySpec;
  readonly trialIndex: number;
  readonly seed: number;
}

const DEFAULT_CONFIG: EvalRunConfig = Object.freeze({
  presetId: 'standard',
  trialsN: 3,
  targetK: 3,
  seedPolicy: 'canonical-bank',
  batchMode: 'preflight-only',
  megapixelTier: '1mp',
});

export class IdeogramEvalsStore {
  readonly #suites = new Signal.State<readonly EvalSuiteSpec[]>(SEEDED_EVAL_SUITES);
  readonly #selectedSuiteId = new Signal.State<string>('all');
  readonly #stimulusFilter = new Signal.State<'all' | EvalStimulusMode>('all');
  readonly #searchQuery = new Signal.State<string>('');
  readonly #config = new Signal.State<EvalRunConfig>(DEFAULT_CONFIG);
  readonly #modelsStatus = new Signal.State<DiffusionBearModelsStatus | null>(null);
  readonly #ollamaStatus = new Signal.State<OllamaServiceStatus | null>(null);
  readonly #runs = new Signal.State<readonly EvalRunRecord[]>([]);
  readonly #selectedRunId = new Signal.State<string | null>(null);
  readonly #baselines = new Signal.State<Readonly<Record<string, EvalSuiteBaseline>>>({});
  readonly #runnerProgress = new Signal.State<EvalRunnerProgress>({
    phase: 'idle',
    completedTrials: 0,
    totalTrials: 0,
    cacheHits: 0,
    currentLabel: '',
  });
  readonly #inspectedKey = new Signal.State<string | null>(null);
  readonly #statusMessage = new Signal.State<string | null>(null);

  readonly #trialCache = new Map<string, EvalTrialRecord>();
  #pauseRequested = false;
  #cancelRequested = false;

  readonly filteredCases: Signal.Computed<readonly EvalCaseSpec[]>;
  readonly activeRun: Signal.Computed<EvalRunRecord | null>;
  readonly activeSummaries: Signal.Computed<readonly EvalStrategySummary[]>;
  readonly snapshot: Signal.Computed<IdeogramEvalsSnapshot>;

  constructor(bootstrap?: IdeogramEvalsBootstrap) {
    if (bootstrap?.modelsStatus) this.#modelsStatus.set(bootstrap.modelsStatus);
    if (bootstrap?.ollamaStatus) this.#ollamaStatus.set(bootstrap.ollamaStatus);
    if (bootstrap?.initialRuns && bootstrap.initialRuns.length > 0) {
      this.#runs.set([...bootstrap.initialRuns]);
      this.#selectedRunId.set(bootstrap.initialRuns[0]?.runId ?? null);
    }
    if (bootstrap?.initialBaselines) {
      this.#baselines.set({ ...bootstrap.initialBaselines });
    }

    this.filteredCases = new Signal.Computed(() => {
      const suiteId = this.#selectedSuiteId.get();
      const stim = this.#stimulusFilter.get();
      const q = this.#searchQuery.get().trim().toLowerCase();
      const out: EvalCaseSpec[] = [];
      for (const suite of this.#suites.get()) {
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
      );
    });

    this.snapshot = new Signal.Computed<IdeogramEvalsSnapshot>(() => ({
      suites: this.#suites.get(),
      selectedSuiteId: this.#selectedSuiteId.get(),
      stimulusFilter: this.#stimulusFilter.get(),
      searchQuery: this.#searchQuery.get(),
      config: this.#config.get(),
      modelsStatus: this.#modelsStatus.get(),
      ollamaStatus: this.#ollamaStatus.get(),
      runs: this.#runs.get(),
      selectedRunId: this.#selectedRunId.get(),
      baselines: this.#baselines.get(),
      activeRun: this.activeRun.get(),
      activeSummaries: this.activeSummaries.get(),
      filteredCases: this.filteredCases.get(),
      runnerProgress: this.#runnerProgress.get(),
      inspectedKey: this.#inspectedKey.get(),
      statusMessage: this.#statusMessage.get(),
    }));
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
    void this.#persistRunToServer(nextRun);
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
      // Breadth-first across trialIndex so Seed #1 completes for all strategies first
      for (let tIdx = 0; tIdx < cfg.trialsN; tIdx += 1) {
        for (const evalCase of cases) {
          const suite = suitesById.get(evalCase.suiteId);
          if (!suite) continue;
          for (const strategy of evalCase.strategies) {
            queue.push({ suite, evalCase, strategy, trialIndex: tIdx, seed: pickSeed(tIdx) });
          }
        }
      }
    } else if (cfg.batchMode === 'vram-two-phase') {
      // Phase A: Ollama / MagicPrompt LLM strategies first; Phase B: Static/Compiler strategies
      const llmWork: ScheduledTrialWork[] = [];
      const staticWork: ScheduledTrialWork[] = [];
      for (const evalCase of cases) {
        const suite = suitesById.get(evalCase.suiteId);
        if (!suite) continue;
        for (const strategy of evalCase.strategies) {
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
          for (let tIdx = 0; tIdx < cfg.trialsN; tIdx += 1) {
            queue.push({ suite, evalCase, strategy, trialIndex: tIdx, seed: pickSeed(tIdx) });
          }
        }
      }
    }

    return queue;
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
    const suiteIds = Array.from(new Set(work.map((w) => w.suite.id)));
    const modelLabel =
      this.#modelsStatus.get()?.recommendedModel ?? 'ideogram_4.6_int8_convrot.safetensors';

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
    });

    for (let i = 0; i < work.length; i += 1) {
      while (this.#pauseRequested && !this.#cancelRequested) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (this.#cancelRequested) break;

      const item = work[i]!;
      this.#runnerProgress.set({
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
    });
    this.#statusMessage.set(
      diskResult.persistedToDisk
        ? `Completed ${trials.length} trial(s) and saved to ${diskResult.diskPath}.`
        : `Completed ${trials.length} trial(s) (${cacheHits} cache hits).`,
    );
    return currentRun;
  }

  async #executeSingleTrial(
    runId: string,
    item: ScheduledTrialWork,
    cfg: EvalRunConfig,
    modelLabel: string,
  ): Promise<EvalTrialRecord> {
    const startMs = Date.now();
    const rawPrompt = item.strategy.samplePromptJson ?? '{}';
    const dim = cfg.megapixelTier === '4mp' ? 2048 : cfg.megapixelTier === '2mp' ? 1408 : 1024;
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

    let parsed: unknown = {};
    try {
      parsed = JSON.parse(rawPrompt);
    } catch {
      parsed = {};
    }

    const validation = validateCaptionPayload(parsed);
    const schemaValid = validation.valid;
    const compactChars = validation.stats.compactChars;
    const estimatedTokens = validation.stats.estimatedTokens;
    const coherencyConflictCount = validation.warnings.length;

    // Score deterministic preflight + strategy architectural capabilities
    let score = schemaValid ? 78 : 20;
    if (compactChars <= 6200) score += 8;
    if (item.strategy.usesSnapback) score += 7;
    if (item.strategy.usesBBoxMask) score += 5;
    if (item.strategy.usesReferenceMultiLatent) score += 3;
    if (item.strategy.id === 'raw-array-delete' || item.strategy.id === 'no-snapback') {
      score = Math.max(30, score - 28);
    }
    score = Math.min(100, Math.max(0, score - coherencyConflictCount * 4));

    let imageUrl: string | undefined;
    let status: EvalTrialRecord['status'] =
      cfg.batchMode === 'preflight-only'
        ? schemaValid && score >= 65
          ? 'preflight-only'
          : 'failed'
        : schemaValid && score >= 65
          ? 'passed'
          : 'failed';
    let errorMsg: string | null = null;

    // When NOT preflight-only and ComfyUI is reachable, execute live generation against /api/generate
    const comfyReachable = Boolean(this.#modelsStatus.get()?.reachable);
    if (
      cfg.batchMode !== 'preflight-only' &&
      comfyReachable &&
      schemaValid &&
      typeof fetch !== 'undefined'
    ) {
      try {
        const fd = new FormData();
        fd.set('operation', item.strategy.usesReferenceMultiLatent ? 'edit' : 'generate');
        fd.set('model', modelLabel);
        fd.set('width', String(dim));
        fd.set('height', String(dim));
        fd.set('steps', '12');
        fd.set('seed', String(item.seed));
        fd.set('wait', 'true');
        fd.set('prompt_json', validation.compactPrompt);
        const res = await fetch('/api/generate', {
          method: 'POST',
          headers: { Accept: 'application/json' },
          body: fd,
        });
        if (res.ok) {
          const data = (await res.json()) as {
            readonly result?: { readonly imageUrl?: string };
          };
          imageUrl = data.result?.imageUrl;
          status = imageUrl ? 'passed' : status;
        } else {
          const err = (await res.json().catch(() => ({}))) as { readonly error?: string };
          errorMsg = err.error ?? `Generation returned HTTP ${res.status}.`;
        }
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Live ComfyUI trial failed.';
      }
    }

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
      cacheHit: false,
      compositeScore: score,
      compiledPrompt: validation.prettyPrompt || rawPrompt,
      ...(imageUrl ? { imageUrl } : {}),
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
