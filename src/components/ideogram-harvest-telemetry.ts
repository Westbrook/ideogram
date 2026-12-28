/**
 * Two-tier request-granularity telemetry component for `/harvest`.
 *
 * - Tier 1: single-line status strip reusing `formatVisionQueueHeadline` from
 *   `ideogram-evals-harvest-panel.ts` with Pause/Resume, Cancel, and Details toggle.
 * - Tier 2: expandable `<en-drawer>` showing active/recent jobs with plain-English task
 *   labels, secondary model ID, image count, split-reason badge, wait vs. inference ms,
 *   Cancel, and client-backed Retry.
 */
import { tableStyles } from '@en-reve/styles/table.js';
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import type {
  HarvestJobRecord,
  VisionBatchSplitReason,
  VisionQueueSnapshot,
  VisionStatusResponse,
} from '../schema/harvest-types.js';
import { formatVisionQueueHeadline } from './ideogram-evals-harvest-panel.js';

function formatSplitReason(reason: VisionBatchSplitReason | undefined): string {
  switch (reason) {
    case 'batch_limit':
      return 'Batch limit';
    case 'added_during_run':
      return 'Added during run';
    case 'model_switch':
      return 'Model switch';
    case 'retry_bisect':
      return 'Retry bisect';
    default:
      return 'Initial';
  }
}

function formatTaskLabel(op: HarvestJobRecord['operation']): string {
  if (op === 'extract') return 'Extracting scene & elements';
  if (op === 'compare') return 'Comparing Collection';
  return 'Verifying entity with d1-omni';
}

export class IdeogramHarvestTelemetry extends LitElement {
  static override properties = {
    queueSnapshot: { attribute: false },
    visionStatus: { attribute: false },
    jobs: { attribute: false },
    open: { type: Boolean },
  };

  declare queueSnapshot: VisionQueueSnapshot | null;
  declare visionStatus: VisionStatusResponse | null;
  declare jobs: readonly HarvestJobRecord[];
  declare open: boolean;

  constructor() {
    super();
    this.queueSnapshot = null;
    this.visionStatus = null;
    this.jobs = [];
    this.open = false;
  }

  static override styles = [
    tableStyles,
    css`
      :host {
        display: block;
        font-family: var(--en-font-ui-family, system-ui, sans-serif);
      }

      .strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0.4rem 0.75rem;
        border-top: 1px solid var(--en-color-line, #cbd5e1);
        background: var(--en-color-surface-raised, #fff);
        font-size: 0.78rem;
        color: var(--en-color-text, #0f172a);
      }

      .strip-status {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        min-width: 0;
      }

      .strip-actions {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
      }

      .muted {
        color: var(--en-color-text-muted, #64748b);
      }

      .drawer-body {
        padding: 0.75rem;
      }

      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
        border: 0;
      }

      .model-sub {
        display: block;
        font-size: 0.68rem;
        color: var(--en-color-text-muted, #64748b);
        font-family: var(--en-font-code-family, ui-monospace, monospace);
      }
    `,
  ];

