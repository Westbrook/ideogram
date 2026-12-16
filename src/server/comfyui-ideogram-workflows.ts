/**
 * Programmatic ComfyUI API workflow graph compiler for `ideogram-ai/Ideogram-4.6-dev-Comfy`
 * (ComfyUI >= 0.48.0 official core nodes):
 *   - Graph A: Structured T2I JSON caption (verbatim, no Magic Prompt LoRA so bboxes & #RRGGBB survive)
 *   - Graph B: Multi-Reference Edit & Compose (`ReferenceMultiLatent` + optional `Ideogram46Snapback` + optional BBox mask)
 *   - Graph C: Vision-Aware Magic Prompt LoRA rewriter (`Ideogram46MagicPrompt` standalone)
 *
 * Also includes a zero-dependency pure-TypeScript PNG encoder (`rasterizeBBoxesToPngMask`)
 * to turn studio `[y_min, x_min, y_max, x_max]` bounding boxes into a valid 8-bit PNG mask
 * for `Ideogram46Snapback`.
 */
import { deflateSync } from 'node:zlib';
import type { IdeogramBBox, SnapbackConfig } from '../schema/ideogram-types.js';
import { DEFAULT_SNAPBACK_CONFIG } from '../schema/ideogram-types.js';

export type ComfyNodeLink = readonly [string, number];

export interface ComfyWorkflowNode {
  readonly class_type: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly _meta?: { readonly title: string };
}

export type ComfyWorkflowGraph = Readonly<Record<string, ComfyWorkflowNode>>;

export interface ComfyIdeogramModelPair {
  readonly diffusionModel: string;
  readonly textEncoder: string;
  readonly vae: string;
  readonly magicPromptLora: string;
}

export const DEFAULT_COMFY_IDEOGRAM_MODELS: ComfyIdeogramModelPair = Object.freeze({
  diffusionModel: 'ideogram_4.6_int8_convrot.safetensors',
  textEncoder: 'qwen3vl_8b_int8_convrot.safetensors',
  vae: 'flux2-vae.safetensors',
  magicPromptLora: 'qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors',
});

export const IDEOGRAM_4_6_SCHEDULER_DEFAULTS = Object.freeze({
  steps: 12,
  mu: 1.25,
  std: 2.25,
  alpha: 0.25,
  samplerName: 'euler',
});

export interface BuildIdeogramT2iWorkflowParams {
  readonly promptText: string;
  readonly width: number;
  readonly height: number;
  readonly steps?: number;
  readonly seed: number;
  readonly models?: Partial<ComfyIdeogramModelPair>;
  readonly useMagicPromptLora?: boolean;
  readonly filenamePrefix?: string;
}

export interface BuildIdeogramEditWorkflowParams {
  readonly promptText: string;
  readonly referenceImageNames: readonly string[];
  readonly width?: number;
  readonly height?: number;
  readonly steps?: number;
  readonly seed: number;
  readonly models?: Partial<ComfyIdeogramModelPair>;
  readonly useMagicPromptLora?: boolean;
  readonly snapback?: Partial<SnapbackConfig>;
  readonly maskImageName?: string | null;
  readonly keepSourceResolution?: boolean;
  readonly filenamePrefix?: string;
}

export interface BuildIdeogramMagicPromptWorkflowParams {
  readonly shortPrompt: string;
  readonly width: number;
  readonly height: number;
  readonly seed: number;
  readonly referenceImageNames?: readonly string[];
  readonly models?: Partial<ComfyIdeogramModelPair>;
  readonly temperature?: number;
  readonly topK?: number;
  readonly topP?: number;
  readonly maxLength?: number;
}

function resolveModels(overrides?: Partial<ComfyIdeogramModelPair>): ComfyIdeogramModelPair {
  return {
    diffusionModel:
      overrides?.diffusionModel?.trim() || DEFAULT_COMFY_IDEOGRAM_MODELS.diffusionModel,
    textEncoder: overrides?.textEncoder?.trim() || DEFAULT_COMFY_IDEOGRAM_MODELS.textEncoder,
    vae: overrides?.vae?.trim() || DEFAULT_COMFY_IDEOGRAM_MODELS.vae,
    magicPromptLora:
      overrides?.magicPromptLora?.trim() || DEFAULT_COMFY_IDEOGRAM_MODELS.magicPromptLora,
  };
}

