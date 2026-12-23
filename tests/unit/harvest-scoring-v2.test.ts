import { describe, expect, it, vi } from 'vitest';
import {
  emptySidecarMetadata,
  type HarvestEvalFixtureEntry,
  type HarvestObservation,
  type VisionExtractorAdapter,
} from '../../src/schema/harvest-types.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { LocalVisionExtractor } from '../../src/server/vision-extractor.js';
import { VisionQueueManager } from '../../src/server/vision-queue.js';
import type {
  EvalTrialRecord,
  HarvestExtractionAuditMetrics,
} from '../../src/state/eval-metrics.js';
import {
  buildInspectorBoxModel,
  buildInspectorSidecarPairing,
} from '../../src/state/harvest-eval-inspector-model.js';
import { buildHarvestRollup, percentile } from '../../src/state/harvest-eval-rollup.js';
import {
  computeSemanticSidecarTagF1,
  computeStage0NearestNeighborHitRate,
  matchBoundingBoxes,
  scoreBatchCooccurrenceHarvestTrial,
  scoreConfirmationHarvestTrial,
  scoreSingleImageHarvestTrial,
} from '../../src/state/harvest-eval-scoring.js';

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function makeFixture(overrides: Partial<HarvestEvalFixtureEntry> = {}): HarvestEvalFixtureEntry {
  return {
    fixtureId: 'fx-a',
    filename: 'fx-a.png',
    contentHash: 'a'.repeat(64),
    isPlaceholderHash: false,
    normalizedWidth: 1000,
    normalizedHeight: 1000,
    licenseNote: 'Synthetic',
    groundTruthBoxes: [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'person' }],
    expectedPalette: ['#1E3A5F'],
    groundTruthSidecar: {
      characters: ['captain'],
      costumes: [],
      locations: ['harbor dock'],
      timeOfDay: null,
      season: null,
      composition: null,
    },
    entityClusters: [{ kind: 'character', clusterId: 'captain', label: 'Captain' }],
    ...overrides,
  };
}

function t2iObservation(
  boxes: readonly [number, number, number, number][],
  sidecarOverrides: Partial<HarvestObservation['sidecar']> = {},
): HarvestObservation {
  return {
    observationId: 'obs',
    contentHash: 'h',
    extractorId: 'ollama-chat:test',
    provider: 'ollama-chat',
    modelId: 'test',
    promptVersion: 'p1-v1',
    createdAt: new Date().toISOString(),
    inputMeta: { mimeType: 'image/png', sentWidth: 1, sentHeight: 1, byteLength: 1 },
    inferenceParams: { promptHash: 'p', temperature: 0, think: false, numPredict: 1 },
    tokenUsage: { promptTokens: 1, evalTokens: 1 },
    loadDurationMs: 0,
    inferenceDurationMs: 1,
    outputKind: 't2i-caption',
    captionPayload: {
      high_level_description: 'Harbor scene',
      style_description: { photo: 'eye-level 35mm photography', color_palette: ['#1E3A5F'] },
      compositional_deconstruction: {
        background: 'sea',
        elements: boxes.map((bbox, i) => ({ type: 'obj' as const, bbox, desc: `thing ${i}` })),
      },
    },
    sidecar: { ...emptySidecarMetadata(), ...sidecarOverrides },
    rawText: '{}',
    validationErrors: [],
  };
}

