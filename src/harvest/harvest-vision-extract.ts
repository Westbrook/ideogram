/**
 * Shared SSR-safe, bundle-isolated drawer Vision Pass client and observation finalizer.
 *
 * Isolates drawer jobs from `/harvest` board jobs via consumer-scoped `runId` values
 * (`drawer:<sessionId>` vs. `harvest-board:<projectId>`) so open `/harvest` tabs never
 * steal or prematurely ACK drawer jobs from `completedBuffer`.
 */
import {
  HARVEST_PHASE2_DEFAULTS,
  type HarvestObservation,
  type HarvestObservationRecord,
  type VisionJobResponseEnvelope,
  type VisionQueueSnapshot,
} from '../schema/harvest-types.js';
import { listBoxedElements } from '../state/harvest-eval-color.js';
import { saveObservationIfAbsentByJobId } from '../state/harvest-storage.js';
import { buildRawBBoxCropRecipe, evaluateCropQuality } from './crop-quality.js';
import { getSharedStage0WorkerClient, type Stage0WorkerClient } from './stage0-worker-client.js';

export interface DrawerVisionStatusResult {
  readonly available: boolean;
  readonly modelId: string | null;
  readonly reason?: string;
}

function delayWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Vision Pass aborted.', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Vision Pass aborted.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function formatVisionError(status: number, code?: string, fallback?: string): string {
  if (status === 429 || code === 'queue_full') {
    return 'Local vision queue is full. Wait for an active job to finish and try again.';
  }
  if (status === 404 || code === 'model_not_installed') {
    return 'Required vision model is not installed in Ollama.';
  }
  if (status === 501 || code === 'queue_unavailable') {
    return 'Local vision queue is unavailable on this deployment.';
  }
  if (status === 502 || code === 'model_unreachable') {
    return 'Local Ollama vision service is unreachable.';
  }
  return fallback || `Vision Pass failed (HTTP ${status}).`;
}

/**
 * Probes `GET /api/vision/status` with a bounded timeout (`1500 ms`) and enables the drawer
 * **Run Vision Pass** action only when `asyncQueueSupported === true` and at least one
 * installed model reports `supportsVision === true`.
 */
