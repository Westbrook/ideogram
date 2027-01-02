import { Signal } from 'signal-polyfill';
import { SignalArray } from 'signal-utils/array';
import { SignalObject } from 'signal-utils/object';
import type {
  AspectRatioPreset,
  CompiledApiEnvelopeRecord,
  DiffusionBearJobProgress,
  DiffusionBearModelsStatus,
  ElementFormDraft,
  IdeogramApiStyleType,
  IdeogramElementType,
  IdeogramFormDraft,
  IdeogramIntrospectionPackage,
  IdeogramOperation,
  IdeogramRenderingSpeed,
  IdeogramUploadedFileMeta,
  InstructionChangeType,
  InstructionEntryFormDraft,
  MegapixelTier,
  PromptValidationResult,
  SnapbackConfig,
  StyleBranch,
} from '../schema/ideogram-types.js';
import {
  ASPECT_RATIO_PRESETS,
  computeAlignedDimensionsForTier,
  DEFAULT_ELEMENT_TYPOGRAPHY,
  DEFAULT_SNAPBACK_CONFIG,
} from '../schema/ideogram-types.js';
import { compileAndValidateFormDraft, normalizeHexColor } from '../schema/ideogram-validator.js';
import { createFocusedPhotoStudioDraft, IDEOGRAM_STARTER_PRESETS } from './ideogram-presets.js';

export type GenerationRunPhase =
  | 'idle'
  | 'submitting'
  | 'polling'
  | 'succeeded'
  | 'failed'
  | 'compiled';

export interface GenerationRunState {
  readonly phase: GenerationRunPhase;
  readonly jobId: string | null;
  readonly progress: DiffusionBearJobProgress | null;
  readonly errorMessage: string | null;
}

export type InstructionListKey =
  | 'contentChanges'
  | 'contentPreserved'
  | 'styleChanges'
  | 'stylePreserved';

export interface IdeogramStudioSnapshot {
  readonly presetId: string;
  readonly formRevision: number;
  readonly seedRevision: number;
  readonly draft: IdeogramFormDraft;
  readonly validation: PromptValidationResult;
  readonly showValidationSummary: boolean;
  readonly modelsStatus: DiffusionBearModelsStatus;
  readonly runState: GenerationRunState;
  readonly latestResult: IdeogramIntrospectionPackage | null;
  readonly lastCompiledEnvelope: CompiledApiEnvelopeRecord | null;
  readonly history: readonly IdeogramIntrospectionPackage[];
  readonly announcement: string;
}

export interface IdeogramStudioInitialBootstrap {
  readonly presetId?: string;
  readonly draft?: IdeogramFormDraft;
  readonly modelsStatus?: DiffusionBearModelsStatus;
  readonly latestResult?: IdeogramIntrospectionPackage | null;
  readonly runError?: string | null;
  readonly showValidationSummary?: boolean;
}

const DEFAULT_MODELS_STATUS: DiffusionBearModelsStatus = Object.freeze({
  reachable: false,
  baseUrl: 'http://127.0.0.1:8188',
  recommendedModel: 'ideogram_4.6_int8_convrot.safetensors',
  activeBackend: 'comfyui',
  models: [
    {
      id: 'ideogram_4.6_int8_convrot.safetensors',
      label: 'Ideogram 4.6 Dev (ComfyUI int8 convrot)',
      installed: true,
      defaultSteps: 12,
      maxSteps: 48,
      defaultWidth: 1024,
      defaultHeight: 1024,
      supportsBoundingBox: true,
      supportsMagicPrompt: true,
    },
  ],
});

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Signal-driven store for the Ideogram prompt builder and generation workbench.
 * Safe for per-request SSR instantiation (zero browser globals or background effects).
 */
export class IdeogramStudioStore {
  readonly #presetId = new Signal.State<string>('ceramics-studio');
  readonly #formRevision = new Signal.State<number>(1);
  readonly #seedRevision = new Signal.State<number>(1);
  readonly #operation = new Signal.State<IdeogramOperation>('generate');
  readonly #showValidationSummary = new Signal.State<boolean>(false);
  readonly #announcement = new Signal.State<string>('');