function alignTo32(value: number): number {
  return Math.max(256, Math.min(4096, Math.round(value / 32) * 32));
}

/**
 * Graph A — Structured Text-to-Image (no reference images).
 * Sends studio-compiled JSON verbatim to `CLIPTextEncode` (no LoRA) by default so explicit
 * `bbox` coordinates and `#RRGGBB` palettes are never stripped by `Ideogram46MagicPrompt`.
 */
export function buildIdeogramT2iWorkflow(
  params: BuildIdeogramT2iWorkflowParams,
): ComfyWorkflowGraph {
  const models = resolveModels(params.models);
  const width = alignTo32(params.width);
  const height = alignTo32(params.height);
  const steps = Math.max(
    1,
    Math.min(48, Math.round(params.steps ?? IDEOGRAM_4_6_SCHEDULER_DEFAULTS.steps)),
  );
  const seed = Math.max(0, Math.floor(params.seed));
  const useMagicPrompt = Boolean(params.useMagicPromptLora);

  const graph: Record<string, ComfyWorkflowNode> = {
    '1': {
      class_type: 'UNETLoader',
      inputs: {
        unet_name: models.diffusionModel,
        weight_dtype: 'default',
      },
      _meta: { title: 'Load Ideogram 4.6 Diffusion Model' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: models.textEncoder,
        type: 'ideogram4',
        device: 'default',
      },
      _meta: { title: 'Load Qwen3-VL-8B Text Encoder' },
    },
    '3': {
      class_type: 'VAELoader',
      inputs: {
        vae_name: models.vae,
      },
      _meta: { title: 'Load FLUX.2 VAE' },
    },
  };

  let textSource: string | ComfyNodeLink = params.promptText;

  if (useMagicPrompt) {
    graph['4'] = {
      class_type: 'LoraLoader',
      inputs: {
        model: ['1', 0],
        clip: ['2', 0],
        lora_name: models.magicPromptLora,
        strength_model: 0,
        strength_clip: 1,
      },
      _meta: { title: 'Magic Prompt LoRA (Text Encoder Only)' },
    };
    graph['5'] = {
      class_type: 'PrimitiveInt',
      inputs: { value: width },
      _meta: { title: 'Width' },
    };
    graph['6'] = {
      class_type: 'PrimitiveInt',
      inputs: { value: height },
      _meta: { title: 'Height' },
    };
    graph['7'] = {
      class_type: 'Ideogram46MagicPrompt',
      inputs: {
        clip: ['4', 1],
        prompt: params.promptText,
        width: ['5', 0],
        height: ['6', 0],
        seed,
        max_length: 8192,
        temperature: 0.7,
        top_k: 20,
        top_p: 0.8,
      },
      _meta: { title: 'Ideogram 4.6 Magic Prompt' },
    };
    textSource = ['7', 0];
  }

  graph['9'] = {
    class_type: 'CLIPTextEncode',
    inputs: {
      text: textSource,
      clip: ['2', 0],
    },
    _meta: { title: 'CLIP Text Encode (No LoRA)' },
  };
  graph['10'] = {
    class_type: 'KSamplerSelect',
    inputs: {
      sampler_name: IDEOGRAM_4_6_SCHEDULER_DEFAULTS.samplerName,
    },
    _meta: { title: 'Euler Sampler' },
  };
  graph['11'] = {
    class_type: 'RandomNoise',
    inputs: {
      noise_seed: seed,
    },
    _meta: { title: 'Random Noise' },
  };
  graph['12'] = {
    class_type: 'BasicGuider',
    inputs: {
      model: ['1', 0],
      conditioning: ['9', 0],
    },
    _meta: { title: 'Basic Guider (No CFG)' },
  };
  graph['15'] = {
    class_type: 'Ideogram4Scheduler',
    inputs: {
      steps,
      width,
      height,
      mu: IDEOGRAM_4_6_SCHEDULER_DEFAULTS.mu,
      std: IDEOGRAM_4_6_SCHEDULER_DEFAULTS.std,
      alpha: IDEOGRAM_4_6_SCHEDULER_DEFAULTS.alpha,
    },
    _meta: { title: 'Ideogram 4.6 Scheduler' },
  };
  graph['17'] = {
    class_type: 'EmptyFlux2LatentImage',
    inputs: {
      width,
      height,
      batch_size: 1,
    },
    _meta: { title: 'Empty FLUX.2 Latent' },
  };
  graph['13'] = {
    class_type: 'SamplerCustomAdvanced',
    inputs: {
      noise: ['11', 0],
      guider: ['12', 0],
      sampler: ['10', 0],
      sigmas: ['15', 0],
      latent_image: ['17', 0],
    },
    _meta: { title: 'Sampler Custom Advanced' },
  };
  graph['14'] = {
    class_type: 'VAEDecode',
    inputs: {
      samples: ['13', 0],
      vae: ['3', 0],
    },
    _meta: { title: 'VAE Decode' },
  };
  graph['18'] = {
    class_type: 'SaveImage',
    inputs: {
      images: ['14', 0],
      filename_prefix: params.filenamePrefix ?? 'ideogram_4_6_t2i',
    },
    _meta: { title: 'Save Image' },
  };

  return graph;
}

