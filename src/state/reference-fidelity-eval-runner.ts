/**
 * 5-wave VRAM-batched Phase 4A `ReferenceMultiLatent` 7-arm shootout runner (SSR-safe;
 * zero Harvest client-store or WebGPU imports).
 *
 * Wave execution order (each model loads at most once per run):
 *   Wave 1 (CPU)      — `raw-bbox` source crops (+ `wearerBBox` crops for `costume`)
 *   Wave 2 (Ollama)   — `qwen4:latest` structured JSON prompt expansions (`POST /api/ollama/expand-reference-prompt`)
 *                       for `raw-bbox-qwen`, `cutout-qwen`, and `rerender-isolate-qwen`
 *                       + `POST /api/evals/vram-handoff` (`ollama-unload`)
 *   Wave 3 (ComfyUI)  — BiRefNet `cutout` plates (or marked `skipped` for cutout arms if BiRefNet absent)
 *                       + `POST /api/evals/vram-handoff` (`comfy-free`)
 *   Wave 4 (ComfyUI)  — `rerender-edit` (Isolate Pass) plates
 *                       → `no-ref` (`operation: 'generate'`, input JSON prompt)
 *                       → Qwen JSON arms (`operation: 'remix'`, expanded T2I JSON, `ReferenceMultiLatent`, snapback off)
 *                       → Edit Prompt arms (`operation: 'edit'`, `instruction_caption`, `ReferenceMultiLatent`, snapback off)
 *                       → incremental `POST /api/evals/runs/:runId/artifacts`
 *                       + `POST /api/evals/vram-handoff` (`comfy-free`)
 *   Wave 5 (CPU + d1) — `POST /api/evals/reference-probe` + `identityLiftVsNoRef`
 */
import type {
  ReferenceDerivationMode,
  ReferenceDerivationResponse,
  ReferenceFidelityAuditMetrics,
  ReferenceFidelityManifestCase,
  ReferenceFidelityProbeResult,
  ReferencePromptExpandResponse,
} from '../schema/harvest-types.js';
import type { DiffusionBearModelsStatus } from '../schema/ideogram-types.js';
import {
  CANONICAL_SEED_BANK,
  type EvalRunConfig,
  type EvalRunRecord,
  type EvalSuiteBaseline,
  type EvalSuiteSpec,
  type EvalTrialRecord,
  summarizeEvalTrials,
} from './eval-metrics.js';
import {
  buildReferenceConditionedInstructionPrompt,
  getReferenceFidelityArmSpec,
  REFERENCE_FIDELITY_ARMS,
  REFERENCE_FIDELITY_SUITE_ID,
  type ReferenceFidelityArmId,
  scoreReferenceFidelityTrial,
} from './reference-fidelity-eval-suite.js';

export const DEFAULT_REFERENCE_DERIVATION_SEED = 1104;

export interface ReferenceFidelityRunnerCallbacks {
  readonly isCancelled?: () => boolean;
  readonly onRunUpdated: (run: EvalRunRecord) => void;
  readonly onProgress: (info: {
    readonly completedTrials: number;
    readonly totalTrials: number;
    readonly cacheHits?: number;
    readonly currentLabel: string;
    readonly stageLabel: string;
  }) => void;
}

export interface ExplicitReferenceWorkItem {
  readonly trialId: string;
  readonly caseId: string;
  readonly armId: ReferenceFidelityArmId;
  readonly trialIndex: number;
  readonly seed: number;
  readonly recoverRenderJobId?: string;
}

export interface RunReferenceFidelitySuiteParams {
  readonly runId: string;
  readonly suites: readonly EvalSuiteSpec[];
  readonly allSuites: readonly EvalSuiteSpec[];
  readonly config: EvalRunConfig;
  readonly baselines: Readonly<Record<string, EvalSuiteBaseline>>;
  readonly manifestCases: readonly ReferenceFidelityManifestCase[];
  readonly modelsStatus: DiffusionBearModelsStatus | null;
  readonly existingRuns?: readonly EvalRunRecord[];
  readonly startedAtOverride?: string;
  readonly explicitSeeds?: readonly number[];
  readonly explicitTrialIndex?: number;
  readonly recoverRenderJobId?: string;
  readonly explicitWorkItems?: readonly ExplicitReferenceWorkItem[];
  readonly callbacks: ReferenceFidelityRunnerCallbacks;
  readonly fetchImpl?: typeof fetch;
}

function getSeedsForConfig(config: EvalRunConfig, explicitSeeds?: readonly number[]): number[] {
  if (explicitSeeds && explicitSeeds.length > 0) {
    return [...explicitSeeds];
  }
  const n = Math.max(1, config.trialsN);
  const seeds: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (config.seedPolicy === 'random') {
      seeds.push(Math.floor(Math.random() * 2_000_000));
    } else {
      seeds.push(CANONICAL_SEED_BANK[i % CANONICAL_SEED_BANK.length] ?? 1104 + i);
    }
  }
  return seeds;
}

function sanitizeFileSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_') || 'item';
}

function buildRenderFileName(
  caseId: string,
  armId: ReferenceFidelityArmId,
  trialIndex: number,
  seed: number,
): string {
  return `${sanitizeFileSegment(caseId)}__${sanitizeFileSegment(armId)}__trial-${trialIndex}_seed-${seed}.png`;
}

async function blobOrBytesToBase64(bytes: Uint8Array): Promise<string> {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function postJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  body: unknown,
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly data: T | null;
  readonly error?: string;
}> {
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: T | null = null;
    try {
      parsed = JSON.parse(text) as T;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const errObj = parsed as { readonly error?: string; readonly message?: string } | null;
      return {
        ok: false,
        status: res.status,
        data: parsed,
        error: errObj?.error ?? errObj?.message ?? `HTTP ${res.status}`,
      };
    }
    return { ok: true, status: res.status, data: parsed };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err instanceof Error ? err.message : 'Network request failed.',
    };
  }
}

