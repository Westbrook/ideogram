/**
 * Signals-based state store for Canvas Pro (`/canvas-pro`).
 * Wraps the shared `IdeogramFormDraft` + `AbstractFrameMeta` through the lossless
 * `AbstractScene` compiler so Canvas Pro stays 100% interoperable with `/canvas`,
 * `/boards`, `/`, and `/elements` while exposing zero raw API structure to the UI.
 */
import { Signal } from 'signal-polyfill';
import type {
  AspectRatioPreset,
  DiffusionBearModelsStatus,
  IdeogramFormDraft,
  PromptValidationResult,
} from '../schema/ideogram-types.js';
import { compileAndValidateFormDraft } from '../schema/ideogram-validator.js';
import {
  abstractSceneToDraft,
  draftToAbstractScene,
  elementDraftToAbstractIdea,
  lookPresetToSpec,
  zoneToBounds,
} from './abstract-scene-adapter.js';
import type {
  AbstractCraftLevel,
  AbstractFrameMeta,
  AbstractIdeaKind,
  AbstractIdeaRegion,
  AbstractLookPreset,
  AbstractRegionBounds,
  AbstractScene,
  CompositionZoneId,
} from './abstract-scene-model.js';
import { IDEOGRAM_STARTER_PRESETS } from './ideogram-presets.js';
import type {
  AppliedSeedLedgerEntry,
  GenerationPaletteReference,
  SharedPaletteItem,
  StoredGenerationRecord,
  StylePaletteAssetItem,
} from './workspace-storage.js';
import type { OllamaServiceStatus } from '../server/ollama-client.js';
import {
  extractSeedMergePayload,
  projectDraftMergeToAbstractMeta,
  upsertAppliedSeedLedger,
} from './seed-propagation.js';

export interface CanvasProTake {
  readonly id: string;
  readonly imageUrl: string;
  readonly label: string;
  readonly seed: number | null;
  readonly createdAt: string;
  readonly record?: StoredGenerationRecord;
}

export interface IdeogramCanvasProBootstrap {
  readonly modelsStatus?: DiffusionBearModelsStatus;
  readonly ollamaStatus?: OllamaServiceStatus;
  readonly initialGenerationId?: string;
  readonly initialCanvasId?: string;
  readonly initialArtboardId?: string;
}

interface HistorySnapshot {
  readonly draft: IdeogramFormDraft;
  readonly meta: AbstractFrameMeta;
  readonly appliedSeeds: readonly AppliedSeedLedgerEntry[];
  readonly label: string;
}

export interface CanvasProSnapshot {
  readonly title: string;
  readonly draft: IdeogramFormDraft;
  readonly meta: AbstractFrameMeta;
  readonly scene: AbstractScene;
  readonly validation: PromptValidationResult;
  readonly selectedIdeaId: string | null;
  readonly selectedIdea: AbstractIdeaRegion | null;
  readonly takes: readonly CanvasProTake[];
  readonly activeTakeIndex: number;
  readonly activeTake: CanvasProTake | null;
  readonly previousTake: CanvasProTake | null;
  readonly zoom: number;
  readonly paletteItems: readonly SharedPaletteItem[];
  readonly appliedSeeds: readonly AppliedSeedLedgerEntry[];
  readonly draftRevision: number;
  readonly busy: boolean;
  readonly seedMergeBusy: boolean;
  readonly errorMessage: string | null;
  readonly announcement: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly modelsStatus: DiffusionBearModelsStatus;
  readonly ollamaStatus: OllamaServiceStatus;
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
  hasNormalizeModel: false,
  hasSystemOneModel: false,
  installedModels: [],
});

