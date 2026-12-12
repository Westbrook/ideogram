import { Signal } from 'signal-polyfill';
import { SignalArray } from 'signal-utils/array';
import type {
  ElementFormDraft,
  IdeogramBBox,
  IdeogramFormDraft,
  IdeogramIntrospectionPackage,
} from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import {
  evaluateDeterministicPromptSimilarity,
  type OllamaServiceStatus,
  type PromptNormalizationResult,
  type PromptSimilarityDecision,
} from '../server/ollama-client.js';
import type { StudioAppearancePreference } from '../theme/studio-theme.js';
import {
  type IdeogramStudioInitialBootstrap,
  type IdeogramStudioSnapshot,
  IdeogramStudioStore,
} from './ideogram-store.js';
import {
  analyzePromptCoherency,
  buildRemovedElementRecord,
  type CoherencyTargetLocation,
  createLedgerFromDraft,
  type PromptCoherencyAdvisory,
  type PromptMutationLedger,
  parseElementBBox,
} from './prompt-coherency.js';
import {
  type CanvasUiPreferences,
  DEFAULT_CANVAS_UI_PREFERENCES,
  type InspectorDockOrientation,
  type LeftPanelDisclosureMode,
  type SavedPromptRecord,
  type StoredGenerationRecord,
} from './workspace-storage.js';

export type CanvasSelectionTarget =
  | { readonly kind: 'scene' }
  | { readonly kind: 'background' }
  | { readonly kind: 'style' }
  | { readonly kind: 'element'; readonly elementId: string }
  | { readonly kind: 'envelope' }
  | { readonly kind: 'json' };

export type InspectorTabId = 'design' | 'envelope' | 'json';

export type CanvasToolId = 'select' | 'draw-obj' | 'draw-text' | 'eyedropper' | 'pan';

export type CanvasDeconstructionMode =
  | 'ghost-deconstruct'
  | 'split-compare'
  | 'raw-placeholder'
  | 'wireframe-only';

export interface CanvasPlaceholderFrame {
  readonly id: string;
  readonly label: string;
  readonly imageUrl: string;
  readonly width: number;
  readonly height: number;
  readonly draftAtCapture: IdeogramFormDraft;
  readonly introspection: IdeogramIntrospectionPackage | null;
  readonly isSyntheticDemo: boolean;
}

export interface GpuGhostPatch {
  readonly elementId: string;
  readonly originBBox: IdeogramBBox;
  readonly currentBBox: IdeogramBBox;
  readonly isMovedOrResized: boolean;
  readonly tintRgb: readonly [number, number, number];
  readonly tintStrength: number;
  readonly blurAmount: number;
}

export interface GpuErasedCavity {
  readonly id: string;
  readonly originBBox: IdeogramBBox;
}

export interface CanvasDeconstructionPlan {
  readonly hasPlaceholderImage: boolean;
  readonly placeholderVisible: boolean;
  readonly placeholderDetachedReason: string | null;
  readonly frame: CanvasPlaceholderFrame | null;
  readonly similarity: PromptSimilarityDecision | null;
  readonly ghostPatches: readonly GpuGhostPatch[];
  readonly erasedCavities: readonly GpuErasedCavity[];
  readonly globalExposureShift: number;
  readonly globalTintRgb: readonly [number, number, number];
  readonly globalTintStrength: number;
  readonly backgroundBokehStrength: number;
}

export interface NormalizationUiState {
  readonly phase: 'idle' | 'normalizing' | 'succeeded' | 'failed';
  readonly lastResult: PromptNormalizationResult | null;
  readonly previousDraftForUndo: IdeogramFormDraft | null;
  readonly previousLedgerForUndo: PromptMutationLedger | null;
  readonly errorMessage: string | null;
}

export interface CanvasHistoryCheckpoint {
  readonly actionKey: string;
  readonly label: string;
  readonly timestampMs: number;
  readonly presetId: string;
  readonly draft: IdeogramFormDraft;
  readonly ledger: PromptMutationLedger;
  readonly selection: CanvasSelectionTarget;
  readonly inspectorTab: InspectorTabId;
  readonly activeFrameId: string | null;
  readonly placeholderOverride: 'auto' | 'force-show' | 'force-hide';
  readonly deconstructionMode: CanvasDeconstructionMode;
}

export interface IdeogramCanvasInitialBootstrap extends IdeogramStudioInitialBootstrap {
  readonly ollamaStatus?: OllamaServiceStatus;
}

export interface IdeogramCanvasSnapshot {
  readonly studio: IdeogramStudioSnapshot;
  readonly selection: CanvasSelectionTarget;
  readonly inspectorTab: InspectorTabId;
  readonly selectedElement: ElementFormDraft | null;
  readonly selectedElementIndex: number;
  readonly activeTool: CanvasToolId;
  readonly deconstructionMode: CanvasDeconstructionMode;
  readonly splitPosition: number;
  readonly ghostOpacity: number;
  readonly featherRadius: number;
  readonly showBokehPreview: boolean;
  readonly showColorGradePreview: boolean;
  readonly appearance: StudioAppearancePreference;
  readonly leftPanelMode: LeftPanelDisclosureMode;
  readonly leftSplitPct: number;
  readonly leftOpenSections: readonly string[];
  readonly inspectorDock: InspectorDockOrientation;
  readonly inspectorRightSplitPct: number;
  readonly inspectorBottomSplitPct: number;
  readonly inspectorCollapsed: boolean;
  readonly debugUiEnabled: boolean;
  readonly coherencyPopoverOpen: boolean;
  readonly zoom: number;
  readonly panOffset: { readonly x: number; readonly y: number };
  readonly cursorNormCoords: { readonly y: number; readonly x: number } | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly savedPrompts: readonly SavedPromptRecord[];
  readonly activeSavedPromptId: string | null;
  readonly storedGenerations: readonly StoredGenerationRecord[];
  readonly ledger: PromptMutationLedger;
  readonly coherencyAdvisories: readonly PromptCoherencyAdvisory[];
  readonly ollamaStatus: OllamaServiceStatus;
  readonly normalization: NormalizationUiState;
  readonly placeholderFrames: readonly CanvasPlaceholderFrame[];
  readonly activeFrameId: string | null;
  readonly placeholderOverride: 'auto' | 'force-show' | 'force-hide';
  readonly deconstruction: CanvasDeconstructionPlan;
}

const DEFAULT_OLLAMA_STATUS: OllamaServiceStatus = Object.freeze({
  reachable: false,
  baseUrl: 'http://127.0.0.1:11434',
  normalizeModel: 'qwen4:latest',
  systemOneModel: 'd1-omni:2b',
  hasNormalizeModel: false,
  hasSystemOneModel: false,
  installedModels: [],
});

