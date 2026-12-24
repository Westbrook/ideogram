import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseIdeogramFormData } from '../../src/form/ideogram-form-codec.js';
import { resolveImageUrlToValidatedBlob } from '../../src/harvest/harvest-board-ingest.js';
import {
  buildSearchTextFromGeneration,
  enqueueGenerationSnapshot,
  flushGenerationSnapshotQueueForTests,
  setGenerationSnapshotHookEnabledForTests,
} from '../../src/harvest/harvest-generation-sync.js';
import {
  promoteDrawerElementToLibrary,
  promoteDrawerPaletteToLibrary,
} from '../../src/harvest/harvest-promotion.js';
import {
  probeDrawerVisionStatus,
  runDrawerVisionExtract,
} from '../../src/harvest/harvest-vision-extract.js';
import {
  disposeIdleSharedStage0Worker,
  getSharedStage0WorkerClient,
} from '../../src/harvest/stage0-worker-client.js';
import {
  emptySidecarMetadata,
  type HarvestObservationRecord,
  MAX_EVICTED_GENERATION_SNAPSHOTS,
} from '../../src/schema/harvest-types.js';
import { HARVEST_DB_VERSION, HARVEST_STORES } from '../../src/state/harvest-storage.js';
import type { StoredGenerationRecord } from '../../src/state/workspace-storage.js';

const MIN_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function makeDraft() {
  const { draft } = parseIdeogramFormData(new FormData());
  return {
    ...draft,
    caption: {
      ...draft.caption,
      highLevelDescription: 'A weathered harbor courier standing on a foggy wooden pier at dawn.',
      background: 'Wooden pier planks receding into misty harbor water.',
      colorPalette: ['#1E3A5F', '#D9A066'],
    },
  };
}

