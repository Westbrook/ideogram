/**
 * Pure SSR-safe Lit `TemplateResult` helpers and stylesheet for the `/evals` Phase 4A
 * **Reference Fidelity** (`reference-fidelity-v1`) shootout panel.
 *
 * Mirrors `ideogram-evals-harvest-panel.ts` so no `define-evals.ts` edit is required.
 */
import { css, html, nothing, svg, type TemplateResult } from 'lit';
import type { ReferenceFidelityManifestCase } from '../schema/harvest-types.js';
import type { ComfyUiCapabilityStatus, IdeogramBBox } from '../schema/ideogram-types.js';
import type { EvalRunRecord, EvalTrialRecord } from '../state/eval-metrics.js';
import {
  REFERENCE_FIDELITY_ARMS,
  REFERENCE_FIDELITY_SUITE_ID,
  type ReferenceFidelityArmId,
} from '../state/reference-fidelity-eval-suite.js';

export const referenceFidelityPanelStyles = css`
  /* --- Preflight Banner --- */
  .ref-preflight {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }

  .ref-preflight__body {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }

  .ref-preflight__detail {
    margin-block-start: 0.2rem;
    font-size: 0.82rem;
    opacity: 0.9;
  }

  .ref-preflight__actions {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  /* --- 5-Column ReferenceMultiLatent Comparison Matrix --- */
  .ref-matrix {
    margin-block-start: 1.25rem;
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }

  .ref-matrix__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .ref-matrix__title {
    margin: 0;
    font-size: 1rem;
  }

  .ref-matrix__subtitle {
    font-size: 0.78rem;
    opacity: 0.78;
  }

  .ref-matrix__scroll {
    overflow-x: auto;
  }

  .ref-matrix__row-header {
    vertical-align: top;
    min-inline-size: 170px;
    text-align: left;
    font-weight: 500;
  }

  .ref-matrix__row-meta {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .ref-matrix__row-entity {
    font-size: 0.78rem;
    opacity: 0.88;
  }

  .ref-matrix__row-target {
    font-size: 0.73rem;
    opacity: 0.7;
  }

  .ref-matrix__row-seed {
    font-size: 0.71rem;
    opacity: 0.65;
    font-variant-numeric: tabular-nums;
  }

  .ref-matrix__td {
    vertical-align: top;
  }

  .ref-matrix__empty {
    font-size: 0.78rem;
    opacity: 0.6;
  }

  .ref-matrix__cell {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    min-inline-size: 155px;
    max-inline-size: 210px;
  }

  .ref-matrix__cell--status {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding: 0.4rem 0;
    min-inline-size: 140px;
  }

  .ref-matrix__status-text {
    font-size: 0.75rem;
    opacity: 0.85;
    line-height: 1.3;
    word-break: break-word;
  }

  .ref-matrix__score-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.35rem;
  }

  .ref-matrix__lift {
    font-size: 0.72rem;
    font-variant-numeric: tabular-nums;
    opacity: 0.88;
  }

  .ref-matrix__media-stack {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .ref-matrix__media-item {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-inline-size: 0;
    overflow: hidden;
  }

  .ref-matrix__media-item > ideogram-expandable-image,
  .ref-target-stage > ideogram-expandable-image {
    display: block;
    inline-size: 100%;
    block-size: auto;
    min-block-size: 0;
    --ideogram-expandable-fit: contain;
  }

  .ref-target-stage {
    position: relative;
    inline-size: 100%;
    min-inline-size: 0;
    overflow: hidden;
    border-radius: var(--en-radius-control, 6px);
  }

  .ref-target-stage__overlay {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    block-size: 100%;
    pointer-events: none;
    z-index: 2;
  }

  .ref-target-stage__box {
    fill: oklch(0.78 0.17 195 / 0.12);
    stroke: oklch(0.78 0.17 195);
    stroke-width: 2;
  }

  .ref-target-stage__box--target {
    fill: oklch(0.82 0.16 85 / 0.12);
    stroke: oklch(0.82 0.16 85);
    stroke-dasharray: 5 3;
  }

  .ref-matrix__media-label {
    font-size: 0.68rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    opacity: 0.65;
  }

  .ref-matrix__metrics {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.12rem 0.45rem;
    font-size: 0.73rem;
    font-variant-numeric: tabular-nums;
  }

  .ref-matrix__metric-label {
    opacity: 0.7;
  }

  .ref-matrix__lineage {
    font-size: 0.71rem;
    opacity: 0.8;
  }

  .ref-matrix__lineage-summary {
    cursor: pointer;
  }

  .ref-matrix__lineage-body {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    margin-block-start: 0.25rem;
    word-break: break-word;
  }

  .ref-matrix__lineage-prompt {
    max-block-size: 5rem;
    overflow: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.66rem;
  }

  .ref-matrix__actions {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex-wrap: wrap;
    margin-block-start: auto;
  }

  /* --- Trial Inspector Details --- */
  .ref-inspect {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
    padding: 0.65rem;
    border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
    border-radius: var(--en-radius-control, 6px);
    background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
  }

  .ref-inspect__badges {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex-wrap: wrap;
  }

  .ref-inspect__meta {
    display: grid;
    gap: 0.2rem;
    font-size: 0.78rem;
    line-height: 1.35;
  }

  .ref-inspect__code {
    font-size: 0.73rem;
  }

  .ref-inspect__media-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 0.5rem;
  }

  .ref-inspect__media-pane {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    min-inline-size: 0;
  }

  .ref-inspect__media-pane > ideogram-expandable-image {
    block-size: auto;
    min-block-size: 0;
    --ideogram-expandable-fit: contain;
  }

  .ref-inspect__metrics {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(125px, 1fr));
    gap: 0.35rem 0.65rem;
    font-size: 0.76rem;
    font-variant-numeric: tabular-nums;
  }

  .ref-inspect__palettes {
    display: grid;
    gap: 0.3rem;
    font-size: 0.73rem;
  }

  .ref-inspect__swatch-list {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    flex-wrap: wrap;
  }

  .ref-inspect__swatch-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    padding: 0.08rem 0.35rem;
    border-radius: 4px;
    border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
    font-size: 0.68rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }

  .ref-inspect__swatch-dot {
    inline-size: 0.65rem;
    block-size: 0.65rem;
    border-radius: 2px;
    border: 1px solid oklch(0.5 0 0 / 0.25);
    background: var(--swatch-bg, transparent);
  }

  .ref-inspect__lineage {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.73rem;
    opacity: 0.86;
    word-break: break-word;
  }

  .ref-inspect__prompt-details {
    font-size: 0.72rem;
  }

  .ref-inspect__prompt-summary {
    cursor: pointer;
    font-weight: 600;
  }

  .ref-inspect__prompt-pre {
    margin: 0.35rem 0 0;
    padding: 0.45rem;
    max-block-size: 8rem;
    overflow: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.69rem;
    white-space: pre-wrap;
    word-break: break-word;
    background: var(--en-color-surface, Canvas);
    border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.16));
    border-radius: 4px;
  }
`;

