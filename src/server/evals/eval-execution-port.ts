/**
 * In-process server execution port decoupling `EvalJobOrchestrator` and wave executors
 * from HTTP loopback and `VisionQueueManager`.
 *
 * Tests inject deterministic fake `EvalExecutionPort` implementations with zero real GPUs.
 */
import type { EvalRunInputBundle, EvalStagedFixtureAsset } from '../../evals/eval-queue-types.js';
import { extractBoxPalette } from '../../harvest/oklab-color.js';
import type {
  BatchComparisonRequest,
  BatchComparisonResult,
  CandidateConfirmationRequest,
  CandidateConfirmationResult,
  HarvestObservation,
  MultiRefProbeRequest,
  MultiRefProbeResult,
  MultiRefPromptExpandRequest,
  MultiRefPromptExpandResponse,
  ReferenceDerivationRequest,
  ReferenceDerivationResponse,
  ReferenceFidelityProbeRequest,
  ReferenceFidelityProbeResult,
  SingleImageExtractionRequest,
} from '../../schema/harvest-types.js';
import type { EvalPixelAuditMetrics, EvalTrialRecord } from '../../state/eval-metrics.js';
import type { ComfyUiClient } from '../comfyui-client.js';
import { auditRenderedPng } from '../eval-image-auditor.js';
import type { EvalResultsStorage } from '../eval-results-storage.js';
import type { HarvestFixturesStorage } from '../harvest-fixtures-storage.js';
import type {
  OllamaClient,
  SeedMergeJudgeRequest,
  SeedMergeJudgeResult,
} from '../ollama-client.js';
import { decodePngToRgba } from '../png-codec.js';
import type { ReferenceDeriver } from '../reference-deriver.js';
import { runReferenceFidelityProbe } from '../reference-fidelity-probe.js';
import { runMultiReferenceProbe } from '../reference-multi-probe.js';
import { expandMultiReferencePromptWithQwen } from '../reference-prompt-expander.js';
import {
  SeedMergeError,
  type SeedMergeRequest,
  type SeedMergeResponse,
} from '../seed-merge-engine.js';
import type { LocalVisionExtractor } from '../vision-extractor.js';
import type { EvalStagingStore } from './eval-staging-store.js';

export interface EvalStepContext {
  readonly jobId: string;
  readonly runId: string;
  readonly stepKey: string;
  readonly seed: number;
  readonly signal: AbortSignal;
  readonly resumePromptId?: string;
  readonly onPromptSubmitted: (promptId: string) => Promise<void>;
}

export interface EvalRenderResult {
  readonly promptId: string;
  readonly pngBytes: Uint8Array;
  readonly seed: number;
}

export interface EvalVramHandoffResult {
  readonly target: 'ollama-unload-all' | 'comfy-free';
  readonly ok: boolean;
  readonly durationMs: number;
  readonly unloadedModels?: readonly string[];
  readonly error?: string;
}

export interface EvalExecutionPort {
  getComfyQueueDepth(): Promise<number>;
  unloadAllOllamaModels(signal?: AbortSignal): Promise<EvalVramHandoffResult>;
  freeComfyMemory(signal?: AbortSignal): Promise<EvalVramHandoffResult>;
  findComfyPromptByStepKey(
    stepKey: string,
    maxHistoryItems?: number,
  ): Promise<{
    readonly promptId: string;
    readonly state: 'running' | 'pending' | 'completed';
  } | null>;
  cancelComfyPrompts(promptIds: readonly string[]): Promise<{
    readonly deletedPending: number;
    readonly interruptedRunning: boolean;
  }>;

  expandPromptToDraft(
    prompt: string,
    modelId: string | undefined,
    ctx: EvalStepContext,
  ): Promise<{
    readonly compactJson: string;
    readonly schemaValid: boolean;
    readonly durationMs: number;
  }>;

  runComfyMagicPrompt(
    prompt: string,
    width: number,
    height: number,
    ctx: EvalStepContext,
  ): Promise<{ readonly promptId: string; readonly caption: string; readonly durationMs: number }>;

