/**
 * Browser Stage 0 media decoder, derivative scaler, pixel-report generator, and
 * margin-labeled comparison thumbnail renderer.
 *
 * Strictly SSR-safe: zero browser globals accessed at module evaluation time.
 * Runs asynchronously on the main thread in Phase 1; Web Worker wrapping is deferred to Phase 2.
 */
import {
  detectRasterImageMimeType,
  type Stage0PixelReport,
  VISION_QUEUE_LIMITS,
} from '../schema/harvest-types.js';
import {
  computeAHashHex64,
  computeDHashHex64,
  computeLuminanceStats,
  computeStructuralMetrics,
  extractBoxPalette,
  extractOkLabPalette,
} from './oklab-color.js';

export { extractBoxPalette };

export class Stage0DecodeError extends Error {
  readonly code = 'invalid_image' as const;

  constructor(message: string) {
    super(message);
    this.name = 'Stage0DecodeError';
  }
}

export interface Stage0PassOptions {
  /** Max global palette colors (clamped <= 16). */
  readonly maxPaletteColors?: number;
  /** Max working buffer dimension for pixel analysis (default 256). */
  readonly workingSize?: number;
  /** Skip encoding the `mid_1024` derivative (returns `mid1024Blob: null`) for thumb-only snapshotting. */
  readonly skipMidProxy?: boolean;
}

export interface Stage0PassOutput {
  readonly report: Stage0PixelReport;
  readonly mid1024Blob: Blob | null;
  readonly thumb256Blob: Blob;
}

const KNOWN_ASPECT_RATIOS: readonly { readonly preset: string; readonly ratio: number }[] =
  Object.freeze([
    { preset: '1:1', ratio: 1 },
    { preset: '16:9', ratio: 16 / 9 },
    { preset: '9:16', ratio: 9 / 16 },
    { preset: '4:3', ratio: 4 / 3 },
    { preset: '3:4', ratio: 3 / 4 },
    { preset: '3:2', ratio: 3 / 2 },
    { preset: '2:3', ratio: 2 / 3 },
    { preset: '21:9', ratio: 21 / 9 },
    { preset: '3:1', ratio: 3 },
  ]);

function classifyAspectRatioPreset(width: number, height: number): string {
  if (width <= 0 || height <= 0) return 'custom';
  const ratio = width / height;
  let best = 'custom';
  let bestDiff = 0.08;
  for (const item of KNOWN_ASPECT_RATIOS) {
    const diff = Math.abs(ratio - item.ratio) / item.ratio;
    if (diff < bestDiff) {
      bestDiff = diff;
      best = item.preset;
    }
  }
  return best;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle === 'undefined') {
    throw new Stage0DecodeError('Web Crypto SHA-256 is unavailable in this environment.');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += (view[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

function fitWithinLongEdge(
  width: number,
  height: number,
  maxLongEdge: number,
): { width: number; height: number } {
  const longEdge = Math.max(width, height);
  if (longEdge <= maxLongEdge) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  }
  const scale = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

interface DrawableCanvasBundle {
  readonly width: number;
  readonly height: number;
  readonly drawBitmap: (bitmap: ImageBitmap, w: number, h: number) => void;
  readonly getImageData: () => ImageData;
  readonly toBlob: (mimeType: string, quality: number) => Promise<Blob>;
  readonly get2dContext: () => CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}

function createCanvasSurface(width: number, height: number): DrawableCanvasBundle {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Stage0DecodeError('Unable to create OffscreenCanvas 2D context.');
    return {
      width,
      height,
      drawBitmap(bitmap, w, h) {
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(bitmap, 0, 0, w, h);
      },
      getImageData() {
        return ctx.getImageData(0, 0, width, height);
      },
      toBlob(mimeType, quality) {
        return canvas.convertToBlob({ type: mimeType, quality });
      },
      get2dContext() {
        return ctx;
      },
    };
  }

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Stage0DecodeError('Unable to create HTMLCanvasElement 2D context.');
    return {
      width,
      height,
      drawBitmap(bitmap, w, h) {
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(bitmap, 0, 0, w, h);
      },
      getImageData() {
        return ctx.getImageData(0, 0, width, height);
      },
      toBlob(mimeType, quality) {
        return new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (blob) => {
              if (blob) resolve(blob);
              else reject(new Stage0DecodeError(`Failed to encode ${mimeType} derivative.`));
            },
            mimeType,
            quality,
          );
        });
      },
      get2dContext() {
        return ctx;
      },
    };
  }

  throw new Stage0DecodeError('Canvas APIs are unavailable outside a browser context.');
}

