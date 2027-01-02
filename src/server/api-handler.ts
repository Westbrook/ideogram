import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseIdeogramFormData } from '../form/ideogram-form-codec.js';
import { createLocalEvalExecutionPort, type EvalExecutionPort } from './evals/eval-execution-port.js';
import {
  type EvalJobOrchestrator,
  getOrCreateLocalEvalRuntime,
} from './evals/eval-job-orchestrator.js';
import { handleEvalsOrchestrationRoute } from './evals-api-routes.js';
import {
  detectRasterImageMimeType,
  HARVEST_PHASE2_DEFAULTS,
  HARVEST_PROMPT_VERSION,
  isVisionBatchSplitReason,
  MAX_SIDECAR_PAIRS_PER_REQUEST,
  type ReferenceDerivationRequest,
  type MultiRefManifest,
  type MultiRefProbeRequest,
  type ReferenceFidelityManifest,
  type ReferenceFidelityProbeRequest,
  type ReferencePromptExpandRequest,
  type SidecarSemanticField,
  type SidecarSemanticPairRequest,
  VISION_QUEUE_LIMITS,
  type VisionJobConfigPayload,
  type VisionStatusResponse,
} from '../schema/harvest-types.js';
import type {
  AspectRatioPreset,
  ElementTypographyStyle,
  IdeogramBBox,
  IdeogramFormDraft,
  StyleBranch,
} from '../schema/ideogram-types.js';
import {
  compileAndValidateFormDraft,
  validateCaptionPayload,
} from '../schema/ideogram-validator.js';
import type { EvalRunRecord, EvalSuiteBaseline } from '../state/eval-metrics.js';
import { parseElementsRouteQuery } from '../state/generation-routing.js';
import {
  analyzePromptCoherency,
  createLedgerFromDraft,
  type PromptCoherencyAdvisory,
  parseElementBBox,
  type RemovedElementRecord,
} from '../state/prompt-coherency.js';
import { resolveElementTypography } from '../state/typography-helpers.js';
import { parseUiPrefsCookieHeader } from '../state/ui-prefs-cookie.js';
import {
  ComfyUiApiError,
  type ComfyUiBinaryAttachment,
  ComfyUiClient,
  type ComfyUiClientConfig,
  decodeComfyImageId,
} from './comfyui-client.js';
import {
  DiffusionBearApiError,
  DiffusionBearClient,
  type DiffusionBearClientConfig,
} from './diffusionbear-client.js';
import { auditRenderedPng } from './eval-image-auditor.js';
import { EvalResultsStorage } from './eval-results-storage.js';
import {
  acquireEvalLease,
  acquireInteractiveLease,
  extendInteractiveGraceWindow,
  isExternalInteractiveLeaseActive,
} from './gpu-lease.js';
import { HarvestFixtureError, HarvestFixturesStorage } from './harvest-fixtures-storage.js';
import {
  type IdeogramApiAttachmentFiles,
  IdeogramApiClient,
  type IdeogramApiClientConfig,
  IdeogramCloudApiError,
} from './ideogram-api-client.js';
import {
  type ArtboardRemixSource,
  type ArtboardSearchCandidate,
  OllamaApiError,
  OllamaClient,
  type OllamaClientConfig,
  type SeedMergeJudgeRequest,
} from './ollama-client.js';
import { isPngMagicBytes } from './png-codec.js';
import {
  EvalDerivedCacheStore,
  ReferenceDerivationError,
  ReferenceDeriver,
} from './reference-deriver.js';
import {
  deriveGroundTruthClustersFromFixtures,
  type HarvestClusteringManifest,
  type HarvestClusteringManifestSet,
  type RawManifestFixtureLike,
  validateHarvestClusteringManifest,
} from '../state/harvest-clustering-eval-suite.js';
import { runReferenceFidelityProbe } from './reference-fidelity-probe.js';
import { runMultiReferenceProbe } from './reference-multi-probe.js';
import {
  expandReferencePromptWithQwen,
  ReferencePromptExpandError,
} from './reference-prompt-expander.js';
import { isSeedMergeKind, SeedMergeError, validateSeedMergeRequest } from './seed-merge-engine.js';
import {
  type RenderBoardsDocumentOptions,
  type RenderCanvasDocumentOptions,
  type RenderCanvasProDocumentOptions,
  type RenderDocumentOptions,
  type RenderEvalsDocumentOptions,
  type RenderGenerationsDocumentOptions,
  type RenderHarvestDocumentOptions,
  renderBoardsProHtmlDocument,
  renderBoardsStudioHtmlDocument,
  renderCanvasProHtmlDocument,
  renderCanvasStudioHtmlDocument,
  renderEvalsHtmlDocument,
  renderGenerationsHtmlDocument,
  renderHarvestHtmlDocument,
  renderStudioHtmlDocument,
} from './ssr-entry.js';
import {
  LocalVisionExtractor,
  type LocalVisionExtractorConfig,
  VisionExtractionError,
} from './vision-extractor.js';
import {
  getOrCreateProcessVisionQueue,
  type QueuedJobInput,
  type VisionQueueManager,
} from './vision-queue.js';

export interface IdeogramServerOptions {
  readonly localBackend?: 'comfyui' | 'diffusionbear';
  readonly comfyUi?: ComfyUiClientConfig;
  readonly diffusionBear?: DiffusionBearClientConfig;
  readonly ideogramApi?: IdeogramApiClientConfig;
  readonly ollama?: OllamaClientConfig;
  readonly enableAsyncVisionQueue?: boolean;
  readonly enableLocalEvalQueue?: boolean;
  readonly evalRuntimeDir?: string;
  readonly evalExecutionPort?: EvalExecutionPort;
  readonly evalOrchestrator?: EvalJobOrchestrator;
  readonly nowMs?: () => number;
  readonly vision?: LocalVisionExtractorConfig;
  readonly visionQueue?: VisionQueueManager;
  readonly harvestFixturesDir?: string;
  readonly evalsResultsDir?: string;
  readonly derivedCacheDir?: string;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
  readonly canvasClientScriptSrc?: string;
  readonly canvasExtraHeadTags?: string;
  readonly boardsClientScriptSrc?: string;
  readonly boardsExtraHeadTags?: string;
  readonly generationsClientScriptSrc?: string;
  readonly generationsExtraHeadTags?: string;
  readonly canvasProClientScriptSrc?: string;
  readonly canvasProExtraHeadTags?: string;
  readonly boardsProClientScriptSrc?: string;
  readonly boardsProExtraHeadTags?: string;
  readonly evalsClientScriptSrc?: string;
  readonly evalsExtraHeadTags?: string;
  readonly harvestClientScriptSrc?: string;
  readonly harvestExtraHeadTags?: string;
}

function isCrossSiteVisionRequest(request: Request, url: URL): boolean {
  const secFetchSite = (request.headers.get('sec-fetch-site') ?? '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') return true;
  const origin = request.headers.get('origin');
  if (origin && origin !== 'null') {
    try {
      if (new URL(origin).origin !== url.origin) return true;
    } catch {
      return true;
    }
  } else if (origin === 'null') {
    return true;
  }
  return false;
}

