/**
 * ComfyUI BiRefNet background-removal adapter registry and workflow compiler.
 *
 * Probes `/object_info/{className}` against an ordered adapter table (honoring
 * optional `COMFYUI_BIREFNET_NODE` and `COMFYUI_BIREFNET_MODEL` overrides) and
 * emits deterministic workflows with an explicit `SaveImage` `outputNodeId`.
 */
import type { ComfyWorkflowGraph } from './comfyui-ideogram-workflows.js';

export type ComfyNodeInfo = Readonly<Record<string, unknown>>;
export type FetchComfyNodeInfo = (nodeClass: string) => Promise<ComfyNodeInfo | null>;

export interface BiRefNetEnvOverrides {
  readonly nodeOverride?: string | null;
  readonly modelOverride?: string | null;
}

export interface BiRefNetCapabilityProbe {
  readonly hasBiRefNetNode: boolean;
  readonly adapterId: string | null;
  readonly nodeClass: string | null;
  readonly modelName: string | null;
  readonly diagnostic: string | null;
}

export interface BuildBiRefNetWorkflowParams {
  readonly imageName: string;
  readonly adapterId: string;
  readonly nodeClass: string;
  readonly modelName?: string | null;
  readonly filenamePrefix?: string;
  readonly nodeInfo?: ComfyNodeInfo | null;
}

export interface BiRefNetWorkflowResult {
  readonly graph: ComfyWorkflowGraph;
  readonly outputNodeId: string;
}

interface BiRefNetAdapter {
  readonly id: string;
  readonly candidateClasses: readonly string[];
  matchNode(
    nodeClass: string,
    nodeInfo: ComfyNodeInfo,
    modelOverride: string | null,
    fetchNodeInfo?: FetchComfyNodeInfo,
  ):
    | { readonly matched: boolean; readonly modelName: string | null; readonly reason?: string }
    | Promise<{
        readonly matched: boolean;
        readonly modelName: string | null;
        readonly reason?: string;
      }>;
  buildWorkflow(params: BuildBiRefNetWorkflowParams): BiRefNetWorkflowResult;
}

const COMFY_CORE_LOADER_CLASS = 'LoadBackgroundRemovalModel';
const COMFY_CORE_REMOVE_CLASS = 'RemoveBackground';

function getRequiredInputs(nodeInfo: ComfyNodeInfo): Record<string, unknown> {
  const input = nodeInfo.input as
    | { readonly required?: Record<string, unknown>; readonly optional?: Record<string, unknown> }
    | undefined;
  return {
    ...(input?.optional ?? {}),
    ...(input?.required ?? {}),
  };
}

function extractInputOptions(nodeInfo: ComfyNodeInfo, field: string): string[] {
  const all = getRequiredInputs(nodeInfo);
  const spec = all[field];
  if (!Array.isArray(spec)) return [];
  // Legacy V1 schema: [["model-a.safetensors", "model-b.safetensors"], { ... }]
  if (Array.isArray(spec[0])) {
    return spec[0].filter((item): item is string => typeof item === 'string');
  }
  // ComfyUI V3 IO.Combo schema: ["COMBO", { options: ["model-a.safetensors", ...], ... }]
  if (spec[0] === 'COMBO' && spec[1] && typeof spec[1] === 'object') {
    const opts = (spec[1] as { readonly options?: unknown }).options;
    if (Array.isArray(opts)) {
      return opts.filter((item): item is string => typeof item === 'string');
    }
  }
  return [];
}

function getOutputTypes(nodeInfo: ComfyNodeInfo): string[] {
  const out = nodeInfo.output;
  if (!Array.isArray(out)) return [];
  return out.filter((item): item is string => typeof item === 'string').map((t) => t.toUpperCase());
}

function hasImageInput(nodeInfo: ComfyNodeInfo): boolean {
  const inputs = getRequiredInputs(nodeInfo);
  return 'image' in inputs;
}

function pickBiRefNetModel(
  options: readonly string[],
  modelOverride: string | null,
): string | null {
  if (modelOverride) {
    const exact = options.find((opt) => opt === modelOverride);
    if (exact) return exact;
    const lowerTarget = modelOverride.toLowerCase();
    const ci = options.find((opt) => opt.toLowerCase() === lowerTarget);
    if (ci) return ci;
    const partial = options.find((opt) => opt.toLowerCase().includes(lowerTarget));
    if (partial) return partial;
    return null;
  }
  const byRegex = options.find((opt) => /birefnet/i.test(opt));
  return byRegex ?? null;
}

