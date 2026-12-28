import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import './ideogram-expandable-image.js';
import { parseIdeogramFormData } from '../form/ideogram-form-codec.js';
import type { IdeogramIntrospectionPackage } from '../schema/ideogram-types.js';
import { IdeogramStudioStore } from '../state/ideogram-store.js';
import { observeLiveDraftInput } from './change-events.js';

export class IdeogramInspectorPanel extends LitElement {
  static override properties = {
    store: { attribute: false },
    copiedState: { state: true },
    editingRawJson: { state: true },
    rawJsonDraft: { state: true },
    rawJsonError: { state: true },
  };

  static override styles = css`
    :host {
      display: block;
      min-inline-size: 0;
      font-family: var(--en-font-ui-family, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
    }

    .inspector-stack {
      display: grid;
      gap: 1rem;
      min-inline-size: 0;
    }

    .section-card-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.625rem;
    }

    .panel-heading {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
      letter-spacing: -0.01em;
      text-wrap: balance;
    }

    .panel-subtitle {
      margin: 0.2rem 0 0;
      font-size: 0.8125rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      text-wrap: pretty;
    }

    .stage-container {
      display: grid;
      gap: 0.875rem;
    }

    .image-frame {
      position: relative;
      display: grid;
      place-items: center;
      overflow: hidden;
      border-radius: calc(var(--en-radius-container, 12px) - 4px);
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.06));
      outline: 1px solid oklch(0 0 0 / 0.1);
      outline-offset: -1px;
    }

    @media (prefers-color-scheme: dark) {
      .image-frame {
        outline-color: oklch(1 0 0 / 0.1);
      }
    }

    .image-frame img {
      display: block;
      inline-size: 100%;
      block-size: auto;
      max-block-size: 32rem;
      object-fit: contain;
    }

    .empty-stage {
      display: grid;
      gap: 0.5rem;
      padding: 2rem 1.25rem;
      text-align: center;
      border-radius: calc(var(--en-radius-container, 12px) - 4px);
      border: 1px dashed var(--en-color-boundary, oklch(0.5 0 0 / 0.28));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .empty-stage-title {
      margin: 0;
      font-size: 0.9375rem;
      font-weight: 600;
    }

    .empty-stage-body {
      margin: 0 auto;
      max-inline-size: 42ch;
      font-size: 0.8125rem;
      line-height: 1.5;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      text-wrap: pretty;
    }

    .progress-box {
      display: grid;
      gap: 0.625rem;
      padding: 0.875rem;
      border-radius: calc(var(--en-radius-container, 12px) - 4px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
    }

    .progress-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      font-size: 0.8125rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }

    .artifact-links {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.625rem;
    }

    .artifact-link {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.375rem;
      min-block-size: 2rem;
      padding: 0.25rem 0.75rem;
      border-radius: var(--en-control-radius, 8px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.25));
      background: var(--en-color-surface, Canvas);
      color: var(--en-color-text, CanvasText);
      font-size: 0.8125rem;
      font-weight: 600;
      line-height: 1.2;
      text-decoration: none;
      transition: background-color 150ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    @media (hover: hover) and (pointer: fine) {
      .artifact-link:hover {
        background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.08));
      }
    }

    .artifact-link:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    .meta-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.5rem 0.75rem;
      margin: 0;
      padding: 0.875rem;
      border-radius: calc(var(--en-radius-container, 12px) - 4px);
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      font-size: 0.8125rem;
      font-variant-numeric: tabular-nums;
    }

    .meta-item {
      display: flex;
      flex-direction: column;
      gap: 0.125rem;
      min-inline-size: 0;
    }

    .meta-item dt {
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      font-size: 0.75rem;
    }

    .meta-item dd {
      margin: 0;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .warnings-stack {
      display: grid;
      gap: 0.5rem;
    }

    .json-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
    }

    .json-pre {
      margin: 0;
      padding: 0.875rem 1rem;
      max-block-size: 30rem;
      overflow: auto;
      border-radius: calc(var(--en-surface-radius, 12px) - 4px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      font-family: var(--en-font-code-family, ui-monospace, SFMono-Regular, Menlo, monospace);
      font-size: 0.78125rem;
      line-height: 1.55;
      tab-size: 2;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .json-pre:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    @media (prefers-reduced-motion: reduce) {
      .artifact-link {
        transition: none;
      }
    }
  `;

