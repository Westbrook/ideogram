import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { parseIdeogramFormData } from '../form/ideogram-form-codec.js';
import type {
  AspectRatioPreset,
  ElementFormDraft,
  IdeogramFormDraft,
} from '../schema/ideogram-types.js';
import { ASPECT_RATIO_PRESETS, IDEOGRAM_OPERATIONS } from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import type { ValidationIssueResolutionResult } from '../server/ollama-client.js';
import { CANVAS_BBOX_PLACEMENT_PRESETS } from '../state/canvas-workflow-helpers.js';
import type {
  CanvasSelectionTarget,
  IdeogramCanvasStore,
  InspectorTabId,
} from '../state/ideogram-canvas-store.js';
import { parseElementBBox, summarizeElementLabel } from '../state/prompt-coherency.js';
import { observeAcceptedChange, observeLiveDraftInput } from './change-events.js';
import type {
  PaletteExtractorApplyDetail,
  PaletteExtractorSource,
} from './ideogram-palette-extractor.js';
import type { IdeogramFormSubmitDetail } from './ideogram-prompt-form.js';
import type {
  IdeogramValidationPanel,
  ValidationFocusRequestDetail,
  ValidationResolveRequestDetail,
} from './ideogram-validation-panel.js';
import { renderGenerationSection } from './sections/generation-section.js';
import {
  renderInstructionCaptionSection,
  renderMediaAttachmentsSection,
} from './sections/instruction-section.js';
import { renderPaletteControls } from './sections/palette-controls.js';
import { renderStudioIcon } from './studio-icons.js';

export interface SampleRegionRequestDetail {
  readonly target: 'element' | 'global';
  readonly elementIndex?: number;
}

type UpdatableControl = HTMLElement & {
  readonly updateComplete?: Promise<unknown>;
};

