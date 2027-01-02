/**
 * Signal-backed reactive state store for the Multi-Document Canvas Studio (`/boards`).
 * Manages multiple named canvases, multiple prompt-bearing artboards per canvas,
 * multi-select, align/distribute, batch copy/paste, cross-artboard element transfer,
 * shared asset palette provenance, System 1 search highlighting/filtering, Undo/Redo,
 * and background server validation.
 *
 * Strictly SSR-safe: never reads browser globals at module evaluation time.
 */
import { Signal } from 'signal-polyfill';
import {
  canApplySeedKind,
  computeAssetContentDedupeKey,
} from '../schema/elements-registry.js';
import {
  extractSeedMergePayload,
  upsertAppliedSeedLedger,
} from './seed-propagation.js';
import type {
  DiffusionBearModelsStatus,
  ElementFormDraft,
  ElementTypographyStyle,
  IdeogramBBox,
  IdeogramElementType,
  IdeogramFormDraft,
  IdeogramIntrospectionPackage,
  PromptValidationResult,
} from '../schema/ideogram-types.js';
import { compileAndValidateFormDraft, normalizeHexColor } from '../schema/ideogram-validator.js';
import type { OllamaServiceStatus } from '../server/ollama-client.js';
import { mergeExternalBoardCanvases } from './board-canvas-merge.js';
import type {
  ServerValidationBackgroundState,
  TypographySyncStatus,
} from './ideogram-canvas-store.js';
import { IDEOGRAM_STARTER_PRESETS } from './ideogram-presets.js';
import {
  analyzePromptCoherency,
  buildRemovedElementRecord,
  createLedgerFromDraft,
  type PromptCoherencyAdvisory,
  type PromptMutationLedger,
  summarizeElementLabel,
} from './prompt-coherency.js';
import { computeTypographyBBoxUpdate, resolveElementTypography } from './typography-helpers.js';
import {
  type AppliedSeedLedgerEntry,
  type BoardArtboardRecord,
  type BoardsUiPreferences,
  DEFAULT_BOARDS_UI_PREFERENCES,
  extractDraftColors,
  type GenerationPaletteReference,
  type GenerationProvenanceMeta,
  type MultiBoardCanvasDocument,
  type SharedPaletteItem,
  type StoredGenerationRecord,
  saveBoardsViewportZoomHint,
} from './workspace-storage.js';

export type BoardToolMode = 'select' | 'pan';
export type BoardInspectorTabId = 'design' | 'envelope' | 'json';
export type BoardAlignMode = 'left' | 'center-h' | 'right' | 'top' | 'middle-v' | 'bottom';
export type BoardDistributeMode = 'horizontal' | 'vertical' | 'grid';

export interface ArtboardSearchMatch {
  readonly artboardId: string;
  readonly score: number;
  readonly matched: boolean;
  readonly reason: string;
  readonly matchedTerms: readonly string[];
}

export interface BoardSearchState {
  readonly query: string;
  readonly filterOnly: boolean;
  readonly phase: 'idle' | 'searching' | 'ready' | 'error';
  readonly provider: 'ollama-systemone' | 'heuristic-fallback' | null;
  readonly model: string | null;
  readonly resultsByArtboardId: Readonly<Record<string, ArtboardSearchMatch>>;
}

export interface ArtboardRunState {
  readonly phase: 'idle' | 'queued' | 'submitting' | 'polling' | 'done' | 'failed';
  readonly jobId: string | null;
  readonly progress: number | null;
  readonly errorMessage: string | null;
}

export interface LivePaletteEntry {
  readonly item: SharedPaletteItem;
  readonly isLiveOnly: boolean;
}

export interface IdeogramBoardsInitialBootstrap {
  readonly modelsStatus?: DiffusionBearModelsStatus;
  readonly ollamaStatus?: OllamaServiceStatus;
  readonly initialCanvasId?: string;
  readonly initialArtboardId?: string;
  readonly initialUiPrefs?: Partial<BoardsUiPreferences>;
  readonly initialZoom?: number;
}

export interface IdeogramBoardsSnapshot {
  readonly canvases: readonly MultiBoardCanvasDocument[];
  readonly activeCanvas: MultiBoardCanvasDocument;
  readonly selectedArtboardIds: readonly string[];
  readonly primaryArtboard: BoardArtboardRecord | null;
  readonly selectedElementRef: { readonly artboardId: string; readonly elementId: string } | null;
  readonly selectedElement: ElementFormDraft | null;
  readonly activeTool: BoardToolMode;
  readonly inspectorTab: BoardInspectorTabId;
  readonly uiPrefs: BoardsUiPreferences;
  readonly modelsStatus: DiffusionBearModelsStatus;
  readonly ollamaStatus: OllamaServiceStatus;
  readonly savedPaletteItems: readonly SharedPaletteItem[];
  readonly livePaletteEntries: readonly LivePaletteEntry[];
  readonly storedGenerations: readonly StoredGenerationRecord[];
  readonly search: BoardSearchState;
  readonly artboardRunStates: Readonly<Record<string, ArtboardRunState>>;
  readonly artboardValidations: Readonly<Record<string, PromptValidationResult>>;
  readonly artboardAdvisories: Readonly<Record<string, readonly PromptCoherencyAdvisory[]>>;
  readonly serverValidation: ServerValidationBackgroundState;
  readonly remixBusy: boolean;
  readonly normalizingArtboardId: string | null;
  readonly magicBusy: boolean;
  readonly seedMergeBusy: boolean;
  readonly typographySyncStatus: TypographySyncStatus | null;
  readonly clipboardArtboardCount: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly formRevision: number;
  readonly announcement: string;
}

interface BoardHistoryEntry {
  readonly label: string;
  readonly canvas: MultiBoardCanvasDocument;
  readonly selectedArtboardIds: readonly string[];
  readonly selectedElementRef: { readonly artboardId: string; readonly elementId: string } | null;
}

const DEFAULT_MODELS_STATUS: DiffusionBearModelsStatus = Object.freeze({
  reachable: false,
  baseUrl: 'http://127.0.0.1:8188',
  models: [],
  recommendedModel: 'ideogram_4.6_int8_convrot.safetensors',
  activeBackend: 'comfyui',
  ideogramApiConfigured: false,
});

const DEFAULT_OLLAMA_STATUS: OllamaServiceStatus = Object.freeze({
  reachable: false,
  baseUrl: 'http://127.0.0.1:11434',
  normalizeModel: 'qwen4:latest',
  systemOneModel: 'd1-omni:2b',
  installedModels: [],
  hasNormalizeModel: false,
  hasSystemOneModel: false,
});

const MAX_HISTORY = 45;

export function makeBoardId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function getArtboardWorldDimensions(draft: IdeogramFormDraft): {
  readonly width: number;
  readonly height: number;
  readonly headerHeight: number;
  readonly totalHeight: number;
} {
  const rawW = Math.max(256, Number.parseInt(draft.generation.width, 10) || 1024);
  const rawH = Math.max(256, Number.parseInt(draft.generation.height, 10) || 1024);
  const baseWidth = 340;
  const aspect = rawH / rawW;
  const height = Math.round(Math.max(210, Math.min(460, baseWidth * aspect)));
  const headerHeight = 36;
  return {
    width: baseWidth,
    height,
    headerHeight,
    totalHeight: height + headerHeight,
  };
}

export function createStarterBoardArtboard(params: {
  readonly id?: string;
  readonly presetId?: string;
  readonly title?: string;
  readonly x: number;
  readonly y: number;
  readonly draft?: IdeogramFormDraft;
  readonly tags?: readonly string[];
  readonly remixedFromArtboardId?: string;
}): BoardArtboardRecord {
  const now = new Date().toISOString();
  const preset =
    IDEOGRAM_STARTER_PRESETS.find((p) => p.id === params.presetId) ?? IDEOGRAM_STARTER_PRESETS[0];
  if (!preset && !params.draft) {
    throw new Error('No starter presets available to initialize artboard draft.');
  }
  const draft = params.draft ? structuredClone(params.draft) : preset.createDraft();
  return {
    id: params.id ?? makeBoardId('ab'),
    title: params.title ?? preset?.label ?? 'Untitled Artboard',
    x: Math.round(params.x),
    y: Math.round(params.y),
    draft,
    tags: params.tags
      ? [...params.tags]
      : [draft.caption.styleBranch === 'photo' ? 'photo' : 'art'],
    latestGenerationId: null,
    latestImageUrl: null,
    latestSeed: null,
    paletteItemIds: [...(draft.caption.paletteItemIds ?? [])],
    remixedFromArtboardId: params.remixedFromArtboardId,
    createdAt: now,
    updatedAt: now,
  };
}