/**
 * ComfyUI built-in core BiRefNet adapter (`Comfy-Org/BiRefNet`, `models/background_removal`).
 * `RemoveBackground` emits a foreground mask (`1 = subject`), while `JoinImageWithAlpha`
 * treats `1` as transparent — so `InvertMask` is required before joining.
 */
const COMFY_CORE_ADAPTER: BiRefNetAdapter = {
  id: 'comfy-core',
  candidateClasses: [COMFY_CORE_REMOVE_CLASS],
  async matchNode(_nodeClass, nodeInfo, modelOverride, fetchNodeInfo) {
    if (!hasImageInput(nodeInfo)) {
      return { matched: false, modelName: null, reason: 'missing image input' };
    }
    const inputs = getRequiredInputs(nodeInfo);
    if (!('bg_removal_model' in inputs)) {
      return { matched: false, modelName: null, reason: 'missing bg_removal_model input' };
    }
    if (!fetchNodeInfo) {
      return { matched: false, modelName: null, reason: 'cannot inspect loader node' };
    }
    const loaderInfo = await fetchNodeInfo(COMFY_CORE_LOADER_CLASS);
    if (!loaderInfo) {
      return {
        matched: false,
        modelName: null,
        reason: `${COMFY_CORE_LOADER_CLASS} not installed`,
      };
    }
    const modelOptions = extractInputOptions(loaderInfo, 'bg_removal_name');
    if (modelOptions.length === 0) {
      return {
        matched: false,
        modelName: null,
        reason: `${COMFY_CORE_LOADER_CLASS} has no bg_removal_name models installed`,
      };
    }
    const selected = pickBiRefNetModel(modelOptions, modelOverride);
    if (!selected) {
      return {
        matched: false,
        modelName: null,
        reason: modelOverride
          ? `model "${modelOverride}" not found in ${COMFY_CORE_LOADER_CLASS} options`
          : `no BiRefNet model found in ${COMFY_CORE_LOADER_CLASS} options`,
      };
    }
    return { matched: true, modelName: selected };
  },
  buildWorkflow(params) {
    const prefix = params.filenamePrefix ?? 'ideogram_cutout';
    const allInputs = params.nodeInfo ? getRequiredInputs(params.nodeInfo) : {};
    const removeInputs: Record<string, unknown> = {
      bg_removal_model: ['2', 0],
      image: ['1', 0],
    };
    if ('resolution' in allInputs) {
      removeInputs.resolution = 1024;
    }

    const graph: ComfyWorkflowGraph = {
      '1': {
        class_type: 'LoadImage',
        inputs: { image: params.imageName },
        _meta: { title: 'Load Crop' },
      },
      '2': {
        class_type: COMFY_CORE_LOADER_CLASS,
        inputs: { bg_removal_name: params.modelName ?? 'birefnet.safetensors' },
        _meta: { title: 'Load Background Removal Model' },
      },
      '3': {
        class_type: COMFY_CORE_REMOVE_CLASS,
        inputs: removeInputs,
        _meta: { title: 'Remove Background (BiRefNet)' },
      },
      '4': {
        class_type: 'InvertMask',
        inputs: { mask: ['3', 0] },
        _meta: { title: 'Invert Foreground Mask' },
      },
      '5': {
        class_type: 'JoinImageWithAlpha',
        inputs: { image: ['1', 0], alpha: ['4', 0] },
        _meta: { title: 'Join Cutout Alpha' },
      },
      '6': {
        class_type: 'SaveImage',
        inputs: { filename_prefix: prefix, images: ['5', 0] },
        _meta: { title: 'Save Cutout PNG' },
      },
    };
    return { outputNodeId: '6', graph };
  },
};

