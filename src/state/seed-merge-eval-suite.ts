/**
 * Additive LLM-only `/evals` suite specification and deterministic scorers for
 * Phase 3B kind-scoped seed merging (`POST /api/ollama/merge-seed`).
 *
 * Covers `mode: 'apply'` and `mode: 'replace'` across all five LLM-merge kinds:
 * `location`, `time_of_day`, `season`, `composition` (default bbox-locked), and
 * modifier-mode `costume`. Zero ComfyUI renders required.
 *
 * Strictly SSR-safe: zero browser or Node filesystem globals.
 */
import type { ElementFormDraft, IdeogramFormDraft } from '../schema/ideogram-types.js';
import { compileAndValidateFormDraft } from '../schema/ideogram-validator.js';
import type {
  SeedMergeKind,
  SeedMergePreviousSeedInput,
  SeedMergeSeedInput,
} from '../server/seed-merge-engine.js';
import { createBlankStructuredDraft } from './ideogram-presets.js';

export const SEED_MERGE_SUITE_ID = 'seed-modifier-merge-v1';

export interface SeedMergeCueGroup {
  readonly label: string;
  /** Any matching stem/synonym (case-insensitive substring) satisfies the group. */
  readonly anyOf: readonly string[];
}

export interface SeedMergeEvalFixture {
  readonly id: string;
  readonly caseId: string;
  readonly title: string;
  readonly description: string;
  readonly seed: SeedMergeSeedInput;
  readonly mode: 'apply' | 'replace';
  readonly previousSeed?: SeedMergePreviousSeedInput;
  readonly targetElementId?: string;
  readonly allowBboxSuggestions?: boolean;
  readonly baseDraft: IdeogramFormDraft;
  /** Each group must have at least one term reflected in the merged draft. */
  readonly requiredCueGroups: readonly SeedMergeCueGroup[];
  /** Stale terms from `previousSeed` that should be removed on `replace`. */
  readonly forbiddenCues: readonly string[];
}

