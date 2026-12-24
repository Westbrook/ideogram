/**
 * Server-side local vision extraction adapter (`LocalVisionExtractor`) implementing
 * `VisionExtractorAdapter` for:
 * - Ollama `/api/chat` (`stream: true`, `allowFallback: false`, structured JSON schema)
 * - Ollama `/v1/systemone` (`d1-omni:2b`, 1 image per request, partial-success outcomes)
 * - ComfyUI `Ideogram46MagicPrompt` (via `ComfyUiClient.runMagicPrompt`)
 *
 * Keeps `src/server/ollama-client.ts` untouched in Phase 1 and stores probe TTL caches on
 * `globalThis.__ideogramVisionProbeCache` so Vite per-request handler recreation preserves them.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  type BatchComparisonRequest,
  type BatchComparisonResult,
  type BatchEntityLink,
  type CandidateConfirmationOutcome,
  type CandidateConfirmationRequest,
  type CandidateConfirmationResult,
  DEFAULT_COMPARE_PROMPT,
  DEFAULT_EXTRACTION_PROMPT,
  emptySidecarMetadata,
  type HarvestEntityLinkKind,
  type HarvestObservation,
  type SidecarElementAnnotation,
  type SidecarElementKind,
  type SidecarExtractionMetadata,
  type SidecarSemanticPairOutcome,
  type SidecarSemanticPairRequest,
  type SidecarTagComparisonRequest,
  type SidecarTagComparisonResult,
  type SingleImageExtractionRequest,
  VISION_ERROR_HTTP_STATUS,
  VISION_QUEUE_LIMITS,
  type VisionExtractionErrorCode,
  type VisionExtractorAdapter,
  type VisionModelCapability,
  type VisionProgressEvent,
  type VisionProviderId,
  type VisionQueueSnapshot,
} from '../schema/harvest-types.js';
import type {
  DiffusionBearModelsStatus,
  IdeogramCaptionPayload,
} from '../schema/ideogram-types.js';
import { validateCaptionPayload } from '../schema/ideogram-validator.js';
import type { ComfyUiClient } from './comfyui-client.js';

export const DEFAULT_OLLAMA_VISION_MODELS = 'qwen4:latest,qwen3.8:27b,inkling-2-mini';
export const DEFAULT_SYSTEM_ONE_MODEL = 'd1-omni:2b';

export class VisionExtractionError extends Error {
  readonly code: VisionExtractionErrorCode;
  readonly statusCode: number;
  readonly provider: VisionProviderId;
  readonly modelId: string;

  constructor(
    code: VisionExtractionErrorCode,
    message: string,
    provider: VisionProviderId,
    modelId: string,
  ) {
    super(message);
    this.name = 'VisionExtractionError';
    this.code = code;
    this.statusCode = VISION_ERROR_HTTP_STATUS[code];
    this.provider = provider;
    this.modelId = modelId;
  }
}

export interface LocalVisionExtractorConfig {
  readonly ollamaBaseUrl?: string;
  readonly ollamaApiKey?: string;
  readonly systemOneModel?: string;
  readonly candidateVisionModels?: readonly string[];
  readonly comfyClient?: ComfyUiClient;
  readonly fetchImpl?: typeof fetch;
}

interface ShowCacheEntry {
  readonly supportsVision: boolean;
  readonly cachedAt: number;
}

interface VisionProbeCacheStore {
  readonly showByKey: Map<string, ShowCacheEntry>;
  vramCache: {
    readonly key: string;
    readonly value: VisionQueueSnapshot['daemonVram'];
    readonly cachedAt: number;
  } | null;
}

declare global {
  var __ideogramVisionProbeCache: VisionProbeCacheStore | undefined;
}

function getProbeCache(): VisionProbeCacheStore {
  if (!globalThis.__ideogramVisionProbeCache) {
    globalThis.__ideogramVisionProbeCache = {
      showByKey: new Map(),
      vramCache: null,
    };
  }
  return globalThis.__ideogramVisionProbeCache;
}

export function parseConfiguredVisionModels(raw?: string): readonly string[] {
  const source = raw ?? process.env.OLLAMA_VISION_MODELS ?? DEFAULT_OLLAMA_VISION_MODELS;
  const list = source
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return list.length > 0 ? list : DEFAULT_OLLAMA_VISION_MODELS.split(',');
}

function sha256Short(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function alignTo32(value: number): number {
  const clamped = Math.max(256, Math.min(4096, Math.round(value)));
  return Math.max(256, Math.round(clamped / 32) * 32);
}

function nsToMs(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
  return Math.round(raw / 1_000_000);
}

function stripMarkdownJsonFence(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    const firstNewline = trimmed.indexOf('\n');
    if (firstNewline >= 0) {
      const inner = trimmed.slice(firstNewline + 1);
      const closeIdx = inner.lastIndexOf('```');
      if (closeIdx >= 0) return inner.slice(0, closeIdx).trim();
    }
  }
  return trimmed;
}

const EXTRACTION_FORMAT_SCHEMA = {
  type: 'object',
  required: ['caption', 'sidecar'],
  properties: {
    caption: {
      type: 'object',
      required: ['high_level_description', 'compositional_deconstruction'],
      properties: {
        high_level_description: { type: 'string' },
        style_description: {
          type: 'object',
          properties: {
            photo: { type: 'string' },
            art_style: { type: 'string' },
            color_palette: {
              type: 'array',
              items: { type: 'string' },
              maxItems: 16,
            },
          },
        },
        compositional_deconstruction: {
          type: 'object',
          required: ['background', 'elements'],
          properties: {
            background: { type: 'string' },
            elements: {
              type: 'array',
              items: {
                type: 'object',
                required: ['type', 'bbox', 'desc'],
                properties: {
                  type: { type: 'string', enum: ['obj', 'text'] },
                  bbox: {
                    type: 'object',
                    required: ['x_min', 'y_min', 'x_max', 'y_max'],
                    properties: {
                      x_min: { type: 'integer', minimum: 0, maximum: 1000 },
                      y_min: { type: 'integer', minimum: 0, maximum: 1000 },
                      x_max: { type: 'integer', minimum: 0, maximum: 1000 },
                      y_max: { type: 'integer', minimum: 0, maximum: 1000 },
                    },
                  },
                  text: { type: 'string' },
                  desc: { type: 'string' },
                  color_palette: {
                    type: 'array',
                    items: { type: 'string' },
                    maxItems: 5,
                  },
                },
              },
            },
          },
        },
      },
    },
    sidecar: {
      type: 'object',
      required: [
        'elements',
        'characters',
        'costumes',
        'locations',
        'timeOfDay',
        'season',
        'composition',
      ],
      properties: {
        elements: {
          type: 'array',
          items: {
            type: 'object',
            required: ['elementIndex'],
            properties: {
              elementIndex: { type: 'integer', minimum: 0 },
              kind: {
                type: 'string',
                enum: ['character', 'costume', 'prop', 'location', 'text', 'other'],
              },
              identity: {
                type: 'string',
                description:
                  'What the element IS, free of pose/expression/action, valid in any other image.',
              },
              pose: { type: 'string' },
              expression: { type: 'string' },
              gaze: { type: 'string' },
              action: { type: 'string' },
              relation: { type: 'string' },
              style: { type: 'string' },
              background: { type: 'string' },
            },
          },
        },
        characters: {
          type: 'array',
          items: { type: 'string' },
          description: 'Concise canonical lowercase character noun phrases.',
        },
        costumes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Concise canonical lowercase garment or accessory phrases.',
        },
        locations: {
          type: 'array',
          items: { type: 'string' },
          description: 'Concise canonical lowercase setting or location phrases.',
        },
        timeOfDay: {
          type: ['string', 'null'],
          description: 'Single lowercase time-of-day label, or null if ambiguous.',
        },
        season: {
          type: ['string', 'null'],
          description: 'Single lowercase season label, or null if ambiguous.',
        },
        composition: {
          type: ['string', 'null'],
          description: 'Concise lowercase framing and subject placement, or null if ambiguous.',
        },
      },
    },
  },
} as const;

const COMPARE_FORMAT_SCHEMA = {
  type: 'object',
  required: ['entityLinks'],
  properties: {
    entityLinks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['label', 'kind', 'imageLabels'],
        properties: {
          label: { type: 'string' },
          kind: { type: 'string', enum: ['character', 'costume', 'location', 'text'] },
          imageLabels: { type: 'array', items: { type: 'string' } },
          evidence: { type: 'string' },
        },
      },
    },
  },
} as const;

const SIDECAR_ELEMENT_KINDS: ReadonlySet<string> = new Set([
  'character',
  'costume',
  'prop',
  'location',
  'text',
  'other',
]);

function sanitizeSidecar(raw: unknown): SidecarExtractionMetadata {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return emptySidecarMetadata();
  }
  const obj = raw as Record<string, unknown>;
  const asStringList = (val: unknown): string[] =>
    Array.isArray(val)
      ? val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [];
  const elements: SidecarElementAnnotation[] = [];
  if (Array.isArray(obj.elements)) {
    for (const item of obj.elements) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.elementIndex !== 'number' || !Number.isFinite(rec.elementIndex)) continue;
      const text = (value: unknown): string | undefined =>
        typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
      const kind = text(rec.kind);
      const fields = {
        identity: text(rec.identity),
        pose: text(rec.pose),
        expression: text(rec.expression),
        gaze: text(rec.gaze),
        action: text(rec.action),
        relation: text(rec.relation),
      };
      elements.push({
        elementIndex: rec.elementIndex,
        ...(typeof rec.style === 'string' ? { style: rec.style } : {}),
        ...(typeof rec.background === 'string' ? { background: rec.background } : {}),
        ...(kind && SIDECAR_ELEMENT_KINDS.has(kind) ? { kind: kind as SidecarElementKind } : {}),
        ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)),
      });
    }
  }
  return {
    elements,
    characters: asStringList(obj.characters),
    costumes: asStringList(obj.costumes),
    locations: asStringList(obj.locations),
    timeOfDay: typeof obj.timeOfDay === 'string' ? obj.timeOfDay : null,
    season: typeof obj.season === 'string' ? obj.season : null,
    composition: typeof obj.composition === 'string' ? obj.composition : null,
  };
}

function normalizeExtractionBbox(raw: unknown): unknown {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return raw;
  const obj = raw as Record<string, unknown>;
  const xMin = obj.x_min;
  const yMin = obj.y_min;
  const xMax = obj.x_max;
  const yMax = obj.y_max;
  if (
    typeof xMin === 'number' &&
    typeof yMin === 'number' &&
    typeof xMax === 'number' &&
    typeof yMax === 'number' &&
    Number.isFinite(xMin) &&
    Number.isFinite(yMin) &&
    Number.isFinite(xMax) &&
    Number.isFinite(yMax)
  ) {
    return [Math.round(yMin), Math.round(xMin), Math.round(yMax), Math.round(xMax)];
  }
  return raw;
}

function normalizeExtractionCaptionBboxes(
  candidate: Record<string, unknown>,
): Record<string, unknown> {
  const comp = candidate.compositional_deconstruction;
  if (!comp || typeof comp !== 'object' || Array.isArray(comp)) return candidate;
  const compObj = comp as Record<string, unknown>;
  if (!Array.isArray(compObj.elements)) return candidate;
  let changed = false;
  const elements = compObj.elements.map((el) => {
    if (!el || typeof el !== 'object' || Array.isArray(el)) return el;
    const rec = el as Record<string, unknown>;
    const normalizedBbox = normalizeExtractionBbox(rec.bbox);
    if (normalizedBbox === rec.bbox) return el;
    changed = true;
    return { ...rec, bbox: normalizedBbox };
  });
  if (!changed) return candidate;
  return {
    ...candidate,
    compositional_deconstruction: {
      ...compObj,
      elements,
    },
  };
}

export function classifyCaptionOutput(rawText: string): {
  readonly outputKind: HarvestObservation['outputKind'];
  readonly captionPayload: IdeogramCaptionPayload | null;
  readonly sidecar: SidecarExtractionMetadata;
  readonly validationErrors: readonly string[];
  readonly parsedOk: boolean;
} {
  const cleaned = stripMarkdownJsonFence(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      outputKind: 'unstructured',
      captionPayload: null,
      sidecar: emptySidecarMetadata(),
      validationErrors: [`JSON parse failed: ${err instanceof Error ? err.message : String(err)}`],
      parsedOk: false,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      outputKind: 'unstructured',
      captionPayload: null,
      sidecar: emptySidecarMetadata(),
      validationErrors: ['Expected top-level JSON object.'],
      parsedOk: false,
    };
  }

  const root = parsed as Record<string, unknown>;
  const hasWrapper = 'caption' in root && root.caption && typeof root.caption === 'object';
  const candidate = (hasWrapper ? root.caption : root) as Record<string, unknown>;
  const sidecar = sanitizeSidecar(root.sidecar);

  if ('instruction_caption' in candidate && candidate.instruction_caption) {
    const payload = candidate as unknown as IdeogramCaptionPayload;
    const validation = validateCaptionPayload(payload);
    return {
      outputKind: 'instruction-caption',
      captionPayload: payload,
      sidecar,
      validationErrors: validation.errors.map((issue) => issue.message),
      parsedOk: true,
    };
  }

  if ('high_level_description' in candidate || 'compositional_deconstruction' in candidate) {
    const normalized = normalizeExtractionCaptionBboxes(candidate);
    const payload = normalized as unknown as IdeogramCaptionPayload;
    const validation = validateCaptionPayload(payload);
    return {
      outputKind: 't2i-caption',
      captionPayload: payload,
      sidecar,
      validationErrors: validation.errors.map((issue) => issue.message),
      parsedOk: true,
    };
  }

  return {
    outputKind: 'unstructured',
    captionPayload: null,
    sidecar,
    validationErrors: ['Parsed JSON did not match t2i-caption or instruction-caption shape.'],
    parsedOk: true,
  };
}

function modelHasVisionMetadata(showJson: unknown): boolean {
  if (!showJson || typeof showJson !== 'object' || Array.isArray(showJson)) return false;
  const obj = showJson as Record<string, unknown>;
  if (Array.isArray(obj.capabilities) && obj.capabilities.includes('vision')) {
    return true;
  }
  if (obj.model_info && typeof obj.model_info === 'object' && !Array.isArray(obj.model_info)) {
    const pattern = /\.vision\.|projector|mmproj/i;
    for (const key of Object.keys(obj.model_info as Record<string, unknown>)) {
      if (pattern.test(key)) return true;
    }
  }
  return false;
}

function combineSignals(
  parent?: AbortSignal,
  timeoutMs?: number,
): {
  readonly signal: AbortSignal;
  readonly cleanup: () => void;
  readonly didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer =
    typeof timeoutMs === 'number' && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new DOMException(`Timed out after ${timeoutMs}ms.`, 'TimeoutError'));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (parent) parent.removeEventListener('abort', onParentAbort);
    },
  };
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

function buildSidecarState(pair: SidecarSemanticPairRequest): Record<string, string> {
  if (pair.field === 'attribute') {
    return {
      caption_text: pair.predicted,
      target_attribute: pair.groundTruth,
    };
  }
  if (pair.field === 'identity') {
    return {
      predicted_subject: pair.predicted,
      ground_truth_subject: pair.groundTruth,
    };
  }
  return {
    field: pair.field,
    predicted_tag: pair.predicted,
    ground_truth_tag: pair.groundTruth,
  };
}

/**
 * Text-only System 1 question for a sidecar pair. `attribute` asks for containment (does the caption
 * text state or clearly imply the ground-truth attribute), `identity` for same-subject equivalence,
 * and every other field for tag equivalence.
 */
