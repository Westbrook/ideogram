/**
 * Process-global single-writer GPU queue manager for local Node execution.
 *
 * Survives `vite.config.ts` per-request handler recreation and MPA page navigations
 * via `globalThis.__ideogramVisionQueue` with a schema version stamp.
 * Phase 1 uses bounded in-memory buffers (`os.tmpdir()` staging and disk journals are deferred to Phase 2).
 */
import { randomUUID } from 'node:crypto';
import {
  type BatchComparisonRequest,
  type CandidateConfirmationRequest,
  HARVEST_PHASE2_DEFAULTS,
  type SingleImageExtractionRequest,
  VISION_QUEUE_LIMITS,
  type VisionBatchSplitReason,
  type VisionErrorPayload,
  type VisionExtractionErrorCode,
  type VisionExtractorAdapter,
  type VisionJobResponseEnvelope,
  type VisionJobResultPayload,
  type VisionQueuedJobSummary,
  type VisionQueuePausedReason,
  type VisionQueueSnapshot,
} from '../schema/harvest-types.js';
import type { ComfyUiClient } from './comfyui-client.js';
import { isAnyGpuLeaseActive } from './gpu-lease.js';
import { VisionExtractionError } from './vision-extractor.js';
import { VisionQueueOutputJournal } from './vision-queue-journal.js';

const QUEUE_SCHEMA_VERSION = 2;

export type QueuedJobInput =
  | { readonly operation: 'extract'; readonly request: SingleImageExtractionRequest }
  | { readonly operation: 'compare'; readonly request: BatchComparisonRequest }
  | { readonly operation: 'confirm'; readonly request: CandidateConfirmationRequest };

interface InternalJob {
  summary: VisionQueuedJobSummary;
  input: QueuedJobInput | null;
  inputBytes: number;
  result?: VisionJobResultPayload;
  error?: VisionErrorPayload;
  abortController?: AbortController;
  persistedOnly?: boolean;
  readonly waiters: Array<() => void>;
}

export interface VisionQueueManagerConfig {
  readonly schemaVersion?: number;
  readonly enableAsyncVisionQueue?: boolean;
  readonly enableDiskOutputs?: boolean;
  readonly stagingDir?: string;
  readonly extractor: VisionExtractorAdapter & {
    probeDaemonVram?: () => Promise<VisionQueueSnapshot['daemonVram']>;
  };
  readonly comfyClient?: Pick<ComfyUiClient, 'getQueueStatus'>;
  readonly maxPendingJobs?: number;
  readonly maxQueuedBytes?: number;
  readonly maxCompletedBufferJobs?: number;
  readonly completedBufferTtlMs?: number;
  readonly yieldPollIntervalMs?: number;
}

declare global {
  var __ideogramVisionQueue:
    | { readonly version: number; readonly manager: VisionQueueManager }
    | undefined;
}

function measureInputBytes(input: QueuedJobInput): number {
  if (input.operation === 'extract') {
    return input.request.imageBytes.byteLength;
  }
  if (input.operation === 'compare') {
    return input.request.images.reduce((sum, img) => sum + img.imageBytes.byteLength, 0);
  }
  return input.request.items.reduce((sum, item) => sum + item.imageBytes.byteLength, 0);
}

