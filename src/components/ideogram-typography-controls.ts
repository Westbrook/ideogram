import { css, html, LitElement, nothing } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import type {
  ElementFormDraft,
  ElementTypographyStyle,
  TypographyAlign,
  TypographyFontFamily,
  TypographyLetterSpacing,
  TypographyTreatment,
  TypographyVerticalAlign,
} from '../schema/ideogram-types.js';
import type { TypographySyncStatus } from '../state/ideogram-canvas-store.js';
import {
  resolveElementTypography,
  TYPOGRAPHY_FONT_OPTIONS,
  TYPOGRAPHY_SPACING_OPTIONS,
  TYPOGRAPHY_TREATMENT_OPTIONS,
} from '../state/typography-helpers.js';
import { observeAcceptedChange, observeLiveDraftInput } from './change-events.js';
import { renderStudioIcon } from './studio-icons.js';

export interface TypographyChangeEventDetail {
  readonly elementId: string;
  readonly patch: Partial<ElementTypographyStyle>;
  readonly syncBBox?: boolean;
}

export interface TypographyResyncEventDetail {
  readonly elementId: string;
}

/**
 * Reusable visual typography editor for `type: 'text'` Ideogram elements.
 * Drives live WYSIWYG canvas preview, proportional bounding-box sizing, and
 * automatic LLM translation into natural-language Ideogram 4.6 Dev prompting.
 */
export class IdeogramTypographyControls extends LitElement {
  static override properties = {
    element: { attribute: false },
    syncStatus: { attribute: false },
    formRevision: { type: Number },
    showTextPreview: { type: Boolean },
    hasRenderedImage: { type: Boolean },
    hideCanvasPreviewToggle: { type: Boolean },
  };

  static override styles = css`
    :host {
      display: block;
      min-inline-size: 0;
      font-family: var(--en-font-family-sans, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
    }

    .typo-card {
      display: grid;
      gap: 0.625rem;
      padding: 0.6875rem 0.75rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.035));
      min-inline-size: 0;
    }

    .typo-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
    }

    .typo-heading {
      margin: 0;
      font-size: 0.6875rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .typo-head-end {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      flex-wrap: wrap;
    }

    .typo-grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
      gap: 0.5rem;
      align-items: end;
      min-inline-size: 0;
    }

    .typo-toolbars-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
    }

    .typo-group {
      display: grid;
      gap: 0.25rem;
      min-inline-size: 0;
    }

    .typo-group-label {
      font-size: 0.6875rem;
      font-weight: 600;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .typo-toolbar {
      display: inline-flex;
      align-items: center;
      gap: 0.15rem;
      padding: 0.125rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface, Canvas);
    }

    .style-glyph {
      font-size: 0.8125rem;
      line-height: 1;
      min-inline-size: 1.15rem;
      text-align: center;
      display: inline-block;
    }

    .typo-hint {
      margin: 0;
      font-size: 0.6875rem;
      line-height: 1.35;
      color: var(--en-color-text-muted, oklch(0.48 0 0));
    }

    en-number-field {
      min-inline-size: 0;
      --en-input-inline-padding: 0.35rem;
    }

    en-number-field::part(control) {
      text-align: center;
      font-variant-numeric: tabular-nums;
    }

    en-toggle-button[variant='ghost'],
    en-button[variant='ghost'] {
      --en-button-color: var(--en-color-text);
      --en-button-border-color: transparent;
      --en-button-hover-background: color-mix(in oklch, var(--en-color-text) 8%, transparent);
      --en-button-hover-color: var(--en-color-text);
    }

    en-toggle-button[pressed] {
      --en-button-background: color-mix(in oklch, var(--en-color-action) 16%, transparent);
      --en-button-color: var(--en-color-action);
      --en-button-border-color: color-mix(in oklch, var(--en-color-action) 38%, transparent);
    }
  `;

  declare element: ElementFormDraft | null;
  declare syncStatus: TypographySyncStatus | null;
  declare formRevision: number;
  declare showTextPreview: boolean;
  declare hasRenderedImage: boolean;
  declare hideCanvasPreviewToggle: boolean;

  constructor() {
    super();
    this.element = null;
    this.syncStatus = null;
    this.formRevision = 1;
    this.showTextPreview = true;
    this.hasRenderedImage = false;
    this.hideCanvasPreviewToggle = false;
  }

