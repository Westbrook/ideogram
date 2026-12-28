/**
 * Standalone Elements & Generations Hub (`/elements` & `/generations`, `<ideogram-generations-app>`).
 * Unified visual and asset library across Form Studio (`/`), Canvas Studio (`/canvas`),
 * and Multi-Canvas Studio (`/boards`). Allows switching between:
 * - Generations
 * - Boards (Multi-Canvas artboards, with a carousel of each board's generations)
 * - Prompt Elements (`obj` & `text`)
 * - Colors (hex palettes)
 * - Styles (photo & art style presets)
 * - Backgrounds
 *
 * Computes full forward and reverse provenance back to every canvas, artboard, and generation,
 * presented in a consistent `<en-drawer placement="end">` across all six views. Whenever a listing's
 * provenance points at another listing (generation ⇄ board ⇄ asset), it renders an in-page backlink
 * (`?tab=&focus=` with History API support) so users can navigate back and forth.
 *
 * Strictly SSR-safe: no browser globals read during module load or initial render.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import './ideogram-expandable-image.js';
import {
  checkSnapshotFreshness,
  loadEntitiesForSnapshots,
  stageRefreshPromotedSnapshotFromHarvest,
} from '../harvest/harvest-snapshot-sync.js';
import {
  deriveBiRefNetCutoutForItem,
  resolveReferencePlateInfo,
  updatePaletteItemReferencePlate,
} from '../harvest/reference-plate-client.js';
import {
  computeAssetContentDedupeKey,
  computeAssetDedupeKey,
  ELEMENT_KIND_REGISTRY,
  ELEMENT_SUPER_GROUP_REGISTRY,
  extractAssetDescriptorText,
  type SharedPaletteKind,
} from '../schema/elements-registry.js';
import type { HarvestDrawerSource, HarvestEntity } from '../schema/harvest-types.js';
import type { OllamaServiceStatus } from '../server/ollama-client.js';
import type { CatalogAssetEntry as IndexCatalogAssetEntry } from '../state/elements-catalog-index.js';
import {
  type BoardContinuationMode,
  type BoardLocation,
  buildBoardHref,
  buildElementsEntityKey,
  buildElementsHref,
  buildGenerationOpenHref,
  collectBoardGenerations,
  type ElementsEntityRef,
  type ElementsSectionTab,
  findBoardHoldingGeneration,
  findBoardLocation,
  type GenerationOpenTargetId,
  listGenerationOpenTargets,
  parseElementsEntityKey,
  parseElementsRouteQuery,
  planArtboardFromGeneration,
  resolveGenerationSurface,
  summarizeBoardDraft,
} from '../state/generation-routing.js';
import { resolveHarvestCropObjectUrl } from '../state/harvest-storage.js';
import { summarizeElementLabel } from '../state/prompt-coherency.js';
import {
  findMutableSeedConsumers,
  findStaleSeedIds,
  type MutableSeedConsumer,
} from '../state/seed-propagation.js';
import {
  appendArtboardToBoardCanvasInStorage,
  deleteSharedPaletteItem,
  deleteStoredGenerationFromStorage,
  extractDraftColors,
  type IdeogramGenerationsInitialBootstrap,
  listMultiBoardCanvases,
  listSharedPaletteItems,
  listStoredGenerations,
  loadCanvasUiPreferences,
  type MultiBoardCanvasDocument,
  type SharedPaletteItem,
  type SharedPaletteOriginSurface,
  type StoredGenerationRecord,
  type StudioSurface,
  saveSharedPaletteItem,
  subscribeWorkspaceStorageChanges,
} from '../state/workspace-storage.js';
import {
  applyStudioAppearanceInBrowser,
  type StudioAppearancePreference,
} from '../theme/studio-theme.js';
import { observeLiveDraftInput } from './change-events.js';

export type { ElementsSectionTab };

type SurfaceFilter = 'all' | StudioSurface;
type SortOrder = 'newest' | 'oldest';

interface ReverseBoardUsage {
  readonly canvasId: string;
  readonly canvasName: string;
  readonly artboardId: string;
  readonly artboardTitle: string;
  readonly href: string;
}

interface ReverseGenerationUsage {
  readonly id: string;
  readonly title: string;
  readonly surface: StudioSurface;
  readonly href: string;
  readonly createdAt: string;
}

interface CatalogAssetEntry {
  readonly key: string;
  readonly item: SharedPaletteItem;
  readonly isSaved: boolean;
  readonly usedInBoards: readonly ReverseBoardUsage[];
  readonly usedInGenerations: readonly ReverseGenerationUsage[];
}

interface BoardCatalogEntry {
  readonly key: string;
  readonly canvas: MultiBoardCanvasDocument;
  readonly generations: readonly StoredGenerationRecord[];
  readonly fallbackImages: readonly { readonly title: string; readonly url: string }[];
  readonly assets: readonly CatalogAssetEntry[];
  readonly colors: readonly string[];
  readonly tags: readonly string[];
  readonly totalElements: number;
  readonly totalTextElements: number;
  readonly renderedArtboardsCount: number;
  readonly styleLabels: readonly string[];
}

type ProvenanceDrawerTarget =
  | { readonly kind: 'generation'; readonly record: StoredGenerationRecord }
  | { readonly kind: 'board'; readonly entry: BoardCatalogEntry }
  | { readonly kind: 'asset'; readonly entry: CatalogAssetEntry };

interface ContinuationRequest {
  readonly record: StoredGenerationRecord;
  readonly target: 'form' | 'canvas';
  readonly board: BoardLocation | null;
}

interface NewBoardRequest {
  readonly record: StoredGenerationRecord;
  readonly holdingBoard: BoardLocation | null;
}

const NEW_CANVAS_CHOICE = '__new_canvas__';

const ASSET_KIND_TAB: Readonly<Record<SharedPaletteItem['kind'], ElementsSectionTab>> = {
  element: ELEMENT_KIND_REGISTRY.element.superGroup,
  character: ELEMENT_KIND_REGISTRY.character.superGroup,
  costume: ELEMENT_KIND_REGISTRY.costume.superGroup,
  'color-palette': ELEMENT_KIND_REGISTRY['color-palette'].superGroup,
  style: ELEMENT_KIND_REGISTRY.style.superGroup,
  background: ELEMENT_KIND_REGISTRY.background.superGroup,
  location: ELEMENT_KIND_REGISTRY.location.superGroup,
  time_of_day: ELEMENT_KIND_REGISTRY.time_of_day.superGroup,
  season: ELEMENT_KIND_REGISTRY.season.superGroup,
  composition: ELEMENT_KIND_REGISTRY.composition.superGroup,
};

const ASSET_KIND_LABEL: Readonly<Record<SharedPaletteItem['kind'], string>> = {
  element: ELEMENT_KIND_REGISTRY.element.label,
  character: ELEMENT_KIND_REGISTRY.character.label,
  costume: ELEMENT_KIND_REGISTRY.costume.label,
  'color-palette': ELEMENT_KIND_REGISTRY['color-palette'].label,
  style: ELEMENT_KIND_REGISTRY.style.label,
  background: ELEMENT_KIND_REGISTRY.background.label,
  location: ELEMENT_KIND_REGISTRY.location.label,
  time_of_day: ELEMENT_KIND_REGISTRY.time_of_day.label,
  season: ELEMENT_KIND_REGISTRY.season.label,
  composition: ELEMENT_KIND_REGISTRY.composition.label,
};

export class IdeogramGenerationsApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    activeSection: { state: true },
    kindFilter: { state: true },
    records: { state: true },
    paletteItems: { state: true },
    canvases: { state: true },
    surfaceFilter: { state: true },
    searchQuery: { state: true },
    sortOrder: { state: true },
    appearance: { state: true },
    hydrated: { state: true },
    drawerTarget: { state: true },
    announcement: { state: true },
    focusedEntityKey: { state: true },
    continuationRequest: { state: true },
    newBoardRequest: { state: true },
    newBoardCanvasChoice: { state: true },
    newBoardCanvasName: { state: true },
    harvestDrawerOpen: { state: true },
    harvestDrawerSource: { state: true },
    ollamaStatus: { state: true },
    staleSeedIds: { state: true },
    entityMap: { state: true },
    refreshingAssetId: { state: true },
    editingSeed: { state: true },
    editName: { state: true },
    editDescriptor: { state: true },
    editPaletteText: { state: true },
    editError: { state: true },
    editSaving: { state: true },
    refPlateBusy: { state: true },
    refPlateStatus: { state: true },
    propOpen: { state: true },
    propPrevSeed: { state: true },
    propNextSeed: { state: true },
    propConsumers: { state: true },
  };

  declare bootstrap?: IdeogramGenerationsInitialBootstrap;
  declare activeSection: ElementsSectionTab;
  declare kindFilter: SharedPaletteKind | null;
  declare records: readonly StoredGenerationRecord[];
  declare paletteItems: readonly SharedPaletteItem[];
  declare canvases: readonly MultiBoardCanvasDocument[];
  declare surfaceFilter: SurfaceFilter;
  declare searchQuery: string;
  declare sortOrder: SortOrder;
  declare appearance: StudioAppearancePreference;
  declare hydrated: boolean;
  declare drawerTarget: ProvenanceDrawerTarget | null;
  declare announcement: string;
  declare focusedEntityKey: string | null;
  declare continuationRequest: ContinuationRequest | null;
  declare newBoardRequest: NewBoardRequest | null;
  declare newBoardCanvasChoice: string;
  declare newBoardCanvasName: string;
  declare harvestDrawerOpen: boolean;
  declare harvestDrawerSource: HarvestDrawerSource | null;
  declare ollamaStatus: OllamaServiceStatus | null;
  declare staleSeedIds: ReadonlySet<string>;
  declare entityMap: ReadonlyMap<string, HarvestEntity>;
  declare refreshingAssetId: string | null;
  declare editingSeed: SharedPaletteItem | null;
  declare editName: string;
  declare editDescriptor: string;
  declare editPaletteText: string;
  declare editError: string;
  declare editSaving: boolean;
  declare refPlateBusy: boolean;
  declare refPlateStatus: string | null;
  declare propOpen: boolean;
  declare propPrevSeed: SharedPaletteItem | null;
  declare propNextSeed: SharedPaletteItem | null;
  declare propConsumers: readonly MutableSeedConsumer[];

  #lastHarvestTrigger: HTMLElement | null = null;
  #ollamaPollTimer: ReturnType<typeof setInterval> | null = null;

  #unsubscribeStorage: (() => void) | null = null;
  #focusClearTimer: ReturnType<typeof setTimeout> | undefined;
  #initialFocusApplied = false;

  constructor() {
    super();
    this.activeSection = 'generations';
    this.kindFilter = null;
    this.records = [];
    this.paletteItems = [];
    this.canvases = [];
    this.surfaceFilter = 'all';
    this.searchQuery = '';
    this.sortOrder = 'newest';
    this.appearance = 'auto';
    this.hydrated = false;
    this.drawerTarget = null;
    this.announcement = '';
    this.focusedEntityKey = null;
    this.continuationRequest = null;
    this.newBoardRequest = null;
    this.newBoardCanvasChoice = NEW_CANVAS_CHOICE;
    this.newBoardCanvasName = '';
    this.harvestDrawerOpen = false;
    this.harvestDrawerSource = null;
    this.ollamaStatus = null;
    this.staleSeedIds = new Set();
    this.entityMap = new Map();
    this.refreshingAssetId = null;
    this.editingSeed = null;
    this.editName = '';
    this.editDescriptor = '';
    this.editPaletteText = '';
    this.editError = '';
    this.editSaving = false;
    this.refPlateBusy = false;
    this.refPlateStatus = null;
    this.propOpen = false;
    this.propPrevSeed = null;
    this.propNextSeed = null;
    this.propConsumers = [];
  }

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      min-block-size: 100dvh;
      background: var(--en-color-canvas);
      color: var(--en-color-text);
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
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

    .page-shell {
      width: min(1440px, 100%);
      margin-inline: auto;
      padding: 1.25rem 1.25rem 2.5rem;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 1rem;
      flex: 1 1 auto;
    }

    .hero-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 0.75rem 1.25rem;
    }

    .hero-title-group {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }

    h1 {
      margin: 0;
      font-size: 1.25rem;
      font-weight: 700;
      letter-spacing: -0.015em;
      color: var(--en-color-text);
    }

    .hero-subtitle {
      margin: 0;
      font-size: 0.8125rem;
      color: var(--en-color-text-muted);
    }

    .section-tabs {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
      padding-block-end: 0.25rem;
      border-block-end: 1px solid var(--en-color-line);
    }

    .filter-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.75rem 0.875rem;
      border: 1px solid var(--en-color-line);
      border-radius: var(--en-radius-container, 0.4375rem);
      background: var(--en-color-surface);
    }

    .filter-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
      align-items: center;
    }

    .filter-inputs {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 0.6rem;
      flex: 1 1 20rem;
      justify-content: flex-end;
    }

    .search-field {
      flex: 1 1 16rem;
      max-inline-size: 24rem;
    }

    .gallery-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 21rem), 1fr));
      gap: 1rem;
      /* Items sharing a row stretch to the tallest item in that row (rows may differ). */
      align-items: stretch;
    }

    /*
     * Row-height equalization: the variable free space of a stretched card is absorbed directly
     * below .asset-desc when present, otherwise directly below .gen-title-row.
     */
    :is(.gen-body, .asset-card) > .flex-anchor {
      margin-block-end: auto;
    }

    [data-entity-key] {
      scroll-margin-block: 4.5rem;
    }

    [data-entity-key]:focus {
      outline: none;
    }

    [data-entity-key][data-focused='true'] {
      border-color: var(--en-color-action);
      box-shadow:
        0 0 0 2px color-mix(in srgb, var(--en-color-action) 45%, transparent),
        0 6px 20px color-mix(in srgb, #000 10%, transparent);
    }

    .asset-card {
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
      padding: 0.85rem;
      border: 1px solid var(--en-color-line);
      border-radius: var(--en-radius-container, 0.4375rem);
      background: var(--en-color-surface-raised);
      transition: border-color 140ms ease, box-shadow 140ms ease;
    }

    .asset-card:hover {
      border-color: var(--en-color-boundary);
      box-shadow: 0 6px 20px color-mix(in srgb, #000 10%, transparent);
    }

    .asset-desc {
      margin: 0;
      font-size: 0.8rem;
      line-height: 1.45;
      color: var(--en-color-text-muted);
    }

    .asset-quote {
      margin: 0;
      padding: 0.3rem 0.5rem;
      border-radius: var(--en-radius-choice, 0.25rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-family: var(--en-font-code-family, ui-monospace, monospace);
      font-size: 0.74rem;
      color: var(--en-color-text);
    }

    .drawer-body {
      display: flex;
      flex-direction: column;
      gap: 0.9rem;
      padding: 0.25rem 0 1.25rem;
    }

    .drawer-preview-img {
      inline-size: 100%;
      max-block-size: 240px;
      object-fit: contain;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
    }

    .reverse-usage-list {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }

    .reverse-usage-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.4rem 0.55rem;
      border: 1px solid var(--en-color-line);
      border-radius: var(--en-radius-control, 0.3125rem);
      background: var(--en-color-surface-subtle);
      font-size: 0.76rem;
    }

    .gen-card {
      display: flex;
      flex-direction: column;
      border: 1px solid var(--en-color-line);
      border-radius: var(--en-radius-container, 0.4375rem);
      background: var(--en-color-surface-raised);
      overflow: hidden;
      transition: border-color 140ms ease, box-shadow 140ms ease;
    }

    .gen-card:hover {
      border-color: var(--en-color-boundary);
      box-shadow: 0 6px 20px color-mix(in srgb, #000 10%, transparent);
    }

    .gen-media {
      position: relative;
      aspect-ratio: 4 / 3;
      background: var(--en-color-surface-subtle);
      border-block-end: 1px solid var(--en-color-line);
      overflow: hidden;
      display: grid;
      place-items: center;
    }

    .gen-media img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      display: block;
    }

    .gen-media-fallback {
      padding: 1rem;
      text-align: center;
      font-size: 0.75rem;
      color: var(--en-color-text-muted);
    }

    .gen-body {
      flex: 1 1 auto;
      padding: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
    }

    .gen-body .asset-desc {
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .gen-media en-carousel {
      /* Pin to the 4:3 media box; otherwise the carousel grows to its slides' height and
         the overlaid controls are clipped by .gen-media's overflow. */
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      /* Lengths need units: en-carousel subtracts the gap from 100% inside calc(). */
      --en-carousel-gap: 0px;
      --en-carousel-radius: 0px;
      --en-carousel-border-color: transparent;
      --en-carousel-background: var(--en-color-surface-subtle);
    }

    .gen-media en-carousel::part(base) {
      position: relative;
      block-size: 100%;
      gap: 0;
    }

    .gen-media en-carousel::part(viewport) {
      block-size: 100%;
      padding: 0;
      scroll-padding-inline: 0;
    }

    .gen-media en-carousel::part(controls) {
      position: absolute;
      inset-inline: 0;
      inset-block-end: 0.45rem;
      inline-size: max-content;
      margin-inline: auto;
      gap: 0.25rem;
      padding: 0.15rem 0.3rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--en-color-surface) 88%, transparent);
      border: 1px solid var(--en-color-line);
      font-size: 0.72rem;
    }

    .gen-media en-carousel-slide {
      block-size: 100%;
    }

    .gen-media en-carousel-slide::part(base) {
      block-size: 100%;
      border: 0;
    }

    .slide-link {
      display: block;
      inline-size: 100%;
      block-size: 100%;
    }

    .slide-link:focus-visible {
      outline: 2px solid var(--en-color-focus, Highlight);
      outline-offset: -3px;
    }

    .board-facts {
      display: grid;
      grid-template-columns: max-content minmax(0, 1fr);
      gap: 0.2rem 0.65rem;
      margin: 0;
      font-size: 0.75rem;
      line-height: 1.35;
    }

    .board-facts dt {
      color: var(--en-color-text-muted);
      font-weight: 600;
    }

    .board-facts dd {
      margin: 0;
      min-inline-size: 0;
      color: var(--en-color-text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }

    .tag-list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem;
    }

    .dialog-body {
      display: flex;
      flex-direction: column;
      gap: 0.8rem;
      font-size: 0.8125rem;
      line-height: 1.45;
    }

    .dialog-body p {
      margin: 0;
      color: var(--en-color-text-muted);
    }

    .choice-list {
      display: grid;
      gap: 0.5rem;
    }

    .choice-card {
      display: grid;
      gap: 0.35rem;
      padding: 0.65rem 0.75rem;
      border: 1px solid var(--en-color-line);
      border-radius: var(--en-radius-control, 0.3125rem);
      background: var(--en-color-surface-subtle);
    }

    .choice-card p {
      font-size: 0.76rem;
    }

    .dialog-actions {
      display: flex;
      justify-content: flex-end;
      gap: 0.4rem;
    }

    .gen-title-row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .gen-title {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 650;
      line-height: 1.35;
      color: var(--en-color-text);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .gen-summary-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem 0.65rem;
      font-size: 0.75rem;
      color: var(--en-color-text-muted);
      font-variant-numeric: tabular-nums;
    }

    .gen-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
    }

    .gen-actions .provenance-link {
      display: inline-flex;
      align-items: center;
      padding: 0.25rem 0.5rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      border: 1px solid color-mix(in srgb, var(--en-color-action) 30%, transparent);
      background: color-mix(in srgb, var(--en-color-action) 10%, transparent);
      font-size: 0.75rem;
      line-height: 1.3;
    }

    .metadata-panel {
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
      padding-block: 0.25rem;
    }

    .meta-section {
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
    }

    .meta-label {
      font-size: 0.7rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--en-color-text-muted);
    }

    .meta-value {
      font-size: 0.78rem;
      color: var(--en-color-text);
      line-height: 1.4;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.35rem;
    }

    .provenance-link {
      color: var(--en-color-action-text, var(--en-color-action));
      font-weight: 600;
      text-decoration: none;
    }

    .provenance-link:hover {
      text-decoration: underline;
    }

    .swatch-list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
    }

    .swatch-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      padding: 0.14rem 0.42rem 0.14rem 0.22rem;
      border-radius: 999px;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-family: var(--en-font-code-family, ui-monospace, monospace);
      font-size: 0.7rem;
      color: var(--en-color-text);
    }

    .swatch-pill[data-from-palette='true'] {
      border-color: var(--en-color-action);
    }

    .swatch-dot {
      inline-size: 0.72rem;
      block-size: 0.72rem;
      border-radius: 999px;
      border: 1px solid color-mix(in srgb, var(--en-color-text) 20%, transparent);
    }

    .palette-ref-list {
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
    }

    .palette-ref-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      padding: 0.28rem 0.45rem;
      border-radius: var(--en-radius-choice, 0.25rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-size: 0.75rem;
    }

    .json-preview {
      margin: 0;
      max-block-size: 11rem;
      overflow: auto;
      padding: 0.5rem;
      border-radius: var(--en-radius-choice, 0.25rem);
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-family: var(--en-font-code-family, ui-monospace, monospace);
      font-size: 0.69rem;
      line-height: 1.4;
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--en-color-text);
    }

    .empty-state {
      padding: 3rem 1.5rem;
      border: 1px dashed var(--en-color-boundary);
      border-radius: var(--en-radius-container, 0.4375rem);
      background: var(--en-color-surface);
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.75rem;
    }

    .empty-state h2 {
      margin: 0;
      font-size: 1rem;
      color: var(--en-color-text);
    }

    .empty-state p {
      margin: 0;
      max-inline-size: 32rem;
      font-size: 0.8125rem;
      color: var(--en-color-text-muted);
      line-height: 1.5;
    }

    .empty-links {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      justify-content: center;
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
    if (changed.has('bootstrap') && this.bootstrap) {
      if (this.bootstrap.ollamaStatus && !this.ollamaStatus) {
        this.ollamaStatus = this.bootstrap.ollamaStatus;
      }
      if (this.bootstrap.initialSurface) {
        this.surfaceFilter = this.bootstrap.initialSurface;
      }
      if (this.bootstrap.initialQuery) {
        this.searchQuery = this.bootstrap.initialQuery;
      }
      if (this.bootstrap.initialSection || this.bootstrap.initialKind) {
        const params = new URLSearchParams();
        if (this.bootstrap.initialSection) params.set('tab', this.bootstrap.initialSection);
        if (this.bootstrap.initialKind) params.set('kind', this.bootstrap.initialKind);
        const parsed = parseElementsRouteQuery(params);
        this.activeSection = parsed.section;
        this.kindFilter = parsed.kind;
      }
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== 'undefined') {
      window.addEventListener('popstate', this.#onPopState);
      document.addEventListener('visibilitychange', this.#onVisibilityChange);
      this.#startOllamaPolling();
      this.#unsubscribeStorage = subscribeWorkspaceStorageChanges((topic) => {
        if (
          topic === 'generations' ||
          topic === 'palette' ||
          topic === 'boards' ||
          topic === 'session'
        ) {
          void this.#loadAllData();
        }
      });
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (typeof window !== 'undefined') {
      window.removeEventListener('popstate', this.#onPopState);
      document.removeEventListener('visibilitychange', this.#onVisibilityChange);
    }
    this.#stopOllamaPolling();
    if (this.#focusClearTimer) clearTimeout(this.#focusClearTimer);
    this.#unsubscribeStorage?.();
    this.#unsubscribeStorage = null;
    for (const url of this.#harvestCropUrls.values()) {
      if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    }
    this.#harvestCropUrls.clear();
  }

  readonly #onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void this.#pollOllamaStatus();
    }
  };

  #startOllamaPolling(): void {
    if (typeof window === 'undefined' || this.#ollamaPollTimer) return;
    void this.#pollOllamaStatus();
    this.#ollamaPollTimer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void this.#pollOllamaStatus();
      }
    }, 30_000);
  }

  #stopOllamaPolling(): void {
    if (this.#ollamaPollTimer) {
      clearInterval(this.#ollamaPollTimer);
      this.#ollamaPollTimer = null;
    }
  }

  async #pollOllamaStatus(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    try {
      const res = await fetch('/api/ollama/status', { headers: { Accept: 'application/json' } });
      if (res.ok) {
        this.ollamaStatus = (await res.json()) as OllamaServiceStatus;
      }
    } catch {
      // Non-fatal
    }
  }

  #harvestCropUrls = new Map<string, string | null>();
  #harvestCropPending = new Set<string>();

  #getHarvestCropUrl(item: SharedPaletteItem): string | null {
    if (item.kind !== 'element' || !item.cropRecipe) return null;
    const key = `${item.id}:${item.cropRecipe.sourceContentHash}:${item.cropRecipe.bbox.join(',')}`;
    if (this.#harvestCropUrls.has(key)) {
      return this.#harvestCropUrls.get(key) ?? null;
    }
    if (!this.#harvestCropPending.has(key)) {
      this.#harvestCropPending.add(key);
      void resolveHarvestCropObjectUrl(item.cropRecipe)
        .then((url) => {
          this.#harvestCropUrls.set(key, url);
          this.requestUpdate();
        })
        .catch(() => {
          this.#harvestCropUrls.set(key, null);
        })
        .finally(() => {
          this.#harvestCropPending.delete(key);
        });
    }
    return null;
  }

  /** Browser Back/Forward between backlinked listings re-applies `?tab=&kind=&focus=` without pushing. */
  readonly #onPopState = (): void => {
    const params = new URLSearchParams(window.location.search);
    const ref = parseElementsEntityKey(params.get('focus'));
    if (ref) {
      void this.#navigateToEntity(ref, { push: false });
    } else {
      const parsed = parseElementsRouteQuery(params);
      this.activeSection = parsed.section;
      this.kindFilter = parsed.kind;
    }
  };

  protected override firstUpdated(): void {
    void this.#hydrateClientState();
  }

  async #hydrateClientState(): Promise<void> {
    if (typeof window === 'undefined') return;
    const prefs = loadCanvasUiPreferences();
    this.appearance = prefs.appearance;
    applyStudioAppearanceInBrowser(prefs.appearance);
    await this.updateComplete;
    await this.#loadAllData();
    this.hydrated = true;
    if (!this.#initialFocusApplied) {
      this.#initialFocusApplied = true;
      const ref = parseElementsEntityKey(this.bootstrap?.initialFocus);
      if (ref) void this.#navigateToEntity(ref, { push: false });
    }
  }

  async #loadAllData(): Promise<void> {
    const [records, paletteItems, canvases] = await Promise.all([
      listStoredGenerations(),
      listSharedPaletteItems(),
      listMultiBoardCanvases(),
    ]);
    this.records = records;
    this.paletteItems = paletteItems;
    this.canvases = canvases;
    const [staleSeedIds, entityMap] = await Promise.all([
      findStaleSeedIds(),
      loadEntitiesForSnapshots(paletteItems),
    ]);
    this.staleSeedIds = staleSeedIds;
    this.entityMap = entityMap;
  }

  #surfaceLabel(surface: SharedPaletteOriginSurface): string {
    if (surface === 'form') return 'Form Studio';
    if (surface === 'canvas') return 'Canvas Studio';
    if (surface === 'harvest') return 'Harvest';
    return 'Multi-Canvas';
  }

  #surfaceBadgeVariant(surface: StudioSurface): 'neutral' | 'accent' | 'success' {
    if (surface === 'boards') return 'accent';
    if (surface === 'canvas') return 'success';
    return 'neutral';
  }

  #buildOriginHref(record: StoredGenerationRecord): string {
    const surface = record.provenance?.surface ?? record.sourceSurface;
    if (surface === 'boards') {
      const params = new URLSearchParams();
      if (record.provenance?.canvasId) params.set('canvasId', record.provenance.canvasId);
      if (record.provenance?.artboardId) params.set('artboardId', record.provenance.artboardId);
      const qs = params.toString();
      return qs ? `/boards?${qs}` : '/boards';
    }
    if (surface === 'canvas') {
      return `/canvas?generationId=${encodeURIComponent(record.id)}`;
    }
    return `/?generationId=${encodeURIComponent(record.id)}`;
  }

  #recordTitle(record: StoredGenerationRecord): string {
    if (record.provenance?.artboardTitle) return record.provenance.artboardTitle;
    const desc = record.draftAtSubmission.caption.highLevelDescription.trim();
    if (!desc) return `Generation ${record.id.slice(0, 8)}`;
    return desc.length > 76 ? `${desc.slice(0, 75)}…` : desc;
  }

  #openProvenanceDrawer(target: ProvenanceDrawerTarget): void {
    this.drawerTarget = target;
    void this.updateComplete.then(() => {
      const drawer = this.renderRoot.querySelector<HTMLElement & { open?: boolean }>(
        '#element-provenance-drawer',
      );
      if (drawer) drawer.open = true;
    });
  }

  #closeProvenanceDrawer(): void {
    const drawer = this.renderRoot.querySelector<HTMLElement & { open?: boolean }>(
      '#element-provenance-drawer',
    );
    if (drawer) drawer.open = false;
  }

  // ---- In-page backlink navigation (generation ⇄ board ⇄ asset) ----

  #tabForEntity(ref: ElementsEntityRef): ElementsSectionTab | null {
    if (ref.kind === 'generation') return 'generations';
    if (ref.kind === 'board') return 'boards';
    const catalog = this.#buildCatalogAssets();
    const all = [...catalog.subjects, ...catalog.scene, ...catalog.look];
    const entry = all.find((e) => e.item.id === ref.id);
    return entry ? ASSET_KIND_TAB[entry.item.kind] : null;
  }

  #drawerTargetForEntity(ref: ElementsEntityRef): ProvenanceDrawerTarget | null {
    if (ref.kind === 'generation') {
      const record = this.records.find((r) => r.id === ref.id);
      return record ? { kind: 'generation', record } : null;
    }
    if (ref.kind === 'board') {
      const entry = this.#buildBoardCatalog().find((b) => b.canvas.id === ref.canvasId);
      return entry ? { kind: 'board', entry } : null;
    }
    const catalog = this.#buildCatalogAssets();
    const all = [...catalog.subjects, ...catalog.scene, ...catalog.look];
    const entry = all.find((e) => e.item.id === ref.id);
    return entry ? { kind: 'asset', entry } : null;
  }

  async #navigateToEntity(
    ref: ElementsEntityRef,
    options: { readonly push: boolean },
  ): Promise<void> {
    const tab = this.#tabForEntity(ref);
    if (!tab) {
      this.announcement = 'That linked item is no longer available.';
      return;
    }
    const key = buildElementsEntityKey(ref);
    if (options.push && typeof window !== 'undefined') {
      window.history.pushState({ focus: key }, '', buildElementsHref(tab, ref));
    }
    this.activeSection = tab;
    // Backlinks must always land on a visible card, so clear filters that would hide it.
    this.kindFilter = null;
    this.searchQuery = '';
    this.surfaceFilter = 'all';
    await this.updateComplete;
    const card = this.renderRoot.querySelector<HTMLElement>(
      `[data-entity-key="${CSS.escape(key)}"]`,
    );
    if (!card) return;
    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
    card.focus({ preventScroll: true });
    this.focusedEntityKey = key;
    if (this.#focusClearTimer) clearTimeout(this.#focusClearTimer);
    this.#focusClearTimer = setTimeout(() => {
      this.focusedEntityKey = null;
    }, 2400);
    // Keep an open drawer in step with navigation so users can hop between related listings.
    if (this.drawerTarget) {
      const next = this.#drawerTargetForEntity(ref);
      if (next) this.drawerTarget = next;
    }
    this.announcement = `Showing ${card.getAttribute('aria-label') ?? 'linked item'}.`;
  }

  #renderEntityLink(
    ref: ElementsEntityRef,
    label: string | TemplateResult,
    accessibleName?: string,
    className = 'provenance-link',
  ): TemplateResult {
    const tab = ref.kind === 'generation' ? 'generations' : ref.kind === 'board' ? 'boards' : null;
    const href = buildElementsHref(tab ?? this.#tabForEntity(ref) ?? 'subjects', ref);
    return html`
      <a
        class=${className}
        href=${href}
        aria-label=${accessibleName ?? nothing}
        data-entity-link=${buildElementsEntityKey(ref)}
        @click=${(event: MouseEvent) => {
          if (
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey ||
            event.button !== 0
          )
            return;
          event.preventDefault();
          void this.#navigateToEntity(ref, { push: true });
        }}
      >${label}</a>
    `;
  }

  #boardRef(location: {
    readonly canvas: { id: string };
    readonly artboard?: { id: string };
  }): ElementsEntityRef {
    return { kind: 'board', canvasId: location.canvas.id };
  }

  #buildBoardCatalog(assetEntries?: readonly CatalogAssetEntry[]): readonly BoardCatalogEntry[] {
    const assets =
      assetEntries ??
      (() => {
        const c = this.#buildCatalogAssets();
        return [...c.subjects, ...c.scene, ...c.look];
      })();
    const entries: BoardCatalogEntry[] = [];
    for (const canvas of this.canvases) {
      const genById = new Map<string, StoredGenerationRecord>();
      const fallbackImages: { readonly title: string; readonly url: string }[] = [];
      const colorSet = new Set<string>();
      const tagSet = new Set<string>();
      const styleSet = new Set<string>();
      let totalElements = 0;
      let totalTextElements = 0;
      let renderedArtboardsCount = 0;

      for (const artboard of canvas.artboards) {
        const abGens = collectBoardGenerations(canvas.id, artboard, this.records);
        for (const g of abGens) {
          genById.set(g.id, g);
        }
        if (abGens.length > 0 || artboard.latestImageUrl) {
          renderedArtboardsCount += 1;
        }
        if (abGens.length === 0 && artboard.latestImageUrl) {
          fallbackImages.push({ title: artboard.title, url: artboard.latestImageUrl });
        }
        const summary = summarizeBoardDraft(artboard.draft);
        totalElements += summary.elementCount;
        totalTextElements += summary.textElementCount;
        styleSet.add(artboard.draft.caption.styleBranch === 'photo' ? 'Photo' : 'Art style');
        for (const color of extractDraftColors(artboard.draft)) {
          colorSet.add(color);
        }
        for (const tag of artboard.tags) {
          if (tag.trim()) tagSet.add(tag.trim());
        }
      }

      for (const rec of this.records) {
        if (rec.provenance?.canvasId === canvas.id) {
          genById.set(rec.id, rec);
        }
      }

      const generations = [...genById.values()].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      );

      entries.push({
        key: buildElementsEntityKey({ kind: 'board', canvasId: canvas.id }),
        canvas,
        generations,
        fallbackImages,
        assets: assets.filter((a) => a.usedInBoards.some((u) => u.canvasId === canvas.id)),
        colors: [...colorSet],
        tags: [...tagSet],
        totalElements,
        totalTextElements,
        renderedArtboardsCount,
        styleLabels: [...styleSet],
      });
    }
    return entries;
  }

  #filterBoards(entries: readonly BoardCatalogEntry[]): readonly BoardCatalogEntry[] {
    const q = this.searchQuery.trim().toLowerCase();
    const list = entries.filter(({ canvas, tags, colors }) => {
      if (!q) return true;
      return [
        canvas.name,
        canvas.description,
        ...tags,
        ...colors,
        ...canvas.artboards.flatMap((ab) => [ab.title, ab.draft.caption.highLevelDescription]),
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
    return [...list].sort((a, b) =>
      this.sortOrder === 'newest'
        ? b.canvas.updatedAt.localeCompare(a.canvas.updatedAt)
        : a.canvas.updatedAt.localeCompare(b.canvas.updatedAt),
    );
  }

  // ---- "Open in…" routing for a single generation ----

  async #handleOpenTarget(
    record: StoredGenerationRecord,
    targetId: GenerationOpenTargetId,
  ): Promise<void> {
    const target = listGenerationOpenTargets(record).find((t) => t.id === targetId);
    if (!target) return;
    if (target.id === 'new-board') {
      this.#openNewBoardDialog(record);
      return;
    }
    if (target.id !== 'origin-board' && target.requiresContinuationChoice) {
      this.continuationRequest = {
        record,
        target: target.id,
        board: findBoardLocation(
          this.canvases,
          record.provenance?.canvasId,
          record.provenance?.artboardId,
        ),
      };
      await this.updateComplete;
      this.#showDialog('open-continuation-dialog');
      return;
    }
    window.location.assign(buildGenerationOpenHref(record, target.id));
  }

  #confirmContinuation(mode: BoardContinuationMode): void {
    const request = this.continuationRequest;
    if (!request) return;
    this.#hideDialog('open-continuation-dialog');
    window.location.assign(buildGenerationOpenHref(request.record, request.target, mode));
  }

  #openNewBoardDialog(record: StoredGenerationRecord): void {
    const holdingBoard = findBoardHoldingGeneration(this.canvases, record);
    this.newBoardRequest = { record, holdingBoard };
    this.newBoardCanvasChoice = this.canvases[0]?.id ?? NEW_CANVAS_CHOICE;
    this.newBoardCanvasName = `${this.#recordTitle(record).slice(0, 32)} Canvas`;
    void this.updateComplete.then(() => this.#showDialog('open-new-board-dialog'));
  }

  async #confirmNewBoard(): Promise<void> {
    const request = this.newBoardRequest;
    if (!request) return;
    const targetCanvas =
      this.newBoardCanvasChoice === NEW_CANVAS_CHOICE
        ? null
        : (this.canvases.find((c) => c.id === this.newBoardCanvasChoice) ?? null);
    const plan = planArtboardFromGeneration(request.record, {
      existingArtboards: targetCanvas?.artboards ?? [],
      holdingBoard: request.holdingBoard,
    });
    const { canvas, artboard } = await appendArtboardToBoardCanvasInStorage({
      canvasId: targetCanvas?.id ?? null,
      newCanvasName: this.newBoardCanvasName,
      artboard: plan.artboard,
    });
    this.#hideDialog('open-new-board-dialog');
    window.location.assign(buildBoardHref(canvas.id, artboard.id));
  }

  #showDialog(id: string): void {
    const dialog = this.renderRoot.querySelector<
      HTMLElement & { show?: () => void; open?: boolean }
    >(`#${id}`);
    if (!dialog) return;
    if (typeof dialog.show === 'function') dialog.show();
    else dialog.open = true;
  }

  #hideDialog(id: string): void {
    const dialog = this.renderRoot.querySelector<
      HTMLElement & { hide?: () => void; open?: boolean }
    >(`#${id}`);
    if (!dialog) return;
    if (typeof dialog.hide === 'function') dialog.hide();
    else dialog.open = false;
  }

  #renderOpenInMenu(record: StoredGenerationRecord, idPrefix: string): TemplateResult {
    const triggerId = `${idPrefix}-open-in-${record.id}`;
    const targets = listGenerationOpenTargets(record);
    return html`
      <en-button
        id=${triggerId}
        size="small"
        variant="secondary"
        data-open-in-trigger=${record.id}
      >
        Open in…
        <en-icon slot="suffix" name="chevron-down" size="inherit"></en-icon>
      </en-button>
      <en-menu
        for=${triggerId}
        label=${`Open ${this.#recordTitle(record)} in`}
        data-open-in-menu=${record.id}
        @en-action=${(event: CustomEvent<{ action?: string }>) => {
          const action = event.detail?.action as GenerationOpenTargetId | undefined;
          const menu = event.currentTarget as HTMLElement & { updateComplete?: Promise<unknown> };
          if (!action || event.defaultPrevented) return;
          queueMicrotask(async () => {
            await menu.updateComplete;
            void this.#handleOpenTarget(record, action);
          });
        }}
      >
        ${targets.map(
          (target) => html`
            <en-menu-item action=${target.id} size="inherit" data-open-target=${target.id}>
              ${
                target.requiresContinuationChoice || target.id === 'new-board'
                  ? `${target.label}…`
                  : target.label
              }
            </en-menu-item>
          `,
        )}
      </en-menu>
    `;
  }

  #computeReverseUsage(item: SharedPaletteItem): {
    readonly usedInBoards: readonly ReverseBoardUsage[];
    readonly usedInGenerations: readonly ReverseGenerationUsage[];
  } {
    const boardsMap = new Map<string, ReverseBoardUsage>();
    const gensMap = new Map<string, ReverseGenerationUsage>();

    for (const canvas of this.canvases) {
      for (const ab of canvas.artboards) {
        let matched = ab.paletteItemIds.includes(item.id) || item.origin.artboardId === ab.id;
        if (!matched) {
          if (item.kind === 'element') {
            matched = ab.draft.caption.elements.some(
              (el) =>
                el.sourcePaletteItemId === item.id ||
                (item.element.desc.trim().length > 0 &&
                  el.type === item.element.type &&
                  el.desc.trim() === item.element.desc.trim()),
            );
          } else if (item.kind === 'color-palette') {
            const set = new Set(item.colors.map((c) => c.toUpperCase()));
            matched = ab.draft.caption.colorPalette.some((c) => set.has(c.toUpperCase()));
          } else if (item.kind === 'style') {
            matched =
              item.medium.trim().length > 0 &&
              ab.draft.caption.styleBranch === item.styleBranch &&
              ab.draft.caption.medium.trim() === item.medium.trim() &&
              ab.draft.caption.aesthetics.trim() === item.aesthetics.trim();
          } else if (item.kind === 'background') {
            matched =
              item.background.trim().length > 0 &&
              ab.draft.caption.background.trim() === item.background.trim();
          }
        }
        if (matched) {
          const key = `${canvas.id}:${ab.id}`;
          boardsMap.set(key, {
            canvasId: canvas.id,
            canvasName: canvas.name,
            artboardId: ab.id,
            artboardTitle: ab.title,
            href: `/boards?canvasId=${encodeURIComponent(canvas.id)}&artboardId=${encodeURIComponent(ab.id)}`,
          });
        }
      }
    }

    for (const rec of this.records) {
      const surface = rec.provenance?.surface ?? rec.sourceSurface;
      let matched = Boolean(rec.provenance?.paletteItemsUsed?.some((p) => p.id === item.id));
      if (!matched) {
        if (item.kind === 'element') {
          matched = rec.draftAtSubmission.caption.elements.some(
            (el) =>
              el.sourcePaletteItemId === item.id ||
              (item.element.desc.trim().length > 0 &&
                el.type === item.element.type &&
                el.desc.trim() === item.element.desc.trim()),
          );
        } else if (item.kind === 'color-palette') {
          const set = new Set(item.colors.map((c) => c.toUpperCase()));
          const recColors = rec.provenance?.colorsUsed ?? extractDraftColors(rec.draftAtSubmission);
          matched = recColors.some((c) => set.has(c.toUpperCase()));
        } else if (item.kind === 'style') {
          matched =
            item.medium.trim().length > 0 &&
            rec.draftAtSubmission.caption.styleBranch === item.styleBranch &&
            rec.draftAtSubmission.caption.medium.trim() === item.medium.trim();
        } else if (item.kind === 'background') {
          matched =
            item.background.trim().length > 0 &&
            rec.draftAtSubmission.caption.background.trim() === item.background.trim();
        }
      }
      if (matched) {
        gensMap.set(rec.id, {
          id: rec.id,
          title: this.#recordTitle(rec),
          surface,
          href: this.#buildOriginHref(rec),
          createdAt: rec.createdAt,
        });
      }
    }

    return {
      usedInBoards: Array.from(boardsMap.values()),
      usedInGenerations: Array.from(gensMap.values()),
    };
  }

  #buildCatalogAssets(): {
    readonly subjects: readonly CatalogAssetEntry[];
    readonly scene: readonly CatalogAssetEntry[];
    readonly look: readonly CatalogAssetEntry[];
  } {
    const byKey = new Map<
      string,
      { readonly item: SharedPaletteItem; readonly isSaved: boolean }
    >();

    for (const item of this.paletteItems) {
      byKey.set(`saved:${item.id}`, { item, isSaved: true });
    }

    // Merge live assets from all multi-board canvases so users see every element, color palette,
    // style, and background even before explicitly saving them to the shared library.
    const seenFingerprints = new Set<string>();
    for (const item of this.paletteItems) {
      if (item.kind === 'element') {
        seenFingerprints.add(`el:${item.element.type}:${item.element.desc.trim().toLowerCase()}`);
      } else if (item.kind === 'color-palette') {
        seenFingerprints.add(`col:${item.colors.map((c) => c.toUpperCase()).join(',')}`);
      } else if (item.kind === 'style') {
        seenFingerprints.add(
          `sty:${item.styleBranch}:${item.medium.trim().toLowerCase()}:${item.aesthetics.trim().toLowerCase()}`,
        );
      } else if (item.kind === 'background') {
        seenFingerprints.add(`bg:${item.background.trim().toLowerCase()}`);
      }
    }

    for (const canvas of this.canvases) {
      for (const ab of canvas.artboards) {
        const origin = {
          surface: 'boards' as const,
          canvasId: canvas.id,
          canvasName: canvas.name,
          artboardId: ab.id,
          artboardTitle: ab.title,
        };
        for (let idx = 0; idx < ab.draft.caption.elements.length; idx += 1) {
          const el = ab.draft.caption.elements[idx];
          if (!el || !el.desc.trim()) continue;
          const fp = `el:${el.type}:${el.desc.trim().toLowerCase()}`;
          if (seenFingerprints.has(fp)) continue;
          seenFingerprints.add(fp);
          const id = `live-el-${ab.id}-${el.id}`;
          byKey.set(id, {
            isSaved: false,
            item: {
              id,
              kind: 'element',
              name: summarizeElementLabel(el, idx),
              tags: [el.type, ab.title],
              canvasScopeId: canvas.id,
              origin,
              createdAt: ab.updatedAt,
              updatedAt: ab.updatedAt,
              useCount: 1,
              element: el,
            },
          });
        }

        if (ab.draft.caption.colorPalette.length > 0) {
          const fp = `col:${ab.draft.caption.colorPalette.map((c) => c.toUpperCase()).join(',')}`;
          if (!seenFingerprints.has(fp)) {
            seenFingerprints.add(fp);
            const id = `live-col-${ab.id}`;
            byKey.set(id, {
              isSaved: false,
              item: {
                id,
                kind: 'color-palette',
                name: `${ab.title} Colors`,
                tags: ['colors', ab.title],
                canvasScopeId: canvas.id,
                origin,
                createdAt: ab.updatedAt,
                updatedAt: ab.updatedAt,
                useCount: 1,
                colors: [...ab.draft.caption.colorPalette],
              },
            });
          }
        }

        if (ab.draft.caption.medium.trim() || ab.draft.caption.aesthetics.trim()) {
          const fp = `sty:${ab.draft.caption.styleBranch}:${ab.draft.caption.medium.trim().toLowerCase()}:${ab.draft.caption.aesthetics.trim().toLowerCase()}`;
          if (!seenFingerprints.has(fp)) {
            seenFingerprints.add(fp);
            const id = `live-sty-${ab.id}`;
            byKey.set(id, {
              isSaved: false,
              item: {
                id,
                kind: 'style',
                name: `${ab.title} Style`,
                tags: [ab.draft.caption.styleBranch, ab.title],
                canvasScopeId: canvas.id,
                origin,
                createdAt: ab.updatedAt,
                updatedAt: ab.updatedAt,
                useCount: 1,
                styleBranch: ab.draft.caption.styleBranch,
                aesthetics: ab.draft.caption.aesthetics,
                lighting: ab.draft.caption.lighting,
                photo: ab.draft.caption.photo,
                medium: ab.draft.caption.medium,
                artStyle: ab.draft.caption.artStyle,
                colorPalette: [...ab.draft.caption.colorPalette],
              },
            });
          }
        }

        if (ab.draft.caption.background.trim()) {
          const fp = `bg:${ab.draft.caption.background.trim().toLowerCase()}`;
          if (!seenFingerprints.has(fp)) {
            seenFingerprints.add(fp);
            const id = `live-bg-${ab.id}`;
            byKey.set(id, {
              isSaved: false,
              item: {
                id,
                kind: 'background',
                name: `${ab.title} Background`,
                tags: ['background', ab.title],
                canvasScopeId: canvas.id,
                origin,
                createdAt: ab.updatedAt,
                updatedAt: ab.updatedAt,
                useCount: 1,
                background: ab.draft.caption.background,
              },
            });
          }
        }
      }
    }

    const subjects: CatalogAssetEntry[] = [];
    const scene: CatalogAssetEntry[] = [];
    const look: CatalogAssetEntry[] = [];

    for (const [key, { item, isSaved }] of byKey.entries()) {
      const { usedInBoards, usedInGenerations } = this.#computeReverseUsage(item);
      const entry: CatalogAssetEntry = {
        key,
        item,
        isSaved,
        usedInBoards,
        usedInGenerations,
      };
      const tab = ASSET_KIND_TAB[item.kind];
      if (tab === 'subjects') subjects.push(entry);
      else if (tab === 'scene') scene.push(entry);
      else if (tab === 'look') look.push(entry);
    }

    return { subjects, scene, look };
  }

  #filterAssets(entries: readonly CatalogAssetEntry[]): readonly CatalogAssetEntry[] {
    const q = this.searchQuery.trim().toLowerCase();
    const list = entries.filter(({ item, usedInBoards }) => {
      if (!q) return true;
      const parts: string[] = [
        item.name,
        item.kind,
        ...item.tags,
        item.origin.canvasName ?? '',
        item.origin.artboardTitle ?? '',
        ...usedInBoards.map((u) => `${u.canvasName} ${u.artboardTitle}`),
      ];
      if (item.kind === 'element') {
        parts.push(item.element.desc, item.element.text, ...item.element.colorPalette);
      } else if (item.kind === 'color-palette') {
        parts.push(...item.colors);
      } else if (item.kind === 'style') {
        parts.push(
          item.medium,
          item.aesthetics,
          item.lighting,
          item.photo,
          item.artStyle,
          ...item.colorPalette,
        );
      } else if (item.kind === 'background') {
        parts.push(item.background);
      }
      return parts.join(' ').toLowerCase().includes(q);
    });

    return [...list].sort((a, b) =>
      this.sortOrder === 'newest'
        ? b.item.updatedAt.localeCompare(a.item.updatedAt)
        : a.item.updatedAt.localeCompare(b.item.updatedAt),
    );
  }

  #filteredRecords(): readonly StoredGenerationRecord[] {
    const q = this.searchQuery.trim().toLowerCase();
    const list = this.records.filter((rec) => {
      const surface = rec.provenance?.surface ?? rec.sourceSurface;
      if (this.surfaceFilter !== 'all' && surface !== this.surfaceFilter) return false;
      if (!q) return true;
      const colors = rec.provenance?.colorsUsed ?? extractDraftColors(rec.draftAtSubmission);
      const paletteNames = (rec.provenance?.paletteItemsUsed ?? []).map((p) => p.name);
      const haystack = [
        this.#recordTitle(rec),
        this.#surfaceLabel(surface),
        rec.provenance?.canvasName ?? '',
        rec.provenance?.artboardTitle ?? '',
        rec.draftAtSubmission.caption.highLevelDescription,
        rec.introspection.model,
        rec.introspection.operation,
        ...paletteNames,
        ...colors,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

    return [...list].sort((a, b) =>
      this.sortOrder === 'newest'
        ? b.createdAt.localeCompare(a.createdAt)
        : a.createdAt.localeCompare(b.createdAt),
    );
  }

  #downloadPromptJson(record: StoredGenerationRecord): void {
    const blob = new Blob([record.introspection.prettyPrompt], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${record.id}.prompt.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async #copyPromptJson(record: StoredGenerationRecord): Promise<void> {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(record.introspection.compactPrompt);
      this.announcement = 'Copied compact Ideogram JSON prompt to clipboard.';
    }
  }

  async #deleteGeneration(record: StoredGenerationRecord): Promise<void> {
    await deleteStoredGenerationFromStorage(record.id);
    if (this.drawerTarget?.kind === 'generation' && this.drawerTarget.record.id === record.id) {
      this.#closeProvenanceDrawer();
      this.drawerTarget = null;
    }
    await this.#loadAllData();
    this.announcement = `Removed generation "${this.#recordTitle(record)}".`;
  }

  async #deleteSavedAsset(item: SharedPaletteItem): Promise<void> {
    await deleteSharedPaletteItem(item.id);
    if (this.drawerTarget?.kind === 'asset' && this.drawerTarget.entry.item.id === item.id) {
      this.#closeProvenanceDrawer();
      this.drawerTarget = null;
    }
    await this.#loadAllData();
    this.announcement = `Removed "${item.name}" from Shared Palette.`;
  }

  #toIndexCatalogEntry(entry: CatalogAssetEntry): IndexCatalogAssetEntry {
    const desc = ELEMENT_KIND_REGISTRY[entry.item.kind];
    return {
      id: entry.item.id,
      kind: entry.item.kind,
      superGroup: desc.superGroup,
      item: entry.item,
      saved: entry.isSaved,
      dedupeKey: computeAssetDedupeKey(entry.item),
      contentDedupeKey: computeAssetContentDedupeKey(entry.item),
      boardUsages: entry.usedInBoards.map((u) => ({
        canvasId: u.canvasId,
        canvasName: u.canvasName,
        artboardId: u.artboardId,
        artboardTitle: u.artboardTitle,
      })),
      generationIds: entry.usedInGenerations.map((g) => g.id),
    };
  }

  #parseEditPalette(): string[] {
    return this.editPaletteText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter((s) => /^#[0-9a-fA-F]{6}$/.test(s))
      .map((s) => s.toUpperCase());
  }

  #openSeedEditor(item: SharedPaletteItem): void {
    this.editingSeed = item;
    this.editName = item.name;
    this.editDescriptor = extractAssetDescriptorText(item);
    const colors =
      item.kind === 'color-palette'
        ? item.colors
        : item.kind === 'style'
          ? item.colorPalette
          : item.kind === 'element' || item.kind === 'character' || item.kind === 'costume'
            ? item.element.colorPalette
            : item.kind === 'location'
              ? (item.palette ?? [])
              : [];
    this.editPaletteText = colors.join(', ');
    this.editError = '';
    this.editSaving = false;
  }

  #buildEditedSeed(base: SharedPaletteItem): SharedPaletteItem {
    const name = this.editName.trim() || base.name;
    const desc = this.editDescriptor.trim();
    const palette = this.#parseEditPalette();
    const now = new Date().toISOString();
    switch (base.kind) {
      case 'element':
      case 'character':
      case 'costume':
        return {
          ...base,
          name,
          updatedAt: now,
          ...(base.kind !== 'element' ? { descriptor: desc || base.descriptor } : {}),
          element: {
            ...base.element,
            desc: desc || base.element.desc,
            ...(palette.length > 0 ? { colorPalette: palette } : {}),
          },
        };
      case 'location':
        return {
          ...base,
          name,
          updatedAt: now,
          descriptor: desc || base.descriptor,
          ...(palette.length > 0 ? { palette } : {}),
        };
      case 'composition':
      case 'time_of_day':
      case 'season':
        return {
          ...base,
          name,
          updatedAt: now,
          descriptor: desc || base.descriptor,
        };
      case 'background':
        return {
          ...base,
          name,
          updatedAt: now,
          background: desc || base.background,
        };
      case 'color-palette':
        return {
          ...base,
          name,
          updatedAt: now,
          ...(palette.length > 0 ? { colors: palette } : {}),
        };
      case 'style':
        return {
          ...base,
          name,
          updatedAt: now,
          ...(desc ? { aesthetics: desc } : {}),
          ...(palette.length > 0 ? { colorPalette: palette } : {}),
        };
    }
  }

  #openPropagationDialog(
    prevSeed: SharedPaletteItem,
    nextSeed: SharedPaletteItem,
    consumers: readonly MutableSeedConsumer[],
  ): void {
    this.propPrevSeed = prevSeed;
    this.propNextSeed = nextSeed;
    this.propConsumers = consumers;
    this.propOpen = true;
  }

  #closePropagationDialog(): void {
    this.propOpen = false;
    this.propPrevSeed = null;
    this.propNextSeed = null;
    this.propConsumers = [];
  }

  async #saveSeedEditor(): Promise<void> {
    const base = this.editingSeed;
    if (!base || this.editSaving) return;
    if (!this.editName.trim()) {
      this.editError = 'Name is required.';
      return;
    }
    this.editSaving = true;
    this.editError = '';
    try {
      const nextItem = this.#buildEditedSeed(base);
      const consumers = await findMutableSeedConsumers(base.id, base.kind);
      this.editingSeed = null;
      if (consumers.length > 0) {
        this.#openPropagationDialog(base, nextItem, consumers);
      } else {
        await saveSharedPaletteItem(nextItem);
        await this.#loadAllData();
        this.announcement = `Saved changes to "${nextItem.name}".`;
      }
    } catch (err) {
      this.editError = err instanceof Error ? err.message : 'Unable to save seed.';
    } finally {
      this.editSaving = false;
    }
  }

  async #handleAssetRefresh(item: SharedPaletteItem): Promise<void> {
    if (this.refreshingAssetId) return;
    this.refreshingAssetId = item.id;
    try {
      const staged = await stageRefreshPromotedSnapshotFromHarvest(item);
      if (!staged.changed || !staged.nextItem) {
        this.announcement =
          staged.outcome.status === 'up_to_date'
            ? `"${item.name}" is already up to date.`
            : `Unable to refresh "${item.name}" (${staged.outcome.status}).`;
        return;
      }
      const consumers = await findMutableSeedConsumers(item.id, item.kind);
      if (consumers.length > 0) {
        this.#openPropagationDialog(staged.previousItem, staged.nextItem, consumers);
      } else {
        await saveSharedPaletteItem(staged.nextItem);
        await this.#loadAllData();
        this.announcement = `Refreshed "${staged.nextItem.name}" from Harvest.`;
      }
    } catch (err) {
      this.announcement = err instanceof Error ? err.message : 'Refresh failed.';
    } finally {
      this.refreshingAssetId = null;
    }
  }

  async #handleResumePropagation(item: SharedPaletteItem): Promise<void> {
    const allConsumers = await findMutableSeedConsumers(item.id, item.kind);
    const staleConsumers = allConsumers.filter((c) => c.ledgerEntry?.syncState === 'stale');
    if (staleConsumers.length === 0) {
      this.announcement = `No pending consumers remain for "${item.name}".`;
      return;
    }
    this.#openPropagationDialog(item, item, staleConsumers);
  }

  #renderSeedEditorDialog(): TemplateResult {
    const item = this.editingSeed;
    const showsPalette =
      item &&
      (item.kind === 'color-palette' ||
        item.kind === 'style' ||
        item.kind === 'element' ||
        item.kind === 'character' ||
        item.kind === 'costume' ||
        item.kind === 'location');
    return html`
      <en-dialog
        id="elements-seed-editor-dialog"
        label=${item ? `Edit ${item.name}` : 'Edit seed'}
        ?open=${Boolean(item)}
        @en-change=${(e: CustomEvent<{ proposed?: boolean }>) => {
          if (e.detail?.proposed === false) {
            this.editingSeed = null;
          }
        }}
      >
        ${
          item
            ? html`
                <div style="display:flex;flex-direction:column;gap:0.75rem;min-width:min(28rem,84vw);">
                  ${
                    this.editError
                      ? html`<en-alert variant="danger">${this.editError}</en-alert>`
                      : nothing
                  }
                  <en-text-field
                    size="small"
                    label="Name"
                    .value=${this.editName}
                    @en-input=${(e: Event) =>
                      observeLiveDraftInput(e, (val) => {
                        this.editName = val;
                      })}
                  ></en-text-field>
                  ${
                    item.kind !== 'color-palette'
                      ? html`
                          <en-textarea
                            label=${item.kind === 'style' ? 'Style summary' : 'Description'}
                            rows="4"
                            .value=${this.editDescriptor}
                            @en-input=${(e: Event) =>
                              observeLiveDraftInput(e, (val) => {
                                this.editDescriptor = val;
                              })}
                          ></en-textarea>
                        `
                      : nothing
                  }
                  ${
                    showsPalette
                      ? html`
                          <en-text-field
                            size="small"
                            label="Palette hex codes (comma-separated)"
                            placeholder="#1E293B, #D97706"
                            .value=${this.editPaletteText}
                            @en-input=${(e: Event) =>
                              observeLiveDraftInput(e, (val) => {
                                this.editPaletteText = val;
                              })}
                          ></en-text-field>
                        `
                      : nothing
                  }
                  ${(() => {
                    const plateInfo = resolveReferencePlateInfo(item);
                    if (!plateInfo) return nothing;
                    const modeLabel = !plateInfo.enabled
                      ? 'Off (Text-only)'
                      : plateInfo.mode === 'cutout'
                        ? 'BiRefNet Cutout (#808080)'
                        : 'Raw BBox Crop';
                    return html`
                      <div class="ref-plate-section" style="display:flex;flex-direction:column;gap:0.45rem;padding:0.65rem;border:1px solid var(--en-color-line);border-radius:var(--en-radius-control,6px);">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
                          <strong style="font-size:0.8rem;">Reference Plate (ReferenceMultiLatent)</strong>
                          <en-badge variant=${plateInfo.enabled ? 'accent' : 'neutral'} size="small">
                            ${modeLabel}
                          </en-badge>
                        </div>
                        <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
                          ${
                            item.kind === 'element'
                              ? html`
                                  <en-button
                                    size="small"
                                    variant="secondary"
                                    ?disabled=${this.refPlateBusy}
                                    @click=${async () => {
                                      this.refPlateBusy = true;
                                      this.refPlateStatus = null;
                                      try {
                                        const updated = await updatePaletteItemReferencePlate(
                                          item,
                                          plateInfo.enabled
                                            ? null
                                            : {
                                                mode: 'raw-bbox',
                                                updatedAt: new Date().toISOString(),
                                              },
                                        );
                                        this.editingSeed = updated;
                                        this.paletteItems = this.paletteItems.map((p) =>
                                          p.id === updated.id ? updated : p,
                                        );
                                        this.refPlateStatus = plateInfo.enabled
                                          ? 'Disabled reference plate (text-only).'
                                          : 'Enabled Raw BBox reference plate.';
                                      } finally {
                                        this.refPlateBusy = false;
                                      }
                                    }}
                                  >
                                    ${plateInfo.enabled ? 'Disable Ref Plate' : 'Enable Ref Plate (Raw BBox)'}
                                  </en-button>
                                `
                              : nothing
                          }
                          ${
                            plateInfo.enabled
                              ? html`
                                  <en-button
                                    size="small"
                                    variant="secondary"
                                    ?disabled=${this.refPlateBusy}
                                    @click=${async () => {
                                      this.refPlateBusy = true;
                                      this.refPlateStatus = null;
                                      try {
                                        if (plateInfo.mode === 'cutout') {
                                          const updated = await updatePaletteItemReferencePlate(
                                            item,
                                            {
                                              mode: 'raw-bbox',
                                              updatedAt: new Date().toISOString(),
                                            },
                                          );
                                          this.editingSeed = updated;
                                          this.paletteItems = this.paletteItems.map((p) =>
                                            p.id === updated.id ? updated : p,
                                          );
                                          this.refPlateStatus = 'Switched to Raw BBox Crop.';
                                        } else {
                                          const res = await deriveBiRefNetCutoutForItem(item);
                                          if (res.ok && res.updatedItem) {
                                            const updatedItem = res.updatedItem;
                                            this.editingSeed = updatedItem;
                                            this.paletteItems = this.paletteItems.map((p) =>
                                              p.id === updatedItem.id ? updatedItem : p,
                                            );
                                            this.refPlateStatus =
                                              'Derived BiRefNet Cutout (#808080) plate.';
                                          } else {
                                            this.refPlateStatus =
                                              res.error ?? 'BiRefNet cutout failed.';
                                          }
                                        }
                                      } finally {
                                        this.refPlateBusy = false;
                                      }
                                    }}
                                  >
                                    ${
                                      this.refPlateBusy
                                        ? 'Working…'
                                        : plateInfo.mode === 'cutout'
                                          ? 'Switch to Raw BBox'
                                          : 'Derive BiRefNet Cutout (#808080)'
                                    }
                                  </en-button>
                                `
                              : nothing
                          }
                        </div>
                        ${
                          this.refPlateStatus
                            ? html`<span style="font-size:0.75rem;color:var(--en-color-text-muted);">${this.refPlateStatus}</span>`
                            : nothing
                        }
                      </div>
                    `;
                  })()}
                </div>
                <div slot="footer" style="display:flex;justify-content:flex-end;gap:0.5rem;">
                  <en-button
                    size="small"
                    variant="secondary"
                    @click=${() => {
                      this.editingSeed = null;
                    }}
                  >
                    Cancel
                  </en-button>
                  <en-button
                    size="small"
                    variant="primary"
                    ?disabled=${this.editSaving}
                    @click=${() => void this.#saveSeedEditor()}
                  >
                    ${this.editSaving ? 'Saving…' : 'Save seed'}
                  </en-button>
                </div>
              `
            : nothing
        }
      </en-dialog>
    `;
  }

  #formatTimestamp(iso: string): string {
    try {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return iso;
      return date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  }

  #renderGenerationCard(record: StoredGenerationRecord): TemplateResult {
    const surface = resolveGenerationSurface(record);
    const imgSrc = record.imageDataUrl || record.introspection.imageUrl;
    const colorsUsed =
      record.provenance?.colorsUsed ?? extractDraftColors(record.draftAtSubmission);
    const paletteColors = record.provenance?.paletteColorsUsed ?? [];
    const title = this.#recordTitle(record);
    const key = buildElementsEntityKey({ kind: 'generation', id: record.id });
    const holdingBoard = findBoardHoldingGeneration(this.canvases, record);

    return html`
      <article
        class="gen-card"
        data-generation-id=${record.id}
        data-source-surface=${surface}
        data-entity-key=${key}
        data-focused=${this.focusedEntityKey === key ? 'true' : 'false'}
        tabindex="-1"
        aria-label=${`Generation ${title}`}
      >
        <div class="gen-media">
          ${
            imgSrc
              ? html`<ideogram-expandable-image src=${imgSrc} alt=${title} caption=${title}></ideogram-expandable-image>`
              : html`<div class="gen-media-fallback">Image preview unavailable</div>`
          }
        </div>

        <div class="gen-body">
          <div class="gen-title-row flex-anchor">
            <h2 class="gen-title" title=${title}>${title}</h2>
            <en-badge variant=${this.#surfaceBadgeVariant(surface)}>
              ${this.#surfaceLabel(surface)}
            </en-badge>
          </div>

          ${
            holdingBoard
              ? html`
                <div class="gen-summary-meta" data-generation-board-link>
                  <span>Board:</span>
                  ${this.#renderEntityLink(
                    this.#boardRef(holdingBoard),
                    holdingBoard.artboard.title,
                    `View board ${holdingBoard.artboard.title}`,
                  )}
                </div>
              `
              : nothing
          }

          <div class="gen-summary-meta">
            <span>${record.introspection.width}×${record.introspection.height}</span>
            <span>${this.#formatTimestamp(record.createdAt)}</span>
            ${
              record.introspection.seed !== null
                ? html`<span>Seed ${record.introspection.seed}</span>`
                : nothing
            }
          </div>

          ${
            colorsUsed.length > 0
              ? html`
                <ideogram-color-strip
                  size="thin"
                  label=${`Color palette for ${title}`}
                  .colors=${colorsUsed.slice(0, 10)}
                  .paletteColors=${paletteColors}
                ></ideogram-color-strip>
              `
              : nothing
          }

          <div class="gen-actions">
            <en-button
              size="small"
              variant="secondary"
              data-harvest-trigger
              @click=${(e: Event) => {
                this.#lastHarvestTrigger = e.currentTarget as HTMLElement | null;
                this.harvestDrawerSource = {
                  title,
                  imageUrl: record.imageDataUrl || record.introspection.imageUrl || null,
                  draft: record.draftAtSubmission,
                  provenance: {
                    surface: record.provenance?.surface ?? record.sourceSurface,
                    generationId: record.id,
                    ...(record.provenance?.canvasId
                      ? { canvasId: record.provenance.canvasId }
                      : {}),
                    ...(record.provenance?.canvasName
                      ? { canvasName: record.provenance.canvasName }
                      : {}),
                    ...(record.provenance?.artboardId
                      ? { artboardId: record.provenance.artboardId }
                      : {}),
                    ...(record.provenance?.artboardTitle
                      ? { artboardTitle: record.provenance.artboardTitle }
                      : {}),
                  },
                };
                this.harvestDrawerOpen = true;
              }}
            >
              Harvest
            </en-button>
            <en-button
              size="small"
              variant="secondary"
              data-open-provenance=${record.id}
              @click=${() => this.#openProvenanceDrawer({ kind: 'generation', record })}
            >
              Provenance &amp; Details
            </en-button>
            ${this.#renderOpenInMenu(record, 'card')}
            <en-button
              size="small"
              variant="ghost"
              aria-label=${`Delete generation ${title}`}
              @click=${() => void this.#deleteGeneration(record)}
            >
              Delete
            </en-button>
          </div>
        </div>
      </article>
    `;
  }

  #catalogAssetIds(): ReadonlySet<string> {
    const c = this.#buildCatalogAssets();
    return new Set([...c.subjects, ...c.scene, ...c.look].map((e) => e.item.id));
  }

  #renderBoardMedia(entry: BoardCatalogEntry): TemplateResult {
    const { canvas, generations, fallbackImages } = entry;
    const withImages = generations.filter((g) => g.imageDataUrl || g.introspection.imageUrl);
    if (withImages.length === 0) {
      if (fallbackImages.length === 0) {
        return html`<div class="gen-media-fallback">No generations yet</div>`;
      }
      if (fallbackImages.length === 1 && fallbackImages[0]) {
        return html`<img
          src=${fallbackImages[0].url}
          alt=${`Latest render in ${canvas.name}: ${fallbackImages[0].title}`}
          loading="lazy"
        />`;
      }
      return html`
        <en-carousel
          label=${`Generations in ${canvas.name}`}
          controls="auto"
          data-board-carousel
        >
          ${fallbackImages.map(
            (img) => html`
              <en-carousel-slide label=${img.title}>
                <ideogram-expandable-image src=${img.url} alt=${img.title} caption=${img.title}></ideogram-expandable-image>
              </en-carousel-slide>
            `,
          )}
        </en-carousel>
      `;
    }
    const slide = (record: StoredGenerationRecord, index: number) => {
      const src = record.imageDataUrl || record.introspection.imageUrl;
      const label = `Generation ${index + 1} of ${withImages.length}: ${this.#recordTitle(record)}`;
      return this.#renderEntityLink(
        { kind: 'generation', id: record.id },
        html`<img src=${src} alt=${label} loading="lazy" />`,
        `View ${label}`,
        'slide-link',
      );
    };
    if (withImages.length === 1 && withImages[0]) {
      return slide(withImages[0], 0);
    }
    return html`
      <en-carousel
        label=${`Generations in ${canvas.name}`}
        controls="auto"
        data-board-carousel
      >
        ${withImages.map(
          (record, index) => html`
            <en-carousel-slide label=${this.#recordTitle(record)}>
              ${slide(record, index)}
            </en-carousel-slide>
          `,
        )}
      </en-carousel>
    `;
  }

  #renderBoardCard(entry: BoardCatalogEntry): TemplateResult {
    const {
      key,
      canvas,
      generations,
      fallbackImages,
      colors,
      tags,
      totalElements,
      totalTextElements,
      renderedArtboardsCount,
      styleLabels,
    } = entry;
    const description = canvas.description.trim();
    const hasRenders = generations.length > 0 || fallbackImages.length > 0;
    const boardHref = `/boards?canvasId=${encodeURIComponent(canvas.id)}`;

    return html`
      <article
        class="gen-card board-card"
        data-board-key=${key}
        data-canvas-id=${canvas.id}
        data-entity-key=${key}
        data-focused=${this.focusedEntityKey === key ? 'true' : 'false'}
        tabindex="-1"
        aria-label=${`Board ${canvas.name}`}
      >
        <div class="gen-media">${this.#renderBoardMedia(entry)}</div>

        <div class="gen-body">
          <div class="gen-title-row ${description ? '' : 'flex-anchor'}">
            <h2 class="gen-title" title=${canvas.name}>${canvas.name}</h2>
            <en-badge variant=${hasRenders ? 'success' : 'neutral'}>
              ${
                hasRenders
                  ? `${generations.length || fallbackImages.length} rendered`
                  : `${canvas.artboards.length} artboard${canvas.artboards.length === 1 ? '' : 's'}`
              }
            </en-badge>
          </div>

          ${description ? html`<p class="asset-desc flex-anchor">${description}</p>` : nothing}

          <dl class="board-facts">
            <dt>Artboards</dt>
            <dd>
              ${canvas.artboards.length}${
                renderedArtboardsCount > 0 ? ` (${renderedArtboardsCount} rendered)` : ''
              }
            </dd>
            <dt>Generations</dt>
            <dd>${generations.length}</dd>
            <dt>Elements</dt>
            <dd>
              ${totalElements}${totalTextElements > 0 ? ` (${totalTextElements} text)` : ''}
            </dd>
            <dt>Styles</dt>
            <dd title=${styleLabels.join(', ') || 'None'}>${styleLabels.join(', ') || 'None'}</dd>
            <dt>Updated</dt>
            <dd>${this.#formatTimestamp(canvas.updatedAt)}</dd>
          </dl>

          ${
            tags.length > 0
              ? html`
                <div class="tag-list" aria-label="Tags">
                  ${tags.slice(0, 8).map((tag) => html`<en-badge variant="neutral">${tag}</en-badge>`)}
                </div>
              `
              : nothing
          }

          ${
            colors.length > 0
              ? html`
                <ideogram-color-strip
                  size="thin"
                  label=${`Color palette for ${canvas.name}`}
                  .colors=${colors.slice(0, 10)}
                ></ideogram-color-strip>
              `
              : nothing
          }

          <div class="gen-actions">
            <en-button
              size="small"
              variant="secondary"
              data-open-provenance=${key}
              @click=${() => this.#openProvenanceDrawer({ kind: 'board', entry })}
            >
              Provenance &amp; Details
            </en-button>
            <a class="provenance-link" href=${boardHref}>
              Open board →
            </a>
          </div>
        </div>
      </article>
    `;
  }

  #renderBoardDrawerBody(entry: BoardCatalogEntry): TemplateResult {
    const { canvas, generations, assets, colors, totalElements, renderedArtboardsCount } = entry;
    const boardHref = `/boards?canvasId=${encodeURIComponent(canvas.id)}`;
    return html`
      <div class="drawer-body">
        <div class="meta-section">
          <span class="meta-label">Board</span>
          <div class="meta-value">
            <strong>${canvas.name}</strong>
            <a class="provenance-link" href=${boardHref}>
              Open board →
            </a>
          </div>
          ${
            canvas.description.trim()
              ? html`<p class="asset-desc">${canvas.description.trim()}</p>`
              : nothing
          }
          <div class="meta-value">
            <span>${canvas.artboards.length} artboards (${renderedArtboardsCount} rendered)</span>
            <span>· ${totalElements} elements</span>
            <span>· Updated ${this.#formatTimestamp(canvas.updatedAt)}</span>
          </div>
        </div>

        <div class="meta-section">
          <span class="meta-label">Artboards (${canvas.artboards.length})</span>
          <div class="reverse-usage-list">
            ${canvas.artboards.map((ab) => {
              const abSummary = summarizeBoardDraft(ab.draft);
              return html`
                <div class="reverse-usage-row">
                  <span>
                    <strong>${ab.title}</strong>
                    · ${abSummary.sizeLabel} · ${abSummary.elementCount} elements
                  </span>
                  <a class="provenance-link" href=${buildBoardHref(canvas.id, ab.id)}>
                    Open →
                  </a>
                </div>
              `;
            })}
          </div>
        </div>

        ${
          colors.length > 0
            ? html`
              <div class="meta-section">
                <span class="meta-label">Board colors (click swatch to copy)</span>
                <ideogram-color-strip
                  size="medium"
                  label=${`${canvas.name} colors`}
                  .colors=${colors}
                ></ideogram-color-strip>
              </div>
            `
            : nothing
        }

        <div class="meta-section">
          <span class="meta-label">Generations (${generations.length})</span>
          ${
            generations.length === 0
              ? html`<div class="meta-value">This board has no generated images yet.</div>`
              : html`
                <div class="reverse-usage-list">
                  ${generations.map(
                    (record) => html`
                      <div class="reverse-usage-row">
                        <span>
                          <strong>${this.#recordTitle(record)}</strong>
                          · ${this.#formatTimestamp(record.createdAt)}
                        </span>
                        ${this.#renderEntityLink(
                          { kind: 'generation', id: record.id },
                          'View generation',
                          `View generation ${this.#recordTitle(record)}`,
                        )}
                      </div>
                    `,
                  )}
                </div>
              `
          }
        </div>

        <div class="meta-section">
          <span class="meta-label">Elements &amp; assets used (${assets.length})</span>
          ${
            assets.length === 0
              ? html`<div class="meta-value">No catalogued assets reference this board.</div>`
              : html`
                <div class="reverse-usage-list">
                  ${assets.map(
                    (asset) => html`
                      <div class="reverse-usage-row">
                        <span>
                          <strong>${asset.item.name}</strong>
                          · ${ASSET_KIND_LABEL[asset.item.kind]}
                        </span>
                        ${this.#renderEntityLink(
                          { kind: 'asset', id: asset.item.id },
                          'View',
                          `View ${asset.item.name}`,
                        )}
                      </div>
                    `,
                  )}
                </div>
              `
          }
        </div>
      </div>
    `;
  }

  #renderOpenDialogs(): TemplateResult {
    const continuation = this.continuationRequest;
    const targetLabel = continuation?.target === 'canvas' ? 'Canvas Studio' : 'Form Studio';
    const newBoard = this.newBoardRequest;
    const plan = newBoard
      ? planArtboardFromGeneration(newBoard.record, {
          existingArtboards: [],
          holdingBoard: newBoard.holdingBoard,
        })
      : null;
    const isNewCanvas = this.newBoardCanvasChoice === NEW_CANVAS_CHOICE;

    return html`
      <en-dialog
        id="open-continuation-dialog"
        label=${`Open board generation in ${targetLabel}`}
        data-continuation-dialog
      >
        ${
          continuation
            ? html`
              <div class="dialog-body">
                <p>
                  “${this.#recordTitle(continuation.record)}” was created on a board. Choose how
                  ${targetLabel} should treat its prompt.
                </p>
                <div class="choice-list">
                  <div class="choice-card">
                    <strong>Continue on the board</strong>
                    <p>
                      ${
                        continuation.board
                          ? html`Edits and new renders sync back to
                              <strong>${continuation.board.artboard.title}</strong> on
                              ${continuation.board.canvas.name}.`
                          : 'The originating board no longer exists, so edits cannot sync back.'
                      }
                    </p>
                    <en-button
                      size="small"
                      variant="primary"
                      ?disabled=${!continuation.board}
                      data-continue-on-board
                      @click=${() => this.#confirmContinuation('continue-on-board')}
                    >
                      Continue on board
                    </en-button>
                  </div>
                  <div class="choice-card">
                    <strong>Start a new prompt</strong>
                    <p>Copies the prompt into ${targetLabel}, unlinked from the board.</p>
                    <en-button
                      size="small"
                      variant="secondary"
                      data-new-prompt
                      @click=${() => this.#confirmContinuation('new-prompt')}
                    >
                      Start a new prompt
                    </en-button>
                  </div>
                </div>
                <div class="dialog-actions">
                  <en-button
                    size="small"
                    variant="ghost"
                    @click=${() => this.#hideDialog('open-continuation-dialog')}
                  >
                    Cancel
                  </en-button>
                </div>
              </div>
            `
            : nothing
        }
      </en-dialog>

      <en-dialog
        id="open-new-board-dialog"
        label="Open in a new board"
        data-new-board-dialog
      >
        ${
          newBoard && plan
            ? html`
              <div class="dialog-body">
                <p data-new-board-reason=${plan.reason}>
                  ${
                    plan.reason === 'continuation'
                      ? 'The new board continues this prompt and holds this generation.'
                      : plan.reason === 'board-origin-new-prompt'
                        ? 'This generation belongs to another board, so the new board starts a new prompt with no link to the original board.'
                        : `This generation already lives on “${newBoard.holdingBoard?.artboard.title ?? 'another board'}”, so the new board starts a new prompt from its JSON.`
                  }
                </p>
                <en-select
                  id="new-board-canvas-select"
                  label="Add the board to"
                  value=${this.newBoardCanvasChoice}
                  data-new-board-canvas
                  @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
                    const next = e.detail?.proposed;
                    if (typeof next === 'string') this.newBoardCanvasChoice = next;
                  }}
                >
                  ${this.canvases.map(
                    (canvas) =>
                      html`<en-select-option value=${canvas.id}>${canvas.name}</en-select-option>`,
                  )}
                  <en-select-option value=${NEW_CANVAS_CHOICE}>New canvas…</en-select-option>
                </en-select>
                ${
                  isNewCanvas
                    ? html`
                      <en-text-field
                        id="new-board-canvas-name"
                        label="New canvas name"
                        .value=${this.newBoardCanvasName}
                        data-new-board-canvas-name
                        @en-input=${(e: CustomEvent<{ value?: string }>) => {
                          this.newBoardCanvasName =
                            e.detail?.value ?? (e.target as HTMLInputElement).value ?? '';
                        }}
                      ></en-text-field>
                    `
                    : nothing
                }
                <div class="dialog-actions">
                  <en-button
                    size="small"
                    variant="ghost"
                    @click=${() => this.#hideDialog('open-new-board-dialog')}
                  >
                    Cancel
                  </en-button>
                  <en-button
                    size="small"
                    variant="primary"
                    data-confirm-new-board
                    @click=${() => void this.#confirmNewBoard()}
                  >
                    Create board
                  </en-button>
                </div>
              </div>
            `
            : nothing
        }
      </en-dialog>
    `;
  }

  #renderAssetCard(entry: CatalogAssetEntry): TemplateResult {
    const { item } = entry;
    const key = buildElementsEntityKey({ kind: 'asset', id: item.id });
    const freshnessInfo = item.promotedFrom?.entityId
      ? checkSnapshotFreshness(item, this.entityMap)
      : null;
    const freshness = freshnessInfo?.state ?? '';
    const mergedIntoName =
      freshness === 'merged' && freshnessInfo?.canonicalEntity
        ? freshnessInfo.canonicalEntity.canonicalName
        : '';
    const indexEntry = this.#toIndexCatalogEntry(entry);
    const hasStaleConsumers = this.staleSeedIds.has(item.id);
    const focused = this.focusedEntityKey === key;
    const originBoard = findBoardLocation(
      this.canvases,
      item.origin.canvasId,
      item.origin.artboardId,
    );
    const originRef = originBoard ? this.#boardRef(originBoard) : null;
    const originHref = originRef
      ? buildElementsHref(this.#tabForEntity(originRef) ?? 'boards', originRef)
      : '';
    const originLabel = originBoard?.artboard.title ?? '';

    return html`
      <ideogram-asset-card
        data-asset-id=${item.id}
        data-asset-kind=${item.kind}
        data-entity-key=${key}
        data-focus-key=${`asset:${item.id}`}
        data-focused=${focused ? 'true' : 'false'}
        tabindex="-1"
        .entry=${indexEntry}
        .freshness=${freshness}
        .mergedIntoName=${mergedIntoName}
        .refreshing=${this.refreshingAssetId === item.id}
        .hasStaleConsumers=${hasStaleConsumers}
        .focused=${focused}
        .originLabel=${originLabel}
        .originHref=${originHref}
        .ollamaStatus=${this.ollamaStatus}
        @asset-open-origin=${() => {
          if (originRef) {
            void this.#navigateToEntity(originRef, { push: true });
          }
        }}
        @asset-open-provenance=${() => this.#openProvenanceDrawer({ kind: 'asset', entry })}
        @asset-copy=${() => {
          this.announcement = `Copied "${item.name}" to clipboard.`;
        }}
        @asset-edit=${(e: CustomEvent<{ item: SharedPaletteItem }>) =>
          this.#openSeedEditor(e.detail.item)}
        @asset-refresh=${(e: CustomEvent<{ item: SharedPaletteItem }>) =>
          void this.#handleAssetRefresh(e.detail.item)}
        @asset-resume-propagation=${(e: CustomEvent<{ item: SharedPaletteItem }>) =>
          void this.#handleResumePropagation(e.detail.item)}
        @asset-delete=${(e: CustomEvent<{ item: SharedPaletteItem }>) =>
          void this.#deleteSavedAsset(e.detail.item)}
      ></ideogram-asset-card>
    `;
  }

  #renderProvenanceDrawer(): TemplateResult {
    const target = this.drawerTarget;
    const heading =
      target?.kind === 'generation'
        ? this.#recordTitle(target.record)
        : target?.kind === 'asset'
          ? target.entry.item.name
          : target?.kind === 'board'
            ? target.entry.canvas.name
            : 'Provenance & Details';

    return html`
      <en-drawer
        id="element-provenance-drawer"
        placement="end"
        presentation="responsive"
        label=${heading}
        @en-change=${(e: CustomEvent<{ proposed?: boolean }>) => {
          if (e.detail?.proposed === false) {
            this.drawerTarget = null;
          }
        }}
      >
        <span slot="title">${heading}</span>
        ${
          target?.kind === 'generation'
            ? this.#renderGenerationDrawerBody(target.record)
            : target?.kind === 'asset'
              ? this.#renderAssetDrawerBody(target.entry)
              : target?.kind === 'board'
                ? this.#renderBoardDrawerBody(target.entry)
                : nothing
        }
      </en-drawer>
    `;
  }

  #renderGenerationDrawerBody(record: StoredGenerationRecord): TemplateResult {
    const surface = resolveGenerationSurface(record);
    const originHref = this.#buildOriginHref(record);
    const imgSrc = record.imageDataUrl || record.introspection.imageUrl;
    const colorsUsed =
      record.provenance?.colorsUsed ?? extractDraftColors(record.draftAtSubmission);
    const paletteColors = record.provenance?.paletteColorsUsed ?? [];
    const paletteItems = record.provenance?.paletteItemsUsed ?? [];
    const holdingBoard = findBoardHoldingGeneration(this.canvases, record);
    const catalogIds = this.#catalogAssetIds();

    return html`
      <div class="drawer-body">
        ${
          imgSrc
            ? html`<ideogram-expandable-image class="drawer-preview-img" src=${imgSrc} alt=${this.#recordTitle(record)} caption=${this.#recordTitle(record)}></ideogram-expandable-image>`
            : nothing
        }

        <div class="meta-section">
          <span class="meta-label">Created With</span>
          <div class="meta-value">
            <en-badge variant=${this.#surfaceBadgeVariant(surface)}>
              ${this.#surfaceLabel(surface)}
            </en-badge>
            ${this.#renderOpenInMenu(record, 'drawer')}
          </div>
        </div>

        ${
          record.provenance?.canvasName || record.provenance?.artboardTitle || holdingBoard
            ? html`
              <div class="meta-section">
                <span class="meta-label">Canvas &amp; Artboard</span>
                <div class="meta-value">
                  ${
                    record.provenance?.canvasName
                      ? html`<span>Canvas: <strong>${record.provenance.canvasName}</strong></span>`
                      : nothing
                  }
                  ${
                    record.provenance?.artboardTitle
                      ? html`<span>· Artboard: <strong>${record.provenance.artboardTitle}</strong></span>`
                      : nothing
                  }
                  ${
                    surface === 'boards'
                      ? html`<a class="provenance-link" href=${originHref}>Jump to Artboard →</a>`
                      : nothing
                  }
                </div>
                ${
                  holdingBoard
                    ? html`
                      <div class="meta-value" data-drawer-board-link>
                        ${this.#renderEntityLink(
                          this.#boardRef(holdingBoard),
                          `View board “${holdingBoard.artboard.title}” in Elements`,
                        )}
                      </div>
                    `
                    : nothing
                }
              </div>
            `
            : nothing
        }

        <div class="meta-section">
          <span class="meta-label">
            Shared Palette Elements &amp; Assets (${paletteItems.length})
          </span>
          ${
            paletteItems.length === 0
              ? html`<div class="meta-value">No shared palette items linked to this generation.</div>`
              : html`
                <div class="palette-ref-list">
                  ${paletteItems.map(
                    (p) => html`
                      <div class="palette-ref-row">
                        <span><strong>${p.name}</strong></span>
                        <span class="meta-value">
                          <en-badge variant="neutral">${p.kind}</en-badge>
                          ${
                            catalogIds.has(p.id)
                              ? this.#renderEntityLink(
                                  { kind: 'asset', id: p.id },
                                  'View',
                                  `View ${p.name}`,
                                )
                              : nothing
                          }
                        </span>
                      </div>
                    `,
                  )}
                </div>
              `
          }
        </div>

        <div class="meta-section">
          <span class="meta-label">Color Values Used (${colorsUsed.length})</span>
          ${
            colorsUsed.length === 0
              ? html`<div class="meta-value">No explicit hex colors declared.</div>`
              : html`
                <ideogram-color-strip
                  size="medium"
                  label="Generation color values"
                  .colors=${colorsUsed}
                  .paletteColors=${paletteColors}
                ></ideogram-color-strip>
              `
          }
        </div>

        <div class="meta-section">
          <span class="meta-label">Render Envelope</span>
          <div class="meta-value">
            <span>Model: ${record.introspection.model}</span>
            <span>· Operation: ${record.introspection.operation}</span>
            <span>· Steps: ${record.introspection.steps}</span>
            <span>· ${record.introspection.stats.compactChars} chars</span>
          </div>
        </div>

        <div class="gen-actions">
          ${
            imgSrc
              ? html`
                <en-button
                  size="small"
                  variant="secondary"
                  @click=${() => {
                    const a = document.createElement('a');
                    a.href = imgSrc;
                    a.download = `${record.id}.png`;
                    a.click();
                  }}
                >
                  Download PNG
                </en-button>
              `
              : nothing
          }
          <en-button
            size="small"
            variant="secondary"
            @click=${() => this.#downloadPromptJson(record)}
          >
            Download .json
          </en-button>
          <en-button
            size="small"
            variant="ghost"
            @click=${() => void this.#copyPromptJson(record)}
          >
            Copy Compact JSON
          </en-button>
        </div>

        <div class="meta-section">
          <span class="meta-label">Ideogram 4.6 Dev Prompt JSON</span>
          <pre class="json-preview" tabindex="0" aria-label="Ideogram 4.6 Dev Prompt JSON">${record.introspection.prettyPrompt}</pre>
        </div>
      </div>
    `;
  }

  #renderAssetDrawerBody(entry: CatalogAssetEntry): TemplateResult {
    const { item, usedInBoards, usedInGenerations } = entry;
    const colors =
      item.kind === 'color-palette'
        ? item.colors
        : item.kind === 'element'
          ? item.element.colorPalette
          : item.kind === 'style'
            ? item.colorPalette
            : [];

    return html`
      <div class="drawer-body">
        <div class="meta-section">
          <span class="meta-label">Asset Type &amp; Origin</span>
          <div class="meta-value">
            <en-badge variant="accent">${item.kind}</en-badge>
            <span>
              Origin: <strong>${item.origin.artboardTitle || item.origin.canvasName || 'Shared Library'}</strong>
            </span>
            ${
              item.promotedFrom
                ? html`
                  <a
                    class="provenance-link"
                    data-harvest-drawer-link
                    href=${`/harvest?projectId=${encodeURIComponent(item.promotedFrom.projectId)}&itemId=${encodeURIComponent(item.promotedFrom.itemId)}`}
                  >
                    Open source card in Harvest →
                  </a>
                `
                : nothing
            }
          </div>
          ${
            item.kind === 'element' && item.cropRecipe
              ? (
                  () => {
                    const cropUrl = this.#getHarvestCropUrl(item);
                    return cropUrl
                      ? html`<img src=${cropUrl} alt=${item.name} style="width:100%;max-height:180px;object-fit:contain;border-radius:6px;margin-top:0.5rem;" />`
                      : nothing;
                  }
                )()
              : nothing
          }
        </div>

        ${
          item.kind === 'element'
            ? html`
              ${
                item.element.type === 'text' && item.element.text
                  ? html`
                    <div class="meta-section">
                      <span class="meta-label">Exact Text</span>
                      <p class="asset-quote">“${item.element.text}”</p>
                    </div>
                  `
                  : nothing
              }
              <div class="meta-section">
                <span class="meta-label">Element Description</span>
                <p class="asset-desc">${item.element.desc}</p>
              </div>
            `
            : item.kind === 'style'
              ? html`
                <div class="meta-section">
                  <span class="meta-label">Style Definition</span>
                  <p class="asset-desc">
                    ${[item.medium, item.aesthetics, item.lighting, item.photo || item.artStyle]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
              `
              : item.kind === 'background'
                ? html`
                  <div class="meta-section">
                    <span class="meta-label">Background Description</span>
                    <p class="asset-desc">${item.background}</p>
                  </div>
                `
                : nothing
        }

        ${
          colors.length > 0
            ? html`
              <div class="meta-section">
                <span class="meta-label">Colors (click swatch to copy)</span>
                <ideogram-color-strip
                  size="medium"
                  label=${`${item.name} colors`}
                  .colors=${colors}
                ></ideogram-color-strip>
              </div>
            `
            : nothing
        }

        <div class="meta-section">
          <span class="meta-label">
            Used In Canvases &amp; Artboards (${usedInBoards.length})
          </span>
          ${
            usedInBoards.length === 0
              ? html`<div class="meta-value">Not currently referenced in any active artboard.</div>`
              : html`
                <div class="reverse-usage-list">
                  ${usedInBoards.map(
                    (usage) => html`
                      <div class="reverse-usage-row">
                        <span>
                          <strong>${usage.artboardTitle}</strong>
                          · ${usage.canvasName}
                        </span>
                        <span class="meta-value">
                          ${this.#renderEntityLink(
                            {
                              kind: 'board',
                              canvasId: usage.canvasId,
                              artboardId: usage.artboardId,
                            },
                            'View board',
                            `View board ${usage.artboardTitle}`,
                          )}
                          <a class="provenance-link" href=${usage.href}>
                            Open Board →
                          </a>
                        </span>
                      </div>
                    `,
                  )}
                </div>
              `
          }
        </div>

        <div class="meta-section">
          <span class="meta-label">
            Used In Generations (${usedInGenerations.length})
          </span>
          ${
            usedInGenerations.length === 0
              ? html`<div class="meta-value">Not yet leveraged in any archived generation.</div>`
              : html`
                <div class="reverse-usage-list">
                  ${usedInGenerations.map(
                    (gen) => html`
                      <div class="reverse-usage-row">
                        <span>
                          <strong>${gen.title}</strong>
                          · ${this.#surfaceLabel(gen.surface)}
                        </span>
                        ${this.#renderEntityLink(
                          { kind: 'generation', id: gen.id },
                          'View generation',
                          `View generation ${gen.title}`,
                        )}
                      </div>
                    `,
                  )}
                </div>
              `
          }
        </div>
      </div>
    `;
  }

  protected override render(): TemplateResult {
    const filteredGens = this.#filteredRecords();
    const catalog = this.#buildCatalogAssets();
    const superGroup =
      this.activeSection === 'subjects' ||
      this.activeSection === 'scene' ||
      this.activeSection === 'look'
        ? this.activeSection
        : null;
    const superGroupEntries =
      superGroup === 'subjects'
        ? catalog.subjects
        : superGroup === 'scene'
          ? catalog.scene
          : superGroup === 'look'
            ? catalog.look
            : [];
    const activeKind =
      superGroup &&
      this.kindFilter &&
      ELEMENT_SUPER_GROUP_REGISTRY[superGroup].kinds.includes(this.kindFilter)
        ? this.kindFilter
        : null;
    const activeAssets = superGroup
      ? this.#filterAssets(
          activeKind
            ? superGroupEntries.filter((e) => e.item.kind === activeKind)
            : superGroupEntries,
        )
      : [];
    const allBoards = this.#buildBoardCatalog([
      ...catalog.subjects,
      ...catalog.scene,
      ...catalog.look,
    ]);
    const boards = this.activeSection === 'boards' ? this.#filterBoards(allBoards) : [];

    const counts = {
      all: this.records.length,
      form: this.records.filter((r) => (r.provenance?.surface ?? r.sourceSurface) === 'form')
        .length,
      canvas: this.records.filter((r) => (r.provenance?.surface ?? r.sourceSurface) === 'canvas')
        .length,
      boards: this.records.filter((r) => (r.provenance?.surface ?? r.sourceSurface) === 'boards')
        .length,
    };

    const sectionTabs: readonly {
      readonly id: ElementsSectionTab;
      readonly label: string;
      readonly count: number;
    }[] = [
      { id: 'generations', label: 'Generations', count: this.records.length },
      { id: 'boards', label: 'Boards', count: allBoards.length },
      {
        id: 'subjects',
        label: ELEMENT_SUPER_GROUP_REGISTRY.subjects.label,
        count: catalog.subjects.length,
      },
      {
        id: 'scene',
        label: ELEMENT_SUPER_GROUP_REGISTRY.scene.label,
        count: catalog.scene.length,
      },
      {
        id: 'look',
        label: ELEMENT_SUPER_GROUP_REGISTRY.look.label,
        count: catalog.look.length,
      },
    ];

    const filters: readonly {
      readonly id: SurfaceFilter;
      readonly label: string;
      readonly count: number;
    }[] = [
      { id: 'all', label: 'All Surfaces', count: counts.all },
      { id: 'form', label: 'Form Studio', count: counts.form },
      { id: 'canvas', label: 'Canvas Studio', count: counts.canvas },
      { id: 'boards', label: 'Multi-Canvas', count: counts.boards },
    ];

    const activeSectionLabel =
      this.activeSection === 'generations'
        ? 'generations'
        : this.activeSection === 'boards'
          ? 'boards'
          : activeKind
            ? ELEMENT_KIND_REGISTRY[activeKind].pluralLabel.toLowerCase()
            : ELEMENT_SUPER_GROUP_REGISTRY[this.activeSection].label.toLowerCase();

    return html`
      <header class="topbar">
        <div class="topbar-left">
          <ideogram-surface-nav active="elements"></ideogram-surface-nav>
        </div>

        <div class="topbar-right"></div>
      </header>

      <main class="page-shell">
        <div class="hero-header">
          <div class="hero-title-group">
            <h1>Elements</h1>
            <p class="hero-subtitle">
              Shared archive of generations, boards, subjects &amp; props, scene &amp; atmosphere
              seeds, and look &amp; framing presets with full reverse provenance back to every
              canvas and artboard.
            </p>
          </div>
        </div>

        <nav class="section-tabs" aria-label="Elements library sections">
          ${sectionTabs.map(
            (tab) => html`
              <en-button
                size="small"
                variant=${this.activeSection === tab.id ? 'primary' : 'ghost'}
                aria-pressed=${this.activeSection === tab.id ? 'true' : 'false'}
                data-elements-tab=${tab.id}
                @click=${() => {
                  this.activeSection = tab.id;
                  this.kindFilter = null;
                }}
              >
                ${tab.label} (${tab.count})
              </en-button>
            `,
          )}
        </nav>

        <section class="filter-bar" aria-label="Filter and search library">
          ${
            this.activeSection === 'generations'
              ? html`
                <div class="filter-pills" role="group" aria-label="Filter by originating studio surface">
                  ${filters.map(
                    (f) => html`
                      <en-button
                        size="small"
                        variant=${this.surfaceFilter === f.id ? 'primary' : 'secondary'}
                        aria-pressed=${this.surfaceFilter === f.id ? 'true' : 'false'}
                        data-surface-filter=${f.id}
                        @click=${() => {
                          this.surfaceFilter = f.id;
                        }}
                      >
                        ${f.label} (${f.count})
                      </en-button>
                    `,
                  )}
                </div>
              `
              : superGroup
                ? html`
                  <div
                    class="filter-pills"
                    role="group"
                    aria-label=${`Filter ${ELEMENT_SUPER_GROUP_REGISTRY[superGroup].label} by kind`}
                  >
                    <en-button
                      size="small"
                      variant=${activeKind === null ? 'primary' : 'secondary'}
                      aria-pressed=${activeKind === null ? 'true' : 'false'}
                      data-kind-filter="all"
                      @click=${() => {
                        this.kindFilter = null;
                      }}
                    >
                      All (${superGroupEntries.length})
                    </en-button>
                    ${ELEMENT_SUPER_GROUP_REGISTRY[superGroup].kinds.map((k) => {
                      const count = superGroupEntries.filter((e) => e.item.kind === k).length;
                      const isActive = activeKind === k;
                      return html`
                        <en-button
                          size="small"
                          variant=${isActive ? 'primary' : count > 0 ? 'secondary' : 'ghost'}
                          aria-pressed=${isActive ? 'true' : 'false'}
                          data-kind-filter=${k}
                          @click=${() => {
                            this.kindFilter = isActive ? null : k;
                          }}
                        >
                          ${ELEMENT_KIND_REGISTRY[k].pluralLabel} (${count})
                        </en-button>
                      `;
                    })}
                  </div>
                `
                : html`
                  <div class="filter-pills">
                    <en-badge variant="neutral">${boards.length} items</en-badge>
                  </div>
                `
          }

          <div class="filter-inputs">
            <en-text-field
              id="generations-search-input"
              class="search-field"
              size="small"
              label="Search elements"
              placeholder="Search name, prompt, canvas, artboard, or #HEX…"
              .value=${this.searchQuery}
              @en-input=${(e: CustomEvent<{ value?: string }>) => {
                this.searchQuery = e.detail?.value ?? (e.target as HTMLInputElement).value ?? '';
              }}
            ></en-text-field>

            <en-select
              id="generations-sort-select"
              label="Sort order"
              value=${this.sortOrder}
              @en-change=${(e: CustomEvent<{ proposed?: string }>) => {
                const next = e.detail?.proposed;
                if (next === 'newest' || next === 'oldest') this.sortOrder = next;
              }}
            >
              <en-select-option value="newest">Newest first</en-select-option>
              <en-select-option value="oldest">Oldest first</en-select-option>
            </en-select>
          </div>
        </section>

        ${
          this.activeSection === 'generations'
            ? filteredGens.length === 0
              ? html`
                <section class="empty-state" aria-label="No generations found">
                  <h2>
                    ${
                      this.records.length === 0
                        ? 'No generations archived yet'
                        : 'No generations match your current filter'
                    }
                  </h2>
                  <p>
                    ${
                      this.records.length === 0
                        ? 'Generate an image from Form Studio, Canvas Studio, or Multi-Canvas Studio and it will appear here automatically with full provenance and palette history.'
                        : 'Try clearing your search query or switching back to All Surfaces.'
                    }
                  </p>
                  <div class="empty-links">
                    ${
                      this.records.length > 0
                        ? html`
                          <en-button
                            size="small"
                            variant="primary"
                            @click=${() => {
                              this.surfaceFilter = 'all';
                              this.searchQuery = '';
                            }}
                          >
                            Reset Filters
                          </en-button>
                        `
                        : html`
                          <a class="provenance-link" href="/boards">Open Multi-Canvas Studio →</a>
                          <a class="provenance-link" href="/canvas">Open Canvas Studio →</a>
                          <a class="provenance-link" href="/">Open Form Studio →</a>
                        `
                    }
                  </div>
                </section>
              `
              : html`
                <section class="gallery-grid" aria-label="Generated images gallery">
                  ${filteredGens.map((rec) => this.#renderGenerationCard(rec))}
                </section>
              `
            : this.activeSection === 'boards'
              ? boards.length === 0
                ? html`
                  <section class="empty-state" aria-label="No boards found">
                    <h2>
                      ${allBoards.length === 0 ? 'No boards yet' : 'No boards match your search'}
                    </h2>
                    <p>
                      ${
                        allBoards.length === 0
                          ? 'Create artboards in Multi-Canvas Studio and they will be listed here with their generations, prompt summary, and lineage.'
                          : 'Try a different search term, or clear the search to see every board.'
                      }
                    </p>
                    <div class="empty-links">
                      <a class="provenance-link" href="/boards">Open Multi-Canvas Studio →</a>
                    </div>
                  </section>
                `
                : html`
                  <section class="gallery-grid" aria-label="Boards library">
                    ${boards.map((entry) => this.#renderBoardCard(entry))}
                  </section>
                `
              : activeAssets.length === 0
                ? html`
                <section class="empty-state" aria-label="No elements found">
                  <h2>No ${activeSectionLabel} found</h2>
                  <p>
                    Create or save ${activeSectionLabel} in Multi-Canvas Studio or promote from
                    Harvest to track and reuse them across canvases with reverse provenance.
                  </p>
                  <div class="empty-links">
                    <a class="provenance-link" href="/boards">Open Multi-Canvas Studio →</a>
                  </div>
                </section>
              `
                : html`
                <section class="gallery-grid" aria-label=${`${activeSectionLabel} library`}>
                  ${activeAssets.map((entry) => this.#renderAssetCard(entry))}
                </section>
              `
        }
      </main>

      ${this.#renderProvenanceDrawer()}
      ${this.#renderOpenDialogs()}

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

      ${this.#renderSeedEditorDialog()}

      <ideogram-seed-propagation-dialog
        .open=${this.propOpen}
        .previousSeed=${this.propPrevSeed}
        .updatedSeed=${this.propNextSeed}
        .consumers=${this.propConsumers}
        .ollamaStatus=${this.ollamaStatus}
        @seed-propagation-cancel=${() => {
          this.#closePropagationDialog();
        }}
        @seed-propagation-complete=${() => {
          const name = this.propNextSeed?.name ?? 'seed';
          this.#closePropagationDialog();
          void this.#loadAllData();
          this.announcement = `Propagated updates for "${name}".`;
        }}
      ></ideogram-seed-propagation-dialog>

      <div class="sr-only" role="status" aria-live="polite">${this.announcement}</div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-generations-app': IdeogramGenerationsApp;
  }
}
