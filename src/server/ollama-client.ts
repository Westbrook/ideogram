import {
  ASPECT_RATIO_PRESETS,
  type AspectRatioPreset,
  type ElementFormDraft,
  type ElementTypographyStyle,
  type IdeogramBBox,
  type IdeogramFormDraft,
  type InstructionChangeType,
  type InstructionEntryFormDraft,
  type PromptValidationResult,
  type StyleBranch,
  type ValidationIssue,
} from '../schema/ideogram-types.js';
import { compileAndValidateFormDraft, normalizeHexColor } from '../schema/ideogram-validator.js';
import { computeNextUnoccupiedBBox, describeBBoxRegion } from '../state/canvas-workflow-helpers.js';
import {
  computeDraftFieldDiffs,
  type PromptNormalizationFieldDiff,
} from '../state/draft-field-diff.js';
import {
  extractSalientKeywords,
  type PromptCoherencyAdvisory,
  parseElementBBox,
  type RemovedElementRecord,
  tokenizeWords,
} from '../state/prompt-coherency.js';
import {
  buildDeterministicTypographyDescription,
  TYPOGRAPHY_FONT_OPTIONS,
  TYPOGRAPHY_SPACING_OPTIONS,
  TYPOGRAPHY_TREATMENT_OPTIONS,
} from '../state/typography-helpers.js';
import { readNdjsonResponseLines } from './ndjson-stream.js';
import {
  applyAndValidateSeedMergePatch,
  buildSeedMergeJsonSchema,
  buildSeedMergeMessages,
  buildSeedMergeSystemInstructions,
  SeedMergeError,
  type SeedMergePreviousSeedInput,
  type SeedMergeRequest,
  type SeedMergeResponse,
  type SeedMergeSeedInput,
} from './seed-merge-engine.js';

export {
  SeedMergeError,
  type SeedMergeRequest,
  type SeedMergeResponse,
  type SeedMergeTelemetry,
} from './seed-merge-engine.js';
export { computeDraftFieldDiffs, type PromptNormalizationFieldDiff };

export const SEED_MERGE_JUDGE_OUTPUT_KEYS = [
  'seed_applied_descriptions',
  'seed_applied_elements',
  'seed_applied_bboxes',
  'seed_prompting_applied',
] as const;

export const SEED_MERGE_JUDGE_CRITIQUE_KEYS = [
  'seed_prompting_quality',
  'seed_prompting_alterations',
  'seed_prompting_alterations_descriptions',
  'seed_prompting_alterations_bboxes',
] as const;

export type SeedMergeJudgeQuestionId =
  | (typeof SEED_MERGE_JUDGE_OUTPUT_KEYS)[number]
  | (typeof SEED_MERGE_JUDGE_CRITIQUE_KEYS)[number];

export interface SeedMergeJudgeRequest {
  readonly seed: SeedMergeSeedInput;
  readonly mode: 'apply' | 'replace';
  readonly previousSeed?: SeedMergePreviousSeedInput;
  readonly targetElementId?: string;
  readonly allowBboxSuggestions?: boolean;
  readonly inputPrompt: string;
  readonly outputPrompt: string;
  readonly systemPrompt?: string;
}

export interface SeedMergeJudgeResult {
  readonly available: boolean;
  readonly model: string;
  readonly scores: Partial<Record<SeedMergeJudgeQuestionId, number>>;
  readonly durationMs: number;
  readonly note?: string;
}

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

export interface PromptNormalizationResult {
  readonly normalizedDraft: IdeogramFormDraft;
  readonly validation: PromptValidationResult;
  readonly summaryOfChanges: readonly string[];
  readonly changedFields: readonly PromptNormalizationFieldDiff[];
  readonly provider: 'ollama-qwen4' | 'deterministic-fallback';
  readonly model: string;
  readonly ollamaError?: string;
}

export interface ValidationIssueResolutionResult {
  readonly resolvedDraft: IdeogramFormDraft;
  readonly validation: PromptValidationResult;
  readonly summaryOfChanges: readonly string[];
  readonly provider: 'ollama-qwen4' | 'deterministic-fallback';
  readonly model: string;
  readonly ollamaError?: string;
}

export interface PromptExpansionResult {
  readonly expandedDraft: IdeogramFormDraft;
  readonly validation: PromptValidationResult;
  readonly summaryOfChanges: readonly string[];
  readonly provider: 'ollama-qwen4' | 'deterministic-fallback';
  readonly model: string;
  readonly ollamaError?: string;
}

export interface MagicElementPayload {
  readonly type: 'obj' | 'text';
  readonly bbox: IdeogramBBox;
  readonly text: string;
  readonly desc: string;
  readonly colorPalette: readonly string[];
}

export interface MagicElementResult {
  readonly element: MagicElementPayload;
  readonly rationale: string;
  readonly provider: 'ollama-qwen4' | 'deterministic-fallback';
  readonly model: string;
  readonly ollamaError?: string;
}

export interface TypographyPromptSyncResult {
  readonly elementId: string;
  readonly desc: string;
  readonly summary: string;
  readonly provider: 'ollama-qwen4' | 'deterministic-fallback';
  readonly model: string;
  readonly ollamaError?: string;
}

export interface ArtboardRemixSource {
  readonly id: string;
  readonly title: string;
  readonly draft: IdeogramFormDraft;
}

export interface ArtboardRemixResult {
  readonly remixedDraft: IdeogramFormDraft;
  readonly suggestedTitle: string;
  readonly summaryOfChanges: readonly string[];
  readonly validation: PromptValidationResult;
  readonly provider: 'ollama-qwen4' | 'deterministic-fallback';
  readonly model: string;
  readonly ollamaError?: string;
}

export interface ArtboardSearchCandidate {
  readonly id: string;
  readonly title: string;
  readonly draft: IdeogramFormDraft;
  readonly tags?: readonly string[];
}

export interface ArtboardSearchMatchResult {
  readonly artboardId: string;
  readonly score: number;
  readonly matched: boolean;
  readonly reason: string;
  readonly matchedTerms: readonly string[];
}

export interface ArtboardSearchResponse {
  readonly query: string;
  readonly matches: readonly ArtboardSearchMatchResult[];
  readonly provider: 'ollama-systemone' | 'heuristic-fallback';
  readonly model: string;
  readonly note?: string;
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

