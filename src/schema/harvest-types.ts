/**
 * Shared SSR-safe TypeScript contracts for Phase 1 `/harvest` vision extraction,
 * process-global local queue inspection, `/evals` `harvest-extraction` benchmarks,
 * raster magic-byte validation, and pure Ideogram draft projection.
 *
 * Zero browser-only or Node filesystem globals.
 */
import { hydrateDraftFromRawCaptionJson } from '../form/ideogram-form-codec.js';
import type { StudioSurface } from '../state/workspace-storage.js';
import type { IdeogramBBox, IdeogramCaptionPayload, IdeogramFormDraft } from './ideogram-types.js';

export type HarvestTierName = 'original' | 'mid_1024' | 'thumb_256' | 'crop';

export type VisionProviderId = 'ollama-chat' | 'ollama-systemone' | 'comfyui-magic-prompt';

export type VisionJobPhase =
  | 'queued'
  | 'loading_weights'
  | 'generating_tokens'
  | 'bisect_retry'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type VisionExtractionErrorCode =
  | 'model_unreachable'
  | 'model_not_installed'
  | 'vision_unsupported'
  | 'payload_too_large'
  | 'queue_full'
  | 'storage_full'
  | 'queue_unavailable'
  | 'invalid_image'
  | 'timeout'
  | 'malformed_json'
  | 'schema_invalid';

export interface VisionErrorPayload {
  readonly code: VisionExtractionErrorCode;
  readonly message: string;
  readonly provider: VisionProviderId;
  readonly modelId: string;
}

export type ReferenceDerivationMode = 'raw-bbox' | 'cutout' | 'rerender-edit';

export type ReferenceFidelityArmId =
  | 'no-ref'
  | 'raw-bbox-qwen'
  | 'raw-bbox-edit'
  | 'cutout-qwen'
  | 'cutout-edit'
  | 'rerender-isolate-qwen'
  | 'rerender-isolate-edit';

export type ReferenceFidelityPromptMode = 'control' | 'qwen-json' | 'edit-instruction';

export interface HarvestCropRecipe {
  readonly sourceContentHash: string;
  readonly bbox: IdeogramBBox;
  readonly paddingPct: number;
  readonly derivationMode: ReferenceDerivationMode | 'rerender';
  readonly recipeVersion: 1 | 2;
  readonly derivationSpecHash?: string;
}

export interface Stage0PixelReport {
  readonly contentHash: string;
  readonly mimeType: string;
  readonly normalizedWidth: number;
  readonly normalizedHeight: number;
  readonly aspectRatioPreset: string;
  readonly globalPalette: readonly string[];
  readonly temperatureBand: 'warm' | 'neutral' | 'cool';
  readonly chromaSpread: number;
  readonly hueHistogram12: readonly number[];
  readonly meanLuminance: number;
  readonly p5: number;
  readonly p50: number;
  readonly p95: number;
  readonly deepShadowLt40Pct: number;
  readonly highlightGt200Pct: number;
  readonly dHashHex64: string;
  readonly aHashHex64: string;
  readonly edgeGrid3x3: readonly number[];
  readonly negativeSpaceRatio: number;
  readonly laplacianSharpness: number;
  readonly computeDurationMs: number;
}

export type SidecarElementKind = 'character' | 'costume' | 'prop' | 'location' | 'text' | 'other';

/**
 * Per-element reuse metadata that lives outside the Ideogram caption.
 *
 * `identity` answers "what is it" in words that stay true in any other image (used to link
 * entities across images). `pose`/`expression`/`gaze`/`action`/`relation` answer "how does it
 * appear in this one image" (used for regeneration fidelity and deliberately not for linking).
 */
export interface SidecarElementAnnotation {
  readonly elementIndex: number;
  readonly style?: string;
  readonly background?: string;
  readonly kind?: SidecarElementKind;
  readonly identity?: string;
  readonly pose?: string;
  readonly expression?: string;
  readonly gaze?: string;
  readonly action?: string;
  readonly relation?: string;
}

export interface SidecarExtractionMetadata {
  readonly elements: readonly SidecarElementAnnotation[];
  readonly characters: readonly string[];
  readonly costumes: readonly string[];
  readonly locations: readonly string[];
  readonly timeOfDay: string | null;
  readonly season: string | null;
  readonly composition: string | null;
}

export interface VisionModelCapability {
  readonly provider: VisionProviderId;
  readonly modelId: string;
  readonly installed: boolean;
  readonly supportsVision: boolean;
  readonly supportsStructuredJson: boolean;
  readonly notes?: string;
}

export interface VisionStatusResponse {
  readonly asyncQueueSupported: boolean;
  readonly sampledAt: string;
  readonly capabilities: readonly VisionModelCapability[];
}

export interface HarvestObservation {
  readonly observationId: string;
  readonly contentHash: string;
  readonly extractorId: string;
  readonly provider: VisionProviderId;
  readonly modelId: string;
  readonly promptVersion: string;
  readonly createdAt: string;
  readonly inputMeta: {
    readonly mimeType: string;
    readonly sentWidth: number;
    readonly sentHeight: number;
    readonly byteLength: number;
  };
  readonly inferenceParams: {
    readonly promptHash: string;
    readonly temperature: number;
    readonly think: boolean;
    readonly numPredict: number;
    readonly seed?: number;
  };
  readonly tokenUsage: {
    readonly promptTokens: number | null;
    readonly evalTokens: number | null;
  };
  readonly loadDurationMs: number | null;
  readonly inferenceDurationMs: number;
  readonly captionPayload: IdeogramCaptionPayload | null;
  readonly outputKind: 't2i-caption' | 'instruction-caption' | 'unstructured';
  readonly sidecar: SidecarExtractionMetadata;
  readonly rawText: string;
  readonly validationErrors: readonly string[];
}

export interface VisionProgressEvent {
  readonly phase: VisionJobPhase;
  readonly tokensGenerated: number;
  readonly bisectCount: number;
  readonly elapsedMs: number;
}

export interface SingleImageExtractionRequest {
  readonly provider: 'ollama-chat' | 'comfyui-magic-prompt';
  readonly modelId: string;
  readonly contentHash: string;
  readonly imageBytes: Uint8Array;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly promptTemplate?: string;
  readonly promptVersion: string;
  readonly temperature?: number;
  readonly think?: boolean;
  readonly numPredict?: number;
  /** Forwarded to Ollama `options.seed` so repeated trials are reproducible. */
  readonly seed?: number;
  /**
   * Stage 0 measured dominant colors (`#RRGGBB`). Shown to the model as a color-naming aid; the
   * caller injects the measured values into the final caption, so the model is told not to emit a
   * palette of its own.
   */
  readonly measuredPalette?: readonly string[];
  readonly allowFallback?: false;
}

