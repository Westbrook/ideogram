import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing, svg } from 'lit';
import { type WebGpuBackendStatus, WebGpuStageRenderer } from '../canvas/webgpu-renderer.js';
import type { ElementFormDraft, IdeogramBBox } from '../schema/ideogram-types.js';
import type { IdeogramCanvasStore } from '../state/ideogram-canvas-store.js';
import { parseElementBBox, summarizeElementLabel } from '../state/prompt-coherency.js';
import { buildTypographyPreviewCss } from '../state/typography-helpers.js';
import { renderStudioIcon } from './studio-icons.js';

export interface CanvasContextPointDetail {
  readonly clientX: number;
  readonly clientY: number;
  readonly anchorElement: HTMLElement;
  readonly zone: 'element' | 'artboard' | 'pasteboard';
  readonly elementId: string | null;
  readonly overlappingElementIds: readonly string[];
  readonly normY: number;
  readonly normX: number;
  readonly sampledHex: string | null;
}

export interface MagicElementRequestDetail {
  readonly kind: 'obj' | 'text';
  readonly idea?: string;
  readonly bbox?: IdeogramBBox;
  readonly existingElementId?: string;
}

type ResizeHandleDir = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface ActivePointerDrag {
  readonly pointerId: number;
  readonly mode: 'move-box' | 'resize-box' | 'draw-box' | 'pan' | 'split-wipe';
  readonly elementId?: string;
  readonly handle?: ResizeHandleDir;
  readonly drawType?: 'obj' | 'text';
  readonly isMagic?: boolean;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startNormY: number;
  readonly startNormX: number;
  readonly initialBBox?: IdeogramBBox;
  readonly initialPan?: { readonly x: number; readonly y: number };
}

