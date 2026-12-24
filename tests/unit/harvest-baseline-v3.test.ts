import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { computeMeanMinPaletteDeltaE } from '../../src/harvest/oklab-color.js';
import { extractBoxPalette } from '../../src/harvest/stage0-pixel-pass.js';
import {
  normalizeHarvestFixture,
  validateManifestFixture,
} from '../../src/schema/harvest-manifest.js';
import {
  emptySidecarMetadata,
  type HarvestEvalFixtureEntry,
  type HarvestManifestFile,
  type HarvestObservation,
  MAX_SIDECAR_PAIRS_PER_REQUEST,
  type SidecarElementAnnotation,
} from '../../src/schema/harvest-types.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { classifyCaptionOutput, LocalVisionExtractor } from '../../src/server/vision-extractor.js';
import {
  type EvalTrialRecord,
  type HarvestExtractionAuditMetrics,
  SEEDED_EVAL_SUITES,
  syncHarvestSuitesWithFixtures,
} from '../../src/state/eval-metrics.js';
import { injectMeasuredColor, listBoxedElements } from '../../src/state/harvest-eval-color.js';
import { collectFidelityPairs } from '../../src/state/harvest-eval-fidelity.js';
import {
  buildInspectorBoxModel,
  buildInspectorFidelityModel,
} from '../../src/state/harvest-eval-inspector-model.js';
import { buildHarvestRollup } from '../../src/state/harvest-eval-rollup.js';
import { runSemanticSidecarPassForTrials } from '../../src/state/harvest-eval-runner.js';
import {
  matchBoundingBoxes,
  scoreBatchCooccurrenceHarvestTrial,
  scoreSingleImageHarvestTrial,
} from '../../src/state/harvest-eval-scoring.js';
import { IdeogramEvalsStore } from '../../src/state/ideogram-evals-store.js';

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
    groundTruthBoxes: [
      {
        type: 'obj',
        bbox: [100, 100, 500, 500],
        desc: 'bearded older man in a vest',
        visualDescriptor: 'bearded older man',
        identityName: 'Captain Ahab',
        colorPalette: ['#FF0000'],
        mustMention: ['grey beard', 'arms raised'],
      },
    ],
    expectedPalette: ['#1E3A5F'],
    groundTruthSidecar: {
      characters: ['bearded older man'],
      costumes: [],
      locations: [],
      timeOfDay: null,
      season: null,
      composition: null,
    },
    entityClusters: [{ kind: 'character', clusterId: 'captain', label: 'Captain' }],
    mustMentionStatus: 'draft',
    ...overrides,
  };
}

interface ElementInput {
  readonly bbox: readonly [number, number, number, number];
  readonly desc: string;
  readonly palette?: readonly string[];
}

function observation(
  elements: readonly ElementInput[],
  annotations: readonly SidecarElementAnnotation[] = [],
  vlmGlobalPalette: readonly string[] = ['#1E3A5F'],
): HarvestObservation {
  return {
    observationId: 'obs',
    contentHash: 'h',
    extractorId: 'ollama-chat:test',
    provider: 'ollama-chat',
    modelId: 'test',
    promptVersion: 'p2-v1',
    createdAt: new Date().toISOString(),
    inputMeta: { mimeType: 'image/png', sentWidth: 1, sentHeight: 1, byteLength: 1 },
    inferenceParams: { promptHash: 'p', temperature: 0, think: false, numPredict: 1 },
    tokenUsage: { promptTokens: 1, evalTokens: 1 },
    loadDurationMs: 0,
    inferenceDurationMs: 1,
    outputKind: 't2i-caption',
    captionPayload: {
      high_level_description: 'Harbor scene',
      style_description: {
        photo: 'eye-level 35mm photography',
        ...(vlmGlobalPalette.length > 0 ? { color_palette: vlmGlobalPalette } : {}),
      },
      compositional_deconstruction: {
        background: 'sea',
        elements: elements.map((e) => ({
          type: 'obj' as const,
          bbox: [...e.bbox] as [number, number, number, number],
          desc: e.desc,
          ...(e.palette ? { color_palette: e.palette } : {}),
        })),
      },
    },
    sidecar: { ...emptySidecarMetadata(), elements: annotations },
    rawText: '{}',
    validationErrors: [],
  };
}