describe('single-image scoring v2', () => {
  it('does not call a box inside a ground-truth box ungrounded', () => {
    const match = matchBoundingBoxes(
      [
        { type: 'obj', bbox: [150, 150, 200, 200], desc: 'face inside the person' },
        { type: 'obj', bbox: [800, 800, 900, 900], desc: 'far away' },
      ],
      [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'person' }],
    );
    expect(match.matched).toHaveLength(0);
    expect(match.hallucinatedCount).toBe(1);
  });

  it('penalizes extra boxes only when ground truth is exhaustive', () => {
    const extras: [number, number, number, number][] = [
      [100, 100, 500, 500],
      [700, 700, 750, 750],
      [800, 100, 850, 150],
      [900, 900, 950, 950],
    ];
    const obs = t2iObservation(extras);
    const exhaustive = scoreSingleImageHarvestTrial(obs, makeFixture());
    const subset = scoreSingleImageHarvestTrial(obs, makeFixture({ exhaustive: false }));
    const bboxOf = (r: typeof exhaustive) => r.checks.find((c) => c.id === 'bbox-grounding');
    expect(bboxOf(subset)?.max).toBe(25);
    expect(bboxOf(subset)?.earned).toBe(25);
    expect(bboxOf(exhaustive)?.earned ?? 0).toBeLessThan(25);
    expect(subset.bboxExhaustive).toBe(false);
    expect(subset.boxMatches).toEqual([{ predIndex: 0, gtIndex: 0, iou: 1 }]);
  });

  it('treats schema survival as a gate and scores measured palettes', () => {
    const invalid = { ...t2iObservation([[100, 100, 500, 500]]), validationErrors: ['bad'] };
    const bad = scoreSingleImageHarvestTrial(
      { ...invalid, outputKind: 'unstructured', captionPayload: null },
      makeFixture(),
    );
    const gate = bad.checks.find((c) => c.id === 'schema-survival');
    expect(gate?.kind).toBe('gate');
    expect(gate?.max).toBe(0);
    expect(bad.gatesPassed).toBe(false);

    const ok = scoreSingleImageHarvestTrial(t2iObservation([[100, 100, 500, 500]]), makeFixture(), {
      stage0Palette: ['#1E3A5F'],
    });
    const palette = ok.checks.find((c) => c.id === 'palette-global');
    expect(palette?.kind).toBe('points');
    expect(palette?.max).toBe(5);
    expect(palette?.earned).toBe(5);
    expect(ok.stage0PaletteDeltaE).toBe(0);
    expect(ok.gatesPassed).toBe(true);
  });
});

describe('semantic sidecar pairing v2', () => {
  const predicted = {
    ...emptySidecarMetadata(),
    characters: ['older man', 'tall man'],
  };
  const groundTruth = {
    ...emptySidecarMetadata(),
    characters: ['bearded older man'],
  };
  const pair = (p: string) => `characters::${p}::bearded older man`;

  it('pairs one-to-one by descending System 1 confidence, not iteration order', () => {
    const verdicts = new Map([
      [pair('older man'), { equivalent: true, confidence: 0.72 }],
      [pair('tall man'), { equivalent: true, confidence: 0.95 }],
    ]);
    const [field] = buildPairing(verdicts);
    expect(field?.semantic).toEqual([
      { predicted: 'tall man', groundTruth: 'bearded older man', confidence: 0.95 },
    ]);
    expect(field?.unmatchedPredicted).toEqual(['older man']);
    expect(computeSemanticSidecarTagF1(predicted, groundTruth, verdicts)).toBeCloseTo(
      (2 * 0.5 * 1) / 1.5,
      5,
    );
  });

  function buildPairing(
    verdicts: ReadonlyMap<string, { equivalent: boolean; confidence: number }>,
  ) {
    const audit = makeAudit({
      predictedSidecar: predicted,
      groundTruthSidecar: groundTruth,
      sidecarSemanticMatches: [...verdicts].map(([pairId, v]) => ({
        pairId,
        field: 'characters' as const,
        predicted: pairId.split('::')[1] ?? '',
        groundTruth: 'bearded older man',
        equivalent: v.equivalent,
        confidence: v.confidence,
      })),
    });
    return buildInspectorSidecarPairing(audit);
  }
});

