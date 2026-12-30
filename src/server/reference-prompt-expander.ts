/**
 * Qwen4 structured JSON prompt expansion for Phase 4A `ReferenceMultiLatent` fidelity tests.
 *
 * Follows the exact `seed-merge-engine.ts` patch pattern:
 * - Parses the "input prompt" (target T2I JSON caption) into an `IdeogramFormDraft`.
 * - Calls Ollama `/api/chat` (`think: false`, `stream: true`, JSON-schema constrained `format`)
 *   to update ONLY `highLevelDescription` and the matching target element's `desc` so both
 *   explicitly bind positional `"image 1"` (and explicitly discard source background / `#808080` matte).
 * - Leaves `style_description`, `background`, element count, `type`, `bbox`, verbatim `text`,
 *   and color palettes strictly immutable.
 * - Compiles and validates via `compileAndValidateFormDraft({ ...draft, operation: 'generate' })`
 *   to guarantee strict sequential Ideogram 4.6 key ordering and compact token budget compliance.
 */
import { parseIdeogramFormData } from '../form/ideogram-form-codec.js';
import type {
  MultiRefBindingMode,
  MultiRefPromptExpandRequest,
  MultiRefPromptExpandResponse,
  ReferenceDerivationMode,
  ReferenceEntityKind,
  ReferencePromptExpandRequest,
  ReferencePromptExpandResponse,
} from '../schema/harvest-types.js';
import type { ElementFormDraft, IdeogramFormDraft } from '../schema/ideogram-types.js';
import { compileAndValidateFormDraft } from '../schema/ideogram-validator.js';
import { readNdjsonResponseLines } from './ndjson-stream.js';

export class ReferencePromptExpandError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = 'ReferencePromptExpandError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface ReferencePromptExpanderConfig {
  readonly baseUrl: string;
  readonly normalizeModel: string;
  readonly apiKey?: string;
  readonly fetchImpl?: typeof fetch;
}

const REFERENCE_EXPAND_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['highLevelDescription', 'elementPatches'],
  properties: {
    highLevelDescription: { type: 'string' },
    elementPatches: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['elementId', 'desc'],
        properties: {
          elementId: { type: 'string' },
          desc: { type: 'string' },
        },
      },
    },
  },
};

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
}

function hydrateT2iDraftFromJson(inputPromptJson: string): IdeogramFormDraft {
  try {
    const parsedJson = JSON.parse(inputPromptJson) as unknown;
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      throw new ReferencePromptExpandError(
        'Input prompt JSON must be a JSON object.',
        400,
        'invalid_input_prompt',
      );
    }
  } catch (err) {
    if (err instanceof ReferencePromptExpandError) throw err;
    throw new ReferencePromptExpandError(
      `Invalid input prompt JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      400,
      'invalid_input_prompt',
    );
  }
  const fd = new FormData();
  fd.set('operation', 'generate');
  fd.set('prompt_json', inputPromptJson);
  const parsed = parseIdeogramFormData(fd);
  return { ...parsed.draft, operation: 'generate' };
}

/**
 * Picks the element most likely representing `entityLabel` (token overlap over `obj` elements),
 * falling back to the first `obj` element or index `0`.
 */
export function selectTargetReferenceElement(
  elements: readonly ElementFormDraft[],
  entityLabel: string,
): { readonly element: ElementFormDraft; readonly index: number } | null {
  if (elements.length === 0) return null;

  const tokens = entityLabel
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 3);

  let bestIdx = -1;
  let bestScore = -1;
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    if (!el || el.type !== 'obj') continue;
    const descLower = el.desc.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (descLower.includes(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx >= 0 && elements[bestIdx]) {
    return { element: elements[bestIdx], index: bestIdx };
  }
  const firstObjIdx = elements.findIndex((el) => el.type === 'obj');
  const fallbackIdx = firstObjIdx >= 0 ? firstObjIdx : 0;
  const fallback = elements[fallbackIdx];
  return fallback ? { element: fallback, index: fallbackIdx } : null;
}

/**
 * Describes how a positional `"image N"` plate was derived and what background artifacts
 * the renderer must discard. Shared by single-ref and multi-ref prompt expansion.
 */
export function describeReferencePlateSource(params: {
  readonly slotIndex: number;
  readonly referenceMode: ReferenceDerivationMode;
  readonly entityLabel: string;
  readonly backdropHex: string;
}): string {
  const { slotIndex, referenceMode, entityLabel, backdropHex } = params;
  const imgRef = `image ${slotIndex}`;
  if (referenceMode === 'cutout') {
    return `${imgRef} is a BiRefNet background-removed cutout of "${entityLabel}" placed on a flat neutral ${backdropHex} gray matte. Explicitly instruct the renderer to discard/ignore the flat ${backdropHex} matte background and integrate the subject naturally into the target scene's background and lighting.`;
  }
  if (referenceMode === 'rerender-edit') {
    return `${imgRef} is a cleanly isolated studio rerender of "${entityLabel}" against a flat neutral ${backdropHex} studio backdrop. Explicitly instruct the renderer to discard/ignore the flat ${backdropHex} studio backdrop and relight the subject naturally to match the target scene.`;
  }
  return `${imgRef} is a raw cropped photo of "${entityLabel}" cut from a source image; it may include original background clutter, neighboring objects, and source lighting. Explicitly instruct the renderer to take ONLY "${entityLabel}" from ${imgRef} and discard the original background, props, and lighting.`;
}

