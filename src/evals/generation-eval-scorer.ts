/**
 * Isomorphic planner and scorer for Suites 1–8 (`generation` track).
 *
 * Zero DOM, `node:*`, `Signal`, or `fetch` dependencies so both browser previews
 * and the local Node `EvalJobOrchestrator` compute identical scores and deterministic seeds.
 */
import {
  CANONICAL_SEED_BANK,
  DEFAULT_EVAL_SUCCESS_CRITERIA,
  type EvalCaseSpec,
  type EvalRunConfig,
  type EvalScoreCheck,
  type EvalStrategySpec,
  type EvalSuccessCriteria,
  type EvalSuiteSpec,
  type EvalTrialRecord,
} from '../state/eval-metrics.js';

export interface GenerationWorkItem {
  readonly trialId: string;
  readonly trialKey: string;
  readonly suite: EvalSuiteSpec;
  readonly testCase: EvalCaseSpec;
  readonly strategy: EvalStrategySpec;
  readonly trialIndex: number;
  readonly seed: number;
  readonly waveGroup: 'ollama' | 'comfy-magic-prompt' | 'cpu';
}

export function buildGenerationTrialKey(
  suiteId: string,
  caseId: string,
  strategyId: string,
  trialIndex: number,
  modelId?: string,
): string {
  return modelId
    ? `${suiteId}::${caseId}::${strategyId}::${modelId}::${trialIndex}`
    : `${suiteId}::${caseId}::${strategyId}::${trialIndex}`;
}

