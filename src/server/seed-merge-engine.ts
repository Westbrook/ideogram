/**
 * Pure server-side domain module for Phase 3B kind-scoped LLM seed merging.
 *
 * Isolates prompt construction, per-kind Ollama JSON Schemas, field allowlist
 * validation, default-OFF `composition` bbox suggestion filtering, structural
 * preservation checks, and `compileAndValidateFormDraft()` gating from the
 * streaming transport wrapper in `src/server/ollama-client.ts`.
 *
 * Zero browser-only globals.
 */
import type {
  ElementFormDraft,
  IdeogramBBox,
  IdeogramFormDraft,
} from '../schema/ideogram-types.js';
import { compileAndValidateFormDraft, normalizeHexColor } from '../schema/ideogram-validator.js';
import type { SuggestedBboxAdjustment } from '../state/draft-field-diff.js';

export const SEED_MERGE_KINDS = [
  'location',
  'composition',
  'time_of_day',
  'season',
  'costume',
] as const;

export type SeedMergeKind = (typeof SEED_MERGE_KINDS)[number];

export interface SeedMergeSeedInput {
  readonly id: string;
  readonly kind: SeedMergeKind;
  readonly name: string;
  readonly descriptor: string;
  readonly colorPalette?: readonly string[];
}

export interface SeedMergePreviousSeedInput {
  readonly name: string;
  readonly descriptor: string;
  readonly colorPalette?: readonly string[];
}

export interface SeedMergeRequest {
  readonly draft: IdeogramFormDraft;
  readonly seed: SeedMergeSeedInput;
  readonly mode: 'apply' | 'replace';
  readonly previousSeed?: SeedMergePreviousSeedInput;
  readonly targetElementId?: string;
  readonly allowBboxSuggestions?: boolean;
}

export interface SeedMergeElementPatch {
  readonly elementId: string;
  readonly desc?: string;
  readonly colorPalette?: readonly string[];
}

export interface SeedMergePatch {
  readonly highLevelDescription?: string;
  readonly background?: string;
  readonly lighting?: string;
  readonly colorPalette?: readonly string[];
  readonly elementPatches?: readonly SeedMergeElementPatch[];
}

export interface SeedMergeTelemetry {
  readonly requestId: string;
  readonly model: string;
  readonly ollamaLoadMs: number;
  readonly ollamaEvalMs: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly patchedFields: readonly string[];
  readonly rejectReason?: string;
}

export interface SeedMergeResponse {
  readonly mergedDraft: IdeogramFormDraft;
  readonly patch: SeedMergePatch;
  readonly suggestedBboxAdjustments?: readonly SuggestedBboxAdjustment[];
  readonly telemetry: SeedMergeTelemetry;
}

export class SeedMergeError extends Error {
  readonly statusCode: 400 | 413 | 422 | 503;
  readonly rejectReason: string;

  constructor(statusCode: 400 | 413 | 422 | 503, rejectReason: string, message: string) {
    super(message);
    this.name = 'SeedMergeError';
    this.statusCode = statusCode;
    this.rejectReason = rejectReason;
  }
}

const ALLOWED_TOP_LEVEL_KEYS: Readonly<Record<SeedMergeKind, ReadonlySet<string>>> = {
  location: new Set([
    'highLevelDescription',
    'background',
    'lighting',
    'colorPalette',
    'elementPatches',
  ]),
  time_of_day: new Set([
    'highLevelDescription',
    'background',
    'lighting',
    'colorPalette',
    'elementPatches',
  ]),
  season: new Set([
    'highLevelDescription',
    'background',
    'lighting',
    'colorPalette',
    'elementPatches',
  ]),
  composition: new Set([
    'highLevelDescription',
    'background',
    'elementPatches',
    'suggestedBboxAdjustments',
  ]),
  costume: new Set(['highLevelDescription', 'elementPatches']),
};

const ALLOWED_ELEMENT_PATCH_KEYS: Readonly<Record<SeedMergeKind, ReadonlySet<string>>> = {
  location: new Set(['elementId', 'desc']),
  time_of_day: new Set(['elementId', 'desc']),
  season: new Set(['elementId', 'desc']),
  composition: new Set(['elementId', 'desc']),
  costume: new Set(['elementId', 'desc', 'colorPalette']),
};