async function pollComfyRenderToPng(
  fetchImpl: typeof fetch,
  jobId: string,
  isCancelled?: () => boolean,
): Promise<{
  readonly ok: boolean;
  readonly imageUrl?: string;
  readonly bytes?: Uint8Array;
  readonly error?: string;
}> {
  const deadline = Date.now() + 600_000;
  while (Date.now() < deadline) {
    if (isCancelled?.()) {
      return { ok: false, error: 'Cancelled by user.' };
    }
    try {
      const res = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}`, { cache: 'no-store' });
      if (!res.ok) {
        return { ok: false, error: `Job poll returned HTTP ${res.status}.` };
      }
      const data = (await res.json()) as {
        readonly status?: string;
        readonly imageUrl?: string | null;
        readonly error?: string | null;
      };
      if (data.status === 'done' && data.imageUrl) {
        const imgRes = await fetchImpl(data.imageUrl, { cache: 'no-store' });
        if (!imgRes.ok) {
          return { ok: false, error: `Image fetch returned HTTP ${imgRes.status}.` };
        }
        const bytes = new Uint8Array(await imgRes.arrayBuffer());
        return { ok: true, imageUrl: data.imageUrl, bytes };
      }
      if (data.status === 'error' || data.status === 'cancelled') {
        return { ok: false, error: data.error ?? `Job ended with status "${data.status}".` };
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Job polling error.' };
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  return { ok: false, error: `Timed out waiting for render job ${jobId}.` };
}

/**
 * Extracts the ComfyUI/render job ID from a timeout error such as
 * `"Timed out waiting for render job 4b4d5a48-b2e1-404a-bb56-21ed9483a48c."`.
 */
export function extractTimedOutRenderJobId(errorMessage: string | null | undefined): string | null {
  if (!errorMessage) return null;
  const prefix = 'Timed out waiting for render job ';
  const idx = errorMessage.indexOf(prefix);
  if (idx < 0) return null;
  const raw = errorMessage.slice(idx + prefix.length).trim();
  const id = raw.endsWith('.') ? raw.slice(0, -1).trim() : raw;
  return id.length > 0 && !/\s/.test(id) ? id : null;
}

/**
 * Checks whether a previously timed-out render job has already completed (or is still running)
 * on the server so Retry can salvage its PNG instead of submitting a duplicate ComfyUI job.
 */
export async function tryRecoverCompletedJobPng(
  fetchImpl: typeof fetch,
  jobId: string,
  isCancelled?: () => boolean,
): Promise<
  | { readonly ok: true; readonly imageUrl: string; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly status?: string; readonly error?: string }
> {
  try {
    const res = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}`, { cache: 'no-store' });
    if (!res.ok) {
      return { ok: false, error: `Job lookup returned HTTP ${res.status}.` };
    }
    const data = (await res.json()) as {
      readonly status?: string;
      readonly imageUrl?: string | null;
      readonly error?: string | null;
    };
    if (data.status === 'done' && data.imageUrl) {
      const imgRes = await fetchImpl(data.imageUrl, { cache: 'no-store' });
      if (!imgRes.ok) {
        return {
          ok: false,
          status: data.status,
          error: `Image fetch returned HTTP ${imgRes.status}.`,
        };
      }
      const bytes = new Uint8Array(await imgRes.arrayBuffer());
      if (bytes.byteLength === 0) {
        return { ok: false, status: data.status, error: 'Recovered image was empty (0 bytes).' };
      }
      return { ok: true, imageUrl: data.imageUrl, bytes };
    }
    if (data.status === 'queued' || data.status === 'running') {
      const polled = await pollComfyRenderToPng(fetchImpl, jobId, isCancelled);
      if (polled.ok && polled.bytes && polled.imageUrl) {
        return { ok: true, imageUrl: polled.imageUrl, bytes: polled.bytes };
      }
      return { ok: false, status: data.status, error: polled.error };
    }
    return {
      ok: false,
      status: data.status,
      error: data.error ?? `Prior job ended with status "${data.status ?? 'unknown'}".`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Job recovery failed.' };
  }
}

async function vramHandoff(
  fetchImpl: typeof fetch,
  target: 'ollama-unload' | 'comfy-free',
  evalRunId: string,
): Promise<void> {
  await postJson(fetchImpl, '/api/evals/vram-handoff', { target, evalRunId });
}

interface WorkItem {
  readonly trialId: string;
  readonly manifestCase: ReferenceFidelityManifestCase;
  readonly armId: ReferenceFidelityArmId;
  readonly trialIndex: number;
  readonly seed: number;
  readonly renderFileName: string;
  readonly recoverRenderJobId?: string;
}

export function attachLiftAcrossTrials(trials: EvalTrialRecord[]): EvalTrialRecord[] {
  const noRefScores = new Map<string, number>();
  for (const trial of trials) {
    const audit = trial.referenceFidelityAudit;
    if (!audit || audit.armId !== 'no-ref') continue;
    const primary = audit.entityKind === 'costume' ? audit.garmentFidelityNoul : audit.identityNoul;
    if (typeof primary === 'number') {
      noRefScores.set(`${trial.caseId}::${trial.trialIndex}::${trial.seed}`, primary);
    }
  }

  return trials.map((trial) => {
    const audit = trial.referenceFidelityAudit;
    if (!audit || audit.armId === 'no-ref') return trial;
    const noRefVal = noRefScores.get(`${trial.caseId}::${trial.trialIndex}::${trial.seed}`);
    const armVal = audit.entityKind === 'costume' ? audit.garmentFidelityNoul : audit.identityNoul;
    if (typeof noRefVal !== 'number' || typeof armVal !== 'number') return trial;

    const lift = Number((armVal - noRefVal).toFixed(4));
    const updatedAudit: ReferenceFidelityAuditMetrics = {
      ...audit,
      identityLiftVsNoRef: lift,
    };
    const breakdown = (trial.scoreBreakdown ?? []).filter((c) => c.id !== 'identity-lift-vs-noref');
    breakdown.push({
      id: 'identity-lift-vs-noref',
      label: 'Identity Lift vs No-Ref',
      earned: 0,
      max: 0,
      passed: lift >= 0,
      kind: 'info',
      reason: `${lift >= 0 ? '+' : ''}${lift.toFixed(3)} vs no-ref control`,
    });
    return {
      ...trial,
      scoreBreakdown: breakdown,
      referenceFidelityAudit: updatedAudit,
    };
  });
}

/**
 * Executes the 5-wave Phase 4A shootout sequentially across runtime-homogeneous waves.
 */
