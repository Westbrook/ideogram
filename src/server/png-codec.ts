/**
 * Shared pure-Node 8-bit PNG codec plus bbox cropping and RGB matte compositing.
 *
 * Consumed by `comfyui-ideogram-workflows.ts`, `reference-deriver.ts`,
 * `reference-fidelity-probe.ts`, and `eval-image-auditor.ts` so PNG encoding
 * and cropping logic exist in one place.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import type { IdeogramBBox } from '../schema/ideogram-types.js';

export interface DecodedRgbaImage {
  readonly width: number;
  readonly height: number;
  /** Tightly packed RGBA bytes (`width * height * 4`). */
  readonly rgba: Uint8Array;
}

export interface DecodedRgbImage {
  readonly width: number;
  readonly height: number;
  /** Tightly packed RGB bytes (`width * height * 3`). */
  readonly rgb: Uint8Array;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = (CRC32_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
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

export function isPngMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 137 &&
    bytes[1] === 80 &&
    bytes[2] === 78 &&
    bytes[3] === 71 &&
    bytes[4] === 13 &&
    bytes[5] === 10 &&
    bytes[6] === 26 &&
    bytes[7] === 10
  );
}

export class UnsupportedPngError extends Error {
  readonly code = 'unsupported_png' as const;

  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedPngError';
  }
}

export interface Png8HeaderInspection {
  readonly valid: boolean;
  readonly width: number;
  readonly height: number;
  readonly colorType: number;
  readonly bitDepth: number;
  readonly interlaceMethod: number;
  readonly hasExif: boolean;
  readonly reason?: string;
}

/**
 * Fast header-only validator for normalized 8-bit non-interlaced PNG plates (`<= 1024px` long edge,
 * grayscale/RGB/RGBA, zero `eXIf` orientation chunk).
 */
export function inspectPng8Header(pngBytes: Uint8Array, maxEdge = 1024): Png8HeaderInspection {
  if (pngBytes.length < 33 || !isPngMagicBytes(pngBytes)) {
    return {
      valid: false,
      width: 0,
      height: 0,
      colorType: 0,
      bitDepth: 0,
      interlaceMethod: 0,
      hasExif: false,
      reason: 'Input buffer is not a valid PNG image.',
    };
  }

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlaceMethod = 0;
  let hasIhdr = false;
  let hasExif = false;

  let offset = 8;
  while (offset + 8 <= pngBytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4] ?? 0,
      pngBytes[offset + 5] ?? 0,
      pngBytes[offset + 6] ?? 0,
      pngBytes[offset + 7] ?? 0,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > pngBytes.length) break;

    if (type === 'IHDR' && length >= 13) {
      hasIhdr = true;
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = pngBytes[dataStart + 8] ?? 0;
      colorType = pngBytes[dataStart + 9] ?? 0;
      interlaceMethod = pngBytes[dataStart + 12] ?? 0;
    } else if (type === 'eXIf') {
      hasExif = true;
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (!hasIhdr || width <= 0 || height <= 0) {
    return {
      valid: false,
      width,
      height,
      colorType,
      bitDepth,
      interlaceMethod,
      hasExif,
      reason: 'PNG is missing a valid IHDR chunk.',
    };
  }
  if (bitDepth !== 8) {
    return {
      valid: false,
      width,
      height,
      colorType,
      bitDepth,
      interlaceMethod,
      hasExif,
      reason: `Unsupported PNG bitDepth=${bitDepth} (expected 8).`,
    };
  }
  if (colorType !== 0 && colorType !== 2 && colorType !== 6) {
    return {
      valid: false,
      width,
      height,
      colorType,
      bitDepth,
      interlaceMethod,
      hasExif,
      reason: `Unsupported PNG colorType=${colorType} (expected 0=Gray, 2=RGB, or 6=RGBA).`,
    };
  }
  if (interlaceMethod !== 0) {
    return {
      valid: false,
      width,
      height,
      colorType,
      bitDepth,
      interlaceMethod,
      hasExif,
      reason: `Unsupported interlaced PNG (interlaceMethod=${interlaceMethod}; expected 0).`,
    };
  }
  if (hasExif) {
    return {
      valid: false,
      width,
      height,
      colorType,
      bitDepth,
      interlaceMethod,
      hasExif,
      reason: 'PNG contains an eXIf orientation chunk and must be normalized.',
    };
  }
  if (Math.max(width, height) > maxEdge) {
    return {
      valid: false,
      width,
      height,
      colorType,
      bitDepth,
      interlaceMethod,
      hasExif,
      reason: `PNG dimensions ${width}x${height} exceed max edge ${maxEdge}px.`,
    };
  }

  return {
    valid: true,
    width,
    height,
    colorType,
    bitDepth,
    interlaceMethod,
    hasExif,
  };
}

