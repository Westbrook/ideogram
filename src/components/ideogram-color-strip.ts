/**
 * Reusable interactive segmented Color Palette Strip (`<ideogram-color-strip>`).
 * Displays a compact horizontal ribbon of proportional color swatches with:
 * - Hover/focus tooltip showing `#RRGGBB` hex value (plus optional palette provenance badge)
 * - Click-to-copy to clipboard with immediate "Copied!" confirmation
 * - Optional remove action (`removable` mode: Shift+Click or right-click removes swatch)
 *
 * Strictly SSR-safe: no browser globals read during module load or initial render.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';

export class IdeogramColorStrip extends LitElement {
  static override properties = {
    colors: { attribute: false },
    paletteColors: { attribute: false },
    size: { type: String },
    removable: { type: Boolean },
    label: { type: String },
    copiedHex: { state: true },
  };

  declare colors: readonly string[];
  declare paletteColors: readonly string[];
  declare size: 'thin' | 'medium';
  declare removable: boolean;
  declare label: string;
  declare copiedHex: string | null;

  #copyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.colors = [];
    this.paletteColors = [];
    this.size = 'medium';
    this.removable = false;
    this.label = 'Color palette strip';
    this.copiedHex = null;
  }

  static override styles = css`
    :host {
      display: block;
      inline-size: 100%;
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
    }

    .strip {
      display: flex;
      align-items: stretch;
      gap: 2px;
      inline-size: 100%;
      border-radius: 999px;
      padding: 1px;
      box-sizing: border-box;
      background: color-mix(in srgb, var(--en-color-line) 55%, transparent);
    }

    .strip[data-size='thin'] {
      block-size: 9px;
    }

    .strip[data-size='medium'] {
      block-size: 22px;
      border-radius: var(--en-radius-control, 0.3125rem);
      padding: 2px;
    }

    .swatch-cell {
      position: relative;
      flex: 1 1 0;
      min-inline-size: 10px;
      display: flex;
    }

    .swatch-btn {
      position: relative;
      flex: 1 1 auto;
      border: none;
      padding: 0;
      margin: 0;
      cursor: pointer;
      background: var(--swatch-bg, #64748b);
      border-radius: 2px;
      transition: transform 110ms ease, filter 110ms ease, box-shadow 110ms ease;
    }

    .strip[data-size='thin'] .swatch-cell:first-child .swatch-btn {
      border-start-start-radius: 999px;
      border-end-start-radius: 999px;
    }

    .strip[data-size='thin'] .swatch-cell:last-child .swatch-btn {
      border-start-end-radius: 999px;
      border-end-end-radius: 999px;
    }

    .strip[data-size='medium'] .swatch-cell:first-child .swatch-btn {
      border-start-start-radius: calc(var(--en-radius-control, 0.3125rem) - 2px);
      border-end-start-radius: calc(var(--en-radius-control, 0.3125rem) - 2px);
    }

    .strip[data-size='medium'] .swatch-cell:last-child .swatch-btn {
      border-start-end-radius: calc(var(--en-radius-control, 0.3125rem) - 2px);
      border-end-end-radius: calc(var(--en-radius-control, 0.3125rem) - 2px);
    }

    .swatch-btn:hover,
    .swatch-btn:focus-visible {
      z-index: 3;
      transform: scaleY(1.18);
      box-shadow: 0 0 0 1.5px var(--en-color-surface-raised), 0 0 0 3px var(--en-color-action);
      outline: none;
    }

    .swatch-tip {
      position: absolute;
      inset-block-end: calc(100% + 6px);
      inset-inline-start: 50%;
      transform: translateX(-50%);
      padding: 0.2rem 0.45rem;
      border-radius: var(--en-radius-choice, 0.25rem);
      border: 1px solid var(--en-color-boundary);
      background: var(--en-color-surface-raised);
      color: var(--en-color-text);
      box-shadow: 0 6px 18px color-mix(in srgb, #000 28%, transparent);
      font-family: var(--en-font-family-mono, ui-monospace, monospace);
      font-size: 0.68rem;
      font-weight: 600;
      white-space: nowrap;
      pointer-events: none;
      opacity: 0;
      visibility: hidden;
      transition: opacity 100ms ease;
      z-index: 25;
    }

    .swatch-cell:hover .swatch-tip,
    .swatch-cell:focus-within .swatch-tip,
    .swatch-cell[data-copied='true'] .swatch-tip {
      opacity: 1;
      visibility: visible;
    }

    .palette-pip {
      position: absolute;
      inset-block-start: 2px;
      inset-inline-end: 2px;
      inline-size: 4px;
      block-size: 4px;
      border-radius: 999px;
      background: #ffffff;
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
      pointer-events: none;
    }
  `;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.#copyTimer) clearTimeout(this.#copyTimer);
  }

  async #handleSwatchClick(hex: string, index: number, e: MouseEvent): Promise<void> {
    e.stopPropagation();
    if (this.removable && e.shiftKey) {
      this.dispatchEvent(
        new CustomEvent('color-strip-remove', {
          detail: { hex, index },
          bubbles: true,
          composed: true,
        }),
      );
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(hex);
      } catch {
        // Ignore clipboard permission errors in non-secure test contexts
      }
    }
    this.copiedHex = hex;
    if (this.#copyTimer) clearTimeout(this.#copyTimer);
    this.#copyTimer = setTimeout(() => {
      this.copiedHex = null;
    }, 1500);

    this.dispatchEvent(
      new CustomEvent('color-strip-copy', {
        detail: { hex, index },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #handleContextMenu(hex: string, index: number, e: MouseEvent): void {
    if (!this.removable) return;
    e.preventDefault();
    e.stopPropagation();
    this.dispatchEvent(
      new CustomEvent('color-strip-remove', {
        detail: { hex, index },
        bubbles: true,
        composed: true,
      }),
    );
  }

  protected override render(): TemplateResult {
    const list = this.colors ?? [];
    const paletteSet = new Set((this.paletteColors ?? []).map((c) => c.toUpperCase()));

    return html`
      <div
        class="strip"
        data-size=${this.size}
        role="group"
        aria-label=${this.label}
        ?hidden=${list.length === 0}
      >
        ${list.map((rawHex, idx) => {
          const hex = rawHex.toUpperCase();
          const isCopied = this.copiedHex === hex;
          const fromPalette = paletteSet.has(hex);
          const hint = isCopied
            ? `Copied ${hex}`
            : this.removable
              ? `${hex} · Click to copy · Shift+Click to remove`
              : fromPalette
                ? `${hex} · Palette · Click to copy`
                : `${hex} · Click to copy`;

          return html`
            <div class="swatch-cell" data-copied=${isCopied ? 'true' : 'false'}>
              <button
                type="button"
                class="swatch-btn"
                style="--swatch-bg:${hex};"
                aria-label=${hint}
                title=${hint}
                @click=${(e: MouseEvent) => void this.#handleSwatchClick(hex, idx, e)}
                @contextmenu=${(e: MouseEvent) => this.#handleContextMenu(hex, idx, e)}
              >
                ${
                  fromPalette && this.size === 'medium'
                    ? html`<span class="palette-pip" aria-hidden="true"></span>`
                    : nothing
                }
              </button>
              <span class="swatch-tip" aria-hidden="true">
                ${isCopied ? `Copied ${hex}` : fromPalette ? `${hex} · Palette` : hex}
              </span>
            </div>
          `;
        })}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-color-strip': IdeogramColorStrip;
  }
}
