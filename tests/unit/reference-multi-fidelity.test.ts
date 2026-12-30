import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MultiRefManifest } from '../../src/schema/harvest-types.js';
import {
  buildMultiRefExpandSystemPrompt,
  expandMultiReferencePromptWithQwen,
} from '../../src/server/reference-prompt-expander.js';
import type { EvalTrialRecord } from '../../src/state/eval-metrics.js';
import {
  attachMultiRefLiftAcrossTrials,
  MULTI_REF_ARMS,
  MULTI_REF_SCORE_WEIGHTS,
  MULTI_REF_SUITE_ID,
  scoreMultiRefTrial,
  validateMultiRefManifest,
} from '../../src/state/reference-multi-fidelity-eval-suite.js';

function loadRepoManifest(): MultiRefManifest {
  const path = join(
    process.cwd(),
    'evals-fixtures',
    'manifests',
    'harvest-phase4b-multi-reference-manifest.json',
  );
  return JSON.parse(readFileSync(path, 'utf8')) as MultiRefManifest;
}

describe('reference-multi-fidelity-v1 suite spec & scoring', () => {
  it('defines exactly 3 arms (no-ref, raw-bbox-qwen, cutout-qwen)', () => {
    expect(MULTI_REF_SUITE_ID).toBe('reference-multi-fidelity-v1');
    expect(MULTI_REF_ARMS.map((a) => a.id)).toEqual([
      'no-ref',
      'raw-bbox-qwen',
      'cutout-qwen',
    ]);
  });

  it('has declarative weight tables summing to exactly 100 for both binding modes', () => {
    for (const mode of ['same-subject', 'cross-subject'] as const) {
      const sum = MULTI_REF_SCORE_WEIGHTS[mode].reduce((acc, entry) => acc + entry.weight, 0);
      expect(sum).toBe(100);
    }
  });

  it('validates the repo harvest-phase4b-multi-reference-manifest.json with zero issues', () => {
    const manifest = loadRepoManifest();
    expect(manifest.manifestKind).toBe('reference-multi-fidelity-v1');
    expect(manifest.cases.length).toBe(4);
    expect(validateMultiRefManifest(manifest.cases)).toEqual([]);
  });

  it('flags non-disjoint fixtureId/contentHash pairs during manifest validation', () => {
    const manifest = loadRepoManifest();
    const first = manifest.cases[0]!;
    const broken = {
      ...first,
      slots: [
        first.slots[0]!,
        {
          ...first.slots[1]!,
          fixtureId: first.slots[0]!.fixtureId,
          contentHash: first.slots[0]!.contentHash,
        },
      ],
    };
    const issues = validateMultiRefManifest([broken]);
    expect(issues.length).toBeGreaterThanOrEqual(1);
    expect(issues.some((i) => i.message.includes('disjoint fixtureIds'))).toBe(true);
  });

  it('inverts bleed noul scores (0 bleed = full points, 1 bleed = 0 points)', () => {
    const clean = scoreMultiRefTrial('cross-subject', {
      promptBoundImage1: 1,
      promptBoundImage2: 1,
      promptDisambiguatedSlots: 1,
      characterIdentity: 1,
      garmentFidelity: 1,
      costumeBleedOntoChar: 0,
      charFaceBleedOntoCostumeWearer: 0,
      wearerFaceBleed: 0,
      backgroundBleed: 0,
      framingBleed: 0,
      layoutLeakage: 0,
    });
    expect(clean.compositeScore).toBe(100);
    expect(clean.passed).toBe(true);

    const leaky = scoreMultiRefTrial('cross-subject', {
      promptBoundImage1: 1,
      promptBoundImage2: 1,
      promptDisambiguatedSlots: 1,
      characterIdentity: 1,
      garmentFidelity: 1,
      costumeBleedOntoChar: 1,
      charFaceBleedOntoCostumeWearer: 1,
      wearerFaceBleed: 1,
      backgroundBleed: 1,
      framingBleed: 1,
      layoutLeakage: 1,
    });
    expect(leaky.compositeScore).toBe(45);
    expect(leaky.passed).toBe(false);
  });

  it('computes bindingLiftVsNoRef relative to matching no-ref control trial', () => {
    const mkTrial = (
      id: string,
      armId: 'no-ref' | 'raw-bbox-qwen',
      charId: number,
      garment: number,
    ): EvalTrialRecord => ({
      id,
      runId: 'run_1',
      suiteId: MULTI_REF_SUITE_ID,
      caseId: 'c1',
      strategyId: armId,
      trialIndex: 0,
      seed: 1001,
      stimulus: armId === 'no-ref' ? 'static-json' : 'ollama-qwen4',
      status: 'passed',
      schemaValid: true,
      coherencyConflictCount: 0,
      compactChars: 100,
      estimatedTokens: 30,
      durationMs: 10,
      cacheHit: false,
      compositeScore: 80,
      compiledPrompt: '{}',
      completedAt: new Date().toISOString(),
      multiRefAudit: {
        caseId: 'c1',
        bindingMode: 'same-subject',
        armId,
        workflowKind: armId === 'no-ref' ? 'T2I' : 'ReferenceMultiLatent',
        referenceImageCount: armId === 'no-ref' ? 0 : 2,
        slots: [],
        inputPromptJson: '{}',
        scores: { characterIdentity: charId, garmentFidelity: garment },
      },
    });

    const out = attachMultiRefLiftAcrossTrials([
      mkTrial('t0', 'no-ref', 0.4, 0.4),
      mkTrial('t1', 'raw-bbox-qwen', 0.9, 0.8),
    ]);
    expect(out[0]?.multiRefAudit?.bindingLiftVsNoRef).toBe(0);
    expect(out[1]?.multiRefAudit?.bindingLiftVsNoRef).toBe(0.45);
  });
});