function buildSidecarQuestion(pair: SidecarSemanticPairRequest): {
  readonly instructions: string;
  readonly criteria: { readonly true: string; readonly false: string };
} {
  if (pair.field === 'attribute') {
    return {
      instructions: `Does the caption text mention or clearly imply the visual detail "${pair.groundTruth}"?`,
      criteria: {
        true: `The caption states or clearly implies "${pair.groundTruth}". Synonyms, paraphrases, and close visual equivalents count (for example "middle-aged" for "older", "t-shirt" for "short-sleeve top", "bandaged hand" for "white bandage on hand", or close color shades).`,
        false: `The caption completely omits "${pair.groundTruth}" or directly contradicts it.`,
      },
    };
  }
  if (pair.field === 'identity') {
    return {
      instructions: `Determine whether the predicted subject description "${pair.predicted}" and the ground-truth description "${pair.groundTruth}" can describe the same person or object, ignoring pose, expression and extra detail.`,
      criteria: {
        true: 'Both descriptions could refer to the same subject: no contradiction in the identifying features they share (age, sex, hair, facial hair, garment type).',
        false:
          'The descriptions contradict each other on an identifying feature, or describe different kinds of subject.',
      },
    };
  }
  return {
    instructions: `Determine whether the predicted ${pair.field} tag "${pair.predicted}" describes essentially the same concept or visual item as the ground-truth tag "${pair.groundTruth}".`,
    criteria: {
      true: `Both tags refer to the same ${pair.field} concept, even with different wording or detail.`,
      false: `The tags refer to different, contradictory, or unrelated ${pair.field} concepts.`,
    },
  };
}