function visionErrorResponse(error: VisionExtractionError): Response {
  return jsonResponse(
    {
      code: error.code,
      message: error.message,
      provider: error.provider,
      modelId: error.modelId,
    },
    error.statusCode,
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function htmlResponse(markup: string, status = 200): Response {
  return new Response(markup, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function prefersHtmlResponse(request: Request): boolean {
  const accept = (request.headers.get('accept') ?? '').toLowerCase();
  if (!accept.includes('text/html')) return false;
  if (!accept.includes('application/json')) return true;
  return accept.indexOf('text/html') < accept.indexOf('application/json');
}

function requestCameFromCanvasPage(request: Request): boolean {
  const referer = request.headers.get('referer') ?? '';
  try {
    const refUrl = new URL(referer);
    return (
      refUrl.pathname === '/canvas' ||
      refUrl.pathname === '/canvas/' ||
      refUrl.pathname === '/canvas.html'
    );
  } catch {
    return false;
  }
}

async function parseIncomingFormData(request: Request): Promise<FormData | null> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (
    contentType.includes('multipart/form-data') ||
    contentType.includes('application/x-www-form-urlencoded')
  ) {
    return request.formData();
  }
  return null;
}

function matchPathParam(pathname: string, prefix: string, suffix = ''): string | null {
  if (!pathname.startsWith(prefix) || !pathname.endsWith(suffix)) return null;
  const raw = pathname.slice(prefix.length, pathname.length - suffix.length);
  if (!raw || raw.includes('/')) return null;
  return decodeURIComponent(raw);
}

function extractAttachmentFiles(formData: FormData): IdeogramApiAttachmentFiles {
  const readFiles = (field: string): File[] =>
    formData
      .getAll(field)
      .filter((entry): entry is File => entry instanceof File && entry.size > 0);
  const rawMask = formData.get('mask') ?? formData.get('mask_image');
  return {
    referenceImages: readFiles('reference_images'),
    maskImage: rawMask instanceof File && rawMask.size > 0 ? rawMask : null,
    styleReferenceImages: readFiles('style_reference_images'),
    characterReferenceImages: readFiles('character_reference_images'),
  };
}

async function filesToComfyAttachments(files: readonly File[]): Promise<ComfyUiBinaryAttachment[]> {
  const results: ComfyUiBinaryAttachment[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength === 0) continue;
    results.push({
      bytes,
      fileName: file.name || `ref_${results.length + 1}.png`,
      mimeType: file.type || 'image/png',
    });
  }
  return results;
}

function getEvalRunComfyJobsMap(): Map<string, Set<string>> {
  const g = globalThis as { __ideogramEvalRunComfyJobs?: Map<string, Set<string>> };
  if (!g.__ideogramEvalRunComfyJobs) {
    g.__ideogramEvalRunComfyJobs = new Map();
  }
  return g.__ideogramEvalRunComfyJobs;
}

function trackEvalRunComfyJob(runId: string, promptId: string): void {
  const normalizedRunId = runId.trim();
  const normalizedPromptId = promptId.trim();
  if (!normalizedRunId || !normalizedPromptId) return;
  const map = getEvalRunComfyJobsMap();
  let set = map.get(normalizedRunId);
  if (!set) {
    set = new Set();
    map.set(normalizedRunId, set);
  }
  set.add(normalizedPromptId);
}

/**
 * Creates a standard Web Fetch `(request: Request) => Promise<Response>` handler
 * compatible with Netlify Functions v2, Vite dev/preview middleware, and Node HTTP.
 */
export function createIdeogramRequestHandler(options?: IdeogramServerOptions) {
  const explicitEnvBackend = (process.env.LOCAL_IMAGE_BACKEND ?? '').trim().toLowerCase();
  const activeBackend: 'comfyui' | 'diffusionbear' =
    options?.localBackend ??
    (explicitEnvBackend === 'diffusionbear'
      ? 'diffusionbear'
      : explicitEnvBackend === 'comfyui'
        ? 'comfyui'
        : options?.diffusionBear && !options?.comfyUi
          ? 'diffusionbear'
          : 'comfyui');

  const comfyClient = new ComfyUiClient(options?.comfyUi);
  const client = new DiffusionBearClient(options?.diffusionBear);
  const ideogramApiClient = new IdeogramApiClient(options?.ideogramApi);
  const ollamaClient = new OllamaClient(options?.ollama);
  const evalStorage = new EvalResultsStorage(options?.evalsResultsDir);
  const fixturesStorage = new HarvestFixturesStorage(options?.harvestFixturesDir);
  const derivedCache = new EvalDerivedCacheStore({ rootDir: options?.derivedCacheDir });
  const referenceDeriver = new ReferenceDeriver({
    sourceResolver: {
      async resolve(req) {
        if (req.sourceImageBase64?.trim()) {
          const clean = req.sourceImageBase64.includes(',')
            ? (req.sourceImageBase64.split(',')[1] ?? '')
            : req.sourceImageBase64;
          const bytes = new Uint8Array(Buffer.from(clean, 'base64'));
          if (bytes.byteLength === 0) {
            throw new ReferenceDerivationError(
              'sourceImageBase64 decoded to zero bytes.',
              400,
              'empty_source_image',
            );
          }
          if (!isPngMagicBytes(bytes)) {
            throw new ReferenceDerivationError(
              'Reference derivation requires 8-bit PNG input bytes.',
              415,
              'unsupported_image_format',
            );
          }
          return {
            bytes,
            sourceHash: createHash('sha256').update(bytes).digest('hex'),
          };
        }
        if (req.fixtureId?.trim()) {
          const fixture = await fixturesStorage.readFixtureFile(req.fixtureId.trim());
          return {
            bytes: fixture.bytes,
            sourceHash: fixture.contentHash,
          };
        }
        throw new ReferenceDerivationError(
          'Expected sourceImageBase64 or fixtureId in derive-reference request.',
          400,
          'missing_source_image',
        );
      },
    },
    artifactStore: derivedCache,
    comfyClient,
    ollama: {
      baseUrl: ollamaClient.baseUrl,
      apiKey: options?.ollama?.apiKey ?? process.env.OLLAMA_API_KEY,
      normalizeModel: ollamaClient.normalizeModel,
      fetchImpl: options?.ollama?.fetchImpl,
    },
  });
  const enableAsyncVisionQueue = options?.enableAsyncVisionQueue !== false;
  const visionExtractor = new LocalVisionExtractor({
    ollamaBaseUrl: options?.ollama?.baseUrl,
    ollamaApiKey: options?.ollama?.apiKey,
    fetchImpl: options?.ollama?.fetchImpl,
    comfyClient,
    ...options?.vision,
  });
  const visionQueue =
    options?.visionQueue ??
    getOrCreateProcessVisionQueue({
      enableAsyncVisionQueue,
      extractor: visionExtractor,
      comfyClient,
    });

  const enableLocalEvalQueue =
    options?.enableLocalEvalQueue ??
    (process.env.NETLIFY !== 'true' && !process.env.AWS_LAMBDA_FUNCTION_NAME);

  const evalRuntimeDir =
    options?.evalRuntimeDir ??
    (options?.evalsResultsDir ? join(options.evalsResultsDir, '.eval-runtime') : undefined);

  const evalOrchestrator: EvalJobOrchestrator | null = !enableLocalEvalQueue
    ? null
    : options?.evalOrchestrator ??
      (() => {
        const isolate = Boolean(options?.evalExecutionPort);
        const rt = getOrCreateLocalEvalRuntime({
          evalsResultsDir: evalStorage.rootDir,
          evalRuntimeDir: evalRuntimeDir ?? 'evals-fixtures/.eval-runtime',
          derivedCacheRootDir: derivedCache.rootDir,
          port: (options?.evalExecutionPort ?? ({} as EvalExecutionPort)),
          visionQueue,
          getLegacyComfyJobsForRun: (runId) => [...(getEvalRunComfyJobsMap().get(runId) ?? [])],
          deleteLegacyComfyJobsForRun: (runId) => {
            getEvalRunComfyJobsMap().delete(runId);
          },
          nowMs: options?.nowMs,
          isolate,
        });
        if (!options?.evalExecutionPort) {
          rt.orchestrator.updateDependencies({
            port: createLocalEvalExecutionPort({
              ollamaClient,
              comfyClient,
              referenceDeriver,
              visionExtractor,
              fixturesStorage,
              stagingStore: rt.stagingStore,
              resultsStorage: rt.resultsStorage,
            }),
          });
        }
        return rt.orchestrator;
      })();

  const listModelsWithCapabilities = async (timeoutMs: number) => {
    const status =
      activeBackend === 'comfyui'
        ? await comfyClient.listModels(timeoutMs)
        : await client.listModels(timeoutMs);
    return {
      ...status,
      activeBackend,
      ideogramApiConfigured: ideogramApiClient.isConfigured,
    };
  };

  const renderDoc = (docOpts?: RenderDocumentOptions): Promise<string> =>
    renderStudioHtmlDocument({
      clientScriptSrc: options?.clientScriptSrc,
      extraHeadTags: options?.extraHeadTags,
      ...docOpts,
    });

  const renderCanvasDoc = (docOpts?: RenderCanvasDocumentOptions): Promise<string> =>
    renderCanvasStudioHtmlDocument({
      clientScriptSrc: options?.canvasClientScriptSrc,
      extraHeadTags: options?.canvasExtraHeadTags,
      ...docOpts,
    });

  const renderBoardsDoc = (docOpts?: RenderBoardsDocumentOptions): Promise<string> =>
    renderBoardsStudioHtmlDocument({
      clientScriptSrc: options?.boardsClientScriptSrc,
      extraHeadTags: options?.boardsExtraHeadTags,
      ...docOpts,
    });

  const renderGenerationsDoc = (docOpts?: RenderGenerationsDocumentOptions): Promise<string> =>
    renderGenerationsHtmlDocument({
      clientScriptSrc: options?.generationsClientScriptSrc,
      extraHeadTags: options?.generationsExtraHeadTags,
      ...docOpts,
    });

  const renderCanvasProDoc = (docOpts?: RenderCanvasProDocumentOptions): Promise<string> =>
    renderCanvasProHtmlDocument({
      clientScriptSrc: options?.canvasProClientScriptSrc,
      extraHeadTags: options?.canvasProExtraHeadTags,
      ...docOpts,
    });

  const renderBoardsProDoc = (docOpts?: RenderBoardsDocumentOptions): Promise<string> =>
    renderBoardsProHtmlDocument({
      clientScriptSrc: options?.boardsProClientScriptSrc,
      extraHeadTags: options?.boardsProExtraHeadTags,
      ...docOpts,
    });

  const renderEvalsDoc = (docOpts?: RenderEvalsDocumentOptions): Promise<string> =>
    renderEvalsHtmlDocument({
      clientScriptSrc: options?.evalsClientScriptSrc,
      extraHeadTags: options?.evalsExtraHeadTags,
      ...docOpts,
    });

  const renderHarvestDoc = (docOpts?: RenderHarvestDocumentOptions): Promise<string> =>
    renderHarvestHtmlDocument({
      clientScriptSrc: options?.harvestClientScriptSrc,
      extraHeadTags: options?.harvestExtraHeadTags,
      ...docOpts,
    });

  const dispatchRequest = async function handleIdeogramRequest(
    request: Request,
  ): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    const uiPrefsCookie = parseUiPrefsCookieHeader(request.headers.get('cookie'));

    // 1. SSR Form Studio Root (`GET /`)
    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const modelsStatus = await listModelsWithCapabilities(800);
      const html = await renderDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          modelsStatus,
        },
      });
      return htmlResponse(html, 200);
    }

    // 1b. SSR Canvas Design Studio (`GET /canvas`)
    if (
      method === 'GET' &&
      (pathname === '/canvas' || pathname === '/canvas/' || pathname === '/canvas.html')
    ) {
      const [modelsStatus, ollamaStatus] = await Promise.all([
        listModelsWithCapabilities(800),
        ollamaClient.getStatus(800),
      ]);
      const html = await renderCanvasDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          modelsStatus,
          ollamaStatus,
          initialUiPrefs: uiPrefsCookie.canvas,
        },
      });
      return htmlResponse(html, 200);
    }

    // 1c. SSR Multi-Document Canvas Studio (`GET /boards`)
    if (
      method === 'GET' &&
      (pathname === '/boards' || pathname === '/boards/' || pathname === '/boards.html')
    ) {
      const [modelsStatus, ollamaStatus] = await Promise.all([
        listModelsWithCapabilities(800),
        ollamaClient.getStatus(800),
      ]);
      const html = await renderBoardsDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          modelsStatus,
          ollamaStatus,
          initialCanvasId: url.searchParams.get('canvasId') ?? undefined,
          initialArtboardId: url.searchParams.get('artboardId') ?? undefined,
          initialUiPrefs: uiPrefsCookie.boards,
          initialZoom: uiPrefsCookie.boardsZoom,
        },
      });
      return htmlResponse(html, 200);
    }

    // 1c-pro. SSR Canvas Pro (`GET /canvas-pro`)
    if (
      method === 'GET' &&
      (pathname === '/canvas-pro' || pathname === '/canvas-pro/' || pathname === '/canvas-pro.html')
    ) {
      const [modelsStatus, ollamaStatus] = await Promise.all([
        listModelsWithCapabilities(800),
        ollamaClient.getStatus(800),
      ]);
      const html = await renderCanvasProDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          modelsStatus,
          ollamaStatus,
          initialGenerationId: url.searchParams.get('generationId') ?? undefined,
          initialCanvasId: url.searchParams.get('canvasId') ?? undefined,
          initialArtboardId: url.searchParams.get('artboardId') ?? undefined,
        },
      });
      return htmlResponse(html, 200);
    }

    // 1c-boards-pro. SSR Boards Pro (`GET /boards-pro`)
    if (
      method === 'GET' &&
      (pathname === '/boards-pro' || pathname === '/boards-pro/' || pathname === '/boards-pro.html')
    ) {
      const [modelsStatus, ollamaStatus] = await Promise.all([
        listModelsWithCapabilities(800),
        ollamaClient.getStatus(800),
      ]);
      const html = await renderBoardsProDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          modelsStatus,
          ollamaStatus,
          initialCanvasId: url.searchParams.get('canvasId') ?? undefined,
          initialArtboardId: url.searchParams.get('artboardId') ?? undefined,
          initialUiPrefs: uiPrefsCookie.boards,
          initialZoom: uiPrefsCookie.boardsZoom,
        },
      });
      return htmlResponse(html, 200);
    }

    // 1d. SSR Standalone Elements & Generations Hub (`GET /elements`, `GET /generations`)
    if (
      method === 'GET' &&
      (pathname === '/elements' ||
        pathname === '/elements/' ||
        pathname === '/elements.html' ||
        pathname === '/generations' ||
        pathname === '/generations/' ||
        pathname === '/generations.html')
    ) {
      const rawSurface = url.searchParams.get('surface');
      const initialSurface =
        rawSurface === 'form' || rawSurface === 'canvas' || rawSurface === 'boards'
          ? rawSurface
          : 'all';
      const parsedRoute = parseElementsRouteQuery(url.searchParams);
      const ollamaStatus = await ollamaClient.getStatus(800);
      const html = await renderGenerationsDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          initialSurface,
          initialSection: parsedRoute.section,
          initialKind: parsedRoute.kind,
          initialQuery: url.searchParams.get('q') ?? undefined,
          initialFocus: url.searchParams.get('focus') ?? undefined,
          ollamaStatus,
        },
      });
      return htmlResponse(html, 200);
    }

    // 1g. SSR Evaluation Workbench (`GET /evals`, intentionally unlinked from studio nav)
    if (
      method === 'GET' &&
      (pathname === '/evals' || pathname === '/evals/' || pathname === '/evals.html')
    ) {
      const [modelsStatus, ollamaStatus, diskState] = await Promise.all([
        listModelsWithCapabilities(800),
        ollamaClient.getStatus(800),
        evalStorage.listRuns(30),
      ]);
      const visionStatus: VisionStatusResponse | null = await visionExtractor
        .probeCapabilities(800, modelsStatus)
        .then((capabilities) => ({
          asyncQueueSupported: visionQueue.asyncQueueSupported,
          sampledAt: new Date().toISOString(),
          capabilities,
        }))
        .catch(() => null);
      const initialQueue = evalOrchestrator
        ? await evalOrchestrator.getQueueSnapshot(true)
        : {
            seq: 0,
            evalQueueSupported: false,
            gpuState: 'idle' as const,
            activeRouteTags: [],
            jobs: [],
            stagingSummary: null,
          };
      const html = await renderEvalsDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          modelsStatus,
          ollamaStatus,
          visionStatus,
          initialRuns: diskState.runs,
          initialBaselines: diskState.baselines,
          evalQueueSupported: enableLocalEvalQueue,
          initialQueue,
        },
      });
      return htmlResponse(html, 200);
    }

    // 1g-ii. SSR Harvest Reference Board (`GET /harvest`)
    if (
      method === 'GET' &&
      (pathname === '/harvest' || pathname === '/harvest/' || pathname === '/harvest.html')
    ) {
      const modelsStatus = await listModelsWithCapabilities(800).catch(() => null);
      const visionStatus: VisionStatusResponse | null = modelsStatus
        ? await visionExtractor
            .probeCapabilities(800, modelsStatus)
            .then((capabilities) => ({
              asyncQueueSupported: visionQueue.asyncQueueSupported,
              sampledAt: new Date().toISOString(),
              capabilities,
            }))
            .catch(() => null)
        : null;
      const html = await renderHarvestDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          visionStatus,
          initialProjectId: url.searchParams.get('projectId') ?? undefined,
          initialItemId: url.searchParams.get('itemId') ?? undefined,
        },
      });
      return htmlResponse(html, 200);
    }

    // 1h. Evals Orchestration, Staging, Queue, SSE & Vote Routes
    const evalsOrchResponse = await handleEvalsOrchestrationRoute(request, url, {
      enableLocalEvalQueue,
      orchestrator: evalOrchestrator,
      isCrossSiteRequest: (req) => isCrossSiteVisionRequest(req, url),
    });
    if (evalsOrchResponse) {
      return evalsOrchResponse;
    }

    // 1h-ii. Evals Disk Persistence & Pixel Auditor APIs (`/api/evals/*`)
    if (method === 'GET' && pathname === '/api/evals/runs') {
      const diskState = await evalStorage.listRuns(50);
      return jsonResponse(diskState, 200);
    }

    if (
      (pathname.startsWith('/api/evals/runs') ||
        pathname.startsWith('/api/evals/baselines/') ||
        pathname === '/api/evals/audit' ||
        pathname === '/api/evals/vram-handoff' ||
        pathname === '/api/evals/reference-probe' ||
        pathname === '/api/evals/multi-reference-probe') &&
      method !== 'GET' &&
      method !== 'HEAD'
    ) {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { error: 'Cross-site request blocked.', rejectReason: 'cross_site' },
          403,
        );
      }
      if (!enableLocalEvalQueue) {
        return jsonResponse(
          {
            code: 'local_runtime_required',
            message: 'Background eval orchestration requires the local Node server.',
          },
          501,
        );
      }
    }

    if (method === 'POST' && pathname === '/api/evals/runs') {
      try {
        const body = (await request.json()) as {
          readonly run?: EvalRunRecord;
          readonly trialImagesBase64?: Readonly<Record<string, string>>;
        };
        if (!body.run?.runId) {
          return jsonResponse({ error: 'Expected run object with runId.' }, 400);
        }
        if (evalOrchestrator?.hasActiveJobForRun(body.run.runId)) {
          return jsonResponse(
            {
              code: 'run_job_already_active',
              message: `Run "${body.run.runId}" is currently managed by an active server job.`,
            },
            409,
          );
        }
        const saved = await evalStorage.saveRun(body.run, body.trialImagesBase64);
        return jsonResponse(saved, 200);
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for /api/evals/runs.' }, 400);
      }
    }

    if (method === 'DELETE') {
      const runId = matchPathParam(pathname, '/api/evals/runs/');
      if (runId) {
        if (evalOrchestrator) {
          const result = await evalOrchestrator.deleteRunAndPurge(runId);
          return jsonResponse(result, result.deleted ? 200 : 500);
        }
        const trackedJobs = getEvalRunComfyJobsMap().get(runId);
        getEvalRunComfyJobsMap().delete(runId);
        let purgedComfyPending = 0;
        let interruptedComfyRunning = false;
        if (trackedJobs && trackedJobs.size > 0) {
          try {
            const cancelResult = await comfyClient.cancelPrompts([...trackedJobs]);
            purgedComfyPending = cancelResult.deletedPending;
            interruptedComfyRunning = cancelResult.interruptedRunning;
          } catch {
            // Best-effort ComfyUI queue cleanup; proceed with deleting the run record.
          }
        }
        const result = await evalStorage.deleteRun(runId);
        return jsonResponse(
          {
            ...result,
            purgedComfyPending,
            interruptedComfyRunning,
          },
          result.deleted ? 200 : 500,
        );
      }
    }

    if (method === 'POST') {
      const suiteId = matchPathParam(pathname, '/api/evals/baselines/');
      if (suiteId) {
        try {
          const baseline = (await request.json()) as EvalSuiteBaseline;
          if (!baseline?.suiteId) {
            return jsonResponse({ error: 'Expected EvalSuiteBaseline JSON body.' }, 400);
          }
          const saved = await evalStorage.saveBaseline(baseline);
          return jsonResponse(saved, 200);
        } catch {
          return jsonResponse({ error: 'Invalid JSON payload for baseline.' }, 400);
        }
      }
    }

    if (method === 'POST' && pathname === '/api/evals/audit') {
      try {
        const body = (await request.json()) as {
          readonly pngBase64?: string;
          readonly beforePngBase64?: string | null;
          readonly globalPalette?: readonly string[];
          readonly bboxes?: readonly {
            readonly bbox: IdeogramBBox;
            readonly colorPalette?: readonly string[];
          }[];
          readonly editedBBoxes?: readonly IdeogramBBox[];
        };
        if (!body.pngBase64) {
          return jsonResponse({ error: 'Expected pngBase64 in /api/evals/audit request.' }, 400);
        }
        const clean = (raw: string): Uint8Array =>
          new Uint8Array(
            Buffer.from(raw.includes(',') ? (raw.split(',')[1] ?? '') : raw, 'base64'),
          );
        const audit = auditRenderedPng({
          pngBytes: clean(body.pngBase64),
          beforePngBytes: body.beforePngBase64 ? clean(body.beforePngBase64) : null,
          globalPalette: body.globalPalette,
          bboxes: body.bboxes,
          editedBBoxes: body.editedBBoxes,
        });
        return jsonResponse({ audit }, 200);
      } catch (error) {
        return jsonResponse(
          { error: error instanceof Error ? error.message : 'Failed to audit PNG image.' },
          400,
        );
      }
    }

    // 1i. Harvest Evals Fixtures APIs (`/api/evals/harvest-fixtures*`)
    if (method === 'GET' && pathname === '/api/evals/harvest-fixtures') {
      const responseBody = await fixturesStorage.listFixtures();
      return jsonResponse(responseBody, 200);
    }

    const fixtureId = matchPathParam(pathname, '/api/evals/harvest-fixtures/', '/file');
    if (method === 'GET' && fixtureId !== null) {
      try {
        const file = await fixturesStorage.readFixtureFile(fixtureId);
        return new Response(new Uint8Array(file.bytes), {
          status: 200,
          headers: {
            'Content-Type': file.mimeType,
            'Content-Length': String(file.bytes.byteLength),
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          },
        });
      } catch (error) {
        if (error instanceof HarvestFixtureError) {
          return jsonResponse({ error: error.message }, error.statusCode);
        }
        return jsonResponse({ error: 'Failed to read harvest fixture image.' }, 500);
      }
    }

    // 1i-b. Phase 4A Reference Fidelity & Shared Derivation APIs
    if (method === 'GET' && pathname === '/api/evals/reference-manifest') {
      try {
        const manifestPath = join(
          fixturesStorage.manifestsDir,
          'harvest-phase4a-reference-manifest.json',
        );
        const raw = await readFile(manifestPath, 'utf8');
        const parsed = JSON.parse(raw) as ReferenceFidelityManifest;
        const fixturesInfo = await fixturesStorage.listFixtures();
        const availMap = new Map(
          fixturesInfo.fixtures.map((item) => [item.fixtureId, Boolean(item.availableOnDisk)]),
        );
        const cases = (parsed.cases ?? []).map((item) => ({
          ...item,
          availableOnDisk: availMap.get(item.fixtureId) ?? false,
        }));
        return jsonResponse(
          {
            manifestKind: 'reference-fidelity-v1',
            description: parsed.description ?? '',
            cases,
          },
          200,
        );
      } catch {
        return jsonResponse(
          {
            manifestKind: 'reference-fidelity-v1',
            description: 'Phase 4A reference fidelity manifest not found on disk.',
            cases: [],
          },
          200,
        );
      }
    }

    if (method === 'POST' && pathname === '/api/harvest/derive-reference') {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { code: 'cross_site_blocked', error: 'Cross-site requests are not allowed.' },
          403,
        );
      }
      let body: ReferenceDerivationRequest;
      try {
        body = (await request.json()) as ReferenceDerivationRequest;
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for derive-reference.' }, 400);
      }
      if (
        !body ||
        !Array.isArray(body.bbox) ||
        body.bbox.length !== 4 ||
        (body.entityKind !== 'character' && body.entityKind !== 'costume') ||
        typeof body.mode !== 'string'
      ) {
        return jsonResponse(
          {
            error:
              'Expected { bbox, entityKind, entityLabel, mode, (fixtureId | sourceImageBase64) }.',
          },
          400,
        );
      }

      const evalRunId =
        typeof body.evalRunId === 'string' && body.evalRunId.trim() ? body.evalRunId.trim() : null;
      const release = evalRunId
        ? acquireEvalLease(pathname, evalRunId)
        : acquireInteractiveLease(pathname);
      try {
        const result = await referenceDeriver.derive(body, request.signal);
        return jsonResponse(result, 200);
      } catch (error) {
        if (error instanceof ReferenceDerivationError) {
          return jsonResponse({ code: error.code, error: error.message }, error.statusCode);
        }
        if (error instanceof HarvestFixtureError) {
          return jsonResponse({ code: 'fixture_error', error: error.message }, error.statusCode);
        }
        if (error instanceof ComfyUiApiError) {
          return jsonResponse({ code: 'comfy_error', error: error.message }, error.statusCode);
        }
        return jsonResponse(
          {
            code: 'derivation_failed',
            error: error instanceof Error ? error.message : 'Reference derivation failed.',
          },
          500,
        );
      } finally {
        release();
      }
    }

    if (method === 'POST' && pathname === '/api/evals/reference-probe') {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { code: 'cross_site_blocked', error: 'Cross-site requests are not allowed.' },
          403,
        );
      }
      let body: ReferenceFidelityProbeRequest;
      try {
        body = (await request.json()) as ReferenceFidelityProbeRequest;
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for reference-probe.' }, 400);
      }
      if (
        !body?.sourceCacheKey ||
        !body.runId ||
        !body.renderFileName ||
        !Array.isArray(body.targetBBox) ||
        body.targetBBox.length !== 4
      ) {
        return jsonResponse(
          {
            error:
              'Expected { sourceCacheKey, runId, renderFileName, targetBBox, entityKind, entityLabel }.',
          },
          400,
        );
      }
      const release = acquireEvalLease(pathname, body.evalRunId ?? body.runId);
      try {
        const result = await runReferenceFidelityProbe(
          body,
          { deriver: referenceDeriver, evalStorage, ollamaClient },
          request.signal,
        );
        return jsonResponse(result, 200);
      } catch (error) {
        return jsonResponse(
          {
            code: 'probe_failed',
            error: error instanceof Error ? error.message : 'Reference fidelity probe failed.',
          },
          400,
        );
      } finally {
        release();
      }
    }

    // 1i-c. Phase 4B Combined Multi-Reference Fidelity APIs
    if (method === 'GET' && pathname === '/api/evals/multi-reference-manifest') {
      try {
        const manifestPath = join(
          fixturesStorage.manifestsDir,
          'harvest-phase4b-multi-reference-manifest.json',
        );
        const raw = await readFile(manifestPath, 'utf8');
        const parsed = JSON.parse(raw) as MultiRefManifest;
        const fixturesInfo = await fixturesStorage.listFixtures();
        const availMap = new Map(
          fixturesInfo.fixtures.map((item) => [item.fixtureId, Boolean(item.availableOnDisk)]),
        );
        const cases = (parsed.cases ?? []).map((item) => ({
          ...item,
          availableOnDisk: item.slots.every((slot) => availMap.get(slot.fixtureId) ?? false),
        }));
        return jsonResponse(
          {
            manifestKind: 'reference-multi-fidelity-v1',
            description: parsed.description ?? '',
            cases,
          },
          200,
        );
      } catch {
        return jsonResponse(
          {
            manifestKind: 'reference-multi-fidelity-v1',
            description: 'Phase 4B multi-reference fidelity manifest not found on disk.',
            cases: [],
          },
          200,
        );
      }
    }

    // 1i-d. Phase 4B Multi-Image Ontology Clustering Manifest (Suite 14)
    if (method === 'GET' && pathname === '/api/evals/clustering-manifest') {
      try {
        const manifestsDir = fixturesStorage.manifestsDir;
        const manifestPath = join(manifestsDir, 'harvest-phase4b-clustering-manifest.json');
        const raw = await readFile(manifestPath, 'utf8');
        const parsed = JSON.parse(raw) as HarvestClusteringManifest;
        const fixturesInfo = await fixturesStorage.listFixtures();
        const availMap = new Map(
          fixturesInfo.fixtures.map((item) => [item.fixtureId, Boolean(item.availableOnDisk)]),
        );

        const resolvedSets: HarvestClusteringManifestSet[] = [];
        const allKnownFixtureIds = new Set<string>();
        const sourceCache = new Map<string, readonly RawManifestFixtureLike[]>();

        for (const set of parsed.sets ?? []) {
          const sourceName = (set.sourceManifest?.trim() || 'harvest-phase1-manifest.json').replace(
            /^\/+/,
            '',
          );
          if (sourceName.includes('..') || sourceName.includes('\\')) {
            continue;
          }
          let sourceFixtures = sourceCache.get(sourceName);
          if (!sourceFixtures) {
            try {
              const sourceRaw = await readFile(join(manifestsDir, sourceName), 'utf8');
              const sourceParsed = JSON.parse(sourceRaw) as {
                fixtures?: readonly RawManifestFixtureLike[];
              };
              sourceFixtures = Array.isArray(sourceParsed.fixtures) ? sourceParsed.fixtures : [];
            } catch {
              sourceFixtures = [];
            }
            sourceCache.set(sourceName, sourceFixtures);
          }
          for (const fx of sourceFixtures) allKnownFixtureIds.add(fx.fixtureId);

          const derivedGt = deriveGroundTruthClustersFromFixtures(sourceFixtures, set.fixtureIds);
          const availableFixtureIds = set.fixtureIds.filter((id) => availMap.get(id) ?? false);
          const missingFixtureIds = set.fixtureIds.filter((id) => !(availMap.get(id) ?? false));

          resolvedSets.push({
            ...set,
            sourceManifest: sourceName,
            groundTruthClusters: derivedGt,
            availableFixtureIds,
            missingFixtureIds,
            availableOnDisk: missingFixtureIds.length === 0 && set.fixtureIds.length > 0,
          });
        }

        const validationIssues = validateHarvestClusteringManifest(
          resolvedSets,
          allKnownFixtureIds.size > 0 ? allKnownFixtureIds : undefined,
        );

        return jsonResponse(
          {
            manifestKind: 'harvest-clustering-v1',
            description: parsed.description ?? '',
            sets: resolvedSets,
            validationIssues,
          },
          200,
        );
      } catch {
        return jsonResponse(
          {
            manifestKind: 'harvest-clustering-v1',
            description: 'Phase 4B clustering manifest not found on disk.',
            sets: [],
            validationIssues: [],
          },
          200,
        );
      }
    }

    if (method === 'POST' && pathname === '/api/evals/multi-reference-probe') {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { code: 'cross_site_blocked', error: 'Cross-site requests are not allowed.' },
          403,
        );
      }
      let body: MultiRefProbeRequest;
      try {
        body = (await request.json()) as MultiRefProbeRequest;
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for multi-reference-probe.' }, 400);
      }
      if (
        !body?.runId ||
        !body.renderFileName ||
        (body.bindingMode !== 'same-subject' && body.bindingMode !== 'cross-subject') ||
        !Array.isArray(body.slots) ||
        body.slots.length < 2
      ) {
        return jsonResponse(
          {
            error:
              'Expected { runId, renderFileName, bindingMode, inputPromptJson, outputPromptJson, slots[2], targetSettingSummary }.',
          },
          400,
        );
      }
      const release = acquireEvalLease(pathname, body.evalRunId ?? body.runId);
      try {
        const result = await runMultiReferenceProbe(
          body,
          { deriver: referenceDeriver, evalStorage, ollamaClient },
          request.signal,
        );
        return jsonResponse(result, 200);
      } catch (error) {
        return jsonResponse(
          {
            code: 'probe_failed',
            error: error instanceof Error ? error.message : 'Multi-reference probe failed.',
          },
          400,
        );
      } finally {
        release();
      }
    }

    if (method === 'POST' && pathname === '/api/ollama/expand-reference-prompt') {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { code: 'cross_site_blocked', error: 'Cross-site requests are not allowed.' },
          403,
        );
      }
      let body: ReferencePromptExpandRequest;
      try {
        body = (await request.json()) as ReferencePromptExpandRequest;
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for expand-reference-prompt.' }, 400);
      }
      if (
        !body ||
        typeof body.inputPromptJson !== 'string' ||
        (body.referenceMode !== 'raw-bbox' &&
          body.referenceMode !== 'cutout' &&
          body.referenceMode !== 'rerender-edit') ||
        (body.entityKind !== 'character' && body.entityKind !== 'costume') ||
        typeof body.entityLabel !== 'string'
      ) {
        return jsonResponse(
          {
            error: 'Expected { inputPromptJson, referenceMode, entityKind, entityLabel }.',
          },
          400,
        );
      }
      const evalRunId =
        typeof body.evalRunId === 'string' && body.evalRunId.trim() ? body.evalRunId.trim() : null;
      const release = evalRunId
        ? acquireEvalLease(pathname, evalRunId)
        : acquireInteractiveLease(pathname);
      try {
        const result = await expandReferencePromptWithQwen(
          body,
          {
            baseUrl: ollamaClient.baseUrl,
            normalizeModel: ollamaClient.normalizeModel,
            apiKey: options?.ollama?.apiKey ?? process.env.OLLAMA_API_KEY,
            fetchImpl: options?.ollama?.fetchImpl,
          },
          request.signal,
        );
        return jsonResponse(result, 200);
      } catch (error) {
        if (error instanceof ReferencePromptExpandError) {
          return jsonResponse({ code: error.code, error: error.message }, error.statusCode);
        }
        return jsonResponse(
          {
            code: 'expand_failed',
            error: error instanceof Error ? error.message : 'Reference prompt expansion failed.',
          },
          500,
        );
      } finally {
        release();
      }
    }

    if (method === 'POST' && pathname === '/api/evals/vram-handoff') {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { code: 'cross_site_blocked', error: 'Cross-site requests are not allowed.' },
          403,
        );
      }
      let body: {
        readonly target?: 'ollama-unload' | 'comfy-free';
        readonly modelName?: string;
        readonly evalRunId?: string;
      };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for vram-handoff.' }, 400);
      }
      if (body.target !== 'ollama-unload' && body.target !== 'comfy-free') {
        return jsonResponse(
          { error: 'Expected target to be "ollama-unload" or "comfy-free".' },
          400,
        );
      }
      if (isExternalInteractiveLeaseActive()) {
        return jsonResponse({ ok: false, skipped: true, reason: 'interactive_lease_active' }, 200);
      }
      if (body.target === 'ollama-unload') {
        const unloaded = await ollamaClient.unloadModel(body.modelName, request.signal);
        return jsonResponse({ ...unloaded, skipped: false, target: body.target }, 200);
      }
      const freed = await comfyClient.freeMemory(request.signal);
      return jsonResponse({ ...freed, skipped: false, target: body.target }, 200);
    }

    const artifactRunId = matchPathParam(pathname, '/api/evals/runs/', '/artifacts');
    if (method === 'POST' && artifactRunId !== null) {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { code: 'cross_site_blocked', error: 'Cross-site requests are not allowed.' },
          403,
        );
      }
      if (process.env.NETLIFY === 'true' || process.env.AWS_LAMBDA_FUNCTION_NAME) {
        return jsonResponse(
          {
            code: 'local_runtime_required',
            persistedToDisk: false,
            error: 'Incremental eval artifact persistence requires a writable local server.',
          },
          501,
        );
      }
      let body: {
        readonly fileName?: string;
        readonly pngBase64?: string;
        readonly startedAt?: string;
      };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for run artifact upload.' }, 400);
      }
      if (!body.fileName || !body.pngBase64) {
        return jsonResponse({ error: 'Expected { fileName, pngBase64 }.' }, 400);
      }
      const clean = body.pngBase64.includes(',')
        ? (body.pngBase64.split(',')[1] ?? '')
        : body.pngBase64;
      const bytes = new Uint8Array(Buffer.from(clean, 'base64'));
      if (!isPngMagicBytes(bytes)) {
        return jsonResponse(
          {
            code: 'unsupported_image_format',
            persistedToDisk: false,
            error: 'Eval trial artifacts must be valid PNG bytes.',
          },
          415,
        );
      }
      const saved = await evalStorage.saveTrialArtifact(
        artifactRunId,
        body.fileName,
        bytes,
        body.startedAt,
      );
      return jsonResponse(saved, saved.persistedToDisk ? 200 : 500);
    }

    if (
      method === 'GET' &&
      pathname.startsWith('/api/evals/runs/') &&
      pathname.includes('/files/')
    ) {
      const rest = pathname.slice('/api/evals/runs/'.length);
      const marker = '/files/';
      const idx = rest.indexOf(marker);
      if (idx > 0) {
        const runId = decodeURIComponent(rest.slice(0, idx));
        const fileName = decodeURIComponent(rest.slice(idx + marker.length));
        if (!runId.includes('/') && !fileName.includes('/')) {
          try {
            const file = await evalStorage.readRunFile(runId, fileName);
            if (!file) {
              return jsonResponse({ error: 'Eval run artifact not found.' }, 404);
            }
            return new Response(new Uint8Array(file.bytes), {
              status: 200,
              headers: {
                'Content-Type': file.contentType,
                'Content-Length': String(file.bytes.byteLength),
                'X-Content-Type-Options': 'nosniff',
                'Cross-Origin-Resource-Policy': 'same-origin',
                'Cache-Control': 'private, max-age=3600',
              },
            });
          } catch (error) {
            return jsonResponse(
              { error: error instanceof Error ? error.message : 'Invalid run artifact path.' },
              400,
            );
          }
        }
      }
    }

    if (method === 'GET' && pathname.startsWith('/api/evals/derived-cache/')) {
      const rest = pathname.slice('/api/evals/derived-cache/'.length);
      const slash = rest.indexOf('/');
      if (slash > 0) {
        const cacheKey = decodeURIComponent(rest.slice(0, slash));
        const fileName = decodeURIComponent(rest.slice(slash + 1));
        if (!fileName.includes('/')) {
          try {
            const file = await derivedCache.readFile(cacheKey, fileName);
            if (!file) {
              return jsonResponse({ error: 'Derived cache artifact not found.' }, 404);
            }
            return new Response(new Uint8Array(file.bytes), {
              status: 200,
              headers: {
                'Content-Type': file.contentType,
                'Content-Length': String(file.bytes.byteLength),
                'X-Content-Type-Options': 'nosniff',
                'Cross-Origin-Resource-Policy': 'same-origin',
                'Cache-Control': 'private, max-age=3600',
              },
            });
          } catch (error) {
            if (error instanceof ReferenceDerivationError) {
              return jsonResponse({ code: error.code, error: error.message }, error.statusCode);
            }
            return jsonResponse({ error: 'Failed to read derived cache artifact.' }, 400);
          }
        }
      }
    }

    // 1j. Local Vision Extraction & Process-Global Queue APIs (`/api/vision/*`)
    if (method === 'GET' && pathname === '/api/vision/status') {
      const capabilities = await visionExtractor.probeCapabilities(2500);
      const statusBody: VisionStatusResponse = {
        asyncQueueSupported: visionQueue.asyncQueueSupported,
        sampledAt: new Date().toISOString(),
        capabilities,
      };
      return jsonResponse(statusBody, 200);
    }

    if (method === 'GET' && pathname === '/api/vision/queue') {
      const snapshot = await visionQueue.getSnapshot();
      return jsonResponse(snapshot, 200);
    }

    if (method === 'POST' && pathname === '/api/vision/queue/control') {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          {
            code: 'forbidden',
            message: 'Cross-site vision queue control requests are forbidden.',
          },
          403,
        );
      }
      if (!enableAsyncVisionQueue || !visionQueue.asyncQueueSupported) {
        return jsonResponse(
          {
            code: 'queue_unavailable',
            message: 'Async local vision queue is disabled on serverless runtimes.',
          },
          501,
        );
      }
      let body: { readonly action?: unknown };
      try {
        body = (await request.json()) as { readonly action?: unknown };
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for /api/vision/queue/control.' }, 400);
      }
      if (body?.action !== 'pause' && body?.action !== 'resume') {
        return jsonResponse(
          { error: "Expected { action: 'pause' | 'resume' } in JSON body." },
          400,
        );
      }
      const snapshot = await visionQueue.setPaused(body.action === 'pause');
      return jsonResponse(snapshot, 200);
    }

    // Match `POST /api/vision/jobs/ack` BEFORE `/api/vision/jobs/:jobId`
    if (method === 'POST' && pathname === '/api/vision/jobs/ack') {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { code: 'invalid_image', message: 'Cross-site vision queue requests are forbidden.' },
          403,
        );
      }
      try {
        const body = (await request.json()) as { readonly jobIds?: unknown };
        if (!Array.isArray(body?.jobIds)) {
          return jsonResponse({ error: 'Expected { jobIds: string[] } in JSON body.' }, 400);
        }
        const ids = body.jobIds.filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        );
        const removedCount = visionQueue.acknowledgeJobs(ids);
        return jsonResponse({ removedCount }, 200);
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for /api/vision/jobs/ack.' }, 400);
      }
    }

    if (method === 'POST' && pathname === '/api/vision/compare-sidecar') {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { code: 'invalid_image', message: 'Cross-site vision requests are forbidden.' },
          403,
        );
      }
      try {
        const body = (await request.json()) as {
          readonly modelId?: unknown;
          readonly pairs?: unknown;
        };
        if (!Array.isArray(body?.pairs)) {
          return jsonResponse({ error: 'Expected { pairs: SidecarSemanticPairRequest[] }.' }, 400);
        }
        const validFields: ReadonlySet<string> = new Set<SidecarSemanticField>([
          'characters',
          'costumes',
          'locations',
          'timeOfDay',
          'season',
          'composition',
          'identity',
          'attribute',
        ]);
        if (body.pairs.length > MAX_SIDECAR_PAIRS_PER_REQUEST) {
          // Fail loudly: silently truncating would deflate every score judged after the cut.
          return jsonResponse(
            {
              error: `Too many pairs (${body.pairs.length}); send at most ${MAX_SIDECAR_PAIRS_PER_REQUEST} per request.`,
            },
            413,
          );
        }
        const pairs = body.pairs.filter(
          (p): p is SidecarSemanticPairRequest =>
            Boolean(p) &&
            typeof p === 'object' &&
            typeof (p as { pairId?: unknown }).pairId === 'string' &&
            typeof (p as { field?: unknown }).field === 'string' &&
            validFields.has((p as { field: string }).field) &&
            typeof (p as { predicted?: unknown }).predicted === 'string' &&
            typeof (p as { groundTruth?: unknown }).groundTruth === 'string',
        );
        const modelId =
          typeof body.modelId === 'string' && body.modelId.trim() ? body.modelId.trim() : undefined;
        const releaseLease = acquireInteractiveLease(pathname);
        let result: Awaited<ReturnType<typeof visionExtractor.compareSidecarTags>>;
        try {
          result = await visionExtractor.compareSidecarTags({ modelId, pairs });
        } finally {
          releaseLease();
        }
        return jsonResponse(result, 200);
      } catch (err) {
        if (err instanceof VisionExtractionError) {
          return jsonResponse(
            {
              code: err.code,
              message: err.message,
              provider: err.provider,
              modelId: err.modelId,
            },
            err.statusCode,
          );
        }
        return jsonResponse(
          { error: 'Invalid JSON payload for /api/vision/compare-sidecar.' },
          400,
        );
      }
    }

    if (method === 'POST' && pathname === '/api/vision/jobs') {
      if (isCrossSiteVisionRequest(request, url)) {
        return jsonResponse(
          { code: 'invalid_image', message: 'Cross-site vision queue requests are forbidden.' },
          403,
        );
      }
      if (!visionQueue.asyncQueueSupported) {
        return visionErrorResponse(
          new VisionExtractionError(
            'queue_unavailable',
            'Async local vision queue is disabled on serverless runtimes.',
            'ollama-chat',
            'unknown',
          ),
        );
      }

      let formData: FormData;
      try {
        formData = await request.formData();
      } catch {
        return jsonResponse(
          { code: 'invalid_image', message: 'Expected multipart/form-data request body.' },
          400,
        );
      }

      let totalParts = 0;
      let fileParts = 0;
      for (const [, val] of formData.entries()) {
        totalParts += 1;
        if (val instanceof File) fileParts += 1;
      }
      if (
        totalParts > VISION_QUEUE_LIMITS.maxMultipartParts ||
        fileParts > VISION_QUEUE_LIMITS.maxMultipartFiles
      ) {
        return jsonResponse(
          {
            code: 'payload_too_large',
            message: `Multipart limits exceeded (max ${VISION_QUEUE_LIMITS.maxMultipartParts} parts, ${VISION_QUEUE_LIMITS.maxMultipartFiles} files).`,
          },
          413,
        );
      }

      const rawConfig = formData.get('config');
      if (typeof rawConfig !== 'string' || !rawConfig.trim()) {
        return jsonResponse(
          { code: 'schema_invalid', message: 'Missing JSON config field in multipart upload.' },
          400,
        );
      }
      if (Buffer.byteLength(rawConfig, 'utf8') > VISION_QUEUE_LIMITS.maxConfigBytes) {
        return jsonResponse(
          {
            code: 'payload_too_large',
            message: `Config JSON exceeded ${VISION_QUEUE_LIMITS.maxConfigBytes} bytes.`,
          },
          413,
        );
      }

      let config: VisionJobConfigPayload;
      try {
        config = JSON.parse(rawConfig) as VisionJobConfigPayload;
      } catch {
        return jsonResponse(
          { code: 'malformed_json', message: 'Malformed JSON in multipart config field.' },
          400,
        );
      }

      if (
        !config ||
        (config.operation !== 'extract' &&
          config.operation !== 'compare' &&
          config.operation !== 'confirm') ||
        (config.provider !== 'ollama-chat' &&
          config.provider !== 'ollama-systemone' &&
          config.provider !== 'comfyui-magic-prompt') ||
        typeof config.modelId !== 'string' ||
        !config.modelId.trim()
      ) {
        return jsonResponse(
          {
            code: 'schema_invalid',
            message: 'Invalid config discriminator (requires operation, provider, modelId).',
          },
          400,
        );
      }

      if (config.batchReason !== undefined && !isVisionBatchSplitReason(config.batchReason)) {
        return jsonResponse(
          {
            code: 'schema_invalid',
            message: `Invalid config.batchReason '${String(config.batchReason)}'.`,
          },
          400,
        );
      }

      // Allowlist Ollama modelId against installed /api/tags
      if (config.provider === 'ollama-chat' || config.provider === 'ollama-systemone') {
        const installed = await visionExtractor.listInstalledOllamaModels(
          VISION_QUEUE_LIMITS.upstreamProbeTimeoutMs,
        );
        if (installed === null) {
          return visionErrorResponse(
            new VisionExtractionError(
              'model_unreachable',
              'Ollama daemon is unreachable; cannot verify installed vision model.',
              config.provider,
              config.modelId,
            ),
          );
        }
        const target = config.modelId.trim();
        const isInstalled =
          installed.includes(target) ||
          (!target.includes(':') && installed.includes(`${target}:latest`));
        if (!isInstalled) {
          return visionErrorResponse(
            new VisionExtractionError(
              'model_not_installed',
              `Ollama model "${target}" is not installed.`,
              config.provider,
              target,
            ),
          );
        }
      }

      let queuedInput: QueuedJobInput;
      try {
        if (config.operation === 'extract') {
          const fileEntry = formData.get('image');
          if (!(fileEntry instanceof File) || fileEntry.size === 0) {
            return visionErrorResponse(
              new VisionExtractionError(
                'invalid_image',
                'Expected single binary image field named "image".',
                config.provider,
                config.modelId,
              ),
            );
          }
          if (fileEntry.size > VISION_QUEUE_LIMITS.maxExtractFileBytes) {
            return visionErrorResponse(
              new VisionExtractionError(
                'payload_too_large',
                `Extract image exceeded ${VISION_QUEUE_LIMITS.maxExtractFileBytes} bytes.`,
                config.provider,
                config.modelId,
              ),
            );
          }
          const imageBytes = new Uint8Array(await fileEntry.arrayBuffer());
          const mimeType = detectRasterImageMimeType(imageBytes);
          if (!mimeType) {
            return visionErrorResponse(
              new VisionExtractionError(
                'invalid_image',
                'Uploaded extract image failed raster magic-byte validation.',
                config.provider,
                config.modelId,
              ),
            );
          }
          queuedInput = {
            operation: 'extract',
            request: {
              provider:
                config.provider === 'comfyui-magic-prompt' ? 'comfyui-magic-prompt' : 'ollama-chat',
              modelId: config.modelId.trim(),
              contentHash: config.contentHash ?? 'unknown',
              imageBytes,
              mimeType,
              width: Math.max(1, config.width ?? 1024),
              height: Math.max(1, config.height ?? 1024),
              promptTemplate: config.promptTemplate,
              promptVersion: config.promptVersion ?? HARVEST_PROMPT_VERSION,
              temperature: config.temperature,
              think: config.think,
              numPredict: config.numPredict,
              ...(typeof config.seed === 'number' ? { seed: config.seed } : {}),
              ...(Array.isArray(config.measuredPalette) && config.measuredPalette.length > 0
                ? {
                    measuredPalette: config.measuredPalette.filter(
                      (hex): hex is string => typeof hex === 'string',
                    ),
                  }
                : {}),
              allowFallback: false,
            },
          };
        } else if (config.operation === 'compare') {
          const files = formData
            .getAll('images')
            .filter((entry): entry is File => entry instanceof File && entry.size > 0);
          if (
            files.length < VISION_QUEUE_LIMITS.minCompareFiles ||
            files.length > VISION_QUEUE_LIMITS.maxCompareFiles
          ) {
            return visionErrorResponse(
              new VisionExtractionError(
                'invalid_image',
                `compare requires ${VISION_QUEUE_LIMITS.minCompareFiles}..${VISION_QUEUE_LIMITS.maxCompareFiles} files in "images".`,
                config.provider,
                config.modelId,
              ),
            );
          }
          let totalBytes = 0;
          const images = [];
          for (let i = 0; i < files.length; i += 1) {
            const f = files[i]!;
            if (f.size > VISION_QUEUE_LIMITS.maxCompareEachBytes) {
              return visionErrorResponse(
                new VisionExtractionError(
                  'payload_too_large',
                  `Compare thumbnail #${i + 1} exceeded ${VISION_QUEUE_LIMITS.maxCompareEachBytes} bytes.`,
                  config.provider,
                  config.modelId,
                ),
              );
            }
            totalBytes += f.size;
            if (totalBytes > VISION_QUEUE_LIMITS.maxCompareTotalBytes) {
              return visionErrorResponse(
                new VisionExtractionError(
                  'payload_too_large',
                  `Compare batch exceeded ${VISION_QUEUE_LIMITS.maxCompareTotalBytes} total bytes.`,
                  config.provider,
                  config.modelId,
                ),
              );
            }
            const imageBytes = new Uint8Array(await f.arrayBuffer());
            const mimeType = detectRasterImageMimeType(imageBytes);
            if (!mimeType) {
              return visionErrorResponse(
                new VisionExtractionError(
                  'invalid_image',
                  `Compare image #${i + 1} failed raster magic-byte validation.`,
                  config.provider,
                  config.modelId,
                ),
              );
            }
            images.push({
              imageId: config.imageIds?.[i] ?? `img_${i + 1}`,
              label: config.imageLabels?.[i] ?? `[IMG_${i + 1}]`,
              imageBytes,
              mimeType,
            });
          }
          queuedInput = {
            operation: 'compare',
            request: {
              provider: 'ollama-chat',
              modelId: config.modelId.trim(),
              images,
              promptTemplate: config.promptTemplate,
              promptVersion: config.promptVersion ?? HARVEST_PROMPT_VERSION,
              temperature: config.temperature,
              think: config.think,
              numPredict: config.numPredict,
              ...(typeof config.seed === 'number' ? { seed: config.seed } : {}),
              allowFallback: false,
            },
          };
        } else {
          const files = formData
            .getAll('images')
            .filter((entry): entry is File => entry instanceof File && entry.size > 0);
          const metaItems = config.confirmItems ?? [];
          const indexed =
            metaItems.length > 0 && metaItems.every((meta) => typeof meta.imageIndex === 'number');
          const maxItems = indexed
            ? VISION_QUEUE_LIMITS.maxConfirmItems
            : VISION_QUEUE_LIMITS.maxConfirmFiles;
          if (
            files.length < 1 ||
            files.length > VISION_QUEUE_LIMITS.maxConfirmFiles ||
            metaItems.length < 1 ||
            metaItems.length > maxItems ||
            (!indexed && metaItems.length !== files.length) ||
            (indexed &&
              metaItems.some(
                (meta) =>
                  !Number.isInteger(meta.imageIndex) ||
                  (meta.imageIndex ?? -1) < 0 ||
                  (meta.imageIndex ?? 0) >= files.length,
              ))
          ) {
            return visionErrorResponse(
              new VisionExtractionError(
                'invalid_image',
                `confirm requires 1..${VISION_QUEUE_LIMITS.maxConfirmFiles} files and 1..${maxItems} config.confirmItems (items map 1:1 to files unless every item sets imageIndex).`,
                config.provider,
                config.modelId,
              ),
            );
          }
          let totalBytes = 0;
          const fileData: Array<{ imageBytes: Uint8Array; mimeType: string }> = [];
          for (let i = 0; i < files.length; i += 1) {
            const f = files[i]!;
            if (f.size > VISION_QUEUE_LIMITS.maxConfirmEachBytes) {
              return visionErrorResponse(
                new VisionExtractionError(
                  'payload_too_large',
                  `Confirm image #${i + 1} exceeded ${VISION_QUEUE_LIMITS.maxConfirmEachBytes} bytes.`,
                  config.provider,
                  config.modelId,
                ),
              );
            }
            totalBytes += f.size;
            if (totalBytes > VISION_QUEUE_LIMITS.maxConfirmTotalBytes) {
              return visionErrorResponse(
                new VisionExtractionError(
                  'payload_too_large',
                  `Confirm batch exceeded ${VISION_QUEUE_LIMITS.maxConfirmTotalBytes} total bytes.`,
                  config.provider,
                  config.modelId,
                ),
              );
            }
            const imageBytes = new Uint8Array(await f.arrayBuffer());
            const mimeType = detectRasterImageMimeType(imageBytes);
            if (!mimeType) {
              return visionErrorResponse(
                new VisionExtractionError(
                  'invalid_image',
                  `Confirm image #${i + 1} failed raster magic-byte validation.`,
                  config.provider,
                  config.modelId,
                ),
              );
            }
            fileData.push({ imageBytes, mimeType });
          }
          const items = metaItems.map((meta, i) => {
            const data = fileData[indexed ? (meta.imageIndex ?? 0) : i]!;
            return {
              pairId: meta.pairId,
              imageId: meta.imageId,
              queryLabel: meta.queryLabel,
              kind: meta.kind,
              imageBytes: data.imageBytes,
              mimeType: data.mimeType,
            };
          });
          queuedInput = {
            operation: 'confirm',
            request: {
              provider: 'ollama-systemone',
              modelId: config.modelId.trim(),
              items,
              allowFallback: false,
            },
          };
        }

        const summary = visionQueue.enqueue(queuedInput, {
          runId: config.runId,
          batchReason: config.batchReason,
        });
        if (url.searchParams.get('wait') === 'true') {
          const terminal = await visionQueue.waitForJob(summary.jobId);
          return jsonResponse(terminal ?? { summary }, 200);
        }
        return jsonResponse(
          { jobId: summary.jobId, status: 'queued', position: summary.position ?? 0 },
          202,
        );
      } catch (error) {
        if (error instanceof VisionExtractionError) {
          return visionErrorResponse(error);
        }
        return jsonResponse(
          {
            code: 'model_unreachable',
            message: error instanceof Error ? error.message : 'Failed to enqueue vision job.',
          },
          500,
        );
      }
    }

    const visionJobId = matchPathParam(pathname, '/api/vision/jobs/');
    if (visionJobId !== null) {
      if (method === 'GET') {
        const envelope = visionQueue.getJob(visionJobId);
        if (!envelope) {
          return jsonResponse({ error: `Vision job "${visionJobId}" not found.` }, 404);
        }
        return jsonResponse(envelope, 200);
      }
      if (method === 'DELETE') {
        if (isCrossSiteVisionRequest(request, url)) {
          return jsonResponse(
            { code: 'invalid_image', message: 'Cross-site vision queue requests are forbidden.' },
            403,
          );
        }
        const cancelled = visionQueue.cancelJob(visionJobId);
        if (!cancelled) {
          return jsonResponse({ error: `Vision job "${visionJobId}" not found.` }, 404);
        }
        return jsonResponse({ jobId: visionJobId, status: 'cancelled' }, 200);
      }
    }

    // 2. Local DiffusionBear + Hosted Ideogram API Capability Discovery (`GET /api/models`)
    if (method === 'GET' && pathname === '/api/models') {
      const status = await listModelsWithCapabilities(3500);
      return jsonResponse(status, 200);
    }

    // Same-origin guard across all /api/ollama/* routes (allows same-origin & loopback without Origin/Sec-Fetch-Site).
    if (pathname.startsWith('/api/ollama/') && isCrossSiteVisionRequest(request, url)) {
      return jsonResponse(
        {
          error: 'Cross-site requests to /api/ollama/* are forbidden.',
          rejectReason: 'cross_site',
        },
        403,
      );
    }

    // 2b. Ollama Status (`GET /api/ollama/status`)
    if (method === 'GET' && pathname === '/api/ollama/status') {
      const status = await ollamaClient.getStatus(2500);
      return jsonResponse(status, 200);
    }

    // 2b-merge. Ollama qwen4:latest Kind-Scoped Seed Merge (`POST /api/ollama/merge-seed`, allowFallback: false)
    if (method === 'POST' && pathname === '/api/ollama/merge-seed') {
      try {
        const rawText = await request.text();
        if (Buffer.byteLength(rawText, 'utf8') > 128 * 1024) {
          return jsonResponse(
            {
              error: 'Request body exceeded 128 KB limit for /api/ollama/merge-seed.',
              rejectReason: 'payload_too_large',
            },
            413,
          );
        }
        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          return jsonResponse(
            {
              error: 'Invalid JSON payload for /api/ollama/merge-seed.',
              rejectReason: 'invalid_json',
            },
            400,
          );
        }
        const mergeRequest = validateSeedMergeRequest(parsedBody);
        const result = await ollamaClient.mergeSeed(mergeRequest, request.signal);
        return jsonResponse(result, 200);
      } catch (error) {
        if (error instanceof SeedMergeError) {
          return jsonResponse(
            {
              error: error.message,
              rejectReason: error.rejectReason,
            },
            error.statusCode,
          );
        }
        return jsonResponse(
          {
            error: error instanceof Error ? error.message : 'Failed to merge seed via Ollama.',
            rejectReason: 'internal_error',
          },
          503,
        );
      }
    }

    // 2b-judge. Ollama System 1 (d1-omni:2b) Seed-Merge Eval Judge (`POST /api/ollama/judge-seed-merge`)
    if (method === 'POST' && pathname === '/api/ollama/judge-seed-merge') {
      try {
        const rawText = await request.text();
        if (Buffer.byteLength(rawText, 'utf8') > 128 * 1024) {
          return jsonResponse(
            {
              error: 'Request body exceeded 128 KB limit for /api/ollama/judge-seed-merge.',
            },
            413,
          );
        }
        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          return jsonResponse(
            { error: 'Invalid JSON payload for /api/ollama/judge-seed-merge.' },
            400,
          );
        }
        const candidate = parsedBody as Partial<SeedMergeJudgeRequest> | null;
        if (
          !candidate ||
          typeof candidate !== 'object' ||
          !candidate.seed ||
          typeof candidate.seed !== 'object' ||
          !isSeedMergeKind(candidate.seed.kind) ||
          typeof candidate.seed.name !== 'string' ||
          typeof candidate.seed.descriptor !== 'string' ||
          (candidate.mode !== 'apply' && candidate.mode !== 'replace') ||
          typeof candidate.inputPrompt !== 'string' ||
          typeof candidate.outputPrompt !== 'string' ||
          !candidate.inputPrompt.trim() ||
          !candidate.outputPrompt.trim()
        ) {
          return jsonResponse(
            {
              error:
                'Expected { seed: { id, kind, name, descriptor }, mode: "apply" | "replace", inputPrompt, outputPrompt }.',
            },
            400,
          );
        }
        const result = await ollamaClient.judgeSeedMerge(
          {
            seed: {
              id: typeof candidate.seed.id === 'string' ? candidate.seed.id : 'seed',
              kind: candidate.seed.kind,
              name: candidate.seed.name,
              descriptor: candidate.seed.descriptor,
              ...(Array.isArray(candidate.seed.colorPalette)
                ? { colorPalette: candidate.seed.colorPalette }
                : {}),
            },
            mode: candidate.mode,
            ...(candidate.previousSeed ? { previousSeed: candidate.previousSeed } : {}),
            ...(typeof candidate.targetElementId === 'string' && candidate.targetElementId.trim()
              ? { targetElementId: candidate.targetElementId.trim() }
              : {}),
            allowBboxSuggestions: Boolean(candidate.allowBboxSuggestions),
            inputPrompt: candidate.inputPrompt,
            outputPrompt: candidate.outputPrompt,
            ...(typeof candidate.systemPrompt === 'string' && candidate.systemPrompt.trim()
              ? { systemPrompt: candidate.systemPrompt.trim() }
              : {}),
          },
          request.signal,
        );
        return jsonResponse(result, 200);
      } catch (error) {
        return jsonResponse(
          {
            available: false,
            model: ollamaClient.systemOneModel,
            scores: {},
            durationMs: 0,
            note:
              error instanceof Error
                ? error.message
                : 'Failed to judge seed merge via Ollama System 1.',
          },
          200,
        );
      }
    }

    // 2c. Ollama System 1 Prompt-Image Equivalence (`POST /api/ollama/similarity`)
    if (method === 'POST' && pathname === '/api/ollama/similarity') {
      try {
        const body = (await request.json()) as {
          readonly previousDraft?: IdeogramFormDraft;
          readonly candidateDraft?: IdeogramFormDraft;
          readonly previousImageBase64?: string;
          readonly threshold?: number;
        };
        if (!body.previousDraft || !body.candidateDraft) {
          return jsonResponse(
            { error: 'Expected previousDraft and candidateDraft in JSON request body.' },
            400,
          );
        }
        const decision = await ollamaClient.measurePromptEquivalence({
          previous: body.previousDraft,
          candidate: body.candidateDraft,
          previousImageBase64: body.previousImageBase64,
          threshold: body.threshold,
        });
        return jsonResponse(decision, 200);
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for /api/ollama/similarity.' }, 400);
      }
    }

    // 2d. Ollama qwen4:latest Interrelated Prompt Normalization (`POST /api/ollama/normalize`)
    if (method === 'POST' && pathname === '/api/ollama/normalize') {
      try {
        const body = (await request.json()) as {
          readonly draft?: IdeogramFormDraft;
          readonly advisories?: readonly PromptCoherencyAdvisory[];
          readonly removedElements?: readonly RemovedElementRecord[];
          readonly focusAdvisoryId?: string;
          readonly allowFallback?: boolean;
        };
        if (!body.draft) {
          return jsonResponse({ error: 'Expected draft in JSON request body.' }, 400);
        }
        const baseLedger = createLedgerFromDraft(body.draft);
        const ledger = body.removedElements
          ? { ...baseLedger, removedElements: body.removedElements }
          : baseLedger;
        const advisories = body.advisories ?? analyzePromptCoherency(body.draft, ledger);

        const normalized = await ollamaClient.normalizePrompt({
          draft: body.draft,
          advisories,
          removedElements: body.removedElements,
          focusAdvisoryId: body.focusAdvisoryId,
          allowFallback: body.allowFallback,
        });
        return jsonResponse(normalized, 200);
      } catch (error) {
        const code = error instanceof OllamaApiError ? error.statusCode : 502;
        return jsonResponse(
          {
            error:
              error instanceof Error
                ? error.message
                : 'Failed to normalize prompt via Ollama qwen4:latest.',
          },
          code,
        );
      }
    }

    // 2e. Ollama qwen4:latest Blocking Validation Auto-Resolve (`POST /api/ollama/resolve-issues`)
    if (method === 'POST' && pathname === '/api/ollama/resolve-issues') {
      try {
        const body = (await request.json()) as {
          readonly draft?: IdeogramFormDraft;
          readonly issuePaths?: readonly string[];
          readonly allowFallback?: boolean;
        };
        if (!body.draft) {
          return jsonResponse({ error: 'Expected draft in JSON request body.' }, 400);
        }
        const resolved = await ollamaClient.resolveValidationIssues({
          draft: body.draft,
          issuePaths: body.issuePaths,
          allowFallback: body.allowFallback,
        });
        return jsonResponse(resolved, 200);
      } catch (error) {
        const code = error instanceof OllamaApiError ? error.statusCode : 502;
        return jsonResponse(
          {
            error:
              error instanceof Error
                ? error.message
                : 'Failed to auto-resolve prompt issues via Ollama qwen4:latest.',
          },
          code,
        );
      }
    }

    // 2f. Ollama qwen4:latest Start-from-Prompt Expansion (`POST /api/ollama/expand-prompt`)
    if (method === 'POST' && pathname === '/api/ollama/expand-prompt') {
      try {
        const body = (await request.json()) as {
          readonly prompt?: string;
          readonly shortPrompt?: string;
          readonly aspectPreset?: AspectRatioPreset;
          readonly styleBranch?: StyleBranch;
          readonly model?: string;
          readonly steps?: string;
          readonly seed?: string;
          readonly allowFallback?: boolean;
        };
        const rawPrompt = (body.prompt ?? body.shortPrompt ?? '').trim();
        if (!rawPrompt) {
          return jsonResponse({ error: 'Expected non-empty prompt in JSON request body.' }, 400);
        }
        const expanded = await ollamaClient.expandPromptToDraft({
          prompt: rawPrompt,
          aspectPreset: body.aspectPreset,
          styleBranch: body.styleBranch,
          model: body.model,
          steps: body.steps,
          seed: body.seed,
          allowFallback: body.allowFallback,
        });
        return jsonResponse(expanded, 200);
      } catch (error) {
        const code = error instanceof OllamaApiError ? error.statusCode : 502;
        return jsonResponse(
          {
            error:
              error instanceof Error
                ? error.message
                : 'Failed to expand prompt via Ollama qwen4:latest.',
          },
          code,
        );
      }
    }

    // 2g. Ollama qwen4:latest Magic Item / Text Generation (`POST /api/ollama/magic-element`)
    if (method === 'POST' && pathname === '/api/ollama/magic-element') {
      try {
        const body = (await request.json()) as {
          readonly draft?: IdeogramFormDraft;
          readonly kind?: 'obj' | 'text';
          readonly idea?: string;
          readonly bbox?: IdeogramBBox;
          readonly allowFallback?: boolean;
        };
        if (!body.draft) {
          return jsonResponse({ error: 'Expected draft in JSON request body.' }, 400);
        }
        const kind = body.kind === 'text' ? 'text' : 'obj';
        const result = await ollamaClient.generateMagicElement({
          draft: body.draft,
          kind,
          idea: body.idea,
          bbox: Array.isArray(body.bbox) && body.bbox.length === 4 ? body.bbox : undefined,
          allowFallback: body.allowFallback,
        });
        return jsonResponse(result, 200);
      } catch (error) {
        const code = error instanceof OllamaApiError ? error.statusCode : 502;
        return jsonResponse(
          {
            error:
              error instanceof Error
                ? error.message
                : 'Failed to generate magic element via Ollama qwen4:latest.',
          },
          code,
        );
      }
    }

    // 2h. Ollama qwen4:latest Typography Customization -> Prompt Sync (`POST /api/ollama/sync-typography`)
    if (method === 'POST' && pathname === '/api/ollama/sync-typography') {
      try {
        const body = (await request.json()) as {
          readonly draft?: IdeogramFormDraft;
          readonly elementId?: string;
          readonly typography?: Partial<ElementTypographyStyle>;
          readonly allowFallback?: boolean;
        };
        if (!body.draft || !body.elementId) {
          return jsonResponse({ error: 'Expected draft and elementId in JSON request body.' }, 400);
        }
        const element = body.draft.caption.elements.find((e) => e.id === body.elementId);
        if (!element) {
          return jsonResponse({ error: `Element ${body.elementId} not found in draft.` }, 404);
        }
        const resolvedTypography: ElementTypographyStyle = {
          ...resolveElementTypography(element),
          ...(body.typography ?? {}),
        };
        const synced = await ollamaClient.syncTypographyToPrompt({
          draft: body.draft,
          elementId: element.id,
          text: element.text,
          existingDesc: element.desc,
          typography: resolvedTypography,
          bbox: parseElementBBox(element),
          colorHex: element.colorPalette[0] ?? null,
          allowFallback: body.allowFallback,
        });
        return jsonResponse(synced, 200);
      } catch (error) {
        const code = error instanceof OllamaApiError ? error.statusCode : 502;
        return jsonResponse(
          {
            error:
              error instanceof Error
                ? error.message
                : 'Failed to sync typography controls to prompt via Ollama qwen4:latest.',
          },
          code,
        );
      }
    }

    // 2i. Ollama qwen4:latest Multi-Artboard Layout Remix (`POST /api/ollama/remix-artboard`)
    if (method === 'POST' && pathname === '/api/ollama/remix-artboard') {
      try {
        const body = (await request.json()) as {
          readonly artboards?: readonly ArtboardRemixSource[];
          readonly remixDirection?: string;
          readonly model?: string;
          readonly allowFallback?: boolean;
        };
        if (!Array.isArray(body.artboards) || body.artboards.length === 0) {
          return jsonResponse(
            { error: 'Expected non-empty artboards array in JSON request body.' },
            400,
          );
        }
        const remixed = await ollamaClient.remixArtboards({
          artboards: body.artboards,
          remixDirection: body.remixDirection,
          model: body.model,
          allowFallback: body.allowFallback,
        });
        return jsonResponse(remixed, 200);
      } catch (error) {
        const code = error instanceof OllamaApiError ? error.statusCode : 502;
        return jsonResponse(
          {
            error:
              error instanceof Error
                ? error.message
                : 'Failed to remix artboard layout via Ollama qwen4:latest.',
          },
          code,
        );
      }
    }

    // 2j. Ollama System 1 Semantic Artboard Search (`POST /api/ollama/search-artboards`)
    if (method === 'POST' && pathname === '/api/ollama/search-artboards') {
      try {
        const body = (await request.json()) as {
          readonly query?: string;
          readonly artboards?: readonly ArtboardSearchCandidate[];
          readonly threshold?: number;
        };
        if (typeof body.query !== 'string' || !Array.isArray(body.artboards)) {
          return jsonResponse(
            { error: 'Expected query string and artboards array in JSON request body.' },
            400,
          );
        }
        const searchResult = await ollamaClient.searchArtboardsSystemOne({
          query: body.query,
          artboards: body.artboards,
          threshold: body.threshold,
        });
        return jsonResponse(searchResult, 200);
      } catch {
        return jsonResponse(
          { error: 'Invalid JSON payload for /api/ollama/search-artboards.' },
          400,
        );
      }
    }

    // 3. Form & JSON Caption Validation (`POST /api/validate`)
    if (method === 'POST' && pathname === '/api/validate') {
      const formData = await parseIncomingFormData(request);
      if (formData) {
        const parsed = parseIdeogramFormData(formData);
        const result = compileAndValidateFormDraft(parsed.draft);
        return jsonResponse(
          {
            valid: result.valid,
            operation: parsed.draft.operation,
            attachments: parsed.draft.attachments,
            stats: result.stats,
            errors: result.errors,
            warnings: result.warnings,
            compactPrompt: result.compactPrompt,
            prettyPrompt: result.prettyPrompt,
            caption: result.caption,
            generation: result.generation,
          },
          result.valid ? 200 : 400,
        );
      }

      try {
        const rawBody: unknown = await request.json();
        const candidate =
          rawBody &&
          typeof rawBody === 'object' &&
          'prompt' in rawBody &&
          typeof (rawBody as { prompt: unknown }).prompt === 'string'
            ? (JSON.parse((rawBody as { prompt: string }).prompt) as unknown)
            : rawBody;
        const result = validateCaptionPayload(candidate);
        return jsonResponse(result, result.valid ? 200 : 400);
      } catch {
        return jsonResponse(
          {
            valid: false,
            errors: [
              {
                fieldId: 'field-high-level-description',
                path: 'request',
                severity: 'error',
                message:
                  'Expected multipart/form-data, application/x-www-form-urlencoded, or valid JSON payload.',
              },
            ],
          },
          400,
        );
      }
    }

    // 3b. ComfyUI Vision-Aware Magic Prompt LoRA (`POST /api/comfy/magic-prompt`)
    if (method === 'POST' && pathname === '/api/comfy/magic-prompt') {
      try {
        const incomingForm = await parseIncomingFormData(request);
        let shortPrompt = '';
        let width = 1024;
        let height = 1024;
        let seed: number | undefined;
        let refAttachments: ComfyUiBinaryAttachment[] = [];

        if (incomingForm) {
          shortPrompt = String(incomingForm.get('prompt') ?? '').trim();
          width = Number.parseInt(String(incomingForm.get('width') ?? '1024'), 10) || 1024;
          height = Number.parseInt(String(incomingForm.get('height') ?? '1024'), 10) || 1024;
          const rawSeed = String(incomingForm.get('seed') ?? '').trim();
          if (rawSeed) {
            const parsed = Number.parseInt(rawSeed, 10);
            if (Number.isInteger(parsed) && parsed >= 0) seed = parsed;
          }
          const files = extractAttachmentFiles(incomingForm);
          refAttachments = await filesToComfyAttachments([
            ...files.referenceImages,
            ...files.characterReferenceImages,
            ...files.styleReferenceImages,
          ]);
        } else {
          const body = (await request.json()) as {
            readonly prompt?: string;
            readonly width?: number;
            readonly height?: number;
            readonly seed?: number;
          };
          shortPrompt = (body.prompt ?? '').trim();
          width = body.width ?? 1024;
          height = body.height ?? 1024;
          seed = body.seed;
        }

        if (!shortPrompt) {
          return jsonResponse({ error: 'Expected a non-empty prompt for Magic Prompt LoRA.' }, 400);
        }

        const result = await comfyClient.runMagicPrompt({
          shortPrompt,
          width,
          height,
          seed,
          referenceImages: refAttachments,
        });

        let parsed: unknown = null;
        try {
          parsed = JSON.parse(result.caption);
        } catch {
          // Return raw caption string even if non-JSON
        }

        return jsonResponse(
          {
            caption: result.caption,
            parsed,
            promptId: result.promptId,
            provider: 'comfyui-magic-prompt-lora',
          },
          200,
        );
      } catch (error) {
        const code = error instanceof ComfyUiApiError ? error.statusCode : 502;
        return jsonResponse(
          {
            error:
              error instanceof Error
                ? error.message
                : 'Failed to run ComfyUI Ideogram46MagicPrompt node.',
          },
          code,
        );
      }
    }

    // 4. Form-Based Image Generation (`POST /api/generate`)
    if (method === 'POST' && pathname === '/api/generate') {
      const wantsHtml = prefersHtmlResponse(request);
      const returnCanvas = requestCameFromCanvasPage(request);
      const renderTargetHtml = returnCanvas ? renderCanvasDoc : renderDoc;
      let formData = await parseIncomingFormData(request);

      if (!formData) {
        // Also support JSON-encoded requests converted into FormData so form-first stays canonical.
        const ct = (request.headers.get('content-type') ?? '').toLowerCase();
        if (ct.includes('application/json')) {
          try {
            const jsonObj = (await request.json()) as Record<string, unknown>;
            const synthetic = new FormData();
            for (const [k, v] of Object.entries(jsonObj)) {
              if (k === 'prompt' || k === 'caption') {
                synthetic.set('prompt_json', typeof v === 'string' ? v : JSON.stringify(v));
              } else if (v !== undefined && v !== null && typeof v !== 'object') {
                synthetic.set(k, String(v));
              }
            }
            formData = synthetic;
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
        }
      }

      if (!formData) {
        return jsonResponse(
          {
            error:
              'POST /api/generate expects a form-encoded submission (multipart/form-data or application/x-www-form-urlencoded).',
          },
          415,
        );
      }

      const submission = parseIdeogramFormData(formData);
      const validation = compileAndValidateFormDraft(submission.draft);

      if (!validation.valid || !validation.generation) {
        if (wantsHtml) {
          const modelsStatus = await listModelsWithCapabilities(800);
          const html = await renderTargetHtml({
            bootstrap: {
              draft: submission.draft,
              modelsStatus,
              showValidationSummary: true,
            },
          });
          return htmlResponse(html, 400);
        }
        return jsonResponse(
          {
            valid: false,
            errors: validation.errors,
            warnings: validation.warnings,
            stats: validation.stats,
            prettyPrompt: validation.prettyPrompt,
            compactPrompt: validation.compactPrompt,
          },
          400,
        );
      }

      const isDryRun = String(formData.get('dry_run') ?? '').toLowerCase() === 'true';
      const comfySupportsOp =
        activeBackend === 'comfyui' &&
        (submission.draft.operation === 'generate' ||
          submission.draft.operation === 'edit' ||
          submission.draft.operation === 'remix');

      // Operations not handled locally (reframe, upscale, describe, or edit/remix on DiffusionBear)
      if (!comfySupportsOp && submission.draft.operation !== 'generate') {
        if (ideogramApiClient.isConfigured && !isDryRun) {
          try {
            const files = extractAttachmentFiles(formData);
            const execResult = await ideogramApiClient.executeOperation({
              operation: submission.draft.operation,
              generation: validation.generation,
              caption: validation.caption,
              prettyPrompt: validation.prettyPrompt,
              compactPrompt: validation.compactPrompt,
              stats: validation.stats,
              warnings: validation.warnings,
              styleBranch: submission.draft.caption.styleBranch,
              files,
            });

            if (execResult.kind === 'describe') {
              if (wantsHtml) {
                const modelsStatus = await listModelsWithCapabilities(800);
                const html = await renderTargetHtml({
                  bootstrap: {
                    draft: submission.draft,
                    modelsStatus,
                  },
                });
                return htmlResponse(html, 200);
              }
              return jsonResponse(
                {
                  status: 'described',
                  describe: execResult.describe,
                  stats: validation.stats,
                  warnings: validation.warnings,
                },
                200,
              );
            }

            if (wantsHtml) {
              const modelsStatus = await listModelsWithCapabilities(800);
              const html = await renderTargetHtml({
                bootstrap: {
                  draft: submission.draft,
                  modelsStatus,
                  latestResult: execResult.result,
                },
              });
              return htmlResponse(html, 200);
            }

            return jsonResponse(
              {
                status: 'done',
                result: execResult.result,
              },
              200,
            );
          } catch (error) {
            const statusCode = error instanceof IdeogramCloudApiError ? error.statusCode : 502;
            const message =
              error instanceof Error
                ? error.message
                : `Failed to execute ${submission.draft.operation} via Ideogram API.`;
            if (wantsHtml) {
              const modelsStatus = await listModelsWithCapabilities(800);
              const html = await renderTargetHtml({
                bootstrap: {
                  draft: submission.draft,
                  modelsStatus,
                  runError: message,
                },
              });
              return htmlResponse(html, statusCode);
            }
            return jsonResponse(
              {
                status: 'error',
                error: message,
                stats: validation.stats,
                prettyPrompt: validation.prettyPrompt,
                compactPrompt: validation.compactPrompt,
              },
              statusCode,
            );
          }
        }

        if (wantsHtml) {
          const modelsStatus = await listModelsWithCapabilities(800);
          const html = await renderTargetHtml({
            bootstrap: {
              draft: submission.draft,
              modelsStatus,
            },
          });
          return htmlResponse(html, 200);
        }
        return jsonResponse(
          {
            status: 'compiled',
            operation: submission.draft.operation,
            model: validation.generation.model,
            width: validation.generation.width,
            height: validation.generation.height,
            steps: validation.generation.steps,
            attachments: submission.draft.attachments,
            stats: validation.stats,
            warnings: validation.warnings,
            prettyPrompt: validation.prettyPrompt,
            compactPrompt: validation.compactPrompt,
            caption: validation.caption,
            extendedApi: validation.generation.extendedApi,
          },
          200,
        );
      }

      if (isDryRun && submission.draft.operation !== 'generate') {
        return jsonResponse(
          {
            status: 'compiled',
            operation: submission.draft.operation,
            model: validation.generation.model,
            width: validation.generation.width,
            height: validation.generation.height,
            steps: validation.generation.steps,
            attachments: submission.draft.attachments,
            stats: validation.stats,
            warnings: validation.warnings,
            prettyPrompt: validation.prettyPrompt,
            compactPrompt: validation.compactPrompt,
            caption: validation.caption,
            extendedApi: validation.generation.extendedApi,
          },
          200,
        );
      }

      const evalRunIdForGenerate = String(formData.get('eval_run_id') ?? '').trim();
      const releaseGenerateLease = evalRunIdForGenerate
        ? acquireEvalLease('/api/generate', evalRunIdForGenerate)
        : acquireInteractiveLease('/api/generate');
      try {
        let jobId: string;
        let model: string;
        let snapbackUsed = false;
        let workflowKind: 'ReferenceMultiLatent' | 'T2I' = 'T2I';
        let referenceImageCount = 0;

        if (activeBackend === 'comfyui') {
          const isNetNewGenerate = submission.draft.operation === 'generate';
          const files = isNetNewGenerate ? null : extractAttachmentFiles(formData);
          const orderedRefFiles = files
            ? [
                ...files.referenceImages,
                ...files.characterReferenceImages,
                ...files.styleReferenceImages,
              ]
            : [];
          const refAttachments = await filesToComfyAttachments(orderedRefFiles);
          if (evalRunIdForGenerate && !isNetNewGenerate && refAttachments.length === 0) {
            return jsonResponse(
              {
                status: 'error',
                code: 'missing_reference_image',
                error:
                  'Reference image is required for non-generate eval submissions (refusing silent T2I fallback).',
              },
              400,
            );
          }
          const maskAttachment = files?.maskImage
            ? ((await filesToComfyAttachments([files.maskImage]))[0] ?? null)
            : null;
          const elementBBoxes = submission.draft.caption.elements
            .map((el) => parseElementBBox(el))
            .filter((bbox): bbox is IdeogramBBox => bbox !== null);

          snapbackUsed =
            refAttachments.length > 0 &&
            submission.draft.operation !== 'remix' &&
            (validation.generation.snapback?.enabled ?? true);

          const submitted = await comfyClient.submitGenerateJob({
            model: validation.generation.model,
            compactPrompt: validation.compactPrompt,
            width: validation.generation.width,
            height: validation.generation.height,
            steps: validation.generation.steps,
            seed: validation.generation.seed,
            operation: submission.draft.operation,
            referenceImages: refAttachments,
            maskImage: maskAttachment,
            maskBBoxes: elementBBoxes,
            snapback: validation.generation.snapback,
          });
          jobId = submitted.jobId;
          model = submitted.model;
          workflowKind = submitted.workflowKind;
          referenceImageCount = submitted.referenceImageCount;
          if (evalRunIdForGenerate) {
            trackEvalRunComfyJob(evalRunIdForGenerate, jobId);
          }
        } else {
          const submitted = await client.submitGenerateJob({
            model: validation.generation.model,
            compactPrompt: validation.compactPrompt,
            width: validation.generation.width,
            height: validation.generation.height,
            steps: validation.generation.steps,
            seed: validation.generation.seed,
          });
          jobId = submitted.jobId;
          model = submitted.model;
        }

        if (!submission.waitForCompletion && !wantsHtml) {
          extendInteractiveGraceWindow(
            '/api/generate',
            HARVEST_PHASE2_DEFAULTS.interactiveGraceWindowMs,
            evalRunIdForGenerate ? { kind: 'eval', runId: evalRunIdForGenerate } : 'interactive',
          );
          return jsonResponse(
            {
              status: 'accepted',
              jobId,
              model,
              provider: activeBackend,
              operation: submission.draft.operation,
              workflowKind,
              referenceImageCount,
              snapbackUsed,
              width: validation.generation.width,
              height: validation.generation.height,
              steps: validation.generation.steps,
              stats: validation.stats,
              warnings: validation.warnings,
              prettyPrompt: validation.prettyPrompt,
              compactPrompt: validation.compactPrompt,
              caption: validation.caption,
            },
            202,
          );
        }

        const result =
          activeBackend === 'comfyui'
            ? await comfyClient.waitForCompletionAndBuildPackage({
                jobId,
                model,
                width: validation.generation.width,
                height: validation.generation.height,
                steps: validation.generation.steps,
                operation: submission.draft.operation,
                styleBranch: submission.draft.caption.styleBranch,
                caption: validation.caption,
                prettyPrompt: validation.prettyPrompt,
                compactPrompt: validation.compactPrompt,
                stats: validation.stats,
                warnings: validation.warnings,
                snapbackUsed,
              })
            : await client.waitForCompletionAndBuildPackage({
                jobId,
                model,
                width: validation.generation.width,
                height: validation.generation.height,
                steps: validation.generation.steps,
                operation: submission.draft.operation,
                styleBranch: submission.draft.caption.styleBranch,
                caption: validation.caption,
                prettyPrompt: validation.prettyPrompt,
                compactPrompt: validation.compactPrompt,
                stats: validation.stats,
                warnings: validation.warnings,
              });

        if (wantsHtml) {
          const modelsStatus = await listModelsWithCapabilities(800);
          const html = await renderTargetHtml({
            bootstrap: {
              draft: submission.draft,
              modelsStatus,
              latestResult: result,
            },
          });
          return htmlResponse(html, 200);
        }

        return jsonResponse(
          {
            status: 'done',
            result,
          },
          200,
        );
      } catch (error) {
        const statusCode =
          error instanceof ComfyUiApiError
            ? error.statusCode
            : error instanceof DiffusionBearApiError
              ? error.statusCode
              : 502;
        const message =
          error instanceof Error
            ? error.message
            : activeBackend === 'comfyui'
              ? 'Unexpected error communicating with local ComfyUI API.'
              : 'Unexpected error communicating with local DiffusionBear API.';

        if (wantsHtml) {
          const modelsStatus = await listModelsWithCapabilities(800);
          const html = await renderTargetHtml({
            bootstrap: {
              draft: submission.draft,
              modelsStatus,
              runError: message,
            },
          });
          return htmlResponse(html, statusCode);
        }

        return jsonResponse(
          {
            status: 'error',
            error: message,
            stats: validation.stats,
            prettyPrompt: validation.prettyPrompt,
            compactPrompt: validation.compactPrompt,
          },
          statusCode,
        );
      } finally {
        releaseGenerateLease();
      }
    }

    // 5. Job Polling (`GET /api/jobs/:jobId`)
    if (method === 'GET') {
      const jobId = matchPathParam(pathname, '/api/jobs/');
      if (jobId) {
        try {
          const status =
            activeBackend === 'comfyui'
              ? await comfyClient.getJobStatus(jobId)
              : await client.getJobStatus(jobId);
          return jsonResponse(status, 200);
        } catch (error) {
          const code =
            error instanceof ComfyUiApiError
              ? error.statusCode
              : error instanceof DiffusionBearApiError
                ? error.statusCode
                : 502;
          return jsonResponse(
            {
              jobId,
              status: 'error',
              error: error instanceof Error ? error.message : 'Failed to poll job.',
            },
            code,
          );
        }
      }
    }

    // 6. Generated Image File Proxy (`GET /api/images/:imageId/file`)
    if (method === 'GET') {
      const imageId = matchPathParam(pathname, '/api/images/', '/file');
      if (imageId) {
        const cachedCloud = ideogramApiClient.getCachedImage(imageId);
        if (cachedCloud) {
          return new Response(new Uint8Array(cachedCloud.bytes), {
            status: 200,
            headers: {
              'Content-Type': cachedCloud.contentType,
              'Cache-Control': 'public, max-age=31536000, immutable',
            },
          });
        }
        if (decodeComfyImageId(imageId)) {
          try {
            const file = await comfyClient.fetchImageFile(imageId);
            return new Response(new Uint8Array(file.bytes), {
              status: 200,
              headers: {
                'Content-Type': file.contentType,
                'Cache-Control': 'public, max-age=31536000, immutable',
              },
            });
          } catch (error) {
            const code = error instanceof ComfyUiApiError ? error.statusCode : 502;
            return jsonResponse(
              {
                error:
                  error instanceof Error
                    ? error.message
                    : `Could not retrieve ComfyUI image ${imageId}.`,
              },
              code,
            );
          }
        }
        try {
          const file = await client.fetchImageFile(imageId);
          return new Response(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
              'Content-Type': file.contentType,
              'Cache-Control': 'public, max-age=31536000, immutable',
            },
          });
        } catch (error) {
          const code = error instanceof DiffusionBearApiError ? error.statusCode : 502;
          return jsonResponse(
            {
              error:
                error instanceof Error ? error.message : `Could not retrieve image ${imageId}.`,
            },
            code,
          );
        }
      }
    }

    return jsonResponse({ error: `Not found: ${method} ${pathname}` }, 404);
  };

  return async function handleIdeogramRequestWithGpuLease(request: Request): Promise<Response> {
    const method = request.method.toUpperCase();
    if (method === 'POST') {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith('/api/ollama/') || pathname === '/api/comfy/magic-prompt') {
        const release = acquireInteractiveLease(pathname);
        try {
          return await dispatchRequest(request);
        } finally {
          release();
        }
      }
    }
    return dispatchRequest(request);
  };
}