describe('batch and probe scoring v2', () => {
  const fixtures = [
    makeFixture({ fixtureId: 'fx1' }),
    makeFixture({ fixtureId: 'fx2' }),
    makeFixture({
      fixtureId: 'fx3',
      entityClusters: [{ kind: 'character', clusterId: 'other', label: 'Other' }],
    }),
  ];

  it('scores zero when the model links nothing and lists what it missed', () => {
    const none = scoreBatchCooccurrenceHarvestTrial(
      {
        modelId: 'm',
        entityLinks: [],
        uncomparedPairs: [],
        bisectCount: 0,
        loadDurationMs: 0,
        inferenceDurationMs: 1,
        rawText: '{}',
      },
      fixtures,
    );
    expect(none.compositeScore).toBe(0);
    expect(none.falseNegatives).toEqual([{ kind: 'character', imageA: 'fx1', imageB: 'fx2' }]);
    expect(none.gatesPassed).toBe(true);
  });

  it('reports true/false positives and fails the gate on invented image ids', () => {
    const scored = scoreBatchCooccurrenceHarvestTrial(
      {
        modelId: 'm',
        entityLinks: [
          { kind: 'character', label: 'x', imageIds: ['fx1', 'fx2'] },
          { kind: 'character', label: 'y', imageIds: ['fx1', 'fx3', 'fx9'] },
        ],
        uncomparedPairs: [],
        bisectCount: 0,
        loadDurationMs: 0,
        inferenceDurationMs: 1,
        rawText: '{}',
      },
      fixtures,
    );
    expect(scored.truePositives).toHaveLength(1);
    expect(scored.falsePositives).toEqual([{ kind: 'character', imageA: 'fx1', imageB: 'fx3' }]);
    expect(scored.invalidImageIdCount).toBe(1);
    expect(scored.gatesPassed).toBe(false);
    // Pairwise F1 is worth 85 points and the one correct link has the right kind (15 points).
    expect(scored.compositeScore).toBeCloseTo((85 * (2 * 0.5 * 1)) / 1.5 + 15, 1);
    expect(scored.kindAccuracy).toBe(1);
  });

  it('scores the d1-omni probe by balanced accuracy so always-yes gets 50', () => {
    const outcomes = ['p1', 'p2', 'p3', 'p4'].map((pairId) => ({
      pairId,
      imageId: 'fx',
      queryLabel: 'q',
      kind: 'character',
      confirmed: true,
      confidence: 0.9,
    }));
    const scored = scoreConfirmationHarvestTrial(
      { modelId: 'd1', loadDurationMs: 0, inferenceDurationMs: 1, outcomes },
      { p1: true, p2: true, p3: false, p4: false },
    );
    expect(scored.recall).toBe(1);
    expect(scored.specificity).toBe(0);
    expect(scored.balancedAccuracy).toBe(0.5);
    expect(scored.compositeScore).toBe(50);
    expect(scored.byKind.character).toEqual({ tp: 2, fp: 2, fn: 0, tn: 0 });
    expect(scored.checks.find((c) => c.id === 'confirm-completion')?.kind).toBe('gate');
  });
});

describe('stage 0 nearest-neighbour hit rate', () => {
  it('stays discriminative for small batches', () => {
    const palette = ['#112233'];
    const hit = computeStage0NearestNeighborHitRate([
      { fixtureId: 'a', palette, dHashHex64: '0000000000000000', clusterIds: ['c1'] },
      { fixtureId: 'b', palette, dHashHex64: '0000000000000001', clusterIds: ['c1'] },
      { fixtureId: 'c', palette, dHashHex64: 'ffffffffffffffff', clusterIds: ['c2'] },
    ]);
    expect(hit).toBe(1);
    expect(computeStage0NearestNeighborHitRate([])).toBeNull();
  });
});

function makeAudit(
  overrides: Partial<HarvestExtractionAuditMetrics>,
): HarvestExtractionAuditMetrics {
  return {
    fixtureId: 'fx-a',
    batchSize: 1,
    outputKind: 't2i-caption',
    schemaValid: true,
    bboxPrecision: 0.5,
    bboxRecall: 1,
    bboxF1: 0.66,
    meanMatchedIoU: 0.8,
    hallucinatedElementCount: 0,
    spanningSurfaceBoxCount: 0,
    globalPaletteDeltaE: null,
    ocrCharAccuracy: null,
    sidecarTagF1: 0.4,
    cooccurrenceF1: null,
    d1AgreementRate: null,
    stage0Recall: null,
    bisectCount: 0,
    activeWeightSum: 50,
    loadDurationMs: 1000,
    inferenceDurationMs: 2000,
    predictedBoxes: [],
    groundTruthBoxes: [],
    stage0Palette: [],
    predictedPalette: [],
    groundTruthPalette: [],
    predictedSidecar: null,
    groundTruthSidecar: null,
    ...overrides,
  };
}

