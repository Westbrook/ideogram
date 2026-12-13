import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import { DEFAULT_IDEOGRAM_OPERATION, IDEOGRAM_OPERATIONS } from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import type { ValidationIssueResolutionResult } from '../server/ollama-client.js';
import { IdeogramStudioStore } from '../state/ideogram-store.js';
import type { PaletteExtractorApplyDetail } from './ideogram-palette-extractor.js';
import type {
  IdeogramValidationPanel,
  ValidationFocusRequestDetail,
  ValidationResolveRequestDetail,
} from './ideogram-validation-panel.js';
import { renderCompositionalSection } from './sections/elements-section.js';
import { renderGenerationSection } from './sections/generation-section.js';
import {
  renderInstructionCaptionSection,
  renderMediaAttachmentsSection,
} from './sections/instruction-section.js';
import { renderNarrativeAndStyleSection } from './sections/style-section.js';

export interface IdeogramFormSubmitDetail {
  readonly formData: FormData;
}

type UpdatableFieldElement = HTMLElement & {
  readonly updateComplete?: Promise<unknown>;
};

export class IdeogramPromptForm extends LitElement {
  static override properties = {
    store: { attribute: false },
    resolvingIssues: { state: true },
    resolvingIssuePath: { state: true },
    resolveErrorNote: { state: true },
  };

  static override styles = css`
    :host {
      display: block;
      min-inline-size: 0;
      font-family: var(--en-font-family-sans, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
    }

    form {
      display: grid;
      gap: 1.25rem;
      min-inline-size: 0;
    }

    .form-section-card {
      display: block;
    }

    .section-card-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.75rem;
    }

    .section-heading {
      margin: 0;
      font-size: 1.0625rem;
      font-weight: 600;
      letter-spacing: -0.015em;
      text-wrap: balance;
    }

    .section-subtitle {
      margin: 0.25rem 0 0;
      font-size: 0.875rem;
      line-height: 1.45;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      text-wrap: pretty;
      max-inline-size: 68ch;
    }

    .subsection-heading {
      margin: 0;
      font-size: 0.9375rem;
      font-weight: 600;
      letter-spacing: -0.01em;
      font-variant-numeric: tabular-nums;
    }

    .helper-note {
      margin: 0.2rem 0 0;
      font-size: 0.8125rem;
      line-height: 1.45;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      text-wrap: pretty;
    }

    .section-grid {
      display: grid;
      gap: 1rem;
      min-inline-size: 0;
    }

    .section-Plain {
      display: grid;
      gap: 0.875rem;
      min-inline-size: 0;
    }

    .accordion-body {
      display: grid;
      gap: 1rem;
      padding-block-start: 0.5rem;
    }

    en-number-field {
      min-inline-size: 0;
      --en-input-inline-padding: 0.375rem;
    }

    en-number-field::part(control) {
      text-align: center;
      font-variant-numeric: tabular-nums;
    }

    .field-row-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
      gap: 0.875rem;
      align-items: start;
    }

    .field-row-3 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
      gap: 0.875rem;
      align-items: start;
    }

    .bbox-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr));
      gap: 0.75rem;
      padding: 0.875rem;
      border-radius: calc(var(--en-radius-surface, 12px) - 4px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      font-variant-numeric: tabular-nums;
    }

    .palette-fieldset {
      margin: 0;
      padding: 0.875rem;
      border-radius: calc(var(--en-radius-surface, 12px) - 4px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      min-inline-size: 0;
    }

    .palette-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.75rem;
      margin-block-end: 0.75rem;
    }

    .palette-legend {
      padding: 0;
      font-size: 0.875rem;
      font-weight: 600;
    }

    .palette-description {
      margin: 0.2rem 0 0;
      font-size: 0.8125rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      text-wrap: pretty;
    }

    .palette-header-actions {
      display: flex;
      align-items: center;
      gap: 0.625rem;
    }

    .palette-count {
      font-size: 0.8125rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .palette-empty {
      margin: 0;
      font-size: 0.8125rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .palette-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(13.5rem, 1fr));
      gap: 0.625rem;
    }

    .palette-slot {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: end;
      gap: 0.5rem;
      padding: 0.5rem 0.625rem;
      border-radius: calc(var(--en-radius-surface, 12px) - 6px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.16));
      background: var(--en-color-surface, Canvas);
      font-variant-numeric: tabular-nums;
    }

    .elements-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding-block-top: 0.25rem;
    }

    .elements-toolbar-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .elements-list {
      display: grid;
      gap: 0.875rem;
    }

    .element-card,
    .instruction-row {
      display: grid;
      gap: 0.875rem;
      padding: 1rem;
      border-radius: calc(var(--en-radius-surface, 12px) - 2px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface, Canvas);
      min-inline-size: 0;
    }

    .element-card-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.625rem;
      padding-block-end: 0.625rem;
      border-block-end: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.14));
    }

    .element-card-title-group {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.625rem;
    }

    .element-order-pill {
      display: inline-flex;
      align-items: center;
      padding: 0.1875rem 0.5625rem;
      border-radius: 999px;
      font-size: 0.8125rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.1));
    }

    .element-grammar-hint {
      font-family: var(--en-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
      font-size: 0.75rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .element-card-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.375rem;
    }

    .instruction-group {
      display: grid;
      gap: 0.75rem;
      padding-block-start: 0.5rem;
      border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.14));
    }

    .instruction-row-fields {
      display: grid;
      grid-template-columns: minmax(11rem, 0.4fr) minmax(0, 1fr);
      gap: 0.75rem;
      align-items: start;
    }

    .instruction-row-actions {
      display: flex;
      justify-content: flex-end;
    }

    .submit-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.875rem;
      padding: 1rem 1.125rem;
      border-radius: var(--en-radius-surface, 12px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface, Canvas);
    }

    .submit-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.625rem;
    }

    .submit-meta {
      margin: 0;
      font-size: 0.8125rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      font-variant-numeric: tabular-nums;
    }

    code {
      font-family: var(--en-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
      font-size: 0.85em;
    }

    .native-submit-fallback {
      padding: 0.625rem 1rem;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }

    @media (max-width: 820px) {
      .field-row-2,
      .field-row-3,
      .instruction-row-fields {
        grid-template-columns: 1fr;
      }

      .bbox-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }

    @media (max-width: 460px) {
      .bbox-grid {
        grid-template-columns: 1fr;
      }
    }
  `;

