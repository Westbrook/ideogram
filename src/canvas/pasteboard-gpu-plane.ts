/**
 * Hybrid WebGPU (`texture_2d_array<f32>`) + `Canvas2D` fallback raster plane for `/harvest`.
 *
 * - Chunked `texture_2d_array<f32>` (`256×256 × 64` layers per chunk, isolated 9-level
 *   WGSL box-filter mipchains, per-layer content UV sub-rects) scales linearly with zero
 *   cross-tile mip bleeding (`~22 MB` at 60 cards, `~105 MB` at 300 cards).
 * - High-res `mid_1024` LRU cache (up to 6 slots, `~33 MB`) activates when cards zoom large.
 * - Per-pixel WGSL sRGB -> OKLab ΔE color-match spotlight shader; card-level `spotlightScore`
 *   fallback on `Canvas2D`.
 * - Falls back automatically to `Canvas2D` when `navigator.gpu` is absent or `device.lost`
 *   fires, with idle-gated WebGPU rebuild (up to 3 attempts) + manual retry.
 */
import { hexToOkLab } from '../harvest/oklab-color.js';
import type {
  HarvestStageEdge,
  HarvestStageGroup,
  HarvestStageNode,
  PasteboardImageSource,
  PasteboardSpotlightConfig,
} from './pasteboard-types.js';
import type { SpatialViewportSnapshot } from './spatial-viewport-controller.js';

export type PasteboardRenderBackend = 'webgpu' | 'canvas2d' | 'uninitialized';

export interface PasteboardPlaneRenderParams {
  readonly viewport: SpatialViewportSnapshot;
  readonly groups: readonly HarvestStageGroup[];
  readonly nodes: readonly HarvestStageNode[];
  readonly edges: readonly HarvestStageEdge[];
  readonly selectedCardIds: ReadonlySet<string>;
  readonly hoveredCardId: string | null;
  readonly selectedEdgeId?: string | null;
  readonly hoveredEdgeId?: string | null;
  readonly spotlight: PasteboardSpotlightConfig | null;
  readonly isDarkTheme: boolean;
  readonly gpuIdle: boolean;
}

const THUMB_TILE_SIZE = 256;
const CHUNK_LAYER_COUNT = 64;
const MAX_CHUNKS = 5; // Up to 320 cards
const THUMB_MIP_LEVELS = 9; // 256 -> 1
const MAX_HIRES_LRU_SLOTS = 6;
const HIRES_PROMOTION_WIDTH_PX = 320;
const MAX_IDLE_REBUILD_ATTEMPTS = 3;

