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
import { inflateSync } from 'node:zlib';
import type { IdeogramBBox } from '../schema/ideogram-types.js';
import type { EvalPixelAuditMetrics } from '../state/eval-metrics.js';

export interface DecodedRgbImage {
  readonly width: number;
  readonly height: number;
  /** Tightly packed RGB bytes (`width * height * 3`). */
  readonly rgb: Uint8Array;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes standard 8-bit non-interlaced PNG buffers (grayscale, RGB, RGBA) into packed RGB.
 */
export function decodePngToRgb(pngBytes: Uint8Array): DecodedRgbImage {
  if (
    pngBytes.length < 33 ||
    pngBytes[0] !== 137 ||
    pngBytes[1] !== 80 ||
    pngBytes[2] !== 78 ||
    pngBytes[3] !== 71
  ) {
    throw new Error('Input buffer is not a valid PNG image.');
  }

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Uint8Array[] = [];

  let offset = 8;
  while (offset + 8 <= pngBytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4]!,
      pngBytes[offset + 5]!,
      pngBytes[offset + 6]!,
      pngBytes[offset + 7]!,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > pngBytes.length) break;

    if (type === 'IHDR' && length >= 13) {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = pngBytes[dataStart + 8]!;
      colorType = pngBytes[dataStart + 9]!;
    } else if (type === 'IDAT') {
      idatChunks.push(pngBytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4; // skip CRC
  }

  if (width <= 0 || height <= 0 || bitDepth !== 8) {
    throw new Error(
      `Unsupported PNG format (width=${width}, height=${height}, bitDepth=${bitDepth}).`,
    );
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (channels === 0) {
    throw new Error(`Unsupported PNG colorType=${colorType} (expected 0=Gray, 2=RGB, or 6=RGBA).`);
  }

  const totalIdat = idatChunks.reduce((sum, c) => sum + c.length, 0);
  const compressed = new Uint8Array(totalIdat);
  let pos = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, pos);
    pos += chunk.length;
  }

  const raw = inflateSync(compressed);
  const stride = width * channels;
  const recon = new Uint8Array(height * stride);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;

    for (let x = 0; x < stride; x += 1) {
      const xVal = raw[srcRow + x] ?? 0;
      const a = x >= channels ? (recon[dstRow + x - channels] ?? 0) : 0;
      const b = y > 0 ? (recon[dstRow - stride + x] ?? 0) : 0;
      const c = x >= channels && y > 0 ? (recon[dstRow - stride + x - channels] ?? 0) : 0;

      let val = xVal;
      if (filter === 1) val = (xVal + a) & 0xff;
      else if (filter === 2) val = (xVal + b) & 0xff;
      else if (filter === 3) val = (xVal + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (xVal + paethPredictor(a, b, c)) & 0xff;
      recon[dstRow + x] = val;
    }
  }

  const rgb = new Uint8Array(width * height * 3);
  if (channels === 3) {
    rgb.set(recon);
  } else if (channels === 4) {
    for (let i = 0, j = 0; i < recon.length; i += 4, j += 3) {
      rgb[j] = recon[i]!;
      rgb[j + 1] = recon[i + 1]!;
      rgb[j + 2] = recon[i + 2]!;
    }
  } else {
    for (let i = 0, j = 0; i < recon.length; i += 1, j += 3) {
      const g = recon[i]!;
      rgb[j] = g;
      rgb[j + 1] = g;
      rgb[j + 2] = g;
    }
  }

  return { width, height, rgb };
}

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
