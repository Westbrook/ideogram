import type { IdeogramBBox } from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import type {
  CanvasDeconstructionMode,
  CanvasDeconstructionPlan,
  GpuErasedCavity,
  GpuGhostPatch,
} from '../state/ideogram-canvas-store.js';

export interface WebGpuBackendStatus {
  readonly backend: 'webgpu' | 'canvas2d' | 'uninitialized';
  readonly adapterName: string;
}

export interface WebGpuRenderFrameParams {
  readonly artboardWidth: number;
  readonly artboardHeight: number;
  readonly mode: CanvasDeconstructionMode;
  readonly splitPosition: number;
  readonly ghostOpacity: number;
  readonly featherRadius: number;
  readonly plan: CanvasDeconstructionPlan;
}

const MAX_CAVITIES = 16;
const MAX_PATCHES = 16;
// Scene header: 8 vec4<f32> = 128 bytes
// Cavities: 16 vec4<f32> = 256 bytes
// Patches: 16 * 4 vec4<f32> = 1024 bytes
// Total uniform buffer = 1408 bytes (16-byte aligned, fits well within 64KB WebGPU min uniform limit)
const UNIFORM_FLOAT_COUNT = (8 + MAX_CAVITIES + MAX_PATCHES * 4) * 4;
const UNIFORM_BYTE_SIZE = UNIFORM_FLOAT_COUNT * 4;

