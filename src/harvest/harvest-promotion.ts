/**
 * Metadata-only `/elements` snapshot promotion and Canvas Pro / Canvas session handoff.
 *
 * - Reuses `listBoxedElements` / `injectMeasuredColor` from `harvest-eval-color.ts`.
 * - Writes `SharedPaletteItem` snapshots into `ideogram-studio-workspace` with
 *   `origin.surface = 'harvest'`, `canvasScopeId: null`, `promotedFrom`, and `cropRecipe`
 *   (no base64 preview bloat), and pins `blobs.refCount` in `ideogram-harvest-v1`.
 * - Prepares `/canvas-pro` and `/canvas` handoffs via `saveActiveCanvasSession()` validated
 *   by `validateCaptionPayload`, matching `ideogram-evals-app.ts` Command-Click anchor behavior.
 */
import { parseIdeogramFormData } from '../form/ideogram-form-codec.js';
import {
  type HarvestCardStudioProvenance,
  type HarvestCropRecipe,
  type HarvestEntity,
  type HarvestObservation,
  type HarvestObservationRecord,
  type HarvestPromotionProvenance,
  type HarvestReferenceCard,
  projectExtractionToIdeogramDraft,
  type Stage0PixelReport,
} from '../schema/harvest-types.js';
import type { IdeogramFormDraft, StyleBranch } from '../schema/ideogram-types.js';
import { validateCaptionPayload } from '../schema/ideogram-validator.js';
import { injectMeasuredColor, listBoxedElements } from '../state/harvest-eval-color.js';
import {
  type BackgroundPaletteAssetItem,
  type CharacterPaletteAssetItem,
  type ColorPaletteAssetItem,
  type CompositionPaletteAssetItem,
  type CostumePaletteAssetItem,
  type ElementPaletteItem,
  type LocationPaletteAssetItem,
  type SeasonPaletteAssetItem,
  type SharedPaletteItem,
  type StylePaletteAssetItem,
  saveActiveCanvasSession,
  saveSharedPaletteItem,
  type TimeOfDayPaletteAssetItem,
} from '../state/workspace-storage.js';
import { buildEntitySnapshotFields } from './harvest-snapshot-sync.js';

function createEmptyBaseDraft(): IdeogramFormDraft {
  return parseIdeogramFormData(new FormData()).draft;
}

function createPaletteItemId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildProvenance(
  card: HarvestReferenceCard,
  obsRec?: HarvestObservationRecord | null,
  extra?: { readonly entityId?: string; readonly cropRecipe?: HarvestCropRecipe },
): HarvestPromotionProvenance {
  return {
    projectId: card.projectId,
    itemId: card.itemId,
    contentHash: card.contentHash,
    ...(obsRec ? { observationId: obsRec.observationId } : {}),
    ...(extra?.entityId ? { entityId: extra.entityId } : {}),
    ...(extra?.cropRecipe ? { cropRecipe: extra.cropRecipe } : {}),
    promotedAt: new Date().toISOString(),
  };
}

/**
 * Returns a copy of `observation` with Stage 0 measured global + element palettes injected.
 */
export function applyMeasuredPalettesToObservation(
  card: HarvestReferenceCard,
  obsRec: HarvestObservationRecord,
): HarvestObservation {
  const boxed = listBoxedElements(obsRec.observation);
  const elementPalettes = new Map<number, readonly string[]>();
  for (let i = 0; i < boxed.length; i += 1) {
    const entry = boxed[i]!;
    const measured = obsRec.measuredElementPalettes[i];
    if (measured && measured.length > 0) {
      elementPalettes.set(entry.elementIndex, measured);
    }
  }
  return injectMeasuredColor(obsRec.observation, {
    globalPalette: card.stage0Report.globalPalette,
    elementPalettes,
  }).observation;
}

