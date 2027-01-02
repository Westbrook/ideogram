/**
 * Standalone `/harvest` Reference Board & Extraction Workbench (`<ideogram-harvest-app>`).
 *
 * Strictly SSR-safe: zero browser globals accessed at module evaluation time.
 * Coordinates:
 * - `IdeogramHarvestStore` (observed via `@en-reve/primitives` `SignalController`)
 * - `<ideogram-pasteboard-stage>` (WebGPU / Canvas2D spatial pasteboard + JIT DOM overlay)
 * - `<ideogram-harvest-inspector>` (Stage 0 metrics, JSON preview, promotion, Canvas links)
 * - `<ideogram-harvest-telemetry>` (two-tier request-granularity queue telemetry)
 * - `<ideogram-harvest-triage-drawer>` (bulk entity triage + `d1-omni` verification)
 * - Dual-mode backup: File System Access folder sync + portable `.harvest.zip`
 */
import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import type {
  HarvestStageEdge,
  HarvestStageElementSelection,
  HarvestStageGroup,
  HarvestStageNode,
  PasteboardSpotlightConfig,
} from '../canvas/pasteboard-types.js';
import {
  exportProjectToZipBlob,
  importProjectFromZipBlob,
  pickArchiveDirectory,
  supportsDirectoryPicker,
  syncProjectToDirectory,
} from '../harvest/harvest-archive.js';
import {
  promoteHarvestBackgroundToLibrary,
  promoteHarvestElementToLibrary,
  promoteHarvestEntityToLibrary,
  promoteHarvestPaletteToLibrary,
  promoteHarvestSidecarSeedToLibrary,
  promoteHarvestStyleToLibrary,
} from '../harvest/harvest-promotion.js';
import { ELEMENT_KIND_REGISTRY } from '../schema/elements-registry.js';
import type {
  HarvestCropRecipe,
  HarvestEntity,
  HarvestJobRecord,
  HarvestObservationRecord,
  HarvestProjectRecord,
  HarvestReferenceCard,
  VisionQueueSnapshot,
  VisionStatusResponse,
} from '../schema/harvest-types.js';
import { buildElementsHref } from '../state/generation-routing.js';
import {
  GEN_NODE_PREFIX,
  type HarvestFilterState,
  type HarvestInitialBootstrap,
  IdeogramHarvestStore,
  STUDIO_GENERATIONS_GROUP_ID,
} from '../state/ideogram-harvest-store.js';
import type { SharedPaletteItem } from '../state/workspace-storage.js';
import {
  acceptColorFieldChange,
  observeAcceptedChange,
  observeLiveDraftInput,
} from './change-events.js';
import type { IdeogramPasteboardStage } from './ideogram-pasteboard-stage.js';

interface HarvestViewSnapshot {
  readonly projects: readonly HarvestProjectRecord[];
  readonly activeProject: HarvestProjectRecord | null;
  readonly activeCollectionId: string | null;
  readonly cards: readonly HarvestReferenceCard[];
  readonly observationsByHash: ReadonlyMap<string, HarvestObservationRecord>;
  readonly entities: readonly HarvestEntity[];
  readonly activeEntities: readonly HarvestEntity[];
  readonly jobs: readonly HarvestJobRecord[];
  readonly visionStatus: VisionStatusResponse | null;
  readonly queueSnapshot: VisionQueueSnapshot | null;
  readonly selectedCardIds: ReadonlySet<string>;
  readonly selectedElementRef: HarvestStageElementSelection | null;
  readonly selectedEdgeId: string | null;
  readonly filter: HarvestFilterState;
  readonly addedJustNowIds: readonly string[];
  readonly alerts: readonly {
    readonly id: string;
    readonly variant: 'warning' | 'danger' | 'neutral';
    readonly message: string;
    readonly href?: string;
    readonly linkLabel?: string;
  }[];
  readonly loading: boolean;
  readonly projectedGroups: readonly HarvestStageGroup[];
  readonly projectedNodes: readonly HarvestStageNode[];
  readonly projectedEdges: readonly HarvestStageEdge[];
  readonly selectedSharedConnections: ReturnType<
    IdeogramHarvestStore['selectedSharedConnections']['get']
  >;
  readonly isTransientLensActive: boolean;
  readonly matchedGenerationCount: number;
  readonly selectedGenerationSnapshot: ReturnType<
    IdeogramHarvestStore['selectedGenerationSnapshot']['get']
  >;
  readonly spotlightConfig: PasteboardSpotlightConfig | null;
  readonly gpuIdle: boolean;
}

export class IdeogramHarvestApp extends LitElement {
  static override properties = {
    bootstrap: { attribute: false },
    _telemetryOpen: { state: true },
    _triageOpen: { state: true },
    _addedTrayExpanded: { state: true },
    _canSyncFolder: { state: true },
    _backupBusy: { state: true },
    _isDarkTheme: { state: true },
    _createDialogKind: { state: true },
    _createDialogName: { state: true },
  };

  declare bootstrap: HarvestInitialBootstrap | null;
  declare _telemetryOpen: boolean;
  declare _triageOpen: boolean;
  declare _addedTrayExpanded: boolean;
  declare _canSyncFolder: boolean;
  declare _backupBusy: boolean;
  declare _isDarkTheme: boolean;
  declare _createDialogKind: 'project' | 'collection' | null;
  declare _createDialogName: string;

