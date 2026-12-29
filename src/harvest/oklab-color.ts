/**
 * Pure SSR-safe perceptual OKLab/OKLCH color clustering, Rec. 709 luminance stats,
 * perceptual hashes (`dHash`/`aHash`), Sobel edge-density, negative-space, and
 * Laplacian sharpness helpers operating strictly on pixel buffers.
 */
import { normalizeHexColor } from '../schema/ideogram-validator.js';

export interface OkLabColor {
  readonly L: number;
  readonly a: number;
  readonly b: number;
}

export interface OkLchColor {
  readonly L: number;
  readonly C: number;
  readonly h: number; // degrees 0..360
}

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface LuminanceStats {
  readonly meanLuminance: number;
  readonly p5: number;
  readonly p50: number;
  readonly p95: number;
  readonly deepShadowLt40Pct: number;
  readonly highlightGt200Pct: number;
}

export interface PaletteExtractionResult {
  readonly palette: readonly string[];
  readonly temperatureBand: 'warm' | 'neutral' | 'cool';
  readonly chromaSpread: number;
  readonly hueHistogram12: readonly number[];
}

export interface OkLabPaletteOptions {
  /** Maximum colors to return (clamped to <= 16 global or <= 5 element crop). */
  readonly maxColors?: number;
  /** Apply 1.75x weight inside the inner 50% width/height box (for element bbox crops). */
  readonly centerWeighted?: boolean;
  /** Precomputed deepShadowLt40Pct; when >= 18%, dark anchor shade is placed first. */
  readonly deepShadowLt40Pct?: number;
}

function clampByte(n: number): number {
  if (n <= 0) return 0;
  if (n >= 255) return 255;
  return Math.round(n);
}

