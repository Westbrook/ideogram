/**
 * Shared stateless server reference-derivation engine for Ideogram 4.6 Dev
 * `ReferenceMultiLatent` conditioning.
 *
 * Parameterized by `SourceImageResolver` and `ReferenceArtifactStore` so Phase 4A
 * `/evals` (via `EvalDerivedCacheStore` under gitignored `evals-fixtures/.derived-cache/`)
 * and Phase 4A.1 live `visualRefs` hydration share identical derivation logic without
 * coupling live studio flows to eval directories.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { buildDerivationCropRecipe, computeCropKey } from '../harvest/crop-quality.js';
import type {
  ReferenceDerivationMode,
  ReferenceDerivationRequest,
  ReferenceDerivationResponse,
  ReferenceEntityKind,
} from '../schema/harvest-types.js';
import { ComfyUiApiError, type ComfyUiClient } from './comfyui-client.js';
import {
  compositeRgbaOnMatte,
  cropRgbaBBox,
  decodePngToRgba,
  encodeRgbaPng,
  encodeRgbPng,
  isPngMagicBytes,
} from './png-codec.js';

export const DEFAULT_DERIVED_BACKDROP_HEX = '#808080';
export const DEFAULT_DERIVED_CACHE_MAX_BYTES = 512 * 1024 * 1024;
export const DEFAULT_DERIVATION_PADDING_PCT = 0.04;
export const DEFAULT_DERIVATION_SIZE = 1024;

export class ReferenceDerivationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = 'ReferenceDerivationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface ResolvedSourceImage {
  readonly bytes: Uint8Array;
  readonly sourceHash: string;
}

export interface SourceImageResolver {
  resolve(request: ReferenceDerivationRequest): Promise<ResolvedSourceImage>;
}

export interface StoredReferenceMeta {
  readonly cacheKey: string;
  readonly mode: ReferenceDerivationMode;
  readonly cropKey: string;
  readonly width: number;
  readonly height: number;
  readonly backdropHex: string;
  readonly extractedPrompt?: string;
  readonly resolvedBiRefNetNode?: string | null;
  readonly resolvedBiRefNetModel?: string | null;
  readonly hasRgba: boolean;
  readonly createdAt: string;
}

export interface ReferenceArtifactBundle {
  readonly meta: StoredReferenceMeta;
  readonly rgbBytes?: Uint8Array;
  readonly rgbaBytes?: Uint8Array;
}

export interface ReferenceArtifactStore {
  get(cacheKey: string): Promise<ReferenceArtifactBundle | null>;
  put(cacheKey: string, bundle: ReferenceArtifactBundle): Promise<void>;
  readFile(
    cacheKey: string,
    fileName: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null>;
  toUrl(cacheKey: string, fileName: string): string;
}

export interface ReferenceDeriverOllamaConfig {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly normalizeModel: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ReferenceDeriverDeps {
  readonly sourceResolver: SourceImageResolver;
  readonly artifactStore: ReferenceArtifactStore;
  readonly comfyClient: ComfyUiClient;
  readonly ollama: ReferenceDeriverOllamaConfig;
  readonly returnInlineBytes?: boolean;
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function canonicalizeJsonString(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    return JSON.stringify(JSON.parse(trimmed));
  } catch {
    return trimmed;
  }
}

function normalizeBackdropHex(raw?: string): string {
  const candidate = (raw ?? DEFAULT_DERIVED_BACKDROP_HEX).trim().toUpperCase();
  return /^#[0-9A-F]{6}$/.test(candidate) ? candidate : DEFAULT_DERIVED_BACKDROP_HEX;
}

function isSafeCacheKey(raw: string): boolean {
  return /^[a-f0-9]{12,64}$/i.test(raw);
}

function isSingleFileName(raw: string): boolean {
  return (
    Boolean(raw) &&
    raw !== '.' &&
    raw !== '..' &&
    !raw.includes('/') &&
    !raw.includes('\\') &&
    !raw.includes('\0') &&
    !raw.includes('..')
  );
}

export function computeReferenceCacheKey(params: {
  readonly sourceHash: string;
  readonly bbox: ReferenceDerivationRequest['bbox'];
  readonly paddingPct: number;
  readonly mode: ReferenceDerivationMode;
  readonly backdropHex: string;
  readonly derivationSeed: number;
  readonly promptText: string;
}): string {
  const promptHash = sha256Hex(canonicalizeJsonString(params.promptText));
  return sha256Hex(
    JSON.stringify({
      sourceHash: params.sourceHash,
      bbox: params.bbox,
      paddingPct: Number(params.paddingPct.toFixed(4)),
      mode: params.mode,
      backdropHex: params.backdropHex,
      derivationSeed: params.derivationSeed,
      promptHash,
    }),
  ).slice(0, 24);
}

function computeSpecHash(backdropHex: string, derivationSeed: number, promptText: string): string {
  const promptHash = sha256Hex(canonicalizeJsonString(promptText));
  return sha256Hex(`${backdropHex}:${derivationSeed}:${promptHash}`).slice(0, 12);
}

const PINNED_DERIVED_KEYS_GLOBAL = '__ideogramDerivedCachePinnedKeys';

function getPinnedKeysMap(): Map<string, Set<string>> {
  const host = globalThis as Record<string, unknown>;
  if (!(host[PINNED_DERIVED_KEYS_GLOBAL] instanceof Map)) {
    host[PINNED_DERIVED_KEYS_GLOBAL] = new Map<string, Set<string>>();
  }
  return host[PINNED_DERIVED_KEYS_GLOBAL] as Map<string, Set<string>>;
}

export function setPinnedKeysForRoot(rootDir: string, keys: ReadonlySet<string>): void {
  const normalized = resolve(rootDir);
  getPinnedKeysMap().set(normalized, new Set(keys));
}

export function getPinnedKeysForRoot(rootDir: string): ReadonlySet<string> {
  const normalized = resolve(rootDir);
  return getPinnedKeysMap().get(normalized) ?? new Set<string>();
}

/**
 * Local gitignored disk cache (`evals-fixtures/.derived-cache/<cacheKey>/`) bounded
 * by an LRU byte cap (default `512 MB`) with `fs.realpath` containment.
 */
