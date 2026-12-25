/**
 * Pure-TypeScript PNG decoder & spatial image auditor for `/evals` (`POST /api/evals/audit`).
 * Ports the pixel/palette/luminance telemetry from `ideogram_db.py audit` to run natively
 * on Linux, macOS, Windows, and Netlify Functions without shelling out to `sips` or Python.
 *
 * Measures:
 *   - Mean luminance (0..255), deep-shadow (< 40) %, highlight (> 200) %
 *   - Global & per-bbox `#RRGGBB` palette coverage % (Euclidean RGB delta <= 45)
 *   - Before/After masked edit preservation (outside-bbox PSNR dB, mean abs diff, inside-bbox delta)
 */
import {
  computeMeanMinPaletteDeltaE,
  extractOkLabPalette,
  hexToOkLab,
  type OkLabColor,
} from '../harvest/oklab-color.js';
import type { IdeogramBBox } from '../schema/ideogram-types.js';
import type { EvalPixelAuditMetrics } from '../state/eval-metrics.js';
import {
  cropRgbaBBox,
  type DecodedRgbaImage,
  type DecodedRgbImage,
  decodePngToRgb,
} from './png-codec.js';

export { type DecodedRgbaImage, type DecodedRgbImage, decodePngToRgb };

function parseHexList(hexes: readonly string[]): Array<readonly [number, number, number]> {
  const out: Array<readonly [number, number, number]> = [];
  for (const raw of hexes) {
    const cleaned = raw.trim();
    if (cleaned.length !== 7 || !cleaned.startsWith('#')) continue;
    const r = Number.parseInt(cleaned.slice(1, 3), 16);
    const g = Number.parseInt(cleaned.slice(3, 5), 16);
    const b = Number.parseInt(cleaned.slice(5, 7), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      out.push([r, g, b]);
    }
  }
  return out;
}

function matchesAnyColor(
  r: number,
  g: number,
  b: number,
  palette: readonly (readonly [number, number, number])[],
  maxDistSq: number,
): boolean {
  for (const [pr, pg, pb] of palette) {
    const dr = r - pr;
    const dg = g - pg;
    const db = b - pb;
    if (dr * dr + dg * dg + db * db <= maxDistSq) return true;
  }
  return false;
}

export interface AuditPngParams {
  readonly pngBytes: Uint8Array;
  readonly globalPalette?: readonly string[];
  readonly bboxes?: readonly {
    readonly bbox: IdeogramBBox;
    readonly colorPalette?: readonly string[];
  }[];
  readonly beforePngBytes?: Uint8Array | null;
  readonly editedBBoxes?: readonly IdeogramBBox[];
  readonly colorDistanceThreshold?: number;
}

/**
 * Computes objective pixel/palette/luminance/Snapback preservation metrics on a rendered PNG.
 */