const RESIZE_HANDLES: readonly ResizeHandleDir[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export class IdeogramWebGpuCanvas extends LitElement {
  static override properties = {
    store: { attribute: false },
    gpuStatus: { state: true },
    stageWidth: { state: true },
    stageHeight: { state: true },
    rubberBandBBox: { state: true },
    hoveredEyedropperHex: { state: true },
    isFileDragOver: { state: true },
  };

  static override styles = css`
    :host {
      flex: 1 1 auto;
      display: block;
      position: relative;
      inline-size: 100%;
      block-size: 100%;
      min-inline-size: 0;
      min-block-size: 0;
      overflow: hidden;
      user-select: none;
      font-family: var(--en-font-ui-family, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
    }

    .pasteboard {
      position: relative;
      display: grid;
      place-items: center;
      inline-size: 100%;
      block-size: 100%;
      overflow: hidden;
      background: var(--en-color-canvas, Canvas);
      touch-action: none;
    }

    .pasteboard[data-tool='draw-obj'],
    .pasteboard[data-tool='draw-text'],
    .pasteboard[data-tool='magic-element'] {
      cursor: crosshair;
    }

    .pasteboard[data-tool='eyedropper'] {
      cursor: copy;
    }

    .pasteboard[data-tool='pan'] {
      cursor: grab;
    }

    .pasteboard[data-tool='pan']:active {
      cursor: grabbing;
    }

    .artboard {
      position: relative;
      box-sizing: border-box;
      border-radius: 6px;
      background: var(--en-color-surface, Canvas);
      box-shadow:
        0 14px 36px oklch(0 0 0 / 0.14),
        0 2px 8px oklch(0 0 0 / 0.08);
      outline: 1px solid oklch(0 0 0 / 0.12);
      transform-origin: center center;
      will-change: transform;
    }

    @media (prefers-color-scheme: dark) {
      .artboard {
        box-shadow:
          0 18px 44px oklch(0 0 0 / 0.48),
          0 2px 10px oklch(0 0 0 / 0.34);
        outline-color: oklch(1 0 0 / 0.12);
      }
    }

    .artboard:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 3px;
    }

    canvas.gpu-surface {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      border-radius: 6px;
      pointer-events: none;
    }

    .vector-tethers {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      pointer-events: none;
      overflow: visible;
    }

    .bbox-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
    }

    .bbox-item {
      position: absolute;
      box-sizing: border-box;
      pointer-events: auto;
      border: 1.5px solid var(--bbox-accent, var(--en-color-action, #3b82f6));
      border-radius: 4px;
      background: color-mix(
        in oklch,
        var(--bbox-accent, var(--en-color-action, #3b82f6)) 6%,
        transparent
      );
      cursor: move;
      transition:
        background-color 140ms cubic-bezier(0.23, 1, 0.32, 1),
        border-color 140ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    .bbox-item[data-has-placeholder='true']:not([data-selected='true']) {
      border-width: 1px;
      background: transparent;
      opacity: 0.78;
    }

    @media (hover: hover) and (pointer: fine) {
      .bbox-item:hover {
        opacity: 1;
        background: color-mix(
          in oklch,
          var(--bbox-accent, var(--en-color-action, #3b82f6)) 11%,
          transparent
        );
      }
    }

    .bbox-item[data-selected='true'] {
      z-index: 12;
      opacity: 1;
      border-width: 2px;
      border-color: var(--en-color-action, #3b82f6);
      background: color-mix(in oklch, var(--en-color-action, #3b82f6) 9%, transparent);
      box-shadow: 0 0 0 1px oklch(1 0 0 / 0.45) inset;
    }

    .bbox-item:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    .bbox-tag {
      position: absolute;
      inset-block-start: -1.4rem;
      inset-inline-start: -1px;
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      max-inline-size: max(11.5rem, 100%);
      padding: 0.1rem 0.4rem;
      border-radius: 4px;
      background: var(--en-color-surface-raised, var(--en-color-surface, Canvas));
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.28));
      color: var(--en-color-text, CanvasText);
      font-size: 0.6875rem;
      font-weight: 600;
      line-height: 1.25;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      pointer-events: auto;
      box-shadow: 0 2px 6px oklch(0 0 0 / 0.12);
    }

    .bbox-tag-title {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .bbox-item[data-near-top='true'] .bbox-tag {
      inset-block-start: 0.25rem;
      inset-inline-start: 0.25rem;
    }

    .bbox-item[data-selected='true'] .bbox-tag {
      background: var(--en-color-action, #2563eb);
      border-color: var(--en-color-action, #2563eb);
      color: var(--en-color-on-action, #ffffff);
    }

    .bbox-swatch-dot {
      inline-size: 0.48rem;
      block-size: 0.48rem;
      border-radius: 999px;
      flex: none;
      border: 1px solid oklch(0 0 0 / 0.24);
    }

    .bbox-coords-pill {
      position: absolute;
      inset-block-end: 0.25rem;
      inset-inline-end: 0.25rem;
      padding: 0.1rem 0.35rem;
      border-radius: 3px;
      background: oklch(0.14 0 0 / 0.82);
      color: #f8fafc;
      font-family: var(--en-font-data-family, ui-monospace, SFMono-Regular, monospace);
      font-size: 0.65rem;
      font-variant-numeric: tabular-nums;
      pointer-events: none;
    }

    .bbox-text-preview {
      position: absolute;
      inset: 0.125rem 0.2rem;
      display: grid;
      place-items: center;
      text-align: center;
      font-weight: 750;
      letter-spacing: 0.04em;
      line-height: 1.04;
      overflow: hidden;
      overflow-wrap: break-word;
      pointer-events: none;
      text-shadow: 0 1px 4px oklch(0 0 0 / 0.32);
    }

    .resize-handle {
      position: absolute;
      inline-size: 8px;
      block-size: 8px;
      border-radius: 2px;
      background: #ffffff;
      border: 1.5px solid var(--en-color-action, #2563eb);
      box-shadow: 0 1px 3px oklch(0 0 0 / 0.28);
      pointer-events: auto;
    }

    /* Minimum 40x40px invisible pointer hit area per design-engineering Floor */
    .resize-handle::after {
      content: '';
      position: absolute;
      inset: -16px;
    }

    .resize-handle[data-dir='nw'] {
      inset-block-start: -4.5px;
      inset-inline-start: -4.5px;
      cursor: nwse-resize;
    }
    .resize-handle[data-dir='n'] {
      inset-block-start: -4.5px;
      inset-inline-start: calc(50% - 4px);
      cursor: ns-resize;
    }
    .resize-handle[data-dir='ne'] {
      inset-block-start: -4.5px;
      inset-inline-end: -4.5px;
      cursor: nesw-resize;
    }
    .resize-handle[data-dir='e'] {
      inset-block-start: calc(50% - 4px);
      inset-inline-end: -4.5px;
      cursor: ew-resize;
    }
    .resize-handle[data-dir='se'] {
      inset-block-end: -4.5px;
      inset-inline-end: -4.5px;
      cursor: nwse-resize;
    }
    .resize-handle[data-dir='s'] {
      inset-block-end: -4.5px;
      inset-inline-start: calc(50% - 4px);
      cursor: ns-resize;
    }
    .resize-handle[data-dir='sw'] {
      inset-block-end: -4.5px;
      inset-inline-start: -4.5px;
      cursor: nesw-resize;
    }
    .resize-handle[data-dir='w'] {
      inset-block-start: calc(50% - 4px);
      inset-inline-start: -4.5px;
      cursor: ew-resize;
    }

    .rubber-band {
      position: absolute;
      border: 1.5px dashed var(--en-color-action, #3b82f6);
      border-radius: 4px;
      background: color-mix(in oklch, var(--en-color-action, #3b82f6) 14%, transparent);
      pointer-events: none;
      z-index: 20;
    }

    .split-handle {
      position: absolute;
      inset-block: 0;
      inline-size: 2px;
      transform: translateX(-1px);
      background: var(--en-color-action, #3b82f6);
      cursor: ew-resize;
      z-index: 16;
      pointer-events: auto;
    }

    .split-handle::after {
      content: '⇄';
      position: absolute;
      inset-block-start: 50%;
      inset-inline-start: 50%;
      transform: translate(-50%, -50%);
      display: grid;
      place-items: center;
      inline-size: 1.65rem;
      block-size: 1.65rem;
      border-radius: 999px;
      background: var(--en-color-action, #2563eb);
      color: var(--en-color-on-action, #ffffff);
      font-size: 0.75rem;
      font-weight: 700;
      box-shadow: 0 2px 8px oklch(0 0 0 / 0.28);
    }

    .eyedropper-loupe {
      position: absolute;
      inset-block-start: 0.75rem;
      inset-inline-end: 0.75rem;
      display: inline-flex;
      align-items: center;
      gap: 0.45rem;
      padding: 0.275rem 0.55rem;
      border-radius: var(--en-radius-control, 6px);
      background: var(--en-color-surface-raised, var(--en-color-surface, Canvas));
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.25));
      font-family: var(--en-font-data-family, ui-monospace, monospace);
      font-size: 0.75rem;
      font-weight: 600;
      box-shadow: 0 4px 12px oklch(0 0 0 / 0.16);
      pointer-events: none;
      z-index: 22;
    }

    .pasteboard[data-file-drag-over='true'] .artboard {
      outline: 2.5px dashed var(--en-color-action, #2563eb);
      outline-offset: 4px;
    }

    .bbox-edit-badge {
      display: inline-flex;
      align-items: center;
      padding: 0.05rem 0.3rem;
      border-radius: 3px;
      font-size: 0.625rem;
      font-weight: 700;
      letter-spacing: 0.015em;
      text-transform: uppercase;
      background: #1e293b;
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.28);
    }

    .bbox-edit-badge[data-edit-kind='added'] {
      background: #052e16;
      color: #ffffff;
      border-color: rgba(255, 255, 255, 0.34);
    }

    .bbox-edit-badge[data-edit-kind='moved'] {
      background: #451a03;
      color: #ffffff;
      border-color: rgba(255, 255, 255, 0.34);
    }

    .bbox-item[data-selected='true'] .bbox-edit-badge {
      background: #0f172a;
      color: #ffffff;
      border-color: rgba(255, 255, 255, 0.45);
    }

    .ab-compare-layer {
      position: absolute;
      inset: 0;
      border-radius: 6px;
      overflow: hidden;
      pointer-events: none;
      z-index: 8;
    }

    .ab-compare-image {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      pointer-events: none;
    }

    .ab-compare-hud {
      position: absolute;
      inset-block-start: 0.55rem;
      inset-inline: 0.55rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      pointer-events: none;
      z-index: 18;
    }

    .ab-compare-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      max-inline-size: 46%;
      padding: 0.2rem 0.5rem;
      border-radius: 5px;
      background: oklch(0.14 0.01 255 / 0.84);
      color: #f8fafc;
      border: 1px solid oklch(1 0 0 / 0.16);
      font-size: 0.6875rem;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: auto;
      box-shadow: 0 2px 8px oklch(0 0 0 / 0.28);
    }

    .empty-canvas-launchpad {
      position: absolute;
      inset: 50% auto auto 50%;
      transform: translate(-50%, -50%);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.6rem;
      inline-size: min(25.5rem, calc(100% - 2.5rem));
      padding: 1rem 1.1rem;
      border-radius: 8px;
      background: color-mix(
        in oklch,
        var(--en-color-surface-raised, var(--en-color-surface, Canvas)) 94%,
        transparent
      );
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.24));
      box-shadow: 0 10px 28px oklch(0 0 0 / 0.12);
      text-align: center;
      pointer-events: auto;
      z-index: 14;
    }

    .launchpad-title {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 650;
      letter-spacing: -0.01em;
      color: var(--en-color-text, CanvasText);
    }

    .launchpad-sub {
      margin: 0;
      font-size: 0.75rem;
      line-height: 1.4;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .launchpad-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 0.375rem;
    }

    @media (prefers-reduced-motion: reduce) {
      .bbox-item {
        transition: none;
      }
    }
  `;

  #store!: IdeogramCanvasStore;
  #observer?: SignalController<ReturnType<IdeogramCanvasStore['snapshot']['get']>>;
  readonly #renderer = new WebGpuStageRenderer();
  #resizeObserver?: ResizeObserver;
  #activeDrag: ActivePointerDrag | null = null;
  #spaceKeyHeld = false;

  declare gpuStatus: WebGpuBackendStatus;
  declare stageWidth: number;
  declare stageHeight: number;
  declare rubberBandBBox: IdeogramBBox | null;
  declare hoveredEyedropperHex: string | null;
  declare isFileDragOver: boolean;

  constructor() {
    super();
    this.gpuStatus = { backend: 'uninitialized', adapterName: 'Initializing' };
    this.stageWidth = 840;
    this.stageHeight = 680;
    this.rubberBandBBox = null;
    this.hoveredEyedropperHex = null;
    this.isFileDragOver = false;
  }

  get store(): IdeogramCanvasStore {
    return this.#store;
  }

  set store(next: IdeogramCanvasStore) {
    if (this.#store === next) return;
    this.#store = next;
    this.#attachObserver();
    this.requestUpdate();
  }

  get renderer(): WebGpuStageRenderer {
    return this.#renderer;
  }

  override connectedCallback(): void {
    this.#attachObserver();
    super.connectedCallback();
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.#handleWindowKeyDown);
      window.addEventListener('keyup', this.#handleWindowKeyUp);
    }
  }

  override disconnectedCallback(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.#handleWindowKeyDown);
      window.removeEventListener('keyup', this.#handleWindowKeyUp);
    }
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = undefined;
    this.#renderer.dispose();
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #attachObserver(): void {
    if (!this.#store) return;
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  protected override async firstUpdated(): Promise<void> {
    if (typeof window === 'undefined') return;
    const pasteboard = this.renderRoot.querySelector<HTMLElement>('.pasteboard');
    if (pasteboard && typeof ResizeObserver !== 'undefined') {
      const rect = pasteboard.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.stageWidth = rect.width;
        this.stageHeight = rect.height;
      }
      this.#resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        if (width > 10 && height > 10) {
          this.stageWidth = Math.round(width);
          this.stageHeight = Math.round(height);
        }
      });
      this.#resizeObserver.observe(pasteboard);
    }

    const canvas = this.renderRoot.querySelector<HTMLCanvasElement>('canvas.gpu-surface');
    if (canvas) {
      this.gpuStatus = await this.#renderer.attach(canvas);
      this.dispatchEvent(
        new CustomEvent<WebGpuBackendStatus>('ideogram-gpu-status', {
          bubbles: true,
          composed: true,
          detail: this.gpuStatus,
        }),
      );
      await this.#syncTextureAndPaint();
    }
  }

  protected override updated(): void {
    if (typeof window === 'undefined') return;
    void this.#syncTextureAndPaint();
  }

  async #syncTextureAndPaint(): Promise<void> {
    if (!this.#store) return;
    let targetUrl = this.#store.snapshot.get().deconstruction.frame?.imageUrl ?? null;

    if (!this.#renderer.isImageReadyForCurrentBackend(targetUrl)) {
      await this.#renderer.loadPlaceholderImage(targetUrl);
    }

    const latestUrl = this.#store.snapshot.get().deconstruction.frame?.imageUrl ?? null;
    if (latestUrl !== targetUrl && !this.#renderer.isImageReadyForCurrentBackend(latestUrl)) {
      targetUrl = latestUrl;
      await this.#renderer.loadPlaceholderImage(targetUrl);
    }

    this.repaintNow();
  }

  repaintNow(): void {
    if (!this.#store) return;
    const snap = this.#store.snapshot.get();
    const canvas = this.renderRoot.querySelector<HTMLCanvasElement>('canvas.gpu-surface');
    if (!canvas) return;
    const { displayWidth, displayHeight } = this.#computeArtboardDisplaySize();
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const targetW = Math.max(64, Math.round(displayWidth * dpr));
    const targetH = Math.max(64, Math.round(displayHeight * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    this.#renderer.render({
      artboardWidth: targetW,
      artboardHeight: targetH,
      mode: snap.deconstructionMode,
      splitPosition: snap.splitPosition,
      ghostOpacity: snap.ghostOpacity,
      featherRadius: snap.featherRadius,
      plan: snap.deconstruction,
    });
  }

  #computeArtboardDisplaySize(): {
    readonly rawWidth: number;
    readonly rawHeight: number;
    readonly displayWidth: number;
    readonly displayHeight: number;
  } {
    const gen = this.#store?.snapshot.get().studio.draft.generation;
    const rawWidth = Math.max(256, Number.parseInt(gen?.width ?? '1024', 10) || 1024);
    const rawHeight = Math.max(256, Number.parseInt(gen?.height ?? '1024', 10) || 1024);

    const padX = Math.min(88, Math.max(28, this.stageWidth * 0.08));
    const padY = Math.min(88, Math.max(36, this.stageHeight * 0.1));
    const availW = Math.max(180, this.stageWidth - padX * 2);
    const availH = Math.max(180, this.stageHeight - padY * 2);

    const fitScale = Math.min(availW / rawWidth, availH / rawHeight);
    return {
      rawWidth,
      rawHeight,
      displayWidth: Math.max(120, Math.round(rawWidth * fitScale)),
      displayHeight: Math.max(120, Math.round(rawHeight * fitScale)),
    };
  }

  #clientToNormCoords(
    clientX: number,
    clientY: number,
  ): { readonly y: number; readonly x: number } | null {
    const artboard = this.renderRoot.querySelector<HTMLElement>('.artboard');
    if (!artboard) return null;
    const rect = artboard.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const rawX = ((clientX - rect.left) / rect.width) * 1000;
    const rawY = ((clientY - rect.top) / rect.height) * 1000;
    return {
      y: Math.max(0, Math.min(1000, Math.round(rawY))),
      x: Math.max(0, Math.min(1000, Math.round(rawX))),
    };
  }

  #findElementsAtNormPoint(normY: number, normX: number): ElementFormDraft[] {
    const elements = this.#store.snapshot.get().studio.draft.caption.elements;
    return elements.filter((el) => {
      const bbox = parseElementBBox(el);
      if (!bbox) return false;
      return normY >= bbox[0] && normX >= bbox[1] && normY <= bbox[2] && normX <= bbox[3];
    });
  }

  readonly #handleWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.code === 'Space' && !this.#isTypingInInput(event)) {
      this.#spaceKeyHeld = true;
    }
  };

  readonly #handleWindowKeyUp = (event: KeyboardEvent): void => {
    if (event.code === 'Space') {
      this.#spaceKeyHeld = false;
    }
  };

  #isTypingInInput(event: KeyboardEvent): boolean {
    const path = event.composedPath();
    return path.some((node) => {
      if (!(node instanceof HTMLElement)) return false;
      const tag = node.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable;
    });
  }

  readonly #handleWheel = (event: WheelEvent): void => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const curZoom = this.#store.snapshot.get().zoom;
      const factor = event.deltaY < 0 ? 1.08 : 0.92;
      this.#store.setZoom(curZoom * factor);
    }
  };

  readonly #handlePasteboardPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 && event.button !== 1) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const snap = this.#store.snapshot.get();
    const pasteboard = event.currentTarget as HTMLElement;

    // Middle mouse or Space+Drag or Pan tool pans the stage
    if (event.button === 1 || this.#spaceKeyHeld || snap.activeTool === 'pan') {
      event.preventDefault();
      pasteboard.setPointerCapture(event.pointerId);
      this.#activeDrag = {
        pointerId: event.pointerId,
        mode: 'pan',
        startClientX: event.clientX,
        startClientY: event.clientY,
        startNormY: 0,
        startNormX: 0,
        initialPan: snap.panOffset,
      };
      return;
    }

    // Clicked outer pasteboard margin -> select Scene narrative
    if (target.classList.contains('pasteboard')) {
      this.#store.select({ kind: 'scene' });
      return;
    }

    const norm = this.#clientToNormCoords(event.clientX, event.clientY);
    if (!norm) return;

    // Eyedropper tool samples exact pixel hex into current selection or global palette
    if (snap.activeTool === 'eyedropper') {
      const hex = this.#renderer.samplePixelHex(norm.y, norm.x);
      if (hex) {
        this.#store.sampleColorIntoSelection(hex);
      }
      return;
    }

    // Draw Object, Draw Text, or Magic Element tool starts rubber-band creation
    if (
      snap.activeTool === 'draw-obj' ||
      snap.activeTool === 'draw-text' ||
      snap.activeTool === 'magic-element'
    ) {
      event.preventDefault();
      pasteboard.setPointerCapture(event.pointerId);
      const isMagic = snap.activeTool === 'magic-element';
      const drawType: 'obj' | 'text' = isMagic
        ? snap.magicElementKind
        : snap.activeTool === 'draw-text'
          ? 'text'
          : 'obj';
      this.#activeDrag = {
        pointerId: event.pointerId,
        mode: 'draw-box',
        drawType,
        isMagic,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startNormY: norm.y,
        startNormX: norm.x,
      };
      this.rubberBandBBox = [
        norm.y,
        norm.x,
        Math.min(1000, norm.y + 10),
        Math.min(1000, norm.x + 10),
      ];
      return;
    }

    // Clicked directly on artboard surface (outside any bbox) -> select Background spanning surface
    if (target.classList.contains('artboard')) {
      this.#store.select({ kind: 'background' });
    }
  };

  readonly #handleBBoxPointerDown = (event: PointerEvent, el: ElementFormDraft): void => {
    if (event.button !== 0) return;
    const snap = this.#store.snapshot.get();
    if (snap.activeTool === 'pan' || this.#spaceKeyHeld) return;

    if (snap.activeTool === 'eyedropper') {
      const norm = this.#clientToNormCoords(event.clientX, event.clientY);
      if (norm) {
        const hex = this.#renderer.samplePixelHex(norm.y, norm.x);
        if (hex) this.#store.sampleColorIntoSelection(hex);
      }
      event.stopPropagation();
      return;
    }

    if (
      snap.activeTool === 'draw-obj' ||
      snap.activeTool === 'draw-text' ||
      snap.activeTool === 'magic-element'
    ) {
      return;
    }

    event.stopPropagation();
    const bbox = parseElementBBox(el);
    if (!bbox) return;
    const norm = this.#clientToNormCoords(event.clientX, event.clientY);
    if (!norm) return;

    // Alt+Drag duplicates the element first and drags the duplicate
    let targetId = el.id;
    if (event.altKey) {
      const clonedId = this.#store.duplicateElement(el.id);
      if (clonedId) targetId = clonedId;
    } else {
      this.#store.select({ kind: 'element', elementId: el.id });
    }

    const pasteboard = this.renderRoot.querySelector<HTMLElement>('.pasteboard');
    pasteboard?.setPointerCapture(event.pointerId);
    this.#store.beginHistoryTransaction('Move bounding box');

    this.#activeDrag = {
      pointerId: event.pointerId,
      mode: 'move-box',
      elementId: targetId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startNormY: norm.y,
      startNormX: norm.x,
      initialBBox: bbox,
    };
  };

  readonly #handleResizePointerDown = (
    event: PointerEvent,
    el: ElementFormDraft,
    handle: ResizeHandleDir,
  ): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const bbox = parseElementBBox(el);
    const norm = this.#clientToNormCoords(event.clientX, event.clientY);
    if (!bbox || !norm) return;

    this.#store.select({ kind: 'element', elementId: el.id });
    const pasteboard = this.renderRoot.querySelector<HTMLElement>('.pasteboard');
    pasteboard?.setPointerCapture(event.pointerId);
    this.#store.beginHistoryTransaction('Resize bounding box');

    this.#activeDrag = {
      pointerId: event.pointerId,
      mode: 'resize-box',
      elementId: el.id,
      handle,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startNormY: norm.y,
      startNormX: norm.x,
      initialBBox: bbox,
    };
  };

  readonly #handleSplitHandlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const pasteboard = this.renderRoot.querySelector<HTMLElement>('.pasteboard');
    pasteboard?.setPointerCapture(event.pointerId);
    this.#activeDrag = {
      pointerId: event.pointerId,
      mode: 'split-wipe',
      startClientX: event.clientX,
      startClientY: event.clientY,
      startNormY: 0,
      startNormX: 0,
    };
  };

  readonly #handlePointerMove = (event: PointerEvent): void => {
    const norm = this.#clientToNormCoords(event.clientX, event.clientY);
    this.#store.setCursorNormCoords(norm);

    if (norm && this.#store.snapshot.get().activeTool === 'eyedropper') {
      this.hoveredEyedropperHex = this.#renderer.samplePixelHex(norm.y, norm.x);
    } else if (this.hoveredEyedropperHex !== null) {
      this.hoveredEyedropperHex = null;
    }

    const drag = this.#activeDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;

    if (drag.mode === 'pan' && drag.initialPan) {
      const dx = event.clientX - drag.startClientX;
      const dy = event.clientY - drag.startClientY;
      this.#store.setPanOffset(drag.initialPan.x + dx, drag.initialPan.y + dy);
      return;
    }

    if (!norm) return;

    if (drag.mode === 'split-wipe') {
      this.#store.setSplitPosition(norm.x / 1000);
      return;
    }

    if (drag.mode === 'draw-box') {
      const y0 = Math.min(drag.startNormY, norm.y);
      const x0 = Math.min(drag.startNormX, norm.x);
      const y1 = Math.max(drag.startNormY, norm.y);
      const x1 = Math.max(drag.startNormX, norm.x);
      this.rubberBandBBox = [y0, x0, Math.max(y0 + 15, y1), Math.max(x0 + 15, x1)];
      return;
    }

    if (drag.mode === 'move-box' && drag.elementId && drag.initialBBox) {
      const [iy0, ix0, iy1, ix1] = drag.initialBBox;
      const boxH = iy1 - iy0;
      const boxW = ix1 - ix0;
      const deltaY = norm.y - drag.startNormY;
      const deltaX = norm.x - drag.startNormX;
      const ny0 = Math.max(0, Math.min(1000 - boxH, iy0 + deltaY));
      const nx0 = Math.max(0, Math.min(1000 - boxW, ix0 + deltaX));
      this.#store.updateElementBBoxById(drag.elementId, [ny0, nx0, ny0 + boxH, nx0 + boxW]);
      return;
    }

    if (drag.mode === 'resize-box' && drag.elementId && drag.initialBBox && drag.handle) {
      let [y0, x0, y1, x1] = drag.initialBBox;
      const minSize = 25;
      const h = drag.handle;
      if (h.includes('n')) y0 = Math.max(0, Math.min(y1 - minSize, norm.y));
      if (h.includes('s')) y1 = Math.min(1000, Math.max(y0 + minSize, norm.y));
      if (h.includes('w')) x0 = Math.max(0, Math.min(x1 - minSize, norm.x));
      if (h.includes('e')) x1 = Math.min(1000, Math.max(x0 + minSize, norm.x));
      this.#store.updateElementBBoxById(drag.elementId, [y0, x0, y1, x1]);
    }
  };

  readonly #handlePointerUp = (event: PointerEvent): void => {
    const drag = this.#activeDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;

    if (drag.mode === 'move-box' || drag.mode === 'resize-box') {
      this.#store.endHistoryTransaction();
    }

    if (drag.mode === 'draw-box' && this.rubberBandBBox) {
      const [y0, x0, y1, x1] = this.rubberBandBBox;
      const finalBBox: IdeogramBBox = [
        y0,
        x0,
        Math.min(1000, Math.max(y0 + 80, y1)),
        Math.min(1000, Math.max(x0 + 120, x1)),
      ];
      const drawType = drag.drawType ?? 'obj';
      if (drag.isMagic) {
        const createdId = this.#store.addElementAtBBox(
          drawType,
          finalBBox,
          drawType === 'text'
            ? { text: 'GENERATING…', desc: 'Generating typography details with AI…' }
            : { desc: 'Generating element description and palette with AI…' },
        );
        this.dispatchEvent(
          new CustomEvent<MagicElementRequestDetail>('ideogram-magic-element-request', {
            bubbles: true,
            composed: true,
            detail: {
              kind: drawType,
              bbox: finalBBox,
              existingElementId: createdId,
            },
          }),
        );
      } else {
        this.#store.addElementAtBBox(
          drawType,
          finalBBox,
          drawType === 'text'
            ? { text: 'NEW COPY', desc: 'Bold display typography aligned inside bounding box.' }
            : { desc: 'New foreground scene object placed directly on canvas.' },
        );
      }
      this.rubberBandBBox = null;
    }

    const pasteboard = this.renderRoot.querySelector<HTMLElement>('.pasteboard');
    if (pasteboard?.hasPointerCapture(event.pointerId)) {
      pasteboard.releasePointerCapture(event.pointerId);
    }
    this.#activeDrag = null;
  };

  readonly #handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
    const target = event.target as HTMLElement | null;
    const pasteboard = this.renderRoot.querySelector<HTMLElement>('.pasteboard');
    const artboard = this.renderRoot.querySelector<HTMLElement>('.artboard');
    if (!pasteboard || !artboard) return;

    const norm = this.#clientToNormCoords(event.clientX, event.clientY);
    const inArtboard =
      norm !== null &&
      target !== pasteboard &&
      (() => {
        const rect = artboard.getBoundingClientRect();
        return (
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        );
      })();

    if (!inArtboard || !norm) {
      this.dispatchEvent(
        new CustomEvent<CanvasContextPointDetail>('ideogram-canvas-context', {
          bubbles: true,
          composed: true,
          detail: {
            clientX: event.clientX,
            clientY: event.clientY,
            anchorElement: artboard,
            zone: 'pasteboard',
            elementId: null,
            overlappingElementIds: [],
            normY: 500,
            normX: 500,
            sampledHex: null,
          },
        }),
      );
      return;
    }

    const bboxHost = target?.closest<HTMLElement>('[data-element-id]');
    const overlapping = this.#findElementsAtNormPoint(norm.y, norm.x);
    const primaryId =
      bboxHost?.dataset.elementId ?? (overlapping.length > 0 ? (overlapping[0]?.id ?? null) : null);

    if (primaryId) {
      this.#store.select({ kind: 'element', elementId: primaryId });
    }

    const sampledHex = this.#renderer.samplePixelHex(norm.y, norm.x);

    this.dispatchEvent(
      new CustomEvent<CanvasContextPointDetail>('ideogram-canvas-context', {
        bubbles: true,
        composed: true,
        detail: {
          clientX: event.clientX,
          clientY: event.clientY,
          anchorElement: bboxHost ?? artboard,
          zone: primaryId ? 'element' : 'artboard',
          elementId: primaryId,
          overlappingElementIds: overlapping.map((e) => e.id),
          normY: norm.y,
          normX: norm.x,
          sampledHex,
        },
      }),
    );
  };

  readonly #handleBBoxKeyDown = (event: KeyboardEvent, el: ElementFormDraft): void => {
    const bbox = parseElementBBox(el);
    if (!bbox) return;

    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const host = event.currentTarget as HTMLElement;
      const rect = host.getBoundingClientRect();
      const cy = Math.round((bbox[0] + bbox[2]) / 2);
      const cx = Math.round((bbox[1] + bbox[3]) / 2);
      this.dispatchEvent(
        new CustomEvent<CanvasContextPointDetail>('ideogram-canvas-context', {
          bubbles: true,
          composed: true,
          detail: {
            clientX: Math.round(rect.left + rect.width / 2),
            clientY: Math.round(rect.top + rect.height / 2),
            anchorElement: host,
            zone: 'element',
            elementId: el.id,
            overlappingElementIds: this.#findElementsAtNormPoint(cy, cx).map((item) => item.id),
            normY: cy,
            normX: cx,
            sampledHex: this.#renderer.samplePixelHex(cy, cx),
          },
        }),
      );
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.#store.select({ kind: 'element', elementId: el.id });
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      this.#store.select({ kind: 'scene' });
      this.#store.setActiveTool('select');
      return;
    }

    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      this.#store.removeElementWithTracking(el.id);
      return;
    }

    const step = event.shiftKey ? 25 : 5;
    let [y0, x0, y1, x1] = bbox;
    const h = y1 - y0;
    const w = x1 - x0;

    if (event.altKey) {
      // Alt + Arrow resizes bottom/right edges
      if (event.key === 'ArrowDown') y1 = Math.min(1000, y1 + step);
      else if (event.key === 'ArrowUp') y1 = Math.max(y0 + 25, y1 - step);
      else if (event.key === 'ArrowRight') x1 = Math.min(1000, x1 + step);
      else if (event.key === 'ArrowLeft') x1 = Math.max(x0 + 25, x1 - step);
      else return;
      event.preventDefault();
      this.#store.updateElementBBoxById(el.id, [y0, x0, y1, x1]);
      return;
    }

    if (event.key === 'ArrowUp') y0 = Math.max(0, y0 - step);
    else if (event.key === 'ArrowDown') y0 = Math.min(1000 - h, y0 + step);
    else if (event.key === 'ArrowLeft') x0 = Math.max(0, x0 - step);
    else if (event.key === 'ArrowRight') x0 = Math.min(1000 - w, x0 + step);
    else return;

    event.preventDefault();
    this.#store.select({ kind: 'element', elementId: el.id });
    this.#store.updateElementBBoxById(el.id, [y0, x0, y0 + h, x0 + w]);
  };

  #handleDragOver = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!this.isFileDragOver) {
      this.isFileDragOver = true;
    }
  };

  #handleDragLeave = (event: DragEvent): void => {
    const related = event.relatedTarget as Node | null;
    if (related && (event.currentTarget as HTMLElement).contains(related)) return;
    this.isFileDragOver = false;
  };

  #handleDrop = (event: DragEvent): void => {
    this.isFileDragOver = false;
    const rawFiles = event.dataTransfer?.files;
    if (!rawFiles || rawFiles.length === 0) return;
    const imageFiles = Array.from(rawFiles).filter(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name),
    );
    if (imageFiles.length === 0) return;
    event.preventDefault();
    this.dispatchEvent(
      new CustomEvent<{ readonly files: readonly File[] }>('ideogram-drop-reference-files', {
        bubbles: true,
        composed: true,
        detail: { files: imageFiles },
      }),
    );
  };

  #applyQuickLaunchScaffold(scaffold: 'single-hero' | 'poster-headline' | 'two-subject'): void {
    const draft = this.#store.studioStore.draft.get();
    const isArt = draft.caption.styleBranch === 'art_style';
    if (scaffold === 'single-hero') {
      this.#store.addElementAtBBox('obj', [180, 240, 840, 760], {
        desc: isArt
          ? 'Central hero subject rendered with bold geometric silhouette and crisp spot-color shading.'
          : 'Central hero subject in sharp focus with tactile surface detail and directional rim light.',
        colorPalette: draft.caption.colorPalette.slice(0, 2),
      });
    } else if (scaffold === 'poster-headline') {
      this.#store.addElementAtBBox('text', [85, 120, 240, 880], {
        text: 'STUDIO EDITION',
        desc: 'Centered bold uppercase display typography with clean kerning and high contrast.',
        colorPalette: draft.caption.colorPalette.slice(0, 1),
      });
      this.#store.addElementAtBBox('obj', [290, 180, 880, 820], {
        desc: 'Hero visual centerpiece anchored cleanly beneath the display headline.',
        colorPalette: draft.caption.colorPalette.slice(1, 3),
      });
    } else {
      this.#store.addElementAtBBox('obj', [220, 90, 860, 460], {
        desc: 'Primary left-side foreground subject angled toward center frame with crisp lighting separation.',
        colorPalette: draft.caption.colorPalette.slice(0, 1),
      });
      this.#store.addElementAtBBox('obj', [240, 540, 860, 910], {
        desc: 'Complementary right-side subject balanced on the opposite rule-of-thirds vertical.',
        colorPalette: draft.caption.colorPalette.slice(1, 2),
      });
    }
    if (!this.#store.studioStore.draft.get().caption.highLevelDescription.trim()) {
      this.#store.composeSceneFromBoxes();
    }
  }

  protected override render() {
    if (!this.#store) return nothing;
    const snap = this.#store.snapshot.get();
    const elements = snap.studio.draft.caption.elements;
    const { displayWidth, displayHeight, rawWidth, rawHeight } = this.#computeArtboardDisplaySize();
    const hasVisiblePlaceholder = snap.deconstruction.placeholderVisible;
    const operation = snap.studio.draft.operation;
    const supportsSpatialBoxes =
      operation === 'generate' ||
      operation === 'edit' ||
      operation === 'remix' ||
      operation === 'reframe';
    const isBlankCanvas =
      elements.length === 0 ||
      (elements.length === 1 &&
        !elements[0]!.bboxEnabled &&
        !elements[0]!.desc.trim() &&
        !elements[0]!.text.trim());
    const compareFrame = snap.compareFrame;
    const showSplitSlider =
      (hasVisiblePlaceholder && snap.deconstructionMode === 'split-compare') ||
      compareFrame !== null;

    return html`
      <div
        class="pasteboard"
        data-tool=${snap.activeTool}
        data-file-drag-over=${this.isFileDragOver ? 'true' : 'false'}
        @wheel=${this.#handleWheel}
        @pointerdown=${this.#handlePasteboardPointerDown}
        @pointermove=${this.#handlePointerMove}
        @pointerup=${this.#handlePointerUp}
        @pointercancel=${this.#handlePointerUp}
        @pointerleave=${() => this.#store.setCursorNormCoords(null)}
        @contextmenu=${this.#handleContextMenu}
        @dragover=${this.#handleDragOver}
        @dragleave=${this.#handleDragLeave}
        @drop=${this.#handleDrop}
      >
        ${
          this.hoveredEyedropperHex
            ? html`
              <div class="eyedropper-loupe" aria-live="off">
                <span
                  class="bbox-swatch-dot"
                  style=${`background:${this.hoveredEyedropperHex}`}
                ></span>
                <span>Sample ${this.hoveredEyedropperHex}</span>
              </div>
            `
            : nothing
        }

        <div
          id="canvas-artboard-surface"
          class="artboard"
          role="region"
          tabindex="0"
          aria-label=${`Ideogram composition artboard (${rawWidth} by ${rawHeight} pixels, ${elements.length} scene elements)`}
          style=${`inline-size:${displayWidth}px;block-size:${displayHeight}px;transform:translate(${snap.panOffset.x}px, ${snap.panOffset.y}px) scale(${snap.zoom});`}
          @keydown=${(event: KeyboardEvent) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              event.preventDefault();
              const host = event.currentTarget as HTMLElement;
              const rect = host.getBoundingClientRect();
              this.dispatchEvent(
                new CustomEvent<CanvasContextPointDetail>('ideogram-canvas-context', {
                  bubbles: true,
                  composed: true,
                  detail: {
                    clientX: Math.round(rect.left + rect.width / 2),
                    clientY: Math.round(rect.top + rect.height / 2),
                    anchorElement: host,
                    zone: 'artboard',
                    elementId: null,
                    overlappingElementIds: [],
                    normY: 500,
                    normX: 500,
                    sampledHex: this.#renderer.samplePixelHex(500, 500),
                  },
                }),
              );
            }
          }}
        >
          <canvas
            class="gpu-surface"
            data-backend=${this.gpuStatus.backend}
            aria-hidden="true"
          ></canvas>

          ${
            compareFrame
              ? html`
                <div class="ab-compare-layer" data-testid="ab-compare-overlay">
                  <img
                    class="ab-compare-image"
                    src=${compareFrame.imageUrl}
                    alt=""
                    style=${`clip-path:inset(0 ${(100 - snap.splitPosition * 100).toFixed(2)}% 0 0)`}
                  />
                </div>
                <div
                  class="ab-compare-hud"
                  data-testid="ab-compare-badges"
                  @pointerdown=${(ev: PointerEvent) => ev.stopPropagation()}
                >
                  <span class="ab-compare-pill" title=${`Comparison A: ${compareFrame.label}`}>
                    A · ${compareFrame.label}
                  </span>
                  <span
                    class="ab-compare-pill"
                    title=${`Active Canvas B: ${snap.deconstruction.frame?.label ?? 'Current Canvas'}`}
                  >
                    <span>B · ${snap.deconstruction.frame?.label ?? 'Current Canvas'}</span>
                    <en-button
                      id="exit-ab-compare-button"
                      size="small"
                      variant="secondary"
                      @click=${() => this.#store.setCompareFrameId(null)}
                    >
                      Exit
                    </en-button>
                  </span>
                </div>
              `
              : nothing
          }

          ${
            hasVisiblePlaceholder && !compareFrame && snap.deconstruction.ghostPatches.length > 0
              ? html`
                <svg
                  class="vector-tethers"
                  viewBox="0 0 1000 1000"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <defs>
                    <marker
                      id="ghost-arrow"
                      viewBox="0 0 10 10"
                      refX="7"
                      refY="5"
                      markerWidth="5"
                      markerHeight="5"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 9 5 L 0 9 z" fill="#f59e0b" />
                    </marker>
                  </defs>
                  ${snap.deconstruction.ghostPatches
                    .filter((p) => p.isMovedOrResized)
                    .map((p) => {
                      const [oy0, ox0, oy1, ox1] = p.originBBox;
                      const [ty0, tx0, ty1, tx1] = p.currentBBox;
                      const ocx = (ox0 + ox1) / 2;
                      const ocy = (oy0 + oy1) / 2;
                      const tcx = (tx0 + tx1) / 2;
                      const tcy = (ty0 + ty1) / 2;
                      return svg`
                        <rect
                          x=${ox0}
                          y=${oy0}
                          width=${ox1 - ox0}
                          height=${oy1 - oy0}
                          rx="8"
                          fill="none"
                          stroke="#94a3b8"
                          stroke-width="2"
                          stroke-dasharray="8 6"
                          opacity="0.7"
                        />
                        <line
                          x1=${ocx}
                          y1=${ocy}
                          x2=${tcx}
                          y2=${tcy}
                          stroke="#f59e0b"
                          stroke-width="2.5"
                          stroke-dasharray="6 4"
                          marker-end="url(#ghost-arrow)"
                        />
                      `;
                    })}
                </svg>
              `
              : nothing
          }

          ${
            showSplitSlider
              ? html`
                <div
                  class="split-handle"
                  role="slider"
                  tabindex="0"
                  aria-label=${
                    compareFrame
                      ? 'A/B generation comparison split slider'
                      : 'Before and after deconstruction comparison split'
                  }
                  aria-valuemin="5"
                  aria-valuemax="95"
                  aria-valuenow=${Math.round(snap.splitPosition * 100)}
                  style=${`inset-inline-start:${snap.splitPosition * 100}%`}
                  @pointerdown=${this.#handleSplitHandlePointerDown}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'ArrowLeft') {
                      e.preventDefault();
                      this.#store.setSplitPosition(snap.splitPosition - 0.05);
                    } else if (e.key === 'ArrowRight') {
                      e.preventDefault();
                      this.#store.setSplitPosition(snap.splitPosition + 0.05);
                    }
                  }}
                ></div>
              `
              : nothing
          }

          ${
            !hasVisiblePlaceholder && supportsSpatialBoxes && isBlankCanvas
              ? html`
                <div
                  class="empty-canvas-launchpad"
                  data-testid="empty-canvas-launchpad"
                  @pointerdown=${(ev: PointerEvent) => ev.stopPropagation()}
                >
                  <p class="launchpad-title">Start Your Composition</p>
                  <p class="launchpad-sub">
                    Describe an idea to expand with AI, drop a reference image, or add a spatial box directly:
                  </p>
                  <div class="launchpad-actions">
                    <en-button
                      id="launchpad-start-prompt-button"
                      size="small"
                      variant="primary"
                      @click=${() =>
                        this.dispatchEvent(
                          new CustomEvent('ideogram-open-new-generation', {
                            bubbles: true,
                            composed: true,
                            detail: { startMode: 'prompt' },
                          }),
                        )}
                    >
                      ${renderStudioIcon('wand', { slot: 'prefix' })}
                      Start from Prompt…
                    </en-button>
                    <en-button
                      id="launchpad-magic-item-button"
                      size="small"
                      variant="secondary"
                      ?disabled=${snap.magicElementBusy}
                      @click=${() =>
                        this.dispatchEvent(
                          new CustomEvent<MagicElementRequestDetail>(
                            'ideogram-magic-element-request',
                            {
                              bubbles: true,
                              composed: true,
                              detail: { kind: 'obj' },
                            },
                          ),
                        )}
                    >
                      ${renderStudioIcon('wand', { slot: 'prefix' })}
                      + Magic Item
                    </en-button>
                    <en-button
                      id="launchpad-poster-button"
                      size="small"
                      variant="secondary"
                      @click=${() => this.#applyQuickLaunchScaffold('poster-headline')}
                    >
                      ${renderStudioIcon('text', { slot: 'prefix' })}
                      + Headline + Subject
                    </en-button>
                    <en-button
                      id="launchpad-start-image-button"
                      size="small"
                      variant="secondary"
                      @click=${() =>
                        this.dispatchEvent(
                          new CustomEvent('ideogram-open-new-generation', {
                            bubbles: true,
                            composed: true,
                            detail: { startMode: 'image' },
                          }),
                        )}
                    >
                      ${renderStudioIcon('image', { slot: 'prefix' })}
                      Start from Image…
                    </en-button>
                  </div>
                </div>
              `
              : nothing
          }

          <div class="bbox-layer">
            ${
              supportsSpatialBoxes
                ? elements.map((el, index) => {
                    const bbox = parseElementBBox(el);
                    if (!bbox) return nothing;
                    const [y0, x0, y1, x1] = bbox;
                    const isSelected =
                      snap.selection.kind === 'element' && snap.selection.elementId === el.id;
                    const accentHex =
                      el.colorPalette[0] ?? (el.type === 'text' ? '#0ea5e9' : '#c87b2e');
                    const label = summarizeElementLabel(el, index);
                    const editBadge = snap.editDelta.hasSourceBaseline
                      ? snap.editDelta.elementBadges[el.id]
                      : undefined;
                    const showEditBadge = editBadge !== undefined && editBadge !== 'unchanged';
                    const editBadgeText = !showEditBadge
                      ? ''
                      : editBadge === 'added'
                        ? '+ Added'
                        : editBadge === 'moved'
                          ? 'Moved'
                          : editBadge === 'edited'
                            ? 'Edited'
                            : 'Tinted';
                    const hasVisibleTextPreview = el.type === 'text' && el.text.trim().length > 0;
                    const tagTitleText = hasVisibleTextPreview
                      ? `#${index + 1} Text`
                      : `#${index + 1} ${el.type === 'text' ? 'T' : 'Obj'} · ${label}`;
                    const accessibleHeading = `${tagTitleText}${
                      editBadgeText ? ` ${editBadgeText}` : ''
                    }${hasVisibleTextPreview ? ` · ${el.text.trim()}` : ''}`;

                    return html`
                      <div
                        id=${`canvas-bbox-${el.id}`}
                        class="bbox-item"
                        role="button"
                        tabindex="0"
                        data-element-id=${el.id}
                        data-selected=${isSelected ? 'true' : 'false'}
                        data-has-placeholder=${hasVisiblePlaceholder ? 'true' : 'false'}
                        data-near-top=${y0 < 65 ? 'true' : 'false'}
                        data-edit-delta=${showEditBadge ? editBadge : 'none'}
                        aria-pressed=${isSelected ? 'true' : 'false'}
                        aria-label=${`${accessibleHeading} [${y0}, ${x0}, ${y1}, ${x1}] — bounding box. Use arrow keys to move, Alt plus arrow keys to resize.`}
                        style=${`inset-block-start:${y0 / 10}%;inset-inline-start:${x0 / 10}%;block-size:${(y1 - y0) / 10}%;inline-size:${(x1 - x0) / 10}%;--bbox-accent:${accentHex};`}
                        @pointerdown=${(ev: PointerEvent) => this.#handleBBoxPointerDown(ev, el)}
                        @keydown=${(ev: KeyboardEvent) => this.#handleBBoxKeyDown(ev, el)}
                      >
                        ${
                          snap.showBBoxTags
                            ? html`
                              <span class="bbox-tag">
                                <span
                                  class="bbox-swatch-dot"
                                  style=${`background:${accentHex}`}
                                ></span>
                                <span class="bbox-tag-title">
                                  ${tagTitleText}
                                </span>
                                ${
                                  showEditBadge
                                    ? html`
                                      <span
                                        class="bbox-edit-badge"
                                        style="flex:none;"
                                        data-edit-kind=${editBadge}
                                      >${editBadgeText}</span>
                                    `
                                    : nothing
                                }
                              </span>
                            `
                            : nothing
                        }

                        ${
                          el.type === 'text' &&
                          el.text.trim() &&
                          snap.showTextPreview &&
                          !(hasVisiblePlaceholder && snap.deconstructionMode === 'raw-placeholder')
                            ? html`
                              <div
                                class="bbox-text-preview"
                                data-testid=${`bbox-text-preview-${el.id}`}
                                style=${buildTypographyPreviewCss(el, displayHeight, displayWidth)}
                                aria-hidden="true"
                              >
                                ${el.text}
                              </div>
                            `
                            : nothing
                        }

                        ${
                          isSelected &&
                          (snap.debugUiEnabled || this.#activeDrag?.elementId === el.id)
                            ? html`
                              <span class="bbox-coords-pill" aria-hidden="true">
                                [${y0}, ${x0}, ${y1}, ${x1}]
                              </span>
                            `
                            : nothing
                        }

                        ${
                          isSelected
                            ? html`
                              ${RESIZE_HANDLES.map(
                                (dir) => html`
                                  <span
                                    class="resize-handle"
                                    data-dir=${dir}
                                    aria-hidden="true"
                                    @pointerdown=${(ev: PointerEvent) =>
                                      this.#handleResizePointerDown(ev, el, dir)}
                                  ></span>
                                `,
                              )}
                            `
                            : nothing
                        }
                      </div>
                    `;
                  })
                : nothing
            }

            ${
              this.rubberBandBBox
                ? html`
                  <div
                    class="rubber-band"
                    style=${`inset-block-start:${this.rubberBandBBox[0] / 10}%;inset-inline-start:${this.rubberBandBBox[1] / 10}%;block-size:${(this.rubberBandBBox[2] - this.rubberBandBBox[0]) / 10}%;inline-size:${(this.rubberBandBBox[3] - this.rubberBandBBox[1]) / 10}%;`}
                  ></div>
                `
                : nothing
            }
          </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-webgpu-canvas': IdeogramWebGpuCanvas;
  }
}