  /**
   * Resolves one or all Ideogram 4.6 Dev blocking validation errors using `qwen4:latest`
   * by expanding the user's existing prompt context rather than overwriting it.
   */
  async resolveValidationIssues(params: {
    readonly draft: IdeogramFormDraft;
    readonly issuePaths?: readonly string[];
    readonly allowFallback?: boolean;
    readonly timeoutMs?: number;
  }): Promise<ValidationIssueResolutionResult> {
    const initialValidation = compileAndValidateFormDraft(params.draft);
    const targetedErrors: readonly ValidationIssue[] =
      params.issuePaths && params.issuePaths.length > 0
        ? initialValidation.errors.filter(
            (err) =>
              params.issuePaths?.includes(err.path) || params.issuePaths?.includes(err.fieldId),
          )
        : initialValidation.errors;

    if (targetedErrors.length === 0) {
      return {
        resolvedDraft: params.draft,
        validation: initialValidation,
        summaryOfChanges: ['Prompt already satisfies the selected Ideogram 4.6 Dev requirements.'],
        provider: 'deterministic-fallback',
        model: this.normalizeModel,
      };
    }

    const systemPrompt = [
      'You expand and repair Ideogram 4.6 Dev structured JSON prompts to fix blocking validation errors.',
      'Hard rules:',
      '1. Preserve every valid user-written phrase and expand from the existing narrative/style/elements rather than inventing unrelated subjects.',
      '2. Only modify fields needed to resolve the listed validation issues (e.g. create positioned elements[] from high_level_description, derive background, fix invalid bboxes to integers 0 <= y_min < y_max <= 1000 and 0 <= x_min < x_max <= 1000, fix invalid #RRGGBB hexes, fill missing text copy, or shorten text if > 2048 tokens).',
      '3. photo and art_style are mutually exclusive; honor the existing style_branch.',
      '4. Every element bbox must be 4 integers [y_min, x_min, y_max, x_max] with y first.',
      '5. Keep all color_palette entries as 6-digit uppercase #RRGGBB strings (1-16 global, 1-5 per element).',
      '6. Return strictly valid JSON matching the provided schema.',
    ].join('\n');

    const userPayload = {
      operation: params.draft.operation,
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
      current_instruction:
        params.draft.operation === 'edit' ? params.draft.instruction.highLevelInstruction : '',
      issues_to_resolve: targetedErrors.map((e) => ({
        path: e.path,
        field_id: e.fieldId,
        message: e.message,
      })),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 28000);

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
          format: QWEN4_EXPAND_OR_RESOLVE_JSON_SCHEMA,
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: `Resolve these Ideogram 4.6 Dev validation issues by expanding the user's current prompt:\n${JSON.stringify(userPayload)}`,
            },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new OllamaApiError(
          `Ollama POST /api/chat (${this.normalizeModel}) returned HTTP ${response.status}: ${errBody.slice(0, 180) || response.statusText}`,
          response.status >= 400 && response.status < 600 ? response.status : 502,
        );
      }

      const data = (await response.json()) as {
        readonly model?: string;
        readonly message?: { readonly content?: string };
      };
      const parsed = JSON.parse(data.message?.content ?? '{}') as Record<string, unknown>;
      const merged = mergeLlmCaptionIntoDraft(params.draft, parsed, targetedErrors);
      const patched = patchDeterministicEnvelopeIssues(merged, targetedErrors);
      const validation = compileAndValidateFormDraft(patched);

      // If any targeted issue still remains, finish it deterministically so the user isn't blocked
      const finalDraft = targetedErrors.some((t) =>
        validation.errors.some((e) => e.path === t.path),
      )
        ? applyDeterministicIssueResolution({
            draft: patched,
            issuePaths: targetedErrors.map((t) => t.path),
          }).resolvedDraft
        : patched;

      const finalValidation = compileAndValidateFormDraft(finalDraft);
      const rawSummary = Array.isArray(parsed.summary_of_changes)
        ? parsed.summary_of_changes.filter(
            (s): s is string => typeof s === 'string' && s.trim().length > 0,
          )
        : [];

      return {
        resolvedDraft: finalDraft,
        validation: finalValidation,
        summaryOfChanges:
          rawSummary.length > 0
            ? rawSummary
            : [
                `Resolved ${targetedErrors.length} Ideogram validation issue${targetedErrors.length === 1 ? '' : 's'} via ${this.normalizeModel}.`,
              ],
        provider: 'ollama-qwen4',
        model: typeof data.model === 'string' ? data.model : this.normalizeModel,
      };
    } catch (error) {
      const errMessage =
        error instanceof Error
          ? error.message
          : `Could not connect to Ollama (${this.normalizeModel}) at ${this.baseUrl}.`;

      if (params.allowFallback !== false) {
        const fallback = applyDeterministicIssueResolution({
          draft: params.draft,
          issuePaths: params.issuePaths,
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

  /**
   * Expands a short natural-language prompt (`Start from Prompt`) into a complete,
   * strictly ordered Ideogram 4.6 Dev structured JSON draft with positioned elements.
   */
  async expandPromptToDraft(params: {
    readonly prompt: string;
    readonly aspectPreset?: AspectRatioPreset;
    readonly styleBranch?: StyleBranch;
    readonly model?: string;
    readonly steps?: string;
    readonly seed?: string;
    readonly allowFallback?: boolean;
    readonly timeoutMs?: number;
  }): Promise<PromptExpansionResult> {
    const cleanPrompt = params.prompt.trim();
    const baseDraft = buildDeterministicExpandedDraft(params).expandedDraft;

    const systemPrompt = [
      'You expand a short creative idea into a complete Ideogram 4.6 Dev structured JSON composition.',
      'Hard rules:',
      '1. Honor the requested style_branch ("photo" or "art_style"); photo and art_style are mutually exclusive.',
      '2. Write a rich 1-2 sentence high_level_description locking one physical 3D camera viewpoint, setting, and exact subject counts.',
      '3. Write background describing base environment, ground, walls, sky, and ambient depth (never box spanning floors/walls as elements).',
      '4. Create 2 to 4 well-composed elements with non-overlapping integer bboxes [y_min, x_min, y_max, x_max] (0..1000, y first), vivid tactile descriptions, and 2-3 #RRGGBB colors each.',
      '5. Provide 5-6 uppercase 6-digit #RRGGBB hexes in color_palette spanning dark shadow floor to highlight.',
      '6. Keep serialized JSON well under 5,500 chars and return valid JSON matching the schema.',
    ].join('\n');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 28000);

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
          format: QWEN4_EXPAND_OR_RESOLVE_JSON_SCHEMA,
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: JSON.stringify({
                user_idea: cleanPrompt,
                style_branch: params.styleBranch ?? 'photo',
                aspect_ratio: params.aspectPreset ?? '1:1',
              }),
            },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new OllamaApiError(
          `Ollama POST /api/chat (${this.normalizeModel}) returned HTTP ${response.status}: ${errBody.slice(0, 180) || response.statusText}`,
          response.status >= 400 && response.status < 600 ? response.status : 502,
        );
      }

      const data = (await response.json()) as {
        readonly model?: string;
        readonly message?: { readonly content?: string };
      };
      const parsed = JSON.parse(data.message?.content ?? '{}') as Record<string, unknown>;
      const merged = mergeLlmCaptionIntoDraft(baseDraft, parsed, null);
      const validation = compileAndValidateFormDraft(merged);

      const finalDraft = validation.valid
        ? merged
        : applyDeterministicIssueResolution({ draft: merged }).resolvedDraft;
      const finalValidation = compileAndValidateFormDraft(finalDraft);

      return {
        expandedDraft: finalDraft,
        validation: finalValidation,
        summaryOfChanges: [
          `Expanded "${cleanPrompt.slice(0, 60)}${cleanPrompt.length > 60 ? '…' : ''}" into ${finalDraft.caption.elements.length} positioned canvas elements via ${this.normalizeModel}.`,
        ],
        provider: 'ollama-qwen4',
        model: typeof data.model === 'string' ? data.model : this.normalizeModel,
      };
    } catch (error) {
      const errMessage =
        error instanceof Error
          ? error.message
          : `Could not connect to Ollama (${this.normalizeModel}) at ${this.baseUrl}.`;

      if (params.allowFallback !== false) {
        const fallback = buildDeterministicExpandedDraft(params);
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

  /**
   * Generates a single Magic Item (`obj`) or Magic Text (`text`) element via `qwen4:latest`.
   * If `bbox` is omitted (1-click action), the LLM derives both size/position (`bbox`) and prompt properties;
   * if `bbox` is provided (dragged on canvas), the LLM locks that geometry and derives spatial-aware prompt properties.
   */
  async generateMagicElement(params: {
    readonly draft: IdeogramFormDraft;
    readonly kind: 'obj' | 'text';
    readonly idea?: string;
    readonly bbox?: IdeogramBBox;
    readonly allowFallback?: boolean;
    readonly timeoutMs?: number;
  }): Promise<MagicElementResult> {
    const lockedBBox = params.bbox ? clampValidBBox(params.bbox) : undefined;
    const zoneHint = lockedBBox ? describeBBoxRegion(lockedBBox) : 'open unoccupied area';

    const systemPrompt = [
      'You design a single Ideogram 4.6 Dev compositional element (type "obj" or "text") that fits seamlessly into an existing scene.',
      'Hard rules:',
      '1. Match the existing scene narrative, background, style, and color palette.',
      '2. Enforce single-ownership: do not duplicate subjects already listed in existing_elements.',
      '3. bbox must be 4 integers [y_min, x_min, y_max, x_max] with 0 <= y_min < y_max <= 1000 and 0 <= x_min < x_max <= 1000 (y first).',
      '4. If locked_bbox is provided, return that exact bbox and describe how the element naturally inhabits that zone.',
      '5. If locked_bbox is null, choose a natural size and position avoiding existing_elements bboxes.',
      '6. If kind is "text", include a crisp, short verbatim "text" string (2-4 words) AND rich typographic styling in "desc".',
      '7. Include 2-3 uppercase 6-digit #RRGGBB hex codes in color_palette harmonized with the scene.',
    ].join('\n');

    const userPayload = {
      kind: params.kind,
      user_idea: params.idea?.trim() ?? '',
      locked_bbox: lockedBBox ?? null,
      spatial_zone: zoneHint,
      scene: {
        high_level_description: params.draft.caption.highLevelDescription,
        background: params.draft.caption.background,
        style_branch: params.draft.caption.styleBranch,
        lighting: params.draft.caption.lighting,
        color_palette: params.draft.caption.colorPalette,
        existing_elements: params.draft.caption.elements.map((el) => ({
          type: el.type,
          bbox: el.bboxEnabled
            ? [Number(el.yMin), Number(el.xMin), Number(el.yMax), Number(el.xMax)]
            : null,
          text: el.text,
          desc: el.desc,
        })),
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 20000);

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
          format: QWEN4_MAGIC_ELEMENT_JSON_SCHEMA,
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: `Design one Ideogram 4.6 Dev ${params.kind} element for this canvas:\n${JSON.stringify(userPayload)}`,
            },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new OllamaApiError(
          `Ollama POST /api/chat (${this.normalizeModel}) returned HTTP ${response.status}: ${errBody.slice(0, 180) || response.statusText}`,
          response.status >= 400 && response.status < 600 ? response.status : 502,
        );
      }

      const data = (await response.json()) as {
        readonly model?: string;
        readonly message?: { readonly content?: string };
      };
      const parsed = JSON.parse(data.message?.content ?? '{}') as Record<string, unknown>;
      const fallbackEl = buildDeterministicMagicElement(params).element;
      const derivedBBox = lockedBBox ?? parseLlmBBox(parsed.bbox) ?? fallbackEl.bbox;
      const desc =
        typeof parsed.desc === 'string' && parsed.desc.trim().length > 0
          ? parsed.desc.trim()
          : fallbackEl.desc;
      const text =
        params.kind === 'text'
          ? typeof parsed.text === 'string' && parsed.text.trim().length > 0
            ? parsed.text.trim()
            : fallbackEl.text
          : '';
      const palette = cleanHexArray(parsed.color_palette, fallbackEl.colorPalette, 5);

      return {
        element: {
          type: params.kind,
          bbox: derivedBBox,
          text,
          desc,
          colorPalette: palette,
        },
        rationale:
          typeof parsed.rationale === 'string' && parsed.rationale.trim().length > 0
            ? parsed.rationale.trim()
            : `Placed ${params.kind === 'text' ? 'typography' : 'subject'} in ${describeBBoxRegion(derivedBBox)} via ${this.normalizeModel}.`,
        provider: 'ollama-qwen4',
        model: typeof data.model === 'string' ? data.model : this.normalizeModel,
      };
    } catch (error) {
      const errMessage =
        error instanceof Error
          ? error.message
          : `Could not connect to Ollama (${this.normalizeModel}) at ${this.baseUrl}.`;

      if (params.allowFallback !== false) {
        const fallback = buildDeterministicMagicElement(params);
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

  /**
   * Translates visual typography controls (font family, font size, bold/italic/caps/underline,
   * alignment, tracking, treatment, color, and bbox placement) into crisp natural-language
   * Ideogram 4.6 Dev typography prompting for `element.desc` via Ollama (`qwen4:latest`),
   * with immediate deterministic fallback when Ollama is unreachable.
   */
  async syncTypographyToPrompt(params: {
    readonly draft: IdeogramFormDraft;
    readonly elementId: string;
    readonly text: string;
    readonly existingDesc: string;
    readonly typography: ElementTypographyStyle;
    readonly bbox: IdeogramBBox | null;
    readonly colorHex?: string | null;
    readonly allowFallback?: boolean;
    readonly timeoutMs?: number;
  }): Promise<TypographyPromptSyncResult> {
    const fontOpt =
      TYPOGRAPHY_FONT_OPTIONS.find((f) => f.id === params.typography.fontFamily) ??
      TYPOGRAPHY_FONT_OPTIONS[0];
    const treatOpt =
      TYPOGRAPHY_TREATMENT_OPTIONS.find((t) => t.id === params.typography.treatment) ??
      TYPOGRAPHY_TREATMENT_OPTIONS[0];
    const spacingOpt =
      TYPOGRAPHY_SPACING_OPTIONS.find((s) => s.id === params.typography.letterSpacing) ??
      TYPOGRAPHY_SPACING_OPTIONS[1];

    const fallbackDesc = buildDeterministicTypographyDescription({
      text: params.text,
      existingDesc: params.existingDesc,
      typography: params.typography,
      bbox: params.bbox,
      colorHex: params.colorHex,
    });
    const fallbackSummary = `Synced ${fontOpt?.label ?? params.typography.fontFamily} (${params.typography.fontSize}u${params.typography.bold ? ' bold' : ''}${params.typography.italic ? ' italic' : ''}, ${params.typography.align})`;

    const systemPrompt = [
      'You are an Ideogram 4.6 Dev typography prompt specialist.',
      'Convert visual typography controls into a concise, vivid 1-2 sentence natural-language `desc` for a `type: "text"` element.',
      'Hard rules:',
      '1. Reflect EVERY active typography control faithfully: font family style, visual scale, bold/regular weight, italic slant, all-caps/case, underline, horizontal/vertical alignment, letter spacing, surface finish/treatment, and primary hex color if given.',
      '2. Preserve any scene-specific surface context from existing_desc (e.g. printed on poster paper, mounted on brick wall, painted on wooden sign) while replacing outdated font/weight/alignment/treatment cues.',
      '3. Keep the output concise (under 280 characters) and strictly descriptive — never output JSON or CSS syntax inside `desc`.',
    ].join('\n');

    const userPayload = {
      verbatim_text: params.text,
      existing_desc: params.existingDesc,
      bbox: params.bbox,
      spatial_zone: params.bbox ? describeBBoxRegion(params.bbox) : 'unboxed',
      color_hex: params.colorHex ? normalizeHexColor(params.colorHex) : null,
      typography_controls: {
        font_family: fontOpt?.label ?? params.typography.fontFamily,
        font_phrase: fontOpt?.promptPhrase ?? '',
        font_size_units_of_1000: params.typography.fontSize,
        bold: params.typography.bold,
        italic: params.typography.italic,
        uppercase: params.typography.uppercase,
        underline: params.typography.underline,
        align: params.typography.align,
        vertical_align: params.typography.verticalAlign,
        letter_spacing: spacingOpt?.promptPhrase ?? params.typography.letterSpacing,
        surface_treatment: treatOpt?.promptPhrase ?? params.typography.treatment,
      },
      scene_context: {
        high_level_description: params.draft.caption.highLevelDescription.slice(0, 260),
        style_branch: params.draft.caption.styleBranch,
        medium: params.draft.caption.medium,
        lighting: params.draft.caption.lighting.slice(0, 140),
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 12000);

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
          format: QWEN4_TYPOGRAPHY_SYNC_JSON_SCHEMA,
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: `Rewrite this text element's Ideogram 4.6 Dev visual description to match the typography controls:\n${JSON.stringify(userPayload)}`,
            },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new OllamaApiError(
          `Ollama POST /api/chat (${this.normalizeModel}) returned HTTP ${response.status}: ${errBody.slice(0, 180) || response.statusText}`,
          response.status >= 400 && response.status < 600 ? response.status : 502,
        );
      }

      const data = (await response.json()) as {
        readonly model?: string;
        readonly message?: { readonly content?: string };
      };
      const parsed = JSON.parse(data.message?.content ?? '{}') as Record<string, unknown>;
      const desc =
        typeof parsed.desc === 'string' && parsed.desc.trim().length >= 8
          ? parsed.desc.trim()
          : fallbackDesc;
      const summary =
        typeof parsed.summary === 'string' && parsed.summary.trim().length > 0
          ? parsed.summary.trim()
          : fallbackSummary;

      return {
        elementId: params.elementId,
        desc,
        summary,
        provider: 'ollama-qwen4',
        model: typeof data.model === 'string' ? data.model : this.normalizeModel,
      };
    } catch (error) {
      const errMessage =
        error instanceof Error
          ? error.message
          : `Could not connect to Ollama (${this.normalizeModel}) at ${this.baseUrl}.`;

      if (params.allowFallback !== false) {
        return {
          elementId: params.elementId,
          desc: fallbackDesc,
          summary: `${fallbackSummary} (deterministic fallback)`,
          provider: 'deterministic-fallback',
          model: 'deterministic-typography-sync',
          ollamaError: errMessage,
        };
      }
      if (error instanceof OllamaApiError) throw error;
      throw new OllamaApiError(errMessage, 503);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Remixes 1 or more source artboards into a brand-new normalized artboard layout
   * using Ollama (`qwen4:latest`), keeping all source subjects/text/style intact while
   * re-composing bounding boxes and updating spatial narrative wording coherently.
   */
  async remixArtboards(params: {
    readonly artboards: readonly ArtboardRemixSource[];
    readonly remixDirection?: string;
    readonly model?: string;
    readonly allowFallback?: boolean;
    readonly timeoutMs?: number;
  }): Promise<ArtboardRemixResult> {
    const fallback = buildDeterministicRemixedArtboard({
      artboards: params.artboards,
      remixDirection: params.remixDirection,
    });
    if (params.artboards.length === 0) return fallback;

    const targetModel = params.model?.trim() || this.normalizeModel;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 28000);

    const primary = params.artboards[0];
    if (!primary) return fallback;
    const mergedSourceElements = collectMergedRemixElements(params.artboards);
    const systemPrompt = [
      'You are an Ideogram 4.6 Dev art director remixing existing artboard(s) into a fresh spatial composition.',
      'KEEP EVERY SINGLE element from the source artboard(s) — preserve every verbatim text string, subject identity, material, and color palette.',
      'MOVE and RESIZE the [y_min, x_min, y_max, x_max] bounding boxes (integers in 0..1000, y_min < y_max, x_min < x_max) into a genuinely new, well-balanced, non-overlapping composition (e.g., flipped horizontal hierarchy, dramatic foreground/background scale contrast, or editorial framing).',
      'NORMALIZE high_level_description and every element desc so directional words (left, right, upper, lower, foreground, centered) accurately match the new bounding boxes.',
      'Return strict JSON matching the schema. Never invent generation keys like width/height/steps inside the caption.',
    ].join('\n');

    const userPayload = {
      remix_direction:
        params.remixDirection?.trim() ||
        'Re-compose the spatial layout with fresh framing, scale contrast, and balanced negative space while preserving all subjects, text, and style.',
      source_artboards: params.artboards.map((ab) => ({
        title: ab.title,
        high_level_description: ab.draft.caption.highLevelDescription,
        style_branch: ab.draft.caption.styleBranch,
        aesthetics: ab.draft.caption.aesthetics,
        lighting: ab.draft.caption.lighting,
        background: ab.draft.caption.background,
        color_palette: ab.draft.caption.colorPalette,
      })),
      elements_to_keep_and_recompose: mergedSourceElements.map((el) => ({
        id: el.id,
        type: el.type,
        bbox: parseElementBBox(el) ?? [200, 200, 750, 750],
        text: el.type === 'text' ? el.text : '',
        desc: el.desc,
        color_palette: el.colorPalette,
      })),
    };

    try {
      const response = await this.#fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: this.#headers({
          'Content-Type': 'application/json',
          Accept: 'application/json',
        }),
        body: JSON.stringify({
          model: targetModel,
          stream: false,
          think: false,
          format: QWEN4_ARTBOARD_REMIX_JSON_SCHEMA,
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: `Create a spatially remixed composition preserving all items:\n${JSON.stringify(userPayload)}`,
            },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new OllamaApiError(
          `Ollama POST /api/chat (${targetModel}) returned HTTP ${response.status}: ${errBody.slice(0, 180) || response.statusText}`,
          response.status >= 400 && response.status < 600 ? response.status : 502,
        );
      }

      const data = (await response.json()) as {
        readonly model?: string;
        readonly message?: { readonly content?: string };
      };
      const parsed = JSON.parse(data.message?.content ?? '{}') as Record<string, unknown>;
      const rawElements = Array.isArray(parsed.elements) ? parsed.elements : [];
      if (rawElements.length < mergedSourceElements.length) {
        // Guarantee all original elements are preserved
        return {
          ...fallback,
          ollamaError:
            'LLM omitted elements during remix; used layout-preserving deterministic remix.',
        };
      }

      const remixedElements: ElementFormDraft[] = mergedSourceElements.map((orig, idx) => {
        const cand = (rawElements[idx] ?? {}) as Record<string, unknown>;
        const rawBBox = Array.isArray(cand.bbox) && cand.bbox.length === 4 ? cand.bbox : null;
        const clampedBBox = rawBBox
          ? clampValidBBox([
              Number(rawBBox[0]),
              Number(rawBBox[1]),
              Number(rawBBox[2]),
              Number(rawBBox[3]),
            ])
          : (parseElementBBox(fallback.remixedDraft.caption.elements[idx] ?? orig) ?? [
              160, 160, 740, 740,
            ]);
        return {
          ...structuredClone(orig),
          id: `el-remix-${idx + 1}`,
          bboxEnabled: true,
          yMin: String(clampedBBox[0]),
          xMin: String(clampedBBox[1]),
          yMax: String(clampedBBox[2]),
          xMax: String(clampedBBox[3]),
          text: orig.type === 'text' ? orig.text : '',
          desc:
            typeof cand.desc === 'string' && cand.desc.trim().length >= 8
              ? cand.desc.trim()
              : orig.desc,
        };
      });

      const mergedPalette = Array.from(
        new Set(
          params.artboards.flatMap((a) => a.draft.caption.colorPalette.map(normalizeHexColor)),
        ),
      ).slice(0, 16);

      const remixedDraft: IdeogramFormDraft = {
        ...structuredClone(primary.draft),
        operation: 'generate',
        generation: {
          ...primary.draft.generation,
          seed: '',
        },
        caption: {
          ...primary.draft.caption,
          highLevelDescription:
            typeof parsed.high_level_description === 'string' &&
            parsed.high_level_description.trim().length >= 16
              ? parsed.high_level_description.trim()
              : fallback.remixedDraft.caption.highLevelDescription,
          background:
            typeof parsed.background === 'string' && parsed.background.trim().length >= 12
              ? parsed.background.trim()
              : primary.draft.caption.background,
          colorPalette:
            mergedPalette.length > 0 ? mergedPalette : primary.draft.caption.colorPalette,
          elements: remixedElements,
        },
      };

      const validation = compileAndValidateFormDraft(remixedDraft);
      if (!validation.valid) {
        return {
          ...fallback,
          ollamaError: 'LLM remix failed schema validation; used normalized deterministic remix.',
        };
      }

      const suggestedTitle =
        typeof parsed.suggested_title === 'string' && parsed.suggested_title.trim().length > 0
          ? parsed.suggested_title.trim().slice(0, 56)
          : fallback.suggestedTitle;
      const summary = Array.isArray(parsed.summary_of_changes)
        ? parsed.summary_of_changes.filter(
            (s): s is string => typeof s === 'string' && s.trim().length > 0,
          )
        : fallback.summaryOfChanges;

      return {
        remixedDraft,
        suggestedTitle,
        summaryOfChanges: summary.length > 0 ? summary : fallback.summaryOfChanges,
        validation,
        provider: 'ollama-qwen4',
        model: typeof data.model === 'string' ? data.model : targetModel,
      };
    } catch (error) {
      const errMessage =
        error instanceof Error
          ? error.message
          : `Could not connect to Ollama (${targetModel}) at ${this.baseUrl}.`;
      if (params.allowFallback !== false) {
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

  /**
   * Semantic artboard search powered by Ollama's `/v1/systemone` API (`d1-omni:2b`).
   * Transparently falls back to multi-field deterministic scoring when Ollama is offline.
   */
  async searchArtboardsSystemOne(params: {
    readonly query: string;
    readonly artboards: readonly ArtboardSearchCandidate[];
    readonly threshold?: number;
    readonly timeoutMs?: number;
  }): Promise<ArtboardSearchResponse> {
    const cleanQuery = params.query.trim();
    const threshold = params.threshold ?? 0.45;
    if (!cleanQuery || params.artboards.length === 0) {
      return {
        query: cleanQuery,
        matches: [],
        provider: 'heuristic-fallback',
        model: `${this.systemOneModel} (idle)`,
      };
    }

    const fallback = evaluateDeterministicArtboardSearch(
      cleanQuery,
      params.artboards,
      threshold,
      `${this.systemOneModel} (local semantic fallback)`,
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 5500);

    try {
      // Score artboards via `/v1/systemone` in parallel (bounded per-request timeout)
      const scored = await Promise.all(
        params.artboards.map(async (ab): Promise<ArtboardSearchMatchResult | null> => {
          const fallbackEntry = fallback.matches.find((m) => m.artboardId === ab.id);
          const statePayload = {
            search_query: cleanQuery,
            artboard: {
              title: ab.title,
              tags: ab.tags ?? [],
              high_level_description: ab.draft.caption.highLevelDescription.slice(0, 320),
              style_branch: ab.draft.caption.styleBranch,
              aesthetics: ab.draft.caption.aesthetics.slice(0, 120),
              lighting: ab.draft.caption.lighting.slice(0, 120),
              background: ab.draft.caption.background.slice(0, 200),
              colors: ab.draft.caption.colorPalette.slice(0, 8),
              elements: ab.draft.caption.elements.slice(0, 10).map((el) => ({
                type: el.type,
                text: el.type === 'text' ? el.text.slice(0, 60) : undefined,
                desc: el.desc.slice(0, 120),
              })),
            },
          };

          const response = await this.#fetch(`${this.baseUrl}/v1/systemone`, {
            method: 'POST',
            headers: this.#headers({
              'Content-Type': 'application/json',
              Accept: 'application/json',
            }),
            body: JSON.stringify({
              model: this.systemOneModel,
              state: statePayload,
              questions: {
                matches_query: {
                  type: 'noul',
                  instructions:
                    'Does this artboard prompt match the user search_query in subject, typography, style, mood, color palette, or composition?',
                  criteria: {
                    true: 'Artboard strongly or moderately relates to search_query.',
                    false: 'Artboard is unrelated to search_query.',
                  },
                },
              },
            }),
            signal: controller.signal,
          });

          if (!response.ok) return null;
          const data = (await response.json()) as {
            readonly answers?: { readonly matches_query?: { readonly noul?: number } };
          };
          const noul = data.answers?.matches_query?.noul;
          if (typeof noul !== 'number' || !Number.isFinite(noul)) return null;
          const clampedScore = Math.max(0, Math.min(1, Number(noul.toFixed(4))));
          return {
            artboardId: ab.id,
            score: clampedScore,
            matched: clampedScore >= threshold,
            reason:
              fallbackEntry && fallbackEntry.matchedTerms.length > 0
                ? `Matches ${fallbackEntry.matchedTerms.slice(0, 3).join(', ')}`
                : clampedScore >= threshold
                  ? 'Semantic match via System 1'
                  : 'Low relevance',
            matchedTerms: fallbackEntry?.matchedTerms ?? [],
          };
        }),
      );

      if (scored.some((item) => item === null)) {
        return {
          ...fallback,
          note: `Ollama /v1/systemone (${this.systemOneModel}) partially unavailable; used local semantic search.`,
        };
      }

      const matches = (scored as ArtboardSearchMatchResult[]).sort((a, b) => b.score - a.score);
      return {
        query: cleanQuery,
        matches,
        provider: 'ollama-systemone',
        model: this.systemOneModel,
      };
    } catch {
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Streams a kind-scoped JSON patch from Ollama `/api/chat` (`allowFallback: false`).
   * Plumbs `request.signal` through NDJSON reading so client disconnects release the GPU lease promptly.
   */
  async mergeSeed(
    request: SeedMergeRequest,
    externalSignal?: AbortSignal,
  ): Promise<SeedMergeResponse> {
    const requestId = `sm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const timeoutSignal = AbortSignal.timeout(45_000);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;

    const status = await this.getStatus(1500);
    if (!status.reachable) {
      throw new SeedMergeError(
        503,
        'ollama_unreachable',
        status.error ?? `Ollama is unreachable at ${this.baseUrl}.`,
      );
    }
    if (!status.hasNormalizeModel) {
      throw new SeedMergeError(
        503,
        'model_missing',
        `Required model "${this.normalizeModel}" is not installed in local Ollama.`,
      );
    }

    const formatSchema = buildSeedMergeJsonSchema(
      request.seed.kind,
      Boolean(request.allowBboxSuggestions),
    );
    const messages = buildSeedMergeMessages(request);

    let response: Response;
    try {
      response = await this.#fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: this.#headers({ 'Content-Type': 'application/json' }),
        signal,
        body: JSON.stringify({
          model: this.normalizeModel,
          stream: true,
          think: false,
          format: formatSchema,
          options: {
            num_ctx: 8192,
            num_predict: 2048,
            temperature: 0.2,
          },
          messages,
        }),
      });
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new SeedMergeError(503, 'client_aborted', 'Seed merge cancelled by client.');
      }
      if (timeoutSignal.aborted) {
        throw new SeedMergeError(503, 'ollama_timeout', 'Seed merge timed out after 45s.');
      }
      throw new SeedMergeError(
        503,
        'ollama_unreachable',
        error instanceof Error ? error.message : 'Failed to connect to Ollama.',
      );
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new SeedMergeError(
        503,
        'ollama_http_error',
        `Ollama POST /api/chat (${this.normalizeModel}) returned HTTP ${response.status}: ${errBody.slice(0, 200) || response.statusText}`,
      );
    }

    let rawContent = '';
    let modelName = this.normalizeModel;
    let loadDurationNs = 0;
    let evalDurationNs = 0;
    let promptTokens = 0;
    let completionTokens = 0;

    try {
      await readNdjsonResponseLines(response, (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const chunk = JSON.parse(trimmed) as {
          model?: string;
          message?: { content?: string };
          load_duration?: number;
          eval_duration?: number;
          prompt_eval_count?: number;
          eval_count?: number;
        };
        if (typeof chunk.model === 'string') modelName = chunk.model;
        if (typeof chunk.message?.content === 'string') rawContent += chunk.message.content;
        if (typeof chunk.load_duration === 'number') loadDurationNs = chunk.load_duration;
        if (typeof chunk.eval_duration === 'number') evalDurationNs = chunk.eval_duration;
        if (typeof chunk.prompt_eval_count === 'number') promptTokens = chunk.prompt_eval_count;
        if (typeof chunk.eval_count === 'number') completionTokens = chunk.eval_count;
      });
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new SeedMergeError(503, 'client_aborted', 'Seed merge cancelled by client.');
      }
      if (timeoutSignal.aborted) {
        throw new SeedMergeError(503, 'ollama_timeout', 'Seed merge timed out after 45s.');
      }
      throw new SeedMergeError(
        422,
        'invalid_stream_chunk',
        error instanceof Error ? error.message : 'Failed to parse Ollama stream response.',
      );
    }

    const applied = applyAndValidateSeedMergePatch(request, rawContent);
    return {
      mergedDraft: applied.mergedDraft,
      patch: applied.patch,
      ...(applied.suggestedBboxAdjustments
        ? { suggestedBboxAdjustments: applied.suggestedBboxAdjustments }
        : {}),
      telemetry: {
        requestId,
        model: modelName,
        ollamaLoadMs: Math.round(loadDurationNs / 1_000_000),
        ollamaEvalMs: Math.round(evalDurationNs / 1_000_000),
        promptTokens,
        completionTokens,
        patchedFields: applied.patchedFields,
      },
    };
  }

  /**
   * Grades a completed seed-modifier merge trial via Ollama System 1 (`/v1/systemone`,
   * `d1-omni:2b`) in two compact question batches:
   * 1) Output adherence (`seed_applied_descriptions`, `seed_applied_elements`,
   *    `seed_applied_bboxes`, `seed_prompting_applied`).
   * 2) Meta-prompt critique (`seed_prompting_quality`, `seed_prompting_alterations`,
   *    `seed_prompting_alterations_descriptions`, `seed_prompting_alterations_bboxes`).
   *
   * Returns `{ available: false }` cleanly if Ollama or `d1-omni:2b` is unreachable so
   * callers can fall back to deterministic scoring without aborting the eval run.
   */
  async judgeSeedMerge(
    request: SeedMergeJudgeRequest,
    externalSignal?: AbortSignal,
  ): Promise<SeedMergeJudgeResult> {
    const startedAt = Date.now();
    const status = await this.getStatus(1500);
    if (!status.reachable || !status.hasSystemOneModel) {
      return {
        available: false,
        model: this.systemOneModel,
        scores: {},
        durationMs: Date.now() - startedAt,
        note: !status.reachable
          ? `Ollama unreachable at ${this.baseUrl}; skipped System 1 (${this.systemOneModel}) judge pass.`
          : `System 1 model ${this.systemOneModel} is not installed; skipped System 1 judge pass.`,
      };
    }

    const compactPromptText = (raw: string): string => {
      const trimmed = raw.trim();
      if (!trimmed) return '';
      let compact = trimmed;
      try {
        compact = JSON.stringify(JSON.parse(trimmed));
      } catch {
        compact = trimmed.replace(/\s+/g, ' ');
      }
      return compact.length > 2600 ? `${compact.slice(0, 2597)}...` : compact;
    };

    const compactInput = compactPromptText(request.inputPrompt);
    const compactOutput = compactPromptText(request.outputPrompt);
    const allowBboxes = Boolean(request.allowBboxSuggestions);
    const promptInstructions =
      request.systemPrompt?.trim() ||
      buildSeedMergeSystemInstructions({
        kind: request.seed.kind,
        targetElementId: request.targetElementId,
        allowBboxSuggestions: allowBboxes,
      });

    const invokeSystemOne = async (
      state: Record<string, unknown>,
      questions: Record<
        string,
        {
          readonly type: 'noul';
          readonly instructions: string;
          readonly criteria: { readonly true: string; readonly false: string };
        }
      >,
    ): Promise<{
      readonly ok: boolean;
      readonly model: string;
      readonly answers: Record<string, { readonly noul?: number }>;
      readonly error?: string;
    }> => {
      const timeoutSignal = AbortSignal.timeout(25_000);
      const signal = externalSignal
        ? AbortSignal.any([externalSignal, timeoutSignal])
        : timeoutSignal;
      try {
        const response = await this.#fetch(`${this.baseUrl}/v1/systemone`, {
          method: 'POST',
          headers: this.#headers({
            'Content-Type': 'application/json',
            Accept: 'application/json',
          }),
          body: JSON.stringify({
            model: this.systemOneModel,
            state,
            questions,
          }),
          signal,
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => '');
          return {
            ok: false,
            model: this.systemOneModel,
            answers: {},
            error: `HTTP ${response.status}${detail ? `: ${detail.slice(0, 140)}` : ''}`,
          };
        }
        const data = (await response.json()) as {
          readonly model?: string;
          readonly answers?: Record<string, { readonly noul?: number }>;
        };
        return {
          ok: true,
          model: typeof data.model === 'string' && data.model ? data.model : this.systemOneModel,
          answers: data.answers ?? {},
        };
      } catch (err) {
        return {
          ok: false,
          model: this.systemOneModel,
          answers: {},
          error: err instanceof Error ? err.message : 'System 1 judge request failed.',
        };
      }
    };

    const extractBboxList = (raw: string): string[] => {
      try {
        const parsed = JSON.parse(raw) as {
          compositional_deconstruction?: {
            elements?: { type?: string; text?: string; desc?: string; bbox?: number[] }[];
          };
        };
        const els = parsed.compositional_deconstruction?.elements ?? [];
        return els.map((el, idx) => {
          const label =
            el.type === 'text' && el.text ? `text "${el.text}"` : (el.type ?? `el${idx}`);
          const box = Array.isArray(el.bbox) ? `[${el.bbox.join(',')}]` : 'none';
          return `${label}: ${box}`;
        });
      } catch {
        return [];
      }
    };

    const outputQuestions: Record<
      string,
      {
        readonly type: 'noul';
        readonly instructions: string;
        readonly criteria: { readonly true: string; readonly false: string };
      }
    > = {
      seed_applied_descriptions: {
        type: 'noul',
        instructions:
          "Has 'seed' been applied to 'input_prompt' to achieve 'output_prompt' by altering description data (high_level_description, background, lighting, color_palette) in appropriate ways?",
        criteria: {
          true: "output_prompt integrates the seed's visual concepts cleanly into scene description fields (and removes previous_seed cues from background, lighting, and high_level_description when mode is 'replace') while keeping the core scene coherent.",
          false:
            'output_prompt ignores the seed, leaves stale previous_seed descriptions behind on replace (including in background), or corrupts unrelated scene descriptions.',
        },
      },
      seed_applied_elements: {
        type: 'noul',
        instructions:
          "Has 'seed' been applied to 'input_prompt' to achieve 'output_prompt' by altering element data in appropriate ways?",
        criteria: {
          true: 'Affected elements (or target_element_id for costume seeds) reflect the seed naturally while preserving element count, types, verbatim text strings, and non-target elements.',
          false:
            'Required element descriptions were not updated, wrong elements were mutated, or verbatim text/non-target elements were altered.',
        },
      },
      seed_prompting_applied: {
        type: 'noul',
        instructions:
          "Was the whole merge goal followed when applying 'seed' to 'input_prompt' in order to create 'output_prompt'?",
        criteria: {
          true: 'output_prompt faithfully accomplishes the full seed apply/replace request across every relevant field, maintains schema structure, and keeps non-target details intact.',
          false:
            'output_prompt misses part of the seed request, leaves conflicting previous_seed details (e.g. stale background), or breaks structural constraints.',
        },
      },
    };

    const outputState: Record<string, unknown> = {
      seed: request.seed,
      ...(request.previousSeed ? { previous_seed: request.previousSeed } : {}),
      mode: request.mode,
      ...(request.targetElementId ? { target_element_id: request.targetElementId } : {}),
      allow_bbox_suggestions: allowBboxes,
      input_prompt: compactInput,
      output_prompt: compactOutput,
    };

    if (allowBboxes) {
      outputState.before_bboxes = extractBboxList(request.inputPrompt);
      outputState.after_bboxes = extractBboxList(request.outputPrompt);
      outputQuestions.seed_applied_bboxes = {
        type: 'noul',
        instructions:
          "Comparing 'before_bboxes' to 'after_bboxes' (format [y_min, x_min, y_max, x_max] in 0..1000), do the element bbox coordinates reflect the framing described by 'seed' and 'output_prompt'?",
        criteria: {
          true: 'Bounding boxes for relevant obj and/or text elements shifted or stayed appropriately positioned to match the requested composition framing without leaving contradictions against output_prompt.',
          false:
            'Bounding boxes remain in positions that directly contradict the composition framing described in seed/output_prompt, or are invalid/collapsed.',
        },
      };
    }

    const outputBatch = await invokeSystemOne(outputState, outputQuestions);

    if (!outputBatch.ok) {
      return {
        available: false,
        model: outputBatch.model,
        scores: {},
        durationMs: Date.now() - startedAt,
        note: `System 1 output grading failed (${outputBatch.error ?? 'unknown error'}).`,
      };
    }

    const scores: Partial<Record<SeedMergeJudgeQuestionId, number>> = {};
    for (const key of SEED_MERGE_JUDGE_OUTPUT_KEYS) {
      if (!(key in outputQuestions)) continue;
      const val = outputBatch.answers[key]?.noul;
      if (typeof val === 'number' && !Number.isNaN(val)) {
        scores[key] = clamp01(val);
      }
    }

    const critiqueBatch = await invokeSystemOne(
      {
        prompt: promptInstructions,
        seed: request.seed,
        ...(request.previousSeed ? { previous_seed: request.previousSeed } : {}),
        mode: request.mode,
        allow_bbox_suggestions: allowBboxes,
        input_prompt: compactInput,
        output_prompt: compactOutput,
      },
      {
        seed_prompting_quality: {
          type: 'noul',
          instructions:
            "Do the instructions in 'prompt' adequately inform an LLM to apply the data in 'seed' to 'input_prompt' in order to create a new 'output_prompt'?",
          criteria: {
            true: 'The instructions in prompt are clear, unambiguous, and sufficient to guide an LLM to merge seed into input_prompt accurately.',
            false:
              'The instructions in prompt are vague, incomplete, or leave critical merge rules unspecified.',
          },
        },
        seed_prompting_alterations: {
          type: 'noul',
          instructions:
            "Would edits, additions, or alternative approaches to the instructions in 'prompt' better inform an LLM to apply 'seed' to 'input_prompt' than the current instructions in 'prompt'?",
          criteria: {
            true: 'There are clear gaps or weaknesses in prompt where rewording or added guidance would noticeably improve output_prompt.',
            false:
              'The current instructions in prompt are already strong and do not need material edits for this merge.',
          },
        },
        seed_prompting_alterations_descriptions: {
          type: 'noul',
          instructions:
            "Would more directly addressing description entries (high_level_description, background, lighting, color_palette) in 'prompt' better inform an LLM to apply 'seed' to 'input_prompt'?",
          criteria: {
            true: 'More explicit guidance on updating or preserving scene description fields in prompt would meaningfully improve output_prompt.',
            false:
              'Prompt already gives sufficient guidance for scene description entries on this merge.',
          },
        },
        seed_prompting_alterations_bboxes: {
          type: 'noul',
          instructions:
            "Would more directly addressing bbox data in 'prompt' better inform an LLM to apply 'seed' to 'input_prompt'?",
          criteria: {
            true: 'More explicit bbox handling rules in prompt would prevent errors or improve spatial layout in output_prompt.',
            false: 'Prompt already addresses bbox constraints clearly enough for this merge.',
          },
        },
      },
    );

    if (critiqueBatch.ok) {
      for (const key of SEED_MERGE_JUDGE_CRITIQUE_KEYS) {
        const val = critiqueBatch.answers[key]?.noul;
        if (typeof val === 'number' && !Number.isNaN(val)) {
          scores[key] = clamp01(val);
        }
      }
    }

    return {
      available: true,
      model: outputBatch.model,
      scores,
      durationMs: Date.now() - startedAt,
      ...(critiqueBatch.ok
        ? {}
        : {
            note: `Meta-prompt critique batch failed (${critiqueBatch.error ?? 'unknown error'}); output scores preserved.`,
          }),
    };
  }

  /**
   * Releases a loaded Ollama model from VRAM via `POST /api/generate` with `keep_alive: 0`.
   */
  async unloadModel(
    modelName?: string,
    externalSignal?: AbortSignal,
  ): Promise<{ readonly ok: boolean; readonly model: string; readonly error?: string }> {
    const model = (modelName ?? this.normalizeModel).trim() || this.normalizeModel;
    const timeoutSignal = AbortSignal.timeout(10_000);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;
    try {
      const response = await this.#fetch(`${this.baseUrl}/api/generate`, {
        method: 'POST',
        headers: this.#headers({
          'Content-Type': 'application/json',
          Accept: 'application/json',
        }),
        body: JSON.stringify({ model, keep_alive: 0 }),
        signal,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        return {
          ok: false,
          model,
          error: `Ollama unload returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 140)}` : ''}`,
        };
      }
      return { ok: true, model };
    } catch (error) {
      return {
        ok: false,
        model,
        error: error instanceof Error ? error.message : 'Failed to unload Ollama model.',
      };
    }
  }

  /**
   * Thin multi-image transport helper for Ollama `/v1/systemone` (`d1-omni:2b`).
   * Supports 0, 1, or more base64 images attached via top-level `images`.
   */
  async callSystemOne(
    params: {
      readonly state: Readonly<Record<string, unknown>>;
      readonly questions: Readonly<
        Record<
          string,
          {
            readonly type: 'noul';
            readonly instructions: string;
            readonly criteria: { readonly true: string; readonly false: string };
          }
        >
      >;
      readonly images?: readonly string[];
      readonly model?: string;
      readonly timeoutMs?: number;
    },
    externalSignal?: AbortSignal,
  ): Promise<{
    readonly ok: boolean;
    readonly model: string;
    readonly answers: Readonly<Record<string, { readonly noul?: number }>>;
    readonly error?: string;
  }> {
    const model = (params.model ?? this.systemOneModel).trim() || this.systemOneModel;
    const timeoutSignal = AbortSignal.timeout(params.timeoutMs ?? 60_000);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;

    const payload: Record<string, unknown> = {
      model,
      state: params.state,
      questions: params.questions,
    };
    if (params.images && params.images.length > 0) {
      payload.images = params.images.map((raw) =>
        raw.includes(',') ? (raw.split(',')[1] ?? '') : raw,
      );
    }

    try {
      const response = await this.#fetch(`${this.baseUrl}/v1/systemone`, {
        method: 'POST',
        headers: this.#headers({
          'Content-Type': 'application/json',
          Accept: 'application/json',
        }),
        body: JSON.stringify(payload),
        signal,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        return {
          ok: false,
          model,
          answers: {},
          error: `HTTP ${response.status}${detail ? `: ${detail.slice(0, 140)}` : ''}`,
        };
      }
      const data = (await response.json()) as {
        readonly model?: string;
        readonly answers?: Record<string, { readonly noul?: number }>;
      };
      return {
        ok: true,
        model: typeof data.model === 'string' && data.model ? data.model : model,
        answers: data.answers ?? {},
      };
    } catch (err) {
      return {
        ok: false,
        model,
        answers: {},
        error: err instanceof Error ? err.message : 'Ollama /v1/systemone request failed.',
      };
    }
  }

  /**
   * Batched `d1-omni:2b` System 1 text-only proximity check for candidate duplicate
   * entity clusters emitted across comparison batches (e.g. "blue t-shirt with
   * embroidered daisies" vs "blue t-shirt with embroidered flowers").
   */
  async judgeClusterLabelPairs(
    pairs: readonly {
      readonly pairKey: string;
      readonly kind: string;
      readonly labelA: string;
      readonly descA?: string;
      readonly labelB: string;
      readonly descB?: string;
    }[],
    externalSignal?: AbortSignal,
  ): Promise<{
    readonly available: boolean;
    readonly model: string;
    readonly scores: Readonly<Record<string, number>>;
    readonly durationMs: number;
    readonly note?: string;
  }> {
    const startedAt = Date.now();
    if (pairs.length === 0) {
      return {
        available: true,
        model: this.systemOneModel,
        scores: {},
        durationMs: 0,
      };
    }

    const status = await this.getStatus(1500);
    if (!status.reachable || !status.hasSystemOneModel) {
      return {
        available: false,
        model: this.systemOneModel,
        scores: {},
        durationMs: Date.now() - startedAt,
        note: !status.reachable
          ? `Ollama unreachable at ${this.baseUrl}; skipped label-proximity judge.`
          : `System 1 model ${this.systemOneModel} is not installed; skipped label-proximity judge.`,
      };
    }

    const scores: Record<string, number> = {};
    const chunkSize = 8;
    let firstError: string | undefined;

    for (let i = 0; i < pairs.length; i += chunkSize) {
      const chunk = pairs.slice(i, i + chunkSize);
      const statePairs = chunk.map((p, idx) => ({
        id: `p${idx}`,
        kind: p.kind,
        labelA: p.labelA.slice(0, 180),
        descA: (p.descA ?? '').slice(0, 220),
        labelB: p.labelB.slice(0, 180),
        descB: (p.descB ?? '').slice(0, 220),
      }));
      const questions: Record<
        string,
        {
          readonly type: 'noul';
          readonly instructions: string;
          readonly criteria: { readonly true: string; readonly false: string };
        }
      > = {};
      for (let idx = 0; idx < chunk.length; idx += 1) {
        const p = chunk[idx]!;
        questions[`p${idx}`] = {
          type: 'noul',
          instructions: `In pairs[id=p${idx}], do labelA/descA and labelB/descB describe the exact same specific ${p.kind} entity (just phrased differently)?`,
          criteria: {
            true: 'Same specific entity described with different wording, synonyms, or detail level (e.g. "daisy top" vs "floral blue tee", "dark green fleece vest" vs "green fleece-lined vest").',
            false: 'Clearly distinct entities, opposite genders/ages, different garments, or different locations.',
          },
        };
      }

      const res = await this.callSystemOne(
        {
          state: { pairs: statePairs },
          questions,
          timeoutMs: 25_000,
        },
        externalSignal,
      );
      if (!res.ok) {
        firstError ??= res.error ?? 'Unknown System 1 error';
        continue;
      }
      for (let idx = 0; idx < chunk.length; idx += 1) {
        const raw = res.answers[`p${idx}`]?.noul;
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          scores[chunk[idx]!.pairKey] = Math.max(0, Math.min(1, raw));
        }
      }
    }

    return {
      available: Object.keys(scores).length > 0 || !firstError,
      model: this.systemOneModel,
      scores,
      durationMs: Date.now() - startedAt,
      note: firstError,
    };
  }
}