  #store: IdeogramStudioStore = new IdeogramStudioStore();
  #observer?: SignalController<ReturnType<IdeogramStudioStore['snapshot']['get']>>;
  declare copiedState: boolean;
  declare editingRawJson: boolean;
  declare rawJsonDraft: string;
  declare rawJsonError: string | null;

  constructor() {
    super();
    this.copiedState = false;
    this.editingRawJson = false;
    this.rawJsonDraft = '';
    this.rawJsonError = null;
  }

  get store(): IdeogramStudioStore {
    return this.#store;
  }

  set store(next: IdeogramStudioStore) {
    if (this.#store === next) return;
    this.#store = next;
    this.#attachObserver();
    this.requestUpdate();
  }

  override connectedCallback(): void {
    this.#attachObserver();
    super.connectedCallback();
  }

  override disconnectedCallback(): void {
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #attachObserver(): void {
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  #buildPromptDataUri(prettyJson: string): string {
    return `data:application/json;charset=utf-8,${encodeURIComponent(`${prettyJson}\n`)}`;
  }

  readonly #handleCopyJson = async (prettyJson: string): Promise<void> => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    await navigator.clipboard.writeText(prettyJson);
    this.copiedState = true;
    setTimeout(() => {
      this.copiedState = false;
    }, 1800);
  };

