import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HarvestJobRecord, HarvestProjectRecord } from '../../src/schema/harvest-types.js';
import { HARVEST_PHASE2_DEFAULTS } from '../../src/schema/harvest-types.js';

const mockState = vi.hoisted(() => ({
  savedJobs: new Map<string, HarvestJobRecord>(),
  deletedJobIds: [] as string[],
  syncListener: null as
    | ((delta: { store: string; changedIds: string[]; rev: number; at: number }) => void)
    | null,
  proxies: new Map<string, { contentHash: string; width: number; height: number; blob: Blob }>(),
}));

vi.mock('../../src/state/harvest-storage.js', () => ({
  HARVEST_STORES: {
    boards: 'boards',
    items: 'items',
    blobs: 'blobs',
    thumbs: 'thumbs',
    proxies: 'proxies',
    observations: 'observations',
    entities: 'entities',
    jobs: 'jobs',
    generationSnapshots: 'generationSnapshots',
  },
  checkStorageQuotaBeforeImport: vi.fn(),
  deleteCardsAndGcBlobs: vi.fn(),
  deleteHarvestJob: vi.fn(async (jobId: string) => {
    mockState.deletedJobIds.push(jobId);
    mockState.savedJobs.delete(jobId);
  }),
  getGenerationSnapshot: vi.fn(async () => null),
  harvestGet: vi.fn(async (store: string, key: string) => {
    if (store === 'proxies') return mockState.proxies.get(key) ?? null;
    return null;
  }),
  harvestIndexGetAll: vi.fn(async (store: string) => {
    if (store === 'jobs') return [...mockState.savedJobs.values()];
    return [];
  }),
  harvestPut: vi.fn(async () => {}),
  listGenerationSnapshots: vi.fn(async () => []),
  listHarvestProjects: vi.fn(async () => []),
  putMediaBlobsWithRef: vi.fn(async () => {}),
  saveHarvestEntity: vi.fn(async () => {}),
  saveHarvestJob: vi.fn(async (job: HarvestJobRecord) => {
    mockState.savedJobs.set(job.jobId, job);
  }),
  saveObservationIfAbsentByJobId: vi.fn(async () => true),
  subscribeHarvestSyncDeltas: vi.fn((listener) => {
    mockState.syncListener = listener;
    return () => {
      mockState.syncListener = null;
    };
  }),
}));

import { IdeogramHarvestStore } from '../../src/state/ideogram-harvest-store.js';

function makeProject(): HarvestProjectRecord {
  const now = new Date().toISOString();
  return {
    projectId: 'proj-1',
    name: 'Test Project',
    collections: [
      {
        collectionId: 'col-1',
        name: 'Collection 1',
        x: 0,
        y: 0,
        width: 600,
        height: 400,
        createdAt: now,
      },
    ],
    comparedPairKeys: [],
    settings: {
      extractModelId: HARVEST_PHASE2_DEFAULTS.extractModelId,
      compareModelId: HARVEST_PHASE2_DEFAULTS.compareModelId,
      confirmModelId: HARVEST_PHASE2_DEFAULTS.confirmModelId,
    },
    createdAt: now,
    updatedAt: now,
  };
}

