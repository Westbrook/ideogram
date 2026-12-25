import { describe, expect, it } from 'vitest';
import { OllamaClient } from '../../src/server/ollama-client.js';
import {
  DEFAULT_EVAL_SUCCESS_CRITERIA,
  SEEDED_EVAL_SUITES,
  summarizeEvalTrials,
} from '../../src/state/eval-metrics.js';
import { runSeedMergeEvalSuite } from '../../src/state/seed-merge-eval-runner.js';
import {
  SEED_MERGE_EVAL_FIXTURES,
  SEED_MERGE_SUITE_ID,
  scoreSeedMergeTrial,
} from '../../src/state/seed-merge-eval-suite.js';

const BASE_CONFIG = {
  presetId: 'smoke' as const,
  trialsN: 1,
  targetK: 1,
  seedPolicy: 'canonical-bank' as const,
  batchMode: 'preflight-only' as const,
  megapixelTier: '1mp' as const,
  criteria: DEFAULT_EVAL_SUCCESS_CRITERIA,
};

describe('Harvest Phase 3B seed-merge eval suite & runner', () => {
  it('registers seed-modifier-merge-v1 with apply and replace fixtures across all 5 LLM-merge kinds', () => {
    const suite = SEEDED_EVAL_SUITES.find((s) => s.id === SEED_MERGE_SUITE_ID);
    expect(suite).toBeDefined();
    expect(suite?.trackKind).toBe('seed-merge');
    expect(suite?.cases.length).toBe(5);

    const kinds = new Set(SEED_MERGE_EVAL_FIXTURES.map((f) => f.seed.kind));
    expect(kinds).toEqual(new Set(['location', 'time_of_day', 'season', 'composition', 'costume']));
    for (const kind of kinds) {
      const modes = new Set(
        SEED_MERGE_EVAL_FIXTURES.filter((f) => f.seed.kind === kind).map((f) => f.mode),
      );
      expect(modes).toEqual(new Set(['apply', 'replace']));
    }
  });

  it('scores cue adoption, stale-cue removal, and non-target immutability deterministically', () => {
    const locReplace = SEED_MERGE_EVAL_FIXTURES.find((f) => f.id === 'sm-location-replace')!;
    const goodDraft = structuredClone(locReplace.baseDraft);
    const updatedGood = {
      ...goodDraft,
      caption: {
        ...goodDraft.caption,
        highLevelDescription:
          'A weathered harbor captain holding a brass lantern stands on a wet red-brick wharf beside a whitewashed lighthouse and a PIER 4 signboard.',
        background: 'Rain-slick cobblestone wharf and brick buildings beside a lighthouse.',
      },
    };
    const goodScore = scoreSeedMergeTrial(locReplace, updatedGood);
    expect(goodScore.passed).toBe(true);
    expect(goodScore.schemaValid).toBe(true);
    expect(goodScore.nonTargetImmutable).toBe(true);
    expect(goodScore.compositeScore).toBe(100);

    // Mutate verbatim text element -> must fail immutability
    const badText = {
      ...updatedGood,
      caption: {
        ...updatedGood.caption,
        elements: updatedGood.caption.elements.map((el) =>
          el.id === 'el_sign' ? { ...el, text: 'PIER 99' } : el,
        ),
      },
    };
    const badScore = scoreSeedMergeTrial(locReplace, badText);
    expect(badScore.passed).toBe(false);
    expect(badScore.nonTargetImmutable).toBe(false);

    // Leave forbidden stale cue behind -> must fail replace check
    const staleCue = {
      ...updatedGood,
      caption: {
        ...updatedGood.caption,
        background: 'Sunlit coastal wooden fishing pier and brick wharf by a lighthouse.',
      },
    };
    const staleScore = scoreSeedMergeTrial(locReplace, staleCue);
    expect(staleScore.passed).toBe(false);
  });

  it('calls only POST /api/ollama/merge-seed (zero ComfyUI calls) and records infra_error / schema_reject without falling back', async () => {
    const calledUrls: string[] = [];
    const locSuite = SEEDED_EVAL_SUITES.find((s) => s.id === SEED_MERGE_SUITE_ID)!;
    const onlyLocationSuite = {
      ...locSuite,
      cases: locSuite.cases.filter((c) => c.id === 'sm-location'),
    };

    let callIdx = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(JSON.stringify({ error: 'Ollama offline' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ error: 'Invalid patch', rejectReason: 'disallowed_field' }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const run = await runSeedMergeEvalSuite({
      runId: 'run_test_sm_1',
      suites: [onlyLocationSuite],
      allSuites: SEEDED_EVAL_SUITES,
      config: BASE_CONFIG,
      fetchImpl: mockFetch,
    });

    expect(calledUrls).toEqual(['/api/ollama/merge-seed', '/api/ollama/merge-seed']);
    expect(run.trackKind).toBe('seed-merge');
    expect(run.trials.map((t) => t.status)).toEqual(['infra_error', 'schema_reject']);
    expect(run.trials.every((t) => t.compiledPrompt === '')).toBe(true);
    expect(run.trials.every((t) => Boolean(t.beforePrompt?.includes('PIER 4')))).toBe(true);

    // infra_error MUST be segregated from trialsN denominator while schema_reject counts as failed
    const summary = run.summaries[0]!;
    expect(summary.trialsN).toBe(1);
    expect(summary.passedC).toBe(0);
    expect(summary.infraErrorCount).toBe(1);
    expect(summary.schemaRejectCount).toBe(1);
  });

  it('batches System 1 (d1-omni:2b) judge calls after all merges and blends output + critique scores', async () => {
    const calledUrls: string[] = [];
    const locSuite = SEEDED_EVAL_SUITES.find((s) => s.id === SEED_MERGE_SUITE_ID)!;
    const onlyLocationSuite = {
      ...locSuite,
      cases: locSuite.cases.filter((c) => c.id === 'sm-location'),
    };
    const applyFixture = SEED_MERGE_EVAL_FIXTURES.find((f) => f.id === 'sm-location-apply')!;
    const replaceFixture = SEED_MERGE_EVAL_FIXTURES.find((f) => f.id === 'sm-location-replace')!;

    const goodApplyDraft = {
      ...applyFixture.baseDraft,
      caption: {
        ...applyFixture.baseDraft.caption,
        highLevelDescription:
          'A weathered harbor captain holding a brass lantern stands on a riveted rusted iron pier wrapped in dense harbor fog beside a PIER 4 signboard.',
        background: 'Riveted iron pier slick with sea spray and coiled dock lines in thick fog.',
      },
    };

    const goodReplaceDraft = {
      ...replaceFixture.baseDraft,
      caption: {
        ...replaceFixture.baseDraft.caption,
        highLevelDescription:
          'A weathered harbor captain holding a brass lantern stands on a wet red-brick wharf beside a whitewashed lighthouse and a PIER 4 signboard.',
        background: 'Rain-slick cobblestone wharf and brick buildings beside a lighthouse.',
      },
    };

    let mergeIdx = 0;
    let judgeIdx = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      if (url === '/api/ollama/merge-seed') {
        mergeIdx += 1;
        const mergedDraft = mergeIdx === 1 ? goodApplyDraft : goodReplaceDraft;
        return new Response(
          JSON.stringify({
            mergedDraft,
            patch: { highLevelDescription: mergedDraft.caption.highLevelDescription },
            telemetry: {
              requestId: `req_${mergeIdx}`,
              model: 'qwen4:latest',
              ollamaLoadMs: 10,
              ollamaEvalMs: 250,
              promptTokens: 320,
              completionTokens: 90,
              patchedFields: ['highLevelDescription', 'background'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      judgeIdx += 1;
      // Trial 1 gets strong d1-omni scores (-> passed); Trial 2 gets weak d1-omni scores (-> failed despite deterministic cues!)
      const scores =
        judgeIdx === 1
          ? {
              seed_applied_descriptions: 0.92,
              seed_applied_elements: 0.88,
              seed_applied_bboxes: 0.95,
              seed_prompting_applied: 0.9,
              seed_prompting_quality: 0.86,
              seed_prompting_alterations: 0.22,
              seed_prompting_alterations_descriptions: 0.18,
              seed_prompting_alterations_bboxes: 0.12,
            }
          : {
              seed_applied_descriptions: 0.35,
              seed_applied_elements: 0.4,
              seed_applied_bboxes: 0.9,
              seed_prompting_applied: 0.3,
              seed_prompting_quality: 0.6,
              seed_prompting_alterations: 0.72,
              seed_prompting_alterations_descriptions: 0.81,
              seed_prompting_alterations_bboxes: 0.15,
            };
      return new Response(
        JSON.stringify({
          available: true,
          model: 'd1-omni:2b',
          scores,
          durationMs: 180,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const run = await runSeedMergeEvalSuite({
      runId: 'run_test_sm_s1',
      suites: [onlyLocationSuite],
      allSuites: SEEDED_EVAL_SUITES,
      config: BASE_CONFIG,
      fetchImpl: mockFetch,
    });

    // Strict two-phase batching: both merge-seed calls finish BEFORE any judge-seed-merge call.
    expect(calledUrls).toEqual([
      '/api/ollama/merge-seed',
      '/api/ollama/merge-seed',
      '/api/ollama/judge-seed-merge',
      '/api/ollama/judge-seed-merge',
    ]);
    expect(run.modelLabel).toContain('d1-omni:2b');

    const [t1, t2] = run.trials;
    expect(t1?.status).toBe('passed');
    expect(t1?.compositeScore).toBeGreaterThanOrEqual(85);
    expect(t1?.scoreBreakdown?.filter((c) => c.kind === 'gate').length).toBe(3);
    expect(t1?.scoreBreakdown?.filter((c) => c.kind === 'info').length).toBe(4);
    expect(t1?.scoreBreakdown?.some((c) => c.id === 's1_seed_applied_descriptions')).toBe(true);
    expect(t1?.scoreBreakdown?.some((c) => c.id === 's1_seed_prompting_alterations')).toBe(true);

    // Low System 1 output scores fail the trial even though deterministic cues matched 100%.
    expect(t2?.status).toBe('failed');
    expect(t2?.compositeScore).toBeLessThan(75);
  });

  it('gracefully preserves deterministic score and short-circuits when System 1 judge is unavailable', async () => {
    const calledUrls: string[] = [];
    const locSuite = SEEDED_EVAL_SUITES.find((s) => s.id === SEED_MERGE_SUITE_ID)!;
    const onlyLocationSuite = {
      ...locSuite,
      cases: locSuite.cases.filter((c) => c.id === 'sm-location'),
    };
    const applyFixture = SEED_MERGE_EVAL_FIXTURES.find((f) => f.id === 'sm-location-apply')!;
    const goodApplyDraft = {
      ...applyFixture.baseDraft,
      caption: {
        ...applyFixture.baseDraft.caption,
        highLevelDescription:
          'A weathered harbor captain holding a brass lantern stands on a riveted rusted iron pier wrapped in dense harbor fog beside a PIER 4 signboard.',
        background: 'Riveted iron pier slick with sea spray and coiled dock lines in thick fog.',
      },
    };

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      if (url === '/api/ollama/merge-seed') {
        return new Response(
          JSON.stringify({
            mergedDraft: goodApplyDraft,
            patch: {},
            telemetry: {
              requestId: 'req_offline',
              model: 'qwen4:latest',
              ollamaLoadMs: 5,
              ollamaEvalMs: 120,
              promptTokens: 200,
              completionTokens: 50,
              patchedFields: ['background'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          available: false,
          model: 'd1-omni:2b',
          scores: {},
          durationMs: 15,
          note: 'System 1 model d1-omni:2b is not installed.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const run = await runSeedMergeEvalSuite({
      runId: 'run_test_sm_offline',
      suites: [onlyLocationSuite],
      allSuites: SEEDED_EVAL_SUITES,
      config: BASE_CONFIG,
      fetchImpl: mockFetch,
    });

    // Only 1 judge call attempted before short-circuiting the remaining candidate.
    expect(calledUrls).toEqual([
      '/api/ollama/merge-seed',
      '/api/ollama/merge-seed',
      '/api/ollama/judge-seed-merge',
    ]);
    expect(run.trials[0]?.status).toBe('passed');
    expect(run.trials[0]?.compositeScore).toBe(100);
    expect(run.trials[0]?.scoreBreakdown?.some((c) => c.id === 's1_unavailable')).toBe(true);
    expect(run.trials[1]?.scoreBreakdown?.some((c) => c.id === 's1_unavailable')).toBe(true);
  });

  it('OllamaClient.judgeSeedMerge calls /v1/systemone twice (output + critique) and clamps noul scores', async () => {
    const systemOnePayloads: Record<string, unknown>[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({ models: [{ name: 'qwen4:latest' }, { name: 'd1-omni:2b' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/systemone')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        systemOnePayloads.push(body);
        if (systemOnePayloads.length === 1) {
          return new Response(
            JSON.stringify({
              model: 'd1-omni:2b',
              answers: {
                seed_applied_descriptions: { noul: 1.05 },
                seed_applied_elements: { noul: 0.82 },
                seed_applied_bboxes: { noul: 0.94 },
                seed_prompting_applied: { noul: 0.89 },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            model: 'd1-omni:2b',
            answers: {
              seed_prompting_quality: { noul: 0.91 },
              seed_prompting_alterations: { noul: 0.2 },
              seed_prompting_alterations_descriptions: { noul: -0.1 },
              seed_prompting_alterations_bboxes: { noul: 0.15 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new OllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl: mockFetch });
    const fixture = SEED_MERGE_EVAL_FIXTURES[0]!;
    const lockedResult = await client.judgeSeedMerge({
      seed: fixture.seed,
      mode: fixture.mode,
      allowBboxSuggestions: false,
      inputPrompt: '{"high_level_description":"before"}',
      outputPrompt: '{"high_level_description":"after"}',
    });

    expect(lockedResult.available).toBe(true);
    expect(lockedResult.model).toBe('d1-omni:2b');
    expect(systemOnePayloads.length).toBe(2);
    expect(
      (systemOnePayloads[0]?.questions as Record<string, unknown>)?.seed_applied_bboxes,
    ).toBeUndefined();
    expect(lockedResult.scores.seed_applied_descriptions).toBe(1);
    expect(lockedResult.scores.seed_applied_elements).toBe(0.82);
    expect(lockedResult.scores.seed_applied_bboxes).toBeUndefined();
    expect(lockedResult.scores.seed_prompting_alterations_descriptions).toBe(0);
    expect(lockedResult.scores.seed_prompting_quality).toBe(0.91);

    // When allowBboxSuggestions is true, pass compact before_bboxes/after_bboxes and ask seed_applied_bboxes.
    systemOnePayloads.length = 0;
    const unlockedResult = await client.judgeSeedMerge({
      seed: fixture.seed,
      mode: fixture.mode,
      allowBboxSuggestions: true,
      inputPrompt: JSON.stringify({
        compositional_deconstruction: {
          elements: [{ type: 'obj', bbox: [180, 240, 900, 620] }],
        },
      }),
      outputPrompt: JSON.stringify({
        compositional_deconstruction: {
          elements: [{ type: 'obj', bbox: [180, 120, 900, 440] }],
        },
      }),
    });
    expect(unlockedResult.available).toBe(true);
    expect(unlockedResult.scores.seed_applied_bboxes).toBe(0.94);
    expect(
      (systemOnePayloads[0]?.questions as Record<string, unknown>)?.seed_applied_bboxes,
    ).toBeDefined();
    expect((systemOnePayloads[0]?.state as Record<string, unknown>)?.before_bboxes).toEqual([
      'obj: [180,240,900,620]',
    ]);
    expect((systemOnePayloads[0]?.state as Record<string, unknown>)?.after_bboxes).toEqual([
      'obj: [180,120,900,440]',
    ]);
  });

  it('segregates all-infra_error runs with neutral verdict instead of marking them as loser', () => {
    const summary = summarizeEvalTrials(
      [
        {
          id: 't1',
          runId: 'r1',
          suiteId: SEED_MERGE_SUITE_ID,
          caseId: 'sm-location',
          strategyId: 'qwen4-seed-merge',
          trialIndex: 0,
          seed: 0,
          stimulus: 'ollama-qwen4',
          status: 'infra_error',
          schemaValid: false,
          coherencyConflictCount: 0,
          compactChars: 0,
          estimatedTokens: 0,
          durationMs: 12,
          cacheHit: false,
          compositeScore: 0,
          compiledPrompt: '',
          error: 'Ollama offline',
          completedAt: new Date().toISOString(),
        },
      ],
      1,
      SEEDED_EVAL_SUITES,
    );
    expect(summary[0]?.trialsN).toBe(0);
    expect(summary[0]?.infraErrorCount).toBe(1);
    expect(summary[0]?.verdict).toBe('neutral');
  });
});