function makeIdeaId(): string {
  return `idea_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export class IdeogramCanvasProStore {
  readonly #title = new Signal.State<string>('Untitled Composition');
  readonly #draft: Signal.State<IdeogramFormDraft>;
  readonly #meta = new Signal.State<AbstractFrameMeta>({});
  readonly #appliedSeeds = new Signal.State<readonly AppliedSeedLedgerEntry[]>([]);
  readonly #draftRevision = new Signal.State<number>(1);
  readonly #selectedIdeaId = new Signal.State<string | null>(null);
  readonly #takes = new Signal.State<readonly CanvasProTake[]>([]);
  readonly #activeTakeIndex = new Signal.State<number>(0);
  readonly #zoom = new Signal.State<number>(1);
  readonly #paletteItems = new Signal.State<readonly SharedPaletteItem[]>([]);
  readonly #busy = new Signal.State<boolean>(false);
  readonly #seedMergeBusy = new Signal.State<boolean>(false);
  readonly #errorMessage = new Signal.State<string | null>(null);
  readonly #announcement = new Signal.State<string>('');
  readonly #modelsStatus: Signal.State<DiffusionBearModelsStatus>;
  readonly #ollamaStatus: Signal.State<OllamaServiceStatus>;
  readonly #undoStack = new Signal.State<readonly HistorySnapshot[]>([]);
  readonly #redoStack = new Signal.State<readonly HistorySnapshot[]>([]);

  readonly scene: Signal.Computed<AbstractScene>;
  readonly validation: Signal.Computed<PromptValidationResult>;
  readonly snapshot: Signal.Computed<CanvasProSnapshot>;

  constructor(bootstrap?: IdeogramCanvasProBootstrap) {
    const starter = IDEOGRAM_STARTER_PRESETS[0]!;
    this.#title.set(starter.label);
    this.#draft = new Signal.State<IdeogramFormDraft>(starter.createDraft());
    this.#modelsStatus = new Signal.State<DiffusionBearModelsStatus>(
      bootstrap?.modelsStatus ?? DEFAULT_MODELS_STATUS,
    );
    this.#ollamaStatus = new Signal.State<OllamaServiceStatus>(
      bootstrap?.ollamaStatus ?? DEFAULT_OLLAMA_STATUS,
    );

    this.scene = new Signal.Computed(() =>
      draftToAbstractScene(this.#draft.get(), this.#meta.get()),
    );

    this.validation = new Signal.Computed(() => compileAndValidateFormDraft(this.#draft.get()));

    this.snapshot = new Signal.Computed(() => {
      const scene = this.scene.get();
      const selectedIdeaId = this.#selectedIdeaId.get();
      const takes = this.#takes.get();
      const activeTakeIndex = Math.max(0, Math.min(takes.length - 1, this.#activeTakeIndex.get()));
      return {
        title: this.#title.get(),
        draft: this.#draft.get(),
        meta: this.#meta.get(),
        scene,
        validation: this.validation.get(),
        selectedIdeaId,
        selectedIdea: scene.ideas.find((i) => i.id === selectedIdeaId) ?? null,
        takes,
        activeTakeIndex,
        activeTake: takes[activeTakeIndex] ?? null,
        previousTake: takes[activeTakeIndex + 1] ?? takes[activeTakeIndex - 1] ?? null,
        zoom: this.#zoom.get(),
        paletteItems: this.#paletteItems.get(),
        appliedSeeds: this.#appliedSeeds.get(),
        draftRevision: this.#draftRevision.get(),
        busy: this.#busy.get(),
        seedMergeBusy: this.#seedMergeBusy.get(),
        errorMessage: this.#errorMessage.get(),
        announcement: this.#announcement.get(),
        canUndo: this.#undoStack.get().length > 0,
        canRedo: this.#redoStack.get().length > 0,
        modelsStatus: this.#modelsStatus.get(),
        ollamaStatus: this.#ollamaStatus.get(),
      };
    });
  }

  #commitScene(label: string, nextScene: AbstractScene, recordHistory = true): void {
    if (recordHistory) {
      const prev = this.#undoStack.get();
      this.#undoStack.set([
        ...prev.slice(-39),
        {
          draft: this.#draft.get(),
          meta: this.#meta.get(),
          appliedSeeds: this.#appliedSeeds.get(),
          label,
        },
      ]);
      this.#redoStack.set([]);
    }
    this.#draftRevision.set(this.#draftRevision.get() + 1);
    const compiled = abstractSceneToDraft(nextScene, this.#draft.get());
    this.#draft.set(compiled.draft);
    this.#meta.set({
      ...this.#meta.get(),
      lookPresetId: compiled.lookPresetId,
      mutedIdeas: compiled.mutedIdeas,
    });
  }

  hydrateFromDraft(params: {
    readonly title?: string;
    readonly draft: IdeogramFormDraft;
    readonly meta?: AbstractFrameMeta;
    readonly takes?: readonly CanvasProTake[];
  }): void {
    if (params.title) this.#title.set(params.title);
    this.#draft.set(params.draft);
    this.#meta.set(params.meta ?? {});
    if (params.takes) {
      this.#takes.set(params.takes);
      this.#activeTakeIndex.set(0);
    }
    this.#undoStack.set([]);
    this.#redoStack.set([]);
  }

  setTitle(title: string): void {
    this.#title.set(title);
  }

  setPaletteItems(items: readonly SharedPaletteItem[]): void {
    this.#paletteItems.set(items);
  }

  setModelsStatus(status: DiffusionBearModelsStatus): void {
    this.#modelsStatus.set(status);
  }

  setBusy(busy: boolean): void {
    this.#busy.set(busy);
  }

  setError(message: string | null): void {
    this.#errorMessage.set(message);
  }

  announce(message: string): void {
    this.#announcement.set(message);
  }

  setZoom(zoom: number): void {
    this.#zoom.set(Math.max(0.25, Math.min(2.5, Math.round(zoom * 100) / 100)));
  }

  selectIdea(id: string | null): void {
    this.#selectedIdeaId.set(id);
  }

  setActiveTakeIndex(index: number): void {
    const takes = this.#takes.get();
    if (takes.length === 0) return;
    this.#activeTakeIndex.set(Math.max(0, Math.min(takes.length - 1, index)));
  }

  prependTake(take: CanvasProTake): void {
    this.#takes.set([take, ...this.#takes.get()].slice(0, 16));
    this.#activeTakeIndex.set(0);
  }

  setConcept(concept: string): void {
    this.#commitScene('Edit concept', { ...this.scene.get(), concept }, false);
  }

  applyLookPreset(preset: AbstractLookPreset): void {
    this.#commitScene(`Apply ${preset.name} look`, {
      ...this.scene.get(),
      look: lookPresetToSpec(preset),
    });
    this.announce(`Applied ${preset.name} look.`);
  }

  applySavedStyle(style: StylePaletteAssetItem): void {
    const signature = style.styleBranch === 'photo' ? style.photo : style.artStyle;
    const current = this.scene.get();
    this.#commitScene(`Apply ${style.name}`, {
      ...current,
      look: {
        presetId: 'custom',
        name: style.name,
        branch: style.styleBranch,
        aesthetics: style.aesthetics,
        lighting: style.lighting,
        medium: style.medium,
        signature,
      },
      palette: style.colorPalette.length > 0 ? [...style.colorPalette] : current.palette,
    });
    this.announce(`Applied saved look ${style.name}.`);
  }

  setLighting(lighting: string): void {
    const current = this.scene.get();
    this.#commitScene('Change lighting', {
      ...current,
      look: { ...current.look, lighting },
    });
  }

  setBackdrop(backdrop: string): void {
    this.#commitScene('Edit backdrop', { ...this.scene.get(), backdrop }, false);
  }

  setPalette(colors: readonly string[]): void {
    this.#commitScene('Update palette', { ...this.scene.get(), palette: [...colors] });
  }

  setFormat(format: AspectRatioPreset): void {
    this.#commitScene(`Set format ${format}`, { ...this.scene.get(), format });
  }

  setCraft(craft: AbstractCraftLevel): void {
    this.#commitScene(`Set craft ${craft}`, { ...this.scene.get(), craft });
  }

  setLockVariation(locked: boolean): void {
    const current = this.scene.get();
    const activeSeed = this.snapshot.get().activeTake?.seed;
    const seed = locked
      ? current.variationSeed ||
        (activeSeed !== null && activeSeed !== undefined
          ? String(activeSeed)
          : String(Math.floor(Math.random() * 1_000_000)))
      : '';
    this.#commitScene(locked ? 'Lock variation' : 'Unlock variation', {
      ...current,
      lockVariation: locked,
      variationSeed: seed,
    });
  }

  addIdea(params: {
    readonly kind: AbstractIdeaKind;
    readonly text: string;
    readonly bounds?: AbstractRegionBounds;
    readonly colors?: readonly string[];
    readonly sourceElementId?: string;
  }): AbstractIdeaRegion {
    const current = this.scene.get();
    const defaultZones: readonly CompositionZoneId[] = [
      'center',
      'middle-left',
      'middle-right',
      'top-banner',
      'bottom-banner',
    ];
    const zone = defaultZones[current.ideas.length % defaultZones.length] ?? 'center';
    const idea: AbstractIdeaRegion = {
      id: makeIdeaId(),
      kind: params.kind,
      label: params.text.length > 28 ? `${params.text.slice(0, 27)}…` : params.text,
      description:
        params.kind === 'copy'
          ? `Crisp, legible display lettering reading "${params.text}"`
          : params.text,
      copyText: params.kind === 'copy' ? params.text : '',
      placed: true,
      bounds: params.bounds ?? zoneToBounds(zone),
      colors: params.colors ? [...params.colors] : [],
      muted: false,
      ...(params.sourceElementId ? { sourceElementId: params.sourceElementId } : {}),
    };
    this.#commitScene(`Add ${idea.label}`, {
      ...current,
      ideas: [...current.ideas, idea],
    });
    this.#selectedIdeaId.set(idea.id);
    this.announce(`Added idea "${idea.label}".`);
    return idea;
  }

  updateIdea(id: string, patch: Partial<AbstractIdeaRegion>, recordHistory = true): void {
    const current = this.scene.get();
    this.#commitScene(
      'Edit idea',
      {
        ...current,
        ideas: current.ideas.map((idea) => (idea.id === id ? { ...idea, ...patch } : idea)),
      },
      recordHistory,
    );
  }

  toggleMuteIdea(id: string): void {
    const current = this.scene.get();
    const target = current.ideas.find((i) => i.id === id);
    if (!target) return;
    const nextMuted = !target.muted;
    this.#commitScene(nextMuted ? `Mute ${target.label}` : `Unmute ${target.label}`, {
      ...current,
      ideas: current.ideas.map((idea) => (idea.id === id ? { ...idea, muted: nextMuted } : idea)),
    });
    this.announce(`${nextMuted ? 'Muted' : 'Unmuted'} "${target.label}".`);
  }

  duplicateIdea(id: string): void {
    const current = this.scene.get();
    const target = current.ideas.find((i) => i.id === id);
    if (!target) return;
    const copy: AbstractIdeaRegion = {
      ...target,
      id: makeIdeaId(),
      bounds: {
        ...target.bounds,
        left: Math.min(100 - target.bounds.width, target.bounds.left + 4),
        top: Math.min(100 - target.bounds.height, target.bounds.top + 4),
      },
    };
    this.#commitScene(`Duplicate ${target.label}`, {
      ...current,
      ideas: [...current.ideas, copy],
    });
    this.#selectedIdeaId.set(copy.id);
  }

  removeIdea(id: string): void {
    const current = this.scene.get();
    this.#commitScene('Remove idea', {
      ...current,
      ideas: current.ideas.filter((i) => i.id !== id),
    });
    if (this.#selectedIdeaId.get() === id) {
      this.#selectedIdeaId.set(null);
    }
  }

  setOllamaStatus(status: OllamaServiceStatus): void {
    this.#ollamaStatus.set(status);
  }

  setSeedMergeBusy(busy: boolean): void {
    this.#seedMergeBusy.set(busy);
  }

  setAppliedSeeds(entries: readonly AppliedSeedLedgerEntry[]): void {
    this.#appliedSeeds.set(entries);
  }

  buildPaletteItemsUsed(): readonly GenerationPaletteReference[] {
    const ids = new Set(this.#draft.get().caption.paletteItemIds ?? []);
    for (const entry of this.#appliedSeeds.get()) {
      ids.add(entry.seedId);
    }
    const itemsById = new Map(this.#paletteItems.get().map((i) => [i.id, i]));
    const refs: GenerationPaletteReference[] = [];
    for (const id of ids) {
      const item = itemsById.get(id);
      if (item) {
        refs.push({
          id: item.id,
          kind: item.kind,
          name: item.name,
          ...(item.kind === 'color-palette'
            ? { colors: [...item.colors] }
            : item.kind === 'location' && item.palette
              ? { colors: [...item.palette] }
              : {}),
        });
      }
    }
    return refs;
  }

  #recordLedgerForItem(
    item: SharedPaletteItem,
    mode: 'element' | 'modifier',
    targetElementId?: string,
  ): void {
    const payload = extractSeedMergePayload(item);
    const { appliedSeeds, paletteItemIds } = upsertAppliedSeedLedger(
      this.#appliedSeeds.get(),
      this.#draft.get().caption.paletteItemIds,
      {
        seedId: item.id,
        kind: item.kind,
        mode,
        ...(targetElementId ? { targetElementId } : {}),
        appliedName: payload.name,
        appliedDescriptor: payload.descriptor,
        ...(payload.colorPalette ? { appliedPalette: payload.colorPalette } : {}),
        appliedUpdatedAt: new Date().toISOString(),
        syncState: 'synced',
      },
    );
    this.#appliedSeeds.set(appliedSeeds);
    const d = this.#draft.get();
    this.#draft.set({
      ...d,
      caption: {
        ...d.caption,
        paletteItemIds,
      },
    });
  }

  applySharedPaletteItem(item: SharedPaletteItem): boolean {
    switch (item.kind) {
      case 'color-palette':
        this.setPalette(item.colors);
        this.#recordLedgerForItem(item, 'modifier');
        this.announce(`Applied palette "${item.name}".`);
        return true;
      case 'background':
        this.#commitScene(`Apply backdrop ${item.name}`, {
          ...this.scene.get(),
          backdrop: item.background,
        });
        this.#recordLedgerForItem(item, 'modifier');
        this.announce(`Applied backdrop "${item.name}".`);
        return true;
      case 'style':
        this.applySavedStyle(item);
        this.#recordLedgerForItem(item, 'modifier');
        return true;
      case 'element': {
        const idea = elementDraftToAbstractIdea(item.element, false);
        const next: AbstractIdeaRegion = {
          ...idea,
          id: makeIdeaId(),
          sourceElementId: item.id,
        };
        this.#commitScene(`Add ${item.name}`, {
          ...this.scene.get(),
          ideas: [...this.scene.get().ideas, next],
        });
        this.#recordLedgerForItem(item, 'element', next.id);
        this.#selectedIdeaId.set(next.id);
        this.announce(`Placed "${item.name}" on stage.`);
        return true;
      }
      case 'character':
      case 'costume': {
        const baseIdea = elementDraftToAbstractIdea(
          { ...item.element, desc: item.element.desc || item.descriptor },
          false,
        );
        const next: AbstractIdeaRegion = {
          ...baseIdea,
          id: makeIdeaId(),
          kind: 'subject',
          label: item.name,
          description: item.descriptor || item.element.desc,
          sourceElementId: item.id,
        };
        this.#commitScene(`Add ${item.name}`, {
          ...this.scene.get(),
          ideas: [...this.scene.get().ideas, next],
        });
        this.#recordLedgerForItem(item, 'element', next.id);
        this.#selectedIdeaId.set(next.id);
        this.announce(`Placed ${item.kind} "${item.name}" on stage.`);
        return true;
      }
      case 'location':
      case 'composition':
      case 'time_of_day':
      case 'season':
        return false;
    }
  }

  applySeedMergeResult(
    mergedDraft: IdeogramFormDraft,
    ledgerEntry: AppliedSeedLedgerEntry,
  ): void {
    const prev = this.#undoStack.get();
    this.#undoStack.set([
      ...prev.slice(-39),
      {
        draft: this.#draft.get(),
        meta: this.#meta.get(),
        appliedSeeds: this.#appliedSeeds.get(),
        label: `Merge "${ledgerEntry.appliedName}"`,
      },
    ]);
    this.#redoStack.set([]);

    const { appliedSeeds, paletteItemIds } = upsertAppliedSeedLedger(
      this.#appliedSeeds.get(),
      this.#draft.get().caption.paletteItemIds,
      { ...ledgerEntry, appliedUpdatedAt: new Date().toISOString(), syncState: 'synced' },
    );
    const nextDraft: IdeogramFormDraft = {
      ...structuredClone(mergedDraft),
      caption: {
        ...mergedDraft.caption,
        paletteItemIds,
      },
    };
    this.#draft.set(nextDraft);
    const projectedMeta = projectDraftMergeToAbstractMeta(this.#meta.get(), nextDraft);
    if (projectedMeta) this.#meta.set(projectedMeta);
    this.#appliedSeeds.set(appliedSeeds);
    this.#draftRevision.set(this.#draftRevision.get() + 1);
    this.announce(`Merged "${ledgerEntry.appliedName}" into scene.`);
  }

  undo(): void {
    const stack = this.#undoStack.get();
    const last = stack[stack.length - 1];
    if (!last) return;
    this.#redoStack.set([
      ...this.#redoStack.get(),
      {
        draft: this.#draft.get(),
        meta: this.#meta.get(),
        appliedSeeds: this.#appliedSeeds.get(),
        label: last.label,
      },
    ]);
    this.#undoStack.set(stack.slice(0, -1));
    this.#draft.set(last.draft);
    this.#meta.set(last.meta);
    this.#appliedSeeds.set(last.appliedSeeds);
    this.#draftRevision.set(this.#draftRevision.get() + 1);
    this.announce(`Undid ${last.label}.`);
  }

  redo(): void {
    const stack = this.#redoStack.get();
    const next = stack[stack.length - 1];
    if (!next) return;
    this.#undoStack.set([
      ...this.#undoStack.get(),
      {
        draft: this.#draft.get(),
        meta: this.#meta.get(),
        appliedSeeds: this.#appliedSeeds.get(),
        label: next.label,
      },
    ]);
    this.#redoStack.set(stack.slice(0, -1));
    this.#draft.set(next.draft);
    this.#meta.set(next.meta);
    this.#appliedSeeds.set(next.appliedSeeds);
    this.#draftRevision.set(this.#draftRevision.get() + 1);
    this.announce(`Redid ${next.label}.`);
  }
}
