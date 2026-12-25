/**
 * Pure, SSR-safe helpers that route a single stored generation between the three authoring
 * surfaces (Form Studio `/`, Canvas Studio `/canvas`, Multi-Canvas `/boards`) and describe the
 * board ("artboard") a generation belongs to.
 *
 * Contracts:
 * - Form/Canvas generations always open as a continuation of the same prompt.
 * - Board generations opened in Form/Canvas either continue the originating board prompt (edits
 *   sync back to the artboard) or start a brand-new, unlinked prompt.
 * - A generation can only live on one board. Opening a board generation in a new board (or a
 *   Form/Canvas generation that already lives on a board) always creates a new, unassociated prompt.
 */
import {
  ELEMENT_KIND_REGISTRY,
  type ElementSuperGroup,
  isSharedPaletteKind,
  type SharedPaletteKind,
} from '../schema/elements-registry.js';
import type { IdeogramFormDraft } from '../schema/ideogram-types.js';
import { createStarterBoardArtboard, getArtboardWorldDimensions } from './ideogram-boards-store.js';
import type {
  BoardArtboardRecord,
  MultiBoardCanvasDocument,
  StoredGenerationRecord,
  StudioSurface,
} from './workspace-storage.js';

export type GenerationOpenTargetId = 'origin-board' | 'form' | 'canvas' | 'new-board';
export type BoardContinuationMode = 'continue-on-board' | 'new-prompt';

export interface GenerationOpenTarget {
  readonly id: GenerationOpenTargetId;
  readonly label: string;
  /** `true` for the surface/board where the generation was originally created. */
  readonly isOrigin: boolean;
  /** Board generations opened in Form/Canvas must ask "continue on board" vs "new prompt". */
  readonly requiresContinuationChoice: boolean;
}

export interface BoardLocation {
  readonly canvas: MultiBoardCanvasDocument;
  readonly artboard: BoardArtboardRecord;
}

export interface BoardPromptLinkParams {
  readonly generationId: string | null;
  readonly canvasId: string | null;
  readonly artboardId: string | null;
}

export interface ArtboardFromGenerationPlan {
  readonly artboard: BoardArtboardRecord;
  /** `true` when the generation itself moves onto the new board as its latest render. */
  readonly carriesGeneration: boolean;
  readonly reason: 'continuation' | 'board-origin-new-prompt' | 'already-on-board-new-prompt';
}

export interface BoardCatalogSummary {
  readonly elementCount: number;
  readonly textElementCount: number;
  readonly styleLabel: string;
  readonly sizeLabel: string;
  readonly operation: IdeogramFormDraft['operation'];
}

export function resolveGenerationSurface(record: StoredGenerationRecord): StudioSurface {
  return record.provenance?.surface ?? record.sourceSurface;
}

const SURFACE_TARGET_LABELS: Readonly<Record<'form' | 'canvas', string>> = {
  form: 'Form Studio',
  canvas: 'Canvas Studio',
};

/**
 * Ordered "Open in…" targets for a generation; the originating location is always listed first.
 */
export function listGenerationOpenTargets(
  record: StoredGenerationRecord,
): readonly GenerationOpenTarget[] {
  const surface = resolveGenerationSurface(record);
  const newBoard: GenerationOpenTarget = {
    id: 'new-board',
    label: 'New board',
    isOrigin: false,
    requiresContinuationChoice: false,
  };
  if (surface === 'boards') {
    return [
      {
        id: 'origin-board',
        label: record.provenance?.artboardTitle
          ? `Original board · ${record.provenance.artboardTitle}`
          : 'Original board',
        isOrigin: true,
        requiresContinuationChoice: false,
      },
      {
        id: 'form',
        label: SURFACE_TARGET_LABELS.form,
        isOrigin: false,
        requiresContinuationChoice: true,
      },
      {
        id: 'canvas',
        label: SURFACE_TARGET_LABELS.canvas,
        isOrigin: false,
        requiresContinuationChoice: true,
      },
      newBoard,
    ];
  }
  const other: 'form' | 'canvas' = surface === 'form' ? 'canvas' : 'form';
  return [
    {
      id: surface,
      label: `${SURFACE_TARGET_LABELS[surface]} (original)`,
      isOrigin: true,
      requiresContinuationChoice: false,
    },
    {
      id: other,
      label: SURFACE_TARGET_LABELS[other],
      isOrigin: false,
      requiresContinuationChoice: false,
    },
    newBoard,
  ];
}

export function buildBoardHref(canvasId: string, artboardId?: string | null): string {
  const params = new URLSearchParams({ canvasId });
  if (artboardId) params.set('artboardId', artboardId);
  return `/boards?${params.toString()}`;
}

/**
 * Builds the navigation URL for opening a generation in a surface. Board continuation appends the
 * originating `canvasId` + `artboardId` so Form/Canvas can sync edits back to that artboard.
 */
