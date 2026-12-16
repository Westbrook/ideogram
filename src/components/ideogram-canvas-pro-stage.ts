/**
 * Full-bleed interactive single-frame stage (`<ideogram-canvas-pro-stage>`).
 *
 * Minimalist & Just-in-Time mechanics:
 * - Quiet-at-rest regions: bounding boxes stay hidden while admiring a rendered image and
 *   appear softly on pointer hover, active draw, or selection.
 * - Draw-to-Place: drag directly on the frame to sketch a region, then type an idea right in place.
 * - Proximity Region HUD: anchored directly to the selected region (Label, Mute, 9-Zone Snap,
 *   Save to Elements, Duplicate, Delete) — zero docked right-hand inspector.
 * - Corner `vN ▾` Take Pill & `\` A/B Peel using `clip-path: inset(...)`.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { clampRegionBounds, zoneToBounds } from '../state/abstract-scene-adapter.js';
import type {
  AbstractIdeaRegion,
  AbstractRegionBounds,
  AbstractScene,
  CompositionZoneId,
} from '../state/abstract-scene-model.js';
import type { CanvasProTake } from '../state/ideogram-canvas-pro-store.js';
import { renderStudioIcon } from './studio-icons.js';

interface DragInteraction {
  readonly mode: 'draw' | 'move' | 'resize';
  readonly ideaId?: string;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly frameRect: DOMRect;
  readonly startBounds?: AbstractRegionBounds;
}

export class IdeogramCanvasProStage extends LitElement {
  static override properties = {
    scene: { attribute: false },
    selectedIdeaId: { type: String },
    activeTake: { attribute: false },
    previousTake: { attribute: false },
    takes: { attribute: false },
    activeTakeIndex: { type: Number },
    zoom: { type: Number },
    peeling: { type: Boolean },
    peelPct: { state: true },
    frameHovered: { state: true },
    draftDrawBounds: { state: true },
    pendingPlaceBounds: { state: true },
    pendingPlaceText: { state: true },
  };

  declare scene: AbstractScene | null;
  declare selectedIdeaId: string | null;
  declare activeTake: CanvasProTake | null;
  declare previousTake: CanvasProTake | null;
  declare takes: readonly CanvasProTake[];
  declare activeTakeIndex: number;
  declare zoom: number;
  declare peeling: boolean;
  declare peelPct: number;
  declare frameHovered: boolean;
  declare draftDrawBounds: AbstractRegionBounds | null;
  declare pendingPlaceBounds: AbstractRegionBounds | null;
  declare pendingPlaceText: string;

  #drag: DragInteraction | null = null;

  constructor() {
    super();
    this.scene = null;
    this.selectedIdeaId = null;
    this.activeTake = null;
    this.previousTake = null;
    this.takes = [];
    this.activeTakeIndex = 0;
    this.zoom = 1;
    this.peeling = false;
    this.peelPct = 50;
    this.frameHovered = false;
    this.draftDrawBounds = null;
    this.pendingPlaceBounds = null;
    this.pendingPlaceText = '';
  }

  static override styles = css`
    :host {
      display: grid;
      place-items: center;
      inline-size: 100%;
      block-size: 100%;
      position: relative;
      overflow: hidden;
      background:
        radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--en-color-text) 9%, transparent) 1px, transparent 0)
          0 0 / 22px 22px,
        var(--en-color-canvas);
      user-select: none;
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
    }

    .stage-wrap {
      display: grid;
      place-items: center;
      padding: 2rem 2rem 7.5rem;
      transform-origin: center center;
    }

    .frame {
      position: relative;
      background: var(--en-color-surface-raised);
      border-radius: 0.65rem;
      border: 1px solid color-mix(in srgb, var(--en-color-text) 12%, var(--en-color-line));
      box-shadow: 0 22px 60px color-mix(in srgb, #000 28%, transparent);
      overflow: visible;
      cursor: crosshair;
      touch-action: none;
    }

    .frame-media {
      position: absolute;
      inset: 0;
      border-radius: inherit;
      overflow: hidden;
      display: grid;
      place-items: center;
      background: linear-gradient(
        145deg,
        var(--en-color-surface-subtle),
        color-mix(in srgb, var(--en-color-surface) 92%, var(--en-color-action, #2563eb) 8%)
      );
    }

    .frame-media img {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      pointer-events: none;
    }

    .peel-divider {
      position: absolute;
      inset-block: 0;
      inline-size: 2px;
      background: #fff;
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
      pointer-events: none;
      z-index: 8;
    }

    .empty-stage-hint {
      text-align: center;
      padding: 1.5rem;
      max-inline-size: 26ch;
      color: var(--en-color-text-muted);
      font-size: 0.82rem;
      line-height: 1.45;
      pointer-events: none;
    }

    .empty-stage-hint strong {
      display: block;
      color: var(--en-color-text);
      margin-bottom: 0.25rem;
      font-size: 0.88rem;
    }

    .guides {
      position: absolute;
      inset: 0;
      border-radius: inherit;
      pointer-events: none;
      opacity: 0;
      transition: opacity 160ms ease;
    }

    .frame[data-show-regions='true'] .guides {
      opacity: 0.35;
    }

    .guide-v1,
    .guide-v2,
    .guide-h1,
    .guide-h2 {
      position: absolute;
      background: color-mix(in srgb, var(--en-color-text) 28%, transparent);
    }
    .guide-v1 { inset-block: 0; inset-inline-start: 33.333%; inline-size: 1px; }
    .guide-v2 { inset-block: 0; inset-inline-start: 66.666%; inline-size: 1px; }
    .guide-h1 { inset-inline: 0; inset-block-start: 33.333%; block-size: 1px; }
    .guide-h2 { inset-inline: 0; inset-block-start: 66.666%; block-size: 1px; }

    .region {
      position: absolute;
      box-sizing: border-box;
      border-radius: 0.375rem;
      border: 1.5px solid color-mix(in srgb, var(--en-color-action, #2563eb) 72%, #fff);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 10%, transparent);
      cursor: grab;
      opacity: 0;
      transition: opacity 150ms ease, border-color 140ms ease, background-color 140ms ease;
      z-index: 4;
    }

    .frame[data-show-regions='true'] .region,
    .region[data-selected='true'] {
      opacity: 1;
    }

    .region[data-muted='true'] {
      border-style: dashed;
      border-color: color-mix(in srgb, var(--en-color-text-muted) 75%, transparent);
      background: color-mix(in srgb, var(--en-color-surface) 22%, transparent);
    }

    .region[data-selected='true'] {
      border-width: 2px;
      border-color: var(--en-color-action, #2563eb);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 14%, transparent);
      z-index: 6;
    }

    .region:focus-visible {
      opacity: 1;
      outline: 2px solid #fff;
      outline-offset: 2px;
    }

    .region-tag {
      position: absolute;
      inset-block-start: 0.25rem;
      inset-inline-start: 0.25rem;
      max-inline-size: calc(100% - 0.5rem);
      padding: 0.12rem 0.42rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--en-color-surface-raised) 88%, transparent);
      backdrop-filter: blur(8px);
      color: var(--en-color-text);
      font-size: 0.68rem;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
    }

    .resize-handle {
      position: absolute;
      inset-inline-end: -5px;
      inset-block-end: -5px;
      inline-size: 11px;
      block-size: 11px;
      border-radius: 3px;
      background: var(--en-color-action, #2563eb);
      border: 1.5px solid #fff;
      cursor: nwse-resize;
    }

    .draft-box {
      position: absolute;
      border: 2px dashed var(--en-color-action, #2563eb);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 14%, transparent);
      border-radius: 0.375rem;
      pointer-events: none;
      z-index: 7;
    }

    .proximity-hud {
      position: absolute;
      inset-inline-start: 50%;
      inset-block-end: calc(100% + 0.5rem);
      transform: translateX(-50%);
      display: flex;
      align-items: center;
      gap: 0.25rem;
      padding: 0.28rem 0.4rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--en-color-surface-raised) 90%, transparent);
      backdrop-filter: blur(18px) saturate(160%);
      border: 1px solid color-mix(in srgb, var(--en-color-text) 14%, var(--en-color-line));
      box-shadow: 0 8px 24px color-mix(in srgb, #000 28%, transparent);
      z-index: 15;
      white-space: nowrap;
      cursor: default;
    }

    .hud-input {
      inline-size: 11.5rem;
      border: 0;
      background: transparent;
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.74rem;
      padding: 0.15rem 0.35rem;
      border-radius: 0.25rem;
    }

    .hud-input:focus-visible {
      outline: 2px solid var(--en-color-action, #2563eb);
    }

    .hud-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.2rem;
      padding: 0.22rem 0.42rem;
      border-radius: 999px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--en-color-text-muted);
      font: inherit;
      font-size: 0.7rem;
      font-weight: 600;
      cursor: pointer;
    }

    .hud-btn:hover {
      color: var(--en-color-text);
      background: color-mix(in srgb, var(--en-color-text) 8%, transparent);
    }

    .hud-btn[aria-pressed='true'] {
      color: var(--en-color-action, #2563eb);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 14%, transparent);
    }

    .take-pill-wrap {
      position: absolute;
      inset-block-start: 0.6rem;
      inset-inline-end: 0.6rem;
      z-index: 10;
    }

    .take-pill {
      appearance: none;
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      padding: 0.24rem 0.55rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--en-color-surface-raised) 86%, transparent);
      backdrop-filter: blur(14px);
      border: 1px solid var(--en-color-line);
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.72rem;
      font-weight: 650;
      cursor: pointer;
    }

    .takes-strip {
      display: flex;
      gap: 0.45rem;
      max-inline-size: min(360px, 85vw);
      overflow-x: auto;
    }

    .take-thumb {
      appearance: none;
      padding: 0;
      inline-size: 64px;
      block-size: 64px;
      border-radius: 0.4rem;
      overflow: hidden;
      border: 2px solid transparent;
      background: var(--en-color-surface-subtle);
      cursor: pointer;
      flex: 0 0 auto;
    }

    .take-thumb[aria-pressed='true'] {
      border-color: var(--en-color-action, #2563eb);
    }

    .take-thumb img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      display: block;
    }

    .zone-grid {
      display: grid;
      grid-template-columns: repeat(3, 1.8rem);
      gap: 0.25rem;
    }

    .zone-cell {
      appearance: none;
      block-size: 1.5rem;
      border-radius: 0.25rem;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      cursor: pointer;
    }

    .zone-cell:hover {
      border-color: var(--en-color-action, #2563eb);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 18%, transparent);
    }
  `;

  #emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #frameSizePx(): { readonly width: number; readonly height: number } {
    const w = this.scene?.width || 1024;
    const h = this.scene?.height || 1024;
    const maxDim = 540;
    const scale = Math.min(maxDim / w, maxDim / h);
    return {
      width: Math.round(w * scale),
      height: Math.round(h * scale),
    };
  }

  #onFramePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('.proximity-hud') || target.closest('.take-pill-wrap')) return;
    const frame = this.renderRoot.querySelector<HTMLElement>('.frame');
    if (!frame) return;
    const rect = frame.getBoundingClientRect();

    this.pendingPlaceBounds = null;
    this.pendingPlaceText = '';
    this.#emit('select-idea', { id: null });

    frame.setPointerCapture(e.pointerId);
    this.#drag = {
      mode: 'draw',
      startClientX: e.clientX,
      startClientY: e.clientY,
      frameRect: rect,
    };
  }

  #onRegionPointerDown(e: PointerEvent, idea: AbstractIdeaRegion, mode: 'move' | 'resize'): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    const frame = this.renderRoot.querySelector<HTMLElement>('.frame');
    if (!frame) return;
    this.#emit('select-idea', { id: idea.id });
    frame.setPointerCapture(e.pointerId);
    this.#drag = {
      mode,
      ideaId: idea.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      frameRect: frame.getBoundingClientRect(),
      startBounds: idea.bounds,
    };
  }

  #onFramePointerMove(e: PointerEvent): void {
    if (this.peeling) {
      const frame = this.renderRoot.querySelector<HTMLElement>('.frame');
      if (frame) {
        const rect = frame.getBoundingClientRect();
        const pct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
        this.peelPct = Math.round(pct);
      }
      return;
    }

    const drag = this.#drag;
    if (!drag) return;
    const dxPct = ((e.clientX - drag.startClientX) / drag.frameRect.width) * 100;
    const dyPct = ((e.clientY - drag.startClientY) / drag.frameRect.height) * 100;

    if (drag.mode === 'draw') {
      const sx = ((drag.startClientX - drag.frameRect.left) / drag.frameRect.width) * 100;
      const sy = ((drag.startClientY - drag.frameRect.top) / drag.frameRect.height) * 100;
      const ex = ((e.clientX - drag.frameRect.left) / drag.frameRect.width) * 100;
      const ey = ((e.clientY - drag.frameRect.top) / drag.frameRect.height) * 100;
      const width = Math.abs(ex - sx);
      const height = Math.abs(ey - sy);
      if (width > 3 && height > 3) {
        this.draftDrawBounds = clampRegionBounds({
          left: Math.min(sx, ex),
          top: Math.min(sy, ey),
          width,
          height,
        });
      }
      return;
    }

    if (drag.mode === 'move' && drag.ideaId && drag.startBounds) {
      const next = clampRegionBounds({
        ...drag.startBounds,
        left: drag.startBounds.left + dxPct,
        top: drag.startBounds.top + dyPct,
      });
      this.#emit('move-idea-bounds', { id: drag.ideaId, bounds: next, commit: false });
      return;
    }

    if (drag.mode === 'resize' && drag.ideaId && drag.startBounds) {
      const next = clampRegionBounds({
        ...drag.startBounds,
        width: drag.startBounds.width + dxPct,
        height: drag.startBounds.height + dyPct,
      });
      this.#emit('move-idea-bounds', { id: drag.ideaId, bounds: next, commit: false });
    }
  }

  #onFramePointerUp(e: PointerEvent): void {
    const drag = this.#drag;
    if (!drag) return;
    const frame = this.renderRoot.querySelector<HTMLElement>('.frame');
    if (frame?.hasPointerCapture(e.pointerId)) {
      frame.releasePointerCapture(e.pointerId);
    }
    if (drag.mode === 'draw' && this.draftDrawBounds) {
      this.pendingPlaceBounds = this.draftDrawBounds;
      this.draftDrawBounds = null;
      this.pendingPlaceText = '';
      void this.updateComplete.then(() => {
        this.renderRoot.querySelector<HTMLInputElement>('[data-draw-place-input]')?.focus();
      });
    }
    this.#drag = null;
  }

  #commitDrawPlace(): void {
    const raw = this.pendingPlaceText.trim();
    const bounds = this.pendingPlaceBounds;
    if (!raw || !bounds) {
      this.pendingPlaceBounds = null;
      this.pendingPlaceText = '';
      return;
    }
    const isQuoted =
      (raw.startsWith('"') && raw.endsWith('"') && raw.length > 2) ||
      (raw.startsWith("'") && raw.endsWith("'") && raw.length > 2);
    this.#emit('place-drawn-idea', {
      kind: isQuoted ? 'copy' : 'subject',
      text: isQuoted ? raw.slice(1, -1).trim() : raw,
      bounds,
    });
    this.pendingPlaceBounds = null;
    this.pendingPlaceText = '';
  }

  #renderRegionHud(idea: AbstractIdeaRegion): TemplateResult {
    const zones: readonly CompositionZoneId[] = [
      'top-left',
      'top-center',
      'top-right',
      'middle-left',
      'center',
      'middle-right',
      'bottom-left',
      'bottom-center',
      'bottom-right',
    ];
    const snapTriggerId = `snap-trigger-${idea.id}`;
    return html`
      <div
        class="proximity-hud"
        data-region-hud=${idea.id}
        @pointerdown=${(e: Event) => e.stopPropagation()}
      >
        <input
          type="text"
          class="hud-input"
          aria-label="Edit idea text"
          .value=${idea.kind === 'copy' ? idea.copyText : idea.description}
          @input=${(e: Event) => {
            const val = (e.target as HTMLInputElement).value;
            this.#emit('edit-idea-text', { id: idea.id, value: val });
          }}
        />
        <button
          type="button"
          class="hud-btn"
          data-mute-idea=${idea.id}
          aria-pressed=${idea.muted ? 'true' : 'false'}
          title=${idea.muted ? 'Unmute idea in renders' : 'Mute idea temporarily'}
          @click=${() => this.#emit('toggle-mute-idea', { id: idea.id })}
        >
          ${idea.muted ? 'Muted' : 'Mute'}
        </button>
        <button type="button" id=${snapTriggerId} class="hud-btn" title="Snap to composition zone">
          Snap
        </button>
        <en-popover for=${snapTriggerId} label="Quick placement zone" placement="top" arrow>
          <div class="zone-grid" role="group" aria-label="Composition zones">
            ${zones.map(
              (z) => html`
                <button
                  type="button"
                  class="zone-cell"
                  aria-label=${`Snap to ${z}`}
                  @click=${() =>
                    this.#emit('move-idea-bounds', {
                      id: idea.id,
                      bounds: zoneToBounds(z),
                      commit: true,
                    })}
                ></button>
              `,
            )}
          </div>
        </en-popover>
        <button
          type="button"
          class="hud-btn"
          data-save-idea=${idea.id}
          title="Save idea to /elements"
          @click=${() => this.#emit('save-idea-request', { idea })}
        >
          Save
        </button>
        <button
          type="button"
          class="hud-btn"
          title="Duplicate idea"
          @click=${() => this.#emit('duplicate-idea', { id: idea.id })}
        >
          ${renderStudioIcon('copy')}
        </button>
        <button
          type="button"
          class="hud-btn"
          aria-label="Delete idea"
          @click=${() => this.#emit('delete-idea', { id: idea.id })}
        >
          <en-icon name="trash" size="inherit"></en-icon>
        </button>
      </div>
    `;
  }

  protected override render(): TemplateResult {
    const scene = this.scene;
    if (!scene) return html``;
    const { width, height } = this.#frameSizePx();
    const hasRender = Boolean(this.activeTake?.imageUrl);
    const showRegions =
      !hasRender ||
      this.frameHovered ||
      Boolean(this.selectedIdeaId) ||
      Boolean(this.draftDrawBounds) ||
      Boolean(this.pendingPlaceBounds);

    return html`
      <div class="stage-wrap" style=${`transform:scale(${this.zoom});`}>
        <div
          class="frame"
          data-canvas-pro-frame
          data-show-regions=${showRegions ? 'true' : 'false'}
          style=${`inline-size:${width}px;block-size:${height}px;`}
          @pointerenter=${() => {
            this.frameHovered = true;
          }}
          @pointerleave=${() => {
            this.frameHovered = false;
          }}
          @pointerdown=${this.#onFramePointerDown}
          @pointermove=${this.#onFramePointerMove}
          @pointerup=${this.#onFramePointerUp}
        >
          <div class="frame-media">
            ${
              this.activeTake?.imageUrl
                ? html`<img src=${this.activeTake.imageUrl} alt=${scene.concept || 'Rendered artwork'} />`
                : html`
                    <div class="empty-stage-hint">
                      <strong>Draw anywhere to place an idea</strong>
                      Or press <code>/</code> to drop saved subjects, looks, or palettes from Elements.
                    </div>
                  `
            }
            ${
              this.peeling && this.previousTake?.imageUrl
                ? html`
                    <img
                      src=${this.previousTake.imageUrl}
                      alt="Previous take comparison"
                      style=${`clip-path:inset(0 ${100 - this.peelPct}% 0 0);z-index:7;`}
                    />
                    <div class="peel-divider" style=${`inset-inline-start:${this.peelPct}%;`}></div>
                  `
                : nothing
            }
          </div>

          <div class="guides" aria-hidden="true">
            <div class="guide-v1"></div>
            <div class="guide-v2"></div>
            <div class="guide-h1"></div>
            <div class="guide-h2"></div>
          </div>

          ${scene.ideas.map((idea) => {
            const isSelected = idea.id === this.selectedIdeaId;
            return html`
              <div
                class="region"
                role="group"
                tabindex="0"
                data-idea-region=${idea.id}
                data-selected=${isSelected ? 'true' : 'false'}
                data-muted=${idea.muted ? 'true' : 'false'}
                aria-label=${`${idea.kind === 'copy' ? 'Copy' : 'Subject'}: ${idea.label}${idea.muted ? ' (muted)' : ''}`}
                style=${`inset-block-start:${idea.bounds.top}%;inset-inline-start:${idea.bounds.left}%;inline-size:${idea.bounds.width}%;block-size:${idea.bounds.height}%;`}
                @pointerdown=${(e: PointerEvent) => this.#onRegionPointerDown(e, idea, 'move')}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    this.#emit('select-idea', { id: idea.id });
                  } else if (e.key === 'Backspace' || e.key === 'Delete') {
                    e.preventDefault();
                    this.#emit('delete-idea', { id: idea.id });
                  }
                }}
              >
                <span class="region-tag">${idea.muted ? `Muted · ${idea.label}` : idea.label}</span>
                ${
                  isSelected
                    ? html`
                        ${this.#renderRegionHud(idea)}
                        <div
                          class="resize-handle"
                          @pointerdown=${(e: PointerEvent) =>
                            this.#onRegionPointerDown(e, idea, 'resize')}
                        ></div>
                      `
                    : nothing
                }
              </div>
            `;
          })}

          ${
            this.draftDrawBounds
              ? html`
                  <div
                    class="draft-box"
                    style=${`inset-block-start:${this.draftDrawBounds.top}%;inset-inline-start:${this.draftDrawBounds.left}%;inline-size:${this.draftDrawBounds.width}%;block-size:${this.draftDrawBounds.height}%;`}
                  ></div>
                `
              : nothing
          }

          ${
            this.pendingPlaceBounds
              ? html`
                  <div
                    class="draft-box"
                    style=${`inset-block-start:${this.pendingPlaceBounds.top}%;inset-inline-start:${this.pendingPlaceBounds.left}%;inline-size:${this.pendingPlaceBounds.width}%;block-size:${this.pendingPlaceBounds.height}%;pointer-events:auto;`}
                  >
                    <div class="proximity-hud" @pointerdown=${(e: Event) => e.stopPropagation()}>
                      <input
                        type="text"
                        class="hud-input"
                        data-draw-place-input
                        aria-label="What belongs in this region?"
                        placeholder='What belongs here? ("Quoted" for copy)'
                        .value=${this.pendingPlaceText}
                        @input=${(e: Event) => {
                          this.pendingPlaceText = (e.target as HTMLInputElement).value;
                        }}
                        @keydown=${(e: KeyboardEvent) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            this.#commitDrawPlace();
                          } else if (e.key === 'Escape') {
                            this.pendingPlaceBounds = null;
                            this.pendingPlaceText = '';
                          }
                        }}
                      />
                      <button type="button" class="hud-btn" @click=${this.#commitDrawPlace}>
                        Place
                      </button>
                    </div>
                  </div>
                `
              : nothing
          }

          ${
            this.takes.length > 0
              ? html`
                  <div class="take-pill-wrap">
                    <button
                      type="button"
                      id="canvas-pro-take-trigger"
                      class="take-pill"
                      title="Switch takes (or hold \\ to peel previous take)"
                    >
                      v${this.takes.length - this.activeTakeIndex} ▾
                    </button>
                    <en-popover for="canvas-pro-take-trigger" label="Session takes" placement="bottom-end" arrow>
                      <div class="takes-strip">
                        ${this.takes.map(
                          (take, idx) => html`
                            <button
                              type="button"
                              class="take-thumb"
                              aria-label=${take.label}
                              aria-pressed=${idx === this.activeTakeIndex ? 'true' : 'false'}
                              @click=${() => this.#emit('select-take', { index: idx })}
                            >
                              <img src=${take.imageUrl} alt=${take.label} />
                            </button>
                          `,
                        )}
                      </div>
                    </en-popover>
                  </div>
                `
              : nothing
          }
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-canvas-pro-stage': IdeogramCanvasProStage;
  }
}
