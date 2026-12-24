/**
 * Shared in-situ Harvest side drawer (`<ideogram-harvest-drawer>`).
 *
 * Mounted across `/boards-pro`, `/boards`, `/canvas`, `/canvas-pro`, and `/elements`
 * with strict bundle isolation (no WebGPU pasteboard, no `IdeogramHarvestStore`, no `fflate`).
 *
 * - Runs zero-GPU Stage 0 pixel metrics on open (with draft-only fallback when image is absent).
 * - Checks cached `observations` by SHA-256 `contentHash` before offering opt-in Vision Pass.
 * - Cancels any in-flight drawer Vision Pass (`DELETE /api/vision/jobs/:jobId`) immediately on
 *   drawer close or source change.
 * - Supports `/elements` promotion (pre-board metadata-only vs. post-board `cropRecipe`) and
 *   atomic non-navigating **Send to /harvest Board** handoff.
 */
import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import {
  buildDefaultHarvestProjectRecord,
  resolveImageUrlToValidatedBlob,
  sendSourceToHarvestBoard,
} from '../harvest/harvest-board-ingest.js';
import {
  promoteDrawerBackgroundToLibrary,
  promoteDrawerElementToLibrary,
  promoteDrawerPaletteToLibrary,
  promoteDrawerStyleToLibrary,
} from '../harvest/harvest-promotion.js';
import {
  probeDrawerVisionStatus,
  runDrawerVisionExtract,
} from '../harvest/harvest-vision-extract.js';
import type { Stage0RunResult } from '../harvest/stage0-worker.js';
import { getSharedStage0WorkerClient } from '../harvest/stage0-worker-client.js';
import type {
  HarvestDrawerSource,
  HarvestObservationRecord,
  HarvestProjectRecord,
  HarvestReferenceCard,
} from '../schema/harvest-types.js';
import { listBoxedElements } from '../state/harvest-eval-color.js';
import {
  HARVEST_STORES,
  harvestIndexGetAll,
  isHarvestDbUpgradeBlocked,
  listHarvestProjects,
} from '../state/harvest-storage.js';
import { observeAcceptedChange } from './change-events.js';

interface SendConfirmation {
  readonly projectId: string;
  readonly projectName: string;
  readonly collectionId: string;
  readonly collectionName: string;
  readonly itemId: string;
  readonly deduplicated: boolean;
  readonly quotaWarning: boolean;
}

export class IdeogramHarvestDrawer extends LitElement {
  static override properties = {
    open: { type: Boolean },
    source: { attribute: false },
    stage0Loading: { state: true },
    stage0Result: { state: true },
    stage0Error: { state: true },
    cachedObservation: { state: true },
    visionStatusChecked: { state: true },
    visionAvailable: { state: true },
    visionModelId: { state: true },
    visionUnavailableReason: { state: true },
    visionRunning: { state: true },
    visionPhase: { state: true },
    visionError: { state: true },
    projects: { state: true },
    selectedProjectId: { state: true },
    selectedCollectionId: { state: true },
    sending: { state: true },
    sentCard: { state: true },
    sendConfirmation: { state: true },
    statusNotice: { state: true },
    statusNoticeVariant: { state: true },
    upgradeBlocked: { state: true },
  };

  declare open: boolean;
  declare source: HarvestDrawerSource | null;
  declare stage0Loading: boolean;
  declare stage0Result: Stage0RunResult | null;
  declare stage0Error: string | null;
  declare cachedObservation: HarvestObservationRecord | null;
  declare visionStatusChecked: boolean;
  declare visionAvailable: boolean;
  declare visionModelId: string | null;
  declare visionUnavailableReason: string | null;
  declare visionRunning: boolean;
  declare visionPhase: string;
  declare visionError: string | null;
  declare projects: readonly HarvestProjectRecord[];
  declare selectedProjectId: string;
  declare selectedCollectionId: string;
  declare sending: boolean;
  declare sentCard: HarvestReferenceCard | null;
  declare sendConfirmation: SendConfirmation | null;
  declare statusNotice: string | null;
  declare statusNoticeVariant: 'info' | 'success' | 'warning' | 'danger';
  declare upgradeBlocked: boolean;

  #sessionRev = 0;
  #sessionAbort: AbortController | null = null;
  #visionAbort: AbortController | null = null;
  #resolvedBlob: Blob | null = null;