  submitAndWaitImageRender(
    compactPrompt: string,
    options: {
      readonly width: number;
      readonly height: number;
      readonly steps: number;
      readonly seed: number;
      readonly operation?: 'generate' | 'edit' | 'remix';
      readonly referencePngBytes?: readonly Uint8Array[];
      readonly useMagicPromptLora?: boolean;
    },
    ctx: EvalStepContext,
  ): Promise<EvalRenderResult>;

  measureElementPalettesFromPng(
    pngBytes: Uint8Array,
    boxes: readonly (readonly [number, number, number, number])[],
  ): Promise<readonly (readonly string[])[]>;

  auditPng(
    afterPngBytes: Uint8Array,
    expectedPalette: readonly string[],
    beforePngBytes?: Uint8Array,
  ): Promise<EvalPixelAuditMetrics | null>;

  loadFixtureBytes(
    fixture: EvalStagedFixtureAsset,
    role: 'measure_png8' | 'vision_webp1024',
  ): Promise<Uint8Array | null>;

  saveTrialArtifact(
    runId: string,
    fileName: string,
    pngBytes: Uint8Array,
    startedAt?: string,
  ): Promise<{ readonly url?: string; readonly diskImagePath?: string }>;

  copyCachedTrialArtifact(
    sourceRunId: string,
    fileName: string,
    targetRunId: string,
    targetStartedAt?: string,
  ): Promise<{ readonly copied: boolean; readonly url?: string; readonly diskImagePath?: string }>;

  mergeSeed?(
    request: SeedMergeRequest,
    ctx: EvalStepContext,
  ): Promise<
    | { readonly ok: true; readonly response: SeedMergeResponse; readonly durationMs: number }
    | {
        readonly ok: false;
        readonly statusCode: number;
        readonly rejectReason?: string;
        readonly error: string;
        readonly durationMs: number;
      }
  >;

  judgeSeedMerge?(
    request: SeedMergeJudgeRequest,
    ctx: EvalStepContext,
  ): Promise<SeedMergeJudgeResult | null>;

  judgeClusterLabelPairs?(
    pairs: readonly {
      readonly pairKey: string;
      readonly kind: string;
      readonly labelA: string;
      readonly descA?: string;
      readonly labelB: string;
      readonly descB?: string;
    }[],
    ctx: EvalStepContext,
  ): Promise<{
    readonly available: boolean;
    readonly model: string;
    readonly scores: Readonly<Record<string, number>>;
    readonly durationMs: number;
    readonly note?: string;
  } | null>;

  extractVisionSingle?(
    req: SingleImageExtractionRequest,
    ctx: EvalStepContext,
  ): Promise<HarvestObservation>;

  compareVisionBatch?(
    req: BatchComparisonRequest,
    ctx: EvalStepContext,
  ): Promise<BatchComparisonResult>;

  confirmVisionCandidates?(
    req: CandidateConfirmationRequest,
    ctx: EvalStepContext,
  ): Promise<CandidateConfirmationResult>;

  deriveReferencePlate?(
    req: ReferenceDerivationRequest,
    ctx: EvalStepContext,
  ): Promise<ReferenceDerivationResponse>;

  readDerivedPlateBytes?(cacheKey: string, fileName?: string): Promise<Uint8Array | null>;

  probeReferenceFidelity?(
    req: ReferenceFidelityProbeRequest,
    ctx: EvalStepContext,
  ): Promise<ReferenceFidelityProbeResult>;

  expandMultiReferencePrompt?(
    req: MultiRefPromptExpandRequest,
    ctx: EvalStepContext,
  ): Promise<MultiRefPromptExpandResponse>;

  probeMultiReferenceFidelity?(
    req: MultiRefProbeRequest,
    ctx: EvalStepContext,
  ): Promise<MultiRefProbeResult>;

  runSidecarEquivalenceCheck?(
    bundle: EvalRunInputBundle,
    trials: readonly EvalTrialRecord[],
    ctx: EvalStepContext,
  ): Promise<readonly EvalTrialRecord[]>;
}

