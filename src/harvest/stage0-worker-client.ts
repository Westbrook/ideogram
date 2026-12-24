/**
 * SSR-safe client wrapper around the single Stage 0 module Web Worker.
 *
 * Queues requests sequentially against one lazy worker to keep peak decoded `ImageBitmap`
 * memory low, and falls back asynchronously to main-thread implementations of all four
 * operations when `Worker` or `OffscreenCanvas` is unavailable.
 */
import type { HarvestCropRecipe } from '../schema/harvest-types.js';
import { renderBBoxCropBlob } from './crop-quality.js';
import { extractPngEmbeddedMeta } from './png-metadata.js';
import {
  measureElementPalettes,
  renderLabeledComparisonThumb,
  runStage0PixelPass,
  type Stage0PassOptions,
} from './stage0-pixel-pass.js';
import type {
  Stage0RunResult,
  Stage0WorkerRequest,
  Stage0WorkerResponse,
} from './stage0-worker.js';

export interface Stage0WorkerClient {
  runStage0(
    blob: Blob,
    options?: Stage0PassOptions,
    signal?: AbortSignal,
  ): Promise<Stage0RunResult>;
  measureElementPalettes(
    blob: Blob,
    boxes: readonly (readonly [number, number, number, number])[],
    signal?: AbortSignal,
  ): Promise<readonly (readonly string[])[]>;
  sliceCrop(blob: Blob, recipe: HarvestCropRecipe, signal?: AbortSignal): Promise<Blob>;
  renderLabeledComparisonThumb(
    blob: Blob,
    label: string,
    maxLongEdge?: number,
    signal?: AbortSignal,
  ): Promise<Blob>;
  dispose(): void;
}

function canUseModuleWorker(): boolean {
  return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Stage 0 request aborted.', 'AbortError');
  }
}

export function createStage0WorkerClient(): Stage0WorkerClient {
  let worker: Worker | null = null;
  let workerBroken = false;
  let nextId = 1;
  const pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (reason: unknown) => void;
    }
  >();

  const ensureWorker = (): Worker | null => {
    if (workerBroken || !canUseModuleWorker()) return null;
    if (!worker) {
      try {
        worker = new Worker(new URL('./stage0-worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (event: MessageEvent<Stage0WorkerResponse>) => {
          const msg = event.data;
          const entry = pending.get(msg.id);
          if (!entry) return;
          pending.delete(msg.id);
          if (msg.ok) {
            entry.resolve(msg.result);
          } else {
            entry.reject(new Error(msg.error));
          }
        };
        worker.onerror = (err) => {
          workerBroken = true;
          const reason = new Error(err.message || 'Stage 0 worker failed.');
          for (const [, entry] of pending) {
            entry.reject(reason);
          }
          pending.clear();
          worker?.terminate();
          worker = null;
        };
      } catch {
        workerBroken = true;
        return null;
      }
    }
    return worker;
  };

  const send = <T>(
    build: (id: number) => { request: Stage0WorkerRequest; transfer: Transferable[] },
    signal?: AbortSignal,
  ): Promise<T> => {
    throwIfAborted(signal);
    const activeWorker = ensureWorker();
    if (!activeWorker) {
      return Promise.reject(new Error('STAGE0_WORKER_UNAVAILABLE'));
    }
    const id = nextId;
    nextId += 1;
    const { request, transfer } = build(id);

    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        pending.delete(id);
        reject(new DOMException('Stage 0 request aborted.', 'AbortError'));
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(value as T);
        },
        reject: (reason) => {
          signal?.removeEventListener('abort', onAbort);
          reject(reason);
        },
      });
      activeWorker.postMessage(request, transfer);
    });
  };

  return {
    async runStage0(blob, options, signal) {
      throwIfAborted(signal);
      if (canUseModuleWorker() && !workerBroken) {
        const buffer = await blob.arrayBuffer();
        throwIfAborted(signal);
        try {
          return await send<Stage0RunResult>(
            (id) => ({
              request: { id, op: 'runStage0', bytes: buffer, mimeType: blob.type, options },
              transfer: [buffer],
            }),
            signal,
          );
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          if (!(err instanceof Error) || err.message !== 'STAGE0_WORKER_UNAVAILABLE') {
            throw err;
          }
        }
      }
      const embeddedMeta = options?.skipMidProxy
        ? null
        : extractPngEmbeddedMeta(new Uint8Array(await blob.arrayBuffer()));
      const output = await runStage0PixelPass(blob, options);
      return {
        report: output.report,
        mid1024Blob: output.mid1024Blob,
        thumb256Blob: output.thumb256Blob,
        embeddedMeta,
      };
    },

    async measureElementPalettes(blob, boxes, signal) {
      throwIfAborted(signal);
      if (canUseModuleWorker() && !workerBroken) {
        const buffer = await blob.arrayBuffer();
        throwIfAborted(signal);
        try {
          return await send<readonly (readonly string[])[]>(
            (id) => ({
              request: {
                id,
                op: 'measureElementPalettes',
                bytes: buffer,
                mimeType: blob.type,
                boxes,
              },
              transfer: [buffer],
            }),
            signal,
          );
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          if (!(err instanceof Error) || err.message !== 'STAGE0_WORKER_UNAVAILABLE') {
            throw err;
          }
        }
      }
      return measureElementPalettes(blob, boxes);
    },

    async sliceCrop(blob, recipe, signal) {
      throwIfAborted(signal);
      if (canUseModuleWorker() && !workerBroken) {
        const buffer = await blob.arrayBuffer();
        throwIfAborted(signal);
        try {
          return await send<Blob>(
            (id) => ({
              request: { id, op: 'sliceCrop', bytes: buffer, mimeType: blob.type, recipe },
              transfer: [buffer],
            }),
            signal,
          );
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          if (!(err instanceof Error) || err.message !== 'STAGE0_WORKER_UNAVAILABLE') {
            throw err;
          }
        }
      }
      return renderBBoxCropBlob(blob, recipe);
    },

    async renderLabeledComparisonThumb(blob, label, maxLongEdge, signal) {
      throwIfAborted(signal);
      if (canUseModuleWorker() && !workerBroken) {
        const buffer = await blob.arrayBuffer();
        throwIfAborted(signal);
        try {
          return await send<Blob>(
            (id) => ({
              request: {
                id,
                op: 'renderLabeledComparisonThumb',
                bytes: buffer,
                mimeType: blob.type,
                label,
                maxLongEdge,
              },
              transfer: [buffer],
            }),
            signal,
          );
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          if (!(err instanceof Error) || err.message !== 'STAGE0_WORKER_UNAVAILABLE') {
            throw err;
          }
        }
      }
      return renderLabeledComparisonThumb(blob, label, maxLongEdge);
    },

    dispose() {
      const reason = new DOMException('Stage 0 worker disposed.', 'AbortError');
      for (const [, entry] of pending) {
        entry.reject(reason);
      }
      pending.clear();
      worker?.terminate();
      worker = null;
    },
  };
}