  readonly #generation: Mutable<IdeogramFormDraft['generation']> & Record<string, unknown>;
  readonly #captionMeta: {
    highLevelDescription: string;
    styleEnabled: boolean;
    styleBranch: StyleBranch;
    aesthetics: string;
    lighting: string;
    photo: string;
    medium: string;
    artStyle: string;
    background: string;
  } & Record<string, unknown>;
  readonly #stylePalette: SignalArray<string>;
  readonly #elements: SignalArray<ElementFormDraft>;

  readonly #highLevelInstruction = new Signal.State<string>('');
  readonly #contentChanges: SignalArray<InstructionEntryFormDraft>;
  readonly #contentPreserved: SignalArray<InstructionEntryFormDraft>;
  readonly #styleChanges: SignalArray<InstructionEntryFormDraft>;
  readonly #stylePreserved: SignalArray<InstructionEntryFormDraft>;

  readonly #attachments = new Signal.State<IdeogramFormDraft['attachments']>({
    referenceImages: [],
    maskImage: null,
    styleReferenceImages: [],
    characterReferenceImages: [],
  });

  readonly #modelsStatus = new Signal.State<DiffusionBearModelsStatus>(DEFAULT_MODELS_STATUS);
  readonly #runState = new Signal.State<GenerationRunState>({
    phase: 'idle',
    jobId: null,
    progress: null,
    errorMessage: null,
  });
  readonly #latestResult = new Signal.State<IdeogramIntrospectionPackage | null>(null);
  readonly #lastCompiledEnvelope = new Signal.State<CompiledApiEnvelopeRecord | null>(null);
  readonly #history = new SignalArray<IdeogramIntrospectionPackage>([]);

  #nextElementCounter = 20;
  #nextInstructionCounter = 20;
  #beforeMutateHook:
    | ((meta: {
        readonly actionKey: string;
        readonly label: string;
        readonly coalesce: boolean;
      }) => void)
    | null = null;

  readonly draft: Signal.Computed<IdeogramFormDraft>;
  readonly validation: Signal.Computed<PromptValidationResult>;
  readonly snapshot: Signal.Computed<IdeogramStudioSnapshot>;

  constructor(bootstrap?: IdeogramStudioInitialBootstrap) {
    const initialDraft = bootstrap?.draft ?? createFocusedPhotoStudioDraft();
    this.#presetId.set(bootstrap?.presetId ?? 'ceramics-studio');
    this.#operation.set(initialDraft.operation);
    this.#showValidationSummary.set(bootstrap?.showValidationSummary ?? false);

    this.#generation = new SignalObject({ ...initialDraft.generation });
    this.#captionMeta = new SignalObject({
      highLevelDescription: initialDraft.caption.highLevelDescription,
      styleEnabled: initialDraft.caption.styleEnabled,
      styleBranch: initialDraft.caption.styleBranch,
      aesthetics: initialDraft.caption.aesthetics,
      lighting: initialDraft.caption.lighting,
      photo: initialDraft.caption.photo,
      medium: initialDraft.caption.medium,
      artStyle: initialDraft.caption.artStyle,
      background: initialDraft.caption.background,
    });
    this.#stylePalette = new SignalArray([...initialDraft.caption.colorPalette]);
    this.#elements = new SignalArray(
      initialDraft.caption.elements.map((el) => ({
        ...el,
        colorPalette: [...el.colorPalette],
      })),
    );

    this.#highLevelInstruction.set(initialDraft.instruction.highLevelInstruction);
    this.#contentChanges = new SignalArray([...initialDraft.instruction.contentChanges]);
    this.#contentPreserved = new SignalArray([...initialDraft.instruction.contentPreserved]);
    this.#styleChanges = new SignalArray([...initialDraft.instruction.styleChanges]);
    this.#stylePreserved = new SignalArray([...initialDraft.instruction.stylePreserved]);
    this.#attachments.set(initialDraft.attachments);

    if (bootstrap?.modelsStatus) {
      this.#modelsStatus.set(bootstrap.modelsStatus);
    }
    if (bootstrap?.latestResult) {
      this.#latestResult.set(bootstrap.latestResult);
      this.#history.push(bootstrap.latestResult);
      this.#runState.set({
        phase: 'succeeded',
        jobId: bootstrap.latestResult.jobId,
        progress: null,
        errorMessage: null,
      });
    } else if (bootstrap?.runError) {
      this.#runState.set({
        phase: 'failed',
        jobId: null,
        progress: null,
        errorMessage: bootstrap.runError,
      });
    }

    this.draft = new Signal.Computed<IdeogramFormDraft>(() =>
      Object.freeze({
        operation: this.#operation.get(),
        generation: Object.freeze({
          model: String(this.#generation.model),
          aspectPreset: this.#generation.aspectPreset as AspectRatioPreset,
          ...(this.#generation.megapixelTier
            ? { megapixelTier: this.#generation.megapixelTier }
            : {}),
          width: String(this.#generation.width),
          height: String(this.#generation.height),
          steps: String(this.#generation.steps),
          seed: String(this.#generation.seed),
          magicPrompt: Boolean(this.#generation.magicPrompt),
          renderingSpeed: this.#generation.renderingSpeed as IdeogramRenderingSpeed,
          numImages: String(this.#generation.numImages),
          negativePrompt: String(this.#generation.negativePrompt),
          apiStyleType: this.#generation.apiStyleType as IdeogramApiStyleType,
          imageWeight: String(this.#generation.imageWeight),
          ...(this.#generation.snapback ? { snapback: this.#generation.snapback } : {}),
        }),
        caption: Object.freeze({
          highLevelDescription: this.#captionMeta.highLevelDescription,
          styleEnabled: this.#captionMeta.styleEnabled,
          styleBranch: this.#captionMeta.styleBranch,
          aesthetics: this.#captionMeta.aesthetics,
          lighting: this.#captionMeta.lighting,
          photo: this.#captionMeta.photo,
          medium: this.#captionMeta.medium,
          artStyle: this.#captionMeta.artStyle,
          colorPalette: Object.freeze([...this.#stylePalette]),
          background: this.#captionMeta.background,
          elements: Object.freeze([...this.#elements]),
        }),
        instruction: Object.freeze({
          highLevelInstruction: this.#highLevelInstruction.get(),
          contentChanges: Object.freeze([...this.#contentChanges]),
          contentPreserved: Object.freeze([...this.#contentPreserved]),
          styleChanges: Object.freeze([...this.#styleChanges]),
          stylePreserved: Object.freeze([...this.#stylePreserved]),
        }),
        attachments: this.#attachments.get(),
      }),
    );

    this.validation = new Signal.Computed<PromptValidationResult>(() =>
      compileAndValidateFormDraft(this.draft.get()),
    );

    this.snapshot = new Signal.Computed<IdeogramStudioSnapshot>(() =>
      Object.freeze({
        presetId: this.#presetId.get(),
        formRevision: this.#formRevision.get(),
        seedRevision: this.#seedRevision.get(),
        draft: this.draft.get(),
        validation: this.validation.get(),
        showValidationSummary: this.#showValidationSummary.get(),
        modelsStatus: this.#modelsStatus.get(),
        runState: this.#runState.get(),
        latestResult: this.#latestResult.get(),
        lastCompiledEnvelope: this.#lastCompiledEnvelope.get(),
        history: Object.freeze([...this.#history]),
        announcement: this.#announcement.get(),
      }),
    );
  }

  setBeforeMutateHook(
    hook:
      | ((meta: {
          readonly actionKey: string;
          readonly label: string;
          readonly coalesce: boolean;
        }) => void)
      | null,
  ): void {
    this.#beforeMutateHook = hook;
  }

  #notifyBeforeMutate(actionKey: string, label: string, coalesce = false): void {
    this.#beforeMutateHook?.({ actionKey, label, coalesce });
  }

  loadPreset(presetId: string): void {
    const preset = IDEOGRAM_STARTER_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    this.#notifyBeforeMutate(`preset:${preset.id}`, `Load ${preset.label} preset`, false);
    this.#presetId.set(preset.id);
    this.#applyDraftSilently(preset.createDraft(), `Loaded ${preset.label} preset.`);
  }

  replaceDraft(next: IdeogramFormDraft, announcement = 'Reset form fields.'): void {
    this.#notifyBeforeMutate('replace-draft', announcement.replace(/\.$/, ''), false);
    this.#applyDraftSilently(next, announcement);
  }

  /**
   * Restores a draft snapshot (e.g. during Undo / Redo) without emitting a new undo entry.
   */
  restoreDraftSnapshot(
    next: IdeogramFormDraft,
    presetId?: string,
    announcement = 'Restored prompt state.',
  ): void {
    if (presetId !== undefined) {
      this.#presetId.set(presetId);
    }
    this.#applyDraftSilently(next, announcement);
  }

  #applyDraftSilently(next: IdeogramFormDraft, announcement: string): void {
    const cloned = structuredClone(next);
    this.#operation.set(cloned.operation ?? 'generate');
    if (cloned.generation) {
      Object.assign(this.#generation, cloned.generation);
    }
    if (cloned.caption) {
      Object.assign(this.#captionMeta, {
        highLevelDescription: cloned.caption.highLevelDescription ?? '',
        styleEnabled: cloned.caption.styleEnabled ?? true,
        styleBranch: cloned.caption.styleBranch ?? 'photo',
        aesthetics: cloned.caption.aesthetics ?? '',
        lighting: cloned.caption.lighting ?? '',
        photo: cloned.caption.photo ?? '',
        medium: cloned.caption.medium ?? 'photograph',
        artStyle: cloned.caption.artStyle ?? '',
        background: cloned.caption.background ?? '',
      });
      this.#stylePalette.splice(
        0,
        this.#stylePalette.length,
        ...(Array.isArray(cloned.caption.colorPalette) ? cloned.caption.colorPalette : []),
      );
      this.#elements.splice(
        0,
        this.#elements.length,
        ...(Array.isArray(cloned.caption.elements) ? cloned.caption.elements : []).map((el) => ({
          ...el,
          colorPalette: Array.isArray(el.colorPalette) ? [...el.colorPalette] : [],
        })),
      );
    }
    const instruction = cloned.instruction ?? {
      highLevelInstruction: '',
      contentChanges: [],
      contentPreserved: [],
      styleChanges: [],
      stylePreserved: [],
    };
    this.#highLevelInstruction.set(instruction.highLevelInstruction ?? '');
    this.#contentChanges.splice(
      0,
      this.#contentChanges.length,
      ...(Array.isArray(instruction.contentChanges) ? instruction.contentChanges : []),
    );
    this.#contentPreserved.splice(
      0,
      this.#contentPreserved.length,
      ...(Array.isArray(instruction.contentPreserved) ? instruction.contentPreserved : []),
    );
    this.#styleChanges.splice(
      0,
      this.#styleChanges.length,
      ...(Array.isArray(instruction.styleChanges) ? instruction.styleChanges : []),
    );
    this.#stylePreserved.splice(
      0,
      this.#stylePreserved.length,
      ...(Array.isArray(instruction.stylePreserved) ? instruction.stylePreserved : []),
    );
    this.#attachments.set(
      cloned.attachments ?? {
        referenceImages: [],
        maskImage: null,
        styleReferenceImages: [],
        characterReferenceImages: [],
      },
    );
    this.#showValidationSummary.set(false);
    this.#formRevision.set(this.#formRevision.get() + 1);
    this.#seedRevision.set(this.#seedRevision.get() + 1);
    this.#announcement.set(announcement);
  }

  setOperation(operation: IdeogramOperation): void {
    if (this.#operation.get() === operation) return;
    this.#notifyBeforeMutate('operation', `Switch operation to ${operation}`, false);
    this.#operation.set(operation);
    this.#showValidationSummary.set(false);
  }

  setModel(model: string): void {
    if (this.#generation.model === model) return;
    this.#notifyBeforeMutate('model', 'Change ComfyUI model', false);
    this.#generation.model = model;
  }

  setAspectPreset(preset: AspectRatioPreset): void {
    if (this.#generation.aspectPreset === preset) return;
    this.#notifyBeforeMutate('aspect', `Change aspect ratio to ${preset}`, false);
    this.#generation.aspectPreset = preset;
    if (preset !== 'custom') {
      const tier = (this.#generation.megapixelTier as MegapixelTier | undefined) ?? '1mp';
      const dims = computeAlignedDimensionsForTier(preset, tier);
      this.#generation.width = String(dims.width);
      this.#generation.height = String(dims.height);
      this.#formRevision.set(this.#formRevision.get() + 1);
    }
  }

  setMegapixelTier(tier: MegapixelTier): void {
    this.#notifyBeforeMutate(
      'megapixel-tier',
      `Switch resolution tier to ${tier.toUpperCase()}`,
      false,
    );
    this.#generation.megapixelTier = tier;
    const preset = this.#generation.aspectPreset as AspectRatioPreset;
    if (preset !== 'custom') {
      const dims = computeAlignedDimensionsForTier(preset, tier);
      this.#generation.width = String(dims.width);
      this.#generation.height = String(dims.height);
      this.#formRevision.set(this.#formRevision.get() + 1);
    }
  }

  setSnapback(patch: Partial<SnapbackConfig>): void {
    this.#notifyBeforeMutate('snapback', 'Update Snapback preservation settings', false);
    const current =
      (this.#generation.snapback as SnapbackConfig | undefined) ?? DEFAULT_SNAPBACK_CONFIG;
    this.#generation.snapback = Object.freeze({
      ...current,
      ...patch,
    });
  }

  setDimensions(width: string, height: string): void {
    if (this.#generation.width === width && this.#generation.height === height) return;
    this.#notifyBeforeMutate('dimensions', 'Edit frame dimensions', true);
    this.#generation.width = width;
    this.#generation.height = height;
    const matched = ASPECT_RATIO_PRESETS.find(
      (item) => String(item.width) === width.trim() && String(item.height) === height.trim(),
    );
    this.#generation.aspectPreset = matched ? matched.preset : 'custom';
  }

  setSteps(steps: string): void {
    if (this.#generation.steps === steps) return;
    this.#notifyBeforeMutate('steps', 'Edit sampling steps', true);
    this.#generation.steps = steps;
  }

  setSeed(seed: string, remountField = false): void {
    if (this.#generation.seed !== seed) {
      this.#notifyBeforeMutate(
        'seed',
        remountField ? 'Lock generation seed' : 'Edit seed',
        !remountField,
      );
    }
    this.#generation.seed = seed;
    if (remountField) {
      this.#seedRevision.set(this.#seedRevision.get() + 1);
      this.#announcement.set(
        seed ? `Locked seed ${seed} into generation controls.` : 'Cleared fixed seed.',
      );
    }
  }

  setMagicPrompt(enabled: boolean): void {
    if (this.#generation.magicPrompt === enabled) return;
    this.#notifyBeforeMutate('magic-prompt', 'Toggle Magic Prompt', false);
    this.#generation.magicPrompt = enabled;
  }

  setExtendedApiField(
    field: 'renderingSpeed' | 'numImages' | 'negativePrompt' | 'apiStyleType' | 'imageWeight',
    value: string,
  ): void {
    this.#notifyBeforeMutate(`ext:${field}`, `Edit ${field}`, true);
    switch (field) {
      case 'renderingSpeed':
        this.#generation.renderingSpeed = value as IdeogramRenderingSpeed;
        break;
      case 'apiStyleType':
        this.#generation.apiStyleType = value as IdeogramApiStyleType;
        break;
      case 'numImages':
        this.#generation.numImages = value;
        break;
      case 'negativePrompt':
        this.#generation.negativePrompt = value;
        break;
      case 'imageWeight':
        this.#generation.imageWeight = value;
        break;
    }
  }

  setCaptionField(
    field:
      | 'highLevelDescription'
      | 'aesthetics'
      | 'lighting'
      | 'photo'
      | 'medium'
      | 'artStyle'
      | 'background',
    value: string,
  ): void {
    if (this.#captionMeta[field] === value) return;
    this.#notifyBeforeMutate(`caption:${field}`, `Edit ${field}`, true);
    this.#captionMeta[field] = value;
  }

  setStyleEnabled(enabled: boolean): void {
    if (this.#captionMeta.styleEnabled === enabled) return;
    this.#notifyBeforeMutate(
      'style-enabled',
      enabled ? 'Enable style block' : 'Disable style block',
      false,
    );
    this.#captionMeta.styleEnabled = enabled;
  }

  setStyleBranch(branch: StyleBranch): void {
    if (this.#captionMeta.styleBranch === branch) return;
    this.#notifyBeforeMutate('style-branch', `Switch style branch to ${branch}`, false);
    this.#captionMeta.styleBranch = branch;
    if (branch === 'art_style' && this.#captionMeta.medium === 'photograph') {
      this.#captionMeta.medium = 'risograph print poster';
      this.#formRevision.set(this.#formRevision.get() + 1);
    } else if (branch === 'photo' && this.#captionMeta.medium === 'risograph print poster') {
      this.#captionMeta.medium = 'photograph';
      this.#formRevision.set(this.#formRevision.get() + 1);
    }
  }

  setStyleColor(index: number, hex: string): void {
    if (index < 0 || index >= this.#stylePalette.length) return;
    const normalized = normalizeHexColor(hex);
    if (this.#stylePalette[index] === normalized) return;
    this.#notifyBeforeMutate(
      `style-color:${index}`,
      `Edit global palette swatch #${index + 1}`,
      true,
    );
    this.#stylePalette[index] = normalized;
  }

  addStyleColor(defaultHex = '#C87B2E'): void {
    if (this.#stylePalette.length >= 16) return;
    this.#notifyBeforeMutate('add-style-color', 'Add global palette swatch', false);
    this.#stylePalette.push(normalizeHexColor(defaultHex));
  }

  removeStyleColor(index: number): void {
    if (index < 0 || index >= this.#stylePalette.length) return;
    this.#notifyBeforeMutate(
      'remove-style-color',
      `Remove global palette swatch #${index + 1}`,
      false,
    );
    this.#stylePalette.splice(index, 1);
  }

  addElement(type: IdeogramElementType): string {
    this.#notifyBeforeMutate(
      'add-element',
      `Add ${type === 'text' ? 'typography' : 'object'} element`,
      false,
    );
    this.#nextElementCounter += 1;
    const id = `el-${this.#nextElementCounter}`;
    this.#elements.push({
      id,
      type,
      bboxEnabled: true,
      yMin: '200',
      xMin: '200',
      yMax: '800',
      xMax: '800',
      text: type === 'text' ? '' : '',
      desc: '',
      colorPalette: [],
      typography: type === 'text' ? { ...DEFAULT_ELEMENT_TYPOGRAPHY } : undefined,
    });
    this.#announcement.set(
      `Added ${type === 'text' ? 'typography' : 'object'} element ${this.#elements.length}.`,
    );
    return id;
  }

  removeElement(index: number): void {
    if (index < 0 || index >= this.#elements.length) return;
    this.#notifyBeforeMutate('remove-element', `Remove element #${index + 1}`, false);
    this.#elements.splice(index, 1);
    this.#announcement.set(`Removed element ${index + 1}.`);
  }

  moveElement(index: number, direction: -1 | 1): void {
    const targetIndex = index + direction;
    if (index < 0 || index >= this.#elements.length) return;
    if (targetIndex < 0 || targetIndex >= this.#elements.length) return;
    const current = this.#elements[index];
    const target = this.#elements[targetIndex];
    if (!current || !target) return;
    this.#notifyBeforeMutate('reorder-element', `Reorder element #${index + 1}`, false);
    this.#elements.splice(index, 1, target);
    this.#elements.splice(targetIndex, 1, current);
    this.#formRevision.set(this.#formRevision.get() + 1);
    this.#announcement.set(`Moved element to position ${targetIndex + 1}.`);
  }

  updateElement(index: number, patch: Partial<ElementFormDraft>): void {
    const existing = this.#elements[index];
    if (!existing) return;
    const keys = Object.keys(patch).sort().join(',');
    this.#notifyBeforeMutate(`element:${existing.id}:${keys}`, `Edit element #${index + 1}`, true);
    this.#elements.splice(index, 1, {
      ...existing,
      ...patch,
      colorPalette: patch.colorPalette ? [...patch.colorPalette] : [...existing.colorPalette],
    });
  }

  addElementColor(elementIndex: number, defaultHex = '#D9C7B2'): void {
    const existing = this.#elements[elementIndex];
    if (!existing || existing.colorPalette.length >= 5) return;
    this.#notifyBeforeMutate(
      `el-add-color:${existing.id}`,
      `Add swatch to element #${elementIndex + 1}`,
      false,
    );
    this.#elements.splice(elementIndex, 1, {
      ...existing,
      colorPalette: [...existing.colorPalette, normalizeHexColor(defaultHex)],
    });
  }

  setElementColor(elementIndex: number, colorIndex: number, hex: string): void {
    const existing = this.#elements[elementIndex];
    if (!existing || colorIndex < 0 || colorIndex >= existing.colorPalette.length) return;
    const normalized = normalizeHexColor(hex);
    if (existing.colorPalette[colorIndex] === normalized) return;
    this.#notifyBeforeMutate(
      `el-color:${existing.id}:${colorIndex}`,
      `Edit element #${elementIndex + 1} swatch`,
      true,
    );
    const nextPalette = [...existing.colorPalette];
    nextPalette[colorIndex] = normalized;
    this.#elements.splice(elementIndex, 1, { ...existing, colorPalette: nextPalette });
  }

  removeElementColor(elementIndex: number, colorIndex: number): void {
    const existing = this.#elements[elementIndex];
    if (!existing || colorIndex < 0 || colorIndex >= existing.colorPalette.length) return;
    this.#notifyBeforeMutate(
      `el-rm-color:${existing.id}`,
      `Remove swatch from element #${elementIndex + 1}`,
      false,
    );
    const nextPalette = existing.colorPalette.filter((_, idx) => idx !== colorIndex);
    this.#elements.splice(elementIndex, 1, { ...existing, colorPalette: nextPalette });
  }

  setHighLevelInstruction(value: string): void {
    if (this.#highLevelInstruction.get() === value) return;
    this.#notifyBeforeMutate('instruction:high', 'Edit instruction summary', true);
    this.#highLevelInstruction.set(value);
  }

  #getInstructionList(listKey: InstructionListKey): SignalArray<InstructionEntryFormDraft> {
    switch (listKey) {
      case 'contentChanges':
        return this.#contentChanges;
      case 'contentPreserved':
        return this.#contentPreserved;
      case 'styleChanges':
        return this.#styleChanges;
      case 'stylePreserved':
        return this.#stylePreserved;
    }
  }

  addInstructionEntry(listKey: InstructionListKey, defaultType: InstructionChangeType): void {
    this.#notifyBeforeMutate(`inst-add:${listKey}`, `Add ${listKey} instruction`, false);
    this.#nextInstructionCounter += 1;
    const list = this.#getInstructionList(listKey);
    list.push({
      id: `inst-${this.#nextInstructionCounter}`,
      type: defaultType,
      desc: '',
    });
  }

  updateInstructionEntry(
    listKey: InstructionListKey,
    index: number,
    patch: Partial<InstructionEntryFormDraft>,
  ): void {
    const list = this.#getInstructionList(listKey);
    const current = list[index];
    if (!current) return;
    this.#notifyBeforeMutate(`inst-upd:${current.id}`, `Edit ${listKey} entry`, true);
    list.splice(index, 1, { ...current, ...patch });
  }

  removeInstructionEntry(listKey: InstructionListKey, index: number): void {
    const list = this.#getInstructionList(listKey);
    if (index < 0 || index >= list.length) return;
    this.#notifyBeforeMutate(`inst-rm:${listKey}`, `Remove ${listKey} entry`, false);
    list.splice(index, 1);
  }

  replaceInstructionCaption(
    next: IdeogramFormDraft['instruction'],
    announcement = 'Synced spatial edits into instruction_caption.',
  ): void {
    this.#notifyBeforeMutate('inst-replace', 'Sync spatial edits to instruction_caption', false);
    this.#highLevelInstruction.set(next.highLevelInstruction);
    this.#contentChanges.splice(0, this.#contentChanges.length, ...next.contentChanges);
    this.#contentPreserved.splice(0, this.#contentPreserved.length, ...next.contentPreserved);
    this.#styleChanges.splice(0, this.#styleChanges.length, ...next.styleChanges);
    this.#stylePreserved.splice(0, this.#stylePreserved.length, ...next.stylePreserved);
    this.#formRevision.set(this.#formRevision.get() + 1);
    this.#announcement.set(announcement);
  }

  replaceStylePalette(
    colors: readonly string[],
    announcement = 'Applied extracted reference palette to global style.',
  ): void {
    const normalized = colors.map(normalizeHexColor).slice(0, 16);
    if (normalized.length === 0) return;
    this.#notifyBeforeMutate('replace-style-palette', 'Apply reference color palette', false);
    this.#captionMeta.styleEnabled = true;
    this.#stylePalette.splice(0, this.#stylePalette.length, ...normalized);
    this.#formRevision.set(this.#formRevision.get() + 1);
    this.#announcement.set(announcement);
  }

  setAttachmentFiles(
    slot: 'referenceImages' | 'styleReferenceImages' | 'characterReferenceImages',
    files: readonly IdeogramUploadedFileMeta[],
  ): void {
    this.#notifyBeforeMutate(`attach:${slot}`, 'Update reference attachments', false);
    this.#attachments.set({
      ...this.#attachments.get(),
      [slot]: [...files],
    });
  }

  setMaskFile(file: IdeogramUploadedFileMeta | null): void {
    this.#notifyBeforeMutate('attach:mask', 'Update inpaint mask', false);
    this.#attachments.set({
      ...this.#attachments.get(),
      maskImage: file,
    });
  }

  revealValidationSummary(visible: boolean): void {
    this.#showValidationSummary.set(visible);
    if (visible) {
      const errCount = this.validation.get().errors.length;
      this.#announcement.set(
        errCount > 0
          ? `Prompt validation found ${errCount} issue${errCount === 1 ? '' : 's'}.`
          : '',
      );
    }
  }

  setModelsStatus(status: DiffusionBearModelsStatus): void {
    this.#modelsStatus.set(status);
  }

  announce(message: string): void {
    this.#announcement.set(message);
  }

  bumpFormRevision(): void {
    this.#formRevision.set(this.#formRevision.get() + 1);
  }

  setRunState(state: GenerationRunState, announcement?: string): void {
    this.#runState.set(state);
    if (announcement !== undefined) {
      this.#announcement.set(announcement);
    }
  }

  recordCompiledEnvelope(record: CompiledApiEnvelopeRecord, announcement?: string): void {
    this.#lastCompiledEnvelope.set(record);
    this.#runState.set({
      phase: 'compiled',
      jobId: null,
      progress: null,
      errorMessage: null,
    });
    this.#announcement.set(
      announcement ??
        `Compiled ${record.operation} API payload (${record.stats.compactChars} chars, ~${record.stats.estimatedTokens} tokens).`,
    );
  }

  clearCompiledEnvelope(): void {
    this.#lastCompiledEnvelope.set(null);
  }

  recordGenerationResult(result: IdeogramIntrospectionPackage): void {
    this.#latestResult.set(result);
    this.#lastCompiledEnvelope.set(null);
    this.#history.unshift(result);
    this.#runState.set({
      phase: 'succeeded',
      jobId: result.jobId,
      progress: null,
      errorMessage: null,
    });
    this.#announcement.set(
      `Generated image ${result.imageId} (${result.width} by ${result.height}, seed ${result.seed ?? 'random'}).`,
    );
  }
}