export function createDefaultMultiBoardCanvas(
  id = 'canvas_starter_workspace',
  name = 'Campaign Exploration Board',
): MultiBoardCanvasDocument {
  const now = new Date().toISOString();
  const ab1 = createStarterBoardArtboard({
    id: 'ab_starter_ceramics',
    presetId: 'ceramics-studio',
    title: 'Ceramics Workbench Hero',
    x: 64,
    y: 64,
    tags: ['photo', 'editorial', 'ceramics'],
  });
  const ab2 = createStarterBoardArtboard({
    id: 'ab_starter_poster',
    presetId: 'bauhaus-poster',
    title: 'Risograph Jazz Poster',
    x: 444,
    y: 64,
    tags: ['art', 'typography', 'poster'],
  });
  const ab3 = createStarterBoardArtboard({
    id: 'ab_starter_bar',
    presetId: 'dive-bar-playbook',
    title: 'Dive Bar Neon Scene',
    x: 824,
    y: 64,
    tags: ['photo', 'neon', 'night'],
  });
  return {
    id,
    name,
    description:
      'Multi-artboard prompt board for side-by-side variations, remixing, and batch generation.',
    artboards: [ab1, ab2, ab3],
    viewport: { zoom: 0.72, panX: 20, panY: 20 },
    createdAt: now,
    updatedAt: now,
  };
}