const QWEN4_TYPOGRAPHY_SYNC_JSON_SCHEMA = {
  type: 'object',
  properties: {
    desc: { type: 'string' },
    summary: { type: 'string' },
  },
  required: ['desc', 'summary'],
} as const;

const QWEN4_EXPAND_OR_RESOLVE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    high_level_description: { type: 'string' },
    high_level_instruction: { type: 'string' },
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
          bbox: {
            type: 'array',
            items: { type: 'integer' },
          },
          text: { type: 'string' },
          desc: { type: 'string' },
          color_palette: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['type', 'desc'],
      },
    },
    summary_of_changes: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['high_level_description', 'background', 'elements'],
} as const;

const QWEN4_MAGIC_ELEMENT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['obj', 'text'] },
    bbox: {
      type: 'array',
      items: { type: 'integer' },
    },
    text: { type: 'string' },
    desc: { type: 'string' },
    color_palette: {
      type: 'array',
      items: { type: 'string' },
    },
    rationale: { type: 'string' },
  },
  required: ['type', 'bbox', 'desc', 'color_palette'],
} as const;

function clampValidBBox(raw: IdeogramBBox): IdeogramBBox {
  const y0 = Math.max(0, Math.min(940, Math.round(raw[0])));
  const x0 = Math.max(0, Math.min(940, Math.round(raw[1])));
  const y1 = Math.max(y0 + 40, Math.min(1000, Math.round(raw[2])));
  const x1 = Math.max(x0 + 40, Math.min(1000, Math.round(raw[3])));
  return [y0, x0, y1, x1];
}

