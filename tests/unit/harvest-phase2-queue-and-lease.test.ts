import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptySidecarMetadata,
  HARVEST_PHASE2_DEFAULTS,
  type HarvestObservation,
  type VisionExtractorAdapter,
  type VisionJobResponseEnvelope,
} from '../../src/schema/harvest-types.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import {
  acquireInteractiveLease,
  extendInteractiveGraceWindow,
  getActiveInteractiveRoutes,
  isInteractiveLeaseActive,
  resetGpuLeaseForTests,
} from '../../src/server/gpu-lease.js';
import {
  resetProcessVisionQueueForTests,
  VisionQueueManager,
} from '../../src/server/vision-queue.js';
import {
  isSafeVisionJobId,
  VisionQueueOutputJournal,
} from '../../src/server/vision-queue-journal.js';

const tempDirs: string[] = [];

function createTempStagingDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ideogram-hv2-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeFakeObservation(contentHash: string, modelId = 'qwen4:latest'): HarvestObservation {
  return {
    observationId: `obs-${contentHash}`,
    contentHash,
    extractorId: 'local-ollama',
    provider: 'ollama-chat',
    modelId,
    promptVersion: 'p2-v2',
    createdAt: new Date().toISOString(),
    inputMeta: { mimeType: 'image/png', sentWidth: 512, sentHeight: 512, byteLength: 16 },
    inferenceParams: {
      promptHash: 'abc123',
      temperature: 0,
      think: false,
      numPredict: 512,
    },
    tokenUsage: { promptTokens: 100, evalTokens: 80 },
    loadDurationMs: 10,
    inferenceDurationMs: 25,
    captionPayload: {
      high_level_description: 'A ceramic mug sits on a wooden desk.',
      style_description: { photo: 'natural window light' },
      compositional_deconstruction: {
        background: 'Warm wooden desk near a sunlit window.',
        elements: [],
      },
    },
    outputKind: 't2i-caption',
    sidecar: emptySidecarMetadata(),
    rawText: '{}',
    validationErrors: [],
  };
}

function makeMockExtractor(options?: {
  readonly onCall?: (op: string, modelId: string) => void;
  readonly delayMs?: number;
}): VisionExtractorAdapter {
  const delay = async () => {
    if (options?.delayMs) {
      await new Promise((r) => setTimeout(r, options.delayMs));
    }
  };
  return {
    probeCapabilities: async () => [
      {
        provider: 'ollama-chat',
        modelId: 'qwen4:latest',
        installed: true,
        supportsVision: true,
        supportsStructuredJson: true,
      },
      {
        provider: 'ollama-systemone',
        modelId: 'd1-omni:2b',
        installed: true,
        supportsVision: true,
        supportsStructuredJson: true,
      },
    ],
    extractSingle: async (req) => {
      options?.onCall?.('extract', req.modelId);
      await delay();
      return makeFakeObservation(req.contentHash, req.modelId);
    },
    compareBatch: async (req) => {
      options?.onCall?.('compare', req.modelId);
      await delay();
      return {
        modelId: req.modelId,
        bisectCount: 0,
        loadDurationMs: 5,
        inferenceDurationMs: 15,
        entityLinks: [],
        uncomparedPairs: [],
        rawText: '{"entityLinks":[]}',
      };
    },
    confirmCandidates: async (req) => {
      options?.onCall?.('confirm', req.modelId);
      await delay();
      return {
        modelId: req.modelId,
        loadDurationMs: 2,
        inferenceDurationMs: 10,
        outcomes: req.items.map((item) => ({
          pairId: item.pairId,
          imageId: item.imageId,
          queryLabel: item.queryLabel,
          kind: item.kind,
          confirmed: true,
          confidence: 0.91,
        })),
      };
    },
  };
}

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

