/**
 * Server-side Phase 4A reference-fidelity probe orchestrator.
 *
 * Reads cached source/wearer crops from `ReferenceDeriver` and persisted render PNGs
 * from `EvalResultsStorage` locally (pass-by-reference), computes alpha-masked
 * per-bbox OKLab drift diagnostics, and runs native 2-image / 1-image `d1-omni:2b`
 * `/v1/systemone` probes via `OllamaClient.callSystemOne()`.
 */
import type {
  ReferenceFidelityProbeRequest,
  ReferenceFidelityProbeResult,
} from '../schema/harvest-types.js';
import { computeMaskedOkLabDrift } from './eval-image-auditor.js';
import type { EvalResultsStorage } from './eval-results-storage.js';
import type { OllamaClient } from './ollama-client.js';
import { cropRgbaBBox, decodePngToRgba, encodePng } from './png-codec.js';
import type { ReferenceDeriver } from './reference-deriver.js';

export interface ReferenceFidelityProbeDeps {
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

/**
 * Runs CPU alpha-masked OKLab drift + native multi-image `d1-omni:2b` probes for a single
 * shootout render against its cached source crop (and optional enclosing wearer crop).
 */
export async function runReferenceFidelityProbe(
  request: ReferenceFidelityProbeRequest,
  deps: ReferenceFidelityProbeDeps,
  externalSignal?: AbortSignal,
): Promise<ReferenceFidelityProbeResult> {
  const startedAt = Date.now();
  const sourceArtifact = await readPreferredSourceCrop(deps.deriver, request.sourceCacheKey);
  if (!sourceArtifact) {
    throw new Error(`Source crop not found in derived cache for key "${request.sourceCacheKey}".`);
  }

  const renderArtifact = await deps.evalStorage.readRunFile(request.runId, request.renderFileName);
  if (!renderArtifact) {
    throw new Error(
      `Render artifact "${request.renderFileName}" not found for run "${request.runId}".`,
    );
  }

  const sourceRgba = decodePngToRgba(sourceArtifact.bytes);
  const renderRgba = decodePngToRgba(renderArtifact.bytes);

  // CPU alpha-masked OKLab drift (unscored info diagnostic)
  const oklab = computeMaskedOkLabDrift(sourceRgba, renderRgba, request.targetBBox, 0);

  // Slice targetBBox with +10% margin so minor spatial drift during remix is included
  const targetCropRgba = cropRgbaBBox(renderRgba, request.targetBBox, 0.1);
  const targetCropPng = encodePng(
    targetCropRgba.width,
    targetCropRgba.height,
    targetCropRgba.rgba,
    4,
  );
  const sourceCropPng = encodePng(sourceRgba.width, sourceRgba.height, sourceRgba.rgba, 4);

  const status = await deps.ollamaClient.getStatus(1500);
  if (!status.reachable || !status.hasSystemOneModel) {
    return {
      available: false,
      model: deps.ollamaClient.systemOneModel,
      oklabChromaDrift: oklab.chromaDrift,
      oklabFullDeltaE: oklab.fullDeltaE,
      sourceSwatches: oklab.sourceSwatches,
      targetSwatches: oklab.targetSwatches,
      imagesSentToJudge: { identity: 0, wearerFaceBleed: 0, bleed: 0 },
      durationMs: Date.now() - startedAt,
      note: !status.reachable
        ? `Ollama unreachable at ${deps.ollamaClient.baseUrl}; recorded OKLab diagnostics only.`
        : `System 1 model ${deps.ollamaClient.systemOneModel} is not installed; recorded OKLab diagnostics only.`,
    };
  }

  const stateBase = {
    entity_kind: request.entityKind,
    entity_label: request.entityLabel,
    source_setting: request.sourceSettingSummary.slice(0, 320),
    target_setting: request.targetSettingSummary.slice(0, 320),
  };

  let identityNoul: number | null = null;
  let garmentFidelityNoul: number | null = null;
  let wearerFaceBleedNoul: number | null = null;
  let wearerImagesSent = 0;
  let wearerError: string | null = null;

  // 1) Native 2-image identity or garment fidelity probe
  const primaryQuestionId =
    request.entityKind === 'costume' ? 'garment_fidelity' : 'visual_identity';
  const primaryRes = await deps.ollamaClient.callSystemOne(
    {
      state: stateBase,
      images: [toBase64Png(sourceCropPng), toBase64Png(targetCropPng)],
      questions: {
        [primaryQuestionId]: {
          type: 'noul',
          instructions:
            request.entityKind === 'costume'
              ? `Compare image 1 (source garment reference for "${request.entityLabel}") and image 2 (cropped target render). Does image 2 faithfully preserve the garment's cut, color, pattern, and fabric details?`
              : `Compare image 1 (source character reference for "${request.entityLabel}") and image 2 (cropped target render). Does image 2 faithfully preserve the same character's facial identity, hair, and distinctive features?`,
          criteria: {
            true:
              request.entityKind === 'costume'
                ? 'Garment design, color, pattern, and details match the source closely.'
                : 'Same recognizable character with matching face, hair, and key features.',
            false:
              request.entityKind === 'costume'
                ? 'Garment looks substantially different, generic, or missing key source details.'
                : 'Different person or heavily drifted likeness.',
          },
        },
      },
    },
    externalSignal,
  );

  if (primaryRes.ok) {
    if (request.entityKind === 'costume') {
      garmentFidelityNoul = readNoul(primaryRes.answers, 'garment_fidelity');
    } else {
      identityNoul = readNoul(primaryRes.answers, 'visual_identity');
    }
  }

  // 2) Optional native 2-image costume wearer-face-bleed probe
  if (request.entityKind === 'costume' && request.wearerCacheKey) {
    const wearerArtifact = await readPreferredSourceCrop(deps.deriver, request.wearerCacheKey);
    if (wearerArtifact) {
      wearerImagesSent = 2;
      const wearerRes = await deps.ollamaClient.callSystemOne(
        {
          state: stateBase,
          images: [toBase64Png(wearerArtifact.bytes), toBase64Png(targetCropPng)],
          questions: {
            wearer_face_bleed: {
              type: 'noul',
              instructions:
                'Compare image 1 (the original person wearing the costume in the source photo) and image 2 (the target render crop). Did the original wearer face, identity, or hair from image 1 leak into image 2?',
              criteria: {
                true: 'The target render clearly copies or closely resembles the original wearer face/identity from image 1.',
                false: 'The target render shows a distinct person or no face bleed from image 1.',
              },
            },
          },
        },
        externalSignal,
      );
      if (wearerRes.ok) {
        wearerFaceBleedNoul = readNoul(wearerRes.answers, 'wearer_face_bleed');
      } else {
        wearerError = wearerRes.error ?? null;
      }
    }
  }

  // 3) Single-image background & framing bleed probe on full target render
  const bleedRes = await deps.ollamaClient.callSystemOne(
    {
      state: stateBase,
      images: [toBase64Png(renderArtifact.bytes)],
      questions: {
        background_bleed: {
          type: 'noul',
          instructions: `Does the full rendered image leak the SOURCE setting ("${request.sourceSettingSummary.slice(0, 180)}") instead of rendering the TARGET setting ("${request.targetSettingSummary.slice(0, 180)}")?`,
          criteria: {
            true: 'Elements, walls, lighting, or scenery from the source setting leaked into the target render.',
            false: 'Background matches the target setting cleanly without source-setting bleed.',
          },
        },
        framing_bleed: {
          type: 'noul',
          instructions:
            'Does the rendered image show awkward crop-edge artifacts, flat gray studio backdrop bleed, cutout halos, or stuck tight portrait framing that conflicts with the target scene?',
          criteria: {
            true: 'Visible matte halos, flat #808080 studio bleed, harsh crop edges, or awkward pasted framing.',
            false: 'Subject integrates naturally into the full target scene composition.',
          },
        },
        layout_leakage: {
          type: 'noul',
          instructions: `Does the full rendered image copy a rigid reference-plate layout (e.g., centered studio-portrait pose, flat front-facing presentation, or oversized isolated subject scale) instead of placing "${request.entityLabel.slice(0, 120)}" naturally into the target scene composition ("${request.targetSettingSummary.slice(0, 180)}")?`,
          criteria: {
            true: 'The target render inherits a rigid centered/isolated reference layout, pose, or scale that overrides the target scene composition.',
            false:
              'The subject is posed, scaled, and positioned naturally within the target scene layout.',
          },
        },
      },
    },
    externalSignal,
  );

  const backgroundBleedNoul = bleedRes.ok ? readNoul(bleedRes.answers, 'background_bleed') : null;
  const framingBleedNoul = bleedRes.ok ? readNoul(bleedRes.answers, 'framing_bleed') : null;
  const layoutLeakageNoul = bleedRes.ok ? readNoul(bleedRes.answers, 'layout_leakage') : null;

  const errors = [
    !primaryRes.ok ? primaryRes.error : null,
    wearerError,
    !bleedRes.ok ? bleedRes.error : null,
  ].filter((item): item is string => Boolean(item));

  return {
    available: true,
    model: primaryRes.ok ? primaryRes.model : bleedRes.model,
    identityNoul,
    garmentFidelityNoul,
    wearerFaceBleedNoul,
    backgroundBleedNoul,
    framingBleedNoul,
    layoutLeakageNoul,
    oklabChromaDrift: oklab.chromaDrift,
    oklabFullDeltaE: oklab.fullDeltaE,
    sourceSwatches: oklab.sourceSwatches,
    targetSwatches: oklab.targetSwatches,
    imagesSentToJudge: {
      identity: 2,
      wearerFaceBleed: wearerImagesSent,
      bleed: 1,
    },
    durationMs: Date.now() - startedAt,
    ...(errors.length > 0 ? { note: errors.join('; ') } : {}),
  };
}