export interface BatchComparisonImage {
  readonly imageId: string;
  readonly label: string;
  readonly imageBytes: Uint8Array;
  readonly mimeType: string;
}

export interface BatchComparisonRequest {
  readonly provider: 'ollama-chat';
  readonly modelId: string;
  readonly images: readonly BatchComparisonImage[];
  readonly promptTemplate?: string;
  readonly promptVersion: string;
  readonly temperature?: number;
  readonly think?: boolean;
  readonly numPredict?: number;
  readonly seed?: number;
  readonly allowFallback?: false;
}

export type HarvestEntityLinkKind = 'character' | 'costume' | 'location' | 'text';

export interface BatchEntityLink {
  readonly label: string;
  readonly kind: HarvestEntityLinkKind;
  readonly imageIds: readonly string[];
  /** Short visual justification returned by the model; diagnostic only. */
  readonly evidence?: string;
}

export interface BatchComparisonResult {
  readonly modelId: string;
  readonly bisectCount: number;
  readonly loadDurationMs: number | null;
  readonly inferenceDurationMs: number;
  readonly entityLinks: readonly BatchEntityLink[];
  readonly uncomparedPairs: readonly (readonly [string, string])[];
  readonly rawText: string;
}

export interface CandidateConfirmationItem {
  readonly pairId: string;
  readonly imageId: string;
  readonly queryLabel: string;
  readonly kind: HarvestEntityLinkKind;
  readonly imageBytes: Uint8Array;
  readonly mimeType: string;
}

export interface CandidateConfirmationRequest {
  readonly provider: 'ollama-systemone';
  readonly modelId: string;
  readonly items: readonly CandidateConfirmationItem[];
  readonly allowFallback?: false;
}

export interface CandidateConfirmationOutcome {
  readonly pairId: string;
  readonly imageId: string;
  readonly queryLabel: string;
  readonly kind: string;
  readonly confirmed: boolean | null;
  readonly confidence: number | null;
  readonly error?: string;
}

export interface CandidateConfirmationResult {
  readonly modelId: string;
  readonly loadDurationMs: number | null;
  readonly inferenceDurationMs: number;
  readonly outcomes: readonly CandidateConfirmationOutcome[];
}

export type SidecarSemanticField =
  | 'characters'
  | 'costumes'
  | 'locations'
  | 'timeOfDay'
  | 'season'
  | 'composition'
  /** Equivalence of a predicted element identity phrase and a ground-truth visual descriptor. */
  | 'identity'
  /** Containment: does the predicted caption text state or clearly imply the GT attribute? */
  | 'attribute';

export interface SidecarSemanticPairRequest {
  readonly pairId: string;
  readonly field: SidecarSemanticField;
  readonly predicted: string;
  readonly groundTruth: string;
}

export interface SidecarSemanticPairOutcome {
  readonly pairId: string;
  readonly field: SidecarSemanticField;
  readonly predicted: string;
  readonly groundTruth: string;
  readonly equivalent: boolean | null;
  readonly confidence: number | null;
  readonly error?: string;
}

export interface SidecarTagComparisonRequest {
  readonly modelId?: string;
  readonly pairs: readonly SidecarSemanticPairRequest[];
}

export interface SidecarTagComparisonResult {
  readonly modelId: string;
  readonly inferenceDurationMs: number;
  readonly outcomes: readonly SidecarSemanticPairOutcome[];
}

export type VisionBatchSplitReason =
  | 'initial'
  | 'batch_limit'
  | 'added_during_run'
  | 'model_switch'
  | 'retry_bisect';

export type VisionQueuePausedReason = 'user' | 'yielding_to_generation' | 'comfy_busy';

export interface VisionQueuedJobSummary {
  readonly jobId: string;
  readonly runId?: string;
  readonly operation: 'extract' | 'compare' | 'confirm';
  readonly provider: VisionProviderId;
  readonly modelId: string;
  readonly imageCount: number;
  readonly phase: VisionJobPhase;
  readonly tokensGenerated: number;
  readonly bisectCount: number;
  readonly elapsedMs: number;
  readonly queueWaitMs?: number;
  readonly startedAt?: string;
  readonly batchReason?: VisionBatchSplitReason;
  readonly position: number | null;
  readonly enqueuedAt: string;
  readonly completedAt?: string;
  readonly errorCode?: VisionExtractionErrorCode;
}

export interface VisionDaemonOllamaModel {
  readonly model: string;
  readonly sizeVramBytes: number;
  readonly expiresAt: string;
}

export interface VisionQueueSnapshot {
  readonly asyncQueueSupported: boolean;
  readonly paused?: boolean;
  readonly pausedReason?: VisionQueuePausedReason | null;
  readonly daemonVram: {
    readonly ollamaModels: readonly VisionDaemonOllamaModel[];
    readonly comfyRunningCount: number;
    readonly comfyPendingCount: number;
    readonly sampledAt: string;
  };
  readonly running: VisionQueuedJobSummary | null;
  readonly pending: readonly VisionQueuedJobSummary[];
  readonly completedBuffer: readonly VisionQueuedJobSummary[];
  readonly queuedBytes: number;
}

export type VisionJobResultPayload =
  | HarvestObservation
  | BatchComparisonResult
  | CandidateConfirmationResult;

export interface VisionJobResponseEnvelope {
  readonly summary: VisionQueuedJobSummary;
  readonly result?: VisionJobResultPayload;
  readonly error?: VisionErrorPayload;
}

export interface HarvestGroundTruthBox {
  readonly type: 'obj' | 'text';
  readonly bbox: IdeogramBBox;
  /** Name-free visual description (identity plus presentation) a vision model could produce. */
  readonly desc: string;
  readonly text?: string;
  readonly colorPalette?: readonly string[];
  /** Entity in the fixture's `entities[]` this box depicts. */
  readonly entityId?: string;
  /** Name-free identity phrase of the depicted entity (derived from `entityId`). */
  readonly visualDescriptor?: string;
  /** Character/actor name or other label a model cannot know. Metadata only. */
  readonly identityName?: string;
  /**
   * `false` marks a box that is nice to find but not required: matching it earns credit, missing
   * it costs nothing, and it is never reported as an "extra" prediction. Defaults to `true`.
   */
  readonly required?: boolean;
  /**
   * Presentation attributes (clothing detail, pose, expression, held props, relations) that a
   * regeneration-grade caption must state for this element. Judged by System 1.
   */
  readonly mustMention?: readonly string[];
}

