import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type {
  DiffusionBearJobProgress,
  DiffusionBearModelInfo,
  DiffusionBearModelsStatus,
  GenerationJobStatusResponse,
  IdeogramCaptionPayload,
  IdeogramIntrospectionPackage,
  IdeogramOperation,
  PromptBudgetStats,
  StyleBranch,
  ValidationIssue,
} from '../schema/ideogram-types.js';

export interface DiffusionBearClientConfig {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly defaultModel?: string;
  readonly outputDir?: string;
  readonly fetchImpl?: typeof fetch;
  readonly queueRetryDelayMs?: number;
  readonly maxQueueRetries?: number;
  readonly pollIntervalMs?: number;
}

export class DiffusionBearApiError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'DiffusionBearApiError';
    this.statusCode = statusCode;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveTimer) => setTimeout(resolveTimer, ms));
}

export class DiffusionBearClient {
  readonly baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly defaultModel: string;
  readonly #outputDir: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #queueRetryDelayMs: number;
  readonly #maxQueueRetries: number;
  readonly #pollIntervalMs: number;

  constructor(config?: DiffusionBearClientConfig) {
    const rawBase =
      config?.baseUrl ?? process.env.DIFFUSIONBEAR_BASE_URL ?? 'http://127.0.0.1:8001';
    this.baseUrl = rawBase.replace(/\/+$/, '');
    const rawKey = config?.apiKey ?? process.env.DIFFUSIONBEAR_API_KEY ?? '';
    this.#apiKey = rawKey.trim() ? rawKey.trim() : undefined;
    const rawModel =
      config?.defaultModel ?? process.env.DIFFUSIONBEAR_DEFAULT_MODEL ?? 'ideogram-4.6-dev-fp8';
    this.defaultModel = rawModel.trim();
    const rawOutDir = config?.outputDir ?? process.env.IDEOGRAM_OUTPUT_DIR ?? '';
    this.#outputDir = rawOutDir.trim() ? rawOutDir.trim() : undefined;
    this.#fetch = config?.fetchImpl ?? globalThis.fetch;
    this.#queueRetryDelayMs = config?.queueRetryDelayMs ?? 3000;
    this.#maxQueueRetries = config?.maxQueueRetries ?? 10;
    this.#pollIntervalMs = config?.pollIntervalMs ?? 1500;
  }