  #store: IdeogramStudioStore = new IdeogramStudioStore();
  #observer?: SignalController<ReturnType<IdeogramStudioStore['snapshot']['get']>>;
  declare resolvingIssues: boolean;
  declare resolvingIssuePath: string | null;
  declare resolveErrorNote: string | null;

  constructor() {
    super();
    this.resolvingIssues = false;
    this.resolvingIssuePath = null;
    this.resolveErrorNote = null;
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

  async #focusTargetAfterUpdate(targetId: string): Promise<void> {
    await this.updateComplete;
    const escaped = `#${CSS.escape(targetId)}`;
    const target = this.renderRoot.querySelector<HTMLElement>(escaped);
    if (target) {
      const closedAccordionItem = target.closest<HTMLElement & { open?: boolean }>(
        'en-accordion-item',
      );
      if (closedAccordionItem && !closedAccordionItem.open) {
        closedAccordionItem.open = true;
        await this.updateComplete;
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.focus();
      return;
    }
    if (targetId.startsWith('field-style-palette')) {
      const addBtn = this.renderRoot.querySelector<HTMLElement>('#field-style-palette-add');
      addBtn?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      addBtn?.focus();
    }
  }

  readonly #handleValidationFocus = (event: CustomEvent<ValidationFocusRequestDetail>): void => {
    void this.#focusTargetAfterUpdate(event.detail.fieldId);
  };

