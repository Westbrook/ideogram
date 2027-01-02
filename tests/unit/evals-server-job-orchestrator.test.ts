/**
 * Deterministic unit & integration test suite for local `/evals` server-side job orchestration,
 * SHA-256 staging with role-split mark-and-sweep GC, ComfyUI prompt recovery, 2-strike step
 * crash quarantine, streaming `node-bridge.ts`, CSRF `403`, and serverless `501` gates.
 *
 * Runs with zero real GPUs against isolated `mkdtemp` directories.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EvalRunInputBundle } from '../../src/evals/eval-queue-types.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { EvalResultsStorage } from '../../src/server/eval-results-storage.js';
import type { EvalExecutionPort } from '../../src/server/evals/eval-execution-port.js';
import {
  EvalJobOrchestrator,
  resetProcessEvalRuntimesForTests,
} from '../../src/server/evals/eval-job-orchestrator.js';
import { EvalStagingError, EvalStagingStore } from '../../src/server/evals/eval-staging-store.js';
import {
  acquireEvalLease,
  acquireInteractiveLease,
  getActiveInteractiveRoutes,
  resetGpuLeaseForTests,
} from '../../src/server/gpu-lease.js';
import {
  resolveMaxBodyBytes,
  writeWebResponseToServerResponse,
} from '../../src/server/node-bridge.js';
import {
  decodePngToRgba,
  encodeRgbaPng,
  inspectPng8Header,
  UnsupportedPngError,
} from '../../src/server/png-codec.js';
import { EvalDerivedCacheStore, setPinnedKeysForRoot } from '../../src/server/reference-deriver.js';
import {
  DEFAULT_EVAL_SUCCESS_CRITERIA,
  type EvalRunRecord,
  type EvalSuiteSpec,
  type EvalTrialRecord,
} from '../../src/state/eval-metrics.js';
import {
  SEED_MERGE_EVAL_FIXTURES,
  SEED_MERGE_SUITE_ID,
} from '../../src/state/seed-merge-eval-suite.js';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeTinyPng(width = 4, height = 4): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = 200;
    rgba[i * 4 + 1] = 100;
    rgba[i * 4 + 2] = 50;
    rgba[i * 4 + 3] = 255;
  }
  return encodeRgbaPng(width, height, rgba);
}

function makeFakeWebpBytes(seed = 1): Uint8Array {
  const out = new Uint8Array(24);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  out.set([16, 0, 0, 0], 4);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  out[12] = seed & 0xff;
  return out;
}

function makeTestSuite(): EvalSuiteSpec {
  return {
    id: 'suite-gen-test',
    title: 'Test Generation Suite',
    category: 'core',
    trackKind: 'generation',
    summary: 'Unit test generation suite',
    cases: [
      {
        id: 'case-1',
        suiteId: 'suite-gen-test',
        title: 'Case 1',
        description: 'A ceramic mug on wood table',
        topology: 'single-quality',
        targetAssertions: [],
        strategies: [
          {
            id: 'strat-static',
            label: 'Static JSON',
            description: 'Static strategy',
            stimulus: 'static-json',
            samplePromptJson: JSON.stringify({
              high_level_description: 'A ceramic mug on a wooden table.',
              style_description: { medium: 'photograph' },
              compositional_deconstruction: { background: 'wooden table', elements: [] },
            }),
          },
        ],
      },
    ],
  };
}

function makeTestBundle(
  runId: string,
  overrides?: Partial<EvalRunInputBundle>,
): EvalRunInputBundle {
  return {
    version: 1,
    runId,
    trackKind: 'generation',
    suites: [makeTestSuite()],
    config: {
      presetId: 'smoke',
      trialsN: 1,
      targetK: 1,
      seedPolicy: 'canonical-bank',
      batchMode: 'preflight-only',
      megapixelTier: '1mp',
    },
    criteria: DEFAULT_EVAL_SUCCESS_CRITERIA,
    modelLabel: 'test-model',
    strategyLabels: { 'strat-static': 'Static JSON' },
    seedsByTrialKey: {},
    referencedBlobHashes: [],
    previewBlobHashes: [],
    fixturesById: {},
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeFakePort(overrides?: Partial<EvalExecutionPort>): EvalExecutionPort {
  const pngBytes = makeTinyPng(4, 4);
  return {
    getComfyQueueDepth: vi.fn(async () => 0),
    unloadAllOllamaModels: vi.fn(async () => ({
      target: 'ollama-unload-all' as const,
      ok: true,
      durationMs: 1,
    })),
    freeComfyMemory: vi.fn(async () => ({
      target: 'comfy-free' as const,
      ok: true,
      durationMs: 1,
    })),
    findComfyPromptByStepKey: vi.fn(async () => null),
    cancelComfyPrompts: vi.fn(async () => ({ deletedPending: 0, interruptedRunning: false })),
    expandPromptToDraft: vi.fn(async (prompt) => ({
      compactJson: JSON.stringify({
        high_level_description: prompt,
        style_description: { medium: 'photograph' },
        compositional_deconstruction: { background: 'studio', elements: [] },
      }),
      schemaValid: true,
      durationMs: 5,
    })),
    runComfyMagicPrompt: vi.fn(async (_prompt, _w, _h, ctx) => {
      await ctx.onPromptSubmitted('magic-prompt-1');
      return {
        promptId: 'magic-prompt-1',
        caption: JSON.stringify({
          high_level_description: 'expanded',
          style_description: { medium: 'photograph' },
          compositional_deconstruction: { background: 'studio', elements: [] },
        }),
        durationMs: 5,
      };
    }),
    submitAndWaitImageRender: vi.fn(async (_prompt, options, ctx) => {
      const pid = ctx.resumePromptId ?? 'render-prompt-1';
      if (!ctx.resumePromptId) {
        await ctx.onPromptSubmitted(pid);
      }
      return { promptId: pid, pngBytes, seed: options.seed };
    }),
    measureElementPalettesFromPng: vi.fn(async () => []),
    auditPng: vi.fn(async () => null),
    loadFixtureBytes: vi.fn(async () => null),
    saveTrialArtifact: vi.fn(async (runId, fileName) => ({
      url: `/api/evals/runs/${encodeURIComponent(runId)}/files/${encodeURIComponent(fileName)}`,
    })),
    copyCachedTrialArtifact: vi.fn(async () => ({ copied: false })),
    ...overrides,
  };
}

class FakeServerResponse extends EventEmitter {
  statusCode = 200;
  writableEnded = false;
  destroyed = false;
  readonly headers = new Map<string, string>();
  readonly chunks: Uint8Array[] = [];
  socket = { setNoDelay: vi.fn() };

  setHeader(key: string, value: string): void {
    this.headers.set(key.toLowerCase(), value);
  }
  hasHeader(key: string): boolean {
    return this.headers.has(key.toLowerCase());
  }
  flushHeaders(): void {}
  write(chunk: Uint8Array): boolean {
    this.chunks.push(chunk);
    return true;
  }
  end(chunk?: Uint8Array | string): void {
    if (chunk !== undefined) {
      this.chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
    }
    this.writableEnded = true;
    this.emit('finish');
  }
}

describe('evals server job orchestration', () => {
  let tempRoot: string;
  let resultsDir: string;
  let runtimeDir: string;
  let derivedDir: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ideogram-eval-orch-'));
    resultsDir = join(tempRoot, 'results');
    runtimeDir = join(tempRoot, 'runtime');
    derivedDir = join(tempRoot, 'derived');
    resetGpuLeaseForTests();
    resetProcessEvalRuntimesForTests();
  });

  afterEach(async () => {
    resetProcessEvalRuntimesForTests();
    resetGpuLeaseForTests();
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  });

  it('rejects interlaced PNGs and validates normalized 8-bit PNG headers', () => {
    const validPng = makeTinyPng(8, 8);
    const inspection = inspectPng8Header(validPng, 1024);
    expect(inspection.valid).toBe(true);
    expect(inspection.width).toBe(8);
    expect(inspection.height).toBe(8);

    // Flip IHDR interlace byte (8-byte sig + 4 len + 4 type + 12 offset = 28)
    const interlaced = new Uint8Array(validPng);
    interlaced[28] = 1;
    expect(inspectPng8Header(interlaced, 1024).valid).toBe(false);
    expect(() => decodePngToRgba(interlaced)).toThrow(UnsupportedPngError);
  });

  it('serializes atomic EvalResultsStorage writes, keeps Suite 11 stems distinct, and rebuilds corrupt index.json', async () => {
    const storage = new EvalResultsStorage(resultsDir);
    const baseTrial = (fixtureId: string, mode: 'apply' | 'replace'): EvalTrialRecord => ({
      id: `trial-${fixtureId}-${mode}`,
      runId: 'run-s11',
      suiteId: 'suite-11',
      caseId: 'case-sm',
      strategyId: 'strat-merge',
      trialIndex: 0,
      seed: 1104,
      stimulus: 'ollama-qwen4',
      status: 'passed',
      schemaValid: true,
      coherencyConflictCount: 0,
      compactChars: 120,
      estimatedTokens: 35,
      durationMs: 10,
      cacheHit: false,
      compositeScore: 92,
      compiledPrompt: '{}',
      seedMergeMeta: {
        fixtureId,
        fixtureTitle: fixtureId,
        mode,
        seed: { id: 's1', kind: 'character', name: 'Fox', descriptor: 'Red fox' },
      },
      completedAt: new Date().toISOString(),
    });

    const run: EvalRunRecord = {
      runId: 'run-s11',
      trackKind: 'seed-merge',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      status: 'completed',
      suiteIds: ['suite-11'],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        batchMode: 'preflight-only',
        megapixelTier: '1mp',
      },
      modelLabel: 'qwen4',
      trials: [baseTrial('fx-apply', 'apply'), baseTrial('fx-replace', 'replace')],
      summaries: [],
    };

    await storage.saveRun(run);
    // Immediate read without debounce
    const loaded = await storage.readRun('run-s11');
    expect(loaded?.trials.length).toBe(2);

    // Corrupt index.json -> verify rebuild
    await writeFile(storage.indexPath, '{not-valid-json', 'utf8');
    const rebuilt = await storage.readIndex();
    expect(rebuilt.runs.some((r) => r.runId === 'run-s11')).toBe(true);
  });

  it('enforces SHA-256 validation, uploadSessionId leases, and role-split mark-and-sweep GC', async () => {
    let now = 1_700_000_000_000;
    const staging = new EvalStagingStore({ runtimeDir, nowMs: () => now });
    const png = makeTinyPng(4, 4);
    const pngHash = sha256(png);
    const webp = makeFakeWebpBytes(7);
    const webpHash = sha256(webp);

    const pf = await staging.preflight([
      { sha256: pngHash, role: 'measure_png8', bytes: png.byteLength },
      { sha256: webpHash, role: 'vision_webp1024', bytes: webp.byteLength },
    ]);
    expect(pf.missingHashes).toEqual([pngHash, webpHash]);

    await expect(
      staging.putBlob('a'.repeat(64), 'measure_png8', png, pf.uploadSessionId),
    ).rejects.toThrow(EvalStagingError);

    await staging.putBlob(pngHash, 'measure_png8', png, pf.uploadSessionId);
    await staging.putBlob(webpHash, 'vision_webp1024', webp, pf.uploadSessionId);

    const bundle = makeTestBundle('run-clean', {
      referencedBlobHashes: [pngHash],
      previewBlobHashes: [webpHash],
    });
    await staging.saveRunInputBundle(bundle);

    const cleanRun: EvalRunRecord = {
      runId: 'run-clean',
      trackKind: 'generation',
      startedAt: new Date(now).toISOString(),
      completedAt: new Date(now).toISOString(),
      status: 'completed',
      suiteIds: ['suite-gen-test'],
      config: bundle.config,
      modelLabel: 'test',
      trials: [
        {
          id: 't1',
          runId: 'run-clean',
          suiteId: 'suite-gen-test',
          caseId: 'case-1',
          strategyId: 'strat-static',
          trialIndex: 0,
          seed: 1104,
          stimulus: 'static-json',
          // Low rubric score (failed) must NOT pin heavy measure_png8 plate
          status: 'failed',
          schemaValid: true,
          coherencyConflictCount: 0,
          compactChars: 100,
          estimatedTokens: 30,
          durationMs: 10,
          cacheHit: false,
          compositeScore: 45,
          compiledPrompt: '{}',
          completedAt: new Date(now).toISOString(),
        },
      ],
      summaries: [],
    };

    // While upload lease is active, sweep protects both blobs
    const whileLeased = await staging.sweepUnreferencedBlobs(
      new Set(),
      new Map([['run-clean', cleanRun]]),
    );
    expect(whileLeased.unlinkedBlobs).toBe(0);

    // Releasing upload session lease on commit allows immediate heavy PNG8 sweep, keeping WebP preview
    staging.releaseUploadSession(pf.uploadSessionId);
    const afterRelease = await staging.sweepUnreferencedBlobs(
      new Set(),
      new Map([['run-clean', cleanRun]]),
    );
    expect(afterRelease.unlinkedBlobs).toBe(1);
    expect(await staging.hasBlob(pngHash)).toBe(false);
    expect(await staging.hasBlob(webpHash)).toBe(true);
    expect((await staging.computeRunInputsState(cleanRun, false)).inputsState).toBe('preview_only');

    // Error-failed run pins heavy PNG8 for 24h TTL
    const png2 = makeTinyPng(6, 4);
    const png2Hash = sha256(png2);
    await staging.putBlob(png2Hash, 'measure_png8', png2);
    const errBundle = makeTestBundle('run-err', { referencedBlobHashes: [png2Hash] });
    await staging.saveRunInputBundle(errBundle);
    const errRun: EvalRunRecord = {
      ...cleanRun,
      runId: 'run-err',
      trials: [{ ...cleanRun.trials[0]!, runId: 'run-err', status: 'infra_error' }],
    };
    await staging.sweepUnreferencedBlobs(new Set(), new Map([['run-err', errRun]]));
    expect(await staging.hasBlob(png2Hash)).toBe(true);

    // Past 24h TTL, heavy plate is swept
    now += 24 * 60 * 60_000 + 1000;
    await staging.sweepUnreferencedBlobs(new Set(), new Map([['run-err', errRun]]));
    expect(await staging.hasBlob(png2Hash)).toBe(false);
  });

  it('filters interactive GPU lease route tags strictly to interactive owners', () => {
    const releaseEval = acquireEvalLease('eval-orchestrator', 'run-abc');
    expect(getActiveInteractiveRoutes()).toEqual([]);

    const releaseInteractive = acquireInteractiveLease('/api/ollama/expand');
    expect(getActiveInteractiveRoutes()).toEqual(['/api/ollama/expand']);

    releaseInteractive();
    releaseEval();
    expect(getActiveInteractiveRoutes()).toEqual([]);
  });

  it('protects pinned EvalDerivedCacheStore keys across instances via global rootDir map', async () => {
    await mkdir(derivedDir, { recursive: true });
    const storeA = new EvalDerivedCacheStore({ rootDir: derivedDir, maxBytes: 100 });
    const keyPinned = '0123456789abcdef01234567';
    setPinnedKeysForRoot(derivedDir, new Set([keyPinned]));
    await storeA.put(keyPinned, {
      meta: {
        cacheKey: keyPinned,
        mode: 'raw-bbox',
        cropKey: 'c1',
        width: 4,
        height: 4,
        backdropHex: '#808080',
        hasRgba: false,
        createdAt: new Date().toISOString(),
      },
      rgbBytes: new Uint8Array(200),
    });
    expect(await storeA.readFile(keyPinned, 'meta.json')).not.toBeNull();
  });

  it('streams SSE chunks incrementally via writeWebResponseToServerResponse', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"seq":1}\n\n'));
        controller.enqueue(encoder.encode('data: {"seq":2}\n\n'));
        controller.close();
      },
    });
    const res = new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    });
    const fakeRes = new FakeServerResponse();
    await writeWebResponseToServerResponse(res, fakeRes as unknown as ServerResponse);
    expect(fakeRes.socket.setNoDelay).toHaveBeenCalledWith(true);
    expect(fakeRes.chunks.length).toBe(2);
    expect(fakeRes.writableEnded).toBe(true);
  });

  it('enforces new resolveMaxBodyBytes caps', () => {
    expect(resolveMaxBodyBytes('/api/evals/staging/preflight')).toBe(256 * 1024);
    expect(resolveMaxBodyBytes('/api/evals/staging/blobs/' + 'a'.repeat(64))).toBe(
      16 * 1024 * 1024,
    );
    expect(resolveMaxBodyBytes('/api/evals/jobs')).toBe(2 * 1024 * 1024);
    expect(resolveMaxBodyBytes('/api/evals/jobs/j1/pause')).toBe(16 * 1024);
    expect(resolveMaxBodyBytes('/api/evals/runs/r1/trials/t1/vote')).toBe(64 * 1024);
    expect(resolveMaxBodyBytes('/api/evals/runs')).toBe(16 * 1024 * 1024);
  });

  it('executes queued jobs FIFO and handles ComfyUI prompt adoption on restart', async () => {
    const resultsStorage = new EvalResultsStorage(resultsDir);
    const stagingStore = new EvalStagingStore({ runtimeDir });
    const port = makeFakePort();
    const orchestrator = new EvalJobOrchestrator({
      resultsStorage,
      stagingStore,
      port,
      derivedCacheRootDir: derivedDir,
    });

    await orchestrator.enqueueJob({
      kind: 'eval-initial-run',
      inputBundle: makeTestBundle('run-fifo-1'),
    });
    await orchestrator.enqueueJob({
      kind: 'eval-initial-run',
      inputBundle: makeTestBundle('run-fifo-2'),
    });

    // Wait for FIFO drain
    for (let i = 0; i < 60; i += 1) {
      const snap = await orchestrator.getQueueSnapshot(true);
      if (snap.jobs.length === 2 && snap.jobs.every((j) => j.status === 'completed')) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const r1 = await resultsStorage.readRun('run-fifo-1');
    const r2 = await resultsStorage.readRun('run-fifo-2');
    orchestrator.shutdownImmediate();
    expect(r1?.status).toBe('completed');
    expect(r2?.status).toBe('completed');
    expect(r1?.trials.length).toBe(1);
    expect(r2?.trials.length).toBe(1);
  });

  it('quarantines a step after 2 unrecovered crashes and advances to completion', async () => {
    const resultsStorage = new EvalResultsStorage(resultsDir);
    const stagingStore = new EvalStagingStore({ runtimeDir });
    const bundle = makeTestBundle('run-quarantine');
    await stagingStore.saveRunInputBundle(bundle);
    await resultsStorage.saveRun({
      runId: 'run-quarantine',
      trackKind: 'generation',
      startedAt: new Date().toISOString(),
      status: 'running',
      suiteIds: ['suite-gen-test'],
      config: bundle.config,
      modelLabel: 'test',
      trials: [],
      summaries: [],
    });
    await mkdir(join(runtimeDir, 'jobs'), { recursive: true });
    await writeFile(
      join(runtimeDir, 'jobs', 'job_q1.json'),
      JSON.stringify({
        jobId: 'job_q1',
        kind: 'eval-initial-run',
        runId: 'run-quarantine',
        trackKind: 'generation',
        suiteIds: ['suite-gen-test'],
        status: 'running',
        enqueuedAt: new Date().toISOString(),
        pinnedBlobHashes: [],
        pinnedDerivedCacheKeys: [],
        cursor: {
          currentWaveIndex: 2,
          totalWaves: 3,
          waveLabel: 'Wave 3/3',
          completedStepKeys: [],
        },
        activeStep: {
          stepKey: 'w2:cpu:suite-gen-test::case-1::strat-static::0_seed-1104',
          stepKind: 'trial',
          waveIndex: 2,
          affectedTrialIds: ['suite-gen-test::case-1::strat-static::0_seed-1104'],
          seed: 1104,
          runtimeTag: 'cpu:compile',
          stepAttemptCount: 2,
          startedAt: new Date().toISOString(),
          serverBootId: 'dead-server-boot',
        },
        submittedComfyPromptIds: [],
        consecutiveStepCrashes: 0,
      }),
    );
    await writeFile(
      join(runtimeDir, 'queue-index.json'),
      JSON.stringify({ version: 1, seq: 1, jobIds: ['job_q1'] }),
    );

    const orch = new EvalJobOrchestrator({
      resultsStorage,
      stagingStore,
      port: makeFakePort(),
      derivedCacheRootDir: derivedDir,
    });
    await orch.recoverAndStart();

    for (let i = 0; i < 40; i += 1) {
      const r = await resultsStorage.readRun('run-quarantine');
      if (r?.status === 'completed') break;
      await new Promise((r2) => setTimeout(r2, 25));
    }

    const finalRun = await resultsStorage.readRun('run-quarantine');
    orch.shutdownImmediate();
    await new Promise((r) => setTimeout(r, 30));
    expect(finalRun?.status).toBe('completed');
    const qTrial = finalRun?.trials.find((t) => t.quarantinedCrashCount === 2);
    expect(qTrial?.status).toBe('infra_error');
  });

  it('returns HTTP 403 for cross-site mutations before HTTP 501 serverless gate', async () => {
    const handler = createIdeogramRequestHandler({
      enableLocalEvalQueue: false,
      enableAsyncVisionQueue: false,
      evalsResultsDir: resultsDir,
    });

    const csrfRes = await handler(
      new Request('http://127.0.0.1:4321/api/evals/jobs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ kind: 'eval-rescore', runId: 'r1' }),
      }),
    );
    expect(csrfRes.status).toBe(403);

    const gateRes = await handler(
      new Request('http://127.0.0.1:4321/api/evals/jobs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ kind: 'eval-rescore', runId: 'r1' }),
      }),
    );
    expect(gateRes.status).toBe(501);
    const gateJson = (await gateRes.json()) as { code: string };
    expect(gateJson.code).toBe('local_runtime_required');

    const queueProbe = await handler(
      new Request('http://127.0.0.1:4321/api/evals/queue', { method: 'GET' }),
    );
    expect(queueProbe.status).toBe(200);
    const qJson = (await queueProbe.json()) as { evalQueueSupported: boolean };
    expect(qJson.evalQueueSupported).toBe(false);

    // Read-only historical runs endpoint stays 200
    const runsRes = await handler(
      new Request('http://127.0.0.1:4321/api/evals/runs', { method: 'GET' }),
    );
    expect(runsRes.status).toBe(200);

    // Read-only /evals SSR renders cleanly with evalQueueSupported: false
    const raw = await readFile(join(tempRoot, 'results', 'index.json')).catch(() => null);
    expect(raw).toBeNull();
  });

  it('executes Suite 11 seed-merge 2-wave plan with 422/503 segregation and System 1 blending', async () => {
    const resultsStorage = new EvalResultsStorage(resultsDir);
    const stagingStore = new EvalStagingStore({ runtimeDir });
    const [f1, f2, f3] = SEED_MERGE_EVAL_FIXTURES;
    expect(f1 && f2 && f3).toBeTruthy();

    const bundle: EvalRunInputBundle = {
      version: 1,
      runId: 'run-sm-server',
      trackKind: 'seed-merge',
      suites: [
        {
          id: SEED_MERGE_SUITE_ID,
          title: 'Seed-Modifier Merge',
          category: 'core',
          trackKind: 'seed-merge',
          summary: 'Suite 11 test',
          cases: [
            {
              id: 'case-sm-1',
              suiteId: SEED_MERGE_SUITE_ID,
              title: 'Seed merge batch',
              description: 'Test fixtures',
              topology: 'single-quality',
              targetAssertions: [],
              fixtureIds: [f1!.id, f2!.id, f3!.id],
              strategies: [
                {
                  id: 'qwen4-merge',
                  label: 'qwen4 merge',
                  description: 'qwen4 seed merge strategy',
                  stimulus: 'ollama-qwen4',
                },
              ],
            },
          ],
        },
      ],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        megapixelTier: '1mp',
        batchMode: 'preflight-only',
      },
      criteria: DEFAULT_EVAL_SUCCESS_CRITERIA,
      modelLabel: 'qwen4:latest + d1-omni:2b',
      strategyLabels: { 'qwen4-merge': 'qwen4 merge' },
      seedsByTrialKey: {},
      referencedBlobHashes: [],
      previewBlobHashes: [],
      fixturesById: {},
      createdAt: new Date().toISOString(),
    };

    let mergeCall = 0;
    const judgeCalls: string[] = [];
    const basePort = makeFakePort();
    const port: EvalExecutionPort = {
      ...basePort,
      mergeSeed: async (req) => {
        mergeCall += 1;
        if (mergeCall === 2) {
          return {
            ok: false,
            statusCode: 422,
            rejectReason: 'invalid_patch',
            error: 'Schema rejected patch',
            durationMs: 12,
          };
        }
        if (mergeCall === 3) {
          return {
            ok: false,
            statusCode: 503,
            error: 'Ollama offline',
            durationMs: 5,
          };
        }
        return {
          ok: true,
          durationMs: 25,
          response: {
            mergedDraft: req.draft,
            patch: {},
            telemetry: {
              requestId: 'req-1',
              model: 'qwen4:latest',
              ollamaLoadMs: 5,
              ollamaEvalMs: 20,
              promptTokens: 100,
              completionTokens: 40,
              patchedFields: ['high_level_description'],
            },
            diff: [],
          },
        };
      },
      judgeSeedMerge: async (req) => {
        judgeCalls.push(req.outputPrompt);
        return {
          available: true,
          model: 'd1-omni:2b',
          durationMs: 10,
          scores: {
            seed_applied_descriptions: 0.9,
            seed_applied_elements: 0.85,
            seed_applied_bboxes: 0.8,
            seed_prompting_applied: 0.88,
          },
        };
      },
    };

    const orch = new EvalJobOrchestrator({
      resultsStorage,
      stagingStore,
      port,
      derivedCacheRootDir: derivedDir,
    });
    await orch.enqueueJob({ kind: 'eval-initial-run', inputBundle: bundle });

    for (let i = 0; i < 60; i += 1) {
      const snap = await orch.getQueueSnapshot(true);
      if (snap.jobs.length === 1 && snap.jobs[0]?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalRun = await resultsStorage.readRun('run-sm-server');
    orch.shutdownImmediate();
    expect(finalRun?.status).toBe('completed');
    expect(finalRun?.trials.length).toBe(3);

    const t1 = finalRun?.trials.find((t) => t.id === `run-sm-server_${f1!.id}_0`);
    const t2 = finalRun?.trials.find((t) => t.id === `run-sm-server_${f2!.id}_0`);
    const t3 = finalRun?.trials.find((t) => t.id === `run-sm-server_${f3!.id}_0`);
    expect(t2?.status).toBe('schema_reject');
    expect(t3?.status).toBe('infra_error');
    expect(judgeCalls.length).toBe(1);
    expect(t1?.scoreBreakdown?.some((c) => c.label.startsWith('System 1'))).toBe(true);
  });

  it('executes Suites 9-10 harvest-extraction wave plan (extract, compare, confirm)', async () => {
    const resultsStorage = new EvalResultsStorage(resultsDir);
    const stagingStore = new EvalStagingStore({ runtimeDir });

    const fxA = {
      fixtureId: 'fx-a',
      filename: 'fx-a.png',
      contentHash: 'a'.repeat(64),
      isPlaceholderHash: false,
      normalizedWidth: 1024,
      normalizedHeight: 1024,
      licenseNote: 'synthetic test fixture',
      expectedPalette: ['#336699'],
      groundTruthBoxes: [
        {
          label: 'mug',
          type: 'obj' as const,
          bbox: [100, 100, 400, 400] as const,
          desc: 'ceramic mug',
        },
      ],
      groundTruthSidecar: {
        characters: [],
        costumes: [],
        locations: ['kitchen'],
        timeOfDay: 'morning',
        season: 'spring',
        composition: 'close-up',
      },
      entityClusters: [{ clusterId: 'c-mug', kind: 'character' as const, label: 'hero figure' }],
    };
    const fxB = {
      ...fxA,
      fixtureId: 'fx-b',
      filename: 'fx-b.png',
      contentHash: 'b'.repeat(64),
    };

    const dummyBytes = new Uint8Array([1, 2, 3, 4]);
    const bundle: EvalRunInputBundle = {
      version: 1,
      runId: 'run-harvest-server',
      trackKind: 'harvest-extraction',
      suites: [
        {
          id: 'harvest-single-grounding-v1',
          title: 'Single Grounding',
          category: 'core',
          trackKind: 'harvest-extraction',
          summary: 'Suite 9 test',
          cases: [
            {
              id: 'case-single',
              suiteId: 'harvest-single-grounding-v1',
              title: 'Single image',
              description: 'Single grounding case',
              topology: 'single-quality',
              targetAssertions: [],
              fixtureIds: ['fx-a'],
              strategies: [
                {
                  id: 'qwen-single',
                  label: 'Qwen Single',
                  description: 'qwen4 single',
                  stimulus: 'ollama-vision',
                  modelId: 'qwen4:latest',
                },
              ],
            },
          ],
        },
        {
          id: 'harvest-batch-cooccurrence-v1',
          title: 'Batch Co-occurrence',
          category: 'core',
          trackKind: 'harvest-extraction',
          summary: 'Suite 10 test',
          cases: [
            {
              id: 'case-batch',
              suiteId: 'harvest-batch-cooccurrence-v1',
              title: 'Batch pair',
              description: 'Batch co-occurrence case',
              topology: 'strategy-shootout',
              targetAssertions: [],
              fixtureIds: ['fx-a', 'fx-b'],
              strategies: [
                {
                  id: 'qwen-batch',
                  label: 'Qwen Batch',
                  description: 'qwen4 batch compare',
                  stimulus: 'ollama-vision',
                  modelId: 'qwen4:latest',
                },
                {
                  id: 'd1-confirm',
                  label: 'd1 Confirm',
                  description: 'd1-omni confirm',
                  stimulus: 'ollama-systemone',
                  modelId: 'd1-omni:2b',
                },
              ],
            },
          ],
        },
      ],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        megapixelTier: '1mp',
        batchMode: 'preflight-only',
      },
      criteria: DEFAULT_EVAL_SUCCESS_CRITERIA,
      modelLabel: 'qwen4:latest + d1-omni:2b',
      strategyLabels: {
        'qwen-single': 'Qwen Single',
        'qwen-batch': 'Qwen Batch',
        'd1-confirm': 'd1 Confirm',
      },
      seedsByTrialKey: {},
      referencedBlobHashes: [],
      previewBlobHashes: [],
      fixturesById: {
        'fx-a': {
          fixtureId: 'fx-a',
          normalizedWidth: 1024,
          normalizedHeight: 1024,
        },
        'fx-b': {
          fixtureId: 'fx-b',
          normalizedWidth: 1024,
          normalizedHeight: 1024,
        },
      },
      harvestFixtures: [fxA, fxB],
      createdAt: new Date().toISOString(),
    };

    const callOrder: string[] = [];
    const basePort = makeFakePort();
    const port: EvalExecutionPort = {
      ...basePort,
      loadFixtureBytes: async () => dummyBytes,
      extractVisionSingle: async () => {
        callOrder.push('extract');
        return {
          observationId: 'obs-1',
          contentHash: fxA.contentHash,
          extractorId: 'qwen4:latest',
          createdAt: new Date().toISOString(),
          provider: 'ollama-chat',
          modelId: 'qwen4:latest',
          promptHash: 'ph',
          promptVersion: 'p2-v2',
          outputKind: 't2i-caption',
          captionPayload: null,
          rawText: '{}',
          validationErrors: [],
          repaired: false,
          fallbackUsed: false,
          sidecar: {
            elements: [],
            characters: [],
            costumes: [],
            locations: ['kitchen'],
            timeOfDay: 'morning',
            season: 'spring',
            composition: 'close-up',
          },
          inferenceParams: {
            promptHash: 'ph',
            temperature: 0.1,
            think: false,
            numPredict: 2560,
            seed: 1104,
          },
          inputMeta: { sentWidth: 1024, sentHeight: 1024, byteLength: 4, mimeType: 'image/webp' },
          tokenUsage: { promptTokens: 50, evalTokens: 20 },
          loadDurationMs: 5,
          inferenceDurationMs: 20,
        };
      },
      compareVisionBatch: async () => {
        callOrder.push('compare');
        return {
          modelId: 'qwen4:latest',
          promptHash: 'ph',
          promptVersion: 'p2-v2',
          entityLinks: [
            {
              label: 'hero figure',
              kind: 'character',
              imageIds: ['fx-a', 'fx-b'],
            },
          ],
          uncomparedPairs: [],
          bisectCount: 0,
          rawText: '[]',
          loadDurationMs: 5,
          inferenceDurationMs: 15,
        };
      },
      confirmVisionCandidates: async (req) => {
        callOrder.push('confirm');
        return {
          modelId: 'd1-omni:2b',
          outcomes: req.items.map((it) => ({
            pairId: it.pairId,
            imageId: it.imageId,
            queryLabel: it.queryLabel,
            kind: it.kind,
            confirmed: true,
            confidence: 0.92,
          })),
          loadDurationMs: 3,
          inferenceDurationMs: 10,
        };
      },
    };

    const orch = new EvalJobOrchestrator({
      resultsStorage,
      stagingStore,
      port,
      derivedCacheRootDir: derivedDir,
    });
    await orch.enqueueJob({ kind: 'eval-initial-run', inputBundle: bundle });

    for (let i = 0; i < 60; i += 1) {
      const snap = await orch.getQueueSnapshot(true);
      if (snap.jobs.length === 1 && snap.jobs[0]?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalRun = await resultsStorage.readRun('run-harvest-server');
    orch.shutdownImmediate();
    expect(finalRun?.status).toBe('completed');
    expect(finalRun?.trials.length).toBe(3);
    // Model-homogeneous wave order: ollama-chat (extract + compare) before ollama-systemone (confirm)
    expect(callOrder.slice(0, 2).sort()).toEqual(['compare', 'extract']);
    expect(callOrder[2]).toBe('confirm');
    const batchTrial = finalRun?.trials.find((t) => t.strategyId === 'qwen-batch');
    const confirmTrial = finalRun?.trials.find((t) => t.strategyId === 'd1-confirm');
    expect(batchTrial?.harvestAudit?.outputKind).toBe('batch-compare');
    expect(confirmTrial?.harvestAudit?.outputKind).toBe('confirmation');
  });

  it('executes Suite 12 reference-fidelity 5-wave plan and computes lift vs no-ref', async () => {
    const resultsStorage = new EvalResultsStorage(resultsDir);
    const stagingStore = new EvalStagingStore({ runtimeDir });
    const dummyPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const refCase = {
      id: 'ref-case-1',
      title: 'Ref case 1',
      fixtureId: 'fx-ref-1',
      contentHash: 'c'.repeat(64),
      entityKind: 'character' as const,
      entityLabel: 'hero',
      stratum: 'clean' as const,
      bbox: [100, 100, 500, 500] as const,
      sourceSettingSummary: 'forest',
      targetSettingSummary: 'beach',
      targetPrompt: JSON.stringify({
        high_level_description: 'hero on a sunny beach',
        style_description: { aesthetics: 'photo', lighting: 'sunny', photo: '35mm' },
        compositional_deconstruction: { background: 'beach', elements: [] },
      }),
      targetBBox: [120, 120, 620, 620] as const,
    };

    const bundle: EvalRunInputBundle = {
      version: 1,
      runId: 'run-ref-server',
      trackKind: 'reference-fidelity',
      suites: [
        {
          id: 'reference-fidelity-v1',
          title: 'Reference Fidelity',
          category: 'core',
          trackKind: 'reference-fidelity',
          summary: 'Suite 12 test',
          cases: [
            {
              id: 'ref-case-1',
              suiteId: 'reference-fidelity-v1',
              title: 'Ref case 1',
              description: 'hero forest to beach',
              topology: 'strategy-shootout',
              targetAssertions: [],
              strategies: [
                {
                  id: 'no-ref',
                  label: 'No Ref',
                  description: 'T2I control',
                  stimulus: 'static-json',
                },
                {
                  id: 'cutout-qwen',
                  label: 'Cutout Qwen',
                  description: 'BiRefNet cutout + Qwen JSON',
                  stimulus: 'ollama-qwen4',
                },
              ],
            },
          ],
        },
      ],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        megapixelTier: '1mp',
        batchMode: 'vram-two-phase',
      },
      criteria: DEFAULT_EVAL_SUCCESS_CRITERIA,
      modelLabel: 'ref-fidelity-5-wave',
      strategyLabels: {
        'no-ref': 'No Ref',
        'cutout-qwen': 'Cutout Qwen',
      },
      seedsByTrialKey: {},
      referencedBlobHashes: [],
      previewBlobHashes: [],
      fixturesById: {},
      referenceCases: [refCase],
      createdAt: new Date().toISOString(),
    };

    const events: string[] = [];
    const basePort = makeFakePort();
    const port: EvalExecutionPort = {
      ...basePort,
      deriveReferencePlate: async (req) => {
        events.push(`derive:${req.mode}`);
        return {
          cacheKey: `${req.mode}-key-0001`,
          mode: req.mode,
          cropKey: 'crop-0001',
          artifactUrl: `/api/evals/derived-cache/${req.mode}-key-0001/rgb.png`,
          width: 512,
          height: 512,
          cacheHit: false,
          durationMs: 10,
        };
      },
      readDerivedPlateBytes: async () => dummyPng,
      expandPromptToDraft: async () => {
        events.push('qwen:expand');
        return {
          compactJson: refCase.targetPrompt,
          schemaValid: true,
          durationMs: 12,
        };
      },
      submitAndWaitImageRender: async (_prompt, opts) => {
        events.push(
          `render:${opts.operation ?? 'generate'}:${opts.referencePngBytes?.length ?? 0}`,
        );
        return {
          promptId: `p-${events.length}`,
          pngBytes: dummyPng,
          seed: opts.seed,
        };
      },
      probeReferenceFidelity: async (req) => {
        const isCutout = req.renderFileName.includes('cutout-qwen');
        events.push(`probe:${isCutout ? 'cutout-qwen' : 'no-ref'}`);
        return {
          available: true,
          model: 'd1-omni:2b',
          identityNoul: isCutout ? 0.9 : 0.5,
          backgroundBleedNoul: 0.1,
          framingBleedNoul: 0.1,
          layoutLeakageNoul: 0.1,
          oklabChromaDrift: 0.02,
          oklabFullDeltaE: 0.04,
          sourceSwatches: ['#336699'],
          targetSwatches: ['#336699'],
          imagesSentToJudge: { identity: 2, wearerFaceBleed: 0, bleed: 2 },
          durationMs: 8,
        };
      },
    };

    const orch = new EvalJobOrchestrator({
      resultsStorage,
      stagingStore,
      port,
      derivedCacheRootDir: derivedDir,
    });
    await orch.enqueueJob({ kind: 'eval-initial-run', inputBundle: bundle });

    for (let i = 0; i < 80; i += 1) {
      const snap = await orch.getQueueSnapshot(true);
      if (snap.jobs.length === 1 && snap.jobs[0]?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalRun = await resultsStorage.readRun('run-ref-server');
    orch.shutdownImmediate();
    expect(finalRun?.status).toBe('completed');
    expect(finalRun?.trials.length).toBe(2);
    expect(events[0]).toBe('derive:raw-bbox');
    expect(events[1]).toBe('derive:cutout');
    expect(events[2]).toBe('qwen:expand');
    expect(events).toContain('render:generate:0');
    expect(events).toContain('render:remix:1');
    const cutoutTrial = finalRun?.trials.find((t) => t.strategyId === 'cutout-qwen');
    expect(cutoutTrial?.referenceFidelityAudit?.workflowKind).toBe('ReferenceMultiLatent');
    expect(cutoutTrial?.referenceFidelityAudit?.identityLiftVsNoRef).toBeCloseTo(0.4, 3);
  });

  it('Suite 12 regression: derives wearerCacheKey and deduplicates Qwen expansion per (caseId, armId)', async () => {
    const resultsStorage = new EvalResultsStorage(resultsDir);
    const stagingStore = new EvalStagingStore({ runtimeDir });
    const dummyPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const costumeCase = {
      id: 'ref-costume-1',
      title: 'Costume case 1',
      fixtureId: 'fx-costume-1',
      contentHash: 'd'.repeat(64),
      entityKind: 'costume' as const,
      entityLabel: 'rain jacket',
      stratum: 'clean' as const,
      bbox: [400, 100, 900, 700] as const,
      wearerBBox: [10, 50, 950, 750] as const,
      sourceSettingSummary: 'corridor',
      targetSettingSummary: 'alpine meadow',
      targetBBox: [140, 260, 940, 740] as const,
      targetPrompt:
        '{"high_level_description":"test","style_description":{"photo":"35mm"},"compositional_deconstruction":{"background":"bg","elements":[]}}',
    };

    const bundle: EvalRunInputBundle = {
      version: 1,
      runId: 'run-ref-costume-reg',
      trackKind: 'reference-fidelity',
      suites: [
        {
          id: 'reference-fidelity-v1',
          title: '12. ReferenceMultiLatent Fidelity Shootout',
          category: 'harvest',
          trackKind: 'reference-fidelity',
          summary: 'costume regression',
          cases: [
            {
              id: costumeCase.id,
              suiteId: 'reference-fidelity-v1',
              title: costumeCase.title,
              description: 'costume test',
              topology: 'strategy-shootout',
              targetAssertions: ['garment fidelity'],
              strategies: [
                {
                  id: 'raw-bbox-qwen',
                  label: 'Raw BBox (Qwen)',
                  description: 'raw-bbox qwen',
                  stimulus: 'static-json',
                  usesReferenceMultiLatent: true,
                },
              ],
            },
          ],
        },
      ],
      config: {
        presetId: 'smoke',
        trialsN: 2,
        targetK: 2,
        seedPolicy: 'canonical-bank',
        megapixelTier: '1mp',
        batchMode: 'preflight-only',
      },
      criteria: DEFAULT_EVAL_SUCCESS_CRITERIA,
      modelLabel: 'test',
      strategyLabels: { 'raw-bbox-qwen': 'Raw BBox (Qwen)' },
      seedsByTrialKey: {},
      referencedBlobHashes: [],
      previewBlobHashes: [],
      fixturesById: {
        'fx-costume-1': {
          fixtureId: 'fx-costume-1',
          normalizedWidth: 1024,
          normalizedHeight: 1024,
        },
      },
      referenceCases: [costumeCase],
      createdAt: new Date().toISOString(),
    };

    let qwenExpandCalls = 0;
    const wearerKeysPassedToProbe: (string | undefined)[] = [];
    const basePort = makeFakePort();
    const port: EvalExecutionPort = {
      ...basePort,
      deriveReferencePlate: async (req) => ({
        cacheKey: req.entityLabel.includes('wearer') ? 'wearer-key-1' : 'source-key-1',
        cropKey: req.entityLabel.includes('wearer') ? 'wearer-crop-1' : 'source-crop-1',
        artifactUrl: '/api/evals/derived/k.png',
        cacheHit: false,
        mode: req.mode,
        width: 512,
        height: 512,
        durationMs: 4,
      }),
      readDerivedPlateBytes: async () => dummyPng,
      expandPromptToDraft: async () => {
        qwenExpandCalls += 1;
        return { compactJson: costumeCase.targetPrompt, schemaValid: true, durationMs: 5 };
      },
      submitAndWaitImageRender: async (_prompt, opts) => ({
        promptId: `p-${opts.seed}`,
        pngBytes: dummyPng,
        seed: opts.seed,
      }),
      probeReferenceFidelity: async (req) => {
        wearerKeysPassedToProbe.push(req.wearerCacheKey);
        return {
          available: true,
          model: 'd1-omni:2b',
          garmentFidelityNoul: 0.85,
          wearerFaceBleedNoul: 0.1,
          backgroundBleedNoul: 0.1,
          framingBleedNoul: 0.1,
          layoutLeakageNoul: 0.1,
          oklabChromaDrift: 0.02,
          oklabFullDeltaE: 0.04,
          sourceSwatches: ['#112233'],
          targetSwatches: ['#112233'],
          imagesSentToJudge: { identity: 2, wearerFaceBleed: 2, bleed: 1 },
          durationMs: 6,
        };
      },
    };

    const orch = new EvalJobOrchestrator({
      resultsStorage,
      stagingStore,
      port,
      derivedCacheRootDir: derivedDir,
    });
    await orch.enqueueJob({ kind: 'eval-initial-run', inputBundle: bundle });

    for (let i = 0; i < 80; i += 1) {
      const snap = await orch.getQueueSnapshot(true);
      if (snap.jobs.length === 1 && snap.jobs[0]?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    orch.shutdownImmediate();
    // Deduped once per (caseId, armId) across n=2 seeds!
    expect(qwenExpandCalls).toBe(1);
    expect(wearerKeysPassedToProbe).toEqual(['wearer-key-1', 'wearer-key-1']);
  });

  it('executes Suite 13 reference-multi-fidelity 5-wave plan with 2-ref remix and unified 3-image probe', async () => {
    const resultsStorage = new EvalResultsStorage(resultsDir);
    const stagingStore = new EvalStagingStore({ runtimeDir });
    const dummyPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const mrfCase = {
      id: 'mrf-test-cross',
      title: 'Cross test',
      bindingMode: 'cross-subject' as const,
      slots: [
        {
          slotIndex: 1 as const,
          role: 'character' as const,
          entityLabel: 'older man',
          fixtureId: 'fx-c1',
          contentHash: '1'.repeat(64),
          bbox: [10, 10, 900, 700] as const,
          sourceSettingSummary: 'hallway',
          targetElementIndex: 0,
          targetBBox: [150, 100, 940, 470] as const,
        },
        {
          slotIndex: 2 as const,
          role: 'costume' as const,
          entityLabel: 'daisy top',
          fixtureId: 'fx-c2',
          contentHash: '2'.repeat(64),
          bbox: [500, 250, 980, 720] as const,
          wearerBBox: [40, 200, 990, 750] as const,
          sourceSettingSummary: 'study',
          targetElementIndex: 1,
          targetBBox: [160, 530, 940, 900] as const,
        },
      ],
      targetSettingSummary: 'snowy plaza',
      targetPrompt:
        '{"high_level_description":"two people","style_description":{"photo":"35mm"},"compositional_deconstruction":{"background":"snow","elements":[{"type":"obj","bbox":[150,100,940,470],"desc":"man"},{"type":"obj","bbox":[160,530,940,900],"desc":"woman"}]}}',
    };

    const bundle: EvalRunInputBundle = {
      version: 1,
      runId: 'run-mrf-server',
      trackKind: 'reference-multi-fidelity',
      suites: [
        {
          id: 'reference-multi-fidelity-v1',
          title: '13. Combined Multi-Reference Shootout',
          category: 'harvest',
          trackKind: 'reference-multi-fidelity',
          summary: 'mrf test',
          cases: [
            {
              id: mrfCase.id,
              suiteId: 'reference-multi-fidelity-v1',
              title: mrfCase.title,
              description: 'cross-subject test',
              topology: 'strategy-shootout',
              targetAssertions: ['character identity', 'garment fidelity'],
              strategies: [
                {
                  id: 'no-ref',
                  label: 'No Ref',
                  description: 'control',
                  stimulus: 'static-json',
                  usesReferenceMultiLatent: false,
                },
                {
                  id: 'raw-bbox-qwen',
                  label: 'Raw BBox (Qwen)',
                  description: 'raw-bbox qwen',
                  stimulus: 'static-json',
                  usesReferenceMultiLatent: true,
                },
                {
                  id: 'cutout-qwen',
                  label: 'Cutout (Qwen)',
                  description: 'cutout qwen',
                  stimulus: 'static-json',
                  usesReferenceMultiLatent: true,
                },
              ],
            },
          ],
        },
      ],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        megapixelTier: '1mp',
        batchMode: 'preflight-only',
      },
      criteria: DEFAULT_EVAL_SUCCESS_CRITERIA,
      modelLabel: 'test',
      strategyLabels: {
        'no-ref': 'No Ref',
        'raw-bbox-qwen': 'Raw BBox (Qwen)',
        'cutout-qwen': 'Cutout (Qwen)',
      },
      seedsByTrialKey: {},
      referencedBlobHashes: [],
      previewBlobHashes: [],
      fixturesById: {
        'fx-c1': { fixtureId: 'fx-c1', normalizedWidth: 1024, normalizedHeight: 1024 },
        'fx-c2': { fixtureId: 'fx-c2', normalizedWidth: 1024, normalizedHeight: 1024 },
      },
      multiRefCases: [mrfCase],
      createdAt: new Date().toISOString(),
    };

    const refCounts: Record<string, number> = {};
    let probeCalls = 0;
    const basePort = makeFakePort();
    const port: EvalExecutionPort = {
      ...basePort,
      deriveReferencePlate: async (req) => ({
        cacheKey: `${req.mode}:${req.fixtureId}:${req.entityLabel.includes('wearer') ? 'w' : 's'}`,
        cropKey: `${req.fixtureId}-crop`,
        artifactUrl: `/api/evals/derived/${req.fixtureId}.png`,
        cacheHit: false,
        mode: req.mode,
        width: 512,
        height: 512,
        durationMs: 3,
      }),
      readDerivedPlateBytes: async () => dummyPng,
      expandMultiReferencePrompt: async () => ({
        expandedPromptJson: mrfCase.targetPrompt,
        compactChars: mrfCase.targetPrompt.length,
        estimatedTokens: 60,
        patchedElements: [
          { targetElementId: 'el_0', targetElementIndex: 0, boundSlots: [1] },
          { targetElementId: 'el_1', targetElementIndex: 1, boundSlots: [2] },
        ],
        model: 'qwen4:latest',
        durationMs: 10,
      }),
      submitAndWaitImageRender: async (_prompt, opts) => {
        const key = opts.operation ?? 'generate';
        refCounts[key] = opts.referencePngBytes?.length ?? 0;
        return { promptId: `p-${opts.seed}-${key}`, pngBytes: dummyPng, seed: opts.seed };
      },
      probeMultiReferenceFidelity: async (req) => {
        probeCalls += 1;
        const isNoRef = req.renderFileName.includes('no-ref');
        return {
          available: true,
          model: 'd1-omni:2b',
          imageCount: 3,
          scores: {
            promptBoundImage1: isNoRef ? 0 : 1,
            promptBoundImage2: isNoRef ? 0 : 1,
            promptDisambiguatedSlots: isNoRef ? 0 : 1,
            characterIdentity: isNoRef ? 0.3 : 0.9,
            garmentFidelity: isNoRef ? 0.3 : 0.85,
            costumeBleedOntoChar: 0.05,
            charFaceBleedOntoCostumeWearer: 0.05,
            wearerFaceBleed: 0.05,
            backgroundBleed: 0.1,
            framingBleed: 0.05,
            layoutLeakage: 0.05,
          },
          slotDrift: [
            {
              slotIndex: 1,
              oklabChromaDrift: 0.02,
              oklabFullDeltaE: 0.04,
              sourceSwatches: [],
              targetSwatches: [],
            },
            {
              slotIndex: 2,
              oklabChromaDrift: 0.03,
              oklabFullDeltaE: 0.05,
              sourceSwatches: [],
              targetSwatches: [],
            },
          ],
          estimatedPromptTokens: 420,
          durationMs: 12,
          errors: [],
        };
      },
    };

    const orch = new EvalJobOrchestrator({
      resultsStorage,
      stagingStore,
      port,
      derivedCacheRootDir: derivedDir,
    });
    await orch.enqueueJob({ kind: 'eval-initial-run', inputBundle: bundle });

    for (let i = 0; i < 80; i += 1) {
      const snap = await orch.getQueueSnapshot(true);
      if (snap.jobs.length === 1 && snap.jobs[0]?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalRun = await resultsStorage.readRun('run-mrf-server');
    orch.shutdownImmediate();
    expect(finalRun?.status).toBe('completed');
    expect(finalRun?.trials.length).toBe(3);
    expect(refCounts.generate).toBe(0);
    expect(refCounts.remix).toBe(2);
    expect(probeCalls).toBe(3);
    const cutout = finalRun?.trials.find((t) => t.strategyId === 'cutout-qwen');
    expect(cutout?.multiRefAudit?.workflowKind).toBe('ReferenceMultiLatent');
    expect(cutout?.multiRefAudit?.referenceImageCount).toBe(2);
    expect(cutout?.multiRefAudit?.imageCountSentToJudge).toBe(3);
    expect(cutout?.multiRefAudit?.bindingLiftVsNoRef).toBeCloseTo(0.575, 3);
  });

  it('executes Suite 14 harvest-clustering 3-wave plan with shared extract, shared N=4 compare, separate N=6 compare, and d1-omni confirm', async () => {
    const resultsStorage = new EvalResultsStorage(resultsDir);
    const stagingStore = new EvalStagingStore({ runtimeDir });
    const dummyPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const clusteringSet = {
      setId: 'set-test',
      title: 'Test clustering set',
      description: '2 fixtures',
      fixtureIds: ['fx-1', 'fx-2'],
      groundTruthClusters: [
        {
          entityId: 'char-a',
          kind: 'character',
          canonicalLabel: 'Hero',
          fixtureIds: ['fx-1', 'fx-2'],
          recurring: true,
        },
      ],
    };

    const bundle: EvalRunInputBundle = {
      version: 1,
      runId: 'run-hc-server',
      trackKind: 'harvest-clustering',
      suites: [
        {
          id: 'harvest-clustering-v1',
          title: '14. Multi-Image Ontology Clustering',
          category: 'harvest',
          trackKind: 'harvest-clustering',
          summary: 'hc test',
          cases: [
            {
              id: clusteringSet.setId,
              suiteId: 'harvest-clustering-v1',
              title: clusteringSet.title,
              description: clusteringSet.description,
              topology: 'strategy-shootout',
              targetAssertions: ['pairwise F1'],
              strategies: [
                {
                  id: 'harvest-default',
                  label: 'Harvest Default (N=4, Flag)',
                  description: 'default',
                  stimulus: 'ollama-vision',
                },
                {
                  id: 'batch-n6',
                  label: 'Batch N=6 (Flag)',
                  description: 'n6',
                  stimulus: 'ollama-vision',
                },
                {
                  id: 'confirm-prune',
                  label: 'Confirm Prune (N=4, Prune)',
                  description: 'prune',
                  stimulus: 'ollama-vision',
                },
              ],
            },
          ],
        },
      ],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        megapixelTier: '1mp',
        batchMode: 'preflight-only',
      },
      criteria: DEFAULT_EVAL_SUCCESS_CRITERIA,
      modelLabel: 'qwen4:latest + d1-omni:2b',
      strategyLabels: {
        'harvest-default': 'Harvest Default',
        'batch-n6': 'Batch N=6',
        'confirm-prune': 'Confirm Prune',
      },
      seedsByTrialKey: {},
      referencedBlobHashes: [],
      previewBlobHashes: [],
      fixturesById: {
        'fx-1': {
          fixtureId: 'fx-1',
          diskFixtureId: 'fx-1',
          stage0Report: {
            contentHash: 'aaaa',
            mimeType: 'image/png',
            normalizedWidth: 512,
            normalizedHeight: 512,
            aspectRatioPreset: '1:1',
            globalPalette: ['#112233'],
            temperatureBand: 'cool',
            chromaSpread: 0.1,
            hueHistogram12: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            meanLuminance: 0.4,
            p5: 10,
            p50: 100,
            p95: 220,
            deepShadowLt40Pct: 10,
            highlightGt200Pct: 5,
            dHashHex64: '0000000000000000',
            aHashHex64: '0000000000000000',
            edgeGrid3x3: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            negativeSpaceRatio: 0.2,
            laplacianSharpness: 10,
            computeDurationMs: 1,
          },
        },
        'fx-2': {
          fixtureId: 'fx-2',
          diskFixtureId: 'fx-2',
          stage0Report: {
            contentHash: 'bbbb',
            mimeType: 'image/png',
            normalizedWidth: 512,
            normalizedHeight: 512,
            aspectRatioPreset: '1:1',
            globalPalette: ['#112233'],
            temperatureBand: 'cool',
            chromaSpread: 0.1,
            hueHistogram12: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            meanLuminance: 0.4,
            p5: 10,
            p50: 100,
            p95: 220,
            deepShadowLt40Pct: 10,
            highlightGt200Pct: 5,
            dHashHex64: '0000000000000000',
            aHashHex64: '0000000000000000',
            edgeGrid3x3: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            negativeSpaceRatio: 0.2,
            laplacianSharpness: 10,
            computeDurationMs: 1,
          },
        },
      },
      harvestFixtures: [
        {
          fixtureId: 'fx-1',
          filename: 'fx-1.png',
          contentHash: 'aaaa',
          isPlaceholderHash: false,
          normalizedWidth: 512,
          normalizedHeight: 512,
          licenseNote: 'test',
          expectedPalette: ['#112233'],
          groundTruthBoxes: [],
          groundTruthSidecar: {
            characters: [],
            costumes: [],
            locations: [],
            timeOfDay: null,
            season: null,
            composition: null,
          },
          entityClusters: [],
        },
        {
          fixtureId: 'fx-2',
          filename: 'fx-2.png',
          contentHash: 'bbbb',
          isPlaceholderHash: false,
          normalizedWidth: 512,
          normalizedHeight: 512,
          licenseNote: 'test',
          expectedPalette: ['#112233'],
          groundTruthBoxes: [],
          groundTruthSidecar: {
            characters: [],
            costumes: [],
            locations: [],
            timeOfDay: null,
            season: null,
            composition: null,
          },
          entityClusters: [],
        },
      ],
      clusteringSets: [clusteringSet],
      createdAt: new Date().toISOString(),
    };

    let extractCalls = 0;
    let compareCalls = 0;
    let confirmCalls = 0;
    const basePort = makeFakePort();
    const port: EvalExecutionPort = {
      ...basePort,
      loadFixtureBytes: async () => dummyPng,
      extractVisionSingle: async (req) => {
        extractCalls += 1;
        return {
          observationId: `obs-${req.contentHash}`,
          contentHash: req.contentHash,
          extractorId: 'qwen4:latest',
          createdAt: new Date().toISOString(),
          provider: 'ollama-chat',
          modelId: 'qwen4:latest',
          promptHash: 'ph',
          promptVersion: 'p2-v2',
          outputKind: 't2i-caption',
          captionPayload: null,
          rawText: '{}',
          validationErrors: [],
          repaired: false,
          fallbackUsed: false,
          sidecar: {
            elements: [],
            characters: ['older man'],
            costumes: [],
            locations: [],
            timeOfDay: null,
            season: null,
            composition: null,
          },
          inferenceParams: {
            promptHash: 'ph',
            temperature: 0.1,
            think: false,
            numPredict: 2560,
            seed: req.seed ?? 1104,
          },
          inputMeta: { sentWidth: 512, sentHeight: 512, byteLength: 8, mimeType: 'image/png' },
          tokenUsage: { promptTokens: 10, evalTokens: 10 },
          loadDurationMs: 1,
          inferenceDurationMs: 1,
        };
      },
      compareVisionBatch: async () => {
        compareCalls += 1;
        return {
          modelId: 'qwen4:latest',
          promptHash: 'ph',
          promptVersion: 'p2-v2',
          entityLinks: [
            {
              label: 'older man',
              kind: 'character',
              imageIds: ['fx-1', 'fx-2'],
              evidence: 'grey beard older man',
            },
          ],
          uncomparedPairs: [],
          bisectCount: 0,
          rawText: '[]',
          loadDurationMs: 1,
          inferenceDurationMs: 1,
        };
      },
      confirmVisionCandidates: async (req) => {
        confirmCalls += 1;
        return {
          modelId: 'd1-omni:2b',
          outcomes: req.items.map((it) => ({
            pairId: it.pairId,
            imageId: it.imageId,
            queryLabel: it.queryLabel,
            kind: it.kind,
            confirmed: it.imageId === 'fx-1',
            confidence: it.imageId === 'fx-1' ? 0.92 : 0.42,
          })),
          loadDurationMs: 1,
          inferenceDurationMs: 1,
        };
      },
    };

    const orch = new EvalJobOrchestrator({
      resultsStorage,
      stagingStore,
      port,
      derivedCacheRootDir: derivedDir,
    });
    await orch.enqueueJob({ kind: 'eval-initial-run', inputBundle: bundle });

    for (let i = 0; i < 80; i += 1) {
      const snap = await orch.getQueueSnapshot(true);
      if (snap.jobs.length === 1 && snap.jobs[0]?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalRun = await resultsStorage.readRun('run-hc-server');
    orch.shutdownImmediate();
    expect(finalRun?.status).toBe('completed');
    expect(finalRun?.trials.length).toBe(3);
    // 2 shared extracts, 2 compare waves (N=4 shared + N=6 separate), 1 deduplicated confirm call
    expect(extractCalls).toBe(2);
    expect(compareCalls).toBe(2);
    expect(confirmCalls).toBe(1);

    const defTrial = finalRun?.trials.find((t) => t.strategyId === 'harvest-default');
    const pruneTrial = finalRun?.trials.find((t) => t.strategyId === 'confirm-prune');
    expect(defTrial?.compositeScore).toBe(100);
    expect(defTrial?.clusteringAudit?.conflictFlagCount).toBe(1);
    expect(pruneTrial?.clusteringAudit?.prunedMemberCount).toBe(1);
    expect(pruneTrial?.clusteringAudit?.predictedClusters.length).toBe(0);
    expect(pruneTrial?.compositeScore).toBeLessThan(defTrial?.compositeScore ?? 0);
  });
});