const RMBG_ADAPTER: BiRefNetAdapter = {
  id: 'rmbg',
  candidateClasses: ['RMBG'],
  matchNode(_nodeClass, nodeInfo, modelOverride) {
    if (!hasImageInput(nodeInfo)) {
      return { matched: false, modelName: null, reason: 'missing image input' };
    }
    const modelOptions = extractInputOptions(nodeInfo, 'model');
    if (modelOptions.length === 0) {
      return { matched: false, modelName: null, reason: 'missing model combo options' };
    }
    const selected = pickBiRefNetModel(modelOptions, modelOverride);
    if (!selected) {
      return {
        matched: false,
        modelName: null,
        reason: modelOverride
          ? `model "${modelOverride}" not found in RMBG options`
          : 'no BiRefNet model found in RMBG options',
      };
    }
    return { matched: true, modelName: selected };
  },
  buildWorkflow(params) {
    const prefix = params.filenamePrefix ?? 'ideogram_cutout';
    const outputs = params.nodeInfo ? getOutputTypes(params.nodeInfo) : [];
    const needsJoin = outputs.length >= 2 && outputs[0] === 'IMAGE' && outputs[1] === 'MASK';
    const allInputs = params.nodeInfo ? getRequiredInputs(params.nodeInfo) : {};
    const rmbgInputs: Record<string, unknown> = {
      image: ['1', 0],
      model: params.modelName ?? 'birefnet.safetensor',
    };
    if ('sensitivity' in allInputs) rmbgInputs.sensitivity = 1;
    if ('process_res' in allInputs) rmbgInputs.process_res = 1024;
    if ('mask_blur' in allInputs) rmbgInputs.mask_blur = 0;
    if ('mask_offset' in allInputs) rmbgInputs.mask_offset = 0;
    if ('invert_output' in allInputs) rmbgInputs.invert_output = false;
    if ('refine_foreground' in allInputs) rmbgInputs.refine_foreground = false;
    if ('background' in allInputs) rmbgInputs.background = 'Alpha';

    if (needsJoin) {
      const graph: ComfyWorkflowGraph = {
        '1': {
          class_type: 'LoadImage',
          inputs: { image: params.imageName },
          _meta: { title: 'Load Crop' },
        },
        '2': {
          class_type: params.nodeClass,
          inputs: rmbgInputs,
          _meta: { title: 'RMBG BiRefNet' },
        },
        '3': {
          class_type: 'JoinImageWithAlpha',
          inputs: { image: ['2', 0], alpha: ['2', 1] },
          _meta: { title: 'Join Cutout Alpha' },
        },
        '4': {
          class_type: 'SaveImage',
          inputs: { filename_prefix: prefix, images: ['3', 0] },
          _meta: { title: 'Save Cutout PNG' },
        },
      };
      return { outputNodeId: '4', graph };
    }

    const graph: ComfyWorkflowGraph = {
      '1': {
        class_type: 'LoadImage',
        inputs: { image: params.imageName },
        _meta: { title: 'Load Crop' },
      },
      '2': {
        class_type: params.nodeClass,
        inputs: rmbgInputs,
        _meta: { title: 'RMBG BiRefNet' },
      },
      '3': {
        class_type: 'SaveImage',
        inputs: { filename_prefix: prefix, images: ['2', 0] },
        _meta: { title: 'Save Cutout PNG' },
      },
    };
    return { outputNodeId: '3', graph };
  },
};

const BIREFNET_ULTRA_V2_ADAPTER: BiRefNetAdapter = {
  id: 'birefnet-ultra-v2',
  candidateClasses: ['LayerMask: BiRefNetUltraV2', 'BiRefNetUltraV2'],
  matchNode(_nodeClass, nodeInfo, modelOverride) {
    if (!hasImageInput(nodeInfo)) {
      return { matched: false, modelName: null, reason: 'missing image input' };
    }
    const modelOptions = extractInputOptions(nodeInfo, 'birefnet_model');
    if (modelOptions.length > 0) {
      const selected = pickBiRefNetModel(modelOptions, modelOverride);
      return { matched: true, modelName: selected ?? modelOverride ?? modelOptions[0] ?? null };
    }
    return { matched: true, modelName: modelOverride ?? null };
  },
  buildWorkflow(params) {
    const prefix = params.filenamePrefix ?? 'ideogram_cutout';
    const allInputs = params.nodeInfo ? getRequiredInputs(params.nodeInfo) : {};
    const nodeInputs: Record<string, unknown> = {
      image: ['1', 0],
    };
    if ('birefnet_model' in allInputs && params.modelName) {
      nodeInputs.birefnet_model = params.modelName;
    }
    if ('detail_method' in allInputs) nodeInputs.detail_method = 'VITMatte';
    if ('detail_erode' in allInputs) nodeInputs.detail_erode = 4;
    if ('detail_dilate' in allInputs) nodeInputs.detail_dilate = 2;
    if ('black_point' in allInputs) nodeInputs.black_point = 0.01;
    if ('white_point' in allInputs) nodeInputs.white_point = 0.99;
    if ('process_detail' in allInputs) nodeInputs.process_detail = false;
    if ('device' in allInputs) nodeInputs.device = 'cuda';
    if ('max_megapixels' in allInputs) nodeInputs.max_megapixels = 2.0;

    return {
      outputNodeId: '3',
      graph: {
        '1': {
          class_type: 'LoadImage',
          inputs: { image: params.imageName },
          _meta: { title: 'Load Crop' },
        },
        '2': {
          class_type: params.nodeClass,
          inputs: nodeInputs,
          _meta: { title: 'BiRefNet Ultra V2' },
        },
        '3': {
          class_type: 'SaveImage',
          inputs: { filename_prefix: prefix, images: ['2', 0] },
          _meta: { title: 'Save Cutout PNG' },
        },
      },
    };
  },
};