export interface HarvestEntityClusterTag {
  readonly clusterId: string;
  readonly kind: HarvestEntityLinkKind;
  /** Human-readable cluster name; may include actor/character names a vision model cannot know. */
  readonly label: string;
  /**
   * Purely visual, name-free description used to query `d1-omni:2b` presence probes.
   * Falls back to `label` when absent.
   */
  readonly visualDescriptor?: string;
}

export interface HarvestEvalFixtureEntry {
  readonly fixtureId: string;
  readonly filename: string;
  readonly contentHash: string;
  readonly isPlaceholderHash: boolean;
  readonly normalizedWidth: number;
  readonly normalizedHeight: number;
  readonly licenseNote: string;
  /**
   * `false` marks `groundTruthBoxes` as a salient subset (for example people only): predictions
   * that match no GT box are reported as "extra" and are not penalized. Defaults to `true`.
   */
  readonly exhaustive?: boolean;
  /** Scene-level attributes (lighting, camera, mood, setting detail) the caption must state. */
  readonly sceneMustMention?: readonly string[];
  /**
   * `draft` means the `mustMention` lists were pre-filled from existing descriptions and have not
   * been reviewed against the image by a human; the Inspector flags fidelity scores accordingly.
   */
  readonly mustMentionStatus?: 'draft' | 'reviewed';
  /** Present when the manifest declares entities once; see `normalizeHarvestFixture`. */
  readonly entities?: readonly HarvestManifestEntity[];
  readonly expectedPalette: readonly string[];
  readonly groundTruthBoxes: readonly HarvestGroundTruthBox[];
  readonly groundTruthSidecar: Omit<SidecarExtractionMetadata, 'elements'>;
  readonly entityClusters: readonly HarvestEntityClusterTag[];
}

/** Single source of truth for an entity (character, costume, location) in a fixture manifest. */
export interface HarvestManifestEntity {
  /** Stable across fixtures: the same `entityId` in two fixtures is the same entity. */
  readonly entityId: string;
  readonly kind: HarvestEntityLinkKind;
  /** Name-free visual phrase; becomes the sidecar tag and the d1-omni presence query. */
  readonly visualDescriptor: string;
  /** Character/actor/place name a vision model cannot know. Metadata only. */
  readonly identityName?: string;
  /**
   * `false` keeps the entity in the fixture's sidecar ground truth but out of batch co-occurrence
   * clusters and d1-omni presence probes, for items that may recur in other frames unannotated.
   * Defaults to `true`.
   */
  readonly linkAcrossImages?: boolean;
}

export interface HarvestManifestGroundTruthBox
  extends Omit<HarvestGroundTruthBox, 'visualDescriptor' | 'identityName'> {
  readonly entityId?: string;
}

/**
 * On-disk manifest fixture. When `entities` is present, `groundTruthSidecar` character/costume/
 * location tags and `entityClusters` are derived from it by `normalizeHarvestFixture`.
 */
export interface HarvestManifestFixtureEntry
  extends Omit<
    HarvestEvalFixtureEntry,
    'groundTruthBoxes' | 'groundTruthSidecar' | 'entityClusters'
  > {
  readonly groundTruthBoxes: readonly HarvestManifestGroundTruthBox[];
  readonly groundTruthSidecar: Partial<Omit<SidecarExtractionMetadata, 'elements'>> &
    Pick<SidecarExtractionMetadata, 'timeOfDay' | 'season' | 'composition'>;
  readonly entityClusters?: readonly HarvestEntityClusterTag[];
}

export interface HarvestEvalFixtureManifest {
  readonly manifestVersion: 1;
  readonly fixtures: readonly HarvestEvalFixtureEntry[];
}

/** Manifest file as stored on disk (may use `entities[]`); see `normalizeHarvestFixture`. */
export interface HarvestManifestFile {
  readonly manifestVersion: 1;
  readonly fixtures: readonly (HarvestManifestFixtureEntry | HarvestEvalFixtureEntry)[];
}

export interface HarvestFixturesApiResponse {
  readonly manifestVersion: 1;
  readonly fixturesDir: string;
  readonly fixtures: readonly (HarvestEvalFixtureEntry & {
    readonly availableOnDisk: boolean;
  })[];
}

export interface VisionJobConfigPayload {
  readonly operation: 'extract' | 'compare' | 'confirm';
  readonly provider: VisionProviderId;
  readonly modelId: string;
  readonly runId?: string;
  readonly contentHash?: string;
  readonly width?: number;
  readonly height?: number;
  readonly promptTemplate?: string;
  readonly promptVersion?: string;
  readonly temperature?: number;
  readonly think?: boolean;
  readonly numPredict?: number;
  readonly seed?: number;
  /** Stage 0 measured palette forwarded to the extraction prompt as a color-naming aid. */
  readonly measuredPalette?: readonly string[];
  readonly imageIds?: readonly string[];
  readonly imageLabels?: readonly string[];
  /**
   * When every item carries `imageIndex`, `images` holds one file per unique image and items may
   * reference the same file repeatedly (cluster × image probes). Otherwise items map 1:1 to files.
   */
  readonly confirmItems?: readonly (Omit<CandidateConfirmationItem, 'imageBytes' | 'mimeType'> & {
    readonly imageIndex?: number;
  })[];
  readonly batchReason?: VisionBatchSplitReason;
  readonly allowFallback?: false;
}

export interface VisionExtractorAdapter {
  probeCapabilities(timeoutMs?: number): Promise<readonly VisionModelCapability[]>;
  extractSingle(
    req: SingleImageExtractionRequest,
    signal?: AbortSignal,
    onProgress?: (event: VisionProgressEvent) => void,
  ): Promise<HarvestObservation>;
  compareBatch(
    req: BatchComparisonRequest,
    signal?: AbortSignal,
    onProgress?: (event: VisionProgressEvent) => void,
  ): Promise<BatchComparisonResult>;
  confirmCandidates(
    req: CandidateConfirmationRequest,
    signal?: AbortSignal,
    onProgress?: (event: VisionProgressEvent) => void,
  ): Promise<CandidateConfirmationResult>;
}

/**
 * Creates an empty Phase 1 `SidecarExtractionMetadata` value.
 */
export function emptySidecarMetadata(): SidecarExtractionMetadata {
  return {
    elements: [],
    characters: [],
    costumes: [],
    locations: [],
    timeOfDay: null,
    season: null,
    composition: null,
  };
}