const DECONSTRUCTION_WGSL = /* wgsl */ `
struct GhostPatch {
  originUv: vec4<f32>,
  targetUv: vec4<f32>,
  tintAndStrength: vec4<f32>,
  flags: vec4<f32>,
};

struct DeconstructUniforms {
  dims: vec4<f32>,        // x: artW, y: artH, z: imgW, w: imgH
  controls: vec4<f32>,    // x: hasTex, y: mode, z: splitPos, w: ghostOpacity
  effects: vec4<f32>,     // x: featherRadius, y: bgBokeh, z: globalExposure, w: globalTintStrength
  counts: vec4<f32>,      // x: cavityCount, y: patchCount, z: isDarkTheme, w: reserved
  globalTint: vec4<f32>,  // rgb, w unused
  pad0: vec4<f32>,
  pad1: vec4<f32>,
  pad2: vec4<f32>,
  cavities: array<vec4<f32>, 16>,
  patches: array<GhostPatch, 16>,
};

@group(0) @binding(0) var<uniform> u: DeconstructUniforms;
@group(0) @binding(1) var texSampler: sampler;
@group(0) @binding(2) var placeholderTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) idx: u32) -> VsOut {
  var positions = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0)
  );
  let p = positions[idx];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn insideRect(uv: vec2<f32>, rect: vec4<f32>) -> bool {
  return uv.y >= rect.x && uv.x >= rect.y && uv.y <= rect.z && uv.x <= rect.w;
}

fn mapArtboardUvToFrameUv(uv: vec2<f32>) -> vec3<f32> {
  let artAspect = max(0.01, u.dims.x / max(1.0, u.dims.y));
  let imgAspect = max(0.01, u.dims.z / max(1.0, u.dims.w));
  var mapped = uv;
  var inBounds = 1.0;

  if (abs(artAspect - imgAspect) > 0.02) {
    if (artAspect > imgAspect) {
      let scale = imgAspect / artAspect;
      let pad = (1.0 - scale) * 0.5;
      if (uv.x < pad || uv.x > 1.0 - pad) {
        inBounds = 0.0;
      }
      mapped.x = clamp((uv.x - pad) / scale, 0.002, 0.998);
    } else {
      let scale = artAspect / imgAspect;
      let pad = (1.0 - scale) * 0.5;
      if (uv.y < pad || uv.y > 1.0 - pad) {
        inBounds = 0.0;
      }
      mapped.y = clamp((uv.y - pad) / scale, 0.002, 0.998);
    }
  }
  return vec3<f32>(mapped, inBounds);
}

fn sampleBlurred(uv: vec2<f32>, radius: f32) -> vec3<f32> {
  if (radius <= 0.0005) {
    return textureSampleLevel(placeholderTex, texSampler, clamp(uv, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
  }
  var acc = vec3<f32>(0.0);
  let offsets = array<vec2<f32>, 9>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(-1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(0.0, -1.0),
    vec2<f32>(0.707, 0.707),
    vec2<f32>(-0.707, 0.707),
    vec2<f32>(0.707, -0.707),
    vec2<f32>(-0.707, -0.707)
  );
  for (var i = 0u; i < 9u; i = i + 1u) {
    let sampleUv = clamp(uv + offsets[i] * radius, vec2<f32>(0.002), vec2<f32>(0.998));
    acc = acc + textureSampleLevel(placeholderTex, texSampler, sampleUv, 0.0).rgb;
  }
  return acc / 9.0;
}

fn sampleInpaintedCavity(uv: vec2<f32>, rect: vec4<f32>) -> vec3<f32> {
  let eps = 0.014;
  let topY = clamp(rect.x - eps, 0.002, 0.998);
  let botY = clamp(rect.z + eps, 0.002, 0.998);
  let leftX = clamp(rect.y - eps, 0.002, 0.998);
  let rightX = clamp(rect.w + eps, 0.002, 0.998);

  let cTop = sampleBlurred(vec2<f32>(uv.x, topY), 0.008);
  let cBot = sampleBlurred(vec2<f32>(uv.x, botY), 0.008);
  let cLeft = sampleBlurred(vec2<f32>(leftX, uv.y), 0.008);
  let cRight = sampleBlurred(vec2<f32>(rightX, uv.y), 0.008);

  let dTop = max(0.003, uv.y - rect.x);
  let dBot = max(0.003, rect.z - uv.y);
  let dLeft = max(0.003, uv.x - rect.y);
  let dRight = max(0.003, rect.w - uv.x);

  let wTop = 1.0 / dTop;
  let wBot = 1.0 / dBot;
  let wLeft = 1.0 / dLeft;
  let wRight = 1.0 / dRight;
  let wSum = wTop + wBot + wLeft + wRight;

  var filled = (cTop * wTop + cBot * wBot + cLeft * wLeft + cRight * wRight) / wSum;
  let luma = dot(filled, vec3<f32>(0.2126, 0.7152, 0.0722));
  filled = mix(filled, vec3<f32>(luma), 0.25);

  // Subtle architectural hatch cue indicating implied background reconstruction
  let diag = fract((uv.x * u.dims.x + uv.y * u.dims.y) / 18.0);
  if (diag < 0.12) {
    filled = mix(filled, filled * 0.88 + vec3<f32>(0.04), 0.35);
  }
  return filled;
}

fn applyColorTint(rgb: vec3<f32>, tint: vec3<f32>, strength: f32) -> vec3<f32> {
  if (strength <= 0.001) {
    return rgb;
  }
  let luma = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  let graded = clamp(tint * (0.45 + luma * 1.15), vec3<f32>(0.0), vec3<f32>(1.0));
  return mix(rgb, graded, strength);
}

@fragment
fn fsMain(fragIn: VsOut) -> @location(0) vec4<f32> {
  let hasTex = u.controls.x > 0.5;
  let mode = u.controls.y;

  // Empty wireframe artboard surface when no placeholder image is active
  if (!hasTex || mode >= 2.5) {
    let isDark = u.counts.z > 0.5;
    let baseBg = select(vec3<f32>(0.965, 0.962, 0.955), vec3<f32>(0.125, 0.128, 0.136), isDark);
    let subtleVignette = 1.0 - length(fragIn.uv - vec2<f32>(0.5)) * 0.05;
    return vec4<f32>(baseBg * subtleVignette, 1.0);
  }

  let frameMap = mapArtboardUvToFrameUv(fragIn.uv);
  let frameUv = frameMap.xy;
  let inOriginalAspect = frameMap.z > 0.5;

  let rawSample = textureSampleLevel(placeholderTex, texSampler, frameUv, 0.0).rgb;

  // Mode 2: Raw unmodified placeholder
  if (mode > 1.5 && mode < 2.5) {
    if (!inOriginalAspect) {
      let outpaint = sampleBlurred(frameUv, 0.024) * 0.82;
      return vec4<f32>(outpaint, 1.0);
    }
    return vec4<f32>(rawSample, 1.0);
  }

  // Compute deconstructed next-generation preview
  let bgBokehRadius = u.effects.y * 0.0085;
  var deconstructed = select(
    sampleBlurred(frameUv, 0.025) * 0.84,
    sampleBlurred(frameUv, bgBokehRadius),
    inOriginalAspect
  );

  // Keep unmoved foreground regions sharp when bgBokeh is active
  if (inOriginalAspect && bgBokehRadius > 0.0005) {
    deconstructed = mix(rawSample, deconstructed, 0.55);
  } else if (inOriginalAspect) {
    deconstructed = rawSample;
  }

  // 1. Inpaint cavities where elements were moved away or deleted
  let cavityCount = u32(u.counts.x);
  for (var c = 0u; c < 16u; c = c + 1u) {
    if (c >= cavityCount) {
      break;
    }
    let cav = u.cavities[c];
    if (inOriginalAspect && insideRect(fragIn.uv, cav)) {
      let cavH = max(0.005, cav.z - cav.x);
      let cavW = max(0.005, cav.w - cav.y);
      let edgeDist = min(
        min((fragIn.uv.y - cav.x) / cavH, (cav.z - fragIn.uv.y) / cavH),
        min((fragIn.uv.x - cav.y) / cavW, (cav.w - fragIn.uv.x) / cavW)
      );
      let edgeBlend = smoothstep(0.0, 0.14, edgeDist);
      let filled = sampleInpaintedCavity(frameUv, cav);
      deconstructed = mix(deconstructed, filled, edgeBlend);
    }
  }

  // 2. Apply global lighting exposure & global color_palette shift
  deconstructed = clamp(deconstructed + vec3<f32>(u.effects.z), vec3<f32>(0.0), vec3<f32>(1.0));
  deconstructed = applyColorTint(deconstructed, u.globalTint.rgb, u.effects.w);

  // 3. Project lifted & feathered ghost cutouts into their target [y_min, x_min, y_max, x_max] boxes
  let patchCount = u32(u.counts.y);
  let feather = max(0.02, u.effects.x);
  for (var p = 0u; p < 16u; p = p + 1u) {
    if (p >= patchCount) {
      break;
    }
    let ghostItem = u.patches[p];
    let tgt = ghostItem.targetUv;
    if (insideRect(fragIn.uv, tgt)) {
      let normY = (fragIn.uv.y - tgt.x) / max(0.002, tgt.z - tgt.x);
      let normX = (fragIn.uv.x - tgt.y) / max(0.002, tgt.w - tgt.y);

      let orig = ghostItem.originUv;
      let srcUv = vec2<f32>(
        mix(orig.y, orig.w, normX),
        mix(orig.x, orig.z, normY)
      );

      let localBlur = ghostItem.flags.y * 0.012;
      var ghostRgb = sampleBlurred(srcUv, localBlur);
      ghostRgb = applyColorTint(ghostRgb, ghostItem.tintAndStrength.rgb, ghostItem.tintAndStrength.w);

      // Edge-aware chroma matte + superellipse soft feathering
      let borderBg = sampleInpaintedCavity(srcUv, orig);
      let bgDiff = length(ghostRgb - borderBg);

      let dx = abs(normX - 0.5) * 2.0;
      let dy = abs(normY - 0.5) * 2.0;
      let boxMetric = max(dx, dy);
      var alpha = 1.0 - smoothstep(1.0 - feather * 2.0, 1.0, boxMetric);

      // Attenuate outer corners that match background wall/table color so the object silhouette lifts cleanly
      let chromaMask = smoothstep(0.04, 0.22, bgDiff);
      let edgeFactor = smoothstep(0.45, 0.98, boxMetric);
      alpha = alpha * mix(1.0, max(0.32, chromaMask), edgeFactor);

      let isMoved = ghostItem.flags.x > 0.5;
      let finalOpacity = select(0.95, u.controls.w, isMoved) * alpha;
      deconstructed = mix(deconstructed, ghostRgb, finalOpacity);

      // Subtle luminous ghost contour rim on displaced objects
      if (isMoved && boxMetric > 0.965) {
        let rim = vec3<f32>(0.23, 0.52, 0.96);
        deconstructed = mix(deconstructed, rim, 0.42);
      }
    }
  }

  // Mode 1: Before / After Split Wipe Compare
  if (mode > 0.5 && mode < 1.5) {
    let splitX = u.controls.z;
    if (abs(fragIn.uv.x - splitX) < 0.0022) {
      return vec4<f32>(0.23, 0.52, 0.96, 1.0);
    }
    if (fragIn.uv.x < splitX) {
      let leftRgb = select(sampleBlurred(frameUv, 0.024) * 0.82, rawSample, inOriginalAspect);
      return vec4<f32>(leftRgb, 1.0);
    }
  }

  return vec4<f32>(deconstructed, 1.0);
}
`;

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const hex = (n: number) => clampByte(n).toString(16).padStart(2, '0').toUpperCase();
  return normalizeHexColor(`#${hex(r)}${hex(g)}${hex(b)}`);
}

