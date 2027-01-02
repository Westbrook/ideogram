/**
 * Core evaluation domain types, unbiased `pass@k` / `pass^k` statistical estimators,
 * Winner/Loser strategy ranking, and the seeded Ideogram 4.6 Dev + ComfyUI + Pro UX suite catalog.
 *
 * Strictly SSR-safe: zero browser or Node filesystem globals.
 */
import type {
  HarvestGroundTruthBox,
  HarvestObservation,
  MultiRefAuditMetrics,
  ReferenceFidelityAuditMetrics,
  SidecarExtractionMetadata,
} from '../schema/harvest-types.js';
import type { IdeogramBBox, MegapixelTier } from '../schema/ideogram-types.js';

import {
  buildHarvestClusteringSuiteSpec,
  type HarvestClusteringAuditMetrics,
} from './harvest-clustering-eval-suite.js';
import { buildReferenceFidelitySuiteSpec } from './reference-fidelity-eval-suite.js';
import { buildMultiRefSuiteSpec } from './reference-multi-fidelity-eval-suite.js';
import { buildSeedMergeEvalCases, SEED_MERGE_SUITE_ID } from './seed-merge-eval-suite.js';

export type EvalTrackKind =
  | 'generation'
  | 'harvest-extraction'
  | 'seed-merge'
  | 'reference-fidelity'
  | 'reference-multi-fidelity'
  | 'harvest-clustering';

export type EvalStimulusMode =
  | 'static-json'
  | 'compiler-edit'
  | 'comfy-magic-prompt'
  | 'ollama-qwen4'
  | 'ollama-vision'
  | 'ollama-systemone';

export type EvalTopology =
  | 'single-quality'
  | 'before-after-edit'
  | 'multi-turn-edit'
  | 'strategy-shootout';

export type EvalBatchMode = 'preflight-only' | 'vram-two-phase' | 'progressive-k' | 'cache-resume';

export type EvalSeedPolicy = 'canonical-bank' | 'random';

export type EvalRunPresetId = 'smoke' | 'standard' | 'deep' | 'custom';

export interface EvalRunConfig {
  readonly presetId: EvalRunPresetId;
  readonly trialsN: number;
  readonly targetK: number;
  readonly seedPolicy: EvalSeedPolicy;
  readonly batchMode: EvalBatchMode;
  readonly megapixelTier: MegapixelTier;
  readonly includeMagicPromptProbe?: boolean;
  readonly criteria?: EvalSuccessCriteria;
}

export const CANONICAL_SEED_BANK: readonly number[] = Object.freeze([
  1104, 4208, 8821, 9407, 15319, 21943, 30491, 44109, 58217, 73103,
]);

export const EVAL_RUN_PRESETS: readonly {
  readonly id: Exclude<EvalRunPresetId, 'custom'>;
  readonly label: string;
  readonly trialsN: number;
  readonly targetK: number;
  readonly seedPolicy: EvalSeedPolicy;
}[] = Object.freeze([
  { id: 'smoke', label: 'Smoke (n=1, k=1)', trialsN: 1, targetK: 1, seedPolicy: 'canonical-bank' },
  {
    id: 'standard',
    label: 'Standard (n=3, k=3)',
    trialsN: 3,
    targetK: 3,
    seedPolicy: 'canonical-bank',
  },
  { id: 'deep', label: 'Deep (n=5, k=3)', trialsN: 5, targetK: 3, seedPolicy: 'random' },
]);

export interface EvalStrategySpec {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly stimulus: EvalStimulusMode;
  readonly modelId?: string;
  readonly promptTemplate?: string;
  readonly usesSnapback?: boolean;
  readonly usesBBoxMask?: boolean;
  readonly usesReferenceMultiLatent?: boolean;
  readonly usesMagicPromptLora?: boolean;
  readonly optIn?: boolean;
  readonly targetElementCount?: number;
  readonly samplePromptJson?: string;
}

export interface EvalCaseSpec {
  readonly id: string;
  readonly suiteId: string;
  readonly title: string;
  readonly description: string;
  readonly topology: EvalTopology;
  readonly targetAssertions: readonly string[];
  readonly strategies: readonly EvalStrategySpec[];
  readonly referenceBBoxes?: readonly IdeogramBBox[];
  readonly fixtureIds?: readonly string[];
  readonly batchSize?: number;
}

export interface EvalSuiteSpec {
  readonly id: string;
  readonly title: string;
  readonly category: 'core' | 'comfyui' | 'pro-ux' | 'harvest';
  readonly trackKind?: EvalTrackKind;
  readonly summary: string;
  readonly cases: readonly EvalCaseSpec[];
}

export interface EvalPixelAuditMetrics {
  readonly width: number;
  readonly height: number;
  readonly meanLuminance: number;
  readonly deepShadowLt40Pct: number;
  readonly highlightGt200Pct: number;
  readonly globalPaletteHitPct: number | null;
  readonly perBBoxHitPct: readonly number[];
  readonly outsideBBoxPsnrDb?: number | null;
  readonly outsideBBoxMeanAbsDiff?: number | null;
  readonly insideBBoxMeanAbsDiff?: number | null;
}

