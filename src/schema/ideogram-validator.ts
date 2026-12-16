import type {
  AspectRatioPreset,
  ElementFormDraft,
  IdeogramArtStyleDescription,
  IdeogramBBox,
  IdeogramCaptionPayload,
  IdeogramElement,
  IdeogramFormDraft,
  IdeogramInstructionCaptionEnvelope,
  IdeogramInstructionEntry,
  IdeogramPhotoStyleDescription,
  IdeogramTextToImageCaption,
  PromptBudgetStats,
  PromptValidationResult,
  ValidatedGenerationEnvelope,
  ValidationIssue,
} from './ideogram-types.js';

export const TOP_LEVEL_KEY_ORDER = Object.freeze([
  'high_level_description',
  'style_description',
  'compositional_deconstruction',
] as const);

export const PHOTO_STYLE_KEY_ORDER = Object.freeze([
  'aesthetics',
  'lighting',
  'photo',
  'medium',
  'color_palette',
] as const);

export const ART_STYLE_KEY_ORDER = Object.freeze([
  'aesthetics',
  'lighting',
  'medium',
  'art_style',
  'color_palette',
] as const);

export const COMPOSITION_KEY_ORDER = Object.freeze(['background', 'elements'] as const);

export const OBJ_ELEMENT_KEY_ORDER = Object.freeze([
  'type',
  'bbox',
  'desc',
  'color_palette',
] as const);

export const TEXT_ELEMENT_KEY_ORDER = Object.freeze([
  'type',
  'bbox',
  'text',
  'desc',
  'color_palette',
] as const);

export const INSTRUCTION_CAPTION_KEY_ORDER = Object.freeze([
  'high_level_instruction',
  'content_change_instructions',
  'content_that_stay_the_same',
  'style_change_instructions',
  'style_that_stay_the_same',
] as const);

/** Generation envelope keys forbidden inside the JSON caption itself (Hard Rule 5). */
export const FORBIDDEN_CAPTION_GENERATION_KEYS = Object.freeze([
  'model',
  'base_model',
  'width',
  'height',
  'steps',
  'seed',
  'aspect_ratio',
  'magic_prompt',
] as const);

export const SAFE_COMPACT_CHAR_LIMIT = 6200;
export const HARD_COMPACT_CHAR_LIMIT = 10000;
export const ENCODER_TOKEN_LIMIT = 2048;
export const EMPIRICAL_CHARS_PER_TOKEN = 3.3;

function isSixDigitHex(value: string): boolean {
  if (value.length !== 7 || !value.startsWith('#')) return false;
  for (let index = 1; index < 7; index += 1) {
    const code = value.charCodeAt(index);
    const isDigit = code >= 48 && code <= 57;
    const isUpperHex = code >= 65 && code <= 70;
    const isLowerHex = code >= 97 && code <= 102;
    if (!isDigit && !isUpperHex && !isLowerHex) return false;
  }
  return true;
}

export function normalizeHexColor(value: string): string {
  const trimmed = value.trim();
  return isSixDigitHex(trimmed) ? trimmed.toUpperCase() : trimmed;
}

function hexLuminance(hex: string): number | null {
  if (!isSixDigitHex(hex)) return null;
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const sign = trimmed.startsWith('-') ? -1 : 1;
  const digits = trimmed.startsWith('-') || trimmed.startsWith('+') ? trimmed.slice(1) : trimmed;
  if (!digits.length) return null;
  for (let i = 0; i < digits.length; i += 1) {
    const code = digits.charCodeAt(i);
    if (code < 48 || code > 57) return null;
  }
  return sign * Number.parseInt(digits, 10);
}