  readonly #handleLockSeed = (seed: number | null): void => {
    if (seed === null) return;
    this.#store.setSeed(String(seed), true);
  };

  readonly #handleCancelPolling = (): void => {
    this.dispatchEvent(
      new CustomEvent('ideogram-cancel-run', {
        bubbles: true,
        composed: true,
      }),
    );
  };

  #renderIntrospectionResult(result: IdeogramIntrospectionPackage) {
    const promptHref = this.#buildPromptDataUri(result.prettyPrompt);

    return html`
      <div class="stage-container" data-testid="introspection-package">
        <div class="image-frame">
          <ideogram-expandable-image
            style="--ideogram-expandable-fit: contain;"
            src=${result.imageUrl}
            alt=${`Generated Ideogram image (${result.width} by ${result.height}, seed ${result.seed ?? 'random'})`}
            caption=${`Seed ${result.seed ?? 'random'} · ${result.width}×${result.height}`}
          ></ideogram-expandable-image>
        </div>

        <div class="artifact-links">
          <a
            class="artifact-link"
            href=${result.imageUrl}
            download=${`ideogram-${result.imageId}.png`}
          >
            Download Generated PNG
          </a>
          <a
            class="artifact-link"
            href=${promptHref}
            download=${result.promptDownloadFilename}
          >
            Download ${result.promptDownloadFilename}
          </a>
          ${
            result.seed !== null
              ? html`
                <en-button
                  id="lock-seed-button"
                  variant="secondary"
                  size="small"
                  @click=${() => this.#handleLockSeed(result.seed)}
                >
                  Lock Seed ${result.seed} in Form
                </en-button>
              `
              : nothing
          }
        </div>

        <dl class="meta-grid" aria-label="Generation metadata">
          <div class="meta-item">
            <dt>Model</dt>
            <dd translate="no">${result.model}</dd>
          </div>
          <div class="meta-item">
            <dt>Image ID</dt>
            <dd translate="no">${result.imageId}</dd>
          </div>
          <div class="meta-item">
            <dt>Seed</dt>
            <dd>${result.seed !== null ? result.seed : 'Random'}</dd>
          </div>
          <div class="meta-item">
            <dt>Dimensions &amp; Steps</dt>
            <dd>${result.width} × ${result.height} · ${result.steps} steps</dd>
          </div>
          <div class="meta-item">
            <dt>Scene Elements</dt>
            <dd>${result.stats.elements}</dd>
          </div>
          <div class="meta-item">
            <dt>Serialized Budget</dt>
            <dd>
              ${result.stats.compactChars.toLocaleString('en-US')} chars (~${result.stats.estimatedTokens.toLocaleString('en-US')} tokens)
            </dd>
          </div>
        </dl>
      </div>
    `;
  }

  protected override render() {
    const snap = this.#store.snapshot.get();
    const { validation, runState, latestResult } = snap;
    const isRunning = runState.phase === 'submitting' || runState.phase === 'polling';
    const activePrompt =
      runState.phase === 'succeeded' && latestResult
        ? latestResult.prettyPrompt
        : validation.prettyPrompt;
    const promptDownloadHref = this.#buildPromptDataUri(activePrompt);
    const promptFilename = latestResult?.promptDownloadFilename ?? 'ideogram-caption.prompt.json';

    const stepProgress = runState.progress;
    const progressValue =
      stepProgress && stepProgress.steps > 0
        ? Math.round((stepProgress.step / stepProgress.steps) * 100)
        : undefined;

    return html`
      <aside class="inspector-stack" aria-label="Prompt introspection and generation output">
        <ideogram-budget-meter
          .compactChars=${validation.stats.compactChars}
          .estimatedTokens=${validation.stats.estimatedTokens}
          .safeCharLimit=${validation.stats.safeCharLimit}
          .tokenLimit=${validation.stats.tokenLimit}
          .elementsCount=${validation.stats.elements}
          ?valid=${validation.valid}
          .errorCount=${validation.errors.length}
        ></ideogram-budget-meter>

        ${
          validation.warnings.length > 0
            ? html`
              <div class="warnings-stack">
                ${validation.warnings.map(
                  (warn) => html`
                    <en-alert variant="warning" announcement="polite">
                      ${warn.message}
                    </en-alert>
                  `,
                )}
              </div>
            `
            : nothing
        }

        <en-card>
          <div slot="header" class="section-card-header">
            <div>
              <h2 class="panel-heading">Generation Stage &amp; Artifacts</h2>
              <p class="panel-subtitle">
                Local DiffusionBear render output, seed lock, and sidecar downloads.
              </p>
            </div>
            ${
              latestResult
                ? html`<en-badge variant="success">Seed ${latestResult.seed ?? 'Done'}</en-badge>`
                : nothing
            }
          </div>

          <div class="stage-container">
            ${
              runState.phase === 'failed' && runState.errorMessage
                ? html`
                  <en-alert variant="danger" announcement="assertive">
                    ${runState.errorMessage}
                  </en-alert>
                `
                : nothing
            }

            ${
              runState.phase === 'compiled'
                ? html`
                  <en-alert variant="success" announcement="polite">
                    Form payload validated and compiled cleanly. Inspect or download the pretty-printed Ideogram JSON caption below.
                  </en-alert>
                `
                : nothing
            }

            ${
              isRunning
                ? html`
                  <div class="progress-box" role="status" aria-live="polite">
                    <div class="progress-header">
                      <span>
                        ${
                          runState.phase === 'submitting'
                            ? 'Submitting compact JSON prompt to DiffusionBear…'
                            : stepProgress
                              ? `Sampling step ${stepProgress.step} of ${stepProgress.steps}${
                                  stepProgress.etaSeconds !== null
                                    ? ` · ~${Math.ceil(stepProgress.etaSeconds)}s remaining`
                                    : ''
                                }`
                              : `Polling DiffusionBear job ${runState.jobId ?? ''}…`
                        }
                      </span>
                      <en-button
                        variant="ghost"
                        size="small"
                        @click=${this.#handleCancelPolling}
                      >
                        Stop Waiting
                      </en-button>
                    </div>
                    <en-progress-bar
                      .value=${progressValue}
                      .max=${100}
                      label="DiffusionBear image generation progress"
                    ></en-progress-bar>
                  </div>
                `
                : nothing
            }

            ${
              latestResult
                ? this.#renderIntrospectionResult(latestResult)
                : html`
                  <div class="empty-stage">
                    <p class="empty-stage-title">Ready to Generate</p>
                    <p class="empty-stage-body">
                      Configure camera narrative, style branch, hex palettes, and <code>[y_min, x_min, y_max, x_max]</code> boxes in the form, then choose <strong>Generate Image</strong>.
                    </p>
                  </div>
                `
            }
          </div>
        </en-card>

        <en-card>
          <div slot="header" class="section-card-header">
            <div>
              <h2 class="panel-heading">Structured JSON Prompt (Full Introspection)</h2>
              <p class="panel-subtitle">
                Exact sequential JSON grammar sent to Ideogram 4.6 Dev (serialized compactly on the wire).
              </p>
            </div>
            <div class="json-actions">
              <en-button
                id="copy-json-button"
                variant="secondary"
                size="small"
                @click=${() => this.#handleCopyJson(activePrompt)}
              >
                ${this.copiedState ? 'Copied JSON' : 'Copy JSON'}
              </en-button>
              <a
                class="artifact-link"
                href=${promptDownloadHref}
                download=${promptFilename}
              >
                Save .prompt.json
              </a>
              <en-button
                id="toggle-edit-raw-json-button"
                variant="ghost"
                size="small"
                @click=${() => {
                  this.editingRawJson = !this.editingRawJson;
                  this.rawJsonDraft = activePrompt;
                  this.rawJsonError = null;
                }}
              >
                ${this.editingRawJson ? 'Close JSON Editor' : 'Edit JSON'}
              </en-button>
            </div>
          </div>

          ${
            this.editingRawJson
              ? html`
                <div style="display:grid;gap:0.65rem;margin-block-end:0.85rem;">
                  <en-textarea
                    id="raw-json-editor-textarea"
                    label="Edit Prompt JSON"
                    value=${this.rawJsonDraft}
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) => {
                        this.rawJsonDraft = val;
                      })}
                  ></en-textarea>
                  ${
                    this.rawJsonError
                      ? html`<en-alert variant="danger">${this.rawJsonError}</en-alert>`
                      : nothing
                  }
                  <div style="display:flex;gap:0.5rem;justify-content:flex-end;">
                    <en-button
                      id="apply-raw-json-button"
                      variant="primary"
                      size="small"
                      @click=${() => {
                        const draft = this.#store.draft.get();
                        const synthetic = new FormData();
                        const g = draft.generation;
                        synthetic.set('model', g.model);
                        synthetic.set('aspect_preset', g.aspectPreset);
                        synthetic.set('width', g.width);
                        synthetic.set('height', g.height);
                        synthetic.set('steps', g.steps);
                        synthetic.set('seed', g.seed);
                        synthetic.set('prompt_json', this.rawJsonDraft);
                        try {
                          JSON.parse(this.rawJsonDraft);
                          const hydrated = parseIdeogramFormData(synthetic);
                          this.#store.replaceDraft(
                            hydrated.draft,
                            'Hydrated form from edited JSON caption.',
                          );
                          this.editingRawJson = false;
                          this.rawJsonError = null;
                        } catch (err) {
                          this.rawJsonError =
                            err instanceof Error ? err.message : 'Invalid JSON syntax.';
                        }
                      }}
                    >
                      Apply JSON to Form
                    </en-button>
                  </div>
                </div>
              `
              : nothing
          }

          <pre
            class="json-pre"
            tabindex="0"
            role="region"
            aria-label="Pretty-printed JSON prompt"
            data-testid="pretty-json-output"
          ><code translate="no">${activePrompt}</code></pre>
        </en-card>
      </aside>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-inspector-panel': IdeogramInspectorPanel;
  }
}
