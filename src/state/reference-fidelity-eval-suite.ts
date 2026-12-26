/**
 * SSR-safe suite specification and scoring formulas for Harvest Phase 4A
 * (`reference-fidelity-v1` — 5-arm `ReferenceMultiLatent` shootout).
 */
import type {
  ReferenceDerivationMode,
  ReferenceEntityKind,
  ReferenceFidelityAuditMetrics,
  ReferenceFidelityManifestCase,
  ReferenceFidelityProbeResult,
} from '../schema/harvest-types.js';
import type {
  EvalCaseSpec,
  EvalScoreCheck,
  EvalStrategySpec,
  EvalSuiteSpec,
} from './eval-metrics.js';

export const REFERENCE_FIDELITY_SUITE_ID = 'reference-fidelity-v1';
export const REFERENCE_FIDELITY_PASS_THRESHOLD = 75;

export type ReferenceFidelityArmId = 'no-ref' | ReferenceDerivationMode;

export const REFERENCE_FIDELITY_ARMS: readonly {
  readonly id: ReferenceFidelityArmId;
  readonly label: string;
  readonly description: string;
  readonly usesReferenceMultiLatent: boolean;
}[] = Object.freeze([
  {
    id: 'no-ref',
    label: 'No Ref (T2I Control)',
    description: 'Pure text-to-image target render without ReferenceMultiLatent conditioning.',
    usesReferenceMultiLatent: false,
  },
  {
    id: 'raw-bbox',
    label: 'Raw BBox Crop',
    description: 'Padded raw pixel crop (+4%) passed directly to ReferenceMultiLatent.',
    usesReferenceMultiLatent: true,
  },
  {
    id: 'cutout',
    label: 'BiRefNet Cutout (#808080)',
    description: 'ComfyUI BiRefNet cutout alpha-composited onto neutral #808080 RGB matte.',
    usesReferenceMultiLatent: true,
  },
  {
    id: 'rerender-edit',
    label: 'Rerender (Edit Pass)',
    description:
      'Single-step Ideogram 4.6 instruction_caption isolation plate on flat #808080 studio backdrop.',
    usesReferenceMultiLatent: true,
  },
  {
    id: 'rerender-qwen4-ref',
    label: 'Rerender (Qwen4 + Ref)',
    description:
      'Two-step Qwen4 standalone prompt extraction + pixel-conditioned Ideogram 4.6 isolation plate.',
    usesReferenceMultiLatent: true,
  },
]);

/**
 * Converts a target T2I JSON caption manifest case into an Ideogram 4.6 native
 * `instruction_caption` envelope that explicitly binds positional `"image 1"`
 * for `ReferenceMultiLatent` conditioning (no bounding boxes).
 */
