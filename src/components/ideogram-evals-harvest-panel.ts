/**
 * Extracted SSR-safe Lit templates for the `/evals` `harvest-extraction` workbench UI:
 * - `aria-live="polite"` live `/api/vision/queue` status strip with Cancel control
 * - Fixture manifest readiness banner with drag-and-drop `SHA-256` local image binding
 * - Per-model rollup tables (single grounding, batch compare, d1-omni presence probe)
 * - Trial Inspect panels: numbered ground-truth/predicted bbox overlays with a box table,
 *   labelled palette references, sidecar tag pairing, batch link and presence-probe evidence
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
  buildInspectorSidecarPairing,
  type InspectorBox,
} from '../state/harvest-eval-inspector-model.js';
import { buildHarvestRollup, type HarvestRollupRow } from '../state/harvest-eval-rollup.js';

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

const COLOR_MATCHED = '#22c55e';
const COLOR_MISSED = '#ef4444';
const COLOR_EXTRA = '#f59e0b';
const CELL = 'padding:0.3rem 0.45rem;';
const ROW_BORDER = 'border-bottom:1px solid var(--en-color-border, rgba(255,255,255,0.08));';
const HEAD_ROW = 'border-bottom:1px solid var(--en-color-border, #2e3340);text-align:left;';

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
                  hint: 'Fraction of ground-truth boxes matched at IoU ≥ 0.5.',
                },
                {
                  label: 'Box precision',
                  hint: 'Fraction of predicted boxes that matched. Extra boxes are expected when ground truth is a subset.',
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

function boxColor(state: InspectorBox['state']): string {
  if (state === 'matched') return COLOR_MATCHED;
  return state === 'missed' ? COLOR_MISSED : COLOR_EXTRA;
}

function renderBoxLayer(boxes: readonly InspectorBox[]): readonly TemplateResult[] {
  return boxes.map((b) => {
    const [y0, x0, y1, x1] = b.box.bbox;
    const color = boxColor(b.state);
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
        style=${`position:absolute;${position}z-index:3;pointer-events:none;font:600 0.68rem/1 system-ui,sans-serif;padding:0.15rem 0.3rem;border-radius:3px;color:#0b0d12;background:${boxColor(b.state)};`}
      >${isGt ? 'G' : 'P'}${b.number}</span>
    `;
  });
}

function boxStatusText(b: InspectorBox, exhaustive: boolean): string {
  const other = b.source === 'ground-truth' ? 'P' : 'G';
  if (b.state === 'matched') {
    return `Matched ${other}${b.counterpart} · IoU ${fmtNum(b.iou)}`;
  }
  if (b.state === 'missed') return 'Missed (no prediction overlaps it)';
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
    <div style="display:grid;gap:0.45rem;">
      <div
        class="inspect-bbox-stage"
        style=${`position:relative;inline-size:100%;max-inline-size:520px;aspect-ratio:${aspectRatio};border-radius:8px;overflow:hidden;border:1px solid var(--en-color-border, #2e3340);background:#111318;--ideogram-expandable-fit:fill;`}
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
      <div style="font-size:0.76rem;display:flex;flex-wrap:wrap;gap:0.4rem 0.9rem;align-items:center;">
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
              <table style="inline-size:100%;border-collapse:collapse;font-size:0.78rem;">
                <thead>
                  <tr style=${HEAD_ROW}>
                    <th scope="col" style=${CELL}>Box</th>
                    <th scope="col" style=${CELL}>From</th>
                    <th scope="col" style=${CELL}>Result</th>
                    <th scope="col" style=${CELL}>Description</th>
                  </tr>
                </thead>
                <tbody>
                  ${all.map((b) => {
                    const text = b.box.text ?? b.box.desc;
                    return html`
                      <tr style=${ROW_BORDER}>
                        <td style=${`${CELL}font-weight:600;color:${boxColor(b.state)};`}>${b.source === 'ground-truth' ? 'G' : 'P'}${b.number}</td>
                        <td style=${CELL}>${b.source === 'ground-truth' ? 'Ground truth' : 'Model'} · ${b.box.type}</td>
                        <td style=${CELL}>${boxStatusText(b, model.exhaustive)}</td>
                        <td style=${`${CELL}max-inline-size:26rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`} title=${text}>${text}</td>
                      </tr>
                    `;
                  })}
                </tbody>
              </table>
            `
          : nothing
      }
    </div>
  `;
}

function renderPaletteRow(label: string, hint: string, colors: readonly string[]): TemplateResult {
  if (colors.length === 0) return html`${nothing}`;
  return html`
    <div>
      <div style="font-size:0.76rem;margin-bottom:0.2rem;"><strong>${label}</strong> <span style="opacity:0.75;">${hint}</span></div>
      <ideogram-color-strip size="medium" label=${label} .colors=${colors}></ideogram-color-strip>
      <code style="font-size:0.7rem;opacity:0.8;">${colors.join(' ')}</code>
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
  return html`
    <div style="display:grid;gap:0.45rem;">
      <div style="font-size:0.78rem;font-weight:600;">Palette (reference only, not scored)</div>
      ${renderPaletteRow('Ground truth', 'manifest', audit.groundTruthPalette)}
      ${renderPaletteRow(
        'Stage 0',
        `measured from pixels · ΔE vs ground truth ${fmtNum(audit.stage0PaletteDeltaE ?? null, 3)}`,
        audit.stage0Palette,
      )}
      ${renderPaletteRow(
        'Model',
        `guessed by the VLM · ΔE vs ground truth ${fmtNum(audit.globalPaletteDeltaE, 3)}`,
        audit.predictedPalette,
      )}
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
    <div style="display:grid;gap:0.35rem;">
      <div style="font-size:0.78rem;font-weight:600;">World-building tags · F1 ${semanticLine}</div>
      <table style="inline-size:100%;border-collapse:collapse;font-size:0.78rem;">
        <thead>
          <tr style=${HEAD_ROW}>
            <th scope="col" style=${CELL}>Field</th>
            <th scope="col" style=${CELL}>Model predicted</th>
            <th scope="col" style=${CELL}>Ground truth</th>
          </tr>
        </thead>
        <tbody>
          ${pairings.map(
            (p) => html`
              <tr style=${`${ROW_BORDER}vertical-align:top;`}>
                <th scope="row" style=${`${CELL}text-align:left;font-weight:600;`}>
                  ${SIDECAR_FIELD_LABELS[p.field] ?? p.field}<br /><span style="font-weight:400;opacity:0.75;">F1 ${fmtNum(p.f1)}</span>
                </th>
                <td style=${CELL}>
                  ${p.exact.map((t) => html`<div style=${`color:${COLOR_MATCHED};`}>✓ ${t} · exact</div>`)}
                  ${p.semantic.map((m) => html`<div style=${`color:${COLOR_MATCHED};`}>✓ ${m.predicted} · same as “${m.groundTruth}” (System 1 ${fmtNum(m.confidence)})</div>`)}
                  ${p.unmatchedPredicted.map((t) => html`<div style=${`color:${COLOR_MISSED};`}>✗ ${t} · no match${closestRejected(audit, p.field, t)}</div>`)}
                  ${p.exact.length + p.semantic.length + p.unmatchedPredicted.length === 0 ? '—' : nothing}
                </td>
                <td style=${CELL}>
                  ${[...p.exact, ...p.semantic.map((m) => m.groundTruth)].map((t) => html`<div style=${`color:${COLOR_MATCHED};`}>✓ ${t}</div>`)}
                  ${p.unmatchedGroundTruth.map((t) => html`<div style=${`color:${COLOR_MISSED};`}>✗ ${t} · missed</div>`)}
                </td>
              </tr>
            `,
          )}
        </tbody>
      </table>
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
    <div class="muted" style="font-size:0.8rem;">
      ${audit.fixtureId.split(',').join(', ')} · ${trial.modelId ?? trial.strategyId} · seed ${seed}${attempt} ·
      cold load ${fmtMs(audit.loadDurationMs)} · warm inference ${fmtMs(audit.inferenceDurationMs)}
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
    <div style="display:grid;gap:0.6rem;">
      ${
        pred.links.length === 0
          ? html`<en-alert variant="warning">The model returned no cross-image links, so every ground-truth pair counts as missed.</en-alert>`
          : nothing
      }
      <div style="font-size:0.78rem;">
        <strong>Ground-truth clusters</strong> (what a perfect answer links):
        <ul style="margin:0.25rem 0 0;padding-inline-start:1.1rem;">
          ${pred.groundTruthClusters
            .filter((c) => c.imageIds.length > 1)
            .map((c) => html`<li>${c.kind} · ${c.label} → ${c.imageIds.join(', ')}</li>`)}
        </ul>
      </div>
      <div style="font-size:0.78rem;">
        <strong>Model links</strong> (${pred.links.length}):
        ${pred.links.length === 0 ? '—' : nothing}
        <ul style="margin:0.25rem 0 0;padding-inline-start:1.1rem;">
          ${pred.links.map((l) => html`<li>${l.kind} · ${l.label} → ${l.imageIds.join(', ')}</li>`)}
        </ul>
      </div>
      ${
        rows.length > 0
          ? html`
              <table style="inline-size:100%;border-collapse:collapse;font-size:0.78rem;">
                <thead>
                  <tr style=${HEAD_ROW}>
                    <th scope="col" style=${CELL}>Result</th>
                    <th scope="col" style=${CELL}>Kind</th>
                    <th scope="col" style=${CELL}>Image pair</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map(
                    (r) => html`
                      <tr style=${ROW_BORDER}>
                        <td style=${`${CELL}color:${r.color};`}>${r.mark} ${r.text}</td>
                        <td style=${CELL}>${r.pair.kind}</td>
                        <td style=${CELL}>${pairLabel(r.pair)}</td>
                      </tr>
                    `,
                  )}
                </tbody>
              </table>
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
    <div style="display:grid;gap:0.6rem;">
      <div style="font-size:0.78rem;">
        Presence probe against manifest ground truth: ${probes.length} probes · recall ${fmtPct(audit.d1Recall)} ·
        specificity ${fmtPct(audit.d1Specificity)} · precision ${fmtPct(audit.d1Precision)}.
        This does not verify the Compare output.
      </div>
      <table style="font-size:0.78rem;border-collapse:collapse;">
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
      <div style="max-block-size:20rem;overflow:auto;">
        <table style="inline-size:100%;border-collapse:collapse;font-size:0.78rem;">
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
                  <td style=${CELL}>${p.kind} · ${p.query}</td>
                  <td style=${CELL}>${p.imageId}</td>
                  <td style=${CELL}>${p.expected ? 'present' : 'absent'}</td>
                  <td style=${CELL}>${wrong ? '✗' : p.confirmed === null ? '—' : '✓'} ${said}</td>
                  <td style=${CELL}>${fmtNum(p.confidence)}</td>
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
    <div class="harvest-inspect-section" style="display:grid;gap:0.9rem;margin-top:0.5rem;">
      ${renderMetaLine(trial, audit)}
      ${
        audit.outputKind === 'confirmation'
          ? renderProbeSection(audit)
          : audit.outputKind === 'batch-compare'
            ? renderBatchSection(audit)
            : html`
                ${renderBoxSection(audit, options?.fixtureImageUrl ?? '', options?.aspectRatio || '4 / 3')}
                ${renderPaletteSection(audit)}
                ${renderSidecarSection(audit)}
              `
      }
    </div>
  `;
}
