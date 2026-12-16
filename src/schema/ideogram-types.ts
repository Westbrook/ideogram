/**
 * Domain types for Ideogram 4.6 Dev structured JSON captions, extensible Ideogram API
 * operations, local DiffusionBear generation parameters, and the Mandatory Introspection Package.
 */

export type IdeogramOperation = 'generate' | 'edit' | 'remix' | 'upscale' | 'reframe' | 'describe';

export interface IdeogramOperationSpec {
  readonly id: IdeogramOperation;
  readonly label: string;
  readonly summary: string;
  readonly localDiffusionBearSupport: 'full' | 'caption-compile';
  readonly acceptsFiles: boolean;
}

export const DEFAULT_IDEOGRAM_OPERATION: IdeogramOperationSpec = Object.freeze({
  id: 'generate',
  label: 'Create New Image',
  summary:
    'Generate a new image from your scene description, visual style, colors, and canvas boxes.',
  localDiffusionBearSupport: 'full',
  acceptsFiles: false,
});

export const IDEOGRAM_OPERATIONS: readonly IdeogramOperationSpec[] = Object.freeze([
  DEFAULT_IDEOGRAM_OPERATION,
  {
    id: 'edit',
    label: 'Edit Existing Image',
    summary: 'Make targeted changes to a reference image while preserving everything else.',
    localDiffusionBearSupport: 'caption-compile',
    acceptsFiles: true,
  },
  {
    id: 'remix',
    label: 'Remix Image',
    summary: 'Reimagine an existing image with a new look or layout while keeping its structure.',
    localDiffusionBearSupport: 'caption-compile',
    acceptsFiles: true,
  },
  {
    id: 'reframe',
    label: 'Reframe / Expand Canvas',
    summary: 'Expand an existing image smoothly into a new width, height, or aspect ratio.',
    localDiffusionBearSupport: 'caption-compile',
    acceptsFiles: true,
  },
  {
    id: 'upscale',
    label: 'Upscale & Sharpen',
    summary: 'Increase image resolution and refine fine details while preserving composition.',
    localDiffusionBearSupport: 'caption-compile',
    acceptsFiles: true,
  },
  {
    id: 'describe',
    label: 'Describe Image',
    summary: 'Analyze an uploaded image to draft a matching scene description.',
    localDiffusionBearSupport: 'caption-compile',
    acceptsFiles: true,
  },
]);

/** Operations supported directly by Ideogram 4.6 Dev via local DiffusionBear. */
export const DIFFUSIONBEAR_SUPPORTED_OPERATIONS: readonly IdeogramOperationSpec[] = Object.freeze(
  IDEOGRAM_OPERATIONS.filter((op) => op.localDiffusionBearSupport === 'full'),
);

export type StyleBranch = 'photo' | 'art_style';

export type IdeogramElementType = 'obj' | 'text';

/** [y_min, x_min, y_max, x_max] in normalized 0..1000 space ([0, 0] top-left, vertical y first). */
export type IdeogramBBox = readonly [number, number, number, number];

export interface IdeogramPhotoStyleDescription {
  readonly aesthetics?: string;
  readonly lighting?: string;
  readonly photo?: string;
  readonly medium?: string;
  readonly color_palette?: readonly string[];
}

export interface IdeogramArtStyleDescription {
  readonly aesthetics?: string;
  readonly lighting?: string;
  readonly medium?: string;
  readonly art_style?: string;
  readonly color_palette?: readonly string[];
}

export type IdeogramStyleDescription = IdeogramPhotoStyleDescription | IdeogramArtStyleDescription;

export interface IdeogramObjElement {
  readonly type: 'obj';
  readonly bbox?: IdeogramBBox;
  readonly desc: string;
  readonly color_palette?: readonly string[];
}

export interface IdeogramTextElement {
  readonly type: 'text';
  readonly bbox?: IdeogramBBox;
  readonly text: string;
  readonly desc: string;
  readonly color_palette?: readonly string[];
}