/**
 * Hardware-accelerated WebGPU stage renderer with WGSL image-deconstruction shaders
 * (origin cavity boundary inpainting, feathered cutout ghost sprites, color-palette tinting,
 * shallow-DOF bokeh preview, and aspect-ratio outpaint preview) plus automatic Canvas2D fallback.
 */
export class WebGpuStageRenderer {
  #canvas: HTMLCanvasElement | null = null;
  #backend: WebGpuBackendStatus = { backend: 'uninitialized', adapterName: 'Pending' };

  // WebGPU resources
  #device: GPUDevice | null = null;
  #gpuContext: GPUCanvasContext | null = null;
  #format: GPUTextureFormat = 'bgra8unorm';
  #pipeline: GPURenderPipeline | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #placeholderTexture: GPUTexture | null = null;
  #bindGroup: GPUBindGroup | null = null;

  // Fallback Canvas2D context & CPU pixel sampling mirror
  #ctx2d: CanvasRenderingContext2D | null = null;
  #mirrorCanvas: HTMLCanvasElement | null = null;
  #mirrorCtx: CanvasRenderingContext2D | null = null;
  #loadedImageUrl: string | null = null;
  #gpuUploadedUrl: string | null = null;
  #inflightUrl: string | null = null;
  #inflightLoad: Promise<boolean> | null = null;
  #loadedBitmap: ImageBitmap | HTMLImageElement | null = null;
  #imageWidth = 1024;
  #imageHeight = 1024;
  #configuredWidth = 0;
  #configuredHeight = 0;

