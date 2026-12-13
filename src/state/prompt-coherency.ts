import type {
  ElementFormDraft,
  IdeogramBBox,
  IdeogramFormDraft,
  StyleBranch,
} from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';

export type CoherencyTargetLocation =
  | 'high_level_description'
  | 'style_branch'
  | 'style_aesthetics'
  | 'style_lighting'
  | 'style_photo'
  | 'style_medium'
  | 'style_art_style'
  | 'style_color_palette'
  | 'background'
  | 'instruction_caption'
  | `element:${string}`;

export type CoherencyRuleKind =
  | 'removed-element-lingering-reference'
  | 'spatial-bbox-narrative-drift'
  | 'verbatim-text-mismatch'
  | 'added-hero-element-unmentioned'
  | 'single-ownership-prop-duplicate'
  | 'style-branch-narrative-conflict'
  | 'bokeh-boxed-background-conflict'
  | 'spanning-surface-boxed'
  | 'lighting-palette-drift'
  | 'instruction-edit-desync';

export type CoherencyQuickFixKind =
  | 'append-bokeh-cue'
  | 'unbox-spanning-surface'
  | 'sync-element-colors-to-global'
  | 'add-shadow-floor-hex'
  | 'compile-edits-to-instruction';

export interface PromptCoherencyAdvisory {
  readonly id: string;
  readonly kind: CoherencyRuleKind;
  readonly severity: 'warning' | 'info';
  readonly title: string;
  readonly detail: string;
  readonly sourceLocation: CoherencyTargetLocation;
  readonly targetLocations: readonly CoherencyTargetLocation[];
  readonly matchedTerms: readonly string[];
  readonly llmPromptHint: string;
  readonly quickFix?: {
    readonly kind: CoherencyQuickFixKind;
    readonly label: string;
    readonly elementId?: string;
    readonly hexToAdd?: string;
  };
}

export interface RemovedElementRecord {
  readonly id: string;
  readonly type: 'obj' | 'text';
  readonly label: string;
  readonly keywords: readonly string[];
  readonly verbatimText: string;
  readonly desc: string;
  readonly wasPersonSubject: boolean;
}

export interface ElementBaselineSnapshot {
  readonly id: string;
  readonly type: 'obj' | 'text';
  readonly bbox: IdeogramBBox | null;
  readonly verbatimText: string;
  readonly desc: string;
  readonly colorPalette: readonly string[];
}

export interface PromptMutationLedger {
  readonly baselineHighLevelDescription: string;
  readonly baselineStyleBranch: StyleBranch;
  readonly baselineElementsById: Readonly<Record<string, ElementBaselineSnapshot>>;
  readonly removedElements: readonly RemovedElementRecord[];
  readonly dismissedAdvisoryIds: readonly string[];
}

const STOP_WORDS = new Set<string>([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'back',
  'be',
  'beside',
  'between',
  'both',
  'by',
  'clean',
  'cleanly',
  'clear',
  'close',
  'closer',
  'color',
  'corner',
  'crisp',
  'dark',
  'deep',
  'deeply',
  'dense',
  'detail',
  'detailed',
  'down',
  'edge',
  'edges',
  'faded',
  'flat',
  'for',
  'frame',
  'from',
  'front',
  'further',
  'glowing',
  'heavy',
  'her',
  'high',
  'him',
  'his',
  'holding',
  'in',
  'into',
  'is',
  'it',
  'its',
  'large',
  'left',
  'light',
  'lit',
  'long',
  'low',
  'lower',
  'matte',
  'mid',
  'natural',
  'near',
  'neat',
  'no',
  'not',
  'of',
  'off',
  'old',
  'on',
  'one',
  'or',
  'out',
  'over',
  'primary',
  'profile',
  'quiet',
  'raw',
  'resting',
  'right',
  'running',
  'same',
  'satin',
  'seated',
  'seen',
  'set',
  'short',
  'shot',
  'side',
  'single',
  'sit',
  'sitting',
  'slightly',
  'small',
  'soft',
  'softly',
  'standard',
  'still',
  'strong',
  'studio',
  'subtle',
  'table',
  'that',
  'the',
  'their',
  'them',
  'thick',
  'three',
  'through',
  'to',
  'together',
  'top',
  'toward',
  'two',
  'under',
  'underneath',
  'up',
  'upper',
  'view',
  'vintage',
  'visibly',
  'warm',
  'warmly',
  'wearing',
  'well',
  'white',
  'with',
  'worn',
]);

const PERSON_NOUNS = new Set<string>([
  'bartender',
  'boy',
  'ceramicist',
  'child',
  'couple',
  'customer',
  'customers',
  'figure',
  'friend',
  'friends',
  'girl',
  'guest',
  'man',
  'men',
  'musician',
  'painter',
  'patron',
  'patrons',
  'people',
  'person',
  'portrait',
  'subject',
  'visitor',
  'woman',
  'women',
  'worker',
]);

