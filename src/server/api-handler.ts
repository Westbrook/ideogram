import { parseIdeogramFormData } from '../form/ideogram-form-codec.js';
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
} from './ollama-client.js';
import {
  type RenderBoardsDocumentOptions,
  type RenderCanvasDocumentOptions,
  type RenderCanvasProDocumentOptions,
  type RenderDocumentOptions,
  type RenderEvalsDocumentOptions,
  type RenderGenerationsDocumentOptions,
  renderBoardsProHtmlDocument,
  renderBoardsStudioHtmlDocument,
  renderCanvasProHtmlDocument,
  renderCanvasStudioHtmlDocument,
  renderEvalsHtmlDocument,
  renderGenerationsHtmlDocument,
  renderStudioHtmlDocument,
} from './ssr-entry.js';

export interface IdeogramServerOptions {
  readonly localBackend?: 'comfyui' | 'diffusionbear';
  readonly comfyUi?: ComfyUiClientConfig;
  readonly diffusionBear?: DiffusionBearClientConfig;
  readonly ideogramApi?: IdeogramApiClientConfig;
  readonly ollama?: OllamaClientConfig;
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
  const evalStorage = new EvalResultsStorage();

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

  return async function handleIdeogramRequest(request: Request): Promise<Response> {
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
      const modelsStatus = await listModelsWithCapabilities(800);
      const html = await renderCanvasProDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          modelsStatus,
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
      const rawSection = url.searchParams.get('tab');
      const initialSection =
        rawSection === 'boards' ||
        rawSection === 'elements' ||
        rawSection === 'colors' ||
        rawSection === 'styles' ||
        rawSection === 'backgrounds'
          ? rawSection
          : 'generations';
      const html = await renderGenerationsDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          initialSurface,
          initialSection,
          initialQuery: url.searchParams.get('q') ?? undefined,
          initialFocus: url.searchParams.get('focus') ?? undefined,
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
      const html = await renderEvalsDoc({
        initialAppearance: uiPrefsCookie.appearance,
        bootstrap: {
          modelsStatus,
          ollamaStatus,
          initialRuns: diskState.runs,
          initialBaselines: diskState.baselines,
        },
      });
      return htmlResponse(html, 200);
    }

    // 1h. Evals Disk Persistence & Pixel Auditor APIs (`/api/evals/*`)
    if (method === 'GET' && pathname === '/api/evals/runs') {
      const diskState = await evalStorage.listRuns(50);
      return jsonResponse(diskState, 200);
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
        const saved = await evalStorage.saveRun(body.run, body.trialImagesBase64);
        return jsonResponse(saved, 200);
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload for /api/evals/runs.' }, 400);
      }
    }

    if (method === 'DELETE') {
      const runId = matchPathParam(pathname, '/api/evals/runs/');
      if (runId) {
        const result = await evalStorage.deleteRun(runId);
        return jsonResponse(result, result.deleted ? 200 : 500);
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

    // 2. Local DiffusionBear + Hosted Ideogram API Capability Discovery (`GET /api/models`)
    if (method === 'GET' && pathname === '/api/models') {
      const status = await listModelsWithCapabilities(3500);
      return jsonResponse(status, 200);
    }

    // 2b. Ollama Status (`GET /api/ollama/status`)
    if (method === 'GET' && pathname === '/api/ollama/status') {
      const status = await ollamaClient.getStatus(2500);
      return jsonResponse(status, 200);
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

      try {
        let jobId: string;
        let model: string;
        let snapbackUsed = false;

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
          return jsonResponse(
            {
              status: 'accepted',
              jobId,
              model,
              provider: activeBackend,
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
}
