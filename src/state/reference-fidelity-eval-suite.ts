/**
 * SSR-safe suite specification and scoring formulas for Harvest Phase 4A
 * (`reference-fidelity-v1` — 7-arm `ReferenceMultiLatent` shootout).
 */
import type {
  ReferenceDerivationMode,
  ReferenceEntityKind,
  ReferenceFidelityArmId,
  ReferenceFidelityAuditMetrics,
  ReferenceFidelityManifestCase,
  ReferenceFidelityProbeResult,
  ReferenceFidelityPromptMode,
} from '../schema/harvest-types.js';
import type {
  EvalCaseSpec,
  EvalScoreCheck,
  EvalStrategySpec,
  EvalSuiteSpec,
} from './eval-metrics.js';

export type { ReferenceFidelityArmId };

export const REFERENCE_FIDELITY_SUITE_ID = 'reference-fidelity-v1';
export const REFERENCE_FIDELITY_PASS_THRESHOLD = 75;

export interface ReferenceFidelityArmSpec {
  readonly id: ReferenceFidelityArmId;
  readonly label: string;
  readonly description: string;
  readonly usesReferenceMultiLatent: boolean;
  readonly referenceMode: ReferenceDerivationMode | null;
  readonly promptMode: ReferenceFidelityPromptMode;
}

export const REFERENCE_FIDELITY_ARMS: readonly ReferenceFidelityArmSpec[] = Object.freeze([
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
      'Crops element (+4%) from source, expands input JSON prompt via Qwen4 to bind "image 1", and renders as structured JSON (not edit prompt).',
    usesReferenceMultiLatent: true,
    referenceMode: 'raw-bbox',
    promptMode: 'qwen-json',
  },
  {
    id: 'raw-bbox-edit',
    label: 'Raw BBox Crop (Edit Prompt)',
    description:
      'Crops element (+4%) from source and edits input prompt into an instruction_caption referencing "image 1".',
    usesReferenceMultiLatent: true,
    referenceMode: 'raw-bbox',
    promptMode: 'edit-instruction',
  },
  {
    id: 'cutout-qwen',
    label: 'BiRefNet Cutout (#808080) (Qwen JSON)',
    description:
      'ComfyUI BiRefNet cutout on #808080 matte, expands input JSON prompt via Qwen4 to bind "image 1", and renders as structured JSON (not edit prompt).',
    usesReferenceMultiLatent: true,
    referenceMode: 'cutout',
    promptMode: 'qwen-json',
  },
  {
    id: 'cutout-edit',
    label: 'BiRefNet Cutout (#808080) (Edit Prompt)',
    description:
      'ComfyUI BiRefNet cutout on #808080 matte and edits input prompt into an instruction_caption referencing "image 1".',
    usesReferenceMultiLatent: true,
    referenceMode: 'cutout',
    promptMode: 'edit-instruction',
  },
  {
    id: 'rerender-isolate-qwen',
    label: 'Rerender (Isolate Pass) (Qwen JSON)',
    description:
      'Image Edit isolates element onto flat #808080 backdrop, expands input JSON prompt via Qwen4 to bind "image 1", and renders as structured JSON (not edit prompt).',
    usesReferenceMultiLatent: true,
    referenceMode: 'rerender-edit',
    promptMode: 'qwen-json',
  },
  {
    id: 'rerender-isolate-edit',
    label: 'Rerender (Isolate Pass) (Edit Prompt)',
    description:
      'Image Edit isolates element onto flat #808080 backdrop and edits input prompt into an instruction_caption referencing "image 1".',
    usesReferenceMultiLatent: true,
    referenceMode: 'rerender-edit',
    promptMode: 'edit-instruction',
  },
]);

export function getReferenceFidelityArmSpec(
  armId: ReferenceFidelityArmId,
): ReferenceFidelityArmSpec | undefined {
  return REFERENCE_FIDELITY_ARMS.find((arm) => arm.id === armId);
}

/**
 * Converts a target T2I JSON caption ("input prompt") into an Ideogram 4.6 native
 * `instruction_caption` envelope that explicitly binds positional `"image 1"`
 * for `ReferenceMultiLatent` edit-mode conditioning (no bounding boxes).
 */