const COUNTABLE_PROP_NOUNS = new Set<string>([
  'bag',
  'beer',
  'book',
  'bottle',
  'bowl',
  'camera',
  'candle',
  'carafe',
  'chair',
  'coaster',
  'cone',
  'cup',
  'dripper',
  'fork',
  'glass',
  'guitar',
  'hat',
  'horn',
  'kettle',
  'knife',
  'lamp',
  'laptop',
  'mug',
  'napkin',
  'napkins',
  'notebook',
  'phone',
  'pint',
  'plate',
  'pitcher',
  'saucer',
  'sign',
  'spoon',
  'stool',
  'barstool',
  'sword',
  'teapot',
  'towel',
  'umbrella',
  'vase',
  'watch',
]);

const SPANNING_SURFACE_PHRASES = [
  'plaster wall',
  'back wall',
  'left wall',
  'right wall',
  'wainscoting',
  'wooden floor',
  'stone floor',
  'tile floor',
  'concrete floor',
  'ceiling',
  'open sky',
  'night sky',
  'wallpaper',
] as const;

const SPANNING_HEAD_NOUNS = new Set<string>([
  'wall',
  'walls',
  'wainscoting',
  'floor',
  'flooring',
  'ceiling',
  'sky',
  'ground',
  'pavement',
]);

const DISCRETE_WALL_OBJECT_NOUNS = new Set<string>([
  'sign',
  'neon',
  'poster',
  'print',
  'prints',
  'frame',
  'painting',
  'mirror',
  'shelf',
  'shelves',
  'clock',
  'sconce',
  'lamp',
  'window',
  'door',
]);

const PHOTO_TERMS = [
  'photograph',
  '35mm',
  'polaroid',
  'dslr',
  'film still',
  'color negative',
  'tungsten film',
  'portra',
  'f/1.4',
  'f/1.8',
  'f/2.0',
  'bokeh',
  'shutter',
] as const;

const ART_TERMS = [
  'risograph',
  'vector illustration',
  'oil painting',
  'watercolor',
  'gouache',
  'woodcut',
  'linocut',
  'screenprint',
  'screen-printed',
  'cel-shaded',
  'flat geometric',
] as const;

function isWordChar(code: number): boolean {
  const isDigit = code >= 48 && code <= 57;
  const isUpper = code >= 65 && code <= 90;
  const isLower = code >= 97 && code <= 122;
  return isDigit || isUpper || isLower || code === 45;
}

/**
 * Tokenizes natural-language text into lowercase alphanumeric words without RegExp.
 */
export function tokenizeWords(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  let start = -1;

  for (let i = 0; i <= lower.length; i += 1) {
    const code = i < lower.length ? lower.charCodeAt(i) : 32;
    if (isWordChar(code)) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      const raw = lower.slice(start, i).replace(/^-+/, '').replace(/-+$/, '');
      if (raw.length >= 2) {
        tokens.push(raw);
      }
      start = -1;
    }
  }
  return tokens;
}

export function extractSalientKeywords(text: string, maxKeywords = 8): string[] {
  const words = tokenizeWords(text);
  const seen = new Set<string>();
  const prioritized: string[] = [];
  const secondary: string[] = [];

  for (const word of words) {
    if (STOP_WORDS.has(word) || word.length < 3 || seen.has(word)) continue;
    seen.add(word);
    if (COUNTABLE_PROP_NOUNS.has(word) || PERSON_NOUNS.has(word)) {
      prioritized.push(word);
    } else {
      secondary.push(word);
    }
  }

  return [...prioritized, ...secondary].slice(0, maxKeywords);
}

export function parseElementBBox(el: ElementFormDraft): IdeogramBBox | null {
  if (!el.bboxEnabled) return null;
  const y0 = Number.parseInt(el.yMin.trim(), 10);
  const x0 = Number.parseInt(el.xMin.trim(), 10);
  const y1 = Number.parseInt(el.yMax.trim(), 10);
  const x1 = Number.parseInt(el.xMax.trim(), 10);
  if (
    !Number.isInteger(y0) ||
    !Number.isInteger(x0) ||
    !Number.isInteger(y1) ||
    !Number.isInteger(x1)
  ) {
    return null;
  }
  if (y0 < 0 || x0 < 0 || y1 > 1000 || x1 > 1000 || y0 >= y1 || x0 >= x1) {
    return null;
  }
  return [y0, x0, y1, x1];
}

export function summarizeElementLabel(el: ElementFormDraft, index: number): string {
  if (el.type === 'text' && el.text.trim()) {
    const clean = el.text.trim();
    return clean.length > 24 ? `"${clean.slice(0, 22)}…"` : `"${clean}"`;
  }
  const words = extractSalientKeywords(el.desc, 3);
  if (words.length > 0) {
    return words.join(' ');
  }
  return `${el.type === 'text' ? 'Text' : 'Object'} #${index + 1}`;
}