/**
 * Graph B — Multi-Reference Image Edit & Compose (`1..N` reference images).
 * Wires every reference image into `ResizeImageMaskNode(multiple=32)` → `ReferenceMultiLatent`
 * (with FLUX.2 VAE connected), optionally runs vision-aware `Ideogram46MagicPrompt`, and
 * optionally runs `Ideogram46Snapback` (+ optional BBox/uploaded mask) against `image 1`.
 */
export function buildIdeogramEditWorkflow(
  params: BuildIdeogramEditWorkflowParams,
): ComfyWorkflowGraph {
  if (params.referenceImageNames.length === 0) {
    return buildIdeogramT2iWorkflow({
      promptText: params.promptText,
      width: params.width ?? 1024,
      height: params.height ?? 1024,
      steps: params.steps,
      seed: params.seed,
      models: params.models,
      useMagicPromptLora: params.useMagicPromptLora,
      filenamePrefix: params.filenamePrefix,
    });
  }

  const models = resolveModels(params.models);
  const steps = Math.max(
    1,
    Math.min(48, Math.round(params.steps ?? IDEOGRAM_4_6_SCHEDULER_DEFAULTS.steps)),
  );
  const seed = Math.max(0, Math.floor(params.seed));
  const useMagicPrompt = Boolean(params.useMagicPromptLora);
  const snapback: SnapbackConfig = {
    ...DEFAULT_SNAPBACK_CONFIG,
    ...(params.snapback ?? {}),
  };
  const keepSourceRes = params.keepSourceResolution ?? snapback.enabled;

  const graph: Record<string, ComfyWorkflowNode> = {
    '1': {
      class_type: 'UNETLoader',
      inputs: {
        unet_name: models.diffusionModel,
        weight_dtype: 'default',
      },
      _meta: { title: 'Load Ideogram 4.6 Diffusion Model' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: models.textEncoder,
        type: 'ideogram4',
        device: 'default',
      },
      _meta: { title: 'Load Qwen3-VL-8B Text Encoder' },
    },
    '3': {
      class_type: 'VAELoader',
      inputs: {
        vae_name: models.vae,
      },
      _meta: { title: 'Load FLUX.2 VAE' },
    },
  };

  // Load & 32px-align every reference image in positional order (image 1..N)
  const rawImageLinks: ComfyNodeLink[] = [];
  const resizedImageLinks: ComfyNodeLink[] = [];

  params.referenceImageNames.forEach((filename, index) => {
    const loadId = String(100 + index * 2);
    const resizeId = String(101 + index * 2);
    graph[loadId] = {
      class_type: 'LoadImage',
      inputs: {
        image: filename,
        upload: 'image',
      },
      _meta: { title: `Load Reference Image ${index + 1}` },
    };
    graph[resizeId] = {
      class_type: 'ResizeImageMaskNode',
      inputs: {
        input: [loadId, 0],
        resize_type: 'stretch to multiple',
        'resize_type.multiple': 32,
        scale_method: 'lanczos',
      },
      _meta: { title: `Align Image ${index + 1} to 32px` },
    };
    rawImageLinks.push([loadId, 0]);
    resizedImageLinks.push([resizeId, 0]);
  });

  // Read target dimensions from image 1 (aligned) when keeping source resolution
  const primaryRawLink = rawImageLinks[0]!;
  const primaryResizedLink = resizedImageLinks[0]!;
  graph['60'] = {
    class_type: 'GetImageSize',
    inputs: {
      image: primaryResizedLink,
    },
    _meta: { title: 'Get Image 1 Dimensions' },
  };

  const explicitWidth = params.width ? alignTo32(params.width) : null;
  const explicitHeight = params.height ? alignTo32(params.height) : null;
  const widthInput: number | ComfyNodeLink =
    keepSourceRes || explicitWidth === null ? ['60', 0] : explicitWidth;
  const heightInput: number | ComfyNodeLink =
    keepSourceRes || explicitHeight === null ? ['60', 1] : explicitHeight;

  let textSource: string | ComfyNodeLink = params.promptText;
  if (useMagicPrompt) {
    graph['4'] = {
      class_type: 'LoraLoader',
      inputs: {
        model: ['1', 0],
        clip: ['2', 0],
        lora_name: models.magicPromptLora,
        strength_model: 0,
        strength_clip: 1,
      },
      _meta: { title: 'Magic Prompt LoRA (Text Encoder Only)' },
    };
    const magicInputs: Record<string, unknown> = {
      clip: ['4', 1],
      prompt: params.promptText,
      width: widthInput,
      height: heightInput,
      seed,
      max_length: 8192,
      temperature: 0.7,
      top_k: 20,
      top_p: 0.8,
    };
    rawImageLinks.forEach((link, idx) => {
      magicInputs[`images.image${idx + 1}`] = link;
    });
    graph['7'] = {
      class_type: 'Ideogram46MagicPrompt',
      inputs: magicInputs,
      _meta: { title: 'Ideogram 4.6 Magic Prompt (Vision Edit)' },
    };
    textSource = ['7', 0];
  }

  graph['9'] = {
    class_type: 'CLIPTextEncode',
    inputs: {
      text: textSource,
      clip: ['2', 0],
    },
    _meta: { title: 'CLIP Text Encode (No LoRA)' },
  };

  // ReferenceMultiLatent requires VAE wired so references are encoded into latent tokens
  const refLatentInputs: Record<string, unknown> = {
    positive: ['9', 0],
    vae: ['3', 0],
    resolution: 'keep resolution',
  };
  resizedImageLinks.forEach((link, idx) => {
    refLatentInputs[`images.image${idx}`] = link;
  });
  graph['59'] = {
    class_type: 'ReferenceMultiLatent',
    inputs: refLatentInputs,
    _meta: { title: 'Set Reference Multi Latent' },
  };

  let latentLink: ComfyNodeLink = ['59', 2];
  if (!keepSourceRes && explicitWidth !== null && explicitHeight !== null) {
    graph['17'] = {
      class_type: 'EmptyFlux2LatentImage',
      inputs: {
        width: explicitWidth,
        height: explicitHeight,
        batch_size: 1,
      },
      _meta: { title: 'Custom Output Latent' },
    };
    latentLink = ['17', 0];
  }

  graph['10'] = {
    class_type: 'KSamplerSelect',
    inputs: {
      sampler_name: IDEOGRAM_4_6_SCHEDULER_DEFAULTS.samplerName,
    },
    _meta: { title: 'Euler Sampler' },
  };
  graph['11'] = {
    class_type: 'RandomNoise',
    inputs: {
      noise_seed: seed,
    },
    _meta: { title: 'Random Noise' },
  };
  graph['12'] = {
    class_type: 'BasicGuider',
    inputs: {
      model: ['1', 0],
      conditioning: ['59', 0],
    },
    _meta: { title: 'Basic Guider (No CFG)' },
  };
  graph['15'] = {
    class_type: 'Ideogram4Scheduler',
    inputs: {
      steps,
      width: widthInput,
      height: heightInput,
      mu: IDEOGRAM_4_6_SCHEDULER_DEFAULTS.mu,
      std: IDEOGRAM_4_6_SCHEDULER_DEFAULTS.std,
      alpha: IDEOGRAM_4_6_SCHEDULER_DEFAULTS.alpha,
    },
    _meta: { title: 'Ideogram 4.6 Scheduler' },
  };
  graph['13'] = {
    class_type: 'SamplerCustomAdvanced',
    inputs: {
      noise: ['11', 0],
      guider: ['12', 0],
      sampler: ['10', 0],
      sigmas: ['15', 0],
      latent_image: latentLink,
    },
    _meta: { title: 'Sampler Custom Advanced' },
  };
  graph['14'] = {
    class_type: 'VAEDecode',
    inputs: {
      samples: ['13', 0],
      vae: ['3', 0],
    },
    _meta: { title: 'VAE Decode' },
  };

  let finalImageLink: ComfyNodeLink = ['14', 0];

  if (snapback.enabled) {
    const snapbackInputs: Record<string, unknown> = {
      image: ['14', 0],
      reference: primaryRawLink,
      change_threshold: snapback.changeThreshold,
      blur: snapback.blur,
      feather: snapback.feather,
      shade_match: snapback.shadeMatch,
    };

    if (params.maskImageName) {
      graph['62'] = {
        class_type: 'LoadImage',
        inputs: {
          image: params.maskImageName,
          upload: 'image',
        },
        _meta: { title: 'Load Snapback Region Mask' },
      };
      graph['63'] = {
        class_type: 'ImageToMask',
        inputs: {
          image: ['62', 0],
          channel: 'red',
        },
        _meta: { title: 'Convert Mask Image to MASK' },
      };
      snapbackInputs.mask = ['63', 0];
    }

    graph['61'] = {
      class_type: 'Ideogram46Snapback',
      inputs: snapbackInputs,
      _meta: { title: 'Ideogram 4.6 Snapback' },
    };
    finalImageLink = ['61', 0];
  }

  graph['18'] = {
    class_type: 'SaveImage',
    inputs: {
      images: finalImageLink,
      filename_prefix: params.filenamePrefix ?? 'ideogram_4_6_edit',
    },
    _meta: { title: 'Save Image' },
  };

  return graph;
}