function makeTrial(
  id: string,
  status: EvalTrialRecord['status'],
  compositeScore: number,
  audit: HarvestExtractionAuditMetrics,
  modelId = 'm1',
): EvalTrialRecord {
  return {
    id,
    runId: 'r',
    suiteId: 's',
    caseId: 'c',
    strategyId: 'st',
    modelId,
    trialIndex: 0,
    seed: 1,
    stimulus: 'ollama-vision',
    status,
    schemaValid: true,
    coherencyConflictCount: 0,
    compactChars: 0,
    estimatedTokens: 0,
    durationMs: 0,
    cacheHit: false,
    compositeScore,
    compiledPrompt: '',
    harvestAudit: audit,
    completedAt: new Date().toISOString(),
  };
}

describe('harvest rollup and inspector models', () => {
  it('groups by task, model and batch size and prefers System 1 sidecar F1', () => {
    const rows = buildHarvestRollup([
      makeTrial(
        '1',
        'passed',
        80,
        makeAudit({ semanticSidecarTagF1: 0.9, inferenceDurationMs: 1000 }),
      ),
      makeTrial('2', 'failed', 40, makeAudit({ inferenceDurationMs: 3000 })),
      makeTrial('3', 'error', 0, makeAudit({})),
      makeTrial('4', 'skipped', 0, makeAudit({})),
      makeTrial(
        '5',
        'passed',
        90,
        makeAudit({
          outputKind: 'batch-compare',
          batchSize: 4,
          cooccurrenceF1: 0.9,
          bisectCount: 1,
        }),
      ),
      makeTrial(
        '6',
        'passed',
        60,
        makeAudit({ outputKind: 'confirmation', batchSize: 4, d1BalancedAccuracy: 0.6 }),
        'd1',
      ),
    ]);
    const single = rows.find((r) => r.task === 'single');
    expect(single).toMatchObject({ trials: 3, errors: 1, passed: 1, meanScore: 60, batchSize: 1 });
    expect(single?.sidecarF1).toBeCloseTo((0.9 + 0.4) / 2, 5);
    expect(rows.find((r) => r.task === 'compare')).toMatchObject({ batchSize: 4, bisectRate: 1 });
    expect(rows.find((r) => r.task === 'probe')?.d1BalancedAccuracy).toBeCloseTo(0.6, 5);
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(percentile([], 0.5)).toBeNull();
  });

  it('numbers boxes and classifies matched, missed and extra', () => {
    const model = buildInspectorBoxModel(
      makeAudit({
        bboxExhaustive: false,
        groundTruthBoxes: [
          { type: 'obj', bbox: [100, 100, 500, 500], desc: 'a' },
          { type: 'obj', bbox: [600, 600, 900, 900], desc: 'b' },
        ],
        predictedBoxes: [
          { type: 'obj', bbox: [100, 100, 500, 500], desc: 'a' },
          { type: 'obj', bbox: [0, 900, 50, 950], desc: 'extra' },
        ],
      }),
    );
    expect(model.exhaustive).toBe(false);
    expect(model.groundTruth.map((b) => [b.number, b.state, b.counterpart])).toEqual([
      [1, 'matched', 1],
      [2, 'missed', null],
    ]);
    expect(model.predicted.map((b) => [b.number, b.state])).toEqual([
      [1, 'matched'],
      [2, 'extra'],
    ]);
  });
});