const SEED_MERGE_KIND_SET: ReadonlySet<string> = new Set(SEED_MERGE_KINDS);

export function isSeedMergeKind(value: unknown): value is SeedMergeKind {
  return typeof value === 'string' && SEED_MERGE_KIND_SET.has(value);
}

export function validateSeedMergeRequest(raw: unknown): SeedMergeRequest {
  if (!raw || typeof raw !== 'object') {
    throw new SeedMergeError(400, 'invalid_payload', 'Expected a JSON object body.');
  }
  const candidate = raw as Partial<SeedMergeRequest>;
  if (!candidate.draft || typeof candidate.draft !== 'object' || !candidate.draft.caption) {
    throw new SeedMergeError(400, 'missing_draft', 'Expected draft with caption object.');
  }
  if (!Array.isArray(candidate.draft.caption.elements)) {
    throw new SeedMergeError(400, 'invalid_elements', 'Expected draft.caption.elements array.');
  }
  if (!candidate.seed || typeof candidate.seed !== 'object') {
    throw new SeedMergeError(400, 'missing_seed', 'Expected seed object.');
  }
  if (typeof candidate.seed.id !== 'string' || !candidate.seed.id.trim()) {
    throw new SeedMergeError(400, 'invalid_seed_id', 'Expected non-empty seed.id.');
  }
  if (!isSeedMergeKind(candidate.seed.kind)) {
    throw new SeedMergeError(
      400,
      'invalid_seed_kind',
      `seed.kind must be one of: ${SEED_MERGE_KINDS.join(', ')}.`,
    );
  }
  if (typeof candidate.seed.name !== 'string' || !candidate.seed.name.trim()) {
    throw new SeedMergeError(400, 'invalid_seed_name', 'Expected non-empty seed.name.');
  }
  if (typeof candidate.seed.descriptor !== 'string' || !candidate.seed.descriptor.trim()) {
    throw new SeedMergeError(400, 'invalid_seed_descriptor', 'Expected non-empty seed.descriptor.');
  }
  if (candidate.mode !== 'apply' && candidate.mode !== 'replace') {
    throw new SeedMergeError(400, 'invalid_mode', "mode must be 'apply' or 'replace'.");
  }
  if (candidate.mode === 'replace') {
    if (
      !candidate.previousSeed ||
      typeof candidate.previousSeed.name !== 'string' ||
      typeof candidate.previousSeed.descriptor !== 'string' ||
      !candidate.previousSeed.descriptor.trim()
    ) {
      throw new SeedMergeError(
        400,
        'missing_previous_seed',
        "mode 'replace' requires previousSeed with non-empty descriptor.",
      );
    }
  }
  if (candidate.seed.kind === 'costume') {
    const targetId =
      typeof candidate.targetElementId === 'string' ? candidate.targetElementId.trim() : '';
    if (!targetId) {
      throw new SeedMergeError(
        400,
        'missing_target_element',
        "costume modifier mode requires targetElementId matching an existing type 'obj' element.",
      );
    }
    const targetEl = candidate.draft.caption.elements.find((el) => el.id === targetId);
    if (!targetEl || targetEl.type !== 'obj') {
      throw new SeedMergeError(
        400,
        'invalid_target_element',
        `targetElementId "${targetId}" must match an existing type 'obj' element in draft.caption.elements.`,
      );
    }
  }
  return candidate as SeedMergeRequest;
}

export function buildSeedMergeJsonSchema(
  kind: SeedMergeKind,
  allowBboxSuggestions = false,
): Record<string, unknown> {
  const elementPatchProps: Record<string, unknown> = {
    elementId: { type: 'string' },
    desc: { type: 'string' },
  };
  if (kind === 'costume') {
    elementPatchProps.colorPalette = {
      type: 'array',
      items: { type: 'string' },
      maxItems: 5,
    };
  }

  const properties: Record<string, unknown> = {
    highLevelDescription: { type: 'string' },
    elementPatches: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['elementId'],
        properties: elementPatchProps,
      },
    },
  };

  if (kind === 'location' || kind === 'time_of_day' || kind === 'season') {
    properties.background = { type: 'string' };
    properties.lighting = { type: 'string' };
    properties.colorPalette = {
      type: 'array',
      items: { type: 'string' },
      maxItems: 16,
    };
  } else if (kind === 'composition') {
    properties.background = { type: 'string' };
    if (allowBboxSuggestions) {
      properties.suggestedBboxAdjustments = {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['elementId', 'bbox', 'reason'],
          properties: {
            elementId: { type: 'string' },
            bbox: {
              type: 'array',
              items: { type: 'integer' },
              minItems: 4,
              maxItems: 4,
            },
            reason: { type: 'string' },
          },
        },
      };
    }
  }

  return {
    type: 'object',
    additionalProperties: false,
    properties,
  };
}