export function buildReferenceConditionedInstructionPrompt(
  manifestCase: ReferenceFidelityManifestCase,
  referenceMode: ReferenceDerivationMode = 'raw-bbox',
): string {
  const cleanLabel = manifestCase.entityLabel.trim() || manifestCase.entityKind;
  const targetSetting = manifestCase.targetSettingSummary.trim() || 'the target scene';

  const plateSourceNote =
    referenceMode === 'cutout'
      ? 'image 1 (BiRefNet cutout on flat #808080 gray matte; discard the flat gray matte)'
      : referenceMode === 'rerender-edit'
        ? 'image 1 (isolated studio rerender on flat #808080 gray backdrop; discard the flat studio backdrop)'
        : 'image 1 (raw cropped source photo; discard all original background and surrounding clutter)';
  const discardBackgroundDesc =
    referenceMode === 'cutout'
      ? `Discard the flat neutral #808080 cutout matte from image 1 and place the subject into:`
      : referenceMode === 'rerender-edit'
        ? `Discard the flat neutral #808080 studio backdrop from image 1 and place the subject into:`
        : `Replace the entire original background, props, and framing from image 1 with:`;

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
      ? `Put the exact ${cleanLabel} from ${plateSourceNote} onto the new subject: ${targetElementDesc} Do not keep the original wearer's face, head, hair, hands, or body from image 1.`
      : `Dress a new subject in the exact ${cleanLabel} from ${plateSourceNote} inside ${targetSetting}. Do not keep the original wearer's face, head, hair, hands, or body from image 1.`;
    return JSON.stringify({
      instruction_caption: {
        high_level_instruction: `Use the exact ${cleanLabel} from ${plateSourceNote} worn by a new subject in a new scene: ${targetHld}`,
        content_change_instructions: [
          {
            type: 'object_reference:object_modify',
            desc: garmentPlacement,
          },
          {
            type: 'background_variation',
            desc: `${discardBackgroundDesc} ${targetBg}`,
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
    ? `Place the person from ${plateSourceNote} into the new scene, pose, and wardrobe: ${targetElementDesc}`
    : `Place ${cleanLabel} from ${plateSourceNote} into ${targetSetting}.`;
  return JSON.stringify({
    instruction_caption: {
      high_level_instruction: `Place the character (${cleanLabel}) from ${plateSourceNote} into a new scene: ${targetHld}`,
      content_change_instructions: [
        {
          type: 'character_reference:character_modify',
          desc: characterPlacement,
        },
        {
          type: 'background_variation',
          desc: `${discardBackgroundDesc} ${targetBg}`,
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
      '5-wave VRAM-batched shootout comparing 7 approaches: No Ref (T2I Control) plus paired Qwen-expanded structured JSON ("remix" + ReferenceMultiLatent) and Image Edit instruction_caption ("edit" + ReferenceMultiLatent) runs for Raw BBox Crop, BiRefNet Cutout (#808080), and Rerender (Isolate Pass).',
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
    const wGarment = useWearer ? 35 : 40;
    const wWearer = useWearer ? 20 : 0;
    const wBg = useWearer ? 15 : 20;
    const wFrame = useWearer ? 15 : 20;
    const wLayout = useWearer ? 15 : 20;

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
    if (typeof probe.layoutLeakageNoul === 'number') {
      const noLayoutLeak = clamp01(1 - probe.layoutLeakageNoul);
      const earned = Number((noLayoutLeak * wLayout).toFixed(2));
      totalEarned += earned;
      totalMax += wLayout;
      breakdown.push({
        id: 'layout_leakage',
        label: 'No Layout Leakage',
        earned,
        max: wLayout,
        passed: noLayoutLeak >= 0.7,
        kind: 'points',
        reason: `1 - noul(${probe.layoutLeakageNoul.toFixed(3)}) = ${noLayoutLeak.toFixed(3)}`,
      });
    }
  } else {
    if (typeof probe.identityNoul === 'number') {
      const earned = Number((clamp01(probe.identityNoul) * 40).toFixed(2));
      totalEarned += earned;
      totalMax += 40;
      breakdown.push({
        id: 'visual_identity',
        label: 'Visual Identity',
        earned,
        max: 40,
        passed: probe.identityNoul >= 0.65,
        kind: 'points',
        reason: `d1-omni:2b noul=${probe.identityNoul.toFixed(3)}`,
      });
    }
    if (typeof probe.backgroundBleedNoul === 'number') {
      const noBgBleed = clamp01(1 - probe.backgroundBleedNoul);
      const earned = Number((noBgBleed * 20).toFixed(2));
      totalEarned += earned;
      totalMax += 20;
      breakdown.push({
        id: 'background_bleed',
        label: 'No Background Bleed',
        earned,
        max: 20,
        passed: noBgBleed >= 0.7,
        kind: 'points',
        reason: `1 - noul(${probe.backgroundBleedNoul.toFixed(3)}) = ${noBgBleed.toFixed(3)}`,
      });
    }
    if (typeof probe.framingBleedNoul === 'number') {
      const noFramingBleed = clamp01(1 - probe.framingBleedNoul);
      const earned = Number((noFramingBleed * 20).toFixed(2));
      totalEarned += earned;
      totalMax += 20;
      breakdown.push({
        id: 'framing_bleed',
        label: 'No Framing Bleed',
        earned,
        max: 20,
        passed: noFramingBleed >= 0.7,
        kind: 'points',
        reason: `1 - noul(${probe.framingBleedNoul.toFixed(3)}) = ${noFramingBleed.toFixed(3)}`,
      });
    }
    if (typeof probe.layoutLeakageNoul === 'number') {
      const noLayoutLeak = clamp01(1 - probe.layoutLeakageNoul);
      const earned = Number((noLayoutLeak * 20).toFixed(2));
      totalEarned += earned;
      totalMax += 20;
      breakdown.push({
        id: 'layout_leakage',
        label: 'No Layout Leakage',
        earned,
        max: 20,
        passed: noLayoutLeak >= 0.7,
        kind: 'points',
        reason: `1 - noul(${probe.layoutLeakageNoul.toFixed(3)}) = ${noLayoutLeak.toFixed(3)}`,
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
      layoutLeakageNoul: probe.layoutLeakageNoul ?? null,
      identityLiftVsNoRef,
      oklabChromaDrift: probe.oklabChromaDrift ?? null,
      oklabFullDeltaE: probe.oklabFullDeltaE ?? null,
      sourceSwatches: probe.sourceSwatches,
      targetSwatches: probe.targetSwatches,
      imagesSentToJudge: probe.imagesSentToJudge,
    },
  };
}