/**
 * Decodes standard 8-bit non-interlaced PNG buffers (grayscale, RGB, RGBA) into packed RGBA.
 */
export function decodePngToRgba(pngBytes: Uint8Array): DecodedRgbaImage {
  if (pngBytes.length < 33 || !isPngMagicBytes(pngBytes)) {
    throw new UnsupportedPngError('Input buffer is not a valid PNG image.');
  }

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlaceMethod = 0;
  const idatChunks: Uint8Array[] = [];

  let offset = 8;
  while (offset + 8 <= pngBytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4] ?? 0,
      pngBytes[offset + 5] ?? 0,
      pngBytes[offset + 6] ?? 0,
      pngBytes[offset + 7] ?? 0,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > pngBytes.length) break;

    if (type === 'IHDR' && length >= 13) {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = pngBytes[dataStart + 8] ?? 0;
      colorType = pngBytes[dataStart + 9] ?? 0;
      interlaceMethod = pngBytes[dataStart + 12] ?? 0;
    } else if (type === 'IDAT') {
      idatChunks.push(pngBytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4; // skip CRC
  }

  if (width <= 0 || height <= 0 || bitDepth !== 8) {
    throw new UnsupportedPngError(
      `Unsupported PNG format (width=${width}, height=${height}, bitDepth=${bitDepth}).`,
    );
  }

  if (interlaceMethod !== 0) {
    throw new UnsupportedPngError(
      `Unsupported interlaced PNG (interlaceMethod=${interlaceMethod}; Adam7 is not supported).`,
    );
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (channels === 0) {
    throw new UnsupportedPngError(
      `Unsupported PNG colorType=${colorType} (expected 0=Gray, 2=RGB, or 6=RGBA).`,
    );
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

  const rgba = new Uint8Array(width * height * 4);
  if (channels === 4) {
    rgba.set(recon);
  } else if (channels === 3) {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      rgba[j] = recon[i] ?? 0;
      rgba[j + 1] = recon[i + 1] ?? 0;
      rgba[j + 2] = recon[i + 2] ?? 0;
      rgba[j + 3] = 255;
    }
  } else {
    for (let i = 0, j = 0; i < recon.length; i += 1, j += 4) {
      const g = recon[i] ?? 0;
      rgba[j] = g;
      rgba[j + 1] = g;
      rgba[j + 2] = g;
      rgba[j + 3] = 255;
    }
  }

  return { width, height, rgba };
}

/**
 * Decodes standard 8-bit non-interlaced PNG buffers into tightly packed RGB bytes.
 */
export function decodePngToRgb(pngBytes: Uint8Array): DecodedRgbImage {
  const decoded = decodePngToRgba(pngBytes);
  const rgb = new Uint8Array(decoded.width * decoded.height * 3);
  for (let i = 0, j = 0; i < decoded.rgba.length; i += 4, j += 3) {
    rgb[j] = decoded.rgba[i] ?? 0;
    rgb[j + 1] = decoded.rgba[i + 1] ?? 0;
    rgb[j + 2] = decoded.rgba[i + 2] ?? 0;
  }
  return { width: decoded.width, height: decoded.height, rgb };
}

/**
 * Encodes an 8-bit RGB (`channels = 3`) or RGBA (`channels = 4`) PNG buffer.
 */
export function encodePng(
  width: number,
  height: number,
  data: Uint8Array,
  channels: 3 | 4,
): Uint8Array {
  const stride = width * channels;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // filter type None
    raw.set(data.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const compressed = deflateSync(raw);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 4 ? 6 : 2; // RGBA or RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const total = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let offset = 0;
  total.set(signature, offset);
  offset += signature.length;
  total.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  total.set(idatChunk, offset);
  offset += idatChunk.length;
  total.set(iendChunk, offset);
  return total;
}

/**
 * Encodes an 8-bit RGB PNG buffer from raw `width * height * 3` bytes.
 */
export function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  return encodePng(width, height, rgb, 3);
}

/**
 * Encodes an 8-bit RGBA PNG buffer from raw `width * height * 4` bytes.
 */
export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  return encodePng(width, height, rgba, 4);
}

