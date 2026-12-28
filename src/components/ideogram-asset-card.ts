/**
 * Reusable `<ideogram-asset-card>` component for `/elements`.
 *
 * Driven exhaustively by `ELEMENT_KIND_REGISTRY`. Resolves metadata-only
 * `AssetVisualRef` previews strictly on the client (`connectedCallback`/`updated`)
 * and revokes every created `blob:` URL on ref change and `disconnectedCallback`.
 */
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from 'lit';
import {
  canApplySeedKind,
  ELEMENT_KIND_REGISTRY,
  extractAssetDescriptorText,
  extractItemVisualRefs,
  type OllamaAvailabilityGate,
} from '../schema/elements-registry.js';
import type { SnapshotFreshnessState } from '../schema/harvest-types.js';
import type { CatalogAssetEntry } from '../state/elements-catalog-index.js';
import { resolveHarvestVisualRefObjectUrl } from '../state/harvest-storage.js';
import type { SharedPaletteItem } from '../state/workspace-storage.js';

export class IdeogramAssetCard extends LitElement {
  static override properties = {
    entry: { attribute: false },
    freshness: { type: String },
    mergedIntoName: { type: String },
    refreshing: { type: Boolean },
    hasStaleConsumers: { type: Boolean },
    focused: { type: Boolean },
    originLabel: { type: String },
    originHref: { type: String },
    ollamaStatus: { attribute: false },
    previewUrl: { state: true },
    previewKey: { state: true },
  };

  declare entry: CatalogAssetEntry;
  declare freshness: SnapshotFreshnessState | '';
  declare mergedIntoName: string;
  declare refreshing: boolean;
  declare hasStaleConsumers: boolean;
  declare focused: boolean;
  declare originLabel: string;
  declare originHref: string;
  declare ollamaStatus: OllamaAvailabilityGate | null;
  declare previewUrl: string | null;
  declare previewKey: string;

  #activePreviewUrl: string | null = null;
  #resolveNonce = 0;

  constructor() {
    super();
    this.freshness = '';
    this.mergedIntoName = '';
    this.refreshing = false;
    this.hasStaleConsumers = false;
    this.focused = false;
    this.originLabel = '';
    this.originHref = '';
    this.ollamaStatus = null;
    this.previewUrl = null;
    this.previewKey = '';
  }