  #authHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...extra };
    if (this.#apiKey) {
      headers.Authorization = `Bearer ${this.#apiKey}`;
    }
    return headers;
  }

  async listModels(timeoutMs = 3500): Promise<DiffusionBearModelsStatus> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.#fetch(`${this.baseUrl}/api/models`, {
        method: 'GET',
        headers: this.#authHeaders({ Accept: 'application/json' }),
        signal: controller.signal,
      });

      if (!response.ok) {
        return {
          reachable: false,
          baseUrl: this.baseUrl,
          recommendedModel: this.defaultModel || 'ideogram-4.6-dev-fp8',
          models: [],
          error: `DiffusionBear GET /api/models returned HTTP ${response.status}.`,
        };
      }

      const rawList: unknown = await response.json();
      const rawModels = Array.isArray(rawList) ? rawList : [];
      const models: DiffusionBearModelInfo[] = rawModels
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object'),
        )
        .map((m) => ({
          id: typeof m.id === 'string' ? m.id : '',
          label: typeof m.label === 'string' ? m.label : String(m.id ?? 'Model'),
          installed: Boolean(m.installed),
          defaultSteps: typeof m.default_steps === 'number' ? m.default_steps : 12,
          maxSteps: typeof m.max_steps === 'number' ? m.max_steps : 48,
          defaultWidth: typeof m.default_width === 'number' ? m.default_width : 1024,
          defaultHeight: typeof m.default_height === 'number' ? m.default_height : 1024,
          supportsBoundingBox:
            typeof m.supports_bounding_box === 'boolean' ? m.supports_bounding_box : true,
          supportsMagicPrompt:
            typeof m.supports_magic_prompt === 'boolean' ? m.supports_magic_prompt : true,
        }))
        .filter((m) => m.id.length > 0);

      const installedIdeogram = models.find(
        (m) => m.installed && m.id.toLowerCase().includes('ideogram-4.6'),
      );
      const recommendedModel =
        installedIdeogram?.id ?? (this.defaultModel || 'ideogram-4.6-dev-fp8');

      return {
        reachable: true,
        baseUrl: this.baseUrl,
        recommendedModel,
        models,
      };
    } catch (error) {
      return {
        reachable: false,
        baseUrl: this.baseUrl,
        recommendedModel: this.defaultModel || 'ideogram-4.6-dev-fp8',
        models: [],
        error:
          error instanceof Error
            ? `DiffusionBear unreachable at ${this.baseUrl}: ${error.message}`
            : `DiffusionBear unreachable at ${this.baseUrl}.`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async resolveModelId(requestedModel: string): Promise<string> {
    const status = await this.listModels(5000);
    if (!status.reachable) {
      throw new DiffusionBearApiError(
        `Cannot connect to DiffusionBear at ${this.baseUrl}. Start DiffusionBear locally on port 8001 or set DIFFUSIONBEAR_BASE_URL to an accessible endpoint.`,
        503,
      );
    }

    const candidate = requestedModel.trim() || this.defaultModel;
    if (candidate) {
      const matched = status.models.find((m) => m.id === candidate);
      if (matched && !matched.installed) {
        throw new DiffusionBearApiError(
          `Model "${candidate}" exists on DiffusionBear (${this.baseUrl}) but is not installed (installed=false). Install it in DiffusionBear or choose an installed model.`,
          422,
        );
      }
      if (matched) return matched.id;
      if (status.models.length === 0) return candidate;
    }

    const installedIdeogram = status.models.find(
      (m) => m.installed && m.id.toLowerCase().includes('ideogram-4.6'),
    );
    if (installedIdeogram) return installedIdeogram.id;

    if (candidate) return candidate;

    throw new DiffusionBearApiError(
      `No installed Ideogram 4.6 model was found via GET ${this.baseUrl}/api/models.`,
      422,
    );
  }

  async submitGenerateJob(params: {
    readonly model: string;
    readonly compactPrompt: string;
    readonly width: number;
    readonly height: number;
    readonly steps: number;
    readonly seed?: number;
  }): Promise<{ readonly jobId: string; readonly model: string }> {
    const resolvedModel = await this.resolveModelId(params.model);

    // Strict DiffusionBear contract: send "model" (never "base_model"), compact JSON string,
    // dimensions, steps, and optional seed. Unknown fields cause HTTP 422.
    const requestBody: Record<string, unknown> = {
      model: resolvedModel,
      prompt: params.compactPrompt,
      width: params.width,
      height: params.height,
      steps: params.steps,
    };
    if (params.seed !== undefined) {
      requestBody.seed = params.seed;
    }

    for (let attempt = 1; attempt <= this.#maxQueueRetries; attempt += 1) {
      let response: Response;
      try {
        response = await this.#fetch(`${this.baseUrl}/api/generate`, {
          method: 'POST',
          headers: this.#authHeaders({
            'Content-Type': 'application/json',
            Accept: 'application/json',
          }),
          body: JSON.stringify(requestBody),
        });
      } catch (error) {
        throw new DiffusionBearApiError(
          error instanceof Error
            ? `Failed to submit job to DiffusionBear (${this.baseUrl}): ${error.message}`
            : `Failed to submit job to DiffusionBear (${this.baseUrl}).`,
          503,
        );
      }

      if (response.status === 429 && attempt < this.#maxQueueRetries) {
        await sleep(this.#queueRetryDelayMs);
        continue;
      }

      if (!response.ok) {
        const detail = await response.text();
        throw new DiffusionBearApiError(
          `DiffusionBear POST /api/generate failed (HTTP ${response.status}): ${detail || response.statusText}`,
          response.status >= 400 && response.status < 600 ? response.status : 502,
        );
      }

      const data = (await response.json()) as Record<string, unknown>;
      const jobId = typeof data.job_id === 'string' ? data.job_id : '';
      if (!jobId) {
        throw new DiffusionBearApiError(
          'DiffusionBear POST /api/generate succeeded without returning a job_id.',
          502,
        );
      }

      return { jobId, model: resolvedModel };
    }

    throw new DiffusionBearApiError(
      'DiffusionBear queue remained busy (HTTP 429) across all retry attempts. Retry in a few seconds.',
      429,
    );
  }

  async getJobStatus(jobId: string): Promise<GenerationJobStatusResponse> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
        method: 'GET',
        headers: this.#authHeaders({ Accept: 'application/json' }),
      });
    } catch (error) {
      throw new DiffusionBearApiError(
        error instanceof Error
          ? `Could not poll DiffusionBear job ${jobId}: ${error.message}`
          : `Could not poll DiffusionBear job ${jobId}.`,
        503,
      );
    }

    if (!response.ok) {
      const detail = await response.text();
      throw new DiffusionBearApiError(
        `DiffusionBear GET /api/jobs/${jobId} failed (HTTP ${response.status}): ${detail || response.statusText}`,
        response.status === 404 ? 404 : 502,
      );
    }

    const raw = (await response.json()) as Record<string, unknown>;
    const rawStatus = typeof raw.status === 'string' ? raw.status : 'running';
    const status: GenerationJobStatusResponse['status'] =
      rawStatus === 'done' ||
      rawStatus === 'error' ||
      rawStatus === 'cancelled' ||
      rawStatus === 'queued'
        ? rawStatus
        : 'running';

    let progress: DiffusionBearJobProgress | null = null;
    if (raw.progress && typeof raw.progress === 'object' && !Array.isArray(raw.progress)) {
      const prog = raw.progress as Record<string, unknown>;
      if (typeof prog.step === 'number' && typeof prog.steps === 'number') {
        progress = {
          step: prog.step,
          steps: prog.steps,
          etaSeconds: typeof prog.eta_seconds === 'number' ? prog.eta_seconds : null,
        };
      }
    }

    const lastResult =
      raw.last_result && typeof raw.last_result === 'object'
        ? (raw.last_result as Record<string, unknown>)
        : null;
    const lastSaved =
      raw.last_saved && typeof raw.last_saved === 'object'
        ? (raw.last_saved as Record<string, unknown>)
        : null;

    const imageId =
      (lastResult && typeof lastResult.id === 'string' ? lastResult.id : null) ??
      (lastSaved && typeof lastSaved.id === 'string' ? lastSaved.id : null);
    const seed = lastResult && typeof lastResult.seed === 'number' ? lastResult.seed : null;
    const error = typeof raw.error === 'string' && raw.error ? raw.error : null;

    return {
      jobId,
      status,
      progress,
      imageId,
      imageUrl: imageId ? `/api/images/${encodeURIComponent(imageId)}/file` : null,
      seed,
      error,
    };
  }

  async fetchImageFile(
    imageId: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly contentType: string }> {
    let response: Response;
    try {
      response = await this.#fetch(
        `${this.baseUrl}/api/images/${encodeURIComponent(imageId)}/file`,
        {
          method: 'GET',
          headers: this.#authHeaders(),
        },
      );
    } catch (error) {
      throw new DiffusionBearApiError(
        error instanceof Error
          ? `Could not download image ${imageId} from DiffusionBear: ${error.message}`
          : `Could not download image ${imageId} from DiffusionBear.`,
        503,
      );
    }

    if (!response.ok) {
      throw new DiffusionBearApiError(
        `DiffusionBear GET /api/images/${imageId}/file failed with HTTP ${response.status}.`,
        response.status === 404 ? 404 : 502,
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    return {
      bytes: new Uint8Array(arrayBuffer),
      contentType: response.headers.get('content-type') || 'image/png',
    };
  }

  async waitForCompletionAndBuildPackage(params: {
    readonly jobId: string;
    readonly model: string;
    readonly width: number;
    readonly height: number;
    readonly steps: number;
    readonly operation: IdeogramOperation;
    readonly styleBranch?: StyleBranch;
    readonly caption: IdeogramCaptionPayload;
    readonly prettyPrompt: string;
    readonly compactPrompt: string;
    readonly stats: PromptBudgetStats;
    readonly warnings: readonly ValidationIssue[];
  }): Promise<IdeogramIntrospectionPackage> {
    while (true) {
      const job = await this.getJobStatus(params.jobId);
      if (job.status === 'error' || job.status === 'cancelled') {
        const detail = job.error ?? `Job ${params.jobId} ended with status=${job.status}.`;
        throw new DiffusionBearApiError(detail, 422);
      }
      if (job.status === 'done') {
        if (!job.imageId) {
          throw new DiffusionBearApiError(
            `Job ${params.jobId} finished without an image ID in last_result.`,
            502,
          );
        }

        let savedFiles: IdeogramIntrospectionPackage['savedFiles'];
        if (this.#outputDir) {
          try {
            const dir = resolve(this.#outputDir);
            await mkdir(dir, { recursive: true });
            const stem = resolve(dir, `ideogram-${job.imageId}`);
            const pngPath = `${stem}.png`;
            const promptPath = `${stem}.prompt.json`;
            const metaPath = `${stem}.meta.json`;
            const img = await this.fetchImageFile(job.imageId);
            await writeFile(pngPath, img.bytes);
            await writeFile(promptPath, `${params.prettyPrompt}\n`, 'utf8');
            const metaSummary = {
              output_image: pngPath,
              saved_prompt_json: promptPath,
              job_id: params.jobId,
              image_id: job.imageId,
              seed: job.seed,
              model: params.model,
              width: params.width,
              height: params.height,
              steps: params.steps,
              stats: params.stats,
            };
            await writeFile(metaPath, `${JSON.stringify(metaSummary, null, 2)}\n`, 'utf8');
            savedFiles = {
              outputImage: pngPath,
              savedPromptJson: promptPath,
              savedMetaJson: metaPath,
            };
          } catch {
            // Skip sidecar persistence gracefully on read-only serverless filesystems.
          }
        }

        return {
          jobId: params.jobId,
          imageId: job.imageId,
          imageUrl: `/api/images/${encodeURIComponent(job.imageId)}/file`,
          promptDownloadFilename: `ideogram-${job.imageId}.prompt.json`,
          model: params.model,
          seed: job.seed,
          width: params.width,
          height: params.height,
          steps: params.steps,
          operation: params.operation,
          styleBranch: params.styleBranch,
          stats: params.stats,
          prettyPrompt: params.prettyPrompt,
          compactPrompt: params.compactPrompt,
          caption: params.caption,
          warnings: params.warnings,
          ...(savedFiles ? { savedFiles } : {}),
          completedAt: new Date().toISOString(),
        };
      }

      await sleep(this.#pollIntervalMs);
    }
  }
}