describe('confirm route with imageIndex', () => {
  it('lets many probes reference a few uploaded images', async () => {
    const seen: Array<{ pairId: string; imageBytes: number }> = [];
    const extractor: VisionExtractorAdapter = {
      probeCapabilities: async () => [],
      extractSingle: async () => {
        throw new Error('unused');
      },
      compareBatch: async () => {
        throw new Error('unused');
      },
      confirmCandidates: async (req) => {
        for (const item of req.items) {
          seen.push({ pairId: item.pairId, imageBytes: item.imageBytes.byteLength });
        }
        return {
          modelId: req.modelId,
          loadDurationMs: 0,
          inferenceDurationMs: 1,
          outcomes: req.items.map((item) => ({
            pairId: item.pairId,
            imageId: item.imageId,
            queryLabel: item.queryLabel,
            kind: item.kind,
            confirmed: true,
            confidence: 1,
          })),
        };
      },
    };
    const handler = createIdeogramRequestHandler({
      ollama: {
        fetchImpl: async () =>
          new Response(JSON.stringify({ models: [{ name: 'd1-omni:2b' }] }), {
            headers: { 'Content-Type': 'application/json' },
          }),
      },
      enableAsyncVisionQueue: true,
      visionQueue: new VisionQueueManager({ extractor, enableAsyncVisionQueue: true }),
    });

    const fd = new FormData();
    fd.set(
      'config',
      JSON.stringify({
        operation: 'confirm',
        provider: 'ollama-systemone',
        modelId: 'd1-omni:2b',
        runId: 'r1',
        allowFallback: false,
        confirmItems: [0, 1, 2, 3].map((n) => ({
          pairId: `p${n}`,
          imageId: `fx${n % 2}`,
          queryLabel: 'query',
          kind: 'character',
          imageIndex: n % 2,
        })),
      }),
    );
    fd.append('images', new File([TINY_PNG], 'a.png', { type: 'image/png' }));
    fd.append('images', new File([TINY_PNG], 'b.png', { type: 'image/png' }));

    const res = await handler(
      new Request('http://127.0.0.1:4173/api/vision/jobs?wait=true', { method: 'POST', body: fd }),
    );
    expect(res?.status).toBe(200);
    expect(seen.map((s) => s.pairId)).toEqual(['p0', 'p1', 'p2', 'p3']);

    const bad = new FormData();
    bad.set(
      'config',
      JSON.stringify({
        operation: 'confirm',
        provider: 'ollama-systemone',
        modelId: 'd1-omni:2b',
        runId: 'r1',
        allowFallback: false,
        confirmItems: [
          { pairId: 'x', imageId: 'a', queryLabel: 'q', kind: 'character', imageIndex: 5 },
        ],
      }),
    );
    bad.append('images', new File([TINY_PNG], 'a.png', { type: 'image/png' }));
    const badRes = await handler(
      new Request('http://127.0.0.1:4173/api/vision/jobs?wait=true', { method: 'POST', body: bad }),
    );
    expect(badRes?.status).toBeGreaterThanOrEqual(400);
  });
});

describe('seed forwarding', () => {
  it('sends the trial seed to Ollama and records it in inferenceParams', async () => {
    const caption = {
      caption: {
        high_level_description: 'Harbor scene',
        style_description: { lighting: 'dusk', color_palette: ['#1E3A5F'] },
        compositional_deconstruction: {
          background: 'calm sea',
          elements: [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'boat' }],
        },
      },
      sidecar: {
        characters: [],
        costumes: [],
        locations: [],
        timeOfDay: null,
        season: null,
        composition: null,
        elements: [],
      },
    };
    const bodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/chat')) {
        bodies.push(JSON.parse(String(init?.body)));
        const line = `${JSON.stringify({ message: { content: JSON.stringify(caption) }, done: true })}\n`;
        return new Response(line, { status: 200 });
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
      contentHash: 'h',
      width: 1,
      height: 1,
      promptVersion: 'p1-v1',
      seed: 2113,
      allowFallback: false,
    });
    const options = (bodies[0] as { options?: { seed?: number } }).options;
    expect(options?.seed).toBe(2113);
    expect(obs.inferenceParams.seed).toBe(2113);
  });
});