function checkSubsequenceOrder(
  actualKeys: readonly string[],
  allowedOrder: readonly string[],
  context: string,
  fieldId: string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const forbiddenGen = actualKeys.filter((key) =>
    (FORBIDDEN_CAPTION_GENERATION_KEYS as readonly string[]).includes(key),
  );
  if (forbiddenGen.length > 0) {
    issues.push({
      fieldId,
      path: context,
      severity: 'error',
      message: `${context}: generation parameters (${forbiddenGen.join(', ')}) belong in the request envelope, never inside the JSON caption.`,
    });
  }
  const unknown = actualKeys.filter(
    (key) =>
      !allowedOrder.includes(key) &&
      !(FORBIDDEN_CAPTION_GENERATION_KEYS as readonly string[]).includes(key),
  );
  if (unknown.length > 0) {
    issues.push({
      fieldId,
      path: context,
      severity: 'error',
      message: `${context}: unknown or disallowed keys [${unknown.join(', ')}] (allowed order: [${allowedOrder.join(' → ')}]).`,
    });
    return issues;
  }
  const validActual = actualKeys.filter((key) => allowedOrder.includes(key));
  const indices = validActual.map((key) => allowedOrder.indexOf(key));
  for (let i = 1; i < indices.length; i += 1) {
    if ((indices[i] ?? 0) < (indices[i - 1] ?? 0)) {
      const expected = allowedOrder.filter((key) => validActual.includes(key));
      issues.push({
        fieldId,
        path: context,
        severity: 'error',
        message: `${context}: key order [${validActual.join(', ')}] violates Ideogram 4.6 Dev sequential grammar [${expected.join(' → ')}].`,
      });
      break;
    }
  }
  return issues;
}

function validatePaletteArray(
  palette: unknown,
  maxLen: number,
  context: string,
  fieldIdPrefix: string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!Array.isArray(palette) || palette.length === 0) {
    issues.push({
      fieldId: fieldIdPrefix,
      path: `${context}.color_palette`,
      severity: 'error',
      message: `${context}: color_palette must be a non-empty list of 6-digit #RRGGBB hex codes when present.`,
    });
    return issues;
  }
  if (palette.length > maxLen) {
    issues.push({
      fieldId: fieldIdPrefix,
      path: `${context}.color_palette`,
      severity: 'error',
      message: `${context}: color_palette has ${palette.length} colors (maximum ${maxLen}).`,
    });
  }
  palette.forEach((entry, idx) => {
    if (typeof entry !== 'string' || !isSixDigitHex(entry)) {
      issues.push({
        fieldId: `${fieldIdPrefix}-${idx}`,
        path: `${context}.color_palette[${idx}]`,
        severity: 'error',
        message: `${context}: invalid hex color "${String(entry)}" at slot ${idx + 1} (use 6-digit #RRGGBB, never 3-digit #RGB).`,
      });
    }
  });
  return issues;
}

export function computePromptBudgetStats(
  compactPrompt: string,
  elementCount: number,
): PromptBudgetStats {
  const compactChars = compactPrompt.length;
  const estimatedTokens = Math.round(compactChars / EMPIRICAL_CHARS_PER_TOKEN);
  return Object.freeze({
    elements: elementCount,
    compactChars,
    estimatedTokens,
    safeCharLimit: SAFE_COMPACT_CHAR_LIMIT,
    hardCharLimit: HARD_COMPACT_CHAR_LIMIT,
    tokenLimit: ENCODER_TOKEN_LIMIT,
  });
}

function evaluateBudgetIssues(
  stats: PromptBudgetStats,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): void {
  if (stats.compactChars >= HARD_COMPACT_CHAR_LIMIT) {
    errors.push({
      fieldId: 'field-high-level-description',
      path: 'prompt',
      severity: 'error',
      message: `Compact JSON length (${stats.compactChars} chars) exceeds the 10,000-character limit.`,
    });
  }
  if (stats.estimatedTokens > ENCODER_TOKEN_LIMIT) {
    errors.push({
      fieldId: 'field-high-level-description',
      path: 'prompt',
      severity: 'error',
      message: `Estimated token count (~${stats.estimatedTokens} tokens across ${stats.compactChars} compact chars) exceeds encoder max_length=2048. Shorten element descriptions or reduce per-element hex counts.`,
    });
  } else if (stats.compactChars > SAFE_COMPACT_CHAR_LIMIT) {
    warnings.push({
      fieldId: 'field-high-level-description',
      path: 'prompt',
      severity: 'warning',
      message: `Compact JSON is ${stats.compactChars} chars (~${stats.estimatedTokens} est. tokens), approaching max_length=2048. Keep ≤ 6,200 chars for safety margin.`,
    });
  }
}

