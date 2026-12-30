/**
 * SSR-safe suite specification, manifest validation, and declarative scoring formulas
 * for Harvest Phase 4B (`reference-multi-fidelity-v1` — 3-arm combined multi-reference shootout).
 */
import type {
  MultiRefArmId,
  MultiRefBindingMode,
  MultiRefManifestCase,
  MultiRefProbeScores,
} from '../schema/harvest-types.js';
import type { IdeogramBBox } from '../schema/ideogram-types.js';
import type {
  EvalCaseSpec,
  EvalScoreCheck,
  EvalStrategySpec,
  EvalSuiteSpec,
  EvalTrialRecord,
} from './eval-metrics.js';

export type { MultiRefArmId, MultiRefBindingMode };

export const MULTI_REF_SUITE_ID = 'reference-multi-fidelity-v1';
export const MULTI_REF_PASS_THRESHOLD = 75;

export interface MultiRefArmSpec {
  readonly id: MultiRefArmId;
  readonly label: string;
  readonly description: string;
  readonly usesReferenceMultiLatent: boolean;
  readonly referenceMode: 'raw-bbox' | 'cutout' | null;
  readonly promptMode: 'control' | 'qwen-json';
}

export const MULTI_REF_ARMS: readonly MultiRefArmSpec[] = Object.freeze([
  {
    id: 'no-ref',
    label: 'No Ref (T2I Control)',
    description:
      'Pure text-to-image render of the input JSON prompt without ReferenceMultiLatent conditioning.',
    usesReferenceMultiLatent: false,
    referenceMode: null,
    promptMode: 'control',
  },
  {
    id: 'raw-bbox-qwen',
    label: 'Raw BBox Crop (Qwen JSON)',
    description:
      'Crops both source elements (+4%), expands input JSON prompt via Qwen4 to bind "image 1" (character) and "image 2" (costume), and renders via ReferenceMultiLatent remix.',
    usesReferenceMultiLatent: true,
    referenceMode: 'raw-bbox',
    promptMode: 'qwen-json',
  },
  {
    id: 'cutout-qwen',
    label: 'BiRefNet Cutout (#808080) (Qwen JSON)',
    description:
      'ComfyUI BiRefNet cutouts on #808080 matte for both elements, expands input JSON prompt via Qwen4 to bind "image 1" and "image 2", and renders via ReferenceMultiLatent remix.',
    usesReferenceMultiLatent: true,
    referenceMode: 'cutout',
    promptMode: 'qwen-json',
  },
]);

export function getMultiRefArmSpec(armId: MultiRefArmId): MultiRefArmSpec | undefined {
  return MULTI_REF_ARMS.find((arm) => arm.id === armId);
}

export interface MultiRefWeightEntry {
  readonly key: keyof MultiRefProbeScores;
  readonly id: string;
  readonly label: string;
  readonly weight: number;
  /** `positive`: higher noul is better; `inverted`: lower noul is better (`1 - noul`). */
  readonly polarity: 'positive' | 'inverted';
  readonly passThreshold: number;
}

/**
 * Single declarative scoring weight table keyed by `bindingMode`.
 * Both rows sum to exactly `100`.
 */
export const MULTI_REF_SCORE_WEIGHTS: Readonly<
  Record<MultiRefBindingMode, readonly MultiRefWeightEntry[]>