function formatNoul(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '—';
}

function formatLift(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
}

interface TargetRenderBBoxItem {
  readonly bbox: IdeogramBBox;
  readonly source: 'element' | 'target-fallback';
}

function isValidBBoxTuple(raw: unknown): raw is IdeogramBBox {
  if (!Array.isArray(raw) || raw.length !== 4) return false;
  const [yMin, xMin, yMax, xMax] = raw;
  return (
    typeof yMin === 'number' &&
    typeof xMin === 'number' &&
    typeof yMax === 'number' &&
    typeof xMax === 'number' &&
    Number.isFinite(yMin) &&
    Number.isFinite(xMin) &&
    Number.isFinite(yMax) &&
    Number.isFinite(xMax) &&
    yMax > yMin &&
    xMax > xMin
  );
}

function extractTargetRenderBBoxes(trial: EvalTrialRecord): readonly TargetRenderBBoxItem[] {
  const boxes: TargetRenderBBoxItem[] = [];
  if (trial.compiledPrompt) {
    try {
      const parsed = JSON.parse(trial.compiledPrompt) as {
        readonly compositional_deconstruction?: {
          readonly elements?: readonly { readonly bbox?: unknown }[];
        };
      };
      const elements = parsed?.compositional_deconstruction?.elements;
      if (Array.isArray(elements)) {
        for (const el of elements) {
          if (isValidBBoxTuple(el?.bbox)) {
            boxes.push({ bbox: el.bbox, source: 'element' });
          }
        }
      }
    } catch {
      // Ignore non-JSON prompts and fall back to audit.targetBBox
    }
  }
  if (boxes.length === 0 && isValidBBoxTuple(trial.referenceFidelityAudit?.targetBBox)) {
    boxes.push({ bbox: trial.referenceFidelityAudit.targetBBox, source: 'target-fallback' });
  }
  return boxes;
}

type ExpandableImageHandle = HTMLElement & {
  openModal?: () => void;
  closeModal?: () => void;
};

function handleRefCaseImageStep(
  event: CustomEvent<{ readonly direction?: 'prev' | 'next' | 'up' | 'down' }>,
): void {
  const direction = event.detail?.direction;
  if (direction !== 'prev' && direction !== 'next' && direction !== 'up' && direction !== 'down') {
    return;
  }
  const row = event.currentTarget as HTMLElement | null;
  if (!row) return;
  const source = event
    .composedPath()
    .find(
      (node): node is ExpandableImageHandle =>
        node instanceof HTMLElement && node.tagName.toLowerCase() === 'ideogram-expandable-image',
    );
  const phase = source?.dataset?.refPhase;
  if (!source || !phase) return;

  if (direction === 'up' || direction === 'down') {
    const activeArmId =
      source.dataset.refArmId ||
      row.dataset.lastRefArmId ||
      row.querySelector<HTMLElement>('ideogram-expandable-image[data-ref-arm-id]')?.dataset
        .refArmId;
    if (!activeArmId) return;
    row.dataset.lastRefArmId = activeArmId;

    const sequence = [
      row.querySelector<ExpandableImageHandle>(
        'ideogram-expandable-image[data-ref-phase="source-crop"]',
      ),
      row.querySelector<ExpandableImageHandle>(
        `ideogram-expandable-image[data-ref-phase="derived-plate"][data-ref-arm-id="${activeArmId}"]`,
      ),
      row.querySelector<ExpandableImageHandle>(
        `ideogram-expandable-image[data-ref-phase="target-render"][data-ref-arm-id="${activeArmId}"]`,
      ),
    ].filter((el): el is ExpandableImageHandle => el !== null);

    if (sequence.length < 2) return;
    const idx = sequence.indexOf(source);
    if (idx < 0) return;
    const nextIdx = (idx + (direction === 'down' ? 1 : -1) + sequence.length) % sequence.length;
    const target = sequence[nextIdx];
    if (!target || target === source) return;
    source.closeModal?.();
    target.openModal?.();
    return;
  }

  const siblings = Array.from(
    row.querySelectorAll<ExpandableImageHandle>(
      `ideogram-expandable-image[data-ref-phase="${phase}"]`,
    ),
  );
  if (siblings.length < 2) return;
  const idx = siblings.indexOf(source);
  if (idx < 0) return;
  const nextIdx = (idx + (direction === 'next' ? 1 : -1) + siblings.length) % siblings.length;
  const target = siblings[nextIdx];
  if (!target || target === source) return;
  if (target.dataset.refArmId) {
    row.dataset.lastRefArmId = target.dataset.refArmId;
  }
  source.closeModal?.();
  target.openModal?.();
}