export function computeDeterministicSeed(
  config: EvalRunConfig,
  trialKey: string,
  trialIndex: number,
): number {
  if (config.seedPolicy === 'canonical-bank') {
    return CANONICAL_SEED_BANK[trialIndex % CANONICAL_SEED_BANK.length] ?? 1104;
  }
  let hash = 0x811c9dc5;
  const input = `${trialKey}:${trialIndex}`;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function classifyGenerationStrategyWave(
  strategy: EvalStrategySpec,
): 'ollama' | 'comfy-magic-prompt' | 'cpu' {
  if (strategy.stimulus === 'comfy-magic-prompt') return 'comfy-magic-prompt';
  if (strategy.stimulus === 'ollama-qwen4') return 'ollama';
  return 'cpu';
}

/**
 * Expands selected Suites 1–8 into model-homogeneous work items preserving Suite 1
 * resolution overrides and Suite 7 `multi-turn-edit` sequencing.
 */
export function expandGenerationWorkItems(
  suites: readonly EvalSuiteSpec[],
  config: EvalRunConfig,
  existingSeeds?: Readonly<Record<string, number>>,
): {
  readonly items: readonly GenerationWorkItem[];
  readonly seedsByTrialKey: Record<string, number>;
} {
  const items: GenerationWorkItem[] = [];
  const seedsByTrialKey: Record<string, number> = { ...(existingSeeds ?? {}) };
  const n = Math.max(1, Math.min(20, Math.floor(config.trialsN)));

  for (const suite of suites) {
    if ((suite.trackKind ?? 'generation') !== 'generation') continue;
    for (const testCase of suite.cases) {
      for (const strategy of testCase.strategies) {
        for (let trialIndex = 0; trialIndex < n; trialIndex += 1) {
          const trialKey = buildGenerationTrialKey(
            suite.id,
            testCase.id,
            strategy.id,
            trialIndex,
            strategy.modelId,
          );
          const seed =
            seedsByTrialKey[trialKey] ?? computeDeterministicSeed(config, trialKey, trialIndex);
          seedsByTrialKey[trialKey] = seed;
          items.push({
            trialId: `${trialKey}_seed-${seed}`,
            trialKey,
            suite,
            testCase,
            strategy,
            trialIndex,
            seed,
            waveGroup: classifyGenerationStrategyWave(strategy),
          });
        }
      }
    }
  }

  return { items, seedsByTrialKey };
}

export interface ScoreGenerationTrialInput {
  readonly compiledPrompt: string;
  readonly schemaValid: boolean;
  readonly compactChars: number;
  readonly coherencyConflictCount?: number;
  readonly criteria?: EvalSuccessCriteria;
  readonly pixelAudit?: EvalTrialRecord['pixelAudit'];
  readonly preflightOnly?: boolean;
}

export interface ScoreGenerationTrialResult {
  readonly compositeScore: number;
  readonly coherencyConflictCount: number;
  readonly estimatedTokens: number;
  readonly status: EvalTrialRecord['status'];
  readonly scoreBreakdown: readonly EvalScoreCheck[];
}

/**
 * Pure composite scorer for Suites 1–8 (`generation`).
 */
export function scoreGenerationTrial(
  input: ScoreGenerationTrialInput,
): ScoreGenerationTrialResult {
  const criteria = input.criteria ?? DEFAULT_EVAL_SUCCESS_CRITERIA;
  const compactChars = input.compactChars;
  const estimatedTokens = Math.ceil(compactChars / 3.5);
  const coherencyConflictCount = input.coherencyConflictCount ?? (input.schemaValid ? 0 : 1);

  const schemaEarned = input.schemaValid ? 35 : 0;
  const budgetOk = compactChars > 0 && compactChars <= criteria.maxChars;
  const budgetEarned = budgetOk ? 20 : compactChars <= criteria.maxChars * 1.1 ? 8 : 0;
  const coherencyOk = coherencyConflictCount <= criteria.maxCoherencyConflicts;
  const coherencyEarned = coherencyOk ? 25 : Math.max(0, 25 - coherencyConflictCount * 10);

  let pixelEarned = 20;
  let pixelPassed = true;
  let pixelReason = input.preflightOnly
    ? 'Preflight-only mode skips pixel render audit.'
    : 'No pixel audit attached.';

  if (input.pixelAudit) {
    const hitPct = input.pixelAudit.globalPaletteHitPct;
    const psnr = input.pixelAudit.outsideBBoxPsnrDb;
    const paletteOk = hitPct === null || hitPct >= 20;
    const psnrOk = psnr === undefined || psnr === null || psnr >= 18;
    pixelPassed = paletteOk && psnrOk;
    pixelEarned = pixelPassed ? 20 : 8;
    pixelReason = pixelPassed
      ? `Pixel audit ok${hitPct !== null ? ` (palette ${hitPct.toFixed(0)}%)` : ''}.`
      : `Pixel audit drift${hitPct !== null ? ` (palette ${hitPct.toFixed(0)}%)` : ''}${psnr !== undefined && psnr !== null ? ` (outside PSNR ${psnr.toFixed(1)} dB)` : ''}.`;
  }

  const breakdown: EvalScoreCheck[] = [
    {
      id: 'gen_schema',
      label: 'Schema validity',
      earned: schemaEarned,
      max: 35,
      passed: input.schemaValid,
      reason: input.schemaValid
        ? 'Valid Ideogram 4.6 JSON structure.'
        : 'Output failed schema validation.',
      kind: criteria.requireSchemaValid ? 'gate' : 'points',
    },
    {
      id: 'gen_budget',
      label: 'Character budget',
      earned: budgetEarned,
      max: 20,
      passed: budgetOk,
      reason: `${compactChars} / ${criteria.maxChars} chars.`,
      kind: 'points',
    },
    {
      id: 'gen_coherency',
      label: 'Prompt coherency',
      earned: coherencyEarned,
      max: 25,
      passed: coherencyOk,
      reason: `${coherencyConflictCount} conflict(s) (max ${criteria.maxCoherencyConflicts}).`,
      kind: 'points',
    },
    {
      id: 'gen_pixel',
      label: 'Render pixel audit',
      earned: pixelEarned,
      max: 20,
      passed: pixelPassed,
      reason: pixelReason,
      kind: input.pixelAudit ? 'points' : 'info',
    },
  ];

  const compositeScore = Math.max(
    0,
    Math.min(100, schemaEarned + budgetEarned + coherencyEarned + pixelEarned),
  );

  let status: EvalTrialRecord['status'];
  if (criteria.requireSchemaValid && !input.schemaValid) {
    status = 'schema_reject';
  } else if (input.preflightOnly && !input.pixelAudit) {
    status =
      compositeScore >= criteria.minCompositeScore && coherencyOk ? 'preflight-only' : 'failed';
  } else {
    status = compositeScore >= criteria.minCompositeScore && coherencyOk ? 'passed' : 'failed';
  }

  return {
    compositeScore,
    coherencyConflictCount,
    estimatedTokens,
    status,
    scoreBreakdown: breakdown,
  };
}