function parseLlmBBox(raw: unknown): IdeogramBBox | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const nums = raw.map((n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : NaN));
  if (nums.some((n) => Number.isNaN(n))) return null;
  return clampValidBBox([nums[0]!, nums[1]!, nums[2]!, nums[3]!]);
}

function cleanHexArray(raw: unknown, fallback: readonly string[], max: number): string[] {
  if (!Array.isArray(raw)) return [...fallback].slice(0, max);
  const cleaned = Array.from(
    new Set(
      raw
        .filter((item): item is string => typeof item === 'string')
        .map(normalizeHexColor)
        .filter((c) => c.length === 7 && c.startsWith('#')),
    ),
  ).slice(0, max);
  return cleaned.length > 0 ? cleaned : [...fallback].slice(0, max);
}

function mergeLlmCaptionIntoDraft(
  baseDraft: IdeogramFormDraft,
  parsed: Record<string, unknown>,
  targetedErrors: readonly ValidationIssue[] | null,
): IdeogramFormDraft {
  const allTargets = targetedErrors === null;
  const hasPath = (prefix: string) =>
    allTargets || targetedErrors.some((e) => e.path === prefix || e.path.startsWith(prefix));

  const branch: StyleBranch =
    parsed.style_branch === 'art_style'
      ? 'art_style'
      : parsed.style_branch === 'photo'
        ? 'photo'
        : baseDraft.caption.styleBranch;

  const existingById = new Map(baseDraft.caption.elements.map((e) => [e.id, e]));
  const rawEls = Array.isArray(parsed.elements) ? parsed.elements : null;
  const shouldUpdateElements =
    allTargets ||
    hasPath('compositional_deconstruction.elements') ||
    hasPath('elements[') ||
    hasPath('prompt');

  const nextElements: ElementFormDraft[] =
    shouldUpdateElements && rawEls && rawEls.length > 0
      ? rawEls.map((rawEl, idx) => {
          const rec = (rawEl && typeof rawEl === 'object' ? rawEl : {}) as Record<string, unknown>;
          const id =
            typeof rec.id === 'string' && rec.id.trim()
              ? rec.id.trim()
              : (baseDraft.caption.elements[idx]?.id ?? `el-ai-${idx + 1}`);
          const prev = existingById.get(id) ?? baseDraft.caption.elements[idx];
          const elType = rec.type === 'text' ? 'text' : (prev?.type ?? 'obj');
          const parsedBBox = parseLlmBBox(rec.bbox);
          const fallbackBBox: IdeogramBBox =
            prev && prev.bboxEnabled
              ? clampValidBBox([
                  Number(prev.yMin) || 200,
                  Number(prev.xMin) || 200,
                  Number(prev.yMax) || 800,
                  Number(prev.xMax) || 800,
                ])
              : computeNextUnoccupiedBBox(baseDraft.caption.elements.slice(0, idx), elType);
          const bbox = parsedBBox ?? fallbackBBox;

          return {
            id,
            type: elType,
            bboxEnabled: prev ? prev.bboxEnabled || parsedBBox !== null : true,
            yMin: String(bbox[0]),
            xMin: String(bbox[1]),
            yMax: String(bbox[2]),
            xMax: String(bbox[3]),
            text:
              elType === 'text'
                ? typeof rec.text === 'string' && rec.text.trim()
                  ? rec.text.trim()
                  : prev?.text.trim() || 'HEADLINE'
                : '',
            desc:
              typeof rec.desc === 'string' && rec.desc.trim()
                ? rec.desc.trim()
                : prev?.desc.trim() || 'Primary scene subject with clear tactile material cues.',
            colorPalette: cleanHexArray(
              rec.color_palette,
              prev?.colorPalette.length
                ? prev.colorPalette
                : baseDraft.caption.colorPalette.slice(0, 3),
              5,
            ),
          };
        })
      : [...baseDraft.caption.elements];

  return {
    ...baseDraft,
    caption: {
      ...baseDraft.caption,
      highLevelDescription:
        (allTargets || hasPath('high_level_description') || hasPath('prompt')) &&
        typeof parsed.high_level_description === 'string' &&
        parsed.high_level_description.trim()
          ? parsed.high_level_description.trim()
          : baseDraft.caption.highLevelDescription,
      styleBranch: allTargets ? branch : baseDraft.caption.styleBranch,
      aesthetics:
        allTargets && typeof parsed.aesthetics === 'string' && parsed.aesthetics.trim()
          ? parsed.aesthetics.trim()
          : baseDraft.caption.aesthetics,
      lighting:
        allTargets && typeof parsed.lighting === 'string' && parsed.lighting.trim()
          ? parsed.lighting.trim()
          : baseDraft.caption.lighting,
      photo:
        (allTargets ? branch : baseDraft.caption.styleBranch) === 'photo'
          ? allTargets && typeof parsed.photo === 'string' && parsed.photo.trim()
            ? parsed.photo.trim()
            : baseDraft.caption.photo
          : '',
      medium:
        allTargets && typeof parsed.medium === 'string' && parsed.medium.trim()
          ? parsed.medium.trim()
          : baseDraft.caption.medium,
      artStyle:
        (allTargets ? branch : baseDraft.caption.styleBranch) === 'art_style'
          ? allTargets && typeof parsed.art_style === 'string' && parsed.art_style.trim()
            ? parsed.art_style.trim()
            : baseDraft.caption.artStyle
          : '',
      colorPalette:
        allTargets || hasPath('style_description.color_palette')
          ? cleanHexArray(parsed.color_palette, baseDraft.caption.colorPalette, 16)
          : baseDraft.caption.colorPalette,
      background:
        (allTargets || hasPath('compositional_deconstruction.background') || hasPath('prompt')) &&
        typeof parsed.background === 'string' &&
        parsed.background.trim()
          ? parsed.background.trim()
          : baseDraft.caption.background,
      elements: nextElements,
    },
    instruction:
      hasPath('instruction_caption') &&
      typeof parsed.high_level_instruction === 'string' &&
      parsed.high_level_instruction.trim()
        ? {
            ...baseDraft.instruction,
            highLevelInstruction: parsed.high_level_instruction.trim(),
          }
        : baseDraft.instruction,
  };
}

