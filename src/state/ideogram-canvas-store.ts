import { Signal } from 'signal-polyfill';
import { SignalArray } from 'signal-utils/array';
import {
  ASPECT_RATIO_PRESETS,
  type AspectRatioPreset,
  type ElementFormDraft,
  type ElementTypographyStyle,
  type IdeogramBBox,
  type IdeogramFormDraft,
  type IdeogramIntrospectionPackage,
  type IdeogramOperation,
  type IdeogramUploadedFileMeta,
  type StyleBranch,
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
  type BlankCanvasScaffoldId,
  buildScaffoldDraft,
  CANVAS_BBOX_PLACEMENT_PRESETS,
  type CanvasEditDeltaSummary,
  compileCanvasSpatialEditsToInstruction,
  composeSceneNarrativeFromBoxes,
  computeCanvasEditDelta,
  formatHumanGenerationLabel,
} from './canvas-workflow-helpers.js';
import { IDEOGRAM_STARTER_PRESETS } from './ideogram-presets.js';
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
import { computeTypographyBBoxUpdate, resolveElementTypography } from './typography-helpers.js';
import {
  type ActiveCanvasSessionRecord,
  type CanvasUiPreferences,
  DEFAULT_CANVAS_UI_PREFERENCES,
  type InspectorDockOrientation,
  type LeftPanelDisclosureMode,
  type PersistedReferenceAssetMeta,
  type SavedPromptRecord,
  type StoredGenerationRecord,
  saveCanvasUiPreferences,
} from './workspace-storage.js';

export type CanvasSelectionTarget =
  | { readonly kind: 'scene' }
  | { readonly kind: 'background' }
  | { readonly kind: 'style' }
  | { readonly kind: 'element'; readonly elementId: string }
  | { readonly kind: 'envelope' }
  | { readonly kind: 'json' };

export type InspectorTabId = 'design' | 'envelope' | 'json';

export type CanvasToolId =
  | 'select'
  | 'draw-obj'
  | 'draw-text'
  | 'magic-element'
  | 'eyedropper'
  | 'pan';

export type CanvasDeconstructionMode =
  | 'ghost-deconstruct'
  | 'split-compare'
  | 'raw-placeholder'
  | 'wireframe-only';

export type CanvasReferenceRole = 'plate' | 'edit-source' | 'style-ref' | 'character-ref';

export interface CanvasReferenceAsset {
  readonly id: string;
  readonly label: string;
  readonly fileName?: string;
  readonly imageUrl: string;
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sourceKind: 'upload' | 'generation' | 'sample';
  readonly roles: readonly CanvasReferenceRole[];
  readonly extractedPalette: readonly string[];
  readonly linkedFrameId: string | null;
}

export type OperationSuggestionActionKind =
  | 'switch-to-edit-and-sync'
  | 'switch-to-remix'
  | 'switch-to-reframe'
  | 'switch-to-create'
  | 'lock-frame-seed'
  | 'apply-style-ref-palette'
  | 'promote-plate-to-edit-source'
  | 'sync-spatial-edits-to-instruction';

export interface OperationSuggestionAction {
  readonly id: string;
  readonly kind: OperationSuggestionActionKind;
  readonly label: string;
  readonly primary?: boolean;
  readonly assetId?: string;
}

export interface OperationSuggestion {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly recommendedOperation?: IdeogramOperation;
  readonly actions: readonly OperationSuggestionAction[];
}

export type NewGenerationStartMode = 'prompt' | 'blank' | 'preset' | 'image';
export type StartFromImageIntent = 'edit-source' | 'remix-source' | 'style-ref' | 'plate';

export interface NewGenerationOptions {
  readonly startMode: NewGenerationStartMode;
  readonly presetId?: string;
  readonly blankScaffold?: BlankCanvasScaffoldId;
  readonly operation?: IdeogramOperation;
  readonly aspectPreset: AspectRatioPreset;
  readonly styleBranch: StyleBranch;
  readonly model: string;
  readonly steps: string;
  readonly seed: string;
  readonly imageWeight?: string;
  readonly imageAsset?: {
    readonly id: string;
    readonly label: string;
    readonly fileName?: string;
    readonly imageUrl: string;
    readonly width: number;
    readonly height: number;
    readonly mimeType?: string;
    readonly sizeBytes?: number;
    readonly sourceKind: 'upload' | 'generation' | 'sample';
    readonly intent: StartFromImageIntent;
    readonly extractedPalette?: readonly string[];
    readonly draftAtCapture?: IdeogramFormDraft;
  };
}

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

export interface PendingNormalizationProposal {
  readonly id: string;
  readonly sourceSignature: string;
  readonly triggerReason: 'coherency' | 'typography' | 'spatial-edit';
  readonly result: PromptNormalizationResult;
  readonly createdAt: string;
}

export interface DiagnosticTraceEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly kind: 'generate' | 'job' | 'ollama' | 'system';
  readonly method: string;
  readonly endpoint: string;
  readonly httpStatus: number | null;
  readonly durationMs: number;
  readonly summary: string;
  readonly detail?: unknown;
}

export interface TypographySyncStatus {
  readonly elementId: string;
  readonly phase: 'idle' | 'syncing' | 'synced' | 'failed';
  readonly provider?: string;
  readonly model?: string;
  readonly summary?: string;
  readonly errorMessage?: string;
}

export interface NormalizationUiState {
  readonly phase: 'idle' | 'normalizing' | 'succeeded' | 'failed';
  readonly lastResult: PromptNormalizationResult | null;
  readonly previousDraftForUndo: IdeogramFormDraft | null;
  readonly previousLedgerForUndo: PromptMutationLedger | null;
  readonly errorMessage: string | null;
  readonly proactiveBusy: boolean;
  readonly pendingProposal: PendingNormalizationProposal | null;
  readonly dismissedProposalSignatures: readonly string[];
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
  readonly compareFrameId: string | null;
  readonly placeholderOverride: 'auto' | 'force-show' | 'force-hide';
  readonly deconstructionMode: CanvasDeconstructionMode;
  readonly referenceAssets: readonly CanvasReferenceAsset[];
}

export interface IdeogramCanvasInitialBootstrap extends IdeogramStudioInitialBootstrap {
  readonly ollamaStatus?: OllamaServiceStatus;
  readonly initialUiPrefs?: Partial<CanvasUiPreferences>;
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
  readonly showBBoxTags: boolean;
  readonly showTextPreview: boolean;
  readonly autoProposeNormalization: boolean;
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
  readonly typographySyncStatus: TypographySyncStatus | null;
  readonly diagnosticTrace: readonly DiagnosticTraceEntry[];
  readonly placeholderFrames: readonly CanvasPlaceholderFrame[];
  readonly activeFrameId: string | null;
  readonly compareFrameId: string | null;
  readonly compareFrame: CanvasPlaceholderFrame | null;
  readonly placeholderOverride: 'auto' | 'force-show' | 'force-hide';
  readonly deconstruction: CanvasDeconstructionPlan;
  readonly referenceAssets: readonly CanvasReferenceAsset[];
  readonly selectedReferenceId: string | null;
  readonly referenceStripExpanded: boolean;
  readonly referenceStripHeightPx: number;
  readonly magicElementKind: 'obj' | 'text';
  readonly magicElementIdea: string;
  readonly magicElementBusy: boolean;
  readonly editDelta: CanvasEditDeltaSummary;
  readonly operationSuggestions: readonly OperationSuggestion[];
  readonly serverValidation: ServerValidationBackgroundState;
}

