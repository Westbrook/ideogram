/**
 * Extracted SSR-safe Lit templates for the `/evals` `harvest-extraction` workbench UI:
 * - `aria-live="polite"` live `/api/vision/queue` status strip with Cancel control
 * - Fixture manifest readiness banner with drag-and-drop `SHA-256` local image binding
 * - Per-model rollup tables (single grounding, batch compare, d1-omni presence probe)
 * - Trial Inspect panels: numbered ground-truth/predicted bbox overlays with a box table,
 *   scored palettes, identity and caption-fidelity evidence, sidecar tag pairing, batch link
 *   (with kind mismatches) and presence-probe evidence
 */
import { html, nothing, svg, type TemplateResult } from 'lit';
import type {
  HarvestFixturesApiResponse,
  VisionQueueSnapshot,
  VisionStatusResponse,
} from '../schema/harvest-types.js';
import type {
  EvalTrialRecord,
  HarvestBatchPairRecord,
  HarvestConfirmProbeRecord,
  HarvestExtractionAuditMetrics,
} from '../state/eval-metrics.js';
import {
  buildInspectorBoxModel,
  buildInspectorFidelityModel,
  buildInspectorSidecarPairing,
  type InspectorBox,
} from '../state/harvest-eval-inspector-model.js';
import { buildHarvestRollup, type HarvestRollupRow } from '../state/harvest-eval-rollup.js';

export function formatVisionQueuePausedLabel(
  pausedReason: VisionQueueSnapshot['pausedReason'],
): string | null {
  if (pausedReason === 'user') return 'Queue paused';
  if (pausedReason === 'yielding_to_generation') {
    return 'Yielding to active studio generation/LLM request';
  }
  if (pausedReason === 'comfy_busy') return 'Yielding to ComfyUI';
  return null;
}

export function formatVisionQueueHeadline(params: {
  readonly queueSnapshot: VisionQueueSnapshot | null;
  readonly visionStatus: VisionStatusResponse | null;
}): string {
  const { queueSnapshot, visionStatus } = params;
  if (visionStatus && !visionStatus.asyncQueueSupported) {
    return 'Local vision queue unavailable (hosted serverless mode)';
  }
  const pausedLabel = formatVisionQueuePausedLabel(queueSnapshot?.pausedReason ?? null);
  if (pausedLabel) return pausedLabel;
  const running = queueSnapshot?.running ?? null;
  const pendingCount = queueSnapshot?.pending.length ?? 0;
  if (running) {
    const taskLabel =
      running.operation === 'extract'
        ? 'Extracting scenes'
        : running.operation === 'compare'
          ? 'Comparing Collection'
          : 'Verifying candidates';
    return pendingCount > 0 ? `${taskLabel} · ${pendingCount} queued` : `${taskLabel}…`;
  }
  if (pendingCount > 0) return `Queued · ${pendingCount} pending`;
  return 'Idle';
}