export async function promoteHarvestElementToLibrary(params: {
  readonly card: HarvestReferenceCard;
  readonly obsRec: HarvestObservationRecord;
  readonly elementIndex: number;
  readonly name: string;
  readonly tags?: readonly string[];
  readonly cropRecipe?: HarvestCropRecipe;
  readonly entityId?: string;
}): Promise<ElementPaletteItem | null> {
  const withColors = applyMeasuredPalettesToObservation(params.card, params.obsRec);
  const draft = projectExtractionToIdeogramDraft(withColors, createEmptyBaseDraft());
  const element = draft.caption.elements[params.elementIndex];
  if (!element) return null;

  const id = createPaletteItemId('el-hv');
  const now = new Date().toISOString();
  const item: ElementPaletteItem = {
    id,
    kind: 'element',
    name: params.name.trim() || element.desc.slice(0, 48) || 'Harvest Element',
    tags: [...(params.tags ?? ['harvest'])],
    canvasScopeId: null,
    origin: {
      surface: 'harvest',
      artboardTitle: params.card.title,
    },
    promotedFrom: buildProvenance(params.card, params.obsRec, {
      entityId: params.entityId,
      cropRecipe: params.cropRecipe,
    }),
    ...(params.cropRecipe ? { cropRecipe: params.cropRecipe } : {}),
    element: { ...element, id },
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };

  await saveSharedPaletteItem(item);
  return item;
}

export async function promoteHarvestPaletteToLibrary(params: {
  readonly card: HarvestReferenceCard;
  readonly obsRec?: HarvestObservationRecord | null;
  readonly colors: readonly string[];
  readonly name: string;
  readonly tags?: readonly string[];
}): Promise<ColorPaletteAssetItem> {
  const id = createPaletteItemId('pal-hv');
  const now = new Date().toISOString();
  const item: ColorPaletteAssetItem = {
    id,
    kind: 'color-palette',
    name: params.name.trim() || `${params.card.title} Palette`,
    tags: [...(params.tags ?? ['harvest'])],
    canvasScopeId: null,
    origin: {
      surface: 'harvest',
      artboardTitle: params.card.title,
    },
    promotedFrom: buildProvenance(params.card, params.obsRec),
    colors: params.colors.slice(0, 16).map((c) => c.toUpperCase()),
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };
  await saveSharedPaletteItem(item);
  return item;
}

export async function promoteHarvestStyleToLibrary(params: {
  readonly card: HarvestReferenceCard;
  readonly obsRec: HarvestObservationRecord;
  readonly name: string;
  readonly tags?: readonly string[];
}): Promise<StylePaletteAssetItem> {
  const withColors = applyMeasuredPalettesToObservation(params.card, params.obsRec);
  const draft = projectExtractionToIdeogramDraft(withColors, createEmptyBaseDraft());
  const id = createPaletteItemId('sty-hv');
  const now = new Date().toISOString();
  const styleBranch: StyleBranch = draft.caption.styleBranch;
  const item: StylePaletteAssetItem = {
    id,
    kind: 'style',
    name: params.name.trim() || `${params.card.title} Style`,
    tags: [...(params.tags ?? ['harvest'])],
    canvasScopeId: null,
    origin: {
      surface: 'harvest',
      artboardTitle: params.card.title,
    },
    promotedFrom: buildProvenance(params.card, params.obsRec),
    styleBranch,
    aesthetics: draft.caption.aesthetics,
    lighting: draft.caption.lighting,
    photo: draft.caption.photo,
    medium: draft.caption.medium,
    artStyle: draft.caption.artStyle,
    colorPalette: draft.caption.colorPalette,
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };
  await saveSharedPaletteItem(item);
  return item;
}

export async function promoteHarvestBackgroundToLibrary(params: {
  readonly card: HarvestReferenceCard;
  readonly obsRec: HarvestObservationRecord;
  readonly name: string;
  readonly tags?: readonly string[];
}): Promise<BackgroundPaletteAssetItem> {
  const withColors = applyMeasuredPalettesToObservation(params.card, params.obsRec);
  const draft = projectExtractionToIdeogramDraft(withColors, createEmptyBaseDraft());
  const id = createPaletteItemId('bg-hv');
  const now = new Date().toISOString();
  const item: BackgroundPaletteAssetItem = {
    id,
    kind: 'background',
    name: params.name.trim() || `${params.card.title} Background`,
    tags: [...(params.tags ?? ['harvest'])],
    canvasScopeId: null,
    origin: {
      surface: 'harvest',
      artboardTitle: params.card.title,
    },
    promotedFrom: buildProvenance(params.card, params.obsRec),
    background: draft.caption.background,
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };
  await saveSharedPaletteItem(item);
  return item;
}