export function auditRenderedPng(params: AuditPngParams): EvalPixelAuditMetrics {
  const img = decodePngToRgb(params.pngBytes);
  const { width, height, rgb } = img;
  const totalPixels = width * height;
  const maxDist = params.colorDistanceThreshold ?? 45;
  const maxDistSq = maxDist * maxDist;

  const globalColors = parseHexList(params.globalPalette ?? []);
  let lumSum = 0;
  let deepShadow = 0;
  let highlight = 0;
  let globalHits = 0;

  for (let i = 0; i < rgb.length; i += 3) {
    const r = rgb[i]!;
    const g = rgb[i + 1]!;
    const b = rgb[i + 2]!;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumSum += lum;
    if (lum < 40) deepShadow += 1;
    if (lum > 200) highlight += 1;
    if (globalColors.length > 0 && matchesAnyColor(r, g, b, globalColors, maxDistSq)) {
      globalHits += 1;
    }
  }

  const perBBoxHitPct: number[] = [];
  for (const entry of params.bboxes ?? []) {
    const [yMin, xMin, yMax, xMax] = entry.bbox;
    const boxColors = parseHexList(
      entry.colorPalette && entry.colorPalette.length > 0
        ? entry.colorPalette
        : (params.globalPalette ?? []),
    );
    if (boxColors.length === 0) {
      perBBoxHitPct.push(0);
      continue;
    }
    const px0 = Math.max(0, Math.floor((xMin / 1000) * width));
    const py0 = Math.max(0, Math.floor((yMin / 1000) * height));
    const px1 = Math.min(width, Math.ceil((xMax / 1000) * width));
    const py1 = Math.min(height, Math.ceil((yMax / 1000) * height));
    let count = 0;
    let hits = 0;
    for (let y = py0; y < py1; y += 1) {
      for (let x = px0; x < px1; x += 1) {
        const idx = (y * width + x) * 3;
        count += 1;
        if (matchesAnyColor(rgb[idx]!, rgb[idx + 1]!, rgb[idx + 2]!, boxColors, maxDistSq)) {
          hits += 1;
        }
      }
    }
    perBBoxHitPct.push(count > 0 ? Number(((hits / count) * 100).toFixed(1)) : 0);
  }

  let outsideBBoxPsnrDb: number | null | undefined;
  let outsideBBoxMeanAbsDiff: number | null | undefined;
  let insideBBoxMeanAbsDiff: number | null | undefined;

  if (params.beforePngBytes) {
    const before = decodePngToRgb(params.beforePngBytes);
    if (before.width === width && before.height === height) {
      const editedBoxes = (params.editedBBoxes ?? []).map(([y0, x0, y1, x1]) => [
        Math.floor((x0 / 1000) * width),
        Math.floor((y0 / 1000) * height),
        Math.ceil((x1 / 1000) * width),
        Math.ceil((y1 / 1000) * height),
      ]);

      let outSqSum = 0;
      let outAbsSum = 0;
      let outCount = 0;
      let inAbsSum = 0;
      let inCount = 0;

      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const idx = (y * width + x) * 3;
          const dr = Math.abs(rgb[idx]! - before.rgb[idx]!);
          const dg = Math.abs(rgb[idx + 1]! - before.rgb[idx + 1]!);
          const db = Math.abs(rgb[idx + 2]! - before.rgb[idx + 2]!);
          const meanAbs = (dr + dg + db) / 3;

          const isInside = editedBoxes.some(
            ([bx0, by0, bx1, by1]) => x >= bx0! && x < bx1! && y >= by0! && y < by1!,
          );

          if (isInside) {
            inAbsSum += meanAbs;
            inCount += 1;
          } else {
            outAbsSum += meanAbs;
            outSqSum += (dr * dr + dg * dg + db * db) / 3;
            outCount += 1;
          }
        }
      }

      if (outCount > 0) {
        const mse = outSqSum / outCount;
        outsideBBoxPsnrDb =
          mse <= 1e-6 ? 99.9 : Number((10 * Math.log10((255 * 255) / mse)).toFixed(2));
        outsideBBoxMeanAbsDiff = Number((outAbsSum / outCount).toFixed(2));
      }
      if (inCount > 0) {
        insideBBoxMeanAbsDiff = Number((inAbsSum / inCount).toFixed(2));
      }
    }
  }

  return {
    width,
    height,
    meanLuminance: Number((lumSum / Math.max(1, totalPixels)).toFixed(1)),
    deepShadowLt40Pct: Number(((deepShadow / Math.max(1, totalPixels)) * 100).toFixed(1)),
    highlightGt200Pct: Number(((highlight / Math.max(1, totalPixels)) * 100).toFixed(1)),
    globalPaletteHitPct:
      globalColors.length > 0
        ? Number(((globalHits / Math.max(1, totalPixels)) * 100).toFixed(1))
        : null,
    perBBoxHitPct,
    ...(outsideBBoxPsnrDb !== undefined ? { outsideBBoxPsnrDb } : {}),
    ...(outsideBBoxMeanAbsDiff !== undefined ? { outsideBBoxMeanAbsDiff } : {}),
    ...(insideBBoxMeanAbsDiff !== undefined ? { insideBBoxMeanAbsDiff } : {}),
  };
}

