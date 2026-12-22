import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeAHashHex64,
  computeDHashHex64,
  computeLuminanceStats,
  computeOkLabDeltaE,
  extractOkLabPalette,
  hammingDistanceHex64,
  hexToOkLab,
  srgbToOkLab,
} from '../../src/harvest/oklab-color.js';
import {
  detectRasterImageMimeType,
  emptySidecarMetadata,
  type HarvestEvalFixtureEntry,
  type HarvestObservation,
  hasValidRasterImageMagicBytes,
  projectExtractionToIdeogramDraft,
  type VisionExtractorAdapter,
} from '../../src/schema/harvest-types.js';
import {
  DEFAULT_ELEMENT_TYPOGRAPHY,
  type IdeogramFormDraft,
} from '../../src/schema/ideogram-types.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { EvalResultsStorage } from '../../src/server/eval-results-storage.js';
import {
  type HarvestFixtureError,
  HarvestFixturesStorage,
} from '../../src/server/harvest-fixtures-storage.js';
import {
  incomingMessageToWebRequest,
  PayloadTooLargeError,
  writeBridgeErrorResponse,
} from '../../src/server/node-bridge.js';
import { LocalVisionExtractor, VisionExtractionError } from '../../src/server/vision-extractor.js';
import {
  getOrCreateProcessVisionQueue,
  resetProcessVisionQueueForTests,
  VisionQueueManager,
} from '../../src/server/vision-queue.js';
import {
  computeTrialCacheKey,
  type EvalRunRecord,
  type EvalTrialRecord,
  summarizeEvalTrials,
} from '../../src/state/eval-metrics.js';
import { runSemanticSidecarPassForTrials } from '../../src/state/harvest-eval-runner.js';
import {
  collectNonExactSidecarPairs,
  computeBBoxIoU,
  computeSemanticSidecarTagF1,
  computeSidecarTagF1,
  levenshteinDistance,
  matchBoundingBoxes,
  scoreBatchCooccurrenceHarvestTrial,
  scoreConfirmationHarvestTrial,
  scoreSingleImageHarvestTrial,
} from '../../src/state/harvest-eval-scoring.js';
import { createFocusedPhotoStudioDraft } from '../../src/state/ideogram-presets.js';

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function makeRgbaGrid(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => [number, number, number, number],
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixelAt(x, y);
      const idx = (y * width + x) * 4;
      out[idx] = r;
      out[idx + 1] = g;
      out[idx + 2] = b;
      out[idx + 3] = a;
    }
  }
  return out;
}

function makeFixture(overrides: Partial<HarvestEvalFixtureEntry> = {}): HarvestEvalFixtureEntry {
  return {
    fixtureId: 'fx-test-01',
    filename: 'fx-test-01.png',
    contentHash: createHash('sha256').update(TINY_PNG).digest('hex'),
    isPlaceholderHash: false,
    normalizedWidth: 1024,
    normalizedHeight: 1024,
    licenseNote: 'Synthetic test fixture',
    groundTruthBoxes: [
      { type: 'obj', bbox: [100, 100, 500, 500], desc: 'Wooden rowboat' },
      { type: 'text', bbox: [600, 200, 700, 800], text: 'HARBOR', desc: 'Painted sign' },
    ],
    expectedPalette: ['#1E3A5F', '#D97706'],
    groundTruthSidecar: {
      characters: ['captain'],
      costumes: ['yellow raincoat'],
      locations: ['harbor dock'],
      timeOfDay: 'dusk',
      season: 'autumn',
      composition: 'wide shot',
    },
    entityClusters: [{ kind: 'character', clusterId: 'captain', label: 'Captain' }],
    ...overrides,
  };
}

function makeObservation(overrides: Partial<HarvestObservation> = {}): HarvestObservation {
  return {
    observationId: 'obs-1',
    contentHash: 'hash-1',
    extractorId: 'ollama-chat:qwen4:latest',
    provider: 'ollama-chat',
    modelId: 'qwen4:latest',
    promptVersion: 'p1-v1',
    createdAt: new Date().toISOString(),
    inputMeta: { mimeType: 'image/png', sentWidth: 1024, sentHeight: 1024, byteLength: 68 },
    inferenceParams: { promptHash: 'ph-1', temperature: 0, think: false, numPredict: 2048 },
    tokenUsage: { promptTokens: 10, evalTokens: 5 },
    loadDurationMs: 100,
    inferenceDurationMs: 50,
    captionPayload: null,
    outputKind: 'unstructured',
    sidecar: emptySidecarMetadata(),
    rawText: '{}',
    validationErrors: [],
    ...overrides,
  };
}

function makeNdjsonStream(lines: readonly unknown[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      }
      controller.close();
    },
  });
}

function makeExtractRequest(
  contentHash: string,
  bytes: Uint8Array = new Uint8Array(10),
  modelId = 'mA',
) {
  return {
    operation: 'extract' as const,
    request: {
      provider: 'ollama-chat' as const,
      modelId,
      imageBytes: bytes,
      mimeType: 'image/png',
      contentHash,
      width: 1,
      height: 1,
      promptVersion: 'p1-v1',
      allowFallback: false as const,
    },
  };
}