function srgbChannelToLinear(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearChannelToSrgb(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  const c = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return clampByte(c * 255);
}

export function rgbToHex(rgb: RgbColor): string {
  const r = clampByte(rgb.r).toString(16).padStart(2, '0');
  const g = clampByte(rgb.g).toString(16).padStart(2, '0');
  const b = clampByte(rgb.b).toString(16).padStart(2, '0');
  return normalizeHexColor(`#${r}${g}${b}`);
}

export function hexToRgb(hex: string): RgbColor | null {
  const normalized = normalizeHexColor(hex);
  if (normalized.length !== 7 || !normalized.startsWith('#')) return null;
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  if (![r, g, b].every((n) => Number.isFinite(n))) return null;
  return { r, g, b };
}

export function srgbToOkLab(r: number, g: number, b: number): OkLabColor {
  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const lRoot = Math.cbrt(Math.max(0, l));
  const mRoot = Math.cbrt(Math.max(0, m));
  const sRoot = Math.cbrt(Math.max(0, s));

  return {
    L: 0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot,
    a: 1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot,
    b: 0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot,
  };
}

export function okLabToSrgb(lab: OkLabColor): RgbColor {
  const lRoot = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const mRoot = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const sRoot = lab.L - 0.0894841775 * lab.a - 1.291485548 * lab.b;

  const l = lRoot * lRoot * lRoot;
  const m = mRoot * mRoot * mRoot;
  const s = sRoot * sRoot * sRoot;

  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return {
    r: linearChannelToSrgb(lr),
    g: linearChannelToSrgb(lg),
    b: linearChannelToSrgb(lb),
  };
}

export function okLabToOkLch(lab: OkLabColor): OkLchColor {
  const C = Math.hypot(lab.a, lab.b);
  let h = (Math.atan2(lab.b, lab.a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { L: lab.L, C, h };
}

export function computeOkLabDeltaE(a: OkLabColor, b: OkLabColor): number {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

export function hexToOkLab(hex: string): OkLabColor | null {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  return srgbToOkLab(rgb.r, rgb.g, rgb.b);
}

/**
 * Computes Rec. 709 luminance `Y = 0.2126 * R + 0.7152 * G + 0.0722 * B` on `[0..255]`.
 */
export function rec709Luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function computeLuminanceStats(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): LuminanceStats {
  const histogram = new Uint32Array(256);
  let count = 0;
  let sum = 0;
  let darkCount = 0;
  let brightCount = 0;

  const totalPixels = Math.min(width * height, Math.floor(rgba.length / 4));
  for (let i = 0; i < totalPixels; i += 1) {
    const offset = i * 4;
    const alpha = rgba[offset + 3] ?? 255;
    if (alpha < 96) continue;
    const y = rec709Luminance(rgba[offset] ?? 0, rgba[offset + 1] ?? 0, rgba[offset + 2] ?? 0);
    const bin = clampByte(y);
    histogram[bin] = (histogram[bin] ?? 0) + 1;
    sum += y;
    count += 1;
    if (y < 40) darkCount += 1;
    if (y > 200) brightCount += 1;
  }

  if (count === 0) {
    return {
      meanLuminance: 0,
      p5: 0,
      p50: 0,
      p95: 0,
      deepShadowLt40Pct: 0,
      highlightGt200Pct: 0,
    };
  }

  const percentile = (q: number): number => {
    const target = Math.max(1, Math.ceil(count * q));
    let running = 0;
    for (let bin = 0; bin < 256; bin += 1) {
      running += histogram[bin] ?? 0;
      if (running >= target) return bin;
    }
    return 255;
  };

  return {
    meanLuminance: Number((sum / count).toFixed(2)),
    p5: percentile(0.05),
    p50: percentile(0.5),
    p95: percentile(0.95),
    deepShadowLt40Pct: Number(((darkCount / count) * 100).toFixed(2)),
    highlightGt200Pct: Number(((brightCount / count) * 100).toFixed(2)),
  };
}

interface WeightedSample {
  readonly L: number;
  readonly a: number;
  readonly b: number;
  readonly weight: number;
}

/**
 * Deterministic farthest-point initialized OKLab k-means clustering:
 * - Skips pixels with `alpha < 96`
 * - Uses `1.75x` weight inside inner 50% width/height when `centerWeighted` is set
 * - Runs up to `maxIterations = 12`, merges clusters within `Delta E < 0.04`
 * - Orders dark anchor shade first when `deepShadowLt40Pct >= 18%`
 */
export function extractOkLabPalette(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options: OkLabPaletteOptions = {},
): PaletteExtractionResult {
  const cap = options.centerWeighted ? 5 : 16;
  const maxColors = Math.max(1, Math.min(cap, Math.floor(options.maxColors ?? cap)));
  const totalPixels = Math.min(width * height, Math.floor(rgba.length / 4));
  const step = totalPixels > 8192 ? Math.ceil(totalPixels / 8192) : 1;

  const innerMinX = width * 0.25;
  const innerMaxX = width * 0.75;
  const innerMinY = height * 0.25;
  const innerMaxY = height * 0.75;

  const samples: WeightedSample[] = [];
  const hueHistogram = new Array<number>(12).fill(0);
  let totalWeight = 0;
  let warmWeight = 0;
  let coolWeight = 0;
  let chromaSum = 0;
  let chromaSqSum = 0;

  for (let i = 0; i < totalPixels; i += step) {
    const offset = i * 4;
    const alpha = rgba[offset + 3] ?? 255;
    if (alpha < 96) continue;
    const r = rgba[offset] ?? 0;
    const g = rgba[offset + 1] ?? 0;
    const b = rgba[offset + 2] ?? 0;
    const x = i % width;
    const y = Math.floor(i / width);
    const inCenter =
      options.centerWeighted &&
      x >= innerMinX &&
      x <= innerMaxX &&
      y >= innerMinY &&
      y <= innerMaxY;
    const weight = inCenter ? 1.75 : 1;

    const lab = srgbToOkLab(r, g, b);
    samples.push({ L: lab.L, a: lab.a, b: lab.b, weight });

    const lch = okLabToOkLch(lab);
    totalWeight += weight;
    chromaSum += lch.C * weight;
    chromaSqSum += lch.C * lch.C * weight;

    if (lch.C > 0.025) {
      const bin = Math.floor((((lch.h % 360) + 360) % 360) / 30) % 12;
      hueHistogram[bin] = (hueHistogram[bin] ?? 0) + weight;
      if (lab.b > 0.015 || lab.a > 0.03) {
        warmWeight += weight;
      } else if (lab.b < -0.015 || lab.a < -0.03) {
        coolWeight += weight;
      }
    }
  }

  if (samples.length === 0) {
    return {
      palette: [],
      temperatureBand: 'neutral',
      chromaSpread: 0,
      hueHistogram12: hueHistogram,
    };
  }

  const normalizedHueHist =
    totalWeight > 0
      ? hueHistogram.map((val) => Number((val / totalWeight).toFixed(4)))
      : hueHistogram;
  const meanChroma = totalWeight > 0 ? chromaSum / totalWeight : 0;
  const variance =
    totalWeight > 0 ? Math.max(0, chromaSqSum / totalWeight - meanChroma * meanChroma) : 0;
  const chromaSpread = Number(Math.sqrt(variance).toFixed(4));
  const tempRatio = (warmWeight - coolWeight) / Math.max(1e-6, warmWeight + coolWeight);
  const temperatureBand: 'warm' | 'neutral' | 'cool' =
    warmWeight + coolWeight < totalWeight * 0.08
      ? 'neutral'
      : tempRatio > 0.2
        ? 'warm'
        : tempRatio < -0.2
          ? 'cool'
          : 'neutral';

  // Deterministic seed 0: highest-weight sample closest to lowest luminance anchor
  const k = Math.min(maxColors, samples.length);
  const centroids: Array<{ L: number; a: number; b: number }> = [];
  let firstIdx = 0;
  let bestFirstScore = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i]!;
    const score = s.weight * (1 + (1 - Math.abs(s.L - 0.5)));
    if (score > bestFirstScore) {
      bestFirstScore = score;
      firstIdx = i;
    }
  }
  const seed0 = samples[firstIdx]!;
  centroids.push({ L: seed0.L, a: seed0.a, b: seed0.b });

  // Deterministic farthest-point selection
  while (centroids.length < k) {
    let farthestIdx = 0;
    let farthestDist = -1;
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i]!;
      let minDist = Number.POSITIVE_INFINITY;
      for (let c = 0; c < centroids.length; c += 1) {
        const dist = computeOkLabDeltaE(s, centroids[c]!);
        if (dist < minDist) minDist = dist;
      }
      const weightedDist = minDist * s.weight;
      if (weightedDist > farthestDist) {
        farthestDist = weightedDist;
        farthestIdx = i;
      }
    }
    if (farthestDist <= 1e-6) break;
    const picked = samples[farthestIdx]!;
    centroids.push({ L: picked.L, a: picked.a, b: picked.b });
  }

  // Up to 12 k-means iterations
  const assignments = new Int32Array(samples.length);
  const clusterWeights = new Float64Array(centroids.length);
  const maxIterations = 12;

  for (let iter = 0; iter < maxIterations; iter += 1) {
    const sumL = new Float64Array(centroids.length);
    const sumA = new Float64Array(centroids.length);
    const sumB = new Float64Array(centroids.length);
    clusterWeights.fill(0);
    let moved = false;

    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i]!;
      let bestCluster = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let c = 0; c < centroids.length; c += 1) {
        const dist = computeOkLabDeltaE(s, centroids[c]!);
        if (dist < bestDist) {
          bestDist = dist;
          bestCluster = c;
        }
      }
      if (assignments[i] !== bestCluster) {
        assignments[i] = bestCluster;
        moved = true;
      }
      sumL[bestCluster] = (sumL[bestCluster] ?? 0) + s.L * s.weight;
      sumA[bestCluster] = (sumA[bestCluster] ?? 0) + s.a * s.weight;
      sumB[bestCluster] = (sumB[bestCluster] ?? 0) + s.b * s.weight;
      clusterWeights[bestCluster] = (clusterWeights[bestCluster] ?? 0) + s.weight;
    }

    for (let c = 0; c < centroids.length; c += 1) {
      const w = clusterWeights[c] ?? 0;
      if (w <= 0) continue;
      centroids[c] = {
        L: (sumL[c] ?? 0) / w,
        a: (sumA[c] ?? 0) / w,
        b: (sumB[c] ?? 0) / w,
      };
    }
    if (!moved) break;
  }

  // Sort by cluster weight descending, then merge pairs within OKLab ΔE < 0.04
  const ranked = centroids
    .map((lab, idx) => ({ lab, weight: clusterWeights[idx] ?? 0 }))
    .filter((entry) => entry.weight > 0)
    .sort((a, b) => b.weight - a.weight);

  const merged: Array<{ lab: OkLabColor; weight: number }> = [];
  for (const item of ranked) {
    const existing = merged.find((target) => computeOkLabDeltaE(target.lab, item.lab) < 0.04);
    if (existing) {
      const combined = existing.weight + item.weight;
      existing.lab = {
        L: (existing.lab.L * existing.weight + item.lab.L * item.weight) / combined,
        a: (existing.lab.a * existing.weight + item.lab.a * item.weight) / combined,
        b: (existing.lab.b * existing.weight + item.lab.b * item.weight) / combined,
      };
      existing.weight = combined;
    } else {
      merged.push({ lab: item.lab, weight: item.weight });
    }
  }

  // Order dark anchor shade first when deepShadowLt40Pct >= 18%
  const shadowPct =
    options.deepShadowLt40Pct ?? computeLuminanceStats(rgba, width, height).deepShadowLt40Pct;
  const limited = merged.sort((a, b) => b.weight - a.weight).slice(0, maxColors);
  if (shadowPct >= 18 && limited.length > 1) {
    let darkestIdx = 0;
    for (let i = 1; i < limited.length; i += 1) {
      if (limited[i]!.lab.L < limited[darkestIdx]!.lab.L) {
        darkestIdx = i;
      }
    }
    if (darkestIdx > 0 && limited[darkestIdx]!.lab.L < 0.42) {
      const [darkest] = limited.splice(darkestIdx, 1);
      if (darkest) limited.unshift(darkest);
    }
  }

  const dedupedHexes: string[] = [];
  const seen = new Set<string>();
  for (const entry of limited) {
    const hex = rgbToHex(okLabToSrgb(entry.lab));
    if (!seen.has(hex)) {
      seen.add(hex);
      dedupedHexes.push(hex);
    }
  }

  return {
    palette: dedupedHexes,
    temperatureBand,
    chromaSpread,
    hueHistogram12: normalizedHueHist,
  };
}

