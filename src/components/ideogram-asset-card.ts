/**
 * Reusable `<ideogram-asset-card>` component for `/elements`.
 *
 * Driven exhaustively by `ELEMENT_KIND_REGISTRY`. Resolves metadata-only
 * `AssetVisualRef` previews strictly on the client (`connectedCallback`/`updated`)
 * and revokes every created `blob:` URL on ref change and `disconnectedCallback`.
 */
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from 'lit';
import {
  ELEMENT_KIND_REGISTRY,
  extractAssetDescriptorText,
  extractItemVisualRefs,
  PHASE3B_APPLY_DISABLED_TEXT,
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
    previewUrl: { state: true },
    previewKey: { state: true },
  };

  declare entry: CatalogAssetEntry;
  declare freshness: SnapshotFreshnessState | '';
  declare mergedIntoName: string;
  declare refreshing: boolean;
  declare previewUrl: string | null;
  declare previewKey: string;

  #activePreviewUrl: string | null = null;
  #resolveNonce = 0;

  constructor() {
    super();
    this.freshness = '';
    this.mergedIntoName = '';
    this.refreshing = false;
    this.previewUrl = null;
    this.previewKey = '';
  }

  static override styles = css`
    :host {
      display: block;
    }

    .card {
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      padding: 0.85rem;
      border: 1px solid var(--en-border-subtle, #30343f);
      border-radius: var(--en-radius-m, 10px);
      background: var(--en-surface-panel, rgba(255, 255, 255, 0.03));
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
    }

    .preview {
      width: 100%;
      aspect-ratio: 16 / 9;
      border-radius: var(--en-radius-s, 6px);
      overflow: hidden;
      background: var(--en-surface-sunken, rgba(0, 0, 0, 0.25));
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
      color: var(--en-text-secondary, #a8b0bf);
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .meta {
      font-size: 0.72rem;
      color: var(--en-text-muted, #8b93a5);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
    }

    .actions {
      margin-top: auto;
      display: flex;
      align-items: center;
      gap: 0.35rem;
      flex-wrap: wrap;
      padding-top: 0.35rem;
      border-top: 1px solid var(--en-border-subtle, rgba(255, 255, 255, 0.08));
    }

    .phase-note {
      font-size: 0.72rem;
      color: var(--en-text-muted, #8b93a5);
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
    const isPhase3b = desc.applyMode === 'llm-merge-phase3b';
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

    return html`
      <article class="card" data-asset-id=${item.id} data-asset-kind=${item.kind}>
        <div class="head">
          <div class="badges">
            <en-badge size="small" variant=${desc.badgeVariant === 'info' ? 'accent' : desc.badgeVariant}>
              ${desc.label}
            </en-badge>
            ${saved ? nothing : html`<en-badge size="small" variant="neutral">Live</en-badge>`}
            ${this.#renderFreshnessBadge()}
          </div>
          ${
            prov
              ? html`<en-link href=${harvestHref ?? '/harvest'} size="small">View in /harvest</en-link>`
              : nothing
          }
        </div>

        <h3 class="title" title=${item.name}>${item.name}</h3>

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
          ${item.tags.length > 0 ? html`<span>${item.tags.slice(0, 3).join(', ')}</span>` : nothing}
        </div>

        ${isPhase3b ? html`<span class="phase-note">${PHASE3B_APPLY_DISABLED_TEXT}</span>` : nothing}

        <div class="actions">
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