export interface HarvestExtractionAuditMetrics {
  readonly fixtureId: string;
  readonly batchSize: number;
  readonly outputKind: HarvestObservation['outputKind'] | 'batch-compare' | 'confirmation';
  readonly schemaValid: boolean;
  readonly bboxPrecision: number | null;
  readonly bboxRecall: number | null;
  readonly bboxF1: number | null;
  readonly meanMatchedIoU: number | null;
  readonly hallucinatedElementCount: number;
  readonly spanningSurfaceBoxCount: number;
  readonly globalPaletteDeltaE: number | null;
  readonly ocrCharAccuracy: number | null;
  readonly sidecarTagF1: number | null;
  readonly cooccurrenceF1: number | null;
  readonly d1AgreementRate: number | null;
  readonly stage0Recall: number | null;
  readonly bisectCount: number;
  readonly activeWeightSum: number;
  readonly loadDurationMs: number | null;
  readonly inferenceDurationMs: number;
  readonly predictedBoxes: readonly HarvestGroundTruthBox[];
  readonly groundTruthBoxes: readonly HarvestGroundTruthBox[];
  readonly stage0Palette: readonly string[];
  readonly predictedPalette: readonly string[];
  readonly groundTruthPalette: readonly string[];
  readonly predictedSidecar: Omit<SidecarExtractionMetadata, 'elements'> | null;
  readonly groundTruthSidecar: Omit<SidecarExtractionMetadata, 'elements'> | null;
  readonly semanticSidecarTagF1?: number | null;
  readonly sidecarSemanticMatches?: readonly import('../schema/harvest-types.js').SidecarSemanticPairOutcome[];
  readonly sidecarSemanticModelId?: string;
  /** Equivalence threshold applied to System 1 `noul` confidence when scoring sidecar tags. */
  readonly sidecarSemanticThreshold?: number;
  /** `false` when GT boxes are a salient subset: extra predictions are reported, not penalized. */
  readonly bboxExhaustive?: boolean;
  /** Predicted-to-GT box pairings accepted by the greedy IoU matcher. */
  readonly boxMatches?: readonly HarvestBoxMatchRecord[];
  /** OKLab ΔE of the measured Stage 0 palette vs the GT palette (pipeline reference; unscored). */
  readonly stage0PaletteDeltaE?: number | null;
  /** Seed forwarded to Ollama for this trial (absent for providers that ignore it). */
  readonly seedSent?: number | null;
  /** Compare strategies: links the model returned, and how each pairwise link scored. */
  readonly batchPrediction?: HarvestBatchPredictionRecord | null;
  /** d1-omni:2b presence probes with expected vs observed answers. */
  readonly confirmProbes?: readonly HarvestConfirmProbeRecord[];
  readonly d1Precision?: number | null;
  readonly d1Recall?: number | null;
  readonly d1Specificity?: number | null;
  readonly d1BalancedAccuracy?: number | null;
  /** Prompt template version the trial ran with (see `HARVEST_PROMPT_VERSION`). */
  readonly promptVersion?: string;
  /** The model's own emitted global palette, kept as a diagnostic before measured colors replace it. */
  readonly vlmPalette?: readonly string[];
  /** OKLab ΔE of the model's own palette vs the GT palette (diagnostic, unscored). */
  readonly vlmPaletteDeltaE?: number | null;
  /** Per-element measured crop palettes vs the matched GT box palettes. */
  readonly elementPalettes?: readonly import('./harvest-eval-scoring.js').HarvestElementPaletteResult[];
  /** Caption-fidelity units (GT `mustMention` attributes) and how each resolved. */
  readonly fidelityUnits?: readonly import('./harvest-eval-fidelity.js').HarvestFidelityUnitResult[];
  readonly fidelityScore?: number | null;
  /** Identity-agreement units (predicted identity phrase vs GT visual descriptor). */
  readonly identityUnits?: readonly import('./harvest-eval-fidelity.js').HarvestIdentityUnitResult[];
  readonly identityScore?: number | null;
  /** `draft` until the fixture's `mustMention` lists are reviewed by a person. */
  readonly mustMentionStatus?: 'draft' | 'reviewed';
  /** Caption element index of each predicted box (sidecar `elementIndex` space). */
  readonly predictedElementIndices?: readonly number[];
  /** Compare strategies: right images, wrong kind. */
  readonly kindMismatches?: readonly {
    readonly predictedKind: string;
    readonly groundTruthKind: string;
    readonly imageA: string;
    readonly imageB: string;
  }[];
  readonly kindAccuracy?: number | null;
}

export interface HarvestBoxMatchRecord {
  readonly predIndex: number;
  readonly gtIndex: number;
  readonly iou: number;
}

export interface HarvestBatchPairRecord {
  readonly kind: string;
  readonly imageA: string;
  readonly imageB: string;
}

export interface HarvestBatchPredictionRecord {
  readonly links: readonly {
    readonly label: string;
    readonly kind: string;
    readonly imageIds: readonly string[];
  }[];
  readonly truePositives: readonly HarvestBatchPairRecord[];
  readonly falsePositives: readonly HarvestBatchPairRecord[];
  readonly falseNegatives: readonly HarvestBatchPairRecord[];
  readonly uncomparedPairs: readonly (readonly [string, string])[];
  readonly groundTruthClusters: readonly {
    readonly clusterId: string;
    readonly kind: string;
    readonly label: string;
    readonly imageIds: readonly string[];
  }[];
  readonly rawText: string;
}

export interface HarvestConfirmProbeRecord {
  readonly pairId: string;
  readonly imageId: string;
  readonly clusterId: string;
  readonly kind: string;
  readonly clusterLabel: string;
  readonly query: string;
  readonly expected: boolean;
  readonly confirmed: boolean | null;
  readonly confidence: number | null;
  readonly error?: string;
}

export interface EvalScoreCheck {
  readonly id: string;
  readonly label: string;
  readonly earned: number;
  readonly max: number;
  readonly passed: boolean;
  readonly reason: string;
  /**
   * `points` (default) contributes `earned/max` to the composite. `gate` must pass for the trial to
   * pass but carries no points. `info` is a diagnostic only.
   */
  readonly kind?: 'points' | 'gate' | 'info';
}

export interface EvalSuccessCriteria {
  readonly minCompositeScore: number;
  readonly requireSchemaValid: boolean;
  readonly maxCoherencyConflicts: number;
  readonly maxChars: number;
}

export const DEFAULT_EVAL_SUCCESS_CRITERIA: EvalSuccessCriteria = Object.freeze({
  minCompositeScore: 70,
  requireSchemaValid: true,
  maxCoherencyConflicts: 0,
  maxChars: 6200,
});

export interface EvalTrialRecord {
  readonly id: string;
  readonly runId: string;
  readonly suiteId: string;
  readonly caseId: string;
  readonly strategyId: string;
  readonly modelId?: string;
  readonly trialIndex: number;
  readonly seed: number;
  readonly stimulus: EvalStimulusMode;
  readonly status:
    | 'passed'
    | 'failed'
    | 'preflight-only'
    | 'error'
    | 'infra_error'
    | 'schema_reject'
    | 'skipped'
    | 'cancelled';
  readonly schemaValid: boolean;
  readonly coherencyConflictCount: number;
  readonly compactChars: number;
  readonly estimatedTokens: number;
  readonly durationMs: number;
  readonly llmDurationMs?: number;
  readonly renderDurationMs?: number;
  readonly llmProvider?: string;
  readonly llmSummary?: string;
  readonly cacheHit: boolean;
  readonly compositeScore: number; // 0..100
  readonly scoreBreakdown?: readonly EvalScoreCheck[];
  readonly beforePrompt?: string;
  readonly compiledPrompt: string;
  readonly beforeImageUrl?: string;
  readonly imageUrl?: string;
  readonly derivedRefUrl?: string;
  readonly diskImagePath?: string;
  readonly pixelAudit?: EvalPixelAuditMetrics | null;
  readonly harvestAudit?: HarvestExtractionAuditMetrics | null;
  readonly referenceFidelityAudit?: ReferenceFidelityAuditMetrics | null;
  readonly multiRefAudit?: MultiRefAuditMetrics | null;
  readonly clusteringAudit?: HarvestClusteringAuditMetrics | null;
  readonly seedMergeMeta?: {
    readonly fixtureId: string;
    readonly fixtureTitle: string;
    readonly mode: 'apply' | 'replace';
    readonly seed: {
      readonly id: string;
      readonly kind: string;
      readonly name: string;
      readonly descriptor: string;
      readonly colorPalette?: readonly string[];
    };
    readonly previousSeed?: {
      readonly name: string;
      readonly descriptor: string;
      readonly colorPalette?: readonly string[];
    };
    readonly targetElementId?: string;
    readonly allowBboxSuggestions?: boolean;
  };
  readonly humanVote?: 'pass' | 'fail' | null;
  readonly error?: string | null;
  /** 1-based attempt counter; incremented by manual Retry Trial. Absent on first attempts. */
  readonly attempt?: number;
  /** Outcome of the attempt this trial replaced, so retries never silently hide a failure. */
  readonly retriedFrom?: {
    readonly status: EvalTrialRecord['status'];
    readonly compositeScore: number;
    readonly error?: string | null;
    readonly completedAt: string;
  };
  readonly upstreamJobId?: string;
  readonly quarantinedCrashCount?: number;
  readonly completedAt: string;
}