function makeFakeExtractor(
  extractSingleImpl?: VisionExtractorAdapter['extractSingle'],
): VisionExtractorAdapter {
  return {
    probeCapabilities: async () => [],
    extractSingle:
      extractSingleImpl ??
      (async (req) =>
        makeObservation({
          provider: req.provider,
          modelId: req.modelId,
          contentHash: req.contentHash,
          outputKind: 't2i-caption',
        })),
    compareBatch: async () => {
      throw new VisionExtractionError('model_unreachable', 'unused', 'ollama-chat', 'mA');
    },
    confirmCandidates: async () => {
      throw new VisionExtractionError(
        'model_unreachable',
        'unused',
        'ollama-systemone',
        'd1-omni:2b',
      );
    },
  };
}

afterEach(() => {
  resetProcessVisionQueueForTests();
  vi.restoreAllMocks();
});

describe('OKLab color & Stage 0 hashing', () => {
  it('computes perceptual ΔE, skips alpha < 96, orders dark anchor first when deepShadowLt40Pct >= 18%', () => {
    const black = srgbToOkLab(0, 0, 0);
    const white = srgbToOkLab(255, 255, 255);
    expect(computeOkLabDeltaE(black, black)).toBe(0);
    expect(computeOkLabDeltaE(black, white)).toBeGreaterThan(0.9);

    const rgba = makeRgbaGrid(4, 4, (_x, y) => {
      if (y === 0) return [0x0d, 0x11, 0x17, 255];
      if (y === 3) return [0x00, 0xff, 0xff, 32];
      return [0xd9, 0x77, 0x06, 255];
    });
    const lum = computeLuminanceStats(rgba, 4, 4);
    expect(lum.deepShadowLt40Pct).toBeGreaterThanOrEqual(18);

    const extracted = extractOkLabPalette(rgba, 4, 4, { maxColors: 6 });
    expect(extracted.palette.length).toBeGreaterThanOrEqual(2);
    const cyanLab = hexToOkLab('#00FFFF');
    expect(cyanLab).not.toBeNull();
    if (cyanLab) {
      for (const hex of extracted.palette) {
        const swatchLab = hexToOkLab(hex);
        expect(swatchLab).not.toBeNull();
        if (swatchLab) {
          expect(computeOkLabDeltaE(swatchLab, cyanLab)).toBeGreaterThan(0.2);
        }
      }
    }
    const firstHex = extracted.palette[0];
    expect(firstHex).toBeDefined();
    if (firstHex) {
      expect(hexToOkLab(firstHex)?.L ?? 1).toBeLessThan(0.35);
    }

    const grad = makeRgbaGrid(16, 16, (x) => {
      const v = Math.round((x / 15) * 255);
      return [v, v, v, 255];
    });
    const dHash = computeDHashHex64(grad, 16, 16);
    const aHash = computeAHashHex64(grad, 16, 16);
    expect(dHash.length).toBe(16);
    expect(aHash.length).toBe(16);
    expect(hammingDistanceHex64(dHash, dHash)).toBe(0);
    expect(hammingDistanceHex64('0000000000000000', 'ffffffffffffffff')).toBe(64);
  });
});

describe('Raster magic bytes & draft projection', () => {
  it('accepts valid raster magic bytes and rejects SVG/XML', () => {
    expect(detectRasterImageMimeType(TINY_PNG)).toBe('image/png');
    expect(
      detectRasterImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])),
    ).toBe('image/jpeg');
    expect(
      detectRasterImageMimeType(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      ),
    ).toBe('image/webp');
    expect(detectRasterImageMimeType(new TextEncoder().encode('GIF89a000000'))).toBe('image/gif');
    expect(
      detectRasterImageMimeType(new Uint8Array([0x42, 0x4d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
    ).toBe('image/bmp');
    expect(
      detectRasterImageMimeType(
        new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]),
      ),
    ).toBe('image/avif');

    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(detectRasterImageMimeType(svgBytes)).toBeNull();
    expect(hasValidRasterImageMagicBytes(svgBytes)).toBe(false);
    expect(hasValidRasterImageMagicBytes(TINY_PNG)).toBe(true);
  });

  it('projects t2i-caption while preserving typography/sourcePaletteItemId and preserves baseDraft for null/instruction', () => {
    const base = createFocusedPhotoStudioDraft();
    const firstEl = base.caption.elements[0];
    expect(firstEl).toBeDefined();
    if (!firstEl) return;

    const draftWithBase: IdeogramFormDraft = {
      ...base,
      caption: {
        ...base.caption,
        elements: [
          {
            ...firstEl,
            type: 'text',
            yMin: '100',
            xMin: '100',
            yMax: '300',
            xMax: '500',
            text: 'OPEN',
            desc: 'Neon window sign',
            typography: {
              ...DEFAULT_ELEMENT_TYPOGRAPHY,
              fontFamily: 'display-condensed',
              bold: true,
            },
            sourcePaletteItemId: 'pal-neon-01',
          },
        ],
      },
    };

    expect(projectExtractionToIdeogramDraft(makeObservation(), draftWithBase)).toEqual(
      draftWithBase,
    );

    const instrObs = makeObservation({
      outputKind: 'instruction-caption',
      captionPayload: {
        instruction_caption: {
          high_level_instruction: 'Make it brighter',
          content_change_instructions: [],
          content_that_stay_the_same: [],
          style_change_instructions: [],
          style_that_stay_the_same: [],
        },
      },
    });
    const instrProjected = projectExtractionToIdeogramDraft(instrObs, draftWithBase);
    expect(instrProjected.operation).toBe('edit');
    expect(instrProjected.generation).toEqual(draftWithBase.generation);
    expect(instrProjected.attachments).toEqual(draftWithBase.attachments);

    const t2iObs = makeObservation({
      outputKind: 't2i-caption',
      sidecar: {
        ...emptySidecarMetadata(),
        characters: ['should-not-leak'],
        locations: ['secret-dock'],
      },
      captionPayload: {
        high_level_description: 'Night window with glowing sign',
        style_description: {
          photo: 'eye-level 35mm photography',
          lighting: 'warm tungsten',
          color_palette: ['#1E3A5F'],
        },
        compositional_deconstruction: {
          background: 'dark glass storefront',
          elements: [
            {
              type: 'text',
              bbox: [100, 100, 300, 500],
              text: 'OPEN',
              desc: 'Updated neon sign',
              color_palette: ['#F59E0B'],
            },
          ],
        },
      },
    });
    const projected = projectExtractionToIdeogramDraft(t2iObs, draftWithBase);
    expect(projected.caption.elements[0]?.typography?.fontFamily).toBe('display-condensed');
    expect(projected.caption.elements[0]?.sourcePaletteItemId).toBe('pal-neon-01');
    expect('characters' in projected.caption).toBe(false);
    expect('locations' in projected.caption).toBe(false);
  });
});