/** Tolerates `[IMG_1]`, `IMG_1`, `img 1` and `img-1` so a formatting slip does not drop a link. */
function normalizeImageLabel(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[[\]\s-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function computeAllPairs(ids: readonly string[]): Array<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const a = ids[i]!;
      const b = ids[j]!;
      out.push(a < b ? [a, b] : [b, a]);
    }
  }
  return out;
}

export class LocalVisionExtractor implements VisionExtractorAdapter {
  readonly ollamaBaseUrl: string;
  readonly systemOneModel: string;
  readonly candidateVisionModels: readonly string[];
  readonly #apiKey: string;
  readonly #comfyClient?: ComfyUiClient;
  readonly #fetch: typeof fetch;

  constructor(config: LocalVisionExtractorConfig = {}) {
    this.ollamaBaseUrl = (
      config.ollamaBaseUrl ??
      process.env.OLLAMA_BASE_URL ??
      'http://127.0.0.1:11434'
    ).replace(/\/+$/, '');
    this.#apiKey = (config.ollamaApiKey ?? process.env.OLLAMA_API_KEY ?? '').trim();
    this.systemOneModel = (config.systemOneModel ?? DEFAULT_SYSTEM_ONE_MODEL).trim();
    this.candidateVisionModels = config.candidateVisionModels ?? parseConfiguredVisionModels();
    this.#comfyClient = config.comfyClient;
    this.#fetch = config.fetchImpl ?? fetch;
  }

  #headers(extra?: Readonly<Record<string, string>>): Record<string, string> {
    const out: Record<string, string> = { ...extra };
    if (this.#apiKey) out.Authorization = `Bearer ${this.#apiKey}`;
    return out;
  }