function patchDeterministicEnvelopeIssues(
  draft: IdeogramFormDraft,
  issues: readonly ValidationIssue[],
): IdeogramFormDraft {
  const paths = new Set(issues.map((i) => i.path));
  const generation = { ...draft.generation };

  if (paths.has('generation.width')) {
    const w = Number.parseInt(generation.width, 10);
    generation.width = String(Number.isFinite(w) ? Math.max(256, Math.min(2048, w)) : 1024);
  }
  if (paths.has('generation.height')) {
    const h = Number.parseInt(generation.height, 10);
    generation.height = String(Number.isFinite(h) ? Math.max(256, Math.min(2048, h)) : 1024);
  }
  if (paths.has('generation.steps')) {
    generation.steps = '12';
  }
  if (paths.has('generation.seed')) {
    generation.seed = '';
  }
  if (paths.has('generation.magic_prompt')) {
    generation.magicPrompt = false;
  }
  if (paths.has('generation.num_images')) {
    generation.numImages = '1';
  }
  return { ...draft, generation };
}

/**
 * Context-aware deterministic resolver used when Ollama (`qwen4:latest`) is offline,
 * expanding whatever scene/style/element prose the user already wrote to fix blocking issues.
 */
export function applyDeterministicIssueResolution(params: {
  readonly draft: IdeogramFormDraft;
  readonly issuePaths?: readonly string[];
}): ValidationIssueResolutionResult {
  const initialValidation = compileAndValidateFormDraft(params.draft);
  const targeted =
    params.issuePaths && params.issuePaths.length > 0
      ? initialValidation.errors.filter(
          (err) =>
            params.issuePaths?.includes(err.path) || params.issuePaths?.includes(err.fieldId),
        )
      : initialValidation.errors;

  if (targeted.length === 0) {
    return {
      resolvedDraft: params.draft,
      validation: initialValidation,
      summaryOfChanges: ['No matching blocking issues remain.'],
      provider: 'deterministic-fallback',
      model: 'qwen4:latest (local deterministic fallback)',
    };
  }

  let next = patchDeterministicEnvelopeIssues(structuredClone(params.draft), targeted);
  const summaries: string[] = [];
  const hasTarget = (pathPrefix: string) =>
    targeted.some((e) => e.path === pathPrefix || e.path.startsWith(pathPrefix));

  const narrative = next.caption.highLevelDescription.trim();
  const basePalette = next.caption.colorPalette
    .map(normalizeHexColor)
    .filter((c) => c.length === 7 && c.startsWith('#'));
  const fallbackPalette =
    basePalette.length > 0 ? basePalette : ['#181B20', '#4A5546', '#9C7B58', '#D8BE96', '#F4EEE2'];

  if (hasTarget('high_level_description') && !next.caption.highLevelDescription.trim()) {
    const elLead = next.caption.elements[0]?.desc.trim();
    const bgLead = next.caption.background.trim();
    next = {
      ...next,
      caption: {
        ...next.caption,
        highLevelDescription: elLead
          ? `Three-quarter eye-level view focusing on ${elLead.replace(/\.$/, '')}${bgLead ? ` set against ${bgLead.replace(/\.$/, '')}` : ''}.`
          : 'Balanced eye-level composition framing the primary subject with crisp material texture and directional natural light.',
      },
    };
    summaries.push('Expanded high_level_description from current canvas composition.');
  }

  if (hasTarget('compositional_deconstruction.background') && !next.caption.background.trim()) {
    const settingSeed = narrative
      ? `Natural surrounding environment and atmospheric depth matching: ${narrative.replace(/\.$/, '')}, rendered seamlessly behind the primary subjects.`
      : 'Clean continuous background environment with natural perspective, subtle texture, and soft depth-of-field separation.';
    next = {
      ...next,
      caption: {
        ...next.caption,
        background: settingSeed,
      },
    };
    summaries.push('Expanded compositional_deconstruction.background from scene context.');
  }

  if (hasTarget('compositional_deconstruction.elements') && next.caption.elements.length === 0) {
    const keywords = extractSalientKeywords(narrative, 8);
    const subjectPhrase = narrative
      ? narrative.replace(/\.$/, '')
      : keywords.length > 0
        ? keywords.slice(0, 4).join(' ')
        : 'primary hero subject';
    const heroBox = computeNextUnoccupiedBBox([], 'obj');
    next = {
      ...next,
      caption: {
        ...next.caption,
        elements: [
          {
            id: `el-resolved-${Date.now().toString(36)}`,
            type: 'obj',
            bboxEnabled: true,
            yMin: String(heroBox[0]),
            xMin: String(heroBox[1]),
            yMax: String(heroBox[2]),
            xMax: String(heroBox[3]),
            text: '',
            desc: `Primary focal subject derived from the scene narrative: ${subjectPhrase}, rendered with distinct silhouette, tactile surface detail, and clear directional lighting.`,
            colorPalette: fallbackPalette.slice(0, 3),
          },
        ],
      },
    };
    summaries.push('Created a positioned primary element from your scene narrative.');
  }

  if (hasTarget('style_description.color_palette')) {
    const fixedStylePalette = next.caption.colorPalette
      .map(normalizeHexColor)
      .filter((c) => c.length === 7 && c.startsWith('#'))
      .slice(0, 16);
    next = {
      ...next,
      caption: {
        ...next.caption,
        colorPalette: fixedStylePalette.length > 0 ? fixedStylePalette : fallbackPalette,
      },
    };
    summaries.push(
      'Normalized style_description.color_palette to valid 6-digit #RRGGBB hex codes.',
    );
  }

  if (hasTarget('elements[')) {
    const fixedElements = next.caption.elements.map((el, idx) => {
      const prefix = `elements[${idx + 1}]`;
      if (!hasTarget(prefix)) return el;
      const updated = { ...el };
      if (!updated.desc.trim()) {
        updated.desc =
          updated.type === 'text'
            ? `Clean high-contrast display typography reading "${updated.text.trim() || 'TITLE'}" harmonized with scene lighting.`
            : `Detailed scene subject positioned in the ${describeBBoxRegion(
                computeNextUnoccupiedBBox(next.caption.elements.slice(0, idx), 'obj'),
              )} with realistic texture.`;
      }
      if (updated.type === 'text' && !updated.text.trim()) {
        const kw = extractSalientKeywords(narrative || updated.desc, 2);
        updated.text = kw.length > 0 ? kw.join(' ').toUpperCase() : 'STUDIO TITLE';
      }
      if (updated.bboxEnabled) {
        const y0 = Number.parseInt(updated.yMin, 10);
        const x0 = Number.parseInt(updated.xMin, 10);
        const y1 = Number.parseInt(updated.yMax, 10);
        const x1 = Number.parseInt(updated.xMax, 10);
        const safeBox = clampValidBBox([
          Number.isFinite(y0) ? y0 : 200,
          Number.isFinite(x0) ? x0 : 200,
          Number.isFinite(y1) ? y1 : 800,
          Number.isFinite(x1) ? x1 : 800,
        ]);
        updated.yMin = String(safeBox[0]);
        updated.xMin = String(safeBox[1]);
        updated.yMax = String(safeBox[2]);
        updated.xMax = String(safeBox[3]);
      }
      const cleanElPalette = updated.colorPalette
        .map(normalizeHexColor)
        .filter((c) => c.length === 7 && c.startsWith('#'))
        .slice(0, 5);
      updated.colorPalette = cleanElPalette;
      return updated;
    });
    next = {
      ...next,
      caption: {
        ...next.caption,
        elements: fixedElements,
      },
    };
    summaries.push(
      'Repaired missing element descriptions, text copy, palettes, or bounding-box coordinates.',
    );
  }

  if (hasTarget('instruction_caption') && !next.instruction.highLevelInstruction.trim()) {
    next = {
      ...next,
      instruction: {
        ...next.instruction,
        highLevelInstruction:
          narrative ||
          'Apply the requested edits cleanly while preserving the untouched composition, camera angle, and lighting.',
      },
    };
    summaries.push('Populated instruction_caption.high_level_instruction.');
  }

  if (hasTarget('prompt')) {
    next = {
      ...next,
      caption: {
        ...next.caption,
        highLevelDescription: next.caption.highLevelDescription.slice(0, 420),
        background: next.caption.background.slice(0, 420),
        elements: next.caption.elements.map((el) => ({
          ...el,
          desc: el.desc.slice(0, 260),
          colorPalette: el.colorPalette.slice(0, 3),
        })),
      },
    };
    summaries.push(
      'Trimmed verbose descriptions to fit within Ideogram 4.6 Dev 2,048-token budget.',
    );
  }

  const validation = compileAndValidateFormDraft(next);
  return {
    resolvedDraft: next,
    validation,
    summaryOfChanges:
      summaries.length > 0 ? summaries : ['Resolved blocking Ideogram validation issues.'],
    provider: 'deterministic-fallback',
    model: 'qwen4:latest (local deterministic fallback)',
  };
}

