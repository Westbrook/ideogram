/**
 * Unified Zoom & Fit-All toolbar capsule (`<ideogram-zoom-controls>`).
 * Normalizes the Canvas Studio segmented zoom capsule `[ − | 100% | + ]` + `Fit All`
 * across both Canvas Studio (`/canvas`) and Multi-Canvas Studio (`/boards`).
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { renderStudioIcon } from './studio-icons.js';

export class IdeogramZoomControls extends LitElement {
  static override properties = {
    zoom: { type: Number },
    showFitAll: { type: Boolean, attribute: 'show-fit-all' },
    fitLabel: { type: String, attribute: 'fit-label' },
  };

  declare zoom: number;
  declare showFitAll: boolean;
  declare fitLabel: string;

  constructor() {
    super();
    this.zoom = 1;
    this.showFitAll = true;
    this.fitLabel = 'Fit All';
  }

  static override styles = css`
    :host {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      flex: 0 0 auto;
    }

    .zoom-capsule {
      display: inline-flex;
      align-items: center;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      padding: 0.0625rem;
      gap: 0.0625rem;
    }

    .zoom-pct {
      min-inline-size: 3.1rem;
      font-variant-numeric: tabular-nums;
    }
  `;

  #emit(name: string): void {
    this.dispatchEvent(new CustomEvent(name, { bubbles: true, composed: true }));
  }

  protected override render(): TemplateResult {
    const pct = Math.round(this.zoom * 100);
    return html`
      <en-toolbar class="zoom-capsule" label="Zoom controls">
        <en-button
          id="zoom-out-btn"
          variant="ghost"
          size="small"
          icon-only
          title="Zoom out"
          @click=${() => this.#emit('zoom-out')}
        >
          ${renderStudioIcon('minus', { slot: 'prefix' })}
          <span slot="label">Zoom out</span>
        </en-button>
        <en-button
          id="zoom-reset-btn"
          class="zoom-pct"
          variant="ghost"
          size="small"
          title="Reset zoom to 100%"
          @click=${() => this.#emit('zoom-reset')}
        >
          ${pct}%
        </en-button>
        <en-button
          id="zoom-in-btn"
          variant="ghost"
          size="small"
          icon-only
          title="Zoom in"
          @click=${() => this.#emit('zoom-in')}
        >
          ${renderStudioIcon('plus', { slot: 'prefix' })}
          <span slot="label">Zoom in</span>
        </en-button>
      </en-toolbar>
      ${
        this.showFitAll
          ? html`
            <en-button
              id="zoom-fit-btn"
              variant="secondary"
              size="small"
              title="Fit content to viewport"
              @click=${() => this.#emit('zoom-fit')}
            >
              ${this.fitLabel}
            </en-button>
          `
          : nothing
      }
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-zoom-controls': IdeogramZoomControls;
  }
}