function words(text: string): string[] {
  return [...new Intl.Segmenter('en', { granularity: 'word' }).segment(text.toLowerCase())]
    .filter((part) => part.isWordLike)
    .map((part) => part.segment);
}

function checkOf(result: { readonly checks: readonly { readonly id: string }[] }, id: string) {
  return result.checks.find((c) => c.id === id) as
    | { id: string; earned: number; max: number; kind: string; passed: boolean }
    | undefined;
}

describe('manifest entities[] normalization', () => {
  const manifest = JSON.parse(
    readFileSync(
      new URL('../../evals-fixtures/manifests/harvest-phase1-manifest.json', import.meta.url),
      'utf8',
    ),
  ) as HarvestManifestFile;

  it('keeps every committed fixture sound and derives sidecar and clusters from entities', () => {
    expect(manifest.fixtures.length).toBeGreaterThan(0);
    for (const raw of manifest.fixtures) {
      expect(validateManifestFixture(raw)).toEqual([]);
      const fixture = normalizeHarvestFixture(raw);
      expect(fixture.mustMentionStatus).toBe('reviewed');
      for (const box of fixture.groundTruthBoxes) {
        expect(box.entityId).toBeDefined();
        expect(box.visualDescriptor?.length ?? 0).toBeGreaterThan(0);
      }
      const clusterIds = new Set(fixture.entityClusters.map((c) => c.clusterId));
      for (const entity of (raw as { entities?: readonly { entityId: string }[] }).entities ?? []) {
        const linked = (entity as { linkAcrossImages?: boolean }).linkAcrossImages !== false;
        expect(clusterIds.has(entity.entityId)).toBe(linked);
      }
    }
  });

  it('keeps names out of anything a model is asked to match', () => {
    for (const raw of manifest.fixtures) {
      const fixture = normalizeHarvestFixture(raw);
      const names = fixture.groundTruthBoxes
        .map((b) => b.identityName)
        .filter((n): n is string => Boolean(n))
        .map((n) => (n.split(' (')[0] ?? n).split(' ')[0]?.toLowerCase() ?? '');
      for (const box of fixture.groundTruthBoxes) {
        for (const name of names) {
          expect(words(box.desc)).not.toContain(name);
          expect(words(box.visualDescriptor ?? '')).not.toContain(name);
        }
      }
      for (const tag of fixture.groundTruthSidecar.characters) {
        for (const name of names) expect(words(tag)).not.toContain(name);
      }
    }
  });

  it('flags a box that points at an unknown entity and passes legacy fixtures through', () => {
    const bad = {
      ...makeFixture(),
      entities: [{ entityId: 'e1', kind: 'character' as const, visualDescriptor: 'man' }],
      groundTruthBoxes: [
        { type: 'obj' as const, bbox: [0, 0, 10, 10] as const, desc: 'x', entityId: 'nope' },
      ],
    };
    expect(validateManifestFixture(bad).join(' ')).toContain('nope');
    const legacy = makeFixture();
    expect(normalizeHarvestFixture(legacy)).toBe(legacy);
  });
});

describe('required and optional boxes', () => {
  it('lets optional ground-truth boxes help but never hurt', () => {
    const fixture = makeFixture({
      exhaustive: false,
      groundTruthBoxes: [
        { type: 'obj', bbox: [100, 100, 500, 500], desc: 'man' },
        { type: 'obj', bbox: [600, 600, 900, 900], desc: 'optional prop', required: false },
      ],
    });
    const found = scoreSingleImageHarvestTrial(
      observation([{ bbox: [100, 100, 500, 500], desc: 'man' }]),
      fixture,
    );
    const bbox = checkOf(found, 'bbox-grounding');
    expect(bbox?.max).toBe(25);
    expect(bbox?.earned).toBe(25);
    expect(found.bboxMatch.matched).toHaveLength(1);
    const missedAll = scoreSingleImageHarvestTrial(observation([]), fixture);
    expect(checkOf(missedAll, 'bbox-grounding')?.earned).toBe(0);
    const matched = matchBoundingBoxes(
      [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'man' }],
      fixture.groundTruthBoxes,
    );
    expect(matched.matched).toHaveLength(1);
  });
});

