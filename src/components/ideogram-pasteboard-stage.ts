/**
 * Concrete `/harvest` Hybrid WebGPU/JIT-DOM spatial pasteboard (`<ideogram-pasteboard-stage>`).
 *
 * - Bottom `<canvas>` renders chunked `texture_2d_array<f32>` thumbnails, LRU `mid_1024`
 *   proxies, OKLab spotlight, Collection frames, read-only bbox wireframes, and Bezier
 *   entity threads (with `Canvas2D` fallback and idle-gated `device.lost` recovery).
 * - Top synchronized JIT DOM overlay mounts `@en-reve/*` controls for at most 24 active
 *   cards (`focused/selected > hovered > closest to viewport center`).
 * - Spatial ARIA focus proxies support full keyboard navigation (`Tab`, Arrow keys,
 *   `Enter`, `Space`, `Esc`). Element bboxes are read-only selectable in Phase 2.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import {
  PasteboardGpuPlane,
  type PasteboardRenderBackend,
} from '../canvas/pasteboard-gpu-plane.js';
import type {
  HarvestStageEdge,
  HarvestStageElementSelection,
  HarvestStageGroup,
  HarvestStageNode,
  PasteboardImageSource,
  PasteboardSpotlightConfig,
} from '../canvas/pasteboard-types.js';
import { SpatialViewportController } from '../canvas/spatial-viewport-controller.js';

const MAX_MOUNTED_CARD_OVERLAYS = 24;

export class IdeogramPasteboardStage extends LitElement {
  static override properties = {
    groups: { attribute: false },
    nodes: { attribute: false },
    edges: { attribute: false },
    selectedCardIds: { attribute: false },
    selectedElementRef: { attribute: false },
    selectedEdgeId: { attribute: false },
    spotlight: { attribute: false },
    imageSource: { attribute: false },
    isDarkTheme: { type: Boolean },
    gpuIdle: { type: Boolean },
    _hoveredCardId: { state: true },
    _hoveredEdgeId: { state: true },
    _edgeTooltipPos: { state: true },
    _backend: { state: true },
    _waitingForIdleRebuild: { state: true },
    _zoomPct: { state: true },
    _dropHover: { state: true },
    _focusedCardId: { state: true },
  };

  declare groups: readonly HarvestStageGroup[];
  declare nodes: readonly HarvestStageNode[];
  declare edges: readonly HarvestStageEdge[];
  declare selectedCardIds: ReadonlySet<string>;
  declare selectedElementRef: HarvestStageElementSelection | null;
  declare selectedEdgeId: string | null;
  declare spotlight: PasteboardSpotlightConfig | null;
  declare imageSource: PasteboardImageSource | null;
  declare isDarkTheme: boolean;
  declare gpuIdle: boolean;

  declare _hoveredCardId: string | null;
  declare _hoveredEdgeId: string | null;
  declare _edgeTooltipPos: { readonly x: number; readonly y: number } | null;
  declare _backend: PasteboardRenderBackend;
  declare _waitingForIdleRebuild: boolean;
  declare _zoomPct: number;
  declare _dropHover: boolean;
  declare _focusedCardId: string | null;

  readonly viewport = new SpatialViewportController();
  #plane: PasteboardGpuPlane | null = null;
  #resizeObserver: ResizeObserver | null = null;
  #detachPinch: (() => void) | null = null;
  #rafId: number | null = null;
  #draggingCard: {
    readonly pointerId: number;
    readonly cardId: string;
    readonly startX: number;
    readonly startY: number;
    readonly origPositions: Map<string, { x: number; y: number }>;
  } | null = null;
  #panning: {
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
  } | null = null;
  #spaceHeld = false;

  constructor() {
    super();
    this.groups = [];
    this.nodes = [];
    this.edges = [];
    this.selectedCardIds = new Set();
    this.selectedElementRef = null;
    this.selectedEdgeId = null;
    this.spotlight = null;
    this.imageSource = null;
    this.isDarkTheme = false;
    this.gpuIdle = true;
    this._hoveredCardId = null;
    this._hoveredEdgeId = null;
    this._edgeTooltipPos = null;
    this._backend = 'uninitialized';
    this._waitingForIdleRebuild = false;
    this._zoomPct = 100;
    this._dropHover = false;
    this._focusedCardId = null;
  }

  static override styles = css`
    :host {
      display: block;
      position: relative;
      inline-size: 100%;
      block-size: 100%;
      overflow: hidden;
      background: var(--en-color-surface-subtle, #f4f5f7);
      user-select: none;
      touch-action: none;
      outline: none;
    }

    canvas {
      display: block;
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      pointer-events: auto;
    }

    canvas[data-hover-edge='true'] {
      cursor: pointer;
    }

    .edge-tooltip {
      position: absolute;
      z-index: 30;
      pointer-events: none;
      max-inline-size: 320px;
      padding: 0.4rem 0.6rem;
      border-radius: var(--en-radius-control, 6px);
      background: var(--en-color-surface-raised, #fff);
      border: 1px solid var(--en-color-line, #cbd5e1);
      box-shadow: 0 6px 18px rgba(15, 23, 42, 0.14);
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
      font-size: 0.74rem;
      line-height: 1.35;
      color: var(--en-color-text, #0f172a);
      transform: translate(12px, 12px);
    }

    .edge-tooltip-hint {
      display: block;
      margin-top: 0.15rem;
      font-size: 0.67rem;
      color: var(--en-color-text-muted, #64748b);
    }

    .overlay-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
    }

    .virtual-group-frame {
      position: absolute;
      inset-block-start: 0;
      inset-inline-start: 0;
      border: 1.5px dashed color-mix(in srgb, var(--en-color-focus) 70%, var(--en-color-line));
      border-radius: 10px;
      pointer-events: none;
      box-sizing: border-box;
    }

    .virtual-group-title {
      position: absolute;
      inset-block-start: -24px;
      inset-inline-start: 0;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
      color: var(--en-color-text);
      background: color-mix(in srgb, var(--en-color-surface) 92%, transparent);
      border: 1px dashed color-mix(in srgb, var(--en-color-focus) 60%, var(--en-color-line));
      white-space: nowrap;
    }

    .card-anchor {
      position: absolute;
      top: 0;
      left: 0;
      transform-origin: 0 0;
      pointer-events: none;
    }

    .card-chrome {
      position: absolute;
      inset: 0;
      border-radius: 6px;
      pointer-events: none;
      box-sizing: border-box;
    }

    .card-header {
      position: absolute;
      left: 0;
      bottom: calc(100% + 4px);
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      max-inline-size: 240px;
      padding: 0.15rem 0.4rem;
      border-radius: 4px;
      background: color-mix(in srgb, var(--en-color-surface-raised, #fff) 92%, transparent);
      border: 1px solid var(--en-color-line, #cbd5e1);
      color: var(--en-color-text, #0f172a);
      font-size: 0.7rem;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: auto;
    }

    .card-palette {
      position: absolute;
      left: 4px;
      right: 4px;
      bottom: 4px;
      display: flex;
      gap: 2px;
      height: 5px;
      border-radius: 3px;
      overflow: hidden;
      pointer-events: none;
    }

    .card-swatch {
      flex: 1 1 0;
      min-width: 4px;
    }

    .bbox-hit {
      position: absolute;
      border: 1.5px solid transparent;
      background: transparent;
      cursor: pointer;
      padding: 0;
      pointer-events: auto;
    }

    .bbox-hit:hover {
      border-color: var(--en-color-action, #2563eb);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 10%, transparent);
    }

    .bbox-hit[data-selected='true'] {
      border-color: #f59e0b;
      background: color-mix(in srgb, #f59e0b 14%, transparent);
    }

    .bbox-hit:focus-visible {
      outline: 2px solid var(--en-color-action, #2563eb);
      outline-offset: 1px;
    }

    .stage-hud {
      position: absolute;
      right: 0.75rem;
      bottom: 0.75rem;
      display: flex;
      align-items: center;
      gap: 0.4rem;
      z-index: 4;
      pointer-events: auto;
    }

    .backend-pill {
      padding: 0.22rem 0.5rem;
      border-radius: 4px;
      font-size: 0.68rem;
      font-weight: 600;
      background: var(--en-color-surface-raised, #fff);
      border: 1px solid var(--en-color-line, #cbd5e1);
      color: var(--en-color-text-muted, #475569);
    }

    .aria-proxies {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    .drop-veil {
      position: absolute;
      inset: 0.75rem;
      border: 2px dashed var(--en-color-action, #2563eb);
      border-radius: 12px;
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 8%, transparent);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 0.95rem;
      font-weight: 650;
      color: var(--en-color-action, #2563eb);
      pointer-events: none;
      z-index: 8;
    }
  `;

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.#onWindowKeyDown);
      window.addEventListener('keyup', this.#onWindowKeyUp);
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.#onWindowKeyDown);
      window.removeEventListener('keyup', this.#onWindowKeyUp);
    }
    this.#detachPinch?.();
    this.#detachPinch = null;
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    if (this.#rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
    this.#plane?.dispose();
    this.#plane = null;
  }

  protected override firstUpdated(): void {
    const canvas = this.renderRoot.querySelector('canvas');
    if (!canvas) return;

    this.#initViewportTracking();
    this.#detachPinch = this.viewport.attachPointerAndPinchHandlers(this, () => {
      this.#syncZoomPct();
      this.#scheduleRender();
      this.#emitViewportChange();
    });

    const source: PasteboardImageSource = this.imageSource ?? {
      getThumbBitmap: async () => null,
      getHiResBitmap: async () => null,
    };
    this.#plane = new PasteboardGpuPlane({
      canvas,
      imageSource: source,
      onNeedsRedraw: () => this.#scheduleRender(),
      onBackendChange: (backend) => {
        this._backend = backend;
        this._waitingForIdleRebuild = this.#plane?.waitingForIdleRebuild ?? false;
        this.dispatchEvent(
          new CustomEvent('pasteboard-backend-change', {
            detail: { backend, waitingForIdleRebuild: this._waitingForIdleRebuild },
            bubbles: true,
            composed: true,
          }),
        );
      },
    });
    void this.#plane.init().then(() => {
      this.#scheduleRender();
    });
  }

  protected override updated(changed: Map<string, unknown>): void {
    if (
      changed.has('nodes') ||
      changed.has('groups') ||
      changed.has('edges') ||
      changed.has('selectedCardIds') ||
      changed.has('selectedElementRef') ||
      changed.has('selectedEdgeId') ||
      changed.has('spotlight') ||
      changed.has('isDarkTheme') ||
      changed.has('gpuIdle') ||
      changed.has('_hoveredCardId') ||
      changed.has('_hoveredEdgeId')
    ) {
      this.#scheduleRender();
    }
  }

  get renderBackend(): PasteboardRenderBackend {
    return this._backend;
  }

  fitAll(): void {
    this.viewport.fitAll(this.nodes, 56);
    this.#syncZoomPct();
    this.#scheduleRender();
    this.#emitViewportChange();
  }

  focusCard(cardId: string): void {
    const node = this.nodes.find((n) => n.id === cardId);
    if (!node) return;
    this.viewport.fitBounds({ x: node.x, y: node.y, width: node.width, height: node.height }, 96);
    this._focusedCardId = cardId;
    this.#syncZoomPct();
    this.#scheduleRender();
    this.#emitViewportChange();
  }

  fitGroup(groupId: string): void {
    const group = this.groups.find((g) => g.id === groupId);
    if (!group) return;
    this.viewport.fitBounds(
      { x: group.x, y: group.y, width: group.width, height: group.height },
      56,
    );
    this.#syncZoomPct();
    this.#scheduleRender();
    this.#emitViewportChange();
  }

  pruneUnusedSlots(activeKeys: ReadonlySet<string>): void {
    this.#plane?.pruneUnusedSlots(activeKeys);
  }

  invalidateMissingKey(key: string): void {
    this.#plane?.invalidateMissingKey(key);
  }

  async retryGpuAcceleration(): Promise<void> {
    if (!this.#plane) return;
    await this.#plane.retryWebGpuNow();
    this._waitingForIdleRebuild = this.#plane.waitingForIdleRebuild;
    this.#scheduleRender();
  }

  /** Deterministic Playwright test hook for WebGPU `device.lost` recovery checks. */
  simulateDeviceLostForTest(): void {
    this.#plane?.simulateDeviceLost();
    this._waitingForIdleRebuild = this.#plane?.waitingForIdleRebuild ?? false;
    this.#scheduleRender();
  }

  #initViewportTracking(): void {
    const rect = this.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.viewport.setViewportSize(rect.width, rect.height);
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.#resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        this.viewport.setViewportSize(entry.contentRect.width, entry.contentRect.height);
        this.#scheduleRender();
      });
      this.#resizeObserver.observe(this);
    }
  }

  #syncZoomPct(): void {
    this._zoomPct = Math.round(this.viewport.zoom.get() * 100);
  }

  #emitViewportChange(): void {
    this.dispatchEvent(
      new CustomEvent('pasteboard-viewport-change', {
        detail: this.viewport.snapshot.get(),
        bubbles: true,
        composed: true,
      }),
    );
  }

  #scheduleRender(): void {
    if (this.#rafId !== null || typeof requestAnimationFrame !== 'function') return;
    this.#rafId = requestAnimationFrame(() => {
      this.#rafId = null;
      this.#plane?.render({
        viewport: this.viewport.snapshot.get(),
        groups: this.groups,
        nodes: this.nodes,
        edges: this.edges,
        selectedCardIds: this.selectedCardIds,
        hoveredCardId: this._hoveredCardId,
        selectedEdgeId: this.selectedEdgeId,
        hoveredEdgeId: this._hoveredEdgeId,
        spotlight: this.spotlight,
        isDarkTheme: this.isDarkTheme,
        gpuIdle: this.gpuIdle,
      });
      this.#syncOverlayTransforms();
    });
  }

  #syncOverlayTransforms(): void {
    const { panX, panY, zoom } = this.viewport.snapshot.get();
    const anchors = this.renderRoot.querySelectorAll<HTMLElement>('.card-anchor');
    for (const anchor of anchors) {
      const nodeId = anchor.dataset.nodeId;
      const node = this.nodes.find((n) => n.id === nodeId);
      if (!node) continue;
      const sx = node.x * zoom + panX;
      const sy = node.y * zoom + panY;
      anchor.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
      anchor.style.width = `${node.width * zoom}px`;
      anchor.style.height = `${node.height * zoom}px`;
    }
  }

  #selectActiveOverlayNodes(): readonly HarvestStageNode[] {
    const {
      panX,
      panY,
      zoom,
      viewportWidth: vw,
      viewportHeight: vh,
    } = this.viewport.snapshot.get();
    const cx = vw / 2;
    const cy = vh / 2;

    const candidates = this.nodes.filter((node) => {
      const sx = node.x * zoom + panX;
      const sy = node.y * zoom + panY;
      const sw = node.width * zoom;
      const sh = node.height * zoom;
      const visible = sx + sw >= -20 && sy + sh >= -20 && sx <= vw + 20 && sy <= vh + 20;
      if (!visible) return false;
      return (
        this.selectedCardIds.has(node.id) ||
        this._hoveredCardId === node.id ||
        this._focusedCardId === node.id ||
        sw >= 180
      );
    });

    const priorityScore = (node: HarvestStageNode): number => {
      if (this._focusedCardId === node.id || this.selectedCardIds.has(node.id)) return 0;
      if (this._hoveredCardId === node.id) return 1;
      return 2;
    };

    const distToCenter = (node: HarvestStageNode): number => {
      const nx = (node.x + node.width / 2) * zoom + panX;
      const ny = (node.y + node.height / 2) * zoom + panY;
      return Math.hypot(nx - cx, ny - cy);
    };

    return [...candidates]
      .sort((a, b) => {
        const pa = priorityScore(a);
        const pb = priorityScore(b);
        if (pa !== pb) return pa - pb;
        return distToCenter(a) - distToCenter(b);
      })
      .slice(0, MAX_MOUNTED_CARD_OVERLAYS);
  }

  #hitTestNode(clientX: number, clientY: number): HarvestStageNode | null {
    const rect = this.getBoundingClientRect();
    const world = this.viewport.screenToWorld(clientX - rect.left, clientY - rect.top);
    for (let i = this.nodes.length - 1; i >= 0; i -= 1) {
      const node = this.nodes[i];
      if (!node) continue;
      if (
        world.x >= node.x &&
        world.x <= node.x + node.width &&
        world.y >= node.y &&
        world.y <= node.y + node.height
      ) {
        return node;
      }
    }
    return null;
  }

  #hitTestEdge(clientX: number, clientY: number): HarvestStageEdge | null {
    if (this.edges.length === 0) return null;
    const rect = this.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const { panX, panY, zoom } = this.viewport.snapshot.get();
    const nodeById = new Map<string, HarvestStageNode>();
    for (const n of this.nodes) nodeById.set(n.id, n);

    const hitRadiusSq = 9 * 9;
    const steps = 24;
    let bestEdge: HarvestStageEdge | null = null;
    let bestDistSq = hitRadiusSq;

    for (let i = this.edges.length - 1; i >= 0; i -= 1) {
      const edge = this.edges[i]!;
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

      let prevX = x1;
      let prevY = y1;
      for (let s = 1; s <= steps; s += 1) {
        const t = s / steps;
        const mt = 1 - t;
        const bx =
          mt * mt * mt * x1 +
          3 * mt * mt * t * cx1 +
          3 * mt * t * t * cx2 +
          t * t * t * x2;
        const by =
          mt * mt * mt * y1 +
          3 * mt * mt * t * cy1 +
          3 * mt * t * t * cy2 +
          t * t * t * y2;
        const dx = bx - prevX;
        const dy = by - prevY;
        const lenSq = dx * dx + dy * dy;
        const proj =
          lenSq > 0 ? Math.max(0, Math.min(1, ((px - prevX) * dx + (py - prevY) * dy) / lenSq)) : 0;
        const nearX = prevX + proj * dx;
        const nearY = prevY + proj * dy;
        const dSq = (px - nearX) * (px - nearX) + (py - nearY) * (py - nearY);
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          bestEdge = edge;
        }
        prevX = bx;
        prevY = by;
      }
    }
    return bestEdge;
  }

  readonly #onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.code === 'Space' && document.activeElement === this) {
      this.#spaceHeld = true;
    }
  };

  readonly #onWindowKeyUp = (event: KeyboardEvent): void => {
    if (event.code === 'Space') {
      this.#spaceHeld = false;
    }
  };

  #onKeyDown(event: KeyboardEvent): void {
    if (this.nodes.length === 0) return;

    if (event.key === 'Escape') {
      if (this.selectedElementRef) {
        event.stopPropagation();
        this.dispatchEvent(
          new CustomEvent('pasteboard-select-element', {
            detail: null,
            bubbles: true,
            composed: true,
          }),
        );
      }
      return;
    }

    if (event.key === 'Enter' && this.selectedCardIds.size === 1) {
      const firstId = [...this.selectedCardIds][0];
      const card = this.nodes.find((n) => n.id === firstId);
      const firstBox = card?.overlayBoxes[0];
      if (card && firstBox) {
        event.preventDefault();
        this.dispatchEvent(
          new CustomEvent('pasteboard-select-element', {
            detail: { cardId: card.id, elementIndex: firstBox.elementIndex },
            bubbles: true,
            composed: true,
          }),
        );
      }
      return;
    }

    if (
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight' ||
      event.key === 'ArrowUp' ||
      event.key === 'ArrowDown'
    ) {
      if (this.selectedCardIds.size === 0) {
        const first = this.nodes[0];
        if (first) {
          this.dispatchEvent(
            new CustomEvent('pasteboard-select', {
              detail: { cardIds: [first.id] },
              bubbles: true,
              composed: true,
            }),
          );
          this._focusedCardId = first.id;
        }
        return;
      }
      event.preventDefault();
      if (event.shiftKey) {
        const step = 20;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        const editableNodes = this.nodes.filter((n) => !n.readonly);
        const editableIds = new Set(
          [...this.selectedCardIds].filter((id) => editableNodes.some((n) => n.id === id)),
        );
        const moves = this.viewport.nudgeSelection(dx, dy, editableNodes, editableIds);
        if (moves.length > 0) {
          this.dispatchEvent(
            new CustomEvent('pasteboard-move-nodes', {
              detail: { moves },
              bubbles: true,
              composed: true,
            }),
          );
        }
        return;
      }
      // Spatial focus traversal to nearest card in arrow direction
      const currentId = this._focusedCardId ?? [...this.selectedCardIds][0];
      const current = this.nodes.find((n) => n.id === currentId);
      if (!current) return;
      let best: HarvestStageNode | null = null;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const candidate of this.nodes) {
        if (candidate.id === current.id) continue;
        const dx = candidate.x - current.x;
        const dy = candidate.y - current.y;
        const ok =
          (event.key === 'ArrowRight' && dx > 4) ||
          (event.key === 'ArrowLeft' && dx < -4) ||
          (event.key === 'ArrowDown' && dy > 4) ||
          (event.key === 'ArrowUp' && dy < -4);
        if (!ok) continue;
        const d = Math.hypot(dx, dy);
        if (d < bestDist) {
          bestDist = d;
          best = candidate;
        }
      }
      if (best) {
        this._focusedCardId = best.id;
        this.dispatchEvent(
          new CustomEvent('pasteboard-select', {
            detail: { cardIds: [best.id] },
            bubbles: true,
            composed: true,
          }),
        );
      }
    }
  }

  #capturePointer(target: EventTarget | null, pointerId: number): void {
    if (target instanceof HTMLElement && typeof target.setPointerCapture === 'function') {
      try {
        target.setPointerCapture(pointerId);
      } catch {
        // Ignore capture errors on synthetic or already-ended pointers
      }
    }
  }

  #releasePointer(target: EventTarget | null, pointerId: number): void {
    if (
      target instanceof HTMLElement &&
      typeof target.hasPointerCapture === 'function' &&
      typeof target.releasePointerCapture === 'function'
    ) {
      try {
        if (target.hasPointerCapture(pointerId)) {
          target.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors
      }
    }
  }

  #finishPointerInteraction(pointerId: number, target: EventTarget | null): void {
    if (this.#panning && this.#panning.pointerId === pointerId) {
      this.#panning = null;
      this.#emitViewportChange();
    }
    if (this.#draggingCard && this.#draggingCard.pointerId === pointerId) {
      this.#draggingCard = null;
    }
    this.#releasePointer(target, pointerId);
  }

  #onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 && event.button !== 1) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.bbox-hit') || target?.closest('.stage-hud')) return;

    if (event.button === 1 || this.#spaceHeld) {
      this.#panning = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
      this.#capturePointer(event.currentTarget, event.pointerId);
      return;
    }

    const hit = this.#hitTestNode(event.clientX, event.clientY);
    if (!hit) {
      const edgeHit = this.#hitTestEdge(event.clientX, event.clientY);
      if (edgeHit) {
        this._hoveredEdgeId = edgeHit.id;
        this.dispatchEvent(
          new CustomEvent('pasteboard-select-edge', {
            detail: {
              edgeId: edgeHit.id,
              fromNodeId: edgeHit.fromNodeId,
              toNodeId: edgeHit.toNodeId,
              entityIds: edgeHit.entities.map((e) => e.entityId),
            },
            bubbles: true,
            composed: true,
          }),
        );
        return;
      }
      this.#panning = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
      this.#capturePointer(event.currentTarget, event.pointerId);
      this.dispatchEvent(
        new CustomEvent('pasteboard-select', {
          detail: { cardIds: [] },
          bubbles: true,
          composed: true,
        }),
      );
      return;
    }

    const nextIds = event.shiftKey
      ? [...new Set([...this.selectedCardIds, hit.id])]
      : this.selectedCardIds.has(hit.id)
        ? [...this.selectedCardIds]
        : [hit.id];

    this._focusedCardId = hit.id;
    this.dispatchEvent(
      new CustomEvent('pasteboard-select', {
        detail: { cardIds: nextIds },
        bubbles: true,
        composed: true,
      }),
    );

    const origPositions = new Map<string, { x: number; y: number }>();
    for (const id of nextIds) {
      const n = this.nodes.find((node) => node.id === id);
      if (n && !n.readonly) origPositions.set(id, { x: n.x, y: n.y });
    }
    if (origPositions.size === 0) return;
    this.#draggingCard = {
      pointerId: event.pointerId,
      cardId: hit.id,
      startX: event.clientX,
      startY: event.clientY,
      origPositions,
    };
    this.#capturePointer(event.currentTarget, event.pointerId);
  }

  #onPointerMove(event: PointerEvent): void {
    if (this.#panning) {
      if (this.#panning.pointerId !== event.pointerId) return;
      const dx = event.clientX - this.#panning.startX;
      const dy = event.clientY - this.#panning.startY;
      this.#panning = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
      this.viewport.panByScreenDelta(dx, dy);
      this.#scheduleRender();
      return;
    }

    if (this.#draggingCard) {
      if (this.#draggingCard.pointerId !== event.pointerId) return;
      const zoom = this.viewport.zoom.get();
      const dx = (event.clientX - this.#draggingCard.startX) / zoom;
      const dy = (event.clientY - this.#draggingCard.startY) / zoom;
      const moves: { id: string; x: number; y: number }[] = [];
      for (const [id, pos] of this.#draggingCard.origPositions) {
        moves.push({ id, x: Math.round(pos.x + dx), y: Math.round(pos.y + dy) });
      }
      this.dispatchEvent(
        new CustomEvent('pasteboard-move-nodes', {
          detail: { moves },
          bubbles: true,
          composed: true,
        }),
      );
      return;
    }

    const hit = this.#hitTestNode(event.clientX, event.clientY);
    const nextHover = hit?.id ?? null;
    if (nextHover !== this._hoveredCardId) {
      this._hoveredCardId = nextHover;
    }

    if (hit) {
      if (this._hoveredEdgeId !== null) this._hoveredEdgeId = null;
      if (this._edgeTooltipPos !== null) this._edgeTooltipPos = null;
    } else {
      const edgeHit = this.#hitTestEdge(event.clientX, event.clientY);
      if (edgeHit) {
        const rect = this.getBoundingClientRect();
        this._hoveredEdgeId = edgeHit.id;
        this._edgeTooltipPos = {
          x: Math.min(Math.max(8, event.clientX - rect.left), Math.max(8, rect.width - 280)),
          y: Math.min(Math.max(8, event.clientY - rect.top), Math.max(8, rect.height - 64)),
        };
      } else {
        if (this._hoveredEdgeId !== null) this._hoveredEdgeId = null;
        if (this._edgeTooltipPos !== null) this._edgeTooltipPos = null;
      }
    }
  }

  #onPointerLeave(): void {
    if (this._hoveredCardId !== null) this._hoveredCardId = null;
    if (this._hoveredEdgeId !== null) this._hoveredEdgeId = null;
    if (this._edgeTooltipPos !== null) this._edgeTooltipPos = null;
  }

  #onPointerUp(event: PointerEvent): void {
    this.#finishPointerInteraction(event.pointerId, event.currentTarget);
  }

  #onLostPointerCapture(event: PointerEvent): void {
    this.#finishPointerInteraction(event.pointerId, event.currentTarget);
  }

  #onDragOver(event: DragEvent): void {
    event.preventDefault();
    this._dropHover = true;
  }

  #onDragLeave(): void {
    this._dropHover = false;
  }

  #onDrop(event: DragEvent): void {
    event.preventDefault();
    this._dropHover = false;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    this.dispatchEvent(
      new CustomEvent('pasteboard-drop-files', {
        detail: { files },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #onZoomIn(): void {
    const rect = this.getBoundingClientRect();
    this.viewport.zoomAtScreenPoint(
      this.viewport.zoom.get() * 1.25,
      rect.width / 2,
      rect.height / 2,
    );
    this.#syncZoomPct();
    this.#scheduleRender();
    this.#emitViewportChange();
  }

  #onZoomOut(): void {
    const rect = this.getBoundingClientRect();
    this.viewport.zoomAtScreenPoint(
      this.viewport.zoom.get() / 1.25,
      rect.width / 2,
      rect.height / 2,
    );
    this.#syncZoomPct();
    this.#scheduleRender();
    this.#emitViewportChange();
  }

  #onZoomReset(): void {
    const rect = this.getBoundingClientRect();
    this.viewport.zoomAtScreenPoint(1, rect.width / 2, rect.height / 2);
    this.#syncZoomPct();
    this.#scheduleRender();
    this.#emitViewportChange();
  }

  protected override render(): TemplateResult {
    const { panX, panY, zoom } = this.viewport.snapshot.get();
    const activeOverlays = this.#selectActiveOverlayNodes();

    return html`
      <canvas
        aria-hidden="true"
        data-hover-edge=${this._hoveredEdgeId ? 'true' : 'false'}
        @pointerdown=${this.#onPointerDown}
        @pointermove=${this.#onPointerMove}
        @pointerleave=${this.#onPointerLeave}
        @pointerup=${this.#onPointerUp}
        @pointercancel=${this.#onPointerUp}
        @lostpointercapture=${this.#onLostPointerCapture}
        @dragover=${this.#onDragOver}
        @dragleave=${this.#onDragLeave}
        @drop=${this.#onDrop}
      ></canvas>

      <div class="overlay-layer" aria-hidden="true">
        ${this.groups
          .filter((g) => g.virtual)
          .map((g) => {
            const gx = g.x * zoom + panX;
            const gy = g.y * zoom + panY;
            const gw = g.width * zoom;
            const gh = g.height * zoom;
            return html`
              <div
                class="virtual-group-frame"
                data-virtual-group-id=${g.id}
                style=${`transform:translate3d(${gx}px,${gy}px,0);width:${gw}px;height:${gh}px;`}
              >
                <span class="virtual-group-title">${g.title}</span>
              </div>
            `;
          })}
        ${activeOverlays.map((node) => {
          const sx = node.x * zoom + panX;
          const sy = node.y * zoom + panY;
          const sw = node.width * zoom;
          const sh = node.height * zoom;
          return html`
            <div
              class="card-anchor"
              data-node-id=${node.id}
              style=${`transform:translate3d(${sx}px,${sy}px,0);width:${sw}px;height:${sh}px;`}
            >
              <div class="card-chrome">
                <div class="card-header" title=${node.title}>
                  <span>${node.title}</span>
                  ${
                    node.nodeKind === 'generation'
                      ? html`<en-badge
                          size="small"
                          variant=${node.evicted ? 'warning' : 'neutral'}
                        >
                          ${node.evicted ? 'Evicted' : 'Generation'}
                        </en-badge>`
                      : nothing
                  }
                  ${node.matchBadge ? html`<en-badge size="small" variant="accent">${node.matchBadge}</en-badge>` : nothing}
                </div>
                ${
                  node.palette.length > 0
                    ? html`
                      <div class="card-palette">
                        ${node.palette
                          .slice(0, 6)
                          .map(
                            (hex) =>
                              html`<span class="card-swatch" style=${`background:${hex};`}></span>`,
                          )}
                      </div>
                    `
                    : nothing
                }
                ${node.overlayBoxes.map((box) => {
                  const [y0, x0, y1, x1] = box.bbox;
                  const isSel =
                    this.selectedElementRef?.cardId === node.id &&
                    this.selectedElementRef.elementIndex === box.elementIndex;
                  return html`
                    <button
                      type="button"
                      class="bbox-hit"
                      data-card-id=${node.id}
                      data-element-index=${box.elementIndex}
                      data-selected=${isSel ? 'true' : 'false'}
                      aria-label=${`${box.type}: ${box.label}`}
                      style=${`left:${x0 / 10}%;top:${y0 / 10}%;width:${(x1 - x0) / 10}%;height:${(y1 - y0) / 10}%;`}
                      @click=${(e: MouseEvent) => {
                        e.stopPropagation();
                        this.dispatchEvent(
                          new CustomEvent('pasteboard-select-element', {
                            detail: { cardId: node.id, elementIndex: box.elementIndex },
                            bubbles: true,
                            composed: true,
                          }),
                        );
                      }}
                    ></button>
                  `;
                })}
              </div>
            </div>
          `;
        })}
      </div>

      <div class="aria-proxies" role="group" aria-label="Reference cards on Harvest board">
        ${this.nodes.map((node) => {
          const isSelected = this.selectedCardIds.has(node.id);
          return html`
            <button
              type="button"
              tabindex=${this._focusedCardId === node.id || (!this._focusedCardId && this.nodes[0]?.id === node.id) ? '0' : '-1'}
              aria-pressed=${isSelected ? 'true' : 'false'}
              aria-label=${`${node.title} (${node.statusLabel})`}
              @focus=${() => {
                this._focusedCardId = node.id;
              }}
              @click=${() => {
                this._focusedCardId = node.id;
                this.dispatchEvent(
                  new CustomEvent('pasteboard-select', {
                    detail: { cardIds: [node.id] },
                    bubbles: true,
                    composed: true,
                  }),
                );
              }}
              @keydown=${this.#onKeyDown}
            >
              ${node.title}
            </button>
          `;
        })}
      </div>

      <div class="stage-hud">
        ${
          this._backend === 'canvas2d' && this._waitingForIdleRebuild
            ? html`
              <en-button
                size="small"
                variant="secondary"
                data-retry-gpu
                @click=${() => void this.retryGpuAcceleration()}
              >
                Retry GPU acceleration
              </en-button>
            `
            : nothing
        }
        <span class="backend-pill" data-render-backend=${this._backend}>
          ${this._backend === 'webgpu' ? 'WebGPU' : 'Canvas2D'}
        </span>
        <ideogram-zoom-controls
          .zoomPct=${this._zoomPct}
          @zoom-in=${() => this.#onZoomIn()}
          @zoom-out=${() => this.#onZoomOut()}
          @zoom-reset=${() => this.#onZoomReset()}
          @zoom-fit=${() => this.fitAll()}
        ></ideogram-zoom-controls>
      </div>

      ${(() => {
        if (!this._hoveredEdgeId || !this._edgeTooltipPos) return nothing;
        const hoveredEdge = this.edges.find((e) => e.id === this._hoveredEdgeId);
        if (!hoveredEdge) return nothing;
        return html`
          <div
            class="edge-tooltip"
            role="tooltip"
            data-edge-tooltip
            style=${`left:${this._edgeTooltipPos.x}px;top:${this._edgeTooltipPos.y}px;`}
          >
            <span>${hoveredEdge.summary}</span>
            <span class="edge-tooltip-hint">Click line to inspect connections</span>
          </div>
        `;
      })()}

      ${
        this._dropHover
          ? html`<div class="drop-veil">Drop images to add to this Collection</div>`
          : nothing
      }
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-pasteboard-stage': IdeogramPasteboardStage;
  }
}