/**
 * Projects a Harvest observation into a validated `IdeogramFormDraft` (zero sidecar keys) and
 * persists it via `saveActiveCanvasSession()` for `/canvas-pro` or `/canvas` navigation.
 * Returns `null` when `captionPayload` is absent or fails blocking `validateCaptionPayload` checks.
 */
export function prepareHarvestCanvasSession(
  obsRec: HarvestObservationRecord,
  card: HarvestReferenceCard,
  options?: { readonly persist?: boolean },
): IdeogramFormDraft | null {
  if (!obsRec.observation.captionPayload) return null;
  const withColors = applyMeasuredPalettesToObservation(card, obsRec);
  if (!withColors.captionPayload) return null;

  const validation = validateCaptionPayload(withColors.captionPayload);
  if (!validation.valid) return null;

  const base = createEmptyBaseDraft();
  const projected = projectExtractionToIdeogramDraft(withColors, base);
  const draft: IdeogramFormDraft = {
    ...projected,
    generation: {
      ...projected.generation,
      width:
        card.stage0Report.normalizedWidth > 0
          ? String(card.stage0Report.normalizedWidth)
          : projected.generation.width,
      height:
        card.stage0Report.normalizedHeight > 0
          ? String(card.stage0Report.normalizedHeight)
          : projected.generation.height,
    },
  };

  if (options?.persist !== false) {
    saveActiveCanvasSession({
      version: 1,
      savedAt: new Date().toISOString(),
      presetId: 'custom',
      draft,
      activeFrameId: null,
      activeSavedPromptId: null,
      selectionKind: 'scene',
      selectedElementId: null,
      inspectorTab: 'design',
      placeholderOverride: 'auto',
      deconstructionMode: 'ghost-deconstruct',
      referenceAssets: [],
    });
  }

  return draft;
}

export interface DrawerPromotionParams {
  readonly title: string;
  readonly provenance: HarvestCardStudioProvenance;
  readonly draft?: IdeogramFormDraft | null;
  readonly stage0Report?: Stage0PixelReport | null;
  readonly observation?: HarvestObservationRecord | null;
  readonly elementIndex?: number;
  readonly cropRecipe?: HarvestCropRecipe;
  readonly harvestCard?: HarvestReferenceCard | null;
  readonly tags?: readonly string[];
}

function drawerOriginFromProvenance(
  provenance: HarvestCardStudioProvenance,
  fallbackTitle: string,
) {
  return {
    surface: provenance.surface,
    canvasId: provenance.canvasId,
    canvasName: provenance.canvasName,
    artboardId: provenance.artboardId,
    artboardTitle: provenance.artboardTitle ?? fallbackTitle,
  };
}

function resolveDrawerPalette(params: DrawerPromotionParams): readonly string[] {
  const fromStage0 = params.stage0Report?.globalPalette ?? [];
  if (fromStage0.length > 0) {
    return fromStage0.slice(0, 16).map((c) => c.toUpperCase());
  }
  const fromDraft = params.draft?.caption.colorPalette ?? [];
  return fromDraft.slice(0, 16).map((c) => c.toUpperCase());
}

/**
 * Promotes a palette snapshot directly from `<ideogram-harvest-drawer>` to `/elements`.
 * Always populates `origin` from `provenance.surface` and attaches `promotedFrom` additively
 * only when a persisted `harvestCard` is provided.
 */
export async function promoteDrawerPaletteToLibrary(
  params: DrawerPromotionParams,
): Promise<ColorPaletteAssetItem> {
  const id = createPaletteItemId('pal-hv');
  const now = new Date().toISOString();
  const colors = resolveDrawerPalette(params);
  const item: ColorPaletteAssetItem = {
    id,
    kind: 'color-palette',
    name: params.title.trim() ? `${params.title.trim()} Palette` : 'Harvest Palette',
    tags: [...(params.tags ?? ['harvest'])],
    canvasScopeId: null,
    origin: drawerOriginFromProvenance(params.provenance, params.title),
    ...(params.harvestCard
      ? { promotedFrom: buildProvenance(params.harvestCard, params.observation) }
      : {}),
    colors,
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };
  await saveSharedPaletteItem(item);
  return item;
}