export interface ChatMessage {
  readonly role: 'system' | 'user';
  readonly content: string;
}

export function buildSeedMergeSystemInstructions(params: {
  readonly kind: SeedMergeKind;
  readonly targetElementId?: string;
  readonly allowBboxSuggestions?: boolean;
}): string {
  const { kind, targetElementId, allowBboxSuggestions } = params;
  const allowlist = [...ALLOWED_TOP_LEVEL_KEYS[kind]].filter(
    (k) => k !== 'suggestedBboxAdjustments' || Boolean(allowBboxSuggestions),
  );

  const kindGuidance: Readonly<Record<SeedMergeKind, string>> = {
    location:
      'Integrate the setting/location consistently across highLevelDescription, background, lighting, and affected element desc grounding/reflection cues (never leave old setting nouns behind in background on replace). Optionally update colorPalette with 3-6 cohesive uppercase #RRGGBB colors (avoid bloated palettes).',
    time_of_day:
      'Reflect temporal lighting, sky, shadows, and ambient mood consistently across highLevelDescription, background, lighting, and subtle lighting cues in affected element desc values (never leave old sky/sunlight cues behind in background on replace). Optionally update colorPalette with 3-6 cohesive uppercase #RRGGBB colors.',
    season:
      'Reflect seasonal foliage, weather, atmosphere, and surface/attire cues consistently across highLevelDescription, background, lighting, and affected element desc values. Optionally update colorPalette with 3-6 cohesive uppercase #RRGGBB colors (avoid bloated palettes).',
    composition: allowBboxSuggestions
      ? 'Refine framing, camera perspective, subject placement relationships, and pose wording in highLevelDescription, background, and element desc values. Preserve verbatim text copy on text elements. Include suggestedBboxAdjustments (integer [y_min, x_min, y_max, x_max] in 0..1000) for any element — both "obj" and "text" — whose position or scale should shift to match the new framing, and keep placement prose consistent with those adjusted coordinates.'
      : "Refine framing, camera perspective, subject placement relationships, and pose wording in highLevelDescription, background, and element desc values. Do NOT emit suggestedBboxAdjustments or coordinate edits. Keep every placement reference consistent with each element's existing bbox coordinates (never describe an element in a corner/third that contradicts its locked bbox).",
    costume: `Modify ONLY the target element "${targetElementId}" in elementPatches (desc and optional colorPalette <= 5 uppercase #RRGGBB) to wear/incorporate this costume naturally, plus an optional concise highLevelDescription summary update. Never modify any other element.`,
  };

  return [
    'You are an Ideogram 4.6 Dev structured JSON prompt patch editor.',
    'Return ONLY a compact JSON patch object matching the provided schema. Omit unchanged fields.',
    `Allowed top-level keys: ${allowlist.join(', ')}. Any other key will be rejected.`,
    'When mode is "replace", check EVERY allowed description field (especially background, lighting, and highLevelDescription) and remove ALL stale cues from previousSeed.',
    'Preserve styleBranch, element count, element IDs, element types, and verbatim text values.',
    'All hex colors must be uppercase #RRGGBB.',
    kindGuidance[kind],
  ].join('\n');
}