  constructor() {
    super();
    this.open = false;
    this.source = null;
    this.stage0Loading = false;
    this.stage0Result = null;
    this.stage0Error = null;
    this.cachedObservation = null;
    this.visionStatusChecked = false;
    this.visionAvailable = false;
    this.visionModelId = null;
    this.visionUnavailableReason = null;
    this.visionRunning = false;
    this.visionPhase = '';
    this.visionError = null;
    this.projects = [];
    this.selectedProjectId = '';
    this.selectedCollectionId = '';
    this.sending = false;
    this.sentCard = null;
    this.sendConfirmation = null;
    this.statusNotice = null;
    this.statusNoticeVariant = 'info';
    this.upgradeBlocked = false;
  }

  static override styles = css`
    :host {
      display: contents;
      font-family: var(--en-font-family-sans, system-ui, sans-serif);
    }

    .drawer-body {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding-block: 4px 16px;
      min-inline-size: 0;
    }

    .section {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-block-end: 12px;
      border-block-end: 1px solid var(--en-color-line);
    }

    .section:last-child {
      border-block-end: none;
    }

    .section-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    .section-title {
      margin: 0;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--en-color-text-muted);
    }

    .preview-row {
      display: flex;
      gap: 12px;
      align-items: flex-start;
    }

    .preview-thumb {
      inline-size: 92px;
      block-size: 92px;
      object-fit: cover;
      border-radius: 8px;
      border: 1px solid var(--en-color-line);
      flex-shrink: 0;
      background: var(--en-color-surface-sunken);
    }

    .meta-col {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-inline-size: 0;
      flex: 1;
    }

    .source-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--en-color-text);
      overflow-wrap: anywhere;
    }

    .badge-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }

    .muted {
      margin: 0;
      font-size: 12px;
      color: var(--en-color-text-muted);
      line-height: 1.45;
    }

    .metrics-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px 10px;
      font-size: 12px;
    }

    .metric-label {
      color: var(--en-color-text-muted);
    }

    .metric-value {
      color: var(--en-color-text);
      font-variant-numeric: tabular-nums;
      font-weight: 500;
    }

    .actions-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }

    .picker-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }

    .element-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .element-card {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px 10px;
      border: 1px solid var(--en-color-line);
      border-radius: 8px;
      background: var(--en-color-surface-sunken);
    }

    .element-desc {
      margin: 0;
      font-size: 12px;
      color: var(--en-color-text);
      line-height: 1.4;
    }

    .draft-block {
      margin: 0;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--en-color-line);
      background: var(--en-color-surface-sunken);
      font-size: 12px;
      color: var(--en-color-text);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      max-block-size: 120px;
      overflow: auto;
    }
  `;

  override disconnectedCallback(): void {
    this.#abortActiveWork();
    super.disconnectedCallback();
  }

  override updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    const openChanged = changed.has('open');
    const sourceChanged = changed.has('source');
    if (!openChanged && !sourceChanged) return;

    if (!this.open) {
      if (openChanged) {
        this.#abortActiveWork();
      }
      return;
    }