export const BIREFNET_ADAPTERS: readonly BiRefNetAdapter[] = [
  COMFY_CORE_ADAPTER,
  RMBG_ADAPTER,
  BIREFNET_ULTRA_V2_ADAPTER,
];

function getAdapterById(adapterId: string): BiRefNetAdapter | undefined {
  return BIREFNET_ADAPTERS.find((adapter) => adapter.id === adapterId);
}

/**
 * Probes ComfyUI `/object_info/{className}` for a supported BiRefNet node.
 * Prefers ComfyUI core `LoadBackgroundRemovalModel` + `RemoveBackground` (`Comfy-Org/BiRefNet`),
 * then `RMBG`, then `LayerMask: BiRefNetUltraV2`.
 * Honors optional `COMFYUI_BIREFNET_NODE` / `COMFYUI_BIREFNET_MODEL` overrides.
 */
export async function probeBiRefNetCapability(
  fetchNodeInfo: FetchComfyNodeInfo,
  envOverrides?: BiRefNetEnvOverrides,
): Promise<BiRefNetCapabilityProbe> {
  const nodeOverride = (
    envOverrides?.nodeOverride ??
    process.env.COMFYUI_BIREFNET_NODE ??
    ''
  ).trim();
  const modelOverride =
    (envOverrides?.modelOverride ?? process.env.COMFYUI_BIREFNET_MODEL ?? '').trim() || null;

  if (nodeOverride) {
    const resolvedOverrideClass =
      nodeOverride === COMFY_CORE_LOADER_CLASS ? COMFY_CORE_REMOVE_CLASS : nodeOverride;
    const info = await fetchNodeInfo(resolvedOverrideClass);
    if (!info) {
      return {
        hasBiRefNetNode: false,
        adapterId: null,
        nodeClass: null,
        modelName: null,
        diagnostic: `COMFYUI_BIREFNET_NODE="${nodeOverride}" was not found in ComfyUI /object_info.`,
      };
    }

    for (const adapter of BIREFNET_ADAPTERS) {
      const match = await adapter.matchNode(
        resolvedOverrideClass,
        info,
        modelOverride,
        fetchNodeInfo,
      );
      if (match.matched) {
        return {
          hasBiRefNetNode: true,
          adapterId: adapter.id,
          nodeClass: resolvedOverrideClass,
          modelName: match.modelName,
          diagnostic: null,
        };
      }
    }

    if (hasImageInput(info)) {
      return {
        hasBiRefNetNode: true,
        adapterId: 'birefnet-ultra-v2',
        nodeClass: resolvedOverrideClass,
        modelName: modelOverride,
        diagnostic: null,
      };
    }

    return {
      hasBiRefNetNode: false,
      adapterId: null,
      nodeClass: resolvedOverrideClass,
      modelName: null,
      diagnostic: `COMFYUI_BIREFNET_NODE="${nodeOverride}" does not expose an image input.`,
    };
  }

  const reasons: string[] = [];
  for (const adapter of BIREFNET_ADAPTERS) {
    for (const nodeClass of adapter.candidateClasses) {
      const info = await fetchNodeInfo(nodeClass);
      if (!info) {
        reasons.push(`${nodeClass} (not installed)`);
        continue;
      }
      const match = await adapter.matchNode(nodeClass, info, modelOverride, fetchNodeInfo);
      if (match.matched) {
        return {
          hasBiRefNetNode: true,
          adapterId: adapter.id,
          nodeClass,
          modelName: match.modelName,
          diagnostic: null,
        };
      }
      reasons.push(`${nodeClass} (${match.reason ?? 'incompatible inputs'})`);
    }
  }

  return {
    hasBiRefNetNode: false,
    adapterId: null,
    nodeClass: null,
    modelName: null,
    diagnostic: `No supported BiRefNet node detected (probed: ${reasons.join(', ')}). Place birefnet.safetensors in models/background_removal (ComfyUI core), configure COMFYUI_BIREFNET_NODE / COMFYUI_BIREFNET_MODEL, or install ComfyUI-RMBG / BiRefNetUltraV2.`,
  };
}

export function buildBiRefNetCutoutWorkflow(
  params: BuildBiRefNetWorkflowParams,
): BiRefNetWorkflowResult {
  const adapter = getAdapterById(params.adapterId) ?? BIREFNET_ULTRA_V2_ADAPTER;
  return adapter.buildWorkflow(params);
}