export type IdeogramElement = IdeogramObjElement | IdeogramTextElement;

export interface IdeogramCompositionalDeconstruction {
  readonly background: string;
  readonly elements: readonly IdeogramElement[];
}

export interface IdeogramTextToImageCaption {
  readonly high_level_description: string;
  readonly style_description?: IdeogramStyleDescription;
  readonly compositional_deconstruction: IdeogramCompositionalDeconstruction;
}

export type InstructionChangeType =
  | 'object_replace'
  | 'object_add'
  | 'object_remove'
  | 'text_replace'
  | 'style_change'
  | 'preserve';

export interface IdeogramInstructionEntry {
  readonly type: InstructionChangeType | string;
  readonly desc: string;
}

export interface IdeogramInstructionCaption {
  readonly high_level_instruction: string;
  readonly content_change_instructions: readonly IdeogramInstructionEntry[];
  readonly content_that_stay_the_same: readonly IdeogramInstructionEntry[];
  readonly style_change_instructions: readonly IdeogramInstructionEntry[];
  readonly style_that_stay_the_same: readonly IdeogramInstructionEntry[];
}

export interface IdeogramInstructionCaptionEnvelope {
  readonly instruction_caption: IdeogramInstructionCaption;
}

export type IdeogramCaptionPayload =
  | IdeogramTextToImageCaption
  | IdeogramInstructionCaptionEnvelope;

export type AspectRatioPreset = '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '3:2' | '2:3' | 'custom';

