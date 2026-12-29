import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDerivationCropRecipe,
  buildRawBBoxCropRecipe,
  computeCropKey,
} from '../../src/harvest/crop-quality.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { ComfyUiClient } from '../../src/server/comfyui-client.js';
import {
  buildBiRefNetCutoutWorkflow,
  probeBiRefNetCapability,
} from '../../src/server/comfyui-cutout-workflows.js';
import { computeMaskedOkLabDrift } from '../../src/server/eval-image-auditor.js';
import { EvalResultsStorage } from '../../src/server/eval-results-storage.js';
import {
  acquireEvalLease,
  acquireInteractiveLease,
  extendInteractiveGraceWindow,
  isAnyGpuLeaseActive,
  isExternalInteractiveLeaseActive,
  resetGpuLeaseForTests,
} from '../../src/server/gpu-lease.js';
import { resolveMaxBodyBytes } from '../../src/server/node-bridge.js';
import { OllamaClient } from '../../src/server/ollama-client.js';
import {
  compositeRgbaOnMatte,
  cropRgbaBBox,
  decodePngToRgba,
  encodePng,
  encodeRgbaPng,
  encodeRgbPng,
} from '../../src/server/png-codec.js';
import { EvalDerivedCacheStore, ReferenceDeriver } from '../../src/server/reference-deriver.js';
import { runReferenceFidelityProbe } from '../../src/server/reference-fidelity-probe.js';

function makeSolidRgbaPng(
  width: number,
  height: number,
  rgbaTuple: readonly [number, number, number, number],
): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgbaTuple[0];
    data[i + 1] = rgbaTuple[1];
    data[i + 2] = rgbaTuple[2];
    data[i + 3] = rgbaTuple[3];
  }
  return encodeRgbaPng(width, height, data);
}

function makeSplitAlphaPng(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (x < width / 2) {
        // Left half: opaque red
        data[idx] = 220;
        data[idx + 1] = 40;
        data[idx + 2] = 40;
        data[idx + 3] = 255;
      } else {
        // Right half: semi-transparent green (alpha 100 < 128 should be excluded from OKLab mask)
        data[idx] = 20;
        data[idx + 1] = 240;
        data[idx + 2] = 20;
        data[idx + 3] = 100;
      }
    }
  }
  return encodeRgbaPng(width, height, data);
}

describe('Harvest Phase 4A — Shared contracts, PNG codec & OKLab diagnostics', () => {
  it('preserves v1 legacy raw-bbox crop keys and differentiates v2 derivation modes', () => {
    const v1 = buildRawBBoxCropRecipe('abc123def456', [100, 200, 700, 600], 0.04);
    expect(computeCropKey(v1)).toBe('abc123def456:100_200_700_600:p4:v1');

    const v2Cutout = buildDerivationCropRecipe(
      'abc123def456',
      [100, 200, 700, 600],
      'cutout',
      0.04,
      'deadbeef0123',
    );
    const v2Edit = buildDerivationCropRecipe(
      'abc123def456',
      [100, 200, 700, 600],
      'rerender-edit',
      0.04,
      'deadbeef0123',
    );

    expect(computeCropKey(v2Cutout)).toBe(
      'abc123def456:100_200_700_600:p4:m_cutout_deadbeef0123:v2',
    );
    expect(computeCropKey(v2Edit)).not.toBe(computeCropKey(v2Cutout));
  });

  it('enforces shared resolveMaxBodyBytes limits across routes', () => {
    const mib16 = 16 * 1024 * 1024;
    const kib128 = 128 * 1024;
    expect(resolveMaxBodyBytes('/api/vision/extract')).toBe(mib16);
    expect(resolveMaxBodyBytes('/api/harvest/derive-reference')).toBe(mib16);
    expect(resolveMaxBodyBytes('/api/evals/runs/run_1/artifacts')).toBe(mib16);
    expect(resolveMaxBodyBytes('/api/ollama/merge-seed')).toBe(kib128);
    expect(resolveMaxBodyBytes('/api/evals/reference-probe')).toBe(kib128);
    expect(resolveMaxBodyBytes('/api/evals/vram-handoff')).toBe(kib128);
    expect(resolveMaxBodyBytes('/api/evals/runs')).toBe(16 * 1024 * 1024);
  });

  it('crops RGBA bboxes, composites alpha onto #808080 matte, and computes alpha-masked OKLab drift', () => {
    const png = makeSolidRgbaPng(100, 100, [255, 0, 0, 128]);
    const decoded = decodePngToRgba(png);
    expect(decoded.width).toBe(100);
    expect(decoded.height).toBe(100);

    const cropped = cropRgbaBBox(decoded, [200, 200, 800, 800], 0.04);
    expect(cropped.width).toBeGreaterThan(60);
    expect(cropped.height).toBeGreaterThan(60);

    const matted = compositeRgbaOnMatte(decoded, '#808080').rgb;
    // ~50% red (255,0,0) over #808080 (128,128,128)
    expect(matted[0]).toBeGreaterThan(188);
    expect(matted[0]).toBeLessThan(196);
    expect(matted[1]).toBeGreaterThan(60);
    expect(matted[1]).toBeLessThan(68);

    // Source has opaque red on left, alpha=100 green on right (should be masked out at alpha < 128)
    const srcSplit = decodePngToRgba(makeSplitAlphaPng(64, 64));
    const targetRed = decodePngToRgba(makeSolidRgbaPng(64, 64, [220, 40, 40, 255]));
    const drift = computeMaskedOkLabDrift(srcSplit, targetRed, [0, 0, 1000, 1000]);
    expect(drift.chromaDrift).toBe(0);
    expect(drift.fullDeltaE).toBe(0);

    // Empty mask returns null instead of NaN
    const transparent = decodePngToRgba(makeSolidRgbaPng(16, 16, [0, 0, 0, 0]));
    const emptyDrift = computeMaskedOkLabDrift(transparent, targetRed, [0, 0, 1000, 1000]);
    expect(emptyDrift.chromaDrift).toBeNull();
    expect(emptyDrift.fullDeltaE).toBeNull();
  });
});

describe('Harvest Phase 4A — BiRefNet discovery & GPU lease partitioning', () => {
  beforeEach(() => {
    resetGpuLeaseForTests();
  });

  afterEach(() => {
    resetGpuLeaseForTests();
  });

  it('probes ComfyUI core BiRefNet, RMBG, BiRefNetUltraV2, env overrides, and missing-node fail-closed diagnostics', async () => {
    const coreProbe = await probeBiRefNetCapability(async (cls) => {
      if (cls === 'RemoveBackground') {
        return {
          input: {
            required: {
              bg_removal_model: ['BACKGROUND_REMOVAL'],
              image: ['IMAGE'],
            },
            optional: { resolution: ['INT'] },
          },
          output: ['MASK'],
        };
      }
      if (cls === 'LoadBackgroundRemovalModel') {
        return {
          input: {
            required: {
              bg_removal_name: [['birefnet.safetensors', 'other_model.safetensors']],
            },
          },
          output: ['BACKGROUND_REMOVAL'],
        };
      }
      if (cls === 'RMBG') {
        return {
          input: { required: { image: ['IMAGE'], model: [['birefnet.safetensors']] } },
          output: ['IMAGE'],
        };
      }
      return null;
    });
    expect(coreProbe.hasBiRefNetNode).toBe(true);
    expect(coreProbe.adapterId).toBe('comfy-core');
    expect(coreProbe.nodeClass).toBe('RemoveBackground');
    expect(coreProbe.modelName).toBe('birefnet.safetensors');

    const coreWf = buildBiRefNetCutoutWorkflow({
      imageName: 'crop.png',
      adapterId: 'comfy-core',
      nodeClass: 'RemoveBackground',
      modelName: 'birefnet.safetensors',
      nodeInfo: { input: { optional: { resolution: ['INT'] } } },
    });
    expect(coreWf.outputNodeId).toBe('6');
    expect(coreWf.graph['2']?.class_type).toBe('LoadBackgroundRemovalModel');
    expect(coreWf.graph['3']?.class_type).toBe('RemoveBackground');
    expect(coreWf.graph['3']?.inputs.resolution).toBe(1024);
    expect(coreWf.graph['4']?.class_type).toBe('InvertMask');
    expect(coreWf.graph['5']?.class_type).toBe('JoinImageWithAlpha');
    expect(coreWf.graph['6']?.class_type).toBe('SaveImage');

    const coreOverrideProbe = await probeBiRefNetCapability(
      async (cls) => {
        if (cls === 'RemoveBackground') {
          return {
            input: {
              required: {
                bg_removal_model: ['BACKGROUND_REMOVAL'],
                image: ['IMAGE'],
              },
            },
            output: ['MASK'],
          };
        }
        if (cls === 'LoadBackgroundRemovalModel') {
          return {
            input: {
              required: {
                bg_removal_name: [['birefnet_v2_dis5k_bf16.safetensors']],
              },
            },
            output: ['BACKGROUND_REMOVAL'],
          };
        }
        return null;
      },
      { nodeOverride: 'LoadBackgroundRemovalModel' },
    );
    expect(coreOverrideProbe.hasBiRefNetNode).toBe(true);
    expect(coreOverrideProbe.adapterId).toBe('comfy-core');
    expect(coreOverrideProbe.nodeClass).toBe('RemoveBackground');
    expect(coreOverrideProbe.modelName).toBe('birefnet_v2_dis5k_bf16.safetensors');

    // ComfyUI V3 IO.Combo schema: ["COMBO", { options: [...] }]
    const coreV3Probe = await probeBiRefNetCapability(async (cls) => {
      if (cls === 'RemoveBackground') {
        return {
          input: {
            required: {
              bg_removal_model: ['BACKGROUND_REMOVAL'],
              image: ['IMAGE'],
            },
          },
          output: ['MASK'],
        };
      }
      if (cls === 'LoadBackgroundRemovalModel') {
        return {
          input: {
            required: {
              bg_removal_name: [
                'COMBO',
                {
                  options: ['birefnet.safetensors', 'other_model.safetensors'],
                  tooltip: 'The model used to remove backgrounds from images',
                },
              ],
            },
          },
          output: ['BACKGROUND_REMOVAL'],
        };
      }
      return null;
    });
    expect(coreV3Probe.hasBiRefNetNode).toBe(true);
    expect(coreV3Probe.adapterId).toBe('comfy-core');
    expect(coreV3Probe.nodeClass).toBe('RemoveBackground');
    expect(coreV3Probe.modelName).toBe('birefnet.safetensors');

    const rmbgProbe = await probeBiRefNetCapability(
      async (cls) =>
        cls === 'RMBG'
          ? {
              input: {
                required: {
                  image: ['IMAGE'],
                  model: [['RMBG-2.0', 'birefnet.safetensor']],
                },
              },
              output: ['IMAGE', 'MASK'],
            }
          : null,
      { modelOverride: 'birefnet.safetensor' },
    );
    expect(rmbgProbe.hasBiRefNetNode).toBe(true);
    expect(rmbgProbe.adapterId).toBe('rmbg');
    expect(rmbgProbe.nodeClass).toBe('RMBG');
    expect(rmbgProbe.modelName).toBe('birefnet.safetensor');

    const wf = buildBiRefNetCutoutWorkflow({
      imageName: 'crop.png',
      adapterId: 'rmbg',
      nodeClass: 'RMBG',
      modelName: 'birefnet.safetensor',
      nodeInfo: { output: ['IMAGE', 'MASK'] },
    });
    expect(wf.outputNodeId).toBe('4');
    expect(wf.graph['3']?.class_type).toBe('JoinImageWithAlpha');
    expect(wf.graph['4']?.class_type).toBe('SaveImage');

    const ultraProbe = await probeBiRefNetCapability(async (cls) =>
      cls === 'LayerMask: BiRefNetUltraV2'
        ? { input: { required: { image: ['IMAGE'] } }, output: ['IMAGE'] }
        : null,
    );
    expect(ultraProbe.hasBiRefNetNode).toBe(true);
    expect(ultraProbe.adapterId).toBe('birefnet-ultra-v2');

    const missingProbe = await probeBiRefNetCapability(async () => null);
    expect(missingProbe.hasBiRefNetNode).toBe(false);
    expect(missingProbe.diagnostic).toContain('COMFYUI_BIREFNET_NODE');
    expect(missingProbe.diagnostic).toContain('models/background_removal');
  });

  it('partitions interactive and eval GPU leases so eval handoffs do not self-block', () => {
    const releaseEval = acquireEvalLease('/api/harvest/derive-reference', 'run_1');
    expect(isAnyGpuLeaseActive()).toBe(true);
    expect(isExternalInteractiveLeaseActive()).toBe(false);
    releaseEval();
    extendInteractiveGraceWindow('/api/generate', 5_000, { kind: 'eval', runId: 'run_1' });
    expect(isAnyGpuLeaseActive()).toBe(true);
    expect(isExternalInteractiveLeaseActive()).toBe(false);

    const releaseInteractive = acquireInteractiveLease('/api/generate');
    expect(isExternalInteractiveLeaseActive()).toBe(true);
    releaseInteractive();
    expect(isExternalInteractiveLeaseActive()).toBe(false);
  });
});