const MAX_UNDO_HISTORY = 60;
const COALESCE_WINDOW_MS = 750;

function parseHexToUnitRgb(hex: string): readonly [number, number, number] | null {
  const cleaned = normalizeHexColor(hex);
  if (cleaned.length !== 7 || !cleaned.startsWith('#')) return null;
  const r = Number.parseInt(cleaned.slice(1, 3), 16) / 255;
  const g = Number.parseInt(cleaned.slice(3, 5), 16) / 255;
  const b = Number.parseInt(cleaned.slice(5, 7), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return [r, g, b];
}

function averagePaletteRgb(palette: readonly string[]): readonly [number, number, number] | null {
  const rgbs = palette
    .map(parseHexToUnitRgb)
    .filter((item): item is readonly [number, number, number] => item !== null);
  if (rgbs.length === 0) return null;
  let r = 0;
  let g = 0;
  let b = 0;
  for (const item of rgbs) {
    r += item[0];
    g += item[1];
    b += item[2];
  }
  return [r / rgbs.length, g / rgbs.length, b / rgbs.length];
}

function bboxesDiffer(a: IdeogramBBox, b: IdeogramBBox): boolean {
  return (
    Math.abs(a[0] - b[0]) >= 4 ||
    Math.abs(a[1] - b[1]) >= 4 ||
    Math.abs(a[2] - b[2]) >= 4 ||
    Math.abs(a[3] - b[3]) >= 4
  );
}

/**
 * SSR-safe Signal store powering the Canvas Design Studio (`/canvas`), layering
 * selection-driven JIT paneling, undo/redo history, stateful progressive disclosure,
 * cross-field prompt coherency, Ollama `d1-omni:2b` placeholder equivalence, and
 * WebGPU image-deconstruction plans over `IdeogramStudioStore`.
 */
export class IdeogramCanvasStore {
  readonly studioStore: IdeogramStudioStore;

  readonly #selection = new Signal.State<CanvasSelectionTarget>({ kind: 'scene' });
  readonly #inspectorTab = new Signal.State<InspectorTabId>('design');
  readonly #activeTool = new Signal.State<CanvasToolId>('select');
  readonly #deconstructionMode = new Signal.State<CanvasDeconstructionMode>('ghost-deconstruct');
  readonly #splitPosition = new Signal.State<number>(0.52);
  readonly #ghostOpacity = new Signal.State<number>(0.86);
  readonly #featherRadius = new Signal.State<number>(0.14);
  readonly #showBokehPreview = new Signal.State<boolean>(true);
  readonly #showColorGradePreview = new Signal.State<boolean>(true);

  readonly #appearance = new Signal.State<StudioAppearancePreference>(
    DEFAULT_CANVAS_UI_PREFERENCES.appearance,
  );
  readonly #leftPanelMode = new Signal.State<LeftPanelDisclosureMode>(
    DEFAULT_CANVAS_UI_PREFERENCES.leftPanelMode,
  );
  readonly #leftSplitPct = new Signal.State<number>(DEFAULT_CANVAS_UI_PREFERENCES.leftSplitPct);
  readonly #leftOpenSections = new Signal.State<readonly string[]>(
    DEFAULT_CANVAS_UI_PREFERENCES.leftOpenSections,
  );
  readonly #inspectorDock = new Signal.State<InspectorDockOrientation>(
    DEFAULT_CANVAS_UI_PREFERENCES.inspectorDock,
  );
  readonly #inspectorRightSplitPct = new Signal.State<number>(
    DEFAULT_CANVAS_UI_PREFERENCES.inspectorRightSplitPct,
  );
  readonly #inspectorBottomSplitPct = new Signal.State<number>(
    DEFAULT_CANVAS_UI_PREFERENCES.inspectorBottomSplitPct,
  );
  readonly #inspectorCollapsed = new Signal.State<boolean>(
    DEFAULT_CANVAS_UI_PREFERENCES.inspectorCollapsed,
  );
  readonly #debugUiEnabled = new Signal.State<boolean>(
    DEFAULT_CANVAS_UI_PREFERENCES.debugUiEnabled,
  );
  readonly #coherencyPopoverOpen = new Signal.State<boolean>(false);

  readonly #zoom = new Signal.State<number>(1);
  readonly #panOffset = new Signal.State<{ readonly x: number; readonly y: number }>({
    x: 0,
    y: 0,
  });
  readonly #cursorNormCoords = new Signal.State<{ readonly y: number; readonly x: number } | null>(
    null,
  );

  readonly #undoStack = new SignalArray<CanvasHistoryCheckpoint>([]);
  readonly #redoStack = new SignalArray<CanvasHistoryCheckpoint>([]);
  #historyTransactionDepth = 0;
  #transactionDidMutate = false;
  #suppressHistoryCapture = false;

  readonly #savedPrompts = new Signal.State<readonly SavedPromptRecord[]>([]);
  readonly #activeSavedPromptId = new Signal.State<string | null>(null);
  readonly #storedGenerations = new Signal.State<readonly StoredGenerationRecord[]>([]);

  readonly #ledger: Signal.State<PromptMutationLedger>;
  readonly #ollamaStatus = new Signal.State<OllamaServiceStatus>(DEFAULT_OLLAMA_STATUS);
  readonly #normalization = new Signal.State<NormalizationUiState>({
    phase: 'idle',
    lastResult: null,
    previousDraftForUndo: null,
    previousLedgerForUndo: null,
    errorMessage: null,
  });

  readonly #placeholderFrames = new SignalArray<CanvasPlaceholderFrame>([]);
  readonly #activeFrameId = new Signal.State<string | null>(null);
  readonly #placeholderOverride = new Signal.State<'auto' | 'force-show' | 'force-hide'>('auto');
  readonly #remoteSimilarity = new Signal.State<{
    readonly frameId: string;
    readonly compactPrompt: string;
    readonly decision: PromptSimilarityDecision;
  } | null>(null);

  readonly coherencyAdvisories: Signal.Computed<readonly PromptCoherencyAdvisory[]>;
  readonly deconstruction: Signal.Computed<CanvasDeconstructionPlan>;
  readonly snapshot: Signal.Computed<IdeogramCanvasSnapshot>;

  constructor(bootstrap?: IdeogramCanvasInitialBootstrap) {
    this.studioStore = new IdeogramStudioStore(bootstrap);
    const initialDraft = this.studioStore.draft.get();
    this.#ledger = new Signal.State<PromptMutationLedger>(createLedgerFromDraft(initialDraft));

    this.studioStore.setBeforeMutateHook(({ actionKey, label, coalesce }) => {
      this.#recordUndoCheckpointBeforeMutate(actionKey, label, coalesce);
    });

    if (bootstrap?.ollamaStatus) {
      this.#ollamaStatus.set(bootstrap.ollamaStatus);
    }

    if (bootstrap?.latestResult) {
      const bootFrame: CanvasPlaceholderFrame = {
        id: bootstrap.latestResult.imageId,
        label: `Generation ${bootstrap.latestResult.imageId}`,
        imageUrl: bootstrap.latestResult.imageUrl,
        width: bootstrap.latestResult.width,
        height: bootstrap.latestResult.height,
        draftAtCapture: initialDraft,
        introspection: bootstrap.latestResult,
        isSyntheticDemo: false,
      };
      this.#placeholderFrames.push(bootFrame);
      this.#activeFrameId.set(bootFrame.id);
    }

    this.coherencyAdvisories = new Signal.Computed<readonly PromptCoherencyAdvisory[]>(() =>
      analyzePromptCoherency(this.studioStore.draft.get(), this.#ledger.get()),
    );

    this.deconstruction = new Signal.Computed<CanvasDeconstructionPlan>(() => {
      const currentDraft = this.studioStore.draft.get();
      const validation = this.studioStore.validation.get();
      const frames = [...this.#placeholderFrames];
      const requestedId = this.#activeFrameId.get();
      const frame = requestedId ? (frames.find((f) => f.id === requestedId) ?? null) : null;

      if (!frame) {
        return Object.freeze({
          hasPlaceholderImage: false,
          placeholderVisible: false,
          placeholderDetachedReason: null,
          frame: null,
          similarity: null,
          ghostPatches: Object.freeze([]),
          erasedCavities: Object.freeze([]),
          globalExposureShift: 0,
          globalTintRgb: Object.freeze([1, 1, 1] as const),
          globalTintStrength: 0,
          backgroundBokehStrength: 0,
        });
      }

      const cachedRemote = this.#remoteSimilarity.get();
      const similarity =
        cachedRemote &&
        cachedRemote.frameId === frame.id &&
        cachedRemote.compactPrompt === validation.compactPrompt
          ? cachedRemote.decision
          : evaluateDeterministicPromptSimilarity(frame.draftAtCapture, currentDraft, 0.55);

      const override = this.#placeholderOverride.get();
      const mode = this.#deconstructionMode.get();
      const placeholderVisible =
        mode !== 'wireframe-only' &&
        (override === 'force-show' || (override === 'auto' && similarity.keepPlaceholder));

      const placeholderDetachedReason =
        !similarity.keepPlaceholder && override === 'auto'
          ? `Wholesale prompt change (${Math.round(similarity.sameSceneProbability * 100)}% scene continuity via ${similarity.model}) — previous generation detached.`
          : null;

      const originById = new Map(
        frame.draftAtCapture.caption.elements.map((el) => [el.id, el] as const),
      );
      const currentIds = new Set(currentDraft.caption.elements.map((el) => el.id));

      const ghostPatches: GpuGhostPatch[] = [];
      const erasedCavities: GpuErasedCavity[] = [];

      // Deleted elements leave an inpainted cavity at their originBBox
      for (const origEl of frame.draftAtCapture.caption.elements) {
        if (!currentIds.has(origEl.id)) {
          const origBBox = parseElementBBox(origEl);
          if (origBBox) {
            erasedCavities.push({
              id: origEl.id,
              originBBox: origBBox,
            });
          }
        }
      }

      const showColorGrade = this.#showColorGradePreview.get();
      const showBokeh = this.#showBokehPreview.get();
      const photoLower = currentDraft.caption.photo.toLowerCase();
      const globalShallowDof =
        showBokeh &&
        currentDraft.caption.styleEnabled &&
        currentDraft.caption.styleBranch === 'photo' &&
        (photoLower.includes('f/1.4') ||
          photoLower.includes('f/1.8') ||
          photoLower.includes('shallow depth') ||
          photoLower.includes('bokeh'));

      for (const curEl of currentDraft.caption.elements) {
        const origEl = originById.get(curEl.id);
        const curBBox = parseElementBBox(curEl);
        if (!origEl) continue;
        const origBBox = parseElementBBox(origEl);
        if (!origBBox) continue;

        if (!curBBox) {
          // Element had bbox disabled
          erasedCavities.push({ id: curEl.id, originBBox: origBBox });
          continue;
        }

        const moved = bboxesDiffer(origBBox, curBBox);
        // Also check if verbatim text changed so old text cavity is masked
        const textChanged = curEl.type === 'text' && origEl.text.trim() !== curEl.text.trim();
        if (moved || textChanged) {
          erasedCavities.push({ id: curEl.id, originBBox: origBBox });
        }

        const origRgb = averagePaletteRgb(origEl.colorPalette);
        const curRgb = averagePaletteRgb(curEl.colorPalette);
        let tintRgb: readonly [number, number, number] = [1, 1, 1];
        let tintStrength = 0;

        if (showColorGrade && curRgb) {
          tintRgb = curRgb;
          if (!origRgb) {
            tintStrength = 0.24;
          } else {
            const delta = Math.hypot(
              curRgb[0] - origRgb[0],
              curRgb[1] - origRgb[1],
              curRgb[2] - origRgb[2],
            );
            tintStrength = delta > 0.04 ? Math.min(0.55, delta * 0.65) : 0;
          }
        }

        const descLower = curEl.desc.toLowerCase();
        const wantsBlur =
          showBokeh &&
          (descLower.includes('bokeh') ||
            descLower.includes('blurred') ||
            descLower.includes('out-of-focus'));
        const blurAmount = wantsBlur ? 0.65 : 0;

        if ((moved && !textChanged) || tintStrength > 0.01 || blurAmount > 0) {
          ghostPatches.push({
            elementId: curEl.id,
            originBBox: origBBox,
            currentBBox: curBBox,
            isMovedOrResized: moved,
            tintRgb,
            tintStrength,
            blurAmount,
          });
        }
      }

      // Global lighting & palette shift between frame capture and current draft
      let globalExposureShift = 0;
      let globalTintRgb: readonly [number, number, number] = [1, 1, 1];
      let globalTintStrength = 0;

      if (showColorGrade && currentDraft.caption.styleEnabled) {
        const origLight = frame.draftAtCapture.caption.lighting.toLowerCase();
        const curLight = currentDraft.caption.lighting.toLowerCase();
        const origLowKey = origLight.includes('low-key') || origLight.includes('dim');
        const curLowKey = curLight.includes('low-key') || curLight.includes('dim');
        if (curLowKey && !origLowKey) globalExposureShift = -0.18;
        else if (!curLowKey && origLowKey) globalExposureShift = 0.16;

        const origGlobalRgb = averagePaletteRgb(frame.draftAtCapture.caption.colorPalette);
        const curGlobalRgb = averagePaletteRgb(currentDraft.caption.colorPalette);
        if (curGlobalRgb && origGlobalRgb) {
          const dist = Math.hypot(
            curGlobalRgb[0] - origGlobalRgb[0],
            curGlobalRgb[1] - origGlobalRgb[1],
            curGlobalRgb[2] - origGlobalRgb[2],
          );
          if (dist > 0.05) {
            globalTintRgb = curGlobalRgb;
            globalTintStrength = Math.min(0.35, dist * 0.55);
          }
        }
      }

      return Object.freeze({
        hasPlaceholderImage: true,
        placeholderVisible,
        placeholderDetachedReason,
        frame,
        similarity,
        ghostPatches: Object.freeze(ghostPatches),
        erasedCavities: Object.freeze(erasedCavities),
        globalExposureShift,
        globalTintRgb,
        globalTintStrength,
        backgroundBokehStrength: globalShallowDof ? 0.45 : 0,
      });
    });

    this.snapshot = new Signal.Computed<IdeogramCanvasSnapshot>(() => {
      const studio = this.studioStore.snapshot.get();
      const rawSelection = this.#selection.get();
      let selectedElement: ElementFormDraft | null = null;
      let selectedElementIndex = -1;

      if (rawSelection.kind === 'element') {
        selectedElementIndex = studio.draft.caption.elements.findIndex(
          (el) => el.id === rawSelection.elementId,
        );
        selectedElement =
          selectedElementIndex >= 0
            ? (studio.draft.caption.elements[selectedElementIndex] ?? null)
            : null;
      }

      const effectiveSelection: CanvasSelectionTarget =
        rawSelection.kind === 'element' && !selectedElement ? { kind: 'scene' } : rawSelection;

      const undoTop =
        this.#undoStack.length > 0 ? (this.#undoStack[this.#undoStack.length - 1] ?? null) : null;
      const redoTop =
        this.#redoStack.length > 0 ? (this.#redoStack[this.#redoStack.length - 1] ?? null) : null;

      return Object.freeze({
        studio,
        selection: effectiveSelection,
        inspectorTab: this.#inspectorTab.get(),
        selectedElement,
        selectedElementIndex,
        activeTool: this.#activeTool.get(),
        deconstructionMode: this.#deconstructionMode.get(),
        splitPosition: this.#splitPosition.get(),
        ghostOpacity: this.#ghostOpacity.get(),
        featherRadius: this.#featherRadius.get(),
        showBokehPreview: this.#showBokehPreview.get(),
        showColorGradePreview: this.#showColorGradePreview.get(),
        appearance: this.#appearance.get(),
        leftPanelMode: this.#leftPanelMode.get(),
        leftSplitPct: this.#leftSplitPct.get(),
        leftOpenSections: this.#leftOpenSections.get(),
        inspectorDock: this.#inspectorDock.get(),
        inspectorRightSplitPct: this.#inspectorRightSplitPct.get(),
        inspectorBottomSplitPct: this.#inspectorBottomSplitPct.get(),
        inspectorCollapsed: this.#inspectorCollapsed.get(),
        debugUiEnabled: this.#debugUiEnabled.get(),
        coherencyPopoverOpen: this.#coherencyPopoverOpen.get(),
        zoom: this.#zoom.get(),
        panOffset: this.#panOffset.get(),
        cursorNormCoords: this.#cursorNormCoords.get(),
        canUndo: undoTop !== null,
        canRedo: redoTop !== null,
        undoLabel: undoTop?.label ?? null,
        redoLabel: redoTop?.label ?? null,
        savedPrompts: this.#savedPrompts.get(),
        activeSavedPromptId: this.#activeSavedPromptId.get(),
        storedGenerations: this.#storedGenerations.get(),
        ledger: this.#ledger.get(),
        coherencyAdvisories: this.coherencyAdvisories.get(),
        ollamaStatus: this.#ollamaStatus.get(),
        normalization: this.#normalization.get(),
        placeholderFrames: Object.freeze([...this.#placeholderFrames]),
        activeFrameId: this.#activeFrameId.get(),
        placeholderOverride: this.#placeholderOverride.get(),
        deconstruction: this.deconstruction.get(),
      });
    });
  }

  #createCurrentCheckpoint(actionKey: string, label: string): CanvasHistoryCheckpoint {
    return {
      actionKey,
      label,
      timestampMs: Date.now(),
      presetId: this.studioStore.snapshot.get().presetId,
      draft: structuredClone(this.studioStore.draft.get()),
      ledger: structuredClone(this.#ledger.get()),
      selection: this.#selection.get(),
      inspectorTab: this.#inspectorTab.get(),
      activeFrameId: this.#activeFrameId.get(),
      placeholderOverride: this.#placeholderOverride.get(),
      deconstructionMode: this.#deconstructionMode.get(),
    };
  }

  #recordUndoCheckpointBeforeMutate(actionKey: string, label: string, coalesce: boolean): void {
    if (this.#suppressHistoryCapture) return;

    if (this.#historyTransactionDepth > 0) {
      this.#transactionDidMutate = true;
      return;
    }

    const now = Date.now();
    const top =
      this.#undoStack.length > 0 ? (this.#undoStack[this.#undoStack.length - 1] ?? null) : null;

    if (
      coalesce &&
      top &&
      top.actionKey === actionKey &&
      now - top.timestampMs <= COALESCE_WINDOW_MS
    ) {
      // Update timestamp so rapid typing / scrubbing stays inside one coalesced undo step
      this.#undoStack.splice(this.#undoStack.length - 1, 1, {
        ...top,
        timestampMs: now,
      });
      this.#redoStack.splice(0, this.#redoStack.length);
      return;
    }

    this.#pushUndoCheckpoint(this.#createCurrentCheckpoint(actionKey, label));
  }

  #pushUndoCheckpoint(checkpoint: CanvasHistoryCheckpoint): void {
    this.#undoStack.push(checkpoint);
    if (this.#undoStack.length > MAX_UNDO_HISTORY) {
      this.#undoStack.splice(0, this.#undoStack.length - MAX_UNDO_HISTORY);
    }
    this.#redoStack.splice(0, this.#redoStack.length);
  }

  beginHistoryTransaction(label: string): void {
    if (this.#historyTransactionDepth === 0 && !this.#suppressHistoryCapture) {
      this.#transactionDidMutate = false;
      this.#pushUndoCheckpoint(this.#createCurrentCheckpoint(`tx:${Date.now()}`, label));
    }
    this.#historyTransactionDepth += 1;
  }

  endHistoryTransaction(): void {
    if (this.#historyTransactionDepth <= 0) return;
    this.#historyTransactionDepth -= 1;
    if (this.#historyTransactionDepth === 0 && !this.#transactionDidMutate) {
      // Discard no-op transaction checkpoint (e.g. pointerdown + pointerup without dragging)
      if (this.#undoStack.length > 0) {
        this.#undoStack.splice(this.#undoStack.length - 1, 1);
      }
    }
  }

  #runAtomicTransaction<T>(label: string, fn: () => T): T {
    this.beginHistoryTransaction(label);
    try {
      const result = fn();
      this.#transactionDidMutate = true;
      return result;
    } finally {
      this.endHistoryTransaction();
    }
  }

  undo(): boolean {
    if (this.#undoStack.length === 0) return false;
    const target = this.#undoStack[this.#undoStack.length - 1];
    if (!target) return false;

    const currentForRedo = this.#createCurrentCheckpoint(target.actionKey, target.label);
    this.#undoStack.splice(this.#undoStack.length - 1, 1);
    this.#redoStack.push(currentForRedo);

    this.#suppressHistoryCapture = true;
    try {
      this.studioStore.restoreDraftSnapshot(
        target.draft,
        target.presetId,
        `Undid: ${target.label}.`,
      );
      this.#ledger.set(target.ledger);
      this.#selection.set(target.selection);
      this.#inspectorTab.set(target.inspectorTab);
      if (this.#activeFrameId.get() !== target.activeFrameId) {
        this.#remoteSimilarity.set(null);
      }
      this.#activeFrameId.set(target.activeFrameId);
      this.#placeholderOverride.set(target.placeholderOverride);
      this.#deconstructionMode.set(target.deconstructionMode);
    } finally {
      this.#suppressHistoryCapture = false;
    }
    return true;
  }

  redo(): boolean {
    if (this.#redoStack.length === 0) return false;
    const target = this.#redoStack[this.#redoStack.length - 1];
    if (!target) return false;

    const currentForUndo = this.#createCurrentCheckpoint(target.actionKey, target.label);
    this.#redoStack.splice(this.#redoStack.length - 1, 1);
    this.#undoStack.push(currentForUndo);

    this.#suppressHistoryCapture = true;
    try {
      this.studioStore.restoreDraftSnapshot(
        target.draft,
        target.presetId,
        `Redid: ${target.label}.`,
      );
      this.#ledger.set(target.ledger);
      this.#selection.set(target.selection);
      this.#inspectorTab.set(target.inspectorTab);
      if (this.#activeFrameId.get() !== target.activeFrameId) {
        this.#remoteSimilarity.set(null);
      }
      this.#activeFrameId.set(target.activeFrameId);
      this.#placeholderOverride.set(target.placeholderOverride);
      this.#deconstructionMode.set(target.deconstructionMode);
    } finally {
      this.#suppressHistoryCapture = false;
    }
    return true;
  }

  getUiPreferences(): CanvasUiPreferences {
    return Object.freeze({
      appearance: this.#appearance.get(),
      leftPanelMode: this.#leftPanelMode.get(),
      leftSplitPct: this.#leftSplitPct.get(),
      leftOpenSections: this.#leftOpenSections.get(),
      inspectorDock: this.#inspectorDock.get(),
      inspectorRightSplitPct: this.#inspectorRightSplitPct.get(),
      inspectorBottomSplitPct: this.#inspectorBottomSplitPct.get(),
      inspectorCollapsed: this.#inspectorCollapsed.get(),
      debugUiEnabled: this.#debugUiEnabled.get(),
    });
  }

  hydrateUiPreferences(prefs: CanvasUiPreferences): void {
    this.#appearance.set(prefs.appearance);
    this.#leftPanelMode.set(prefs.leftPanelMode);
    this.#leftSplitPct.set(prefs.leftSplitPct);
    this.#leftOpenSections.set(prefs.leftOpenSections);
    this.#inspectorDock.set(prefs.inspectorDock);
    this.#inspectorRightSplitPct.set(prefs.inspectorRightSplitPct);
    this.#inspectorBottomSplitPct.set(prefs.inspectorBottomSplitPct);
    this.#inspectorCollapsed.set(prefs.inspectorCollapsed);
    this.#debugUiEnabled.set(prefs.debugUiEnabled);
  }

  setAppearance(appearance: StudioAppearancePreference): void {
    this.#appearance.set(appearance);
  }

  cycleAppearance(): StudioAppearancePreference {
    const cur = this.#appearance.get();
    const next: StudioAppearancePreference =
      cur === 'auto' ? 'dark' : cur === 'dark' ? 'light' : 'auto';
    this.#appearance.set(next);
    return next;
  }

  setLeftPanelMode(mode: LeftPanelDisclosureMode): void {
    this.#leftPanelMode.set(mode);
  }

  toggleLeftPanelMode(): void {
    this.#leftPanelMode.set(this.#leftPanelMode.get() === 'expanded' ? 'rail' : 'expanded');
  }

  setLeftSplitPct(pct: number): void {
    if (!Number.isFinite(pct)) return;
    this.#leftSplitPct.set(Math.max(11, Math.min(34, Number(pct.toFixed(1)))));
  }

  setLeftOpenSections(sections: readonly string[]): void {
    this.#leftOpenSections.set(Object.freeze([...sections]));
  }

  setInspectorDock(dock: InspectorDockOrientation): void {
    this.#inspectorDock.set(dock);
    if (this.#inspectorCollapsed.get()) {
      this.#inspectorCollapsed.set(false);
    }
  }

  toggleInspectorDock(): void {
    this.setInspectorDock(this.#inspectorDock.get() === 'right' ? 'bottom' : 'right');
  }

  setInspectorSplitPct(pct: number): void {
    if (!Number.isFinite(pct)) return;
    if (this.#inspectorDock.get() === 'bottom') {
      this.#inspectorBottomSplitPct.set(Math.max(32, Math.min(82, Number(pct.toFixed(1)))));
    } else {
      this.#inspectorRightSplitPct.set(Math.max(42, Math.min(84, Number(pct.toFixed(1)))));
    }
  }

  setDebugUiEnabled(enabled: boolean): void {
    this.#debugUiEnabled.set(enabled);
  }

  toggleDebugUi(): void {
    this.#debugUiEnabled.set(!this.#debugUiEnabled.get());
  }

  setSavedPrompts(records: readonly SavedPromptRecord[]): void {
    this.#savedPrompts.set(Object.freeze([...records]));
  }

  setActiveSavedPromptId(id: string | null): void {
    this.#activeSavedPromptId.set(id);
  }

  loadSavedPromptRecord(record: SavedPromptRecord): void {
    this.#runAtomicTransaction(`Load saved prompt "${record.title}"`, () => {
      this.studioStore.replaceDraft(
        structuredClone(record.draft),
        `Loaded saved prompt "${record.title}".`,
      );
      this.#ledger.set(createLedgerFromDraft(record.draft));
      this.#activeSavedPromptId.set(record.id);
      this.#selection.set({ kind: 'scene' });
    });
  }

  hydrateStoredGenerations(
    records: readonly StoredGenerationRecord[],
    autoActivateMatching = true,
  ): void {
    this.#storedGenerations.set(Object.freeze([...records]));
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const rec = records[i];
      if (!rec) continue;
      const imageUrl = rec.imageDataUrl ?? rec.introspection.imageUrl;
      const frame: CanvasPlaceholderFrame = {
        id: rec.id,
        label: `${rec.introspection.imageId} (${rec.introspection.width}×${rec.introspection.height})`,
        imageUrl,
        width: rec.introspection.width,
        height: rec.introspection.height,
        draftAtCapture: rec.draftAtSubmission,
        introspection: rec.introspection,
        isSyntheticDemo: false,
      };
      const existingIdx = this.#placeholderFrames.findIndex((f) => f.id === frame.id);
      if (existingIdx >= 0) {
        this.#placeholderFrames.splice(existingIdx, 1, frame);
      } else {
        this.#placeholderFrames.unshift(frame);
      }
    }

    if (autoActivateMatching && !this.#activeFrameId.get() && records.length > 0) {
      const currentDraft = this.studioStore.draft.get();
      const matching = records.find(
        (rec) =>
          evaluateDeterministicPromptSimilarity(rec.draftAtSubmission, currentDraft, 0.55)
            .keepPlaceholder,
      );
      if (matching) {
        this.#activeFrameId.set(matching.id);
        this.#placeholderOverride.set('auto');
        if (this.#deconstructionMode.get() === 'wireframe-only') {
          this.#deconstructionMode.set('ghost-deconstruct');
        }
      }
    }
  }

  activateStoredGeneration(
    record: StoredGenerationRecord,
    options: { readonly restorePrompt?: boolean } = {},
  ): void {
    const imageUrl = record.imageDataUrl ?? record.introspection.imageUrl;
    const frame: CanvasPlaceholderFrame = {
      id: record.id,
      label: `${record.introspection.imageId} (${record.introspection.width}×${record.introspection.height})`,
      imageUrl,
      width: record.introspection.width,
      height: record.introspection.height,
      draftAtCapture: record.draftAtSubmission,
      introspection: record.introspection,
      isSyntheticDemo: false,
    };

    const isFrameAlreadyVisible =
      this.#activeFrameId.get() === record.id && this.deconstruction.get().placeholderVisible;

    if (options.restorePrompt) {
      const draftUnchanged =
        JSON.stringify(this.studioStore.draft.get()) === JSON.stringify(record.draftAtSubmission);
      if (isFrameAlreadyVisible && draftUnchanged) {
        this.studioStore.announce(
          `Generation ${record.introspection.imageId} and its prompt are already active.`,
        );
        return;
      }

      this.#runAtomicTransaction(`Restore generation ${record.introspection.imageId}`, () => {
        this.studioStore.replaceDraft(
          structuredClone(record.draftAtSubmission),
          `Restored prompt and canvas generation ${record.introspection.imageId}.`,
        );
        this.#ledger.set(createLedgerFromDraft(record.draftAtSubmission));
        this.registerPlaceholderFrame(frame, true);
      });
      return;
    }

    if (isFrameAlreadyVisible) {
      this.studioStore.announce(
        `Generation ${record.introspection.imageId} is already placed on canvas.`,
      );
      return;
    }

    this.#runAtomicTransaction(`Place generation ${record.introspection.imageId} on canvas`, () => {
      this.registerPlaceholderFrame(frame, true);
      this.#placeholderOverride.set('force-show');
      this.studioStore.announce(`Placed generation ${record.introspection.imageId} on canvas.`);
    });
  }

  setInspectorTab(tab: InspectorTabId): void {
    this.#inspectorTab.set(tab);
    if (this.#inspectorCollapsed.get()) {
      this.#inspectorCollapsed.set(false);
    }
  }

  select(target: CanvasSelectionTarget): void {
    if (target.kind === 'envelope' || target.kind === 'json') {
      this.#inspectorTab.set(target.kind);
    } else {
      this.#selection.set(target);
      this.#inspectorTab.set('design');
    }
    if (this.#inspectorCollapsed.get()) {
      this.#inspectorCollapsed.set(false);
    }
  }

  selectLocation(location: CoherencyTargetLocation): void {
    if (location === 'high_level_description') {
      this.select({ kind: 'scene' });
    } else if (location === 'background') {
      this.select({ kind: 'background' });
    } else if (location === 'instruction_caption') {
      this.select({ kind: 'envelope' });
    } else if (location.startsWith('style_')) {
      this.select({ kind: 'style' });
    } else if (location.startsWith('element:')) {
      this.select({ kind: 'element', elementId: location.slice('element:'.length) });
    }
  }

  setActiveTool(tool: CanvasToolId): void {
    this.#activeTool.set(tool);
  }

  setDeconstructionMode(mode: CanvasDeconstructionMode): void {
    this.#deconstructionMode.set(mode);
  }

  setSplitPosition(pos: number): void {
    this.#splitPosition.set(Math.max(0.05, Math.min(0.95, pos)));
  }

  setGhostOpacity(opacity: number): void {
    this.#ghostOpacity.set(Math.max(0.2, Math.min(1, opacity)));
  }

  setFeatherRadius(radius: number): void {
    this.#featherRadius.set(Math.max(0.01, Math.min(0.4, radius)));
  }

  setShowBokehPreview(enabled: boolean): void {
    this.#showBokehPreview.set(enabled);
  }

  setShowColorGradePreview(enabled: boolean): void {
    this.#showColorGradePreview.set(enabled);
  }

  setInspectorCollapsed(collapsed: boolean): void {
    this.#inspectorCollapsed.set(collapsed);
  }

  toggleInspectorCollapsed(): void {
    this.#inspectorCollapsed.set(!this.#inspectorCollapsed.get());
  }

  setCoherencyPopoverOpen(open: boolean): void {
    this.#coherencyPopoverOpen.set(open);
  }

  setZoom(zoom: number): void {
    this.#zoom.set(Math.max(0.4, Math.min(3, Number(zoom.toFixed(2)))));
  }

  setPanOffset(x: number, y: number): void {
    this.#panOffset.set({ x: Math.round(x), y: Math.round(y) });
  }

  resetViewport(): void {
    this.#zoom.set(1);
    this.#panOffset.set({ x: 0, y: 0 });
  }

  setCursorNormCoords(coords: { readonly y: number; readonly x: number } | null): void {
    this.#cursorNormCoords.set(coords);
  }

  loadPreset(presetId: string): void {
    this.#runAtomicTransaction(`Load preset ${presetId}`, () => {
      this.studioStore.loadPreset(presetId);
      const freshDraft = this.studioStore.draft.get();
      this.#ledger.set(createLedgerFromDraft(freshDraft));
      this.#activeSavedPromptId.set(null);
      this.#selection.set({ kind: 'scene' });
      this.#placeholderOverride.set('auto');
      this.#normalization.set({
        phase: 'idle',
        lastResult: null,
        previousDraftForUndo: null,
        previousLedgerForUndo: null,
        errorMessage: null,
      });
    });
  }

  addElementAtBBox(
    type: 'obj' | 'text',
    bbox: IdeogramBBox,
    initialPatch?: Partial<ElementFormDraft>,
  ): string {
    return this.#runAtomicTransaction(
      `Add ${type === 'text' ? 'typography' : 'object'} box`,
      () => {
        const id = this.studioStore.addElement(type);
        const elements = this.studioStore.draft.get().caption.elements;
        const idx = elements.findIndex((e) => e.id === id);
        if (idx >= 0) {
          this.studioStore.updateElement(idx, {
            bboxEnabled: true,
            yMin: String(bbox[0]),
            xMin: String(bbox[1]),
            yMax: String(bbox[2]),
            xMax: String(bbox[3]),
            ...initialPatch,
          });
        }
        this.#activeTool.set('select');
        this.select({ kind: 'element', elementId: id });
        return id;
      },
    );
  }

  duplicateElement(elementId: string): string | null {
    const elements = this.studioStore.draft.get().caption.elements;
    const source = elements.find((e) => e.id === elementId);
    if (!source) return null;

    const bbox = parseElementBBox(source) ?? [200, 200, 600, 600];
    const dy = Math.min(60, 1000 - bbox[2]);
    const dx = Math.min(60, 1000 - bbox[3]);
    const shifted: IdeogramBBox = [
      Math.max(0, Math.min(960, bbox[0] + (dy > 15 ? dy : -35))),
      Math.max(0, Math.min(960, bbox[1] + (dx > 15 ? dx : -35))),
      Math.max(40, Math.min(1000, bbox[2] + (dy > 15 ? dy : -35))),
      Math.max(40, Math.min(1000, bbox[3] + (dx > 15 ? dx : -35))),
    ];

    return this.addElementAtBBox(source.type, shifted, {
      bboxEnabled: source.bboxEnabled,
      text: source.text,
      desc: source.desc,
      colorPalette: [...source.colorPalette],
    });
  }

  removeElementWithTracking(elementId: string): void {
    const elements = this.studioStore.draft.get().caption.elements;
    if (elements.length <= 1) return;
    const idx = elements.findIndex((e) => e.id === elementId);
    if (idx < 0) return;
    const target = elements[idx];
    if (!target) return;

    this.#runAtomicTransaction(`Delete element #${idx + 1}`, () => {
      const removedRec = buildRemovedElementRecord(target, idx);
      const currentLedger = this.#ledger.get();
      this.#ledger.set({
        ...currentLedger,
        removedElements: [
          ...currentLedger.removedElements.filter((r) => r.id !== removedRec.id),
          removedRec,
        ],
      });

      this.studioStore.removeElement(idx);
      const remaining = this.studioStore.draft.get().caption.elements;
      const nextSelected = remaining[Math.min(idx, remaining.length - 1)];
      this.#selection.set(
        nextSelected ? { kind: 'element', elementId: nextSelected.id } : { kind: 'scene' },
      );
    });
  }

  updateElementBBoxById(elementId: string, bbox: IdeogramBBox): void {
    const elements = this.studioStore.draft.get().caption.elements;
    const idx = elements.findIndex((e) => e.id === elementId);
    if (idx < 0) return;
    this.studioStore.updateElement(idx, {
      bboxEnabled: true,
      yMin: String(Math.round(bbox[0])),
      xMin: String(Math.round(bbox[1])),
      yMax: String(Math.round(bbox[2])),
      xMax: String(Math.round(bbox[3])),
    });
  }

  promoteElementToHero(elementId: string): void {
    this.#runAtomicTransaction('Promote element to Hero #1', () => {
      let elements = this.studioStore.draft.get().caption.elements;
      let idx = elements.findIndex((e) => e.id === elementId);
      while (idx > 0) {
        this.studioStore.moveElement(idx, -1);
        elements = this.studioStore.draft.get().caption.elements;
        idx = elements.findIndex((e) => e.id === elementId);
      }
    });
  }

  sampleColorIntoSelection(hex: string): void {
    const normalized = normalizeHexColor(hex);
    const sel = this.snapshot.get().selection;
    if (sel.kind === 'element') {
      const idx = this.studioStore.draft
        .get()
        .caption.elements.findIndex((e) => e.id === sel.elementId);
      const el = idx >= 0 ? this.studioStore.draft.get().caption.elements[idx] : undefined;
      if (idx >= 0 && el) {
        if (!el.colorPalette.includes(normalized)) {
          if (el.colorPalette.length < 5) {
            this.studioStore.addElementColor(idx, normalized);
          } else {
            this.studioStore.setElementColor(idx, el.colorPalette.length - 1, normalized);
          }
        }
        return;
      }
    }
    const globalPalette = this.studioStore.draft.get().caption.colorPalette;
    if (!globalPalette.includes(normalized)) {
      if (globalPalette.length < 16) {
        this.studioStore.addStyleColor(normalized);
      } else {
        this.studioStore.setStyleColor(globalPalette.length - 1, normalized);
      }
    }
  }

  dismissAdvisory(advisoryId: string): void {
    const cur = this.#ledger.get();
    if (cur.dismissedAdvisoryIds.includes(advisoryId)) return;
    this.#ledger.set({
      ...cur,
      dismissedAdvisoryIds: [...cur.dismissedAdvisoryIds, advisoryId],
    });
  }

  applyQuickFix(advisory: PromptCoherencyAdvisory): void {
    const qf = advisory.quickFix;
    if (!qf) return;

    this.#runAtomicTransaction(`Quick fix: ${qf.label}`, () => {
      switch (qf.kind) {
        case 'append-bokeh-cue': {
          const idx = this.studioStore.draft
            .get()
            .caption.elements.findIndex((e) => e.id === qf.elementId);
          const el = idx >= 0 ? this.studioStore.draft.get().caption.elements[idx] : undefined;
          if (idx >= 0 && el) {
            this.studioStore.updateElement(idx, {
              desc: `${el.desc.trim().replace(/\.$/, '')}, softly blurred in shallow depth-of-field bokeh.`,
            });
          }
          break;
        }
        case 'unbox-spanning-surface': {
          const idx = this.studioStore.draft
            .get()
            .caption.elements.findIndex((e) => e.id === qf.elementId);
          if (idx >= 0) {
            this.studioStore.updateElement(idx, { bboxEnabled: false });
          }
          break;
        }
        case 'sync-element-colors-to-global':
        case 'add-shadow-floor-hex': {
          if (qf.hexToAdd) {
            this.studioStore.addStyleColor(qf.hexToAdd);
          }
          break;
        }
        case 'compile-edits-to-instruction': {
          const removed = this.#ledger.get().removedElements;
          if (removed.length > 0) {
            this.studioStore.setHighLevelInstruction(
              `Remove ${removed.map((r) => r.label).join(', ')} while keeping the remaining subjects, surfaces, and lighting identical.`,
            );
            for (const rem of removed) {
              this.studioStore.addInstructionEntry('contentChanges', 'object_remove');
              const list = this.studioStore.draft.get().instruction.contentChanges;
              this.studioStore.updateInstructionEntry('contentChanges', list.length - 1, {
                type: 'object_remove',
                desc: `Remove ${rem.desc || rem.label} and cleanly reconstruct the background behind it.`,
              });
            }
          }
          break;
        }
      }
    });
  }

  setOllamaStatus(status: OllamaServiceStatus): void {
    this.#ollamaStatus.set(status);
  }

  setNormalizationPhase(
    phase: NormalizationUiState['phase'],
    errorMessage: string | null = null,
  ): void {
    this.#normalization.set({
      ...this.#normalization.get(),
      phase,
      errorMessage,
    });
  }

  applyNormalizationResult(result: PromptNormalizationResult): void {
    const previousDraft = structuredClone(this.studioStore.draft.get());
    const previousLedger = structuredClone(this.#ledger.get());
    this.#runAtomicTransaction(`Normalize prompt via ${result.model}`, () => {
      this.studioStore.replaceDraft(
        result.normalizedDraft,
        `Normalized ${result.changedFields.length} prompt field${result.changedFields.length === 1 ? '' : 's'} via ${result.model}.`,
      );
      this.#ledger.set(createLedgerFromDraft(result.normalizedDraft));
      this.#normalization.set({
        phase: 'succeeded',
        lastResult: result,
        previousDraftForUndo: previousDraft,
        previousLedgerForUndo: previousLedger,
        errorMessage: null,
      });
    });
  }

  undoLastNormalization(): void {
    const norm = this.#normalization.get();
    if (!norm.previousDraftForUndo) return;
    if (
      this.#undoStack.length > 0 &&
      this.#undoStack[this.#undoStack.length - 1]?.label.startsWith('Normalize prompt')
    ) {
      this.undo();
    } else {
      this.#runAtomicTransaction('Revert normalization', () => {
        if (!norm.previousDraftForUndo) return;
        this.studioStore.replaceDraft(norm.previousDraftForUndo, 'Reverted prompt normalization.');
        if (norm.previousLedgerForUndo) {
          this.#ledger.set(norm.previousLedgerForUndo);
        }
      });
    }
    this.#normalization.set({
      phase: 'idle',
      lastResult: null,
      previousDraftForUndo: null,
      previousLedgerForUndo: null,
      errorMessage: null,
    });
  }

  recordGenerationPackage(
    result: IdeogramIntrospectionPackage,
    draftAtSubmission: IdeogramFormDraft,
    durableImageUrl?: string | null,
  ): void {
    this.studioStore.recordGenerationResult(result);
    const frame: CanvasPlaceholderFrame = {
      id: result.imageId,
      label: `${result.imageId} (${result.width}×${result.height})`,
      imageUrl: durableImageUrl ?? result.imageUrl,
      width: result.width,
      height: result.height,
      draftAtCapture: structuredClone(draftAtSubmission),
      introspection: result,
      isSyntheticDemo: false,
    };
    const existingIdx = this.#placeholderFrames.findIndex((f) => f.id === frame.id);
    if (existingIdx >= 0) {
      this.#placeholderFrames.splice(existingIdx, 1, frame);
    } else {
      this.#placeholderFrames.unshift(frame);
    }
    this.#remoteSimilarity.set(null);
    this.#activeFrameId.set(frame.id);
    this.#placeholderOverride.set('auto');
    if (this.#deconstructionMode.get() === 'wireframe-only') {
      this.#deconstructionMode.set('ghost-deconstruct');
    }
    this.#ledger.set(createLedgerFromDraft(draftAtSubmission));
  }

  registerPlaceholderFrame(frame: CanvasPlaceholderFrame, makeActive = true): void {
    const existingIdx = this.#placeholderFrames.findIndex((f) => f.id === frame.id);
    if (existingIdx >= 0) {
      this.#placeholderFrames.splice(existingIdx, 1, frame);
    } else {
      this.#placeholderFrames.unshift(frame);
    }
    if (makeActive) {
      this.#remoteSimilarity.set(null);
      this.#activeFrameId.set(frame.id);
      this.#placeholderOverride.set('auto');
      if (this.#deconstructionMode.get() === 'wireframe-only') {
        this.#deconstructionMode.set('ghost-deconstruct');
      }
    }
  }

  placeReferenceFrame(frame: CanvasPlaceholderFrame, label = `Place ${frame.label}`): void {
    this.#runAtomicTransaction(label, () => {
      this.registerPlaceholderFrame(frame, true);
      const sim = evaluateDeterministicPromptSimilarity(
        frame.draftAtCapture,
        this.studioStore.draft.get(),
        0.55,
      );
      this.#placeholderOverride.set(sim.keepPlaceholder ? 'auto' : 'force-show');
      this.studioStore.announce(`Placed ${frame.label} on canvas.`);
    });
  }

  setActivePlaceholderFrame(frameId: string | null): void {
    if (this.#activeFrameId.get() === frameId) return;
    this.#runAtomicTransaction(
      frameId ? `Switch canvas plate (${frameId})` : 'Clear canvas plate',
      () => {
        this.#remoteSimilarity.set(null);
        this.#activeFrameId.set(frameId);
        this.#placeholderOverride.set('auto');
        if (frameId && this.#deconstructionMode.get() === 'wireframe-only') {
          this.#deconstructionMode.set('ghost-deconstruct');
        }
      },
    );
  }

  setPlaceholderOverride(override: 'auto' | 'force-show' | 'force-hide'): void {
    if (this.#placeholderOverride.get() === override) return;
    const label =
      override === 'force-hide'
        ? 'Detach canvas plate'
        : override === 'force-show'
          ? 'Re-attach canvas plate'
          : 'Auto-match canvas plate';
    this.#runAtomicTransaction(label, () => {
      this.#placeholderOverride.set(override);
      if (override === 'force-show' && this.#deconstructionMode.get() === 'wireframe-only') {
        this.#deconstructionMode.set('ghost-deconstruct');
      }
    });
  }

  recordRemoteSimilarityDecision(
    frameId: string,
    compactPrompt: string,
    decision: PromptSimilarityDecision,
  ): void {
    this.#remoteSimilarity.set({
      frameId,
      compactPrompt,
      decision,
    });
  }
}