let sharedWorkerInstance: Stage0WorkerClient | null = null;
let sharedWorkerHandle: Stage0WorkerClient | null = null;
let sharedIdleTimer: ReturnType<typeof setTimeout> | null = null;
let sharedActiveRequests = 0;

function clearSharedIdleTimer(): void {
  if (sharedIdleTimer !== null) {
    clearTimeout(sharedIdleTimer);
    sharedIdleTimer = null;
  }
}

function trackSharedCall<T>(run: (client: Stage0WorkerClient) => Promise<T>): Promise<T> {
  clearSharedIdleTimer();
  if (!sharedWorkerInstance) {
    sharedWorkerInstance = createStage0WorkerClient();
  }
  sharedActiveRequests += 1;
  return run(sharedWorkerInstance).finally(() => {
    sharedActiveRequests = Math.max(0, sharedActiveRequests - 1);
  });
}

/**
 * Returns an SSR-safe handle backed by a single shared lazy Stage 0 worker.
 * Calling `dispose()` on the returned handle is a safe no-op so unmounting a drawer
 * or `/harvest` store cannot terminate an active worker shared with background sync.
 */
export function getSharedStage0WorkerClient(): Stage0WorkerClient {
  if (!sharedWorkerHandle) {
    sharedWorkerHandle = {
      runStage0(blob, options, signal) {
        return trackSharedCall((client) => client.runStage0(blob, options, signal));
      },
      measureElementPalettes(blob, boxes, signal) {
        return trackSharedCall((client) => client.measureElementPalettes(blob, boxes, signal));
      },
      sliceCrop(blob, recipe, signal) {
        return trackSharedCall((client) => client.sliceCrop(blob, recipe, signal));
      },
      renderLabeledComparisonThumb(blob, label, maxLongEdge, signal) {
        return trackSharedCall((client) =>
          client.renderLabeledComparisonThumb(blob, label, maxLongEdge, signal),
        );
      },
      dispose() {
        // Non-destructive on shared handle; use disposeIdleSharedStage0Worker() when idle.
      },
    };
  }
  return sharedWorkerHandle;
}

/**
 * Schedules disposal of the shared Stage 0 worker after an idle delay when no requests
 * are in flight. Passing `delayMs = 0` disposes immediately if idle.
 */
export function disposeIdleSharedStage0Worker(delayMs = 10_000): void {
  clearSharedIdleTimer();
  const cleanup = () => {
    sharedIdleTimer = null;
    if (sharedActiveRequests > 0) return;
    sharedWorkerInstance?.dispose();
    sharedWorkerInstance = null;
  };
  if (delayMs <= 0) {
    cleanup();
    return;
  }
  if (typeof setTimeout === 'function') {
    sharedIdleTimer = setTimeout(cleanup, delayMs);
  }
}
