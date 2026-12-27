import type {
  AspectRatioPreset,
  ElementFormDraft,
  IdeogramApiStyleType,
  IdeogramElementType,
  IdeogramFormDraft,
  IdeogramOperation,
  IdeogramRenderingSpeed,
  IdeogramUploadedFileMeta,
  InstructionChangeType,
  InstructionEntryFormDraft,
  MegapixelTier,
  SnapbackConfig,
  SnapbackMaskSource,
  StyleBranch,
} from '../schema/ideogram-types.js';
import {
  ASPECT_RATIO_PRESETS,
  DEFAULT_SNAPBACK_CONFIG,
  IDEOGRAM_OPERATIONS,
} from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';

export interface ParsedIdeogramFormSubmission {
  readonly draft: IdeogramFormDraft;
  readonly files: {
    readonly referenceImages: readonly File[];
    readonly maskImage: File | null;
    readonly styleReferenceImages: readonly File[];
    readonly characterReferenceImages: readonly File[];
  };
  readonly waitForCompletion: boolean;
}

const VALID_OPERATIONS = new Set<string>(IDEOGRAM_OPERATIONS.map((op) => op.id));
const VALID_ASPECT_PRESETS = new Set<string>([
  ...ASPECT_RATIO_PRESETS.map((item) => item.preset),
  'custom',
]);
const VALID_RENDERING_SPEEDS = new Set<string>(['DEFAULT', 'TURBO', 'QUALITY']);
const VALID_API_STYLE_TYPES = new Set<string>([
  'AUTO',
  'GENERAL',
  'REALISTIC',
  'DESIGN',
  'RENDER_3D',
  'ANIME',
]);
const VALID_INSTRUCTION_TYPES = new Set<string>([
  'object_replace',
  'object_add',
  'object_remove',
  'object_reference:object_same',
  'object_reference:object_modify',
  'character_reference:character_same',
  'character_reference:character_modify',
  'text_replace',
  'text_reference:text_modify',
  'text_reference:text_same',
  'background_variation',
  'background_reference',
  'style_transfer',
  'style_reference',
  'color_palette',
  'style_change',
  'preserve',
]);

function readString(formData: FormData, key: string, fallback = ''): string {
  const value = formData.get(key);
  return typeof value === 'string' ? value : fallback;
}

function parseBooleanField(
  formData: FormData,
  key: string,
  presenceSentinelKey: string,
  defaultWhenAbsent: boolean,
): boolean {
  const raw = formData.get(key);
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0' || normalized === 'off') return false;
    return (
      normalized === 'true' || normalized === '1' || normalized === 'on' || normalized.length > 0
    );
  }
  if (formData.has(presenceSentinelKey)) {
    return false;
  }
  return defaultWhenAbsent;
}

function extractFiles(formData: FormData, key: string): File[] {
  const files: File[] = [];
  for (const entry of formData.getAll(key)) {
    if (typeof File !== 'undefined' && entry instanceof File && entry.size > 0) {
      files.push(entry);
    }
  }
  return files;
}

function toFileMeta(file: File): IdeogramUploadedFileMeta {
  return Object.freeze({
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
  });
}

/**
 * Extracts bracket index and sub-field from a key like `prefix[2].desc` or `prefix[2]` without RegExp.
 */
function parseIndexedFieldKey(
  key: string,
  prefix: string,
): { readonly index: number; readonly subKey: string } | null {
  if (!key.startsWith(`${prefix}[`)) return null;
  const openIdx = prefix.length + 1;
  const closeIdx = key.indexOf(']', openIdx);
  if (closeIdx <= openIdx) return null;
  const rawIndex = key.slice(openIdx, closeIdx);
  for (let i = 0; i < rawIndex.length; i += 1) {
    const code = rawIndex.charCodeAt(i);
    if (code < 48 || code > 57) return null;
  }
  const index = Number.parseInt(rawIndex, 10);
  const rest = key.slice(closeIdx + 1);
  if (rest === '') {
    return { index, subKey: '' };
  }
  if (rest.startsWith('.')) {
    return { index, subKey: rest.slice(1) };
  }
  return null;
}