> = Object.freeze({
  'same-subject': Object.freeze<readonly MultiRefWeightEntry[]>([
    {
      key: 'promptBoundImage1',
      id: 'prompt_bound_image1',
      label: 'Prompt Bound "image 1"',
      weight: 5,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'promptBoundImage2',
      id: 'prompt_bound_image2',
      label: 'Prompt Bound "image 2"',
      weight: 5,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'promptDisambiguatedSlots',
      id: 'prompt_disambiguated_slots',
      label: 'Prompt Disambiguated Slots',
      weight: 5,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'characterIdentity',
      id: 'character_identity',
      label: 'Character Identity (image 1)',
      weight: 25,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'garmentFidelity',
      id: 'garment_fidelity',
      label: 'Garment Fidelity (image 2)',
      weight: 25,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'wearerFaceBleed',
      id: 'wearer_face_bleed',
      label: 'No Wearer Face Bleed',
      weight: 10,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
    {
      key: 'backgroundBleed',
      id: 'background_bleed',
      label: 'No Background Bleed',
      weight: 10,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
    {
      key: 'framingBleed',
      id: 'framing_bleed',
      label: 'No Framing Bleed',
      weight: 7.5,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
    {
      key: 'layoutLeakage',
      id: 'layout_leakage',
      label: 'No Layout Leakage',
      weight: 7.5,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
  ]),
  'cross-subject': Object.freeze<readonly MultiRefWeightEntry[]>([
    {
      key: 'promptBoundImage1',
      id: 'prompt_bound_image1',
      label: 'Prompt Bound "image 1"',
      weight: 5,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'promptBoundImage2',
      id: 'prompt_bound_image2',
      label: 'Prompt Bound "image 2"',
      weight: 5,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'promptDisambiguatedSlots',
      id: 'prompt_disambiguated_slots',
      label: 'Prompt Disambiguated Slots',
      weight: 5,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'characterIdentity',
      id: 'character_identity',
      label: 'Character Identity (image 1)',
      weight: 15,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'garmentFidelity',
      id: 'garment_fidelity',
      label: 'Garment Fidelity (image 2)',
      weight: 15,
      polarity: 'positive',
      passThreshold: 0.65,
    },
    {
      key: 'costumeBleedOntoChar',
      id: 'costume_bleed_onto_char',
      label: 'No Costume Bleed Onto Char',
      weight: 15,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
    {
      key: 'charFaceBleedOntoCostumeWearer',
      id: 'char_face_bleed_onto_costume_wearer',
      label: 'No Char Face Bleed Onto Wearer',
      weight: 15,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
    {
      key: 'wearerFaceBleed',
      id: 'wearer_face_bleed',
      label: 'No Wearer Face Bleed',
      weight: 10,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
    {
      key: 'backgroundBleed',
      id: 'background_bleed',
      label: 'No Background Bleed',
      weight: 5,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
    {
      key: 'framingBleed',
      id: 'framing_bleed',
      label: 'No Framing Bleed',
      weight: 5,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
    {
      key: 'layoutLeakage',
      id: 'layout_leakage',
      label: 'No Layout Leakage',
      weight: 5,
      polarity: 'inverted',
      passThreshold: 0.7,
    },
  ]),
});

export interface MultiRefValidationIssue {
  readonly caseId: string;
  readonly message: string;
}

function isValidBBox(bbox: IdeogramBBox): boolean {
  const [yMin, xMin, yMax, xMax] = bbox;
  return (
    Number.isFinite(yMin) &&
    Number.isFinite(xMin) &&
    Number.isFinite(yMax) &&
    Number.isFinite(xMax) &&
    yMin >= 0 &&
    xMin >= 0 &&
    yMax <= 1000 &&
    xMax <= 1000 &&
    yMin < yMax &&
    xMin < xMax
  );
}

/**
 * Validates manifest invariants:
 * - exactly 2 slots (`slotIndex` 1 and 2)
 * - strictly disjoint `fixtureId` and `contentHash` across slots in each case
 * - valid `[y_min, x_min, y_max, x_max]` bboxes in `0..1000`
 * - parseable `targetPrompt` JSON with valid `targetElementIndex`
 */
export function validateMultiRefManifest(
  cases: readonly MultiRefManifestCase[],
): readonly MultiRefValidationIssue[] {
  const issues: MultiRefValidationIssue[] = [];
  const seenCaseIds = new Set<string>();

  for (const c of cases) {
    if (seenCaseIds.has(c.id)) {
      issues.push({ caseId: c.id, message: `Duplicate case id "${c.id}".` });
    }
    seenCaseIds.add(c.id);

    if (c.slots.length !== 2) {
      issues.push({
        caseId: c.id,
        message: `Expected exactly 2 slots, got ${c.slots.length}.`,
      });
      continue;
    }

    const s1 = c.slots.find((s) => s.slotIndex === 1);
    const s2 = c.slots.find((s) => s.slotIndex === 2);
    if (!s1 || !s2) {
      issues.push({
        caseId: c.id,
        message: 'Slots must contain slotIndex 1 and slotIndex 2.',
      });
      continue;
    }

    if (s1.fixtureId === s2.fixtureId) {
      issues.push({
        caseId: c.id,
        message: `Slots must use disjoint fixtureIds (both use "${s1.fixtureId}").`,
      });
    }
    if (s1.contentHash && s2.contentHash && s1.contentHash === s2.contentHash) {
      issues.push({
        caseId: c.id,
        message: `Slots must use disjoint contentHashes.`,
      });
    }

    let parsedElements: unknown[] | null = null;
    try {
      const parsed = JSON.parse(c.targetPrompt) as {
        compositional_deconstruction?: { elements?: unknown[] };
      };
      if (Array.isArray(parsed.compositional_deconstruction?.elements)) {
        parsedElements = parsed.compositional_deconstruction.elements;
      } else {
        issues.push({
          caseId: c.id,
          message: 'targetPrompt missing compositional_deconstruction.elements array.',
        });
      }
    } catch {
      issues.push({ caseId: c.id, message: 'targetPrompt is not valid JSON.' });
    }

    for (const slot of [s1, s2]) {
      if (!isValidBBox(slot.bbox)) {
        issues.push({
          caseId: c.id,
          message: `Slot ${slot.slotIndex} has invalid source bbox [${slot.bbox.join(', ')}].`,
        });
      }
      if (!isValidBBox(slot.targetBBox)) {
        issues.push({
          caseId: c.id,
          message: `Slot ${slot.slotIndex} has invalid targetBBox [${slot.targetBBox.join(', ')}].`,
        });
      }
      if (slot.wearerBBox && !isValidBBox(slot.wearerBBox)) {
        issues.push({
          caseId: c.id,
          message: `Slot ${slot.slotIndex} has invalid wearerBBox [${slot.wearerBBox.join(', ')}].`,
        });
      }
      if (
        parsedElements &&
        (slot.targetElementIndex < 0 || slot.targetElementIndex >= parsedElements.length)
      ) {
        issues.push({
          caseId: c.id,
          message: `Slot ${slot.slotIndex} targetElementIndex ${slot.targetElementIndex} out of range (0..${Math.max(0, parsedElements.length - 1)}).`,
        });
      }
    }
  }

  return issues;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function armToStrategy(arm: MultiRefArmSpec): EvalStrategySpec {
  return {
    id: arm.id,
    label: arm.label,
    description: arm.description,
    stimulus: 'static-json',
    usesReferenceMultiLatent: arm.usesReferenceMultiLatent,
  };
}

export function buildMultiRefCasesFromManifest(
  manifestCases: readonly MultiRefManifestCase[],
): readonly EvalCaseSpec[] {
  return manifestCases.map((item) => ({
    id: item.id,
    suiteId: MULTI_REF_SUITE_ID,
    title: item.title,
    description: `${item.bindingMode === 'same-subject' ? 'Same-subject' : 'Cross-subject'} (${item.slots.map((s) => `${s.role}:${s.fixtureId}`).join(' + ')}) → ${item.targetSettingSummary}`,
    topology: 'strategy-shootout' as const,
    fixtureIds: item.slots.map((s) => s.fixtureId),
    referenceBBoxes: item.slots.map((s) => s.targetBBox),
    targetAssertions:
      item.bindingMode === 'same-subject'
        ? [
            'Prompt binds image 1 & image 2 cleanly without slot conflation (15 pts)',
            'Preserves character identity from image 1 (25 pts)',
            'Preserves garment fidelity from image 2 (25 pts)',
            'Avoids wearer face bleed, background bleed, framing bleed & layout leakage (35 pts)',
          ]
        : [
            'Prompt binds image 1 & image 2 cleanly to separate subjects (15 pts)',
            'Preserves character identity (15 pts) & garment fidelity (15 pts)',
            'Prevents cross-subject costume bleed & face bleed (30 pts)',
            'Avoids wearer face bleed, background bleed, framing bleed & layout leakage (25 pts)',
          ],
    strategies: MULTI_REF_ARMS.map(armToStrategy),
  }));
}

export function buildMultiRefSuiteSpec(
  manifestCases: readonly MultiRefManifestCase[] = [],
): EvalSuiteSpec {
  return {
    id: MULTI_REF_SUITE_ID,
    title: '13. Combined Multi-Reference Shootout',
    category: 'harvest',
    trackKind: 'reference-multi-fidelity',
    summary:
      '5-wave shootout pairing character (image 1) + costume (image 2) via ReferenceMultiLatent remix across same-subject and cross-subject binding modes, comparing No Ref, Raw BBox Crop (Qwen JSON), and BiRefNet Cutout (#808080) (Qwen JSON) with a unified 3-image d1-omni:2b judge.',
    cases: buildMultiRefCasesFromManifest(manifestCases),
  };
}

export interface MultiRefScoreResult {
  readonly compositeScore: number;
  readonly passed: boolean;
  readonly scoreBreakdown: readonly EvalScoreCheck[];
  readonly bindingPrimaryAvg: number | null;
}

export function scoreMultiRefTrial(
  bindingMode: MultiRefBindingMode,
  scores: MultiRefProbeScores,
  opts?: {
    readonly bindingLiftVsNoRef?: number | null;
    readonly slotDriftSummary?: string;
  },
): MultiRefScoreResult {
  const weights = MULTI_REF_SCORE_WEIGHTS[bindingMode];
  const breakdown: EvalScoreCheck[] = [];
  let totalEarned = 0;
  let totalMax = 0;

  for (const entry of weights) {
    const raw = scores[entry.key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      continue;
    }
    const effective = entry.polarity === 'inverted' ? clamp01(1 - raw) : clamp01(raw);
    const earned = Number((effective * entry.weight).toFixed(2));
    totalEarned += earned;
    totalMax += entry.weight;
    breakdown.push({
      id: entry.id,
      label: entry.label,
      earned,
      max: entry.weight,
      passed: effective >= entry.passThreshold,
      kind: 'points',
      reason:
        entry.polarity === 'inverted'
          ? `1 - noul(${raw.toFixed(3)}) = ${effective.toFixed(3)}`
          : `d1-omni:2b noul=${raw.toFixed(3)}`,
    });
  }

  const charId = typeof scores.characterIdentity === 'number' ? scores.characterIdentity : null;
  const garmentFid = typeof scores.garmentFidelity === 'number' ? scores.garmentFidelity : null;
  const bindingPrimaryAvg =
    charId !== null && garmentFid !== null
      ? Number(((charId + garmentFid) / 2).toFixed(4))
      : (charId ?? garmentFid);

  if (typeof opts?.bindingLiftVsNoRef === 'number') {
    const lift = opts.bindingLiftVsNoRef;
    breakdown.push({
      id: 'binding-lift-vs-noref',
      label: 'Binding Lift vs No-Ref',
      earned: 0,
      max: 0,
      passed: lift >= 0,
      kind: 'info',
      reason: `${lift >= 0 ? '+' : ''}${lift.toFixed(3)} vs no-ref control`,
    });
  }

  if (opts?.slotDriftSummary) {
    breakdown.push({
      id: 'oklab-chroma-drift',
      label: 'OKLab Chroma Drift (a*, b*)',
      earned: 0,
      max: 0,
      passed: true,
      kind: 'info',
      reason: opts.slotDriftSummary,
    });
  }

  const compositeScore = totalMax > 0 ? Number(((totalEarned / totalMax) * 100).toFixed(1)) : 0;
  return {
    compositeScore,
    passed: compositeScore >= MULTI_REF_PASS_THRESHOLD,
    scoreBreakdown: breakdown,
    bindingPrimaryAvg,
  };
}

function getBindingPrimaryAvg(scores?: MultiRefProbeScores): number | null {
  if (!scores) return null;
  const c = typeof scores.characterIdentity === 'number' ? scores.characterIdentity : null;
  const g = typeof scores.garmentFidelity === 'number' ? scores.garmentFidelity : null;
  if (c !== null && g !== null) return (c + g) / 2;
  return c ?? g;
}

/**
 * Post-pass helper that computes `bindingLiftVsNoRef` for every multi-ref trial
 * relative to the matching `no-ref` control trial for the same `(caseId, seed)`.
 */
export function attachMultiRefLiftAcrossTrials(
  trials: readonly EvalTrialRecord[],
): readonly EvalTrialRecord[] {
  const controlByCaseSeed = new Map<string, number>();
  for (const t of trials) {
    const audit = t.multiRefAudit;
    if (!audit || audit.armId !== 'no-ref') continue;
    const avg = getBindingPrimaryAvg(audit.scores);
    if (avg !== null) {
      controlByCaseSeed.set(`${audit.caseId}::${t.seed}`, avg);
    }
  }

  return trials.map((t) => {
    const audit = t.multiRefAudit;
    if (!audit) return t;
    const controlAvg = controlByCaseSeed.get(`${audit.caseId}::${t.seed}`);
    const armAvg = getBindingPrimaryAvg(audit.scores);
    const lift =
      audit.armId === 'no-ref'
        ? 0
        : typeof controlAvg === 'number' && typeof armAvg === 'number'
          ? Number((armAvg - controlAvg).toFixed(4))
          : null;

    if (lift === audit.bindingLiftVsNoRef) return t;

    const existingBreakdown = t.scoreBreakdown ?? [];
    const filteredBreakdown = existingBreakdown.filter((c) => c.id !== 'binding-lift-vs-noref');
    const updatedBreakdown: readonly EvalScoreCheck[] =
      lift !== null
        ? [
            ...filteredBreakdown,
            {
              id: 'binding-lift-vs-noref',
              label: 'Binding Lift vs No-Ref',
              earned: 0,
              max: 0,
              passed: lift >= 0,
              kind: 'info',
              reason: `${lift >= 0 ? '+' : ''}${lift.toFixed(3)} vs no-ref control`,
            },
          ]
        : filteredBreakdown;

    return {
      ...t,
      scoreBreakdown: updatedBreakdown,
      multiRefAudit: {
        ...audit,
        bindingLiftVsNoRef: lift,
      },
    };
  });
}
