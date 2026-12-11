import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import type {
  DiffusionBearModelsStatus,
  GenerationJobStatusResponse,
  IdeogramBBox,
  IdeogramIntrospectionPackage,
} from '../schema/ideogram-types.js';
import type {
  OllamaServiceStatus,
  PromptNormalizationResult,
  PromptSimilarityDecision,
} from '../server/ollama-client.js';
import {
  type CanvasDeconstructionMode,
  type CanvasToolId,
  type IdeogramCanvasInitialBootstrap,
  IdeogramCanvasStore,
} from '../state/ideogram-canvas-store.js';
import { IDEOGRAM_STARTER_PRESETS } from '../state/ideogram-presets.js';
import { parseElementBBox, summarizeElementLabel } from '../state/prompt-coherency.js';
import { observeAcceptedChange } from './change-events.js';
import type { NormalizeRequestDetail } from './ideogram-coherency-panel.js';
import type { IdeogramJitInspector, SampleRegionRequestDetail } from './ideogram-jit-inspector.js';
import type { IdeogramFormSubmitDetail } from './ideogram-prompt-form.js';
import type { CanvasContextPointDetail, IdeogramWebGpuCanvas } from './ideogram-webgpu-canvas.js';

interface GenerateAsyncAcceptedResponse {
  readonly status: 'accepted' | 'done' | 'compiled';
  readonly jobId?: string;
  readonly model: string;
  readonly width: number;
  readonly height: number;
  readonly steps: number;
  readonly result?: IdeogramIntrospectionPackage;
  readonly error?: string;
}

type EnContextMenuElement = HTMLElement & {
  showFor: (target: HTMLElement, point?: { readonly x: number; readonly y: number }) => void;
};