function renderTargetBBoxOverlay(trial: EvalTrialRecord): TemplateResult | typeof nothing {
  const boxes = extractTargetRenderBBoxes(trial);
  if (boxes.length === 0) return nothing;
  return html`
    <svg
      slot="overlay"
      class="ref-target-stage__overlay"
      data-testid="evals-ref-target-bbox-overlay"
      viewBox="0 0 1000 1000"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      ${boxes.map(({ bbox, source }) => {
        const [yMin, xMin, yMax, xMax] = bbox;
        return svg`
          <rect
            class=${source === 'target-fallback' ? 'ref-target-stage__box ref-target-stage__box--target' : 'ref-target-stage__box'}
            x=${xMin}
            y=${yMin}
            width=${Math.max(1, xMax - xMin)}
            height=${Math.max(1, yMax - yMin)}
            vector-effect="non-scaling-stroke"
          ></rect>
        `;
      })}
    </svg>
  `;
}

export function renderReferenceFidelityPreflightBanner(params: {
  readonly comfyCapabilities: ComfyUiCapabilityStatus | null | undefined;
  readonly manifestCases: readonly ReferenceFidelityManifestCase[];
  readonly activeRun: EvalRunRecord | null;
  readonly running: boolean;
  readonly retryingTrialId?: string | null;
  readonly evalQueueSupported?: boolean;
  readonly onRescoreRun: () => void;
  readonly onRefreshManifest: () => void;
  readonly onRetryFailed?: () => void;
}): TemplateResult {
  const {
    comfyCapabilities,
    manifestCases,
    activeRun,
    running,
    retryingTrialId = null,
    evalQueueSupported = true,
    onRescoreRun,
    onRefreshManifest,
    onRetryFailed,
  } = params;

  const hasBiRefNet = Boolean(comfyCapabilities?.hasBiRefNetNode);
  const biRefNetLabel = hasBiRefNet
    ? `${comfyCapabilities?.biRefNetNodeClass ?? 'BiRefNet'}${comfyCapabilities?.biRefNetModelName ? ` (${comfyCapabilities.biRefNetModelName})` : ''}`
    : 'Not detected';
  const biRefNetDiagnostic =
    comfyCapabilities?.biRefNetDiagnostic ??
    'Install Comfy-Org/BiRefNet (models/background_removal/birefnet.safetensors), configure COMFYUI_BIREFNET_NODE / COMFYUI_BIREFNET_MODEL, or install ComfyUI-RMBG / BiRefNetUltraV2. Cutout trials will be marked skipped.';

  const availableCount = manifestCases.filter((c) => c.availableOnDisk).length;
  const charCount = manifestCases.filter((c) => c.entityKind === 'character').length;
  const costumeCount = manifestCases.filter((c) => c.entityKind === 'costume').length;
  const failedCount = activeRun?.suiteIds.includes(REFERENCE_FIDELITY_SUITE_ID)
    ? activeRun.trials.filter(
        (t) => t.status === 'infra_error' || t.status === 'cancelled' || t.status === 'error',
      ).length
    : 0;
  const quarantinedCount = activeRun?.suiteIds.includes(REFERENCE_FIDELITY_SUITE_ID)
    ? activeRun.trials.filter((t) => (t.quarantinedCrashCount ?? 0) > 0).length
    : 0;
  const inputsUnavailable =
    activeRun?.inputsState === 'preview_only' || activeRun?.inputsState === 'expired';
  const isBusy = running || Boolean(retryingTrialId);
  const canRescore = Boolean(
    evalQueueSupported &&
      activeRun &&
      !isBusy &&
      activeRun.suiteIds.includes(REFERENCE_FIDELITY_SUITE_ID) &&
      activeRun.trials.some(
        (t) =>
          t.status !== 'skipped' &&
          t.referenceFidelityAudit?.sourceCacheKey &&
          t.referenceFidelityAudit?.renderFileName,
      ),
  );
  const retryUnavailableNote = !evalQueueSupported
    ? 'Read-only preview mode: retries require the local Node server.'
    : activeRun?.inputsState === 'preview_only'
      ? 'Retry unavailable: run is preview-only (original inputs were not retained).'
      : activeRun?.inputsState === 'expired'
        ? 'Retry unavailable: staged inputs were cleaned up or expired.'
        : null;

  return html`
    <section
      id="evals-ref-fidelity-preflight"
      class="ref-preflight"
      aria-label="Reference Fidelity preflight status"
    >
      <en-alert
        id="evals-birefnet-status-alert"
        variant=${hasBiRefNet ? 'success' : 'warning'}
      >
        <div class="ref-preflight__body">
          <div>
            <strong>
              ${hasBiRefNet ? `BiRefNet Ready: ${biRefNetLabel}` : 'BiRefNet Unavailable — Cutout Arm Will Skip'}
            </strong>
            <div class="ref-preflight__detail">
              ${
                hasBiRefNet
                  ? `5-wave VRAM-batched shootout ready (${manifestCases.length} manifest cases: ${charCount} character, ${costumeCount} garment-only costume; ${availableCount}/${manifestCases.length} source image(s) on disk).`
                  : biRefNetDiagnostic
              }
            </div>
            ${
              activeRun?.inputsExpiresAt
                ? html`
                    <div class="ref-preflight__detail">
                      Staged inputs retained until ${new Date(activeRun.inputsExpiresAt).toLocaleString()}.
                    </div>
                  `
                : nothing
            }
            ${
              retryUnavailableNote && failedCount > 0
                ? html`
                    <div class="ref-preflight__detail">
                      ${retryUnavailableNote}
                    </div>
                  `
                : nothing
            }
          </div>
          <div class="ref-preflight__actions">
            <en-badge variant=${availableCount === manifestCases.length && manifestCases.length > 0 ? 'success' : 'neutral'} size="small">
              ${availableCount}/${manifestCases.length} fixtures on disk
            </en-badge>
            ${
              quarantinedCount > 0
                ? html`
                    <en-badge variant="warning" size="small" data-testid="evals-ref-quarantine-badge">
                      ${quarantinedCount} quarantined
                    </en-badge>
                  `
                : nothing
            }
            <en-button
              id="evals-ref-refresh-manifest-btn"
              size="small"
              variant="secondary"
              ?disabled=${!evalQueueSupported || isBusy}
              @click=${() => onRefreshManifest()}
            >
              Refresh Manifest
            </en-button>
            ${
              failedCount > 0 && onRetryFailed
                ? html`
                    <en-button
                      id="evals-ref-retry-failed-btn"
                      size="small"
                      variant="secondary"
                      ?loading=${Boolean(retryingTrialId)}
                      ?disabled=${!evalQueueSupported || inputsUnavailable || running}
                      @click=${() => onRetryFailed()}
                    >
                      Retry ${failedCount} error${failedCount === 1 ? '' : 's'}
                    </en-button>
                  `
                : nothing
            }
            <en-button
              id="evals-ref-rescore-btn"
              size="small"
              variant="secondary"
              ?disabled=${!canRescore}
              @click=${() => onRescoreRun()}
            >
              Re-score run
            </en-button>
          </div>
        </div>
      </en-alert>
    </section>
  `;
}