function collectPaletteFromFormData(formData: FormData, baseKey: string): string[] {
  const indexed = new Map<number, string>();
  const direct: string[] = [];

  for (const [key, val] of formData.entries()) {
    if (typeof val !== 'string') continue;
    if (key === baseKey) {
      for (const token of val.split(',')) {
        const cleaned = normalizeHexColor(token);
        if (cleaned) direct.push(cleaned);
      }
      continue;
    }
    const parsed = parseIndexedFieldKey(key, baseKey);
    if (parsed && parsed.subKey === '') {
      const cleaned = normalizeHexColor(val);
      if (cleaned) indexed.set(parsed.index, cleaned);
    }
  }

  if (indexed.size > 0) {
    return [...indexed.entries()].sort(([a], [b]) => a - b).map(([, color]) => color);
  }
  return direct;
}

function parseCompactBBoxShorthand(
  raw: string,
): { yMin: string; xMin: string; yMax: string; xMax: string } | null {
  const stripped = raw.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (!stripped) return null;
  const parts = stripped.split(',').map((part) => part.trim());
  if (parts.length !== 4) return null;
  return {
    yMin: parts[0] ?? '0',
    xMin: parts[1] ?? '0',
    yMax: parts[2] ?? '1000',
    xMax: parts[3] ?? '1000',
  };
}

function collectElementsFromFormData(formData: FormData): ElementFormDraft[] {
  const indicesSet = new Set<number>();
  for (const key of formData.keys()) {
    const parsed = parseIndexedFieldKey(key, 'elements');
    if (parsed) indicesSet.add(parsed.index);
  }

  const explicitCountRaw = readString(formData, 'elements_count').trim();
  if (explicitCountRaw) {
    const parsedCount = Number.parseInt(explicitCountRaw, 10);
    if (Number.isInteger(parsedCount) && parsedCount > 0 && parsedCount <= 64) {
      for (let i = 0; i < parsedCount; i += 1) {
        indicesSet.add(i);
      }
    }
  }

  const sortedIndices = [...indicesSet].sort((a, b) => a - b);
  return sortedIndices.map((idx) => {
    const base = `elements[${idx}]`;
    const rawType = readString(formData, `${base}.type`, 'obj').trim();
    const type: IdeogramElementType = rawType === 'text' ? 'text' : 'obj';
    const id = readString(formData, `${base}.id`, `el-${idx + 1}`).trim() || `el-${idx + 1}`;

    const shorthand = parseCompactBBoxShorthand(readString(formData, `${base}.bbox`));
    const hasCoordinateInputs =
      shorthand !== null ||
      formData.has(`${base}.y_min`) ||
      formData.has(`${base}.x_min`) ||
      formData.has(`${base}.y_max`) ||
      formData.has(`${base}.x_max`);

    const bboxEnabled = parseBooleanField(
      formData,
      `${base}.bbox_enabled`,
      `${base}.bbox_present`,
      shorthand !== null || (hasCoordinateInputs && !formData.has(`${base}.bbox_present`)),
    );

    const yMin = shorthand?.yMin ?? readString(formData, `${base}.y_min`, '150').trim();
    const xMin = shorthand?.xMin ?? readString(formData, `${base}.x_min`, '150').trim();
    const yMax = shorthand?.yMax ?? readString(formData, `${base}.y_max`, '850').trim();
    const xMax = shorthand?.xMax ?? readString(formData, `${base}.x_max`, '850').trim();

    const text = readString(formData, `${base}.text`, '');
    const desc = readString(formData, `${base}.desc`, '');
    const colorPalette = collectPaletteFromFormData(formData, `${base}.color_palette`);

    return Object.freeze({
      id,
      type,
      bboxEnabled,
      yMin,
      xMin,
      yMax,
      xMax,
      text,
      desc,
      colorPalette,
    });
  });
}

