/**
 * Instance-scoped, `Signal.Computed`-backed catalog index for `/elements`.
 *
 * Replaces repeated `O(A × (B + G))` scans in `ideogram-generations-app.ts` with a
 * single-pass `O(B + G + A)` inverted index. Holds zero module-level mutable state
 * so concurrent SSR renders remain isolated.
 */
import { Signal } from 'signal-polyfill';
import {
  computeAssetContentDedupeKey,
  computeAssetDedupeKey,
  ELEMENT_KIND_REGISTRY,
  ELEMENT_SUPER_GROUP_REGISTRY,
  ELEMENT_SUPER_GROUPS,
  type ElementSuperGroup,
  SHARED_PALETTE_KINDS,
  type SharedPaletteKind,
} from '../schema/elements-registry.js';
import type {
  MultiBoardCanvasDocument,
  SharedPaletteItem,
  StoredGenerationRecord,
} from './workspace-storage.js';

export interface CatalogBoardUsage {
  readonly canvasId: string;
  readonly canvasName: string;
  readonly artboardId: string;
  readonly artboardTitle: string;
}

export interface CatalogAssetEntry {
  readonly id: string;
  readonly kind: SharedPaletteKind;
  readonly superGroup: ElementSuperGroup;
  readonly item: SharedPaletteItem;
  readonly saved: boolean;
  readonly dedupeKey: string;
  readonly contentDedupeKey: string;
  readonly boardUsages: readonly CatalogBoardUsage[];
  readonly generationIds: readonly string[];
}

export interface ElementsCatalogSnapshot {
  readonly all: readonly CatalogAssetEntry[];
  readonly byId: ReadonlyMap<string, CatalogAssetEntry>;
  readonly byKind: Readonly<Record<SharedPaletteKind, readonly CatalogAssetEntry[]>>;
  readonly bySuperGroup: Readonly<Record<ElementSuperGroup, readonly CatalogAssetEntry[]>>;
  readonly byEntityId: ReadonlyMap<string, readonly CatalogAssetEntry[]>;
  readonly countsByKind: Readonly<Record<SharedPaletteKind, number>>;
  readonly countsBySuperGroup: Readonly<Record<ElementSuperGroup, number>>;
  readonly rebuildMs: number;
}

function emptyByKind(): Record<SharedPaletteKind, CatalogAssetEntry[]> {
  return {
    element: [],
    character: [],
    costume: [],
    background: [],
    location: [],
    time_of_day: [],
    season: [],
    style: [],
    'color-palette': [],
    composition: [],
  };
}

function emptyCountsByKind(): Record<SharedPaletteKind, number> {
  return {
    element: 0,
    character: 0,
    costume: 0,
    background: 0,
    location: 0,
    time_of_day: 0,
    season: 0,
    style: 0,
    'color-palette': 0,
    composition: 0,
  };
}

function emptyBySuperGroup(): Record<ElementSuperGroup, CatalogAssetEntry[]> {
  return {
    subjects: [],
    scene: [],
    look: [],
  };
}

function emptyCountsBySuperGroup(): Record<ElementSuperGroup, number> {
  return {
    subjects: 0,
    scene: 0,
    look: 0,
  };
}

function buildBoardUsageKey(u: CatalogBoardUsage): string {
  return `${u.canvasId}~${u.artboardId}`;
}