export interface SeedMergeScoreCheck {
  readonly label: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface SeedMergeScoreResult {
  readonly passed: boolean;
  readonly schemaValid: boolean;
  readonly nonTargetImmutable: boolean;
  readonly compactChars: number;
  readonly estimatedTokens: number;
  readonly compositeScore: number;
  readonly checks: readonly SeedMergeScoreCheck[];
  readonly compiledPrompt: string;
}

function makeHarborBaseDraft(): IdeogramFormDraft {
  const base = createBlankStructuredDraft();
  const captain: ElementFormDraft = {
    id: 'el_captain',
    type: 'obj',
    bboxEnabled: true,
    yMin: '180',
    xMin: '240',
    yMax: '900',
    xMax: '620',
    desc: 'Weathered harbor captain in a dark wool peacoat holding a brass lantern on the wooden pier',
    text: '',
    colorPalette: ['#232931', '#B5894A'],
  };
  const sign: ElementFormDraft = {
    id: 'el_sign',
    type: 'text',
    bboxEnabled: true,
    yMin: '90',
    xMin: '660',
    yMax: '210',
    xMax: '920',
    desc: 'Weathered enamel harbor signboard mounted on a timber post',
    text: 'PIER 4',
    colorPalette: ['#F3EFE6', '#1F2933'],
  };
  return {
    ...base,
    caption: {
      ...base.caption,
      highLevelDescription:
        'A weathered harbor captain holding a brass lantern stands on a sunny timber pier beside a PIER 4 signboard.',
      background: 'Sunlit coastal wooden pier overlooking calm blue water and distant sailboats.',
      lighting: 'Crisp midday sunlight with sharp shadows across the boardwalk.',
      colorPalette: ['#3A6EA5', '#D9C7B2', '#232931'],
      elements: [captain, sign],
    },
  };
}

function makeSummerLocationBaseDraft(): IdeogramFormDraft {
  const base = makeHarborBaseDraft();
  return {
    ...base,
    caption: {
      ...base.caption,
      highLevelDescription:
        'A weathered harbor captain holding a brass lantern stands on a sunlit wooden fishing pier in summer beside a PIER 4 signboard.',
      background: 'Warm wooden fishing pier surrounded by calm summer bay water and seagulls.',
      lighting: 'Bright summer noon light with high contrast and warm wooden highlights.',
    },
  };
}

function makeNightBaseDraft(): IdeogramFormDraft {
  const base = makeHarborBaseDraft();
  return {
    ...base,
    caption: {
      ...base.caption,
      highLevelDescription:
        'A weathered harbor captain stands on a dim timber pier under a starry midnight sky beside a PIER 4 signboard.',
      lighting: 'Deep midnight moonlight with dark navy shadows and faint lantern glow.',
      colorPalette: ['#0E1420', '#232931', '#B5894A'],
    },
  };
}

function makeWinterBaseDraft(): IdeogramFormDraft {
  const base = makeHarborBaseDraft();
  return {
    ...base,
    caption: {
      ...base.caption,
      highLevelDescription:
        'A weathered harbor captain stands on a frosted snow-dusted timber pier beside icy gray water and a PIER 4 signboard.',
      background: 'Snow-dusted pier piled with icicles under a pale winter sky.',
      lighting: 'Cold diffused winter overcast light.',
      colorPalette: ['#DCE4EC', '#6C7A89', '#232931'],
    },
  };
}

function makeLowAngleBaseDraft(): IdeogramFormDraft {
  const base = makeHarborBaseDraft();
  return {
    ...base,
    caption: {
      ...base.caption,
      highLevelDescription:
        'A dramatic low-angle wide shot looking upward at a harbor captain on a timber pier beside a PIER 4 signboard.',
    },
  };
}

function makeOrangeVestBaseDraft(): IdeogramFormDraft {
  const base = makeHarborBaseDraft();
  const captain = base.caption.elements[0]!;
  return {
    ...base,
    caption: {
      ...base.caption,
      elements: [
        {
          ...captain,
          desc: 'Weathered harbor captain wearing a bright orange canvas utility vest over a charcoal shirt, holding a brass lantern',
        },
        base.caption.elements[1]!,
      ],
    },
  };
}

export const SEED_MERGE_EVAL_FIXTURES: readonly SeedMergeEvalFixture[] = Object.freeze([
  {
    id: 'sm-location-apply',
    caseId: 'sm-location',
    title: 'Location Apply — Foggy Iron Pier',
    description:
      'Applies a location seed onto a sunny pier draft while keeping text sign verbatim.',
    seed: {
      id: 'seed_loc_iron_pier',
      kind: 'location',
      name: 'Foggy Iron Pier',
      descriptor:
        'Riveted rusted iron pier slick with sea spray, coiled dock lines, and dense harbor fog',
      colorPalette: ['#4A5568', '#7C5A44', '#CBD5E0'],
    },
    mode: 'apply',
    baseDraft: makeHarborBaseDraft(),
    requiredCueGroups: [
      { label: 'iron pier surface', anyOf: ['iron', 'rivet', 'rust', 'steel'] },
      { label: 'fog atmosphere', anyOf: ['fog', 'mist', 'haze'] },
    ],
    forbiddenCues: [],
  },
  {
    id: 'sm-location-replace',
    caseId: 'sm-location',
    title: 'Location Replace — Wooden Pier → Brick Lighthouse Wharf',
    description:
      'Replaces the previous sunlit wooden pier location with a rain-darkened brick wharf.',
    seed: {
      id: 'seed_loc_wharf',
      kind: 'location',
      name: 'Brick Lighthouse Wharf',
      descriptor:
        'Wet cobblestone and red-brick wharf beside a whitewashed stone lighthouse in ocean drizzle',
    },
    mode: 'replace',
    previousSeed: {
      name: 'Sunlit Wooden Pier',
      descriptor: 'Sunlit coastal wooden fishing pier overlooking calm blue water',
    },
    baseDraft: makeSummerLocationBaseDraft(),
    requiredCueGroups: [
      { label: 'brick/cobble wharf', anyOf: ['brick', 'cobble', 'wharf'] },
      { label: 'lighthouse landmark', anyOf: ['lighthouse', 'beacon'] },
    ],
    forbiddenCues: ['wooden fishing pier', 'sunny'],
  },
  {
    id: 'sm-time-apply',
    caseId: 'sm-time-of-day',
    title: 'Time of Day Apply — Golden Hour Dusk',
    description: 'Shifts midday pier lighting to low warm golden-hour sunset glow.',
    seed: {
      id: 'seed_tod_golden',
      kind: 'time_of_day',
      name: 'Golden Hour Dusk',
      descriptor:
        'Low amber sunset skimming across the horizon with long purple-blue shadows and glowing rim light',
    },
    mode: 'apply',
    baseDraft: makeHarborBaseDraft(),
    requiredCueGroups: [
      { label: 'warm sunset hue', anyOf: ['golden', 'amber', 'sunset', 'dusk'] },
      { label: 'long low-angle light', anyOf: ['long', 'rim', 'low', 'horizon'] },
    ],
    forbiddenCues: [],
  },
  {
    id: 'sm-time-replace',
    caseId: 'sm-time-of-day',
    title: 'Time of Day Replace — Midnight → Overcast Dawn',
    description: 'Replaces starry midnight lighting with pale blue-gray overcast dawn.',
    seed: {
      id: 'seed_tod_dawn',
      kind: 'time_of_day',
      name: 'Overcast Dawn',
      descriptor:
        'Pale slate-blue dawn breaking behind thin clouds with soft diffused early morning light',
    },
    mode: 'replace',
    previousSeed: {
      name: 'Starry Midnight',
      descriptor: 'Deep midnight moonlight under a starry sky',
    },
    baseDraft: makeNightBaseDraft(),
    requiredCueGroups: [
      { label: 'dawn / early morning', anyOf: ['dawn', 'morning', 'daybreak'] },
      { label: 'soft diffused light', anyOf: ['soft', 'diffused', 'overcast', 'cloud'] },
    ],
    forbiddenCues: ['midnight', 'starry'],
  },
  {
    id: 'sm-season-apply',
    caseId: 'sm-season',
    title: 'Season Apply — Late Autumn',
    description:
      'Introduces cool late-autumn atmosphere and damp fallen leaves without altering text.',
    seed: {
      id: 'seed_sea_autumn',
      kind: 'season',
      name: 'Late Autumn',
      descriptor:
        'Crisp late autumn chill with damp bronze and rust fallen leaves and brisk coastal air',
    },
    mode: 'apply',
    baseDraft: makeHarborBaseDraft(),
    requiredCueGroups: [
      { label: 'autumn cue', anyOf: ['autumn', 'fall'] },
      { label: 'leaves / crisp chill', anyOf: ['leaf', 'leaves', 'chill', 'crisp', 'bronze'] },
    ],
    forbiddenCues: [],
  },
  {
    id: 'sm-season-replace',
    caseId: 'sm-season',
    title: 'Season Replace — Winter → Early Spring',
    description: 'Replaces snow and icicles with mild early spring thaw and emerging greenery.',
    seed: {
      id: 'seed_sea_spring',
      kind: 'season',
      name: 'Early Spring',
      descriptor:
        'Mild early spring breeze, thawing mist, pale green buds along the shoreline scrub',
    },
    mode: 'replace',
    previousSeed: {
      name: 'Midwinter',
      descriptor: 'Frosted snow-dusted pier piled with icicles under a pale winter sky',
    },
    baseDraft: makeWinterBaseDraft(),
    requiredCueGroups: [
      { label: 'spring cue', anyOf: ['spring', 'thaw'] },
      { label: 'budding / mild air', anyOf: ['bud', 'green', 'mild', 'breeze'] },
    ],
    forbiddenCues: ['icicles', 'snow-dusted'],
  },
  {
    id: 'sm-composition-apply',
    caseId: 'sm-composition',
    title: 'Composition Apply — Asymmetric Rule of Thirds (bbox suggestions)',
    description:
      'Updates framing language and suggests framing bbox shifts for obj and text elements (keeping text copy verbatim).',
    seed: {
      id: 'seed_comp_thirds',
      kind: 'composition',
      name: 'Asymmetric Rule of Thirds',
      descriptor:
        'Balanced medium-wide rule-of-thirds framing placing the subject on the left third with open sea depth on the right',
    },
    mode: 'apply',
    allowBboxSuggestions: true,
    baseDraft: makeHarborBaseDraft(),
    requiredCueGroups: [
      { label: 'framing / thirds', anyOf: ['third', 'frame', 'framing', 'asymmetric', 'wide'] },
      { label: 'depth / placement', anyOf: ['left', 'right', 'depth', 'open'] },
    ],
    forbiddenCues: [],
  },
  {
    id: 'sm-composition-replace',
    caseId: 'sm-composition',
    title: 'Composition Replace — Low-Angle → Elevated Over-the-Shoulder (bbox suggestions)',
    description:
      'Replaces low-angle upward phrasing with an elevated over-the-shoulder perspective and optional framing box shifts.',
    seed: {
      id: 'seed_comp_ots',
      kind: 'composition',
      name: 'Elevated Over-the-Shoulder',
      descriptor:
        'Slightly elevated over-the-shoulder perspective angled downward toward the pier horizon',
    },
    mode: 'replace',
    previousSeed: {
      name: 'Low-Angle Hero',
      descriptor: 'Dramatic low-angle wide shot looking upward',
    },
    allowBboxSuggestions: true,
    baseDraft: makeLowAngleBaseDraft(),
    requiredCueGroups: [
      {
        label: 'over-the-shoulder / elevated',
        anyOf: ['over-the-shoulder', 'shoulder', 'elevated', 'above'],
      },
    ],
    forbiddenCues: ['low-angle', 'looking upward'],
  },
  {
    id: 'sm-costume-apply',
    caseId: 'sm-costume',
    title: 'Costume Modifier Apply — Navy Rain Slicker',
    description:
      'Applies a costume modifier to the targeted captain element without changing PIER 4.',
    seed: {
      id: 'seed_cost_slicker',
      kind: 'costume',
      name: 'Navy Rain Slicker',
      descriptor: 'Heavy waxed navy waterproof rain slicker with matte brass snap buttons',
      colorPalette: ['#1B2A4A', '#C8A15A'],
    },
    mode: 'apply',
    targetElementId: 'el_captain',
    baseDraft: makeHarborBaseDraft(),
    requiredCueGroups: [
      { label: 'navy / waterproof', anyOf: ['navy', 'waxed', 'waterproof'] },
      { label: 'rain slicker', anyOf: ['slicker', 'raincoat', 'rain'] },
    ],
    forbiddenCues: [],
  },
  {
    id: 'sm-costume-replace',
    caseId: 'sm-costume',
    title: 'Costume Modifier Replace — Orange Vest → Olive Canvas Jacket',
    description: 'Replaces the captain orange utility vest with a worn olive canvas field jacket.',
    seed: {
      id: 'seed_cost_olive',
      kind: 'costume',
      name: 'Olive Canvas Field Jacket',
      descriptor: 'Faded olive-drab canvas field jacket with bellows pockets and dark horn buttons',
      colorPalette: ['#4A5240', '#2B2B2B'],
    },
    mode: 'replace',
    previousSeed: {
      name: 'Orange Utility Vest',
      descriptor: 'Bright orange canvas utility vest',
    },
    targetElementId: 'el_captain',
    baseDraft: makeOrangeVestBaseDraft(),
    requiredCueGroups: [
      { label: 'olive / drab', anyOf: ['olive', 'drab'] },
      { label: 'canvas jacket', anyOf: ['jacket', 'bellows', 'field'] },
    ],
    forbiddenCues: ['orange canvas utility vest', 'bright orange'],
  },
]);

export function buildSeedMergeEvalCases(): readonly {
  readonly id: string;
  readonly suiteId: string;
  readonly title: string;
  readonly description: string;
  readonly topology: 'strategy-shootout';
  readonly fixtureIds: readonly string[];
  readonly targetAssertions: readonly string[];
  readonly strategies: readonly {
    readonly id: string;
    readonly label: string;
    readonly description: string;
    readonly stimulus: 'ollama-qwen4';
  }[];
}[] {
  const kinds: readonly SeedMergeKind[] = [
    'location',
    'time_of_day',
    'season',
    'composition',
    'costume',
  ];
  const titles: Readonly<Record<SeedMergeKind, string>> = {
    location: 'Location Seed Merge (Apply + Replace)',
    time_of_day: 'Time of Day Seed Merge (Apply + Replace)',
    season: 'Season Seed Merge (Apply + Replace)',
    composition: 'Composition Seed Merge (BBox-Locked Apply + Replace)',
    costume: 'Costume Modifier Merge (Targeted Apply + Replace)',
  };
  return kinds.map((kind) => {
    const caseId = `sm-${kind.replace(/_/g, '-')}`;
    const fixtures = SEED_MERGE_EVAL_FIXTURES.filter((f) => f.caseId === caseId);
    return {
      id: caseId,
      suiteId: SEED_MERGE_SUITE_ID,
      title: titles[kind],
      description: `Runs ${fixtures.length} LLM-only seed-merge fixture(s) against POST /api/ollama/merge-seed (zero ComfyUI renders).`,
      topology: 'strategy-shootout' as const,
      fixtureIds: fixtures.map((f) => f.id),
      targetAssertions: [
        '100% Ideogram 4.6 schema validity and <= 6,200 char budget',
        '100% non-target immutability (element IDs, verbatim text copy, direct mergedDraft bbox lock; composition shifts via validated suggestedBboxAdjustments)',
        'Structured cue adoption on apply and stale-cue removal on replace',
      ],
      strategies: [
        {
          id: 'qwen4-seed-merge',
          label: 'Ollama qwen4:latest Seed Merge',
          description: 'Strict per-kind JSON schema patch via POST /api/ollama/merge-seed.',
          stimulus: 'ollama-qwen4',
        },
      ],
    };
  });
}

function collectSearchableText(draft: IdeogramFormDraft, targetElementId?: string): string {
  const parts = [
    draft.caption.highLevelDescription,
    draft.caption.background,
    draft.caption.lighting,
    ...draft.caption.elements
      .filter((el) => !targetElementId || el.id === targetElementId)
      .map((el) => el.desc),
  ];
  return parts.join(' ').toLowerCase();
}

/**
 * Deterministic scorer for a merged draft returned by `POST /api/ollama/merge-seed`.
 * Enforces 100% schema validity + non-target immutability gates alongside cue checks.
 */
export function scoreSeedMergeTrial(
  fixture: SeedMergeEvalFixture,
  mergedDraft: IdeogramFormDraft,
): SeedMergeScoreResult {
  const validation = compileAndValidateFormDraft(mergedDraft);
  const checks: SeedMergeScoreCheck[] = [];

  checks.push({
    label: 'Schema validity',
    passed: validation.valid,
    detail: validation.valid
      ? 'Valid Ideogram 4.6 caption'
      : validation.errors
          .map((e) => e.message)
          .slice(0, 2)
          .join('; '),
  });

  const withinBudget = validation.stats.compactChars <= 6200;
  checks.push({
    label: 'Character budget (<= 6,200)',
    passed: withinBudget,
    detail: `${validation.stats.compactChars} chars / ~${validation.stats.estimatedTokens} tokens`,
  });

  const baseIds = fixture.baseDraft.caption.elements.map((e) => e.id).join(',');
  const mergedIds = mergedDraft.caption.elements.map((e) => e.id).join(',');
  const idsPreserved = baseIds === mergedIds;

  let textVerbatim = true;
  let bboxesLocked = true;
  for (let i = 0; i < fixture.baseDraft.caption.elements.length; i += 1) {
    const before = fixture.baseDraft.caption.elements[i]!;
    const after = mergedDraft.caption.elements[i];
    if (!after) {
      textVerbatim = false;
      bboxesLocked = false;
      break;
    }
    if (before.type === 'text' && (after.type !== 'text' || after.text !== before.text)) {
      textVerbatim = false;
    }
    if (
      before.yMin !== after.yMin ||
      before.xMin !== after.xMin ||
      before.yMax !== after.yMax ||
      before.xMax !== after.xMax
    ) {
      bboxesLocked = false;
    }
  }

  const nonTargetImmutable = idsPreserved && textVerbatim && bboxesLocked;
  checks.push({
    label: 'Non-target immutability',
    passed: nonTargetImmutable,
    detail: nonTargetImmutable
      ? 'IDs, verbatim text copy, and bboxes preserved'
      : `ids=${idsPreserved} text=${textVerbatim} bboxes=${bboxesLocked}`,
  });

  const haystack = collectSearchableText(mergedDraft, fixture.targetElementId);
  let cuesAdopted = 0;
  for (const group of fixture.requiredCueGroups) {
    const hit = group.anyOf.find((term) => haystack.includes(term.toLowerCase()));
    if (hit) cuesAdopted += 1;
    checks.push({
      label: `Cue adopted: ${group.label}`,
      passed: Boolean(hit),
      detail: hit ? `Matched "${hit}"` : `Expected one of: ${group.anyOf.join(', ')}`,
    });
  }

  let forbiddenRemovedCount = 0;
  for (const term of fixture.forbiddenCues) {
    const present = haystack.includes(term.toLowerCase());
    if (!present) forbiddenRemovedCount += 1;
    checks.push({
      label: `Stale cue removed: "${term}"`,
      passed: !present,
      detail: present ? `Still present in merged prompt` : 'Removed cleanly',
    });
  }

  const cueTotal = fixture.requiredCueGroups.length + fixture.forbiddenCues.length;
  const cueRatio = cueTotal > 0 ? (cuesAdopted + forbiddenRemovedCount) / cueTotal : 1;
  const compositeScore = Math.round(
    (validation.valid ? 35 : 0) +
      (withinBudget ? 10 : 0) +
      (nonTargetImmutable ? 25 : 0) +
      cueRatio * 30,
  );

  const passed = validation.valid && withinBudget && nonTargetImmutable && cueRatio >= 1;

  return {
    passed,
    schemaValid: validation.valid,
    nonTargetImmutable,
    compactChars: validation.stats.compactChars,
    estimatedTokens: validation.stats.estimatedTokens,
    compositeScore,
    checks,
    compiledPrompt: validation.compactPrompt,
  };
}