describe('measured color', () => {
  it('measures a crop palette from pixels and ignores the rest of the frame', () => {
    const w = 40;
    const h = 40;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        const left = x < w / 2;
        rgba[i] = left ? 255 : 0;
        rgba[i + 2] = left ? 0 : 255;
        rgba[i + 3] = 255;
      }
    }
    const leftHalf = extractBoxPalette(rgba, w, h, [0, 0, 1000, 480]);
    const rightHalf = extractBoxPalette(rgba, w, h, [0, 520, 1000, 1000]);
    expect(computeMeanMinPaletteDeltaE(leftHalf, ['#FF0000'])).toBeLessThan(0.05);
    expect(computeMeanMinPaletteDeltaE(rightHalf, ['#0000FF'])).toBeLessThan(0.05);
    expect(extractBoxPalette(rgba, w, h, [500, 500, 500, 500])).toEqual([]);
  });

  it('replaces guessed palettes with measured ones and keeps the guess as a diagnostic', () => {
    const obs = observation(
      [
        { bbox: [100, 100, 500, 500], desc: 'man', palette: ['#123456'] },
        { bbox: [600, 600, 900, 900], desc: 'dock', palette: ['#654321'] },
      ],
      [],
      ['#ABCDEF'],
    );
    expect(listBoxedElements(obs).map((e) => e.elementIndex)).toEqual([0, 1]);
    const injected = injectMeasuredColor(obs, {
      globalPalette: ['#1e3a5f'],
      elementPalettes: new Map([[0, ['#ff0000', '#aa0000']]]),
    });
    expect(injected.vlmPalette).toEqual(['#ABCDEF']);
    const payload = injected.observation.captionPayload;
    if (!payload || 'instruction_caption' in payload) throw new Error('expected a caption');
    expect(payload.style_description?.color_palette).toEqual(['#1E3A5F']);
    const [first, second] = payload.compositional_deconstruction.elements;
    expect(first?.color_palette).toEqual(['#FF0000', '#AA0000']);
    // An unmeasured box never keeps a guessed palette.
    expect(second?.color_palette).toBeUndefined();
  });

  it('scores element colors against matched boxes and gives missed boxes zero', () => {
    const fixture = makeFixture();
    const good = scoreSingleImageHarvestTrial(
      observation([{ bbox: [100, 100, 500, 500], desc: 'man', palette: ['#FF0000'] }]),
      fixture,
    );
    expect(checkOf(good, 'palette-elements')?.max).toBe(10);
    expect(checkOf(good, 'palette-elements')?.earned).toBe(10);
    expect(good.elementPalettes[0]).toMatchObject({ gtIndex: 0, predIndex: 0, deltaE: 0 });

    const unmeasured = scoreSingleImageHarvestTrial(
      observation([{ bbox: [100, 100, 500, 500], desc: 'man' }]),
      fixture,
    );
    expect(checkOf(unmeasured, 'palette-elements')?.earned).toBe(0);

    const missed = scoreSingleImageHarvestTrial(
      observation([{ bbox: [700, 700, 900, 900], desc: 'dock', palette: ['#FF0000'] }]),
      fixture,
    );
    expect(missed.elementPalettes[0]?.predIndex).toBeNull();
    expect(checkOf(missed, 'palette-elements')?.earned).toBe(0);
    expect(checkOf(good, 'palette-global')?.max).toBe(5);
  });
});

