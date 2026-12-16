/**
 * Visual Look & Lighting picker (`<ideogram-look-picker>`) shared by Canvas Pro and Boards Pro.
 * Renders tactile Look cards (hiding photo vs art_style mutual exclusion) and Lighting mood chips.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import {
  ABSTRACT_LOOK_PRESETS,
  LIGHTING_MOOD_CHIPS,
} from '../state/abstract-look-presets.js';
import type { AbstractLookPreset, AbstractLookSpec } from '../state/abstract-scene-model.js';
import type { StylePaletteAssetItem } from '../state/workspace-storage.js';

export class IdeogramLookPicker extends LitElement {
  static override properties = {
    activeLook: { attribute: false },
    savedStyles: { attribute: false },
  };

  declare activeLook: AbstractLookSpec | null;
  declare savedStyles: readonly StylePaletteAssetItem[];

  constructor() {
    super();
    this.activeLook = null;
    this.savedStyles = [];
  }

  static override styles = css`
    :host {
      display: block;
      inline-size: min(360px, 88vw);
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
      color: var(--en-color-text);
    }

    .picker {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }

    .section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 0.7rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--en-color-text-muted);
    }

    .look-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.45rem;
    }

    .look-card {
      appearance: none;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
      padding: 0.5rem 0.55rem;
      border-radius: var(--en-radius-control, 0.375rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-raised);
      color: var(--en-color-text);
      text-align: start;
      cursor: pointer;
      transition: transform 140ms cubic-bezier(0.23, 1, 0.32, 1), border-color 140ms ease;
    }

    .look-card:hover {
      border-color: var(--en-color-boundary);
    }

    .look-card:active {
      transform: scale(0.97);
    }

    .look-card[aria-pressed='true'] {
      border-color: var(--en-color-action, #2563eb);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 9%, var(--en-color-surface-raised));
    }

    .look-card:focus-visible {
      outline: 2px solid var(--en-color-action, #2563eb);
      outline-offset: 1px;
    }

    .swatch-bar {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      block-size: 6px;
      border-radius: 999px;
      overflow: hidden;
    }

    .look-name {
      font-size: 0.76rem;
      font-weight: 650;
      line-height: 1.2;
    }

    .look-tagline {
      font-size: 0.68rem;
      color: var(--en-color-text-muted);
      line-height: 1.25;
    }

    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
    }

    .chip {
      appearance: none;
      padding: 0.25rem 0.5rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font-size: 0.71rem;
      font-weight: 550;
      cursor: pointer;
      transition: transform 140ms cubic-bezier(0.23, 1, 0.32, 1), border-color 140ms ease;
    }

    .chip:active {
      transform: scale(0.96);
    }

    .chip[aria-pressed='true'] {
      border-color: var(--en-color-action, #2563eb);
      color: var(--en-color-action, #2563eb);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 10%, var(--en-color-surface-raised));
    }

    .chip:focus-visible {
      outline: 2px solid var(--en-color-action, #2563eb);
      outline-offset: 1px;
    }

    .footer-row {
      display: flex;
      justify-content: flex-end;
      padding-top: 0.25rem;
      border-top: 1px solid var(--en-color-line);
    }
  `;

  #selectPreset(preset: AbstractLookPreset): void {
    this.dispatchEvent(
      new CustomEvent('look-preset-select', {
        detail: { preset },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #selectSavedStyle(style: StylePaletteAssetItem): void {
    this.dispatchEvent(
      new CustomEvent('saved-style-select', {
        detail: { style },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #selectLighting(lighting: string): void {
    this.dispatchEvent(
      new CustomEvent('lighting-select', {
        detail: { lighting },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #saveCurrentLook(): void {
    this.dispatchEvent(
      new CustomEvent('save-look-request', {
        bubbles: true,
        composed: true,
      }),
    );
  }

  protected override render(): TemplateResult {
    const activeId = this.activeLook?.presetId ?? '';
    const activeLighting = (this.activeLook?.lighting ?? '').trim().toLowerCase();

    return html`
      <div class="picker">
        <div class="section-head">
          <span>Looks</span>
        </div>
        <div class="look-grid" role="group" aria-label="Visual Looks">
          ${ABSTRACT_LOOK_PRESETS.map(
            (preset) => html`
              <button
                type="button"
                class="look-card"
                data-look-preset=${preset.id}
                aria-pressed=${activeId === preset.id ? 'true' : 'false'}
                @click=${() => this.#selectPreset(preset)}
              >
                <span class="swatch-bar" aria-hidden="true">
                  ${preset.swatches.map(
                    (hex) => html`<span style=${`background:${hex}`}></span>`,
                  )}
                </span>
                <span class="look-name">${preset.name}</span>
                <span class="look-tagline">${preset.tagline}</span>
              </button>
            `,
          )}
        </div>

        ${
          this.savedStyles.length > 0
            ? html`
                <div class="section-head"><span>Saved Looks (/elements)</span></div>
                <div class="chips" role="group" aria-label="Saved Looks">
                  ${this.savedStyles.slice(0, 8).map(
                    (style) => html`
                      <button
                        type="button"
                        class="chip"
                        data-saved-look=${style.id}
                        aria-pressed="false"
                        @click=${() => this.#selectSavedStyle(style)}
                      >
                        ${style.name}
                      </button>
                    `,
                  )}
                </div>
              `
            : nothing
        }

        <div class="section-head"><span>Lighting &amp; Mood</span></div>
        <div class="chips" role="group" aria-label="Lighting mood">
          ${LIGHTING_MOOD_CHIPS.map(
            (chip) => html`
              <button
                type="button"
                class="chip"
                data-lighting-chip=${chip.id}
                aria-pressed=${activeLighting === chip.value.toLowerCase() ? 'true' : 'false'}
                @click=${() => this.#selectLighting(chip.value)}
              >
                ${chip.label}
              </button>
            `,
          )}
        </div>

        <div class="footer-row">
          <en-button size="small" variant="secondary" @click=${this.#saveCurrentLook}>
            Save Look to Elements
          </en-button>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-look-picker': IdeogramLookPicker;
  }
}