export class EvalDerivedCacheStore implements ReferenceArtifactStore {
  readonly rootDir: string;
  readonly maxBytes: number;
  readonly urlPrefix: string;

  constructor(options?: {
    readonly rootDir?: string;
    readonly maxBytes?: number;
    readonly urlPrefix?: string;
  }) {
    this.rootDir = resolve(
      options?.rootDir ?? process.env.IDEOGRAM_DERIVED_CACHE_DIR ?? 'evals-fixtures/.derived-cache',
    );
    this.maxBytes = options?.maxBytes ?? DEFAULT_DERIVED_CACHE_MAX_BYTES;
    this.urlPrefix = (options?.urlPrefix ?? '/api/evals/derived-cache').replace(/\/+$/, '');
  }

  toUrl(cacheKey: string, fileName: string): string {
    return `${this.urlPrefix}/${encodeURIComponent(cacheKey)}/${encodeURIComponent(fileName)}`;
  }

  async #touchDir(dirPath: string): Promise<void> {
    const now = new Date();
    await utimes(dirPath, now, now).catch(() => undefined);
  }

  async get(cacheKey: string): Promise<ReferenceArtifactBundle | null> {
    if (!isSafeCacheKey(cacheKey)) return null;
    const entryDir = join(this.rootDir, cacheKey);
    try {
      const metaRaw = await readFile(join(entryDir, 'meta.json'), 'utf8');
      const meta = JSON.parse(metaRaw) as StoredReferenceMeta;
      if (!meta || meta.cacheKey !== cacheKey) return null;

      let rgbBytes: Uint8Array | undefined;
      let rgbaBytes: Uint8Array | undefined;
      try {
        rgbBytes = new Uint8Array(await readFile(join(entryDir, 'rgb.png')));
      } catch {
        // Prompt-only cache entries may not have image bytes yet
      }
      if (meta.hasRgba) {
        try {
          rgbaBytes = new Uint8Array(await readFile(join(entryDir, 'rgba.png')));
        } catch {
          // ignore missing optional rgba
        }
      }
      await this.#touchDir(entryDir);
      return { meta, rgbBytes, rgbaBytes };
    } catch {
      return null;
    }
  }

  async put(cacheKey: string, bundle: ReferenceArtifactBundle): Promise<void> {
    if (!isSafeCacheKey(cacheKey)) {
      throw new ReferenceDerivationError('Invalid derived cacheKey.', 400, 'invalid_cache_key');
    }
    const entryDir = join(this.rootDir, cacheKey);
    await mkdir(entryDir, { recursive: true });
    if (bundle.rgbBytes) {
      await writeFile(join(entryDir, 'rgb.png'), bundle.rgbBytes);
    }
    if (bundle.rgbaBytes) {
      await writeFile(join(entryDir, 'rgba.png'), bundle.rgbaBytes);
    }
    await writeFile(
      join(entryDir, 'meta.json'),
      `${JSON.stringify(bundle.meta, null, 2)}\n`,
      'utf8',
    );
    await this.#touchDir(entryDir);
    await this.#evictIfOverBudget();
  }

  async #evictIfOverBudget(): Promise<void> {
    if (!Number.isFinite(this.maxBytes) || this.maxBytes <= 0) return;
    let entries: string[];
    try {
      entries = await readdir(this.rootDir);
    } catch {
      return;
    }

    const stats: { readonly name: string; readonly mtimeMs: number; readonly bytes: number }[] = [];
    let totalBytes = 0;

    for (const name of entries) {
      if (!isSafeCacheKey(name)) continue;
      const dir = join(this.rootDir, name);
      try {
        const dirStat = await stat(dir);
        if (!dirStat.isDirectory()) continue;
        const files = await readdir(dir);
        let dirBytes = 0;
        let newestMtime = dirStat.mtimeMs;
        for (const file of files) {
          const fileStat = await stat(join(dir, file)).catch(() => null);
          if (fileStat?.isFile()) {
            dirBytes += fileStat.size;
            if (fileStat.mtimeMs > newestMtime) newestMtime = fileStat.mtimeMs;
          }
        }
        totalBytes += dirBytes;
        stats.push({ name, mtimeMs: newestMtime, bytes: dirBytes });
      } catch {
        // ignore unreadable entries
      }
    }

    if (totalBytes <= this.maxBytes) return;
    const pinned = getPinnedKeysForRoot(this.rootDir);
    stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of stats) {
      if (totalBytes <= this.maxBytes) break;
      if (pinned.has(entry.name)) continue;
      await rm(join(this.rootDir, entry.name), { recursive: true, force: true }).catch(
        () => undefined,
      );
      totalBytes -= entry.bytes;
    }
  }

  async readFile(
    cacheKey: string,
    fileName: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null> {
    if (!isSafeCacheKey(cacheKey) || !isSingleFileName(fileName)) {
      throw new ReferenceDerivationError('Invalid derived cache path.', 400, 'invalid_cache_path');
    }
    const rootAbs = resolve(this.rootDir);
    const candidate = resolve(rootAbs, cacheKey, fileName);
    if (!candidate.startsWith(`${rootAbs}${sep}`)) {
      throw new ReferenceDerivationError(
        'Derived cache path escapes root.',
        400,
        'path_traversal_blocked',
      );
    }

    let realRoot: string;
    let realCandidate: string;
    try {
      realRoot = await realpath(rootAbs);
      realCandidate = await realpath(candidate);
    } catch {
      return null;
    }
    if (!realCandidate.startsWith(`${realRoot}${sep}`)) {
      throw new ReferenceDerivationError(
        'Derived cache symlink escapes root.',
        400,
        'path_traversal_blocked',
      );
    }

    const buffer = await readFile(realCandidate);
    const lower = fileName.toLowerCase();
    const contentType = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'application/octet-stream';
    return { bytes: new Uint8Array(buffer), contentType };
  }
}