function sampleGrayscaleGrid(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  gridW: number,
  gridH: number,
): Float64Array {
  const out = new Float64Array(gridW * gridH);
  for (let gy = 0; gy < gridH; gy += 1) {
    const y0 = Math.floor((gy * height) / gridH);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / gridH));
    for (let gx = 0; gx < gridW; gx += 1) {
      const x0 = Math.floor((gx * width) / gridW);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / gridW));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < Math.min(height, y1); y += 1) {
        for (let x = x0; x < Math.min(width, x1); x += 1) {
          const offset = (y * width + x) * 4;
          sum += rec709Luminance(rgba[offset] ?? 0, rgba[offset + 1] ?? 0, rgba[offset + 2] ?? 0);
          count += 1;
        }
      }
      out[gy * gridW + gx] = count > 0 ? sum / count : 0;
    }
  }
  return out;
}

function bitsToHex64(bits: Uint8Array): string {
  let hex = '';
  for (let nibble = 0; nibble < 16; nibble += 1) {
    const base = nibble * 4;
    const val =
      ((bits[base] ?? 0) << 3) |
      ((bits[base + 1] ?? 0) << 2) |
      ((bits[base + 2] ?? 0) << 1) |
      (bits[base + 3] ?? 0);
    hex += val.toString(16);
  }
  return hex;
}