export type EvalVerdictBadge = 'winner' | 'loser' | 'regression' | 'neutral';

export interface EvalStrategySummary {
  readonly suiteId: string;
  readonly caseId: string;
  readonly strategyId: string;
  readonly modelId?: string;
  readonly strategyLabel: string;
  readonly stimulus: EvalStimulusMode;
  readonly trialsN: number;
  readonly passedC: number;
  readonly infraErrorCount?: number;
  readonly schemaRejectCount?: number;
  readonly targetK: number;
  readonly passAt1: number;
  readonly passAtK: number;
  readonly passPowK: number;
  readonly avgCompositeScore: number;
  readonly avgCompactChars: number;
  readonly avgDurationMs: number;
  readonly deltaPassPowKVsBaseline: number | null;
  readonly verdict: EvalVerdictBadge;
}

export type EvalRunInputsState = 'not_required' | 'pinned' | 'preview_only' | 'expired';

export interface EvalRunRecord {
  readonly runId: string;
  readonly trackKind?: EvalTrackKind;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly status:
    | 'queued'
    | 'running'
    | 'paused'
    | 'completed'
    | 'cancelled'
    | 'halted_crash_loop';
  readonly suiteIds: readonly string[];
  readonly config: EvalRunConfig;
  readonly modelLabel: string;
  readonly trials: readonly EvalTrialRecord[];
  readonly summaries: readonly EvalStrategySummary[];
  readonly strategyLabels?: Readonly<Record<string, string>>;
  readonly inputsState?: EvalRunInputsState;
  readonly inputsExpiresAt?: string;
  readonly missingInputHashes?: readonly string[];
  readonly persistedToDisk?: boolean;
  readonly diskPath?: string;
}

export interface EvalSuiteBaseline {
  readonly suiteId: string;
  readonly pinnedAt: string;
  readonly sourceRunId: string;
  readonly strategyPassPowK: Readonly<Record<string, number>>;
  readonly strategyComposite: Readonly<Record<string, number>>;
}

/**
 * Unbiased combinatorial estimator for pass@k:
 *   pass@k = 1 - C(n - c, k) / C(n, k)
 * Uses an overflow-safe iterative product over i = 0..k-1.
 */
export function computePassAtK(n: number, c: number, k: number): number {
  if (n <= 0 || k <= 0) return 0;
  const clampedC = Math.max(0, Math.min(n, Math.floor(c)));
  const effK = Math.max(1, Math.min(n, Math.floor(k)));
  if (clampedC === 0) return 0;
  if (n - clampedC < effK) return 1;

  let failProb = 1;
  for (let i = 0; i < effK; i += 1) {
    failProb *= (n - clampedC - i) / (n - i);
  }
  return Math.max(0, Math.min(1, 1 - failProb));
}

/**
 * Consistency estimator for pass^k:
 *   pass^k = (c / n)^k
 * Measures consecutive single-shot edit reliability (e.g., Canvas Pro direct manipulation).
 */
export function computePassPowK(n: number, c: number, k: number): number {
  if (n <= 0 || k <= 0) return 0;
  const clampedC = Math.max(0, Math.min(n, Math.floor(c)));
  const rate = clampedC / n;
  return Math.max(0, Math.min(1, rate ** Math.max(1, Math.floor(k))));
}

/**
 * Computes per-strategy reliability summaries (`pass@1`, `pass@k`, `pass^k`) and assigns
 * explicit Winner / Loser / Regression badges across competing strategies in each case.
 */
