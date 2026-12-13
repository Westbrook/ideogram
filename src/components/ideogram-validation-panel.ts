import { css, html, LitElement, nothing } from 'lit';
import type { ValidationIssue } from '../schema/ideogram-types.js';
import { renderStudioIcon } from './studio-icons.js';

export interface ValidationFocusRequestDetail {
  readonly fieldId: string;
  readonly path: string;
}

export interface ValidationResolveRequestDetail {
  readonly issuePaths: readonly string[];
  readonly mode: 'single' | 'batch';
}

function describeIssueTargetLabel(issue: ValidationIssue): string {
  const { fieldId, path } = issue;
  if (fieldId === 'field-add-obj-element' || path === 'compositional_deconstruction.elements') {
    return 'Elements (Add 1+)';
  }
  if (fieldId === 'field-high-level-description' || path === 'high_level_description') {
    return 'Scene Narrative';
  }
  if (fieldId === 'field-background' || path === 'compositional_deconstruction.background') {
    return 'Background';
  }
  if (fieldId.startsWith('field-element-')) {
    const idxStr = fieldId.slice('field-element-'.length).split('-')[0] ?? '0';
    const num = Number.parseInt(idxStr, 10);
    const suffix = fieldId.includes('-text')
      ? 'Text'
      : fieldId.includes('-bbox-')
        ? 'Bounding Box'
        : fieldId.includes('-palette')
          ? 'Palette'
          : 'Description';
    return `Element #${Number.isFinite(num) ? num + 1 : 1} · ${suffix}`;
  }
  if (fieldId.startsWith('field-style-')) {
    return fieldId.includes('palette') ? 'Style Palette' : 'Style & Optics';
  }
  if (fieldId.includes('instruction')) {
    return 'Edit Instructions';
  }
  if (fieldId.startsWith('field-generation-')) {
    return 'Render Settings';
  }
  return path;
}

/**
 * Reusable Ideogram 4.6 Dev blocking validation banner combining En Reve's
 * `<en-validation-summary>` (accessible region + focus navigation) with per-issue
 * and batch LLM Auto-Resolve actions (`qwen4:latest`).
 */
export class IdeogramValidationPanel extends LitElement {
  static override properties = {
    summaryId: { type: String, attribute: 'summary-id' },
    heading: { type: String },
    errors: { attribute: false },
    resolving: { type: Boolean },
    resolvingPath: { attribute: false },
    errorNote: { attribute: false },
  };

  static override styles = css`
    :host {
      display: block;
      min-inline-size: 0;
    }

    .validation-shell {
      display: grid;
      gap: 0.45rem;
      min-inline-size: 0;
    }

    en-validation-summary::part(base) {
      min-inline-size: 0;
      overflow-wrap: anywhere;
    }

    en-validation-summary::part(link) {
      overflow-wrap: anywhere;
    }

    .summary-desc-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.45rem;
      margin-block-end: 0.25rem;
    }

    .summary-desc-copy {
      margin: 0;
      font-size: 0.75rem;
      line-height: 1.4;
      color: var(--en-color-text-muted, CanvasText);
    }

    .resolve-actions-box {
      display: grid;
      gap: 0.35rem;
      padding: 0.45rem 0.55rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.22));
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 6%,
        var(--en-color-surface, Canvas)
      );
      min-inline-size: 0;
    }

    .resolve-actions-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
    }

    .resolve-actions-title {
      margin: 0;
      font-size: 0.6875rem;
      font-weight: 650;
      color: var(--en-color-text, CanvasText);
    }

    .resolve-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
      padding-block-start: 0.3rem;
      border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.14));
      min-inline-size: 0;
    }

    .resolve-row:first-of-type {
      padding-block-start: 0;
      border-block-start: none;
    }

    .resolve-target-label {
      font-size: 0.72rem;
      font-weight: 600;
      color: var(--en-color-text, CanvasText);
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .resolve-row-btns {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      flex: none;
    }

    .resolve-row-btns en-button,
    .summary-desc-row en-button {
      flex: none;
      white-space: nowrap;
    }

    .resolve-error-note {
      margin: 0;
      font-size: 0.72rem;
      color: var(--en-color-danger, #dc2626);
    }
  `;

  declare summaryId: string;
  declare heading: string;
  declare errors: readonly ValidationIssue[];
  declare resolving: boolean;
  declare resolvingPath: string | null;
  declare errorNote: string | null;