export class IdeogramBoardsStore {
  readonly #canvases: Signal.State<readonly MultiBoardCanvasDocument[]>;
  readonly #activeCanvasId: Signal.State<string>;
  readonly #selectedArtboardIds: Signal.State<readonly string[]>;
  readonly #selectedElementRef: Signal.State<{
    readonly artboardId: string;
    readonly elementId: string;
  } | null>;
  readonly #activeTool = new Signal.State<BoardToolMode>('select');
  readonly #inspectorTab = new Signal.State<BoardInspectorTabId>('design');
  readonly #uiPrefs = new Signal.State<BoardsUiPreferences>(DEFAULT_BOARDS_UI_PREFERENCES);
  readonly #modelsStatus: Signal.State<DiffusionBearModelsStatus>;
  readonly #ollamaStatus: Signal.State<OllamaServiceStatus>;
  readonly #savedPaletteItems = new Signal.State<readonly SharedPaletteItem[]>([]);
  readonly #storedGenerations = new Signal.State<readonly StoredGenerationRecord[]>([]);
  readonly #search = new Signal.State<BoardSearchState>({
    query: '',
    filterOnly: false,
    phase: 'idle',
    provider: null,
    model: null,
    resultsByArtboardId: {},
  });
  readonly #artboardRunStates = new Signal.State<Readonly<Record<string, ArtboardRunState>>>({});
  readonly #serverValidation = new Signal.State<ServerValidationBackgroundState>({
    phase: 'idle',
    errorCount: 0,
    warningCount: 0,
    lastCheckedAt: null,
  });
  readonly #remixBusy = new Signal.State<boolean>(false);
  readonly #normalizingArtboardId = new Signal.State<string | null>(null);
  readonly #magicBusy = new Signal.State<boolean>(false);
  readonly #seedMergeBusy = new Signal.State<boolean>(false);
  readonly #typographySyncStatus = new Signal.State<TypographySyncStatus | null>(null);
  readonly #clipboardArtboards = new Signal.State<readonly BoardArtboardRecord[]>([]);
  readonly #ledgersByArtboardId = new Signal.State<Readonly<Record<string, PromptMutationLedger>>>(
    {},
  );
  readonly #undoStack = new Signal.State<readonly BoardHistoryEntry[]>([]);
  readonly #redoStack = new Signal.State<readonly BoardHistoryEntry[]>([]);
  readonly #formRevision = new Signal.State<number>(1);
  readonly #announcement = new Signal.State<string>('');
  #inTransaction = false;

  readonly activeCanvas: Signal.Computed<MultiBoardCanvasDocument>;
  readonly artboardValidations: Signal.Computed<Readonly<Record<string, PromptValidationResult>>>;
  readonly artboardAdvisories: Signal.Computed<
    Readonly<Record<string, readonly PromptCoherencyAdvisory[]>>
  >;
  readonly livePaletteEntries: Signal.Computed<readonly LivePaletteEntry[]>;
  readonly snapshot: Signal.Computed<IdeogramBoardsSnapshot>;

  constructor(bootstrap?: IdeogramBoardsInitialBootstrap) {
    const baseStarter = createDefaultMultiBoardCanvas();
    const initialZoom =
      typeof bootstrap?.initialZoom === 'number' && Number.isFinite(bootstrap.initialZoom)
        ? Math.max(0.25, Math.min(2.2, Number(bootstrap.initialZoom.toFixed(3))))
        : null;
    const starter: MultiBoardCanvasDocument =
      initialZoom !== null
        ? { ...baseStarter, viewport: { ...baseStarter.viewport, zoom: initialZoom } }
        : baseStarter;
    if (bootstrap?.initialUiPrefs) {
      this.#uiPrefs.set(
        Object.freeze({
          ...DEFAULT_BOARDS_UI_PREFERENCES,
          ...bootstrap.initialUiPrefs,
        }),
      );
    }
    this.#canvases = new Signal.State<readonly MultiBoardCanvasDocument[]>([starter]);
    this.#activeCanvasId = new Signal.State<string>(starter.id);
    this.#selectedArtboardIds = new Signal.State<readonly string[]>(
      starter.artboards[0] ? [starter.artboards[0].id] : [],
    );
    this.#selectedElementRef = new Signal.State<{
      readonly artboardId: string;
      readonly elementId: string;
    } | null>(null);
    this.#modelsStatus = new Signal.State<DiffusionBearModelsStatus>(
      bootstrap?.modelsStatus ?? DEFAULT_MODELS_STATUS,
    );
    this.#ollamaStatus = new Signal.State<OllamaServiceStatus>(
      bootstrap?.ollamaStatus ?? DEFAULT_OLLAMA_STATUS,
    );

    const initialLedgers: Record<string, PromptMutationLedger> = {};
    for (const ab of starter.artboards) {
      initialLedgers[ab.id] = createLedgerFromDraft(ab.draft);
    }
    this.#ledgersByArtboardId.set(initialLedgers);

    this.activeCanvas = new Signal.Computed(() => {
      const all = this.#canvases.get();
      const targetId = this.#activeCanvasId.get();
      return all.find((c) => c.id === targetId) ?? all[0] ?? createDefaultMultiBoardCanvas();
    });

    this.artboardValidations = new Signal.Computed(() => {
      const canvas = this.activeCanvas.get();
      const map: Record<string, PromptValidationResult> = {};
      for (const ab of canvas.artboards) {
        map[ab.id] = compileAndValidateFormDraft(ab.draft);
      }
      return map;
    });

    this.artboardAdvisories = new Signal.Computed(() => {
      const canvas = this.activeCanvas.get();
      const ledgers = this.#ledgersByArtboardId.get();
      const map: Record<string, readonly PromptCoherencyAdvisory[]> = {};
      for (const ab of canvas.artboards) {
        const ledger = ledgers[ab.id] ?? createLedgerFromDraft(ab.draft);
        map[ab.id] = analyzePromptCoherency(ab.draft, ledger);
      }
      return map;
    });

    this.livePaletteEntries = new Signal.Computed(() => {
      const canvas = this.activeCanvas.get();
      const saved = this.#savedPaletteItems.get();
      const entries: LivePaletteEntry[] = [];
      for (const item of saved) {
        entries.push({ item, isLiveOnly: false });
      }
      const seenDesc = new Set<string>(
        saved
          .filter(
            (i): i is Extract<SharedPaletteItem, { kind: 'element' | 'character' | 'costume' }> =>
              i.kind === 'element' || i.kind === 'character' || i.kind === 'costume',
          )
          .map((i) => computeAssetContentDedupeKey({ ...i, kind: 'element' })),
      );
      const seenPalettes = new Set<string>(
        saved
          .filter(
            (i): i is Extract<SharedPaletteItem, { kind: 'color-palette' }> =>
              i.kind === 'color-palette',
          )
          .map((i) => computeAssetContentDedupeKey(i)),
      );

      for (const ab of canvas.artboards) {
        ab.draft.caption.elements.forEach((el, idx) => {
          const key = computeAssetContentDedupeKey({
            kind: 'element',
            element: el,
          });
          if (seenDesc.has(key) || (!el.desc.trim() && !el.text.trim())) return;
          seenDesc.add(key);
          entries.push({
            isLiveOnly: true,
            item: {
              id: `live_el_${ab.id}_${el.id}`,
              kind: 'element',
              name: summarizeElementLabel(el, idx),
              tags: [el.type, ab.title],
              canvasScopeId: canvas.id,
              origin: {
                surface: 'boards',
                canvasId: canvas.id,
                canvasName: canvas.name,
                artboardId: ab.id,
                artboardTitle: ab.title,
              },
              element: structuredClone(el),
              createdAt: ab.createdAt,
              updatedAt: ab.updatedAt,
              useCount: 1,
            },
          });
        });

        const colors = ab.draft.caption.colorPalette.map(normalizeHexColor).filter(Boolean);
        const palKey = colors.join(',');
        if (colors.length > 0 && !seenPalettes.has(palKey)) {
          seenPalettes.add(palKey);
          entries.push({
            isLiveOnly: true,
            item: {
              id: `live_colors_${ab.id}`,
              kind: 'color-palette',
              name: `${ab.title} Colors`,
              tags: ['colors', ab.title],
              canvasScopeId: canvas.id,
              origin: {
                surface: 'boards',
                canvasId: canvas.id,
                canvasName: canvas.name,
                artboardId: ab.id,
                artboardTitle: ab.title,
              },
              colors,
              createdAt: ab.createdAt,
              updatedAt: ab.updatedAt,
              useCount: 1,
            },
          });
        }
      }

      return Object.freeze(entries);
    });

    this.snapshot = new Signal.Computed(() => {
      const canvases = this.#canvases.get();
      const activeCanvas = this.activeCanvas.get();
      const validIds = new Set(activeCanvas.artboards.map((a) => a.id));
      const selectedArtboardIds = this.#selectedArtboardIds.get().filter((id) => validIds.has(id));
      const primaryId = selectedArtboardIds[0] ?? null;
      const primaryArtboard =
        primaryId !== null
          ? (activeCanvas.artboards.find((a) => a.id === primaryId) ?? null)
          : null;

      const rawElRef = this.#selectedElementRef.get();
      let selectedElementRef: { readonly artboardId: string; readonly elementId: string } | null =
        null;
      let selectedElement: ElementFormDraft | null = null;
      if (rawElRef && validIds.has(rawElRef.artboardId)) {
        const ab = activeCanvas.artboards.find((a) => a.id === rawElRef.artboardId);
        const found = ab?.draft.caption.elements.find((e) => e.id === rawElRef.elementId) ?? null;
        if (found) {
          selectedElementRef = rawElRef;
          selectedElement = found;
        }
      }

      const undoStack = this.#undoStack.get();
      const redoStack = this.#redoStack.get();

      return Object.freeze({
        canvases,
        activeCanvas,
        selectedArtboardIds,
        primaryArtboard,
        selectedElementRef,
        selectedElement,
        activeTool: this.#activeTool.get(),
        inspectorTab: this.#inspectorTab.get(),
        uiPrefs: this.#uiPrefs.get(),
        modelsStatus: this.#modelsStatus.get(),
        ollamaStatus: this.#ollamaStatus.get(),
        savedPaletteItems: this.#savedPaletteItems.get(),
        livePaletteEntries: this.livePaletteEntries.get(),
        storedGenerations: this.#storedGenerations.get(),
        search: this.#search.get(),
        artboardRunStates: this.#artboardRunStates.get(),
        artboardValidations: this.artboardValidations.get(),
        artboardAdvisories: this.artboardAdvisories.get(),
        serverValidation: this.#serverValidation.get(),
        remixBusy: this.#remixBusy.get(),
        normalizingArtboardId: this.#normalizingArtboardId.get(),
        magicBusy: this.#magicBusy.get(),
        seedMergeBusy: this.#seedMergeBusy.get(),
        typographySyncStatus: this.#typographySyncStatus.get(),
        clipboardArtboardCount: this.#clipboardArtboards.get().length,
        canUndo: undoStack.length > 0,
        canRedo: redoStack.length > 0,
        undoLabel: undoStack.length > 0 ? (undoStack[undoStack.length - 1]?.label ?? null) : null,
        redoLabel: redoStack.length > 0 ? (redoStack[redoStack.length - 1]?.label ?? null) : null,
        formRevision: this.#formRevision.get(),
        announcement: this.#announcement.get(),
      });
    });
  }

  announce(message: string): void {
    this.#announcement.set(message);
  }

  #pushHistory(label: string): void {
    if (this.#inTransaction) return;
    const selRef = this.#selectedElementRef.get();
    const entry: BoardHistoryEntry = {
      label,
      canvas: structuredClone(this.activeCanvas.get()),
      selectedArtboardIds: [...this.#selectedArtboardIds.get()],
      selectedElementRef: selRef ? { ...selRef } : null,
    };
    const next = [...this.#undoStack.get(), entry].slice(-MAX_HISTORY);
    this.#undoStack.set(next);
    this.#redoStack.set([]);
  }

  beginTransaction(label: string): void {
    if (this.#inTransaction) return;
    this.#pushHistory(label);
    this.#inTransaction = true;
  }

  endTransaction(): void {
    this.#inTransaction = false;
  }

  undo(): void {
    const stack = this.#undoStack.get();
    const prev = stack[stack.length - 1];
    if (!prev) return;
    const selRef = this.#selectedElementRef.get();
    const currentEntry: BoardHistoryEntry = {
      label: prev.label,
      canvas: structuredClone(this.activeCanvas.get()),
      selectedArtboardIds: [...this.#selectedArtboardIds.get()],
      selectedElementRef: selRef ? { ...selRef } : null,
    };
    this.#undoStack.set(stack.slice(0, -1));
    this.#redoStack.set([...this.#redoStack.get(), currentEntry].slice(-MAX_HISTORY));
    this.#replaceActiveCanvasDocument(prev.canvas);
    this.#selectedArtboardIds.set(prev.selectedArtboardIds);
    this.#selectedElementRef.set(prev.selectedElementRef);
    this.#formRevision.set(this.#formRevision.get() + 1);
    this.announce(`Undid: ${prev.label}`);
  }

  redo(): void {
    const stack = this.#redoStack.get();
    const next = stack[stack.length - 1];
    if (!next) return;
    const selRef = this.#selectedElementRef.get();
    const currentEntry: BoardHistoryEntry = {
      label: next.label,
      canvas: structuredClone(this.activeCanvas.get()),
      selectedArtboardIds: [...this.#selectedArtboardIds.get()],
      selectedElementRef: selRef ? { ...selRef } : null,
    };
    this.#redoStack.set(stack.slice(0, -1));
    this.#undoStack.set([...this.#undoStack.get(), currentEntry].slice(-MAX_HISTORY));
    this.#replaceActiveCanvasDocument(next.canvas);
    this.#selectedArtboardIds.set(next.selectedArtboardIds);
    this.#selectedElementRef.set(next.selectedElementRef);
    this.#formRevision.set(this.#formRevision.get() + 1);
    this.announce(`Redid: ${next.label}`);
  }

  #replaceActiveCanvasDocument(nextDoc: MultiBoardCanvasDocument): void {
    const all = this.#canvases.get();
    const exists = all.some((c) => c.id === nextDoc.id);
    const updated = exists
      ? all.map((c) => (c.id === nextDoc.id ? nextDoc : c))
      : [nextDoc, ...all];
    this.#canvases.set(updated);
    this.#activeCanvasId.set(nextDoc.id);
  }

  #mutateActiveCanvas(
    label: string,
    updater: (doc: MultiBoardCanvasDocument) => MultiBoardCanvasDocument,
    options: { readonly recordHistory?: boolean; readonly bumpRevision?: boolean } = {},
  ): MultiBoardCanvasDocument {
    if (options.recordHistory !== false) {
      this.#pushHistory(label);
    }
    const current = this.activeCanvas.get();
    const next = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    this.#replaceActiveCanvasDocument(next);
    if (options.bumpRevision) {
      this.#formRevision.set(this.#formRevision.get() + 1);
    }
    return next;
  }

  hydrateFromStorage(params: {
    readonly canvases: readonly MultiBoardCanvasDocument[];
    readonly activeCanvasId?: string | null;
    readonly initialArtboardId?: string | null;
    readonly paletteItems: readonly SharedPaletteItem[];
    readonly generations: readonly StoredGenerationRecord[];
    readonly uiPrefs?: BoardsUiPreferences;
  }): void {
    if (params.uiPrefs) {
      this.#uiPrefs.set(params.uiPrefs);
    }
    this.#savedPaletteItems.set(params.paletteItems);
    this.#storedGenerations.set(params.generations);

    if (params.canvases.length > 0) {
      const genById = new Map(params.generations.map((g) => [g.id, g]));
      const latestGenByArtboardId = new Map<string, StoredGenerationRecord>();
      for (const g of params.generations) {
        const abId = g.provenance?.artboardId;
        if (abId && !latestGenByArtboardId.has(abId)) {
          latestGenByArtboardId.set(abId, g);
        }
      }
      const hydratedCanvases = params.canvases.map((canvas) => {
        let changed = false;
        const nextArtboards = canvas.artboards.map((ab) => {
          if (ab.latestImageUrl) return ab;
          const match =
            (ab.latestGenerationId ? genById.get(ab.latestGenerationId) : undefined) ??
            latestGenByArtboardId.get(ab.id);
          const url = match?.imageDataUrl || match?.introspection.imageUrl || null;
          if (!url) return ab;
          changed = true;
          return {
            ...ab,
            latestImageUrl: url,
            latestGenerationId: ab.latestGenerationId ?? match?.id ?? null,
          };
        });
        return changed ? { ...canvas, artboards: nextArtboards } : canvas;
      });
      this.#canvases.set(hydratedCanvases);
      const targetCanvas =
        (params.activeCanvasId
          ? hydratedCanvases.find((c) => c.id === params.activeCanvasId)
          : undefined) ?? hydratedCanvases[0];
      if (!targetCanvas) return;
      this.#activeCanvasId.set(targetCanvas.id);
      const targetArtboard =
        (params.initialArtboardId
          ? targetCanvas.artboards.find((a) => a.id === params.initialArtboardId)
          : undefined) ?? targetCanvas.artboards[0];
      this.#selectedArtboardIds.set(targetArtboard ? [targetArtboard.id] : []);
      this.#selectedElementRef.set(null);

      const ledgers: Record<string, PromptMutationLedger> = {};
      for (const ab of targetCanvas.artboards) {
        ledgers[ab.id] = createLedgerFromDraft(ab.draft);
      }
      this.#ledgersByArtboardId.set(ledgers);
      this.#formRevision.set(this.#formRevision.get() + 1);
    }
  }

  setSavedPaletteItems(items: readonly SharedPaletteItem[]): void {
    this.#savedPaletteItems.set(items);
  }

  setStoredGenerations(records: readonly StoredGenerationRecord[]): void {
    this.#storedGenerations.set(records);
  }

  /**
   * Merges board documents written by another surface (Form/Canvas board-prompt sync-back or
   * "Open in new board" from `/elements`). Returns the IDs of artboards that changed.
   */
  applyExternalCanvasUpdates(stored: readonly MultiBoardCanvasDocument[]): readonly string[] {
    const result = mergeExternalBoardCanvases(this.#canvases.get(), stored);
    if (!result.changed) return [];
    this.#canvases.set(result.canvases);
    const activeId = this.#activeCanvasId.get();
    const active = result.canvases.find((c) => c.id === activeId);
    if (active && result.patchedArtboardIds.length > 0) {
      const ledgers = { ...this.#ledgersByArtboardId.get() };
      for (const ab of active.artboards) {
        if (result.patchedArtboardIds.includes(ab.id)) {
          ledgers[ab.id] = createLedgerFromDraft(ab.draft);
        }
      }
      this.#ledgersByArtboardId.set(ledgers);
      this.#formRevision.set(this.#formRevision.get() + 1);
    }
    return result.patchedArtboardIds;
  }

  setModelsStatus(status: DiffusionBearModelsStatus): void {
    this.#modelsStatus.set(status);
  }

  setOllamaStatus(status: OllamaServiceStatus): void {
    this.#ollamaStatus.set(status);
  }

  setActiveTool(tool: BoardToolMode): void {
    this.#activeTool.set(tool);
  }

  setInspectorTab(tab: BoardInspectorTabId): void {
    this.#inspectorTab.set(tab);
    if (this.#uiPrefs.get().inspectorCollapsed) {
      this.updateUiPrefs({ inspectorCollapsed: false });
    }
  }

  updateUiPrefs(patch: Partial<BoardsUiPreferences>): BoardsUiPreferences {
    const next: BoardsUiPreferences = Object.freeze({
      ...this.#uiPrefs.get(),
      ...patch,
    });
    this.#uiPrefs.set(next);
    return next;
  }

  setViewport(viewport: {
    readonly zoom: number;
    readonly panX: number;
    readonly panY: number;
  }): void {
    const clampedZoom = Math.max(0.25, Math.min(2.2, Number(viewport.zoom.toFixed(3))));
    saveBoardsViewportZoomHint(clampedZoom);
    this.#mutateActiveCanvas(
      'Pan/zoom board',
      (doc) => ({
        ...doc,
        viewport: {
          zoom: clampedZoom,
          panX: Math.round(viewport.panX),
          panY: Math.round(viewport.panY),
        },
      }),
      { recordHistory: false },
    );
  }

  fitAllArtboards(stageWidth: number, stageHeight: number): void {
    const canvas = this.activeCanvas.get();
    if (canvas.artboards.length === 0) {
      this.setViewport({ zoom: 0.9, panX: 32, panY: 32 });
      return;
    }
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const ab of canvas.artboards) {
      const dims = getArtboardWorldDimensions(ab.draft);
      minX = Math.min(minX, ab.x);
      minY = Math.min(minY, ab.y);
      maxX = Math.max(maxX, ab.x + dims.width);
      maxY = Math.max(maxY, ab.y + dims.totalHeight);
    }
    const contentW = Math.max(200, maxX - minX);
    const contentH = Math.max(200, maxY - minY);
    const pad = 48;
    const zoom = Math.max(
      0.35,
      Math.min(
        1.15,
        Math.min((stageWidth - pad * 2) / contentW, (stageHeight - pad * 2) / contentH),
      ),
    );
    const panX = Math.round((stageWidth - contentW * zoom) / 2 - minX * zoom);
    const panY = Math.round((stageHeight - contentH * zoom) / 2 - minY * zoom);
    this.setViewport({ zoom, panX, panY });
  }

  // ---- Multi-Canvas Lifecycle ----

  createNewCanvas(params: {
    readonly name: string;
    readonly description?: string;
    readonly artboards?: readonly BoardArtboardRecord[];
    readonly seedPresetId?: string;
  }): MultiBoardCanvasDocument {
    const now = new Date().toISOString();
    const id = makeBoardId('canvas');
    const cleanName = params.name.trim() || `Prompt Board ${this.#canvases.get().length + 1}`;
    const artboards: readonly BoardArtboardRecord[] =
      params.artboards !== undefined
        ? params.artboards.map((ab) => ({
            ...structuredClone(ab),
            id: makeBoardId('ab'),
            createdAt: now,
            updatedAt: now,
          }))
        : params.seedPresetId === 'empty'
          ? []
          : [
              createStarterBoardArtboard({
                presetId: params.seedPresetId ?? 'ceramics-studio',
                title: 'Artboard 1',
                x: 80,
                y: 80,
              }),
            ];

    const doc: MultiBoardCanvasDocument = {
      id,
      name: cleanName,
      description: params.description?.trim() ?? '',
      artboards,
      viewport: { zoom: 0.9, panX: 32, panY: 24 },
      createdAt: now,
      updatedAt: now,
    };

    this.#canvases.set([doc, ...this.#canvases.get()]);
    this.#activeCanvasId.set(doc.id);
    this.#selectedArtboardIds.set(artboards[0] ? [artboards[0].id] : []);
    this.#selectedElementRef.set(null);
    this.#undoStack.set([]);
    this.#redoStack.set([]);
    const ledgers: Record<string, PromptMutationLedger> = {};
    for (const ab of artboards) ledgers[ab.id] = createLedgerFromDraft(ab.draft);
    this.#ledgersByArtboardId.set(ledgers);
    this.clearSearch();
    this.#formRevision.set(this.#formRevision.get() + 1);
    this.announce(`Created new canvas "${cleanName}".`);
    return doc;
  }

  switchCanvas(canvasId: string): MultiBoardCanvasDocument | null {
    const target = this.#canvases.get().find((c) => c.id === canvasId);
    if (!target) return null;
    this.#activeCanvasId.set(target.id);
    this.#selectedArtboardIds.set(target.artboards[0] ? [target.artboards[0].id] : []);
    this.#selectedElementRef.set(null);
    this.#undoStack.set([]);
    this.#redoStack.set([]);
    const ledgers: Record<string, PromptMutationLedger> = {};
    for (const ab of target.artboards) ledgers[ab.id] = createLedgerFromDraft(ab.draft);
    this.#ledgersByArtboardId.set(ledgers);
    this.clearSearch();
    this.#formRevision.set(this.#formRevision.get() + 1);
    this.announce(`Switched to canvas "${target.name}".`);
    return target;
  }

  renameActiveCanvas(name: string): void {
    const clean = name.trim();
    if (!clean) return;
    this.#mutateActiveCanvas('Rename canvas', (doc) => ({ ...doc, name: clean }));
  }

  deleteCanvas(canvasId: string): MultiBoardCanvasDocument {
    const remaining = this.#canvases.get().filter((c) => c.id !== canvasId);
    const nextActive = remaining[0] ?? createDefaultMultiBoardCanvas();
    const nextList = remaining.length > 0 ? remaining : [nextActive];
    this.#canvases.set(nextList);
    this.#activeCanvasId.set(nextActive.id);
    this.#selectedArtboardIds.set(nextActive.artboards[0] ? [nextActive.artboards[0].id] : []);
    this.#selectedElementRef.set(null);
    this.#formRevision.set(this.#formRevision.get() + 1);
    this.announce(`Deleted canvas and switched to "${nextActive.name}".`);
    return nextActive;
  }

  copyArtboardsToNewCanvas(
    artboardIds: readonly string[],
    newCanvasName: string,
  ): MultiBoardCanvasDocument {
    const current = this.activeCanvas.get();
    const chosen = current.artboards.filter((a) => artboardIds.includes(a.id));
    const minX = chosen.reduce((acc, a) => Math.min(acc, a.x), Number.POSITIVE_INFINITY);
    const minY = chosen.reduce((acc, a) => Math.min(acc, a.y), Number.POSITIVE_INFINITY);
    const normalized = chosen.map((a) => ({
      ...structuredClone(a),
      x: Number.isFinite(minX) ? a.x - minX + 72 : 72,
      y: Number.isFinite(minY) ? a.y - minY + 72 : 72,
    }));
    return this.createNewCanvas({
      name: newCanvasName.trim() || `${current.name} (Copy)`,
      artboards: normalized,
    });
  }

  // ---- Selection ----

  selectArtboard(artboardId: string, options: { readonly additive?: boolean } = {}): void {
    this.#selectedElementRef.set(null);
    if (options.additive) {
      const current = this.#selectedArtboardIds.get();
      if (current.includes(artboardId)) {
        this.#selectedArtboardIds.set(current.filter((id) => id !== artboardId));
      } else {
        this.#selectedArtboardIds.set([...current, artboardId]);
      }
    } else {
      this.#selectedArtboardIds.set([artboardId]);
    }
    this.#formRevision.set(this.#formRevision.get() + 1);
  }

  selectArtboards(artboardIds: readonly string[]): void {
    this.#selectedElementRef.set(null);
    const unique = Array.from(new Set(artboardIds));
    this.#selectedArtboardIds.set(unique);
    this.#formRevision.set(this.#formRevision.get() + 1);
  }

  selectAllArtboards(): void {
    const ids = this.activeCanvas.get().artboards.map((a) => a.id);
    this.selectArtboards(ids);
    this.announce(`Selected all ${ids.length} artboards.`);
  }

  clearSelection(): void {
    this.#selectedArtboardIds.set([]);
    this.#selectedElementRef.set(null);
  }

  selectElement(artboardId: string, elementId: string): void {
    this.#selectedArtboardIds.set([artboardId]);
    this.#selectedElementRef.set({ artboardId, elementId });
    this.#inspectorTab.set('design');
    this.#formRevision.set(this.#formRevision.get() + 1);
  }

  // ---- Artboard CRUD & Layout ----

  #computeNextArtboardSpot(): { readonly x: number; readonly y: number } {
    const artboards = this.activeCanvas.get().artboards;
    const first = artboards[0];
    if (!first) return { x: 72, y: 72 };
    let maxRight = 0;
    let baseY = first.y;
    for (const ab of artboards) {
      const dims = getArtboardWorldDimensions(ab.draft);
      if (ab.x + dims.width > maxRight) {
        maxRight = ab.x + dims.width;
        baseY = ab.y;
      }
    }
    return { x: maxRight + 48, y: baseY };
  }

  addArtboard(
    params: {
      readonly presetId?: string;
      readonly title?: string;
      readonly draft?: IdeogramFormDraft;
      readonly x?: number;
      readonly y?: number;
      readonly tags?: readonly string[];
      readonly remixedFromArtboardId?: string;
      readonly latestImageUrl?: string | null;
    } = {},
  ): BoardArtboardRecord {
    const spot =
      params.x !== undefined && params.y !== undefined
        ? { x: params.x, y: params.y }
        : this.#computeNextArtboardSpot();
    const baseRecord = createStarterBoardArtboard({
      presetId: params.presetId,
      title: params.title ?? `Artboard ${this.activeCanvas.get().artboards.length + 1}`,
      draft: params.draft,
      x: spot.x,
      y: spot.y,
      tags: params.tags,
      remixedFromArtboardId: params.remixedFromArtboardId,
    });
    const record: BoardArtboardRecord = params.latestImageUrl
      ? { ...baseRecord, latestImageUrl: params.latestImageUrl }
      : baseRecord;
    this.#mutateActiveCanvas(
      `Add artboard "${record.title}"`,
      (doc) => ({
        ...doc,
        artboards: [...doc.artboards, record],
      }),
      { bumpRevision: true },
    );
    this.#ledgersByArtboardId.set({
      ...this.#ledgersByArtboardId.get(),
      [record.id]: createLedgerFromDraft(record.draft),
    });
    this.#selectedArtboardIds.set([record.id]);
    this.#selectedElementRef.set(null);
    this.announce(`Added artboard "${record.title}".`);
    return record;
  }

  duplicateArtboards(ids: readonly string[]): readonly BoardArtboardRecord[] {
    const current = this.activeCanvas.get();
    const targets = current.artboards.filter((a) => ids.includes(a.id));
    if (targets.length === 0) return [];
    const now = new Date().toISOString();
    const clones: BoardArtboardRecord[] = targets.map((ab) => ({
      ...structuredClone(ab),
      id: makeBoardId('ab'),
      title: `${ab.title} Copy`,
      x: ab.x + 44,
      y: ab.y + 44,
      createdAt: now,
      updatedAt: now,
    }));
    this.#mutateActiveCanvas(
      clones.length === 1
        ? `Duplicate "${targets[0]?.title ?? 'artboard'}"`
        : `Duplicate ${clones.length} artboards`,
      (doc) => ({
        ...doc,
        artboards: [...doc.artboards, ...clones],
      }),
      { bumpRevision: true },
    );
    const nextLedgers = { ...this.#ledgersByArtboardId.get() };
    for (const c of clones) nextLedgers[c.id] = createLedgerFromDraft(c.draft);
    this.#ledgersByArtboardId.set(nextLedgers);
    this.#selectedArtboardIds.set(clones.map((c) => c.id));
    this.#selectedElementRef.set(null);
    this.announce(`Duplicated ${clones.length} artboard${clones.length === 1 ? '' : 's'}.`);
    return clones;
  }

  removeArtboards(ids: readonly string[]): void {
    const idSet = new Set(ids);
    const current = this.activeCanvas.get();
    const removingCount = current.artboards.filter((a) => idSet.has(a.id)).length;
    if (removingCount === 0) return;
    const nextDoc = this.#mutateActiveCanvas(
      removingCount === 1 ? 'Delete artboard' : `Delete ${removingCount} artboards`,
      (doc) => ({
        ...doc,
        artboards: doc.artboards.filter((a) => !idSet.has(a.id)),
      }),
      { bumpRevision: true },
    );
    this.#selectedArtboardIds.set(nextDoc.artboards[0] ? [nextDoc.artboards[0].id] : []);
    this.#selectedElementRef.set(null);
    this.announce(`Removed ${removingCount} artboard${removingCount === 1 ? '' : 's'}.`);
  }

  copyArtboardsToClipboard(ids: readonly string[]): number {
    const selected = this.activeCanvas.get().artboards.filter((a) => ids.includes(a.id));
    if (selected.length === 0) return 0;
    this.#clipboardArtboards.set(selected.map((a) => structuredClone(a)));
    this.announce(
      `Copied ${selected.length} artboard${selected.length === 1 ? '' : 's'} to clipboard.`,
    );
    return selected.length;
  }

  pasteArtboardsFromClipboard(): readonly BoardArtboardRecord[] {
    const clip = this.#clipboardArtboards.get();
    if (clip.length === 0) return [];
    const now = new Date().toISOString();
    const spot = this.#computeNextArtboardSpot();
    const minX = clip.reduce((m, a) => Math.min(m, a.x), Number.POSITIVE_INFINITY);
    const minY = clip.reduce((m, a) => Math.min(m, a.y), Number.POSITIVE_INFINITY);
    const pasted = clip.map((ab) => ({
      ...structuredClone(ab),
      id: makeBoardId('ab'),
      title: `${ab.title} (Pasted)`,
      x: Math.round(spot.x + (ab.x - minX)),
      y: Math.round(spot.y + (ab.y - minY)),
      createdAt: now,
      updatedAt: now,
    }));
    this.#mutateActiveCanvas(
      `Paste ${pasted.length} artboard${pasted.length === 1 ? '' : 's'}`,
      (doc) => ({
        ...doc,
        artboards: [...doc.artboards, ...pasted],
      }),
      { bumpRevision: true },
    );
    const nextLedgers = { ...this.#ledgersByArtboardId.get() };
    for (const ab of pasted) nextLedgers[ab.id] = createLedgerFromDraft(ab.draft);
    this.#ledgersByArtboardId.set(nextLedgers);
    this.#selectedArtboardIds.set(pasted.map((p) => p.id));
    this.#selectedElementRef.set(null);
    this.announce(`Pasted ${pasted.length} artboard${pasted.length === 1 ? '' : 's'}.`);
    return pasted;
  }

  moveArtboards(
    positionsById: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
  ): void {
    this.#mutateActiveCanvas(
      'Move artboards',
      (doc) => ({
        ...doc,
        artboards: doc.artboards.map((ab) => {
          const pos = positionsById[ab.id];
          if (!pos) return ab;
          return { ...ab, x: Math.round(pos.x), y: Math.round(pos.y) };
        }),
      }),
      { recordHistory: !this.#inTransaction },
    );
  }

  alignSelectedArtboards(mode: BoardAlignMode): void {
    const selectedIds = new Set(this.#selectedArtboardIds.get());
    const targets = this.activeCanvas.get().artboards.filter((a) => selectedIds.has(a.id));
    if (targets.length < 2) return;

    const boxes = targets.map((ab) => {
      const dims = getArtboardWorldDimensions(ab.draft);
      return {
        id: ab.id,
        x: ab.x,
        y: ab.y,
        w: dims.width,
        h: dims.totalHeight,
      };
    });

    const minX = Math.min(...boxes.map((b) => b.x));
    const maxRight = Math.max(...boxes.map((b) => b.x + b.w));
    const centerX = (minX + maxRight) / 2;
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxBottom = Math.max(...boxes.map((b) => b.y + b.h));
    const middleY = (minY + maxBottom) / 2;

    const nextPos: Record<string, { readonly x: number; readonly y: number }> = {};
    for (const b of boxes) {
      let x = b.x;
      let y = b.y;
      if (mode === 'left') x = minX;
      else if (mode === 'center-h') x = centerX - b.w / 2;
      else if (mode === 'right') x = maxRight - b.w;
      else if (mode === 'top') y = minY;
      else if (mode === 'middle-v') y = middleY - b.h / 2;
      else if (mode === 'bottom') y = maxBottom - b.h;
      nextPos[b.id] = { x: Math.round(x), y: Math.round(y) };
    }

    this.#mutateActiveCanvas(`Align artboards (${mode})`, (doc) => ({
      ...doc,
      artboards: doc.artboards.map((ab) => {
        const pos = nextPos[ab.id];
        return pos ? { ...ab, x: pos.x, y: pos.y } : ab;
      }),
    }));
    this.announce(`Aligned ${targets.length} artboards (${mode}).`);
  }

  distributeSelectedArtboards(mode: BoardDistributeMode): void {
    const selectedIds = new Set(this.#selectedArtboardIds.get());
    const targets = this.activeCanvas.get().artboards.filter((a) => selectedIds.has(a.id));
    if (targets.length < 2) return;

    const gap = 48;
    const nextPos: Record<string, { readonly x: number; readonly y: number }> = {};

    if (mode === 'horizontal') {
      const sorted = [...targets].sort((a, b) => a.x - b.x || a.y - b.y);
      const lead = sorted[0];
      if (!lead) return;
      let cursorX = lead.x;
      const baseY = lead.y;
      for (const ab of sorted) {
        const dims = getArtboardWorldDimensions(ab.draft);
        nextPos[ab.id] = { x: Math.round(cursorX), y: Math.round(baseY) };
        cursorX += dims.width + gap;
      }
    } else if (mode === 'vertical') {
      const sorted = [...targets].sort((a, b) => a.y - b.y || a.x - b.x);
      const lead = sorted[0];
      if (!lead) return;
      const baseX = lead.x;
      let cursorY = lead.y;
      for (const ab of sorted) {
        const dims = getArtboardWorldDimensions(ab.draft);
        nextPos[ab.id] = { x: Math.round(baseX), y: Math.round(cursorY) };
        cursorY += dims.totalHeight + gap;
      }
    } else {
      // Tidy grid
      const cols = Math.max(2, Math.ceil(Math.sqrt(targets.length)));
      const sorted = [...targets].sort((a, b) => a.y - b.y || a.x - b.x);
      const originX = Math.min(...sorted.map((a) => a.x));
      const originY = Math.min(...sorted.map((a) => a.y));
      const maxColW = Math.max(...sorted.map((a) => getArtboardWorldDimensions(a.draft).width));
      const maxRowH = Math.max(
        ...sorted.map((a) => getArtboardWorldDimensions(a.draft).totalHeight),
      );
      sorted.forEach((ab, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        nextPos[ab.id] = {
          x: Math.round(originX + col * (maxColW + gap)),
          y: Math.round(originY + row * (maxRowH + gap)),
        };
      });
    }

    this.#mutateActiveCanvas(`Distribute artboards (${mode})`, (doc) => ({
      ...doc,
      artboards: doc.artboards.map((ab) => {
        const pos = nextPos[ab.id];
        return pos ? { ...ab, x: pos.x, y: pos.y } : ab;
      }),
    }));
    this.announce(`Distributed ${targets.length} artboards (${mode}).`);
  }

  renameArtboard(artboardId: string, title: string): void {
    const clean = title.trim();
    if (!clean) return;
    this.#mutateActiveCanvas(`Rename artboard to "${clean}"`, (doc) => ({
      ...doc,
      artboards: doc.artboards.map((ab) => (ab.id === artboardId ? { ...ab, title: clean } : ab)),
    }));
  }

  // ---- Artboard Draft & Element Mutations ----

  updateArtboardDraft(
    artboardId: string,
    label: string,
    updater: (draft: IdeogramFormDraft) => IdeogramFormDraft,
    options: { readonly bumpRevision?: boolean; readonly resetLedger?: boolean } = {},
  ): void {
    let nextDraft: IdeogramFormDraft | null = null;
    this.#mutateActiveCanvas(
      label,
      (doc) => ({
        ...doc,
        artboards: doc.artboards.map((ab) => {
          if (ab.id !== artboardId) return ab;
          nextDraft = updater(ab.draft);
          return {
            ...ab,
            draft: nextDraft,
            updatedAt: new Date().toISOString(),
          };
        }),
      }),
      { bumpRevision: options.bumpRevision },
    );
    if (options.resetLedger && nextDraft) {
      this.#ledgersByArtboardId.set({
        ...this.#ledgersByArtboardId.get(),
        [artboardId]: createLedgerFromDraft(nextDraft),
      });
    }
  }

  addElementToArtboard(
    artboardId: string,
    type: IdeogramElementType,
    seed?: Partial<ElementFormDraft>,
  ): ElementFormDraft | null {
    const newId = makeBoardId('el');
    const created: ElementFormDraft = {
      id: newId,
      type,
      bboxEnabled: seed?.bboxEnabled ?? true,
      yMin: seed?.yMin ?? (type === 'text' ? '100' : '220'),
      xMin: seed?.xMin ?? (type === 'text' ? '120' : '260'),
      yMax: seed?.yMax ?? (type === 'text' ? '260' : '780'),
      xMax: seed?.xMax ?? (type === 'text' ? '880' : '740'),
      text: seed?.text ?? (type === 'text' ? 'HEADLINE' : ''),
      desc:
        seed?.desc ??
        (type === 'text'
          ? 'Bold geometric sans-serif display typography integrated cleanly into the layout.'
          : 'Distinct foreground subject with crisp lighting and material detail.'),
      colorPalette: seed?.colorPalette ? [...seed.colorPalette] : [],
      typography: seed?.typography ? { ...seed.typography } : undefined,
      sourcePaletteItemId: seed?.sourcePaletteItemId,
    };

    this.updateArtboardDraft(
      artboardId,
      `Add ${type === 'text' ? 'text' : 'object'} element`,
      (draft) => ({
        ...draft,
        caption: {
          ...draft.caption,
          elements: [...draft.caption.elements, created],
        },
      }),
      { bumpRevision: true },
    );
    this.selectElement(artboardId, created.id);
    return created;
  }

  updateElementInArtboard(
    artboardId: string,
    elementId: string,
    patch: Partial<ElementFormDraft>,
    options: { readonly bumpRevision?: boolean } = {},
  ): void {
    this.updateArtboardDraft(
      artboardId,
      'Edit element',
      (draft) => ({
        ...draft,
        caption: {
          ...draft.caption,
          elements: draft.caption.elements.map((el) =>
            el.id === elementId ? { ...el, ...patch } : el,
          ),
        },
      }),
      { bumpRevision: options.bumpRevision },
    );
  }

  updateElementBBox(artboardId: string, elementId: string, bbox: IdeogramBBox): void {
    this.updateElementInArtboard(artboardId, elementId, {
      bboxEnabled: true,
      yMin: String(Math.round(bbox[0])),
      xMin: String(Math.round(bbox[1])),
      yMax: String(Math.round(bbox[2])),
      xMax: String(Math.round(bbox[3])),
    });
  }

  updateElementTypography(
    artboardId: string,
    elementId: string,
    patch: Partial<ElementTypographyStyle>,
    syncBBox = true,
  ): void {
    const ab = this.activeCanvas.get().artboards.find((a) => a.id === artboardId);
    const el = ab?.draft.caption.elements.find((e) => e.id === elementId);
    if (el?.type !== 'text') return;
    const prevStyle = resolveElementTypography(el);
    const nextStyle = { ...prevStyle, ...patch };
    const elementPatch: Partial<ElementFormDraft> = { typography: nextStyle };
    if (syncBBox && el.bboxEnabled) {
      const nextBBox = computeTypographyBBoxUpdate(el, prevStyle, nextStyle);
      if (nextBBox) Object.assign(elementPatch, nextBBox);
    }
    this.updateElementInArtboard(artboardId, elementId, elementPatch);
  }

  removeElementFromArtboard(artboardId: string, elementId: string): void {
    const ab = this.activeCanvas.get().artboards.find((a) => a.id === artboardId);
    if (!ab) return;
    const idx = ab.draft.caption.elements.findIndex((e) => e.id === elementId);
    const removed = idx >= 0 ? ab.draft.caption.elements[idx] : undefined;
    if (!removed) return;
    const currentLedgers = this.#ledgersByArtboardId.get();
    const baseLedger = currentLedgers[artboardId] ?? createLedgerFromDraft(ab.draft);
    const removedRec = buildRemovedElementRecord(removed, idx);
    this.#ledgersByArtboardId.set({
      ...currentLedgers,
      [artboardId]: {
        ...baseLedger,
        removedElements: [...baseLedger.removedElements, removedRec],
      },
    });
    this.updateArtboardDraft(
      artboardId,
      'Remove element',
      (draft) => ({
        ...draft,
        caption: {
          ...draft.caption,
          elements: draft.caption.elements.filter((e) => e.id !== elementId),
        },
      }),
      { bumpRevision: true },
    );
    const sel = this.#selectedElementRef.get();
    if (sel?.artboardId === artboardId && sel.elementId === elementId) {
      this.#selectedElementRef.set(null);
    }
  }

  copyElementToArtboards(
    sourceArtboardId: string,
    elementId: string,
    targetArtboardIds: readonly string[],
  ): number {
    const canvas = this.activeCanvas.get();
    const sourceAb = canvas.artboards.find((a) => a.id === sourceArtboardId);
    const sourceEl = sourceAb?.draft.caption.elements.find((e) => e.id === elementId);
    if (!sourceEl) return 0;

    const validTargets = targetArtboardIds.filter(
      (id) => id !== sourceArtboardId && canvas.artboards.some((a) => a.id === id),
    );
    if (validTargets.length === 0) return 0;

    this.#mutateActiveCanvas(
      `Copy element to ${validTargets.length} artboard${validTargets.length === 1 ? '' : 's'}`,
      (doc) => ({
        ...doc,
        artboards: doc.artboards.map((ab) => {
          if (!validTargets.includes(ab.id)) return ab;
          const cloned: ElementFormDraft = {
            ...structuredClone(sourceEl),
            id: makeBoardId('el'),
          };
          return {
            ...ab,
            draft: {
              ...ab.draft,
              caption: {
                ...ab.draft.caption,
                elements: [...ab.draft.caption.elements, cloned],
              },
            },
            updatedAt: new Date().toISOString(),
          };
        }),
      }),
      { bumpRevision: true },
    );
    this.announce(
      `Copied element to ${validTargets.length} artboard${validTargets.length === 1 ? '' : 's'}.`,
    );
    return validTargets.length;
  }

  // ---- Shared Asset Palette Application & Provenance ----

  applyPaletteItemToArtboards(
    item: SharedPaletteItem,
    targetArtboardIds: readonly string[],
  ): number {
    const detGate = canApplySeedKind(item.kind, 'deterministic', this.#ollamaStatus.get());
    if (!detGate.allowed) {
      this.announce(detGate.reason ?? 'This asset kind requires LLM merge.');
      return 0;
    }

    const canvas = this.activeCanvas.get();
    const validTargets = targetArtboardIds.filter((id) =>
      canvas.artboards.some((a) => a.id === id),
    );
    if (validTargets.length === 0) return 0;

    const payload = extractSeedMergePayload(item);
    const nowIso = new Date().toISOString();

    this.#mutateActiveCanvas(
      `Apply "${item.name}" to ${validTargets.length} artboard${validTargets.length === 1 ? '' : 's'}`,
      (doc) => ({
        ...doc,
        artboards: doc.artboards.map((ab) => {
          if (!validTargets.includes(ab.id)) return ab;
          let nextDraft = ab.draft;
          let createdElementId: string | undefined;

          switch (item.kind) {
            case 'element': {
              const cloned: ElementFormDraft = {
                ...structuredClone(item.element),
                id: makeBoardId('el'),
                sourcePaletteItemId: item.id,
              };
              createdElementId = cloned.id;
              nextDraft = {
                ...ab.draft,
                caption: {
                  ...ab.draft.caption,
                  elements: [...ab.draft.caption.elements, cloned],
                },
              };
              break;
            }
            case 'character':
            case 'costume': {
              const existingCount = ab.draft.caption.elements.length;
              const offset = Math.min(200, existingCount * 40);
              const cloned: ElementFormDraft = {
                ...structuredClone(item.element),
                id: makeBoardId('el'),
                type: 'obj',
                bboxEnabled: true,
                yMin: item.element.yMin || String(120 + offset),
                xMin: item.element.xMin || String(180 + offset),
                yMax: item.element.yMax || String(780 + Math.min(offset, 120)),
                xMax: item.element.xMax || String(680 + Math.min(offset, 180)),
                desc: item.element.desc || item.descriptor,
                colorPalette: [...item.element.colorPalette],
                sourcePaletteItemId: item.id,
              };
              createdElementId = cloned.id;
              nextDraft = {
                ...ab.draft,
                caption: {
                  ...ab.draft.caption,
                  elements: [...ab.draft.caption.elements, cloned],
                },
              };
              break;
            }
            case 'color-palette':
              nextDraft = {
                ...ab.draft,
                caption: {
                  ...ab.draft.caption,
                  styleEnabled: true,
                  colorPalette: item.colors.slice(0, 16),
                },
              };
              break;
            case 'style':
              nextDraft = {
                ...ab.draft,
                caption: {
                  ...ab.draft.caption,
                  styleEnabled: true,
                  styleBranch: item.styleBranch,
                  aesthetics: item.aesthetics,
                  lighting: item.lighting,
                  photo: item.photo,
                  medium: item.medium,
                  artStyle: item.artStyle,
                  colorPalette:
                    item.colorPalette.length > 0
                      ? item.colorPalette.slice(0, 16)
                      : ab.draft.caption.colorPalette,
                },
              };
              break;
            case 'background':
              nextDraft = {
                ...ab.draft,
                caption: {
                  ...ab.draft.caption,
                  background: item.background,
                },
              };
              break;
            case 'location':
            case 'composition':
            case 'time_of_day':
            case 'season':
              return ab;
          }

          const ledgerEntry: AppliedSeedLedgerEntry = {
            seedId: item.id,
            kind: item.kind,
            mode:
              item.kind === 'element' || item.kind === 'character' || item.kind === 'costume'
                ? 'element'
                : 'modifier',
            ...(createdElementId ? { targetElementId: createdElementId } : {}),
            appliedName: payload.name,
            appliedDescriptor: payload.descriptor,
            ...(payload.colorPalette ? { appliedPalette: payload.colorPalette } : {}),
            appliedUpdatedAt: nowIso,
            syncState: 'synced',
          };
          const { appliedSeeds, paletteItemIds } = upsertAppliedSeedLedger(
            ab.appliedSeeds,
            ab.paletteItemIds,
            ledgerEntry,
          );

          return {
            ...ab,
            draft: {
              ...nextDraft,
              caption: {
                ...nextDraft.caption,
                paletteItemIds,
              },
            },
            paletteItemIds,
            appliedSeeds,
            updatedAt: nowIso,
          };
        }),
      }),
      { bumpRevision: true },
    );

    this.announce(
      `Applied "${item.name}" to ${validTargets.length} artboard${validTargets.length === 1 ? '' : 's'}.`,
    );
    return validTargets.length;
  }

  /**
   * Commits an accepted LLM seed-merge patch and its `appliedSeeds` ledger entry
   * as a single coalesced undo entry on `artboardId`.
   */
  applySeedMergeResultToArtboard(
    artboardId: string,
    mergedDraft: IdeogramFormDraft,
    ledgerEntry: AppliedSeedLedgerEntry,
  ): boolean {
    const canvas = this.activeCanvas.get();
    if (!canvas.artboards.some((a) => a.id === artboardId)) return false;
    const nowIso = new Date().toISOString();

    this.#mutateActiveCanvas(
      `Merge "${ledgerEntry.appliedName}" (${ledgerEntry.kind})`,
      (doc) => ({
        ...doc,
        artboards: doc.artboards.map((ab) => {
          if (ab.id !== artboardId) return ab;
          const { appliedSeeds, paletteItemIds } = upsertAppliedSeedLedger(
            ab.appliedSeeds,
            ab.paletteItemIds,
            { ...ledgerEntry, appliedUpdatedAt: nowIso, syncState: 'synced' },
          );
          return {
            ...ab,
            draft: {
              ...structuredClone(mergedDraft),
              caption: {
                ...mergedDraft.caption,
                paletteItemIds,
              },
            },
            paletteItemIds,
            appliedSeeds,
            updatedAt: nowIso,
          };
        }),
      }),
      { bumpRevision: true },
    );
    this.announce(`Merged "${ledgerEntry.appliedName}" into artboard.`);
    return true;
  }

  buildProvenanceForArtboard(artboardId: string): GenerationProvenanceMeta {
    const canvas = this.activeCanvas.get();
    const ab = canvas.artboards.find((a) => a.id === artboardId);
    if (!ab) {
      return {
        surface: 'boards',
        canvasId: canvas.id,
        canvasName: canvas.name,
        paletteItemsUsed: [],
        colorsUsed: [],
        paletteColorsUsed: [],
      };
    }

    const saved = this.#savedPaletteItems.get();
    const live = this.livePaletteEntries.get().map((e) => e.item);
    const catalogById = new Map<string, SharedPaletteItem>();
    for (const item of [...live, ...saved]) catalogById.set(item.id, item);

    const referencedIds = new Set<string>([
      ...ab.paletteItemIds,
      ...(ab.draft.caption.paletteItemIds ?? []),
    ]);
    for (const el of ab.draft.caption.elements) {
      if (el.sourcePaletteItemId) referencedIds.add(el.sourcePaletteItemId);
    }

    const paletteItemsUsed: GenerationPaletteReference[] = [];
    const paletteColorSet = new Set<string>();

    for (const pid of referencedIds) {
      const found = catalogById.get(pid);
      if (!found) continue;
      const itemColors =
        found.kind === 'color-palette'
          ? found.colors
          : found.kind === 'style'
            ? found.colorPalette
            : found.kind === 'element' || found.kind === 'character' || found.kind === 'costume'
              ? found.element.colorPalette
              : found.kind === 'location'
                ? (found.palette ?? [])
                : [];
      for (const c of itemColors) paletteColorSet.add(normalizeHexColor(c));
      paletteItemsUsed.push({
        id: found.id,
        kind: found.kind,
        name: found.name,
        colors: itemColors.length > 0 ? itemColors : undefined,
      });
    }

    const allColors = extractDraftColors(ab.draft);
    return {
      surface: 'boards',
      canvasId: canvas.id,
      canvasName: canvas.name,
      artboardId: ab.id,
      artboardTitle: ab.title,
      paletteItemsUsed,
      colorsUsed: allColors,
      paletteColorsUsed: allColors.filter((hex) => paletteColorSet.has(hex)),
    };
  }

  // ---- Search, Generation & LLM States ----

  setSearchQuery(query: string): void {
    const cur = this.#search.get();
    if (!query.trim()) {
      this.#search.set({
        query: '',
        filterOnly: cur.filterOnly,
        phase: 'idle',
        provider: null,
        model: null,
        resultsByArtboardId: {},
      });
      return;
    }
    this.#search.set({
      ...cur,
      query,
    });
  }

  setSearchFilterOnly(filterOnly: boolean): void {
    this.#search.set({
      ...this.#search.get(),
      filterOnly,
    });
  }

  setSearchSearching(): void {
    this.#search.set({
      ...this.#search.get(),
      phase: 'searching',
    });
  }

  setSearchResults(params: {
    readonly query: string;
    readonly matches: readonly ArtboardSearchMatch[];
    readonly provider: 'ollama-systemone' | 'heuristic-fallback';
    readonly model: string;
  }): void {
    const byId: Record<string, ArtboardSearchMatch> = {};
    for (const m of params.matches) byId[m.artboardId] = m;
    this.#search.set({
      ...this.#search.get(),
      query: params.query,
      phase: 'ready',
      provider: params.provider,
      model: params.model,
      resultsByArtboardId: byId,
    });
  }

  clearSearch(): void {
    this.#search.set({
      query: '',
      filterOnly: false,
      phase: 'idle',
      provider: null,
      model: null,
      resultsByArtboardId: {},
    });
  }

  selectMatchingArtboards(): number {
    const search = this.#search.get();
    const matching = Object.values(search.resultsByArtboardId)
      .filter((r) => r.matched)
      .map((r) => r.artboardId);
    if (matching.length > 0) {
      this.selectArtboards(matching);
      this.announce(
        `Selected ${matching.length} matching artboard${matching.length === 1 ? '' : 's'}.`,
      );
    }
    return matching.length;
  }

  setArtboardRunState(artboardId: string, state: ArtboardRunState): void {
    this.#artboardRunStates.set({
      ...this.#artboardRunStates.get(),
      [artboardId]: state,
    });
  }

  recordArtboardGeneration(
    artboardId: string,
    introspection: IdeogramIntrospectionPackage,
    imageUrl: string,
  ): void {
    this.#mutateActiveCanvas(
      'Record artboard generation',
      (doc) => ({
        ...doc,
        artboards: doc.artboards.map((ab) =>
          ab.id === artboardId
            ? {
                ...ab,
                latestGenerationId: introspection.imageId,
                latestImageUrl: imageUrl,
                latestSeed: introspection.seed,
                updatedAt: new Date().toISOString(),
              }
            : ab,
        ),
      }),
      { recordHistory: false },
    );
  }

  setServerValidationState(state: ServerValidationBackgroundState): void {
    this.#serverValidation.set(state);
  }

  setRemixBusy(busy: boolean): void {
    this.#remixBusy.set(busy);
  }

  setNormalizingArtboardId(artboardId: string | null): void {
    this.#normalizingArtboardId.set(artboardId);
  }

  setMagicBusy(busy: boolean): void {
    this.#magicBusy.set(busy);
  }

  setSeedMergeBusy(busy: boolean): void {
    this.#seedMergeBusy.set(busy);
  }

  setTypographySyncStatus(status: TypographySyncStatus | null): void {
    this.#typographySyncStatus.set(status);
  }

  dismissAdvisory(artboardId: string, advisoryId: string): void {
    const ab = this.activeCanvas.get().artboards.find((a) => a.id === artboardId);
    if (!ab) return;
    const ledgers = this.#ledgersByArtboardId.get();
    const current = ledgers[artboardId] ?? createLedgerFromDraft(ab.draft);
    this.#ledgersByArtboardId.set({
      ...ledgers,
      [artboardId]: {
        ...current,
        dismissedAdvisoryIds: [...current.dismissedAdvisoryIds, advisoryId],
      },
    });
  }

  updateArtboardAbstractMeta(
    artboardId: string,
    label: string,
    updater: (
      prev: NonNullable<BoardArtboardRecord['abstractMeta']>,
    ) => NonNullable<BoardArtboardRecord['abstractMeta']>,
  ): void {
    this.#mutateActiveCanvas(label, (doc) => ({
      ...doc,
      artboards: doc.artboards.map((ab) =>
        ab.id === artboardId
          ? {
              ...ab,
              abstractMeta: updater(ab.abstractMeta ?? {}),
              updatedAt: new Date().toISOString(),
            }
          : ab,
      ),
    }));
  }

  addArtboardsBatch(label: string, newArtboards: readonly BoardArtboardRecord[]): void {
    if (newArtboards.length === 0) return;
    this.#mutateActiveCanvas(label, (doc) => ({
      ...doc,
      artboards: [...doc.artboards, ...newArtboards],
    }));
    this.#selectedArtboardIds.set(newArtboards.map((a) => a.id));
    this.announce(`Created ${newArtboards.length} frame${newArtboards.length === 1 ? '' : 's'}.`);
  }

  packArtboardsIntoGrid(columns = 3, gap = 72): void {
    const canvas = this.activeCanvas.get();
    const targetIds =
      this.#selectedArtboardIds.get().length >= 2 ? new Set(this.#selectedArtboardIds.get()) : null;
    const items = targetIds
      ? canvas.artboards.filter((a) => targetIds.has(a.id))
      : canvas.artboards;
    if (items.length === 0) return;

    const originX = Math.min(...items.map((a) => a.x));
    const originY = Math.min(...items.map((a) => a.y));
    const colWidth = 420 + gap;
    const rowHeight = 520 + gap;

    const posById = new Map<string, { readonly x: number; readonly y: number }>();
    items.forEach((ab, idx) => {
      const col = idx % columns;
      const row = Math.floor(idx / columns);
      posById.set(ab.id, {
        x: Math.round(originX + col * colWidth),
        y: Math.round(originY + row * rowHeight),
      });
    });

    this.#mutateActiveCanvas('Tidy grid', (doc) => ({
      ...doc,
      artboards: doc.artboards.map((ab) => {
        const pos = posById.get(ab.id);
        return pos ? { ...ab, x: pos.x, y: pos.y } : ab;
      }),
    }));
    this.announce('Arranged frames into a tidy grid.');
  }
}