export async function runReferenceFidelitySuite(
  params: RunReferenceFidelitySuiteParams,
): Promise<EvalRunRecord> {
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const startedAt = params.startedAtOverride ?? new Date().toISOString();
  const seeds = getSeedsForConfig(params.config, params.explicitSeeds);
  const caseById = new Map(params.manifestCases.map((c) => [c.id, c]));

  const workItems: WorkItem[] = [];
  if (params.explicitWorkItems && params.explicitWorkItems.length > 0) {
    for (const explicit of params.explicitWorkItems) {
      const manifestCase = caseById.get(explicit.caseId);
      if (!manifestCase) continue;
      if (!REFERENCE_FIDELITY_ARMS.some((a) => a.id === explicit.armId)) continue;
      workItems.push({
        trialId: explicit.trialId,
        manifestCase,
        armId: explicit.armId,
        trialIndex: explicit.trialIndex,
        seed: explicit.seed,
        renderFileName: buildRenderFileName(
          explicit.caseId,
          explicit.armId,
          explicit.trialIndex,
          explicit.seed,
        ),
        ...(explicit.recoverRenderJobId ? { recoverRenderJobId: explicit.recoverRenderJobId } : {}),
      });
    }
  } else {
    for (const suite of params.suites) {
      for (const c of suite.cases) {
        const manifestCase = caseById.get(c.id);
        if (!manifestCase) continue;
        for (const arm of c.strategies) {
          const armId = arm.id as ReferenceFidelityArmId;
          if (!REFERENCE_FIDELITY_ARMS.some((a) => a.id === armId)) continue;
          seeds.forEach((seed, idx) => {
            const trialIdx =
              params.explicitTrialIndex !== undefined ? params.explicitTrialIndex : idx;
            workItems.push({
              trialId: `${params.runId}_${c.id}_${armId}_t${trialIdx}`,
              manifestCase,
              armId,
              trialIndex: trialIdx,
              seed,
              renderFileName: buildRenderFileName(c.id, armId, trialIdx, seed),
            });
          });
        }
      }
    }
  }

  const totalWork = workItems.length;
  const modelLabel =
    params.modelsStatus?.recommendedModel ?? 'ideogram_4.6_int8_convrot.safetensors';
  const biRefNetCap = params.modelsStatus?.comfyUi;
  const biRefNetAvailable = biRefNetCap ? Boolean(biRefNetCap.hasBiRefNetNode) : true;

  const uniqueCases = Array.from(
    new Map(workItems.map((w) => [w.manifestCase.id, w.manifestCase])).values(),
  );

  // Per-case cached derivations (keyed by `${caseId}::${mode}`)
  const rawCropByCase = new Map<string, ReferenceDerivationResponse>();
  const wearerCropByCase = new Map<string, ReferenceDerivationResponse>();
  const qwenExpandedByCaseArm = new Map<string, ReferencePromptExpandResponse>();
  const qwenExpandErrorByCaseArm = new Map<string, string>();
  const derivedPlateByCaseMode = new Map<string, ReferenceDerivationResponse>();
  const derivationErrorByCaseMode = new Map<string, string>();
  const cutoutSkippedReasonByCase = new Map<string, string>();
  const renderResultByTrialId = new Map<
    string,
    {
      readonly fileName: string;
      readonly imageUrl: string;
      readonly diskImagePath?: string;
      readonly renderMs: number;
      readonly renderCacheHit?: boolean;
      readonly workflowKind?: 'ReferenceMultiLatent' | 'T2I';
      readonly referenceImageCount?: number;
      readonly promptUsed?: string;
      readonly promptSchemaKind?: 't2i-caption' | 'instruction-caption';
      readonly error?: string;
    }
  >();

  const buildRenderCacheKey = (keyParams: {
    readonly model: string;
    readonly operation: 'generate' | 'remix' | 'edit';
    readonly prompt: string;
    readonly width: number;
    readonly height: number;
    readonly steps: number;
    readonly seed: number;
    readonly refCacheKey: string | null;
  }): string =>
    JSON.stringify([
      keyParams.model,
      keyParams.operation,
      keyParams.prompt,
      keyParams.width,
      keyParams.height,
      keyParams.steps,
      keyParams.seed,
      keyParams.refCacheKey ?? '',
    ]);

  const inRunRenderCache = new Map<
    string,
    {
      readonly pngBytes: Uint8Array;
      readonly workflowKind: 'ReferenceMultiLatent' | 'T2I';
      readonly referenceImageCount: number;
    }
  >();

  const priorRenderCache = new Map<
    string,
    {
      readonly imageUrl: string;
      readonly workflowKind: 'ReferenceMultiLatent' | 'T2I';
      readonly referenceImageCount: number;
    }
  >();
  if (params.config.batchMode === 'cache-resume' && params.existingRuns?.length) {
    const manifestById = new Map(params.manifestCases.map((c) => [c.id, c]));
    for (const run of params.existingRuns) {
      if (run.runId === params.runId) continue;
      if (!run.suiteIds.includes(REFERENCE_FIDELITY_SUITE_ID)) continue;
      for (const trial of run.trials) {
        const audit = trial.referenceFidelityAudit;
        if (!audit || !trial.imageUrl || !trial.compiledPrompt) continue;
        if (
          trial.status === 'skipped' ||
          trial.status === 'infra_error' ||
          trial.status === 'cancelled'
        ) {
          continue;
        }
        const mc = manifestById.get(trial.caseId);
        const isNoRefTrial = audit.armId === 'no-ref';
        const op: 'generate' | 'remix' | 'edit' = isNoRefTrial
          ? 'generate'
          : audit.promptMode === 'qwen-json'
            ? 'remix'
            : 'edit';
        const expectedWf: 'ReferenceMultiLatent' | 'T2I' =
          audit.workflowKind ?? (isNoRefTrial ? 'T2I' : 'ReferenceMultiLatent');
        const expectedRefCount = audit.referenceImageCount ?? (isNoRefTrial ? 0 : 1);
        if (!isNoRefTrial && (!audit.derivedCacheKey || expectedWf !== 'ReferenceMultiLatent')) {
          continue;
        }
        const key = buildRenderCacheKey({
          model: run.modelLabel,
          operation: op,
          prompt: trial.compiledPrompt,
          width: mc?.width ?? 1024,
          height: mc?.height ?? 1024,
          steps: 12,
          seed: trial.seed,
          refCacheKey: isNoRefTrial ? null : (audit.derivedCacheKey ?? null),
        });
        if (!priorRenderCache.has(key)) {
          priorRenderCache.set(key, {
            imageUrl: trial.imageUrl,
            workflowKind: expectedWf,
            referenceImageCount: expectedRefCount,
          });
        }
      }
    }
  }

  let cacheHitsCount = 0;
  let currentRun: EvalRunRecord = {
    runId: params.runId,
    startedAt,
    status: 'running',
    trackKind: 'reference-fidelity',
    suiteIds: [REFERENCE_FIDELITY_SUITE_ID],
    config: params.config,
    modelLabel,
    trials: [],
    summaries: [],
  };
  params.callbacks.onRunUpdated(currentRun);

  const emitProgress = (completed: number, label: string, stageLabel: string): void => {
    params.callbacks.onProgress({
      completedTrials: completed,
      totalTrials: totalWork,
      cacheHits: cacheHitsCount,
      currentLabel: label,
      stageLabel,
    });
  };

  // --- WAVE 1 (CPU): raw-bbox source crops (+ wearer crops for costume) ---
  for (const mc of uniqueCases) {
    if (params.callbacks.isCancelled?.()) break;
    emitProgress(0, mc.title, 'Wave 1/5 (CPU): Slicing raw-bbox source crops');
    const rawRes = await postJson<ReferenceDerivationResponse>(
      fetchImpl,
      '/api/harvest/derive-reference',
      {
        fixtureId: mc.fixtureId,
        bbox: mc.bbox,
        paddingPct: mc.paddingPct ?? 0.04,
        entityKind: mc.entityKind,
        entityLabel: mc.entityLabel,
        mode: 'raw-bbox',
        evalRunId: params.runId,
      },
    );
    if (rawRes.ok && rawRes.data) {
      rawCropByCase.set(mc.id, rawRes.data);
      derivedPlateByCaseMode.set(`${mc.id}::raw-bbox`, rawRes.data);
    } else {
      derivationErrorByCaseMode.set(
        `${mc.id}::raw-bbox`,
        rawRes.error ?? 'Failed to slice raw-bbox source crop.',
      );
    }

    if (mc.entityKind === 'costume' && mc.wearerBBox) {
      const wearerRes = await postJson<ReferenceDerivationResponse>(
        fetchImpl,
        '/api/harvest/derive-reference',
        {
          fixtureId: mc.fixtureId,
          bbox: mc.wearerBBox,
          paddingPct: mc.paddingPct ?? 0.04,
          entityKind: 'character',
          entityLabel: `${mc.entityLabel} wearer`,
          mode: 'raw-bbox',
          evalRunId: params.runId,
        },
      );
      if (wearerRes.ok && wearerRes.data) {
        wearerCropByCase.set(mc.id, wearerRes.data);
      }
    }
  }

  // --- WAVE 2 (Ollama qwen4:latest): expand input prompt for Qwen JSON arms ---
  const uniqueQwenCaseArms = new Map<
    string,
    {
      readonly mc: ReferenceFidelityManifestCase;
      readonly armId: ReferenceFidelityArmId;
      readonly referenceMode: ReferenceDerivationMode;
    }
  >();
  for (const w of workItems) {
    const spec = getReferenceFidelityArmSpec(w.armId);
    if (spec?.promptMode !== 'qwen-json' || !spec.referenceMode) continue;
    const key = `${w.manifestCase.id}::${w.armId}`;
    if (!uniqueQwenCaseArms.has(key)) {
      uniqueQwenCaseArms.set(key, {
        mc: w.manifestCase,
        armId: w.armId,
        referenceMode: spec.referenceMode,
      });
    }
  }

  if (uniqueQwenCaseArms.size > 0 && !params.callbacks.isCancelled?.()) {
    for (const [key, entry] of uniqueQwenCaseArms) {
      if (params.callbacks.isCancelled?.()) break;
      emitProgress(
        0,
        `${entry.mc.title} · ${entry.armId}`,
        `Wave 2/5 (Ollama qwen4): Expanding input JSON prompt for ${entry.armId}`,
      );
      const expandRes = await postJson<ReferencePromptExpandResponse>(
        fetchImpl,
        '/api/ollama/expand-reference-prompt',
        {
          inputPromptJson: entry.mc.targetPrompt,
          referenceMode: entry.referenceMode,
          entityKind: entry.mc.entityKind,
          entityLabel: entry.mc.entityLabel,
          sourceSettingSummary: entry.mc.sourceSettingSummary,
          targetSettingSummary: entry.mc.targetSettingSummary,
          backdropHex: '#808080',
          evalRunId: params.runId,
        },
      );
      if (expandRes.ok && expandRes.data?.expandedPromptJson) {
        qwenExpandedByCaseArm.set(key, expandRes.data);
      } else {
        qwenExpandErrorByCaseArm.set(
          key,
          expandRes.error ?? `Failed to expand input prompt with Qwen for "${entry.armId}".`,
        );
      }
    }
    await vramHandoff(fetchImpl, 'ollama-unload', params.runId);
  }

  // --- WAVE 3 (ComfyUI BiRefNet): cutouts (shared by cutout-qwen & cutout-edit) ---
  const needsCutout = workItems.some(
    (w) => getReferenceFidelityArmSpec(w.armId)?.referenceMode === 'cutout',
  );
  if (needsCutout && !params.callbacks.isCancelled?.()) {
    if (!biRefNetAvailable) {
      const diag =
        biRefNetCap?.biRefNetDiagnostic ??
        'No supported BiRefNet node installed in ComfyUI (configure COMFYUI_BIREFNET_NODE).';
      for (const mc of uniqueCases) {
        cutoutSkippedReasonByCase.set(mc.id, diag);
      }
    } else {
      for (const mc of uniqueCases) {
        if (params.callbacks.isCancelled?.()) break;
        emitProgress(0, mc.title, 'Wave 3/5 (ComfyUI BiRefNet): Extracting cutout plates');
        const cutRes = await postJson<ReferenceDerivationResponse>(
          fetchImpl,
          '/api/harvest/derive-reference',
          {
            fixtureId: mc.fixtureId,
            bbox: mc.bbox,
            paddingPct: mc.paddingPct ?? 0.04,
            entityKind: mc.entityKind,
            entityLabel: mc.entityLabel,
            mode: 'cutout',
            backdropHex: '#808080',
            evalRunId: params.runId,
          },
        );
        if (cutRes.ok && cutRes.data) {
          derivedPlateByCaseMode.set(`${mc.id}::cutout`, cutRes.data);
        } else if (cutRes.status === 501) {
          cutoutSkippedReasonByCase.set(
            mc.id,
            cutRes.error ?? 'BiRefNet node unavailable on ComfyUI.',
          );
        } else {
          derivationErrorByCaseMode.set(
            `${mc.id}::cutout`,
            cutRes.error ?? 'Failed to derive cutout plate.',
          );
        }
      }
      await vramHandoff(fetchImpl, 'comfy-free', params.runId);
    }
  }

  // --- WAVE 4 (ComfyUI Ideogram 4.6): isolate-pass plates + 7-arm shootout renders ---
  if (!params.callbacks.isCancelled?.()) {
    const needsIsolatePlate = workItems.some(
      (w) => getReferenceFidelityArmSpec(w.armId)?.referenceMode === 'rerender-edit',
    );
    if (needsIsolatePlate) {
      for (const mc of uniqueCases) {
        if (params.callbacks.isCancelled?.()) break;
        if (
          !workItems.some(
            (w) =>
              w.manifestCase.id === mc.id &&
              getReferenceFidelityArmSpec(w.armId)?.referenceMode === 'rerender-edit',
          )
        ) {
          continue;
        }
        emitProgress(
          0,
          mc.title,
          'Wave 4/5 (ComfyUI Ideogram): Deriving Rerender (Isolate Pass) plate',
        );
        const editRes = await postJson<ReferenceDerivationResponse>(
          fetchImpl,
          '/api/harvest/derive-reference',
          {
            fixtureId: mc.fixtureId,
            bbox: mc.bbox,
            paddingPct: mc.paddingPct ?? 0.04,
            entityKind: mc.entityKind,
            entityLabel: mc.entityLabel,
            mode: 'rerender-edit',
            backdropHex: '#808080',
            seed: DEFAULT_REFERENCE_DERIVATION_SEED,
            evalRunId: params.runId,
          },
        );
        if (editRes.ok && editRes.data) {
          derivedPlateByCaseMode.set(`${mc.id}::rerender-edit`, editRes.data);
        } else {
          derivationErrorByCaseMode.set(
            `${mc.id}::rerender-edit`,
            editRes.error ?? 'Failed to derive Rerender (Isolate Pass) plate.',
          );
        }
      }
    }

    // Submit & persist each shootout render incrementally
    let renderedCount = 0;
    for (const item of workItems) {
      if (params.callbacks.isCancelled?.()) break;
      const armSpec = getReferenceFidelityArmSpec(item.armId);
      const refMode = armSpec?.referenceMode ?? null;
      const promptMode = armSpec?.promptMode ?? 'control';

      if (refMode === 'cutout' && cutoutSkippedReasonByCase.has(item.manifestCase.id)) {
        renderedCount += 1;
        continue;
      }

      const derived =
        refMode === null
          ? null
          : (derivedPlateByCaseMode.get(`${item.manifestCase.id}::${refMode}`) ?? null);
      if (refMode !== null && !derived?.artifactUrl) {
        const deriveErr = derivationErrorByCaseMode.get(`${item.manifestCase.id}::${refMode}`);
        renderResultByTrialId.set(item.trialId, {
          fileName: item.renderFileName,
          imageUrl: '',
          renderMs: 0,
          error: deriveErr ?? `Derived plate unavailable for mode "${refMode}".`,
        });
        renderedCount += 1;
        continue;
      }

      const isNoRef = refMode === null;
      const isQwenJson = promptMode === 'qwen-json';
      const qwenKey = `${item.manifestCase.id}::${item.armId}`;
      const qwenExpanded = isQwenJson ? qwenExpandedByCaseArm.get(qwenKey) : undefined;
      if (isQwenJson && !qwenExpanded?.expandedPromptJson) {
        const expandErr = qwenExpandErrorByCaseArm.get(qwenKey);
        renderResultByTrialId.set(item.trialId, {
          fileName: item.renderFileName,
          imageUrl: '',
          renderMs: 0,
          promptSchemaKind: 't2i-caption',
          error:
            expandErr ??
            `Qwen JSON expansion unavailable for arm "${item.armId}" (refusing fallback to edit/control prompt).`,
        });
        renderedCount += 1;
        continue;
      }

      emitProgress(
        renderedCount,
        `${item.manifestCase.title} · ${item.armId}`,
        `Wave 4/5 (ComfyUI Ideogram): Rendering ${renderedCount + 1}/${totalWork}`,
      );

      const renderStart = Date.now();
      const operation: 'generate' | 'remix' | 'edit' = isNoRef
        ? 'generate'
        : isQwenJson
          ? 'remix'
          : 'edit';
      const targetWidth = item.manifestCase.width ?? 1024;
      const targetHeight = item.manifestCase.height ?? 1024;
      const targetSteps = 12;
      const requestPrompt = isNoRef
        ? item.manifestCase.targetPrompt
        : isQwenJson
          ? (qwenExpanded?.expandedPromptJson ?? '')
          : buildReferenceConditionedInstructionPrompt(item.manifestCase, refMode);
      const promptSchemaKind: 't2i-caption' | 'instruction-caption' =
        isNoRef || isQwenJson ? 't2i-caption' : 'instruction-caption';

      const renderCacheKey = buildRenderCacheKey({
        model: modelLabel,
        operation,
        prompt: requestPrompt,
        width: targetWidth,
        height: targetHeight,
        steps: targetSteps,
        seed: item.seed,
        refCacheKey: isNoRef ? null : (derived?.cacheKey ?? null),
      });

      const persistBytesToRun = async (
        bytes: Uint8Array,
        fallbackUrl?: string,
      ): Promise<{ readonly imageUrl: string; readonly diskImagePath?: string }> => {
        const pngBase64 = await blobOrBytesToBase64(bytes);
        const persisted = await postJson<{
          readonly persistedToDisk: boolean;
          readonly diskImagePath?: string;
        }>(fetchImpl, `/api/evals/runs/${encodeURIComponent(params.runId)}/artifacts`, {
          fileName: item.renderFileName,
          pngBase64,
          startedAt,
        });
        const offlineUrl = `/api/evals/runs/${encodeURIComponent(params.runId)}/files/${encodeURIComponent(item.renderFileName)}`;
        return {
          imageUrl:
            persisted.ok && persisted.data?.persistedToDisk
              ? offlineUrl
              : (fallbackUrl ?? offlineUrl),
          diskImagePath: persisted.data?.diskImagePath,
        };
      };

      // 0) Recover a previously timed-out render job on Retry before re-rendering
      const recoverJobId =
        item.recoverRenderJobId ?? (workItems.length === 1 ? params.recoverRenderJobId : undefined);
      if (recoverJobId) {
        emitProgress(
          renderedCount,
          `${item.manifestCase.title} · ${item.armId}`,
          `Wave 4/5: Checking prior render job ${recoverJobId}`,
        );
        const recovered = await tryRecoverCompletedJobPng(
          fetchImpl,
          recoverJobId,
          params.callbacks.isCancelled,
        );
        if (recovered.ok) {
          const recoveredWorkflowKind: 'ReferenceMultiLatent' | 'T2I' = isNoRef
            ? 'T2I'
            : 'ReferenceMultiLatent';
          const recoveredRefCount = isNoRef ? 0 : 1;
          inRunRenderCache.set(renderCacheKey, {
            pngBytes: recovered.bytes,
            workflowKind: recoveredWorkflowKind,
            referenceImageCount: recoveredRefCount,
          });
          const saved = await persistBytesToRun(recovered.bytes, recovered.imageUrl);
          renderResultByTrialId.set(item.trialId, {
            fileName: item.renderFileName,
            imageUrl: saved.imageUrl,
            diskImagePath: saved.diskImagePath,
            renderMs: Date.now() - renderStart,
            renderCacheHit: false,
            workflowKind: recoveredWorkflowKind,
            referenceImageCount: recoveredRefCount,
            promptUsed: requestPrompt,
            promptSchemaKind,
          });
          renderedCount += 1;
          continue;
        }
      }

      // 1) In-run deduplication (e.g. canonical seed wrap-around at n > 10 or shared no-ref target)
      const inRunHit = inRunRenderCache.get(renderCacheKey);
      if (inRunHit) {
        const saved = await persistBytesToRun(inRunHit.pngBytes);
        cacheHitsCount += 1;
        renderResultByTrialId.set(item.trialId, {
          fileName: item.renderFileName,
          imageUrl: saved.imageUrl,
          diskImagePath: saved.diskImagePath,
          renderMs: Date.now() - renderStart,
          renderCacheHit: true,
          workflowKind: inRunHit.workflowKind,
          referenceImageCount: inRunHit.referenceImageCount,
          promptUsed: requestPrompt,
          promptSchemaKind,
        });
        renderedCount += 1;
        continue;
      }

      // 2) Cross-run cache-resume reuse (copies prior PNG into the new run directory)
      const priorHit = priorRenderCache.get(renderCacheKey);
      if (priorHit) {
        try {
          const priorRes = await fetchImpl(priorHit.imageUrl, { cache: 'no-store' });
          if (priorRes.ok) {
            const priorBytes = new Uint8Array(await priorRes.arrayBuffer());
            if (priorBytes.byteLength > 0) {
              inRunRenderCache.set(renderCacheKey, {
                pngBytes: priorBytes,
                workflowKind: priorHit.workflowKind,
                referenceImageCount: priorHit.referenceImageCount,
              });
              const saved = await persistBytesToRun(priorBytes, priorHit.imageUrl);
              cacheHitsCount += 1;
              renderResultByTrialId.set(item.trialId, {
                fileName: item.renderFileName,
                imageUrl: saved.imageUrl,
                diskImagePath: saved.diskImagePath,
                renderMs: Date.now() - renderStart,
                renderCacheHit: true,
                workflowKind: priorHit.workflowKind,
                referenceImageCount: priorHit.referenceImageCount,
                promptUsed: requestPrompt,
                promptSchemaKind,
              });
              renderedCount += 1;
              continue;
            }
          }
        } catch {
          // Fall through cleanly to a fresh ComfyUI render if prior artifact cannot be read
        }
      }

      const formData = new FormData();
      formData.set('operation', operation);
      formData.set('model', modelLabel);
      formData.set('width', String(targetWidth));
      formData.set('height', String(targetHeight));
      formData.set('steps', String(targetSteps));
      formData.set('seed', String(item.seed));
      formData.set('wait', 'false');
      formData.set('magic_prompt_present', '1');
      formData.set('snapback_present', '1');
      formData.set('eval_run_id', params.runId);
      formData.set('prompt_json', requestPrompt);

      let attachedRefCount = 0;
      if (derived?.artifactUrl) {
        try {
          const refFetch = await fetchImpl(derived.artifactUrl, { cache: 'no-store' });
          if (!refFetch.ok) {
            throw new Error(
              `Failed to fetch derived reference plate (${derived.artifactUrl}): HTTP ${refFetch.status}.`,
            );
          }
          const refBlob = await refFetch.blob();
          if (refBlob.size === 0) {
            throw new Error(
              `Derived reference plate (${derived.artifactUrl}) was empty (0 bytes).`,
            );
          }
          formData.append(
            'reference_images',
            new File([refBlob], `${item.armId}.png`, { type: refBlob.type || 'image/png' }),
          );
          attachedRefCount = 1;
        } catch (err) {
          renderResultByTrialId.set(item.trialId, {
            fileName: item.renderFileName,
            imageUrl: '',
            renderMs: Date.now() - renderStart,
            promptUsed: requestPrompt,
            promptSchemaKind,
            error:
              err instanceof Error
                ? err.message
                : `Failed to attach derived reference plate for arm "${item.armId}".`,
          });
          renderedCount += 1;
          continue;
        }
      }

      if (!isNoRef && attachedRefCount === 0) {
        renderResultByTrialId.set(item.trialId, {
          fileName: item.renderFileName,
          imageUrl: '',
          renderMs: Date.now() - renderStart,
          promptUsed: requestPrompt,
          promptSchemaKind,
          error: `Refusing silent T2I fallback: no reference image attached for arm "${item.armId}".`,
        });
        renderedCount += 1;
        continue;
      }

      try {
        const genRes = await fetchImpl('/api/generate', {
          method: 'POST',
          headers: { Accept: 'application/json' },
          body: formData,
        });
        const genData = (await genRes.json()) as {
          readonly jobId?: string;
          readonly error?: string;
          readonly workflowKind?: 'ReferenceMultiLatent' | 'T2I';
          readonly referenceImageCount?: number;
          readonly errors?: readonly { readonly path?: string; readonly message?: string }[];
        };
        const reportedWorkflowKind =
          genData.workflowKind ?? (attachedRefCount > 0 ? 'ReferenceMultiLatent' : 'T2I');
        const reportedRefCount = genData.referenceImageCount ?? attachedRefCount;

        if (!genRes.ok || !genData.jobId) {
          const validationSummary =
            Array.isArray(genData.errors) && genData.errors.length > 0
              ? genData.errors
                  .map((e) => (e.path ? `${e.path}: ${e.message ?? 'invalid'}` : (e.message ?? '')))
                  .filter(Boolean)
                  .join('; ')
              : '';
          renderResultByTrialId.set(item.trialId, {
            fileName: item.renderFileName,
            imageUrl: '',
            renderMs: Date.now() - renderStart,
            promptUsed: requestPrompt,
            promptSchemaKind,
            error:
              genData.error ??
              (validationSummary
                ? `POST /api/generate validation failed (${validationSummary}).`
                : `POST /api/generate returned HTTP ${genRes.status}.`),
          });
        } else if (
          !isNoRef &&
          (reportedWorkflowKind !== 'ReferenceMultiLatent' || reportedRefCount < 1)
        ) {
          renderResultByTrialId.set(item.trialId, {
            fileName: item.renderFileName,
            imageUrl: '',
            renderMs: Date.now() - renderStart,
            promptUsed: requestPrompt,
            promptSchemaKind,
            workflowKind: reportedWorkflowKind,
            referenceImageCount: reportedRefCount,
            error: `Expected ReferenceMultiLatent with >=1 reference image for arm "${item.armId}", got ${reportedWorkflowKind} (${reportedRefCount} ref).`,
          });
        } else {
          const polled = await pollComfyRenderToPng(
            fetchImpl,
            genData.jobId,
            params.callbacks.isCancelled,
          );
          if (!polled.ok || !polled.bytes) {
            renderResultByTrialId.set(item.trialId, {
              fileName: item.renderFileName,
              imageUrl: '',
              renderMs: Date.now() - renderStart,
              promptUsed: requestPrompt,
              promptSchemaKind,
              workflowKind: reportedWorkflowKind,
              referenceImageCount: reportedRefCount,
              error: polled.error ?? 'Render failed.',
            });
          } else {
            inRunRenderCache.set(renderCacheKey, {
              pngBytes: polled.bytes,
              workflowKind: reportedWorkflowKind,
              referenceImageCount: reportedRefCount,
            });
            const saved = await persistBytesToRun(polled.bytes, polled.imageUrl);
            renderResultByTrialId.set(item.trialId, {
              fileName: item.renderFileName,
              imageUrl: saved.imageUrl,
              diskImagePath: saved.diskImagePath,
              renderMs: Date.now() - renderStart,
              renderCacheHit: false,
              workflowKind: reportedWorkflowKind,
              referenceImageCount: reportedRefCount,
              promptUsed: requestPrompt,
              promptSchemaKind,
            });
          }
        }
      } catch (err) {
        renderResultByTrialId.set(item.trialId, {
          fileName: item.renderFileName,
          imageUrl: '',
          renderMs: Date.now() - renderStart,
          promptUsed: requestPrompt,
          promptSchemaKind,
          error: err instanceof Error ? err.message : 'Generation request failed.',
        });
      }
      renderedCount += 1;

      const interimRender = renderResultByTrialId.get(item.trialId);
      if (interimRender) {
        const mc = item.manifestCase;
        const interimPrompt = interimRender.promptUsed ?? requestPrompt;
        const interimRawCrop = rawCropByCase.get(mc.id);
        const interimWearerCrop = wearerCropByCase.get(mc.id);
        const interimAudit: ReferenceFidelityAuditMetrics = {
          caseId: mc.id,
          fixtureId: mc.fixtureId,
          entityKind: mc.entityKind,
          entityLabel: mc.entityLabel,
          armId: item.armId,
          ...(refMode !== null ? { mode: refMode } : {}),
          promptMode,
          sourceCacheKey: interimRawCrop?.cacheKey ?? '',
          derivedCacheKey: derived?.cacheKey,
          wearerCacheKey: interimWearerCrop?.cacheKey,
          derivedRefUrl: derived?.artifactUrl,
          sourceCropUrl: interimRawCrop?.artifactUrl,
          renderFileName: interimRender.fileName,
          targetBBox: mc.targetBBox,
          targetSettingSummary: mc.targetSettingSummary,
          sourceSettingSummary: mc.sourceSettingSummary,
          backdropHex: derived?.backdropHex ?? '#808080',
          resolvedBiRefNetNode: derived?.resolvedBiRefNetNode ?? null,
          resolvedBiRefNetModel: derived?.resolvedBiRefNetModel ?? null,
          ...(qwenExpanded?.expandedPromptJson
            ? { qwenExpandedPrompt: qwenExpanded.expandedPromptJson }
            : {}),
          workflowKind: interimRender.workflowKind,
          referenceImageCount: interimRender.referenceImageCount,
          promptSchemaKind: interimRender.promptSchemaKind,
          phaseDurationsMs: {
            deriveMs: derived?.durationMs ?? 0,
            expandMs: qwenExpanded?.durationMs ?? 0,
            renderMs: interimRender.renderMs,
            probeMs: 0,
          },
        };
        const interimTrial: EvalTrialRecord = {
          id: item.trialId,
          runId: params.runId,
          suiteId: REFERENCE_FIDELITY_SUITE_ID,
          caseId: mc.id,
          strategyId: item.armId,
          trialIndex: item.trialIndex,
          seed: item.seed,
          stimulus: 'static-json',
          status: interimRender.error ? 'infra_error' : 'preflight-only',
          schemaValid: true,
          coherencyConflictCount: 0,
          compactChars: interimPrompt.length,
          estimatedTokens: Math.round(interimPrompt.length / 3.4),
          durationMs:
            (derived?.durationMs ?? 0) + (qwenExpanded?.durationMs ?? 0) + interimRender.renderMs,
          renderDurationMs: interimRender.renderMs,
          cacheHit: Boolean(derived?.cacheHit) || Boolean(interimRender.renderCacheHit),
          compositeScore: 0,
          scoreBreakdown: [],
          compiledPrompt: interimPrompt,
          imageUrl: interimRender.imageUrl,
          ...(interimRender.diskImagePath ? { diskImagePath: interimRender.diskImagePath } : {}),
          ...(derived?.artifactUrl ? { derivedRefUrl: derived.artifactUrl } : {}),
          referenceFidelityAudit: interimAudit,
          ...(interimRender.error
            ? { errorMessage: interimRender.error }
            : { llmSummary: 'Rendered — pending Wave 5 OKLab + d1-omni:2b probe.' }),
          completedAt: new Date().toISOString(),
        };
        const mergedInterim = [
          ...currentRun.trials.filter((t) => t.id !== item.trialId),
          interimTrial,
        ];
        currentRun = {
          ...currentRun,
          trials: mergedInterim,
          summaries: summarizeEvalTrials(
            mergedInterim,
            params.config.targetK,
            params.allSuites,
            params.baselines,
          ),
        };
        params.callbacks.onRunUpdated(currentRun);
      }
    }
    await vramHandoff(fetchImpl, 'comfy-free', params.runId);
  }

  // --- WAVE 5 (CPU OKLab + Ollama d1-omni:2b): probe scoring ---
  const finalTrials: EvalTrialRecord[] = [];
  let completed = 0;

  for (const item of workItems) {
    const mc = item.manifestCase;
    const armSpec = getReferenceFidelityArmSpec(item.armId);
    const refMode = armSpec?.referenceMode ?? null;
    const promptMode = armSpec?.promptMode ?? 'control';
    const rawCrop = rawCropByCase.get(mc.id);
    const wearerCrop = wearerCropByCase.get(mc.id);
    const derived =
      refMode === null ? undefined : derivedPlateByCaseMode.get(`${mc.id}::${refMode}`);
    const qwenExpanded =
      promptMode === 'qwen-json' ? qwenExpandedByCaseArm.get(`${mc.id}::${item.armId}`) : undefined;
    const skippedReason = refMode === 'cutout' ? cutoutSkippedReasonByCase.get(mc.id) : undefined;
    const defaultPrompt =
      refMode === null
        ? mc.targetPrompt
        : promptMode === 'qwen-json'
          ? (qwenExpanded?.expandedPromptJson ?? mc.targetPrompt)
          : buildReferenceConditionedInstructionPrompt(mc, refMode);
    const defaultSchemaKind: 't2i-caption' | 'instruction-caption' =
      refMode === null || promptMode === 'qwen-json' ? 't2i-caption' : 'instruction-caption';

    if (skippedReason) {
      const skippedAudit: ReferenceFidelityAuditMetrics = {
        caseId: mc.id,
        fixtureId: mc.fixtureId,
        entityKind: mc.entityKind,
        entityLabel: mc.entityLabel,
        armId: item.armId,
        mode: 'cutout',
        promptMode,
        sourceCacheKey: rawCrop?.cacheKey ?? '',
        sourceCropUrl: rawCrop?.artifactUrl,
        targetBBox: mc.targetBBox,
        targetSettingSummary: mc.targetSettingSummary,
        sourceSettingSummary: mc.sourceSettingSummary,
        promptSchemaKind: defaultSchemaKind,
        skippedReason,
      };
      finalTrials.push({
        id: item.trialId,
        runId: params.runId,
        suiteId: REFERENCE_FIDELITY_SUITE_ID,
        caseId: mc.id,
        strategyId: item.armId,
        trialIndex: item.trialIndex,
        seed: item.seed,
        stimulus: 'static-json',
        status: 'skipped',
        schemaValid: true,
        coherencyConflictCount: 0,
        compactChars: defaultPrompt.length,
        estimatedTokens: Math.round(defaultPrompt.length / 3.4),
        durationMs: 0,
        cacheHit: false,
        compositeScore: 0,
        compiledPrompt: defaultPrompt,
        error: skippedReason,
        referenceFidelityAudit: skippedAudit,
        completedAt: new Date().toISOString(),
      });
      completed += 1;
      continue;
    }

    const renderRes = renderResultByTrialId.get(item.trialId);
    const promptUsed = renderRes?.promptUsed ?? defaultPrompt;
    const schemaKind = renderRes?.promptSchemaKind ?? defaultSchemaKind;
    if (!renderRes || renderRes.error || !rawCrop) {
      finalTrials.push({
        id: item.trialId,
        runId: params.runId,
        suiteId: REFERENCE_FIDELITY_SUITE_ID,
        caseId: mc.id,
        strategyId: item.armId,
        trialIndex: item.trialIndex,
        seed: item.seed,
        stimulus: 'static-json',
        status: params.callbacks.isCancelled?.() ? 'cancelled' : 'infra_error',
        schemaValid: true,
        coherencyConflictCount: 0,
        compactChars: promptUsed.length,
        estimatedTokens: Math.round(promptUsed.length / 3.4),
        durationMs: renderRes?.renderMs ?? 0,
        cacheHit: false,
        compositeScore: 0,
        compiledPrompt: promptUsed,
        error:
          renderRes?.error ??
          derivationErrorByCaseMode.get(`${mc.id}::raw-bbox`) ??
          'Source crop missing.',
        referenceFidelityAudit: {
          caseId: mc.id,
          fixtureId: mc.fixtureId,
          entityKind: mc.entityKind,
          entityLabel: mc.entityLabel,
          armId: item.armId,
          ...(refMode !== null ? { mode: refMode } : {}),
          promptMode,
          sourceCacheKey: rawCrop?.cacheKey ?? '',
          derivedCacheKey: derived?.cacheKey,
          derivedRefUrl: derived?.artifactUrl,
          sourceCropUrl: rawCrop?.artifactUrl,
          renderFileName: item.renderFileName,
          targetBBox: mc.targetBBox,
          targetSettingSummary: mc.targetSettingSummary,
          sourceSettingSummary: mc.sourceSettingSummary,
          ...(qwenExpanded?.expandedPromptJson
            ? { qwenExpandedPrompt: qwenExpanded.expandedPromptJson }
            : {}),
          ...(renderRes?.workflowKind ? { workflowKind: renderRes.workflowKind } : {}),
          ...(renderRes?.referenceImageCount !== undefined
            ? { referenceImageCount: renderRes.referenceImageCount }
            : {}),
          promptSchemaKind: schemaKind,
        },
        completedAt: new Date().toISOString(),
      });
      completed += 1;
      continue;
    }

    emitProgress(
      completed,
      `${mc.title} · ${item.armId}`,
      `Wave 5/5 (OKLab + d1-omni:2b): Probing ${completed + 1}/${totalWork}`,
    );

    const probeStart = Date.now();
    const probeResp = await postJson<ReferenceFidelityProbeResult>(
      fetchImpl,
      '/api/evals/reference-probe',
      {
        sourceCacheKey: rawCrop.cacheKey,
        ...(wearerCrop?.cacheKey ? { wearerCacheKey: wearerCrop.cacheKey } : {}),
        runId: params.runId,
        renderFileName: renderRes.fileName,
        targetBBox: mc.targetBBox,
        entityKind: mc.entityKind,
        entityLabel: mc.entityLabel,
        sourceSettingSummary: mc.sourceSettingSummary,
        targetSettingSummary: mc.targetSettingSummary,
        evalRunId: params.runId,
      },
    );
    const probeDurationMs = Date.now() - probeStart;
    const probe: ReferenceFidelityProbeResult =
      probeResp.ok && probeResp.data
        ? probeResp.data
        : {
            available: false,
            model: 'd1-omni:2b',
            sourceSwatches: [],
            targetSwatches: [],
            imagesSentToJudge: { identity: 0, wearerFaceBleed: 0, bleed: 0 },
            durationMs: probeDurationMs,
            note: probeResp.error ?? 'Probe unavailable.',
          };

    const scored = scoreReferenceFidelityTrial({
      entityKind: mc.entityKind,
      hasWearerBBox: Boolean(wearerCrop?.cacheKey),
      probe,
    });

    const audit: ReferenceFidelityAuditMetrics = {
      caseId: mc.id,
      fixtureId: mc.fixtureId,
      entityKind: mc.entityKind,
      entityLabel: mc.entityLabel,
      armId: item.armId,
      ...(refMode !== null ? { mode: refMode } : {}),
      promptMode,
      sourceCacheKey: rawCrop.cacheKey,
      derivedCacheKey: derived?.cacheKey,
      wearerCacheKey: wearerCrop?.cacheKey,
      derivedRefUrl: derived?.artifactUrl,
      sourceCropUrl: rawCrop.artifactUrl,
      renderFileName: renderRes.fileName,
      targetBBox: mc.targetBBox,
      targetSettingSummary: mc.targetSettingSummary,
      sourceSettingSummary: mc.sourceSettingSummary,
      backdropHex: derived?.backdropHex ?? '#808080',
      resolvedBiRefNetNode: derived?.resolvedBiRefNetNode ?? null,
      resolvedBiRefNetModel: derived?.resolvedBiRefNetModel ?? null,
      ...(qwenExpanded?.expandedPromptJson
        ? { qwenExpandedPrompt: qwenExpanded.expandedPromptJson }
        : {}),
      workflowKind: renderRes.workflowKind,
      referenceImageCount: renderRes.referenceImageCount,
      promptSchemaKind: schemaKind,
      phaseDurationsMs: {
        deriveMs: derived?.durationMs ?? 0,
        expandMs: qwenExpanded?.durationMs ?? 0,
        renderMs: renderRes.renderMs,
        probeMs: probeDurationMs,
      },
      ...scored.auditPatch,
    };

    finalTrials.push({
      id: item.trialId,
      runId: params.runId,
      suiteId: REFERENCE_FIDELITY_SUITE_ID,
      caseId: mc.id,
      strategyId: item.armId,
      trialIndex: item.trialIndex,
      seed: item.seed,
      stimulus: 'static-json',
      status: probe.available ? (scored.passed ? 'passed' : 'failed') : 'passed',
      schemaValid: true,
      coherencyConflictCount: 0,
      compactChars: promptUsed.length,
      estimatedTokens: Math.round(promptUsed.length / 3.4),
      durationMs:
        (derived?.durationMs ?? 0) +
        (qwenExpanded?.durationMs ?? 0) +
        renderRes.renderMs +
        probeDurationMs,
      renderDurationMs: renderRes.renderMs,
      cacheHit: Boolean(derived?.cacheHit) || Boolean(renderRes.renderCacheHit),
      compositeScore: scored.compositeScore,
      scoreBreakdown: scored.scoreBreakdown,
      compiledPrompt: promptUsed,
      imageUrl: renderRes.imageUrl,
      ...(renderRes.diskImagePath ? { diskImagePath: renderRes.diskImagePath } : {}),
      ...(derived?.artifactUrl ? { derivedRefUrl: derived.artifactUrl } : {}),
      referenceFidelityAudit: audit,
      ...(probe.note ? { llmSummary: probe.note } : {}),
      completedAt: new Date().toISOString(),
    });
    completed += 1;
    const liftedNow = attachLiftAcrossTrials(finalTrials);
    const finalizedIds = new Set(liftedNow.map((t) => t.id));
    const mergedWave5Trials = [
      ...liftedNow,
      ...currentRun.trials.filter((t) => !finalizedIds.has(t.id)),
    ];
    currentRun = {
      ...currentRun,
      trials: mergedWave5Trials,
      summaries: summarizeEvalTrials(
        mergedWave5Trials,
        params.config.targetK,
        params.allSuites,
        params.baselines,
      ),
    };
    params.callbacks.onRunUpdated(currentRun);
  }

  const liftedTrials = attachLiftAcrossTrials(finalTrials);
  const completedRun: EvalRunRecord = {
    ...currentRun,
    status: params.callbacks.isCancelled?.() ? 'cancelled' : 'completed',
    completedAt: new Date().toISOString(),
    trials: liftedTrials,
    summaries: summarizeEvalTrials(
      liftedTrials,
      params.config.targetK,
      params.allSuites,
      params.baselines,
    ),
  };
  params.callbacks.onRunUpdated(completedRun);
  return completedRun;
}

