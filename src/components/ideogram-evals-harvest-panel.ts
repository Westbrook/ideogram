/**
 * Extracted SSR-safe Lit templates for the `/evals` `harvest-extraction` workbench UI:
 * - `aria-live="polite"` live `/api/vision/queue` status strip with Cancel control
 * - Fixture manifest readiness banner with drag-and-drop `SHA-256` local image binding
 * - Non-percentage diagnostic comparison table
 * - Trial Inspect `<en-drawer>` panels: thumbnail-scoped bbox SVG wireframes,
 *   Stage 0 vs. VLM `<ideogram-color-strip>` diffs, and 6-field sidecar tag diffs
 */
import { html, nothing, svg, type TemplateResult } from 'lit';
import type {
  HarvestFixturesApiResponse,
  HarvestGroundTruthBox,
  SidecarExtractionMetadata,
  VisionQueueSnapshot,
  VisionStatusResponse,
} from '../schema/harvest-types.js';
import type { EvalTrialRecord } from '../state/eval-metrics.js';

export function renderVisionQueueStrip(params: {
  readonly queueSnapshot: VisionQueueSnapshot | null;
  readonly visionStatus: VisionStatusResponse | null;
  readonly onCancelJob: (jobId: string) => void;
  readonly onRefresh: () => void;
}): TemplateResult {
  const { queueSnapshot, visionStatus, onCancelJob, onRefresh } = params;
  const running = queueSnapshot?.running ?? null;
  const pendingCount = queueSnapshot?.pending.length ?? 0;
  const ollamaLoaded = queueSnapshot?.daemonVram.ollamaModels ?? [];
  const comfyRunning = queueSnapshot?.daemonVram.comfyRunningCount ?? 0;
  const comfyPending = queueSnapshot?.daemonVram.comfyPendingCount ?? 0;
  const installedCount =
    visionStatus?.capabilities.filter((cap) => cap.installed && cap.supportsVision).length ?? 0;

  return html`
    <section
      class="vision-queue-strip"
      aria-live="polite"
      aria-label="Local vision queue status"
      style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0.75rem;padding:0.65rem 0.9rem;border:1px solid var(--en-color-border, #2e3340);border-radius:10px;background:var(--en-color-surface-subtle, rgba(255,255,255,0.03));font-size:0.84rem;"
    >
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.75rem;">
        <strong>Vision Queue</strong>
        <span>${installedCount} vision model(s) ready</span>
        ${
          running
            ? html`
                <span>
                  Running <strong>${running.modelId}</strong> · ${running.phase} ·
                  ${running.tokensGenerated} tok · ${pendingCount} pending
                </span>
              `
            : html`<span>Idle · ${pendingCount} pending</span>`
        }
        ${
          ollamaLoaded.length > 0
            ? html`<span>Ollama VRAM: ${ollamaLoaded.map((m) => m.model).join(', ')}</span>`
            : nothing
        }
        ${
          comfyRunning > 0 || comfyPending > 0
            ? html`<span>ComfyUI Queue: ${comfyRunning} running / ${comfyPending} pending</span>`
            : nothing
        }
      </div>
      <div style="display:flex;align-items:center;gap:0.5rem;">
        ${
          running
            ? html`
                <en-button
                  id="evals-cancel-vision-job-btn"
                  size="small"
                  variant="secondary"
                  @click=${() => onCancelJob(running.jobId)}
                >
                  Cancel Job
                </en-button>
              `
            : nothing
        }
        <en-button
          id="evals-refresh-vision-queue-btn"
          size="small"
          variant="ghost"
          @click=${onRefresh}
        >
          Refresh
        </en-button>
      </div>
    </section>
  `;
}

