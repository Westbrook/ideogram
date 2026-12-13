import { css, html, LitElement, nothing } from 'lit';
import { extractDominantHexPaletteFromImageUrl } from '../canvas/palette-extractor.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import { observeAcceptedChange } from './change-events.js';
import { renderStudioIcon } from './studio-icons.js';

export interface PaletteExtractorSource {
  readonly id: string;
  readonly label: string;
  readonly imageUrl: string;
  readonly extractedPalette: readonly string[];
}

export interface PaletteExtractorApplyDetail {
  readonly colors: readonly string[];
  readonly mode: 'replace' | 'append';
  readonly target: 'global' | 'selected-element';
  readonly sourceLabel: string;
}

export interface PaletteExtractorUploadDetail {
  readonly file: File;
  readonly imageUrl: string;
  readonly extractedPalette: readonly string[];
  readonly attachAsStyleRef: boolean;
}

/**
 * Shared, SSR-safe image-to-palette extraction control used across Canvas Studio
 * (`Style & Palette`, selected Element panel) and Form Studio (`Style & Global Palette`).
 * Supports drag/drop or file upload, selecting existing references/generations,
 * cherry-picking individual swatches, and replacing or appending to the Style Palette.
 */
export class IdeogramPaletteExtractor extends LitElement {
  static override properties = {
    sources: { attribute: false },
    selectedSourceId: { type: String, attribute: 'selected-source-id' },
    allowElementTarget: { type: Boolean, attribute: 'allow-element-target' },
    selectedElementLabel: { type: String, attribute: 'selected-element-label' },
    allowAttachAsStyleRef: { type: Boolean, attribute: 'allow-attach-as-style-ref' },
    compact: { type: Boolean },
    uploadedPreviewUrl: { state: true },
    uploadedLabel: { state: true },
    extractedColors: { state: true },
    deselectedHexes: { state: true },
    busy: { state: true },
    isDragOver: { state: true },
    attachUploadedAsStyleRef: { state: true },
    statusNote: { state: true },
  };

  static override styles = css`
    :host {
      display: block;
      min-inline-size: 0;
    }

    .extractor-card {
      display: grid;
      gap: 0.5rem;
      padding: 0.55rem 0.65rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.22));
      background: color-mix(
        in oklch,
        var(--en-color-surface-raised, var(--en-color-surface, Canvas)) 70%,
        transparent
      );
      min-inline-size: 0;
      transition: border-color 140ms ease, background 140ms ease;
    }

    .extractor-card[data-drag-over='true'] {
      border-style: dashed;
      border-color: var(--en-color-action, #2563eb);
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 8%,
        var(--en-color-surface, Canvas)
      );
    }

    .extractor-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
    }

    .extractor-title {
      margin: 0;
      font-size: 0.75rem;
      font-weight: 650;
      color: var(--en-color-text, CanvasText);
    }

    .extractor-sub {
      margin: 0;
      font-size: 0.6875rem;
      line-height: 1.35;
      color: var(--en-color-text-muted, CanvasText);
    }

    .source-row {
      display: flex;
      flex-wrap: wrap;
      align-items: end;
      gap: 0.4rem;
      min-inline-size: 0;
    }

    .source-row en-select {
      flex: 1 1 11rem;
      min-inline-size: 0;
    }

    .source-row en-button,
    .apply-row en-button {
      flex: none;
      white-space: nowrap;
    }

    .preview-band {
      display: flex;
      align-items: flex-start;
      gap: 0.55rem;
      min-inline-size: 0;
    }

    .preview-thumb {
      flex: none;
      inline-size: 3rem;
      block-size: 3rem;
      border-radius: 5px;
      object-fit: cover;
      border: 1px solid oklch(0.5 0 0 / 0.26);
      background: var(--en-color-canvas, Canvas);
    }

    .swatch-picker-wrap {
      flex: 1 1 auto;
      display: grid;
      gap: 0.3rem;
      min-inline-size: 0;
    }

    .swatch-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
      align-items: center;
    }

    .swatch-dot {
      display: inline-block;
      inline-size: 0.8rem;
      block-size: 0.8rem;
      border-radius: 3px;
      border: 1px solid oklch(0.5 0 0 / 0.35);
      flex: none;
    }

    .swatch-toggle {
      flex: none;
      white-space: nowrap;
      font-family: var(--en-font-data-family, ui-monospace, SFMono-Regular, monospace);
    }

    .swatch-toggle[data-included='false'] {
      opacity: 0.5;
    }

    .apply-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
    }

    .hidden-input {
      display: none;
    }

    .status-note {
      margin: 0;
      font-size: 0.6875rem;
      color: var(--en-color-text-muted, CanvasText);
    }
  `;

