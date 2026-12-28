/**
 * Bulk entity triage `<en-drawer>` for `/harvest`.
 *
 * Groups `HarvestEntity` records by `HarvestEntityKind` with `tentative`/`confirmed`/`rejected`
 * badges, `d1-omni:2b` conflict markers, bulk Confirm/Reject, inline Rename, **Remove member**,
 * multi-select **Merge** (setting `mergedIntoId`), **Verify with d1-omni**, and one-click
 * **Undo merge** without mutating immutable `observations`.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import type {
  HarvestEntity,
  HarvestEntityKind,
  HarvestReferenceCard,
} from '../schema/harvest-types.js';
import { observeLiveDraftInput } from './change-events.js';

const KIND_ORDER: readonly HarvestEntityKind[] = [
  'character',
  'costume',
  'location',
  'prop',
  'text',
  'style',
  'season',
  'time_of_day',
];

export class IdeogramHarvestTriageDrawer extends LitElement {
  static override properties = {
    open: { type: Boolean },
    entities: { attribute: false },
    cards: { attribute: false },
    _selectedForMerge: { state: true },
    _editingEntityId: { state: true },
    _draftName: { state: true },
  };

  declare open: boolean;
  declare entities: readonly HarvestEntity[];
  declare cards: readonly HarvestReferenceCard[];
  declare _selectedForMerge: ReadonlySet<string>;
  declare _editingEntityId: string | null;
  declare _draftName: string;

  constructor() {
    super();
    this.open = false;
    this.entities = [];
    this.cards = [];
    this._selectedForMerge = new Set();
    this._editingEntityId = null;
    this._draftName = '';
  }

  static override styles = css`
    :host {
      display: block;
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
    }

    .body {
      padding: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 1rem;
    }

    .group-title {
      margin: 0 0 0.45rem;
      font-size: 0.74rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--en-color-text-muted, #64748b);
    }

    .cluster-card {
      border: 1px solid var(--en-color-line, #cbd5e1);
      border-radius: 8px;
      padding: 0.65rem;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      background: var(--en-color-surface-raised, #fff);
    }

    .cluster-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
    }

    .cluster-actions,
    .members {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
    }

    .member-chip {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      padding: 0.15rem 0.4rem;
      border-radius: 4px;
      font-size: 0.7rem;
      background: var(--en-color-surface-subtle, #f1f5f9);
      border: 1px solid var(--en-color-line, #cbd5e1);
    }

    .member-chip[data-conflict='true'] {
      border-color: #ef4444;
      background: color-mix(in srgb, #ef4444 10%, transparent);
    }

    .merge-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.5rem 0.65rem;
      border-radius: 6px;
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 10%, transparent);
      font-size: 0.78rem;
    }

    .archived-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 0.74rem;
      padding: 0.3rem 0.5rem;
      border-radius: 4px;
      background: var(--en-color-surface-subtle, #f8fafc);
    }

    .compact-check::part(label) {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    .rename-field {
      inline-size: min(16rem, 60vw);
    }

    .rename-field::part(label) {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    .muted {
      font-size: 0.78rem;
      color: var(--en-color-text-muted, #64748b);
    }
  `;

  #emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #mergeSelected(): void {
    const ids = [...this._selectedForMerge];
    if (ids.length < 2) return;
    const [targetEntityId, ...sourceEntityIds] = ids;
    this.#emit('triage-merge', { targetEntityId, sourceEntityIds });
    this._selectedForMerge = new Set();
  }

  protected override render(): TemplateResult {
    const active = this.entities.filter((e) => e.mergedIntoId === null);
    const archived = this.entities.filter((e) => e.mergedIntoId !== null);
    const cardTitle = new Map(this.cards.map((c) => [c.itemId, c.title]));

    return html`
      <en-drawer
        ?open=${this.open}
        placement="end"
        label=${`Entity Triage (${active.length})`}
        style="--en-overlay-max-inline-size: min(44rem, 96vw);"
        @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
          if (e.detail?.proposed === false) {
            this.#emit('triage-close', null);
          }
        }}
      >
        <div class="body">
          ${
            this._selectedForMerge.size >= 2
              ? html`
                <div class="merge-bar">
                  <span>${this._selectedForMerge.size} clusters selected</span>
                  <en-button size="small" variant="primary" @click=${() => this.#mergeSelected()}>
                    Merge selected
                  </en-button>
                </div>
              `
              : nothing
          }

          ${
            active.length === 0
              ? html`<p class="muted">No cross-image entity clusters yet. Run extraction or click Find Links Across Project.</p>`
              : KIND_ORDER.map((kind) => {
                  const group = active.filter((e) => e.kind === kind);
                  if (group.length === 0) return nothing;
                  return html`
                  <section>
                    <h3 class="group-title">${kind.replace('_', ' ')} (${group.length})</h3>
                    <div style="display:flex;flex-direction:column;gap:0.5rem;">
                      ${group.map((entity) => {
                        const conflicts = new Set(entity.conflictFlags.map((f) => f.itemId));
                        return html`
                          <article class="cluster-card" data-entity-id=${entity.entityId}>
                            <div class="cluster-head">
                              <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
                                <en-checkbox
                                  class="compact-check"
                                  size="small"
                                  label=${`Select ${entity.canonicalName} for merge`}
                                  ?checked=${this._selectedForMerge.has(entity.entityId)}
                                  @en-change=${(
                                    e: CustomEvent<{ readonly proposed?: boolean }>,
                                  ) => {
                                    const nextChecked = Boolean(e.detail?.proposed);
                                    const next = new Set(this._selectedForMerge);
                                    if (nextChecked) next.add(entity.entityId);
                                    else next.delete(entity.entityId);
                                    this._selectedForMerge = next;
                                  }}
                                ></en-checkbox>
                                ${
                                  this._editingEntityId === entity.entityId
                                    ? html`
                                      <en-text-field
                                        class="rename-field"
                                        size="small"
                                        label="Cluster name"
                                        .value=${this._draftName}
                                        @en-input=${(e: Event) =>
                                          observeLiveDraftInput(e, (val) => {
                                            this._draftName = val;
                                          })}
                                        @keydown=${(e: KeyboardEvent) => {
                                          if (e.key === 'Enter') {
                                            this.#emit('triage-rename', {
                                              entityId: entity.entityId,
                                              name: this._draftName,
                                            });
                                            this._editingEntityId = null;
                                          }
                                        }}
                                      ></en-text-field>
                                      <en-button
                                        size="small"
                                        variant="primary"
                                        @click=${() => {
                                          this.#emit('triage-rename', {
                                            entityId: entity.entityId,
                                            name: this._draftName,
                                          });
                                          this._editingEntityId = null;
                                        }}
                                      >
                                        Save
                                      </en-button>
                                    `
                                    : html`<strong>${entity.canonicalName}</strong>`
                                }
                                <en-badge
                                  size="small"
                                  variant=${
                                    entity.status === 'confirmed'
                                      ? 'success'
                                      : entity.status === 'rejected'
                                        ? 'danger'
                                        : 'accent'
                                  }
                                >
                                  ${entity.status}
                                </en-badge>
                                ${
                                  conflicts.size > 0
                                    ? html`<en-badge size="small" variant="warning">${conflicts.size} conflict(s)</en-badge>`
                                    : nothing
                                }
                              </div>
                              <div class="cluster-actions">
                                <en-button
                                  size="small"
                                  variant="secondary"
                                  @click=${() =>
                                    this.#emit('triage-confirm', { entityId: entity.entityId })}
                                >
                                  Confirm
                                </en-button>
                                <en-button
                                  size="small"
                                  variant="ghost"
                                  @click=${() =>
                                    this.#emit('triage-reject', { entityId: entity.entityId })}
                                >
                                  Reject
                                </en-button>
                                <en-button
                                  size="small"
                                  variant="ghost"
                                  @click=${() => {
                                    this._editingEntityId = entity.entityId;
                                    this._draftName = entity.canonicalName;
                                  }}
                                >
                                  Rename
                                </en-button>
                                <en-button
                                  size="small"
                                  variant="ghost"
                                  @click=${() =>
                                    this.#emit('triage-verify', { entityId: entity.entityId })}
                                >
                                  Verify with d1-omni
                                </en-button>
                                ${
                                  entity.status === 'confirmed'
                                    ? html`
                                        <en-button
                                          size="small"
                                          variant="secondary"
                                          @click=${() =>
                                            this.#emit('triage-promote-entity', {
                                              entityId: entity.entityId,
                                            })}
                                        >
                                          Promote to /elements
                                        </en-button>
                                      `
                                    : nothing
                                }
                              </div>
                            </div>

                            <div class="members">
                              ${entity.memberRefs.map(
                                (ref) => html`
                                  <span
                                    class="member-chip"
                                    data-conflict=${conflicts.has(ref.itemId) ? 'true' : 'false'}
                                  >
                                    <span>${cardTitle.get(ref.itemId) ?? ref.itemId}</span>
                                    <en-button
                                      size="small"
                                      variant="ghost"
                                      icon-only
                                      aria-label=${`Remove ${cardTitle.get(ref.itemId) ?? ref.itemId} from cluster`}
                                      @click=${() =>
                                        this.#emit('triage-remove-member', {
                                          entityId: entity.entityId,
                                          itemId: ref.itemId,
                                        })}
                                    >
                                      <en-icon slot="prefix" name="close" size="inherit"></en-icon>
                                    </en-button>
                                  </span>
                                `,
                              )}
                            </div>
                          </article>
                        `;
                      })}
                    </div>
                  </section>
                `;
                })
          }

          ${
            archived.length > 0
              ? html`
                <section>
                  <h3 class="group-title">Recently merged (${archived.length})</h3>
                  <div style="display:flex;flex-direction:column;gap:0.3rem;">
                    ${archived.map(
                      (src) => html`
                        <div class="archived-row">
                          <span>${src.canonicalName}</span>
                          <en-button
                            size="small"
                            variant="ghost"
                            @click=${() =>
                              this.#emit('triage-undo-merge', { sourceEntityId: src.entityId })}
                          >
                            Undo merge
                          </en-button>
                        </div>
                      `,
                    )}
                  </div>
                </section>
              `
              : nothing
          }
        </div>
      </en-drawer>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-harvest-triage-drawer': IdeogramHarvestTriageDrawer;
  }
}