describe('multi-reference Qwen prompt expander', () => {
  it('enforces cross-subject disambiguation in system prompt', () => {
    const prompt = buildMultiRefExpandSystemPrompt({
      bindingMode: 'cross-subject',
      bindings: [
        {
          slotIndex: 1,
          role: 'character',
          entityLabel: 'bearded older man',
          targetElementId: 'el_0',
          referenceMode: 'cutout',
          backdropHex: '#808080',
        },
        {
          slotIndex: 2,
          role: 'costume',
          entityLabel: 'navy daisy top',
          targetElementId: 'el_1',
          referenceMode: 'cutout',
          backdropHex: '#808080',
        },
      ],
    });
    expect(prompt).toContain('Cross-subject separation rule');
    expect(prompt).toContain('#808080');
    expect(prompt).toContain('image 1 -> "el_0"');
    expect(prompt).toContain('image 2 -> "el_1"');
  });

  it('expands a cross-subject prompt while preserving strict Ideogram key order', async () => {
    const manifest = loadRepoManifest();
    const crossCase = manifest.cases.find((c) => c.bindingMode === 'cross-subject')!;
    const parsed = JSON.parse(crossCase.targetPrompt) as {
      compositional_deconstruction: { elements: { desc: string }[] };
    };
    expect(parsed.compositional_deconstruction.elements.length).toBe(2);

    const fakeFetch: typeof fetch = async () => {
      const llmJson = JSON.stringify({
        highLevelDescription:
          'Wide 35mm photograph of the bearded older man from image 1 standing left beside a young blonde woman wearing the navy daisy top from image 2 in a snowy alpine village plaza.',
        elementPatches: [
          {
            elementId: 'el-1',
            desc: 'Bearded older man matching image 1 identity only, standing left in a plain cream turtleneck sweater, ignoring the source hallway background.',
          },
          {
            elementId: 'el-2',
            desc: 'Young blonde woman standing right wearing the exact dark navy knit daisy top from image 2, ignoring the original wearer face and study background.',
          },
        ],
      });
      const ndjson = `${JSON.stringify({ model: 'qwen4:latest', message: { content: llmJson } })}\n`;
      return new Response(ndjson, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson' },
      });
    };

    const res = await expandMultiReferencePromptWithQwen(
      {
        inputPromptJson: crossCase.targetPrompt,
        bindingMode: crossCase.bindingMode,
        references: crossCase.slots.map((s) => ({
          slotIndex: s.slotIndex,
          role: s.role,
          entityLabel: s.entityLabel,
          targetElementIndex: s.targetElementIndex,
          referenceMode: 'raw-bbox',
          sourceSettingSummary: s.sourceSettingSummary,
        })),
        targetSettingSummary: crossCase.targetSettingSummary,
      },
      {
        baseUrl: 'http://127.0.0.1:11434',
        normalizeModel: 'qwen4:latest',
        fetchImpl: fakeFetch,
      },
    );

    const out = JSON.parse(res.expandedPromptJson) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual([
      'high_level_description',
      'style_description',
      'compositional_deconstruction',
    ]);
    expect(res.compactChars).toBeLessThanOrEqual(6200);
    expect(res.patchedElements.length).toBe(2);
    expect(res.expandedPromptJson).toContain('image 1');
    expect(res.expandedPromptJson).toContain('image 2');
  });
});