/**
 * Deterministic prompt-to-draft expander used when local Ollama is offline.
 */
export function buildDeterministicExpandedDraft(params: {
  readonly prompt: string;
  readonly aspectPreset?: AspectRatioPreset;
  readonly styleBranch?: StyleBranch;
  readonly model?: string;
  readonly steps?: string;
  readonly seed?: string;
}): PromptExpansionResult {
  const cleanPrompt =
    params.prompt.trim() || 'Sunlit architectural studio desk with ceramic vessel and warm shadows';
  const aspect =
    ASPECT_RATIO_PRESETS.find((p) => p.preset === (params.aspectPreset ?? '1:1')) ??
    ASPECT_RATIO_PRESETS[0]!;
  const isArt = params.styleBranch === 'art_style';
  const basePalette = isArt
    ? ['#141824', '#2F4858', '#C85A32', '#E5B769', '#F4EFE6']
    : ['#121417', '#3E4A3D', '#8C6D4F', '#D4B483', '#F2E9DC'];

  const clauses = cleanPrompt
    .split(/(?:\bwith\b|\bunder\b|\bin front of\b|\bbeside\b|,)/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 3);

  const primarySubject = clauses[0] ?? cleanPrompt;
  const secondaryDetail = clauses[1] ?? '';

  const elements: ElementFormDraft[] = [
    {
      id: 'el-prompt-1',
      type: 'obj',
      bboxEnabled: true,
      yMin: '240',
      xMin: '180',
      yMax: '840',
      xMax: '740',
      text: '',
      desc: `${primarySubject.charAt(0).toUpperCase()}${primarySubject.slice(1).replace(/\.$/, '')}, rendered as the crisp hero focal subject with rich tactile surface detail and natural perspective.`,
      colorPalette: [basePalette[1]!, basePalette[2]!, basePalette[3]!],
    },
  ];

  if (secondaryDetail) {
    elements.push({
      id: 'el-prompt-2',
      type: 'obj',
      bboxEnabled: true,
      yMin: '110',
      xMin: '540',
      yMax: '620',
      xMax: '930',
      text: '',
      desc: `Supporting environmental element framing the scene: ${secondaryDetail.replace(/\.$/, '')}, positioned cleanly in the upper-right midground.`,
      colorPalette: [basePalette[0]!, basePalette[2]!, basePalette[4]!],
    });
  }

  const expandedDraft: IdeogramFormDraft = {
    operation: 'generate',
    generation: {
      model: params.model || 'ideogram-4.6-dev-fp8',
      aspectPreset: aspect.preset,
      width: String(aspect.width),
      height: String(aspect.height),
      steps: params.steps || '12',
      seed: params.seed ?? '',
      magicPrompt: false,
      renderingSpeed: 'DEFAULT',
      numImages: '1',
      negativePrompt: '',
      apiStyleType: 'AUTO',
      imageWeight: '',
    },
    caption: {
      highLevelDescription: isArt
        ? `Editorial art composition illustrating ${cleanPrompt.replace(/\.$/, '')}, balanced with crisp silhouette hierarchy and intentional negative space.`
        : `Three-quarter eye-level 35mm photograph capturing ${cleanPrompt.replace(/\.$/, '')}, with grounded physical depth and directional natural light.`,
      styleEnabled: true,
      styleBranch: isArt ? 'art_style' : 'photo',
      aesthetics: isArt
        ? 'Curated editorial print finish, crisp shape hierarchy, refined paper texture'
        : 'Tactile documentary realism, subtle film grain, authentic surface patina',
      lighting: isArt
        ? 'Layered directional illustration lighting with clear tonal value separation'
        : 'Directional golden natural key light casting soft grounded shadows with natural falloff',
      photo: isArt
        ? ''
        : '35mm documentary lens at f/2.8, sharp focal plane on primary subjects, gentle background bokeh',
      medium: isArt ? 'editorial illustration' : 'photograph',
      artStyle: isArt
        ? 'Contemporary editorial vector and gouache illustration with clean edge definition'
        : '',
      colorPalette: basePalette,
      background: `Expansive atmospheric environment and ground plane supporting ${cleanPrompt.replace(/\.$/, '')}, smoothly separating into soft background depth.`,
      elements,
    },
    instruction: {
      highLevelInstruction: '',
      contentChanges: [],
      contentPreserved: [],
      styleChanges: [],
      stylePreserved: [],
    },
    attachments: {
      referenceImages: [],
      maskImage: null,
      styleReferenceImages: [],
      characterReferenceImages: [],
    },
  };

  return {
    expandedDraft,
    validation: compileAndValidateFormDraft(expandedDraft),
    summaryOfChanges: [
      `Expanded "${cleanPrompt.slice(0, 60)}${cleanPrompt.length > 60 ? '…' : ''}" into ${elements.length} positioned elements.`,
    ],
    provider: 'deterministic-fallback',
    model: 'qwen4:latest (local deterministic fallback)',
  };
}