function collectInstructionEntries(
  formData: FormData,
  prefix: string,
  defaultType: InstructionChangeType,
): InstructionEntryFormDraft[] {
  const indicesSet = new Set<number>();
  for (const key of formData.keys()) {
    const parsed = parseIndexedFieldKey(key, prefix);
    if (parsed) indicesSet.add(parsed.index);
  }
  return [...indicesSet]
    .sort((a, b) => a - b)
    .map((idx) => {
      const base = `${prefix}[${idx}]`;
      const rawType = readString(formData, `${base}.type`, defaultType).trim();
      const type: InstructionChangeType = VALID_INSTRUCTION_TYPES.has(rawType)
        ? (rawType as InstructionChangeType)
        : defaultType;
      return Object.freeze({
        id:
          readString(formData, `${base}.id`, `${prefix}-${idx + 1}`).trim() ||
          `${prefix}-${idx + 1}`,
        type,
        desc: readString(formData, `${base}.desc`, ''),
      });
    });
}

function normalizeMatchLabel(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseDraftBox(el: {
  readonly bboxEnabled: boolean;
  readonly yMin: string;
  readonly xMin: string;
  readonly yMax: string;
  readonly xMax: string;
}): readonly [number, number, number, number] | null {
  if (!el.bboxEnabled) return null;
  const y0 = Number(el.yMin);
  const x0 = Number(el.xMin);
  const y1 = Number(el.yMax);
  const x1 = Number(el.xMax);
  if (![y0, x0, y1, x1].every((n) => Number.isFinite(n))) return null;
  if (y1 <= y0 || x1 <= x0) return null;
  return [y0, x0, y1, x1];
}

function computeDraftBoxIoU(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): number {
  const y0 = Math.max(a[0], b[0]);
  const x0 = Math.max(a[1], b[1]);
  const y1 = Math.min(a[2], b[2]);
  const x1 = Math.min(a[3], b[3]);
  const inter = Math.max(0, y1 - y0) * Math.max(0, x1 - x0);
  if (inter === 0) return 0;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

export function hydrateDraftFromRawCaptionJson(
  rawJson: string,
  generation: IdeogramFormDraft['generation'],
  attachments: IdeogramFormDraft['attachments'],
  baseElements?: readonly ElementFormDraft[],
  requestedOperation?: IdeogramOperation,
): IdeogramFormDraft | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;

    if (
      'instruction_caption' in obj &&
      obj.instruction_caption &&
      typeof obj.instruction_caption === 'object'
    ) {
      const ic = obj.instruction_caption as Record<string, unknown>;
      const toDraftList = (
        rawList: unknown,
        prefix: string,
        fallbackType: InstructionChangeType,
      ): InstructionEntryFormDraft[] =>
        Array.isArray(rawList)
          ? rawList.map((item, idx) => {
              const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
              const t =
                typeof rec.type === 'string' && VALID_INSTRUCTION_TYPES.has(rec.type)
                  ? (rec.type as InstructionChangeType)
                  : fallbackType;
              return {
                id: `${prefix}-${idx + 1}`,
                type: t,
                desc: typeof rec.desc === 'string' ? rec.desc : '',
              };
            })
          : [];

      return {
        operation: 'edit',
        generation,
        caption: {
          highLevelDescription: '',
          styleEnabled: true,
          styleBranch: 'photo',
          aesthetics: '',
          lighting: '',
          photo: '',
          medium: 'photograph',
          artStyle: '',
          colorPalette: [],
          background: '',
          elements: [],
        },
        instruction: {
          highLevelInstruction:
            typeof ic.high_level_instruction === 'string' ? ic.high_level_instruction : '',
          contentChanges: toDraftList(ic.content_change_instructions, 'cc', 'object_replace'),
          contentPreserved: toDraftList(ic.content_that_stay_the_same, 'cp', 'preserve'),
          styleChanges: toDraftList(ic.style_change_instructions, 'sc', 'style_change'),
          stylePreserved: toDraftList(ic.style_that_stay_the_same, 'sp', 'preserve'),
        },
        attachments,
      };
    }

    const sd =
      obj.style_description &&
      typeof obj.style_description === 'object' &&
      !Array.isArray(obj.style_description)
        ? (obj.style_description as Record<string, unknown>)
        : null;
    const cd =
      obj.compositional_deconstruction &&
      typeof obj.compositional_deconstruction === 'object' &&
      !Array.isArray(obj.compositional_deconstruction)
        ? (obj.compositional_deconstruction as Record<string, unknown>)
        : {};

    const styleBranch: StyleBranch = sd && 'art_style' in sd ? 'art_style' : 'photo';
    const rawElements = Array.isArray(cd.elements) ? cd.elements : [];

    const resolvedOperation: IdeogramOperation =
      requestedOperation && requestedOperation !== 'edit' ? requestedOperation : 'generate';

    return {
      operation: resolvedOperation,
      generation,
      caption: {
        highLevelDescription:
          typeof obj.high_level_description === 'string' ? obj.high_level_description : '',
        styleEnabled: sd !== null,
        styleBranch,
        aesthetics: sd && typeof sd.aesthetics === 'string' ? sd.aesthetics : '',
        lighting: sd && typeof sd.lighting === 'string' ? sd.lighting : '',
        photo: sd && typeof sd.photo === 'string' ? sd.photo : '',
        medium: sd && typeof sd.medium === 'string' ? sd.medium : '',
        artStyle: sd && typeof sd.art_style === 'string' ? sd.art_style : '',
        colorPalette:
          sd && Array.isArray(sd.color_palette)
            ? sd.color_palette
                .filter((c): c is string => typeof c === 'string')
                .map(normalizeHexColor)
            : [],
        background: typeof cd.background === 'string' ? cd.background : '',
        elements: rawElements.map((rawEl, idx) => {
          const el = (rawEl && typeof rawEl === 'object' ? rawEl : {}) as Record<string, unknown>;
          const elType: IdeogramElementType = el.type === 'text' ? 'text' : 'obj';
          const bbox = Array.isArray(el.bbox) && el.bbox.length === 4 ? el.bbox : null;
          const elText = typeof el.text === 'string' ? el.text : '';
          const elDesc = typeof el.desc === 'string' ? el.desc : '';
          const draftEl: ElementFormDraft = {
            id: `el-${idx + 1}`,
            type: elType,
            bboxEnabled: bbox !== null,
            yMin: bbox ? String(bbox[0]) : '150',
            xMin: bbox ? String(bbox[1]) : '150',
            yMax: bbox ? String(bbox[2]) : '850',
            xMax: bbox ? String(bbox[3]) : '850',
            text: elText,
            desc: elDesc,
            colorPalette: Array.isArray(el.color_palette)
              ? el.color_palette
                  .filter((c): c is string => typeof c === 'string')
                  .map(normalizeHexColor)
              : [],
          };
          if (!baseElements?.length) return draftEl;
          const targetLabel = normalizeMatchLabel(elType === 'text' ? elText : elDesc);
          const targetBox = parseDraftBox(draftEl);
          const matched = baseElements.find((candidate) => {
            if (candidate.type !== elType) return false;
            const candidateLabel = normalizeMatchLabel(
              candidate.type === 'text' ? candidate.text : candidate.desc,
            );
            if (!targetLabel || candidateLabel !== targetLabel) return false;
            const candidateBox = parseDraftBox(candidate);
            if (!targetBox || !candidateBox) return !targetBox && !candidateBox;
            return computeDraftBoxIoU(targetBox, candidateBox) >= 0.85;
          });
          if (!matched) return draftEl;
          return {
            ...draftEl,
            ...(matched.typography ? { typography: matched.typography } : {}),
            ...(matched.sourcePaletteItemId
              ? { sourcePaletteItemId: matched.sourcePaletteItemId }
              : {}),
          };
        }),
      },
      instruction: {
        highLevelInstruction: '',
        contentChanges: [],
        contentPreserved: [],
        styleChanges: [],
        stylePreserved: [],
      },
      attachments,
    };
  } catch {
    return null;
  }
}

