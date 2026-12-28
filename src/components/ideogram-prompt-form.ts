import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import {
  DEFAULT_IDEOGRAM_OPERATION,
  IDEOGRAM_OPERATIONS,
  type IdeogramElementType,
  type IdeogramFormDraft,
} from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import type {
  MagicElementResult,
  PromptExpansionResult,
  PromptNormalizationResult,
  TypographyPromptSyncResult,
  ValidationIssueResolutionResult,
} from '../server/ollama-client.js';
import type { TypographySyncStatus } from '../state/ideogram-canvas-store.js';
import { IdeogramStudioStore } from '../state/ideogram-store.js';
import {
  analyzePromptCoherency,
  buildRemovedElementRecord,
  type CoherencyTargetLocation,
  createLedgerFromDraft,
  formatLocationName,
  type PromptCoherencyAdvisory,
  type PromptMutationLedger,
} from '../state/prompt-coherency.js';
import {
  computeTypographyBBoxUpdate,
  resolveElementTypography,
} from '../state/typography-helpers.js';
import { observeLiveDraftInput } from './change-events.js';
import type { PaletteExtractorApplyDetail } from './ideogram-palette-extractor.js';
import type {
  TypographyChangeEventDetail,
  TypographyResyncEventDetail,
} from './ideogram-typography-controls.js';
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
    expandPromptText: { state: true },
    expandingPrompt: { state: true },
    expandPromptError: { state: true },
    magicIdeaText: { state: true },
    magicElementBusy: { state: true },
    typographySyncStatus: { state: true },
    coherencyLedger: { state: true },
    normalizingCoherency: { state: true },
    proactiveBusy: { state: true },
    pendingProposal: { state: true },
    previousNormalizedDraft: { state: true },
    coherencyStatusNote: { state: true },
  };

  static override styles = css`
    :host {
      display: block;
      min-inline-size: 0;
      font-family: var(--en-font-ui-family, system-ui, -apple-system, sans-serif);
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
      border-radius: calc(var(--en-radius-container, 12px) - 4px);
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      font-variant-numeric: tabular-nums;
    }

    .palette-fieldset {
      margin: 0;
      padding: 0.875rem;
      border-radius: calc(var(--en-radius-container, 12px) - 4px);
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
      border-radius: calc(var(--en-radius-container, 12px) - 6px);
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
      border-radius: calc(var(--en-radius-container, 12px) - 2px);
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
      font-family: var(--en-font-code-family, ui-monospace, SFMono-Regular, Menlo, monospace);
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
      border-radius: var(--en-radius-container, 12px);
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
      font-family: var(--en-font-code-family, ui-monospace, SFMono-Regular, Menlo, monospace);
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
  #typoSyncTimer?: ReturnType<typeof setTimeout>;
  #typoSyncAbort?: AbortController;
  #proactiveTimer?: ReturnType<typeof setTimeout>;
  #proactiveAbort?: AbortController;
  #lastProactiveSignature = '';
  declare resolvingIssues: boolean;
  declare resolvingIssuePath: string | null;
  declare resolveErrorNote: string | null;
  declare expandPromptText: string;
  declare expandingPrompt: boolean;
  declare expandPromptError: string | null;
  declare magicIdeaText: string;
  declare magicElementBusy: boolean;
  declare typographySyncStatus: TypographySyncStatus | null;
  declare coherencyLedger: PromptMutationLedger;
  declare normalizingCoherency: boolean;
  declare proactiveBusy: boolean;
  declare pendingProposal: PromptNormalizationResult | null;
  declare previousNormalizedDraft: IdeogramFormDraft | null;
  declare coherencyStatusNote: string | null;

  constructor() {
    super();
    this.resolvingIssues = false;
    this.resolvingIssuePath = null;
    this.resolveErrorNote = null;
    this.expandPromptText = '';
    this.expandingPrompt = false;
    this.expandPromptError = null;
    this.magicIdeaText = '';
    this.magicElementBusy = false;
    this.typographySyncStatus = null;
    this.coherencyLedger = createLedgerFromDraft(this.#store.draft.get());
    this.normalizingCoherency = false;
    this.proactiveBusy = false;
    this.pendingProposal = null;
    this.previousNormalizedDraft = null;
    this.coherencyStatusNote = null;
  }

  get store(): IdeogramStudioStore {
    return this.#store;
  }

  set store(next: IdeogramStudioStore) {
    if (this.#store === next) return;
    this.#store = next;
    this.coherencyLedger = createLedgerFromDraft(this.#store.draft.get());
    this.pendingProposal = null;
    this.#attachObserver();
    this.requestUpdate();
  }

  override connectedCallback(): void {
    this.#attachObserver();
    super.connectedCallback();
  }

  override disconnectedCallback(): void {
    if (this.#typoSyncTimer) clearTimeout(this.#typoSyncTimer);
    this.#typoSyncAbort?.abort();
    if (this.#proactiveTimer) clearTimeout(this.#proactiveTimer);
    this.#proactiveAbort?.abort();
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #attachObserver(): void {
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  #scheduleProactiveCoherencyCheck(): void {
    if (typeof window === 'undefined') return;
    const draft = this.#store.draft.get();
    const advisories = analyzePromptCoherency(draft, this.coherencyLedger);
    if (advisories.length === 0) {
      if (this.#proactiveTimer) {
        clearTimeout(this.#proactiveTimer);
        this.#proactiveTimer = undefined;
      }
      this.#proactiveAbort?.abort();
      this.proactiveBusy = false;
      this.pendingProposal = null;
      return;
    }
    const sig = `${draft.operation}:${advisories.map((a) => a.id).join('|')}:${draft.caption.highLevelDescription.length}:${draft.caption.elements.length}`;
    if (sig === this.#lastProactiveSignature) return;
    if (this.#proactiveTimer) clearTimeout(this.#proactiveTimer);
    this.#proactiveTimer = setTimeout(() => {
      this.#proactiveTimer = undefined;
      void this.#runCoherencyNormalization(advisories, true, sig);
    }, 850);
  }

  async #runCoherencyNormalization(
    advisories: readonly PromptCoherencyAdvisory[],
    proactive: boolean,
    signature?: string,
  ): Promise<void> {
    if (advisories.length === 0) return;
    const draft = this.#store.draft.get();
    this.#proactiveAbort?.abort();
    const abortController = new AbortController();
    this.#proactiveAbort = abortController;
    if (proactive) {
      this.proactiveBusy = true;
    } else {
      this.normalizingCoherency = true;
      this.coherencyStatusNote = null;
    }
    try {
      const response = await fetch('/api/ollama/normalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          draft,
          advisories,
          model: 'qwen4:latest',
          allowFallback: true,
        }),
        signal: abortController.signal,
      });
      if (abortController.signal.aborted) return;
      if (!response.ok) {
        if (!proactive) {
          this.coherencyStatusNote = `Could not normalize prompt (HTTP ${response.status}).`;
        }
        return;
      }
      const result = (await response.json()) as PromptNormalizationResult;
      if (abortController.signal.aborted) return;
      if (signature) this.#lastProactiveSignature = signature;
      if (proactive) {
        if (result.changedFields.length > 0) {
          this.pendingProposal = result;
        }
      } else {
        this.#applyNormalizationResult(result);
      }
    } catch {
      if (!proactive && !abortController.signal.aborted) {
        this.coherencyStatusNote = 'AI consistency service is currently unreachable.';
      }
    } finally {
      if (this.#proactiveAbort === abortController) {
        this.proactiveBusy = false;
        this.normalizingCoherency = false;
      }
    }
  }

  #applyNormalizationResult(result: PromptNormalizationResult): void {
    this.previousNormalizedDraft = structuredClone(this.#store.draft.get());
    const summaryText =
      result.summaryOfChanges.join(' ') || 'Applied AI consistency update to form prompt.';
    this.#store.replaceDraft(structuredClone(result.normalizedDraft), summaryText);
    this.coherencyLedger = createLedgerFromDraft(result.normalizedDraft);
    this.pendingProposal = null;
    this.coherencyStatusNote = summaryText;
  }

  #applyCoherencyQuickFix(advisory: PromptCoherencyAdvisory): void {
    const qf = advisory.quickFix;
    if (!qf) return;
    const draft = this.#store.draft.get();
    if (qf.kind === 'add-shadow-floor-hex' || qf.kind === 'sync-element-colors-to-global') {
      const hex = qf.hexToAdd ? normalizeHexColor(qf.hexToAdd) : '#0E0907';
      const existing = draft.caption.colorPalette.map(normalizeHexColor);
      if (!existing.includes(hex) && existing.length < 16) {
        this.#store.setStyleEnabled(true);
        this.#store.replaceStylePalette([...existing, hex], `Added ${hex} to Scene Palette.`);
      }
    } else if (qf.kind === 'unbox-spanning-surface' && qf.elementId) {
      const idx = draft.caption.elements.findIndex((el) => el.id === qf.elementId);
      if (idx >= 0) {
        this.#store.updateElement(idx, { bboxEnabled: false });
      }
    } else if (qf.kind === 'append-bokeh-cue' && qf.elementId) {
      const idx = draft.caption.elements.findIndex((el) => el.id === qf.elementId);
      if (idx >= 0) {
        const el = draft.caption.elements[idx];
        if (el && !el.desc.toLowerCase().includes('bokeh')) {
          this.#store.updateElement(idx, {
            desc: `${el.desc.trim().replace(/\.$/, '')}, softly blurred with shallow depth-of-field bokeh.`,
          });
        }
      }
    }
  }

  #focusCoherencyTarget(location: CoherencyTargetLocation): void {
    if (location === 'high_level_description') {
      void this.#focusTargetAfterUpdate('field-high-level-description');
    } else if (location === 'background') {
      void this.#focusTargetAfterUpdate('field-background');
    } else if (location === 'style_color_palette') {
      void this.#focusTargetAfterUpdate('field-style-palette-add');
    } else if (location === 'style_lighting') {
      void this.#focusTargetAfterUpdate('field-style-lighting');
    } else if (location === 'style_photo') {
      void this.#focusTargetAfterUpdate('field-style-photo');
    } else if (location === 'style_medium') {
      void this.#focusTargetAfterUpdate('field-style-medium');
    } else if (location === 'instruction_caption') {
      void this.#focusTargetAfterUpdate('field-high-level-instruction');
    } else if (location.startsWith('element:')) {
      const elId = location.slice('element:'.length);
      const idx = this.#store.draft.get().caption.elements.findIndex((e) => e.id === elId);
      if (idx >= 0) {
        void this.#focusTargetAfterUpdate(`field-element-${idx}-desc`);
      }
    }
  }

  readonly #handleExpandShortPrompt = async (): Promise<void> => {
    const idea = this.expandPromptText.trim();
    if (!idea || this.expandingPrompt) return;
    this.expandingPrompt = true;
    this.expandPromptError = null;
    try {
      const draft = this.#store.draft.get();
      const response = await fetch('/api/ollama/expand-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          prompt: idea,
          styleBranch: draft.caption.styleBranch,
          aspectPreset: draft.generation.aspectPreset,
          width: Number.parseInt(draft.generation.width, 10) || 1024,
          height: Number.parseInt(draft.generation.height, 10) || 1024,
          allowFallback: true,
        }),
      });
      const payload = (await response.json()) as PromptExpansionResult & {
        readonly error?: string;
      };
      if (!response.ok || !payload.expandedDraft) {
        this.expandPromptError = payload.error ?? `Expansion failed (HTTP ${response.status}).`;
        return;
      }
      this.#store.replaceDraft(
        structuredClone(payload.expandedDraft),
        payload.summaryOfChanges.join(' ') ||
          'Expanded short prompt into structured Ideogram JSON.',
      );
      this.coherencyLedger = createLedgerFromDraft(payload.expandedDraft);
      this.pendingProposal = null;
      this.expandPromptText = '';
    } catch (error) {
      this.expandPromptError =
        error instanceof Error ? error.message : 'Unable to reach AI expansion endpoint.';
    } finally {
      this.expandingPrompt = false;
    }
  };

  readonly #handleMagicAddElement = async (kind: IdeogramElementType): Promise<void> => {
    if (this.magicElementBusy) return;
    this.magicElementBusy = true;
    const idea = this.magicIdeaText.trim();
    const draft = this.#store.draft.get();
    try {
      const response = await fetch('/api/ollama/magic-element', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          draft,
          kind,
          userIdea: idea || undefined,
          allowFallback: true,
        }),
      });
      let generated: MagicElementResult['element'] | null = null;
      if (response.ok) {
        const payload = (await response.json()) as MagicElementResult;
        generated = payload.element ?? null;
      }
      const nextIndex = this.#store.draft.get().caption.elements.length;
      this.#store.addElement(kind);
      if (generated) {
        this.#store.updateElement(nextIndex, {
          type: generated.type,
          text: generated.text,
          desc: generated.desc,
          bboxEnabled: true,
          yMin: String(generated.bbox[0]),
          xMin: String(generated.bbox[1]),
          yMax: String(generated.bbox[2]),
          xMax: String(generated.bbox[3]),
          colorPalette: [...generated.colorPalette],
        });
      } else {
        this.#store.updateElement(nextIndex, {
          text: kind === 'text' ? (idea || 'FEATURED EDITION').toUpperCase().slice(0, 48) : '',
          desc:
            kind === 'text'
              ? `Bold display typography reading "${(idea || 'FEATURED EDITION').toUpperCase()}" integrated cleanly into the composition.`
              : idea
                ? `${idea} rendered with cohesive lighting and material detail matching the scene.`
                : 'Complementary foreground subject placed to balance the composition.',
        });
      }
      this.magicIdeaText = '';
      this.#scheduleProactiveCoherencyCheck();
      void this.#focusTargetAfterUpdate(
        kind === 'text' ? `field-element-${nextIndex}-text` : `field-element-${nextIndex}-desc`,
      );
    } catch {
      const nextIndex = this.#store.draft.get().caption.elements.length;
      this.#store.addElement(kind);
      this.#store.updateElement(nextIndex, {
        text: kind === 'text' ? (idea || 'FEATURED EDITION').toUpperCase().slice(0, 48) : '',
        desc:
          kind === 'text'
            ? `Bold display typography reading "${(idea || 'FEATURED EDITION').toUpperCase()}" integrated cleanly into the composition.`
            : idea
              ? `${idea} rendered with cohesive lighting and material detail matching the scene.`
              : 'Complementary foreground subject placed to balance the composition.',
      });
      this.magicIdeaText = '';
      this.#scheduleProactiveCoherencyCheck();
    } finally {
      this.magicElementBusy = false;
    }
  };

  readonly #handleTypographyChange = (event: CustomEvent<TypographyChangeEventDetail>): void => {
    const { elementId, patch, syncBBox } = event.detail;
    const draft = this.#store.draft.get();
    const index = draft.caption.elements.findIndex((el) => el.id === elementId);
    if (index < 0) return;
    const current = draft.caption.elements[index];
    if (!current || current.type !== 'text') return;
    const prevStyle = resolveElementTypography(current);
    const nextStyle = {
      ...prevStyle,
      ...patch,
    };
    const elementPatch: Partial<typeof current> = { typography: nextStyle };
    if (syncBBox && current.bboxEnabled) {
      const nextBBox = computeTypographyBBoxUpdate(current, prevStyle, nextStyle);
      if (nextBBox) {
        Object.assign(elementPatch, nextBBox);
      }
    }
    this.#store.updateElement(index, elementPatch);

    if (this.#typoSyncTimer) clearTimeout(this.#typoSyncTimer);
    this.#typoSyncAbort?.abort();
    this.#typoSyncTimer = setTimeout(() => {
      this.#typoSyncTimer = undefined;
      void this.#runTypographyPromptSync(elementId);
    }, 380);
  };

  readonly #handleTypographyResync = (event: CustomEvent<TypographyResyncEventDetail>): void => {
    if (this.#typoSyncTimer) {
      clearTimeout(this.#typoSyncTimer);
      this.#typoSyncTimer = undefined;
    }
    this.#typoSyncAbort?.abort();
    void this.#runTypographyPromptSync(event.detail.elementId);
  };

  async #runTypographyPromptSync(elementId: string): Promise<void> {
    const draft = this.#store.draft.get();
    const index = draft.caption.elements.findIndex((e) => e.id === elementId);
    if (index < 0) return;
    const element = draft.caption.elements[index];
    if (!element || element.type !== 'text') return;
    const abortController = new AbortController();
    this.#typoSyncAbort = abortController;
    this.typographySyncStatus = { elementId, phase: 'syncing' };
    try {
      const response = await fetch('/api/ollama/sync-typography', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          draft,
          elementId,
          typography: element.typography,
          allowFallback: true,
        }),
        signal: abortController.signal,
      });
      if (abortController.signal.aborted || !response.ok) return;
      const payload = (await response.json()) as TypographyPromptSyncResult;
      if (abortController.signal.aborted) return;
      if (payload.desc) {
        this.#store.updateElement(index, { desc: payload.desc });
        this.typographySyncStatus = {
          elementId,
          phase: 'synced',
          provider: payload.provider,
          summary: payload.summary,
        };
      }
    } catch {
      if (!abortController.signal.aborted) {
        this.typographySyncStatus = { elementId, phase: 'failed' };
      }
    }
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
    const isComfyBackend = modelsStatus.activeBackend !== 'diffusionbear';
    const runsLive = isComfyBackend
      ? currentOp.localComfyUiSupport === 'full'
      : currentOp.localDiffusionBearSupport === 'full';
    const primaryLabel = isBusy
      ? 'Generating Image…'
      : runsLive
        ? draft.operation === 'edit'
          ? 'Run Precise Edit'
          : draft.operation === 'remix'
            ? 'Compose References'
            : 'Generate Image'
        : 'Compile & Validate API Form Payload';

    const advisories = analyzePromptCoherency(draft, this.coherencyLedger);

    return html`
      <form
        id="ideogram-generation-form"
        method="post"
        action="/api/generate"
        enctype="multipart/form-data"
        novalidate
        aria-label="Ideogram structured image generation form"
        @submit=${this.#handleFormSubmit}
        @ideogram-typography-change=${this.#handleTypographyChange}
        @ideogram-typography-resync=${this.#handleTypographyResync}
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

        <en-card id="form-ai-expand-card" class="form-section-card">
          <div slot="header" class="section-card-header">
            <div>
              <h2 class="section-title">Start or Expand from a Short Idea</h2>
              <p class="section-subtitle">
                Describe what you want in plain words and expand it into a complete structured Ideogram prompt.
              </p>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:0.65rem;align-items:flex-end;">
            <div style="flex:1 1 18rem;min-inline-size:0;">
              <en-text-field
                id="form-expand-prompt-input"
                label="Short Scene Idea"
                placeholder="e.g. Sunlit ceramic workshop with hand-thrown stoneware on oak bench…"
                value=${this.expandPromptText}
                @en-input=${(event: Event) =>
                  observeLiveDraftInput(event, (val) => {
                    this.expandPromptText = val;
                  })}
              ></en-text-field>
            </div>
            <en-button
              id="form-expand-prompt-button"
              variant="secondary"
              size="small"
              ?loading=${this.expandingPrompt}
              ?disabled=${this.expandingPrompt || !this.expandPromptText.trim()}
              @click=${this.#handleExpandShortPrompt}
            >
              <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
              ${this.expandingPrompt ? 'Expanding…' : 'Expand with AI'}
            </en-button>
          </div>
          ${
            this.expandPromptError
              ? html`<en-alert variant="danger" style="margin-block-start:0.65rem;">${this.expandPromptError}</en-alert>`
              : nothing
          }
        </en-card>

        ${
          advisories.length > 0 ||
          this.pendingProposal !== null ||
          this.proactiveBusy ||
          this.previousNormalizedDraft !== null
            ? html`
              <en-card
                id="form-coherency-card"
                class="form-section-card"
                data-testid="form-coherency-panel"
              >
                <div slot="header" class="section-card-header">
                  <div>
                    <h2 class="section-title">
                      Prompt Consistency ${advisories.length > 0 ? `(${advisories.length})` : ''}
                    </h2>
                    <p class="section-subtitle">
                      Keeps your scene description, style, palettes, and elements aligned automatically.
                    </p>
                  </div>
                  <div style="display:flex;gap:0.45rem;align-items:center;flex-wrap:wrap;">
                    ${
                      this.proactiveBusy
                        ? html`<en-badge variant="accent">Checking updates…</en-badge>`
                        : nothing
                    }
                    ${
                      this.previousNormalizedDraft
                        ? html`
                          <en-button
                            id="form-coherency-undo-button"
                            variant="ghost"
                            size="small"
                            @click=${() => {
                              if (!this.previousNormalizedDraft) return;
                              this.#store.replaceDraft(
                                structuredClone(this.previousNormalizedDraft),
                                'Reverted last AI consistency update.',
                              );
                              this.coherencyLedger = createLedgerFromDraft(
                                this.previousNormalizedDraft,
                              );
                              this.previousNormalizedDraft = null;
                              this.coherencyStatusNote = 'Reverted last AI update.';
                            }}
                          >
                            Undo Last AI Update
                          </en-button>
                        `
                        : nothing
                    }
                    ${
                      advisories.length > 0
                        ? html`
                          <en-button
                            id="form-coherency-fix-all-button"
                            variant="primary"
                            size="small"
                            ?loading=${this.normalizingCoherency}
                            ?disabled=${this.normalizingCoherency}
                            @click=${() => void this.#runCoherencyNormalization(advisories, false)}
                          >
                            Fix All Automatically
                          </en-button>
                        `
                        : nothing
                    }
                  </div>
                </div>

                <div style="display:grid;gap:0.65rem;">
                  ${
                    this.pendingProposal
                      ? html`
                        <en-alert variant="info" data-testid="form-proactive-proposal-banner">
                          <div style="display:grid;gap:0.45rem;">
                            <strong>Suggested AI Consistency Update Ready</strong>
                            <span>${this.pendingProposal.summaryOfChanges.join(' ')}</span>
                            <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
                              <en-button
                                id="form-accept-proposal-button"
                                variant="primary"
                                size="small"
                                @click=${() => {
                                  if (this.pendingProposal) {
                                    this.#applyNormalizationResult(this.pendingProposal);
                                  }
                                }}
                              >
                                Accept AI Update
                              </en-button>
                              <en-button
                                id="form-dismiss-proposal-button"
                                variant="ghost"
                                size="small"
                                @click=${() => {
                                  this.pendingProposal = null;
                                }}
                              >
                                Dismiss
                              </en-button>
                            </div>
                          </div>
                        </en-alert>
                      `
                      : nothing
                  }

                  ${
                    this.coherencyStatusNote
                      ? html`<p class="helper-note" style="margin:0;">${this.coherencyStatusNote}</p>`
                      : nothing
                  }

                  ${advisories.map(
                    (adv) => html`
                      <div
                        style="display:grid;gap:0.4rem;padding:0.65rem 0.75rem;border-radius:8px;border:1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));background:var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));"
                        data-advisory-id=${adv.id}
                      >
                        <div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:flex-start;">
                          <strong style="font-size:0.84rem;">${adv.title}</strong>
                          <en-button
                            variant="ghost"
                            size="small"
                            @click=${() => {
                              this.coherencyLedger = {
                                ...this.coherencyLedger,
                                dismissedAdvisoryIds: [
                                  ...this.coherencyLedger.dismissedAdvisoryIds,
                                  adv.id,
                                ],
                              };
                            }}
                          >
                            Dismiss
                          </en-button>
                        </div>
                        <p class="helper-note" style="margin:0;">${adv.detail}</p>
                        <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
                          ${
                            adv.targetLocations[0]
                              ? html`
                                <en-button
                                  variant="secondary"
                                  size="small"
                                  @click=${() =>
                                    this.#focusCoherencyTarget(adv.targetLocations[0]!)}
                                >
                                  Edit ${formatLocationName(adv.targetLocations[0])} →
                                </en-button>
                              `
                              : nothing
                          }
                          ${
                            adv.quickFix
                              ? html`
                                <en-button
                                  variant="secondary"
                                  size="small"
                                  @click=${() => this.#applyCoherencyQuickFix(adv)}
                                >
                                  ${adv.quickFix.label}
                                </en-button>
                              `
                              : nothing
                          }
                          <en-button
                            variant="secondary"
                            size="small"
                            ?disabled=${this.normalizingCoherency}
                            @click=${() => void this.#runCoherencyNormalization([adv], false)}
                          >
                            Fix Automatically
                          </en-button>
                        </div>
                      </div>
                    `,
                  )}
                </div>
              </en-card>
            `
            : nothing
        }

        ${renderGenerationSection(draft, modelsStatus, formRevision, seedRevision, {
          onOperationChange: (op) => this.#store.setOperation(op),
          onModelChange: (model) => this.#store.setModel(model),
          onAspectPresetChange: (preset) => this.#store.setAspectPreset(preset),
          onMegapixelTierChange: (tier) => this.#store.setMegapixelTier(tier),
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
          onSnapbackChange: (patch) => this.#store.setSnapback(patch),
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
                onCaptionFieldChange: (field, val) => {
                  this.#store.setCaptionField(field, val);
                  this.#scheduleProactiveCoherencyCheck();
                },
                onStyleEnabledChange: (enabled) => {
                  this.#store.setStyleEnabled(enabled);
                  this.#scheduleProactiveCoherencyCheck();
                },
                onStyleBranchChange: (branch) => {
                  this.#store.setStyleBranch(branch);
                  this.#scheduleProactiveCoherencyCheck();
                },
                onStyleColorChange: (idx, hex) => this.#store.setStyleColor(idx, hex),
                onAddStyleColor: () => this.#store.addStyleColor(),
                onRemoveStyleColor: (idx, fallbackId) => {
                  this.#store.removeStyleColor(idx);
                  void this.#focusTargetAfterUpdate(fallbackId);
                },
                onApplyExtractedPalette: this.#handleApplyExtractedPalette,
              })}

              ${renderCompositionalSection(draft, formRevision, {
                onBackgroundChange: (val) => {
                  this.#store.setCaptionField('background', val);
                  this.#scheduleProactiveCoherencyCheck();
                },
                onAddElement: (type) => {
                  const nextIndex = this.#store.draft.get().caption.elements.length;
                  this.#store.addElement(type);
                  const targetField =
                    type === 'text'
                      ? `field-element-${nextIndex}-text`
                      : `field-element-${nextIndex}-desc`;
                  this.#scheduleProactiveCoherencyCheck();
                  void this.#focusTargetAfterUpdate(targetField);
                },
                onRemoveElement: (idx, fallbackId) => {
                  const removed = this.#store.draft.get().caption.elements[idx];
                  if (removed) {
                    const rec = buildRemovedElementRecord(removed, idx);
                    this.coherencyLedger = {
                      ...this.coherencyLedger,
                      removedElements: [...this.coherencyLedger.removedElements, rec],
                    };
                  }
                  this.#store.removeElement(idx);
                  this.#scheduleProactiveCoherencyCheck();
                  void this.#focusTargetAfterUpdate(fallbackId);
                },
                onMoveElement: (idx, dir, focusTargetId) => {
                  this.#store.moveElement(idx, dir);
                  void this.#focusTargetAfterUpdate(focusTargetId);
                },
                onUpdateElement: (idx, patch) => {
                  this.#store.updateElement(idx, patch);
                  this.#scheduleProactiveCoherencyCheck();
                },
                onAddElementColor: (elIdx) => this.#store.addElementColor(elIdx),
                onElementColorChange: (elIdx, cIdx, hex) =>
                  this.#store.setElementColor(elIdx, cIdx, hex),
                onRemoveElementColor: (elIdx, cIdx, fallbackId) => {
                  this.#store.removeElementColor(elIdx, cIdx);
                  void this.#focusTargetAfterUpdate(fallbackId);
                },
                typographySyncStatus: this.typographySyncStatus,
                magicElementBusy: this.magicElementBusy,
                magicIdea: this.magicIdeaText,
                onMagicIdeaChange: (val) => {
                  this.magicIdeaText = val;
                },
                onMagicAddElement: (kind) => void this.#handleMagicAddElement(kind),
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