export function createLedgerFromDraft(draft: IdeogramFormDraft): PromptMutationLedger {
  const byId: Record<string, ElementBaselineSnapshot> = {};
  for (const el of draft.caption.elements) {
    byId[el.id] = Object.freeze({
      id: el.id,
      type: el.type,
      bbox: parseElementBBox(el),
      verbatimText: el.text.trim(),
      desc: el.desc.trim(),
      colorPalette: [...el.colorPalette],
    });
  }
  return Object.freeze({
    baselineHighLevelDescription: draft.caption.highLevelDescription,
    baselineStyleBranch: draft.caption.styleBranch,
    baselineElementsById: Object.freeze(byId),
    removedElements: Object.freeze([]),
    dismissedAdvisoryIds: Object.freeze([]),
  });
}

const NON_PERSON_OBJECT_HEADS = new Set<string>([
  'counter',
  'table',
  'workbench',
  'barstool',
  'stool',
  'chair',
  'lamp',
  'sign',
  'neon',
  'glass',
  'pint',
  'carafe',
  'dripper',
  'coaster',
  'bowl',
  'towel',
  'tray',
  'tap',
  'tower',
  'shelves',
  'bottles',
  'prints',
]);

export function isPersonSubjectElement(el: ElementFormDraft): boolean {
  if (el.type !== 'obj') return false;
  const firstClause = (el.desc.split(',')[0] ?? el.desc).split('.')[0] ?? el.desc;
  const headWords = tokenizeWords(firstClause).slice(0, 10);
  if (headWords.slice(0, 5).some((w) => NON_PERSON_OBJECT_HEADS.has(w))) {
    return false;
  }
  return headWords.some((w) => PERSON_NOUNS.has(w));
}

export function buildRemovedElementRecord(
  el: ElementFormDraft,
  index: number,
): RemovedElementRecord {
  const wasPersonSubject = isPersonSubjectElement(el);
  return Object.freeze({
    id: el.id,
    type: el.type,
    label: summarizeElementLabel(el, index),
    keywords: extractSalientKeywords(el.desc, 8),
    verbatimText: el.text.trim(),
    desc: el.desc.trim(),
    wasPersonSubject,
  });
}

function classifyHorizontalZone(bbox: IdeogramBBox): 'left' | 'center' | 'right' | 'spanning' {
  const [, x0, , x1] = bbox;
  const span = x1 - x0;
  if (span >= 640) return 'spanning';
  const cx = (x0 + x1) / 2;
  if (cx <= 370) return 'left';
  if (cx >= 630) return 'right';
  return 'center';
}

function classifyVerticalZone(bbox: IdeogramBBox): 'upper' | 'middle' | 'lower' | 'spanning' {
  const [y0, , y1] = bbox;
  const span = y1 - y0;
  if (span >= 640) return 'spanning';
  const cy = (y0 + y1) / 2;
  if (cy <= 340) return 'upper';
  if (cy >= 670) return 'lower';
  return 'middle';
}

