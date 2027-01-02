/**
 * Reusable Lit + En Reve queue monitor strip for `/evals`.
 *
 * Displays:
 * - Client Phase 1 input packaging/uploading progress ("keep this tab open" + Abort Upload)
 * - Active & queued server FIFO jobs ("safe to close tab", wave label, GPU yield state)
 * - Per-job Inspect, Pause / Resume, and Cancel controls
 * - Follow live run toggle
 */
import { css, html, LitElement, nothing } from 'lit';
import type {
  ClientSubmissionPhase,
  EvalGpuState,
  QueueJobSummary,
} from '../evals/eval-queue-types.js';

export function formatQueueGpuStateLabel(
  state: EvalGpuState,
  routeTags: readonly string[],
): string | null {
  if (state === 'yielding_to_interactive') {
    return routeTags.length > 0
      ? `Waiting for GPU — active ${routeTags.join(', ')}`
      : 'Waiting for GPU — active studio request';
  }
  if (state === 'yielding_to_comfy') {
    return 'Waiting for GPU — external ComfyUI queue';
  }
  if (state === 'waiting_for_vision_queue') {
    return 'Waiting for in-flight /harvest vision job';
  }
  if (state === 'handoff') {
    return 'Swapping GPU models';
  }
  return null;
}

export class IdeogramEvalsQueueStrip extends LitElement {
  static override properties = {
    jobs: { type: Array },
    gpuState: { type: String },
    activeRouteTags: { type: Array },
    submissionPhase: { type: String },
    submissionMessage: { type: String },
    submissionProgress: { type: Number },
    followLiveRun: { type: Boolean },
    inspectingRunId: { type: String },
  };

  static override styles = css`
    :host {
      display: block;
    }

    .queue-strip {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }

    .queue-strip-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      flex-wrap: wrap;
      padding: 0.625rem 0.75rem;
      border-radius: 0.5rem;
      border: 1px solid var(--en-color-border-subtle, rgba(148, 163, 184, 0.25));
      background: var(--en-color-surface-raised, rgba(15, 23, 42, 0.04));
    }

    .queue-strip-meta {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-wrap: wrap;
      min-width: 0;
    }

    .queue-strip-title {
      font-size: 0.875rem;
      font-weight: 600;
    }

    .queue-strip-detail {
      font-size: 0.8125rem;
      color: var(--en-color-text-muted, #64748b);
    }

    .queue-strip-actions {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-wrap: wrap;
    }

    .queue-strip-progress {
      min-width: 10rem;
      flex: 1 1 12rem;
    }
  `;

  declare jobs: readonly QueueJobSummary[];
  declare gpuState: EvalGpuState;
  declare activeRouteTags: readonly string[];
  declare submissionPhase: ClientSubmissionPhase;
  declare submissionMessage: string;
  declare submissionProgress: number;
  declare followLiveRun: boolean;
  declare inspectingRunId: string;

  constructor() {
    super();
    this.jobs = [];
    this.gpuState = 'idle';
    this.activeRouteTags = [];
    this.submissionPhase = 'idle';
    this.submissionMessage = '';
    this.submissionProgress = 0;
    this.followLiveRun = true;
    this.inspectingRunId = '';
  }

  #emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  override render() {
    const activeJobs = this.jobs.filter(
      (j) => j.status === 'queued' || j.status === 'running' || j.status === 'paused',
    );
    const hasUpload = this.submissionPhase !== 'idle';
    if (!hasUpload && activeJobs.length === 0) {
      return nothing;
    }

    const gpuWaitText = formatQueueGpuStateLabel(this.gpuState, this.activeRouteTags);