/**
 * Promotes a style snapshot directly from `<ideogram-harvest-drawer>` to `/elements`.
 */
export async function promoteDrawerStyleToLibrary(
  params: DrawerPromotionParams,
): Promise<StylePaletteAssetItem | null> {
  let sourceDraft: IdeogramFormDraft | null = params.draft ?? null;
  if (params.observation) {
    const obsWithColor =
      params.stage0Report && params.harvestCard
        ? applyMeasuredPalettesToObservation(params.harvestCard, params.observation)
        : params.observation.observation;
    sourceDraft = projectExtractionToIdeogramDraft(obsWithColor, createEmptyBaseDraft());
  }
  if (!sourceDraft) return null;

  const id = createPaletteItemId('sty-hv');
  const now = new Date().toISOString();
  const item: StylePaletteAssetItem = {
    id,
    kind: 'style',
    name: params.title.trim() ? `${params.title.trim()} Style` : 'Harvest Style',
    tags: [...(params.tags ?? ['harvest'])],
    canvasScopeId: null,
    origin: drawerOriginFromProvenance(params.provenance, params.title),
    ...(params.harvestCard
      ? { promotedFrom: buildProvenance(params.harvestCard, params.observation) }
      : {}),
    styleBranch: sourceDraft.caption.styleBranch,
    aesthetics: sourceDraft.caption.aesthetics,
    lighting: sourceDraft.caption.lighting,
    photo: sourceDraft.caption.photo,
    medium: sourceDraft.caption.medium,
    artStyle: sourceDraft.caption.artStyle,
    colorPalette:
      sourceDraft.caption.colorPalette.length > 0
        ? sourceDraft.caption.colorPalette
        : resolveDrawerPalette(params),
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };
  await saveSharedPaletteItem(item);
  return item;
}

/**
 * Promotes a background snapshot directly from `<ideogram-harvest-drawer>` to `/elements`.
 */
export async function promoteDrawerBackgroundToLibrary(
  params: DrawerPromotionParams,
): Promise<BackgroundPaletteAssetItem | null> {
  let background = params.draft?.caption.background ?? '';
  if (params.observation) {
    const projected = projectExtractionToIdeogramDraft(
      params.observation.observation,
      createEmptyBaseDraft(),
    );
    if (projected.caption.background) background = projected.caption.background;
  }
  if (!background.trim()) return null;

  const id = createPaletteItemId('bg-hv');
  const now = new Date().toISOString();
  const item: BackgroundPaletteAssetItem = {
    id,
    kind: 'background',
    name: params.title.trim() ? `${params.title.trim()} Background` : 'Harvest Background',
    tags: [...(params.tags ?? ['harvest'])],
    canvasScopeId: null,
    origin: drawerOriginFromProvenance(params.provenance, params.title),
    ...(params.harvestCard
      ? { promotedFrom: buildProvenance(params.harvestCard, params.observation) }
      : {}),
    background,
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };
  await saveSharedPaletteItem(item);
  return item;
}

/**
 * Promotes an extracted Element from `<ideogram-harvest-drawer>` to `/elements`.
 *
 * - Before **Send to /harvest Board** (`harvestCard == null`): saves metadata-only with
 *   `cropRecipe` omitted and zero `blobs`/`crops` writes so `/elements` never shows broken crops.
 * - After **Send to /harvest Board** (`harvestCard != null`): delegates to
 *   `promoteHarvestElementToLibrary()` for full `cropRecipe` + blob pinning.
 */