afterEach(() => {
  resetGpuLeaseForTests();
  resetProcessVisionQueueForTests();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('gpu-lease passive arbiter', () => {
  it('ref-counts active leases and is idempotent on release', () => {
    expect(isInteractiveLeaseActive()).toBe(false);
    const relA = acquireInteractiveLease('/api/generate');
    const relB = acquireInteractiveLease('/api/ollama/normalize');
    expect(isInteractiveLeaseActive()).toBe(true);
    expect(getActiveInteractiveRoutes()).toEqual(['/api/generate', '/api/ollama/normalize']);

    relA();
    relA(); // idempotent
    expect(isInteractiveLeaseActive()).toBe(true);
    expect(getActiveInteractiveRoutes()).toEqual(['/api/ollama/normalize']);

    relB();
    expect(isInteractiveLeaseActive()).toBe(false);
  });

  it('tracks async HTTP 202 grace windows', async () => {
    extendInteractiveGraceWindow('/api/generate', 60);
    expect(isInteractiveLeaseActive()).toBe(true);
    expect(getActiveInteractiveRoutes()).toEqual(['/api/generate']);
    await new Promise((r) => setTimeout(r, 80));
    expect(isInteractiveLeaseActive()).toBe(false);
  });
});

describe('VisionQueueOutputJournal', () => {
  it('rejects unsafe jobIds and persists JSON outputs atomically with 0o700 dirs', () => {
    const stagingDir = createTempStagingDir();
    const journal = new VisionQueueOutputJournal({ stagingDir });

    expect(isSafeVisionJobId('../escape')).toBe(false);
    expect(isSafeVisionJobId('job_12345678')).toBe(true);

    const envelope: VisionJobResponseEnvelope = {
      summary: {
        jobId: 'job_12345678',
        operation: 'extract',
        provider: 'ollama-chat',
        modelId: 'qwen4:latest',
        imageCount: 1,
        phase: 'completed',
        tokensGenerated: 100,
        bisectCount: 0,
        elapsedMs: 50,
        position: null,
        enqueuedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      },
      result: makeFakeObservation('hash1'),
    };

    expect(journal.writeJobOutputAtomic('../bad', envelope)).toBe(false);
    expect(journal.writeJobOutputAtomic('job_12345678', envelope)).toBe(true);

    const mode = statSync(journal.outputsDir).mode & 0o777;
    expect(mode).toBe(0o700);

    const loaded = journal.readJobOutput('job_12345678');
    expect(loaded?.summary.jobId).toBe('job_12345678');
    expect(journal.removeJobOutput('job_12345678')).toBe(true);
    expect(journal.readJobOutput('job_12345678')).toBeNull();
  });

  it('sweeps corrupt JSON, abandoned temp files, and expired outputs', () => {
    const stagingDir = createTempStagingDir();
    const journal = new VisionQueueOutputJournal({ stagingDir });

    writeFileSync(join(journal.outputsDir, 'bad_json1.json'), '{not-json', 'utf8');
    writeFileSync(join(journal.outputsDir, 'stale123.tmp'), '{}', 'utf8');

    const oldIso = new Date(
      Date.now() - HARVEST_PHASE2_DEFAULTS.completedOutputTtlMs - 5000,
    ).toISOString();
    journal.writeJobOutputAtomic('expired_job1', {
      summary: {
        jobId: 'expired_job1',
        operation: 'extract',
        provider: 'ollama-chat',
        modelId: 'qwen4:latest',
        imageCount: 1,
        phase: 'completed',
        tokensGenerated: 0,
        bisectCount: 0,
        elapsedMs: 10,
        position: null,
        enqueuedAt: oldIso,
        completedAt: oldIso,
      },
    });

    const freshIso = new Date().toISOString();
    journal.writeJobOutputAtomic('fresh_job_01', {
      summary: {
        jobId: 'fresh_job_01',
        operation: 'extract',
        provider: 'ollama-chat',
        modelId: 'qwen4:latest',
        imageCount: 1,
        phase: 'completed',
        tokensGenerated: 0,
        bisectCount: 0,
        elapsedMs: 10,
        position: null,
        enqueuedAt: freshIso,
        completedAt: freshIso,
      },
    });

    const recovered = journal.loadAndSweepOutputs(HARVEST_PHASE2_DEFAULTS.completedOutputTtlMs);
    expect(recovered.map((j) => j.jobId)).toEqual(['fresh_job_01']);
    expect(() => readFileSync(join(journal.outputsDir, 'bad_json1.json'))).toThrow();
    expect(() => readFileSync(join(journal.outputsDir, 'expired_job1.json'))).toThrow();
  });
});

describe('VisionQueueManager v2', () => {
  it('replays unacknowledged JSON outputs across queue restarts and unlinks on ACK', async () => {
    const stagingDir = createTempStagingDir();
    const q1 = new VisionQueueManager({ extractor: makeMockExtractor(), stagingDir });
    const summary = q1.enqueue({
      operation: 'extract',
      request: {
        provider: 'ollama-chat',
        modelId: 'qwen4:latest',
        contentHash: 'hash-a',
        imageBytes: PNG_BYTES,
        mimeType: 'image/png',
        width: 512,
        height: 512,
        promptVersion: 'p2-v2',
      },
    });
    const completed = await q1.waitForJob(summary.jobId);
    expect(completed?.summary.phase).toBe('completed');

    // Simulate server restart pointing at the same staging dir
    const q2 = new VisionQueueManager({ extractor: makeMockExtractor(), stagingDir });
    const snapshot = await q2.getSnapshot();
    expect(snapshot.completedBuffer.map((j) => j.jobId)).toEqual([summary.jobId]);

    const replayed = q2.getJob(summary.jobId);
    expect(replayed?.summary.phase).toBe('completed');
    expect(replayed?.result).toBeDefined();

    expect(q2.acknowledgeJobs([summary.jobId])).toBe(1);
    const afterAck = await q2.getSnapshot();
    expect(afterAck.completedBuffer).toEqual([]);
  });

  it('prioritizes interactive confirm probes ahead of queued extract waves', async () => {
    const order: string[] = [];
    const queue = new VisionQueueManager({
      extractor: makeMockExtractor({
        onCall: (op) => order.push(op),
        delayMs: 10,
      }),
    });
    await queue.setPaused(true);

    const j1 = queue.enqueue({
      operation: 'extract',
      request: {
        provider: 'ollama-chat',
        modelId: 'qwen4:latest',
        contentHash: 'h1',
        imageBytes: PNG_BYTES,
        mimeType: 'image/png',
        width: 512,
        height: 512,
        promptVersion: 'p2-v2',
      },
    });
    const j2 = queue.enqueue({
      operation: 'confirm',
      request: {
        provider: 'ollama-systemone',
        modelId: 'd1-omni:2b',
        items: [
          {
            pairId: 'p1',
            imageId: 'i1',
            queryLabel: 'woman in coat',
            kind: 'character',
            imageBytes: PNG_BYTES,
            mimeType: 'image/png',
          },
        ],
      },
    });

    const pausedSnap = await queue.getSnapshot();
    expect(pausedSnap.paused).toBe(true);
    expect(pausedSnap.pausedReason).toBe('user');
    expect(order).toEqual([]);

    await queue.setPaused(false);
    await Promise.all([queue.waitForJob(j1.jobId), queue.waitForJob(j2.jobId)]);
    expect(order).toEqual(['confirm', 'extract']);
  });

  it('yields passively while interactive lease or external ComfyUI pending queue is active', async () => {
    let comfyPending = 1;
    let extractStarted = false;
    const queue = new VisionQueueManager({
      extractor: makeMockExtractor({
        onCall: () => {
          extractStarted = true;
        },
      }),
      comfyClient: {
        getQueueStatus: async () => ({
          runningCount: 0,
          pendingCount: comfyPending,
          runningPromptIds: [],
          pendingPromptIds: [],
        }),
      },
      yieldPollIntervalMs: 25,
    });

    const release = acquireInteractiveLease('/api/generate');
    const summary = queue.enqueue({
      operation: 'extract',
      request: {
        provider: 'ollama-chat',
        modelId: 'qwen4:latest',
        contentHash: 'h-yield',
        imageBytes: PNG_BYTES,
        mimeType: 'image/png',
        width: 512,
        height: 512,
        promptVersion: 'p2-v2',
      },
    });

    await new Promise((r) => setTimeout(r, 40));
    let snap = await queue.getSnapshot();
    expect(snap.pausedReason).toBe('yielding_to_generation');
    expect(extractStarted).toBe(false);

    release();
    await new Promise((r) => setTimeout(r, 40));
    snap = await queue.getSnapshot();
    expect(snap.pausedReason).toBe('comfy_busy');
    expect(extractStarted).toBe(false);

    comfyPending = 0;
    const done = await queue.waitForJob(summary.jobId);
    expect(done?.summary.phase).toBe('completed');
    expect(extractStarted).toBe(true);
  });

  it('serves POST /api/vision/queue/control with CSRF checks and serverless 501', async () => {
    const localHandler = createIdeogramRequestHandler({
      enableAsyncVisionQueue: true,
      visionQueue: new VisionQueueManager({ extractor: makeMockExtractor() }),
    });

    const crossSiteRes = await localHandler(
      new Request('http://127.0.0.1:4321/api/vision/queue/control', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ action: 'pause' }),
      }),
    );
    expect(crossSiteRes.status).toBe(403);

    const badActionRes = await localHandler(
      new Request('http://127.0.0.1:4321/api/vision/queue/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'explode' }),
      }),
    );
    expect(badActionRes.status).toBe(400);

    const pauseRes = await localHandler(
      new Request('http://127.0.0.1:4321/api/vision/queue/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause' }),
      }),
    );
    expect(pauseRes.status).toBe(200);
    const pauseBody = (await pauseRes.json()) as { paused: boolean; pausedReason: string | null };
    expect(pauseBody.paused).toBe(true);
    expect(pauseBody.pausedReason).toBe('user');

    const serverlessHandler = createIdeogramRequestHandler({
      enableAsyncVisionQueue: false,
      visionQueue: new VisionQueueManager({
        enableAsyncVisionQueue: false,
        extractor: makeMockExtractor(),
      }),
    });
    const serverlessRes = await serverlessHandler(
      new Request('http://127.0.0.1:4321/api/vision/queue/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause' }),
      }),
    );
    expect(serverlessRes.status).toBe(501);
  });
});