function makeStoredGeneration(): StoredGenerationRecord {
  const draft = makeDraft();
  return {
    id: 'gen-harbor-001',
    sourceSurface: 'boards',
    introspection: {
      imageId: 'gen-harbor-001',
      imageUrl: '/api/images/gen-harbor-001.png',
      width: 1024,
      height: 768,
      completedAt: '2026-12-24T00:00:00.000Z',
    } as StoredGenerationRecord['introspection'],
    draftAtSubmission: draft,
    imageDataUrl: null,
    createdAt: '2026-12-24T00:00:00.000Z',
    provenance: {
      surface: 'boards',
      canvasName: 'Harbor Board',
      artboardTitle: 'Pier Arrival',
      paletteItemsUsed: [],
      colorsUsed: ['#1E3A5F', '#D9A066'],
      paletteColorsUsed: [],
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setGenerationSnapshotHookEnabledForTests(true);
  disposeIdleSharedStage0Worker(0);
});

describe('Harvest Phase 2E Batch 1 contracts', () => {
  it('bumps ideogram-harvest-v1 schema constants to v2 with generation_snapshots', () => {
    expect(HARVEST_DB_VERSION).toBe(2);
    expect(HARVEST_STORES.generationSnapshots).toBe('generation_snapshots');
    expect(MAX_EVICTED_GENERATION_SNAPSHOTS).toBe(192);
  });

  it('builds normalized search text from stored generation draft and provenance', () => {
    const text = buildSearchTextFromGeneration(makeStoredGeneration());
    expect(text).toContain('weathered harbor courier');
    expect(text).toContain('wooden pier planks');
    expect(text).toContain('harbor board');
    expect(text).toContain('pier arrival');
    expect(text).toContain('boards');
  });

  it('rejects cross-origin image URLs and raw SVG payloads in resolveImageUrlToValidatedBlob', async () => {
    await expect(resolveImageUrlToValidatedBlob('https://evil.example.com/a.png')).rejects.toThrow(
      /only data:, blob:, or same-origin/,
    );

    const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`;
    await expect(resolveImageUrlToValidatedBlob(svgDataUrl)).rejects.toThrow(/only data:/);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }),
      ),
    );
    await expect(resolveImageUrlToValidatedBlob('/api/images/fake.png')).rejects.toThrow(/SVG/);
  });

  it('fetches same-origin raster images with redirect:error and validates PNG magic bytes', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(MIN_PNG_BYTES, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const blob = await resolveImageUrlToValidatedBlob('/api/images/valid.png');
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(MIN_PNG_BYTES.byteLength);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/images/valid.png',
      expect.objectContaining({
        redirect: 'error',
        credentials: 'same-origin',
      }),
    );
  });

  it('gates probeDrawerVisionStatus on asyncQueueSupported and installed vision models', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ asyncQueueSupported: false, capabilities: [] }), {
          status: 200,
        }),
      ),
    );
    const disabled = await probeDrawerVisionStatus();
    expect(disabled.available).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            asyncQueueSupported: true,
            capabilities: [{ modelId: 'text-only:7b', supportsVision: false }],
          }),
          { status: 200 },
        ),
      ),
    );
    const noVision = await probeDrawerVisionStatus();
    expect(noVision.available).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            asyncQueueSupported: true,
            capabilities: [{ modelId: 'qwen4:latest', supportsVision: true }],
          }),
          { status: 200 },
        ),
      ),
    );
    const ok = await probeDrawerVisionStatus();
    expect(ok).toEqual({ available: true, modelId: 'qwen4:latest' });
  });

  it('submits singular image field with drawer runId and sends DELETE on abort', async () => {
    let submittedConfig: Record<string, unknown> | null = null;
    let submittedImageFieldPresent = false;
    let deleteCalled = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url === '/api/vision/jobs' && method === 'POST') {
          const form = init?.body as FormData;
          submittedConfig = JSON.parse(String(form.get('config'))) as Record<string, unknown>;
          submittedImageFieldPresent = form.get('image') instanceof Blob;
          return new Response(
            JSON.stringify({ jobId: 'job-drawer-1', summary: { phase: 'queued' } }),
            {
              status: 202,
            },
          );
        }
        if (url === '/api/vision/jobs/job-drawer-1' && method === 'DELETE') {
          deleteCalled = true;
          return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify({ code: 'queue_full', message: 'busy' }), {
          status: 429,
        });
      }),
    );

    const controller = new AbortController();
    const runPromise = runDrawerVisionExtract({
      sessionId: 'sess-abc',
      mid1024Blob: new Blob([MIN_PNG_BYTES], { type: 'image/png' }),
      contentHash: 'a'.repeat(64),
      width: 1024,
      height: 768,
      laplacianSharpness: 120,
      measuredPalette: ['#1E3A5F'],
      modelId: 'qwen4:latest',
      signal: controller.signal,
      onJobId: () => {
        controller.abort();
      },
    });

    await expect(runPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(submittedImageFieldPresent).toBe(true);
    expect(submittedConfig).toMatchObject({
      operation: 'extract',
      runId: 'drawer:sess-abc',
      allowFallback: false,
      modelId: 'qwen4:latest',
    });
    expect(deleteCalled).toBe(true);
  });

  it('keeps shared Stage 0 worker handle dispose() non-destructive and honors snapshot test toggle', async () => {
    const handle = getSharedStage0WorkerClient();
    expect(() => handle.dispose()).not.toThrow();

    setGenerationSnapshotHookEnabledForTests(false);
    enqueueGenerationSnapshot(makeStoredGeneration());
    await flushGenerationSnapshotQueueForTests();
  });

  it('promotes drawer palette and pre-board element metadata-only without cropRecipe', async () => {
    const paletteItem = await promoteDrawerPaletteToLibrary({
      title: 'Pier Arrival',
      provenance: { surface: 'boards', artboardTitle: 'Pier Arrival' },
      draft: makeDraft(),
    });
    expect(paletteItem.kind).toBe('color-palette');
    expect(paletteItem.origin.surface).toBe('boards');
    expect(paletteItem.promotedFrom).toBeUndefined();
    expect(paletteItem.colors).toEqual(['#1E3A5F', '#D9A066']);

    const obs: HarvestObservationRecord = {
      observationId: 'obs-1',
      contentHash: 'b'.repeat(64),
      jobId: 'job-1',
      promptHash: 'ph-1',
      observation: {
        observationId: 'obs-1',
        contentHash: 'b'.repeat(64),
        extractorId: 'ollama-chat:qwen4:latest',
        provider: 'ollama-chat',
        modelId: 'qwen4:latest',
        promptVersion: 'p2-v2',
        createdAt: '2026-12-24T00:00:00.000Z',
        inputMeta: {
          mimeType: 'image/webp',
          sentWidth: 1024,
          sentHeight: 768,
          byteLength: 12345,
        },
        inferenceParams: {
          promptHash: 'ph-1',
          temperature: 0,
          think: false,
          numPredict: 2048,
        },
        outputKind: 't2i-caption',
        captionPayload: {
          high_level_description: 'Harbor courier at dawn.',
          style_description: { photo: '35mm documentary photograph' },
          compositional_deconstruction: {
            background: 'Wet pier planks and fog.',
            elements: [
              {
                type: 'obj',
                bbox: [100, 120, 900, 620],
                desc: 'Weathered courier in a slate coat.',
              },
            ],
          },
        },
        sidecar: emptySidecarMetadata(),
        tokenUsage: { promptTokens: 100, evalTokens: 50 },
        loadDurationMs: 10,
        inferenceDurationMs: 250,
        rawText: '{}',
        validationErrors: [],
      },
      measuredElementPalettes: [['#334455']],
      cropQualityByIndex: {},
      createdAt: '2026-12-24T00:00:00.000Z',
    };

    const elItem = await promoteDrawerElementToLibrary({
      title: 'Courier',
      provenance: { surface: 'canvas', generationId: 'gen-harbor-001' },
      observation: obs,
      elementIndex: 0,
    });
    expect(elItem).not.toBeNull();
    expect(elItem?.origin.surface).toBe('canvas');
    expect(elItem?.promotedFrom).toBeUndefined();
    expect(elItem?.cropRecipe).toBeUndefined();
  });
});