export interface ServerValidationBackgroundState {
  readonly phase: 'idle' | 'validating' | 'valid' | 'invalid' | 'offline';
  readonly errorCount: number;
  readonly warningCount: number;
  readonly lastCheckedAt: string | null;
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
  readonly #showBBoxTags = new Signal.State<boolean>(DEFAULT_CANVAS_UI_PREFERENCES.showBBoxTags);
  readonly #showTextPreview = new Signal.State<boolean>(
    DEFAULT_CANVAS_UI_PREFERENCES.showTextPreview,
  );
  readonly #autoProposeNormalization = new Signal.State<boolean>(
    DEFAULT_CANVAS_UI_PREFERENCES.autoProposeNormalization,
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
    proactiveBusy: false,
    pendingProposal: null,
    dismissedProposalSignatures: [],
  });
  readonly #typographySyncStatus = new Signal.State<TypographySyncStatus | null>(null);
  readonly #diagnosticTrace = new Signal.State<readonly DiagnosticTraceEntry[]>([]);
  #traceSeq = 0;

  readonly #placeholderFrames = new SignalArray<CanvasPlaceholderFrame>([]);
  readonly #activeFrameId = new Signal.State<string | null>(null);
  readonly #compareFrameId = new Signal.State<string | null>(null);
  readonly #placeholderOverride = new Signal.State<'auto' | 'force-show' | 'force-hide'>('auto');
  readonly #remoteSimilarity = new Signal.State<{
    readonly frameId: string;
    readonly compactPrompt: string;
    readonly decision: PromptSimilarityDecision;
  } | null>(null);

  readonly #referenceAssets = new SignalArray<CanvasReferenceAsset>([]);
  readonly #selectedReferenceId = new Signal.State<string | null>(null);
  readonly #referenceStripExpanded = new Signal.State<boolean>(false);
  readonly #referenceStripHeightPx = new Signal.State<number>(
    DEFAULT_CANVAS_UI_PREFERENCES.referenceStripHeightPx,
  );
  readonly #magicElementKind = new Signal.State<'obj' | 'text'>('obj');
  readonly #magicElementIdea = new Signal.State<string>('');
  readonly #magicElementBusy = new Signal.State<boolean>(false);
  readonly #dismissedSuggestionIds = new Signal.State<readonly string[]>([]);
  readonly #serverValidation = new Signal.State<ServerValidationBackgroundState>({
    phase: 'idle',
    errorCount: 0,
    warningCount: 0,
    lastCheckedAt: null,
  });

  readonly coherencyAdvisories: Signal.Computed<readonly PromptCoherencyAdvisory[]>;
  readonly deconstruction: Signal.Computed<CanvasDeconstructionPlan>;
  readonly editDelta: Signal.Computed<CanvasEditDeltaSummary>;
  readonly operationSuggestions: Signal.Computed<readonly OperationSuggestion[]>;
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

    if (bootstrap?.initialUiPrefs) {
      this.hydrateUiPreferences({
        ...DEFAULT_CANVAS_UI_PREFERENCES,
        ...bootstrap.initialUiPrefs,
      });
    }

    if (bootstrap?.latestResult) {
      const bootFrame: CanvasPlaceholderFrame = {
        id: bootstrap.latestResult.imageId,
        label: formatHumanGenerationLabel(initialDraft, {
          fallbackLabel: bootstrap.latestResult.imageId,
          seed: bootstrap.latestResult.seed,
        }),
        imageUrl: bootstrap.latestResult.imageUrl,
        width: bootstrap.latestResult.width,
        height: bootstrap.latestResult.height,
        draftAtCapture: initialDraft,
        introspection: bootstrap.latestResult,
        isSyntheticDemo: false,
      };
      this.#placeholderFrames.push(bootFrame);
      this.#activeFrameId.set(bootFrame.id);
      this.#referenceAssets.push({
        id: bootFrame.id,
        label: bootFrame.label,
        imageUrl: bootFrame.imageUrl,
        width: bootFrame.width,
        height: bootFrame.height,
        mimeType: 'image/png',
        sizeBytes: 0,
        sourceKind: 'generation',
        roles: ['plate'],
        extractedPalette: [...initialDraft.caption.colorPalette.slice(0, 6)],
        linkedFrameId: bootFrame.id,
      });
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

    this.editDelta = new Signal.Computed<CanvasEditDeltaSummary>(() => {
      const currentDraft = this.studioStore.draft.get();
      const deconstruct = this.deconstruction.get();
      const ledger = this.#ledger.get();
      const sourceDraft = deconstruct.placeholderVisible
        ? (deconstruct.frame?.draftAtCapture ?? null)
        : null;
      return computeCanvasEditDelta(currentDraft, sourceDraft, ledger.removedElements);
    });

    this.operationSuggestions = new Signal.Computed<readonly OperationSuggestion[]>(() => {
      const currentDraft = this.studioStore.draft.get();
      const deconstruct = this.deconstruction.get();
      const delta = this.editDelta.get();
      const rawAssets = [...this.#referenceAssets];
      const dismissed = new Set(this.#dismissedSuggestionIds.get());
      const suggestions: OperationSuggestion[] = [];

      const editSourceAssets = rawAssets.filter((a) => a.roles.includes('edit-source'));
      const styleRefAssets = rawAssets.filter((a) => a.roles.includes('style-ref'));

      // 1. User tagged a reference as Edit Source while still in Create (generate)
      if (currentDraft.operation === 'generate' && editSourceAssets.length > 0) {
        const sugId = `op:edit-source-assigned:${editSourceAssets[0]!.id}`;
        if (!dismissed.has(sugId)) {
          suggestions.push({
            id: sugId,
            title: `Edit Source "${editSourceAssets[0]!.label}" is attached while mode is Create`,
            detail:
              'Switch to Edit Image to compile targeted instruction_caption rules for this source image, or Remix Image for weighted variations.',
            recommendedOperation: 'edit',
            actions: [
              {
                id: 'act-edit-sync',
                kind: 'switch-to-edit-and-sync',
                label: 'Switch to Edit Image & Sync Rules',
                primary: true,
              },
              {
                id: 'act-remix',
                kind: 'switch-to-remix',
                label: 'Switch to Remix (Weight 65)',
              },
            ],
          });
        }
      }

      // 2. Canvas aspect/dimensions changed relative to the active reference/generation plate
      if (
        deconstruct.placeholderVisible &&
        deconstruct.frame &&
        currentDraft.operation !== 'reframe' &&
        (String(deconstruct.frame.width) !== currentDraft.generation.width.trim() ||
          String(deconstruct.frame.height) !== currentDraft.generation.height.trim())
      ) {
        const sugId = `op:reframe:${deconstruct.frame.id}:${currentDraft.generation.width}x${currentDraft.generation.height}`;
        if (!dismissed.has(sugId)) {
          suggestions.push({
            id: sugId,
            title: `Frame dimensions changed (${deconstruct.frame.width}×${deconstruct.frame.height} → ${currentDraft.generation.width}×${currentDraft.generation.height})`,
            detail:
              'Want to switch to Reframe / Outpaint to expand the active image into the new aspect ratio?',
            recommendedOperation: 'reframe',
            actions: [
              {
                id: 'act-reframe',
                kind: 'switch-to-reframe',
                label: 'Switch to Reframe / Outpaint',
                primary: true,
              },
            ],
          });
        }
      }

      // 3. User is editing elements on top of a previous generation or imported plate in Create mode
      if (
        currentDraft.operation === 'generate' &&
        editSourceAssets.length === 0 &&
        deconstruct.placeholderVisible &&
        deconstruct.frame &&
        delta.totalEdits > 0 &&
        !delta.aspectChanged
      ) {
        const frameSeed = deconstruct.frame.introspection?.seed;
        const canLockSeed = frameSeed !== undefined && !currentDraft.generation.seed.trim();
        const sugId = `op:editing-active-plate:${deconstruct.frame.id}`;
        if (!dismissed.has(sugId)) {
          const actions: OperationSuggestionAction[] = [
            {
              id: 'act-compile-edit',
              kind: 'switch-to-edit-and-sync',
              label: 'Switch to Edit Image',
              primary: true,
            },
            {
              id: 'act-remix-plate',
              kind: 'switch-to-remix',
              label: 'Remix',
            },
          ];
          if (canLockSeed) {
            actions.push({
              id: 'act-lock-seed',
              kind: 'lock-frame-seed',
              label: 'Lock Seed',
            });
          }
          suggestions.push({
            id: sugId,
            title: `${delta.totalEdits} edit${delta.totalEdits === 1 ? '' : 's'} over "${deconstruct.frame.label}"`,
            detail:
              'Keep Create mode for layout regeneration, or switch to Edit Image / Remix using this plate.',
            recommendedOperation: 'edit',
            actions,
          });
        }
      }

      // 4. Style Ref attached whose extracted palette has not been applied to style_description yet
      if (styleRefAssets.length > 0) {
        const styleAsset = styleRefAssets[0]!;
        if (styleAsset.extractedPalette.length > 0) {
          const currentSet = new Set(currentDraft.caption.colorPalette.map(normalizeHexColor));
          const overlap = styleAsset.extractedPalette.filter((hex) =>
            currentSet.has(normalizeHexColor(hex)),
          ).length;
          const sugId = `op:style-palette:${styleAsset.id}`;
          if (overlap < 2 && !dismissed.has(sugId)) {
            suggestions.push({
              id: sugId,
              title: `Style Reference "${styleAsset.label}" has ${styleAsset.extractedPalette.length} extracted colors`,
              detail:
                'Apply these extracted colors to your scene palette so the next image shares the same color harmony.',
              actions: [
                {
                  id: 'act-apply-palette',
                  kind: 'apply-style-ref-palette',
                  label: 'Apply Palette to Style',
                  primary: true,
                  assetId: styleAsset.id,
                },
              ],
            });
          }
        }
      }

      // 5. Image-requiring operation selected with zero Edit Source reference images attached
      if (
        currentDraft.operation !== 'generate' &&
        currentDraft.attachments.referenceImages.length === 0
      ) {
        const sugId = `op:missing-source:${currentDraft.operation}`;
        if (!dismissed.has(sugId)) {
          const hasPlate = deconstruct.frame !== null;
          const actions: OperationSuggestionAction[] = [];
          if (hasPlate) {
            actions.push({
              id: 'act-promote-plate',
              kind: 'promote-plate-to-edit-source',
              label: 'Use Canvas Plate as Edit Source',
              primary: true,
            });
          }
          actions.push({
            id: 'act-back-create',
            kind: 'switch-to-create',
            label: 'Switch to Create (Text & Layout)',
            primary: !hasPlate,
          });
          suggestions.push({
            id: sugId,
            title: `Mode "${currentDraft.operation}" expects an Edit Source reference image`,
            detail: hasPlate
              ? 'Attach your active canvas plate as the Edit Source, or switch back to Create mode for from-scratch generation.'
              : 'Import an image into the Reference Strip, or switch back to Create mode for from-scratch generation.',
            recommendedOperation: hasPlate ? currentDraft.operation : 'generate',
            actions,
          });
        }
      }

      return Object.freeze(suggestions);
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

      const frames = [...this.#placeholderFrames];
      const deconstruct = this.deconstruction.get();
      const activeFrameId = this.#activeFrameId.get();
      const compareFrameId = this.#compareFrameId.get();
      const compareFrame =
        compareFrameId && compareFrameId !== activeFrameId
          ? (frames.find((f) => f.id === compareFrameId) ?? null)
          : null;

      // Project 'plate' role dynamically from live placeholder visibility
      const rawAssets = [...this.#referenceAssets];
      const projectedAssets = rawAssets.map((asset) => {
        const matchesActivePlate =
          deconstruct.placeholderVisible &&
          deconstruct.frame !== null &&
          (asset.linkedFrameId === deconstruct.frame.id || asset.id === deconstruct.frame.id);
        const nonPlateRoles = asset.roles.filter((r) => r !== 'plate');
        const nextRoles: CanvasReferenceRole[] = matchesActivePlate
          ? ['plate', ...nonPlateRoles]
          : nonPlateRoles;
        return Object.freeze({
          ...asset,
          roles: Object.freeze(nextRoles),
        });
      });

      const rawSelectedRef = this.#selectedReferenceId.get();
      const effectiveSelectedRef =
        rawSelectedRef && projectedAssets.some((a) => a.id === rawSelectedRef)
          ? rawSelectedRef
          : (projectedAssets.find((a) => a.roles.includes('plate'))?.id ??
            projectedAssets[0]?.id ??
            null);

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
        showBBoxTags: this.#showBBoxTags.get(),
        showTextPreview: this.#showTextPreview.get(),
        autoProposeNormalization: this.#autoProposeNormalization.get(),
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
        typographySyncStatus: this.#typographySyncStatus.get(),
        diagnosticTrace: this.#diagnosticTrace.get(),
        placeholderFrames: Object.freeze(frames),
        activeFrameId,
        compareFrameId,
        compareFrame,
        placeholderOverride: this.#placeholderOverride.get(),
        deconstruction: deconstruct,
        referenceAssets: Object.freeze(projectedAssets),
        selectedReferenceId: effectiveSelectedRef,
        referenceStripExpanded: this.#referenceStripExpanded.get(),
        referenceStripHeightPx: this.#referenceStripHeightPx.get(),
        magicElementKind: this.#magicElementKind.get(),
        magicElementIdea: this.#magicElementIdea.get(),
        magicElementBusy: this.#magicElementBusy.get(),
        editDelta: this.editDelta.get(),
        operationSuggestions: this.operationSuggestions.get(),
        serverValidation: this.#serverValidation.get(),
      });
    });
  }

  setServerValidationState(next: ServerValidationBackgroundState): void {
    this.#serverValidation.set(next);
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
      compareFrameId: this.#compareFrameId.get(),
      placeholderOverride: this.#placeholderOverride.get(),
      deconstructionMode: this.#deconstructionMode.get(),
      referenceAssets: structuredClone([...this.#referenceAssets]),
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
      this.#compareFrameId.set(target.compareFrameId);
      this.#placeholderOverride.set(target.placeholderOverride);
      this.#deconstructionMode.set(target.deconstructionMode);
      this.#referenceAssets.splice(0, this.#referenceAssets.length, ...target.referenceAssets);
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
      this.#compareFrameId.set(target.compareFrameId);
      this.#placeholderOverride.set(target.placeholderOverride);
      this.#deconstructionMode.set(target.deconstructionMode);
      this.#referenceAssets.splice(0, this.#referenceAssets.length, ...target.referenceAssets);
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
      inspectorTab: this.#inspectorTab.get(),
      debugUiEnabled: this.#debugUiEnabled.get(),
      referenceStripHeightPx: this.#referenceStripHeightPx.get(),
      showBBoxTags: this.#showBBoxTags.get(),
      showTextPreview: this.#showTextPreview.get(),
      autoProposeNormalization: this.#autoProposeNormalization.get(),
    });
  }

  hydrateUiPreferences(prefs: CanvasUiPreferences): void {
    this.#appearance.set(prefs.appearance);
    this.#leftPanelMode.set(prefs.leftPanelMode);
    this.#leftSplitPct.set(prefs.leftSplitPct);
    this.#leftOpenSections.set(
      Array.isArray(prefs.leftOpenSections)
        ? Object.freeze(prefs.leftOpenSections.filter((s): s is string => typeof s === 'string'))
        : DEFAULT_CANVAS_UI_PREFERENCES.leftOpenSections,
    );
    this.#inspectorDock.set(prefs.inspectorDock);
    this.#inspectorRightSplitPct.set(prefs.inspectorRightSplitPct);
    this.#inspectorBottomSplitPct.set(prefs.inspectorBottomSplitPct);
    this.#inspectorCollapsed.set(prefs.inspectorCollapsed);
    if (
      prefs.inspectorTab === 'design' ||
      prefs.inspectorTab === 'envelope' ||
      prefs.inspectorTab === 'json'
    ) {
      this.#inspectorTab.set(prefs.inspectorTab);
    }
    this.#debugUiEnabled.set(prefs.debugUiEnabled);
    if (
      typeof prefs.referenceStripHeightPx === 'number' &&
      Number.isFinite(prefs.referenceStripHeightPx)
    ) {
      this.#referenceStripHeightPx.set(
        Math.max(128, Math.min(380, Math.round(prefs.referenceStripHeightPx))),
      );
    }
    if (typeof prefs.showBBoxTags === 'boolean') {
      this.#showBBoxTags.set(prefs.showBBoxTags);
    }
    if (typeof prefs.showTextPreview === 'boolean') {
      this.#showTextPreview.set(prefs.showTextPreview);
    }
    if (typeof prefs.autoProposeNormalization === 'boolean') {
      this.#autoProposeNormalization.set(prefs.autoProposeNormalization);
    }
  }

  exportActiveSession(): ActiveCanvasSessionRecord {
    const snap = this.snapshot.get();
    const sel = snap.selection;
    const selectionKind =
      sel.kind === 'style' || sel.kind === 'background' || sel.kind === 'element'
        ? sel.kind
        : 'scene';
    const selectedElementId = sel.kind === 'element' ? sel.elementId : null;

    const referenceAssets: PersistedReferenceAssetMeta[] = [...this.#referenceAssets].map((a) => ({
      id: a.id,
      label: a.label,
      fileName: a.fileName ?? `${a.id}.png`,
      imageUrl: a.imageUrl,
      width: a.width,
      height: a.height,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      sourceKind: a.sourceKind,
      roles: [...a.roles],
      extractedPalette: [...a.extractedPalette],
      ...(a.linkedFrameId ? { linkedFrameId: a.linkedFrameId } : {}),
    }));

    return {
      version: 1,
      savedAt: new Date().toISOString(),
      presetId: snap.studio.presetId,
      draft: structuredClone(snap.studio.draft),
      activeFrameId: snap.activeFrameId,
      activeSavedPromptId: snap.activeSavedPromptId,
      selectionKind,
      selectedElementId,
      inspectorTab: snap.inspectorTab,
      placeholderOverride: snap.placeholderOverride,
      deconstructionMode: snap.deconstructionMode,
      referenceAssets,
    };
  }

  /**
   * Cohesively restores the most recent active working session alongside archived generations.
   * - When `session` is valid: restores BOTH the saved layout/draft AND matching active image.
   * - When `session` is null and `allowFormAutoActivate` is true (first-time Canvas visit with
   *   no saved Canvas session): auto-activates a Form Studio generation only if it closely matches
   *   the active default draft.
   * - Otherwise (corrupted or explicitly cleared session): reverts ALL active canvas state cleanly
   *   so no stale image is ever half-applied over an unrelated default layout.
   */
  hydrateActiveSession(
    session: ActiveCanvasSessionRecord | null,
    generations: readonly StoredGenerationRecord[],
    options: { readonly allowFormAutoActivate?: boolean } = {},
  ): boolean {
    if (!session) {
      if (options.allowFormAutoActivate) {
        const formOnly = generations.filter((g) => g.sourceSurface === 'form');
        this.hydrateStoredGenerations(generations, false);
        if (formOnly.length > 0 && !this.#activeFrameId.get()) {
          const currentDraft = this.studioStore.draft.get();
          const matching = formOnly.find(
            (rec) =>
              evaluateDeterministicPromptSimilarity(rec.draftAtSubmission, currentDraft, 0.85)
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
        return false;
      }

      this.hydrateStoredGenerations(generations, false);
      // Revert active plate/compare state cleanly to match the fresh default layout
      this.#activeFrameId.set(null);
      this.#compareFrameId.set(null);
      this.#placeholderOverride.set('auto');
      this.#remoteSimilarity.set(null);
      return false;
    }

    this.hydrateStoredGenerations(generations, false);

    this.#suppressHistoryCapture = true;
    try {
      this.studioStore.restoreDraftSnapshot(structuredClone(session.draft), session.presetId);
      this.#ledger.set(createLedgerFromDraft(session.draft));
      this.#activeSavedPromptId.set(session.activeSavedPromptId);
      this.#inspectorTab.set(session.inspectorTab);
      if (
        session.selectionKind === 'element' &&
        session.selectedElementId &&
        session.draft.caption.elements.some((el) => el.id === session.selectedElementId)
      ) {
        this.#selection.set({ kind: 'element', elementId: session.selectedElementId });
      } else if (session.selectionKind === 'style' || session.selectionKind === 'background') {
        this.#selection.set({ kind: session.selectionKind });
      } else {
        this.#selection.set({ kind: 'scene' });
      }

      // Restore non-ephemeral persisted reference assets (e.g. sample plates or role tags)
      for (const persisted of session.referenceAssets) {
        const existingIdx = this.#referenceAssets.findIndex((a) => a.id === persisted.id);
        if (existingIdx >= 0) {
          const existing = this.#referenceAssets[existingIdx]!;
          this.#referenceAssets.splice(existingIdx, 1, {
            ...existing,
            roles: Object.freeze([...persisted.roles]),
            extractedPalette:
              persisted.extractedPalette.length > 0
                ? Object.freeze([...persisted.extractedPalette])
                : existing.extractedPalette,
          });
        } else if (persisted.imageUrl && !persisted.imageUrl.startsWith('blob:')) {
          const restoredFrameId = persisted.linkedFrameId ?? persisted.id;
          if (!this.#placeholderFrames.some((f) => f.id === restoredFrameId)) {
            this.#placeholderFrames.push({
              id: restoredFrameId,
              label: persisted.label,
              imageUrl: persisted.imageUrl,
              width: persisted.width,
              height: persisted.height,
              draftAtCapture: structuredClone(session.draft),
              introspection: null,
              isSyntheticDemo: persisted.sourceKind === 'sample',
            });
          }
          this.#referenceAssets.push({
            id: persisted.id,
            label: persisted.label,
            fileName: persisted.fileName,
            imageUrl: persisted.imageUrl,
            width: persisted.width,
            height: persisted.height,
            mimeType: persisted.mimeType,
            sizeBytes: persisted.sizeBytes,
            sourceKind: persisted.sourceKind,
            roles: Object.freeze([...persisted.roles]),
            extractedPalette: Object.freeze([...persisted.extractedPalette]),
            linkedFrameId: restoredFrameId,
          });
        }
      }

      // Only reactivate activeFrameId if that exact frame is actually available
      const hasMatchingFrame =
        session.activeFrameId !== null &&
        this.#placeholderFrames.some((f) => f.id === session.activeFrameId);

      if (hasMatchingFrame) {
        this.#activeFrameId.set(session.activeFrameId);
        this.#placeholderOverride.set(session.placeholderOverride);
        this.#deconstructionMode.set(session.deconstructionMode);
      } else {
        this.#activeFrameId.set(null);
        this.#placeholderOverride.set('auto');
      }
      this.#compareFrameId.set(null);
      this.#remoteSimilarity.set(null);
    } finally {
      this.#suppressHistoryCapture = false;
    }

    return true;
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
    if (!Array.isArray(sections)) return;
    const valid = sections.filter((section): section is string => typeof section === 'string');
    this.#leftOpenSections.set(Object.freeze(valid));
  }

  setReferenceStripHeightPx(heightPx: number): void {
    if (!Number.isFinite(heightPx)) return;
    this.#referenceStripHeightPx.set(Math.max(128, Math.min(380, Math.round(heightPx))));
  }

  setMagicElementKind(kind: 'obj' | 'text'): void {
    this.#magicElementKind.set(kind);
  }

  setMagicElementIdea(idea: string): void {
    this.#magicElementIdea.set(idea);
  }

  setMagicElementBusy(busy: boolean): void {
    this.#magicElementBusy.set(busy);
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

  setShowBBoxTags(show: boolean): void {
    this.#showBBoxTags.set(show);
  }

  toggleBBoxTags(): void {
    this.#showBBoxTags.set(!this.#showBBoxTags.get());
  }

  setShowTextPreview(show: boolean): void {
    this.#showTextPreview.set(show);
  }

  toggleTextPreview(): void {
    this.#showTextPreview.set(!this.#showTextPreview.get());
  }

  setAutoProposeNormalization(enabled: boolean): void {
    this.#autoProposeNormalization.set(enabled);
    if (!enabled) {
      const cur = this.#normalization.get();
      this.#normalization.set({
        ...cur,
        proactiveBusy: false,
        pendingProposal: null,
      });
    }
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

  /** Continues a Multi-Canvas board prompt (the live artboard draft) as one undoable transaction. */
  loadBoardPromptDraft(draft: IdeogramFormDraft, artboardTitle: string): void {
    if (JSON.stringify(this.studioStore.draft.get()) === JSON.stringify(draft)) return;
    this.#runAtomicTransaction(`Continue board prompt "${artboardTitle}"`, () => {
      this.studioStore.replaceDraft(
        structuredClone(draft),
        `Continuing board prompt "${artboardTitle}"; edits sync back to the board.`,
      );
      this.#ledger.set(createLedgerFromDraft(draft));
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
      const humanLabel = formatHumanGenerationLabel(rec.draftAtSubmission, {
        fallbackLabel: rec.introspection.imageId,
        seed: rec.introspection.seed,
        indexHint: records.length - i,
      });
      const frame: CanvasPlaceholderFrame = {
        id: rec.id,
        label: humanLabel,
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
      this.#ensureReferenceAssetForFrame(frame, 'generation');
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
    const humanLabel = formatHumanGenerationLabel(record.draftAtSubmission, {
      fallbackLabel: record.introspection.imageId,
      seed: record.introspection.seed,
    });
    const frame: CanvasPlaceholderFrame = {
      id: record.id,
      label: humanLabel,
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
        this.studioStore.announce(`"${humanLabel}" and its prompt are already active.`);
        return;
      }

      this.#runAtomicTransaction(`Restore "${humanLabel}"`, () => {
        this.studioStore.replaceDraft(
          structuredClone(record.draftAtSubmission),
          `Restored prompt and canvas generation "${humanLabel}".`,
        );
        this.#ledger.set(createLedgerFromDraft(record.draftAtSubmission));
        this.registerPlaceholderFrame(frame, true);
      });
      return;
    }

    if (isFrameAlreadyVisible) {
      this.studioStore.announce(`"${humanLabel}" is already placed on canvas.`);
      return;
    }

    this.#runAtomicTransaction(`Place "${humanLabel}" on canvas`, () => {
      this.registerPlaceholderFrame(frame, true);
      this.#placeholderOverride.set('force-show');
      this.studioStore.announce(`Placed "${humanLabel}" on canvas.`);
    });
  }

  setInspectorTab(tab: InspectorTabId): void {
    this.#inspectorTab.set(tab);
    if (this.#inspectorCollapsed.get()) {
      this.#inspectorCollapsed.set(false);
    }
    saveCanvasUiPreferences(this.getUiPreferences());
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
    saveCanvasUiPreferences(this.getUiPreferences());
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
        proactiveBusy: false,
        pendingProposal: null,
        dismissedProposalSignatures: [],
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
        const existingElements = this.studioStore.draft.get().caption.elements;
        const blankStarter =
          existingElements.length === 1 &&
          !existingElements[0]!.bboxEnabled &&
          !existingElements[0]!.desc.trim() &&
          !existingElements[0]!.text.trim()
            ? existingElements[0]!
            : null;

        let id: string;
        if (blankStarter) {
          id = blankStarter.id;
          this.studioStore.updateElement(0, {
            type,
            bboxEnabled: true,
            yMin: String(bbox[0]),
            xMin: String(bbox[1]),
            yMax: String(bbox[2]),
            xMax: String(bbox[3]),
            text: type === 'text' ? 'HEADLINE' : '',
            ...initialPatch,
          });
        } else {
          id = this.studioStore.addElement(type);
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
          this.#syncSpatialEditsInternal(false);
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

  computeCoherencySignature(): string {
    const snap = this.snapshot.get();
    const advisoryIds = snap.coherencyAdvisories
      .map((a) => a.id)
      .sort()
      .join(',');
    const instHash =
      snap.studio.draft.operation === 'edit'
        ? `${snap.studio.draft.instruction.highLevelInstruction}|${snap.studio.draft.instruction.contentChanges.length}|${snap.editDelta.totalEdits}`
        : '';
    return `${snap.studio.draft.operation}::${snap.studio.validation.compactPrompt}::${advisoryIds}::${instHash}`;
  }

  setProactiveNormalizationBusy(busy: boolean): void {
    const cur = this.#normalization.get();
    if (cur.proactiveBusy === busy) return;
    this.#normalization.set({
      ...cur,
      proactiveBusy: busy,
    });
  }

  setPendingNormalizationProposal(proposal: PendingNormalizationProposal | null): void {
    const cur = this.#normalization.get();
    this.#normalization.set({
      ...cur,
      proactiveBusy: false,
      pendingProposal: proposal,
    });
  }

  acceptPendingNormalizationProposal(): boolean {
    const pending = this.#normalization.get().pendingProposal;
    if (!pending) return false;
    this.applyNormalizationResult(pending.result);
    return true;
  }

  dismissPendingNormalizationProposal(): void {
    const cur = this.#normalization.get();
    const sig = cur.pendingProposal?.sourceSignature;
    const nextDismissed =
      sig && !cur.dismissedProposalSignatures.includes(sig)
        ? Object.freeze([...cur.dismissedProposalSignatures.slice(-19), sig])
        : cur.dismissedProposalSignatures;
    this.#normalization.set({
      ...cur,
      proactiveBusy: false,
      pendingProposal: null,
      dismissedProposalSignatures: nextDismissed,
    });
  }

  applyNormalizationResult(result: PromptNormalizationResult): void {
    const previousDraft = structuredClone(this.studioStore.draft.get());
    const previousLedger = structuredClone(this.#ledger.get());
    const cur = this.#normalization.get();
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
        proactiveBusy: false,
        pendingProposal: null,
        dismissedProposalSignatures: cur.dismissedProposalSignatures,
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
    const revertedSig = this.computeCoherencySignature();
    const nextDismissed = norm.dismissedProposalSignatures.includes(revertedSig)
      ? norm.dismissedProposalSignatures
      : Object.freeze([...norm.dismissedProposalSignatures.slice(-19), revertedSig]);
    this.#normalization.set({
      phase: 'idle',
      lastResult: null,
      previousDraftForUndo: null,
      previousLedgerForUndo: null,
      errorMessage: null,
      proactiveBusy: false,
      pendingProposal: null,
      dismissedProposalSignatures: nextDismissed,
    });
  }

  recordGenerationPackage(
    result: IdeogramIntrospectionPackage,
    draftAtSubmission: IdeogramFormDraft,
    durableImageUrl?: string | null,
  ): void {
    const previousActiveId = this.#activeFrameId.get();
    this.studioStore.recordGenerationResult(result);
    const humanLabel = formatHumanGenerationLabel(draftAtSubmission, {
      fallbackLabel: result.imageId,
      seed: result.seed,
    });
    const frame: CanvasPlaceholderFrame = {
      id: result.imageId,
      label: humanLabel,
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
    this.#ensureReferenceAssetForFrame(frame, 'generation');
    this.#selectedReferenceId.set(frame.id);
    this.#remoteSimilarity.set(null);
    this.#activeFrameId.set(frame.id);
    if (this.#compareFrameId.get() === frame.id) {
      this.#compareFrameId.set(previousActiveId !== frame.id ? previousActiveId : null);
    }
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
    const inferredKind: 'upload' | 'generation' | 'sample' = frame.isSyntheticDemo
      ? 'sample'
      : frame.introspection
        ? 'generation'
        : 'upload';
    this.#ensureReferenceAssetForFrame(frame, inferredKind);
    if (makeActive) {
      this.#remoteSimilarity.set(null);
      this.#activeFrameId.set(frame.id);
      this.#selectedReferenceId.set(frame.id);
      this.#placeholderOverride.set('auto');
      if (this.#deconstructionMode.get() === 'wireframe-only') {
        this.#deconstructionMode.set('ghost-deconstruct');
      }
    }
  }

  placeReferenceFrame(frame: CanvasPlaceholderFrame, label = `Place ${frame.label}`): void {
    this.#runAtomicTransaction(label, () => {
      this.registerPlaceholderFrame(frame, true);
      this.#referenceStripExpanded.set(true);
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
        if (frameId && this.#compareFrameId.get() === frameId) {
          this.#compareFrameId.set(null);
        }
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

  // ─────────────────────────────────────────────────────────────────────────
  // Reference Strip, Role Assignment, Palette Extraction & A/B Compare
  // ─────────────────────────────────────────────────────────────────────────

  #ensureReferenceAssetForFrame(
    frame: CanvasPlaceholderFrame,
    sourceKind: 'upload' | 'generation' | 'sample',
    options?: {
      readonly initialRoles?: readonly CanvasReferenceRole[];
      readonly extractedPalette?: readonly string[];
      readonly fileName?: string;
      readonly mimeType?: string;
      readonly sizeBytes?: number;
    },
  ): CanvasReferenceAsset {
    const existingIdx = this.#referenceAssets.findIndex(
      (a) => a.id === frame.id || a.linkedFrameId === frame.id,
    );
    const derivedPalette =
      options?.extractedPalette && options.extractedPalette.length > 0
        ? options.extractedPalette.map(normalizeHexColor).slice(0, 8)
        : frame.draftAtCapture.caption.colorPalette.map(normalizeHexColor).slice(0, 6);

    if (existingIdx >= 0) {
      const existing = this.#referenceAssets[existingIdx]!;
      const mergedRoles = options?.initialRoles
        ? Array.from(
            new Set([
              ...existing.roles.filter((r) => r !== 'plate'),
              ...options.initialRoles.filter((r) => r !== 'plate'),
            ]),
          )
        : existing.roles.filter((r) => r !== 'plate');
      const updated: CanvasReferenceAsset = Object.freeze({
        ...existing,
        label: frame.label,
        fileName: options?.fileName ?? existing.fileName,
        imageUrl: frame.imageUrl,
        width: frame.width,
        height: frame.height,
        mimeType: options?.mimeType ?? existing.mimeType,
        sizeBytes: options?.sizeBytes ?? existing.sizeBytes,
        extractedPalette:
          existing.extractedPalette.length > 0
            ? existing.extractedPalette
            : Object.freeze(derivedPalette),
        roles: Object.freeze(mergedRoles),
        linkedFrameId: frame.id,
      });
      this.#referenceAssets.splice(existingIdx, 1, updated);
      return updated;
    }

    const nonPlateRoles = (options?.initialRoles ?? []).filter((r) => r !== 'plate');
    const created: CanvasReferenceAsset = Object.freeze({
      id: frame.id,
      label: frame.label,
      fileName: options?.fileName ?? `${frame.id}.png`,
      imageUrl: frame.imageUrl,
      width: frame.width,
      height: frame.height,
      mimeType: options?.mimeType ?? 'image/png',
      sizeBytes: options?.sizeBytes ?? 0,
      sourceKind,
      roles: Object.freeze(nonPlateRoles),
      extractedPalette: Object.freeze(derivedPalette),
      linkedFrameId: frame.id,
    });
    this.#referenceAssets.unshift(created);
    return created;
  }

  #assetToFileMeta(asset: CanvasReferenceAsset): IdeogramUploadedFileMeta {
    return Object.freeze({
      name: asset.fileName ?? `${asset.id}.png`,
      mimeType: asset.mimeType || 'image/png',
      sizeBytes: asset.sizeBytes > 0 ? asset.sizeBytes : 262_144,
    });
  }

  #syncAttachmentsFromReferenceAssets(): void {
    const referenceImages: IdeogramUploadedFileMeta[] = [];
    const styleReferenceImages: IdeogramUploadedFileMeta[] = [];
    const characterReferenceImages: IdeogramUploadedFileMeta[] = [];

    for (const asset of this.#referenceAssets) {
      const meta = this.#assetToFileMeta(asset);
      if (asset.roles.includes('edit-source')) {
        referenceImages.push(meta);
      }
      if (asset.roles.includes('style-ref')) {
        styleReferenceImages.push(meta);
      }
      if (asset.roles.includes('character-ref')) {
        characterReferenceImages.push(meta);
      }
    }

    this.studioStore.setAttachmentFiles('referenceImages', referenceImages);
    this.studioStore.setAttachmentFiles('styleReferenceImages', styleReferenceImages);
    this.studioStore.setAttachmentFiles('characterReferenceImages', characterReferenceImages);
  }

  setReferenceStripExpanded(expanded: boolean): void {
    this.#referenceStripExpanded.set(expanded);
  }

  toggleReferenceStripExpanded(): void {
    this.#referenceStripExpanded.set(!this.#referenceStripExpanded.get());
  }

  setSelectedReferenceId(assetId: string | null): void {
    this.#selectedReferenceId.set(assetId);
  }

  setCompareFrameId(frameId: string | null): void {
    const activeId = this.#activeFrameId.get();
    if (frameId && frameId === activeId) {
      this.#compareFrameId.set(null);
      return;
    }
    if (this.#compareFrameId.get() === frameId) {
      this.#compareFrameId.set(null);
      return;
    }
    this.#compareFrameId.set(frameId);
    if (frameId) {
      // Ensure active canvas plate is visible when comparing A vs B
      if (this.#placeholderOverride.get() === 'force-hide') {
        this.#placeholderOverride.set('force-show');
      }
      const cmp = this.#placeholderFrames.find((f) => f.id === frameId);
      if (cmp) {
        this.studioStore.announce(
          `Comparing active canvas against "${cmp.label}" (drag A|B wipe).`,
        );
      }
    } else {
      this.studioStore.announce('Exited A/B image comparison.');
    }
  }

  upsertReferenceAsset(
    input: {
      readonly id: string;
      readonly label: string;
      readonly fileName?: string;
      readonly imageUrl: string;
      readonly width: number;
      readonly height: number;
      readonly mimeType?: string;
      readonly sizeBytes?: number;
      readonly sourceKind: 'upload' | 'generation' | 'sample';
      readonly extractedPalette?: readonly string[];
      readonly draftAtCapture?: IdeogramFormDraft;
    },
    options: {
      readonly makeActivePlate?: boolean;
      readonly initialRoles?: readonly CanvasReferenceRole[];
    } = {},
  ): CanvasReferenceAsset {
    return this.#runAtomicTransaction(`Import reference "${input.label}"`, () => {
      const makePlate = options.makeActivePlate ?? options.initialRoles?.includes('plate') ?? false;
      const frame: CanvasPlaceholderFrame = {
        id: input.id,
        label: input.label,
        imageUrl: input.imageUrl,
        width: input.width || 1024,
        height: input.height || 1024,
        draftAtCapture: structuredClone(input.draftAtCapture ?? this.studioStore.draft.get()),
        introspection: null,
        isSyntheticDemo: input.sourceKind === 'sample',
      };
      const existingFrameIdx = this.#placeholderFrames.findIndex((f) => f.id === frame.id);
      if (existingFrameIdx >= 0) {
        this.#placeholderFrames.splice(existingFrameIdx, 1, frame);
      } else {
        this.#placeholderFrames.unshift(frame);
      }

      const asset = this.#ensureReferenceAssetForFrame(frame, input.sourceKind, {
        initialRoles: options.initialRoles,
        extractedPalette: input.extractedPalette,
        fileName: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
      });

      this.#selectedReferenceId.set(asset.id);
      this.#referenceStripExpanded.set(true);

      if (makePlate) {
        this.#remoteSimilarity.set(null);
        this.#activeFrameId.set(frame.id);
        this.#placeholderOverride.set('force-show');
        if (this.#deconstructionMode.get() === 'wireframe-only') {
          this.#deconstructionMode.set('ghost-deconstruct');
        }
      }

      this.#syncAttachmentsFromReferenceAssets();
      this.studioStore.announce(`Added "${input.label}" to the Reference Strip.`);
      return asset;
    });
  }

  toggleReferenceRole(assetId: string, role: CanvasReferenceRole): void {
    const idx = this.#referenceAssets.findIndex((a) => a.id === assetId);
    if (idx < 0) return;
    const asset = this.#referenceAssets[idx]!;

    if (role === 'plate') {
      const frameId = asset.linkedFrameId ?? asset.id;
      const isCurrentlyPlate =
        this.#activeFrameId.get() === frameId && this.deconstruction.get().placeholderVisible;
      this.#runAtomicTransaction(
        isCurrentlyPlate
          ? `Detach "${asset.label}" from canvas plate`
          : `Set "${asset.label}" as canvas plate`,
        () => {
          if (isCurrentlyPlate) {
            this.#placeholderOverride.set('force-hide');
          } else {
            this.#remoteSimilarity.set(null);
            this.#activeFrameId.set(frameId);
            if (this.#compareFrameId.get() === frameId) {
              this.#compareFrameId.set(null);
            }
            this.#placeholderOverride.set('force-show');
            if (this.#deconstructionMode.get() === 'wireframe-only') {
              this.#deconstructionMode.set('ghost-deconstruct');
            }
          }
          this.#selectedReferenceId.set(asset.id);
        },
      );
      return;
    }

    const hasRole = asset.roles.includes(role);
    const roleLabel =
      role === 'edit-source' ? 'Edit Source' : role === 'style-ref' ? 'Style Ref' : 'Character Ref';

    this.#runAtomicTransaction(
      hasRole
        ? `Unassign ${roleLabel} from "${asset.label}"`
        : `Tag "${asset.label}" as ${roleLabel}`,
      () => {
        const nextRoles = hasRole
          ? asset.roles.filter((r) => r !== role && r !== 'plate')
          : [...asset.roles.filter((r) => r !== 'plate'), role];
        const updated: CanvasReferenceAsset = Object.freeze({
          ...asset,
          roles: Object.freeze(nextRoles),
        });
        this.#referenceAssets.splice(idx, 1, updated);
        this.#selectedReferenceId.set(asset.id);

        // When tagging an asset as Edit Source and no canvas plate is active yet, place it on canvas
        if (!hasRole && role === 'edit-source' && !this.deconstruction.get().placeholderVisible) {
          const frameId = asset.linkedFrameId ?? asset.id;
          if (this.#placeholderFrames.some((f) => f.id === frameId)) {
            this.#activeFrameId.set(frameId);
            this.#placeholderOverride.set('force-show');
            if (this.#deconstructionMode.get() === 'wireframe-only') {
              this.#deconstructionMode.set('ghost-deconstruct');
            }
          }
        }

        this.#syncAttachmentsFromReferenceAssets();
        this.studioStore.announce(
          hasRole
            ? `Removed ${roleLabel} role from "${asset.label}".`
            : `Tagged "${asset.label}" as ${roleLabel}.`,
        );
      },
    );
  }

  removeReferenceAsset(assetId: string): void {
    const idx = this.#referenceAssets.findIndex((a) => a.id === assetId);
    if (idx < 0) return;
    const asset = this.#referenceAssets[idx]!;
    this.#runAtomicTransaction(`Remove reference "${asset.label}"`, () => {
      this.#referenceAssets.splice(idx, 1);
      const frameId = asset.linkedFrameId ?? asset.id;
      if (this.#activeFrameId.get() === frameId) {
        this.#activeFrameId.set(null);
      }
      if (this.#compareFrameId.get() === frameId) {
        this.#compareFrameId.set(null);
      }
      if (this.#selectedReferenceId.get() === assetId) {
        this.#selectedReferenceId.set(this.#referenceAssets[0]?.id ?? null);
      }
      this.#syncAttachmentsFromReferenceAssets();
      this.studioStore.announce(`Removed "${asset.label}" from Reference Strip.`);
    });
  }

  setReferenceExtractedPalette(assetId: string, colors: readonly string[]): void {
    const idx = this.#referenceAssets.findIndex((a) => a.id === assetId);
    if (idx < 0) return;
    const normalized = Array.from(new Set(colors.map(normalizeHexColor))).slice(0, 8);
    if (normalized.length === 0) return;
    const existing = this.#referenceAssets[idx]!;
    this.#referenceAssets.splice(
      idx,
      1,
      Object.freeze({
        ...existing,
        extractedPalette: Object.freeze(normalized),
      }),
    );
  }

  applyExtractedPaletteFromAsset(
    assetId: string,
    target: 'global' | 'selected-element' = 'global',
  ): boolean {
    const asset = this.#referenceAssets.find((a) => a.id === assetId);
    if (!asset || asset.extractedPalette.length === 0) return false;

    return this.#runAtomicTransaction(`Apply palette from "${asset.label}"`, () => {
      if (target === 'selected-element') {
        const sel = this.snapshot.get().selection;
        if (sel.kind === 'element') {
          const elIdx = this.studioStore.draft
            .get()
            .caption.elements.findIndex((e) => e.id === sel.elementId);
          if (elIdx >= 0) {
            this.studioStore.updateElement(elIdx, {
              colorPalette: asset.extractedPalette.slice(0, 5),
            });
            this.studioStore.announce(
              `Applied ${Math.min(5, asset.extractedPalette.length)} colors from "${asset.label}" to Element #${elIdx + 1}.`,
            );
            return true;
          }
        }
      }

      this.studioStore.replaceStylePalette(
        asset.extractedPalette.slice(0, 8),
        `Applied ${asset.extractedPalette.length} extracted colors from "${asset.label}" to style_description.color_palette.`,
      );
      return true;
    });
  }

  ingestUploadedAttachmentFiles(
    slot: 'referenceImages' | 'styleReferenceImages' | 'characterReferenceImages',
    items: readonly {
      readonly id: string;
      readonly meta: IdeogramUploadedFileMeta;
      readonly imageUrl: string;
      readonly width?: number;
      readonly height?: number;
      readonly extractedPalette?: readonly string[];
    }[],
  ): void {
    const mappedRole: CanvasReferenceRole =
      slot === 'referenceImages'
        ? 'edit-source'
        : slot === 'styleReferenceImages'
          ? 'style-ref'
          : 'character-ref';

    this.#runAtomicTransaction(`Upload ${items.length} reference file(s)`, () => {
      // Clear previous occurrences of this role so Render file-upload replaces cleanly
      for (let i = 0; i < this.#referenceAssets.length; i += 1) {
        const cur = this.#referenceAssets[i]!;
        if (cur.roles.includes(mappedRole)) {
          this.#referenceAssets.splice(
            i,
            1,
            Object.freeze({
              ...cur,
              roles: Object.freeze(cur.roles.filter((r) => r !== mappedRole)),
            }),
          );
        }
      }

      items.forEach((item, index) => {
        const frame: CanvasPlaceholderFrame = {
          id: item.id,
          label: item.meta.name,
          imageUrl: item.imageUrl,
          width: item.width ?? 1024,
          height: item.height ?? 1024,
          draftAtCapture: structuredClone(this.studioStore.draft.get()),
          introspection: null,
          isSyntheticDemo: false,
        };
        const existingFrameIdx = this.#placeholderFrames.findIndex((f) => f.id === frame.id);
        if (existingFrameIdx >= 0) {
          this.#placeholderFrames.splice(existingFrameIdx, 1, frame);
        } else {
          this.#placeholderFrames.unshift(frame);
        }
        const asset = this.#ensureReferenceAssetForFrame(frame, 'upload', {
          initialRoles: [mappedRole],
          extractedPalette: item.extractedPalette,
          fileName: item.meta.name,
          mimeType: item.meta.mimeType,
          sizeBytes: item.meta.sizeBytes,
        });
        if (index === 0) {
          this.#selectedReferenceId.set(asset.id);
          if (mappedRole === 'edit-source' && !this.deconstruction.get().placeholderVisible) {
            this.#activeFrameId.set(frame.id);
            this.#placeholderOverride.set('force-show');
          }
        }
      });

      this.#referenceStripExpanded.set(true);
      this.#syncAttachmentsFromReferenceAssets();
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Spatial-to-instruction_caption Sync & Proactive Workflow Suggestions
  // ─────────────────────────────────────────────────────────────────────────

  #syncSpatialEditsInternal(switchToEdit: boolean): number {
    const currentDraft = this.studioStore.draft.get();
    const deconstruct = this.deconstruction.get();
    const sourceDraft = deconstruct.placeholderVisible
      ? (deconstruct.frame?.draftAtCapture ?? null)
      : null;

    if (switchToEdit && currentDraft.operation !== 'edit') {
      this.studioStore.setOperation('edit');
    }

    // Ensure an Edit Source attachment exists if there is an active canvas plate
    const hasEditSource = this.#referenceAssets.some((a) => a.roles.includes('edit-source'));
    if (!hasEditSource && deconstruct.frame) {
      const idx = this.#referenceAssets.findIndex(
        (a) => a.linkedFrameId === deconstruct.frame!.id || a.id === deconstruct.frame!.id,
      );
      if (idx >= 0) {
        const cur = this.#referenceAssets[idx]!;
        const nextRoles: readonly CanvasReferenceRole[] = [
          ...cur.roles.filter((r) => r !== 'plate'),
          'edit-source',
        ];
        this.#referenceAssets.splice(
          idx,
          1,
          Object.freeze({
            ...cur,
            roles: Object.freeze(nextRoles),
          }),
        );
        this.#syncAttachmentsFromReferenceAssets();
      }
    }

    const compiled = compileCanvasSpatialEditsToInstruction(
      this.studioStore.draft.get(),
      sourceDraft,
      this.#ledger.get(),
    );
    this.studioStore.replaceInstructionCaption(compiled.instruction, compiled.summary);
    return compiled.changeCount;
  }

  syncSpatialEditsToInstructionCaption(options: { readonly switchToEdit?: boolean } = {}): number {
    const switchToEdit = options.switchToEdit ?? false;
    return this.#runAtomicTransaction(
      switchToEdit
        ? 'Switch to Edit Image & sync spatial rules'
        : 'Sync canvas edits to instruction_caption',
      () => this.#syncSpatialEditsInternal(switchToEdit),
    );
  }

  dismissOperationSuggestion(suggestionId: string): void {
    const current = this.#dismissedSuggestionIds.get();
    if (current.includes(suggestionId)) return;
    this.#dismissedSuggestionIds.set(Object.freeze([...current, suggestionId]));
  }

  applyOperationSuggestionAction(suggestionId: string, action: OperationSuggestionAction): void {
    switch (action.kind) {
      case 'switch-to-edit-and-sync': {
        this.syncSpatialEditsToInstructionCaption({ switchToEdit: true });
        this.dismissOperationSuggestion(suggestionId);
        break;
      }
      case 'sync-spatial-edits-to-instruction': {
        this.syncSpatialEditsToInstructionCaption({ switchToEdit: false });
        this.dismissOperationSuggestion(suggestionId);
        break;
      }
      case 'switch-to-remix': {
        this.#runAtomicTransaction('Switch workflow to Remix Image', () => {
          this.studioStore.setOperation('remix');
          if (!this.studioStore.draft.get().generation.imageWeight.trim()) {
            this.studioStore.setExtendedApiField('imageWeight', '65');
          }
          const hasEditSource = this.#referenceAssets.some((a) => a.roles.includes('edit-source'));
          const activeFrame = this.deconstruction.get().frame;
          if (!hasEditSource && activeFrame) {
            const idx = this.#referenceAssets.findIndex(
              (a) => a.linkedFrameId === activeFrame.id || a.id === activeFrame.id,
            );
            if (idx >= 0) {
              const cur = this.#referenceAssets[idx]!;
              const nextRoles: readonly CanvasReferenceRole[] = [
                ...cur.roles.filter((r) => r !== 'plate'),
                'edit-source',
              ];
              this.#referenceAssets.splice(
                idx,
                1,
                Object.freeze({
                  ...cur,
                  roles: Object.freeze(nextRoles),
                }),
              );
              this.#syncAttachmentsFromReferenceAssets();
            }
          }
          this.studioStore.announce('Switched workflow to Remix Image (image weight 65).');
        });
        this.dismissOperationSuggestion(suggestionId);
        break;
      }
      case 'switch-to-reframe': {
        this.#runAtomicTransaction('Switch workflow to Reframe / Outpaint', () => {
          this.studioStore.setOperation('reframe');
          const hasEditSource = this.#referenceAssets.some((a) => a.roles.includes('edit-source'));
          const activeFrame = this.deconstruction.get().frame;
          if (!hasEditSource && activeFrame) {
            const idx = this.#referenceAssets.findIndex(
              (a) => a.linkedFrameId === activeFrame.id || a.id === activeFrame.id,
            );
            if (idx >= 0) {
              const cur = this.#referenceAssets[idx]!;
              const nextRoles: readonly CanvasReferenceRole[] = [
                ...cur.roles.filter((r) => r !== 'plate'),
                'edit-source',
              ];
              this.#referenceAssets.splice(
                idx,
                1,
                Object.freeze({
                  ...cur,
                  roles: Object.freeze(nextRoles),
                }),
              );
              this.#syncAttachmentsFromReferenceAssets();
            }
          }
          this.studioStore.announce('Switched workflow to Reframe / Outpaint.');
        });
        this.dismissOperationSuggestion(suggestionId);
        break;
      }
      case 'switch-to-create': {
        this.#runAtomicTransaction('Switch workflow to Create', () => {
          this.studioStore.setOperation('generate');
          this.studioStore.announce('Switched workflow to Create (Text & Layout).');
        });
        this.dismissOperationSuggestion(suggestionId);
        break;
      }
      case 'lock-frame-seed': {
        const seed = this.deconstruction.get().frame?.introspection?.seed;
        if (seed !== undefined) {
          this.studioStore.setSeed(String(seed), true);
        }
        this.dismissOperationSuggestion(suggestionId);
        break;
      }
      case 'apply-style-ref-palette': {
        const targetId =
          action.assetId ?? this.#referenceAssets.find((a) => a.roles.includes('style-ref'))?.id;
        if (targetId) {
          this.applyExtractedPaletteFromAsset(targetId, 'global');
        }
        this.dismissOperationSuggestion(suggestionId);
        break;
      }
      case 'promote-plate-to-edit-source': {
        const activeFrame = this.deconstruction.get().frame;
        if (activeFrame) {
          const asset = this.#referenceAssets.find(
            (a) => a.linkedFrameId === activeFrame.id || a.id === activeFrame.id,
          );
          if (asset && !asset.roles.includes('edit-source')) {
            this.toggleReferenceRole(asset.id, 'edit-source');
          }
        }
        this.dismissOperationSuggestion(suggestionId);
        break;
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Layout-First Helpers & "New Generation" Workflow
  // ─────────────────────────────────────────────────────────────────────────

  composeSceneFromBoxes(): void {
    this.#runAtomicTransaction('Draft scene narrative from boxes', () => {
      const currentDraft = this.studioStore.draft.get();
      const composed = composeSceneNarrativeFromBoxes(currentDraft);
      this.studioStore.setCaptionField('highLevelDescription', composed.highLevelDescription);
      if (!currentDraft.caption.background.trim()) {
        this.studioStore.setCaptionField('background', composed.background);
      }
      this.studioStore.announce('Drafted scene narrative and framing from canvas bounding boxes.');
    });
  }

  applyElementSpatialPreset(elementId: string, presetId: string): boolean {
    const preset = CANVAS_BBOX_PLACEMENT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    const idx = this.studioStore.draft.get().caption.elements.findIndex((e) => e.id === elementId);
    if (idx < 0) return false;

    this.#runAtomicTransaction(`Place element #${idx + 1} (${preset.label})`, () => {
      this.studioStore.updateElement(idx, {
        bboxEnabled: true,
        yMin: String(preset.bbox[0]),
        xMin: String(preset.bbox[1]),
        yMax: String(preset.bbox[2]),
        xMax: String(preset.bbox[3]),
      });
    });
    return true;
  }

  startNewGeneration(options: NewGenerationOptions): void {
    const label =
      options.startMode === 'image'
        ? `New generation from image${options.imageAsset ? ` "${options.imageAsset.label}"` : ''}`
        : options.startMode === 'preset'
          ? `New generation from layout (${options.presetId ?? 'preset'})`
          : `New blank generation (${options.blankScaffold ?? 'single-hero'})`;

    this.#runAtomicTransaction(label, () => {
      const resolvedOperation: IdeogramOperation =
        options.operation ??
        (options.startMode === 'image' && options.imageAsset
          ? options.imageAsset.intent === 'edit-source'
            ? 'edit'
            : options.imageAsset.intent === 'remix-source'
              ? 'remix'
              : 'generate'
          : 'generate');

      let nextDraft: IdeogramFormDraft;

      if (options.startMode === 'preset' && options.presetId) {
        const preset =
          IDEOGRAM_STARTER_PRESETS.find((p) => p.id === options.presetId) ??
          IDEOGRAM_STARTER_PRESETS[0]!;
        const base = preset.createDraft();
        const aspect =
          ASPECT_RATIO_PRESETS.find((p) => p.preset === options.aspectPreset) ??
          ASPECT_RATIO_PRESETS[0]!;
        const switchToArt =
          options.styleBranch === 'art_style' && base.caption.styleBranch !== 'art_style';
        const switchToPhoto =
          options.styleBranch === 'photo' && base.caption.styleBranch !== 'photo';
        nextDraft = {
          ...base,
          operation: resolvedOperation,
          generation: {
            ...base.generation,
            model: options.model || base.generation.model,
            aspectPreset: aspect.preset,
            width: String(aspect.width),
            height: String(aspect.height),
            steps: options.steps || base.generation.steps,
            seed: options.seed,
            imageWeight:
              options.imageWeight ??
              (resolvedOperation === 'remix' ? '65' : base.generation.imageWeight),
          },
          caption: {
            ...base.caption,
            styleBranch: options.styleBranch,
            medium: switchToArt
              ? 'risograph print poster'
              : switchToPhoto
                ? 'photograph'
                : base.caption.medium,
            artStyle:
              switchToArt && !base.caption.artStyle.trim()
                ? 'Modernist editorial illustration with layered spot-ink geometry.'
                : base.caption.artStyle,
            photo:
              switchToPhoto && !base.caption.photo.trim()
                ? '35mm color film photograph, 50mm f/1.8 lens, natural depth of field.'
                : base.caption.photo,
          },
        };
      } else {
        const scaffold: BlankCanvasScaffoldId =
          options.startMode === 'image'
            ? (options.blankScaffold ?? 'single-hero')
            : (options.blankScaffold ?? 'single-hero');
        nextDraft = buildScaffoldDraft({
          scaffold,
          operation: resolvedOperation,
          aspectPreset: options.aspectPreset,
          styleBranch: options.styleBranch,
          model: options.model,
          steps: options.steps,
          seed: options.seed,
          imageWeight: options.imageWeight,
        });
      }

      // Clear previous attachment roles when starting a clean document
      for (let i = 0; i < this.#referenceAssets.length; i += 1) {
        const cur = this.#referenceAssets[i]!;
        if (cur.roles.length > 0) {
          this.#referenceAssets.splice(
            i,
            1,
            Object.freeze({
              ...cur,
              roles: Object.freeze([]),
            }),
          );
        }
      }

      this.studioStore.replaceDraft(nextDraft, `${label}.`);
      this.#activeSavedPromptId.set(null);
      this.#compareFrameId.set(null);
      this.#dismissedSuggestionIds.set(Object.freeze([]));

      if (options.startMode === 'image' && options.imageAsset) {
        const img = options.imageAsset;
        const initialRoles: CanvasReferenceRole[] =
          img.intent === 'edit-source' || img.intent === 'remix-source'
            ? ['edit-source']
            : img.intent === 'style-ref'
              ? ['style-ref']
              : [];

        if (img.extractedPalette && img.extractedPalette.length > 0) {
          this.studioStore.replaceStylePalette(
            img.extractedPalette.slice(0, 8),
            `Applied extracted palette from "${img.label}".`,
          );
        }

        const frame: CanvasPlaceholderFrame = {
          id: img.id,
          label: img.label,
          imageUrl: img.imageUrl,
          width: img.width || Number(nextDraft.generation.width) || 1024,
          height: img.height || Number(nextDraft.generation.height) || 1024,
          draftAtCapture: structuredClone(img.draftAtCapture ?? this.studioStore.draft.get()),
          introspection: null,
          isSyntheticDemo: img.sourceKind === 'sample',
        };
        const existingIdx = this.#placeholderFrames.findIndex((f) => f.id === frame.id);
        if (existingIdx >= 0) {
          this.#placeholderFrames.splice(existingIdx, 1, frame);
        } else {
          this.#placeholderFrames.unshift(frame);
        }
        const asset = this.#ensureReferenceAssetForFrame(frame, img.sourceKind, {
          initialRoles,
          extractedPalette: img.extractedPalette,
          fileName: img.fileName,
          mimeType: img.mimeType,
          sizeBytes: img.sizeBytes,
        });
        this.#selectedReferenceId.set(asset.id);
        this.#referenceStripExpanded.set(true);

        const placeOnStage = img.intent !== 'style-ref';
        if (placeOnStage) {
          this.#remoteSimilarity.set(null);
          this.#activeFrameId.set(frame.id);
          this.#placeholderOverride.set('force-show');
          if (this.#deconstructionMode.get() === 'wireframe-only') {
            this.#deconstructionMode.set('ghost-deconstruct');
          }
        } else {
          this.#activeFrameId.set(null);
          this.#placeholderOverride.set('force-hide');
        }
        this.#syncAttachmentsFromReferenceAssets();
      } else {
        this.#activeFrameId.set(null);
        this.#placeholderOverride.set('auto');
        this.#referenceStripExpanded.set(false);
      }

      this.#ledger.set(createLedgerFromDraft(this.studioStore.draft.get()));
      const firstEl = this.studioStore.draft.get().caption.elements[0];
      this.#selection.set(
        firstEl && firstEl.bboxEnabled
          ? { kind: 'element', elementId: firstEl.id }
          : { kind: 'scene' },
      );
      this.#inspectorTab.set('design');
      this.#activeTool.set('select');
      this.resetViewport();
    });
  }

  /**
   * Applies an explicit set of `#RRGGBB` colors from the unified image palette extractor
   * into either `style_description.color_palette` (replace or append) or the selected element.
   */
  applyPaletteColors(
    colors: readonly string[],
    options: {
      readonly mode: 'replace' | 'append';
      readonly target: 'global' | 'selected-element';
      readonly sourceLabel?: string;
    },
  ): boolean {
    const cleaned = Array.from(
      new Set(
        colors.map(normalizeHexColor).filter((hex) => hex.length === 7 && hex.startsWith('#')),
      ),
    );
    if (cleaned.length === 0) return false;

    const sourceTag = options.sourceLabel ? ` from "${options.sourceLabel}"` : '';

    if (options.target === 'selected-element') {
      const sel = this.#selection.get();
      if (sel.kind !== 'element') return false;
      const elements = this.studioStore.draft.get().caption.elements;
      const idx = elements.findIndex((e) => e.id === sel.elementId);
      const currentEl = idx >= 0 ? elements[idx] : undefined;
      if (idx < 0 || !currentEl) return false;

      const merged =
        options.mode === 'append'
          ? Array.from(
              new Set([...currentEl.colorPalette.map(normalizeHexColor), ...cleaned]),
            ).slice(0, 5)
          : cleaned.slice(0, 5);

      this.#runAtomicTransaction(
        `${options.mode === 'append' ? 'Add' : 'Apply'} palette colors to Element #${idx + 1}`,
        () => {
          this.studioStore.updateElement(idx, { colorPalette: merged });
          this.studioStore.announce(
            `Applied ${merged.length} colors${sourceTag} to Element #${idx + 1}.`,
          );
        },
      );
      return true;
    }

    const existing = this.studioStore.draft.get().caption.colorPalette.map(normalizeHexColor);
    const nextGlobal =
      options.mode === 'append'
        ? Array.from(new Set([...existing, ...cleaned])).slice(0, 16)
        : cleaned.slice(0, 16);

    this.#runAtomicTransaction(
      `${options.mode === 'append' ? 'Append' : 'Replace'} Style Palette${sourceTag}`,
      () => {
        this.studioStore.setStyleEnabled(true);
        this.studioStore.replaceStylePalette(
          nextGlobal,
          `Applied ${nextGlobal.length} colors${sourceTag} to Style Palette.`,
        );
      },
    );
    return true;
  }

  /**
   * Applies a complete draft returned by LLM prompt expansion (`Start from Prompt`) or
   * validation issue auto-resolution (`Auto Resolve` / `Auto Resolve Batch`) as one undoable step.
   */
  applyResolvedDraft(
    nextDraft: IdeogramFormDraft,
    options: {
      readonly label: string;
      readonly announcement?: string;
      readonly resetActivePlate?: boolean;
      readonly clearValidationSummary?: boolean;
    },
  ): void {
    this.#runAtomicTransaction(options.label, () => {
      this.studioStore.replaceDraft(
        structuredClone(nextDraft),
        options.announcement ?? options.label,
      );
      if (options.clearValidationSummary) {
        const validNow = this.studioStore.validation.get().valid;
        if (validNow) {
          this.studioStore.revealValidationSummary(false);
        }
      }
      if (options.resetActivePlate) {
        this.#activeFrameId.set(null);
        this.#compareFrameId.set(null);
        this.#placeholderOverride.set('auto');
        this.#referenceStripExpanded.set(false);
      }
      this.#ledger.set(createLedgerFromDraft(this.studioStore.draft.get()));
      const curSel = this.#selection.get();
      if (
        curSel.kind === 'element' &&
        !nextDraft.caption.elements.some((el) => el.id === curSel.elementId)
      ) {
        const firstEl = nextDraft.caption.elements[0];
        this.#selection.set(
          firstEl ? { kind: 'element', elementId: firstEl.id } : { kind: 'scene' },
        );
      }
    });
  }

  /**
   * Inserts a new AI-generated Magic Item/Text element (1-click auto-placed) OR hydrates
   * an existing placeholder element drawn directly on the canvas with LLM properties.
   */
  applyMagicElementResult(
    element: {
      readonly type: 'obj' | 'text';
      readonly bbox: IdeogramBBox;
      readonly text: string;
      readonly desc: string;
      readonly colorPalette: readonly string[];
    },
    existingElementId?: string | null,
    label = 'Add AI Magic Element',
  ): string {
    const cleanedPalette = element.colorPalette
      .map(normalizeHexColor)
      .filter((hex) => hex.length === 7 && hex.startsWith('#'))
      .slice(0, 5);

    if (existingElementId) {
      const elements = this.studioStore.draft.get().caption.elements;
      const idx = elements.findIndex((e) => e.id === existingElementId);
      if (idx >= 0) {
        this.#runAtomicTransaction(label, () => {
          this.studioStore.updateElement(idx, {
            type: element.type,
            bboxEnabled: true,
            yMin: String(element.bbox[0]),
            xMin: String(element.bbox[1]),
            yMax: String(element.bbox[2]),
            xMax: String(element.bbox[3]),
            text: element.type === 'text' ? element.text : '',
            desc: element.desc,
            colorPalette: cleanedPalette,
          });
          this.#selection.set({ kind: 'element', elementId: existingElementId });
          this.#inspectorTab.set('design');
          this.studioStore.announce(
            `Filled Magic ${element.type === 'text' ? 'Text' : 'Item'} with AI.`,
          );
        });
        return existingElementId;
      }
    }

    const createdId = this.addElementAtBBox(element.type, element.bbox, {
      text: element.type === 'text' ? element.text : '',
      desc: element.desc,
      colorPalette: cleanedPalette,
    });
    this.#activeTool.set('select');
    this.studioStore.announce(`Added AI Magic ${element.type === 'text' ? 'Text' : 'Item'}.`);
    return createdId;
  }

  /**
   * Updates visual typography controls on a `type: 'text'` element and proportionally
   * updates its bounding box size when `fontSize` changes.
   */
  updateElementTypography(
    elementId: string,
    patch: Partial<ElementTypographyStyle>,
    options?: { readonly syncBBox?: boolean },
  ): ElementTypographyStyle | null {
    const elements = this.studioStore.draft.get().caption.elements;
    const idx = elements.findIndex((e) => e.id === elementId);
    if (idx < 0) return null;
    const el = elements[idx];
    if (!el || el.type !== 'text') return null;

    const prev = resolveElementTypography(el);
    const next: ElementTypographyStyle = Object.freeze({
      ...prev,
      ...patch,
      fontSize:
        patch.fontSize !== undefined
          ? Math.max(16, Math.min(180, Math.round(patch.fontSize)))
          : prev.fontSize,
    });

    const bboxPatch =
      options?.syncBBox !== false ? computeTypographyBBoxUpdate(el, prev, next) : null;

    this.#runAtomicTransaction(`Customize text typography (#${idx + 1})`, () => {
      this.studioStore.updateElement(idx, {
        typography: next,
        ...(bboxPatch ?? {}),
      });
    });

    return next;
  }

  setTypographySyncStatus(status: TypographySyncStatus | null): void {
    this.#typographySyncStatus.set(status);
  }

  /**
   * Applies the LLM-generated typography description into `element.desc` without
   * clobbering unrelated fields, preserving full Undo/Redo history.
   */
  applyTypographyPromptSync(
    elementId: string,
    desc: string,
    meta: { readonly provider: string; readonly model: string; readonly summary: string },
  ): boolean {
    const elements = this.studioStore.draft.get().caption.elements;
    const idx = elements.findIndex((e) => e.id === elementId);
    if (idx < 0) return false;
    const el = elements[idx];
    if (!el || el.type !== 'text') return false;
    const trimmed = desc.trim();
    if (!trimmed) return false;

    if (el.desc.trim() !== trimmed) {
      this.#runAtomicTransaction(`Sync typography prompt (#${idx + 1})`, () => {
        this.studioStore.updateElement(idx, { desc: trimmed });
        this.studioStore.bumpFormRevision();
      });
    }

    this.#typographySyncStatus.set({
      elementId,
      phase: 'synced',
      provider: meta.provider,
      model: meta.model,
      summary: meta.summary,
    });
    return true;
  }

  recordDiagnosticTrace(entry: Omit<DiagnosticTraceEntry, 'id' | 'timestamp'>): void {
    this.#traceSeq += 1;
    const fullEntry: DiagnosticTraceEntry = Object.freeze({
      ...entry,
      id: `trace-${this.#traceSeq}`,
      timestamp: new Date().toISOString(),
    });
    const next = [fullEntry, ...this.#diagnosticTrace.get()].slice(0, 25);
    this.#diagnosticTrace.set(Object.freeze(next));
  }

  clearDiagnosticTrace(): void {
    this.#diagnosticTrace.set([]);
  }

  /**
   * Produces a structured, copyable diagnostic state dump for debugging compile,
   * generation, attachment, Ollama sync, and canvas rendering behavior.
   */
  buildDebugStateDump(extra?: {
    readonly gpuBackend?: string;
    readonly pageUrl?: string;
  }): Record<string, unknown> {
    const snap = this.snapshot.get();
    const { studio, normalization, deconstruction, editDelta, referenceAssets } = snap;
    const attachments = studio.draft.attachments;
    const allAttachmentMetas = [
      ...attachments.referenceImages,
      ...(attachments.maskImage ? [attachments.maskImage] : []),
      ...attachments.styleReferenceImages,
      ...attachments.characterReferenceImages,
    ];
    const syntheticPlaceholderAttachments = allAttachmentMetas.filter((m) => m.sizeBytes <= 64);

    return {
      capturedAt: new Date().toISOString(),
      pageUrl: extra?.pageUrl ?? null,
      gpuBackend: extra?.gpuBackend ?? null,
      workflow: {
        operation: studio.draft.operation,
        localComfyUiSupport:
          studio.draft.operation === 'generate' ||
          studio.draft.operation === 'edit' ||
          studio.draft.operation === 'remix'
            ? 'full-pixel-generation'
            : 'caption-compile-only',
        runState: studio.runState,
        announcement: studio.announcement,
        presetId: studio.presetId,
      },
      validation: {
        valid: studio.validation.valid,
        errorCount: studio.validation.errors.length,
        warningCount: studio.validation.warnings.length,
        errors: studio.validation.errors,
        warnings: studio.validation.warnings,
        stats: studio.validation.stats,
      },
      services: {
        comfyUi: {
          reachable: studio.modelsStatus.reachable,
          baseUrl: studio.modelsStatus.baseUrl,
          recommendedModel: studio.modelsStatus.recommendedModel,
          error: studio.modelsStatus.error ?? null,
        },
        ollama: snap.ollamaStatus,
      },
      attachments: {
        counts: {
          referenceImages: attachments.referenceImages.length,
          maskImage: attachments.maskImage ? 1 : 0,
          styleReferenceImages: attachments.styleReferenceImages.length,
          characterReferenceImages: attachments.characterReferenceImages.length,
        },
        details: attachments,
        syntheticPlaceholderWarning:
          syntheticPlaceholderAttachments.length > 0
            ? `${syntheticPlaceholderAttachments.length} attachment(s) use 64-byte placeholder metadata rather than original uploaded binary bytes.`
            : null,
      },
      canvas: {
        selection: snap.selection,
        inspectorTab: snap.inspectorTab,
        inspectorCollapsed: snap.inspectorCollapsed,
        activeTool: snap.activeTool,
        zoom: snap.zoom,
        showBBoxTags: snap.showBBoxTags,
        elementsCount: studio.draft.caption.elements.length,
        activeFrameId: snap.activeFrameId,
        placeholderVisible: deconstruction.placeholderVisible,
        placeholderDetachedReason: deconstruction.placeholderDetachedReason,
        referenceAssetCount: referenceAssets.length,
        editDeltaSummary: {
          hasSourceBaseline: editDelta.hasSourceBaseline,
          totalEdits: editDelta.totalEdits,
          summaryItems: editDelta.summaryItems,
        },
      },
      coherencyAndSync: {
        autoProposeNormalization: snap.autoProposeNormalization,
        advisoryCount: snap.coherencyAdvisories.length,
        advisoryKinds: snap.coherencyAdvisories.map((a) => a.kind),
        normalizationPhase: normalization.phase,
        proactiveBusy: normalization.proactiveBusy,
        hasPendingProposal: normalization.pendingProposal !== null,
        pendingProposalSummary: normalization.pendingProposal?.result.summaryOfChanges ?? [],
        typographySyncStatus: snap.typographySyncStatus,
      },
      lastCompiledEnvelope: studio.lastCompiledEnvelope,
      latestResultSummary: studio.latestResult
        ? {
            imageId: studio.latestResult.imageId,
            jobId: studio.latestResult.jobId,
            operation: studio.latestResult.operation,
            model: studio.latestResult.model,
            width: studio.latestResult.width,
            height: studio.latestResult.height,
            seed: studio.latestResult.seed,
            completedAt: studio.latestResult.completedAt,
          }
        : null,
      recentTrace: snap.diagnosticTrace,
    };
  }
}
