/**
 * Multi-Document Canvas Studio (`/boards`, `<ideogram-boards-app>`).
 * Combines all UX, IA, microcopy, En Reve theme, SSR hydration, and AI capabilities from
 * Form Studio (`/`) and Single Canvas Studio (`/canvas`) onto a multi-artboard pasteboard:
 * - Multiple named canvases persisted in IndexedDB
 * - Multiple prompt-bearing artboards on one pan/zoom canvas
 * - Artboard multi-select (batch generate, align/distribute, batch copy/paste, combined remix)
 * - Cross-artboard element copy & Shared Asset Palette (`elements`, `color-palette`, `style`, `background`)
 * - LLM Layout Remix (`POST /api/ollama/remix-artboard`) preserving all source content
 * - System 1 Semantic Search (`POST /api/ollama/search-artboards`) highlighting & filtering artboards
 * - Copy artboards directly to a new canvas AND/OR copy elements/assets into a new canvas's palette
 * - Full JIT Inspector (Multi-select, Single Artboard Design/Render/JSON, Element + Typography)
 *
 * Strictly SSR-safe: never touches `window`/`document` at module evaluation or initial render.
 */
import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { extractDominantHexPaletteFromImageUrl } from '../canvas/palette-extractor.js';
import { parseIdeogramFormData, serializeDraftToFormData } from '../form/ideogram-form-codec.js';
import {
  materializeReferencePlateFile,
  resolveReferencePlateInfo,
} from '../harvest/reference-plate-client.js';
import type { HarvestDrawerSource } from '../schema/harvest-types.js';
import {
  ASPECT_RATIO_PRESETS,
  type AspectRatioPreset,
  type DiffusionBearModelsStatus,
  type ElementFormDraft,
  type GenerationJobStatusResponse,
  type IdeogramBBox,
  type IdeogramFormDraft,
  type IdeogramIntrospectionPackage,
  type StyleBranch,
} from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import type {
  ArtboardRemixResult,
  ArtboardSearchResponse,
  MagicElementResult,
  OllamaServiceStatus,
  PromptNormalizationResult,
  TypographyPromptSyncResult,
  ValidationIssueResolutionResult,
} from '../server/ollama-client.js';
import type { SeedMergeKind } from '../server/seed-merge-engine.js';
import {
  type BoardAlignMode,
  type BoardDistributeMode,
  type BoardInspectorTabId,
  type IdeogramBoardsInitialBootstrap,
  type IdeogramBoardsSnapshot,
  IdeogramBoardsStore,
} from '../state/ideogram-boards-store.js';
import { createBlankStructuredDraft, IDEOGRAM_STARTER_PRESETS } from '../state/ideogram-presets.js';
import { parseElementBBox, summarizeElementLabel } from '../state/prompt-coherency.js';
import { SeedMergeController, type SeedMergePreviewState } from '../state/seed-merge-controller.js';
import {
  type CharacterTargetCandidate,
  extractSeedMergePayload,
  findPreviousSingletonEntry,
  listCharacterTargetCandidates,
} from '../state/seed-propagation.js';
import { updateUiPrefsCookieInBrowser } from '../state/ui-prefs-cookie.js';
import {
  archiveGenerationToStorage,
  type BoardArtboardRecord,
  deleteMultiBoardCanvas,
  deleteSharedPaletteItem,
  listMultiBoardCanvases,
  listSharedPaletteItems,
  listStoredGenerations,
  loadActiveBoardCanvasId,
  loadBoardsUiPreferences,
  loadCanvasUiPreferences,
  type SharedPaletteItem,
  type SharedPaletteItemInput,
  saveActiveBoardCanvasId,
  saveBoardsUiPreferences,
  saveMultiBoardCanvas,
  saveSharedPaletteItem,
  subscribeWorkspaceStorageChanges,
} from '../state/workspace-storage.js';
import {
  applyStudioAppearanceInBrowser,
  type StudioAppearancePreference,
} from '../theme/studio-theme.js';
import { attachCanvasPinchZoom } from './canvas-pinch-zoom.js';
import { observeAcceptedChange, observeLiveDraftInput } from './change-events.js';
import type { BoardContextMenuDetail, IdeogramBoardCanvas } from './ideogram-board-canvas.js';
import type {
  PaletteExtractorApplyDetail,
  PaletteExtractorSource,
} from './ideogram-palette-extractor.js';
import type {
  TypographyChangeEventDetail,
  TypographyResyncEventDetail,
} from './ideogram-typography-controls.js';
import { renderStudioIcon } from './studio-icons.js';

interface GenerateApiAccepted {
  readonly status: 'accepted' | 'done' | 'compiled' | 'error';
  readonly jobId?: string;
  readonly model?: string;
  readonly width?: number;
  readonly height?: number;
  readonly steps?: number;
  readonly result?: IdeogramIntrospectionPackage;
  readonly error?: string;
}

interface ContextMenuState {
  readonly open: boolean;
  readonly detail: BoardContextMenuDetail | null;
}

type AddArtboardMode = 'blank' | 'artboard' | 'prompt' | 'image' | 'preset';