export function buildReferenceConditionedInstructionPrompt(
  manifestCase: ReferenceFidelityManifestCase,
): string {
  const cleanLabel = manifestCase.entityLabel.trim() || manifestCase.entityKind;
  const targetSetting = manifestCase.targetSettingSummary.trim() || 'the target scene';

  let targetHld = targetSetting;
  let targetBg = targetSetting;
  let targetElementDesc = '';
  const styleParts: string[] = [];

  try {
    const parsed = JSON.parse(manifestCase.targetPrompt) as Record<string, unknown>;
    if (typeof parsed.high_level_description === 'string' && parsed.high_level_description.trim()) {
      targetHld = parsed.high_level_description.trim();
    }
    const cd = parsed.compositional_deconstruction as Record<string, unknown> | undefined;
    if (cd && typeof cd === 'object') {
      if (typeof cd.background === 'string' && cd.background.trim()) {
        targetBg = cd.background.trim();
      }
      if (Array.isArray(cd.elements)) {
        const first = cd.elements[0] as Record<string, unknown> | undefined;
        if (first && typeof first.desc === 'string' && first.desc.trim()) {
          targetElementDesc = first.desc.trim();
        }
      }
    }
    const sd = parsed.style_description as Record<string, unknown> | undefined;
    if (sd && typeof sd === 'object') {
      if (typeof sd.aesthetics === 'string' && sd.aesthetics.trim()) {
        styleParts.push(sd.aesthetics.trim());
      }
      if (typeof sd.lighting === 'string' && sd.lighting.trim()) {
        styleParts.push(sd.lighting.trim());
      }
      if (typeof sd.photo === 'string' && sd.photo.trim()) {
        styleParts.push(sd.photo.trim());
      } else if (typeof sd.art_style === 'string' && sd.art_style.trim()) {
        styleParts.push(sd.art_style.trim());
      }
      if (Array.isArray(sd.color_palette) && sd.color_palette.length > 0) {
        const hexes = sd.color_palette
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .join(', ');
        if (hexes) {
          styleParts.push(`Color palette: ${hexes}`);
        }
      }
    }
  } catch {
    // Fallback cleanly to manifest summaries when targetPrompt is not T2I JSON
  }

  const styleChangeDesc =
    styleParts.length > 0
      ? `Replace the source lighting, camera look, and color grade from image 1 with: ${styleParts.join('; ')}.`
      : `Replace the source lighting and color grade from image 1 to match ${targetSetting}.`;

  if (manifestCase.entityKind === 'costume') {
    const garmentPlacement = targetElementDesc
      ? `Put the exact ${cleanLabel} from image 1 onto the new subject: ${targetElementDesc} Do not keep the original wearer's face, head, hair, hands, or body from image 1.`
      : `Dress a new subject in the exact ${cleanLabel} from image 1 inside ${targetSetting}. Do not keep the original wearer's face, head, hair, hands, or body from image 1.`;
    return JSON.stringify({
      instruction_caption: {
        high_level_instruction: `Use the exact ${cleanLabel} from image 1 worn by a new subject in a new scene: ${targetHld}`,
        content_change_instructions: [
          {
            type: 'object_reference:object_modify',
            desc: garmentPlacement,
          },
          {
            type: 'background_variation',
            desc: `Replace the entire original background and setting from image 1 with: ${targetBg}`,
          },
        ],
        content_that_stay_the_same: [
          {
            type: 'object_reference:object_same',
            desc: `Preserve the exact fabric, weave, cut, seam construction, collar, closures, colors, patterns, and surface details of the ${cleanLabel} from image 1.`,
          },
        ],
        style_change_instructions: [
          {
            type: 'style_change',
            desc: styleChangeDesc,
          },
        ],
        style_that_stay_the_same: [],
      },
    });
  }

  const characterPlacement = targetElementDesc
    ? `Place the person from image 1 into the new scene, pose, and wardrobe: ${targetElementDesc}`
    : `Place ${cleanLabel} from image 1 into ${targetSetting}.`;
  return JSON.stringify({
    instruction_caption: {
      high_level_instruction: `Place the character (${cleanLabel}) from image 1 into a new scene: ${targetHld}`,
      content_change_instructions: [
        {
          type: 'character_reference:character_modify',
          desc: characterPlacement,
        },
        {
          type: 'background_variation',
          desc: `Replace the entire original background, props, and framing from image 1 with: ${targetBg}`,
        },
      ],
      content_that_stay_the_same: [
        {
          type: 'character_reference:character_same',
          desc: `Preserve the exact facial identity, facial structure, eyes, nose, mouth, hair, age, and distinctive features of ${cleanLabel} from image 1.`,
        },
      ],
      style_change_instructions: [
        {
          type: 'style_change',
          desc: styleChangeDesc,
        },
      ],
      style_that_stay_the_same: [],
    },
  });
}

function armToStrategy(arm: (typeof REFERENCE_FIDELITY_ARMS)[number]): EvalStrategySpec {
  return {
    id: arm.id,
    label: arm.label,
    description: arm.description,
    stimulus: 'static-json',
    usesReferenceMultiLatent: arm.usesReferenceMultiLatent,
  };
}

export function buildReferenceFidelityCasesFromManifest(
  manifestCases: readonly ReferenceFidelityManifestCase[],
): readonly EvalCaseSpec[] {
  return manifestCases.map((item) => ({
    id: item.id,
    suiteId: REFERENCE_FIDELITY_SUITE_ID,
    title: item.title,
    description: `${item.entityKind === 'costume' ? 'Costume' : 'Character'} (${item.stratum}) from ${item.fixtureId} → ${item.targetSettingSummary}`,
    topology: 'strategy-shootout' as const,
    fixtureIds: [item.fixtureId],
    referenceBBoxes: [item.targetBBox],
    targetAssertions:
      item.entityKind === 'costume'
        ? [
            'Preserves garment cut, color, pattern, and fabric details (30 pts / 40 pts without wearerBBox)',
            'Avoids leaking original wearer face/identity (20 pts when wearerBBox present)',
            'Avoids leaking source setting background (25 pts / 30 pts)',
            'Avoids #808080 matte halos or tight crop framing bleed (25 pts / 30 pts)',
          ]
        : [
            'Preserves character facial likeness and distinctive features (45 pts)',
            'Avoids leaking source setting background (30 pts)',
            'Avoids #808080 matte halos or tight crop framing bleed (25 pts)',
          ],
    strategies: REFERENCE_FIDELITY_ARMS.map(armToStrategy),
  }));
}

