/**
 * Prompt & Abstraction Evaluation Workbench (`/evals`, `<ideogram-evals-app>`).
 * Standalone evaluation surface:
 *   - NOT linked from any other studio surface (`<ideogram-surface-nav>` remains untouched)
 *   - Links outbound to all 6 studio pages (`Form`, `Canvas`, `Boards`, `Canvas Pro`, `Boards Pro`, `Elements`)
 *   - Lists, filters, runs, and charts `pass@k` vs. `pass^k` across strategies with explicit Winner/Loser callouts
 *   - Persists runs & baselines directly to `evals-results/` (Git LFS for PNGs, Git text for JSON)
 */
import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import type { ChartDatum, ChartModel, ChartRenderer } from '@en-reve/primitives/templates/chart.js';
import { css, html, LitElement, nothing, svg } from 'lit';
import { parseIdeogramFormData } from '../form/ideogram-form-codec.js';
import {
  DEFAULT_COMPARE_PROMPT,
  DEFAULT_EXTRACTION_PROMPT,
  type HarvestFixturesApiResponse,
  type VisionQueueSnapshot,
  type VisionStatusResponse,
} from '../schema/harvest-types.js';
import type { LocalModelsStatus, MegapixelTier } from '../schema/ideogram-types.js';
import type { OllamaServiceStatus } from '../server/ollama-client.js';
import {
  DEFAULT_EVAL_SUCCESS_CRITERIA,
  EVAL_RUN_PRESETS,
  type EvalBatchMode,
  type EvalRunRecord,
  type EvalSeedPolicy,
  type EvalStimulusMode,
  type EvalStrategySummary,
  type EvalSuiteBaseline,
  type EvalTrackKind,
  type EvalTrialRecord,
} from '../state/eval-metrics.js';
import {
  type IdeogramEvalsBootstrap,
  type IdeogramEvalsSnapshot,
  IdeogramEvalsStore,
} from '../state/ideogram-evals-store.js';
import { SEED_MERGE_EVAL_FIXTURES } from '../state/seed-merge-eval-suite.js';
import { saveActiveCanvasSession } from '../state/workspace-storage.js';
import { observeAcceptedChange, observeLiveDraftInput } from './change-events.js';
import {
  clusteringPanelStyles,
  renderClusteringMatrix,
  renderClusteringPreflightBanner,
  renderClusteringTrialInspectSection,
} from './ideogram-evals-clustering-panel.js';
import {
  renderHarvestFixturesBanner,
  renderHarvestRollupTable,
  renderHarvestTrialInspectSection,
  renderVisionQueueStrip,
} from './ideogram-evals-harvest-panel.js';
import {
  multiRefPanelStyles,
  renderMultiRefMatrix,
  renderMultiRefPreflightBanner,
  renderMultiRefTrialInspectSection,
} from './ideogram-evals-multi-ref-panel.js';
import { formatQueueGpuStateLabel } from './ideogram-evals-queue-strip.js';
import {
  referenceFidelityPanelStyles,
  renderReferenceFidelityMatrix,
  renderReferenceFidelityPreflightBanner,
  renderReferenceFidelityTrialInspectSection,
} from './ideogram-evals-ref-panel.js';
import './ideogram-expandable-image.js';

const STUDIO_OUTBOUND_LINKS: readonly { readonly href: string; readonly label: string }[] = [
  { href: '/canvas-pro', label: 'Canvas Pro' },
  { href: '/boards-pro', label: 'Boards Pro' },
  { href: '/', label: 'Form' },
  { href: '/canvas', label: 'Canvas' },
  { href: '/boards', label: 'Boards' },
  { href: '/elements', label: 'Elements' },
];

function semanticScoreColor(value: number): string {
  if (value >= 80) return '#22c55e';
  if (value >= 60) return '#60a5fa';
  if (value >= 40) return '#f59e0b';
  return '#f87171';
}

function truncateChartLabel(label: string, max = 18): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

const renderActionableBarChart: ChartRenderer = (model: ChartModel) => {
  const width = 560;
  const height = 220;
  const padTop = 26;
  const padRight = 16;
  const padBottom = 46;
  const padLeft = 36;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const count = Math.max(1, model.data.length);
  const slotW = plotW / count;
  const barW = Math.min(54, Math.max(18, slotW * 0.62));
  const maxVal = Math.max(100, model.max);

  return svg`
    <svg
      viewBox="0 0 ${width} ${height}"
      role="img"
      aria-hidden="true"
      style="inline-size:100%;block-size:auto;display:block;overflow:visible;"
    >
      ${[0, 50, 100].map((tick) => {
        const y = padTop + plotH - (tick / maxVal) * plotH;
        return svg`
          <line
            x1=${padLeft}
            y1=${y}
            x2=${width - padRight}
            y2=${y}
            stroke="var(--en-color-line, currentColor)"
            stroke-opacity="0.35"
            stroke-dasharray=${tick === 0 ? '' : '3 3'}
          ></line>
          <text
            x=${padLeft - 6}
            y=${y + 4}
            text-anchor="end"
            font-size="10"
            fill="var(--en-color-text-muted, currentColor)"
          >${tick}%</text>
        `;
      })}
      ${model.data.map((datum, index) => {
        const clamped = Math.max(0, Math.min(maxVal, datum.value));
        const barH = Math.max(clamped > 0 ? 4 : 2, (clamped / maxVal) * plotH);
        const cx = padLeft + index * slotW + slotW / 2;
        const x = cx - barW / 2;
        const y = padTop + plotH - barH;
        const fill = semanticScoreColor(clamped);
        return svg`
          <g>
            <rect
              x=${x}
              y=${y}
              width=${barW}
              height=${barH}
              rx="4"
              fill=${fill}
              data-label=${`${datum.label}: ${Math.round(clamped)}%`}
            ></rect>
            <text
              x=${cx}
              y=${Math.max(14, y - 6)}
              text-anchor="middle"
              font-size="11"
              font-weight="600"
              fill="var(--en-color-text, currentColor)"
            >${Math.round(clamped)}%</text>
            <text
              x=${cx}
              y=${padTop + plotH + 18}
              text-anchor="middle"
              font-size="10"
              fill="var(--en-color-text-muted, currentColor)"
            >${truncateChartLabel(datum.label, count > 5 ? 12 : 18)}</text>
          </g>
        `;
      })}
    </svg>
  `;
};

export type EvalShootoutMetric =
  | 'passPowK'
  | 'avgCompositeScore'
  | 'bboxF1'
  | 'sidecarTagF1'
  | 'cooccurrenceF1';

