import { describe, expect, it } from 'vitest';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import {
  applyAndValidateSeedMergePatch,
  buildSeedMergeJsonSchema,
  SeedMergeError,
  type SeedMergeRequest,
  validateSeedMergeRequest,
} from '../../src/server/seed-merge-engine.js';
import {
  applySuggestedBboxAdjustmentsToDraft,
  computeDraftFieldDiffs,
} from '../../src/state/draft-field-diff.js';
import { createBlankStructuredDraft } from '../../src/state/ideogram-presets.js';

function makeSampleDraft() {
  const base = createBlankStructuredDraft();
  return {
    ...base,
    caption: {
      ...base.caption,
      highLevelDescription: 'A lone courier standing on a wooden dock at dusk.',
      styleEnabled: true,
      styleBranch: 'photo' as const,
      photo: '35mm editorial documentary photograph',
      aesthetics: 'natural grain',
      lighting: 'soft dusk twilight',
      colorPalette: ['#243447', '#C87D55'],
      background: 'Calm harbor water and distant hills.',
      elements: [
        {
          id: 'el_courier',
          type: 'obj' as const,
          bboxEnabled: true,
          yMin: '180',
          xMin: '220',
          yMax: '880',
          xMax: '560',
          text: '',
          desc: 'Harbor courier wearing a navy rain jacket.',
          colorPalette: ['#243447'],
        },
        {
          id: 'el_sign',
          type: 'text' as const,
          bboxEnabled: true,
          yMin: '100',
          xMin: '650',
          yMax: '240',
          xMax: '900',
          text: 'PIER 9',
          desc: 'Weathered wooden pier sign reading PIER 9.',
          colorPalette: ['#D4B483'],
        },
      ],
    },
  };
}