    return html`
      <section class="queue-strip" aria-label="Background evaluation queue">
        ${
          hasUpload
            ? html`
              <div class="queue-strip-row queue-strip-upload" role="status" aria-live="polite">
                <div class="queue-strip-meta">
                  <en-badge variant="warning">Uploading</en-badge>
                  <span class="queue-strip-title">
                    ${this.submissionMessage || 'Preparing & uploading inputs — keep this tab open'}
                  </span>
                </div>
                <div class="queue-strip-progress">
                  <en-progress-bar
                    label="Input upload progress"
                    .value=${Math.max(0, Math.min(100, this.submissionProgress))}
                  ></en-progress-bar>
                </div>
                <div class="queue-strip-actions">
                  <en-button
                    size="small"
                    variant="secondary"
                    @click=${() => this.#emit('eval-abort-upload')}
                  >
                    Abort Upload
                  </en-button>
                </div>
              </div>
            `
            : nothing
        }
        ${activeJobs.map((job, idx) => {
          const isRunning = job.status === 'running';
          const isPaused = job.status === 'paused';
          const isInspecting = this.inspectingRunId === job.runId;
          const badgeVariant = isRunning ? 'accent' : isPaused ? 'warning' : 'neutral';
          const statusBanner = isRunning
            ? 'Running on server — safe to close tab'
            : isPaused
              ? 'Paused on server (GPU lease released)'
              : `Queued on server (#${idx + 1} in FIFO queue) — safe to close tab`;
          const pct =
            job.totalWaves > 0
              ? Math.round(((job.currentWaveIndex + (isRunning ? 0.5 : 0)) / job.totalWaves) * 100)
              : 0;

          return html`
            <div class="queue-strip-row" data-job-id=${job.jobId} data-run-id=${job.runId}>
              <div class="queue-strip-meta">
                <en-badge variant=${badgeVariant}>${job.status}</en-badge>
                <span class="queue-strip-title">${statusBanner}</span>
                <span class="queue-strip-detail">
                  ${job.waveLabel}${job.completedSteps > 0 ? ` · ${job.completedSteps} step(s)` : ''}
                </span>
                ${
                  isRunning && gpuWaitText
                    ? html`<en-badge variant="warning">${gpuWaitText}</en-badge>`
                    : nothing
                }
              </div>
              <div class="queue-strip-progress">
                <en-progress-bar
                  label="Queue job wave progress"
                  .value=${Math.max(0, Math.min(100, pct))}
                ></en-progress-bar>
              </div>
              <div class="queue-strip-actions">
                <en-button-group>
                  <en-button
                    size="small"
                    variant=${isInspecting ? 'primary' : 'secondary'}
                    @click=${() =>
                      this.#emit('eval-inspect-job', { jobId: job.jobId, runId: job.runId })}
                  >
                    Inspect
                  </en-button>
                  <en-button
                    size="small"
                    variant="secondary"
                    @click=${() =>
                      this.#emit(isPaused ? 'eval-resume-job' : 'eval-pause-job', {
                        jobId: job.jobId,
                      })}
                  >
                    ${isPaused ? 'Resume' : 'Pause'}
                  </en-button>
                  <en-button
                    size="small"
                    variant="danger"
                    @click=${() => this.#emit('eval-cancel-job', { jobId: job.jobId })}
                  >
                    Cancel
                  </en-button>
                </en-button-group>
              </div>
            </div>
          `;
        })}
        ${
          activeJobs.length > 0
            ? html`
              <div class="queue-strip-row">
                <en-switch
                  id="evals-follow-live-switch"
                  size="small"
                  label="Follow live run"
                  ?checked=${this.followLiveRun}
                  @en-change=${(event: CustomEvent<{ readonly proposed?: boolean }>) => {
                    if (
                      event.composedPath()[0] === event.currentTarget &&
                      typeof event.detail?.proposed === 'boolean'
                    ) {
                      this.#emit('eval-follow-live-change', {
                        checked: event.detail.proposed,
                      });
                    }
                  }}
                ></en-switch>
                <span class="queue-strip-detail">
                  ${
                    this.followLiveRun
                      ? 'Following active run — updates History Run automatically.'
                      : 'Paused on a historical run — switch on to jump back to live.'
                  }
                </span>
              </div>
            `
            : nothing
        }
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-evals-queue-strip': IdeogramEvalsQueueStrip;
  }
}