export function buildElementsCatalogSnapshot(
  paletteItems: readonly SharedPaletteItem[],
  canvases: readonly MultiBoardCanvasDocument[],
  records: readonly StoredGenerationRecord[],
  options?: { readonly debugTiming?: boolean },
): ElementsCatalogSnapshot {
  const startMs =
    options?.debugTiming && typeof performance !== 'undefined' ? performance.now() : 0;

  // Pass 1: single scan over saved palette items to prepare lookup indexes.
  const savedById = new Map<string, SharedPaletteItem>();
  const savedContentKeys = new Set<string>();
  const savedByContentKey = new Map<string, SharedPaletteItem[]>();

  for (const item of paletteItems) {
    savedById.set(item.id, item);
    const cKey = computeAssetContentDedupeKey(item);
    savedContentKeys.add(cKey);
    const list = savedByContentKey.get(cKey);
    if (list) list.push(item);
    else savedByContentKey.set(cKey, [item]);
  }

  // Pass 2: single scan over canvases & artboards -> inverted board-usage maps.
  const boardUsageByAssetId = new Map<string, Map<string, CatalogBoardUsage>>();
  const boardUsageByContentKey = new Map<string, Map<string, CatalogBoardUsage>>();
  const liveCandidates = new Map<
    string,
    { item: SharedPaletteItem; usages: Map<string, CatalogBoardUsage> }
  >();

  const recordBoardUsage = (
    map: Map<string, Map<string, CatalogBoardUsage>>,
    key: string,
    usage: CatalogBoardUsage,
  ): void => {
    let inner = map.get(key);
    if (!inner) {
      inner = new Map();
      map.set(key, inner);
    }
    inner.set(buildBoardUsageKey(usage), usage);
  };

  for (const canvas of canvases) {
    for (const ab of canvas.artboards) {
      const usage: CatalogBoardUsage = {
        canvasId: canvas.id,
        canvasName: canvas.name,
        artboardId: ab.id,
        artboardTitle: ab.title,
      };
      const linkedPaletteIds = new Set(ab.paletteItemIds);
      const linkedElementContentKeys = new Set<string>();

      for (const palId of ab.paletteItemIds) {
        recordBoardUsage(boardUsageByAssetId, palId, usage);
        const linked = savedById.get(palId);
        if (
          linked &&
          (linked.kind === 'element' || linked.kind === 'character' || linked.kind === 'costume')
        ) {
          const desc = (
            linked.kind === 'element'
              ? linked.element.desc
              : linked.element.desc || linked.descriptor
          )
            .trim()
            .replace(/\s+/g, ' ')
            .toLowerCase();
          if (desc) linkedElementContentKeys.add(`${linked.element.type}:${desc}`);
        }
      }

      // Live elements derived from artboard draft.
      const cap = ab.draft.caption;
      for (let i = 0; i < cap.elements.length; i += 1) {
        const el = cap.elements[i]!;
        if (!el.desc.trim() && !el.text.trim()) continue;
        const synthetic: SharedPaletteItem = {
          id: `live:el:${canvas.id}:${ab.id}:${i}`,
          kind: 'element',
          name:
            el.type === 'text' && el.text.trim()
              ? el.text.trim().slice(0, 60)
              : el.desc.trim().slice(0, 60),
          tags: [],
          canvasScopeId: canvas.id,
          origin: {
            surface: 'boards',
            canvasId: canvas.id,
            canvasName: canvas.name,
            artboardId: ab.id,
            artboardTitle: ab.title,
          },
          createdAt: ab.createdAt,
          updatedAt: ab.updatedAt,
          useCount: 0,
          element: structuredClone(el),
        };
        const cKey = computeAssetContentDedupeKey(synthetic);
        recordBoardUsage(boardUsageByContentKey, cKey, usage);

        // Suppress live-only element duplicate if this artboard already links a matching
        // saved `character` / `costume` / `element` via `paletteItemIds`.
        const normalizedDesc = el.desc.trim().replace(/\s+/g, ' ').toLowerCase();
        const suppressedByLinked =
          linkedPaletteIds.size > 0 && linkedElementContentKeys.has(`${el.type}:${normalizedDesc}`);
        if (!savedContentKeys.has(cKey) && !suppressedByLinked) {
          let entry = liveCandidates.get(cKey);
          if (!entry) {
            entry = { item: synthetic, usages: new Map() };
            liveCandidates.set(cKey, entry);
          }
          entry.usages.set(buildBoardUsageKey(usage), usage);
        }
      }

      // Live color palette
      if (cap.colorPalette.length > 0) {
        const synthetic: SharedPaletteItem = {
          id: `live:col:${canvas.id}:${ab.id}`,
          kind: 'color-palette',
          name: `${ab.title} Palette`,
          tags: [],
          canvasScopeId: canvas.id,
          origin: {
            surface: 'boards',
            canvasId: canvas.id,
            canvasName: canvas.name,
            artboardId: ab.id,
            artboardTitle: ab.title,
          },
          createdAt: ab.createdAt,
          updatedAt: ab.updatedAt,
          useCount: 0,
          colors: [...cap.colorPalette],
        };
        const cKey = computeAssetContentDedupeKey(synthetic);
        recordBoardUsage(boardUsageByContentKey, cKey, usage);
        if (!savedContentKeys.has(cKey)) {
          let entry = liveCandidates.get(cKey);
          if (!entry) {
            entry = { item: synthetic, usages: new Map() };
            liveCandidates.set(cKey, entry);
          }
          entry.usages.set(buildBoardUsageKey(usage), usage);
        }
      }

      // Live style
      if (cap.aesthetics.trim() || cap.lighting.trim() || cap.photo.trim() || cap.artStyle.trim()) {
        const synthetic: SharedPaletteItem = {
          id: `live:sty:${canvas.id}:${ab.id}`,
          kind: 'style',
          name: `${ab.title} Style`,
          tags: [],
          canvasScopeId: canvas.id,
          origin: {
            surface: 'boards',
            canvasId: canvas.id,
            canvasName: canvas.name,
            artboardId: ab.id,
            artboardTitle: ab.title,
          },
          createdAt: ab.createdAt,
          updatedAt: ab.updatedAt,
          useCount: 0,
          styleBranch: cap.styleBranch,
          aesthetics: cap.aesthetics,
          lighting: cap.lighting,
          photo: cap.photo,
          medium: cap.medium,
          artStyle: cap.artStyle,
          colorPalette: [...cap.colorPalette],
        };
        const cKey = computeAssetContentDedupeKey(synthetic);
        recordBoardUsage(boardUsageByContentKey, cKey, usage);
        if (!savedContentKeys.has(cKey)) {
          let entry = liveCandidates.get(cKey);
          if (!entry) {
            entry = { item: synthetic, usages: new Map() };
            liveCandidates.set(cKey, entry);
          }
          entry.usages.set(buildBoardUsageKey(usage), usage);
        }
      }

      // Live background
      if (cap.background.trim()) {
        const synthetic: SharedPaletteItem = {
          id: `live:bg:${canvas.id}:${ab.id}`,
          kind: 'background',
          name: cap.background.trim().slice(0, 60),
          tags: [],
          canvasScopeId: canvas.id,
          origin: {
            surface: 'boards',
            canvasId: canvas.id,
            canvasName: canvas.name,
            artboardId: ab.id,
            artboardTitle: ab.title,
          },
          createdAt: ab.createdAt,
          updatedAt: ab.updatedAt,
          useCount: 0,
          background: cap.background,
        };
        const cKey = computeAssetContentDedupeKey(synthetic);
        recordBoardUsage(boardUsageByContentKey, cKey, usage);
        if (!savedContentKeys.has(cKey)) {
          let entry = liveCandidates.get(cKey);
          if (!entry) {
            entry = { item: synthetic, usages: new Map() };
            liveCandidates.set(cKey, entry);
          }
          entry.usages.set(buildBoardUsageKey(usage), usage);
        }
      }
    }
  }

  // Pass 3: single scan over generation records -> inverted generation-usage map.
  const genUsageByAssetId = new Map<string, Set<string>>();
  for (const rec of records) {
    for (const ref of rec.provenance?.paletteItemsUsed ?? []) {
      let set = genUsageByAssetId.get(ref.id);
      if (!set) {
        set = new Set();
        genUsageByAssetId.set(ref.id, set);
      }
      set.add(rec.id);
    }
  }

  // Assemble final indexed structures.
  const all: CatalogAssetEntry[] = [];
  const byId = new Map<string, CatalogAssetEntry>();
  const byKind = emptyByKind();
  const bySuperGroup = emptyBySuperGroup();
  const byEntityIdMut = new Map<string, CatalogAssetEntry[]>();

  const registerEntry = (entry: CatalogAssetEntry): void => {
    all.push(entry);
    byId.set(entry.id, entry);
    byKind[entry.kind].push(entry);
    bySuperGroup[entry.superGroup].push(entry);
    const entityId = entry.item.promotedFrom?.entityId;
    if (entityId) {
      const list = byEntityIdMut.get(entityId);
      if (list) list.push(entry);
      else byEntityIdMut.set(entityId, [entry]);
    }
  };

  for (const item of paletteItems) {
    const desc = ELEMENT_KIND_REGISTRY[item.kind];
    const dedupeKey = computeAssetDedupeKey(item);
    const contentDedupeKey = computeAssetContentDedupeKey(item);
    const mergedBoards = new Map<string, CatalogBoardUsage>();
    for (const [k, v] of boardUsageByAssetId.get(item.id) ?? []) {
      mergedBoards.set(k, v);
    }
    for (const [k, v] of boardUsageByContentKey.get(contentDedupeKey) ?? []) {
      mergedBoards.set(k, v);
    }
    registerEntry({
      id: item.id,
      kind: item.kind,
      superGroup: desc.superGroup,
      item,
      saved: true,
      dedupeKey,
      contentDedupeKey,
      boardUsages: [...mergedBoards.values()],
      generationIds: [...(genUsageByAssetId.get(item.id) ?? [])],
    });
  }

  for (const [cKey, live] of liveCandidates) {
    const desc = ELEMENT_KIND_REGISTRY[live.item.kind];
    registerEntry({
      id: live.item.id,
      kind: live.item.kind,
      superGroup: desc.superGroup,
      item: live.item,
      saved: false,
      dedupeKey: cKey,
      contentDedupeKey: cKey,
      boardUsages: [...live.usages.values()],
      generationIds: [],
    });
  }

  const countsByKind = emptyCountsByKind();
  for (const k of SHARED_PALETTE_KINDS) {
    countsByKind[k] = byKind[k].length;
  }
  const countsBySuperGroup = emptyCountsBySuperGroup();
  for (const g of ELEMENT_SUPER_GROUPS) {
    countsBySuperGroup[g] = ELEMENT_SUPER_GROUP_REGISTRY[g].kinds.reduce(
      (sum, k) => sum + countsByKind[k],
      0,
    );
  }

  const rebuildMs =
    options?.debugTiming && typeof performance !== 'undefined'
      ? Math.max(0, performance.now() - startMs)
      : 0;

  return {
    all,
    byId,
    byKind,
    bySuperGroup,
    byEntityId: byEntityIdMut,
    countsByKind,
    countsBySuperGroup,
    rebuildMs,
  };
}

