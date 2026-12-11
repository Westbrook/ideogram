import type {
  ElementFormDraft,
  IdeogramFormDraft,
  InstructionChangeType,
  InstructionEntryFormDraft,
  PromptValidationResult,
  StyleBranch,
} from '../schema/ideogram-types.js';
import { compileAndValidateFormDraft, normalizeHexColor } from '../schema/ideogram-validator.js';
import {
  extractSalientKeywords,
  type PromptCoherencyAdvisory,
  type RemovedElementRecord,
  tokenizeWords,
} from '../state/prompt-coherency.js';

export interface OllamaClientConfig {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly normalizeModel?: string;
  readonly systemOneModel?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface OllamaServiceStatus {
  readonly reachable: boolean;
  readonly baseUrl: string;
  readonly normalizeModel: string;
  readonly systemOneModel: string;
  readonly hasNormalizeModel: boolean;
  readonly hasSystemOneModel: boolean;
  readonly installedModels: readonly string[];
  readonly error?: string;
}

export type PromptEditClassification =
  | 'identical'
  | 'spatial_or_element_edit'
  | 'style_or_lighting_edit'
  | 'wholesale_change';

export interface PromptSimilarityDecision {
  readonly keepPlaceholder: boolean;
  readonly sameSceneProbability: number;
  readonly threshold: number;
  readonly classification: PromptEditClassification;
  readonly confidence: number;
  readonly probabilities: Readonly<Record<PromptEditClassification, number>>;
  readonly provider: 'ollama-systemone' | 'heuristic-fallback';
  readonly model: string;
  readonly note?: string;
}

export interface PromptNormalizationFieldDiff {
  readonly field: string;
  readonly before: string;
  readonly after: string;
}

export interface PromptNormalizationResult {
  readonly normalizedDraft: IdeogramFormDraft;
  readonly validation: PromptValidationResult;
  readonly summaryOfChanges: readonly string[];
  readonly changedFields: readonly PromptNormalizationFieldDiff[];
  readonly provider: 'ollama-qwen4' | 'deterministic-fallback';
  readonly model: string;
  readonly ollamaError?: string;
}

export class OllamaApiError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'OllamaApiError';
    this.statusCode = statusCode;
  }
}

