import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import type {
  CanvasReferenceAsset,
  CanvasReferenceRole,
  IdeogramCanvasStore,
} from '../state/ideogram-canvas-store.js';
import { renderStudioIcon } from './studio-icons.js';

export interface ExtractAssetPaletteEventDetail {
  readonly assetId: string;
  readonly target: 'global' | 'selected-element';
}

const ROLE_CHIPS: readonly {
  readonly role: CanvasReferenceRole;
  readonly shortLabel: string;
  readonly fullLabel: string;
}[] = Object.freeze([
  { role: 'plate', shortLabel: 'Plate', fullLabel: 'Canvas Plate' },
  { role: 'edit-source', shortLabel: 'Edit', fullLabel: 'Edit Source' },
  { role: 'style-ref', shortLabel: 'Style', fullLabel: 'Style Ref' },
  { role: 'character-ref', shortLabel: 'Char', fullLabel: 'Character Ref' },
]);

/**
 * Reusable docked Reference & Generations Filmstrip for Canvas Studio.
 * Lets users inspect imported references and completed generations side-by-side,
 * assign roles (`Canvas Plate`, `Edit Source`, `Style Ref`, `Character Ref`),
 * extract hex color palettes in one click, wipe-compare A|B frames on canvas,
 * and sync spatial bounding-box deltas into `instruction_caption`.
 */
export class IdeogramReferenceStrip extends LitElement {
  static override properties = {
    store: { attribute: false },
  };

  static override styles = css`
    :host {
      flex: none;
      display: block;
      inline-size: 100%;
      min-inline-size: 0;
      box-sizing: border-box;
      background: var(--en-color-surface, Canvas);
      border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.22));
      font-family: var(--en-font-ui-family, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
      --en-button-inline-padding: 0.4rem;
      --en-space-icon-label: 0.25rem;
      --en-icon-size: 0.875rem;
    }

    .strip-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.375rem;
      padding: 0.25rem 0.5rem;
      min-block-size: 2.15rem;
      box-sizing: border-box;
      overflow-x: auto;
      scrollbar-width: thin;
    }

    .header-left,
    .header-right {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      min-inline-size: 0;
      flex-wrap: nowrap;
      flex-shrink: 0;
    }

    .strip-body {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.35rem 0.5rem 0.45rem;
      border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.14));
      box-sizing: border-box;
      overflow-x: auto;
      scrollbar-width: thin;
    }

    .empty-strip {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.35rem 0.625rem;
      border-radius: 6px;
      border: 1px dashed var(--en-color-boundary, oklch(0.5 0 0 / 0.26));
      background: color-mix(in oklch, var(--en-color-canvas, Canvas) 60%, transparent);
      font-size: 0.75rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .filmstrip-rail {
      flex: 0 1 auto;
      display: flex;
      align-items: center;
      gap: 0.4rem;
      min-inline-size: 12.25rem;
      max-inline-size: 46%;
      overflow-x: auto;
      overflow-y: hidden;
      padding-block-end: 2px;
      scrollbar-width: thin;
    }

    .asset-card {
      flex: none;
      display: flex;
      align-items: center;
      gap: 0.4rem;
      padding: 0.22rem 0.35rem;
      border-radius: 6px;
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface-raised, var(--en-color-surface, Canvas));
      box-sizing: border-box;
    }

    .asset-card[data-selected='true'] {
      border-color: var(--en-color-action, #2563eb);
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 9%,
        var(--en-color-surface, Canvas)
      );
    }

    .asset-thumb {
      flex: none;
      inline-size: 2.35rem;
      block-size: 2.35rem;
      border-radius: 4px;
      object-fit: cover;
      background: var(--en-color-canvas, Canvas);
      border: 1px solid oklch(0.5 0 0 / 0.22);
    }

    .asset-meta {
      display: flex;
      flex-direction: column;
      gap: 0.18rem;
      min-inline-size: 0;
      white-space: nowrap;
    }

    .asset-roles-row {
      display: flex;
      align-items: center;
      gap: 0.2rem;
      flex-wrap: wrap;
    }

    .mini-role-pill {
      display: inline-flex;
      align-items: center;
      padding: 0.04rem 0.3rem;
      border-radius: 3px;
      font-size: 0.625rem;
      font-weight: 650;
      letter-spacing: 0.01em;
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 16%,
        var(--en-color-surface, Canvas)
      );
      color: var(--en-color-text, CanvasText);
    }

    .mini-role-pill[data-kind='compare'] {
      background: color-mix(in oklch, #d97706 24%, var(--en-color-surface, Canvas));
    }

    .inspector-bar {
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      gap: 0.3rem;
      padding-inline-start: 0.5rem;
      border-inline-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.18));
      min-inline-size: 0;
      overflow-x: auto;
      scrollbar-width: thin;
    }

    .controls-row {
      display: flex;
      align-items: center;
      gap: 0.25rem;
      flex-wrap: nowrap;
    }

    .row-caption {
      font-size: 0.6875rem;
      font-weight: 600;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      margin-inline-end: 0.1rem;
      white-space: nowrap;
    }

    .palette-dots {
      display: inline-flex;
      align-items: center;
      gap: 0.18rem;
      padding-inline: 0.1rem;
    }

    .palette-dots en-swatch {
      --en-swatch-size: 1.35rem;
    }

    @media (max-width: 980px) {
      .strip-body {
        flex-direction: column;
        align-items: stretch;
      }

      .controls-row {
        flex-wrap: wrap;
      }

      .inspector-bar {
        padding-inline-start: 0;
        padding-block-start: 0.3rem;
        border-inline-start: none;
        border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.16));
      }
    }
  `;