const CARD_QUAD_WGSL = /* wgsl */ `
struct CardUniforms {
  screen: vec4<f32>,      // x: vw, y: vh, z: panX, w: panY
  nodeRect: vec4<f32>,    // x: wx, y: wy, z: ww, w: wh
  uvBounds: vec4<f32>,    // x: uMax, y: vMax, z: layerIndex, w: zoom
  style: vec4<f32>,       // x: opacity, y: spotlightEnabled, z: threshold, w: selected
  targetLab: vec4<f32>,   // xyz: target OKLab, w: hovered
};

@group(0) @binding(0) var<uniform> u: CardUniforms;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var thumbArray: texture_2d_array<f32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localUv: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) idx: u32) -> VsOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(1.0, 1.0)
  );
  let uv = corners[idx];
  let sx = (u.nodeRect.x + uv.x * u.nodeRect.z) * u.uvBounds.w + u.screen.z;
  let sy = (u.nodeRect.y + uv.y * u.nodeRect.w) * u.uvBounds.w + u.screen.w;
  let ndcX = (sx / max(1.0, u.screen.x)) * 2.0 - 1.0;
  let ndcY = 1.0 - (sy / max(1.0, u.screen.y)) * 2.0;

  var out: VsOut;
  out.pos = vec4<f32>(ndcX, ndcY, 0.0, 1.0);
  out.localUv = uv;
  return out;
}

fn srgbToLinear(c: vec3<f32>) -> vec3<f32> {
  return pow(max(c, vec3<f32>(0.0)), vec3<f32>(2.2));
}

fn rgbToOkLab(rgb: vec3<f32>) -> vec3<f32> {
  let lin = srgbToLinear(rgb);
  let l = 0.4122214708 * lin.r + 0.5363325363 * lin.g + 0.0514459929 * lin.b;
  let m = 0.2119034982 * lin.r + 0.6806995451 * lin.g + 0.1073969566 * lin.b;
  let s = 0.0883024619 * lin.r + 0.2817188376 * lin.g + 0.6299787005 * lin.b;
  let l_ = pow(max(l, 0.0), 1.0 / 3.0);
  let m_ = pow(max(m, 0.0), 1.0 / 3.0);
  let s_ = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3<f32>(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let sampleUv = clamp(in.localUv * u.uvBounds.xy, vec2<f32>(0.001), max(vec2<f32>(0.002), u.uvBounds.xy - vec2<f32>(0.001)));
  let layer = i32(u.uvBounds.z);
  var color = textureSampleLevel(thumbArray, samp, sampleUv, layer, 0.0).rgb;

  if (u.style.y > 0.5) {
    let lab = rgbToOkLab(color);
    let dist = length(lab - u.targetLab.xyz);
    let matchFactor = 1.0 - smoothstep(u.style.z * 0.65, max(0.01, u.style.z), dist);
    let luma = dot(color, vec3<f32>(0.2126, 0.7152, 0.0722));
    color = mix(vec3<f32>(luma) * 0.35, color, matchFactor);
  }

  return vec4<f32>(color, u.style.x);
}
`;

interface ThumbChunkSlot {
  readonly chunkIndex: number;
  readonly layerIndex: number;
  readonly uMax: number;
  readonly vMax: number;
}

interface HiResLruEntry {
  readonly key: string;
  readonly bitmap: ImageBitmap;
  lastUsed: number;
}

export class PasteboardGpuPlane {
  readonly #canvas: HTMLCanvasElement;
  readonly #imageSource: PasteboardImageSource;
  readonly #onNeedsRedraw: () => void;
  readonly #onBackendChange?: (backend: PasteboardRenderBackend, rebuildAttempts: number) => void;

  #backend: PasteboardRenderBackend = 'uninitialized';
  #ctx2d: CanvasRenderingContext2D | null = null;
  #device: GPUDevice | null = null;
  #gpuContext: GPUCanvasContext | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #sampler: GPUSampler | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #format: GPUTextureFormat = 'bgra8unorm';
  #chunks: GPUTexture[] = [];
  #slotByKey = new Map<string, ThumbChunkSlot>();
  #nextSlotIndex = 0;

  #thumbBitmapCache = new Map<string, ImageBitmap>();
  #hiResLru = new Map<string, HiResLruEntry>();
  #pendingThumbLoads = new Set<string>();
  #pendingHiResLoads = new Set<string>();
  #tick = 0;
  #rebuildAttempts = 0;
  #waitingForIdleRebuild = false;

  readonly #freeSlots: { readonly chunkIndex: number; readonly layerIndex: number }[] = [];
  readonly #missingThumbKeys = new Set<string>();
  readonly #missingHiResKeys = new Set<string>();

  constructor(options: {
    readonly canvas: HTMLCanvasElement;
    readonly imageSource: PasteboardImageSource;
    readonly onNeedsRedraw: () => void;
    readonly onBackendChange?: (backend: PasteboardRenderBackend, rebuildAttempts: number) => void;
  }) {
    this.#canvas = options.canvas;
    this.#imageSource = options.imageSource;
    this.#onNeedsRedraw = options.onNeedsRedraw;
    this.#onBackendChange = options.onBackendChange;
  }