export class IdeogramCanvasApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    contextPoint: { state: true },
    gpuBackendLabel: { state: true },
  };

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100dvh;
      max-block-size: 100dvh;
      overflow: hidden;
      font-family: var(--en-font-family-sans, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
      background: var(--en-color-canvas, Canvas);
      -webkit-font-smoothing: antialiased;
    }

    .skip-link {
      position: absolute;
      inset-block-start: 0.35rem;
      inset-inline-start: 0.75rem;
      z-index: 60;
      padding: 0.45rem 0.75rem;
      border-radius: var(--en-radius-control, 8px);
      background: var(--en-color-surface, Canvas);
      border: 2px solid var(--en-color-focus, Highlight);
      color: var(--en-color-text, CanvasText);
      font-size: 0.8125rem;
      font-weight: 600;
      text-decoration: none;
      transform: translateY(-220%);
      transition: transform 150ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    .skip-link:focus-visible {
      transform: translateY(0);
    }

    /* Single-row minimalist top bar */
    .topbar {
      flex: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      min-block-size: 3.25rem;
      padding: 0.375rem 0.875rem;
      border-block-end: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface, Canvas);
    }

    .topbar-left,
    .topbar-center,
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-inline-size: 0;
    }

    .app-heading {
      margin: 0;
      font-size: 0.9375rem;
      font-weight: 700;
      letter-spacing: -0.02em;
      white-space: nowrap;
    }

    .compare-link {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      min-block-size: 2rem;
      padding: 0.2rem 0.6rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      color: var(--en-color-text, CanvasText);
      font-size: 0.75rem;
      font-weight: 600;
      text-decoration: none;
      white-space: nowrap;
      transition: background-color 140ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    @media (hover: hover) and (pointer: fine) {
      .compare-link:hover {
        background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.11));
      }
    }

    .compare-link:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    .preset-compact {
      inline-size: 13rem;
      --en-field-gap: 0;
      --en-control-min-size: 2rem;
    }

    .preset-compact en-select::part(label) {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }

    .toolstrip {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      padding: 0.2rem;
      border-radius: calc(var(--en-radius-control, 8px) + 2px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .tool-btn {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.3rem;
      min-block-size: 2rem;
      min-inline-size: 2.25rem;
      padding: 0.2rem 0.55rem;
      border: 0;
      border-radius: var(--en-radius-control, 8px);
      background: transparent;
      color: var(--en-color-text, CanvasText);
      font: inherit;
      font-size: 0.75rem;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition:
        background-color 140ms cubic-bezier(0.23, 1, 0.32, 1),
        transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    .tool-btn:active {
      transform: scale(0.96);
    }

    .tool-btn[aria-pressed='true'] {
      background: var(--en-color-surface, Canvas);
      box-shadow: 0 1px 3px oklch(0 0 0 / 0.14);
      color: #b45309;
    }

    @media (prefers-color-scheme: dark) {
      .tool-btn[aria-pressed='true'] {
        color: #fbbf24;
      }
    }

    .tool-btn:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    .budget-pill {
      font-size: 0.75rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      white-space: nowrap;
    }

    /* Strictly bounded single-window workspace */
    .workspace {
      flex: 1;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
      display: grid;
      grid-template-columns: 12rem minmax(0, 1fr) 23.5rem;
    }

    .workspace[data-collapsed='true'] {
      grid-template-columns: 12rem minmax(0, 1fr);
    }

    /* Left compact layer & focus rail (internal scroll) */
    .layer-rail {
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      min-inline-size: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 0.625rem 0.5rem;
      gap: 0.35rem;
      border-inline-end: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface, Canvas);
    }

    .rail-group-title {
      margin: 0.35rem 0.4rem 0.15rem;
      font-size: 0.6875rem;
      font-weight: 650;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .rail-item {
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
      inline-size: 100%;
      min-block-size: 2.1rem;
      padding: 0.25rem 0.55rem;
      border: 1px solid transparent;
      border-radius: var(--en-radius-control, 8px);
      background: transparent;
      color: var(--en-color-text, CanvasText);
      font: inherit;
      font-size: 0.78125rem;
      font-weight: 550;
      text-align: left;
      cursor: pointer;
      transition: background-color 130ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    @media (hover: hover) and (pointer: fine) {
      .rail-item:hover {
        background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.07));
      }
    }

    .rail-item[aria-current='true'] {
      background: oklch(0.74 0.14 68 / 0.14);
      border-color: oklch(0.68 0.14 68 / 0.45);
      font-weight: 650;
    }

    .rail-item:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    .rail-item-label {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .rail-dot {
      inline-size: 0.48rem;
      block-size: 0.48rem;
      border-radius: 999px;
      flex: none;
    }

    .rail-add-row {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.3rem;
      margin-block-start: 0.25rem;
    }

    .rail-add-row en-button {
      inline-size: 100%;
      --en-button-inline-padding: 0.45rem;
      --en-control-min-size: 2rem;
    }

    .rail-add-row en-button::part(control) {
      inline-size: 100%;
      white-space: nowrap;
    }

    /* Center stage wrapper */
    .stage-column {
      position: relative;
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
    }

    .stage-hud-bottom {
      position: absolute;
      inset-block-end: 0.75rem;
      inset-inline-start: 0.75rem;
      inset-inline-end: 0.75rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      pointer-events: none;
      z-index: 18;
    }

    .hud-cluster {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.375rem;
      padding: 0.275rem 0.55rem;
      border-radius: 999px;
      background: color-mix(in oklch, var(--en-color-surface, Canvas) 92%, transparent);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.24));
      box-shadow: 0 4px 14px oklch(0 0 0 / 0.12);
      font-size: 0.71875rem;
      font-variant-numeric: tabular-nums;
      pointer-events: auto;
    }

    .hud-mode-btn {
      box-sizing: border-box;
      min-block-size: 1.6rem;
      padding: 0.15rem 0.5rem;
      border-radius: 999px;
      border: 0;
      background: transparent;
      color: var(--en-color-text, CanvasText);
      font: inherit;
      font-size: 0.71875rem;
      font-weight: 600;
      cursor: pointer;
    }

    .hud-mode-btn[aria-pressed='true'] {
      background: #b45309;
      color: #ffffff;
    }

    .hud-mode-btn:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    .run-toast {
      position: absolute;
      inset-block-start: 0.75rem;
      inset-inline-start: 50%;
      transform: translateX(-50%);
      display: flex;
      align-items: center;
      gap: 0.625rem;
      padding: 0.45rem 0.85rem;
      border-radius: 999px;
      background: var(--en-color-surface, Canvas);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.28));
      box-shadow: 0 8px 24px oklch(0 0 0 / 0.16);
      font-size: 0.78125rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      z-index: 25;
    }

    /* Right JIT Inspector column */
    .inspector-column {
      min-block-size: 0;
      min-inline-size: 0;
      block-size: 100%;
      overflow: hidden;
      border-inline-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.18));
    }

    .hidden-file-input {
      display: none;
    }

    .popover-inner {
      inline-size: min(24rem, 88vw);
      max-block-size: min(26rem, 70dvh);
      overflow-y: auto;
      padding: 0.25rem;
    }

    .menu-divider {
      block-size: 1px;
      margin: 0.25rem 0;
      background: var(--en-color-boundary, oklch(0.5 0 0 / 0.18));
    }

    .sr-status {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }

    /* Compact / Tablet / Mobile: keep strictly 100dvh single-window with internal panel scroll */
    @media (max-width: 960px) {
      .preset-compact,
      .budget-pill {
        display: none;
      }

      .workspace {
        grid-template-columns: 1fr;
        grid-template-rows: auto minmax(12.5rem, 48%) minmax(0, 1fr);
      }

      .workspace[data-collapsed='true'] {
        grid-template-columns: 1fr;
        grid-template-rows: auto minmax(0, 1fr);
      }

      .layer-rail {
        flex-direction: row;
        align-items: center;
        overflow-x: auto;
        overflow-y: hidden;
        padding: 0.35rem 0.625rem;
        border-inline-end: 0;
        border-block-end: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.18));
      }

      .rail-group-title {
        display: none;
      }

      .rail-item {
        inline-size: auto;
        flex: none;
      }

      .rail-add-row {
        display: flex;
        flex: none;
        margin: 0;
      }

      .rail-add-row en-button {
        inline-size: auto;
      }

      .stage-hud-bottom {
        position: static;
        flex: none;
        flex-wrap: nowrap;
        overflow-x: auto;
        overscroll-behavior-x: contain;
        padding: 0.325rem 0.5rem;
        gap: 0.375rem;
        border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.16));
        background: var(--en-color-surface, Canvas);
        pointer-events: auto;
      }

      .hud-cluster {
        flex: none;
        flex-wrap: nowrap;
        white-space: nowrap;
        box-shadow: none;
        padding: 0.15rem 0.45rem;
        --en-button-inline-padding: 0.45rem;
        --en-control-min-size: 1.7rem;
      }

      .inspector-column {
        border-inline-start: 0;
        border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.22));
      }
    }

    @media (max-width: 600px) {
      .topbar {
        gap: 0.375rem;
        padding: 0.325rem 0.5rem;
      }

      .topbar-left,
      .topbar-right {
        gap: 0.325rem;
      }

      .topbar-right {
        flex: none;
        --en-button-inline-padding: 0.475rem;
        --en-control-min-size: 1.95rem;
      }

      .app-heading {
        font-size: 0.84375rem;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .compare-link {
        padding: 0.15rem 0.45rem;
        min-block-size: 1.85rem;
        font-size: 0.71875rem;
      }

      .compare-studio-word {
        display: none;
      }

      .topbar-center {
        display: none;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .skip-link,
      .compare-link,
      .tool-btn,
      .rail-item {
        transition: none;
      }
    }
  `;

  #store = new IdeogramCanvasStore();
  #bootstrap?: IdeogramCanvasInitialBootstrap;
  #observer?: SignalController<ReturnType<IdeogramCanvasStore['snapshot']['get']>>;
  #activeRunToken = 0;
  #activeAbort?: AbortController;
  #similarityTimer?: ReturnType<typeof setTimeout>;
  #lastScoredKey = '';

  declare contextPoint: CanvasContextPointDetail | null;
  declare gpuBackendLabel: string;

  constructor() {
    super();
    this.contextPoint = null;
    this.gpuBackendLabel = 'WebGPU Stage';
  }

  get store(): IdeogramCanvasStore {
    return this.#store;
  }

  get bootstrap(): IdeogramCanvasInitialBootstrap | undefined {
    return this.#bootstrap;
  }

  set bootstrap(value: IdeogramCanvasInitialBootstrap | undefined) {
    this.#bootstrap = value;
    if (!value) return;
    this.#store = new IdeogramCanvasStore(value);
    this.#attachObserver();
    this.requestUpdate();
  }

  override connectedCallback(): void {
    this.#attachObserver();
    super.connectedCallback();
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.#handleShortcuts);
    }
  }

  override disconnectedCallback(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.#handleShortcuts);
    }
    if (this.#similarityTimer) clearTimeout(this.#similarityTimer);
    this.#cancelActiveRun(false);
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #attachObserver(): void {
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  protected override updated(): void {
    if (typeof window === 'undefined') return;
    this.#scheduleSystemOneSimilarityCheck();
  }

  async refreshServiceStatuses(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    await Promise.all([
      (async () => {
        try {
          const res = await fetch('/api/models', { headers: { Accept: 'application/json' } });
          if (res.ok) {
            const status = (await res.json()) as DiffusionBearModelsStatus;
            this.#store.studioStore.setModelsStatus(status);
          }
        } catch {
          // Offline DiffusionBear handled cleanly
        }
      })(),
      (async () => {
        try {
          const res = await fetch('/api/ollama/status', {
            headers: { Accept: 'application/json' },
          });
          if (res.ok) {
            const status = (await res.json()) as OllamaServiceStatus;
            this.#store.setOllamaStatus(status);
          }
        } catch {
          // Offline Ollama handled cleanly
        }
      })(),
    ]);
  }

  #scheduleSystemOneSimilarityCheck(): void {
    const snap = this.#store.snapshot.get();
    const frame = snap.deconstruction.frame;
    if (!frame) return;
    const compactPrompt = snap.studio.validation.compactPrompt;
    const key = `${frame.id}::${compactPrompt}`;
    if (key === this.#lastScoredKey) return;
    this.#lastScoredKey = key;

    if (this.#similarityTimer) clearTimeout(this.#similarityTimer);
    this.#similarityTimer = setTimeout(async () => {
      try {
        const res = await fetch('/api/ollama/similarity', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            previousDraft: frame.draftAtCapture,
            candidateDraft: this.#store.studioStore.draft.get(),
          }),
        });
        if (!res.ok) return;
        const decision = (await res.json()) as PromptSimilarityDecision;
        this.#store.recordRemoteSimilarityDecision(frame.id, compactPrompt, decision);
      } catch {
        // Local structural heuristic already active
      }
    }, 320);
  }

  readonly #handleShortcuts = (event: KeyboardEvent): void => {
    const path = event.composedPath();
    const typing = path.some((node) => {
      if (!(node instanceof HTMLElement)) return false;
      const tag = node.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable;
    });
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;

    const key = event.key.toLowerCase();
    if (key === 'v') this.#store.setActiveTool('select');
    else if (key === 'o') this.#store.setActiveTool('draw-obj');
    else if (key === 't') this.#store.setActiveTool('draw-text');
    else if (key === 'i') this.#store.setActiveTool('eyedropper');
    else if (key === 'h') this.#store.setActiveTool('pan');
  };

  #cancelActiveRun(announce = false): void {
    this.#activeRunToken += 1;
    this.#activeAbort?.abort();
    this.#activeAbort = undefined;
    if (announce) {
      this.#store.studioStore.setRunState(
        { phase: 'idle', jobId: null, progress: null, errorMessage: null },
        'Stopped waiting for generation job.',
      );
    }
  }

  readonly #handleFormSubmit = async (
    event: CustomEvent<IdeogramFormSubmitDetail>,
  ): Promise<void> => {
    this.#cancelActiveRun(false);
    const runToken = ++this.#activeRunToken;
    const abortController = new AbortController();
    this.#activeAbort = abortController;

    const formData = event.detail.formData;
    formData.set('wait', 'false');

    const draftSnapshot = this.#store.studioStore.draft.get();
    const validationSnapshot = this.#store.studioStore.validation.get();

    this.#store.studioStore.setRunState(
      { phase: 'submitting', jobId: null, progress: null, errorMessage: null },
      'Submitting form payload to generation server…',
    );

    try {
      const response = await fetch('/api/generate', {
        method: 'POST',
        body: formData,
        headers: { Accept: 'application/json' },
        signal: abortController.signal,
      });

      if (runToken !== this.#activeRunToken) return;

      const payload = (await response.json()) as GenerateAsyncAcceptedResponse & {
        readonly errors?: readonly { message: string }[];
      };

      if (!response.ok) {
        const message =
          payload.error ??
          payload.errors?.map((e) => e.message).join(' ') ??
          `Generation request failed with HTTP ${response.status}.`;
        this.#store.studioStore.setRunState(
          { phase: 'failed', jobId: null, progress: null, errorMessage: message },
          message,
        );
        return;
      }

      if (payload.status === 'compiled') {
        this.#store.studioStore.setRunState(
          { phase: 'compiled', jobId: null, progress: null, errorMessage: null },
          'Compiled and validated structured Ideogram API form payload.',
        );
        this.#store.select({ kind: 'json' });
        return;
      }

      if (payload.status === 'done' && payload.result) {
        this.#store.recordGenerationPackage(payload.result, draftSnapshot);
        return;
      }

      const jobId = payload.jobId;
      if (!jobId) {
        this.#store.studioStore.setRunState({
          phase: 'failed',
          jobId: null,
          progress: null,
          errorMessage: 'Server did not return a DiffusionBear job ID.',
        });
        return;
      }

      this.#store.studioStore.setRunState(
        { phase: 'polling', jobId, progress: null, errorMessage: null },
        `DiffusionBear job ${jobId} started.`,
      );

      while (runToken === this.#activeRunToken && !abortController.signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1500);
          abortController.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });

        if (runToken !== this.#activeRunToken || abortController.signal.aborted) return;

        const pollResp = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
          headers: { Accept: 'application/json' },
          signal: abortController.signal,
        });
        const jobStatus = (await pollResp.json()) as GenerationJobStatusResponse;

        if (runToken !== this.#activeRunToken) return;

        if (!pollResp.ok || jobStatus.status === 'error' || jobStatus.status === 'cancelled') {
          const rawErr = jobStatus.error ?? `Job ${jobId} ended with status ${jobStatus.status}.`;
          this.#store.studioStore.setRunState(
            { phase: 'failed', jobId, progress: null, errorMessage: rawErr },
            rawErr,
          );
          return;
        }

        if (jobStatus.status === 'done' && jobStatus.imageId) {
          const pkg: IdeogramIntrospectionPackage = {
            jobId,
            imageId: jobStatus.imageId,
            imageUrl:
              jobStatus.imageUrl ?? `/api/images/${encodeURIComponent(jobStatus.imageId)}/file`,
            promptDownloadFilename: `ideogram-${jobStatus.imageId}.prompt.json`,
            model: payload.model,
            seed: jobStatus.seed,
            width: payload.width,
            height: payload.height,
            steps: payload.steps,
            operation: draftSnapshot.operation,
            styleBranch:
              draftSnapshot.operation === 'generate'
                ? draftSnapshot.caption.styleBranch
                : undefined,
            stats: validationSnapshot.stats,
            prettyPrompt: validationSnapshot.prettyPrompt,
            compactPrompt: validationSnapshot.compactPrompt,
            caption: validationSnapshot.caption,
            warnings: validationSnapshot.warnings,
            completedAt: new Date().toISOString(),
          };
          this.#store.recordGenerationPackage(pkg, draftSnapshot);
          return;
        }

        this.#store.studioStore.setRunState({
          phase: 'polling',
          jobId,
          progress: jobStatus.progress,
          errorMessage: null,
        });
      }
    } catch (error) {
      if (runToken !== this.#activeRunToken || abortController.signal.aborted) return;
      const message =
        error instanceof Error
          ? `Could not reach generation server: ${error.message}`
          : 'Unexpected network failure while submitting generation form.';
      this.#store.studioStore.setRunState(
        { phase: 'failed', jobId: null, progress: null, errorMessage: message },
        message,
      );
    }
  };

  readonly #handleNormalizeRequest = async (
    event: CustomEvent<NormalizeRequestDetail>,
  ): Promise<void> => {
    const snap = this.#store.snapshot.get();
    this.#store.setNormalizationPhase('normalizing');

    try {
      const response = await fetch('/api/ollama/normalize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          draft: snap.studio.draft,
          advisories: snap.coherencyAdvisories,
          removedElements: snap.ledger.removedElements,
          focusAdvisoryId: event.detail.focusAdvisoryId,
          allowFallback: true,
        }),
      });

      const payload = (await response.json()) as PromptNormalizationResult & {
        readonly error?: string;
      };

      if (!response.ok) {
        this.#store.setNormalizationPhase(
          'failed',
          payload.error ?? `Ollama normalization failed (HTTP ${response.status}).`,
        );
        return;
      }

      this.#store.applyNormalizationResult(payload);
    } catch (error) {
      this.#store.setNormalizationPhase(
        'failed',
        error instanceof Error
          ? `Could not reach normalization endpoint: ${error.message}`
          : 'Normalization request failed.',
      );
    }
  };

  readonly #handleCanvasContext = async (
    event: CustomEvent<CanvasContextPointDetail>,
  ): Promise<void> => {
    this.contextPoint = event.detail;
    await this.updateComplete;
    const menu = this.renderRoot.querySelector<EnContextMenuElement>('#canvas-context-menu');
    const fallbackBtn = this.renderRoot.querySelector<HTMLElement>('#canvas-actions-menu-button');
    if (menu && fallbackBtn) {
      menu.showFor(fallbackBtn, {
        x: event.detail.clientX,
        y: event.detail.clientY,
      });
    }
  };

  readonly #handleMenuAction = (event: Event): void => {
    const detail = (event as CustomEvent<{ readonly action: string }>).detail;
    if (!detail?.action) return;
    const action = detail.action;
    const pt = this.contextPoint ?? {
      clientX: 0,
      clientY: 0,
      anchorElement: this,
      zone: 'artboard' as const,
      elementId: null,
      overlappingElementIds: [],
      normY: 500,
      normX: 500,
      sampledHex: null,
    };

    const makeBoxCenteredAtPoint = (halfH: number, halfW: number): IdeogramBBox => {
      const y0 = Math.max(0, Math.min(1000 - halfH * 2, pt.normY - halfH));
      const x0 = Math.max(0, Math.min(1000 - halfW * 2, pt.normX - halfW));
      return [y0, x0, Math.min(1000, y0 + halfH * 2), Math.min(1000, x0 + halfW * 2)];
    };

    if (action === 'add-obj-at-point') {
      this.#store.addElementAtBBox('obj', makeBoxCenteredAtPoint(140, 140), {
        desc: 'Foreground scene prop positioned at clicked canvas coordinates.',
      });
    } else if (action === 'add-text-at-point') {
      this.#store.addElementAtBBox('text', makeBoxCenteredAtPoint(75, 220), {
        text: 'HEADLINE',
        desc: 'Crisp uppercase display typography aligned inside bounding box.',
      });
    } else if (action === 'sample-pixel-color' && pt.sampledHex) {
      this.#store.sampleColorIntoSelection(pt.sampledHex);
    } else if (action === 'edit-background') {
      this.#store.select({ kind: 'background' });
    } else if (action === 'edit-scene') {
      this.#store.select({ kind: 'scene' });
    } else if (action === 'edit-style') {
      this.#store.select({ kind: 'style' });
    } else if (action === 'inspect-json') {
      this.#store.select({ kind: 'json' });
    } else if (action === 'reset-viewport') {
      this.#store.resetViewport();
    } else if (action === 'normalize-qwen4') {
      void this.#handleNormalizeRequest(
        new CustomEvent<NormalizeRequestDetail>('ideogram-normalize-request', { detail: {} }),
      );
    } else if (action.startsWith('select-overlap:')) {
      const targetId = action.slice('select-overlap:'.length);
      this.#store.select({ kind: 'element', elementId: targetId });
    } else if (pt.elementId) {
      const elements = this.#store.studioStore.draft.get().caption.elements;
      const idx = elements.findIndex((e) => e.id === pt.elementId);
      const el = idx >= 0 ? elements[idx] : undefined;
      if (idx < 0 || !el) return;

      if (action === 'duplicate-element') {
        this.#store.duplicateElement(el.id);
      } else if (action === 'promote-hero') {
        this.#store.promoteElementToHero(el.id);
      } else if (action === 'toggle-element-kind') {
        this.#store.studioStore.updateElement(idx, {
          type: el.type === 'text' ? 'obj' : 'text',
          text: el.type === 'text' ? '' : el.text || 'SIGNAGE',
        });
      } else if (action === 'sample-element-region') {
        this.#sampleRegionIntoPalette({ target: 'element', elementIndex: idx });
      } else if (action === 'add-bokeh-cue') {
        this.#store.studioStore.updateElement(idx, {
          desc: `${el.desc.trim().replace(/\.$/, '')}, softly blurred in shallow depth-of-field bokeh.`,
        });
      } else if (action === 'unbox-element') {
        this.#store.studioStore.updateElement(idx, { bboxEnabled: false });
      } else if (action === 'delete-element') {
        this.#store.removeElementWithTracking(el.id);
      }
    }
  };

  readonly #handleSampleRegionEvent = (event: CustomEvent<SampleRegionRequestDetail>): void => {
    this.#sampleRegionIntoPalette(event.detail);
  };

  #sampleRegionIntoPalette(detail: SampleRegionRequestDetail): void {
    const canvasEl = this.renderRoot.querySelector<IdeogramWebGpuCanvas>('ideogram-webgpu-canvas');
    if (!canvasEl) return;

    if (detail.target === 'element' && detail.elementIndex !== undefined) {
      const el = this.#store.studioStore.draft.get().caption.elements[detail.elementIndex];
      const bbox = el ? parseElementBBox(el) : null;
      if (!el || !bbox) return;
      const colors = canvasEl.renderer.sampleRegionPalette(bbox, 3);
      if (colors.length > 0) {
        this.#store.studioStore.updateElement(detail.elementIndex, { colorPalette: colors });
      }
      return;
    }

    const globalColors = canvasEl.renderer.sampleRegionPalette([0, 0, 1000, 1000], 6);
    globalColors.forEach((hex, idx) => {
      if (idx < this.#store.studioStore.draft.get().caption.colorPalette.length) {
        this.#store.studioStore.setStyleColor(idx, hex);
      } else {
        this.#store.studioStore.addStyleColor(hex);
      }
    });
  }

  readonly #handleLoadSamplePlaceholder = (): void => {
    const snap = this.#store.snapshot.get();
    if (snap.studio.presetId !== 'ceramics-studio') {
      this.#store.loadPreset('ceramics-studio');
    }
    const baseDraft = this.#store.studioStore.draft.get();
    this.#store.registerPlaceholderFrame({
      id: 'sample-ceramics-workbench',
      label: 'Ceramics Reference Generation (1024×1024)',
      imageUrl: '/samples/ceramics-studio-reference.jpg',
      width: 1024,
      height: 1024,
      draftAtCapture: baseDraft,
      introspection: null,
      isSyntheticDemo: true,
    });
  };

  readonly #handleUploadPlaceholderFile = (event: Event): void => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    const curDraft = this.#store.studioStore.draft.get();
    this.#store.registerPlaceholderFrame({
      id: `upload-${Date.now()}`,
      label: file.name,
      imageUrl: objectUrl,
      width: Number.parseInt(curDraft.generation.width, 10) || 1024,
      height: Number.parseInt(curDraft.generation.height, 10) || 1024,
      draftAtCapture: curDraft,
      introspection: null,
      isSyntheticDemo: false,
    });
    input.value = '';
  };

  #renderContextMenuItems() {
    const snap = this.#store.snapshot.get();
    const pt = this.contextPoint;
    const zone = pt?.zone ?? 'artboard';
    const coordsLabel = pt ? `[${pt.normY}, ${pt.normX}]` : '[500, 500]';
    const elements = snap.studio.draft.caption.elements;
    const activeEl = pt?.elementId ? (elements.find((e) => e.id === pt.elementId) ?? null) : null;
    const activeIdx = activeEl ? elements.indexOf(activeEl) : -1;

    if (zone === 'element' && activeEl) {
      const otherOverlaps = (pt?.overlappingElementIds ?? []).filter((id) => id !== activeEl.id);
      return html`
        <en-menu-item action="promote-hero" ?disabled=${activeIdx <= 0}>
          Promote #${activeIdx + 1} to Hero Priority (#1)
        </en-menu-item>
        <en-menu-item action="duplicate-element">
          Duplicate Element Offset
          <span slot="shortcut">Alt+Drag</span>
        </en-menu-item>
        <en-menu-item action="toggle-element-kind">
          ${activeEl.type === 'text' ? 'Convert to Object (obj)' : 'Convert to Typography (text)'}
        </en-menu-item>
        ${
          snap.deconstruction.placeholderVisible
            ? html`
              <en-menu-item action="sample-element-region">
                Sample Region Colors into Element Palette
              </en-menu-item>
            `
            : nothing
        }
        <en-menu-item action="add-bokeh-cue">
          Add Shallow Bokeh Blur Cue to Description
        </en-menu-item>
        <en-menu-item action="unbox-element">
          Unbox Element (Model Auto-Placement)
        </en-menu-item>
        ${otherOverlaps.map((ovId) => {
          const ovIdx = elements.findIndex((e) => e.id === ovId);
          const ovEl = ovIdx >= 0 ? elements[ovIdx] : undefined;
          return ovEl
            ? html`
              <en-menu-item action=${`select-overlap:${ovId}`}>
                Select Overlapping #${ovIdx + 1} (${summarizeElementLabel(ovEl, ovIdx)})
              </en-menu-item>
            `
            : nothing;
        })}
        <div class="menu-divider" role="separator"></div>
        <en-menu-item action="add-obj-at-point">
          Add New Object Here ${coordsLabel}
        </en-menu-item>
        <en-menu-item action="delete-element" ?disabled=${elements.length <= 1}>
          Delete Element &amp; Check Prompt Coherency
          <span slot="shortcut">Del</span>
        </en-menu-item>
      `;
    }

    if (zone === 'pasteboard') {
      return html`
        <en-menu-item action="reset-viewport">Fit Artboard to Window (100%)</en-menu-item>
        <en-menu-item action="edit-scene">Edit Camera &amp; Scene Narrative</en-menu-item>
        <en-menu-item action="edit-style">Edit Style &amp; Global Palette</en-menu-item>
        <en-menu-item action="inspect-json">Inspect Full JSON Prompt</en-menu-item>
      `;
    }

    return html`
      <en-menu-item action="add-obj-at-point">
        Create Object Box Here ${coordsLabel}
        <span slot="shortcut">O</span>
      </en-menu-item>
      <en-menu-item action="add-text-at-point">
        Create Typography Box Here ${coordsLabel}
        <span slot="shortcut">T</span>
      </en-menu-item>
      ${
        pt?.sampledHex
          ? html`
            <en-menu-item action="sample-pixel-color">
              Sample Pixel ${pt.sampledHex} into Palette
            </en-menu-item>
          `
          : nothing
      }
      <div class="menu-divider" role="separator"></div>
      <en-menu-item action="edit-background">Edit Background &amp; Spanning Surfaces</en-menu-item>
      <en-menu-item action="edit-scene">Edit Camera &amp; High-Level Narrative</en-menu-item>
      <en-menu-item action="edit-style">Edit Style, Lighting &amp; Global Palette</en-menu-item>
      ${
        snap.coherencyAdvisories.length > 0
          ? html`
            <div class="menu-divider" role="separator"></div>
            <en-menu-item action="normalize-qwen4">
              Normalize ${snap.coherencyAdvisories.length} Linked Field${
                snap.coherencyAdvisories.length === 1 ? '' : 's'
              } via qwen4:latest
            </en-menu-item>
          `
          : nothing
      }
    `;
  }

  protected override render() {
    const snap = this.#store.snapshot.get();
    const {
      studio,
      selection,
      activeTool,
      deconstructionMode,
      deconstruction,
      coherencyAdvisories,
      inspectorCollapsed,
      cursorNormCoords,
      zoom,
    } = snap;
    const isBusy = studio.runState.phase === 'submitting' || studio.runState.phase === 'polling';
    const elements = studio.draft.caption.elements;

    const tools: readonly { id: CanvasToolId; label: string; key: string }[] = [
      { id: 'select', label: 'Select', key: 'V' },
      { id: 'draw-obj', label: '+ Box', key: 'O' },
      { id: 'draw-text', label: '+ Text', key: 'T' },
      { id: 'eyedropper', label: 'Sample', key: 'I' },
      { id: 'pan', label: 'Pan', key: 'H' },
    ];

    const modes: readonly { id: CanvasDeconstructionMode; label: string }[] = [
      { id: 'ghost-deconstruct', label: 'Ghost Deconstruct' },
      { id: 'split-compare', label: 'Split Compare' },
      { id: 'raw-placeholder', label: 'Original' },
      { id: 'wireframe-only', label: 'Wireframe' },
    ];

    const gpuLabel = this.gpuBackendLabel;

    return html`
      <header class="topbar">
        <button
          type="button"
          class="skip-link"
          @click=${() => this.renderRoot.querySelector<HTMLElement>('#canvas-stage-main')?.focus()}
        >
          Skip to design canvas
        </button>

        <div class="topbar-left">
          <h1 class="app-heading">Ideogram Canvas</h1>
          <a id="compare-form-studio-link" class="compare-link" href="/">
            <span>Form<span class="compare-studio-word"> Studio</span> ↗</span>
          </a>
          <div class="preset-compact">
            <en-select
              id="canvas-preset-select"
              label="Scene Preset"
              value=${studio.presetId}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) => this.#store.loadPreset(val),
                )}
            >
              ${IDEOGRAM_STARTER_PRESETS.map(
                (p) => html`<en-select-option value=${p.id}>${p.label}</en-select-option>`,
              )}
            </en-select>
          </div>
        </div>

        <div class="topbar-center" role="toolbar" aria-label="Canvas interaction tools">
          <div class="toolstrip">
            ${tools.map(
              (t) => html`
                <button
                  type="button"
                  id=${`tool-${t.id}`}
                  class="tool-btn"
                  aria-pressed=${activeTool === t.id ? 'true' : 'false'}
                  title=${`${t.label} (${t.key})`}
                  @click=${() => this.#store.setActiveTool(t.id)}
                >
                  <span>${t.label}</span>
                </button>
              `,
            )}
          </div>

          <div class="toolstrip" aria-label="Zoom controls">
            <button
              type="button"
              class="tool-btn"
              aria-label="− Zoom out"
              @click=${() => this.#store.setZoom(zoom - 0.15)}
            >
              −
            </button>
            <button
              type="button"
              class="tool-btn"
              aria-label=${`${Math.round(zoom * 100)}% — Reset zoom to fit`}
              @click=${() => this.#store.resetViewport()}
            >
              ${Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              class="tool-btn"
              aria-label="+ Zoom in"
              @click=${() => this.#store.setZoom(zoom + 0.15)}
            >
              +
            </button>
          </div>
        </div>

        <div class="topbar-right">
          <span class="budget-pill">
            ${studio.validation.stats.compactChars.toLocaleString('en-US')} / 6,200c
          </span>

          <en-button
            id="coherency-popover-trigger"
            variant=${coherencyAdvisories.length > 0 ? 'secondary' : 'ghost'}
            size="small"
          >
            <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
            <span slot="label">
              ${
                coherencyAdvisories.length > 0
                  ? `${coherencyAdvisories.length} Sync${coherencyAdvisories.length === 1 ? '' : 's'}`
                  : 'Synced'
              }
            </span>
          </en-button>

          <en-popover
            id="coherency-popover"
            for="coherency-popover-trigger"
            label="Prompt Coherency & Qwen4 Normalization"
            arrow
          >
            <div class="popover-inner">
              <ideogram-coherency-panel
                id-prefix="popover"
                .store=${this.#store}
                @ideogram-normalize-request=${this.#handleNormalizeRequest}
              ></ideogram-coherency-panel>
            </div>
          </en-popover>

          ${
            inspectorCollapsed
              ? html`
                <en-button
                  id="expand-inspector-button"
                  variant="secondary"
                  size="small"
                  @click=${() => this.#store.setInspectorCollapsed(false)}
                >
                  Inspector
                </en-button>
              `
              : nothing
          }

          <en-button
            id="canvas-generate-button"
            variant="primary"
            size="small"
            ?loading=${isBusy}
            @click=${() => {
              const inspector =
                this.renderRoot.querySelector<IdeogramJitInspector>('ideogram-jit-inspector');
              void inspector?.requestFormSubmit();
            }}
          >
            <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
            <span slot="label">${isBusy ? 'Generating…' : 'Generate'}</span>
          </en-button>
        </div>
      </header>

      <main
        id="canvas-stage-main"
        class="workspace"
        data-collapsed=${inspectorCollapsed ? 'true' : 'false'}
        tabindex="-1"
        @ideogram-normalize-request=${this.#handleNormalizeRequest}
        @ideogram-sample-region=${this.#handleSampleRegionEvent}
      >
        <nav class="layer-rail" aria-label="Prompt layers and scene elements">
          <p class="rail-group-title">Prompt Grammar</p>
          <button
            type="button"
            id="layer-btn-scene"
            class="rail-item"
            aria-current=${selection.kind === 'scene' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'scene' })}
          >
            <span class="rail-item-label">1 · Scene &amp; Camera</span>
          </button>
          <button
            type="button"
            id="layer-btn-style"
            class="rail-item"
            aria-current=${selection.kind === 'style' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'style' })}
          >
            <span class="rail-item-label">2 · Style &amp; Palette</span>
          </button>
          <button
            type="button"
            id="layer-btn-background"
            class="rail-item"
            aria-current=${selection.kind === 'background' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'background' })}
          >
            <span class="rail-item-label">3a · Background</span>
          </button>

          <p class="rail-group-title">3b · Elements (${elements.length})</p>
          ${elements.map((el, idx) => {
            const isSel = selection.kind === 'element' && selection.elementId === el.id;
            const dotColor = el.colorPalette[0] ?? (el.type === 'text' ? '#0ea5e9' : '#c87b2e');
            return html`
              <button
                type="button"
                id=${`layer-btn-element-${idx}`}
                class="rail-item"
                aria-current=${isSel ? 'true' : 'false'}
                @click=${() => this.#store.select({ kind: 'element', elementId: el.id })}
              >
                <span class="rail-item-label">
                  <span class="rail-dot" style=${`background:${dotColor}`}></span>
                  <span>#${idx + 1} ${summarizeElementLabel(el, idx)}</span>
                </span>
              </button>
            `;
          })}

          <div class="rail-add-row">
            <en-button
              id="rail-add-obj-button"
              variant="secondary"
              size="small"
              @click=${() =>
                this.#store.addElementAtBBox('obj', [260, 260, 740, 740], {
                  desc: 'Foreground hero object with specific material and lighting cues.',
                })}
            >
              + Obj
            </en-button>
            <en-button
              id="rail-add-text-button"
              variant="secondary"
              size="small"
              @click=${() =>
                this.#store.addElementAtBBox('text', [120, 200, 260, 800], {
                  text: 'TITLE',
                  desc: 'Centered bold uppercase display typography.',
                })}
            >
              + Text
            </en-button>
          </div>

          <p class="rail-group-title">System</p>
          <button
            type="button"
            id="layer-btn-envelope"
            class="rail-item"
            aria-current=${selection.kind === 'envelope' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'envelope' })}
          >
            <span class="rail-item-label">Operation &amp; Files</span>
          </button>
          <button
            type="button"
            id="layer-btn-json"
            class="rail-item"
            aria-current=${selection.kind === 'json' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'json' })}
          >
            <span class="rail-item-label">JSON &amp; Telemetry</span>
          </button>
        </nav>

        <section class="stage-column" aria-label="Interactive WebGPU composition canvas">
          ${
            isBusy
              ? html`
                <div class="run-toast" role="status" aria-live="polite">
                  <span>
                    ${
                      studio.runState.progress
                        ? `Sampling ${studio.runState.progress.step}/${studio.runState.progress.steps}…`
                        : 'Submitting form data to DiffusionBear…'
                    }
                  </span>
                  <en-button
                    variant="ghost"
                    size="small"
                    @click=${() => this.#cancelActiveRun(true)}
                  >
                    Stop
                  </en-button>
                </div>
              `
              : nothing
          }

          <ideogram-webgpu-canvas
            .store=${this.#store}
            @ideogram-canvas-context=${this.#handleCanvasContext}
            @ideogram-gpu-status=${(ev: CustomEvent<{ readonly backend: string }>) => {
              this.gpuBackendLabel = ev.detail.backend === 'webgpu' ? 'WebGPU' : 'Canvas 2D';
            }}
          ></ideogram-webgpu-canvas>

          <div class="stage-hud-bottom">
            <div class="hud-cluster">
              <span>${gpuLabel}</span>
              <span>·</span>
              <span>${studio.draft.generation.width}×${studio.draft.generation.height}</span>
              ${
                cursorNormCoords
                  ? html`<span>· [y:${cursorNormCoords.y}, x:${cursorNormCoords.x}]</span>`
                  : nothing
              }
              <en-button
                id="canvas-actions-menu-button"
                variant="ghost"
                size="small"
                @click=${(ev: MouseEvent) => {
                  const btn = ev.currentTarget as HTMLElement;
                  const rect = btn.getBoundingClientRect();
                  const selEl =
                    selection.kind === 'element'
                      ? (elements.find((e) => e.id === selection.elementId) ?? null)
                      : null;
                  const bbox = selEl ? parseElementBBox(selEl) : null;
                  void this.#handleCanvasContext(
                    new CustomEvent<CanvasContextPointDetail>('ideogram-canvas-context', {
                      detail: {
                        clientX: Math.round(rect.left),
                        clientY: Math.round(rect.top - 8),
                        anchorElement: btn,
                        zone: selEl ? 'element' : 'artboard',
                        elementId: selEl?.id ?? null,
                        overlappingElementIds: selEl ? [selEl.id] : [],
                        normY: bbox ? Math.round((bbox[0] + bbox[2]) / 2) : 500,
                        normX: bbox ? Math.round((bbox[1] + bbox[3]) / 2) : 500,
                        sampledHex: null,
                      },
                    }),
                  );
                }}
              >
                Actions ▾
              </en-button>
            </div>

            ${
              deconstruction.hasPlaceholderImage
                ? html`
                  <div class="hud-cluster" data-testid="placeholder-hud">
                    ${
                      deconstruction.placeholderDetachedReason
                        ? html`
                          <span>Wholesale change · Placeholder detached</span>
                          <button
                            type="button"
                            class="hud-mode-btn"
                            aria-pressed="false"
                            @click=${() => this.#store.setPlaceholderOverride('force-show')}
                          >
                            Re-attach
                          </button>
                        `
                        : html`
                          <span>
                            Match ${Math.round((deconstruction.similarity?.sameSceneProbability ?? 1) * 100)}%
                          </span>
                          <span>·</span>
                          ${modes.map(
                            (m) => html`
                              <button
                                type="button"
                                class="hud-mode-btn"
                                aria-pressed=${deconstructionMode === m.id ? 'true' : 'false'}
                                @click=${() => this.#store.setDeconstructionMode(m.id)}
                              >
                                ${m.label}
                              </button>
                            `,
                          )}
                        `
                    }
                  </div>
                `
                : html`
                  <div class="hud-cluster">
                    <button
                      type="button"
                      id="load-sample-generation-button"
                      class="hud-mode-btn"
                      aria-pressed="false"
                      @click=${this.#handleLoadSamplePlaceholder}
                    >
                      Load Sample Generation
                    </button>
                    <button
                      type="button"
                      id="upload-reference-plate-button"
                      class="hud-mode-btn"
                      aria-pressed="false"
                      @click=${() =>
                        this.renderRoot
                          .querySelector<HTMLInputElement>('#placeholder-upload-input')
                          ?.click()}
                    >
                      Import Image…
                    </button>
                    <input
                      id="placeholder-upload-input"
                      class="hidden-file-input"
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      aria-label="Import reference image as canvas placeholder"
                      @change=${this.#handleUploadPlaceholderFile}
                    />
                  </div>
                `
            }
          </div>
        </section>

        <aside
          class="inspector-column"
          ?hidden=${inspectorCollapsed}
          aria-label="Contextual prompt inspector"
        >
          <ideogram-jit-inspector
            .store=${this.#store}
            @ideogram-form-submit=${this.#handleFormSubmit}
          ></ideogram-jit-inspector>
        </aside>

        <en-context-menu
          id="canvas-context-menu"
          for="canvas-actions-menu-button"
          label="Point-of-interaction canvas commands"
          @en-action=${this.#handleMenuAction}
        >
          ${this.#renderContextMenuItems()}
        </en-context-menu>
      </main>

      <p class="sr-status" role="status" aria-live="polite" aria-atomic="true">
        ${studio.announcement}
      </p>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-canvas-app': IdeogramCanvasApp;
  }
}
