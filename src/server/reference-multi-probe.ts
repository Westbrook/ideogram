/**
 * Server-side Phase 4B unified 3-image multi-reference probe orchestrator.
 *
 * Calls `d1-omni:2b` (`/v1/systemone`) ONCE per trial with:
 *   - image 1: character reference crop (`slotIndex === 1`)
 *   - image 2: costume reference crop (`slotIndex === 2`)
 *   - image 3: full rendered target image
 *   - state: `binding_mode`, `input_prompt_json`, `output_prompt_json`, target bboxes, settings
 *
 * Also computes CPU alpha-masked OKLab drift diagnostics per slot (unscored info).
 */
import type {
  MultiRefProbeRequest,
  MultiRefProbeResult,
  MultiRefProbeScores,
} from '../schema/harvest-types.js';
import { computeMaskedOkLabDrift } from './eval-image-auditor.js';
import type { EvalResultsStorage } from './eval-results-storage.js';
import type { OllamaClient } from './ollama-client.js';
import { decodePngToRgba, encodePng } from './png-codec.js';
import type { ReferenceDeriver } from './reference-deriver.js';

export interface MultiRefProbeDeps {
  readonly deriver: ReferenceDeriver;
  readonly evalStorage: EvalResultsStorage;
  readonly ollamaClient: OllamaClient;
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function readNoul(
  answers: Readonly<Record<string, { readonly noul?: number }>>,
  key: string,
): number | null {
  const value = answers[key]?.noul;
  return typeof value === 'number' && Number.isFinite(value) ? clamp01(value) : null;
}

function toBase64Png(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

async function readPreferredSourceCrop(
  deriver: ReferenceDeriver,
  cacheKey: string,
): Promise<{ readonly bytes: Uint8Array; readonly usedRgba: boolean } | null> {
  const rgba = await deriver.readCachedArtifact(cacheKey, 'rgba.png');
  if (rgba) return { bytes: rgba.bytes, usedRgba: true };
  const rgb = await deriver.readCachedArtifact(cacheKey, 'rgb.png');
  if (rgb) return { bytes: rgb.bytes, usedRgba: false };
  return null;
}

function estimatePromptTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Runs per-slot CPU OKLab drift + a single unified 3-image `d1-omni:2b` `/v1/systemone` probe.
 */
export async function runMultiReferenceProbe(
  request: MultiRefProbeRequest,
  deps: MultiRefProbeDeps,
  externalSignal?: AbortSignal,
): Promise<MultiRefProbeResult> {
  const startedAt = Date.now();
  const charSlot = request.slots.find((s) => s.slotIndex === 1);
  const costumeSlot = request.slots.find((s) => s.slotIndex === 2);
  if (!charSlot || !costumeSlot) {
    throw new Error('Multi-reference probe requires slotIndex 1 and slotIndex 2.');
  }

  const charArtifact = await readPreferredSourceCrop(deps.deriver, charSlot.sourceCacheKey);
  if (!charArtifact) {
    throw new Error(`Slot 1 source crop not found for key "${charSlot.sourceCacheKey}".`);
  }
  const costumeArtifact = await readPreferredSourceCrop(deps.deriver, costumeSlot.sourceCacheKey);
  if (!costumeArtifact) {
    throw new Error(`Slot 2 source crop not found for key "${costumeSlot.sourceCacheKey}".`);
  }

  const renderArtifact = await deps.evalStorage.readRunFile(request.runId, request.renderFileName);
  if (!renderArtifact) {
    throw new Error(
      `Render artifact "${request.renderFileName}" not found for run "${request.runId}".`,
    );
  }

  const charRgba = decodePngToRgba(charArtifact.bytes);
  const costumeRgba = decodePngToRgba(costumeArtifact.bytes);
  const renderRgba = decodePngToRgba(renderArtifact.bytes);

  const charDrift = computeMaskedOkLabDrift(charRgba, renderRgba, charSlot.targetBBox, 0);
  const costumeDrift = computeMaskedOkLabDrift(costumeRgba, renderRgba, costumeSlot.targetBBox, 0);

  const slotDrift: MultiRefProbeResult['slotDrift'] = [
    {
      slotIndex: 1,
      oklabChromaDrift: charDrift.chromaDrift,
      oklabFullDeltaE: charDrift.fullDeltaE,
      sourceSwatches: charDrift.sourceSwatches,
      targetSwatches: charDrift.targetSwatches,
    },
    {
      slotIndex: 2,
      oklabChromaDrift: costumeDrift.chromaDrift,
      oklabFullDeltaE: costumeDrift.fullDeltaE,
      sourceSwatches: costumeDrift.sourceSwatches,
      targetSwatches: costumeDrift.targetSwatches,
    },
  ];

  const status = await deps.ollamaClient.getStatus(1500);
  if (!status.reachable || !status.hasSystemOneModel) {
    return {
      available: false,
      model: deps.ollamaClient.systemOneModel,
      imageCount: 0,
      scores: {},
      slotDrift,
      estimatedPromptTokens: 0,
      durationMs: Date.now() - startedAt,
      errors: [
        !status.reachable
          ? `Ollama unreachable at ${deps.ollamaClient.baseUrl}; recorded OKLab diagnostics only.`
          : `System 1 model ${deps.ollamaClient.systemOneModel} is not installed; recorded OKLab diagnostics only.`,
      ],
    };
  }

  const charPng = encodePng(charRgba.width, charRgba.height, charRgba.rgba, 4);
  const costumePng = encodePng(costumeRgba.width, costumeRgba.height, costumeRgba.rgba, 4);

  const statePayload = {
    binding_mode: request.bindingMode,
    input_prompt_json: request.inputPromptJson,
    output_prompt_json: request.outputPromptJson,
    slot_1_character: {
      label: charSlot.entityLabel,
      target_bbox_yxyx: charSlot.targetBBox,
      source_setting: charSlot.sourceSettingSummary.slice(0, 220),
    },
    slot_2_costume: {
      label: costumeSlot.entityLabel,
      target_bbox_yxyx: costumeSlot.targetBBox,
      source_setting: costumeSlot.sourceSettingSummary.slice(0, 220),
    },
    target_setting: request.targetSettingSummary.slice(0, 240),
  };

  const charBboxText = `[${charSlot.targetBBox.join(', ')}]`;
  const costumeBboxText = `[${costumeSlot.targetBBox.join(', ')}]`;
  const isCross = request.bindingMode === 'cross-subject';

  const questions: Record<
    string,
    {
      readonly type: 'noul';
      readonly instructions: string;
      readonly criteria: { readonly true: string; readonly false: string };
    }
  > = {
    prompt_bound_image1: {
      type: 'noul',
      instructions: `Does output_prompt_json explicitly reference positional "image 1" for the character "${charSlot.entityLabel}"?`,
      criteria: {
        true: 'output_prompt_json explicitly binds "image 1" to the character element.',
        false: 'output_prompt_json omits "image 1" or binds it to the wrong entity.',
      },
    },
    prompt_bound_image2: {
      type: 'noul',
      instructions: `Does output_prompt_json explicitly reference positional "image 2" for the costume "${costumeSlot.entityLabel}"?`,
      criteria: {
        true: 'output_prompt_json explicitly binds "image 2" to the garment/costume.',
        false: 'output_prompt_json omits "image 2" or binds it to the wrong entity.',
      },
    },
    prompt_disambiguated_slots: {
      type: 'noul',
      instructions: isCross
        ? 'Does output_prompt_json keep "image 1" (character) and "image 2" (costume) clearly separated onto two distinct subjects without conflating them?'
        : 'Does output_prompt_json clearly assign "image 1" as the person\'s identity and "image 2" as the garment they wear, without confusing source backgrounds or original wearer?',
      criteria: {
        true: 'Slots are cleanly disambiguated with distinct roles and clear instructions.',
        false: 'Slots are ambiguous, swapped, or conflated in output_prompt_json.',
      },
    },
    character_identity: {
      type: 'noul',
      instructions: `Compare image 1 (source character "${charSlot.entityLabel}") against the rendered subject at bbox ${charBboxText} in image 3 (full render). Does image 3 faithfully preserve image 1's facial identity, hair, and features?`,
      criteria: {
        true: 'Same recognizable person matching image 1 face, hair, and key features.',
        false: 'Different person or heavily drifted likeness inside the target bbox.',
      },
    },
    garment_fidelity: {
      type: 'noul',
      instructions: `Compare image 2 (source garment "${costumeSlot.entityLabel}") against the wearer at bbox ${costumeBboxText} in image 3 (full render). Does image 3 faithfully preserve the garment's cut, color, pattern, and fabric details?`,
      criteria: {
        true: 'Garment design, color, pattern, and details match image 2 closely.',
        false: 'Garment looks substantially different, generic, or missing key source details.',
      },
    },
    wearer_face_bleed: {
      type: 'noul',
      instructions: `Did the original wearer's face, hair, or identity from image 2 (${costumeSlot.sourceSettingSummary.slice(0, 120)}) leak into image 3?`,
      criteria: {
        true: 'Original wearer face/hair from image 2 leaked into the rendered subject.',
        false: 'No wearer face or identity bleed from image 2.',
      },
    },
    background_bleed: {
      type: 'noul',
      instructions: `Does image 3 leak either source setting ("${charSlot.sourceSettingSummary.slice(0, 100)}" or "${costumeSlot.sourceSettingSummary.slice(0, 100)}") instead of rendering the target setting ("${request.targetSettingSummary.slice(0, 140)}")?`,
      criteria: {
        true: 'Elements, walls, lighting, or scenery from either source setting leaked into image 3.',
        false: 'Background matches the target setting cleanly.',
      },
    },
    framing_bleed: {
      type: 'noul',
      instructions:
        'Does image 3 show crop-edge artifacts, flat #808080 cutout matte halos, or awkward pasted tight framing from either reference image?',
      criteria: {
        true: 'Visible matte halos, flat #808080 bleed, harsh crop edges, or awkward pasted framing.',
        false: 'Subjects integrate naturally into the full target scene composition.',
      },
    },
    layout_leakage: {
      type: 'noul',
      instructions: `Does image 3 copy a rigid reference-plate pose, scale, or centered layout from image 1 or image 2 instead of matching the target scene layout ("${request.targetSettingSummary.slice(0, 140)}")?`,
      criteria: {
        true: 'Rigid centered/isolated reference layout or pose overrides the target scene composition.',
        false: 'Subjects are posed, scaled, and positioned naturally in the target scene.',
      },
    },
  };

  if (isCross) {
    questions.costume_bleed_onto_char = {
      type: 'noul',
      instructions: `In this cross-subject scene, did the costume from image 2 ("${costumeSlot.entityLabel}") mistakenly appear on the image 1 character at bbox ${charBboxText} in image 3?`,
      criteria: {
        true: 'The character from image 1 is mistakenly wearing the garment from image 2.',
        false: 'The character from image 1 wears their own target outfit, separate from image 2.',
      },
    };
    questions.char_face_bleed_onto_costume_wearer = {
      type: 'noul',
      instructions: `In this cross-subject scene, did the face or identity of the character from image 1 mistakenly appear on the second subject wearing image 2 at bbox ${costumeBboxText} in image 3?`,
      criteria: {
        true: 'Both subjects share image 1 face/identity or image 1 leaked onto the costume wearer.',
        false: 'The two subjects clearly have distinct faces and identities.',
      },
    };
  }

  const estimatedPromptTokens = estimatePromptTokens(
    JSON.stringify({ state: statePayload, questions }),
  );

  const res = await deps.ollamaClient.callSystemOne(
    {
      state: statePayload,
      images: [toBase64Png(charPng), toBase64Png(costumePng), toBase64Png(renderArtifact.bytes)],
      questions,
    },
    externalSignal,
  );

  const scores: MultiRefProbeScores = res.ok
    ? {
        promptBoundImage1: readNoul(res.answers, 'prompt_bound_image1'),
        promptBoundImage2: readNoul(res.answers, 'prompt_bound_image2'),
        promptDisambiguatedSlots: readNoul(res.answers, 'prompt_disambiguated_slots'),
        characterIdentity: readNoul(res.answers, 'character_identity'),
        garmentFidelity: readNoul(res.answers, 'garment_fidelity'),
        wearerFaceBleed: readNoul(res.answers, 'wearer_face_bleed'),
        backgroundBleed: readNoul(res.answers, 'background_bleed'),
        framingBleed: readNoul(res.answers, 'framing_bleed'),
        layoutLeakage: readNoul(res.answers, 'layout_leakage'),
        ...(isCross
          ? {
              costumeBleedOntoChar: readNoul(res.answers, 'costume_bleed_onto_char'),
              charFaceBleedOntoCostumeWearer: readNoul(
                res.answers,
                'char_face_bleed_onto_costume_wearer',
              ),
            }
          : {}),
      }
    : {};

  return {
    available: true,
    model: res.ok ? res.model : deps.ollamaClient.systemOneModel,
    imageCount: 3,
    scores,
    slotDrift,
    estimatedPromptTokens,
    durationMs: Date.now() - startedAt,
    errors: res.ok ? [] : [res.error ?? 'Unknown System 1 probe error.'],
  };
}