describe('caption fidelity and identity agreement', () => {
  const annotation = (identity: string): SidecarElementAnnotation => ({
    elementIndex: 0,
    kind: 'character',
    identity,
  });

  it('accepts attributes whose words are present and queues the rest for System 1', () => {
    const scored = scoreSingleImageHarvestTrial(
      observation([{ bbox: [100, 100, 500, 500], desc: 'man with a grey beard' }]),
      makeFixture(),
    );
    const [beard, arms] = scored.fidelityResults;
    expect(beard).toMatchObject({ attribute: 'grey beard', status: 'lexical', satisfied: true });
    expect(arms).toMatchObject({ attribute: 'arms raised', status: 'unjudged', satisfied: false });
    expect(scored.fidelityScore).toBe(0.5);
    const pairs = collectFidelityPairs(scored.fidelityUnits, scored.identityUnits);
    expect(pairs.some((p) => p.field === 'attribute' && p.groundTruth === 'arms raised')).toBe(
      true,
    );
    expect(pairs.some((p) => p.groundTruth === 'grey beard')).toBe(false);
    expect(pairs.some((p) => p.field === 'identity')).toBe(true);
  });

  it('applies System 1 verdicts to fidelity and identity', () => {
    const obs = observation(
      [{ bbox: [100, 100, 500, 500], desc: 'man with a grey beard' }],
      [annotation('elderly man with white whiskers')],
    );
    const first = scoreSingleImageHarvestTrial(obs, makeFixture());
    const verdicts = new Map(
      collectFidelityPairs(first.fidelityUnits, first.identityUnits).map((p) => [
        p.pairId,
        { equivalent: true, confidence: 0.9 },
      ]),
    );
    const second = scoreSingleImageHarvestTrial(obs, makeFixture(), { verdicts });
    expect(second.fidelityScore).toBe(1);
    expect(second.fidelityResults.map((r) => r.status)).toEqual(['lexical', 'system1']);
    expect(second.identityScore).toBe(1);
    expect(second.identityResults[0]).toMatchObject({ status: 'system1', agreed: 1 });
    expect(second.compositeScore).toBeGreaterThan(first.compositeScore);
  });

  it('gives a missed box half credit from the whole caption and zero identity', () => {
    const scored = scoreSingleImageHarvestTrial(
      observation([{ bbox: [700, 700, 900, 900], desc: 'a grey beard and arms raised' }]),
      makeFixture(),
    );
    expect(scored.fidelityResults.every((r) => r.credit === 0.5)).toBe(true);
    expect(scored.identityResults[0]).toMatchObject({ status: 'missed', agreed: 0 });
  });
});

describe('kind-aware batch scoring', () => {
  const fixtures = [
    makeFixture({
      fixtureId: 'fx1',
      entityClusters: [{ kind: 'character', clusterId: 'c', label: 'C' }],
    }),
    makeFixture({
      fixtureId: 'fx2',
      entityClusters: [{ kind: 'character', clusterId: 'c', label: 'C' }],
    }),
  ];
  const result = (kind: 'character' | 'costume') => ({
    modelId: 'm',
    entityLinks: [{ kind, label: 'x', imageIds: ['fx1', 'fx2'] }],
    uncomparedPairs: [],
    bisectCount: 0,
    loadDurationMs: 0,
    inferenceDurationMs: 1,
    rawText: '{}',
  });

  it('links correctly under the wrong kind and charges only the kind check', () => {
    const wrong = scoreBatchCooccurrenceHarvestTrial(result('costume'), fixtures);
    expect(wrong.cooccurrenceF1).toBe(1);
    expect(wrong.falsePositives).toEqual([]);
    expect(wrong.kindMismatches).toEqual([
      { predictedKind: 'costume', groundTruthKind: 'character', imageA: 'fx1', imageB: 'fx2' },
    ]);
    expect(wrong.kindAccuracy).toBe(0);
    expect(wrong.compositeScore).toBe(85);
    expect(checkOf(wrong, 'link-kind-accuracy')?.max).toBe(15);

    const right = scoreBatchCooccurrenceHarvestTrial(result('character'), fixtures);
    expect(right.compositeScore).toBe(100);
  });
});

function auditWithUnits(count: number): HarvestExtractionAuditMetrics {
  const units = Array.from({ length: count }, (_, i) => ({
    unitId: `box:0:${i}`,
    scope: 'box' as const,
    gtIndex: 0,
    predIndex: 0,
    attribute: `attribute ${i}`,
    text: 'a man standing',
    textScope: 'element' as const,
    credit: 1,
    lexical: false,
    status: 'unjudged' as const,
    confidence: null,
    satisfied: false,
  }));
  return {
    fixtureId: 'fx-a',
    batchSize: 1,
    outputKind: 't2i-caption',
    schemaValid: true,
    bboxPrecision: 1,
    bboxRecall: 1,
    bboxF1: 1,
    meanMatchedIoU: 1,
    hallucinatedElementCount: 0,
    spanningSurfaceBoxCount: 0,
    globalPaletteDeltaE: 0,
    ocrCharAccuracy: null,
    sidecarTagF1: null,
    cooccurrenceF1: null,
    d1AgreementRate: null,
    stage0Recall: null,
    bisectCount: 0,
    activeWeightSum: 30,
    loadDurationMs: 0,
    inferenceDurationMs: 1,
    predictedBoxes: [],
    groundTruthBoxes: [],
    stage0Palette: [],
    predictedPalette: [],
    groundTruthPalette: [],
    predictedSidecar: null,
    groundTruthSidecar: null,
    fidelityUnits: units,
    fidelityScore: 0,
    mustMentionStatus: 'reviewed',
  };
}