/**
 * Validates any raw parsed JSON object against Ideogram 4.6 Dev's sequential JSON grammar
 * (exact parity with `.agents/skills/ideogram-diffusionbear/scripts/ideogram_db.py validate`).
 */
export function validateCaptionPayload(raw: unknown): PromptValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      valid: false,
      errors: [
        {
          fieldId: 'field-high-level-description',
          path: 'root',
          severity: 'error',
          message: 'Root JSON caption must be an object.',
        },
      ],
      warnings: [],
      compactPrompt: '',
      prettyPrompt: '',
      stats: computePromptBudgetStats('', 0),
      caption: {
        high_level_description: '',
        compositional_deconstruction: { background: '', elements: [] },
      },
    };
  }

  const record = raw as Record<string, unknown>;
  const rootKeys = Object.keys(record);

  // Branch 2: Image-Editing instruction_caption envelope
  if (rootKeys.length === 1 && rootKeys[0] === 'instruction_caption') {
    const ic = record.instruction_caption;
    if (!ic || typeof ic !== 'object' || Array.isArray(ic)) {
      errors.push({
        fieldId: 'field-high-level-instruction',
        path: 'instruction_caption',
        severity: 'error',
        message: "'instruction_caption' must be an object.",
      });
    } else {
      const icRecord = ic as Record<string, unknown>;
      const icKeys = Object.keys(icRecord);
      errors.push(
        ...checkSubsequenceOrder(
          icKeys,
          INSTRUCTION_CAPTION_KEY_ORDER,
          'instruction_caption',
          'field-high-level-instruction',
        ),
      );
      const hli = icRecord.high_level_instruction;
      if (typeof hli !== 'string' || !hli.trim()) {
        errors.push({
          fieldId: 'field-high-level-instruction',
          path: 'instruction_caption.high_level_instruction',
          severity: 'error',
          message: "'high_level_instruction' is required and must be a non-empty string.",
        });
      }
      for (const listKey of [
        'content_change_instructions',
        'content_that_stay_the_same',
        'style_change_instructions',
        'style_that_stay_the_same',
      ] as const) {
        const listVal = icRecord[listKey];
        if (!Array.isArray(listVal)) {
          errors.push({
            fieldId: 'field-high-level-instruction',
            path: `instruction_caption.${listKey}`,
            severity: 'error',
            message: `instruction_caption.${listKey} must be an array.`,
          });
        } else {
          listVal.forEach((item, index) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              errors.push({
                fieldId: 'field-high-level-instruction',
                path: `instruction_caption.${listKey}[${index}]`,
                severity: 'error',
                message: `${listKey}[${index}] must be an object with 'type' and 'desc'.`,
              });
              return;
            }
            const entry = item as Record<string, unknown>;
            if (typeof entry.type !== 'string' || !entry.type.trim()) {
              errors.push({
                fieldId: 'field-high-level-instruction',
                path: `instruction_caption.${listKey}[${index}].type`,
                severity: 'error',
                message: `${listKey}[${index}].type must be a non-empty string.`,
              });
            }
            if (typeof entry.desc !== 'string' || !entry.desc.trim()) {
              errors.push({
                fieldId: 'field-high-level-instruction',
                path: `instruction_caption.${listKey}[${index}].desc`,
                severity: 'error',
                message: `${listKey}[${index}].desc must be a non-empty string.`,
              });
            }
          });
        }
      }
    }

    const compactPrompt = JSON.stringify(record);
    const prettyPrompt = JSON.stringify(record, null, 2);
    const icObj = (record.instruction_caption ?? {}) as Record<string, unknown>;
    const count =
      (Array.isArray(icObj.content_change_instructions)
        ? icObj.content_change_instructions.length
        : 0) +
      (Array.isArray(icObj.style_change_instructions) ? icObj.style_change_instructions.length : 0);
    const stats = computePromptBudgetStats(compactPrompt, count);
    evaluateBudgetIssues(stats, errors, warnings);

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      compactPrompt,
      prettyPrompt,
      stats,
      caption: raw as IdeogramInstructionCaptionEnvelope,
    };
  }

  // Branch 1: Text-to-Image caption
  errors.push(
    ...checkSubsequenceOrder(
      rootKeys,
      TOP_LEVEL_KEY_ORDER,
      'Top-level',
      'field-high-level-description',
    ),
  );

  const hld = record.high_level_description;
  if (typeof hld !== 'string' || !hld.trim()) {
    errors.push({
      fieldId: 'field-high-level-description',
      path: 'high_level_description',
      severity: 'error',
      message: "Top-level 'high_level_description' is required and must be a non-empty string.",
    });
  }

  if ('style_description' in record && record.style_description !== undefined) {
    const sd = record.style_description;
    if (!sd || typeof sd !== 'object' || Array.isArray(sd)) {
      errors.push({
        fieldId: 'field-style-aesthetics',
        path: 'style_description',
        severity: 'error',
        message: "'style_description' must be an object.",
      });
    } else {
      const sdRecord = sd as Record<string, unknown>;
      const sdKeys = Object.keys(sdRecord);
      if ('photo' in sdRecord && 'art_style' in sdRecord) {
        errors.push({
          fieldId: 'field-style-branch',
          path: 'style_description',
          severity: 'error',
          message: "style_description: 'photo' and 'art_style' are mutually exclusive; choose one.",
        });
      } else if ('art_style' in sdRecord) {
        errors.push(
          ...checkSubsequenceOrder(
            sdKeys,
            ART_STYLE_KEY_ORDER,
            'style_description (art branch)',
            'field-style-art-style',
          ),
        );
      } else {
        errors.push(
          ...checkSubsequenceOrder(
            sdKeys,
            PHOTO_STYLE_KEY_ORDER,
            'style_description (photo branch)',
            'field-style-photo',
          ),
        );
      }

      if ('color_palette' in sdRecord) {
        errors.push(
          ...validatePaletteArray(
            sdRecord.color_palette,
            16,
            'style_description',
            'field-style-palette',
          ),
        );
      }

      const lightingText =
        typeof sdRecord.lighting === 'string' ? sdRecord.lighting.toLowerCase() : '';
      const isLowKey =
        lightingText.includes('low-key') ||
        lightingText.includes('dim') ||
        lightingText.includes('dark') ||
        lightingText.includes('moody');
      if (isLowKey && Array.isArray(sdRecord.color_palette) && sdRecord.color_palette.length > 0) {
        const hasShadowAnchor = sdRecord.color_palette.some((hex) => {
          if (typeof hex !== 'string') return false;
          const lum = hexLuminance(hex);
          return lum !== null && lum < 40;
        });
        if (!hasShadowAnchor) {
          warnings.push({
            fieldId: 'field-style-palette',
            path: 'style_description.color_palette',
            severity: 'warning',
            message:
              'Low-key or dim lighting works best with at least one deep shadow-floor hex (luminance < 40, e.g. #0E0907 or #1C110C) to prevent bright fill drift.',
          });
        }
      }
    }
  }

  const cd = record.compositional_deconstruction;
  let elements: unknown[] = [];
  if (!cd || typeof cd !== 'object' || Array.isArray(cd)) {
    errors.push({
      fieldId: 'field-background',
      path: 'compositional_deconstruction',
      severity: 'error',
      message: "Top-level 'compositional_deconstruction' is required and must be an object.",
    });
  } else {
    const cdRecord = cd as Record<string, unknown>;
    const cdKeys = Object.keys(cdRecord);
    if (cdKeys.length !== 2 || cdKeys[0] !== 'background' || cdKeys[1] !== 'elements') {
      errors.push({
        fieldId: 'field-background',
        path: 'compositional_deconstruction',
        severity: 'error',
        message: `compositional_deconstruction keys must be ['background', 'elements'] in exact order (got [${cdKeys.join(', ')}]).`,
      });
    }
    if (typeof cdRecord.background !== 'string' || !cdRecord.background.trim()) {
      errors.push({
        fieldId: 'field-background',
        path: 'compositional_deconstruction.background',
        severity: 'error',
        message:
          'compositional_deconstruction.background is required and must be a non-empty string.',
      });
    }
    if (!Array.isArray(cdRecord.elements) || cdRecord.elements.length === 0) {
      errors.push({
        fieldId: 'field-add-obj-element',
        path: 'compositional_deconstruction.elements',
        severity: 'error',
        message:
          'compositional_deconstruction.elements must contain at least 1 element (object or text).',
      });
    } else {
      elements = cdRecord.elements;
    }
  }

  if (elements.length > 18) {
    warnings.push({
      fieldId: 'field-add-obj-element',
      path: 'compositional_deconstruction.elements',
      severity: 'warning',
      message: `Scene defines ${elements.length} elements (empirical sweet spot is 5–18 elements); verify compact token budget stays below 2,048.`,
    });
  }

  elements.forEach((rawEl, idx) => {
    const oneBased = idx + 1;
    const ctx = `elements[${oneBased}]`;
    const baseFieldId = `field-element-${idx}`;
    if (!rawEl || typeof rawEl !== 'object' || Array.isArray(rawEl)) {
      errors.push({
        fieldId: `${baseFieldId}-desc`,
        path: ctx,
        severity: 'error',
        message: `${ctx}: must be an object.`,
      });
      return;
    }
    const el = rawEl as Record<string, unknown>;
    const elKeys = Object.keys(el);
    const elType = el.type;

    if (elType === 'obj') {
      errors.push(
        ...checkSubsequenceOrder(
          elKeys,
          OBJ_ELEMENT_KEY_ORDER,
          `${ctx} (obj)`,
          `${baseFieldId}-type`,
        ),
      );
    } else if (elType === 'text') {
      errors.push(
        ...checkSubsequenceOrder(
          elKeys,
          TEXT_ELEMENT_KEY_ORDER,
          `${ctx} (text)`,
          `${baseFieldId}-type`,
        ),
      );
      if (typeof el.text !== 'string' || !el.text.trim()) {
        errors.push({
          fieldId: `${baseFieldId}-text`,
          path: `${ctx}.text`,
          severity: 'error',
          message: `${ctx} (text): 'text' verbatim copy is required and must be a non-empty string.`,
        });
      }
    } else {
      errors.push({
        fieldId: `${baseFieldId}-type`,
        path: `${ctx}.type`,
        severity: 'error',
        message: `${ctx}: 'type' must be 'obj' or 'text' (got "${String(elType)}").`,
      });
    }

    if (typeof el.desc !== 'string' || !el.desc.trim()) {
      errors.push({
        fieldId: `${baseFieldId}-desc`,
        path: `${ctx}.desc`,
        severity: 'error',
        message: `${ctx}: 'desc' is required and must be a non-empty string.`,
      });
    }

    if ('bbox' in el && el.bbox !== undefined) {
      const bbox = el.bbox;
      if (
        !Array.isArray(bbox) ||
        bbox.length !== 4 ||
        !bbox.every((coord) => typeof coord === 'number' && Number.isInteger(coord))
      ) {
        errors.push({
          fieldId: `${baseFieldId}-bbox-ymin`,
          path: `${ctx}.bbox`,
          severity: 'error',
          message: `${ctx}: 'bbox' must be 4 integers [y_min, x_min, y_max, x_max] in 0..1000.`,
        });
      } else {
        const [y0, x0, y1, x1] = bbox as [number, number, number, number];
        if (!(0 <= y0 && y0 < y1 && y1 <= 1000 && 0 <= x0 && x0 < x1 && x1 <= 1000)) {
          errors.push({
            fieldId: `${baseFieldId}-bbox-ymin`,
            path: `${ctx}.bbox`,
            severity: 'error',
            message: `${ctx}: invalid bbox [${y0}, ${x0}, ${y1}, ${x1}]; require 0 <= y_min < y_max <= 1000 and 0 <= x_min < x_max <= 1000.`,
          });
        }
      }
    }

    if ('color_palette' in el && el.color_palette !== undefined) {
      errors.push(...validatePaletteArray(el.color_palette, 5, ctx, `${baseFieldId}-palette`));
    }
  });

  const compactPrompt = JSON.stringify(record);
  const prettyPrompt = JSON.stringify(record, null, 2);
  const stats = computePromptBudgetStats(compactPrompt, elements.length);
  evaluateBudgetIssues(stats, errors, warnings);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    compactPrompt,
    prettyPrompt,
    stats,
    caption: raw as IdeogramTextToImageCaption,
  };
}