export function buildReferenceExpandSystemPrompt(params: {
  readonly referenceMode: ReferenceDerivationMode;
  readonly entityKind: ReferenceEntityKind;
  readonly entityLabel: string;
  readonly targetElementId: string;
  readonly backdropHex: string;
}): string {
  const { referenceMode, entityKind, entityLabel, targetElementId, backdropHex } = params;

  const plateGuidance = describeReferencePlateSource({
    slotIndex: 1,
    referenceMode,
    entityLabel,
    backdropHex,
  });

  const entityGuidance =
    entityKind === 'costume'
      ? `Costume rule: Expand the target element "${targetElementId}" so the wearer in the target scene wears the exact garment/costume from image 1 (preserving fabric, weave, cut, seam construction, collar, closures, colors, patterns, and trim). Explicitly state NOT to keep the original wearer's face, head, hair, hands, or body from image 1.`
      : `Character rule: Expand the target element "${targetElementId}" so the subject is the exact person/character from image 1 (preserving facial identity, facial structure, eyes, nose, mouth, hair, age, and distinctive features), placed into the target scene's pose, wardrobe, and lighting.`;

  return [
    'You are an Ideogram 4.6 Dev structured JSON prompt patch editor (same format as Seed-Modifier Merge).',
    'Return ONLY a compact JSON patch object matching the provided schema: { "highLevelDescription": string, "elementPatches": [{ "elementId": string, "desc": string }] }.',
    'This is a structured JSON T2I prompt expansion — NOT an instruction_caption edit prompt.',
    `Modify ONLY "highLevelDescription" and the single target element "${targetElementId}" inside "elementPatches".`,
    'Preserve the target scene narrative, framing, pose, mood, lighting intent, and all other elements unchanged.',
    'Both "highLevelDescription" AND the patched element "desc" MUST explicitly mention "image 1" as the visual reference.',
    plateGuidance,
    entityGuidance,
    'Keep descriptions concise and grounded so the final compact JSON stays well under 6,200 characters.',
  ].join('\n');
}

async function readOllamaChatStream(response: Response): Promise<{
  readonly content: string;
  readonly model: string;
}> {
  let content = '';
  let model = '';

  await readNdjsonResponseLines(response, (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const chunk = JSON.parse(trimmed) as {
      model?: string;
      message?: { content?: string };
    };
    if (typeof chunk.model === 'string' && chunk.model) model = chunk.model;
    if (typeof chunk.message?.content === 'string') content += chunk.message.content;
  });

  return { content, model };
}

function normalizeBackdropHex(raw: string | undefined): string {
  const trimmed = (raw ?? '#808080').trim().toUpperCase();
  return /^#[0-9A-F]{6}$/.test(trimmed) ? trimmed : '#808080';
}

