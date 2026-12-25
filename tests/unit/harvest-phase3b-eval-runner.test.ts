import { describe, expect, it } from 'vitest';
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