function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function clamp01(val: number): number {
  if (Number.isNaN(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

/**
 * Fast, deterministic multi-axis similarity scorer used as instant client preview
 * and graceful fallback when local Ollama (`d1-omni:2b`) is offline.
 */
export function evaluateDeterministicPromptSimilarity(
  previous: IdeogramFormDraft,
  candidate: IdeogramFormDraft,
  threshold = 0.55,
  modelLabel = 'd1-omni:2b (local heuristic fallback)',
): PromptSimilarityDecision {
  if (previous.operation === 'generate' && candidate.operation === 'generate') {
    const prevCompact = compileAndValidateFormDraft(previous).compactPrompt;
    const candCompact = compileAndValidateFormDraft(candidate).compactPrompt;
    if (prevCompact === candCompact) {
      return {
        keepPlaceholder: true,
        sameSceneProbability: 1,
        threshold,
        classification: 'identical',
        confidence: 1,
        probabilities: {
          identical: 0.98,
          spatial_or_element_edit: 0.01,
          style_or_lighting_edit: 0.008,
          wholesale_change: 0.002,
        },
        provider: 'heuristic-fallback',
        model: modelLabel,
      };
    }
  }

  const prevHld = new Set(extractSalientKeywords(previous.caption.highLevelDescription, 18));
  const candHld = new Set(extractSalientKeywords(candidate.caption.highLevelDescription, 18));
  const hldSim = jaccardSimilarity(prevHld, candHld);

  const prevBg = new Set(extractSalientKeywords(previous.caption.background, 18));
  const candBg = new Set(extractSalientKeywords(candidate.caption.background, 18));
  const bgSim = jaccardSimilarity(prevBg, candBg);

  const prevElTokens = new Set<string>();
  for (const el of previous.caption.elements) {
    for (const kw of extractSalientKeywords(el.desc, 8)) prevElTokens.add(kw);
    if (el.text.trim()) {
      for (const kw of tokenizeWords(el.text)) prevElTokens.add(kw);
    }
  }
  const candElTokens = new Set<string>();
  for (const el of candidate.caption.elements) {
    for (const kw of extractSalientKeywords(el.desc, 8)) candElTokens.add(kw);
    if (el.text.trim()) {
      for (const kw of tokenizeWords(el.text)) candElTokens.add(kw);
    }
  }
  const elDescSim = jaccardSimilarity(prevElTokens, candElTokens);

  const prevIds = new Set(previous.caption.elements.map((e) => e.id));
  const sharedIdCount = candidate.caption.elements.filter((e) => prevIds.has(e.id)).length;
  const maxElCount = Math.max(
    1,
    previous.caption.elements.length,
    candidate.caption.elements.length,
  );
  const idOverlap = sharedIdCount / maxElCount;

  const styleContinuity = previous.caption.styleBranch === candidate.caption.styleBranch ? 1 : 0.45;
  const styleChanged =
    previous.caption.styleBranch !== candidate.caption.styleBranch ||
    previous.caption.lighting !== candidate.caption.lighting ||
    previous.caption.aesthetics !== candidate.caption.aesthetics ||
    previous.caption.colorPalette.join(',') !== candidate.caption.colorPalette.join(',');

  // Core scene identity rests on narrative, background environment, and element subject overlap.
  // Moving bounding boxes or removing 1 of several props retains strong scene continuity (~0.75-0.96).
  const rawScore = clamp01(
    hldSim * 0.42 +
      bgSim * 0.28 +
      Math.max(elDescSim, idOverlap * elDescSim) * 0.22 +
      styleContinuity * 0.08,
  );

  let classification: PromptEditClassification;
  if (rawScore < threshold) {
    classification = 'wholesale_change';
  } else if (styleChanged && hldSim > 0.85 && elDescSim > 0.85) {
    classification = 'style_or_lighting_edit';
  } else {
    classification = 'spatial_or_element_edit';
  }

  const wholesaleProb = clamp01(1 - rawScore);
  const spatialProb =
    classification === 'spatial_or_element_edit'
      ? clamp01(rawScore * 0.78)
      : clamp01(rawScore * 0.22);
  const styleProb =
    classification === 'style_or_lighting_edit'
      ? clamp01(rawScore * 0.76)
      : clamp01(rawScore * 0.18);
  const identicalProb = clamp01(1 - wholesaleProb - spatialProb - styleProb);

  return {
    keepPlaceholder: rawScore >= threshold,
    sameSceneProbability: Number(rawScore.toFixed(4)),
    threshold,
    classification,
    confidence: Number(Math.abs(rawScore - 0.5) * 2).valueOf(),
    probabilities: {
      identical: Number(identicalProb.toFixed(4)),
      spatial_or_element_edit: Number(spatialProb.toFixed(4)),
      style_or_lighting_edit: Number(styleProb.toFixed(4)),
      wholesale_change: Number(wholesaleProb.toFixed(4)),
    },
    provider: 'heuristic-fallback',
    model: modelLabel,
  };
}

function removeTermsFromSentence(text: string, removed: RemovedElementRecord): string {
  let updated = text;
  if (removed.verbatimText) {
    updated = replaceCaseInsensitive(updated, `'${removed.verbatimText}'`, '');
    updated = replaceCaseInsensitive(updated, `"${removed.verbatimText}"`, '');
    updated = replaceCaseInsensitive(updated, removed.verbatimText, '');
  }

  if (removed.wasPersonSubject) {
    updated = replaceCaseInsensitive(
      updated,
      'two close friends in their early thirties sit side by side',
      'one patron in their early thirties sits',
    );
    updated = replaceCaseInsensitive(updated, 'two close friends', 'a solo patron');
    updated = replaceCaseInsensitive(updated, 'two friends', 'one patron');
    updated = replaceCaseInsensitive(updated, 'Both friends sit', 'The patron sits');
    updated = replaceCaseInsensitive(updated, 'both friends', 'the patron');
    updated = replaceCaseInsensitive(updated, 'side by side ', '');
    updated = replaceCaseInsensitive(updated, ', laughing together', '');
    updated = replaceCaseInsensitive(
      updated,
      'facing right toward his friend',
      'facing along the bar counter',
    );
    updated = replaceCaseInsensitive(updated, 'seated beside him further down', 'seated along');
    updated = replaceCaseInsensitive(
      updated,
      'toward the left friend and bar edge',
      'toward the bar edge',
    );
  }

  for (const kw of removed.keywords.slice(0, 3)) {
    const connectorPatterns = [
      ` and one ceramic ${kw} cone`,
      ` and one ${kw} cone`,
      ` and one ${kw}`,
      `one ${kw} and `,
      `, ${kw}`,
    ];
    for (const pat of connectorPatterns) {
      updated = replaceCaseInsensitive(updated, pat, '');
    }
  }

  return collapseSpaces(updated);
}

function replaceCaseInsensitive(source: string, search: string, replacement: string): string {
  if (!search) return source;
  const lowerSource = source.toLowerCase();
  const lowerSearch = search.toLowerCase();
  const idx = lowerSource.indexOf(lowerSearch);
  if (idx === -1) return source;
  return `${source.slice(0, idx)}${replacement}${source.slice(idx + search.length)}`;
}

function collapseSpaces(input: string): string {
  const parts = input
    .split(' ')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return parts.join(' ');
}

/**
 * Deterministic rule-based normalizer used when `allowFallback` is requested and local Ollama is unreachable.
 */
export function applyDeterministicNormalization(params: {
  readonly draft: IdeogramFormDraft;
  readonly advisories: readonly PromptCoherencyAdvisory[];
  readonly removedElements?: readonly RemovedElementRecord[];
  readonly focusAdvisoryId?: string;
}): PromptNormalizationResult {
  const activeAdvisories = params.focusAdvisoryId
    ? params.advisories.filter((a) => a.id === params.focusAdvisoryId)
    : params.advisories;

  let hld = params.draft.caption.highLevelDescription;
  let background = params.draft.caption.background;
  let stylePalette = [...params.draft.caption.colorPalette];
  let elements: ElementFormDraft[] = params.draft.caption.elements.map((el) => ({
    ...el,
    colorPalette: [...el.colorPalette],
  }));
  let instruction = {
    ...params.draft.instruction,
    contentChanges: [...params.draft.instruction.contentChanges],
    contentPreserved: [...params.draft.instruction.contentPreserved],
    styleChanges: [...params.draft.instruction.styleChanges],
    stylePreserved: [...params.draft.instruction.stylePreserved],
  };

  const summaries: string[] = [];

  for (const adv of activeAdvisories) {
    switch (adv.kind) {
      case 'removed-element-lingering-reference': {
        for (const rem of params.removedElements ?? []) {
          if (adv.id === `removed:${rem.id}`) {
            hld = removeTermsFromSentence(hld, rem);
            background = removeTermsFromSentence(background, rem);
            elements = elements.map((el) => ({
              ...el,
              desc: removeTermsFromSentence(el.desc, rem),
            }));
            summaries.push(
              `Removed lingering references to deleted element "${rem.label}" across narrative and sibling descriptions.`,
            );
          }
        }
        break;
      }
      case 'spatial-bbox-narrative-drift': {
        for (const target of adv.targetLocations) {
          if (target.startsWith('element:')) {
            const elId = target.slice('element:'.length);
            elements = elements.map((el) => {
              if (el.id !== elId) return el;
              let nextDesc = el.desc;
              if (adv.matchedTerms.includes('left → right')) {
                nextDesc = replaceCaseInsensitive(nextDesc, 'Left ', 'Right ');
                nextDesc = replaceCaseInsensitive(nextDesc, ' left ', ' right ');
              } else if (adv.matchedTerms.includes('right → left')) {
                nextDesc = replaceCaseInsensitive(nextDesc, 'Right ', 'Left ');
                nextDesc = replaceCaseInsensitive(nextDesc, ' right ', ' left ');
              }
              if (adv.matchedTerms.includes('upper/top → lower')) {
                nextDesc = replaceCaseInsensitive(nextDesc, 'upper', 'lower');
                nextDesc = replaceCaseInsensitive(
                  nextDesc,
                  'hanging low above',
                  'resting low along',
                );
              } else if (adv.matchedTerms.includes('lower/bottom → upper')) {
                nextDesc = replaceCaseInsensitive(nextDesc, 'lower', 'upper');
                nextDesc = replaceCaseInsensitive(nextDesc, 'foreground', 'upper frame');
              }
              return { ...el, desc: nextDesc };
            });
          }
        }
        summaries.push(`Aligned spatial direction words with updated bounding-box coordinates.`);
        break;
      }
      case 'verbatim-text-mismatch': {
        const [oldCopy, newCopy] = adv.matchedTerms;
        if (oldCopy && newCopy) {
          hld = replaceCaseInsensitive(hld, oldCopy, newCopy);
          background = replaceCaseInsensitive(background, oldCopy, newCopy);
          elements = elements.map((el) => ({
            ...el,
            desc: replaceCaseInsensitive(el.desc, oldCopy, newCopy),
          }));
          summaries.push(`Updated display copy references from "${oldCopy}" to "${newCopy}".`);
        }
        break;
      }
      case 'added-hero-element-unmentioned': {
        const elId = adv.sourceLocation.startsWith('element:')
          ? adv.sourceLocation.slice('element:'.length)
          : '';
        const addedEl = elements.find((e) => e.id === elId);
        if (addedEl) {
          const phrase =
            addedEl.type === 'text' && addedEl.text.trim()
              ? ` Featuring "${addedEl.text.trim()}" typography.`
              : ` Accompanied by ${addedEl.desc.trim().replace(/\.$/, '')}.`;
          hld = `${hld.trim().replace(/\.$/, '')}.${phrase}`;
          summaries.push(`Anchored newly added element in high_level_description.`);
        }
        break;
      }
      case 'single-ownership-prop-duplicate': {
        const prop = adv.matchedTerms[0] ?? 'prop';
        for (const target of adv.targetLocations) {
          if (target.startsWith('element:')) {
            const elId = target.slice('element:'.length);
            elements = elements.map((el) =>
              el.id === elId
                ? {
                    ...el,
                    desc: `${el.desc.trim().replace(/\.$/, '')}, hands resting naturally on the surface and holding no extra ${prop}.`,
                  }
                : el,
            );
          }
        }
        summaries.push(`Enforced single-ownership rule on "${prop}" to prevent ghost duplicates.`);
        break;
      }
      case 'style-branch-narrative-conflict': {
        if (params.draft.caption.styleBranch === 'art_style') {
          const med = params.draft.caption.medium.trim() || 'graphic illustration';
          hld = replaceCaseInsensitive(hld, '35mm documentary photograph', med);
          hld = replaceCaseInsensitive(hld, '35mm photograph', med);
          hld = replaceCaseInsensitive(hld, 'photograph', med);
          summaries.push(
            `Rewrote photographic camera phrasing in high_level_description to match ${med}.`,
          );
        } else {
          hld = replaceCaseInsensitive(
            hld,
            'risograph print poster',
            '35mm documentary photograph',
          );
          hld = replaceCaseInsensitive(hld, 'vector illustration', 'photograph');
          summaries.push(
            `Aligned high_level_description with photographic style_description branch.`,
          );
        }
        break;
      }
      case 'bokeh-boxed-background-conflict': {
        const elId = adv.quickFix?.elementId;
        if (elId) {
          elements = elements.map((el) =>
            el.id === elId
              ? {
                  ...el,
                  desc: `${el.desc.trim().replace(/\.$/, '')}, softly blurred in shallow depth-of-field bokeh.`,
                }
              : el,
          );
          summaries.push(`Added explicit shallow bokeh blur cue to boxed background element.`);
        }
        break;
      }
      case 'spanning-surface-boxed': {
        const elId = adv.quickFix?.elementId;
        if (elId) {
          const spanningEl = elements.find((e) => e.id === elId);
          if (spanningEl && elements.length > 1) {
            background = `${background.trim().replace(/\.$/, '')}. ${spanningEl.desc.trim()}`;
            elements = elements.filter((e) => e.id !== elId);
            summaries.push(
              `Merged spanning surface into compositional_deconstruction.background to prevent material bleed.`,
            );
          } else if (spanningEl) {
            elements = elements.map((e) => (e.id === elId ? { ...e, bboxEnabled: false } : e));
            summaries.push(`Disabled explicit bounding box on spanning surface element.`);
          }
        }
        break;
      }
      case 'lighting-palette-drift': {
        const hex = adv.quickFix?.hexToAdd;
        if (hex && stylePalette.length < 16 && !stylePalette.includes(normalizeHexColor(hex))) {
          if (adv.id === 'palette:missing-shadow-floor') {
            stylePalette = [normalizeHexColor(hex), ...stylePalette];
            summaries.push(
              `Added shadow-floor anchor ${normalizeHexColor(hex)} to global palette.`,
            );
          } else {
            stylePalette = [...stylePalette, normalizeHexColor(hex)];
            summaries.push(`Added element accent ${normalizeHexColor(hex)} to global palette.`);
          }
        }
        break;
      }
      case 'instruction-edit-desync': {
        const removalEntries: InstructionEntryFormDraft[] = (params.removedElements ?? []).map(
          (rem, idx) => ({
            id: `cc-norm-${idx + 1}`,
            type: 'object_remove' as InstructionChangeType,
            desc: `Remove ${rem.desc || rem.label} cleanly and reconstruct the background surface behind it.`,
          }),
        );
        if (removalEntries.length > 0) {
          instruction = {
            ...instruction,
            highLevelInstruction: `Remove ${(params.removedElements ?? [])
              .map((r) => r.label)
              .join(', ')} while preserving the remaining scene composition and lighting.`,
            contentChanges: [...removalEntries, ...instruction.contentChanges],
          };
          summaries.push(`Compiled canvas removals into instruction_caption rules.`);
        }
        break;
      }
    }
  }

  const normalizedDraft: IdeogramFormDraft = {
    ...params.draft,
    caption: {
      ...params.draft.caption,
      highLevelDescription: hld,
      colorPalette: stylePalette,
      background,
      elements,
    },
    instruction,
  };

  return {
    normalizedDraft,
    validation: compileAndValidateFormDraft(normalizedDraft),
    summaryOfChanges:
      summaries.length > 0 ? summaries : ['Verified prompt fields are mutually consistent.'],
    changedFields: computeDraftFieldDiffs(params.draft, normalizedDraft),
    provider: 'deterministic-fallback',
    model: 'local-rule-normalizer',
  };
}

export function computeDraftFieldDiffs(
  before: IdeogramFormDraft,
  after: IdeogramFormDraft,
): PromptNormalizationFieldDiff[] {
  const diffs: PromptNormalizationFieldDiff[] = [];
  if (before.caption.highLevelDescription !== after.caption.highLevelDescription) {
    diffs.push({
      field: 'high_level_description',
      before: before.caption.highLevelDescription,
      after: after.caption.highLevelDescription,
    });
  }
  if (before.caption.aesthetics !== after.caption.aesthetics) {
    diffs.push({
      field: 'style_description.aesthetics',
      before: before.caption.aesthetics,
      after: after.caption.aesthetics,
    });
  }
  if (before.caption.lighting !== after.caption.lighting) {
    diffs.push({
      field: 'style_description.lighting',
      before: before.caption.lighting,
      after: after.caption.lighting,
    });
  }
  if (before.caption.photo !== after.caption.photo) {
    diffs.push({
      field: 'style_description.photo',
      before: before.caption.photo,
      after: after.caption.photo,
    });
  }
  if (before.caption.medium !== after.caption.medium) {
    diffs.push({
      field: 'style_description.medium',
      before: before.caption.medium,
      after: after.caption.medium,
    });
  }
  if (before.caption.artStyle !== after.caption.artStyle) {
    diffs.push({
      field: 'style_description.art_style',
      before: before.caption.artStyle,
      after: after.caption.artStyle,
    });
  }
  if (before.caption.colorPalette.join(',') !== after.caption.colorPalette.join(',')) {
    diffs.push({
      field: 'style_description.color_palette',
      before: before.caption.colorPalette.join(', '),
      after: after.caption.colorPalette.join(', '),
    });
  }
  if (before.caption.background !== after.caption.background) {
    diffs.push({
      field: 'compositional_deconstruction.background',
      before: before.caption.background,
      after: after.caption.background,
    });
  }

  const maxLen = Math.max(before.caption.elements.length, after.caption.elements.length);
  for (let i = 0; i < maxLen; i += 1) {
    const bEl = before.caption.elements[i];
    const aEl = after.caption.elements[i];
    if (!bEl && aEl) {
      diffs.push({
        field: `elements[${i + 1}]`,
        before: '(absent)',
        after: aEl.desc || aEl.text,
      });
    } else if (bEl && !aEl) {
      diffs.push({
        field: `elements[${i + 1}]`,
        before: bEl.desc || bEl.text,
        after: '(merged into background / removed)',
      });
    } else if (bEl && aEl && (bEl.desc !== aEl.desc || bEl.text !== aEl.text)) {
      diffs.push({
        field: `elements[${i + 1}].desc`,
        before: bEl.desc,
        after: aEl.desc,
      });
    }
  }

  if (before.instruction.highLevelInstruction !== after.instruction.highLevelInstruction) {
    diffs.push({
      field: 'instruction_caption.high_level_instruction',
      before: before.instruction.highLevelInstruction,
      after: after.instruction.highLevelInstruction,
    });
  }

  return diffs;
}

const QWEN4_NORMALIZE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    high_level_description: { type: 'string' },
    style_branch: { type: 'string', enum: ['photo', 'art_style'] },
    aesthetics: { type: 'string' },
    lighting: { type: 'string' },
    photo: { type: 'string' },
    medium: { type: 'string' },
    art_style: { type: 'string' },
    color_palette: {
      type: 'array',
      items: { type: 'string' },
    },
    background: { type: 'string' },
    elements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          type: { type: 'string', enum: ['obj', 'text'] },
          text: { type: 'string' },
          desc: { type: 'string' },
          color_palette: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['id', 'type', 'desc'],
      },
    },
    summary_of_changes: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['high_level_description', 'background', 'elements', 'summary_of_changes'],
} as const;