  static override styles = css`
    :host {
      display: block;
      height: 100%;
    }

    .card {
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      padding: 0.85rem;
      border: 1px solid var(--en-color-line);
      border-radius: var(--en-radius-container, 10px);
      background: var(--en-color-surface);
      color: var(--en-color-text);
      height: 100%;
      box-sizing: border-box;
    }

    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
    }

    .badges {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      flex-wrap: wrap;
    }

    .title {
      font-size: 0.92rem;
      font-weight: 600;
      margin: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--en-color-text);
    }

    .preview {
      width: 100%;
      aspect-ratio: 16 / 9;
      border-radius: var(--en-radius-control, 6px);
      overflow: hidden;
      background: var(--en-color-surface-subtle);
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .preview img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }

    .desc {
      margin: 0;
      font-size: 0.8rem;
      line-height: 1.4;
      color: var(--en-color-text-muted);
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .meta {
      font-size: 0.72rem;
      color: var(--en-color-text-muted);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
    }

    .origin-link {
      color: var(--en-color-action);
      text-decoration: none;
      font-weight: 600;
    }

    .origin-link:hover,
    .origin-link:focus-visible {
      text-decoration: underline;
    }

    .actions {
      margin-top: auto;
      display: flex;
      align-items: center;
      gap: 0.35rem;
      flex-wrap: wrap;
      padding-top: 0.35rem;
      border-top: 1px solid var(--en-color-line);
    }

    .phase-note {
      font-size: 0.72rem;
      color: var(--en-color-text-muted);
    }
  `;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#revokePreviewUrl();
  }

  protected override updated(changed: PropertyValues): void {
    if (changed.has('entry') && typeof window !== 'undefined') {
      const primaryRef = this.entry ? extractItemVisualRefs(this.entry.item)[0] : undefined;
      const nextKey = primaryRef
        ? `${primaryRef.contentHash}:${primaryRef.cropRecipe ? primaryRef.cropRecipe.bbox.join(',') : 'full'}`
        : '';
      if (nextKey !== this.previewKey) {
        this.previewKey = nextKey;
        void this.#loadPreview(primaryRef);
      }
    }
  }

  #revokePreviewUrl(): void {
    if (this.#activePreviewUrl && typeof URL !== 'undefined') {
      URL.revokeObjectURL(this.#activePreviewUrl);
    }
    this.#activePreviewUrl = null;
    this.previewUrl = null;
  }

  async #loadPreview(
    ref: ReturnType<typeof extractItemVisualRefs>[number] | undefined,
  ): Promise<void> {
    this.#revokePreviewUrl();
    if (!ref) return;
    const nonce = ++this.#resolveNonce;
    const res = await resolveHarvestVisualRefObjectUrl(ref);
    if (nonce !== this.#resolveNonce) {
      if (res.url && typeof URL !== 'undefined') URL.revokeObjectURL(res.url);
      return;
    }
    if (res.url) {
      this.#activePreviewUrl = res.url;
      this.previewUrl = res.url;
    }
  }

  #renderFreshnessBadge(): TemplateResult | typeof nothing {
    switch (this.freshness) {
      case 'stale':
        return html`<en-badge size="small" variant="warning">Stale</en-badge>`;
      case 'merged':
        return html`<en-badge size="small" variant="warning">
          ${this.mergedIntoName ? `Merged → ${this.mergedIntoName}` : 'Merged'}
        </en-badge>`;
      case 'rejected':
        return html`<en-badge size="small" variant="danger">Rejected in /harvest</en-badge>`;
      case 'missing-source':
        return html`<en-badge size="small" variant="neutral">Source removed</en-badge>`;
      default:
        return nothing;
    }
  }

  #renderSwatches(item: SharedPaletteItem): TemplateResult | typeof nothing {
    const colors =
      item.kind === 'color-palette'
        ? item.colors
        : item.kind === 'style'
          ? item.colorPalette
          : item.kind === 'element' || item.kind === 'character' || item.kind === 'costume'
            ? item.element.colorPalette
            : item.kind === 'location'
              ? (item.palette ?? [])
              : [];
    if (colors.length === 0) return nothing;
    return html`
      <ideogram-color-strip
        size="thin"
        label=${`${item.name} palette`}
        .colors=${colors.slice(0, 8)}
      ></ideogram-color-strip>
    `;
  }

  #emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  protected override render(): TemplateResult | typeof nothing {
    if (!this.entry) return nothing;
    const { item, saved, boardUsages, generationIds } = this.entry;
    const desc = ELEMENT_KIND_REGISTRY[item.kind];
    const llmOnly = desc.applyModes.length === 1 && desc.applyModes[0] === 'llm-merge';
    const llmGate = canApplySeedKind(item.kind, 'llm-merge', this.ollamaStatus);
    const showOfflineNote = llmOnly && !llmGate.allowed;
    const text = desc.hasDescription ? extractAssetDescriptorText(item) : '';
    const prov = item.promotedFrom;
    const harvestHref = prov
      ? prov.entityId
        ? `/harvest?projectId=${encodeURIComponent(prov.projectId)}&entityId=${encodeURIComponent(prov.entityId)}`
        : `/harvest?projectId=${encodeURIComponent(prov.projectId)}&itemId=${encodeURIComponent(prov.itemId)}`
      : null;
    const canRefresh = Boolean(
      prov?.entityId && (this.freshness === 'stale' || this.freshness === 'merged'),
    );
    const canResume = Boolean(this.hasStaleConsumers && saved && llmGate.allowed);

    const totalUses = boardUsages.length + generationIds.length;
    return html`
      <article
        class="card asset-card"
        data-asset-id=${item.id}
        data-asset-kind=${item.kind}
        data-entity-key=${`asset:${item.id}`}
        data-focus-key=${`asset:${item.id}`}
        data-focused=${this.focused ? 'true' : 'false'}
        tabindex="-1"
        aria-label=${`${desc.label} ${item.name}`}
      >
        <div class="head">
          <div class="badges">
            <en-badge size="small" variant=${desc.badgeVariant === 'info' ? 'accent' : desc.badgeVariant}>
              ${desc.label}
            </en-badge>
            ${saved ? nothing : html`<en-badge size="small" variant="neutral">Live</en-badge>`}
            ${item.forkedFrom ? html`<en-badge size="small" variant="neutral">Forked</en-badge>` : nothing}
            ${this.hasStaleConsumers ? html`<en-badge size="small" variant="warning">Pending sync</en-badge>` : nothing}
            ${this.#renderFreshnessBadge()}
          </div>
          ${
            prov
              ? html`<en-link href=${harvestHref ?? '/harvest'} size="small">View in /harvest</en-link>`
              : nothing
          }
        </div>

        <h2 class="title" title=${item.name}>${item.name}</h2>

        ${
          this.previewUrl
            ? html`
                <div class="preview">
                  <img src=${this.previewUrl} alt=${item.name} loading="lazy" />
                </div>
              `
            : nothing
        }

        ${text ? html`<p class="desc">${text}</p>` : nothing}
        ${this.#renderSwatches(item)}

        <div class="meta">
          <span>${boardUsages.length} board${boardUsages.length === 1 ? '' : 's'} · ${generationIds.length} gen${generationIds.length === 1 ? '' : 's'}</span>
          ${
            this.originLabel && this.originHref
              ? html`<span data-asset-origin-link>
                  Origin:
                  <a
                    class="origin-link"
                    href=${this.originHref}
                    @click=${(e: MouseEvent) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                        return;
                      }
                      e.preventDefault();
                      this.#emit('asset-open-origin', { item });
                    }}
                  >
                    ${this.originLabel}
                  </a>
                </span>`
              : nothing
          }
          ${item.forkedFrom ? html`<span>Fork of ${item.forkedFrom.paletteItemId}</span>` : nothing}
          ${item.tags.length > 0 ? html`<span>${item.tags.slice(0, 3).join(', ')}</span>` : nothing}
        </div>

        ${showOfflineNote && llmGate.reason ? html`<span class="phase-note">${llmGate.reason}</span>` : nothing}

        <div class="actions">
          <en-button
            size="small"
            variant="secondary"
            data-open-provenance=${item.id}
            @click=${() => this.#emit('asset-open-provenance', { item })}
          >
            Provenance${totalUses > 0 ? ` (${totalUses})` : ''}
          </en-button>
          <en-button
            size="small"
            variant="secondary"
            @click=${() => {
              const copyText = extractAssetDescriptorText(item) || item.name;
              void navigator.clipboard?.writeText(copyText).catch(() => undefined);
              this.#emit('asset-copy', { item, text: copyText });
            }}
          >
            Copy
          </en-button>
          ${
            saved
              ? html`
                  <en-button
                    size="small"
                    variant="secondary"
                    @click=${() => this.#emit('asset-edit', { item })}
                  >
                    Edit
                  </en-button>
                `
              : nothing
          }
          ${
            canRefresh
              ? html`
                  <en-button
                    size="small"
                    variant="secondary"
                    ?disabled=${this.refreshing}
                    @click=${() => this.#emit('asset-refresh', { item })}
                  >
                    ${this.freshness === 'merged' ? 'Follow merge' : 'Refresh'}
                  </en-button>
                `
              : nothing
          }
          ${
            canResume
              ? html`
                  <en-button
                    size="small"
                    variant="primary"
                    @click=${() => this.#emit('asset-resume-propagation', { item })}
                  >
                    Resume propagation
                  </en-button>
                `
              : nothing
          }
          ${
            saved
              ? html`
                  <en-button
                    size="small"
                    variant="ghost"
                    @click=${() => this.#emit('asset-delete', { item })}
                  >
                    Delete
                  </en-button>
                `
              : nothing
          }
        </div>
      </article>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-asset-card': IdeogramAssetCard;
  }
}