describe('post-run System 1 pass', () => {
  it('chunks large runs under the route limit and rescoring uses every verdict', async () => {
    const total = MAX_SIDECAR_PAIRS_PER_REQUEST * 2 + 50;
    const trial: EvalTrialRecord = {
      id: 't',
      runId: 'r',
      suiteId: 's',
      caseId: 'c',
      strategyId: 'st',
      modelId: 'm',
      trialIndex: 0,
      seed: 1,
      stimulus: 'ollama-vision',
      status: 'failed',
      schemaValid: true,
      coherencyConflictCount: 0,
      compactChars: 0,
      estimatedTokens: 0,
      durationMs: 0,
      cacheHit: false,
      compositeScore: 0,
      compiledPrompt: '',
      scoreBreakdown: [
        {
          id: 'caption-fidelity',
          label: 'Caption fidelity',
          earned: 0,
          max: 30,
          kind: 'points',
          passed: false,
          reason: '',
        },
      ],
      harvestAudit: auditWithUnits(total),
      completedAt: new Date().toISOString(),
    };
    const sizes: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          pairs: { pairId: string; field: string; predicted: string; groundTruth: string }[];
        };
        sizes.push(body.pairs.length);
        return new Response(
          JSON.stringify({
            modelId: 'd1-omni:2b',
            inferenceDurationMs: 1,
            outcomes: body.pairs.map((p) => ({ ...p, equivalent: true, confidence: 0.95 })),
          }),
        );
      }),
    );
    try {
      const out = await runSemanticSidecarPassForTrials([trial]);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_SIDECAR_PAIRS_PER_REQUEST);
      expect(sizes.reduce((a, b) => a + b, 0)).toBe(total);
      const updated = out.trials[0];
      expect(updated?.harvestAudit?.fidelityScore).toBe(1);
      expect(updated?.scoreBreakdown?.[0]?.earned).toBe(30);
      expect(updated?.compositeScore).toBe(100);
      expect(updated?.status).toBe('passed');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('compare-sidecar route', () => {
  function makeHandler() {
    return createIdeogramRequestHandler({
      ollama: {
        fetchImpl: async (input: RequestInfo | URL) =>
          String(input).endsWith('/v1/systemone')
            ? new Response(JSON.stringify({ answers: { equivalent: { noul: 0.9 } } }))
            : new Response(JSON.stringify({ models: [{ name: 'd1-omni:2b' }] })),
      },
    });
  }

  const post = (handler: ReturnType<typeof makeHandler>, pairs: unknown[]) =>
    handler(
      new Request('http://127.0.0.1:4173/api/vision/compare-sidecar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairs }),
      }),
    );

  it('rejects an oversized request instead of silently truncating it', async () => {
    const pairs = Array.from({ length: MAX_SIDECAR_PAIRS_PER_REQUEST + 1 }, (_, i) => ({
      pairId: `p${i}`,
      field: 'attribute',
      predicted: 'text',
      groundTruth: 'attr',
    }));
    const res = await post(makeHandler(), pairs);
    expect(res?.status).toBe(413);
  });

  it('accepts identity and attribute pairs', async () => {
    const res = await post(makeHandler(), [
      { pairId: 'a', field: 'attribute', predicted: 'a man with a beard', groundTruth: 'beard' },
      { pairId: 'b', field: 'identity', predicted: 'old man', groundTruth: 'elderly man' },
    ]);
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as { outcomes: { pairId: string; equivalent: boolean }[] };
    expect(body.outcomes.map((o) => o.pairId)).toEqual(['a', 'b']);
    expect(body.outcomes.every((o) => o.equivalent)).toBe(true);
  });
});