  async listInstalledOllamaModels(
    timeoutMs: number = VISION_QUEUE_LIMITS.upstreamProbeTimeoutMs,
  ): Promise<readonly string[] | null> {
    const { signal, cleanup } = combineSignals(undefined, timeoutMs);
    try {
      const res = await this.#fetch(`${this.ollamaBaseUrl}/api/tags`, {
        method: 'GET',
        headers: this.#headers({ Accept: 'application/json' }),
        signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        readonly models?: readonly { readonly name?: string; readonly model?: string }[];
      };
      if (!Array.isArray(data.models)) return [];
      const names = new Set<string>();
      for (const m of data.models) {
        if (typeof m.name === 'string' && m.name.trim()) names.add(m.name.trim());
        if (typeof m.model === 'string' && m.model.trim()) names.add(m.model.trim());
      }
      return [...names];
    } catch {
      return null;
    } finally {
      cleanup();
    }
  }

  async #probeOllamaVisionSupport(modelId: string, timeoutMs: number): Promise<boolean> {
    const cache = getProbeCache();
    const key = `${this.ollamaBaseUrl}::${modelId}`;
    const existing = cache.showByKey.get(key);
    if (existing && Date.now() - existing.cachedAt < VISION_QUEUE_LIMITS.capabilityCacheTtlMs) {
      return existing.supportsVision;
    }

    const { signal, cleanup } = combineSignals(undefined, timeoutMs);
    try {
      const res = await this.#fetch(`${this.ollamaBaseUrl}/api/show`, {
        method: 'POST',
        headers: this.#headers({ 'Content-Type': 'application/json', Accept: 'application/json' }),
        body: JSON.stringify({ model: modelId }),
        signal,
      });
      if (!res.ok) return false;
      const data = await res.json();
      const supportsVision = modelHasVisionMetadata(data);
      cache.showByKey.set(key, { supportsVision, cachedAt: Date.now() });
      return supportsVision;
    } catch {
      return false;
    } finally {
      cleanup();
    }
  }

  async probeCapabilities(
    timeoutMs: number = VISION_QUEUE_LIMITS.upstreamProbeTimeoutMs,
    preFetchedComfyStatus?: DiffusionBearModelsStatus | null,
  ): Promise<readonly VisionModelCapability[]> {
    const capabilities: VisionModelCapability[] = [];
    const installedOllama = await this.listInstalledOllamaModels(timeoutMs);
    const installedSet = new Set(installedOllama ?? []);

    for (const modelId of this.candidateVisionModels) {
      const installed =
        installedSet.has(modelId) ||
        (!modelId.includes(':') && installedSet.has(`${modelId}:latest`));
      const supportsVision = installed
        ? await this.#probeOllamaVisionSupport(modelId, timeoutMs)
        : false;
      capabilities.push({
        provider: 'ollama-chat',
        modelId,
        installed,
        supportsVision,
        supportsStructuredJson: true,
        ...(installedOllama === null ? { notes: 'Ollama unreachable' } : {}),
      });
    }

    // System 1 confirmation model (`d1-omni:2b`)
    const sys1Installed =
      installedSet.has(this.systemOneModel) ||
      (!this.systemOneModel.includes(':') && installedSet.has(`${this.systemOneModel}:latest`));
    capabilities.push({
      provider: 'ollama-systemone',
      modelId: this.systemOneModel,
      installed: sys1Installed,
      supportsVision: sys1Installed,
      supportsStructuredJson: true,
      ...(installedOllama === null ? { notes: 'Ollama unreachable' } : {}),
    });

    // ComfyUI Ideogram46MagicPrompt (reuse pre-fetched modelsStatus when available)
    let comfyStatus = preFetchedComfyStatus ?? null;
    if (!comfyStatus && this.#comfyClient) {
      try {
        comfyStatus = await this.#comfyClient.listModels(timeoutMs);
      } catch {
        comfyStatus = null;
      }
    }
    const comfyReady = Boolean(
      comfyStatus?.comfyUi?.hasMagicPromptNode && comfyStatus?.comfyUi?.hasMagicPromptLora,
    );
    capabilities.push({
      provider: 'comfyui-magic-prompt',
      modelId: 'Ideogram46MagicPrompt',
      installed: comfyReady,
      supportsVision: comfyReady,
      supportsStructuredJson: true,
      ...(!comfyReady
        ? { notes: 'Requires ComfyUI Ideogram46MagicPrompt node and MagicPrompt LoRA' }
        : {}),
    });

    return capabilities;
  }

  async probeDaemonVram(): Promise<VisionQueueSnapshot['daemonVram']> {
    const cache = getProbeCache();
    const key = this.ollamaBaseUrl;
    if (
      cache.vramCache &&
      cache.vramCache.key === key &&
      Date.now() - cache.vramCache.cachedAt < VISION_QUEUE_LIMITS.vramCacheTtlMs
    ) {
      return cache.vramCache.value;
    }

    const fetchOllamaPs = async () => {
      const { signal, cleanup } = combineSignals(
        undefined,
        VISION_QUEUE_LIMITS.upstreamProbeTimeoutMs,
      );
      try {
        const res = await this.#fetch(`${this.ollamaBaseUrl}/api/ps`, {
          method: 'GET',
          headers: this.#headers({ Accept: 'application/json' }),
          signal,
        });
        if (!res.ok) return [];
        const data = (await res.json()) as {
          readonly models?: readonly {
            readonly name?: string;
            readonly model?: string;
            readonly size_vram?: number;
            readonly expires_at?: string;
          }[];
        };
        if (!Array.isArray(data.models)) return [];
        return data.models.map((item) => ({
          model:
            typeof item.name === 'string'
              ? item.name
              : typeof item.model === 'string'
                ? item.model
                : 'unknown',
          sizeVramBytes: typeof item.size_vram === 'number' ? item.size_vram : 0,
          expiresAt: typeof item.expires_at === 'string' ? item.expires_at : '',
        }));
      } catch {
        return [];
      } finally {
        cleanup();
      }
    };

    const [ollamaModels, comfyQueue] = await Promise.all([
      fetchOllamaPs(),
      this.#comfyClient
        ? this.#comfyClient.getQueueStatus(VISION_QUEUE_LIMITS.upstreamProbeTimeoutMs)
        : Promise.resolve({
            runningCount: 0,
            pendingCount: 0,
            runningPromptIds: [],
            pendingPromptIds: [],
          }),
    ]);

    const snapshot: VisionQueueSnapshot['daemonVram'] = {
      ollamaModels,
      comfyRunningCount: comfyQueue.runningCount,
      comfyPendingCount: comfyQueue.pendingCount,
      sampledAt: new Date().toISOString(),
    };
    cache.vramCache = { key, value: snapshot, cachedAt: Date.now() };
    return snapshot;
  }

  async #streamOllamaChat(params: {
    readonly modelId: string;
    readonly prompt: string;
    readonly imagesBase64: readonly string[];
    readonly formatSchema: Record<string, unknown>;
    readonly temperature: number;
    readonly think: boolean;
    readonly numPredict: number;
    readonly seed?: number;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
    readonly onProgress?: (event: VisionProgressEvent) => void;
    readonly phaseStart?: number;
    readonly bisectCount?: number;
  }): Promise<{
    readonly rawText: string;
    readonly loadDurationMs: number | null;
    readonly inferenceDurationMs: number;
    readonly promptTokens: number | null;
    readonly evalTokens: number | null;
  }> {
    const startedAt = params.phaseStart ?? Date.now();
    const bisectCount = params.bisectCount ?? 0;
    params.onProgress?.({
      phase: 'loading_weights',
      tokensGenerated: 0,
      bisectCount,
      elapsedMs: Date.now() - startedAt,
    });

    const { signal, didTimeout, cleanup } = combineSignals(params.signal, params.timeoutMs);
    try {
      const response = await this.#fetch(`${this.ollamaBaseUrl}/api/chat`, {
        method: 'POST',
        headers: this.#headers({
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson',
        }),
        body: JSON.stringify({
          model: params.modelId,
          stream: true,
          think: params.think,
          keep_alive: '10m',
          format: params.formatSchema,
          options: {
            temperature: params.temperature,
            num_predict: params.numPredict,
            num_ctx: 8192,
            ...(params.seed !== undefined ? { seed: params.seed } : {}),
          },
          messages: [
            {
              role: 'user',
              content: params.prompt,
              images: [...params.imagesBase64],
            },
          ],
        }),
        signal,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const code: VisionExtractionErrorCode =
          response.status === 404 ? 'model_not_installed' : 'model_unreachable';
        throw new VisionExtractionError(
          code,
          `Ollama /api/chat (${params.modelId}) returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 180)}` : ''}.`,
          'ollama-chat',
          params.modelId,
        );
      }

      const decoder = new TextDecoder();
      let buffer = '';
      let rawText = '';
      let tokensGenerated = 0;
      let loadDurationMs: number | null = null;
      let evalDurationMs: number | null = null;
      let promptTokens: number | null = null;
      let evalTokens: number | null = null;

      const processLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let chunk: Record<string, unknown>;
        try {
          chunk = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }
        const msg = chunk.message as { readonly content?: string } | undefined;
        if (typeof msg?.content === 'string' && msg.content.length > 0) {
          rawText += msg.content;
          tokensGenerated += 1;
          params.onProgress?.({
            phase: 'generating_tokens',
            tokensGenerated,
            bisectCount,
            elapsedMs: Date.now() - startedAt,
          });
        }
        if (chunk.done === true) {
          loadDurationMs = nsToMs(chunk.load_duration);
          evalDurationMs = nsToMs(chunk.eval_duration);
          promptTokens =
            typeof chunk.prompt_eval_count === 'number' ? chunk.prompt_eval_count : null;
          evalTokens = typeof chunk.eval_count === 'number' ? chunk.eval_count : tokensGenerated;
        }
      };

      const pushChunk = (value: unknown): void => {
        if (typeof value === 'string') {
          buffer += value;
        } else if (value instanceof Uint8Array) {
          buffer += decoder.decode(value, { stream: true });
        } else if (ArrayBuffer.isView(value)) {
          buffer += decoder.decode(
            new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
            { stream: true },
          );
        }
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      };

      const body = response.body as unknown;
      if (body && typeof (body as { getReader?: unknown }).getReader === 'function') {
        const reader = (body as ReadableStream<Uint8Array>).getReader();
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          pushChunk(value);
        }
      } else if (
        body &&
        typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
      ) {
        for await (const chunk of body as AsyncIterable<unknown>) {
          pushChunk(chunk);
        }
      } else if (typeof response.text === 'function') {
        pushChunk(await response.text());
      } else {
        throw new VisionExtractionError(
          'malformed_json',
          `Ollama /api/chat (${params.modelId}) returned unreadable stream body.`,
          'ollama-chat',
          params.modelId,
        );
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        processLine(buffer);
      }

      const wallMs = Date.now() - startedAt;
      return {
        rawText,
        loadDurationMs,
        inferenceDurationMs: evalDurationMs ?? wallMs,
        promptTokens,
        evalTokens: evalTokens ?? tokensGenerated,
      };
    } catch (err) {
      if (err instanceof VisionExtractionError) throw err;
      if (didTimeout()) {
        throw new VisionExtractionError(
          'timeout',
          `Ollama /api/chat (${params.modelId}) timed out after ${params.timeoutMs}ms.`,
          'ollama-chat',
          params.modelId,
        );
      }
      if (isAbortError(err)) throw err;
      throw new VisionExtractionError(
        'model_unreachable',
        `Ollama /api/chat (${params.modelId}) failed: ${err instanceof Error ? err.message : String(err)}`,
        'ollama-chat',
        params.modelId,
      );
    } finally {
      cleanup();
    }
  }

  async extractSingle(
    req: SingleImageExtractionRequest,
    signal?: AbortSignal,
    onProgress?: (event: VisionProgressEvent) => void,
  ): Promise<HarvestObservation> {
    const startedAt = Date.now();
    const basePrompt = (req.promptTemplate ?? DEFAULT_EXTRACTION_PROMPT).trim();
    // The hash identifies the template; the per-image measured palette is context, not template.
    const promptHash = sha256Short(basePrompt);
    const measured = (req.measuredPalette ?? []).filter((hex) => /^#[0-9a-f]{6}$/i.test(hex));
    const prompt =
      measured.length > 0
        ? `${basePrompt}\nMeasured dominant colors of this image (unordered): ${measured
            .slice(0, 8)
            .map((hex) => hex.toUpperCase())
            .join(
              ', ',
            )}. Use them only to name colors accurately in words (for example olive, rust, slate blue); do not output them as a palette.`
        : basePrompt;
    const temperature = req.temperature ?? 0.1;
    const think = req.think ?? false;
    const numPredict = req.numPredict ?? 2560;

    if (req.provider === 'comfyui-magic-prompt') {
      if (!this.#comfyClient) {
        throw new VisionExtractionError(
          'model_unreachable',
          'ComfyUI client is not configured for Ideogram46MagicPrompt.',
          'comfyui-magic-prompt',
          req.modelId,
        );
      }
      onProgress?.({ phase: 'loading_weights', tokensGenerated: 0, bisectCount: 0, elapsedMs: 0 });
      try {
        const result = await this.#comfyClient.runMagicPrompt({
          shortPrompt: prompt,
          width: alignTo32(req.width),
          height: alignTo32(req.height),
          referenceImages: [
            {
              bytes: req.imageBytes,
              fileName: `harvest_${req.contentHash.slice(0, 12)}.png`,
              mimeType: req.mimeType,
            },
          ],
          signal,
        });
        const classified = classifyCaptionOutput(result.caption);
        return {
          observationId: randomUUID(),
          contentHash: req.contentHash,
          extractorId: 'comfyui-magic-prompt-v1',
          provider: 'comfyui-magic-prompt',
          modelId: req.modelId,
          promptVersion: req.promptVersion,
          createdAt: new Date().toISOString(),
          inputMeta: {
            mimeType: req.mimeType,
            sentWidth: alignTo32(req.width),
            sentHeight: alignTo32(req.height),
            byteLength: req.imageBytes.byteLength,
          },
          inferenceParams: {
            promptHash,
            temperature,
            think,
            numPredict,
            ...(req.seed !== undefined ? { seed: req.seed } : {}),
          },
          tokenUsage: { promptTokens: null, evalTokens: null },
          loadDurationMs: null,
          inferenceDurationMs: Date.now() - startedAt,
          captionPayload: classified.captionPayload,
          outputKind: classified.outputKind,
          sidecar: classified.sidecar,
          rawText: result.caption,
          validationErrors: classified.validationErrors,
        };
      } catch (err) {
        if (isAbortError(err)) throw err;
        const message = err instanceof Error ? err.message : String(err);
        const status =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? (err as { readonly statusCode?: unknown }).statusCode
            : undefined;
        let code: VisionExtractionErrorCode = 'model_unreachable';
        if (status === 504 || /timed out/i.test(message)) {
          code = 'timeout';
        } else if (/JSONDecodeError|invalid json|malformed/i.test(message)) {
          code = 'malformed_json';
        } else if (
          /KeyError:|instruction_caption|succeeded without text output|failed\s+[—-]/i.test(message)
        ) {
          code = 'schema_invalid';
        }
        throw new VisionExtractionError(
          code,
          `ComfyUI Ideogram46MagicPrompt failed: ${message}`,
          'comfyui-magic-prompt',
          req.modelId,
        );
      }
    }

    const base64 = Buffer.from(req.imageBytes).toString('base64');
    const streamResult = await this.#streamOllamaChat({
      modelId: req.modelId,
      prompt,
      imagesBase64: [base64],
      formatSchema: EXTRACTION_FORMAT_SCHEMA,
      temperature,
      think,
      numPredict,
      ...(req.seed !== undefined ? { seed: req.seed } : {}),
      timeoutMs: VISION_QUEUE_LIMITS.ollamaChatTimeoutMs,
      signal,
      onProgress,
      phaseStart: startedAt,
    });

    const classified = classifyCaptionOutput(streamResult.rawText);
    return {
      observationId: randomUUID(),
      contentHash: req.contentHash,
      extractorId: 'ollama-chat-v1',
      provider: 'ollama-chat',
      modelId: req.modelId,
      promptVersion: req.promptVersion,
      createdAt: new Date().toISOString(),
      inputMeta: {
        mimeType: req.mimeType,
        sentWidth: req.width,
        sentHeight: req.height,
        byteLength: req.imageBytes.byteLength,
      },
      inferenceParams: {
        promptHash,
        temperature,
        think,
        numPredict,
        ...(req.seed !== undefined ? { seed: req.seed } : {}),
      },
      tokenUsage: {
        promptTokens: streamResult.promptTokens,
        evalTokens: streamResult.evalTokens,
      },
      loadDurationMs: streamResult.loadDurationMs,
      inferenceDurationMs: streamResult.inferenceDurationMs,
      captionPayload: classified.captionPayload,
      outputKind: classified.outputKind,
      sidecar: classified.sidecar,
      rawText: streamResult.rawText,
      validationErrors: classified.validationErrors,
    };
  }

  #parseCompareEntityLinks(
    rawText: string,
    labelToImageId: ReadonlyMap<string, string>,
  ): BatchEntityLink[] | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripMarkdownJsonFence(rawText));
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rawLinks = (parsed as { readonly entityLinks?: unknown }).entityLinks;
    if (!Array.isArray(rawLinks)) return null;

    const validKinds = new Set<HarvestEntityLinkKind>(['character', 'costume', 'location', 'text']);
    const out: BatchEntityLink[] = [];
    for (const item of rawLinks) {
      if (!item || typeof item !== 'object') return null;
      const rec = item as Record<string, unknown>;
      if (typeof rec.label !== 'string' || !rec.label.trim()) return null;
      if (typeof rec.kind !== 'string' || !validKinds.has(rec.kind as HarvestEntityLinkKind)) {
        return null;
      }
      if (!Array.isArray(rec.imageLabels)) return null;
      const imageIds: string[] = [];
      for (const lbl of rec.imageLabels) {
        if (typeof lbl !== 'string') continue;
        const mapped = labelToImageId.get(normalizeImageLabel(lbl));
        if (mapped && !imageIds.includes(mapped)) imageIds.push(mapped);
      }
      if (imageIds.length >= 2) {
        out.push({
          label: rec.label.trim(),
          kind: rec.kind as HarvestEntityLinkKind,
          imageIds,
          ...(typeof rec.evidence === 'string' && rec.evidence.trim()
            ? { evidence: rec.evidence.trim() }
            : {}),
        });
      }
    }
    return out;
  }

  async compareBatch(
    req: BatchComparisonRequest,
    signal?: AbortSignal,
    onProgress?: (event: VisionProgressEvent) => void,
  ): Promise<BatchComparisonResult> {
    if (req.images.length < VISION_QUEUE_LIMITS.minCompareFiles) {
      throw new VisionExtractionError(
        'invalid_image',
        'compareBatch requires at least 2 images.',
        'ollama-chat',
        req.modelId,
      );
    }

    const startedAt = Date.now();
    const deadline = startedAt + VISION_QUEUE_LIMITS.compareJobDeadlineMs;
    const prompt = (req.promptTemplate ?? DEFAULT_COMPARE_PROMPT).trim();
    const temperature = req.temperature ?? 0.1;
    const think = req.think ?? false;
    const numPredict = req.numPredict ?? 1536;

    let bisectCount = 0;
    let firstLoadMs: number | null = null;
    let totalInferenceMs = 0;
    const rawParts: string[] = [];
    const collectedLinks: BatchEntityLink[] = [];
    const uncomparedPairs: Array<readonly [string, string]> = [];

    const runSubset = async (
      subset: BatchComparisonRequest['images'],
      depth: number,
    ): Promise<void> => {
      if (signal?.aborted) {
        throw new DOMException('compareBatch cancelled.', 'AbortError');
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new VisionExtractionError(
          'timeout',
          `compareBatch exceeded ${VISION_QUEUE_LIMITS.compareJobDeadlineMs}ms job deadline.`,
          'ollama-chat',
          req.modelId,
        );
      }

      const labelToImageId = new Map<string, string>();
      const labelsList: string[] = [];
      for (const img of subset) {
        labelToImageId.set(normalizeImageLabel(img.label), img.imageId);
        labelsList.push(img.label.trim());
      }

      const subsetPrompt = `${prompt}\nImage labels in this batch: ${labelsList.join(', ')}.`;
      const callTimeoutMs = Math.min(VISION_QUEUE_LIMITS.ollamaChatTimeoutMs, remainingMs);
      const res = await this.#streamOllamaChat({
        modelId: req.modelId,
        prompt: subsetPrompt,
        imagesBase64: subset.map((img) => Buffer.from(img.imageBytes).toString('base64')),
        formatSchema: COMPARE_FORMAT_SCHEMA,
        temperature,
        think,
        numPredict,
        ...(req.seed !== undefined ? { seed: req.seed } : {}),
        timeoutMs: callTimeoutMs,
        signal,
        onProgress,
        phaseStart: startedAt,
        bisectCount,
      });

      if (firstLoadMs === null && res.loadDurationMs !== null) {
        firstLoadMs = res.loadDurationMs;
      }
      totalInferenceMs += res.inferenceDurationMs;
      rawParts.push(res.rawText);

      const links = this.#parseCompareEntityLinks(res.rawText, labelToImageId);
      if (links !== null) {
        collectedLinks.push(...links);
        return;
      }

      // Bisect floor N = 2 and maxBisectDepth = 2; no partial-JSON salvage
      if (subset.length <= 2 || depth >= VISION_QUEUE_LIMITS.compareMaxBisectDepth) {
        throw new VisionExtractionError(
          'malformed_json',
          `compareBatch (${req.modelId}) returned invalid JSON at subset size ${subset.length} (depth ${depth}).`,
          'ollama-chat',
          req.modelId,
        );
      }

      bisectCount += 1;
      onProgress?.({
        phase: 'bisect_retry',
        tokensGenerated: 0,
        bisectCount,
        elapsedMs: Date.now() - startedAt,
      });

      const mid = Math.ceil(subset.length / 2);
      const left = subset.slice(0, mid);
      const right = subset.slice(mid);

      // Record dropped cross-half pairs explicitly
      for (const l of left) {
        for (const r of right) {
          uncomparedPairs.push(
            l.imageId < r.imageId ? [l.imageId, r.imageId] : [r.imageId, l.imageId],
          );
        }
      }

      if (left.length >= 2) await runSubset(left, depth + 1);
      if (right.length >= 2) await runSubset(right, depth + 1);
      else if (left.length === 1 && right.length === 1) {
        uncomparedPairs.push(...computeAllPairs([left[0]!.imageId, right[0]!.imageId]));
      }
    };

    await runSubset(req.images, 0);

    return {
      modelId: req.modelId,
      bisectCount,
      loadDurationMs: firstLoadMs,
      inferenceDurationMs: totalInferenceMs,
      entityLinks: collectedLinks,
      uncomparedPairs,
      rawText: rawParts.join('\n---\n'),
    };
  }

  async confirmCandidates(
    req: CandidateConfirmationRequest,
    signal?: AbortSignal,
    onProgress?: (event: VisionProgressEvent) => void,
  ): Promise<CandidateConfirmationResult> {
    const startedAt = Date.now();
    const outcomes = new Array<CandidateConfirmationOutcome>(req.items.length);
    const concurrency = VISION_QUEUE_LIMITS.ollamaConfirmConcurrency;
    let nextIdx = 0;
    let completed = 0;

    onProgress?.({ phase: 'loading_weights', tokensGenerated: 0, bisectCount: 0, elapsedMs: 0 });

    const runOne = async (idx: number): Promise<void> => {
      const item = req.items[idx]!;
      const {
        signal: itemSignal,
        didTimeout,
        cleanup,
      } = combineSignals(signal, VISION_QUEUE_LIMITS.ollamaConfirmTimeoutMs);
      try {
        const base64 = Buffer.from(item.imageBytes).toString('base64');
        const res = await this.#fetch(`${this.ollamaBaseUrl}/v1/systemone`, {
          method: 'POST',
          headers: this.#headers({
            'Content-Type': 'application/json',
            Accept: 'application/json',
          }),
          body: JSON.stringify({
            model: req.modelId || this.systemOneModel,
            state: {
              candidate_label: item.queryLabel,
              entity_kind: item.kind,
            },
            images: [base64],
            questions: {
              present: {
                type: 'noul',
                instructions: `Determine whether the ${item.kind} "${item.queryLabel}" is visible in this image.`,
                criteria: {
                  true: `The ${item.kind} "${item.queryLabel}" clearly appears in the image.`,
                  false: `The ${item.kind} "${item.queryLabel}" is absent or unrelated.`,
                },
              },
            },
          }),
          signal: itemSignal,
        });

        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).trim().slice(0, 240);
          outcomes[idx] = {
            pairId: item.pairId,
            imageId: item.imageId,
            queryLabel: item.queryLabel,
            kind: item.kind,
            confirmed: null,
            confidence: null,
            error: detail
              ? `HTTP ${res.status} from /v1/systemone: ${detail}`
              : `HTTP ${res.status} from /v1/systemone`,
          };
          return;
        }

        const data = (await res.json()) as {
          readonly present?: boolean;
          readonly confidence?: number;
          readonly answers?: {
            readonly present?:
              | boolean
              | {
                  readonly value?: boolean;
                  readonly boolean?: boolean;
                  readonly noul?: number;
                  readonly confidence?: number;
                };
          };
        };

        let confirmed: boolean | null = null;
        let confidence: number | null =
          typeof data.confidence === 'number' ? data.confidence : null;

        const ans = data.answers?.present;
        if (typeof ans === 'boolean') {
          confirmed = ans;
        } else if (ans && typeof ans === 'object') {
          if (typeof ans.boolean === 'boolean') confirmed = ans.boolean;
          else if (typeof ans.value === 'boolean') confirmed = ans.value;
          else if (typeof ans.noul === 'number') {
            confirmed = ans.noul >= 0.5;
            if (confidence === null) confidence = ans.noul;
          }
          if (typeof ans.confidence === 'number') confidence = ans.confidence;
        } else if (typeof data.present === 'boolean') {
          confirmed = data.present;
        }

        outcomes[idx] = {
          pairId: item.pairId,
          imageId: item.imageId,
          queryLabel: item.queryLabel,
          kind: item.kind,
          confirmed,
          confidence,
          ...(confirmed === null ? { error: 'Missing boolean present answer in response.' } : {}),
        };
      } catch (err) {
        if (signal?.aborted) {
          throw new DOMException('confirmCandidates cancelled.', 'AbortError');
        }
        outcomes[idx] = {
          pairId: item.pairId,
          imageId: item.imageId,
          queryLabel: item.queryLabel,
          kind: item.kind,
          confirmed: null,
          confidence: null,
          error: didTimeout()
            ? `Timed out after ${VISION_QUEUE_LIMITS.ollamaConfirmTimeoutMs}ms.`
            : err instanceof Error
              ? err.message
              : String(err),
        };
      } finally {
        cleanup();
        completed += 1;
        onProgress?.({
          phase: 'generating_tokens',
          tokensGenerated: completed,
          bisectCount: 0,
          elapsedMs: Date.now() - startedAt,
        });
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, req.items.length) }, async () => {
      while (nextIdx < req.items.length) {
        if (signal?.aborted) break;
        const idx = nextIdx;
        nextIdx += 1;
        await runOne(idx);
      }
    });
    await Promise.all(workers);

    return {
      modelId: req.modelId || this.systemOneModel,
      loadDurationMs: null,
      inferenceDurationMs: Date.now() - startedAt,
      outcomes,
    };
  }

  /**
   * Text-only semantic equivalence check for non-exact `(predicted, groundTruth)` sidecar tag
   * pairs via Ollama `/v1/systemone` (`d1-omni:2b`). Uses bounded concurrency and returns partial
   * outcomes cleanly if any individual request errors or times out.
   */
  async compareSidecarTags(
    req: SidecarTagComparisonRequest,
    signal?: AbortSignal,
  ): Promise<SidecarTagComparisonResult> {
    const startedAt = Date.now();
    const modelId = req.modelId?.trim() || this.systemOneModel;
    if (req.pairs.length === 0) {
      return { modelId, inferenceDurationMs: 0, outcomes: [] };
    }

    const outcomes = new Array<SidecarSemanticPairOutcome>(req.pairs.length);
    const concurrency = VISION_QUEUE_LIMITS.ollamaConfirmConcurrency;
    let nextIdx = 0;

    const runOne = async (idx: number): Promise<void> => {
      const pair = req.pairs[idx];
      if (!pair) return;
      const {
        signal: itemSignal,
        didTimeout,
        cleanup,
      } = combineSignals(signal, VISION_QUEUE_LIMITS.ollamaConfirmTimeoutMs);
      try {
        const res = await this.#fetch(`${this.ollamaBaseUrl}/v1/systemone`, {
          method: 'POST',
          headers: this.#headers({
            'Content-Type': 'application/json',
            Accept: 'application/json',
          }),
          body: JSON.stringify({
            model: modelId,
            state: buildSidecarState(pair),
            questions: {
              equivalent: {
                type: 'noul',
                ...buildSidecarQuestion(pair),
              },
            },
          }),
          signal: itemSignal,
        });

        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).trim().slice(0, 240);
          outcomes[idx] = {
            pairId: pair.pairId,
            field: pair.field,
            predicted: pair.predicted,
            groundTruth: pair.groundTruth,
            equivalent: null,
            confidence: null,
            error: detail
              ? `HTTP ${res.status} from /v1/systemone: ${detail}`
              : `HTTP ${res.status} from /v1/systemone`,
          };
          return;
        }

        const data = (await res.json()) as {
          readonly equivalent?: boolean;
          readonly confidence?: number;
          readonly answers?: {
            readonly equivalent?:
              | boolean
              | {
                  readonly value?: boolean;
                  readonly boolean?: boolean;
                  readonly noul?: number;
                  readonly confidence?: number;
                };
          };
        };

        let equivalent: boolean | null = null;
        let confidence: number | null =
          typeof data.confidence === 'number' ? data.confidence : null;
        const ans = data.answers?.equivalent;
        if (typeof ans === 'boolean') {
          equivalent = ans;
        } else if (ans && typeof ans === 'object') {
          if (typeof ans.boolean === 'boolean') equivalent = ans.boolean;
          else if (typeof ans.value === 'boolean') equivalent = ans.value;
          else if (typeof ans.noul === 'number') {
            equivalent = ans.noul >= 0.5;
            if (confidence === null) confidence = ans.noul;
          }
          if (typeof ans.confidence === 'number') confidence = ans.confidence;
        } else if (typeof data.equivalent === 'boolean') {
          equivalent = data.equivalent;
        }

        outcomes[idx] = {
          pairId: pair.pairId,
          field: pair.field,
          predicted: pair.predicted,
          groundTruth: pair.groundTruth,
          equivalent,
          confidence,
          ...(equivalent === null
            ? { error: 'Missing boolean equivalent answer in response.' }
            : {}),
        };
      } catch (err) {
        if (signal?.aborted) {
          throw new DOMException('compareSidecarTags cancelled.', 'AbortError');
        }
        outcomes[idx] = {
          pairId: pair.pairId,
          field: pair.field,
          predicted: pair.predicted,
          groundTruth: pair.groundTruth,
          equivalent: null,
          confidence: null,
          error: didTimeout()
            ? `Timed out after ${VISION_QUEUE_LIMITS.ollamaConfirmTimeoutMs}ms.`
            : err instanceof Error
              ? err.message
              : String(err),
        };
      } finally {
        cleanup();
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, req.pairs.length) }, async () => {
      while (nextIdx < req.pairs.length) {
        if (signal?.aborted) break;
        const idx = nextIdx;
        nextIdx += 1;
        await runOne(idx);
      }
    });
    await Promise.all(workers);

    return {
      modelId,
      inferenceDurationMs: Date.now() - startedAt,
      outcomes,
    };
  }
}