  declare sources: readonly PaletteExtractorSource[];
  declare selectedSourceId: string | null;
  declare allowElementTarget: boolean;
  declare selectedElementLabel: string;
  declare allowAttachAsStyleRef: boolean;
  declare compact: boolean;
  declare uploadedPreviewUrl: string | null;
  declare uploadedLabel: string;
  declare extractedColors: readonly string[];
  declare deselectedHexes: readonly string[];
  declare busy: boolean;
  declare isDragOver: boolean;
  declare attachUploadedAsStyleRef: boolean;
  declare statusNote: string;

  #lastSyncedSourceKey = '';

  constructor() {
    super();
    this.sources = [];
    this.selectedSourceId = null;
    this.allowElementTarget = false;
    this.selectedElementLabel = 'Selected Element';
    this.allowAttachAsStyleRef = false;
    this.compact = false;
    this.uploadedPreviewUrl = null;
    this.uploadedLabel = '';
    this.extractedColors = [];
    this.deselectedHexes = [];
    this.busy = false;
    this.isDragOver = false;
    this.attachUploadedAsStyleRef = true;
    this.statusNote = '';
  }

  protected override updated(changed: Map<string, unknown>): void {
    if (changed.has('sources') || changed.has('selectedSourceId')) {
      const activeSource = this.#resolveActiveSource();
      const key = activeSource
        ? `${activeSource.id}:${activeSource.extractedPalette.join(',')}`
        : '';
      if (activeSource && !this.uploadedPreviewUrl && key !== this.#lastSyncedSourceKey) {
        this.#lastSyncedSourceKey = key;
        if (activeSource.extractedPalette.length > 0) {
          this.extractedColors = activeSource.extractedPalette.map(normalizeHexColor);
          this.deselectedHexes = [];
        } else if (typeof document !== 'undefined' && activeSource.imageUrl) {
          void this.#extractFromUrl(activeSource.imageUrl, activeSource.label);
        }
      }
    }
  }