async function encodeDerivative(surface: DrawableCanvasBundle, maxBytes?: number): Promise<Blob> {
  const encodeFallback = async (): Promise<Blob> => {
    try {
      const jpegBlob = await surface.toBlob('image/jpeg', 0.86);
      if (jpegBlob.type === 'image/jpeg') return jpegBlob;
    } catch {
      // Fall through to PNG below
    }
    return surface.toBlob('image/png', 1);
  };

  let blob: Blob;
  try {
    blob = await surface.toBlob('image/webp', 0.86);
  } catch {
    return encodeFallback();
  }
  if (blob.type !== 'image/webp') {
    return encodeFallback();
  }
  if (maxBytes && blob.size > maxBytes) {
    return surface.toBlob('image/webp', 0.72);
  }
  return blob;
}

/**
 * Decodes an image blob in the browser with EXIF orientation normalization, generates
 * `mid_1024` and `thumb_256` derivative blobs, and computes the Stage 0 pixel report.
 */
export async function runStage0PixelPass(
  blob: Blob,
  options: Stage0PassOptions = {},
): Promise<Stage0PassOutput> {
  const rawBuffer = await blob.arrayBuffer();
  const rawBytes = new Uint8Array(rawBuffer);
  const mimeType = detectRasterImageMimeType(rawBytes);
  if (!mimeType) {
    throw new Stage0DecodeError(
      'Unsupported or corrupt image payload. Accepted formats: PNG, JPEG, WebP, AVIF, GIF, BMP.',
    );
  }

  if (typeof createImageBitmap !== 'function') {
    throw new Stage0DecodeError('createImageBitmap is unavailable in this environment.');
  }

  const contentHash = await computeSha256Hex(rawBytes);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([rawBytes], { type: mimeType }), {
      imageOrientation: 'from-image',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Stage0DecodeError(`Failed to decode image bitmap: ${msg}`);
  }

  try {
    const normalizedWidth = bitmap.width;
    const normalizedHeight = bitmap.height;
    const workingCap = Math.max(32, Math.min(256, Math.floor(options.workingSize ?? 256)));
    const workDims = fitWithinLongEdge(normalizedWidth, normalizedHeight, workingCap);
    const thumbDims = fitWithinLongEdge(normalizedWidth, normalizedHeight, 256);

    const workSurface = createCanvasSurface(workDims.width, workDims.height);
    workSurface.drawBitmap(bitmap, workDims.width, workDims.height);
    const imgData = workSurface.getImageData();

    const computeStart = performance.now();
    const luminance = computeLuminanceStats(imgData.data, workDims.width, workDims.height);
    const paletteResult = extractOkLabPalette(imgData.data, workDims.width, workDims.height, {
      maxColors: options.maxPaletteColors ?? 16,
      deepShadowLt40Pct: luminance.deepShadowLt40Pct,
    });
    const dHashHex64 = computeDHashHex64(imgData.data, workDims.width, workDims.height);
    const aHashHex64 = computeAHashHex64(imgData.data, workDims.width, workDims.height);
    const structural = computeStructuralMetrics(imgData.data, workDims.width, workDims.height);
    const computeDurationMs = Number((performance.now() - computeStart).toFixed(2));

    let mid1024Blob: Blob | null = null;
    if (!options.skipMidProxy) {
      const midDims = fitWithinLongEdge(normalizedWidth, normalizedHeight, 1024);
      const midSurface = createCanvasSurface(midDims.width, midDims.height);
      midSurface.drawBitmap(bitmap, midDims.width, midDims.height);
      mid1024Blob = await encodeDerivative(midSurface, VISION_QUEUE_LIMITS.maxExtractFileBytes);
    }

    const thumbSurface = createCanvasSurface(thumbDims.width, thumbDims.height);
    thumbSurface.drawBitmap(bitmap, thumbDims.width, thumbDims.height);
    const thumb256Blob = await encodeDerivative(thumbSurface);

    const report: Stage0PixelReport = {
      contentHash,
      mimeType,
      normalizedWidth,
      normalizedHeight,
      aspectRatioPreset: classifyAspectRatioPreset(normalizedWidth, normalizedHeight),
      globalPalette: paletteResult.palette,
      temperatureBand: paletteResult.temperatureBand,
      chromaSpread: paletteResult.chromaSpread,
      hueHistogram12: paletteResult.hueHistogram12,
      meanLuminance: luminance.meanLuminance,
      p5: luminance.p5,
      p50: luminance.p50,
      p95: luminance.p95,
      deepShadowLt40Pct: luminance.deepShadowLt40Pct,
      highlightGt200Pct: luminance.highlightGt200Pct,
      dHashHex64,
      aHashHex64,
      edgeGrid3x3: structural.edgeGrid3x3,
      negativeSpaceRatio: structural.negativeSpaceRatio,
      laplacianSharpness: structural.laplacianSharpness,
      computeDurationMs,
    };

    return { report, mid1024Blob, thumb256Blob };
  } finally {
    bitmap.close();
  }
}