export function buildStudioIsolationPrompt(
  entityKind: ReferenceEntityKind,
  entityLabel: string,
  backdropHex: string,
  extractedDetails?: {
    readonly summary?: string;
    readonly elementDesc?: string;
    readonly colorPalette?: readonly string[];
  },
): string {
  const cleanLabel = entityLabel.trim() || entityKind;
  const detailSuffix = extractedDetails?.elementDesc?.trim()
    ? ` Specific details to preserve: ${extractedDetails.elementDesc.trim()}`
    : extractedDetails?.summary?.trim()
      ? ` Specific details to preserve: ${extractedDetails.summary.trim()}`
      : '';
  const paletteSuffix =
    extractedDetails?.colorPalette && extractedDetails.colorPalette.length > 0
      ? ` Preserve garment/subject colors (${extractedDetails.colorPalette.join(', ')}).`
      : '';

  if (entityKind === 'costume') {
    return JSON.stringify({
      instruction_caption: {
        high_level_instruction: `Isolate only the ${cleanLabel} from image 1 onto a headless neutral matte form centered against a flat seamless ${backdropHex} studio backdrop, removing the human wearer and original background.`,
        content_change_instructions: [
          {
            type: 'object_reference:object_modify',
            desc: `Present only the ${cleanLabel} from image 1 cleanly mounted on a headless neutral matte studio form. Remove all human face, head, neck, hair, skin, hands, and body parts from image 1.${detailSuffix}`,
          },
          {
            type: 'background_variation',
            desc: `Replace the entire original background, props, floor, and walls from image 1 with a uniform flat seamless matte ${backdropHex} studio background.`,
          },
        ],
        content_that_stay_the_same: [
          {
            type: 'object_reference:object_same',
            desc: `Preserve the exact fabric weave, cut, seam construction, collar, closures, colors, patterns, hardware, and trim of the ${cleanLabel} from image 1.${paletteSuffix}`,
          },
        ],
        style_change_instructions: [
          {
            type: 'style_change',
            desc: `Replace dramatic source lighting casts with even soft diffused neutral studio lighting, clean 50mm studio product photography focus, and zero color spill onto the flat ${backdropHex} backdrop.`,
          },
        ],
        style_that_stay_the_same: [],
      },
    });
  }

  return JSON.stringify({
    instruction_caption: {
      high_level_instruction: `Isolate only the character (${cleanLabel}) from image 1 in a clean unoccluded three-quarter studio portrait against a flat seamless ${backdropHex} studio backdrop, removing the original background, occlusions, and other people.`,
      content_change_instructions: [
        {
          type: 'character_reference:character_modify',
          desc: `Reframe ${cleanLabel} from image 1 cleanly and unoccluded in centered three-quarter framing, removing any foreground railings, obstructions, or secondary people from image 1.${detailSuffix}`,
        },
        {
          type: 'background_variation',
          desc: `Replace the entire original room, scenery, props, and walls from image 1 with a uniform flat seamless matte ${backdropHex} studio background.`,
        },
      ],
      content_that_stay_the_same: [
        {
          type: 'character_reference:character_same',
          desc: `Preserve the exact facial identity, facial structure, eyes, nose, mouth, hair, age, expression cues, proportions, and primary clothing colors of ${cleanLabel} from image 1.${paletteSuffix}`,
        },
      ],
      style_change_instructions: [
        {
          type: 'style_change',
          desc: `Replace dramatic source lighting casts with even soft diffused neutral studio key lighting, crisp 85mm studio portrait focus, and minimal shadow onto the flat ${backdropHex} backdrop.`,
        },
      ],
      style_that_stay_the_same: [],
    },
  });
}