/**
 * Graph C — Vision-Aware Magic Prompt LoRA Rewriter Only (no diffusion steps).
 * Expands a short prompt into a structured T2I JSON caption or, when reference images
 * are connected, visually inspects them to produce an `instruction_caption`.
 */
export function buildIdeogramMagicPromptWorkflow(
  params: BuildIdeogramMagicPromptWorkflowParams,
): ComfyWorkflowGraph {
  const models = resolveModels(params.models);
  const width = alignTo32(params.width);
  const height = alignTo32(params.height);
  const seed = Math.max(0, Math.floor(params.seed));
  const refs = params.referenceImageNames ?? [];

  const graph: Record<string, ComfyWorkflowNode> = {
    '1': {
      class_type: 'UNETLoader',
      inputs: {
        unet_name: models.diffusionModel,
        weight_dtype: 'default',
      },
      _meta: { title: 'Load Diffusion Model (for LoraLoader)' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: models.textEncoder,
        type: 'ideogram4',
        device: 'default',
      },
      _meta: { title: 'Load Qwen3-VL-8B Text Encoder' },
    },
    '4': {
      class_type: 'LoraLoader',
      inputs: {
        model: ['1', 0],
        clip: ['2', 0],
        lora_name: models.magicPromptLora,
        strength_model: 0,
        strength_clip: 1,
      },
      _meta: { title: 'Magic Prompt LoRA' },
    },
    '5': {
      class_type: 'PrimitiveInt',
      inputs: { value: width },
      _meta: { title: 'Width' },
    },
    '6': {
      class_type: 'PrimitiveInt',
      inputs: { value: height },
      _meta: { title: 'Height' },
    },
  };

  const magicInputs: Record<string, unknown> = {
    clip: ['4', 1],
    prompt: params.shortPrompt,
    width: ['5', 0],
    height: ['6', 0],
    seed,
    max_length: params.maxLength ?? 4096,
    temperature: params.temperature ?? 0.7,
    top_k: params.topK ?? 20,
    top_p: params.topP ?? 0.8,
  };

  refs.forEach((filename, index) => {
    const loadId = String(100 + index);
    graph[loadId] = {
      class_type: 'LoadImage',
      inputs: {
        image: filename,
        upload: 'image',
      },
      _meta: { title: `Load Reference Image ${index + 1}` },
    };
    magicInputs[`images.image${index + 1}`] = [loadId, 0];
  });

  graph['7'] = {
    class_type: 'Ideogram46MagicPrompt',
    inputs: magicInputs,
    _meta: { title: 'Ideogram 4.6 Magic Prompt' },
  };
  graph['52'] = {
    class_type: 'PreviewAny',
    inputs: {
      source: ['7', 0],
    },
    _meta: { title: 'Return Caption Text' },
  };

  return graph;
}