function buildOrderedElement(
  draft: ElementFormDraft,
  index: number,
  fieldErrors: ValidationIssue[],
): IdeogramElement {
  const baseFieldId = `field-element-${index}`;
  let bboxTuple: IdeogramBBox | undefined;

  if (draft.bboxEnabled) {
    const y0 = parseStrictInt(draft.yMin);
    const x0 = parseStrictInt(draft.xMin);
    const y1 = parseStrictInt(draft.yMax);
    const x1 = parseStrictInt(draft.xMax);
    if (y0 === null || x0 === null || y1 === null || x1 === null) {
      const missingField =
        y0 === null ? 'ymin' : x0 === null ? 'xmin' : y1 === null ? 'ymax' : 'xmax';
      fieldErrors.push({
        fieldId: `${baseFieldId}-bbox-${missingField}`,
        path: `elements[${index + 1}].bbox`,
        severity: 'error',
        message: `Element ${index + 1}: all four bounding-box integers [y_min, x_min, y_max, x_max] are required when bounding box is enabled.`,
      });
    } else {
      bboxTuple = [y0, x0, y1, x1];
    }
  }

  const cleanedPalette = draft.colorPalette
    .map((c) => normalizeHexColor(c))
    .filter((c) => c.length > 0);

  if (draft.type === 'text') {
    const orderedText: Record<string, unknown> = { type: 'text' };
    if (bboxTuple !== undefined) orderedText.bbox = bboxTuple;
    orderedText.text = draft.text.trim();
    orderedText.desc = draft.desc.trim();
    if (cleanedPalette.length > 0) orderedText.color_palette = cleanedPalette;
    return orderedText as unknown as IdeogramElement;
  }

  const orderedObj: Record<string, unknown> = { type: 'obj' };
  if (bboxTuple !== undefined) orderedObj.bbox = bboxTuple;
  orderedObj.desc = draft.desc.trim();
  if (cleanedPalette.length > 0) orderedObj.color_palette = cleanedPalette;
  return orderedObj as unknown as IdeogramElement;
}