/**
 * Shared stateless reference derivation engine.
 */
export class ReferenceDeriver {
  readonly #sourceResolver: SourceImageResolver;
  readonly #artifactStore: ReferenceArtifactStore;
  readonly #comfyClient: ComfyUiClient;
  readonly #returnInlineBytes: boolean;

  constructor(deps: ReferenceDeriverDeps) {
    this.#sourceResolver = deps.sourceResolver;
    this.#artifactStore = deps.artifactStore;
    this.#comfyClient = deps.comfyClient;
    this.#returnInlineBytes = deps.returnInlineBytes ?? false;
  }

  async readCachedArtifact(
    cacheKey: string,
    fileName: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null> {
    return this.#artifactStore.readFile(cacheKey, fileName);
  }

  async #waitForComfyImage(
    jobId: string,
    signal?: AbortSignal,
    timeoutMs = 600_000,
  ): Promise<Uint8Array> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) {
        await this.#comfyClient.cancelPrompts([jobId]).catch(() => {});
        throw new DOMException(`ComfyUI derivation job ${jobId} cancelled.`, 'AbortError');
      }
      const status = await this.#comfyClient.getJobStatus(jobId);
      if (status.status === 'done' && status.imageId) {
        const file = await this.#comfyClient.fetchImageFile(status.imageId);
        return file.bytes;
      }
      if (status.status === 'error' || status.status === 'cancelled') {
        throw new ReferenceDerivationError(
          status.error ?? `ComfyUI derivation job ${jobId} ended with status "${status.status}".`,
          502,
          'comfy_derivation_failed',
        );
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    throw new ReferenceDerivationError(
      `Timed out waiting for ComfyUI derivation job ${jobId}.`,
      504,
      'comfy_timeout',
    );
  }

  async derive(
    request: ReferenceDerivationRequest,
    signal?: AbortSignal,
    evalOptions?: {
      readonly onPromptSubmitted?: (promptId: string) => Promise<void> | void;
      readonly resumePromptId?: string;
      readonly evalExtraData?: Readonly<Record<string, unknown>>;
    },
  ): Promise<ReferenceDerivationResponse> {
    const startedAt = Date.now();
    const paddingPct =
      typeof request.paddingPct === 'number' && Number.isFinite(request.paddingPct)
        ? Math.max(0, Math.min(0.35, request.paddingPct))
        : DEFAULT_DERIVATION_PADDING_PCT;
    const backdropHex = normalizeBackdropHex(request.backdropHex);
    const derivationSeed =
      typeof request.seed === 'number' && Number.isFinite(request.seed)
        ? Math.max(0, Math.floor(request.seed))
        : 0;

    const source = await this.#sourceResolver.resolve(request);
    if (!isPngMagicBytes(source.bytes)) {
      throw new ReferenceDerivationError(
        'Reference derivation requires 8-bit PNG input bytes.',
        415,
        'unsupported_image_format',
      );
    }

    const promptTextForKey =
      request.mode === 'rerender-edit'
        ? buildStudioIsolationPrompt(request.entityKind, request.entityLabel, backdropHex)
        : '';

    const cacheKey = computeReferenceCacheKey({
      sourceHash: source.sourceHash,
      bbox: request.bbox,
      paddingPct,
      mode: request.mode,
      backdropHex,
      derivationSeed,
      promptText: promptTextForKey,
    });

    const specHash = computeSpecHash(backdropHex, derivationSeed, promptTextForKey);
    const recipe = buildDerivationCropRecipe(
      source.sourceHash,
      request.bbox,
      request.mode,
      paddingPct,
      request.mode === 'raw-bbox' ? undefined : specHash,
    );
    const cropKey = computeCropKey(recipe);

    // Check cache first
    const cached = await this.#artifactStore.get(cacheKey);
    if (cached?.rgbBytes) {
      return {
        cacheKey,
        mode: request.mode,
        cropKey: cached.meta.cropKey,
        artifactUrl: this.#artifactStore.toUrl(cacheKey, 'rgb.png'),
        ...(cached.meta.hasRgba
          ? { rgbaArtifactUrl: this.#artifactStore.toUrl(cacheKey, 'rgba.png') }
          : {}),
        ...(this.#returnInlineBytes
          ? { rgbBase64: Buffer.from(cached.rgbBytes).toString('base64') }
          : {}),
        width: cached.meta.width,
        height: cached.meta.height,
        backdropHex: cached.meta.backdropHex,
        resolvedBiRefNetNode: cached.meta.resolvedBiRefNetNode ?? null,
        resolvedBiRefNetModel: cached.meta.resolvedBiRefNetModel ?? null,
        cacheHit: true,
        durationMs: Date.now() - startedAt,
      };
    }

    const decodedSource = decodePngToRgba(source.bytes);
    const croppedRgba = cropRgbaBBox(decodedSource, request.bbox, paddingPct);
    const croppedRgbBytes = encodeRgbPng(
      croppedRgba.width,
      croppedRgba.height,
      compositeRgbaOnMatte(croppedRgba, backdropHex).rgb,
    );
    const croppedRgbaBytes = encodeRgbaPng(croppedRgba.width, croppedRgba.height, croppedRgba.rgba);

    if (request.mode === 'raw-bbox') {
      const meta: StoredReferenceMeta = {
        cacheKey,
        mode: request.mode,
        cropKey,
        width: croppedRgba.width,
        height: croppedRgba.height,
        backdropHex,
        hasRgba: true,
        createdAt: new Date().toISOString(),
      };
      await this.#artifactStore.put(cacheKey, {
        meta,
        rgbBytes: croppedRgbBytes,
        rgbaBytes: croppedRgbaBytes,
      });
      return {
        cacheKey,
        mode: request.mode,
        cropKey,
        artifactUrl: this.#artifactStore.toUrl(cacheKey, 'rgb.png'),
        rgbaArtifactUrl: this.#artifactStore.toUrl(cacheKey, 'rgba.png'),
        ...(this.#returnInlineBytes
          ? { rgbBase64: Buffer.from(croppedRgbBytes).toString('base64') }
          : {}),
        width: croppedRgba.width,
        height: croppedRgba.height,
        backdropHex,
        cacheHit: false,
        durationMs: Date.now() - startedAt,
      };
    }

    if (request.mode === 'cutout') {
      let cutoutResult: Awaited<ReturnType<ComfyUiClient['runBiRefNetCutout']>>;
      try {
        cutoutResult = await this.#comfyClient.runBiRefNetCutout(
          croppedRgbaBytes,
          {
            fileName: `ref_${cacheKey}_src.png`,
            filenamePrefix: `ref_cutout_${cacheKey}`,
            ...(evalOptions?.onPromptSubmitted
              ? { onPromptSubmitted: evalOptions.onPromptSubmitted }
              : {}),
            ...(evalOptions?.resumePromptId ? { resumePromptId: evalOptions.resumePromptId } : {}),
            ...(evalOptions?.evalExtraData ? { evalExtraData: evalOptions.evalExtraData } : {}),
          },
          signal,
        );
      } catch (error) {
        if (error instanceof ComfyUiApiError && error.statusCode === 501) {
          throw new ReferenceDerivationError(error.message, 501, 'birefnet_unavailable');
        }
        throw error;
      }

      const decodedCutout = decodePngToRgba(cutoutResult.bytes);
      const mattedRgb = compositeRgbaOnMatte(decodedCutout, backdropHex).rgb;
      const mattedRgbPng = encodeRgbPng(decodedCutout.width, decodedCutout.height, mattedRgb);
      const rgbaPng = encodeRgbaPng(decodedCutout.width, decodedCutout.height, decodedCutout.rgba);
      const meta: StoredReferenceMeta = {
        cacheKey,
        mode: request.mode,
        cropKey,
        width: decodedCutout.width,
        height: decodedCutout.height,
        backdropHex,
        resolvedBiRefNetNode: cutoutResult.nodeClass,
        resolvedBiRefNetModel: cutoutResult.modelName,
        hasRgba: true,
        createdAt: new Date().toISOString(),
      };
      await this.#artifactStore.put(cacheKey, {
        meta,
        rgbBytes: mattedRgbPng,
        rgbaBytes: rgbaPng,
      });
      return {
        cacheKey,
        mode: request.mode,
        cropKey,
        artifactUrl: this.#artifactStore.toUrl(cacheKey, 'rgb.png'),
        rgbaArtifactUrl: this.#artifactStore.toUrl(cacheKey, 'rgba.png'),
        ...(this.#returnInlineBytes
          ? { rgbBase64: Buffer.from(mattedRgbPng).toString('base64') }
          : {}),
        width: decodedCutout.width,
        height: decodedCutout.height,
        backdropHex,
        resolvedBiRefNetNode: cutoutResult.nodeClass,
        resolvedBiRefNetModel: cutoutResult.modelName,
        cacheHit: false,
        durationMs: Date.now() - startedAt,
      };
    }

    // rerender-edit (Isolate Pass)
    let jobIdToWait: string;
    if (evalOptions?.resumePromptId) {
      jobIdToWait = evalOptions.resumePromptId;
    } else {
      const isolatedPrompt = buildStudioIsolationPrompt(
        request.entityKind,
        request.entityLabel,
        backdropHex,
      );

      const submitted = await this.#comfyClient.submitGenerateJob({
        model: 'ideogram-4.6-dev-fp8',
        compactPrompt: isolatedPrompt,
        width: DEFAULT_DERIVATION_SIZE,
        height: DEFAULT_DERIVATION_SIZE,
        steps: 12,
        seed: derivationSeed,
        operation: 'edit',
        referenceImages: [
          {
            bytes: croppedRgbBytes,
            fileName: `ref_${cacheKey}_crop.png`,
            mimeType: 'image/png',
          },
        ],
        snapback: { enabled: false },
        ...(evalOptions?.onPromptSubmitted
          ? { onPromptSubmitted: evalOptions.onPromptSubmitted }
          : {}),
        ...(evalOptions?.evalExtraData ? { evalExtraData: evalOptions.evalExtraData } : {}),
      });
      if (submitted.workflowKind !== 'ReferenceMultiLatent' || submitted.referenceImageCount < 1) {
        throw new ReferenceDerivationError(
          `Isolation rerender expected ReferenceMultiLatent with >=1 reference, got ${submitted.workflowKind} (${submitted.referenceImageCount}).`,
          500,
          'missing_reference_conditioning',
        );
      }
      jobIdToWait = submitted.jobId;
    }

    const renderedBytes = await this.#waitForComfyImage(jobIdToWait, signal);
    const decodedRender = decodePngToRgba(renderedBytes);
    const rgbBytes = encodeRgbPng(
      decodedRender.width,
      decodedRender.height,
      compositeRgbaOnMatte(decodedRender, backdropHex).rgb,
    );
    const meta: StoredReferenceMeta = {
      cacheKey,
      mode: request.mode,
      cropKey,
      width: decodedRender.width,
      height: decodedRender.height,
      backdropHex,
      hasRgba: false,
      createdAt: new Date().toISOString(),
    };
    await this.#artifactStore.put(cacheKey, { meta, rgbBytes });

    return {
      cacheKey,
      mode: request.mode,
      cropKey,
      artifactUrl: this.#artifactStore.toUrl(cacheKey, 'rgb.png'),
      ...(this.#returnInlineBytes ? { rgbBase64: Buffer.from(rgbBytes).toString('base64') } : {}),
      width: decodedRender.width,
      height: decodedRender.height,
      backdropHex,
      cacheHit: false,
      durationMs: Date.now() - startedAt,
    };
  }
}
