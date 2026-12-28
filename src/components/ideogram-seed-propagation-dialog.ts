/**
 * Immediate `<ideogram-seed-propagation-dialog>` built on En Reve `<en-dialog>`.
 *
 * Raised immediately whenever a seed referenced by mutable consumers is updated
 * in `/elements` (via Harvest `asset-refresh` or the minimal seed editor dialog).
 *
 * Supports:
 * - All / None / Some consumer selection
 * - Per-row states: `pending | proposing | preview_ready | accepted | discarded_to_fork | deferred_stale | error | stale_conflict`
 * - Online serial LLM merge previews with per-row Accept / Discard (-> fork) / Retry / Fork
 * - Offline LLM handling: disabled re-apply checkboxes + **Fork now** / **Defer re-apply (keep linked)**
 * - Cancel with zero storage writes
 * - Staged crash-safe commit via `commitPropagationPlan()`
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import type { OllamaAvailabilityGate } from '../schema/elements-registry.js';
import type { IdeogramFormDraft } from '../schema/ideogram-types.js';
import type { SeedMergeResponse } from '../server/seed-merge-engine.js';
import {
  applySuggestedBboxAdjustmentsToDraft,
  computeDraftFieldDiffs,
  type PromptNormalizationFieldDiff,
  type SuggestedBboxAdjustment,
} from '../state/draft-field-diff.js';
import {
  commitPropagationPlan,
  extractSeedMergePayload,
  type MutableSeedConsumer,
  type PropagationRowResult,
  projectDraftMergeToAbstractMeta,
  reapplyDeterministicSeedToDraft,
} from '../state/seed-propagation.js';
import type { SharedPaletteItem } from '../state/workspace-storage.js';
import { observeAcceptedChange } from './change-events.js';

export type PropagationRowStatus =
  | 'pending'
  | 'proposing'
  | 'preview_ready'
  | 'accepted'
  | 'discarded_to_fork'
  | 'deferred_stale'
  | 'error'
  | 'stale_conflict';

interface RowState {
  readonly consumer: MutableSeedConsumer;
  readonly selectedForUpdate: boolean;
  readonly offlineAction: 'fork' | 'defer';
  readonly status: PropagationRowStatus;
  readonly mergedDraft?: IdeogramFormDraft;
  readonly suggestedBboxAdjustments?: readonly SuggestedBboxAdjustment[];
  readonly includeBboxSuggestions?: boolean;
  readonly diffs: readonly PromptNormalizationFieldDiff[];
  readonly error?: string;
}

export class IdeogramSeedPropagationDialog extends LitElement {
  static override properties = {
    open: { type: Boolean, reflect: true },
    previousSeed: { attribute: false },
    updatedSeed: { attribute: false },
    consumers: { attribute: false },
    ollamaStatus: { attribute: false },
    rows: { state: true },
    committing: { state: true },
    runningQueue: { state: true },
    globalError: { state: true },
  };

  declare open: boolean;
  declare previousSeed: SharedPaletteItem | null;
  declare updatedSeed: SharedPaletteItem | null;
  declare consumers: readonly MutableSeedConsumer[];
  declare ollamaStatus: OllamaAvailabilityGate | null;
  declare rows: RowState[];
  declare committing: boolean;
  declare runningQueue: boolean;
  declare globalError: string;

  #abortController: AbortController | null = null;
  #lastSeedKey = '';

  constructor() {
    super();
    this.open = false;
    this.previousSeed = null;
    this.updatedSeed = null;
    this.consumers = [];
    this.ollamaStatus = null;
    this.rows = [];
    this.committing = false;
    this.runningQueue = false;
    this.globalError = '';
  }

  #isOllamaOnline(): boolean {
    return Boolean(this.ollamaStatus?.reachable && this.ollamaStatus?.hasNormalizeModel);
  }

  override willUpdate(): void {
    const nextKey =
      this.open && this.previousSeed && this.updatedSeed
        ? `${this.previousSeed.id}:${this.previousSeed.updatedAt}:${this.updatedSeed.updatedAt}:${this.consumers.map((c) => c.consumerKey).join(',')}`
        : '';
    if (nextKey && nextKey !== this.#lastSeedKey) {
      this.#lastSeedKey = nextKey;
      const online = this.#isOllamaOnline();
      this.globalError = '';
      this.rows = this.consumers.map((consumer) => {
        const canAutoCheck = consumer.canReapply && (!consumer.requiresLlmMerge || online);
        return {
          consumer,
          selectedForUpdate: canAutoCheck,
          offlineAction: 'defer',
          status: consumer.canReapply
            ? consumer.requiresLlmMerge && !online
              ? 'deferred_stale'
              : 'pending'
            : 'discarded_to_fork',
          diffs: [],
        };
      });
    } else if (!this.open) {
      this.#lastSeedKey = '';
    }
  }

  static override styles = css`
    :host {
      display: contents;
    }

    .body {
      display: flex;
      flex-direction: column;
      gap: 0.85rem;
      min-width: min(38rem, 88vw);
      max-width: 52rem;
    }

    .seed-diff {
      padding: 0.65rem 0.75rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font-size: 0.8rem;
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }

    .old {
      color: var(--en-color-text-muted);
      text-decoration: line-through;
    }

    .new {
      color: var(--en-color-text);
    }

    .bulk-bar {
      display: flex;
      align-items: center;
      gap: 0.45rem;
      flex-wrap: wrap;
    }

    .rows {
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      max-height: 24rem;
      overflow-y: auto;
      padding-right: 0.2rem;
    }

    .row {
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      padding: 0.65rem 0.75rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface);
      color: var(--en-color-text);
    }

    .row-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
    }

    .row-controls {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      flex-wrap: wrap;
    }

    .row-note {
      font-size: 0.76rem;
      color: var(--en-color-text-muted);
    }

    .diff-box {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      padding: 0.5rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font-size: 0.76rem;
    }

    .diff-field {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-weight: 600;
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
      this.#cancel();
    }
  };

  #cancel(): void {
    this.#abortController?.abort();
    this.#abortController = null;
    this.runningQueue = false;
    this.dispatchEvent(
      new CustomEvent('seed-propagation-cancel', { bubbles: true, composed: true }),
    );
  }

  #setAll(mode: 'all' | 'none'): void {
    const online = this.#isOllamaOnline();
    this.rows = this.rows.map((row) => {
      if (!row.consumer.canReapply) {
        return { ...row, selectedForUpdate: false, status: 'discarded_to_fork' };
      }
      if (row.consumer.requiresLlmMerge && !online) {
        return {
          ...row,
          selectedForUpdate: false,
          offlineAction: mode === 'none' ? 'fork' : 'defer',
          status: mode === 'none' ? 'discarded_to_fork' : 'deferred_stale',
        };
      }
      return {
        ...row,
        selectedForUpdate: mode === 'all',
        status: mode === 'all' ? 'pending' : 'discarded_to_fork',
        mergedDraft: undefined,
        diffs: [],
        error: undefined,
      };
    });
  }

  #updateRow(key: string, patch: Partial<RowState>): void {
    this.rows = this.rows.map((r) => (r.consumer.consumerKey === key ? { ...r, ...patch } : r));
  }

  async #runLlmProposalForRow(key: string): Promise<void> {
    if (!this.previousSeed || !this.updatedSeed) return;
    const row = this.rows.find((r) => r.consumer.consumerKey === key);
    if (!row || !row.consumer.requiresLlmMerge) return;

    const prevPayload = extractSeedMergePayload(this.previousSeed);
    const nextPayload = extractSeedMergePayload(this.updatedSeed);
    const ledgerPrev = row.consumer.ledgerEntry;
    const previousSeedPayload = ledgerPrev
      ? {
          name: ledgerPrev.appliedName,
          descriptor: ledgerPrev.appliedDescriptor,
          ...(ledgerPrev.appliedPalette ? { colorPalette: ledgerPrev.appliedPalette } : {}),
        }
      : prevPayload;

    this.#abortController?.abort();
    const controller = new AbortController();
    this.#abortController = controller;
    this.#updateRow(key, { status: 'proposing', error: undefined, diffs: [] });

    try {
      const response = await fetch('/api/ollama/merge-seed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          draft: row.consumer.draft,
          seed: {
            id: this.updatedSeed.id,
            kind: this.updatedSeed.kind,
            name: nextPayload.name,
            descriptor: nextPayload.descriptor,
            ...(nextPayload.colorPalette ? { colorPalette: nextPayload.colorPalette } : {}),
          },
          mode: 'replace',
          previousSeed: previousSeedPayload,
          ...(row.consumer.ledgerEntry?.targetElementId
            ? { targetElementId: row.consumer.ledgerEntry.targetElementId }
            : {}),
          ...(this.updatedSeed.kind === 'composition' ? { allowBboxSuggestions: true } : {}),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as SeedMergeResponse & {
        error?: string;
        rejectReason?: string;
      };
      if (!response.ok) {
        this.#updateRow(key, {
          status: 'error',
          error: data.error ?? `HTTP ${response.status}: ${data.rejectReason ?? 'merge_failed'}`,
        });
        return;
      }
      const suggestions = data.suggestedBboxAdjustments ?? [];
      const diffs = computeDraftFieldDiffs(row.consumer.draft, data.mergedDraft, suggestions);
      this.#updateRow(key, {
        status: 'preview_ready',
        mergedDraft: data.mergedDraft,
        suggestedBboxAdjustments: suggestions,
        includeBboxSuggestions: false,
        diffs,
        error: undefined,
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      this.#updateRow(key, {
        status: 'error',
        error: err instanceof Error ? err.message : 'Failed to run seed merge.',
      });
    } finally {
      if (this.#abortController === controller) {
        this.#abortController = null;
      }
    }
  }

  async #generateLlmPreviews(): Promise<void> {
    if (this.runningQueue) return;
    this.runningQueue = true;
    this.globalError = '';
    try {
      const targets = this.rows.filter(
        (r) =>
          r.selectedForUpdate &&
          r.consumer.requiresLlmMerge &&
          (r.status === 'pending' || r.status === 'error'),
      );
      for (const target of targets) {
        if (!this.open) break;
        await this.#runLlmProposalForRow(target.consumer.consumerKey);
      }
    } finally {
      this.runningQueue = false;
    }
  }

  async #commit(): Promise<void> {
    if (!this.previousSeed || !this.updatedSeed || this.committing) return;
    this.committing = true;
    this.globalError = '';
    try {
      const rowResults: PropagationRowResult[] = this.rows.map((row) => {
        if (!row.selectedForUpdate) {
          if (
            row.status === 'deferred_stale' ||
            (row.consumer.requiresLlmMerge &&
              !this.#isOllamaOnline() &&
              row.offlineAction === 'defer')
          ) {
            return { consumer: row.consumer, decision: 'deferred_stale' };
          }
          return { consumer: row.consumer, decision: 'discarded_to_fork' };
        }
        if (row.consumer.requiresLlmMerge) {
          if (row.status === 'accepted' && row.mergedDraft) {
            const finalDraft =
              row.includeBboxSuggestions && row.suggestedBboxAdjustments?.length
                ? applySuggestedBboxAdjustmentsToDraft(
                    row.mergedDraft,
                    row.suggestedBboxAdjustments,
                  )
                : row.mergedDraft;
            return {
              consumer: row.consumer,
              decision: 'accepted',
              nextDraft: finalDraft,
              nextAbstractMeta: projectDraftMergeToAbstractMeta(
                row.consumer.session?.abstractMeta,
                finalDraft,
              ),
            };
          }
          return { consumer: row.consumer, decision: 'discarded_to_fork' };
        }
        const reapplied = reapplyDeterministicSeedToDraft(
          row.consumer.draft,
          this.updatedSeed!,
          row.consumer.ledgerEntry?.targetElementId,
        );
        if (!reapplied.updated) {
          return { consumer: row.consumer, decision: 'discarded_to_fork' };
        }
        return {
          consumer: row.consumer,
          decision: 'accepted',
          nextDraft: reapplied.draft,
        };
      });

      const res = await commitPropagationPlan({
        previousSeed: this.previousSeed,
        updatedSeed: this.updatedSeed,
        rowResults,
      });

      if (res.staleConflictArtboardKeys.length > 0) {
        const conflictSet = new Set(res.staleConflictArtboardKeys);
        this.rows = this.rows.map((r) => {
          const abKey =
            r.consumer.canvasId && r.consumer.artboardId
              ? `${r.consumer.canvasId}~${r.consumer.artboardId}`
              : '';
          return abKey && conflictSet.has(abKey)
            ? { ...r, status: 'stale_conflict', error: 'Artboard was edited in another tab.' }
            : r;
        });
        this.globalError = `${res.staleConflictArtboardKeys.length} artboard(s) changed in another tab and were skipped to avoid clobbering edits.`;
        return;
      }

      this.dispatchEvent(
        new CustomEvent('seed-propagation-complete', {
          detail: res,
          bubbles: true,
          composed: true,
        }),
      );
    } catch (err) {
      this.globalError = err instanceof Error ? err.message : 'Failed to commit propagation.';
    } finally {
      this.committing = false;
    }
  }

  #statusBadge(status: PropagationRowStatus): TemplateResult {
    switch (status) {
      case 'accepted':
        return html`<en-badge size="small" variant="success">Updated</en-badge>`;
      case 'discarded_to_fork':
        return html`<en-badge size="small" variant="neutral">Fork old version</en-badge>`;
      case 'deferred_stale':
        return html`<en-badge size="small" variant="warning">Deferred (stale)</en-badge>`;
      case 'proposing':
        return html`<en-badge size="small" variant="accent">Proposing…</en-badge>`;
      case 'preview_ready':
        return html`<en-badge size="small" variant="accent">Review diff</en-badge>`;
      case 'stale_conflict':
        return html`<en-badge size="small" variant="danger">Conflict</en-badge>`;
      case 'error':
        return html`<en-badge size="small" variant="danger">Merge failed</en-badge>`;
      default:
        return html`<en-badge size="small" variant="neutral">Pending</en-badge>`;
    }
  }

  protected override render(): TemplateResult {
    const prevPayload = this.previousSeed ? extractSeedMergePayload(this.previousSeed) : null;
    const nextPayload = this.updatedSeed ? extractSeedMergePayload(this.updatedSeed) : null;
    const online = this.#isOllamaOnline();
    const needsLlmPreviews = this.rows.some(
      (r) =>
        r.selectedForUpdate &&
        r.consumer.requiresLlmMerge &&
        (r.status === 'pending' || r.status === 'error'),
    );
    const hasUnreviewedPreviews = this.rows.some(
      (r) => r.selectedForUpdate && r.consumer.requiresLlmMerge && r.status === 'preview_ready',
    );
    const anyOfflineLlm = this.rows.some((r) => r.consumer.requiresLlmMerge) && !online;

    return html`
      <en-dialog
        label=${this.updatedSeed ? `Propagate update: ${this.updatedSeed.name}` : 'Propagate Seed Update'}
        ?open=${this.open}
        size="large"
        @en-change=${this.#handleDialogChange}
      >
        <div class="body">
          ${
            prevPayload && nextPayload
              ? html`
                  <div class="seed-diff">
                    <span class="old">${prevPayload.name}: ${prevPayload.descriptor}</span>
                    <span class="new">${nextPayload.name}: ${nextPayload.descriptor}</span>
                  </div>
                `
              : nothing
          }

          ${
            anyOfflineLlm
              ? html`
                  <en-alert variant="warning">
                    Local Ollama with qwen4:latest is offline. LLM re-apply is disabled; choose <strong>Defer re-apply</strong> (keeps linked until Ollama reconnects) or <strong>Fork now</strong> for each affected consumer.
                  </en-alert>
                `
              : nothing
          }

          ${
            this.globalError
              ? html`<en-alert variant="danger">${this.globalError}</en-alert>`
              : nothing
          }

          <div class="bulk-bar">
            <en-button size="small" variant="secondary" @click=${() => this.#setAll('all')}>
              All
            </en-button>
            <en-button size="small" variant="secondary" @click=${() => this.#setAll('none')}>
              None (fork all)
            </en-button>
            ${
              online && needsLlmPreviews
                ? html`
                    <en-button
                      size="small"
                      variant="accent"
                      ?disabled=${this.runningQueue}
                      @click=${() => void this.#generateLlmPreviews()}
                    >
                      ${this.runningQueue ? 'Generating previews…' : 'Preview LLM merges'}
                    </en-button>
                  `
                : nothing
            }
          </div>

          <div class="rows" role="list" aria-label="Mutable consumers using this seed">
            ${this.rows.map((row) => {
              const key = row.consumer.consumerKey;
              const llmBlocked = row.consumer.requiresLlmMerge && !online;
              const toggleHandler = (ev: Event): void => {
                observeAcceptedChange<HTMLElement & { checked: boolean }, boolean>(
                  ev,
                  (host) => Boolean(host.checked),
                  (checked) => {
                    this.#updateRow(key, {
                      selectedForUpdate: Boolean(checked),
                      status: checked ? 'pending' : 'discarded_to_fork',
                      mergedDraft: undefined,
                      diffs: [],
                      error: undefined,
                    });
                  },
                );
              };
              return html`
                <div class="row" role="listitem" data-consumer-key=${key}>
                  <div class="row-head">
                    <en-checkbox
                      ?checked=${row.selectedForUpdate}
                      ?disabled=${!row.consumer.canReapply || llmBlocked || this.runningQueue}
                      @en-change=${toggleHandler}
                    >
                      ${row.consumer.label}
                    </en-checkbox>
                    <div class="row-controls">
                      ${this.#statusBadge(row.status)}
                      ${
                        llmBlocked
                          ? html`
                              <en-button
                                size="small"
                                variant=${row.offlineAction === 'defer' ? 'primary' : 'secondary'}
                                @click=${() =>
                                  this.#updateRow(key, {
                                    offlineAction: 'defer',
                                    status: 'deferred_stale',
                                  })}
                              >
                                Defer re-apply
                              </en-button>
                              <en-button
                                size="small"
                                variant=${row.offlineAction === 'fork' ? 'primary' : 'secondary'}
                                @click=${() =>
                                  this.#updateRow(key, {
                                    offlineAction: 'fork',
                                    status: 'discarded_to_fork',
                                  })}
                              >
                                Fork now
                              </en-button>
                            `
                          : nothing
                      }
                    </div>
                  </div>

                  ${
                    row.consumer.cannotReapplyReason
                      ? html`<span class="row-note">${row.consumer.cannotReapplyReason}</span>`
                      : nothing
                  }
                  ${
                    row.error
                      ? html`
                          <en-alert variant="danger">${row.error}</en-alert>
                          <div class="row-controls">
                            <en-button
                              size="small"
                              variant="secondary"
                              @click=${() => void this.#runLlmProposalForRow(key)}
                            >
                              Retry
                            </en-button>
                            <en-button
                              size="small"
                              variant="secondary"
                              @click=${() =>
                                this.#updateRow(key, {
                                  selectedForUpdate: false,
                                  status: 'discarded_to_fork',
                                  error: undefined,
                                })}
                            >
                              Fork instead
                            </en-button>
                          </div>
                        `
                      : nothing
                  }
                  ${
                    row.status === 'preview_ready'
                      ? html`
                          <div class="diff-box">
                            ${
                              row.diffs.length === 0
                                ? html`<span>No field changes proposed.</span>`
                                : row.diffs.map(
                                    (d) => html`
                                      <div>
                                        <span class="diff-field">${d.field}:</span>
                                        <span class="old">${d.before}</span> →
                                        <span class="new">${d.after}</span>
                                      </div>
                                    `,
                                  )
                            }
                          </div>
                          ${
                            row.suggestedBboxAdjustments && row.suggestedBboxAdjustments.length > 0
                              ? html`
                                  <en-checkbox
                                    .checked=${Boolean(row.includeBboxSuggestions)}
                                    @en-change=${(event: Event) =>
                                      observeAcceptedChange<
                                        HTMLElement & { checked: boolean },
                                        boolean
                                      >(
                                        event,
                                        (host) => Boolean(host.checked),
                                        (checked) =>
                                          this.#updateRow(key, {
                                            includeBboxSuggestions: Boolean(checked),
                                          }),
                                      )}
                                  >
                                    Adjust ${row.suggestedBboxAdjustments.length} element framing box${row.suggestedBboxAdjustments.length === 1 ? '' : 'es'} (includes text boxes; text copy stays verbatim)
                                  </en-checkbox>
                                `
                              : this.updatedSeed?.kind === 'composition'
                                ? html`<span class="row-note">Framing boxes kept locked — no box shifts suggested.</span>`
                                : nothing
                          }
                          <div class="row-controls">
                            <en-button
                              size="small"
                              variant="primary"
                              @click=${() => this.#updateRow(key, { status: 'accepted' })}
                            >
                              Accept
                            </en-button>
                            <en-button
                              size="small"
                              variant="secondary"
                              @click=${() =>
                                this.#updateRow(key, {
                                  selectedForUpdate: false,
                                  status: 'discarded_to_fork',
                                  mergedDraft: undefined,
                                  diffs: [],
                                })}
                            >
                              Discard (fork old)
                            </en-button>
                          </div>
                        `
                      : nothing
                  }
                </div>
              `;
            })}
          </div>
        </div>

        <div slot="footer" class="footer-actions">
          <en-button size="small" variant="secondary" @click=${() => this.#cancel()}>
            Cancel
          </en-button>
          <en-button
            size="small"
            variant="primary"
            ?disabled=${this.committing || this.runningQueue || needsLlmPreviews || hasUnreviewedPreviews}
            @click=${() => void this.#commit()}
          >
            ${this.committing ? 'Saving…' : 'Apply & Save'}
          </en-button>
        </div>
      </en-dialog>
    `;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('ideogram-seed-propagation-dialog')
) {
  customElements.define('ideogram-seed-propagation-dialog', IdeogramSeedPropagationDialog);
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-seed-propagation-dialog': IdeogramSeedPropagationDialog;
  }
}