/**
 * Eagerly boots and recovers the local Node `/evals` durable FIFO orchestrator when
 * `enableLocalEvalQueue` is active. Returns `null` on stateless serverless runtimes.
 */
export async function bootLocalEvalOrchestratorIfEnabled(
  options?: IdeogramServerOptions,
): Promise<EvalJobOrchestrator | null> {
  const enableLocalEvalQueue =
    options?.enableLocalEvalQueue ??
    (process.env.NETLIFY !== 'true' && !process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (!enableLocalEvalQueue) return null;

  if (options?.evalOrchestrator) {
    await options.evalOrchestrator.recoverAndStart();
    return options.evalOrchestrator;
  }

  const comfyClient = new ComfyUiClient(options?.comfyUi);
  const ollamaClient = new OllamaClient(options?.ollama);
  const evalStorage = new EvalResultsStorage(options?.evalsResultsDir);
  const fixturesStorage = new HarvestFixturesStorage(options?.harvestFixturesDir);
  const derivedCache = new EvalDerivedCacheStore({ rootDir: options?.derivedCacheDir });
  const evalRuntimeDir =
    options?.evalRuntimeDir ??
    (options?.evalsResultsDir ? join(options.evalsResultsDir, '.eval-runtime') : undefined);

  const rt = getOrCreateLocalEvalRuntime({
    evalsResultsDir: evalStorage.rootDir,
    evalRuntimeDir: evalRuntimeDir ?? 'evals-fixtures/.eval-runtime',
    derivedCacheRootDir: derivedCache.rootDir,
    port: options?.evalExecutionPort ?? ({} as EvalExecutionPort),
    getLegacyComfyJobsForRun: (runId) => [...(getEvalRunComfyJobsMap().get(runId) ?? [])],
    deleteLegacyComfyJobsForRun: (runId) => {
      getEvalRunComfyJobsMap().delete(runId);
    },
    nowMs: options?.nowMs,
  });
  if (!options?.evalExecutionPort) {
    rt.orchestrator.updateDependencies({
      port: createLocalEvalExecutionPort({
        ollamaClient,
        comfyClient,
        fixturesStorage,
        stagingStore: rt.stagingStore,
        resultsStorage: rt.resultsStorage,
      }),
    });
  }
  await rt.orchestrator.recoverAndStart();
  return rt.orchestrator;
}
