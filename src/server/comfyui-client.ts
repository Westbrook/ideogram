/**
 * Server-side ComfyUI HTTP client for `ideogram-ai/Ideogram-4.6-dev-Comfy` (ComfyUI >= 0.48.0).
 * Supports:
 *   - Model & core node auto-discovery (`GET /object_info`)
 *   - Reference image & mask uploads (`POST /upload/image`)
 *   - T2I structured JSON, Multi-Reference `ReferenceMultiLatent` Edit + `Ideogram46Snapback`,
 *     and vision-aware `Ideogram46MagicPrompt` LoRA execution (`POST /prompt`)
 *   - Queue & history polling (`GET /queue`, `GET /history/{promptId}`)
 *   - Output image proxying (`GET /view?filename=...&subfolder=...&type=...`)
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { hasValidRasterImageMagicBytes } from '../schema/harvest-types.js';
import type {
  ComfyUiCapabilityStatus,
  DiffusionBearModelInfo,
  DiffusionBearModelsStatus,
  GenerationJobStatusResponse,
  IdeogramBBox,
  IdeogramCaptionPayload,
  IdeogramIntrospectionPackage,
  IdeogramOperation,
  PromptBudgetStats,
  SnapbackConfig,
  StyleBranch,
  ValidationIssue,
} from '../schema/ideogram-types.js';
import {
  buildBiRefNetCutoutWorkflow,
  probeBiRefNetCapability,
} from './comfyui-cutout-workflows.js';
import {
  buildIdeogramEditWorkflow,
  buildIdeogramMagicPromptWorkflow,
  buildIdeogramT2iWorkflow,
  type ComfyIdeogramModelPair,
  type ComfyWorkflowGraph,
  DEFAULT_COMFY_IDEOGRAM_MODELS,
  rasterizeBBoxesToPngMask,
} from './comfyui-ideogram-workflows.js';

export interface ComfyUiClientConfig {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly diffusionModel?: string;
  readonly textEncoder?: string;
  readonly vae?: string;
  readonly magicPromptLora?: string;
  readonly outputDir?: string;
  readonly fetchImpl?: typeof fetch;
  readonly pollIntervalMs?: number;
}

export interface ComfyUiUploadedImage {
  readonly name: string;
  readonly subfolder: string;
  readonly type: string;
}

export interface ComfyUiBinaryAttachment {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mimeType: string;
}

export class ComfyUiApiError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'ComfyUiApiError';
    this.statusCode = statusCode;
  }
}

interface EncodedComfyImageRef {
  readonly filename: string;
  readonly subfolder: string;
  readonly type: string;
}

const COMFY_IMAGE_ID_PREFIX = 'comfy__';

export function encodeComfyImageId(ref: EncodedComfyImageRef): string {
  const payload = JSON.stringify({
    f: ref.filename,
    s: ref.subfolder || '',
    t: ref.type || 'output',
  });
  return `${COMFY_IMAGE_ID_PREFIX}${Buffer.from(payload, 'utf8').toString('base64url')}`;
}

export function decodeComfyImageId(imageId: string): EncodedComfyImageRef | null {
  if (!imageId.startsWith(COMFY_IMAGE_ID_PREFIX)) return null;
  try {
    const raw = Buffer.from(imageId.slice(COMFY_IMAGE_ID_PREFIX.length), 'base64url').toString(
      'utf8',
    );
    const parsed = JSON.parse(raw) as { f?: unknown; s?: unknown; t?: unknown };
    if (typeof parsed.f !== 'string' || !parsed.f) return null;
    return {
      filename: parsed.f,
      subfolder: typeof parsed.s === 'string' ? parsed.s : '',
      type: typeof parsed.t === 'string' && parsed.t ? parsed.t : 'output',
    };
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveTimer) => setTimeout(resolveTimer, ms));
}

function extractComboOptions(nodeInfo: unknown, inputName: string): string[] {
  if (!nodeInfo || typeof nodeInfo !== 'object') return [];
  const rec = nodeInfo as Record<string, unknown>;
  const input = rec.input as Record<string, unknown> | undefined;
  const required = input?.required as Record<string, unknown> | undefined;
  const spec = required?.[inputName];
  if (Array.isArray(spec) && Array.isArray(spec[0])) {
    return spec[0].filter((item): item is string => typeof item === 'string');
  }
  if (Array.isArray(spec) && spec[0] === 'COMBO' && spec[1] && typeof spec[1] === 'object') {
    const opts = (spec[1] as { readonly options?: unknown }).options;
    if (Array.isArray(opts)) {
      return opts.filter((item): item is string => typeof item === 'string');
    }
  }
  return [];
}

function randomSeed(): number {
  return Math.floor(Math.random() * 2_147_483_647);
}

/**
 * Checks leading magic bytes for PNG, JPEG, WebP, GIF, or BMP so stale 64-byte
 * zero placeholders or corrupt files are caught before ComfyUI's PIL.Image.open fails.
 */
export function hasValidImageMagicBytes(bytes: Uint8Array): boolean {
  return hasValidRasterImageMagicBytes(bytes);
}