  /**
   * Reclaims texture-array slots and cached bitmaps whose keys are no longer active
   * (e.g. when toggling `Studio Generations` off or switching Harvest Projects).
   */
  pruneUnusedSlots(activeKeys: ReadonlySet<string>): void {
    for (const [key, slot] of this.#slotByKey) {
      if (activeKeys.has(key)) continue;
      this.#slotByKey.delete(key);
      this.#freeSlots.push({ chunkIndex: slot.chunkIndex, layerIndex: slot.layerIndex });
    }
    for (const [key, bitmap] of this.#thumbBitmapCache) {
      if (activeKeys.has(key)) continue;
      this.#thumbBitmapCache.delete(key);
      bitmap.close();
    }
    for (const [key, entry] of this.#hiResLru) {
      if (activeKeys.has(key)) continue;
      this.#hiResLru.delete(key);
      entry.bitmap.close();
    }
    for (const key of this.#missingThumbKeys) {
      if (!activeKeys.has(key)) this.#missingThumbKeys.delete(key);
    }
    for (const key of this.#missingHiResKeys) {
      if (!activeKeys.has(key)) this.#missingHiResKeys.delete(key);
    }
  }

  /**
   * Invalidates a negative lookup cache entry so updated snapshots or proxies reload cleanly.
   */
  invalidateMissingKey(key: string): void {
    this.#missingThumbKeys.delete(key);
    this.#missingHiResKeys.delete(key);
  }

  get backend(): PasteboardRenderBackend {
    return this.#backend;
  }

  get waitingForIdleRebuild(): boolean {
    return this.#waitingForIdleRebuild;
  }

  get rebuildAttempts(): number {
    return this.#rebuildAttempts;
  }

  async init(): Promise<PasteboardRenderBackend> {
    if (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
      const ok = await this.#tryInitWebGpu();
      if (ok) return 'webgpu';
    }
    this.#activateCanvas2d();
    return 'canvas2d';
  }

  async retryWebGpuNow(): Promise<PasteboardRenderBackend> {
    this.#waitingForIdleRebuild = false;
    this.#rebuildAttempts = 0;
    const ok = await this.#tryInitWebGpu();
    if (ok) {
      this.#onNeedsRedraw();
      return 'webgpu';
    }
    this.#activateCanvas2d();
    return 'canvas2d';
  }

  /** Deterministic test hook for Playwright `device.lost` recovery checks. */
  simulateDeviceLost(): void {
    if (this.#backend !== 'webgpu') {
      this.#waitingForIdleRebuild = true;
      this.#activateCanvas2d();
      this.#onNeedsRedraw();
      return;
    }
    this.#handleDeviceLost();
  }

