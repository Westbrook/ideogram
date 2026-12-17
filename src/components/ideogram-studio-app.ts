import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import './ideogram-expandable-image.js';
import type {
  DiffusionBearModelsStatus,
  GenerationJobStatusResponse,
  IdeogramFormDraft,
  IdeogramIntrospectionPackage,
} from '../schema/ideogram-types.js';
import {
  type BoardLinkSyncState,
  type BoardPromptLink,
  BoardPromptSyncController,
  resolveBoardPromptLinkFromSearch,
  stripBoardLinkParamsFromUrl,
} from '../state/board-prompt-link.js';
import { IDEOGRAM_STARTER_PRESETS } from '../state/ideogram-presets.js';
import {
  type IdeogramStudioInitialBootstrap,
  IdeogramStudioStore,
} from '../state/ideogram-store.js';
import {
  archiveGenerationToStorage,
  deleteSavedPromptFromStorage,
  deleteStoredGenerationFromStorage,
  listSavedPrompts,
  listStoredGenerations,
  type SavedPromptRecord,
  type StoredGenerationRecord,
  savePromptToStorage,
  subscribeWorkspaceStorageChanges,
} from '../state/workspace-storage.js';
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
    savedPrompts: { state: true },
    storedGenerations: { state: true },
    savePromptTitleDraft: { state: true },
    boardLink: { state: true },
    boardSyncState: { state: true },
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

    .topbar {
      position: sticky;
      inset-block-start: 0;
      z-index: 15;
      flex: 0 0 2.75rem;
      block-size: 2.75rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0 0.65rem;
      border-block-end: 1px solid var(--en-color-line);
      background: var(--en-color-surface);
      box-sizing: border-box;
      min-inline-size: 0;
    }

    .topbar-left,
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      min-inline-size: 0;
    }

    .preset-picker {
      min-inline-size: 11rem;
      max-inline-size: 16rem;
    }

    .topbar en-select {
      display: inline-flex;
      align-items: center;
      margin: 0;
      --en-field-gap: 0;
    }

    .topbar en-select::part(field) {
      gap: 0;
      margin: 0;
    }

    .topbar en-select::part(label) {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      margin: 0;
      padding: 0;
    }

    .board-link-banner {
      position: sticky;
      inset-block-start: 2.75rem;
      z-index: 14;
    }

    .sr-only {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      margin: 0;
      padding: 0;
    }

    @media (max-width: 960px) {
      .topbar-status-badge {
        display: none;
      }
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

    .drawer-stack {
      display: grid;
      gap: 1rem;
      min-inline-size: 0;
    }

    .drawer-section-title {
      margin: 0 0 0.5rem;
      font-size: 0.75rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .save-prompt-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: end;
      gap: 0.5rem;
    }

    .archive-list {
      display: grid;
      gap: 0.625rem;
    }

    .archive-card {
      display: grid;
      gap: 0.5rem;
      padding: 0.75rem;
      border-radius: var(--en-radius-control, 8px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .generation-row {
      display: grid;
      grid-template-columns: 4.25rem minmax(0, 1fr);
      gap: 0.75rem;
      align-items: start;
    }

    .generation-thumb {
      inline-size: 4.25rem;
      block-size: 4.25rem;
      object-fit: cover;
      border-radius: 6px;
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.25));
      background: var(--en-color-canvas, Canvas);
    }

    .archive-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .archive-card-title {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 650;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .archive-card-meta {
      margin: 0;
      font-size: 0.75rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      font-variant-numeric: tabular-nums;
    }

    .archive-card-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.375rem;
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
  #unsubscribeStorage?: () => void;
  #activeRunToken = 0;
  #activeAbort?: AbortController;

  declare savedPrompts: readonly SavedPromptRecord[];
  declare storedGenerations: readonly StoredGenerationRecord[];
  declare savePromptTitleDraft: string;
  declare boardLink: BoardPromptLink | null;
  declare boardSyncState: BoardLinkSyncState;

  #boardSync: BoardPromptSyncController | null = null;

  constructor() {
    super();
    this.savedPrompts = [];
    this.storedGenerations = [];
    this.savePromptTitleDraft = '';
    this.boardLink = null;
    this.boardSyncState = 'synced';
  }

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
    if (typeof window !== 'undefined') {
      this.#unsubscribeStorage = subscribeWorkspaceStorageChanges((topic) => {
        if (topic === 'prompts' || topic === 'generations') {
          void this.#refreshWorkspaceArchive();
        }
      });
    }
  }

  protected override firstUpdated(): void {
    if (typeof window !== 'undefined') {
      void this.#refreshWorkspaceArchive();
    }
  }

  override disconnectedCallback(): void {
    this.#unsubscribeStorage?.();
    this.#unsubscribeStorage = undefined;
    this.#cancelActiveRun();
    this.#boardSync?.dispose();
    this.#boardSync = null;
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #attachObserver(): void {
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  #restoredQueryGenerationId = false;

  async #refreshWorkspaceArchive(): Promise<void> {
    const [prompts, generations] = await Promise.all([listSavedPrompts(), listStoredGenerations()]);
    this.savedPrompts = prompts;
    this.storedGenerations = generations;

    if (!this.#restoredQueryGenerationId && typeof window !== 'undefined') {
      this.#restoredQueryGenerationId = true;
      const requestedId = new URLSearchParams(window.location.search).get('generationId');
      const match = requestedId ? generations.find((rec) => rec.id === requestedId) : undefined;
      const resolvedLink = await resolveBoardPromptLinkFromSearch(window.location.search);
      if (resolvedLink) {
        // Continue the live board prompt (not the older generation snapshot) so sync-back never
        // overwrites newer board edits.
        this.#store.replaceDraft(
          resolvedLink.artboard.draft,
          `Continuing board prompt "${resolvedLink.link.artboardTitle}"; edits sync back to the board.`,
        );
        this.#attachBoardLink(resolvedLink.link);
      } else if (match) {
        this.#store.replaceDraft(
          match.draftAtSubmission,
          `Restored prompt from generation ${match.id}.`,
        );
      }
      if (match) {
        this.#store.recordGenerationResult({
          ...match.introspection,
          imageUrl: match.imageDataUrl ?? match.introspection.imageUrl,
        });
      }
    }
  }

  #attachBoardLink(link: BoardPromptLink): void {
    this.#boardSync?.dispose();
    this.boardLink = link;
    this.boardSyncState = 'synced';
    this.#boardSync = new BoardPromptSyncController(link, this.#store.draft.get(), (state) => {
      this.boardSyncState = state;
    });
  }

  #detachBoardLink(): void {
    void this.#boardSync?.flush();
    this.#boardSync?.dispose();
    this.#boardSync = null;
    this.boardLink = null;
    stripBoardLinkParamsFromUrl();
  }

  protected override updated(): void {
    this.#boardSync?.schedule(this.#store.draft.get());
  }

  async #archiveFormGeneration(
    pkg: IdeogramIntrospectionPackage,
    draftSnapshot: IdeogramFormDraft,
  ): Promise<void> {
    const sync = this.#boardSync;
    const record = await archiveGenerationToStorage(pkg, draftSnapshot, 'form', sync?.provenance);
    if (sync) await sync.recordGeneration(pkg, record.imageDataUrl);
    await this.#refreshWorkspaceArchive();
  }

  #closeDrawer(drawerId: string): void {
    const drawer = this.renderRoot.querySelector<
      HTMLElement & { open?: boolean; hide?: () => void }
    >(`#${drawerId}`);
    if (!drawer) return;
    if ('open' in drawer) {
      drawer.open = false;
    } else {
      drawer.hide?.();
    }
  }

  async #handleSavePromptFromForm(): Promise<void> {
    const snap = this.#store.snapshot.get();
    const fallbackTitle =
      snap.draft.caption.highLevelDescription.trim().slice(0, 44) || 'Saved Ideogram Prompt';
    const title = this.savePromptTitleDraft.trim() || fallbackTitle;
    await savePromptToStorage({
      title,
      draft: snap.draft,
      compactPrompt: snap.validation.compactPrompt,
      prettyPrompt: snap.validation.prettyPrompt,
      compactChars: snap.validation.stats.compactChars,
      estimatedTokens: snap.validation.stats.estimatedTokens,
    });
    this.savePromptTitleDraft = '';
    await this.#refreshWorkspaceArchive();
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
        void this.#archiveFormGeneration(payload.result, draftSnapshot);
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
          void this.#archiveFormGeneration(pkg, draftSnapshot);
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
      <header class="topbar">
        <button
          type="button"
          class="skip-link"
          @click=${() => this.renderRoot.querySelector<HTMLElement>('#main-workbench')?.focus()}
        >
          Skip to prompt builder
        </button>

        <div class="topbar-left">
          <h1 class="sr-only">Ideogram 4.6 Dev Prompt &amp; Generation Studio</h1>
          <ideogram-surface-nav active="form"></ideogram-surface-nav>

          <en-select
            id="field-starter-preset"
            class="preset-picker"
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

          <en-badge
            class="topbar-status-badge"
            variant=${modelsStatus.reachable ? 'success' : 'neutral'}
          >
            ${
              modelsStatus.reachable
                ? `DiffusionBear Online · ${modelsStatus.baseUrl}`
                : `DiffusionBear Endpoint · ${modelsStatus.baseUrl}`
            }
          </en-badge>
        </div>

        <div class="topbar-right">
          <en-button id="form-saved-prompts-trigger" variant="secondary" size="small">
            <en-icon slot="prefix" name="file" size="inherit"></en-icon>
            <span slot="label">
              Saved Prompts${this.savedPrompts.length > 0 ? ` (${this.savedPrompts.length})` : ''}
            </span>
          </en-button>

          <en-button id="form-generations-archive-trigger" variant="secondary" size="small">
            Generations${this.storedGenerations.length > 0 ? ` (${this.storedGenerations.length})` : ''}
          </en-button>
        </div>
      </header>

      ${
        this.boardLink
          ? html`
            <ideogram-board-link-banner
              class="board-link-banner"
              canvas-name=${this.boardLink.canvasName}
              artboard-title=${this.boardLink.artboardTitle}
              href=${this.boardLink.href}
              sync-state=${this.boardSyncState}
              @ideogram-board-detach=${() => this.#detachBoardLink()}
            ></ideogram-board-link-banner>
          `
          : nothing
      }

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

      <en-drawer
        id="form-saved-prompts-drawer"
        for="form-saved-prompts-trigger"
        placement="end"
        presentation="responsive"
        label="Saved JSON Prompts (IndexedDB)"
      >
        <div class="drawer-stack">
          <section aria-label="Save current JSON prompt">
            <h3 class="drawer-section-title">Save Current JSON Prompt</h3>
            <div class="save-prompt-row">
              <en-text-field
                id="form-save-prompt-title"
                label="Prompt Title"
                placeholder="Ceramics workbench hero…"
                value=${this.savePromptTitleDraft}
                @en-input=${(ev: Event) => {
                  const target = ev.currentTarget as HTMLElement & { value?: string };
                  const detail = (ev as CustomEvent<{ value?: string }>).detail;
                  this.savePromptTitleDraft = detail?.value ?? target.value ?? '';
                }}
              ></en-text-field>
              <en-button
                id="form-save-prompt-button"
                variant="primary"
                size="small"
                @click=${() => void this.#handleSavePromptFromForm()}
              >
                Save Prompt
              </en-button>
            </div>
          </section>

          <section aria-label="Saved prompts library">
            <h3 class="drawer-section-title">
              Shared Saved Library (${this.savedPrompts.length})
            </h3>
            ${
              this.savedPrompts.length === 0
                ? html`
                  <p class="archive-card-meta">
                    Prompts saved here or in Canvas Studio (/canvas) are persisted locally in IndexedDB and shared across both workbenches.
                  </p>
                `
                : html`
                  <div class="archive-list" data-testid="form-saved-prompts-list">
                    ${this.savedPrompts.map(
                      (rec) => html`
                        <div class="archive-card">
                          <div class="archive-card-head">
                            <p class="archive-card-title">${rec.title}</p>
                            <p class="archive-card-meta">
                              ${rec.compactChars.toLocaleString('en-US')}c · ~${rec.estimatedTokens}t
                            </p>
                          </div>
                          <div class="archive-card-actions">
                            <en-button
                              variant="secondary"
                              size="small"
                              @click=${() => {
                                this.#store.replaceDraft(
                                  rec.draft,
                                  `Loaded saved prompt "${rec.title}".`,
                                );
                                this.#closeDrawer('form-saved-prompts-drawer');
                              }}
                            >
                              Load into Form
                            </en-button>
                            <en-button
                              variant="ghost"
                              size="small"
                              @click=${async () => {
                                await deleteSavedPromptFromStorage(rec.id);
                                await this.#refreshWorkspaceArchive();
                              }}
                            >
                              Delete
                            </en-button>
                          </div>
                        </div>
                      `,
                    )}
                  </div>
                `
            }
          </section>
        </div>
      </en-drawer>

      <en-drawer
        id="form-generations-archive-drawer"
        for="form-generations-archive-trigger"
        placement="end"
        presentation="responsive"
        label="Shared Generations Archive"
      >
        <div class="drawer-stack">
          <p class="archive-card-meta">
            All generations created in Form Studio (/) or Canvas Studio (/canvas) are kept in browser IndexedDB so you can inspect, download, or restore them across sessions.
          </p>

          ${
            this.storedGenerations.length === 0
              ? html`
                <p class="archive-card-meta">
                  No archived generations yet. Submit the form or generate from Canvas Studio to populate this archive.
                </p>
              `
              : html`
                <div class="archive-list" data-testid="form-stored-generations-list">
                  ${this.storedGenerations.map((rec) => {
                    const thumbSrc = rec.imageDataUrl ?? rec.introspection.imageUrl;
                    return html`
                      <div class="archive-card">
                        <div class="generation-row">
                          <ideogram-expandable-image
                            class="generation-thumb"
                            src=${thumbSrc}
                            alt=${`Generation ${rec.id}`}
                            caption=${rec.introspection.imageId}
                          ></ideogram-expandable-image>
                          <div style="display:grid;gap:0.35rem;min-inline-size:0;">
                            <div class="archive-card-head">
                              <p class="archive-card-title">${rec.introspection.imageId}</p>
                              <en-badge
                                variant=${
                                  rec.sourceSurface === 'canvas' || rec.sourceSurface === 'boards'
                                    ? 'accent'
                                    : 'neutral'
                                }
                              >
                                ${
                                  rec.sourceSurface === 'boards'
                                    ? 'Multi-Canvas'
                                    : rec.sourceSurface === 'canvas'
                                      ? 'Canvas'
                                      : 'Form'
                                }
                              </en-badge>
                            </div>
                            <p class="archive-card-meta">
                              ${rec.introspection.width}×${rec.introspection.height}
                              ${
                                rec.introspection.seed !== null
                                  ? ` · Seed ${rec.introspection.seed}`
                                  : ''
                              }
                            </p>
                            <div class="archive-card-actions">
                              <en-button
                                variant="secondary"
                                size="small"
                                @click=${() => {
                                  this.#store.recordGenerationResult({
                                    ...rec.introspection,
                                    imageUrl: thumbSrc,
                                  });
                                  this.#closeDrawer('form-generations-archive-drawer');
                                }}
                              >
                                Inspect Result
                              </en-button>
                              <en-button
                                variant="ghost"
                                size="small"
                                @click=${() => {
                                  this.#store.replaceDraft(
                                    rec.draftAtSubmission,
                                    `Restored prompt from generation ${rec.id}.`,
                                  );
                                  this.#closeDrawer('form-generations-archive-drawer');
                                }}
                              >
                                Restore Prompt
                              </en-button>
                              <en-button
                                variant="ghost"
                                size="small"
                                @click=${async () => {
                                  await deleteStoredGenerationFromStorage(rec.id);
                                  await this.#refreshWorkspaceArchive();
                                }}
                              >
                                Delete
                              </en-button>
                            </div>
                          </div>
                        </div>
                      </div>
                    `;
                  })}
                </div>
              `
          }
        </div>
      </en-drawer>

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
