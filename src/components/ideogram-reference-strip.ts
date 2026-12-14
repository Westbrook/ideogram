import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import type {
  CanvasReferenceAsset,
  CanvasReferenceRole,
  IdeogramCanvasSnapshot,
  IdeogramCanvasStore,
} from '../state/ideogram-canvas-store.js';
import { renderStudioIcon } from './studio-icons.js';

export interface ExtractAssetPaletteEventDetail {
  readonly assetId: string;
  readonly target: 'global' | 'selected-element';
}

const ROLE_CHIPS: readonly {
  readonly role: CanvasReferenceRole;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}[] = [
  {
    role: 'plate',
    label: 'Canvas Plate',
    shortLabel: 'Plate',
    description: 'Display behind the canvas to trace layout edits and preview moved regions',
  },
  {
    role: 'edit-source',
    label: 'Edit Source',
    shortLabel: 'Edit',
    description: 'Use as the base image to edit, remix, or expand',
  },
  {
    role: 'style-ref',
    label: 'Style Ref',
    shortLabel: 'Style',
    description: 'Match this image’s visual mood, lighting, and color treatment',
  },
  {
    role: 'character-ref',
    label: 'Character Ref',
    shortLabel: 'Char',
    description: 'Keep this subject’s face, clothing, and identity consistent',
  },
];

/**
 * Reusable, collapsible, and vertically resizable Reference & Generations tray for Canvas Studio.
 * - Band 1: Horizontal single-row thumbnail filmstrip (`overflow-x: auto`, zero wrapping)
 * - Band 2: Vertical-scrolling selected-image roles, palette extraction, and A/B compare bar
 *   (`overflow-y: auto`, zero multi-line button text wrapping)
 */
