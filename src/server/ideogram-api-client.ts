import type {
  IdeogramCaptionPayload,
  IdeogramIntrospectionPackage,
  IdeogramOperation,
  PromptBudgetStats,
  StyleBranch,
  ValidatedGenerationEnvelope,
  ValidationIssue,
} from '../schema/ideogram-types.js';

export interface IdeogramApiClientConfig {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface IdeogramApiAttachmentFiles {
  readonly referenceImages: readonly File[];
  readonly maskImage: File | null;
  readonly styleReferenceImages: readonly File[];
  readonly characterReferenceImages: readonly File[];
}

export interface IdeogramDescribeResult {
  readonly operation: 'describe';
  readonly descriptions: readonly string[];
  readonly completedAt: string;
}

export type IdeogramApiExecutionResult =
  | { readonly kind: 'image'; readonly result: IdeogramIntrospectionPackage }
  | { readonly kind: 'describe'; readonly describe: IdeogramDescribeResult };

export class IdeogramCloudApiError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'IdeogramCloudApiError';
    this.statusCode = statusCode;
  }
}

interface CachedCloudImage {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

const MAX_CACHED_IMAGES = 24;

function toAspectRatioToken(width: number, height: number, preset: string): string {
  if (preset && preset !== 'custom') {
    return preset.replace(':', 'x');
  }
  const ratio = width / Math.max(1, height);
  if (Math.abs(ratio - 1) < 0.08) return '1x1';
  if (ratio > 1.55) return '16x9';
  if (ratio > 1.25) return '4x3';
  if (ratio < 0.65) return '9x16';
  return '3x4';
}

function createCloudId(operation: IdeogramOperation): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `ideogram_${operation}_${Date.now().toString(36)}_${rand}`;
}

/**
 * Server-side Ideogram API v3 adapter for extended operations (`edit`, `remix`, `reframe`,
 * `upscale`, `describe`). Runs in both standalone Node and Netlify Functions v2 whenever
 * `IDEOGRAM_API_KEY` is configured on the server; never exposes credentials to browsers.
 */
export class IdeogramApiClient {
  readonly baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #imageCache = new Map<string, CachedCloudImage>();

  constructor(config?: IdeogramApiClientConfig) {
    const rawBase =
      config?.baseUrl ?? process.env.IDEOGRAM_API_BASE_URL ?? 'https://api.ideogram.ai';
    this.baseUrl = rawBase.replace(/\/+$/, '');
    const rawKey = config?.apiKey ?? process.env.IDEOGRAM_API_KEY ?? '';
    this.#apiKey = rawKey.trim() ? rawKey.trim() : undefined;
    this.#fetch = config?.fetchImpl ?? globalThis.fetch;
  }

  get isConfigured(): boolean {
    return this.#apiKey !== undefined;
  }

  getCachedImage(imageId: string): CachedCloudImage | null {
    return this.#imageCache.get(imageId) ?? null;
  }

