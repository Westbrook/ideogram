/**
 * Reusable Shared Asset Palette component (`<ideogram-asset-palette>`).
 * Displays saved IndexedDB assets (`SharedPaletteItem`) alongside live assets derived from
 * active artboards so users can reuse elements (`obj`/`text`), color palettes, styles,
 * and backgrounds across artboards, canvases, and studio surfaces.
 *
 * Strictly SSR-safe: no browser globals read at module evaluation or render time.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import type { LivePaletteEntry } from '../state/ideogram-boards-store.js';
import type { SharedPaletteItem, SharedPaletteKind } from '../state/workspace-storage.js';
import { renderStudioIcon } from './studio-icons.js';

type PaletteKindFilter = 'all' | SharedPaletteKind;
type PaletteScopeFilter = 'all' | 'canvas' | 'saved';

export class IdeogramAssetPalette extends LitElement {
  static override properties = {
    entries: { attribute: false },
    activeCanvasId: { type: String },
    targetCount: { type: Number },
    targetLabel: { type: String },
    canSendToNewCanvas: { type: Boolean },
    usageByItemId: { attribute: false },
    highlightedItemId: { type: String },
    kindFilter: { state: true },
    scopeFilter: { state: true },
    searchQuery: { state: true },
  };

  declare entries: readonly LivePaletteEntry[];
  declare activeCanvasId: string;
  declare targetCount: number;
  declare targetLabel: string;
  declare canSendToNewCanvas: boolean;
  declare usageByItemId: Readonly<Record<string, readonly string[]>>;
  declare highlightedItemId: string | null;
  declare kindFilter: PaletteKindFilter;
  declare scopeFilter: PaletteScopeFilter;
  declare searchQuery: string;

  constructor() {
    super();
    this.entries = [];
    this.activeCanvasId = '';
    this.targetCount = 1;
    this.targetLabel = 'Selected artboard';
    this.canSendToNewCanvas = true;
    this.usageByItemId = {};
    this.highlightedItemId = null;
    this.kindFilter = 'all';
    this.scopeFilter = 'all';
    this.searchQuery = '';
  }

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      block-size: 100%;
      color: var(--en-color-text);
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
    }

    .palette-controls {
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      padding: 0.625rem 0.75rem;
      border-block-end: 1px solid var(--en-color-line);
      background: var(--en-color-surface);
      flex: 0 0 auto;
    }

    .filter-row {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem;
    }

    .scope-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
    }

    .scope-pills {
      display: inline-flex;
      gap: 0.2rem;
    }

    .palette-count {
      font-size: var(--en-font-metadata-size-small, 0.71875rem);
      color: var(--en-color-text-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .palette-list {
      flex: 1 1 auto;
      min-block-size: 0;
      overflow-y: auto;
      overflow-x: hidden;
      padding: 0.625rem 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }

    .palette-empty {
      padding: 1.25rem 0.75rem;
      border: 1px dashed var(--en-color-boundary);
      border-radius: var(--en-radius-container, 0.4375rem);
      color: var(--en-color-text-muted);
      font-size: var(--en-font-metadata-size, 0.75rem);
      line-height: 1.45;
      text-align: center;
    }

    .asset-card {
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
      padding: 0.55rem 0.65rem;
      border: 1px solid var(--en-color-line);
      border-radius: var(--en-radius-container, 0.4375rem);
      background: var(--en-color-surface-raised);
      transition: border-color 140ms ease, background-color 140ms ease;
    }

    .asset-card:hover {
      border-color: var(--en-color-boundary);
    }

    .asset-card[data-usage-highlighted='true'] {
      border-color: var(--en-color-action);
      box-shadow: 0 0 0 1px var(--en-color-action);
      background: color-mix(in srgb, var(--en-color-action) 6%, var(--en-color-surface-raised));
    }

    .asset-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
      min-inline-size: 0;
    }

    .asset-title-group {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      min-inline-size: 0;
      flex: 1 1 auto;
    }

    .asset-name {
      font-size: var(--en-font-ui-size, 0.8125rem);
      font-weight: 600;
      color: var(--en-color-text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .asset-desc {
      margin: 0;
      font-size: var(--en-font-metadata-size, 0.75rem);
      line-height: 1.4;
      color: var(--en-color-text-muted);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .asset-verbatim {
      margin: 0;
      padding: 0.2rem 0.4rem;
      border-radius: var(--en-radius-choice, 0.25rem);
      background: var(--en-color-surface-subtle);
      border: 1px solid var(--en-color-line);
      font-family: var(--en-font-family-mono, ui-monospace, monospace);
      font-size: 0.72rem;
      color: var(--en-color-text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .swatch-strip {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.25rem;
    }

    .swatch-dot {
      display: inline-flex;
      align-items: center;
      gap: 0.2rem;
      padding: 0.1rem 0.32rem 0.1rem 0.18rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-family: var(--en-font-family-mono, ui-monospace, monospace);
      font-size: 0.67rem;
      color: var(--en-color-text-muted);
    }

    .swatch-chip {
      inline-size: 0.72rem;
      block-size: 0.72rem;
      border-radius: 999px;
      border: 1px solid color-mix(in srgb, var(--en-color-text) 20%, transparent);
      flex: 0 0 auto;
    }

    .asset-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
      font-size: var(--en-font-metadata-size-small, 0.71875rem);
      color: var(--en-color-text-muted);
    }

    .origin-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .asset-actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.25rem;
      padding-block-start: 0.15rem;
    }

    .asset-actions en-button[data-primary-apply] {
      flex: 1 1 auto;
    }
  `;

  #filteredEntries(): readonly LivePaletteEntry[] {
    const q = this.searchQuery.trim().toLowerCase();
    return this.entries.filter((entry) => {
      const { item, isLiveOnly } = entry;
      if (this.kindFilter !== 'all' && item.kind !== this.kindFilter) return false;
      if (this.scopeFilter === 'saved' && isLiveOnly) return false;
      if (
        this.scopeFilter === 'canvas' &&
        item.canvasScopeId !== null &&
        item.canvasScopeId !== this.activeCanvasId
      ) {
        return false;
      }
      if (!q) return true;
      const haystackParts: string[] = [
        item.name,
        item.kind,
        ...item.tags,
        item.origin.artboardTitle ?? '',
        item.origin.canvasName ?? '',
      ];
      if (item.kind === 'element') {
        haystackParts.push(item.element.desc, item.element.text, ...item.element.colorPalette);
      } else if (item.kind === 'color-palette') {
        haystackParts.push(...item.colors);
      } else if (item.kind === 'style') {
        haystackParts.push(
          item.styleBranch,
          item.medium,
          item.aesthetics,
          item.lighting,
          item.photo,
          item.artStyle,
          ...item.colorPalette,
        );
      } else if (item.kind === 'background') {
        haystackParts.push(item.background);
      }
      return haystackParts.join(' ').toLowerCase().includes(q);
    });
  }

  #emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #kindBadgeLabel(item: SharedPaletteItem): string {
    if (item.kind === 'element') return item.element.type === 'text' ? 'Text' : 'Object';
    if (item.kind === 'color-palette') return 'Colors';
    if (item.kind === 'style') return item.styleBranch === 'photo' ? 'Photo Style' : 'Art Style';
    return 'Background';
  }

  #kindBadgeVariant(item: SharedPaletteItem): 'neutral' | 'accent' | 'success' | 'warning' {
    if (item.kind === 'element') return item.element.type === 'text' ? 'accent' : 'neutral';
    if (item.kind === 'color-palette') return 'success';
    if (item.kind === 'style') return 'warning';
    return 'neutral';
  }

  #renderCardBody(item: SharedPaletteItem): TemplateResult {
    if (item.kind === 'element') {
      return html`
        ${
          item.element.type === 'text' && item.element.text
            ? html`<p class="asset-verbatim" title=${item.element.text}>“${item.element.text}”</p>`
            : nothing
        }
        <p class="asset-desc">${item.element.desc}</p>
        ${
          item.element.colorPalette.length > 0
            ? html`
              <ideogram-color-strip
                size="medium"
                label="Element colors"
                .colors=${item.element.colorPalette.slice(0, 8)}
              ></ideogram-color-strip>
            `
            : nothing
        }
      `;
    }

    if (item.kind === 'color-palette') {
      return html`
        <ideogram-color-strip
          size="medium"
          label="Color palette swatches"
          .colors=${item.colors.slice(0, 10)}
        ></ideogram-color-strip>
      `;
    }

    if (item.kind === 'style') {
      const summary = [item.medium, item.aesthetics, item.lighting].filter(Boolean).join(' · ');
      return html`
        <p class="asset-desc">${summary || 'Saved style preset'}</p>
        ${
          item.colorPalette.length > 0
            ? html`
              <ideogram-color-strip
                size="medium"
                label="Style palette colors"
                .colors=${item.colorPalette.slice(0, 8)}
              ></ideogram-color-strip>
            `
            : nothing
        }
      `;
    }

    return html`<p class="asset-desc">${item.background}</p>`;
  }

  protected override render(): TemplateResult {
    const filtered = this.#filteredEntries();
    const applyVerb =
      this.targetCount > 1
        ? `Apply to ${this.targetCount}`
        : this.targetCount === 1
          ? 'Apply'
          : 'Select Artboard';

    const kinds: readonly { readonly id: PaletteKindFilter; readonly label: string }[] = [
      { id: 'all', label: 'All' },
      { id: 'element', label: 'Elements' },
      { id: 'color-palette', label: 'Colors' },
      { id: 'style', label: 'Styles' },
      { id: 'background', label: 'BG' },
    ];

    const scopes: readonly { readonly id: PaletteScopeFilter; readonly label: string }[] = [
      { id: 'all', label: 'All' },
      { id: 'canvas', label: 'This Canvas' },
      { id: 'saved', label: 'Saved' },
    ];

    return html`
      <div class="palette-controls">
        <en-text-field
          size="small"
          label="Filter palette assets"
          placeholder="Search elements, styles, or #HEX…"
          .value=${this.searchQuery}
          @en-input=${(e: CustomEvent<{ value?: string }>) => {
            this.searchQuery = e.detail?.value ?? (e.target as HTMLInputElement).value ?? '';
          }}
        ></en-text-field>

        <div class="filter-row" role="group" aria-label="Filter palette by asset kind">
          ${kinds.map(
            (k) => html`
              <en-button
                size="small"
                variant=${this.kindFilter === k.id ? 'primary' : 'ghost'}
                aria-pressed=${this.kindFilter === k.id ? 'true' : 'false'}
                @click=${() => {
                  this.kindFilter = k.id;
                }}
              >
                ${k.label}
              </en-button>
            `,
          )}
        </div>

        <div class="scope-row">
          <div class="scope-pills" role="group" aria-label="Filter palette scope">
            ${scopes.map(
              (s) => html`
                <en-button
                  size="small"
                  variant=${this.scopeFilter === s.id ? 'secondary' : 'ghost'}
                  aria-pressed=${this.scopeFilter === s.id ? 'true' : 'false'}
                  @click=${() => {
                    this.scopeFilter = s.id;
                  }}
                >
                  ${s.label}
                </en-button>
              `,
            )}
          </div>
          <span class="palette-count">${filtered.length} assets</span>
        </div>
      </div>

      <div class="palette-list" role="list" aria-label="Shared asset palette">
        ${
          filtered.length === 0
            ? html`
              <div class="palette-empty">
                No matching palette assets yet. Save any element, color palette, style, or
                background from an artboard to reuse it across canvases.
              </div>
            `
            : filtered.map((entry) => {
                const { item, isLiveOnly } = entry;
                const originText =
                  item.origin.artboardTitle ||
                  item.origin.canvasName ||
                  (item.canvasScopeId ? 'Canvas Palette' : 'Shared Library');
                const usedInArtboards = this.usageByItemId[item.id] ?? [];
                const isHighlighted = this.highlightedItemId === item.id;

                return html`
                <article
                  class="asset-card"
                  role="listitem"
                  data-palette-item-id=${item.id}
                  data-palette-kind=${item.kind}
                  data-usage-highlighted=${isHighlighted ? 'true' : 'false'}
                >
                  <div class="asset-head">
                    <div class="asset-title-group">
                      <en-badge variant=${this.#kindBadgeVariant(item)}>
                        ${this.#kindBadgeLabel(item)}
                      </en-badge>
                      <span class="asset-name" title=${item.name}>${item.name}</span>
                    </div>
                    ${
                      isLiveOnly
                        ? html`<en-badge variant="neutral">Live</en-badge>`
                        : item.canvasScopeId
                          ? html`<en-badge variant="accent">Pinned</en-badge>`
                          : html`<en-badge variant="success">Saved</en-badge>`
                    }
                  </div>

                  ${this.#renderCardBody(item)}

                  <div class="asset-meta">
                    <span class="origin-label" title=${originText}>From: ${originText}</span>
                    ${
                      usedInArtboards.length > 0
                        ? html`<span>Used in ${usedInArtboards.length}</span>`
                        : nothing
                    }
                  </div>

                  <div class="asset-actions">
                    <en-button
                      size="small"
                      variant="secondary"
                      data-primary-apply
                      ?disabled=${this.targetCount === 0}
                      title=${`Apply "${item.name}" to ${this.targetLabel}`}
                      @click=${() => this.#emit('palette-apply', { item })}
                    >
                      ${applyVerb}
                    </en-button>

                    ${
                      usedInArtboards.length > 0
                        ? html`
                          <en-button
                            size="small"
                            variant=${isHighlighted ? 'primary' : 'ghost'}
                            data-highlight-usage
                            aria-pressed=${isHighlighted ? 'true' : 'false'}
                            title=${
                              isHighlighted
                                ? `Clear usage highlight for "${item.name}"`
                                : `Highlight the ${usedInArtboards.length} artboard${usedInArtboards.length === 1 ? '' : 's'} using "${item.name}"`
                            }
                            @click=${() => this.#emit('palette-highlight-usage', { item })}
                          >
                            ${isHighlighted ? 'Clear Highlight' : `Highlight Usage (${usedInArtboards.length})`}
                          </en-button>
                        `
                        : nothing
                    }

                    ${
                      isLiveOnly
                        ? html`
                          <en-button
                            size="small"
                            variant="ghost"
                            title="Save to shared palette library"
                            @click=${() => this.#emit('palette-save-live', { item })}
                          >
                            Save
                          </en-button>
                        `
                        : nothing
                    }

                    ${
                      this.canSendToNewCanvas
                        ? html`
                          <en-button
                            size="small"
                            variant="ghost"
                            aria-label=${`Send ${item.name} to a new canvas palette`}
                            title="Copy asset into a new canvas's palette"
                            @click=${() => this.#emit('palette-send-new-canvas', { item })}
                          >
                            ${renderStudioIcon('new-doc', { slot: 'prefix' })}
                            New Canvas
                          </en-button>
                        `
                        : nothing
                    }

                    ${
                      !isLiveOnly
                        ? html`
                          <en-button
                            size="small"
                            variant="ghost"
                            aria-label=${`Delete ${item.name} from saved palette`}
                            title="Remove from saved palette"
                            @click=${() => this.#emit('palette-delete', { itemId: item.id })}
                          >
                            Remove
                          </en-button>
                        `
                        : nothing
                    }
                  </div>
                </article>
              `;
              })
        }
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-asset-palette': IdeogramAssetPalette;
  }
}
