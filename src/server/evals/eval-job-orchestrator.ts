/**
 * Durable FIFO job orchestrator, crash-recovery engine, single-GPU turn coordinator,
 * and multiplexed SSE broadcaster for local `/evals` runs.
 *
 * Anchored in a directory-keyed `globalThis.__ideogramEvalRuntimes` registry so Vite
 * per-request SSR module reloads share one orchestrator/storage/staging instance while
 * isolated Vitest runs stay completely separate.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  COMFY_RECOVERY_HISTORY_MAX_ITEMS,
  type EvalCreateJobRequest,
  type EvalGpuState,
  type EvalQueueJob,
  type EvalQueueSnapshotResponse,
  type EvalQueueSseEvent,
  type EvalRunInputBundle,
  isTerminalEvalJobStatus,
  MAX_CONSECUTIVE_STEP_CRASHES,
  MAX_QUEUED_EVAL_JOBS,
  MAX_SSE_SUBSCRIBERS,
  MAX_STEP_ATTEMPTS,
  MAX_TERMINAL_JOB_HISTORY,
  type QueueJobSummary,
  SSE_REPLAY_RING_SIZE,
  toQueueJobSummary,
} from '../../evals/eval-queue-types.js';
import type { EvalRunRecord, EvalTrialRecord } from '../../state/eval-metrics.js';
import { EvalResultsStorage } from '../eval-results-storage.js';
import {
  acquireEvalLease,
  getActiveInteractiveRoutes,
  isExternalInteractiveLeaseActive,
} from '../gpu-lease.js';
import { setPinnedKeysForRoot } from '../reference-deriver.js';
import type { VisionQueueManager } from '../vision-queue.js';
import type { EvalExecutionPort } from './eval-execution-port.js';
import { EvalStagingError, EvalStagingStore } from './eval-staging-store.js';
import { buildEvalWavePlan, recomputeRunSummaries } from './eval-wave-executors.js';

interface QueueIndexFile {
  readonly version: 1;
  readonly seq: number;
  readonly jobIds: readonly string[];
}

export interface LocalEvalRuntime {
  readonly runtimeKey: string;
  readonly resultsStorage: EvalResultsStorage;
  readonly stagingStore: EvalStagingStore;
  readonly orchestrator: EvalJobOrchestrator;
}

const RUNTIMES_GLOBAL_KEY = '__ideogramEvalRuntimes';

function getRuntimeRegistry(): Map<string, LocalEvalRuntime> {
  const host = globalThis as Record<string, unknown>;
  if (!(host[RUNTIMES_GLOBAL_KEY] instanceof Map)) {
    host[RUNTIMES_GLOBAL_KEY] = new Map<string, LocalEvalRuntime>();
  }
  return host[RUNTIMES_GLOBAL_KEY] as Map<string, LocalEvalRuntime>;
}

export function resetProcessEvalRuntimesForTests(): void {
  const map = getRuntimeRegistry();
  for (const rt of map.values()) {
    rt.orchestrator.shutdownImmediate();
  }
  map.clear();
}

export interface EvalJobOrchestratorOptions {
  readonly resultsStorage: EvalResultsStorage;
  readonly stagingStore: EvalStagingStore;
  readonly port: EvalExecutionPort;
  readonly derivedCacheRootDir?: string;
  readonly visionQueue?: Pick<VisionQueueManager, 'waitForRunningJobToSettle'>;
  readonly getLegacyComfyJobsForRun?: (runId: string) => readonly string[];
  readonly deleteLegacyComfyJobsForRun?: (runId: string) => void;
  readonly yieldPollIntervalMs?: number;
  readonly nowMs?: () => number;
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const dir = dirname(filePath);
  const tmpPath = join(dir, `.${basename(filePath)}.${randomUUID()}.part`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const fh = await open(tmpPath, 'w', 0o600);
  try {
    await fh.writeFile(`${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await fh.datasync();
  } finally {
    await fh.close();
  }
  try {
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

function writeJsonAtomicSync(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(dir, `.${basename(filePath)}.${randomUUID()}.part`);
  const fd = openSync(tmpPath, 'w', 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, filePath);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) {
      resolvePromise();
      return;
    }
    const timer = setTimeout(resolvePromise, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolvePromise();
      },
      { once: true },
    );
  });
}

function makeJobId(): string {
  return `job_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
}

interface SseSubscriber {
  readonly id: symbol;
  readonly send: (event: EvalQueueSseEvent) => void;
  readonly close: () => void;
}

export class EvalJobOrchestrator {
  readonly resultsStorage: EvalResultsStorage;
  readonly stagingStore: EvalStagingStore;
  readonly #derivedCacheRootDir: string;
  readonly #yieldPollMs: number;
  readonly #nowMs: () => number;
  readonly #serverBootId = randomUUID();

  #port: EvalExecutionPort;
  #visionQueue?: Pick<VisionQueueManager, 'waitForRunningJobToSettle'>;
  #getLegacyComfyJobsForRun?: (runId: string) => readonly string[];
  #deleteLegacyComfyJobsForRun?: (runId: string) => void;

  #seq = 0;
  #jobOrder: string[] = [];
  #jobs = new Map<string, EvalQueueJob>();
  #gpuState: EvalGpuState = 'idle';
  #draining = false;
  #recovered = false;
  #halted = false;
  #activeAbortController: AbortController | null = null;
  #activeJobId: string | null = null;

  readonly #replayRing: EvalQueueSseEvent[] = [];
  readonly #subscribers = new Map<symbol, SseSubscriber>();

  constructor(options: EvalJobOrchestratorOptions) {
    this.resultsStorage = options.resultsStorage;
    this.stagingStore = options.stagingStore;
    this.#port = options.port;
    this.#derivedCacheRootDir = resolve(
      options.derivedCacheRootDir ??
        process.env.IDEOGRAM_DERIVED_CACHE_DIR ??
        'evals-fixtures/.derived-cache',
    );
    this.#visionQueue = options.visionQueue;
    this.#getLegacyComfyJobsForRun = options.getLegacyComfyJobsForRun;
    this.#deleteLegacyComfyJobsForRun = options.deleteLegacyComfyJobsForRun;
    this.#yieldPollMs = options.yieldPollIntervalMs ?? 250;
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  updateDependencies(deps: {
    readonly port?: EvalExecutionPort;
    readonly visionQueue?: Pick<VisionQueueManager, 'waitForRunningJobToSettle'>;
    readonly getLegacyComfyJobsForRun?: (runId: string) => readonly string[];
    readonly deleteLegacyComfyJobsForRun?: (runId: string) => void;
  }): void {
    if (deps.port) this.#port = deps.port;
    if (deps.visionQueue) this.#visionQueue = deps.visionQueue;
    if (deps.getLegacyComfyJobsForRun) this.#getLegacyComfyJobsForRun = deps.getLegacyComfyJobsForRun;
    if (deps.deleteLegacyComfyJobsForRun) {
      this.#deleteLegacyComfyJobsForRun = deps.deleteLegacyComfyJobsForRun;
    }
  }

  get queueIndexPath(): string {
    return join(this.stagingStore.runtimeDir, 'queue-index.json');
  }

  get jobsDir(): string {
    return join(this.stagingStore.runtimeDir, 'jobs');
  }

  #jobFilePath(jobId: string): string {
    return join(this.jobsDir, `${jobId}.json`);
  }

  async #persistIndex(): Promise<void> {
    const data: QueueIndexFile = {
      version: 1,
      seq: this.#seq,
      jobIds: [...this.#jobOrder],
    };
    await writeJsonAtomic(this.queueIndexPath, data);
  }

  async #persistJob(job: EvalQueueJob): Promise<void> {
    this.#jobs.set(job.jobId, job);
    await writeJsonAtomic(this.#jobFilePath(job.jobId), job);
  }

  async #pruneTerminalJobs(): Promise<void> {
    const terminal = this.#jobOrder
      .map((id) => this.#jobs.get(id))
      .filter((j): j is EvalQueueJob => Boolean(j && isTerminalEvalJobStatus(j.status)));
    if (terminal.length <= MAX_TERMINAL_JOB_HISTORY) return;
    const toRemove = terminal.slice(0, terminal.length - MAX_TERMINAL_JOB_HISTORY);
    const removeSet = new Set(toRemove.map((j) => j.jobId));
    this.#jobOrder = this.#jobOrder.filter((id) => !removeSet.has(id));
    for (const id of removeSet) {
      this.#jobs.delete(id);
      await unlink(this.#jobFilePath(id)).catch(() => {});
    }
    await this.#persistIndex();
  }

  #emitEvent(
    event:
      | Omit<Extract<EvalQueueSseEvent, { type: 'queue_updated' }>, 'seq'>
      | Omit<Extract<EvalQueueSseEvent, { type: 'job_progress' }>, 'seq'>
      | Omit<Extract<EvalQueueSseEvent, { type: 'trial_checkpointed' }>, 'seq'>
      | Omit<Extract<EvalQueueSseEvent, { type: 'run_updated' }>, 'seq'>
      | Omit<Extract<EvalQueueSseEvent, { type: 'resync_required' }>, 'seq'>,
  ): EvalQueueSseEvent {
    this.#seq += 1;
    const full = { ...event, seq: this.#seq } as EvalQueueSseEvent;
    this.#replayRing.push(full);
    if (this.#replayRing.length > SSE_REPLAY_RING_SIZE) {
      this.#replayRing.splice(0, this.#replayRing.length - SSE_REPLAY_RING_SIZE);
    }
    for (const sub of this.#subscribers.values()) {
      try {
        sub.send(full);
      } catch {
        // Subscriber may be closing
      }
    }
    return full;
  }

  #listSummaries(): QueueJobSummary[] {
    let pos = 0;
    const out: QueueJobSummary[] = [];
    for (const id of this.#jobOrder) {
      const job = this.#jobs.get(id);
      if (!job) continue;
      const isActive = !isTerminalEvalJobStatus(job.status);
      out.push(toQueueJobSummary(job, isActive ? pos++ : -1));
    }
    return out;
  }

  #emitQueueUpdated(): void {
    this.#emitEvent({
      type: 'queue_updated',
      gpuState: this.#gpuState,
      activeRouteTags: getActiveInteractiveRoutes(this.#nowMs()),
      jobs: this.#listSummaries(),
    });
  }

  #nonTerminalRunIds(): Set<string> {
    const out = new Set<string>();
    for (const job of this.#jobs.values()) {
      if (!isTerminalEvalJobStatus(job.status)) {
        out.add(job.runId);
      }
    }
    return out;
  }

  #syncDerivedPinnedKeys(): void {
    const pinned = new Set<string>();
    for (const job of this.#jobs.values()) {
      if (!isTerminalEvalJobStatus(job.status)) {
        for (const k of job.pinnedDerivedCacheKeys) pinned.add(k);
      }
    }
    setPinnedKeysForRoot(this.#derivedCacheRootDir, pinned);
  }

  async #runGc(): Promise<void> {
    const { runs } = await this.resultsStorage.listRuns(100);
    const indexedById = new Map(runs.map((r) => [r.runId, r]));
    await this.stagingStore.sweepUnreferencedBlobs(this.#nonTerminalRunIds(), indexedById);
    this.#syncDerivedPinnedKeys();
  }

  async getQueueSnapshot(evalQueueSupported = true): Promise<EvalQueueSnapshotResponse> {
    if (!evalQueueSupported) {
      return {
        seq: 0,
        evalQueueSupported: false,
        gpuState: 'idle',
        activeRouteTags: [],
        jobs: [],
        stagingSummary: null,
      };
    }
    await this.#loadStateOnce();
    const { runs } = await this.resultsStorage.listRuns(100);
    const indexedById = new Map(runs.map((r) => [r.runId, r]));
    const stagingSummary = await this.stagingStore.getStatusSummary(
      this.#nonTerminalRunIds(),
      indexedById,
    );
    return {
      seq: this.#seq,
      evalQueueSupported: true,
      gpuState: this.#gpuState,
      activeRouteTags: getActiveInteractiveRoutes(this.#nowMs()),
      jobs: this.#listSummaries(),
      stagingSummary,
    };
  }

  subscribeSse(
    sinceSeq: number | null,
    handlers: {
      readonly send: (event: EvalQueueSseEvent) => void;
      readonly close: () => void;
    },
  ): () => void {
    if (this.#subscribers.size >= MAX_SSE_SUBSCRIBERS) {
      const oldestKey = this.#subscribers.keys().next().value as symbol | undefined;
      if (oldestKey) {
        const oldest = this.#subscribers.get(oldestKey);
        this.#subscribers.delete(oldestKey);
        oldest?.close();
      }
    }

    const id = Symbol('sse');
    const sub: SseSubscriber = { id, send: handlers.send, close: handlers.close };
    this.#subscribers.set(id, sub);

    if (sinceSeq !== null && Number.isFinite(sinceSeq) && sinceSeq >= 0) {
      const earliest = this.#replayRing[0]?.seq ?? this.#seq + 1;
      if (sinceSeq < this.#seq && sinceSeq < earliest - 1 && this.#replayRing.length > 0) {
        handlers.send({
          seq: this.#seq,
          type: 'resync_required',
          earliestSeq: earliest,
          latestSeq: this.#seq,
        });
      } else {
        for (const ev of this.#replayRing) {
          if (ev.seq > sinceSeq) {
            handlers.send(ev);
          }
        }
      }
    } else {
      handlers.send({
        seq: this.#seq,
        type: 'queue_updated',
        gpuState: this.#gpuState,
        activeRouteTags: getActiveInteractiveRoutes(this.#nowMs()),
        jobs: this.#listSummaries(),
      });
    }

    return () => {
      this.#subscribers.delete(id);
    };
  }

  async #loadStateOnce(): Promise<void> {
    if (this.#recovered) return;
    await this.stagingStore.ensureDirs();
    await mkdir(this.jobsDir, { recursive: true, mode: 0o700 });
    await this.resultsStorage.sweepOrphanTempFiles();

    try {
      const raw = await readFile(this.queueIndexPath, 'utf8');
      const parsed = JSON.parse(raw) as QueueIndexFile;
      if (parsed && Array.isArray(parsed.jobIds)) {
        this.#seq = Number.isFinite(parsed.seq) ? parsed.seq : 0;
        this.#jobOrder = [...parsed.jobIds];
      }
    } catch {
      this.#jobOrder = [];
    }

    const loadedIds = new Set<string>();
    try {
      const files = await readdir(this.jobsDir);
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const raw = await readFile(join(this.jobsDir, file), 'utf8');
          const job = JSON.parse(raw) as EvalQueueJob;
          if (job?.jobId) {
            this.#jobs.set(job.jobId, job);
            loadedIds.add(job.jobId);
          }
        } catch {
          // ignore corrupt job file
        }
      }
    } catch {
      // ignore missing jobsDir
    }

    // Reconcile index order with disk job files
    this.#jobOrder = this.#jobOrder.filter((id) => loadedIds.has(id));
    for (const id of loadedIds) {
      if (!this.#jobOrder.includes(id)) {
        this.#jobOrder.push(id);
      }
    }

    this.#recovered = true;
    await this.#runGc();
  }

  /**
   * Eagerly loads persisted queue state on server boot, handles interrupted `activeStep`
   * crash/ComfyUI recovery, and resumes FIFO draining.
   */
  async recoverAndStart(): Promise<void> {
    this.#halted = false;
    await this.#loadStateOnce();

    for (const id of this.#jobOrder) {
      const job = this.#jobs.get(id);
      if (!job) continue;
      if (job.status === 'running') {
        const updated: EvalQueueJob = {
          ...job,
          status: 'queued',
        };
        await this.#persistJob(updated);
      }
    }
    this.#scheduleDrain();
  }

  hasActiveJobForRun(runId: string): boolean {
    for (const job of this.#jobs.values()) {
      if (job.runId === runId && !isTerminalEvalJobStatus(job.status)) {
        return true;
      }
    }
    return false;
  }

  async enqueueJob(
    req: EvalCreateJobRequest,
  ): Promise<{ readonly seq: number; readonly job: QueueJobSummary; readonly run: EvalRunRecord }> {
    await this.#loadStateOnce();

    const activeCount = Array.from(this.#jobs.values()).filter(
      (j) => !isTerminalEvalJobStatus(j.status),
    ).length;
    if (activeCount >= MAX_QUEUED_EVAL_JOBS) {
      throw new EvalStagingError(
        429,
        'eval_queue_full',
        `Eval queue cap (${MAX_QUEUED_EVAL_JOBS}) reached.`,
      );
    }

    const nowIso = new Date(this.#nowMs()).toISOString();
    const runId = req.kind === 'eval-initial-run' ? req.inputBundle.runId : req.runId;
    if (this.hasActiveJobForRun(runId)) {
      throw new EvalStagingError(
        409,
        'run_job_already_active',
        `Run "${runId}" already has an active or queued server job.`,
      );
    }

    let run: EvalRunRecord;
    let bundle: EvalRunInputBundle | null;
    if (req.kind === 'eval-initial-run') {
      bundle = req.inputBundle;
      const missing = await this.stagingStore.findMissingHashes([
        ...bundle.referencedBlobHashes,
        ...bundle.previewBlobHashes,
      ]);
      if (missing.length > 0) {
        throw new EvalStagingError(
          409,
          'staged_blob_missing',
          `Missing staged input blobs: ${missing.join(', ')}`,
        );
      }
      await this.stagingStore.saveRunInputBundle(bundle);
      run = {
        runId: bundle.runId,
        trackKind: bundle.trackKind,
        startedAt: nowIso,
        status: 'queued',
        suiteIds: bundle.suites.map((s) => s.id),
        config: bundle.config,
        modelLabel: bundle.modelLabel,
        trials: [],
        summaries: [],
        strategyLabels: bundle.strategyLabels,
        inputsState:
          bundle.referencedBlobHashes.length > 0
            ? 'pinned'
            : bundle.previewBlobHashes.length > 0
              ? 'preview_only'
              : 'not_required',
      };
      await this.resultsStorage.saveRun(run);
    } else {
      const existing = await this.resultsStorage.readRun(runId);
      if (!existing) {
        throw new EvalStagingError(404, 'run_not_found', `Eval run "${runId}" not found.`);
      }
      bundle = await this.stagingStore.readRunInputBundle(runId);
      if (req.kind === 'eval-retry-trials' && bundle && bundle.referencedBlobHashes.length > 0) {
        const missing = await this.stagingStore.findMissingHashes(bundle.referencedBlobHashes);
        if (missing.length > 0) {
          throw new EvalStagingError(
            409,
            'staged_blob_missing',
            `Cannot retry "${runId}": missing staged blobs ${missing.join(', ')}`,
          );
        }
      }
      run = { ...existing, status: 'queued' };
      await this.resultsStorage.saveRun(run);
    }

    const job: EvalQueueJob = {
      jobId: makeJobId(),
      kind: req.kind,
      runId,
      ...(run.trackKind ? { trackKind: run.trackKind } : {}),
      suiteIds: run.suiteIds,
      ...(req.kind === 'eval-retry-trials' && req.targetTrialIds
        ? { targetTrialIds: req.targetTrialIds }
        : {}),
      ...(req.kind === 'eval-retry-trials' && req.forceRender ? { forceRender: true } : {}),
      ...(req.kind === 'eval-rescore' && req.criteria ? { rescoreCriteria: req.criteria } : {}),
      ...(req.kind === 'eval-sidecar-pass' && typeof req.sidecarThreshold === 'number'
        ? { sidecarThreshold: req.sidecarThreshold }
        : {}),
      status: 'queued',
      enqueuedAt: nowIso,
      pinnedBlobHashes: bundle ? [...bundle.referencedBlobHashes] : [],
      pinnedDerivedCacheKeys: [],
      cursor: {
        currentWaveIndex: 0,
        totalWaves: 1,
        waveLabel: 'Queued',
        completedStepKeys: [],
      },
      activeStep: null,
      submittedComfyPromptIds: [],
      consecutiveStepCrashes: 0,
    };

    this.#jobOrder.push(job.jobId);
    await this.#persistJob(job);
    await this.#persistIndex();

    // Release upload session lease atomically upon commit so clean short runs sweep immediately.
    if (req.kind === 'eval-initial-run' || req.kind === 'eval-retry-trials') {
      this.stagingStore.releaseUploadSession(req.uploadSessionId);
    }

    this.#syncDerivedPinnedKeys();
    const summary = this.#listSummaries().find((s) => s.jobId === job.jobId)!;
    this.#emitQueueUpdated();
    this.#scheduleDrain();
    return { seq: this.#seq, job: summary, run };
  }

  async pauseJob(jobId: string): Promise<QueueJobSummary | null> {
    await this.#loadStateOnce();
    const job = this.#jobs.get(jobId);
    if (!job || isTerminalEvalJobStatus(job.status)) return null;
    const updated: EvalQueueJob =
      job.status === 'running'
        ? { ...job, pauseRequested: true }
        : { ...job, status: 'paused', pauseRequested: false };
    await this.#persistJob(updated);
    this.#emitQueueUpdated();
    return this.#listSummaries().find((s) => s.jobId === jobId) ?? null;
  }

  async resumeJob(jobId: string): Promise<QueueJobSummary | null> {
    await this.#loadStateOnce();
    const job = this.#jobs.get(jobId);
    if (!job || (job.status !== 'paused' && !job.pauseRequested)) return null;
    const updated: EvalQueueJob = { ...job, status: 'queued', pauseRequested: false };
    await this.#persistJob(updated);
    this.#emitQueueUpdated();
    this.#scheduleDrain();
    return this.#listSummaries().find((s) => s.jobId === jobId) ?? null;
  }

  async cancelJob(jobId: string): Promise<QueueJobSummary | null> {
    await this.#loadStateOnce();
    const job = this.#jobs.get(jobId);
    if (!job || isTerminalEvalJobStatus(job.status)) return null;

    if (this.#activeJobId === jobId) {
      this.#activeAbortController?.abort();
    }

    if (job.submittedComfyPromptIds.length > 0) {
      await this.#port.cancelComfyPrompts(job.submittedComfyPromptIds).catch(() => {});
    }

    const nowIso = new Date(this.#nowMs()).toISOString();
    const updated: EvalQueueJob = {
      ...job,
      status: 'cancelled',
      completedAt: nowIso,
      activeStep: null,
      pauseRequested: false,
    };
    await this.#persistJob(updated);

    const run = await this.resultsStorage.readRun(job.runId);
    if (run) {
      await this.resultsStorage.saveRun({
        ...run,
        status: 'cancelled',
        completedAt: nowIso,
      });
    }

    await this.#pruneTerminalJobs();
    await this.#runGc();
    this.#emitQueueUpdated();
    return this.#listSummaries().find((s) => s.jobId === jobId) ?? null;
  }

  /**
   * Cancels any active/queued job for `runId`, purges union of legacy `eval_run_id` ComfyUI prompts
   * and `submittedComfyPromptIds`, removes run files & staging bundle, and sweeps blobs.
   */
  async deleteRunAndPurge(runId: string): Promise<{
    readonly deleted: boolean;
    readonly purgedComfyPending: number;
    readonly interruptedComfyRunning: boolean;
  }> {
    await this.#loadStateOnce();
    const promptIds = new Set<string>(this.#getLegacyComfyJobsForRun?.(runId) ?? []);

    for (const job of this.#jobs.values()) {
      if (job.runId !== runId) continue;
      for (const pid of job.submittedComfyPromptIds) promptIds.add(pid);
      if (!isTerminalEvalJobStatus(job.status)) {
        if (this.#activeJobId === job.jobId) {
          this.#activeAbortController?.abort();
        }
        await this.#persistJob({
          ...job,
          status: 'cancelled',
          completedAt: new Date(this.#nowMs()).toISOString(),
          activeStep: null,
        });
      }
    }

    let purgedComfyPending = 0;
    let interruptedComfyRunning = false;
    if (promptIds.size > 0) {
      const cancelled = await this.#port.cancelComfyPrompts([...promptIds]).catch(() => ({
        deletedPending: 0,
        interruptedRunning: false,
      }));
      purgedComfyPending = cancelled.deletedPending;
      interruptedComfyRunning = cancelled.interruptedRunning;
    }
    this.#deleteLegacyComfyJobsForRun?.(runId);

    const { deleted } = await this.resultsStorage.deleteRun(runId);
    await this.stagingStore.deleteRunInputBundle(runId);
    await this.#runGc();
    this.#emitQueueUpdated();
    return { deleted, purgedComfyPending, interruptedComfyRunning };
  }

  /**
   * Synchronously stamps `activeStep.cleanShutdown = true` on the active job and closes
   * open SSE streams so process restarts do not count toward the 2-strike crash quarantine.
   */
  markCleanShutdown(): void {
    this.#halted = true;
    this.#activeAbortController?.abort();
    if (this.#activeJobId) {
      const job = this.#jobs.get(this.#activeJobId);
      if (job?.activeStep) {
        const stamped: EvalQueueJob = {
          ...job,
          activeStep: { ...job.activeStep, cleanShutdown: true },
        };
        this.#jobs.set(job.jobId, stamped);
        try {
          writeJsonAtomicSync(this.#jobFilePath(job.jobId), stamped);
        } catch {
          // Best-effort shutdown stamp
        }
      }
    }
    for (const sub of this.#subscribers.values()) {
      try {
        sub.close();
      } catch {
        // ignore
      }
    }
    this.#subscribers.clear();
  }

  /**
   * Test hook simulating an abrupt `SIGKILL` crash without setting `cleanShutdown: true`
   * and without cancelling ComfyUI prompts.
   */
  haltForCrashSimulation(): void {
    this.#halted = true;
    this.#activeAbortController?.abort();
    for (const sub of this.#subscribers.values()) {
      try {
        sub.close();
      } catch {
        // ignore
      }
    }
    this.#subscribers.clear();
  }

  shutdownImmediate(): void {
    this.markCleanShutdown();
  }

  #scheduleDrain(): void {
    if (this.#draining || this.#halted) return;
    void this.#drainLoop();
  }

  async #drainLoop(): Promise<void> {
    if (this.#draining || this.#halted) return;
    this.#draining = true;
    try {
      while (!this.#halted) {
        const nextJob = this.#jobOrder
          .map((id) => this.#jobs.get(id))
          .find((j): j is EvalQueueJob => Boolean(j && j.status === 'queued'));
        if (!nextJob) {
          this.#gpuState = 'idle';
          this.#emitQueueUpdated();
          break;
        }
        await this.#executeJob(nextJob);
      }
    } finally {
      this.#draining = false;
    }
  }

  async #executeJob(initialJob: EvalQueueJob): Promise<void> {
    let job: EvalQueueJob = {
      ...initialJob,
      status: 'running',
      startedAt: initialJob.startedAt ?? new Date(this.#nowMs()).toISOString(),
    };
    this.#activeJobId = job.jobId;
    const abortController = new AbortController();
    this.#activeAbortController = abortController;
    await this.#persistJob(job);

    let releaseEvalLease: (() => void) | null = acquireEvalLease('eval-orchestrator', job.runId);
    let lastDomain: 'ollama' | 'comfy' | 'cpu' | null = null;

    try {
      const bundle = await this.stagingStore.readRunInputBundle(job.runId);
      let run = await this.resultsStorage.readRun(job.runId);
      if (!bundle || !run) {
        throw new Error(`Missing run or input bundle for "${job.runId}".`);
      }

      if (this.#visionQueue) {
        this.#gpuState = 'waiting_for_vision_queue';
        this.#emitQueueUpdated();
        await this.#visionQueue.waitForRunningJobToSettle(60_000);
      }

      // Check interrupted activeStep from previous process lifetime
      let resumeForStepKey: { stepKey: string; promptId: string } | null = null;
      if (job.activeStep && job.activeStep.serverBootId !== this.#serverBootId) {
        const prev = job.activeStep;
        let adoptedPromptId = prev.comfyPromptId;
        if (!adoptedPromptId && prev.runtimeTag.startsWith('comfy:')) {
          const found = await this.#port
            .findComfyPromptByStepKey(prev.stepKey, COMFY_RECOVERY_HISTORY_MAX_ITEMS)
            .catch(() => null);
          if (found) adoptedPromptId = found.promptId;
        }
        if (adoptedPromptId) {
          resumeForStepKey = { stepKey: prev.stepKey, promptId: adoptedPromptId };
          job = {
            ...job,
            activeStep: {
              ...prev,
              comfyPromptId: adoptedPromptId,
              serverBootId: this.#serverBootId,
              stepAttemptCount: Math.max(1, prev.stepAttemptCount),
            },
          };
          await this.#persistJob(job);
        } else if (prev.cleanShutdown) {
          job = {
            ...job,
            activeStep: {
              ...prev,
              stepAttemptCount: Math.max(0, prev.stepAttemptCount - 1),
              cleanShutdown: false,
              serverBootId: this.#serverBootId,
            },
          };
          await this.#persistJob(job);
        } else if (prev.stepAttemptCount >= MAX_STEP_ATTEMPTS) {
          // 2-strike crash quarantine
          const quarantinedAt = new Date(this.#nowMs()).toISOString();
          const dirty = new Set<string>();
          let nextTrials: EvalTrialRecord[] = [...run.trials];
          const reason = `Quarantined after ${prev.stepAttemptCount} unrecovered server crashes during ${prev.runtimeTag} (${prev.stepKey}).`;

          if (prev.affectedTrialIds.length > 0) {
            for (const tid of prev.affectedTrialIds) {
              const existing = nextTrials.find((t) => t.id === tid);
              if (existing && existing.status === 'passed') continue;
              const qTrial: EvalTrialRecord = existing
                ? {
                    ...existing,
                    status: 'infra_error',
                    quarantinedCrashCount: prev.stepAttemptCount,
                    error: reason,
                    completedAt: quarantinedAt,
                  }
                : {
                    id: tid,
                    runId: run.runId,
                    suiteId: run.suiteIds[0] ?? 'unknown',
                    caseId: tid,
                    strategyId: tid,
                    trialIndex: 0,
                    seed: prev.seed,
                    stimulus: 'static-json',
                    status: 'infra_error',
                    schemaValid: false,
                    coherencyConflictCount: 0,
                    compactChars: 0,
                    estimatedTokens: 0,
                    durationMs: 0,
                    cacheHit: false,
                    compositeScore: 0,
                    compiledPrompt: '',
                    quarantinedCrashCount: prev.stepAttemptCount,
                    error: reason,
                    completedAt: quarantinedAt,
                  };
              nextTrials = [
                ...nextTrials.filter((t) => t.id !== tid),
                qTrial,
              ];
              dirty.add(tid);
            }
          }

          const nextCrashes = job.consecutiveStepCrashes + 1;
          run = recomputeRunSummaries({ ...run, trials: nextTrials }, bundle);
          await this.resultsStorage.saveRun(run, undefined, { dirtyTrialIds: dirty });

          if (nextCrashes >= MAX_CONSECUTIVE_STEP_CRASHES) {
            const haltedRun: EvalRunRecord = {
              ...run,
              status: 'halted_crash_loop',
              completedAt: quarantinedAt,
            };
            await this.resultsStorage.saveRun(haltedRun);
            job = {
              ...job,
              status: 'failed',
              completedAt: quarantinedAt,
              activeStep: null,
              consecutiveStepCrashes: nextCrashes,
              error: `Halted run after ${nextCrashes} consecutive unrecovered step crashes.`,
            };
            await this.#persistJob(job);
            this.#emitEvent({ type: 'run_updated', run: haltedRun });
            await this.#pruneTerminalJobs();
            await this.#runGc();
            this.#emitQueueUpdated();
            return;
          }

          job = {
            ...job,
            activeStep: null,
            consecutiveStepCrashes: nextCrashes,
            warning: prev.affectedTrialIds.length === 0 ? reason : job.warning,
            cursor: {
              ...job.cursor,
              completedStepKeys: [...job.cursor.completedStepKeys, prev.stepKey],
            },
          };
          await this.#persistJob(job);
        }
      }

      const plan = buildEvalWavePlan(job, bundle, run, this.#port);
      job = {
        ...job,
        cursor: { ...job.cursor, totalWaves: plan.totalWaves },
      };
      await this.#persistJob(job);
      run = { ...run, status: 'running' };
      await this.resultsStorage.saveRun(run);
      this.#emitQueueUpdated();

      for (const step of plan.steps) {
        if (this.#halted || abortController.signal.aborted) {
          return;
        }
        if (job.cursor.completedStepKeys.includes(step.stepKey)) {
          continue;
        }

        // Cooperative pause at step boundary (releases GPU lease while holding FIFO head)
        const latestJob = this.#jobs.get(job.jobId);
        if (latestJob?.pauseRequested) {
          if (releaseEvalLease) {
            releaseEvalLease();
            releaseEvalLease = null;
          }
          job = {
            ...job,
            status: 'paused',
            pauseRequested: false,
            activeStep: null,
          };
          await this.#persistJob(job);
          run = { ...run, status: 'paused' };
          await this.resultsStorage.saveRun(run);
          this.#emitQueueUpdated();
          return;
        }

        // Yield cooperatively to interactive studio routes or external ComfyUI queue
        while (!this.#halted && !abortController.signal.aborted) {
          if (isExternalInteractiveLeaseActive(this.#nowMs())) {
            if (releaseEvalLease) {
              releaseEvalLease();
              releaseEvalLease = null;
            }
            this.#gpuState = 'yielding_to_interactive';
            this.#emitQueueUpdated();
            await sleep(this.#yieldPollMs, abortController.signal);
            continue;
          }
          if (step.domain === 'ollama') {
            const qDepth = await this.#port.getComfyQueueDepth().catch(() => 0);
            if (qDepth > 0) {
              if (releaseEvalLease) {
                releaseEvalLease();
                releaseEvalLease = null;
              }
              this.#gpuState = 'yielding_to_comfy';
              this.#emitQueueUpdated();
              await sleep(this.#yieldPollMs, abortController.signal);
              continue;
            }
          }
          if (!releaseEvalLease) {
            releaseEvalLease = acquireEvalLease('eval-orchestrator', job.runId);
          }
          break;
        }

        if (this.#halted || abortController.signal.aborted) {
          return;
        }

        // Wave-boundary VRAM handoff
        if (lastDomain && step.domain !== 'cpu' && lastDomain !== step.domain) {
          this.#gpuState = 'handoff';
          this.#emitQueueUpdated();
          if (lastDomain === 'ollama' && step.domain === 'comfy') {
            await this.#port.unloadAllOllamaModels(abortController.signal);
          } else if (lastDomain === 'comfy' && step.domain === 'ollama') {
            await this.#port.freeComfyMemory(abortController.signal);
          }
        }
        if (step.domain !== 'cpu') {
          lastDomain = step.domain;
        }

        const wasHandoff = this.#gpuState === 'handoff';
        this.#gpuState = 'running';
        if (wasHandoff) {
          this.#emitQueueUpdated();
        }
        const prevAttempts =
          job.activeStep?.stepKey === step.stepKey ? job.activeStep.stepAttemptCount : 0;
        const nextAttempt =
          resumeForStepKey?.stepKey === step.stepKey
            ? Math.max(1, prevAttempts)
            : prevAttempts + 1;

        job = {
          ...job,
          cursor: {
            ...job.cursor,
            currentWaveIndex: step.waveIndex,
            waveLabel: step.waveLabel,
          },
          activeStep: {
            stepKey: step.stepKey,
            stepKind: step.stepKind,
            waveIndex: step.waveIndex,
            affectedTrialIds: step.affectedTrialIds,
            seed: step.seed,
            runtimeTag: step.runtimeTag,
            stepAttemptCount: nextAttempt,
            startedAt: new Date(this.#nowMs()).toISOString(),
            serverBootId: this.#serverBootId,
            ...(resumeForStepKey?.stepKey === step.stepKey
              ? { comfyPromptId: resumeForStepKey.promptId }
              : {}),
          },
        };
        await this.#persistJob(job);
        this.#emitEvent({
          type: 'job_progress',
          job: this.#listSummaries().find((s) => s.jobId === job.jobId)!,
        });

        try {
          const outcome = await step.run(
            {
              jobId: job.jobId,
              runId: job.runId,
              stepKey: step.stepKey,
              seed: step.seed,
              signal: abortController.signal,
              ...(resumeForStepKey?.stepKey === step.stepKey
                ? { resumePromptId: resumeForStepKey.promptId }
                : {}),
              onPromptSubmitted: async (promptId) => {
                const submitted = Array.from(
                  new Set([...job.submittedComfyPromptIds, promptId]),
                );
                job = {
                  ...job,
                  submittedComfyPromptIds: submitted,
                  activeStep: job.activeStep
                    ? { ...job.activeStep, comfyPromptId: promptId }
                    : null,
                };
                await this.#persistJob(job);
              },
            },
            run,
            job,
          );
          resumeForStepKey = null;

          run = recomputeRunSummaries({ ...run, trials: outcome.trials }, bundle);
          await this.resultsStorage.saveRun(run, undefined, {
            ...(outcome.dirtyTrialIds ? { dirtyTrialIds: outcome.dirtyTrialIds } : {}),
          });

          if (outcome.dirtyTrialIds) {
            for (const tid of outcome.dirtyTrialIds) {
              const t = run.trials.find((item) => item.id === tid);
              if (t) {
                this.#emitEvent({ type: 'trial_checkpointed', runId: run.runId, trial: t });
              }
            }
          }

          job = {
            ...job,
            activeStep: null,
            consecutiveStepCrashes: 0,
            cursor: {
              ...job.cursor,
              completedStepKeys: [...job.cursor.completedStepKeys, step.stepKey],
            },
            ...(outcome.waveIntermediatesPatch
              ? {
                  waveIntermediates: {
                    ...(job.waveIntermediates ?? {}),
                    ...outcome.waveIntermediatesPatch,
                  },
                }
              : {}),
            ...(outcome.adoptedComfyPromptId
              ? {
                  submittedComfyPromptIds: Array.from(
                    new Set([...job.submittedComfyPromptIds, outcome.adoptedComfyPromptId]),
                  ),
                }
              : {}),
          };
          await this.#persistJob(job);
        } catch (stepError) {
          if (this.#halted || abortController.signal.aborted) {
            return;
          }
          const message =
            stepError instanceof Error ? stepError.message : 'Step execution failed.';
          const nowIso = new Date(this.#nowMs()).toISOString();
          const dirty = new Set<string>();
          let nextTrials = [...run.trials];
          if (step.affectedTrialIds.length > 0) {
            for (const tid of step.affectedTrialIds) {
              const existing = nextTrials.find((t) => t.id === tid);
              const failedTrial: EvalTrialRecord = existing
                ? { ...existing, status: 'infra_error', error: message, completedAt: nowIso }
                : {
                    id: tid,
                    runId: run.runId,
                    suiteId: run.suiteIds[0] ?? 'unknown',
                    caseId: tid,
                    strategyId: tid,
                    trialIndex: 0,
                    seed: step.seed,
                    stimulus: 'static-json',
                    status: 'infra_error',
                    schemaValid: false,
                    coherencyConflictCount: 0,
                    compactChars: 0,
                    estimatedTokens: 0,
                    durationMs: 0,
                    cacheHit: false,
                    compositeScore: 0,
                    compiledPrompt: '',
                    error: message,
                    completedAt: nowIso,
                  };
              nextTrials = [...nextTrials.filter((t) => t.id !== tid), failedTrial];
              dirty.add(tid);
            }
          }
          run = recomputeRunSummaries({ ...run, trials: nextTrials }, bundle);
          await this.resultsStorage.saveRun(run, undefined, { dirtyTrialIds: dirty });
          job = {
            ...job,
            activeStep: null,
            warning: step.affectedTrialIds.length === 0 ? message : job.warning,
            cursor: {
              ...job.cursor,
              completedStepKeys: [...job.cursor.completedStepKeys, step.stepKey],
            },
          };
          await this.#persistJob(job);
        }
      }

      // Job finished cleanly: persist final run status and retention metadata
      // before flipping the queue job to 'completed' so observers never see a
      // completed job pointing at a still-'running' run.json.
      const completedAt = new Date(this.#nowMs()).toISOString();
      const finalRunBase: EvalRunRecord = {
        ...run,
        status: 'completed',
        completedAt,
      };
      await this.resultsStorage.saveRun(finalRunBase);
      const finishedJob: EvalQueueJob = {
        ...job,
        status: 'completed',
        completedAt,
        activeStep: null,
        cursor: { ...job.cursor, waveLabel: 'Completed' },
      };
      await this.#persistJob(finishedJob);
      await this.#pruneTerminalJobs();
      await this.#runGc();
      const inputsMeta = await this.stagingStore.computeRunInputsState(finalRunBase, false);
      const finalRun: EvalRunRecord = {
        ...finalRunBase,
        inputsState: inputsMeta.inputsState,
        ...(inputsMeta.inputsExpiresAt ? { inputsExpiresAt: inputsMeta.inputsExpiresAt } : {}),
        ...(inputsMeta.missingInputHashes
          ? { missingInputHashes: inputsMeta.missingInputHashes }
          : {}),
      };
      await this.resultsStorage.saveRun(finalRun);
      this.#emitEvent({ type: 'run_updated', run: finalRun });
      this.#emitQueueUpdated();
    } catch (error) {
      if (this.#halted || abortController.signal.aborted) {
        return;
      }
      const message = error instanceof Error ? error.message : 'Eval job failed unexpectedly.';
      const completedAt = new Date(this.#nowMs()).toISOString();
      job = {
        ...job,
        status: 'failed',
        completedAt,
        activeStep: null,
        error: message,
      };
      await this.#persistJob(job);
      const run = await this.resultsStorage.readRun(job.runId);
      if (run) {
        await this.resultsStorage.saveRun({
          ...run,
          status: 'cancelled',
          completedAt,
        });
      }
      await this.#pruneTerminalJobs();
      await this.#runGc();
      this.#emitQueueUpdated();
    } finally {
      if (releaseEvalLease) {
        releaseEvalLease();
      }
      if (this.#activeJobId === job.jobId) {
        this.#activeJobId = null;
        this.#activeAbortController = null;
      }
      this.#syncDerivedPinnedKeys();
    }
  }
}

export function getOrCreateLocalEvalRuntime(options: {
  readonly evalsResultsDir: string;
  readonly evalRuntimeDir: string;
  readonly derivedCacheRootDir?: string;
  readonly port: EvalExecutionPort;
  readonly visionQueue?: Pick<VisionQueueManager, 'waitForRunningJobToSettle'>;
  readonly getLegacyComfyJobsForRun?: (runId: string) => readonly string[];
  readonly deleteLegacyComfyJobsForRun?: (runId: string) => void;
  readonly nowMs?: () => number;
  readonly isolate?: boolean;
}): LocalEvalRuntime {
  const resultsDir = resolve(options.evalsResultsDir);
  const runtimeDir = resolve(options.evalRuntimeDir);
  const runtimeKey = `${resultsDir}::${runtimeDir}`;

  if (options.isolate) {
    const resultsStorage = new EvalResultsStorage(resultsDir);
    const stagingStore = new EvalStagingStore({ runtimeDir, nowMs: options.nowMs });
    const orchestrator = new EvalJobOrchestrator({
      resultsStorage,
      stagingStore,
      port: options.port,
      derivedCacheRootDir: options.derivedCacheRootDir,
      visionQueue: options.visionQueue,
      getLegacyComfyJobsForRun: options.getLegacyComfyJobsForRun,
      deleteLegacyComfyJobsForRun: options.deleteLegacyComfyJobsForRun,
      nowMs: options.nowMs,
    });
    return { runtimeKey, resultsStorage, stagingStore, orchestrator };
  }

  const registry = getRuntimeRegistry();
  const existing = registry.get(runtimeKey);
  if (existing) {
    existing.orchestrator.updateDependencies({
      port: options.port,
      visionQueue: options.visionQueue,
      getLegacyComfyJobsForRun: options.getLegacyComfyJobsForRun,
      deleteLegacyComfyJobsForRun: options.deleteLegacyComfyJobsForRun,
    });
    return existing;
  }

  const resultsStorage = new EvalResultsStorage(resultsDir);
  const stagingStore = new EvalStagingStore({ runtimeDir, nowMs: options.nowMs });
  const orchestrator = new EvalJobOrchestrator({
    resultsStorage,
    stagingStore,
    port: options.port,
    derivedCacheRootDir: options.derivedCacheRootDir,
    visionQueue: options.visionQueue,
    getLegacyComfyJobsForRun: options.getLegacyComfyJobsForRun,
    deleteLegacyComfyJobsForRun: options.deleteLegacyComfyJobsForRun,
    nowMs: options.nowMs,
  });
  const created: LocalEvalRuntime = { runtimeKey, resultsStorage, stagingStore, orchestrator };
  registry.set(runtimeKey, created);
  return created;
}
