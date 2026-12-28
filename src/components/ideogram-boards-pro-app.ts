/**
 * Boards Pro (`<ideogram-boards-pro-app>`) — minimalist, full-bleed infinite tabletop at
 * `/boards-pro` centered on the Make → Remix → Compare → Learn loop.
 *
 * Shares 100% of `MultiBoardCanvasDocument` IndexedDB storage and `/elements` provenance with
 * `/boards` while eliminating permanent sidebars and API/JSON chrome.
 */
import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { serializeDraftToFormData } from '../form/ideogram-form-codec.js';
import {
  materializeReferencePlateFile,
  resolveReferencePlateInfo,
} from '../harvest/reference-plate-client.js';
import { canApplySeedKind } from '../schema/elements-registry.js';
import type { HarvestDrawerSource } from '../schema/harvest-types.js';
import type {
  AspectRatioPreset,
  DiffusionBearModelsStatus,
  GenerationJobStatusResponse,
  IdeogramIntrospectionPackage,
} from '../schema/ideogram-types.js';
import type { OllamaServiceStatus } from '../server/ollama-client.js';
import type { SeedMergeKind } from '../server/seed-merge-engine.js';
import {
  abstractSceneToDraft,
  computeBoardInsights,
  crossPollinateScenes,
  draftToAbstractScene,
  lookPresetToSpec,
  planVariationMatrix,
} from '../state/abstract-scene-adapter.js';
import type {
  AbstractCraftLevel,
  AbstractIdeaKind,
  AbstractLookPreset,
  BoardRecipeInsight,
} from '../state/abstract-scene-model.js';
import { buildCanvasProHref } from '../state/generation-routing.js';
import {
  type IdeogramBoardsInitialBootstrap,
  type IdeogramBoardsSnapshot,
  IdeogramBoardsStore,
  makeBoardId,
} from '../state/ideogram-boards-store.js';
import { SeedMergeController, type SeedMergePreviewState } from '../state/seed-merge-controller.js';
import {
  type CharacterTargetCandidate,
  extractSeedMergePayload,
  findPreviousSingletonEntry,
  listCharacterTargetCandidates,
} from '../state/seed-propagation.js';
import {
  archiveGenerationToStorage,
  type BoardArtboardRecord,
  listMultiBoardCanvases,
  listSharedPaletteItems,
  listStoredGenerations,
  loadActiveBoardCanvasId,
  loadBoardsUiPreferences,
  type SharedPaletteItem,
  type StylePaletteAssetItem,
  saveActiveBoardCanvasId,
  saveMultiBoardCanvas,
  saveSharedPaletteItem,
  subscribeWorkspaceStorageChanges,
} from '../state/workspace-storage.js';
import { attachCanvasPinchZoom } from './canvas-pinch-zoom.js';
import { renderStudioIcon } from './studio-icons.js';

