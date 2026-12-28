/**
 * Reusable `<ideogram-seed-merge-dialog>` built on En Reve `<en-dialog>`.
 *
 * Displays proposing/cancel state, ID-keyed before/after diffs from `computeDraftFieldDiffs()`,
 * default-OFF `<en-checkbox>` opt-in for validated `composition` `suggestedBboxAdjustments`,
 * staleness warning if `draftRevision` advanced, and Accept / Discard actions.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import type {
  SeedMergePendingTarget,
  SeedMergePreviewState,
} from '../state/seed-merge-controller.js';
import { observeAcceptedChange } from './change-events.js';

export class IdeogramSeedMergeDialog extends LitElement {
  static override properties = {
    open: { type: Boolean, reflect: true },
    phase: { type: String },
    pendingTarget: { attribute: false },
    preview: { attribute: false },
    errorMessage: { type: String },
    stale: { type: Boolean },
  };

  declare open: boolean;
  declare phase: 'idle' | 'proposing' | 'previewing' | 'applying' | 'error';
  declare pendingTarget: SeedMergePendingTarget | null;
  declare preview: SeedMergePreviewState | null;
  declare errorMessage: string;
  declare stale: boolean;

  constructor() {
    super();
    this.open = false;
    this.phase = 'idle';
    this.pendingTarget = null;
    this.preview = null;
    this.errorMessage = '';
    this.stale = false;
  }

  static override styles = css`
    :host {
      display: contents;
    }

    .body {
      display: flex;
      flex-direction: column;
      gap: 0.85rem;
      min-width: min(34rem, 84vw);
      max-width: 48rem;
    }

    .summary-row {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-wrap: wrap;
      font-size: 0.88rem;
    }

    .seed-desc {
      margin: 0;
      font-size: 0.84rem;
      color: var(--en-color-text-muted);
      line-height: 1.45;
    }

    .diff-list {
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
      max-height: 22rem;
      overflow-y: auto;
      padding-right: 0.2rem;
    }

    .diff-row {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      padding: 0.6rem 0.7rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font-size: 0.8rem;
    }

    .diff-field {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.74rem;
      font-weight: 600;
      color: var(--en-color-text);
    }

    .diff-before {
      color: var(--en-color-text-muted);
      text-decoration: line-through;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .diff-after {
      color: var(--en-color-text);
      white-space: pre-wrap;
      word-break: break-word;
    }

    .telemetry {
      font-size: 0.72rem;
      color: var(--en-color-text-muted);
    }

    .footer-actions {
      display: flex;
      justify-content: flex-end;
      gap: 0.5rem;
      flex-wrap: wrap;
    }
  `;

  #handleDialogChange = (event: Event): void => {
    if (event.composedPath()[0] !== event.currentTarget) return;
    const detail = (event as CustomEvent<{ proposed?: boolean }>).detail;
    if (detail?.proposed === false) {
      this.dispatchEvent(new CustomEvent('seed-merge-discard', { bubbles: true, composed: true }));
    }
  };

  #handleBboxToggle = (event: Event): void => {
    observeAcceptedChange<HTMLElement & { checked: boolean }, boolean>(
      event,
      (host) => Boolean(host.checked),
      (value) => {
        this.dispatchEvent(
          new CustomEvent('seed-merge-bbox-toggle', {
            detail: { include: Boolean(value) },
            bubbles: true,
            composed: true,
          }),
        );
      },
    );
  };

  protected override render(): TemplateResult {
    const target = this.pendingTarget ?? this.preview?.target ?? null;
    const isBusy = this.phase === 'proposing' || this.phase === 'applying';
    const hasSuggestions = Boolean(
      this.preview && this.preview.suggestedBboxAdjustments.length > 0,
    );
    const title = target
      ? `${target.mode === 'replace' ? 'Replace' : 'Apply'} ${target.kind.replace('_', ' ')}: ${target.name}`
      : 'Apply Seed Modifier';

    return html`
      <en-dialog
        label=${title}
        ?open=${this.open}
        size="large"
        @en-change=${this.#handleDialogChange}
      >
        <div class="body">
          ${
            target
              ? html`
                  <div class="summary-row">
                    <en-badge size="small" variant="warning">${target.kind}</en-badge>
                    <en-badge size="small" variant="neutral">${target.mode}</en-badge>
                    ${
                      target.targetElementId
                        ? html`<en-badge size="small" variant="accent">Target: ${target.targetElementId}</en-badge>`
                        : nothing
                    }
                  </div>
                  <p class="seed-desc">${target.descriptor}</p>
                `
              : nothing
          }

          ${
            this.phase === 'proposing'
              ? html`
                  <en-alert variant="info">
                    Streaming kind-scoped JSON patch from local Ollama (qwen4:latest)… Generation controls are paused while this runs.
                  </en-alert>
                `
              : nothing
          }

          ${
            this.phase === 'error' && this.errorMessage
              ? html`<en-alert variant="danger">${this.errorMessage}</en-alert>`
              : nothing
          }

          ${
            this.stale
              ? html`
                  <en-alert variant="warning">
                    This prompt draft changed while the merge proposal was in flight. Discard and re-run to avoid overwriting newer edits.
                  </en-alert>
                `
              : nothing
          }

          ${
            this.preview && this.phase === 'previewing'
              ? html`
                  ${
                    this.preview.diffs.length === 0
                      ? html`<en-alert variant="info">No field changes were proposed by the model.</en-alert>`
                      : html`
                          <div class="diff-list" role="region" aria-label="Proposed prompt field changes">
                            ${this.preview.diffs.map(
                              (diff) => html`
                                <div class="diff-row">
                                  <span class="diff-field">${diff.field}</span>
                                  ${diff.before ? html`<span class="diff-before">${diff.before}</span>` : nothing}
                                  <span class="diff-after">${diff.after}</span>
                                </div>
                              `,
                            )}
                          </div>
                        `
                  }

                  ${
                    hasSuggestions
                      ? html`
                          <en-checkbox
                            .checked=${this.preview.includeBboxSuggestions}
                            @en-change=${this.#handleBboxToggle}
                          >
                            Adjust ${this.preview.suggestedBboxAdjustments.length} element framing box${this.preview.suggestedBboxAdjustments.length === 1 ? '' : 'es'} (includes text boxes; text copy stays verbatim)
                          </en-checkbox>
                        `
                      : target?.kind === 'composition'
                        ? html`<span class="telemetry">Framing boxes kept locked — no element box shifts were suggested.</span>`
                        : nothing
                  }

                  ${
                    target?.referencePlateItem
                      ? html`
                          <en-checkbox
                            data-testid="seed-merge-attach-ref-checkbox"
                            .checked=${this.preview.attachReferenceImage}
                            @en-change=${(e: Event) => {
                              observeAcceptedChange<HTMLElement & { checked: boolean }, boolean>(
                                e,
                                (host) => Boolean(host.checked),
                                (checked) => {
                                  this.dispatchEvent(
                                    new CustomEvent('seed-merge-toggle-ref-image', {
                                      detail: { attach: Boolean(checked) },
                                      bubbles: true,
                                      composed: true,
                                    }),
                                  );
                                },
                              );
                            }}
                          >
                            Attach Reference Image (ReferenceMultiLatent · Remix)
                          </en-checkbox>
                        `
                      : nothing
                  }

                  <span class="telemetry">
                    Model: ${this.preview.telemetry.model} · ${this.preview.telemetry.ollamaEvalMs} ms ·
                    ${this.preview.telemetry.promptTokens} in / ${this.preview.telemetry.completionTokens} out tokens
                  </span>
                `
              : nothing
          }
        </div>

        <div slot="footer" class="footer-actions">
          <en-button
            size="small"
            variant="secondary"
            @click=${() =>
              this.dispatchEvent(
                new CustomEvent('seed-merge-discard', { bubbles: true, composed: true }),
              )}
          >
            ${isBusy ? 'Cancel' : 'Discard'}
          </en-button>
          ${
            this.phase === 'previewing'
              ? html`
                  <en-button
                    size="small"
                    variant="primary"
                    ?disabled=${this.stale}
                    @click=${() =>
                      this.dispatchEvent(
                        new CustomEvent('seed-merge-accept', { bubbles: true, composed: true }),
                      )}
                  >
                    Accept changes
                  </en-button>
                `
              : nothing
          }
        </div>
      </en-dialog>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('ideogram-seed-merge-dialog')) {
  customElements.define('ideogram-seed-merge-dialog', IdeogramSeedMergeDialog);
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-seed-merge-dialog': IdeogramSeedMergeDialog;
  }
}