/**
 * Row-major MSB-first 16-char lowercase hex `dHash` (`9x8` horizontal comparison `left > right`).
 */
export function computeDHashHex64(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): string {
  if (width <= 0 || height <= 0) return '0000000000000000';
  const grid = sampleGrayscaleGrid(rgba, width, height, 9, 8);
  const bits = new Uint8Array(64);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const left = grid[y * 9 + x] ?? 0;
      const right = grid[y * 9 + x + 1] ?? 0;
      bits[y * 8 + x] = left > right ? 1 : 0;
    }
  }
  return bitsToHex64(bits);
}

/**
 * Row-major MSB-first 16-char lowercase hex `aHash` (`8x8`, `lum >= mean`).
 */
export function computeAHashHex64(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): string {
  if (width <= 0 || height <= 0) return '0000000000000000';
  const grid = sampleGrayscaleGrid(rgba, width, height, 8, 8);
  let sum = 0;
  for (let i = 0; i < 64; i += 1) sum += grid[i] ?? 0;
  const mean = sum / 64;
  const bits = new Uint8Array(64);
  for (let i = 0; i < 64; i += 1) {
    bits[i] = (grid[i] ?? 0) >= mean ? 1 : 0;
  }
  return bitsToHex64(bits);
}

export function hammingDistanceHex64(hashA: string, hashB: string): number {
  const a = hashA.trim().toLowerCase().padStart(16, '0').slice(-16);
  const b = hashB.trim().toLowerCase().padStart(16, '0').slice(-16);
  let dist = 0;
  for (let i = 0; i < 16; i += 1) {
    const valA = Number.parseInt(a[i] ?? '0', 16);
    const valB = Number.parseInt(b[i] ?? '0', 16);
    if (!Number.isFinite(valA) || !Number.isFinite(valB)) continue;
    let xor = valA ^ valB;
    while (xor > 0) {
      dist += xor & 1;
      xor >>= 1;
    }
  }
  return dist;
}