/**
 * Expands a target T2I JSON prompt ("input prompt") using Qwen4 so `high_level_description`
 * and the target element explicitly reference positional `"image 1"` while preserving every
 * other field, bounding box, palette, and style setting.
 */
export async function expandReferencePromptWithQwen(
  request: ReferencePromptExpandRequest,
  config: ReferencePromptExpanderConfig,
  externalSignal?: AbortSignal,
): Promise<ReferencePromptExpandResponse> {
  const startedAt = Date.now();
  const inputJson = request.inputPromptJson.trim();
  if (!inputJson) {
    throw new ReferencePromptExpandError(
      'inputPromptJson is required.',
      400,
      'missing_input_prompt',
    );
  }
  if (
    request.referenceMode !== 'raw-bbox' &&
    request.referenceMode !== 'cutout' &&
    request.referenceMode !== 'rerender-edit'
  ) {
    throw new ReferencePromptExpandError(
      `Unsupported referenceMode "${String(request.referenceMode)}".`,
      400,
      'invalid_reference_mode',
    );
  }

  const backdropHex = normalizeBackdropHex(request.backdropHex);
  const draft = hydrateT2iDraftFromJson(inputJson);
  const target = selectTargetReferenceElement(draft.caption.elements, request.entityLabel);
  if (!target) {
    throw new ReferencePromptExpandError(
      'Input prompt contains no elements to attach the image reference to.',
      400,
      'missing_elements',
    );
  }

  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (config.apiKey?.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const systemPrompt = buildReferenceExpandSystemPrompt({
    referenceMode: request.referenceMode,
    entityKind: request.entityKind,
    entityLabel: request.entityLabel,
    targetElementId: target.element.id,
    backdropHex,
  });

  const userPayload = {
    task: `Expand the input prompt so "${request.entityLabel}" (${request.entityKind}) references positional "image 1" (${request.referenceMode}).`,
    referenceMode: request.referenceMode,
    entityKind: request.entityKind,
    entityLabel: request.entityLabel,
    targetElementId: target.element.id,
    ...(request.sourceSettingSummary ? { sourceSettingSummary: request.sourceSettingSummary } : {}),
    ...(request.targetSettingSummary ? { targetSettingSummary: request.targetSettingSummary } : {}),
    inputPromptDraft: {
      highLevelDescription: draft.caption.highLevelDescription,
      styleBranch: draft.caption.styleBranch,
      lighting: draft.caption.lighting,
      background: draft.caption.background,
      elements: draft.caption.elements.map((el) => ({
        id: el.id,
        type: el.type,
        bbox: el.bboxEnabled
          ? [Number(el.yMin), Number(el.xMin), Number(el.yMax), Number(el.xMax)]
          : null,
        text: el.type === 'text' ? el.text : undefined,
        desc: el.desc,
      })),
    },
  };

  const timeoutSignal = AbortSignal.timeout(120_000);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;

  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: config.normalizeModel,
        stream: true,
        think: false,
        format: REFERENCE_EXPAND_JSON_SCHEMA,
        options: {
          num_ctx: 8192,
          num_predict: 2048,
          temperature: 0.2,
        },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(userPayload, null, 2) },
        ],
      }),
    });
  } catch (error) {
    if (externalSignal?.aborted) {
      throw new ReferencePromptExpandError(
        'Reference prompt expansion cancelled by client.',
        503,
        'client_aborted',
      );
    }
    if (timeoutSignal.aborted) {
      throw new ReferencePromptExpandError(
        'Qwen reference prompt expansion timed out after 120s.',
        503,
        'ollama_timeout',
      );
    }
    throw new ReferencePromptExpandError(
      error instanceof Error
        ? `Ollama /api/chat failed: ${error.message}`
        : 'Ollama is unreachable.',
      503,
      'ollama_unreachable',
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new ReferencePromptExpandError(
      `Ollama POST /api/chat (${config.normalizeModel}) returned HTTP ${response.status}${errText ? `: ${errText.slice(0, 160)}` : ''}`,
      503,
      'ollama_http_error',
    );
  }

  let streamResult: { readonly content: string; readonly model: string };
  try {
    streamResult = await readOllamaChatStream(response);
  } catch (error) {
    if (externalSignal?.aborted) {
      throw new ReferencePromptExpandError(
        'Reference prompt expansion cancelled by client while streaming.',
        503,
        'client_aborted',
      );
    }
    if (timeoutSignal.aborted) {
      throw new ReferencePromptExpandError(
        'Qwen reference prompt expansion timed out after 120s while streaming.',
        503,
        'ollama_timeout',
      );
    }
    throw new ReferencePromptExpandError(
      error instanceof Error
        ? `Failed to read Ollama stream: ${error.message}`
        : 'Failed to read Ollama stream.',
      502,
      'invalid_stream_chunk',
    );
  }
  let patch: {
    highLevelDescription?: unknown;
    elementPatches?: unknown;
  };
  try {
    patch = JSON.parse(stripJsonCodeFence(streamResult.content)) as {
      highLevelDescription?: unknown;
      elementPatches?: unknown;
    };
  } catch {
    throw new ReferencePromptExpandError(
      'Qwen returned invalid JSON while expanding reference prompt.',
      502,
      'invalid_llm_json',
    );
  }

  const rawHld =
    typeof patch.highLevelDescription === 'string' ? patch.highLevelDescription.trim() : '';
  const patches = Array.isArray(patch.elementPatches) ? patch.elementPatches : [];
  const exactMatch = patches.find(
    (entry): entry is { elementId: string; desc: string } =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      (entry as { elementId?: unknown }).elementId === target.element.id &&
      typeof (entry as { desc?: unknown }).desc === 'string',
  );
  const soleFallback =
    !exactMatch &&
    patches.length === 1 &&
    patches[0] &&
    typeof patches[0] === 'object' &&
    typeof (patches[0] as { desc?: unknown }).desc === 'string'
      ? (patches[0] as { desc: string })
      : undefined;
  const rawElDesc = (exactMatch ?? soleFallback)?.desc.trim() ?? '';

  if (!rawHld || !rawHld.toLowerCase().includes('image 1')) {
    throw new ReferencePromptExpandError(
      'Qwen expansion omitted positional "image 1" in highLevelDescription.',
      422,
      'missing_image_1_hld',
    );
  }
  if (!rawElDesc || !rawElDesc.toLowerCase().includes('image 1')) {
    throw new ReferencePromptExpandError(
      `Qwen expansion omitted positional "image 1" in target element "${target.element.id}".`,
      422,
      'missing_image_1_element',
    );
  }

  const updatedDraft: IdeogramFormDraft = {
    ...draft,
    operation: 'generate',
    caption: {
      ...draft.caption,
      highLevelDescription: rawHld,
      elements: draft.caption.elements.map((el, idx) =>
        idx === target.index ? { ...el, desc: rawElDesc } : el,
      ),
    },
  };

  const validation = compileAndValidateFormDraft(updatedDraft);
  if (!validation.valid || !validation.compactPrompt) {
    const firstErr = validation.errors.map((e) => `${e.path}: ${e.message}`).join('; ');
    throw new ReferencePromptExpandError(
      `Expanded reference JSON prompt failed schema validation: ${firstErr || 'invalid caption'}`,
      422,
      'invalid_expanded_prompt',
    );
  }

  return {
    expandedPromptJson: validation.compactPrompt,
    compactChars: validation.stats.compactChars,
    estimatedTokens: validation.stats.estimatedTokens,
    targetElementId: target.element.id,
    targetElementIndex: target.index,
    model: streamResult.model || config.normalizeModel,
    durationMs: Date.now() - startedAt,
    patchSummary: {
      highLevelDescriptionUpdated: rawHld !== draft.caption.highLevelDescription.trim(),
      elementPatched: rawElDesc !== target.element.desc.trim(),
    },
  };
}