export function renderHarvestFixturesBanner(params: {
  readonly fixturesResponse: HarvestFixturesApiResponse | null;
  readonly matchedBlobCount: number;
  readonly onFilesDropped: (files: FileList | readonly File[]) => void;
}): TemplateResult {
  const { fixturesResponse, matchedBlobCount, onFilesDropped } = params;
  const fixtures = fixturesResponse?.fixtures ?? [];
  const onDiskCount = fixtures.filter((f) => f.availableOnDisk).length;

  return html`
    <section
      class="harvest-fixtures-banner"
      aria-label="Harvest benchmark fixtures"
      @dragover=${(event: DragEvent) => {
        event.preventDefault();
      }}
      @drop=${(event: DragEvent) => {
        event.preventDefault();
        if (event.dataTransfer?.files?.length) {
          onFilesDropped(event.dataTransfer.files);
        }
      }}
      style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0.75rem;padding:0.75rem 0.9rem;border:1px dashed var(--en-color-border, #3f4656);border-radius:10px;background:var(--en-color-surface-subtle, rgba(255,255,255,0.02));font-size:0.84rem;"
    >
      <div>
        <strong>Harvest Fixtures:</strong>
        <span>
          ${fixtures.length} manifest entries · ${onDiskCount} on disk ·
          ${matchedBlobCount} matched by SHA-256 in browser
        </span>
        <div style="opacity:0.78;margin-top:0.2rem;">
          Drop local PNG/JPEG/WebP/AVIF/GIF/BMP images here to bind them strictly by SHA-256.
        </div>
      </div>
      <label
        style="display:inline-flex;align-items:center;gap:0.4rem;cursor:pointer;padding:0.35rem 0.7rem;border-radius:6px;border:1px solid var(--en-color-border, #3f4656);font-weight:500;"
      >
        Attach Images
        <input
          id="evals-harvest-fixture-file-input"
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/avif,image/gif,image/bmp"
          style="position:absolute;inline-size:1px;block-size:1px;opacity:0;pointer-events:none;"
          @change=${(event: Event) => {
            const input = event.target as HTMLInputElement;
            if (input.files?.length) {
              onFilesDropped(input.files);
              input.value = '';
            }
          }}
        />
      </label>
    </section>
  `;
}

export function renderHarvestDiagnosticsTable(trials: readonly EvalTrialRecord[]): TemplateResult {
  const harvestTrials = trials.filter((t) => t.harvestAudit);
  if (harvestTrials.length === 0) return html`${nothing}`;

  return html`
    <section aria-label="Harvest extraction diagnostics" style="overflow-x:auto;">
      <table style="inline-size:100%;border-collapse:collapse;font-size:0.82rem;">
        <thead>
          <tr style="text-align:left;border-bottom:1px solid var(--en-color-border, #2e3340);">
            <th style="padding:0.45rem 0.5rem;">Case / Model</th>
            <th style="padding:0.45rem 0.5rem;">Kind</th>
            <th style="padding:0.45rem 0.5rem;">OKLab ΔE</th>
            <th style="padding:0.45rem 0.5rem;">Halluc.</th>
            <th style="padding:0.45rem 0.5rem;">Bisects</th>
            <th style="padding:0.45rem 0.5rem;">Stage 0 Recall</th>
            <th style="padding:0.45rem 0.5rem;">Load / Warm ms</th>
          </tr>
        </thead>
        <tbody>
          ${harvestTrials.map((trial) => {
            const a = trial.harvestAudit!;
            return html`
              <tr style="border-bottom:1px solid var(--en-color-border, rgba(255,255,255,0.08));">
                <td style="padding:0.45rem 0.5rem;">
                  ${trial.caseId} · <strong>${trial.modelId ?? trial.strategyId}</strong>
                </td>
                <td style="padding:0.45rem 0.5rem;">${a.outputKind}</td>
                <td style="padding:0.45rem 0.5rem;">
                  ${a.globalPaletteDeltaE !== null ? a.globalPaletteDeltaE.toFixed(4) : '—'}
                </td>
                <td style="padding:0.45rem 0.5rem;">${a.hallucinatedElementCount}</td>
                <td style="padding:0.45rem 0.5rem;">${a.bisectCount}</td>
                <td style="padding:0.45rem 0.5rem;">
                  ${a.stage0Recall !== null ? `${(a.stage0Recall * 100).toFixed(0)}%` : '—'}
                </td>
                <td style="padding:0.45rem 0.5rem;">
                  ${a.loadDurationMs !== null ? `${a.loadDurationMs} ms` : '—'} /
                  ${a.inferenceDurationMs} ms
                </td>
              </tr>
            `;
          })}
        </tbody>
      </table>
    </section>
  `;
}