export function summarizeEvalTrials(
  trials: readonly EvalTrialRecord[],
  targetK: number,
  suites: readonly EvalSuiteSpec[],
  baselines?: Readonly<Record<string, EvalSuiteBaseline>>,
  strategyLabels?: Readonly<Record<string, string>>,
): EvalStrategySummary[] {
  const strategyLookup = new Map<string, EvalStrategySpec>();
  const suiteTrackLookup = new Map<string, EvalTrackKind>();
  for (const suite of suites) {
    suiteTrackLookup.set(suite.id, suite.trackKind ?? 'generation');
    for (const c of suite.cases) {
      for (const s of c.strategies) {
        const key = s.modelId
          ? `${suite.id}::${c.id}::${s.id}::${s.modelId}`
          : `${suite.id}::${c.id}::${s.id}`;
        strategyLookup.set(key, s);
      }
    }
  }

  const groups = new Map<string, EvalTrialRecord[]>();
  for (const t of trials) {
    const key = t.modelId
      ? `${t.suiteId}::${t.caseId}::${t.strategyId}::${t.modelId}`
      : `${t.suiteId}::${t.caseId}::${t.strategyId}`;
    const list = groups.get(key) ?? [];
    list.push(t);
    groups.set(key, list);
  }

  const rawSummaries: Array<Omit<EvalStrategySummary, 'verdict'>> = [];
  for (const [key, group] of groups.entries()) {
    const first = group[0]!;
    const spec =
      strategyLookup.get(key) ??
      strategyLookup.get(`${first.suiteId}::${first.caseId}::${first.strategyId}`);
    const track = suiteTrackLookup.get(first.suiteId) ?? 'generation';
    const isStrictPass = track === 'harvest-extraction' || track === 'seed-merge';
    const infraErrorCount = group.filter((t) => t.status === 'infra_error').length;
    const schemaRejectCount = group.filter((t) => t.status === 'schema_reject').length;
    // Segregate infrastructure outages from model pass-rate denominators.
    const scorable = group.filter((t) => t.status !== 'infra_error' && t.status !== 'skipped');
    const n = scorable.length;
    const c = scorable.filter((t) =>
      isStrictPass ? t.status === 'passed' : t.status === 'passed' || t.status === 'preflight-only',
    ).length;
    const effK = Math.max(1, Math.min(Math.max(1, n), targetK));
    const passAt1 = computePassAtK(n, c, 1);
    const passAtK = computePassAtK(n, c, effK);
    const passPowK = computePassPowK(n, c, effK);
    const avgCompositeScore =
      n > 0 ? scorable.reduce((sum, t) => sum + t.compositeScore, 0) / n : 0;
    const avgCompactChars =
      n > 0 ? Math.round(scorable.reduce((sum, t) => sum + t.compactChars, 0) / n) : 0;
    const avgDurationMs =
      n > 0 ? Math.round(scorable.reduce((sum, t) => sum + t.durationMs, 0) / n) : 0;

    const baseline = baselines?.[first.suiteId];
    const baselineKey = first.modelId
      ? `${first.caseId}::${first.strategyId}::${first.modelId}`
      : `${first.caseId}::${first.strategyId}`;
    const basePassPowK =
      baseline?.strategyPassPowK[baselineKey] ??
      baseline?.strategyPassPowK[`${first.caseId}::${first.strategyId}`];
    const deltaPassPowKVsBaseline =
      n > 0 && typeof basePassPowK === 'number' ? passPowK - basePassPowK : null;

    const resolvedLabel =
      spec?.label ??
      strategyLabels?.[key] ??
      strategyLabels?.[`${first.suiteId}::${first.caseId}::${first.strategyId}`] ??
      strategyLabels?.[first.strategyId] ??
      first.strategyId;

    rawSummaries.push({
      suiteId: first.suiteId,
      caseId: first.caseId,
      strategyId: first.strategyId,
      ...(first.modelId ? { modelId: first.modelId } : {}),
      strategyLabel: first.modelId ? `${resolvedLabel} (${first.modelId})` : resolvedLabel,
      stimulus: spec?.stimulus ?? first.stimulus,
      trialsN: n,
      passedC: c,
      ...(infraErrorCount > 0 ? { infraErrorCount } : {}),
      ...(schemaRejectCount > 0 ? { schemaRejectCount } : {}),
      targetK: effK,
      passAt1,
      passAtK,
      passPowK,
      avgCompositeScore,
      avgCompactChars,
      avgDurationMs,
      deltaPassPowKVsBaseline,
    });
  }

  // Group by caseId to declare Winner & Loser within each shootout
  const byCase = new Map<string, Array<Omit<EvalStrategySummary, 'verdict'>>>();
  for (const item of rawSummaries) {
    const caseKey = `${item.suiteId}::${item.caseId}`;
    const list = byCase.get(caseKey) ?? [];
    list.push(item);
    byCase.set(caseKey, list);
  }

  const finalSummaries: EvalStrategySummary[] = [];
  for (const group of byCase.values()) {
    const sorted = [...group].sort((a, b) => {
      if (b.passPowK !== a.passPowK) return b.passPowK - a.passPowK;
      return b.avgCompositeScore - a.avgCompositeScore;
    });
    const best = sorted[0];
    const worst = sorted[sorted.length - 1];
    const identity = (x: Omit<EvalStrategySummary, 'verdict'>) =>
      `${x.strategyId}::${x.modelId ?? ''}`;

    for (const item of group) {
      let verdict: EvalVerdictBadge = 'neutral';
      if (item.trialsN === 0) {
        verdict = 'neutral';
      } else if (item.deltaPassPowKVsBaseline !== null && item.deltaPassPowKVsBaseline <= -0.1) {
        verdict = 'regression';
      } else if (group.length > 1 && best && worst && identity(best) !== identity(worst)) {
        const bestScore = best.passPowK * 100 + best.avgCompositeScore;
        const worstScore = worst.passPowK * 100 + worst.avgCompositeScore;
        if (identity(item) === identity(best) && bestScore - worstScore >= 3) {
          verdict = 'winner';
        } else if (identity(item) === identity(worst) && bestScore - worstScore >= 3) {
          verdict = 'loser';
        }
      } else if (item.passPowK >= 0.85 && item.avgCompositeScore >= 80) {
        verdict = 'winner';
      } else if (item.passPowK < 0.5) {
        verdict = 'loser';
      }
      finalSummaries.push({ ...item, verdict });
    }
  }

  return finalSummaries;
}

/**
 * Deterministic content hash (FNV-1a 32-bit hex) for content-addressed render caching.
 */
export function computeTrialCacheKey(parts: {
  readonly model: string;
  readonly prompt: string;
  readonly width: number;
  readonly height: number;
  readonly steps: number;
  readonly seed: number;
  readonly strategyId: string;
  readonly modelId?: string;
}): string {
  const input = JSON.stringify(parts);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `eval_${hash.toString(16).padStart(8, '0')}`;
}

// ---------------------------------------------------------------------------
// Seeded Evaluation Suites (6 Requested Core + 4 ComfyUI / Pro UX Suites)
// ---------------------------------------------------------------------------

const CERAMICS_GOLDEN_JSON = JSON.stringify({
  high_level_description:
    'Three-quarter 35mm documentary photograph of a sunlit ceramicist workbench with a stoneware carafe and dripper cone beside a linen towel.',
  style_description: {
    aesthetics:
      'Tactile craft editorial realism, natural stoneware grain, subtle 35mm film texture.',
    lighting: 'Directional morning window light from camera-left with defined cast shadows.',
    photo: '35mm color negative film, 50mm f/1.8 lens, crisp foreground focus with soft bokeh.',
    medium: 'photograph',
    color_palette: ['#1B1613', '#4A382B', '#9E7B5B', '#D9C7B2', '#F4EFE6', '#3A5A40'],
  },
  compositional_deconstruction: {
    background:
      'Quiet limewashed ceramics studio with softly blurred wooden shelves and a raw oak workbench.',
    elements: [
      {
        type: 'obj',
        bbox: [290, 210, 840, 535],
        desc: 'Wheel-thrown speckled buff stoneware pour-over carafe with satin sage-ash glaze collar.',
        color_palette: ['#D9C7B2', '#3A5A40', '#4A382B'],
      },
      {
        type: 'obj',
        bbox: [460, 565, 825, 795],
        desc: 'Fluted matte raw-clay V60 ceramic coffee dripper cone resting on a stoneware saucer.',
        color_palette: ['#9E7B5B', '#D9C7B2', '#1B1613'],
      },
    ],
  },
});

const DIVE_BAR_GOLDEN_JSON = JSON.stringify({
  high_level_description:
    'Low-key 35mm three-quarter photograph inside a wood-paneled dive bar: two friends sit on the left customer side of a dark counter with two pint glasses while a bartender stands behind brass taps.',
  style_description: {
    aesthetics:
      'Gritty nocturnal 35mm documentary realism, warm amber tungsten glow, heavy shadows.',
    lighting:
      'Low-key overhead amber pendant pool with deep unlit barroom corners and red neon spill.',
    photo: '35mm Kodak Vision3 500T film, 35mm f/1.4 lens, shallow depth of field.',
    medium: 'photograph',
    color_palette: ['#0E0907', '#1F140E', '#6B3A1E', '#D98B2B', '#E63946', '#F2E8D5'],
  },
  compositional_deconstruction: {
    background:
      'Dimly lit wood-paneled neighborhood bar interior with backlit bottle shelves and a warm red neon sign reading "COLD BEER" on the upper-right wall.',
    elements: [
      {
        type: 'obj',
        bbox: [180, 70, 940, 480],
        desc: 'Two friends in worn denim and wool jackets seated side-by-side on the left customer side of the counter, laughing over two half-full amber pint glasses.',
        color_palette: ['#1F140E', '#6B3A1E', '#D98B2B'],
      },
      {
        type: 'text',
        bbox: [90, 670, 230, 930],
        text: 'COLD BEER',
        desc: 'Glowing crimson neon tube sign reading "COLD BEER" mounted on the dark wood wall.',
        color_palette: ['#E63946', '#0E0907'],
      },
    ],
  },
});

