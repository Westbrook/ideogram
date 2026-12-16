/**
 * Prompt & Abstraction Evaluation Workbench (`/evals`, `<ideogram-evals-app>`).
 * Standalone evaluation surface:
 *   - NOT linked from any other studio surface (`<ideogram-surface-nav>` remains untouched)
 *   - Links outbound to all 6 studio pages (`Form`, `Canvas`, `Boards`, `Canvas Pro`, `Boards Pro`, `Elements`)
 *   - Lists, filters, runs, and charts `pass@k` vs. `pass^k` across strategies with explicit Winner/Loser callouts
 *   - Persists runs & baselines directly to `evals-results/` (Git LFS for PNGs, Git text for JSON)
 */
import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { barChart, type ChartDatum } from '@en-reve/primitives/templates/chart.js';
import { css, html, LitElement, nothing } from 'lit';
import type { DiffusionBearModelsStatus, MegapixelTier } from '../schema/ideogram-types.js';
import type { OllamaServiceStatus } from '../server/ollama-client.js';
import {
  EVAL_RUN_PRESETS,
  type EvalBatchMode,
  type EvalRunRecord,
  type EvalSeedPolicy,
  type EvalStimulusMode,
  type EvalStrategySummary,
  type EvalSuiteBaseline,
} from '../state/eval-metrics.js';
import {
  type IdeogramEvalsBootstrap,
  type IdeogramEvalsSnapshot,
  IdeogramEvalsStore,
} from '../state/ideogram-evals-store.js';
import { observeAcceptedChange, observeLiveDraftInput } from './change-events.js';

const STUDIO_OUTBOUND_LINKS: readonly { readonly href: string; readonly label: string }[] = [
  { href: '/canvas-pro', label: 'Canvas Pro' },
  { href: '/boards-pro', label: 'Boards Pro' },
  { href: '/', label: 'Form' },
  { href: '/canvas', label: 'Canvas' },
  { href: '/boards', label: 'Boards' },
  { href: '/elements', label: 'Elements' },
];

