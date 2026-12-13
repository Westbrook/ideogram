/**
 * Client-side dominant hex color palette extractor for Reference Strip images.
 * Safe to import during SSR (never touches browser globals at module evaluation time).
 */
import { normalizeHexColor } from '../schema/ideogram-validator.js';

interface ColorBucket {
  count: number;
  rSum: number;
  gSum: number;
  bSum: number;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const hex = (n: number) => clamp(n).toString(16).padStart(2, '0').toUpperCase();
  return normalizeHexColor(`#${hex(r)}${hex(g)}${hex(b)}`);
}

function colorDistance(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export async function extractDominantHexPaletteFromImageUrl(
  imageUrl: string,
  maxColors = 6,
): Promise<readonly string[]> {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || !imageUrl) {
    return [];
  }

  return new Promise<readonly string[]>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      try {
        const sampleSize = 48;
        const canvas = document.createElement('canvas');
        canvas.width = sampleSize;
        canvas.height = sampleSize;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve([]);
          return;
        }
        ctx.drawImage(img, 0, 0, sampleSize, sampleSize);
        const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize);

        // Quantize RGB into 32-level bins (8x8x8 = 512 buckets)
        const buckets = new Map<number, ColorBucket>();
        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3] ?? 255;
          if (alpha < 96) continue;
          const r = data[i] ?? 0;
          const g = data[i + 1] ?? 0;
          const b = data[i + 2] ?? 0;
          const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
          const existing = buckets.get(key);
          if (existing) {
            existing.count += 1;
            existing.rSum += r;
            existing.gSum += g;
            existing.bSum += b;
          } else {
            buckets.set(key, { count: 1, rSum: r, gSum: g, bSum: b });
          }
        }

        const ranked = Array.from(buckets.values())
          .sort((a, b) => b.count - a.count)
          .map((b): readonly [number, number, number] => [
            b.rSum / b.count,
            b.gSum / b.count,
            b.bSum / b.count,
          ]);

        const chosen: (readonly [number, number, number])[] = [];
        for (const candidate of ranked) {
          if (chosen.length >= maxColors) break;
          if (chosen.every((prev) => colorDistance(prev, candidate) >= 38)) {
            chosen.push(candidate);
          }
        }
        // Relax threshold if image is monochromatic/low-contrast
        if (chosen.length < Math.min(3, ranked.length)) {
          for (const candidate of ranked) {
            if (chosen.length >= maxColors) break;
            if (chosen.every((prev) => colorDistance(prev, candidate) >= 14)) {
              chosen.push(candidate);
            }
          }
        }

        // Sort darkest -> lightest so shadow anchor sits first in style_description.color_palette
        chosen.sort(
          (a, b) =>
            0.2126 * a[0] +
            0.7152 * a[1] +
            0.0722 * a[2] -
            (0.2126 * b[0] + 0.7152 * b[1] + 0.0722 * b[2]),
        );

        resolve(Object.freeze(chosen.map(([r, g, b]) => rgbToHex(r, g, b))));
      } catch {
        resolve([]);
      }
    };

    img.onerror = () => resolve([]);
    img.src = imageUrl;
  });
}