/**
 * Detects canonical raster MIME type from leading magic bytes.
 * Accepts PNG, JPEG, WebP, GIF, BMP, and ISO-BMFF AVIF (`ftypavif` / `ftypavis`).
 * Rejects SVG and arbitrary non-image payloads.
 */
export function detectRasterImageMimeType(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null;

  // Reject raw SVG / XML text payloads explicitly
  const head = bytes.subarray(0, Math.min(64, bytes.byteLength));
  let asciiStart = '';
  for (let i = 0; i < head.length; i += 1) {
    const ch = head[i] ?? 0;
    if (ch > 0 && ch < 128) asciiStart += String.fromCharCode(ch);
  }
  const trimmed = asciiStart.trimStart().toLowerCase();
  if (trimmed.startsWith('<svg') || trimmed.startsWith('<?xml')) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF: GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  // AVIF: ISO-BMFF ftyp box at bytes 4..7, brand avif/avis at bytes 8..11
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69 &&
    (bytes[11] === 0x66 || bytes[11] === 0x73)
  ) {
    return 'image/avif';
  }

  return null;
}

/**
 * Browser- and Node-safe raster image magic-byte check shared with ComfyUI client uploads.
 */
export function hasValidRasterImageMagicBytes(bytes: Uint8Array): boolean {
  return detectRasterImageMimeType(bytes) !== null;
}

/**
 * Projects an immutable `HarvestObservation` into an `IdeogramFormDraft`, keeping sidecar
 * metadata strictly outside serialized Ideogram JSON and preserving `typography` and
 * `sourcePaletteItemId` on matching elements.
 */
export function projectExtractionToIdeogramDraft(
  observation: HarvestObservation,
  baseDraft: IdeogramFormDraft,
): IdeogramFormDraft {
  if (observation.captionPayload === null) {
    return baseDraft;
  }

  const rawJson = JSON.stringify(observation.captionPayload);
  if (observation.outputKind === 'instruction-caption') {
    const hydrated = hydrateDraftFromRawCaptionJson(
      rawJson,
      baseDraft.generation,
      baseDraft.attachments,
    );
    if (!hydrated) return baseDraft;
    return {
      ...hydrated,
      operation: 'edit',
      generation: baseDraft.generation,
      attachments: baseDraft.attachments,
    };
  }

  if (observation.outputKind === 't2i-caption') {
    const hydrated = hydrateDraftFromRawCaptionJson(
      rawJson,
      baseDraft.generation,
      baseDraft.attachments,
      baseDraft.caption.elements,
    );
    return hydrated ?? baseDraft;
  }

  return baseDraft;
}

export const VISION_ERROR_HTTP_STATUS: Readonly<Record<VisionExtractionErrorCode, number>> =
  Object.freeze({
    invalid_image: 400,
    vision_unsupported: 400,
    model_not_installed: 404,
    payload_too_large: 413,
    malformed_json: 422,
    schema_invalid: 422,
    queue_full: 429,
    queue_unavailable: 501,
    model_unreachable: 502,
    timeout: 504,
    storage_full: 507,
  });

export const VISION_QUEUE_LIMITS = Object.freeze({
  maxPendingJobs: 64,
  maxQueuedBytes: 128 * 1024 * 1024,
  maxCompletedBufferJobs: 128,
  completedBufferTtlMs: 30 * 60 * 1000,
  maxBodyBytes: 16 * 1024 * 1024,
  maxMultipartParts: 12,
  maxMultipartFiles: 10,
  maxConfigBytes: 64 * 1024,
  maxExtractFileBytes: 6 * 1024 * 1024,
  maxCompareFiles: 6,
  minCompareFiles: 2,
  maxCompareEachBytes: 1.5 * 1024 * 1024,
  maxCompareTotalBytes: 10 * 1024 * 1024,
  maxConfirmFiles: 10,
  maxConfirmItems: 96,
  maxConfirmEachBytes: 1 * 1024 * 1024,
  maxConfirmTotalBytes: 4 * 1024 * 1024,
  capabilityCacheTtlMs: 5 * 60 * 1000,
  vramCacheTtlMs: 750,
  upstreamProbeTimeoutMs: 800,
  comfyCancelDrainMs: 10 * 1000,
  compareMaxBisectDepth: 2,
  compareJobDeadlineMs: 180 * 1000,
  ollamaChatTimeoutMs: 120 * 1000,
  ollamaConfirmTimeoutMs: 12 * 1000,
  ollamaConfirmConcurrency: 2,
});

/** Hard cap per `POST /api/vision/compare-sidecar` request; callers chunk larger batches. */
export const MAX_SIDECAR_PAIRS_PER_REQUEST = 200;

/**
 * Minimum d1-omni:2b `noul` confidence for two sidecar tags to count as equivalent.
 * 0.5 is a coin flip (observed false positives at 0.50-0.60), so the baseline uses 0.7.
 */
export const SIDECAR_EQUIVALENCE_THRESHOLD = 0.7;

/**
 * Version stamped on every extract/compare job so runs made with different prompts are never
 * compared by accident. Bump whenever either default prompt or its response schema changes.
 */
export const HARVEST_PROMPT_VERSION = 'p2-v2';

/**
 * Extraction prompt. Goals, in order:
 * 1. A caption another artist (or Ideogram) can regenerate the image from without pixel references:
 *    camera, lighting, layered background, and per-element appearance plus presentation.
 * 2. Reuse metadata in `sidecar`, split into what an element IS (`identity`, stable across images and
 *    used for linking) and how it is PRESENTED here (pose, expression, gaze, action, relation).
 * 3. Colors come from pixels (Stage 0), not from the model, so the model is told to omit palettes.
 * 4. Bounding boxes use explicit named keys (`{ x_min, y_min, x_max, y_max }`, X left-to-right,
 *    Y top-to-bottom, 0..1000) in the wire schema so VLMs never swap X/Y axes; the server converts
 *    them deterministically to Ideogram's canonical `[y_min, x_min, y_max, x_max]` tuple.
 */