export class IdeogramEvalsApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
  };

  declare bootstrap?: IdeogramEvalsBootstrap;

  #store: IdeogramEvalsStore;
  #observer: SignalController<IdeogramEvalsSnapshot>;
  #hydrated = false;

  constructor() {
    super();
    this.#store = new IdeogramEvalsStore();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      min-block-size: 100dvh;
      background: var(--en-color-canvas, Canvas);
      color: var(--en-color-text, CanvasText);
      font-family: var(--en-font-family-sans, system-ui, -apple-system, sans-serif);
      -webkit-font-smoothing: antialiased;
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
      border-radius: var(--en-radius-surface, 10px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface, Canvas);
      display: grid;
      gap: 0.35rem;
    }

    .verdict-card--winner {
      border-color: color-mix(in srgb, var(--en-color-success, #22c55e) 55%, transparent);
    }

    .verdict-card--loser {
      border-color: color-mix(in srgb, var(--en-color-danger, #ef4444) 50%, transparent);
    }

    .matrix-wrap {
      overflow-x: auto;
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      border-radius: var(--en-radius-surface, 10px);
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

    .drawer-body {
      display: grid;
      gap: 0.9rem;
      padding: 0.5rem 0;
    }

    .trial-card {
      padding: 0.75rem;
      border-radius: 8px;
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      display: grid;
      gap: 0.5rem;
    }

    pre.json-preview {
      margin: 0;
      padding: 0.65rem;
      border-radius: 6px;
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.06));
      font-size: 0.74rem;
      overflow-x: auto;
      max-block-size: 14rem;
    }
  `;

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('bootstrap') && this.bootstrap && !this.#hydrated) {
      this.#store = new IdeogramEvalsStore(this.bootstrap);
      this.#observer = new SignalController(this, () => this.#store.snapshot.get());
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== 'undefined' && !this.#hydrated) {
      this.#hydrated = true;
      void this.#refreshBackendAndDiskState();
    }
  }

  async #refreshBackendAndDiskState(): Promise<void> {
    try {
      const [modelsRes, ollamaRes, runsRes] = await Promise.all([
        fetch('/api/models').catch(() => null),
        fetch('/api/ollama/status').catch(() => null),
        fetch('/api/evals/runs').catch(() => null),
      ]);
      if (modelsRes?.ok) {
        this.#store.setModelsStatus((await modelsRes.json()) as DiffusionBearModelsStatus);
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

  #buildShootoutChartData(summaries: readonly EvalStrategySummary[]): ChartDatum[] {
    return summaries.slice(0, 10).map((s) => ({
      key: `${s.caseId}::${s.strategyId}`,
      label: s.strategyLabel,
      value: Math.round(s.passPowK * 100),
    }));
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

  protected override render() {
    const snap = this.#store.snapshot.get();
    void this.#observer;
    const {
      suites,
      selectedSuiteId,
      stimulusFilter,
      searchQuery,
      config,
      modelsStatus,
      runs,
      activeRun,
      activeSummaries,
      filteredCases,
      runnerProgress,
      inspectedKey,
      statusMessage,
    } = snap;

    const isRunning = runnerProgress.phase === 'running';
    const isPaused = runnerProgress.phase === 'paused';
    const winners = activeSummaries.filter((s) => s.verdict === 'winner');
    const losers = activeSummaries.filter(
      (s) => s.verdict === 'loser' || s.verdict === 'regression',
    );
    const shootoutChartData = this.#buildShootoutChartData(activeSummaries);
    const trendChartData = this.#buildTrendChartData(runs);

    const inspectedSummary = inspectedKey
      ? (activeSummaries.find(
          (s) => `${s.suiteId}::${s.caseId}::${s.strategyId}` === inspectedKey,
        ) ?? null)
      : null;
    const inspectedTrials =
      inspectedSummary && activeRun
        ? activeRun.trials.filter(
            (t) =>
              t.suiteId === inspectedSummary.suiteId &&
              t.caseId === inspectedSummary.caseId &&
              t.strategyId === inspectedSummary.strategyId,
          )
        : [];

    return html`
      <header class="topbar" role="banner">
        <div class="topbar-left">
          <h1 class="brand-title">Ideogram Evals Workbench</h1>
          <en-badge variant=${modelsStatus?.reachable ? 'success' : 'warning'}>
            ${
              modelsStatus?.reachable
                ? `ComfyUI Connected · ${modelsStatus.recommendedModel}`
                : 'ComfyUI Offline (Preflight Ready)'
            }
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
            isRunning
              ? html`
                <en-button
                  id="evals-pause-btn"
                  variant="secondary"
                  size="small"
                  @click=${() => this.#store.pauseRun()}
                >
                  Pause
                </en-button>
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
                  ?loading=${isPaused}
                  @click=${() => void this.#store.runSelectedSuite()}
                >
                  <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
                  Run ${filteredCases.length} Case${filteredCases.length === 1 ? '' : 's'}
                </en-button>
              `
          }
        </div>
      </header>

      <main class="workbench" id="evals-main">
        <en-card>
          <div slot="header" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;">
            <div>
              <strong>Batch Runner, Reliability (<code>pass@k</code> / <code>pass^k</code>) &amp; Filters</strong>
              <p class="muted">
                Results persist to <code>evals-results/</code> (JSON in Git text, PNGs in Git LFS).
              </p>
            </div>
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
                <en-select-option value="all">All Suites (${suites.length})</en-select-option>
                ${suites.map(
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
              </en-select>
            </div>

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
                <en-select-option value="preflight-only">Preflight &amp; Schema Only (Fast)</en-select-option>
                <en-select-option value="vram-two-phase">VRAM Two-Phase (All LLM → ComfyUI)</en-select-option>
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
                    ${runnerProgress.completedTrials} / ${runnerProgress.totalTrials} trials
                    (${runnerProgress.cacheHits} cached) · ${runnerProgress.currentLabel}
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
                  <div slot="header"><strong>Strategy Reliability Shootout (pass^${config.targetK} %)</strong></div>
                  <en-chart
                    id="evals-shootout-chart"
                    label="Strategy pass^k reliability comparison"
                    summary="Compares consecutive reliability pass^k percentage across evaluated prompting and ComfyUI strategies."
                    .data=${shootoutChartData}
                    .renderer=${barChart}
                  ></en-chart>
                </en-card>

                <en-card>
                  <div slot="header"><strong>Reliability Over Time (Run History)</strong></div>
                  <en-chart
                    id="evals-trend-chart"
                    label="Historical run pass^k trend"
                    summary="Tracks mean pass^k reliability across consecutive evaluation runs stored in evals-results/."
                    .data=${trendChartData}
                    .renderer=${barChart}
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
                        <th>pass@${config.targetK}</th>
                        <th>pass^${config.targetK}</th>
                        <th>Score</th>
                        <th>Verdict</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${activeSummaries.map((s) => {
                        const rowKey = `${s.suiteId}::${s.caseId}::${s.strategyId}`;
                        const badgeVariant =
                          s.verdict === 'winner'
                            ? 'success'
                            : s.verdict === 'loser' || s.verdict === 'regression'
                              ? 'danger'
                              : 'neutral';
                        return html`
                          <tr>
                            <td>
                              <strong>${s.strategyLabel}</strong>
                              <div class="muted">${s.suiteId} · ${s.caseId}</div>
                            </td>
                            <td><code>${s.stimulus}</code></td>
                            <td>${s.passedC} / ${s.trialsN}</td>
                            <td>${Math.round(s.passAt1 * 100)}%</td>
                            <td>${Math.round(s.passAtK * 100)}%</td>
                            <td><strong>${Math.round(s.passPowK * 100)}%</strong></td>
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
                            <td style="display:flex;gap:0.35rem;">
                              <en-button
                                variant="secondary"
                                size="small"
                                @click=${() => this.#store.setInspectedKey(rowKey)}
                              >
                                Inspect
                              </en-button>
                              <en-button
                                variant="ghost"
                                size="small"
                                @click=${() => void this.#store.pinCurrentSuiteBaseline(s.suiteId)}
                              >
                                Pin Baseline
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
                          </tr>
                        `,
                      )}
                    </tbody>
                  </table>
                `
            }
          </div>
        </section>
      </main>

      <en-drawer
        id="evals-trial-drawer"
        placement="end"
        label=${inspectedSummary ? inspectedSummary.strategyLabel : 'Trial Inspector'}
        ?open=${inspectedSummary !== null}
        @en-close=${() => this.#store.setInspectedKey(null)}
      >
        ${
          inspectedSummary
            ? html`
              <div class="drawer-body">
                <div style="display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center;">
                  <en-badge variant="accent">pass@${inspectedSummary.targetK}: ${Math.round(inspectedSummary.passAtK * 100)}%</en-badge>
                  <en-badge variant="success">pass^${inspectedSummary.targetK}: ${Math.round(inspectedSummary.passPowK * 100)}%</en-badge>
                  <a class="outbound-link" href="/canvas-pro">Open in Canvas Pro →</a>
                </div>
                ${inspectedTrials.map(
                  (t) => html`
                    <div class="trial-card">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
                        <strong>Trial #${t.trialIndex + 1} · Seed ${t.seed}</strong>
                        <en-badge variant=${t.status === 'failed' || t.status === 'error' ? 'danger' : 'success'}>
                          ${t.status} · ${t.compositeScore}/100
                        </en-badge>
                      </div>
                      <p class="muted">
                        ${t.compactChars} chars (~${t.estimatedTokens} tokens) · ${t.durationMs}ms
                        ${t.cacheHit ? ' · Cached' : ''}
                      </p>
                      ${
                        t.imageUrl
                          ? html`<img src=${t.imageUrl} alt=${`Trial ${t.trialIndex + 1} output`} style="inline-size:100%;border-radius:6px;" />`
                          : nothing
                      }
                      <pre class="json-preview" tabindex="0" aria-label="Compiled prompt JSON">${t.compiledPrompt}</pre>
                      <div style="display:flex;gap:0.4rem;">
                        <en-button
                          variant=${t.humanVote === 'pass' ? 'primary' : 'secondary'}
                          size="small"
                          @click=${() => this.#store.voteTrial(t.id, 'pass')}
                        >
                          Mark Pass
                        </en-button>
                        <en-button
                          variant=${t.humanVote === 'fail' ? 'danger' : 'ghost'}
                          size="small"
                          @click=${() => this.#store.voteTrial(t.id, 'fail')}
                        >
                          Mark Fail
                        </en-button>
                      </div>
                    </div>
                  `,
                )}
              </div>
            `
            : nothing
        }
      </en-drawer>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-evals-app': IdeogramEvalsApp;
  }
}