export function buildSeedMergeMessages(request: SeedMergeRequest): readonly ChatMessage[] {
  const { draft, seed, mode, previousSeed, targetElementId, allowBboxSuggestions } = request;

  const compactElements = draft.caption.elements.map((el) => ({
    id: el.id,
    type: el.type,
    bbox: el.bboxEnabled
      ? [Number(el.yMin), Number(el.xMin), Number(el.yMax), Number(el.xMax)]
      : null,
    text: el.type === 'text' ? el.text : undefined,
    desc: el.desc,
    colorPalette: el.colorPalette,
  }));

  const currentSnapshot = {
    highLevelDescription: draft.caption.highLevelDescription,
    styleBranch: draft.caption.styleBranch,
    lighting: draft.caption.lighting,
    colorPalette: draft.caption.colorPalette,
    background: draft.caption.background,
    elements: compactElements,
  };

  const actionLine =
    mode === 'replace' && previousSeed
      ? `REPLACE previous ${seed.kind} seed "${previousSeed.name}" (${previousSeed.descriptor}${previousSeed.colorPalette?.length ? `; palette: ${previousSeed.colorPalette.join(', ')}` : ''}) with new ${seed.kind} seed "${seed.name}" (${seed.descriptor}${seed.colorPalette?.length ? `; palette: ${seed.colorPalette.join(', ')}` : ''}). Remove stale cues from the previous seed and integrate the new seed cleanly.`
      : `APPLY ${seed.kind} seed "${seed.name}" (${seed.descriptor}${seed.colorPalette?.length ? `; palette: ${seed.colorPalette.join(', ')}` : ''}).`;

  const systemContent = buildSeedMergeSystemInstructions({
    kind: seed.kind,
    targetElementId,
    allowBboxSuggestions,
  });

  const userContent = JSON.stringify(
    {
      task: actionLine,
      kind: seed.kind,
      mode,
      ...(targetElementId ? { targetElementId } : {}),
      currentDraft: currentSnapshot,
    },
    null,
    2,
  );

  return [
    { role: 'system', content: systemContent },
    { role: 'user', content: userContent },
  ];
}