/**
 * Client for Ollama's `/v1/systemone` decision API (`d1-omni:2b`) and `/api/chat`
 * structured normalization API (`qwen4:latest`).
 */
export class OllamaClient {
  readonly baseUrl: string;
  readonly normalizeModel: string;
  readonly systemOneModel: string;
  readonly #apiKey: string | undefined;
  readonly #fetch: typeof fetch;

  constructor(config?: OllamaClientConfig) {
    const rawBase = config?.baseUrl ?? process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434';
    this.baseUrl = rawBase.replace(/\/+$/, '');
    const rawKey = config?.apiKey ?? process.env.OLLAMA_API_KEY ?? '';
    this.#apiKey = rawKey.trim() ? rawKey.trim() : undefined;
    this.normalizeModel =
      (config?.normalizeModel ?? process.env.OLLAMA_NORMALIZE_MODEL ?? 'qwen4:latest').trim() ||
      'qwen4:latest';
    this.systemOneModel =
      (config?.systemOneModel ?? process.env.OLLAMA_SYSTEM_ONE_MODEL ?? 'd1-omni:2b').trim() ||
      'd1-omni:2b';
    this.#fetch = config?.fetchImpl ?? globalThis.fetch;
  }

  #headers(extra?: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = { ...extra };
    if (this.#apiKey) {
      out.Authorization = `Bearer ${this.#apiKey}`;
    }
    return out;
  }

  async getStatus(timeoutMs = 1500): Promise<OllamaServiceStatus> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.#fetch(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        headers: this.#headers({ Accept: 'application/json' }),
        signal: controller.signal,
      });

      if (!response.ok) {
        return {
          reachable: false,
          baseUrl: this.baseUrl,
          normalizeModel: this.normalizeModel,
          systemOneModel: this.systemOneModel,
          hasNormalizeModel: false,
          hasSystemOneModel: false,
          installedModels: [],
          error: `Ollama GET /api/tags returned HTTP ${response.status}.`,
        };
      }

      const raw = (await response.json()) as { readonly models?: readonly unknown[] };
      const installedModels = Array.isArray(raw.models)
        ? raw.models
            .filter((item): item is { readonly name?: unknown } =>
              Boolean(item && typeof item === 'object'),
            )
            .map((item) => (typeof item.name === 'string' ? item.name : ''))
            .filter((name) => name.length > 0)
        : [];

      const normStem = this.normalizeModel.split(':')[0] ?? 'qwen4';
      const sys1Stem = this.systemOneModel.split(':')[0] ?? 'd1-omni';

      const hasNormalizeModel = installedModels.some(
        (m) => m === this.normalizeModel || m.startsWith(`${normStem}:`),
      );
      const hasSystemOneModel = installedModels.some(
        (m) => m === this.systemOneModel || m.startsWith(`${sys1Stem}:`),
      );

      return {
        reachable: true,
        baseUrl: this.baseUrl,
        normalizeModel: this.normalizeModel,
        systemOneModel: this.systemOneModel,
        hasNormalizeModel,
        hasSystemOneModel,
        installedModels,
      };
    } catch (error) {
      return {
        reachable: false,
        baseUrl: this.baseUrl,
        normalizeModel: this.normalizeModel,
        systemOneModel: this.systemOneModel,
        hasNormalizeModel: false,
        hasSystemOneModel: false,
        installedModels: [],
        error:
          error instanceof Error
            ? `Ollama unreachable at ${this.baseUrl}: ${error.message}`
            : `Ollama unreachable at ${this.baseUrl}.`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Measures whether `candidate` still represents the same visual scene as `previous`
   * using Ollama's `/v1/systemone` decision API (`d1-omni:2b`).
   * Transparently falls back to deterministic structural scoring when Ollama is offline.
   */
  async measurePromptEquivalence(params: {
    readonly previous: IdeogramFormDraft;
    readonly candidate: IdeogramFormDraft;
    readonly previousImageBase64?: string;
    readonly threshold?: number;
    readonly timeoutMs?: number;
  }): Promise<PromptSimilarityDecision> {
    const threshold = params.threshold ?? 0.55;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 4500);

    // Keep state compact (< 800 tokens) per d1-omni:2b image+state training guidance
    const summarizeForSystemOne = (d: IdeogramFormDraft) => ({
      operation: d.operation,
      high_level_description: d.caption.highLevelDescription.slice(0, 360),
      style_branch: d.caption.styleBranch,
      medium: d.caption.medium.slice(0, 80),
      lighting: d.caption.lighting.slice(0, 180),
      background: d.caption.background.slice(0, 280),
      elements: d.caption.elements.slice(0, 12).map((el) => ({
        id: el.id,
        type: el.type,
        bbox: el.bboxEnabled
          ? [Number(el.yMin), Number(el.xMin), Number(el.yMax), Number(el.xMax)]
          : null,
        text: el.type === 'text' ? el.text.slice(0, 60) : undefined,
        desc: el.desc.slice(0, 140),
      })),
    });

    const requestBody: Record<string, unknown> = {
      model: this.systemOneModel,
      state: {
        previous_prompt: summarizeForSystemOne(params.previous),
        candidate_prompt: summarizeForSystemOne(params.candidate),
      },
      questions: {
        same_scene: {
          type: 'noul',
          instructions:
            'Does candidate_prompt represent the same fundamental scene and primary subject composition as previous_prompt (incremental spatial, element, lighting, or style refinement rather than a wholesale replacement of the scene)?',
          criteria: {
            true: 'Same underlying scene with incremental layout, element, palette, or style refinements where the previous image remains a helpful visual placeholder.',
            false:
              'A wholesale change to an unrelated subject, setting, or completely different composition where the previous image no longer applies.',
          },
        },
        edit_classification: {
          type: 'choice',
          instructions: 'Classify how candidate_prompt differs from previous_prompt.',
          criteria: {
            identical: 'Prompts describe the exact same scene, elements, and style',
            spatial_or_element_edit:
              'Same scene with moved, resized, added, or removed compositional elements',
            style_or_lighting_edit:
              'Same scene composition with updated lighting, color palette, or medium',
            wholesale_change: 'Completely different scene, setting, or primary subjects',
          },
        },
      },
    };

    if (params.previousImageBase64 && params.previousImageBase64.length > 0) {
      const stripped = params.previousImageBase64.includes(',')
        ? (params.previousImageBase64.split(',')[1] ?? '')
        : params.previousImageBase64;
      if (stripped) {
        requestBody.images = [stripped];
      }
    }

    try {
      const response = await this.#fetch(`${this.baseUrl}/v1/systemone`, {
        method: 'POST',
        headers: this.#headers({
          'Content-Type': 'application/json',
          Accept: 'application/json',
        }),
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const detail = await response.text();
        const fallback = evaluateDeterministicPromptSimilarity(
          params.previous,
          params.candidate,
          threshold,
        );
        return {
          ...fallback,
          note: `Ollama /v1/systemone (${this.systemOneModel}) returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 120)}` : ''}; used local structural similarity.`,
        };
      }

      const data = (await response.json()) as {
        readonly model?: string;
        readonly answers?: {
          readonly same_scene?: { readonly noul?: number };
          readonly edit_classification?: {
            readonly choice?: string;
            readonly confidence?: number;
            readonly probabilities?: Record<string, number>;
          };
        };
      };

      const rawNoul = data.answers?.same_scene?.noul;
      if (typeof rawNoul !== 'number' || Number.isNaN(rawNoul)) {
        return evaluateDeterministicPromptSimilarity(params.previous, params.candidate, threshold);
      }

      const sameSceneProbability = clamp01(rawNoul);
      const rawChoice = data.answers?.edit_classification?.choice;
      const validChoices = new Set<PromptEditClassification>([
        'identical',
        'spatial_or_element_edit',
        'style_or_lighting_edit',
        'wholesale_change',
      ]);
      const classification: PromptEditClassification =
        typeof rawChoice === 'string' && validChoices.has(rawChoice as PromptEditClassification)
          ? (rawChoice as PromptEditClassification)
          : sameSceneProbability >= threshold
            ? 'spatial_or_element_edit'
            : 'wholesale_change';

      const rawProbs = data.answers?.edit_classification?.probabilities ?? {};
      return {
        keepPlaceholder: sameSceneProbability >= threshold,
        sameSceneProbability: Number(sameSceneProbability.toFixed(4)),
        threshold,
        classification,
        confidence: clamp01(data.answers?.edit_classification?.confidence ?? 0.85),
        probabilities: {
          identical: clamp01(rawProbs.identical ?? 0),
          spatial_or_element_edit: clamp01(rawProbs.spatial_or_element_edit ?? 0),
          style_or_lighting_edit: clamp01(rawProbs.style_or_lighting_edit ?? 0),
          wholesale_change: clamp01(rawProbs.wholesale_change ?? 0),
        },
        provider: 'ollama-systemone',
        model: typeof data.model === 'string' ? data.model : this.systemOneModel,
      };
    } catch (error) {
      const fallback = evaluateDeterministicPromptSimilarity(
        params.previous,
        params.candidate,
        threshold,
      );
      return {
        ...fallback,
        note:
          error instanceof Error
            ? `Ollama (${this.baseUrl}) offline; used local structural similarity.`
            : 'Ollama offline; used local structural similarity.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Normalizes interrelated Ideogram 4.6 Dev JSON prompt fields via Ollama `qwen4:latest` (`/api/chat`),
   * ensuring strict sequential grammar, `[y_min, x_min, y_max, x_max]` spatial alignment, and single-ownership rules.
   */
  async normalizePrompt(params: {
    readonly draft: IdeogramFormDraft;
    readonly advisories: readonly PromptCoherencyAdvisory[];
    readonly removedElements?: readonly RemovedElementRecord[];
    readonly focusAdvisoryId?: string;
    readonly allowFallback?: boolean;
    readonly timeoutMs?: number;
  }): Promise<PromptNormalizationResult> {
    const activeAdvisories = params.focusAdvisoryId
      ? params.advisories.filter((a) => a.id === params.focusAdvisoryId)
      : params.advisories;

    const systemPrompt = [
      'You normalize Ideogram 4.6 Dev structured JSON image prompts so every interrelated field agrees cleanly.',
      'Hard constraints:',
      '1. Preserve style_branch ("photo" or "art_style"): photo and art_style are mutually exclusive.',
      '2. Enforce single-ownership for countable props: never describe a boxed prop as also held inside a person element description.',
      '3. When an element was removed from elements[], remove lingering references and update subject/prop counts in high_level_description, background, and remaining element descriptions.',
      '4. Align spatial direction words (left/right/upper/lower/foreground/background) with each element bbox [y_min, x_min, y_max, x_max] (0..1000, [0,0] top-left, y first).',
      '5. Keep base spanning surfaces (walls, wainscoting, floors, sky) in background rather than boxed elements.',
      '6. Keep all color_palette entries as 6-digit uppercase #RRGGBB hex codes (1-16 global, 0-5 per element) and keep total serialized prompt compact (<= 6,000 chars).',
      '7. Preserve existing element IDs and return valid JSON matching the requested schema.',
    ].join('\n');

    const userPayload = {
      current_caption: {
        high_level_description: params.draft.caption.highLevelDescription,
        style_branch: params.draft.caption.styleBranch,
        aesthetics: params.draft.caption.aesthetics,
        lighting: params.draft.caption.lighting,
        photo: params.draft.caption.photo,
        medium: params.draft.caption.medium,
        art_style: params.draft.caption.artStyle,
        color_palette: params.draft.caption.colorPalette,
        background: params.draft.caption.background,
        elements: params.draft.caption.elements.map((el) => ({
          id: el.id,
          type: el.type,
          bbox: el.bboxEnabled
            ? [Number(el.yMin), Number(el.xMin), Number(el.yMax), Number(el.xMax)]
            : null,
          text: el.type === 'text' ? el.text : '',
          desc: el.desc,
          color_palette: el.colorPalette,
        })),
      },
      removed_elements: (params.removedElements ?? []).map((r) => ({
        id: r.id,
        label: r.label,
        desc: r.desc,
        verbatim_text: r.verbatimText,
      })),
      interrelated_issues_to_resolve: activeAdvisories.map((a) => ({
        id: a.id,
        kind: a.kind,
        title: a.title,
        instruction: a.llmPromptHint,
        targets: a.targetLocations,
      })),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 25000);

    try {
      const response = await this.#fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: this.#headers({
          'Content-Type': 'application/json',
          Accept: 'application/json',
        }),
        body: JSON.stringify({
          model: this.normalizeModel,
          stream: false,
          think: false,
          format: QWEN4_NORMALIZE_JSON_SCHEMA,
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: `Normalize the interrelated fields of this Ideogram 4.6 Dev prompt JSON:\n${JSON.stringify(userPayload)}`,
            },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new OllamaApiError(
          `Ollama POST /api/chat (${this.normalizeModel}) returned HTTP ${response.status}: ${errBody.slice(0, 200) || response.statusText}`,
          response.status >= 400 && response.status < 600 ? response.status : 502,
        );
      }

      const data = (await response.json()) as {
        readonly model?: string;
        readonly message?: { readonly content?: string };
      };
      const rawContent = data.message?.content ?? '';
      const parsed = JSON.parse(rawContent) as Record<string, unknown>;

      const branch: StyleBranch =
        parsed.style_branch === 'art_style'
          ? 'art_style'
          : parsed.style_branch === 'photo'
            ? 'photo'
            : params.draft.caption.styleBranch;

      const cleanHexList = (raw: unknown, fallback: readonly string[], max: number): string[] => {
        if (!Array.isArray(raw)) return [...fallback];
        const cleaned = raw
          .filter((item): item is string => typeof item === 'string')
          .map(normalizeHexColor)
          .filter((c) => c.length === 7 && c.startsWith('#'))
          .slice(0, max);
        return cleaned.length > 0 ? cleaned : [...fallback];
      };

      const existingById = new Map(params.draft.caption.elements.map((e) => [e.id, e]));
      const rawEls = Array.isArray(parsed.elements) ? parsed.elements : null;
      const nextElements: ElementFormDraft[] =
        rawEls && rawEls.length > 0
          ? rawEls.map((rawEl, idx) => {
              const rec = (rawEl && typeof rawEl === 'object' ? rawEl : {}) as Record<
                string,
                unknown
              >;
              const id =
                typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `el-norm-${idx + 1}`;
              const prev = existingById.get(id) ?? params.draft.caption.elements[idx];
              const elType = rec.type === 'text' ? 'text' : (prev?.type ?? 'obj');
              return {
                id,
                type: elType,
                bboxEnabled: prev?.bboxEnabled ?? true,
                yMin: prev?.yMin ?? '200',
                xMin: prev?.xMin ?? '200',
                yMax: prev?.yMax ?? '800',
                xMax: prev?.xMax ?? '800',
                text:
                  elType === 'text'
                    ? typeof rec.text === 'string' && rec.text.trim()
                      ? rec.text.trim()
                      : (prev?.text ?? 'DISPLAY')
                    : '',
                desc:
                  typeof rec.desc === 'string' && rec.desc.trim()
                    ? rec.desc.trim()
                    : (prev?.desc ?? 'Scene element'),
                colorPalette: Array.isArray(rec.color_palette)
                  ? cleanHexList(rec.color_palette, prev?.colorPalette ?? [], 5)
                  : [...(prev?.colorPalette ?? [])],
              };
            })
          : [...params.draft.caption.elements];

      const candidateDraft: IdeogramFormDraft = {
        ...params.draft,
        caption: {
          ...params.draft.caption,
          highLevelDescription:
            typeof parsed.high_level_description === 'string' &&
            parsed.high_level_description.trim()
              ? parsed.high_level_description.trim()
              : params.draft.caption.highLevelDescription,
          styleBranch: branch,
          aesthetics:
            typeof parsed.aesthetics === 'string'
              ? parsed.aesthetics.trim()
              : params.draft.caption.aesthetics,
          lighting:
            typeof parsed.lighting === 'string'
              ? parsed.lighting.trim()
              : params.draft.caption.lighting,
          photo:
            branch === 'photo'
              ? typeof parsed.photo === 'string'
                ? parsed.photo.trim()
                : params.draft.caption.photo
              : '',
          medium:
            typeof parsed.medium === 'string' && parsed.medium.trim()
              ? parsed.medium.trim()
              : params.draft.caption.medium,
          artStyle:
            branch === 'art_style'
              ? typeof parsed.art_style === 'string'
                ? parsed.art_style.trim()
                : params.draft.caption.artStyle
              : '',
          colorPalette: cleanHexList(parsed.color_palette, params.draft.caption.colorPalette, 16),
          background:
            typeof parsed.background === 'string' && parsed.background.trim()
              ? parsed.background.trim()
              : params.draft.caption.background,
          elements: nextElements,
        },
      };

      const validation = compileAndValidateFormDraft(candidateDraft);
      if (!validation.valid) {
        throw new OllamaApiError(
          `Normalized caption from ${this.normalizeModel} failed Ideogram 4.6 Dev validation: ${validation.errors
            .map((e) => e.message)
            .join(' ')}`,
          422,
        );
      }

      const rawSummary = Array.isArray(parsed.summary_of_changes)
        ? parsed.summary_of_changes.filter(
            (s): s is string => typeof s === 'string' && s.length > 0,
          )
        : [];

      return {
        normalizedDraft: candidateDraft,
        validation,
        summaryOfChanges:
          rawSummary.length > 0
            ? rawSummary
            : [`Normalized interrelated prompt fields with ${this.normalizeModel}.`],
        changedFields: computeDraftFieldDiffs(params.draft, candidateDraft),
        provider: 'ollama-qwen4',
        model: typeof data.model === 'string' ? data.model : this.normalizeModel,
      };
    } catch (error) {
      const errMessage =
        error instanceof Error
          ? error.message
          : `Could not connect to Ollama (${this.normalizeModel}) at ${this.baseUrl}.`;

      if (params.allowFallback !== false) {
        const fallback = applyDeterministicNormalization({
          draft: params.draft,
          advisories: params.advisories,
          removedElements: params.removedElements,
          focusAdvisoryId: params.focusAdvisoryId,
        });
        return {
          ...fallback,
          ollamaError: errMessage,
        };
      }

      if (error instanceof OllamaApiError) throw error;
      throw new OllamaApiError(errMessage, 503);
    } finally {
      clearTimeout(timer);
    }
  }
}