  #resolveActiveSource(): PaletteExtractorSource | null {
    if (!this.sources || this.sources.length === 0) return null;
    if (this.selectedSourceId) {
      const found = this.sources.find((s) => s.id === this.selectedSourceId);
      if (found) return found;
    }
    return this.sources[0] ?? null;
  }

  async #extractFromUrl(imageUrl: string, label: string): Promise<readonly string[]> {
    this.busy = true;
    this.statusNote = `Sampling colors from "${label}"…`;
    try {
      const colors = await extractDominantHexPaletteFromImageUrl(imageUrl, 6);
      this.extractedColors = colors;
      this.deselectedHexes = [];
      this.statusNote =
        colors.length > 0
          ? `Extracted ${colors.length} colors (dark shadow floor → highlight). Click any swatch to include or skip.`
          : 'Could not read pixels from this image (CORS or unsupported format).';
      return colors;
    } finally {
      this.busy = false;
    }
  }

  async #handleUploadedFile(file: File): Promise<void> {
    if (!file.type.startsWith('image/')) return;
    const objectUrl = URL.createObjectURL(file);
    this.uploadedPreviewUrl = objectUrl;
    this.uploadedLabel = file.name.replace(/\.(png|jpe?g|webp)$/i, '');
    const extracted = await this.#extractFromUrl(objectUrl, this.uploadedLabel);
    this.dispatchEvent(
      new CustomEvent<PaletteExtractorUploadDetail>('ideogram-palette-image-uploaded', {
        bubbles: true,
        composed: true,
        detail: {
          file,
          imageUrl: objectUrl,
          extractedPalette: extracted,
          attachAsStyleRef: this.attachUploadedAsStyleRef,
        },
      }),
    );
  }

  readonly #handleFileInputChange = (event: Event): void => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      void this.#handleUploadedFile(file);
    }
    input.value = '';
  };

  readonly #handleDragOver = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.isDragOver = true;
  };

  readonly #handleDragLeave = (): void => {
    this.isDragOver = false;
  };

  readonly #handleDrop = (event: DragEvent): void => {
    event.preventDefault();
    this.isDragOver = false;
    const file = Array.from(event.dataTransfer?.files ?? []).find((f) =>
      f.type.startsWith('image/'),
    );
    if (file) {
      void this.#handleUploadedFile(file);
    }
  };

  #toggleHex(hex: string): void {
    if (this.deselectedHexes.includes(hex)) {
      this.deselectedHexes = this.deselectedHexes.filter((h) => h !== hex);
    } else {
      this.deselectedHexes = [...this.deselectedHexes, hex];
    }
  }

  #applySelectedColors(mode: 'replace' | 'append', target: 'global' | 'selected-element'): void {
    const active = this.extractedColors.filter((hex) => !this.deselectedHexes.includes(hex));
    if (active.length === 0) return;
    const sourceLabel =
      this.uploadedLabel || this.#resolveActiveSource()?.label || 'Uploaded Image';
    this.dispatchEvent(
      new CustomEvent<PaletteExtractorApplyDetail>('ideogram-palette-apply', {
        bubbles: true,
        composed: true,
        detail: {
          colors: active,
          mode,
          target,
          sourceLabel,
        },
      }),
    );
    this.statusNote = `Applied ${active.length} color${active.length === 1 ? '' : 's'} to ${
      target === 'selected-element' ? this.selectedElementLabel : 'Style Palette'
    }.`;
  }

  protected override render() {
    const activeSource = this.#resolveActiveSource();
    const previewUrl = this.uploadedPreviewUrl ?? activeSource?.imageUrl ?? null;
    const previewLabel = this.uploadedLabel || activeSource?.label || '';
    const selectedColors = this.extractedColors.filter(
      (hex) => !this.deselectedHexes.includes(hex),
    );

    return html`
      <div
        class="extractor-card"
        data-testid="palette-extractor"
        data-drag-over=${this.isDragOver ? 'true' : 'false'}
        @dragover=${this.#handleDragOver}
        @dragleave=${this.#handleDragLeave}
        @drop=${this.#handleDrop}
      >
        <div class="extractor-header">
          <div>
            <p class="extractor-title">Extract Palette from Image</p>
            ${
              !this.compact
                ? html`
                  <p class="extractor-sub">
                    Upload or drop an image (or pick a studio reference) to sample dark-to-light hex anchors.
                  </p>
                `
                : nothing
            }
          </div>
          <en-button
            id="palette-extractor-upload-button"
            variant="secondary"
            size="small"
            ?disabled=${this.busy}
            @click=${() =>
              this.renderRoot
                .querySelector<HTMLInputElement>('#palette-extractor-file-input')
                ?.click()}
          >
            ${renderStudioIcon('upload', { slot: 'prefix' })}
            Upload Image…
          </en-button>
          <input
            id="palette-extractor-file-input"
            class="hidden-input"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Upload image for color palette extraction"
            @change=${this.#handleFileInputChange}
          />
        </div>

        ${
          this.sources.length > 0
            ? html`
              <div class="source-row">
                <en-select
                  id="palette-extractor-source-select"
                  label="Or sample from studio image"
                  size="small"
                  value=${this.uploadedPreviewUrl ? '__uploaded__' : (activeSource?.id ?? '')}
                  @en-change=${(ev: Event) =>
                    observeAcceptedChange(
                      ev,
                      (host: HTMLElement & { value: string }) => host.value,
                      (val) => {
                        if (val === '__uploaded__') return;
                        this.uploadedPreviewUrl = null;
                        this.uploadedLabel = '';
                        this.selectedSourceId = val;
                        const picked = this.sources.find((s) => s.id === val);
                        if (picked) {
                          if (picked.extractedPalette.length > 0) {
                            this.extractedColors = picked.extractedPalette.map(normalizeHexColor);
                            this.deselectedHexes = [];
                            this.statusNote = `Loaded ${picked.extractedPalette.length} colors from "${picked.label}".`;
                          } else {
                            void this.#extractFromUrl(picked.imageUrl, picked.label);
                          }
                        }
                      },
                    )}
                >
                  ${
                    this.uploadedPreviewUrl
                      ? html`<en-select-option value="__uploaded__">Uploaded: ${this.uploadedLabel}</en-select-option>`
                      : nothing
                  }
                  ${this.sources.map(
                    (src) => html`
                      <en-select-option value=${src.id}>${src.label}</en-select-option>
                    `,
                  )}
                </en-select>
              </div>
            `
            : nothing
        }

        ${
          this.allowAttachAsStyleRef && this.uploadedPreviewUrl
            ? html`
              <en-checkbox
                id="palette-extractor-attach-style-ref"
                label="Keep uploaded image in Reference Strip as Style Ref"
                size="small"
                ?checked=${this.attachUploadedAsStyleRef}
                @en-change=${(ev: Event) =>
                  observeAcceptedChange(
                    ev,
                    (host: HTMLElement & { checked: boolean }) => host.checked,
                    (checked) => {
                      this.attachUploadedAsStyleRef = checked;
                    },
                  )}
              ></en-checkbox>
            `
            : nothing
        }

        ${
          previewUrl && this.extractedColors.length > 0
            ? html`
              <div class="preview-band" data-testid="palette-extractor-preview">
                <img class="preview-thumb" src=${previewUrl} alt=${previewLabel} />
                <div class="swatch-picker-wrap">
                  <div class="swatch-grid" role="group" aria-label="Extracted dominant colors">
                    ${this.extractedColors.map((hex) => {
                      const active = !this.deselectedHexes.includes(hex);
                      return html`
                        <en-toggle-button
                          class="swatch-toggle"
                          size="small"
                          variant=${active ? 'secondary' : 'ghost'}
                          data-included=${active ? 'true' : 'false'}
                          .pressed=${active}
                          @en-change=${() => this.#toggleHex(hex)}
                        >
                          <span
                            slot="prefix"
                            class="swatch-dot"
                            style=${`background:${hex}`}
                            aria-hidden="true"
                          ></span>
                          <span slot="label">${hex}</span>
                        </en-toggle-button>
                      `;
                    })}
                  </div>

                  <div class="apply-row">
                    <en-button
                      id="palette-extractor-replace-button"
                      variant="primary"
                      size="small"
                      ?disabled=${selectedColors.length === 0}
                      @click=${() => this.#applySelectedColors('replace', 'global')}
                    >
                      ${renderStudioIcon('swatch', { slot: 'prefix' })}
                      Replace Style Palette (${selectedColors.length})
                    </en-button>
                    <en-button
                      id="palette-extractor-append-button"
                      variant="secondary"
                      size="small"
                      ?disabled=${selectedColors.length === 0}
                      @click=${() => this.#applySelectedColors('append', 'global')}
                    >
                      + Add to Palette
                    </en-button>
                    ${
                      this.allowElementTarget
                        ? html`
                          <en-button
                            id="palette-extractor-element-button"
                            variant="secondary"
                            size="small"
                            ?disabled=${selectedColors.length === 0}
                            @click=${() => this.#applySelectedColors('replace', 'selected-element')}
                          >
                            Apply to ${this.selectedElementLabel}
                          </en-button>
                        `
                        : nothing
                    }
                  </div>
                </div>
              </div>
            `
            : nothing
        }

        ${this.statusNote ? html`<p class="status-note">${this.statusNote}</p>` : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-palette-extractor': IdeogramPaletteExtractor;
  }
}