interface RefMatrixRowGroup {
  readonly key: string;
  readonly caseId: string;
  readonly entityLabel: string;
  readonly entityKind: 'character' | 'costume';
  readonly targetSettingSummary: string;
  readonly trialIndex: number;
  readonly seed: number;
  readonly byArm: ReadonlyMap<ReferenceFidelityArmId, EvalTrialRecord>;
}

function groupTrialsForMatrix(trials: readonly EvalTrialRecord[]): RefMatrixRowGroup[] {
  const groups = new Map<
    string,
    {
      caseId: string;
      entityLabel: string;
      entityKind: 'character' | 'costume';
      targetSettingSummary: string;
      trialIndex: number;
      seed: number;
      byArm: Map<ReferenceFidelityArmId, EvalTrialRecord>;
    }
  >();

  for (const trial of trials) {
    const audit = trial.referenceFidelityAudit;
    if (!audit) continue;
    const key = `${trial.caseId}::${trial.trialIndex}::${trial.seed}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        caseId: trial.caseId,
        entityLabel: audit.entityLabel,
        entityKind: audit.entityKind,
        targetSettingSummary: audit.targetSettingSummary,
        trialIndex: trial.trialIndex,
        seed: trial.seed,
        byArm: new Map(),
      };
      groups.set(key, group);
    }
    group.byArm.set(audit.armId, trial);
  }

  return Array.from(groups.entries()).map(([key, value]) => ({ key, ...value }));
}

interface MatrixCellOptions {
  readonly running?: boolean;
  readonly retryingTrialId?: string | null;
  readonly evalQueueSupported?: boolean;
  readonly inputsState?: EvalRunRecord['inputsState'];
  readonly onRetryTrial?: (trialId: string) => void;
  readonly onInspectTrial?: (trial: EvalTrialRecord) => void;
}

function renderMatrixInspectButton(
  trial: EvalTrialRecord,
  onInspectTrial: ((trial: EvalTrialRecord) => void) | undefined,
): TemplateResult | typeof nothing {
  if (!onInspectTrial || !trial.referenceFidelityAudit) return nothing;
  const audit = trial.referenceFidelityAudit;
  return html`
    <en-button
      data-testid="evals-ref-inspect-cell-btn"
      size="small"
      variant="secondary"
      aria-label=${`Inspect ${audit.entityLabel} · ${audit.armId} · Trial ${trial.trialIndex + 1}`}
      @click=${() => onInspectTrial(trial)}
    >
      Inspect
    </en-button>
  `;
}

function renderMatrixCell(
  trial: EvalTrialRecord | undefined,
  options?: MatrixCellOptions,
): TemplateResult {
  if (!trial?.referenceFidelityAudit) {
    return html`<div class="ref-matrix__empty">—</div>`;
  }
  const audit = trial.referenceFidelityAudit;

  if (trial.status === 'skipped') {
    return html`
      <div class="ref-matrix__cell--status">
        <en-badge variant="warning" size="small">Skipped</en-badge>
        <div class="ref-matrix__status-text">
          ${audit.skippedReason ?? trial.error ?? 'Skipped due to missing capability.'}
        </div>
        ${
          options?.onInspectTrial
            ? html`<div class="ref-matrix__actions">${renderMatrixInspectButton(trial, options.onInspectTrial)}</div>`
            : nothing
        }
      </div>
    `;
  }

  if (trial.status === 'infra_error' || trial.status === 'cancelled' || trial.status === 'error') {
    const isRetryingThis = options?.retryingTrialId === trial.id;
    const inputsUnavailable =
      options?.inputsState === 'preview_only' || options?.inputsState === 'expired';
    const evalQueueSupported = options?.evalQueueSupported ?? true;
    const isDisabled =
      !evalQueueSupported ||
      inputsUnavailable ||
      Boolean(options?.running) ||
      (Boolean(options?.retryingTrialId) && !isRetryingThis);
    const retryHint = !evalQueueSupported
      ? 'Read-only preview mode.'
      : options?.inputsState === 'preview_only'
        ? 'Retry unavailable: preview-only run.'
        : options?.inputsState === 'expired'
          ? 'Retry unavailable: inputs expired.'
          : null;
    const crashCount = trial.quarantinedCrashCount ?? 0;
    return html`
      <div class="ref-matrix__cell--status">
        <en-badge variant="danger" size="small">${trial.status === 'cancelled' ? 'Cancelled' : 'Infra Error'}</en-badge>
        ${
          crashCount > 0
            ? html`
                <en-badge variant="warning" size="small" data-testid="evals-ref-cell-quarantine-badge">
                  Quarantined (${crashCount})
                </en-badge>
              `
            : nothing
        }
        <div class="ref-matrix__status-text">
          ${trial.error ?? 'Render or derivation failed.'}
        </div>
        ${retryHint ? html`<div class="ref-matrix__status-text">${retryHint}</div>` : nothing}
        ${
          options?.onRetryTrial || options?.onInspectTrial
            ? html`
                <div class="ref-matrix__actions">
                  ${renderMatrixInspectButton(trial, options?.onInspectTrial)}
                  ${
                    options?.onRetryTrial
                      ? html`
                          <en-button
                            data-testid="evals-ref-retry-cell-btn"
                            size="small"
                            variant="secondary"
                            ?loading=${isRetryingThis}
                            ?disabled=${isDisabled}
                            @click=${() => options.onRetryTrial?.(trial.id)}
                          >
                            Retry
                          </en-button>
                        `
                      : nothing
                  }
                </div>
              `
            : nothing
        }
      </div>
    `;
  }

  const primaryScore =
    audit.entityKind === 'costume' ? audit.garmentFidelityNoul : audit.identityNoul;
  const primaryLabel = audit.entityKind === 'costume' ? 'Garment' : 'Identity';

  return html`
    <div class="ref-matrix__cell">
      <div class="ref-matrix__score-row">
        ${
          trial.status === 'preflight-only'
            ? html`<en-badge variant="neutral" size="small">Pending Wave 5</en-badge>`
            : html`
                <en-badge
                  variant=${trial.compositeScore >= 75 ? 'success' : trial.compositeScore >= 50 ? 'warning' : 'danger'}
                  size="small"
                >
                  ${trial.compositeScore.toFixed(1)}
                </en-badge>
              `
        }
        ${
          audit.armId !== 'no-ref' && typeof audit.identityLiftVsNoRef === 'number'
            ? html`<span class="ref-matrix__lift">Δ ${formatLift(audit.identityLiftVsNoRef)}</span>`
            : nothing
        }
      </div>

      <div class="ref-matrix__media-stack">
        ${
          audit.derivedRefUrl
            ? html`
                <div class="ref-matrix__media-item">
                  <div class="ref-matrix__media-label">Derived Plate (${audit.armId})</div>
                  <ideogram-expandable-image
                    src=${audit.derivedRefUrl}
                    alt=${`Derived ${audit.armId} plate for ${audit.entityLabel}`}
                    caption=${`${audit.entityLabel} · Derived Plate (${audit.armId})`}
                    data-ref-phase="derived-plate"
                    data-ref-arm-id=${audit.armId}
                    can-step
                  ></ideogram-expandable-image>
                </div>
              `
            : nothing
        }
        ${
          trial.imageUrl
            ? html`
                <div class="ref-matrix__media-item">
                  <div class="ref-matrix__media-label">Target Render</div>
                  <div class="ref-target-stage">
                    <ideogram-expandable-image
                      src=${trial.imageUrl}
                      alt=${`Target render for ${audit.entityLabel} using ${audit.armId}`}
                      caption=${`${audit.entityLabel} · Target Render (${audit.armId})`}
                      data-ref-phase="target-render"
                      data-ref-arm-id=${audit.armId}
                      can-step
                    >
                      ${renderTargetBBoxOverlay(trial)}
                    </ideogram-expandable-image>
                  </div>
                </div>
              `
            : nothing
        }
      </div>

      <div class="ref-matrix__metrics">
        <span class="ref-matrix__metric-label">${primaryLabel}</span><span>${formatNoul(primaryScore)}</span>
        ${
          audit.entityKind === 'costume' && audit.wearerCacheKey
            ? html`<span class="ref-matrix__metric-label">Face bleed</span><span>${formatNoul(audit.wearerFaceBleedNoul)}</span>`
            : nothing
        }
        <span class="ref-matrix__metric-label">BG bleed</span><span>${formatNoul(audit.backgroundBleedNoul)}</span>
        <span class="ref-matrix__metric-label">Frame bleed</span><span>${formatNoul(audit.framingBleedNoul)}</span>
        <span class="ref-matrix__metric-label">Layout leak</span><span>${formatNoul(audit.layoutLeakageNoul)}</span>
        <span class="ref-matrix__metric-label">OKLab Δc</span><span>${audit.oklabChromaDrift !== null && audit.oklabChromaDrift !== undefined ? audit.oklabChromaDrift.toFixed(3) : '—'}</span>
      </div>

      <details class="ref-matrix__lineage">
        <summary class="ref-matrix__lineage-summary">Lineage</summary>
        <div class="ref-matrix__lineage-body">
          ${
            audit.workflowKind
              ? html`<div>Graph: ${audit.workflowKind} (${audit.referenceImageCount ?? 0} ref)</div>`
              : nothing
          }
          ${audit.promptMode ? html`<div>Mode: ${audit.promptMode}</div>` : nothing}
          ${audit.promptSchemaKind ? html`<div>Prompt: ${audit.promptSchemaKind}</div>` : nothing}
          ${audit.resolvedBiRefNetNode ? html`<div>Node: ${audit.resolvedBiRefNetNode}</div>` : nothing}
          ${audit.resolvedBiRefNetModel ? html`<div>Model: ${audit.resolvedBiRefNetModel}</div>` : nothing}
          ${
            audit.phaseDurationsMs
              ? html`<div>Timing: derive ${audit.phaseDurationsMs.deriveMs ?? 0}ms${audit.phaseDurationsMs.expandMs ? ` · expand ${audit.phaseDurationsMs.expandMs}ms` : ''} · render ${audit.phaseDurationsMs.renderMs ?? 0}ms · probe ${audit.phaseDurationsMs.probeMs ?? 0}ms</div>`
              : nothing
          }
          ${
            audit.qwenExpandedPrompt
              ? html`<div class="ref-matrix__lineage-prompt">${audit.qwenExpandedPrompt}</div>`
              : audit.qwen4StandalonePrompt
                ? html`<div class="ref-matrix__lineage-prompt">${audit.qwen4StandalonePrompt}</div>`
                : nothing
          }
        </div>
      </details>

      ${
        options?.onInspectTrial
          ? html`<div class="ref-matrix__actions">${renderMatrixInspectButton(trial, options.onInspectTrial)}</div>`
          : nothing
      }
    </div>
  `;
}

export function renderReferenceFidelityMatrix(
  trials: readonly EvalTrialRecord[],
  options?: MatrixCellOptions,
): TemplateResult | typeof nothing {
  const groups = groupTrialsForMatrix(trials);
  if (groups.length === 0) return nothing;

  return html`
    <section
      id="evals-ref-fidelity-matrix"
      class="ref-matrix"
      aria-label="7-Column ReferenceMultiLatent Comparison Matrix"
    >
      <div class="ref-matrix__header">
        <h3 class="ref-matrix__title">7-Column ReferenceMultiLatent Comparison Matrix</h3>
        <span class="ref-matrix__subtitle">
          Stacked per cell: Source Crop · Derived RGB Plate (#808080 matte) · Target Render (Control T2I vs Qwen-expanded JSON remix vs Edit instruction_caption)
        </span>
      </div>
      <div class="ref-matrix__scroll">
        <en-table>
          <table>
            <thead>
              <tr>
                <th scope="col">Asset / Target / Seed</th>
                ${REFERENCE_FIDELITY_ARMS.map((arm) => html`<th scope="col">${arm.label}</th>`)}
              </tr>
            </thead>
            <tbody>
              ${groups.map((group) => {
                let rowSourceCropUrl: string | undefined;
                for (const t of group.byArm.values()) {
                  if (t.referenceFidelityAudit?.sourceCropUrl) {
                    rowSourceCropUrl = t.referenceFidelityAudit.sourceCropUrl;
                    break;
                  }
                }
                return html`
                  <tr
                    data-ref-case-id=${group.caseId}
                    @ideogram-image-step=${handleRefCaseImageStep}
                  >
                    <th scope="row" class="ref-matrix__row-header">
                      <div class="ref-matrix__row-meta">
                        <strong>${group.caseId}</strong>
                        <div>
                          <en-badge variant=${group.entityKind === 'costume' ? 'accent' : 'neutral'} size="small">
                            ${group.entityKind}
                          </en-badge>
                        </div>
                        <span class="ref-matrix__row-entity">${group.entityLabel}</span>
                        <span class="ref-matrix__row-target">→ ${group.targetSettingSummary}</span>
                        <span class="ref-matrix__row-seed">
                          Trial #${group.trialIndex + 1} · Seed ${group.seed}
                        </span>
                        ${
                          rowSourceCropUrl
                            ? html`
                                <div class="ref-matrix__media-item">
                                  <div class="ref-matrix__media-label">Source Crop</div>
                                  <ideogram-expandable-image
                                    src=${rowSourceCropUrl}
                                    alt=${`Source crop for ${group.entityLabel}`}
                                    caption=${`${group.entityLabel} · Source Crop`}
                                    data-ref-phase="source-crop"
                                  ></ideogram-expandable-image>
                                </div>
                              `
                            : nothing
                        }
                      </div>
                    </th>
                    ${REFERENCE_FIDELITY_ARMS.map(
                      (arm) => html`
                        <td class="ref-matrix__td">
                          ${renderMatrixCell(group.byArm.get(arm.id), options)}
                        </td>
                      `,
                    )}
                  </tr>
                `;
              })}
            </tbody>
          </table>
        </en-table>
      </div>
    </section>
  `;
}

function renderSwatchChips(hexes: readonly string[] | undefined): TemplateResult | typeof nothing {
  if (!hexes || hexes.length === 0) return nothing;
  return html`
    <div class="ref-inspect__swatch-list">
      ${hexes.map(
        (hex) => html`
          <span class="ref-inspect__swatch-chip" title=${hex}>
            <span
              class="ref-inspect__swatch-dot"
              aria-hidden="true"
              style=${`--swatch-bg:${hex};`}
            ></span>
            ${hex}
          </span>
        `,
      )}
    </div>
  `;
}

/**
 * Rich Inspector drawer section for Phase 4A (`reference-fidelity-v1`) trials,
 * mirroring the 5-column Comparison Matrix assets, probe metrics, OKLab swatches,
 * System 1 image counts, and graph/BiRefNet/Qwen4 lineage.
 */
export function renderReferenceFidelityTrialInspectSection(
  trial: EvalTrialRecord,
): TemplateResult | typeof nothing {
  const audit = trial.referenceFidelityAudit;
  if (!audit) return nothing;

  const primaryScore =
    audit.entityKind === 'costume' ? audit.garmentFidelityNoul : audit.identityNoul;
  const primaryLabel = audit.entityKind === 'costume' ? 'Garment Fidelity' : 'Visual Identity';
  const hasImages = Boolean(audit.sourceCropUrl || audit.derivedRefUrl || trial.imageUrl);

  return html`
    <section
      class="ref-inspect"
      data-testid="evals-ref-inspect-section"
      aria-label="Reference Fidelity Comparison Details"
    >
      <div class="ref-inspect__badges">
        <en-badge variant=${audit.entityKind === 'costume' ? 'accent' : 'neutral'} size="small">
          ${audit.entityKind}
        </en-badge>
        <en-badge variant="neutral" size="small">${audit.armId}</en-badge>
        ${
          audit.workflowKind
            ? html`
                <en-badge
                  variant=${audit.workflowKind === 'ReferenceMultiLatent' ? 'success' : 'neutral'}
                  size="small"
                >
                  ${audit.workflowKind} (${audit.referenceImageCount ?? 0} ref)
                </en-badge>
              `
            : nothing
        }
        ${
          audit.promptMode
            ? html`<en-badge variant="neutral" size="small">${audit.promptMode}</en-badge>`
            : nothing
        }
        ${
          audit.promptSchemaKind
            ? html`<en-badge variant="neutral" size="small">${audit.promptSchemaKind}</en-badge>`
            : nothing
        }
        ${
          audit.backdropHex
            ? html`<en-badge variant="neutral" size="small">matte ${audit.backdropHex}</en-badge>`
            : nothing
        }
      </div>

      <div class="ref-inspect__meta">
        <div><strong>Entity:</strong> ${audit.entityLabel} <span class="muted">(${audit.fixtureId})</span></div>
        <div><strong>Source setting:</strong> <span class="muted">${audit.sourceSettingSummary}</span></div>
        <div><strong>Target setting:</strong> <span class="muted">${audit.targetSettingSummary}</span></div>
        <div>
          <strong>Target BBox:</strong>
          <code class="ref-inspect__code">[${audit.targetBBox.join(', ')}]</code>
        </div>
      </div>

      ${
        hasImages
          ? html`
              <div class="ref-inspect__media-grid">
                ${
                  audit.sourceCropUrl
                    ? html`
                        <div class="compare-pane ref-inspect__media-pane">
                          <span class="compare-label">Source Crop</span>
                          <ideogram-expandable-image
                            class="compare-img"
                            src=${audit.sourceCropUrl}
                            alt=${`Source crop for ${audit.entityLabel}`}
                            caption=${`Source Crop · ${audit.entityLabel}`}
                          ></ideogram-expandable-image>
                        </div>
                      `
                    : nothing
                }
                ${
                  audit.derivedRefUrl
                    ? html`
                        <div class="compare-pane ref-inspect__media-pane">
                          <span class="compare-label">Derived Plate (${audit.armId})</span>
                          <ideogram-expandable-image
                            class="compare-img"
                            src=${audit.derivedRefUrl}
                            alt=${`Derived ${audit.armId} plate for ${audit.entityLabel}`}
                            caption=${`Derived Plate (${audit.armId}) · ${audit.entityLabel}`}
                          ></ideogram-expandable-image>
                        </div>
                      `
                    : nothing
                }
                ${
                  trial.imageUrl
                    ? html`
                        <div class="compare-pane ref-inspect__media-pane">
                          <span class="compare-label">Target Render</span>
                          <div class="ref-target-stage">
                            <ideogram-expandable-image
                              class="compare-img"
                              src=${trial.imageUrl}
                              alt=${`Target render for ${audit.entityLabel} using ${audit.armId}`}
                              caption=${`Target Render (${audit.armId}) · Seed ${trial.seed}`}
                            >
                              ${renderTargetBBoxOverlay(trial)}
                            </ideogram-expandable-image>
                          </div>
                        </div>
                      `
                    : nothing
                }
              </div>
            `
          : nothing
      }

      <div class="ref-inspect__metrics">
        <div><strong>${primaryLabel}:</strong> ${formatNoul(primaryScore)}</div>
        ${
          audit.armId !== 'no-ref' && typeof audit.identityLiftVsNoRef === 'number'
            ? html`<div><strong>Lift vs no-ref:</strong> ${formatLift(audit.identityLiftVsNoRef)}</div>`
            : nothing
        }
        ${
          audit.entityKind === 'costume' && audit.wearerCacheKey
            ? html`<div><strong>Wearer face bleed:</strong> ${formatNoul(audit.wearerFaceBleedNoul)}</div>`
            : nothing
        }
        <div><strong>BG bleed:</strong> ${formatNoul(audit.backgroundBleedNoul)}</div>
        <div><strong>Frame bleed:</strong> ${formatNoul(audit.framingBleedNoul)}</div>
        <div><strong>Layout leak:</strong> ${formatNoul(audit.layoutLeakageNoul)}</div>
        <div>
          <strong>OKLab Δc / ΔE:</strong>
          ${typeof audit.oklabChromaDrift === 'number' ? audit.oklabChromaDrift.toFixed(3) : '—'}
          /
          ${typeof audit.oklabFullDeltaE === 'number' ? audit.oklabFullDeltaE.toFixed(3) : '—'}
        </div>
      </div>

      ${
        audit.sourceSwatches?.length || audit.targetSwatches?.length
          ? html`
              <div class="ref-inspect__palettes">
                ${
                  audit.sourceSwatches?.length
                    ? html`<div><strong>Source palette:</strong> ${renderSwatchChips(audit.sourceSwatches)}</div>`
                    : nothing
                }
                ${
                  audit.targetSwatches?.length
                    ? html`<div><strong>Target palette:</strong> ${renderSwatchChips(audit.targetSwatches)}</div>`
                    : nothing
                }
              </div>
            `
          : nothing
      }

      <div class="ref-inspect__lineage">
        ${
          audit.imagesSentToJudge
            ? html`
                <div>
                  <strong>System 1 images sent:</strong>
                  identity=${audit.imagesSentToJudge.identity} (source crop + target crop) ·
                  wearerFaceBleed=${audit.imagesSentToJudge.wearerFaceBleed} ·
                  bleed=${audit.imagesSentToJudge.bleed} (full render only, no source image)
                </div>
              `
            : nothing
        }
        ${
          audit.phaseDurationsMs
            ? html`
                <div>
                  <strong>Timing:</strong>
                  derive ${audit.phaseDurationsMs.deriveMs ?? 0}ms ·
                  ${audit.phaseDurationsMs.expandMs ? `expand ${audit.phaseDurationsMs.expandMs}ms · ` : nothing}
                  render ${audit.phaseDurationsMs.renderMs ?? 0}ms ·
                  probe ${audit.phaseDurationsMs.probeMs ?? 0}ms
                </div>
              `
            : nothing
        }
        ${
          audit.resolvedBiRefNetNode || audit.resolvedBiRefNetModel
            ? html`
                <div>
                  <strong>BiRefNet:</strong>
                  ${audit.resolvedBiRefNetNode ?? '—'}
                  ${audit.resolvedBiRefNetModel ? ` (${audit.resolvedBiRefNetModel})` : ''}
                </div>
              `
            : nothing
        }
        ${
          audit.skippedReason
            ? html`<div><strong>Skipped reason:</strong> ${audit.skippedReason}</div>`
            : nothing
        }
      </div>

      ${
        audit.qwenExpandedPrompt
          ? html`
              <details class="ref-inspect__prompt-details">
                <summary class="ref-inspect__prompt-summary">Qwen4 Expanded Input JSON Prompt</summary>
                <pre class="ref-inspect__prompt-pre">${audit.qwenExpandedPrompt}</pre>
              </details>
            `
          : audit.qwen4StandalonePrompt
            ? html`
                <details class="ref-inspect__prompt-details">
                  <summary class="ref-inspect__prompt-summary">Qwen4 Standalone Isolation Prompt (legacy)</summary>
                  <pre class="ref-inspect__prompt-pre">${audit.qwen4StandalonePrompt}</pre>
                </details>
              `
            : nothing
      }
    </section>
  `;
}