export class IdeogramBoardsApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    appearance: { state: true },
    contextMenu: { state: true },
    copyTargetArtboardId: { state: true },
    newColorHex: { state: true },
    remixDirection: { state: true },
    editingRawJson: { state: true },
    rawJsonDraftText: { state: true },
    rawJsonError: { state: true },
    newCanvasName: { state: true },
    newCanvasPresetId: { state: true },
    copyCanvasName: { state: true },
    copyIncludeArtboards: { state: true },
    harvestDrawerOpen: { state: true },
    harvestDrawerSource: { state: true },
    copyIncludePaletteAssets: { state: true },
    copyPendingPaletteItem: { state: true },
    pendingBatchGenerateIds: { state: true },
    llmConfirmReasons: { state: true },
    statusToast: { state: true },
    highlightedPaletteItemId: { state: true },
    addArtboardMode: { state: true },
    addArtboardTitle: { state: true },
    addArtboardSourceId: { state: true },
    addArtboardPromptText: { state: true },
    addArtboardUseAiExpand: { state: true },
    addArtboardPresetId: { state: true },
    addArtboardImageUrl: { state: true },
    addArtboardImageColors: { state: true },
    addArtboardBusy: { state: true },
    seedMergePhase: { state: true },
    seedMergePreview: { state: true },
    seedMergeError: { state: true },
    charPickerOpen: { state: true },
    charPickerItem: { state: true },
    charPickerCandidates: { state: true },
    charPickerSelectedId: { state: true },
    charPickerArtboardId: { state: true },
  };

  declare bootstrap?: IdeogramBoardsInitialBootstrap;
  declare appearance: StudioAppearancePreference;
  declare contextMenu: ContextMenuState;
  declare copyTargetArtboardId: string;
  declare newColorHex: string;
  declare remixDirection: string;
  declare editingRawJson: boolean;
  declare rawJsonDraftText: string;
  declare rawJsonError: string | null;
  declare newCanvasName: string;
  declare newCanvasPresetId: string;
  declare copyCanvasName: string;
  declare copyIncludeArtboards: boolean;
  declare copyIncludePaletteAssets: boolean;
  declare copyPendingPaletteItem: SharedPaletteItem | null;
  declare pendingBatchGenerateIds: readonly string[];
  declare llmConfirmReasons: readonly string[];
  declare statusToast: string | null;
  declare highlightedPaletteItemId: string | null;
  declare addArtboardMode: AddArtboardMode;
  declare addArtboardTitle: string;
  declare addArtboardSourceId: string;
  declare addArtboardPromptText: string;
  declare addArtboardUseAiExpand: boolean;
  declare addArtboardPresetId: string;
  declare addArtboardImageUrl: string;
  declare addArtboardImageColors: readonly string[];
  declare addArtboardBusy: boolean;
  declare harvestDrawerOpen: boolean;
  declare harvestDrawerSource: HarvestDrawerSource | null;
  declare seedMergePhase: 'idle' | 'proposing' | 'previewing' | 'applying' | 'error';
  declare seedMergePreview: SeedMergePreviewState | null;
  declare seedMergeError: string;
  declare charPickerOpen: boolean;
  declare charPickerItem: SharedPaletteItem | null;
  declare charPickerCandidates: readonly CharacterTargetCandidate[];
  declare charPickerSelectedId: string;
  declare charPickerArtboardId: string;

  #store: IdeogramBoardsStore;
  #observer: SignalController<IdeogramBoardsSnapshot>;
  #seedMergeController: SeedMergeController;
  #seedMergeArtboardId = '';
  #attachedRefPlateFilesByArtboard = new Map<string, File[]>();
  #unsubscribeStorage: (() => void) | null = null;
  #persistCanvasTimer: ReturnType<typeof setTimeout> | null = null;
  #searchTimer: ReturnType<typeof setTimeout> | null = null;
  #serverValidateTimer: ReturnType<typeof setTimeout> | null = null;
  #typographyTimer: ReturnType<typeof setTimeout> | null = null;
  #toastTimer: ReturnType<typeof setTimeout> | null = null;
  #hydrated = false;
  #lastValidatedPromptKey = '';
  #bypassLlmConfirmOnce = false;
  #lastHarvestTrigger: HTMLElement | null = null;

  constructor() {
    super();
    this.#store = new IdeogramBoardsStore();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
    this.#seedMergeController = new SeedMergeController({
      onBusyChange: (busy) => this.#store.setSeedMergeBusy(busy),
    });
    this.appearance = 'auto';
    this.harvestDrawerOpen = false;
    this.harvestDrawerSource = null;
    this.seedMergePhase = 'idle';
    this.seedMergePreview = null;
    this.seedMergeError = '';
    this.charPickerOpen = false;
    this.charPickerItem = null;
    this.charPickerCandidates = [];
    this.charPickerSelectedId = '';
    this.charPickerArtboardId = '';
    this.contextMenu = { open: false, detail: null };
    this.copyTargetArtboardId = '';
    this.newColorHex = '#2563EB';
    this.remixDirection = '';
    this.editingRawJson = false;
    this.rawJsonDraftText = '';
    this.rawJsonError = null;
    this.newCanvasName = '';
    this.newCanvasPresetId = 'ceramics-studio';
    this.copyCanvasName = '';
    this.copyIncludeArtboards = true;
    this.copyIncludePaletteAssets = true;
    this.copyPendingPaletteItem = null;
    this.pendingBatchGenerateIds = [];
    this.llmConfirmReasons = [];
    this.statusToast = null;
    this.highlightedPaletteItemId = null;
    this.addArtboardMode = 'blank';
    this.addArtboardTitle = '';
    this.addArtboardSourceId = '';
    this.addArtboardPromptText = '';
    this.addArtboardUseAiExpand = true;
    this.addArtboardPresetId = 'ceramics-studio';
    this.addArtboardImageUrl = '';
    this.addArtboardImageColors = [];
    this.addArtboardBusy = false;
  }

  static override styles = css`
    :host {
      --studio-panel-header-height: 2.75rem;
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100dvh;
      max-block-size: 100dvh;
      overflow: hidden;
      background: var(--en-color-canvas);
      color: var(--en-color-text);
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
    }

    .topbar {
      flex: 0 0 var(--studio-panel-header-height);
      block-size: var(--studio-panel-header-height);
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
    .topbar-center,
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      min-inline-size: 0;
    }

    .topbar-center {
      flex: 1 1 20rem;
      max-inline-size: 32rem;
      justify-content: center;
    }

    .topbar-icon-group {
      display: inline-flex;
      align-items: center;
      gap: 0.125rem;
    }

    .canvas-picker {
      min-inline-size: 10rem;
      max-inline-size: 14rem;
    }

    .topbar en-select,
    .topbar en-text-field {
      display: inline-flex;
      align-items: center;
      margin: 0;
      --en-field-gap: 0;
    }

    .topbar en-select::part(field),
    .topbar en-text-field::part(field) {
      gap: 0;
      margin: 0;
    }

    .topbar en-text-field::part(field) {
      flex-grow: 1;
    }

    .topbar en-select::part(label),
    .topbar en-text-field::part(label) {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      margin: 0;
      padding: 0;
    }

    .inline-field-action-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: end;
      gap: 0.45rem;
    }

    .inspector-tabs {
      min-inline-size: 0;
      display: block;
    }

    .inspector-tabs::part(tab-list) {
      flex-wrap: nowrap;
      border-block-end: 0;
      gap: 0.125rem;
    }

    .inspector-tabs en-tab {
      font-size: 0.78rem;
      white-space: nowrap;
    }

    .usage-highlight-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.35rem 0.7rem;
      border-block-end: 1px solid var(--en-color-line);
      background: color-mix(in srgb, var(--en-color-action) 10%, var(--en-color-surface));
      font-size: 0.75rem;
      color: var(--en-color-text);
    }

    .add-mode-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
    }

    .image-preview-thumb {
      max-inline-size: 100%;
      max-block-size: 160px;
      object-fit: contain;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
    }

    .search-cluster {
      display: flex;
      align-items: center;
      gap: 0.3rem;
      inline-size: 100%;
      min-inline-size: 0;
    }

    .search-input-wrap {
      flex: 1 1 12rem;
      min-inline-size: 8rem;
      display: flex;
      align-items: center;
    }

    .search-input-wrap en-text-field {
      inline-size: 100%;
    }

    .workspace {
      flex: 1 1 auto;
      min-block-size: 0;
      display: flex;
      overflow: hidden;
      position: relative;
    }

    .left-pane {
      flex: 0 0 var(--boards-left-width, var(--studio-boards-left-pct, 20%));
      min-inline-size: 14rem;
      max-inline-size: 36rem;
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      border-inline-end: 1px solid var(--en-color-line);
      background: var(--en-color-surface);
      overflow: hidden;
    }

    .left-rail {
      flex: 0 0 2.75rem;
      inline-size: 2.75rem;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.35rem;
      padding: 0.4rem 0.25rem;
      border-inline-end: 1px solid var(--en-color-line);
      background: var(--en-color-surface);
      box-sizing: border-box;
    }

    .pane-header {
      flex: 0 0 var(--studio-panel-header-height);
      block-size: var(--studio-panel-header-height);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.35rem;
      padding: 0 0.65rem;
      border-block-end: 1px solid var(--en-color-line);
      background: var(--en-color-surface);
      box-sizing: border-box;
      min-inline-size: 0;
    }

    .pane-header-title {
      font-size: 0.8125rem;
      font-weight: 650;
      color: var(--en-color-text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .pane-tabs {
      display: inline-flex;
      gap: 0.2rem;
    }

    .pane-body {
      flex: 1 1 auto;
      min-block-size: 0;
      overflow-y: auto;
      overflow-x: hidden;
      padding: 0.65rem;
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
    }

    .pane-body-flush {
      flex: 1 1 auto;
      min-block-size: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .artboard-outline-actions {
      display: flex;
      align-items: center;
      gap: 0.3rem;
      flex-wrap: wrap;
    }

    .artboard-list {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }

    .artboard-row {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.45rem 0.55rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-raised);
      cursor: pointer;
      text-align: left;
      color: inherit;
      font: inherit;
      inline-size: 100%;
      box-sizing: border-box;
      transition: border-color 120ms ease, background-color 120ms ease;
    }

    .artboard-row:hover {
      border-color: var(--en-color-boundary);
    }

    .artboard-row[data-selected='true'] {
      border-color: var(--en-color-action);
      background: color-mix(in srgb, var(--en-color-action) 10%, var(--en-color-surface-raised));
    }

    .artboard-thumb {
      flex: 0 0 2.25rem;
      inline-size: 2.25rem;
      block-size: 2.25rem;
      border-radius: var(--en-radius-choice, 0.25rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      overflow: hidden;
      display: grid;
      place-items: center;
    }

    .artboard-thumb img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      display: block;
    }

    .artboard-thumb-dots {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      inline-size: 100%;
      block-size: 100%;
    }

    .artboard-row-copy {
      flex: 1 1 auto;
      min-inline-size: 0;
      display: flex;
      flex-direction: column;
      gap: 0.12rem;
    }

    .artboard-row-title {
      font-size: 0.8rem;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .artboard-row-sub {
      font-size: 0.7rem;
      color: var(--en-color-text-muted);
      font-variant-numeric: tabular-nums;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .stage-and-inspector {
      flex: 1 1 auto;
      min-inline-size: 0;
      min-block-size: 0;
      display: flex;
      overflow: hidden;
    }

    .stage-column {
      flex: 1 1 auto;
      min-inline-size: 0;
      min-block-size: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      position: relative;
    }

    .stage-subbar {
      flex: 0 0 var(--studio-panel-header-height);
      block-size: var(--studio-panel-header-height);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      padding: 0 0.65rem;
      border-block-end: 1px solid var(--en-color-line);
      background: var(--en-color-surface);
      box-sizing: border-box;
      overflow-x: auto;
      overflow-y: hidden;
    }

    .subbar-group {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      flex: 0 0 auto;
    }

    .jit-selection-bar {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 0.35rem 0.6rem;
      padding: 0.4rem 0.65rem;
      border-block-end: 1px solid color-mix(in srgb, var(--en-color-action) 28%, var(--en-color-line));
      background: color-mix(in srgb, var(--en-color-action) 7%, var(--en-color-surface));
      font-size: 0.75rem;
    }

    .jit-bar-group {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.25rem;
    }

    .stage-canvas-wrap {
      flex: 1 1 auto;
      min-block-size: 0;
      position: relative;
      overflow: hidden;
    }

    .inspector-pane {
      flex: 0 0 var(--boards-inspector-width, 22rem);
      min-inline-size: 18rem;
      max-inline-size: 38rem;
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      border-inline-start: 1px solid var(--en-color-line);
      background: var(--en-color-surface);
      overflow: hidden;
    }

    .inspector-section {
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      padding: 0.65rem;
      border-radius: var(--en-radius-container, 0.4375rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-raised);
    }

    .section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 0.35rem 0.5rem;
    }

    .section-title {
      margin: 0;
      font-size: 0.78rem;
      font-weight: 650;
      color: var(--en-color-text);
      white-space: nowrap;
    }

    .field-grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.45rem;
    }

    .field-grid-4 {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 0.35rem;
    }

    .btn-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.3rem;
    }

    .swatch-list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
    }

    .swatch-chip-btn {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      padding: 0.16rem 0.42rem 0.16rem 0.24rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font-family: var(--en-font-code-family, ui-monospace, monospace);
      font-size: 0.7rem;
      cursor: pointer;
    }

    .swatch-dot {
      inline-size: 0.72rem;
      block-size: 0.72rem;
      border-radius: 999px;
      border: 1px solid color-mix(in srgb, var(--en-color-text) 20%, transparent);
    }

    .element-mini-list {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }

    .element-mini-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      padding: 0.4rem 0.5rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
    }

    .element-mini-main {
      flex: 1 1 auto;
      min-inline-size: 0;
      display: flex;
      flex-direction: column;
      gap: 0.1rem;
      cursor: pointer;
    }

    .element-mini-name {
      font-size: 0.78rem;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .element-mini-desc {
      font-size: 0.7rem;
      color: var(--en-color-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .advisory-card {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
      padding: 0.55rem 0.65rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid color-mix(in srgb, var(--en-color-warning-text, #d97706) 45%, var(--en-color-line));
      background: color-mix(in srgb, var(--en-color-warning-text, #d97706) 10%, var(--en-color-surface-raised));
      font-size: 0.75rem;
    }

    .json-pre {
      margin: 0;
      max-block-size: 20rem;
      overflow: auto;
      padding: 0.6rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-family: var(--en-font-code-family, ui-monospace, monospace);
      font-size: 0.71rem;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .raw-json-textarea {
      inline-size: 100%;
      min-block-size: 15rem;
      box-sizing: border-box;
      padding: 0.55rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid var(--en-color-boundary);
      background: var(--en-input-background, var(--en-color-surface-subtle));
      color: var(--en-color-text);
      font-family: var(--en-font-code-family, ui-monospace, monospace);
      font-size: 0.72rem;
      line-height: 1.45;
      resize: vertical;
    }

    .pane-splitter {
      --en-size-splitter: 2px;
      flex: 0 0 auto;
    }

    .pane-splitter::part(grip) {
      background: var(--en-color-line);
    }

    .pane-splitter:hover::part(grip),
    .pane-splitter:focus-within::part(grip) {
      background: var(--en-color-action);
    }

    .context-backdrop {
      position: fixed;
      inset: 0;
      z-index: 40;
    }

    .context-menu {
      position: fixed;
      z-index: 45;
      min-inline-size: 13.5rem;
      padding: 0.35rem;
      border-radius: var(--en-radius-container, 0.4375rem);
      border: 1px solid var(--en-color-boundary);
      background: var(--en-color-surface-raised);
      box-shadow: 0 12px 32px color-mix(in srgb, #000 28%, transparent);
      display: flex;
      flex-direction: column;
      gap: 0.15rem;
    }

    .context-menu-label {
      padding: 0.25rem 0.5rem;
      font-size: 0.69rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--en-color-text-muted);
    }

    .context-menu-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.38rem 0.55rem;
      border: none;
      border-radius: var(--en-radius-choice, 0.25rem);
      background: transparent;
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.78rem;
      text-align: left;
      cursor: pointer;
    }

    .context-menu-item:hover:not(:disabled) {
      background: color-mix(in srgb, var(--en-color-action) 14%, transparent);
    }

    .context-menu-item:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .context-divider {
      block-size: 1px;
      margin: 0.2rem 0.35rem;
      background: var(--en-color-line);
    }

    .status-toast {
      position: fixed;
      inset-block-end: 0.85rem;
      inset-inline-start: 50%;
      transform: translateX(-50%);
      z-index: 50;
      padding: 0.45rem 0.85rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-boundary);
      background: var(--en-color-surface-raised);
      color: var(--en-color-text);
      box-shadow: 0 8px 24px color-mix(in srgb, #000 22%, transparent);
      font-size: 0.78rem;
      font-weight: 500;
    }

    .dialog-body {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      padding-block: 0.2rem;
    }

    .dialog-actions {
      display: flex;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 0.4rem;
      padding-block-start: 0.35rem;
    }

    .muted-copy {
      margin: 0;
      font-size: 0.75rem;
      color: var(--en-color-text-muted);
      line-height: 1.45;
    }

    .sr-only {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `;

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('bootstrap') && this.bootstrap && !this.#hydrated) {
      this.#store = new IdeogramBoardsStore(this.bootstrap);
      this.#observer.dispose();
      this.#observer = new SignalController(this, () => this.#store.snapshot.get());
    }
  }

  #detachPinchZoom: (() => void) | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.#onGlobalKeyDown);
      this.#detachPinchZoom = attachCanvasPinchZoom({
        element: this,
        getZoom: () => this.#store.snapshot.get().activeCanvas?.viewport.zoom ?? 0.65,
        setZoom: (nextZoom) => {
          const vp = this.#store.snapshot.get().activeCanvas?.viewport;
          if (vp) {
            this.#store.setViewport({ ...vp, zoom: nextZoom });
          }
        },
      });
      this.#unsubscribeStorage = subscribeWorkspaceStorageChanges((topic) => {
        if (topic === 'palette' || topic === 'generations') {
          void this.#refreshSharedAssets();
        } else if (topic === 'boards') {
          void this.#mergeExternalBoardChanges();
        }
      });
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#observer.dispose();
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.#onGlobalKeyDown);
    }
    this.#detachPinchZoom?.();
    this.#detachPinchZoom = null;
    this.#unsubscribeStorage?.();
    this.#unsubscribeStorage = null;
    if (this.#persistCanvasTimer) clearTimeout(this.#persistCanvasTimer);
    if (this.#searchTimer) clearTimeout(this.#searchTimer);
    if (this.#serverValidateTimer) clearTimeout(this.#serverValidateTimer);
    if (this.#typographyTimer) clearTimeout(this.#typographyTimer);
    if (this.#toastTimer) clearTimeout(this.#toastTimer);
  }

  protected override firstUpdated(): void {
    void this.#hydrateClientState();
  }

  protected override updated(): void {
    if (!this.#hydrated) return;
    const snap = this.#store.snapshot.get();
    this.#scheduleBackgroundValidation(snap.primaryArtboard);
  }

  async #waitForChildHydration(): Promise<void> {
    const children = Array.from(
      this.renderRoot.querySelectorAll<HTMLElement & { updateComplete?: Promise<boolean> }>(
        'ideogram-board-canvas, ideogram-asset-palette, ideogram-typography-controls, ideogram-budget-meter',
      ),
    );
    await Promise.all(
      children.map((c) =>
        c.updateComplete ? c.updateComplete.catch(() => false) : Promise.resolve(false),
      ),
    );
  }

  async #hydrateClientState(): Promise<void> {
    if (typeof window === 'undefined') return;
    const canvasPrefs = loadCanvasUiPreferences();
    this.appearance = canvasPrefs.appearance;
    applyStudioAppearanceInBrowser(canvasPrefs.appearance);
    const boardsPrefs = loadBoardsUiPreferences();

    await this.#waitForChildHydration();
    if (!this.isConnected) return;

    const [canvases, paletteItems, generations] = await Promise.all([
      listMultiBoardCanvases(),
      listSharedPaletteItems(),
      listStoredGenerations(),
    ]);
    if (!this.isConnected) return;

    const preferredCanvasId =
      this.bootstrap?.initialCanvasId ?? loadActiveBoardCanvasId() ?? canvases[0]?.id ?? null;

    this.#store.hydrateFromStorage({
      canvases,
      activeCanvasId: preferredCanvasId,
      initialArtboardId: this.bootstrap?.initialArtboardId ?? null,
      paletteItems,
      generations,
      uiPrefs: boardsPrefs,
    });

    if (canvases.length === 0) {
      const initial = this.#store.snapshot.get().activeCanvas;
      await saveMultiBoardCanvas(initial);
      saveActiveBoardCanvasId(initial.id);
    }

    this.#syncPrepaintBoardVars(boardsPrefs);
    updateUiPrefsCookieInBrowser({
      appearance: canvasPrefs.appearance,
      boards: boardsPrefs,
      boardsZoom: this.#store.snapshot.get().activeCanvas.viewport.zoom,
    });
    this.#hydrated = true;
    this.requestUpdate();
  }

  async #refreshSharedAssets(): Promise<void> {
    const [paletteItems, generations] = await Promise.all([
      listSharedPaletteItems(),
      listStoredGenerations(),
    ]);
    this.#store.setSavedPaletteItems(paletteItems);
    this.#store.setStoredGenerations(generations);
  }

  /** Absorbs board edits synced from Form/Canvas (or new boards created from `/elements`). */
  async #mergeExternalBoardChanges(): Promise<void> {
    if (!this.#hydrated) return;
    const canvases = await listMultiBoardCanvases();
    const changed = this.#store.applyExternalCanvasUpdates(canvases);
    if (changed.length > 0) {
      this.#store.announce(
        `Synced ${changed.length} board${changed.length === 1 ? '' : 's'} edited in another studio.`,
      );
    }
  }

  async refreshServiceStatuses(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    try {
      const [modelsRes, ollamaRes] = await Promise.all([
        fetch('/api/models'),
        fetch('/api/ollama/status'),
      ]);
      if (modelsRes.ok) {
        const models = (await modelsRes.json()) as DiffusionBearModelsStatus;
        this.#store.setModelsStatus(models);
      }
      if (ollamaRes.ok) {
        const ollama = (await ollamaRes.json()) as OllamaServiceStatus;
        this.#store.setOllamaStatus(ollama);
      }
    } catch {
      // Non-fatal background refresh
    }
  }

  #syncPrepaintBoardVars(prefs: IdeogramBoardsSnapshot['uiPrefs']): void {
    if (typeof document === 'undefined') return;
    document.documentElement.style.setProperty(
      '--studio-boards-left-pct',
      `${prefs.leftSplitPct}%`,
    );
    document.documentElement.style.setProperty(
      '--studio-boards-inspector-pct',
      `${100 - prefs.inspectorRightSplitPct}%`,
    );
  }

  #persistActiveCanvasDebounced(): void {
    if (!this.#hydrated) return;
    if (this.#persistCanvasTimer) clearTimeout(this.#persistCanvasTimer);
    this.#persistCanvasTimer = setTimeout(() => {
      const snap = this.#store.snapshot.get();
      void saveMultiBoardCanvas(snap.activeCanvas);
      saveActiveBoardCanvasId(snap.activeCanvas.id);
    }, 280);
  }

  #showToast(message: string): void {
    this.statusToast = message;
    this.#store.announce(message);
    if (this.#toastTimer) clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => {
      this.statusToast = null;
    }, 3400);
  }

  #isEditableElement(target: EventTarget | undefined): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName.toLowerCase();
    return (
      tag === 'input' ||
      tag === 'textarea' ||
      tag === 'select' ||
      tag === 'en-text-field' ||
      tag === 'en-textarea' ||
      tag === 'en-number-field' ||
      target.isContentEditable
    );
  }

  #onGlobalKeyDown = (e: KeyboardEvent): void => {
    const mod = e.metaKey || e.ctrlKey;
    const inField = this.#isEditableElement(e.composedPath()[0]);

    if (e.key === 'Escape' && this.contextMenu.open) {
      this.contextMenu = { open: false, detail: null };
      return;
    }

    if (mod && e.key.toLowerCase() === 'z' && !inField) {
      e.preventDefault();
      if (e.shiftKey) {
        this.#store.redo();
      } else {
        this.#store.undo();
      }
      this.#persistActiveCanvasDebounced();
      return;
    }

    if (mod && e.key.toLowerCase() === 'c' && !inField) {
      const snap = this.#store.snapshot.get();
      if (snap.selectedArtboardIds.length > 0) {
        e.preventDefault();
        const count = this.#store.copyArtboardsToClipboard(snap.selectedArtboardIds);
        if (count > 0) this.#showToast(`Copied ${count} artboard${count === 1 ? '' : 's'}.`);
      }
      return;
    }

    if (mod && e.key.toLowerCase() === 'v' && !inField) {
      const pasted = this.#store.pasteArtboardsFromClipboard();
      if (pasted.length > 0) {
        e.preventDefault();
        this.#persistActiveCanvasDebounced();
        this.#showToast(`Pasted ${pasted.length} artboard${pasted.length === 1 ? '' : 's'}.`);
      }
      return;
    }

    if (mod && e.key.toLowerCase() === 'a' && !inField) {
      e.preventDefault();
      this.#store.selectAllArtboards();
      return;
    }

    if (!mod && !inField) {
      if (e.key.toLowerCase() === 'v') {
        this.#store.setActiveTool('select');
      } else if (e.key.toLowerCase() === 'h') {
        this.#store.setActiveTool('pan');
      }
    }
  };

  // ---- Appearance & Preferences ----

  #updateBoardsPrefs(patch: Partial<IdeogramBoardsSnapshot['uiPrefs']>): void {
    const next = this.#store.updateUiPrefs(patch);
    saveBoardsUiPreferences(next);
    this.#syncPrepaintBoardVars(next);
  }

  // ---- Dialog Helpers ----

  #openDialog(id: string): void {
    const dialog = this.renderRoot.querySelector<HTMLElement & { show?: () => void }>(`#${id}`);
    dialog?.show?.();
  }

  #closeDialog(id: string): void {
    const dialog = this.renderRoot.querySelector<HTMLElement & { hide?: () => void }>(`#${id}`);
    dialog?.hide?.();
  }

  #openNewCanvasDialog(): void {
    const count = this.#store.snapshot.get().canvases.length + 1;
    this.newCanvasName = `Campaign Board ${count}`;
    this.newCanvasPresetId = 'ceramics-studio';
    this.#openDialog('new-canvas-dialog');
  }

  async #confirmCreateNewCanvas(): Promise<void> {
    const created = this.#store.createNewCanvas({
      name: this.newCanvasName,
      seedPresetId: this.newCanvasPresetId,
    });
    await saveMultiBoardCanvas(created);
    saveActiveBoardCanvasId(created.id);
    this.#closeDialog('new-canvas-dialog');
    this.#showToast(`Created canvas "${created.name}".`);
  }

  #openCopyToNewCanvasDialog(options?: {
    readonly paletteItem?: SharedPaletteItem;
    readonly defaultIncludeArtboards?: boolean;
  }): void {
    const snap = this.#store.snapshot.get();
    this.copyCanvasName = `${snap.activeCanvas.name} (Branch)`;
    this.copyPendingPaletteItem = options?.paletteItem ?? null;
    this.copyIncludeArtboards = options?.defaultIncludeArtboards ?? !options?.paletteItem;
    this.copyIncludePaletteAssets = true;
    this.#openDialog('copy-to-new-canvas-dialog');
  }

  async #confirmCopyToNewCanvas(): Promise<void> {
    const snap = this.#store.snapshot.get();
    const targetName = this.copyCanvasName.trim() || `${snap.activeCanvas.name} (Copy)`;
    const selectedIds = snap.selectedArtboardIds;

    const newCanvas =
      this.copyIncludeArtboards && selectedIds.length > 0
        ? this.#store.copyArtboardsToNewCanvas(selectedIds, targetName)
        : this.#store.createNewCanvas({
            name: targetName,
            seedPresetId: 'empty',
          });

    const assetsToCopy: SharedPaletteItemInput[] = [];

    if (this.copyPendingPaletteItem) {
      const base = this.copyPendingPaletteItem;
      const clonedCommon = {
        name: base.name,
        tags: [...base.tags],
        canvasScopeId: newCanvas.id,
        origin: base.origin,
        ...(base.promotedFrom ? { promotedFrom: structuredClone(base.promotedFrom) } : {}),
      };
      switch (base.kind) {
        case 'element':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'element',
            element: structuredClone(base.element),
            ...(base.cropRecipe ? { cropRecipe: structuredClone(base.cropRecipe) } : {}),
            ...(base.visualRefs ? { visualRefs: structuredClone(base.visualRefs) } : {}),
          });
          break;
        case 'character':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'character',
            element: structuredClone(base.element),
            descriptor: base.descriptor,
            aliases: [...base.aliases],
            ...(base.visualRefs ? { visualRefs: structuredClone(base.visualRefs) } : {}),
          });
          break;
        case 'costume':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'costume',
            element: structuredClone(base.element),
            descriptor: base.descriptor,
            aliases: [...base.aliases],
            ...(base.visualRefs ? { visualRefs: structuredClone(base.visualRefs) } : {}),
          });
          break;
        case 'location':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'location',
            descriptor: base.descriptor,
            aliases: [...base.aliases],
            ...(base.palette ? { palette: [...base.palette] } : {}),
            ...(base.visualRefs ? { visualRefs: structuredClone(base.visualRefs) } : {}),
          });
          break;
        case 'composition':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'composition',
            descriptor: base.descriptor,
            ...(base.visualRefs ? { visualRefs: structuredClone(base.visualRefs) } : {}),
          });
          break;
        case 'time_of_day':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'time_of_day',
            descriptor: base.descriptor,
          });
          break;
        case 'season':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'season',
            descriptor: base.descriptor,
          });
          break;
        case 'color-palette':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'color-palette',
            colors: [...base.colors],
          });
          break;
        case 'style':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'style',
            styleBranch: base.styleBranch,
            aesthetics: base.aesthetics,
            lighting: base.lighting,
            photo: base.photo,
            medium: base.medium,
            artStyle: base.artStyle,
            colorPalette: [...base.colorPalette],
          });
          break;
        case 'background':
          assetsToCopy.push({
            ...clonedCommon,
            kind: 'background',
            background: base.background,
          });
          break;
      }
    } else if (this.copyIncludePaletteAssets) {
      const sourceArtboards =
        selectedIds.length > 0
          ? snap.activeCanvas.artboards.filter((a) => selectedIds.includes(a.id))
          : snap.primaryArtboard
            ? [snap.primaryArtboard]
            : [];

      if (snap.selectedElement && snap.primaryArtboard) {
        const idx = snap.primaryArtboard.draft.caption.elements.findIndex(
          (e) => e.id === snap.selectedElement?.id,
        );
        assetsToCopy.push({
          kind: 'element',
          name: summarizeElementLabel(snap.selectedElement, Math.max(0, idx)),
          tags: [snap.selectedElement.type, snap.primaryArtboard.title],
          canvasScopeId: newCanvas.id,
          origin: {
            surface: 'boards',
            canvasId: snap.activeCanvas.id,
            canvasName: snap.activeCanvas.name,
            artboardId: snap.primaryArtboard.id,
            artboardTitle: snap.primaryArtboard.title,
          },
          element: structuredClone(snap.selectedElement),
        });
      } else {
        for (const ab of sourceArtboards) {
          ab.draft.caption.elements.forEach((el, idx) => {
            assetsToCopy.push({
              kind: 'element',
              name: summarizeElementLabel(el, idx),
              tags: [el.type, ab.title],
              canvasScopeId: newCanvas.id,
              origin: {
                surface: 'boards',
                canvasId: snap.activeCanvas.id,
                canvasName: snap.activeCanvas.name,
                artboardId: ab.id,
                artboardTitle: ab.title,
              },
              element: structuredClone(el),
            });
          });
          if (ab.draft.caption.colorPalette.length > 0) {
            assetsToCopy.push({
              kind: 'color-palette',
              name: `${ab.title} Colors`,
              tags: ['colors', ab.title],
              canvasScopeId: newCanvas.id,
              origin: {
                surface: 'boards',
                canvasId: snap.activeCanvas.id,
                canvasName: snap.activeCanvas.name,
                artboardId: ab.id,
                artboardTitle: ab.title,
              },
              colors: ab.draft.caption.colorPalette.map(normalizeHexColor),
            });
          }
        }
      }
    }

    await saveMultiBoardCanvas(newCanvas);
    saveActiveBoardCanvasId(newCanvas.id);

    for (const asset of assetsToCopy) {
      await saveSharedPaletteItem(asset);
    }

    const refreshedPalette = await listSharedPaletteItems();
    this.#store.setSavedPaletteItems(refreshedPalette);
    if (!this.copyIncludeArtboards && assetsToCopy.length > 0) {
      this.#updateBoardsPrefs({ leftActiveTab: 'palette', leftPanelMode: 'expanded' });
    }

    this.copyPendingPaletteItem = null;
    this.#closeDialog('copy-to-new-canvas-dialog');
    this.#showToast(
      `Created "${newCanvas.name}" (${newCanvas.artboards.length} artboard${newCanvas.artboards.length === 1 ? '' : 's'}, ${assetsToCopy.length} palette asset${assetsToCopy.length === 1 ? '' : 's'}).`,
    );
  }

  // ---- System 1 Semantic Search ----

  #onSearchInput(query: string): void {
    this.#store.setSearchQuery(query);
    if (this.#searchTimer) clearTimeout(this.#searchTimer);
    if (!query.trim()) return;
    this.#searchTimer = setTimeout(() => {
      void this.#runSystemOneSearch(query);
    }, 260);
  }

  async #runSystemOneSearch(queryOverride?: string): Promise<void> {
    const snap = this.#store.snapshot.get();
    const query = (queryOverride ?? snap.search.query).trim();
    if (!query) {
      this.#store.clearSearch();
      return;
    }
    this.#store.setSearchSearching();
    try {
      const response = await fetch('/api/ollama/search-artboards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          query,
          artboards: snap.activeCanvas.artboards.map((ab) => ({
            id: ab.id,
            title: ab.title,
            draft: ab.draft,
            tags: ab.tags,
          })),
        }),
      });
      if (!response.ok) return;
      const payload = (await response.json()) as ArtboardSearchResponse;
      this.#store.setSearchResults({
        query: payload.query,
        matches: payload.matches,
        provider: payload.provider,
        model: payload.model,
      });
    } catch {
      // Keep UI responsive on offline errors
    }
  }

  // ---- Background Server Validation ----

  #scheduleBackgroundValidation(artboard: BoardArtboardRecord | null): void {
    if (!artboard || typeof fetch === 'undefined') return;
    const validation = this.#store.snapshot.get().artboardValidations[artboard.id];
    const key = `${artboard.id}:${validation?.compactPrompt ?? ''}`;
    if (key === this.#lastValidatedPromptKey) return;
    this.#lastValidatedPromptKey = key;

    if (this.#serverValidateTimer) clearTimeout(this.#serverValidateTimer);
    this.#serverValidateTimer = setTimeout(() => {
      void this.#runBackgroundServerValidation(artboard);
    }, 550);
  }

  async #runBackgroundServerValidation(artboard: BoardArtboardRecord): Promise<void> {
    this.#store.setServerValidationState({
      ...this.#store.snapshot.get().serverValidation,
      phase: 'validating',
    });
    try {
      const fd = serializeDraftToFormData(artboard.draft);
      const res = await fetch('/api/validate', { method: 'POST', body: fd });
      const data = (await res.json()) as {
        readonly valid?: boolean;
        readonly errors?: readonly unknown[];
        readonly warnings?: readonly unknown[];
      };
      const errorCount = Array.isArray(data.errors) ? data.errors.length : 0;
      const warningCount = Array.isArray(data.warnings) ? data.warnings.length : 0;
      this.#store.setServerValidationState({
        phase: data.valid ? 'valid' : 'invalid',
        errorCount,
        warningCount,
        lastCheckedAt: new Date().toISOString(),
      });
    } catch {
      this.#store.setServerValidationState({
        phase: 'offline',
        errorCount: 0,
        warningCount: 0,
        lastCheckedAt: new Date().toISOString(),
      });
    }
  }

  // ---- LLM Remix, Normalization, Magic Element, Typography Sync & Issue Resolve ----

  async #handleRemixSelected(directionOverride?: string): Promise<void> {
    const snap = this.#store.snapshot.get();
    const sources = snap.activeCanvas.artboards.filter((ab) =>
      snap.selectedArtboardIds.includes(ab.id),
    );
    if (sources.length === 0) {
      this.#showToast('Select at least one artboard to remix.');
      return;
    }

    this.#store.setRemixBusy(true);
    try {
      const res = await fetch('/api/ollama/remix-artboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          artboards: sources.map((ab) => ({
            id: ab.id,
            title: ab.title,
            draft: ab.draft,
          })),
          remixDirection: (directionOverride ?? this.remixDirection).trim() || undefined,
          allowFallback: true,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { readonly error?: string };
        this.#showToast(err.error ?? 'Failed to remix artboard layout.');
        return;
      }
      const data = (await res.json()) as ArtboardRemixResult;
      const primarySource = sources[0];
      const created = this.#store.addArtboard({
        title: data.suggestedTitle,
        draft: data.remixedDraft,
        tags: [...(primarySource?.tags ?? []), 'remix'],
        remixedFromArtboardId: primarySource?.id,
      });
      this.#persistActiveCanvasDebounced();
      this.remixDirection = '';
      this.#showToast(
        `Created "${created.title}" (${data.provider === 'ollama-qwen4' ? 'Qwen4 AI Remix' : 'Normalized Layout Remix'}).`,
      );
    } catch {
      this.#showToast('Could not reach remix endpoint.');
    } finally {
      this.#store.setRemixBusy(false);
    }
  }

  async #handleNormalizeArtboard(artboardId: string): Promise<void> {
    const snap = this.#store.snapshot.get();
    const ab = snap.activeCanvas.artboards.find((a) => a.id === artboardId);
    if (!ab) return;
    const advisories = snap.artboardAdvisories[artboardId] ?? [];
    this.#store.setNormalizingArtboardId(artboardId);
    try {
      const res = await fetch('/api/ollama/normalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          draft: ab.draft,
          advisories,
          allowFallback: true,
        }),
      });
      if (!res.ok) return;
      const result = (await res.json()) as PromptNormalizationResult;
      this.#store.updateArtboardDraft(
        artboardId,
        'Auto-sync prompt fields',
        () => result.normalizedDraft,
        { bumpRevision: true, resetLedger: true },
      );
      this.#persistActiveCanvasDebounced();
      this.#showToast('Updated interrelated prompt fields automatically.');
    } finally {
      this.#store.setNormalizingArtboardId(null);
    }
  }

  async #handleAutoResolveValidation(artboardId: string): Promise<void> {
    const snap = this.#store.snapshot.get();
    const ab = snap.activeCanvas.artboards.find((a) => a.id === artboardId);
    if (!ab) return;
    this.#store.setNormalizingArtboardId(artboardId);
    try {
      const res = await fetch('/api/ollama/resolve-issues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ draft: ab.draft, allowFallback: true }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as ValidationIssueResolutionResult;
      this.#store.updateArtboardDraft(
        artboardId,
        'Auto-resolve prompt validation issues',
        () => data.resolvedDraft,
        { bumpRevision: true, resetLedger: true },
      );
      this.#persistActiveCanvasDebounced();
      this.#showToast('Resolved blocking prompt issues.');
    } finally {
      this.#store.setNormalizingArtboardId(null);
    }
  }

  async #handleMagicElement(artboardId: string, kind: 'obj' | 'text'): Promise<void> {
    const snap = this.#store.snapshot.get();
    const ab = snap.activeCanvas.artboards.find((a) => a.id === artboardId);
    if (!ab) return;
    this.#store.setMagicBusy(true);
    try {
      const res = await fetch('/api/ollama/magic-element', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ draft: ab.draft, kind, allowFallback: true }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as MagicElementResult;
      this.#store.addElementToArtboard(artboardId, data.element.type, {
        bboxEnabled: true,
        yMin: String(data.element.bbox[0]),
        xMin: String(data.element.bbox[1]),
        yMax: String(data.element.bbox[2]),
        xMax: String(data.element.bbox[3]),
        text: data.element.text,
        desc: data.element.desc,
        colorPalette: [...data.element.colorPalette],
      });
      this.#persistActiveCanvasDebounced();
      this.#showToast(data.rationale || 'Added AI-placed element.');
    } finally {
      this.#store.setMagicBusy(false);
    }
  }

  #scheduleTypographySync(artboardId: string, elementId: string): void {
    if (this.#typographyTimer) clearTimeout(this.#typographyTimer);
    this.#typographyTimer = setTimeout(() => {
      void this.#syncTypographyToPrompt(artboardId, elementId);
    }, 360);
  }

  async #syncTypographyToPrompt(artboardId: string, elementId: string): Promise<void> {
    const snap = this.#store.snapshot.get();
    const ab = snap.activeCanvas.artboards.find((a) => a.id === artboardId);
    const el = ab?.draft.caption.elements.find((e) => e.id === elementId);
    if (!ab || !el || el.type !== 'text') return;
    this.#store.setTypographySyncStatus({
      elementId,
      phase: 'syncing',
      summary: 'Updating text styling in prompt…',
    });
    try {
      const res = await fetch('/api/ollama/sync-typography', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          draft: ab.draft,
          elementId,
          typography: el.typography,
          allowFallback: true,
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as TypographyPromptSyncResult;
      this.#store.updateElementInArtboard(artboardId, elementId, { desc: data.desc });
      this.#store.setTypographySyncStatus({
        elementId,
        phase: 'synced',
        summary: data.summary,
        provider: data.provider,
        model: data.model,
      });
      this.#persistActiveCanvasDebounced();
    } catch {
      this.#store.setTypographySyncStatus({
        elementId,
        phase: 'failed',
        summary: 'Could not sync typography style.',
      });
    }
  }

  // ---- Shared Asset Palette Operations ----

  async #saveElementToPalette(artboard: BoardArtboardRecord, el: ElementFormDraft): Promise<void> {
    const snap = this.#store.snapshot.get();
    const idx = artboard.draft.caption.elements.findIndex((e) => e.id === el.id);
    const saved = await saveSharedPaletteItem({
      kind: 'element',
      name: summarizeElementLabel(el, Math.max(0, idx)),
      tags: [el.type, artboard.title],
      canvasScopeId: null,
      origin: {
        surface: 'boards',
        canvasId: snap.activeCanvas.id,
        canvasName: snap.activeCanvas.name,
        artboardId: artboard.id,
        artboardTitle: artboard.title,
      },
      element: structuredClone(el),
    });
    await this.#refreshSharedAssets();
    this.#showToast(`Saved "${saved.name}" to Shared Palette.`);
  }

  async #saveColorPaletteToShared(artboard: BoardArtboardRecord): Promise<void> {
    const snap = this.#store.snapshot.get();
    const colors = artboard.draft.caption.colorPalette.map(normalizeHexColor).filter(Boolean);
    if (colors.length === 0) {
      this.#showToast('Add at least one hex color before saving a palette.');
      return;
    }
    const saved = await saveSharedPaletteItem({
      kind: 'color-palette',
      name: `${artboard.title} Colors`,
      tags: ['colors', artboard.title],
      canvasScopeId: null,
      origin: {
        surface: 'boards',
        canvasId: snap.activeCanvas.id,
        canvasName: snap.activeCanvas.name,
        artboardId: artboard.id,
        artboardTitle: artboard.title,
      },
      colors,
    });
    await this.#refreshSharedAssets();
    this.#showToast(`Saved color palette "${saved.name}".`);
  }

  async #saveStyleToShared(artboard: BoardArtboardRecord): Promise<void> {
    const snap = this.#store.snapshot.get();
    const c = artboard.draft.caption;
    const saved = await saveSharedPaletteItem({
      kind: 'style',
      name: `${artboard.title} Style`,
      tags: [c.styleBranch, artboard.title],
      canvasScopeId: null,
      origin: {
        surface: 'boards',
        canvasId: snap.activeCanvas.id,
        canvasName: snap.activeCanvas.name,
        artboardId: artboard.id,
        artboardTitle: artboard.title,
      },
      styleBranch: c.styleBranch,
      aesthetics: c.aesthetics,
      lighting: c.lighting,
      photo: c.photo,
      medium: c.medium,
      artStyle: c.artStyle,
      colorPalette: c.colorPalette.map(normalizeHexColor).filter(Boolean),
    });
    await this.#refreshSharedAssets();
    this.#showToast(`Saved style preset "${saved.name}".`);
  }

  async #saveBackgroundToShared(artboard: BoardArtboardRecord): Promise<void> {
    const snap = this.#store.snapshot.get();
    if (!artboard.draft.caption.background.trim()) return;
    const saved = await saveSharedPaletteItem({
      kind: 'background',
      name: `${artboard.title} Background`,
      tags: ['background', artboard.title],
      canvasScopeId: null,
      origin: {
        surface: 'boards',
        canvasId: snap.activeCanvas.id,
        canvasName: snap.activeCanvas.name,
        artboardId: artboard.id,
        artboardTitle: artboard.title,
      },
      background: artboard.draft.caption.background,
    });
    await this.#refreshSharedAssets();
    this.#showToast(`Saved background "${saved.name}".`);
  }

  async #handlePaletteSaveLive(item: SharedPaletteItem): Promise<void> {
    const base = { ...item };
    const { id: _ignored, createdAt: _c, updatedAt: _u, useCount: _cnt, ...rest } = base;
    await saveSharedPaletteItem({
      ...rest,
      canvasScopeId: null,
    } as SharedPaletteItemInput);
    await this.#refreshSharedAssets();
    this.#showToast(`Saved "${item.name}" to Shared Palette.`);
  }

  #syncSeedMergeState(): void {
    this.seedMergePhase = this.#seedMergeController.phase;
    this.seedMergePreview = this.#seedMergeController.preview;
    this.seedMergeError = this.#seedMergeController.error ?? '';
  }

  #attachRefPlateFileToArtboard(artboardId: string, file: File): void {
    const existing = this.#attachedRefPlateFilesByArtboard.get(artboardId) ?? [];
    this.#attachedRefPlateFilesByArtboard.set(artboardId, [
      ...existing.filter((f) => f.name !== file.name),
      file,
    ]);
  }

  async #startSeedMerge(
    item: SharedPaletteItem,
    artboardId: string,
    targetElementId?: string,
  ): Promise<void> {
    const snap = this.#store.snapshot.get();
    const ab = snap.activeCanvas.artboards.find((a) => a.id === artboardId);
    if (!ab) return;
    const payload = extractSeedMergePayload(item);
    const prevSingleton = findPreviousSingletonEntry(ab.appliedSeeds, item.kind);
    const mode = prevSingleton ? 'replace' : 'apply';
    this.#seedMergeArtboardId = artboardId;
    const proposePromise = this.#seedMergeController.propose({
      target: {
        seedId: item.id,
        kind: item.kind as SeedMergeKind,
        name: payload.name,
        descriptor: payload.descriptor,
        ...(payload.colorPalette ? { colorPalette: payload.colorPalette } : {}),
        mode,
        ...(prevSingleton
          ? {
              previousSeed: {
                name: prevSingleton.appliedName,
                descriptor: prevSingleton.appliedDescriptor,
                ...(prevSingleton.appliedPalette
                  ? { colorPalette: prevSingleton.appliedPalette }
                  : {}),
              },
            }
          : {}),
        ...(targetElementId ? { targetElementId } : {}),
        ...(resolveReferencePlateInfo(item) ? { referencePlateItem: item } : {}),
      },
      draft: ab.draft,
      draftRevision: snap.formRevision,
      allowBboxSuggestions: item.kind === 'composition',
    });
    this.#syncSeedMergeState();
    await proposePromise;
    this.#syncSeedMergeState();
  }

  #acceptSeedMerge(): void {
    const accepted = this.#seedMergeController.buildAcceptedDraft();
    const targetArtboardId = this.#seedMergeArtboardId;
    if (!accepted || !targetArtboardId) return;
    const { target, attachReferenceImage } = accepted.preview;
    this.#store.applySeedMergeResultToArtboard(targetArtboardId, accepted.draft, {
      seedId: target.seedId,
      kind: target.kind,
      mode: 'modifier',
      ...(target.targetElementId ? { targetElementId: target.targetElementId } : {}),
      appliedName: target.name,
      appliedDescriptor: target.descriptor,
      ...(target.colorPalette ? { appliedPalette: target.colorPalette } : {}),
      appliedUpdatedAt: new Date().toISOString(),
      syncState: 'synced',
    });
    if (attachReferenceImage && target.referencePlateItem) {
      const plateItem = target.referencePlateItem;
      void materializeReferencePlateFile(plateItem).then((file) => {
        if (!file) return;
        this.#attachRefPlateFileToArtboard(targetArtboardId, file);
      });
    }
    this.#persistActiveCanvasDebounced();
    this.#seedMergeController.markApplied();
    this.#syncSeedMergeState();
    this.#showToast(
      attachReferenceImage && target.referencePlateItem
        ? `Merged "${target.name}" with ReferenceMultiLatent plate (Remix).`
        : `Merged "${target.name}".`,
    );
  }

  #discardSeedMerge(): void {
    this.#seedMergeController.cancel();
    this.#syncSeedMergeState();
  }

  async #handlePaletteApply(
    item: SharedPaletteItem,
    mode: 'element' | 'modifier' = 'element',
  ): Promise<void> {
    const snap = this.#store.snapshot.get();
    const targetIds = snap.selectedArtboardIds;
    if (targetIds.length === 0) {
      this.#showToast('Select one or more artboards first.');
      return;
    }
    const isLlmModifier =
      mode === 'modifier' ||
      item.kind === 'location' ||
      item.kind === 'composition' ||
      item.kind === 'time_of_day' ||
      item.kind === 'season';

    if (isLlmModifier) {
      const targetArtboardId = targetIds[0]!;
      const ab = snap.activeCanvas.artboards.find((a) => a.id === targetArtboardId);
      if (!ab) return;
      if (item.kind === 'costume') {
        const { candidates, autoTargetElementId } = listCharacterTargetCandidates({
          draft: ab.draft,
          appliedSeeds: ab.appliedSeeds,
        });
        if (candidates.length === 0) {
          this.#showToast(
            'Add a character or object element first before applying a costume modifier.',
          );
          return;
        }
        if (autoTargetElementId) {
          await this.#startSeedMerge(item, targetArtboardId, autoTargetElementId);
          return;
        }
        this.charPickerItem = item;
        this.charPickerCandidates = candidates;
        this.charPickerSelectedId = candidates[0]!.element.id;
        this.charPickerArtboardId = targetArtboardId;
        this.charPickerOpen = true;
        return;
      }
      await this.#startSeedMerge(item, targetArtboardId);
      return;
    }

    const appliedCount = this.#store.applyPaletteItemToArtboards(item, targetIds);
    if (appliedCount > 0) {
      if (resolveReferencePlateInfo(item)?.enabled) {
        const idsToAttach = [...targetIds];
        void materializeReferencePlateFile(item).then((file) => {
          if (!file) return;
          for (const abId of idsToAttach) {
            this.#attachRefPlateFileToArtboard(abId, file);
          }
        });
      }
      this.#persistActiveCanvasDebounced();
      this.#showToast(
        `Applied "${item.name}" to ${appliedCount} artboard${appliedCount === 1 ? '' : 's'}.`,
      );
    }
  }

  async #handlePaletteDelete(itemId: string): Promise<void> {
    await deleteSharedPaletteItem(itemId);
    await this.#refreshSharedAssets();
    this.#showToast('Removed asset from Shared Palette.');
  }

  // ---- Batch & Single Artboard Generation ----

  #activeLlmReasons(snap: IdeogramBoardsSnapshot): readonly string[] {
    const reasons: string[] = [];
    if (snap.remixBusy) reasons.push('An AI layout remix is currently running.');
    if (snap.normalizingArtboardId)
      reasons.push('An AI prompt sync/auto-resolve update is running.');
    if (snap.magicBusy) reasons.push('An AI Magic Element request is still running.');
    if (snap.seedMergeBusy) reasons.push('An AI scene-modifier seed merge is currently running.');
    if (snap.typographySyncStatus?.phase === 'syncing') {
      reasons.push('Typography styling is still syncing to the prompt.');
    }
    return reasons;
  }

  async #requestGenerateArtboards(artboardIds: readonly string[]): Promise<void> {
    const snap = this.#store.snapshot.get();
    const targets = snap.activeCanvas.artboards.filter((ab) => artboardIds.includes(ab.id));
    if (targets.length === 0) {
      this.#showToast('Select at least one artboard to generate.');
      return;
    }

    if (!this.#bypassLlmConfirmOnce) {
      const reasons = this.#activeLlmReasons(snap);
      if (reasons.length > 0) {
        this.pendingBatchGenerateIds = targets.map((t) => t.id);
        this.llmConfirmReasons = reasons;
        this.#openDialog('llm-active-confirm-dialog');
        return;
      }
    }
    this.#bypassLlmConfirmOnce = false;

    for (const ab of targets) {
      this.#store.setArtboardRunState(ab.id, {
        phase: 'queued',
        jobId: null,
        progress: null,
        errorMessage: null,
      });
    }

    let completed = 0;
    for (const ab of targets) {
      const ok = await this.#generateSingleArtboard(ab.id);
      if (ok) completed += 1;
    }

    this.#persistActiveCanvasDebounced();
    await this.#refreshSharedAssets();
    this.#showToast(
      completed === targets.length
        ? `Generated ${completed} artboard${completed === 1 ? '' : 's'} and archived to Generations.`
        : `Generated ${completed} of ${targets.length} artboards.`,
    );
  }

  async #generateSingleArtboard(artboardId: string): Promise<boolean> {
    const snap = this.#store.snapshot.get();
    const ab = snap.activeCanvas.artboards.find((a) => a.id === artboardId);
    if (!ab) return false;

    const validation = snap.artboardValidations[artboardId];
    if (!validation?.valid) {
      this.#store.setArtboardRunState(artboardId, {
        phase: 'failed',
        jobId: null,
        progress: null,
        errorMessage: 'Fix prompt validation issues before generating.',
      });
      return false;
    }

    this.#store.setArtboardRunState(artboardId, {
      phase: 'submitting',
      jobId: null,
      progress: 0.05,
      errorMessage: null,
    });

    try {
      const refPlateFiles = this.#attachedRefPlateFilesByArtboard.get(artboardId) ?? [];
      const draftToSubmit =
        refPlateFiles.length > 0 && ab.draft.operation === 'generate'
          ? { ...ab.draft, operation: 'remix' as const }
          : ab.draft;
      const fd = serializeDraftToFormData(draftToSubmit, {
        wait: false,
        ...(refPlateFiles.length > 0
          ? {
              files: {
                referenceImages: refPlateFiles,
                maskImage: null,
                styleReferenceImages: [],
                characterReferenceImages: [],
              },
            }
          : {}),
      });
      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: fd,
      });
      const payload = (await res.json()) as GenerateApiAccepted;

      if (!res.ok || payload.status === 'error') {
        this.#store.setArtboardRunState(artboardId, {
          phase: 'failed',
          jobId: null,
          progress: null,
          errorMessage: payload.error ?? `Generation failed (HTTP ${res.status}).`,
        });
        return false;
      }

      if (payload.status === 'done' && payload.result) {
        await this.#finalizeArtboardGeneration(artboardId, ab.draft, payload.result);
        return true;
      }

      if (payload.status === 'accepted' && payload.jobId) {
        return await this.#pollArtboardJob(artboardId, ab, payload.jobId, validation);
      }

      if (payload.status === 'compiled') {
        this.#store.setArtboardRunState(artboardId, {
          phase: 'done',
          jobId: null,
          progress: 1,
          errorMessage: null,
        });
        this.#showToast(
          `Compiled "${ab.title}" (${ab.draft.operation}) — switch to Generate to render pixels.`,
        );
        return true;
      }

      this.#store.setArtboardRunState(artboardId, {
        phase: 'done',
        jobId: null,
        progress: 1,
        errorMessage: null,
      });
      return true;
    } catch (error) {
      this.#store.setArtboardRunState(artboardId, {
        phase: 'failed',
        jobId: null,
        progress: null,
        errorMessage: error instanceof Error ? error.message : 'Network error during generation.',
      });
      return false;
    }
  }

  async #pollArtboardJob(
    artboardId: string,
    ab: BoardArtboardRecord,
    jobId: string,
    validation: NonNullable<IdeogramBoardsSnapshot['artboardValidations'][string]>,
  ): Promise<boolean> {
    this.#store.setArtboardRunState(artboardId, {
      phase: 'polling',
      jobId,
      progress: 0.15,
      errorMessage: null,
    });

    const maxAttempts = 180;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const pollRes = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
        headers: { Accept: 'application/json' },
      });
      if (!pollRes.ok) {
        this.#store.setArtboardRunState(artboardId, {
          phase: 'failed',
          jobId,
          progress: null,
          errorMessage: `Polling job failed (HTTP ${pollRes.status}).`,
        });
        return false;
      }

      const status = (await pollRes.json()) as GenerationJobStatusResponse;
      if (status.status === 'done' && status.imageId && status.imageUrl) {
        const introspection: IdeogramIntrospectionPackage = {
          jobId,
          imageId: status.imageId,
          imageUrl: status.imageUrl,
          promptDownloadFilename: `${status.imageId}.prompt.json`,
          operation: ab.draft.operation,
          model: ab.draft.generation.model,
          width: Number.parseInt(ab.draft.generation.width, 10) || 1024,
          height: Number.parseInt(ab.draft.generation.height, 10) || 1024,
          steps: Number.parseInt(ab.draft.generation.steps, 10) || 12,
          seed: status.seed ?? null,
          styleBranch: ab.draft.caption.styleBranch,
          caption: validation.caption,
          prettyPrompt: validation.prettyPrompt,
          compactPrompt: validation.compactPrompt,
          stats: validation.stats,
          warnings: validation.warnings,
          completedAt: new Date().toISOString(),
        };
        await this.#finalizeArtboardGeneration(artboardId, ab.draft, introspection);
        return true;
      }

      if (status.status === 'error') {
        this.#store.setArtboardRunState(artboardId, {
          phase: 'failed',
          jobId,
          progress: null,
          errorMessage: status.error ?? 'Generation job failed.',
        });
        return false;
      }

      this.#store.setArtboardRunState(artboardId, {
        phase: 'polling',
        jobId,
        progress: typeof status.progress === 'number' ? status.progress : null,
        errorMessage: null,
      });

      await new Promise((resolve) => setTimeout(resolve, 350));
    }

    this.#store.setArtboardRunState(artboardId, {
      phase: 'failed',
      jobId,
      progress: null,
      errorMessage: 'Generation timed out waiting for completion.',
    });
    return false;
  }

  async #finalizeArtboardGeneration(
    artboardId: string,
    draftAtSubmission: IdeogramFormDraft,
    introspection: IdeogramIntrospectionPackage,
  ): Promise<void> {
    const provenance = this.#store.buildProvenanceForArtboard(artboardId);
    let displayUrl = introspection.imageUrl;
    try {
      const archived = await archiveGenerationToStorage(
        introspection,
        draftAtSubmission,
        'boards',
        provenance,
      );
      if (archived.imageDataUrl) {
        displayUrl = archived.imageDataUrl;
      }
    } catch {
      // Never block rendering the generated image onto the artboard if archival fails.
    }
    this.#store.recordArtboardGeneration(artboardId, introspection, displayUrl);
    this.#store.setArtboardRunState(artboardId, {
      phase: 'done',
      jobId: introspection.jobId,
      progress: 1,
      errorMessage: null,
    });
  }

  // ---- Palette Usage Tracking & Highlighting ----

  #computePaletteUsage(snap: IdeogramBoardsSnapshot): {
    readonly usageByItemId: Readonly<Record<string, readonly string[]>>;
    readonly highlightedArtboardIds: readonly string[];
    readonly highlightedElementIds: readonly string[];
    readonly highlightedItemName: string | null;
  } {
    const usageByItemId: Record<string, string[]> = {};
    const elementMatchesByItemId: Record<string, string[]> = {};
    const artboards = snap.activeCanvas.artboards;

    for (const entry of snap.livePaletteEntries) {
      const { item } = entry;
      const abIds = new Set<string>();
      const elKeys = new Set<string>();

      for (const ab of artboards) {
        const directTracked =
          ab.paletteItemIds.includes(item.id) || item.origin.artboardId === ab.id;
        if (item.kind === 'element') {
          for (const el of ab.draft.caption.elements) {
            const matchedEl =
              el.sourcePaletteItemId === item.id ||
              (item.origin.artboardId === ab.id &&
                item.element.desc === el.desc &&
                item.element.type === el.type) ||
              (item.element.desc.trim().length > 0 &&
                el.desc.trim() === item.element.desc.trim() &&
                el.type === item.element.type);
            if (matchedEl) {
              abIds.add(ab.id);
              elKeys.add(`${ab.id}:${el.id}`);
            }
          }
          if (directTracked) abIds.add(ab.id);
        } else if (item.kind === 'color-palette') {
          const itemColors = new Set(item.colors.map((c) => c.toUpperCase()));
          const abColors = ab.draft.caption.colorPalette.map((c) => c.toUpperCase());
          const shared = abColors.some((c) => itemColors.has(c));
          if (directTracked || (itemColors.size > 0 && shared)) {
            abIds.add(ab.id);
          }
        } else if (item.kind === 'style') {
          const sameStyle =
            ab.draft.caption.styleBranch === item.styleBranch &&
            ab.draft.caption.medium.trim() === item.medium.trim() &&
            ab.draft.caption.aesthetics.trim() === item.aesthetics.trim();
          if (directTracked || (item.medium.trim().length > 0 && sameStyle)) {
            abIds.add(ab.id);
          }
        } else if (item.kind === 'background') {
          const sameBg =
            item.background.trim().length > 0 &&
            ab.draft.caption.background.trim() === item.background.trim();
          if (directTracked || sameBg) {
            abIds.add(ab.id);
          }
        }
      }

      if (abIds.size > 0) {
        usageByItemId[item.id] = Array.from(abIds);
      }
      if (elKeys.size > 0) {
        elementMatchesByItemId[item.id] = Array.from(elKeys);
      }
    }

    const activeId = this.highlightedPaletteItemId;
    if (!activeId || !usageByItemId[activeId]) {
      return {
        usageByItemId,
        highlightedArtboardIds: [],
        highlightedElementIds: [],
        highlightedItemName: null,
      };
    }

    const activeEntry = snap.livePaletteEntries.find((e) => e.item.id === activeId);
    return {
      usageByItemId,
      highlightedArtboardIds: usageByItemId[activeId] ?? [],
      highlightedElementIds: elementMatchesByItemId[activeId] ?? [],
      highlightedItemName: activeEntry?.item.name ?? 'Palette Asset',
    };
  }

  #togglePaletteUsageHighlight(item: SharedPaletteItem): void {
    if (this.highlightedPaletteItemId === item.id) {
      this.highlightedPaletteItemId = null;
      this.#store.announce('Cleared palette usage highlight.');
      return;
    }
    this.highlightedPaletteItemId = item.id;
    this.#store.announce(`Highlighting artboards using "${item.name}".`);
  }

  // ---- Add Artboard Create-From Workflow ----

  #openAddArtboardDialog(defaultMode: AddArtboardMode = 'blank'): void {
    const snap = this.#store.snapshot.get();
    this.addArtboardMode = defaultMode;
    this.addArtboardTitle = `Artboard ${snap.activeCanvas.artboards.length + 1}`;
    this.addArtboardSourceId = snap.primaryArtboard?.id ?? snap.activeCanvas.artboards[0]?.id ?? '';
    this.addArtboardPromptText = '';
    this.addArtboardUseAiExpand = true;
    this.addArtboardPresetId = 'ceramics-studio';
    this.addArtboardImageUrl = '';
    this.addArtboardImageColors = [];
    this.addArtboardBusy = false;
    this.#openDialog('add-artboard-dialog');
  }

  async #handleAddArtboardImageFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('Could not read image file.'));
      reader.readAsDataURL(file);
    }).catch(() => '');
    if (!dataUrl) return;
    this.addArtboardImageUrl = dataUrl;
    if (!this.addArtboardTitle.trim() || this.addArtboardTitle.startsWith('Artboard ')) {
      this.addArtboardTitle = file.name.replace(/\.[^.]+$/, '') || 'Image Artboard';
    }
    try {
      this.addArtboardImageColors = await extractDominantHexPaletteFromImageUrl(dataUrl, 6);
    } catch {
      this.addArtboardImageColors = [];
    }
  }

  async #selectGenerationForAddArtboard(imageUrl: string, titleHint: string): Promise<void> {
    this.addArtboardImageUrl = imageUrl;
    if (
      titleHint &&
      (!this.addArtboardTitle.trim() || this.addArtboardTitle.startsWith('Artboard '))
    ) {
      this.addArtboardTitle = `${titleHint} Copy`;
    }
    try {
      this.addArtboardImageColors = await extractDominantHexPaletteFromImageUrl(imageUrl, 6);
    } catch {
      this.addArtboardImageColors = [];
    }
  }

  async #confirmAddArtboard(): Promise<void> {
    if (this.addArtboardBusy) return;
    const snap = this.#store.snapshot.get();
    const title =
      this.addArtboardTitle.trim() || `Artboard ${snap.activeCanvas.artboards.length + 1}`;

    if (this.addArtboardMode === 'blank') {
      const blankDraft = createBlankStructuredDraft();
      this.#store.addArtboard({ title, draft: blankDraft });
      this.#persistActiveCanvasDebounced();
      this.#closeDialog('add-artboard-dialog');
      this.#showToast(`Added blank artboard "${title}".`);
      return;
    }

    if (this.addArtboardMode === 'artboard') {
      const source =
        snap.activeCanvas.artboards.find((a) => a.id === this.addArtboardSourceId) ??
        snap.activeCanvas.artboards[0];
      if (!source) {
        this.#store.addArtboard({ title, draft: createBlankStructuredDraft() });
      } else {
        this.#store.addArtboard({
          title: title || `${source.title} Copy`,
          draft: structuredClone(source.draft),
          tags: [...source.tags],
          latestImageUrl: source.latestImageUrl,
        });
      }
      this.#persistActiveCanvasDebounced();
      this.#closeDialog('add-artboard-dialog');
      this.#showToast(`Created artboard "${title}" from existing artboard.`);
      return;
    }

    if (this.addArtboardMode === 'preset') {
      this.#store.addArtboard({ title, presetId: this.addArtboardPresetId });
      this.#persistActiveCanvasDebounced();
      this.#closeDialog('add-artboard-dialog');
      this.#showToast(`Added starter artboard "${title}".`);
      return;
    }

    if (this.addArtboardMode === 'image') {
      const base = createBlankStructuredDraft();
      const draft: IdeogramFormDraft = {
        ...base,
        caption: {
          ...base.caption,
          highLevelDescription: `Visual composition inspired by "${title}".`,
          colorPalette: [...this.addArtboardImageColors],
        },
      };
      this.#store.addArtboard({
        title,
        draft,
        latestImageUrl: this.addArtboardImageUrl || null,
      });
      this.#persistActiveCanvasDebounced();
      this.#closeDialog('add-artboard-dialog');
      this.#showToast(
        this.addArtboardImageColors.length > 0
          ? `Created "${title}" from image with ${this.addArtboardImageColors.length} extracted colors.`
          : `Created "${title}" from image.`,
      );
      return;
    }

    // Mode: 'prompt'
    const rawIdea = this.addArtboardPromptText.trim();
    if (!rawIdea) {
      this.#showToast('Enter a prompt idea first.');
      return;
    }

    if (!this.addArtboardUseAiExpand) {
      const base = createBlankStructuredDraft();
      const draft: IdeogramFormDraft = {
        ...base,
        caption: {
          ...base.caption,
          highLevelDescription: rawIdea,
        },
      };
      this.#store.addArtboard({ title, draft });
      this.#persistActiveCanvasDebounced();
      this.#closeDialog('add-artboard-dialog');
      this.#showToast(`Added artboard "${title}" from prompt.`);
      return;
    }

    this.addArtboardBusy = true;
    try {
      const res = await fetch('/api/ollama/expand-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: rawIdea }),
      });
      const data = (await res.json()) as {
        readonly draft?: IdeogramFormDraft;
        readonly error?: string;
      };
      if (!res.ok || !data.draft) {
        const base = createBlankStructuredDraft();
        this.#store.addArtboard({
          title,
          draft: { ...base, caption: { ...base.caption, highLevelDescription: rawIdea } },
        });
        this.#persistActiveCanvasDebounced();
        this.#closeDialog('add-artboard-dialog');
        this.#showToast(
          data.error
            ? `Added artboard with raw prompt (AI expand unavailable: ${data.error}).`
            : `Added artboard "${title}" with prompt.`,
        );
        return;
      }
      this.#store.addArtboard({ title, draft: data.draft });
      this.#persistActiveCanvasDebounced();
      this.#closeDialog('add-artboard-dialog');
      this.#showToast(`Expanded prompt with AI and added "${title}".`);
    } catch {
      const base = createBlankStructuredDraft();
      this.#store.addArtboard({
        title,
        draft: { ...base, caption: { ...base.caption, highLevelDescription: rawIdea } },
      });
      this.#persistActiveCanvasDebounced();
      this.#closeDialog('add-artboard-dialog');
      this.#showToast(`Added artboard "${title}" with raw prompt (AI offline).`);
    } finally {
      this.addArtboardBusy = false;
    }
  }

  // ---- Raw JSON Edit & Re-Hydration ----

  #applyRawJsonToArtboard(artboard: BoardArtboardRecord): void {
    try {
      const parsed: unknown = JSON.parse(this.rawJsonDraftText);
      if (!parsed || typeof parsed !== 'object') {
        this.rawJsonError = 'JSON must be an Ideogram 4.6 Dev caption object.';
        return;
      }
      const fd = serializeDraftToFormData(artboard.draft);
      fd.set('prompt_json', JSON.stringify(parsed));
      const rehydrated = parseIdeogramFormData(fd);
      this.#store.updateArtboardDraft(artboard.id, 'Edit raw JSON prompt', () => rehydrated.draft, {
        bumpRevision: true,
        resetLedger: true,
      });
      this.editingRawJson = false;
      this.rawJsonError = null;
      this.#persistActiveCanvasDebounced();
      this.#showToast('Applied raw JSON edits to artboard.');
    } catch (error) {
      this.rawJsonError = error instanceof Error ? error.message : 'Invalid JSON syntax.';
    }
  }

  // ---- Canvas Events ----

  #fitAllArtboards(): void {
    const canvasEl = this.renderRoot.querySelector<IdeogramBoardCanvas>('ideogram-board-canvas');
    const rect = canvasEl?.getBoundingClientRect();
    this.#store.fitAllArtboards(rect?.width ?? 960, rect?.height ?? 640);
    this.#persistActiveCanvasDebounced();
  }

  #adjustZoom(delta: number): void {
    const vp = this.#store.snapshot.get().activeCanvas.viewport;
    this.#store.setViewport({
      ...vp,
      zoom: Math.max(0.25, Math.min(2.2, Number((vp.zoom + delta).toFixed(2)))),
    });
    this.#persistActiveCanvasDebounced();
  }

  // ---- Render Helpers ----

  #renderLeftPanel(
    snap: IdeogramBoardsSnapshot,
    usageByItemId: Readonly<Record<string, readonly string[]>>,
  ): TemplateResult {
    const { uiPrefs, activeCanvas, selectedArtboardIds, artboardValidations, search } = snap;
    if (uiPrefs.leftPanelMode === 'rail') {
      return html`
        <aside class="left-rail" aria-label="Board and palette sidebar rail">
          <en-button
            id="boards-rail-expand-btn"
            size="small"
            variant="ghost"
            icon-only
            @click=${() => this.#updateBoardsPrefs({ leftPanelMode: 'expanded' })}
          >
            ${renderStudioIcon('sidebar-left', { slot: 'prefix' })}
            <span slot="label">Expand sidebar</span>
          </en-button>
          <en-tooltip for="boards-rail-expand-btn" placement="end">
            <span slot="content">Expand sidebar</span>
          </en-tooltip>

          <en-button
            id="boards-rail-artboards-btn"
            size="small"
            variant=${uiPrefs.leftActiveTab === 'artboards' ? 'secondary' : 'ghost'}
            icon-only
            @click=${() =>
              this.#updateBoardsPrefs({ leftPanelMode: 'expanded', leftActiveTab: 'artboards' })}
          >
            ${renderStudioIcon('boards', { slot: 'prefix' })}
            <span slot="label">Artboards</span>
          </en-button>
          <en-tooltip for="boards-rail-artboards-btn" placement="end">
            <span slot="content">Artboards (${activeCanvas.artboards.length})</span>
          </en-tooltip>

          <en-button
            id="boards-rail-palette-btn"
            size="small"
            variant=${uiPrefs.leftActiveTab === 'palette' ? 'secondary' : 'ghost'}
            icon-only
            @click=${() =>
              this.#updateBoardsPrefs({ leftPanelMode: 'expanded', leftActiveTab: 'palette' })}
          >
            ${renderStudioIcon('swatch', { slot: 'prefix' })}
            <span slot="label">Shared Palette</span>
          </en-button>
          <en-tooltip for="boards-rail-palette-btn" placement="end">
            <span slot="content">Shared Palette (${snap.livePaletteEntries.length})</span>
          </en-tooltip>
        </aside>
      `;
    }

    const targetLabel =
      selectedArtboardIds.length > 1
        ? `${selectedArtboardIds.length} selected artboards`
        : (snap.primaryArtboard?.title ?? 'selected artboard');

    return html`
      <aside
        id="boards-left-panel"
        class="left-pane"
        style="--boards-left-width:${uiPrefs.leftSplitPct}%;"
        aria-label="Artboards and Shared Asset Palette"
      >
        <div class="pane-header">
          <div class="pane-tabs" role="group" aria-label="Left panel views">
            <en-button
              id="left-tab-artboards"
              size="small"
              aria-current=${uiPrefs.leftActiveTab === 'artboards' ? 'true' : nothing}
              variant=${uiPrefs.leftActiveTab === 'artboards' ? 'primary' : 'ghost'}
              @click=${() => this.#updateBoardsPrefs({ leftActiveTab: 'artboards' })}
            >
              Artboards (${activeCanvas.artboards.length})
            </en-button>
            <en-button
              id="left-tab-palette"
              size="small"
              aria-current=${uiPrefs.leftActiveTab === 'palette' ? 'true' : nothing}
              variant=${uiPrefs.leftActiveTab === 'palette' ? 'primary' : 'ghost'}
              @click=${() => this.#updateBoardsPrefs({ leftActiveTab: 'palette' })}
            >
              Palette (${snap.livePaletteEntries.length})
            </en-button>
          </div>
          <en-button
            size="small"
            variant="ghost"
            title="Collapse sidebar"
            @click=${() => this.#updateBoardsPrefs({ leftPanelMode: 'rail' })}
          >
            ${renderStudioIcon('sidebar-left')}
            <span class="sr-only">Collapse sidebar to icon rail</span>
          </en-button>
        </div>

        ${
          uiPrefs.leftActiveTab === 'artboards'
            ? html`
              <div class="pane-body">
                <div class="artboard-outline-actions">
                  <en-button
                    id="outline-add-artboard-btn"
                    size="small"
                    variant="primary"
                    @click=${() => this.#openAddArtboardDialog('blank')}
                  >
                    ${renderStudioIcon('plus', { slot: 'prefix' })}
                    Artboard
                  </en-button>
                  <en-button
                    id="outline-select-all-btn"
                    size="small"
                    variant="secondary"
                    ?disabled=${activeCanvas.artboards.length === 0}
                    @click=${() => this.#store.selectAllArtboards()}
                  >
                    Select All
                  </en-button>
                </div>

                <div class="artboard-list" role="list" aria-label="Artboards on canvas">
                  ${activeCanvas.artboards.map((ab) => {
                    const selected = selectedArtboardIds.includes(ab.id);
                    const val = artboardValidations[ab.id];
                    const match =
                      search.phase === 'ready' && search.query.trim()
                        ? search.resultsByArtboardId[ab.id]
                        : undefined;
                    const dots = ab.draft.caption.colorPalette.slice(0, 4);
                    return html`
                      <div role="listitem">
                        <button
                          type="button"
                          class="artboard-row"
                          data-outline-artboard-id=${ab.id}
                          data-selected=${selected ? 'true' : 'false'}
                          @click=${(e: MouseEvent) =>
                            this.#store.selectArtboard(ab.id, {
                              additive: e.shiftKey || e.metaKey || e.ctrlKey,
                            })}
                        >
                          <div class="artboard-thumb">
                            ${
                              ab.latestImageUrl
                                ? html`<img src=${ab.latestImageUrl} alt="" />`
                                : html`
                                  <div class="artboard-thumb-dots">
                                    ${(
                                      dots.length > 0
                                        ? dots
                                        : ['#334155', '#64748b', '#94a3b8', '#cbd5e1']
                                    ).map((c) => html`<span style="background:${c}"></span>`)}
                                  </div>
                                `
                            }
                          </div>
                          <div class="artboard-row-copy">
                            <span class="artboard-row-title">${ab.title}</span>
                            <span class="artboard-row-sub">
                              ${ab.draft.caption.elements.length} el · ${ab.draft.generation.width}×${ab.draft.generation.height}
                              ${val && !val.valid ? ` · ${val.errors.length} err` : ''}
                            </span>
                          </div>
                          ${
                            match?.matched
                              ? html`<en-badge variant="success">${Math.round(match.score * 100)}%</en-badge>`
                              : nothing
                          }
                        </button>
                      </div>
                    `;
                  })}
                </div>
              </div>
            `
            : html`
              <div class="pane-body-flush">
                <ideogram-asset-palette
                  .entries=${snap.livePaletteEntries}
                  .ollamaStatus=${snap.ollamaStatus}
                  .activeCanvasId=${activeCanvas.id}
                  .targetCount=${selectedArtboardIds.length}
                  .targetLabel=${targetLabel}
                  .canSendToNewCanvas=${true}
                  .usageByItemId=${usageByItemId}
                  .highlightedItemId=${this.highlightedPaletteItemId}
                  @palette-apply=${(
                    e: CustomEvent<{
                      readonly item: SharedPaletteItem;
                      readonly mode?: 'element' | 'modifier';
                    }>,
                  ) => void this.#handlePaletteApply(e.detail.item, e.detail.mode)}
                  @palette-highlight-usage=${(
                    e: CustomEvent<{ readonly item: SharedPaletteItem }>,
                  ) => this.#togglePaletteUsageHighlight(e.detail.item)}
                  @palette-save-live=${(e: CustomEvent<{ readonly item: SharedPaletteItem }>) =>
                    void this.#handlePaletteSaveLive(e.detail.item)}
                  @palette-send-new-canvas=${(
                    e: CustomEvent<{ readonly item: SharedPaletteItem }>,
                  ) =>
                    this.#openCopyToNewCanvasDialog({
                      paletteItem: e.detail.item,
                      defaultIncludeArtboards: false,
                    })}
                  @palette-delete=${(e: CustomEvent<{ readonly itemId: string }>) =>
                    void this.#handlePaletteDelete(e.detail.itemId)}
                ></ideogram-asset-palette>
              </div>
            `
        }
      </aside>
    `;
  }

  #renderJitSelectionBar(snap: IdeogramBoardsSnapshot): TemplateResult | typeof nothing {
    const count = snap.selectedArtboardIds.length;
    if (count === 0) return nothing;

    if (count > 1) {
      return html`
        <div class="jit-selection-bar" data-testid="multi-select-jit-bar" role="region" aria-label="Selected artboards batch actions">
          <div class="jit-bar-group">
            <en-badge variant="accent">${count} selected</en-badge>
            <en-button
              id="jit-batch-generate-btn"
              size="small"
              variant="primary"
              @click=${() => void this.#requestGenerateArtboards(snap.selectedArtboardIds)}
            >
              Generate All (${count})
            </en-button>
            <en-button
              id="jit-batch-remix-btn"
              size="small"
              variant="secondary"
              ?disabled=${snap.remixBusy}
              @click=${() => void this.#handleRemixSelected()}
            >
              ${renderStudioIcon('remix', { slot: 'prefix' })}
              ${snap.remixBusy ? 'Remixing…' : 'Remix Combined'}
            </en-button>
            <en-button
              id="jit-batch-copy-btn"
              size="small"
              variant="ghost"
              @click=${() => {
                const n = this.#store.copyArtboardsToClipboard(snap.selectedArtboardIds);
                this.#showToast(`Copied ${n} artboards.`);
              }}
            >
              ${renderStudioIcon('copy', { slot: 'prefix' })}
              Copy Batch
            </en-button>
            ${
              snap.clipboardArtboardCount > 0
                ? html`
                  <en-button
                    id="jit-batch-paste-btn"
                    size="small"
                    variant="ghost"
                    @click=${() => {
                      const pasted = this.#store.pasteArtboardsFromClipboard();
                      this.#persistActiveCanvasDebounced();
                      this.#showToast(`Pasted ${pasted.length} artboards.`);
                    }}
                  >
                    Paste (${snap.clipboardArtboardCount})
                  </en-button>
                `
                : nothing
            }
            <en-button
              id="jit-copy-to-new-canvas-btn"
              size="small"
              variant="ghost"
              @click=${() => this.#openCopyToNewCanvasDialog({ defaultIncludeArtboards: true })}
            >
              ${renderStudioIcon('new-doc', { slot: 'prefix' })}
              To New Canvas…
            </en-button>
          </div>

          <div class="jit-bar-group" aria-label="Align and distribute selected artboards">
            <en-button
              size="small"
              variant="ghost"
              title="Align Left"
              @click=${() => {
                this.#store.alignSelectedArtboards('left');
                this.#persistActiveCanvasDebounced();
              }}
            >
              Align L
            </en-button>
            <en-button
              size="small"
              variant="ghost"
              title="Align Top"
              @click=${() => {
                this.#store.alignSelectedArtboards('top');
                this.#persistActiveCanvasDebounced();
              }}
            >
              Align T
            </en-button>
            <en-button
              size="small"
              variant="ghost"
              title="Distribute Horizontally"
              @click=${() => {
                this.#store.distributeSelectedArtboards('horizontal');
                this.#persistActiveCanvasDebounced();
              }}
            >
              Row
            </en-button>
            <en-button
              size="small"
              variant="ghost"
              title="Distribute Vertically"
              @click=${() => {
                this.#store.distributeSelectedArtboards('vertical');
                this.#persistActiveCanvasDebounced();
              }}
            >
              Column
            </en-button>
            <en-button
              id="jit-tidy-grid-btn"
              size="small"
              variant="ghost"
              title="Arrange in Tidy Grid"
              @click=${() => {
                this.#store.distributeSelectedArtboards('grid');
                this.#persistActiveCanvasDebounced();
              }}
            >
              ${renderStudioIcon('grid', { slot: 'prefix' })}
              Grid
            </en-button>
            <en-button
              size="small"
              variant="ghost"
              @click=${() => {
                this.#store.removeArtboards(snap.selectedArtboardIds);
                this.#persistActiveCanvasDebounced();
              }}
            >
              Delete
            </en-button>
          </div>
        </div>
      `;
    }

    const ab = snap.primaryArtboard;
    if (!ab) return nothing;
    return html`
      <div class="jit-selection-bar" data-testid="single-select-jit-bar" role="region" aria-label="Active artboard quick actions">
        <div class="jit-bar-group">
          <en-badge variant="neutral">${ab.title}</en-badge>
          <en-button
            id="jit-remix-artboard-btn"
            size="small"
            variant="secondary"
            ?disabled=${snap.remixBusy}
            @click=${() => void this.#handleRemixSelected()}
          >
            ${renderStudioIcon('remix', { slot: 'prefix' })}
            ${snap.remixBusy ? 'Remixing…' : 'Remix Layout'}
          </en-button>
          <en-button
            id="jit-duplicate-artboard-btn"
            size="small"
            variant="ghost"
            @click=${() => {
              this.#store.duplicateArtboards([ab.id]);
              this.#persistActiveCanvasDebounced();
            }}
          >
            Duplicate
          </en-button>
          <en-button
            size="small"
            variant="secondary"
            data-harvest-trigger
            @click=${(e: Event) => {
              this.#lastHarvestTrigger = e.currentTarget as HTMLElement | null;
              this.harvestDrawerSource = {
                title: ab.title,
                imageUrl: ab.latestImageUrl ?? null,
                draft: ab.draft,
                provenance: {
                  surface: 'boards',
                  canvasId: snap.activeCanvas?.id,
                  canvasName: snap.activeCanvas?.name,
                  artboardId: ab.id,
                  artboardTitle: ab.title,
                  ...(ab.latestGenerationId ? { generationId: ab.latestGenerationId } : {}),
                },
              };
              this.harvestDrawerOpen = true;
            }}
          >
            Harvest
          </en-button>
          <en-button
            size="small"
            variant="ghost"
            @click=${() => {
              this.#store.copyArtboardsToClipboard([ab.id]);
              this.#showToast(`Copied "${ab.title}".`);
            }}
          >
            Copy
          </en-button>
          ${
            snap.clipboardArtboardCount > 0
              ? html`
                <en-button
                  size="small"
                  variant="ghost"
                  @click=${() => {
                    const pasted = this.#store.pasteArtboardsFromClipboard();
                    this.#persistActiveCanvasDebounced();
                    this.#showToast(
                      `Pasted ${pasted.length} artboard${pasted.length === 1 ? '' : 's'}.`,
                    );
                  }}
                >
                  Paste (${snap.clipboardArtboardCount})
                </en-button>
              `
              : nothing
          }
          <en-button
            id="jit-single-to-new-canvas-btn"
            size="small"
            variant="ghost"
            @click=${() => this.#openCopyToNewCanvasDialog({ defaultIncludeArtboards: true })}
          >
            ${renderStudioIcon('new-doc', { slot: 'prefix' })}
            To New Canvas…
          </en-button>
        </div>

        <div class="jit-bar-group">
          <en-button
            size="small"
            variant="ghost"
            @click=${() => {
              this.#store.removeArtboards([ab.id]);
              this.#persistActiveCanvasDebounced();
            }}
          >
            Delete
          </en-button>
        </div>
      </div>
    `;
  }

  #renderMultiSelectInspector(snap: IdeogramBoardsSnapshot): TemplateResult {
    const selected = snap.activeCanvas.artboards.filter((a) =>
      snap.selectedArtboardIds.includes(a.id),
    );
    const alignModes: readonly { readonly id: BoardAlignMode; readonly label: string }[] = [
      { id: 'left', label: 'Left' },
      { id: 'center-h', label: 'Center H' },
      { id: 'right', label: 'Right' },
      { id: 'top', label: 'Top' },
      { id: 'middle-v', label: 'Middle V' },
      { id: 'bottom', label: 'Bottom' },
    ];
    const distModes: readonly { readonly id: BoardDistributeMode; readonly label: string }[] = [
      { id: 'horizontal', label: 'Distribute Row' },
      { id: 'vertical', label: 'Distribute Column' },
      { id: 'grid', label: 'Tidy Grid' },
    ];

    return html`
      <div class="pane-body">
        <div class="inspector-section">
          <div class="section-head">
            <h2 class="section-title">Batch Generation</h2>
            <en-badge variant="accent">${selected.length} artboards</en-badge>
          </div>
          <p class="muted-copy">
            Queue all selected artboards to render sequentially and archive each image with its
            canvas, artboard, and palette lineage.
          </p>
          <en-button
            id="inspector-batch-generate-btn"
            size="small"
            variant="primary"
            @click=${() => void this.#requestGenerateArtboards(snap.selectedArtboardIds)}
          >
            Generate All ${selected.length} Artboards
          </en-button>
        </div>

        <div class="inspector-section">
          <h2 class="section-title">AI Layout Remix</h2>
          <p class="muted-copy">
            Combine and re-compose every subject and text element from the selected artboards into a
            fresh, spatially normalized artboard.
          </p>
          <en-text-field
            size="small"
            label="Optional remix direction"
            placeholder="e.g., flip composition horizontally with bold headline on top…"
            .value=${this.remixDirection}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.remixDirection = val;
              })}
          ></en-text-field>
          <en-button
            size="small"
            variant="secondary"
            ?disabled=${snap.remixBusy}
            @click=${() => void this.#handleRemixSelected()}
          >
            ${renderStudioIcon('remix', { slot: 'prefix' })}
            ${snap.remixBusy ? 'Remixing layout…' : 'Remix Selected into New Artboard'}
          </en-button>
        </div>

        <div class="inspector-section">
          <h2 class="section-title">Align &amp; Distribute</h2>
          <div class="btn-row">
            ${alignModes.map(
              (m) => html`
                <en-button
                  size="small"
                  variant="secondary"
                  @click=${() => {
                    this.#store.alignSelectedArtboards(m.id);
                    this.#persistActiveCanvasDebounced();
                  }}
                >
                  ${m.label}
                </en-button>
              `,
            )}
          </div>
          <div class="btn-row">
            ${distModes.map(
              (m) => html`
                <en-button
                  size="small"
                  variant="ghost"
                  @click=${() => {
                    this.#store.distributeSelectedArtboards(m.id);
                    this.#persistActiveCanvasDebounced();
                  }}
                >
                  ${m.label}
                </en-button>
              `,
            )}
          </div>
        </div>

        <div class="inspector-section">
          <h2 class="section-title">Batch Organize &amp; Transfer</h2>
          <div class="btn-row">
            <en-button
              size="small"
              variant="secondary"
              @click=${() => {
                const n = this.#store.copyArtboardsToClipboard(snap.selectedArtboardIds);
                this.#showToast(`Copied ${n} artboards.`);
              }}
            >
              Copy Batch
            </en-button>
            <en-button
              size="small"
              variant="secondary"
              ?disabled=${snap.clipboardArtboardCount === 0}
              @click=${() => {
                this.#store.pasteArtboardsFromClipboard();
                this.#persistActiveCanvasDebounced();
              }}
            >
              Paste Batch (${snap.clipboardArtboardCount})
            </en-button>
            <en-button
              size="small"
              variant="secondary"
              @click=${() => {
                this.#store.duplicateArtboards(snap.selectedArtboardIds);
                this.#persistActiveCanvasDebounced();
              }}
            >
              Duplicate All
            </en-button>
            <en-button
              size="small"
              variant="secondary"
              @click=${() => this.#openCopyToNewCanvasDialog({ defaultIncludeArtboards: true })}
            >
              Copy to New Canvas…
            </en-button>
          </div>
        </div>
      </div>
    `;
  }

  #renderElementInspector(
    snap: IdeogramBoardsSnapshot,
    artboard: BoardArtboardRecord,
    element: ElementFormDraft,
  ): TemplateResult {
    const otherArtboards = snap.activeCanvas.artboards.filter((a) => a.id !== artboard.id);
    const defaultTarget =
      otherArtboards.find((a) => a.id === this.copyTargetArtboardId)?.id ??
      otherArtboards[0]?.id ??
      '';
    const bbox = parseElementBBox(element);

    return html`
      <div class="pane-body">
        <div class="btn-row">
          <en-button
            size="small"
            variant="ghost"
            @click=${() => this.#store.selectArtboard(artboard.id)}
          >
            ← Back to ${artboard.title}
          </en-button>
          <en-badge variant=${element.type === 'text' ? 'accent' : 'neutral'}>
            ${element.type === 'text' ? 'Text' : 'Object'}
          </en-badge>
        </div>

        <div class="inspector-section">
          <h2 class="section-title">Element Content</h2>
          ${
            element.type === 'text'
              ? html`
                <en-text-field
                  size="small"
                  label="Exact text"
                  .value=${element.text}
                  @en-input=${(e: Event) =>
                    observeLiveDraftInput(e, (val) => {
                      this.#store.updateElementInArtboard(artboard.id, element.id, { text: val });
                      this.#persistActiveCanvasDebounced();
                    })}
                ></en-text-field>
              `
              : nothing
          }

          <en-textarea
            label="Visual description"
            rows="3"
            .value=${element.desc}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.#store.updateElementInArtboard(artboard.id, element.id, { desc: val });
                this.#persistActiveCanvasDebounced();
              })}
          ></en-textarea>

          <div class="field-grid-2">
            <en-number-field
              label="Top (y_min)"
              min="0"
              max="999"
              .value=${Number(element.yMin)}
              @en-change=${(e: Event) =>
                observeAcceptedChange<HTMLElement & { value: number }, number>(
                  e,
                  (h) => h.value,
                  (val) => {
                    this.#store.updateElementInArtboard(artboard.id, element.id, {
                      yMin: String(Math.round(val)),
                    });
                    this.#persistActiveCanvasDebounced();
                  },
                )}
            ></en-number-field>
            <en-number-field
              label="Left (x_min)"
              min="0"
              max="999"
              .value=${Number(element.xMin)}
              @en-change=${(e: Event) =>
                observeAcceptedChange<HTMLElement & { value: number }, number>(
                  e,
                  (h) => h.value,
                  (val) => {
                    this.#store.updateElementInArtboard(artboard.id, element.id, {
                      xMin: String(Math.round(val)),
                    });
                    this.#persistActiveCanvasDebounced();
                  },
                )}
            ></en-number-field>
            <en-number-field
              label="Bottom (y_max)"
              min="1"
              max="1000"
              .value=${Number(element.yMax)}
              @en-change=${(e: Event) =>
                observeAcceptedChange<HTMLElement & { value: number }, number>(
                  e,
                  (h) => h.value,
                  (val) => {
                    this.#store.updateElementInArtboard(artboard.id, element.id, {
                      yMax: String(Math.round(val)),
                    });
                    this.#persistActiveCanvasDebounced();
                  },
                )}
            ></en-number-field>
            <en-number-field
              label="Right (x_max)"
              min="1"
              max="1000"
              .value=${Number(element.xMax)}
              @en-change=${(e: Event) =>
                observeAcceptedChange<HTMLElement & { value: number }, number>(
                  e,
                  (h) => h.value,
                  (val) => {
                    this.#store.updateElementInArtboard(artboard.id, element.id, {
                      xMax: String(Math.round(val)),
                    });
                    this.#persistActiveCanvasDebounced();
                  },
                )}
            ></en-number-field>
          </div>
          ${
            bbox
              ? html`<p class="muted-copy">Box: [${bbox.join(', ')}] (0..1000 scale)</p>`
              : nothing
          }
        </div>

        ${
          element.type === 'text'
            ? html`
              <div class="inspector-section">
                <h2 class="section-title">Typography &amp; Styling</h2>
                <ideogram-typography-controls
                  .element=${element}
                  .syncStatus=${snap.typographySyncStatus}
                  .formRevision=${snap.formRevision}
                  .hideCanvasPreviewToggle=${true}
                  @typography-style-change=${(e: CustomEvent<TypographyChangeEventDetail>) => {
                    this.#store.updateElementTypography(
                      artboard.id,
                      element.id,
                      e.detail.patch,
                      e.detail.syncBBox !== false,
                    );
                    this.#persistActiveCanvasDebounced();
                    this.#scheduleTypographySync(artboard.id, element.id);
                  }}
                  @typography-resync-request=${(_e: CustomEvent<TypographyResyncEventDetail>) => {
                    void this.#syncTypographyToPrompt(artboard.id, element.id);
                  }}
                ></ideogram-typography-controls>
              </div>
            `
            : nothing
        }

        <div class="inspector-section">
          <h2 class="section-title">Copy Across Artboards &amp; Palette</h2>
          ${
            otherArtboards.length > 0
              ? html`
                <en-select
                  id="copy-element-target-select"
                  label="Destination artboard"
                  value=${defaultTarget}
                  @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
                    if (e.detail?.proposed) this.copyTargetArtboardId = e.detail.proposed;
                  }}
                >
                  ${otherArtboards.map(
                    (other) =>
                      html`<en-select-option value=${other.id}>${other.title}</en-select-option>`,
                  )}
                </en-select>
                <div class="btn-row">
                  <en-button
                    id="copy-element-to-artboard-btn"
                    size="small"
                    variant="primary"
                    @click=${() => {
                      if (!defaultTarget) return;
                      const n = this.#store.copyElementToArtboards(artboard.id, element.id, [
                        defaultTarget,
                      ]);
                      if (n > 0) {
                        this.#persistActiveCanvasDebounced();
                        const dest = otherArtboards.find((a) => a.id === defaultTarget);
                        this.#showToast(`Copied element to "${dest?.title ?? 'artboard'}".`);
                      }
                    }}
                  >
                    Copy to Artboard
                  </en-button>
                  ${
                    otherArtboards.length > 1
                      ? html`
                        <en-button
                          size="small"
                          variant="secondary"
                          @click=${() => {
                            const n = this.#store.copyElementToArtboards(
                              artboard.id,
                              element.id,
                              otherArtboards.map((a) => a.id),
                            );
                            if (n > 0) {
                              this.#persistActiveCanvasDebounced();
                              this.#showToast(`Copied element to all ${n} other artboards.`);
                            }
                          }}
                        >
                          Copy to All (${otherArtboards.length})
                        </en-button>
                      `
                      : nothing
                  }
                </div>
              `
              : html`<p class="muted-copy">Add another artboard to copy this element across boards.</p>`
          }

          <div class="btn-row">
            <en-button
              id="save-element-to-palette-btn"
              size="small"
              variant="secondary"
              @click=${() => void this.#saveElementToPalette(artboard, element)}
            >
              ${renderStudioIcon('swatch', { slot: 'prefix' })}
              Save to Palette
            </en-button>
            <en-button
              id="send-element-new-canvas-btn"
              size="small"
              variant="ghost"
              @click=${() => this.#openCopyToNewCanvasDialog({ defaultIncludeArtboards: false })}
            >
              Send to New Canvas Palette…
            </en-button>
          </div>
          <div class="btn-row">
            <en-button
              size="small"
              variant="ghost"
              @click=${() => {
                this.#store.removeElementFromArtboard(artboard.id, element.id);
                this.#persistActiveCanvasDebounced();
              }}
            >
              Delete Element
            </en-button>
          </div>
        </div>
      </div>
    `;
  }

  #renderSingleArtboardInspector(
    snap: IdeogramBoardsSnapshot,
    artboard: BoardArtboardRecord,
  ): TemplateResult {
    const draft = artboard.draft;
    const validation = snap.artboardValidations[artboard.id];
    const advisories = snap.artboardAdvisories[artboard.id] ?? [];

    if (snap.inspectorTab === 'envelope') {
      const stepsNum = Number.parseInt(draft.generation.steps, 10) || 12;
      const qualityPreset = stepsNum <= 8 ? 'fast' : stepsNum >= 18 ? 'high' : 'balanced';
      const hasSeed = draft.generation.seed.trim().length > 0;

      return html`
        <div class="pane-body">
          <div class="inspector-section">
            <h2 class="section-title">Frame &amp; Output</h2>
            <en-select
              label="Aspect Ratio"
              value=${draft.generation.aspectPreset}
              @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
                const presetId = e.detail?.proposed as AspectRatioPreset | undefined;
                if (!presetId) return;
                const match = ASPECT_RATIO_PRESETS.find((p) => p.preset === presetId);
                this.#store.updateArtboardDraft(artboard.id, 'Change aspect ratio', (d) => ({
                  ...d,
                  generation: {
                    ...d.generation,
                    aspectPreset: presetId,
                    width: match ? String(match.width) : d.generation.width,
                    height: match ? String(match.height) : d.generation.height,
                  },
                }));
                this.#persistActiveCanvasDebounced();
              }}
            >
              ${ASPECT_RATIO_PRESETS.map(
                (p) => html`<en-select-option value=${p.preset}>${p.label}</en-select-option>`,
              )}
              <en-select-option value="custom">Custom Dimensions</en-select-option>
            </en-select>

            ${
              draft.generation.aspectPreset === 'custom'
                ? html`
                  <div class="field-grid-2">
                    <en-number-field
                      label="Width (px)"
                      min="256"
                      max="2048"
                      step="64"
                      .value=${Number.parseInt(draft.generation.width, 10) || 1024}
                      @en-change=${(e: Event) =>
                        observeAcceptedChange<HTMLElement & { value: number }, number>(
                          e,
                          (h) => h.value,
                          (val) => {
                            this.#store.updateArtboardDraft(artboard.id, 'Edit width', (d) => ({
                              ...d,
                              generation: { ...d.generation, width: String(Math.round(val)) },
                            }));
                            this.#persistActiveCanvasDebounced();
                          },
                        )}
                    ></en-number-field>
                    <en-number-field
                      label="Height (px)"
                      min="256"
                      max="2048"
                      step="64"
                      .value=${Number.parseInt(draft.generation.height, 10) || 1024}
                      @en-change=${(e: Event) =>
                        observeAcceptedChange<HTMLElement & { value: number }, number>(
                          e,
                          (h) => h.value,
                          (val) => {
                            this.#store.updateArtboardDraft(artboard.id, 'Edit height', (d) => ({
                              ...d,
                              generation: { ...d.generation, height: String(Math.round(val)) },
                            }));
                            this.#persistActiveCanvasDebounced();
                          },
                        )}
                    ></en-number-field>
                  </div>
                `
                : nothing
            }
          </div>

          <div class="inspector-section">
            <h2 class="section-title">Rendering Quality</h2>
            <en-toggle-group
              joined
              size="small"
              label="Image Quality"
              .allowEmpty=${false}
              .items=${[
                { value: 'fast', label: 'Fast Draft' },
                { value: 'balanced', label: 'Balanced' },
                { value: 'high', label: 'High Detail' },
              ]}
              .value=${[qualityPreset]}
              @en-change=${(e: CustomEvent<{ readonly proposed?: readonly string[] }>) => {
                const next = e.detail?.proposed?.[0];
                const steps = next === 'fast' ? '8' : next === 'high' ? '24' : '12';
                const label =
                  next === 'fast' ? 'Fast Draft' : next === 'high' ? 'High Detail' : 'Balanced';
                if (!next) return;
                this.#store.updateArtboardDraft(artboard.id, `Set ${label}`, (d) => ({
                  ...d,
                  generation: { ...d.generation, steps },
                }));
                this.#persistActiveCanvasDebounced();
              }}
            ></en-toggle-group>

            <en-switch
              size="small"
              ?checked=${hasSeed}
              @en-change=${(e: CustomEvent<{ proposed?: boolean }>) => {
                const locked = Boolean(e.detail?.proposed);
                this.#store.updateArtboardDraft(artboard.id, 'Toggle composition lock', (d) => ({
                  ...d,
                  generation: {
                    ...d.generation,
                    seed: locked ? String(artboard.latestSeed ?? 424242) : '',
                  },
                }));
                this.#persistActiveCanvasDebounced();
              }}
            >
              Keep same composition
            </en-switch>

            <en-accordion>
              <en-accordion-item value="advanced-render" size="small">
                <span slot="label">Advanced (Steps &amp; Seed)</span>
                <div class="field-grid-2" style="padding-block:0.35rem;">
                  <en-number-field
                    label="Steps"
                    min="1"
                    max="50"
                    .value=${stepsNum}
                    @en-change=${(e: Event) =>
                      observeAcceptedChange<HTMLElement & { value: number }, number>(
                        e,
                        (h) => h.value,
                        (val) => {
                          this.#store.updateArtboardDraft(artboard.id, 'Edit steps', (d) => ({
                            ...d,
                            generation: { ...d.generation, steps: String(Math.round(val)) },
                          }));
                          this.#persistActiveCanvasDebounced();
                        },
                      )}
                  ></en-number-field>
                  <en-text-field
                    size="small"
                    label="Seed (blank = random)"
                    .value=${draft.generation.seed}
                    @en-input=${(e: Event) =>
                      observeLiveDraftInput(e, (val) => {
                        this.#store.updateArtboardDraft(artboard.id, 'Edit seed', (d) => ({
                          ...d,
                          generation: { ...d.generation, seed: val },
                        }));
                        this.#persistActiveCanvasDebounced();
                      })}
                  ></en-text-field>
                </div>
              </en-accordion-item>
            </en-accordion>
          </div>
        </div>
      `;
    }

    if (snap.inspectorTab === 'json') {
      const serverBadgeVariant =
        snap.serverValidation.phase === 'valid'
          ? 'success'
          : snap.serverValidation.phase === 'invalid'
            ? 'danger'
            : 'neutral';
      const serverBadgeText =
        snap.serverValidation.phase === 'validating'
          ? 'Verifying…'
          : snap.serverValidation.phase === 'valid'
            ? 'Server Verified'
            : snap.serverValidation.phase === 'invalid'
              ? `${snap.serverValidation.errorCount} Server Issues`
              : snap.serverValidation.phase === 'offline'
                ? 'Offline'
                : 'Idle';

      return html`
        <div class="pane-body">
          ${
            validation
              ? html`
                <ideogram-budget-meter
                  .compactChars=${validation.stats.compactChars}
                  .estimatedTokens=${validation.stats.estimatedTokens}
                  .safeCharLimit=${validation.stats.safeCharLimit}
                  .tokenLimit=${validation.stats.tokenLimit}
                  .elementsCount=${validation.stats.elements}
                  .valid=${validation.valid}
                  .errorCount=${validation.errors.length}
                ></ideogram-budget-meter>
              `
              : nothing
          }

          <div class="inspector-section">
            <div class="section-head">
              <h2 class="section-title">Structured Prompt JSON</h2>
              <en-badge variant=${serverBadgeVariant}>${serverBadgeText}</en-badge>
            </div>

            ${
              validation && !validation.valid
                ? html`
                  <div class="advisory-card">
                    <strong>${validation.errors.length} blocking prompt issue${validation.errors.length === 1 ? '' : 's'}</strong>
                    ${validation.errors.map((err) => html`<div>• ${err.message}</div>`)}
                    <en-button
                      size="small"
                      variant="primary"
                      ?disabled=${snap.normalizingArtboardId === artboard.id}
                      @click=${() => void this.#handleAutoResolveValidation(artboard.id)}
                    >
                      ${
                        snap.normalizingArtboardId === artboard.id
                          ? 'Resolving…'
                          : 'Auto-Resolve Issues'
                      }
                    </en-button>
                  </div>
                `
                : nothing
            }

            <div class="btn-row">
              <en-button
                size="small"
                variant="secondary"
                @click=${() => {
                  if (!this.editingRawJson) {
                    this.rawJsonDraftText = validation?.prettyPrompt ?? '{}';
                    this.rawJsonError = null;
                    this.editingRawJson = true;
                  } else {
                    this.editingRawJson = false;
                  }
                }}
              >
                ${this.editingRawJson ? 'Cancel Edit' : 'Edit JSON'}
              </en-button>
              <en-button
                size="small"
                variant="ghost"
                @click=${async () => {
                  if (validation && typeof navigator !== 'undefined' && navigator.clipboard) {
                    await navigator.clipboard.writeText(validation.compactPrompt);
                    this.#showToast('Copied compact JSON prompt.');
                  }
                }}
              >
                Copy Compact
              </en-button>
            </div>

            ${
              this.editingRawJson
                ? html`
                  <textarea
                    class="raw-json-textarea"
                    aria-label="Edit raw Ideogram JSON prompt"
                    .value=${this.rawJsonDraftText}
                    @input=${(e: Event) => {
                      this.rawJsonDraftText = (e.target as HTMLTextAreaElement).value;
                    }}
                  ></textarea>
                  ${
                    this.rawJsonError
                      ? html`<p class="muted-copy" style="color:var(--en-color-danger-text);">${this.rawJsonError}</p>`
                      : nothing
                  }
                  <en-button
                    size="small"
                    variant="primary"
                    @click=${() => this.#applyRawJsonToArtboard(artboard)}
                  >
                    Apply JSON to Artboard
                  </en-button>
                `
                : html`<pre class="json-pre" tabindex="0" aria-label="Structured Prompt JSON">${validation?.prettyPrompt ?? '{}'}</pre>`
            }
          </div>
        </div>
      `;
    }

    // Default: Design tab
    return html`
      <div class="pane-body">
        <div class="inspector-section">
          <en-text-field
            size="small"
            label="Artboard Name"
            .value=${artboard.title}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.#store.renameArtboard(artboard.id, val);
                this.#persistActiveCanvasDebounced();
              })}
          ></en-text-field>

          <en-textarea
            label="Scene Overview"
            rows="3"
            .value=${draft.caption.highLevelDescription}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.#store.updateArtboardDraft(artboard.id, 'Edit scene description', (d) => ({
                  ...d,
                  caption: { ...d.caption, highLevelDescription: val },
                }));
                this.#persistActiveCanvasDebounced();
              })}
          ></en-textarea>

          ${
            advisories.length > 0
              ? html`
                <div class="advisory-card" role="status">
                  <strong>Prompt fields may be out of sync (${advisories.length})</strong>
                  <span>${advisories[0]?.detail ?? advisories[0]?.title}</span>
                  <div class="btn-row">
                    <en-button
                      size="small"
                      variant="primary"
                      ?disabled=${snap.normalizingArtboardId === artboard.id}
                      @click=${() => void this.#handleNormalizeArtboard(artboard.id)}
                    >
                      ${
                        snap.normalizingArtboardId === artboard.id
                          ? 'Updating…'
                          : 'Fix Automatically'
                      }
                    </en-button>
                  </div>
                </div>
              `
              : nothing
          }
        </div>

        <div class="inspector-section">
          <div class="section-head">
            <h2 class="section-title">Elements (${draft.caption.elements.length})</h2>
            <div class="btn-row">
              <en-button
                id="inspector-add-obj-btn"
                size="small"
                variant="secondary"
                @click=${() => {
                  this.#store.addElementToArtboard(artboard.id, 'obj');
                  this.#persistActiveCanvasDebounced();
                }}
              >
                + Object
              </en-button>
              <en-button
                id="inspector-add-text-btn"
                size="small"
                variant="secondary"
                @click=${() => {
                  this.#store.addElementToArtboard(artboard.id, 'text');
                  this.#persistActiveCanvasDebounced();
                }}
              >
                + Text
              </en-button>
              <en-button
                id="inspector-magic-item-btn"
                size="small"
                variant="ghost"
                ?disabled=${snap.magicBusy}
                @click=${() => void this.#handleMagicElement(artboard.id, 'obj')}
              >
                ${renderStudioIcon('wand', { slot: 'prefix' })}
                ${snap.magicBusy ? 'Placing…' : 'Magic'}
              </en-button>
            </div>
          </div>

          <div class="element-mini-list">
            ${draft.caption.elements.map(
              (el, idx) => html`
                <div class="element-mini-card" data-inspector-element-id=${el.id}>
                  <div
                    class="element-mini-main"
                    @click=${() => this.#store.selectElement(artboard.id, el.id)}
                  >
                    <span class="element-mini-name">
                      ${el.type === 'text' ? 'T · ' : ''}${summarizeElementLabel(el, idx)}
                    </span>
                    <span class="element-mini-desc">${el.desc}</span>
                  </div>
                  <div class="btn-row">
                    <en-button
                      size="small"
                      variant="ghost"
                      title="Save element to Shared Palette"
                      @click=${() => void this.#saveElementToPalette(artboard, el)}
                    >
                      Save
                    </en-button>
                    <en-button
                      size="small"
                      variant="ghost"
                      title="Edit or copy element"
                      @click=${() => this.#store.selectElement(artboard.id, el.id)}
                    >
                      Edit
                    </en-button>
                  </div>
                </div>
              `,
            )}
          </div>
        </div>

        <div class="inspector-section">
          <div class="section-head">
            <h2 class="section-title">Style &amp; Color Palette</h2>
            <div class="btn-row">
              <en-button
                id="save-colors-palette-btn"
                size="small"
                variant="ghost"
                @click=${() => void this.#saveColorPaletteToShared(artboard)}
              >
                Save Colors
              </en-button>
              <en-button
                id="save-style-palette-btn"
                size="small"
                variant="ghost"
                @click=${() => void this.#saveStyleToShared(artboard)}
              >
                Save Style
              </en-button>
            </div>
          </div>

          <en-toggle-group
            joined
            size="small"
            label="Visual Medium"
            .allowEmpty=${false}
            .items=${[
              { value: 'photo', label: 'Photograph' },
              { value: 'art_style', label: 'Art & Design' },
            ]}
            .value=${[draft.caption.styleBranch]}
            @en-change=${(e: CustomEvent<{ readonly proposed?: readonly string[] }>) => {
              const next = e.detail?.proposed?.[0];
              if (next !== 'photo' && next !== 'art_style') return;
              const branch: StyleBranch = next;
              this.#store.updateArtboardDraft(artboard.id, 'Switch style branch', (d) => ({
                ...d,
                caption: {
                  ...d.caption,
                  styleBranch: branch,
                  medium: branch === 'photo' ? 'photograph' : d.caption.medium || 'illustration',
                },
              }));
              this.#persistActiveCanvasDebounced();
            }}
          ></en-toggle-group>

          <en-text-field
            size="small"
            label="Aesthetics"
            .value=${draft.caption.aesthetics}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.#store.updateArtboardDraft(artboard.id, 'Edit aesthetics', (d) => ({
                  ...d,
                  caption: { ...d.caption, aesthetics: val },
                }));
                this.#persistActiveCanvasDebounced();
              })}
          ></en-text-field>

          <en-text-field
            size="small"
            label="Lighting"
            .value=${draft.caption.lighting}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.#store.updateArtboardDraft(artboard.id, 'Edit lighting', (d) => ({
                  ...d,
                  caption: { ...d.caption, lighting: val },
                }));
                this.#persistActiveCanvasDebounced();
              })}
          ></en-text-field>

          ${
            draft.caption.styleBranch === 'photo'
              ? html`
                <en-text-field
                  size="small"
                  label="Camera & Lens"
                  .value=${draft.caption.photo}
                  @en-input=${(e: Event) =>
                    observeLiveDraftInput(e, (val) => {
                      this.#store.updateArtboardDraft(artboard.id, 'Edit photo details', (d) => ({
                        ...d,
                        caption: { ...d.caption, photo: val },
                      }));
                      this.#persistActiveCanvasDebounced();
                    })}
                ></en-text-field>
              `
              : html`
                <en-text-field
                  size="small"
                  label="Art Style"
                  .value=${draft.caption.artStyle}
                  @en-input=${(e: Event) =>
                    observeLiveDraftInput(e, (val) => {
                      this.#store.updateArtboardDraft(artboard.id, 'Edit art style', (d) => ({
                        ...d,
                        caption: { ...d.caption, artStyle: val },
                      }));
                      this.#persistActiveCanvasDebounced();
                    })}
                ></en-text-field>
              `
          }

          ${
            draft.caption.colorPalette.length > 0
              ? html`
                <ideogram-color-strip
                  size="medium"
                  removable
                  label="Artboard color palette (click to copy, Shift+Click to remove)"
                  .colors=${draft.caption.colorPalette}
                  @color-strip-copy=${(e: CustomEvent<{ readonly hex: string }>) =>
                    this.#showToast(`Copied ${e.detail.hex} to clipboard.`)}
                  @color-strip-remove=${(e: CustomEvent<{ readonly index: number }>) => {
                    this.#store.updateArtboardDraft(artboard.id, 'Remove color', (d) => ({
                      ...d,
                      caption: {
                        ...d.caption,
                        colorPalette: d.caption.colorPalette.filter((_, i) => i !== e.detail.index),
                      },
                    }));
                    this.#persistActiveCanvasDebounced();
                  }}
                ></ideogram-color-strip>
              `
              : nothing
          }

          <div class="inline-field-action-row">
            <en-text-field
              size="small"
              label="Add hex color"
              placeholder="#C87B2E"
              .value=${this.newColorHex}
              @en-input=${(e: Event) =>
                observeLiveDraftInput(e, (val) => {
                  this.newColorHex = val;
                })}
            ></en-text-field>
            <en-button
              size="small"
              variant="secondary"
              @click=${() => {
                const hex = normalizeHexColor(this.newColorHex);
                if (!hex.startsWith('#') || hex.length !== 7) return;
                this.#store.updateArtboardDraft(artboard.id, 'Add hex color', (d) => ({
                  ...d,
                  caption: {
                    ...d.caption,
                    colorPalette: Array.from(new Set([...d.caption.colorPalette, hex])).slice(
                      0,
                      16,
                    ),
                  },
                }));
                this.#persistActiveCanvasDebounced();
              }}
            >
              + Color
            </en-button>
          </div>

          <ideogram-palette-extractor
            compact
            .sources=${(() => {
              const sources: PaletteExtractorSource[] = [];
              const seenUrls = new Set<string>();
              for (const ab of snap.activeCanvas.artboards) {
                if (ab.latestImageUrl && !seenUrls.has(ab.latestImageUrl)) {
                  seenUrls.add(ab.latestImageUrl);
                  sources.push({
                    id: `ab-${ab.id}`,
                    label: `Artboard: ${ab.title}`,
                    imageUrl: ab.latestImageUrl,
                    extractedPalette: ab.draft.caption.colorPalette,
                  });
                }
              }
              for (const g of snap.storedGenerations.slice(0, 12)) {
                const url = g.imageDataUrl || g.introspection.imageUrl;
                if (url && !seenUrls.has(url)) {
                  seenUrls.add(url);
                  sources.push({
                    id: `gen-${g.id}`,
                    label: `Generation: ${g.provenance?.artboardTitle || g.introspection.imageId.slice(0, 8)}`,
                    imageUrl: url,
                    extractedPalette: g.provenance?.colorsUsed ?? [],
                  });
                }
              }
              return sources;
            })()}
            @ideogram-palette-apply=${(e: CustomEvent<PaletteExtractorApplyDetail>) => {
              const { colors, mode, sourceLabel } = e.detail;
              if (!colors || colors.length === 0) return;
              this.#store.updateArtboardDraft(
                artboard.id,
                mode === 'replace' ? 'Replace palette from image' : 'Append palette from image',
                (d) => ({
                  ...d,
                  caption: {
                    ...d.caption,
                    colorPalette:
                      mode === 'replace'
                        ? [...colors].slice(0, 16)
                        : Array.from(new Set([...d.caption.colorPalette, ...colors])).slice(0, 16),
                  },
                }),
              );
              this.#persistActiveCanvasDebounced();
              this.#showToast(
                `${mode === 'replace' ? 'Applied' : 'Added'} ${colors.length} colors from ${sourceLabel}.`,
              );
            }}
          ></ideogram-palette-extractor>
        </div>

        <div class="inspector-section">
          <div class="section-head">
            <h2 class="section-title">Background</h2>
            <en-button
              size="small"
              variant="ghost"
              @click=${() => void this.#saveBackgroundToShared(artboard)}
            >
              Save BG
            </en-button>
          </div>
          <en-textarea
            label="Environment & ground plane"
            rows="2"
            .value=${draft.caption.background}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.#store.updateArtboardDraft(artboard.id, 'Edit background', (d) => ({
                  ...d,
                  caption: { ...d.caption, background: val },
                }));
                this.#persistActiveCanvasDebounced();
              })}
          ></en-textarea>
        </div>
      </div>
    `;
  }

  #renderRightInspector(snap: IdeogramBoardsSnapshot): TemplateResult | typeof nothing {
    if (snap.uiPrefs.inspectorCollapsed) return nothing;
    const isMulti = snap.selectedArtboardIds.length > 1;
    const hasElement = Boolean(snap.selectedElement && snap.primaryArtboard);
    const hasSingle = Boolean(snap.primaryArtboard && !isMulti && !hasElement);

    const headerTitle = isMulti
      ? `${snap.selectedArtboardIds.length} Artboards`
      : hasElement
        ? 'Element Inspector'
        : snap.primaryArtboard
          ? snap.primaryArtboard.title
          : snap.activeCanvas.name;

    const tabs: readonly { readonly id: BoardInspectorTabId; readonly label: string }[] = [
      { id: 'design', label: 'Design' },
      { id: 'envelope', label: 'Render' },
      { id: 'json', label: 'JSON' },
    ];

    return html`
      <aside
        id="boards-inspector-pane"
        class="inspector-pane"
        style="--boards-inspector-width:${100 - snap.uiPrefs.inspectorRightSplitPct}%;"
        aria-label="Context-sensitive artboard and element inspector"
      >
        <div class="pane-header">
          ${
            hasSingle
              ? html`
                <en-tabs
                  class="inspector-tabs"
                  label="Artboard inspector sections"
                  value=${snap.inspectorTab}
                  @en-change=${(e: CustomEvent<{ readonly proposed?: string }>) => {
                    const next = e.detail?.proposed;
                    if (next === 'design' || next === 'envelope' || next === 'json') {
                      this.#store.setInspectorTab(next);
                    }
                  }}
                >
                  ${tabs.map((t) => html`<en-tab slot="tab" value=${t.id}>${t.label}</en-tab>`)}
                </en-tabs>
              `
              : html`<span class="pane-header-title">${headerTitle}</span>`
          }

          <en-button
            size="small"
            variant="ghost"
            title="Hide inspector"
            @click=${() => this.#updateBoardsPrefs({ inspectorCollapsed: true })}
          >
            ${renderStudioIcon('dock-right')}
            <span class="sr-only">Hide inspector</span>
          </en-button>
        </div>

        ${
          isMulti
            ? this.#renderMultiSelectInspector(snap)
            : hasElement && snap.primaryArtboard && snap.selectedElement
              ? this.#renderElementInspector(snap, snap.primaryArtboard, snap.selectedElement)
              : snap.primaryArtboard
                ? this.#renderSingleArtboardInspector(snap, snap.primaryArtboard)
                : html`
                  <div class="pane-body">
                    <div class="inspector-section">
                      <h2 class="section-title">Canvas Workspace</h2>
                      <en-text-field
                        size="small"
                        label="Canvas Name"
                        .value=${snap.activeCanvas.name}
                        @en-input=${(e: Event) =>
                          observeLiveDraftInput(e, (val) => {
                            this.#store.renameActiveCanvas(val);
                            this.#persistActiveCanvasDebounced();
                          })}
                      ></en-text-field>
                      <p class="muted-copy">
                        ${snap.activeCanvas.artboards.length} artboards ·
                        ${snap.savedPaletteItems.length} saved shared palette assets.
                      </p>
                      <div class="btn-row">
                        <en-button
                          size="small"
                          variant="primary"
                          @click=${() => {
                            this.#store.addArtboard();
                            this.#persistActiveCanvasDebounced();
                          }}
                        >
                          + Add Artboard
                        </en-button>
                        <en-button
                          size="small"
                          variant="secondary"
                          @click=${() => this.#openNewCanvasDialog()}
                        >
                          + New Canvas
                        </en-button>
                        <en-button
                          size="small"
                          variant="ghost"
                          @click=${() => this.#fitAllArtboards()}
                        >
                          Fit All
                        </en-button>
                      </div>
                      ${
                        snap.canvases.length > 1
                          ? html`
                            <en-button
                              size="small"
                              variant="ghost"
                              @click=${async () => {
                                const doomedId = snap.activeCanvas.id;
                                const next = this.#store.deleteCanvas(doomedId);
                                await deleteMultiBoardCanvas(doomedId);
                                saveActiveBoardCanvasId(next.id);
                                this.#showToast(`Deleted canvas; switched to "${next.name}".`);
                              }}
                            >
                              Delete This Canvas
                            </en-button>
                          `
                          : nothing
                      }
                    </div>
                  </div>
                `
        }
      </aside>
    `;
  }

  #renderContextMenu(snap: IdeogramBoardsSnapshot): TemplateResult | typeof nothing {
    if (!this.contextMenu.open || !this.contextMenu.detail) return nothing;
    const d = this.contextMenu.detail;
    const close = () => {
      this.contextMenu = { open: false, detail: null };
    };

    const targetAb = d.artboardId
      ? snap.activeCanvas.artboards.find((a) => a.id === d.artboardId)
      : undefined;
    const targetEl =
      targetAb && d.elementId
        ? targetAb.draft.caption.elements.find((e) => e.id === d.elementId)
        : undefined;
    const otherArtboards = targetAb
      ? snap.activeCanvas.artboards.filter((a) => a.id !== targetAb.id)
      : [];

    const left = Math.max(8, d.clientX);
    const top = Math.max(8, d.clientY);

    return html`
      <div class="context-backdrop" @click=${close} @contextmenu=${(e: MouseEvent) => {
        e.preventDefault();
        close();
      }}></div>
      <div
        class="context-menu"
        role="menu"
        aria-label="Canvas context actions"
        style="left:${left}px;top:${top}px;"
      >
        ${
          d.targetKind === 'element' && targetAb && targetEl
            ? html`
              <div class="context-menu-label">Element Actions</div>
              <button
                type="button"
                class="context-menu-item"
                role="menuitem"
                @click=${() => {
                  void this.#saveElementToPalette(targetAb, targetEl);
                  close();
                }}
              >
                Save Element to Shared Palette
              </button>
              ${otherArtboards.slice(0, 4).map(
                (other) => html`
                  <button
                    type="button"
                    class="context-menu-item"
                    role="menuitem"
                    @click=${() => {
                      this.#store.copyElementToArtboards(targetAb.id, targetEl.id, [other.id]);
                      this.#persistActiveCanvasDebounced();
                      this.#showToast(`Copied element to "${other.title}".`);
                      close();
                    }}
                  >
                    Copy to “${other.title}”
                  </button>
                `,
              )}
              <button
                type="button"
                class="context-menu-item"
                role="menuitem"
                @click=${() => {
                  this.#store.selectElement(targetAb.id, targetEl.id);
                  this.#openCopyToNewCanvasDialog({ defaultIncludeArtboards: false });
                  close();
                }}
              >
                Send to New Canvas Palette…
              </button>
              <div class="context-divider"></div>
              <button
                type="button"
                class="context-menu-item"
                role="menuitem"
                @click=${() => {
                  this.#store.removeElementFromArtboard(targetAb.id, targetEl.id);
                  this.#persistActiveCanvasDebounced();
                  close();
                }}
              >
                Delete Element
              </button>
            `
            : d.targetKind === 'artboard' && targetAb
              ? html`
                <div class="context-menu-label">${targetAb.title}</div>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    const ids = snap.selectedArtboardIds.includes(targetAb.id)
                      ? snap.selectedArtboardIds
                      : [targetAb.id];
                    void this.#requestGenerateArtboards(ids);
                    close();
                  }}
                >
                  Generate ${snap.selectedArtboardIds.length > 1 ? `Selected (${snap.selectedArtboardIds.length})` : 'Artboard'}
                </button>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    if (!snap.selectedArtboardIds.includes(targetAb.id)) {
                      this.#store.selectArtboard(targetAb.id);
                    }
                    void this.#handleRemixSelected();
                    close();
                  }}
                >
                  Remix Layout with AI
                </button>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    this.#store.duplicateArtboards([targetAb.id]);
                    this.#persistActiveCanvasDebounced();
                    close();
                  }}
                >
                  Duplicate Artboard
                </button>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    if (!snap.selectedArtboardIds.includes(targetAb.id)) {
                      this.#store.selectArtboard(targetAb.id);
                    }
                    this.#openCopyToNewCanvasDialog({ defaultIncludeArtboards: true });
                    close();
                  }}
                >
                  Copy to New Canvas…
                </button>
                <div class="context-divider"></div>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    void this.#saveColorPaletteToShared(targetAb);
                    close();
                  }}
                >
                  Save Colors to Palette
                </button>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    void this.#saveStyleToShared(targetAb);
                    close();
                  }}
                >
                  Save Style to Palette
                </button>
                <div class="context-divider"></div>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    this.#store.removeArtboards([targetAb.id]);
                    this.#persistActiveCanvasDebounced();
                    close();
                  }}
                >
                  Delete Artboard
                </button>
              `
              : html`
                <div class="context-menu-label">Board Pasteboard</div>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    this.#store.addArtboard({ x: d.worldX, y: d.worldY });
                    this.#persistActiveCanvasDebounced();
                    close();
                  }}
                >
                  + New Artboard Here
                </button>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  ?disabled=${snap.clipboardArtboardCount === 0}
                  @click=${() => {
                    this.#store.pasteArtboardsFromClipboard();
                    this.#persistActiveCanvasDebounced();
                    close();
                  }}
                >
                  Paste Artboards (${snap.clipboardArtboardCount})
                </button>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    this.#store.selectAllArtboards();
                    close();
                  }}
                >
                  Select All Artboards
                </button>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    this.#fitAllArtboards();
                    close();
                  }}
                >
                  Fit All Artboards
                </button>
                <div class="context-divider"></div>
                <button
                  type="button"
                  class="context-menu-item"
                  role="menuitem"
                  @click=${() => {
                    this.#openNewCanvasDialog();
                    close();
                  }}
                >
                  + New Canvas…
                </button>
              `
        }
      </div>
    `;
  }

  protected override render(): TemplateResult {
    const snap = this.#store.snapshot.get();
    const { activeCanvas, selectedArtboardIds, search, uiPrefs } = snap;
    const matchCount = Object.values(search.resultsByArtboardId).filter((r) => r.matched).length;
    const hasSearchQuery = search.query.trim().length > 0;
    const paletteUsage = this.#computePaletteUsage(snap);
    const generateLabel =
      selectedArtboardIds.length > 1
        ? `Generate Selected (${selectedArtboardIds.length})`
        : 'Generate';

    return html`
      <header class="topbar">
        <div class="topbar-left">
          <h1 class="sr-only">Ideogram Multi-Canvas Studio</h1>
          <ideogram-surface-nav active="boards"></ideogram-surface-nav>

          <en-select
            id="canvas-switcher-select"
            class="canvas-picker"
            label="Active multi-document canvas"
            value=${activeCanvas.id}
            @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
              const nextId = e.detail?.proposed;
              if (!nextId || nextId === activeCanvas.id) return;
              const switched = this.#store.switchCanvas(nextId);
              if (switched) saveActiveBoardCanvasId(switched.id);
            }}
          >
            ${snap.canvases.map(
              (c) => html`<en-select-option value=${c.id}>${c.name}</en-select-option>`,
            )}
          </en-select>

          <en-button
            id="new-canvas-btn"
            size="small"
            variant="secondary"
            @click=${() => this.#openNewCanvasDialog()}
          >
            ${renderStudioIcon('new-doc', { slot: 'prefix' })}
            New Canvas
          </en-button>
        </div>

        <div class="topbar-center">
          <div class="search-cluster" role="search" aria-label="Search artboards with System 1">
            <div class="search-input-wrap">
              <en-text-field
                id="board-search-input"
                size="small"
                label="Search artboards"
                placeholder="Search artboards (e.g. neon, poster, #C87B2E)…"
                .value=${search.query}
                @en-input=${(e: Event) =>
                  observeLiveDraftInput(e, (val) => this.#onSearchInput(val))}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void this.#runSystemOneSearch();
                  }
                }}
              ></en-text-field>
            </div>
            ${
              hasSearchQuery
                ? html`
                  <en-button
                    id="board-search-filter-toggle"
                    size="small"
                    variant=${search.filterOnly ? 'primary' : 'secondary'}
                    aria-pressed=${search.filterOnly ? 'true' : 'false'}
                    title="Hide non-matching artboards"
                    @click=${() => this.#store.setSearchFilterOnly(!search.filterOnly)}
                  >
                    ${search.filterOnly ? 'Filtered' : 'Highlight'}
                  </en-button>
                  ${
                    search.phase === 'ready'
                      ? html`
                        <en-button
                          id="board-search-select-matches"
                          size="small"
                          variant="secondary"
                          ?disabled=${matchCount === 0}
                          title=${
                            matchCount > 0
                              ? `Select all ${matchCount} matching artboard${matchCount === 1 ? '' : 's'} on the canvas`
                              : 'No matching artboards to select'
                          }
                          @click=${() => this.#store.selectMatchingArtboards()}
                        >
                          ${
                            matchCount > 0
                              ? `Select ${matchCount} Match${matchCount === 1 ? '' : 'es'}`
                              : '0 Matches'
                          }
                        </en-button>
                      `
                      : nothing
                  }
                  <en-button
                    id="board-search-clear-btn"
                    size="small"
                    variant="ghost"
                    title="Clear artboard search"
                    @click=${() => this.#store.clearSearch()}
                  >
                    Clear
                  </en-button>
                `
                : nothing
            }
          </div>
        </div>

        <div class="topbar-right">
          <en-button-group size="small" label="History">
            <en-button
              id="boards-undo-btn"
              size="inherit"
              variant="secondary"
              icon-only
              ?disabled=${!snap.canUndo}
              title=${snap.undoLabel ? `Undo: ${snap.undoLabel} (⌘Z)` : 'Undo (⌘Z)'}
              @click=${() => {
                this.#store.undo();
                this.#persistActiveCanvasDebounced();
              }}
            >
              <en-icon slot="prefix" name="undo" size="inherit"></en-icon>
              <span slot="label">${snap.undoLabel ? `Undo: ${snap.undoLabel}` : 'Undo'}</span>
            </en-button>
            <en-tooltip for="boards-undo-btn">
              <span slot="content">${snap.undoLabel ? `Undo: ${snap.undoLabel} (⌘Z)` : 'Nothing to undo'}</span>
            </en-tooltip>

            <en-button
              id="boards-redo-btn"
              size="inherit"
              variant="secondary"
              icon-only
              ?disabled=${!snap.canRedo}
              title=${snap.redoLabel ? `Redo: ${snap.redoLabel} (⇧⌘Z)` : 'Redo (⇧⌘Z)'}
              @click=${() => {
                this.#store.redo();
                this.#persistActiveCanvasDebounced();
              }}
            >
              <en-icon slot="prefix" name="redo" size="inherit"></en-icon>
              <span slot="label">${snap.redoLabel ? `Redo: ${snap.redoLabel}` : 'Redo'}</span>
            </en-button>
            <en-tooltip for="boards-redo-btn">
              <span slot="content">${snap.redoLabel ? `Redo: ${snap.redoLabel} (⇧⌘Z)` : 'Nothing to redo'}</span>
            </en-tooltip>
          </en-button-group>

          <en-button
            id="boards-primary-generate-btn"
            size="small"
            variant="primary"
            ?disabled=${selectedArtboardIds.length === 0}
            @click=${() => void this.#requestGenerateArtboards(selectedArtboardIds)}
          >
            ${generateLabel}
          </en-button>
        </div>
      </header>

      <main class="workspace" aria-label="Multi-canvas studio workspace">
        ${this.#renderLeftPanel(snap, paletteUsage.usageByItemId)}

        ${
          uiPrefs.leftPanelMode === 'expanded'
            ? html`
              <en-splitter
                class="pane-splitter"
                orientation="vertical"
                aria-controls="boards-left-panel"
                label="Resize artboards and palette sidebar"
                .min=${14}
                .max=${34}
                .step=${1}
                .value=${uiPrefs.leftSplitPct}
                @en-change=${(e: CustomEvent<{ readonly proposed: number }>) =>
                  this.#updateBoardsPrefs({ leftSplitPct: e.detail.proposed })}
              ></en-splitter>
            `
            : nothing
        }

        <div class="stage-and-inspector">
          <section class="stage-column" aria-label="Multi-artboard pasteboard">
            <div class="stage-subbar" role="toolbar" aria-label="Pasteboard tools">
              <div class="subbar-group">
                <en-button-group size="small" label="Pointer and pan navigation">
                  <en-toggle-button
                    size="inherit"
                    variant="secondary"
                    .pressed=${snap.activeTool === 'select'}
                    @en-change=${() => this.#store.setActiveTool('select')}
                  >
                    ${renderStudioIcon('pointer', { slot: 'prefix' })}
                    Select
                  </en-toggle-button>
                  <en-toggle-button
                    size="inherit"
                    variant="secondary"
                    .pressed=${snap.activeTool === 'pan'}
                    @en-change=${() => this.#store.setActiveTool('pan')}
                  >
                    ${renderStudioIcon('hand', { slot: 'prefix' })}
                    Pan
                  </en-toggle-button>
                </en-button-group>
                <en-button
                  id="stage-add-artboard-btn"
                  size="small"
                  variant="secondary"
                  @click=${() => this.#openAddArtboardDialog('blank')}
                >
                  ${renderStudioIcon('plus', { slot: 'prefix' })}
                  Add Artboard…
                </en-button>
                <en-toggle-button
                  size="small"
                  variant="secondary"
                  .pressed=${uiPrefs.showBBoxOverlays}
                  @en-change=${() =>
                    this.#updateBoardsPrefs({ showBBoxOverlays: !uiPrefs.showBBoxOverlays })}
                >
                  Boxes
                </en-toggle-button>
              </div>

              <div class="subbar-group">
                <ideogram-zoom-controls
                  .zoom=${activeCanvas.viewport.zoom}
                  .showFitAll=${true}
                  fit-label="Fit All"
                  @zoom-out=${() => this.#adjustZoom(-0.12)}
                  @zoom-reset=${() => {
                    this.#store.setViewport({ ...activeCanvas.viewport, zoom: 1 });
                    this.#persistActiveCanvasDebounced();
                  }}
                  @zoom-in=${() => this.#adjustZoom(0.12)}
                  @zoom-fit=${() => this.#fitAllArtboards()}
                ></ideogram-zoom-controls>
                ${
                  uiPrefs.inspectorCollapsed
                    ? html`
                      <en-button
                        size="small"
                        variant="secondary"
                        @click=${() => this.#updateBoardsPrefs({ inspectorCollapsed: false })}
                      >
                        ${renderStudioIcon('dock-right', { slot: 'prefix' })}
                        Inspector
                      </en-button>
                    `
                    : nothing
                }
              </div>
            </div>

            ${
              paletteUsage.highlightedItemName
                ? html`
                  <div class="usage-highlight-banner" data-testid="palette-usage-banner" role="status">
                    <span>
                      Highlighting usage of <strong>${paletteUsage.highlightedItemName}</strong>
                      across ${paletteUsage.highlightedArtboardIds.length}
                      artboard${paletteUsage.highlightedArtboardIds.length === 1 ? '' : 's'}.
                    </span>
                    <en-button
                      size="small"
                      variant="ghost"
                      @click=${() => {
                        this.highlightedPaletteItemId = null;
                      }}
                    >
                      Clear Highlight
                    </en-button>
                  </div>
                `
                : nothing
            }

            ${this.#renderJitSelectionBar(snap)}

            <div class="stage-canvas-wrap">
              <ideogram-board-canvas
                .artboards=${activeCanvas.artboards}
                .selectedArtboardIds=${selectedArtboardIds}
                .selectedElementRef=${snap.selectedElementRef}
                .viewport=${activeCanvas.viewport}
                .activeTool=${snap.activeTool}
                .showBBoxOverlays=${uiPrefs.showBBoxOverlays}
                .search=${search}
                .runStates=${snap.artboardRunStates}
                .validations=${snap.artboardValidations}
                .advisories=${snap.artboardAdvisories}
                .highlightedArtboardIds=${paletteUsage.highlightedArtboardIds}
                .highlightedElementIds=${paletteUsage.highlightedElementIds}
                @board-viewport-change=${(
                  e: CustomEvent<{
                    readonly zoom: number;
                    readonly panX: number;
                    readonly panY: number;
                  }>,
                ) => {
                  this.#store.setViewport(e.detail);
                  this.#persistActiveCanvasDebounced();
                }}
                @board-select-artboard=${(
                  e: CustomEvent<{ readonly artboardId: string; readonly additive: boolean }>,
                ) =>
                  this.#store.selectArtboard(e.detail.artboardId, { additive: e.detail.additive })}
                @board-select-artboards=${(
                  e: CustomEvent<{ readonly artboardIds: readonly string[] }>,
                ) => this.#store.selectArtboards(e.detail.artboardIds)}
                @board-select-element=${(
                  e: CustomEvent<{ readonly artboardId: string; readonly elementId: string }>,
                ) => this.#store.selectElement(e.detail.artboardId, e.detail.elementId)}
                @board-transaction-start=${(e: CustomEvent<{ readonly label: string }>) =>
                  this.#store.beginTransaction(e.detail.label)}
                @board-transaction-end=${() => {
                  this.#store.endTransaction();
                  this.#persistActiveCanvasDebounced();
                }}
                @board-move-artboards=${(
                  e: CustomEvent<{
                    readonly positionsById: Readonly<
                      Record<string, { readonly x: number; readonly y: number }>
                    >;
                  }>,
                ) => {
                  this.#store.moveArtboards(e.detail.positionsById);
                  this.#persistActiveCanvasDebounced();
                }}
                @board-element-bbox-change=${(
                  e: CustomEvent<{
                    readonly artboardId: string;
                    readonly elementId: string;
                    readonly bbox: IdeogramBBox;
                  }>,
                ) => {
                  this.#store.updateElementBBox(
                    e.detail.artboardId,
                    e.detail.elementId,
                    e.detail.bbox,
                  );
                  this.#persistActiveCanvasDebounced();
                }}
                @board-context-menu=${(e: CustomEvent<BoardContextMenuDetail>) => {
                  this.contextMenu = { open: true, detail: e.detail };
                }}
                @board-request-add-artboard=${() => this.#openAddArtboardDialog('blank')}
                @board-clear-search=${() => this.#store.clearSearch()}
              ></ideogram-board-canvas>
            </div>
          </section>

          ${
            !uiPrefs.inspectorCollapsed
              ? html`
                <en-splitter
                  class="pane-splitter"
                  orientation="vertical"
                  aria-controls="boards-inspector-pane"
                  label="Resize inspector panel width"
                  .min=${46}
                  .max=${82}
                  .step=${1}
                  .value=${uiPrefs.inspectorRightSplitPct}
                  @en-change=${(e: CustomEvent<{ readonly proposed: number }>) =>
                    this.#updateBoardsPrefs({ inspectorRightSplitPct: e.detail.proposed })}
                ></en-splitter>
              `
              : nothing
          }

          ${this.#renderRightInspector(snap)}
        </div>
      </main>

      ${this.#renderContextMenu(snap)}

      <!-- Dialog 1: Create New Canvas -->
      <en-dialog id="new-canvas-dialog" label="New Multi-Document Canvas">
        <div class="dialog-body">
          <en-text-field
            id="new-canvas-name-input"
            size="small"
            label="Canvas Name"
            placeholder="e.g., Spring Packaging Exploration"
            .value=${this.newCanvasName}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.newCanvasName = val;
              })}
          ></en-text-field>

          <en-select
            id="new-canvas-preset-select"
            label="Starting Artboard"
            value=${this.newCanvasPresetId}
            @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
              if (e.detail?.proposed) this.newCanvasPresetId = e.detail.proposed;
            }}
          >
            <en-select-option value="empty">Empty Canvas (0 artboards)</en-select-option>
            ${IDEOGRAM_STARTER_PRESETS.map(
              (preset) =>
                html`<en-select-option value=${preset.id}>${preset.label}</en-select-option>`,
            )}
          </en-select>

          <div class="dialog-actions">
            <en-button
              size="small"
              variant="ghost"
              @click=${() => this.#closeDialog('new-canvas-dialog')}
            >
              Cancel
            </en-button>
            <en-button
              id="confirm-new-canvas-btn"
              size="small"
              variant="primary"
              @click=${() => void this.#confirmCreateNewCanvas()}
            >
              Create Canvas
            </en-button>
          </div>
        </div>
      </en-dialog>

      <!-- Dialog 2: Copy Artboards and/or Elements to New Canvas -->
      <en-dialog id="copy-to-new-canvas-dialog" label="Copy to New Canvas">
        <div class="dialog-body">
          <en-text-field
            id="copy-canvas-name-input"
            size="small"
            label="New Canvas Name"
            placeholder="e.g., Remixed Variations"
            .value=${this.copyCanvasName}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.copyCanvasName = val;
              })}
          ></en-text-field>

          ${
            this.copyPendingPaletteItem
              ? html`
                <p class="muted-copy">
                  Will add <strong>${this.copyPendingPaletteItem.name}</strong> directly to the new
                  canvas’s Shared Palette.
                </p>
              `
              : html`
                <en-checkbox
                  id="copy-include-artboards-check"
                  ?checked=${this.copyIncludeArtboards}
                  @en-change=${(e: CustomEvent<{ proposed?: boolean }>) => {
                    this.copyIncludeArtboards = Boolean(e.detail?.proposed);
                  }}
                >
                  Copy selected artboards (${selectedArtboardIds.length}) directly onto the new canvas
                </en-checkbox>
                <en-checkbox
                  id="copy-include-palette-check"
                  ?checked=${this.copyIncludePaletteAssets}
                  @en-change=${(e: CustomEvent<{ proposed?: boolean }>) => {
                    this.copyIncludePaletteAssets = Boolean(e.detail?.proposed);
                  }}
                >
                  Copy elements &amp; color palettes into the new canvas’s Shared Palette
                </en-checkbox>
              `
          }

          <div class="dialog-actions">
            <en-button
              size="small"
              variant="ghost"
              @click=${() => {
                this.copyPendingPaletteItem = null;
                this.#closeDialog('copy-to-new-canvas-dialog');
              }}
            >
              Cancel
            </en-button>
            <en-button
              id="confirm-copy-new-canvas-btn"
              size="small"
              variant="primary"
              @click=${() => void this.#confirmCopyToNewCanvas()}
            >
              Create &amp; Copy
            </en-button>
          </div>
        </div>
      </en-dialog>

      <!-- Dialog 3: Active LLM Confirmation Before Generating -->
      <en-dialog id="llm-active-confirm-dialog" label="AI Prompt Updates Still Active">
        <div class="dialog-body">
          <p class="muted-copy">
            AI-assisted updates are still in progress:
          </p>
          <ul style="margin:0;padding-inline-start:1.25rem;font-size:0.78rem;color:var(--en-color-text-muted);">
            ${this.llmConfirmReasons.map((reason) => html`<li>${reason}</li>`)}
          </ul>
          <div class="dialog-actions">
            <en-button
              size="small"
              variant="ghost"
              @click=${() => {
                this.pendingBatchGenerateIds = [];
                this.#closeDialog('llm-active-confirm-dialog');
              }}
            >
              Cancel &amp; Wait
            </en-button>
            <en-button
              size="small"
              variant="primary"
              @click=${() => {
                const ids = [...this.pendingBatchGenerateIds];
                this.pendingBatchGenerateIds = [];
                this.#closeDialog('llm-active-confirm-dialog');
                this.#bypassLlmConfirmOnce = true;
                void this.#requestGenerateArtboards(ids);
              }}
            >
              Generate Anyway
            </en-button>
          </div>
        </div>
      </en-dialog>

      <!-- Dialog 4: Add Artboard (Blank / From Artboard / From Prompt / From Image / Preset) -->
      <en-dialog id="add-artboard-dialog" label="Add Artboard">
        <div class="dialog-body">
          <div class="add-mode-tabs" role="group" aria-label="Create artboard from">
            ${(
              [
                { id: 'blank', label: 'Blank' },
                { id: 'artboard', label: 'From Artboard' },
                { id: 'prompt', label: 'From Prompt' },
                { id: 'image', label: 'From Image' },
                { id: 'preset', label: 'Starter Preset' },
              ] as const
            ).map(
              (m) => html`
                <en-button
                  size="small"
                  variant=${this.addArtboardMode === m.id ? 'primary' : 'secondary'}
                  aria-pressed=${this.addArtboardMode === m.id ? 'true' : 'false'}
                  data-add-mode=${m.id}
                  @click=${() => {
                    this.addArtboardMode = m.id;
                  }}
                >
                  ${m.label}
                </en-button>
              `,
            )}
          </div>

          <en-text-field
            id="add-artboard-title-input"
            size="small"
            label="Artboard Title"
            placeholder="e.g., Hero Poster Variant"
            .value=${this.addArtboardTitle}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this.addArtboardTitle = val;
              })}
          ></en-text-field>

          ${
            this.addArtboardMode === 'blank'
              ? html`
                <p class="muted-copy">
                  Starts a clean, empty artboard ready for your own description, elements, and style.
                </p>
              `
              : this.addArtboardMode === 'artboard'
                ? html`
                  <en-select
                    id="add-artboard-source-select"
                    label="Copy From Existing Artboard"
                    value=${this.addArtboardSourceId}
                    @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
                      if (e.detail?.proposed) this.addArtboardSourceId = e.detail.proposed;
                    }}
                  >
                    ${activeCanvas.artboards.map(
                      (ab) => html`<en-select-option value=${ab.id}>${ab.title}</en-select-option>`,
                    )}
                  </en-select>
                `
                : this.addArtboardMode === 'prompt'
                  ? html`
                    <en-textarea
                      id="add-artboard-prompt-input"
                      label="Scene or Concept Prompt"
                      rows="3"
                      placeholder="Describe what you want on this artboard (e.g., A retro Swiss ski poster with bold red typography)…"
                      .value=${this.addArtboardPromptText}
                      @en-input=${(e: Event) =>
                        observeLiveDraftInput(e, (val) => {
                          this.addArtboardPromptText = val;
                        })}
                    ></en-textarea>
                    <en-checkbox
                      id="add-artboard-ai-expand-check"
                      ?checked=${this.addArtboardUseAiExpand}
                      @en-change=${(e: CustomEvent<{ proposed?: boolean }>) => {
                        this.addArtboardUseAiExpand = Boolean(e.detail?.proposed);
                      }}
                    >
                      Expand into structured elements, boxes, and palette with AI
                    </en-checkbox>
                  `
                  : this.addArtboardMode === 'image'
                    ? html`
                      <label class="muted-copy" for="add-artboard-image-file">
                        Upload an image (its color palette will be extracted automatically):
                      </label>
                      <input
                        id="add-artboard-image-file"
                        type="file"
                        accept="image/*"
                        @change=${(e: Event) => void this.#handleAddArtboardImageFile(e)}
                      />
                      ${
                        snap.storedGenerations.length > 0
                          ? html`
                            <div class="btn-row">
                              ${snap.storedGenerations.slice(0, 4).map((g) => {
                                const imgSrc = g.imageDataUrl || g.introspection.imageUrl;
                                return html`
                                  <en-button
                                    size="small"
                                    variant=${this.addArtboardImageUrl === imgSrc ? 'primary' : 'ghost'}
                                    @click=${() =>
                                      void this.#selectGenerationForAddArtboard(
                                        imgSrc,
                                        g.provenance?.artboardTitle || g.introspection.imageId,
                                      )}
                                  >
                                    Use ${g.provenance?.artboardTitle || g.introspection.imageId.slice(0, 8)}
                                  </en-button>
                                `;
                              })}
                            </div>
                          `
                          : nothing
                      }
                      ${
                        this.addArtboardImageUrl
                          ? html`
                            <img
                              class="image-preview-thumb"
                              src=${this.addArtboardImageUrl}
                              alt="Selected source image preview"
                            />
                          `
                          : nothing
                      }
                      ${
                        this.addArtboardImageColors.length > 0
                          ? html`
                            <ideogram-color-strip
                              size="medium"
                              label="Extracted image colors"
                              .colors=${this.addArtboardImageColors}
                            ></ideogram-color-strip>
                          `
                          : nothing
                      }
                    `
                    : html`
                      <en-select
                        id="add-artboard-preset-select"
                        label="Starter Layout Preset"
                        value=${this.addArtboardPresetId}
                        @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
                          if (e.detail?.proposed) this.addArtboardPresetId = e.detail.proposed;
                        }}
                      >
                        ${IDEOGRAM_STARTER_PRESETS.map(
                          (preset) =>
                            html`<en-select-option value=${preset.id}>${preset.label}</en-select-option>`,
                        )}
                      </en-select>
                    `
          }

          <div class="dialog-actions">
            <en-button
              size="small"
              variant="ghost"
              @click=${() => this.#closeDialog('add-artboard-dialog')}
            >
              Cancel
            </en-button>
            <en-button
              id="confirm-add-artboard-btn"
              size="small"
              variant="primary"
              ?disabled=${this.addArtboardBusy}
              @click=${() => void this.#confirmAddArtboard()}
            >
              ${this.addArtboardBusy ? 'Expanding…' : 'Create Artboard'}
            </en-button>
          </div>
        </div>
      </en-dialog>

      <ideogram-harvest-drawer
        .open=${this.harvestDrawerOpen}
        .source=${this.harvestDrawerSource}
        @harvest-drawer-close=${() => {
          this.harvestDrawerOpen = false;
          this.harvestDrawerSource = null;
          if (this.#lastHarvestTrigger?.isConnected) {
            this.#lastHarvestTrigger.focus();
          }
        }}
      ></ideogram-harvest-drawer>

      <ideogram-seed-merge-dialog
        .open=${this.seedMergePhase !== 'idle'}
        .phase=${this.seedMergePhase}
        .pendingTarget=${this.#seedMergeController.pendingTarget}
        .preview=${this.seedMergePreview}
        .errorMessage=${this.seedMergeError}
        .stale=${this.#seedMergeController.isStale(snap.formRevision)}
        @seed-merge-accept=${() => this.#acceptSeedMerge()}
        @seed-merge-discard=${() => this.#discardSeedMerge()}
        @seed-merge-bbox-toggle=${(e: CustomEvent<{ include: boolean }>) => {
          this.#seedMergeController.setIncludeBboxSuggestions(e.detail.include);
          this.#syncSeedMergeState();
        }}
        @seed-merge-toggle-ref-image=${(e: CustomEvent<{ attach: boolean }>) => {
          this.#seedMergeController.setAttachReferenceImage(Boolean(e.detail?.attach));
          this.#syncSeedMergeState();
        }}
      ></ideogram-seed-merge-dialog>

      <en-dialog
        label="Choose target character or object"
        ?open=${this.charPickerOpen}
        @en-change=${(e: CustomEvent<{ proposed?: boolean }>) => {
          if (e.detail?.proposed === false) {
            this.charPickerOpen = false;
          }
        }}
      >
        <div style="display:flex;flex-direction:column;gap:0.75rem;min-width:min(24rem,80vw);">
          <p style="margin:0;font-size:0.84rem;">
            Choose which element should receive "${this.charPickerItem?.name ?? 'costume'}":
          </p>
          <en-select
            label="Target element"
            .value=${this.charPickerSelectedId}
            @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
              if (typeof e.detail?.proposed === 'string') {
                this.charPickerSelectedId = e.detail.proposed;
              }
            }}
          >
            ${this.charPickerCandidates.map(
              (c) => html`
                <en-select-option value=${c.element.id}>
                  ${c.isExplicitCharacter ? `Character · ${c.label}` : c.label}
                </en-select-option>
              `,
            )}
          </en-select>
        </div>
        <div slot="footer" style="display:flex;justify-content:flex-end;gap:0.5rem;">
          <en-button
            size="small"
            variant="secondary"
            @click=${() => {
              this.charPickerOpen = false;
            }}
          >
            Cancel
          </en-button>
          <en-button
            size="small"
            variant="primary"
            ?disabled=${!this.charPickerSelectedId || !this.charPickerItem}
            @click=${() => {
              const item = this.charPickerItem;
              const abId = this.charPickerArtboardId;
              const targetId = this.charPickerSelectedId;
              this.charPickerOpen = false;
              if (item && abId && targetId) {
                void this.#startSeedMerge(item, abId, targetId);
              }
            }}
          >
            Continue
          </en-button>
        </div>
      </en-dialog>

      ${
        this.statusToast
          ? html`<div class="status-toast" role="status">${this.statusToast}</div>`
          : nothing
      }

      <div class="sr-only" role="status" aria-live="polite">${snap.announcement}</div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-boards-app': IdeogramBoardsApp;
  }
}
