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
  type HarvestCropRecipe,
  type HarvestObservation,
  type HarvestObservationRecord,
  type HarvestPromotionProvenance,
  type HarvestReferenceCard,
  projectExtractionToIdeogramDraft,
} from '../schema/harvest-types.js';
import type { IdeogramFormDraft, StyleBranch } from '../schema/ideogram-types.js';
import { validateCaptionPayload } from '../schema/ideogram-validator.js';
import { injectMeasuredColor, listBoxedElements } from '../state/harvest-eval-color.js';
import { pinBlobForPaletteItem } from '../state/harvest-storage.js';
import {
  type BackgroundPaletteAssetItem,
  type ColorPaletteAssetItem,
  type ElementPaletteItem,
  type StylePaletteAssetItem,
  saveActiveCanvasSession,
  saveSharedPaletteItem,
} from '../state/workspace-storage.js';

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
  await pinBlobForPaletteItem(params.card.contentHash, id);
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