function renderBBoxSvgOverlay(
  boxes: readonly HarvestGroundTruthBox[],
  stroke: string,
  dashed: boolean,
): readonly TemplateResult[] {
  return boxes.map((b) => {
    const [y0, x0, y1, x1] = b.bbox;
    return svg`
      <rect
        x=${x0}
        y=${y0}
        width=${Math.max(1, x1 - x0)}
        height=${Math.max(1, y1 - y0)}
        fill="none"
        stroke=${stroke}
        stroke-width="6"
        stroke-dasharray=${dashed ? '18 10' : ''}
      >
        <title>${b.type}: ${b.text ?? b.desc}</title>
      </rect>
    `;
  });
}

function renderSidecarRow(
  label: string,
  fieldKey: 'characters' | 'costumes' | 'locations' | 'timeOfDay' | 'season' | 'composition',
  pred: readonly string[] | string | null | undefined,
  gt: readonly string[] | string | null | undefined,
  semanticMatches:
    | readonly import('../schema/harvest-types.js').SidecarSemanticPairOutcome[]
    | undefined,
): TemplateResult {
  const fmt = (val: readonly string[] | string | null | undefined): string => {
    if (!val) return '—';
    if (typeof val === 'string') return val;
    return val.length > 0 ? val.join(', ') : '—';
  };
  const fieldMatches = (semanticMatches ?? []).filter((m) => m.field === fieldKey);
  const yesMatches = fieldMatches.filter((m) => m.equivalent === true);
  let verdictLabel = '—';
  if (yesMatches.length > 0) {
    const topConf = yesMatches[0]?.confidence;
    verdictLabel =
      typeof topConf === 'number' ? `≈ Match (${Math.round(topConf * 100)}%)` : '≈ Match';
  } else if (fieldMatches.length > 0) {
    const hasError = fieldMatches.some((m) => m.equivalent === null);
    verdictLabel = hasError ? 'Error' : 'No';
  }
  return html`
    <tr style="border-bottom:1px solid var(--en-color-border, rgba(255,255,255,0.08));">
      <th style="text-align:left;padding:0.3rem 0.45rem;font-weight:600;">${label}</th>
      <td style="padding:0.3rem 0.45rem;">${fmt(pred)}</td>
      <td style="padding:0.3rem 0.45rem;">${fmt(gt)}</td>
      <td style="padding:0.3rem 0.45rem;opacity:0.85;">${verdictLabel}</td>
    </tr>
  `;
}

/**
 * Renders predicted-vs-ground-truth SVG bbox wireframes scoped strictly to the thumbnail wrapper
 * (never slotted inside `<ideogram-expandable-image>`'s `<dialog>` lightbox), paired with
 * `<ideogram-color-strip>` palette diffs and 6-field sidecar tag diffs.
 */
export interface HarvestTrialPreviewOptions {
  readonly fixtureImageUrl?: string | null;
  readonly aspectRatio?: string | null;
}