  #emitToggleTextPreview(show: boolean): void {
    this.dispatchEvent(
      new CustomEvent<{ readonly show: boolean }>('ideogram-toggle-text-preview', {
        bubbles: true,
        composed: true,
        detail: { show },
      }),
    );
  }

  #emitChange(patch: Partial<ElementTypographyStyle>, syncBBox = true): void {
    if (!this.element) return;
    this.dispatchEvent(
      new CustomEvent<TypographyChangeEventDetail>('ideogram-typography-change', {
        bubbles: true,
        composed: true,
        detail: {
          elementId: this.element.id,
          patch,
          syncBBox,
        },
      }),
    );
  }

  #emitResync(): void {
    if (!this.element) return;
    this.dispatchEvent(
      new CustomEvent<TypographyResyncEventDetail>('ideogram-typography-resync', {
        bubbles: true,
        composed: true,
        detail: { elementId: this.element.id },
      }),
    );
  }

  #handleExclusiveAlign(event: Event, isActive: boolean, apply: () => void): void {
    const ce = event as CustomEvent<{ readonly proposed?: boolean }>;
    if (isActive && ce.detail?.proposed === false) {
      event.preventDefault();
      return;
    }
    if (ce.detail?.proposed === true) {
      apply();
    }
  }

  protected override render() {
    const el = this.element;
    if (!el || el.type !== 'text') return nothing;

    const typo = resolveElementTypography(el);
    const activeSync =
      this.syncStatus && this.syncStatus.elementId === el.id ? this.syncStatus : null;
    const isSyncing = activeSync?.phase === 'syncing';
    const baseKey = `${el.id}:${this.formRevision}`;

    return html`
      <div
        class="typo-card"
        data-testid="typography-controls"
        role="region"
        aria-label="Typography customization controls"
      >
        <div class="typo-head">
          <p class="typo-heading">Typography &amp; Layout</p>
          <div class="typo-head-end">
            <en-badge
              data-testid="typography-sync-badge"
              variant=${
                isSyncing
                  ? 'accent'
                  : activeSync?.phase === 'synced'
                    ? 'success'
                    : activeSync?.phase === 'failed'
                      ? 'warning'
                      : 'neutral'
              }
            >
              ${
                isSyncing
                  ? 'Updating copy…'
                  : activeSync?.phase === 'synced'
                    ? 'Description Updated'
                    : activeSync?.phase === 'failed'
                      ? 'Retry update'
                      : 'Auto-updates'
              }
            </en-badge>
            <en-button
              id="typography-resync-button"
              variant="ghost"
              size="small"
              ?loading=${isSyncing}
              @click=${() => this.#emitResync()}
            >
              <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
              <span slot="label">Update</span>
            </en-button>
          </div>
        </div>

        <div class="typo-grid-2">
          ${keyed(
            `${baseKey}:family`,
            html`
              <en-select
                id="typo-font-family"
                label="Font Family"
                size="small"
                value=${typo.fontFamily}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => this.#emitChange({ fontFamily: val as TypographyFontFamily }, false),
                  )}
              >
                ${TYPOGRAPHY_FONT_OPTIONS.map(
                  (opt) => html`<en-select-option value=${opt.id}>${opt.label}</en-select-option>`,
                )}
              </en-select>
            `,
          )}

          <en-number-field
            id="typo-font-size"
            label="Size (of 1000)"
            size="small"
            min="16"
            max="180"
            step="4"
            value=${String(typo.fontSize)}
            decrement-label="Decrease font size"
            increment-label="Increase font size"
            @en-input=${(event: Event) =>
              observeLiveDraftInput(event, (val) => {
                const parsed = Number.parseInt(val, 10);
                if (Number.isFinite(parsed) && parsed >= 16 && parsed <= 180) {
                  this.#emitChange({ fontSize: parsed }, true);
                }
              })}
            @en-change=${(event: Event) =>
              observeAcceptedChange(
                event,
                (host: HTMLElement & { value: string }) => host.value,
                (val) => {
                  const parsed = Number.parseInt(val, 10);
                  if (Number.isFinite(parsed)) {
                    this.#emitChange({ fontSize: parsed }, true);
                  }
                },
              )}
          ></en-number-field>
        </div>

        <div class="typo-toolbars-row">
          <div class="typo-group">
            <span class="typo-group-label">Style</span>
            <en-toolbar class="typo-toolbar" label="Font style toggles">
              <en-toggle-button
                id="typo-toggle-bold"
                variant="ghost"
                size="small"
                icon-only
                .pressed=${typo.bold}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { pressed: boolean }) => host.pressed,
                    (pressed) => this.#emitChange({ bold: pressed }, false),
                  )}
              >
                <span slot="prefix" class="style-glyph" style="font-weight:800;" aria-hidden="true">B</span>
                <span slot="label">Bold</span>
              </en-toggle-button>

              <en-toggle-button
                id="typo-toggle-italic"
                variant="ghost"
                size="small"
                icon-only
                .pressed=${typo.italic}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { pressed: boolean }) => host.pressed,
                    (pressed) => this.#emitChange({ italic: pressed }, false),
                  )}
              >
                <span slot="prefix" class="style-glyph" style="font-style:italic;font-family:Georgia,serif;" aria-hidden="true">I</span>
                <span slot="label">Italic</span>
              </en-toggle-button>

              <en-toggle-button
                id="typo-toggle-uppercase"
                variant="ghost"
                size="small"
                icon-only
                .pressed=${typo.uppercase}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { pressed: boolean }) => host.pressed,
                    (pressed) => this.#emitChange({ uppercase: pressed }, false),
                  )}
              >
                <span slot="prefix" class="style-glyph" style="font-size:0.72rem;font-weight:700;" aria-hidden="true">AA</span>
                <span slot="label">All Caps</span>
              </en-toggle-button>

              <en-toggle-button
                id="typo-toggle-underline"
                variant="ghost"
                size="small"
                icon-only
                .pressed=${typo.underline}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { pressed: boolean }) => host.pressed,
                    (pressed) => this.#emitChange({ underline: pressed }, false),
                  )}
              >
                <span slot="prefix" class="style-glyph" style="text-decoration:underline;" aria-hidden="true">U</span>
                <span slot="label">Underline</span>
              </en-toggle-button>
            </en-toolbar>
          </div>

          <div class="typo-group">
            <span class="typo-group-label">Alignment</span>
            <en-toolbar class="typo-toolbar" label="Horizontal text alignment">
              ${(['left', 'center', 'right'] as const).map((align: TypographyAlign) => {
                const iconName =
                  align === 'left'
                    ? 'align-left'
                    : align === 'right'
                      ? 'align-right'
                      : 'align-center';
                const label =
                  align === 'left'
                    ? 'Align left'
                    : align === 'right'
                      ? 'Align right'
                      : 'Align center';
                return html`
                  <en-toggle-button
                    id=${`typo-align-${align}`}
                    variant="ghost"
                    size="small"
                    icon-only
                    .pressed=${typo.align === align}
                    @en-change=${(ev: Event) =>
                      this.#handleExclusiveAlign(ev, typo.align === align, () =>
                        this.#emitChange({ align }, false),
                      )}
                  >
                    ${renderStudioIcon(iconName, { slot: 'prefix' })}
                    <span slot="label">${label}</span>
                  </en-toggle-button>
                `;
              })}
            </en-toolbar>
          </div>
        </div>

        ${keyed(
          `${baseKey}:valign`,
          html`
            <en-segmented-control
              id="typo-vertical-align"
              label="Vertical Anchor"
              size="small"
              value=${typo.verticalAlign}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) =>
                    this.#emitChange({ verticalAlign: val as TypographyVerticalAlign }, false),
                )}
            >
              <en-segmented-item value="top">Top</en-segmented-item>
              <en-segmented-item value="middle">Middle</en-segmented-item>
              <en-segmented-item value="bottom">Bottom</en-segmented-item>
            </en-segmented-control>
          `,
        )}

        <div class="typo-grid-2">
          ${keyed(
            `${baseKey}:spacing`,
            html`
              <en-select
                id="typo-letter-spacing"
                label="Tracking"
                size="small"
                value=${typo.letterSpacing}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) =>
                      this.#emitChange({ letterSpacing: val as TypographyLetterSpacing }, false),
                  )}
              >
                ${TYPOGRAPHY_SPACING_OPTIONS.map(
                  (opt) => html`<en-select-option value=${opt.id}>${opt.label}</en-select-option>`,
                )}
              </en-select>
            `,
          )}

          ${keyed(
            `${baseKey}:treatment`,
            html`
              <en-select
                id="typo-treatment"
                label="Surface Finish"
                size="small"
                value=${typo.treatment}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => this.#emitChange({ treatment: val as TypographyTreatment }, false),
                  )}
              >
                ${TYPOGRAPHY_TREATMENT_OPTIONS.map(
                  (opt) => html`<en-select-option value=${opt.id}>${opt.label}</en-select-option>`,
                )}
              </en-select>
            `,
          )}
        </div>

        ${
          this.hideCanvasPreviewToggle
            ? nothing
            : html`
              <en-switch
                id="typo-toggle-text-preview"
                ?checked=${this.showTextPreview}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { checked: boolean }) => host.checked,
                    (checked) => this.#emitToggleTextPreview(checked),
                  )}
              >
                <span slot="label">
                  ${
                    this.hasRenderedImage
                      ? 'Show preview text over rendered image'
                      : 'Show preview text on canvas'
                  }
                </span>
              </en-switch>
            `
        }

        <p class="typo-hint">
          ${
            activeSync?.phase === 'synced' && activeSync.summary
              ? activeSync.summary
              : this.hideCanvasPreviewToggle
                ? 'Adjusting style automatically updates the text description for this element.'
                : this.hasRenderedImage && this.showTextPreview
                  ? 'Turn off preview text to inspect rendered lettering without overlapping ghost text.'
                  : 'Adjusting style resizes the box and automatically updates the text description.'
          }
        </p>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-typography-controls': IdeogramTypographyControls;
  }
}