export function buildGenerationOpenHref(
  record: StoredGenerationRecord,
  target: Exclude<GenerationOpenTargetId, 'new-board'>,
  mode: BoardContinuationMode = 'new-prompt',
): string {
  const canvasId = record.provenance?.canvasId;
  const artboardId = record.provenance?.artboardId;
  if (target === 'origin-board') {
    return canvasId ? buildBoardHref(canvasId, artboardId) : '/boards';
  }
  const params = new URLSearchParams({ generationId: record.id });
  if (
    mode === 'continue-on-board' &&
    resolveGenerationSurface(record) === 'boards' &&
    canvasId &&
    artboardId
  ) {
    params.set('canvasId', canvasId);
    params.set('artboardId', artboardId);
  }
  return `${target === 'form' ? '/' : '/canvas'}?${params.toString()}`;
}

export function readBoardPromptLinkParams(search: string): BoardPromptLinkParams {
  const params = new URLSearchParams(search);
  const clean = (value: string | null): string | null =>
    value && value.trim().length > 0 ? value.trim() : null;
  return {
    generationId: clean(params.get('generationId')),
    canvasId: clean(params.get('canvasId')),
    artboardId: clean(params.get('artboardId')),
  };
}

export function findBoardLocation(
  canvases: readonly MultiBoardCanvasDocument[],
  canvasId: string | null | undefined,
  artboardId: string | null | undefined,
): BoardLocation | null {
  if (!canvasId || !artboardId) return null;
  const canvas = canvases.find((c) => c.id === canvasId);
  const artboard = canvas?.artboards.find((a) => a.id === artboardId);
  return canvas && artboard ? { canvas, artboard } : null;
}

/** Locates the single board that currently holds a generation (origin provenance or latest render). */
export function findBoardHoldingGeneration(
  canvases: readonly MultiBoardCanvasDocument[],
  record: StoredGenerationRecord,
): BoardLocation | null {
  const origin = findBoardLocation(
    canvases,
    record.provenance?.canvasId,
    record.provenance?.artboardId,
  );
  if (origin) return origin;
  for (const canvas of canvases) {
    const artboard = canvas.artboards.find((a) => a.latestGenerationId === record.id);
    if (artboard) return { canvas, artboard };
  }
  return null;
}

