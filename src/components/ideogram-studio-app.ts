import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement } from 'lit';
import type {
  DiffusionBearModelsStatus,
  GenerationJobStatusResponse,
  IdeogramIntrospectionPackage,
} from '../schema/ideogram-types.js';
import { IDEOGRAM_STARTER_PRESETS } from '../state/ideogram-presets.js';
import {
  type IdeogramStudioInitialBootstrap,
  IdeogramStudioStore,
} from '../state/ideogram-store.js';
import { observeAcceptedChange } from './change-events.js';
import type { IdeogramFormSubmitDetail } from './ideogram-prompt-form.js';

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

export class IdeogramStudioApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
  };

  static override styles = css`
    :host {
      display: block;
      min-block-size: 100dvh;
      font-family: var(--en-font-family-sans, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
      background: var(--en-color-canvas, Canvas);
      -webkit-font-smoothing: antialiased;
    }

    .skip-link {
      position: absolute;
      inset-block-start: 0.5rem;
      inset-inline-start: 1rem;
      z-index: 40;
      padding: 0.5rem 0.875rem;
      border-radius: var(--en-radius-control, 8px);
      background: var(--en-color-surface, Canvas);
      border: 2px solid var(--en-color-focus, Highlight);
      color: var(--en-color-text, CanvasText);
      font-weight: 600;
      text-decoration: none;
      transform: translateY(-200%);
      transition: transform 150ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    .skip-link:focus-visible {
      transform: translateY(0);
    }

    .studio-header {
      border-block-end: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface, Canvas);
    }

    .studio-header-inner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      max-inline-size: 92rem;
      margin-inline: auto;
      padding: 1rem 1.5rem;
    }

    .title-block {
      display: grid;
      gap: 0.35rem;
    }

    .title-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem;
    }

    .app-title {
      margin: 0;
      font-size: 1.3125rem;
      font-weight: 650;
      letter-spacing: -0.02em;
      text-wrap: balance;
    }

    .app-subtitle {
      margin: 0;
      font-size: 0.875rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      text-wrap: pretty;
    }

    .header-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 0.75rem;
    }

    .preset-picker {
      min-inline-size: 17.5rem;
    }

    .connection-pill {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding-block-end: 0.25rem;
    }

    .compare-canvas-link {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.35rem;
      min-block-size: 2.375rem;
      padding: 0.375rem 0.875rem;
      border-radius: var(--en-radius-control, 8px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.25));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      color: var(--en-color-text, CanvasText);
      font-size: 0.875rem;
      font-weight: 600;
      text-decoration: none;
      transition: background-color 150ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    @media (hover: hover) and (pointer: fine) {
      .compare-canvas-link:hover {
        background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.1));
      }
    }

    .compare-canvas-link:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    .workbench {
      display: grid;
      grid-template-columns: minmax(0, 1.3fr) minmax(22rem, 0.95fr);
      gap: 1.5rem;
      align-items: start;
      max-inline-size: 92rem;
      margin-inline: auto;
      padding: 1.5rem;
    }

    .inspector-rail {
      position: sticky;
      inset-block-start: 1.25rem;
      min-inline-size: 0;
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

    @media (max-width: 1080px) {
      .workbench {
        grid-template-columns: 1fr;
      }

      .inspector-rail {
        position: static;
      }
    }

    @media (max-width: 640px) {
      .studio-header-inner,
      .workbench {
        padding-inline: 1rem;
      }

      .preset-picker {
        min-inline-size: 100%;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .skip-link {
        transition: none;
      }
    }
  `;

  #store = new IdeogramStudioStore();
  #bootstrap?: IdeogramStudioInitialBootstrap;
  #observer?: SignalController<ReturnType<IdeogramStudioStore['snapshot']['get']>>;
  #activeRunToken = 0;
  #activeAbort?: AbortController;

  get store(): IdeogramStudioStore {
    return this.#store;
  }

  get bootstrap(): IdeogramStudioInitialBootstrap | undefined {
    return this.#bootstrap;
  }

  set bootstrap(value: IdeogramStudioInitialBootstrap | undefined) {
    this.#bootstrap = value;
    if (!value) return;
    this.#store = new IdeogramStudioStore(value);
    this.#attachObserver();
    this.requestUpdate();
  }

  override connectedCallback(): void {
    this.#attachObserver();
    super.connectedCallback();
  }

  override disconnectedCallback(): void {
    this.#cancelActiveRun();
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #attachObserver(): void {
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  async refreshModelsStatus(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    try {
      const response = await fetch('/api/models', {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return;
      const status = (await response.json()) as DiffusionBearModelsStatus;
      this.#store.setModelsStatus(status);
    } catch {
      // Keep existing offline/default model status without disrupting user authoring.
    }
  }

  #cancelActiveRun(announce = false): void {
    this.#activeRunToken += 1;
    this.#activeAbort?.abort();
    this.#activeAbort = undefined;
    if (announce) {
      this.#store.setRunState(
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

    const draftSnapshot = this.#store.draft.get();
    const validationSnapshot = this.#store.validation.get();

    this.#store.setRunState(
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
        this.#store.setRunState(
          { phase: 'failed', jobId: null, progress: null, errorMessage: message },
          message,
        );
        return;
      }

      if (payload.status === 'compiled') {
        this.#store.setRunState(
          { phase: 'compiled', jobId: null, progress: null, errorMessage: null },
          'Compiled and validated structured Ideogram API form payload.',
        );
        return;
      }

      if (payload.status === 'done' && payload.result) {
        this.#store.recordGenerationResult(payload.result);
        return;
      }

      const jobId = payload.jobId;
      if (!jobId) {
        this.#store.setRunState({
          phase: 'failed',
          jobId: null,
          progress: null,
          errorMessage: 'Server did not return a DiffusionBear job ID.',
        });
        return;
      }

      this.#store.setRunState(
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
          const friendlyErr = rawErr.includes('max_length=2048')
            ? `${rawErr} — Tighten element descriptions or reduce per-element hex colors so compact length stays ≤ 6,200 characters.`
            : rawErr;
          this.#store.setRunState(
            { phase: 'failed', jobId, progress: null, errorMessage: friendlyErr },
            friendlyErr,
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
          this.#store.recordGenerationResult(pkg);
          return;
        }

        this.#store.setRunState({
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
      this.#store.setRunState(
        { phase: 'failed', jobId: null, progress: null, errorMessage: message },
        message,
      );
    }
  };

  readonly #handleValidateRequest = async (): Promise<void> => {
    this.#store.setRunState(
      { phase: 'compiled', jobId: null, progress: null, errorMessage: null },
      'Validated structured Ideogram JSON prompt and generation envelope.',
    );
  };

  protected override render() {
    const snap = this.#store.snapshot.get();
    const { modelsStatus, presetId } = snap;

    return html`
      <header class="studio-header">
        <button
          type="button"
          class="skip-link"
          @click=${() => this.renderRoot.querySelector<HTMLElement>('#main-workbench')?.focus()}
        >
          Skip to prompt builder
        </button>
        <div class="studio-header-inner">
          <div class="title-block">
            <div class="title-row">
              <h1 class="app-title">Ideogram 4.6 Dev Prompt &amp; Generation Studio</h1>
              <en-badge variant=${modelsStatus.reachable ? 'success' : 'neutral'}>
                ${
                  modelsStatus.reachable
                    ? `DiffusionBear Online · ${modelsStatus.baseUrl}`
                    : `DiffusionBear Endpoint · ${modelsStatus.baseUrl}`
                }
              </en-badge>
            </div>
            <p class="app-subtitle">
              Sequential JSON caption builder and form-based local DiffusionBear generation workbench.
            </p>
          </div>

          <div class="header-controls">
            <a id="open-canvas-studio-link" class="compare-canvas-link" href="/canvas">
              Compare: Canvas Studio →
            </a>
            <div class="preset-picker">
              <en-select
                id="field-starter-preset"
                label="Load Scene Preset"
                value=${presetId}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => this.#store.loadPreset(val),
                  )}
              >
                ${IDEOGRAM_STARTER_PRESETS.map(
                  (preset) => html`
                    <en-select-option value=${preset.id}>${preset.label}</en-select-option>
                  `,
                )}
              </en-select>
            </div>
          </div>
        </div>
      </header>

      <main id="main-workbench" class="workbench" tabindex="-1">
        <ideogram-prompt-form
          .store=${this.#store}
          @ideogram-form-submit=${this.#handleFormSubmit}
          @ideogram-validate-request=${this.#handleValidateRequest}
        ></ideogram-prompt-form>

        <div class="inspector-rail">
          <ideogram-inspector-panel
            .store=${this.#store}
            @ideogram-cancel-run=${() => this.#cancelActiveRun(true)}
          ></ideogram-inspector-panel>
        </div>
      </main>

      <p class="sr-status" role="status" aria-live="polite" aria-atomic="true">
        ${snap.announcement}
      </p>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-studio-app': IdeogramStudioApp;
  }
}
