import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing } from 'lit';
import { extractDominantHexPaletteFromImageUrl } from '../canvas/palette-extractor.js';
import {
  ASPECT_RATIO_PRESETS,
  type AspectRatioPreset,
  type CompiledApiEnvelopeRecord,
  type DiffusionBearModelsStatus,
  type GenerationJobStatusResponse,
  IDEOGRAM_OPERATIONS,
  type IdeogramBBox,
  type IdeogramCaptionPayload,
  type IdeogramFormDraft,
  type IdeogramIntrospectionPackage,
  type IdeogramOperation,
  type IdeogramUploadedFileMeta,
  type PromptBudgetStats,
  type StyleBranch,
  type ValidatedGenerationEnvelope,
  type ValidationIssue,
} from '../schema/ideogram-types.js';
import type {
  MagicElementResult,
  OllamaServiceStatus,
  PromptExpansionResult,
  PromptNormalizationResult,
  PromptSimilarityDecision,
  TypographyPromptSyncResult,
} from '../server/ollama-client.js';
import {
  type BoardLinkSyncState,
  type BoardPromptLink,
  BoardPromptSyncController,
  resolveBoardPromptLinkFromSearch,
  stripBoardLinkParamsFromUrl,
} from '../state/board-prompt-link.js';
import {
  type BlankCanvasScaffoldId,
  formatHumanGenerationLabel,
} from '../state/canvas-workflow-helpers.js';
import {
  type CanvasDeconstructionMode,
  type CanvasReferenceRole,
  type CanvasSelectionTarget,
  type CanvasToolId,
  type IdeogramCanvasInitialBootstrap,
  type IdeogramCanvasSnapshot,
  IdeogramCanvasStore,
  type NewGenerationStartMode,
  type StartFromImageIntent,
} from '../state/ideogram-canvas-store.js';
import { IDEOGRAM_STARTER_PRESETS } from '../state/ideogram-presets.js';
import { parseElementBBox, summarizeElementLabel } from '../state/prompt-coherency.js';
import {
  type HydratableAssetSource,
  hydrateFormDataAttachments,
} from '../state/reference-hydration.js';
import {
  archiveGenerationToStorage,
  deleteSavedPromptFromStorage,
  deleteStoredGenerationFromStorage,
  listSavedPrompts,
  listStoredGenerations,
  loadActiveCanvasSessionState,
  loadCanvasUiPreferences,
  saveActiveCanvasSession,
  saveCanvasUiPreferences,
  savePromptToStorage,
  subscribeWorkspaceStorageChanges,
} from '../state/workspace-storage.js';
import { applyStudioAppearanceInBrowser } from '../theme/studio-theme.js';
import { observeAcceptedChange, observeLiveDraftInput } from './change-events.js';
import type { NormalizeRequestDetail } from './ideogram-coherency-panel.js';
import type { IdeogramJitInspector, SampleRegionRequestDetail } from './ideogram-jit-inspector.js';
import type { PaletteExtractorUploadDetail } from './ideogram-palette-extractor.js';
import type { IdeogramFormSubmitDetail } from './ideogram-prompt-form.js';
import type { ExtractAssetPaletteEventDetail } from './ideogram-reference-strip.js';
import type {
  TypographyChangeEventDetail,
  TypographyResyncEventDetail,
} from './ideogram-typography-controls.js';
import type {
  CanvasContextPointDetail,
  IdeogramWebGpuCanvas,
  MagicElementRequestDetail,
} from './ideogram-webgpu-canvas.js';
import { renderStudioIcon, type StudioIconName } from './studio-icons.js';

export interface AttachmentFilesSelectedDetail {
  readonly slot: 'referenceImages' | 'styleReferenceImages' | 'characterReferenceImages';
  readonly files: readonly File[];
}

interface NewGenerationImageCandidate {
  readonly id: string;
  readonly label: string;
  readonly fileName?: string;
  readonly imageUrl: string;
  readonly width: number;
  readonly height: number;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly sourceKind: 'upload' | 'generation' | 'sample';
  readonly extractedPalette: readonly string[];
  readonly draftAtCapture?: IdeogramCanvasSnapshot['studio']['draft'];
}

interface GenerateAsyncAcceptedResponse {
  readonly status: 'accepted' | 'done' | 'compiled' | 'described';
  readonly operation?: IdeogramOperation;
  readonly jobId?: string;
  readonly model: string;
  readonly width: number;
  readonly height: number;
  readonly steps: number;
  readonly attachments?: IdeogramFormDraft['attachments'];
  readonly stats?: PromptBudgetStats;
  readonly warnings?: readonly ValidationIssue[];
  readonly prettyPrompt?: string;
  readonly compactPrompt?: string;
  readonly caption?: IdeogramCaptionPayload;
  readonly extendedApi?: ValidatedGenerationEnvelope['extendedApi'];
  readonly result?: IdeogramIntrospectionPackage;
  readonly describe?: {
    readonly operation: 'describe';
    readonly descriptions: readonly string[];
    readonly completedAt: string;
  };
  readonly error?: string;
}

interface RunFeedbackBannerState {
  readonly variant: 'success' | 'danger' | 'info';
  readonly title: string;
  readonly detail: string;
  readonly showInspectEnvelope?: boolean;
  readonly showSwitchToCreate?: boolean;
  readonly describedText?: string;
}

type EnContextMenuElement = HTMLElement & {
  showFor: (target: HTMLElement, point?: { readonly x: number; readonly y: number }) => void;
};

type EnOverlayElement = HTMLElement & {
  open: boolean;
};

const WORKFLOW_OPERATION_LABELS: Readonly<Record<IdeogramOperation, string>> = Object.freeze({
  generate: 'Create',
  edit: 'Edit Image',
  remix: 'Remix',
  reframe: 'Reframe',
  upscale: 'Upscale',
  describe: 'Describe',
});

const WORKFLOW_OPERATION_OUTCOMES: Readonly<Record<IdeogramOperation, string>> = Object.freeze({
  generate: 'Generate a brand-new image from your scene description, style, and canvas layout.',
  edit: 'Change specific parts of a base image while keeping everything else intact.',
  remix: 'Reimagine an existing image in a new style or layout while keeping its structure.',
  reframe: 'Expand an existing image cleanly into a wider, taller, or new aspect ratio.',
  upscale: 'Increase resolution and sharpen fine detail on an existing image.',
  describe: 'Analyze an image to draft a starting scene description.',
});

const WORKFLOW_LIVE_CTA_LABELS: Readonly<Record<IdeogramOperation, string>> = Object.freeze({
  generate: 'Generate',
  edit: 'Apply Edit',
  remix: 'Remix Image',
  reframe: 'Reframe Image',
  upscale: 'Upscale Image',
  describe: 'Describe Image',
});

export const STRIP_MIN_HEIGHT_PX = 128;
export const STRIP_MAX_HEIGHT_PX = 380;
const STRIP_SPLIT_MIN_PCT = 25;
const STRIP_SPLIT_MAX_PCT = 86;

export function stripHeightToSplitterPct(heightPx: number, stageHeightPx = 720): number {
  const safeStage = Math.max(360, stageHeightPx);
  const clampedH = Math.max(STRIP_MIN_HEIGHT_PX, Math.min(STRIP_MAX_HEIGHT_PX, heightPx));
  const rawPct = Math.round(((safeStage - clampedH) / safeStage) * 100);
  return Math.max(STRIP_SPLIT_MIN_PCT, Math.min(STRIP_SPLIT_MAX_PCT, rawPct));
}

export function splitterPctToStripHeight(splitPct: number, stageHeightPx = 720): number {
  const safeStage = Math.max(360, stageHeightPx);
  const clampedPct = Math.max(STRIP_SPLIT_MIN_PCT, Math.min(STRIP_SPLIT_MAX_PCT, splitPct));
  const rawPx = Math.round(((100 - clampedPct) / 100) * safeStage);
  return Math.max(STRIP_MIN_HEIGHT_PX, Math.min(STRIP_MAX_HEIGHT_PX, rawPx));
}

function handleExclusiveToggle(event: Event, isAlreadyActive: boolean, activate: () => void): void {
  if (isAlreadyActive) {
    event.preventDefault();
    return;
  }
  activate();
}