export const DEFAULT_EXTRACTION_PROMPT = [
  'You are documenting ONE image so that an artist could recreate it faithfully from your JSON alone, without seeing the image. Return strictly JSON matching the provided schema.',
  '',
  '`caption` is an Ideogram 4.6 Dev text-to-image caption with sequential keys:',
  '1) high_level_description: 2-3 sentences covering who or what is in frame and how many, the setting, the mood, the camera (shot size, angle, lens feel, depth of field) and the lighting (direction, quality, color temperature).',
  '2) style_description: exactly one of `photo` (camera, film and grade look) or `art_style`. Do not emit color_palette anywhere: colors are measured from pixels separately, so name colors in words inside descriptions.',
  '3) compositional_deconstruction: `background` (describe the foreground, midground and background layers and any visible light sources) and `elements[]`.',
  'Each element has type "obj" or "text", a tight `bbox` object `{"x_min", "y_min", "x_max", "y_max"}` of integers in 0..1000 (`x_min`/`x_max` = horizontal left-to-right, `y_min`/`y_max` = vertical top-to-bottom; require `x_min < x_max` and `y_min < y_max`), and `desc`.',
  'For an "obj", `desc` is one sentence stating WHAT it is (age, build, hair, clothing with colors and materials) and HOW it appears here (pose, expression, gaze, action, and one relation to another element such as "standing left of the woman").',
  'For "text", copy the visible words verbatim into `text` (preserving capitalization and punctuation) and omit `text` for "obj". Box every clearly readable sign, label, or distinct directory slat as its own separate `"text"` element rather than merging multiple slats into one box.',
  'Box every person and every prop a person is holding or sitting at. Do not box full-frame surfaces (sky, wall, floor, water, a room > 55% of the image).',
  'Never put typography, style or background inside caption.elements[].',
  '',
  '`sidecar` holds reuse metadata outside the caption.',
  '- `elements[]`: one entry per caption element with `elementIndex`, `kind` (character | costume | prop | location | text | other), `identity`, `pose`, `expression`, `gaze`, `action`, `relation`.',
  '  `identity` says what the thing IS in words that would still describe it in a different image (age, hair, build, garment and color). Never put pose, expression or action in `identity`.',
  '  `pose`, `expression`, `gaze`, `action`, `relation` say how it is PRESENTED in this image. Use an empty string when not visible.',
  '- `characters`, `costumes`, `locations`: concise canonical lowercase noun phrases, worded like the matching `identity` values.',
  '- `timeOfDay`, `season`, `composition`: short lowercase phrases, or null if genuinely ambiguous.',
  '',
  'Shape example (content is unrelated to your image): {"caption":{"high_level_description":"A woman in a yellow raincoat stands on a wet pier at dusk, shot at eye level on a 50mm lens with shallow depth of field, lit by a low warm sun from camera-right.","style_description":{"photo":"muted 35mm film look with soft grain"},"compositional_deconstruction":{"background":"Foreground: wet planks. Midground: the woman. Background: calm grey water and a faint orange horizon.","elements":[{"type":"obj","bbox":{"x_min":310,"y_min":120,"x_max":640,"y_max":980},"desc":"Middle-aged woman with short grey hair in a bright yellow rain jacket, standing with arms crossed, squinting toward the sea, a coiled rope at her feet."}]}},"sidecar":{"elements":[{"elementIndex":0,"kind":"character","identity":"middle-aged woman with short grey hair in a yellow rain jacket","pose":"standing, arms crossed","expression":"squinting","gaze":"toward the sea","action":"waiting","relation":"alone in frame"}],"characters":["middle-aged woman with short grey hair"],"costumes":["yellow rain jacket"],"locations":["wet wooden pier"],"timeOfDay":"dusk","season":null,"composition":"centered medium-wide shot"}}',
].join('\n');

/**
 * Compare prompt. Defines what "same" means per kind, requires at least two images per link,
 * allows an empty answer, and asks for a visual `evidence` sentence so wrong links are diagnosable.
 * The server appends the exact image labels for each (sub)batch.
 */
export const DEFAULT_COMPARE_PROMPT = [
  'Compare the margin-labeled images and find entities that visibly recur in TWO OR MORE of them. Return strictly JSON: {"entityLinks":[{"label","kind","imageLabels","evidence"}]}.',
  'kind definitions:',
  '- character: the same individual person (match face, hair, facial hair and build even when pose, expression, camera angle or lighting differ).',
  '- costume: the same specific garment or accessory (same cut, color, pattern or material), no matter who wears it.',
  '- location: the same physical place or set (same architecture, materials, furnishings), not just a similar kind of room.',
  '- text: the same visible words.',
  'Rules:',
  '- `imageLabels` must use exactly the labels provided and list EVERY image where the entity appears (at least two).',
  '- Make one link per entity. Do not link generic things such as "a person", "a wall" or "a room": require distinguishing visual features.',
  '- `label` is a short visual description without names. `evidence` is one short sentence naming the matching features.',
  '- If nothing clearly recurs, return {"entityLinks":[]}.',
].join('\n');

export const VISION_BATCH_SPLIT_REASONS: readonly VisionBatchSplitReason[] = Object.freeze([
  'initial',
  'batch_limit',
  'added_during_run',
  'model_switch',
  'retry_bisect',
]);

export function isVisionBatchSplitReason(value: unknown): value is VisionBatchSplitReason {
  return (
    typeof value === 'string' &&
    VISION_BATCH_SPLIT_REASONS.includes(value as VisionBatchSplitReason)
  );
}

/**
 * Locked Phase 2 defaults anchored to the pinned Phase 1 Suite 9 (`p2-v2`) and Suite 10 (`p2-v1`)
 * baselines (`evals-results/baselines/`).
 */
export const HARVEST_PHASE2_DEFAULTS = Object.freeze({
  extractPromptVersion: HARVEST_PROMPT_VERSION,
  comparePromptVersion: 'p2-v1',
  extractModelId: 'qwen4:latest',
  compareModelId: 'qwen4:latest',
  confirmModelId: 'd1-omni:2b',
  compareBatchSize: 4,
  compareBatchCap: 6,
  allowFallback: false as const,
  maxClientInFlightJobs: 16,
  completedOutputTtlMs: 24 * 60 * 60 * 1000,
  interactiveGraceWindowMs: 5 * 1000,
  minAffinityScore: 0.35,
  maxAutoCompareBatchesPerWave: 12,
  autoCompareWatermark: 12,
});

export type HarvestEntityKind =
  | 'character'
  | 'costume'
  | 'location'
  | 'prop'
  | 'text'
  | 'style'
  | 'season'
  | 'time_of_day';

export const MAX_ASSET_VISUAL_REFS = 3;

export interface AssetReferencePlate {
  readonly mode: 'raw-bbox' | 'cutout';
  /** Optional server-derived plate URL (e.g. BiRefNet cutout via `/api/evals/derived/:key.png`). */
  readonly artifactUrl?: string;
  readonly cacheKey?: string;
  readonly updatedAt: string;
}