export async function promoteDrawerElementToLibrary(
  params: DrawerPromotionParams,
): Promise<ElementPaletteItem | null> {
  if (!params.observation || typeof params.elementIndex !== 'number') return null;

  if (params.harvestCard) {
    return promoteHarvestElementToLibrary({
      card: params.harvestCard,
      obsRec: params.observation,
      elementIndex: params.elementIndex,
      name: params.title,
      tags: params.tags,
      cropRecipe: params.cropRecipe,
    });
  }

  const boxed = listBoxedElements(params.observation.observation);
  const elementPalettes = new Map<number, readonly string[]>();
  for (let i = 0; i < boxed.length; i += 1) {
    const entry = boxed[i]!;
    const measured = params.observation.measuredElementPalettes[i];
    if (measured && measured.length > 0) {
      elementPalettes.set(entry.elementIndex, measured);
    }
  }
  const withColors = injectMeasuredColor(params.observation.observation, {
    globalPalette: params.stage0Report?.globalPalette ?? [],
    elementPalettes,
  }).observation;
  const draft = projectExtractionToIdeogramDraft(withColors, createEmptyBaseDraft());
  const element = draft.caption.elements[params.elementIndex];
  if (!element) return null;

  const id = createPaletteItemId('el-hv');
  const now = new Date().toISOString();
  const item: ElementPaletteItem = {
    id,
    kind: 'element',
    name: params.title.trim() || element.desc.slice(0, 48) || 'Harvest Element',
    tags: [...(params.tags ?? ['harvest'])],
    canvasScopeId: null,
    origin: drawerOriginFromProvenance(params.provenance, params.title),
    element: { ...element, id },
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };
  await saveSharedPaletteItem(item);
  return item;
}

/**
 * Promotes a confirmed `HarvestEntity` cluster into an immutable `/elements` snapshot
 * carrying `entityId`, `sourceCanonicalName`, `sourceDigest`, and bounded visual refs (`<= 3`).
 * Blob pinning is handled centrally by `saveSharedPaletteItem()`.
 */
export async function promoteHarvestEntityToLibrary(params: {
  readonly entity: HarvestEntity;
  readonly cardsById: ReadonlyMap<string, HarvestReferenceCard>;
  readonly obsByHash: ReadonlyMap<string, HarvestObservationRecord>;
  readonly tags?: readonly string[];
}): Promise<SharedPaletteItem> {
  const fields = buildEntitySnapshotFields(params.entity, params.cardsById, params.obsByHash);
  const now = new Date().toISOString();
  const id = createPaletteItemId(`${fields.paletteKind.slice(0, 4)}-hv`);
  const primaryCard = params.cardsById.get(fields.primaryItemId);

  const promotedFrom: HarvestPromotionProvenance = {
    projectId: params.entity.projectId,
    itemId: fields.primaryItemId,
    contentHash: fields.primaryContentHash,
    entityId: params.entity.entityId,
    sourceCanonicalName: fields.name,
    sourceDigest: fields.sourceDigest,
    lastSyncedAt: now,
    pinnedContentHashes: fields.pinnedContentHashes,
    ...(fields.visualRefs[0]?.cropRecipe ? { cropRecipe: fields.visualRefs[0].cropRecipe } : {}),
    promotedAt: now,
  };

  const base = {
    id,
    name: fields.name,
    tags: [...new Set([...(params.tags ?? ['harvest']), params.entity.kind])],
    canvasScopeId: null,
    origin: {
      surface: 'harvest' as const,
      ...(primaryCard ? { artboardTitle: primaryCard.title } : {}),
    },
    promotedFrom,
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };

  const withDefaultRefPlate = (
    refs: readonly import('../schema/harvest-types.js').AssetVisualRef[],
  ) =>
    refs.map((ref, idx) =>
      idx === 0 && !ref.referencePlate
        ? {
            ...ref,
            referencePlate: {
              mode: 'raw-bbox' as const,
              updatedAt: now,
            },
          }
        : ref,
    );

  let item: SharedPaletteItem;
  switch (fields.paletteKind) {
    case 'character': {
      const charItem: CharacterPaletteAssetItem = {
        ...base,
        kind: 'character',
        element: { ...fields.elementDraft, id },
        descriptor: fields.descriptor,
        aliases: fields.aliases,
        visualRefs: withDefaultRefPlate(fields.visualRefs),
      };
      item = charItem;
      break;
    }
    case 'costume': {
      const costumeItem: CostumePaletteAssetItem = {
        ...base,
        kind: 'costume',
        element: { ...fields.elementDraft, id },
        descriptor: fields.descriptor,
        aliases: fields.aliases,
        visualRefs: withDefaultRefPlate(fields.visualRefs),
      };
      item = costumeItem;
      break;
    }
    case 'location': {
      const locItem: LocationPaletteAssetItem = {
        ...base,
        kind: 'location',
        descriptor: fields.descriptor,
        aliases: fields.aliases,
        ...(fields.measuredPalette.length > 0 ? { palette: fields.measuredPalette } : {}),
        visualRefs: fields.visualRefs,
      };
      item = locItem;
      break;
    }
    case 'time_of_day': {
      const todItem: TimeOfDayPaletteAssetItem = {
        ...base,
        kind: 'time_of_day',
        descriptor: fields.descriptor,
      };
      item = todItem;
      break;
    }
    case 'season': {
      const seasonItem: SeasonPaletteAssetItem = {
        ...base,
        kind: 'season',
        descriptor: fields.descriptor,
      };
      item = seasonItem;
      break;
    }
    case 'style': {
      const styleItem: StylePaletteAssetItem = {
        ...base,
        kind: 'style',
        styleBranch: 'photo',
        aesthetics: fields.descriptor,
        lighting: '',
        photo: '',
        medium: '',
        artStyle: '',
        colorPalette: fields.measuredPalette,
      };
      item = styleItem;
      break;
    }
    case 'composition': {
      const compItem: CompositionPaletteAssetItem = {
        ...base,
        kind: 'composition',
        descriptor: fields.descriptor,
        visualRefs: fields.visualRefs,
      };
      item = compItem;
      break;
    }
    case 'element':
    case 'background':
    case 'color-palette': {
      const elItem: ElementPaletteItem = {
        ...base,
        kind: 'element',
        element: { ...fields.elementDraft, id },
        visualRefs: fields.visualRefs,
        ...(fields.visualRefs[0]?.cropRecipe
          ? { cropRecipe: fields.visualRefs[0].cropRecipe }
          : {}),
      };
      item = elItem;
      break;
    }
  }

  await saveSharedPaletteItem(item);
  return item;
}