/**
 * Standalone Wave 5 re-scorer: re-runs `POST /api/evals/reference-probe` against persisted
 * disk artifacts without re-invoking ComfyUI.
 */
export async function rescoreReferenceFidelityRun(params: {
  readonly run: EvalRunRecord;
  readonly allSuites: readonly EvalSuiteSpec[];
  readonly baselines: Readonly<Record<string, EvalSuiteBaseline>>;
  readonly fetchImpl?: typeof fetch;
  readonly onProgress?: (label: string) => void;
}): Promise<EvalRunRecord> {
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const rescored: EvalTrialRecord[] = [];

  for (const trial of params.run.trials) {
    const audit = trial.referenceFidelityAudit;
    if (!audit || trial.status === 'skipped' || !audit.sourceCacheKey || !audit.renderFileName) {
      rescored.push(trial);
      continue;
    }

    params.onProgress?.(`Re-scoring ${audit.caseId} · ${audit.armId}`);
    const probeResp = await postJson<ReferenceFidelityProbeResult>(
      fetchImpl,
      '/api/evals/reference-probe',
      {
        sourceCacheKey: audit.sourceCacheKey,
        ...(audit.wearerCacheKey ? { wearerCacheKey: audit.wearerCacheKey } : {}),
        runId: params.run.runId,
        renderFileName: audit.renderFileName,
        targetBBox: audit.targetBBox,
        entityKind: audit.entityKind,
        entityLabel: audit.entityLabel,
        sourceSettingSummary: audit.sourceSettingSummary,
        targetSettingSummary: audit.targetSettingSummary,
        evalRunId: params.run.runId,
      },
    );

    if (!probeResp.ok || !probeResp.data) {
      rescored.push(trial);
      continue;
    }

    const scored = scoreReferenceFidelityTrial({
      entityKind: audit.entityKind,
      hasWearerBBox: Boolean(audit.wearerCacheKey),
      probe: probeResp.data,
    });

    rescored.push({
      ...trial,
      status: probeResp.data.available ? (scored.passed ? 'passed' : 'failed') : trial.status,
      compositeScore: scored.compositeScore,
      scoreBreakdown: scored.scoreBreakdown,
      referenceFidelityAudit: {
        ...audit,
        ...scored.auditPatch,
      },
      ...(probeResp.data.note ? { llmSummary: probeResp.data.note } : {}),
      completedAt: new Date().toISOString(),
    });
  }

  const lifted = attachLiftAcrossTrials(rescored);
  return {
    ...params.run,
    trials: lifted,
    summaries: summarizeEvalTrials(
      lifted,
      params.run.config.targetK,
      params.allSuites,
      params.baselines,
    ),
  };
}