describe('Harvest pending-* job lifecycle regression', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockState.savedJobs.clear();
    mockState.deletedJobIds.length = 0;
    mockState.proxies.clear();
    mockState.syncListener = null;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('deletes pending-* jobs from storage after server submission, sends harvest-board runId, and does not resubmit', async () => {
    const submittedConfigs: Array<Record<string, unknown>> = [];
    let submitCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vision/jobs' && init?.method === 'POST') {
        submitCount += 1;
        const body = init.body as FormData;
        submittedConfigs.push(JSON.parse(String(body.get('config'))) as Record<string, unknown>);
        return new Response(JSON.stringify({ jobId: `srv-${submitCount}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/vision/queue') {
        return new Response(
          JSON.stringify({
            paused: false,
            running: null,
            pending: [],
            completedBuffer: [],
            queuedBytes: 0,
            totalInFlight: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const store = new IdeogramHarvestStore();
    store.activeProject.set(makeProject());
    const card = {
      itemId: 'item-1',
      projectId: 'proj-1',
      collectionId: 'col-1',
      contentHash: 'hash-1',
      x: 0,
      y: 0,
      width: 240,
      height: 240,
      title: 'img1',
      stage0Report: {
        contentHash: 'hash-1',
        mimeType: 'image/webp' as const,
        normalizedWidth: 1024,
        normalizedHeight: 1024,
        aspectRatioPreset: '1:1' as const,
        globalPalette: ['#112233'],
        temperatureBand: 'cool' as const,
        chromaSpread: 0.1,
        hueHistogram12: new Array(12).fill(0),
        meanLuminance: 100,
        p5: 10,
        p50: 100,
        p95: 200,
        deepShadowLt40Pct: 10,
        highlightGt200Pct: 5,
        dHashHex64: '0000000000000000',
        aHashHex64: '0000000000000000',
        edgeGrid3x3: new Array(9).fill(0.1),
        negativeSpaceRatio: 0.2,
        laplacianSharpness: 20,
        computeDurationMs: 2,
      },
      embeddedMeta: null,
      createdAt: new Date().toISOString(),
    };
    store.cards.set([card]);
    mockState.proxies.set('hash-1', {
      contentHash: 'hash-1',
      width: 1024,
      height: 1024,
      blob: new Blob(['fake'], { type: 'image/webp' }),
    });

    await store.enqueueExtractions([card]);
    expect(submitCount).toBe(1);
    expect(submittedConfigs[0]?.runId).toBe('harvest-board:proj-1');
    expect(mockState.deletedJobIds).toHaveLength(1);
    expect(mockState.deletedJobIds[0]).toMatch(/^pending-/);
    expect([...mockState.savedJobs.keys()]).toEqual(['srv-1']);

    // Reloading from storage and polling must not re-submit the replaced job
    await store.reloadActiveProjectData('proj-1');
    await store.pollQueueAndReplay();
    expect(submitCount).toBe(1);
    store.dispose();
  });

  it('does not retry failed or cancelled pending-* jobs and fails jobs missing proxy blobs', async () => {
    let submitCount = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vision/jobs' && init?.method === 'POST') {
        submitCount += 1;
        return new Response(JSON.stringify({ jobId: `srv-${submitCount}` }), { status: 200 });
      }
      if (url === '/api/vision/queue') {
        return new Response(
          JSON.stringify({
            paused: false,
            running: null,
            pending: [],
            completedBuffer: [],
            queuedBytes: 0,
            totalInFlight: 0,
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const now = new Date().toISOString();
    const failedPending: HarvestJobRecord = {
      jobId: 'pending-failed-1',
      projectId: 'proj-1',
      collectionId: 'col-1',
      operation: 'compare',
      provider: 'ollama-chat',
      modelId: 'qwen4:latest',
      itemIds: ['a', 'b'],
      contentHashes: ['ha', 'hb'],
      batchReason: 'initial',
      phase: 'failed',
      elapsedMs: 0,
      bisectCount: 0,
      acknowledged: false,
      createdAt: now,
    };
    const cancelledPending: HarvestJobRecord = {
      ...failedPending,
      jobId: 'pending-cancelled-1',
      phase: 'cancelled',
    };
    const missingProxyQueued: HarvestJobRecord = {
      ...failedPending,
      jobId: 'pending-missing-proxy',
      operation: 'extract',
      itemIds: ['missing'],
      contentHashes: ['missing-hash'],
      phase: 'queued',
    };

    const store = new IdeogramHarvestStore();
    store.activeProject.set(makeProject());
    store.jobs.set([failedPending, cancelledPending, missingProxyQueued]);
    await store.pollQueueAndReplay();

    expect(submitCount).toBe(0);
    const afterMissing = store.jobs.get().find((j) => j.jobId === 'pending-missing-proxy');
    expect(afterMissing?.phase).toBe('failed');
    expect(afterMissing?.errorMessage).toContain('Missing reference card or proxy image');
    store.dispose();
  });
});
