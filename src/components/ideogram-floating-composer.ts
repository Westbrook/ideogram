/**
 * Minimalist translucent Floating Composer Dock (`<ideogram-floating-composer>`).
 * Shared by Canvas Pro (`/canvas-pro`) and Boards Pro (`/boards-pro`) so both surfaces
 * feel unmistakably like the same artwork-first creative abstraction.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { ASPECT_RATIO_PRESETS, type AspectRatioPreset } from '../schema/ideogram-types.js';
import type {
  AbstractCraftLevel,
  AbstractLookPreset,
  AbstractScene,
} from '../state/abstract-scene-model.js';
import type {
  BackgroundPaletteAssetItem,
  ColorPaletteAssetItem,
  StylePaletteAssetItem,
} from '../state/workspace-storage.js';
import { renderStudioIcon } from './studio-icons.js';

export class IdeogramFloatingComposer extends LitElement {
  static override properties = {
    scene: { attribute: false },
    busy: { type: Boolean },
    renderLabel: { type: String },
    savedStyles: { attribute: false },
    savedPalettes: { attribute: false },
    savedBackgrounds: { attribute: false },
    newHexInput: { state: true },
  };

  declare scene: AbstractScene | null;
  declare busy: boolean;
  declare renderLabel: string;
  declare savedStyles: readonly StylePaletteAssetItem[];
  declare savedPalettes: readonly ColorPaletteAssetItem[];
  declare savedBackgrounds: readonly BackgroundPaletteAssetItem[];
  declare newHexInput: string;

  constructor() {
    super();
    this.scene = null;
    this.busy = false;
    this.renderLabel = 'Render';
    this.savedStyles = [];
    this.savedPalettes = [];
    this.savedBackgrounds = [];
    this.newHexInput = '#2563EB';
  }

  static override styles = css`
    :host {
      display: block;
      inline-size: min(720px, calc(100vw - 2rem));
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
      color: var(--en-color-text);
    }

    .dock {
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      padding: 0.55rem 0.65rem;
      border-radius: 0.85rem;
      background: color-mix(in srgb, var(--en-color-surface-raised) 82%, transparent);
      backdrop-filter: blur(20px) saturate(165%);
      -webkit-backdrop-filter: blur(20px) saturate(165%);
      border: 1px solid color-mix(in srgb, var(--en-color-text) 12%, var(--en-color-line));
      box-shadow:
        0 10px 30px color-mix(in srgb, #000 22%, transparent),
        0 1px 0 color-mix(in srgb, #fff 10%, transparent) inset;
    }

    @media (prefers-reduced-transparency: reduce) {
      .dock {
        background: var(--en-color-surface-raised);
        backdrop-filter: none;
        -webkit-backdrop-filter: none;
      }
    }

    .top-row {
      display: flex;
      align-items: center;
      gap: 0.45rem;
    }

    .concept-input {
      flex: 1 1 auto;
      min-inline-size: 0;
      border: 0;
      background: transparent;
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.875rem;
      line-height: 1.35;
      padding: 0.3rem 0.4rem;
      border-radius: 0.375rem;
    }

    .concept-input::placeholder {
      color: var(--en-color-text-muted);
    }

    .concept-input:focus-visible {
      outline: 2px solid var(--en-color-action, #2563eb);
      outline-offset: 1px;
    }

    .tokens-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.35rem;
      padding-top: 0.35rem;
      border-top: 1px solid color-mix(in srgb, var(--en-color-line) 75%, transparent);
    }

    .token-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      padding: 0.22rem 0.5rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-line);
      background: color-mix(in srgb, var(--en-color-surface-subtle) 85%, transparent);
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.72rem;
      font-weight: 550;
      cursor: pointer;
      max-inline-size: 180px;
      transition: transform 140ms cubic-bezier(0.23, 1, 0.32, 1), border-color 140ms ease;
    }

    .token-btn:hover {
      border-color: var(--en-color-boundary);
    }

    .token-btn:active {
      transform: scale(0.97);
    }

    .token-btn:focus-visible {
      outline: 2px solid var(--en-color-action, #2563eb);
      outline-offset: 1px;
    }

    .token-k {
      color: var(--en-color-text-muted);
      font-weight: 600;
    }

    .token-v {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mini-swatches {
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }

    .mini-swatch {
      inline-size: 9px;
      block-size: 9px;
      border-radius: 999px;
      border: 1px solid color-mix(in srgb, #000 18%, transparent);
    }

    .pop-body {
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
      inline-size: min(320px, 84vw);
    }

    .pop-head {
      font-size: 0.7rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--en-color-text-muted);
    }

    .pop-textarea {
      inline-size: 100%;
      min-block-size: 4.5rem;
      resize: vertical;
      padding: 0.45rem 0.55rem;
      border-radius: var(--en-radius-control, 0.375rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.8rem;
      box-sizing: border-box;
    }

    .pill-list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
    }

    .choice-pill {
      appearance: none;
      padding: 0.25rem 0.55rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.72rem;
      font-weight: 550;
      cursor: pointer;
    }

    .choice-pill[aria-pressed='true'] {
      border-color: var(--en-color-action, #2563eb);
      color: var(--en-color-action, #2563eb);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 10%, var(--en-color-surface-raised));
    }

    .hex-row {
      display: flex;
      align-items: center;
      gap: 0.4rem;
    }

    .hex-input {
      flex: 1 1 auto;
      padding: 0.3rem 0.45rem;
      border-radius: var(--en-radius-control, 0.375rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.78rem;
    }

    .craft-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      font-size: 0.78rem;
    }

    .spacer {
      flex: 1 1 auto;
    }
  `;

  #emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #addHexColor(): void {
    const cleaned = this.newHexInput.trim().toUpperCase();
    const normalized = cleaned.startsWith('#') ? cleaned : `#${cleaned}`;
    if (!/^#[0-9A-F]{6}$/.test(normalized)) return;
    const current = this.scene?.palette ?? [];
    if (current.includes(normalized)) return;
    this.#emit('palette-change', { colors: [...current, normalized] });
  }

  protected override render(): TemplateResult {
    const scene = this.scene;
    if (!scene) return html``;
    const backdropLabel = scene.backdrop.trim()
      ? scene.backdrop.trim().slice(0, 26) + (scene.backdrop.trim().length > 26 ? '…' : '')
      : 'None';
    const craftLabel =
      scene.craft === 'draft' ? 'Draft' : scene.craft === 'high' ? 'High Craft' : 'Balanced';

    return html`
      <div class="dock" role="region" aria-label="Scene composer">
        <div class="top-row">
          <input
            type="text"
            class="concept-input"
            aria-label="Concept brief"
            placeholder="Describe your scene or creative direction…"
            .value=${scene.concept}
            @input=${(e: Event) => {
              const target = e.target as HTMLInputElement;
              this.#emit('concept-change', { concept: target.value });
            }}
            @keydown=${(e: KeyboardEvent) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                this.#emit('render-request');
              }
            }}
          />
          <en-button
            size="small"
            variant="secondary"
            data-open-idea-palette
            title="Summon Idea Shelf (/)"
            @click=${() => this.#emit('open-idea-palette')}
          >
            ${renderStudioIcon('plus', { slot: 'prefix' })}
            <span slot="label">Idea</span>
          </en-button>
          <en-button
            size="small"
            variant="primary"
            data-composer-render
            ?loading=${this.busy}
            @click=${() => this.#emit('render-request')}
          >
            <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
            <span slot="label">${this.busy ? 'Rendering…' : this.renderLabel}</span>
          </en-button>
        </div>

        <div class="tokens-row">
          <button
            type="button"
            id="composer-look-trigger"
            class="token-btn"
            data-composer-token="look"
          >
            <span class="token-k">Look</span>
            <span class="token-v">${scene.look.name}</span>
          </button>
          <en-popover for="composer-look-trigger" label="Choose Look & Lighting" placement="top-start" arrow>
            <ideogram-look-picker
              .activeLook=${scene.look}
              .savedStyles=${this.savedStyles}
              @look-preset-select=${(e: CustomEvent<{ preset: AbstractLookPreset }>) =>
                this.#emit('look-preset-select', e.detail)}
              @saved-style-select=${(e: CustomEvent<{ style: StylePaletteAssetItem }>) =>
                this.#emit('saved-style-select', e.detail)}
              @lighting-select=${(e: CustomEvent<{ lighting: string }>) =>
                this.#emit('lighting-select', e.detail)}
              @save-look-request=${() => this.#emit('save-look-request')}
            ></ideogram-look-picker>
          </en-popover>

          <button
            type="button"
            id="composer-backdrop-trigger"
            class="token-btn"
            data-composer-token="backdrop"
          >
            <span class="token-k">Backdrop</span>
            <span class="token-v">${backdropLabel}</span>
          </button>
          <en-popover for="composer-backdrop-trigger" label="Backdrop" placement="top-start" arrow>
            <div class="pop-body">
              <span class="pop-head">Backdrop &amp; Environment</span>
              <textarea
                class="pop-textarea"
                aria-label="Backdrop description"
                placeholder="Describe the environment, surface, or atmosphere behind your subjects…"
                .value=${scene.backdrop}
                @input=${(e: Event) =>
                  this.#emit('backdrop-change', {
                    backdrop: (e.target as HTMLTextAreaElement).value,
                  })}
              ></textarea>
              ${
                this.savedBackgrounds.length > 0
                  ? html`
                      <span class="pop-head">Saved Backdrops</span>
                      <div class="pill-list">
                        ${this.savedBackgrounds.slice(0, 6).map(
                          (bg) => html`
                            <button
                              type="button"
                              class="choice-pill"
                              aria-pressed="false"
                              @click=${() =>
                                this.#emit('backdrop-change', { backdrop: bg.background })}
                            >
                              ${bg.name}
                            </button>
                          `,
                        )}
                      </div>
                    `
                  : nothing
              }
              <div style="display:flex;justify-content:flex-end;">
                <en-button
                  size="small"
                  variant="secondary"
                  @click=${() => this.#emit('save-backdrop-request')}
                >
                  Save Backdrop
                </en-button>
              </div>
            </div>
          </en-popover>

          <button
            type="button"
            id="composer-palette-trigger"
            class="token-btn"
            data-composer-token="palette"
          >
            <span class="token-k">Palette</span>
            ${
              scene.palette.length > 0
                ? html`
                    <span class="mini-swatches" aria-hidden="true">
                      ${scene.palette
                        .slice(0, 4)
                        .map(
                          (hex) =>
                            html`<span class="mini-swatch" style=${`background:${hex}`}></span>`,
                        )}
                    </span>
                  `
                : html`<span class="token-v">Auto</span>`
            }
          </button>
          <en-popover for="composer-palette-trigger" label="Color Palette" placement="top" arrow>
            <div class="pop-body">
              <span class="pop-head">Active Palette</span>
              ${
                scene.palette.length > 0
                  ? html`
                      <ideogram-color-strip
                        size="medium"
                        removable
                        label="Active scene palette"
                        .colors=${scene.palette}
                        @color-remove=${(e: CustomEvent<{ color: string }>) =>
                          this.#emit('palette-change', {
                            colors: scene.palette.filter((c) => c !== e.detail.color),
                          })}
                      ></ideogram-color-strip>
                    `
                  : html`<span style="font-size:0.75rem;color:var(--en-color-text-muted);">No swatches pinned yet.</span>`
              }
              <div class="hex-row">
                <input
                  type="color"
                  aria-label="Pick swatch color"
                  .value=${/^#[0-9A-Fa-f]{6}$/.test(this.newHexInput) ? this.newHexInput : '#2563EB'}
                  @input=${(e: Event) => {
                    this.newHexInput = (e.target as HTMLInputElement).value.toUpperCase();
                  }}
                />
                <input
                  type="text"
                  class="hex-input"
                  aria-label="Hex color"
                  .value=${this.newHexInput}
                  @input=${(e: Event) => {
                    this.newHexInput = (e.target as HTMLInputElement).value;
                  }}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      this.#addHexColor();
                    }
                  }}
                />
                <en-button size="small" variant="secondary" @click=${this.#addHexColor}>Add</en-button>
              </div>
              ${
                this.savedPalettes.length > 0
                  ? html`
                      <span class="pop-head">Saved Palettes</span>
                      <div class="pill-list">
                        ${this.savedPalettes.slice(0, 6).map(
                          (pal) => html`
                            <button
                              type="button"
                              class="choice-pill"
                              aria-pressed="false"
                              @click=${() => this.#emit('palette-change', { colors: pal.colors })}
                            >
                              ${pal.name}
                            </button>
                          `,
                        )}
                      </div>
                    `
                  : nothing
              }
              <div style="display:flex;justify-content:flex-end;">
                <en-button
                  size="small"
                  variant="secondary"
                  @click=${() => this.#emit('save-palette-request')}
                >
                  Save Palette
                </en-button>
              </div>
            </div>
          </en-popover>

          <button
            type="button"
            id="composer-format-trigger"
            class="token-btn"
            data-composer-token="format"
          >
            <span class="token-k">Format</span>
            <span class="token-v">${scene.format}</span>
          </button>
          <en-popover for="composer-format-trigger" label="Aspect Format" placement="top" arrow>
            <div class="pop-body">
              <span class="pop-head">Frame Format</span>
              <div class="pill-list" role="group" aria-label="Frame aspect ratio">
                ${ASPECT_RATIO_PRESETS.map(
                  (preset) => html`
                    <button
                      type="button"
                      class="choice-pill"
                      data-format-choice=${preset.preset}
                      aria-pressed=${scene.format === preset.preset ? 'true' : 'false'}
                      @click=${() =>
                        this.#emit('format-change', {
                          format: preset.preset as AspectRatioPreset,
                        })}
                    >
                      ${preset.preset}
                    </button>
                  `,
                )}
              </div>
            </div>
          </en-popover>

          <span class="spacer"></span>

          <button
            type="button"
            id="composer-craft-trigger"
            class="token-btn"
            data-composer-token="craft"
          >
            <span class="token-k">Craft</span>
            <span class="token-v">${craftLabel}${scene.lockVariation ? ' · Locked' : ''}</span>
          </button>
          <en-popover for="composer-craft-trigger" label="Craft & Variation" placement="top-end" arrow>
            <div class="pop-body">
              <span class="pop-head">Render Craft</span>
              <div class="pill-list" role="group" aria-label="Render craft quality">
                ${(['draft', 'balanced', 'high'] as const).map((level) => {
                  const label =
                    level === 'draft' ? 'Draft' : level === 'high' ? 'High Craft' : 'Balanced';
                  return html`
                    <button
                      type="button"
                      class="choice-pill"
                      data-craft-choice=${level}
                      aria-pressed=${scene.craft === level ? 'true' : 'false'}
                      @click=${() =>
                        this.#emit('craft-change', { craft: level as AbstractCraftLevel })}
                    >
                      ${label}
                    </button>
                  `;
                })}
              </div>
              <label class="craft-row">
                <span>Lock variation across edits</span>
                <input
                  type="checkbox"
                  .checked=${scene.lockVariation}
                  @change=${(e: Event) =>
                    this.#emit('lock-variation-change', {
                      locked: (e.target as HTMLInputElement).checked,
                    })}
                />
              </label>
            </div>
          </en-popover>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-floating-composer': IdeogramFloatingComposer;
  }
}