/**
 * Compiles an `IdeogramFormDraft` into a strictly key-ordered Ideogram 4.6 Dev JSON caption
 * and validates both the JSON caption and the generation request envelope.
 */
export function compileAndValidateFormDraft(draft: IdeogramFormDraft): PromptValidationResult {
  const preValidationErrors: ValidationIssue[] = [];
  const preValidationWarnings: ValidationIssue[] = [];

  // Validate generation envelope parameters (kept strictly outside the JSON caption)
  const width = parseStrictInt(draft.generation.width);
  const height = parseStrictInt(draft.generation.height);
  const steps = parseStrictInt(draft.generation.steps);
  const rawSeed = draft.generation.seed.trim();
  const seed = rawSeed === '' ? undefined : parseStrictInt(rawSeed);
  const numImages = parseStrictInt(draft.generation.numImages) ?? 1;
  const rawImageWeight = draft.generation.imageWeight.trim();
  const imageWeight = rawImageWeight === '' ? undefined : parseStrictInt(rawImageWeight);

  if (width === null || width < 256 || width > 4096) {
    preValidationErrors.push({
      fieldId: 'field-generation-width',
      path: 'generation.width',
      severity: 'error',
      message: 'Width must be an integer between 256 and 4096 pixels.',
    });
  }
  if (height === null || height < 256 || height > 4096) {
    preValidationErrors.push({
      fieldId: 'field-generation-height',
      path: 'generation.height',
      severity: 'error',
      message: 'Height must be an integer between 256 and 4096 pixels.',
    });
  }
  if (width !== null && height !== null && width >= 256 && height >= 256) {
    const ratio = Math.max(width / height, height / width);
    if (ratio > 6) {
      preValidationErrors.push({
        fieldId: 'field-generation-width',
        path: 'generation.aspect',
        severity: 'error',
        message: `Aspect ratio (${width}×${height}) exceeds Ideogram 4.6's 6:1 maximum ratio.`,
      });
    }
    if (width * height > 4096 * 4096) {
      preValidationErrors.push({
        fieldId: 'field-generation-width',
        path: 'generation.area',
        severity: 'error',
        message: `Total pixel area (${width}×${height}) exceeds Ideogram 4.6's 4K (4096×4096) limit.`,
      });
    }
  }
  if (steps === null || steps < 1 || steps > 48) {
    preValidationErrors.push({
      fieldId: 'field-generation-steps',
      path: 'generation.steps',
      severity: 'error',
      message:
        'Steps must be an integer between 1 and 48 (Ideogram 4.6 Dev native step count is 12).',
    });
  } else if (steps !== 12) {
    preValidationWarnings.push({
      fieldId: 'field-generation-steps',
      path: 'generation.steps',
      severity: 'warning',
      message: `Steps is set to ${steps}; Ideogram 4.6 Dev natively runs in 12 steps.`,
    });
  }
  if (
    rawSeed !== '' &&
    (seed === null || seed === undefined || seed < 0 || !Number.isSafeInteger(seed))
  ) {
    preValidationErrors.push({
      fieldId: 'field-generation-seed',
      path: 'generation.seed',
      severity: 'error',
      message: 'Seed must be a non-negative safe integer, or left blank for a random seed.',
    });
  }
  if (draft.generation.magicPrompt) {
    preValidationErrors.push({
      fieldId: 'field-generation-magic-prompt',
      path: 'generation.magic_prompt',
      severity: 'error',
      message:
        'Magic Prompt must stay off (false) for structured JSON captions so the VLM rewriter does not overwrite explicit bbox coordinates and #RRGGBB palettes.',
    });
  }
  if (numImages < 1 || numImages > 8) {
    preValidationErrors.push({
      fieldId: 'field-generation-num-images',
      path: 'generation.num_images',
      severity: 'error',
      message: 'Number of images must be between 1 and 8.',
    });
  }

  let captionPayload: IdeogramCaptionPayload;

  if (draft.operation === 'edit') {
    const mapEntries = (
      items: readonly { type: string; desc: string }[],
    ): IdeogramInstructionEntry[] =>
      items
        .filter((item) => item.desc.trim().length > 0)
        .map((item) => ({ type: item.type.trim() || 'preserve', desc: item.desc.trim() }));

    const orderedInstruction = {
      instruction_caption: {
        high_level_instruction: draft.instruction.highLevelInstruction.trim(),
        content_change_instructions: mapEntries(draft.instruction.contentChanges),
        content_that_stay_the_same: mapEntries(draft.instruction.contentPreserved),
        style_change_instructions: mapEntries(draft.instruction.styleChanges),
        style_that_stay_the_same: mapEntries(draft.instruction.stylePreserved),
      },
    } satisfies IdeogramInstructionCaptionEnvelope;
    captionPayload = orderedInstruction;

    const refCount =
      draft.attachments.referenceImages.length +
      draft.attachments.styleReferenceImages.length +
      draft.attachments.characterReferenceImages.length;
    if (refCount > 0) {
      const combinedText = [
        orderedInstruction.instruction_caption.high_level_instruction,
        ...orderedInstruction.instruction_caption.content_change_instructions.map((e) => e.desc),
        ...orderedInstruction.instruction_caption.content_that_stay_the_same.map((e) => e.desc),
      ]
        .join(' ')
        .toLowerCase();
      if (!combinedText.includes('image 1')) {
        preValidationWarnings.push({
          fieldId: 'field-high-level-instruction',
          path: 'instruction_caption',
          severity: 'warning',
          message:
            'Reference images are attached: Ideogram 4.6 edits work best when you name references by position ("image 1", "image 2", …).',
        });
      }
    }
  } else {
    // Construct strictly ordered Text-to-Image caption
    const orderedRoot: Record<string, unknown> = {
      high_level_description: draft.caption.highLevelDescription.trim(),
    };

    if (draft.caption.styleEnabled) {
      const aesthetics = draft.caption.aesthetics.trim();
      const lighting = draft.caption.lighting.trim();
      const medium = draft.caption.medium.trim();
      const palette = draft.caption.colorPalette
        .map((c) => normalizeHexColor(c))
        .filter((c) => c.length > 0);

      if (draft.caption.styleBranch === 'art_style') {
        const artStyle = draft.caption.artStyle.trim();
        const sd: Record<string, unknown> = {};
        if (aesthetics) sd.aesthetics = aesthetics;
        if (lighting) sd.lighting = lighting;
        if (medium) sd.medium = medium;
        if (artStyle) sd.art_style = artStyle;
        if (palette.length > 0) sd.color_palette = palette;
        if (Object.keys(sd).length > 0) {
          orderedRoot.style_description = sd as IdeogramArtStyleDescription;
        }
      } else {
        const photo = draft.caption.photo.trim();
        const sd: Record<string, unknown> = {};
        if (aesthetics) sd.aesthetics = aesthetics;
        if (lighting) sd.lighting = lighting;
        if (photo) sd.photo = photo;
        if (medium) sd.medium = medium;
        if (palette.length > 0) sd.color_palette = palette;
        if (Object.keys(sd).length > 0) {
          orderedRoot.style_description = sd as IdeogramPhotoStyleDescription;
        }
      }
    }

    const compiledElements = draft.caption.elements.map((el, idx) =>
      buildOrderedElement(el, idx, preValidationErrors),
    );

    orderedRoot.compositional_deconstruction = {
      background: draft.caption.background.trim(),
      elements: compiledElements,
    };

    captionPayload = orderedRoot as unknown as IdeogramTextToImageCaption;
  }

  const captionValidation = validateCaptionPayload(captionPayload);
  const allErrors = [...preValidationErrors, ...captionValidation.errors];
  const allWarnings = [...preValidationWarnings, ...captionValidation.warnings];

  const generationEnvelope: ValidatedGenerationEnvelope | undefined =
    width !== null &&
    height !== null &&
    steps !== null &&
    !draft.generation.magicPrompt &&
    (rawSeed === '' || (seed !== null && seed !== undefined && seed >= 0))
      ? {
          model: draft.generation.model.trim(),
          width,
          height,
          steps,
          ...(seed !== undefined && seed !== null ? { seed } : {}),
          magicPrompt: false,
          ...(draft.generation.megapixelTier
            ? { megapixelTier: draft.generation.megapixelTier }
            : {}),
          ...(draft.generation.snapback ? { snapback: draft.generation.snapback } : {}),
          extendedApi: {
            aspectPreset: draft.generation.aspectPreset as AspectRatioPreset,
            renderingSpeed: draft.generation.renderingSpeed,
            numImages,
            ...(draft.generation.negativePrompt.trim()
              ? { negativePrompt: draft.generation.negativePrompt.trim() }
              : {}),
            apiStyleType: draft.generation.apiStyleType,
            ...(imageWeight !== undefined && imageWeight !== null ? { imageWeight } : {}),
          },
        }
      : undefined;

  return {
    valid: allErrors.length === 0,
    errors: allErrors,
    warnings: allWarnings,
    compactPrompt: captionValidation.compactPrompt,
    prettyPrompt: captionValidation.prettyPrompt,
    stats: captionValidation.stats,
    caption: captionValidation.caption,
    generation: generationEnvelope,
  };
}