  #store: IdeogramHarvestStore;
  #observer: SignalController<HarvestViewSnapshot>;
  #initialized = false;
  #pendingFocusItemId: string | null = null;
  #themeObserver: MutationObserver | null = null;

  constructor() {
    super();
    this.bootstrap = null;
    this._telemetryOpen = false;
    this._triageOpen = false;
    this._addedTrayExpanded = false;
    this._canSyncFolder = false;
    this._backupBusy = false;
    this._isDarkTheme = false;
    this._createDialogKind = null;
    this._createDialogName = '';
    this.#store = new IdeogramHarvestStore();
    this.#observer = new SignalController(this, () => this.#readSnapshot());
  }

  #readSnapshot(): HarvestViewSnapshot {
    return {
      projects: this.#store.projects.get(),
      activeProject: this.#store.activeProject.get(),
      activeCollectionId: this.#store.activeCollectionId.get(),
      cards: this.#store.cards.get(),
      observationsByHash: this.#store.observationsByHash.get(),
      entities: this.#store.entities.get(),
      activeEntities: this.#store.activeEntities.get(),
      jobs: this.#store.jobs.get(),
      visionStatus: this.#store.visionStatus.get(),
      queueSnapshot: this.#store.queueSnapshot.get(),
      selectedCardIds: this.#store.selectedCardIds.get(),
      selectedElementRef: this.#store.selectedElementRef.get(),
      selectedEdgeId: this.#store.selectedEdgeId.get(),
      filter: this.#store.filter.get(),
      addedJustNowIds: this.#store.addedJustNowIds.get(),
      alerts: this.#store.alerts.get(),
      loading: this.#store.loading.get(),
      projectedGroups: this.#store.projectedGroups.get(),
      projectedNodes: this.#store.projectedNodes.get(),
      projectedEdges: this.#store.projectedEdges.get(),
      selectedSharedConnections: this.#store.selectedSharedConnections.get(),
      isTransientLensActive: this.#store.isTransientLensActive.get(),
      matchedGenerationCount: this.#store.matchedGenerationSnapshots.get().length,
      selectedGenerationSnapshot: this.#store.selectedGenerationSnapshot.get(),
      spotlightConfig: this.#store.spotlightConfig.get(),
      gpuIdle: this.#store.gpuIdle.get(),
    };
  }

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      inline-size: 100%;
      block-size: 100dvh;
      overflow: hidden;
      background: var(--en-color-surface, #f8fafc);
      color: var(--en-color-text, #0f172a);
      font-family: var(--en-font-ui-family, system-ui, sans-serif);
    }

    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.45rem 0.75rem;
      background: var(--en-color-surface-raised, #fff);
      border-bottom: 1px solid var(--en-color-line, #cbd5e1);
      flex: 0 0 auto;
    }

    .topbar-left,
    .topbar-right {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.4rem;
      min-inline-size: 0;
    }

    .brand {
      font-size: 0.85rem;
      font-weight: 700;
      letter-spacing: -0.01em;
      white-space: nowrap;
      margin-inline-end: 0.25rem;
    }

    .compact-field::part(label) {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    .project-select {
      min-inline-size: 10.5rem;
      max-inline-size: 15rem;
    }

    .lens-select {
      min-inline-size: 7.5rem;
    }

    .search-field {
      inline-size: min(16rem, 48vw);
    }

    .color-field {
      inline-size: 6.5rem;
    }

    .dialog-body {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      padding-block: 0.25rem;
    }

    .lensbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.45rem;
      padding: 0.35rem 0.75rem;
      background: var(--en-color-surface-subtle, #f1f5f9);
      border-bottom: 1px solid var(--en-color-line, #cbd5e1);
      font-size: 0.75rem;
      flex: 0 0 auto;
    }

    .lens-group {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.3rem;
    }

    .color-label {
      font-size: 0.74rem;
      color: var(--en-color-text-muted, #475569);
      white-space: nowrap;
    }

    .return-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.35rem 0.75rem;
      background: color-mix(in srgb, var(--en-color-action, #2563eb) 10%, var(--en-color-surface-raised, #fff));
      border-bottom: 1px solid color-mix(in srgb, var(--en-color-action, #2563eb) 28%, var(--en-color-line, #cbd5e1));
      font-size: 0.76rem;
      flex: 0 0 auto;
    }

    .added-tray {
      padding: 0.3rem 0.75rem;
      background: var(--en-color-surface-raised, #fff);
      border-bottom: 1px solid var(--en-color-line, #cbd5e1);
      font-size: 0.74rem;
      flex: 0 0 auto;
    }

    .added-tray-list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem;
      margin-top: 0.3rem;
    }

    .alerts {
      position: absolute;
      inset-block-end: 0.75rem;
      inset-inline-start: 0.75rem;
      z-index: 30;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
      inline-size: min(32rem, calc(100% - 1.5rem));
      pointer-events: none;
    }

    .alerts en-alert {
      pointer-events: auto;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
    }

    .alert-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 0.35rem 0.65rem;
    }

    .workspace {
      position: relative;
      display: flex;
      flex: 1 1 auto;
      min-block-size: 0;
      min-inline-size: 0;
      overflow: hidden;
    }

    ideogram-pasteboard-stage {
      flex: 1 1 auto;
      min-inline-size: 0;
      min-block-size: 0;
    }

    ideogram-harvest-inspector {
      flex: 0 0 clamp(280px, 28vw, 380px);
      min-inline-size: 0;
    }

    .sr-only-input {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    @media (max-width: 860px) {
      .workspace {
        flex-direction: column;
      }

      ideogram-harvest-inspector {
        flex: 0 0 38vh;
        border-left: none;
        border-top: 1px solid var(--en-color-line, #cbd5e1);
      }
    }
  `;

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== 'undefined') {
      if (typeof MutationObserver !== 'undefined') {
        this.#themeObserver = new MutationObserver(() => this.#syncThemeFromDocument());
        this.#themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-en-appearance', 'class'],
        });
      }
      window.addEventListener('keydown', this.#handleGlobalKeyDown);
    }
  }

  protected override firstUpdated(): void {
    if (typeof window === 'undefined') return;
    this._canSyncFolder = supportsDirectoryPicker();
    this.#syncThemeFromDocument();
    if (!this.#initialized) {
      this.#initialized = true;
      const params = new URLSearchParams(window.location.search);
      const initialProjectId =
        params.get('projectId') ?? this.bootstrap?.initialProjectId ?? undefined;
      const initialItemId = params.get('itemId') ?? this.bootstrap?.initialItemId ?? undefined;
      const initialEntityId = params.get('entityId') ?? undefined;
      if (initialItemId) {
        this.#pendingFocusItemId = initialItemId;
      }
      void this.#store
        .initialize({
          visionStatus: this.bootstrap?.visionStatus ?? null,
          initialProjectId,
          initialItemId,
        })
        .then(() => {
          if (initialEntityId) {
            this._triageOpen = true;
          }
          if (this.#pendingFocusItemId) {
            const target = this.#pendingFocusItemId;
            this.#pendingFocusItemId = null;
            this.#focusCardWhenReady(target);
          }
        });
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#themeObserver?.disconnect();
    this.#themeObserver = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.#handleGlobalKeyDown);
    }
    this.#store.dispose();
  }

  #syncThemeFromDocument(): void {
    if (typeof document === 'undefined') return;
    const attr = document.documentElement.getAttribute('data-en-appearance');
    if (attr === 'dark') {
      this._isDarkTheme = true;
    } else if (attr === 'light') {
      this._isDarkTheme = false;
    } else if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this._isDarkTheme = window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
  }

  #focusCardWhenReady(itemId: string): void {
    this.#store.selectedCardIds.set(new Set([itemId]));
    const attempt = () => {
      const stage = this.renderRoot.querySelector('ideogram-pasteboard-stage') as
        | (IdeogramPasteboardStage & { focusCard?: (id: string) => void })
        | null;
      if (stage && typeof stage.focusCard === 'function') {
        stage.focusCard(itemId);
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(attempt);
    } else {
      attempt();
    }
  }

  #handleGlobalKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    if (this._createDialogKind) {
      this._createDialogKind = null;
      this._createDialogName = '';
      return;
    }
    if (this._triageOpen) {
      this._triageOpen = false;
      return;
    }
    if (this._telemetryOpen) {
      this._telemetryOpen = false;
      return;
    }
    if (this.#store.isTransientLensActive.get()) {
      this.#store.resetFilters();
    }
  };

  #openCreateDialog(kind: 'project' | 'collection'): void {
    this._createDialogKind = kind;
    this._createDialogName = '';
  }

  #closeCreateDialog(): void {
    this._createDialogKind = null;
    this._createDialogName = '';
  }

  async #submitCreateDialog(): Promise<void> {
    const kind = this._createDialogKind;
    const trimmed = this._createDialogName.trim();
    if (!kind || !trimmed) return;
    this.#closeCreateDialog();
    if (kind === 'project') {
      await this.#store.createProject(trimmed);
    } else {
      await this.#store.createCollection(trimmed);
    }
  }

  async #handleSyncFolder(): Promise<void> {
    const project = this.#store.activeProject.get();
    if (!project || this._backupBusy) return;
    this._backupBusy = true;
    try {
      const handle = await pickArchiveDirectory();
      if (!handle) return;
      const result = await syncProjectToDirectory(project.projectId, handle);
      this.#store.pushAlert(
        'neutral',
        `Synced ${result.blobsWritten} blob(s) to folder for "${project.name}".`,
      );
    } catch (err) {
      this.#store.pushAlert(
        'danger',
        `Folder sync failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this._backupBusy = false;
    }
  }

  async #handleExportZip(): Promise<void> {
    const project = this.#store.activeProject.get();
    if (!project || this._backupBusy) return;
    this._backupBusy = true;
    try {
      const blob = await exportProjectToZipBlob(project.projectId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      const safeName =
        project.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || project.projectId;
      anchor.download = `${safeName}.harvest.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.#store.pushAlert('neutral', `Exported ${anchor.download}.`);
    } catch (err) {
      this.#store.pushAlert(
        'danger',
        `Export failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this._backupBusy = false;
    }
  }

  async #handleImportZipFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || this._backupBusy) return;
    this._backupBusy = true;
    try {
      const result = await importProjectFromZipBlob(file, { onConflict: 'fork' });
      await this.#store.selectProject(result.projectId);
      this.#store.pushAlert(
        'neutral',
        `Imported ${result.itemsCount} card(s) and ${result.entitiesCount} entity cluster(s).`,
      );
    } catch (err) {
      this.#store.pushAlert(
        'danger',
        `Import failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this._backupBusy = false;
    }
  }

  #handleAddImagesChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    input.value = '';
    if (files.length > 0) {
      void this.#store.ingestFiles(files);
    }
  }

  async #handleFindLinks(): Promise<void> {
    const count = await this.#store.findLinksAcrossProject();
    if (count > 0) {
      this.#store.pushAlert(
        'neutral',
        `Discovered or updated ${count} cross-image entity link(s).`,
      );
    } else {
      this.#store.pushAlert('neutral', 'No new cross-image links found yet.');
    }
  }

  #pushPromotedAlert(item: SharedPaletteItem, message: string): void {
    const href = buildElementsHref(
      ELEMENT_KIND_REGISTRY[item.kind].superGroup,
      { kind: 'asset', id: item.id },
      item.kind,
    );
    this.#store.pushAlert('neutral', message, {
      href,
      label: 'View in /elements →',
    });
  }

  async #handlePromotePalette(
    event: CustomEvent<{ card: HarvestReferenceCard; obsRec: HarvestObservationRecord | null }>,
  ): Promise<void> {
    try {
      const item = await promoteHarvestPaletteToLibrary({
        card: event.detail.card,
        obsRec: event.detail.obsRec ?? undefined,
        name: `${event.detail.card.title} Palette`,
        colors: event.detail.card.stage0Report.globalPalette,
      });
      this.#pushPromotedAlert(
        item,
        `Saved palette snapshot from "${event.detail.card.title}" to /elements.`,
      );
    } catch (err) {
      this.#store.pushAlert(
        'danger',
        `Palette promotion failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async #handlePromoteStyle(
    event: CustomEvent<{ card: HarvestReferenceCard; obsRec: HarvestObservationRecord }>,
  ): Promise<void> {
    try {
      const item = await promoteHarvestStyleToLibrary({
        card: event.detail.card,
        obsRec: event.detail.obsRec,
        name: `${event.detail.card.title} Style`,
      });
      this.#pushPromotedAlert(
        item,
        `Saved style snapshot from "${event.detail.card.title}" to /elements.`,
      );
    } catch (err) {
      this.#store.pushAlert(
        'danger',
        `Style promotion failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async #handlePromoteBackground(
    event: CustomEvent<{ card: HarvestReferenceCard; obsRec: HarvestObservationRecord }>,
  ): Promise<void> {
    try {
      const item = await promoteHarvestBackgroundToLibrary({
        card: event.detail.card,
        obsRec: event.detail.obsRec,
        name: `${event.detail.card.title} Background`,
      });
      this.#pushPromotedAlert(
        item,
        `Saved background snapshot from "${event.detail.card.title}" to /elements.`,
      );
    } catch (err) {
      this.#store.pushAlert(
        'danger',
        `Background promotion failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async #handlePromoteElement(
    event: CustomEvent<{
      card: HarvestReferenceCard;
      obsRec: HarvestObservationRecord;
      elementIndex: number;
      cropRecipe: HarvestCropRecipe;
    }>,
  ): Promise<void> {
    try {
      const payload = event.detail.obsRec.observation.captionPayload;
      const el =
        payload && 'compositional_deconstruction' in payload
          ? payload.compositional_deconstruction?.elements?.[event.detail.elementIndex]
          : undefined;
      const label =
        el?.type === 'text' ? el.text : (el?.desc ?? `Element ${event.detail.elementIndex + 1}`);
      const item = await promoteHarvestElementToLibrary({
        card: event.detail.card,
        obsRec: event.detail.obsRec,
        elementIndex: event.detail.elementIndex,
        name: label.slice(0, 64),
        cropRecipe: event.detail.cropRecipe,
      });
      if (item) {
        this.#pushPromotedAlert(
          item,
          `Promoted element from "${event.detail.card.title}" to /elements.`,
        );
      } else {
        this.#store.pushAlert(
          'warning',
          `Element from "${event.detail.card.title}" could not be promoted to /elements.`,
        );
      }
    } catch (err) {
      this.#store.pushAlert(
        'danger',
        `Element promotion failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  #triggerHiddenInput(id: string): void {
    const el = this.renderRoot.querySelector(`#${id}`) as HTMLInputElement | null;
    el?.click();
  }

  protected override render(): TemplateResult {
    const snap = this.#readSnapshot();
    void this.#observer;
    const selectedId =
      snap.selectedCardIds.size === 1 ? ([...snap.selectedCardIds][0] ?? null) : null;
    const selectedCard = selectedId
      ? (snap.cards.find((c) => c.itemId === selectedId) ?? null)
      : null;
    const selectedObsRec = selectedCard
      ? (snap.observationsByHash.get(selectedCard.contentHash) ?? null)
      : null;
    const selectedCards = snap.cards.filter((c) => snap.selectedCardIds.has(c.itemId));
    const selectedEdge = snap.selectedEdgeId
      ? (snap.projectedEdges.find((e) => e.id === snap.selectedEdgeId) ?? null)
      : null;
    const f = snap.filter;
    const cardTitleById = new Map(snap.cards.map((c) => [c.itemId, c.title]));

    return html`
      <header class="topbar">
        <div class="topbar-left">
          <ideogram-surface-nav active="harvest"></ideogram-surface-nav>
          <span class="brand">Harvest</span>
          <en-select
            class="project-select compact-field"
            size="small"
            label="Active Harvest project"
            value=${snap.activeProject?.projectId ?? ''}
            @en-change=${(e: Event) =>
              observeAcceptedChange(
                e,
                (host: HTMLElement & { value: string }) => host.value,
                (id) => {
                  if (id) void this.#store.selectProject(id);
                },
              )}
          >
            ${snap.projects.map(
              (p) => html`
                <en-select-option value=${p.projectId}>${p.name}</en-select-option>
              `,
            )}
          </en-select>
          <en-button size="small" variant="ghost" @click=${() => this.#openCreateDialog('project')}>
            New Project
          </en-button>
          <en-button
            size="small"
            variant="ghost"
            @click=${() => this.#openCreateDialog('collection')}
          >
            New Collection
          </en-button>
        </div>

        <div class="topbar-right">
          <input
            id="harvest-add-images"
            class="sr-only-input"
            type="file"
            aria-label="Add images to Harvest board"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            @change=${(e: Event) => this.#handleAddImagesChange(e)}
          />
          <input
            id="harvest-import-zip"
            class="sr-only-input"
            type="file"
            aria-label="Import Harvest archive (.harvest.zip)"
            accept=".zip,application/zip"
            @change=${(e: Event) => void this.#handleImportZipFile(e)}
          />
          <en-button
            size="small"
            variant="primary"
            @click=${() => this.#triggerHiddenInput('harvest-add-images')}
          >
            Add Images
          </en-button>
          ${
            this._canSyncFolder
              ? html`
                <en-button
                  size="small"
                  variant="secondary"
                  ?disabled=${this._backupBusy || !snap.activeProject}
                  @click=${() => void this.#handleSyncFolder()}
                >
                  Sync Folder
                </en-button>
              `
              : nothing
          }
          <en-button
            size="small"
            variant="secondary"
            ?disabled=${this._backupBusy || !snap.activeProject}
            @click=${() => void this.#handleExportZip()}
          >
            Export .harvest.zip
          </en-button>
          <en-button
            size="small"
            variant="ghost"
            ?disabled=${this._backupBusy}
            @click=${() => this.#triggerHiddenInput('harvest-import-zip')}
          >
            Import
          </en-button>
          <en-button
            size="small"
            variant="secondary"
            @click=${() => void this.#handleFindLinks()}
          >
            Find Links Across Project
          </en-button>
          <en-button
            size="small"
            variant="secondary"
            @click=${() => {
              this._triageOpen = true;
            }}
          >
            Triage (${snap.activeEntities.length})
          </en-button>
        </div>
      </header>

      <section class="lensbar" aria-label="Board filters and transient lenses">
        <div class="lens-group">
          <en-search-input
            class="search-field compact-field"
            size="small"
            label="Filter cards by text"
            placeholder="Filter text, tags, descriptions..."
            .value=${f.query}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (query) => {
                this.#store.setFilter({ query });
              })}
            @en-change=${(e: Event) =>
              observeAcceptedChange(
                e,
                (host: HTMLElement & { value: string }) => host.value,
                (query) => {
                  this.#store.setFilter({ query });
                },
              )}
          ></en-search-input>
        </div>

        <div class="lens-group">
          <span class="color-label" aria-hidden="true">Color</span>
          <en-swatch
            id="harvest-color-swatch"
            size="small"
            color=${(f.colorHex ?? '#2563eb').toLowerCase()}
            label="Pick OKLab filter color"
          ></en-swatch>
          <en-color-field
            id="harvest-color-filter"
            class="color-field compact-field"
            for="harvest-color-swatch"
            size="small"
            label="Filter by OKLab color"
            placeholder="#2563EB"
            value=${(f.colorHex ?? '#2563eb').toLowerCase()}
            @en-change=${(e: Event) =>
              acceptColorFieldChange(e, (hex) => {
                this.#store.setFilter({ colorHex: hex });
              })}
          ></en-color-field>
          ${
            f.colorHex
              ? html`
                <en-button
                  size="small"
                  variant="ghost"
                  @click=${() => this.#store.setFilter({ colorHex: null, spotlightEnabled: false })}
                >
                  Clear
                </en-button>
                <en-switch
                  size="small"
                  label="Spotlight"
                  ?checked=${f.spotlightEnabled}
                  @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
                    if (typeof e.detail?.proposed === 'boolean') {
                      this.#store.setFilter({ spotlightEnabled: e.detail.proposed });
                    }
                  }}
                ></en-switch>
              `
              : nothing
          }
        </div>

        <div class="lens-group">
          <en-button
            size="small"
            variant=${f.similarToCardId ? 'primary' : 'ghost'}
            ?disabled=${(!selectedId || selectedId.startsWith(GEN_NODE_PREFIX)) && !f.similarToCardId}
            @click=${() =>
              this.#store.setFilter({
                similarToCardId: f.similarToCardId ? null : selectedId,
              })}
            title="Filter using deterministic OKLab + dHash visual fingerprint similarity"
          >
            Visual fingerprint similarity (OKLab + dHash)
          </en-button>
          <en-switch
            size="small"
            label="Studio Generations"
            ?checked=${f.includeGenerations}
            @en-change=${(e: Event) =>
              observeAcceptedChange<HTMLElement & { checked: boolean }, boolean>(
                e,
                (host) => host.checked,
                (checked) => {
                  this.#store.setFilter({ includeGenerations: checked });
                  if (!checked) {
                    const stage = this.renderRoot.querySelector('ideogram-pasteboard-stage');
                    const activeKeys = new Set(this.#store.cards.get().map((c) => c.contentHash));
                    stage?.pruneUnusedSlots(activeKeys);
                  }
                },
              )}
          ></en-switch>
        </div>

        <div class="lens-group">
          <en-select
            class="lens-select compact-field"
            size="small"
            label="Lens display mode"
            value=${f.mode}
            @en-change=${(e: Event) =>
              observeAcceptedChange(
                e,
                (host: HTMLElement & { value: string }) => host.value,
                (mode) => {
                  this.#store.setFilter({ mode: mode as HarvestFilterState['mode'] });
                },
              )}
          >
            <en-select-option value="highlight">Highlight</en-select-option>
            <en-select-option value="filtered">Filtered</en-select-option>
          </en-select>
          <en-select
            class="lens-select compact-field"
            size="small"
            label="Filter match logic"
            value=${f.matchLogic}
            @en-change=${(e: Event) =>
              observeAcceptedChange(
                e,
                (host: HTMLElement & { value: string }) => host.value,
                (matchLogic) => {
                  this.#store.setFilter({
                    matchLogic: matchLogic as HarvestFilterState['matchLogic'],
                  });
                },
              )}
          >
            <en-select-option value="all">Match all</en-select-option>
            <en-select-option value="any">Match any</en-select-option>
          </en-select>
          <en-select
            class="lens-select compact-field"
            size="small"
            label="Filter scope"
            value=${f.scope}
            @en-change=${(e: Event) =>
              observeAcceptedChange(
                e,
                (host: HTMLElement & { value: string }) => host.value,
                (scope) => {
                  this.#store.setFilter({ scope: scope as HarvestFilterState['scope'] });
                },
              )}
          >
            <en-select-option value="project">All Collections</en-select-option>
            <en-select-option value="collection">This Collection</en-select-option>
          </en-select>
        </div>
      </section>

      ${
        snap.isTransientLensActive || f.includeGenerations
          ? html`
            <div class="return-banner" role="status">
              <span>
                ${
                  snap.isTransientLensActive
                    ? 'Transient lens active — persisted board layout is unchanged.'
                    : f.includeGenerations && snap.matchedGenerationCount === 0
                      ? '0 generation matches.'
                      : 'Showing Studio Generations band below board.'
                }
              </span>
              ${
                f.includeGenerations && snap.matchedGenerationCount > 0
                  ? html`
                    <en-button
                      size="small"
                      variant="secondary"
                      data-jump-generations
                      @click=${() => {
                        const stage = this.renderRoot.querySelector('ideogram-pasteboard-stage');
                        stage?.fitGroup(STUDIO_GENERATIONS_GROUP_ID);
                      }}
                    >
                      Jump to Studio Generations (${snap.matchedGenerationCount})
                    </en-button>
                  `
                  : nothing
              }
              <en-button size="small" variant="primary" @click=${() => this.#store.resetFilters()}>
                Return to spatial board (Esc)
              </en-button>
            </div>
          `
          : nothing
      }

      ${
        snap.addedJustNowIds.length > 0
          ? html`
            <div class="added-tray">
              <en-button
                size="small"
                variant="ghost"
                @click=${() => {
                  this._addedTrayExpanded = !this._addedTrayExpanded;
                }}
              >
                Added just now (${snap.addedJustNowIds.length})
              </en-button>
              ${
                this._addedTrayExpanded
                  ? html`
                    <div class="added-tray-list">
                      ${snap.addedJustNowIds.map(
                        (id) => html`
                          <en-button
                            size="small"
                            variant="secondary"
                            @click=${() => this.#focusCardWhenReady(id)}
                          >
                            ${cardTitleById.get(id) ?? id}
                          </en-button>
                        `,
                      )}
                    </div>
                  `
                  : nothing
              }
            </div>
          `
          : nothing
      }

      <main class="workspace">
        <ideogram-pasteboard-stage
          .groups=${snap.projectedGroups}
          .nodes=${snap.projectedNodes}
          .edges=${snap.projectedEdges}
          .selectedCardIds=${snap.selectedCardIds}
          .selectedElementRef=${snap.selectedElementRef}
          .selectedEdgeId=${snap.selectedEdgeId}
          .spotlight=${snap.spotlightConfig}
          .imageSource=${this.#store.imageSource}
          ?isDarkTheme=${this._isDarkTheme}
          ?gpuIdle=${snap.gpuIdle}
          @pasteboard-select=${(e: CustomEvent<{ cardIds: readonly string[] }>) => {
            const ids = e.detail.cardIds ?? [];
            this.#store.selectedCardIds.set(new Set(ids));
            this.#store.selectedEdgeId.set(null);
            if (ids.length !== 1) {
              this.#store.selectedElementRef.set(null);
            }
          }}
          @pasteboard-select-edge=${(
            e: CustomEvent<{
              edgeId: string;
              fromNodeId: string;
              toNodeId: string;
              entityIds: readonly string[];
            }>,
          ) => {
            const { edgeId, fromNodeId, toNodeId } = e.detail;
            this.#store.selectedEdgeId.set(edgeId);
            this.#store.selectedCardIds.set(new Set([fromNodeId, toNodeId]));
            this.#store.selectedElementRef.set(null);
          }}
          @pasteboard-select-element=${(e: CustomEvent<HarvestStageElementSelection | null>) => {
            this.#store.selectedElementRef.set(e.detail);
            if (e.detail) {
              this.#store.selectedEdgeId.set(null);
              this.#store.selectedCardIds.set(new Set([e.detail.cardId]));
            }
          }}
          @pasteboard-move-nodes=${(
            e: CustomEvent<{
              moves: readonly { readonly id: string; readonly x: number; readonly y: number }[];
            }>,
          ) => {
            void this.#store.moveCards(e.detail.moves);
          }}
          @pasteboard-drop-files=${(e: CustomEvent<{ files: readonly File[] }>) => {
            void this.#store.ingestFiles(e.detail.files);
          }}
        ></ideogram-pasteboard-stage>

        <ideogram-harvest-inspector
          .card=${selectedCard}
          .obsRec=${selectedObsRec}
          .selectedElementRef=${snap.selectedElementRef}
          .selectedEdge=${selectedEdge}
          .selectedCards=${selectedCards}
          .sharedConnections=${snap.selectedSharedConnections}
          @pasteboard-select-element=${(e: CustomEvent<HarvestStageElementSelection>) => {
            this.#store.selectedEdgeId.set(null);
            this.#store.selectedCardIds.set(new Set([e.detail.cardId]));
            this.#store.selectedElementRef.set(e.detail);
          }}
          @inspector-clear-edge=${() => {
            this.#store.selectedEdgeId.set(null);
            const firstId = selectedCards[0]?.itemId ?? null;
            this.#store.selectedCardIds.set(firstId ? new Set([firstId]) : new Set());
          }}
          @inspector-navigate-card=${(e: CustomEvent<{ cardId: string }>) => {
            const cardId = e.detail.cardId;
            this.#store.selectedEdgeId.set(null);
            this.#store.selectedElementRef.set(null);
            this.#store.selectedCardIds.set(new Set([cardId]));
            const stage = this.renderRoot.querySelector('ideogram-pasteboard-stage') as
              | IdeogramPasteboardStage
              | null;
            stage?.focusCard(cardId);
          }}
          @inspector-confirm-entity=${(e: CustomEvent<{ entityId: string }>) => {
            void this.#store.confirmEntity(e.detail.entityId);
          }}
          @inspector-reject-entity=${(e: CustomEvent<{ entityId: string }>) => {
            void this.#store.rejectEntity(e.detail.entityId);
          }}
          @inspector-promote-palette=${(
            e: CustomEvent<{ card: HarvestReferenceCard; obsRec: HarvestObservationRecord | null }>,
          ) => void this.#handlePromotePalette(e)}
          @inspector-promote-style=${(
            e: CustomEvent<{ card: HarvestReferenceCard; obsRec: HarvestObservationRecord }>,
          ) => void this.#handlePromoteStyle(e)}
          @inspector-promote-background=${(
            e: CustomEvent<{ card: HarvestReferenceCard; obsRec: HarvestObservationRecord }>,
          ) => void this.#handlePromoteBackground(e)}
          @inspector-promote-element=${(
            e: CustomEvent<{
              card: HarvestReferenceCard;
              obsRec: HarvestObservationRecord;
              elementIndex: number;
              cropRecipe: HarvestCropRecipe;
            }>,
          ) => void this.#handlePromoteElement(e)}
          .generationSnapshot=${snap.selectedGenerationSnapshot}
          @inspector-import-generation=${(e: CustomEvent<{ generationId: string }>) => {
            void this.#store.importGenerationSnapshotToActiveCollection(e.detail.generationId);
          }}
          @inspector-promote-sidecar=${(
            e: CustomEvent<{
              kind: 'location' | 'composition' | 'time_of_day' | 'season';
              value: string;
            }>,
          ) => {
            if (!selectedCard) return;
            void promoteHarvestSidecarSeedToLibrary({
              card: selectedCard,
              obsRec: selectedObsRec,
              kind: e.detail.kind,
              value: e.detail.value,
            }).then((item) => {
              this.#pushPromotedAlert(item, `Promoted ${item.kind} "${item.name}" to /elements.`);
            });
          }}
        ></ideogram-harvest-inspector>

        <div class="alerts" aria-live="polite">
          ${snap.alerts.map(
            (alert) => html`
              <en-alert
                open
                dismissible
                dismiss-label="Dismiss"
                size="small"
                variant=${
                  alert.variant === 'danger'
                    ? 'danger'
                    : alert.variant === 'warning'
                      ? 'warning'
                      : 'info'
                }
                @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
                  if (e.detail?.proposed === false) {
                    this.#store.dismissAlert(alert.id);
                  }
                }}
              >
                <div class="alert-row">
                  <span>${alert.message}</span>
                  ${
                    alert.href
                      ? html`
                          <en-link size="small" href=${alert.href}>
                            ${alert.linkLabel ?? 'View in /elements →'}
                          </en-link>
                        `
                      : nothing
                  }
                </div>
              </en-alert>
            `,
          )}
        </div>
      </main>

      <ideogram-harvest-telemetry
        .queueSnapshot=${snap.queueSnapshot}
        .visionStatus=${snap.visionStatus}
        .jobs=${snap.jobs}
        ?open=${this._telemetryOpen}
        @telemetry-toggle=${() => {
          this._telemetryOpen = !this._telemetryOpen;
        }}
        @telemetry-close=${() => {
          this._telemetryOpen = false;
        }}
        @harvest-queue-toggle-pause=${(e: CustomEvent<{ paused: boolean }>) => {
          void this.#store.setQueuePaused(e.detail.paused);
        }}
        @harvest-queue-cancel=${(e: CustomEvent<{ jobId: string }>) => {
          void this.#store.cancelJob(e.detail.jobId);
        }}
        @harvest-queue-retry=${(e: CustomEvent<{ job: HarvestJobRecord }>) => {
          void this.#store.retryJob(e.detail.job);
        }}
      ></ideogram-harvest-telemetry>

      <ideogram-harvest-triage-drawer
        ?open=${this._triageOpen}
        .entities=${snap.entities}
        .cards=${snap.cards}
        @triage-close=${() => {
          this._triageOpen = false;
        }}
        @triage-confirm=${(e: CustomEvent<{ entityId: string }>) => {
          void this.#store.confirmEntity(e.detail.entityId);
        }}
        @triage-reject=${(e: CustomEvent<{ entityId: string }>) => {
          void this.#store.rejectEntity(e.detail.entityId);
        }}
        @triage-rename=${(e: CustomEvent<{ entityId: string; name: string }>) => {
          void this.#store.renameEntity(e.detail.entityId, e.detail.name);
        }}
        @triage-remove-member=${(e: CustomEvent<{ entityId: string; itemId: string }>) => {
          void this.#store.removeEntityMember(e.detail.entityId, e.detail.itemId);
        }}
        @triage-merge=${(
          e: CustomEvent<{ targetEntityId: string; sourceEntityIds: readonly string[] }>,
        ) => {
          void this.#store.mergeEntities(e.detail.targetEntityId, e.detail.sourceEntityIds);
        }}
        @triage-verify=${(e: CustomEvent<{ entityId: string }>) => {
          void this.#store.verifyEntityWithD1Omni(e.detail.entityId);
        }}
        @triage-undo-merge=${(e: CustomEvent<{ sourceEntityId: string }>) => {
          void this.#store.undoEntityMerge(e.detail.sourceEntityId);
        }}
        @triage-promote-entity=${(e: CustomEvent<{ entityId: string }>) => {
          const entity = snap.entities.find((ent) => ent.entityId === e.detail.entityId);
          if (!entity) return;
          const cardsById = new Map(snap.cards.map((c) => [c.itemId, c]));
          const obsByHash = this.#store.observationsByHash.get();
          void promoteHarvestEntityToLibrary({ entity, cardsById, obsByHash }).then((item) => {
            this.#pushPromotedAlert(item, `Promoted ${item.kind} "${item.name}" to /elements.`);
          });
        }}
      ></ideogram-harvest-triage-drawer>

      <en-dialog
        id="harvest-create-dialog"
        size="small"
        label=${this._createDialogKind === 'collection' ? 'New Collection' : 'New Harvest Project'}
        ?open=${this._createDialogKind !== null}
        @en-change=${(e: CustomEvent<{ readonly proposed?: boolean }>) => {
          if (e.detail?.proposed === false) {
            this.#closeCreateDialog();
          }
        }}
      >
        <div class="dialog-body">
          <en-text-field
            size="small"
            label=${this._createDialogKind === 'collection' ? 'Collection name' : 'Project name'}
            placeholder=${
              this._createDialogKind === 'collection'
                ? 'e.g. Harbor Lighting Refs'
                : 'e.g. Coastal Campaign'
            }
            .value=${this._createDialogName}
            @en-input=${(e: Event) =>
              observeLiveDraftInput(e, (val) => {
                this._createDialogName = val;
              })}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void this.#submitCreateDialog();
              }
            }}
          ></en-text-field>
        </div>
        <div slot="footer" style="display:flex;justify-content:flex-end;gap:0.4rem;">
          <en-button size="small" variant="ghost" @click=${() => this.#closeCreateDialog()}>
            Cancel
          </en-button>
          <en-button
            size="small"
            variant="primary"
            ?disabled=${!this._createDialogName.trim()}
            @click=${() => void this.#submitCreateDialog()}
          >
            Create
          </en-button>
        </div>
      </en-dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-harvest-app': IdeogramHarvestApp;
  }
}
