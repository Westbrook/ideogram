/**
 * Standalone Generations Gallery (`/generations`, `<ideogram-generations-app>`).
 * Displays all generations to date across Form Studio (`/`), Canvas Studio (`/canvas`),
 * and Multi-Canvas Studio (`/boards`), with initially hidden provenance metadata revealing:
 * - Originating tool & deep link
 * - Source canvas & artboard (when created in Multi-Canvas)
 * - Shared Palette elements, styles, backgrounds, and hex colors leveraged
 * - Model/render settings and full Ideogram 4.6 Dev JSON prompt
 *
 * Strictly SSR-safe: no browser globals read during module load or initial render.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import {
  deleteStoredGenerationFromStorage,
  extractDraftColors,
  type IdeogramGenerationsInitialBootstrap,
  listStoredGenerations,
  loadCanvasUiPreferences,
  type StoredGenerationRecord,
  type StudioSurface,
  saveCanvasUiPreferences,
  subscribeWorkspaceStorageChanges,
} from '../state/workspace-storage.js';
import {
  applyStudioAppearanceInBrowser,
  type StudioAppearancePreference,
} from '../theme/studio-theme.js';
import { renderStudioIcon } from './studio-icons.js';

type SurfaceFilter = 'all' | StudioSurface;
type SortOrder = 'newest' | 'oldest';

export class IdeogramGenerationsApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    records: { state: true },
    surfaceFilter: { state: true },
    searchQuery: { state: true },
    sortOrder: { state: true },
    appearance: { state: true },
    hydrated: { state: true },
    announcement: { state: true },
  };

  declare bootstrap?: IdeogramGenerationsInitialBootstrap;
  declare records: readonly StoredGenerationRecord[];
  declare surfaceFilter: SurfaceFilter;
  declare searchQuery: string;
  declare sortOrder: SortOrder;
  declare appearance: StudioAppearancePreference;
  declare hydrated: boolean;
  declare announcement: string;

  #unsubscribeStorage: (() => void) | null = null;

  constructor() {
    super();
    this.records = [];
    this.surfaceFilter = 'all';
    this.searchQuery = '';
    this.sortOrder = 'newest';
    this.appearance = 'auto';
    this.hydrated = false;
    this.announcement = '';
  }

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      min-block-size: 100dvh;
      background: var(--en-color-canvas);
      color: var(--en-color-text);
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
    }

    .topbar {
      position: sticky;
      inset-block-start: 0;
      z-index: 15;
      block-size: 2.75rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0 0.875rem;
      border-block-end: 1px solid var(--en-color-line);
      background: var(--en-color-surface);
      box-sizing: border-box;
    }

    .topbar-left,
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-inline-size: 0;
    }

    .brand {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      font-size: 0.875rem;
      font-weight: 700;
      color: var(--en-color-text);
      white-space: nowrap;
    }

    .surface-nav {
      display: inline-flex;
      align-items: center;
      gap: 0.2rem;
      padding: 0.15rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      background: var(--en-color-surface-subtle);
      border: 1px solid var(--en-color-line);
    }

    .surface-link {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      padding: 0.22rem 0.55rem;
      border-radius: calc(var(--en-radius-control, 0.3125rem) - 1px);
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--en-color-text-muted);
      text-decoration: none;
      white-space: nowrap;
      transition: background-color 120ms ease, color 120ms ease;
    }

    .surface-link:hover {
      color: var(--en-color-text);
      background: color-mix(in srgb, var(--en-color-text) 6%, transparent);
    }

    .surface-link[aria-current='page'] {
      color: var(--en-color-text);
      background: var(--en-color-surface-raised);
      box-shadow: 0 1px 2px color-mix(in srgb, #000 10%, transparent);
    }

    .page-shell {
      width: min(1440px, 100%);
      margin-inline: auto;
      padding: 1.25rem 1.25rem 2.5rem;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 1.125rem;
      flex: 1 1 auto;
    }

    .hero-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 0.75rem 1.25rem;
    }

    .hero-title-group {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }

    h1 {
      margin: 0;
      font-size: 1.25rem;
      font-weight: 700;
      letter-spacing: -0.015em;
      color: var(--en-color-text);
    }

    .hero-subtitle {
      margin: 0;
      font-size: 0.8125rem;
      color: var(--en-color-text-muted);
    }

    .stats-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.45rem;
    }

    .filter-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.75rem 0.875rem;
      border: 1px solid var(--en-color-line);
      border-radius: var(--en-radius-container, 0.4375rem);
      background: var(--en-color-surface);
    }

    .filter-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
      align-items: center;
    }

    .filter-inputs {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 0.6rem;
      flex: 1 1 20rem;
      justify-content: flex-end;
    }

    .search-field {
      flex: 1 1 16rem;
      max-inline-size: 24rem;
    }

    .gallery-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 21rem), 1fr));
      gap: 1rem;
      align-items: start;
    }

    .gen-card {
      display: flex;
      flex-direction: column;
      border: 1px solid var(--en-color-line);
      border-radius: var(--en-radius-container, 0.4375rem);
      background: var(--en-color-surface-raised);
      overflow: hidden;
      transition: border-color 140ms ease, box-shadow 140ms ease;
    }

    .gen-card:hover {
      border-color: var(--en-color-boundary);
      box-shadow: 0 6px 20px color-mix(in srgb, #000 10%, transparent);
    }

    .gen-media {
      position: relative;
      aspect-ratio: 4 / 3;
      background: var(--en-color-surface-subtle);
      border-block-end: 1px solid var(--en-color-line);
      overflow: hidden;
      display: grid;
      place-items: center;
    }

    .gen-media img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      display: block;
    }

    .gen-media-fallback {
      padding: 1rem;
      text-align: center;
      font-size: 0.75rem;
      color: var(--en-color-text-muted);
    }

    .gen-body {
      padding: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
    }

    .gen-title-row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .gen-title {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 650;
      line-height: 1.35;
      color: var(--en-color-text);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .gen-summary-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem 0.65rem;
      font-size: 0.75rem;
      color: var(--en-color-text-muted);
      font-variant-numeric: tabular-nums;
    }

    .gen-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
    }

    .gen-actions .provenance-link {
      display: inline-flex;
      align-items: center;
      padding: 0.25rem 0.5rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid color-mix(in srgb, var(--en-color-action) 30%, transparent);
      background: color-mix(in srgb, var(--en-color-action) 10%, transparent);
      font-size: 0.75rem;
      line-height: 1.3;
    }

    .metadata-panel {
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
      padding-block: 0.25rem;
    }

    .meta-section {
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
    }

    .meta-label {
      font-size: 0.7rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--en-color-text-muted);
    }

    .meta-value {
      font-size: 0.78rem;
      color: var(--en-color-text);
      line-height: 1.4;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
    }

    .provenance-link {
      color: var(--en-color-action-text, var(--en-color-action));
      font-weight: 600;
      text-decoration: none;
    }

    .provenance-link:hover {
      text-decoration: underline;
    }

    .swatch-list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
    }

    .swatch-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      padding: 0.14rem 0.42rem 0.14rem 0.22rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-family: var(--en-font-family-mono, ui-monospace, monospace);
      font-size: 0.7rem;
      color: var(--en-color-text);
    }

    .swatch-pill[data-from-palette='true'] {
      border-color: var(--en-color-action);
    }

    .swatch-dot {
      inline-size: 0.72rem;
      block-size: 0.72rem;
      border-radius: 999px;
      border: 1px solid color-mix(in srgb, var(--en-color-text) 20%, transparent);
    }

    .palette-ref-list {
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
    }

    .palette-ref-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      padding: 0.28rem 0.45rem;
      border-radius: var(--en-radius-choice, 0.25rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-size: 0.75rem;
    }

    .json-preview {
      margin: 0;
      max-block-size: 11rem;
      overflow: auto;
      padding: 0.5rem;
      border-radius: var(--en-radius-choice, 0.25rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-family: var(--en-font-family-mono, ui-monospace, monospace);
      font-size: 0.69rem;
      line-height: 1.4;
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--en-color-text);
    }

    .empty-state {
      padding: 3rem 1.5rem;
      border: 1px dashed var(--en-color-boundary);
      border-radius: var(--en-radius-container, 0.4375rem);
      background: var(--en-color-surface);
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.75rem;
    }

    .empty-state h2 {
      margin: 0;
      font-size: 1rem;
      color: var(--en-color-text);
    }

    .empty-state p {
      margin: 0;
      max-inline-size: 32rem;
      font-size: 0.8125rem;
      color: var(--en-color-text-muted);
      line-height: 1.5;
    }

    .empty-links {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      justify-content: center;
    }

    .sr-only {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `;

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('bootstrap') && this.bootstrap) {
      if (this.bootstrap.initialSurface) {
        this.surfaceFilter = this.bootstrap.initialSurface;
      }
      if (this.bootstrap.initialQuery) {
        this.searchQuery = this.bootstrap.initialQuery;
      }
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== 'undefined') {
      this.#unsubscribeStorage = subscribeWorkspaceStorageChanges((topic) => {
        if (topic === 'generations') {
          void this.#loadGenerations();
        }
      });
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#unsubscribeStorage?.();
    this.#unsubscribeStorage = null;
  }

  protected override firstUpdated(): void {
    void this.#hydrateClientState();
  }

  async #hydrateClientState(): Promise<void> {
    if (typeof window === 'undefined') return;
    const prefs = loadCanvasUiPreferences();
    this.appearance = prefs.appearance;
    applyStudioAppearanceInBrowser(prefs.appearance);
    await this.updateComplete;
    await this.#loadGenerations();
    this.hydrated = true;
  }

  async #loadGenerations(): Promise<void> {
    const items = await listStoredGenerations();
    this.records = items;
  }

  #cycleAppearance(): void {
    const order: readonly StudioAppearancePreference[] = ['auto', 'dark', 'light'];
    const idx = order.indexOf(this.appearance);
    const next = order[(idx + 1) % order.length] ?? 'auto';
    this.appearance = next;
    applyStudioAppearanceInBrowser(next);
    const prefs = loadCanvasUiPreferences();
    saveCanvasUiPreferences({ ...prefs, appearance: next });
  }

  #surfaceLabel(surface: StudioSurface): string {
    if (surface === 'form') return 'Form Studio';
    if (surface === 'canvas') return 'Canvas Studio';
    return 'Multi-Canvas';
  }

  #surfaceBadgeVariant(surface: StudioSurface): 'neutral' | 'accent' | 'success' {
    if (surface === 'boards') return 'accent';
    if (surface === 'canvas') return 'success';
    return 'neutral';
  }

  #buildOriginHref(record: StoredGenerationRecord): string {
    const surface = record.provenance?.surface ?? record.sourceSurface;
    if (surface === 'boards') {
      const params = new URLSearchParams();
      if (record.provenance?.canvasId) params.set('canvasId', record.provenance.canvasId);
      if (record.provenance?.artboardId) params.set('artboardId', record.provenance.artboardId);
      const qs = params.toString();
      return qs ? `/boards?${qs}` : '/boards';
    }
    if (surface === 'canvas') {
      return `/canvas?generationId=${encodeURIComponent(record.id)}`;
    }
    return `/?generationId=${encodeURIComponent(record.id)}`;
  }

  #recordTitle(record: StoredGenerationRecord): string {
    if (record.provenance?.artboardTitle) return record.provenance.artboardTitle;
    const desc = record.draftAtSubmission.caption.highLevelDescription.trim();
    if (!desc) return `Generation ${record.id.slice(0, 8)}`;
    return desc.length > 76 ? `${desc.slice(0, 75)}…` : desc;
  }

  #filteredRecords(): readonly StoredGenerationRecord[] {
    const q = this.searchQuery.trim().toLowerCase();
    const list = this.records.filter((rec) => {
      const surface = rec.provenance?.surface ?? rec.sourceSurface;
      if (this.surfaceFilter !== 'all' && surface !== this.surfaceFilter) return false;
      if (!q) return true;
      const colors = rec.provenance?.colorsUsed ?? extractDraftColors(rec.draftAtSubmission);
      const paletteNames = (rec.provenance?.paletteItemsUsed ?? []).map((p) => p.name);
      const haystack = [
        this.#recordTitle(rec),
        this.#surfaceLabel(surface),
        rec.provenance?.canvasName ?? '',
        rec.provenance?.artboardTitle ?? '',
        rec.draftAtSubmission.caption.highLevelDescription,
        rec.introspection.model,
        rec.introspection.operation,
        ...paletteNames,
        ...colors,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

    return [...list].sort((a, b) =>
      this.sortOrder === 'newest'
        ? b.createdAt.localeCompare(a.createdAt)
        : a.createdAt.localeCompare(b.createdAt),
    );
  }

  #downloadPromptJson(record: StoredGenerationRecord): void {
    const blob = new Blob([record.introspection.prettyPrompt], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${record.id}.prompt.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async #copyPromptJson(record: StoredGenerationRecord): Promise<void> {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(record.introspection.compactPrompt);
      this.announcement = 'Copied compact Ideogram JSON prompt to clipboard.';
    }
  }

  async #deleteGeneration(record: StoredGenerationRecord): Promise<void> {
    await deleteStoredGenerationFromStorage(record.id);
    await this.#loadGenerations();
    this.announcement = `Removed generation "${this.#recordTitle(record)}".`;
  }

  #formatTimestamp(iso: string): string {
    try {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return iso;
      return date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  }

  #renderCard(record: StoredGenerationRecord): TemplateResult {
    const surface = record.provenance?.surface ?? record.sourceSurface;
    const originHref = this.#buildOriginHref(record);
    const imgSrc = record.imageDataUrl || record.introspection.imageUrl;
    const colorsUsed =
      record.provenance?.colorsUsed ?? extractDraftColors(record.draftAtSubmission);
    const paletteColorSet = new Set(
      (record.provenance?.paletteColorsUsed ?? []).map((hex) => hex.toUpperCase()),
    );
    const paletteItems = record.provenance?.paletteItemsUsed ?? [];
    const title = this.#recordTitle(record);

    return html`
      <article
        class="gen-card"
        data-generation-id=${record.id}
        data-source-surface=${surface}
      >
        <div class="gen-media">
          ${
            imgSrc
              ? html`<img src=${imgSrc} alt=${title} loading="lazy" />`
              : html`<div class="gen-media-fallback">Image preview unavailable</div>`
          }
        </div>

        <div class="gen-body">
          <div class="gen-title-row">
            <h2 class="gen-title" title=${title}>${title}</h2>
            <en-badge variant=${this.#surfaceBadgeVariant(surface)}>
              ${this.#surfaceLabel(surface)}
            </en-badge>
          </div>

          <div class="gen-summary-meta">
            <span>${record.introspection.width}×${record.introspection.height}</span>
            <span>${this.#formatTimestamp(record.createdAt)}</span>
            ${
              record.introspection.seed !== null
                ? html`<span>Seed ${record.introspection.seed}</span>`
                : nothing
            }
          </div>

          <div class="gen-actions">
            <a class="provenance-link" href=${originHref}>
              Open in ${this.#surfaceLabel(surface)}
            </a>
            ${
              imgSrc
                ? html`
                  <en-button
                    size="small"
                    variant="ghost"
                    @click=${() => {
                      const a = document.createElement('a');
                      a.href = imgSrc;
                      a.download = `${record.id}.png`;
                      a.click();
                    }}
                  >
                    PNG
                  </en-button>
                `
                : nothing
            }
            <en-button
              size="small"
              variant="ghost"
              @click=${() => this.#downloadPromptJson(record)}
            >
              .json
            </en-button>
            <en-button
              size="small"
              variant="ghost"
              @click=${() => void this.#copyPromptJson(record)}
            >
              Copy JSON
            </en-button>
            <en-button
              size="small"
              variant="ghost"
              aria-label=${`Delete generation ${title}`}
              @click=${() => void this.#deleteGeneration(record)}
            >
              Delete
            </en-button>
          </div>

          <!-- Initially hidden metadata & provenance disclosure -->
          <en-accordion
            class="generation-metadata-accordion"
            data-generation-metadata=${record.id}
          >
            <en-accordion-item value=${`meta-${record.id}`} size="small">
              <span slot="label">Details, Provenance &amp; Palette</span>
              <div class="metadata-panel">
                <div class="meta-section">
                  <span class="meta-label">Created With</span>
                  <div class="meta-value">
                    <en-badge variant=${this.#surfaceBadgeVariant(surface)}>
                      ${this.#surfaceLabel(surface)}
                    </en-badge>
                    <a class="provenance-link" href=${originHref}>
                      Open source in ${this.#surfaceLabel(surface)} →
                    </a>
                  </div>
                </div>

                ${
                  record.provenance?.canvasName || record.provenance?.artboardTitle
                    ? html`
                      <div class="meta-section">
                        <span class="meta-label">Canvas &amp; Artboard</span>
                        <div class="meta-value">
                          ${
                            record.provenance.canvasName
                              ? html`<span>Canvas: <strong>${record.provenance.canvasName}</strong></span>`
                              : nothing
                          }
                          ${
                            record.provenance.artboardTitle
                              ? html`<span>· Artboard: <strong>${record.provenance.artboardTitle}</strong></span>`
                              : nothing
                          }
                          ${
                            surface === 'boards'
                              ? html`
                                <a class="provenance-link" href=${originHref}>
                                  Jump to Artboard →
                                </a>
                              `
                              : nothing
                          }
                        </div>
                      </div>
                    `
                    : nothing
                }

                <div class="meta-section">
                  <span class="meta-label">
                    Shared Palette Elements &amp; Assets (${paletteItems.length})
                  </span>
                  ${
                    paletteItems.length === 0
                      ? html`<div class="meta-value">No shared palette items linked to this generation.</div>`
                      : html`
                        <div class="palette-ref-list">
                          ${paletteItems.map(
                            (p) => html`
                              <div class="palette-ref-row">
                                <span><strong>${p.name}</strong></span>
                                <en-badge variant="neutral">${p.kind}</en-badge>
                              </div>
                            `,
                          )}
                        </div>
                      `
                  }
                </div>

                <div class="meta-section">
                  <span class="meta-label">Color Values Used (${colorsUsed.length})</span>
                  ${
                    colorsUsed.length === 0
                      ? html`<div class="meta-value">No explicit hex colors declared.</div>`
                      : html`
                        <div class="swatch-list">
                          ${colorsUsed.map((hex) => {
                            const fromPalette = paletteColorSet.has(hex.toUpperCase());
                            return html`
                              <span
                                class="swatch-pill"
                                data-from-palette=${fromPalette ? 'true' : 'false'}
                                title=${fromPalette ? `${hex} (from Shared Palette)` : hex}
                              >
                                <span class="swatch-dot" style="background:${hex}"></span>
                                <span>${hex}</span>
                                ${fromPalette ? html`<span>· Palette</span>` : nothing}
                              </span>
                            `;
                          })}
                        </div>
                      `
                  }
                </div>

                <div class="meta-section">
                  <span class="meta-label">Render Envelope</span>
                  <div class="meta-value">
                    <span>Model: ${record.introspection.model}</span>
                    <span>· Operation: ${record.introspection.operation}</span>
                    <span>· Steps: ${record.introspection.steps}</span>
                    <span>· ${record.introspection.stats.compactChars} chars</span>
                  </div>
                </div>

                <div class="meta-section">
                  <span class="meta-label">Ideogram 4.6 Dev Prompt JSON</span>
                  <pre class="json-preview" tabindex="0" aria-label="Ideogram 4.6 Dev Prompt JSON">${record.introspection.prettyPrompt}</pre>
                </div>
              </div>
            </en-accordion-item>
          </en-accordion>
        </div>
      </article>
    `;
  }

  protected override render(): TemplateResult {
    const filtered = this.#filteredRecords();
    const counts = {
      all: this.records.length,
      form: this.records.filter((r) => (r.provenance?.surface ?? r.sourceSurface) === 'form')
        .length,
      canvas: this.records.filter((r) => (r.provenance?.surface ?? r.sourceSurface) === 'canvas')
        .length,
      boards: this.records.filter((r) => (r.provenance?.surface ?? r.sourceSurface) === 'boards')
        .length,
    };

    const filters: readonly {
      readonly id: SurfaceFilter;
      readonly label: string;
      readonly count: number;
    }[] = [
      { id: 'all', label: 'All Surfaces', count: counts.all },
      { id: 'form', label: 'Form Studio', count: counts.form },
      { id: 'canvas', label: 'Canvas Studio', count: counts.canvas },
      { id: 'boards', label: 'Multi-Canvas', count: counts.boards },
    ];

    return html`
      <header class="topbar">
        <div class="topbar-left">
          <span class="brand">
            ${renderStudioIcon('gallery')}
            Ideogram Studio
          </span>
          <nav class="surface-nav" aria-label="Studio surfaces">
            <a class="surface-link" href="/">Form</a>
            <a class="surface-link" href="/canvas">Canvas</a>
            <a class="surface-link" href="/boards">Boards</a>
            <a class="surface-link" href="/generations" aria-current="page">Generations</a>
          </nav>
        </div>

        <div class="topbar-right">
          <en-button
            size="small"
            variant="ghost"
            @click=${() => this.#cycleAppearance()}
          >
            Theme: ${this.appearance}
          </en-button>
        </div>
      </header>

      <main class="page-shell">
        <div class="hero-header">
          <div class="hero-title-group">
            <h1>All Generations</h1>
            <p class="hero-subtitle">
              Unified visual archive across Form Studio, Canvas Studio, and Multi-Canvas Studio.
              Expand any generation to inspect source provenance, canvas/artboard links, and shared palette usage.
            </p>
          </div>
          <div class="stats-row">
            <en-badge variant="neutral">${counts.all} total</en-badge>
            <en-badge variant="accent">${counts.boards} multi-canvas</en-badge>
            <en-badge variant="success">${counts.canvas} canvas</en-badge>
            <en-badge variant="neutral">${counts.form} form</en-badge>
          </div>
        </div>

        <section class="filter-bar" aria-label="Filter and search generations">
          <div class="filter-pills" role="group" aria-label="Filter by originating studio surface">
            ${filters.map(
              (f) => html`
                <en-button
                  size="small"
                  variant=${this.surfaceFilter === f.id ? 'primary' : 'secondary'}
                  aria-pressed=${this.surfaceFilter === f.id ? 'true' : 'false'}
                  data-surface-filter=${f.id}
                  @click=${() => {
                    this.surfaceFilter = f.id;
                  }}
                >
                  ${f.label} (${f.count})
                </en-button>
              `,
            )}
          </div>

          <div class="filter-inputs">
            <en-text-field
              id="generations-search-input"
              class="search-field"
              size="small"
              label="Search generations"
              placeholder="Search prompt, canvas, artboard, palette item, or #HEX…"
              .value=${this.searchQuery}
              @en-input=${(e: CustomEvent<{ value?: string }>) => {
                this.searchQuery = e.detail?.value ?? (e.target as HTMLInputElement).value ?? '';
              }}
            ></en-text-field>

            <en-select
              id="generations-sort-select"
              label="Sort order"
              value=${this.sortOrder}
              @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
                const next = e.detail?.proposed;
                if (next === 'newest' || next === 'oldest') this.sortOrder = next;
              }}
            >
              <en-select-option value="newest">Newest first</en-select-option>
              <en-select-option value="oldest">Oldest first</en-select-option>
            </en-select>
          </div>
        </section>

        ${
          filtered.length === 0
            ? html`
              <section class="empty-state" aria-label="No generations found">
                <h2>
                  ${
                    this.records.length === 0
                      ? 'No generations archived yet'
                      : 'No generations match your current filter'
                  }
                </h2>
                <p>
                  ${
                    this.records.length === 0
                      ? 'Generate an image from Form Studio, Canvas Studio, or Multi-Canvas Studio and it will appear here automatically with full provenance and palette history.'
                      : 'Try clearing your search query or switching back to All Surfaces.'
                  }
                </p>
                <div class="empty-links">
                  ${
                    this.records.length > 0
                      ? html`
                        <en-button
                          size="small"
                          variant="primary"
                          @click=${() => {
                            this.surfaceFilter = 'all';
                            this.searchQuery = '';
                          }}
                        >
                          Reset Filters
                        </en-button>
                      `
                      : html`
                        <a class="provenance-link" href="/boards">Open Multi-Canvas Studio →</a>
                        <a class="provenance-link" href="/canvas">Open Canvas Studio →</a>
                        <a class="provenance-link" href="/">Open Form Studio →</a>
                      `
                  }
                </div>
              </section>
            `
            : html`
              <section class="gallery-grid" aria-label="Generated images gallery">
                ${filtered.map((rec) => this.#renderCard(rec))}
              </section>
            `
        }
      </main>

      <div class="sr-only" role="status" aria-live="polite">${this.announcement}</div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-generations-app': IdeogramGenerationsApp;
  }
}
