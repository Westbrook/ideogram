/**
 * Canvas Pro (`<ideogram-canvas-pro-app>`) — full-bleed, artwork-first single-image studio
 * at `/canvas-pro`. Abstracts away Ideogram 4.6 Dev API structure behind composable Ideas,
 * Looks, Backdrops, and Palettes with zero permanent sidebars and just-in-time controls.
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
import { abstractIdeaToElementDraft } from '../state/abstract-scene-adapter.js';
import type {
  AbstractCraftLevel,
  AbstractIdeaKind,
  AbstractIdeaRegion,
  AbstractLookPreset,
  AbstractRegionBounds,
} from '../state/abstract-scene-model.js';
import {
  type BoardLinkSyncState,
  BoardPromptSyncController,
  resolveBoardPromptLinkFromSearch,
  stripBoardLinkParamsFromUrl,
} from '../state/board-prompt-link.js';
import {
  type CanvasProSnapshot,
  type IdeogramCanvasProBootstrap,
  IdeogramCanvasProStore,
} from '../state/ideogram-canvas-pro-store.js';
import { SeedMergeController, type SeedMergePreviewState } from '../state/seed-merge-controller.js';
import {
  type CharacterTargetCandidate,
  extractSeedMergePayload,
  findPreviousSingletonEntry,
  listCharacterTargetCandidates,
} from '../state/seed-propagation.js';
import {
  archiveGenerationToStorage,
  extractDraftColors,
  listSharedPaletteItems,
  listStoredGenerations,
  loadActiveCanvasSession,
  type SharedPaletteItem,
  type StylePaletteAssetItem,
  saveActiveCanvasSession,
  saveSharedPaletteItem,
  subscribeWorkspaceStorageChanges,
} from '../state/workspace-storage.js';
import { attachCanvasPinchZoom } from './canvas-pinch-zoom.js';

export class IdeogramCanvasProApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    ideaPaletteOpen: { state: true },
    ideaPalettePinned: { state: true },
    peeling: { state: true },
    refineWithSnapback: { state: true },
    toastMessage: { state: true },
    boardSyncState: { state: true },
    harvestDrawerOpen: { state: true },
    harvestDrawerSource: { state: true },
    seedMergePhase: { state: true },
    seedMergePreview: { state: true },
    seedMergeError: { state: true },
    charPickerOpen: { state: true },
    charPickerItem: { state: true },
    charPickerCandidates: { state: true },
    charPickerSelectedId: { state: true },
  };

  declare bootstrap?: IdeogramCanvasProBootstrap;
  declare ideaPaletteOpen: boolean;
  declare ideaPalettePinned: boolean;
  declare peeling: boolean;
  declare refineWithSnapback: boolean;
  declare toastMessage: string | null;
  declare boardSyncState: BoardLinkSyncState;
  declare harvestDrawerOpen: boolean;
  declare harvestDrawerSource: HarvestDrawerSource | null;
  declare seedMergePhase: 'idle' | 'proposing' | 'previewing' | 'applying' | 'error';
  declare seedMergePreview: SeedMergePreviewState | null;
  declare seedMergeError: string;
  declare charPickerOpen: boolean;
  declare charPickerItem: SharedPaletteItem | null;
  declare charPickerCandidates: readonly CharacterTargetCandidate[];
  declare charPickerSelectedId: string;

  #store: IdeogramCanvasProStore;
  #observer: SignalController<CanvasProSnapshot>;
  #seedMergeController: SeedMergeController;
  #attachedRefPlateFiles: File[] = [];
  #boardLink: BoardPromptSyncController | null = null;
  #hydrated = false;
  #unsubscribeStorage: (() => void) | null = null;
  #toastTimer: ReturnType<typeof setTimeout> | null = null;
  #ollamaPollTimer: ReturnType<typeof setInterval> | null = null;
  #lastPersistedSavedAt = '';
  #lastHarvestTrigger: HTMLElement | null = null;

  constructor() {
    super();
    this.#store = new IdeogramCanvasProStore();
    this.#observer = new SignalController(this, () => this.#store.snapshot.get());
    this.#seedMergeController = new SeedMergeController({
      onBusyChange: (busy) => this.#store.setSeedMergeBusy(busy),
    });
    this.ideaPaletteOpen = false;
    this.ideaPalettePinned = false;
    this.peeling = false;
    this.refineWithSnapback = false;
    this.toastMessage = null;
    this.boardSyncState = 'synced';
    this.harvestDrawerOpen = false;
    this.harvestDrawerSource = null;
    this.seedMergePhase = 'idle';
    this.seedMergePreview = null;
    this.seedMergeError = '';
    this.charPickerOpen = false;
    this.charPickerItem = null;
    this.charPickerCandidates = [];
    this.charPickerSelectedId = '';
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
      gap: 0.5rem;
      min-inline-size: 0;
    }

    .title-input {
      border: 1px solid transparent;
      background: transparent;
      color: var(--en-color-text);
      font: inherit;
      font-size: 0.84rem;
      font-weight: 650;
      padding: 0.22rem 0.45rem;
      border-radius: var(--en-radius-control, 0.3125rem);
      inline-size: clamp(8rem, 18vw, 15rem);
      min-inline-size: 0;
    }

    .title-input:hover {
      border-color: var(--en-color-line);
    }

    .title-input:focus-visible {
      outline: 2px solid var(--en-color-action, #2563eb);
      background: var(--en-color-surface-raised);
    }

    .main-stage {
      flex: 1 1 auto;
      position: relative;
      min-block-size: 0;
      overflow: hidden;
    }

    .floating-composer-wrap {
      position: absolute;
      inset-inline: 0;
      inset-block-end: 0.9rem;
      display: flex;
      justify-content: center;
      pointer-events: none;
      z-index: 25;
    }

    .floating-composer-wrap > * {
      pointer-events: auto;
    }

    .floating-zoom {
      position: absolute;
      inset-inline-start: 0.85rem;
      inset-block-end: 1rem;
      z-index: 24;
    }

    .toast {
      position: fixed;
      inset-block-start: 3.4rem;
      inset-inline-end: 0.9rem;
      z-index: 60;
      padding: 0.45rem 0.75rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--en-color-surface-raised) 92%, transparent);
      backdrop-filter: blur(14px);
      border: 1px solid var(--en-color-line);
      font-size: 0.76rem;
      font-weight: 600;
      box-shadow: 0 8px 24px color-mix(in srgb, #000 22%, transparent);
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

    .sr-only {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    @media (max-width: 760px) {
      .floating-zoom {
        display: none;
      }
    }
  `;

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('bootstrap') && this.bootstrap && !this.#hydrated) {
      this.#store = new IdeogramCanvasProStore(this.bootstrap);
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
        getZoom: () => this.#store.snapshot.get().zoom,
        setZoom: (nextZoom) => this.#store.setZoom(nextZoom),
      });
      this.#unsubscribeStorage = subscribeWorkspaceStorageChanges((topic) => {
        if (topic === 'palette' || topic === 'generations') {
          void this.#refreshLibrary();
        } else if (topic === 'session') {
          const latest = loadActiveCanvasSession();
          if (latest?.draft && latest.savedAt !== this.#lastPersistedSavedAt) {
            this.#lastPersistedSavedAt = latest.savedAt;
            this.#store.hydrateFromDraft({
              title:
                latest.draft.caption.highLevelDescription.slice(0, 40) || 'Untitled Composition',
              draft: latest.draft,
              meta: latest.abstractMeta,
            });
            this.#store.setAppliedSeeds(latest.appliedSeeds ?? []);
          }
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
    this.#boardLink?.dispose();
    this.#boardLink = null;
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

  async #startSeedMerge(item: SharedPaletteItem, targetElementId?: string): Promise<void> {
    const snap = this.#store.snapshot.get();
    const payload = extractSeedMergePayload(item);
    const prevSingleton = findPreviousSingletonEntry(snap.appliedSeeds, item.kind);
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
      draft: snap.draft,
      draftRevision: snap.draftRevision,
      allowBboxSuggestions: item.kind === 'composition',
    });
    this.#syncSeedMergeState();
    await promise;
    this.#syncSeedMergeState();
  }

  #acceptSeedMerge(): void {
    const accepted = this.#seedMergeController.buildAcceptedDraft();
    if (!accepted) return;
    const { target, attachReferenceImage } = accepted.preview;
    this.#store.applySeedMergeResult(accepted.draft, {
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
        this.#attachedRefPlateFiles = [
          ...this.#attachedRefPlateFiles.filter((f) => f.name !== file.name),
          file,
        ];
      });
    }
    this.#persistSession();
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
      if (item.kind === 'costume') {
        const { candidates, autoTargetElementId } = listCharacterTargetCandidates({
          draft: snap.draft,
          appliedSeeds: snap.appliedSeeds,
          abstractIdeas: snap.scene.ideas,
        });
        if (candidates.length === 0) {
          this.#showToast(
            'Add a character or object idea first before applying a costume modifier.',
          );
          return;
        }
        if (autoTargetElementId) {
          await this.#startSeedMerge(item, autoTargetElementId);
          return;
        }
        this.charPickerItem = item;
        this.charPickerCandidates = candidates;
        this.charPickerSelectedId = candidates[0]!.element.id;
        this.charPickerOpen = true;
        return;
      }
      await this.#startSeedMerge(item);
      return;
    }

    if (this.#store.applySharedPaletteItem(item)) {
      if (resolveReferencePlateInfo(item)?.enabled) {
        void materializeReferencePlateFile(item).then((file) => {
          if (!file) return;
          this.#attachedRefPlateFiles = [
            ...this.#attachedRefPlateFiles.filter((f) => f.name !== file.name),
            file,
          ];
        });
      }
      this.#persistSession();
    }
  }

  protected override firstUpdated(): void {
    if (this.bootstrap?.ollamaStatus) {
      this.#store.setOllamaStatus(this.bootstrap.ollamaStatus);
    }
    void this.#hydrateClientState();
  }

  #showToast(msg: string): void {
    this.toastMessage = msg;
    if (this.#toastTimer) clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => {
      this.toastMessage = null;
    }, 2600);
  }

  async #refreshLibrary(): Promise<void> {
    const items = await listSharedPaletteItems();
    this.#store.setPaletteItems(items);
  }

  async #hydrateClientState(): Promise<void> {
    if (typeof window === 'undefined') return;
    const [paletteItems, generations] = await Promise.all([
      listSharedPaletteItems(),
      listStoredGenerations(),
    ]);
    if (!this.isConnected) return;
    this.#store.setPaletteItems(paletteItems);

    const resolvedBoardLink = await resolveBoardPromptLinkFromSearch(window.location.search);
    if (!this.isConnected) return;
    if (resolvedBoardLink) {
      this.#boardLink = new BoardPromptSyncController(
        resolvedBoardLink.link,
        resolvedBoardLink.artboard.draft,
        (state) => {
          this.boardSyncState = state;
        },
      );
      this.boardSyncState = 'synced';
      const relatedTakes = generations
        .filter((g) => g.provenance?.artboardId === resolvedBoardLink.link.artboardId)
        .map((g) => ({
          id: g.id,
          imageUrl: g.imageDataUrl || g.introspection.imageUrl,
          label: resolvedBoardLink.link.artboardTitle,
          seed: g.introspection.seed ?? null,
          createdAt: g.createdAt,
          record: g,
        }));
      this.#store.hydrateFromDraft({
        title: resolvedBoardLink.link.artboardTitle,
        draft: resolvedBoardLink.artboard.draft,
        meta: resolvedBoardLink.artboard.abstractMeta,
        takes: relatedTakes,
      });
      this.#store.setAppliedSeeds(resolvedBoardLink.artboard.appliedSeeds ?? []);
      this.#hydrated = true;
      return;
    }

    const searchParams = new URLSearchParams(window.location.search);
    const generationId = this.bootstrap?.initialGenerationId ?? searchParams.get('generationId');
    if (generationId) {
      const record = generations.find((g) => g.id === generationId);
      if (record) {
        this.#store.hydrateFromDraft({
          title: record.draftAtSubmission.caption.highLevelDescription.slice(0, 42) || 'Generation',
          draft: record.draftAtSubmission,
          takes: [
            {
              id: record.id,
              imageUrl: record.imageDataUrl || record.introspection.imageUrl,
              label: 'Loaded generation',
              seed: record.introspection.seed ?? null,
              createdAt: record.createdAt,
              record,
            },
          ],
        });
        this.#hydrated = true;
        return;
      }
    }

    const session = loadActiveCanvasSession();
    if (session?.draft) {
      const matchedGeneration = session.activeFrameId
        ? generations.find((g) => g.id === session.activeFrameId)
        : null;
      const recentTakes = matchedGeneration
        ? [matchedGeneration].map((g) => ({
            id: g.id,
            imageUrl: g.imageDataUrl || g.introspection.imageUrl,
            label: g.draftAtSubmission.caption.highLevelDescription.slice(0, 32) || 'Take',
            seed: g.introspection.seed ?? null,
            createdAt: g.createdAt,
            record: g,
          }))
        : [];
      this.#lastPersistedSavedAt = session.savedAt;
      this.#store.hydrateFromDraft({
        title: session.draft.caption.highLevelDescription.slice(0, 40) || 'Untitled Composition',
        draft: session.draft,
        meta: session.abstractMeta,
        takes: recentTakes,
      });
      this.#store.setAppliedSeeds(session.appliedSeeds ?? []);
    }
    this.#hydrated = true;
  }

  #persistSession(): void {
    if (!this.#hydrated || typeof window === 'undefined') return;
    const snap = this.#store.snapshot.get();
    const existing = loadActiveCanvasSession();
    const savedAt = new Date().toISOString();
    this.#lastPersistedSavedAt = savedAt;
    saveActiveCanvasSession({
      version: 1,
      savedAt,
      presetId: existing?.presetId ?? 'custom',
      draft: snap.draft,
      activeFrameId: snap.activeTake?.id ?? null,
      activeSavedPromptId: existing?.activeSavedPromptId ?? null,
      selectionKind: 'scene',
      selectedElementId: snap.selectedIdeaId,
      inspectorTab: existing?.inspectorTab ?? 'design',
      placeholderOverride: existing?.placeholderOverride ?? 'auto',
      deconstructionMode: existing?.deconstructionMode ?? 'ghost-deconstruct',
      referenceAssets: existing?.referenceAssets ?? [],
      abstractMeta: snap.meta,
      appliedSeeds: snap.appliedSeeds,
    });
    this.#boardLink?.schedule(snap.draft);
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
      this.#persistSession();
      return;
    }

    if (isInput) return;

    if (e.key === '/' || e.key.toLowerCase() === 'i') {
      e.preventDefault();
      this.ideaPaletteOpen = !this.ideaPaletteOpen;
      if (this.ideaPaletteOpen) {
        void this.updateComplete.then(() => {
          const pal = this.renderRoot.querySelector('ideogram-jit-idea-palette');
          pal?.shadowRoot?.querySelector<HTMLInputElement>('[data-quick-idea-input]')?.focus();
        });
      }
      return;
    }

    if (e.key === '\\') {
      this.peeling = true;
      return;
    }

    if (e.key === 'Escape') {
      if (this.ideaPaletteOpen && !this.ideaPalettePinned) {
        this.ideaPaletteOpen = false;
      } else {
        this.#store.selectIdea(null);
      }
    }
  };

  readonly #onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === '\\') {
      this.peeling = false;
    }
  };

  async #handleRender(): Promise<void> {
    const snap = this.#store.snapshot.get();
    if (snap.busy) return;
    this.#store.setBusy(true);
    this.#store.setError(null);

    try {
      let draftToSubmit = snap.draft;
      let refFiles: File[] = [];

      if (this.refineWithSnapback && snap.activeTake?.imageUrl) {
        try {
          const imgRes = await fetch(snap.activeTake.imageUrl);
          if (imgRes.ok) {
            const blob = await imgRes.blob();
            if (blob.size > 0) {
              refFiles = [
                new File([blob], `${snap.activeTake.id}.png`, {
                  type: blob.type || 'image/png',
                }),
              ];
              const selectedIdea = snap.selectedIdeaId
                ? snap.scene.ideas.find((i) => i.id === snap.selectedIdeaId)
                : null;
              const changeDesc = selectedIdea
                ? selectedIdea.kind === 'copy'
                  ? `Update the text in image 1 to read "${selectedIdea.copyText ?? selectedIdea.label}" (${selectedIdea.description || 'matching the layout'}).`
                  : `Modify the ${selectedIdea.label} region in image 1: ${selectedIdea.description || selectedIdea.label}.`
                : `Apply the requested refinement to image 1: ${snap.scene.concept}.`;
              draftToSubmit = {
                ...snap.draft,
                operation: 'edit',
                generation: {
                  ...snap.draft.generation,
                  snapback: {
                    enabled: true,
                    changeThreshold: 15,
                    blur: 8,
                    feather: 60,
                    shadeMatch: true,
                    maskSource: selectedIdea ? 'selected-bboxes' : 'auto',
                  },
                },
                instruction: {
                  highLevelInstruction: changeDesc,
                  contentChanges: [
                    {
                      id: 'pro-refine-1',
                      type:
                        selectedIdea?.kind === 'copy'
                          ? 'text_reference:text_modify'
                          : 'object_reference:object_modify',
                      desc: changeDesc,
                    },
                  ],
                  contentPreserved: [
                    {
                      id: 'pro-preserve-1',
                      type: 'preserve',
                      desc: 'Keep every untouched subject, background detail, lighting, and framing from image 1 identical.',
                    },
                  ],
                  styleChanges: [],
                  stylePreserved: [
                    {
                      id: 'pro-style-preserve-1',
                      type: 'style_reference',
                      desc: 'Preserve the visual look, texture, and palette of image 1 outside the edited region.',
                    },
                  ],
                },
              };
            }
          }
        } catch {
          // Fall back to fresh T2I take if image fetch fails
        }
      }

      const allRefFiles = [...refFiles, ...this.#attachedRefPlateFiles];
      if (this.#attachedRefPlateFiles.length > 0 && draftToSubmit.operation === 'generate') {
        draftToSubmit = { ...draftToSubmit, operation: 'remix' };
      }
      const formData = serializeDraftToFormData(draftToSubmit, {
        ...(allRefFiles.length > 0
          ? {
              files: {
                referenceImages: allRefFiles,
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
        readonly status?: string;
        readonly jobId?: string;
        readonly result?: IdeogramIntrospectionPackage;
        readonly error?: string;
      };
      if (!res.ok) {
        throw new Error(payload.error ?? `Render failed (${res.status}).`);
      }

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
            throw new Error(pollData.error ?? 'Render cancelled or failed.');
          }
        }
      }

      if (!finalPkg) {
        throw new Error('Render timed out before returning an image.');
      }

      const stored = await archiveGenerationToStorage(finalPkg, snap.draft, 'canvas', {
        surface: 'canvas',
        ...(this.#boardLink ? this.#boardLink.provenance : {}),
        paletteItemsUsed: this.#store.buildPaletteItemsUsed(),
        colorsUsed: extractDraftColors(snap.draft),
        paletteColorsUsed: [...snap.draft.caption.colorPalette],
      });

      this.#store.prependTake({
        id: stored.id,
        imageUrl: stored.imageDataUrl || stored.introspection.imageUrl,
        label: snap.title,
        seed: stored.introspection.seed ?? null,
        createdAt: stored.createdAt,
        record: stored,
      });
      this.#persistSession();
      this.#showToast('Rendered & saved to Elements.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to render image.';
      this.#store.setError(message);
      this.#showToast(message);
    } finally {
      this.#store.setBusy(false);
    }
  }

  async #saveIdeaToElements(idea: AbstractIdeaRegion): Promise<void> {
    await saveSharedPaletteItem({
      kind: 'element',
      name: idea.label,
      tags: [idea.kind === 'copy' ? 'copy' : 'subject'],
      canvasScopeId: null,
      origin: { surface: 'canvas' },
      element: abstractIdeaToElementDraft(idea),
    });
    await this.#refreshLibrary();
    this.#showToast(`Saved "${idea.label}" to Elements.`);
  }

  async #saveCurrentLook(): Promise<void> {
    const { scene } = this.#store.snapshot.get();
    await saveSharedPaletteItem({
      kind: 'style',
      name: scene.look.name,
      tags: [scene.look.branch],
      canvasScopeId: null,
      origin: { surface: 'canvas' },
      styleBranch: scene.look.branch,
      aesthetics: scene.look.aesthetics,
      lighting: scene.look.lighting,
      photo: scene.look.branch === 'photo' ? scene.look.signature : '',
      medium: scene.look.medium,
      artStyle: scene.look.branch === 'art_style' ? scene.look.signature : '',
      colorPalette: [...scene.palette],
    });
    await this.#refreshLibrary();
    this.#showToast(`Saved look "${scene.look.name}" to Elements.`);
  }

  async #saveCurrentBackdrop(): Promise<void> {
    const { scene, title } = this.#store.snapshot.get();
    if (!scene.backdrop.trim()) return;
    await saveSharedPaletteItem({
      kind: 'background',
      name: `${title} Backdrop`,
      tags: ['backdrop'],
      canvasScopeId: null,
      origin: { surface: 'canvas' },
      background: scene.backdrop.trim(),
    });
    await this.#refreshLibrary();
    this.#showToast('Saved backdrop to Elements.');
  }

  async #saveCurrentPalette(): Promise<void> {
    const { scene, title } = this.#store.snapshot.get();
    if (scene.palette.length === 0) return;
    await saveSharedPaletteItem({
      kind: 'color-palette',
      name: `${title} Palette`,
      tags: ['palette'],
      canvasScopeId: null,
      origin: { surface: 'canvas' },
      colors: [...scene.palette],
    });
    await this.#refreshLibrary();
    this.#showToast('Saved palette to Elements.');
  }

  protected override render(): TemplateResult {
    const snap = this.#store.snapshot.get();
    const savedStyles = snap.paletteItems.filter(
      (i): i is StylePaletteAssetItem => i.kind === 'style',
    );
    const savedPalettes = snap.paletteItems.filter((i) => i.kind === 'color-palette');
    const savedBackgrounds = snap.paletteItems.filter((i) => i.kind === 'background');

    return html`
      <header class="topbar">
        <h1 class="sr-only">Canvas Pro</h1>
        <div class="topbar-left">
          <ideogram-surface-nav active="canvas-pro"></ideogram-surface-nav>
          <input
            type="text"
            class="title-input"
            aria-label="Composition title"
            .value=${snap.title}
            @input=${(e: Event) => {
              this.#store.setTitle((e.target as HTMLInputElement).value);
            }}
          />
          ${
            this.#boardLink
              ? html`
                  <ideogram-board-link-banner
                    .link=${this.#boardLink.link}
                    .syncState=${this.boardSyncState}
                    @detach-board-link=${() => {
                      this.#boardLink?.dispose();
                      this.#boardLink = null;
                      stripBoardLinkParamsFromUrl();
                      this.requestUpdate();
                    }}
                  ></ideogram-board-link-banner>
                `
              : nothing
          }
        </div>

        <div class="topbar-right">
          <en-button-group>
            <en-button
              size="small"
              variant="secondary"
              icon-only
              ?disabled=${!snap.canUndo}
              aria-label="Undo"
              title="Undo (⌘Z)"
              @click=${() => {
                this.#store.undo();
                this.#persistSession();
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
              title="Redo (⇧⌘Z)"
              @click=${() => {
                this.#store.redo();
                this.#persistSession();
              }}
            >
              <en-icon slot="prefix" name="redo" size="inherit"></en-icon>
              <span slot="label">Redo</span>
            </en-button>
          </en-button-group>

          ${
            snap.activeTake
              ? html`
                <en-toggle-button
                  id="canvas-pro-refine-toggle"
                  size="small"
                  ?pressed=${this.refineWithSnapback}
                  @en-change=${() => {
                    this.refineWithSnapback = !this.refineWithSnapback;
                  }}
                >
                  ${this.refineWithSnapback ? 'Refine: Snapback On' : 'Fresh Take'}
                </en-toggle-button>
              `
              : nothing
          }
          <en-button
            size="small"
            variant="secondary"
            data-harvest-trigger
            @click=${(e: Event) => {
              this.#lastHarvestTrigger = e.currentTarget as HTMLElement | null;
              this.harvestDrawerSource = {
                title:
                  snap.activeTake?.label ||
                  snap.draft.caption.highLevelDescription.slice(0, 48) ||
                  'Canvas Pro Frame',
                imageUrl: snap.activeTake?.imageUrl ?? null,
                draft: snap.draft,
                provenance: {
                  surface: 'canvas',
                  ...(snap.activeTake ? { generationId: snap.activeTake.id } : {}),
                },
              };
              this.harvestDrawerOpen = true;
            }}
          >
            Harvest
          </en-button>
          <en-button
            id="canvas-pro-overflow-btn"
            size="small"
            variant="secondary"
            aria-label="More studio options"
          >
            ⋯
          </en-button>
          <en-popover for="canvas-pro-overflow-btn" label="Studio links" placement="bottom-end" arrow>
            <div class="overflow-menu">
              <a class="overflow-link" href="/canvas" data-escape-api="canvas">
                Open in API Canvas →
              </a>
              <a class="overflow-link" href="/boards" data-escape-api="boards">
                Open in API Boards →
              </a>
              <a class="overflow-link" href="/" data-escape-api="form">
                Open in Form Studio →
              </a>
            </div>
          </en-popover>
        </div>
      </header>

      <main class="main-stage">
        <ideogram-canvas-pro-stage
          .scene=${snap.scene}
          .selectedIdeaId=${snap.selectedIdeaId}
          .activeTake=${snap.activeTake}
          .previousTake=${snap.previousTake}
          .takes=${snap.takes}
          .activeTakeIndex=${snap.activeTakeIndex}
          .zoom=${snap.zoom}
          .peeling=${this.peeling}
          @select-idea=${(e: CustomEvent<{ id: string | null }>) =>
            this.#store.selectIdea(e.detail.id)}
          @place-drawn-idea=${(
            e: CustomEvent<{ kind: AbstractIdeaKind; text: string; bounds: AbstractRegionBounds }>,
          ) => {
            this.#store.addIdea(e.detail);
            this.#persistSession();
          }}
          @move-idea-bounds=${(
            e: CustomEvent<{ id: string; bounds: AbstractRegionBounds; commit: boolean }>,
          ) => {
            this.#store.updateIdea(e.detail.id, { bounds: e.detail.bounds }, e.detail.commit);
            this.#persistSession();
          }}
          @edit-idea-text=${(e: CustomEvent<{ id: string; value: string }>) => {
            const target = snap.scene.ideas.find((i) => i.id === e.detail.id);
            if (!target) return;
            const label =
              e.detail.value.trim().slice(0, 28) || (target.kind === 'copy' ? 'Copy' : 'Subject');
            this.#store.updateIdea(
              e.detail.id,
              target.kind === 'copy'
                ? { copyText: e.detail.value, label }
                : { description: e.detail.value, label },
              false,
            );
            this.#persistSession();
          }}
          @toggle-mute-idea=${(e: CustomEvent<{ id: string }>) => {
            this.#store.toggleMuteIdea(e.detail.id);
            this.#persistSession();
          }}
          @duplicate-idea=${(e: CustomEvent<{ id: string }>) => {
            this.#store.duplicateIdea(e.detail.id);
            this.#persistSession();
          }}
          @delete-idea=${(e: CustomEvent<{ id: string }>) => {
            this.#store.removeIdea(e.detail.id);
            this.#persistSession();
          }}
          @save-idea-request=${(e: CustomEvent<{ idea: AbstractIdeaRegion }>) =>
            void this.#saveIdeaToElements(e.detail.idea)}
          @select-take=${(e: CustomEvent<{ index: number }>) =>
            this.#store.setActiveTakeIndex(e.detail.index)}
        ></ideogram-canvas-pro-stage>

        <div class="floating-zoom">
          <ideogram-zoom-controls
            .zoom=${snap.zoom}
            @zoom-out=${() => this.#store.setZoom(snap.zoom - 0.15)}
            @zoom-in=${() => this.#store.setZoom(snap.zoom + 0.15)}
            @zoom-reset=${() => this.#store.setZoom(1)}
            @zoom-fit-all=${() => this.#store.setZoom(1)}
          ></ideogram-zoom-controls>
        </div>

        <div class="floating-composer-wrap">
          <ideogram-floating-composer
            .scene=${snap.scene}
            .busy=${snap.busy}
            .savedStyles=${savedStyles}
            .savedPalettes=${savedPalettes}
            .savedBackgrounds=${savedBackgrounds}
            @concept-change=${(e: CustomEvent<{ concept: string }>) => {
              this.#store.setConcept(e.detail.concept);
              this.#persistSession();
            }}
            @look-preset-select=${(e: CustomEvent<{ preset: AbstractLookPreset }>) => {
              this.#store.applyLookPreset(e.detail.preset);
              this.#persistSession();
            }}
            @saved-style-select=${(e: CustomEvent<{ style: StylePaletteAssetItem }>) => {
              this.#store.applySavedStyle(e.detail.style);
              this.#persistSession();
            }}
            @lighting-select=${(e: CustomEvent<{ lighting: string }>) => {
              this.#store.setLighting(e.detail.lighting);
              this.#persistSession();
            }}
            @backdrop-change=${(e: CustomEvent<{ backdrop: string }>) => {
              this.#store.setBackdrop(e.detail.backdrop);
              this.#persistSession();
            }}
            @palette-change=${(e: CustomEvent<{ colors: readonly string[] }>) => {
              this.#store.setPalette(e.detail.colors);
              this.#persistSession();
            }}
            @format-change=${(e: CustomEvent<{ format: AspectRatioPreset }>) => {
              this.#store.setFormat(e.detail.format);
              this.#persistSession();
            }}
            @craft-change=${(e: CustomEvent<{ craft: AbstractCraftLevel }>) => {
              this.#store.setCraft(e.detail.craft);
              this.#persistSession();
            }}
            @lock-variation-change=${(e: CustomEvent<{ locked: boolean }>) => {
              this.#store.setLockVariation(e.detail.locked);
              this.#persistSession();
            }}
            @open-idea-palette=${() => {
              this.ideaPaletteOpen = !this.ideaPaletteOpen;
            }}
            @save-look-request=${() => void this.#saveCurrentLook()}
            @save-backdrop-request=${() => void this.#saveCurrentBackdrop()}
            @save-palette-request=${() => void this.#saveCurrentPalette()}
            @render-request=${() => void this.#handleRender()}
          ></ideogram-floating-composer>
        </div>

        <ideogram-jit-idea-palette
          ?open=${this.ideaPaletteOpen}
          ?pinned=${this.ideaPalettePinned}
          .items=${snap.paletteItems}
          .ollamaStatus=${snap.ollamaStatus}
          @close-palette=${() => {
            this.ideaPaletteOpen = false;
          }}
          @toggle-pin-palette=${() => {
            this.ideaPalettePinned = !this.ideaPalettePinned;
          }}
          @create-quick-idea=${(e: CustomEvent<{ kind: AbstractIdeaKind; text: string }>) => {
            this.#store.addIdea(e.detail);
            this.#persistSession();
          }}
          @apply-palette-item=${(
            e: CustomEvent<{ item: SharedPaletteItem; mode?: 'element' | 'modifier' }>,
          ) => {
            void this.#handleJitApply(e.detail.item, e.detail.mode);
          }}
        ></ideogram-jit-idea-palette>
      </main>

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
        .stale=${this.#seedMergeController.isStale(snap.draftRevision)}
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
              const targetId = this.charPickerSelectedId;
              this.charPickerOpen = false;
              if (item && targetId) {
                void this.#startSeedMerge(item, targetId);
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
    'ideogram-canvas-pro-app': IdeogramCanvasProApp;
  }
}