export class IdeogramBoardsProApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    ideaPaletteOpen: { state: true },
    ideaPalettePinned: { state: true },
    compareOpen: { state: true },
    matrixOpen: { state: true },
    hideArchived: { state: true },
    highlightedIds: { state: true },
    hoveredArtboardId: { state: true },
    altHeld: { state: true },
    liftedLook: { state: true },
    toastMessage: { state: true },
    harvestDrawerOpen: { state: true },
    harvestDrawerSource: { state: true },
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
  declare ideaPaletteOpen: boolean;
  declare ideaPalettePinned: boolean;
  declare compareOpen: boolean;
  declare matrixOpen: boolean;
  declare hideArchived: boolean;
  declare highlightedIds: readonly string[];
  declare hoveredArtboardId: string | null;
  declare altHeld: boolean;
  declare liftedLook: { readonly name: string; readonly artboardId: string } | null;
  declare toastMessage: string | null;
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
  #ollamaPollTimer: ReturnType<typeof setInterval> | null = null;
  #hydrated = false;
  #unsubscribeStorage: (() => void) | null = null;
  #persistTimer: ReturnType<typeof setTimeout> | null = null;
  #toastTimer: ReturnType<typeof setTimeout> | null = null;
  #dragArtboard: {
    readonly id: string;
    readonly startX: number;
    readonly startY: number;
    readonly origX: number;
    readonly origY: number;
  } | null = null;
  #panState: {
    readonly startX: number;
    readonly startY: number;
    readonly origPanX: number;
    readonly origPanY: number;
  } | null = null;

  #lastHarvestTrigger: HTMLElement | null = null;

  constructor() {
    super();
    this.#store = new IdeogramBoardsStore();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
    this.#seedMergeController = new SeedMergeController({
      onBusyChange: (busy) => this.#store.setSeedMergeBusy(busy),
    });
    this.ideaPaletteOpen = false;
    this.ideaPalettePinned = false;
    this.compareOpen = false;
    this.matrixOpen = false;
    this.hideArchived = false;
    this.highlightedIds = [];
    this.hoveredArtboardId = null;
    this.altHeld = false;
    this.liftedLook = null;
    this.toastMessage = null;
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
  }

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100dvh;
      max-block-size: 100dvh;
      overflow: hidden;
      background: var(--en-color-canvas);
      color: var(--en-color-text);
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
    }

    .topbar {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.65rem;
      min-block-size: 2.75rem;
      padding: 0 0.75rem;
      background: color-mix(in srgb, var(--en-color-surface) 92%, transparent);
      border-bottom: 1px solid var(--en-color-line);
      z-index: 30;
    }

    .topbar-left,
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 0.45rem;
      min-inline-size: 0;
    }

    .board-select {
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.8rem;
      font-weight: 600;
      padding: 0.24rem 0.5rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      max-inline-size: 14rem;
    }

    .tabletop {
      flex: 1 1 auto;
      position: relative;
      overflow: hidden;
      min-block-size: 0;
      background:
        radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--en-color-text) 9%, transparent) 1px, transparent 0)
          0 0 / 24px 24px,
        var(--en-color-canvas);
      user-select: none;
      cursor: grab;
    }

    .tabletop:active {
      cursor: grabbing;
    }

    .world {
      position: absolute;
      inset-block-start: 0;
      inset-inline-start: 0;
      transform-origin: 0 0;
    }

    .lineage-svg {
      position: absolute;
      inset-block-start: 0;
      inset-inline-start: 0;
      overflow: visible;
      pointer-events: none;
      z-index: 1;
    }

    .frame-card {
      position: absolute;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
      cursor: pointer;
      z-index: 2;
      transition: opacity 150ms ease;
    }

    .frame-card[data-archived='true'] {
      opacity: 0.42;
    }

    .frame-card[data-dimmed='true'] {
      opacity: 0.28;
    }

    .frame-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      padding: 0 0.15rem;
      font-size: 0.78rem;
      font-weight: 600;
      color: var(--en-color-text-muted);
    }

    .frame-card[data-selected='true'] .frame-head {
      color: var(--en-color-text);
    }

    .frame-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .frame-star {
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--en-color-text-muted);
      font-size: 0.9rem;
      cursor: pointer;
      padding: 0.1rem 0.25rem;
      border-radius: 999px;
      opacity: 0;
      transition: opacity 140ms ease, color 140ms ease;
    }

    .frame-card:hover .frame-star,
    .frame-card[data-selected='true'] .frame-star,
    .frame-star[aria-pressed='true'] {
      opacity: 1;
    }

    .frame-star[aria-pressed='true'] {
      color: #f59e0b;
    }

    .frame-surface {
      position: relative;
      border-radius: 0.6rem;
      overflow: hidden;
      background: var(--en-color-surface-raised);
      border: 2px solid color-mix(in srgb, var(--en-color-text) 10%, var(--en-color-line));
      box-shadow: 0 12px 32px color-mix(in srgb, #000 22%, transparent);
      display: grid;
      place-items: center;
      transition: border-color 140ms ease, box-shadow 140ms ease;
    }

    .frame-card[data-selected='true'] .frame-surface {
      border-color: var(--en-color-action, #2563eb);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--en-color-action, #2563eb) 28%, transparent);
    }

    .frame-card[data-highlighted='true'] .frame-surface {
      border-color: #f59e0b;
      box-shadow: 0 0 0 3px color-mix(in srgb, #f59e0b 32%, transparent);
    }

    .frame-surface img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      display: block;
      pointer-events: none;
    }

    .frame-draft-preview {
      padding: 1rem;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      inline-size: 100%;
      block-size: 100%;
      box-sizing: border-box;
      justify-content: space-between;
      background: linear-gradient(
        150deg,
        var(--en-color-surface-subtle),
        var(--en-color-surface-raised)
      );
    }

    .frame-draft-concept {
      font-size: 0.82rem;
      line-height: 1.4;
      color: var(--en-color-text);
      display: -webkit-box;
      -webkit-line-clamp: 5;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .frame-draft-meta {
      font-size: 0.72rem;
      color: var(--en-color-text-muted);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
    }

    .floating-dock-wrap {
      position: absolute;
      inset-inline: 0;
      inset-block-end: 0.9rem;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.45rem;
      pointer-events: none;
      z-index: 25;
    }

    .floating-dock-wrap > * {
      pointer-events: auto;
    }

    .pill-bar {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.35rem;
      padding: 0.38rem 0.55rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--en-color-surface-raised) 86%, transparent);
      backdrop-filter: blur(18px) saturate(165%);
      -webkit-backdrop-filter: blur(18px) saturate(165%);
      border: 1px solid color-mix(in srgb, var(--en-color-text) 12%, var(--en-color-line));
      box-shadow: 0 10px 28px color-mix(in srgb, #000 24%, transparent);
    }

    .floating-zoom {
      position: absolute;
      inset-inline-start: 0.85rem;
      inset-block-end: 1rem;
      z-index: 24;
    }

    .insights-list {
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      inline-size: min(320px, 84vw);
    }

    .insight-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.4rem 0.5rem;
      border-radius: 0.45rem;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-subtle);
      font-size: 0.76rem;
    }

    .overflow-menu {
      display: flex;
      flex-direction: column;
      gap: 0.2rem;
      min-inline-size: 185px;
    }

    .overflow-link {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.35rem 0.5rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      color: var(--en-color-text);
      text-decoration: none;
      font-size: 0.78rem;
      font-weight: 550;
    }

    .overflow-link:hover {
      background: color-mix(in srgb, var(--en-color-text) 7%, transparent);
    }

    .toast {
      position: fixed;
      inset-block-start: 3.4rem;
      inset-inline-end: 0.9rem;
      z-index: 90;
      padding: 0.45rem 0.75rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--en-color-surface-raised) 92%, transparent);
      backdrop-filter: blur(14px);
      border: 1px solid var(--en-color-line);
      font-size: 0.76rem;
      font-weight: 600;
      box-shadow: 0 8px 24px color-mix(in srgb, #000 22%, transparent);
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
      window.addEventListener('keydown', this.#onKeyDown);
      window.addEventListener('keyup', this.#onKeyUp);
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
          void this.#mergeExternalBoards();
        }
      });
      void this.#refreshOllamaStatus();
      this.#ollamaPollTimer = setInterval(() => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          void this.#refreshOllamaStatus();
        }
      }, 30_000);
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#observer.dispose();
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.#onKeyDown);
      window.removeEventListener('keyup', this.#onKeyUp);
    }
    this.#detachPinchZoom?.();
    this.#detachPinchZoom = null;
    this.#unsubscribeStorage?.();
    this.#unsubscribeStorage = null;
    if (this.#persistTimer) clearTimeout(this.#persistTimer);
    if (this.#toastTimer) clearTimeout(this.#toastTimer);
    if (this.#ollamaPollTimer) clearInterval(this.#ollamaPollTimer);
    this.#ollamaPollTimer = null;
    this.#seedMergeController.cancel();
  }

  async #refreshOllamaStatus(): Promise<void> {
    try {
      const res = await fetch('/api/ollama/status');
      if (res.ok) {
        const ollama = (await res.json()) as OllamaServiceStatus;
        this.#store.setOllamaStatus(ollama);
      }
    } catch {
      // Non-fatal: keep last known status.
    }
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
    this.#seedMergeArtboardId = artboardId;
    const promise = this.#seedMergeController.propose({
      target: {
        seedId: item.id,
        kind: item.kind as SeedMergeKind,
        name: payload.name,
        descriptor: payload.descriptor,
        ...(payload.colorPalette ? { colorPalette: payload.colorPalette } : {}),
        mode: prevSingleton ? 'replace' : 'apply',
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
    await promise;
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
    this.#schedulePersist();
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

  async #handleJitApply(
    item: SharedPaletteItem,
    artboardId: string,
    mode: 'element' | 'modifier' = 'element',
  ): Promise<void> {
    const snap = this.#store.snapshot.get();
    const isLlmModifier =
      mode === 'modifier' ||
      item.kind === 'location' ||
      item.kind === 'composition' ||
      item.kind === 'time_of_day' ||
      item.kind === 'season';

    if (isLlmModifier) {
      const gate = canApplySeedKind(item.kind, 'llm-merge', snap.ollamaStatus);
      if (!gate.allowed) {
        this.#showToast(gate.reason ?? 'Ollama offline.');
        return;
      }
      const ab = snap.activeCanvas.artboards.find((a) => a.id === artboardId);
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
          await this.#startSeedMerge(item, artboardId, autoTargetElementId);
          return;
        }
        this.charPickerItem = item;
        this.charPickerCandidates = candidates;
        this.charPickerSelectedId = candidates[0]!.element.id;
        this.charPickerArtboardId = artboardId;
        this.charPickerOpen = true;
        return;
      }
      await this.#startSeedMerge(item, artboardId);
      return;
    }

    const applied = this.#store.applyPaletteItemToArtboards(item, [artboardId]);
    if (applied > 0) {
      if (resolveReferencePlateInfo(item)?.enabled) {
        void materializeReferencePlateFile(item).then((file) => {
          if (!file) return;
          this.#attachRefPlateFileToArtboard(artboardId, file);
        });
      }
      this.#schedulePersist();
      this.#showToast(`Applied "${item.name}".`);
    }
  }

  protected override firstUpdated(): void {
    void this.#hydrateClientState();
  }

  #showToast(msg: string): void {
    this.toastMessage = msg;
    if (this.#toastTimer) clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => {
      this.toastMessage = null;
    }, 2600);
  }

  async #hydrateClientState(): Promise<void> {
    if (typeof window === 'undefined') return;
    const boardsPrefs = loadBoardsUiPreferences();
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

  async #mergeExternalBoards(): Promise<void> {
    if (!this.#hydrated) return;
    const canvases = await listMultiBoardCanvases();
    this.#store.applyExternalCanvasUpdates(canvases);
  }

  #schedulePersist(): void {
    if (!this.#hydrated) return;
    if (this.#persistTimer) clearTimeout(this.#persistTimer);
    this.#persistTimer = setTimeout(() => {
      const active = this.#store.snapshot.get().activeCanvas;
      void saveMultiBoardCanvas(active);
      saveActiveBoardCanvasId(active.id);
    }, 220);
  }

  async refreshServiceStatuses(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    try {
      const res = await fetch('/api/models');
      if (res.ok) {
        const status = (await res.json()) as DiffusionBearModelsStatus;
        this.#store.setModelsStatus(status);
      }
    } catch {
      // Non-fatal
    }
  }

  readonly #onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Alt') this.altHeld = true;
    const target = e.composedPath()[0] as HTMLElement | undefined;
    const isInput =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        this.#store.redo();
      } else {
        this.#store.undo();
      }
      this.#schedulePersist();
      return;
    }

    if (isInput) return;

    if (e.key === '/' || e.key.toLowerCase() === 'i') {
      e.preventDefault();
      this.ideaPaletteOpen = !this.ideaPaletteOpen;
      return;
    }

    if (e.key.toLowerCase() === 'c') {
      const selected = this.#store.snapshot.get().selectedArtboardIds;
      if (selected.length >= 2) {
        e.preventDefault();
        this.compareOpen = !this.compareOpen;
      }
      return;
    }

    if (e.key.toLowerCase() === 's') {
      const primary = this.#store.snapshot.get().primaryArtboard;
      if (primary) {
        e.preventDefault();
        this.#toggleStar(primary.id);
      }
      return;
    }

    if (e.key === 'Escape') {
      if (this.compareOpen) {
        this.compareOpen = false;
      } else if (this.ideaPaletteOpen && !this.ideaPalettePinned) {
        this.ideaPaletteOpen = false;
      } else if (this.liftedLook) {
        this.liftedLook = null;
      } else {
        this.#store.clearSelection();
      }
    }
  };

  readonly #onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === 'Alt') this.altHeld = false;
  };

  #toggleStar(artboardId: string): void {
    this.#store.updateArtboardAbstractMeta(artboardId, 'Toggle winner star', (prev) => ({
      ...prev,
      rating: prev.rating === 'starred' ? null : 'starred',
    }));
    this.#schedulePersist();
  }

  #toggleArchive(artboardId: string): void {
    this.#store.updateArtboardAbstractMeta(artboardId, 'Toggle archive', (prev) => ({
      ...prev,
      rating: prev.rating === 'archived' ? null : 'archived',
    }));
    this.#schedulePersist();
  }

  #mutatePrimaryScene(
    label: string,
    updater: (
      scene: ReturnType<typeof draftToAbstractScene>,
    ) => ReturnType<typeof draftToAbstractScene>,
  ): void {
    const primary = this.#store.snapshot.get().primaryArtboard;
    if (!primary) return;
    const current = draftToAbstractScene(primary.draft, primary.abstractMeta);
    const next = updater(current);
    const compiled = abstractSceneToDraft(next, primary.draft);
    this.#store.updateArtboardDraft(primary.id, label, () => compiled.draft);
    this.#store.updateArtboardAbstractMeta(primary.id, label, (prev) => ({
      ...prev,
      lookPresetId: compiled.lookPresetId,
      mutedIdeas: compiled.mutedIdeas,
    }));
    this.#schedulePersist();
  }

  async #renderArtboards(artboardIds: readonly string[]): Promise<void> {
    const snap = this.#store.snapshot.get();
    for (const artboardId of artboardIds) {
      const ab = snap.activeCanvas.artboards.find((a) => a.id === artboardId);
      if (!ab) continue;
      this.#store.setArtboardRunState(artboardId, {
        phase: 'submitting',
        jobId: null,
        progress: null,
        errorMessage: null,
      });

      try {
        const refPlateFiles = this.#attachedRefPlateFilesByArtboard.get(artboardId) ?? [];
        const draftToSubmit =
          refPlateFiles.length > 0 && ab.draft.operation === 'generate'
            ? { ...ab.draft, operation: 'remix' as const }
            : ab.draft;
        const formData = serializeDraftToFormData(draftToSubmit, {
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
          body: formData,
        });
        const payload = (await res.json()) as {
          readonly jobId?: string;
          readonly result?: IdeogramIntrospectionPackage;
          readonly error?: string;
        };
        if (!res.ok) throw new Error(payload.error ?? `Render failed (${res.status}).`);

        let finalPkg = payload.result;
        if (!finalPkg && payload.jobId) {
          for (let attempt = 0; attempt < 90; attempt += 1) {
            await new Promise((r) => setTimeout(r, 500));
            const pollRes = await fetch(`/api/jobs/${encodeURIComponent(payload.jobId)}`);
            const pollData = (await pollRes.json()) as GenerationJobStatusResponse & {
              readonly result?: IdeogramIntrospectionPackage;
            };
            if (pollData.status === 'done' && pollData.result) {
              finalPkg = pollData.result;
              break;
            }
            if (pollData.status === 'error' || pollData.status === 'cancelled') {
              throw new Error(pollData.error ?? 'Render failed.');
            }
          }
        }
        if (!finalPkg) throw new Error('Render timed out.');

        const stored = await archiveGenerationToStorage(
          finalPkg,
          ab.draft,
          'boards',
          this.#store.buildProvenanceForArtboard(ab.id),
        );

        this.#store.recordArtboardGeneration(
          ab.id,
          finalPkg,
          stored.imageDataUrl || finalPkg.imageUrl,
        );
        this.#store.setArtboardRunState(artboardId, {
          phase: 'done',
          jobId: finalPkg.jobId,
          progress: 1,
          errorMessage: null,
        });
        this.#schedulePersist();
        this.#showToast(`Rendered "${ab.title}".`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Render failed.';
        this.#store.setArtboardRunState(artboardId, {
          phase: 'failed',
          jobId: null,
          progress: null,
          errorMessage: msg,
        });
        this.#showToast(msg);
      }
    }
  }

  #handleVariationMatrix(detail: {
    readonly lookIds: readonly string[];
    readonly formats: readonly Exclude<AspectRatioPreset, 'custom'>[];
  }): void {
    const snap = this.#store.snapshot.get();
    const base = snap.primaryArtboard ?? snap.activeCanvas.artboards[0];
    if (!base) return;
    const matrixGroupId = makeBoardId('mx');
    const planned = planVariationMatrix(
      base.title,
      base.draft,
      base.abstractMeta,
      detail,
      matrixGroupId,
    );
    const now = new Date().toISOString();
    const startX = base.x + 480;
    const startY = base.y;
    const newRecords: BoardArtboardRecord[] = planned.map((item) => ({
      id: makeBoardId('ab'),
      title: item.title,
      x: startX + item.col * 460,
      y: startY + item.row * 540,
      draft: item.draft,
      tags: [...base.tags],
      latestGenerationId: null,
      latestImageUrl: null,
      latestSeed: null,
      paletteItemIds: [...base.paletteItemIds],
      remixedFromArtboardId: base.id,
      abstractMeta: item.abstractMeta,
      createdAt: now,
      updatedAt: now,
    }));
    this.#store.addArtboardsBatch('Create variation matrix', newRecords);
    this.matrixOpen = false;
    this.#schedulePersist();
    this.#showToast(`Created ${newRecords.length} variation frames.`);
  }

  #handleCrossPollinate(): void {
    const snap = this.#store.snapshot.get();
    const selected = snap.activeCanvas.artboards.filter((a) =>
      snap.selectedArtboardIds.includes(a.id),
    );
    if (selected.length < 2) return;
    const a = selected[0]!;
    const b = selected[1]!;
    const sceneA = draftToAbstractScene(a.draft, a.abstractMeta);
    const sceneB = draftToAbstractScene(b.draft, b.abstractMeta);

    const hybrid = crossPollinateScenes({
      subjectsSource: { title: a.title, scene: sceneA, draft: a.draft },
      lookSource: { title: b.title, scene: sceneB },
      paletteSource: { title: b.title, scene: sceneB },
      backdropSource: { title: a.title, scene: sceneA },
    });
    const now = new Date().toISOString();
    const record: BoardArtboardRecord = {
      id: makeBoardId('ab'),
      title: hybrid.title,
      x: Math.max(a.x, b.x) + 460,
      y: Math.round((a.y + b.y) / 2),
      draft: hybrid.draft,
      tags: [...new Set([...a.tags, ...b.tags])],
      latestGenerationId: null,
      latestImageUrl: null,
      latestSeed: null,
      paletteItemIds: [],
      remixedFromArtboardId: a.id,
      abstractMeta: hybrid.abstractMeta,
      createdAt: now,
      updatedAt: now,
    };
    this.#store.addArtboardsBatch('Cross-pollinate remix', [record]);
    this.#schedulePersist();
    this.#showToast(`Cross-pollinated "${hybrid.title}".`);
  }

  #liftLookFromPrimary(): void {
    const primary = this.#store.snapshot.get().primaryArtboard;
    if (!primary) return;
    const scene = draftToAbstractScene(primary.draft, primary.abstractMeta);
    this.liftedLook = { name: scene.look.name, artboardId: primary.id };
    this.#showToast(`Lifted "${scene.look.name}" — click any frame to stamp.`);
  }

  #stampLiftedLook(targetId: string): void {
    if (!this.liftedLook) return;
    const snap = this.#store.snapshot.get();
    const src = snap.activeCanvas.artboards.find((a) => a.id === this.liftedLook?.artboardId);
    const dst = snap.activeCanvas.artboards.find((a) => a.id === targetId);
    if (!src || !dst) return;
    const srcScene = draftToAbstractScene(src.draft, src.abstractMeta);
    const dstScene = draftToAbstractScene(dst.draft, dst.abstractMeta);
    const compiled = abstractSceneToDraft(
      { ...dstScene, look: srcScene.look, palette: [...srcScene.palette] },
      dst.draft,
    );
    this.#store.updateArtboardDraft(dst.id, `Stamp ${srcScene.look.name}`, () => compiled.draft);
    this.#store.updateArtboardAbstractMeta(dst.id, `Stamp ${srcScene.look.name}`, (prev) => ({
      ...prev,
      lookPresetId: compiled.lookPresetId,
    }));
    this.#schedulePersist();
    this.#showToast(`Stamped "${srcScene.look.name}" onto "${dst.title}".`);
  }

  async #harvestFrameLook(artboardId: string): Promise<void> {
    const snap = this.#store.snapshot.get();
    const ab = snap.activeCanvas.artboards.find((a) => a.id === artboardId);
    if (!ab) return;
    const scene = draftToAbstractScene(ab.draft, ab.abstractMeta);
    await saveSharedPaletteItem({
      kind: 'style',
      name: `${ab.title} Look`,
      tags: [scene.look.branch],
      canvasScopeId: null,
      origin: {
        surface: 'boards',
        canvasId: snap.activeCanvas.id,
        canvasName: snap.activeCanvas.name,
        artboardId: ab.id,
        artboardTitle: ab.title,
      },
      styleBranch: scene.look.branch,
      aesthetics: scene.look.aesthetics,
      lighting: scene.look.lighting,
      photo: scene.look.branch === 'photo' ? scene.look.signature : '',
      medium: scene.look.medium,
      artStyle: scene.look.branch === 'art_style' ? scene.look.signature : '',
      colorPalette: [...scene.palette],
    });
    await this.#refreshSharedAssets();
    this.#showToast(`Harvested "${ab.title} Look" to Elements.`);
  }

  async #harvestInsight(insight: BoardRecipeInsight): Promise<void> {
    const firstId = insight.matchingArtboardIds[0];
    if (!firstId) return;
    if (insight.kind === 'palette' && insight.previewColors) {
      const snap = this.#store.snapshot.get();
      await saveSharedPaletteItem({
        kind: 'color-palette',
        name: `${snap.activeCanvas.name} Winning Palette`,
        tags: ['winner', 'palette'],
        canvasScopeId: null,
        origin: {
          surface: 'boards',
          canvasId: snap.activeCanvas.id,
          canvasName: snap.activeCanvas.name,
        },
        colors: [...insight.previewColors],
      });
      await this.#refreshSharedAssets();
      this.#showToast('Harvested winning palette to Elements.');
      return;
    }
    await this.#harvestFrameLook(firstId);
  }

  #onTabletopPointerDown(e: PointerEvent): void {
    const target = e.target as HTMLElement;
    if (
      target.closest('.frame-card') ||
      target.closest('.floating-dock-wrap') ||
      target.closest('.floating-zoom')
    ) {
      return;
    }
    this.#store.clearSelection();
    this.highlightedIds = [];
    const vp = this.#store.snapshot.get().activeCanvas.viewport;
    this.#panState = {
      startX: e.clientX,
      startY: e.clientY,
      origPanX: vp.panX,
      origPanY: vp.panY,
    };
  }

  #onTabletopPointerMove(e: PointerEvent): void {
    const vp = this.#store.snapshot.get().activeCanvas.viewport;
    if (this.#dragArtboard) {
      const dx = (e.clientX - this.#dragArtboard.startX) / vp.zoom;
      const dy = (e.clientY - this.#dragArtboard.startY) / vp.zoom;
      this.#store.moveArtboards({
        [this.#dragArtboard.id]: {
          x: Math.round(this.#dragArtboard.origX + dx),
          y: Math.round(this.#dragArtboard.origY + dy),
        },
      });
      return;
    }
    if (this.#panState) {
      this.#store.setViewport({
        zoom: vp.zoom,
        panX: this.#panState.origPanX + (e.clientX - this.#panState.startX),
        panY: this.#panState.origPanY + (e.clientY - this.#panState.startY),
      });
    }
  }

  #onTabletopPointerUp(): void {
    if (this.#dragArtboard) {
      this.#dragArtboard = null;
      this.#schedulePersist();
    }
    if (this.#panState) {
      this.#panState = null;
      this.#schedulePersist();
    }
  }

  #frameDimensions(ab: BoardArtboardRecord): { readonly w: number; readonly h: number } {
    const rw = Number.parseInt(ab.draft.generation.width, 10) || 1024;
    const rh = Number.parseInt(ab.draft.generation.height, 10) || 1024;
    const scale = 360 / Math.max(rw, rh);
    return { w: Math.round(rw * scale), h: Math.round(rh * scale) };
  }

  #renderLineageThreads(artboards: readonly BoardArtboardRecord[]): TemplateResult {
    const focusId =
      this.hoveredArtboardId ?? this.#store.snapshot.get().primaryArtboard?.id ?? null;
    if (!this.altHeld && !focusId) return html``;

    const byId = new Map(artboards.map((a) => [a.id, a]));
    const lines: {
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }[] = [];
    for (const ab of artboards) {
      if (!ab.remixedFromArtboardId) continue;
      if (!this.altHeld && ab.id !== focusId && ab.remixedFromArtboardId !== focusId) continue;
      const parent = byId.get(ab.remixedFromArtboardId);
      if (!parent) continue;
      const pDim = this.#frameDimensions(parent);
      const cDim = this.#frameDimensions(ab);
      lines.push({
        x1: parent.x + pDim.w / 2,
        y1: parent.y + pDim.h / 2 + 24,
        x2: ab.x + cDim.w / 2,
        y2: ab.y + cDim.h / 2 + 24,
      });
    }
    if (lines.length === 0) return html``;
    return html`
      <svg class="lineage-svg" width="1" height="1" aria-hidden="true">
        ${lines.map(
          (l) => html`
            <line
              x1=${l.x1}
              y1=${l.y1}
              x2=${l.x2}
              y2=${l.y2}
              stroke="var(--en-color-action, #2563eb)"
              stroke-width="2"
              stroke-dasharray="5 5"
              opacity="0.65"
            />
          `,
        )}
      </svg>
    `;
  }

  protected override render(): TemplateResult {
    const snap = this.#store.snapshot.get();
    const activeCanvas = snap.activeCanvas;
    const visibleArtboards = this.hideArchived
      ? activeCanvas.artboards.filter((a) => a.abstractMeta?.rating !== 'archived')
      : activeCanvas.artboards;
    const selectedArtboards = activeCanvas.artboards.filter((a) =>
      snap.selectedArtboardIds.includes(a.id),
    );
    const primary = snap.primaryArtboard;
    const primaryScene = primary ? draftToAbstractScene(primary.draft, primary.abstractMeta) : null;
    const starredCount = activeCanvas.artboards.filter(
      (a) => a.abstractMeta?.rating === 'starred',
    ).length;
    const insights = computeBoardInsights(activeCanvas.artboards);
    const savedStyles = snap.savedPaletteItems.filter(
      (i): i is StylePaletteAssetItem => i.kind === 'style',
    );
    const savedPalettes = snap.savedPaletteItems.filter((i) => i.kind === 'color-palette');
    const savedBackgrounds = snap.savedPaletteItems.filter((i) => i.kind === 'background');
    const apiBoardHref = `/boards?canvasId=${encodeURIComponent(activeCanvas.id)}`;

    return html`
      <header class="topbar">
        <h1 class="sr-only">Boards Pro</h1>
        <div class="topbar-left">
          <ideogram-surface-nav active="boards-pro"></ideogram-surface-nav>
          <select
            class="board-select"
            aria-label="Active board"
            .value=${activeCanvas.id}
            @change=${(e: Event) => {
              const id = (e.target as HTMLSelectElement).value;
              this.#store.switchCanvas(id);
              saveActiveBoardCanvasId(id);
            }}
          >
            ${snap.canvases.map(
              (c) =>
                html`<option value=${c.id} ?selected=${c.id === activeCanvas.id}>${c.name}</option>`,
            )}
          </select>
          ${
            starredCount > 0
              ? html`
                  <en-button
                    id="boards-pro-insights-trigger"
                    size="small"
                    variant="secondary"
                    data-winners-badge
                  >
                    ★ ${starredCount} Winner${starredCount === 1 ? '' : 's'}
                  </en-button>
                  <en-popover
                    for="boards-pro-insights-trigger"
                    label="Board Recipe Insights"
                    placement="bottom-start"
                    arrow
                  >
                    <div class="insights-list">
                      ${insights.map(
                        (ins) => html`
                          <div class="insight-row">
                            <span>
                              <strong>${ins.count}/${ins.totalStarred}</strong> ${ins.label}
                            </span>
                            <div style="display:flex;gap:0.25rem;">
                              <en-button
                                size="small"
                                variant="secondary"
                                @click=${() => {
                                  this.highlightedIds = ins.matchingArtboardIds;
                                }}
                              >
                                Highlight
                              </en-button>
                              <en-button
                                size="small"
                                variant="primary"
                                data-harvest-insight
                                @click=${() => void this.#harvestInsight(ins)}
                              >
                                Save to Elements
                              </en-button>
                            </div>
                          </div>
                        `,
                      )}
                    </div>
                  </en-popover>
                `
              : nothing
          }
        </div>

        <div class="topbar-right">
          ${
            this.liftedLook
              ? html`
                  <en-button
                    size="small"
                    variant="primary"
                    @click=${() => {
                      this.liftedLook = null;
                    }}
                  >
                    Stamping: ${this.liftedLook.name} ×
                  </en-button>
                `
              : nothing
          }

          <en-button-group>
            <en-button
              size="small"
              variant="secondary"
              icon-only
              ?disabled=${!snap.canUndo}
              aria-label="Undo"
              @click=${() => {
                this.#store.undo();
                this.#schedulePersist();
              }}
            >
              <en-icon slot="prefix" name="undo" size="inherit"></en-icon>
              <span slot="label">Undo</span>
            </en-button>
            <en-button
              size="small"
              variant="secondary"
              icon-only
              ?disabled=${!snap.canRedo}
              @click=${() => {
                this.#store.redo();
                this.#schedulePersist();
              }}
            >
              <en-icon slot="prefix" name="redo" size="inherit"></en-icon>
              <span slot="label">Redo</span>
            </en-button>
          </en-button-group>

          <en-button
            id="boards-pro-overflow-btn"
            size="small"
            variant="secondary"
            aria-label="More board options"
          >
            ⋯
          </en-button>
          <en-popover for="boards-pro-overflow-btn" label="Board options" placement="bottom-end" arrow>
            <div class="overflow-menu">
              <button
                type="button"
                class="overflow-link"
                style="border:0;background:transparent;cursor:pointer;text-align:start;"
                @click=${() => {
                  this.hideArchived = !this.hideArchived;
                }}
              >
                <span>${this.hideArchived ? 'Show Archived Frames' : 'Hide Archived Frames'}</span>
              </button>
              <a class="overflow-link" href=${apiBoardHref} data-escape-api="boards">
                Open in API Boards →
              </a>
              <a class="overflow-link" href="/canvas" data-escape-api="canvas">
                Open in API Canvas →
              </a>
              <a class="overflow-link" href="/" data-escape-api="form">
                Open in Form Studio →
              </a>
            </div>
          </en-popover>
        </div>
      </header>

      <main
        class="tabletop"
        data-boards-pro-tabletop
        @pointerdown=${this.#onTabletopPointerDown}
        @pointermove=${this.#onTabletopPointerMove}
        @pointerup=${this.#onTabletopPointerUp}
      >
        <div
          class="world"
          style=${`transform:translate(${activeCanvas.viewport.panX}px, ${activeCanvas.viewport.panY}px) scale(${activeCanvas.viewport.zoom});`}
        >
          ${this.#renderLineageThreads(visibleArtboards)}

          ${visibleArtboards.map((ab) => {
            const { w, h } = this.#frameDimensions(ab);
            const selected = snap.selectedArtboardIds.includes(ab.id);
            const starred = ab.abstractMeta?.rating === 'starred';
            const archived = ab.abstractMeta?.rating === 'archived';
            const highlighted = this.highlightedIds.includes(ab.id);
            const dimmed = this.highlightedIds.length > 0 && !highlighted;
            const scene = draftToAbstractScene(ab.draft, ab.abstractMeta);

            return html`
              <article
                class="frame-card"
                data-pro-frame=${ab.id}
                data-selected=${selected ? 'true' : 'false'}
                data-starred=${starred ? 'true' : 'false'}
                data-archived=${archived ? 'true' : 'false'}
                data-highlighted=${highlighted ? 'true' : 'false'}
                data-dimmed=${dimmed ? 'true' : 'false'}
                style=${`inset-inline-start:${ab.x}px;inset-block-start:${ab.y}px;inline-size:${w}px;`}
                @pointerenter=${() => {
                  this.hoveredArtboardId = ab.id;
                }}
                @pointerleave=${() => {
                  if (this.hoveredArtboardId === ab.id) this.hoveredArtboardId = null;
                }}
                @pointerdown=${(e: PointerEvent) => {
                  e.stopPropagation();
                  if (this.liftedLook) {
                    this.#stampLiftedLook(ab.id);
                    return;
                  }
                  if (e.shiftKey || e.metaKey || e.ctrlKey) {
                    this.#store.selectArtboard(ab.id, { additive: true });
                  } else if (!selected) {
                    this.#store.selectArtboard(ab.id);
                  }
                  this.#dragArtboard = {
                    id: ab.id,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: ab.x,
                    origY: ab.y,
                  };
                }}
              >
                <div class="frame-head">
                  <span class="frame-title">${ab.title}</span>
                  <button
                    type="button"
                    class="frame-star"
                    data-star-btn=${ab.id}
                    aria-label=${starred ? `Unstar ${ab.title}` : `Star ${ab.title} as winner`}
                    aria-pressed=${starred ? 'true' : 'false'}
                    @pointerdown=${(e: Event) => e.stopPropagation()}
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      this.#toggleStar(ab.id);
                    }}
                  >
                    ${starred ? '★' : '☆'}
                  </button>
                </div>

                <div class="frame-surface" style=${`inline-size:${w}px;block-size:${h}px;`}>
                  ${
                    ab.latestImageUrl
                      ? html`<img src=${ab.latestImageUrl} alt=${ab.title} />`
                      : html`
                          <div class="frame-draft-preview">
                            <div class="frame-draft-concept">
                              ${scene.concept || 'Untitled concept — click to direct.'}
                            </div>
                            <div class="frame-draft-meta">
                              <span>${scene.look.name}</span>
                              <span>${scene.format}</span>
                            </div>
                          </div>
                        `
                  }
                </div>
              </article>
            `;
          })}
        </div>

        <div class="floating-zoom">
          <ideogram-zoom-controls
            .zoom=${activeCanvas.viewport.zoom}
            @zoom-out=${() =>
              this.#store.setViewport({
                ...activeCanvas.viewport,
                zoom: activeCanvas.viewport.zoom - 0.15,
              })}
            @zoom-in=${() =>
              this.#store.setViewport({
                ...activeCanvas.viewport,
                zoom: activeCanvas.viewport.zoom + 0.15,
              })}
            @zoom-reset=${() => this.#store.setViewport({ ...activeCanvas.viewport, zoom: 1 })}
            @zoom-fit-all=${() => {
              const stage = this.renderRoot.querySelector<HTMLElement>('.tabletop');
              if (stage) {
                this.#store.fitAllArtboards(stage.clientWidth, stage.clientHeight);
                this.#schedulePersist();
              }
            }}
          ></ideogram-zoom-controls>
        </div>

        <div class="floating-dock-wrap">
          ${
            selectedArtboards.length >= 2
              ? html`
                  <div class="pill-bar" role="toolbar" aria-label="Multi-frame actions" data-multi-frame-bar>
                    <en-badge variant="accent">${selectedArtboards.length} selected</en-badge>
                    <en-button
                      size="small"
                      variant="primary"
                      data-open-compare
                      @click=${() => {
                        this.compareOpen = true;
                      }}
                    >
                      Compare (C)
                    </en-button>
                    <en-button
                      size="small"
                      variant="secondary"
                      data-cross-pollinate
                      @click=${this.#handleCrossPollinate}
                    >
                      Cross-Pollinate
                    </en-button>
                    <en-button
                      size="small"
                      variant="secondary"
                      @click=${() => {
                        this.#store.packArtboardsIntoGrid(3);
                        this.#schedulePersist();
                      }}
                    >
                      Tidy Grid
                    </en-button>
                    <en-button
                      size="small"
                      variant="secondary"
                      @click=${() => void this.#renderArtboards(snap.selectedArtboardIds)}
                    >
                      Batch Render
                    </en-button>
                  </div>
                `
              : primary && primaryScene
                ? html`
                    <div class="pill-bar" role="toolbar" aria-label="Frame quick actions" data-single-frame-bar>
                      <en-button
                        size="small"
                        variant=${primary.abstractMeta?.rating === 'starred' ? 'primary' : 'secondary'}
                        @click=${() => this.#toggleStar(primary.id)}
                      >
                        ${primary.abstractMeta?.rating === 'starred' ? '★ Winner' : '☆ Star'}
                      </en-button>
                      <en-button
                        size="small"
                        variant="secondary"
                        data-open-matrix
                        @click=${() => {
                          this.matrixOpen = true;
                        }}
                      >
                        Variation Matrix…
                      </en-button>
                      <en-button
                        size="small"
                        variant="secondary"
                        data-lift-look
                        @click=${this.#liftLookFromPrimary}
                      >
                        Lift Look
                      </en-button>
                      <en-button
                        size="small"
                        variant="secondary"
                        data-harvest-trigger
                        @click=${(e: Event) => {
                          this.#lastHarvestTrigger = e.currentTarget as HTMLElement | null;
                          this.harvestDrawerSource = {
                            title: primary.title,
                            imageUrl: primary.latestImageUrl ?? null,
                            draft: primary.draft,
                            provenance: {
                              surface: 'boards',
                              canvasId: activeCanvas.id,
                              canvasName: activeCanvas.name,
                              artboardId: primary.id,
                              artboardTitle: primary.title,
                              ...(primary.latestGenerationId
                                ? { generationId: primary.latestGenerationId }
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
                        @click=${() => {
                          this.#store.duplicateArtboards([primary.id]);
                          this.#schedulePersist();
                        }}
                      >
                        Duplicate
                      </en-button>
                      <a
                        class="overflow-link"
                        style="padding:0.2rem 0.5rem;"
                        href=${buildCanvasProHref({ canvasId: activeCanvas.id, artboardId: primary.id })}
                      >
                        Open in Canvas Pro →
                      </a>
                      <en-button
                        size="small"
                        variant="secondary"
                        @click=${() => this.#toggleArchive(primary.id)}
                      >
                        ${primary.abstractMeta?.rating === 'archived' ? 'Restore' : 'Archive'}
                      </en-button>
                    </div>

                    <ideogram-floating-composer
                      .scene=${primaryScene}
                      .busy=${
                        snap.artboardRunStates[primary.id]?.phase === 'submitting' ||
                        snap.artboardRunStates[primary.id]?.phase === 'polling'
                      }
                      .savedStyles=${savedStyles}
                      .savedPalettes=${savedPalettes}
                      .savedBackgrounds=${savedBackgrounds}
                      @concept-change=${(e: CustomEvent<{ concept: string }>) =>
                        this.#mutatePrimaryScene('Edit concept', (s) => ({
                          ...s,
                          concept: e.detail.concept,
                        }))}
                      @look-preset-select=${(e: CustomEvent<{ preset: AbstractLookPreset }>) =>
                        this.#mutatePrimaryScene(`Apply ${e.detail.preset.name}`, (s) => ({
                          ...s,
                          look: lookPresetToSpec(e.detail.preset),
                        }))}
                      @saved-style-select=${(e: CustomEvent<{ style: StylePaletteAssetItem }>) => {
                        const st = e.detail.style;
                        this.#mutatePrimaryScene(`Apply ${st.name}`, (s) => ({
                          ...s,
                          look: {
                            presetId: 'custom',
                            name: st.name,
                            branch: st.styleBranch,
                            aesthetics: st.aesthetics,
                            lighting: st.lighting,
                            medium: st.medium,
                            signature: st.styleBranch === 'photo' ? st.photo : st.artStyle,
                          },
                        }));
                      }}
                      @lighting-select=${(e: CustomEvent<{ lighting: string }>) =>
                        this.#mutatePrimaryScene('Change lighting', (s) => ({
                          ...s,
                          look: { ...s.look, lighting: e.detail.lighting },
                        }))}
                      @backdrop-change=${(e: CustomEvent<{ backdrop: string }>) =>
                        this.#mutatePrimaryScene('Edit backdrop', (s) => ({
                          ...s,
                          backdrop: e.detail.backdrop,
                        }))}
                      @palette-change=${(e: CustomEvent<{ colors: readonly string[] }>) =>
                        this.#mutatePrimaryScene('Update palette', (s) => ({
                          ...s,
                          palette: [...e.detail.colors],
                        }))}
                      @format-change=${(e: CustomEvent<{ format: AspectRatioPreset }>) =>
                        this.#mutatePrimaryScene(`Format ${e.detail.format}`, (s) => ({
                          ...s,
                          format: e.detail.format,
                        }))}
                      @craft-change=${(e: CustomEvent<{ craft: AbstractCraftLevel }>) =>
                        this.#mutatePrimaryScene(`Craft ${e.detail.craft}`, (s) => ({
                          ...s,
                          craft: e.detail.craft,
                        }))}
                      @lock-variation-change=${(e: CustomEvent<{ locked: boolean }>) =>
                        this.#mutatePrimaryScene('Lock variation', (s) => ({
                          ...s,
                          lockVariation: e.detail.locked,
                        }))}
                      @open-idea-palette=${() => {
                        this.ideaPaletteOpen = !this.ideaPaletteOpen;
                      }}
                      @save-look-request=${() => void this.#harvestFrameLook(primary.id)}
                      @render-request=${() => void this.#renderArtboards([primary.id])}
                    ></ideogram-floating-composer>
                  `
                : html`
                    <div class="pill-bar" role="toolbar" aria-label="Tabletop actions" data-rest-bar>
                      <en-button
                        size="small"
                        variant="primary"
                        data-add-frame
                        @click=${() => {
                          this.#store.addArtboard();
                          this.#schedulePersist();
                        }}
                      >
                        ${renderStudioIcon('plus', { slot: 'prefix' })}
                        <span slot="label">New Frame</span>
                      </en-button>
                      <en-button
                        size="small"
                        variant="secondary"
                        data-open-matrix
                        @click=${() => {
                          this.matrixOpen = true;
                        }}
                      >
                        Variation Matrix…
                      </en-button>
                      <en-button
                        size="small"
                        variant="secondary"
                        @click=${() => {
                          this.ideaPaletteOpen = !this.ideaPaletteOpen;
                        }}
                      >
                        Ideas (/)
                      </en-button>
                      <en-button
                        size="small"
                        variant="secondary"
                        @click=${() => {
                          this.#store.packArtboardsIntoGrid(3);
                          this.#schedulePersist();
                        }}
                      >
                        Tidy Grid
                      </en-button>
                    </div>
                  `
          }
        </div>
      </main>

      <ideogram-jit-idea-palette
        ?open=${this.ideaPaletteOpen}
        ?pinned=${this.ideaPalettePinned}
        .items=${snap.savedPaletteItems}
        @close-palette=${() => {
          this.ideaPaletteOpen = false;
        }}
        @toggle-pin-palette=${() => {
          this.ideaPalettePinned = !this.ideaPalettePinned;
        }}
        @create-quick-idea=${(e: CustomEvent<{ kind: AbstractIdeaKind; text: string }>) => {
          if (!primary) return;
          this.#mutatePrimaryScene(`Add ${e.detail.text}`, (s) => ({
            ...s,
            ideas: [
              ...s.ideas,
              {
                id: makeBoardId('idea'),
                kind: e.detail.kind,
                label: e.detail.text.slice(0, 28),
                description: e.detail.text,
                copyText: e.detail.kind === 'copy' ? e.detail.text : '',
                placed: true,
                bounds: { top: 28, left: 26, width: 48, height: 44 },
                colors: [],
                muted: false,
              },
            ],
          }));
        }}
        @apply-palette-item=${(
          e: CustomEvent<{ item: SharedPaletteItem; mode?: 'element' | 'modifier' }>,
        ) => {
          if (!primary) return;
          void this.#handleJitApply(e.detail.item, primary.id, e.detail.mode);
        }}
        .ollamaStatus=${snap.ollamaStatus}
      ></ideogram-jit-idea-palette>

      <ideogram-compare-loupe
        ?open=${this.compareOpen}
        .artboards=${selectedArtboards}
        @close-compare=${() => {
          this.compareOpen = false;
        }}
        @toggle-star-frame=${(e: CustomEvent<{ artboardId: string }>) =>
          this.#toggleStar(e.detail.artboardId)}
        @harvest-frame-look=${(e: CustomEvent<{ artboardId: string }>) =>
          void this.#harvestFrameLook(e.detail.artboardId)}
      ></ideogram-compare-loupe>

      <ideogram-variation-matrix-dialog
        ?open=${this.matrixOpen}
        .baseTitle=${primary?.title ?? activeCanvas.artboards[0]?.title ?? 'Frame'}
        @close-variation-matrix=${() => {
          this.matrixOpen = false;
        }}
        @confirm-variation-matrix=${(
          e: CustomEvent<{
            lookIds: readonly string[];
            formats: readonly Exclude<AspectRatioPreset, 'custom'>[];
          }>,
        ) => this.#handleVariationMatrix(e.detail)}
      ></ideogram-variation-matrix-dialog>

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

      ${this.toastMessage ? html`<div class="toast" role="status">${this.toastMessage}</div>` : nothing}
      <span class="sr-only" role="status" aria-live="polite">${snap.announcement}</span>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-boards-pro-app': IdeogramBoardsProApp;
  }
}
