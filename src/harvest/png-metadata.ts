/**
 * Pure SSR-safe binary PNG chunk reader for uncompressed `tEXt` and `iTXt` metadata.
 *
 * Recovers embedded Ideogram JSON prompts, seeds, model names, or ComfyUI workflow notes
 * from studio-generated PNGs without pixel decoding or dual-runtime zlib plumbing.
 * Compressed `iTXt` chunks are skipped safely.
 */
import type { HarvestEmbeddedMeta } from '../schema/harvest-types.js';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  return readAscii(bytes, 0, bytes.length);
}

function parseTextChunk(data: Uint8Array): { key: string; value: string } | null {
  const nul = data.indexOf(0);
  if (nul <= 0) return null;
  const key = readAscii(data, 0, nul).trim();
  if (!key) return null;
  const value = readAscii(data, nul + 1, data.length);
  return { key, value };
}

function parseUncompressedItxtChunk(data: Uint8Array): { key: string; value: string } | null {
  const keyEnd = data.indexOf(0);
  if (keyEnd <= 0 || keyEnd + 2 >= data.length) return null;
  const key = readAscii(data, 0, keyEnd).trim();
  if (!key) return null;

  const compressionFlag = data[keyEnd + 1] ?? 0;
  if (compressionFlag !== 0) {
    // Skip compressed iTXt chunks to keep reader zero-dependency and SSR-safe.
    return null;
  }

  // Skip compression method byte (keyEnd + 2), language tag (nul-terminated), translated keyword (nul-terminated)
  let cursor = keyEnd + 3;
  const langEnd = data.indexOf(0, cursor);
  if (langEnd < 0) return null;
  cursor = langEnd + 1;
  const translatedEnd = data.indexOf(0, cursor);
  if (translatedEnd < 0) return null;
  cursor = translatedEnd + 1;

  return {
    key,
    value: decodeUtf8(data.subarray(cursor)),
  };
}

function tryExtractSeed(rawKeywords: Readonly<Record<string, string>>): number | undefined {
  const direct = rawKeywords.seed ?? rawKeywords.Seed;
  if (direct) {
    const parsed = Number.parseInt(direct.trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 0) return parsed;
  }
  for (const val of Object.values(rawKeywords)) {
    if (!val.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(val) as Record<string, unknown>;
      if (typeof parsed.seed === 'number' && Number.isInteger(parsed.seed) && parsed.seed >= 0) {
        return parsed.seed;
      }
    } catch {
      // Ignore non-JSON chunk values
    }
  }
  return undefined;
}

function tryExtractPromptJson(rawKeywords: Readonly<Record<string, string>>): string | undefined {
  for (const candidateKey of ['ideogram_prompt', 'prompt_json', 'caption', 'Description']) {
    const val = rawKeywords[candidateKey];
    if (!val) continue;
    const trimmed = val.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (
        'high_level_description' in parsed ||
        'compositional_deconstruction' in parsed ||
        'style_description' in parsed
      ) {
        return trimmed;
      }
    } catch {
      // Continue checking remaining chunks
    }
  }
  return undefined;
}

/**
 * Scans PNG `tEXt` and uncompressed `iTXt` chunks and returns normalized metadata,
 * or `null` when the payload is not a PNG or carries no readable text chunks.
 */
export function extractPngEmbeddedMeta(bytes: Uint8Array): HarvestEmbeddedMeta | null {
  if (bytes.byteLength < 8) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }

  const rawKeywords: Record<string, string> = {};
  let offset = 8;

  while (offset + 8 <= bytes.byteLength) {
    const length = readUint32BE(bytes, offset);
    const chunkType = readAscii(bytes, offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > bytes.byteLength) break;

    if (chunkType === 'tEXt') {
      const parsed = parseTextChunk(bytes.subarray(dataStart, dataEnd));
      if (parsed) rawKeywords[parsed.key] = parsed.value;
    } else if (chunkType === 'iTXt') {
      const parsed = parseUncompressedItxtChunk(bytes.subarray(dataStart, dataEnd));
      if (parsed) rawKeywords[parsed.key] = parsed.value;
    } else if (chunkType === 'IEND') {
      break;
    }

    // Advance past data + 4-byte CRC
    offset = dataEnd + 4;
  }

  const keys = Object.keys(rawKeywords);
  if (keys.length === 0) return null;

  const promptJson = tryExtractPromptJson(rawKeywords);
  const seed = tryExtractSeed(rawKeywords);
  const model = rawKeywords.model ?? rawKeywords.Model;
  const hasComfy = 'workflow' in rawKeywords || 'prompt' in rawKeywords;
  const source: HarvestEmbeddedMeta['source'] = promptJson
    ? 'ideogram-json'
    : hasComfy
      ? 'comfyui-workflow'
      : 'png-text';

  return {
    source,
    ...(promptJson ? { promptJson } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(model ? { model } : {}),
    rawKeywords,
  };
}