  get status(): WebGpuBackendStatus {
    return this.#backend;
  }

  get hasLoadedBitmap(): boolean {
    return this.#loadedBitmap !== null;
  }

  get loadedImageUrl(): string | null {
    return this.#loadedImageUrl;
  }

  isImageReadyForCurrentBackend(imageUrl: string | null): boolean {
    if (!imageUrl) return this.#loadedBitmap === null;
    if (this.#loadedImageUrl !== imageUrl || !this.#loadedBitmap) return false;
    if (this.#device && this.#gpuUploadedUrl !== imageUrl) return false;
    return true;
  }

  async attach(canvas: HTMLCanvasElement): Promise<WebGpuBackendStatus> {
    this.#canvas = canvas;

    if (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter({
          powerPreference: 'high-performance',
        });
        if (adapter) {
          const device = await adapter.requestDevice();
          let deviceLost = false;
          void device.lost.then(() => {
            deviceLost = true;
          });
          this.#device = device;
          this.#format = navigator.gpu.getPreferredCanvasFormat();
          await this.#initWebGpuPipeline(device);
          await device.queue.onSubmittedWorkDone();
          if (deviceLost) {
            throw new Error('WebGPU device lost during initialization.');
          }
          const gpuContext = canvas.getContext('webgpu');
          if (gpuContext) {
            this.#gpuContext = gpuContext;
            this.#configureSwapchain();
            const info = adapter.info;
            const adapterLabel =
              info && (info.description || info.architecture || info.vendor)
                ? [info.vendor, info.architecture || info.description].filter(Boolean).join(' ')
                : 'WebGPU Hardware Adapter';
            this.#backend = { backend: 'webgpu', adapterName: adapterLabel };
            return this.#backend;
          }
          this.#device = null;
        }
      } catch {
        this.#device = null;
        this.#gpuContext = null;
        this.#pipeline = null;
        this.#bindGroup = null;
        // Fall through cleanly to Canvas2D renderer when WebGPU initialization fails
      }
    }

    this.#ctx2d = canvas.getContext('2d', { willReadFrequently: false });
    this.#backend = { backend: 'canvas2d', adapterName: 'Canvas 2D Compositor' };
    return this.#backend;
  }

  #configureSwapchain(): void {
    if (!this.#device || !this.#gpuContext || !this.#canvas) return;
    this.#gpuContext.configure({
      device: this.#device,
      format: this.#format,
      alphaMode: 'premultiplied',
    });
    this.#configuredWidth = this.#canvas.width;
    this.#configuredHeight = this.#canvas.height;
  }

  #uploadBitmapToGpuTexture(source: ImageBitmap | HTMLImageElement, url: string | null): void {
    if (!this.#device) return;
    this.#placeholderTexture?.destroy();
    this.#placeholderTexture = this.#device.createTexture({
      size: [this.#imageWidth, this.#imageHeight, 1],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });

    let uploaded = false;
    // Prefer deterministic CPU-mirror RGBA byte upload when mirror is ready or as fallback,
    // after attempting hardware copyExternalImageToTexture
    try {
      this.#device.queue.copyExternalImageToTexture(
        { source },
        { texture: this.#placeholderTexture },
        [this.#imageWidth, this.#imageHeight],
      );
      uploaded = true;
    } catch {
      if (typeof document !== 'undefined') {
        const staging = document.createElement('canvas');
        staging.width = this.#imageWidth;
        staging.height = this.#imageHeight;
        const sctx = staging.getContext('2d');
        if (sctx) {
          sctx.drawImage(source, 0, 0, this.#imageWidth, this.#imageHeight);
          const pixels = sctx.getImageData(0, 0, this.#imageWidth, this.#imageHeight);
          this.#device.queue.writeTexture(
            { texture: this.#placeholderTexture },
            pixels.data,
            { bytesPerRow: this.#imageWidth * 4, rowsPerImage: this.#imageHeight },
            [this.#imageWidth, this.#imageHeight, 1],
          );
          uploaded = true;
        }
      }
    }

    if (uploaded) {
      this.#gpuUploadedUrl = url;
      this.#rebuildBindGroup();
    }
  }

  async #initWebGpuPipeline(device: GPUDevice): Promise<void> {
    const shaderModule = device.createShaderModule({
      label: 'ideogram-deconstruction-wgsl',
      code: DECONSTRUCTION_WGSL,
    });

    if (typeof shaderModule.getCompilationInfo === 'function') {
      const info = await shaderModule.getCompilationInfo();
      const fatal = info.messages.find((msg) => msg.type === 'error');
      if (fatal) {
        throw new Error(`WGSL compilation failed at line ${fatal.lineNum}: ${fatal.message}`);
      }
    }

    this.#uniformBuffer = device.createBuffer({
      label: 'ideogram-deconstruction-uniforms',
      size: UNIFORM_BYTE_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.#sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'ideogram-deconstruction-pipeline',
      layout: 'auto',
      vertex: {
        module: shaderModule,
        entryPoint: 'vsMain',
      },
      fragment: {
        module: shaderModule,
        entryPoint: 'fsMain',
        targets: [{ format: this.#format }],
      },
      primitive: {
        topology: 'triangle-list',
      },
    };

    this.#pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);

    // If an image already decoded while awaiting GPU adapter/device, upload it immediately
    if (this.#loadedBitmap && this.#loadedImageUrl) {
      this.#uploadBitmapToGpuTexture(this.#loadedBitmap, this.#loadedImageUrl);
      return;
    }

    // Otherwise initialize a 1x1 neutral fallback texture so bindGroup is always valid
    this.#placeholderTexture = device.createTexture({
      size: [1, 1, 1],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.writeTexture(
      { texture: this.#placeholderTexture },
      new Uint8Array([240, 238, 234, 255]),
      { bytesPerRow: 4 },
      [1, 1, 1],
    );
    this.#rebuildBindGroup();
  }

  #rebuildBindGroup(): void {
    if (
      !this.#device ||
      !this.#pipeline ||
      !this.#uniformBuffer ||
      !this.#sampler ||
      !this.#placeholderTexture
    ) {
      return;
    }
    this.#bindGroup = this.#device.createBindGroup({
      layout: this.#pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.#uniformBuffer } },
        { binding: 1, resource: this.#sampler },
        { binding: 2, resource: this.#placeholderTexture.createView() },
      ],
    });
  }

  async loadPlaceholderImage(imageUrl: string | null): Promise<boolean> {
    if (!imageUrl) {
      this.#loadedImageUrl = null;
      this.#gpuUploadedUrl = null;
      this.#loadedBitmap = null;
      return false;
    }

    if (this.isImageReadyForCurrentBackend(imageUrl)) {
      return true;
    }

    // Bitmap already decoded earlier before WebGPU device finished attaching: upload to GPU now
    if (this.#loadedImageUrl === imageUrl && this.#loadedBitmap && this.#device) {
      this.#uploadBitmapToGpuTexture(this.#loadedBitmap, imageUrl);
      return true;
    }

    if (this.#inflightUrl === imageUrl && this.#inflightLoad) {
      return this.#inflightLoad;
    }

    const loadTask = (async (): Promise<boolean> => {
      try {
        let decoded: ImageBitmap | HTMLImageElement | null = null;
        if (typeof fetch !== 'undefined' && typeof createImageBitmap === 'function') {
          const response = await fetch(imageUrl);
          if (response.ok) {
            const blob = await response.blob();
            decoded = await createImageBitmap(blob);
          }
        }
        if (!decoded && typeof Image !== 'undefined') {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.src = imageUrl;
          await img.decode();
          decoded = img;
        }
        if (!decoded) return false;

        const width =
          'naturalWidth' in decoded
            ? Math.max(1, decoded.naturalWidth || decoded.width)
            : Math.max(1, decoded.width);
        const height =
          'naturalHeight' in decoded
            ? Math.max(1, decoded.naturalHeight || decoded.height)
            : Math.max(1, decoded.height);

        this.#loadedImageUrl = imageUrl;
        this.#loadedBitmap = decoded;
        this.#imageWidth = width;
        this.#imageHeight = height;

        this.#syncCpuMirror(decoded);

        if (this.#device) {
          this.#uploadBitmapToGpuTexture(decoded, imageUrl);
        }

        return true;
      } catch {
        return false;
      } finally {
        if (this.#inflightUrl === imageUrl) {
          this.#inflightUrl = null;
          this.#inflightLoad = null;
        }
      }
    })();

    this.#inflightUrl = imageUrl;
    this.#inflightLoad = loadTask;
    return loadTask;
  }

  #syncCpuMirror(source: ImageBitmap | HTMLImageElement): void {
    if (typeof document === 'undefined') return;
    if (!this.#mirrorCanvas) {
      this.#mirrorCanvas = document.createElement('canvas');
      this.#mirrorCtx = this.#mirrorCanvas.getContext('2d', { willReadFrequently: true });
    }
    const maxSampleDim = 512;
    const scale = Math.min(1, maxSampleDim / Math.max(1, this.#imageWidth, this.#imageHeight));
    const w = Math.max(1, Math.round(this.#imageWidth * scale));
    const h = Math.max(1, Math.round(this.#imageHeight * scale));
    this.#mirrorCanvas.width = w;
    this.#mirrorCanvas.height = h;
    this.#mirrorCtx?.clearRect(0, 0, w, h);
    this.#mirrorCtx?.drawImage(source, 0, 0, w, h);
  }

  /**
   * Samples an exact `#RRGGBB` pixel color at normalized `[0..1000]` `[y, x]` coordinates.
   */
  samplePixelHex(normY: number, normX: number): string | null {
    if (!this.#mirrorCanvas || !this.#mirrorCtx || !this.#loadedBitmap) return null;
    const w = this.#mirrorCanvas.width;
    const h = this.#mirrorCanvas.height;
    const px = Math.max(0, Math.min(w - 1, Math.floor((normX / 1000) * w)));
    const py = Math.max(0, Math.min(h - 1, Math.floor((normY / 1000) * h)));
    const data = this.#mirrorCtx.getImageData(px, py, 1, 1).data;
    return rgbToHex(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0);
  }

  /**
   * Extracts `count` distinct representative `#RRGGBB` colors from a `[y_min, x_min, y_max, x_max]` region.
   */
  sampleRegionPalette(bbox: IdeogramBBox, count = 3): string[] {
    if (!this.#mirrorCanvas || !this.#mirrorCtx || !this.#loadedBitmap) return [];
    const w = this.#mirrorCanvas.width;
    const h = this.#mirrorCanvas.height;
    const x0 = Math.max(0, Math.min(w - 1, Math.floor((bbox[1] / 1000) * w)));
    const y0 = Math.max(0, Math.min(h - 1, Math.floor((bbox[0] / 1000) * h)));
    const rw = Math.max(1, Math.min(w - x0, Math.ceil(((bbox[3] - bbox[1]) / 1000) * w)));
    const rh = Math.max(1, Math.min(h - y0, Math.ceil(((bbox[2] - bbox[0]) / 1000) * h)));

    const imgData = this.#mirrorCtx.getImageData(x0, y0, rw, rh).data;
    const buckets = new Map<string, { r: number; g: number; b: number; hits: number }>();
    const stride = Math.max(4, Math.floor(imgData.length / (4 * 320)) * 4);

    for (let i = 0; i < imgData.length; i += stride) {
      const r = imgData[i] ?? 0;
      const g = imgData[i + 1] ?? 0;
      const b = imgData[i + 2] ?? 0;
      const key = `${Math.floor(r / 32)}-${Math.floor(g / 32)}-${Math.floor(b / 32)}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.r += r;
        existing.g += g;
        existing.b += b;
        existing.hits += 1;
      } else {
        buckets.set(key, { r, g, b, hits: 1 });
      }
    }

    return [...buckets.values()]
      .sort((a, b) => b.hits - a.hits)
      .slice(0, count)
      .map((entry) => rgbToHex(entry.r / entry.hits, entry.g / entry.hits, entry.b / entry.hits));
  }

  render(params: WebGpuRenderFrameParams): void {
    if (!this.#canvas) return;

    const explicitAppearance =
      typeof document !== 'undefined' ? document.documentElement.dataset.enAppearance : undefined;
    const isDark =
      explicitAppearance === 'dark'
        ? true
        : explicitAppearance === 'light'
          ? false
          : typeof window !== 'undefined' &&
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-color-scheme: dark)').matches;

    if (
      this.#backend.backend === 'webgpu' &&
      this.#device &&
      this.#gpuContext &&
      this.#pipeline &&
      this.#bindGroup &&
      this.#uniformBuffer
    ) {
      if (
        this.#configuredWidth !== this.#canvas.width ||
        this.#configuredHeight !== this.#canvas.height
      ) {
        this.#configureSwapchain();
      }
      this.#renderWebGpu(params, isDark);
      return;
    }

    if (this.#ctx2d) {
      this.#renderCanvas2dFallback(this.#ctx2d, params, isDark);
    }
  }

  #renderWebGpu(params: WebGpuRenderFrameParams, isDark: boolean): void {
    const device = this.#device;
    const context = this.#gpuContext;
    const pipeline = this.#pipeline;
    const bindGroup = this.#bindGroup;
    const uniformBuffer = this.#uniformBuffer;
    if (!device || !context || !pipeline || !bindGroup || !uniformBuffer) return;

    const { plan } = params;
    const hasTex = plan.placeholderVisible && this.#loadedBitmap !== null ? 1 : 0;
    const modeNum =
      params.mode === 'ghost-deconstruct'
        ? 0
        : params.mode === 'split-compare'
          ? 1
          : params.mode === 'raw-placeholder'
            ? 2
            : 3;

    const buf = new Float32Array(UNIFORM_FLOAT_COUNT);
    // dims (offset 0)
    buf[0] = params.artboardWidth;
    buf[1] = params.artboardHeight;
    buf[2] = this.#imageWidth;
    buf[3] = this.#imageHeight;

    // controls (offset 4)
    buf[4] = hasTex;
    buf[5] = modeNum;
    buf[6] = params.splitPosition;
    buf[7] = params.ghostOpacity;

    // effects (offset 8)
    buf[8] = params.featherRadius;
    buf[9] = plan.backgroundBokehStrength;
    buf[10] = plan.globalExposureShift;
    buf[11] = plan.globalTintStrength;

    const cavities = plan.erasedCavities.slice(0, MAX_CAVITIES);
    const patches = plan.ghostPatches.slice(0, MAX_PATCHES);

    // counts (offset 12)
    buf[12] = cavities.length;
    buf[13] = patches.length;
    buf[14] = isDark ? 1 : 0;
    buf[15] = 0;

    // globalTint (offset 16)
    buf[16] = plan.globalTintRgb[0];
    buf[17] = plan.globalTintRgb[1];
    buf[18] = plan.globalTintRgb[2];
    buf[19] = 1;

    // cavities start at vec4 index 8 -> float offset 32
    cavities.forEach((cav, idx) => {
      const base = 32 + idx * 4;
      buf[base] = cav.originBBox[0] / 1000;
      buf[base + 1] = cav.originBBox[1] / 1000;
      buf[base + 2] = cav.originBBox[2] / 1000;
      buf[base + 3] = cav.originBBox[3] / 1000;
    });

    // patches start at vec4 index 24 -> float offset 96 (16 bytes * 4 per patch = 16 floats per patch)
    patches.forEach((patch, idx) => {
      const base = 96 + idx * 16;
      buf[base] = patch.originBBox[0] / 1000;
      buf[base + 1] = patch.originBBox[1] / 1000;
      buf[base + 2] = patch.originBBox[2] / 1000;
      buf[base + 3] = patch.originBBox[3] / 1000;

      buf[base + 4] = patch.currentBBox[0] / 1000;
      buf[base + 5] = patch.currentBBox[1] / 1000;
      buf[base + 6] = patch.currentBBox[2] / 1000;
      buf[base + 7] = patch.currentBBox[3] / 1000;

      buf[base + 8] = patch.tintRgb[0];
      buf[base + 9] = patch.tintRgb[1];
      buf[base + 10] = patch.tintRgb[2];
      buf[base + 11] = patch.tintStrength;

      buf[base + 12] = patch.isMovedOrResized ? 1 : 0;
      buf[base + 13] = patch.blurAmount;
      buf[base + 14] = 0;
      buf[base + 15] = 0;
    });

    device.queue.writeBuffer(uniformBuffer, 0, buf);

    const encoder = device.createCommandEncoder();
    const textureView = context.getCurrentTexture().createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: textureView,
          clearValue: isDark
            ? { r: 0.11, g: 0.11, b: 0.108, a: 1 }
            : { r: 0.965, g: 0.962, b: 0.955, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(6);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  #renderCanvas2dFallback(
    ctx: CanvasRenderingContext2D,
    params: WebGpuRenderFrameParams,
    isDark: boolean,
  ): void {
    const canvas = ctx.canvas;
    const w = canvas.width;
    const h = canvas.height;
    const { plan } = params;

    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = isDark ? '#1d1d1c' : '#f6f5f2';
    ctx.fillRect(0, 0, w, h);

    if (!plan.placeholderVisible || !this.#loadedBitmap || params.mode === 'wireframe-only') {
      ctx.restore();
      return;
    }

    const bitmap = this.#loadedBitmap;

    const drawDeconstructedScene = () => {
      ctx.save();
      if (plan.backgroundBokehStrength > 0.05) {
        ctx.filter = 'blur(1.5px)';
      }
      ctx.drawImage(bitmap, 0, 0, w, h);
      ctx.filter = 'none';

      // 1. Inpaint cavities for displaced or removed elements
      this.#draw2dCavities(ctx, bitmap, plan.erasedCavities, w, h);

      // 2. Global exposure & tint shift
      if (Math.abs(plan.globalExposureShift) > 0.01) {
        ctx.fillStyle =
          plan.globalExposureShift < 0
            ? `rgba(10, 8, 6, ${Math.abs(plan.globalExposureShift)})`
            : `rgba(255, 250, 240, ${plan.globalExposureShift})`;
        ctx.fillRect(0, 0, w, h);
      }
      if (plan.globalTintStrength > 0.01) {
        const [tr, tg, tb] = plan.globalTintRgb;
        ctx.save();
        ctx.globalCompositeOperation = 'soft-light';
        ctx.fillStyle = `rgba(${Math.round(tr * 255)}, ${Math.round(tg * 255)}, ${Math.round(tb * 255)}, ${plan.globalTintStrength})`;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      // 3. Draw lifted ghost patches
      this.#draw2dGhostPatches(ctx, bitmap, plan.ghostPatches, w, h, params.ghostOpacity);
      ctx.restore();
    };

    if (params.mode === 'raw-placeholder') {
      ctx.drawImage(bitmap, 0, 0, w, h);
    } else if (params.mode === 'split-compare') {
      const splitPx = Math.round(params.splitPosition * w);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitPx, h);
      ctx.clip();
      ctx.drawImage(bitmap, 0, 0, w, h);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(splitPx, 0, w - splitPx, h);
      ctx.clip();
      drawDeconstructedScene();
      ctx.restore();

      ctx.fillStyle = '#f5b847';
      ctx.fillRect(splitPx - 1, 0, 2, h);
    } else {
      drawDeconstructedScene();
    }

    ctx.restore();
  }

  #draw2dCavities(
    ctx: CanvasRenderingContext2D,
    bitmap: ImageBitmap | HTMLImageElement,
    cavities: readonly GpuErasedCavity[],
    w: number,
    h: number,
  ): void {
    for (const cav of cavities) {
      const [y0, x0, y1, x1] = cav.originBBox;
      const rx = (x0 / 1000) * w;
      const ry = (y0 / 1000) * h;
      const rw = Math.max(2, ((x1 - x0) / 1000) * w);
      const rh = Math.max(2, ((y1 - y0) / 1000) * h);

      // Sample thin perimeter strip outside cavity and stretch-blur across cavity to simulate background fill
      const stripSrcX = Math.max(0, ((x0 - 18) / 1000) * this.#imageWidth);
      const stripSrcY = Math.max(0, (y0 / 1000) * this.#imageHeight);
      const stripSrcW = Math.max(2, (16 / 1000) * this.#imageWidth);
      const stripSrcH = Math.max(2, ((y1 - y0) / 1000) * this.#imageHeight);

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(rx, ry, rw, rh, 8);
      ctx.clip();
      ctx.filter = 'blur(12px) saturate(75%)';
      ctx.drawImage(
        bitmap,
        stripSrcX,
        stripSrcY,
        stripSrcW,
        stripSrcH,
        rx - 10,
        ry - 10,
        rw + 20,
        rh + 20,
      );
      ctx.filter = 'none';
      ctx.fillStyle = 'rgba(128, 124, 118, 0.14)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.restore();
    }
  }

  #draw2dGhostPatches(
    ctx: CanvasRenderingContext2D,
    bitmap: ImageBitmap | HTMLImageElement,
    patches: readonly GpuGhostPatch[],
    w: number,
    h: number,
    ghostOpacity: number,
  ): void {
    for (const patch of patches) {
      const [oy0, ox0, oy1, ox1] = patch.originBBox;
      const [ty0, tx0, ty1, tx1] = patch.currentBBox;

      const sx = (ox0 / 1000) * this.#imageWidth;
      const sy = (oy0 / 1000) * this.#imageHeight;
      const sw = Math.max(2, ((ox1 - ox0) / 1000) * this.#imageWidth);
      const sh = Math.max(2, ((oy1 - oy0) / 1000) * this.#imageHeight);

      const dx = (tx0 / 1000) * w;
      const dy = (ty0 / 1000) * h;
      const dw = Math.max(2, ((tx1 - tx0) / 1000) * w);
      const dh = Math.max(2, ((ty1 - ty0) / 1000) * h);

      ctx.save();
      ctx.globalAlpha = patch.isMovedOrResized ? ghostOpacity : 0.95;
      ctx.beginPath();
      ctx.roundRect(dx, dy, dw, dh, Math.min(20, Math.min(dw, dh) * 0.14));
      ctx.clip();

      if (patch.blurAmount > 0.1) {
        ctx.filter = `blur(${Math.round(patch.blurAmount * 6)}px)`;
      }
      ctx.drawImage(bitmap, sx, sy, sw, sh, dx, dy, dw, dh);
      ctx.filter = 'none';

      if (patch.tintStrength > 0.01) {
        const [r, g, b] = patch.tintRgb;
        ctx.globalCompositeOperation = 'color';
        ctx.fillStyle = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${patch.tintStrength})`;
        ctx.fillRect(dx, dy, dw, dh);
      }

      if (patch.isMovedOrResized) {
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = 'rgba(235, 164, 62, 0.65)';
        ctx.lineWidth = 2;
        ctx.strokeRect(dx + 1, dy + 1, dw - 2, dh - 2);
      }
      ctx.restore();
    }
  }

  dispose(): void {
    this.#placeholderTexture?.destroy();
    this.#uniformBuffer?.destroy();
    this.#device?.destroy();
    this.#placeholderTexture = null;
    this.#uniformBuffer = null;
    this.#device = null;
    this.#gpuContext = null;
  }
}