  readonly #handleValidationResolve = async (
    event: CustomEvent<ValidationResolveRequestDetail>,
  ): Promise<void> => {
    if (this.resolvingIssues) return;
    this.resolvingIssues = true;
    this.resolvingIssuePath =
      event.detail.mode === 'batch' ? 'batch' : (event.detail.issuePaths[0] ?? null);
    this.resolveErrorNote = null;

    try {
      const response = await fetch('/api/ollama/resolve-issues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          draft: this.#store.draft.get(),
          issuePaths: event.detail.issuePaths,
          allowFallback: true,
        }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        this.resolveErrorNote = err.error ?? `Auto-resolve returned HTTP ${response.status}.`;
        return;
      }
      const data = (await response.json()) as ValidationIssueResolutionResult;
      this.#store.replaceDraft(
        data.resolvedDraft,
        data.summaryOfChanges[0] ?? 'Auto-resolved prompt validation issues.',
      );
      if (this.#store.validation.get().valid) {
        this.#store.revealValidationSummary(false);
      }
    } catch (error) {
      this.resolveErrorNote =
        error instanceof Error ? error.message : 'Unable to auto-resolve prompt issues.';
    } finally {
      this.resolvingIssues = false;
      this.resolvingIssuePath = null;
    }
  };

  readonly #handleApplyExtractedPalette = (detail: PaletteExtractorApplyDetail): void => {
    const cleaned = detail.colors.map(normalizeHexColor);
    const existing = this.#store.draft.get().caption.colorPalette.map(normalizeHexColor);
    const next =
      detail.mode === 'append'
        ? Array.from(new Set([...existing, ...cleaned])).slice(0, 16)
        : cleaned.slice(0, 16);
    this.#store.setStyleEnabled(true);
    this.#store.replaceStylePalette(
      next,
      `Applied ${next.length} extracted colors from "${detail.sourceLabel}" to Style Palette.`,
    );
  };

  #focusValidationSummary(): void {
    const panel = this.renderRoot.querySelector<IdeogramValidationPanel>(
      'ideogram-validation-panel',
    );
    panel?.focusSummary();
  }

  async #settleFormControls(form: HTMLFormElement): Promise<void> {
    const controls = [
      ...form.querySelectorAll<UpdatableFieldElement>(
        'en-text-field,en-textarea,en-number-field,en-select,en-segmented-control,en-checkbox,en-color-field,en-file-upload',
      ),
    ];
    await Promise.all(controls.map((ctrl) => ctrl.updateComplete ?? Promise.resolve()));
  }

  readonly #handleSubmitClick = async (): Promise<void> => {
    const form = this.renderRoot.querySelector<HTMLFormElement>('#ideogram-generation-form');
    if (!form) return;
    const { runState } = this.#store.snapshot.get();
    if (runState.phase === 'submitting' || runState.phase === 'polling') return;

    await this.#settleFormControls(form);
    const validation = this.#store.validation.get();
    if (!validation.valid) {
      this.#store.revealValidationSummary(true);
      await this.updateComplete;
      this.#focusValidationSummary();
      return;
    }

    this.#store.revealValidationSummary(false);
    form.requestSubmit();
  };

  readonly #handleFormSubmit = (event: SubmitEvent): void => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const validation = this.#store.validation.get();
    if (!validation.valid) {
      this.#store.revealValidationSummary(true);
      void this.updateComplete.then(() => {
        this.#focusValidationSummary();
      });
      return;
    }
    const formData = new FormData(form);
    this.dispatchEvent(
      new CustomEvent<IdeogramFormSubmitDetail>('ideogram-form-submit', {
        bubbles: true,
        composed: true,
        detail: { formData },
      }),
    );
  };

  readonly #handleResetClick = (): void => {
    const { presetId } = this.#store.snapshot.get();
    this.#store.loadPreset(presetId);
  };

  readonly #handleValidateOnlyClick = async (): Promise<void> => {
    const form = this.renderRoot.querySelector<HTMLFormElement>('#ideogram-generation-form');
    if (form) {
      await this.#settleFormControls(form);
    }
    const validation = this.#store.validation.get();
    if (!validation.valid) {
      this.#store.revealValidationSummary(true);
      await this.updateComplete;
      this.#focusValidationSummary();
      return;
    }
    this.#store.revealValidationSummary(false);
    this.dispatchEvent(
      new CustomEvent('ideogram-validate-request', {
        bubbles: true,
        composed: true,
      }),
    );
  };

  protected override render() {
    const snap = this.#store.snapshot.get();
    const { draft, validation, modelsStatus, runState, formRevision, seedRevision } = snap;
    const isBusy = runState.phase === 'submitting' || runState.phase === 'polling';
    const currentOp =
      IDEOGRAM_OPERATIONS.find((op) => op.id === draft.operation) ?? DEFAULT_IDEOGRAM_OPERATION;
    const primaryLabel = isBusy
      ? 'Generating Image…'
      : currentOp.localDiffusionBearSupport === 'full'
        ? 'Generate Image'
        : 'Compile & Validate API Form Payload';

    return html`
      <form
        id="ideogram-generation-form"
        method="post"
        action="/api/generate"
        enctype="multipart/form-data"
        novalidate
        aria-label="Ideogram structured image generation form"
        @submit=${this.#handleFormSubmit}
      >
        <ideogram-validation-panel
          summary-id="prompt-validation-summary"
          heading="Resolve Prompt & Envelope Issues Before Submitting"
          .errors=${snap.showValidationSummary ? validation.errors : []}
          .resolving=${this.resolvingIssues}
          .resolvingPath=${this.resolvingIssuePath}
          .errorNote=${this.resolveErrorNote}
          @ideogram-validation-focus=${this.#handleValidationFocus}
          @ideogram-validation-resolve=${this.#handleValidationResolve}
        ></ideogram-validation-panel>

        ${renderGenerationSection(draft, modelsStatus, formRevision, seedRevision, {
          onOperationChange: (op) => this.#store.setOperation(op),
          onModelChange: (model) => this.#store.setModel(model),
          onAspectPresetChange: (preset) => this.#store.setAspectPreset(preset),
          onDimensionsChange: (w, h) => this.#store.setDimensions(w, h),
          onStepsChange: (steps) => this.#store.setSteps(steps),
          onSeedChange: (seed) => this.#store.setSeed(seed),
          onMagicPromptChange: (enabled) => this.#store.setMagicPrompt(enabled),
          onExtendedFieldChange: (field, val) => this.#store.setExtendedApiField(field, val),
        })}

        ${renderMediaAttachmentsSection(draft, {
          onHighLevelInstructionChange: (val) => this.#store.setHighLevelInstruction(val),
          onAddInstructionEntry: (key, def) => this.#store.addInstructionEntry(key, def),
          onUpdateInstructionEntry: (key, idx, patch) =>
            this.#store.updateInstructionEntry(key, idx, patch),
          onRemoveInstructionEntry: (key, idx, fallbackId) => {
            this.#store.removeInstructionEntry(key, idx);
            void this.#focusTargetAfterUpdate(fallbackId);
          },
          onFilesChange: (slot, files) => this.#store.setAttachmentFiles(slot, files),
          onMaskFileChange: (file) => this.#store.setMaskFile(file),
        })}

        ${
          draft.operation === 'edit'
            ? renderInstructionCaptionSection(draft, formRevision, {
                onHighLevelInstructionChange: (val) => this.#store.setHighLevelInstruction(val),
                onAddInstructionEntry: (key, def) => this.#store.addInstructionEntry(key, def),
                onUpdateInstructionEntry: (key, idx, patch) =>
                  this.#store.updateInstructionEntry(key, idx, patch),
                onRemoveInstructionEntry: (key, idx, fallbackId) => {
                  this.#store.removeInstructionEntry(key, idx);
                  void this.#focusTargetAfterUpdate(fallbackId);
                },
                onFilesChange: (slot, files) => this.#store.setAttachmentFiles(slot, files),
                onMaskFileChange: (file) => this.#store.setMaskFile(file),
              })
            : html`
              ${renderNarrativeAndStyleSection(draft, formRevision, {
                onCaptionFieldChange: (field, val) => this.#store.setCaptionField(field, val),
                onStyleEnabledChange: (enabled) => this.#store.setStyleEnabled(enabled),
                onStyleBranchChange: (branch) => this.#store.setStyleBranch(branch),
                onStyleColorChange: (idx, hex) => this.#store.setStyleColor(idx, hex),
                onAddStyleColor: () => this.#store.addStyleColor(),
                onRemoveStyleColor: (idx, fallbackId) => {
                  this.#store.removeStyleColor(idx);
                  void this.#focusTargetAfterUpdate(fallbackId);
                },
                onApplyExtractedPalette: this.#handleApplyExtractedPalette,
              })}

              ${renderCompositionalSection(draft, formRevision, {
                onBackgroundChange: (val) => this.#store.setCaptionField('background', val),
                onAddElement: (type) => {
                  const nextIndex = this.#store.draft.get().caption.elements.length;
                  this.#store.addElement(type);
                  const targetField =
                    type === 'text'
                      ? `field-element-${nextIndex}-text`
                      : `field-element-${nextIndex}-desc`;
                  void this.#focusTargetAfterUpdate(targetField);
                },
                onRemoveElement: (idx, fallbackId) => {
                  this.#store.removeElement(idx);
                  void this.#focusTargetAfterUpdate(fallbackId);
                },
                onMoveElement: (idx, dir, focusTargetId) => {
                  this.#store.moveElement(idx, dir);
                  void this.#focusTargetAfterUpdate(focusTargetId);
                },
                onUpdateElement: (idx, patch) => this.#store.updateElement(idx, patch),
                onAddElementColor: (elIdx) => this.#store.addElementColor(elIdx),
                onElementColorChange: (elIdx, cIdx, hex) =>
                  this.#store.setElementColor(elIdx, cIdx, hex),
                onRemoveElementColor: (elIdx, cIdx, fallbackId) => {
                  this.#store.removeElementColor(elIdx, cIdx);
                  void this.#focusTargetAfterUpdate(fallbackId);
                },
              })}
            `
        }

        <div class="submit-bar">
          <p class="submit-meta">
            ${validation.stats.compactChars.toLocaleString('en-US')} compact chars ·
            ~${validation.stats.estimatedTokens.toLocaleString('en-US')} / 2,048 tokens
          </p>
          <div class="submit-actions">
            <en-button
              id="reset-preset-button"
              variant="ghost"
              ?disabled=${isBusy}
              @click=${this.#handleResetClick}
            >
              Reset Preset
            </en-button>
            <en-button
              id="validate-caption-button"
              variant="secondary"
              ?disabled=${isBusy}
              @click=${this.#handleValidateOnlyClick}
            >
              Validate Form Payload
            </en-button>
            <en-button
              id="submit-generate-button"
              variant="primary"
              ?loading=${isBusy}
              @click=${this.#handleSubmitClick}
            >
              <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
              <span slot="label">${primaryLabel}</span>
            </en-button>
            <noscript>
              <button type="submit" class="native-submit-fallback">Generate Image</button>
            </noscript>
          </div>
        </div>
        ${isBusy ? nothing : nothing}
      </form>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-prompt-form': IdeogramPromptForm;
  }
}