  constructor() {
    super();
    this.summaryId = 'canvas-validation-summary';
    this.heading = 'Resolve Prompt Issues Before Generating';
    this.errors = [];
    this.resolving = false;
    this.resolvingPath = null;
    this.errorNote = null;
  }

  focusSummary(): void {
    this.renderRoot.querySelector<HTMLElement>(`#${this.summaryId}`)?.focus();
  }

  readonly #handleSummaryAction = (
    event: CustomEvent<{
      readonly action?: string;
      readonly data?: { readonly target?: string; readonly message?: string };
    }>,
  ): void => {
    const targetId = event.detail?.data?.target;
    if (!targetId) return;
    event.preventDefault();
    const matched = this.errors.find((err) => err.fieldId === targetId);
    this.dispatchEvent(
      new CustomEvent<ValidationFocusRequestDetail>('ideogram-validation-focus', {
        bubbles: true,
        composed: true,
        detail: {
          fieldId: targetId,
          path: matched?.path ?? targetId,
        },
      }),
    );
  };

  #requestResolve(issuePaths: readonly string[], mode: 'single' | 'batch'): void {
    this.dispatchEvent(
      new CustomEvent<ValidationResolveRequestDetail>('ideogram-validation-resolve', {
        bubbles: true,
        composed: true,
        detail: { issuePaths, mode },
      }),
    );
  }

  protected override render() {
    const errors = this.errors ?? [];
    if (errors.length === 0) return nothing;

    const summaryItems = errors.map((err) => ({
      target: err.fieldId,
      message: err.message,
    }));

    return html`
      <div class="validation-shell" data-testid="validation-panel">
        <en-validation-summary
          id=${this.summaryId}
          heading=${this.heading}
          .items=${summaryItems}
          @en-action=${this.#handleSummaryAction}
        >
          <div slot="description" class="summary-desc-row">
            <p class="summary-desc-copy">
              Select an issue to jump to its control, or let AI expand your prompt to satisfy Ideogram 4.6 Dev requirements.
            </p>
            ${
              errors.length > 1
                ? html`
                  <en-button
                    id="auto-resolve-batch-button"
                    variant="primary"
                    size="small"
                    ?disabled=${this.resolving}
                    @click=${() =>
                      this.#requestResolve(
                        errors.map((e) => e.path),
                        'batch',
                      )}
                  >
                    ${renderStudioIcon('wand', { slot: 'prefix' })}
                    ${
                      this.resolving && this.resolvingPath === 'batch'
                        ? 'Resolving All…'
                        : `Auto Resolve Batch (${errors.length})`
                    }
                  </en-button>
                `
                : nothing
            }
          </div>
        </en-validation-summary>

        <div class="resolve-actions-box" data-testid="validation-auto-resolve-list">
          <div class="resolve-actions-head">
            <p class="resolve-actions-title">AI Auto-Resolve (Expands Existing Prompt)</p>
          </div>
          ${errors.map((err, idx) => {
            const isThisBusy = this.resolving && this.resolvingPath === err.path;
            return html`
              <div class="resolve-row" data-issue-path=${err.path}>
                <span class="resolve-target-label" title=${err.message}>
                  ${describeIssueTargetLabel(err)}
                </span>
                <div class="resolve-row-btns">
                  <en-button
                    id=${`validation-jump-${idx}`}
                    variant="ghost"
                    size="small"
                    @click=${() =>
                      this.dispatchEvent(
                        new CustomEvent<ValidationFocusRequestDetail>('ideogram-validation-focus', {
                          bubbles: true,
                          composed: true,
                          detail: { fieldId: err.fieldId, path: err.path },
                        }),
                      )}
                  >
                    Go to Field
                  </en-button>
                  <en-button
                    id=${`auto-resolve-issue-${idx}`}
                    variant="secondary"
                    size="small"
                    ?disabled=${this.resolving}
                    data-resolve-path=${err.path}
                    @click=${() => this.#requestResolve([err.path], 'single')}
                  >
                    ${renderStudioIcon('wand', { slot: 'prefix' })}
                    ${isThisBusy ? 'Resolving…' : 'Auto Resolve'}
                  </en-button>
                </div>
              </div>
            `;
          })}
          ${
            this.errorNote
              ? html`<p class="resolve-error-note" role="alert">${this.errorNote}</p>`
              : nothing
          }
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-validation-panel': IdeogramValidationPanel;
  }
}