/**
 * Deterministic Magic Item / Text builder used when local Ollama is offline.
 */
export function buildDeterministicMagicElement(params: {
  readonly draft: IdeogramFormDraft;
  readonly kind: 'obj' | 'text';
  readonly idea?: string;
  readonly bbox?: IdeogramBBox;
}): MagicElementResult {
  const bbox = params.bbox
    ? clampValidBBox(params.bbox)
    : computeNextUnoccupiedBBox(params.draft.caption.elements, params.kind);
  const zone = describeBBoxRegion(bbox);
  const cleanIdea = params.idea?.trim() ?? '';
  const narrative = params.draft.caption.highLevelDescription.trim();
  const palette =
    params.draft.caption.colorPalette.length > 0
      ? params.draft.caption.colorPalette.slice(0, 3).map(normalizeHexColor)
      : ['#1E293B', '#C87B2E', '#F4EFE6'];

  if (params.kind === 'text') {
    const keywords = extractSalientKeywords(cleanIdea || narrative, 3);
    const verbatim = cleanIdea
      ? cleanIdea.slice(0, 26).toUpperCase()
      : keywords.length > 0
        ? keywords.slice(0, 2).join(' ').toUpperCase()
        : 'STUDIO EDITION';
    return {
      element: {
        type: 'text',
        bbox,
        text: verbatim,
        desc: `Crisp high-contrast display typography reading "${verbatim}", aligned cleanly in the ${zone} and harmonized with the scene lighting.`,
        colorPalette: palette.slice(0, 2),
      },
      rationale: `Generated Magic Typography in ${zone}.`,
      provider: 'deterministic-fallback',
      model: 'qwen4:latest (local deterministic fallback)',
    };
  }

  const subjectDesc = cleanIdea
    ? `${cleanIdea.charAt(0).toUpperCase()}${cleanIdea.slice(1).replace(/\.$/, '')}, positioned naturally in the ${zone} with tactile material detail and lighting matching the scene.`
    : narrative
      ? `Complementary focal prop in the ${zone} reinforcing "${narrative.slice(0, 72).replace(/\.$/, '')}", rendered with authentic scale, surface texture, and grounded shadow.`
      : `Distinct foreground hero subject positioned in the ${zone} with crisp silhouette, tactile material detail, and soft natural highlights.`;

  return {
    element: {
      type: 'obj',
      bbox,
      text: '',
      desc: subjectDesc,
      colorPalette: palette.slice(0, 3),
    },
    rationale: `Generated Magic Object in ${zone}.`,
    provider: 'deterministic-fallback',
    model: 'qwen4:latest (local deterministic fallback)',
  };
}