describe('prompt v2 plumbing', () => {
  it('parses presentation fields on sidecar elements and sends the measured palette as a naming aid', async () => {
    const caption = {
      caption: {
        high_level_description: 'Harbor scene',
        style_description: { photo: 'eye-level 35mm photography' },
        compositional_deconstruction: {
          background: 'calm sea',
          elements: [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'man' }],
        },
      },
      sidecar: {
        characters: [],
        costumes: [],
        locations: [],
        timeOfDay: null,
        season: null,
        composition: null,
        elements: [
          {
            elementIndex: 0,
            kind: 'character',
            identity: 'bearded older man',
            pose: 'standing',
            expression: 'wary',
            gaze: 'at camera',
            action: 'holding a rope',
            relation: 'left of the boat',
          },
        ],
      },
    };
    const bodies: {
      messages?: { content?: string }[];
      format?: {
        properties?: {
          caption?: {
            properties?: {
              compositional_deconstruction?: {
                properties?: {
                  elements?: {
                    items?: { properties?: { bbox?: { type?: string; required?: string[] } } };
                  };
                };
              };
            };
          };
        };
      };
    }[] = [];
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
      promptVersion: 'p2-v2',
      measuredPalette: ['#1E3A5F'],
      allowFallback: false,
    });
    expect(obs.sidecar.elements[0]).toMatchObject({
      kind: 'character',
      identity: 'bearded older man',
      pose: 'standing',
      expression: 'wary',
      gaze: 'at camera',
      action: 'holding a rope',
      relation: 'left of the boat',
    });
    expect(JSON.stringify(bodies[0]?.messages)).toContain('#1E3A5F');
    const bboxSchema =
      bodies[0]?.format?.properties?.caption?.properties?.compositional_deconstruction?.properties
        ?.elements?.items?.properties?.bbox;
    expect(bboxSchema?.type).toBe('object');
    expect(bboxSchema?.required).toEqual(['x_min', 'y_min', 'x_max', 'y_max']);
  });

  it('converts named {x_min, y_min, x_max, y_max} bboxes to Ideogram [y_min, x_min, y_max, x_max] and keeps legacy arrays working', () => {
    const namedRaw = JSON.stringify({
      caption: {
        high_level_description: 'Harbor sign',
        style_description: { photo: 'night exterior photo' },
        compositional_deconstruction: {
          background: 'dark lawn and building',
          elements: [
            {
              type: 'text',
              bbox: { x_min: 738, y_min: 455, x_max: 915, y_max: 565 },
              text: "WIDOW'S BAY TOWN HALL",
              desc: 'painted white wooden signboard',
            },
            {
              type: 'obj',
              bbox: [120, 310, 980, 640],
              desc: 'standing man in a brown blazer',
            },
          ],
        },
      },
      sidecar: emptySidecarMetadata(),
    });
    const classified = classifyCaptionOutput(namedRaw);
    expect(classified.outputKind).toBe('t2i-caption');
    expect(classified.validationErrors).toEqual([]);
    expect(
      classified.captionPayload &&
        'compositional_deconstruction' in classified.captionPayload &&
        classified.captionPayload.compositional_deconstruction?.elements.map((e) => e.bbox),
    ).toEqual([
      [455, 738, 565, 915],
      [120, 310, 980, 640],
    ]);
  });

  it('sends task-specific System 1 state payloads for attribute, identity, and sidecar pairs', async () => {
    const states: Record<string, string>[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { state: Record<string, string> };
      states.push(body.state);
      return new Response(
        JSON.stringify({ answers: { equivalent: { boolean: true, confidence: 0.9 } } }),
        { status: 200 },
      );
    });
    const extractor = new LocalVisionExtractor({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      fetchImpl: fetchMock,
    });
    await extractor.compareSidecarTags({
      pairs: [
        {
          pairId: 'p1',
          field: 'attribute',
          predicted: 'bearded man in a vest',
          groundTruth: 'full grey beard',
        },
        {
          pairId: 'p2',
          field: 'identity',
          predicted: 'bearded man',
          groundTruth: 'older bearded man',
        },
        { pairId: 'p3', field: 'costumes', predicted: 'olive vest', groundTruth: 'utility vest' },
      ],
    });
    expect(states).toContainEqual({
      caption_text: 'bearded man in a vest',
      target_attribute: 'full grey beard',
    });
    expect(states).toContainEqual({
      predicted_subject: 'bearded man',
      ground_truth_subject: 'older bearded man',
    });
    expect(states).toContainEqual({
      field: 'costumes',
      predicted_tag: 'olive vest',
      ground_truth_tag: 'utility vest',
    });
  });

  it('keeps a compare link when the model writes the image label loosely and records evidence', async () => {
    const reply = {
      entityLinks: [
        {
          label: 'bearded man',
          kind: 'character',
          imageLabels: ['img 1', 'IMG_2'],
          evidence: 'same grey beard',
        },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/api/chat')
        ? new Response(
            `${JSON.stringify({ message: { content: JSON.stringify(reply) }, done: true })}\n`,
            { status: 200 },
          )
        : new Response('{}', { status: 404 }),
    );
    const extractor = new LocalVisionExtractor({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      fetchImpl: fetchMock,
    });
    const result = await extractor.compareBatch({
      provider: 'ollama-chat',
      modelId: 'qwen4:latest',
      promptVersion: 'p2-v1',
      allowFallback: false,
      images: [
        { imageId: 'fx1', label: '[IMG_1]', imageBytes: TINY_PNG, mimeType: 'image/png' },
        { imageId: 'fx2', label: '[IMG_2]', imageBytes: TINY_PNG, mimeType: 'image/png' },
      ],
    });
    expect(result.entityLinks).toEqual([
      {
        label: 'bearded man',
        kind: 'character',
        imageIds: ['fx1', 'fx2'],
        evidence: 'same grey beard',
      },
    ]);
  });
});