    if (openChanged || sourceChanged) {
      void this.#initializeSession();
    }
  }

  #abortActiveWork(): void {
    this.#sessionRev += 1;
    this.#visionAbort?.abort();
    this.#visionAbort = null;
    this.#sessionAbort?.abort();
    this.#sessionAbort = null;
    this.visionRunning = false;
    this.visionPhase = '';
  }

  async #initializeSession(): Promise<void> {
    this.#abortActiveWork();
    const rev = this.#sessionRev;
    const controller = new AbortController();
    this.#sessionAbort = controller;

    this.#resolvedBlob = null;
    this.stage0Loading = false;
    this.stage0Result = null;
    this.stage0Error = null;
    this.cachedObservation = null;
    this.visionStatusChecked = false;
    this.visionAvailable = false;
    this.visionModelId = null;
    this.visionUnavailableReason = null;
    this.visionRunning = false;
    this.visionPhase = '';
    this.visionError = null;
    this.sending = false;
    this.sentCard = null;
    this.sendConfirmation = null;
    this.statusNotice = null;
    this.upgradeBlocked = false;

    const src = this.source;
    if (!src) return;

    // Load projects & probe local vision status in parallel.
    void this.#loadProjects(rev);
    void this.#probeVision(rev, controller.signal);

    if (!src.imageUrl) {
      return;
    }

    this.stage0Loading = true;
    try {
      const blob = await resolveImageUrlToValidatedBlob(src.imageUrl, controller.signal);
      if (rev !== this.#sessionRev) return;
      this.#resolvedBlob = blob;

      const stage0 = await getSharedStage0WorkerClient().runStage0(
        blob,
        undefined,
        controller.signal,
      );
      if (rev !== this.#sessionRev) return;
      this.stage0Result = stage0;

      const existingObs = await harvestIndexGetAll<HarvestObservationRecord>(
        HARVEST_STORES.observations,
        'by_hash',
        stage0.report.contentHash,
      );
      if (rev !== this.#sessionRev) return;
      if (existingObs.length > 0) {
        const sorted = [...existingObs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        this.cachedObservation = sorted[0] ?? null;
      }
      this.upgradeBlocked = isHarvestDbUpgradeBlocked();
    } catch (err) {
      if (rev !== this.#sessionRev) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.stage0Error = err instanceof Error ? err.message : 'Could not analyze image bytes.';
    } finally {
      if (rev === this.#sessionRev) {
        this.stage0Loading = false;
      }
    }
  }

  async #loadProjects(rev: number): Promise<void> {
    try {
      const existing = await listHarvestProjects();
      if (rev !== this.#sessionRev) return;
      this.upgradeBlocked = isHarvestDbUpgradeBlocked();
      const list = existing.length > 0 ? existing : [buildDefaultHarvestProjectRecord()];
      this.projects = list;
      const activeProj = list.find((p) => p.projectId === this.selectedProjectId) ?? list[0]!;
      this.selectedProjectId = activeProj.projectId;
      const activeCol =
        activeProj.collections.find((c) => c.collectionId === this.selectedCollectionId) ??
        activeProj.collections[0];
      this.selectedCollectionId = activeCol?.collectionId ?? 'col-main';
    } catch {
      // Ignore if IDB unavailable
    }
  }

  async #probeVision(rev: number, signal: AbortSignal): Promise<void> {
    const status = await probeDrawerVisionStatus(signal, 1_500);
    if (rev !== this.#sessionRev) return;
    this.visionStatusChecked = true;
    this.visionAvailable = status.available;
    this.visionModelId = status.modelId;
    this.visionUnavailableReason = status.reason ?? null;
  }

  #onDrawerChange = (e: Event): void => {
    const detail = (e as CustomEvent<{ readonly proposed?: boolean }>).detail;
    if (detail?.proposed === false) {
      this.#abortActiveWork();
      this.dispatchEvent(
        new CustomEvent('harvest-drawer-close', { bubbles: true, composed: true }),
      );
    }
  };

  #onProjectChange = (e: Event): void => {
    observeAcceptedChange<HTMLElement & { value: string }, string>(
      e,
      (host) => host.value,
      (proposed) => {
        this.selectedProjectId = proposed;
        const proj = this.projects.find((p) => p.projectId === proposed);
        this.selectedCollectionId = proj?.collections[0]?.collectionId ?? 'col-main';
      },
    );
  };

  #onCollectionChange = (e: Event): void => {
    observeAcceptedChange<HTMLElement & { value: string }, string>(
      e,
      (host) => host.value,
      (proposed) => {
        this.selectedCollectionId = proposed;
      },
    );
  };

  #dismissNotice = (e: Event): void => {
    const detail = (e as CustomEvent<{ readonly proposed?: boolean }>).detail;
    if (detail?.proposed === false) this.statusNotice = null;
  };

  #dismissVisionError = (e: Event): void => {
    const detail = (e as CustomEvent<{ readonly proposed?: boolean }>).detail;
    if (detail?.proposed === false) this.visionError = null;
  };

  #dismissSendConfirm = (e: Event): void => {
    const detail = (e as CustomEvent<{ readonly proposed?: boolean }>).detail;
    if (detail?.proposed === false) this.sendConfirmation = null;
  };

  async #runVisionPass(): Promise<void> {
    const src = this.source;
    const stage0 = this.stage0Result;
    const modelId = this.visionModelId;
    if (!src || !stage0?.mid1024Blob || !this.visionAvailable || !modelId || this.visionRunning) {
      return;
    }

    const rev = this.#sessionRev;
    this.#visionAbort?.abort();
    const controller = new AbortController();
    this.#visionAbort = controller;
    this.visionRunning = true;
    this.visionError = null;
    this.visionPhase = 'queued';

    try {
      const sessionId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const obsRec = await runDrawerVisionExtract({
        sessionId,
        mid1024Blob: stage0.mid1024Blob,
        contentHash: stage0.report.contentHash,
        width: stage0.report.normalizedWidth,
        height: stage0.report.normalizedHeight,
        laplacianSharpness: stage0.report.laplacianSharpness,
        measuredPalette: stage0.report.globalPalette,
        modelId,
        signal: controller.signal,
        onPhase: (phase) => {
          if (rev === this.#sessionRev) this.visionPhase = phase;
        },
      });
      if (rev !== this.#sessionRev) return;
      this.cachedObservation = obsRec;
      this.visionPhase = 'completed';
    } catch (err) {
      if (rev !== this.#sessionRev) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.visionError = err instanceof Error ? err.message : 'Vision Pass failed.';
    } finally {
      if (rev === this.#sessionRev) {
        this.visionRunning = false;
        this.#visionAbort = null;
      }
    }
  }

  #cancelVisionPass(): void {
    this.#visionAbort?.abort();
    this.#visionAbort = null;
    this.visionRunning = false;
    this.visionPhase = '';
  }

  async #sendToHarvestBoard(): Promise<void> {
    const src = this.source;
    const blob = this.#resolvedBlob;
    const stage0 = this.stage0Result;
    if (!src || !blob || !stage0 || this.sending) return;

    const rev = this.#sessionRev;
    this.sending = true;
    this.statusNotice = null;
    try {
      const res = await sendSourceToHarvestBoard({
        projectId: this.selectedProjectId || undefined,
        collectionId: this.selectedCollectionId || undefined,
        title: src.title,
        blob,
        stage0Result: stage0,
        observation: this.cachedObservation,
        studioProvenance: src.provenance,
      });
      if (rev !== this.#sessionRev) return;
      this.sentCard = res.card;
      const colName =
        res.project.collections.find((c) => c.collectionId === res.collectionId)?.name ??
        res.collectionId;
      this.sendConfirmation = {
        projectId: res.projectId,
        projectName: res.project.name,
        collectionId: res.collectionId,
        collectionName: colName,
        itemId: res.itemId,
        deduplicated: res.deduplicated,
        quotaWarning: res.quotaWarning,
      };
      this.projects = [
        res.project,
        ...this.projects.filter((p) => p.projectId !== res.project.projectId),
      ];
    } catch (err) {
      if (rev !== this.#sessionRev) return;
      this.statusNoticeVariant = 'danger';
      this.statusNotice =
        err instanceof Error ? err.message : 'Failed to save Reference Card to /harvest.';
    } finally {
      if (rev === this.#sessionRev) this.sending = false;
    }
  }

  async #promotePalette(): Promise<void> {
    const src = this.source;
    if (!src) return;
    try {
      const item = await promoteDrawerPaletteToLibrary({
        title: src.title,
        provenance: src.provenance,
        draft: src.draft,
        stage0Report: this.stage0Result?.report ?? null,
        observation: this.cachedObservation,
        harvestCard: this.sentCard,
      });
      this.statusNoticeVariant = 'success';
      this.statusNotice = `Saved palette "${item.name}" to /elements.`;
    } catch (err) {
      this.statusNoticeVariant = 'danger';
      this.statusNotice = err instanceof Error ? err.message : 'Could not save palette.';
    }
  }

  async #promoteStyle(): Promise<void> {
    const src = this.source;
    if (!src) return;
    try {
      const item = await promoteDrawerStyleToLibrary({
        title: src.title,
        provenance: src.provenance,
        draft: src.draft,
        stage0Report: this.stage0Result?.report ?? null,
        observation: this.cachedObservation,
        harvestCard: this.sentCard,
      });
      this.statusNoticeVariant = item ? 'success' : 'warning';
      this.statusNotice = item
        ? `Saved style "${item.name}" to /elements.`
        : 'No style data available to save.';
    } catch (err) {
      this.statusNoticeVariant = 'danger';
      this.statusNotice = err instanceof Error ? err.message : 'Could not save style.';
    }
  }

  async #promoteBackground(): Promise<void> {
    const src = this.source;
    if (!src) return;
    try {
      const item = await promoteDrawerBackgroundToLibrary({
        title: src.title,
        provenance: src.provenance,
        draft: src.draft,
        stage0Report: this.stage0Result?.report ?? null,
        observation: this.cachedObservation,
        harvestCard: this.sentCard,
      });
      this.statusNoticeVariant = item ? 'success' : 'warning';
      this.statusNotice = item
        ? `Saved background "${item.name}" to /elements.`
        : 'No background description available to save.';
    } catch (err) {
      this.statusNoticeVariant = 'danger';
      this.statusNotice = err instanceof Error ? err.message : 'Could not save background.';
    }
  }

  async #promoteElement(elementIndex: number): Promise<void> {
    const src = this.source;
    if (!src || !this.cachedObservation) return;
    try {
      const item = await promoteDrawerElementToLibrary({
        title: src.title,
        provenance: src.provenance,
        draft: src.draft,
        stage0Report: this.stage0Result?.report ?? null,
        observation: this.cachedObservation,
        elementIndex,
        harvestCard: this.sentCard,
      });
      this.statusNoticeVariant = item ? 'success' : 'warning';
      this.statusNotice = item
        ? this.sentCard
          ? `Promoted element "${item.name}" with crop recipe to /elements.`
          : `Promoted element "${item.name}" (metadata-only) to /elements.`
        : 'Element could not be projected to /elements.';
    } catch (err) {
      this.statusNoticeVariant = 'danger';
      this.statusNotice = err instanceof Error ? err.message : 'Could not promote element.';
    }
  }

  override render() {
    const src = this.source;
    const report = this.stage0Result?.report ?? null;
    const draftPalette = src?.draft?.caption.colorPalette ?? [];
    const displayPalette =
      report && report.globalPalette.length > 0 ? report.globalPalette : draftPalette;
    const hasDraft = Boolean(src?.draft);
    const canSendToBoard = Boolean(this.#resolvedBlob && this.stage0Result && !this.sending);
    const activeProject =
      this.projects.find((p) => p.projectId === this.selectedProjectId) ?? this.projects[0];
    const collections = activeProject?.collections ?? [];
    const boxedElements = this.cachedObservation
      ? listBoxedElements(this.cachedObservation.observation)
      : [];

    return html`
      <en-drawer
        placement="end"
        label="Harvest"
        ?open=${this.open}
        @en-change=${this.#onDrawerChange}
      >
        <div class="drawer-body">
          ${
            this.upgradeBlocked
              ? html`<en-alert open variant="warning">
                  Another tab is holding an older Harvest database version. Close or reload older tabs to finish the local upgrade.
                </en-alert>`
              : nothing
          }

          ${
            this.statusNotice
              ? html`<en-alert
                  open
                  dismissible
                  dismiss-label="Dismiss"
                  variant=${this.statusNoticeVariant}
                  @en-change=${this.#dismissNotice}
                >
                  ${this.statusNotice}
                </en-alert>`
              : nothing
          }

          ${
            !src
              ? html`<p class="muted">Select an artboard, frame, or generation to harvest.</p>`
              : html`
                  <div class="section">
                    <div class="preview-row">
                      ${
                        src.imageUrl
                          ? html`<img class="preview-thumb" src=${src.imageUrl} alt=${src.title} />`
                          : nothing
                      }
                      <div class="meta-col">
                        <p class="source-title">${src.title}</p>
                        <div class="badge-row">
                          <en-badge size="small">${src.provenance.surface}</en-badge>
                          ${
                            this.cachedObservation
                              ? html`<en-badge size="small" variant="success">Extracted</en-badge>`
                              : report
                                ? html`<en-badge size="small">Stage 0</en-badge>`
                                : html`<en-badge size="small">Draft only</en-badge>`
                          }
                        </div>
                        ${
                          src.provenance.artboardTitle
                            ? html`<p class="muted">Artboard: ${src.provenance.artboardTitle}</p>`
                            : nothing
                        }
                      </div>
                    </div>

                    ${
                      !src.imageUrl
                        ? html`<en-alert open variant="info">
                            No rendered raster image is attached yet. Pixel Stage 0, Vision Pass, and Send to /harvest Board require a rendered image; authored draft fields can still be saved to /elements.
                          </en-alert>`
                        : nothing
                    }
                    ${
                      this.stage0Loading
                        ? html`<p class="muted">Running Stage 0 pixel analysis…</p>`
                        : nothing
                    }
                    ${
                      this.stage0Error
                        ? html`<en-alert open variant="warning">${this.stage0Error}</en-alert>`
                        : nothing
                    }
                  </div>

                  <div class="section">
                    <div class="section-header">
                      <h3 class="section-title">Stage 0 Palette &amp; Metrics</h3>
                    </div>
                    ${
                      displayPalette.length > 0
                        ? html`<ideogram-color-strip
                            label="Harvest palette strip"
                            .colors=${displayPalette}
                          ></ideogram-color-strip>`
                        : html`<p class="muted">No color palette available yet.</p>`
                    }
                    ${
                      report
                        ? html`<div class="metrics-grid">
                            <span class="metric-label">Dimensions</span>
                            <span class="metric-value">${report.normalizedWidth}×${report.normalizedHeight} (${report.aspectRatioPreset})</span>
                            <span class="metric-label">Temperature</span>
                            <span class="metric-value">${report.temperatureBand}</span>
                            <span class="metric-label">Luminance</span>
                            <span class="metric-value">${Math.round(report.meanLuminance)} (p5 ${Math.round(report.p5)} / p95 ${Math.round(report.p95)})</span>
                            <span class="metric-label">Compute</span>
                            <span class="metric-value">${report.computeDurationMs.toFixed(1)} ms</span>
                          </div>`
                        : nothing
                    }
                    <div class="actions-row">
                      <en-button
                        size="small"
                        ?disabled=${displayPalette.length === 0}
                        @click=${() => void this.#promotePalette()}
                      >
                        Save Palette
                      </en-button>
                      <en-button
                        size="small"
                        ?disabled=${!hasDraft && !this.cachedObservation}
                        @click=${() => void this.#promoteStyle()}
                      >
                        Save Style
                      </en-button>
                      <en-button
                        size="small"
                        ?disabled=${!src.draft?.caption.background && !this.cachedObservation}
                        @click=${() => void this.#promoteBackground()}
                      >
                        Save Background
                      </en-button>
                    </div>
                  </div>

                  ${
                    src.draft?.caption.highLevelDescription
                      ? html`<div class="section">
                          <h3 class="section-title">Authored Draft</h3>
                          <p class="draft-block">${src.draft.caption.highLevelDescription}</p>
                        </div>`
                      : nothing
                  }

                  <div class="section">
                    <div class="section-header">
                      <h3 class="section-title">Vision Pass (Opt-In)</h3>
                      ${
                        this.visionRunning
                          ? html`<en-button size="small" @click=${() => this.#cancelVisionPass()}>
                              Cancel
                            </en-button>`
                          : html`<en-button
                              size="small"
                              variant="primary"
                              ?disabled=${!this.visionAvailable || !this.stage0Result?.mid1024Blob}
                              @click=${() => void this.#runVisionPass()}
                            >
                              Run Vision Pass
                            </en-button>`
                      }
                    </div>
                    ${
                      this.visionRunning
                        ? html`<p class="muted">Running local vision extraction (${this.visionPhase || 'queued'})…</p>`
                        : !this.visionStatusChecked
                          ? html`<p class="muted">Checking local vision availability…</p>`
                          : !this.visionAvailable
                            ? html`<p class="muted">${this.visionUnavailableReason ?? 'Local vision extraction is unavailable.'}</p>`
                            : this.visionModelId
                              ? html`<p class="muted">Model: ${this.visionModelId} · Yields while ComfyUI is active.</p>`
                              : nothing
                    }
                    ${
                      this.visionError
                        ? html`<en-alert
                            open
                            dismissible
                            dismiss-label="Dismiss"
                            variant="danger"
                            @en-change=${this.#dismissVisionError}
                          >
                            ${this.visionError}
                          </en-alert>`
                        : nothing
                    }
                    ${
                      boxedElements.length > 0
                        ? html`<ul class="element-list">
                            ${boxedElements.map((entry, idx) => {
                              const quality =
                                this.cachedObservation?.cropQualityByIndex[entry.elementIndex];
                              const elPalette =
                                this.cachedObservation?.measuredElementPalettes[idx] ?? [];
                              const cap = this.cachedObservation?.observation.captionPayload;
                              const rawEl =
                                cap && !('instruction_caption' in cap)
                                  ? cap.compositional_deconstruction?.elements?.[entry.elementIndex]
                                  : undefined;
                              const elLabel = rawEl?.type === 'text' ? 'text' : 'obj';
                              const elDesc =
                                rawEl?.type === 'text'
                                  ? rawEl.text || rawEl.desc || 'Text element'
                                  : rawEl?.desc || 'Object element';
                              return html`<li class="element-card">
                                <div class="section-header">
                                  <en-badge size="small">${elLabel}</en-badge>
                                  ${
                                    quality
                                      ? html`<en-badge
                                          size="small"
                                          variant=${
                                            quality.grade === 'good'
                                              ? 'success'
                                              : quality.grade === 'fair'
                                                ? 'warning'
                                                : 'danger'
                                          }
                                        >
                                          Crop: ${quality.grade}
                                        </en-badge>`
                                      : nothing
                                  }
                                </div>
                                <p class="element-desc">${elDesc}</p>
                                ${
                                  elPalette.length > 0
                                    ? html`<ideogram-color-strip
                                        size="thin"
                                        label="Element palette"
                                        .colors=${elPalette}
                                      ></ideogram-color-strip>`
                                    : nothing
                                }
                                <div class="actions-row">
                                  <en-button
                                    size="small"
                                    @click=${() => void this.#promoteElement(entry.elementIndex)}
                                  >
                                    Promote Element
                                  </en-button>
                                </div>
                              </li>`;
                            })}
                          </ul>`
                        : this.cachedObservation
                          ? html`<p class="muted">Observation cached with 0 boxed elements.</p>`
                          : nothing
                    }
                  </div>

                  <div class="section">
                    <h3 class="section-title">Send to /harvest Board</h3>
                    <div class="picker-grid">
                      <en-select
                        size="small"
                        label="Harvest Project"
                        .value=${this.selectedProjectId}
                        @en-change=${this.#onProjectChange}
                      >
                        ${this.projects.map(
                          (proj) =>
                            html`<en-select-option value=${proj.projectId}>${proj.name}</en-select-option>`,
                        )}
                      </en-select>
                      <en-select
                        size="small"
                        label="Collection"
                        .value=${this.selectedCollectionId}
                        @en-change=${this.#onCollectionChange}
                      >
                        ${collections.map(
                          (col) =>
                            html`<en-select-option value=${col.collectionId}>${col.name}</en-select-option>`,
                        )}
                      </en-select>
                    </div>
                    <div class="actions-row">
                      <en-button
                        size="small"
                        variant="primary"
                        ?disabled=${!canSendToBoard}
                        @click=${() => void this.#sendToHarvestBoard()}
                      >
                        ${this.sending ? 'Sending…' : 'Send to /harvest Board'}
                      </en-button>
                    </div>
                    ${
                      this.sendConfirmation
                        ? html`<en-alert
                            open
                            dismissible
                            dismiss-label="Dismiss"
                            variant=${this.sendConfirmation.quotaWarning ? 'warning' : 'success'}
                            @en-change=${this.#dismissSendConfirm}
                          >
                            ${
                              this.sendConfirmation.deduplicated
                                ? `Already in ${this.sendConfirmation.projectName} / ${this.sendConfirmation.collectionName}.`
                                : `Added to ${this.sendConfirmation.projectName} / ${this.sendConfirmation.collectionName}.`
                            }
                            ${this.sendConfirmation.quotaWarning ? ' Storage quota is nearing capacity.' : ''}
                            <en-link
                              href=${`/harvest?projectId=${encodeURIComponent(this.sendConfirmation.projectId)}&itemId=${encodeURIComponent(this.sendConfirmation.itemId)}`}
                            >
                              Open /harvest →
                            </en-link>
                          </en-alert>`
                        : nothing
                    }
                  </div>
                `
          }
        </div>
      </en-drawer>
    `;
  }
}