export function renderHarvestTrialInspectSection(
  trial: EvalTrialRecord,
  options?: HarvestTrialPreviewOptions,
): TemplateResult {
  const audit = trial.harvestAudit;
  if (!audit) return html`${nothing}`;

  const predSidecar: Omit<SidecarExtractionMetadata, 'elements'> | null = audit.predictedSidecar;
  const gtSidecar: Omit<SidecarExtractionMetadata, 'elements'> | null = audit.groundTruthSidecar;
  const previewImageUrl = options?.fixtureImageUrl || trial.imageUrl || '';
  const stageAspectRatio = options?.aspectRatio || '4 / 3';

  return html`
    <div class="harvest-inspect-section" style="display:grid;gap:0.9rem;margin-top:0.75rem;">
      <div style="font-size:0.84rem;opacity:0.85;">
        Fixture: <strong>${audit.fixtureId}</strong> · Output: <code>${audit.outputKind}</code> ·
        Active rubric weight: <strong>${audit.activeWeightSum}</strong>
      </div>

      ${
        previewImageUrl || audit.predictedBoxes.length > 0 || audit.groundTruthBoxes.length > 0
          ? html`
              <div
                class="inspect-bbox-stage"
                style=${`position:relative;inline-size:100%;max-inline-size:520px;aspect-ratio:${stageAspectRatio};border-radius:8px;overflow:hidden;border:1px solid var(--en-color-border, #2e3340);background:#111318;--ideogram-expandable-fit:fill;`}
              >
                ${
                  previewImageUrl
                    ? html`
                        <ideogram-expandable-image
                          src=${previewImageUrl}
                          alt=${`Source image for ${audit.fixtureId}`}
                        ></ideogram-expandable-image>
                      `
                    : nothing
                }
                <svg
                  viewBox="0 0 1000 1000"
                  preserveAspectRatio="none"
                  aria-label="Predicted versus ground-truth bounding box overlay"
                  style="position:absolute;inset:0;inline-size:100%;block-size:100%;pointer-events:none;z-index:2;"
                >
                  ${renderBBoxSvgOverlay(audit.groundTruthBoxes, '#22c55e', true)}
                  ${renderBBoxSvgOverlay(audit.predictedBoxes, '#38bdf8', false)}
                </svg>
              </div>
              <div style="font-size:0.76rem;opacity:0.8;">
                Solid cyan: predicted (${audit.predictedBoxes.length}) · Dashed green: ground truth (${audit.groundTruthBoxes.length})
                ${previewImageUrl ? '' : ' · Source image unavailable locally'}
              </div>
            `
          : nothing
      }

      ${
        audit.stage0Palette.length > 0 ||
        audit.predictedPalette.length > 0 ||
        audit.groundTruthPalette.length > 0
          ? html`
              <div style="display:grid;gap:0.45rem;">
                <div>
                  <div style="font-size:0.76rem;margin-bottom:0.2rem;">Stage 0 OKLab Palette</div>
                  <ideogram-color-strip
                    size="medium"
                    label="Stage 0 extracted palette"
                    .colors=${audit.stage0Palette}
                  ></ideogram-color-strip>
                </div>
                <div>
                  <div style="font-size:0.76rem;margin-bottom:0.2rem;">Model Predicted Palette</div>
                  <ideogram-color-strip
                    size="medium"
                    label="Model predicted palette"
                    .colors=${audit.predictedPalette}
                  ></ideogram-color-strip>
                </div>
                <div>
                  <div style="font-size:0.76rem;margin-bottom:0.2rem;">Ground-Truth Palette</div>
                  <ideogram-color-strip
                    size="medium"
                    label="Ground-truth palette"
                    .colors=${audit.groundTruthPalette}
                  ></ideogram-color-strip>
                </div>
              </div>
            `
          : nothing
      }

      ${
        predSidecar || gtSidecar
          ? html`
              ${
                typeof audit.semanticSidecarTagF1 === 'number'
                  ? html`
                      <div style="font-size:0.78rem;opacity:0.9;">
                        Exact Sidecar F1: <strong>${audit.sidecarTagF1 !== null ? audit.sidecarTagF1.toFixed(2) : '—'}</strong> ·
                        System 1 Semantic F1${audit.sidecarSemanticModelId ? ` (${audit.sidecarSemanticModelId})` : ''}:
                        <strong>${audit.semanticSidecarTagF1.toFixed(2)}</strong>
                      </div>
                    `
                  : nothing
              }
              <table style="inline-size:100%;border-collapse:collapse;font-size:0.8rem;">
                <thead>
                  <tr style="border-bottom:1px solid var(--en-color-border, #2e3340);text-align:left;">
                    <th style="padding:0.3rem 0.45rem;">Field</th>
                    <th style="padding:0.3rem 0.45rem;">Predicted</th>
                    <th style="padding:0.3rem 0.45rem;">Ground Truth</th>
                    <th style="padding:0.3rem 0.45rem;">System 1</th>
                  </tr>
                </thead>
                <tbody>
                  ${renderSidecarRow('Characters', 'characters', predSidecar?.characters, gtSidecar?.characters, audit.sidecarSemanticMatches)}
                  ${renderSidecarRow('Costumes', 'costumes', predSidecar?.costumes, gtSidecar?.costumes, audit.sidecarSemanticMatches)}
                  ${renderSidecarRow('Locations', 'locations', predSidecar?.locations, gtSidecar?.locations, audit.sidecarSemanticMatches)}
                  ${renderSidecarRow('Time of Day', 'timeOfDay', predSidecar?.timeOfDay, gtSidecar?.timeOfDay, audit.sidecarSemanticMatches)}
                  ${renderSidecarRow('Season', 'season', predSidecar?.season, gtSidecar?.season, audit.sidecarSemanticMatches)}
                  ${renderSidecarRow('Composition', 'composition', predSidecar?.composition, gtSidecar?.composition, audit.sidecarSemanticMatches)}
                </tbody>
              </table>
            `
          : nothing
      }
    </div>
  `;
}