export interface NormalizedPng8Plate {
  readonly pngBytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly sha256: string;
}

/**
 * Encodes an EXIF-oriented, `<= maxEdge` (default `1024px`) 8-bit non-interlaced PNG plate
 * suitable for `PUT /api/evals/staging/blobs/:sha256?role=measure_png8`.
 */
export async function encodeNormalizedPng8Plate(
  blob: Blob,
  maxEdge = 1024,
): Promise<NormalizedPng8Plate> {
  if (typeof createImageBitmap !== 'function') {
    throw new Stage0DecodeError('createImageBitmap is unavailable in this environment.');
  }
  const rawBytes = new Uint8Array(await blob.arrayBuffer());
  const mimeType = detectRasterImageMimeType(rawBytes);
  if (!mimeType) {
    throw new Stage0DecodeError('Unsupported or corrupt image payload.');
  }
  const bitmap = await createImageBitmap(new Blob([rawBytes], { type: mimeType }), {
    imageOrientation: 'from-image',
  });
  try {
    const dims = fitWithinLongEdge(bitmap.width, bitmap.height, Math.min(1024, maxEdge));
    const surface = createCanvasSurface(dims.width, dims.height);
    surface.drawBitmap(bitmap, dims.width, dims.height);
    const pngBlob = await surface.toBlob('image/png', 1);
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    const sha256 = await computeSha256Hex(pngBytes);
    return {
      pngBytes,
      width: dims.width,
      height: dims.height,
      sha256,
    };
  } finally {
    bitmap.close();
  }
}

/**
 * Measures a center-weighted palette (up to 5 colors) inside each given box of the decoded image.
 * The image is decoded once at `<= 768 px` long edge, so measuring many boxes stays cheap.
 */
export async function measureElementPalettes(
  blob: Blob,
  boxes: readonly (readonly [number, number, number, number])[],
): Promise<readonly (readonly string[])[]> {
  if (boxes.length === 0) return [];
  if (typeof createImageBitmap !== 'function') {
    throw new Stage0DecodeError('createImageBitmap is unavailable in this environment.');
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const mimeType = detectRasterImageMimeType(bytes);
  if (!mimeType) throw new Stage0DecodeError('Unsupported or corrupt image payload.');
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }), {
    imageOrientation: 'from-image',
  });
  try {
    const dims = fitWithinLongEdge(bitmap.width, bitmap.height, 768);
    const surface = createCanvasSurface(dims.width, dims.height);
    surface.drawBitmap(bitmap, dims.width, dims.height);
    const data = surface.getImageData().data;
    return boxes.map((box) => extractBoxPalette(data, dims.width, dims.height, box));
  } finally {
    bitmap.close();
  }
}

/**
 * Renders a `<= 512 px` thumbnail with a high-contrast top-left `[IMG_1]..[IMG_6]` header bar
 * in the browser before uploading to `POST /api/vision/jobs` for `compareBatch`.
 */
export async function renderLabeledComparisonThumb(
  blob: Blob,
  label: string,
  maxLongEdge = 512,
): Promise<Blob> {
  const rawBytes = new Uint8Array(await blob.arrayBuffer());
  const mimeType = detectRasterImageMimeType(rawBytes);
  if (!mimeType) {
    throw new Stage0DecodeError('Cannot label invalid comparison thumbnail payload.');
  }
  if (typeof createImageBitmap !== 'function') {
    throw new Stage0DecodeError('createImageBitmap is unavailable in this environment.');
  }
  const bitmap = await createImageBitmap(new Blob([rawBytes], { type: mimeType }), {
    imageOrientation: 'from-image',
  });
  try {
    const dims = fitWithinLongEdge(bitmap.width, bitmap.height, Math.min(512, maxLongEdge));
    const surface = createCanvasSurface(dims.width, dims.height);
    surface.drawBitmap(bitmap, dims.width, dims.height);

    const ctx = surface.get2dContext();
    const safeLabel = label.trim().slice(0, 12) || '[IMG]';
    const fontSize = Math.max(14, Math.round(Math.min(dims.width, dims.height) * 0.065));
    ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const metrics = ctx.measureText(safeLabel);
    const padX = Math.round(fontSize * 0.55);
    const padY = Math.round(fontSize * 0.32);
    const boxW = Math.min(dims.width, Math.ceil(metrics.width + padX * 2));
    const boxH = Math.ceil(fontSize + padY * 2);

    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, boxW, boxH);
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'top';
    ctx.fillText(safeLabel, padX, padY);

    return await encodeDerivative(surface, VISION_QUEUE_LIMITS.maxCompareEachBytes);
  } finally {
    bitmap.close();
  }
}