describe('inspector and rollup models for rubric v3', () => {
  const baseAudit = auditWithUnits(0);

  it('labels optional boxes, carries palette ΔE and identity, and flags draft lists', () => {
    const audit: HarvestExtractionAuditMetrics = {
      ...baseAudit,
      mustMentionStatus: 'draft',
      groundTruthBoxes: [
        { type: 'obj', bbox: [100, 100, 500, 500], desc: 'a', identityName: 'Name' },
        { type: 'obj', bbox: [600, 600, 900, 900], desc: 'b', required: false },
      ],
      predictedBoxes: [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'a' }],
      elementPalettes: [{ gtIndex: 0, predIndex: 0, deltaE: 0.03, score: 0.85 }],
      identityUnits: [
        {
          unitId: 'identity:0',
          gtIndex: 0,
          predIndex: 0,
          predicted: 'a man',
          groundTruth: 'older man',
          lexicalOverlap: 0.5,
          status: 'system1',
          confidence: 0.9,
          agreed: 1,
        },
      ],
      fidelityUnits: auditWithUnits(1).fidelityUnits,
      fidelityScore: 0,
    };
    const boxes = buildInspectorBoxModel(audit);
    expect(boxes.groundTruth.map((b) => [b.state, b.optional])).toEqual([
      ['matched', false],
      ['missed', true],
    ]);
    expect(boxes.groundTruth[0]?.paletteDeltaE).toBe(0.03);
    expect(boxes.groundTruth[0]?.identityName).toBe('Name');
    expect(boxes.groundTruth[0]?.identity?.agreed).toBe(1);
    expect(buildInspectorFidelityModel(audit)?.draft).toBe(true);
    expect(buildInspectorFidelityModel(baseAudit)).toBeNull();
  });

  it('rolls identity, fidelity and kind accuracy up per model', () => {
    const trial = (audit: HarvestExtractionAuditMetrics): EvalTrialRecord => ({
      id: String(Math.random()),
      runId: 'r',
      suiteId: 's',
      caseId: 'c',
      strategyId: 'st',
      modelId: 'm1',
      trialIndex: 0,
      seed: 1,
      stimulus: 'ollama-vision',
      status: 'passed',
      schemaValid: true,
      coherencyConflictCount: 0,
      compactChars: 0,
      estimatedTokens: 0,
      durationMs: 0,
      cacheHit: false,
      compositeScore: 80,
      compiledPrompt: '',
      harvestAudit: audit,
      completedAt: new Date().toISOString(),
    });
    const rows = buildHarvestRollup([
      trial({ ...baseAudit, identityScore: 1, fidelityScore: 0.5 }),
      trial({ ...baseAudit, identityScore: 0.5, fidelityScore: 0.5 }),
      trial({ ...baseAudit, outputKind: 'batch-compare', batchSize: 2, kindAccuracy: 0.5 }),
    ]);
    const single = rows.find((r) => r.task === 'single');
    expect(single?.identityAgreement).toBeCloseTo(0.75, 5);
    expect(single?.captionFidelity).toBeCloseTo(0.5, 5);
    expect(rows.find((r) => r.task === 'compare')?.kindAccuracy).toBe(0.5);
  });
});