export async function probeDrawerVisionStatus(
  signal?: AbortSignal,
  timeoutMs = 1_500,
): Promise<DrawerVisionStatusResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const resp = await fetch('/api/vision/status', {
      method: 'GET',
      credentials: 'same-origin',
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        available: false,
        modelId: null,
        reason: formatVisionError(resp.status),
      };
    }
    const status = (await resp.json()) as Partial<VisionQueueSnapshot> & {
      readonly capabilities?: readonly {
        readonly modelId: string;
        readonly supportsVision?: boolean;
      }[];
    };
    if (status.asyncQueueSupported !== true) {
      return {
        available: false,
        modelId: null,
        reason: 'Local vision extraction is disabled on this server.',
      };
    }
    const caps: readonly { readonly modelId: string; readonly supportsVision?: boolean }[] =
      Array.isArray(status.capabilities) ? status.capabilities : [];
    const visionModels = caps.filter((c) => c.supportsVision === true);
    if (caps.length > 0 && visionModels.length === 0) {
      return {
        available: false,
        modelId: null,
        reason: 'No vision-capable Ollama model is installed.',
      };
    }
    const preferred =
      visionModels.find((m) => m.modelId === HARVEST_PHASE2_DEFAULTS.extractModelId)?.modelId ??
      visionModels[0]?.modelId ??
      HARVEST_PHASE2_DEFAULTS.extractModelId;
    return { available: true, modelId: preferred };
  } catch {
    return {
      available: false,
      modelId: null,
      reason: 'Local vision server is offline or unreachable.',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Shared observation-finalization helper used by both `<ideogram-harvest-drawer>` and
 * `IdeogramHarvestStore.#applyCompletedEnvelope()`.
 */
export async function finalizeVisionObservation(params: {
  readonly contentHash: string;
  readonly jobId: string;
  readonly imageBlob: Blob | null;
  readonly observation: HarvestObservation;
  readonly normalizedWidth?: number;
  readonly normalizedHeight?: number;
  readonly laplacianSharpness?: number;
  readonly workerClient?: Stage0WorkerClient;
}): Promise<{ readonly record: HarvestObservationRecord; readonly inserted: boolean }> {
  const boxed = listBoxedElements(params.observation);
  let measuredElementPalettes: readonly (readonly string[])[] = [];
  if (params.imageBlob && boxed.length > 0) {
    const client = params.workerClient ?? getSharedStage0WorkerClient();
    measuredElementPalettes = await client.measureElementPalettes(
      params.imageBlob,
      boxed.map((b) => b.bbox),
    );
  }

  const cropQualityByIndex: Record<number, ReturnType<typeof evaluateCropQuality>> = {};
  if (
    typeof params.normalizedWidth === 'number' &&
    params.normalizedWidth > 0 &&
    typeof params.normalizedHeight === 'number' &&
    params.normalizedHeight > 0
  ) {
    const sharpness = params.laplacianSharpness ?? 0;
    for (const b of boxed) {
      const recipe = buildRawBBoxCropRecipe(params.contentHash, b.bbox);
      cropQualityByIndex[b.elementIndex] = evaluateCropQuality(
        recipe.bbox,
        params.normalizedWidth,
        params.normalizedHeight,
        sharpness,
      );
    }
  }

  const record: HarvestObservationRecord = {
    observationId: params.observation.observationId,
    contentHash: params.observation.contentHash,
    jobId: params.jobId,
    promptHash: params.observation.inferenceParams.promptHash,
    observation: params.observation,
    measuredElementPalettes,
    cropQualityByIndex,
    createdAt: params.observation.createdAt,
  };
  const inserted = await saveObservationIfAbsentByJobId(record);
  return { record, inserted };
}

async function cancelVisionJobBestEffort(jobId: string): Promise<void> {
  try {
    await fetch(`/api/vision/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
  } catch {
    // Best-effort cancellation
  }
}

export async function runDrawerVisionExtract(params: {
  readonly sessionId: string;
  readonly mid1024Blob: Blob;
  readonly contentHash: string;
  readonly width: number;
  readonly height: number;
  readonly laplacianSharpness: number;
  readonly measuredPalette: readonly string[];
  readonly modelId: string;
  readonly signal: AbortSignal;
  readonly onJobId?: (jobId: string) => void;
  readonly onPhase?: (phase: string) => void;
}): Promise<HarvestObservationRecord> {
  if (params.signal.aborted) {
    throw new DOMException('Vision Pass aborted.', 'AbortError');
  }

  const form = new FormData();
  form.append(
    'config',
    JSON.stringify({
      operation: 'extract',
      provider: 'ollama-chat',
      modelId: params.modelId,
      promptVersion: HARVEST_PHASE2_DEFAULTS.extractPromptVersion,
      contentHash: params.contentHash,
      width: params.width,
      height: params.height,
      measuredPalette: params.measuredPalette,
      allowFallback: false,
      runId: `drawer:${params.sessionId}`,
    }),
  );
  form.append('image', params.mid1024Blob, `${params.contentHash.slice(0, 12)}.webp`);

  const submitResp = await fetch('/api/vision/jobs', {
    method: 'POST',
    credentials: 'same-origin',
    body: form,
    signal: params.signal,
  });

  if (!submitResp.ok) {
    const errBody = (await submitResp.json().catch(() => null)) as {
      readonly code?: string;
      readonly message?: string;
    } | null;
    throw new Error(formatVisionError(submitResp.status, errBody?.code, errBody?.message));
  }

  const submitted = (await submitResp.json()) as {
    readonly jobId?: string;
    readonly summary?: { readonly jobId?: string; readonly phase?: string };
  };
  const jobId = submitted.jobId ?? submitted.summary?.jobId;
  if (!jobId) {
    throw new Error('Vision job submission returned no jobId.');
  }
  params.onJobId?.(jobId);
  params.onPhase?.(submitted.summary?.phase ?? 'queued');

  const onAbort = () => {
    void cancelVisionJobBestEffort(jobId);
  };
  if (params.signal.aborted) {
    onAbort();
    throw new DOMException('Vision Pass aborted.', 'AbortError');
  }
  params.signal.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      await delayWithAbort(1_200, params.signal);
      const pollResp = await fetch(`/api/vision/jobs/${encodeURIComponent(jobId)}`, {
        method: 'GET',
        credentials: 'same-origin',
        signal: params.signal,
      });
      if (!pollResp.ok) {
        const errBody = (await pollResp.json().catch(() => null)) as {
          readonly code?: string;
          readonly message?: string;
        } | null;
        throw new Error(formatVisionError(pollResp.status, errBody?.code, errBody?.message));
      }
      const envelope = (await pollResp.json()) as VisionJobResponseEnvelope;
      params.onPhase?.(envelope.summary.phase);

      if (envelope.summary.phase === 'completed' && envelope.result) {
        const obs = envelope.result as HarvestObservation;
        const { record } = await finalizeVisionObservation({
          contentHash: params.contentHash,
          jobId,
          imageBlob: params.mid1024Blob,
          observation: obs,
          normalizedWidth: params.width,
          normalizedHeight: params.height,
          laplacianSharpness: params.laplacianSharpness,
        });
        await fetch('/api/vision/jobs/ack', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jobIds: [jobId] }),
        }).catch(() => undefined);
        return record;
      }

      if (envelope.summary.phase === 'failed') {
        throw new Error(
          formatVisionError(
            500,
            envelope.error?.code ?? envelope.summary.errorCode,
            envelope.error?.message ?? 'Vision Pass failed.',
          ),
        );
      }

      if (envelope.summary.phase === 'cancelled') {
        throw new DOMException('Vision Pass cancelled.', 'AbortError');
      }
    }
  } finally {
    params.signal.removeEventListener('abort', onAbort);
  }
}