export interface AssetVisualRef {
  readonly contentHash: string;
  readonly cropRecipe?: HarvestCropRecipe;
  readonly role: 'primary' | 'supporting';
  /** Phase 4A.1 ReferenceMultiLatent plate metadata (default `raw-bbox` for character/costume, opt-in for object/prop or BiRefNet cutout). */
  readonly referencePlate?: AssetReferencePlate;
}

export type SnapshotFreshnessState = 'synced' | 'stale' | 'merged' | 'rejected' | 'missing-source';

export interface RefreshSnapshotOutcome {
  readonly status:
    | 'updated'
    | 'up_to_date'
    | 'followed_merge'
    | 'source_rejected'
    | 'source_missing';
  readonly entityId: string;
  readonly resolvedEntityId?: string;
  readonly addedHashes: readonly string[];
  readonly removedHashes: readonly string[];
  readonly renamedPreserved: boolean;
}

export interface HarvestPromotionProvenance {
  readonly projectId: string;
  readonly itemId: string;
  readonly contentHash: string;
  readonly observationId?: string;
  readonly entityId?: string;
  readonly cropRecipe?: HarvestCropRecipe;
  /** Entity canonicalName captured at promotion or latest refresh, preserving custom user renames. */
  readonly sourceCanonicalName?: string;
  /** Deterministic digest of upstream HarvestEntity metadata and top-3 visual refs. */
  readonly sourceDigest?: string;
  /** ISO timestamp of initial promotion or latest explicit refresh. */
  readonly lastSyncedAt?: string;
  /** Deduplicated contentHashes (<= 3) pinned in ideogram-harvest-v1 for this snapshot. */
  readonly pinnedContentHashes?: readonly string[];
  readonly promotedAt: string;
}

export interface CropQualityReport {
  readonly cropWidthPx: number;
  readonly cropHeightPx: number;
  readonly aspectRatio: number;
  readonly touchesBorder: boolean;
  readonly sharpness: number;
  readonly grade: 'good' | 'fair' | 'poor';
  readonly warnings: readonly string[];
}

export interface HarvestEmbeddedMeta {
  readonly source: 'ideogram-json' | 'comfyui-workflow' | 'png-text';
  readonly promptJson?: string;
  readonly seed?: number;
  readonly model?: string;
  readonly rawKeywords: Readonly<Record<string, string>>;
}

export interface HarvestCollectionRecord {
  readonly collectionId: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly accentToken?: string;
  readonly createdAt: string;
}

