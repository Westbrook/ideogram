/**
 * Infinite Multi-Artboard Canvas Pasteboard (`<ideogram-board-canvas>`).
 * Renders multiple Ideogram 4.6 Dev prompt-bearing artboards on a pan/zoom surface with:
 * - Single & additive multi-select + rubber-band marquee selection
 * - Group drag of selected artboards (transactional Undo/Redo)
 * - In-artboard bounding box selection, drag, and SE resize (`[y_min, x_min, y_max, x_max]`)
 * - Live generated image display & per-artboard generation progress indicator
 * - System 1 search highlight rings, score badges, and filter-only mode
 * - Point-of-interaction right-click context menu dispatch (`canvas`, `artboard`, `element`)
 *
 * Strictly SSR-safe: no browser globals accessed at module load or render time.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import type {
  ElementFormDraft,
  IdeogramBBox,
  PromptValidationResult,
} from '../schema/ideogram-types.js';
import {
  type ArtboardRunState,
  type BoardSearchState,
  type BoardToolMode,
  getArtboardWorldDimensions,
} from '../state/ideogram-boards-store.js';
import {
  type PromptCoherencyAdvisory,
  parseElementBBox,
  summarizeElementLabel,
} from '../state/prompt-coherency.js';
import type { BoardArtboardRecord } from '../state/workspace-storage.js';

export interface BoardContextMenuDetail {
  readonly clientX: number;
  readonly clientY: number;
  readonly worldX: number;
  readonly worldY: number;
  readonly targetKind: 'canvas' | 'artboard' | 'element';
  readonly artboardId?: string;
  readonly elementId?: string;
}

type DragSession =
  | {
      readonly kind: 'pan';
      readonly startClientX: number;
      readonly startClientY: number;
      readonly startPanX: number;
      readonly startPanY: number;
    }
  | {
      readonly kind: 'marquee';
      readonly startClientX: number;
      readonly startClientY: number;
      readonly currentClientX: number;
      readonly currentClientY: number;
      readonly additive: boolean;
      readonly baseSelectedIds: readonly string[];
    }
  | {
      readonly kind: 'move-artboards';
      readonly startClientX: number;
      readonly startClientY: number;
      readonly initialPositions: Readonly<
        Record<string, { readonly x: number; readonly y: number }>
      >;
      moved: boolean;
    }
  | {
      readonly kind: 'move-element' | 'resize-element';
      readonly artboardId: string;
      readonly elementId: string;
      readonly frameRect: DOMRect;
      readonly startClientX: number;
      readonly startClientY: number;
      readonly startBBox: IdeogramBBox;
      moved: boolean;
    };

export class IdeogramBoardCanvas extends LitElement {
  static override properties = {
    artboards: { attribute: false },
    selectedArtboardIds: { attribute: false },
    selectedElementRef: { attribute: false },
    viewport: { attribute: false },
    activeTool: { type: String },
    showBBoxOverlays: { type: Boolean },
    search: { attribute: false },
    runStates: { attribute: false },
    validations: { attribute: false },
    advisories: { attribute: false },
    highlightedArtboardIds: { attribute: false },
    highlightedElementIds: { attribute: false },
    marqueeRect: { state: true },
    spaceHeld: { state: true },
  };

  declare artboards: readonly BoardArtboardRecord[];
  declare selectedArtboardIds: readonly string[];
  declare selectedElementRef: { readonly artboardId: string; readonly elementId: string } | null;
  declare viewport: { readonly zoom: number; readonly panX: number; readonly panY: number };
  declare activeTool: BoardToolMode;
  declare showBBoxOverlays: boolean;
  declare search: BoardSearchState;
  declare runStates: Readonly<Record<string, ArtboardRunState>>;
  declare validations: Readonly<Record<string, PromptValidationResult>>;
  declare advisories: Readonly<Record<string, readonly PromptCoherencyAdvisory[]>>;
  declare highlightedArtboardIds: readonly string[];
  declare highlightedElementIds: readonly string[];
  declare marqueeRect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null;
  declare spaceHeld: boolean;

  #drag: DragSession | null = null;

  constructor() {
    super();
    this.artboards = [];
    this.selectedArtboardIds = [];
    this.selectedElementRef = null;
    this.viewport = { zoom: 0.85, panX: 24, panY: 20 };
    this.activeTool = 'select';
    this.showBBoxOverlays = true;
    this.search = {
      query: '',
      filterOnly: false,
      phase: 'idle',
      provider: null,
      model: null,
      resultsByArtboardId: {},
    };
    this.runStates = {};
    this.validations = {};
    this.advisories = {};
    this.highlightedArtboardIds = [];
    this.highlightedElementIds = [];
    this.marqueeRect = null;
    this.spaceHeld = false;
  }

  static override styles = css`
    :host {
      display: block;
      position: relative;
      inline-size: 100%;
      block-size: 100%;
      min-block-size: 0;
      overflow: hidden;
      user-select: none;
      background: var(--en-color-canvas);
      color: var(--en-color-text);
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
    }

    .stage {
      position: relative;
      inline-size: 100%;
      block-size: 100%;
      overflow: hidden;
      touch-action: none;
      background-color: var(--en-color-canvas);
      background-image: radial-gradient(
        circle at 1px 1px,
        color-mix(in srgb, var(--en-color-text-muted) 22%, transparent) 1px,
        transparent 0
      );
      cursor: default;
    }

    .stage[data-cursor='pan'] {
      cursor: grab;
    }

    .stage[data-cursor='panning'] {
      cursor: grabbing;
    }

    .world {
      position: absolute;
      inset-block-start: 0;
      inset-inline-start: 0;
      transform-origin: 0 0;
      will-change: transform;
    }

    .artboard {
      position: absolute;
      display: flex;
      flex-direction: column;
      border-radius: var(--en-radius-container, 0.4375rem);
      transition: opacity 160ms ease, filter 160ms ease;
    }

    .artboard[data-search-dimmed='true'],
    .artboard[data-usage-dimmed='true'] {
      opacity: 0.32;
      filter: saturate(0.35);
    }

    .artboard[data-usage-highlighted='true'] .artboard-frame {
      box-shadow:
        0 0 0 3px var(--en-color-action),
        0 0 24px color-mix(in srgb, var(--en-color-action) 38%, transparent);
    }

    .bbox-item[data-usage-highlighted='true'] {
      border-color: var(--en-color-action);
      background: color-mix(in srgb, var(--en-color-action) 26%, transparent);
      box-shadow: 0 0 0 2px var(--en-color-surface-raised), 0 0 0 4px var(--en-color-action);
      z-index: 4;
    }

    .artboard-scene-hint ideogram-color-strip {
      pointer-events: auto;
    }

    .artboard[data-search-matched='true'] .artboard-frame {
      box-shadow:
        0 0 0 2.5px var(--en-color-success-text, #16a34a),
        0 10px 28px color-mix(in srgb, var(--en-color-success-text, #16a34a) 24%, transparent);
    }

    .artboard[data-selected='true'] .artboard-frame {
      box-shadow:
        0 0 0 2px var(--en-color-action),
        0 12px 30px color-mix(in srgb, #000 22%, transparent);
    }

    .artboard[data-selected='true'][data-search-matched='true'] .artboard-frame {
      box-shadow:
        0 0 0 2px var(--en-color-action),
        0 0 0 5px color-mix(in srgb, var(--en-color-success-text, #16a34a) 60%, transparent),
        0 12px 30px color-mix(in srgb, #000 22%, transparent);
    }

    .artboard:focus-visible {
      outline: 2px solid var(--en-color-action);
      outline-offset: 4px;
    }

    .artboard-header {
      block-size: 36px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      padding: 0 0.2rem;
      cursor: grab;
      min-inline-size: 0;
    }

    .artboard-header:active {
      cursor: grabbing;
    }

    .artboard-title-cluster {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      min-inline-size: 0;
      flex: 1 1 auto;
    }

    .artboard-title {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--en-color-text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .artboard[data-selected='true'] .artboard-title {
      color: var(--en-color-action-text, var(--en-color-action));
    }

    .artboard-chips {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      flex: 0 0 auto;
    }

    .mini-chip {
      display: inline-flex;
      align-items: center;
      gap: 0.2rem;
      padding: 0.1rem 0.36rem;
      border-radius: 999px;
      font-size: 0.68rem;
      font-weight: 600;
      line-height: 1.3;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-raised);
      color: var(--en-color-text-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .mini-chip[data-tone='match'] {
      border-color: var(--en-color-success-text, #16a34a);
      background: color-mix(in srgb, var(--en-color-success-text, #16a34a) 16%, var(--en-color-surface-raised));
      color: var(--en-color-text);
    }

    .mini-chip[data-tone='error'] {
      border-color: var(--en-color-danger-text, #dc2626);
      background: color-mix(in srgb, var(--en-color-danger-text, #dc2626) 14%, var(--en-color-surface-raised));
      color: var(--en-color-text);
    }

    .mini-chip[data-tone='remix'] {
      border-color: var(--en-color-action);
      color: var(--en-color-action-text, var(--en-color-action));
    }

    .artboard-frame {
      position: relative;
      border-radius: var(--en-radius-container, 0.4375rem);
      border: 1px solid var(--en-color-boundary);
      background: var(--en-color-surface-raised);
      overflow: hidden;
      box-shadow: 0 4px 16px color-mix(in srgb, #000 12%, transparent);
    }

    .artboard-bg-grid {
      position: absolute;
      inset: 0;
      background-image:
        linear-gradient(
          to right,
          color-mix(in srgb, var(--en-color-line) 50%, transparent) 1px,
          transparent 1px
        ),
        linear-gradient(
          to bottom,
          color-mix(in srgb, var(--en-color-line) 50%, transparent) 1px,
          transparent 1px
        );
      background-size: 25% 25%;
      pointer-events: none;
    }

    .artboard-rendered-img {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      display: block;
      pointer-events: none;
    }

    .artboard-scene-hint {
      position: absolute;
      inset-inline: 0.6rem;
      inset-block-end: 0.6rem;
      padding: 0.35rem 0.5rem;
      border-radius: var(--en-radius-choice, 0.25rem);
      background: color-mix(in srgb, var(--en-color-surface) 84%, transparent);
      backdrop-filter: blur(6px);
      border: 1px solid var(--en-color-line);
      font-size: 0.69rem;
      line-height: 1.35;
      color: var(--en-color-text-muted);
      pointer-events: none;
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }

    .artboard-scene-text {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .palette-ribbon {
      display: flex;
      gap: 2px;
      block-size: 5px;
      border-radius: 999px;
      overflow: hidden;
    }

    .palette-ribbon span {
      flex: 1 1 0;
    }

    .bbox-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
    }

    .bbox-item {
      position: absolute;
      box-sizing: border-box;
      border: 1.5px solid color-mix(in srgb, var(--en-color-action) 78%, transparent);
      background: color-mix(in srgb, var(--en-color-action) 10%, transparent);
      border-radius: 4px;
      pointer-events: auto;
      cursor: move;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0.2rem;
      transition: border-color 110ms ease, background-color 110ms ease;
    }

    .bbox-item[data-type='text'] {
      border-color: color-mix(in srgb, #b45309 88%, transparent);
      background: color-mix(in srgb, #f59e0b 12%, transparent);
    }

    .bbox-item[data-has-image='true'] {
      background: color-mix(in srgb, var(--en-color-action) 5%, transparent);
    }

    .bbox-item[data-selected='true'] {
      border-width: 2px;
      border-color: var(--en-color-action);
      background: color-mix(in srgb, var(--en-color-action) 16%, transparent);
      z-index: 4;
    }

    .bbox-tag {
      position: absolute;
      inset-block-start: -1px;
      inset-inline-start: -1px;
      max-inline-size: calc(100% - 4px);
      padding: 0.08rem 0.3rem;
      border-end-end-radius: 4px;
      border-start-start-radius: 3px;
      background: var(--en-color-action);
      color: var(--en-color-on-action, #fff);
      font-size: 0.62rem;
      font-weight: 600;
      line-height: 1.25;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      pointer-events: none;
    }

    .bbox-item[data-type='text'] .bbox-tag {
      background: #92400e;
      color: #ffffff;
    }

    .bbox-text-ghost {
      font-weight: 700;
      font-size: 0.72rem;
      text-align: center;
      color: var(--en-color-text);
      overflow: hidden;
      text-overflow: ellipsis;
      max-inline-size: 94%;
      white-space: nowrap;
      pointer-events: none;
      opacity: 0.86;
    }

    .bbox-resize-se {
      position: absolute;
      inset-inline-end: -5px;
      inset-block-end: -5px;
      inline-size: 11px;
      block-size: 11px;
      border-radius: 2px;
      background: var(--en-color-surface-raised);
      border: 2px solid var(--en-color-action);
      cursor: nwse-resize;
      z-index: 5;
    }

    .run-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.45rem;
      padding: 0.85rem;
      background: color-mix(in srgb, var(--en-color-canvas) 72%, transparent);
      backdrop-filter: blur(4px);
      z-index: 6;
      text-align: center;
      pointer-events: none;
    }

    .run-overlay-label {
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--en-color-text);
    }

    .marquee {
      position: absolute;
      border: 1.5px solid var(--en-color-action);
      background: color-mix(in srgb, var(--en-color-action) 14%, transparent);
      border-radius: 2px;
      pointer-events: none;
      z-index: 20;
    }

    .empty-stage {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      pointer-events: none;
      padding: 1.5rem;
    }

    .empty-stage-card {
      pointer-events: auto;
      max-inline-size: 24rem;
      padding: 1.25rem;
      border-radius: var(--en-radius-container, 0.4375rem);
      border: 1px dashed var(--en-color-boundary);
      background: var(--en-color-surface-raised);
      text-align: center;
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      align-items: center;
    }

    .empty-stage-card p {
      margin: 0;
      font-size: 0.8125rem;
      color: var(--en-color-text-muted);
      line-height: 1.45;
    }
  `;

  #stageRect(): DOMRect | null {
    const stage = this.renderRoot.querySelector<HTMLElement>('.stage');
    return stage ? stage.getBoundingClientRect() : null;
  }

  #clientToWorld(clientX: number, clientY: number): { readonly x: number; readonly y: number } {
    const rect = this.#stageRect();
    if (!rect) return { x: 0, y: 0 };
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.viewport.panX) / this.viewport.zoom,
      y: (sy - this.viewport.panY) / this.viewport.zoom,
    };
  }

  #emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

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
  }

  #onWindowKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Space' && !this.#isEditableTarget(e.composedPath()[0])) {
      this.spaceHeld = true;
    }
  };

  #onWindowKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space') {
      this.spaceHeld = false;
    }
  };

  #isEditableTarget(target: EventTarget | undefined): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName.toLowerCase();
    return (
      tag === 'input' ||
      tag === 'textarea' ||
      tag === 'select' ||
      tag === 'en-text-field' ||
      tag === 'en-textarea' ||
      tag === 'en-number-field' ||
      target.isContentEditable
    );
  }

  #onStageWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const rect = this.#stageRect();
    if (!rect) return;
    if (e.ctrlKey || e.metaKey) {
      const factor = e.deltaY < 0 ? 1.09 : 0.92;
      const nextZoom = Math.max(
        0.25,
        Math.min(2.2, Number((this.viewport.zoom * factor).toFixed(3))),
      );
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wx = (sx - this.viewport.panX) / this.viewport.zoom;
      const wy = (sy - this.viewport.panY) / this.viewport.zoom;
      const nextPanX = Math.round(sx - wx * nextZoom);
      const nextPanY = Math.round(sy - wy * nextZoom);
      this.#emit('board-viewport-change', { zoom: nextZoom, panX: nextPanX, panY: nextPanY });
      return;
    }
    this.#emit('board-viewport-change', {
      zoom: this.viewport.zoom,
      panX: Math.round(this.viewport.panX - e.deltaX),
      panY: Math.round(this.viewport.panY - e.deltaY),
    });
  };

  #onStagePointerDown = (e: PointerEvent): void => {
    if (e.button === 2) return;
    const stage = e.currentTarget as HTMLElement;
    const isPanIntent = e.button === 1 || this.activeTool === 'pan' || this.spaceHeld;

    if (isPanIntent) {
      e.preventDefault();
      stage.setPointerCapture(e.pointerId);
      this.#drag = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: this.viewport.panX,
        startPanY: this.viewport.panY,
      };
      return;
    }

    // Clicked empty background with select tool -> marquee selection
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    stage.setPointerCapture(e.pointerId);
    this.#drag = {
      kind: 'marquee',
      startClientX: e.clientX,
      startClientY: e.clientY,
      currentClientX: e.clientX,
      currentClientY: e.clientY,
      additive,
      baseSelectedIds: additive ? [...this.selectedArtboardIds] : [],
    };
    if (!additive) {
      this.#emit('board-select-artboards', { artboardIds: [] });
    }
  };

  #onArtboardHeaderPointerDown = (ab: BoardArtboardRecord, e: PointerEvent): void => {
    if (e.button !== 0 || this.activeTool === 'pan' || this.spaceHeld) return;
    e.stopPropagation();
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const isAlreadySelected = this.selectedArtboardIds.includes(ab.id);

    if (additive) {
      this.#emit('board-select-artboard', { artboardId: ab.id, additive: true });
      return;
    }

    let movingIds: readonly string[];
    if (isAlreadySelected && this.selectedArtboardIds.length > 1) {
      movingIds = this.selectedArtboardIds;
    } else {
      this.#emit('board-select-artboard', { artboardId: ab.id, additive: false });
      movingIds = [ab.id];
    }

    const initialPositions: Record<string, { readonly x: number; readonly y: number }> = {};
    for (const item of this.artboards) {
      if (movingIds.includes(item.id)) {
        initialPositions[item.id] = { x: item.x, y: item.y };
      }
    }

    const stage = this.renderRoot.querySelector<HTMLElement>('.stage');
    stage?.setPointerCapture(e.pointerId);
    this.#drag = {
      kind: 'move-artboards',
      startClientX: e.clientX,
      startClientY: e.clientY,
      initialPositions,
      moved: false,
    };
  };

  #onArtboardFramePointerDown = (ab: BoardArtboardRecord, e: PointerEvent): void => {
    if (e.button !== 0 || this.activeTool === 'pan' || this.spaceHeld) return;
    e.stopPropagation();
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    this.#emit('board-select-artboard', { artboardId: ab.id, additive });
  };

  #onBBoxPointerDown = (
    ab: BoardArtboardRecord,
    el: ElementFormDraft,
    mode: 'move-element' | 'resize-element',
    e: PointerEvent,
  ): void => {
    if (e.button !== 0 || this.activeTool === 'pan' || this.spaceHeld) return;
    e.stopPropagation();
    const bbox = parseElementBBox(el);
    if (!bbox) return;
    this.#emit('board-select-element', { artboardId: ab.id, elementId: el.id });

    const targetEl = e.currentTarget as HTMLElement;
    const frameEl = targetEl.closest<HTMLElement>('.artboard-frame');
    if (!frameEl) return;
    const frameRect = frameEl.getBoundingClientRect();
    const stage = this.renderRoot.querySelector<HTMLElement>('.stage');
    stage?.setPointerCapture(e.pointerId);

    this.#drag = {
      kind: mode,
      artboardId: ab.id,
      elementId: el.id,
      frameRect,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBBox: bbox,
      moved: false,
    };
  };

  #onStagePointerMove = (e: PointerEvent): void => {
    const drag = this.#drag;
    if (!drag) return;

    if (drag.kind === 'pan') {
      this.#emit('board-viewport-change', {
        zoom: this.viewport.zoom,
        panX: Math.round(drag.startPanX + (e.clientX - drag.startClientX)),
        panY: Math.round(drag.startPanY + (e.clientY - drag.startClientY)),
      });
      return;
    }

    if (drag.kind === 'marquee') {
      const rect = this.#stageRect();
      if (!rect) return;
      const x1 = Math.min(drag.startClientX, e.clientX) - rect.left;
      const y1 = Math.min(drag.startClientY, e.clientY) - rect.top;
      const width = Math.abs(e.clientX - drag.startClientX);
      const height = Math.abs(e.clientY - drag.startClientY);
      this.marqueeRect = { left: x1, top: y1, width, height };

      if (width > 4 || height > 4) {
        const w1 = this.#clientToWorld(
          Math.min(drag.startClientX, e.clientX),
          Math.min(drag.startClientY, e.clientY),
        );
        const w2 = this.#clientToWorld(
          Math.max(drag.startClientX, e.clientX),
          Math.max(drag.startClientY, e.clientY),
        );
        const hits: string[] = [...drag.baseSelectedIds];
        for (const ab of this.#visibleArtboards()) {
          const dims = getArtboardWorldDimensions(ab.draft);
          const overlaps =
            ab.x < w2.x &&
            ab.x + dims.width > w1.x &&
            ab.y < w2.y &&
            ab.y + dims.totalHeight > w1.y;
          if (overlaps && !hits.includes(ab.id)) hits.push(ab.id);
        }
        this.#emit('board-select-artboards', { artboardIds: hits });
      }
      return;
    }

    if (drag.kind === 'move-artboards') {
      const dxWorld = (e.clientX - drag.startClientX) / this.viewport.zoom;
      const dyWorld = (e.clientY - drag.startClientY) / this.viewport.zoom;
      if (!drag.moved && Math.hypot(dxWorld, dyWorld) < 3) return;
      if (!drag.moved) {
        drag.moved = true;
        this.#emit('board-transaction-start', { label: 'Move artboards' });
      }
      const nextPositions: Record<string, { readonly x: number; readonly y: number }> = {};
      for (const [id, init] of Object.entries(drag.initialPositions)) {
        nextPositions[id] = {
          x: Math.round(init.x + dxWorld),
          y: Math.round(init.y + dyWorld),
        };
      }
      this.#emit('board-move-artboards', { positionsById: nextPositions });
      return;
    }

    if (drag.kind === 'move-element' || drag.kind === 'resize-element') {
      const dxPx = e.clientX - drag.startClientX;
      const dyPx = e.clientY - drag.startClientY;
      if (!drag.moved && Math.hypot(dxPx, dyPx) < 2.5) return;
      if (!drag.moved) {
        drag.moved = true;
        this.#emit('board-transaction-start', {
          label: drag.kind === 'move-element' ? 'Move element' : 'Resize element',
        });
      }
      const dxNorm = (dxPx / Math.max(1, drag.frameRect.width)) * 1000;
      const dyNorm = (dyPx / Math.max(1, drag.frameRect.height)) * 1000;
      const [y0, x0, y1, x1] = drag.startBBox;
      let nextBBox: IdeogramBBox;
      if (drag.kind === 'move-element') {
        const w = x1 - x0;
        const h = y1 - y0;
        const nx0 = Math.max(0, Math.min(1000 - w, Math.round(x0 + dxNorm)));
        const ny0 = Math.max(0, Math.min(1000 - h, Math.round(y0 + dyNorm)));
        nextBBox = [ny0, nx0, ny0 + h, nx0 + w];
      } else {
        const ny1 = Math.max(y0 + 36, Math.min(1000, Math.round(y1 + dyNorm)));
        const nx1 = Math.max(x0 + 36, Math.min(1000, Math.round(x1 + dxNorm)));
        nextBBox = [y0, x0, ny1, nx1];
      }
      this.#emit('board-element-bbox-change', {
        artboardId: drag.artboardId,
        elementId: drag.elementId,
        bbox: nextBBox,
      });
    }
  };

  #onStagePointerUp = (e: PointerEvent): void => {
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    this.marqueeRect = null;
    const stage = e.currentTarget as HTMLElement;
    if (stage.hasPointerCapture(e.pointerId)) {
      stage.releasePointerCapture(e.pointerId);
    }
    if (
      (drag.kind === 'move-artboards' ||
        drag.kind === 'move-element' ||
        drag.kind === 'resize-element') &&
      drag.moved
    ) {
      this.#emit('board-transaction-end', {});
    }
  };

  #onContextMenu = (
    targetKind: 'canvas' | 'artboard' | 'element',
    e: MouseEvent,
    artboardId?: string,
    elementId?: string,
  ): void => {
    e.preventDefault();
    e.stopPropagation();
    const world = this.#clientToWorld(e.clientX, e.clientY);
    const detail: BoardContextMenuDetail = {
      clientX: e.clientX,
      clientY: e.clientY,
      worldX: Math.round(world.x),
      worldY: Math.round(world.y),
      targetKind,
      artboardId,
      elementId,
    };
    this.#emit('board-context-menu', detail);
  };

  #onArtboardKeyDown = (ab: BoardArtboardRecord, e: KeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.#emit('board-select-artboard', {
        artboardId: ab.id,
        additive: e.shiftKey || e.metaKey || e.ctrlKey,
      });
      return;
    }
    const step = e.shiftKey ? 32 : 8;
    if (
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown'
    ) {
      e.preventDefault();
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      const movingIds = this.selectedArtboardIds.includes(ab.id)
        ? this.selectedArtboardIds
        : [ab.id];
      const positionsById: Record<string, { readonly x: number; readonly y: number }> = {};
      for (const item of this.artboards) {
        if (movingIds.includes(item.id)) {
          positionsById[item.id] = { x: item.x + dx, y: item.y + dy };
        }
      }
      this.#emit('board-move-artboards', { positionsById });
    }
  };

  #visibleArtboards(): readonly BoardArtboardRecord[] {
    const hasActiveSearch = this.search.query.trim().length > 0 && this.search.phase === 'ready';
    if (!hasActiveSearch || !this.search.filterOnly) return this.artboards;
    return this.artboards.filter((ab) => this.search.resultsByArtboardId[ab.id]?.matched);
  }

  #renderArtboard(ab: BoardArtboardRecord): TemplateResult {
    const dims = getArtboardWorldDimensions(ab.draft);
    const isSelected = this.selectedArtboardIds.includes(ab.id);
    const validation = this.validations[ab.id];
    const errorCount = validation?.errors.length ?? 0;
    const advisoryCount = this.advisories[ab.id]?.length ?? 0;
    const runState = this.runStates[ab.id];
    const isGenerating =
      runState?.phase === 'queued' ||
      runState?.phase === 'submitting' ||
      runState?.phase === 'polling';

    const hasActiveSearch = this.search.query.trim().length > 0 && this.search.phase === 'ready';
    const matchInfo = hasActiveSearch ? this.search.resultsByArtboardId[ab.id] : undefined;
    const isMatched = Boolean(matchInfo?.matched);
    const isDimmed = hasActiveSearch && !isMatched;
    const hasUsageHighlight = this.highlightedArtboardIds.length > 0;
    const isUsageHighlighted = this.highlightedArtboardIds.includes(ab.id);
    const isUsageDimmed = hasUsageHighlight && !isUsageHighlighted;
    const palette = ab.draft.caption.colorPalette.slice(0, 8);

    return html`
      <div
        class="artboard"
        role="group"
        tabindex="0"
        data-artboard-id=${ab.id}
        data-selected=${isSelected ? 'true' : 'false'}
        data-search-matched=${isMatched ? 'true' : 'false'}
        data-search-dimmed=${isDimmed ? 'true' : 'false'}
        data-usage-highlighted=${isUsageHighlighted ? 'true' : 'false'}
        data-usage-dimmed=${isUsageDimmed ? 'true' : 'false'}
        aria-label=${`Artboard ${ab.title}, ${ab.draft.generation.width} by ${ab.draft.generation.height}, ${ab.draft.caption.elements.length} elements${isSelected ? ', selected' : ''}`}
        style="left:${ab.x}px;top:${ab.y}px;width:${dims.width}px;"
        @keydown=${(e: KeyboardEvent) => this.#onArtboardKeyDown(ab, e)}
        @contextmenu=${(e: MouseEvent) => this.#onContextMenu('artboard', e, ab.id)}
      >
        <div
          class="artboard-header"
          data-artboard-header=${ab.id}
          @pointerdown=${(e: PointerEvent) => this.#onArtboardHeaderPointerDown(ab, e)}
        >
          <div class="artboard-title-cluster">
            <span class="artboard-title" title=${ab.title}>${ab.title}</span>
          </div>
          <div class="artboard-chips">
            ${
              ab.remixedFromArtboardId
                ? html`<span class="mini-chip" data-tone="remix">Remix</span>`
                : nothing
            }
            ${
              isMatched && matchInfo
                ? html`
                  <span class="mini-chip" data-tone="match" title=${matchInfo.reason}>
                    ${Math.round(matchInfo.score * 100)}%
                  </span>
                `
                : nothing
            }
            ${
              errorCount > 0
                ? html`<span class="mini-chip" data-tone="error">${errorCount} err</span>`
                : advisoryCount > 0
                  ? html`<span class="mini-chip">${advisoryCount} sync</span>`
                  : nothing
            }
            <span class="mini-chip">
              ${ab.draft.generation.width}×${ab.draft.generation.height}
            </span>
          </div>
        </div>

        <div
          class="artboard-frame"
          style="width:${dims.width}px;height:${dims.height}px;"
          @pointerdown=${(e: PointerEvent) => this.#onArtboardFramePointerDown(ab, e)}
        >
          <div class="artboard-bg-grid"></div>

          ${
            ab.latestImageUrl
              ? html`
                <img
                  class="artboard-rendered-img"
                  src=${ab.latestImageUrl}
                  alt=${`Generated preview for ${ab.title}`}
                  draggable="false"
                />
              `
              : nothing
          }

          ${
            this.showBBoxOverlays
              ? html`
                <div class="bbox-layer">
                  ${ab.draft.caption.elements.map((el, idx) => {
                    const bbox = parseElementBBox(el);
                    if (!bbox) return nothing;
                    const [yMin, xMin, yMax, xMax] = bbox;
                    const elSelected =
                      this.selectedElementRef?.artboardId === ab.id &&
                      this.selectedElementRef?.elementId === el.id;
                    const elUsageHighlighted = this.highlightedElementIds.includes(
                      `${ab.id}:${el.id}`,
                    );
                    const label = summarizeElementLabel(el, idx);
                    return html`
                      <div
                        class="bbox-item"
                        data-artboard-id=${ab.id}
                        data-element-id=${el.id}
                        data-type=${el.type}
                        data-selected=${elSelected ? 'true' : 'false'}
                        data-usage-highlighted=${elUsageHighlighted ? 'true' : 'false'}
                        data-has-image=${ab.latestImageUrl ? 'true' : 'false'}
                        style="top:${yMin / 10}%;left:${xMin / 10}%;width:${(xMax - xMin) / 10}%;height:${(yMax - yMin) / 10}%;"
                        @pointerdown=${(e: PointerEvent) =>
                          this.#onBBoxPointerDown(ab, el, 'move-element', e)}
                        @contextmenu=${(e: MouseEvent) =>
                          this.#onContextMenu('element', e, ab.id, el.id)}
                      >
                        <span class="bbox-tag">${label}</span>
                        ${
                          el.type === 'text' && el.text && !ab.latestImageUrl
                            ? html`<span class="bbox-text-ghost">${el.text}</span>`
                            : nothing
                        }
                        ${
                          elSelected
                            ? html`
                              <span
                                class="bbox-resize-se"
                                title="Resize element bounding box"
                                @pointerdown=${(e: PointerEvent) =>
                                  this.#onBBoxPointerDown(ab, el, 'resize-element', e)}
                              ></span>
                            `
                            : nothing
                        }
                      </div>
                    `;
                  })}
                </div>
              `
              : nothing
          }

          ${
            !ab.latestImageUrl
              ? html`
                <div class="artboard-scene-hint">
                  <span class="artboard-scene-text">
                    ${ab.draft.caption.highLevelDescription || 'Describe your scene in the inspector…'}
                  </span>
                  ${
                    palette.length > 0
                      ? html`
                        <ideogram-color-strip
                          size="thin"
                          label=${`${ab.title} color palette`}
                          .colors=${palette}
                        ></ideogram-color-strip>
                      `
                      : nothing
                  }
                </div>
              `
              : nothing
          }

          ${
            isGenerating
              ? html`
                <div class="run-overlay" role="status" aria-live="polite">
                  <span class="run-overlay-label">
                    ${
                      runState?.phase === 'queued'
                        ? 'Queued for generation…'
                        : runState?.phase === 'submitting'
                          ? 'Submitting prompt…'
                          : `Generating${runState?.progress !== null && runState?.progress !== undefined ? ` (${Math.round(runState.progress * 100)}%)` : '…'}`
                    }
                  </span>
                  <en-progress-bar
                    label="Generation progress"
                    ?indeterminate=${runState?.progress === null || runState?.progress === undefined}
                    value=${runState?.progress ? Math.round(runState.progress * 100) : 0}
                  ></en-progress-bar>
                </div>
              `
              : nothing
          }
        </div>
      </div>
    `;
  }

  protected override render(): TemplateResult {
    const visible = this.#visibleArtboards();
    const gridSize = Math.max(12, Math.round(24 * this.viewport.zoom));
    const cursorMode =
      this.#drag?.kind === 'pan'
        ? 'panning'
        : this.activeTool === 'pan' || this.spaceHeld
          ? 'pan'
          : 'select';

    return html`
      <div
        class="stage"
        data-cursor=${cursorMode}
        style="background-size:${gridSize}px ${gridSize}px;background-position:${this.viewport.panX}px ${this.viewport.panY}px;"
        @wheel=${this.#onStageWheel}
        @pointerdown=${this.#onStagePointerDown}
        @pointermove=${this.#onStagePointerMove}
        @pointerup=${this.#onStagePointerUp}
        @pointercancel=${this.#onStagePointerUp}
        @contextmenu=${(e: MouseEvent) => this.#onContextMenu('canvas', e)}
      >
        <div
          class="world"
          style="transform:translate(${this.viewport.panX}px,${this.viewport.panY}px) scale(${this.viewport.zoom});"
        >
          ${visible.map((ab) => this.#renderArtboard(ab))}
        </div>

        ${
          this.marqueeRect
            ? html`
              <div
                class="marquee"
                style="left:${this.marqueeRect.left}px;top:${this.marqueeRect.top}px;width:${this.marqueeRect.width}px;height:${this.marqueeRect.height}px;"
              ></div>
            `
            : nothing
        }

        ${
          visible.length === 0
            ? html`
              <div class="empty-stage">
                <div class="empty-stage-card">
                  <p>
                    ${
                      this.artboards.length === 0
                        ? 'This canvas has no artboards yet. Add an artboard to start composing prompts.'
                        : `No artboards matched "${this.search.query}". Clear or widen your search filter to view all ${this.artboards.length} artboards.`
                    }
                  </p>
                  ${
                    this.artboards.length === 0
                      ? html`
                        <en-button
                          size="small"
                          variant="primary"
                          @click=${() => this.#emit('board-request-add-artboard', {})}
                        >
                          + New Artboard
                        </en-button>
                      `
                      : html`
                        <en-button
                          size="small"
                          variant="secondary"
                          @click=${() => this.#emit('board-clear-search', {})}
                        >
                          Clear Search Filter
                        </en-button>
                      `
                  }
                </div>
              </div>
            `
            : nothing
        }
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-board-canvas': IdeogramBoardCanvas;
  }
}