describe('LocalVisionExtractor', () => {
  it('streams Ollama chat timings/tokens and refuses fallback when allowFallback=false', async () => {
    const validCaption = {
      caption: {
        high_level_description: 'Harbor scene',
        style_description: { lighting: 'dusk', color_palette: ['#1E3A5F'] },
        compositional_deconstruction: {
          background: 'calm sea',
          elements: [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'boat' }],
        },
      },
      sidecar: {
        characters: ['captain'],
        costumes: [],
        locations: ['harbor'],
        timeOfDay: 'dusk',
        season: null,
        composition: 'wide',
        elements: [],
      },
    };
    const serialized = JSON.stringify(validCaption);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/chat')) {
        return new Response(
          makeNdjsonStream([
            { message: { content: serialized.slice(0, 60) }, done: false },
            {
              message: { content: serialized.slice(60) },
              done: true,
              load_duration: 1_500_000_000,
              eval_duration: 250_000_000,
              prompt_eval_count: 120,
              eval_count: 42,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const extractor = new LocalVisionExtractor({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      fetchImpl: fetchMock,
    });
    const obs = await extractor.extractSingle({
      provider: 'ollama-chat',
      modelId: 'qwen4:latest',
      imageBytes: TINY_PNG,
      mimeType: 'image/png',
      contentHash: 'hash1',
      width: 1024,
      height: 1024,
      promptVersion: 'p1-v1',
      allowFallback: false,
    });
    expect(obs.outputKind).toBe('t2i-caption');
    expect(obs.loadDurationMs).toBe(1500);
    expect(obs.inferenceDurationMs).toBe(250);
    expect(obs.tokenUsage.promptTokens).toBe(120);
    expect(obs.tokenUsage.evalTokens).toBe(42);
    expect(obs.sidecar.characters).toEqual(['captain']);
  });

  it('reads NDJSON from a non-WebStream async-iterable response body without getReader()', async () => {
    const validCaption = {
      caption: {
        high_level_description: 'Harbor scene',
        style_description: { lighting: 'dusk', color_palette: ['#1E3A5F'] },
        compositional_deconstruction: {
          background: 'calm sea',
          elements: [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'boat' }],
        },
      },
      sidecar: {
        characters: ['captain'],
        costumes: [],
        locations: ['harbor'],
        timeOfDay: 'dusk',
        season: null,
        composition: 'wide',
        elements: [],
      },
    };
    const serialized = JSON.stringify(validCaption);
    const encoder = new TextEncoder();
    const asyncBody: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        yield encoder.encode(
          `${JSON.stringify({ message: { content: serialized.slice(0, 50) }, done: false })}\n`,
        );
        // Intentionally omit trailing newline to verify final buffer flush
        yield encoder.encode(
          JSON.stringify({
            message: { content: serialized.slice(50) },
            done: true,
            load_duration: 200_000_000,
            eval_duration: 100_000_000,
            prompt_eval_count: 55,
            eval_count: 18,
          }),
        );
      },
    };

    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: asyncBody,
    })) as unknown as typeof fetch;

    const extractor = new LocalVisionExtractor({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      fetchImpl: fetchMock,
    });
    const obs = await extractor.extractSingle({
      provider: 'ollama-chat',
      modelId: 'qwen4:latest',
      imageBytes: TINY_PNG,
      mimeType: 'image/png',
      contentHash: 'hash-async',
      width: 1024,
      height: 1024,
      promptVersion: 'p1-v1',
      allowFallback: false,
    });
    expect(obs.outputKind).toBe('t2i-caption');
    expect(obs.loadDurationMs).toBe(200);
    expect(obs.inferenceDurationMs).toBe(100);
    expect(obs.tokenUsage.promptTokens).toBe(55);
    expect(obs.tokenUsage.evalTokens).toBe(18);
  });

  it('bisects malformed compareBatch down to floor N=2 and populates uncomparedPairs without salvage', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          makeNdjsonStream([{ message: { content: '{"entityLinks": [broken' }, done: true }]),
          { status: 200 },
        );
      }
      return new Response(
        makeNdjsonStream([
          {
            message: {
              content: JSON.stringify({
                entityLinks: [
                  { kind: 'character', label: 'Captain', imageLabels: ['[IMG_1]', '[IMG_2]'] },
                ],
              }),
            },
            done: true,
            eval_count: 20,
          },
        ]),
        { status: 200 },
      );
    });

    const extractor = new LocalVisionExtractor({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      fetchImpl: fetchMock,
    });
    const res = await extractor.compareBatch({
      provider: 'ollama-chat',
      modelId: 'qwen4:latest',
      promptVersion: 'p1-v1',
      images: ['a', 'b', 'c', 'd'].map((id, idx) => ({
        imageId: id,
        label: `[IMG_${idx + 1}]`,
        imageBytes: TINY_PNG,
        mimeType: 'image/png',
      })),
      allowFallback: false,
    });
    expect(res.bisectCount).toBe(1);
    expect(res.uncomparedPairs.length).toBeGreaterThan(0);
    expect(res.entityLinks.length).toBeGreaterThanOrEqual(1);
  });

  it('returns partial outcomes from confirmCandidates when one item errors', async () => {
    let idx = 0;
    const fetchMock = vi.fn(async () => {
      idx += 1;
      if (idx === 1) {
        return new Response(
          JSON.stringify({
            model: 'd1-omni:2b',
            answers: { present: { boolean: true, confidence: 0.9 } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('upstream boom', { status: 500 });
    });

    const extractor = new LocalVisionExtractor({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      fetchImpl: fetchMock,
    });
    const out = await extractor.confirmCandidates({
      provider: 'ollama-systemone',
      modelId: 'd1-omni:2b',
      items: [
        {
          pairId: 'p1',
          imageId: 'a',
          imageBytes: TINY_PNG,
          mimeType: 'image/png',
          queryLabel: 'Captain',
          kind: 'character',
        },
        {
          pairId: 'p2',
          imageId: 'b',
          imageBytes: TINY_PNG,
          mimeType: 'image/png',
          queryLabel: 'Captain',
          kind: 'character',
        },
      ],
      allowFallback: false,
    });
    expect(out.outcomes.length).toBe(2);
    expect(out.outcomes.some((o) => o.confirmed === true)).toBe(true);
    expect(out.outcomes.some((o) => o.confirmed === null && Boolean(o.error))).toBe(true);
  });

  it('does not override runMagicPrompt timeoutMs with the 90s Ollama chat timeout', async () => {
    const runMagicPrompt = vi.fn(async (_params: Record<string, unknown>) => ({
      caption: JSON.stringify({
        instruction_caption: {
          high_level_instruction: 'Preserve scene',
          content_change_instructions: [],
          content_that_stay_the_same: [],
          style_change_instructions: [],
          style_that_stay_the_same: [],
        },
      }),
      promptId: 'mp_1',
    }));

    const extractor = new LocalVisionExtractor({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      comfyClient: { runMagicPrompt } as unknown as NonNullable<
        ConstructorParameters<typeof LocalVisionExtractor>[0]
      >['comfyClient'],
    });

    const obs = await extractor.extractSingle({
      provider: 'comfyui-magic-prompt',
      modelId: 'Ideogram46MagicPrompt',
      promptVersion: 'p1-v1',
      contentHash: 'deadbeef12345678',
      imageBytes: TINY_PNG,
      mimeType: 'image/png',
      width: 1024,
      height: 768,
    });

    expect(runMagicPrompt).toHaveBeenCalledTimes(1);
    const firstCallArg = runMagicPrompt.mock.calls[0]?.[0];
    expect(firstCallArg).toBeDefined();
    expect(firstCallArg?.timeoutMs).toBeUndefined();
    expect(obs.outputKind).toBe('instruction-caption');
  });

  it('classifies MagicPrompt node output errors as schema_invalid/malformed_json/timeout instead of model_unreachable', async () => {
    const cases: Array<{ readonly err: Error; readonly expectedCode: string }> = [
      {
        err: new Error(
          "ComfyUI Ideogram46MagicPrompt (#7) failed — KeyError: 'instruction_caption'",
        ),
        expectedCode: 'schema_invalid',
      },
      {
        err: new Error(
          'ComfyUI Ideogram46MagicPrompt (#7) failed — JSONDecodeError: Expecting value',
        ),
        expectedCode: 'malformed_json',
      },
      {
        err: new Error('Timed out waiting for ComfyUI Ideogram46MagicPrompt node.'),
        expectedCode: 'timeout',
      },
    ];

    for (const tc of cases) {
      const extractor = new LocalVisionExtractor({
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        comfyClient: {
          runMagicPrompt: vi.fn(async () => {
            throw tc.err;
          }),
        } as unknown as NonNullable<
          ConstructorParameters<typeof LocalVisionExtractor>[0]
        >['comfyClient'],
      });

      await expect(
        extractor.extractSingle({
          provider: 'comfyui-magic-prompt',
          modelId: 'Ideogram46MagicPrompt',
          promptVersion: 'p1-v1',
          contentHash: 'deadbeef12345678',
          imageBytes: TINY_PNG,
          mimeType: 'image/png',
          width: 1024,
          height: 768,
        }),
      ).rejects.toMatchObject({ code: tc.expectedCode });
    }
  });

  it('compares non-exact sidecar tag pairs via text-only /v1/systemone and computes semantic F1', async () => {
    const gt = {
      characters: ['wyck crawford'],
      costumes: ['dark hooded rain jacket'],
      locations: ['dim concrete room'],
      timeOfDay: null,
      season: null,
      composition: null,
    };
    const pred = {
      characters: ['wyck crawford'],
      costumes: ['dark rain-speckled jacket'],
      locations: ['dim concrete room'],
      timeOfDay: 'night',
      season: null,
      composition: null,
    };

    const pairs = collectNonExactSidecarPairs(pred, gt);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]?.field).toBe('costumes');
    expect(pairs[0]?.predicted).toBe('dark rain-speckled jacket');
    expect(pairs[0]?.groundTruth).toBe('dark hooded rain jacket');

    const capturedBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          model: 'd1-omni:2b',
          answers: { equivalent: { type: 'noul', noul: 0.91 } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const extractor = new LocalVisionExtractor({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      fetchImpl: fetchMock,
    });
    const res = await extractor.compareSidecarTags({ pairs });
    expect(capturedBodies).toHaveLength(1);
    expect(capturedBodies[0]?.images).toBeUndefined();
    expect(capturedBodies[0]?.state).toEqual({
      field: 'costumes',
      predicted_tag: 'dark rain-speckled jacket',
      ground_truth_tag: 'dark hooded rain jacket',
    });
    const sentQuestions = capturedBodies[0]?.questions as
      | { readonly equivalent?: { readonly type?: string } }
      | undefined;
    expect(sentQuestions?.equivalent?.type).toBe('noul');
    expect(res.outcomes).toHaveLength(1);
    expect(res.outcomes[0]?.equivalent).toBe(true);
    expect(res.outcomes[0]?.confidence).toBe(0.91);

    const exactF1 = computeSidecarTagF1(pred, gt);
    expect(exactF1).toBeCloseTo(2 / 3, 4);

    const verdicts = new Map<string, boolean>();
    for (const o of res.outcomes) {
      if (typeof o.equivalent === 'boolean') verdicts.set(o.pairId, o.equivalent);
    }
    const semanticF1 = computeSemanticSidecarTagF1(pred, gt, verdicts);
    expect(semanticF1).toBeCloseTo(1, 4);
  });

  it('updates sidecar-tag-f1 check, compositeScore, and pass/fail status from System 1 verdicts', async () => {
    const gt = {
      characters: ['wyck crawford'],
      costumes: ['dark hooded rain jacket'],
      locations: [],
      timeOfDay: null,
      season: null,
      composition: null,
    };
    const pred = {
      characters: ['wyck crawford'],
      costumes: ['dark rain-speckled jacket'],
      locations: [],
      timeOfDay: null,
      season: null,
      composition: null,
    };
    const trial: EvalTrialRecord = {
      id: 't1',
      runId: 'run1',
      suiteId: 'harvest-single-grounding-v1',
      caseId: 'harvest-single-fx-harbor-01',
      strategyId: 'vlm-qwen4',
      trialIndex: 0,
      seed: 1104,
      stimulus: 'ollama-vision',
      status: 'failed',
      schemaValid: true,
      coherencyConflictCount: 0,
      compactChars: 200,
      estimatedTokens: 60,
      durationMs: 1000,
      cacheHit: false,
      compositeScore: 60,
      scoreBreakdown: [
        { id: 'schema-survival', label: 'Schema', earned: 20, max: 20, passed: true, reason: 'ok' },
        { id: 'bbox-grounding', label: 'BBox', earned: 30, max: 30, passed: true, reason: 'ok' },
        {
          id: 'sidecar-tag-f1',
          label: 'Sidecar world-building tag F1',
          earned: 10,
          max: 20,
          passed: true,
          reason: 'Macro-averaged 6-field sidecar F1=0.50.',
        },
      ],
      compiledPrompt: '{}',
      harvestAudit: {
        fixtureId: 'fx-harbor-01',
        batchSize: 1,
        outputKind: 't2i-caption',
        schemaValid: true,
        bboxPrecision: 1,
        bboxRecall: 1,
        bboxF1: 1,
        meanMatchedIoU: 0.9,
        hallucinatedElementCount: 0,
        spanningSurfaceBoxCount: 0,
        globalPaletteDeltaE: null,
        ocrCharAccuracy: null,
        sidecarTagF1: 0.5,
        cooccurrenceF1: null,
        d1AgreementRate: null,
        stage0Recall: null,
        bisectCount: 0,
        activeWeightSum: 70,
        loadDurationMs: null,
        inferenceDurationMs: 1000,
        predictedBoxes: [],
        groundTruthBoxes: [],
        stage0Palette: [],
        predictedPalette: [],
        groundTruthPalette: [],
        predictedSidecar: pred,
        groundTruthSidecar: gt,
      },
      completedAt: new Date().toISOString(),
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          modelId: 'd1-omni:2b',
          inferenceDurationMs: 50,
          outcomes: [
            {
              pairId: 'costumes::dark rain-speckled jacket::dark hooded rain jacket',
              field: 'costumes',
              predicted: 'dark rain-speckled jacket',
              groundTruth: 'dark hooded rain jacket',
              equivalent: true,
              confidence: 0.93,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const res = await runSemanticSidecarPassForTrials([trial], 'd1-omni:2b', {
        minScore: 70,
        requireSchemaValid: true,
      });
      expect(res.updatedCount).toBe(1);
      const updated = res.trials[0]!;
      expect(updated.status).toBe('passed');
      expect(updated.compositeScore).toBe(100);
      expect(updated.harvestAudit?.sidecarTagF1).toBe(0.5);
      expect(updated.harvestAudit?.semanticSidecarTagF1).toBe(1);
      const sidecarCheck = updated.scoreBreakdown?.find((c) => c.id === 'sidecar-tag-f1');
      expect(sidecarCheck?.earned).toBe(20);
      expect(sidecarCheck?.reason).toContain('System 1 d1-omni:2b');
      expect(sidecarCheck?.reason).toContain('exact=0.50');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('VisionQueueManager', () => {
  it('enforces model-sticky FIFO, pending/byte caps (429/507), cancel, ack pruning, and 501', async () => {
    const order: string[] = [];
    const gate = { resolve: () => {} };
    const firstGate = new Promise<void>((r) => {
      gate.resolve = r;
    });

    const fakeExtractor = makeFakeExtractor(async (req) => {
      order.push(`${req.modelId}:${req.contentHash}`);
      if (req.contentHash === 'h1') await firstGate;
      return makeObservation({
        provider: req.provider,
        modelId: req.modelId,
        contentHash: req.contentHash,
        outputKind: 't2i-caption',
      });
    });

    const disabled = new VisionQueueManager({
      extractor: fakeExtractor,
      enableAsyncVisionQueue: false,
    });
    expect(() => disabled.enqueue(makeExtractRequest('x', TINY_PNG))).toThrow(
      VisionExtractionError,
    );

    const queue = new VisionQueueManager({
      extractor: fakeExtractor,
      maxPendingJobs: 3,
      maxQueuedBytes: 100,
    });
    const j1 = queue.enqueue(makeExtractRequest('h1', new Uint8Array(10), 'mA'));
    const j2 = queue.enqueue(makeExtractRequest('h2', new Uint8Array(10), 'mB'));
    const j3 = queue.enqueue(makeExtractRequest('h3', new Uint8Array(10), 'mA'));

    try {
      queue.enqueue(makeExtractRequest('h4', new Uint8Array(1), 'mA'));
      throw new Error('should have thrown 429');
    } catch (err) {
      expect(err).toBeInstanceOf(VisionExtractionError);
      expect((err as VisionExtractionError).statusCode).toBe(429);
    }

    expect(queue.cancelJob(j2.jobId)?.phase).toBe('cancelled');

    try {
      queue.enqueue(makeExtractRequest('big', new Uint8Array(200), 'mA'));
      throw new Error('should have thrown 507');
    } catch (err) {
      expect(err).toBeInstanceOf(VisionExtractionError);
      expect((err as VisionExtractionError).statusCode).toBe(507);
    }

    gate.resolve();
    await queue.waitForJob(j1.jobId);
    await queue.waitForJob(j3.jobId);
    expect(order).toEqual(['mA:h1', 'mA:h3']);
    expect(queue.acknowledgeJobs([j1.jobId, j3.jobId])).toBe(2);
    expect(queue.getJob(j1.jobId)).toBeNull();

    const qA = getOrCreateProcessVisionQueue({ extractor: fakeExtractor });
    const qB = getOrCreateProcessVisionQueue({ extractor: fakeExtractor });
    expect(qA).toBe(qB);
  });
});

describe('node-bridge payload cap & api-handler routes', () => {
  it('throws PayloadTooLargeError on oversized Content-Length and streams, and respects headersSent', async () => {
    const reqHeader = Readable.from([Buffer.from('abc')]) as unknown as IncomingMessage;
    reqHeader.method = 'POST';
    reqHeader.url = '/api/vision/jobs';
    reqHeader.headers = { host: 'localhost', 'content-length': '99999' };
    await expect(
      incomingMessageToWebRequest(reqHeader, 'http://localhost', { maxBodyBytes: 64 }),
    ).rejects.toBeInstanceOf(PayloadTooLargeError);

    const reqChunk = Readable.from([
      Buffer.alloc(40),
      Buffer.alloc(40),
    ]) as unknown as IncomingMessage;
    reqChunk.method = 'POST';
    reqChunk.url = '/api/vision/jobs';
    reqChunk.headers = { host: 'localhost' };
    await expect(
      incomingMessageToWebRequest(reqChunk, 'http://localhost', { maxBodyBytes: 64 }),
    ).rejects.toBeInstanceOf(PayloadTooLargeError);

    const writeHead = vi.fn();
    const end = vi.fn();
    const res = {
      headersSent: true,
      writableEnded: false,
      writeHead,
      end,
    } as unknown as ServerResponse;
    writeBridgeErrorResponse(new PayloadTooLargeError(64), res);
    expect(writeHead).not.toHaveBeenCalled();
  });

  it('enforces CSRF 403, /ack before :jobId, 404 unknown job, and 501 when async queue disabled', async () => {
    const disabledQueue = new VisionQueueManager({
      extractor: makeFakeExtractor(),
      enableAsyncVisionQueue: false,
    });
    const handler = createIdeogramRequestHandler({
      enableAsyncVisionQueue: false,
      visionQueue: disabledQueue,
    });

    const csrfRes = await handler(
      new Request('http://127.0.0.1:4173/api/vision/jobs/ack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ jobIds: ['x'] }),
      }),
    );
    expect(csrfRes?.status).toBe(403);

    const ackRes = await handler(
      new Request('http://127.0.0.1:4173/api/vision/jobs/ack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobIds: ['nonexistent'] }),
      }),
    );
    expect(ackRes?.status).toBe(200);
    expect(((await ackRes?.json()) as { removedCount: number } | undefined)?.removedCount).toBe(0);

    const missingJob = await handler(
      new Request('http://127.0.0.1:4173/api/vision/jobs/does-not-exist'),
    );
    expect(missingJob?.status).toBe(404);

    const fd = new FormData();
    fd.set(
      'config',
      JSON.stringify({
        operation: 'extract',
        provider: 'ollama-chat',
        modelId: 'qwen4:latest',
        runId: 'r1',
        contentHash: 'h1',
        width: 1,
        height: 1,
        allowFallback: false,
      }),
    );
    fd.set('image', new File([TINY_PNG], 'sample.png', { type: 'image/png' }));
    const disabledRes = await handler(
      new Request('http://127.0.0.1:4173/api/vision/jobs', { method: 'POST', body: fd }),
    );
    expect(disabledRes?.status).toBe(501);
  });
});

describe('harvest-eval-scoring & summarizeEvalTrials', () => {
  it('scores IoU, OCR, sidecar F1, instruction-caption 10-pt rule, batch F1, and confirmation F1', () => {
    expect(computeBBoxIoU([0, 0, 100, 100], [0, 0, 100, 100])).toBe(1);
    expect(levenshteinDistance('HARBOR', 'HARBER')).toBe(1);

    const match = matchBoundingBoxes(
      [
        { type: 'obj', bbox: [100, 100, 500, 500], desc: 'boat' },
        { type: 'obj', bbox: [0, 0, 900, 900], desc: 'wide sky backdrop wall' },
        { type: 'obj', bbox: [800, 800, 900, 900], desc: 'stray box' },
      ],
      [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'rowboat' }],
    );
    expect(match.matched.length).toBe(1);
    expect(match.spanningSurfaceCount).toBe(1);
    expect(match.hallucinatedCount).toBe(1);

    const f1 = computeSidecarTagF1(
      {
        characters: ['captain'],
        costumes: ['yellow raincoat'],
        locations: ['harbor dock'],
        timeOfDay: 'dusk',
        season: 'autumn',
        composition: 'wide shot',
      },
      makeFixture().groundTruthSidecar,
    );
    expect(f1).toBe(1);

    const fx = makeFixture();
    const instrScore = scoreSingleImageHarvestTrial(
      makeObservation({
        outputKind: 'instruction-caption',
        captionPayload: {
          instruction_caption: {
            high_level_instruction: 'edit',
            content_change_instructions: [],
            content_that_stay_the_same: [],
            style_change_instructions: [],
            style_that_stay_the_same: [],
          },
        },
      }),
      fx,
    );
    expect(instrScore.compositeScore).toBeLessThanOrEqual(10);

    const batchScore = scoreBatchCooccurrenceHarvestTrial(
      {
        modelId: 'qwen4:latest',
        entityLinks: [{ kind: 'character', label: 'Captain', imageIds: ['fx1', 'fx2'] }],
        uncomparedPairs: [],
        bisectCount: 0,
        loadDurationMs: 0,
        inferenceDurationMs: 10,
        rawText: '{}',
      },
      [makeFixture({ fixtureId: 'fx1' }), makeFixture({ fixtureId: 'fx2' })],
    );
    expect(batchScore.cooccurrenceF1).toBe(1);

    const confirmScore = scoreConfirmationHarvestTrial(
      {
        modelId: 'd1-omni:2b',
        outcomes: [
          {
            pairId: 'p1',
            imageId: 'fx1',
            queryLabel: 'Captain',
            kind: 'character',
            confirmed: true,
            confidence: 0.9,
          },
          {
            pairId: 'p2',
            imageId: 'fx2',
            queryLabel: 'Captain',
            kind: 'character',
            confirmed: false,
            confidence: 0.8,
          },
        ],
        loadDurationMs: 0,
        inferenceDurationMs: 20,
      },
      { p1: true, p2: false },
    );
    expect(confirmScore.f1).toBe(1);
    expect(confirmScore.agreementRate).toBe(1);
  });

  it('includes modelId in cache keys and groups summaries by modelId', () => {
    const kA = computeTrialCacheKey({
      model: 'ideogram',
      modelId: 'qwen4:latest',
      prompt: '{}',
      width: 1024,
      height: 1024,
      steps: 1,
      seed: 1,
      strategyId: 's1',
    });
    const kB = computeTrialCacheKey({
      model: 'ideogram',
      modelId: 'qwen3.8',
      prompt: '{}',
      width: 1024,
      height: 1024,
      steps: 1,
      seed: 1,
      strategyId: 's1',
    });
    expect(kA).not.toBe(kB);

    const summaries = summarizeEvalTrials(
      [
        {
          id: 't1',
          runId: 'r1',
          suiteId: 'harvest-single-grounding-v1',
          caseId: 'c1',
          strategyId: 's1',
          modelId: 'qwen4:latest',
          trialIndex: 0,
          seed: 1,
          stimulus: 'ollama-vision',
          status: 'passed',
          schemaValid: true,
          coherencyConflictCount: 0,
          compactChars: 10,
          estimatedTokens: 3,
          durationMs: 10,
          cacheHit: false,
          compositeScore: 90,
          compiledPrompt: '{}',
          completedAt: new Date().toISOString(),
        },
        {
          id: 't2',
          runId: 'r1',
          suiteId: 'harvest-single-grounding-v1',
          caseId: 'c1',
          strategyId: 's1',
          modelId: 'qwen3.8',
          trialIndex: 0,
          seed: 1,
          stimulus: 'ollama-vision',
          status: 'skipped',
          schemaValid: false,
          coherencyConflictCount: 0,
          compactChars: 0,
          estimatedTokens: 0,
          durationMs: 0,
          cacheHit: false,
          compositeScore: 0,
          compiledPrompt: '',
          completedAt: new Date().toISOString(),
        },
      ],
      1,
      [],
      {},
    );
    expect(summaries.length).toBe(2);
    expect(summaries.find((s) => s.modelId === 'qwen4:latest')?.passedC).toBe(1);
    expect(summaries.find((s) => s.modelId === 'qwen3.8')?.passedC).toBe(0);
  });
});

describe('HarvestFixturesStorage & EvalResultsStorage', () => {
  it('verifies realpath traversal (400), missing (404), hash mismatch (422), and reads valid fixture', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ideogram-fx-'));
    try {
      await mkdir(join(root, 'manifests'), { recursive: true });
      await mkdir(join(root, 'images'), { recursive: true });
      const outsideFile = join(root, 'outside.png');
      await writeFile(outsideFile, TINY_PNG);
      await writeFile(join(root, 'images', 'fx-ok.png'), TINY_PNG);
      await symlink(outsideFile, join(root, 'images', 'fx-escape.png'));
      await writeFile(join(root, 'images', 'fx-badhash.png'), TINY_PNG);

      const goodHash = createHash('sha256').update(TINY_PNG).digest('hex');
      await writeFile(
        join(root, 'manifests', 'harvest-phase1-manifest.json'),
        JSON.stringify({
          manifestVersion: 1,
          fixtures: [
            makeFixture({ fixtureId: 'fx-ok', filename: 'fx-ok.png', contentHash: goodHash }),
            makeFixture({
              fixtureId: 'fx-escape',
              filename: 'fx-escape.png',
              contentHash: goodHash,
            }),
            makeFixture({
              fixtureId: 'fx-missing',
              filename: 'fx-missing.png',
              contentHash: goodHash,
            }),
            makeFixture({
              fixtureId: 'fx-badhash',
              filename: 'fx-badhash.png',
              contentHash: 'f'.repeat(64),
            }),
          ],
        }),
      );

      const storage = new HarvestFixturesStorage(root);
      const ok = await storage.readFixtureFile('fx-ok');
      expect(ok.mimeType).toBe('image/png');
      expect(ok.bytes.byteLength).toBe(TINY_PNG.byteLength);

      await expect(storage.readFixtureFile('fx-escape')).rejects.toMatchObject({
        statusCode: 400,
      } satisfies Partial<HarvestFixtureError>);
      await expect(storage.readFixtureFile('fx-missing')).rejects.toMatchObject({
        statusCode: 404,
      } satisfies Partial<HarvestFixtureError>);
      await expect(storage.readFixtureFile('fx-badhash')).rejects.toMatchObject({
        statusCode: 422,
      } satisfies Partial<HarvestFixtureError>);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('persists modelId-scoped trial stems and uses basename(rootDir) in diskPath', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ideogram-evals-out-'));
    try {
      const storage = new EvalResultsStorage(root);
      const longModel = `qwen4-experimental-${'v'.repeat(90)}:latest`;
      const run: EvalRunRecord = {
        runId: 'run_harvest_01',
        trackKind: 'harvest-extraction',
        startedAt: new Date().toISOString(),
        status: 'completed',
        suiteIds: ['harvest-single-grounding-v1'],
        config: {
          presetId: 'smoke',
          trialsN: 1,
          targetK: 1,
          seedPolicy: 'canonical-bank',
          batchMode: 'vram-two-phase',
          megapixelTier: '1mp',
        },
        modelLabel: 'multi-model-vision',
        trials: [
          {
            id: 't1',
            runId: 'run_harvest_01',
            suiteId: 'harvest-single-grounding-v1',
            caseId: 'c1',
            strategyId: 's1',
            modelId: longModel,
            trialIndex: 0,
            seed: 1,
            stimulus: 'ollama-vision',
            status: 'passed',
            schemaValid: true,
            coherencyConflictCount: 0,
            compactChars: 2,
            estimatedTokens: 1,
            durationMs: 10,
            cacheHit: false,
            compositeScore: 95,
            compiledPrompt: '{}',
            completedAt: new Date().toISOString(),
          },
        ],
        summaries: [],
      };
      const saved = await storage.saveRun(run);
      expect(saved.diskPath?.includes('ideogram-evals-out-')).toBe(true);
      const listed = await storage.listRuns();
      expect(listed.runs.length).toBe(1);
      expect(listed.runs[0]?.runId).toBe('run_harvest_01');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