export interface StructuralMetrics {
  readonly edgeGrid3x3: readonly number[];
  readonly negativeSpaceRatio: number;
  readonly laplacianSharpness: number;
}

/**
 * Computes a `3x3` Sobel edge-density grid, negative-space ratio (pixels with low local gradient
 * suitable for text placement), and Laplacian variance sharpness.
 */
export function computeStructuralMetrics(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): StructuralMetrics {
  if (width < 3 || height < 3) {
    return {
      edgeGrid3x3: new Array<number>(9).fill(0),
      negativeSpaceRatio: 1,
      laplacianSharpness: 0,
    };
  }

  const luma = new Float32Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const offset = i * 4;
    luma[i] = rec709Luminance(rgba[offset] ?? 0, rgba[offset + 1] ?? 0, rgba[offset + 2] ?? 0);
  }

  const gridSum = new Float64Array(9);
  const gridCount = new Uint32Array(9);
  let calmPixels = 0;
  let interiorPixels = 0;
  let lapSum = 0;
  let lapSqSum = 0;

  for (let y = 1; y < height - 1; y += 1) {
    const gy = Math.min(2, Math.floor((y * 3) / height));
    for (let x = 1; x < width - 1; x += 1) {
      const gx = Math.min(2, Math.floor((x * 3) / width));
      const idx = y * width + x;

      const tl = luma[idx - width - 1] ?? 0;
      const tc = luma[idx - width] ?? 0;
      const tr = luma[idx - width + 1] ?? 0;
      const ml = luma[idx - 1] ?? 0;
      const mc = luma[idx] ?? 0;
      const mr = luma[idx + 1] ?? 0;
      const bl = luma[idx + width - 1] ?? 0;
      const bc = luma[idx + width] ?? 0;
      const br = luma[idx + width + 1] ?? 0;

      const sobelX = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const sobelY = -tl - 2 * tc - tr + bl + 2 * bc + br;
      const mag = Math.min(1, Math.hypot(sobelX, sobelY) / 1020);
      const cell = gy * 3 + gx;
      gridSum[cell] = (gridSum[cell] ?? 0) + mag;
      gridCount[cell] = (gridCount[cell] ?? 0) + 1;
      if (mag < 0.08) calmPixels += 1;

      const lap = tc + bc + ml + mr - 4 * mc;
      lapSum += lap;
      lapSqSum += lap * lap;
      interiorPixels += 1;
    }
  }

  const edgeGrid3x3 = Array.from({ length: 9 }, (_, i) => {
    const c = gridCount[i] ?? 0;
    return c > 0 ? Number(((gridSum[i] ?? 0) / c).toFixed(4)) : 0;
  });

  const meanLap = interiorPixels > 0 ? lapSum / interiorPixels : 0;
  const lapVariance =
    interiorPixels > 0 ? Math.max(0, lapSqSum / interiorPixels - meanLap * meanLap) : 0;

  return {
    edgeGrid3x3,
    negativeSpaceRatio: interiorPixels > 0 ? Number((calmPixels / interiorPixels).toFixed(4)) : 1,
    laplacianSharpness: Number(lapVariance.toFixed(2)),
  };
}