function normalizeValidatedHexArray(raw: unknown, maxItems: number, fieldName: string): string[] {
  if (!Array.isArray(raw)) {
    throw new SeedMergeError(
      422,
      'invalid_palette',
      `${fieldName} must be an array of hex colors.`,
    );
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new SeedMergeError(
        422,
        'invalid_palette_entry',
        `${fieldName} entries must be strings.`,
      );
    }
    const normalized = normalizeHexColor(item);
    if (!normalized) {
      throw new SeedMergeError(
        422,
        'invalid_hex_color',
        `Invalid hex color "${item}" in ${fieldName}.`,
      );
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  if (out.length > maxItems) {
    throw new SeedMergeError(
      422,
      'palette_limit_exceeded',
      `${fieldName} exceeds maximum of ${maxItems} colors (got ${out.length}).`,
    );
  }
  return out;
}

function validateSuggestedBboxes(
  raw: unknown,
  elementsById: ReadonlyMap<string, ElementFormDraft>,
): SuggestedBboxAdjustment[] {
  if (!Array.isArray(raw)) return [];
  const valid: SuggestedBboxAdjustment[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as { elementId?: unknown; bbox?: unknown; reason?: unknown };
    if (typeof item.elementId !== 'string') continue;
    const target = elementsById.get(item.elementId);
    // Drop invalid suggestions referencing unknown element IDs without failing the narrative patch.
    // Both `obj` and `text` elements may reposition their bbox; verbatim `text` copy stays locked.
    if (!target) continue;
    if (!Array.isArray(item.bbox) || item.bbox.length !== 4) continue;
    const coords = item.bbox.map((v) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : Number.NaN,
    );
    if (coords.some((n) => !Number.isInteger(n) || n < 0 || n > 1000)) continue;
    const [yMin, xMin, yMax, xMax] = coords as [number, number, number, number];
    if (!(yMin < yMax && xMin < xMax)) continue;
    const reason =
      typeof item.reason === 'string' && item.reason.trim()
        ? item.reason.trim()
        : 'Suggested framing adjustment';
    const bbox: IdeogramBBox = [yMin, xMin, yMax, xMax];
    valid.push({ elementId: item.elementId, bbox, reason });
  }
  return valid;
}

function extractJsonObject(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new SeedMergeError(
      422,
      'invalid_json',
      'Model did not return a valid JSON patch object.',
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SeedMergeError(422, 'invalid_json_root', 'Expected top-level JSON patch object.');
  }
  return parsed as Record<string, unknown>;
}

export interface AppliedSeedMergeResult {
  readonly mergedDraft: IdeogramFormDraft;
  readonly patch: SeedMergePatch;
  readonly suggestedBboxAdjustments?: readonly SuggestedBboxAdjustment[];
  readonly patchedFields: readonly string[];
}

export function applyAndValidateSeedMergePatch(
  request: SeedMergeRequest,
  rawPatchText: string,
): AppliedSeedMergeResult {
  const parsed = extractJsonObject(rawPatchText);
  const kind = request.seed.kind;
  const allowedTop = ALLOWED_TOP_LEVEL_KEYS[kind];
  const allowedElKeys = ALLOWED_ELEMENT_PATCH_KEYS[kind];

  for (const key of Object.keys(parsed)) {
    if (!allowedTop.has(key)) {
      throw new SeedMergeError(
        422,
        `disallowed_field:${key}`,
        `Field "${key}" is not permitted for seed kind "${kind}".`,
      );
    }
    if (key === 'suggestedBboxAdjustments' && !request.allowBboxSuggestions) {
      throw new SeedMergeError(
        422,
        'disallowed_field:suggestedBboxAdjustments',
        'suggestedBboxAdjustments is only permitted when allowBboxSuggestions is true.',
      );
    }
  }

  const nextDraft = structuredClone(request.draft);
  const elementsById = new Map(nextDraft.caption.elements.map((el) => [el.id, el]));
  const patchedFields: string[] = [];

  let highLevelDescription: string | undefined;
  let background: string | undefined;
  let lighting: string | undefined;
  let colorPalette: string[] | undefined;

  if (parsed.highLevelDescription !== undefined) {
    if (typeof parsed.highLevelDescription !== 'string' || !parsed.highLevelDescription.trim()) {
      throw new SeedMergeError(
        422,
        'invalid_field:highLevelDescription',
        'highLevelDescription must be a non-empty string.',
      );
    }
    highLevelDescription = parsed.highLevelDescription.trim();
    if (highLevelDescription !== nextDraft.caption.highLevelDescription) {
      patchedFields.push('highLevelDescription');
    }
  }

  if (parsed.background !== undefined) {
    if (typeof parsed.background !== 'string' || !parsed.background.trim()) {
      throw new SeedMergeError(
        422,
        'invalid_field:background',
        'background must be a non-empty string.',
      );
    }
    background = parsed.background.trim();
    if (background !== nextDraft.caption.background) {
      patchedFields.push('background');
    }
  }

  if (parsed.lighting !== undefined) {
    if (typeof parsed.lighting !== 'string') {
      throw new SeedMergeError(422, 'invalid_field:lighting', 'lighting must be a string.');
    }
    lighting = parsed.lighting.trim();
    if (lighting !== nextDraft.caption.lighting) {
      patchedFields.push('lighting');
    }
  }

  if (parsed.colorPalette !== undefined) {
    colorPalette = normalizeValidatedHexArray(parsed.colorPalette, 16, 'colorPalette');
    if (colorPalette.join(',') !== nextDraft.caption.colorPalette.join(',')) {
      patchedFields.push('colorPalette');
    }
  }

  const elementPatchesOut: SeedMergeElementPatch[] = [];
  const patchByElId = new Map<string, SeedMergeElementPatch>();

  if (parsed.elementPatches !== undefined) {
    if (!Array.isArray(parsed.elementPatches)) {
      throw new SeedMergeError(
        422,
        'invalid_field:elementPatches',
        'elementPatches must be an array.',
      );
    }
    for (const rawEntry of parsed.elementPatches) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        throw new SeedMergeError(
          422,
          'invalid_element_patch',
          'Each elementPatches entry must be an object.',
        );
      }
      const entry = rawEntry as Record<string, unknown>;
      for (const elKey of Object.keys(entry)) {
        if (!allowedElKeys.has(elKey)) {
          throw new SeedMergeError(
            422,
            `disallowed_field:elementPatches.${elKey}`,
            `Element patch field "${elKey}" is not permitted for seed kind "${kind}".`,
          );
        }
      }
      const elementId = typeof entry.elementId === 'string' ? entry.elementId : '';
      if (!elementId || !elementsById.has(elementId)) {
        throw new SeedMergeError(
          422,
          'unknown_element_id',
          `elementPatches references unknown elementId "${elementId}".`,
        );
      }
      if (kind === 'costume' && elementId !== request.targetElementId) {
        throw new SeedMergeError(
          422,
          'disallowed_target_element',
          `costume modifier mode may only patch targetElementId "${request.targetElementId}", got "${elementId}".`,
        );
      }

      let desc: string | undefined;
      if (entry.desc !== undefined) {
        if (typeof entry.desc !== 'string' || !entry.desc.trim()) {
          throw new SeedMergeError(
            422,
            'invalid_element_desc',
            `elementPatches[${elementId}].desc must be a non-empty string.`,
          );
        }
        desc = entry.desc.trim();
      }

      let elColors: string[] | undefined;
      if (entry.colorPalette !== undefined) {
        elColors = normalizeValidatedHexArray(
          entry.colorPalette,
          5,
          `elementPatches[${elementId}].colorPalette`,
        );
      }

      const normalizedPatch: SeedMergeElementPatch = {
        elementId,
        ...(desc !== undefined ? { desc } : {}),
        ...(elColors !== undefined ? { colorPalette: elColors } : {}),
      };
      elementPatchesOut.push(normalizedPatch);
      patchByElId.set(elementId, normalizedPatch);
    }
  }

  const nextElements = nextDraft.caption.elements.map((el) => {
    const elPatch = patchByElId.get(el.id);
    if (!elPatch) return el;
    const updatedDesc = elPatch.desc ?? el.desc;
    const updatedColors = elPatch.colorPalette ? [...elPatch.colorPalette] : el.colorPalette;
    if (updatedDesc !== el.desc) patchedFields.push(`elements[${el.id}].desc`);
    if (updatedColors.join(',') !== el.colorPalette.join(',')) {
      patchedFields.push(`elements[${el.id}].colorPalette`);
    }
    return {
      ...el,
      desc: updatedDesc,
      colorPalette: updatedColors,
    };
  });

  const mergedDraft: IdeogramFormDraft = {
    ...nextDraft,
    caption: {
      ...nextDraft.caption,
      ...(highLevelDescription !== undefined ? { highLevelDescription } : {}),
      ...(background !== undefined ? { background } : {}),
      ...(lighting !== undefined ? { lighting } : {}),
      ...(colorPalette !== undefined ? { colorPalette } : {}),
      elements: nextElements,
    },
  };

  // Structural preservation checks (styleBranch, element count, id/type/text/default bbox immutability).
  if (mergedDraft.caption.styleBranch !== request.draft.caption.styleBranch) {
    throw new SeedMergeError(422, 'style_branch_changed', 'Seed merge must preserve styleBranch.');
  }
  if (mergedDraft.caption.elements.length !== request.draft.caption.elements.length) {
    throw new SeedMergeError(
      422,
      'element_count_changed',
      'Seed merge must preserve element count.',
    );
  }
  for (let i = 0; i < request.draft.caption.elements.length; i += 1) {
    const orig = request.draft.caption.elements[i];
    const next = mergedDraft.caption.elements[i];
    if (!orig || !next) continue;
    if (
      orig.id !== next.id ||
      orig.type !== next.type ||
      orig.text !== next.text ||
      orig.bboxEnabled !== next.bboxEnabled ||
      orig.yMin !== next.yMin ||
      orig.xMin !== next.xMin ||
      orig.yMax !== next.yMax ||
      orig.xMax !== next.xMax
    ) {
      throw new SeedMergeError(
        422,
        'element_invariant_violated',
        `Seed merge violated immutable invariant on element "${orig.id}".`,
      );
    }
  }

  const validation = compileAndValidateFormDraft(mergedDraft);
  if (!validation.valid) {
    const reasonSummary = validation.errors
      .map((e) => e.message)
      .slice(0, 3)
      .join('; ');
    throw new SeedMergeError(
      422,
      'schema_validation_failed',
      `Merged draft failed Ideogram 4.6 Dev validation: ${reasonSummary}`,
    );
  }

  const suggestedBboxAdjustments =
    kind === 'composition' && request.allowBboxSuggestions
      ? validateSuggestedBboxes(parsed.suggestedBboxAdjustments, elementsById)
      : undefined;

  const patch: SeedMergePatch = {
    ...(highLevelDescription !== undefined ? { highLevelDescription } : {}),
    ...(background !== undefined ? { background } : {}),
    ...(lighting !== undefined ? { lighting } : {}),
    ...(colorPalette !== undefined ? { colorPalette } : {}),
    ...(elementPatchesOut.length > 0 ? { elementPatches: elementPatchesOut } : {}),
  };

  return {
    mergedDraft,
    patch,
    ...(suggestedBboxAdjustments && suggestedBboxAdjustments.length > 0
      ? { suggestedBboxAdjustments }
      : {}),
    patchedFields,
  };
}