export interface AspectRatioDimension {
  readonly preset: Exclude<AspectRatioPreset, 'custom'>;
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export const ASPECT_RATIO_PRESETS: readonly AspectRatioDimension[] = Object.freeze([
  { preset: '1:1', label: '1:1 Square (1024 × 1024)', width: 1024, height: 1024 },
  { preset: '16:9', label: '16:9 Widescreen (1344 × 768)', width: 1344, height: 768 },
  { preset: '9:16', label: '9:16 Vertical (768 × 1344)', width: 768, height: 1344 },
  { preset: '4:3', label: '4:3 Landscape (1152 × 896)', width: 1152, height: 896 },
  { preset: '3:4', label: '3:4 Portrait (896 × 1152)', width: 896, height: 1152 },
  { preset: '3:2', label: '3:2 Classic 35mm (1216 × 832)', width: 1216, height: 832 },
  { preset: '2:3', label: '2:3 Poster Portrait (832 × 1216)', width: 832, height: 1216 },
]);

export type IdeogramRenderingSpeed = 'DEFAULT' | 'TURBO' | 'QUALITY';

export type IdeogramApiStyleType =
  | 'AUTO'
  | 'GENERAL'
  | 'REALISTIC'
  | 'DESIGN'
  | 'RENDER_3D'
  | 'ANIME';

export interface IdeogramUploadedFileMeta {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export type TypographyFontFamily =
  | 'sans-geometric'
  | 'sans-grotesque'
  | 'serif-editorial'
  | 'serif-slab'
  | 'display-condensed'
  | 'script-handwritten'
  | 'monospace'
  | 'neon-tube';

export type TypographyAlign = 'left' | 'center' | 'right';
export type TypographyVerticalAlign = 'top' | 'middle' | 'bottom';
export type TypographyLetterSpacing = 'tight' | 'normal' | 'wide' | 'ultra-wide';
export type TypographyTreatment =
  | 'clean-flat'
  | 'letterpress-ink'
  | 'embossed-foil'
  | 'neon-glow'
  | 'hand-painted'
  | 'outlined-shadow';

/**
 * Authoring-only visual typography controls for `type: 'text'` elements.
 * Processed into natural-language Ideogram 4.6 Dev prompting in `element.desc`
 * (and bbox sizing/alignment) — never emitted as non-schema JSON caption keys.
 */
export interface ElementTypographyStyle {
  readonly fontFamily: TypographyFontFamily;
  /** Relative font size in 0..1000 canvas height units (clamped 16..180). */
  readonly fontSize: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly uppercase: boolean;
  readonly underline: boolean;
  readonly align: TypographyAlign;
  readonly verticalAlign: TypographyVerticalAlign;
  readonly letterSpacing: TypographyLetterSpacing;
  readonly treatment: TypographyTreatment;
}

export const DEFAULT_ELEMENT_TYPOGRAPHY: ElementTypographyStyle = Object.freeze({
  fontFamily: 'sans-geometric',
  fontSize: 64,
  bold: true,
  italic: false,
  uppercase: false,
  underline: false,
  align: 'center',
  verticalAlign: 'middle',
  letterSpacing: 'normal',
  treatment: 'clean-flat',
});

/**
 * Editable form draft representation for each compositional element.
 * Keeps stable client/form key identity and raw string inputs so invalid drafts remain inspectable.
 */
export interface ElementFormDraft {
  readonly id: string;
  readonly type: IdeogramElementType;
  readonly bboxEnabled: boolean;
  readonly yMin: string;
  readonly xMin: string;
  readonly yMax: string;
  readonly xMax: string;
  readonly text: string;
  readonly desc: string;
  readonly colorPalette: readonly string[];
  readonly typography?: ElementTypographyStyle;
  /** Authoring-only reference to a Shared Asset Palette item; never emitted into Ideogram JSON. */
  readonly sourcePaletteItemId?: string;
}

export interface InstructionEntryFormDraft {
  readonly id: string;
  readonly type: InstructionChangeType;
  readonly desc: string;
}

export interface InstructionCaptionFormDraft {
  readonly highLevelInstruction: string;
  readonly contentChanges: readonly InstructionEntryFormDraft[];
  readonly contentPreserved: readonly InstructionEntryFormDraft[];
  readonly styleChanges: readonly InstructionEntryFormDraft[];
  readonly stylePreserved: readonly InstructionEntryFormDraft[];
}

/**
 * Complete form state covering generation settings, text-to-image caption controls,
 * instruction-edit controls, and extensible Ideogram API parameters.
 */
export interface IdeogramFormDraft {
  readonly operation: IdeogramOperation;
  readonly generation: {
    readonly model: string;
    readonly aspectPreset: AspectRatioPreset;
    readonly width: string;
    readonly height: string;
    readonly steps: string;
    readonly seed: string;
    readonly magicPrompt: boolean;
    readonly renderingSpeed: IdeogramRenderingSpeed;
    readonly numImages: string;
    readonly negativePrompt: string;
    readonly apiStyleType: IdeogramApiStyleType;
    readonly imageWeight: string;
  };
  readonly caption: {
    readonly highLevelDescription: string;
    readonly styleEnabled: boolean;
    readonly styleBranch: StyleBranch;
    readonly aesthetics: string;
    readonly lighting: string;
    readonly photo: string;
    readonly medium: string;
    readonly artStyle: string;
    readonly colorPalette: readonly string[];
    readonly background: string;
    readonly elements: readonly ElementFormDraft[];
    /** Authoring-only references to Shared Asset Palette items applied to this prompt; never emitted in JSON. */
    readonly paletteItemIds?: readonly string[];
  };
  readonly instruction: InstructionCaptionFormDraft;
  readonly attachments: {
    readonly referenceImages: readonly IdeogramUploadedFileMeta[];
    readonly maskImage: IdeogramUploadedFileMeta | null;
    readonly styleReferenceImages: readonly IdeogramUploadedFileMeta[];
    readonly characterReferenceImages: readonly IdeogramUploadedFileMeta[];
  };
}

/**
 * Validated generation envelope sent outside the JSON prompt caption.
 * Local DiffusionBear receives only { model, prompt, width, height, steps, seed? }.
 */
export interface ValidatedGenerationEnvelope {
  readonly model: string;
  readonly width: number;
  readonly height: number;
  readonly steps: number;
  readonly seed?: number;
  readonly magicPrompt: false;
  readonly extendedApi: {
    readonly aspectPreset: AspectRatioPreset;
    readonly renderingSpeed: IdeogramRenderingSpeed;
    readonly numImages: number;
    readonly negativePrompt?: string;
    readonly apiStyleType: IdeogramApiStyleType;
    readonly imageWeight?: number;
  };
}

export interface PromptBudgetStats {
  readonly elements: number;
  readonly compactChars: number;
  readonly estimatedTokens: number;
  readonly safeCharLimit: number;
  readonly hardCharLimit: number;
  readonly tokenLimit: number;
}

export interface ValidationIssue {
  readonly fieldId: string;
  readonly path: string;
  readonly message: string;
  readonly severity: 'error' | 'warning';
}

export interface PromptValidationResult {
  readonly valid: boolean;
  readonly errors: readonly ValidationIssue[];
  readonly warnings: readonly ValidationIssue[];
  readonly compactPrompt: string;
  readonly prettyPrompt: string;
  readonly stats: PromptBudgetStats;
  readonly caption: IdeogramCaptionPayload;
  readonly generation?: ValidatedGenerationEnvelope;
}

export interface DiffusionBearModelInfo {
  readonly id: string;
  readonly label: string;
  readonly installed: boolean;
  readonly defaultSteps: number;
  readonly maxSteps: number;
  readonly defaultWidth: number;
  readonly defaultHeight: number;
  readonly supportsBoundingBox: boolean;
  readonly supportsMagicPrompt: boolean;
}

export interface DiffusionBearModelsStatus {
  readonly reachable: boolean;
  readonly baseUrl: string;
  readonly recommendedModel: string;
  readonly models: readonly DiffusionBearModelInfo[];
  readonly ideogramApiConfigured?: boolean;
  readonly error?: string;
}

export interface DiffusionBearJobProgress {
  readonly step: number;
  readonly steps: number;
  readonly etaSeconds: number | null;
}

export interface GenerationJobStatusResponse {
  readonly jobId: string;
  readonly status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  readonly progress: DiffusionBearJobProgress | null;
  readonly imageId: string | null;
  readonly imageUrl: string | null;
  readonly seed: number | null;
  readonly error: string | null;
}

export interface IdeogramIntrospectionPackage {
  readonly jobId: string;
  readonly imageId: string;
  readonly imageUrl: string;
  readonly promptDownloadFilename: string;
  readonly model: string;
  readonly seed: number | null;
  readonly width: number;
  readonly height: number;
  readonly steps: number;
  readonly operation: IdeogramOperation;
  readonly sourceProvider?: 'diffusionbear' | 'ideogram-api';
  readonly styleBranch?: StyleBranch;
  readonly stats: PromptBudgetStats;
  readonly prettyPrompt: string;
  readonly compactPrompt: string;
  readonly caption: IdeogramCaptionPayload;
  readonly warnings: readonly ValidationIssue[];
  readonly savedFiles?: {
    readonly outputImage: string;
    readonly savedPromptJson: string;
    readonly savedMetaJson: string;
  };
  readonly completedAt: string;
}

/**
 * Validated API payload envelope returned by `POST /api/generate` for non-local operations
 * (`edit`, `remix`, `reframe`, `upscale`, `describe`), stored for immediate inspection,
 * copying, downloading, and diagnostic debugging.
 */
export interface CompiledApiEnvelopeRecord {
  readonly compiledAt: string;
  readonly httpStatus: number;
  readonly durationMs: number;
  readonly operation: IdeogramOperation;
  readonly model: string;
  readonly width: number;
  readonly height: number;
  readonly steps: number;
  readonly attachments: IdeogramFormDraft['attachments'];
  readonly stats: PromptBudgetStats;
  readonly warnings: readonly ValidationIssue[];
  readonly prettyPrompt: string;
  readonly compactPrompt: string;
  readonly caption: IdeogramCaptionPayload;
  readonly extendedApi?: ValidatedGenerationEnvelope['extendedApi'];
  readonly hasSyntheticAttachments?: boolean;
}
