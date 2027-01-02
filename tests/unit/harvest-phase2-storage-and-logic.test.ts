import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  canonicalPairKey,
  packComparisonBatches,
  scoreCardPairAffinity,
} from '../../src/harvest/candidate-gating.js';
import {
  buildRawBBoxCropRecipe,
  computeCropKey,
  evaluateCropQuality,
} from '../../src/harvest/crop-quality.js';
import {
  decodeAndVerifyArchiveZipBytes,
  encodeArchiveToZipBytes,
  HarvestArchiveError,
  isSafeArchivePath,
} from '../../src/harvest/harvest-archive.js';
import { prepareHarvestCanvasSession } from '../../src/harvest/harvest-promotion.js';
import { extractPngEmbeddedMeta } from '../../src/harvest/png-metadata.js';
import {
  emptySidecarMetadata,
  type HarvestArchiveManifest,
  type HarvestObservationRecord,
  type HarvestProjectRecord,
  type HarvestReferenceCard,
} from '../../src/schema/harvest-types.js';
import { validateCaptionPayload } from '../../src/schema/ideogram-validator.js';

const MIN_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function makePngWithTextChunk(keyword: string, value: string): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const keyBytes = Buffer.from(keyword, 'latin1');
  const valBytes = Buffer.from(value, 'latin1');
  const data = new Uint8Array(keyBytes.length + 1 + valBytes.length);
  data.set(keyBytes, 0);
  data[keyBytes.length] = 0;
  data.set(valBytes, keyBytes.length + 1);

  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk.set(Buffer.from('tEXt', 'ascii'), 4);
  chunk.set(data, 8);

  const iend = new Uint8Array([
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const out = new Uint8Array(sig.length + chunk.length + iend.length);
  out.set(sig, 0);
  out.set(chunk, sig.length);
  out.set(iend, sig.length + chunk.length);
  return out;
}

function makeCard(
  itemId: string,
  contentHash: string,
  collectionId: string | null,
  palette: readonly string[],
  dHashHex64: string,
): HarvestReferenceCard {
  return {
    itemId,
    projectId: 'proj-1',
    collectionId,
    contentHash,
    x: 0,
    y: 0,
    width: 240,
    height: 240,
    title: itemId,
    stage0Report: {
      contentHash,
      mimeType: 'image/png',
      normalizedWidth: 1024,
      normalizedHeight: 1024,
      aspectRatioPreset: '1:1',
      globalPalette: palette,
      temperatureBand: 'warm',
      chromaSpread: 0.1,
      hueHistogram12: new Array(12).fill(0),
      meanLuminance: 120,
      p5: 20,
      p50: 120,
      p95: 220,
      deepShadowLt40Pct: 10,
      highlightGt200Pct: 5,
      dHashHex64,
      aHashHex64: dHashHex64,
      edgeGrid3x3: new Array(9).fill(0.1),
      negativeSpaceRatio: 0.3,
      laplacianSharpness: 24,
      computeDurationMs: 4,
    },
    embeddedMeta: null,
    createdAt: new Date().toISOString(),
  };
}

function makeObsRecord(
  contentHash: string,
  identities: readonly string[],
): HarvestObservationRecord {
  const captionPayload = {
    high_level_description: 'A harbor courier stands on a wet wooden pier under blue hour light.',
    style_description: { photo: '35mm film grain with soft contrast' },
    compositional_deconstruction: {
      background: 'Wet planks in the foreground and calm gray water beyond.',
      elements: [
        {
          type: 'obj' as const,
          bbox: [120, 300, 900, 620] as [number, number, number, number],
          desc: 'Courier in a dark slate coat facing the harbor.',
        },
      ],
    },
  };
  return {
    observationId: `obs-${contentHash}`,
    contentHash,
    jobId: `job-${contentHash}`,
    promptHash: 'ph-1',
    observation: {
      observationId: `obs-${contentHash}`,
      contentHash,
      extractorId: 'local-ollama',
      provider: 'ollama-chat',
      modelId: 'qwen4:latest',
      promptVersion: 'p2-v2',
      createdAt: new Date().toISOString(),
      inputMeta: { mimeType: 'image/png', sentWidth: 1024, sentHeight: 1024, byteLength: 45 },
      inferenceParams: { promptHash: 'ph-1', temperature: 0, think: false, numPredict: 512 },
      tokenUsage: { promptTokens: 100, evalTokens: 90 },
      loadDurationMs: 10,
      inferenceDurationMs: 25,
      captionPayload,
      outputKind: 't2i-caption',
      sidecar: {
        ...emptySidecarMetadata(),
        characters: identities,
        elements: identities.map((identity, idx) => ({
          elementIndex: idx,
          kind: 'character',
          identity,
        })),
      },
      rawText: JSON.stringify(captionPayload),
      validationErrors: [],
    },
    measuredElementPalettes: [['#1E293B', '#64748B']],
    cropQualityByIndex: {},
    createdAt: new Date().toISOString(),
  };
}

describe('png-metadata', () => {
  it('recovers Ideogram JSON prompt from uncompressed PNG tEXt chunk', () => {
    const promptJson = JSON.stringify({
      high_level_description: 'Test scene',
      style_description: { photo: 'film' },
      compositional_deconstruction: { background: 'room', elements: [] },
    });
    const png = makePngWithTextChunk('ideogram_prompt', promptJson);
    const meta = extractPngEmbeddedMeta(png);
    expect(meta?.source).toBe('ideogram-json');
    expect(meta?.promptJson).toBe(promptJson);
  });

  it('returns null for non-PNG payloads', () => {
    expect(extractPngEmbeddedMeta(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });
});

describe('crop-quality', () => {
  it('builds deterministic crop keys and grades quality accurately', () => {
    const recipe = buildRawBBoxCropRecipe('abc123', [100, 200, 600, 700]);
    expect(computeCropKey(recipe)).toBe('abc123:100_200_600_700:p4:v1');

    const good = evaluateCropQuality([100, 200, 600, 700], 1000, 1000, 25);
    expect(good.grade).toBe('good');
    expect(good.warnings).toEqual([]);

    const poor = evaluateCropQuality([0, 0, 80, 400], 1000, 1000, 4);
    expect(poor.grade).toBe('poor');
    expect(poor.touchesBorder).toBe(true);
    expect(poor.warnings.length).toBeGreaterThanOrEqual(3);
  });
});

describe('candidate-gating', () => {
  it('scores identical/similar pairs higher and skips alreadyComparedPairKeys', () => {
    const c1 = makeCard('c1', 'h1', 'col-a', ['#112233', '#445566'], '0000000000000000');
    const c2 = makeCard('c2', 'h2', 'col-a', ['#112233', '#445566'], '0000000000000001');
    const c3 = makeCard('c3', 'h3', 'col-b', ['#112233', '#445566'], '0000000000000000');
    const c4 = makeCard('c4', 'h4', 'col-a', ['#FFFFFF', '#FF0000'], 'ffffffffffffffff');

    const obsMap = new Map<string, HarvestObservationRecord>([
      ['h1', makeObsRecord('h1', ['older fisherman in yellow coat'])],
      ['h2', makeObsRecord('h2', ['older fisherman in yellow coat'])],
      ['h3', makeObsRecord('h3', ['older fisherman in yellow coat'])],
      ['h4', makeObsRecord('h4', ['ceramic teapot on table'])],
    ]);

    const high = scoreCardPairAffinity(c1, obsMap.get('h1')!, c2, obsMap.get('h2')!);
    const low = scoreCardPairAffinity(c1, obsMap.get('h1')!, c4, obsMap.get('h4')!);
    expect(high).toBeGreaterThan(low);

    // Collection scope excludes c3 in col-b
    const colBatches = packComparisonBatches([c1, c2, c3, c4], obsMap, {
      scope: 'collection',
      minAffinityScore: 0.35,
    });
    expect(colBatches.length).toBe(1);
    expect(colBatches[0]!.cards.map((c) => c.itemId)).toEqual(['c1', 'c2']);

    // Already compared pair skips c1::c2
    const skipped = packComparisonBatches([c1, c2, c3, c4], obsMap, {
      scope: 'collection',
      minAffinityScore: 0.35,
      alreadyComparedPairKeys: new Set([canonicalPairKey('h1', 'h2')]),
    });
    expect(skipped).toEqual([]);

    // Project scope links c1, c2, and c3 across collections
    const projBatches = packComparisonBatches([c1, c2, c3, c4], obsMap, {
      scope: 'project',
      minAffinityScore: 0.35,
    });
    expect(projBatches.length).toBe(1);
    expect(projBatches[0]!.cards.map((c) => c.itemId).sort()).toEqual(['c1', 'c2', 'c3']);
  });
});

describe('harvest-archive (fflate .harvest.zip)', () => {
  it('round-trips manifest and raster blobs and rejects traversal/SVG payloads', async () => {
    const hash = createHash('sha256').update(MIN_PNG_BYTES).digest('hex');
    const project: HarvestProjectRecord = {
      projectId: 'proj-1',
      name: 'Harbor',
      collections: [],
      comparedPairKeys: [],
      settings: {
        extractModelId: 'qwen4:latest',
        compareModelId: 'qwen4:latest',
        confirmModelId: 'd1-omni:2b',
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const manifest: HarvestArchiveManifest = {
      archiveVersion: 1,
      exportedAt: new Date().toISOString(),
      project,
      items: [makeCard('c1', hash, null, ['#112233'], '0000000000000000')],
      observations: [makeObsRecord(hash, ['courier'])],
      entities: [],
      blobs: [
        {
          contentHash: hash,
          mimeType: 'image/png',
          byteLength: MIN_PNG_BYTES.byteLength,
          ext: 'png',
        },
      ],
    };

    const zipBytes = encodeArchiveToZipBytes({
      manifest,
      blobBytesByHash: new Map([[hash, MIN_PNG_BYTES]]),
    });
    const decoded = await decodeAndVerifyArchiveZipBytes(zipBytes);
    expect(decoded.manifest.project.name).toBe('Harbor');
    expect(decoded.blobBytesByHash.get(hash)).toEqual(MIN_PNG_BYTES);

    expect(isSafeArchivePath('../evil.png')).toBe(false);
    expect(isSafeArchivePath('/abs/path.png')).toBe(false);
    expect(isSafeArchivePath(`blobs/${hash}.png`)).toBe(true);

    // Reject path traversal entry inside zip
    const evilZip = zipSync(
      {
        'manifest.json': new TextEncoder().encode(JSON.stringify(manifest)),
        '../escape.txt': new Uint8Array([1, 2, 3]),
      },
      { level: 0 },
    );
    await expect(decodeAndVerifyArchiveZipBytes(evilZip)).rejects.toThrow(HarvestArchiveError);

    // Reject SVG payload masquerading as a raster blob
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const svgHash = createHash('sha256').update(svgBytes).digest('hex');
    const svgManifest: HarvestArchiveManifest = {
      ...manifest,
      blobs: [
        {
          contentHash: svgHash,
          mimeType: 'image/png',
          byteLength: svgBytes.byteLength,
          ext: 'png',
        },
      ],
    };
    const svgZip = zipSync(
      {
        'manifest.json': new TextEncoder().encode(JSON.stringify(svgManifest)),
        [`blobs/${svgHash}.png`]: svgBytes,
      },
      { level: 0 },
    );
    await expect(decodeAndVerifyArchiveZipBytes(svgZip)).rejects.toThrow(/SVG|non-raster/i);
  });
});

describe('harvest-promotion', () => {
  it('prepares validated Ideogram drafts with zero sidecar key leakage', () => {
    const card = makeCard('c1', 'h1', null, ['#1E293B', '#64748B'], '0000000000000000');
    const obsRec = makeObsRecord('h1', ['harbor courier']);
    const draft = prepareHarvestCanvasSession(obsRec, card, { persist: false });
    expect(draft).not.toBeNull();
    expect(draft!.generation.width).toBe('1024');
    expect(draft!.generation.height).toBe('1024');
    expect(draft!.caption.colorPalette).toEqual(['#1E293B', '#64748B']);

    const validation = validateCaptionPayload(obsRec.observation.captionPayload);
    expect(validation.valid).toBe(true);
    expect('sidecar' in obsRec.observation.captionPayload!).toBe(false);
  });
});

describe('SpatialViewportController & IdeogramHarvestStore transient lenses', () => {
  it('round-trips screen/world and normalized bbox coordinates accurately', async () => {
    const { SpatialViewportController } = await import(
      '../../src/canvas/spatial-viewport-controller.js'
    );
    const vp = new SpatialViewportController();
    vp.setViewportSize(1280, 720);
    vp.setCamera(100, -50, 1.5);

    const worldPt = vp.screenToWorld(640, 360);
    const backScreen = vp.worldToScreen(worldPt.x, worldPt.y);
    expect(backScreen.x).toBeCloseTo(640, 5);
    expect(backScreen.y).toBeCloseTo(360, 5);

    const cardBounds = { x: 80, y: 120, width: 240, height: 320 };
    const screenBox = vp.normalizedBBoxToScreen(cardBounds, [100, 200, 600, 800]);
    const tl = vp.screenToWorld(screenBox.x, screenBox.y);
    const br = vp.screenToWorld(screenBox.x + screenBox.width, screenBox.y + screenBox.height);
    const roundTripped = vp.worldToNormalizedBBox(cardBounds, {
      x: tl.x,
      y: tl.y,
      width: br.x - tl.x,
      height: br.y - tl.y,
    });
    expect(roundTripped[0]).toBeCloseTo(100, 0);
    expect(roundTripped[1]).toBeCloseTo(200, 0);
    expect(roundTripped[2]).toBeCloseTo(600, 0);
    expect(roundTripped[3]).toBeCloseTo(800, 0);
  });

  it('projects transient Highlight/Filtered lenses without mutating persisted card coordinates', async () => {
    const { IdeogramHarvestStore } = await import('../../src/state/ideogram-harvest-store.js');
    const store = new IdeogramHarvestStore();
    const cardA = {
      ...makeCard('a', 'ha', null, ['#1E293B'], '0000000000000000'),
      x: 60,
      y: 80,
      title: 'Harbor Pier',
    };
    const cardB = {
      ...makeCard('b', 'hb', null, ['#F59E0B'], 'ffffffffffffffff'),
      x: 340,
      y: 80,
      title: 'Desert Road',
    };
    store.cards.set([cardA, cardB]);

    store.setFilter({ query: 'harbor', mode: 'filtered' });
    expect(store.isTransientLensActive.get()).toBe(true);
    const projected = store.projectedNodes.get();
    expect(projected.map((n) => n.id)).toEqual(['a']);
    // Persisted coordinates on the store cards are untouched
    expect(store.cards.get()[0]?.x).toBe(60);
    expect(store.cards.get()[1]?.x).toBe(340);

    store.resetFilters();
    expect(store.isTransientLensActive.get()).toBe(false);
    expect(store.projectedNodes.get().length).toBe(2);
  });
});
