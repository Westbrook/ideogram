import { parseIdeogramFormData } from '../form/ideogram-form-codec.js';
import {
  compileAndValidateFormDraft,
  validateCaptionPayload,
} from '../schema/ideogram-validator.js';
import {
  DiffusionBearApiError,
  DiffusionBearClient,
  type DiffusionBearClientConfig,
} from './diffusionbear-client.js';
import { type RenderDocumentOptions, renderStudioHtmlDocument } from './ssr-entry.js';

export interface IdeogramServerOptions {
  readonly diffusionBear?: DiffusionBearClientConfig;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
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

/**
 * Creates a standard Web Fetch `(request: Request) => Promise<Response>` handler
 * compatible with Netlify Functions v2, Vite dev/preview middleware, and Node HTTP.
 */
export function createIdeogramRequestHandler(options?: IdeogramServerOptions) {
  const client = new DiffusionBearClient(options?.diffusionBear);

  const renderDoc = (docOpts?: RenderDocumentOptions): Promise<string> =>
    renderStudioHtmlDocument({
      clientScriptSrc: options?.clientScriptSrc,
      extraHeadTags: options?.extraHeadTags,
      ...docOpts,
    });

  return async function handleIdeogramRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    // 1. SSR Application Root (`GET /`)
    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const modelsStatus = await client.listModels(800);
      const html = await renderDoc({
        bootstrap: {
          modelsStatus,
        },
      });
      return htmlResponse(html, 200);
    }

    // 2. Local DiffusionBear Model Discovery (`GET /api/models`)
    if (method === 'GET' && pathname === '/api/models') {
      const status = await client.listModels(3500);
      return jsonResponse(status, 200);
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

    // 4. Form-Based Image Generation (`POST /api/generate`)
    if (method === 'POST' && pathname === '/api/generate') {
      const wantsHtml = prefersHtmlResponse(request);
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
          const modelsStatus = await client.listModels(800);
          const html = await renderDoc({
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

      // Non-text-to-image operations compile and validate the full Ideogram API form & file envelope
      if (submission.draft.operation !== 'generate') {
        if (wantsHtml) {
          const modelsStatus = await client.listModels(800);
          const html = await renderDoc({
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

      try {
        const { jobId, model } = await client.submitGenerateJob({
          model: validation.generation.model,
          compactPrompt: validation.compactPrompt,
          width: validation.generation.width,
          height: validation.generation.height,
          steps: validation.generation.steps,
          seed: validation.generation.seed,
        });

        if (!submission.waitForCompletion && !wantsHtml) {
          return jsonResponse(
            {
              status: 'accepted',
              jobId,
              model,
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

        const result = await client.waitForCompletionAndBuildPackage({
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
          const modelsStatus = await client.listModels(800);
          const html = await renderDoc({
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
        const statusCode = error instanceof DiffusionBearApiError ? error.statusCode : 502;
        const message =
          error instanceof Error
            ? error.message
            : 'Unexpected error communicating with local DiffusionBear API.';

        if (wantsHtml) {
          const modelsStatus = await client.listModels(800);
          const html = await renderDoc({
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
          const status = await client.getJobStatus(jobId);
          return jsonResponse(status, 200);
        } catch (error) {
          const code = error instanceof DiffusionBearApiError ? error.statusCode : 502;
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