/**
 * Slices a padded normalized `[y_min, x_min, y_max, x_max]` (0..1000) bbox from an RGBA image,
 * matching the rounding and clamping math of browser `renderBBoxCropBlob()`.
 */
export function cropRgbaBBox(
  image: DecodedRgbaImage,
  bbox: IdeogramBBox,
  paddingPct = 0.04,
): DecodedRgbaImage {
  const [y0, x0, y1, x1] = bbox;
  const clampedPad = Math.max(0, Math.min(0.25, paddingPct));
  const rawW = ((x1 - x0) / 1000) * image.width;
  const rawH = ((y1 - y0) / 1000) * image.height;
  const padX = rawW * clampedPad;
  const padY = rawH * clampedPad;

  const sx = Math.max(0, Math.floor((x0 / 1000) * image.width - padX));
  const sy = Math.max(0, Math.floor((y0 / 1000) * image.height - padY));
  const ex = Math.min(image.width, Math.ceil((x1 / 1000) * image.width + padX));
  const ey = Math.min(image.height, Math.ceil((y1 / 1000) * image.height + padY));
  const sw = Math.max(1, ex - sx);
  const sh = Math.max(1, ey - sy);

  const out = new Uint8Array(sw * sh * 4);
  for (let row = 0; row < sh; row += 1) {
    const srcOffset = ((sy + row) * image.width + sx) * 4;
    const dstOffset = row * sw * 4;
    out.set(image.rgba.subarray(srcOffset, srcOffset + sw * 4), dstOffset);
  }
  return { width: sw, height: sh, rgba: out };
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const cleaned = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [
      Number.parseInt(cleaned.slice(1, 3), 16),
      Number.parseInt(cleaned.slice(3, 5), 16),
      Number.parseInt(cleaned.slice(5, 7), 16),
    ];
  }
  return [128, 128, 128];
}

/**
 * Alpha-composites an RGBA image onto a flat opaque RGB matte (`backdropHex`, default `#808080`).
 * Formula: `out = round(src * a + bg * (1 - a))`.
 */
export function compositeRgbaOnMatte(
  image: DecodedRgbaImage,
  backdropHex = '#808080',
): DecodedRgbImage {
  const [bgR, bgG, bgB] = parseHexRgb(backdropHex);
  const pixelCount = image.width * image.height;
  const rgb = new Uint8Array(pixelCount * 3);
  for (let i = 0, s = 0, d = 0; i < pixelCount; i += 1, s += 4, d += 3) {
    const a = (image.rgba[s + 3] ?? 255) / 255;
    const invA = 1 - a;
    rgb[d] = Math.round((image.rgba[s] ?? 0) * a + bgR * invA);
    rgb[d + 1] = Math.round((image.rgba[s + 1] ?? 0) * a + bgG * invA);
    rgb[d + 2] = Math.round((image.rgba[s + 2] ?? 0) * a + bgB * invA);
  }
  return { width: image.width, height: image.height, rgb };
}