/**
 * Per-instance reactive catalog index using `signal-polyfill`.
 * Instantiate once per component/store (never as a module-level singleton).
 */
export class ElementsCatalogIndex {
  readonly paletteItems = new Signal.State<readonly SharedPaletteItem[]>([]);
  readonly canvases = new Signal.State<readonly MultiBoardCanvasDocument[]>([]);
  readonly records = new Signal.State<readonly StoredGenerationRecord[]>([]);
  readonly debugTiming = new Signal.State<boolean>(false);

  readonly snapshot = new Signal.Computed<ElementsCatalogSnapshot>(() =>
    buildElementsCatalogSnapshot(this.paletteItems.get(), this.canvases.get(), this.records.get(), {
      debugTiming: this.debugTiming.get(),
    }),
  );

  update(next: {
    readonly paletteItems?: readonly SharedPaletteItem[];
    readonly canvases?: readonly MultiBoardCanvasDocument[];
    readonly records?: readonly StoredGenerationRecord[];
    readonly debugTiming?: boolean;
  }): void {
    if (next.paletteItems !== undefined) this.paletteItems.set(next.paletteItems);
    if (next.canvases !== undefined) this.canvases.set(next.canvases);
    if (next.records !== undefined) this.records.set(next.records);
    if (next.debugTiming !== undefined) this.debugTiming.set(next.debugTiming);
  }
}