export class IdeogramCanvasApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    contextPoint: { state: true },
    gpuBackendLabel: { state: true },
    savePromptTitleDraft: { state: true },
    newGenStartMode: { state: true },
    newGenScaffold: { state: true },
    newGenPresetId: { state: true },
    newGenOperation: { state: true },
    newGenAspect: { state: true },
    newGenStyleBranch: { state: true },
    newGenSteps: { state: true },
    newGenSeed: { state: true },
    newGenImageWeight: { state: true },
    newGenImageIntent: { state: true },
    newGenImageCandidate: { state: true },
    newGenPromptText: { state: true },
    newGenExpanding: { state: true },
    newGenError: { state: true },
    runFeedbackBanner: { state: true },
    copiedDebugDump: { state: true },
    llmConfirmItems: { state: true },
    llmConfirmHasProposal: { state: true },
    boardLink: { state: true },
    boardSyncState: { state: true },
  };

  static override styles = css`
    :host {
      --studio-panel-header-height: 2.75rem;
      position: fixed;
      inset: 0;
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100%;
      min-block-size: 100dvh;
      overflow: hidden;
      font-family: var(--en-font-ui-family, system-ui, -apple-system, sans-serif);
      color: var(--en-color-text, CanvasText);
      background: var(--en-color-canvas, Canvas);
      -webkit-font-smoothing: antialiased;
    }

    en-context-menu,
    en-drawer,
    en-dialog {
      flex: none;
    }

    [hidden] {
      display: none !important;
    }

    .skip-link {
      position: absolute;
      inset-block-start: 0.35rem;
      inset-inline-start: 0.75rem;
      z-index: 80;
      padding: 0.4rem 0.7rem;
      border-radius: var(--en-radius-control, 6px);
      background: var(--en-color-surface-raised, Canvas);
      border: 2px solid var(--en-color-focus, Highlight);
      color: var(--en-color-text, CanvasText);
      font-size: 0.8125rem;
      font-weight: 600;
      text-decoration: none;
      transform: translateY(-240%);
      transition: transform 150ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    .skip-link:focus-visible {
      transform: translateY(0);
    }

    en-button[variant='ghost'],
    en-toggle-button[variant='ghost']:not([pressed='true']) {
      --en-button-color: var(--en-color-text);
      --en-button-border-color: transparent;
      --en-button-hover-background: color-mix(in oklch, var(--en-color-text) 7%, transparent);
      --en-button-hover-color: var(--en-color-text);
    }

    /* Top application bar: Document identity, history, coherency, view chrome, & primary Generate */
    .topbar {
      flex: 0 0 var(--studio-panel-header-height);
      block-size: var(--studio-panel-header-height);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0 0.65rem;
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface, Canvas);
      box-sizing: border-box;
      min-inline-size: 0;
      --en-button-inline-padding: 0.375rem;
      --en-space-icon-label: 0.25rem;
      --en-icon-size: 0.875rem;
    }

    .topbar-left,
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      min-inline-size: 0;
      flex-shrink: 0;
    }

    .topbar en-button,
    .topbar en-toggle-button,
    .topbar en-link,
    .action-cluster {
      flex: none;
      white-space: nowrap;
    }

    .topbar en-button::part(label),
    .topbar en-toggle-button::part(label) {
      white-space: nowrap;
    }

    .topbar en-link {
      font-size: 0.75rem;
      font-weight: 600;
    }

    .action-cluster {
      display: inline-flex;
      align-items: center;
      gap: 0.2rem;
    }

    .bar-sep {
      flex: none;
      inline-size: 1px;
      block-size: 1.15rem;
      margin-inline: 0.0625rem;
      background: var(--en-color-line, oklch(0.5 0 0 / 0.22));
    }

    .app-heading {
      flex: none;
      margin: 0;
      font-size: 0.8125rem;
      font-weight: 700;
      letter-spacing: -0.02em;
      white-space: nowrap;
    }

    .board-link-banner {
      flex: none;
    }

    /* Full-height resizable workspace */
    .workspace {
      flex: 1 1 auto;
      min-block-size: 0;
      min-inline-size: 0;
      inline-size: 100%;
      block-size: 100%;
      overflow: hidden;
      display: grid;
      grid-template-rows: minmax(0, 1fr);
      grid-template-columns:
        minmax(11.5rem, calc(var(--left-split-pct, var(--studio-prepaint-left-pct, 16%)) - 3px))
        6px
        minmax(0, 1fr);
    }

    .workspace[data-left-mode='rail'] {
      grid-template-columns: 2.75rem minmax(0, 1fr);
    }

    /* Standalone EnSplitter sashes */
    .pane-splitter {
      position: relative;
      z-index: 14;
      background: var(--en-color-surface, Canvas);
    }

    .pane-splitter[orientation='vertical'] {
      inline-size: 6px;
      block-size: 100%;
      border-inline: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
    }

    .pane-splitter[orientation='horizontal'] {
      inline-size: 100%;
      block-size: 6px;
      border-block: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
    }

    /* Ensure >= 24px accessible pointer grab target without adding visual dead space */
    .pane-splitter[orientation='vertical']::after {
      content: '';
      position: absolute;
      inset-block: 0;
      inset-inline: -9px;
    }

    .pane-splitter[orientation='horizontal']::after {
      content: '';
      position: absolute;
      inset-inline: 0;
      inset-block: -9px;
    }

    @media (hover: hover) and (pointer: fine) {
      .pane-splitter:hover {
        background: color-mix(in oklch, var(--en-color-action, #2563eb) 28%, var(--en-color-surface, Canvas));
      }
    }

    .pane-splitter:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: -1px;
      background: color-mix(in oklch, var(--en-color-action, #2563eb) 35%, var(--en-color-surface, Canvas));
    }

    /* Compact 44px Icon Rail (stateful minimal mode: zero scrolling, semantic parallel icons) */
    .compact-icon-rail {
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-start;
      block-size: 100%;
      min-block-size: 0;
      padding: 0.375rem 0.25rem;
      border-inline-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface, Canvas);
    }

    .rail-toolbar {
      --en-space-actions: 0.25rem;
    }

    .compact-icon-rail en-button[data-active='true'] {
      --en-button-background: var(--en-color-selected);
      --en-button-color: var(--en-color-action-text);
      --en-button-border-color: var(--en-color-action);
      --en-button-hover-background: var(--en-color-selected);
      --en-button-hover-color: var(--en-color-action-text);
    }

    .rail-sep {
      inline-size: 1.375rem;
      block-size: 1px;
      margin-block: 0.25rem;
      background: var(--en-color-line, oklch(0.5 0 0 / 0.22));
    }

    /* Expanded progressive-disclosure Left Layers Panel */
    .layer-panel {
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      block-size: 100%;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
      background: var(--en-color-surface, Canvas);
    }

    .layer-panel-header {
      flex: none;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.25rem;
      block-size: var(--studio-panel-header-height, 2.75rem);
      min-block-size: var(--studio-panel-header-height, 2.75rem);
      padding: 0 0.5rem;
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .layer-panel-title {
      margin: 0;
      font-size: 0.75rem;
      font-weight: 650;
      letter-spacing: 0.01em;
      color: var(--en-color-text-muted, CanvasText);
      white-space: nowrap;
    }

    .layer-header-actions {
      display: inline-flex;
      align-items: center;
      gap: 0.1875rem;
    }

    .layer-accordion-scroll {
      flex: 1 1 auto;
      min-block-size: 0;
      min-inline-size: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 0.25rem 0.375rem;
    }

    .disclosure-stack {
      display: grid;
      gap: 0.125rem;
      padding-block: 0.125rem;
    }

    .layer-row-btn {
      display: block;
      inline-size: 100%;
      min-inline-size: 0;
    }

    .layer-row-btn::part(control) {
      inline-size: 100%;
      justify-content: flex-start;
    }

    .layer-row-btn::part(label) {
      flex: 1 1 auto;
      min-inline-size: 0;
      text-align: start;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .rail-item-suffix {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      flex: none;
    }

    .rail-item-tag {
      flex: none;
      font-size: 0.6875rem;
      font-weight: 600;
      color: var(--en-color-text-muted, CanvasText);
      font-variant-numeric: tabular-nums;
    }

    .rail-dot {
      inline-size: 0.5rem;
      block-size: 0.5rem;
      border-radius: 999px;
      outline: 1px solid oklch(0 0 0 / 0.16);
      flex: none;
    }

    /* Compact mobile disclosure bar (hidden on desktop) */
    .mobile-layer-bar {
      display: none;
    }

    /* Inner Stage + Resizable Inspector container (supports BOTH right horizontal and bottom vertical dock) */
    .stage-and-inspector {
      display: grid;
      inline-size: 100%;
      block-size: 100%;
      min-inline-size: 0;
      min-block-size: 0;
      overflow: hidden;
      grid-template-rows: minmax(0, 1fr);
      grid-template-columns:
        minmax(15rem, calc(var(--inspector-right-pct, var(--studio-prepaint-inspector-right-pct, 70%)) - 3px))
        6px
        minmax(19.25rem, 1fr);
    }

    .stage-and-inspector[data-dock='bottom'] {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows:
        minmax(10rem, calc(var(--inspector-bottom-pct, var(--studio-prepaint-inspector-bottom-pct, 60%)) - 3px))
        6px
        minmax(9.5rem, 1fr);
    }

    .stage-and-inspector[data-collapsed='true'] {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
    }

    /* Center Stage Column: Anchored Canvas Toolbar + WebGPU Stage + Toggled Debug Telemetry Bar */
    .stage-column {
      position: relative;
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100%;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
      background: var(--en-color-canvas, Canvas);
    }

    .canvas-subbar {
      flex: none;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.3125rem;
      block-size: var(--studio-panel-header-height, 2.75rem);
      min-block-size: var(--studio-panel-header-height, 2.75rem);
      padding: 0 0.45rem;
      border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.18));
      background: var(--en-color-surface, Canvas);
      overflow-x: auto;
      overscroll-behavior-x: contain;
      scrollbar-width: thin;
      --en-button-inline-padding: 0.375rem;
      --en-space-icon-label: 0.25rem;
      --en-icon-size: 0.875rem;
    }

    .canvas-subbar en-button::part(label),
    .canvas-subbar en-toggle-button::part(label) {
      white-space: nowrap;
    }

    .canvas-subbar-start,
    .canvas-subbar-end {
      display: inline-flex;
      align-items: center;
      gap: 0.3125rem;
      flex: none;
    }

    .tool-group {
      display: inline-flex;
      align-items: center;
      padding: 0.125rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      --en-space-actions: 0.125rem;
    }

    .tool-group::part(base) {
      flex-wrap: nowrap;
    }

    /* Toggled Debug Telemetry Footer Bar (hidden by default when debugUiEnabled=false) */
    .debug-telemetry-bar {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      min-block-size: 1.875rem;
      padding: 0.1875rem 0.625rem;
      border-block-start: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface, Canvas);
      color: var(--en-color-text-muted, CanvasText);
      font-family: var(--en-font-data-family, ui-monospace, SFMono-Regular, monospace);
      font-size: 0.75rem;
      font-variant-numeric: tabular-nums;
    }

    .debug-metrics {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.45rem;
    }

    .debug-dot-sep {
      opacity: 0.5;
    }

    .run-toast {
      position: absolute;
      inset-block-start: 3rem;
      inset-inline-start: 50%;
      transform: translateX(-50%);
      display: flex;
      align-items: center;
      gap: 0.625rem;
      padding: 0.375rem 0.75rem;
      border-radius: var(--en-radius-control, 6px);
      background: var(--en-color-surface-raised, var(--en-color-surface, Canvas));
      border: 1px solid var(--en-color-boundary, oklch(0.5 0 0 / 0.28));
      box-shadow: 0 8px 24px oklch(0 0 0 / 0.2);
      font-size: 0.75rem;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      z-index: 25;
    }

    /* Inspector Column */
    .inspector-column {
      inline-size: 100%;
      block-size: 100%;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
      background: var(--en-color-surface, Canvas);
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
      background: var(--en-color-line, oklch(0.5 0 0 / 0.2));
    }

    /* Drawer contents: Saved JSON Prompts & Shared Generations Archive */
    .drawer-stack {
      display: grid;
      gap: 0.875rem;
      padding-block: 0.25rem;
    }

    .drawer-section-title {
      margin: 0 0 0.35rem;
      font-size: 0.75rem;
      font-weight: 650;
      color: var(--en-color-text-muted, CanvasText);
    }

    .save-prompt-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 0.5rem;
      align-items: end;
    }

    .library-list {
      display: grid;
      gap: 0.5rem;
    }

    .library-item {
      display: grid;
      gap: 0.4rem;
      padding: 0.625rem;
      border-radius: var(--en-radius-container, 8px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .library-item[data-active='true'] {
      border-color: var(--en-color-action, #2563eb);
    }

    .library-item-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .library-item-title {
      margin: 0;
      font-size: 0.8125rem;
      font-weight: 650;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .library-item-meta {
      margin: 0;
      font-size: 0.6875rem;
      color: var(--en-color-text-muted, CanvasText);
      font-variant-numeric: tabular-nums;
    }

    .library-item-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem;
    }

    .generation-card {
      display: grid;
      grid-template-columns: 4.5rem minmax(0, 1fr);
      gap: 0.625rem;
      padding: 0.55rem;
      border-radius: var(--en-radius-container, 8px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.22));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      align-items: start;
    }

    .generation-card[data-active='true'] {
      border-color: var(--en-color-action, #2563eb);
    }

    .generation-thumb {
      inline-size: 4.5rem;
      block-size: 4.5rem;
      object-fit: cover;
      border-radius: var(--en-radius-control, 6px);
      background: var(--en-color-canvas, Canvas);
      outline: 1px solid oklch(0 0 0 / 0.12);
    }

    .empty-note {
      margin: 0;
      padding: 0.75rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px dashed var(--en-color-line, oklch(0.5 0 0 / 0.25));
      color: var(--en-color-text-muted, CanvasText);
      font-size: 0.75rem;
    }

    .sr-only,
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

    /* Medium-wide desktop: collapse secondary view shortcuts before topbar crowds */
    @media (max-width: 1580px) {
      .ultra-wide-chrome {
        display: none;
      }
    }

    @media (max-width: 1360px) {
      .wide-only-chrome {
        display: none;
      }
    }

    @media (max-width: 1180px) {
      .medium-only-chrome {
        display: none;
      }
    }

    @media (max-width: 1080px) {
      .app-heading {
        position: absolute;
        inline-size: 1px;
        block-size: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
    }

    /* Tablet & Mobile (<= 900px): compact disclosure bar (zero horizontal scroll strip!) + vertical resizable stage/inspector */
    @media (max-width: 900px) {
      .desktop-only-chrome,
      .compare-studio-word {
        display: none;
      }

      .workspace,
      .workspace[data-left-mode='rail'] {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: auto minmax(0, 1fr);
      }

      .layer-panel,
      .compact-icon-rail,
      #left-panel-splitter {
        display: none !important;
      }

      .mobile-layer-bar {
        flex: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.35rem;
        padding: 0.25rem 0.5rem;
        border-block-end: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
        background: var(--en-color-surface, Canvas);
        min-inline-size: 0;
        overflow: hidden;
      }

      .mobile-layer-bar-start {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        min-inline-size: 0;
        flex: 1 1 auto;
      }

      .mobile-layer-bar-end {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        flex: none;
      }

      .stage-and-inspector,
      .stage-and-inspector[data-dock='right'] {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows:
          minmax(10rem, calc(var(--inspector-bottom-pct, 52%) - 3px))
          6px
          minmax(9rem, 1fr);
      }

      .stage-and-inspector[data-collapsed='true'] {
        grid-template-rows: minmax(0, 1fr);
      }
    }

    @media (max-width: 640px) {
      .canvas-subbar {
        flex-wrap: wrap;
        overflow-x: hidden;
        row-gap: 0.25rem;
      }

      .canvas-subbar-start,
      .canvas-subbar-end {
        flex: 0 1 auto;
        min-inline-size: 0;
        flex-wrap: wrap;
      }
    }

    @media (max-width: 560px) {
      .topbar {
        gap: 0.25rem;
        padding: 0.25rem 0.45rem;
      }

      .topbar-left,
      .topbar-right {
        gap: 0.25rem;
      }

      .app-heading {
        position: absolute;
        inline-size: 1px;
        block-size: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }

      .compare-studio-word,
      .mobile-hide-chrome {
        display: none;
      }
    }

    .suggestion-banner {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.45rem 0.75rem;
      padding: 0.4rem 0.65rem;
      border-block-end: 1px solid color-mix(in oklch, var(--en-color-action, #2563eb) 32%, transparent);
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 9%,
        var(--en-color-surface, Canvas)
      );
      font-size: 0.75rem;
      box-sizing: border-box;
      min-inline-size: 0;
    }

    .suggestion-banner-copy {
      flex: 1 1 16rem;
      display: flex;
      flex-direction: column;
      gap: 0.12rem;
      min-inline-size: 0;
    }

    .suggestion-banner-title {
      margin: 0;
      font-size: 0.75rem;
      font-weight: 650;
      color: var(--en-color-text, CanvasText);
      overflow-wrap: anywhere;
    }

    .suggestion-banner-detail {
      margin: 0;
      font-size: 0.6875rem;
      color: var(--en-color-text-muted, CanvasText);
      line-height: 1.35;
    }

    .suggestion-banner-actions {
      display: flex;
      align-items: center;
      gap: 0.3rem;
      flex-wrap: wrap;
      flex: 0 1 auto;
    }

    .suggestion-banner-actions en-button,
    .magic-element-bar en-button {
      flex: none;
      white-space: nowrap;
    }

    .magic-element-bar {
      flex: none;
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
      padding: 0.4rem 0.625rem;
      border-block-end: 1px solid color-mix(in oklch, var(--en-color-action, #2563eb) 28%, transparent);
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 7%,
        var(--en-color-surface, Canvas)
      );
      font-size: 0.75rem;
      box-sizing: border-box;
    }

    .magic-controls-row {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 0.5rem;
      min-inline-size: 0;
    }

    .magic-idea-field {
      flex: 1 1 12rem;
      min-inline-size: 9rem;
    }

    .magic-hint {
      margin: 0;
      font-size: 0.6875rem;
      line-height: 1.3;
      color: var(--en-color-text-muted, CanvasText);
    }

    .strip-resize-splitter {
      flex: none;
      block-size: 9px;
      inline-size: 100%;
      position: relative;
      z-index: 12;
      background: var(--en-color-surface, Canvas);
      --en-splitter-track-thickness: 2px;
      --en-splitter-track-color: var(--en-color-boundary, oklch(0.5 0 0 / 0.28));
    }

    .strip-resize-splitter:hover,
    .strip-resize-splitter:focus-visible {
      background: color-mix(in oklch, var(--en-color-action, #2563eb) 10%, var(--en-color-surface, Canvas));
      --en-splitter-track-color: var(--en-color-action, #2563eb);
    }

    .workflow-popover-list {
      display: grid;
      gap: 0.375rem;
      inline-size: min(21.5rem, 86vw);
      padding: 0.25rem;
    }

    button.workflow-option-row {
      appearance: none;
      font: inherit;
      color: inherit;
      text-align: start;
      inline-size: 100%;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.55rem;
      padding: 0.5rem 0.6rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      transition:
        background-color 140ms ease,
        border-color 140ms ease,
        transform 120ms ease;
    }

    button.workflow-option-row:hover {
      border-color: color-mix(in oklch, var(--en-color-action, #2563eb) 55%, var(--en-color-line));
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 7%,
        var(--en-color-surface, Canvas)
      );
    }

    button.workflow-option-row:active {
      transform: scale(0.992);
    }

    button.workflow-option-row:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: 2px;
    }

    button.workflow-option-row[data-active='true'] {
      border-color: var(--en-color-action, #2563eb);
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 11%,
        var(--en-color-surface, Canvas)
      );
    }

    .workflow-option-copy {
      display: grid;
      gap: 0.12rem;
      min-inline-size: 0;
    }

    .workflow-option-title {
      display: block;
      margin: 0;
      font-size: 0.75rem;
      font-weight: 650;
    }

    .workflow-option-desc {
      display: block;
      margin: 0;
      font-size: 0.6875rem;
      color: var(--en-color-text-muted, CanvasText);
      line-height: 1.32;
    }

    .workflow-option-pill {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-inline-size: 3.1rem;
      padding: 0.25rem 0.55rem;
      border-radius: var(--en-radius-control, 6px);
      font-size: 0.75rem;
      font-weight: 600;
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.28));
      background: var(--en-color-surface, Canvas);
      color: var(--en-color-text, CanvasText);
    }

    button.workflow-option-row[data-active='true'] .workflow-option-pill {
      border-color: var(--en-color-action, #2563eb);
      background: var(--en-color-action, #2563eb);
      color: var(--en-color-on-action, #ffffff);
    }

    .proactive-sync-banner,
    .run-feedback-banner {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem 0.75rem;
      padding: 0.42rem 0.7rem;
      border-block-end: 1px solid color-mix(in oklch, var(--en-color-action, #2563eb) 32%, transparent);
      background: color-mix(
        in oklch,
        var(--en-color-action, #2563eb) 8%,
        var(--en-color-surface, Canvas)
      );
      font-size: 0.75rem;
      box-sizing: border-box;
    }

    .run-feedback-banner[data-variant='success'] {
      border-block-end-color: oklch(0.58 0.13 152 / 0.42);
      background: color-mix(in oklch, oklch(0.65 0.13 152) 11%, var(--en-color-surface, Canvas));
    }

    .run-feedback-banner[data-variant='danger'] {
      border-block-end-color: oklch(0.58 0.2 25 / 0.45);
      background: color-mix(in oklch, oklch(0.6 0.2 25) 11%, var(--en-color-surface, Canvas));
    }

    .debug-dump-stack {
      display: grid;
      gap: 0.75rem;
      padding: 0.25rem;
    }

    .debug-dump-badges {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem;
    }

    .debug-dump-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
    }

    .debug-trace-list {
      display: grid;
      gap: 0.35rem;
      max-block-size: 13rem;
      overflow-y: auto;
    }

    .debug-trace-row {
      display: grid;
      gap: 0.15rem;
      padding: 0.42rem 0.55rem;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.2));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
      font-size: 0.72rem;
    }

    .debug-trace-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      font-weight: 650;
      font-family: var(--en-font-data-family, ui-monospace, SFMono-Regular, monospace);
    }

    .debug-dump-pre {
      margin: 0;
      padding: 0.65rem;
      max-block-size: 22rem;
      overflow: auto;
      border-radius: var(--en-radius-control, 6px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.05));
      font-family: var(--en-font-data-family, ui-monospace, SFMono-Regular, monospace);
      font-size: 0.6875rem;
      line-height: 1.45;
      white-space: pre;
    }

    #new-generation-dialog {
      --en-overlay-max-inline-size: min(39rem, 94vw);
    }

    .new-gen-dialog-body {
      display: grid;
      gap: 0.875rem;
      padding-block: 0.15rem;
    }

    .new-gen-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.625rem;
      align-items: start;
    }

    @media (max-width: 580px) {
      .new-gen-grid {
        grid-template-columns: minmax(0, 1fr);
      }
    }

    .new-gen-image-box {
      display: grid;
      gap: 0.625rem;
      padding: 0.625rem;
      border-radius: var(--en-radius-container, 8px);
      border: 1px solid var(--en-color-line, oklch(0.5 0 0 / 0.24));
      background: var(--en-color-surface-subtle, oklch(0.5 0 0 / 0.04));
    }

    .new-gen-image-preview {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      min-inline-size: 0;
    }

    .new-gen-thumb {
      flex: none;
      inline-size: 3.5rem;
      block-size: 3.5rem;
      border-radius: 6px;
      object-fit: cover;
      border: 1px solid oklch(0.5 0 0 / 0.22);
      background: var(--en-color-canvas, Canvas);
    }

    .new-gen-quick-sources {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
    }

    .new-gen-footer {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 0.5rem;
    }

    @media (prefers-reduced-motion: reduce) {
      .skip-link {
        transition: none;
      }
    }
  `;

  #store = new IdeogramCanvasStore();
  #bootstrap?: IdeogramCanvasInitialBootstrap;
  #observer?: SignalController<ReturnType<IdeogramCanvasStore['snapshot']['get']>>;
  #unsubscribeStorage?: () => void;
  #activeRunToken = 0;
  #activeAbort?: AbortController;
  #similarityTimer?: ReturnType<typeof setTimeout>;
  #lastScoredKey = '';
  #proactiveNormTimer?: ReturnType<typeof setTimeout>;
  #proactiveNormAbort?: AbortController;
  #proactiveNormScheduledSig = '';
  #proactiveNormInFlightSig: string | null = null;
  #proactiveNormInFlightPromise: Promise<PromptNormalizationResult | null> | null = null;
  #typoSyncTimer?: ReturnType<typeof setTimeout>;
  #typoSyncAbort?: AbortController;
  #sessionSaveTimer?: ReturnType<typeof setTimeout>;
  #serverValidateTimer?: ReturnType<typeof setTimeout>;
  #serverValidateAbort?: AbortController;
  #lastServerValidatedKey = '';
  #sessionHydrated = false;
  #prefsHydrated = false;
  #hydrationSeq = 0;
  #lastSavedSessionKey = '';
  #pendingSubmitFormData: FormData | null = null;
  #bypassLlmConfirmOnce = false;
  readonly #attachmentFilesByName = new Map<string, File>();

  declare contextPoint: CanvasContextPointDetail | null;
  declare gpuBackendLabel: string;
  declare savePromptTitleDraft: string;
  declare newGenStartMode: NewGenerationStartMode;
  declare newGenScaffold: BlankCanvasScaffoldId;
  declare newGenPresetId: string;
  declare newGenOperation: IdeogramOperation;
  declare newGenAspect: AspectRatioPreset;
  declare newGenStyleBranch: StyleBranch;
  declare newGenSteps: string;
  declare newGenSeed: string;
  declare newGenImageWeight: string;
  declare newGenImageIntent: StartFromImageIntent;
  declare newGenImageCandidate: NewGenerationImageCandidate | null;
  declare newGenPromptText: string;
  declare newGenExpanding: boolean;
  declare newGenError: string | null;
  declare runFeedbackBanner: RunFeedbackBannerState | null;
  declare copiedDebugDump: boolean;
  declare llmConfirmItems: readonly string[];
  declare llmConfirmHasProposal: boolean;

  constructor() {
    super();
    this.contextPoint = null;
    this.gpuBackendLabel = 'WebGPU';
    this.savePromptTitleDraft = '';
    this.newGenStartMode = 'blank';
    this.newGenScaffold = 'single-hero';
    this.newGenPresetId = 'ceramics-studio';
    this.newGenOperation = 'generate';
    this.newGenAspect = '1:1';
    this.newGenStyleBranch = 'photo';
    this.newGenSteps = '12';
    this.newGenSeed = '';
    this.newGenImageWeight = '65';
    this.newGenImageIntent = 'edit-source';
    this.newGenImageCandidate = null;
    this.newGenPromptText = '';
    this.newGenExpanding = false;
    this.newGenError = null;
    this.runFeedbackBanner = null;
    this.copiedDebugDump = false;
    this.llmConfirmItems = [];
    this.llmConfirmHasProposal = false;
    this.boardLink = null;
    this.boardSyncState = 'synced';
  }

  declare boardLink: BoardPromptLink | null;
  declare boardSyncState: BoardLinkSyncState;
  #boardSync: BoardPromptSyncController | null = null;

  #attachBoardLink(link: BoardPromptLink): void {
    this.#boardSync?.dispose();
    this.boardLink = link;
    this.boardSyncState = 'synced';
    this.#boardSync = new BoardPromptSyncController(
      link,
      this.#store.snapshot.get().studio.draft,
      (state) => {
        this.boardSyncState = state;
      },
    );
  }

  #detachBoardLink(): void {
    void this.#boardSync?.flush();
    this.#boardSync?.dispose();
    this.#boardSync = null;
    this.boardLink = null;
    stripBoardLinkParamsFromUrl();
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
    this.#sessionHydrated = false;
    this.#store = new IdeogramCanvasStore(value);
    this.#attachObserver();
    if (this.isConnected && this.hasUpdated) {
      void this.#hydrateClientWorkspaceState();
    }
    this.requestUpdate();
  }

  override connectedCallback(): void {
    this.#attachObserver();
    super.connectedCallback();
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.#handleShortcuts);
      window.addEventListener('pagehide', this.#flushPendingSessionOnPageHide);
      (
        window as unknown as {
          __IDEOGRAM_DEBUG_DUMP__?: () => Record<string, unknown>;
        }
      ).__IDEOGRAM_DEBUG_DUMP__ = () => this.#getDebugDumpPayload();
      if (this.hasUpdated) {
        void this.#hydrateClientWorkspaceState();
      }
      this.#unsubscribeStorage = subscribeWorkspaceStorageChanges((topic) => {
        if (topic === 'prompts' || topic === 'generations') {
          void this.#refreshWorkspaceStorage(false);
        }
      });
    }
  }

  protected override firstUpdated(): void {
    void this.#hydrateClientWorkspaceState();
  }

  async #waitForChildHydration(): Promise<void> {
    const childSelector = [
      'ideogram-webgpu-canvas',
      'ideogram-jit-inspector',
      'ideogram-reference-strip',
      'ideogram-coherency-panel',
      'ideogram-validation-panel',
      'ideogram-budget-meter',
    ].join(', ');
    const children = Array.from(
      this.renderRoot.querySelectorAll<HTMLElement & { updateComplete?: Promise<boolean> }>(
        childSelector,
      ),
    );
    await Promise.all(
      children.map((child) =>
        child.updateComplete ? child.updateComplete.catch(() => false) : Promise.resolve(false),
      ),
    );
    const nested: Array<Promise<boolean>> = [];
    for (const child of children) {
      if (!child.shadowRoot) continue;
      for (const grand of child.shadowRoot.querySelectorAll<
        HTMLElement & { updateComplete?: Promise<boolean> }
      >(
        'ideogram-typography-controls, ideogram-palette-extractor, ideogram-validation-panel, ideogram-budget-meter',
      )) {
        if (grand.updateComplete) {
          nested.push(grand.updateComplete.catch(() => false));
        }
      }
    }
    if (nested.length > 0) {
      await Promise.all(nested);
    }
  }

  async #hydrateClientWorkspaceState(): Promise<void> {
    if (typeof window === 'undefined') return;
    const prefs = loadCanvasUiPreferences();
    applyStudioAppearanceInBrowser(prefs.appearance);
    // Allow all SSR-rendered child components (especially <ideogram-webgpu-canvas> and
    // <ideogram-jit-inspector>) to finish hydrating against the initial SSR store snapshot
    // before mutating shared store signals with persisted client preferences or session state.
    await this.#waitForChildHydration();
    if (!this.isConnected) return;
    this.#prefsHydrated = true;
    this.#store.hydrateUiPreferences(prefs);
    this.#syncPrepaintPanelVars(prefs);
    await this.#refreshWorkspaceStorage(true);
  }

  #syncPrepaintPanelVars(prefs: ReturnType<IdeogramCanvasStore['getUiPreferences']>): void {
    if (typeof document === 'undefined') return;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--studio-prepaint-left-pct', `${prefs.leftSplitPct}%`);
    rootStyle.setProperty(
      '--studio-prepaint-inspector-right-pct',
      `${prefs.inspectorRightSplitPct}%`,
    );
    rootStyle.setProperty(
      '--studio-prepaint-inspector-bottom-pct',
      `${prefs.inspectorBottomSplitPct}%`,
    );
    rootStyle.setProperty('--studio-prepaint-strip-height', `${prefs.referenceStripHeightPx}px`);
  }

  override disconnectedCallback(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.#handleShortcuts);
      window.removeEventListener('pagehide', this.#flushPendingSessionOnPageHide);
      const win = window as unknown as { __IDEOGRAM_DEBUG_DUMP__?: unknown };
      delete win.__IDEOGRAM_DEBUG_DUMP__;
    }
    this.#unsubscribeStorage?.();
    this.#unsubscribeStorage = undefined;
    this.#boardSync?.dispose();
    this.#boardSync = null;
    if (this.#similarityTimer) clearTimeout(this.#similarityTimer);
    if (this.#proactiveNormTimer) clearTimeout(this.#proactiveNormTimer);
    this.#proactiveNormAbort?.abort();
    if (this.#typoSyncTimer) clearTimeout(this.#typoSyncTimer);
    this.#typoSyncAbort?.abort();
    if (this.#sessionSaveTimer) clearTimeout(this.#sessionSaveTimer);
    if (this.#serverValidateTimer) clearTimeout(this.#serverValidateTimer);
    this.#serverValidateAbort?.abort();
    this.#cancelActiveRun(false);
    this.#observer?.dispose();
    this.#observer = undefined;
    super.disconnectedCallback();
  }

  #getDebugDumpPayload(): Record<string, unknown> {
    return this.#store.buildDebugStateDump({
      gpuBackend: this.gpuBackendLabel,
      pageUrl: typeof window !== 'undefined' ? window.location.href : undefined,
    });
  }

  #attachObserver(): void {
    this.#observer?.dispose();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
  }

  #persistPrefs(): void {
    const prefs = this.#store.getUiPreferences();
    saveCanvasUiPreferences(prefs);
    applyStudioAppearanceInBrowser(prefs.appearance);
    this.#syncPrepaintPanelVars(prefs);
  }

  readonly #flushPendingSessionOnPageHide = (): void => {
    if (!this.#sessionSaveTimer) return;
    this.#flushActiveSession();
  };

  readonly #flushActiveSession = (): void => {
    if (!this.#sessionHydrated || typeof window === 'undefined') return;
    if (this.#sessionSaveTimer) {
      clearTimeout(this.#sessionSaveTimer);
      this.#sessionSaveTimer = undefined;
    }
    const record = this.#store.exportActiveSession();
    saveActiveCanvasSession(record);
    this.#lastSavedSessionKey = JSON.stringify({
      draft: record.draft,
      activeFrameId: record.activeFrameId,
      selectionKind: record.selectionKind,
      selectedElementId: record.selectedElementId,
      inspectorTab: record.inspectorTab,
      placeholderOverride: record.placeholderOverride,
      deconstructionMode: record.deconstructionMode,
      referenceAssets: record.referenceAssets,
    });
  };

  #scheduleSaveActiveSession(): void {
    if (!this.#sessionHydrated || typeof window === 'undefined') return;
    const record = this.#store.exportActiveSession();
    const key = JSON.stringify({
      draft: record.draft,
      activeFrameId: record.activeFrameId,
      selectionKind: record.selectionKind,
      selectedElementId: record.selectedElementId,
      inspectorTab: record.inspectorTab,
      placeholderOverride: record.placeholderOverride,
      deconstructionMode: record.deconstructionMode,
      referenceAssets: record.referenceAssets,
    });
    if (key === this.#lastSavedSessionKey) return;
    if (this.#sessionSaveTimer) clearTimeout(this.#sessionSaveTimer);
    this.#sessionSaveTimer = setTimeout(() => {
      this.#sessionSaveTimer = undefined;
      saveActiveCanvasSession(this.#store.exportActiveSession());
      this.#lastSavedSessionKey = key;
    }, 250);
  }

  async #refreshWorkspaceStorage(restoreActiveSession: boolean): Promise<void> {
    const seq = ++this.#hydrationSeq;
    const [prompts, generations] = await Promise.all([listSavedPrompts(), listStoredGenerations()]);
    if (seq !== this.#hydrationSeq) return;
    this.#store.setSavedPrompts(prompts);
    if (restoreActiveSession) {
      const sessionState = loadActiveCanvasSessionState();
      this.#store.hydrateActiveSession(
        sessionState.status === 'valid' ? sessionState.session : null,
        generations,
        { allowFormAutoActivate: sessionState.status === 'missing' },
      );
      if (typeof window !== 'undefined') {
        const requestedGenId = new URLSearchParams(window.location.search).get('generationId');
        if (requestedGenId) {
          const match = generations.find((rec) => rec.id === requestedGenId);
          if (match) {
            this.#store.activateStoredGeneration(match, { restorePrompt: true });
          }
        }
        const resolvedLink = await resolveBoardPromptLinkFromSearch(window.location.search);
        if (seq !== this.#hydrationSeq) return;
        if (resolvedLink) {
          // Continue the live board prompt so sync-back never overwrites newer board edits.
          this.#store.loadBoardPromptDraft(
            resolvedLink.artboard.draft,
            resolvedLink.link.artboardTitle,
          );
          this.#attachBoardLink(resolvedLink.link);
        }
      }
      this.#sessionHydrated = true;
      const initial = this.#store.exportActiveSession();
      this.#lastSavedSessionKey = JSON.stringify({
        draft: initial.draft,
        activeFrameId: initial.activeFrameId,
        selectionKind: initial.selectionKind,
        selectedElementId: initial.selectedElementId,
        inspectorTab: initial.inspectorTab,
        placeholderOverride: initial.placeholderOverride,
        deconstructionMode: initial.deconstructionMode,
        referenceAssets: initial.referenceAssets,
      });
    } else {
      this.#store.hydrateStoredGenerations(generations, false);
    }
  }

  protected override updated(): void {
    if (typeof window === 'undefined') return;
    this.#boardSync?.schedule(this.#store.snapshot.get().studio.draft);
    this.#scheduleSystemOneSimilarityCheck();
    this.#scheduleProactiveNormalizationCheck();
    this.#scheduleSaveActiveSession();
    this.#scheduleBackgroundServerValidation();
  }

  #scheduleBackgroundServerValidation(): void {
    if (typeof fetch === 'undefined') return;
    const snap = this.#store.snapshot.get();
    const compactPrompt = snap.studio.validation.compactPrompt;
    const operation = snap.studio.draft.operation;
    const key = `${operation}:${compactPrompt}`;
    if (!compactPrompt || key === this.#lastServerValidatedKey) return;

    if (this.#serverValidateTimer) clearTimeout(this.#serverValidateTimer);
    this.#serverValidateTimer = setTimeout(() => {
      this.#serverValidateTimer = undefined;
      void this.#runBackgroundServerValidation(key, compactPrompt, operation);
    }, 650);
  }

  async #runBackgroundServerValidation(
    key: string,
    compactPrompt: string,
    operation: IdeogramOperation,
  ): Promise<void> {
    this.#serverValidateAbort?.abort();
    const abortController = new AbortController();
    this.#serverValidateAbort = abortController;
    this.#store.setServerValidationState({
      phase: 'validating',
      errorCount: 0,
      warningCount: 0,
      lastCheckedAt: this.#store.snapshot.get().serverValidation.lastCheckedAt,
    });
    try {
      const formData = new FormData();
      const draft = this.#store.studioStore.draft.get();
      formData.set('operation', operation);
      formData.set('model', draft.generation.model);
      formData.set('width', draft.generation.width);
      formData.set('height', draft.generation.height);
      formData.set('steps', draft.generation.steps);
      formData.set('prompt_json', compactPrompt);

      const res = await fetch('/api/validate', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: formData,
        signal: abortController.signal,
      });
      if (abortController.signal.aborted) return;
      const payload = (await res.json()) as {
        readonly valid?: boolean;
        readonly errors?: readonly unknown[];
        readonly warnings?: readonly unknown[];
      };
      if (abortController.signal.aborted) return;
      this.#lastServerValidatedKey = key;
      const errorCount = Array.isArray(payload.errors) ? payload.errors.length : 0;
      const warningCount = Array.isArray(payload.warnings) ? payload.warnings.length : 0;
      this.#store.setServerValidationState({
        phase: payload.valid ? 'valid' : 'invalid',
        errorCount,
        warningCount,
        lastCheckedAt: new Date().toISOString(),
      });
    } catch {
      if (abortController.signal.aborted) return;
      this.#store.setServerValidationState({
        phase: 'offline',
        errorCount: 0,
        warningCount: 0,
        lastCheckedAt: this.#store.snapshot.get().serverValidation.lastCheckedAt,
      });
    }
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
    if (
      JSON.stringify(frame.draftAtCapture.caption) === JSON.stringify(snap.studio.draft.caption)
    ) {
      return;
    }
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

  #scheduleProactiveNormalizationCheck(): void {
    const snap = this.#store.snapshot.get();
    const { autoProposeNormalization, coherencyAdvisories, normalization } = snap;
    const currentSig = this.#store.computeCoherencySignature();

    // Clear any stale proposal that no longer matches the live draft or has 0 advisories
    if (
      normalization.pendingProposal &&
      (coherencyAdvisories.length === 0 ||
        normalization.pendingProposal.sourceSignature !== currentSig)
    ) {
      this.#store.setPendingNormalizationProposal(null);
    }

    if (
      !autoProposeNormalization ||
      coherencyAdvisories.length === 0 ||
      normalization.phase === 'normalizing'
    ) {
      if (this.#proactiveNormTimer) {
        clearTimeout(this.#proactiveNormTimer);
        this.#proactiveNormTimer = undefined;
      }
      this.#proactiveNormScheduledSig = '';
      return;
    }

    if (
      normalization.pendingProposal?.sourceSignature === currentSig ||
      normalization.dismissedProposalSignatures.includes(currentSig) ||
      this.#proactiveNormInFlightSig === currentSig ||
      this.#proactiveNormScheduledSig === currentSig
    ) {
      return;
    }

    this.#proactiveNormScheduledSig = currentSig;
    if (this.#proactiveNormTimer) clearTimeout(this.#proactiveNormTimer);
    this.#proactiveNormAbort?.abort();

    this.#proactiveNormTimer = setTimeout(() => {
      this.#proactiveNormTimer = undefined;
      const latestSnap = this.#store.snapshot.get();
      if (
        !latestSnap.autoProposeNormalization ||
        latestSnap.coherencyAdvisories.length === 0 ||
        latestSnap.normalization.phase === 'normalizing'
      ) {
        return;
      }
      const sigAtFire = this.#store.computeCoherencySignature();
      if (
        sigAtFire !== currentSig ||
        latestSnap.normalization.dismissedProposalSignatures.includes(sigAtFire)
      ) {
        return;
      }

      const abortController = new AbortController();
      this.#proactiveNormAbort = abortController;
      this.#proactiveNormInFlightSig = sigAtFire;
      this.#store.setProactiveNormalizationBusy(true);
      const startedAt = performance.now();

      const promise = (async (): Promise<PromptNormalizationResult | null> => {
        try {
          const response = await fetch('/api/ollama/normalize', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              draft: latestSnap.studio.draft,
              advisories: latestSnap.coherencyAdvisories,
              removedElements: latestSnap.ledger.removedElements,
              allowFallback: true,
            }),
            signal: abortController.signal,
          });
          const durationMs = Math.round(performance.now() - startedAt);
          if (!response.ok) {
            this.#store.recordDiagnosticTrace({
              kind: 'ollama',
              method: 'POST',
              endpoint: '/api/ollama/normalize (proactive)',
              httpStatus: response.status,
              durationMs,
              summary: `Proactive normalization returned HTTP ${response.status}`,
            });
            return null;
          }
          const payload = (await response.json()) as PromptNormalizationResult;
          this.#store.recordDiagnosticTrace({
            kind: 'ollama',
            method: 'POST',
            endpoint: '/api/ollama/normalize (proactive)',
            httpStatus: response.status,
            durationMs,
            summary: `Prepared sync proposal (${payload.changedFields.length} field${payload.changedFields.length === 1 ? '' : 's'}) via ${payload.model}`,
            detail: {
              provider: payload.provider,
              changedFields: payload.changedFields,
              summaryOfChanges: payload.summaryOfChanges,
            },
          });

          if (abortController.signal.aborted) return null;
          if (this.#store.computeCoherencySignature() !== sigAtFire) return null;

          if (payload.changedFields.length > 0) {
            const triggerReason = latestSnap.coherencyAdvisories.some(
              (a) => a.kind === 'instruction-edit-desync',
            )
              ? 'spatial-edit'
              : 'coherency';
            this.#store.setPendingNormalizationProposal({
              id: `prop-${Date.now()}`,
              sourceSignature: sigAtFire,
              triggerReason,
              result: payload,
              createdAt: new Date().toISOString(),
            });
          } else {
            this.#store.setProactiveNormalizationBusy(false);
          }
          return payload;
        } catch {
          this.#store.setProactiveNormalizationBusy(false);
          return null;
        } finally {
          if (this.#proactiveNormInFlightSig === sigAtFire) {
            this.#proactiveNormInFlightSig = null;
            this.#proactiveNormInFlightPromise = null;
          }
        }
      })();

      this.#proactiveNormInFlightPromise = promise;
    }, 700);
  }

  readonly #handleShortcuts = (event: KeyboardEvent): void => {
    const path = event.composedPath();
    const typing = path.some((node) => {
      if (!(node instanceof HTMLElement)) return false;
      const tag = node.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable;
    });

    const key = event.key.toLowerCase();
    const mod = event.metaKey || event.ctrlKey;

    if (mod && key === 's') {
      event.preventDefault();
      void this.#handleQuickSavePrompt();
      return;
    }

    if (!typing && mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) {
        this.#store.redo();
      } else {
        this.#store.undo();
      }
      return;
    }

    if (!typing && mod && key === 'y') {
      event.preventDefault();
      this.#store.redo();
      return;
    }

    if (!typing && event.altKey && !mod && key === 'd') {
      event.preventDefault();
      this.#store.toggleDebugUi();
      this.#persistPrefs();
      return;
    }

    if (typing || mod || event.altKey) return;

    if (key === 'v') this.#store.setActiveTool('select');
    else if (key === 'o') this.#store.setActiveTool('draw-obj');
    else if (key === 't') this.#store.setActiveTool('draw-text');
    else if (key === 'm') this.#store.setActiveTool('magic-element');
    else if (key === 'i') this.#store.setActiveTool('eyedropper');
    else if (key === 'h') this.#store.setActiveTool('pan');
    else if (key === 'l') {
      this.#store.toggleBBoxTags();
      this.#persistPrefs();
    } else if (key === 'g') {
      this.#store.toggleTextPreview();
      this.#persistPrefs();
    } else if (event.key === '[') {
      this.#store.toggleLeftPanelMode();
      this.#persistPrefs();
    } else if (event.key === '\\') {
      this.#store.toggleInspectorCollapsed();
      this.#persistPrefs();
    }
  };

  async #commitCompletedGeneration(
    pkg: IdeogramIntrospectionPackage,
    draftSnapshot: IdeogramCanvasSnapshot['studio']['draft'],
  ): Promise<void> {
    this.#store.recordGenerationPackage(pkg, draftSnapshot);
    const sync = this.#boardSync;
    const archived = await archiveGenerationToStorage(
      pkg,
      draftSnapshot,
      'canvas',
      sync?.provenance,
    );
    if (archived.imageDataUrl) {
      this.#store.recordGenerationPackage(pkg, draftSnapshot, archived.imageDataUrl);
    }
    if (sync) await sync.recordGeneration(pkg, archived.imageDataUrl);
    const allGenerations = await listStoredGenerations();
    this.#store.hydrateStoredGenerations(allGenerations, false);
    this.#flushActiveSession();
  }

  readonly #handleQuickSavePrompt = async (): Promise<void> => {
    const snap = this.#store.snapshot.get();
    const existing = snap.activeSavedPromptId
      ? snap.savedPrompts.find((p) => p.id === snap.activeSavedPromptId)
      : undefined;
    const defaultTitle =
      this.savePromptTitleDraft.trim() ||
      existing?.title ||
      this.#derivePromptTitle(snap.studio.draft.caption.highLevelDescription);

    const saved = await savePromptToStorage({
      id: existing?.id,
      title: defaultTitle,
      draft: snap.studio.draft,
      compactPrompt: snap.studio.validation.compactPrompt,
      prettyPrompt: snap.studio.validation.prettyPrompt,
      compactChars: snap.studio.validation.stats.compactChars,
      estimatedTokens: snap.studio.validation.stats.estimatedTokens,
    });
    this.savePromptTitleDraft = saved.title;
    const all = await listSavedPrompts();
    this.#store.setSavedPrompts(all);
    this.#store.setActiveSavedPromptId(saved.id);
    this.#store.studioStore.setRunState(
      this.#store.studioStore.snapshot.get().runState,
      `Saved prompt "${saved.title}".`,
    );
  };

  readonly #handleSaveAsNewPrompt = async (): Promise<void> => {
    const snap = this.#store.snapshot.get();
    const title =
      this.savePromptTitleDraft.trim() ||
      this.#derivePromptTitle(snap.studio.draft.caption.highLevelDescription);

    const saved = await savePromptToStorage({
      title,
      draft: snap.studio.draft,
      compactPrompt: snap.studio.validation.compactPrompt,
      prettyPrompt: snap.studio.validation.prettyPrompt,
      compactChars: snap.studio.validation.stats.compactChars,
      estimatedTokens: snap.studio.validation.stats.estimatedTokens,
    });
    this.savePromptTitleDraft = '';
    const all = await listSavedPrompts();
    this.#store.setSavedPrompts(all);
    this.#store.setActiveSavedPromptId(saved.id);
    this.#store.studioStore.setRunState(
      this.#store.studioStore.snapshot.get().runState,
      `Saved prompt "${saved.title}" to your library.`,
    );
  };

  #derivePromptTitle(narrative: string): string {
    const trimmed = narrative.trim();
    if (!trimmed) return 'Untitled Prompt';
    return trimmed.length > 42 ? `${trimmed.slice(0, 42).trim()}…` : trimmed;
  }

  #downloadTextFile(filename: string, content: string): void {
    if (typeof document === 'undefined') return;
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  #closeDrawer(id: string): void {
    const overlay = this.renderRoot.querySelector<EnOverlayElement>(`#${id}`);
    if (overlay) {
      overlay.open = false;
    }
  }

  async #enrichFormDataWithRetainedFiles(
    formData: FormData,
    draft: IdeogramCanvasSnapshot['studio']['draft'],
  ): Promise<{ readonly hydratedFromUrls: number; readonly usedSyntheticPlaceholder: boolean }> {
    const snap = this.#store.snapshot.get();
    const sources: HydratableAssetSource[] = [];
    for (const asset of snap.referenceAssets) {
      sources.push({
        fileName: asset.fileName ?? `${asset.id}.png`,
        imageUrl: asset.imageUrl,
        mimeType: asset.mimeType,
      });
    }
    for (const frame of snap.placeholderFrames) {
      sources.push({
        fileName: `${frame.id}.png`,
        imageUrl: frame.imageUrl,
        mimeType: 'image/png',
      });
    }
    for (const rec of snap.storedGenerations) {
      const url = rec.imageDataUrl ?? rec.introspection.imageUrl;
      if (url) {
        sources.push({
          fileName: `${rec.id}.png`,
          imageUrl: url,
          mimeType: 'image/png',
        });
      }
    }
    const result = await hydrateFormDataAttachments({
      formData,
      draft,
      retainedFilesByName: this.#attachmentFilesByName,
      assetSources: sources,
    });
    return {
      hydratedFromUrls: result.hydratedFromUrls,
      usedSyntheticPlaceholder: result.usedSyntheticPlaceholder,
    };
  }

  #cancelActiveRun(announce = false): void {
    this.#activeRunToken += 1;
    this.#activeAbort?.abort();
    this.#activeAbort = undefined;
    if (announce) {
      this.#store.studioStore.setRunState(
        { phase: 'idle', jobId: null, progress: null, errorMessage: null },
        'Stopped waiting for generation.',
      );
    }
  }

  #getActiveLlmChangesSummary(): {
    readonly items: readonly string[];
    readonly hasReadyProposal: boolean;
  } {
    const snap = this.#store.snapshot.get();
    const items: string[] = [];
    if (snap.normalization.phase === 'normalizing' || snap.normalization.proactiveBusy) {
      items.push('Automatic prompt consistency update is currently running.');
    }
    if (snap.normalization.pendingProposal) {
      items.push('A suggested AI prompt update is waiting for your approval.');
    }
    if (snap.magicElementBusy) {
      items.push('Magic Item / Text placement is still generating element details.');
    }
    if (snap.typographySyncStatus?.phase === 'syncing' || this.#typoSyncTimer !== undefined) {
      items.push('Typography changes are still being synced into the prompt.');
    }
    if (this.newGenExpanding) {
      items.push('Prompt expansion is still in progress.');
    }
    return {
      items,
      hasReadyProposal: snap.normalization.pendingProposal !== null,
    };
  }

  #openLlmConfirmDialog(items: readonly string[], hasReadyProposal: boolean): void {
    this.llmConfirmItems = items;
    this.llmConfirmHasProposal = hasReadyProposal;
    void this.updateComplete.then(() => {
      const dialog = this.renderRoot.querySelector<HTMLElement & { show?: () => void }>(
        '#llm-active-confirm-dialog',
      );
      dialog?.show?.();
    });
  }

  #closeLlmConfirmDialog(): void {
    const dialog = this.renderRoot.querySelector<HTMLElement & { hide?: () => void }>(
      '#llm-active-confirm-dialog',
    );
    dialog?.hide?.();
  }

  readonly #handleFormSubmit = async (
    event: CustomEvent<IdeogramFormSubmitDetail>,
  ): Promise<void> => {
    if (this.#bypassLlmConfirmOnce) {
      this.#bypassLlmConfirmOnce = false;
    } else {
      const activeLlm = this.#getActiveLlmChangesSummary();
      if (activeLlm.items.length > 0) {
        this.#pendingSubmitFormData = event.detail.formData;
        this.#openLlmConfirmDialog(activeLlm.items, activeLlm.hasReadyProposal);
        return;
      }
    }

    this.#pendingSubmitFormData = null;
    this.#cancelActiveRun(false);
    const runToken = ++this.#activeRunToken;
    const abortController = new AbortController();
    this.#activeAbort = abortController;
    this.runFeedbackBanner = null;

    const formData = event.detail.formData;
    formData.set('wait', 'false');

    const draftSnapshot = structuredClone(this.#store.studioStore.draft.get());
    const validationSnapshot = this.#store.studioStore.validation.get();
    const startedAt = performance.now();

    this.#store.studioStore.setRunState(
      { phase: 'submitting', jobId: null, progress: null, errorMessage: null },
      'Preparing request and attached images…',
    );

    const { usedSyntheticPlaceholder, hydratedFromUrls } =
      await this.#enrichFormDataWithRetainedFiles(formData, draftSnapshot);
    if (runToken !== this.#activeRunToken) return;

    try {
      const response = await fetch('/api/generate', {
        method: 'POST',
        body: formData,
        headers: { Accept: 'application/json' },
        signal: abortController.signal,
      });
      const durationMs = Math.round(performance.now() - startedAt);

      if (runToken !== this.#activeRunToken) return;

      const payload = (await response.json()) as GenerateAsyncAcceptedResponse & {
        readonly errors?: readonly { message: string }[];
      };

      if (!response.ok) {
        const message =
          payload.error ??
          payload.errors?.map((e) => e.message).join(' ') ??
          `Request failed with HTTP ${response.status}.`;
        this.#store.recordDiagnosticTrace({
          kind: 'generate',
          method: 'POST',
          endpoint: '/api/generate',
          httpStatus: response.status,
          durationMs,
          summary: `Failed (${draftSnapshot.operation}): ${message}`,
          detail: payload,
        });
        this.#store.studioStore.setRunState(
          { phase: 'failed', jobId: null, progress: null, errorMessage: message },
          message,
        );
        this.runFeedbackBanner = {
          variant: 'danger',
          title: `Could not complete request (HTTP ${response.status})`,
          detail: message,
        };
        return;
      }

      if (payload.status === 'described' && payload.describe) {
        const firstDescription = payload.describe.descriptions[0] ?? '';
        this.#store.recordDiagnosticTrace({
          kind: 'generate',
          method: 'POST',
          endpoint: '/api/generate',
          httpStatus: response.status,
          durationMs,
          summary: `Described image (${payload.describe.descriptions.length} result${payload.describe.descriptions.length === 1 ? '' : 's'})`,
          detail: payload.describe,
        });
        this.#store.studioStore.setRunState(
          { phase: 'idle', jobId: null, progress: null, errorMessage: null },
          firstDescription ? 'Generated scene description from image.' : 'Image analysis finished.',
        );
        this.runFeedbackBanner = {
          variant: 'success',
          title: 'Image Description Ready',
          detail:
            firstDescription || 'The image was analyzed, but no text description was returned.',
          describedText: firstDescription || undefined,
        };
        return;
      }

      if (payload.status === 'compiled') {
        const compiledOp = payload.operation ?? draftSnapshot.operation;
        const compiledAttachments = payload.attachments ?? draftSnapshot.attachments;
        const compiledStats = payload.stats ?? validationSnapshot.stats;
        const totalAttachments =
          compiledAttachments.referenceImages.length +
          (compiledAttachments.maskImage ? 1 : 0) +
          compiledAttachments.styleReferenceImages.length +
          compiledAttachments.characterReferenceImages.length;

        const envelopeRecord: CompiledApiEnvelopeRecord = {
          compiledAt: new Date().toISOString(),
          httpStatus: response.status,
          durationMs,
          operation: compiledOp,
          model: payload.model,
          width: payload.width,
          height: payload.height,
          steps: payload.steps,
          attachments: compiledAttachments,
          stats: compiledStats,
          warnings: payload.warnings ?? validationSnapshot.warnings,
          prettyPrompt: payload.prettyPrompt ?? validationSnapshot.prettyPrompt,
          compactPrompt: payload.compactPrompt ?? validationSnapshot.compactPrompt,
          caption: payload.caption ?? validationSnapshot.caption,
          extendedApi: payload.extendedApi ?? validationSnapshot.generation?.extendedApi,
          hasSyntheticAttachments: usedSyntheticPlaceholder,
        };

        this.#store.recordDiagnosticTrace({
          kind: 'generate',
          method: 'POST',
          endpoint: '/api/generate',
          httpStatus: response.status,
          durationMs,
          summary: `Prepared ${compiledOp} request (${compiledStats.compactChars}c, ${totalAttachments} attachment${totalAttachments === 1 ? '' : 's'}, ${hydratedFromUrls} hydrated from URL)`,
          detail: envelopeRecord,
        });

        this.#store.studioStore.recordCompiledEnvelope(envelopeRecord);
        this.#store.select({ kind: 'json' });
        this.runFeedbackBanner = {
          variant: 'success',
          title: `Prepared ${WORKFLOW_OPERATION_LABELS[compiledOp]} Request`,
          detail: `Validated prompt (${compiledStats.compactChars.toLocaleString('en-US')} chars) with ${totalAttachments} attached image${totalAttachments === 1 ? '' : 's'}. Set IDEOGRAM_API_KEY on the server to render ${WORKFLOW_OPERATION_LABELS[compiledOp]} directly here, or copy the ready request below.`,
          showInspectEnvelope: true,
          showSwitchToCreate: true,
        };
        await this.updateComplete;
        this.renderRoot
          .querySelector<IdeogramJitInspector>('ideogram-jit-inspector')
          ?.scrollToTop();
        return;
      }

      if (payload.status === 'done' && payload.result) {
        this.#store.recordDiagnosticTrace({
          kind: 'generate',
          method: 'POST',
          endpoint: '/api/generate',
          httpStatus: response.status,
          durationMs,
          summary: `Generated image ${payload.result.imageId} (${payload.result.sourceProvider ?? 'server'})`,
        });
        await this.#commitCompletedGeneration(payload.result, draftSnapshot);
        return;
      }

      const jobId = payload.jobId;
      if (!jobId) {
        const msg = 'Server did not return a DiffusionBear job ID.';
        this.#store.recordDiagnosticTrace({
          kind: 'generate',
          method: 'POST',
          endpoint: '/api/generate',
          httpStatus: response.status,
          durationMs,
          summary: msg,
          detail: payload,
        });
        this.#store.studioStore.setRunState({
          phase: 'failed',
          jobId: null,
          progress: null,
          errorMessage: msg,
        });
        this.runFeedbackBanner = {
          variant: 'danger',
          title: 'Missing job ID',
          detail: msg,
        };
        return;
      }

      this.#store.recordDiagnosticTrace({
        kind: 'generate',
        method: 'POST',
        endpoint: '/api/generate',
        httpStatus: response.status,
        durationMs,
        summary: `Accepted DiffusionBear job ${jobId} (${payload.width}×${payload.height}, ${payload.steps} steps)`,
      });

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

        const pollStart = performance.now();
        const pollResp = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
          headers: { Accept: 'application/json' },
          signal: abortController.signal,
        });
        const jobStatus = (await pollResp.json()) as GenerationJobStatusResponse;

        if (runToken !== this.#activeRunToken) return;

        if (!pollResp.ok || jobStatus.status === 'error' || jobStatus.status === 'cancelled') {
          const rawErr = jobStatus.error ?? `Job ${jobId} ended with status ${jobStatus.status}.`;
          this.#store.recordDiagnosticTrace({
            kind: 'job',
            method: 'GET',
            endpoint: `/api/jobs/${jobId}`,
            httpStatus: pollResp.status,
            durationMs: Math.round(performance.now() - pollStart),
            summary: `Job ${jobStatus.status}: ${rawErr}`,
          });
          this.#store.studioStore.setRunState(
            { phase: 'failed', jobId, progress: null, errorMessage: rawErr },
            rawErr,
          );
          this.runFeedbackBanner = {
            variant: 'danger',
            title: `Generation ${jobStatus.status}`,
            detail: rawErr,
          };
          return;
        }

        if (jobStatus.status === 'done' && jobStatus.imageId) {
          this.#store.recordDiagnosticTrace({
            kind: 'job',
            method: 'GET',
            endpoint: `/api/jobs/${jobId}`,
            httpStatus: pollResp.status,
            durationMs: Math.round(performance.now() - pollStart),
            summary: `Completed image ${jobStatus.imageId} (seed ${jobStatus.seed ?? 'random'})`,
          });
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
          await this.#commitCompletedGeneration(pkg, draftSnapshot);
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
      this.#store.recordDiagnosticTrace({
        kind: 'generate',
        method: 'POST',
        endpoint: '/api/generate',
        httpStatus: null,
        durationMs: Math.round(performance.now() - startedAt),
        summary: `Network error: ${message}`,
      });
      this.#store.studioStore.setRunState(
        { phase: 'failed', jobId: null, progress: null, errorMessage: message },
        message,
      );
      this.runFeedbackBanner = {
        variant: 'danger',
        title: 'Generation request failed',
        detail: message,
      };
    }
  };

  readonly #handleNormalizeRequest = async (
    event: CustomEvent<NormalizeRequestDetail>,
  ): Promise<void> => {
    const snap = this.#store.snapshot.get();
    const currentSig = this.#store.computeCoherencySignature();

    // Reuse an already-prepared proactive proposal for the exact same state (zero duplicate LLM call)
    if (
      !event.detail.focusAdvisoryId &&
      snap.normalization.pendingProposal &&
      snap.normalization.pendingProposal.sourceSignature === currentSig
    ) {
      this.#store.acceptPendingNormalizationProposal();
      return;
    }

    // Reuse an in-flight proactive request for the same state if already running
    if (
      !event.detail.focusAdvisoryId &&
      this.#proactiveNormInFlightSig === currentSig &&
      this.#proactiveNormInFlightPromise
    ) {
      this.#store.setNormalizationPhase('normalizing');
      const inFlightResult = await this.#proactiveNormInFlightPromise;
      if (inFlightResult && this.#store.computeCoherencySignature() === currentSig) {
        this.#store.applyNormalizationResult(inFlightResult);
        return;
      }
    }

    // Otherwise cancel any pending proactive debounce and execute direct normalization
    if (this.#proactiveNormTimer) {
      clearTimeout(this.#proactiveNormTimer);
      this.#proactiveNormTimer = undefined;
    }
    this.#proactiveNormAbort?.abort();
    this.#store.setNormalizationPhase('normalizing');
    const startedAt = performance.now();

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
      const durationMs = Math.round(performance.now() - startedAt);

      const payload = (await response.json()) as PromptNormalizationResult & {
        readonly error?: string;
      };

      if (!response.ok) {
        this.#store.recordDiagnosticTrace({
          kind: 'ollama',
          method: 'POST',
          endpoint: '/api/ollama/normalize',
          httpStatus: response.status,
          durationMs,
          summary: payload.error ?? `Ollama normalization failed (HTTP ${response.status})`,
        });
        this.#store.setNormalizationPhase(
          'failed',
          payload.error ?? `Ollama normalization failed (HTTP ${response.status}).`,
        );
        return;
      }

      this.#store.recordDiagnosticTrace({
        kind: 'ollama',
        method: 'POST',
        endpoint: '/api/ollama/normalize',
        httpStatus: response.status,
        durationMs,
        summary: `Applied normalization (${payload.changedFields.length} fields) via ${payload.model}`,
      });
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

  readonly #handleTypographyChange = (event: CustomEvent<TypographyChangeEventDetail>): void => {
    const { elementId, patch, syncBBox } = event.detail;
    const updated = this.#store.updateElementTypography(elementId, patch, { syncBBox });
    if (!updated) return;

    this.#store.setTypographySyncStatus({
      elementId,
      phase: 'syncing',
    });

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
    const draft = this.#store.studioStore.draft.get();
    const element = draft.caption.elements.find((e) => e.id === elementId);
    if (!element || element.type !== 'text') return;

    const abortController = new AbortController();
    this.#typoSyncAbort = abortController;
    this.#store.setTypographySyncStatus({ elementId, phase: 'syncing' });
    const startedAt = performance.now();

    try {
      const response = await fetch('/api/ollama/sync-typography', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          draft,
          elementId,
          typography: element.typography,
          allowFallback: true,
        }),
        signal: abortController.signal,
      });
      const durationMs = Math.round(performance.now() - startedAt);
      if (abortController.signal.aborted) return;

      const payload = (await response.json()) as TypographyPromptSyncResult & {
        readonly error?: string;
      };
      if (!response.ok) {
        this.#store.recordDiagnosticTrace({
          kind: 'ollama',
          method: 'POST',
          endpoint: '/api/ollama/sync-typography',
          httpStatus: response.status,
          durationMs,
          summary: payload.error ?? `Typography sync failed (HTTP ${response.status})`,
        });
        this.#store.setTypographySyncStatus({
          elementId,
          phase: 'failed',
          errorMessage: payload.error ?? `HTTP ${response.status}`,
        });
        return;
      }

      this.#store.recordDiagnosticTrace({
        kind: 'ollama',
        method: 'POST',
        endpoint: '/api/ollama/sync-typography',
        httpStatus: response.status,
        durationMs,
        summary: `Typography synced via ${payload.model}: ${payload.summary}`,
      });
      this.#store.applyTypographyPromptSync(elementId, payload.desc, {
        provider: payload.provider,
        model: payload.model,
        summary: payload.summary,
      });
    } catch (error) {
      if (abortController.signal.aborted) return;
      this.#store.setTypographySyncStatus({
        elementId,
        phase: 'failed',
        errorMessage: error instanceof Error ? error.message : 'Typography sync failed.',
      });
    }
  }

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

    if (action === 'undo-edit') {
      this.#store.undo();
    } else if (action === 'redo-edit') {
      this.#store.redo();
    } else if (action === 'add-obj-at-point') {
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
    } else if (action === 'toggle-debug-ui') {
      this.#store.toggleDebugUi();
      this.#persistPrefs();
    } else if (action === 'toggle-bbox-tags') {
      this.#store.toggleBBoxTags();
      this.#persistPrefs();
    } else if (action === 'toggle-text-preview') {
      this.#store.toggleTextPreview();
      this.#persistPrefs();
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
    this.#store.beginHistoryTransaction('Load ceramics sample plate');
    try {
      const snap = this.#store.snapshot.get();
      if (
        snap.studio.presetId !== 'ceramics-studio' ||
        snap.studio.draft.caption.elements.length === 0
      ) {
        this.#store.loadPreset('ceramics-studio');
      }
      const baseDraft = this.#store.studioStore.draft.get();
      this.#store.placeReferenceFrame(
        {
          id: 'sample-ceramics-workbench',
          label: 'Ceramics Reference Generation (1024×1024)',
          imageUrl: '/samples/ceramics-studio-reference.jpg',
          width: 1024,
          height: 1024,
          draftAtCapture: baseDraft,
          introspection: null,
          isSyntheticDemo: true,
        },
        'Load ceramics sample plate',
      );
    } finally {
      this.#store.endHistoryTransaction();
    }
  };

  readonly #handleUploadPlaceholderFile = (event: Event): void => {
    const input = event.currentTarget as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    if (files.length === 0) return;
    void this.#importReferenceFiles(files, { makeActivePlate: true });
    input.value = '';
  };

  async #readImageDimensions(
    imageUrl: string,
    fallbackWidth = 1024,
    fallbackHeight = 1024,
  ): Promise<{ readonly width: number; readonly height: number }> {
    if (typeof Image === 'undefined') {
      return { width: fallbackWidth, height: fallbackHeight };
    }
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        resolve({
          width: img.naturalWidth > 0 ? img.naturalWidth : fallbackWidth,
          height: img.naturalHeight > 0 ? img.naturalHeight : fallbackHeight,
        });
      };
      img.onerror = () => resolve({ width: fallbackWidth, height: fallbackHeight });
      img.src = imageUrl;
    });
  }

  async #importReferenceFiles(
    files: readonly File[],
    options: {
      readonly makeActivePlate?: boolean;
      readonly initialRoles?: readonly CanvasReferenceRole[];
    } = {},
  ): Promise<void> {
    const curDraft = this.#store.studioStore.draft.get();
    const fallbackW = Number.parseInt(curDraft.generation.width, 10) || 1024;
    const fallbackH = Number.parseInt(curDraft.generation.height, 10) || 1024;

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]!;
      this.#attachmentFilesByName.set(file.name, file);
      const objectUrl = URL.createObjectURL(file);
      const [dims, palette] = await Promise.all([
        this.#readImageDimensions(objectUrl, fallbackW, fallbackH),
        extractDominantHexPaletteFromImageUrl(objectUrl, 6),
      ]);
      this.#store.upsertReferenceAsset(
        {
          id: `upload-${Date.now()}-${i}`,
          label: file.name,
          fileName: file.name,
          imageUrl: objectUrl,
          width: dims.width,
          height: dims.height,
          mimeType: file.type || 'image/png',
          sizeBytes: file.size,
          sourceKind: 'upload',
          extractedPalette: palette,
          draftAtCapture: curDraft,
        },
        {
          makeActivePlate: i === 0 ? (options.makeActivePlate ?? true) : false,
          initialRoles: options.initialRoles,
        },
      );
    }
  }

  readonly #handleExtractAssetPalette = async (
    event: CustomEvent<ExtractAssetPaletteEventDetail>,
  ): Promise<void> => {
    const { assetId, target } = event.detail;
    const asset = this.#store.snapshot.get().referenceAssets.find((a) => a.id === assetId);
    if (!asset) return;

    const extracted = await extractDominantHexPaletteFromImageUrl(asset.imageUrl, 6);
    if (extracted.length > 0) {
      this.#store.setReferenceExtractedPalette(asset.id, extracted);
    }
    this.#store.applyExtractedPaletteFromAsset(asset.id, target);
  };

  readonly #handleAttachmentFilesSelected = async (
    event: CustomEvent<AttachmentFilesSelectedDetail>,
  ): Promise<void> => {
    const { slot, files } = event.detail;
    const items: {
      readonly id: string;
      readonly meta: IdeogramUploadedFileMeta;
      readonly imageUrl: string;
      readonly width: number;
      readonly height: number;
      readonly extractedPalette: readonly string[];
    }[] = [];

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]!;
      this.#attachmentFilesByName.set(file.name, file);
      const imageUrl = URL.createObjectURL(file);
      const [dims, extractedPalette] = await Promise.all([
        this.#readImageDimensions(imageUrl),
        extractDominantHexPaletteFromImageUrl(imageUrl, 6),
      ]);
      items.push({
        id: `attach-${slot}-${Date.now()}-${i}`,
        meta: {
          name: file.name,
          mimeType: file.type || 'image/png',
          sizeBytes: file.size,
        },
        imageUrl,
        width: dims.width,
        height: dims.height,
        extractedPalette,
      });
    }

    this.#store.ingestUploadedAttachmentFiles(slot, items);
  };

  #syncNewGenerationDefaultsFromDraft(startMode?: NewGenerationStartMode): void {
    const snap = this.#store.snapshot.get();
    const draft = snap.studio.draft;
    const mode = startMode ?? this.newGenStartMode;
    this.newGenStartMode = mode;
    this.newGenPresetId = snap.studio.presetId || 'ceramics-studio';
    this.newGenAspect =
      draft.generation.aspectPreset === 'custom' ? '1:1' : draft.generation.aspectPreset;
    this.newGenStyleBranch = draft.caption.styleBranch;
    this.newGenSteps = draft.generation.steps || '12';
    this.newGenSeed = draft.generation.seed;
    this.newGenImageWeight = draft.generation.imageWeight || '65';

    if (mode === 'image') {
      this.newGenImageIntent = 'edit-source';
      this.newGenOperation = 'edit';
      if (!this.newGenImageCandidate) {
        const activeAsset = snap.referenceAssets[0];
        if (activeAsset) {
          this.newGenImageCandidate = {
            id: activeAsset.id,
            label: activeAsset.label,
            fileName: activeAsset.fileName,
            imageUrl: activeAsset.imageUrl,
            width: activeAsset.width,
            height: activeAsset.height,
            mimeType: activeAsset.mimeType,
            sizeBytes: activeAsset.sizeBytes,
            sourceKind: activeAsset.sourceKind,
            extractedPalette: activeAsset.extractedPalette,
          };
        } else {
          void this.#selectSampleForNewGen();
        }
      }
    } else {
      this.newGenOperation = 'generate';
    }
  }

  #openNewGenerationDialog(startMode?: NewGenerationStartMode): void {
    this.#syncNewGenerationDefaultsFromDraft(startMode);
    const dialog = this.renderRoot.querySelector<EnOverlayElement>('#new-generation-dialog');
    if (dialog) {
      dialog.open = true;
    }
  }

  async #selectSampleForNewGen(): Promise<void> {
    const sampleUrl = '/samples/ceramics-studio-reference.jpg';
    const palette = await extractDominantHexPaletteFromImageUrl(sampleUrl, 6);
    const ceramicsPreset = IDEOGRAM_STARTER_PRESETS.find((p) => p.id === 'ceramics-studio');
    this.newGenImageCandidate = {
      id: 'sample-ceramics-workbench',
      label: 'Ceramics Reference Generation (1024×1024)',
      fileName: 'ceramics-studio-reference.jpg',
      imageUrl: sampleUrl,
      width: 1024,
      height: 1024,
      mimeType: 'image/jpeg',
      sizeBytes: 262_144,
      sourceKind: 'sample',
      extractedPalette: palette.length > 0 ? palette : ['#1E1915', '#5C4738', '#C48F5A', '#D9CBB8'],
      draftAtCapture: ceramicsPreset?.createDraft(),
    };
  }

  readonly #handleNewGenFileChange = async (event: Event): Promise<void> => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.#attachmentFilesByName.set(file.name, file);
    const objectUrl = URL.createObjectURL(file);
    const [dims, palette] = await Promise.all([
      this.#readImageDimensions(objectUrl),
      extractDominantHexPaletteFromImageUrl(objectUrl, 6),
    ]);
    this.newGenImageCandidate = {
      id: `newgen-upload-${Date.now()}`,
      label: file.name,
      fileName: file.name,
      imageUrl: objectUrl,
      width: dims.width,
      height: dims.height,
      mimeType: file.type || 'image/png',
      sizeBytes: file.size,
      sourceKind: 'upload',
      extractedPalette: palette,
    };
    input.value = '';
  };

  #setNewGenImageIntent(intent: StartFromImageIntent): void {
    this.newGenImageIntent = intent;
    if (intent === 'edit-source') {
      this.newGenOperation = 'edit';
    } else if (intent === 'remix-source') {
      this.newGenOperation = 'remix';
    } else {
      this.newGenOperation = 'generate';
    }
  }

  readonly #handlePaletteImageUploaded = async (
    event: CustomEvent<PaletteExtractorUploadDetail>,
  ): Promise<void> => {
    const { file, imageUrl, extractedPalette, attachAsStyleRef } = event.detail;
    this.#attachmentFilesByName.set(file.name, file);
    if (!attachAsStyleRef) return;
    const dims = await this.#readImageDimensions(imageUrl);
    this.#store.upsertReferenceAsset(
      {
        id: `palette-upload-${Date.now()}`,
        label: file.name.replace(/\.(png|jpe?g|webp)$/i, ''),
        fileName: file.name,
        imageUrl,
        width: dims.width,
        height: dims.height,
        mimeType: file.type || 'image/png',
        sizeBytes: file.size,
        sourceKind: 'upload',
        extractedPalette,
        draftAtCapture: this.#store.studioStore.draft.get(),
      },
      {
        makeActivePlate: false,
        initialRoles: ['style-ref'],
      },
    );
  };

  #buildLocalFallbackMagicElement(
    kind: 'obj' | 'text',
    idea: string,
    bbox?: IdeogramBBox,
  ): MagicElementResult['element'] {
    const draft = this.#store.studioStore.draft.get();
    const existingBoxes = draft.caption.elements
      .map((el) => parseElementBBox(el))
      .filter((b): b is IdeogramBBox => b !== null);

    const candidates: readonly IdeogramBBox[] =
      kind === 'text'
        ? [
            [60, 140, 210, 860],
            [790, 140, 940, 860],
            [120, 80, 270, 560],
          ]
        : [
            [260, 260, 740, 740],
            [240, 80, 780, 440],
            [240, 560, 780, 920],
            [120, 320, 520, 680],
          ];

    let chosenBBox: IdeogramBBox = bbox ?? candidates[0]!;
    if (!bbox) {
      let bestOverlap = Number.POSITIVE_INFINITY;
      for (const cand of candidates) {
        let totalOverlap = 0;
        for (const ex of existingBoxes) {
          const iy = Math.max(0, Math.min(cand[2], ex[2]) - Math.max(cand[0], ex[0]));
          const ix = Math.max(0, Math.min(cand[3], ex[3]) - Math.max(cand[1], ex[1]));
          totalOverlap += iy * ix;
        }
        if (totalOverlap < bestOverlap) {
          bestOverlap = totalOverlap;
          chosenBBox = cand;
        }
      }
    }

    const palette =
      draft.caption.colorPalette.length > 0
        ? draft.caption.colorPalette.slice(0, 2)
        : ['#E6D5B8', '#3B2F2F'];

    if (kind === 'text') {
      const headline = idea ? idea.toUpperCase().slice(0, 36) : 'STUDIO EDITION';
      return {
        type: 'text',
        bbox: chosenBBox,
        text: headline,
        desc: `Bold clean display lettering reading "${headline}" aligned inside the selected canvas region with high contrast against the scene.`,
        colorPalette: palette.slice(0, 1),
      };
    }

    const subject = idea || 'complementary foreground focal prop';
    return {
      type: 'obj',
      bbox: chosenBBox,
      text: '',
      desc: `${subject.charAt(0).toUpperCase()}${subject.slice(1)} placed naturally into the composition with tactile surface detail matching the scene lighting.`,
      colorPalette: palette,
    };
  }

  readonly #handleMagicElementRequest = async (
    event: CustomEvent<MagicElementRequestDetail>,
  ): Promise<void> => {
    const snap = this.#store.snapshot.get();
    if (snap.magicElementBusy) return;
    const kind = event.detail?.kind ?? snap.magicElementKind;
    const idea = (event.detail?.idea ?? snap.magicElementIdea).trim();
    const bbox = event.detail?.bbox;
    const existingElementId = event.detail?.existingElementId ?? null;

    this.#store.setMagicElementBusy(true);
    const startedAt = performance.now();
    try {
      const response = await fetch('/api/ollama/magic-element', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          draft: this.#store.studioStore.draft.get(),
          kind,
          idea: idea || undefined,
          bbox,
          allowFallback: true,
        }),
      });
      const durationMs = Math.round(performance.now() - startedAt);
      if (!response.ok) {
        const fallbackEl = this.#buildLocalFallbackMagicElement(kind, idea, bbox);
        this.#store.recordDiagnosticTrace({
          kind: 'ollama',
          method: 'POST',
          endpoint: '/api/ollama/magic-element',
          httpStatus: response.status,
          durationMs,
          summary: `Server returned HTTP ${response.status}; placed ${kind} with local layout fallback`,
        });
        this.#store.applyMagicElementResult(
          fallbackEl,
          existingElementId,
          bbox
            ? `Auto-fill ${kind === 'text' ? 'text' : 'item'} at region`
            : `Auto-place ${kind === 'text' ? 'text' : 'item'}`,
        );
        if (idea) {
          this.#store.setMagicElementIdea('');
        }
        return;
      }
      const data = (await response.json()) as MagicElementResult;
      this.#store.recordDiagnosticTrace({
        kind: 'ollama',
        method: 'POST',
        endpoint: '/api/ollama/magic-element',
        httpStatus: response.status,
        durationMs,
        summary: `Placed ${kind} via ${data.model ?? data.provider}`,
      });
      this.#store.applyMagicElementResult(
        data.element,
        existingElementId,
        bbox
          ? `Auto-fill ${kind === 'text' ? 'text' : 'item'} at region`
          : `Auto-place ${kind === 'text' ? 'text' : 'item'}`,
      );
      if (idea) {
        this.#store.setMagicElementIdea('');
      }
    } catch (error) {
      const durationMs = Math.round(performance.now() - startedAt);
      const errMsg = error instanceof Error ? error.message : 'Network error';
      const fallbackEl = this.#buildLocalFallbackMagicElement(kind, idea, bbox);
      this.#store.recordDiagnosticTrace({
        kind: 'ollama',
        method: 'POST',
        endpoint: '/api/ollama/magic-element',
        httpStatus: null,
        durationMs,
        summary: `Offline fallback (${errMsg}); placed ${kind} locally`,
      });
      this.#store.applyMagicElementResult(
        fallbackEl,
        existingElementId,
        bbox
          ? `Auto-fill ${kind === 'text' ? 'text' : 'item'} at region`
          : `Auto-place ${kind === 'text' ? 'text' : 'item'}`,
      );
      if (idea) {
        this.#store.setMagicElementIdea('');
      }
    } finally {
      this.#store.setMagicElementBusy(false);
    }
  };

  async #confirmNewGeneration(): Promise<void> {
    const model = this.#store.studioStore.draft.get().generation.model || 'ideogram-4.6-dev-fp8';

    if (this.newGenStartMode === 'prompt') {
      const rawPrompt = this.newGenPromptText.trim();
      if (!rawPrompt) {
        this.newGenError = 'Enter a brief description of what you want to create.';
        return;
      }
      this.newGenExpanding = true;
      this.newGenError = null;
      try {
        const response = await fetch('/api/ollama/expand-prompt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            prompt: rawPrompt,
            aspectPreset: this.newGenAspect,
            styleBranch: this.newGenStyleBranch,
            model,
            steps: this.newGenSteps || '12',
            seed: this.newGenSeed.trim(),
            allowFallback: true,
          }),
        });
        if (!response.ok) {
          const err = (await response.json().catch(() => ({}))) as { error?: string };
          this.newGenError = err.error ?? `Prompt expansion returned HTTP ${response.status}.`;
          return;
        }
        const data = (await response.json()) as PromptExpansionResult;
        this.#store.applyResolvedDraft(data.expandedDraft, {
          label: 'Start from Prompt (AI)',
          announcement: data.summaryOfChanges[0],
          resetActivePlate: true,
          clearValidationSummary: true,
        });
        this.newGenPromptText = '';
        this.#closeDrawer('new-generation-dialog');
      } catch (error) {
        this.newGenError =
          error instanceof Error ? error.message : 'Unable to expand prompt right now.';
      } finally {
        this.newGenExpanding = false;
      }
      return;
    }

    this.#store.startNewGeneration({
      startMode: this.newGenStartMode,
      presetId: this.newGenStartMode === 'preset' ? this.newGenPresetId : undefined,
      blankScaffold: this.newGenStartMode === 'preset' ? undefined : this.newGenScaffold,
      operation: this.newGenOperation,
      aspectPreset: this.newGenAspect,
      styleBranch: this.newGenStyleBranch,
      model,
      steps: this.newGenSteps || '12',
      seed: this.newGenSeed.trim(),
      imageWeight: this.newGenOperation === 'remix' ? this.newGenImageWeight || '65' : '',
      imageAsset:
        this.newGenStartMode === 'image' && this.newGenImageCandidate
          ? {
              ...this.newGenImageCandidate,
              intent: this.newGenImageIntent,
            }
          : undefined,
    });
    this.#closeDrawer('new-generation-dialog');
  }

  #renderNewGenerationDialog(snap: IdeogramCanvasSnapshot) {
    const candidate = this.newGenImageCandidate;
    return html`
      <en-dialog
        id="new-generation-dialog"
        for="new-generation-button"
        label="New Generation"
        presentation="responsive"
        closed-by="any"
        @en-change=${(ev: CustomEvent<{ readonly proposed?: unknown }>) => {
          if (ev.target === ev.currentTarget && ev.detail?.proposed === true) {
            this.#syncNewGenerationDefaultsFromDraft();
          }
        }}
      >
        <span slot="description">
          Start from a natural-language prompt, blank spatial canvas, layout preset, or reference image.
        </span>

        <div class="new-gen-dialog-body">
          <en-segmented-control
            id="new-gen-start-mode"
            label="Starting Path"
            value=${this.newGenStartMode}
            @en-change=${(ev: Event) =>
              observeAcceptedChange(
                ev,
                (host: HTMLElement & { value: string }) => host.value,
                (val) => {
                  const nextMode = val as NewGenerationStartMode;
                  this.newGenStartMode = nextMode;
                  this.newGenError = null;
                  if (nextMode === 'image') {
                    this.#setNewGenImageIntent(this.newGenImageIntent);
                    if (!this.newGenImageCandidate) {
                      void this.#selectSampleForNewGen();
                    }
                  } else {
                    this.newGenOperation = 'generate';
                  }
                },
              )}
          >
            <en-segmented-item value="prompt">Start from Prompt</en-segmented-item>
            <en-segmented-item value="blank">Blank Canvas</en-segmented-item>
            <en-segmented-item value="preset">Layout Preset</en-segmented-item>
            <en-segmented-item value="image">Start from Image</en-segmented-item>
          </en-segmented-control>

          ${
            this.newGenStartMode === 'prompt'
              ? html`
                <div class="new-gen-image-box" data-testid="new-gen-prompt-section">
                  <en-textarea
                    id="new-gen-prompt-input"
                    label="Describe What You Want to Create"
                    placeholder="e.g. A family of tiny elephants grazing under the shade of a magic mushroom forest at golden hour…"
                    description="Expanded via Ollama (qwen4:latest) into a validated Ideogram 4.6 Dev JSON layout with positioned boxes, background, and hex palette."
                    value=${this.newGenPromptText}
                    @en-input=${(ev: Event) =>
                      observeLiveDraftInput(ev, (val) => {
                        this.newGenPromptText = val;
                        if (this.newGenError) this.newGenError = null;
                      })}
                    @en-change=${(ev: Event) =>
                      observeAcceptedChange(
                        ev,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => {
                          this.newGenPromptText = val;
                        },
                      )}
                  ></en-textarea>
                  ${
                    this.newGenError
                      ? html`<p style="margin:0;font-size:0.75rem;color:var(--en-color-danger, #dc2626);" role="alert">${this.newGenError}</p>`
                      : nothing
                  }
                </div>
              `
              : this.newGenStartMode === 'blank'
                ? html`
                  <en-segmented-control
                    id="new-gen-blank-scaffold"
                    label="Initial Spatial Scaffold"
                    value=${this.newGenScaffold}
                    @en-change=${(ev: Event) =>
                      observeAcceptedChange(
                        ev,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => {
                          this.newGenScaffold = val as BlankCanvasScaffoldId;
                        },
                      )}
                  >
                    <en-segmented-item value="single-hero">Hero Subject</en-segmented-item>
                    <en-segmented-item value="poster-headline">Headline + Subject</en-segmented-item>
                    <en-segmented-item value="two-subject">Thirds Pair</en-segmented-item>
                    <en-segmented-item value="empty">Empty Frame</en-segmented-item>
                  </en-segmented-control>
                `
                : this.newGenStartMode === 'preset'
                  ? html`
                    <en-select
                      id="new-gen-preset-select"
                      label="Starter Composition Layout"
                      value=${this.newGenPresetId}
                      @en-change=${(ev: Event) =>
                        observeAcceptedChange(
                          ev,
                          (host: HTMLElement & { value: string }) => host.value,
                          (val) => {
                            this.newGenPresetId = val;
                            const preset = IDEOGRAM_STARTER_PRESETS.find((p) => p.id === val);
                            if (preset) {
                              const sample = preset.createDraft();
                              this.newGenStyleBranch = sample.caption.styleBranch;
                              if (sample.generation.aspectPreset !== 'custom') {
                                this.newGenAspect = sample.generation.aspectPreset;
                              }
                            }
                          },
                        )}
                    >
                      ${IDEOGRAM_STARTER_PRESETS.map(
                        (preset) => html`
                          <en-select-option value=${preset.id}>${preset.label}</en-select-option>
                        `,
                      )}
                    </en-select>
                  `
                  : html`
                  <div class="new-gen-image-box" data-testid="new-gen-image-section">
                    <div class="new-gen-quick-sources">
                      <en-button
                        id="new-gen-upload-image-button"
                        variant="primary"
                        size="small"
                        @click=${() =>
                          this.renderRoot
                            .querySelector<HTMLInputElement>('#new-gen-file-input')
                            ?.click()}
                      >
                        ${renderStudioIcon('upload', { slot: 'prefix' })}
                        Upload Image…
                      </en-button>
                      <input
                        id="new-gen-file-input"
                        class="hidden-file-input"
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        aria-label="Upload starting reference image"
                        @change=${this.#handleNewGenFileChange}
                      />
                      <en-button
                        id="new-gen-use-sample-button"
                        variant="secondary"
                        size="small"
                        @click=${() => void this.#selectSampleForNewGen()}
                      >
                        Use Sample Ceramics Plate
                      </en-button>
                      ${snap.referenceAssets.slice(0, 3).map(
                        (asset) => html`
                          <en-button
                            variant="ghost"
                            size="small"
                            @click=${() => {
                              this.newGenImageCandidate = {
                                id: asset.id,
                                label: asset.label,
                                fileName: asset.fileName,
                                imageUrl: asset.imageUrl,
                                width: asset.width,
                                height: asset.height,
                                mimeType: asset.mimeType,
                                sizeBytes: asset.sizeBytes,
                                sourceKind: asset.sourceKind,
                                extractedPalette: asset.extractedPalette,
                              };
                            }}
                          >
                            ${asset.label.length > 20 ? `${asset.label.slice(0, 19)}…` : asset.label}
                          </en-button>
                        `,
                      )}
                    </div>

                    ${
                      candidate
                        ? html`
                          <div class="new-gen-image-preview" data-testid="new-gen-image-preview">
                            <img class="new-gen-thumb" src=${candidate.imageUrl} alt="" />
                            <div style="display:grid;gap:0.2rem;min-inline-size:0;">
                              <p class="library-item-title">${candidate.label}</p>
                              <p class="library-item-meta">
                                ${candidate.width}×${candidate.height} ·
                                ${candidate.extractedPalette.length} colors ready for palette sync
                              </p>
                            </div>
                          </div>
                        `
                        : nothing
                    }

                    <en-segmented-control
                      id="new-gen-image-intent"
                      label="How should this image guide your generation?"
                      value=${this.newGenImageIntent}
                      @en-change=${(ev: Event) =>
                        observeAcceptedChange(
                          ev,
                          (host: HTMLElement & { value: string }) => host.value,
                          (val) => this.#setNewGenImageIntent(val as StartFromImageIntent),
                        )}
                    >
                      <en-segmented-item value="edit-source">Edit Source</en-segmented-item>
                      <en-segmented-item value="remix-source">Remix</en-segmented-item>
                      <en-segmented-item value="style-ref">Style &amp; Palette</en-segmented-item>
                      <en-segmented-item value="plate">Canvas Plate</en-segmented-item>
                    </en-segmented-control>
                  </div>
                `
          }

          <div class="new-gen-grid">
            <en-select
              id="new-gen-aspect-select"
              label="Frame Aspect Ratio"
              value=${this.newGenAspect}
              @en-change=${(ev: Event) =>
                observeAcceptedChange(
                  ev,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) => {
                    this.newGenAspect = val as AspectRatioPreset;
                  },
                )}
            >
              ${ASPECT_RATIO_PRESETS.map(
                (preset) => html`
                  <en-select-option value=${preset.preset}>${preset.label}</en-select-option>
                `,
              )}
            </en-select>

            <en-segmented-control
              id="new-gen-style-branch"
              label="Visual Style Branch"
              value=${this.newGenStyleBranch}
              @en-change=${(ev: Event) =>
                observeAcceptedChange(
                  ev,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) => {
                    this.newGenStyleBranch = val as StyleBranch;
                  },
                )}
            >
              <en-segmented-item value="photo">Photograph</en-segmented-item>
              <en-segmented-item value="art_style">Art &amp; Design</en-segmented-item>
            </en-segmented-control>

            <en-select
              id="new-gen-operation-select"
              label="Workflow Mode"
              value=${this.newGenOperation}
              @en-change=${(ev: Event) =>
                observeAcceptedChange(
                  ev,
                  (host: HTMLElement & { value: string }) => host.value,
                  (val) => {
                    this.newGenOperation = val as IdeogramOperation;
                  },
                )}
            >
              ${IDEOGRAM_OPERATIONS.map(
                (op) => html`
                  <en-select-option value=${op.id}>${op.label}</en-select-option>
                `,
              )}
            </en-select>

            ${(() => {
              const parsedNewSteps = Number.parseInt(this.newGenSteps, 10);
              const newQualityPreset =
                parsedNewSteps === 8
                  ? '8'
                  : parsedNewSteps === 12
                    ? '12'
                    : parsedNewSteps === 24
                      ? '24'
                      : '';
              const newHasLockedComp = this.newGenSeed.trim().length > 0;
              return html`
                <en-segmented-control
                  id="new-gen-quality-preset"
                  label="Image Quality"
                  size="small"
                  .value=${newQualityPreset}
                  @en-change=${(ev: Event) =>
                    observeAcceptedChange(
                      ev,
                      (host: HTMLElement & { value: string }) => host.value,
                      (val) => {
                        if (val) this.newGenSteps = val;
                      },
                    )}
                >
                  <en-segmented-item value="8">Fast Draft (8)</en-segmented-item>
                  <en-segmented-item value="12">Balanced (12)</en-segmented-item>
                  <en-segmented-item value="24">High Detail (24)</en-segmented-item>
                </en-segmented-control>

                <en-switch
                  id="new-gen-keep-composition"
                  size="small"
                  ?checked=${newHasLockedComp}
                  @en-change=${(ev: Event) =>
                    observeAcceptedChange(
                      ev,
                      (host: HTMLElement & { checked: boolean }) => host.checked,
                      (checked) => {
                        if (checked) {
                          this.newGenSeed =
                            this.newGenSeed.trim() ||
                            String(Math.floor(100000 + Math.random() * 900000));
                        } else {
                          this.newGenSeed = '';
                        }
                      },
                    )}
                >
                  <span slot="label">Keep same composition</span>
                  <span slot="description">
                    ${
                      newHasLockedComp
                        ? `Reusing composition #${this.newGenSeed.trim()}.`
                        : 'New variation each time.'
                    }
                  </span>
                </en-switch>

                <en-accordion id="new-gen-advanced-accordion">
                  <en-accordion-item value="new-gen-advanced">
                    <span slot="label">Advanced (Steps &amp; Seed)</span>
                    <div class="new-gen-grid" style="padding-block-start:0.5rem;">
                      <en-number-field
                        id="new-gen-steps-input"
                        label="Custom Steps (1–48)"
                        min="1"
                        max="48"
                        step="1"
                        value=${this.newGenSteps}
                        @en-input=${(ev: Event) =>
                          observeLiveDraftInput(ev, (val) => {
                            this.newGenSteps = val;
                          })}
                        @en-change=${(ev: Event) =>
                          observeAcceptedChange(
                            ev,
                            (host: HTMLElement & { value: string }) => host.value,
                            (val) => {
                              this.newGenSteps = val;
                            },
                          )}
                      ></en-number-field>

                      <en-text-field
                        id="new-gen-seed-input"
                        label="Seed (optional)"
                        placeholder="Random"
                        value=${this.newGenSeed}
                        @en-input=${(ev: Event) =>
                          observeLiveDraftInput(ev, (val) => {
                            this.newGenSeed = val;
                          })}
                        @en-change=${(ev: Event) =>
                          observeAcceptedChange(
                            ev,
                            (host: HTMLElement & { value: string }) => host.value,
                            (val) => {
                              this.newGenSeed = val;
                            },
                          )}
                      ></en-text-field>
                    </div>
                  </en-accordion-item>
                </en-accordion>
              `;
            })()}

            ${
              this.newGenOperation === 'remix'
                ? html`
                  <en-number-field
                    id="new-gen-weight-input"
                    label="Remix Image Weight (1–100)"
                    min="1"
                    max="100"
                    step="1"
                    value=${this.newGenImageWeight}
                    @en-input=${(ev: Event) =>
                      observeLiveDraftInput(ev, (val) => {
                        this.newGenImageWeight = val;
                      })}
                    @en-change=${(ev: Event) =>
                      observeAcceptedChange(
                        ev,
                        (host: HTMLElement & { value: string }) => host.value,
                        (val) => {
                          this.newGenImageWeight = val;
                        },
                      )}
                  ></en-number-field>
                `
                : nothing
            }
          </div>
        </div>

        <div slot="footer" class="new-gen-footer">
          <en-button
            id="cancel-new-generation-button"
            variant="secondary"
            size="small"
            @click=${() => this.#closeDrawer('new-generation-dialog')}
          >
            Cancel
          </en-button>
          <en-button
            id="confirm-new-generation-button"
            variant="primary"
            size="small"
            ?disabled=${this.newGenExpanding}
            @click=${() => void this.#confirmNewGeneration()}
          >
            ${
              this.newGenStartMode === 'prompt'
                ? this.newGenExpanding
                  ? 'Expanding Prompt…'
                  : 'Expand Prompt & Start'
                : 'Start Canvas'
            }
          </en-button>
        </div>
      </en-dialog>
    `;
  }

  #describeActiveSelection(snap: IdeogramCanvasSnapshot): string {
    const { selection, inspectorTab, selectedElement, selectedElementIndex } = snap;
    if (inspectorTab === 'envelope') return 'Render Settings';
    if (inspectorTab === 'json') return 'JSON Prompt';
    switch (selection.kind) {
      case 'style':
        return 'Style & Palette';
      case 'background':
        return 'Background';
      case 'element':
        return selectedElement
          ? `#${selectedElementIndex + 1} ${summarizeElementLabel(selectedElement, selectedElementIndex)}`
          : 'Element';
      default:
        return 'Scene & Camera';
    }
  }

  #renderCompactIconRail(snap: IdeogramCanvasSnapshot) {
    const { selection, inspectorTab, studio } = snap;
    const isDesign = inspectorTab === 'design';
    const elements = studio.draft.caption.elements;
    const firstEl = elements[0];

    return html`
      <nav class="compact-icon-rail" aria-label="Prompt layers compact rail">
        <en-toolbar
          class="rail-toolbar"
          orientation="vertical"
          label="Prompt layers and quick insertion"
        >
          <en-button
            id="expand-left-rail-button"
            variant="ghost"
            size="small"
            icon-only
            @click=${() => {
              this.#store.setLeftPanelMode('expanded');
              this.#persistPrefs();
            }}
          >
            ${renderStudioIcon('sidebar-left', { slot: 'prefix' })}
            <span slot="label">Expand layers panel ([)</span>
          </en-button>

          <en-button
            id="rail-icon-scene"
            variant="ghost"
            size="small"
            icon-only
            data-active=${isDesign && selection.kind === 'scene' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'scene' })}
          >
            ${renderStudioIcon('scene', { slot: 'prefix' })}
            <span slot="label">Scene &amp; Camera</span>
          </en-button>

          <en-button
            id="rail-icon-style"
            variant="ghost"
            size="small"
            icon-only
            data-active=${isDesign && selection.kind === 'style' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'style' })}
          >
            ${renderStudioIcon('style', { slot: 'prefix' })}
            <span slot="label">Style &amp; Palette</span>
          </en-button>

          <en-button
            id="rail-icon-background"
            variant="ghost"
            size="small"
            icon-only
            data-active=${isDesign && selection.kind === 'background' ? 'true' : 'false'}
            @click=${() => this.#store.select({ kind: 'background' })}
          >
            ${renderStudioIcon('background', { slot: 'prefix' })}
            <span slot="label">Background</span>
          </en-button>

          <en-button
            id="rail-icon-elements"
            variant="ghost"
            size="small"
            icon-only
            data-active=${isDesign && selection.kind === 'element' ? 'true' : 'false'}
            @click=${() => {
              if (isDesign && selection.kind === 'element') {
                this.#store.setLeftPanelMode('expanded');
                this.#persistPrefs();
                return;
              }
              if (firstEl) {
                this.#store.select({ kind: 'element', elementId: firstEl.id });
              } else {
                this.#store.setLeftPanelMode('expanded');
                this.#persistPrefs();
              }
            }}
          >
            ${renderStudioIcon('layers', { slot: 'prefix' })}
            <span slot="label">${`Elements (${elements.length})`}</span>
          </en-button>

          <en-button
            id="rail-icon-add-obj"
            variant="ghost"
            size="small"
            icon-only
            @click=${() =>
              this.#store.addElementAtBBox('obj', [260, 260, 740, 740], {
                desc: 'Foreground hero object with specific material and lighting cues.',
              })}
          >
            ${renderStudioIcon('obj', { slot: 'prefix' })}
            <span slot="label">Add object box</span>
          </en-button>

          <en-button
            id="rail-icon-add-text"
            variant="ghost"
            size="small"
            icon-only
            @click=${() =>
              this.#store.addElementAtBBox('text', [120, 200, 260, 800], {
                text: 'TITLE',
                desc: 'Centered bold uppercase display typography.',
              })}
          >
            ${renderStudioIcon('text', { slot: 'prefix' })}
            <span slot="label">Add typography box</span>
          </en-button>
        </en-toolbar>

        <en-tooltip for="expand-left-rail-button" warmup-group="left-rail" inline="end" block="center">
          <span slot="content">Expand Layers ([)</span>
        </en-tooltip>
        <en-tooltip for="rail-icon-scene" warmup-group="left-rail" inline="end" block="center">
          <span slot="content">Scene &amp; Camera</span>
        </en-tooltip>
        <en-tooltip for="rail-icon-style" warmup-group="left-rail" inline="end" block="center">
          <span slot="content">Style &amp; Palette</span>
        </en-tooltip>
        <en-tooltip for="rail-icon-background" warmup-group="left-rail" inline="end" block="center">
          <span slot="content">Background</span>
        </en-tooltip>
        <en-tooltip for="rail-icon-elements" warmup-group="left-rail" inline="end" block="center">
          <span slot="content">Elements (${elements.length})</span>
        </en-tooltip>
        <en-tooltip for="rail-icon-add-obj" warmup-group="left-rail" inline="end" block="center">
          <span slot="content">Add Object Box</span>
        </en-tooltip>
        <en-tooltip for="rail-icon-add-text" warmup-group="left-rail" inline="end" block="center">
          <span slot="content">Add Typography Box</span>
        </en-tooltip>
      </nav>
    `;
  }

  #renderExpandedLayerPanel(snap: IdeogramCanvasSnapshot) {
    const { selection, inspectorTab, studio, leftOpenSections } = snap;
    const isDesign = inspectorTab === 'design';
    const elements = studio.draft.caption.elements;

    return html`
      <nav
        id="layers-outline-pane"
        class="layer-panel"
        aria-label="Prompt layers and scene elements"
      >
        <div class="layer-panel-header">
          <h2 class="layer-panel-title">Layers</h2>
          <div class="layer-header-actions">
            <en-button
              id="rail-add-obj-button"
              variant="ghost"
              size="small"
              icon-only
              @click=${() =>
                this.#store.addElementAtBBox('obj', [260, 260, 740, 740], {
                  desc: 'Foreground hero object with specific material and lighting cues.',
                })}
            >
              ${renderStudioIcon('obj', { slot: 'prefix' })}
              <span slot="label">Add object box</span>
            </en-button>
            <en-button
              id="rail-add-text-button"
              variant="ghost"
              size="small"
              icon-only
              @click=${() =>
                this.#store.addElementAtBBox('text', [120, 200, 260, 800], {
                  text: 'TITLE',
                  desc: 'Centered bold uppercase display typography.',
                })}
            >
              ${renderStudioIcon('text', { slot: 'prefix' })}
              <span slot="label">Add typography box</span>
            </en-button>
            <en-button
              id="collapse-left-rail-button"
              variant="ghost"
              size="small"
              icon-only
              @click=${() => {
                this.#store.setLeftPanelMode('rail');
                this.#persistPrefs();
              }}
            >
              ${renderStudioIcon('sidebar-left', { slot: 'prefix' })}
              <span slot="label">Collapse layers panel to icon rail ([)</span>
            </en-button>
            <en-tooltip for="rail-add-obj-button" warmup-group="layer-header" inline="end" block="end">
              <span slot="content">Add Object Box</span>
            </en-tooltip>
            <en-tooltip for="rail-add-text-button" warmup-group="layer-header" inline="end" block="end">
              <span slot="content">Add Typography Box</span>
            </en-tooltip>
            <en-tooltip for="collapse-left-rail-button" warmup-group="layer-header" inline="end" block="end">
              <span slot="content">Collapse Layers ([)</span>
            </en-tooltip>
          </div>
        </div>

        <div class="layer-accordion-scroll">
          <en-accordion
            id="layers-disclosure-accordion"
            multiple
            size="small"
            .value=${leftOpenSections}
            @en-change=${(ev: CustomEvent<{ readonly proposed?: unknown }>) => {
              if (ev.target !== ev.currentTarget || !Array.isArray(ev.detail?.proposed)) return;
              this.#store.setLeftOpenSections(ev.detail.proposed);
              this.#persistPrefs();
            }}
          >
            <en-accordion-item
              value="grammar"
              label="Composition"
              size="small"
              ?open=${leftOpenSections.includes('grammar')}
            >
              <div class="disclosure-stack">
                <en-toggle-button
                  id="layer-btn-scene"
                  class="layer-row-btn"
                  variant="ghost"
                  size="small"
                  .pressed=${isDesign && selection.kind === 'scene'}
                  @en-change=${(e: Event) =>
                    handleExclusiveToggle(e, isDesign && selection.kind === 'scene', () =>
                      this.#store.select({ kind: 'scene' }),
                    )}
                >
                  ${renderStudioIcon('scene', { slot: 'prefix' })}
                  <span slot="label">Scene &amp; Camera</span>
                </en-toggle-button>

                <en-toggle-button
                  id="layer-btn-style"
                  class="layer-row-btn"
                  variant="ghost"
                  size="small"
                  .pressed=${isDesign && selection.kind === 'style'}
                  @en-change=${(e: Event) =>
                    handleExclusiveToggle(e, isDesign && selection.kind === 'style', () =>
                      this.#store.select({ kind: 'style' }),
                    )}
                >
                  ${renderStudioIcon('style', { slot: 'prefix' })}
                  <span slot="label">Style &amp; Palette</span>
                  <span slot="suffix" class="rail-item-tag">
                    ${studio.draft.caption.styleBranch === 'photo' ? 'Photo' : 'Art'}
                  </span>
                </en-toggle-button>

                <en-toggle-button
                  id="layer-btn-background"
                  class="layer-row-btn"
                  variant="ghost"
                  size="small"
                  .pressed=${isDesign && selection.kind === 'background'}
                  @en-change=${(e: Event) =>
                    handleExclusiveToggle(e, isDesign && selection.kind === 'background', () =>
                      this.#store.select({ kind: 'background' }),
                    )}
                >
                  ${renderStudioIcon('background', { slot: 'prefix' })}
                  <span slot="label">Background</span>
                </en-toggle-button>
              </div>
            </en-accordion-item>

            <en-accordion-item
              value="elements"
              label=${`Elements (${elements.length})`}
              size="small"
              ?open=${leftOpenSections.includes('elements')}
            >
              <div class="disclosure-stack">
                ${elements.map((el, idx) => {
                  const isSel =
                    isDesign && selection.kind === 'element' && selection.elementId === el.id;
                  const dotColor =
                    el.colorPalette[0] ?? (el.type === 'text' ? '#0ea5e9' : '#2563eb');
                  const elIcon: StudioIconName = el.type === 'text' ? 'text' : 'obj';
                  return html`
                    <en-toggle-button
                      id=${`layer-btn-element-${idx}`}
                      class="layer-row-btn"
                      variant="ghost"
                      size="small"
                      .pressed=${isSel}
                      @en-change=${(e: Event) =>
                        handleExclusiveToggle(e, isSel, () =>
                          this.#store.select({ kind: 'element', elementId: el.id }),
                        )}
                    >
                      ${renderStudioIcon(elIcon, { slot: 'prefix' })}
                      <span slot="label">#${idx + 1} ${summarizeElementLabel(el, idx)}</span>
                      <span slot="suffix" class="rail-item-suffix">
                        <span class="rail-dot" style=${`background:${dotColor}`}></span>
                      </span>
                    </en-toggle-button>
                  `;
                })}
              </div>
            </en-accordion-item>
          </en-accordion>
        </div>
      </nav>
    `;
  }

  #renderPromptsDrawer(snap: IdeogramCanvasSnapshot) {
    const { studio, savedPrompts, activeSavedPromptId } = snap;

    return html`
      <en-drawer
        id="prompts-drawer"
        for="prompts-drawer-trigger"
        placement="start"
        presentation="responsive"
        label="Prompt Presets &amp; Saved Library"
      >
        <div class="drawer-stack">
          <section aria-label="Save current JSON prompt">
            <h3 class="drawer-section-title">Save Current JSON Prompt (IndexedDB)</h3>
            <div class="save-prompt-row">
              <en-text-field
                id="save-prompt-title-input"
                label="Prompt Title"
                size="small"
                placeholder="Ceramics workbench hero…"
                value=${this.savePromptTitleDraft}
                @en-input=${(ev: Event) => {
                  const target = ev.currentTarget as HTMLElement & { value?: string };
                  const detail = (ev as CustomEvent<{ value?: string }>).detail;
                  this.savePromptTitleDraft = detail?.value ?? target.value ?? '';
                }}
              ></en-text-field>
              <en-button
                id="save-prompt-confirm-button"
                variant="primary"
                size="small"
                @click=${() => void this.#handleSaveAsNewPrompt()}
              >
                Save Copy
              </en-button>
            </div>
          </section>

          <section aria-label="Saved browser prompts">
            <h3 class="drawer-section-title">
              Saved Prompts (${savedPrompts.length})
            </h3>
            ${
              savedPrompts.length === 0
                ? html`
                  <p class="empty-note">
                    No saved JSON prompts yet. Save a prompt above or press Ctrl/Cmd+S to store it locally in IndexedDB.
                  </p>
                `
                : html`
                  <div class="library-list" data-testid="saved-prompts-list">
                    ${savedPrompts.map(
                      (rec) => html`
                        <div
                          class="library-item"
                          data-active=${activeSavedPromptId === rec.id ? 'true' : 'false'}
                        >
                          <div class="library-item-head">
                            <p class="library-item-title">${rec.title}</p>
                            <p class="library-item-meta">
                              ${rec.compactChars.toLocaleString('en-US')}c · ~${rec.estimatedTokens}t
                            </p>
                          </div>
                          <div class="library-item-actions">
                            <en-button
                              variant="secondary"
                              size="small"
                              @click=${() => {
                                this.#store.loadSavedPromptRecord(rec);
                                this.#closeDrawer('prompts-drawer');
                              }}
                            >
                              Load
                            </en-button>
                            <en-button
                              variant="ghost"
                              size="small"
                              @click=${() =>
                                this.#downloadTextFile(`${rec.id}.prompt.json`, rec.prettyPrompt)}
                            >
                              Export .json
                            </en-button>
                            <en-button
                              variant="ghost"
                              size="small"
                              @click=${async () => {
                                await deleteSavedPromptFromStorage(rec.id);
                                this.#store.setSavedPrompts(await listSavedPrompts());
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

          <section aria-label="Starter presets">
            <h3 class="drawer-section-title">Starter Presets</h3>
            <div class="library-list">
              ${IDEOGRAM_STARTER_PRESETS.map(
                (preset) => html`
                  <div
                    class="library-item"
                    data-active=${studio.presetId === preset.id && !activeSavedPromptId ? 'true' : 'false'}
                  >
                    <div class="library-item-head">
                      <p class="library-item-title">${preset.label}</p>
                    </div>
                    <div class="library-item-actions">
                      <en-button
                        variant=${studio.presetId === preset.id ? 'primary' : 'secondary'}
                        size="small"
                        @click=${() => {
                          this.#store.loadPreset(preset.id);
                          this.#closeDrawer('prompts-drawer');
                        }}
                      >
                        Load Preset
                      </en-button>
                    </div>
                  </div>
                `,
              )}
            </div>
          </section>
        </div>
      </en-drawer>
    `;
  }

  #renderGenerationsDrawer(snap: IdeogramCanvasSnapshot) {
    const { storedGenerations, activeFrameId, deconstruction, studio } = snap;
    const currentDraftJson = JSON.stringify(studio.draft);

    return html`
      <en-drawer
        id="generations-drawer"
        for="generations-drawer-trigger"
        placement="end"
        presentation="responsive"
        label="Shared Generations Archive"
      >
        <div class="drawer-stack">
          <p class="library-item-meta">
            Generations created in either Form Studio (/) or Canvas Studio (/canvas) are archived automatically in browser IndexedDB.
          </p>

          ${
            storedGenerations.length === 0
              ? html`
                <p class="empty-note">
                  No archived generations yet. Click Generate to render via DiffusionBear, or load the sample plate on the canvas toolbar.
                </p>
              `
              : html`
                <div class="library-list" data-testid="stored-generations-list">
                  ${storedGenerations.map((rec) => {
                    const thumbSrc = rec.imageDataUrl ?? rec.introspection.imageUrl;
                    const isAlreadyOnCanvas =
                      activeFrameId === rec.id && deconstruction.placeholderVisible;
                    const isAlreadyRestored =
                      isAlreadyOnCanvas &&
                      currentDraftJson === JSON.stringify(rec.draftAtSubmission);

                    return html`
                      <div
                        class="generation-card"
                        data-active=${isAlreadyOnCanvas ? 'true' : 'false'}
                      >
                        <img
                          class="generation-thumb"
                          src=${thumbSrc}
                          width="72"
                          height="72"
                          loading="lazy"
                          alt=${`Generation ${rec.id}`}
                        />
                        <div style="display:grid;gap:0.35rem;min-inline-size:0;">
                          <div class="library-item-head">
                            <p class="library-item-title">
                              ${formatHumanGenerationLabel(rec.draftAtSubmission, {
                                fallbackLabel: rec.introspection.imageId,
                                seed: rec.introspection.seed,
                              })}
                            </p>
                            <en-badge variant=${rec.sourceSurface === 'canvas' ? 'accent' : 'neutral'}>
                              ${rec.sourceSurface === 'canvas' ? 'Canvas' : 'Form'}
                            </en-badge>
                          </div>
                          <p class="library-item-meta">
                            ${rec.introspection.width}×${rec.introspection.height}${rec.introspection.seed !== undefined ? ` · Seed ${rec.introspection.seed}` : nothing}
                          </p>
                          <div class="library-item-actions">
                            <en-button
                              variant=${isAlreadyOnCanvas ? 'secondary' : 'primary'}
                              size="small"
                              ?disabled=${isAlreadyOnCanvas}
                              @click=${() => {
                                this.#store.activateStoredGeneration(rec, { restorePrompt: false });
                                this.#closeDrawer('generations-drawer');
                              }}
                            >
                              ${isAlreadyOnCanvas ? 'On Canvas' : 'Place on Canvas'}
                            </en-button>
                            <en-button
                              variant="secondary"
                              size="small"
                              ?disabled=${isAlreadyRestored}
                              @click=${() => {
                                this.#store.activateStoredGeneration(rec, { restorePrompt: true });
                                this.#closeDrawer('generations-drawer');
                              }}
                            >
                              ${isAlreadyRestored ? 'Current State' : 'Restore All'}
                            </en-button>
                            <en-button
                              variant="ghost"
                              size="small"
                              @click=${async () => {
                                await deleteStoredGenerationFromStorage(rec.id);
                                this.#store.hydrateStoredGenerations(
                                  await listStoredGenerations(),
                                  false,
                                );
                              }}
                            >
                              Delete
                            </en-button>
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
    `;
  }

  #renderMobileLayersDrawer(snap: IdeogramCanvasSnapshot) {
    const { selection, inspectorTab, studio } = snap;
    const isDesign = inspectorTab === 'design';
    const elements = studio.draft.caption.elements;
    const choose = (target: CanvasSelectionTarget): void => {
      this.#store.select(target);
      this.#closeDrawer('mobile-layers-drawer');
    };

    return html`
      <en-drawer
        id="mobile-layers-drawer"
        for="mobile-layers-drawer-trigger"
        placement="start"
        presentation="responsive"
        label="Prompt Layers &amp; Inspector Views"
      >
        <div class="drawer-stack">
          <en-button
            id="mobile-new-generation-button"
            variant="secondary"
            size="small"
            @click=${() => {
              this.#closeDrawer('mobile-layers-drawer');
              this.#openNewGenerationDialog('blank');
            }}
          >
            ${renderStudioIcon('new-doc', { slot: 'prefix' })}
            <span slot="label">+ New Generation…</span>
          </en-button>
          <div>
            <h3 class="drawer-section-title">Composition Layers</h3>
            <div class="disclosure-stack">
              <en-toggle-button
                class="layer-row-btn"
                variant="ghost"
                size="small"
                .pressed=${isDesign && selection.kind === 'scene'}
                @en-change=${() => choose({ kind: 'scene' })}
              >
                ${renderStudioIcon('scene', { slot: 'prefix' })}
                <span slot="label">Scene &amp; Camera</span>
              </en-toggle-button>
              <en-toggle-button
                class="layer-row-btn"
                variant="ghost"
                size="small"
                .pressed=${isDesign && selection.kind === 'style'}
                @en-change=${() => choose({ kind: 'style' })}
              >
                ${renderStudioIcon('style', { slot: 'prefix' })}
                <span slot="label">Style &amp; Palette</span>
              </en-toggle-button>
              <en-toggle-button
                class="layer-row-btn"
                variant="ghost"
                size="small"
                .pressed=${isDesign && selection.kind === 'background'}
                @en-change=${() => choose({ kind: 'background' })}
              >
                ${renderStudioIcon('background', { slot: 'prefix' })}
                <span slot="label">Background</span>
              </en-toggle-button>
            </div>
          </div>

          <div>
            <h3 class="drawer-section-title">Elements (${elements.length})</h3>
            <div class="disclosure-stack">
              ${elements.map((el, idx) => {
                const isSel =
                  isDesign && selection.kind === 'element' && selection.elementId === el.id;
                const dotColor = el.colorPalette[0] ?? '#2563eb';
                const elIcon: StudioIconName = el.type === 'text' ? 'text' : 'obj';
                return html`
                  <en-toggle-button
                    class="layer-row-btn"
                    variant="ghost"
                    size="small"
                    .pressed=${isSel}
                    @en-change=${() => choose({ kind: 'element', elementId: el.id })}
                  >
                    ${renderStudioIcon(elIcon, { slot: 'prefix' })}
                    <span slot="label">#${idx + 1} ${summarizeElementLabel(el, idx)}</span>
                    <span slot="suffix" class="rail-item-suffix">
                      <span class="rail-dot" style=${`background:${dotColor}`}></span>
                    </span>
                  </en-toggle-button>
                `;
              })}
            </div>
          </div>

          <div>
            <h3 class="drawer-section-title">Inspector Tabs</h3>
            <div class="disclosure-stack">
              <en-toggle-button
                class="layer-row-btn"
                variant="ghost"
                size="small"
                .pressed=${inspectorTab === 'envelope'}
                @en-change=${() => choose({ kind: 'envelope' })}
              >
                ${renderStudioIcon('sliders', { slot: 'prefix' })}
                <span slot="label">Render &amp; Operation Settings</span>
              </en-toggle-button>
              <en-toggle-button
                class="layer-row-btn"
                variant="ghost"
                size="small"
                .pressed=${inspectorTab === 'json'}
                @en-change=${() => choose({ kind: 'json' })}
              >
                ${renderStudioIcon('code-json', { slot: 'prefix' })}
                <span slot="label">JSON Prompt &amp; Introspection</span>
              </en-toggle-button>
            </div>
          </div>
        </div>
      </en-drawer>
    `;
  }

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
          ${activeEl.type === 'text' ? 'Convert to Object' : 'Convert to Text'}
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
          Add Soft Depth-of-Field Blur
        </en-menu-item>
        <en-menu-item action="unbox-element">
          Let Model Place Automatically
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
          Add Object Here ${coordsLabel}
        </en-menu-item>
        <en-menu-item action="delete-element" ?disabled=${elements.length <= 1}>
          Delete Element
          <span slot="shortcut">Del</span>
        </en-menu-item>
      `;
    }

    if (zone === 'pasteboard') {
      return html`
        <en-menu-item action="reset-viewport">Fit Artboard to Window (100%)</en-menu-item>
        <en-menu-item action="undo-edit" ?disabled=${!snap.canUndo}>
          Undo ${snap.undoLabel ?? ''}
          <span slot="shortcut">⌘Z</span>
        </en-menu-item>
        <en-menu-item action="redo-edit" ?disabled=${!snap.canRedo}>
          Redo ${snap.redoLabel ?? ''}
          <span slot="shortcut">⇧⌘Z</span>
        </en-menu-item>
        <div class="menu-divider" role="separator"></div>
        <en-menu-item action="edit-scene">Edit Scene &amp; Camera</en-menu-item>
        <en-menu-item action="edit-style">Edit Style &amp; Palette</en-menu-item>
        <en-menu-item action="toggle-bbox-tags">
          ${snap.showBBoxTags ? 'Hide Box Labels' : 'Show Box Labels'}
          <span slot="shortcut">L</span>
        </en-menu-item>
        <en-menu-item action="toggle-text-preview">
          ${snap.showTextPreview ? 'Hide Preview Text' : 'Show Preview Text'}
          <span slot="shortcut">G</span>
        </en-menu-item>
        <en-menu-item action="toggle-debug-ui">
          ${snap.debugUiEnabled ? 'Hide Debug Panel' : 'Show Debug Panel'}
          <span slot="shortcut">⌥D</span>
        </en-menu-item>
      `;
    }

    return html`
      <en-menu-item action="add-obj-at-point">
        Add Object Here ${coordsLabel}
        <span slot="shortcut">O</span>
      </en-menu-item>
      <en-menu-item action="add-text-at-point">
        Add Text Here ${coordsLabel}
        <span slot="shortcut">T</span>
      </en-menu-item>
      ${
        pt?.sampledHex
          ? html`
            <en-menu-item action="sample-pixel-color">
              Sample Color ${pt.sampledHex} into Palette
            </en-menu-item>
          `
          : nothing
      }
      <div class="menu-divider" role="separator"></div>
      <en-menu-item action="toggle-bbox-tags">
        ${snap.showBBoxTags ? 'Hide Box Labels' : 'Show Box Labels'}
        <span slot="shortcut">L</span>
      </en-menu-item>
      <en-menu-item action="toggle-text-preview">
        ${snap.showTextPreview ? 'Hide Preview Text' : 'Show Preview Text'}
        <span slot="shortcut">G</span>
      </en-menu-item>
      <en-menu-item action="edit-background">Edit Background &amp; Setting</en-menu-item>
      <en-menu-item action="edit-scene">Edit Scene &amp; Camera</en-menu-item>
      <en-menu-item action="edit-style">Edit Style, Lighting &amp; Palette</en-menu-item>
      ${
        snap.coherencyAdvisories.length > 0
          ? html`
            <div class="menu-divider" role="separator"></div>
            <en-menu-item action="normalize-qwen4">
              Update ${snap.coherencyAdvisories.length} Linked Field${
                snap.coherencyAdvisories.length === 1 ? '' : 's'
              } Automatically
            </en-menu-item>
          `
          : nothing
      }
    `;
  }

  #renderDebugDumpDrawer(snap: IdeogramCanvasSnapshot) {
    if (!snap.debugUiEnabled) return nothing;
    const dumpObj = this.#getDebugDumpPayload();
    const dumpJson = `${JSON.stringify(dumpObj, null, 2)}\n`;
    const trace = snap.diagnosticTrace;

    return html`
      <en-drawer
        id="debug-dump-drawer"
        for="open-debug-dump-button"
        placement="end"
        presentation="responsive"
        label="Studio Debug State Dump &amp; Trace"
      >
        <div class="debug-dump-stack" data-testid="debug-dump-drawer-content">
          <div class="debug-dump-badges">
            <en-badge variant="accent">Mode: ${snap.studio.draft.operation}</en-badge>
            <en-badge variant=${snap.studio.runState.phase === 'failed' ? 'danger' : 'neutral'}>
              Phase: ${snap.studio.runState.phase}
            </en-badge>
            <en-badge variant=${snap.studio.modelsStatus.reachable ? 'success' : 'warning'}>
              DiffusionBear: ${snap.studio.modelsStatus.reachable ? 'Online' : 'Offline'}
            </en-badge>
            <en-badge variant=${snap.ollamaStatus.reachable ? 'success' : 'neutral'}>
              Ollama: ${snap.ollamaStatus.reachable ? 'Online' : 'Fallback'}
            </en-badge>
            <en-badge variant="neutral">GPU: ${this.gpuBackendLabel}</en-badge>
          </div>

          <div class="debug-dump-actions">
            <en-button
              id="drawer-copy-debug-dump-button"
              variant="primary"
              size="small"
              @click=${async () => {
                if (typeof navigator !== 'undefined' && navigator.clipboard) {
                  await navigator.clipboard.writeText(dumpJson);
                  this.copiedDebugDump = true;
                  setTimeout(() => {
                    this.copiedDebugDump = false;
                  }, 1600);
                }
              }}
            >
              ${this.copiedDebugDump ? 'Copied Debug JSON' : 'Copy JSON State Dump'}
            </en-button>
            <en-button
              id="drawer-download-debug-dump-button"
              variant="secondary"
              size="small"
              @click=${() => this.#downloadTextFile('ideogram-debug-dump.json', dumpJson)}
            >
              Download .json
            </en-button>
            <en-button
              id="drawer-clear-trace-button"
              variant="ghost"
              size="small"
              ?disabled=${trace.length === 0}
              @click=${() => this.#store.clearDiagnosticTrace()}
            >
              Clear Trace (${trace.length})
            </en-button>
          </div>

          <div>
            <p class="drawer-section-title">Recent Request &amp; Sync Trace (${trace.length})</p>
            ${
              trace.length === 0
                ? html`
                  <p class="drawer-empty">
                    No API requests recorded yet. Click Generate/Compile or edit linked fields to capture live traces.
                  </p>
                `
                : html`
                  <div class="debug-trace-list" data-testid="debug-trace-list">
                    ${trace.map(
                      (entry) => html`
                        <div class="debug-trace-row">
                          <div class="debug-trace-top">
                            <span>${entry.method} ${entry.endpoint}</span>
                            <span>
                              ${entry.httpStatus ?? 'ERR'} · ${entry.durationMs}ms
                            </span>
                          </div>
                          <div>${entry.summary}</div>
                        </div>
                      `,
                    )}
                  </div>
                `
            }
          </div>

          <div>
            <p class="drawer-section-title">Full State Dump JSON</p>
            <pre
              class="debug-dump-pre"
              tabindex="0"
              role="region"
              aria-label="Diagnostic state dump JSON"
              data-testid="debug-state-dump-json"
            ><code translate="no">${dumpJson}</code></pre>
          </div>
        </div>
      </en-drawer>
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
      inspectorDock,
      leftPanelMode,
      leftSplitPct,
      inspectorRightSplitPct,
      inspectorBottomSplitPct,
      debugUiEnabled,
      canUndo,
      canRedo,
      undoLabel,
      redoLabel,
      savedPrompts,
      storedGenerations,
      cursorNormCoords,
      zoom,
    } = snap;
    const isBusy = studio.runState.phase === 'submitting' || studio.runState.phase === 'polling';
    const elements = studio.draft.caption.elements;

    const navigationTools: readonly {
      id: CanvasToolId;
      label: string;
      key: string;
      icon: StudioIconName;
    }[] = [
      { id: 'select', label: 'Select', key: 'V', icon: 'pointer' },
      { id: 'pan', label: 'Pan', key: 'H', icon: 'hand' },
    ];

    const creationTools: readonly {
      id: CanvasToolId;
      label: string;
      key: string;
      icon: StudioIconName;
    }[] = [
      { id: 'draw-obj', label: '+ Obj', key: 'O', icon: 'obj' },
      { id: 'draw-text', label: '+ Text', key: 'T', icon: 'text' },
      { id: 'magic-element', label: 'Magic', key: 'M', icon: 'wand' },
    ];

    const modes: readonly { id: CanvasDeconstructionMode; label: string }[] = [
      { id: 'ghost-deconstruct', label: 'Preview' },
      { id: 'split-compare', label: 'Split' },
      { id: 'raw-placeholder', label: 'Original' },
      { id: 'wireframe-only', label: 'Boxes' },
    ];

    const activeOperation = studio.draft.operation;
    const ideogramApiConfigured = Boolean(studio.modelsStatus.ideogramApiConfigured);
    const workflowModeLabel = WORKFLOW_OPERATION_LABELS[activeOperation];
    const generateCtaLabel = isBusy
      ? 'Generating…'
      : activeOperation === 'generate' || ideogramApiConfigured
        ? WORKFLOW_LIVE_CTA_LABELS[activeOperation]
        : 'Prepare Request';
    const topSuggestion = snap.operationSuggestions[0] ?? null;

    const gpuLabel = this.gpuBackendLabel;
    const inspectorSplitValue =
      inspectorDock === 'bottom' ? inspectorBottomSplitPct : inspectorRightSplitPct;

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
          <h1 class="sr-only">Ideogram Canvas</h1>
          <ideogram-surface-nav active="canvas"></ideogram-surface-nav>

          <div
            class="action-cluster"
            role="group"
            aria-label="New generation, prompt presets, and saved library"
          >
            <en-button
              id="new-generation-button"
              class="mobile-hide-chrome"
              variant="secondary"
              size="small"
            >
              ${renderStudioIcon('new-doc', { slot: 'prefix' })}
              <span slot="label">+ New</span>
            </en-button>

            <en-button
              id="prompts-drawer-trigger"
              class="desktop-only-chrome"
              variant="secondary"
              size="small"
            >
              <en-icon slot="prefix" name="file" size="inherit"></en-icon>
              <span slot="label">
                ${savedPrompts.length > 0 ? `Prompts (${savedPrompts.length})` : 'Prompts'}
              </span>
            </en-button>

            <en-button
              id="quick-save-prompt-button"
              class="ultra-wide-chrome"
              variant="ghost"
              size="small"
              @click=${() => void this.#handleQuickSavePrompt()}
            >
              Save
            </en-button>
          </div>

          <en-button-group class="mobile-hide-chrome" size="small" label="Edit history">
            <en-button
              id="undo-button"
              variant="secondary"
              size="inherit"
              icon-only
              ?disabled=${!canUndo}
              @click=${() => this.#store.undo()}
            >
              <en-icon slot="prefix" name="undo" size="inherit"></en-icon>
              <span slot="label">${undoLabel ? `Undo: ${undoLabel}` : 'Undo'}</span>
            </en-button>
            <en-tooltip for="undo-button">
              <span slot="content">${undoLabel ? `Undo: ${undoLabel} (⌘Z)` : 'Undo (⌘Z)'}</span>
            </en-tooltip>

            <en-button
              id="redo-button"
              variant="secondary"
              size="inherit"
              icon-only
              ?disabled=${!canRedo}
              @click=${() => this.#store.redo()}
            >
              <en-icon slot="prefix" name="redo" size="inherit"></en-icon>
              <span slot="label">${redoLabel ? `Redo: ${redoLabel}` : 'Redo'}</span>
            </en-button>
            <en-tooltip for="redo-button">
              <span slot="content">${redoLabel ? `Redo: ${redoLabel} (⇧⌘Z)` : 'Redo (⇧⌘Z)'}</span>
            </en-tooltip>
          </en-button-group>
        </div>

        <div class="topbar-right">
          <en-button
            id="coherency-popover-trigger"
            class="mobile-hide-chrome"
            variant=${
              snap.normalization.pendingProposal
                ? 'primary'
                : coherencyAdvisories.length > 0
                  ? 'secondary'
                  : 'ghost'
            }
            size="small"
          >
            <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
            <span slot="label">
              ${
                snap.normalization.pendingProposal
                  ? `${coherencyAdvisories.length} Update${coherencyAdvisories.length === 1 ? '' : 's'} Ready`
                  : snap.normalization.proactiveBusy
                    ? 'Checking…'
                    : coherencyAdvisories.length > 0
                      ? `${coherencyAdvisories.length} Update${coherencyAdvisories.length === 1 ? '' : 's'}`
                      : 'Consistent'
              }
            </span>
          </en-button>

          <en-popover
            id="coherency-popover"
            for="coherency-popover-trigger"
            label="Keep Prompt Details Consistent"
            arrow
          >
            <div class="popover-inner">
              <ideogram-coherency-panel
                id-prefix="popover"
                .store=${this.#store}
                @ideogram-normalize-request=${this.#handleNormalizeRequest}
                @ideogram-prefs-changed=${() => this.#persistPrefs()}
              ></ideogram-coherency-panel>
            </div>
          </en-popover>

          <en-button
            id="generations-drawer-trigger"
            class="medium-only-chrome"
            variant="ghost"
            size="small"
          >
            ${renderStudioIcon('image', { slot: 'prefix' })}
            <span slot="label">
              ${storedGenerations.length > 0 ? `Generations (${storedGenerations.length})` : 'Generations'}
            </span>
          </en-button>

          <span class="bar-sep medium-only-chrome" aria-hidden="true"></span>

          <div
            class="action-cluster desktop-only-chrome"
            role="group"
            aria-label="Workspace panels and diagnostics"
          >
            <en-toggle-button
              id="toggle-debug-ui-button"
              class="medium-only-chrome"
              variant="ghost"
              size="small"
              .pressed=${debugUiEnabled}
              @en-change=${() => {
                this.#store.toggleDebugUi();
                this.#persistPrefs();
              }}
            >
              ${renderStudioIcon('bug', { slot: 'prefix' })}
              Debug
            </en-toggle-button>

            <en-button
              id="toggle-inspector-dock-button"
              class="wide-only-chrome"
              variant="ghost"
              size="small"
              icon-only
              @click=${() => {
                this.#store.toggleInspectorDock();
                this.#persistPrefs();
              }}
            >
              ${renderStudioIcon(inspectorDock === 'bottom' ? 'dock-bottom' : 'dock-right', {
                slot: 'prefix',
              })}
              <span slot="label">
                ${inspectorDock === 'bottom' ? 'Dock: Bottom' : 'Dock: Right'}
              </span>
            </en-button>
            <en-tooltip for="toggle-inspector-dock-button">
              <span slot="content">
                ${inspectorDock === 'bottom' ? 'Inspector Dock: Bottom' : 'Inspector Dock: Right'}
              </span>
            </en-tooltip>

            <en-toggle-button
              id="toggle-inspector-button"
              class="medium-only-chrome"
              variant="ghost"
              size="small"
              .pressed=${!inspectorCollapsed}
              @en-change=${() => {
                this.#store.toggleInspectorCollapsed();
                this.#persistPrefs();
              }}
            >
              Inspector
            </en-toggle-button>
          </div>

          <en-button
            id="workflow-mode-trigger"
            class="mobile-hide-chrome"
            variant="secondary"
            size="small"
          >
            ${renderStudioIcon('sliders', { slot: 'prefix' })}
            <span slot="label"><span class="desktop-only-chrome">Mode: </span>${workflowModeLabel}</span>
            <en-icon slot="suffix" name="chevron-down" size="inherit"></en-icon>
          </en-button>

          <en-popover
            id="workflow-mode-popover"
            for="workflow-mode-trigger"
            label="Choose What You Want to Do"
            arrow
          >
            <div class="workflow-popover-list" data-testid="workflow-mode-popover-list">
              ${IDEOGRAM_OPERATIONS.map((op) => {
                const isActiveOp = activeOperation === op.id;
                const runsLive = op.id === 'generate' || ideogramApiConfigured;
                return html`
                  <button
                    type="button"
                    id=${`workflow-switch-${op.id}`}
                    class="workflow-option-row"
                    data-active=${isActiveOp ? 'true' : 'false'}
                    aria-pressed=${isActiveOp ? 'true' : 'false'}
                    @click=${() => {
                      if (op.id === 'edit' && snap.editDelta.totalEdits > 0) {
                        this.#store.syncSpatialEditsToInstructionCaption({ switchToEdit: true });
                      } else {
                        this.#store.studioStore.setOperation(op.id);
                      }
                      this.#closeDrawer('workflow-mode-popover');
                    }}
                  >
                    <span class="workflow-option-copy">
                      <span class="workflow-option-title">
                        ${WORKFLOW_OPERATION_LABELS[op.id]}
                        ${
                          runsLive
                            ? nothing
                            : html`<en-badge variant="neutral" style="margin-inline-start:0.35rem;">Export only</en-badge>`
                        }
                      </span>
                      <span class="workflow-option-desc">
                        ${WORKFLOW_OPERATION_OUTCOMES[op.id]}
                      </span>
                    </span>
                    <span class="workflow-option-pill" aria-hidden="true">
                      ${isActiveOp ? 'Active' : 'Use'}
                    </span>
                  </button>
                `;
              })}
              ${
                !ideogramApiConfigured
                  ? html`
                    <p
                      class="workflow-option-desc"
                      style="margin:0.35rem 0.25rem 0.1rem;font-size:0.7rem;"
                      data-testid="workflow-export-only-hint"
                    >
                      Connect an Ideogram account key in settings to run Export only modes directly.
                    </p>
                  `
                  : nothing
              }
            </div>
          </en-popover>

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
            <span slot="label">${generateCtaLabel}</span>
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

      <main
        id="canvas-stage-main"
        class="workspace"
        data-left-mode=${leftPanelMode}
        style=${
          this.#prefsHydrated
            ? `--left-split-pct:${leftSplitPct}%;--inspector-right-pct:${inspectorRightSplitPct}%;--inspector-bottom-pct:${inspectorBottomSplitPct}%;`
            : ''
        }
        tabindex="-1"
        @ideogram-normalize-request=${this.#handleNormalizeRequest}
        @ideogram-sample-region=${this.#handleSampleRegionEvent}
        @ideogram-magic-element-request=${this.#handleMagicElementRequest}
        @ideogram-typography-change=${this.#handleTypographyChange}
        @ideogram-typography-resync=${this.#handleTypographyResync}
        @ideogram-toggle-text-preview=${(ev: CustomEvent<{ readonly show: boolean }>) => {
          this.#store.setShowTextPreview(Boolean(ev.detail?.show));
          this.#persistPrefs();
        }}
        @ideogram-prefs-changed=${() => this.#persistPrefs()}
      >
        <div class="mobile-layer-bar" role="region" aria-label="Compact layer and workspace bar">
          <div class="mobile-layer-bar-start">
            <en-button
              id="mobile-layers-drawer-trigger"
              variant="secondary"
              size="small"
              popup-role="dialog"
            >
              ${renderStudioIcon('layers', { slot: 'prefix' })}
              <span slot="label">${this.#describeActiveSelection(snap)}</span>
              <en-icon slot="suffix" name="chevron-down" size="inherit"></en-icon>
            </en-button>
            <en-button
              variant="ghost"
              size="small"
              @click=${() =>
                this.#store.addElementAtBBox('obj', [260, 260, 740, 740], {
                  desc: 'Foreground hero object with specific material and lighting cues.',
                })}
            >
              ${renderStudioIcon('obj', { slot: 'prefix' })}
              + Obj
            </en-button>
          </div>

          <div class="mobile-layer-bar-end">
            <en-button
              variant="ghost"
              size="small"
              icon-only
              ?disabled=${!canUndo}
              @click=${() => this.#store.undo()}
            >
              <en-icon slot="prefix" name="undo" size="inherit"></en-icon>
              <span slot="label">Undo</span>
            </en-button>
            <en-button
              variant="ghost"
              size="small"
              icon-only
              ?disabled=${!canRedo}
              @click=${() => this.#store.redo()}
            >
              <en-icon slot="prefix" name="redo" size="inherit"></en-icon>
              <span slot="label">Redo</span>
            </en-button>
            <en-toggle-button
              variant="ghost"
              size="small"
              .pressed=${debugUiEnabled}
              @en-change=${() => {
                this.#store.toggleDebugUi();
                this.#persistPrefs();
              }}
            >
              Debug
            </en-toggle-button>
          </div>
        </div>

        ${
          leftPanelMode === 'rail'
            ? this.#renderCompactIconRail(snap)
            : this.#renderExpandedLayerPanel(snap)
        }

        ${
          leftPanelMode === 'expanded'
            ? html`
              <en-splitter
                id="left-panel-splitter"
                class="pane-splitter"
                orientation="vertical"
                aria-controls="layers-outline-pane"
                label="Resize layers panel width"
                .min=${12}
                .max=${34}
                .step=${1}
                .value=${leftSplitPct}
                @en-change=${(ev: CustomEvent<{ readonly proposed: number }>) => {
                  this.#store.setLeftSplitPct(ev.detail.proposed);
                  this.#persistPrefs();
                }}
              ></en-splitter>
            `
            : nothing
        }

        <div
          class="stage-and-inspector"
          data-dock=${inspectorDock}
          data-collapsed=${inspectorCollapsed ? 'true' : 'false'}
        >
          <section
            id="canvas-stage-pane"
            class="stage-column"
            aria-label="Interactive WebGPU composition canvas"
          >
            <div class="canvas-subbar" role="region" aria-label="Canvas tools and viewport modes">
              <div class="canvas-subbar-start">
                <en-button-group size="small" label="Pointer and pan navigation">
                  ${navigationTools.map(
                    (t) => html`
                      <en-toggle-button
                        id=${`tool-${t.id}`}
                        variant="secondary"
                        size="inherit"
                        .pressed=${activeTool === t.id}
                        @en-change=${(e: Event) =>
                          handleExclusiveToggle(e, activeTool === t.id, () =>
                            this.#store.setActiveTool(t.id),
                          )}
                      >
                        ${renderStudioIcon(t.icon, { slot: 'prefix' })}
                        ${t.label}
                      </en-toggle-button>
                    `,
                  )}
                </en-button-group>

                <en-button-group size="small" label="Draw bounding box regions">
                  ${creationTools.map(
                    (t) => html`
                      <en-toggle-button
                        id=${`tool-${t.id}`}
                        variant="secondary"
                        size="inherit"
                        .pressed=${activeTool === t.id}
                        @en-change=${(e: Event) =>
                          handleExclusiveToggle(e, activeTool === t.id, () =>
                            this.#store.setActiveTool(t.id),
                          )}
                      >
                        ${renderStudioIcon(t.icon, { slot: 'prefix' })}
                        ${t.label}
                      </en-toggle-button>
                    `,
                  )}
                </en-button-group>

                <en-button-group size="small" label="Color sampling and context menu">
                  <en-toggle-button
                    id="tool-eyedropper"
                    variant="secondary"
                    size="inherit"
                    icon-only
                    .pressed=${activeTool === 'eyedropper'}
                    @en-change=${(e: Event) =>
                      handleExclusiveToggle(e, activeTool === 'eyedropper', () =>
                        this.#store.setActiveTool('eyedropper'),
                      )}
                  >
                    ${renderStudioIcon('eyedropper', { slot: 'prefix' })}
                    <span slot="label">Eyedropper (I)</span>
                  </en-toggle-button>

                  <en-button
                    id="canvas-actions-menu-button"
                    variant="secondary"
                    size="inherit"
                    popup-role="menu"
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
                            clientY: Math.round(rect.bottom + 6),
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
                    Actions
                    <en-icon slot="suffix" name="chevron-down" size="inherit"></en-icon>
                  </en-button>
                </en-button-group>
              </div>

              <div class="canvas-subbar-end">
                ${
                  deconstruction.hasPlaceholderImage
                    ? html`
                      <en-button-group
                        size="small"
                        label="Placeholder deconstruction view"
                        data-testid="placeholder-hud"
                      >
                        ${
                          deconstruction.placeholderDetachedReason
                            ? html`
                              <en-button
                                variant="secondary"
                                size="inherit"
                                @click=${() => this.#store.setPlaceholderOverride('force-show')}
                              >
                                Re-attach Image
                              </en-button>
                            `
                            : modes.map(
                                (m) => html`
                                  <en-toggle-button
                                    variant="secondary"
                                    size="inherit"
                                    .pressed=${deconstructionMode === m.id}
                                    @en-change=${(e: Event) =>
                                      handleExclusiveToggle(e, deconstructionMode === m.id, () =>
                                        this.#store.setDeconstructionMode(m.id),
                                      )}
                                  >
                                    ${m.label}
                                  </en-toggle-button>
                                `,
                              )
                        }
                      </en-button-group>
                    `
                    : nothing
                }

                <en-button-group size="small" label="Canvas overlay display">
                  <en-toggle-button
                    id="toggle-bbox-tags-button"
                    variant="secondary"
                    size="inherit"
                    .pressed=${snap.showBBoxTags}
                    @en-change=${() => {
                      this.#store.toggleBBoxTags();
                      this.#persistPrefs();
                    }}
                  >
                    ${renderStudioIcon('tag', { slot: 'prefix' })}
                    Tags
                  </en-toggle-button>
                  <en-tooltip for="toggle-bbox-tags-button">
                    <span slot="content">
                      ${snap.showBBoxTags ? 'Hide Box Labels (L)' : 'Show Box Labels (L)'}
                    </span>
                  </en-tooltip>

                  <en-toggle-button
                    id="toggle-text-preview-button"
                    variant="secondary"
                    size="inherit"
                    .pressed=${snap.showTextPreview}
                    @en-change=${() => {
                      this.#store.toggleTextPreview();
                      this.#persistPrefs();
                    }}
                  >
                    ${renderStudioIcon('text', { slot: 'prefix' })}
                    Text
                  </en-toggle-button>
                  <en-tooltip for="toggle-text-preview-button">
                    <span slot="content">
                      ${
                        snap.showTextPreview
                          ? 'Hide Preview Text Overlay (G)'
                          : 'Show Preview Text Overlay (G)'
                      }
                    </span>
                  </en-tooltip>
                </en-button-group>

                <ideogram-zoom-controls
                  .zoom=${zoom}
                  .showFitAll=${true}
                  fit-label="Fit All"
                  @zoom-out=${() => this.#store.setZoom(zoom - 0.15)}
                  @zoom-reset=${() => this.#store.resetViewport()}
                  @zoom-in=${() => this.#store.setZoom(zoom + 0.15)}
                  @zoom-fit=${() => this.#store.resetViewport()}
                ></ideogram-zoom-controls>
              </div>
            </div>

            ${
              activeTool === 'magic-element'
                ? html`
                  <div
                    class="magic-element-bar"
                    data-testid="magic-element-bar"
                    role="region"
                    aria-label="Smart Item and Text placement controls"
                  >
                    <div class="magic-controls-row">
                      <en-segmented-control
                        id="magic-kind-control"
                        label="Element type"
                        size="small"
                        value=${snap.magicElementKind}
                        @en-change=${(ev: Event) =>
                          observeAcceptedChange(
                            ev,
                            (host: HTMLElement & { value: string }) => host.value,
                            (val) =>
                              this.#store.setMagicElementKind(val === 'text' ? 'text' : 'obj'),
                          )}
                      >
                        <en-segmented-item value="obj">Magic Item</en-segmented-item>
                        <en-segmented-item value="text">Magic Text</en-segmented-item>
                      </en-segmented-control>

                      <en-text-field
                        id="magic-idea-input"
                        class="magic-idea-field"
                        label="Optional idea"
                        size="small"
                        placeholder=${
                          snap.magicElementKind === 'text'
                            ? 'Headline idea (optional)…'
                            : 'Subject idea (optional, e.g. brass lantern)…'
                        }
                        value=${snap.magicElementIdea}
                        @en-input=${(ev: Event) =>
                          observeLiveDraftInput(ev, (val) => this.#store.setMagicElementIdea(val))}
                        @en-change=${(ev: Event) =>
                          observeAcceptedChange(
                            ev,
                            (host: HTMLElement & { value: string }) => host.value,
                            (val) => this.#store.setMagicElementIdea(val),
                          )}
                      ></en-text-field>

                      <en-button
                        id="magic-auto-place-button"
                        variant="primary"
                        size="small"
                        ?disabled=${snap.magicElementBusy}
                        @click=${() =>
                          void this.#handleMagicElementRequest(
                            new CustomEvent<MagicElementRequestDetail>(
                              'ideogram-magic-element-request',
                              {
                                detail: {
                                  kind: snap.magicElementKind,
                                  idea: snap.magicElementIdea,
                                },
                              },
                            ),
                          )}
                      >
                        ${renderStudioIcon('wand', { slot: 'prefix' })}
                        ${snap.magicElementBusy ? 'Placing…' : 'Auto-Place Now'}
                      </en-button>
                    </div>

                    <p class="magic-hint">
                      Click Auto-Place Now to choose a spot automatically, or drag on the canvas to set the exact box first.
                    </p>
                  </div>
                `
                : nothing
            }

            ${
              this.runFeedbackBanner
                ? html`
                  <div
                    class="run-feedback-banner"
                    data-variant=${this.runFeedbackBanner.variant}
                    data-testid="run-feedback-banner"
                    role="status"
                    aria-live="polite"
                  >
                    <div class="suggestion-banner-copy">
                      <p class="suggestion-banner-title">${this.runFeedbackBanner.title}</p>
                      <p class="suggestion-banner-detail">${this.runFeedbackBanner.detail}</p>
                    </div>
                    <div class="suggestion-banner-actions">
                      ${
                        this.runFeedbackBanner.describedText
                          ? html`
                            <en-button
                              id="feedback-apply-description-button"
                              size="small"
                              variant="primary"
                              @click=${() => {
                                const text = this.runFeedbackBanner?.describedText;
                                if (text) {
                                  this.#store.studioStore.setCaptionField(
                                    'highLevelDescription',
                                    text,
                                  );
                                  this.#store.select({ kind: 'scene' });
                                  this.runFeedbackBanner = null;
                                }
                              }}
                            >
                              Use as Scene Description
                            </en-button>
                          `
                          : nothing
                      }
                      ${
                        this.runFeedbackBanner.showInspectEnvelope
                          ? html`
                            <en-button
                              id="feedback-inspect-envelope-button"
                              size="small"
                              variant="primary"
                              @click=${() => {
                                this.#store.select({ kind: 'json' });
                                this.renderRoot
                                  .querySelector<IdeogramJitInspector>('ideogram-jit-inspector')
                                  ?.scrollToTop();
                              }}
                            >
                              View Request
                            </en-button>
                          `
                          : nothing
                      }
                      ${
                        this.runFeedbackBanner.showSwitchToCreate
                          ? html`
                            <en-button
                              id="feedback-switch-create-button"
                              size="small"
                              variant="secondary"
                              @click=${() => {
                                this.#store.studioStore.setOperation('generate');
                                this.#store.studioStore.clearCompiledEnvelope();
                                this.runFeedbackBanner = null;
                              }}
                            >
                              Switch to Create
                            </en-button>
                          `
                          : nothing
                      }
                      <en-button
                        id="dismiss-run-feedback-button"
                        size="small"
                        variant="ghost"
                        icon-only
                        @click=${() => {
                          this.runFeedbackBanner = null;
                        }}
                      >
                        <en-icon slot="prefix" name="close" size="inherit"></en-icon>
                        <span slot="label">Dismiss notice</span>
                      </en-button>
                    </div>
                  </div>
                `
                : nothing
            }

            ${
              snap.normalization.pendingProposal
                ? html`
                  <div
                    class="proactive-sync-banner"
                    data-testid="proactive-sync-banner"
                    role="region"
                    aria-label="Suggested prompt consistency updates"
                  >
                    <div class="suggestion-banner-copy">
                      <p class="suggestion-banner-title">
                        Suggested Prompt Updates Ready (${snap.normalization.pendingProposal.result.changedFields.length} field${
                          snap.normalization.pendingProposal.result.changedFields.length === 1
                            ? ''
                            : 's'
                        })
                      </p>
                      <p class="suggestion-banner-detail">
                        ${
                          snap.normalization.pendingProposal.result.summaryOfChanges[0] ??
                          'Keep your scene description and style aligned with your latest canvas edits.'
                        }
                      </p>
                    </div>
                    <div class="suggestion-banner-actions">
                      <en-button
                        id="accept-proactive-sync-button"
                        size="small"
                        variant="primary"
                        @click=${() => this.#store.acceptPendingNormalizationProposal()}
                      >
                        <en-icon slot="prefix" name="sparkles" size="inherit"></en-icon>
                        <span slot="label">Apply Updates</span>
                      </en-button>
                      <en-button
                        id="review-proactive-sync-button"
                        size="small"
                        variant="secondary"
                        @click=${() => this.#store.select({ kind: 'json' })}
                      >
                        Review Changes
                      </en-button>
                      <en-button
                        id="dismiss-proactive-sync-button"
                        size="small"
                        variant="ghost"
                        icon-only
                        @click=${() => this.#store.dismissPendingNormalizationProposal()}
                      >
                        <en-icon slot="prefix" name="close" size="inherit"></en-icon>
                        <span slot="label">Dismiss suggested updates</span>
                      </en-button>
                    </div>
                  </div>
                `
                : nothing
            }

            ${
              !this.runFeedbackBanner && topSuggestion
                ? html`
                  <div
                    class="suggestion-banner"
                    data-testid="operation-suggestion-banner"
                    role="region"
                    aria-label="Suggested next step"
                  >
                    <div class="suggestion-banner-copy">
                      <p class="suggestion-banner-title">${topSuggestion.title}</p>
                      <p class="suggestion-banner-detail">${topSuggestion.detail}</p>
                    </div>
                    <div class="suggestion-banner-actions">
                      ${topSuggestion.actions.map(
                        (act) => html`
                          <en-button
                            id=${`suggestion-action-${act.id}`}
                            size="small"
                            variant=${act.primary ? 'primary' : 'secondary'}
                            @click=${() =>
                              this.#store.applyOperationSuggestionAction(topSuggestion.id, act)}
                          >
                            ${act.label}
                          </en-button>
                        `,
                      )}
                      <en-button
                        id="dismiss-operation-suggestion-button"
                        size="small"
                        variant="ghost"
                        icon-only
                        @click=${() => this.#store.dismissOperationSuggestion(topSuggestion.id)}
                      >
                        <en-icon slot="prefix" name="close" size="inherit"></en-icon>
                        <span slot="label">Dismiss suggestion</span>
                      </en-button>
                    </div>
                  </div>
                `
                : nothing
            }

            ${
              isBusy
                ? html`
                  <div class="run-toast" role="status" aria-live="polite">
                    <span>
                      ${
                        studio.runState.progress
                          ? `Rendering step ${studio.runState.progress.step} of ${studio.runState.progress.steps}…`
                          : 'Generating image…'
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
              @ideogram-open-new-generation=${(
                ev: CustomEvent<{ readonly startMode?: NewGenerationStartMode }>,
              ) => this.#openNewGenerationDialog(ev.detail?.startMode)}
              @ideogram-drop-reference-files=${(
                ev: CustomEvent<{ readonly files: readonly File[] }>,
              ) => void this.#importReferenceFiles(ev.detail.files, { makeActivePlate: true })}
              @ideogram-gpu-status=${(ev: CustomEvent<{ readonly backend: string }>) => {
                this.gpuBackendLabel = ev.detail.backend === 'webgpu' ? 'WebGPU' : 'Canvas 2D';
              }}
            ></ideogram-webgpu-canvas>

            ${
              snap.referenceStripExpanded
                ? (
                    () => {
                      const stageEl =
                        this.renderRoot.querySelector<HTMLElement>('#canvas-stage-pane');
                      const stageHeight = stageEl?.getBoundingClientRect().height || 720;
                      const splitPct = stripHeightToSplitterPct(
                        snap.referenceStripHeightPx,
                        stageHeight,
                      );
                      return html`
                      <en-splitter
                        id="reference-strip-splitter"
                        class="strip-resize-splitter"
                        orientation="horizontal"
                        aria-controls="canvas-reference-strip"
                        label="Resize References and Generations tray height"
                        .min=${STRIP_SPLIT_MIN_PCT}
                        .max=${STRIP_SPLIT_MAX_PCT}
                        .step=${2}
                        .value=${splitPct}
                        @en-change=${(ev: CustomEvent<{ readonly proposed?: number }>) => {
                          if (
                            ev.target !== ev.currentTarget ||
                            typeof ev.detail?.proposed !== 'number'
                          ) {
                            return;
                          }
                          const liveStageH =
                            this.renderRoot
                              .querySelector<HTMLElement>('#canvas-stage-pane')
                              ?.getBoundingClientRect().height || 720;
                          const nextPx = splitterPctToStripHeight(ev.detail.proposed, liveStageH);
                          this.#store.setReferenceStripHeightPx(nextPx);
                          this.#persistPrefs();
                        }}
                      ></en-splitter>
                    `;
                    }
                  )()
                : nothing
            }

            <ideogram-reference-strip
              id="canvas-reference-strip"
              .store=${this.#store}
              @ideogram-request-reference-upload=${() =>
                this.renderRoot
                  .querySelector<HTMLInputElement>('#reference-strip-file-input')
                  ?.click()}
              @ideogram-request-sample-reference=${this.#handleLoadSamplePlaceholder}
              @ideogram-extract-asset-palette=${this.#handleExtractAssetPalette}
            ></ideogram-reference-strip>

            <input
              id="reference-strip-file-input"
              class="hidden-file-input"
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp"
              aria-label="Import reference images into Reference Strip"
              @change=${this.#handleUploadPlaceholderFile}
            />

            ${
              debugUiEnabled
                ? html`
                  <div
                    class="debug-telemetry-bar"
                    data-testid="debug-telemetry-bar"
                    role="region"
                    aria-label="Canvas debug telemetry"
                  >
                    <div class="debug-metrics">
                      <span>GPU: ${gpuLabel}</span>
                      <span class="debug-dot-sep">·</span>
                      <span>Mode: ${studio.draft.operation}/${studio.runState.phase}</span>
                      <span class="debug-dot-sep">·</span>
                      <span>
                        Frame: ${studio.draft.generation.width}×${studio.draft.generation.height}
                      </span>
                      <span class="debug-dot-sep">·</span>
                      <span>
                        Cursor:
                        ${
                          cursorNormCoords
                            ? `[y:${cursorNormCoords.y}, x:${cursorNormCoords.x}]`
                            : '[y:—, x:—]'
                        }
                      </span>
                      <span class="debug-dot-sep">·</span>
                      <span>
                        Budget: ${studio.validation.stats.compactChars.toLocaleString('en-US')}/6,200c
                        (~${studio.validation.stats.estimatedTokens}/2,048t)
                      </span>
                      ${
                        snap.diagnosticTrace[0]
                          ? html`
                            <span class="debug-dot-sep">·</span>
                            <span>
                              Last: ${snap.diagnosticTrace[0].method}
                              ${snap.diagnosticTrace[0].endpoint}
                              (${snap.diagnosticTrace[0].httpStatus ?? 'ERR'})
                            </span>
                          `
                          : nothing
                      }
                      ${
                        deconstruction.similarity
                          ? html`
                            <span class="debug-dot-sep">·</span>
                            <span>
                              System 1 (${deconstruction.similarity.model}):
                              ${Math.round(deconstruction.similarity.sameSceneProbability * 100)}%
                            </span>
                          `
                          : nothing
                      }
                    </div>
                    <div class="action-cluster">
                      <en-button
                        id="open-debug-dump-button"
                        variant="secondary"
                        size="small"
                      >
                        ${renderStudioIcon('terminal', { slot: 'prefix' })}
                        State Dump
                      </en-button>
                      <en-button
                        id="copy-debug-dump-button"
                        variant="ghost"
                        size="small"
                        @click=${async () => {
                          const dumpJson = `${JSON.stringify(this.#getDebugDumpPayload(), null, 2)}\n`;
                          if (typeof navigator !== 'undefined' && navigator.clipboard) {
                            await navigator.clipboard.writeText(dumpJson);
                            this.copiedDebugDump = true;
                            setTimeout(() => {
                              this.copiedDebugDump = false;
                            }, 1600);
                          }
                        }}
                      >
                        ${this.copiedDebugDump ? 'Copied Dump' : 'Copy Dump'}
                      </en-button>
                      <en-button
                        variant="ghost"
                        size="small"
                        @click=${() => this.#store.setInspectorTab('json')}
                      >
                        JSON
                      </en-button>
                      <en-button
                        variant="ghost"
                        size="small"
                        icon-only
                        @click=${() => {
                          this.#store.setDebugUiEnabled(false);
                          this.#persistPrefs();
                        }}
                      >
                        <en-icon slot="prefix" name="close" size="inherit"></en-icon>
                        <span slot="label">Close debug telemetry</span>
                      </en-button>
                    </div>
                  </div>
                `
                : nothing
            }
          </section>

          <en-splitter
            id="inspector-panel-splitter"
            class="pane-splitter"
            ?hidden=${inspectorCollapsed}
            .orientation=${inspectorDock === 'bottom' ? 'horizontal' : 'vertical'}
            aria-controls="canvas-stage-pane"
            .label=${
              inspectorDock === 'bottom'
                ? 'Resize inspector panel height'
                : 'Resize inspector panel width'
            }
            .min=${inspectorDock === 'bottom' ? 28 : 42}
            .max=${inspectorDock === 'bottom' ? 82 : 84}
            .step=${1}
            .value=${inspectorSplitValue}
            @en-change=${(ev: CustomEvent<{ readonly proposed: number }>) => {
              this.#store.setInspectorSplitPct(ev.detail.proposed);
              this.#persistPrefs();
            }}
          ></en-splitter>

          <aside
            id="inspector-pane"
            class="inspector-column"
            ?hidden=${inspectorCollapsed}
            aria-label="Contextual prompt inspector"
          >
            <ideogram-jit-inspector
              .store=${this.#store}
              @ideogram-form-submit=${this.#handleFormSubmit}
              @ideogram-attachment-files-selected=${this.#handleAttachmentFilesSelected}
              @ideogram-palette-image-uploaded=${this.#handlePaletteImageUploaded}
              @ideogram-inspector-dock-toggle=${() => {
                this.#store.toggleInspectorDock();
                this.#persistPrefs();
              }}
              @ideogram-inspector-collapse=${() => {
                this.#store.setInspectorCollapsed(true);
                this.#persistPrefs();
              }}
            ></ideogram-jit-inspector>
          </aside>
        </div>
      </main>

      <en-context-menu
        id="canvas-context-menu"
        for="canvas-actions-menu-button"
        label="Point-of-interaction canvas commands"
        @en-action=${this.#handleMenuAction}
      >
        ${this.#renderContextMenuItems()}
      </en-context-menu>

      ${this.#renderNewGenerationDialog(snap)}
      ${this.#renderLlmActiveConfirmDialog()}
      ${this.#renderPromptsDrawer(snap)}
      ${this.#renderGenerationsDrawer(snap)}
      ${this.#renderMobileLayersDrawer(snap)}
      ${this.#renderDebugDumpDrawer(snap)}

      <p class="sr-status" role="status" aria-live="polite" aria-atomic="true">
        ${studio.announcement}
      </p>
    `;
  }

  #renderLlmActiveConfirmDialog() {
    return html`
      <en-dialog
        id="llm-active-confirm-dialog"
        label="AI Prompt Updates Still Active"
        data-testid="llm-active-confirm-dialog"
      >
        <div style="display:grid;gap:0.75rem;padding-block:0.25rem;">
          <p style="margin:0;font-size:0.8125rem;line-height:1.45;color:var(--en-color-text);">
            AI-assisted updates to your prompt are still active or waiting for review:
          </p>
          <ul
            style="margin:0;padding-inline-start:1.25rem;display:grid;gap:0.3rem;font-size:0.78rem;color:var(--en-color-text-muted);"
          >
            ${this.llmConfirmItems.map((item) => html`<li>${item}</li>`)}
          </ul>
          <p style="margin:0;font-size:0.75rem;color:var(--en-color-text-muted);">
            Generating now will use your current prompt as-is without waiting for pending AI edits.
          </p>
          <div style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:0.45rem;padding-top:0.25rem;">
            <en-button
              id="llm-confirm-cancel-button"
              variant="ghost"
              size="small"
              @click=${() => {
                this.#pendingSubmitFormData = null;
                this.#closeLlmConfirmDialog();
              }}
            >
              Cancel &amp; Wait
            </en-button>
            ${
              this.llmConfirmHasProposal
                ? html`
                  <en-button
                    id="llm-confirm-apply-and-generate-button"
                    variant="primary"
                    size="small"
                    @click=${() => {
                      this.#store.acceptPendingNormalizationProposal();
                      this.#pendingSubmitFormData = null;
                      this.#closeLlmConfirmDialog();
                      this.#bypassLlmConfirmOnce = true;
                      const inspector =
                        this.renderRoot.querySelector<IdeogramJitInspector>(
                          'ideogram-jit-inspector',
                        );
                      void inspector?.requestFormSubmit();
                    }}
                  >
                    Apply AI Update &amp; Generate
                  </en-button>
                `
                : nothing
            }
            <en-button
              id="llm-confirm-generate-anyway-button"
              variant=${this.llmConfirmHasProposal ? 'secondary' : 'primary'}
              size="small"
              @click=${() => {
                const pendingForm = this.#pendingSubmitFormData;
                this.#pendingSubmitFormData = null;
                this.#closeLlmConfirmDialog();
                this.#bypassLlmConfirmOnce = true;
                if (pendingForm) {
                  void this.#handleFormSubmit(
                    new CustomEvent<IdeogramFormSubmitDetail>('ideogram-form-submit', {
                      detail: { formData: pendingForm },
                    }),
                  );
                } else {
                  const inspector =
                    this.renderRoot.querySelector<IdeogramJitInspector>('ideogram-jit-inspector');
                  void inspector?.requestFormSubmit();
                }
              }}
            >
              Generate Anyway
            </en-button>
          </div>
        </div>
      </en-dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-canvas-app': IdeogramCanvasApp;
  }
}
