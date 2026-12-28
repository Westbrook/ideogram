/**
 * Variation Matrix Dialog (`<ideogram-variation-matrix-dialog>`) for Boards Pro (`/boards-pro`).
 * Lets a designer sweep a base frame across 2–4 Looks and/or Formats to spawn an organized
 * exploration grid in a single gesture.
 */
import { css, html, LitElement, type TemplateResult } from 'lit';
import { ASPECT_RATIO_PRESETS, type AspectRatioPreset } from '../schema/ideogram-types.js';
import { ABSTRACT_LOOK_PRESETS } from '../state/abstract-look-presets.js';

export class IdeogramVariationMatrixDialog extends LitElement {
  static override properties = {
    open: { type: Boolean },
    baseTitle: { type: String },
    selectedLookIds: { state: true },
    selectedFormats: { state: true },
  };

  declare open: boolean;
  declare baseTitle: string;
  declare selectedLookIds: readonly string[];
  declare selectedFormats: readonly Exclude<AspectRatioPreset, 'custom'>[];

  constructor() {
    super();
    this.open = false;
    this.baseTitle = 'Frame';
    this.selectedLookIds = [ABSTRACT_LOOK_PRESETS[0]!.id, ABSTRACT_LOOK_PRESETS[4]!.id];
    this.selectedFormats = [];
  }

  static override styles = css`
    .body {
      display: flex;
      flex-direction: column;
      gap: 0.85rem;
      min-inline-size: min(440px, 84vw);
    }

    .sec-title {
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--en-color-text-muted);
      margin-bottom: 0.3rem;
      display: block;
    }

    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem;
    }

    .chip {
      appearance: none;
      padding: 0.3rem 0.6rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.76rem;
      font-weight: 550;
      cursor: pointer;
    }

    .chip[aria-pressed='true'] {
      border-color: var(--en-color-action, #2563eb);
      color: var(--en-color-action, #2563eb);
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 10%, var(--en-color-surface-raised));
    }

    .preview-count {
      font-size: 0.78rem;
      color: var(--en-color-text-muted);
    }
  `;

  #toggleLook(id: string): void {
    const exists = this.selectedLookIds.includes(id);
    this.selectedLookIds = exists
      ? this.selectedLookIds.filter((x) => x !== id)
      : [...this.selectedLookIds, id].slice(0, 4);
  }

  #toggleFormat(fmt: Exclude<AspectRatioPreset, 'custom'>): void {
    const exists = this.selectedFormats.includes(fmt);
    this.selectedFormats = exists
      ? this.selectedFormats.filter((x) => x !== fmt)
      : [...this.selectedFormats, fmt].slice(0, 3);
  }

  #plannedCount(): number {
    const rows = Math.max(1, this.selectedLookIds.length);
    const cols = Math.max(1, this.selectedFormats.length);
    if (this.selectedLookIds.length === 0 && this.selectedFormats.length === 0) return 0;
    return Math.min(9, rows * cols);
  }

  #confirm(): void {
    if (this.#plannedCount() === 0) return;
    this.dispatchEvent(
      new CustomEvent('confirm-variation-matrix', {
        detail: {
          lookIds: [...this.selectedLookIds],
          formats: [...this.selectedFormats],
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #close(): void {
    this.dispatchEvent(
      new CustomEvent('close-variation-matrix', { bubbles: true, composed: true }),
    );
  }

  protected override render(): TemplateResult {
    const count = this.#plannedCount();
    return html`
      <en-dialog
        id="variation-matrix-dialog"
        label=${`Variation Matrix from ${this.baseTitle}`}
        ?open=${this.open}
        @en-change=${(e: CustomEvent<{ open?: boolean }>) => {
          if (e.detail && e.detail.open === false) this.#close();
        }}
      >
        <div class="body">
          <div>
            <span class="sec-title">Looks (pick up to 4)</span>
            <div class="chips" role="group" aria-label="Matrix looks">
              ${ABSTRACT_LOOK_PRESETS.map(
                (preset) => html`
                  <button
                    type="button"
                    class="chip"
                    data-matrix-look=${preset.id}
                    aria-pressed=${this.selectedLookIds.includes(preset.id) ? 'true' : 'false'}
                    @click=${() => this.#toggleLook(preset.id)}
                  >
                    ${preset.name}
                  </button>
                `,
              )}
            </div>
          </div>

          <div>
            <span class="sec-title">Formats (optional, up to 3)</span>
            <div class="chips" role="group" aria-label="Matrix formats">
              ${ASPECT_RATIO_PRESETS.map(
                (p) => html`
                  <button
                    type="button"
                    class="chip"
                    data-matrix-format=${p.preset}
                    aria-pressed=${this.selectedFormats.includes(p.preset) ? 'true' : 'false'}
                    @click=${() => this.#toggleFormat(p.preset)}
                  >
                    ${p.preset}
                  </button>
                `,
              )}
            </div>
          </div>

          <div class="preview-count">
            Will create <strong>${count}</strong> variation frame${count === 1 ? '' : 's'} arranged on the tabletop.
          </div>
        </div>

        <div slot="footer" style="display:flex;gap:0.45rem;justify-content:flex-end;">
          <en-button size="small" variant="secondary" @click=${this.#close}>Cancel</en-button>
          <en-button
            size="small"
            variant="primary"
            data-confirm-matrix
            ?disabled=${count === 0}
            @click=${this.#confirm}
          >
            Create ${count} Frame${count === 1 ? '' : 's'}
          </en-button>
        </div>
      </en-dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-variation-matrix-dialog': IdeogramVariationMatrixDialog;
  }
}