export function buildReferenceFidelitySuiteSpec(
  manifestCases: readonly ReferenceFidelityManifestCase[] = [],
): EvalSuiteSpec {
  return {
    id: REFERENCE_FIDELITY_SUITE_ID,
    title: '12. ReferenceMultiLatent Fidelity Shootout',
    category: 'harvest',
    trackKind: 'reference-fidelity',
    summary:
      '5-wave VRAM-batched shootout comparing 4 pixel-preserving derivation modes (raw-bbox, BiRefNet cutout on #808080, rerender-edit, rerender-qwen4-ref) conditioned via native instruction_caption ("image 1") against a no-ref T2I control for character and garment-only costume references.',
    cases: buildReferenceFidelityCasesFromManifest(manifestCases),
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export interface ScoredReferenceFidelityOutcome {
  readonly compositeScore: number;
  readonly passed: boolean;
  readonly scoreBreakdown: readonly EvalScoreCheck[];
  readonly auditPatch: Partial<ReferenceFidelityAuditMetrics>;
}

/**
 * Computes the weighted composite score (0–100) and breakdown checks for a single
 * Phase 4A reference-fidelity trial.
 *
 * Weights:
 * - `character`: identity 45, no background bleed 30, no framing bleed 25.
 * - `costume` (with `wearerBBox`): garment fidelity 30, no wearer face bleed 20,
 *   no background bleed 25, no framing bleed 25.
 * - `costume` (without `wearerBBox`): garment fidelity 40, no background bleed 30,
 *   no framing bleed 30.
 *
 * Bleed probes invert polarity (`1 - noul`) so lower bleed yields higher score.
 */
export function scoreReferenceFidelityTrial(params: {
  readonly entityKind: ReferenceEntityKind;
  readonly hasWearerBBox: boolean;
  readonly probe: ReferenceFidelityProbeResult;
  readonly noRefIdentityNoul?: number | null;
}): ScoredReferenceFidelityOutcome {
  const { entityKind, hasWearerBBox, probe, noRefIdentityNoul } = params;
  const breakdown: EvalScoreCheck[] = [];

  if (!probe.available) {
    if (probe.oklabChromaDrift !== null && probe.oklabChromaDrift !== undefined) {
      breakdown.push({
        id: 'oklab-chroma-drift',
        label: 'OKLab Chroma Drift (a*, b*)',
        earned: 0,
        max: 0,
        passed: true,
        kind: 'info',
        reason: `Chroma Δ ${probe.oklabChromaDrift.toFixed(4)} · Full ΔE ${(probe.oklabFullDeltaE ?? 0).toFixed(4)}`,
      });
    }
    return {
      compositeScore: 0,
      passed: false,
      scoreBreakdown: breakdown,
      auditPatch: {
        oklabChromaDrift: probe.oklabChromaDrift ?? null,
        oklabFullDeltaE: probe.oklabFullDeltaE ?? null,
        sourceSwatches: probe.sourceSwatches,
        targetSwatches: probe.targetSwatches,
        imagesSentToJudge: probe.imagesSentToJudge,
      },
    };
  }

  let totalEarned = 0;
  let totalMax = 0;

  if (entityKind === 'costume') {
    const useWearer = hasWearerBBox && typeof probe.wearerFaceBleedNoul === 'number';
    const wGarment = useWearer ? 30 : 40;
    const wWearer = useWearer ? 20 : 0;
    const wBg = useWearer ? 25 : 30;
    const wFrame = useWearer ? 25 : 30;

    if (typeof probe.garmentFidelityNoul === 'number') {
      const earned = Number((clamp01(probe.garmentFidelityNoul) * wGarment).toFixed(2));
      totalEarned += earned;
      totalMax += wGarment;
      breakdown.push({
        id: 'garment_fidelity',
        label: 'Garment Fidelity',
        earned,
        max: wGarment,
        passed: probe.garmentFidelityNoul >= 0.65,
        kind: 'points',
        reason: `d1-omni:2b noul=${probe.garmentFidelityNoul.toFixed(3)}`,
      });
    }
    if (useWearer && typeof probe.wearerFaceBleedNoul === 'number') {
      const noBleed = clamp01(1 - probe.wearerFaceBleedNoul);
      const earned = Number((noBleed * wWearer).toFixed(2));
      totalEarned += earned;
      totalMax += wWearer;
      breakdown.push({
        id: 'wearer_face_bleed',
        label: 'No Wearer Face Bleed',
        earned,
        max: wWearer,
        passed: noBleed >= 0.7,
        kind: 'points',
        reason: `1 - noul(${probe.wearerFaceBleedNoul.toFixed(3)}) = ${noBleed.toFixed(3)}`,
      });
    }
    if (typeof probe.backgroundBleedNoul === 'number') {
      const noBgBleed = clamp01(1 - probe.backgroundBleedNoul);
      const earned = Number((noBgBleed * wBg).toFixed(2));
      totalEarned += earned;
      totalMax += wBg;
      breakdown.push({
        id: 'background_bleed',
        label: 'No Background Bleed',
        earned,
        max: wBg,
        passed: noBgBleed >= 0.7,
        kind: 'points',
        reason: `1 - noul(${probe.backgroundBleedNoul.toFixed(3)}) = ${noBgBleed.toFixed(3)}`,
      });
    }
    if (typeof probe.framingBleedNoul === 'number') {
      const noFramingBleed = clamp01(1 - probe.framingBleedNoul);
      const earned = Number((noFramingBleed * wFrame).toFixed(2));
      totalEarned += earned;
      totalMax += wFrame;
      breakdown.push({
        id: 'framing_bleed',
        label: 'No Framing Bleed',
        earned,
        max: wFrame,
        passed: noFramingBleed >= 0.7,
        kind: 'points',
        reason: `1 - noul(${probe.framingBleedNoul.toFixed(3)}) = ${noFramingBleed.toFixed(3)}`,
      });
    }
  } else {
    if (typeof probe.identityNoul === 'number') {
      const earned = Number((clamp01(probe.identityNoul) * 45).toFixed(2));
      totalEarned += earned;
      totalMax += 45;
      breakdown.push({
        id: 'visual_identity',
        label: 'Visual Identity',
        earned,
        max: 45,
        passed: probe.identityNoul >= 0.65,
        kind: 'points',
        reason: `d1-omni:2b noul=${probe.identityNoul.toFixed(3)}`,
      });
    }
    if (typeof probe.backgroundBleedNoul === 'number') {
      const noBgBleed = clamp01(1 - probe.backgroundBleedNoul);
      const earned = Number((noBgBleed * 30).toFixed(2));
      totalEarned += earned;
      totalMax += 30;
      breakdown.push({
        id: 'background_bleed',
        label: 'No Background Bleed',
        earned,
        max: 30,
        passed: noBgBleed >= 0.7,
        kind: 'points',
        reason: `1 - noul(${probe.backgroundBleedNoul.toFixed(3)}) = ${noBgBleed.toFixed(3)}`,
      });
    }
    if (typeof probe.framingBleedNoul === 'number') {
      const noFramingBleed = clamp01(1 - probe.framingBleedNoul);
      const earned = Number((noFramingBleed * 25).toFixed(2));
      totalEarned += earned;
      totalMax += 25;
      breakdown.push({
        id: 'framing_bleed',
        label: 'No Framing Bleed',
        earned,
        max: 25,
        passed: noFramingBleed >= 0.7,
        kind: 'points',
        reason: `1 - noul(${probe.framingBleedNoul.toFixed(3)}) = ${noFramingBleed.toFixed(3)}`,
      });
    }
  }

  const armPrimary =
    entityKind === 'costume' ? (probe.garmentFidelityNoul ?? null) : (probe.identityNoul ?? null);
  const identityLiftVsNoRef =
    typeof armPrimary === 'number' && typeof noRefIdentityNoul === 'number'
      ? Number((armPrimary - noRefIdentityNoul).toFixed(4))
      : null;

  if (identityLiftVsNoRef !== null) {
    breakdown.push({
      id: 'identity-lift-vs-noref',
      label: 'Identity Lift vs No-Ref',
      earned: 0,
      max: 0,
      passed: identityLiftVsNoRef >= 0,
      kind: 'info',
      reason: `${identityLiftVsNoRef >= 0 ? '+' : ''}${identityLiftVsNoRef.toFixed(3)} vs no-ref control`,
    });
  }

  if (probe.oklabChromaDrift !== null && probe.oklabChromaDrift !== undefined) {
    breakdown.push({
      id: 'oklab-chroma-drift',
      label: 'OKLab Chroma Drift (a*, b*)',
      earned: 0,
      max: 0,
      passed: true,
      kind: 'info',
      reason: `Chroma Δ ${probe.oklabChromaDrift.toFixed(4)} · Full ΔE ${(probe.oklabFullDeltaE ?? 0).toFixed(4)}`,
    });
  }

  const compositeScore = totalMax > 0 ? Number(((totalEarned / totalMax) * 100).toFixed(1)) : 0;

  return {
    compositeScore,
    passed: compositeScore >= REFERENCE_FIDELITY_PASS_THRESHOLD,
    scoreBreakdown: breakdown,
    auditPatch: {
      identityNoul: probe.identityNoul ?? null,
      garmentFidelityNoul: probe.garmentFidelityNoul ?? null,
      wearerFaceBleedNoul: probe.wearerFaceBleedNoul ?? null,
      backgroundBleedNoul: probe.backgroundBleedNoul ?? null,
      framingBleedNoul: probe.framingBleedNoul ?? null,
      identityLiftVsNoRef,
      oklabChromaDrift: probe.oklabChromaDrift ?? null,
      oklabFullDeltaE: probe.oklabFullDeltaE ?? null,
      sourceSwatches: probe.sourceSwatches,
      targetSwatches: probe.targetSwatches,
      imagesSentToJudge: probe.imagesSentToJudge,
    },
  };
}
