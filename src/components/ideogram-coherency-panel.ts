import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import type { IdeogramCanvasStore } from '../state/ideogram-canvas-store.js';
import {
  type CoherencyTargetLocation,
  formatLocationName,
  type PromptCoherencyAdvisory,
} from '../state/prompt-coherency.js';

export interface NormalizeRequestDetail {
  readonly focusAdvisoryId?: string;
}

export class IdeogramCoherencyPanel extends LitElement {
  static override properties = {
    store: { attribute: false },
    filterLocation: { type: String, attribute: 'filter-location' },
    idPrefix: { type: String, attribute: 'id-prefix' },
    compact: { type: Boolean },
  };

  static override styles = css`
    :host {
      display: block;
      min-inline-size: 0;
      font-family: var(--en-font-family-sans, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
    }

    en-button[variant='ghost'] {
      --en-button-color: var(--en-color-text);
      --en-button-border-color: transparent;
      --en-button-hover-background: color-mix(in oklch, var(--en-color-text) 7%, transparent);
      --en-button-hover-color: var(--en-color-text);
    }

    .coherency-stack {
      display: grid;
      gap: 0.625rem;
    }

    .overview-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.625rem 0.75rem;
      border-radius: calc(var(--en-radius-surface, 12px) - 4px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
    }

    .overview-meta {
      display: grid;
      gap: 0.15rem;
    }

    .overview-title {
      margin: 0;
      font-size: 0.8125rem;
      font-weight: 650;
    }

    .overview-sub {
      margin: 0;
      font-size: 0.75rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .advisory-card {
      display: grid;
      gap: 0.5rem;
      padding: 0.75rem;
      border-radius: calc(var(--en-radius-surface, 12px) - 4px);
      border: 1px solid oklch(0.68 0.14 68 / 0.42);
      background: oklch(0.76 0.12 72 / 0.08);
    }

    .advisory-card[data-severity='info'] {
      border-color: var(--en-color-boundary, oklch(0.5 0 0 / 0.26));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
    }

    .advisory-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .advisory-title {
      margin: 0;
      font-size: 0.8125rem;
      font-weight: 650;
      line-height: 1.35;
      text-wrap: pretty;
    }

    .advisory-detail {
      margin: 0;
      font-size: 0.75rem;
      line-height: 1.45;
      color: var(--en-color-text-muted, oklch(0.42 0 0));
      text-wrap: pretty;
    }

    .target-chips {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
    }

    .advisory-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.4rem;
    }

    .diff-summary {
      display: grid;
      gap: 0.45rem;
      padding: 0.6875rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid oklch(0.58 0.13 152 / 0.4);
      background: oklch(0.65 0.13 152 / 0.08);
      font-size: 0.75rem;
    }

    .diff-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      font-weight: 650;
    }

    .diff-list {
      margin: 0;
      padding-inline-start: 1.1rem;
      display: grid;
      gap: 0.2rem;
    }

    .proposal-card {
      display: grid;
      gap: 0.45rem;
      padding: 0.6875rem;
      border-radius: calc(var(--en-radius-surface, 12px) - 4px);
      border: 1px solid color-mix(in oklch, var(--en-color-action, #2563eb) 46%, transparent);
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 9%,
        var(--en-color-surface, Canvas)
      );
      font-size: 0.75rem;
    }

    .proposal-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      font-weight: 650;
    }

    .auto-sync-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.35rem 0.55rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.16));
      background: var(--en-color-surface, Canvas);
    }

    .all-clear {
      margin: 0;
      padding: 0.5625rem 0.6875rem;
      border-radius: var(--en-radius-control, 6px);
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      font-size: 0.75rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }
  `;

  #store!: IdeogramCanvasStore;
  #observer?: SignalController<ReturnType<IdeogramCanvasStore['snapshot']['get']>>;
  declare filterLocation: string;
  declare idPrefix: string;
  declare compact: boolean;

  constructor() {
    super();
    this.filterLocation = '';
    this.idPrefix = '';
    this.compact = false;
  }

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