function measureImageCount(input: QueuedJobInput): number {
  if (input.operation === 'extract') return 1;
  if (input.operation === 'compare') return input.request.images.length;
  return input.request.items.length;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export class VisionQueueManager {
  readonly asyncQueueSupported: boolean;
  readonly #maxPendingJobs: number;
  readonly #maxQueuedBytes: number;
  readonly #maxCompletedBufferJobs: number;
  readonly #completedBufferTtlMs: number;
  readonly #yieldPollIntervalMs: number;
  readonly #journal: VisionQueueOutputJournal | null;
  #extractor: VisionQueueManagerConfig['extractor'];
  #comfyClient?: VisionQueueManagerConfig['comfyClient'];

  #running: InternalJob | null = null;
  readonly #pending: InternalJob[] = [];
  readonly #completedBuffer: InternalJob[] = [];
  readonly #byId = new Map<string, InternalJob>();
  #lastModelKey: string | null = null;
  #draining = false;
  #paused = false;
  #runtimePausedReason: VisionQueuePausedReason | null = null;

  constructor(config: VisionQueueManagerConfig) {
    this.asyncQueueSupported = config.enableAsyncVisionQueue !== false;
    this.#extractor = config.extractor;
    this.#comfyClient = config.comfyClient;
    this.#maxPendingJobs = config.maxPendingJobs ?? VISION_QUEUE_LIMITS.maxPendingJobs;
    this.#maxQueuedBytes = config.maxQueuedBytes ?? VISION_QUEUE_LIMITS.maxQueuedBytes;
    this.#maxCompletedBufferJobs =
      config.maxCompletedBufferJobs ?? VISION_QUEUE_LIMITS.maxCompletedBufferJobs;
    this.#completedBufferTtlMs =
      config.completedBufferTtlMs ?? HARVEST_PHASE2_DEFAULTS.completedOutputTtlMs;
    this.#yieldPollIntervalMs = config.yieldPollIntervalMs ?? 1500;

    const useDiskOutputs =
      this.asyncQueueSupported && (config.enableDiskOutputs === true || Boolean(config.stagingDir));
    this.#journal = useDiskOutputs
      ? new VisionQueueOutputJournal({ stagingDir: config.stagingDir })
      : null;

    if (this.#journal) {
      const recovered = this.#journal.loadAndSweepOutputs(this.#completedBufferTtlMs);
      for (const summary of recovered) {
        const job: InternalJob = {
          summary,
          input: null,
          inputBytes: 0,
          persistedOnly: true,
          waiters: [],
        };
        this.#completedBuffer.push(job);
        this.#byId.set(summary.jobId, job);
      }
      this.#pruneCompletedBuffer();
    }
  }

  updateDependencies(
    extractor: VisionQueueManagerConfig['extractor'],
    comfyClient?: VisionQueueManagerConfig['comfyClient'],
  ): void {
    this.#extractor = extractor;
    if (comfyClient) this.#comfyClient = comfyClient;
  }

  #queuedBytes(): number {
    let total = 0;
    if (this.#running) total += this.#running.inputBytes;
    for (const job of this.#pending) total += job.inputBytes;
    for (const job of this.#completedBuffer) {
      total += job.inputBytes;
    }
    return total;
  }

  #pruneCompletedBuffer(): void {
    const now = Date.now();
    while (this.#completedBuffer.length > 0) {
      const oldest = this.#completedBuffer[0]!;
      const completedAtMs = oldest.summary.completedAt ? Date.parse(oldest.summary.completedAt) : 0;
      const expired = completedAtMs > 0 && now - completedAtMs > this.#completedBufferTtlMs;
      const overCap = this.#completedBuffer.length > this.#maxCompletedBufferJobs;
      if (!expired && !overCap) break;
      this.#completedBuffer.shift();
      this.#byId.delete(oldest.summary.jobId);
      this.#journal?.removeJobOutput(oldest.summary.jobId);
    }
  }

  #refreshPendingPositions(): void {
    for (let i = 0; i < this.#pending.length; i += 1) {
      const job = this.#pending[i]!;
      job.summary = { ...job.summary, position: i };
    }
  }

  #persistTerminalJob(job: InternalJob): void {
    if (!this.#journal) return;
    const envelope: VisionJobResponseEnvelope = {
      summary: job.summary,
      ...(job.result !== undefined ? { result: job.result } : {}),
      ...(job.error !== undefined ? { error: job.error } : {}),
    };
    const saved = this.#journal.writeJobOutputAtomic(job.summary.jobId, envelope);
    if (saved) {
      // Drop duplicate payload from heap; getJob() lazy-reads from disk.
      job.result = undefined;
      job.error = undefined;
      job.persistedOnly = true;
    }
  }

  enqueue(
    input: QueuedJobInput,
    options?: { readonly runId?: string; readonly batchReason?: VisionBatchSplitReason },
  ): VisionQueuedJobSummary {
    if (!this.asyncQueueSupported) {
      throw new VisionExtractionError(
        'queue_unavailable',
        'Async local vision queue is disabled on serverless runtimes.',
        input.request.provider,
        input.request.modelId,
      );
    }

    this.#pruneCompletedBuffer();

    if (this.#pending.length >= this.#maxPendingJobs) {
      throw new VisionExtractionError(
        'queue_full',
        `Vision queue pending limit (${this.#maxPendingJobs}) reached.`,
        input.request.provider,
        input.request.modelId,
      );
    }

    const inputBytes = measureInputBytes(input);
    if (this.#queuedBytes() + inputBytes > this.#maxQueuedBytes) {
      throw new VisionExtractionError(
        'storage_full',
        `Vision queue memory cap (${Math.round(this.#maxQueuedBytes / (1024 * 1024))} MB) exceeded.`,
        input.request.provider,
        input.request.modelId,
      );
    }

    const jobId = randomUUID();
    const summary: VisionQueuedJobSummary = {
      jobId,
      ...(options?.runId ? { runId: options.runId } : {}),
      ...(options?.batchReason ? { batchReason: options.batchReason } : {}),
      operation: input.operation,
      provider: input.request.provider,
      modelId: input.request.modelId,
      imageCount: measureImageCount(input),
      phase: 'queued',
      tokensGenerated: 0,
      bisectCount: 0,
      elapsedMs: 0,
      position: this.#pending.length,
      enqueuedAt: new Date().toISOString(),
    };

    const job: InternalJob = {
      summary,
      input,
      inputBytes,
      waiters: [],
    };
    this.#pending.push(job);
    this.#byId.set(jobId, job);
    this.#refreshPendingPositions();
    if (!this.#paused) {
      this.#scheduleDrain();
    }
    return summary;
  }

  getJob(jobId: string): VisionJobResponseEnvelope | null {
    this.#pruneCompletedBuffer();
    const job = this.#byId.get(jobId);
    if (!job) return null;
    if (job.persistedOnly && this.#journal) {
      const fromDisk = this.#journal.readJobOutput(jobId);
      if (fromDisk) {
        return {
          summary: job.summary,
          ...(fromDisk.result !== undefined ? { result: fromDisk.result } : {}),
          ...(fromDisk.error !== undefined ? { error: fromDisk.error } : {}),
        };
      }
    }
    return {
      summary: job.summary,
      ...(job.result !== undefined ? { result: job.result } : {}),
      ...(job.error !== undefined ? { error: job.error } : {}),
    };
  }

  async waitForJob(jobId: string): Promise<VisionJobResponseEnvelope | null> {
    const job = this.#byId.get(jobId);
    if (!job) return null;
    if (
      job.summary.phase === 'completed' ||
      job.summary.phase === 'failed' ||
      job.summary.phase === 'cancelled'
    ) {
      return this.getJob(jobId);
    }
    await new Promise<void>((resolve) => {
      job.waiters.push(resolve);
    });
    return this.getJob(jobId);
  }

  cancelJob(jobId: string): VisionQueuedJobSummary | null {
    const pendingIdx = this.#pending.findIndex((j) => j.summary.jobId === jobId);
    if (pendingIdx >= 0) {
      const [job] = this.#pending.splice(pendingIdx, 1);
      if (!job) return null;
      job.input = null;
      job.inputBytes = 0;
      job.summary = {
        ...job.summary,
        phase: 'cancelled',
        position: null,
        completedAt: new Date().toISOString(),
      };
      this.#completedBuffer.push(job);
      this.#pruneCompletedBuffer();
      this.#refreshPendingPositions();
      for (const resolve of job.waiters.splice(0)) resolve();
      return job.summary;
    }

    if (this.#running && this.#running.summary.jobId === jobId) {
      this.#running.abortController?.abort(new DOMException('Cancelled by client.', 'AbortError'));
      return this.#running.summary;
    }

    return null;
  }

  acknowledgeJobs(jobIds: readonly string[]): number {
    let removed = 0;
    const targets = new Set(jobIds);
    for (let i = this.#completedBuffer.length - 1; i >= 0; i -= 1) {
      const job = this.#completedBuffer[i]!;
      if (targets.has(job.summary.jobId)) {
        this.#completedBuffer.splice(i, 1);
        this.#byId.delete(job.summary.jobId);
        this.#journal?.removeJobOutput(job.summary.jobId);
        removed += 1;
      }
    }
    return removed;
  }

  abortAllForReload(): void {
    for (const job of this.#pending.splice(0)) {
      job.input = null;
      job.inputBytes = 0;
      job.summary = {
        ...job.summary,
        phase: 'cancelled',
        position: null,
        completedAt: new Date().toISOString(),
      };
      for (const resolve of job.waiters.splice(0)) resolve();
      this.#byId.delete(job.summary.jobId);
    }
    if (this.#running) {
      this.#running.abortController?.abort(
        new DOMException('Queue reloaded due to schema version mismatch.', 'AbortError'),
      );
    }
  }

  #computePausedReason(): VisionQueuePausedReason | null {
    if (this.#paused) return 'user';
    if (isAnyGpuLeaseActive()) return 'yielding_to_generation';
    return this.#runtimePausedReason;
  }

  async setPaused(paused: boolean): Promise<VisionQueueSnapshot> {
    this.#paused = paused;
    if (!paused) {
      this.#runtimePausedReason = null;
      if (this.#pending.length > 0) {
        this.#scheduleDrain();
      }
    }
    return this.getSnapshot();
  }

  async getSnapshot(): Promise<VisionQueueSnapshot> {
    this.#pruneCompletedBuffer();
    const daemonVram = this.#extractor.probeDaemonVram
      ? await this.#extractor.probeDaemonVram()
      : {
          ollamaModels: [],
          comfyRunningCount: 0,
          comfyPendingCount: 0,
          sampledAt: new Date().toISOString(),
        };
    const pausedReason = this.#computePausedReason();
    return {
      asyncQueueSupported: this.asyncQueueSupported,
      paused: this.#paused,
      pausedReason,
      daemonVram,
      running: this.#running?.summary ?? null,
      pending: this.#pending.map((j) => j.summary),
      completedBuffer: this.#completedBuffer.map((j) => j.summary),
      queuedBytes: this.#queuedBytes(),
    };
  }

  #pickNextPending(): InternalJob | null {
    if (this.#pending.length === 0) return null;

    // Prioritize interactive `confirm` probes ahead of background extraction/compare waves
    const confirmIdx = this.#pending.findIndex((j) => j.summary.operation === 'confirm');
    if (confirmIdx >= 0) {
      const [job] = this.#pending.splice(confirmIdx, 1);
      this.#refreshPendingPositions();
      return job ?? null;
    }

    if (this.#lastModelKey) {
      const matchIdx = this.#pending.findIndex(
        (j) => `${j.summary.provider}::${j.summary.modelId}` === this.#lastModelKey,
      );
      if (matchIdx >= 0) {
        const [job] = this.#pending.splice(matchIdx, 1);
        this.#refreshPendingPositions();
        return job ?? null;
      }
    }
    const [first] = this.#pending.splice(0, 1);
    this.#refreshPendingPositions();
    return first ?? null;
  }

  #scheduleDrain(): void {
    if (this.#draining) return;
    this.#draining = true;
    queueMicrotask(() => {
      void this.#drainLoop();
    });
  }

  async #isExternalComfyBusy(): Promise<boolean> {
    if (!this.#comfyClient) return false;
    try {
      const status = await this.#comfyClient.getQueueStatus(
        VISION_QUEUE_LIMITS.upstreamProbeTimeoutMs,
      );
      return status.runningCount > 0 || status.pendingCount > 0;
    } catch {
      return false;
    }
  }

  async #drainLoop(): Promise<void> {
    try {
      while (this.#pending.length > 0) {
        // Pre-dequeue checks: pause -> interactive GPU lease -> external ComfyUI queue
        if (this.#paused) {
          this.#runtimePausedReason = null;
          return;
        }
        if (isAnyGpuLeaseActive()) {
          this.#runtimePausedReason = 'yielding_to_generation';
          await sleep(this.#yieldPollIntervalMs);
          continue;
        }
        if (await this.#isExternalComfyBusy()) {
          this.#runtimePausedReason = 'comfy_busy';
          await sleep(this.#yieldPollIntervalMs);
          continue;
        }
        this.#runtimePausedReason = null;

        const job = this.#pickNextPending();
        if (!job) break;
        const input = job.input;
        if (!input) continue;

        const startedAtMs = Date.now();
        const enqueuedAtMs = Date.parse(job.summary.enqueuedAt);
        const queueWaitMs =
          Number.isFinite(enqueuedAtMs) && startedAtMs >= enqueuedAtMs
            ? startedAtMs - enqueuedAtMs
            : 0;
        const modelKey = `${job.summary.provider}::${job.summary.modelId}`;
        const switchedModel = this.#lastModelKey !== null && this.#lastModelKey !== modelKey;
        const abortController = new AbortController();
        job.abortController = abortController;
        job.summary = {
          ...job.summary,
          phase: 'loading_weights',
          position: null,
          queueWaitMs,
          startedAt: new Date(startedAtMs).toISOString(),
          ...(switchedModel ? { batchReason: 'model_switch' as const } : {}),
        };
        this.#running = job;
        this.#lastModelKey = modelKey;

        const onProgress = (event: {
          readonly phase: VisionQueuedJobSummary['phase'];
          readonly tokensGenerated: number;
          readonly bisectCount: number;
          readonly elapsedMs: number;
        }) => {
          job.summary = {
            ...job.summary,
            phase: event.phase,
            tokensGenerated: event.tokensGenerated,
            bisectCount: event.bisectCount,
            elapsedMs: event.elapsedMs,
            ...(event.bisectCount > 0 ? { batchReason: 'retry_bisect' as const } : {}),
          };
        };

        try {
          if (abortController.signal.aborted) {
            throw new DOMException('Job cancelled before dispatch.', 'AbortError');
          }

          let result: VisionJobResultPayload;
          if (input.operation === 'extract') {
            result = await this.#extractor.extractSingle(
              input.request,
              abortController.signal,
              onProgress,
            );
          } else if (input.operation === 'compare') {
            result = await this.#extractor.compareBatch(
              input.request,
              abortController.signal,
              onProgress,
            );
          } else {
            result = await this.#extractor.confirmCandidates(
              input.request,
              abortController.signal,
              onProgress,
            );
          }

          job.result = result;
          job.summary = {
            ...job.summary,
            phase: 'completed',
            elapsedMs: Date.now() - startedAtMs,
            completedAt: new Date().toISOString(),
          };
        } catch (err) {
          const isAbort =
            abortController.signal.aborted ||
            (err instanceof DOMException && err.name === 'AbortError') ||
            (err instanceof Error && err.name === 'AbortError');

          if (isAbort) {
            job.summary = {
              ...job.summary,
              phase: 'cancelled',
              elapsedMs: Date.now() - startedAtMs,
              completedAt: new Date().toISOString(),
            };
          } else {
            const code: VisionExtractionErrorCode =
              err instanceof VisionExtractionError ? err.code : 'model_unreachable';
            const message = err instanceof Error ? err.message : String(err);
            const elapsedMs = Date.now() - startedAtMs;
            job.error = {
              code,
              message,
              provider: job.summary.provider,
              modelId: job.summary.modelId,
            };
            job.summary = {
              ...job.summary,
              phase: 'failed',
              errorCode: code,
              elapsedMs,
              completedAt: new Date().toISOString(),
            };
            console.error(
              `[vision-queue] job ${job.summary.jobId} (${job.summary.operation} ${job.summary.provider}:${job.summary.modelId}) failed [${code}] after ${elapsedMs}ms: ${message}`,
            );
          }
        } finally {
          // Free queued binary payload bytes immediately on terminal state
          job.input = null;
          job.inputBytes = 0;
          job.abortController = undefined;
          this.#running = null;
          this.#persistTerminalJob(job);
          this.#completedBuffer.push(job);
          this.#pruneCompletedBuffer();
          for (const resolve of job.waiters.splice(0)) resolve();
        }
      }
      if (!this.#paused && this.#pending.length === 0) {
        this.#runtimePausedReason = null;
      }
    } finally {
      this.#draining = false;
      if (this.#pending.length > 0 && !this.#paused) {
        this.#scheduleDrain();
      }
    }
  }

  /**
   * Resolves immediately when no `/harvest` inference is currently executing, or waits up to
   * `timeoutMs` for the single in-flight job to settle. Used by `EvalJobOrchestrator` after
   * acquiring an `'eval'` GPU lease so new `/harvest` dequeues remain paused while the running job finishes.
   */
  async waitForRunningJobToSettle(timeoutMs = 60_000): Promise<boolean> {
    const active = this.#running;
    if (!active) return true;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), Math.max(50, timeoutMs));
      active.waiters.push(() => done(true));
    });
  }
}

export function getOrCreateProcessVisionQueue(
  config: VisionQueueManagerConfig,
): VisionQueueManager {
  const version = config.schemaVersion ?? QUEUE_SCHEMA_VERSION;
  const existing = globalThis.__ideogramVisionQueue;
  if (existing && existing.version === version) {
    existing.manager.updateDependencies(config.extractor, config.comfyClient);
    return existing.manager;
  }
  if (existing && existing.version !== version) {
    existing.manager.abortAllForReload();
  }
  const manager = new VisionQueueManager({
    ...config,
    enableDiskOutputs: config.enableDiskOutputs ?? config.enableAsyncVisionQueue !== false,
  });
  globalThis.__ideogramVisionQueue = { version, manager };
  return manager;
}

export function resetProcessVisionQueueForTests(): void {
  globalThis.__ideogramVisionQueue?.manager.abortAllForReload();
  globalThis.__ideogramVisionQueue = undefined;
}
