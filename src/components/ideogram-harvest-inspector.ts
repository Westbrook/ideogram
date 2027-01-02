/**
 * Selected Reference Card & read-only element inspector for `/harvest`.
 *
 * Displays Stage 0 visual metrics, uncompressed PNG provenance, Ideogram 4.6 Dev JSON preview,
 * read-only element list synced with pasteboard selection, board-local world-building tags,
 * non-blocking `CropQualityReport` badges, metadata-only `/elements` promotion actions, and
 * Command-Click-capable `<a href="/canvas-pro">` / `<a href="/canvas">` links.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import type {
  HarvestStageEdge,
  HarvestStageElementSelection,
} from '../canvas/pasteboard-types.js';
import { buildRawBBoxCropRecipe } from '../harvest/crop-quality.js';
import type { HarvestSharedConnectionItem } from '../harvest/harvest-connections.js';
import { prepareHarvestCanvasSession } from '../harvest/harvest-promotion.js';
import type {
  GenerationSnapshotRecord,
  HarvestObservationRecord,
  HarvestReferenceCard,
} from '../schema/harvest-types.js';
import { validateCaptionPayload } from '../schema/ideogram-validator.js';
import { buildElementsHref } from '../state/generation-routing.js';

export class IdeogramHarvestInspector extends LitElement {
  static override properties = {
    card: { attribute: false },
    obsRec: { attribute: false },
    selectedElementRef: { attribute: false },
    generationSnapshot: { attribute: false },
    selectedEdge: { attribute: false },
    selectedCards: { attribute: false },
    sharedConnections: { attribute: false },
  };

  declare card: HarvestReferenceCard | null;
  declare obsRec: HarvestObservationRecord | null;
  declare selectedElementRef: HarvestStageElementSelection | null;
  declare generationSnapshot: GenerationSnapshotRecord | null;
  declare selectedEdge: HarvestStageEdge | null;
  declare selectedCards: readonly HarvestReferenceCard[];
  declare sharedConnections: readonly HarvestSharedConnectionItem[];

  constructor() {
    super();
    this.card = null;
    this.obsRec = null;
    this.selectedElementRef = null;
    this.generationSnapshot = null;
    this.selectedEdge = null;
    this.selectedCards = [];
    this.sharedConnections = [];
  }

  static override styles = css`
    :host {
      display: block;
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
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

    .palette-wrap {
      margin: 0.45rem 0;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
      margin-top: 0.5rem;
    }

    .canvas-link::part(control) {
      display: inline-flex;
      align-items: center;
      padding: 0.3rem 0.6rem;
      border-radius: var(--en-radius-control, 5px);
      font-size: 0.75rem;
      font-weight: 600;
      text-decoration: none;
      color: var(--en-color-action-text, #fff);
      background: var(--en-color-action, #2563eb);
    }

    .canvas-link--ghost::part(control) {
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
      border-radius: var(--en-radius-control, 6px);
      padding: 0.45rem;
      margin-bottom: 0.4rem;
      font-size: 0.76rem;
      cursor: pointer;
    }

    .element-row:focus-visible {
      outline: 2px solid var(--en-color-action);
      outline-offset: 1px;
    }

    .element-row[data-selected='true'] {
      border-color: var(--en-color-warning-text, #f59e0b);
      background: color-mix(in srgb, var(--en-color-warning-text, #f59e0b) 8%, transparent);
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

    .conn-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      margin-bottom: 0.35rem;
    }

    .conn-summary {
      margin: 0.35rem 0 0.7rem;
      font-size: 0.78rem;
      line-height: 1.45;
      color: var(--en-color-text, #0f172a);
    }

    .conn-card {
      border: 1px solid var(--en-color-line, #cbd5e1);
      border-radius: var(--en-radius-control, 6px);
      padding: 0.55rem;
      margin-bottom: 0.55rem;
      background: var(--en-color-surface, #fff);
    }

    .conn-card[data-status='tentative'] {
      border-left: 3px solid #f59e0b;
    }

    .conn-card[data-status='confirmed'] {
      border-left: 3px solid #10b981;
    }

    .conn-title {
      font-size: 0.8rem;
      font-weight: 700;
      margin: 0 0 0.25rem;
    }

    .conn-desc {
      margin: 0.3rem 0 0.4rem;
      font-size: 0.73rem;
      line-height: 1.4;
      color: var(--en-color-text-muted, #475569);
    }

    .conn-member-list {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      margin-top: 0.35rem;
    }

    .conn-member-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.3rem;
      padding: 0.22rem 0.35rem;
      border-radius: var(--en-radius-control, 4px);
      background: var(--en-color-surface-subtle, #f8fafc);
      font-size: 0.72rem;
    }

    .conn-member-row[data-selected='true'] {
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 10%, transparent);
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

  #renderConnectionsView(): TemplateResult {
    const isEdgeView = Boolean(this.selectedEdge);
    const title = isEdgeView
      ? 'Image Connection'
      : `Shared Connections (${this.selectedCards.length})`;
    const items = this.sharedConnections;
    const namesList = items.map((i) => `${i.entity.canonicalName} (${i.entity.kind})`);
    const formattedNames =
      namesList.length === 1
        ? namesList[0]!
        : namesList.length === 2
          ? `${namesList[0]} and ${namesList[1]}`
          : namesList.length > 2
            ? `${namesList.slice(0, -1).join(', ')}, and ${namesList[namesList.length - 1]}`
            : '';

    return html`
      <div class="conn-header">
        <h3>${title}</h3>
        ${
          isEdgeView
            ? html`
              <en-button
                size="small"
                variant="ghost"
                @click=${() => this.#emit('inspector-clear-edge', {})}
              >
                Close
              </en-button>
            `
            : nothing
        }
      </div>

      ${
        this.selectedCards.length > 0
          ? html`
            <div class="tag-list" role="group" aria-label="Selected images">
              ${this.selectedCards.map(
                (c) => html`
                  <en-button
                    size="small"
                    variant="secondary"
                    @click=${() => this.#emit('inspector-navigate-card', { cardId: c.itemId })}
                  >
                    ${c.title}
                  </en-button>
                `,
              )}
            </div>
          `
          : nothing
      }

      ${
        items.length === 0
          ? html`
            <p class="conn-summary muted">
              No shared entity links found among these ${this.selectedCards.length || 2} images yet.
              Run comparison or check cluster status to discover connections.
            </p>
          `
          : html`
            <p class="conn-summary" data-connection-summary>
              The ${items.length === 1 ? 'connection' : 'connections'} between these images
              ${items.length === 1 ? 'is' : 'are'}
              <strong>${formattedNames}</strong>.
            </p>

            ${items.map((item) => {
              const e = item.entity;
              const conflicts = e.conflictFlags.filter((f) => f.confirmed === false);
              return html`
                <div class="conn-card" data-status=${e.status} data-entity-id=${e.entityId}>
                  <div class="conn-title">${e.canonicalName}</div>
                  <div class="tag-list">
                    <en-badge size="small" variant="neutral">${e.kind}</en-badge>
                    <en-badge
                      size="small"
                      variant=${e.status === 'confirmed' ? 'success' : 'warning'}
                    >
                      ${e.status}
                    </en-badge>
                    ${
                      this.selectedCards.length > 2 && item.isSharedByAllSelected
                        ? html`<en-badge size="small" variant="accent">Shared by all</en-badge>`
                        : nothing
                    }
                    ${
                      conflicts.length > 0
                        ? html`<en-badge size="small" variant="danger">${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}</en-badge>`
                        : nothing
                    }
                  </div>
                  ${
                    e.visualDescriptor
                      ? html`<p class="conn-desc">${e.visualDescriptor}</p>`
                      : nothing
                  }
                  ${
                    e.aliases.length > 0
                      ? html`<p class="muted">Aliases: ${e.aliases.join(', ')}</p>`
                      : nothing
                  }

                  <h4>Appears in (${item.memberLinks.length})</h4>
                  <div class="conn-member-list">
                    ${item.memberLinks.map(
                      (m) => html`
                        <div class="conn-member-row" data-selected=${m.isSelected ? 'true' : 'false'}>
                          <span>${m.title}</span>
                          <div class="actions" style="margin-top:0">
                            ${
                              m.elementIndex !== undefined
                                ? html`
                                  <en-button
                                    size="small"
                                    variant="ghost"
                                    title=${m.elementLabel ?? `Element #${m.elementIndex + 1}`}
                                    @click=${() =>
                                      this.#emit('pasteboard-select-element', {
                                        cardId: m.itemId,
                                        elementIndex: m.elementIndex,
                                      })}
                                  >
                                    El #${m.elementIndex + 1}
                                  </en-button>
                                `
                                : nothing
                            }
                            <en-button
                              size="small"
                              variant="ghost"
                              @click=${() =>
                                this.#emit('inspector-navigate-card', { cardId: m.itemId })}
                            >
                              Focus →
                            </en-button>
                          </div>
                        </div>
                      `,
                    )}
                  </div>

                  <div class="actions">
                    ${
                      e.status !== 'confirmed'
                        ? html`
                          <en-button
                            size="small"
                            variant="primary"
                            @click=${() =>
                              this.#emit('inspector-confirm-entity', { entityId: e.entityId })}
                          >
                            Confirm
                          </en-button>
                        `
                        : nothing
                    }
                    <en-button
                      size="small"
                      variant="ghost"
                      @click=${() =>
                        this.#emit('inspector-reject-entity', { entityId: e.entityId })}
                    >
                      Reject
                    </en-button>
                  </div>
                </div>
              `;
            })}
          `
      }
    `;
  }

  protected override render(): TemplateResult {
    if (this.selectedEdge || this.selectedCards.length >= 2) {
      return this.#renderConnectionsView();
    }

    if (this.generationSnapshot && !this.card) {
      const snap = this.generationSnapshot;
      const unavailableOffline =
        snap.evictedFromWorkspace && !snap.thumbBlob && !snap.imageUrlFallback;
      const elementsHref = buildElementsHref('generations', {
        kind: 'generation',
        id: snap.generationId,
      });
      return html`
        <h3>${snap.title}</h3>
        <div class="actions">
          <en-badge size="small">${snap.sourceSurface}</en-badge>
          <en-badge size="small" variant=${snap.evictedFromWorkspace ? 'warning' : 'neutral'}>
            ${snap.evictedFromWorkspace ? 'Evicted' : 'Generation'}
          </en-badge>
          ${
            snap.normalizedWidth > 0 && snap.normalizedHeight > 0
              ? html`<span class="muted">${snap.normalizedWidth}×${snap.normalizedHeight}</span>`
              : nothing
          }
        </div>
        ${
          snap.palette.length > 0
            ? html`
              <div class="palette-wrap">
                <ideogram-color-strip
                  size="thin"
                  label=${`Palette for ${snap.title}`}
                  .colors=${snap.palette}
                ></ideogram-color-strip>
              </div>
            `
            : nothing
        }
        ${
          snap.evictedFromWorkspace
            ? html`
              <en-alert open variant="warning">
                This generation was evicted past the 64-item workspace cap. Only its Harvest snapshot remains locally.
              </en-alert>
            `
            : html`
              <div class="actions">
                <en-link class="canvas-link" size="small" href=${elementsHref}>
                  Open in /elements →
                </en-link>
              </div>
            `
        }
        <div class="actions">
          <en-button
            size="small"
            variant="primary"
            ?disabled=${unavailableOffline}
            @click=${() =>
              this.#emit('inspector-import-generation', { generationId: snap.generationId })}
          >
            Add to Collection
          </en-button>
        </div>
        ${
          unavailableOffline
            ? html`<p class="muted">Source image unavailable offline.</p>`
            : nothing
        }
      `;
    }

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

      <div class="palette-wrap">
        <ideogram-color-strip
          size="medium"
          label="Measured OKLab palette"
          .colors=${card.stage0Report.globalPalette}
        ></ideogram-color-strip>
      </div>

      <div class="actions">
        <en-link
          class="canvas-link"
          size="small"
          href=${canOpenCanvas ? '/canvas-pro' : nothing}
          aria-disabled=${canOpenCanvas ? 'false' : 'true'}
          @click=${(e: MouseEvent) => this.#handleCanvasLinkClick(e, canOpenCanvas)}
          @auxclick=${(e: MouseEvent) => {
            if (e.button === 1) this.#handleCanvasLinkClick(e, canOpenCanvas);
          }}
        >
          Open in Canvas Pro →
        </en-link>
        <en-link
          class="canvas-link canvas-link--ghost"
          size="small"
          href=${canOpenCanvas ? '/canvas' : nothing}
          aria-disabled=${canOpenCanvas ? 'false' : 'true'}
          @click=${(e: MouseEvent) => this.#handleCanvasLinkClick(e, canOpenCanvas)}
          @auxclick=${(e: MouseEvent) => {
            if (e.button === 1) this.#handleCanvasLinkClick(e, canOpenCanvas);
          }}
        >
          API Canvas →
        </en-link>
      </div>

      <h4>Promote Snapshot to /elements</h4>
      <p class="muted">Promoted as a snapshot in <code>/elements</code> · linked back to source card.</p>
      <div class="actions">
        <en-button
          size="small"
          variant="secondary"
          @click=${() => this.#emit('inspector-promote-palette', { card, obsRec })}
        >
          Save Palette
        </en-button>
        ${
          obsRec
            ? html`
              <en-button
                size="small"
                variant="secondary"
                @click=${() => this.#emit('inspector-promote-style', { card, obsRec })}
              >
                Save Style
              </en-button>
              <en-button
                size="small"
                variant="secondary"
                @click=${() => this.#emit('inspector-promote-background', { card, obsRec })}
              >
                Save Background
              </en-button>
            `
            : nothing
        }
      </div>

      ${
        card.embeddedMeta
          ? html`
            <h4>Embedded PNG Metadata</h4>
            <div class="muted">
              Source: ${card.embeddedMeta.source}
              ${card.embeddedMeta.seed !== undefined ? ` · Seed: ${card.embeddedMeta.seed}` : ''}
            </div>
          `
          : nothing
      }

      <h4>Extracted Elements (${elements.length})</h4>
      ${
        elements.length === 0
          ? html`<p class="muted">No extracted elements yet.</p>`
          : elements.map((el, idx) => {
              const isSel =
                this.selectedElementRef?.cardId === card.itemId &&
                this.selectedElementRef.elementIndex === idx;
              const quality = obsRec?.cropQualityByIndex[idx];
              return html`
              <div
                class="element-row"
                role="button"
                tabindex="0"
                aria-pressed=${isSel ? 'true' : 'false'}
                data-selected=${isSel ? 'true' : 'false'}
                @click=${() =>
                  this.#emit('pasteboard-select-element', {
                    cardId: card.itemId,
                    elementIndex: idx,
                  })}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    this.#emit('pasteboard-select-element', {
                      cardId: card.itemId,
                      elementIndex: idx,
                    });
                  }
                }}
              >
                <div style="display:flex;justify-content:space-between;gap:0.4rem;">
                  <strong>${el.type === 'text' ? `"${el.text ?? ''}"` : el.desc}</strong>
                  ${
                    quality
                      ? html`
                        <en-badge
                          size="small"
                          variant=${
                            quality.grade === 'good'
                              ? 'success'
                              : quality.grade === 'fair'
                                ? 'warning'
                                : 'danger'
                          }
                        >
                          ${quality.grade}
                        </en-badge>
                      `
                      : nothing
                  }
                </div>
                ${
                  quality?.warnings.length
                    ? html`<div class="muted">${quality.warnings.join(' ')}</div>`
                    : nothing
                }
                ${
                  obsRec && el.bbox && el.bbox.length === 4
                    ? html`
                      <div class="actions">
                        <en-button
                          size="small"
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
                    : nothing
                }
              </div>
            `;
            })
      }

      ${
        sidecar
          ? html`
            <h4>World-Building Tags</h4>
            <p class="muted">Promote location, composition, time of day, or season seeds to /elements.</p>
            <div class="tag-list">
              ${sidecar.characters.map(
                (tag) => html`<en-badge size="small" variant="neutral">${tag}</en-badge>`,
              )}
              ${sidecar.costumes.map(
                (tag) => html`<en-badge size="small" variant="neutral">${tag}</en-badge>`,
              )}
              ${sidecar.locations.map(
                (tag) => html`
                  <en-button
                    size="small"
                    variant="secondary"
                    @click=${() =>
                      this.#emit('inspector-promote-sidecar', {
                        kind: 'location',
                        value: tag,
                      })}
                  >
                    Promote location: ${tag}
                  </en-button>
                `,
              )}
              ${
                sidecar.composition
                  ? html`
                      <en-button
                        size="small"
                        variant="secondary"
                        @click=${() =>
                          this.#emit('inspector-promote-sidecar', {
                            kind: 'composition',
                            value: sidecar.composition,
                          })}
                      >
                        Promote composition: ${sidecar.composition}
                      </en-button>
                    `
                  : nothing
              }
              ${
                sidecar.timeOfDay
                  ? html`
                      <en-button
                        size="small"
                        variant="secondary"
                        @click=${() =>
                          this.#emit('inspector-promote-sidecar', {
                            kind: 'time_of_day',
                            value: sidecar.timeOfDay,
                          })}
                      >
                        Promote time: ${sidecar.timeOfDay}
                      </en-button>
                    `
                  : nothing
              }
              ${
                sidecar.season
                  ? html`
                      <en-button
                        size="small"
                        variant="secondary"
                        @click=${() =>
                          this.#emit('inspector-promote-sidecar', {
                            kind: 'season',
                            value: sidecar.season,
                          })}
                      >
                        Promote season: ${sidecar.season}
                      </en-button>
                    `
                  : nothing
              }
            </div>
          `
          : nothing
      }

      ${
        payload
          ? html`
            <h4>Ideogram 4.6 Dev JSON Preview</h4>
            <pre>${JSON.stringify(payload, null, 2)}</pre>
          `
          : nothing
      }
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-harvest-inspector': IdeogramHarvestInspector;
  }
}