export function buildMultiRefExpandSystemPrompt(params: {
  readonly bindingMode: MultiRefBindingMode;
  readonly bindings: readonly {
    readonly slotIndex: 1 | 2;
    readonly role: ReferenceEntityKind;
    readonly entityLabel: string;
    readonly targetElementId: string;
    readonly referenceMode: 'raw-bbox' | 'cutout';
    readonly backdropHex: string;
  }[];
}): string {
  const { bindingMode, bindings } = params;
  const targetElementIds = Array.from(new Set(bindings.map((b) => b.targetElementId)));

  const plateGuidance = bindings.map((b) =>
    describeReferencePlateSource({
      slotIndex: b.slotIndex,
      referenceMode: b.referenceMode,
      entityLabel: b.entityLabel,
      backdropHex: b.backdropHex,
    }),
  );

  const bindingLines = bindings.map((b) =>
    b.role === 'costume'
      ? `- image ${b.slotIndex} (COSTUME "${b.entityLabel}") binds ONLY to element "${b.targetElementId}": preserve fabric, weave, cut, collar, closures, colors, patterns, and trim. Explicitly state NOT to keep the original wearer's face, head, hair, hands, or body from image ${b.slotIndex}.`
      : `- image ${b.slotIndex} (CHARACTER "${b.entityLabel}") binds ONLY to element "${b.targetElementId}": preserve facial identity, facial structure, eyes, nose, mouth, hair, age, and distinctive features, placed into the target scene's pose and lighting.`,
  );

  const modeRule =
    bindingMode === 'same-subject'
      ? `Same-subject rule: Element "${targetElementIds[0]}" is the SINGLE person from image 1 WEARING the garment/costume from image 2. Both "highLevelDescription" AND element "${targetElementIds[0]}" must explicitly mention both "image 1" and "image 2".`
      : `Cross-subject separation rule: This scene has TWO DISTINCT people. Bind each image reference strictly to its assigned element ONLY (${bindings.map((b) => `image ${b.slotIndex} -> "${b.targetElementId}"`).join(', ')}). Explicitly keep the character from image 1 separate from the costume from image 2, and do NOT put image 1's face onto image 2's wearer or image 2's costume onto image 1's character. "highLevelDescription" must explicitly mention both "image 1" and "image 2" on their respective subjects.`;

  return [
    'You are an Ideogram 4.6 Dev structured JSON prompt patch editor (combined multi-reference mode).',
    'Return ONLY a compact JSON patch object matching the provided schema: { "highLevelDescription": string, "elementPatches": [{ "elementId": string, "desc": string }] }.',
    'This is a structured JSON T2I prompt expansion — NOT an instruction_caption edit prompt.',
    `Modify ONLY "highLevelDescription" and the target element(s) [${targetElementIds.map((id) => `"${id}"`).join(', ')}] inside "elementPatches".`,
    'Preserve the target scene narrative, framing, pose, mood, lighting intent, bounding boxes, and all other elements unchanged.',
    modeRule,
    ...bindingLines,
    ...plateGuidance,
    'Keep descriptions concise and grounded so the final compact JSON stays well under 6,200 characters.',
  ].join('\n');
}

