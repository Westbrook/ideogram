/**
 * HTTP route handlers for `/api/evals/staging/*`, `/api/evals/queue`, `/api/evals/events`,
 * `/api/evals/jobs*`, and `PATCH /api/evals/runs/:runId/trials/:trialId/vote`.
 *
 * Enforces cross-site origin protection (`HTTP 403`) BEFORE checking the local queue
 * capability gate (`HTTP 501 { code: 'local_runtime_required' }`).
 */
import type {
  EvalCreateJobRequest,
  EvalQueueSseEvent,
  EvalStagedBlobRole,
  StagingPreflightRequest,
} from '../evals/eval-queue-types.js';
import type { EvalRunRecord, EvalTrialRecord } from '../state/eval-metrics.js';
import type { EvalJobOrchestrator } from './evals/eval-job-orchestrator.js';
import { EvalStagingError } from './evals/eval-staging-store.js';

export interface EvalsApiRoutesDeps {
  readonly enableLocalEvalQueue: boolean;
  readonly orchestrator: EvalJobOrchestrator | null;
  readonly isCrossSiteRequest: (request: Request) => boolean;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function localRuntimeRequiredResponse(): Response {
  return jsonResponse(
    {
      code: 'local_runtime_required',
      message: 'Background eval orchestration requires the local Node server.',
    },
    501,
  );
}

function crossSiteBlockedResponse(): Response {
  return jsonResponse(
    {
      error: 'Cross-site request blocked.',
      rejectReason: 'cross_site',
    },
    403,
  );
}

function isValidRole(value: string | null): value is EvalStagedBlobRole {
  return value === 'measure_png8' || value === 'vision_webp1024' || value === 'compare_webp512';
}

function formatSseFrame(event: EvalQueueSseEvent): string {
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export async function handleEvalsOrchestrationRoute(
  request: Request,
  url: URL,
  deps: EvalsApiRoutesDeps,
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // Public capability probe works even on stateless serverless previews
  if (method === 'GET' && path === '/api/evals/queue') {
    if (!deps.enableLocalEvalQueue || !deps.orchestrator) {
      return jsonResponse({
        seq: 0,
        evalQueueSupported: false,
        gpuState: 'idle',
        activeRouteTags: [],
        jobs: [],
        stagingSummary: null,
      });
    }
    const snapshot = await deps.orchestrator.getQueueSnapshot(true);
    return jsonResponse(snapshot);
  }

  // Match routes handled by this module
  const isStagingPreflight = path === '/api/evals/staging/preflight';
  const stagingBlobMatch = /^\/api\/evals\/staging\/blobs\/([^/]+)$/.exec(path);
  const isStagingStatus = path === '/api/evals/staging/status';
  const isEvents = path === '/api/evals/events';
  const isJobsRoot = path === '/api/evals/jobs';
  const jobActionMatch = /^\/api\/evals\/jobs\/([^/]+)\/(pause|resume|cancel)$/.exec(path);
  const voteMatch = /^\/api\/evals\/runs\/([^/]+)\/trials\/([^/]+)\/vote$/.exec(path);

  const matched =
    isStagingPreflight ||
    Boolean(stagingBlobMatch) ||
    isStagingStatus ||
    isEvents ||
    isJobsRoot ||
    Boolean(jobActionMatch) ||
    Boolean(voteMatch);

  if (!matched) {
    return null;
  }

  // Always enforce CSRF/origin guard BEFORE serverless 501 gate
  if ((method !== 'GET' && method !== 'HEAD') || isEvents) {
    if (deps.isCrossSiteRequest(request)) {
      return crossSiteBlockedResponse();
    }
  }

  if (!deps.enableLocalEvalQueue || !deps.orchestrator) {
    return localRuntimeRequiredResponse();
  }

  const orchestrator = deps.orchestrator;

  try {
    // GET /api/evals/events (SSE)
    if (method === 'GET' && isEvents) {
      const lastEventId = request.headers.get('last-event-id');
      const sinceParam = url.searchParams.get('sinceSeq');
      const parsedSince =
        lastEventId !== null
          ? Number.parseInt(lastEventId, 10)
          : sinceParam !== null
            ? Number.parseInt(sinceParam, 10)
            : Number.NaN;
      const sinceSeq = Number.isFinite(parsedSince) && parsedSince >= 0 ? parsedSince : null;

      const encoder = new TextEncoder();
      let unsubscribe: (() => void) | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let closed = false;

      const cleanup = (): void => {
        if (closed) return;
        closed = true;
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
      };

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const safeClose = (): void => {
            if (closed) return;
            cleanup();
            try {
              controller.close();
            } catch {
              // already closed
            }
          };

          request.signal.addEventListener('abort', safeClose, { once: true });

          unsubscribe = orchestrator.subscribeSse(sinceSeq, {
            send(event) {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(formatSseFrame(event)));
              } catch {
                safeClose();
              }
            },
            close: safeClose,
          });

          heartbeat = setInterval(() => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(': heartbeat\n\n'));
            } catch {
              safeClose();
            }
          }, 15_000);
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      });
    }

    // POST /api/evals/staging/preflight
    if (method === 'POST' && isStagingPreflight) {
      const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.includes('application/json')) {
        return jsonResponse(
          { code: 'invalid_content_type', message: 'Expected application/json.' },
          415,
        );
      }
      const body = (await request.json()) as StagingPreflightRequest;
      if (!body || !Array.isArray(body.items)) {
        return jsonResponse(
          { code: 'invalid_request', message: 'Expected { items: [...] }.' },
          400,
        );
      }
      const res = await orchestrator.stagingStore.preflight(body.items);
      return jsonResponse(res, 200);
    }

    // PUT /api/evals/staging/blobs/:sha256
    if (method === 'PUT' && stagingBlobMatch) {
      const sha256 = decodeURIComponent(stagingBlobMatch[1] ?? '');
      const role = url.searchParams.get('role');
      if (!isValidRole(role)) {
        return jsonResponse(
          {
            code: 'invalid_role',
            message:
              'Query parameter role must be measure_png8, vision_webp1024, or compare_webp512.',
          },
          400,
        );
      }
      const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
      const expectedMime = role === 'measure_png8' ? 'image/png' : 'image/webp';
      if (!contentType.includes(expectedMime)) {
        return jsonResponse(
          { code: 'unsupported_content_type', message: `Expected Content-Type ${expectedMime}.` },
          415,
        );
      }
      const uploadSessionId = url.searchParams.get('uploadSessionId') ?? undefined;
      const bytes = new Uint8Array(await request.arrayBuffer());
      const res = await orchestrator.stagingStore.putBlob(sha256, role, bytes, uploadSessionId);
      return jsonResponse(res, 201);
    }

    // GET /api/evals/staging/blobs/:sha256
    if (method === 'GET' && stagingBlobMatch) {
      const sha256 = decodeURIComponent(stagingBlobMatch[1] ?? '');
      const blob = await orchestrator.stagingStore.readBlob(sha256);
      if (!blob) {
        return jsonResponse({ code: 'not_found', message: 'Staged blob not found.' }, 404);
      }
      const copy = new Uint8Array(blob.bytes.byteLength);
      copy.set(blob.bytes);
      return new Response(copy, {
        status: 200,
        headers: {
          'Content-Type': blob.contentType,
          'Cache-Control': 'private, max-age=3600',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'",
        },
      });
    }

    // GET /api/evals/staging/status
    if (method === 'GET' && isStagingStatus) {
      const snapshot = await orchestrator.getQueueSnapshot(true);
      return jsonResponse(snapshot.stagingSummary, 200);
    }

    // POST /api/evals/jobs
    if (method === 'POST' && isJobsRoot) {
      const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.includes('application/json')) {
        return jsonResponse(
          { code: 'invalid_content_type', message: 'Expected application/json.' },
          415,
        );
      }
      const body = (await request.json()) as EvalCreateJobRequest;
      if (!body || typeof body.kind !== 'string') {
        return jsonResponse({ code: 'invalid_request', message: 'Missing job kind.' }, 400);
      }
      const created = await orchestrator.enqueueJob(body);
      return jsonResponse(created, 201);
    }

    // POST /api/evals/jobs/:jobId/(pause|resume|cancel)
    if (method === 'POST' && jobActionMatch) {
      const jobId = decodeURIComponent(jobActionMatch[1] ?? '');
      const action = jobActionMatch[2];
      const job =
        action === 'pause'
          ? await orchestrator.pauseJob(jobId)
          : action === 'resume'
            ? await orchestrator.resumeJob(jobId)
            : await orchestrator.cancelJob(jobId);
      if (!job) {
        return jsonResponse(
          { code: 'job_not_found', message: `Job "${jobId}" not found or already terminal.` },
          404,
        );
      }
      const snapshot = await orchestrator.getQueueSnapshot(true);
      return jsonResponse({ seq: snapshot.seq, job }, 200);
    }

    // PATCH /api/evals/runs/:runId/trials/:trialId/vote
    if (method === 'PATCH' && voteMatch) {
      const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.includes('application/json')) {
        return jsonResponse(
          { code: 'invalid_content_type', message: 'Expected application/json.' },
          415,
        );
      }
      const runId = decodeURIComponent(voteMatch[1] ?? '');
      const trialId = decodeURIComponent(voteMatch[2] ?? '');
      const body = (await request.json()) as { humanVote?: 'pass' | 'fail' | null };
      const humanVote = body.humanVote ?? null;
      if (humanVote !== 'pass' && humanVote !== 'fail' && humanVote !== null) {
        return jsonResponse(
          { code: 'invalid_vote', message: 'humanVote must be pass, fail, or null.' },
          400,
        );
      }
      const updated = await orchestrator.resultsStorage.mutateRun(
        runId,
        (current: EvalRunRecord) => {
          const idx = current.trials.findIndex((t) => t.id === trialId);
          if (idx < 0) return null;
          const prev = current.trials[idx]!;
          const nextStatus: EvalTrialRecord['status'] =
            humanVote === 'pass' ? 'passed' : humanVote === 'fail' ? 'failed' : prev.status;
          const nextTrial: EvalTrialRecord = { ...prev, humanVote, status: nextStatus };
          const nextTrials = [...current.trials];
          nextTrials[idx] = nextTrial;
          return {
            run: { ...current, trials: nextTrials },
            dirtyTrialIds: new Set([trialId]),
          };
        },
      );
      if (!updated) {
        return jsonResponse(
          { code: 'not_found', message: `Run "${runId}" or trial "${trialId}" not found.` },
          404,
        );
      }
      return jsonResponse({ run: updated }, 200);
    }

    return null;
  } catch (error) {
    if (error instanceof EvalStagingError) {
      return jsonResponse({ code: error.code, message: error.message }, error.statusCode);
    }
    return jsonResponse(
      {
        code: 'internal_error',
        message: error instanceof Error ? error.message : 'Eval orchestration error.',
      },
      500,
    );
  }
}
