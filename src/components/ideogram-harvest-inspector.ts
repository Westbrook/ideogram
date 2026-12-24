/**
 * Selected Reference Card & read-only element inspector for `/harvest`.
 *
 * Displays Stage 0 visual metrics, uncompressed PNG provenance, Ideogram 4.6 Dev JSON preview,
 * read-only element list synced with pasteboard selection, board-local world-building tags,
 * non-blocking `CropQualityReport` badges, metadata-only `/elements` promotion actions, and
 * Command-Click-capable `<a href="/canvas-pro">` / `<a href="/canvas">` links.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import type { HarvestStageElementSelection } from '../canvas/pasteboard-types.js';
import { buildRawBBoxCropRecipe } from '../harvest/crop-quality.js';
import { prepareHarvestCanvasSession } from '../harvest/harvest-promotion.js';
import type {
  HarvestObservationRecord,
  HarvestReferenceCard,
} from '../schema/harvest-types.js';
import { validateCaptionPayload } from '../schema/ideogram-validator.js';

export class IdeogramHarvestInspector extends LitElement {
  static override properties = {
    card: { attribute: false },
    obsRec: { attribute: false },
    selectedElementRef: { attribute: false },
  };

  declare card: HarvestReferenceCard | null;
  declare obsRec: HarvestObservationRecord | null;
  declare selectedElementRef: HarvestStageElementSelection | null;

  constructor() {
    super();
    this.card = null;
    this.obsRec = null;
    this.selectedElementRef = null;
  }

  static override styles = css`
    :host {
      display: block;
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
      overflow-y: auto;
      background: var(--en-color-surface-raised, #fff);
      border-left: 1px solid var(--en-color-line, #cbd5e1);
      padding: 0.85rem;
      box-sizing: border-box;
    }

    h3 {
      margin: 0 0 0.45rem;
      font-size: 0.85rem;
      font-weight: 700;
    }

    h4 {
      margin: 0.9rem 0 0.35rem;
      font-size: 0.72rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--en-color-text-muted, #64748b);
    }

    .muted {
      font-size: 0.74rem;
      color: var(--en-color-text-muted, #64748b);
    }

    .palette-row {
      display: flex;
      gap: 4px;
      flex-wrap: wrap;
      margin: 0.35rem 0;
    }

    .swatch {
      width: 24px;
      height: 24px;
      border-radius: 4px;
      border: 1px solid color-mix(in srgb, #000 18%, transparent);
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem;
      margin-top: 0.5rem;
    }

    .canvas-link {
      display: inline-flex;
      align-items: center;
      padding: 0.3rem 0.6rem;
      border-radius: 5px;
      font-size: 0.75rem;
      font-weight: 600;
      text-decoration: none;
      color: var(--en-color-action-text, #fff);
      background: var(--en-color-action, #2563eb);
    }

    .canvas-link--ghost {
      color: var(--en-color-text, #0f172a);
      background: transparent;
      border: 1px solid var(--en-color-line, #cbd5e1);
    }

    .canvas-link[aria-disabled='true'] {
      opacity: 0.45;
      pointer-events: none;
    }

    .element-row {
      border: 1px solid var(--en-color-line, #e2e8f0);
      border-radius: 6px;
      padding: 0.45rem;
      margin-bottom: 0.4rem;
      font-size: 0.76rem;
      cursor: pointer;
    }

    .element-row[data-selected='true'] {
      border-color: #f59e0b;
      background: color-mix(in srgb, #f59e0b 8%, transparent);
    }

    pre {
      margin: 0.35rem 0 0;
      padding: 0.5rem;
      border-radius: 6px;
      background: var(--en-color-surface-subtle, #f1f5f9);
      font-size: 0.68rem;
      overflow-x: auto;
      max-height: 220px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .tag-list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem;
    }
  `;

  #emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #handleCanvasLinkClick(event: MouseEvent, valid: boolean): void {
    if (!valid || !this.card || !this.obsRec) {
      event.preventDefault();
      return;
    }
    prepareHarvestCanvasSession(this.obsRec, this.card);
  }

  protected override render(): TemplateResult {
    if (!this.card) {
      return html`
        <p class="muted">Select a Reference Card on the board to inspect Stage 0 metrics, extracted prompt fields, and promotion actions.</p>
      `;
    }

    const card = this.card;
    const obsRec = this.obsRec;
    const payload = obsRec?.observation.captionPayload ?? null;
    const validation = payload ? validateCaptionPayload(payload) : null;
    const canOpenCanvas = Boolean(payload && validation?.valid);
    const elements =
      payload && 'compositional_deconstruction' in payload
        ? (payload.compositional_deconstruction?.elements ?? [])
        : [];
    const sidecar = obsRec?.observation.sidecar;

    return html`
      <h3>${card.title}</h3>
      <div class="muted">
        ${card.stage0Report.normalizedWidth}×${card.stage0Report.normalizedHeight} ·
        ${card.stage0Report.aspectRatioPreset} · ${card.stage0Report.temperatureBand}
      </div>

      <div class="palette-row" aria-label="Measured OKLab palette">
        ${card.stage0Report.globalPalette.map(
          (hex) => html`<span class="swatch" style=${`background:${hex};`} title=${hex}></span>`,
        )}
      </div>

      <div class="actions">
        <a
          class="canvas-link"
          href=${canOpenCanvas ? '/canvas-pro' : ''}
          aria-disabled=${canOpenCanvas ? 'false' : 'true'}
          tabindex=${canOpenCanvas ? '0' : '-1'}
          @click=${(e: MouseEvent) => this.#handleCanvasLinkClick(e, canOpenCanvas)}
          @auxclick=${(e: MouseEvent) => {
            if (e.button === 1) this.#handleCanvasLinkClick(e, canOpenCanvas);
          }}
        >
          Open in Canvas Pro →
        </a>
        <a
          class="canvas-link canvas-link--ghost"
          href=${canOpenCanvas ? '/canvas' : ''}
          aria-disabled=${canOpenCanvas ? 'false' : 'true'}
          tabindex=${canOpenCanvas ? '0' : '-1'}
          @click=${(e: MouseEvent) => this.#handleCanvasLinkClick(e, canOpenCanvas)}
          @auxclick=${(e: MouseEvent) => {
            if (e.button === 1) this.#handleCanvasLinkClick(e, canOpenCanvas);
          }}
        >
          API Canvas →
        </a>
      </div>

      <h4>Promote Snapshot to /elements</h4>
      <p class="muted">Promoted as a snapshot in <code>/elements</code> · linked back to source card.</p>
      <div class="actions">
        <en-button
          size="sm"
          variant="secondary"
          @click=${() => this.#emit('inspector-promote-palette', { card, obsRec })}
        >
          Save Palette
        </en-button>
        ${obsRec
          ? html`
              <en-button
                size="sm"
                variant="secondary"
                @click=${() => this.#emit('inspector-promote-style', { card, obsRec })}
              >
                Save Style
              </en-button>
              <en-button
                size="sm"
                variant="secondary"
                @click=${() => this.#emit('inspector-promote-background', { card, obsRec })}
              >
                Save Background
              </en-button>
            `
          : nothing}
      </div>

      ${card.embeddedMeta
        ? html`
            <h4>Embedded PNG Metadata</h4>
            <div class="muted">
              Source: ${card.embeddedMeta.source}
              ${card.embeddedMeta.seed !== undefined ? ` · Seed: ${card.embeddedMeta.seed}` : ''}
            </div>
          `
        : nothing}

      <h4>Extracted Elements (${elements.length})</h4>
      ${elements.length === 0
        ? html`<p class="muted">No extracted elements yet.</p>`
        : elements.map((el, idx) => {
            const isSel =
              this.selectedElementRef?.cardId === card.itemId &&
              this.selectedElementRef.elementIndex === idx;
            const quality = obsRec?.cropQualityByIndex[idx];
            return html`
              <div
                class="element-row"
                data-selected=${isSel ? 'true' : 'false'}
                @click=${() =>
                  this.#emit('pasteboard-select-element', {
                    cardId: card.itemId,
                    elementIndex: idx,
                  })}
              >
                <div style="display:flex;justify-content:space-between;gap:0.4rem;">
                  <strong>${el.type === 'text' ? `"${el.text ?? ''}"` : el.desc}</strong>
                  ${quality
                    ? html`
                        <en-badge
                          size="sm"
                          variant=${quality.grade === 'good'
                            ? 'success'
                            : quality.grade === 'fair'
                              ? 'warning'
                              : 'danger'}
                        >
                          ${quality.grade}
                        </en-badge>
                      `
                    : nothing}
                </div>
                ${quality?.warnings.length
                  ? html`<div class="muted">${quality.warnings.join(' ')}</div>`
                  : nothing}
                ${obsRec && el.bbox && el.bbox.length === 4
                  ? html`
                      <div class="actions">
                        <en-button
                          size="sm"
                          variant="ghost"
                          @click=${(e: MouseEvent) => {
                            e.stopPropagation();
                            const recipe = buildRawBBoxCropRecipe(card.contentHash, el.bbox!);
                            this.#emit('inspector-promote-element', {
                              card,
                              obsRec,
                              elementIndex: idx,
                              cropRecipe: recipe,
                            });
                          }}
                        >
                          Promote Element
                        </en-button>
                      </div>
                    `
                  : nothing}
              </div>
            `;
          })}

      ${sidecar
        ? html`
            <h4>World-Building Tags</h4>
            <p class="muted">Saved on this board · Library promotion arrives in Phase 3.</p>
            <div class="tag-list">
              ${[
                ...sidecar.characters,
                ...sidecar.costumes,
                ...sidecar.locations,
                ...(sidecar.timeOfDay ? [sidecar.timeOfDay] : []),
                ...(sidecar.season ? [sidecar.season] : []),
              ].map((tag) => html`<en-badge size="sm" variant="neutral">${tag}</en-badge>`)}
            </div>
          `
        : nothing}

      ${payload
        ? html`
            <h4>Ideogram 4.6 Dev JSON Preview</h4>
            <pre>${JSON.stringify(payload, null, 2)}</pre>
          `
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-harvest-inspector': IdeogramHarvestInspector;
  }
}