  protected override render(): TemplateResult {
    const headline = formatVisionQueueHeadline({
      queueSnapshot: this.queueSnapshot,
      visionStatus: this.visionStatus,
    });
    const completedCount = this.jobs.filter((j) => j.phase === 'completed').length;
    const totalCount = this.jobs.length;
    const isPaused = Boolean(this.queueSnapshot?.paused);
    const asyncSupported = this.visionStatus?.asyncQueueSupported !== false;
    const runningJob = this.queueSnapshot?.running ?? null;

    return html`
      <section class="strip" aria-live="polite" aria-label="Harvest queue telemetry">
        <div class="strip-status">
          <strong>${headline}</strong>
          ${
            totalCount > 0
              ? html`<span class="muted">· ${completedCount}/${totalCount} completed</span>`
              : nothing
          }
          ${runningJob ? html`<span class="muted">· ${runningJob.modelId}</span>` : nothing}
        </div>
        <div class="strip-actions">
          ${
            asyncSupported
              ? html`
                <en-button
                  size="small"
                  variant="ghost"
                  data-telemetry-toggle-pause
                  @click=${() =>
                    this.dispatchEvent(
                      new CustomEvent('harvest-queue-toggle-pause', {
                        detail: { paused: !isPaused },
                        bubbles: true,
                        composed: true,
                      }),
                    )}
                >
                  ${isPaused ? 'Resume' : 'Pause'}
                </en-button>
              `
              : nothing
          }
          ${
            runningJob
              ? html`
                <en-button
                  size="small"
                  variant="ghost"
                  @click=${() =>
                    this.dispatchEvent(
                      new CustomEvent('harvest-queue-cancel', {
                        detail: { jobId: runningJob.jobId },
                        bubbles: true,
                        composed: true,
                      }),
                    )}
                >
                  Cancel
                </en-button>
              `
              : nothing
          }
          <en-button
            size="small"
            variant="secondary"
            data-telemetry-details
            @click=${() => {
              this.open = !this.open;
            }}
          >
            ${this.open ? 'Hide Activity' : 'Activity'}
          </en-button>
        </div>
      </section>

      <en-drawer
        ?open=${this.open}
        placement="end"
        label="Harvest Queue Activity"
        style="--en-overlay-max-inline-size: min(52rem, 96vw);"
        @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
          if (e.detail?.proposed === false) {
            this.open = false;
          }
        }}
      >
        <div class="drawer-body">
          ${
            this.jobs.length === 0
              ? html`<p class="muted">No extraction or comparison jobs yet.</p>`
              : html`
                <en-table label="Harvest queue jobs" size="small" sticky="header">
                  <table>
                    <caption class="sr-only">Harvest extraction and comparison jobs</caption>
                    <thead>
                      <tr>
                        <th scope="col">Task</th>
                        <th scope="col">Images</th>
                        <th scope="col">Split reason</th>
                        <th scope="col">Status</th>
                        <th scope="col">Wait / Run</th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${this.jobs.slice(0, 80).map(
                        (job) => html`
                          <tr>
                            <td>
                              ${formatTaskLabel(job.operation)}
                              <span class="model-sub">${job.modelId}</span>
                            </td>
                            <td>${job.contentHashes.length}</td>
                            <td>
                              <en-badge size="small" variant="neutral">
                                ${formatSplitReason(job.batchReason)}
                              </en-badge>
                            </td>
                            <td>
                              <en-badge
                                size="small"
                                variant=${
                                  job.phase === 'completed'
                                    ? 'success'
                                    : job.phase === 'failed'
                                      ? 'danger'
                                      : 'accent'
                                }
                              >
                                ${job.phase}
                              </en-badge>
                              ${
                                job.errorMessage
                                  ? html`<span class="model-sub">${job.errorMessage}</span>`
                                  : nothing
                              }
                            </td>
                            <td>
                              ${Math.round((job.queueWaitMs ?? 0) / 1000)}s /
                              ${(job.elapsedMs / 1000).toFixed(1)}s
                            </td>
                            <td>
                              ${
                                job.phase === 'queued' ||
                                job.phase === 'loading_weights' ||
                                job.phase === 'generating_tokens'
                                  ? html`
                                    <en-button
                                      size="small"
                                      variant="ghost"
                                      @click=${() =>
                                        this.dispatchEvent(
                                          new CustomEvent('harvest-queue-cancel', {
                                            detail: { jobId: job.jobId },
                                            bubbles: true,
                                            composed: true,
                                          }),
                                        )}
                                    >
                                      Cancel
                                    </en-button>
                                  `
                                  : job.phase === 'failed' || job.phase === 'cancelled'
                                    ? html`
                                      <en-button
                                        size="small"
                                        variant="secondary"
                                        @click=${() =>
                                          this.dispatchEvent(
                                            new CustomEvent('harvest-queue-retry', {
                                              detail: { job },
                                              bubbles: true,
                                              composed: true,
                                            }),
                                          )}
                                      >
                                        Retry
                                      </en-button>
                                    `
                                    : nothing
                              }
                            </td>
                          </tr>
                        `,
                      )}
                    </tbody>
                  </table>
                </en-table>
              `
          }
        </div>
      </en-drawer>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-harvest-telemetry': IdeogramHarvestTelemetry;
  }
}