function parseRgb(hex: string): readonly [number, number, number] | null {
  const cleaned = normalizeHexColor(hex);
  if (cleaned.length !== 7 || !cleaned.startsWith('#')) return null;
  const r = Number.parseInt(cleaned.slice(1, 3), 16);
  const g = Number.parseInt(cleaned.slice(3, 5), 16);
  const b = Number.parseInt(cleaned.slice(5, 7), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return [r, g, b];
}

function rgbDistance(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function hexLuminance(hex: string): number | null {
  const rgb = parseRgb(hex);
  if (!rgb) return null;
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function containsWholeWord(haystackWords: ReadonlySet<string>, word: string): boolean {
  if (haystackWords.has(word)) return true;
  if (word.endsWith('s') && haystackWords.has(word.slice(0, -1))) return true;
  if (haystackWords.has(`${word}s`)) return true;
  return false;
}

/**
 * Evaluates all interrelated aspects of an Ideogram 4.6 Dev JSON prompt and returns
 * actionable advisories indicating where an edit in one location should be reflected
 * in related fields (or normalized via Ollama `qwen4:latest`).
 */
export function analyzePromptCoherency(
  draft: IdeogramFormDraft,
  ledger: PromptMutationLedger,
): readonly PromptCoherencyAdvisory[] {
  const advisories: PromptCoherencyAdvisory[] = [];
  const dismissed = new Set(ledger.dismissedAdvisoryIds);

  const hld = draft.caption.highLevelDescription.trim();
  const hldLower = hld.toLowerCase();
  const hldWordSet = new Set(tokenizeWords(hld));

  const bg = draft.caption.background.trim();
  const bgLower = bg.toLowerCase();
  const bgWordSet = new Set(tokenizeWords(bg));

  const elements = draft.caption.elements;

  // Compute active keywords across remaining elements so we don't flag shared nouns if another element still owns them
  const remainingPersonCount = elements.filter((el) => isPersonSubjectElement(el)).length;

  const remainingKeywords = new Set<string>();
  for (const el of elements) {
    for (const kw of extractSalientKeywords(el.desc, 10)) {
      remainingKeywords.add(kw);
    }
    if (el.type === 'text' && el.text.trim()) {
      for (const kw of tokenizeWords(el.text)) {
        remainingKeywords.add(kw);
      }
    }
  }

  // 1. Removed Elements Still Referenced in high_level_description, background, or sibling elements
  for (const removed of ledger.removedElements) {
    const id = `removed:${removed.id}`;
    if (dismissed.has(id)) continue;

    const uniqueRemovedKeywords = removed.keywords.filter((kw) => !remainingKeywords.has(kw));
    const targets: CoherencyTargetLocation[] = [];
    const matchedInNarrative: string[] = [];

    if (removed.verbatimText && hldLower.includes(removed.verbatimText.toLowerCase())) {
      targets.push('high_level_description');
      matchedInNarrative.push(removed.verbatimText);
    }

    for (const kw of uniqueRemovedKeywords) {
      if (containsWholeWord(hldWordSet, kw)) {
        if (!targets.includes('high_level_description')) targets.push('high_level_description');
        matchedInNarrative.push(kw);
      }
      if (containsWholeWord(bgWordSet, kw)) {
        if (!targets.includes('background')) targets.push('background');
        if (!matchedInNarrative.includes(kw)) matchedInNarrative.push(kw);
      }
    }

    // Plural person count check (e.g. removed 1 of 2 friends, leaving 1 friend while narrative says "two friends" / "both friends")
    if (removed.wasPersonSubject && remainingPersonCount <= 1) {
      const pluralPersonCues = [
        'two friends',
        'two close friends',
        'both friends',
        'two men',
        'two women',
        'two people',
        'side by side',
        'laughing together',
      ];
      for (const cue of pluralPersonCues) {
        if (hldLower.includes(cue)) {
          if (!targets.includes('high_level_description')) targets.push('high_level_description');
          if (!matchedInNarrative.includes(cue)) matchedInNarrative.push(cue);
        }
        if (bgLower.includes(cue)) {
          if (!targets.includes('background')) targets.push('background');
          if (!matchedInNarrative.includes(cue)) matchedInNarrative.push(cue);
        }
      }
    }

    for (const sibling of elements) {
      const sibLower = sibling.desc.toLowerCase();
      const sibWords = new Set(tokenizeWords(sibling.desc));
      const mentionsRemovedKw = uniqueRemovedKeywords.some((kw) => containsWholeWord(sibWords, kw));
      const mentionsMissingFriend =
        removed.wasPersonSubject &&
        remainingPersonCount <= 1 &&
        (sibLower.includes('his friend') ||
          sibLower.includes('her friend') ||
          sibLower.includes('left friend') ||
          sibLower.includes('right friend') ||
          sibLower.includes('beside him') ||
          sibLower.includes('beside her'));
      if (mentionsRemovedKw || mentionsMissingFriend) {
        targets.push(`element:${sibling.id}`);
      }
    }

    if (targets.length > 0) {
      advisories.push({
        id,
        kind: 'removed-element-lingering-reference',
        severity: 'warning',
        title: `Removed element (${removed.label}) is still referenced elsewhere`,
        detail: `You removed "${removed.label}" from compositional_deconstruction.elements, but ${targets
          .map(formatLocationName)
          .join(
            ', ',
          )} still mentions ${matchedInNarrative.slice(0, 4).join(', ') || 'that subject'}.`,
        sourceLocation: 'background',
        targetLocations: targets,
        matchedTerms: matchedInNarrative.slice(0, 6),
        llmPromptHint: `Remove or rewrite references to the deleted element (${removed.desc || removed.verbatimText}) and adjust subject/prop counts across ${targets.join(', ')}.`,
      });
    }
  }

  // 2. Spatial BBox Drift & Verbatim Text Mismatches Against Baseline
  elements.forEach((el, index) => {
    const baseline = ledger.baselineElementsById[el.id];
    const currentBBox = parseElementBBox(el);
    const elLocation: CoherencyTargetLocation = `element:${el.id}`;
    const label = summarizeElementLabel(el, index);

    // 2a. Spatial drift when dragging/moving an element across canvas zones
    if (currentBBox) {
      const hZone = classifyHorizontalZone(currentBBox);
      const vZone = classifyVerticalZone(currentBBox);
      const descWords = new Set(tokenizeWords(el.desc));
      const contradictingWords: string[] = [];
      const targets: CoherencyTargetLocation[] = [];

      if (hZone === 'right' && descWords.has('left') && !descWords.has('right')) {
        contradictingWords.push('left → right');
        targets.push(elLocation);
      } else if (hZone === 'left' && descWords.has('right') && !descWords.has('left')) {
        contradictingWords.push('right → left');
        targets.push(elLocation);
      }

      if (
        vZone === 'lower' &&
        (descWords.has('upper') || descWords.has('top') || descWords.has('hanging')) &&
        !descWords.has('lower') &&
        !descWords.has('bottom')
      ) {
        contradictingWords.push('upper/top → lower');
        if (!targets.includes(elLocation)) targets.push(elLocation);
      } else if (
        vZone === 'upper' &&
        (descWords.has('lower') || descWords.has('bottom') || descWords.has('floor')) &&
        !descWords.has('upper') &&
        !descWords.has('top')
      ) {
        contradictingWords.push('lower/bottom → upper');
        if (!targets.includes(elLocation)) targets.push(elLocation);
      }

      // Also check if element moved substantially from baseline and high_level_description / background pinned its old side
      if (baseline?.bbox) {
        const prevH = classifyHorizontalZone(baseline.bbox);
        if ((prevH === 'left' && hZone === 'right') || (prevH === 'right' && hZone === 'left')) {
          const elKeywords = extractSalientKeywords(el.desc, 4);
          if (elKeywords.some((kw) => containsWholeWord(hldWordSet, kw)) && hldWordSet.has(prevH)) {
            if (!targets.includes('high_level_description')) targets.push('high_level_description');
          }
          if (elKeywords.some((kw) => containsWholeWord(bgWordSet, kw)) && bgWordSet.has(prevH)) {
            if (!targets.includes('background')) targets.push('background');
          }
        }
      }

      const spatialId = `spatial:${el.id}:${hZone}:${vZone}`;
      if (targets.length > 0 && !dismissed.has(spatialId)) {
        advisories.push({
          id: spatialId,
          kind: 'spatial-bbox-narrative-drift',
          severity: 'warning',
          title: `Moved bbox [${currentBBox.join(', ')}] contradicts spatial wording`,
          detail: `Element #${index + 1} (${label}) now sits in the ${vZone}-${hZone} canvas region, while ${targets
            .map(formatLocationName)
            .join(
              ', ',
            )} still describes the prior position (${contradictingWords.join(', ') || 'previous side'}).`,
          sourceLocation: elLocation,
          targetLocations: targets,
          matchedTerms: contradictingWords,
          llmPromptHint: `Update spatial placement phrasing for Element #${index + 1} (${label}) to match its new bbox [${currentBBox.join(', ')}] (${vZone}-${hZone} of frame).`,
        });
      }
    }

    // 2b. Verbatim text mismatch when editing a typography element
    if (el.type === 'text' && el.text.trim()) {
      const currentText = el.text.trim();
      const oldText = baseline?.verbatimText ?? '';
      if (oldText && oldText.toLowerCase() !== currentText.toLowerCase()) {
        const staleTargets: CoherencyTargetLocation[] = [];
        const oldLower = oldText.toLowerCase();
        if (hldLower.includes(oldLower)) staleTargets.push('high_level_description');
        if (bgLower.includes(oldLower)) staleTargets.push('background');
        if (el.desc.toLowerCase().includes(oldLower)) staleTargets.push(elLocation);

        const textId = `text-sync:${el.id}:${currentText}`;
        if (staleTargets.length > 0 && !dismissed.has(textId)) {
          advisories.push({
            id: textId,
            kind: 'verbatim-text-mismatch',
            severity: 'warning',
            title: `Typography changed to "${currentText}", but "${oldText}" remains in prose`,
            detail: `Element #${index + 1} verbatim text is now "${currentText}", while ${staleTargets
              .map(formatLocationName)
              .join(', ')} still mentions "${oldText}".`,
            sourceLocation: elLocation,
            targetLocations: staleTargets,
            matchedTerms: [oldText, currentText],
            llmPromptHint: `Replace references to the old display copy "${oldText}" with "${currentText}" in ${staleTargets.join(', ')}.`,
          });
        }
      }
    }
  });

  // 3. Added Hero Element Not Anchored in high_level_description
  if (hld.length > 0) {
    elements.slice(0, 4).forEach((el, index) => {
      if (ledger.baselineElementsById[el.id] !== undefined) return;
      const keywords = extractSalientKeywords(el.desc, 5);
      const verbatim = el.type === 'text' ? el.text.trim().toLowerCase() : '';
      if (keywords.length === 0 && !verbatim) return;

      const mentionedInHld =
        (verbatim.length > 0 && hldLower.includes(verbatim)) ||
        keywords.some((kw) => containsWholeWord(hldWordSet, kw));

      const addedId = `added-unmentioned:${el.id}`;
      if (!mentionedInHld && !dismissed.has(addedId)) {
        const label = summarizeElementLabel(el, index);
        advisories.push({
          id: addedId,
          kind: 'added-hero-element-unmentioned',
          severity: 'info',
          title: `New hero element (${label}) is not mentioned in high_level_description`,
          detail: `Ideogram 4.6 Dev adheres best when primary foreground elements and exact counts in elements[] are also summarized in high_level_description.`,
          sourceLocation: `element:${el.id}`,
          targetLocations: ['high_level_description'],
          matchedTerms: keywords.slice(0, 3),
          llmPromptHint: `Integrate the newly added element #${index + 1} (${el.desc || el.text}) and its count cleanly into high_level_description.`,
        });
      }
    });
  }

  // 4. Single-Ownership Rule for Countable Props (Hard Rule 7)
  const propOwners = new Map<
    string,
    { readonly index: number; readonly element: ElementFormDraft }
  >();
  elements.forEach((el, index) => {
    if (el.type !== 'obj' || isPersonSubjectElement(el)) return;
    const headTokens = tokenizeWords(el.desc).slice(0, 10);
    for (const token of headTokens) {
      if (COUNTABLE_PROP_NOUNS.has(token) && !propOwners.has(token)) {
        propOwners.set(token, { index, element: el });
      }
    }
  });

  elements.forEach((el, index) => {
    const descLower = el.desc.toLowerCase();
    if (!isPersonSubjectElement(el)) return;

    const hasExclusionGuard =
      descLower.includes('no extra') ||
      descLower.includes('holding no') ||
      descLower.includes('without holding') ||
      descLower.includes('empty-handed');
    if (hasExclusionGuard) return;

    for (const [propNoun, owner] of propOwners.entries()) {
      if (owner.element.id === el.id) continue;
      const claimPhrases = [
        `holding a ${propNoun}`,
        `holding his ${propNoun}`,
        `holding her ${propNoun}`,
        `wrapped around his ${propNoun}`,
        `wrapped around her ${propNoun}`,
        `grasping a ${propNoun}`,
        `carrying a ${propNoun}`,
      ];
      const claimsProp =
        claimPhrases.some((p) => descLower.includes(p)) ||
        (descLower.includes('holding') &&
          containsWholeWord(new Set(tokenizeWords(el.desc)), propNoun));

      const dupId = `single-owner:${el.id}:${owner.element.id}:${propNoun}`;
      if (claimsProp && !dismissed.has(dupId)) {
        advisories.push({
          id: dupId,
          kind: 'single-ownership-prop-duplicate',
          severity: 'warning',
          title: `Single-ownership conflict on "${propNoun}" (risks ghost duplicate)`,
          detail: `Element #${owner.index + 1} already boxes "${propNoun}" as its own obj, while Element #${index + 1} also describes holding "${propNoun}". Describe hands/posture relative to the surface without re-claiming the boxed prop.`,
          sourceLocation: `element:${owner.element.id}`,
          targetLocations: [`element:${el.id}`],
          matchedTerms: [propNoun],
          llmPromptHint: `Enforce Ideogram 4.6 Dev single-ownership rule: keep "${propNoun}" in Element #${owner.index + 1} and rewrite Element #${index + 1}'s posture/hands so it does not re-claim an extra "${propNoun}".`,
        });
      }
    }
  });

  // 5. Style Branch ↔ High-Level Narrative Conflict (Photo vs Art/Design)
  if (draft.caption.styleEnabled && draft.operation === 'generate') {
    if (draft.caption.styleBranch === 'art_style') {
      const foundPhotoTerms = PHOTO_TERMS.filter((term) => hldLower.includes(term));
      const branchId = 'branch-conflict:art_style';
      if (foundPhotoTerms.length > 0 && !dismissed.has(branchId)) {
        advisories.push({
          id: branchId,
          kind: 'style-branch-narrative-conflict',
          severity: 'warning',
          title: 'Art & Design style branch conflicts with photographic narrative terms',
          detail: `style_description uses the non-photographic art_style branch (${draft.caption.medium || 'illustration'}), while high_level_description still says "${foundPhotoTerms.join(', ')}".`,
          sourceLocation: 'style_branch',
          targetLocations: ['high_level_description', 'style_medium'],
          matchedTerms: [...foundPhotoTerms],
          llmPromptHint: `Align high_level_description with the non-photographic art_style branch (${draft.caption.medium || 'graphic art'} / ${draft.caption.artStyle}), removing 35mm camera/film stock terminology.`,
        });
      }
    } else {
      const foundArtTerms = ART_TERMS.filter((term) => hldLower.includes(term));
      const branchId = 'branch-conflict:photo';
      if (foundArtTerms.length > 0 && !dismissed.has(branchId)) {
        advisories.push({
          id: branchId,
          kind: 'style-branch-narrative-conflict',
          severity: 'warning',
          title: 'Photograph style branch conflicts with illustration/print terms',
          detail: `style_description uses the photographic branch, while high_level_description mentions "${foundArtTerms.join(', ')}".`,
          sourceLocation: 'style_branch',
          targetLocations: ['high_level_description', 'style_photo'],
          matchedTerms: [...foundArtTerms],
          llmPromptHint: `Align high_level_description with the photographic style_description branch (${draft.caption.photo || 'photograph'}).`,
        });
      }
    }
  }

  // 6. Shallow Bokeh Optics ↔ Boxed Background Elements
  if (draft.caption.styleEnabled && draft.caption.styleBranch === 'photo') {
    const photoLower = draft.caption.photo.toLowerCase();
    const hasShallowDof =
      photoLower.includes('f/1.4') ||
      photoLower.includes('f/1.8') ||
      photoLower.includes('f/2') ||
      photoLower.includes('shallow depth') ||
      photoLower.includes('bokeh');

    if (hasShallowDof) {
      elements.forEach((el, index) => {
        if (!el.bboxEnabled) return;
        const descLower = el.desc.toLowerCase();
        const isDistantBackground =
          descLower.includes('back wall') ||
          descLower.includes('back-bar') ||
          descLower.includes('distant') ||
          descLower.includes('far background') ||
          descLower.includes('in the background');
        const hasLocalBlurCue =
          descLower.includes('blur') ||
          descLower.includes('bokeh') ||
          descLower.includes('out-of-focus') ||
          descLower.includes('out of focus') ||
          descLower.includes('softened') ||
          descLower.includes('softly');

        const bokehId = `bokeh-box:${el.id}`;
        if (isDistantBackground && !hasLocalBlurCue && !dismissed.has(bokehId)) {
          advisories.push({
            id: bokehId,
            kind: 'bokeh-boxed-background-conflict',
            severity: 'info',
            title: `Boxed background element #${index + 1} overrides shallow f-stop bokeh`,
            detail: `Assigning a bbox to a distant element biases Ideogram 4.6 Dev toward sharp focus unless shallow bokeh is repeated inside that element's own description.`,
            sourceLocation: 'style_photo',
            targetLocations: [`element:${el.id}`],
            matchedTerms: ['shallow bokeh', 'bbox'],
            llmPromptHint: `Add an explicit shallow depth-of-field blur/bokeh phrase to Element #${index + 1}'s description so it harmonizes with style_description.photo.`,
            quickFix: {
              kind: 'append-bokeh-cue',
              label: 'Add Bokeh Cue to Element',
              elementId: el.id,
            },
          });
        }
      });
    }
  }

  // 7. Spanning Surface Boxed as Element (Failure Mode 5)
  elements.forEach((el, index) => {
    if (!el.bboxEnabled || el.type !== 'obj') return;
    const descLower = el.desc.toLowerCase();
    const words = tokenizeWords(el.desc);
    const firstSix = words.slice(0, 6);
    const hasDiscreteObject = words.some((w) => DISCRETE_WALL_OBJECT_NOUNS.has(w));
    const matchesSpanningPhrase = SPANNING_SURFACE_PHRASES.some((phrase) =>
      descLower.startsWith(phrase),
    );
    const headIsSpanning = firstSix.some((w) => SPANNING_HEAD_NOUNS.has(w)) && !hasDiscreteObject;

    const spanId = `spanning-box:${el.id}`;
    if ((matchesSpanningPhrase || headIsSpanning) && !dismissed.has(spanId)) {
      advisories.push({
        id: spanId,
        kind: 'spanning-surface-boxed',
        severity: 'warning',
        title: `Element #${index + 1} boxes a spanning surface (risks material bleed)`,
        detail: `Base walls, wainscoting, floors, and sky belong unboxed inside compositional_deconstruction.background so adjacent furniture/subject colors do not bleed across shared box edges.`,
        sourceLocation: `element:${el.id}`,
        targetLocations: ['background', `element:${el.id}`],
        matchedTerms: firstSix.filter((w) => SPANNING_HEAD_NOUNS.has(w)),
        llmPromptHint: `Fold spanning surface details from Element #${index + 1} into compositional_deconstruction.background and remove or unbox the spanning wall/floor element.`,
        quickFix: {
          kind: 'unbox-spanning-surface',
          label: 'Disable BBox on Surface',
          elementId: el.id,
        },
      });
    }
  });

  // 8. Lighting & Global Color Palette Drift
  if (draft.caption.styleEnabled) {
    const lightingLower = draft.caption.lighting.toLowerCase();
    const isLowKey =
      lightingLower.includes('low-key') ||
      lightingLower.includes('dim') ||
      lightingLower.includes('dark') ||
      lightingLower.includes('moody');
    const globalPalette = draft.caption.colorPalette;

    if (isLowKey && globalPalette.length > 0 && globalPalette.length < 16) {
      const hasShadowAnchor = globalPalette.some((hex) => {
        const lum = hexLuminance(hex);
        return lum !== null && lum < 40;
      });
      const shadowId = 'palette:missing-shadow-floor';
      if (!hasShadowAnchor && !dismissed.has(shadowId)) {
        advisories.push({
          id: shadowId,
          kind: 'lighting-palette-drift',
          severity: 'warning',
          title:
            'Low-key lighting lacks a dark shadow-floor hex in style_description.color_palette',
          detail:
            'Dim/moody scenes drift toward bright commercial fill light unless global color_palette includes a deep shadow anchor (luminance < 40, e.g. #0E0907).',
          sourceLocation: 'style_lighting',
          targetLocations: ['style_color_palette'],
          matchedTerms: ['low-key', '#0E0907'],
          llmPromptHint:
            'Add deep shadow-floor hex anchors (such as #0E0907 or #1C110C) to style_description.color_palette to match the low-key lighting.',
          quickFix: {
            kind: 'add-shadow-floor-hex',
            label: 'Add #0E0907 Shadow Anchor',
            hexToAdd: '#0E0907',
          },
        });
      }
    }

    // Check if an element introduces a vivid local accent color completely absent from global palette
    if (globalPalette.length > 0 && globalPalette.length < 16) {
      const globalRgbs = globalPalette
        .map(parseRgb)
        .filter((v): v is readonly [number, number, number] => v !== null);

      elements.forEach((el, index) => {
        for (const elHex of el.colorPalette) {
          const rgb = parseRgb(elHex);
          if (!rgb) continue;
          const minDistance = globalRgbs.reduce(
            (best, g) => Math.min(best, rgbDistance(rgb, g)),
            Number.POSITIVE_INFINITY,
          );
          const colorSyncId = `palette-sync:${el.id}:${normalizeHexColor(elHex)}`;
          if (minDistance > 135 && !dismissed.has(colorSyncId)) {
            advisories.push({
              id: colorSyncId,
              kind: 'lighting-palette-drift',
              severity: 'info',
              title: `Element #${index + 1} accent ${normalizeHexColor(elHex)} is absent from global palette`,
              detail: `Anchoring key hero element accents in style_description.color_palette reinforces global color harmony and lighting reflections.`,
              sourceLocation: `element:${el.id}`,
              targetLocations: ['style_color_palette'],
              matchedTerms: [normalizeHexColor(elHex)],
              llmPromptHint: `Synchronize style_description.color_palette and lighting reflections with Element #${index + 1}'s ${normalizeHexColor(elHex)} color accent.`,
              quickFix: {
                kind: 'sync-element-colors-to-global',
                label: `Add ${normalizeHexColor(elHex)} to Global Palette`,
                hexToAdd: normalizeHexColor(elHex),
              },
            });
            break;
          }
        }
      });
    }
  }

  // 9. Reference Edit instruction_caption Desync (removals, additions, moves, and text/desc edits)
  if (draft.operation === 'edit') {
    const instText = [
      draft.instruction.highLevelInstruction,
      ...draft.instruction.contentChanges.map((c) => c.desc),
    ]
      .join(' ')
      .toLowerCase();

    const desyncedLabels: string[] = [];

    for (const rem of ledger.removedElements) {
      if (!rem.keywords.some((kw) => instText.includes(kw))) {
        desyncedLabels.push(`removed ${rem.label}`);
      }
    }

    draft.caption.elements.forEach((el, index) => {
      if (!el.desc.trim() && !el.text.trim()) return;
      const base = ledger.baselineElementsById[el.id];
      const curBBox = parseElementBBox(el);
      const label = summarizeElementLabel(el, index);
      const kws = extractSalientKeywords(`${el.desc} ${el.text}`);

      if (!base) {
        const mentioned =
          (el.type === 'text' &&
            el.text.trim() &&
            instText.includes(el.text.trim().toLowerCase())) ||
          kws.some((kw) => instText.includes(kw));
        if (!mentioned) {
          desyncedLabels.push(`added ${label}`);
        }
        return;
      }

      const moved =
        Boolean(base.bbox && curBBox) &&
        (Math.abs(base.bbox![0] - curBBox![0]) >= 25 ||
          Math.abs(base.bbox![1] - curBBox![1]) >= 25 ||
          Math.abs(base.bbox![2] - curBBox![2]) >= 25 ||
          Math.abs(base.bbox![3] - curBBox![3]) >= 25);
      const textChanged = el.type === 'text' && el.text.trim() !== base.verbatimText.trim();

      if (textChanged && el.text.trim() && !instText.includes(el.text.trim().toLowerCase())) {
        desyncedLabels.push(`updated text "${el.text.trim()}"`);
      } else if (moved && !kws.some((kw) => instText.includes(kw))) {
        desyncedLabels.push(`repositioned ${label}`);
      }
    });

    const editSyncId = 'instruction:canvas-edits-desync';
    if (desyncedLabels.length > 0 && !dismissed.has(editSyncId)) {
      advisories.push({
        id: editSyncId,
        kind: 'instruction-edit-desync',
        severity: 'warning',
        title: 'Canvas spatial edits are not yet synced into instruction_caption',
        detail: `Operation is Edit Image, and ${desyncedLabels.slice(0, 3).join(', ')}${
          desyncedLabels.length > 3 ? ` (+${desyncedLabels.length - 3} more)` : ''
        } on the canvas has not been compiled into instruction_caption rules yet.`,
        sourceLocation: 'background',
        targetLocations: ['instruction_caption'],
        matchedTerms: desyncedLabels,
        llmPromptHint:
          'Update instruction_caption (high_level_instruction, content_change_instructions, content_that_stay_the_same) to reflect all canvas spatial edits.',
        quickFix: {
          kind: 'compile-edits-to-instruction',
          label: 'Sync Spatial Edits to instruction_caption',
        },
      });
    }
  }

  return Object.freeze(advisories);
}

export function formatLocationName(location: CoherencyTargetLocation): string {
  switch (location) {
    case 'high_level_description':
      return 'high_level_description';
    case 'style_branch':
      return 'style_description branch';
    case 'style_aesthetics':
      return 'style_description.aesthetics';
    case 'style_lighting':
      return 'style_description.lighting';
    case 'style_photo':
      return 'style_description.photo';
    case 'style_medium':
      return 'style_description.medium';
    case 'style_art_style':
      return 'style_description.art_style';
    case 'style_color_palette':
      return 'style_description.color_palette';
    case 'background':
      return 'compositional_deconstruction.background';
    case 'instruction_caption':
      return 'instruction_caption';
    default:
      if (location.startsWith('element:')) {
        return `element (${location.slice('element:'.length)})`;
      }
      return location;
  }
}