export class IdeogramJitInspector extends LitElement {
  static override properties = {
    store: { attribute: false },
    copiedJson: { state: true },
    editingRawJson: { state: true },
    rawJsonDraft: { state: true },
    rawJsonError: { state: true },
    resolvingIssues: { state: true },
    resolvingIssuePath: { state: true },
    resolveErrorNote: { state: true },
    copiedEnvelope: { state: true },
  };

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100%;
      min-inline-size: 0;
      min-block-size: 0;
      overflow: hidden;
      background: var(--en-color-surface, Canvas);
      color: var(--en-color-text, CanvasText);
      font-family: var(--en-font-family-sans, system-ui, -apple-system, sans-serif);
    }

    form.jit-form {
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100%;
      min-inline-size: 0;
      min-block-size: 0;
      overflow: hidden;
    }

    en-button[variant='ghost'],
    en-toggle-button[variant='ghost']:not([pressed='true']) {
      --en-button-color: var(--en-color-text);
      --en-button-border-color: transparent;
      --en-button-hover-background: color-mix(in oklch, var(--en-color-text) 7%, transparent);
      --en-button-hover-color: var(--en-color-text);
    }

    .jit-tab-bar {
      flex: none;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.25rem;
      block-size: var(--studio-panel-header-height, 2.75rem);
      min-block-size: var(--studio-panel-header-height, 2.75rem);
      padding: 0 0.5rem;
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.16));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .jit-tabs-toolbar {
      min-inline-size: 0;
      display: block;
    }

    .jit-tabs-toolbar::part(tab-list) {
      flex-wrap: nowrap;
      border-block-end: 0;
      gap: 0.125rem;
    }

    .jit-tabs-toolbar en-tab {
      font-size: 0.78rem;
      white-space: nowrap;
    }

    .jit-header {
      flex: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.5rem 0.75rem;
      border-block-end: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface, Canvas);
    }

    .jit-title-group {
      display: grid;
      gap: 0.0625rem;
      min-inline-size: 0;
    }

    .jit-title {
      margin: 0;
      font-size: 0.8125rem;
      font-weight: 650;
      letter-spacing: -0.01em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .jit-subtitle {
      margin: 0;
      font-size: 0.6875rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
      font-family: var(--en-font-family-mono, ui-monospace, monospace);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .jit-header-actions {
      flex: none;
      display: inline-flex;
      align-items: center;
      gap: 0.1875rem;
    }

    .jit-scroll-body {
      flex: 1;
      min-block-size: 0;
      min-inline-size: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      container-type: inline-size;
      container-name: jit;
      padding: 0.75rem;
      display: grid;
      align-content: start;
      gap: 0.75rem;
    }

    .panel-stack {
      display: grid;
      gap: 0.75rem;
      min-inline-size: 0;
    }

    en-number-field {
      min-inline-size: 0;
      --en-input-inline-padding: 0.375rem;
    }

    en-number-field::part(control) {
      text-align: center;
      font-variant-numeric: tabular-nums;
    }

    .prop-group {
      display: grid;
      gap: 0.625rem;
      padding: 0.6875rem 0.75rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.16));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.03));
      min-inline-size: 0;
    }

    .prop-group-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.375rem;
    }

    .prop-group-title {
      margin: 0;
      font-size: 0.6875rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }

    .field-row-2,
    .prop-grid-numbers {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(8.75rem, 1fr));
      gap: 0.625rem;
      align-items: start;
    }

    .prop-grid-selects {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 0.625rem;
      align-items: start;
    }

    .field-row-3,
    .prop-grid-auto {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr));
      gap: 0.625rem;
      align-items: start;
    }

    .prop-grid-dimensions {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(8.75rem, 1fr));
      gap: 0.625rem;
      align-items: start;
    }

    .prop-grid-dimensions > :first-child {
      grid-column: 1 / -1;
    }

    .bbox-compact-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
      gap: 0.625rem;
      padding: 0.625rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      font-variant-numeric: tabular-nums;
    }

    .quick-nav-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 0.375rem;
    }

    @container jit (min-width: 520px) {
      .prop-grid-selects {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }

    @container jit (min-width: 560px) {
      .prop-grid-dimensions {
        grid-template-columns: minmax(11rem, 1.3fr) repeat(2, minmax(8.75rem, 1fr));
      }

      .prop-grid-dimensions > :first-child {
        grid-column: auto;
      }

      .palette-grid {
        grid-template-columns: repeat(auto-fill, minmax(13.5rem, 1fr));
      }
    }

    @container jit (min-width: 660px) {
      .bbox-compact-grid {
        grid-template-columns: repeat(4, minmax(8.25rem, 1fr));
      }
    }

    .element-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.375rem;
      padding: 0.45rem 0.55rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.14));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .element-toolbar-group {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.3rem;
    }

    .chip-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 0.375rem;
    }

    .gpu-tools-box {
      display: grid;
      gap: 0.625rem;
      padding: 0.6875rem 0.75rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .gpu-tools-heading {
      margin: 0;
      font-size: 0.75rem;
      font-weight: 650;
    }

    /* Shared styles for reused section helpers */
    .form-section-card {
      display: block;
    }
    .section-card-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.5rem;
    }
    .section-heading {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 650;
    }
    .section-subtitle,
    .helper-note {
      margin: 0.2rem 0 0;
      font-size: 0.75rem;
      line-height: 1.45;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }
    .subsection-heading {
      margin: 0;
      font-size: 0.8125rem;
      font-weight: 600;
    }
    .section-grid,
    .accordion-body {
      display: grid;
      gap: 0.6875rem;
      min-inline-size: 0;
    }
    .palette-fieldset {
      margin: 0;
      padding: 0.6875rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      min-inline-size: 0;
    }
    .palette-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.5rem;
      margin-block-end: 0.5rem;
    }
    .palette-legend {
      padding: 0;
      font-size: 0.8125rem;
      font-weight: 650;
    }
    .palette-description,
    .palette-empty {
      margin: 0.15rem 0 0;
      font-size: 0.75rem;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }
    .palette-header-actions {
      display: flex;
      align-items: center;
      gap: 0.45rem;
    }
    .palette-count {
      font-size: 0.75rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: var(--en-color-text-muted, oklch(0.45 0 0));
    }
    .palette-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 0.45rem;
    }
    .palette-slot {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: end;
      gap: 0.45rem;
      padding: 0.375rem 0.5rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.16));
      background: var(--en-color-surface, Canvas);
    }
    .elements-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }
    .elements-list {
      display: grid;
      gap: 0.625rem;
    }
    .instruction-group {
      display: grid;
      gap: 0.625rem;
      padding-block-start: 0.5rem;
      border-block-start: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.14));
    }
    .instruction-row {
      display: grid;
      gap: 0.625rem;
      padding: 0.6875rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.2));
    }
    .instruction-row-fields {
      display: grid;
      gap: 0.5rem;
    }
    .instruction-row-actions {
      display: flex;
      justify-content: flex-end;
    }

    .json-pre {
      margin: 0;
      padding: 0.6875rem;
      max-block-size: 20rem;
      overflow: auto;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      font-family: var(--en-font-family-mono, ui-monospace, SFMono-Regular, monospace);
      font-size: 0.75rem;
      line-height: 1.5;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .artifact-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
    }

    .similarity-card {
      display: grid;
      gap: 0.5rem;
      padding: 0.6875rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      font-size: 0.75rem;
      font-variant-numeric: tabular-nums;
    }

    .similarity-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      font-weight: 650;
    }

    .compiled-card {
      display: grid;
      gap: 0.45rem;
      padding: 0.725rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid color-mix(in oklch, var(--en-color-action, #2563eb) 42%, transparent);
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 8%,
        var(--en-color-surface, Canvas)
      );
      font-size: 0.75rem;
      font-variant-numeric: tabular-nums;
    }

    .compiled-meta {
      margin: 0;
      font-size: 0.72rem;
      line-height: 1.4;
      color: var(--en-color-text-muted, oklch(0.42 0 0));
    }

    .compiled-warn {
      margin: 0;
      padding: 0.35rem 0.5rem;
      border-radius: 5px;
      border: 1px solid oklch(0.68 0.14 68 / 0.42);
      background: oklch(0.76 0.12 72 / 0.1);
      font-size: 0.7rem;
      line-height: 1.38;
    }
  `;

  #store!: IdeogramCanvasStore;
  #observer?: SignalController<ReturnType<IdeogramCanvasStore['snapshot']['get']>>;

  declare copiedJson: boolean;
  declare copiedEnvelope: boolean;
  declare editingRawJson: boolean;
  declare rawJsonDraft: string;
  declare rawJsonError: string | null;
  declare resolvingIssues: boolean;
  declare resolvingIssuePath: string | null;
  declare resolveErrorNote: string | null;

  constructor() {
    super();
    this.copiedJson = false;
    this.copiedEnvelope = false;
    this.editingRawJson = false;
    this.rawJsonDraft = '';
    this.rawJsonError = null;
    this.resolvingIssues = false;
    this.resolvingIssuePath = null;
    this.resolveErrorNote = null;
  }

  get store(): IdeogramCanvasStore {
    return this.#store;
  }

  set store(next: IdeogramCanvasStore) {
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
    if (!this.#store) return;
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  scrollToTop(): void {
    const body = this.renderRoot.querySelector<HTMLElement>('.jit-scroll-body');
    if (body) {
      body.scrollTop = 0;
    }
  }

  async #settleActiveControls(form: HTMLFormElement): Promise<void> {
    const controls = [
      ...form.querySelectorAll<UpdatableControl>(
        'en-text-field,en-textarea,en-number-field,en-select,en-segmented-control,en-slider,en-checkbox,en-switch,en-color-field,en-file-upload',
      ),
    ];
    await Promise.all(controls.map((c) => c.updateComplete ?? Promise.resolve()));
  }

  async requestFormSubmit(): Promise<void> {
    const form = this.renderRoot.querySelector<HTMLFormElement>('#ideogram-canvas-form');
    if (!form) return;
    const { studio } = this.#store.snapshot.get();
    if (studio.runState.phase === 'submitting' || studio.runState.phase === 'polling') return;

    await this.#settleActiveControls(form);
    const validation = this.#store.studioStore.validation.get();
    if (!validation.valid) {
      this.#store.studioStore.revealValidationSummary(true);
      this.#jumpToFirstValidationError(validation.errors[0]?.fieldId ?? '');
      await this.updateComplete;
      this.renderRoot
        .querySelector<IdeogramValidationPanel>('ideogram-validation-panel')
        ?.focusSummary();
      return;
    }

    this.#store.studioStore.revealValidationSummary(false);
    form.requestSubmit();
  }

  #jumpToFirstValidationError(fieldId: string): void {
    if (fieldId.startsWith('field-element-')) {
      const idxStr = fieldId.slice('field-element-'.length).split('-')[0] ?? '0';
      const idx = Number.parseInt(idxStr, 10);
      const el = this.#store.studioStore.draft.get().caption.elements[idx];
      if (el) {
        this.#store.select({ kind: 'element', elementId: el.id });
        return;
      }
    }
    if (fieldId.startsWith('field-style-')) {
      this.#store.select({ kind: 'style' });
    } else if (fieldId === 'field-background') {
      this.#store.select({ kind: 'background' });
    } else if (fieldId.startsWith('field-generation-') || fieldId.includes('instruction')) {
      this.#store.setInspectorTab('envelope');
    } else {
      this.#store.select({ kind: 'scene' });
    }
  }

  async #focusValidationTarget(fieldId: string): Promise<void> {
    this.#jumpToFirstValidationError(fieldId);
    await this.updateComplete;
    await new Promise((resolve) => requestAnimationFrame(resolve));

    const escaped = `#${CSS.escape(fieldId)}`;
    let target = this.renderRoot.querySelector<HTMLElement>(escaped);

    // Handle fallback targets (e.g. style palette wrapper or element palette slot)
    if (!target && fieldId.startsWith('field-style-palette')) {
      target =
        this.renderRoot.querySelector<HTMLElement>('#field-style-palette-add') ??
        this.renderRoot.querySelector<HTMLElement>('#field-style-enabled');
    } else if (!target && fieldId.startsWith('field-element-')) {
      const idxStr = fieldId.slice('field-element-'.length).split('-')[0] ?? '0';
      target = this.renderRoot.querySelector<HTMLElement>(`#field-element-${idxStr}-desc`);
    }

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
    }
  }

  readonly #handleValidationFocus = (event: CustomEvent<ValidationFocusRequestDetail>): void => {
    void this.#focusValidationTarget(event.detail.fieldId);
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
          draft: this.#store.studioStore.draft.get(),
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
      this.#store.applyResolvedDraft(data.resolvedDraft, {
        label:
          event.detail.mode === 'batch'
            ? 'Auto-resolve all prompt issues via AI'
            : `Auto-resolve ${event.detail.issuePaths[0] ?? 'prompt issue'} via AI`,
        announcement: data.summaryOfChanges[0],
        clearValidationSummary: true,
      });
    } catch (error) {
      this.resolveErrorNote =
        error instanceof Error ? error.message : 'Unable to auto-resolve prompt issues.';
    } finally {
      this.resolvingIssues = false;
      this.resolvingIssuePath = null;
    }
  };

  readonly #handlePaletteApply = (event: CustomEvent<PaletteExtractorApplyDetail>): void => {
    this.#store.applyPaletteColors(event.detail.colors, {
      mode: event.detail.mode,
      target: event.detail.target,
      sourceLabel: event.detail.sourceLabel,
    });
  };

  readonly #handleFormSubmit = (event: SubmitEvent): void => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const validation = this.#store.studioStore.validation.get();
    if (!validation.valid) {
      this.#store.studioStore.revealValidationSummary(true);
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

  /**
   * Emits `<input type="hidden">` mirrors ONLY for form sections not currently mounted as
   * visible `en-*` form controls in the active JIT panel, guaranteeing `new FormData(form)`
   * and native progressive-enhancement `<form>` submission always contain the complete prompt.
   */
  #renderHiddenOffpanelInputs(
    draft: IdeogramFormDraft,
    selection: CanvasSelectionTarget,
    inspectorTab: InspectorTabId,
    selectedElementIndex: number,
  ): TemplateResult {
    const isDesign = inspectorTab === 'design';
    const isScene = isDesign && selection.kind === 'scene';
    const isStyle = isDesign && selection.kind === 'style';
    const isBg = isDesign && selection.kind === 'background';
    const isActiveElement = isDesign && selection.kind === 'element';
    const isEnvelope = inspectorTab === 'envelope';

    return html`
      ${
        !isEnvelope
          ? html`
            <input type="hidden" name="operation" value=${draft.operation} />
            <input type="hidden" name="model" value=${draft.generation.model} />
            ${
              !isScene
                ? html`
                  <input type="hidden" name="aspect_preset" value=${draft.generation.aspectPreset} />
                  <input type="hidden" name="seed" value=${draft.generation.seed} />
                `
                : nothing
            }
            <input type="hidden" name="width" value=${draft.generation.width} />
            <input type="hidden" name="height" value=${draft.generation.height} />
            <input type="hidden" name="steps" value=${draft.generation.steps} />
            <input type="hidden" name="magic_prompt_present" value="1" />
            ${
              draft.generation.magicPrompt
                ? html`<input type="hidden" name="magic_prompt" value="true" />`
                : nothing
            }
            <input type="hidden" name="rendering_speed" value=${draft.generation.renderingSpeed} />
            <input type="hidden" name="num_images" value=${draft.generation.numImages} />
            <input type="hidden" name="negative_prompt" value=${draft.generation.negativePrompt} />
            <input type="hidden" name="style_type" value=${draft.generation.apiStyleType} />
            <input type="hidden" name="image_weight" value=${draft.generation.imageWeight} />
          `
          : nothing
      }

      ${
        !isScene
          ? html`<input
              type="hidden"
              name="high_level_description"
              value=${draft.caption.highLevelDescription}
            />`
          : nothing
      }

      ${
        !isStyle
          ? html`
            <input type="hidden" name="style_enabled_present" value="1" />
            ${
              draft.caption.styleEnabled
                ? html`<input type="hidden" name="style_enabled" value="true" />`
                : nothing
            }
            <input type="hidden" name="style_branch" value=${draft.caption.styleBranch} />
            <input type="hidden" name="style_aesthetics" value=${draft.caption.aesthetics} />
            <input type="hidden" name="style_lighting" value=${draft.caption.lighting} />
            <input type="hidden" name="style_photo" value=${draft.caption.photo} />
            <input type="hidden" name="style_medium" value=${draft.caption.medium} />
            <input type="hidden" name="style_art_style" value=${draft.caption.artStyle} />
            ${draft.caption.colorPalette.map(
              (hex, idx) => html`
                <input
                  type="hidden"
                  name=${`style_color_palette[${idx}]`}
                  value=${normalizeHexColor(hex)}
                />
              `,
            )}
          `
          : html`
            ${
              draft.caption.styleBranch === 'art_style'
                ? html`<input type="hidden" name="style_photo" value=${draft.caption.photo} />`
                : html`<input type="hidden" name="style_art_style" value=${draft.caption.artStyle} />`
            }
          `
      }

      ${
        !isBg
          ? html`<input type="hidden" name="background" value=${draft.caption.background} />`
          : nothing
      }

      <input type="hidden" name="elements_count" value=${String(draft.caption.elements.length)} />
      ${draft.caption.elements.map((el, idx) => {
        if (isActiveElement && idx === selectedElementIndex) {
          // Only emit hidden bbox coordinates when bbox is disabled on the active visible element
          return html`
            <input type="hidden" name=${`elements[${idx}].id`} value=${el.id} />
            ${
              el.type !== 'text'
                ? html`<input type="hidden" name=${`elements[${idx}].text`} value=${el.text} />`
                : nothing
            }
            ${
              !el.bboxEnabled
                ? html`
                  <input type="hidden" name=${`elements[${idx}].y_min`} value=${el.yMin} />
                  <input type="hidden" name=${`elements[${idx}].x_min`} value=${el.xMin} />
                  <input type="hidden" name=${`elements[${idx}].y_max`} value=${el.yMax} />
                  <input type="hidden" name=${`elements[${idx}].x_max`} value=${el.xMax} />
                `
                : nothing
            }
          `;
        }
        const base = `elements[${idx}]`;
        return html`
          <input type="hidden" name=${`${base}.id`} value=${el.id} />
          <input type="hidden" name=${`${base}.type`} value=${el.type} />
          <input type="hidden" name=${`${base}.bbox_present`} value="1" />
          ${
            el.bboxEnabled
              ? html`<input type="hidden" name=${`${base}.bbox_enabled`} value="true" />`
              : nothing
          }
          <input type="hidden" name=${`${base}.y_min`} value=${el.yMin} />
          <input type="hidden" name=${`${base}.x_min`} value=${el.xMin} />
          <input type="hidden" name=${`${base}.y_max`} value=${el.yMax} />
          <input type="hidden" name=${`${base}.x_max`} value=${el.xMax} />
          <input type="hidden" name=${`${base}.text`} value=${el.text} />
          <input type="hidden" name=${`${base}.desc`} value=${el.desc} />
          ${el.colorPalette.map(
            (hex, pIdx) => html`
              <input
                type="hidden"
                name=${`${base}.color_palette[${pIdx}]`}
                value=${normalizeHexColor(hex)}
              />
            `,
          )}
        `;
      })}

      ${
        !(isEnvelope && draft.operation === 'edit')
          ? html`
            <input
              type="hidden"
              name="high_level_instruction"
              value=${draft.instruction.highLevelInstruction}
            />
            ${draft.instruction.contentChanges.map(
              (entry, idx) => html`
                <input type="hidden" name=${`content_changes[${idx}].id`} value=${entry.id} />
                <input type="hidden" name=${`content_changes[${idx}].type`} value=${entry.type} />
                <input type="hidden" name=${`content_changes[${idx}].desc`} value=${entry.desc} />
              `,
            )}
            ${draft.instruction.contentPreserved.map(
              (entry, idx) => html`
                <input type="hidden" name=${`content_preserved[${idx}].id`} value=${entry.id} />
                <input type="hidden" name=${`content_preserved[${idx}].type`} value=${entry.type} />
                <input type="hidden" name=${`content_preserved[${idx}].desc`} value=${entry.desc} />
              `,
            )}
            ${draft.instruction.styleChanges.map(
              (entry, idx) => html`
                <input type="hidden" name=${`style_changes[${idx}].id`} value=${entry.id} />
                <input type="hidden" name=${`style_changes[${idx}].type`} value=${entry.type} />
                <input type="hidden" name=${`style_changes[${idx}].desc`} value=${entry.desc} />
              `,
            )}
            ${draft.instruction.stylePreserved.map(
              (entry, idx) => html`
                <input type="hidden" name=${`style_preserved[${idx}].id`} value=${entry.id} />
                <input type="hidden" name=${`style_preserved[${idx}].type`} value=${entry.type} />
                <input type="hidden" name=${`style_preserved[${idx}].desc`} value=${entry.desc} />
              `,
            )}
          `
          : nothing
      }
    `;
  }

  #describeHeader(
    inspectorTab: InspectorTabId,
    selection: CanvasSelectionTarget,
    selectedElement: ElementFormDraft | null,
    selectedElementIndex: number,
  ): { readonly title: string; readonly subtitle: string } {
    if (inspectorTab === 'envelope') {
      return {
        title: 'Render & Mode Settings',
        subtitle: 'Output size, quality, seed, and references',
      };
    }
    if (inspectorTab === 'json') {
      return {
        title: 'Structured Prompt & Export',
        subtitle: 'Live prompt JSON, length check, and consistency',
      };
    }

    switch (selection.kind) {
      case 'style':
        return {
          title: 'Style & Color Palette',
          subtitle: 'Look, lighting, medium, and scene colors',
        };
      case 'background':
        return {
          title: 'Background & Setting',
          subtitle: 'Environment, walls, floor, sky, and distant details',
        };
      case 'element':
        return {
          title: selectedElement
            ? `Element #${selectedElementIndex + 1} · ${summarizeElementLabel(selectedElement, selectedElementIndex)}`
            : 'Element Properties',
          subtitle: 'Position, wording, appearance, and colors',
        };
      default:
        return {
          title: 'Scene & Camera',
          subtitle: 'Framing, camera angle, and overall story',
        };
    }
  }

  #renderScenePanel(draft: IdeogramFormDraft, formRevision: number, seedRevision: number) {
    const studioStore = this.#store.studioStore;
    const snap = this.#store.snapshot.get();
    const editRulesCount =
      draft.instruction.contentChanges.length + draft.instruction.styleChanges.length;
    const showEditCard =
      draft.operation === 'edit' ||
      (snap.editDelta.hasSourceBaseline && snap.editDelta.totalEdits > 0);

    return html`
      <div class="panel-stack" data-testid="jit-panel-scene">
        <ideogram-coherency-panel
          .store=${this.#store}
          filter-location="high_level_description"
          compact
        ></ideogram-coherency-panel>

        ${
          showEditCard
            ? html`
              <div class="gpu-tools-box" data-testid="scene-edit-instructions-card">
                <div class="similarity-top">
                  <span class="gpu-tools-heading" style="margin:0;">
                    ${
                      draft.operation === 'edit'
                        ? `Edit Instructions (${editRulesCount} change${editRulesCount === 1 ? '' : 's'})`
                        : `Changes Since Source Image (${snap.editDelta.totalEdits})`
                    }
                  </span>
                  <en-badge variant=${snap.editDelta.totalEdits > 0 ? 'warning' : 'accent'}>
                    ${
                      snap.editDelta.totalEdits > 0
                        ? `${snap.editDelta.totalEdits} change${snap.editDelta.totalEdits === 1 ? '' : 's'}`
                        : 'Edit Mode'
                    }
                  </en-badge>
                </div>
                <div style="font-size:0.75rem;line-height:1.38;color:var(--en-color-text-muted, CanvasText);">
                  ${
                    draft.operation === 'edit' && draft.instruction.highLevelInstruction.trim()
                      ? draft.instruction.highLevelInstruction
                      : snap.editDelta.summaryItems.length > 0
                        ? snap.editDelta.summaryItems.slice(0, 3).join(' · ')
                        : 'Move, add, edit, or remove boxes on the canvas, then apply those changes to your edit instructions.'
                  }
                </div>
                <div class="artifact-row">
                  <en-button
                    id="scene-sync-edits-button"
                    variant="primary"
                    size="small"
                    @click=${() =>
                      this.#store.syncSpatialEditsToInstructionCaption({
                        switchToEdit: draft.operation !== 'edit',
                      })}
                  >
                    ${renderStudioIcon('wand', { slot: 'prefix' })}
                    ${
                      draft.operation === 'edit'
                        ? 'Apply Canvas Changes to Instructions'
                        : 'Switch to Edit & Apply Changes'
                    }
                  </en-button>
                  <en-button
                    id="scene-open-edit-rules-button"
                    variant="secondary"
                    size="small"
                    @click=${() => this.#store.setInspectorTab('envelope')}
                  >
                    Review Instructions (${editRulesCount})
                  </en-button>
                </div>
              </div>
            `
            : nothing
        }

        ${
          draft.caption.elements.length === 0
            ? html`
              <div class="element-toolbar" role="group" aria-label="Add first scene element">
                <en-button
                  id="field-add-obj-element"
                  variant="primary"
                  size="small"
                  @click=${() =>
                    this.#store.addElementAtBBox('obj', [220, 260, 820, 740], {
                      desc: draft.caption.highLevelDescription.trim()
                        ? `Primary subject for: ${draft.caption.highLevelDescription.trim().slice(0, 96)}`
                        : 'Primary foreground subject with distinct silhouette and tactile detail.',
                    })}
                >
                  ${renderStudioIcon('obj', { slot: 'prefix' })}
                  + Add Element
                </en-button>
                <en-button
                  id="scene-magic-element-button"
                  variant="secondary"
                  size="small"
                  ?disabled=${snap.magicElementBusy}
                  @click=${() =>
                    this.dispatchEvent(
                      new CustomEvent('ideogram-magic-element-request', {
                        bubbles: true,
                        composed: true,
                        detail: { kind: 'obj' },
                      }),
                    )}
                >
                  ${renderStudioIcon('wand', { slot: 'prefix' })}
                  ${snap.magicElementBusy ? 'Generating…' : 'Magic Item'}
                </en-button>
              </div>
            `
            : html`
              <div class="element-toolbar" role="group" aria-label="Scene narrative helpers">
                <span style="font-size:0.75rem;font-weight:650;color:var(--en-color-text-muted, CanvasText);">
                  Scene Narrative
                </span>
                <en-button
                  id="compose-scene-from-boxes-button"
                  variant="secondary"
                  size="small"
                  @click=${() => this.#store.composeSceneFromBoxes()}
                >
                  ${renderStudioIcon('wand', { slot: 'prefix' })}
                  Draft Scene from Boxes
                </en-button>
              </div>
            `
        }

        ${keyed(
          formRevision,
          html`
            <en-textarea
              id="field-high-level-description"
              name="high_level_description"
              label="Camera Framing &amp; Scene Narrative"
              required
              placeholder="Three-quarter angle 35mm documentary photograph of…"
              value=${draft.caption.highLevelDescription}
              description="Lock one physical 3D camera viewpoint, setting, primary subjects, exact hero prop counts, and action."
              @en-input=${(event: Event) =>
                observeLiveDraftInput(event, (val) =>
                  studioStore.setCaptionField('highLevelDescription', val),
                )}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) => studioStore.setCaptionField('highLevelDescription', val),
                )}
            ></en-textarea>
          `,
        )}

        <div class="field-row-2">
          ${keyed(
            formRevision,
            html`
              <en-select
                id="field-aspect-preset"
                name="aspect_preset"
                label="Frame Aspect"
                value=${draft.generation.aspectPreset}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => studioStore.setAspectPreset(val as AspectRatioPreset),
                  )}
              >
                ${ASPECT_RATIO_PRESETS.map(
                  (preset) => html`
                    <en-select-option value=${preset.preset}>${preset.label}</en-select-option>
                  `,
                )}
                <en-select-option value="custom">Custom (${draft.generation.width}×${draft.generation.height})</en-select-option>
              </en-select>

              <en-toggle-group
                id="field-scene-style-branch"
                joined
                size="small"
                label="Visual Style"
                .allowEmpty=${false}
                .items=${[{ value: 'photo', label: 'Photo' }, { value: 'art_style', label: 'Art' }]}
                .value=${[draft.caption.styleBranch]}
                @en-change=${(event: CustomEvent<{ readonly proposed?: readonly string[] }>) => {
                  const next = event.detail?.proposed?.[0];
                  if (next === 'photo' || next === 'art_style') {
                    studioStore.setStyleBranch(next);
                  }
                }}
              ></en-toggle-group>
            `,
          )}
        </div>

        ${(() => {
          const parsedSteps = Number.parseInt(draft.generation.steps, 10);
          const qualityPreset =
            parsedSteps === 8 ? '8' : parsedSteps === 12 ? '12' : parsedSteps === 24 ? '24' : '';
          const hasLockedComposition = draft.generation.seed.trim().length > 0;
          return html`
            ${keyed(
              `${formRevision}:${qualityPreset}`,
              html`
                <en-toggle-group
                  id="field-scene-quality-preset"
                  joined
                  size="small"
                  label="Image Quality"
                  .allowEmpty=${false}
                  .items=${[
                    { value: '8', label: 'Fast Draft' },
                    { value: '12', label: 'Balanced' },
                    { value: '24', label: 'High Detail' },
                  ]}
                  .value=${qualityPreset ? [qualityPreset] : []}
                  @en-change=${(event: CustomEvent<{ readonly proposed?: readonly string[] }>) => {
                    const next = event.detail?.proposed?.[0];
                    if (next) studioStore.setSteps(next);
                  }}
                ></en-toggle-group>
              `,
            )}

            ${keyed(
              `${formRevision}:${seedRevision}:${hasLockedComposition}`,
              html`
                <en-switch
                  id="field-scene-keep-composition"
                  size="small"
                  ?checked=${hasLockedComposition}
                  @en-change=${(event: Event) =>
                    observeAcceptedChange(
                      event,
                      (host: HTMLElement & { checked: boolean }) => host.checked,
                      (checked) => {
                        if (checked) {
                          const nextSeed =
                            draft.generation.seed.trim() ||
                            String(Math.floor(100000 + Math.random() * 900000));
                          studioStore.setSeed(nextSeed);
                        } else {
                          studioStore.setSeed('');
                        }
                      },
                    )}
                >
                  <span slot="label">Keep same composition</span>
                  <span slot="description">
                    ${
                      hasLockedComposition
                        ? `Keeping layout consistent (#${draft.generation.seed.trim()}). Adjust in Render → Advanced.`
                        : 'New variation each time you generate.'
                    }
                  </span>
                </en-switch>
              `,
            )}
          `;
        })()}
      </div>
    `;
  }

  #renderBackgroundPanel(draft: IdeogramFormDraft, formRevision: number) {
    const studioStore = this.#store.studioStore;
    const bg = draft.caption.background;

    const appendClause = (clause: string) => {
      if (bg.toLowerCase().includes(clause.toLowerCase())) return;
      const clean = bg.trim().replace(/\.$/, '');
      studioStore.setCaptionField('background', clean ? `${clean}, ${clause}.` : `${clause}.`);
    };

    return html`
      <div class="panel-stack" data-testid="jit-panel-background">
        <ideogram-coherency-panel
          .store=${this.#store}
          filter-location="background"
          compact
        ></ideogram-coherency-panel>

        ${keyed(
          formRevision,
          html`
            <en-textarea
              id="field-background"
              name="background"
              label="Background &amp; Spanning Surfaces"
              required
              placeholder="Base environment, walls, floors, sky, dividing planes, and ambient bokeh…"
              value=${draft.caption.background}
              description="Keep walls, wainscoting, floors, and sky unboxed here so adjacent furniture boxes do not bleed color into them."
              @en-input=${(event: Event) =>
                observeLiveDraftInput(event, (val) =>
                  studioStore.setCaptionField('background', val),
                )}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) => studioStore.setCaptionField('background', val),
                )}
            ></en-textarea>
          `,
        )}

        <div class="chip-strip">
          <en-button
            variant="secondary"
            size="small"
            @click=${() => appendClause('no cluttered text signs or stickers')}
          >
            + Artifact Hygiene Guard
          </en-button>
          <en-button
            variant="secondary"
            size="small"
            @click=${() => appendClause('softly melted into shallow out-of-focus bokeh')}
          >
            + Ambient Bokeh Blur
          </en-button>
        </div>
      </div>
    `;
  }

  #renderStylePanel(draft: IdeogramFormDraft, formRevision: number) {
    const studioStore = this.#store.studioStore;
    const snap = this.#store.snapshot.get();
    const isArt = draft.caption.styleBranch === 'art_style';

    return html`
      <div class="panel-stack" data-testid="jit-panel-style">
        <ideogram-coherency-panel
          .store=${this.#store}
          filter-location="style_*"
          compact
        ></ideogram-coherency-panel>

        <input type="hidden" name="style_enabled_present" value="1" />
        ${keyed(
          formRevision,
          html`
            <en-checkbox
              id="field-style-enabled"
              name="style_enabled"
              value="true"
              ?checked=${draft.caption.styleEnabled}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { checked: boolean }) => host.checked,
                  (checked) => studioStore.setStyleEnabled(checked),
                )}
            >
              <span slot="label">Include Style, Lighting &amp; Color Direction</span>
            </en-checkbox>
          `,
        )}

        ${
          draft.caption.styleEnabled
            ? html`
              ${keyed(
                formRevision,
                html`
                  <en-toggle-group
                    id="field-style-branch"
                    name="style_branch"
                    joined
                    size="small"
                    label="Visual Medium"
                    .allowEmpty=${false}
                    .items=${[
                      { value: 'photo', label: 'Photograph' },
                      { value: 'art_style', label: 'Art & Design' },
                    ]}
                    .value=${[draft.caption.styleBranch]}
                    @en-change=${(
                      event: CustomEvent<{ readonly proposed?: readonly string[] }>,
                    ) => {
                      const next = event.detail?.proposed?.[0];
                      if (next === 'photo' || next === 'art_style') {
                        studioStore.setStyleBranch(next);
                      }
                    }}
                  ></en-toggle-group>

                  <en-text-field
                    id="field-style-aesthetics"
                    name="style_aesthetics"
                    label="Aesthetics &amp; Mood"
                    autocomplete="off"
                    value=${draft.caption.aesthetics}
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        studioStore.setCaptionField('aesthetics', val),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => studioStore.setCaptionField('aesthetics', val),
                      )}
                  ></en-text-field>

                  <en-textarea
                    id="field-style-lighting"
                    name="style_lighting"
                    label="Lighting"
                    value=${draft.caption.lighting}
                    description="For dim or moody scenes, state clearly if you want to avoid bright studio fill."
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        studioStore.setCaptionField('lighting', val),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => studioStore.setCaptionField('lighting', val),
                      )}
                  ></en-textarea>
                `,
              )}

              ${
                isArt
                  ? keyed(
                      `art:${formRevision}`,
                      html`
                        <en-text-field
                          id="field-style-medium"
                          name="style_medium"
                          label="Medium"
                          autocomplete="off"
                          value=${draft.caption.medium}
                          @en-input=${(event: Event) =>
                            observeLiveDraftInput(event, (val) =>
                              studioStore.setCaptionField('medium', val),
                            )}
                          @en-change=${(event: Event) =>
                            observeAcceptedChange(
                              event,
                              (host: HTMLElement & { value: string }) => host.value,
                              (val) => studioStore.setCaptionField('medium', val),
                            )}
                        ></en-text-field>

                        <en-textarea
                          id="field-style-art-style"
                          name="style_art_style"
                          label="Art Style"
                          value=${draft.caption.artStyle}
                          @en-input=${(event: Event) =>
                            observeLiveDraftInput(event, (val) =>
                              studioStore.setCaptionField('artStyle', val),
                            )}
                          @en-change=${(event: Event) =>
                            observeAcceptedChange(
                              event,
                              (host: HTMLElement & { value: string }) => host.value,
                              (val) => studioStore.setCaptionField('artStyle', val),
                            )}
                        ></en-textarea>
                      `,
                    )
                  : keyed(
                      `photo:${formRevision}`,
                      html`
                        <en-textarea
                          id="field-style-photo"
                          name="style_photo"
                          label="Camera, Lens &amp; Film Look"
                          value=${draft.caption.photo}
                          @en-input=${(event: Event) =>
                            observeLiveDraftInput(event, (val) =>
                              studioStore.setCaptionField('photo', val),
                            )}
                          @en-change=${(event: Event) =>
                            observeAcceptedChange(
                              event,
                              (host: HTMLElement & { value: string }) => host.value,
                              (val) => studioStore.setCaptionField('photo', val),
                            )}
                        ></en-textarea>

                        <en-text-field
                          id="field-style-medium"
                          name="style_medium"
                          label="Medium"
                          autocomplete="off"
                          value=${draft.caption.medium}
                          @en-input=${(event: Event) =>
                            observeLiveDraftInput(event, (val) =>
                              studioStore.setCaptionField('medium', val),
                            )}
                          @en-change=${(event: Event) =>
                            observeAcceptedChange(
                              event,
                              (host: HTMLElement & { value: string }) => host.value,
                              (val) => studioStore.setCaptionField('medium', val),
                            )}
                        ></en-text-field>
                      `,
                    )
              }

              ${
                snap.deconstruction.hasPlaceholderImage
                  ? html`
                    <div class="gpu-tools-box">
                      <p class="gpu-tools-heading">Live Canvas Preview Effects</p>
                      <en-switch
                        ?checked=${snap.showColorGradePreview}
                        @en-change=${(event: Event) =>
                          observeAcceptedChange(
                            event,
                            (host: HTMLElement & { checked: boolean }) => host.checked,
                            (checked) => this.#store.setShowColorGradePreview(checked),
                          )}
                      >
                        <span slot="label">Preview Lighting &amp; Color Tone</span>
                      </en-switch>
                      <en-switch
                        ?checked=${snap.showBokehPreview}
                        @en-change=${(event: Event) =>
                          observeAcceptedChange(
                            event,
                            (host: HTMLElement & { checked: boolean }) => host.checked,
                            (checked) => this.#store.setShowBokehPreview(checked),
                          )}
                      >
                        <span slot="label">Preview Background Blur (Depth of Field)</span>
                      </en-switch>
                    </div>
                  `
                  : nothing
              }

              <ideogram-palette-extractor
                .sources=${[
                  ...snap.referenceAssets.map(
                    (a): PaletteExtractorSource => ({
                      id: a.id,
                      label: a.label,
                      imageUrl: a.imageUrl,
                      extractedPalette: a.extractedPalette,
                    }),
                  ),
                  ...snap.storedGenerations
                    .filter((g) => Boolean(g.imageDataUrl || g.introspection.imageUrl))
                    .slice(0, 12)
                    .map(
                      (g): PaletteExtractorSource => ({
                        id: `gen-${g.id}`,
                        label: `Generation: ${g.provenance?.artboardTitle || g.introspection.imageId.slice(0, 8)}`,
                        imageUrl: g.imageDataUrl || g.introspection.imageUrl,
                        extractedPalette: g.provenance?.colorsUsed ?? [],
                      }),
                    ),
                ]}
                .selectedSourceId=${snap.selectedReferenceId}
                ?allow-attach-as-style-ref=${true}
                @ideogram-palette-apply=${this.#handlePaletteApply}
              ></ideogram-palette-extractor>

              ${
                draft.caption.colorPalette.length > 0
                  ? html`
                    <ideogram-color-strip
                      size="medium"
                      removable
                      label="Scene color palette (click to copy, Shift+Click to remove)"
                      .colors=${draft.caption.colorPalette}
                      @color-strip-remove=${(e: CustomEvent<{ readonly index: number }>) =>
                        studioStore.removeStyleColor(e.detail.index)}
                    ></ideogram-color-strip>
                  `
                  : nothing
              }

              ${renderPaletteControls({
                idPrefix: 'field-style-palette',
                fieldNamePrefix: 'style_color_palette',
                legend: 'Scene Color Palette (up to 16 colors)',
                description:
                  'Guide shadows, midtones, light sources, and accent colors across the image.',
                colors: draft.caption.colorPalette,
                maxColors: 16,
                onColorChange: (idx, hex) => studioStore.setStyleColor(idx, hex),
                onAddColor: () => studioStore.addStyleColor(),
                onRemoveColor: (idx) => studioStore.removeStyleColor(idx),
              })}
            `
            : nothing
        }
      </div>
    `;
  }

  #renderElementPanel(
    element: ElementFormDraft,
    index: number,
    totalCount: number,
    formRevision: number,
  ) {
    const studioStore = this.#store.studioStore;
    const snap = this.#store.snapshot.get();
    const baseId = `field-element-${index}`;
    const formPrefix = `elements[${index}]`;
    const isText = element.type === 'text';
    const bbox = parseElementBBox(element);

    return html`
      <div class="panel-stack" data-testid="jit-panel-element">
        <ideogram-coherency-panel
          .store=${this.#store}
          filter-location=${`element:${element.id}`}
          compact
        ></ideogram-coherency-panel>

        <div class="element-toolbar" role="toolbar" aria-label="Selected element actions">
          <div class="element-toolbar-group">
            <en-button
              id=${`${baseId}-hero-first`}
              variant="secondary"
              size="small"
              ?disabled=${index === 0}
              @click=${() => this.#store.promoteElementToHero(element.id)}
            >
              ${index === 0 ? '#1 Hero' : 'Make #1 Hero'}
            </en-button>
            <en-button
              id=${`${baseId}-move-up`}
              variant="ghost"
              size="small"
              ?disabled=${index === 0}
              @click=${() => studioStore.moveElement(index, -1)}
            >
              ↑
            </en-button>
            <en-button
              id=${`${baseId}-move-down`}
              variant="ghost"
              size="small"
              ?disabled=${index === totalCount - 1}
              @click=${() => studioStore.moveElement(index, 1)}
            >
              ↓
            </en-button>
          </div>
          <div class="element-toolbar-group">
            <en-button
              id=${`${baseId}-duplicate`}
              variant="secondary"
              size="small"
              @click=${() => this.#store.duplicateElement(element.id)}
            >
              Duplicate
            </en-button>
            <en-button
              id=${`${baseId}-remove`}
              variant="ghost"
              size="small"
              ?disabled=${totalCount <= 1}
              @click=${() => this.#store.removeElementWithTracking(element.id)}
            >
              <en-icon slot="prefix" name="close" size="inherit"></en-icon>
              <span slot="label">Delete</span>
            </en-button>
          </div>
        </div>

        ${keyed(
          `${element.id}:kind:${formRevision}`,
          html`
            <en-segmented-control
              id=${`${baseId}-type`}
              name=${`${formPrefix}.type`}
              label="Element Type"
              value=${element.type}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) =>
                    studioStore.updateElement(index, {
                      type: val === 'text' ? 'text' : 'obj',
                    }),
                )}
            >
              <en-segmented-item value="obj">Object</en-segmented-item>
              <en-segmented-item value="text">Text</en-segmented-item>
            </en-segmented-control>
          `,
        )}

        ${
          isText
            ? html`
              ${keyed(
                `${element.id}:text:${formRevision}`,
                html`
                  <en-text-field
                    id=${`${baseId}-text`}
                    name=${`${formPrefix}.text`}
                    label="Exact Text to Render"
                    required
                    autocomplete="off"
                    value=${element.text}
                    description="Exact characters shown inside this box."
                    @en-input=${(event: Event) =>
                      observeLiveDraftInput(event, (val) =>
                        studioStore.updateElement(index, { text: val }),
                      )}
                    @en-change=${(event: Event) =>
                      observeAcceptedChange(
                        event,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => studioStore.updateElement(index, { text: val }),
                      )}
                  ></en-text-field>
                `,
              )}

              <ideogram-typography-controls
                .element=${element}
                .syncStatus=${snap.typographySyncStatus}
                .formRevision=${formRevision}
                .showTextPreview=${snap.showTextPreview}
                .hasRenderedImage=${snap.deconstruction.placeholderVisible}
              ></ideogram-typography-controls>
            `
            : nothing
        }

        ${keyed(
          `${element.id}:desc:${formRevision}`,
          html`
            <en-textarea
              id=${`${baseId}-desc`}
              name=${`${formPrefix}.desc`}
              label="Appearance, Material &amp; Pose"
              required
              value=${element.desc}
              description="Give each important countable item its own box so counts and placement stay accurate."
              @en-input=${(event: Event) =>
                observeLiveDraftInput(event, (val) =>
                  studioStore.updateElement(index, { desc: val }),
                )}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) => studioStore.updateElement(index, { desc: val }),
                )}
            ></en-textarea>
          `,
        )}

        <input type="hidden" name=${`${formPrefix}.bbox_present`} value="1" />
        ${keyed(
          `${element.id}:bbox-toggle:${formRevision}`,
          html`
            <en-checkbox
              id=${`${baseId}-bbox-enabled`}
              name=${`${formPrefix}.bbox_enabled`}
              value="true"
              ?checked=${element.bboxEnabled}
              @en-change=${(event: Event) =>
                observeAcceptedChange(
                  event,
                  (host: HTMLElement & { checked: boolean }) => host.checked,
                  (checked) => studioStore.updateElement(index, { bboxEnabled: checked }),
                )}
            >
              <span slot="label">Pin Position &amp; Size on Canvas</span>
            </en-checkbox>
          `,
        )}

        <div
          class="chip-strip"
          role="group"
          aria-label="Quick placement zones"
          data-testid="element-spatial-presets"
        >
          ${CANVAS_BBOX_PLACEMENT_PRESETS.map(
            (preset) => html`
              <en-button
                id=${`${baseId}-place-${preset.id}`}
                variant="secondary"
                size="small"
                @click=${() => this.#store.applyElementSpatialPreset(element.id, preset.id)}
              >
                ${preset.label}
              </en-button>
            `,
          )}
        </div>

        ${
          element.bboxEnabled
            ? html`
              <div class="bbox-compact-grid" role="group" aria-label="Canvas box edges (0 to 1000)">
                <en-number-field
                  id=${`${baseId}-bbox-ymin`}
                  name=${`${formPrefix}.y_min`}
                  label="Top"
                  min="0"
                  max="999"
                  step="5"
                  required
                  value=${element.yMin}
                  decrement-label="Move top edge up"
                  increment-label="Move top edge down"
                  @en-input=${(event: Event) =>
                    observeLiveDraftInput(event, (val) =>
                      studioStore.updateElement(index, { yMin: val }),
                    )}
                  @en-change=${(event: Event) =>
                    observeAcceptedChange(
                      event,
                      (host: HTMLElement & { value: string }) => host.value,
                      (val) => studioStore.updateElement(index, { yMin: val }),
                    )}
                ></en-number-field>

                <en-number-field
                  id=${`${baseId}-bbox-xmin`}
                  name=${`${formPrefix}.x_min`}
                  label="Left"
                  min="0"
                  max="999"
                  step="5"
                  required
                  value=${element.xMin}
                  decrement-label="Move left edge left"
                  increment-label="Move left edge right"
                  @en-input=${(event: Event) =>
                    observeLiveDraftInput(event, (val) =>
                      studioStore.updateElement(index, { xMin: val }),
                    )}
                  @en-change=${(event: Event) =>
                    observeAcceptedChange(
                      event,
                      (host: HTMLElement & { value: string }) => host.value,
                      (val) => studioStore.updateElement(index, { xMin: val }),
                    )}
                ></en-number-field>

                <en-number-field
                  id=${`${baseId}-bbox-ymax`}
                  name=${`${formPrefix}.y_max`}
                  label="Bottom"
                  min="1"
                  max="1000"
                  step="5"
                  required
                  value=${element.yMax}
                  decrement-label="Move bottom edge up"
                  increment-label="Move bottom edge down"
                  @en-input=${(event: Event) =>
                    observeLiveDraftInput(event, (val) =>
                      studioStore.updateElement(index, { yMax: val }),
                    )}
                  @en-change=${(event: Event) =>
                    observeAcceptedChange(
                      event,
                      (host: HTMLElement & { value: string }) => host.value,
                      (val) => studioStore.updateElement(index, { yMax: val }),
                    )}
                ></en-number-field>

                <en-number-field
                  id=${`${baseId}-bbox-xmax`}
                  name=${`${formPrefix}.x_max`}
                  label="Right"
                  min="1"
                  max="1000"
                  step="5"
                  required
                  value=${element.xMax}
                  decrement-label="Move right edge left"
                  increment-label="Move right edge right"
                  @en-input=${(event: Event) =>
                    observeLiveDraftInput(event, (val) =>
                      studioStore.updateElement(index, { xMax: val }),
                    )}
                  @en-change=${(event: Event) =>
                    observeAcceptedChange(
                      event,
                      (host: HTMLElement & { value: string }) => host.value,
                      (val) => studioStore.updateElement(index, { xMax: val }),
                    )}
                ></en-number-field>
              </div>
            `
            : nothing
        }

        ${
          snap.deconstruction.placeholderVisible
            ? html`
              <div class="gpu-tools-box" data-testid="element-gpu-deconstruct-controls">
                <p class="gpu-tools-heading">Moved Region Preview</p>
                <en-slider
                  id="ghost-opacity-range"
                  label="Moved Preview Opacity"
                  min="25"
                  max="100"
                  step="1"
                  show-value
                  .value=${Math.round(snap.ghostOpacity * 100)}
                  value-text=${`${Math.round(snap.ghostOpacity * 100)}%`}
                  @en-change=${(event: Event) =>
                    observeAcceptedChange(
                      event,
                      (host: HTMLElement & { value: number }) => host.value,
                      (val) => this.#store.setGhostOpacity(Number(val) / 100),
                    )}
                ></en-slider>
                <en-slider
                  id="ghost-feather-range"
                  label="Edge Softness"
                  min="2"
                  max="38"
                  step="1"
                  show-value
                  .value=${Math.round(snap.featherRadius * 100)}
                  value-text=${`${Math.round(snap.featherRadius * 100)}%`}
                  @en-change=${(event: Event) =>
                    observeAcceptedChange(
                      event,
                      (host: HTMLElement & { value: number }) => host.value,
                      (val) => this.#store.setFeatherRadius(Number(val) / 100),
                    )}
                ></en-slider>
                ${
                  bbox
                    ? html`
                      <en-button
                        id="sample-element-region-button"
                        variant="secondary"
                        size="small"
                        @click=${() =>
                          this.dispatchEvent(
                            new CustomEvent<SampleRegionRequestDetail>('ideogram-sample-region', {
                              bubbles: true,
                              composed: true,
                              detail: { target: 'element', elementIndex: index },
                            }),
                          )}
                      >
                        Sample Region Colors into Element Palette
                      </en-button>
                    `
                    : nothing
                }
              </div>
            `
            : nothing
        }

        ${renderPaletteControls({
          idPrefix: `${baseId}-palette`,
          fieldNamePrefix: `${formPrefix}.color_palette`,
          legend: 'Element Colors (up to 5)',
          description: 'Changing colors previews the tint directly on the canvas.',
          colors: element.colorPalette,
          maxColors: 5,
          onColorChange: (cIdx, hex) => studioStore.setElementColor(index, cIdx, hex),
          onAddColor: () => studioStore.addElementColor(index),
          onRemoveColor: (cIdx) => studioStore.removeElementColor(index, cIdx),
        })}
      </div>
    `;
  }

  #renderEnvelopePanel(draft: IdeogramFormDraft, formRevision: number, seedRevision: number) {
    const studioStore = this.#store.studioStore;
    const { modelsStatus } = studioStore.snapshot.get();

    return html`
      <div class="panel-stack" data-testid="jit-panel-envelope">
        <ideogram-coherency-panel
          .store=${this.#store}
          filter-location="instruction_caption"
          compact
        ></ideogram-coherency-panel>

        ${renderGenerationSection(
          draft,
          modelsStatus,
          formRevision,
          seedRevision,
          {
            onOperationChange: (op) => studioStore.setOperation(op),
            onModelChange: (m) => studioStore.setModel(m),
            onAspectPresetChange: (p) => studioStore.setAspectPreset(p),
            onDimensionsChange: (w, h) => studioStore.setDimensions(w, h),
            onStepsChange: (s) => studioStore.setSteps(s),
            onSeedChange: (s) => studioStore.setSeed(s),
            onMagicPromptChange: (en) => studioStore.setMagicPrompt(en),
            onExtendedFieldChange: (f, v) => studioStore.setExtendedApiField(f, v),
          },
          { bare: true },
        )}

        ${
          draft.operation === 'edit'
            ? html`
              <div class="element-toolbar" role="group" aria-label="Apply canvas edits to instructions">
                <span style="font-size:0.75rem;font-weight:650;color:var(--en-color-text-muted, CanvasText);">
                  Canvas Changes
                </span>
                <en-button
                  id="envelope-sync-edits-button"
                  variant="primary"
                  size="small"
                  @click=${() =>
                    this.#store.syncSpatialEditsToInstructionCaption({ switchToEdit: false })}
                >
                  ${renderStudioIcon('wand', { slot: 'prefix' })}
                  Apply Canvas Changes to Instructions
                </en-button>
              </div>
              ${renderInstructionCaptionSection(
                draft,
                formRevision,
                {
                  onHighLevelInstructionChange: (val) => studioStore.setHighLevelInstruction(val),
                  onAddInstructionEntry: (key, def) => studioStore.addInstructionEntry(key, def),
                  onUpdateInstructionEntry: (key, idx, patch) =>
                    studioStore.updateInstructionEntry(key, idx, patch),
                  onRemoveInstructionEntry: (key, idx) =>
                    studioStore.removeInstructionEntry(key, idx),
                  onFilesChange: (slot, files) => studioStore.setAttachmentFiles(slot, files),
                  onMaskFileChange: (file) => studioStore.setMaskFile(file),
                },
                { bare: true },
              )}
            `
            : nothing
        }
      </div>
    `;
  }

  #renderJsonPanel() {
    const snap = this.#store.snapshot.get();
    const { studio, deconstruction, placeholderFrames, placeholderOverride } = snap;
    const { validation, latestResult, lastCompiledEnvelope, runState } = studio;
    const activePrompt = validation.prettyPrompt;
    const promptUri = `data:application/json;charset=utf-8,${encodeURIComponent(`${activePrompt}\n`)}`;
    const compiledPayloadJson = lastCompiledEnvelope
      ? `${JSON.stringify(lastCompiledEnvelope, null, 2)}\n`
      : '';
    const compiledEnvelopeUri = lastCompiledEnvelope
      ? `data:application/json;charset=utf-8,${encodeURIComponent(compiledPayloadJson)}`
      : '';
    const compiledAttachmentCount = lastCompiledEnvelope
      ? lastCompiledEnvelope.attachments.referenceImages.length +
        (lastCompiledEnvelope.attachments.maskImage ? 1 : 0) +
        lastCompiledEnvelope.attachments.styleReferenceImages.length +
        lastCompiledEnvelope.attachments.characterReferenceImages.length
      : 0;
    const compiledMatchesLive =
      lastCompiledEnvelope !== null &&
      lastCompiledEnvelope.compactPrompt === validation.compactPrompt &&
      lastCompiledEnvelope.operation === studio.draft.operation;

    return html`
      <div class="panel-stack" data-testid="jit-panel-json">
        ${
          runState.phase === 'failed' && runState.errorMessage
            ? html`
              <en-alert variant="danger" announcement="assertive" data-testid="jit-run-error-alert">
                ${runState.errorMessage}
              </en-alert>
            `
            : nothing
        }

        ${
          lastCompiledEnvelope
            ? html`
              <div
                class="compiled-card"
                data-testid="compiled-envelope-card"
                role="status"
                aria-live="polite"
              >
                <div class="similarity-top">
                  <span>
                    Prepared ${lastCompiledEnvelope.operation.toUpperCase()} Request
                  </span>
                  <en-badge variant=${compiledMatchesLive ? 'success' : 'warning'}>
                    ${compiledMatchesLive ? 'Export only' : 'Edited since prepared'}
                  </en-badge>
                </div>
                <p class="compiled-meta">
                  Your prompt (${lastCompiledEnvelope.stats.compactChars.toLocaleString('en-US')}
                  chars, ${compiledAttachmentCount} attached image${compiledAttachmentCount === 1 ? '' : 's'})
                  is ready to export. Connect an Ideogram account key in settings to run
                  <strong>${lastCompiledEnvelope.operation}</strong> directly, or copy/download the request below.
                </p>
                ${
                  lastCompiledEnvelope.hasSyntheticAttachments
                    ? html`
                      <p class="compiled-warn" data-testid="compiled-synthetic-warning">
                        One or more attached images could not be fetched as binary files and used placeholder metadata.
                        Re-upload the original PNG/JPG via References &amp; Generations to include full image bytes.
                      </p>
                    `
                    : nothing
                }
                <div class="artifact-row">
                  <en-button
                    id="copy-compiled-envelope-button"
                    variant="primary"
                    size="small"
                    @click=${async () => {
                      if (typeof navigator !== 'undefined' && navigator.clipboard) {
                        await navigator.clipboard.writeText(compiledPayloadJson);
                        this.copiedEnvelope = true;
                        setTimeout(() => {
                          this.copiedEnvelope = false;
                        }, 1600);
                      }
                    }}
                  >
                    ${this.copiedEnvelope ? 'Copied Request' : 'Copy Request JSON'}
                  </en-button>
                  <en-link
                    href=${compiledEnvelopeUri}
                    download=${`ideogram-${lastCompiledEnvelope.operation}.request.json`}
                  >
                    Download Request
                  </en-link>
                  <en-button
                    id="compiled-switch-to-create-button"
                    variant="secondary"
                    size="small"
                    @click=${() => {
                      this.#store.studioStore.setOperation('generate');
                      this.#store.studioStore.clearCompiledEnvelope();
                    }}
                  >
                    Switch to Create
                  </en-button>
                </div>
              </div>
            `
            : nothing
        }

        <ideogram-budget-meter
          .compactChars=${validation.stats.compactChars}
          .estimatedTokens=${validation.stats.estimatedTokens}
          .safeCharLimit=${validation.stats.safeCharLimit}
          .tokenLimit=${validation.stats.tokenLimit}
          .elementsCount=${validation.stats.elements}
          ?valid=${validation.valid}
          .errorCount=${validation.errors.length}
        ></ideogram-budget-meter>

        <div
          class="similarity-top"
          style="padding:0.35rem 0.55rem;border-radius:6px;border:1px solid var(--en-color-line, oklch(0.5 0 0 / 0.16));background:var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));font-size:0.75rem;"
          data-testid="canvas-server-validation-badge"
        >
          <span>Server Validation (Background)</span>
          <en-badge
            variant=${
              snap.serverValidation.phase === 'valid'
                ? 'success'
                : snap.serverValidation.phase === 'invalid'
                  ? 'danger'
                  : snap.serverValidation.phase === 'validating'
                    ? 'accent'
                    : 'neutral'
            }
          >
            ${
              snap.serverValidation.phase === 'valid'
                ? 'Verified'
                : snap.serverValidation.phase === 'invalid'
                  ? `${snap.serverValidation.errorCount} issue${snap.serverValidation.errorCount === 1 ? '' : 's'}`
                  : snap.serverValidation.phase === 'validating'
                    ? 'Checking…'
                    : snap.serverValidation.phase === 'offline'
                      ? 'Offline'
                      : 'Pending'
            }
          </en-badge>
        </div>

        ${
          deconstruction.similarity
            ? html`
              <div class="similarity-card" data-testid="systemone-similarity-card">
                <div class="similarity-top">
                  <span>Canvas Reference Match</span>
                  <en-badge
                    variant=${deconstruction.similarity.keepPlaceholder ? 'success' : 'warning'}
                  >
                    ${Math.round(deconstruction.similarity.sameSceneProbability * 100)}% Same Scene
                  </en-badge>
                </div>
                <div>
                  ${
                    deconstruction.similarity.keepPlaceholder
                      ? 'Your edits still match this image, so it stays visible behind the canvas as a live preview.'
                      : 'Your prompt describes a different scene, so the previous image is hidden by default.'
                  }
                </div>
                <div class="artifact-row">
                  <en-button
                    variant=${placeholderOverride === 'auto' ? 'primary' : 'secondary'}
                    size="small"
                    @click=${() => this.#store.setPlaceholderOverride('auto')}
                  >
                    Auto-Match
                  </en-button>
                  <en-button
                    variant=${placeholderOverride === 'force-show' ? 'primary' : 'secondary'}
                    size="small"
                    @click=${() => this.#store.setPlaceholderOverride('force-show')}
                  >
                    Keep Visible
                  </en-button>
                  <en-button
                    variant=${placeholderOverride === 'force-hide' ? 'primary' : 'secondary'}
                    size="small"
                    @click=${() => this.#store.setPlaceholderOverride('force-hide')}
                  >
                    Hide Image
                  </en-button>
                </div>
              </div>
            `
            : nothing
        }

        ${
          placeholderFrames.length > 1
            ? html`
              <en-select
                id="field-placeholder-history"
                label="Background Canvas Image"
                value=${snap.activeFrameId ?? placeholderFrames[0]?.id ?? ''}
                @en-change=${(event: Event) =>
                  observeAcceptedChange(
                    event,
                    (host: HTMLElement & { value: string }) => host.value,
                    (val) => this.#store.setActivePlaceholderFrame(val),
                  )}
              >
                ${placeholderFrames.map(
                  (f) => html`<en-select-option value=${f.id}>${f.label}</en-select-option>`,
                )}
              </en-select>
            `
            : nothing
        }

        ${
          latestResult
            ? html`
              <div class="similarity-card" data-testid="introspection-package">
                <div class="similarity-top">
                  <span>Latest Render · ${latestResult.imageId}</span>
                  <en-badge variant="success">Seed ${latestResult.seed ?? 'Random'}</en-badge>
                </div>
                <div class="artifact-row">
                  <en-link
                    href=${latestResult.imageUrl}
                    download=${`ideogram-${latestResult.imageId}.png`}
                  >
                    Download PNG
                  </en-link>
                  <en-link
                    href=${promptUri}
                    download=${latestResult.promptDownloadFilename}
                  >
                    Download .prompt.json
                  </en-link>
                  ${
                    latestResult.seed !== null
                      ? html`
                        <en-button
                          id="lock-seed-button"
                          variant="secondary"
                          size="small"
                          @click=${() =>
                            this.#store.studioStore.setSeed(String(latestResult.seed), true)}
                        >
                          Keep This Composition
                        </en-button>
                      `
                      : nothing
                  }
                </div>
              </div>
            `
            : nothing
        }

        <ideogram-coherency-panel .store=${this.#store}></ideogram-coherency-panel>

        <div class="artifact-row">
          <en-button
            id="copy-json-button"
            variant="secondary"
            size="small"
            @click=${async () => {
              if (typeof navigator !== 'undefined' && navigator.clipboard) {
                await navigator.clipboard.writeText(activePrompt);
                this.copiedJson = true;
                setTimeout(() => {
                  this.copiedJson = false;
                }, 1600);
              }
            }}
          >
            ${this.copiedJson ? 'Copied JSON' : 'Copy JSON'}
          </en-button>
          <en-link href=${promptUri} download="ideogram-caption.prompt.json">
            Save .prompt.json
          </en-link>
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

        ${
          this.editingRawJson
            ? html`
              <div class="panel-stack">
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
                <en-button
                  id="apply-raw-json-button"
                  variant="primary"
                  size="small"
                  @click=${() => {
                    const synthetic = new FormData();
                    const g = studio.draft.generation;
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
                      this.#store.studioStore.replaceDraft(
                        hydrated.draft,
                        'Hydrated canvas from edited JSON caption.',
                      );
                      this.editingRawJson = false;
                      this.rawJsonError = null;
                    } catch (err) {
                      this.rawJsonError =
                        err instanceof Error ? err.message : 'Invalid JSON syntax.';
                    }
                  }}
                >
                  Apply JSON to Canvas
                </en-button>
              </div>
            `
            : html`
              <pre
                class="json-pre"
                tabindex="0"
                role="region"
                aria-label="Pretty-printed JSON prompt"
                data-testid="pretty-json-output"
              ><code translate="no">${activePrompt}</code></pre>
            `
        }
      </div>
    `;
  }

  protected override render() {
    if (!this.#store) return nothing;
    const snap = this.#store.snapshot.get();
    const {
      studio,
      selection,
      inspectorTab,
      selectedElement,
      selectedElementIndex,
      inspectorDock,
    } = snap;
    const { draft, validation, formRevision, seedRevision } = studio;
    const header = this.#describeHeader(
      inspectorTab,
      selection,
      selectedElement,
      selectedElementIndex,
    );
    const opSpec = IDEOGRAM_OPERATIONS.find((op) => op.id === draft.operation);

    return html`
      <form
        id="ideogram-canvas-form"
        class="jit-form"
        method="post"
        action="/api/generate"
        enctype="multipart/form-data"
        novalidate
        aria-label="Ideogram canvas structured generation form"
        @submit=${this.#handleFormSubmit}
      >
        ${this.#renderHiddenOffpanelInputs(draft, selection, inspectorTab, selectedElementIndex)}

        <div class="jit-tab-bar">
          <en-tabs
            class="jit-tabs-toolbar"
            label="Inspector views"
            value=${inspectorTab}
            @en-change=${(e: CustomEvent<{ readonly proposed?: string }>) => {
              const next = e.detail?.proposed;
              if (next === 'design' || next === 'envelope' || next === 'json') {
                this.#store.setInspectorTab(next);
              }
            }}
          >
            <en-tab slot="tab" id="inspector-tab-design" value="design">Design</en-tab>
            <en-tab slot="tab" id="layer-btn-envelope" value="envelope">Render</en-tab>
            <en-tab slot="tab" id="layer-btn-json" value="json">JSON</en-tab>
          </en-tabs>

          <div class="jit-header-actions">
            <en-button
              id="inspector-dock-toggle-button"
              variant="ghost"
              size="small"
              icon-only
              @click=${() => {
                this.dispatchEvent(
                  new CustomEvent('ideogram-inspector-dock-toggle', {
                    bubbles: true,
                    composed: true,
                  }),
                );
              }}
            >
              ${renderStudioIcon(inspectorDock === 'bottom' ? 'dock-right' : 'dock-bottom', {
                slot: 'prefix',
              })}
              <span slot="label">
                ${inspectorDock === 'bottom' ? 'Dock inspector right' : 'Dock inspector bottom'}
              </span>
            </en-button>
            <en-tooltip for="inspector-dock-toggle-button" inline="end" block="end">
              <span slot="content">
                ${inspectorDock === 'bottom' ? 'Dock Inspector Right' : 'Dock Inspector Bottom'}
              </span>
            </en-tooltip>

            <en-button
              id="collapse-inspector-button"
              variant="ghost"
              size="small"
              icon-only
              @click=${() => {
                this.dispatchEvent(
                  new CustomEvent('ideogram-inspector-collapse', {
                    bubbles: true,
                    composed: true,
                  }),
                );
              }}
            >
              <en-icon
                slot="prefix"
                name=${inspectorDock === 'bottom' ? 'chevron-down' : 'chevron-right'}
                size="inherit"
              ></en-icon>
              <span slot="label">Collapse inspector panel</span>
            </en-button>
            <en-tooltip for="collapse-inspector-button" inline="end" block="end">
              <span slot="content">Collapse Inspector (\\)</span>
            </en-tooltip>
          </div>
        </div>

        <div class="jit-header">
          <div class="jit-title-group">
            <h2 class="jit-title">${header.title}</h2>
            <p class="jit-subtitle">${header.subtitle}</p>
          </div>
        </div>

        <div class="jit-scroll-body" data-testid="jit-scroll-body">
          <ideogram-validation-panel
            summary-id="canvas-validation-summary"
            heading="Resolve Prompt Issues Before Generating"
            .errors=${studio.showValidationSummary ? validation.errors : []}
            .resolving=${this.resolvingIssues}
            .resolvingPath=${this.resolvingIssuePath}
            .errorNote=${this.resolveErrorNote}
            @ideogram-validation-focus=${this.#handleValidationFocus}
            @ideogram-validation-resolve=${this.#handleValidationResolve}
          ></ideogram-validation-panel>

          ${
            inspectorTab === 'envelope'
              ? this.#renderEnvelopePanel(draft, formRevision, seedRevision)
              : inspectorTab === 'json'
                ? this.#renderJsonPanel()
                : selection.kind === 'background'
                  ? this.#renderBackgroundPanel(draft, formRevision)
                  : selection.kind === 'style'
                    ? this.#renderStylePanel(draft, formRevision)
                    : selection.kind === 'element' && selectedElement
                      ? this.#renderElementPanel(
                          selectedElement,
                          selectedElementIndex,
                          draft.caption.elements.length,
                          formRevision,
                        )
                      : this.#renderScenePanel(draft, formRevision, seedRevision)
          }

          ${
            opSpec?.acceptsFiles
              ? html`
                <div ?hidden=${inspectorTab !== 'envelope'}>
                  ${renderMediaAttachmentsSection(
                    draft,
                    {
                      onHighLevelInstructionChange: (v) =>
                        this.#store.studioStore.setHighLevelInstruction(v),
                      onAddInstructionEntry: (k, d) =>
                        this.#store.studioStore.addInstructionEntry(k, d),
                      onUpdateInstructionEntry: (k, i, p) =>
                        this.#store.studioStore.updateInstructionEntry(k, i, p),
                      onRemoveInstructionEntry: (k, i) =>
                        this.#store.studioStore.removeInstructionEntry(k, i),
                      onFilesChange: (slot, files) =>
                        this.#store.studioStore.setAttachmentFiles(slot, files),
                      onRawFilesChange: (slot, files) =>
                        this.dispatchEvent(
                          new CustomEvent('ideogram-attachment-files-selected', {
                            bubbles: true,
                            composed: true,
                            detail: { slot, files },
                          }),
                        ),
                      onMaskFileChange: (file) => this.#store.studioStore.setMaskFile(file),
                    },
                    { bare: true },
                  )}
                </div>
              `
              : nothing
          }
        </div>
      </form>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-jit-inspector': IdeogramJitInspector;
  }
}