export class IdeogramReferenceStrip extends LitElement {
  static override properties = {
    store: { attribute: false },
  };

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      flex: none;
      inline-size: 100%;
      min-inline-size: 0;
      background: var(--en-color-surface, Canvas);
      border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.18));
      font-family: var(--en-font-family-sans, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
      box-sizing: border-box;
      overflow: hidden;
    }

    :host(:not([data-expanded='true'])) {
      block-size: var(--studio-panel-header-height, 2.75rem);
    }

    :host([data-expanded='true']) {
      block-size: var(--reference-strip-height, var(--studio-prepaint-strip-height, 184px));
    }

    .strip-root {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      block-size: 100%;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
    }

    en-button,
    en-toggle-button,
    en-badge {
      flex: none;
      white-space: nowrap;
    }

    en-button::part(label),
    en-toggle-button::part(label),
    en-badge::part(base) {
      white-space: nowrap;
    }

    .strip-header {
      flex: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.45rem;
      block-size: var(--studio-panel-header-height, 2.75rem);
      min-block-size: var(--studio-panel-header-height, 2.75rem);
      padding: 0 0.55rem;
      box-sizing: border-box;
      min-inline-size: 0;
      overflow-x: auto;
      scrollbar-width: none;
    }

    .header-left {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      flex: 1 1 auto;
      min-inline-size: 0;
      flex-wrap: nowrap;
    }

    .header-right {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      flex: none;
      flex-wrap: nowrap;
    }

    .header-purpose {
      font-size: 0.6875rem;
      color: var(--en-color-text-muted, oklch(0.55 0 0));
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-inline-size: 0;
      flex: 1 1 auto;
    }

    .strip-body {
      flex: 1 1 auto;
      min-block-size: 0;
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      padding: 0.4rem 0.55rem 0.5rem;
      border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.14));
      overflow-y: auto;
      overflow-x: hidden;
      scrollbar-width: thin;
      box-sizing: border-box;
    }

    .empty-strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.5rem 0.65rem;
      border-radius: 6px;
      border: 1px dashed var(--en-color-boundary, oklch(0.5 0 0 / 0.28));
      background: color-mix(in oklch, var(--en-color-canvas, Canvas) 55%, transparent);
      font-size: 0.75rem;
      line-height: 1.4;
      color: var(--en-color-text-muted, oklch(0.55 0 0));
    }

    .filmstrip-rail {
      flex: none;
      display: flex;
      align-items: center;
      gap: 0.4rem;
      overflow-x: auto;
      overflow-y: hidden;
      padding-block-end: 0.2rem;
      scrollbar-width: thin;
    }

    .asset-card {
      flex: none;
      display: flex;
      align-items: center;
      gap: 0.42rem;
      padding: 0.25rem 0.4rem;
      border-radius: 6px;
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface-raised, var(--en-color-surface, Canvas));
      box-sizing: border-box;
    }

    .asset-card[data-selected='true'] {
      border-color: var(--en-color-action, #2563eb);
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 10%,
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
      gap: 0.16rem;
      min-inline-size: 0;
      white-space: nowrap;
    }

    .asset-roles-row {
      display: flex;
      align-items: center;
      gap: 0.25rem;
      flex-wrap: nowrap;
    }

    .asset-dims {
      font-size: 0.625rem;
      color: var(--en-color-text-muted, oklch(0.55 0 0));
      font-variant-numeric: tabular-nums;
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
        var(--en-color-action, #2563eb) 18%,
        var(--en-color-surface, Canvas)
      );
      color: var(--en-color-text, CanvasText);
    }

    .mini-role-pill[data-kind='compare'] {
      background: color-mix(in oklch, #d97706 26%, var(--en-color-surface, Canvas));
    }

    .inspector-box {
      display: flex;
      flex-direction: column;
      gap: 0.38rem;
      padding: 0.42rem 0.52rem;
      border-radius: 6px;
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.18));
      background: color-mix(
        in oklch,
        var(--en-color-canvas, Canvas) 40%,
        var(--en-color-surface, Canvas)
      );
      min-inline-size: 0;
    }

    .inspector-head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 0.35rem;
      min-inline-size: 0;
    }

    .inspector-asset-name {
      margin: 0;
      font-size: 0.75rem;
      font-weight: 650;
      color: var(--en-color-text, CanvasText);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .inspector-asset-hint {
      margin: 0;
      font-size: 0.6875rem;
      color: var(--en-color-text-muted, oklch(0.55 0 0));
      font-variant-numeric: tabular-nums;
    }

    .controls-row {
      display: flex;
      align-items: center;
      gap: 0.3rem;
      flex-wrap: wrap;
      min-inline-size: 0;
    }

    .row-caption {
      font-size: 0.6875rem;
      font-weight: 650;
      color: var(--en-color-text-muted, oklch(0.55 0 0));
      min-inline-size: 3rem;
      white-space: nowrap;
    }

    .palette-dots {
      display: inline-flex;
      align-items: center;
      gap: 0.18rem;
      padding-inline: 0.1rem;
      flex: none;
    }

    .palette-dots en-swatch {
      --en-swatch-size: 1.25rem;
    }

    @media (max-width: 1120px) {
      .header-purpose {
        display: none;
      }
    }
  `;

  #store!: IdeogramCanvasStore;
  #observer?: SignalController<IdeogramCanvasSnapshot>;

  get store(): IdeogramCanvasStore {
    return this.#store;
  }

  set store(next: IdeogramCanvasStore) {
    if (this.#store === next) return;
    this.#store = next;
    this.#attachObserver();
    this.requestUpdate();
  }

  override connectedCallback(): void {
    this.#attachObserver();
    super.connectedCallback();
  }

  override disconnectedCallback(): void {
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #attachObserver(): void {
    if (!this.#store) return;
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  #getSeedForAsset(snap: IdeogramCanvasSnapshot, asset: CanvasReferenceAsset): number | undefined {
    const frameId = asset.linkedFrameId ?? asset.id;
    const frame = snap.placeholderFrames.find((f) => f.id === frameId);
    return frame?.introspection?.seed ?? undefined;
  }

  protected override render() {
    if (!this.#store) return nothing;
    const snap = this.#store.snapshot.get();
    const assets = snap.referenceAssets;
    const selectedAsset =
      assets.find((a) => a.id === snap.selectedReferenceId) ?? assets[0] ?? null;
    const selectedFrameId = selectedAsset
      ? (selectedAsset.linkedFrameId ?? selectedAsset.id)
      : null;
    const selectedSeed = selectedAsset ? this.#getSeedForAsset(snap, selectedAsset) : undefined;
    const alternateFrame =
      snap.activeFrameId !== null
        ? (snap.placeholderFrames.find((f) => f.id !== snap.activeFrameId) ?? null)
        : null;
    const compareTargetFrameId =
      selectedFrameId !== null && snap.activeFrameId !== null
        ? selectedFrameId !== snap.activeFrameId
          ? selectedFrameId
          : (alternateFrame?.id ?? null)
        : null;
    const isCompareSelected =
      compareTargetFrameId !== null && snap.compareFrameId === compareTargetFrameId;
    const canCompareSelected = compareTargetFrameId !== null;
    const hasSelectedElement = snap.selection.kind === 'element' && snap.selectedElementIndex >= 0;

    if (snap.referenceStripExpanded) {
      this.setAttribute('data-expanded', 'true');
      this.style.setProperty('--reference-strip-height', `${snap.referenceStripHeightPx}px`);
    } else {
      this.removeAttribute('data-expanded');
    }

    return html`
      <section
        class="strip-root"
        aria-label="References and Generations Strip"
        data-testid="reference-strip"
      >
        <div class="strip-header">
          <div class="header-left">
            <en-button
              id="toggle-reference-strip-button"
              size="small"
              variant="ghost"
              aria-expanded=${snap.referenceStripExpanded ? 'true' : 'false'}
              @click=${() => this.#store.toggleReferenceStripExpanded()}
            >
              <en-icon
                slot="prefix"
                name=${snap.referenceStripExpanded ? 'chevron-down' : 'chevron-up'}
                size="inherit"
              ></en-icon>
              References &amp; Generations (${assets.length})
            </en-button>

            ${
              !snap.referenceStripExpanded
                ? html`
                  <span class="header-purpose">
                    Assign canvas plates, Edit/Style/Character refs, extract palettes, or compare A|B
                  </span>
                `
                : nothing
            }

            ${
              snap.editDelta.hasSourceBaseline
                ? snap.editDelta.totalEdits > 0
                  ? html`
                    <en-badge variant="warning" data-testid="reference-edit-delta-badge">
                      ${snap.editDelta.totalEdits} change${snap.editDelta.totalEdits === 1 ? '' : 's'}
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
                      Apply Edits
                    </en-button>
                  `
                  : html`
                    <en-badge variant="neutral" data-testid="reference-edit-delta-badge">
                      Up to date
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
            ${
              assets.length === 0
                ? html`
                  <en-button
                    id="strip-load-sample-button"
                    size="small"
                    variant="ghost"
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
                `
                : nothing
            }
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
                          Drop or upload any image (or generate one) to tag it as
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
                            asset.label.length > 22 ? `${asset.label.slice(0, 21)}…` : asset.label;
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
                                      : html`<span class="asset-dims">${asset.width}×${asset.height}</span>`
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
                            <div class="inspector-box" data-testid="reference-role-controls">
                              <div class="inspector-head">
                                <p class="inspector-asset-name" title=${selectedAsset.label}>
                                  ${selectedAsset.label}
                                </p>
                                <p class="inspector-asset-hint">
                                  ${selectedAsset.width}×${selectedAsset.height} · ${
                                    selectedAsset.sourceKind === 'generation'
                                      ? 'Generation'
                                      : selectedAsset.sourceKind === 'sample'
                                        ? 'Sample Plate'
                                        : 'Uploaded Image'
                                  }${selectedSeed !== undefined ? ` · Seed ${selectedSeed}` : ''}
                                </p>
                              </div>

                              <div class="controls-row" role="group" aria-label="Assign image roles">
                                <span class="row-caption">Use as:</span>
                                ${ROLE_CHIPS.map((chip) => {
                                  const active = selectedAsset.roles.includes(chip.role);
                                  return html`
                                    <en-toggle-button
                                      id=${`ref-role-${chip.role}`}
                                      size="small"
                                      variant=${active ? 'secondary' : 'ghost'}
                                      title=${chip.description}
                                      .pressed=${active}
                                      @en-change=${() =>
                                        this.#store.toggleReferenceRole(
                                          selectedAsset.id,
                                          chip.role,
                                        )}
                                    >
                                      ${chip.label}
                                    </en-toggle-button>
                                  `;
                                })}
                              </div>

                              <div class="controls-row" role="group" aria-label="Image palette and comparison tools">
                                <span class="row-caption">Tools:</span>
                                ${
                                  selectedAsset.extractedPalette.length > 0
                                    ? html`
                                      <span class="palette-dots" aria-label="Dominant image colors">
                                        ${selectedAsset.extractedPalette.slice(0, 5).map(
                                          (hex) => html`
                                            <en-swatch value=${hex} label=${hex}></en-swatch>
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
                                          detail: { assetId: selectedAsset.id, target: 'global' },
                                        },
                                      ),
                                    )}
                                >
                                  ${renderStudioIcon('swatch', { slot: 'prefix' })}
                                  Apply Palette
                                </en-button>
                                <en-button
                                  id="open-style-palette-extractor-button"
                                  size="small"
                                  variant="ghost"
                                  @click=${() => {
                                    this.#store.setSelectedReferenceId(selectedAsset.id);
                                    this.#store.select({ kind: 'style' });
                                  }}
                                >
                                  Customize in Style…
                                </en-button>
                                ${
                                  hasSelectedElement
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
                                ${
                                  canCompareSelected
                                    ? html`
                                      <en-toggle-button
                                        id="compare-ab-toggle"
                                        size="small"
                                        variant="secondary"
                                        .pressed=${isCompareSelected}
                                        @en-change=${() =>
                                          this.#store.setCompareFrameId(
                                            isCompareSelected ? null : compareTargetFrameId,
                                          )}
                                      >
                                        ${renderStudioIcon('compare', { slot: 'prefix' })}
                                        Compare A|B
                                      </en-toggle-button>
                                    `
                                    : nothing
                                }
                                ${
                                  selectedSeed !== undefined
                                    ? html`
                                      <en-button
                                        id="ref-lock-seed-button"
                                        size="small"
                                        variant="ghost"
                                        title=${`Lock Seed ${selectedSeed}`}
                                        @click=${() =>
                                          this.#store.studioStore.setSeed(
                                            String(selectedSeed),
                                            true,
                                          )}
                                      >
                                        Lock Seed
                                      </en-button>
                                    `
                                    : nothing
                                }
                                <en-button
                                  id="remove-ref-asset-button"
                                  size="small"
                                  variant="ghost"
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