/**
 * Parses a standard Web `FormData` submission (`multipart/form-data` or `application/x-www-form-urlencoded`)
 * into a structured `IdeogramFormDraft` plus binary file attachments.
 */
export function parseIdeogramFormData(formData: FormData): ParsedIdeogramFormSubmission {
  const rawOperation = readString(formData, 'operation', 'generate').trim();
  const operation: IdeogramOperation = VALID_OPERATIONS.has(rawOperation)
    ? (rawOperation as IdeogramOperation)
    : 'generate';

  const rawAspectPreset = readString(formData, 'aspect_preset', '1:1').trim();
  const aspectPreset: AspectRatioPreset = VALID_ASPECT_PRESETS.has(rawAspectPreset)
    ? (rawAspectPreset as AspectRatioPreset)
    : 'custom';

  const matchedPreset = ASPECT_RATIO_PRESETS.find((item) => item.preset === aspectPreset);
  const width = readString(
    formData,
    'width',
    matchedPreset ? String(matchedPreset.width) : '1024',
  ).trim();
  const height = readString(
    formData,
    'height',
    matchedPreset ? String(matchedPreset.height) : '1024',
  ).trim();
  const steps = readString(formData, 'steps', '12').trim();
  const seed = readString(formData, 'seed', '').trim();
  const model = readString(formData, 'model', 'ideogram-4.6-dev-fp8').trim();
  const magicPrompt = parseBooleanField(formData, 'magic_prompt', 'magic_prompt_present', false);

  const rawSpeed = readString(formData, 'rendering_speed', 'DEFAULT').trim().toUpperCase();
  const renderingSpeed: IdeogramRenderingSpeed = VALID_RENDERING_SPEEDS.has(rawSpeed)
    ? (rawSpeed as IdeogramRenderingSpeed)
    : 'DEFAULT';

  const rawApiStyle = readString(formData, 'style_type', 'AUTO').trim().toUpperCase();
  const apiStyleType: IdeogramApiStyleType = VALID_API_STYLE_TYPES.has(rawApiStyle)
    ? (rawApiStyle as IdeogramApiStyleType)
    : 'AUTO';

  const rawTier = readString(formData, 'megapixel_tier', '').trim().toLowerCase();
  const megapixelTier: MegapixelTier | undefined =
    rawTier === '1mp' || rawTier === '2mp' || rawTier === '4mp' ? rawTier : undefined;

  const hasSnapbackFields =
    formData.has('snapback_enabled') ||
    formData.has('snapback_present') ||
    formData.has('snapback_threshold');
  let snapback: SnapbackConfig | undefined;
  if (hasSnapbackFields) {
    const enabled = parseBooleanField(
      formData,
      'snapback_enabled',
      'snapback_present',
      DEFAULT_SNAPBACK_CONFIG.enabled,
    );
    const parseNum = (key: string, fallback: number): number => {
      const parsed = Number.parseFloat(readString(formData, key, ''));
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    const rawMaskSource = readString(formData, 'snapback_mask_source', '').trim();
    const maskSource: SnapbackMaskSource =
      rawMaskSource === 'selected-bboxes' || rawMaskSource === 'uploaded-mask'
        ? rawMaskSource
        : 'auto';
    snapback = Object.freeze({
      enabled,
      changeThreshold: Math.max(
        0,
        Math.min(255, parseNum('snapback_threshold', DEFAULT_SNAPBACK_CONFIG.changeThreshold)),
      ),
      blur: Math.max(0, Math.min(64, parseNum('snapback_blur', DEFAULT_SNAPBACK_CONFIG.blur))),
      feather: Math.max(
        0,
        Math.min(512, parseNum('snapback_feather', DEFAULT_SNAPBACK_CONFIG.feather)),
      ),
      shadeMatch: parseBooleanField(
        formData,
        'snapback_shade_match',
        'snapback_shade_match_present',
        DEFAULT_SNAPBACK_CONFIG.shadeMatch,
      ),
      maskSource,
    });
  }

  const generation: IdeogramFormDraft['generation'] = Object.freeze({
    model,
    aspectPreset,
    ...(megapixelTier ? { megapixelTier } : {}),
    width,
    height,
    steps,
    seed,
    magicPrompt,
    renderingSpeed,
    numImages: readString(formData, 'num_images', '1').trim() || '1',
    negativePrompt: readString(formData, 'negative_prompt', ''),
    apiStyleType,
    imageWeight: readString(formData, 'image_weight', '').trim(),
    ...(snapback ? { snapback } : {}),
  });

  const referenceImages = extractFiles(formData, 'reference_images');
  const maskFiles = [...extractFiles(formData, 'mask'), ...extractFiles(formData, 'mask_image')];
  const maskImage = maskFiles[0] ?? null;
  const styleReferenceImages = extractFiles(formData, 'style_reference_images');
  const characterReferenceImages = extractFiles(formData, 'character_reference_images');

  const attachments: IdeogramFormDraft['attachments'] = Object.freeze({
    referenceImages: referenceImages.map(toFileMeta),
    maskImage: maskImage ? toFileMeta(maskImage) : null,
    styleReferenceImages: styleReferenceImages.map(toFileMeta),
    characterReferenceImages: characterReferenceImages.map(toFileMeta),
  });

  const waitRaw = readString(formData, 'wait', 'true').trim().toLowerCase();
  const waitForCompletion = waitRaw !== 'false' && waitRaw !== '0';

  const rawPromptJson = readString(formData, 'prompt_json', '').trim();
  if (rawPromptJson) {
    const hydrated = hydrateDraftFromRawCaptionJson(
      rawPromptJson,
      generation,
      attachments,
      undefined,
      operation,
    );
    if (hydrated) {
      return {
        draft: hydrated,
        files: {
          referenceImages,
          maskImage,
          styleReferenceImages,
          characterReferenceImages,
        },
        waitForCompletion,
      };
    }
  }

  const rawBranch = readString(formData, 'style_branch', '').trim();
  const inferredBranch: StyleBranch =
    rawBranch === 'art_style' ||
    (!rawBranch && readString(formData, 'style_art_style').trim().length > 0)
      ? 'art_style'
      : 'photo';

  const stylePalette = collectPaletteFromFormData(formData, 'style_color_palette');
  const hasAnyStyleField =
    readString(formData, 'style_aesthetics').trim().length > 0 ||
    readString(formData, 'style_lighting').trim().length > 0 ||
    readString(formData, 'style_photo').trim().length > 0 ||
    readString(formData, 'style_medium').trim().length > 0 ||
    readString(formData, 'style_art_style').trim().length > 0 ||
    stylePalette.length > 0;

  const styleEnabled = parseBooleanField(
    formData,
    'style_enabled',
    'style_enabled_present',
    hasAnyStyleField || !formData.has('high_level_description'),
  );

  const draft: IdeogramFormDraft = Object.freeze({
    operation,
    generation,
    caption: Object.freeze({
      highLevelDescription: readString(formData, 'high_level_description', ''),
      styleEnabled,
      styleBranch: inferredBranch,
      aesthetics: readString(formData, 'style_aesthetics', ''),
      lighting: readString(formData, 'style_lighting', ''),
      photo: readString(formData, 'style_photo', ''),
      medium: readString(formData, 'style_medium', ''),
      artStyle: readString(formData, 'style_art_style', ''),
      colorPalette: stylePalette,
      background: readString(formData, 'background', ''),
      elements: collectElementsFromFormData(formData),
    }),
    instruction: Object.freeze({
      highLevelInstruction: readString(formData, 'high_level_instruction', ''),
      contentChanges: collectInstructionEntries(formData, 'content_changes', 'object_replace'),
      contentPreserved: collectInstructionEntries(formData, 'content_preserved', 'preserve'),
      styleChanges: collectInstructionEntries(formData, 'style_changes', 'style_change'),
      stylePreserved: collectInstructionEntries(formData, 'style_preserved', 'preserve'),
    }),
    attachments,
  });

  return {
    draft,
    files: {
      referenceImages,
      maskImage,
      styleReferenceImages,
      characterReferenceImages,
    },
    waitForCompletion,
  };
}

/**
 * Serializes an `IdeogramFormDraft` into a standard `FormData` payload matching
 * the exact field names emitted by the HTML `<form>` controls.
 */
export function serializeDraftToFormData(
  draft: IdeogramFormDraft,
  options?: { readonly wait?: boolean; readonly files?: ParsedIdeogramFormSubmission['files'] },
): FormData {
  const fd = new FormData();
  fd.set('operation', draft.operation);
  if (options?.wait !== undefined) {
    fd.set('wait', options.wait ? 'true' : 'false');
  }

  fd.set('model', draft.generation.model);
  fd.set('aspect_preset', draft.generation.aspectPreset);
  fd.set('width', draft.generation.width);
  fd.set('height', draft.generation.height);
  fd.set('steps', draft.generation.steps);
  fd.set('seed', draft.generation.seed);
  fd.set('magic_prompt_present', '1');
  if (draft.generation.magicPrompt) {
    fd.set('magic_prompt', 'true');
  }
  fd.set('rendering_speed', draft.generation.renderingSpeed);
  fd.set('num_images', draft.generation.numImages);
  fd.set('negative_prompt', draft.generation.negativePrompt);
  fd.set('style_type', draft.generation.apiStyleType);
  fd.set('image_weight', draft.generation.imageWeight);
  if (draft.generation.megapixelTier) {
    fd.set('megapixel_tier', draft.generation.megapixelTier);
  }
  if (draft.generation.snapback) {
    fd.set('snapback_present', '1');
    if (draft.generation.snapback.enabled) {
      fd.set('snapback_enabled', 'true');
    }
    fd.set('snapback_threshold', String(draft.generation.snapback.changeThreshold));
    fd.set('snapback_blur', String(draft.generation.snapback.blur));
    fd.set('snapback_feather', String(draft.generation.snapback.feather));
    fd.set('snapback_shade_match_present', '1');
    if (draft.generation.snapback.shadeMatch) {
      fd.set('snapback_shade_match', 'true');
    }
    fd.set('snapback_mask_source', draft.generation.snapback.maskSource);
  }

  fd.set('high_level_description', draft.caption.highLevelDescription);
  fd.set('style_enabled_present', '1');
  if (draft.caption.styleEnabled) {
    fd.set('style_enabled', 'true');
  }
  fd.set('style_branch', draft.caption.styleBranch);
  fd.set('style_aesthetics', draft.caption.aesthetics);
  fd.set('style_lighting', draft.caption.lighting);
  fd.set('style_photo', draft.caption.photo);
  fd.set('style_medium', draft.caption.medium);
  fd.set('style_art_style', draft.caption.artStyle);
  draft.caption.colorPalette.forEach((hex, idx) => {
    fd.set(`style_color_palette[${idx}]`, normalizeHexColor(hex));
  });

  fd.set('background', draft.caption.background);
  fd.set('elements_count', String(draft.caption.elements.length));
  draft.caption.elements.forEach((el, idx) => {
    const base = `elements[${idx}]`;
    fd.set(`${base}.id`, el.id);
    fd.set(`${base}.type`, el.type);
    fd.set(`${base}.bbox_present`, '1');
    if (el.bboxEnabled) {
      fd.set(`${base}.bbox_enabled`, 'true');
    }
    fd.set(`${base}.y_min`, el.yMin);
    fd.set(`${base}.x_min`, el.xMin);
    fd.set(`${base}.y_max`, el.yMax);
    fd.set(`${base}.x_max`, el.xMax);
    fd.set(`${base}.text`, el.text);
    fd.set(`${base}.desc`, el.desc);
    el.colorPalette.forEach((hex, pIdx) => {
      fd.set(`${base}.color_palette[${pIdx}]`, normalizeHexColor(hex));
    });
  });

  fd.set('high_level_instruction', draft.instruction.highLevelInstruction);
  const appendInstructions = (
    prefix: string,
    entries: readonly InstructionEntryFormDraft[],
  ): void => {
    entries.forEach((entry, idx) => {
      fd.set(`${prefix}[${idx}].id`, entry.id);
      fd.set(`${prefix}[${idx}].type`, entry.type);
      fd.set(`${prefix}[${idx}].desc`, entry.desc);
    });
  };
  appendInstructions('content_changes', draft.instruction.contentChanges);
  appendInstructions('content_preserved', draft.instruction.contentPreserved);
  appendInstructions('style_changes', draft.instruction.styleChanges);
  appendInstructions('style_preserved', draft.instruction.stylePreserved);

  if (options?.files) {
    for (const file of options.files.referenceImages) {
      fd.append('reference_images', file);
    }
    if (options.files.maskImage) {
      fd.set('mask', options.files.maskImage);
    }
    for (const file of options.files.styleReferenceImages) {
      fd.append('style_reference_images', file);
    }
    for (const file of options.files.characterReferenceImages) {
      fd.append('character_reference_images', file);
    }
  }

  return fd;
}