const QWEN4_ARTBOARD_REMIX_JSON_SCHEMA = {
  type: 'object',
  properties: {
    suggested_title: { type: 'string' },
    high_level_description: { type: 'string' },
    background: { type: 'string' },
    elements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          bbox: { type: 'array', items: { type: 'integer' } },
          desc: { type: 'string' },
        },
        required: ['bbox', 'desc'],
      },
    },
    summary_of_changes: { type: 'array', items: { type: 'string' } },
  },
  required: ['suggested_title', 'high_level_description', 'elements', 'summary_of_changes'],
} as const;

function collectMergedRemixElements(artboards: readonly ArtboardRemixSource[]): ElementFormDraft[] {
  const seen = new Set<string>();
  const merged: ElementFormDraft[] = [];
  for (const ab of artboards) {
    for (const el of ab.draft.caption.elements) {
      const key = `${el.type}:${el.text.trim().toLowerCase()}:${el.desc.trim().toLowerCase().slice(0, 48)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(structuredClone(el));
      if (merged.length >= 16) return merged;
    }
  }
  return merged;
}

function swapHorizontalSpatialTerms(text: string): string {
  return text
    .replace(/\bleft-hand\b/gi, '__TMP_RIGHT_HAND__')
    .replace(/\bright-hand\b/gi, 'left-hand')
    .replace(/__TMP_RIGHT_HAND__/g, 'right-hand')
    .replace(/\bleft\b/gi, '__TMP_RIGHT__')
    .replace(/\bright\b/gi, 'left')
    .replace(/__TMP_RIGHT__/g, 'right');
}

/**
 * Deterministic layout-normalizing artboard remix used as instant fallback when Ollama is offline.
 * Preserves every element and verbatim text string while mirroring/re-scaling boxes into a fresh,
 * non-overlapping balanced layout and normalizing directional phrasing.
 */
export function buildDeterministicRemixedArtboard(params: {
  readonly artboards: readonly ArtboardRemixSource[];
  readonly remixDirection?: string;
}): ArtboardRemixResult {
  const primary = params.artboards[0];
  if (!primary) {
    const empty = buildDeterministicExpandedDraft({ prompt: 'Remixed studio scene' });
    return {
      remixedDraft: empty.expandedDraft,
      suggestedTitle: 'Remixed Artboard',
      summaryOfChanges: ['Created fresh remixed composition.'],
      validation: empty.validation,
      provider: 'deterministic-fallback',
      model: 'qwen4:latest (local deterministic fallback)',
    };
  }

  const mergedElements = collectMergedRemixElements(params.artboards);
  const total = mergedElements.length;
  const remixedElements: ElementFormDraft[] = mergedElements.map((el, idx) => {
    const orig = parseElementBBox(el);
    let nextBBox: IdeogramBBox;
    if (orig) {
      // Mirror horizontally & apply subtle scale/vertical rhythm shift so layout is genuinely recomposed
      const origH = Math.max(80, orig[2] - orig[0]);
      const origW = Math.max(90, orig[3] - orig[1]);
      const mirroredX0 = Math.max(24, Math.min(976 - origW, 1000 - orig[3]));
      const scaleFactor = idx === 0 ? 1.06 : 0.94;
      const nextW = Math.max(90, Math.min(920, Math.round(origW * scaleFactor)));
      const nextH = Math.max(80, Math.min(880, Math.round(origH * scaleFactor)));
      const verticalShift =
        el.type === 'text' ? (orig[0] < 400 ? 35 : -35) : idx % 2 === 0 ? -24 : 28;
      const y0 = Math.max(24, Math.min(976 - nextH, orig[0] + verticalShift));
      const x0 = Math.max(24, Math.min(976 - nextW, mirroredX0));
      nextBBox = clampValidBBox([y0, x0, y0 + nextH, x0 + nextW]);
    } else {
      const col = idx % Math.max(1, Math.min(3, total));
      const row = Math.floor(idx / 3);
      const x0 = 60 + col * 300;
      const y0 = el.type === 'text' ? 60 + row * 180 : 180 + row * 280;
      nextBBox = clampValidBBox([y0, x0, Math.min(940, y0 + 280), Math.min(940, x0 + 260)]);
    }

    const updatedDesc = swapHorizontalSpatialTerms(el.desc);
    return {
      ...structuredClone(el),
      id: `el-remix-${idx + 1}`,
      bboxEnabled: true,
      yMin: String(nextBBox[0]),
      xMin: String(nextBBox[1]),
      yMax: String(nextBBox[2]),
      xMax: String(nextBBox[3]),
      desc: updatedDesc,
    };
  });

  const mergedColors = Array.from(
    new Set(params.artboards.flatMap((a) => a.draft.caption.colorPalette.map(normalizeHexColor))),
  ).slice(0, 16);

  const baseDesc = swapHorizontalSpatialTerms(primary.draft.caption.highLevelDescription);
  const remixNote =
    params.artboards.length > 1
      ? ` Re-composed combining elements from ${params.artboards.length} artboards with fresh spatial balance.`
      : params.remixDirection?.trim()
        ? ` ${params.remixDirection.trim().replace(/\.$/, '')}.`
        : '';

  const remixedDraft: IdeogramFormDraft = {
    ...structuredClone(primary.draft),
    operation: 'generate',
    generation: {
      ...primary.draft.generation,
      seed: '',
    },
    caption: {
      ...primary.draft.caption,
      highLevelDescription: `${baseDesc.trim().replace(/\.$/, '')}.${remixNote}`.trim(),
      colorPalette: mergedColors.length > 0 ? mergedColors : primary.draft.caption.colorPalette,
      elements: remixedElements,
    },
  };

  const validation = compileAndValidateFormDraft(remixedDraft);
  const suggestedTitle =
    params.artboards.length > 1
      ? `${primary.title} + ${params.artboards.length - 1} Remix`
      : `${primary.title} (Remix)`;

  return {
    remixedDraft,
    suggestedTitle,
    summaryOfChanges: [
      `Preserved all ${remixedElements.length} element${remixedElements.length === 1 ? '' : 's'} and recomposed spatial bounding boxes.`,
      'Normalized directional phrasing in scene and element descriptions to match the new layout.',
    ],
    validation,
    provider: 'deterministic-fallback',
    model: 'qwen4:latest (local deterministic fallback)',
  };
}

/**
 * Deterministic multi-field semantic/keyword/color scorer used as fast fallback when
 * Ollama System 1 (`d1-omni:2b`) is offline.
 */
export function evaluateDeterministicArtboardSearch(
  query: string,
  artboards: readonly ArtboardSearchCandidate[],
  threshold = 0.35,
  modelLabel = 'd1-omni:2b (local semantic fallback)',
): ArtboardSearchResponse {
  const cleanQuery = query.trim().toLowerCase();
  const queryTokens = tokenizeWords(cleanQuery);
  const queryHexes = cleanQuery
    .split(/\s+/)
    .filter((tok) => tok.startsWith('#') && tok.length >= 4)
    .map((tok) => tok.toUpperCase());

  const matches: ArtboardSearchMatchResult[] = artboards.map((ab) => {
    const titleLower = ab.title.toLowerCase();
    const hldLower = ab.draft.caption.highLevelDescription.toLowerCase();
    const bgLower = ab.draft.caption.background.toLowerCase();
    const styleLower = [
      ab.draft.caption.styleBranch,
      ab.draft.caption.aesthetics,
      ab.draft.caption.lighting,
      ab.draft.caption.photo,
      ab.draft.caption.medium,
      ab.draft.caption.artStyle,
    ]
      .join(' ')
      .toLowerCase();
    const elementsText = ab.draft.caption.elements
      .map((el) => `${el.type} ${el.text} ${el.desc}`)
      .join(' ')
      .toLowerCase();
    const tagsLower = (ab.tags ?? []).join(' ').toLowerCase();
    const allHexes = new Set<string>([
      ...ab.draft.caption.colorPalette.map((c) => c.toUpperCase()),
      ...ab.draft.caption.elements.flatMap((el) => el.colorPalette.map((c) => c.toUpperCase())),
    ]);
    const corpus = `${titleLower} ${tagsLower} ${hldLower} ${styleLower} ${bgLower} ${elementsText}`;

    const matchedTerms: string[] = [];
    let score = 0;

    if (cleanQuery.length >= 2 && corpus.includes(cleanQuery)) {
      score += 0.55;
      matchedTerms.push(cleanQuery);
    }

    if (queryTokens.length > 0) {
      let tokenHits = 0;
      for (const tok of queryTokens) {
        if (titleLower.includes(tok) || tagsLower.includes(tok)) {
          tokenHits += 1.25;
          if (!matchedTerms.includes(tok)) matchedTerms.push(tok);
        } else if (elementsText.includes(tok) || hldLower.includes(tok)) {
          tokenHits += 1;
          if (!matchedTerms.includes(tok)) matchedTerms.push(tok);
        } else if (styleLower.includes(tok) || bgLower.includes(tok)) {
          tokenHits += 0.85;
          if (!matchedTerms.includes(tok)) matchedTerms.push(tok);
        }
      }
      score += Math.min(0.65, (tokenHits / queryTokens.length) * 0.65);
    }

    for (const hex of queryHexes) {
      if ([...allHexes].some((h) => h.startsWith(hex))) {
        score += 0.5;
        matchedTerms.push(hex);
      }
    }

    const clamped = Math.max(0, Math.min(1, Number(score.toFixed(4))));
    return {
      artboardId: ab.id,
      score: clamped,
      matched: clamped >= threshold,
      reason:
        matchedTerms.length > 0
          ? `Matched: ${matchedTerms.slice(0, 4).join(', ')}`
          : 'No matching terms',
      matchedTerms: matchedTerms.slice(0, 6),
    };
  });

  matches.sort((a, b) => b.score - a.score);
  return {
    query: query.trim(),
    matches,
    provider: 'heuristic-fallback',
    model: modelLabel,
  };
}