export function extractComfyExecutionError(
  messages: readonly unknown[] | undefined,
  fallback: string,
): string {
  if (!Array.isArray(messages)) return fallback;
  for (const item of messages) {
    if (!Array.isArray(item) || item[0] !== 'execution_error') continue;
    const payload = item[1];
    if (!payload || typeof payload !== 'object') continue;
    const rec = payload as Record<string, unknown>;
    const nodeType = typeof rec.node_type === 'string' ? rec.node_type : '';
    const nodeId = typeof rec.node_id === 'string' ? rec.node_id : '';
    const excType = typeof rec.exception_type === 'string' ? rec.exception_type : '';
    const excMsg = typeof rec.exception_message === 'string' ? rec.exception_message.trim() : '';
    const nodeLabel = nodeType
      ? `${nodeType}${nodeId ? ` (#${nodeId})` : ''}`
      : nodeId
        ? `#${nodeId}`
        : 'node';
    const detail = [excType, excMsg].filter(Boolean).join(': ');
    if (detail) {
      return `ComfyUI ${nodeLabel} failed — ${detail}`;
    }
  }
  return fallback;
}

export class ComfyUiClient {
  readonly baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly defaultModels: ComfyIdeogramModelPair;
  readonly #outputDir: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #pollIntervalMs: number;
  readonly #jobSeedMap = new Map<string, number>();
  #cachedCaps: { readonly at: number; readonly status: ComfyUiCapabilityStatus } | null = null;

  constructor(config?: ComfyUiClientConfig) {
    const rawBase = config?.baseUrl ?? process.env.COMFYUI_BASE_URL ?? 'http://127.0.0.1:8188';
    this.baseUrl = rawBase.replace(/\/+$/, '');
    const rawKey = config?.apiKey ?? process.env.COMFYUI_API_KEY ?? '';
    this.#apiKey = rawKey.trim() ? rawKey.trim() : undefined;
    this.defaultModels = Object.freeze({
      diffusionModel:
        config?.diffusionModel?.trim() ||
        process.env.COMFYUI_DIFFUSION_MODEL?.trim() ||
        DEFAULT_COMFY_IDEOGRAM_MODELS.diffusionModel,
      textEncoder:
        config?.textEncoder?.trim() ||
        process.env.COMFYUI_TEXT_ENCODER?.trim() ||
        DEFAULT_COMFY_IDEOGRAM_MODELS.textEncoder,
      vae:
        config?.vae?.trim() || process.env.COMFYUI_VAE?.trim() || DEFAULT_COMFY_IDEOGRAM_MODELS.vae,
      magicPromptLora:
        config?.magicPromptLora?.trim() ||
        process.env.COMFYUI_MAGIC_PROMPT_LORA?.trim() ||
        DEFAULT_COMFY_IDEOGRAM_MODELS.magicPromptLora,
    });
    const rawOutDir = config?.outputDir ?? process.env.IDEOGRAM_OUTPUT_DIR ?? '';
    this.#outputDir = rawOutDir.trim() ? rawOutDir.trim() : undefined;
    this.#fetch = config?.fetchImpl ?? globalThis.fetch;
    this.#pollIntervalMs = config?.pollIntervalMs ?? 1200;
  }

  #authHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...extra };
    if (this.#apiKey) {
      headers.Authorization = `Bearer ${this.#apiKey}`;
    }
    return headers;
  }

  async #fetchNodeInfo(
    nodeName: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | null> {
    try {
      const response = await this.#fetch(
        `${this.baseUrl}/object_info/${encodeURIComponent(nodeName)}`,
        {
          method: 'GET',
          headers: this.#authHeaders({ Accept: 'application/json' }),
          signal,
        },
      );
      if (!response.ok) return null;
      const body = (await response.json()) as Record<string, unknown>;
      const entry = body[nodeName];
      return entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  async inspectCapabilities(timeoutMs = 3500): Promise<ComfyUiCapabilityStatus> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const probe = await this.#fetch(`${this.baseUrl}/system_stats`, {
        method: 'GET',
        headers: this.#authHeaders({ Accept: 'application/json' }),
        signal: controller.signal,
      });
      if (!probe.ok) {
        return {
          reachable: false,
          baseUrl: this.baseUrl,
          hasIdeogram4Scheduler: false,
          hasReferenceMultiLatent: false,
          hasSnapbackNode: false,
          hasMagicPromptNode: false,
          hasMagicPromptLora: false,
          diffusionModels: [],
          textEncoders: [],
          vaes: [],
          loras: [],
          missingAssets: [`ComfyUI /system_stats returned HTTP ${probe.status}`],
        };
      }

      const [unet, clip, vae, lora, scheduler, refLatent, snapback, magicPrompt, biRefNet] =
        await Promise.all([
          this.#fetchNodeInfo('UNETLoader', controller.signal),
          this.#fetchNodeInfo('CLIPLoader', controller.signal),
          this.#fetchNodeInfo('VAELoader', controller.signal),
          this.#fetchNodeInfo('LoraLoader', controller.signal),
          this.#fetchNodeInfo('Ideogram4Scheduler', controller.signal),
          this.#fetchNodeInfo('ReferenceMultiLatent', controller.signal),
          this.#fetchNodeInfo('Ideogram46Snapback', controller.signal),
          this.#fetchNodeInfo('Ideogram46MagicPrompt', controller.signal),
          probeBiRefNetCapability((name) => this.#fetchNodeInfo(name, controller.signal)),
        ]);

      const diffusionModels = extractComboOptions(unet, 'unet_name').filter((m) =>
        m.toLowerCase().includes('ideogram'),
      );
      const textEncoders = extractComboOptions(clip, 'clip_name').filter((m) =>
        m.toLowerCase().includes('qwen3'),
      );
      const vaes = extractComboOptions(vae, 'vae_name').filter((m) =>
        m.toLowerCase().includes('flux2'),
      );
      const loras = extractComboOptions(lora, 'lora_name').filter((m) =>
        m.toLowerCase().includes('ideogram'),
      );

      const missingAssets: string[] = [];
      if (diffusionModels.length === 0) missingAssets.push(this.defaultModels.diffusionModel);
      if (textEncoders.length === 0) missingAssets.push(this.defaultModels.textEncoder);
      if (vaes.length === 0) missingAssets.push(this.defaultModels.vae);
      if (!scheduler)
        missingAssets.push('ComfyUI node: Ideogram4Scheduler (requires ComfyUI >= 0.48.0)');
      if (!refLatent)
        missingAssets.push('ComfyUI node: ReferenceMultiLatent (requires ComfyUI >= 0.48.0)');
      if (!snapback)
        missingAssets.push('ComfyUI node: Ideogram46Snapback (requires ComfyUI >= 0.48.0)');

      return {
        reachable: true,
        baseUrl: this.baseUrl,
        hasIdeogram4Scheduler: scheduler !== null,
        hasReferenceMultiLatent: refLatent !== null,
        hasSnapbackNode: snapback !== null,
        hasMagicPromptNode: magicPrompt !== null,
        hasMagicPromptLora: loras.length > 0,
        hasBiRefNetNode: biRefNet.hasBiRefNetNode,
        biRefNetAdapterId: biRefNet.adapterId,
        biRefNetNodeClass: biRefNet.nodeClass,
        biRefNetModelName: biRefNet.modelName,
        biRefNetDiagnostic: biRefNet.diagnostic,
        diffusionModels,
        textEncoders,
        vaes,
        loras,
        missingAssets,
      };
    } catch (error) {
      return {
        reachable: false,
        baseUrl: this.baseUrl,
        hasIdeogram4Scheduler: false,
        hasReferenceMultiLatent: false,
        hasSnapbackNode: false,
        hasMagicPromptNode: false,
        hasMagicPromptLora: false,
        hasBiRefNetNode: false,
        biRefNetAdapterId: null,
        biRefNetNodeClass: null,
        biRefNetModelName: null,
        biRefNetDiagnostic: 'ComfyUI unreachable; could not probe BiRefNet nodes.',
        diffusionModels: [],
        textEncoders: [],
        vaes: [],
        loras: [],
        missingAssets: [
          error instanceof Error
            ? `ComfyUI unreachable at ${this.baseUrl}: ${error.message}`
            : `ComfyUI unreachable at ${this.baseUrl}.`,
        ],
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async listModels(timeoutMs = 3500): Promise<DiffusionBearModelsStatus> {
    const cap = await this.inspectCapabilities(timeoutMs);
    if (!cap.reachable) {
      return {
        reachable: false,
        baseUrl: this.baseUrl,
        recommendedModel: this.defaultModels.diffusionModel,
        models: [],
        activeBackend: 'comfyui',
        comfyUi: cap,
        error: cap.missingAssets[0] ?? `ComfyUI unreachable at ${this.baseUrl}.`,
      };
    }

    const discovered =
      cap.diffusionModels.length > 0 ? cap.diffusionModels : [this.defaultModels.diffusionModel];
    const models: DiffusionBearModelInfo[] = discovered.map((id) => ({
      id,
      label: id.includes('bf16')
        ? 'Ideogram 4.6 Dev (ComfyUI bf16)'
        : id.includes('int8')
          ? 'Ideogram 4.6 Dev (ComfyUI int8 convrot)'
          : `Ideogram 4.6 Dev (${id})`,
      installed: cap.diffusionModels.includes(id),
      defaultSteps: 12,
      maxSteps: 48,
      defaultWidth: 1024,
      defaultHeight: 1024,
      supportsBoundingBox: true,
      supportsMagicPrompt: cap.hasMagicPromptNode && cap.hasMagicPromptLora,
    }));

    const recommendedModel =
      cap.diffusionModels.find((m) => m === this.defaultModels.diffusionModel) ??
      cap.diffusionModels[0] ??
      this.defaultModels.diffusionModel;

    return {
      reachable: true,
      baseUrl: this.baseUrl,
      recommendedModel,
      models,
      activeBackend: 'comfyui',
      comfyUi: cap,
    };
  }

  async resolveInstalledModelPair(requestedModel?: string): Promise<ComfyIdeogramModelPair> {
    const fallback = this.resolveModelPair(requestedModel);
    const now = Date.now();
    let cap =
      this.#cachedCaps && now - this.#cachedCaps.at < 30_000 ? this.#cachedCaps.status : null;
    if (!cap) {
      cap = await this.inspectCapabilities(3500);
      if (cap.reachable) {
        this.#cachedCaps = { at: now, status: cap };
      }
    }
    if (!cap.reachable) return fallback;

    const pickInstalled = (preferred: string, available: readonly string[]): string => {
      if (available.length === 0) return preferred;
      if (available.includes(preferred)) return preferred;
      return available[0] ?? preferred;
    };

    const diffusionModel = pickInstalled(fallback.diffusionModel, cap.diffusionModels);
    const preferBf16Clip = diffusionModel.toLowerCase().includes('bf16');
    const preferredClip = preferBf16Clip
      ? (cap.textEncoders.find((c) => c.toLowerCase().includes('bf16')) ?? fallback.textEncoder)
      : fallback.textEncoder;
    const textEncoder = pickInstalled(preferredClip, cap.textEncoders);
    const vae = pickInstalled(fallback.vae, cap.vaes);
    const magicPromptLora = pickInstalled(fallback.magicPromptLora, cap.loras);

    return {
      diffusionModel,
      textEncoder,
      vae,
      magicPromptLora,
    };
  }

  resolveModelPair(requestedModel?: string): ComfyIdeogramModelPair {
    const candidate = (requestedModel ?? '').trim();
    const isComfyFile = candidate.endsWith('.safetensors') || candidate.endsWith('.gguf');
    const diffusionModel = isComfyFile ? candidate : this.defaultModels.diffusionModel;
    const isBf16 = diffusionModel.toLowerCase().includes('bf16');
    const textEncoder =
      isBf16 && this.defaultModels.textEncoder.includes('int8')
        ? 'qwen3vl_8b_bf16.safetensors'
        : this.defaultModels.textEncoder;
    return {
      diffusionModel,
      textEncoder,
      vae: this.defaultModels.vae,
      magicPromptLora: this.defaultModels.magicPromptLora,
    };
  }

  async uploadImage(attachment: ComfyUiBinaryAttachment): Promise<ComfyUiUploadedImage> {
    if (!hasValidImageMagicBytes(attachment.bytes)) {
      throw new ComfyUiApiError(
        `Reference image "${attachment.fileName}" does not contain valid PNG/JPEG/WebP image data (it may be a stale attachment from a previous session). Re-upload or re-select the image before running.`,
        400,
      );
    }
    const form = new FormData();
    const copy = new Uint8Array(attachment.bytes.byteLength);
    copy.set(attachment.bytes);
    const blob = new Blob([copy], { type: attachment.mimeType || 'image/png' });
    const safeName = (attachment.fileName || 'ref.png').replace(/[^a-zA-Z0-9._-]/g, '_');
    const contentHash = createHash('sha256').update(attachment.bytes).digest('hex').slice(0, 12);
    const uniqueName = `studio_${contentHash}_${safeName}`;
    form.append('image', blob, uniqueName);
    form.append('subfolder', 'ideogram-studio');
    form.append('overwrite', 'true');
    form.append('type', 'input');

    let response: Response;
    try {
      response = await this.#fetch(`${this.baseUrl}/upload/image`, {
        method: 'POST',
        headers: this.#authHeaders(),
        body: form,
      });
    } catch (error) {
      throw new ComfyUiApiError(
        error instanceof Error
          ? `Failed to upload reference image to ComfyUI (${this.baseUrl}): ${error.message}`
          : `Failed to upload reference image to ComfyUI (${this.baseUrl}).`,
        503,
      );
    }

    if (!response.ok) {
      const detail = await response.text();
      throw new ComfyUiApiError(
        `ComfyUI POST /upload/image failed (HTTP ${response.status}): ${detail || response.statusText}`,
        response.status >= 400 && response.status < 600 ? response.status : 502,
      );
    }

    const data = (await response.json()) as {
      name?: string;
      subfolder?: string;
      type?: string;
    };
    if (!data.name) {
      throw new ComfyUiApiError(
        'ComfyUI /upload/image succeeded without returning a filename.',
        502,
      );
    }
    return {
      name: data.subfolder ? `${data.subfolder}/${data.name}` : data.name,
      subfolder: data.subfolder ?? '',
      type: data.type ?? 'input',
    };
  }

  async #queueWorkflow(
    graph: ComfyWorkflowGraph,
    evalExtraData?: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.baseUrl}/prompt`, {
        method: 'POST',
        headers: this.#authHeaders({
          'Content-Type': 'application/json',
          Accept: 'application/json',
        }),
        body: JSON.stringify({
          prompt: graph,
          ...(evalExtraData ? { extra_data: { ideogramEval: evalExtraData } } : {}),
        }),
      });
    } catch (error) {
      throw new ComfyUiApiError(
        error instanceof Error
          ? `Failed to connect to ComfyUI at ${this.baseUrl}: ${error.message}`
          : `Failed to connect to ComfyUI at ${this.baseUrl}.`,
        503,
      );
    }

    if (!response.ok) {
      const detail = await response.text();
      throw new ComfyUiApiError(
        `ComfyUI POST /prompt failed (HTTP ${response.status}): ${detail || response.statusText}`,
        response.status >= 400 && response.status < 600 ? response.status : 502,
      );
    }

    const data = (await response.json()) as {
      prompt_id?: string;
      node_errors?: Record<string, unknown>;
    };
    if (!data.prompt_id) {
      throw new ComfyUiApiError(
        `ComfyUI POST /prompt did not return a prompt_id: ${JSON.stringify(data.node_errors ?? data)}`,
        502,
      );
    }
    return data.prompt_id;
  }

  async submitGenerateJob(params: {
    readonly model: string;
    readonly compactPrompt: string;
    readonly width: number;
    readonly height: number;
    readonly steps: number;
    readonly seed?: number;
    readonly operation?: IdeogramOperation;
    readonly referenceImages?: readonly ComfyUiBinaryAttachment[];
    readonly maskImage?: ComfyUiBinaryAttachment | null;
    readonly maskBBoxes?: readonly IdeogramBBox[];
    readonly snapback?: Partial<SnapbackConfig>;
    readonly useMagicPromptLora?: boolean;
    readonly evalExtraData?: Readonly<Record<string, unknown>>;
    readonly onPromptSubmitted?: (promptId: string) => Promise<void> | void;
  }): Promise<{
    readonly jobId: string;
    readonly model: string;
    readonly seed: number;
    readonly workflowKind: 'ReferenceMultiLatent' | 'T2I';
    readonly referenceImageCount: number;
    readonly workflow: ComfyWorkflowGraph;
  }> {
    const models = await this.resolveInstalledModelPair(params.model);
    const seed = params.seed !== undefined ? params.seed : randomSeed();
    const refs = params.referenceImages ?? [];

    let workflow: ComfyWorkflowGraph;
    let workflowKind: 'ReferenceMultiLatent' | 'T2I' = 'T2I';
    if (refs.length > 0) {
      workflowKind = 'ReferenceMultiLatent';
      const uploadedRefs: string[] = [];
      for (const ref of refs) {
        const up = await this.uploadImage(ref);
        uploadedRefs.push(up.name);
      }

      let uploadedMaskName: string | null = null;
      if (params.maskImage) {
        const upMask = await this.uploadImage(params.maskImage);
        uploadedMaskName = upMask.name;
      } else if (
        params.snapback?.maskSource === 'selected-bboxes' &&
        params.maskBBoxes &&
        params.maskBBoxes.length > 0
      ) {
        const pngBytes = rasterizeBBoxesToPngMask(params.maskBBoxes, params.width, params.height);
        const upMask = await this.uploadImage({
          bytes: pngBytes,
          fileName: `snapback_bbox_mask_${Date.now()}.png`,
          mimeType: 'image/png',
        });
        uploadedMaskName = upMask.name;
      }

      const isRemix = params.operation === 'remix';
      const snapbackCfg: Partial<SnapbackConfig> = isRemix
        ? { ...(params.snapback ?? {}), enabled: false }
        : (params.snapback ?? { enabled: true });

      workflow = buildIdeogramEditWorkflow({
        promptText: params.compactPrompt,
        referenceImageNames: uploadedRefs,
        width: params.width,
        height: params.height,
        steps: params.steps,
        seed,
        models,
        useMagicPromptLora: params.useMagicPromptLora,
        snapback: snapbackCfg,
        maskImageName: uploadedMaskName,
        keepSourceResolution: !isRemix && (snapbackCfg.enabled ?? true),
      });
    } else {
      workflow = buildIdeogramT2iWorkflow({
        promptText: params.compactPrompt,
        width: params.width,
        height: params.height,
        steps: params.steps,
        seed,
        models,
        useMagicPromptLora: params.useMagicPromptLora,
      });
    }

    const jobId = await this.#queueWorkflow(workflow, params.evalExtraData);
    this.#jobSeedMap.set(jobId, seed);
    if (params.onPromptSubmitted) {
      await params.onPromptSubmitted(jobId);
    }
    return {
      jobId,
      model: models.diffusionModel,
      seed,
      workflowKind,
      referenceImageCount: refs.length,
      workflow,
    };
  }

  async getQueueStatus(timeoutMs = 800): Promise<{
    readonly runningCount: number;
    readonly pendingCount: number;
    readonly runningPromptIds: readonly string[];
    readonly pendingPromptIds: readonly string[];
  }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.#fetch(`${this.baseUrl}/queue`, {
        method: 'GET',
        headers: this.#authHeaders({ Accept: 'application/json' }),
        signal: controller.signal,
      });
      if (!response.ok) {
        return { runningCount: 0, pendingCount: 0, runningPromptIds: [], pendingPromptIds: [] };
      }
      const data = (await response.json()) as {
        readonly queue_running?: readonly unknown[];
        readonly queue_pending?: readonly unknown[];
      };
      const extractIds = (rows: readonly unknown[] | undefined): string[] => {
        if (!Array.isArray(rows)) return [];
        const ids: string[] = [];
        for (const row of rows) {
          if (Array.isArray(row) && typeof row[1] === 'string' && row[1]) {
            ids.push(row[1]);
          }
        }
        return ids;
      };
      const runningPromptIds = extractIds(data.queue_running);
      const pendingPromptIds = extractIds(data.queue_pending);
      return {
        runningCount: runningPromptIds.length,
        pendingCount: pendingPromptIds.length,
        runningPromptIds,
        pendingPromptIds,
      };
    } catch {
      return { runningCount: 0, pendingCount: 0, runningPromptIds: [], pendingPromptIds: [] };
    } finally {
      clearTimeout(timer);
    }
  }

  async #cancelPromptAndWait(promptId: string, drainMs = 10_000): Promise<void> {
    try {
      const queue = await this.getQueueStatus(1500);
      if (queue.pendingPromptIds.includes(promptId)) {
        await this.#fetch(`${this.baseUrl}/queue`, {
          method: 'POST',
          headers: this.#authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ delete: [promptId] }),
        });
      }
      if (queue.runningPromptIds.includes(promptId)) {
        await this.#fetch(`${this.baseUrl}/interrupt`, {
          method: 'POST',
          headers: this.#authHeaders({ 'Content-Type': 'application/json' }),
        });
        const drainDeadline = Date.now() + drainMs;
        while (Date.now() < drainDeadline) {
          const check = await this.getQueueStatus(1000);
          if (!check.runningPromptIds.includes(promptId)) break;
          await sleep(250);
        }
      }
    } catch {
      // Best-effort targeted cancel; worker still proceeds after drain cap.
    }
  }

  /**
   * Best-effort batch cancellation for ComfyUI prompt IDs belonging to a deleted or cancelled
   * eval run: removes matching pending entries from `/queue` and calls `/interrupt` if any
   * matching ID is currently executing.
   */
  async cancelPrompts(promptIds: readonly string[]): Promise<{
    readonly deletedPending: number;
    readonly interruptedRunning: boolean;
  }> {
    const idSet = new Set(promptIds.filter((id) => id.trim().length > 0));
    if (idSet.size === 0) {
      return { deletedPending: 0, interruptedRunning: false };
    }
    let deletedPending = 0;
    let interruptedRunning = false;
    try {
      const queue = await this.getQueueStatus(1500);
      const pendingToDelete = queue.pendingPromptIds.filter((id) => idSet.has(id));
      if (pendingToDelete.length > 0) {
        const res = await this.#fetch(`${this.baseUrl}/queue`, {
          method: 'POST',
          headers: this.#authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ delete: pendingToDelete }),
        });
        if (res.ok) {
          deletedPending = pendingToDelete.length;
        }
      }
      if (queue.runningPromptIds.some((id) => idSet.has(id))) {
        const res = await this.#fetch(`${this.baseUrl}/interrupt`, {
          method: 'POST',
          headers: this.#authHeaders({ 'Content-Type': 'application/json' }),
        });
        if (res.ok) {
          interruptedRunning = true;
        }
      }
    } catch {
      // Best-effort purge; do not block run deletion if ComfyUI is offline.
    }
    return { deletedPending, interruptedRunning };
  }

  async findPromptByEvalStepKey(
    stepKey: string,
    maxHistoryItems = 32,
  ): Promise<{ readonly promptId: string; readonly state: 'running' | 'pending' | 'completed' } | null> {
    if (!stepKey) return null;
    try {
      const qRes = await this.#fetch(`${this.baseUrl}/queue`, {
        method: 'GET',
        headers: this.#authHeaders({ Accept: 'application/json' }),
      });
      if (qRes.ok) {
        const qData = (await qRes.json()) as {
          queue_running?: unknown[];
          queue_pending?: unknown[];
        };
        const checkBucket = (
          bucket: unknown[] | undefined,
          state: 'running' | 'pending',
        ): { readonly promptId: string; readonly state: 'running' | 'pending' } | null => {
          for (const item of bucket ?? []) {
            if (!Array.isArray(item)) continue;
            const pid = typeof item[1] === 'string' ? item[1] : null;
            const extra = (item[3] ?? null) as { ideogramEval?: { stepKey?: string } } | null;
            if (pid && extra?.ideogramEval?.stepKey === stepKey) {
              return { promptId: pid, state };
            }
          }
          return null;
        };
        const runningHit = checkBucket(qData.queue_running, 'running');
        if (runningHit) return runningHit;
        const pendingHit = checkBucket(qData.queue_pending, 'pending');
        if (pendingHit) return pendingHit;
      }
    } catch {
      // ignore unreachable queue endpoint
    }

    try {
      const hRes = await this.#fetch(
        `${this.baseUrl}/history?max_items=${Math.max(1, Math.min(128, Math.floor(maxHistoryItems)))}`,
        {
          method: 'GET',
          headers: this.#authHeaders({ Accept: 'application/json' }),
        },
      );
      if (hRes.ok) {
        const hist = (await hRes.json()) as Record<
          string,
          { prompt?: unknown[] }
        >;
        for (const [promptId, entry] of Object.entries(hist)) {
          const extra = (entry?.prompt?.[3] ?? null) as {
            ideogramEval?: { stepKey?: string };
          } | null;
          if (extra?.ideogramEval?.stepKey === stepKey) {
            return { promptId, state: 'completed' };
          }
        }
      }
    } catch {
      // ignore unreachable history endpoint
    }
    return null;
  }

  async runMagicPrompt(params: {
    readonly shortPrompt: string;
    readonly width: number;
    readonly height: number;
    readonly seed?: number;
    readonly referenceImages?: readonly ComfyUiBinaryAttachment[];
    readonly timeoutMs?: number;
    readonly models?: Partial<ComfyIdeogramModelPair>;
    readonly signal?: AbortSignal;
    readonly evalExtraData?: Readonly<Record<string, unknown>>;
    readonly onPromptSubmitted?: (promptId: string) => Promise<void> | void;
    readonly resumePromptId?: string;
  }): Promise<{ readonly caption: string; readonly promptId: string }> {
    if (params.signal?.aborted) {
      throw new DOMException('ComfyUI Magic Prompt aborted before start.', 'AbortError');
    }

    let promptId: string;
    if (params.resumePromptId) {
      promptId = params.resumePromptId;
    } else {
      const uploadedRefs: string[] = [];
      for (const ref of params.referenceImages ?? []) {
        if (params.signal?.aborted) {
          throw new DOMException('ComfyUI Magic Prompt aborted during upload.', 'AbortError');
        }
        const up = await this.uploadImage(ref);
        uploadedRefs.push(up.name);
      }

      const installed = await this.resolveInstalledModelPair();
      const models: ComfyIdeogramModelPair = {
        ...installed,
        ...(params.models ?? {}),
      };
      const workflow = buildIdeogramMagicPromptWorkflow({
        shortPrompt: params.shortPrompt,
        width: params.width,
        height: params.height,
        seed: params.seed ?? randomSeed(),
        referenceImageNames: uploadedRefs,
        models,
      });
      promptId = await this.#queueWorkflow(workflow, params.evalExtraData);
      if (params.onPromptSubmitted) {
        await params.onPromptSubmitted(promptId);
      }
    }

    const envTimeout = Number(process.env.COMFYUI_MAGIC_PROMPT_TIMEOUT_MS);
    const defaultTimeoutMs = Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : 300_000;
    const deadline = Date.now() + (params.timeoutMs ?? defaultTimeoutMs);
    while (Date.now() < deadline) {
      if (params.signal?.aborted) {
        await this.#cancelPromptAndWait(promptId, 10_000);
        throw new DOMException(`ComfyUI Magic Prompt job ${promptId} cancelled.`, 'AbortError');
      }

      const response = await this.#fetch(
        `${this.baseUrl}/history/${encodeURIComponent(promptId)}`,
        {
          method: 'GET',
          headers: this.#authHeaders({ Accept: 'application/json' }),
        },
      );
      if (response.ok) {
        const hist = (await response.json()) as Record<string, Record<string, unknown>>;
        const entry = hist[promptId];
        if (entry) {
          const outputs = entry.outputs as Record<string, Record<string, unknown>> | undefined;
          const preview = outputs?.['52'] ?? outputs?.['7'];
          const textArr = preview?.text ?? preview?.string ?? preview?.caption;
          if (Array.isArray(textArr) && typeof textArr[0] === 'string') {
            return { caption: textArr[0], promptId };
          }
          const status = entry.status as
            | { readonly status_str?: string; readonly messages?: unknown[] }
            | undefined;
          if (status?.status_str === 'error') {
            throw new ComfyUiApiError(
              extractComfyExecutionError(
                status.messages,
                `ComfyUI Magic Prompt job ${promptId} failed.`,
              ),
              502,
            );
          }
          if (status?.status_str === 'success') {
            const outputKeys = outputs ? Object.keys(outputs).join(', ') : 'none';
            throw new ComfyUiApiError(
              `ComfyUI Magic Prompt job ${promptId} succeeded without text output in node 52 or 7 (output keys: ${outputKeys || 'none'}).`,
              502,
            );
          }
        }
      }
      await sleep(Math.min(800, this.#pollIntervalMs));
    }

    await this.#cancelPromptAndWait(promptId, 10_000);
    throw new ComfyUiApiError('Timed out waiting for ComfyUI Ideogram46MagicPrompt node.', 504);
  }

  async getJobStatus(
    jobId: string,
    options?: { readonly preferredOutputNodeId?: string; readonly fallbackSeed?: number },
  ): Promise<GenerationJobStatusResponse> {
    const resolvedSeed = this.#jobSeedMap.get(jobId) ?? options?.fallbackSeed ?? null;
    let histResponse: Response;
    try {
      histResponse = await this.#fetch(`${this.baseUrl}/history/${encodeURIComponent(jobId)}`, {
        method: 'GET',
        headers: this.#authHeaders({ Accept: 'application/json' }),
      });
    } catch (error) {
      throw new ComfyUiApiError(
        error instanceof Error
          ? `Failed to poll ComfyUI history for ${jobId}: ${error.message}`
          : `Failed to poll ComfyUI history for ${jobId}.`,
        503,
      );
    }

    if (!histResponse.ok) {
      throw new ComfyUiApiError(
        `ComfyUI GET /history/${jobId} returned HTTP ${histResponse.status}.`,
        histResponse.status >= 400 && histResponse.status < 600 ? histResponse.status : 502,
      );
    }

    const history = (await histResponse.json()) as Record<string, Record<string, unknown>>;
    const entry = history[jobId];

    if (entry) {
      const statusObj = entry.status as
        | {
            readonly status_str?: string;
            readonly completed?: boolean;
            readonly messages?: unknown[];
          }
        | undefined;
      if (statusObj?.status_str === 'error') {
        return {
          jobId,
          status: 'error',
          progress: null,
          imageId: null,
          imageUrl: null,
          seed: resolvedSeed,
          error: extractComfyExecutionError(
            statusObj.messages,
            `ComfyUI execution failed for prompt ${jobId}.`,
          ),
        };
      }

      const outputs = entry.outputs as
        | Record<
            string,
            { images?: Array<{ filename: string; subfolder?: string; type?: string }> }
          >
        | undefined;
      if (outputs) {
        const preferred = options?.preferredOutputNodeId;
        const candidateOutputs =
          preferred && outputs[preferred] ? [outputs[preferred]] : Object.values(outputs);
        for (const nodeOut of candidateOutputs) {
          const firstImg = nodeOut?.images?.[0];
          if (firstImg?.filename) {
            const imageId = encodeComfyImageId({
              filename: firstImg.filename,
              subfolder: firstImg.subfolder ?? '',
              type: firstImg.type ?? 'output',
            });
            return {
              jobId,
              status: 'done',
              progress: { step: 12, steps: 12, etaSeconds: 0 },
              imageId,
              imageUrl: `/api/images/${encodeURIComponent(imageId)}/file`,
              seed: resolvedSeed,
              error: null,
            };
          }
        }
      }
    }

    // Not in history yet → inspect /queue to distinguish running vs queued
    let status: GenerationJobStatusResponse['status'] = 'queued';
    try {
      const qRes = await this.#fetch(`${this.baseUrl}/queue`, {
        method: 'GET',
        headers: this.#authHeaders({ Accept: 'application/json' }),
      });
      if (qRes.ok) {
        const qData = (await qRes.json()) as {
          queue_running?: unknown[][];
          queue_pending?: unknown[][];
        };
        const isRunning = (qData.queue_running ?? []).some((item) => item[1] === jobId);
        if (isRunning) status = 'running';
      }
    } catch {
      // keep queued
    }

    return {
      jobId,
      status,
      progress: status === 'running' ? { step: 0, steps: 12, etaSeconds: null } : null,
      imageId: null,
      imageUrl: null,
      seed: this.#jobSeedMap.get(jobId) ?? null,
      error: null,
    };
  }

  async fetchImageFile(
    imageId: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly contentType: string }> {
    const decoded = decodeComfyImageId(imageId);
    if (!decoded) {
      throw new ComfyUiApiError(`Invalid ComfyUI imageId "${imageId}".`, 400);
    }

    const query = new URLSearchParams({
      filename: decoded.filename,
      subfolder: decoded.subfolder,
      type: decoded.type,
    });

    let response: Response;
    try {
      response = await this.#fetch(`${this.baseUrl}/view?${query.toString()}`, {
        method: 'GET',
        headers: this.#authHeaders(),
      });
    } catch (error) {
      throw new ComfyUiApiError(
        error instanceof Error
          ? `Failed to fetch ComfyUI image ${decoded.filename}: ${error.message}`
          : `Failed to fetch ComfyUI image ${decoded.filename}.`,
        503,
      );
    }

    if (!response.ok) {
      throw new ComfyUiApiError(
        `ComfyUI GET /view returned HTTP ${response.status} for ${decoded.filename}.`,
        response.status >= 400 && response.status < 600 ? response.status : 502,
      );
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    const contentType = response.headers.get('content-type') || 'image/png';
    return { bytes, contentType };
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
    readonly snapbackUsed?: boolean;
    readonly referenceSourceIds?: readonly string[];
    readonly timeoutMs?: number;
  }): Promise<IdeogramIntrospectionPackage> {
    const deadline = Date.now() + (params.timeoutMs ?? 600_000);
    let latest: GenerationJobStatusResponse;

    while (true) {
      latest = await this.getJobStatus(params.jobId);
      if (latest.status === 'done') break;
      if (latest.status === 'error' || latest.status === 'cancelled') {
        throw new ComfyUiApiError(
          latest.error ?? `ComfyUI job ${params.jobId} ended with status "${latest.status}".`,
          502,
        );
      }
      if (Date.now() > deadline) {
        throw new ComfyUiApiError(`Timed out waiting for ComfyUI job ${params.jobId}.`, 504);
      }
      await sleep(this.#pollIntervalMs);
    }

    if (!latest.imageId || !latest.imageUrl) {
      throw new ComfyUiApiError(
        `ComfyUI job ${params.jobId} completed without an output image.`,
        502,
      );
    }

    const completedAt = new Date().toISOString();
    let savedFiles: IdeogramIntrospectionPackage['savedFiles'];

    if (this.#outputDir) {
      try {
        const outDir = resolve(this.#outputDir);
        await mkdir(outDir, { recursive: true });
        const safeStem = `comfy_${params.jobId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16)}`;
        const imageFile = await this.fetchImageFile(latest.imageId);
        const outImg = resolve(outDir, `${safeStem}.png`);
        const outPrompt = resolve(outDir, `${safeStem}.prompt.json`);
        const outMeta = resolve(outDir, `${safeStem}.meta.json`);
        await writeFile(outImg, imageFile.bytes);
        await writeFile(outPrompt, `${params.prettyPrompt}\n`, 'utf8');
        await writeFile(
          outMeta,
          `${JSON.stringify(
            {
              jobId: params.jobId,
              imageId: latest.imageId,
              provider: 'comfyui',
              model: params.model,
              seed: latest.seed,
              width: params.width,
              height: params.height,
              steps: params.steps,
              operation: params.operation,
              snapbackUsed: params.snapbackUsed ?? false,
              referenceSourceIds: params.referenceSourceIds ?? [],
              completedAt,
            },
            null,
            2,
          )}\n`,
          'utf8',
        );
        savedFiles = {
          outputImage: outImg,
          savedPromptJson: outPrompt,
          savedMetaJson: outMeta,
        };
      } catch {
        // Ignore read-only filesystem errors (e.g. Netlify Functions)
      }
    }

    return {
      jobId: params.jobId,
      imageId: latest.imageId,
      imageUrl: latest.imageUrl,
      promptDownloadFilename: `${params.jobId.slice(0, 12)}.prompt.json`,
      model: params.model,
      seed: latest.seed,
      width: params.width,
      height: params.height,
      steps: params.steps,
      operation: params.operation,
      sourceProvider: 'comfyui',
      ...(params.referenceSourceIds?.length
        ? { referenceSourceIds: params.referenceSourceIds }
        : {}),
      ...(params.snapbackUsed !== undefined ? { snapbackUsed: params.snapbackUsed } : {}),
      styleBranch: params.styleBranch,
      stats: params.stats,
      prettyPrompt: params.prettyPrompt,
      compactPrompt: params.compactPrompt,
      caption: params.caption,
      warnings: params.warnings,
      savedFiles,
      completedAt,
    };
  }

  /**
   * Requests ComfyUI to unload cached models and free VRAM (`POST /free`).
   */
  async freeMemory(
    externalSignal?: AbortSignal,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const timeoutSignal = AbortSignal.timeout(10_000);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;
    try {
      const response = await this.#fetch(`${this.baseUrl}/free`, {
        method: 'POST',
        headers: this.#headersForJson(),
        body: JSON.stringify({ unload_models: true, free_memory: true }),
        signal,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        return {
          ok: false,
          error: `ComfyUI POST /free returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 140)}` : ''}`,
        };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to free ComfyUI memory.',
      };
    }
  }

  #headersForJson(): Record<string, string> {
    return this.#authHeaders({
      'Content-Type': 'application/json',
      Accept: 'application/json',
    });
  }

  /**
   * Executes background removal via the discovered BiRefNet ComfyUI adapter and returns the
   * output PNG bytes from the explicit `SaveImage` output node.
   */
  async runBiRefNetCutout(
    pngBytes: Uint8Array,
    options?: {
      readonly fileName?: string;
      readonly filenamePrefix?: string;
      readonly timeoutMs?: number;
      readonly onPromptSubmitted?: (promptId: string) => Promise<void> | void;
      readonly resumePromptId?: string;
      readonly evalExtraData?: Readonly<Record<string, unknown>>;
    },
    externalSignal?: AbortSignal,
  ): Promise<{
    readonly bytes: Uint8Array;
    readonly adapterId: string;
    readonly nodeClass: string;
    readonly modelName: string | null;
    readonly promptId: string;
  }> {
    let promptId: string;
    let adapterId = 'resumed';
    let nodeClass = 'resumed';
    let modelName: string | null = null;
    let outputNodeId: string | undefined;

    if (options?.resumePromptId) {
      promptId = options.resumePromptId;
    } else {
      const probe = await probeBiRefNetCapability((cls) =>
        this.#fetchNodeInfo(cls, externalSignal),
      );
      if (!probe.hasBiRefNetNode || !probe.adapterId || !probe.nodeClass) {
        throw new ComfyUiApiError(
          probe.diagnostic ?? 'No supported BiRefNet node installed in ComfyUI.',
          501,
        );
      }

      const nodeInfo = await this.#fetchNodeInfo(probe.nodeClass, externalSignal);
      const uploaded = await this.uploadImage({
        bytes: pngBytes,
        fileName: options?.fileName ?? `cutout_src_${Date.now()}.png`,
        mimeType: 'image/png',
      });

      const built = buildBiRefNetCutoutWorkflow({
        imageName: uploaded.name,
        adapterId: probe.adapterId,
        nodeClass: probe.nodeClass,
        modelName: probe.modelName,
        filenamePrefix: options?.filenamePrefix ?? 'ideogram_cutout',
        nodeInfo,
      });

      adapterId = probe.adapterId;
      nodeClass = probe.nodeClass;
      modelName = probe.modelName;
      outputNodeId = built.outputNodeId;

      promptId = await this.#queueWorkflow(built.graph, options?.evalExtraData);
      if (options?.onPromptSubmitted) {
        await options.onPromptSubmitted(promptId);
      }
    }

    const deadline = Date.now() + (options?.timeoutMs ?? 240_000);
    while (Date.now() < deadline) {
      if (externalSignal?.aborted) {
        await this.#cancelPromptAndWait(promptId, 10_000);
        throw new DOMException(`BiRefNet cutout job ${promptId} cancelled.`, 'AbortError');
      }
      const status = await this.getJobStatus(
        promptId,
        outputNodeId ? { preferredOutputNodeId: outputNodeId } : undefined,
      );
      if (status.status === 'done' && status.imageId) {
        const fetched = await this.fetchImageFile(status.imageId);
        return {
          bytes: fetched.bytes,
          adapterId,
          nodeClass,
          modelName,
          promptId,
        };
      }
      if (status.status === 'error' || status.status === 'cancelled') {
        throw new ComfyUiApiError(
          status.error ?? `BiRefNet cutout job ${promptId} ended with status "${status.status}".`,
          502,
        );
      }
      await sleep(Math.min(500, this.#pollIntervalMs));
    }

    await this.#cancelPromptAndWait(promptId, 10_000);
    throw new ComfyUiApiError(`Timed out waiting for BiRefNet cutout job ${promptId}.`, 504);
  }
}