/**
 * Strategies for every Harvest batch size: all three VLMs plus the d1-omni presence probe, so
 * batch size and model are never confounded.
 */
function harvestBatchStrategies(size: number): EvalStrategySpec[] {
  const models: readonly { readonly id: string; readonly modelId: string }[] = [
    { id: 'compare-qwen4', modelId: 'qwen4:latest' },
    { id: 'compare-qwen38', modelId: 'qwen3.8:27b' },
    { id: 'compare-inkling2-mini', modelId: 'inkling-2-mini' },
  ];
  return [
    ...models.map(({ id, modelId }) => ({
      id,
      label: 'Compare Batch',
      description: `${modelId} ${size}-image comparison.`,
      stimulus: 'ollama-vision' as const,
      modelId,
    })),
    {
      id: 'confirm-d1-omni',
      label: 'System 1 Presence Probe',
      description:
        'd1-omni:2b presence probe for every ground-truth cluster in every image, scored vs. ground truth (balanced accuracy).',
      stimulus: 'ollama-systemone' as const,
      modelId: 'd1-omni:2b',
    },
  ];
}

function harvestSingleStrategies(): readonly EvalStrategySpec[] {
  return [
    {
      id: 'vlm-qwen4',
      label: 'Ollama Vision',
      description: 'qwen4:latest via /api/chat (stream: true, allowFallback: false).',
      stimulus: 'ollama-vision' as const,
      modelId: 'qwen4:latest',
    },
    {
      id: 'vlm-qwen38',
      label: 'Ollama Vision',
      description: 'qwen3.8:27b via /api/chat (stream: true, allowFallback: false).',
      stimulus: 'ollama-vision' as const,
      modelId: 'qwen3.8:27b',
    },
    {
      id: 'vlm-inkling2-mini',
      label: 'Ollama Vision',
      description: 'inkling-2-mini via /api/chat (stream: true, allowFallback: false).',
      stimulus: 'ollama-vision' as const,
      modelId: 'inkling-2-mini',
    },
    {
      id: 'comfy-magic-prompt-probe',
      label: 'ComfyUI MagicPrompt Probe',
      description:
        'Opt-in Ideogram46MagicPrompt reference-image output classification probe (excluded from default runs).',
      stimulus: 'comfy-magic-prompt' as const,
      modelId: 'Ideogram46MagicPrompt',
      usesMagicPromptLora: true,
      optIn: true,
    },
  ];
}

export interface HarvestSingleFixtureRef {
  readonly fixtureId: string;
  readonly hasTextBoxes?: boolean;
}

/**
 * Builds Suite 9 (`harvest-single-grounding-v1`) cases from manifest fixtures so newly added
 * fixtures (such as OCR frames) appear automatically without editing static suite lists.
 */
export function buildHarvestSingleImageCases(
  fixtures: readonly HarvestSingleFixtureRef[],
  existingCases: readonly EvalCaseSpec[] = [],
): readonly EvalCaseSpec[] {
  const existingById = new Map(existingCases.map((c) => [c.id, c]));
  return fixtures.map(({ fixtureId, hasTextBoxes }, idx) => {
    const id = `harvest-single-${fixtureId}`;
    const existing = existingById.get(id);
    const targetAssertions = [
      'Valid Ideogram 4.6 Dev sequential JSON caption (type: "obj" | "text")',
      'No leaked element-level style/background or world-building keys inside caption JSON',
      'Required-box F1 >= 0.50 with minimal hallucinations and spanning-surface boxes',
      'Identity and presentation details (pose, expression, lighting) stated in the caption',
      ...(hasTextBoxes
        ? ['Verbatim OCR text matches ground truth with normalized Levenshtein accuracy >= 80%']
        : []),
    ];
    return {
      id,
      suiteId: 'harvest-single-grounding-v1',
      title: `Fixture ${idx + 1}: ${fixtureId}`,
      description: `Single-image extraction grounding shootout against manifest entry ${fixtureId}.`,
      topology: 'single-quality' as const,
      fixtureIds: [fixtureId],
      batchSize: 1,
      targetAssertions,
      strategies: existing ? existing.strategies : harvestSingleStrategies(),
    };
  });
}

/**
 * Returns `suites` with Suite 9's cases synchronized to the loaded manifest fixture list.
 * Leaves other suites untouched and preserves custom strategies on matching cases.
 */
export function syncHarvestSuitesWithFixtures(
  suites: readonly EvalSuiteSpec[],
  fixtures: readonly HarvestSingleFixtureRef[],
): readonly EvalSuiteSpec[] {
  if (fixtures.length === 0) return suites;
  return suites.map((suite) => {
    if (suite.id !== 'harvest-single-grounding-v1') return suite;
    return {
      ...suite,
      cases: buildHarvestSingleImageCases(fixtures, suite.cases),
    };
  });
}

const DEFAULT_HARVEST_SINGLE_FIXTURES: readonly HarvestSingleFixtureRef[] = [
  { fixtureId: 'fx-harbor-01' },
  { fixtureId: 'fx-harbor-02' },
  { fixtureId: 'fx-harbor-03' },
  { fixtureId: 'fx-harbor-04' },
  { fixtureId: 'fx-harbor-05' },
  { fixtureId: 'fx-harbor-06' },
  { fixtureId: 'fx-harbor-07', hasTextBoxes: true },
];