/**
 * Promotes a card-level world-building sidecar seed (`composition`, `location`,
 * `time_of_day`, `season`) from a Harvest Reference Card into `/elements`.
 */
export async function promoteHarvestSidecarSeedToLibrary(params: {
  readonly card: HarvestReferenceCard;
  readonly obsRec?: HarvestObservationRecord | null;
  readonly kind: 'composition' | 'location' | 'time_of_day' | 'season';
  readonly value: string;
  readonly name?: string;
  readonly tags?: readonly string[];
}): Promise<
  | CompositionPaletteAssetItem
  | LocationPaletteAssetItem
  | TimeOfDayPaletteAssetItem
  | SeasonPaletteAssetItem
> {
  const descriptor = params.value.trim();
  const now = new Date().toISOString();
  const id = createPaletteItemId(`${params.kind.slice(0, 4)}-hv`);
  const supportsRef = params.kind === 'location' || params.kind === 'composition';
  const pinnedHashes = supportsRef ? [params.card.contentHash] : [];

  const base = {
    id,
    name: params.name?.trim() || descriptor.slice(0, 48) || `Harvest ${params.kind}`,
    tags: [...new Set([...(params.tags ?? ['harvest']), params.kind])],
    canvasScopeId: null,
    origin: {
      surface: 'harvest' as const,
      artboardTitle: params.card.title,
    },
    promotedFrom: {
      ...buildProvenance(params.card, params.obsRec),
      ...(pinnedHashes.length > 0 ? { pinnedContentHashes: pinnedHashes } : {}),
    },
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };

  let item:
    | CompositionPaletteAssetItem
    | LocationPaletteAssetItem
    | TimeOfDayPaletteAssetItem
    | SeasonPaletteAssetItem;

  switch (params.kind) {
    case 'composition':
      item = {
        ...base,
        kind: 'composition',
        descriptor,
        visualRefs: [{ contentHash: params.card.contentHash, role: 'primary' }],
      };
      break;
    case 'location':
      item = {
        ...base,
        kind: 'location',
        descriptor,
        aliases: [],
        ...(params.card.stage0Report.globalPalette.length > 0
          ? { palette: params.card.stage0Report.globalPalette.slice(0, 5) }
          : {}),
        visualRefs: [{ contentHash: params.card.contentHash, role: 'primary' }],
      };
      break;
    case 'time_of_day':
      item = { ...base, kind: 'time_of_day', descriptor };
      break;
    case 'season':
      item = { ...base, kind: 'season', descriptor };
      break;
  }

  await saveSharedPaletteItem(item);
  return item;
}