export function renderVisionQueueStrip(params: {
  readonly queueSnapshot: VisionQueueSnapshot | null;
  readonly visionStatus: VisionStatusResponse | null;
  readonly evalQueueSupported?: boolean;
  readonly onCancelJob: (jobId: string) => void;
  readonly onRefresh: () => void;
}): TemplateResult {
  const { queueSnapshot, visionStatus, evalQueueSupported = true, onCancelJob, onRefresh } = params;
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
      style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0.75rem;padding:0.65rem 0.9rem;border:1px solid var(--en-color-line, #2e3340);border-radius:10px;background:var(--en-color-surface-subtle, rgba(255,255,255,0.03));font-size:0.84rem;"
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
                  ?disabled=${!evalQueueSupported}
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
  readonly evalQueueSupported?: boolean;
  readonly onFilesDropped: (files: FileList | readonly File[]) => void;
}): TemplateResult {
  const { fixturesResponse, matchedBlobCount, evalQueueSupported = true, onFilesDropped } = params;
  const fixtures = fixturesResponse?.fixtures ?? [];
  const onDiskCount = fixtures.filter((f) => f.availableOnDisk).length;

  return html`
    <section
      class="harvest-fixtures-banner"
      aria-label="Harvest benchmark fixtures"
      @dragover=${(event: DragEvent) => {
        if (!evalQueueSupported) return;
        event.preventDefault();
      }}
      @drop=${(event: DragEvent) => {
        if (!evalQueueSupported) return;
        event.preventDefault();
        if (event.dataTransfer?.files?.length) {
          onFilesDropped(event.dataTransfer.files);
        }
      }}
      style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0.75rem;padding:0.75rem 0.9rem;border:1px dashed var(--en-color-line, #3f4656);border-radius:10px;background:var(--en-color-surface-subtle, rgba(255,255,255,0.02));font-size:0.84rem;"
    >
      <div>
        <strong>Harvest Fixtures:</strong>
        <span>
          ${fixtures.length} manifest entries · ${onDiskCount} on disk ·
          ${matchedBlobCount} matched by SHA-256 in browser
        </span>
        <div style="opacity:0.78;margin-top:0.2rem;">
          ${
            evalQueueSupported
              ? 'Drop local PNG/JPEG/WebP/AVIF/GIF/BMP images here to bind them strictly by SHA-256.'
              : 'Read-only preview mode: attaching local fixture images requires the local Node server.'
          }
        </div>
      </div>
      <label
        style=${`display:inline-flex;align-items:center;gap:0.4rem;cursor:${evalQueueSupported ? 'pointer' : 'not-allowed'};opacity:${evalQueueSupported ? '1' : '0.55'};padding:0.35rem 0.7rem;border-radius:6px;border:1px solid var(--en-color-line, #3f4656);font-weight:500;`}
      >
        Attach Images
        <input
          id="evals-harvest-fixture-file-input"
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/avif,image/gif,image/bmp"
          ?disabled=${!evalQueueSupported}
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

const COLOR_MATCHED = '#22c55e';
const COLOR_MISSED = '#ef4444';
const COLOR_EXTRA = '#f59e0b';
const CELL = 'padding:0.3rem 0.45rem;';
const ROW_BORDER = 'border-bottom:1px solid var(--en-color-line, rgba(255,255,255,0.08));';
const HEAD_ROW = 'border-bottom:1px solid var(--en-color-line, #2e3340);text-align:left;';

function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function fmtPct(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${Math.round(value * 100)}%`;
}

function fmtNum(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined) return '—';
  return value.toFixed(digits);
}

function rollupTable(
  caption: string,
  columns: readonly { readonly label: string; readonly hint?: string }[],
  rows: readonly (readonly (string | number)[])[],
): TemplateResult {
  return html`
    <table style="inline-size:100%;border-collapse:collapse;font-size:0.82rem;">
      <caption style="text-align:left;font-weight:600;padding:0.2rem 0.5rem;">${caption}</caption>
      <thead>
        <tr style=${HEAD_ROW}>
          ${columns.map((c) => html`<th scope="col" title=${c.hint ?? ''} style="padding:0.35rem 0.5rem;">${c.label}</th>`)}
        </tr>
      </thead>
      <tbody>
        ${rows.map(
          (cells) => html`
            <tr style=${ROW_BORDER}>
              ${cells.map((cell) => html`<td style="padding:0.35rem 0.5rem;">${cell}</td>`)}
            </tr>
          `,
        )}
      </tbody>
    </table>
  `;
}

/**
 * Per-model rollup of a run: one small table per task so every column applies to every row.
 * Replaces the old per-trial diagnostics table (each trial's numbers live in its own Inspector card).
 */
export function renderHarvestRollupTable(trials: readonly EvalTrialRecord[]): TemplateResult {
  const rows = buildHarvestRollup(trials);
  if (rows.length === 0) return html`${nothing}`;
  const single = rows.filter((r) => r.task === 'single');
  const compare = rows.filter((r) => r.task === 'compare');
  const probe = rows.filter((r) => r.task === 'probe');
  const passCell = (r: HarvestRollupRow): string =>
    `${r.passed}/${r.trials}${r.errors > 0 ? ` (${r.errors} error)` : ''}`;
  const warmCell = (r: HarvestRollupRow): string => `${fmtMs(r.warmMsP50)} / ${fmtMs(r.warmMsP95)}`;

  return html`
    <section
      aria-label="Harvest per-model rollup"
      data-testid="evals-harvest-rollup"
      style="display:grid;gap:0.9rem;overflow-x:auto;"
    >
      ${
        single.length > 0
          ? rollupTable(
              'Single-image grounding',
              [
                { label: 'Model' },
                { label: 'Passed', hint: 'Trials at or above the pass score with all gates met.' },
                { label: 'Mean score' },
                {
                  label: 'Box recall',
                  hint: 'Fraction of required ground-truth boxes matched at IoU ≥ 0.5 (optional boxes are not counted).',
                },
                {
                  label: 'Box precision',
                  hint: 'Fraction of predicted boxes that matched. Extra boxes are expected when ground truth is a subset.',
                },
                {
                  label: 'Identity',
                  hint: 'Matched elements whose description names the same subject as the ground-truth descriptor (System 1).',
                },
                {
                  label: 'Fidelity',
                  hint: 'Share of must-mention attributes (pose, expression, lighting…) the caption states. Draft lists until reviewed.',
                },
                {
                  label: 'Sidecar F1',
                  hint: 'World-building tag F1 (System 1 equivalence when available).',
                },
                { label: 'Warm p50 / p95', hint: 'Inference time excluding model load.' },
                {
                  label: 'Cold load',
                  hint: 'Mean model load time (0 when the model was already resident).',
                },
              ],
              single.map((r) => [
                r.modelId,
                passCell(r),
                fmtNum(r.meanScore, 1),
                fmtPct(r.bboxRecall),
                fmtPct(r.bboxPrecision),
                fmtPct(r.identityAgreement),
                fmtPct(r.captionFidelity),
                fmtPct(r.sidecarF1),
                warmCell(r),
                fmtMs(r.meanColdLoadMs),
              ]),
            )
          : nothing
      }
      ${
        compare.length > 0
          ? rollupTable(
              'Batch co-occurrence (VLM compare)',
              [
                { label: 'Model' },
                { label: 'Images' },
                { label: 'Passed' },
                { label: 'Mean score' },
                {
                  label: 'Pairwise F1',
                  hint: 'F1 over image pairs that share a ground-truth cluster.',
                },
                {
                  label: 'Kind accuracy',
                  hint: 'Of the pairs linked correctly, the share labelled with the right kind (character, costume, location).',
                },
                {
                  label: 'Bisect rate',
                  hint: 'Fraction of trials that had to split the batch to parse.',
                },
                {
                  label: 'Pixel baseline',
                  hint: 'Stage 0 nearest-neighbour hit rate: how often the closest pixel fingerprint shares a cluster. A reference, not a model score.',
                },
                { label: 'Warm p50 / p95' },
                { label: 'Cold load' },
              ],
              compare.map((r) => [
                r.modelId,
                r.batchSize,
                passCell(r),
                fmtNum(r.meanScore, 1),
                fmtPct(r.cooccurrenceF1),
                fmtPct(r.kindAccuracy),
                fmtPct(r.bisectRate),
                fmtPct(r.stage0NearestNeighborHit),
                warmCell(r),
                fmtMs(r.meanColdLoadMs),
              ]),
            )
          : nothing
      }
      ${
        probe.length > 0
          ? rollupTable(
              'd1-omni presence probe (vs. ground truth)',
              [
                { label: 'Model' },
                { label: 'Images' },
                { label: 'Passed' },
                {
                  label: 'Balanced accuracy',
                  hint: '(recall + specificity) / 2 over every cluster × image probe.',
                },
                { label: 'Warm p50 / p95' },
                { label: 'Cold load' },
              ],
              probe.map((r) => [
                r.modelId,
                r.batchSize,
                passCell(r),
                fmtPct(r.d1BalancedAccuracy),
                warmCell(r),
                fmtMs(r.meanColdLoadMs),
              ]),
            )
          : nothing
      }
    </section>
  `;
}

const COLOR_OPTIONAL = '#94a3b8';

function boxColor(state: InspectorBox['state'], optional = false): string {
  if (state === 'matched') return COLOR_MATCHED;
  if (state === 'missed') return optional ? COLOR_OPTIONAL : COLOR_MISSED;
  return COLOR_EXTRA;
}

function renderBoxLayer(boxes: readonly InspectorBox[]): readonly TemplateResult[] {
  return boxes.map((b) => {
    const [y0, x0, y1, x1] = b.box.bbox;
    const color = boxColor(b.state, b.optional);
    const isGt = b.source === 'ground-truth';
    return svg`
      <rect
        x=${x0}
        y=${y0}
        width=${Math.max(1, x1 - x0)}
        height=${Math.max(1, y1 - y0)}
        fill="none"
        stroke=${color}
        stroke-width="2.5"
        vector-effect="non-scaling-stroke"
        stroke-dasharray=${isGt ? '7 4' : ''}
      ></rect>
    `;
  });
}

function renderBoxTags(boxes: readonly InspectorBox[]): readonly TemplateResult[] {
  return boxes.map((b) => {
    const [y0, x0, , x1] = b.box.bbox;
    const isGt = b.source === 'ground-truth';
    const position = isGt
      ? `left:${x0 / 10}%;top:${y0 / 10}%;`
      : `right:${100 - x1 / 10}%;top:${y0 / 10}%;`;
    return html`
      <span
        aria-hidden="true"
        style=${`position:absolute;${position}z-index:3;pointer-events:none;font:600 0.68rem/1 system-ui,sans-serif;padding:0.15rem 0.3rem;border-radius:3px;color:#0b0d12;background:${boxColor(b.state, b.optional)};`}
      >${isGt ? 'G' : 'P'}${b.number}</span>
    `;
  });
}

function boxStatusText(b: InspectorBox, exhaustive: boolean): string {
  const other = b.source === 'ground-truth' ? 'P' : 'G';
  if (b.state === 'matched') {
    return `Matched ${other}${b.counterpart} · IoU ${fmtNum(b.iou)}`;
  }
  if (b.state === 'missed') {
    return b.optional
      ? 'Not found (optional: reported, never scored)'
      : 'Missed (no prediction overlaps it)';
  }
  return exhaustive
    ? 'Extra (counts against precision)'
    : 'Extra (not penalized: ground truth is a subset)';
}

function renderBoxSection(
  audit: HarvestExtractionAuditMetrics,
  imageUrl: string,
  aspectRatio: string,
): TemplateResult {
  const model = buildInspectorBoxModel(audit);
  const all = [...model.groundTruth, ...model.predicted];
  if (!imageUrl && all.length === 0) return html`${nothing}`;
  const gtNote = model.exhaustive
    ? 'complete list'
    : 'salient subset (people only), so extra predictions are not penalized';

  return html`
    <div style="display:grid;grid-template-columns:minmax(0,1fr);gap:0.45rem;min-inline-size:0;">
      <div
        class="inspect-bbox-stage"
        style=${`position:relative;inline-size:100%;max-inline-size:640px;aspect-ratio:${aspectRatio};border-radius:8px;overflow:hidden;border:1px solid var(--en-color-line, #2e3340);background:#111318;--ideogram-expandable-fit:fill;`}
      >
        ${
          imageUrl
            ? html`<ideogram-expandable-image src=${imageUrl} alt=${`Source image for ${audit.fixtureId}`}></ideogram-expandable-image>`
            : nothing
        }
        <svg
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          role="img"
          aria-label=${`Bounding boxes: ${model.groundTruth.length} ground truth, ${model.predicted.length} predicted`}
          style="position:absolute;inset:0;inline-size:100%;block-size:100%;pointer-events:none;z-index:2;"
        >
          ${renderBoxLayer(model.groundTruth)}
          ${renderBoxLayer(model.predicted)}
        </svg>
        ${renderBoxTags(model.groundTruth)}
        ${renderBoxTags(model.predicted)}
      </div>
      <div style="font-size:0.76rem;display:flex;flex-wrap:wrap;gap:0.4rem 0.9rem;align-items:center;min-inline-size:0;overflow-wrap:anywhere;">
        <span><strong>G</strong> dashed = ground truth from the manifest (${model.groundTruth.length}, ${gtNote})</span>
        <span><strong>P</strong> solid = model prediction (${model.predicted.length})</span>
        <span style=${`color:${COLOR_MATCHED};`}>■ matched</span>
        <span style=${`color:${COLOR_MISSED};`}>■ missed</span>
        <span style=${`color:${COLOR_EXTRA};`}>■ extra</span>
        ${imageUrl ? nothing : html`<span>Source image unavailable locally</span>`}
      </div>
      ${
        all.length > 0
          ? html`
              <div class="harvest-table-wrap">
                <table class="harvest-table harvest-table--stack">
                  <thead>
                    <tr style=${HEAD_ROW}>
                      <th scope="col" style=${`${CELL}inline-size:3rem;`}>Box</th>
                      <th scope="col" style=${`${CELL}inline-size:11rem;`}>From</th>
                      <th scope="col" style=${`${CELL}inline-size:9.5rem;`}>Result</th>
                      <th scope="col" style=${`${CELL}inline-size:7rem;`}>Color</th>
                      <th scope="col" style=${CELL}>Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${all.map((b) => {
                      const text = b.box.text ?? b.box.desc;
                      const palette = b.box.colorPalette ?? [];
                      return html`
                        <tr style=${ROW_BORDER}>
                          <td data-label="Box" style=${`${CELL}font-weight:600;color:${boxColor(b.state, b.optional)};`}>${b.source === 'ground-truth' ? 'G' : 'P'}${b.number}</td>
                          <td data-label="From" style=${CELL}>
                            ${
                              b.source === 'ground-truth'
                                ? html`<div>GT · ${b.box.type} · ${b.optional ? 'optional' : 'required'}</div>${b.identityName ? html`<div style="font-size:0.72rem;opacity:0.75;">name “${b.identityName}”</div>` : nothing}`
                                : html`Model · ${b.box.type}`
                            }
                          </td>
                          <td data-label="Result" style=${CELL}>${boxStatusText(b, model.exhaustive)}</td>
                          <td data-label="Color" style=${CELL}>
                            ${
                              palette.length > 0
                                ? html`<div style="max-inline-size:7.5rem;"><ideogram-color-strip size="thin" label=${`${b.source === 'ground-truth' ? 'Ground-truth' : 'Measured'} colors for box ${b.number}`} .colors=${palette}></ideogram-color-strip>${b.paletteDeltaE !== null ? html`<span style="font-size:0.7rem;opacity:0.8;">ΔE ${fmtNum(b.paletteDeltaE, 3)}</span>` : nothing}</div>`
                                : '—'
                            }
                          </td>
                          <td data-label="Description" style=${`${CELL}white-space:normal;overflow-wrap:anywhere;`} title=${text}>${text}</td>
                        </tr>
                      `;
                    })}
                  </tbody>
                </table>
              </div>
            `
          : nothing
      }
    </div>
  `;
}

function renderPaletteRow(label: string, hint: string, colors: readonly string[]): TemplateResult {
  if (colors.length === 0) return html`${nothing}`;
  return html`
    <div style="min-inline-size:0;">
      <div style="font-size:0.76rem;margin-bottom:0.2rem;overflow-wrap:anywhere;"><strong>${label}</strong> <span style="opacity:0.75;">${hint}</span></div>
      <ideogram-color-strip size="medium" label=${label} .colors=${colors}></ideogram-color-strip>
      <code style="display:block;font-size:0.7rem;opacity:0.8;overflow-wrap:anywhere;">${colors.join(' ')}</code>
    </div>
  `;
}

function renderPaletteSection(audit: HarvestExtractionAuditMetrics): TemplateResult {
  if (
    audit.stage0Palette.length === 0 &&
    audit.predictedPalette.length === 0 &&
    audit.groundTruthPalette.length === 0
  ) {
    return html`${nothing}`;
  }
  const vlm = audit.vlmPalette ?? [];
  return html`
    <div style="display:grid;grid-template-columns:minmax(0,1fr);gap:0.45rem;min-inline-size:0;">
      <div style="font-size:0.78rem;font-weight:600;">Whole-image palette (scored 5 pts; element colors are in the box table, 10 pts)</div>
      ${renderPaletteRow('Ground truth', 'manifest (itself Stage 0 output)', audit.groundTruthPalette)}
      ${renderPaletteRow(
        'In the caption',
        `measured from pixels by Stage 0 and written into the caption · ΔE vs ground truth ${fmtNum(audit.globalPaletteDeltaE, 3)}`,
        audit.predictedPalette,
      )}
      ${
        vlm.length > 0
          ? renderPaletteRow(
              'Model’s own guess',
              `diagnostic, replaced before scoring · ΔE vs ground truth ${fmtNum(audit.vlmPaletteDeltaE ?? null, 3)}`,
              vlm,
            )
          : nothing
      }
    </div>
  `;
}

function fidelityWhere(
  unit: { readonly scope: 'box' | 'scene'; readonly gtIndex?: number; readonly credit: number },
  audit: HarvestExtractionAuditMetrics,
): string {
  if (unit.scope === 'scene' || unit.gtIndex === undefined) return 'Whole image';
  const gt = audit.groundTruthBoxes[unit.gtIndex];
  const who = gt?.identityName ?? gt?.desc.slice(0, 40) ?? '';
  const missed = unit.credit < 1 ? ' · box missed, whole caption searched, half credit' : '';
  return `G${unit.gtIndex + 1} ${who}${missed}`;
}

function renderFidelitySection(audit: HarvestExtractionAuditMetrics): TemplateResult {
  const model = buildInspectorFidelityModel(audit);
  if (!model) return html`${nothing}`;
  return html`
    <div style="display:grid;grid-template-columns:minmax(0,1fr);gap:0.6rem;min-inline-size:0;">
      <div style="font-size:0.78rem;font-weight:600;">
        Regeneration fidelity (scored 40 pts) · could a new image be drawn from this caption alone?
      </div>
      ${
        model.draft
          ? html`<en-alert variant="warning">The must-mention lists for this fixture are a draft: written from the ground-truth text without seeing the image. Review them (expression, pose, lighting, camera) and set <code>mustMentionStatus</code> to <code>reviewed</code> before trusting these scores.</en-alert>`
          : nothing
      }
      ${
        model.identity.length > 0
          ? html`
              <div style="font-size:0.76rem;overflow-wrap:anywhere;"><strong>Identity</strong> · ${fmtNum(model.identityScore)} · does the model’s description of each matched element name the same subject as the ground-truth descriptor? (System 1)</div>
              <div class="harvest-table-wrap">
                <table class="harvest-table harvest-table--stack">
                  <thead>
                    <tr style=${HEAD_ROW}>
                      <th scope="col" style=${`${CELL}inline-size:5.5rem;`}>Box</th>
                      <th scope="col" style=${CELL}>Ground-truth descriptor</th>
                      <th scope="col" style=${CELL}>Model said</th>
                      <th scope="col" style=${`${CELL}inline-size:12rem;`}>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${model.identity.map((u) => {
                      const ok = u.agreed >= 1;
                      const half = u.agreed > 0 && u.agreed < 1;
                      const color = ok ? COLOR_MATCHED : half ? COLOR_EXTRA : COLOR_MISSED;
                      const label =
                        u.status === 'missed'
                          ? '✗ no description (box missed)'
                          : u.status === 'system1'
                            ? `${ok ? '✓ same subject' : '✗ different subject'} (System 1 ${fmtNum(u.confidence)})`
                            : `${half ? '~ half credit' : '✗ no match'} (System 1 not run; word overlap ${fmtNum(u.lexicalOverlap)})`;
                      return html`
                        <tr style=${ROW_BORDER}>
                          <td data-label="Box" style=${CELL}>G${u.gtIndex + 1}${u.predIndex !== undefined ? html` ↔ P${u.predIndex + 1}` : nothing}</td>
                          <td data-label="Ground truth" style=${CELL}>${u.groundTruth}</td>
                          <td data-label="Model said" style=${CELL}>${u.predicted || '—'}</td>
                          <td data-label="Result" style=${`${CELL}color:${color};`}>${label}</td>
                        </tr>
                      `;
                    })}
                  </tbody>
                </table>
              </div>
            `
          : nothing
      }
      ${
        model.fidelity.length > 0
          ? html`
              <div style="font-size:0.76rem;overflow-wrap:anywhere;"><strong>Presentation details the caption must state</strong> · ${fmtNum(model.fidelityScore)} · ground-truth <code>mustMention</code> attributes (pose, expression, lighting, relationships)</div>
              <div class="harvest-table-wrap">
                <table class="harvest-table harvest-table--stack">
                  <thead>
                    <tr style=${HEAD_ROW}>
                      <th scope="col" style=${`${CELL}inline-size:11rem;`}>Where</th>
                      <th scope="col" style=${CELL}>Must state</th>
                      <th scope="col" style=${`${CELL}inline-size:12rem;`}>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${model.fidelity.map((u) => {
                      const color = u.satisfied
                        ? COLOR_MATCHED
                        : u.status === 'unjudged'
                          ? COLOR_EXTRA
                          : COLOR_MISSED;
                      const label =
                        u.status === 'lexical'
                          ? '✓ stated (words found)'
                          : u.status === 'system1'
                            ? `${u.satisfied ? '✓ stated' : '✗ not stated'} (System 1 ${fmtNum(u.confidence)})`
                            : u.status === 'missed'
                              ? '✗ nothing to check (box missed)'
                              : '… not judged (System 1 not run)';
                      return html`
                        <tr style=${ROW_BORDER}>
                          <td data-label="Where" style=${CELL}>${fidelityWhere(u, audit)}</td>
                          <td data-label="Must state" style=${CELL}>${u.attribute}</td>
                          <td data-label="Result" style=${`${CELL}color:${color};`}>${label}</td>
                        </tr>
                      `;
                    })}
                  </tbody>
                </table>
              </div>
            `
          : nothing
      }
    </div>
  `;
}

const SIDECAR_FIELD_LABELS: Readonly<Record<string, string>> = {
  characters: 'Characters',
  costumes: 'Costumes',
  locations: 'Locations',
  timeOfDay: 'Time of day',
  season: 'Season',
  composition: 'Composition',
};

function closestRejected(
  audit: HarvestExtractionAuditMetrics,
  field: string,
  predicted: string,
): string {
  let best: { readonly groundTruth: string; readonly confidence: number } | null = null;
  for (const m of audit.sidecarSemanticMatches ?? []) {
    if (m.field !== field || m.predicted !== predicted || m.confidence === null) continue;
    if (!best || m.confidence > best.confidence) {
      best = { groundTruth: m.groundTruth, confidence: m.confidence };
    }
  }
  if (!best || best.confidence < 0.4) return '';
  return ` · closest “${best.groundTruth}” at ${fmtNum(best.confidence)} (below threshold)`;
}

function renderSidecarSection(audit: HarvestExtractionAuditMetrics): TemplateResult {
  const pairings = buildInspectorSidecarPairing(audit);
  if (!audit.predictedSidecar && !audit.groundTruthSidecar) return html`${nothing}`;
  const threshold = audit.sidecarSemanticThreshold;
  const semanticLine =
    audit.semanticSidecarTagF1 !== undefined && audit.semanticSidecarTagF1 !== null
      ? `System 1 ${fmtNum(audit.semanticSidecarTagF1)} (equivalence at confidence ≥ ${threshold ?? 'model verdict'}) · exact-string ${fmtNum(audit.sidecarTagF1)}`
      : `exact-string ${fmtNum(audit.sidecarTagF1)} (System 1 pass not run)`;

  return html`
    <div style="display:grid;grid-template-columns:minmax(0,1fr);gap:0.35rem;min-inline-size:0;">
      <div style="font-size:0.78rem;font-weight:600;overflow-wrap:anywhere;">World-building tags · F1 ${semanticLine}</div>
      <div class="harvest-table-wrap">
        <table class="harvest-table harvest-table--stack">
          <thead>
            <tr style=${HEAD_ROW}>
              <th scope="col" style=${`${CELL}inline-size:7.5rem;`}>Field</th>
              <th scope="col" style=${CELL}>Model predicted</th>
              <th scope="col" style=${CELL}>Ground truth</th>
            </tr>
          </thead>
          <tbody>
            ${pairings.map(
              (p) => html`
                <tr style=${ROW_BORDER}>
                  <th scope="row" style=${`${CELL}text-align:left;font-weight:600;`}>
                    ${SIDECAR_FIELD_LABELS[p.field] ?? p.field}<br /><span style="font-weight:400;opacity:0.75;">F1 ${fmtNum(p.f1)}</span>
                  </th>
                  <td data-label="Model predicted" style=${CELL}>
                    ${p.exact.map((t) => html`<div style=${`color:${COLOR_MATCHED};`}>✓ ${t} · exact</div>`)}
                    ${p.semantic.map((m) => html`<div style=${`color:${COLOR_MATCHED};`}>✓ ${m.predicted} · same as “${m.groundTruth}” (System 1 ${fmtNum(m.confidence)})</div>`)}
                    ${p.unmatchedPredicted.map((t) => html`<div style=${`color:${COLOR_MISSED};`}>✗ ${t} · no match${closestRejected(audit, p.field, t)}</div>`)}
                    ${p.exact.length + p.semantic.length + p.unmatchedPredicted.length === 0 ? '—' : nothing}
                  </td>
                  <td data-label="Ground truth" style=${CELL}>
                    ${[...p.exact, ...p.semantic.map((m) => m.groundTruth)].map((t) => html`<div style=${`color:${COLOR_MATCHED};`}>✓ ${t}</div>`)}
                    ${p.unmatchedGroundTruth.map((t) => html`<div style=${`color:${COLOR_MISSED};`}>✗ ${t} · missed</div>`)}
                  </td>
                </tr>
              `,
            )}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderMetaLine(
  trial: EvalTrialRecord,
  audit: HarvestExtractionAuditMetrics,
): TemplateResult {
  const seed = audit.seedSent ?? trial.seed;
  const attempt = trial.attempt && trial.attempt > 1 ? ` · attempt ${trial.attempt}` : '';
  return html`
    <div class="muted" style="font-size:0.8rem;min-inline-size:0;overflow-wrap:anywhere;">
      ${audit.fixtureId.split(',').join(', ')} · ${trial.modelId ?? trial.strategyId} · seed ${seed}${attempt} ·
      cold load ${fmtMs(audit.loadDurationMs)} · warm inference ${fmtMs(audit.inferenceDurationMs)}${audit.promptVersion ? ` · prompt ${audit.promptVersion}` : ''}
      ${trial.compactChars > 0 && audit.outputKind !== 'batch-compare' ? html` · caption ${trial.compactChars}/6200 chars` : nothing}
    </div>
  `;
}

function pairLabel(pair: HarvestBatchPairRecord): string {
  return `${pair.imageA} ↔ ${pair.imageB}`;
}

function renderBatchSection(audit: HarvestExtractionAuditMetrics): TemplateResult {
  const pred = audit.batchPrediction;
  if (!pred) {
    return html`<p class="muted">No per-link evidence was stored for this trial (run predates evidence capture).</p>`;
  }
  const rows: Array<{
    readonly mark: string;
    readonly color: string;
    readonly text: string;
    readonly pair: HarvestBatchPairRecord;
  }> = [
    ...pred.truePositives.map((pair) => ({
      mark: '✓',
      color: COLOR_MATCHED,
      text: 'Correct link',
      pair,
    })),
    ...(audit.kindMismatches ?? []).map((m) => ({
      mark: '~',
      color: COLOR_EXTRA,
      text: `Right images, wrong kind (model: ${m.predictedKind}, truth: ${m.groundTruthKind})`,
      pair: { kind: m.predictedKind, imageA: m.imageA, imageB: m.imageB },
    })),
    ...pred.falsePositives.map((pair) => ({
      mark: '✗',
      color: COLOR_EXTRA,
      text: 'Linked by the model, not in ground truth',
      pair,
    })),
    ...pred.falseNegatives.map((pair) => ({
      mark: '✗',
      color: COLOR_MISSED,
      text: 'In ground truth, not linked',
      pair,
    })),
  ];
  return html`
    <div style="display:grid;grid-template-columns:minmax(0,1fr);gap:0.6rem;min-inline-size:0;">
      ${
        pred.links.length === 0
          ? html`<en-alert variant="warning">The model returned no cross-image links, so every ground-truth pair counts as missed.</en-alert>`
          : nothing
      }
      <div style="font-size:0.78rem;overflow-wrap:anywhere;">
        <strong>Ground-truth clusters</strong> (what a perfect answer links):
        <ul style="margin:0.25rem 0 0;padding-inline-start:1.1rem;">
          ${pred.groundTruthClusters
            .filter((c) => c.imageIds.length > 1)
            .map((c) => html`<li>${c.kind} · ${c.label} → ${c.imageIds.join(', ')}</li>`)}
        </ul>
      </div>
      <div style="font-size:0.78rem;overflow-wrap:anywhere;">
        <strong>Model links</strong> (${pred.links.length}):
        ${pred.links.length === 0 ? '—' : nothing}
        <ul style="margin:0.25rem 0 0;padding-inline-start:1.1rem;">
          ${pred.links.map((l) => html`<li>${l.kind} · ${l.label} → ${l.imageIds.join(', ')}</li>`)}
        </ul>
      </div>
      ${
        rows.length > 0
          ? html`
              <div class="harvest-table-wrap">
                <table class="harvest-table harvest-table--stack">
                  <thead>
                    <tr style=${HEAD_ROW}>
                      <th scope="col" style=${CELL}>Result</th>
                      <th scope="col" style=${`${CELL}inline-size:6.5rem;`}>Kind</th>
                      <th scope="col" style=${CELL}>Image pair</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${rows.map(
                      (r) => html`
                        <tr style=${ROW_BORDER}>
                          <td data-label="Result" style=${`${CELL}color:${r.color};`}>${r.mark} ${r.text}</td>
                          <td data-label="Kind" style=${CELL}>${r.pair.kind}</td>
                          <td data-label="Image pair" style=${CELL}>${pairLabel(r.pair)}</td>
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              </div>
            `
          : nothing
      }
      ${
        pred.uncomparedPairs.length > 0
          ? html`<div class="muted" style="font-size:0.78rem;">${pred.uncomparedPairs.length} pair(s) were never compared (split across bisected halves).</div>`
          : nothing
      }
      ${
        pred.rawText
          ? html`
              <details>
                <summary style="cursor:pointer;font-size:0.78rem;">Raw model output</summary>
                <pre class="json-preview" tabindex="0" aria-label="Raw model comparison output">${pred.rawText}</pre>
              </details>
            `
          : nothing
      }
    </div>
  `;
}

function renderProbeSection(audit: HarvestExtractionAuditMetrics): TemplateResult {
  const probes = audit.confirmProbes ?? [];
  if (probes.length === 0) {
    return html`<p class="muted">No per-probe evidence was stored for this trial (run predates evidence capture).</p>`;
  }
  const isWrong = (p: HarvestConfirmProbeRecord): boolean =>
    p.confirmed !== null && p.confirmed !== p.expected;
  const sorted = [...probes].sort(
    (a, b) =>
      Number(isWrong(b)) - Number(isWrong(a)) ||
      a.query.localeCompare(b.query) ||
      a.imageId.localeCompare(b.imageId),
  );
  const kinds = new Map<string, { tp: number; fp: number; fn: number; tn: number }>();
  for (const p of probes) {
    if (p.confirmed === null) continue;
    const counts = kinds.get(p.kind) ?? { tp: 0, fp: 0, fn: 0, tn: 0 };
    if (p.confirmed && p.expected) counts.tp += 1;
    else if (p.confirmed) counts.fp += 1;
    else if (p.expected) counts.fn += 1;
    else counts.tn += 1;
    kinds.set(p.kind, counts);
  }

  return html`
    <div style="display:grid;grid-template-columns:minmax(0,1fr);gap:0.6rem;min-inline-size:0;">
      <div style="font-size:0.78rem;overflow-wrap:anywhere;">
        Presence probe against manifest ground truth: ${probes.length} probes · recall ${fmtPct(audit.d1Recall)} ·
        specificity ${fmtPct(audit.d1Specificity)} · precision ${fmtPct(audit.d1Precision)}.
        This does not verify the Compare output.
      </div>
      <div class="harvest-table-wrap">
        <table class="harvest-table">
          <thead>
            <tr style=${HEAD_ROW}>
              <th scope="col" style=${CELL}>Kind</th>
              <th scope="col" style=${CELL}>Hit (present, said yes)</th>
              <th scope="col" style=${CELL}>Miss (present, said no)</th>
              <th scope="col" style=${CELL}>False alarm (absent, said yes)</th>
              <th scope="col" style=${CELL}>Correct reject</th>
            </tr>
          </thead>
          <tbody>
            ${[...kinds].map(
              ([kind, c]) =>
                html`<tr style=${ROW_BORDER}><td style=${CELL}>${kind}</td><td style=${CELL}>${c.tp}</td><td style=${CELL}>${c.fn}</td><td style=${CELL}>${c.fp}</td><td style=${CELL}>${c.tn}</td></tr>`,
            )}
          </tbody>
        </table>
      </div>
      <div class="harvest-table-wrap" style="max-block-size:20rem;overflow:auto;">
        <table class="harvest-table harvest-table--stack">
          <thead>
            <tr style=${HEAD_ROW}>
              <th scope="col" style=${CELL}>Query sent</th>
              <th scope="col" style=${CELL}>Image</th>
              <th scope="col" style=${CELL}>Ground truth</th>
              <th scope="col" style=${CELL}>d1-omni said</th>
              <th scope="col" style=${CELL}>Confidence</th>
            </tr>
          </thead>
          <tbody>
            ${sorted.map((p) => {
              const wrong = isWrong(p);
              const said =
                p.confirmed === null
                  ? `error${p.error ? `: ${p.error}` : ''}`
                  : p.confirmed
                    ? 'present'
                    : 'absent';
              return html`
                <tr style=${`${ROW_BORDER}${wrong || p.confirmed === null ? `color:${COLOR_MISSED};` : ''}`}>
                  <td data-label="Query" style=${CELL}>${p.kind} · ${p.query}</td>
                  <td data-label="Image" style=${CELL}>${p.imageId}</td>
                  <td data-label="Ground truth" style=${CELL}>${p.expected ? 'present' : 'absent'}</td>
                  <td data-label="d1-omni said" style=${CELL}>${wrong ? '✗' : p.confirmed === null ? '—' : '✓'} ${said}</td>
                  <td data-label="Confidence" style=${CELL}>${fmtNum(p.confidence)}</td>
                </tr>
              `;
            })}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

export interface HarvestTrialPreviewOptions {
  readonly fixtureImageUrl?: string | null;
  readonly aspectRatio?: string | null;
}

/**
 * Harvest Inspector body for one trial. Every item is labelled with where it came from (manifest
 * ground truth, model prediction, Stage 0 measurement or System 1 judgement) and what it is.
 */
export function renderHarvestTrialInspectSection(
  trial: EvalTrialRecord,
  options?: HarvestTrialPreviewOptions,
): TemplateResult {
  const audit = trial.harvestAudit;
  if (!audit) return html`${nothing}`;

  return html`
    <div class="harvest-inspect-section" style="display:grid;grid-template-columns:minmax(0,1fr);gap:0.9rem;margin-top:0.5rem;min-inline-size:0;">
      ${renderMetaLine(trial, audit)}
      ${
        audit.outputKind === 'confirmation'
          ? renderProbeSection(audit)
          : audit.outputKind === 'batch-compare'
            ? renderBatchSection(audit)
            : html`
                ${renderBoxSection(audit, options?.fixtureImageUrl ?? '', options?.aspectRatio || '4 / 3')}
                ${renderPaletteSection(audit)}
                ${renderFidelitySection(audit)}
                ${renderSidecarSection(audit)}
              `
      }
    </div>
  `;
}