  #matchesFilter(adv: PromptCoherencyAdvisory): boolean {
    if (!this.filterLocation) return true;
    if (this.filterLocation === 'style_*') {
      return (
        adv.sourceLocation.startsWith('style_') ||
        adv.targetLocations.some((t) => t.startsWith('style_'))
      );
    }
    return (
      adv.sourceLocation === this.filterLocation ||
      adv.targetLocations.includes(this.filterLocation as CoherencyTargetLocation)
    );
  }

  #requestNormalize(focusAdvisoryId?: string): void {
    this.dispatchEvent(
      new CustomEvent<NormalizeRequestDetail>('ideogram-normalize-request', {
        bubbles: true,
        composed: true,
        detail: { focusAdvisoryId },
      }),
    );
  }

  protected override render() {
    if (!this.#store) return nothing;
    const snap = this.#store.snapshot.get();
    const { coherencyAdvisories, normalization, ollamaStatus, autoProposeNormalization } = snap;
    const visibleAdvisories = coherencyAdvisories.filter((a) => this.#matchesFilter(a));
    const isBusy = normalization.phase === 'normalizing';
    const pending = normalization.pendingProposal;

    if (this.compact && visibleAdvisories.length === 0 && !normalization.lastResult && !pending) {
      return nothing;
    }

    const pfx = this.idPrefix ? `${this.idPrefix}-` : '';

    return html`
      <div class="coherency-stack" data-testid="coherency-panel">
        ${
          !this.compact
            ? html`
              <div class="overview-bar">
                <div class="overview-meta">
                  <p class="overview-title">
                    Interrelated JSON Prompt Coherency (${coherencyAdvisories.length})
                  </p>
                  <p class="overview-sub">
                    ${
                      normalization.proactiveBusy
                        ? `Preparing background sync via ${ollamaStatus.normalizeModel}…`
                        : ollamaStatus.reachable
                          ? `Ollama online · ${ollamaStatus.normalizeModel}`
                          : `Ollama (${ollamaStatus.normalizeModel}) · ${ollamaStatus.baseUrl}`
                    }
                  </p>
                </div>
                <en-button
                  id=${`${pfx}normalize-all-qwen4-button`}
                  variant="primary"
                  size="small"
                  ?loading=${isBusy}
                  ?disabled=${coherencyAdvisories.length === 0 || isBusy}
                  @click=${() => this.#requestNormalize()}
                >
                  <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
                  <span slot="label">
                    ${pending ? 'Apply Prepared Sync' : 'Normalize via qwen4:latest'}
                  </span>
                </en-button>
              </div>

              <div class="auto-sync-row">
                <en-switch
                  id=${`${pfx}toggle-auto-propose-normalization`}
                  ?checked=${autoProposeNormalization}
                  @en-change=${(event: Event) => {
                    const host = event.currentTarget as HTMLElement & { checked?: boolean };
                    const detail = (event as CustomEvent<{ readonly proposed?: boolean }>).detail;
                    const nextVal =
                      typeof detail?.proposed === 'boolean'
                        ? detail.proposed
                        : Boolean(host.checked);
                    this.#store.setAutoProposeNormalization(nextVal);
                    this.dispatchEvent(
                      new CustomEvent('ideogram-prefs-changed', { bubbles: true, composed: true }),
                    );
                  }}
                >
                  <span slot="label">Proactively draft AI prompt sync proposals</span>
                </en-switch>
              </div>
            `
            : nothing
        }

        ${
          pending
            ? html`
              <div
                class="proposal-card"
                role="region"
                aria-label="Proposed AI prompt sync"
                data-testid=${`${pfx}proactive-proposal-card`}
              >
                <div class="proposal-head">
                  <span>Proposed AI Sync Ready (${pending.result.model})</span>
                  <en-badge variant="accent">
                    ${pending.result.changedFields.length} field${
                      pending.result.changedFields.length === 1 ? '' : 's'
                    }
                  </en-badge>
                </div>
                <ul class="diff-list">
                  ${pending.result.summaryOfChanges.map((item) => html`<li>${item}</li>`)}
                </ul>
                <div class="advisory-actions">
                  <en-button
                    id=${`${pfx}accept-proposal-button`}
                    variant="primary"
                    size="small"
                    @click=${() => this.#store.acceptPendingNormalizationProposal()}
                  >
                    <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
                    <span slot="label">Accept Changes</span>
                  </en-button>
                  <en-button
                    id=${`${pfx}dismiss-proposal-button`}
                    variant="ghost"
                    size="small"
                    @click=${() => this.#store.dismissPendingNormalizationProposal()}
                  >
                    Dismiss
                  </en-button>
                </div>
              </div>
            `
            : nothing
        }

        ${
          normalization.phase === 'failed' && normalization.errorMessage
            ? html`
              <en-alert variant="danger" announcement="assertive">
                ${normalization.errorMessage}
              </en-alert>
            `
            : nothing
        }

        ${
          !this.compact && normalization.lastResult
            ? html`
              <div
                class="diff-summary"
                role="status"
                aria-live="polite"
                data-testid=${`${pfx}normalization-summary`}
              >
                <div class="diff-header">
                  <span>
                    Normalized via ${normalization.lastResult.model}
                    (${normalization.lastResult.changedFields.length} field${
                      normalization.lastResult.changedFields.length === 1 ? '' : 's'
                    } updated)
                  </span>
                  ${
                    normalization.previousDraftForUndo
                      ? html`
                        <en-button
                          id=${`${pfx}undo-normalization-button`}
                          variant="ghost"
                          size="small"
                          @click=${() => this.#store.undoLastNormalization()}
                        >
                          <en-icon slot="prefix" name="undo" size="inherit"></en-icon>
                          <span slot="label">Undo</span>
                        </en-button>
                      `
                      : nothing
                  }
                </div>
                <ul class="diff-list">
                  ${normalization.lastResult.summaryOfChanges.map((item) => html`<li>${item}</li>`)}
                </ul>
              </div>
            `
            : nothing
        }

        ${
          visibleAdvisories.length === 0
            ? !this.compact
              ? html`<p class="all-clear">
                  All interrelated JSON fields (narrative, style branch, bounding boxes, and palettes) are synchronized.
                </p>`
              : nothing
            : visibleAdvisories.map(
                (adv) => html`
                  <div
                    class="advisory-card"
                    data-severity=${adv.severity}
                    data-advisory-kind=${adv.kind}
                    role="region"
                    aria-label=${adv.title}
                  >
                    <div class="advisory-top">
                      <p class="advisory-title">${adv.title}</p>
                      <en-button
                        variant="ghost"
                        size="small"
                        icon-only
                        @click=${() => this.#store.dismissAdvisory(adv.id)}
                      >
                        <en-icon slot="prefix" name="close" size="inherit"></en-icon>
                        <span slot="label">Dismiss advisory</span>
                      </en-button>
                    </div>
                    <p class="advisory-detail">${adv.detail}</p>

                    <div class="target-chips" role="group" aria-label="Affected prompt locations">
                      ${adv.targetLocations.map(
                        (loc) => html`
                          <en-button
                            variant="secondary"
                            size="small"
                            @click=${() => this.#store.selectLocation(loc)}
                          >
                            Edit ${formatLocationName(loc)}
                            <en-icon slot="suffix" name="arrow-right" size="inherit"></en-icon>
                          </en-button>
                        `,
                      )}
                    </div>

                    <div class="advisory-actions">
                      <en-button
                        variant="secondary"
                        size="small"
                        ?loading=${isBusy}
                        @click=${() => this.#requestNormalize(adv.id)}
                      >
                        <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
                        <span slot="label">Normalize with qwen4:latest</span>
                      </en-button>

                      ${
                        adv.quickFix
                          ? html`
                            <en-button
                              variant="ghost"
                              size="small"
                              @click=${() => this.#store.applyQuickFix(adv)}
                            >
                              ${adv.quickFix.label}
                            </en-button>
                          `
                          : nothing
                      }
                    </div>
                  </div>
                `,
              )
        }
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-coherency-panel': IdeogramCoherencyPanel;
  }
}