describe('Phase 3B seed-merge-engine & draft-field-diff', () => {
  it('validates costume targetElementId strictly against type obj elements', () => {
    const draft = makeSampleDraft();
    expect(() =>
      validateSeedMergeRequest({
        draft,
        seed: { id: 's1', kind: 'costume', name: 'Waxed Coat', descriptor: 'waxed olive coat' },
        mode: 'apply',
      }),
    ).toThrow(SeedMergeError);

    expect(() =>
      validateSeedMergeRequest({
        draft,
        seed: { id: 's1', kind: 'costume', name: 'Waxed Coat', descriptor: 'waxed olive coat' },
        mode: 'apply',
        targetElementId: 'el_sign',
      }),
    ).toThrow(SeedMergeError);

    const ok = validateSeedMergeRequest({
      draft,
      seed: { id: 's1', kind: 'costume', name: 'Waxed Coat', descriptor: 'waxed olive coat' },
      mode: 'apply',
      targetElementId: 'el_courier',
    });
    expect(ok.targetElementId).toBe('el_courier');
  });

  it('rejects out-of-scope keys with HTTP 422 disallowed_field', () => {
    const request: SeedMergeRequest = {
      draft: makeSampleDraft(),
      seed: { id: 's2', kind: 'costume', name: 'Coat', descriptor: 'red wool coat' },
      mode: 'apply',
      targetElementId: 'el_courier',
    };
    let caught: unknown;
    try {
      applyAndValidateSeedMergePatch(request, JSON.stringify({ background: 'snowy alley' }));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SeedMergeError);
    expect((caught as SeedMergeError).statusCode).toBe(422);
    expect((caught as SeedMergeError).rejectReason).toBe('disallowed_field:background');
  });

  it('rejects costume patches targeting a non-target element', () => {
    const request: SeedMergeRequest = {
      draft: makeSampleDraft(),
      seed: { id: 's2', kind: 'costume', name: 'Coat', descriptor: 'red wool coat' },
      mode: 'apply',
      targetElementId: 'el_courier',
    };
    expect(() =>
      applyAndValidateSeedMergePatch(
        request,
        JSON.stringify({
          elementPatches: [{ elementId: 'el_sign', desc: 'changed sign' }],
        }),
      ),
    ).toThrow(/disallowed|targetElementId/);
  });

  it('enforces element color_palette max of 5 and preserves immutable bboxes on composition', () => {
    const costumeReq: SeedMergeRequest = {
      draft: makeSampleDraft(),
      seed: { id: 's3', kind: 'costume', name: 'Coat', descriptor: 'bold striped coat' },
      mode: 'apply',
      targetElementId: 'el_courier',
    };
    expect(() =>
      applyAndValidateSeedMergePatch(
        costumeReq,
        JSON.stringify({
          elementPatches: [
            {
              elementId: 'el_courier',
              desc: 'Harbor courier in bold striped coat.',
              colorPalette: ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666'],
            },
          ],
        }),
      ),
    ).toThrow(/exceeds maximum of 5/);

    const compReq: SeedMergeRequest = {
      draft: makeSampleDraft(),
      seed: {
        id: 's4',
        kind: 'composition',
        name: 'Left Thirds',
        descriptor: 'rule of thirds hero left',
      },
      mode: 'apply',
      allowBboxSuggestions: true,
    };
    const res = applyAndValidateSeedMergePatch(
      compReq,
      JSON.stringify({
        highLevelDescription: 'Wide rule-of-thirds composition placing the courier on the left.',
        suggestedBboxAdjustments: [
          { elementId: 'el_courier', bbox: [160, 120, 890, 440], reason: 'Align left third' },
          // Valid: text element may reposition bbox while keeping text copy verbatim.
          { elementId: 'el_sign', bbox: [100, 600, 240, 900], reason: 'Balance sign placement' },
          // Invalid: unknown element ID — must be dropped silently.
          { elementId: 'el_missing', bbox: [100, 100, 200, 200], reason: 'Missing element' },
          // Invalid: out of range — must be dropped silently.
          { elementId: 'el_courier', bbox: [-5, 10, 500, 1200], reason: 'Bad bounds' },
        ],
      }),
    );

    // Default draft keeps all bboxes strictly immutable until the user opts in.
    expect(res.mergedDraft.caption.elements[0]?.xMin).toBe('220');
    expect(res.mergedDraft.caption.elements[1]?.xMin).toBe('650');
    expect(res.suggestedBboxAdjustments).toHaveLength(2);
    expect(res.suggestedBboxAdjustments?.map((s) => s.elementId)).toEqual([
      'el_courier',
      'el_sign',
    ]);

    // Opt-in application updates both obj and text bboxes while preserving verbatim text copy.
    const optedIn = applySuggestedBboxAdjustmentsToDraft(
      res.mergedDraft,
      res.suggestedBboxAdjustments ?? [],
    );
    expect(optedIn.caption.elements[0]?.xMin).toBe('120');
    expect(optedIn.caption.elements[1]?.xMin).toBe('600');
    expect(optedIn.caption.elements[1]?.text).toBe('PIER 9');

    // JSON schema includes suggestedBboxAdjustments only when opted in.
    const schemaNoBbox = buildSeedMergeJsonSchema('composition', false) as {
      properties: Record<string, unknown>;
    };
    const schemaWithBbox = buildSeedMergeJsonSchema('composition', true) as {
      properties: Record<string, unknown>;
    };
    expect(schemaNoBbox.properties.suggestedBboxAdjustments).toBeUndefined();
    expect(schemaWithBbox.properties.suggestedBboxAdjustments).toBeDefined();
  });

  it('computes ID-keyed diffs covering reordered elements, bbox, colorPalette, and styleBranch', () => {
    const before = makeSampleDraft();
    const after = {
      ...before,
      caption: {
        ...before.caption,
        styleBranch: 'art_style' as const,
        colorPalette: ['#001122', '#FFAA00'],
        elements: [
          // Swapped order — must still match by element.id!
          before.caption.elements[1]!,
          {
            ...before.caption.elements[0]!,
            desc: 'Harbor courier wearing a red waxed coat.',
            colorPalette: ['#AA2222'],
            xMin: '180',
          },
        ],
      },
    };
    const diffs = computeDraftFieldDiffs(before, after, [
      { elementId: 'el_courier', bbox: [150, 150, 880, 480], reason: 'Left-third framing' },
    ]);
    expect(diffs.some((d) => d.field === 'style_description.branch')).toBe(true);
    expect(diffs.some((d) => d.field === 'style_description.color_palette')).toBe(true);
    expect(diffs.some((d) => d.field === 'elements[el_courier].desc')).toBe(true);
    expect(diffs.some((d) => d.field === 'elements[el_courier].color_palette')).toBe(true);
    expect(diffs.some((d) => d.field === 'elements[el_courier].bbox')).toBe(true);
    expect(diffs.some((d) => d.field === 'elements[el_courier].bbox (suggested)')).toBe(true);
    expect(diffs.some((d) => d.field.startsWith('elements[el_sign]'))).toBe(false);
  });

  it('enforces 403 cross-site guard, 413 body cap, and allowFallback: false 503 on POST /api/ollama/merge-seed', async () => {
    const handler = createIdeogramRequestHandler({
      ollama: {
        baseUrl: 'http://127.0.0.1:1',
        fetchImpl: async () => {
          throw new Error('offline');
        },
      },
    });

    const crossSiteRes = await handler(
      new Request('http://127.0.0.1:4321/api/ollama/merge-seed', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'cross-site',
          Origin: 'https://evil.example',
        },
        body: '{}',
      }),
    );
    expect(crossSiteRes.status).toBe(403);

    const oversizedBody = JSON.stringify({ pad: 'x'.repeat(130 * 1024) });
    const tooLargeRes = await handler(
      new Request('http://127.0.0.1:4321/api/ollama/merge-seed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: oversizedBody,
      }),
    );
    expect(tooLargeRes.status).toBe(413);

    const offlineRes = await handler(
      new Request('http://127.0.0.1:4321/api/ollama/merge-seed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draft: makeSampleDraft(),
          seed: {
            id: 'loc_1',
            kind: 'location',
            name: 'Foggy Pier',
            descriptor: 'foggy iron pier',
          },
          mode: 'apply',
        }),
      }),
    );
    expect(offlineRes.status).toBe(503);
    const offlineJson = (await offlineRes.json()) as { rejectReason?: string };
    expect(offlineJson.rejectReason).toBe('ollama_unreachable');
  });

  it('handles async-iterable Ollama stream bodies without getReader() on POST /api/ollama/merge-seed', async () => {
    const encoder = new TextEncoder();
    const lines = [
      JSON.stringify({
        model: 'qwen4:latest',
        message: {
          content: JSON.stringify({
            highLevelDescription: 'A harbor courier stands on a foggy iron pier.',
          }),
        },
      }),
      JSON.stringify({
        model: 'qwen4:latest',
        done: true,
        load_duration: 1_000_000,
        eval_duration: 5_000_000,
        prompt_eval_count: 120,
        eval_count: 24,
      }),
    ];
    const ndjson = `${lines.join('\n')}\n`;

    const handler = createIdeogramRequestHandler({
      ollama: {
        baseUrl: 'http://127.0.0.1:11434',
        fetchImpl: async (input) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url.endsWith('/api/tags')) {
            return new Response(JSON.stringify({ models: [{ name: 'qwen4:latest' }] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            body: {
              async *[Symbol.asyncIterator]() {
                yield encoder.encode(ndjson.slice(0, 40));
                yield encoder.encode(ndjson.slice(40));
              },
            },
            text: async () => ndjson,
          } as unknown as Response;
        },
      },
    });

    const res = await handler(
      new Request('http://127.0.0.1:4321/api/ollama/merge-seed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draft: makeSampleDraft(),
          seed: {
            id: 'loc_stream',
            kind: 'location',
            name: 'Foggy Iron Pier',
            descriptor: 'riveted foggy iron pier',
          },
          mode: 'apply',
        }),
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      mergedDraft: { caption: { highLevelDescription: string } };
      telemetry: { promptTokens: number; completionTokens: number };
    };
    expect(json.mergedDraft.caption.highLevelDescription).toBe(
      'A harbor courier stands on a foggy iron pier.',
    );
    expect(json.telemetry.promptTokens).toBe(120);
    expect(json.telemetry.completionTokens).toBe(24);
  });
});