  #activateCanvas2d(): void {
    this.#device = null;
    this.#gpuContext = null;
    this.#pipeline = null;
    this.#chunks = [];
    this.#slotByKey.clear();
    this.#nextSlotIndex = 0;
    this.#ctx2d = this.#canvas.getContext('2d');
    this.#backend = 'canvas2d';
    this.#onBackendChange?.('canvas2d', this.#rebuildAttempts);
  }

  #handleDeviceLost(): void {
    this.#waitingForIdleRebuild = this.#rebuildAttempts < MAX_IDLE_REBUILD_ATTEMPTS;
    this.#activateCanvas2d();
    this.#onNeedsRedraw();
  }

  async #tryInitWebGpu(): Promise<boolean> {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return false;
      const device = await adapter.requestDevice();
      const context = this.#canvas.getContext('webgpu');
      if (!context) return false;

      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: 'opaque' });

      const module = device.createShaderModule({ code: CARD_QUAD_WGSL });
      const pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vsMain' },
        fragment: {
          module,
          entryPoint: 'fsMain',
          targets: [
            {
              format,
              blend: {
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
                alpha: {
                  srcFactor: 'one',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list' },
      });

      const sampler = device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });

      const uniformBuffer = device.createBuffer({
        size: 80, // 5 vec4<f32> = 80 bytes
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      void device.lost.then(() => {
        if (this.#device === device) {
          this.#handleDeviceLost();
        }
      });

      this.#device = device;
      this.#gpuContext = context;
      this.#pipeline = pipeline;
      this.#sampler = sampler;
      this.#uniformBuffer = uniformBuffer;
      this.#format = format;
      this.#chunks = [];
      this.#slotByKey.clear();
      this.#nextSlotIndex = 0;
      this.#backend = 'webgpu';
      this.#waitingForIdleRebuild = false;
      this.#onBackendChange?.('webgpu', this.#rebuildAttempts);

      // Re-upload cached thumbnail bitmaps into fresh texture_2d_array chunks
      for (const [key, bitmap] of this.#thumbBitmapCache) {
        this.#uploadThumbToChunk(key, bitmap);
      }
      return true;
    } catch {
      return false;
    }
  }

  #ensureChunk(chunkIndex: number): GPUTexture | null {
    if (!this.#device || chunkIndex >= MAX_CHUNKS) return null;
    while (this.#chunks.length <= chunkIndex) {
      const texture = this.#device.createTexture({
        size: {
          width: THUMB_TILE_SIZE,
          height: THUMB_TILE_SIZE,
          depthOrArrayLayers: CHUNK_LAYER_COUNT,
        },
        mipLevelCount: THUMB_MIP_LEVELS,
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.#chunks.push(texture);
    }
    return this.#chunks[chunkIndex] ?? null;
  }

  #uploadThumbToChunk(key: string, bitmap: ImageBitmap): ThumbChunkSlot | null {
    if (!this.#device) return null;
    const existing = this.#slotByKey.get(key);
    if (existing) return existing;

    const reused = this.#freeSlots.pop();
    const slotIndex = this.#nextSlotIndex;
    const chunkIndex = reused ? reused.chunkIndex : Math.floor(slotIndex / CHUNK_LAYER_COUNT);
    const layerIndex = reused ? reused.layerIndex : slotIndex % CHUNK_LAYER_COUNT;
    const texture = this.#ensureChunk(chunkIndex);
    if (!texture) return null;

    const copyW = Math.min(THUMB_TILE_SIZE, Math.max(1, bitmap.width));
    const copyH = Math.min(THUMB_TILE_SIZE, Math.max(1, bitmap.height));

    try {
      this.#device.queue.copyExternalImageToTexture(
        { source: bitmap },
        { texture, mipLevel: 0, origin: { x: 0, y: 0, z: layerIndex } },
        { width: copyW, height: copyH, depthOrArrayLayers: 1 },
      );
      const slot: ThumbChunkSlot = {
        chunkIndex,
        layerIndex,
        uMax: copyW / THUMB_TILE_SIZE,
        vMax: copyH / THUMB_TILE_SIZE,
      };
      this.#slotByKey.set(key, slot);
      if (!reused) {
        this.#nextSlotIndex += 1;
      }
      return slot;
    } catch {
      if (reused) this.#freeSlots.push(reused);
      return null;
    }
  }

  #requestThumb(key: string): void {
    if (
      !key ||
      this.#thumbBitmapCache.has(key) ||
      this.#missingThumbKeys.has(key) ||
      this.#pendingThumbLoads.has(key)
    ) {
      return;
    }
    this.#pendingThumbLoads.add(key);
    void this.#imageSource
      .getThumbBitmap(key)
      .then((bitmap) => {
        this.#pendingThumbLoads.delete(key);
        if (!bitmap) {
          this.#missingThumbKeys.add(key);
          return;
        }
        this.#thumbBitmapCache.set(key, bitmap);
        if (this.#backend === 'webgpu') {
          this.#uploadThumbToChunk(key, bitmap);
        }
        this.#onNeedsRedraw();
      })
      .catch(() => {
        this.#pendingThumbLoads.delete(key);
        this.#missingThumbKeys.add(key);
      });
  }

  #requestHiRes(key: string): void {
    if (
      !key ||
      this.#hiResLru.has(key) ||
      this.#missingHiResKeys.has(key) ||
      this.#pendingHiResLoads.has(key)
    ) {
      return;
    }
    this.#pendingHiResLoads.add(key);
    void this.#imageSource
      .getHiResBitmap(key)
      .then((bitmap) => {
        this.#pendingHiResLoads.delete(key);
        if (!bitmap) {
          this.#missingHiResKeys.add(key);
          return;
        }
        this.#tick += 1;
        this.#hiResLru.set(key, { key, bitmap, lastUsed: this.#tick });
        while (this.#hiResLru.size > MAX_HIRES_LRU_SLOTS) {
          let oldestKey: string | null = null;
          let oldestTick = Number.POSITIVE_INFINITY;
          for (const [k, entry] of this.#hiResLru) {
            if (entry.lastUsed < oldestTick) {
              oldestTick = entry.lastUsed;
              oldestKey = k;
            }
          }
          if (!oldestKey) break;
          const evicted = this.#hiResLru.get(oldestKey);
          this.#hiResLru.delete(oldestKey);
          evicted?.bitmap.close();
        }
        this.#onNeedsRedraw();
      })
      .catch(() => {
        this.#pendingHiResLoads.delete(key);
        this.#missingHiResKeys.add(key);
      });
  }

  render(params: PasteboardPlaneRenderParams): void {
    if (
      this.#waitingForIdleRebuild &&
      params.gpuIdle &&
      this.#rebuildAttempts < MAX_IDLE_REBUILD_ATTEMPTS
    ) {
      this.#rebuildAttempts += 1;
      this.#waitingForIdleRebuild = false;
      void this.#tryInitWebGpu().then((ok) => {
        if (!ok && this.#rebuildAttempts < MAX_IDLE_REBUILD_ATTEMPTS) {
          this.#waitingForIdleRebuild = true;
        }
        this.#onNeedsRedraw();
      });
    }

    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const widthPx = Math.max(1, Math.round(params.viewport.viewportWidth * dpr));
    const heightPx = Math.max(1, Math.round(params.viewport.viewportHeight * dpr));
    if (this.#canvas.width !== widthPx || this.#canvas.height !== heightPx) {
      this.#canvas.width = widthPx;
      this.#canvas.height = heightPx;
    }

    for (const node of params.nodes) {
      this.#requestThumb(node.imageKey);
      const screenW = node.width * params.viewport.zoom;
      if (screenW >= HIRES_PROMOTION_WIDTH_PX) {
        this.#requestHiRes(node.imageKey);
      }
    }

    if (this.#backend === 'webgpu' && this.#device && this.#gpuContext && this.#pipeline) {
      this.#renderWebGpu(params);
    } else {
      this.#renderCanvas2d(params, dpr);
    }
  }

  #renderWebGpu(params: PasteboardPlaneRenderParams): void {
    const device = this.#device;
    const gpuContext = this.#gpuContext;
    const pipeline = this.#pipeline;
    const sampler = this.#sampler;
    const uniformBuffer = this.#uniformBuffer;
    if (!device || !gpuContext || !pipeline || !sampler || !uniformBuffer) return;

    const targetLab = params.spotlight ? hexToOkLab(params.spotlight.targetHex) : null;
    const bg = params.isDarkTheme
      ? { r: 0.08, g: 0.085, b: 0.095, a: 1 }
      : { r: 0.96, g: 0.962, b: 0.97, a: 1 };

    const encoder = device.createCommandEncoder();
    const view = gpuContext.getCurrentTexture().createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view,
          clearValue: bg,
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.setPipeline(pipeline);

    const { viewportWidth: vw, viewportHeight: vh, panX, panY, zoom } = params.viewport;
    const uniformData = new Float32Array(20);

    for (const node of params.nodes) {
      const slot = this.#slotByKey.get(node.imageKey);
      if (!slot) continue;
      const chunk = this.#chunks[slot.chunkIndex];
      if (!chunk) continue;

      uniformData[0] = vw;
      uniformData[1] = vh;
      uniformData[2] = panX;
      uniformData[3] = panY;
      uniformData[4] = node.x;
      uniformData[5] = node.y;
      uniformData[6] = node.width;
      uniformData[7] = node.height;
      uniformData[8] = slot.uMax;
      uniformData[9] = slot.vMax;
      uniformData[10] = slot.layerIndex;
      uniformData[11] = zoom;
      uniformData[12] = node.opacity;
      uniformData[13] = targetLab ? 1 : 0;
      uniformData[14] = params.spotlight?.threshold ?? 0.14;
      uniformData[15] = params.selectedCardIds.has(node.id) ? 1 : 0;
      uniformData[16] = targetLab?.L ?? 0;
      uniformData[17] = targetLab?.a ?? 0;
      uniformData[18] = targetLab?.b ?? 0;
      uniformData[19] = params.hoveredCardId === node.id ? 1 : 0;

      device.queue.writeBuffer(uniformBuffer, 0, uniformData);
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: sampler },
          { binding: 2, resource: chunk.createView({ dimension: '2d-array' }) },
        ],
      });
      pass.setBindGroup(0, bindGroup);
      pass.draw(6);
    }

    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  #renderCanvas2d(params: PasteboardPlaneRenderParams, dpr: number): void {
    const ctx = this.#ctx2d ?? this.#canvas.getContext('2d');
    if (!ctx) return;
    this.#ctx2d = ctx;

    const { viewportWidth: vw, viewportHeight: vh, panX, panY, zoom } = params.viewport;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = params.isDarkTheme ? '#14161a' : '#f4f5f7';
    ctx.fillRect(0, 0, vw, vh);

    // Subtle world grid
    const gridStep = 40 * zoom;
    if (gridStep >= 14) {
      ctx.fillStyle = params.isDarkTheme ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.08)';
      const offsetX = ((panX % gridStep) + gridStep) % gridStep;
      const offsetY = ((panY % gridStep) + gridStep) % gridStep;
      for (let x = offsetX; x < vw; x += gridStep) {
        for (let y = offsetY; y < vh; y += gridStep) {
          ctx.fillRect(x, y, 1.5, 1.5);
        }
      }
    }

    // Collection frames
    for (const group of params.groups) {
      const gx = group.x * zoom + panX;
      const gy = group.y * zoom + panY;
      const gw = group.width * zoom;
      const gh = group.height * zoom;
      ctx.save();
      ctx.strokeStyle = group.accentColor ?? (params.isDarkTheme ? '#334155' : '#cbd5e1');
      ctx.fillStyle = params.isDarkTheme ? 'rgba(30,41,59,0.28)' : 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.5;
      if (group.virtual) {
        ctx.setLineDash([8, 6]);
      }
      ctx.beginPath();
      ctx.roundRect(gx, gy, gw, gh, 10);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '600 12px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = params.isDarkTheme ? '#cbd5e1' : '#334155';
      ctx.fillText(group.title, gx + 12, gy + 20);
      ctx.restore();
    }

    // Entity connection edges
    const nodeById = new Map<string, HarvestStageNode>();
    for (const n of params.nodes) nodeById.set(n.id, n);
    for (const edge of params.edges) {
      const from = nodeById.get(edge.fromNodeId);
      const to = nodeById.get(edge.toNodeId);
      if (!from || !to) continue;
      const x1 = (from.x + from.width / 2) * zoom + panX;
      const y1 = (from.y + from.height / 2) * zoom + panY;
      const x2 = (to.x + to.width / 2) * zoom + panX;
      const y2 = (to.y + to.height / 2) * zoom + panY;
      const cx1 = (x1 + x2) / 2;
      const cy1 = y1;
      const cx2 = (x1 + x2) / 2;
      const cy2 = y2;
      const isSelected = params.selectedEdgeId === edge.id;
      const isHovered = params.hoveredEdgeId === edge.id;
      ctx.save();
      if (isSelected || isHovered) {
        ctx.strokeStyle = isSelected
          ? 'rgba(59, 130, 246, 0.32)'
          : 'rgba(59, 130, 246, 0.18)';
        ctx.lineWidth = isSelected ? 8 : 6;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.bezierCurveTo(cx1, cy1, cx2, cy2, x2, y2);
        ctx.stroke();
      }
      ctx.strokeStyle = edge.color;
      ctx.lineWidth = isSelected ? 3 : isHovered ? 2.5 : edge.entities.length > 1 ? 2 : 1.5;
      if (edge.dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo(cx1, cy1, cx2, cy2, x2, y2);
      ctx.stroke();

      // Midpoint count pill for multi-entity or active edges
      if (edge.entities.length > 1 || isHovered || isSelected) {
        const mx = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2;
        const my = 0.125 * y1 + 0.375 * cy1 + 0.375 * cy2 + 0.125 * y2;
        const label = String(edge.entities.length);
        ctx.setLineDash([]);
        ctx.font = '700 10px system-ui, -apple-system, sans-serif';
        const r = 9;
        ctx.fillStyle = params.isDarkTheme ? '#0f172a' : '#ffffff';
        ctx.strokeStyle = isSelected ? '#3b82f6' : edge.color;
        ctx.lineWidth = isSelected ? 2 : 1.5;
        ctx.beginPath();
        ctx.arc(mx, my, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = params.isDarkTheme ? '#f8fafc' : '#0f172a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, mx, my + 0.5);
      }
      ctx.restore();
    }

    // Viewport-culled card quads
    for (const node of params.nodes) {
      const sx = node.x * zoom + panX;
      const sy = node.y * zoom + panY;
      const sw = node.width * zoom;
      const sh = node.height * zoom;
      if (sx + sw < -24 || sy + sh < -24 || sx > vw + 24 || sy > vh + 24) continue;

      ctx.save();
      let alpha = node.opacity;
      if (params.spotlight) {
        alpha *= 0.22 + 0.78 * Math.max(0, Math.min(1, node.spotlightScore));
      }
      ctx.globalAlpha = Math.max(0.12, Math.min(1, alpha));

      const hiRes = sw >= HIRES_PROMOTION_WIDTH_PX ? this.#hiResLru.get(node.imageKey) : undefined;
      if (hiRes) {
        this.#tick += 1;
        hiRes.lastUsed = this.#tick;
      }
      const bitmap = hiRes?.bitmap ?? this.#thumbBitmapCache.get(node.imageKey);

      ctx.fillStyle = params.isDarkTheme ? '#1e293b' : '#e2e8f0';
      ctx.fillRect(sx, sy, sw, sh);
      if (bitmap) {
        ctx.drawImage(bitmap, sx, sy, sw, sh);
      }

      // Selection / hover border
      const selected = params.selectedCardIds.has(node.id);
      const hovered = params.hoveredCardId === node.id;
      ctx.strokeStyle = selected
        ? '#3b82f6'
        : hovered
          ? '#60a5fa'
          : params.isDarkTheme
            ? '#334155'
            : '#cbd5e1';
      ctx.lineWidth = selected ? 2.5 : hovered ? 1.5 : 1;
      ctx.strokeRect(sx, sy, sw, sh);

      // Read-only element bbox wireframes
      for (const box of node.overlayBoxes) {
        const [y0, x0, y1, x1] = box.bbox;
        const bx = sx + (x0 / 1000) * sw;
        const by = sy + (y0 / 1000) * sh;
        const bw = ((x1 - x0) / 1000) * sw;
        const bh = ((y1 - y0) / 1000) * sh;
        ctx.strokeStyle = box.selected ? '#f59e0b' : box.color;
        ctx.lineWidth = box.selected ? 2 : 1;
        ctx.strokeRect(bx, by, bw, bh);
      }
      ctx.restore();
    }
  }

  getFormat(): GPUTextureFormat {
    return this.#format;
  }

  dispose(): void {
    for (const entry of this.#hiResLru.values()) {
      entry.bitmap.close();
    }
    this.#hiResLru.clear();
    for (const bitmap of this.#thumbBitmapCache.values()) {
      bitmap.close();
    }
    this.#thumbBitmapCache.clear();
    for (const chunk of this.#chunks) {
      chunk.destroy();
    }
    this.#chunks = [];
    this.#uniformBuffer?.destroy();
    this.#uniformBuffer = null;
    this.#device = null;
    this.#gpuContext = null;
    this.#pipeline = null;
  }
}