// ---------------------------------------------------------------------------
// Zero-dependency PNG mask encoder for `[y_min, x_min, y_max, x_max]` bboxes
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = (CRC32_TABLE[(c ^ bytes[i]!) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
}

/**
 * Encodes an 8-bit RGB PNG buffer from raw `width * height * 3` bytes.
 */
export function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const stride = width * 3;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // filter type None
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const compressed = deflateSync(raw);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const total = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let offset = 0;
  total.set(signature, offset);
  offset += signature.length;
  total.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  total.set(idatChunk, offset);
  offset += idatChunk.length;
  total.set(iendChunk, offset);
  return total;
}

/**
 * Rasterizes normalized `[y_min, x_min, y_max, x_max]` (0..1000) studio bounding boxes
 * into a white-on-black RGB PNG mask for `Ideogram46Snapback`. White pixels (`255`)
 * mark editable regions; black pixels (`0`) are restored verbatim from `image 1`.
 */
export function rasterizeBBoxesToPngMask(
  bboxes: readonly IdeogramBBox[],
  width: number,
  height: number,
  paddingPx = 12,
): Uint8Array {
  const safeW = Math.max(16, Math.min(4096, Math.round(width)));
  const safeH = Math.max(16, Math.min(4096, Math.round(height)));
  const rgb = new Uint8Array(safeW * safeH * 3); // initialized to 0 (black = preserve)

  for (const [yMin, xMin, yMax, xMax] of bboxes) {
    const px0 = Math.max(0, Math.floor((xMin / 1000) * safeW) - paddingPx);
    const py0 = Math.max(0, Math.floor((yMin / 1000) * safeH) - paddingPx);
    const px1 = Math.min(safeW, Math.ceil((xMax / 1000) * safeW) + paddingPx);
    const py1 = Math.min(safeH, Math.ceil((yMax / 1000) * safeH) + paddingPx);

    for (let y = py0; y < py1; y += 1) {
      let idx = (y * safeW + px0) * 3;
      for (let x = px0; x < px1; x += 1) {
        rgb[idx] = 255;
        rgb[idx + 1] = 255;
        rgb[idx + 2] = 255;
        idx += 3;
      }
    }
  }

  return encodeRgbPng(safeW, safeH, rgb);
}