export interface MaskedOkLabDriftResult {
  readonly chromaDrift: number | null;
  readonly fullDeltaE: number | null;
  readonly sourceSwatches: readonly string[];
  readonly targetSwatches: readonly string[];
}

function computeMeanMinChromaDrift(
  sourceLabs: readonly OkLabColor[],
  targetLabs: readonly OkLabColor[],
): number | null {
  if (sourceLabs.length === 0 || targetLabs.length === 0) return null;
  const meanMinDir = (from: readonly OkLabColor[], to: readonly OkLabColor[]): number => {
    let sum = 0;
    for (const a of from) {
      let best = Number.POSITIVE_INFINITY;
      for (const b of to) {
        const da = a.a - b.a;
        const db = a.b - b.b;
        const dist = Math.hypot(da, db);
        if (dist < best) best = dist;
      }
      sum += best;
    }
    return sum / from.length;
  };
  return Number(
    ((meanMinDir(sourceLabs, targetLabs) + meanMinDir(targetLabs, sourceLabs)) / 2).toFixed(4),
  );
}

/**
 * Computes alpha-masked per-bbox OKLab color drift between a source reference RGBA image
 * and a rendered target image cropped at `targetBBox`.
 *
 * Zeroes out source pixels with `alpha < 128` prior to `extractOkLabPalette()` (stricter
 * than `oklab-color.ts`'s default `alpha < 96` cutoff) so cutout matte edges are excluded.
 */
export function computeMaskedOkLabDrift(
  sourceRgba: DecodedRgbaImage,
  targetRgba: DecodedRgbaImage,
  targetBBox: IdeogramBBox,
  paddingPct = 0,
): MaskedOkLabDriftResult {
  const maskedSource = new Uint8Array(sourceRgba.rgba);
  let opaqueCount = 0;
  for (let i = 3; i < maskedSource.length; i += 4) {
    if ((maskedSource[i] ?? 0) < 128) {
      maskedSource[i] = 0;
    } else {
      opaqueCount += 1;
    }
  }
  if (opaqueCount === 0) {
    return { chromaDrift: null, fullDeltaE: null, sourceSwatches: [], targetSwatches: [] };
  }

  const targetCrop = cropRgbaBBox(targetRgba, targetBBox, paddingPct);
  const sourcePalette = extractOkLabPalette(maskedSource, sourceRgba.width, sourceRgba.height, {
    maxColors: 5,
    centerWeighted: true,
  }).palette;
  const targetPalette = extractOkLabPalette(targetCrop.rgba, targetCrop.width, targetCrop.height, {
    maxColors: 5,
    centerWeighted: true,
  }).palette;

  const sourceLabs = sourcePalette
    .map((hex) => hexToOkLab(hex))
    .filter((c): c is OkLabColor => c !== null);
  const targetLabs = targetPalette
    .map((hex) => hexToOkLab(hex))
    .filter((c): c is OkLabColor => c !== null);

  if (sourceLabs.length === 0 || targetLabs.length === 0) {
    return {
      chromaDrift: null,
      fullDeltaE: null,
      sourceSwatches: sourcePalette,
      targetSwatches: targetPalette,
    };
  }

  const fullDeltaE = computeMeanMinPaletteDeltaE(sourcePalette, targetPalette);
  const chromaDrift = computeMeanMinChromaDrift(sourceLabs, targetLabs);

  return {
    chromaDrift,
    fullDeltaE: fullDeltaE !== null ? Number(fullDeltaE.toFixed(4)) : null,
    sourceSwatches: sourcePalette,
    targetSwatches: targetPalette,
  };
}