export const SEEDED_EVAL_SUITES: readonly EvalSuiteSpec[] = Object.freeze([
  {
    id: 'prompt-quality',
    title: '1. Single JSON Prompt → Quality Image',
    category: 'core',
    summary:
      'Validates baseline Ideogram 4.6 Dev adherence across 3/4 geometry, countable props, low-key shadow floors, and verbatim typography at 1 MP vs. 2 MP.',
    cases: [
      {
        id: 'ceramics-editorial',
        suiteId: 'prompt-quality',
        title: 'Ceramics Workbench (1 MP vs. 2 MP Crisp Detail)',
        description: 'Checks palette hit-%, spatial bbox placement, and material texture fidelity.',
        topology: 'strategy-shootout',
        targetAssertions: [
          'Carafe sits inside [290,210,840,535]',
          'Dripper cone sits inside [460,565,825,795]',
          'Palette hit >= 45% within #D9C7B2/#3A5A40/#9E7B5B',
        ],
        referenceBBoxes: [
          [290, 210, 840, 535],
          [460, 565, 825, 795],
        ],
        strategies: [
          {
            id: 'static-1mp',
            label: 'Static Golden JSON (1 MP)',
            description: '1024×1024 verbatim JSON caption, no Magic Prompt LoRA.',
            stimulus: 'static-json',
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
          {
            id: 'static-2mp',
            label: 'Static Golden JSON (2 MP)',
            description: '1408×1408 2 MP ComfyUI recommended resolution for crisp texture & type.',
            stimulus: 'static-json',
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
        ],
      },
      {
        id: 'dive-bar-lowkey-type',
        suiteId: 'prompt-quality',
        title: 'Low-Key Dive Bar + Verbatim Neon Copy',
        description:
          'Tests dark shadow-floor hexes (#0E0907) and exact "COLD BEER" text rendering.',
        topology: 'single-quality',
        targetAssertions: [
          'Mean luminance < 90/255 (true low-key)',
          'Sign reads verbatim "COLD BEER"',
          'Both friends on left customer side of counter',
        ],
        referenceBBoxes: [
          [180, 70, 940, 480],
          [90, 670, 230, 930],
        ],
        strategies: [
          {
            id: 'dive-bar-golden',
            label: 'Golden Low-Key JSON',
            description: 'Anchored with #0E0907 shadow floor and single-ownership prop clauses.',
            stimulus: 'static-json',
            samplePromptJson: DIVE_BAR_GOLDEN_JSON,
          },
        ],
      },
    ],
  },
  {
    id: 'element-scaling',
    title: '2. LLM Scaling Elements (Goal-Matched Approaches)',
    category: 'core',
    summary:
      'Compares competing prompting approaches within each target element-count goal (0, 4, or 12 elements) for schema survival, <= 6,200 char budget, and bbox separation.',
    cases: [
      {
        id: 'scale-goal-0',
        suiteId: 'element-scaling',
        title: 'Goal: 0 Elements (Pure Narrative Scene)',
        description:
          'Compares approaches for producing a rich narrative scene with zero explicit element boxes.',
        topology: 'strategy-shootout',
        targetAssertions: [
          'Valid sequential JSON grammar',
          'Compact chars <= 6,200 (~2,048 tokens)',
          '0 explicit elements (narrative + background carry the full scene)',
        ],
        strategies: [
          {
            id: 'goal0-ollama-single-pass',
            label: 'Ollama Single-Pass Narrative',
            description:
              'Expand directly into high_level_description + background with 0 elements.',
            stimulus: 'ollama-qwen4',
            targetElementCount: 0,
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
          {
            id: 'goal0-comfy-magic-prompt',
            label: 'Comfy Magic Prompt LoRA (Narrative)',
            description: 'Use Ideogram 4.6 Magic Prompt LoRA for pure narrative expansion.',
            stimulus: 'comfy-magic-prompt',
            usesMagicPromptLora: true,
            targetElementCount: 0,
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
        ],
      },
      {
        id: 'scale-goal-4',
        suiteId: 'element-scaling',
        title: 'Goal: 4 Elements (Balanced Editorial Grid)',
        description:
          'Compares single-pass LLM expansion vs. iterative Magic Element placement for a 4-element layout.',
        topology: 'strategy-shootout',
        targetAssertions: [
          'Valid sequential JSON grammar',
          'Compact chars <= 6,200 (~2,048 tokens)',
          '4 well-separated spatial elements (zero IoU > 0.65)',
        ],
        strategies: [
          {
            id: 'goal4-ollama-iterative',
            label: 'Ollama Iterative Magic Placement',
            description: 'Expand scene and iteratively place 4 non-overlapping spatial elements.',
            stimulus: 'ollama-qwen4',
            targetElementCount: 4,
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
          {
            id: 'goal4-compiler-structured',
            label: 'Deterministic Compiler Grid (4 Elements)',
            description: 'Use deterministic non-overlapping bbox partitioning for 4 elements.',
            stimulus: 'compiler-edit',
            targetElementCount: 4,
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
        ],
      },
      {
        id: 'scale-goal-12',
        suiteId: 'element-scaling',
        title: 'Goal: 12 Elements (Dense Poster Stress Test)',
        description:
          'Compares approaches for packing 12 distinct elements without blowing the 6,200 char budget.',
        topology: 'strategy-shootout',
        targetAssertions: [
          'Valid sequential JSON grammar',
          'Compact chars <= 6,200 (~2,048 tokens)',
          'Dense 12-element layout with zero bbox overlap collisions',
        ],
        strategies: [
          {
            id: 'goal12-ollama-iterative',
            label: 'Ollama Iterative Magic Placement (12)',
            description: 'Iteratively add elements via Ollama while staying under token cap.',
            stimulus: 'ollama-qwen4',
            targetElementCount: 12,
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
          {
            id: 'goal12-compiler-compact',
            label: 'Deterministic Compact Grid (12)',
            description: 'Deterministic compact element synthesis under tight char budget.',
            stimulus: 'compiler-edit',
            targetElementCount: 12,
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
        ],
      },
    ],
  },
  {
    id: 'palette-and-refs',
    title: '3. Color Palette & Image Reference Consumption',
    category: 'core',
    summary:
      'Compares global hexes, hierarchical per-element hexes, extracted image palettes, and native ComfyUI ReferenceMultiLatent style conditioning.',
    cases: [
      {
        id: 'palette-conditioning-shootout',
        suiteId: 'palette-and-refs',
        title: 'Global vs. Hierarchical vs. ReferenceMultiLatent',
        description: 'Measures target color accuracy without causing unintended scene bleed.',
        topology: 'strategy-shootout',
        targetAssertions: [
          'Global palette hit >= 50%',
          'Per-element accent colors stay localized to their bbox',
        ],
        strategies: [
          {
            id: 'global-palette-only',
            label: 'Global Palette Only',
            description: '6 uppercase #RRGGBB hexes in style_description.color_palette only.',
            stimulus: 'compiler-edit',
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
          {
            id: 'hierarchical-palette',
            label: 'Hierarchical (Global + 3 Element Hexes)',
            description: 'Shadow/highlight anchors globally + 2–3 localized hexes per element.',
            stimulus: 'compiler-edit',
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
          {
            id: 'comfy-ref-latent-hybrid',
            label: 'ComfyUI ReferenceMultiLatent + Palette',
            description: 'Native style reference latent paired with uppercase #RRGGBB anchors.',
            stimulus: 'compiler-edit',
            usesReferenceMultiLatent: true,
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
        ],
      },
    ],
  },
  {
    id: 'global-as-element-ref',
    title: '4. Global References Mimicking Element References',
    category: 'core',
    summary:
      'Tests binding a reference image (image 2) into one target [y_min, x_min, y_max, x_max] box without bleeding style or color into the rest of image 1.',
    cases: [
      {
        id: 'localized-product-insertion',
        suiteId: 'global-as-element-ref',
        title: 'Place Reference Prop (image 2) Into Target Box of image 1',
        description:
          'Compares positional instruction_caption alone vs. BBox-Masked Ideogram46Snapback.',
        topology: 'strategy-shootout',
        targetAssertions: [
          'Prop from image 2 appears inside target bbox',
          'Outside-bbox PSNR >= 38 dB (zero bleed)',
        ],
        referenceBBoxes: [[460, 565, 825, 795]],
        strategies: [
          {
            id: 'positional-only',
            label: 'Positional instruction_caption Only',
            description: 'ReferenceMultiLatent(image 1, image 2) with positional wording only.',
            stimulus: 'compiler-edit',
            usesReferenceMultiLatent: true,
            samplePromptJson: JSON.stringify({
              instruction_caption: {
                high_level_instruction:
                  'Place the speckled ceramic mug from image 2 onto the right side of the oak workbench in image 1.',
                content_change_instructions: [
                  {
                    type: 'object_add',
                    desc: 'Add the speckled ceramic mug from image 2 to the lower-right foreground of image 1.',
                  },
                ],
                content_that_stay_the_same: [
                  {
                    type: 'preserve',
                    desc: 'Keep the carafe, linen cloth, and limewashed studio wall from image 1 unchanged.',
                  },
                ],
                style_change_instructions: [],
                style_that_stay_the_same: [
                  {
                    type: 'style_reference',
                    desc: 'Preserve the morning window lighting and 35mm film grain of image 1.',
                  },
                ],
              },
            }),
          },
          {
            id: 'snapback-bbox-mask',
            label: 'ReferenceMultiLatent + Snapback(BBox Mask)',
            description:
              'Clamps untouched pixels outside [460,565,825,795] strictly to image 1 via Ideogram46Snapback.',
            stimulus: 'compiler-edit',
            usesReferenceMultiLatent: true,
            usesSnapback: true,
            usesBBoxMask: true,
            samplePromptJson: JSON.stringify({
              instruction_caption: {
                high_level_instruction:
                  'Place the speckled ceramic mug from image 2 inside the lower-right workbench area of image 1 while preserving all other pixels.',
                content_change_instructions: [
                  {
                    type: 'object_add',
                    desc: 'Place the speckled ceramic mug from image 2 in the lower-right counter area of image 1.',
                  },
                ],
                content_that_stay_the_same: [
                  {
                    type: 'preserve',
                    desc: 'Everything else in image 1 remains completely unchanged.',
                  },
                ],
                style_change_instructions: [],
                style_that_stay_the_same: [
                  {
                    type: 'style_reference',
                    desc: 'Match the raking directional light and shadows of image 1.',
                  },
                ],
              },
            }),
          },
        ],
      },
    ],
  },
  {
    id: 'norm-remove-element',
    title: '5. Normalization After Removing / Muting Element',
    category: 'core',
    summary:
      'Measures ghost resurrection rate and untouched-scene preservation after deleting or muting a hero prop across raw removal, ledger scrub, qwen4 normalize, and ComfyUI Snapback edit.',
    cases: [
      {
        id: 'remove-dripper-cone',
        suiteId: 'norm-remove-element',
        title: 'Remove Hero Prop Without Ghost Residue',
        description: 'Compares 4 removal/normalization strategies on the same baseline prompt.',
        topology: 'before-after-edit',
        targetAssertions: [
          'Removed element absent from high_level_description & background',
          'Zero ghost object inside removed bbox',
          'Remaining elements keep exact positions',
        ],
        referenceBBoxes: [[460, 565, 825, 795]],
        strategies: [
          {
            id: 'raw-array-delete',
            label: 'Raw Array Removal (Baseline Control)',
            description: 'Deletes element from elements[] without scrubbing narrative mentions.',
            stimulus: 'compiler-edit',
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
          {
            id: 'ollama-normalize-remove',
            label: 'Ollama qwen4 Normalize + Locked Seed',
            description:
              'Runs /api/ollama/normalize to scrub lingering mentions before T2I re-render.',
            stimulus: 'ollama-qwen4',
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
          {
            id: 'comfy-snapback-remove',
            label: 'ComfyUI object_remove + Snapback(BBox Mask)',
            description: 'Uses ReferenceMultiLatent(image 1) + masked Ideogram46Snapback.',
            stimulus: 'compiler-edit',
            usesReferenceMultiLatent: true,
            usesSnapback: true,
            usesBBoxMask: true,
            samplePromptJson: JSON.stringify({
              instruction_caption: {
                high_level_instruction:
                  'Remove the fluted clay coffee dripper cone and saucer from the right side of image 1, revealing clean raw oak wood.',
                content_change_instructions: [
                  {
                    type: 'object_remove',
                    desc: 'Remove the fluted clay V60 dripper cone and saucer from image 1 and fill naturally with oak workbench grain.',
                  },
                ],
                content_that_stay_the_same: [
                  {
                    type: 'preserve',
                    desc: 'Keep the stoneware carafe on the left, linen towel, and sunlit background wall of image 1 identical.',
                  },
                ],
                style_change_instructions: [],
                style_that_stay_the_same: [
                  {
                    type: 'style_reference',
                    desc: 'Maintain exact lighting and 35mm film grain of image 1.',
                  },
                ],
              },
            }),
          },
        ],
      },
    ],
  },
  {
    id: 'norm-edit-overall',
    title: '6. Normalization After Editing Overall Prompt / Concept',
    category: 'core',
    summary:
      'Tests whether rewriting the overarching Concept (e.g., sunlit morning → moody midnight neon) cleanly propagates lighting, palettes, and style branch while keeping bboxes valid.',
    cases: [
      {
        id: 'day-to-midnight-rewrite',
        suiteId: 'norm-edit-overall',
        title: 'Concept Shift: Sunlit Morning → Moody Midnight Neon',
        description: 'Compares Ollama qwen4 JSON normalization vs. ComfyUI Magic Prompt LoRA edit.',
        topology: 'before-after-edit',
        targetAssertions: [
          'Lighting & palette shift to nocturnal shadow floor (< 85 mean luminance)',
          'All element bboxes stay valid and preserved',
        ],
        strategies: [
          {
            id: 'ollama-overall-norm',
            label: 'Ollama qwen4 Full JSON Normalize',
            description:
              'Propagates nocturnal lighting and dark hexes across style_description and elements.',
            stimulus: 'ollama-qwen4',
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
          {
            id: 'comfy-magic-prompt-edit',
            label: 'ComfyUI Ideogram46MagicPrompt LoRA (Vision)',
            description:
              'Visually inspects image 1 and drafts a style_transfer instruction_caption.',
            stimulus: 'comfy-magic-prompt',
            usesReferenceMultiLatent: true,
            usesMagicPromptLora: true,
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
        ],
      },
    ],
  },
  {
    id: 'comfy-snapback-multiturn',
    title: '7. ComfyUI Multi-Turn Snapback Stability (Turns 1 → 5)',
    category: 'comfyui',
    summary:
      'Proves untouched face/background pixels stay crisp (> 40 dB PSNR) across 5 sequential edits with Ideogram46Snapback vs. no-Snapback baseline.',
    cases: [
      {
        id: 'five-turn-poster-chain',
        suiteId: 'comfy-snapback-multiturn',
        title: '5-Turn Sequential Edit Drift Benchmark',
        description: 'Tracks cumulative outside-bbox drift across 5 stacked edits.',
        topology: 'multi-turn-edit',
        targetAssertions: ['Turn 5 outside-bbox PSNR >= 40 dB', 'Zero skin/background color shift'],
        strategies: [
          {
            id: 'no-snapback',
            label: 'No Snapback (Raw VAE Re-Encode)',
            description: '5 sequential ReferenceMultiLatent passes without Ideogram46Snapback.',
            stimulus: 'compiler-edit',
            usesReferenceMultiLatent: true,
            usesSnapback: false,
            samplePromptJson: DIVE_BAR_GOLDEN_JSON,
          },
          {
            id: 'snapback-default',
            label: 'Ideogram46Snapback (15 / 8 / 60)',
            description: 'Official ComfyUI Snapback defaults with shade_match enabled.',
            stimulus: 'compiler-edit',
            usesReferenceMultiLatent: true,
            usesSnapback: true,
            samplePromptJson: DIVE_BAR_GOLDEN_JSON,
          },
        ],
      },
    ],
  },
  {
    id: 'pro-ux-abstraction',
    title: '8. Pro Minimalist UX Self-Healing & Zero-Tax Parity',
    category: 'pro-ux',
    summary:
      'Verifies that Canvas Pro & Boards Pro silently self-heal conflicting actions with 0 warnings and match hand-tuned expert API JSON within <= 5% pass^3.',
    cases: [
      {
        id: 'pro-silent-self-heal',
        suiteId: 'pro-ux-abstraction',
        title: 'Messy Pro Edit Sequence → Zero Coherency Conflicts',
        description:
          'Tests typing "35mm photo" → clicking Risograph Print Look → Muting a hero Idea without manual JSON repair.',
        topology: 'single-quality',
        targetAssertions: [
          'Compiled JSON passes strict sequential schema validation',
          'Zero photo/art_style mutual-exclusivity conflicts',
          'Muted Idea removed from compiled elements[]',
        ],
        strategies: [
          {
            id: 'abstract-scene-compiler',
            label: 'AbstractScene Silent Compiler',
            description:
              'Runs compileAbstractSceneToDraft with automatic branch & mute resolution.',
            stimulus: 'compiler-edit',
            samplePromptJson: CERAMICS_GOLDEN_JSON,
          },
        ],
      },
    ],
  },
  {
    id: 'harvest-single-grounding-v1',
    title: '9. Harvest Single-Image Grounding & Sidecar Shootout',
    category: 'harvest',
    trackKind: 'harvest-extraction',
    summary:
      "Compares local Ollama vision models (qwen4:latest, qwen3.8:27b, inkling-2-mini) on single-image extraction meant to be regenerable without the pixels: required-box recall and IoU (optional boxes are free), identity agreement per matched element (System 1), caption fidelity against reviewed must-mention attributes such as pose, expression and lighting (System 1), world-building sidecar tags, and color. Color is scored from measured pixels, not the model: the global palette and each element's crop palette are measured by Stage 0 and injected into the final caption, then compared with ground truth; the model's own palette is kept as a diagnostic. Cases are loaded dynamically from the Harvest manifest, and verbatim OCR scoring activates automatically for any fixture with text boxes. ComfyUI Ideogram46MagicPrompt is an opt-in probe.",
    cases: buildHarvestSingleImageCases(DEFAULT_HARVEST_SINGLE_FIXTURES),
  },
  {
    id: 'harvest-batch-cooccurrence-v1',
    title: '10. Harvest Batch Co-Occurrence & d1-omni Presence Probe',
    category: 'harvest',
    trackKind: 'harvest-extraction',
    summary:
      'Compares three local VLMs on cross-image relational comparison at batch sizes 2, 4 and 6 (pairwise co-occurrence F1 vs. manifest entity clusters, plus a separate kind-accuracy check for links that join the right images under the wrong kind; floor N=2 bisection), and runs a d1-omni:2b presence probe on the same fixtures. The probe asks about every ground-truth cluster in every image (negatives included) and is scored as balanced accuracy; it is not a verification of Compare output.',
    cases: [
      {
        size: 2,
        title: 'Batch Size N=2 (Two-Frame Pair)',
        description: 'Pairwise relational comparison across fx-harbor-01 and fx-harbor-02.',
        assertions: [
          'Links the recurring character, costume and location across both frames',
          'Strict full-JSON parse with zero uncompared pairs',
        ],
      },
      {
        size: 4,
        title: 'Batch Size N=4 (Mixed Characters and Costumes)',
        description:
          'Relational comparison across fx-harbor-01..04 testing costume and location shifts.',
        assertions: [
          'Separates the two recurring characters despite shared costumes and locations',
          'Bisect rate <= 15% with bounded maxBisectDepth=2',
        ],
      },
      {
        size: 6,
        title: 'Batch Size N=6 (Full Set)',
        description: 'Stress-tests maximum 6-thumbnail comparison batch for attribution bleed.',
        assertions: [
          'Maintains pairwise cluster F1 across 6 margin-labeled <= 512px thumbnails',
          'Records any cross-half uncomparedPairs on bisection',
        ],
      },
    ].map(({ size, title, description, assertions }) => ({
      id: `harvest-batch-size-${size}`,
      suiteId: 'harvest-batch-cooccurrence-v1',
      title,
      description,
      topology: 'strategy-shootout' as const,
      fixtureIds: [1, 2, 3, 4, 5, 6].slice(0, size).map((n) => `fx-harbor-0${n}`),
      batchSize: size,
      targetAssertions: assertions,
      // Every size runs every model so size and model are not confounded.
      strategies: harvestBatchStrategies(size),
    })),
  },
  {
    id: SEED_MERGE_SUITE_ID,
    title: '11. Seed-Modifier Merge (LLM-Only)',
    category: 'harvest',
    trackKind: 'seed-merge',
    summary:
      'LLM-only evaluation of POST /api/ollama/merge-seed across location, time_of_day, season, composition (default bbox-locked), and modifier-mode costume for both initial apply and replacement. Requires zero ComfyUI renders. Segregates infra_error (HTTP 503/network/abort) from model pass-rate denominators and tracks schema_reject (HTTP 422) explicitly.',
    cases: buildSeedMergeEvalCases(),
  },
  buildReferenceFidelitySuiteSpec(),
  buildMultiRefSuiteSpec(),
  buildHarvestClusteringSuiteSpec(),
]);