/**
 * Bidirectional symmetric mean-minimum OKLab `Delta E` between two hex palettes.
 * Returns `null` when either palette has no valid hex colors.
 */
export function computeMeanMinPaletteDeltaE(
  paletteA: readonly string[],
  paletteB: readonly string[],
): number | null {
  const labsA = paletteA.map(hexToOkLab).filter((v): v is OkLabColor => v !== null);
  const labsB = paletteB.map(hexToOkLab).filter((v): v is OkLabColor => v !== null);
  if (labsA.length === 0 || labsB.length === 0) return null;

  const meanMin = (src: readonly OkLabColor[], dst: readonly OkLabColor[]): number => {
    let total = 0;
    for (const a of src) {
      let minD = Number.POSITIVE_INFINITY;
      for (const b of dst) {
        const d = computeOkLabDeltaE(a, b);
        if (d < minD) minD = d;
      }
      total += minD;
    }
    return total / src.length;
  };

  return (meanMin(labsA, labsB) + meanMin(labsB, labsA)) / 2;
}

/**
 * Pure: dominant OKLab palette (center-weighted, up to 5 `#RRGGBB`) of an Ideogram
 * `[y_min, x_min, y_max, x_max]` box (0..1000) inside an RGBA buffer. Returns `[]` for a box that
 * collapses to zero pixels.
 */
export function extractBoxPalette(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  bbox: readonly [number, number, number, number],
): readonly string[] {
  const clamp01k = (v: number): number => Math.max(0, Math.min(1000, v));
  const x0 = Math.floor((clamp01k(Math.min(bbox[1], bbox[3])) / 1000) * width);
  const x1 = Math.ceil((clamp01k(Math.max(bbox[1], bbox[3])) / 1000) * width);
  const y0 = Math.floor((clamp01k(Math.min(bbox[0], bbox[2])) / 1000) * height);
  const y1 = Math.ceil((clamp01k(Math.max(bbox[0], bbox[2])) / 1000) * height);
  const cropW = Math.min(width, x1) - x0;
  const cropH = Math.min(height, y1) - y0;
  if (cropW < 1 || cropH < 1) return [];
  const crop = new Uint8Array(cropW * cropH * 4);
  for (let row = 0; row < cropH; row += 1) {
    const srcStart = ((y0 + row) * width + x0) * 4;
    crop.set(rgba.subarray(srcStart, srcStart + cropW * 4), row * cropW * 4);
  }
  return extractOkLabPalette(crop, cropW, cropH, { maxColors: 5, centerWeighted: true }).palette;
}