describe('dynamic Suite 9 manifest loading', () => {
  it('includes fx-harbor-07 with an OCR assertion in seeded defaults', () => {
    const suite9 = SEEDED_EVAL_SUITES.find((s) => s.id === 'harvest-single-grounding-v1');
    expect(suite9).toBeDefined();
    const fx07 = suite9?.cases.find((c) => c.id === 'harvest-single-fx-harbor-07');
    expect(fx07?.fixtureIds).toEqual(['fx-harbor-07']);
    expect(fx07?.targetAssertions.some((a) => a.includes('OCR'))).toBe(true);
  });

  it('syncs Suite 9 from manifest fixtures while preserving custom strategies on existing cases', () => {
    const customStrategy = {
      id: 'custom-strat',
      label: 'Custom Variant',
      description: 'Added by user',
      stimulus: 'ollama-vision' as const,
      modelId: 'custom-model',
    };
    const withCustom = SEEDED_EVAL_SUITES.map((s) =>
      s.id !== 'harvest-single-grounding-v1'
        ? s
        : {
            ...s,
            cases: s.cases.map((c) =>
              c.id === 'harvest-single-fx-harbor-01'
                ? { ...c, strategies: [...c.strategies, customStrategy] }
                : c,
            ),
          },
    );

    const synced = syncHarvestSuitesWithFixtures(withCustom, [
      { fixtureId: 'fx-harbor-01' },
      { fixtureId: 'fx-ocr-new', hasTextBoxes: true },
    ]);
    const suite9 = synced.find((s) => s.id === 'harvest-single-grounding-v1');
    expect(suite9?.cases.map((c) => c.id)).toEqual([
      'harvest-single-fx-harbor-01',
      'harvest-single-fx-ocr-new',
    ]);
    expect(suite9?.cases[0]?.strategies.some((st) => st.id === 'custom-strat')).toBe(true);
    expect(suite9?.cases[1]?.targetAssertions.some((a) => a.includes('OCR'))).toBe(true);

    // Other suites stay untouched
    expect(synced.find((s) => s.id === 'harvest-batch-cooccurrence-v1')).toEqual(
      withCustom.find((s) => s.id === 'harvest-batch-cooccurrence-v1'),
    );
  });

  it('updates filteredCases dynamically when the store receives manifest fixtures', () => {
    const store = new IdeogramEvalsStore();
    store.setTrackFilter('harvest-extraction');
    store.setSelectedSuite('harvest-single-grounding-v1');
    store.setFixturesResponse({
      manifestVersion: 1,
      fixturesDir: 'evals-fixtures/images',
      fixtures: [
        {
          fixtureId: 'fx-custom-ocr',
          filename: 'fx-custom-ocr.png',
          contentHash: '0'.repeat(64),
          isPlaceholderHash: true,
          normalizedWidth: 1920,
          normalizedHeight: 1080,
          licenseNote: 'test',
          expectedPalette: [],
          groundTruthBoxes: [
            { type: 'text', bbox: [100, 100, 200, 400], desc: 'sign', text: 'OPEN' },
          ],
          groundTruthSidecar: {
            characters: [],
            costumes: [],
            locations: [],
            timeOfDay: null,
            season: null,
            composition: null,
          },
          entityClusters: [],
          availableOnDisk: false,
        },
      ],
    });
    const cases = store.filteredCases.get();
    expect(cases.map((c) => c.fixtureIds)).toEqual([['fx-custom-ocr']]);
    expect(cases[0]?.targetAssertions.some((a) => a.includes('OCR'))).toBe(true);
  });
});