  #cacheImage(imageId: string, bytes: Uint8Array, contentType: string): void {
    this.#imageCache.set(imageId, { bytes, contentType });
    if (this.#imageCache.size > MAX_CACHED_IMAGES) {
      const oldestKey = this.#imageCache.keys().next().value;
      if (oldestKey) {
        this.#imageCache.delete(oldestKey);
      }
    }
  }

  async executeOperation(params: {
    readonly operation: Exclude<IdeogramOperation, 'generate'>;
    readonly generation: ValidatedGenerationEnvelope;
    readonly caption: IdeogramCaptionPayload;
    readonly prettyPrompt: string;
    readonly compactPrompt: string;
    readonly stats: PromptBudgetStats;
    readonly warnings: readonly ValidationIssue[];
    readonly styleBranch?: StyleBranch;
    readonly files: IdeogramApiAttachmentFiles;
  }): Promise<IdeogramApiExecutionResult> {
    if (!this.#apiKey) {
      throw new IdeogramCloudApiError(
        'Hosted image editing requires IDEOGRAM_API_KEY to be configured on the server.',
        503,
      );
    }

    const { operation, generation, compactPrompt, files } = params;
    const primarySource = files.referenceImages[0] ?? null;

    if (!primarySource || primarySource.size <= 0) {
      throw new IdeogramCloudApiError(`Attach a source image before running ${operation}.`, 400);
    }

    const multipart = new FormData();
    let endpointPath: string;

    if (operation === 'describe') {
      endpointPath = '/describe';
      multipart.set('image_file', primarySource, primarySource.name || 'source.png');
    } else if (operation === 'upscale') {
      endpointPath = '/v1/ideogram-v3/upscale';
      multipart.set('image_file', primarySource, primarySource.name || 'source.png');
      const imageRequest: Record<string, unknown> = {
        prompt: compactPrompt,
        magic_prompt_option: 'OFF',
      };
      if (generation.seed !== undefined) {
        imageRequest.seed = generation.seed;
      }
      multipart.set('image_request', JSON.stringify(imageRequest));
    } else if (operation === 'reframe') {
      endpointPath = '/v1/ideogram-v3/reframe';
      multipart.set('image', primarySource, primarySource.name || 'source.png');
      multipart.set('resolution', `${generation.width}x${generation.height}`);
      multipart.set('rendering_speed', generation.extendedApi.renderingSpeed);
      multipart.set('num_images', String(generation.extendedApi.numImages));
      if (generation.extendedApi.apiStyleType !== 'AUTO') {
        multipart.set('style_type', generation.extendedApi.apiStyleType);
      }
      if (generation.seed !== undefined) {
        multipart.set('seed', String(generation.seed));
      }
      for (const styleRef of files.styleReferenceImages) {
        multipart.append('style_reference_images', styleRef, styleRef.name || 'style.png');
      }
    } else if (operation === 'remix') {
      endpointPath = '/v1/ideogram-v3/remix';
      multipart.set('image', primarySource, primarySource.name || 'source.png');
      multipart.set('prompt', compactPrompt);
      multipart.set('magic_prompt', 'OFF');
      multipart.set(
        'aspect_ratio',
        toAspectRatioToken(
          generation.width,
          generation.height,
          generation.extendedApi.aspectPreset,
        ),
      );
      multipart.set('rendering_speed', generation.extendedApi.renderingSpeed);
      multipart.set('num_images', String(generation.extendedApi.numImages));
      if (generation.extendedApi.imageWeight !== undefined) {
        multipart.set('image_weight', String(generation.extendedApi.imageWeight));
      }
      if (generation.extendedApi.apiStyleType !== 'AUTO') {
        multipart.set('style_type', generation.extendedApi.apiStyleType);
      }
      if (generation.extendedApi.negativePrompt) {
        multipart.set('negative_prompt', generation.extendedApi.negativePrompt);
      }
      if (generation.seed !== undefined) {
        multipart.set('seed', String(generation.seed));
      }
      for (const styleRef of files.styleReferenceImages) {
        multipart.append('style_reference_images', styleRef, styleRef.name || 'style.png');
      }
      for (const charRef of files.characterReferenceImages) {
        multipart.append('character_reference_images', charRef, charRef.name || 'character.png');
      }
    } else {
      // operation === 'edit'
      endpointPath = '/v1/ideogram-v3/edit';
      multipart.set('image', primarySource, primarySource.name || 'source.png');
      if (files.maskImage && files.maskImage.size > 0) {
        multipart.set('mask', files.maskImage, files.maskImage.name || 'mask.png');
      }
      multipart.set('prompt', compactPrompt);
      multipart.set('magic_prompt', 'OFF');
      multipart.set('rendering_speed', generation.extendedApi.renderingSpeed);
      multipart.set('num_images', String(generation.extendedApi.numImages));
      if (generation.extendedApi.apiStyleType !== 'AUTO') {
        multipart.set('style_type', generation.extendedApi.apiStyleType);
      }
      if (generation.seed !== undefined) {
        multipart.set('seed', String(generation.seed));
      }
      for (const styleRef of files.styleReferenceImages) {
        multipart.append('style_reference_images', styleRef, styleRef.name || 'style.png');
      }
      for (const charRef of files.characterReferenceImages) {
        multipart.append('character_reference_images', charRef, charRef.name || 'character.png');
      }
    }

    let response: Response;
    try {
      response = await this.#fetch(`${this.baseUrl}${endpointPath}`, {
        method: 'POST',
        headers: {
          'Api-Key': this.#apiKey,
          Accept: 'application/json',
        },
        body: multipart,
      });
    } catch (error) {
      throw new IdeogramCloudApiError(
        error instanceof Error
          ? `Could not reach Ideogram API (${this.baseUrl}): ${error.message}`
          : `Could not reach Ideogram API (${this.baseUrl}).`,
        503,
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new IdeogramCloudApiError(
        `Ideogram API ${endpointPath} failed (HTTP ${response.status}): ${detail || response.statusText}`,
        response.status >= 400 && response.status < 600 ? response.status : 502,
      );
    }

    const raw = (await response.json()) as Record<string, unknown>;

    if (operation === 'describe') {
      const rawList = Array.isArray(raw.descriptions) ? raw.descriptions : [];
      const descriptions = rawList
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as { text?: unknown }).text === 'string'
          ) {
            return (item as { text: string }).text.trim();
          }
          return '';
        })
        .filter((line) => line.length > 0);

      return {
        kind: 'describe',
        describe: {
          operation: 'describe',
          descriptions,
          completedAt: new Date().toISOString(),
        },
      };
    }

    const dataList = Array.isArray(raw.data) ? raw.data : [];
    const first =
      dataList[0] && typeof dataList[0] === 'object'
        ? (dataList[0] as Record<string, unknown>)
        : null;
    const remoteImageUrl = first && typeof first.url === 'string' ? first.url : '';
    const returnedSeed =
      first && typeof first.seed === 'number' ? first.seed : (generation.seed ?? null);

    if (!remoteImageUrl) {
      throw new IdeogramCloudApiError(
        `Ideogram API ${endpointPath} succeeded without returning an output image URL.`,
        502,
      );
    }

    const imageId = createCloudId(operation);
    let finalImageUrl = remoteImageUrl;
    try {
      const imgResp = await this.#fetch(remoteImageUrl, { method: 'GET' });
      if (imgResp.ok) {
        const buf = new Uint8Array(await imgResp.arrayBuffer());
        if (buf.byteLength > 0) {
          this.#cacheImage(imageId, buf, imgResp.headers.get('content-type') || 'image/png');
          finalImageUrl = `/api/images/${encodeURIComponent(imageId)}/file`;
        }
      }
    } catch {
      // Keep remote URL as fallback if image proxy prefetch fails
    }

    return {
      kind: 'image',
      result: {
        jobId: imageId,
        imageId,
        imageUrl: finalImageUrl,
        promptDownloadFilename: `ideogram-${imageId}.prompt.json`,
        model: generation.model || 'ideogram-v3',
        seed: returnedSeed,
        width: generation.width,
        height: generation.height,
        steps: generation.steps,
        operation,
        sourceProvider: 'ideogram-api',
        styleBranch: params.styleBranch,
        stats: params.stats,
        prettyPrompt: params.prettyPrompt,
        compactPrompt: params.compactPrompt,
        caption: params.caption,
        warnings: params.warnings,
        completedAt: new Date().toISOString(),
      },
    };
  }
}