export class IdeogramEvalsApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    configGuideOpen: { state: true },
    criteriaDrawerOpen: { state: true },
    promptReviewCaseId: { state: true },
    customPromptLabel: { state: true },
    customPromptStimulus: { state: true },
    customPromptJson: { state: true },
    chartMetric: { state: true },
    inspectedTrialId: { state: true },
    jsonPrettyPrint: { state: true },
    jsonEscape: { state: true },
    copiedJsonKey: { state: true },
    keepScreenAwake: { state: true },
    wakeLockActive: { state: true },
    wakeLockNote: { state: true },
    queueStripOffscreen: { state: true },
  };

  declare bootstrap?: IdeogramEvalsBootstrap;
  declare configGuideOpen: boolean;
  declare criteriaDrawerOpen: boolean;
  declare promptReviewCaseId: string | null;
  declare customPromptLabel: string;
  declare customPromptStimulus: EvalStimulusMode;
  declare customPromptJson: string;
  declare chartMetric: EvalShootoutMetric;
  declare inspectedTrialId: string | null;
  declare jsonPrettyPrint: boolean;
  declare jsonEscape: boolean;
  declare copiedJsonKey: string | null;
  declare keepScreenAwake: boolean;
  declare wakeLockActive: boolean;
  declare wakeLockNote: string | null;
  declare queueStripOffscreen: boolean;

  #store: IdeogramEvalsStore;
  #observer: SignalController<IdeogramEvalsSnapshot>;
  #bootstrapApplied = false;
  #remoteRefreshStarted = false;
  #copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  #queueStripObserver: IntersectionObserver | null = null;
  #observedQueueStripEl: Element | null = null;
  #topbarResizeObserver: ResizeObserver | null = null;
  #observedTopbarEl: HTMLElement | null = null;
  #topbarHeightPx = 44;
  #wakeLockSentinel: {
    readonly released?: boolean;
    release: () => Promise<void>;
    addEventListener: (type: 'release', listener: () => void) => void;
    removeEventListener?: (type: 'release', listener: () => void) => void;
  } | null = null;
  #wakeLockRequestInFlight = false;
  #wakeLockEpoch = 0;
  readonly #onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      void this.#syncWakeLock();
    }
  };
  readonly #onWakeLockRelease = (): void => {
    this.#wakeLockSentinel = null;
    this.wakeLockActive = false;
  };

  constructor() {
    super();
    this.configGuideOpen = false;
    this.criteriaDrawerOpen = false;
    this.promptReviewCaseId = null;
    this.customPromptLabel = '';
    this.customPromptStimulus = 'ollama-qwen4';
    this.customPromptJson = '';
    this.chartMetric = 'passPowK';
    this.inspectedTrialId = null;
    this.jsonPrettyPrint = true;
    this.jsonEscape = false;
    this.copiedJsonKey = null;
    this.keepScreenAwake = false;
    this.wakeLockActive = false;
    this.wakeLockNote = null;
    this.queueStripOffscreen = false;
    this.#store = new IdeogramEvalsStore();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.#copyResetTimer) {
      clearTimeout(this.#copyResetTimer);
      this.#copyResetTimer = null;
    }
    if (this.#queueStripObserver) {
      this.#queueStripObserver.disconnect();
      this.#queueStripObserver = null;
      this.#observedQueueStripEl = null;
    }
    if (this.#topbarResizeObserver) {
      this.#topbarResizeObserver.disconnect();
      this.#topbarResizeObserver = null;
      this.#observedTopbarEl = null;
    }
    if (typeof window !== 'undefined' && this.#beforeUnloadAttached) {
      window.removeEventListener('beforeunload', this.#onBeforeUnload);
      this.#beforeUnloadAttached = false;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.#onVisibilityChange);
    }
    this.#store.disconnectLiveQueue();
    void this.#releaseWakeLock();
  }

  static override styles = [
    css`
    :host {
      display: flex;
      flex-direction: column;
      min-block-size: 100dvh;
      background: var(--en-color-canvas, Canvas);
      color: var(--en-color-text, CanvasText);
      font-family: var(--en-font-ui-family, system-ui, -apple-system, sans-serif);
      -webkit-font-smoothing: antialiased;
    }

    .evals-card-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .evals-card-header__controls {
      display: flex;
      align-items: end;
      gap: 0.5rem;
      flex-wrap: wrap;
    }

    .topbar {
      position: sticky;
      inset-block-start: 0;
      z-index: 25;
      min-block-size: 2.75rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 0.6rem;
      padding: 0.35rem 0.9rem;
      background: var(--en-color-surface, Canvas);
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
    }

    .topbar-left,
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-wrap: wrap;
    }

    .queue-sticky-bar {
      position: fixed;
      inset-block-start: var(--evals-topbar-height, 2.75rem);
      inset-inline: 0;
      z-index: 24;
      min-block-size: 2.75rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.35rem 0.9rem;
      background: var(--en-color-surface, Canvas);
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      box-shadow: 0 2px 8px oklch(0 0 0 / 0.08);
    }

    .queue-sticky-bar__meta {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-width: 0;
      flex: 0 1 auto;
      flex-wrap: wrap;
    }

    .queue-sticky-bar__label {
      font-size: 0.875rem;
      font-weight: 600;
      white-space: nowrap;
    }

    .queue-sticky-bar__detail {
      font-size: 0.8125rem;
      color: var(--en-color-text-muted, #64748b);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .queue-sticky-bar__progress {
      flex: 1 1 12rem;
      min-width: 8rem;
    }

    .queue-sticky-bar__actions {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-shrink: 0;
    }

    .brand-title {
      font-size: 0.9rem;
      font-weight: 700;
      letter-spacing: -0.01em;
      margin: 0;
    }

    .outbound-nav {
      display: flex;
      align-items: center;
      gap: 0.25rem;
      flex-wrap: wrap;
      padding-inline-start: 0.5rem;
      border-inline-start: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
    }

    .outbound-link {
      display: inline-flex;
      align-items: center;
      padding: 0.22rem 0.55rem;
      border-radius: var(--en-radius-control, 6px);
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      text-decoration: none;
      font-size: 0.78rem;
      font-weight: 500;
    }

    .outbound-link:hover,
    .outbound-link:focus-visible {
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.08));
      color: var(--en-color-text, CanvasText);
    }

    .workbench {
      max-inline-size: 92rem;
      inline-size: 100%;
      margin: 0 auto;
      padding: 1rem 1.25rem 2.5rem;
      display: grid;
      gap: 1rem;
      box-sizing: border-box;
    }

    .runner-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
      align-items: flex-end;
    }

    .runner-field {
      flex: 0 1 auto;
      min-inline-size: 7.5rem;
    }

    .runner-field--wide {
      flex: 1 1 13rem;
      min-inline-size: 11rem;
    }

    .analytics-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr));
      gap: 1rem;
    }

    .verdict-strip {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
      gap: 0.75rem;
    }

    .verdict-card {
      padding: 0.75rem 0.9rem;
      border-radius: var(--en-radius-container, 10px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface, Canvas);
      display: grid;
      gap: 0.35rem;
    }

    .verdict-card--winner {
      border-color: color-mix(in srgb, var(--en-color-success-text, #22c55e) 55%, transparent);
    }

    .verdict-card--loser {
      border-color: color-mix(in srgb, var(--en-color-danger-text, #ef4444) 50%, transparent);
    }

    .matrix-wrap {
      overflow-x: auto;
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      border-radius: var(--en-radius-container, 10px);
      background: var(--en-color-surface, Canvas);
    }

    table.eval-table {
      inline-size: 100%;
      border-collapse: collapse;
      font-size: 0.82rem;
      font-variant-numeric: tabular-nums;
    }

    table.eval-table th,
    table.eval-table td {
      padding: 0.6rem 0.75rem;
      text-align: start;
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.14));
      vertical-align: middle;
    }

    table.eval-table th {
      font-size: 0.74rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .muted {
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      font-size: 0.78rem;
      margin: 0;
    }

    #evals-trial-drawer {
      --en-overlay-max-inline-size: min(56rem, 96vw);
    }

    #evals-trial-drawer::part(surface) {
      inline-size: min(56rem, calc(100vw - var(--en-space-8, 2rem)));
    }

    #evals-trial-drawer::part(body) {
      min-inline-size: 0;
    }

    .drawer-body {
      container-type: inline-size;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 0.9rem;
      padding: 0.5rem 0;
      min-inline-size: 0;
    }

    .drawer-body > * {
      min-inline-size: 0;
    }

    .trial-card {
      padding: 0.75rem;
      border-radius: 8px;
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 0.55rem;
      min-inline-size: 0;
    }

    .trial-card > * {
      min-inline-size: 0;
    }

    .harvest-inspect-section {
      min-inline-size: 0;
      overflow-wrap: anywhere;
    }

    .harvest-inspect-section > * {
      min-inline-size: 0;
    }

    .harvest-table-wrap {
      inline-size: 100%;
      max-inline-size: 100%;
      min-inline-size: 0;
      overflow-x: auto;
    }

    .harvest-table {
      inline-size: 100%;
      border-collapse: collapse;
      font-size: 0.78rem;
      overflow-wrap: anywhere;
    }

    .harvest-table th,
    .harvest-table td {
      vertical-align: top;
    }

    .score-breakdown {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 0.35rem;
      padding: 0.55rem;
      border-radius: 6px;
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      min-inline-size: 0;
    }

    .score-breakdown-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 0.5rem;
      font-size: 0.78rem;
      min-inline-size: 0;
    }

    .score-breakdown-row > span {
      min-inline-size: 0;
      overflow-wrap: anywhere;
    }

    .score-breakdown-row > en-badge {
      flex-shrink: 0;
    }

    @container (max-width: 520px) {
      .score-breakdown-row {
        flex-wrap: wrap;
        gap: 0.25rem 0.5rem;
      }

      .harvest-table--stack,
      .harvest-table--stack tbody,
      .harvest-table--stack tr,
      .harvest-table--stack th,
      .harvest-table--stack td {
        display: block;
        inline-size: 100%;
      }

      .harvest-table--stack thead {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
      }

      .harvest-table--stack tr {
        padding-block: 0.4rem;
      }

      .harvest-table--stack td,
      .harvest-table--stack th {
        padding: 0.15rem 0 !important;
      }

      .harvest-table--stack td[data-label]::before {
        content: attr(data-label) ': ';
        font-weight: 600;
        opacity: 0.75;
      }
    }

    .compare-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
      gap: 0.6rem;
    }

    .compare-pane {
      display: grid;
      gap: 0.3rem;
      align-content: start;
    }

    .compare-label {
      font-size: 0.72rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .compare-img {
      inline-size: 100%;
      aspect-ratio: 4 / 3;
      object-fit: cover;
      border-radius: 6px;
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.08));
    }

    .guide-section {
      display: grid;
      gap: 0.35rem;
      padding-block-end: 0.75rem;
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.14));
    }

    .guide-section:last-child {
      border-block-end: none;
    }

    .guide-section h3 {
      margin: 0;
      font-size: 0.88rem;
    }

    .guide-section p,
    .guide-section li {
      margin: 0;
      font-size: 0.8rem;
      line-height: 1.45;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .guide-section ul {
      margin: 0.15rem 0 0;
      padding-inline-start: 1.15rem;
      display: grid;
      gap: 0.25rem;
    }

    pre.json-preview {
      margin: 0;
      padding: 0.65rem;
      border-radius: 6px;
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.06));
      font-size: 0.74rem;
      min-inline-size: 0;
      max-inline-size: 100%;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      overflow-x: auto;
      max-block-size: 14rem;
    }

    .json-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
    }

    .json-toolbar-controls {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      flex-wrap: wrap;
    }

    .json-pane-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
    }

    .trial-tabs {
      inline-size: 100%;
      min-inline-size: 0;
    }

    a.canvas-link-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.25rem;
      min-block-size: 1.9rem;
      padding: 0.25rem 0.65rem;
      border-radius: 6px;
      font-size: 0.78rem;
      font-weight: 600;
      line-height: 1.2;
      text-decoration: none;
      color: var(--en-color-text, currentColor);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.08));
      cursor: pointer;
    }

    a.canvas-link-btn--ghost {
      border-color: transparent;
      background: transparent;
    }

    a.canvas-link-btn:hover:not([aria-disabled='true']) {
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.14));
      border-color: var(--en-color-line, oklch(0.5 0 0 / 0.36));
    }

    a.canvas-link-btn:focus-visible {
      outline: 2px solid var(--en-color-focus, #60a5fa);
      outline-offset: 2px;
    }

    a.canvas-link-btn[aria-disabled='true'] {
      opacity: 0.45;
      cursor: not-allowed;
      pointer-events: none;
    }
  `,
    referenceFidelityPanelStyles,
    multiRefPanelStyles,
    clusteringPanelStyles,
  ];

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('bootstrap') && this.bootstrap && !this.#bootstrapApplied) {
      this.#bootstrapApplied = true;
      this.#store = new IdeogramEvalsStore(this.bootstrap);
      this.#observer = new SignalController(this, () => this.#store.snapshot.get());
    }
  }

  protected override firstUpdated(): void {
    if (typeof window !== 'undefined' && !this.#remoteRefreshStarted) {
      this.#remoteRefreshStarted = true;
      try {
        this.keepScreenAwake = window.localStorage.getItem('ideogram:evals-wake-lock:v1') === '1';
      } catch {
        // Ignore unavailable localStorage
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this.#onVisibilityChange);
      }
      void this.#refreshBackendAndDiskState();
      void this.#store.refreshQueueSnapshot().then(() => {
        this.#store.connectLiveQueue();
      });
      void this.#syncWakeLock();
    }
  }

  #beforeUnloadAttached = false;
  readonly #onBeforeUnload = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
    event.returnValue = '';
  };

  #syncBeforeUnloadGuard(): void {
    if (typeof window === 'undefined') return;
    const uploading = this.#store.snapshot.get().clientSubmissionPhase !== 'idle';
    if (uploading && !this.#beforeUnloadAttached) {
      window.addEventListener('beforeunload', this.#onBeforeUnload);
      this.#beforeUnloadAttached = true;
    } else if (!uploading && this.#beforeUnloadAttached) {
      window.removeEventListener('beforeunload', this.#onBeforeUnload);
      this.#beforeUnloadAttached = false;
    }
  }

  #syncTopbarHeightObserver(): void {
    const topbarEl = this.renderRoot.querySelector('.topbar') as HTMLElement | null;
    if (topbarEl === this.#observedTopbarEl) return;
    this.#topbarResizeObserver?.disconnect();
    this.#topbarResizeObserver = null;
    this.#observedTopbarEl = topbarEl;
    if (!topbarEl) return;

    const applyHeight = (height: number): void => {
      const next = Math.max(0, Math.ceil(height));
      if (next <= 0 || next === this.#topbarHeightPx) return;
      this.#topbarHeightPx = next;
      this.style.setProperty('--evals-topbar-height', `${next}px`);
      // Rebuild the queue-strip IntersectionObserver so its rootMargin matches the new header height
      this.#observedQueueStripEl = null;
      this.#syncQueueStripObserver();
    };

    const initialHeight = topbarEl.getBoundingClientRect().height;
    if (initialHeight > 0) {
      this.#topbarHeightPx = Math.ceil(initialHeight);
      this.style.setProperty('--evals-topbar-height', `${this.#topbarHeightPx}px`);
    }

    if (typeof ResizeObserver === 'undefined') return;
    this.#topbarResizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const borderBoxHeight = entry.borderBoxSize?.[0]?.blockSize;
      applyHeight(borderBoxHeight ?? topbarEl.getBoundingClientRect().height);
    });
    this.#topbarResizeObserver.observe(topbarEl);
  }

  #syncQueueStripObserver(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    const stripEl = this.renderRoot.querySelector('ideogram-evals-queue-strip');
    if (stripEl === this.#observedQueueStripEl) return;
    this.#queueStripObserver?.disconnect();
    this.#queueStripObserver = null;
    this.#observedQueueStripEl = stripEl;
    if (!stripEl) {
      this.queueStripOffscreen = false;
      return;
    }
    const headerHeight = this.#topbarHeightPx;
    this.#queueStripObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        const scrolledPast =
          !entry.isIntersecting && entry.boundingClientRect.bottom <= headerHeight + 4;
        if (this.queueStripOffscreen !== scrolledPast) {
          this.queueStripOffscreen = scrolledPast;
        }
      },
      { rootMargin: `-${headerHeight}px 0px 0px 0px`, threshold: 0 },
    );
    this.#queueStripObserver.observe(stripEl);
  }

  protected override updated(): void {
    this.#syncBeforeUnloadGuard();
    this.#syncTopbarHeightObserver();
    this.#syncQueueStripObserver();
    void this.#syncWakeLock();
  }

  #setKeepScreenAwake(enabled: boolean): void {
    this.keepScreenAwake = enabled;
    this.wakeLockNote = null;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem('ideogram:evals-wake-lock:v1', enabled ? '1' : '0');
      } catch {
        // Ignore unavailable localStorage
      }
    }
    if (!enabled) {
      void this.#releaseWakeLock();
      return;
    }
    const nav =
      typeof navigator !== 'undefined'
        ? (navigator as Navigator & {
            readonly wakeLock?: {
              readonly request?: (type: 'screen') => Promise<{
                readonly released?: boolean;
                release: () => Promise<void>;
                addEventListener: (type: 'release', listener: () => void) => void;
                removeEventListener?: (type: 'release', listener: () => void) => void;
              }>;
            };
          })
        : null;
    if (!nav?.wakeLock || typeof nav.wakeLock.request !== 'function') {
      this.wakeLockNote = 'Wake Lock API unavailable in this browser.';
      return;
    }
    void this.#syncWakeLock();
  }

  async #syncWakeLock(): Promise<void> {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const isRunning = this.#store.snapshot.get().runnerProgress.phase === 'running';
    const shouldHold = this.keepScreenAwake && isRunning && document.visibilityState === 'visible';
    if (!shouldHold) {
      if (this.#wakeLockSentinel || this.wakeLockActive) {
        await this.#releaseWakeLock();
      }
      return;
    }
    if (this.#wakeLockSentinel || this.#wakeLockRequestInFlight) return;
    const nav = navigator as Navigator & {
      readonly wakeLock?: {
        readonly request?: (type: 'screen') => Promise<{
          readonly released?: boolean;
          release: () => Promise<void>;
          addEventListener: (type: 'release', listener: () => void) => void;
          removeEventListener?: (type: 'release', listener: () => void) => void;
        }>;
      };
    };
    if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
      this.wakeLockNote = 'Wake Lock API unavailable in this browser.';
      return;
    }
    const requestEpoch = this.#wakeLockEpoch;
    this.#wakeLockRequestInFlight = true;
    try {
      const sentinel = await nav.wakeLock.request('screen');
      const stillNeeded =
        requestEpoch === this.#wakeLockEpoch &&
        this.keepScreenAwake &&
        this.#store.snapshot.get().runnerProgress.phase === 'running' &&
        document.visibilityState === 'visible' &&
        this.isConnected;
      if (!stillNeeded) {
        await sentinel.release().catch(() => undefined);
        return;
      }
      sentinel.addEventListener('release', this.#onWakeLockRelease);
      this.#wakeLockSentinel = sentinel;
      this.wakeLockActive = true;
      this.wakeLockNote = null;
    } catch (error) {
      this.wakeLockActive = false;
      this.wakeLockNote =
        error instanceof Error && error.message
          ? `Wake Lock rejected: ${error.message}`
          : 'Wake Lock request was denied by the browser.';
    } finally {
      this.#wakeLockRequestInFlight = false;
    }
  }

  async #releaseWakeLock(): Promise<void> {
    this.#wakeLockEpoch += 1;
    const sentinel = this.#wakeLockSentinel;
    this.#wakeLockSentinel = null;
    this.wakeLockActive = false;
    if (!sentinel) return;
    sentinel.removeEventListener?.('release', this.#onWakeLockRelease);
    await sentinel.release().catch(() => undefined);
  }

  async #refreshBackendAndDiskState(): Promise<void> {
    try {
      const [modelsRes, ollamaRes, runsRes, visionStatusRes, visionQueueRes, fixturesRes] =
        await Promise.all([
          fetch('/api/models').catch(() => null),
          fetch('/api/ollama/status').catch(() => null),
          fetch('/api/evals/runs').catch(() => null),
          fetch('/api/vision/status').catch(() => null),
          fetch('/api/vision/queue').catch(() => null),
          fetch('/api/evals/harvest-fixtures').catch(() => null),
        ]);
      if (modelsRes?.ok) {
        this.#store.setModelsStatus((await modelsRes.json()) as LocalModelsStatus);
      }
      if (ollamaRes?.ok) {
        this.#store.setOllamaStatus((await ollamaRes.json()) as OllamaServiceStatus);
      }
      if (runsRes?.ok) {
        const data = (await runsRes.json()) as {
          readonly runs: readonly EvalRunRecord[];
          readonly baselines: Readonly<Record<string, EvalSuiteBaseline>>;
        };
        this.#store.hydrateFromDisk(data);
      }
      if (visionStatusRes?.ok) {
        this.#store.setVisionStatus((await visionStatusRes.json()) as VisionStatusResponse);
      }
      if (visionQueueRes?.ok) {
        this.#store.setVisionQueueSnapshot((await visionQueueRes.json()) as VisionQueueSnapshot);
      }
      if (fixturesRes?.ok) {
        this.#store.setFixturesResponse((await fixturesRes.json()) as HarvestFixturesApiResponse);
      }
      await Promise.all([
        this.#store.refreshReferenceManifest(),
        this.#store.refreshMultiRefManifest(),
        this.#store.refreshClusteringManifest(),
        this.#store.reattachActiveHarvestRun(),
      ]);
    } catch {
      // Non-fatal
    }
  }

  #exportActiveRun(run: EvalRunRecord): void {
    if (typeof window === 'undefined') return;
    const blob = new Blob([`${JSON.stringify(run, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${run.runId}.eval-run.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  #prepareTrialCanvasSession(trial: EvalTrialRecord, source: 'after' | 'before' = 'after'): void {
    if (typeof window === 'undefined') return;
    try {
      const promptJson =
        source === 'before' ? (trial.beforePrompt ?? trial.compiledPrompt) : trial.compiledPrompt;
      if (!promptJson) return;
      const fd = new FormData();
      fd.set('prompt_json', promptJson);
      const parsed = parseIdeogramFormData(fd);
      const fixtureId = trial.harvestAudit?.fixtureId;
      const fixture = fixtureId
        ? this.#store.snapshot
            .get()
            .fixturesResponse?.fixtures.find((f) => f.fixtureId === fixtureId)
        : undefined;
      const hasDims = fixture && fixture.normalizedWidth > 0 && fixture.normalizedHeight > 0;
      const draft = {
        ...parsed.draft,
        generation: {
          ...parsed.draft.generation,
          ...(hasDims
            ? {
                width: String(fixture.normalizedWidth),
                height: String(fixture.normalizedHeight),
              }
            : {}),
          ...(Number.isFinite(trial.seed) ? { seed: String(trial.seed) } : {}),
        },
      };
      saveActiveCanvasSession({
        version: 1,
        savedAt: new Date().toISOString(),
        presetId: 'custom',
        draft,
        activeFrameId: null,
        activeSavedPromptId: null,
        selectionKind: 'scene',
        selectedElementId: null,
        inspectorTab: 'design',
        placeholderOverride: 'auto',
        deconstructionMode: 'ghost-deconstruct',
        referenceAssets: [],
        abstractMeta: undefined,
      });
    } catch {
      // Fall through to native navigation
    }
  }

  #handleTrialSurfaceLinkClick(
    event: MouseEvent,
    trial: EvalTrialRecord,
    disabled: boolean,
    source: 'after' | 'before' = 'after',
  ): void {
    if (disabled) {
      event.preventDefault();
      return;
    }
    this.#prepareTrialCanvasSession(trial, source);
  }

  #resolveSeedMergeMeta(trial: EvalTrialRecord): EvalTrialRecord['seedMergeMeta'] {
    if (trial.seedMergeMeta) return trial.seedMergeMeta;
    const suffix = `_${trial.trialIndex}`;
    const matched = SEED_MERGE_EVAL_FIXTURES.find(
      (f) => f.caseId === trial.caseId && trial.id.endsWith(`_${f.id}${suffix}`),
    );
    if (!matched) return undefined;
    return {
      fixtureId: matched.id,
      fixtureTitle: matched.title,
      mode: matched.mode,
      seed: matched.seed,
      ...(matched.previousSeed ? { previousSeed: matched.previousSeed } : {}),
      ...(matched.targetElementId ? { targetElementId: matched.targetElementId } : {}),
      allowBboxSuggestions: Boolean(matched.allowBboxSuggestions),
    };
  }

  #formatJsonListing(raw: string): string {
    let formatted = raw;
    try {
      const parsed: unknown = JSON.parse(raw);
      formatted = this.jsonPrettyPrint ? JSON.stringify(parsed, null, 2) : JSON.stringify(parsed);
    } catch {
      // Keep raw string when not valid JSON
    }
    return this.jsonEscape ? formatted.replace(/"/g, '\\"') : formatted;
  }

  async #copyJsonText(key: string, text: string): Promise<void> {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      this.copiedJsonKey = key;
      if (this.#copyResetTimer) clearTimeout(this.#copyResetTimer);
      this.#copyResetTimer = setTimeout(() => {
        this.copiedJsonKey = null;
        this.#copyResetTimer = null;
      }, 1500);
    } catch {
      // Non-fatal
    }
  }

  #renderJsonToolbar() {
    return html`
      <div class="json-toolbar" role="toolbar" aria-label="JSON display options">
        <span class="compare-label">JSON Payloads</span>
        <div class="json-toolbar-controls">
          <en-toggle-button
            size="small"
            data-testid="evals-json-pretty-toggle"
            .pressed=${this.jsonPrettyPrint}
            @en-change=${(event: Event) =>
              observeAcceptedChange<
                HTMLElement & { pressed: boolean | 'mixed' },
                boolean | 'mixed'
              >(
                event,
                (host) => host.pressed,
                (proposed) => {
                  this.jsonPrettyPrint = proposed === true;
                },
              )}
          >
            Pretty Print
          </en-toggle-button>
          <en-toggle-button
            size="small"
            data-testid="evals-json-escape-toggle"
            .pressed=${this.jsonEscape}
            @en-change=${(event: Event) =>
              observeAcceptedChange<
                HTMLElement & { pressed: boolean | 'mixed' },
                boolean | 'mixed'
              >(
                event,
                (host) => host.pressed,
                (proposed) => {
                  this.jsonEscape = proposed === true;
                },
              )}
          >
            Escape
          </en-toggle-button>
        </div>
      </div>
    `;
  }

  #renderJsonPane(label: string, raw: string, key: string, ariaLabel: string) {
    const formatted = this.#formatJsonListing(raw);
    const copied = this.copiedJsonKey === key;
    return html`
      <div class="compare-pane">
        <div class="json-pane-header">
          <span class="compare-label">${label}</span>
          <en-button
            size="small"
            variant="ghost"
            data-copy-json=${key}
            @click=${() => void this.#copyJsonText(key, formatted)}
          >
            ${copied ? 'Copied' : 'Copy'}
          </en-button>
        </div>
        <pre class="json-preview" tabindex="0" aria-label=${ariaLabel}>${formatted}</pre>
      </div>
    `;
  }

  #trialTabLabel(trial: EvalTrialRecord): string {
    const meta = this.#resolveSeedMergeMeta(trial);
    const mark =
      trial.status === 'passed' || trial.status === 'preflight-only'
        ? '✓'
        : trial.status === 'infra_error'
          ? '!'
          : '✗';
    if (meta) {
      const modeLabel = meta.mode === 'replace' ? 'Replace' : 'Apply';
      return `${modeLabel} #${trial.trialIndex + 1} · ${mark}`;
    }
    if (trial.harvestAudit?.fixtureId) {
      return `${trial.harvestAudit.fixtureId} #${trial.trialIndex + 1} · ${mark}`;
    }
    return trial.seed > 0
      ? `Trial #${trial.trialIndex + 1} (Seed ${trial.seed}) · ${mark}`
      : `Trial #${trial.trialIndex + 1} · ${mark}`;
  }

  #trialHeadingLabel(trial: EvalTrialRecord): string {
    const meta = this.#resolveSeedMergeMeta(trial);
    if (meta) {
      return `${meta.fixtureTitle} · Trial #${trial.trialIndex + 1}`;
    }
    return trial.seed > 0
      ? `Trial #${trial.trialIndex + 1} · Seed ${trial.seed}`
      : `Trial #${trial.trialIndex + 1}`;
  }

  #buildShootoutChartData(
    summaries: readonly EvalStrategySummary[],
    activeRun: EvalRunRecord | null,
  ): ChartDatum[] {
    const metric = this.chartMetric;
    return summaries.slice(0, 10).map((s) => {
      const key = `${s.caseId}::${s.strategyId}::${s.modelId ?? ''}`;
      let raw = s.passPowK * 100;
      if (metric === 'avgCompositeScore') {
        raw = s.avgCompositeScore;
      } else if (
        (metric === 'bboxF1' || metric === 'sidecarTagF1' || metric === 'cooccurrenceF1') &&
        activeRun
      ) {
        const matching = activeRun.trials
          .filter(
            (t) =>
              t.suiteId === s.suiteId &&
              t.caseId === s.caseId &&
              t.strategyId === s.strategyId &&
              (t.modelId ?? '') === (s.modelId ?? ''),
          )
          .map((t) => {
            const a = t.harvestAudit;
            if (!a) return null;
            return metric === 'bboxF1'
              ? a.bboxF1
              : metric === 'sidecarTagF1'
                ? a.sidecarTagF1
                : a.cooccurrenceF1;
          })
          .filter((v): v is number => typeof v === 'number');
        raw =
          matching.length > 0
            ? (matching.reduce((acc, v) => acc + v, 0) / matching.length) * 100
            : 0;
      }
      return {
        key,
        label: s.modelId ? `${s.modelId}` : s.strategyLabel,
        value: Math.round(raw),
      };
    });
  }

  #buildTrendChartData(runs: readonly EvalRunRecord[]): ChartDatum[] {
    return [...runs]
      .slice(0, 8)
      .reverse()
      .map((r, idx) => {
        const avgPassPow =
          r.summaries.length > 0
            ? r.summaries.reduce((acc, s) => acc + s.passPowK, 0) / r.summaries.length
            : 0;
        return {
          key: r.runId,
          label: `Run #${idx + 1} (${r.runId.slice(-4)})`,
          value: Math.round(avgPassPow * 100),
        };
      });
  }

  #buildActionableSummary(
    run: EvalRunRecord,
    summaries: readonly EvalStrategySummary[],
    baselines: Readonly<Record<string, EvalSuiteBaseline>>,
  ): {
    readonly variant: 'success' | 'warning' | 'danger' | 'info';
    readonly headline: string;
    readonly guidance: string;
  } {
    const regressions = summaries.filter((s) => s.verdict === 'regression');
    const losers = summaries.filter((s) => s.verdict === 'loser');
    const winners = summaries.filter((s) => s.verdict === 'winner');
    const renderedCount = run.trials.filter((t) => Boolean(t.imageUrl)).length;
    const llmCount = run.trials.filter(
      (t) => t.llmProvider === 'ollama-qwen4' || t.llmProvider === 'comfy-magic-prompt',
    ).length;
    const totalSec = (run.trials.reduce((acc, t) => acc + t.durationMs, 0) / 1000).toFixed(1);
    const hasPinnedBaseline = run.suiteIds.some((id) => Boolean(baselines[id]));

    const worst = regressions[0];
    if (worst) {
      return {
        variant: 'danger',
        headline: `${regressions.length} regression(s) vs. pinned baseline — worst: ${worst.strategyLabel} (${Math.round(worst.passPowK * 100)}% pass^${worst.targetK}).`,
        guidance: `Inspect the regressed trial's Before/After diff and generated images before shipping prompt or compiler changes (${llmCount} LLM runs, ${renderedCount} ComfyUI renders, ${totalSec}s).`,
      };
    }

    if (losers.length > 0) {
      const top = winners[0];
      return {
        variant: 'warning',
        headline: top
          ? `Winner: ${top.strategyLabel} (${Math.round(top.passPowK * 100)}% pass^${top.targetK}, ${Math.round(top.avgCompositeScore)}/100) · ${losers.length} strategy underperformed.`
          : `${losers.length} strategy underperformed across ${run.trials.length} trial(s).`,
        guidance:
          renderedCount === 0
            ? `No ComfyUI images rendered (${run.config.batchMode}). Switch to "VRAM Two-Phase" or click Inspect → "Generate Image(s) via ComfyUI" to visually verify quality.`
            : `Compare Before/After images in Inspect to see why lower-scoring strategies lost (${llmCount} LLM runs, ${renderedCount} renders, ${totalSec}s).`,
      };
    }

    const top = winners[0] ?? summaries[0];
    return {
      variant: renderedCount > 0 ? 'success' : 'info',
      headline: top
        ? `All ${summaries.length} strategies passed — top: ${top.strategyLabel} (${Math.round(top.passPowK * 100)}% pass^${top.targetK}, ${Math.round(top.avgCompositeScore)}/100).`
        : `Completed ${run.trials.length} trial(s) in ${totalSec}s.`,
      guidance:
        renderedCount === 0
          ? `Schema & LLM checks completed (${llmCount} LLM runs, ${totalSec}s). To compare actual image quality over time, ensure ComfyUI is reachable and run in "VRAM Two-Phase" mode or click Inspect → "Generate Image(s)".`
          : hasPinnedBaseline
            ? `Rendered ${renderedCount} image(s) with ${llmCount} LLM call(s) in ${totalSec}s. No regressions against your pinned baseline.`
            : `Rendered ${renderedCount} image(s) with ${llmCount} LLM call(s) in ${totalSec}s. Click "Pin Baseline" above the results table to lock these scores for future regression detection.`,
    };
  }

  protected override render() {
    const snap = this.#store.snapshot.get();
    void this.#observer;
    const {
      suites,
      trackFilter,
      selectedSuiteId,
      stimulusFilter,
      searchQuery,
      config,
      modelsStatus,
      ollamaStatus,
      visionStatus,
      visionQueueSnapshot,
      fixturesResponse,
      referenceManifestCases,
      multiRefManifestCases,
      matchedBlobCount,
      customVisionModelId,
      promptOverrides,
      runs,
      baselines,
      activeRun,
      activeSummaries,
      filteredCases,
      runnerProgress,
      inspectedKey,
      generatingTrialId,
      retryingTrialId,
      runningSidecarCheck,
      statusMessage,
      evalQueueSupported,
      queueGpuState,
      queueActiveRouteTags,
      queueJobs,
      followLiveRun,
      clientSubmissionPhase,
      clientSubmissionMessage,
      clientSubmissionProgress,
      selectedRunId,
    } = snap;

    const activeServerJobs = queueJobs.filter(
      (j) => j.status === 'queued' || j.status === 'running' || j.status === 'paused',
    );

    const visibleSuites =
      trackFilter === 'all'
        ? suites
        : suites.filter((s) => (s.trackKind ?? 'generation') === trackFilter);

    const isRunning = runnerProgress.phase === 'running';
    const isPaused = runnerProgress.phase === 'paused';
    const winners = activeSummaries.filter((s) => s.verdict === 'winner');
    const losers = activeSummaries.filter(
      (s) => s.verdict === 'loser' || s.verdict === 'regression',
    );
    const shootoutChartData = this.#buildShootoutChartData(activeSummaries, activeRun);
    const trendChartData = this.#buildTrendChartData(runs);
    const actionableVerdict =
      activeRun && activeSummaries.length > 0
        ? this.#buildActionableSummary(activeRun, activeSummaries, baselines)
        : null;

    const inspectedSummary = inspectedKey
      ? (activeSummaries.find(
          (s) => `${s.suiteId}::${s.caseId}::${s.strategyId}::${s.modelId ?? ''}` === inspectedKey,
        ) ?? null)
      : null;
    const inspectedTrials =
      inspectedSummary && activeRun
        ? activeRun.trials.filter(
            (t) =>
              t.suiteId === inspectedSummary.suiteId &&
              t.caseId === inspectedSummary.caseId &&
              t.strategyId === inspectedSummary.strategyId &&
              (t.modelId ?? '') === (inspectedSummary.modelId ?? ''),
          )
        : [];
    const primaryInspectedTrial =
      (this.inspectedTrialId
        ? inspectedTrials.find((t) => t.id === this.inspectedTrialId)
        : undefined) ??
      inspectedTrials[0] ??
      null;
    const isHarvestTrialDisabled = (t: EvalTrialRecord): boolean =>
      Boolean(t.harvestAudit && (t.harvestAudit.outputKind !== 't2i-caption' || !t.compiledPrompt));
    const elapsedSec =
      runnerProgress.startedAtMs > 0
        ? Math.max(0, Math.round((Date.now() - runnerProgress.startedAtMs) / 1000))
        : 0;

    return html`
      <header class="topbar" role="banner">
        <div class="topbar-left">
          <h1 class="brand-title">Ideogram Evals Workbench</h1>
          ${
            !evalQueueSupported
              ? html`<en-badge id="evals-readonly-badge" variant="warning">Read-Only Preview (Local Node Server Required)</en-badge>`
              : html`
                <en-badge variant=${modelsStatus?.reachable ? 'success' : 'warning'}>
                  ${
                    modelsStatus?.reachable
                      ? `ComfyUI Connected · ${modelsStatus.recommendedModel}`
                      : 'ComfyUI Offline (Preflight Ready)'
                  }
                </en-badge>
              `
          }
          <en-badge variant=${ollamaStatus?.reachable ? 'success' : 'neutral'}>
            ${ollamaStatus?.reachable ? `Ollama Ready · ${ollamaStatus.normalizeModel}` : 'Ollama Offline'}
          </en-badge>
          <nav class="outbound-nav" aria-label="Studio surfaces">
            ${STUDIO_OUTBOUND_LINKS.map(
              (link) => html`
                <a class="outbound-link" href=${link.href}>${link.label}</a>
              `,
            )}
          </nav>
        </div>

        <div class="topbar-right">
          ${
            activeRun
              ? html`
                <en-button
                  id="evals-export-run-btn"
                  variant="ghost"
                  size="small"
                  @click=${() => this.#exportActiveRun(activeRun)}
                >
                  Export Run JSON
                </en-button>
              `
              : nothing
          }
          ${
            isRunning || isPaused
              ? html`
                ${
                  isPaused
                    ? html`
                      <en-button
                        id="evals-resume-btn"
                        variant="primary"
                        size="small"
                        @click=${() => this.#store.resumeRun()}
                      >
                        Resume
                      </en-button>
                    `
                    : html`
                      <en-button
                        id="evals-pause-btn"
                        variant="secondary"
                        size="small"
                        @click=${() => this.#store.pauseRun()}
                      >
                        Pause
                      </en-button>
                    `
                }
                <en-button
                  id="evals-cancel-btn"
                  variant="ghost"
                  size="small"
                  @click=${() => this.#store.cancelRun()}
                >
                  Cancel
                </en-button>
              `
              : html`
                <en-button
                  id="evals-run-suite-btn"
                  variant="primary"
                  size="small"
                  ?disabled=${!evalQueueSupported || clientSubmissionPhase !== 'idle'}
                  @click=${() => void this.#store.enqueueSelectedSuiteOnServer()}
                >
                  <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
                  ${
                    activeServerJobs.length > 0
                      ? `Enqueue ${filteredCases.length} Case${filteredCases.length === 1 ? '' : 's'} (Queue #${activeServerJobs.length + 1})`
                      : `Run ${filteredCases.length} Case${filteredCases.length === 1 ? '' : 's'}`
                  }
                </en-button>
              `
          }
        </div>
      </header>

      <main class="workbench" id="evals-main">
        ${
          !evalQueueSupported
            ? html`
              <en-alert id="evals-readonly-alert" variant="warning" ?open=${true}>
                Read-Only Preview (Local Node Server Required): run execution, retries, votes, and baseline pinning are disabled on hosted stateless deployments. Historical runs and the Trial Inspector remain interactive.
              </en-alert>
            `
            : nothing
        }
        <ideogram-evals-queue-strip
          .jobs=${queueJobs}
          .gpuState=${queueGpuState}
          .activeRouteTags=${queueActiveRouteTags}
          .submissionPhase=${clientSubmissionPhase}
          .submissionMessage=${clientSubmissionMessage}
          .submissionProgress=${clientSubmissionProgress}
          .followLiveRun=${followLiveRun}
          .inspectingRunId=${selectedRunId ?? activeRun?.runId ?? ''}
          @eval-inspect-job=${(e: CustomEvent<{ readonly runId: string }>) =>
            this.#store.inspectQueueRun(e.detail.runId)}
          @eval-pause-job=${(e: CustomEvent<{ readonly jobId: string }>) =>
            void this.#store.pauseServerJob(e.detail.jobId)}
          @eval-resume-job=${(e: CustomEvent<{ readonly jobId: string }>) =>
            void this.#store.resumeServerJob(e.detail.jobId)}
          @eval-cancel-job=${(e: CustomEvent<{ readonly jobId: string }>) =>
            void this.#store.cancelServerJob(e.detail.jobId)}
          @eval-follow-live-change=${(e: CustomEvent<{ readonly checked: boolean }>) =>
            this.#store.setFollowLiveRun(e.detail.checked)}
          @eval-abort-upload=${() => this.#store.abortClientUpload()}
        ></ideogram-evals-queue-strip>
        ${
          this.queueStripOffscreen && activeServerJobs.length > 0
            ? (
                () => {
                  const job =
                    activeServerJobs.find((j) => j.status === 'running') ??
                    activeServerJobs.find((j) => j.status === 'paused') ??
                    activeServerJobs[0]!;
                  const isRunning = job.status === 'running';
                  const isPaused = job.status === 'paused';
                  const isInspecting = (selectedRunId ?? activeRun?.runId ?? '') === job.runId;
                  const badgeVariant = isRunning ? 'accent' : isPaused ? 'warning' : 'neutral';
                  const queueIdx = activeServerJobs.indexOf(job);
                  const statusBanner = isRunning
                    ? 'Running on server — safe to close tab'
                    : isPaused
                      ? 'Paused on server (GPU lease released)'
                      : `Queued on server (#${queueIdx + 1} in FIFO queue) — safe to close tab`;
                  const gpuWaitText = formatQueueGpuStateLabel(queueGpuState, queueActiveRouteTags);
                  const pct =
                    job.totalWaves > 0
                      ? Math.round(
                          ((job.currentWaveIndex + (isRunning ? 0.5 : 0)) / job.totalWaves) * 100,
                        )
                      : 0;
                  return html`
                  <div
                    class="queue-sticky-bar"
                    role="status"
                    aria-live="polite"
                    aria-label="Active background evaluation job"
                  >
                    <div class="queue-sticky-bar__meta">
                      <en-badge variant=${badgeVariant}>${job.status}</en-badge>
                      <span class="queue-sticky-bar__label">${statusBanner}</span>
                      <span class="queue-sticky-bar__detail">
                        ${job.waveLabel || job.runId}${job.completedSteps > 0 ? ` · ${job.completedSteps} step(s)` : ''}${activeServerJobs.length > 1 ? ` · +${activeServerJobs.length - 1} queued` : ''}
                      </span>
                      ${
                        isRunning && gpuWaitText
                          ? html`<en-badge variant="warning">${gpuWaitText}</en-badge>`
                          : nothing
                      }
                    </div>
                    <div class="queue-sticky-bar__progress">
                      <en-progress-bar
                        label="Queue job wave progress"
                        .value=${Math.max(0, Math.min(100, pct))}
                        ?indeterminate=${isRunning && job.totalWaves <= 1}
                      ></en-progress-bar>
                    </div>
                    <div class="queue-sticky-bar__actions">
                      <en-button-group>
                        <en-button
                          size="small"
                          variant=${isInspecting ? 'primary' : 'secondary'}
                          @click=${() => this.#store.inspectQueueRun(job.runId)}
                        >
                          Inspect
                        </en-button>
                        <en-button
                          size="small"
                          variant="secondary"
                          ?disabled=${!isPaused && Boolean(job.pauseRequested)}
                          @click=${() =>
                            void (
                              isPaused
                                ? this.#store.resumeServerJob(job.jobId)
                                : this.#store.pauseServerJob(job.jobId)
                            )}
                        >
                          ${isPaused ? 'Resume' : job.pauseRequested ? 'Pausing…' : 'Pause'}
                        </en-button>
                        <en-button
                          size="small"
                          variant="danger"
                          @click=${() => void this.#store.cancelServerJob(job.jobId)}
                        >
                          Cancel
                        </en-button>
                      </en-button-group>
                    </div>
                  </div>
                `;
                }
              )()
            : nothing
        }
        <en-card>
          <div slot="header" class="evals-card-header">
            <div>
              <strong>Batch Runner, Reliability (<code>pass@k</code> / <code>pass^k</code>) &amp; Filters</strong>
              <p class="muted">
                Results persist to <code>evals-results/</code> (JSON in Git text, PNGs in Git LFS).
              </p>
            </div>
            <div class="evals-card-header__controls">
              <en-toggle-group
                id="evals-track-filter-group"
                joined
                size="small"
                label="Evaluation Track"
                .allowEmpty=${false}
                .items=${[
                  { value: 'all', label: 'All' },
                  { value: 'generation', label: 'Generation' },
                  { value: 'harvest-extraction', label: 'Harvest Extraction' },
                  { value: 'seed-merge', label: 'Seed Merge' },
                  { value: 'reference-fidelity', label: 'Reference Fidelity' },
                  { value: 'reference-multi-fidelity', label: 'Multi-Ref Fidelity' },
                  { value: 'harvest-clustering', label: 'Clustering' },
                ]}
                .value=${[trackFilter]}
                @en-change=${(e: CustomEvent<{ readonly proposed?: readonly string[] }>) => {
                  const next = e.detail?.proposed?.[0] as 'all' | EvalTrackKind | undefined;
                  if (next) this.#store.setTrackFilter(next);
                }}
              ></en-toggle-group>
              <en-toggle-group
                id="evals-preset-group"
                joined
                size="small"
                label="Run Preset"
                .allowEmpty=${false}
                .items=${EVAL_RUN_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
                .value=${config.presetId === 'custom' ? [] : [config.presetId]}
                @en-change=${(e: CustomEvent<{ readonly proposed?: readonly string[] }>) => {
                  const next = e.detail?.proposed?.[0] as 'smoke' | 'standard' | 'deep' | undefined;
                  if (next) this.#store.applyPreset(next);
                }}
              ></en-toggle-group>
              <en-button
                id="evals-criteria-btn"
                variant="secondary"
                size="small"
                @click=${() => {
                  this.criteriaDrawerOpen = true;
                }}
              >
                Success Criteria
              </en-button>
              <en-button
                id="evals-config-guide-btn"
                variant="ghost"
                size="small"
                @click=${() => {
                  this.configGuideOpen = true;
                }}
              >
                ? Config Guide
              </en-button>
            </div>
          </div>

          <div class="runner-grid">
            <div class="runner-field--wide">
              <en-select
                id="evals-suite-filter"
                label="Evaluation Suite"
                value=${selectedSuiteId}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => this.#store.setSelectedSuite(val),
                  )}
              >
                <en-select-option value="all">All Suites (${visibleSuites.length})</en-select-option>
                ${visibleSuites.map(
                  (suite) => html`
                    <en-select-option value=${suite.id}>${suite.title}</en-select-option>
                  `,
                )}
              </en-select>
            </div>

            <div class="runner-field">
              <en-select
                id="evals-stimulus-filter"
                label="Stimulus"
                value=${stimulusFilter}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => this.#store.setStimulusFilter(val as 'all' | EvalStimulusMode),
                  )}
              >
                <en-select-option value="all">All Stimuli</en-select-option>
                <en-select-option value="static-json">Static JSON</en-select-option>
                <en-select-option value="compiler-edit">Compiler / Snapback</en-select-option>
                <en-select-option value="comfy-magic-prompt">Comfy Magic Prompt LoRA</en-select-option>
                <en-select-option value="ollama-qwen4">Ollama qwen4</en-select-option>
                <en-select-option value="ollama-vision">Ollama Vision</en-select-option>
                <en-select-option value="ollama-systemone">Ollama System-One</en-select-option>
              </en-select>
            </div>

            ${
              trackFilter !== 'generation' &&
              trackFilter !== 'reference-fidelity' &&
              trackFilter !== 'reference-multi-fidelity' &&
              trackFilter !== 'harvest-clustering'
                ? html`
                  <div class="runner-field">
                    <en-text-field
                      id="evals-custom-vision-model"
                      label="Vision Model Override"
                      placeholder=${
                        visionStatus?.capabilities.find((c) => c.installed && c.supportsVision)
                          ?.modelId ?? 'qwen4:latest'
                      }
                      value=${customVisionModelId}
                      @en-input=${(event: Event) =>
                        observeLiveDraftInput(event, (val) =>
                          this.#store.setCustomVisionModelId(val),
                        )}
                    ></en-text-field>
                  </div>
                  <div class="runner-field" style="justify-content:flex-end;">
                    <en-switch
                      id="evals-include-magic-prompt-probe"
                      label="Include MagicPrompt Probe (opt-in)"
                      ?checked=${Boolean(config.includeMagicPromptProbe)}
                      @en-change=${(event: Event) => {
                        const target = event.currentTarget as
                          | (HTMLElement & { checked?: boolean })
                          | null;
                        if (target && typeof target.checked === 'boolean') {
                          this.#store.updateConfig({ includeMagicPromptProbe: target.checked });
                        }
                      }}
                    ></en-switch>
                  </div>
                `
                : nothing
            }

            <div class="runner-field">
              <en-number-field
                id="evals-trials-n"
                label="Trials (n)"
                min="1"
                max="20"
                step="1"
                value=${String(config.trialsN)}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => {
                      const n = Number.parseInt(val, 10);
                      if (Number.isFinite(n)) this.#store.updateConfig({ trialsN: n });
                    },
                  )}
              ></en-number-field>
            </div>

            <div class="runner-field">
              <en-number-field
                id="evals-target-k"
                label="Target k"
                min="1"
                max=${String(config.trialsN)}
                step="1"
                value=${String(config.targetK)}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => {
                      const k = Number.parseInt(val, 10);
                      if (Number.isFinite(k)) this.#store.updateConfig({ targetK: k });
                    },
                  )}
              ></en-number-field>
            </div>

            <div class="runner-field">
              <en-select
                id="evals-batch-mode"
                label="Batching Mode"
                value=${config.batchMode}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => this.#store.setBatchMode(val as EvalBatchMode),
                  )}
              >
                <en-select-option value="vram-two-phase">VRAM Two-Phase (All LLM → ComfyUI)</en-select-option>
                <en-select-option value="preflight-only">Preflight &amp; Schema Only (Fast)</en-select-option>
                <en-select-option value="progressive-k">Progressive k-Step Funnel</en-select-option>
                <en-select-option value="cache-resume">Content-Addressed Cache &amp; Resume</en-select-option>
              </en-select>
            </div>

            <div class="runner-field">
              <en-select
                id="evals-seed-policy"
                label="Seed Policy"
                value=${config.seedPolicy}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => this.#store.setSeedPolicy(val as EvalSeedPolicy),
                  )}
              >
                <en-select-option value="canonical-bank">Canonical Seed Bank</en-select-option>
                <en-select-option value="random">Random Seeds</en-select-option>
              </en-select>
            </div>

            <div class="runner-field">
              <en-select
                id="evals-tier"
                label="Resolution"
                value=${config.megapixelTier}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => this.#store.updateConfig({ megapixelTier: val as MegapixelTier }),
                  )}
              >
                <en-select-option value="1mp">1 MP Fast</en-select-option>
                <en-select-option value="2mp">2 MP Crisp Type</en-select-option>
                <en-select-option value="4mp">4 MP Ultra</en-select-option>
              </en-select>
            </div>

            <div class="runner-field--wide">
              <en-text-field
                id="evals-search"
                label="Filter Cases"
                placeholder="Search suites, strategies, Snapback…"
                value=${searchQuery}
                @en-input=${(event: Event) =>
                  observeLiveDraftInput(event, (val) => this.#store.setSearchQuery(val))}
              ></en-text-field>
            </div>
          </div>

          <div
            style="margin-block-start:0.75rem;padding-block-start:0.65rem;border-block-start:1px solid var(--en-color-line, oklch(0.5 0 0 / 0.14));display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.6rem;"
          >
            <div style="display:flex;align-items:center;gap:0.65rem;flex-wrap:wrap;">
              <en-switch
                id="evals-wake-lock-switch"
                size="small"
                label="Keep display awake while monitoring queue"
                ?checked=${this.keepScreenAwake}
                @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
                  if (
                    e.composedPath()[0] === e.currentTarget &&
                    !e.defaultPrevented &&
                    typeof e.detail?.proposed === 'boolean'
                  ) {
                    this.#setKeepScreenAwake(e.detail.proposed);
                  }
                }}
              ></en-switch>
              ${
                this.wakeLockActive
                  ? html`<en-badge id="evals-wake-lock-badge" variant="success" size="small">Screen lock active</en-badge>`
                  : nothing
              }
              ${
                this.wakeLockNote
                  ? html`<span id="evals-wake-lock-note" class="muted" role="status">${this.wakeLockNote}</span>`
                  : nothing
              }
            </div>
          </div>

          ${
            isRunning || isPaused
              ? html`
                <div style="margin-block-start:0.8rem;display:grid;gap:0.35rem;">
                  <en-progress-bar
                    label="Batch execution progress"
                    value=${String(runnerProgress.completedTrials)}
                    max=${String(Math.max(1, runnerProgress.totalTrials))}
                  ></en-progress-bar>
                  <p class="muted">
                    <strong>${runnerProgress.stageLabel || 'Running…'}</strong> ·
                    ${runnerProgress.completedTrials} / ${runnerProgress.totalTrials} trials
                    (${runnerProgress.cacheHits} cached) · ${elapsedSec}s · ${runnerProgress.currentLabel}
                  </p>
                </div>
              `
              : nothing
          }

          ${
            statusMessage
              ? html`<en-alert variant="info" style="margin-block-start:0.75rem;">${statusMessage}</en-alert>`
              : nothing
          }
        </en-card>

        ${
          trackFilter === 'reference-fidelity'
            ? renderReferenceFidelityPreflightBanner({
                comfyCapabilities: modelsStatus?.comfyUi ?? null,
                manifestCases: referenceManifestCases,
                activeRun,
                running: runnerProgress.phase === 'running',
                retryingTrialId,
                evalQueueSupported,
                onRescoreRun: () => void this.#store.rescoreSelectedReferenceRun(),
                onRefreshManifest: () => void this.#store.refreshReferenceManifest(),
                onRetryFailed: () => void this.#store.retryFailedReferenceFidelityTrials(),
              })
            : trackFilter === 'reference-multi-fidelity'
              ? renderMultiRefPreflightBanner({
                  cases: multiRefManifestCases,
                })
              : trackFilter === 'harvest-clustering'
                ? renderClusteringPreflightBanner({
                    sets: snap.clusteringManifestSets,
                    validationIssues: snap.clusteringValidationIssues,
                  })
                : trackFilter !== 'generation'
                  ? html`
                ${renderVisionQueueStrip({
                  queueSnapshot: visionQueueSnapshot,
                  visionStatus,
                  evalQueueSupported,
                  onCancelJob: (jobId) => void this.#store.cancelVisionJob(jobId),
                  onRefresh: () => void this.#store.refreshVisionQueue(),
                })}
                ${renderHarvestFixturesBanner({
                  fixturesResponse,
                  matchedBlobCount,
                  evalQueueSupported,
                  onFilesDropped: (files) => void this.#store.attachFixtureFiles(files),
                })}
              `
                  : nothing
        }

        ${
          actionableVerdict
            ? html`
              <en-alert
                id="evals-actionable-verdict"
                variant=${actionableVerdict.variant}
              >
                <strong>${actionableVerdict.headline}</strong>
                <div style="margin-block-start:0.2rem;font-size:0.82rem;opacity:0.9;">
                  ${actionableVerdict.guidance}
                </div>
              </en-alert>
            `
            : nothing
        }

        ${
          activeSummaries.length > 0
            ? html`
              <section aria-label="Winners and losers summary" class="verdict-strip">
                <div class="verdict-card verdict-card--winner" data-testid="evals-winners-card">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <strong>Winners (${winners.length})</strong>
                    <en-badge variant="success">Top pass^${config.targetK}</en-badge>
                  </div>
                  ${
                    winners.length === 0
                      ? html`<p class="muted">Run a multi-strategy shootout to identify winners.</p>`
                      : winners.slice(0, 3).map(
                          (w) => html`
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
                              <span style="font-size:0.82rem;">${w.strategyLabel}</span>
                              <en-badge variant="success">${Math.round(w.passPowK * 100)}% pass^${w.targetK}</en-badge>
                            </div>
                          `,
                        )
                  }
                </div>

                <div class="verdict-card verdict-card--loser" data-testid="evals-losers-card">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <strong>Losers &amp; Regressions (${losers.length})</strong>
                    <en-badge variant="danger">Needs Tuning</en-badge>
                  </div>
                  ${
                    losers.length === 0
                      ? html`<p class="muted">No underperforming strategies or regressions detected.</p>`
                      : losers.slice(0, 3).map(
                          (l) => html`
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
                              <span style="font-size:0.82rem;">${l.strategyLabel}</span>
                              <en-badge variant="danger">${Math.round(l.passPowK * 100)}% pass^${l.targetK}</en-badge>
                            </div>
                          `,
                        )
                  }
                </div>
              </section>

              <section aria-label="Reliability charts" class="analytics-grid">
                <en-card>
                  <div slot="header" style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                    <strong>Strategy Shootout (${this.chartMetric === 'passPowK' ? `pass^${config.targetK} %` : this.chartMetric})</strong>
                    <en-select
                      id="evals-chart-metric-select"
                      label="Metric"
                      value=${this.chartMetric}
                      @en-change=${(event: Event) =>
                        observeAcceptedChange(
                          event,
                          (host: HTMLElement & { value: string }) => host.value,
                          (val) => {
                            this.chartMetric = val as EvalShootoutMetric;
                          },
                        )}
                    >
                      <en-select-option value="passPowK">pass^${config.targetK} (%)</en-select-option>
                      <en-select-option value="avgCompositeScore">Composite Score</en-select-option>
                      <en-select-option value="bboxF1">BBox F1 (%)</en-select-option>
                      <en-select-option value="sidecarTagF1">Sidecar Tag F1 (%)</en-select-option>
                      <en-select-option value="cooccurrenceF1">Co-occurrence F1 (%)</en-select-option>
                    </en-select>
                  </div>
                  <en-chart
                    id="evals-shootout-chart"
                    label="Strategy shootout comparison"
                    summary="Compares normalized 0-100 evaluation metric scores across evaluated strategies and vision models."
                    .data=${shootoutChartData}
                    .renderer=${renderActionableBarChart}
                  ></en-chart>
                </en-card>

                <en-card>
                  <div slot="header"><strong>Reliability Over Time (Run History)</strong></div>
                  <en-chart
                    id="evals-trend-chart"
                    label="Historical run pass^k trend"
                    summary="Tracks mean pass^k reliability across consecutive evaluation runs stored in evals-results/."
                    .data=${trendChartData}
                    .renderer=${renderActionableBarChart}
                  ></en-chart>
                </en-card>
              </section>
            `
            : nothing
        }

        <section aria-label="Evaluation results and suite catalog">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-block-end:0.5rem;flex-wrap:wrap;gap:0.5rem;">
            <h2 style="margin:0;font-size:1rem;">
              ${
                activeSummaries.length > 0
                  ? `Run Results (${activeSummaries.length} strategies)`
                  : `Seeded Evaluation Catalog (${filteredCases.length} cases)`
              }
            </h2>
            <div style="display:flex;align-items:flex-end;gap:0.5rem;flex-wrap:wrap;">
              ${
                runs.length > 1
                  ? html`
                    <en-select
                      id="evals-run-selector"
                      label="History Run"
                      value=${activeRun?.runId ?? ''}
                      @en-change=${(event: Event) =>
                        observeAcceptedChange(
                          event,
                          (host: HTMLElement & { value: string }) => host.value,
                          (val) => this.#store.setSelectedRun(val),
                        )}
                    >
                      ${runs.map(
                        (r) => html`
                          <en-select-option value=${r.runId}>
                            ${r.startedAt.slice(0, 19).replace('T', ' ')} · ${r.trials.length} trials (${r.status})
                          </en-select-option>
                        `,
                      )}
                    </en-select>
                  `
                  : nothing
              }
              ${
                activeRun
                  ? html`
                    ${
                      activeRun.trackKind === 'harvest-extraction'
                        ? html`
                          <en-button
                            id="evals-sidecar-check-btn"
                            data-testid="evals-sidecar-check-btn"
                            variant="secondary"
                            size="small"
                            ?loading=${runningSidecarCheck}
                            ?disabled=${runningSidecarCheck}
                            title="Run text-only Ollama System 1 (d1-omni:2b) sidecar tag equivalence across all trials in this run and persist results"
                            @click=${() => void this.#store.runSystemOneSidecarComparisonOnActiveRun()}
                          >
                            Run System 1 Sidecar Check
                          </en-button>
                        `
                        : nothing
                    }
                    ${(() => {
                      const activeSuiteIds = [...new Set(activeSummaries.map((s) => s.suiteId))];
                      return activeSuiteIds.map((suiteId) => {
                        const suiteSpec = suites.find((st) => st.id === suiteId);
                        const isPinnedFromActive =
                          baselines[suiteId]?.sourceRunId === activeRun.runId;
                        const label =
                          activeSuiteIds.length === 1
                            ? isPinnedFromActive
                              ? 'Baseline Pinned'
                              : 'Pin Baseline'
                            : isPinnedFromActive
                              ? `Pinned: ${suiteSpec?.title ?? suiteId}`
                              : `Pin Baseline: ${suiteSpec?.title ?? suiteId}`;
                        return html`
                          <en-button
                            data-testid="evals-pin-baseline-btn"
                            data-suite-id=${suiteId}
                            variant=${isPinnedFromActive ? 'ghost' : 'secondary'}
                            size="small"
                            title=${`Snapshot all results for "${suiteId}" to evals-results/baselines/${suiteId}.baseline.json for regression detection`}
                            @click=${() => void this.#store.pinCurrentSuiteBaseline(suiteId)}
                          >
                            ${label}
                          </en-button>
                        `;
                      });
                    })()}
                    <en-button
                      id="evals-delete-run-btn"
                      variant="ghost"
                      size="small"
                      title="Permanently delete this historic run from evals-results/"
                      @click=${() => void this.#store.deleteRun(activeRun.runId)}
                    >
                      Delete Run
                    </en-button>
                  `
                  : nothing
              }
            </div>
          </div>

          <div class="matrix-wrap">
            ${
              activeSummaries.length > 0
                ? html`
                  <table class="eval-table" data-testid="evals-results-table">
                    <thead>
                      <tr>
                        <th>Suite / Strategy</th>
                        <th>Stimulus</th>
                        <th>Passed (c/n)</th>
                        <th>pass@1</th>
                        ${config.targetK > 1 ? html`<th>pass@${config.targetK}</th>` : nothing}
                        <th>pass^${config.targetK}</th>
                        <th>Score</th>
                        <th>Verdict</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${activeSummaries.map((s) => {
                        const rowKey = `${s.suiteId}::${s.caseId}::${s.strategyId}::${s.modelId ?? ''}`;
                        const badgeVariant =
                          s.verdict === 'winner'
                            ? 'success'
                            : s.verdict === 'loser' || s.verdict === 'regression'
                              ? 'danger'
                              : 'neutral';
                        const deltaText =
                          typeof s.deltaPassPowKVsBaseline === 'number'
                            ? `${s.deltaPassPowKVsBaseline >= 0 ? '+' : ''}${Math.round(s.deltaPassPowKVsBaseline * 100)}% vs base`
                            : null;
                        return html`
                          <tr>
                            <td>
                              <strong>${s.modelId ? `${s.strategyLabel} (${s.modelId})` : s.strategyLabel}</strong>
                              <div class="muted">${s.suiteId} · ${s.caseId}</div>
                            </td>
                            <td><code>${s.stimulus}</code></td>
                            <td>${s.passedC} / ${s.trialsN}</td>
                            <td>${Math.round(s.passAt1 * 100)}%</td>
                            ${config.targetK > 1 ? html`<td>${Math.round(s.passAtK * 100)}%</td>` : nothing}
                            <td>
                              <strong>${Math.round(s.passPowK * 100)}%</strong>
                              ${deltaText ? html`<div class="muted">${deltaText}</div>` : nothing}
                            </td>
                            <td>${Math.round(s.avgCompositeScore)} / 100</td>
                            <td>
                              <en-badge variant=${badgeVariant}>
                                ${
                                  s.verdict === 'winner'
                                    ? 'Winner'
                                    : s.verdict === 'regression'
                                      ? 'Regression'
                                      : s.verdict === 'loser'
                                        ? 'Loser'
                                        : 'Baseline'
                                }
                              </en-badge>
                            </td>
                            <td style="display:flex;gap:0.35rem;flex-wrap:wrap;">
                              <en-button
                                variant="secondary"
                                size="small"
                                data-testid="evals-inspect-btn"
                                @click=${() => this.#store.setInspectedKey(rowKey)}
                              >
                                Inspect
                              </en-button>
                              <en-button
                                variant="ghost"
                                size="small"
                                @click=${() => {
                                  this.promptReviewCaseId = `${s.suiteId}::${s.caseId}`;
                                }}
                              >
                                Prompts
                              </en-button>
                            </td>
                          </tr>
                        `;
                      })}
                    </tbody>
                  </table>
                `
                : html`
                  <table class="eval-table" data-testid="evals-catalog-table">
                    <thead>
                      <tr>
                        <th>Suite &amp; Case</th>
                        <th>Topology</th>
                        <th>Strategies</th>
                        <th>Target Assertions</th>
                        <th>Prompts</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${filteredCases.map(
                        (c) => html`
                          <tr>
                            <td>
                              <strong>${c.title}</strong>
                              <div class="muted">${c.suiteId} · ${c.description}</div>
                            </td>
                            <td><code>${c.topology}</code></td>
                            <td>${c.strategies.map((s) => s.label).join(' vs. ')}</td>
                            <td>${c.targetAssertions.join(' · ')}</td>
                            <td>
                              <en-button
                                variant="secondary"
                                size="small"
                                @click=${() => {
                                  this.promptReviewCaseId = `${c.suiteId}::${c.id}`;
                                }}
                              >
                                Review / Add (${c.strategies.length})
                              </en-button>
                            </td>
                          </tr>
                        `,
                      )}
                    </tbody>
                  </table>
                `
            }
          </div>
          ${activeRun ? renderHarvestRollupTable(activeRun.trials) : nothing}
          ${
            activeRun
              ? renderReferenceFidelityMatrix(activeRun.trials, {
                  running: runnerProgress.phase === 'running',
                  retryingTrialId,
                  evalQueueSupported,
                  inputsState: activeRun.inputsState,
                  onRetryTrial: (trialId) => void this.#store.retryReferenceFidelityTrial(trialId),
                  onInspectTrial: (trial) => {
                    this.inspectedTrialId = trial.id;
                    this.#store.setInspectedKey(
                      `${trial.suiteId}::${trial.caseId}::${trial.strategyId}::${trial.modelId ?? ''}`,
                    );
                  },
                })
              : nothing
          }
          ${
            activeRun?.trials.some((t) => Boolean(t.multiRefAudit))
              ? renderMultiRefMatrix(activeRun.trials, {
                  onInspect: (trial) => {
                    this.inspectedTrialId = trial.id;
                    this.#store.setInspectedKey(
                      `${trial.suiteId}::${trial.caseId}::${trial.strategyId}::${trial.modelId ?? ''}`,
                    );
                  },
                })
              : nothing
          }
          ${
            activeRun?.trials.some((t) => Boolean(t.clusteringAudit))
              ? renderClusteringMatrix(activeRun.trials, {
                  onInspect: (trial) => {
                    this.inspectedTrialId = trial.id;
                    this.#store.setInspectedKey(
                      `${trial.suiteId}::${trial.caseId}::${trial.strategyId}::${trial.modelId ?? ''}`,
                    );
                  },
                })
              : nothing
          }
        </section>
      </main>

      <en-drawer
        id="evals-trial-drawer"
        placement="end"
        label=${inspectedSummary ? inspectedSummary.strategyLabel : 'Trial Inspector'}
        ?open=${inspectedSummary !== null}
        @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
          if (e.composedPath()[0] === e.currentTarget && e.detail?.proposed === false) {
            this.#store.setInspectedKey(null);
          }
        }}
      >
        ${
          inspectedSummary
            ? html`
              <div class="drawer-body">
                <div style="display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center;">
                  <en-badge variant="accent">pass@${inspectedSummary.targetK}: ${Math.round(inspectedSummary.passAtK * 100)}%</en-badge>
                  <en-badge variant="success">pass^${inspectedSummary.targetK}: ${Math.round(inspectedSummary.passPowK * 100)}%</en-badge>
                  ${
                    primaryInspectedTrial
                      ? html`
                        <a
                          id="evals-open-canvas-pro-btn"
                          class="canvas-link-btn"
                          href=${isHarvestTrialDisabled(primaryInspectedTrial) ? '' : '/canvas-pro'}
                          aria-disabled=${isHarvestTrialDisabled(primaryInspectedTrial) ? 'true' : 'false'}
                          tabindex=${isHarvestTrialDisabled(primaryInspectedTrial) ? '-1' : '0'}
                          title=${
                            isHarvestTrialDisabled(primaryInspectedTrial)
                              ? 'Only t2i-caption extraction outputs with compiled prompt JSON can open in Canvas.'
                              : 'Open compiled prompt JSON in Canvas Pro (Command-Click for new tab)'
                          }
                          @click=${(event: MouseEvent) =>
                            this.#handleTrialSurfaceLinkClick(
                              event,
                              primaryInspectedTrial,
                              isHarvestTrialDisabled(primaryInspectedTrial),
                            )}
                          @auxclick=${(event: MouseEvent) => {
                            if (
                              event.button === 1 &&
                              !isHarvestTrialDisabled(primaryInspectedTrial)
                            ) {
                              this.#prepareTrialCanvasSession(primaryInspectedTrial);
                            }
                          }}
                        >
                          Open in Canvas Pro →
                        </a>
                        <a
                          class="canvas-link-btn canvas-link-btn--ghost"
                          href=${isHarvestTrialDisabled(primaryInspectedTrial) ? '' : '/canvas'}
                          aria-disabled=${isHarvestTrialDisabled(primaryInspectedTrial) ? 'true' : 'false'}
                          tabindex=${isHarvestTrialDisabled(primaryInspectedTrial) ? '-1' : '0'}
                          title=${
                            isHarvestTrialDisabled(primaryInspectedTrial)
                              ? 'Only t2i-caption extraction outputs with compiled prompt JSON can open in Canvas.'
                              : 'Open compiled prompt JSON in API Canvas (Command-Click for new tab)'
                          }
                          @click=${(event: MouseEvent) =>
                            this.#handleTrialSurfaceLinkClick(
                              event,
                              primaryInspectedTrial,
                              isHarvestTrialDisabled(primaryInspectedTrial),
                            )}
                          @auxclick=${(event: MouseEvent) => {
                            if (
                              event.button === 1 &&
                              !isHarvestTrialDisabled(primaryInspectedTrial)
                            ) {
                              this.#prepareTrialCanvasSession(primaryInspectedTrial);
                            }
                          }}
                        >
                          API Canvas →
                        </a>
                        ${
                          primaryInspectedTrial.beforePrompt
                            ? html`
                              <a
                                id="evals-open-source-prompt-btn"
                                class="canvas-link-btn canvas-link-btn--ghost"
                                href="/canvas-pro"
                                title="Open source prompt JSON (before modifier was applied) in Canvas Pro (Command-Click for new tab)"
                                @click=${(event: MouseEvent) =>
                                  this.#handleTrialSurfaceLinkClick(
                                    event,
                                    primaryInspectedTrial,
                                    false,
                                    'before',
                                  )}
                                @auxclick=${(event: MouseEvent) => {
                                  if (event.button === 1) {
                                    this.#prepareTrialCanvasSession(
                                      primaryInspectedTrial,
                                      'before',
                                    );
                                  }
                                }}
                              >
                                Open Source Prompt →
                              </a>
                            `
                            : nothing
                        }
                      `
                      : nothing
                  }
                </div>
                ${
                  inspectedTrials.length > 1 && primaryInspectedTrial
                    ? html`
                      <en-tabs
                        class="trial-tabs"
                        label="Inspected trial runs"
                        value=${primaryInspectedTrial.id}
                        @en-change=${(e: CustomEvent<{ readonly proposed?: string }>) => {
                          if (
                            e.composedPath()[0] === e.currentTarget &&
                            typeof e.detail?.proposed === 'string' &&
                            e.detail.proposed
                          ) {
                            this.inspectedTrialId = e.detail.proposed;
                          }
                        }}
                      >
                        ${inspectedTrials.map(
                          (trial) => html`
                            <en-tab slot="tab" value=${trial.id}>
                              ${this.#trialTabLabel(trial)}
                            </en-tab>
                          `,
                        )}
                      </en-tabs>
                    `
                    : nothing
                }
                ${(() => {
                  const t = primaryInspectedTrial;
                  if (!t) return nothing;
                  const seedMeta = this.#resolveSeedMergeMeta(t);
                  const seedPayloadJson = seedMeta
                    ? JSON.stringify(
                        {
                          mode: seedMeta.mode,
                          seed: seedMeta.seed,
                          ...(seedMeta.previousSeed ? { previousSeed: seedMeta.previousSeed } : {}),
                          ...(seedMeta.targetElementId
                            ? { targetElementId: seedMeta.targetElementId }
                            : {}),
                          allowBboxSuggestions: Boolean(seedMeta.allowBboxSuggestions),
                        },
                        null,
                        2,
                      )
                    : null;
                  const hasDiff = Boolean(t.beforePrompt && t.beforePrompt !== t.compiledPrompt);
                  const hasJsonPayloads = Boolean(
                    seedPayloadJson || t.beforePrompt || t.compiledPrompt,
                  );
                  const isGenerating = generatingTrialId === t.id;
                  // Harvest trials are extraction evals: no generated output, vote or ComfyUI actions.
                  const isHarvestTrial = Boolean(t.harvestAudit);
                  const badgeVariant =
                    t.status === 'infra_error'
                      ? 'warning'
                      : t.status === 'failed' ||
                          t.status === 'error' ||
                          t.status === 'schema_reject'
                        ? 'danger'
                        : t.status === 'skipped' || t.status === 'cancelled'
                          ? 'neutral'
                          : 'success';
                  return html`
                    <div class="trial-card">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                        <strong>${this.#trialHeadingLabel(t)}</strong>
                        <en-badge variant=${badgeVariant}>
                          ${t.status} · ${t.compositeScore}/100
                        </en-badge>
                      </div>
                      ${
                        isHarvestTrial
                          ? nothing
                          : html`<p class="muted">
                        ${t.compactChars} chars (~${t.estimatedTokens} tokens) · Total ${t.durationMs}ms
                        ${t.llmProvider ? ` · LLM: ${t.llmProvider} (${t.llmDurationMs ?? 0}ms)` : ''}
                        ${t.llmSummary ? ` · ${t.llmSummary}` : ''}
                        ${typeof t.renderDurationMs === 'number' && t.renderDurationMs > 0 ? ` · Render: ${t.renderDurationMs}ms` : ''}
                        ${t.cacheHit ? ' · Cached' : ''}
                      </p>`
                      }
                      ${
                        t.error
                          ? html`
                            <en-alert
                              variant="danger"
                              data-testid="evals-trial-error"
                              style="white-space:pre-wrap;word-break:break-word;"
                            >${t.error}</en-alert>
                          `
                          : nothing
                      }
                      ${renderHarvestTrialInspectSection(
                        t,
                        t.harvestAudit
                          ? this.#store.getFixturePreview(t.harvestAudit.fixtureId)
                          : undefined,
                      )}
                      ${renderReferenceFidelityTrialInspectSection(t)}
                      ${renderMultiRefTrialInspectSection(t)}
                      ${renderClusteringTrialInspectSection(t, {
                        getFixturePreview: (fxId) =>
                          this.#store.getFixturePreview(fxId).fixtureImageUrl ?? undefined,
                      })}
                      ${
                        t.scoreBreakdown && t.scoreBreakdown.length > 0
                          ? html`
                            <div class="score-breakdown">
                              <span class="compare-label">Score Breakdown (${t.compositeScore} / 100)</span>
                              ${t.scoreBreakdown.map(
                                (chk) => html`
                                  <div class="score-breakdown-row">
                                    <span>
                                      <strong>${chk.kind === 'info' ? 'ⓘ' : chk.passed ? '✓' : '✗'} ${chk.label}:</strong>
                                      <span class="muted">${chk.reason}</span>
                                    </span>
                                    ${
                                      chk.kind === 'gate'
                                        ? html`<en-badge variant=${chk.passed ? 'success' : 'danger'}>${chk.passed ? 'gate passed' : 'gate failed'}</en-badge>`
                                        : chk.kind === 'info'
                                          ? html`<en-badge variant="neutral">not scored</en-badge>`
                                          : html`<en-badge variant=${chk.passed ? 'success' : 'danger'}>+${chk.earned}/${chk.max}</en-badge>`
                                    }
                                  </div>
                                `,
                              )}
                            </div>
                          `
                          : nothing
                      }
                      ${
                        t.pixelAudit
                          ? html`
                            <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
                              ${
                                typeof t.pixelAudit.globalPaletteHitPct === 'number'
                                  ? html`<en-badge variant="neutral">Palette Hit ${Math.round(t.pixelAudit.globalPaletteHitPct)}%</en-badge>`
                                  : nothing
                              }
                              <en-badge variant="neutral">Mean Lum ${Math.round(t.pixelAudit.meanLuminance)}</en-badge>
                              ${
                                typeof t.pixelAudit.outsideBBoxPsnrDb === 'number'
                                  ? html`<en-badge variant="accent">Outside-BBox PSNR ${t.pixelAudit.outsideBBoxPsnrDb.toFixed(1)} dB</en-badge>`
                                  : nothing
                              }
                            </div>
                          `
                          : nothing
                      }
                      ${
                        !isHarvestTrial &&
                        !t.referenceFidelityAudit &&
                        (t.beforeImageUrl || t.imageUrl)
                          ? html`
                            <div class="compare-grid">
                              ${
                                t.beforeImageUrl
                                  ? html`
                                    <div class="compare-pane">
                                      <span class="compare-label">Before (Input Prompt)</span>
                                      <ideogram-expandable-image
                                        class="compare-img"
                                        src=${t.beforeImageUrl}
                                        alt=${`Trial ${t.trialIndex + 1} before output`}
                                        caption=${`Trial #${t.trialIndex + 1} · Before (Input Prompt)`}
                                      ></ideogram-expandable-image>
                                    </div>
                                  `
                                  : nothing
                              }
                              ${
                                t.imageUrl
                                  ? html`
                                    <div class="compare-pane">
                                      <span class="compare-label">
                                        ${t.beforeImageUrl ? 'After (Processed Prompt)' : 'Generated Output'}
                                      </span>
                                      <ideogram-expandable-image
                                        class="compare-img"
                                        src=${t.imageUrl}
                                        alt=${`Trial ${t.trialIndex + 1} output`}
                                        caption=${`Trial #${t.trialIndex + 1} · ${t.beforeImageUrl ? 'After (Processed Prompt)' : 'Generated Output'}`}
                                      ></ideogram-expandable-image>
                                    </div>
                                  `
                                  : nothing
                              }
                            </div>
                          `
                          : nothing
                      }
                      ${hasJsonPayloads ? this.#renderJsonToolbar() : nothing}
                      ${
                        seedPayloadJson
                          ? this.#renderJsonPane(
                              `Seed Object (${seedMeta?.mode === 'replace' ? 'Replace' : 'Apply'})`,
                              seedPayloadJson,
                              `${t.id}:seed`,
                              'Seed modifier object JSON',
                            )
                          : nothing
                      }
                      ${
                        hasDiff && t.beforePrompt
                          ? html`
                            <div class="compare-grid">
                              ${this.#renderJsonPane(
                                'Before (Input JSON)',
                                t.beforePrompt,
                                `${t.id}:before`,
                                'Before input prompt JSON',
                              )}
                              ${this.#renderJsonPane(
                                'After (Processed JSON)',
                                t.compiledPrompt,
                                `${t.id}:after`,
                                'After processed prompt JSON',
                              )}
                            </div>
                          `
                          : t.compiledPrompt
                            ? this.#renderJsonPane(
                                'Compiled JSON',
                                t.compiledPrompt,
                                `${t.id}:compiled`,
                                'Compiled prompt JSON',
                              )
                            : t.beforePrompt
                              ? this.#renderJsonPane(
                                  'Before (Input JSON)',
                                  t.beforePrompt,
                                  `${t.id}:before`,
                                  'Before input prompt JSON',
                                )
                              : nothing
                      }
                      <div style="display:flex;gap:0.4rem;flex-wrap:wrap;align-items:center;">
                        ${
                          isHarvestTrial
                            ? nothing
                            : html`
                        <en-button
                          variant="primary"
                          size="small"
                          ?loading=${isGenerating}
                          @click=${() => void this.#store.generateImagesForTrial(t.id)}
                        >
                          ${t.imageUrl ? 'Regenerate Image(s)' : 'Generate Image(s) via ComfyUI'}
                        </en-button>
                        <en-button
                          variant=${t.humanVote === 'pass' ? 'primary' : 'secondary'}
                          size="small"
                          ?disabled=${!evalQueueSupported}
                          @click=${() => this.#store.voteTrial(t.id, 'pass')}
                        >
                          Mark Pass
                        </en-button>
                        <en-button
                          variant=${t.humanVote === 'fail' ? 'danger' : 'ghost'}
                          size="small"
                          ?disabled=${!evalQueueSupported}
                          @click=${() => this.#store.voteTrial(t.id, 'fail')}
                        >
                          Mark Fail
                        </en-button>
                            `
                        }
                        ${
                          isHarvestTrial && isHarvestTrialDisabled(t)
                            ? nothing
                            : html`
                        <a
                          class="canvas-link-btn canvas-link-btn--ghost"
                          href=${isHarvestTrialDisabled(t) ? '' : '/canvas-pro'}
                          aria-disabled=${isHarvestTrialDisabled(t) ? 'true' : 'false'}
                          tabindex=${isHarvestTrialDisabled(t) ? '-1' : '0'}
                          title=${
                            isHarvestTrialDisabled(t)
                              ? 'Only t2i-caption extraction outputs with compiled prompt JSON can open in Canvas.'
                              : 'Load compiled prompt JSON into Canvas Pro (Command-Click for new tab)'
                          }
                          @click=${(event: MouseEvent) =>
                            this.#handleTrialSurfaceLinkClick(event, t, isHarvestTrialDisabled(t))}
                          @auxclick=${(event: MouseEvent) => {
                            if (event.button === 1 && !isHarvestTrialDisabled(t)) {
                              this.#prepareTrialCanvasSession(t);
                            }
                          }}
                        >
                          Load in Canvas Pro
                        </a>
                            `
                        }
                        ${
                          t.beforePrompt
                            ? html`
                              <a
                                class="canvas-link-btn canvas-link-btn--ghost"
                                href="/canvas-pro"
                                data-open-source-prompt=${t.id}
                                title="Open source prompt JSON (before modifier was applied) in Canvas Pro (Command-Click for new tab)"
                                @click=${(event: MouseEvent) =>
                                  this.#handleTrialSurfaceLinkClick(event, t, false, 'before')}
                                @auxclick=${(event: MouseEvent) => {
                                  if (event.button === 1) {
                                    this.#prepareTrialCanvasSession(t, 'before');
                                  }
                                }}
                              >
                                Open Source Prompt
                              </a>
                            `
                            : nothing
                        }
                        ${
                          (
                            activeRun?.trackKind === 'harvest-extraction' &&
                              (t.status === 'error' ||
                                t.status === 'failed' ||
                                t.status === 'cancelled')
                          ) ||
                          (
                            activeRun?.suiteIds.includes('reference-fidelity-v1') &&
                              (t.status === 'infra_error' ||
                                t.status === 'error' ||
                                t.status === 'cancelled')
                          )
                            ? html`
                              <en-button
                                data-testid="evals-retry-trial-btn"
                                variant="secondary"
                                size="small"
                                ?loading=${retryingTrialId === t.id}
                                ?disabled=${Boolean(retryingTrialId) && retryingTrialId !== t.id}
                                title="Manually re-run this single trial in-place and persist the updated run"
                                @click=${() =>
                                  void (
                                    activeRun?.suiteIds.includes('reference-fidelity-v1')
                                      ? this.#store.retryReferenceFidelityTrial(t.id)
                                      : this.#store.retryHarvestTrial(t.id)
                                  )}
                              >
                                Retry Trial
                              </en-button>
                            `
                            : nothing
                        }
                      </div>
                    </div>
                  `;
                })()}
              </div>
            `
            : nothing
        }
      </en-drawer>

      <en-drawer
        id="evals-config-guide-drawer"
        placement="end"
        label="Evaluation Configuration Guide"
        ?open=${this.configGuideOpen}
        @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
          if (e.composedPath()[0] === e.currentTarget && e.detail?.proposed === false) {
            this.configGuideOpen = false;
          }
        }}
      >
        <div class="drawer-body">
          <section class="guide-section">
            <h3>Run Presets (Smoke · Standard · Deep)</h3>
            <p>Quickly configure Trials (<code>n</code>) and Target (<code>k</code>) for your desired confidence level:</p>
            <ul>
              <li><strong>Smoke (n=1, k=1):</strong> Fast single-trial verification of LLM processing and ComfyUI rendering.</li>
              <li><strong>Standard (n=5, k=3):</strong> Balanced reliability benchmark across 5 seeds.</li>
              <li><strong>Deep (n=10, k=5):</strong> High-confidence regression testing before major prompt or compiler changes.</li>
            </ul>
          </section>

          <section class="guide-section">
            <h3>Trials (n) &amp; Target k (<code>pass@k</code> vs. <code>pass^k</code>)</h3>
            <p>Non-deterministic LLM and diffusion runs vary across seeds. We report two complementary metrics:</p>
            <ul>
              <li><strong><code>pass@k</code> (Capability):</strong> Probability that <em>at least 1</em> of <code>k</code> trials succeeds. Useful for exploring creative ceiling.</li>
              <li><strong><code>pass^k</code> (Consistency):</strong> Probability that <em>all k consecutive</em> trials succeed. This is the primary bar for Winners/Losers because production UX must work reliably every time.</li>
            </ul>
          </section>

          <section class="guide-section">
            <h3>Harvest Extraction Metrics &amp; Timings</h3>
            <ul>
              <li><strong>OKLab ΔE:</strong> Perceptual mean-minimum distance between predicted and expected color swatches (lower is closer).</li>
              <li><strong>BBox F1 &amp; Hallucinations:</strong> Greedy best-first IoU matching (<code>&gt;= 0.50</code> matched, <code>&lt; 0.15</code> hallucination penalty).</li>
              <li><strong>Cold vs. Warm Timing:</strong> Separates model load latency (<code>loadDurationMs</code>) from active token/inference latency (<code>inferenceDurationMs</code>).</li>
              <li><strong>Bisect Count:</strong> Number of recursive batch splits required when a multi-image comparison returns malformed JSON (floor <code>N = 2</code>, max depth <code>2</code>).</li>
              <li><strong>Stage 0 Top-K Recall:</strong> Fraction of ground-truth entity cluster pairs surfaced by fast client-side OKLab palette + dHash similarity before invoking a VLM.</li>
            </ul>
          </section>

          <section class="guide-section">
            <h3>Batching Modes</h3>
            <ul>
              <li><strong>VRAM Two-Phase (All LLM → ComfyUI) [Default]:</strong> Runs non-deterministic LLM tool calls (Ollama / Magic Prompt) and then renders Before &amp; After images through ComfyUI without thrashing GPU VRAM between models.</li>
              <li><strong>Preflight &amp; Schema Only (Fast):</strong> Validates JSON ordering, character/token budget, and deterministic compiler rules without calling ComfyUI. Ideal for rapid CI checks.</li>
              <li><strong>Progressive k-Step Funnel:</strong> Runs trial 1 first and promotes passing strategies to full <code>n</code> trials.</li>
              <li><strong>Content-Addressed Cache &amp; Resume:</strong> Reuses cached results for identical prompt + seed + model hashes across interrupted runs.</li>
            </ul>
          </section>

          <section class="guide-section">
            <h3>Stimulus, Seed Policy &amp; Resolution</h3>
            <ul>
              <li><strong>Stimulus:</strong> Filter cases by <code>Static JSON</code>, <code>Compiler / Snapback</code>, <code>Comfy Magic Prompt LoRA</code>, or <code>Ollama qwen4</code>.</li>
              <li><strong>Seed Policy:</strong> <code>Canonical Seed Bank</code> uses fixed seeds across runs so A/B comparisons isolate prompt changes; <code>Random Seeds</code> tests general robustness.</li>
              <li><strong>Resolution:</strong> Choose <code>1 MP Fast</code> (quickest eval loop), <code>2 MP Crisp Type</code> (typography fidelity), or <code>4 MP Ultra</code>.</li>
            </ul>
          </section>

          <section class="guide-section">
            <h3>What does "Pin Baseline" do?</h3>
            <p>
              Clicking <strong>Pin Baseline</strong> saves the current suite's <code>pass^k</code> and composite scores to
              <code>evals-results/baselines/&lt;suiteId&gt;.baseline.json</code> (committed as plain Git JSON).
              Every future run automatically computes <code>Δ vs. Baseline</code> and flags a <strong>Regression</strong>
              if a strategy's reliability drops below your pinned benchmark.
            </p>
          </section>
        </div>
      </en-drawer>

      <en-drawer
        id="evals-criteria-drawer"
        placement="end"
        label="Success &amp; Failure Criteria"
        ?open=${this.criteriaDrawerOpen}
        @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
          if (e.composedPath()[0] === e.currentTarget && e.detail?.proposed === false) {
            this.criteriaDrawerOpen = false;
          }
        }}
      >
        ${(() => {
          const criteria = config.criteria ?? DEFAULT_EVAL_SUCCESS_CRITERIA;
          return html`
            <div class="drawer-body">
              <p class="muted">
                Adjusting these thresholds immediately re-evaluates pass/fail verdicts for the active run and applies to future runs.
              </p>
              <en-number-field
                id="evals-criteria-min-score"
                label="Min Passing Composite Score (0-100)"
                min="0"
                max="100"
                step="5"
                value=${String(criteria.minCompositeScore)}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => {
                      const v = Number.parseInt(val, 10);
                      if (Number.isFinite(v)) this.#store.updateCriteria({ minCompositeScore: v });
                    },
                  )}
              ></en-number-field>
              <en-number-field
                id="evals-criteria-max-conflicts"
                label="Max Coherency Conflicts Allowed"
                min="0"
                max="10"
                step="1"
                value=${String(criteria.maxCoherencyConflicts)}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => {
                      const v = Number.parseInt(val, 10);
                      if (Number.isFinite(v)) {
                        this.#store.updateCriteria({ maxCoherencyConflicts: v });
                      }
                    },
                  )}
              ></en-number-field>
              <en-number-field
                id="evals-criteria-max-chars"
                label="Max Compact JSON Characters"
                min="1000"
                max="12000"
                step="200"
                value=${String(criteria.maxChars)}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => {
                      const v = Number.parseInt(val, 10);
                      if (Number.isFinite(v)) this.#store.updateCriteria({ maxChars: v });
                    },
                  )}
              ></en-number-field>
              <en-switch
                id="evals-criteria-require-schema"
                label="Require Valid Ideogram 4.6 Dev Schema"
                ?checked=${criteria.requireSchemaValid}
                @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
                  if (typeof e.detail?.proposed === 'boolean') {
                    this.#store.updateCriteria({ requireSchemaValid: e.detail.proposed });
                  }
                }}
              ></en-switch>
            </div>
          `;
        })()}
      </en-drawer>

      <en-drawer
        id="evals-prompts-drawer"
        placement="end"
        label="Eval Prompts &amp; Alternative Strategies"
        ?open=${this.promptReviewCaseId !== null}
        @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
          if (e.composedPath()[0] === e.currentTarget && e.detail?.proposed === false) {
            this.promptReviewCaseId = null;
          }
        }}
      >
        ${(() => {
          if (!this.promptReviewCaseId) return nothing;
          const [suiteId, caseId] = this.promptReviewCaseId.split('::');
          const foundSuite = suites.find((s) => s.id === suiteId);
          const foundCase = foundSuite?.cases.find((c) => c.id === caseId);
          if (!foundCase) return nothing;
          const isHarvestSuite = foundSuite?.trackKind === 'harvest-extraction';
          const defaultVisionPrompt =
            foundCase.topology === 'single-quality'
              ? DEFAULT_EXTRACTION_PROMPT
              : DEFAULT_COMPARE_PROMPT;
          return html`
            <div class="drawer-body">
              <div>
                <strong>${foundCase.title}</strong>
                <p class="muted">${foundCase.description}</p>
              </div>
              ${foundCase.strategies.map((st) => {
                const overrideKey = `${foundCase.id}::${st.id}`;
                const activeOverride = promptOverrides[overrideKey];
                const heading = st.modelId ? `${st.label} · ${st.modelId}` : st.label;
                return html`
                  <div class="trial-card">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
                      <strong>${heading}</strong>
                      <en-badge variant="neutral">${st.stimulus}</en-badge>
                    </div>
                    <p class="muted">${st.description}</p>
                    ${
                      st.samplePromptJson
                        ? html`
                          <pre
                            class="json-preview"
                            tabindex="0"
                            aria-label=${`Prompt JSON for ${heading}`}
                          >${st.samplePromptJson}</pre>
                        `
                        : isHarvestSuite && st.stimulus === 'ollama-vision'
                          ? html`
                            <en-textarea
                              label=${
                                activeOverride
                                  ? 'Prompt Template (Custom Override Active)'
                                  : foundCase.topology === 'single-quality'
                                    ? 'Default Extraction Prompt Sent to /api/chat'
                                    : 'Default Comparison Prompt Sent to /api/chat'
                              }
                              rows="6"
                              value=${activeOverride ?? st.promptTemplate ?? defaultVisionPrompt}
                              @en-input=${(event: Event) =>
                                observeLiveDraftInput(event, (val) => {
                                  const baseline = st.promptTemplate ?? defaultVisionPrompt;
                                  this.#store.setPromptOverride(
                                    foundCase.id,
                                    st.id,
                                    val.trim() === baseline.trim() ? '' : val,
                                  );
                                })}
                            ></en-textarea>
                            ${
                              activeOverride
                                ? html`
                                  <en-button
                                    variant="ghost"
                                    size="small"
                                    @click=${() =>
                                      this.#store.setPromptOverride(foundCase.id, st.id, '')}
                                  >
                                    Reset to Default Prompt
                                  </en-button>
                                `
                                : nothing
                            }
                          `
                          : isHarvestSuite && st.stimulus === 'ollama-systemone'
                            ? html`
                              <pre
                                class="json-preview"
                                tabindex="0"
                                aria-label=${`System 1 confirmation instruction for ${heading}`}
                              >${`POST /v1/systemone (1 image per request)\nschema.present.instructions:\n"Determine whether the <kind> "<queryLabel>" is visible in this image."`}</pre>
                            `
                            : isHarvestSuite && st.stimulus === 'comfy-magic-prompt'
                              ? html`
                                <p class="muted">
                                  Sends the reference image directly through ComfyUI
                                  <code>Ideogram46MagicPrompt</code> + MagicPrompt LoRA (no text
                                  prompt template).
                                </p>
                              `
                              : html`<p class="muted">Uses default studio ceramicist baseline prompt.</p>`
                    }
                  </div>
                `;
              })}
              <div class="trial-card">
                <strong>Add Alternative Prompt / Strategy</strong>
                <en-text-field
                  id="evals-custom-strategy-label"
                  label="Strategy Name"
                  placeholder="e.g. Concise Narrative v2"
                  value=${this.customPromptLabel}
                  @en-input=${(event: Event) =>
                    observeLiveDraftInput(event, (val) => {
                      this.customPromptLabel = val;
                    })}
                ></en-text-field>
                <en-select
                  id="evals-custom-strategy-stimulus"
                  label="Stimulus"
                  value=${this.customPromptStimulus}
                  @en-change=${(event: Event) =>
                    observeAcceptedChange(
                      event,
                      (host: HTMLElement & { value: string }) => host.value,
                      (val) => {
                        this.customPromptStimulus = val as EvalStimulusMode;
                      },
                    )}
                >
                  <en-select-option value="ollama-qwen4">Ollama qwen4</en-select-option>
                  <en-select-option value="ollama-vision">Ollama Vision</en-select-option>
                  <en-select-option value="ollama-systemone">Ollama System-One</en-select-option>
                  <en-select-option value="comfy-magic-prompt">Comfy Magic Prompt LoRA</en-select-option>
                  <en-select-option value="static-json">Static JSON</en-select-option>
                  <en-select-option value="compiler-edit">Compiler / Snapback</en-select-option>
                </en-select>
                <en-textarea
                  id="evals-custom-strategy-json"
                  label="Prompt JSON (or paste an existing Ideogram caption)"
                  rows="6"
                  value=${this.customPromptJson || foundCase.strategies[0]?.samplePromptJson || ''}
                  @en-input=${(event: Event) =>
                    observeLiveDraftInput(event, (val) => {
                      this.customPromptJson = val;
                    })}
                ></en-textarea>
                <en-button
                  id="evals-add-custom-strategy-btn"
                  variant="primary"
                  size="small"
                  @click=${() => {
                    const raw =
                      this.customPromptJson.trim() ||
                      foundCase.strategies[0]?.samplePromptJson ||
                      '{}';
                    this.#store.addCustomStrategy(foundCase.suiteId, foundCase.id, {
                      label: this.customPromptLabel || 'Alternative Prompt Variant',
                      stimulus: this.customPromptStimulus,
                      samplePromptJson: raw,
                    });
                    this.customPromptLabel = '';
                    this.customPromptJson = '';
                  }}
                >
                  Add Strategy to Case
                </en-button>
              </div>
            </div>
          `;
        })()}
      </en-drawer>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-evals-app': IdeogramEvalsApp;
  }
}