/**
 * Expands a target T2I JSON prompt ("input prompt") via Qwen4 so `high_level_description`
 * and each target element explicitly bind positional `"image 1"` and `"image 2"` while
 * preserving sequential Ideogram 4.6 key order, bounding boxes, palettes, and style.
 */
export async function expandMultiReferencePromptWithQwen(
  request: MultiRefPromptExpandRequest,
  config: ReferencePromptExpanderConfig,
  externalSignal?: AbortSignal,
): Promise<MultiRefPromptExpandResponse> {
  const startedAt = Date.now();
  const inputJson = request.inputPromptJson.trim();
  if (!inputJson) {
    throw new ReferencePromptExpandError(
      'inputPromptJson is required.',
      400,
      'missing_input_prompt',
    );
  }
  if (request.references.length < 2) {
    throw new ReferencePromptExpandError(
      'Multi-reference prompt expansion requires at least 2 references.',
      400,
      'insufficient_references',
    );
  }

  const draft = hydrateT2iDraftFromJson(inputJson);
  const resolvedBindings = request.references.map((ref) => {
    const el = draft.caption.elements[ref.targetElementIndex];
    if (!el) {
      throw new ReferencePromptExpandError(
        `targetElementIndex ${ref.targetElementIndex} for image ${ref.slotIndex} is out of bounds.`,
        400,
        'invalid_target_element',
      );
    }
    return {
      ...ref,
      targetElementId: el.id,
      backdropHex: normalizeBackdropHex(ref.backdropHex),
    };
  });

  const requiredSlotsByElementId = new Map<string, number[]>();
  const indexByElementId = new Map<string, number>();
  for (const b of resolvedBindings) {
    const list = requiredSlotsByElementId.get(b.targetElementId) ?? [];
    list.push(b.slotIndex);
    requiredSlotsByElementId.set(b.targetElementId, list);
    indexByElementId.set(b.targetElementId, b.targetElementIndex);
  }

  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (config.apiKey?.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const systemPrompt = buildMultiRefExpandSystemPrompt({
    bindingMode: request.bindingMode,
    bindings: resolvedBindings,
  });

  const userPayload = {
    task: `Expand the input prompt (${request.bindingMode}) to bind positional references: ${resolvedBindings.map((b) => `image ${b.slotIndex} (${b.role}: "${b.entityLabel}" -> element "${b.targetElementId}")`).join('; ')}.`,
    bindingMode: request.bindingMode,
    references: resolvedBindings.map((b) => ({
      slotIndex: b.slotIndex,
      role: b.role,
      entityLabel: b.entityLabel,
      targetElementId: b.targetElementId,
      referenceMode: b.referenceMode,
      ...(b.sourceSettingSummary ? { sourceSettingSummary: b.sourceSettingSummary } : {}),
    })),
    ...(request.targetSettingSummary ? { targetSettingSummary: request.targetSettingSummary } : {}),
    inputPromptDraft: {
      highLevelDescription: draft.caption.highLevelDescription,
      styleBranch: draft.caption.styleBranch,
      lighting: draft.caption.lighting,
      background: draft.caption.background,
      elements: draft.caption.elements.map((el) => ({
        id: el.id,
        type: el.type,
        bbox: el.bboxEnabled
          ? [Number(el.yMin), Number(el.xMin), Number(el.yMax), Number(el.xMax)]
          : null,
        text: el.type === 'text' ? el.text : undefined,
        desc: el.desc,
      })),
    },
  };

  const timeoutSignal = AbortSignal.timeout(120_000);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;

  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: config.normalizeModel,
        stream: true,
        think: false,
        format: REFERENCE_EXPAND_JSON_SCHEMA,
        options: {
          num_ctx: 8192,
          num_predict: 2048,
          temperature: 0.2,
        },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(userPayload, null, 2) },
        ],
      }),
    });
  } catch (error) {
    if (externalSignal?.aborted) {
      throw new ReferencePromptExpandError(
        'Multi-reference prompt expansion cancelled by client.',
        503,
        'client_aborted',
      );
    }
    if (timeoutSignal.aborted) {
      throw new ReferencePromptExpandError(
        'Qwen multi-reference prompt expansion timed out after 120s.',
        503,
        'ollama_timeout',
      );
    }
    throw new ReferencePromptExpandError(
      error instanceof Error
        ? `Ollama /api/chat failed: ${error.message}`
        : 'Ollama is unreachable.',
      503,
      'ollama_unreachable',
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new ReferencePromptExpandError(
      `Ollama POST /api/chat (${config.normalizeModel}) returned HTTP ${response.status}${errText ? `: ${errText.slice(0, 160)}` : ''}`,
      503,
      'ollama_http_error',
    );
  }

  let streamResult: { readonly content: string; readonly model: string };
  try {
    streamResult = await readOllamaChatStream(response);
  } catch (error) {
    if (externalSignal?.aborted) {
      throw new ReferencePromptExpandError(
        'Multi-reference prompt expansion cancelled by client while streaming.',
        503,
        'client_aborted',
      );
    }
    if (timeoutSignal.aborted) {
      throw new ReferencePromptExpandError(
        'Qwen multi-reference prompt expansion timed out after 120s while streaming.',
        503,
        'ollama_timeout',
      );
    }
    throw new ReferencePromptExpandError(
      error instanceof Error
        ? `Failed to read Ollama stream: ${error.message}`
        : 'Failed to read Ollama stream.',
      502,
      'invalid_stream_chunk',
    );
  }

  let patch: {
    highLevelDescription?: unknown;
    elementPatches?: unknown;
  };
  try {
    patch = JSON.parse(stripJsonCodeFence(streamResult.content)) as {
      highLevelDescription?: unknown;
      elementPatches?: unknown;
    };
  } catch {
    throw new ReferencePromptExpandError(
      'Qwen returned invalid JSON while expanding multi-reference prompt.',
      502,
      'invalid_llm_json',
    );
  }

  const rawHld =
    typeof patch.highLevelDescription === 'string' ? patch.highLevelDescription.trim() : '';
  const hldLower = rawHld.toLowerCase();
  for (const b of resolvedBindings) {
    if (!hldLower.includes(`image ${b.slotIndex}`)) {
      throw new ReferencePromptExpandError(
        `Qwen multi-ref expansion omitted positional "image ${b.slotIndex}" in highLevelDescription.`,
        422,
        `missing_image_${b.slotIndex}_hld`,
      );
    }
  }

  const patches = Array.isArray(patch.elementPatches) ? patch.elementPatches : [];
  const patchedDescByElementId = new Map<string, string>();
  for (const entry of patches) {
    if (
      entry &&
      typeof entry === 'object' &&
      typeof (entry as { elementId?: unknown }).elementId === 'string' &&
      typeof (entry as { desc?: unknown }).desc === 'string'
    ) {
      patchedDescByElementId.set(
        (entry as { elementId: string }).elementId,
        (entry as { desc: string }).desc.trim(),
      );
    }
  }

  // Fallback for single target element when model returns exactly 1 patch with slightly altered id
  if (
    requiredSlotsByElementId.size === 1 &&
    patchedDescByElementId.size === 1 &&
    !patchedDescByElementId.has([...requiredSlotsByElementId.keys()][0] ?? '')
  ) {
    const onlyElId = [...requiredSlotsByElementId.keys()][0] ?? '';
    const onlyDesc = [...patchedDescByElementId.values()][0] ?? '';
    if (onlyElId && onlyDesc) {
      patchedDescByElementId.set(onlyElId, onlyDesc);
    }
  }

  for (const [elId, slotIndices] of requiredSlotsByElementId.entries()) {
    const desc = patchedDescByElementId.get(elId) ?? '';
    if (!desc) {
      throw new ReferencePromptExpandError(
        `Qwen multi-ref expansion omitted patch for target element "${elId}".`,
        422,
        'missing_target_element_patch',
      );
    }
    const descLower = desc.toLowerCase();
    for (const slotIdx of slotIndices) {
      if (!descLower.includes(`image ${slotIdx}`)) {
        throw new ReferencePromptExpandError(
          `Qwen multi-ref expansion omitted positional "image ${slotIdx}" in element "${elId}".`,
          422,
          `missing_image_${slotIdx}_element`,
        );
      }
    }
  }

  const updatedDraft: IdeogramFormDraft = {
    ...draft,
    operation: 'generate',
    caption: {
      ...draft.caption,
      highLevelDescription: rawHld,
      elements: draft.caption.elements.map((el) => {
        const nextDesc = patchedDescByElementId.get(el.id);
        return nextDesc && requiredSlotsByElementId.has(el.id) ? { ...el, desc: nextDesc } : el;
      }),
    },
  };

  const validation = compileAndValidateFormDraft(updatedDraft);
  if (!validation.valid || !validation.compactPrompt) {
    const firstErr = validation.errors.map((e) => `${e.path}: ${e.message}`).join('; ');
    throw new ReferencePromptExpandError(
      `Expanded multi-reference JSON prompt failed schema validation: ${firstErr || 'invalid caption'}`,
      422,
      'invalid_expanded_prompt',
    );
  }

  return {
    expandedPromptJson: validation.compactPrompt,
    compactChars: validation.stats.compactChars,
    estimatedTokens: validation.stats.estimatedTokens,
    patchedElements: [...requiredSlotsByElementId.entries()].map(([elId, boundSlots]) => ({
      targetElementId: elId,
      targetElementIndex: indexByElementId.get(elId) ?? 0,
      boundSlots: [...boundSlots].sort((a, b) => a - b),
    })),
    model: streamResult.model || config.normalizeModel,
    durationMs: Date.now() - startedAt,
  };
}