/** Every stored generation that belongs to a board, newest first. */
export function collectBoardGenerations(
  canvasId: string,
  artboard: BoardArtboardRecord,
  records: readonly StoredGenerationRecord[],
): readonly StoredGenerationRecord[] {
  return records
    .filter((rec) => {
      if (rec.id === artboard.latestGenerationId) return true;
      const prov = rec.provenance;
      if (!prov?.artboardId || prov.artboardId !== artboard.id) return false;
      return !prov.canvasId || prov.canvasId === canvasId;
    })
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function summarizeBoardDraft(draft: IdeogramFormDraft): BoardCatalogSummary {
  const elements = draft.caption.elements;
  const textElementCount = elements.filter((el) => el.type === 'text').length;
  const branchLabel = draft.caption.styleBranch === 'photo' ? 'Photo' : 'Art style';
  const medium = draft.caption.medium.trim();
  const width = Number.parseInt(draft.generation.width, 10);
  const height = Number.parseInt(draft.generation.height, 10);
  const dims = Number.isFinite(width) && Number.isFinite(height) ? `${width}×${height}` : 'Auto';
  const aspect = draft.generation.aspectPreset;
  return {
    elementCount: elements.length,
    textElementCount,
    styleLabel: medium ? `${branchLabel} · ${medium}` : branchLabel,
    sizeLabel: aspect && aspect !== 'custom' ? `${aspect} · ${dims}` : dims,
    operation: draft.operation,
  };
}

function deriveArtboardTitle(record: StoredGenerationRecord): string {
  if (record.provenance?.artboardTitle) return `${record.provenance.artboardTitle} (copy)`;
  const desc = record.draftAtSubmission.caption.highLevelDescription.trim();
  if (!desc) return `Generation ${record.id.slice(0, 8)}`;
  return desc.length > 42 ? `${desc.slice(0, 41).trimEnd()}…` : desc;
}

/** Places a new artboard to the right of every existing artboard on the target canvas. */
export function nextArtboardPosition(artboards: readonly BoardArtboardRecord[]): {
  readonly x: number;
  readonly y: number;
} {
  if (artboards.length === 0) return { x: 64, y: 64 };
  let maxRight = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  for (const ab of artboards) {
    const dims = getArtboardWorldDimensions(ab.draft);
    maxRight = Math.max(maxRight, ab.x + dims.width);
    minY = Math.min(minY, ab.y);
  }
  return { x: Math.round(maxRight + 40), y: Math.round(minY) };
}

/**
 * Plans the artboard created by "Open in new board", enforcing the one-board-per-generation rule.
 */
export function planArtboardFromGeneration(
  record: StoredGenerationRecord,
  params: {
    readonly existingArtboards: readonly BoardArtboardRecord[];
    readonly holdingBoard: BoardLocation | null;
  },
): ArtboardFromGenerationPlan {
  const surface = resolveGenerationSurface(record);
  const { x, y } = nextArtboardPosition(params.existingArtboards);
  const draft = structuredClone(record.draftAtSubmission);
  const base = createStarterBoardArtboard({
    title: deriveArtboardTitle(record),
    x,
    y,
    draft,
  });
  if (surface === 'boards') {
    return { artboard: base, carriesGeneration: false, reason: 'board-origin-new-prompt' };
  }
  if (params.holdingBoard) {
    return { artboard: base, carriesGeneration: false, reason: 'already-on-board-new-prompt' };
  }
  return {
    artboard: {
      ...base,
      latestGenerationId: record.id,
      latestImageUrl: record.imageDataUrl ?? record.introspection.imageUrl,
      latestSeed: record.introspection.seed,
    },
    carriesGeneration: true,
    reason: 'continuation',
  };
}

export type ElementsSectionTab = 'generations' | 'boards' | ElementSuperGroup;

export type ElementsTab = ElementsSectionTab | 'elements' | 'colors' | 'styles' | 'backgrounds';

export interface ParsedElementsRouteQuery {
  readonly section: ElementsSectionTab;
  readonly kind: SharedPaletteKind | null;
}

const LEGACY_TAB_MAP: Readonly<Record<string, ParsedElementsRouteQuery>> = {
  generations: { section: 'generations', kind: null },
  boards: { section: 'boards', kind: null },
  subjects: { section: 'subjects', kind: null },
  scene: { section: 'scene', kind: null },
  look: { section: 'look', kind: null },
  elements: { section: 'subjects', kind: 'element' },
  colors: { section: 'look', kind: 'color-palette' },
  styles: { section: 'look', kind: 'style' },
  backgrounds: { section: 'scene', kind: 'background' },
};

/**
 * Parses `/elements?tab=...&kind=...` consistently across SSR (`api-handler.ts`)
 * and client hydration (`ideogram-generations-app.ts`).
 * A valid `?kind=` always derives its owning super-group and overrides `?tab=`.
 */
export function parseElementsRouteQuery(
  params: URLSearchParams | { get(name: string): string | null },
): ParsedElementsRouteQuery {
  const rawKind = params.get('kind');
  if (rawKind && isSharedPaletteKind(rawKind)) {
    return {
      section: ELEMENT_KIND_REGISTRY[rawKind].superGroup,
      kind: rawKind,
    };
  }
  const rawTab = params.get('tab');
  if (rawTab && rawTab in LEGACY_TAB_MAP) {
    return LEGACY_TAB_MAP[rawTab]!;
  }
  return { section: 'generations', kind: null };
}

export type ElementsEntityRef =
  | { readonly kind: 'generation'; readonly id: string }
  | { readonly kind: 'board'; readonly canvasId: string; readonly artboardId?: string }
  | { readonly kind: 'asset'; readonly id: string };

/** Stable in-page key for any `/elements` listing (used for backlinks and `?focus=`). */
export function buildElementsEntityKey(ref: ElementsEntityRef): string {
  if (ref.kind === 'board') {
    return ref.artboardId ? `board:${ref.canvasId}~${ref.artboardId}` : `board:${ref.canvasId}`;
  }
  return `${ref.kind}:${ref.id}`;
}

export function parseElementsEntityKey(raw: string | null | undefined): ElementsEntityRef | null {
  if (!raw) return null;
  const sep = raw.indexOf(':');
  if (sep <= 0) return null;
  const kind = raw.slice(0, sep);
  const rest = raw.slice(sep + 1);
  if (!rest) return null;
  if (kind === 'generation' || kind === 'asset') return { kind, id: rest };
  if (kind === 'board') {
    const tilde = rest.indexOf('~');
    if (tilde < 0) return { kind, canvasId: rest };
    if (tilde === 0 || tilde === rest.length - 1) return null;
    return { kind, canvasId: rest.slice(0, tilde), artboardId: rest.slice(tilde + 1) };
  }
  return null;
}

export function buildElementsHref(
  tab: ElementsTab,
  ref?: ElementsEntityRef,
  kind?: SharedPaletteKind | null,
): string {
  const params = new URLSearchParams({ tab });
  if (kind) params.set('kind', kind);
  if (ref) params.set('focus', buildElementsEntityKey(ref));
  return `/elements?${params.toString()}`;
}

export function buildCanvasProHref(params?: {
  readonly generationId?: string | null;
  readonly canvasId?: string | null;
  readonly artboardId?: string | null;
}): string {
  const search = new URLSearchParams();
  if (params?.generationId) search.set('generationId', params.generationId);
  if (params?.canvasId) search.set('canvasId', params.canvasId);
  if (params?.artboardId) search.set('artboardId', params.artboardId);
  const qs = search.toString();
  return qs ? `/canvas-pro?${qs}` : '/canvas-pro';
}

export function buildBoardsProHref(canvasId?: string | null, artboardId?: string | null): string {
  const search = new URLSearchParams();
  if (canvasId) search.set('canvasId', canvasId);
  if (artboardId) search.set('artboardId', artboardId);
  const qs = search.toString();
  return qs ? `/boards-pro?${qs}` : '/boards-pro';
}
