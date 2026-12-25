/**
 * Pure SSR-safe versioned crop recipe builder and quality evaluator, plus browser
 * bbox crop slicing via `createImageBitmap` + `OffscreenCanvas` (HTMLCanvas fallback).
 */
import type {
  CropQualityReport,
  HarvestCropRecipe,
  ReferenceDerivationMode,
} from '../schema/harvest-types.js';
import type { IdeogramBBox } from '../schema/ideogram-types.js';
import { Stage0DecodeError } from './stage0-pixel-pass.js';

export const CROP_QUALITY_DEFAULTS = Object.freeze({
  paddingPct: 0.04,
  minShortEdgePx: 160,
  maxAspectRatio: 3.5,
  borderEpsilonNorm: 5,
  minGoodSharpness: 18,
  minFairSharpness: 8,
});

export function buildRawBBoxCropRecipe(
  sourceContentHash: string,
  bbox: IdeogramBBox,
  paddingPct: number = CROP_QUALITY_DEFAULTS.paddingPct,
): HarvestCropRecipe {
  return {
    sourceContentHash,
    bbox,
    paddingPct: Math.max(0, Math.min(0.25, paddingPct)),
    derivationMode: 'raw-bbox',
    recipeVersion: 1,
  };
}

export function buildDerivationCropRecipe(
  sourceContentHash: string,
  bbox: IdeogramBBox,
  derivationMode: ReferenceDerivationMode,
  paddingPct: number = CROP_QUALITY_DEFAULTS.paddingPct,
  derivationSpecHash?: string,
): HarvestCropRecipe {
  const normalizedPad = Math.max(0, Math.min(0.25, paddingPct));
  if (derivationMode === 'raw-bbox' && !derivationSpecHash) {
    return buildRawBBoxCropRecipe(sourceContentHash, bbox, normalizedPad);
  }
  return {
    sourceContentHash,
    bbox,
    paddingPct: normalizedPad,
    derivationMode,
    recipeVersion: 2,
    ...(derivationSpecHash ? { derivationSpecHash } : {}),
  };
}

export function computeCropKey(recipe: HarvestCropRecipe): string {
  const [y0, x0, y1, x1] = recipe.bbox;
  const pad = Math.round(recipe.paddingPct * 100);
  if (recipe.recipeVersion === 1 && recipe.derivationMode === 'raw-bbox') {
    return `${recipe.sourceContentHash}:${y0}_${x0}_${y1}_${x1}:p${pad}:v1`;
  }
  const specSuffix = recipe.derivationSpecHash ? `_${recipe.derivationSpecHash}` : '';
  return `${recipe.sourceContentHash}:${y0}_${x0}_${y1}_${x1}:p${pad}:m_${recipe.derivationMode}${specSuffix}:v2`;
}

export function evaluateCropQuality(
  bbox: IdeogramBBox,
  normalizedWidth: number,
  normalizedHeight: number,
  sharpness: number,
): CropQualityReport {
  const [y0, x0, y1, x1] = bbox;
  const cropWidthPx = Math.max(1, Math.round(((x1 - x0) / 1000) * normalizedWidth));
  const cropHeightPx = Math.max(1, Math.round(((y1 - y0) / 1000) * normalizedHeight));
  const shortEdge = Math.min(cropWidthPx, cropHeightPx);
  const longEdge = Math.max(cropWidthPx, cropHeightPx);
  const aspectRatio = Number((longEdge / shortEdge).toFixed(2));
  const eps = CROP_QUALITY_DEFAULTS.borderEpsilonNorm;
  const touchesBorder = x0 <= eps || y0 <= eps || x1 >= 1000 - eps || y1 >= 1000 - eps;

  const warnings: string[] = [];
  let penalty = 0;

  if (shortEdge < CROP_QUALITY_DEFAULTS.minShortEdgePx) {
    warnings.push(
      `Small crop (${cropWidthPx}×${cropHeightPx}px; < ${CROP_QUALITY_DEFAULTS.minShortEdgePx}px short edge).`,
    );
    penalty += shortEdge < 96 ? 2 : 1;
  }
  if (aspectRatio > CROP_QUALITY_DEFAULTS.maxAspectRatio) {
    warnings.push(`Extreme aspect ratio (${aspectRatio}:1; may distort in reference editing).`);
    penalty += 1;
  }
  if (touchesBorder) {
    warnings.push('Bounding box touches image border (subject may be clipped).');
    penalty += 1;
  }
  if (sharpness < CROP_QUALITY_DEFAULTS.minFairSharpness) {
    warnings.push(`Low sharpness score (${sharpness.toFixed(1)}).`);
    penalty += 2;
  } else if (sharpness < CROP_QUALITY_DEFAULTS.minGoodSharpness) {
    warnings.push(`Moderate blur detected (sharpness ${sharpness.toFixed(1)}).`);
    penalty += 1;
  }

  const grade: CropQualityReport['grade'] = penalty === 0 ? 'good' : penalty <= 2 ? 'fair' : 'poor';

  return {
    cropWidthPx,
    cropHeightPx,
    aspectRatio,
    touchesBorder,
    sharpness,
    grade,
    warnings,
  };
}

/**
 * Slices a padded bounding-box crop from `sourceBlob` in browser/worker environments.
 */
export async function renderBBoxCropBlob(
  sourceBlob: Blob,
  recipe: HarvestCropRecipe,
): Promise<Blob> {
  if (typeof createImageBitmap !== 'function') {
    throw new Stage0DecodeError('createImageBitmap is unavailable in this environment.');
  }

  const bitmap = await createImageBitmap(sourceBlob, { imageOrientation: 'from-image' });
  try {
    const [y0, x0, y1, x1] = recipe.bbox;
    const rawW = ((x1 - x0) / 1000) * bitmap.width;
    const rawH = ((y1 - y0) / 1000) * bitmap.height;
    const padX = rawW * recipe.paddingPct;
    const padY = rawH * recipe.paddingPct;

    const sx = Math.max(0, Math.floor((x0 / 1000) * bitmap.width - padX));
    const sy = Math.max(0, Math.floor((y0 / 1000) * bitmap.height - padY));
    const ex = Math.min(bitmap.width, Math.ceil((x1 / 1000) * bitmap.width + padX));
    const ey = Math.min(bitmap.height, Math.ceil((y1 / 1000) * bitmap.height + padY));
    const sw = Math.max(1, ex - sx);
    const sh = Math.max(1, ey - sy);

    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(sw, sh);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Stage0DecodeError('Failed to create OffscreenCanvas 2D context.');
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
      try {
        const webp = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 });
        if (webp.type === 'image/webp') return webp;
      } catch {
        // Fall through
      }
      try {
        const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
        if (jpeg.type === 'image/jpeg') return jpeg;
      } catch {
        // Fall through
      }
      return canvas.convertToBlob({ type: 'image/png' });
    }

    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Stage0DecodeError('Failed to create canvas 2D context.');
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
      return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (blob) resolve(blob);
            else reject(new Stage0DecodeError('Failed to encode crop blob.'));
          },
          'image/webp',
          0.9,
        );
      });
    }

    throw new Stage0DecodeError('Canvas APIs are unavailable outside a browser context.');
  } finally {
    bitmap.close();
  }
}