export interface LocalEvalExecutionPortDeps {
  readonly ollamaClient: OllamaClient;
  readonly comfyClient: ComfyUiClient;
  readonly referenceDeriver?: ReferenceDeriver;
  readonly visionExtractor?: LocalVisionExtractor;
  readonly fixturesStorage?: HarvestFixturesStorage;
  readonly stagingStore: EvalStagingStore;
  readonly resultsStorage: EvalResultsStorage;
  readonly pollIntervalMs?: number;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function normalizePromptToCompactJson(
  raw: string,
  fallbackPrompt: string,
): {
  readonly compactJson: string;
  readonly schemaValid: boolean;
} {
  const trimmed = raw.trim();
  const candidates: string[] = [trimmed];
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const hasCore =
          typeof parsed.high_level_description === 'string' &&
          typeof parsed.style_description === 'object' &&
          typeof parsed.compositional_deconstruction === 'object';
        return { compactJson: JSON.stringify(parsed), schemaValid: hasCore };
      }
    } catch {
      // try next candidate
    }
  }
  return { compactJson: fallbackPrompt, schemaValid: false };
}

export function createLocalEvalExecutionPort(deps: LocalEvalExecutionPortDeps): EvalExecutionPort {
  const pollMs = deps.pollIntervalMs ?? 500;

  return {
    async getComfyQueueDepth(): Promise<number> {
      try {
        const status = await deps.comfyClient.getQueueStatus(800);
        return status.runningCount + status.pendingCount;
      } catch {
        return 0;
      }
    },

    async unloadAllOllamaModels(signal?: AbortSignal): Promise<EvalVramHandoffResult> {
      const started = Date.now();
      const unloadedModels: string[] = [];
      try {
        let modelNames: string[] = [];
        try {
          const psRes = await fetch(`${deps.ollamaClient.baseUrl}/api/ps`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: signal ?? AbortSignal.timeout(5_000),
          });
          if (psRes.ok) {
            const psJson = (await psRes.json()) as {
              models?: Array<{ name?: string; model?: string }>;
            };
            modelNames = (psJson.models ?? [])
              .map((m) => m.name ?? m.model ?? '')
              .filter((n) => n.trim().length > 0);
          }
        } catch {
          // Fall back to configured normalizeModel
        }
        if (modelNames.length === 0) {
          modelNames = [deps.ollamaClient.normalizeModel];
        }
        for (const name of new Set(modelNames)) {
          await deps.ollamaClient.unloadModel(name, signal).catch(() => {});
          unloadedModels.push(name);
        }
        return {
          target: 'ollama-unload-all',
          ok: true,
          durationMs: Date.now() - started,
          unloadedModels,
        };
      } catch (error) {
        return {
          target: 'ollama-unload-all',
          ok: false,
          durationMs: Date.now() - started,
          error: error instanceof Error ? error.message : 'Failed to unload Ollama models.',
        };
      }
    },

    async freeComfyMemory(signal?: AbortSignal): Promise<EvalVramHandoffResult> {
      const started = Date.now();
      const outcome = await deps.comfyClient.freeMemory(signal);
      return {
        target: 'comfy-free',
        ok: outcome.ok,
        durationMs: Date.now() - started,
        ...(outcome.error ? { error: outcome.error } : {}),
      };
    },

    async findComfyPromptByStepKey(stepKey: string, maxHistoryItems = 32) {
      return deps.comfyClient.findPromptByEvalStepKey(stepKey, maxHistoryItems);
    },

    async cancelComfyPrompts(promptIds: readonly string[]) {
      return deps.comfyClient.cancelPrompts(promptIds);
    },

    async expandPromptToDraft(prompt, modelId, _ctx) {
      const started = Date.now();
      const result = await deps.ollamaClient.expandPromptToDraft({
        prompt,
        ...(modelId ? { model: modelId } : {}),
        allowFallback: false,
      });
      const compactJson = JSON.stringify(result.expandedDraft.caption);
      const normalized = normalizePromptToCompactJson(compactJson, prompt);
      return {
        compactJson: normalized.compactJson,
        schemaValid: normalized.schemaValid || Boolean(result.expandedDraft),
        durationMs: Date.now() - started,
      };
    },

    async runComfyMagicPrompt(prompt, width, height, ctx) {
      const started = Date.now();
      const result = await deps.comfyClient.runMagicPrompt({
        shortPrompt: prompt,
        width,
        height,
        seed: ctx.seed,
        signal: ctx.signal,
        resumePromptId: ctx.resumePromptId,
        evalExtraData: {
          jobId: ctx.jobId,
          runId: ctx.runId,
          stepKey: ctx.stepKey,
          seed: ctx.seed,
        },
        onPromptSubmitted: ctx.onPromptSubmitted,
      });
      return {
        promptId: result.promptId,
        caption: result.caption,
        durationMs: Date.now() - started,
      };
    },

    async submitAndWaitImageRender(compactPrompt, options, ctx) {
      let promptId: string;
      let resolvedSeed = options.seed;
      if (ctx.resumePromptId) {
        promptId = ctx.resumePromptId;
      } else {
        const submitted = await deps.comfyClient.submitGenerateJob({
          model: 'ideogram-4.6-dev-fp8',
          compactPrompt,
          width: options.width,
          height: options.height,
          steps: options.steps,
          seed: options.seed,
          operation: options.operation ?? 'generate',
          ...(options.referencePngBytes && options.referencePngBytes.length > 0
            ? {
                referenceImages: options.referencePngBytes.map((bytes, idx) => ({
                  bytes,
                  fileName: `eval_ref_${ctx.stepKey}_${idx}.png`,
                  mimeType: 'image/png' as const,
                })),
              }
            : {}),
          useMagicPromptLora: options.useMagicPromptLora,
          evalExtraData: {
            jobId: ctx.jobId,
            runId: ctx.runId,
            stepKey: ctx.stepKey,
            seed: options.seed,
          },
          onPromptSubmitted: ctx.onPromptSubmitted,
        });
        promptId = submitted.jobId;
        resolvedSeed = submitted.seed;
      }

      const deadline = Date.now() + 600_000;
      while (Date.now() < deadline) {
        if (ctx.signal.aborted) {
          await deps.comfyClient.cancelPrompts([promptId]).catch(() => {});
          throw new DOMException(`Eval render ${promptId} aborted.`, 'AbortError');
        }
        const status = await deps.comfyClient.getJobStatus(promptId, {
          fallbackSeed: resolvedSeed,
        });
        if (status.status === 'done' && status.imageId) {
          const file = await deps.comfyClient.fetchImageFile(status.imageId);
          return { promptId, pngBytes: file.bytes, seed: status.seed ?? resolvedSeed };
        }
        if (status.status === 'error' || status.status === 'cancelled') {
          throw new Error(status.error ?? `ComfyUI job ${promptId} ended as ${status.status}.`);
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }
      throw new Error(`Timed out waiting for render job ${promptId}.`);
    },

    async measureElementPalettesFromPng(pngBytes, boxes) {
      await yieldEventLoop();
      const decoded = decodePngToRgba(pngBytes);
      const palettes = boxes.map((box) =>
        extractBoxPalette(decoded.rgba, decoded.width, decoded.height, box),
      );
      await yieldEventLoop();
      return palettes;
    },

    async auditPng(afterPngBytes, expectedPalette, beforePngBytes) {
      await yieldEventLoop();
      try {
        const result = auditRenderedPng({
          pngBytes: afterPngBytes,
          globalPalette: expectedPalette,
          ...(beforePngBytes ? { beforePngBytes } : {}),
        });
        await yieldEventLoop();
        return result;
      } catch {
        return null;
      }
    },

    async loadFixtureBytes(fixture, role) {
      const hash =
        role === 'measure_png8' ? fixture.measurePng8Sha256 : fixture.visionWebp1024Sha256;
      if (hash) {
        const blob = await deps.stagingStore.readBlob(hash);
        if (blob) return blob.bytes;
      }
      if (fixture.diskFixtureId && deps.fixturesStorage) {
        const disk = await deps.fixturesStorage
          .readFixtureFile(fixture.diskFixtureId)
          .catch(() => null);
        if (disk) return disk.bytes;
      }
      return null;
    },

    async saveTrialArtifact(runId, fileName, pngBytes, startedAt) {
      const saved = await deps.resultsStorage.saveTrialArtifact(
        runId,
        fileName,
        pngBytes,
        startedAt,
      );
      if (!saved.persistedToDisk) return {};
      return {
        url: `/api/evals/runs/${encodeURIComponent(runId)}/files/${encodeURIComponent(fileName)}`,
        ...(saved.diskImagePath ? { diskImagePath: saved.diskImagePath } : {}),
      };
    },

    async copyCachedTrialArtifact(sourceRunId, fileName, targetRunId, targetStartedAt) {
      return deps.resultsStorage.copyTrialArtifactFromRun(
        sourceRunId,
        fileName,
        targetRunId,
        targetStartedAt,
      );
    },

    async mergeSeed(request, ctx) {
      const started = Date.now();
      try {
        const response = await deps.ollamaClient.mergeSeed(request, ctx.signal);
        return { ok: true, response, durationMs: Date.now() - started };
      } catch (error) {
        if (error instanceof SeedMergeError) {
          return {
            ok: false,
            statusCode: error.statusCode,
            rejectReason: error.rejectReason,
            error: error.message,
            durationMs: Date.now() - started,
          };
        }
        return {
          ok: false,
          statusCode: 503,
          rejectReason: 'internal_error',
          error: error instanceof Error ? error.message : 'Failed to merge seed via Ollama.',
          durationMs: Date.now() - started,
        };
      }
    },

    async judgeSeedMerge(request, ctx) {
      try {
        return await deps.ollamaClient.judgeSeedMerge(request, ctx.signal);
      } catch {
        return null;
      }
    },

    async judgeClusterLabelPairs(pairs, ctx) {
      try {
        return await deps.ollamaClient.judgeClusterLabelPairs(pairs, ctx.signal);
      } catch {
        return null;
      }
    },

    async extractVisionSingle(req, ctx) {
      if (!deps.visionExtractor) {
        throw new Error('Local vision extractor is not configured on this server.');
      }
      return deps.visionExtractor.extractSingle(req, ctx.signal, undefined, {
        onPromptSubmitted: ctx.onPromptSubmitted,
        resumePromptId: ctx.resumePromptId,
        evalExtraData: {
          jobId: ctx.jobId,
          runId: ctx.runId,
          stepKey: ctx.stepKey,
          seed: ctx.seed,
        },
      });
    },

    async compareVisionBatch(req, ctx) {
      if (!deps.visionExtractor) {
        throw new Error('Local vision extractor is not configured on this server.');
      }
      return deps.visionExtractor.compareBatch(req, ctx.signal);
    },

    async confirmVisionCandidates(req, ctx) {
      if (!deps.visionExtractor) {
        throw new Error('Local vision extractor is not configured on this server.');
      }
      return deps.visionExtractor.confirmCandidates(req, ctx.signal);
    },

    async deriveReferencePlate(req, ctx) {
      if (!deps.referenceDeriver) {
        throw new Error('Reference deriver is not configured on this server.');
      }
      return deps.referenceDeriver.derive(req, ctx.signal, {
        onPromptSubmitted: ctx.onPromptSubmitted,
        resumePromptId: ctx.resumePromptId,
        evalExtraData: {
          jobId: ctx.jobId,
          runId: ctx.runId,
          stepKey: ctx.stepKey,
          seed: ctx.seed,
        },
      });
    },

    async readDerivedPlateBytes(cacheKey, fileName = 'rgb.png') {
      if (!deps.referenceDeriver) return null;
      const file = await deps.referenceDeriver.readCachedArtifact(cacheKey, fileName);
      return file?.bytes ?? null;
    },

    async probeReferenceFidelity(req, ctx) {
      if (!deps.referenceDeriver) {
        throw new Error('Reference deriver is not configured on this server.');
      }
      return runReferenceFidelityProbe(
        req,
        {
          deriver: deps.referenceDeriver,
          evalStorage: deps.resultsStorage,
          ollamaClient: deps.ollamaClient,
        },
        ctx.signal,
      );
    },

    async expandMultiReferencePrompt(req, ctx) {
      return expandMultiReferencePromptWithQwen(
        req,
        {
          baseUrl: deps.ollamaClient.baseUrl,
          normalizeModel: deps.ollamaClient.normalizeModel,
          apiKey: process.env.OLLAMA_API_KEY,
        },
        ctx.signal,
      );
    },

    async probeMultiReferenceFidelity(req, ctx) {
      if (!deps.referenceDeriver) {
        throw new Error('Reference deriver is not configured on this server.');
      }
      return runMultiReferenceProbe(
        req,
        {
          deriver: deps.referenceDeriver,
          evalStorage: deps.resultsStorage,
          ollamaClient: deps.ollamaClient,
        },
        ctx.signal,
      );
    },
  };
}
