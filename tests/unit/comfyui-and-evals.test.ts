import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ComfyUiClient,
  decodeComfyImageId,
  encodeComfyImageId,
  extractComfyExecutionError,
} from '../../src/server/comfyui-client.js';
import {
  buildIdeogramEditWorkflow,
  buildIdeogramMagicPromptWorkflow,
  buildIdeogramT2iWorkflow,
  encodeRgbPng,
  rasterizeBBoxesToPngMask,
} from '../../src/server/comfyui-ideogram-workflows.js';
import { auditRenderedPng, decodePngToRgb } from '../../src/server/eval-image-auditor.js';
import { EvalResultsStorage } from '../../src/server/eval-results-storage.js';
import {
  computePassAtK,
  computePassPowK,
  type EvalRunRecord,
  type EvalTrialRecord,
  SEEDED_EVAL_SUITES,
  summarizeEvalTrials,
} from '../../src/state/eval-metrics.js';

describe('ComfyUI Ideogram-4.6-dev-Comfy workflow compiler & client', () => {
  it('compiles Graph A (T2I verbatim JSON, no Magic Prompt LoRA, Ideogram4Scheduler defaults)', () => {
    const graph = buildIdeogramT2iWorkflow({
      promptText: '{"high_level_description":"test"}',
      width: 1184,
      height: 1760,
      steps: 12,
      seed: 4208,
    });
    expect(graph['1']?.class_type).toBe('UNETLoader');
    expect(graph['2']?.class_type).toBe('CLIPLoader');
    expect(graph['2']?.inputs.type).toBe('ideogram4');
    expect(graph['4']).toBeUndefined(); // No LoRA when sending verbatim JSON
    expect(graph['9']?.class_type).toBe('CLIPTextEncode');
    expect(graph['9']?.inputs.text).toBe('{"high_level_description":"test"}');
    expect(graph['15']?.class_type).toBe('Ideogram4Scheduler');
    expect(graph['15']?.inputs.mu).toBe(1.25);
    expect(graph['15']?.inputs.std).toBe(2.25);
    expect(graph['15']?.inputs.alpha).toBe(0.25);
    expect(graph['18']?.class_type).toBe('SaveImage');
  });

  it('compiles Graph B (Multi-Ref ReferenceMultiLatent + Ideogram46Snapback + BBox Mask)', () => {
    const graph = buildIdeogramEditWorkflow({
      promptText: '{"instruction_caption":{"high_level_instruction":"Edit image 1 with image 2"}}',
      referenceImageNames: ['base_frame.png', 'mug_ref.png'],
      seed: 1104,
      snapback: { enabled: true, changeThreshold: 15, blur: 8, feather: 60, shadeMatch: true },
      maskImageName: 'bbox_mask.png',
    });
    expect(graph['59']?.class_type).toBe('ReferenceMultiLatent');
    expect(graph['59']?.inputs.vae).toEqual(['3', 0]);
    expect(graph['59']?.inputs['images.image0']).toBeDefined();
    expect(graph['59']?.inputs['images.image1']).toBeDefined();
    expect(graph['61']?.class_type).toBe('Ideogram46Snapback');
    expect(graph['61']?.inputs.mask).toEqual(['63', 0]);
    expect(graph['61']?.inputs.change_threshold).toBe(15);
    expect(graph['61']?.inputs.shade_match).toBe(true);
    expect(graph['18']?.inputs.images).toEqual(['61', 0]);
  });

  it('compiles Graph C (Vision-aware Ideogram46MagicPrompt LoRA rewriter)', () => {
    const graph = buildIdeogramMagicPromptWorkflow({
      shortPrompt: 'Replace the coat with forest green wool',
      width: 1024,
      height: 1024,
      seed: 7,
      referenceImageNames: ['portrait.png'],
    });
    expect(graph['4']?.class_type).toBe('LoraLoader');
    expect(graph['4']?.inputs.strength_model).toBe(0);
    expect(graph['4']?.inputs.strength_clip).toBe(1);
    expect(graph['7']?.class_type).toBe('Ideogram46MagicPrompt');
    expect(graph['7']?.inputs['images.image1']).toEqual(['100', 0]);
    expect(graph['52']?.class_type).toBe('PreviewAny');
  });

  it('encodes/decodes ComfyUI imageIds and executes mock ComfyUiClient round-trip', async () => {
    const encoded = encodeComfyImageId({
      filename: 'ideogram_4_6_edit_00001_.png',
      subfolder: 'evals',
      type: 'output',
    });
    expect(decodeComfyImageId(encoded)).toEqual({
      filename: 'ideogram_4_6_edit_00001_.png',
      subfolder: 'evals',
      type: 'output',
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/system_stats')) {
        return new Response(JSON.stringify({ system: { comfyui_version: '0.48.0' } }), {
          status: 200,
        });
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
            VAELoader: { input: { required: { vae_name: [['flux2-vae.safetensors']] } } },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/LoraLoader')) {
        return new Response(
          JSON.stringify({
            LoraLoader: {
              input: {
                required: {
                  lora_name: [['qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors']],
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/')) {
        const node = url.split('/object_info/')[1] ?? 'Node';
        return new Response(JSON.stringify({ [node]: { input: { required: {} } } }), {
          status: 200,
        });
      }
      if (url.endsWith('/prompt')) {
        return new Response(JSON.stringify({ prompt_id: 'comfy_prompt_123' }), { status: 200 });
      }
      if (url.includes('/history/comfy_prompt_123')) {
        return new Response(
          JSON.stringify({
            comfy_prompt_123: {
              status: { status_str: 'success', completed: true },
              outputs: {
                '18': { images: [{ filename: 'out_001.png', subfolder: '', type: 'output' }] },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const client = new ComfyUiClient({ baseUrl: 'http://127.0.0.1:8188', fetchImpl: mockFetch });
    const status = await client.listModels(2000);
    expect(status.reachable).toBe(true);
    expect(status.activeBackend).toBe('comfyui');
    expect(status.recommendedModel).toBe('ideogram_4.6_int8_convrot.safetensors');
    expect(status.comfyUi?.hasSnapbackNode).toBe(true);
    expect(status.comfyUi?.hasReferenceMultiLatent).toBe(true);

    const submitted = await client.submitGenerateJob({
      model: 'ideogram_4.6_int8_convrot.safetensors',
      compactPrompt: '{"high_level_description":"test"}',
      width: 1024,
      height: 1024,
      steps: 12,
      seed: 1104,
    });
    expect(submitted.jobId).toBe('comfy_prompt_123');

    const jobStatus = await client.getJobStatus('comfy_prompt_123');
    expect(jobStatus.status).toBe('done');
    expect(jobStatus.imageId).toBeTruthy();
  });

  it('auto-resolves installed bf16 checkpoints and unpacks ComfyUI execution_error details', async () => {
    const errMsg = extractComfyExecutionError(
      [
        ['execution_start', { prompt_id: 'p1' }],
        [
          'execution_error',
          {
            node_id: '15',
            node_type: 'Ideogram4Scheduler',
            exception_type: 'RuntimeError',
            exception_message: 'CUDA out of memory',
          },
        ],
      ],
      'fallback',
    );
    expect(errMsg).toBe(
      'ComfyUI Ideogram4Scheduler (#15) failed — RuntimeError: CUDA out of memory',
    );

    const bf16Fetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/system_stats')) {
        return new Response(JSON.stringify({ system: { comfyui_version: '0.48.0' } }), {
          status: 200,
        });
      }
      if (url.includes('/object_info/UNETLoader')) {
        return new Response(
          JSON.stringify({
            UNETLoader: { input: { required: { unet_name: [['ideogram_4.6_bf16.safetensors']] } } },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/CLIPLoader')) {
        return new Response(
          JSON.stringify({
            CLIPLoader: { input: { required: { clip_name: [['qwen3vl_8b_bf16.safetensors']] } } },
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
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const client = new ComfyUiClient({ baseUrl: 'http://127.0.0.1:8188', fetchImpl: bf16Fetch });
    const pair = await client.resolveInstalledModelPair('ideogram-4.6-dev-fp8');
    expect(pair.diffusionModel).toBe('ideogram_4.6_bf16.safetensors');
    expect(pair.textEncoder).toBe('qwen3vl_8b_bf16.safetensors');
    expect(pair.vae).toBe('flux2-vae.safetensors');
  });
});

describe('Evals pass@k / pass^k metrics, PNG pixel auditor, and evals-results/ disk storage', () => {
  it('computes exact unbiased pass@k and pass^k reliability values', () => {
    expect(computePassAtK(5, 4, 3)).toBeCloseTo(1, 5);
    expect(computePassPowK(5, 4, 3)).toBeCloseTo(0.512, 5);
    expect(computePassAtK(3, 1, 1)).toBeCloseTo(1 / 3, 5);
    expect(computePassAtK(3, 1, 2)).toBeCloseTo(2 / 3, 5);
    expect(computePassPowK(3, 3, 3)).toBe(1);
    expect(computePassAtK(3, 0, 3)).toBe(0);
  });

  it('rasterizes BBox PNG masks and audits palette hits & outside-bbox Snapback PSNR', () => {
    const maskPng = rasterizeBBoxesToPngMask([[250, 250, 750, 750]], 32, 32, 0);
    const decoded = decodePngToRgb(maskPng);
    expect(decoded.width).toBe(32);
    expect(decoded.height).toBe(32);

    // Center pixel inside [250..750] should be white (255), corner pixel black (0)
    const cornerIdx = 0;
    const centerIdx = (16 * 32 + 16) * 3;
    expect(decoded.rgb[cornerIdx]).toBe(0);
    expect(decoded.rgb[centerIdx]).toBe(255);

    // Create before/after images identical outside [250,250,750,750] and changed inside
    const beforeRgb = new Uint8Array(32 * 32 * 3);
    beforeRgb.fill(20); // dark shadow #141414
    const afterRgb = new Uint8Array(beforeRgb);
    for (let y = 8; y < 24; y += 1) {
      for (let x = 8; x < 24; x += 1) {
        const idx = (y * 32 + x) * 3;
        afterRgb[idx] = 214; // #D6402C tomato red
        afterRgb[idx + 1] = 64;
        afterRgb[idx + 2] = 44;
      }
    }
    const beforePng = encodeRgbPng(32, 32, beforeRgb);
    const afterPng = encodeRgbPng(32, 32, afterRgb);

    const audit = auditRenderedPng({
      pngBytes: afterPng,
      beforePngBytes: beforePng,
      globalPalette: ['#141414', '#D6402C'],
      bboxes: [{ bbox: [250, 250, 750, 750], colorPalette: ['#D6402C'] }],
      editedBBoxes: [[250, 250, 750, 750]],
    });

    expect(audit.globalPaletteHitPct).toBe(100);
    expect(audit.perBBoxHitPct[0]).toBe(100);
    expect(audit.outsideBBoxPsnrDb).toBe(99.9);
    expect(audit.outsideBBoxMeanAbsDiff).toBe(0);
    expect(audit.insideBBoxMeanAbsDiff).toBeGreaterThan(50);
  });

  it('declares winners and losers in shootouts and persists runs/baselines to evals-results/', async () => {
    const trials: EvalTrialRecord[] = [
      {
        id: 't1',
        runId: 'run_test',
        suiteId: 'norm-remove-element',
        caseId: 'remove-dripper-cone',
        strategyId: 'raw-array-delete',
        trialIndex: 0,
        seed: 1104,
        stimulus: 'compiler-edit',
        status: 'failed',
        schemaValid: true,
        coherencyConflictCount: 2,
        compactChars: 900,
        estimatedTokens: 270,
        durationMs: 5,
        cacheHit: false,
        compositeScore: 45,
        compiledPrompt: '{}',
        completedAt: new Date().toISOString(),
      },
      {
        id: 't2',
        runId: 'run_test',
        suiteId: 'norm-remove-element',
        caseId: 'remove-dripper-cone',
        strategyId: 'comfy-snapback-remove',
        trialIndex: 0,
        seed: 1104,
        stimulus: 'compiler-edit',
        status: 'passed',
        schemaValid: true,
        coherencyConflictCount: 0,
        compactChars: 920,
        estimatedTokens: 278,
        durationMs: 5,
        cacheHit: false,
        compositeScore: 96,
        compiledPrompt: '{}',
        completedAt: new Date().toISOString(),
      },
    ];

    const summaries = summarizeEvalTrials(trials, 1, SEEDED_EVAL_SUITES);
    const winner = summaries.find((s) => s.strategyId === 'comfy-snapback-remove');
    const loser = summaries.find((s) => s.strategyId === 'raw-array-delete');
    expect(winner?.verdict).toBe('winner');
    expect(loser?.verdict).toBe('loser');

    const tempRoot = await mkdtemp(join(tmpdir(), 'ideogram-evals-test-'));
    try {
      const storage = new EvalResultsStorage(tempRoot);
      const run: EvalRunRecord = {
        runId: 'run_test',
        startedAt: '2026-12-16T15:00:00.000Z',
        completedAt: '2026-12-16T15:00:05.000Z',
        status: 'completed',
        suiteIds: ['norm-remove-element'],
        config: {
          presetId: 'smoke',
          trialsN: 1,
          targetK: 1,
          seedPolicy: 'canonical-bank',
          batchMode: 'preflight-only',
          megapixelTier: '1mp',
        },
        modelLabel: 'ideogram_4.6_int8_convrot.safetensors',
        trials,
        summaries,
      };
      const saved = await storage.saveRun(run);
      expect(saved.persistedToDisk).toBe(true);

      await storage.saveBaseline({
        suiteId: 'norm-remove-element',
        pinnedAt: new Date().toISOString(),
        sourceRunId: 'run_test',
        strategyPassPowK: { 'remove-dripper-cone::comfy-snapback-remove': 1 },
        strategyComposite: { 'remove-dripper-cone::comfy-snapback-remove': 96 },
      });

      const listed = await storage.listRuns();
      expect(listed.runs.length).toBe(1);
      expect(listed.runs[0]?.runId).toBe('run_test');
      expect(listed.baselines['norm-remove-element']?.sourceRunId).toBe('run_test');
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('fails fast in runMagicPrompt when ComfyUI succeeds without text output in node 52 or 7', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/object_info/UNETLoader')) {
        return new Response(
          JSON.stringify({
            UNETLoader: {
              input: { required: { unet_name: [['ideogram_4.6_bf16.safetensors']] } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/object_info/CLIPLoader')) {
        return new Response(
          JSON.stringify({
            CLIPLoader: {
              input: { required: { clip_name: [['qwen3vl_8b_bf16.safetensors']] } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/object_info/VAELoader')) {
        return new Response(
          JSON.stringify({
            VAELoader: { input: { required: { vae_name: [['flux2-vae.safetensors']] } } },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/object_info/LoraLoader')) {
        return new Response(
          JSON.stringify({
            LoraLoader: {
              input: {
                required: {
                  lora_name: [['qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors']],
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/object_info/')) {
        const node = url.split('/object_info/')[1] ?? 'Node';
        return new Response(JSON.stringify({ [node]: { input: { required: {} } } }), {
          status: 200,
        });
      }
      if (url.endsWith('/prompt')) {
        return new Response(JSON.stringify({ prompt_id: 'mp_empty_123' }), { status: 200 });
      }
      if (url.includes('/history/mp_empty_123')) {
        return new Response(
          JSON.stringify({
            mp_empty_123: {
              status: { status_str: 'success', completed: true },
              outputs: { '18': { images: [] } },
            },
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const client = new ComfyUiClient({
      baseUrl: 'http://127.0.0.1:8188',
      fetchImpl: mockFetch,
      pollIntervalMs: 5,
    });
    await expect(
      client.runMagicPrompt({
        shortPrompt: 'Describe image',
        width: 1024,
        height: 768,
        timeoutMs: 2_000,
      }),
    ).rejects.toThrow('succeeded without text output in node 52 or 7 (output keys: 18)');
  });
});