  #store!: IdeogramCanvasStore;
  #observer?: SignalController<ReturnType<IdeogramCanvasStore['snapshot']['get']>>;

  get store(): IdeogramCanvasStore {
    return this.#store;
  }

  set store(next: IdeogramCanvasStore) {
    if (this.#store === next) return;
    this.#store = next;
    this.#observer?.dispose();
    if (this.isConnected) {
      this.#observer = new SignalController(this, () => this.#store.snapshot.get());
    }
    this.requestUpdate();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.#store && !this.#observer) {
      this.#observer = new SignalController(this, () => this.#store.snapshot.get());
    }
  }

  override disconnectedCallback(): void {
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #resolveCompareTargetFrameId(
    selectedAsset: CanvasReferenceAsset,
    activeFrameId: string | null,
    frameIds: readonly string[],
  ): string | null {
    const candidateId = selectedAsset.linkedFrameId ?? selectedAsset.id;
    if (candidateId !== activeFrameId && frameIds.includes(candidateId)) {
      return candidateId;
    }
    // Selected asset IS the active plate: compare against the most recent previous frame
    return frameIds.find((id) => id !== activeFrameId) ?? null;
  }

  protected override render() {
    if (!this.#store) return nothing;
    const snap = this.#store.snapshot.get();
    const assets = snap.referenceAssets;
    const selectedAsset =
      assets.find((a) => a.id === snap.selectedReferenceId) ?? assets[0] ?? null;
    const frameIds = snap.placeholderFrames.map((f) => f.id);
    const compareCandidateId = selectedAsset
      ? this.#resolveCompareTargetFrameId(selectedAsset, snap.activeFrameId, frameIds)
      : null;
    const isComparing = snap.compareFrame !== null;
    const linkedFrame = selectedAsset
      ? (snap.placeholderFrames.find(
          (f) => f.id === (selectedAsset.linkedFrameId ?? selectedAsset.id),
        ) ?? null)
      : null;
    const frameSeed = linkedFrame?.introspection?.seed;

    const stripToggleLabel =
      assets.length > 0
        ? `References & Generations (${assets.length})`
        : 'References & Generations';

    return html`
      <section aria-label="Reference images and canvas generations">
        <div class="strip-header">
          <div class="header-left">
            <en-button
              id="toggle-reference-strip-button"
              size="small"
              variant="secondary"
              aria-expanded=${snap.referenceStripExpanded ? 'true' : 'false'}
              @click=${() => this.#store.toggleReferenceStripExpanded()}
            >
              ${renderStudioIcon('image', { slot: 'prefix' })}
              ${stripToggleLabel}
            </en-button>

            ${
              snap.editDelta.hasSourceBaseline
                ? snap.editDelta.totalEdits > 0
                  ? html`
                    <en-badge variant="warning" data-testid="reference-edit-delta-badge">
                      ${snap.editDelta.totalEdits}
                      edit${snap.editDelta.totalEdits === 1 ? '' : 's'} vs. source
                    </en-badge>
                    <en-button
                      id="strip-sync-edits-button"
                      size="small"
                      variant="secondary"
                      @click=${() =>
                        this.#store.syncSpatialEditsToInstructionCaption({
                          switchToEdit: snap.studio.draft.operation !== 'edit',
                        })}
                    >
                      ${renderStudioIcon('wand', { slot: 'prefix' })}
                      Sync Edits → Instructions
                    </en-button>
                  `
                  : html`
                    <en-badge variant="neutral" data-testid="reference-edit-delta-badge">
                      In sync with plate
                    </en-badge>
                  `
                : nothing
            }
          </div>

          <div class="header-right">
            <en-button
              id="strip-upload-reference-button"
              size="small"
              variant="secondary"
              @click=${() =>
                this.dispatchEvent(
                  new CustomEvent('ideogram-request-reference-upload', {
                    bubbles: true,
                    composed: true,
                  }),
                )}
            >
              ${renderStudioIcon('upload', { slot: 'prefix' })}
              + Add Image
            </en-button>
            <en-button
              id="strip-load-sample-button"
              size="small"
              variant="secondary"
              @click=${() =>
                this.dispatchEvent(
                  new CustomEvent('ideogram-request-sample-reference', {
                    bubbles: true,
                    composed: true,
                  }),
                )}
            >
              Sample Plate
            </en-button>
          </div>
        </div>

        ${
          snap.referenceStripExpanded
            ? html`
              <div class="strip-body" data-testid="reference-strip-body">
                ${
                  assets.length === 0
                    ? html`
                      <div class="empty-strip" data-testid="reference-strip-empty">
                        <span>
                          Drop or upload an image (or generate one) to assign
                          <strong>Canvas Plate</strong>, <strong>Edit Source</strong>,
                          <strong>Style Ref</strong>, or <strong>Character Ref</strong>, extract its palette, or compare A|B.
                        </span>
                      </div>
                    `
                    : html`
                      <div
                        class="filmstrip-rail"
                        role="list"
                        aria-label="Imported reference images and generations"
                      >
                        ${assets.map((asset) => {
                          const isSelected = selectedAsset?.id === asset.id;
                          const isCompareA =
                            snap.compareFrame !== null &&
                            snap.compareFrame.id === (asset.linkedFrameId ?? asset.id);
                          const shortTitle =
                            asset.label.length > 16 ? `${asset.label.slice(0, 15)}…` : asset.label;
                          return html`
                            <div
                              class="asset-card"
                              role="listitem"
                              data-asset-id=${asset.id}
                              data-selected=${isSelected ? 'true' : 'false'}
                            >
                              <img
                                class="asset-thumb"
                                src=${asset.imageUrl}
                                alt=""
                                loading="lazy"
                              />
                              <div class="asset-meta">
                                <en-button
                                  id=${`select-ref-${asset.id}`}
                                  size="small"
                                  variant=${isSelected ? 'primary' : 'secondary'}
                                  title=${asset.label}
                                  aria-pressed=${isSelected ? 'true' : 'false'}
                                  @click=${() => this.#store.setSelectedReferenceId(asset.id)}
                                >
                                  ${shortTitle}
                                </en-button>
                                <div class="asset-roles-row">
                                  ${
                                    asset.roles.length > 0
                                      ? ROLE_CHIPS.filter((c) => asset.roles.includes(c.role)).map(
                                          (chip) => html`
                                            <span class="mini-role-pill">${chip.shortLabel}</span>
                                          `,
                                        )
                                      : html`<span class="mini-role-pill">${asset.sourceKind}</span>`
                                  }
                                  ${
                                    isCompareA
                                      ? html`<span class="mini-role-pill" data-kind="compare">Compare A</span>`
                                      : nothing
                                  }
                                </div>
                              </div>
                            </div>
                          `;
                        })}
                      </div>

                      ${
                        selectedAsset
                          ? html`
                            <div
                              class="inspector-bar"
                              data-testid="reference-role-controls"
                            >
                              <div class="controls-row">
                                <span class="row-caption">Roles:</span>
                                <en-toolbar label=${`Assign roles for ${selectedAsset.label}`}>
                                  ${ROLE_CHIPS.map((chip) => {
                                    const pressed = selectedAsset.roles.includes(chip.role);
                                    return html`
                                      <en-toggle-button
                                        id=${`role-toggle-${chip.role}`}
                                        size="small"
                                        .pressed=${pressed}
                                        @en-change=${() =>
                                          this.#store.toggleReferenceRole(
                                            selectedAsset.id,
                                            chip.role,
                                          )}
                                      >
                                        ${chip.fullLabel}
                                      </en-toggle-button>
                                    `;
                                  })}
                                </en-toolbar>
                              </div>

                              <div class="controls-row">
                                <span class="row-caption">Actions:</span>
                                ${
                                  selectedAsset.extractedPalette.length > 0
                                    ? html`
                                      <span
                                        class="palette-dots"
                                        aria-label=${`Extracted palette: ${selectedAsset.extractedPalette.slice(0, 5).join(', ')}`}
                                      >
                                        ${selectedAsset.extractedPalette.slice(0, 5).map(
                                          (hex) => html`
                                              <en-swatch
                                                color=${hex.toLowerCase()}
                                                label=${`Sample extracted color ${hex}`}
                                                @click=${() =>
                                                  this.#store.sampleColorIntoSelection(hex)}
                                              ></en-swatch>
                                            `,
                                        )}
                                      </span>
                                    `
                                    : nothing
                                }
                                <en-button
                                  id="extract-apply-palette-button"
                                  size="small"
                                  variant="secondary"
                                  @click=${() =>
                                    this.dispatchEvent(
                                      new CustomEvent<ExtractAssetPaletteEventDetail>(
                                        'ideogram-extract-asset-palette',
                                        {
                                          bubbles: true,
                                          composed: true,
                                          detail: {
                                            assetId: selectedAsset.id,
                                            target: 'global',
                                          },
                                        },
                                      ),
                                    )}
                                >
                                  ${renderStudioIcon('swatch', { slot: 'prefix' })}
                                  Extract → Style Palette
                                </en-button>

                                ${
                                  snap.selectedElement
                                    ? html`
                                      <en-button
                                        id="extract-apply-element-palette-button"
                                        size="small"
                                        variant="secondary"
                                        @click=${() =>
                                          this.dispatchEvent(
                                            new CustomEvent<ExtractAssetPaletteEventDetail>(
                                              'ideogram-extract-asset-palette',
                                              {
                                                bubbles: true,
                                                composed: true,
                                                detail: {
                                                  assetId: selectedAsset.id,
                                                  target: 'selected-element',
                                                },
                                              },
                                            ),
                                          )}
                                      >
                                        → Element #${snap.selectedElementIndex + 1}
                                      </en-button>
                                    `
                                    : nothing
                                }

                                <en-toggle-button
                                  id="compare-ab-toggle"
                                  size="small"
                                  .pressed=${isComparing}
                                  ?disabled=${!isComparing && !compareCandidateId}
                                  @en-change=${() =>
                                    this.#store.setCompareFrameId(
                                      isComparing ? null : compareCandidateId,
                                    )}
                                >
                                  ${renderStudioIcon('compare', { slot: 'prefix' })}
                                  Compare A|B
                                </en-toggle-button>

                                ${
                                  frameSeed !== undefined
                                    ? html`
                                      <en-button
                                        id="strip-lock-seed-button"
                                        size="small"
                                        variant="secondary"
                                        @click=${() =>
                                          this.#store.studioStore.setSeed(String(frameSeed), true)}
                                      >
                                        Lock Seed ${frameSeed}
                                      </en-button>
                                    `
                                    : nothing
                                }

                                <en-button
                                  id="strip-remove-asset-button"
                                  size="small"
                                  variant="secondary"
                                  @click=${() => this.#store.removeReferenceAsset(selectedAsset.id)}
                                >
                                  Remove
                                </en-button>
                              </div>
                            </div>
                          `
                          : nothing
                      }
                    `
                }
              </div>
            `
            : nothing
        }
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-reference-strip': IdeogramReferenceStrip;
  }
}