export interface HarvestProjectRecord {
  readonly projectId: string;
  readonly name: string;
  readonly collections: readonly HarvestCollectionRecord[];
  readonly comparedPairKeys: readonly string[];
  readonly settings: {
    readonly extractModelId: string;
    readonly compareModelId: string;
    readonly confirmModelId: string;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const MAX_EVICTED_GENERATION_SNAPSHOTS = 192;

export interface HarvestCardStudioProvenance {
  readonly surface: StudioSurface;
  readonly canvasId?: string;
  readonly canvasName?: string;
  readonly artboardId?: string;
  readonly artboardTitle?: string;
  readonly generationId?: string;
}

export interface HarvestDrawerSource {
  readonly title: string;
  readonly imageUrl: string | null;
  readonly draft?: IdeogramFormDraft | null;
  readonly provenance: HarvestCardStudioProvenance;
}

export interface GenerationSnapshotRecord {
  readonly generationId: string;
  readonly contentHash: string | null;
  readonly sourceSurface: StudioSurface;
  readonly title: string;
  readonly searchText: string;
  readonly palette: readonly string[];
  readonly paletteSource: 'stage0-measured' | 'authored-draft';
  readonly dHashHex64: string | null;
  readonly normalizedWidth: number;
  readonly normalizedHeight: number;
  readonly thumbBlob: Blob | null;
  readonly imageUrlFallback: string | null;
  readonly evictedFromWorkspace: boolean;
  readonly createdAt: string;
}

export interface HarvestReferenceCard {
  readonly itemId: string;
  readonly projectId: string;
  readonly collectionId: string | null;
  readonly contentHash: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly title: string;
  readonly stage0Report: Stage0PixelReport;
  readonly embeddedMeta: HarvestEmbeddedMeta | null;
  readonly studioProvenance?: HarvestCardStudioProvenance;
  readonly createdAt: string;
}

export interface HarvestObservationRecord {
  readonly observationId: string;
  readonly contentHash: string;
  readonly jobId: string;
  readonly promptHash: string;
  readonly observation: HarvestObservation;
  readonly measuredElementPalettes: readonly (readonly string[])[];
  readonly cropQualityByIndex: Readonly<Record<number, CropQualityReport>>;
  readonly createdAt: string;
}

export interface HarvestEntityMemberRef {
  readonly itemId: string;
  readonly contentHash: string;
  readonly elementIndex?: number;
}

export interface HarvestEntityConflictFlag {
  readonly itemId: string;
  readonly source: 'd1-omni';
  readonly confirmed: boolean | null;
  readonly confidence: number | null;
  readonly checkedAt: string;
}

export interface HarvestEntity {
  readonly entityId: string;
  readonly projectId: string;
  readonly kind: HarvestEntityKind;
  readonly canonicalName: string;
  readonly visualDescriptor: string;
  readonly aliases: readonly string[];
  readonly status: 'tentative' | 'confirmed' | 'rejected';
  readonly memberRefs: readonly HarvestEntityMemberRef[];
  readonly mergedIntoId: string | null;
  readonly conflictFlags: readonly HarvestEntityConflictFlag[];
  readonly updatedAt: string;
}

export interface HarvestJobRecord {
  readonly jobId: string;
  readonly projectId: string;
  readonly collectionId: string | null;
  readonly operation: 'extract' | 'compare' | 'confirm';
  readonly provider: VisionProviderId;
  readonly modelId: string;
  readonly itemIds: readonly string[];
  readonly contentHashes: readonly string[];
  readonly entityId?: string;
  readonly batchReason: VisionBatchSplitReason;
  readonly phase: VisionJobPhase;
  readonly queueWaitMs?: number;
  readonly elapsedMs: number;
  readonly bisectCount: number;
  readonly errorCode?: VisionExtractionErrorCode;
  readonly errorMessage?: string;
  readonly acknowledged: boolean;
  readonly createdAt: string;
  readonly completedAt?: string;
}

export interface HarvestArchiveBlobEntry {
  readonly contentHash: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly ext: 'png' | 'jpg' | 'webp' | 'gif' | 'avif';
}

export interface HarvestArchiveManifest {
  readonly archiveVersion: 1;
  readonly exportedAt: string;
  readonly project: HarvestProjectRecord;
  readonly items: readonly HarvestReferenceCard[];
  readonly observations: readonly HarvestObservationRecord[];
  readonly entities: readonly HarvestEntity[];
  readonly blobs: readonly HarvestArchiveBlobEntry[];
}

// ---------------------------------------------------------------------------
// Phase 4A: ReferenceMultiLatent Reference Fidelity & Shared Derivation Engine
// ---------------------------------------------------------------------------

export type ReferenceEntityKind = 'character' | 'costume';

export type ReferenceDerivationStage = 'prompt-only' | 'render-only' | 'full';

export interface ReferenceDerivationRequest {
  readonly sourceImageBase64?: string;
  readonly fixtureId?: string;
  readonly bbox: IdeogramBBox;
  readonly paddingPct?: number;
  readonly entityKind: ReferenceEntityKind;
  readonly entityLabel: string;
  readonly sourcePromptJson?: string;
  readonly mode: ReferenceDerivationMode;
  readonly backdropHex?: string;
  readonly seed?: number;
  readonly stage?: ReferenceDerivationStage;
  readonly extractedPrompt?: string;
  readonly evalRunId?: string;
}

export interface ReferenceDerivationResponse {
  readonly cacheKey: string;
  readonly mode: ReferenceDerivationMode;
  readonly cropKey: string;
  readonly artifactUrl?: string;
  readonly rgbaArtifactUrl?: string;
  readonly rgbBase64?: string;
  readonly width: number;
  readonly height: number;
  readonly backdropHex?: string;
  readonly extractedPrompt?: string;
  readonly resolvedBiRefNetNode?: string | null;
  readonly resolvedBiRefNetModel?: string | null;
  readonly cacheHit: boolean;
  readonly durationMs: number;
}

export interface ReferenceFidelityManifestCase {
  readonly id: string;
  readonly title: string;
  readonly fixtureId: string;
  readonly contentHash: string;
  readonly entityKind: ReferenceEntityKind;
  readonly entityLabel: string;
  readonly stratum: 'clean' | 'occluded' | 'multi-subject' | 'garment';
  readonly bbox: IdeogramBBox;
  /** Enclosing source character/face bbox for costume `wearer_face_bleed` checks. */
  readonly wearerBBox?: IdeogramBBox;
  readonly paddingPct?: number;
  readonly sourcePromptJson?: string;
  readonly sourceSettingSummary: string;
  readonly targetSettingSummary: string;
  readonly targetPrompt: string;
  readonly targetBBox: IdeogramBBox;
  readonly width?: number;
  readonly height?: number;
  readonly availableOnDisk?: boolean;
}

export interface ReferenceFidelityManifest {
  readonly manifestKind: 'reference-fidelity-v1';
  readonly description: string;
  readonly cases: readonly ReferenceFidelityManifestCase[];
}

export interface ReferenceFidelityProbeRequest {
  readonly sourceCacheKey: string;
  readonly wearerCacheKey?: string;
  readonly runId: string;
  readonly renderFileName: string;
  readonly targetBBox: IdeogramBBox;
  readonly entityKind: ReferenceEntityKind;
  readonly entityLabel: string;
  readonly sourceSettingSummary: string;
  readonly targetSettingSummary: string;
  readonly evalRunId?: string;
}

export interface ReferenceFidelityProbeResult {
  readonly available: boolean;
  readonly model: string;
  readonly identityNoul?: number | null;
  readonly garmentFidelityNoul?: number | null;
  readonly wearerFaceBleedNoul?: number | null;
  readonly backgroundBleedNoul?: number | null;
  readonly framingBleedNoul?: number | null;
  readonly layoutLeakageNoul?: number | null;
  readonly oklabChromaDrift?: number | null;
  readonly oklabFullDeltaE?: number | null;
  readonly sourceSwatches: readonly string[];
  readonly targetSwatches: readonly string[];
  readonly imagesSentToJudge: {
    readonly identity: number;
    readonly wearerFaceBleed: number;
    readonly bleed: number;
  };
  readonly durationMs: number;
  readonly note?: string;
}

export interface ReferenceFidelityAuditMetrics {
  readonly caseId: string;
  readonly fixtureId: string;
  readonly entityKind: ReferenceEntityKind;
  readonly entityLabel: string;
  readonly armId: ReferenceFidelityArmId;
  readonly mode?: ReferenceDerivationMode;
  readonly promptMode?: ReferenceFidelityPromptMode;
  readonly sourceCacheKey: string;
  readonly derivedCacheKey?: string;
  readonly wearerCacheKey?: string;
  readonly derivedRefUrl?: string;
  readonly sourceCropUrl?: string;
  readonly renderFileName?: string;
  readonly targetBBox: IdeogramBBox;
  readonly targetSettingSummary: string;
  readonly sourceSettingSummary: string;
  readonly backdropHex?: string;
  readonly resolvedBiRefNetNode?: string | null;
  readonly resolvedBiRefNetModel?: string | null;
  readonly qwenExpandedPrompt?: string;
  readonly qwen4StandalonePrompt?: string;
  readonly workflowKind?: 'ReferenceMultiLatent' | 'T2I';
  readonly referenceImageCount?: number;
  readonly promptSchemaKind?: 't2i-caption' | 'instruction-caption';
  readonly identityNoul?: number | null;
  readonly garmentFidelityNoul?: number | null;
  readonly wearerFaceBleedNoul?: number | null;
  readonly backgroundBleedNoul?: number | null;
  readonly framingBleedNoul?: number | null;
  readonly layoutLeakageNoul?: number | null;
  readonly identityLiftVsNoRef?: number | null;
  readonly oklabChromaDrift?: number | null;
  readonly oklabFullDeltaE?: number | null;
  readonly sourceSwatches?: readonly string[];
  readonly targetSwatches?: readonly string[];
  readonly cropQualityGrade?: CropQualityReport['grade'];
  readonly imagesSentToJudge?: {
    readonly identity: number;
    readonly wearerFaceBleed: number;
    readonly bleed: number;
  };
  readonly phaseDurationsMs?: {
    readonly deriveMs?: number;
    readonly expandMs?: number;
    readonly renderMs?: number;
    readonly probeMs?: number;
  };
  readonly skippedReason?: string;
}

export interface ReferencePromptExpandRequest {
  readonly inputPromptJson: string;
  readonly referenceMode: ReferenceDerivationMode;
  readonly entityKind: ReferenceEntityKind;
  readonly entityLabel: string;
  readonly sourceSettingSummary?: string;
  readonly targetSettingSummary?: string;
  readonly backdropHex?: string;
  readonly evalRunId?: string;
}

export interface ReferencePromptExpandResponse {
  readonly expandedPromptJson: string;
  readonly compactChars: number;
  readonly estimatedTokens: number;
  readonly targetElementId: string;
  readonly targetElementIndex: number;
  readonly model: string;
  readonly durationMs: number;
  readonly patchSummary?: {
    readonly highLevelDescriptionUpdated: boolean;
    readonly elementPatched: boolean;
  };
}

// ---------------------------------------------------------------------------
// Phase 4B: Combined Multi-Reference Shootouts (reference-multi-fidelity-v1)
// ---------------------------------------------------------------------------

export type MultiRefArmId = 'no-ref' | 'raw-bbox-qwen' | 'cutout-qwen';

export type MultiRefBindingMode = 'same-subject' | 'cross-subject';

export interface MultiRefSlotSpec {
  /** 1-based positional index matching `"image 1"` / `"image 2"` in prompt text. */
  readonly slotIndex: 1 | 2;
  readonly role: ReferenceEntityKind;
  readonly entityLabel: string;
  readonly fixtureId: string;
  readonly contentHash: string;
  readonly bbox: IdeogramBBox;
  /** Enclosing source character/face bbox for costume `wearer_face_bleed` checks. */
  readonly wearerBBox?: IdeogramBBox;
  readonly paddingPct?: number;
  readonly sourceSettingSummary: string;
  /** Index into `compositional_deconstruction.elements` of the target JSON prompt. */
  readonly targetElementIndex: number;
  readonly targetBBox: IdeogramBBox;
}

export interface MultiRefManifestCase {
  readonly id: string;
  readonly title: string;
  readonly bindingMode: MultiRefBindingMode;
  readonly slots: readonly MultiRefSlotSpec[];
  readonly targetSettingSummary: string;
  readonly targetPrompt: string;
  readonly width?: number;
  readonly height?: number;
  readonly availableOnDisk?: boolean;
}

export interface MultiRefManifest {
  readonly manifestKind: 'reference-multi-fidelity-v1';
  readonly description: string;
  readonly cases: readonly MultiRefManifestCase[];
}

export interface MultiRefSlotAudit {
  readonly slotIndex: 1 | 2;
  readonly role: ReferenceEntityKind;
  readonly entityLabel: string;
  readonly fixtureId: string;
  readonly mode?: 'raw-bbox' | 'cutout';
  readonly sourceCacheKey: string;
  readonly derivedCacheKey?: string;
  readonly wearerCacheKey?: string;
  readonly sourceCropUrl?: string;
  readonly derivedRefUrl?: string;
  readonly targetElementIndex: number;
  readonly targetBBox: IdeogramBBox;
  readonly oklabChromaDrift?: number | null;
  readonly oklabFullDeltaE?: number | null;
  readonly sourceSwatches?: readonly string[];
  readonly targetSwatches?: readonly string[];
}

export interface MultiRefProbeRequest {
  readonly evalRunId?: string;
  readonly runId: string;
  readonly renderFileName: string;
  readonly bindingMode: MultiRefBindingMode;
  readonly inputPromptJson: string;
  readonly outputPromptJson: string;
  readonly slots: readonly {
    readonly slotIndex: 1 | 2;
    readonly role: ReferenceEntityKind;
    readonly entityLabel: string;
    readonly sourceCacheKey: string;
    readonly wearerCacheKey?: string;
    readonly targetBBox: IdeogramBBox;
    readonly sourceSettingSummary: string;
  }[];
  readonly targetSettingSummary: string;
}

export interface MultiRefProbeScores {
  readonly promptBoundImage1?: number | null;
  readonly promptBoundImage2?: number | null;
  readonly promptDisambiguatedSlots?: number | null;
  readonly characterIdentity?: number | null;
  readonly garmentFidelity?: number | null;
  readonly wearerFaceBleed?: number | null;
  readonly backgroundBleed?: number | null;
  readonly framingBleed?: number | null;
  readonly layoutLeakage?: number | null;
  readonly costumeBleedOntoChar?: number | null;
  readonly charFaceBleedOntoCostumeWearer?: number | null;
}

export interface MultiRefProbeResult {
  readonly available: boolean;
  readonly model: string;
  readonly imageCount: number;
  readonly scores: MultiRefProbeScores;
  readonly slotDrift: readonly {
    readonly slotIndex: 1 | 2;
    readonly oklabChromaDrift: number | null;
    readonly oklabFullDeltaE: number | null;
    readonly sourceSwatches: readonly string[];
    readonly targetSwatches: readonly string[];
  }[];
  readonly estimatedPromptTokens: number;
  readonly durationMs: number;
  readonly errors: readonly string[];
}

export interface MultiRefAuditMetrics {
  readonly caseId: string;
  readonly bindingMode: MultiRefBindingMode;
  readonly armId: MultiRefArmId;
  readonly workflowKind: 'ReferenceMultiLatent' | 'T2I';
  readonly referenceImageCount: number;
  readonly slots: readonly MultiRefSlotAudit[];
  readonly renderFileName?: string;
  readonly inputPromptJson: string;
  readonly expandedPromptJson?: string;
  readonly scores?: MultiRefProbeScores;
  readonly bindingLiftVsNoRef?: number | null;
  readonly estimatedPromptTokens?: number;
  readonly imageCountSentToJudge?: number;
  readonly probeErrors?: readonly string[];
  readonly phaseDurationsMs?: {
    readonly deriveMs?: number;
    readonly expandMs?: number;
    readonly renderMs?: number;
    readonly probeMs?: number;
  };
  readonly skippedReason?: string;
}

export interface MultiRefPromptBinding {
  readonly slotIndex: 1 | 2;
  readonly role: ReferenceEntityKind;
  readonly entityLabel: string;
  readonly targetElementIndex: number;
  readonly referenceMode: 'raw-bbox' | 'cutout';
  readonly backdropHex?: string;
  readonly sourceSettingSummary?: string;
}

export interface MultiRefPromptExpandRequest {
  readonly inputPromptJson: string;
  readonly bindingMode: MultiRefBindingMode;
  readonly references: readonly MultiRefPromptBinding[];
  readonly targetSettingSummary?: string;
  readonly evalRunId?: string;
}

export interface MultiRefPromptExpandResponse {
  readonly expandedPromptJson: string;
  readonly compactChars: number;
  readonly estimatedTokens: number;
  readonly patchedElements: readonly {
    readonly targetElementId: string;
    readonly targetElementIndex: number;
    readonly boundSlots: readonly number[];
  }[];
  readonly model: string;
  readonly durationMs: number;
}
