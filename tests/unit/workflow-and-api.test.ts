import { describe, expect, it } from 'vitest';
import {
  STRIP_MAX_HEIGHT_PX,
  STRIP_MIN_HEIGHT_PX,
  splitterPctToStripHeight,
  stripHeightToSplitterPct,
} from '../../src/components/ideogram-canvas-app.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { IdeogramApiClient } from '../../src/server/ideogram-api-client.js';
import { IdeogramCanvasStore } from '../../src/state/ideogram-canvas-store.js';
import { IDEOGRAM_STARTER_PRESETS } from '../../src/state/ideogram-presets.js';
import { hydrateFormDataAttachments } from '../../src/state/reference-hydration.js';
import { buildTypographyPreviewCss } from '../../src/state/typography-helpers.js';
import type { StoredGenerationRecord } from '../../src/state/workspace-storage.js';

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x38, 0x53, 0x66, 0xf7,
  0x1f, 0x00, 0x06, 0x12, 0x02, 0x80, 0x92, 0x82, 0xb5, 0x8d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

describe('IdeogramApiClient & extended server execution', () => {
  it('executes edit end-to-end when IDEOGRAM_API_KEY is configured and proxies cached PNG bytes', async () => {
    const seenUrls: string[] = [];
    let seenApiKey = '';
    let seenImageSize = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seenUrls.push(url);

      if (url.endsWith('/v1/ideogram-v3/edit')) {
        const headers = new Headers(init?.headers);
        seenApiKey = headers.get('Api-Key') ?? '';
        const body = init?.body as FormData;
        const img = body.get('image');
        if (img instanceof File) {
          seenImageSize = img.size;
        }
        return new Response(
          JSON.stringify({
            data: [{ url: 'https://cdn.ideogram.mock/edited-result.png', seed: 987654 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === 'https://cdn.ideogram.mock/edited-result.png') {
        return new Response(TINY_PNG, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }

      return new Response('Not found', { status: 404 });
    };

    const handler = createIdeogramRequestHandler({
      diffusionBear: {
        baseUrl: 'http://127.0.0.1:59999',
        fetchImpl: async () => new Response('[]', { status: 200 }),
      },
      ideogramApi: {
        apiKey: 'test-ideogram-key-123',
        baseUrl: 'https://api.ideogram.mock',
        fetchImpl: mockFetch,
      },
    });

    // GET /api/models reports ideogramApiConfigured: true
    const modelsRes = await handler(new Request('http://localhost/api/models'));
    expect(modelsRes.status).toBe(200);
    const modelsJson = (await modelsRes.json()) as { ideogramApiConfigured?: boolean };
    expect(modelsJson.ideogramApiConfigured).toBe(true);

    // POST /api/generate with operation=edit and real PNG bytes executes live
    const formData = new FormData();
    formData.set('operation', 'edit');
    formData.set('model', 'ideogram-4.6-dev-fp8');
    formData.set('width', '1024');
    formData.set('height', '1024');
    formData.set('steps', '12');
    formData.set('high_level_instruction', 'Change the sign to glowing emerald green.');
    formData.set('content_changes[0].type', 'object_replace');
    formData.set('content_changes[0].desc', 'Replace neon sign with emerald green glass tubing.');
    formData.append(
      'reference_images',
      new File([TINY_PNG], 'source-bar.png', { type: 'image/png' }),
      'source-bar.png',
    );

    const genRes = await handler(
      new Request('http://localhost/api/generate', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: formData,
      }),
    );
    expect(genRes.status).toBe(200);
    const genJson = (await genRes.json()) as {
      status: string;
      result: { imageId: string; imageUrl: string; seed: number; sourceProvider: string };
    };
    expect(genJson.status).toBe('done');
    expect(genJson.result.seed).toBe(987654);
    expect(genJson.result.sourceProvider).toBe('ideogram-api');
    expect(seenApiKey).toBe('test-ideogram-key-123');
    expect(seenImageSize).toBe(TINY_PNG.byteLength);
    expect(seenUrls).toContain('https://api.ideogram.mock/v1/ideogram-v3/edit');

    // Same-origin image proxy serves the cached PNG bytes cleanly
    const imgRes = await handler(new Request(`http://localhost${genJson.result.imageUrl}`));
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    const fetchedBytes = new Uint8Array(await imgRes.arrayBuffer());
    expect(fetchedBytes.byteLength).toBe(TINY_PNG.byteLength);
  });

  it('executes describe and returns structured descriptions', async () => {
    const client = new IdeogramApiClient({
      apiKey: 'desc-key',
      baseUrl: 'https://api.ideogram.mock',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            descriptions: [{ text: 'A sunlit ceramics workbench with a stoneware carafe.' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    const out = await client.executeOperation({
      operation: 'describe',
      generation: {
        model: 'ideogram-4.6-dev-fp8',
        width: 1024,
        height: 1024,
        steps: 12,
        magicPrompt: false,
        extendedApi: {
          aspectPreset: '1:1',
          renderingSpeed: 'DEFAULT',
          numImages: 1,
          apiStyleType: 'AUTO',
        },
      },
      caption: {
        high_level_description: 'test',
        compositional_deconstruction: { background: 'bg', elements: [] },
      },
      prettyPrompt: '{}',
      compactPrompt: '{}',
      stats: {
        elements: 0,
        compactChars: 2,
        estimatedTokens: 1,
        safeCharLimit: 6200,
        hardCharLimit: 10000,
        tokenLimit: 2048,
      },
      warnings: [],
      files: {
        referenceImages: [new File([TINY_PNG], 'plate.png', { type: 'image/png' })],
        maskImage: null,
        styleReferenceImages: [],
        characterReferenceImages: [],
      },
    });

    expect(out.kind).toBe('describe');
    if (out.kind === 'describe') {
      expect(out.describe.descriptions).toEqual([
        'A sunlit ceramics workbench with a stoneware carafe.',
      ]);
    }
  });
});

describe('hydrateFormDataAttachments', () => {
  it('hydrates real PNG bytes from asset URLs instead of synthesizing 64-byte placeholders', async () => {
    const preset = IDEOGRAM_STARTER_PRESETS[0]!.createDraft();
    const draft = {
      ...preset,
      operation: 'edit' as const,
      attachments: {
        ...preset.attachments,
        referenceImages: [
          { name: 'frame-1.png', mimeType: 'image/png', sizeBytes: TINY_PNG.byteLength },
        ],
      },
    };
    const formData = new FormData();
    const cache = new Map<string, File>();

    const res = await hydrateFormDataAttachments({
      formData,
      draft,
      retainedFilesByName: cache,
      assetSources: [
        { fileName: 'frame-1.png', imageUrl: '/api/images/frame-1/file', mimeType: 'image/png' },
      ],
      fetchImpl: async () =>
        new Response(TINY_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } }),
    });

    expect(res.usedSyntheticPlaceholder).toBe(false);
    expect(res.hydratedFromUrls).toBe(1);
    const attached = formData.get('reference_images');
    expect(attached).toBeInstanceOf(File);
    expect((attached as File).size).toBe(TINY_PNG.byteLength);
    expect(cache.get('frame-1.png')?.size).toBe(TINY_PNG.byteLength);
  });
});

describe('Typography preview sizing & strip splitter percentage math', () => {
  it('scales preview text generously to fill larger bounding boxes without overflowing height', () => {
    const smallCss = buildTypographyPreviewCss(
      {
        id: 't1',
        type: 'text',
        bboxEnabled: true,
        yMin: '100',
        xMin: '100',
        yMax: '200',
        xMax: '450',
        text: 'OPEN LATE',
        desc: 'Bold sans headline',
        colorPalette: ['#FFFFFF'],
      },
      600,
      600,
    );
    const largeCss = buildTypographyPreviewCss(
      {
        id: 't2',
        type: 'text',
        bboxEnabled: true,
        yMin: '100',
        xMin: '100',
        yMax: '420',
        xMax: '900',
        text: 'OPEN LATE',
        desc: 'Bold sans headline',
        colorPalette: ['#FFFFFF'],
      },
      600,
      600,
    );

    const extractPx = (cssText: string): number => {
      const part = cssText
        .split(';')
        .find((s) => s.startsWith('font-size:'))
        ?.slice('font-size:'.length);
      return Number.parseInt(part ?? '0', 10);
    };

    const smallPx = extractPx(smallCss);
    const largePx = extractPx(largeCss);
    expect(smallPx).toBeGreaterThanOrEqual(20);
    expect(largePx).toBeGreaterThan(smallPx);
    // Box height for large box is 0.32 * 600 = 192px; font size should stay safely inside box height
    expect(largePx).toBeLessThanOrEqual(180);
  });

  it('keeps strip splitter values strictly within 0..100 percentages and round-trips strip height', () => {
    const pct = stripHeightToSplitterPct(240, 720);
    expect(pct).toBeGreaterThanOrEqual(25);
    expect(pct).toBeLessThanOrEqual(86);

    const backToPx = splitterPctToStripHeight(pct, 720);
    expect(Math.abs(backToPx - 240)).toBeLessThanOrEqual(8);

    expect(splitterPctToStripHeight(10, 720)).toBe(STRIP_MAX_HEIGHT_PX);
    expect(splitterPctToStripHeight(95, 720)).toBe(STRIP_MIN_HEIGHT_PX);
  });
});

describe('Cohesive active canvas session persistence', () => {
  it('restores modified layout + matching frame together, and reverts ALL state cleanly when session is null', () => {
    const store = new IdeogramCanvasStore();
    store.studioStore.setCaptionField(
      'highLevelDescription',
      'Custom architectural glass conservatory bathed in late-afternoon rain.',
    );
    store.addElementAtBBox('text', [80, 140, 220, 860], {
      text: 'WINTER GARDEN',
      desc: 'Crisp serif display lettering.',
    });

    const draftSnap = structuredClone(store.studioStore.draft.get());
    const genRecord: StoredGenerationRecord = {
      id: 'img_session_01',
      sourceSurface: 'canvas',
      draftAtSubmission: draftSnap,
      imageDataUrl:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      createdAt: new Date().toISOString(),
      introspection: {
        jobId: 'job_01',
        imageId: 'img_session_01',
        imageUrl: '/api/images/img_session_01/file',
        promptDownloadFilename: 'ideogram-img_session_01.prompt.json',
        model: 'ideogram-4.6-dev-fp8',
        seed: 777,
        width: 1024,
        height: 1024,
        steps: 12,
        operation: 'generate',
        stats: store.studioStore.validation.get().stats,
        prettyPrompt: store.studioStore.validation.get().prettyPrompt,
        compactPrompt: store.studioStore.validation.get().compactPrompt,
        caption: store.studioStore.validation.get().caption,
        warnings: [],
        completedAt: new Date().toISOString(),
      },
    };
    store.recordGenerationPackage(
      genRecord.introspection,
      draftSnap,
      genRecord.imageDataUrl ?? undefined,
    );

    const exported = store.exportActiveSession();

    // Fresh store simulating page reload with valid persisted session restores BOTH layout & image
    const restoredStore = new IdeogramCanvasStore();
    const didRestore = restoredStore.hydrateActiveSession(exported, [genRecord]);
    expect(didRestore).toBe(true);
    expect(restoredStore.studioStore.draft.get().caption.highLevelDescription).toContain(
      'glass conservatory',
    );
    expect(restoredStore.snapshot.get().activeFrameId).toBe('img_session_01');
    expect(restoredStore.snapshot.get().deconstruction.placeholderVisible).toBe(true);

    // Fresh store simulating corrupted/missing session reverts ALL state (no orphaned image over default layout)
    const cleanStore = new IdeogramCanvasStore();
    const didCleanRestore = cleanStore.hydrateActiveSession(null, [genRecord]);
    expect(didCleanRestore).toBe(false);
    expect(cleanStore.snapshot.get().activeFrameId).toBeNull();
    expect(cleanStore.snapshot.get().deconstruction.placeholderVisible).toBe(false);
    expect(cleanStore.snapshot.get().storedGenerations).toHaveLength(1);
  });
});