describe('Harvest Phase 4A — ReferenceDeriver, EvalDerivedCacheStore, probes & HTTP routes', () => {
  let tempRoot: string;
  let derivedDir: string;
  let resultsDir: string;

  beforeEach(async () => {
    resetGpuLeaseForTests();
    tempRoot = await mkdtemp(join(tmpdir(), 'ideogram-p4a-'));
    derivedDir = join(tempRoot, 'derived-cache');
    resultsDir = join(tempRoot, 'evals-results');
  });

  afterEach(async () => {
    resetGpuLeaseForTests();
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('derives raw-bbox, cutout, rerender-edit, rerender-qwen4-ref, rejects non-PNG (415) and missing extractedPrompt (400)', async () => {
    const samplePng = makeSolidRgbaPng(64, 64, [40, 120, 200, 255]);
    const cutoutPng = makeSplitAlphaPng(64, 64);
    const fakeRenderPng = encodeRgbPng(64, 64, new Uint8Array(64 * 64 * 3).fill(180));

    let biRefNetInstalled = true;
    const comfyFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/object_info/RMBG')) {
        return new Response(
          biRefNetInstalled
            ? JSON.stringify({
                RMBG: {
                  input: { required: { image: ['IMAGE'], model: [['birefnet.safetensor']] } },
                  output: ['IMAGE'],
                },
              })
            : '{}',
          { status: biRefNetInstalled ? 200 : 404 },
        );
      }
      if (url.includes('/object_info/UNETLoader')) {
        return new Response(
          JSON.stringify({
            UNETLoader: {
              input: { required: { unet_name: [['ideogram_4.6_int8_convrot.safetensors']] } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/CLIPLoader')) {
        return new Response(
          JSON.stringify({
            CLIPLoader: {
              input: { required: { clip_name: [['qwen3vl_8b_int8_convrot.safetensors']] } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/VAELoader')) {
        return new Response(
          JSON.stringify({
            VAELoader: {
              input: { required: { vae_name: [['flux2-vae.safetensors']] } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/')) {
        return new Response('{}', { status: 404 });
      }
      if (url.endsWith('/upload/image')) {
        return new Response(
          JSON.stringify({ name: 'uploaded.png', subfolder: '', type: 'input' }),
          {
            status: 200,
          },
        );
      }
      if (url.endsWith('/prompt')) {
        const body = init?.body ? String(init.body) : '';
        const isCutout = body.includes('RMBG');
        return new Response(JSON.stringify({ prompt_id: isCutout ? 'cut_1' : 'gen_1' }), {
          status: 200,
        });
      }
      if (url.includes('/history/cut_1')) {
        return new Response(
          JSON.stringify({
            cut_1: {
              status: { status_str: 'success' },
              outputs: {
                '3': { images: [{ filename: 'cut.png', subfolder: '', type: 'output' }] },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/history/gen_1')) {
        return new Response(
          JSON.stringify({
            gen_1: {
              status: { status_str: 'success' },
              outputs: {
                '9': { images: [{ filename: 'gen.png', subfolder: '', type: 'output' }] },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/view?')) {
        const isCut = url.includes('cut.png');
        const bytes = isCut ? cutoutPng : fakeRenderPng;
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.endsWith('/free')) {
        return new Response('{}', { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const ollamaFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/chat')) {
        const standalone = JSON.stringify({
          high_level_description: 'Isolated studio portrait of test hero on neutral gray backdrop.',
          style_description: {
            aesthetics: 'Clean studio plate',
            lighting: 'Soft diffused studio key light',
            photo: '85mm lens',
            color_palette: ['#808080', '#2878C8'],
          },
          compositional_deconstruction: {
            background: 'Flat seamless #808080 studio background.',
            elements: [
              { type: 'obj', bbox: [100, 200, 900, 800], desc: 'Test hero wearing blue coat.' },
            ],
          },
        });
        return new Response(`${JSON.stringify({ message: { content: standalone } })}\n`, {
          status: 200,
        });
      }
      return new Response('{}', { status: 200 });
    });

    const cacheStore = new EvalDerivedCacheStore({ rootDir: derivedDir });
    const comfyClient = new ComfyUiClient({
      baseUrl: 'http://127.0.0.1:8188',
      fetchImpl: comfyFetch as unknown as typeof fetch,
      pollIntervalMs: 5,
    });
    const deriver = new ReferenceDeriver({
      sourceResolver: {
        async resolve(req) {
          if (req.fixtureId === 'bad-jpeg') {
            return {
              bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
              sourceHash: 'jpeg',
            };
          }
          return { bytes: samplePng, sourceHash: 'hash_sample' };
        },
      },
      artifactStore: cacheStore,
      comfyClient,
      ollama: {
        baseUrl: 'http://127.0.0.1:11434',
        normalizeModel: 'qwen4:latest',
        fetchImpl: ollamaFetch as unknown as typeof fetch,
      },
    });

    // Rejects non-PNG with 415
    await expect(
      deriver.derive({
        fixtureId: 'bad-jpeg',
        bbox: [0, 0, 1000, 1000],
        entityKind: 'character',
        entityLabel: 'hero',
        mode: 'raw-bbox',
      }),
    ).rejects.toMatchObject({ statusCode: 415 });

    // raw-bbox miss -> hit
    const raw1 = await deriver.derive({
      fixtureId: 'fx-1',
      bbox: [100, 100, 900, 900],
      entityKind: 'character',
      entityLabel: 'hero',
      mode: 'raw-bbox',
    });
    expect(raw1.cacheHit).toBe(false);
    const raw2 = await deriver.derive({
      fixtureId: 'fx-1',
      bbox: [100, 100, 900, 900],
      entityKind: 'character',
      entityLabel: 'hero',
      mode: 'raw-bbox',
    });
    expect(raw2.cacheHit).toBe(true);
    expect(raw2.cacheKey).toBe(raw1.cacheKey);

    // cutout success
    const cut = await deriver.derive({
      fixtureId: 'fx-1',
      bbox: [100, 100, 900, 900],
      entityKind: 'character',
      entityLabel: 'hero',
      mode: 'cutout',
    });
    expect(cut.resolvedBiRefNetNode).toBe('RMBG');
    expect(cut.rgbaArtifactUrl).toContain('/rgba.png');

    // cutout fail-closed 501 when BiRefNet absent
    biRefNetInstalled = false;
    await expect(
      deriver.derive({
        fixtureId: 'fx-1',
        bbox: [50, 50, 950, 950],
        entityKind: 'character',
        entityLabel: 'hero',
        mode: 'cutout',
      }),
    ).rejects.toMatchObject({ statusCode: 501, code: 'birefnet_unavailable' });

    // rerender-edit (Isolate Pass)
    const editRes = await deriver.derive({
      fixtureId: 'fx-1',
      bbox: [100, 100, 900, 900],
      entityKind: 'costume',
      entityLabel: 'red cloak',
      mode: 'rerender-edit',
    });
    expect(editRes.mode).toBe('rerender-edit');
    expect(editRes.artifactUrl).toContain('/rgb.png');
  });

  it('sends native 2-image d1-omni:2b payloads and handles unified runDir + realpath + CORP headers', async () => {
    const samplePng = makeSolidRgbaPng(64, 64, [200, 80, 60, 255]);
    const evalStorage = new EvalResultsStorage(resultsDir);
    const cacheStore = new EvalDerivedCacheStore({ rootDir: derivedDir });
    const capturedBodies: Array<Record<string, unknown>> = [];

    const ollamaFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({ models: [{ name: 'd1-omni:2b' }, { name: 'qwen4:latest' }] }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/systemone')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedBodies.push(parsed);
        const q = parsed.questions as Record<string, unknown>;
        const answers: Record<string, { noul: number }> = {};
        for (const key of Object.keys(q)) {
          answers[key] = key.includes('bleed') ? { noul: 0.1 } : { noul: 0.86 };
        }
        return new Response(JSON.stringify({ model: 'd1-omni:2b', answers }), { status: 200 });
      }
      if (url.endsWith('/api/generate')) {
        return new Response(JSON.stringify({ done: true }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    const ollamaClient = new OllamaClient({
      baseUrl: 'http://127.0.0.1:11434',
      fetchImpl: ollamaFetch as unknown as typeof fetch,
    });
    const comfyClient = new ComfyUiClient({
      baseUrl: 'http://127.0.0.1:8188',
      fetchImpl: (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch,
    });
    const deriver = new ReferenceDeriver({
      sourceResolver: {
        async resolve() {
          return { bytes: samplePng, sourceHash: 'hash_probe' };
        },
      },
      artifactStore: cacheStore,
      comfyClient,
      ollama: {
        baseUrl: 'http://127.0.0.1:11434',
        normalizeModel: 'qwen4:latest',
        fetchImpl: ollamaFetch as unknown as typeof fetch,
      },
    });

    const srcCrop = await deriver.derive({
      fixtureId: 'fx-c',
      bbox: [100, 100, 800, 800],
      entityKind: 'costume',
      entityLabel: 'leather coat',
      mode: 'raw-bbox',
    });
    const wearerCrop = await deriver.derive({
      fixtureId: 'fx-c',
      bbox: [50, 50, 950, 950],
      entityKind: 'character',
      entityLabel: 'wearer',
      mode: 'raw-bbox',
    });

    const savedArt = await evalStorage.saveTrialArtifact(
      'run_test_p4a',
      'trial_01.png',
      samplePng,
      '2026-12-25T10:00:00.000Z',
    );
    expect(savedArt.persistedToDisk).toBe(true);

    const probe = await runReferenceFidelityProbe(
      {
        sourceCacheKey: srcCrop.cacheKey,
        wearerCacheKey: wearerCrop.cacheKey,
        runId: 'run_test_p4a',
        renderFileName: 'trial_01.png',
        targetBBox: [100, 100, 850, 850],
        entityKind: 'costume',
        entityLabel: 'leather coat',
        sourceSettingSummary: 'harbor pier',
        targetSettingSummary: 'neon alleyway',
      },
      { deriver, evalStorage, ollamaClient },
    );

    expect(probe.available).toBe(true);
    expect(probe.garmentFidelityNoul).toBe(0.86);
    expect(probe.wearerFaceBleedNoul).toBe(0.1);
    expect(probe.imagesSentToJudge).toEqual({ identity: 2, wearerFaceBleed: 2, bleed: 1 });
    expect(Array.isArray(capturedBodies[0]?.images) ? capturedBodies[0].images.length : 0).toBe(2);
    expect(Array.isArray(capturedBodies[1]?.images) ? capturedBodies[1].images.length : 0).toBe(2);
    expect(Array.isArray(capturedBodies[2]?.images) ? capturedBodies[2].images.length : 0).toBe(1);

    // HTTP route check for CORP header + realpath symlink containment + vram-handoff
    const handler = createIdeogramRequestHandler({
      evalsResultsDir: resultsDir,
      derivedCacheDir: derivedDir,
      ollama: {
        baseUrl: 'http://127.0.0.1:11434',
        fetchImpl: ollamaFetch as unknown as typeof fetch,
      },
      comfyUi: {
        baseUrl: 'http://127.0.0.1:8188',
        fetchImpl: (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch,
      },
      enableAsyncVisionQueue: false,
    });

    const fileRes = await handler(
      new Request('http://127.0.0.1:4321/api/evals/runs/run_test_p4a/files/trial_01.png'),
    );
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');

    const cacheRes = await handler(
      new Request(`http://127.0.0.1:4321/api/evals/derived-cache/${srcCrop.cacheKey}/rgb.png`),
    );
    expect(cacheRes.status).toBe(200);
    expect(cacheRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');

    // Escape attempt via symlink inside derived cache
    const outsideFile = join(tempRoot, 'secret.png');
    await writeFile(outsideFile, encodePng(1, 1, new Uint8Array([0, 0, 0]), 3));
    const evilKey = 'abcdef012345abcdef012345';
    await cacheStore.put(evilKey, {
      meta: {
        cacheKey: evilKey,
        mode: 'raw-bbox',
        cropKey: 'evil',
        width: 1,
        height: 1,
        backdropHex: '#808080',
        hasRgba: false,
        createdAt: new Date().toISOString(),
      },
    });
    await symlink(outsideFile, join(derivedDir, evilKey, 'escape.png'));
    const escRes = await handler(
      new Request(`http://127.0.0.1:4321/api/evals/derived-cache/${evilKey}/escape.png`),
    );
    expect(escRes.status).toBe(400);

    // VRAM handoff skips when external interactive lease is active, succeeds when eval-only
    const releaseInteractive = acquireInteractiveLease('/api/generate');
    const skipRes = await handler(
      new Request('http://127.0.0.1:4321/api/evals/vram-handoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'ollama-unload', modelName: 'qwen4:latest' }),
      }),
    );
    expect(await skipRes.json()).toMatchObject({
      skipped: true,
      reason: 'interactive_lease_active',
    });
    releaseInteractive();

    const okRes = await handler(
      new Request('http://127.0.0.1:4321/api/evals/vram-handoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: 'ollama-unload',
          modelName: 'qwen4:latest',
          evalRunId: 'r1',
        }),
      }),
    );
    expect(await okRes.json()).toMatchObject({ ok: true, skipped: false, target: 'ollama-unload' });

    // deleteRun removes in-flight directory created by saveTrialArtifact even before saveRun
    const del = await evalStorage.deleteRun('run_test_p4a');
    expect(del.deleted).toBe(true);
    expect(await evalStorage.readRunFile('run_test_p4a', 'trial_01.png')).toBeNull();
  });

  it('scores character/costume weights with bleed polarity inversion and executes 5-wave runner ordering', async () => {
    const { buildReferenceFidelitySuiteSpec, scoreReferenceFidelityTrial } = await import(
      '../../src/state/reference-fidelity-eval-suite.js'
    );
    const { rescoreReferenceFidelityRun, runReferenceFidelitySuite } = await import(
      '../../src/state/reference-fidelity-eval-runner.js'
    );

    const charScore = scoreReferenceFidelityTrial({
      entityKind: 'character',
      hasWearerBBox: false,
      noRefIdentityNoul: 0.4,
      probe: {
        available: true,
        model: 'd1-omni:2b',
        identityNoul: 0.9,
        backgroundBleedNoul: 0.1,
        framingBleedNoul: 0.2,
        oklabChromaDrift: 0.02,
        oklabFullDeltaE: 0.05,
        sourceSwatches: ['#223344'],
        targetSwatches: ['#243546'],
        imagesSentToJudge: { identity: 2, wearerFaceBleed: 0, bleed: 1 },
        durationMs: 10,
      },
    });
    // 0.9*45 + 0.9*30 + 0.8*25 = 40.5 + 27 + 20 = 87.5
    expect(charScore.compositeScore).toBe(87.5);
    expect(charScore.passed).toBe(true);
    expect(charScore.auditPatch.identityLiftVsNoRef).toBe(0.5);

    const costumeNoWearer = scoreReferenceFidelityTrial({
      entityKind: 'costume',
      hasWearerBBox: false,
      probe: {
        available: true,
        model: 'd1-omni:2b',
        garmentFidelityNoul: 0.8,
        backgroundBleedNoul: 0.2,
        framingBleedNoul: 0.1,
        layoutLeakageNoul: 0.1,
        sourceSwatches: [],
        targetSwatches: [],
        imagesSentToJudge: { identity: 2, wearerFaceBleed: 0, bleed: 1 },
        durationMs: 10,
      },
    });
    // Re-weighted 40/20/20/20: 0.8*40 + 0.8*20 + 0.9*20 + 0.9*20 = 32 + 16 + 18 + 18 = 84
    expect(costumeNoWearer.compositeScore).toBe(84);

    const callLog: string[] = [];
    const tinyPng = encodeRgbPng(2, 2, new Uint8Array(12).fill(120));
    const expandedT2i = JSON.stringify({
      high_level_description: 'The hero from image 1 standing on a sunlit beach.',
      style_description: {
        aesthetics: 'natural',
        lighting: 'daylight',
        photo: '50mm f/2.8',
        medium: 'photograph',
        color_palette: ['#112233', '#DDEEFF'],
      },
      compositional_deconstruction: {
        background: 'Sunlit beach shoreline.',
        elements: [
          {
            type: 'obj',
            bbox: [100, 100, 900, 900],
            desc: 'The hero matching image 1 standing on the sand.',
          },
        ],
      },
    });
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/ollama/expand-reference-prompt')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { referenceMode?: string };
        callLog.push(`expand:${body.referenceMode}`);
        return new Response(
          JSON.stringify({
            expandedPromptJson: expandedT2i,
            compactChars: expandedT2i.length,
            estimatedTokens: Math.round(expandedT2i.length / 3.4),
            targetElementId: 'el_0',
            targetElementIndex: 0,
            model: 'qwen4:latest',
            durationMs: 8,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/harvest/derive-reference')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode?: string; stage?: string };
        callLog.push(`derive:${body.mode}:${body.stage ?? 'full'}`);
        if (body.mode === 'cutout') {
          return new Response(JSON.stringify({ error: 'no birefnet' }), { status: 501 });
        }
        const modeKey =
          body.mode === 'raw-bbox' ? '111100001111222233334444' : '222200001111222233334444';
        return new Response(
          JSON.stringify({
            cacheKey: modeKey,
            mode: body.mode,
            cropKey: 'k:v2',
            artifactUrl: `/api/evals/derived-cache/${modeKey}/rgb.png`,
            width: 2,
            height: 2,
            backdropHex: '#808080',
            cacheHit: false,
            durationMs: 5,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/evals/vram-handoff')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { target?: string };
        callLog.push(`handoff:${body.target}`);
        return new Response(JSON.stringify({ ok: true, skipped: false }), { status: 200 });
      }
      if (url.endsWith('/api/generate')) {
        const fd = init?.body as FormData;
        expect(fd).toBeInstanceOf(FormData);
        const op = String(fd.get('operation'));
        const promptJson = String(fd.get('prompt_json') ?? '');
        expect(promptJson).toBeTruthy();
        expect(fd.get('prompt')).toBeNull();
        expect(fd.get('wait')).toBe('false');
        expect(fd.get('magic_prompt_present')).toBe('1');
        expect(fd.get('snapback_present')).toBe('1');
        expect(fd.get('snapback_enabled')).toBeNull();
        expect(fd.get('eval_run_id')).toBe('run_wave_test');
        if (op === 'generate') {
          expect(fd.getAll('reference_images')).toHaveLength(0);
          callLog.push('generate:t2i');
          return new Response(
            JSON.stringify({ jobId: 'j1', workflowKind: 'T2I', referenceImageCount: 0 }),
            { status: 202 },
          );
        }
        if (op === 'remix') {
          expect(promptJson).toContain('high_level_description');
          expect(promptJson).not.toContain('instruction_caption');
          expect(promptJson.toLowerCase()).toContain('image 1');
          expect(fd.getAll('reference_images')).toHaveLength(1);
          callLog.push('generate:remix');
          return new Response(
            JSON.stringify({
              jobId: 'j1',
              workflowKind: 'ReferenceMultiLatent',
              referenceImageCount: 1,
            }),
            { status: 202 },
          );
        }
        expect(op).toBe('edit');
        expect(promptJson).toContain('instruction_caption');
        expect(promptJson.toLowerCase()).toContain('image 1');
        expect(fd.getAll('reference_images')).toHaveLength(1);
        callLog.push('generate:edit');
        return new Response(
          JSON.stringify({
            jobId: 'j1',
            workflowKind: 'ReferenceMultiLatent',
            referenceImageCount: 1,
          }),
          { status: 202 },
        );
      }
      if (url.includes('/api/jobs/')) {
        return new Response(
          JSON.stringify({ jobId: 'j1', status: 'done', imageUrl: '/api/images/i1/file' }),
          { status: 200 },
        );
      }
      if (url.includes('/api/images/') || url.includes('/api/evals/derived-cache/')) {
        return new Response(new Uint8Array(tinyPng), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.endsWith('/artifacts')) {
        callLog.push('persist-artifact');
        return new Response(
          JSON.stringify({ persistedToDisk: true, diskImagePath: 'evals-results/runs/r/t.png' }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/evals/reference-probe')) {
        callLog.push('probe');
        return new Response(
          JSON.stringify({
            available: true,
            model: 'd1-omni:2b',
            identityNoul: 0.85,
            backgroundBleedNoul: 0.1,
            framingBleedNoul: 0.1,
            sourceSwatches: [],
            targetSwatches: [],
            imagesSentToJudge: { identity: 2, wearerFaceBleed: 0, bleed: 1 },
            durationMs: 4,
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const manifestCases = [
      {
        id: 'rf-test-1',
        title: 'Test Hero',
        fixtureId: 'fx-1',
        contentHash: 'hash_1',
        entityKind: 'character' as const,
        entityLabel: 'hero',
        stratum: 'clean' as const,
        bbox: [0, 0, 900, 900] as [number, number, number, number],
        sourceSettingSummary: 'room',
        targetSettingSummary: 'beach',
        targetPrompt: '{}',
        targetBBox: [100, 100, 900, 900] as [number, number, number, number],
      },
    ];
    const suite = buildReferenceFidelitySuiteSpec(manifestCases);
    expect(suite.cases[0]?.strategies).toHaveLength(7);

    const run = await runReferenceFidelitySuite({
      runId: 'run_wave_test',
      suites: [suite],
      allSuites: [suite],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        batchMode: 'vram-two-phase',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      fetchImpl: mockFetch as unknown as typeof fetch,
      callbacks: {
        onRunUpdated: () => undefined,
        onProgress: () => undefined,
      },
    });

    // Verify wave ordering: raw-bbox -> expand (3) -> ollama-unload -> cutout -> comfy-free -> rerender-edit -> generates -> comfy-free -> probes
    const iRaw = callLog.indexOf('derive:raw-bbox:full');
    const iExpand = callLog.indexOf('expand:raw-bbox');
    const iOllamaUnload = callLog.indexOf('handoff:ollama-unload');
    const iCutout = callLog.indexOf('derive:cutout:full');
    const iEditPlate = callLog.indexOf('derive:rerender-edit:full');
    const iProbe = callLog.indexOf('probe');
    expect(iRaw).toBeGreaterThanOrEqual(0);
    expect(iExpand).toBeGreaterThan(iRaw);
    expect(iOllamaUnload).toBeGreaterThan(iExpand);
    expect(iCutout).toBeGreaterThan(iOllamaUnload);
    expect(iEditPlate).toBeGreaterThan(iCutout);
    expect(iProbe).toBeGreaterThan(iEditPlate);

    expect(run.trackKind).toBe('reference-fidelity');
    expect(run.trials).toHaveLength(7);
    expect(run.trials[0]?.trialIndex).toBe(0);
    expect(callLog.filter((c) => c === 'expand:raw-bbox')).toHaveLength(1);
    expect(callLog.filter((c) => c === 'expand:cutout')).toHaveLength(1);
    expect(callLog.filter((c) => c === 'expand:rerender-edit')).toHaveLength(1);
    expect(callLog.filter((c) => c === 'generate:t2i')).toHaveLength(1);
    expect(callLog.filter((c) => c === 'generate:remix')).toHaveLength(2);
    expect(callLog.filter((c) => c === 'generate:edit')).toHaveLength(2);

    const noRefTrial = run.trials.find((t) => t.strategyId === 'no-ref');
    expect(noRefTrial?.referenceFidelityAudit?.workflowKind).toBe('T2I');
    expect(noRefTrial?.referenceFidelityAudit?.referenceImageCount).toBe(0);
    expect(noRefTrial?.referenceFidelityAudit?.promptSchemaKind).toBe('t2i-caption');
    expect(noRefTrial?.referenceFidelityAudit?.promptMode).toBe('control');

    const rawQwenTrial = run.trials.find((t) => t.strategyId === 'raw-bbox-qwen');
    expect(rawQwenTrial?.referenceFidelityAudit?.workflowKind).toBe('ReferenceMultiLatent');
    expect(rawQwenTrial?.referenceFidelityAudit?.referenceImageCount).toBe(1);
    expect(rawQwenTrial?.referenceFidelityAudit?.promptSchemaKind).toBe('t2i-caption');
    expect(rawQwenTrial?.referenceFidelityAudit?.promptMode).toBe('qwen-json');
    expect(rawQwenTrial?.referenceFidelityAudit?.qwenExpandedPrompt).toContain('image 1');

    const rawEditTrial = run.trials.find((t) => t.strategyId === 'raw-bbox-edit');
    expect(rawEditTrial?.referenceFidelityAudit?.workflowKind).toBe('ReferenceMultiLatent');
    expect(rawEditTrial?.referenceFidelityAudit?.referenceImageCount).toBe(1);
    expect(rawEditTrial?.referenceFidelityAudit?.promptSchemaKind).toBe('instruction-caption');
    expect(rawEditTrial?.referenceFidelityAudit?.promptMode).toBe('edit-instruction');

    // Both cutout arms skipped due to 501
    expect(run.trials.find((t) => t.strategyId === 'cutout-qwen')?.status).toBe('skipped');
    expect(run.trials.find((t) => t.strategyId === 'cutout-edit')?.status).toBe('skipped');
    expect(run.summaries.find((s) => s.strategyId === 'cutout-qwen')?.trialsN).toBe(0);
    expect(run.summaries.find((s) => s.strategyId === 'cutout-edit')?.trialsN).toBe(0);

    // Standalone Wave 5 re-score does not invoke /api/generate
    const genCallsBefore = callLog.filter((c) => c.startsWith('generate')).length;
    const rescored = await rescoreReferenceFidelityRun({
      run,
      allSuites: [suite],
      baselines: {},
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(callLog.filter((c) => c.startsWith('generate')).length).toBe(genCallsBefore);
    expect(rescored.trials.length).toBe(run.trials.length);

    // Refuse silent T2I fallback when a non-control derived plate cannot be fetched
    let fallbackGenCalled = false;
    const brokenRefFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/ollama/expand-reference-prompt')) {
        return new Response(
          JSON.stringify({
            expandedPromptJson: expandedT2i,
            compactChars: expandedT2i.length,
            estimatedTokens: 100,
            targetElementId: 'el_0',
            targetElementIndex: 0,
            model: 'qwen4:latest',
            durationMs: 2,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/harvest/derive-reference')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode?: string };
        return new Response(
          JSON.stringify({
            cacheKey: 'dddd00001111222233334444',
            mode: body.mode,
            cropKey: 'k:v2',
            artifactUrl: '/api/evals/derived-cache/dddd00001111222233334444/rgb.png',
            width: 2,
            height: 2,
            backdropHex: '#808080',
            cacheHit: false,
            durationMs: 1,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/evals/derived-cache/')) {
        return new Response('missing', { status: 404 });
      }
      if (url.endsWith('/api/generate')) {
        const fd = init?.body as FormData;
        if (String(fd.get('operation')) !== 'generate') {
          fallbackGenCalled = true;
        }
        return new Response(
          JSON.stringify({ jobId: 'j_ctrl', workflowKind: 'T2I', referenceImageCount: 0 }),
          { status: 202 },
        );
      }
      if (url.includes('/api/jobs/')) {
        return new Response(
          JSON.stringify({ jobId: 'j_ctrl', status: 'done', imageUrl: '/api/images/i1/file' }),
          { status: 200 },
        );
      }
      if (url.includes('/api/images/')) {
        return new Response(new Uint8Array(tinyPng), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.endsWith('/artifacts')) {
        return new Response(JSON.stringify({ persistedToDisk: true }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          available: false,
          sourceSwatches: [],
          targetSwatches: [],
          imagesSentToJudge: { identity: 0, wearerFaceBleed: 0, bleed: 0 },
          durationMs: 1,
        }),
        { status: 200 },
      );
    });

    const brokenRun = await runReferenceFidelitySuite({
      runId: 'run_broken_ref',
      suites: [suite],
      allSuites: [suite],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        batchMode: 'vram-two-phase',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      fetchImpl: brokenRefFetch as unknown as typeof fetch,
      callbacks: {
        onRunUpdated: () => undefined,
        onProgress: () => undefined,
      },
    });
    expect(fallbackGenCalled).toBe(false);
    expect(brokenRun.trials.find((t) => t.strategyId === 'raw-bbox-qwen')?.status).toBe(
      'infra_error',
    );
    expect(brokenRun.trials.find((t) => t.strategyId === 'raw-bbox-edit')?.status).toBe(
      'infra_error',
    );
    expect(brokenRun.trials.find((t) => t.strategyId === 'raw-bbox-edit')?.error).toContain(
      'HTTP 404',
    );
  });

  it('validates every targetPrompt and instruction_caption in harvest-phase4a-reference-manifest.json', async () => {
    const { readFile } = await import('node:fs/promises');
    const { parseIdeogramFormData } = await import('../../src/form/ideogram-form-codec.js');
    const { compileAndValidateFormDraft } = await import('../../src/schema/ideogram-validator.js');
    const { buildReferenceConditionedInstructionPrompt } = await import(
      '../../src/state/reference-fidelity-eval-suite.js'
    );
    const { buildStudioIsolationPrompt } = await import('../../src/server/reference-deriver.js');
    const raw = await readFile(
      'evals-fixtures/manifests/harvest-phase4a-reference-manifest.json',
      'utf8',
    );
    const manifest = JSON.parse(raw) as {
      readonly cases: readonly {
        readonly id: string;
        readonly title: string;
        readonly fixtureId: string;
        readonly contentHash: string;
        readonly entityKind: 'character' | 'costume';
        readonly entityLabel: string;
        readonly stratum: 'clean' | 'occluded' | 'multi-subject' | 'garment';
        readonly bbox: [number, number, number, number];
        readonly sourceSettingSummary: string;
        readonly targetSettingSummary: string;
        readonly targetPrompt: string;
        readonly targetBBox: [number, number, number, number];
        readonly width?: number;
        readonly height?: number;
      }[];
    };
    expect(manifest.cases.length).toBeGreaterThan(0);

    for (const kind of ['character', 'costume'] as const) {
      const isoPrompt = buildStudioIsolationPrompt(kind, `test ${kind}`, '#808080');
      const fd = new FormData();
      fd.set('operation', 'edit');
      fd.set('model', 'ideogram_4.6_int8_convrot.safetensors');
      fd.set('width', '1024');
      fd.set('height', '1024');
      fd.set('steps', '12');
      fd.set('seed', '1104');
      fd.set('wait', 'false');
      fd.set('magic_prompt_present', '1');
      fd.set('snapback_present', '1');
      fd.set('prompt_json', isoPrompt);
      fd.append(
        'reference_images',
        new File([new Uint8Array([137, 80, 78, 71])], 'ref.png', { type: 'image/png' }),
      );
      const parsed = parseIdeogramFormData(fd);
      const val = compileAndValidateFormDraft(parsed.draft);
      expect(parsed.draft.operation).toBe('edit');
      expect(parsed.draft.generation.snapback?.enabled).toBe(false);
      expect(val.errors, `isolation ${kind} errors`).toEqual([]);
      expect(val.warnings, `isolation ${kind} warnings`).toEqual([]);
      expect(val.compactPrompt.toLowerCase()).toContain('image 1');
    }

    for (const c of manifest.cases) {
      // T2I control path
      const fdCtrl = new FormData();
      fdCtrl.set('operation', 'generate');
      fdCtrl.set('model', 'ideogram_4.6_int8_convrot.safetensors');
      fdCtrl.set('width', String(c.width ?? 1024));
      fdCtrl.set('height', String(c.height ?? 1024));
      fdCtrl.set('steps', '12');
      fdCtrl.set('seed', '1104');
      fdCtrl.set('wait', 'false');
      fdCtrl.set('magic_prompt_present', '1');
      fdCtrl.set('snapback_present', '1');
      fdCtrl.set('prompt_json', c.targetPrompt);
      const ctrlSub = parseIdeogramFormData(fdCtrl);
      const ctrlVal = compileAndValidateFormDraft(ctrlSub.draft);
      expect(ctrlVal.errors, `${c.id} (generate) errors`).toEqual([]);
      expect(ctrlVal.valid, `${c.id} (generate) valid`).toBe(true);

      // Reference-conditioned instruction_caption path
      const icPrompt = buildReferenceConditionedInstructionPrompt(c);
      const fdRef = new FormData();
      fdRef.set('operation', 'edit');
      fdRef.set('model', 'ideogram_4.6_int8_convrot.safetensors');
      fdRef.set('width', String(c.width ?? 1024));
      fdRef.set('height', String(c.height ?? 1024));
      fdRef.set('steps', '12');
      fdRef.set('seed', '1104');
      fdRef.set('wait', 'false');
      fdRef.set('magic_prompt_present', '1');
      fdRef.set('snapback_present', '1');
      fdRef.set('prompt_json', icPrompt);
      fdRef.append(
        'reference_images',
        new File([new Uint8Array([137, 80, 78, 71])], 'ref.png', { type: 'image/png' }),
      );
      const refSub = parseIdeogramFormData(fdRef);
      const refVal = compileAndValidateFormDraft(refSub.draft);
      expect(refSub.draft.operation).toBe('edit');
      expect(refSub.draft.generation.snapback?.enabled).toBe(false);
      expect(refVal.errors, `${c.id} (edit instruction_caption) errors`).toEqual([]);
      expect(refVal.warnings, `${c.id} (edit instruction_caption) warnings`).toEqual([]);
      expect(refVal.compactPrompt.toLowerCase()).toContain('image 1');
      expect(refVal.compactPrompt).not.toContain('"bbox"');
    }
  });

  it('uses content-hash ComfyUI upload names, pins derivationSeed under random policy, and deduplicates Wave 4B renders across in-run & cache-resume', async () => {
    const uploadedNames: string[] = [];
    const pngA = makeSolidRgbaPng(4, 4, [10, 20, 30, 255]);
    const pngB = makeSolidRgbaPng(4, 4, [40, 50, 60, 255]);
    const uploadComfy = new ComfyUiClient({
      baseUrl: 'http://127.0.0.1:8188',
      fetchImpl: vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const fd = init?.body as FormData;
        const file = fd.get('image') as File;
        uploadedNames.push(file.name);
        return new Response(
          JSON.stringify({ name: file.name, subfolder: 'ideogram-studio', type: 'input' }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    await uploadComfy.uploadImage({ bytes: pngA, fileName: 'plate.png', mimeType: 'image/png' });
    await uploadComfy.uploadImage({ bytes: pngA, fileName: 'plate.png', mimeType: 'image/png' });
    await uploadComfy.uploadImage({ bytes: pngB, fileName: 'plate.png', mimeType: 'image/png' });
    expect(uploadedNames[0]).toBe(uploadedNames[1]);
    expect(uploadedNames[0]).not.toBe(uploadedNames[2]);

    const { buildReferenceFidelitySuiteSpec } = await import(
      '../../src/state/reference-fidelity-eval-suite.js'
    );
    const { DEFAULT_REFERENCE_DERIVATION_SEED, runReferenceFidelitySuite } = await import(
      '../../src/state/reference-fidelity-eval-runner.js'
    );

    const derivationSeeds: number[] = [];
    let generateCalls = 0;
    let artifactWrites = 0;
    const tinyPng = encodeRgbPng(2, 2, new Uint8Array(12).fill(90));
    const manifestCases = [
      {
        id: 'rf-cache-1',
        title: 'Cache Case',
        fixtureId: 'fx-1',
        contentHash: 'hash_c1',
        entityKind: 'character' as const,
        entityLabel: 'hero',
        stratum: 'clean' as const,
        bbox: [0, 0, 900, 900] as [number, number, number, number],
        sourceSettingSummary: 'room',
        targetSettingSummary: 'beach',
        targetPrompt: '{}',
        targetBBox: [100, 100, 900, 900] as [number, number, number, number],
      },
    ];
    const baseSuite = buildReferenceFidelitySuiteSpec(manifestCases);
    const twoArmSuite = {
      ...baseSuite,
      cases: baseSuite.cases.map((c) => ({
        ...c,
        strategies: c.strategies.filter(
          (s) => s.id === 'no-ref' || s.id === 'rerender-isolate-edit',
        ),
      })),
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/harvest/derive-reference')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode?: string; seed?: number };
        if (body.mode === 'rerender-edit' && typeof body.seed === 'number') {
          derivationSeeds.push(body.seed);
        }
        return new Response(
          JSON.stringify({
            cacheKey:
              body.mode === 'raw-bbox' ? 'aaaa00001111222233334444' : 'bbbb00001111222233334444',
            mode: body.mode,
            cropKey: 'k:v2',
            artifactUrl: `/api/evals/derived-cache/${body.mode === 'raw-bbox' ? 'aaaa00001111222233334444' : 'bbbb00001111222233334444'}/rgb.png`,
            width: 2,
            height: 2,
            backdropHex: '#808080',
            cacheHit: false,
            durationMs: 2,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/evals/vram-handoff')) {
        return new Response(JSON.stringify({ ok: true, skipped: false }), { status: 200 });
      }
      if (url.endsWith('/api/generate')) {
        generateCalls += 1;
        const fd = init?.body as FormData;
        const op = String(fd.get('operation'));
        return new Response(
          JSON.stringify({
            jobId: `j_${generateCalls}`,
            workflowKind: op === 'generate' ? 'T2I' : 'ReferenceMultiLatent',
            referenceImageCount: op === 'generate' ? 0 : 1,
          }),
          { status: 202 },
        );
      }
      if (url.includes('/api/jobs/')) {
        return new Response(
          JSON.stringify({ jobId: 'j_ok', status: 'done', imageUrl: '/api/images/i1/file' }),
          { status: 200 },
        );
      }
      if (url.endsWith('/artifacts')) {
        artifactWrites += 1;
        return new Response(JSON.stringify({ persistedToDisk: true }), { status: 200 });
      }
      if (
        url.includes('/api/images/') ||
        url.includes('/api/evals/derived-cache/') ||
        url.includes('/api/evals/runs/')
      ) {
        return new Response(new Uint8Array(tinyPng), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.endsWith('/api/evals/reference-probe')) {
        return new Response(
          JSON.stringify({
            available: true,
            model: 'd1-omni:2b',
            identityNoul: 0.85,
            backgroundBleedNoul: 0.1,
            framingBleedNoul: 0.1,
            sourceSwatches: [],
            targetSwatches: [],
            imagesSentToJudge: { identity: 2, wearerFaceBleed: 0, bleed: 1 },
            durationMs: 2,
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    // Run 1: random seed policy still pins rerender-edit derivationSeed to 1104
    const firstRun = await runReferenceFidelitySuite({
      runId: 'run_seed_1',
      suites: [twoArmSuite],
      allSuites: [twoArmSuite],
      config: {
        presetId: 'deep',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'random',
        batchMode: 'vram-two-phase',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      fetchImpl: mockFetch as unknown as typeof fetch,
      callbacks: { onRunUpdated: () => undefined, onProgress: () => undefined },
    });
    expect(derivationSeeds).toEqual([DEFAULT_REFERENCE_DERIVATION_SEED]);
    expect(generateCalls).toBe(2);

    // Run 2: canonical seed + cache-resume populates baseline run for Run 3
    const canonicalRun = await runReferenceFidelitySuite({
      runId: 'run_canon_1',
      suites: [twoArmSuite],
      allSuites: [twoArmSuite],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        batchMode: 'cache-resume',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      existingRuns: [firstRun],
      fetchImpl: mockFetch as unknown as typeof fetch,
      callbacks: { onRunUpdated: () => undefined, onProgress: () => undefined },
    });
    expect(generateCalls).toBe(4);

    // Run 3: cache-resume reuses both renders from Run 2 with 0 new /api/generate calls
    const writesBeforeResume = artifactWrites;
    let maxCacheHitsReported = 0;
    const resumedRun = await runReferenceFidelitySuite({
      runId: 'run_canon_2',
      suites: [twoArmSuite],
      allSuites: [twoArmSuite],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        batchMode: 'cache-resume',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      existingRuns: [canonicalRun],
      fetchImpl: mockFetch as unknown as typeof fetch,
      callbacks: {
        onRunUpdated: () => undefined,
        onProgress: (info) => {
          maxCacheHitsReported = Math.max(maxCacheHitsReported, info.cacheHits ?? 0);
        },
      },
    });
    expect(generateCalls).toBe(4);
    expect(artifactWrites).toBe(writesBeforeResume + 2);
    expect(resumedRun.trials.every((t) => t.cacheHit)).toBe(true);
    expect(maxCacheHitsReported).toBe(2);

    // Run 4: in-run dedupe wraps canonical seed bank at n=11 (reuses seed 1104 for trial index 10)
    const genBeforeWrap = generateCalls;
    const wrapRun = await runReferenceFidelitySuite({
      runId: 'run_wrap_11',
      suites: [twoArmSuite],
      allSuites: [twoArmSuite],
      config: {
        presetId: 'custom',
        trialsN: 11,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        batchMode: 'vram-two-phase',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      fetchImpl: mockFetch as unknown as typeof fetch,
      callbacks: { onRunUpdated: () => undefined, onProgress: () => undefined },
    });
    // 10 unique seeds * 2 arms = 20 ComfyUI renders (2 trials deduplicated in-run)
    expect(generateCalls - genBeforeWrap).toBe(20);
    expect(wrapRun.trials.filter((t) => t.trialIndex === 10).every((t) => t.cacheHit)).toBe(true);

    // Run 5: single-trial retry overrides preserve exact seed, trialIndex, and startedAt
    const retriedRun = await runReferenceFidelitySuite({
      runId: 'run_retry_target',
      startedAtOverride: '2026-12-26T10:00:00.000Z',
      explicitSeeds: [99999],
      explicitTrialIndex: 2,
      suites: [
        {
          ...twoArmSuite,
          cases: twoArmSuite.cases.map((c) => ({
            ...c,
            strategies: c.strategies.filter((s) => s.id === 'rerender-isolate-edit'),
          })),
        },
      ],
      allSuites: [twoArmSuite],
      config: {
        presetId: 'deep',
        trialsN: 5,
        targetK: 3,
        seedPolicy: 'random',
        batchMode: 'vram-two-phase',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      fetchImpl: mockFetch as unknown as typeof fetch,
      callbacks: { onRunUpdated: () => undefined, onProgress: () => undefined },
    });
    expect(retriedRun.startedAt).toBe('2026-12-26T10:00:00.000Z');
    expect(retriedRun.trials).toHaveLength(1);
    expect(retriedRun.trials[0]?.seed).toBe(99999);
    expect(retriedRun.trials[0]?.trialIndex).toBe(2);
    expect(retriedRun.trials[0]?.referenceFidelityAudit?.renderFileName).toContain(
      'trial-2_seed-99999.png',
    );
  });

  it('recovers completed timed-out render jobs on retry without re-submitting POST /api/generate', async () => {
    const { extractTimedOutRenderJobId, runReferenceFidelitySuite } = await import(
      '../../src/state/reference-fidelity-eval-runner.js'
    );

    expect(
      extractTimedOutRenderJobId(
        'Timed out waiting for render job 4b4d5a48-b2e1-404a-bb56-21ed9483a48c.',
      ),
    ).toBe('4b4d5a48-b2e1-404a-bb56-21ed9483a48c');
    expect(extractTimedOutRenderJobId('Timed out waiting for render job abc-123')).toBe('abc-123');
    expect(extractTimedOutRenderJobId('POST /api/generate returned HTTP 400.')).toBeNull();
    expect(extractTimedOutRenderJobId(undefined)).toBeNull();

    const tinyPng = makeSolidRgbaPng(4, 4, [120, 140, 200, 255]);
    const jobId = '4b4d5a48-b2e1-404a-bb56-21ed9483a48c';
    let generateCalls = 0;
    let recoveredPollCalls = 0;
    const mockFetch = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/api/harvest/derive-reference')) {
        return new Response(
          JSON.stringify({
            cacheKey: 'ck-raw',
            artifactUrl: '/api/evals/derived/ck-raw/rgb.png',
            durationMs: 5,
            cacheHit: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/evals/vram-handoff')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes(`/api/jobs/${jobId}/image.png`)) {
        return new Response(Buffer.from(tinyPng), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.includes(`/api/jobs/${jobId}`)) {
        recoveredPollCalls += 1;
        return new Response(
          JSON.stringify({ status: 'done', imageUrl: `/api/jobs/${jobId}/image.png` }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/generate')) {
        generateCalls += 1;
        return new Response(JSON.stringify({ error: 'should not be called' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/artifacts')) {
        return new Response(JSON.stringify({ persistedToDisk: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/evals/reference-probe')) {
        return new Response(
          JSON.stringify({
            available: true,
            model: 'd1-omni:2b',
            sourceSwatches: [],
            targetSwatches: [],
            identityNoul: 0.9,
            backgroundBleedNoul: 0.05,
            framingBleedNoul: 0.05,
            imagesSentToJudge: { identity: 2, wearerFaceBleed: 0, bleed: 1 },
            durationMs: 10,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const { buildReferenceFidelitySuiteSpec } = await import(
      '../../src/state/reference-fidelity-eval-suite.js'
    );
    const manifestCases = [
      {
        id: 'case-rec-1',
        title: 'Recovery case',
        fixtureId: 'fx-1',
        contentHash: 'hash_rec1',
        entityKind: 'character' as const,
        entityLabel: 'hero',
        stratum: 'clean' as const,
        bbox: [100, 100, 900, 900] as [number, number, number, number],
        targetBBox: [100, 200, 900, 800] as [number, number, number, number],
        targetPrompt: '{"high_level_description":"hero"}',
        sourceSettingSummary: 'dark alley',
        targetSettingSummary: 'bright courtyard',
      },
    ];
    const baseSuite = buildReferenceFidelitySuiteSpec(manifestCases);
    const suite = {
      ...baseSuite,
      cases: baseSuite.cases.map((c) => ({
        ...c,
        strategies: c.strategies.filter((s) => s.id === 'no-ref'),
      })),
    };

    const recoveredRun = await runReferenceFidelitySuite({
      runId: 'run_recover',
      explicitSeeds: [1104],
      explicitTrialIndex: 0,
      recoverRenderJobId: jobId,
      suites: [suite],
      allSuites: [suite],
      config: {
        presetId: 'deep',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'random',
        batchMode: 'vram-two-phase',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      fetchImpl: mockFetch as unknown as typeof fetch,
      callbacks: { onRunUpdated: () => undefined, onProgress: () => undefined },
    });

    expect(recoveredPollCalls).toBe(1);
    expect(generateCalls).toBe(0);
    expect(recoveredRun.trials).toHaveLength(1);
    expect(recoveredRun.trials[0]?.status).toBe('passed');
    expect(recoveredRun.trials[0]?.imageUrl).toContain('/api/evals/runs/run_recover/files/');
  });

  it('expands input T2I JSON prompts with Qwen4 while preserving bboxes, style, and non-target elements', async () => {
    const { expandReferencePromptWithQwen } = await import(
      '../../src/server/reference-prompt-expander.js'
    );
    const inputPromptJson = JSON.stringify({
      high_level_description: 'A ceramicist standing in a bright courtyard beside a kiln sign.',
      style_description: {
        aesthetics: 'natural documentary',
        lighting: 'soft overcast daylight',
        photo: '50mm f/2.0',
        medium: 'photograph',
        color_palette: ['#1E2226', '#D9CFC1', '#8A5A44'],
      },
      compositional_deconstruction: {
        background: 'Sunlit stone courtyard with brick walls.',
        elements: [
          {
            type: 'obj',
            bbox: [150, 200, 920, 620],
            desc: 'Ceramicist wearing a linen apron smiling calmly.',
            color_palette: ['#8A5A44', '#D9CFC1'],
          },
          {
            type: 'text',
            bbox: [80, 650, 200, 940],
            text: 'KILN 2',
            desc: 'Painted wooden studio sign.',
            color_palette: ['#1E2226'],
          },
        ],
      },
    });

    const systemPromptsSeen: string[] = [];
    const ollamaMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        messages: { role: string; content: string }[];
      };
      systemPromptsSeen.push(req.messages[0]?.content ?? '');
      const userObj = JSON.parse(req.messages[1]?.content ?? '{}') as {
        targetElementId: string;
      };
      const patch = JSON.stringify({
        highLevelDescription:
          'The ceramicist from image 1 (ignoring the flat #808080 backdrop) standing in a bright courtyard beside a kiln sign.',
        elementPatches: [
          {
            elementId: userObj.targetElementId,
            desc: 'The ceramicist from image 1 wearing a linen apron, preserving exact facial identity and discarding the flat #808080 matte.',
          },
        ],
      });
      return new Response(
        `${JSON.stringify({ model: 'qwen4:latest', message: { content: patch } })}\n`,
        { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
      );
    });

    const expanded = await expandReferencePromptWithQwen(
      {
        inputPromptJson,
        referenceMode: 'cutout',
        entityKind: 'character',
        entityLabel: 'ceramicist',
        backdropHex: '#808080',
      },
      {
        baseUrl: 'http://127.0.0.1:11434',
        normalizeModel: 'qwen4:latest',
        fetchImpl: ollamaMock as unknown as typeof fetch,
      },
    );

    expect(systemPromptsSeen[0]).toContain('#808080');
    expect(systemPromptsSeen[0]).toContain('BiRefNet');
    const parsed = JSON.parse(expanded.expandedPromptJson) as {
      high_level_description: string;
      style_description: { lighting: string; color_palette: string[] };
      compositional_deconstruction: {
        background: string;
        elements: Array<{ type: string; bbox: number[]; text?: string; desc: string }>;
      };
    };
    expect(Object.keys(parsed)).toEqual([
      'high_level_description',
      'style_description',
      'compositional_deconstruction',
    ]);
    expect(parsed.high_level_description.toLowerCase()).toContain('image 1');
    expect(parsed.style_description.lighting).toBe('soft overcast daylight');
    expect(parsed.compositional_deconstruction.background).toBe(
      'Sunlit stone courtyard with brick walls.',
    );
    expect(parsed.compositional_deconstruction.elements[0]?.bbox).toEqual([150, 200, 920, 620]);
    expect(parsed.compositional_deconstruction.elements[0]?.desc.toLowerCase()).toContain(
      'image 1',
    );
    expect(parsed.compositional_deconstruction.elements[1]?.text).toBe('KILN 2');

    // Fails closed if Qwen omits "image 1"
    const badOllama = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        messages: { role: string; content: string }[];
      };
      const userObj = JSON.parse(req.messages[1]?.content ?? '{}') as {
        targetElementId: string;
      };
      return new Response(
        JSON.stringify({
          model: 'qwen4:latest',
          message: {
            content: JSON.stringify({
              highLevelDescription: 'A ceramicist standing in a courtyard.',
              elementPatches: [{ elementId: userObj.targetElementId, desc: 'Ceramicist smiling.' }],
            }),
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    await expect(
      expandReferencePromptWithQwen(
        {
          inputPromptJson,
          referenceMode: 'raw-bbox',
          entityKind: 'character',
          entityLabel: 'ceramicist',
        },
        {
          baseUrl: 'http://127.0.0.1:11434',
          normalizeModel: 'qwen4:latest',
          fetchImpl: badOllama as unknown as typeof fetch,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: 'missing_image_1_hld' });

    // Reads NDJSON from a Node-style async-iterable body that lacks .getReader()
    const asyncIterableOllama = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        messages: { role: string; content: string }[];
      };
      const userObj = JSON.parse(req.messages[1]?.content ?? '{}') as {
        targetElementId: string;
      };
      const line1 = `${JSON.stringify({
        model: 'qwen4:latest',
        message: {
          content: JSON.stringify({
            highLevelDescription: 'Ceramicist from image 1 in a courtyard.',
            elementPatches: [
              { elementId: userObj.targetElementId, desc: 'Ceramicist matching image 1.' },
            ],
          }),
        },
      })}\n`;
      const bytes = new TextEncoder().encode(line1);
      const fakeResponse = {
        ok: true,
        status: 200,
        body: {
          async *[Symbol.asyncIterator]() {
            yield bytes.slice(0, 20);
            yield bytes.slice(20);
          },
        },
      };
      return fakeResponse as unknown as Response;
    });

    const asyncExpanded = await expandReferencePromptWithQwen(
      {
        inputPromptJson,
        referenceMode: 'rerender-edit',
        entityKind: 'character',
        entityLabel: 'ceramicist',
      },
      {
        baseUrl: 'http://127.0.0.1:11434',
        normalizeModel: 'qwen4:latest',
        fetchImpl: asyncIterableOllama as unknown as typeof fetch,
      },
    );
    expect(asyncExpanded.expandedPromptJson.toLowerCase()).toContain('image 1');
  });

  it('runs the full 7-arm pipeline through real createIdeogramRequestHandler with ReferenceMultiLatent graphs for all 6 ref arms', async () => {
    const { mkdir } = await import('node:fs/promises');
    const { parseIdeogramFormData } = await import('../../src/form/ideogram-form-codec.js');
    const { compileAndValidateFormDraft } = await import('../../src/schema/ideogram-validator.js');
    const { buildReferenceFidelitySuiteSpec } = await import(
      '../../src/state/reference-fidelity-eval-suite.js'
    );
    const { runReferenceFidelitySuite } = await import(
      '../../src/state/reference-fidelity-eval-runner.js'
    );

    const fixturesDir = join(tempRoot, 'fixtures');
    await mkdir(join(fixturesDir, 'images'), { recursive: true });
    await mkdir(join(fixturesDir, 'manifests'), { recursive: true });
    const samplePng = makeSolidRgbaPng(64, 64, [180, 90, 70, 255]);
    const fixtureFileName = 'fx-e2e-01.png';
    await writeFile(join(fixturesDir, 'images', fixtureFileName), samplePng);
    const { createHash } = await import('node:crypto');
    const contentHash = createHash('sha256').update(samplePng).digest('hex');
    await writeFile(
      join(fixturesDir, 'manifests', 'e2e.json'),
      JSON.stringify({
        manifestVersion: 1,
        fixtures: [
          {
            fixtureId: 'fx-e2e-01',
            filename: fixtureFileName,
            contentHash,
            isPlaceholderHash: false,
            normalizedWidth: 64,
            normalizedHeight: 64,
            licenseNote: 'Synthetic test fixture',
            exhaustive: false,
            mustMentionStatus: 'reviewed',
            groundTruthBoxes: [{ type: 'obj', bbox: [4, 2, 1000, 735], desc: 'Bearded older man' }],
            expectedPalette: ['#B45A46'],
            groundTruthSidecar: {
              characters: ['bearded older man'],
              costumes: [],
              locations: ['interior hallway'],
              timeOfDay: 'dusk',
              season: 'autumn',
              composition: 'close-up',
            },
            entities: [],
          },
        ],
      }),
    );

    const inputPromptJson = JSON.stringify({
      high_level_description:
        'Eye-level 35mm documentary photograph of the bearded older man seated at a sunlit cafe terrace.',
      style_description: {
        aesthetics: 'Crisp natural travel photography',
        lighting: 'Warm direct midday sunlight',
        photo: '35mm lens at f/4',
        medium: 'photograph',
        color_palette: ['#F2ECE1', '#6B8058', '#2A2622'],
      },
      compositional_deconstruction: {
        background: 'Whitewashed stucco cafe facade and olive branches.',
        elements: [
          {
            type: 'obj',
            bbox: [120, 240, 940, 760],
            desc: 'Bearded older man wearing a crisp linen shirt seated beside a marble table.',
          },
        ],
      },
    });

    // Verify parseIdeogramFormData preserves operation="remix" when prompt_json is T2I JSON
    const remixFd = new FormData();
    remixFd.set('operation', 'remix');
    remixFd.set('model', 'ideogram_4.6_int8_convrot.safetensors');
    remixFd.set('width', '1024');
    remixFd.set('height', '1024');
    remixFd.set('steps', '12');
    remixFd.set('seed', '1104');
    remixFd.set('wait', 'false');
    remixFd.set('magic_prompt_present', '1');
    remixFd.set('snapback_present', '1');
    remixFd.set('prompt_json', inputPromptJson);
    remixFd.append(
      'reference_images',
      new File([new Uint8Array(samplePng)], 'raw-bbox-qwen.png', { type: 'image/png' }),
    );
    const parsedRemix = parseIdeogramFormData(remixFd);
    expect(parsedRemix.draft.operation).toBe('remix');
    expect(parsedRemix.files.referenceImages).toHaveLength(1);
    const validatedRemix = compileAndValidateFormDraft(parsedRemix.draft);
    expect(validatedRemix.valid).toBe(true);
    expect(validatedRemix.errors).toEqual([]);

    type CapturedGraph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    const submittedGraphs: CapturedGraph[] = [];
    let comfyJobCounter = 0;

    const comfyFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/object_info/UNETLoader')) {
        return new Response(
          JSON.stringify({
            UNETLoader: {
              input: { required: { unet_name: [['ideogram_4.6_int8_convrot.safetensors']] } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/CLIPLoader')) {
        return new Response(
          JSON.stringify({
            CLIPLoader: {
              input: { required: { clip_name: [['qwen_3_vl_8b_fp8mixed.safetensors']] } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/VAELoader')) {
        return new Response(
          JSON.stringify({
            VAELoader: { input: { required: { vae_name: [['flux2-vae.safetensors']] } } },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/LoraLoader')) {
        return new Response(
          JSON.stringify({
            LoraLoader: {
              input: { required: { lora_name: [['ideogram_4.6_magic_prompt_lora.safetensors']] } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/RMBG')) {
        return new Response(
          JSON.stringify({
            RMBG: { input: { required: { image: ['IMAGE'], model: [['BiRefNet-general']] } } },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/ReferenceMultiLatent')) {
        return new Response(JSON.stringify({ ReferenceMultiLatent: { input: {} } }), {
          status: 200,
        });
      }
      if (url.includes('/object_info/')) {
        return new Response('{}', { status: 200 });
      }
      if (url.endsWith('/upload/image')) {
        return new Response(
          JSON.stringify({ name: 'uploaded_ref.png', subfolder: '', type: 'input' }),
          {
            status: 200,
          },
        );
      }
      if (url.endsWith('/prompt')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { prompt: CapturedGraph };
        submittedGraphs.push(body.prompt);
        comfyJobCounter += 1;
        return new Response(JSON.stringify({ prompt_id: `comfy_job_${comfyJobCounter}` }), {
          status: 200,
        });
      }
      if (url.includes('/history/')) {
        const id = url.split('/history/')[1]?.split('?')[0] ?? 'comfy_job_1';
        return new Response(
          JSON.stringify({
            [id]: {
              status: { status_str: 'success', completed: true },
              outputs: {
                '18': {
                  images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/view?')) {
        return new Response(new Uint8Array(samplePng), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.endsWith('/free')) {
        return new Response('{}', { status: 200 });
      }
      if (url.endsWith('/queue')) {
        return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 200 });
    });

    const ollamaFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [{ name: 'qwen4:latest' }, { name: 'd1-omni:2b' }],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/chat')) {
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          keep_alive?: number;
          messages?: { role: string; content: string }[];
        };
        if (req.keep_alive === 0) {
          return new Response(JSON.stringify({ done: true }), { status: 200 });
        }
        const userObj = JSON.parse(req.messages?.[1]?.content ?? '{}') as {
          targetElementId?: string;
          referenceMode?: string;
        };
        const patchLine = `${JSON.stringify({
          model: 'qwen4:latest',
          message: {
            content: JSON.stringify({
              highLevelDescription: `Eye-level 35mm documentary photograph of the bearded older man from image 1 (${userObj.referenceMode ?? 'ref'}) seated at a sunlit cafe terrace.`,
              elementPatches: [
                {
                  elementId: userObj.targetElementId ?? 'el-1',
                  desc: `Bearded older man matching image 1 (${userObj.referenceMode ?? 'ref'}) wearing a crisp linen shirt seated beside a marble table.`,
                },
              ],
            }),
          },
        })}\n`;
        const bytes = new TextEncoder().encode(patchLine);
        return {
          ok: true,
          status: 200,
          body: {
            async *[Symbol.asyncIterator]() {
              yield bytes;
            },
          },
        } as unknown as Response;
      }
      if (url.endsWith('/v1/systemone')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          questions: Record<string, unknown>;
        };
        const answers: Record<string, { noul: number }> = {};
        for (const qk of Object.keys(body.questions)) {
          answers[qk] = { noul: qk.includes('bleed') || qk.includes('leakage') ? 0.08 : 0.88 };
        }
        return new Response(JSON.stringify({ model: 'd1-omni:2b', answers }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    const handler = createIdeogramRequestHandler({
      localBackend: 'comfyui',
      evalsResultsDir: resultsDir,
      derivedCacheDir: derivedDir,
      harvestFixturesDir: fixturesDir,
      comfyUi: {
        baseUrl: 'http://127.0.0.1:8188',
        pollIntervalMs: 5,
        fetchImpl: comfyFetch as unknown as typeof fetch,
      },
      ollama: {
        baseUrl: 'http://127.0.0.1:11434',
        normalizeModel: 'qwen4:latest',
        systemOneModel: 'd1-omni:2b',
        fetchImpl: ollamaFetch as unknown as typeof fetch,
      },
      enableAsyncVisionQueue: false,
    });

    const handlerFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `http://127.0.0.1:4321${rawUrl}`;
      return handler(new Request(fullUrl, init));
    }) as unknown as typeof fetch;

    const manifestCases = [
      {
        id: 'rf-e2e-char',
        title: 'E2E 7-Arm Character',
        fixtureId: 'fx-e2e-01',
        contentHash,
        entityKind: 'character' as const,
        entityLabel: 'bearded older man',
        stratum: 'clean' as const,
        bbox: [4, 2, 1000, 735] as [number, number, number, number],
        sourceSettingSummary: 'dim interior hallway',
        targetSettingSummary: 'sunlit cafe terrace',
        targetPrompt: inputPromptJson,
        targetBBox: [120, 240, 940, 760] as [number, number, number, number],
        width: 1024,
        height: 1024,
      },
    ];
    const suite = buildReferenceFidelitySuiteSpec(manifestCases);

    const run = await runReferenceFidelitySuite({
      runId: 'run_full_7arm_e2e',
      suites: [suite],
      allSuites: [suite],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        batchMode: 'vram-two-phase',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      fetchImpl: handlerFetch,
      callbacks: { onRunUpdated: () => undefined, onProgress: () => undefined },
    });

    // Every single one of the 7 arms must pass with zero infra_errors
    expect(run.trials).toHaveLength(7);
    for (const trial of run.trials) {
      expect(trial.status, `${trial.strategyId} failed: ${trial.error ?? ''}`).toBe('passed');
      expect(trial.compositeScore).toBeGreaterThan(75);
      expect(trial.imageUrl).toContain('/api/evals/runs/run_full_7arm_e2e/files/');
    }

    // Verify per-arm workflowKind, refCount, and promptSchemaKind
    for (const armId of ['raw-bbox-qwen', 'cutout-qwen', 'rerender-isolate-qwen'] as const) {
      const t = run.trials.find((tr) => tr.strategyId === armId);
      expect(t?.referenceFidelityAudit?.workflowKind, armId).toBe('ReferenceMultiLatent');
      expect(t?.referenceFidelityAudit?.referenceImageCount, armId).toBe(1);
      expect(t?.referenceFidelityAudit?.promptSchemaKind, armId).toBe('t2i-caption');
      expect(t?.referenceFidelityAudit?.promptMode, armId).toBe('qwen-json');
      expect(t?.compiledPrompt).toContain('high_level_description');
      expect(t?.compiledPrompt).not.toContain('instruction_caption');
      expect(t?.compiledPrompt.toLowerCase()).toContain('image 1');
    }
    for (const armId of ['raw-bbox-edit', 'cutout-edit', 'rerender-isolate-edit'] as const) {
      const t = run.trials.find((tr) => tr.strategyId === armId);
      expect(t?.referenceFidelityAudit?.workflowKind, armId).toBe('ReferenceMultiLatent');
      expect(t?.referenceFidelityAudit?.referenceImageCount, armId).toBe(1);
      expect(t?.referenceFidelityAudit?.promptSchemaKind, armId).toBe('instruction-caption');
      expect(t?.referenceFidelityAudit?.promptMode, armId).toBe('edit-instruction');
      expect(t?.compiledPrompt).toContain('instruction_caption');
      expect(t?.compiledPrompt.toLowerCase()).toContain('image 1');
    }

    // Verify actual ComfyUI graphs submitted:
    // 1 BiRefNet cutout + 1 Isolate Pass rerender + 1 T2I control + 3 Qwen JSON ReferenceMultiLatent + 3 Edit ReferenceMultiLatent = 9 graphs
    expect(submittedGraphs).toHaveLength(9);
    const cutoutGraphs = submittedGraphs.filter((g) =>
      Object.values(g).some((n) => n.class_type === 'RMBG'),
    );
    const t2iGraphs = submittedGraphs.filter(
      (g) =>
        Object.values(g).some((n) => n.class_type === 'CLIPTextEncode') &&
        !Object.values(g).some((n) => n.class_type === 'ReferenceMultiLatent'),
    );
    const refGraphs = submittedGraphs.filter((g) =>
      Object.values(g).some((n) => n.class_type === 'ReferenceMultiLatent'),
    );
    expect(cutoutGraphs).toHaveLength(1);
    expect(t2iGraphs).toHaveLength(1);
    // 1 isolate plate + 3 qwen-json + 3 edit-instruction = 7 ReferenceMultiLatent graphs
    expect(refGraphs).toHaveLength(7);
    for (const rg of refGraphs) {
      expect(Object.values(rg).some((n) => n.class_type === 'Ideogram46Snapback')).toBe(false);
      expect(Object.values(rg).some((n) => n.class_type === 'EmptyFlux2LatentImage')).toBe(true);
      const refNode = Object.values(rg).find((n) => n.class_type === 'ReferenceMultiLatent');
      expect(refNode?.inputs['images.image0']).toBeDefined();
    }
    const qwenRemixRefGraphs = refGraphs.filter((g) => {
      const clipNode = Object.values(g).find((n) => n.class_type === 'CLIPTextEncode');
      const txt = String(clipNode?.inputs.text ?? '');
      return txt.includes('high_level_description') && txt.toLowerCase().includes('image 1');
    });
    expect(qwenRemixRefGraphs).toHaveLength(3);
  });

  it('batches explicitWorkItems retries in a single 5-wave VRAM pass with per-item job recovery', async () => {
    const { buildReferenceFidelitySuiteSpec } = await import(
      '../../src/state/reference-fidelity-eval-suite.js'
    );
    const { runReferenceFidelitySuite } = await import(
      '../../src/state/reference-fidelity-eval-runner.js'
    );

    const tinyPng = encodeRgbPng(2, 2, new Uint8Array(12).fill(140));
    const expandedT2i = JSON.stringify({
      high_level_description: 'Hero from image 1 at the beach.',
      style_description: {
        aesthetics: 'natural',
        lighting: 'daylight',
        photo: '50mm f/2.8',
        medium: 'photograph',
        color_palette: ['#112233', '#DDEEFF'],
      },
      compositional_deconstruction: {
        background: 'Beach shoreline.',
        elements: [{ type: 'obj', bbox: [100, 100, 900, 900], desc: 'Hero from image 1.' }],
      },
    });

    const events: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/ollama/expand-reference-prompt')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { referenceMode?: string };
        events.push(`expand:${body.referenceMode}`);
        return new Response(
          JSON.stringify({
            expandedPromptJson: expandedT2i,
            compactChars: expandedT2i.length,
            estimatedTokens: 60,
            targetElementId: 'el-1',
            targetElementIndex: 0,
            model: 'qwen4:latest',
            durationMs: 5,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/harvest/derive-reference')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode?: string };
        events.push(`derive:${body.mode}`);
        return new Response(
          JSON.stringify({
            cacheKey:
              body.mode === 'raw-bbox' ? 'aaaa00001111222233334444' : 'bbbb00001111222233334444',
            mode: body.mode,
            cropKey: 'k:v2',
            artifactUrl: `/api/evals/derived-cache/${body.mode}/rgb.png`,
            width: 2,
            height: 2,
            backdropHex: '#808080',
            cacheHit: true,
            durationMs: 2,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/evals/vram-handoff')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { target?: string };
        events.push(`handoff:${body.target}`);
        return new Response(JSON.stringify({ ok: true, skipped: false }), { status: 200 });
      }
      if (url.includes('/api/jobs/job_recovered_1/image.png')) {
        return new Response(new Uint8Array(tinyPng), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.includes('/api/jobs/job_recovered_1')) {
        events.push('recover:job_recovered_1');
        return new Response(
          JSON.stringify({ status: 'done', imageUrl: '/api/jobs/job_recovered_1/image.png' }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/generate')) {
        events.push('generate');
        return new Response(
          JSON.stringify({
            jobId: 'job_fresh_2',
            workflowKind: 'ReferenceMultiLatent',
            referenceImageCount: 1,
          }),
          { status: 202 },
        );
      }
      if (url.includes('/api/jobs/job_fresh_2')) {
        return new Response(JSON.stringify({ status: 'done', imageUrl: '/api/images/i2/file' }), {
          status: 200,
        });
      }
      if (url.includes('/api/images/') || url.includes('/api/evals/derived-cache/')) {
        return new Response(new Uint8Array(tinyPng), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.endsWith('/artifacts')) {
        return new Response(JSON.stringify({ persistedToDisk: true }), { status: 200 });
      }
      if (url.endsWith('/api/evals/reference-probe')) {
        events.push('probe');
        return new Response(
          JSON.stringify({
            available: true,
            model: 'd1-omni:2b',
            identityNoul: 0.9,
            backgroundBleedNoul: 0.05,
            framingBleedNoul: 0.05,
            sourceSwatches: [],
            targetSwatches: [],
            imagesSentToJudge: { identity: 2, wearerFaceBleed: 0, bleed: 1 },
            durationMs: 4,
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });

    const manifestCases = [
      {
        id: 'rf-batch-1',
        title: 'Batch Retry Case',
        fixtureId: 'fx-1',
        contentHash: 'hash_b1',
        entityKind: 'character' as const,
        entityLabel: 'hero',
        stratum: 'clean' as const,
        bbox: [0, 0, 900, 900] as [number, number, number, number],
        sourceSettingSummary: 'room',
        targetSettingSummary: 'beach',
        targetPrompt: '{}',
        targetBBox: [100, 100, 900, 900] as [number, number, number, number],
      },
    ];
    const suite = buildReferenceFidelitySuiteSpec(manifestCases);

    const batchRun = await runReferenceFidelitySuite({
      runId: 'run_batch_retry',
      explicitWorkItems: [
        {
          trialId: 'orig_trial_1',
          caseId: 'rf-batch-1',
          armId: 'raw-bbox-qwen',
          trialIndex: 1,
          seed: 7777,
          recoverRenderJobId: 'job_recovered_1',
        },
        {
          trialId: 'orig_trial_2',
          caseId: 'rf-batch-1',
          armId: 'rerender-isolate-qwen',
          trialIndex: 2,
          seed: 8888,
        },
      ],
      suites: [suite],
      allSuites: [suite],
      config: {
        presetId: 'smoke',
        trialsN: 1,
        targetK: 1,
        seedPolicy: 'canonical-bank',
        batchMode: 'vram-two-phase',
        megapixelTier: '1mp',
      },
      baselines: {},
      manifestCases,
      modelsStatus: null,
      fetchImpl: mockFetch as unknown as typeof fetch,
      callbacks: { onRunUpdated: () => undefined, onProgress: () => undefined },
    });

    // Single 5-wave pass: 1 ollama-unload, 1 comfy-free, both Qwen expansions before any render, both probes after comfy-free
    expect(events.filter((e) => e === 'handoff:ollama-unload')).toHaveLength(1);
    expect(events.filter((e) => e === 'handoff:comfy-free')).toHaveLength(1);
    expect(events.filter((e) => e === 'recover:job_recovered_1')).toHaveLength(1);
    expect(events.filter((e) => e === 'generate')).toHaveLength(1);
    expect(events.filter((e) => e === 'probe')).toHaveLength(2);
    expect(events.indexOf('handoff:ollama-unload')).toBeLessThan(events.indexOf('generate'));
    expect(events.indexOf('handoff:comfy-free')).toBeLessThan(events.indexOf('probe'));

    expect(batchRun.trials).toHaveLength(2);
    expect(batchRun.trials[0]?.id).toBe('orig_trial_1');
    expect(batchRun.trials[0]?.seed).toBe(7777);
    expect(batchRun.trials[0]?.trialIndex).toBe(1);
    expect(batchRun.trials[1]?.id).toBe('orig_trial_2');
    expect(batchRun.trials[1]?.seed).toBe(8888);
    expect(batchRun.trials[1]?.trialIndex).toBe(2);
  });

  it('purges pending ComfyUI queue items and interrupts running job when DELETE /api/evals/runs/:runId is called', async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), 'ideogram-eval-purge-'));
    try {
      let submittedCount = 0;
      const deletedPendingBatches: string[][] = [];
      let interruptCount = 0;

      const comfyFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/prompt') && init?.method === 'POST') {
          submittedCount += 1;
          const promptId = submittedCount === 1 ? 'prompt_running_1' : 'prompt_pending_1';
          return new Response(JSON.stringify({ prompt_id: promptId }), { status: 200 });
        }
        if (url.endsWith('/queue') && (!init?.method || init.method === 'GET')) {
          return new Response(
            JSON.stringify({
              queue_running: [[0, 'prompt_running_1']],
              queue_pending: [
                [1, 'prompt_pending_1'],
                [2, 'unrelated_other_run'],
              ],
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/queue') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body ?? '{}')) as { delete?: string[] };
          if (Array.isArray(body.delete)) {
            deletedPendingBatches.push(body.delete);
          }
          return new Response('{}', { status: 200 });
        }
        if (url.endsWith('/interrupt') && init?.method === 'POST') {
          interruptCount += 1;
          return new Response('{}', { status: 200 });
        }
        return new Response('{}', { status: 200 });
      };

      const handler = createIdeogramRequestHandler({
        localBackend: 'comfyui',
        evalsResultsDir: tmpDir,
        comfyUi: {
          baseUrl: 'http://127.0.0.1:8188',
          fetchImpl: comfyFetch,
        },
      });

      const validCaption = JSON.stringify({
        high_level_description: 'A quiet studio table with a ceramic mug in morning light.',
        style_description: {
          aesthetics: 'natural documentary',
          lighting: 'soft morning daylight',
          photo: '35mm lens at f/4',
          medium: 'photograph',
          color_palette: ['#D9C5B2', '#4A3F35'],
        },
        compositional_deconstruction: {
          background: 'Warm linen backdrop.',
          elements: [
            {
              type: 'obj',
              bbox: [200, 200, 700, 700],
              desc: 'Ceramic mug on a wooden table.',
            },
          ],
        },
      });

      for (const seed of [101, 102]) {
        const form = new FormData();
        form.set('operation', 'generate');
        form.set('model', 'ideogram-4.6-dev');
        form.set('seed', String(seed));
        form.set('width', '1024');
        form.set('height', '1024');
        form.set('steps', '28');
        form.set('wait', 'false');
        form.set('magic_prompt_present', '1');
        form.set('snapback_present', '1');
        form.set('eval_run_id', 'run_purge_test');
        form.set('prompt_json', validCaption);

        const genRes = await handler(
          new Request('http://localhost/api/generate', {
            method: 'POST',
            body: form,
          }),
        );
        expect(genRes.status).toBe(202);
      }

      const delRes = await handler(
        new Request('http://localhost/api/evals/runs/run_purge_test', {
          method: 'DELETE',
        }),
      );
      expect(delRes.status).toBe(200);
      const delJson = (await delRes.json()) as {
        deleted: boolean;
        purgedComfyPending: number;
        interruptedComfyRunning: boolean;
      };
      expect(delJson.deleted).toBe(true);
      expect(delJson.purgedComfyPending).toBe(1);
      expect(delJson.interruptedComfyRunning).toBe(true);
      expect(deletedPendingBatches).toEqual([['prompt_pending_1']]);
      expect(interruptCount).toBe(1);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
