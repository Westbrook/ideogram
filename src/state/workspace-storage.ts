/**
 * SSR-safe browser persistence service for:
 * 1. Saved Ideogram 4.6 Dev JSON prompts (`saved_prompts` IndexedDB store, `localStorage` fallback)
 * 2. Shared image generations archive (`generations` IndexedDB store, shared across `/` and `/canvas`)
 * 3. Stateful Canvas Studio UI layout & progressive-disclosure preferences
 *
 * Never reads `window`, `document`, `indexedDB`, or `localStorage` at module evaluation time.
 */

import {
  computeSeedDescriptorHash,
  ELEMENT_KIND_REGISTRY,
  extractItemVisualRefs,
  extractPinnedContentHashes,
  type ForkProvenance,
  isSharedPaletteKind,
  type SharedPaletteKind,
} from '../schema/elements-registry.js';
import type {
  AssetVisualRef,
  HarvestCropRecipe,
  HarvestPromotionProvenance,
} from '../schema/harvest-types.js';
import type {
  ElementFormDraft,
  IdeogramFormDraft,
  IdeogramIntrospectionPackage,
  StyleBranch,
} from '../schema/ideogram-types.js';
import type { OllamaServiceStatus } from '../server/ollama-client.js';
import type { StudioAppearancePreference } from '../theme/studio-theme.js';
import type { AbstractFrameMeta, TabletopSectionRecord } from './abstract-scene-model.js';
import { artboardContentKey } from './board-canvas-merge.js';
import { updateUiPrefsCookieInBrowser } from './ui-prefs-cookie.js';

export type { ForkProvenance, SharedPaletteKind } from '../schema/elements-registry.js';

export type AppliedSeedSyncState = 'synced' | 'diverged' | 'stale';

export interface AppliedSeedLedgerEntry {
  readonly seedId: string;
  readonly kind: SharedPaletteKind;
  readonly mode: 'element' | 'modifier';
  readonly targetElementId?: string;
  readonly appliedName: string;
  readonly appliedDescriptor: string;
  readonly appliedPalette?: readonly string[];
  readonly appliedUpdatedAt: string;
  readonly syncState: AppliedSeedSyncState;
}

export type StudioSurface = 'form' | 'canvas' | 'boards';
export type SharedPaletteOriginSurface = StudioSurface | 'harvest';

export interface IdeogramGenerationsInitialBootstrap {
  readonly initialSurface?: 'all' | StudioSurface;
  readonly initialSection?:
    | 'generations'
    | 'boards'
    | 'subjects'
    | 'scene'
    | 'look'
    | 'elements'
    | 'colors'
    | 'styles'
    | 'backgrounds';
  readonly initialKind?: SharedPaletteKind | null;
  readonly initialQuery?: string;
  /** In-page entity to scroll to and highlight (`generation:<id>`, `board:<canvasId>~<artboardId>`, `asset:<id>`). */
  readonly initialFocus?: string;
  readonly ollamaStatus?: OllamaServiceStatus;
}

export interface SavedPromptRecord {
  readonly id: string;
  readonly title: string;
  readonly operation: IdeogramFormDraft['operation'];
  readonly draft: IdeogramFormDraft;
  readonly compactPrompt: string;
  readonly prettyPrompt: string;
  readonly compactChars: number;
  readonly estimatedTokens: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SavePromptInput {
  readonly id?: string;
  readonly title: string;
  readonly draft: IdeogramFormDraft;
  readonly compactPrompt: string;
  readonly prettyPrompt: string;
  readonly compactChars: number;
  readonly estimatedTokens: number;
}

export interface SharedPaletteOrigin {
  readonly surface: SharedPaletteOriginSurface;
  readonly canvasId?: string;
  readonly canvasName?: string;
  readonly artboardId?: string;
  readonly artboardTitle?: string;
}

export interface SharedPaletteItemBase {
  readonly id: string;
  readonly kind: SharedPaletteKind;
  readonly name: string;
  readonly tags: readonly string[];
  /** `null` means available globally across all canvases & surfaces; string pins it to a specific canvas's palette. */
  readonly canvasScopeId: string | null;
  readonly origin: SharedPaletteOrigin;
  /** Immutable promotion provenance when promoted from `/harvest`. */
  readonly promotedFrom?: HarvestPromotionProvenance;
  /** Lineage when forked to preserve an older seed version for diverging consumers. */
  readonly forkedFrom?: ForkProvenance;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly useCount: number;
}

export interface ElementPaletteItem extends SharedPaletteItemBase {
  readonly kind: 'element';
  readonly element: ElementFormDraft;
  /** Versioned crop recipe pointing to `ideogram-harvest-v1` `crops` (metadata-only, no base64 bloat). */
  readonly cropRecipe?: HarvestCropRecipe;
  /** Bounded metadata-only visual references (`<= 3`, ranked by crop quality). */
  readonly visualRefs?: readonly AssetVisualRef[];
}

export interface CharacterPaletteAssetItem extends SharedPaletteItemBase {
  readonly kind: 'character';
  readonly element: ElementFormDraft;
  readonly descriptor: string;
  readonly aliases: readonly string[];
  readonly visualRefs?: readonly AssetVisualRef[];
}

export interface CostumePaletteAssetItem extends SharedPaletteItemBase {
  readonly kind: 'costume';
  readonly element: ElementFormDraft;
  readonly descriptor: string;
  readonly aliases: readonly string[];
  readonly visualRefs?: readonly AssetVisualRef[];
}

export interface LocationPaletteAssetItem extends SharedPaletteItemBase {
  readonly kind: 'location';
  readonly descriptor: string;
  readonly aliases: readonly string[];
  readonly palette?: readonly string[];
  readonly visualRefs?: readonly AssetVisualRef[];
}

export interface CompositionPaletteAssetItem extends SharedPaletteItemBase {
  readonly kind: 'composition';
  readonly descriptor: string;
  readonly visualRefs?: readonly AssetVisualRef[];
}

export interface TimeOfDayPaletteAssetItem extends SharedPaletteItemBase {
  readonly kind: 'time_of_day';
  readonly descriptor: string;
}

export interface SeasonPaletteAssetItem extends SharedPaletteItemBase {
  readonly kind: 'season';
  readonly descriptor: string;
}

export interface ColorPaletteAssetItem extends SharedPaletteItemBase {
  readonly kind: 'color-palette';
  readonly colors: readonly string[];
}

export interface StylePaletteAssetItem extends SharedPaletteItemBase {
  readonly kind: 'style';
  readonly styleBranch: StyleBranch;
  readonly aesthetics: string;
  readonly lighting: string;
  readonly photo: string;
  readonly medium: string;
  readonly artStyle: string;
  readonly colorPalette: readonly string[];
}

export interface BackgroundPaletteAssetItem extends SharedPaletteItemBase {
  readonly kind: 'background';
  readonly background: string;
}

export type SharedPaletteItem =
  | ElementPaletteItem
  | CharacterPaletteAssetItem
  | CostumePaletteAssetItem
  | LocationPaletteAssetItem
  | CompositionPaletteAssetItem
  | TimeOfDayPaletteAssetItem
  | SeasonPaletteAssetItem
  | ColorPaletteAssetItem
  | StylePaletteAssetItem
  | BackgroundPaletteAssetItem;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type SharedPaletteItemInput = DistributiveOmit<
  SharedPaletteItem,
  'id' | 'createdAt' | 'updatedAt' | 'useCount'
> & {
  readonly id?: string;
  readonly createdAt?: string;
  readonly useCount?: number;
};

export interface GenerationPaletteReference {
  readonly id: string;
  readonly kind: SharedPaletteKind;
  readonly name: string;
  readonly colors?: readonly string[];
}

export interface GenerationProvenanceMeta {
  readonly surface: StudioSurface;
  readonly canvasId?: string;
  readonly canvasName?: string;
  readonly artboardId?: string;
  readonly artboardTitle?: string;
  readonly paletteItemsUsed: readonly GenerationPaletteReference[];
  readonly colorsUsed: readonly string[];
  readonly paletteColorsUsed: readonly string[];
}

export interface StoredGenerationRecord {
  readonly id: string;
  readonly sourceSurface: StudioSurface;
  readonly introspection: IdeogramIntrospectionPackage;
  readonly draftAtSubmission: IdeogramFormDraft;
  readonly imageDataUrl: string | null;
  readonly createdAt: string;
  readonly provenance?: GenerationProvenanceMeta;
}

export interface BoardArtboardRecord {
  readonly id: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly draft: IdeogramFormDraft;
  readonly tags: readonly string[];
  readonly latestGenerationId: string | null;
  readonly latestImageUrl: string | null;
  readonly latestSeed: number | null;
  readonly paletteItemIds: readonly string[];
  readonly appliedSeeds?: readonly AppliedSeedLedgerEntry[];
  readonly remixedFromArtboardId?: string;
  readonly abstractMeta?: AbstractFrameMeta;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MultiBoardCanvasDocument {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly artboards: readonly BoardArtboardRecord[];
  readonly sections?: readonly TabletopSectionRecord[];
  readonly viewport: {
    readonly zoom: number;
    readonly panX: number;
    readonly panY: number;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type LeftPanelDisclosureMode = 'expanded' | 'rail';
export type InspectorDockOrientation = 'right' | 'bottom';

export interface CanvasUiPreferences {
  readonly appearance: StudioAppearancePreference;
  readonly leftPanelMode: LeftPanelDisclosureMode;
  readonly leftSplitPct: number;
  readonly leftOpenSections: readonly string[];
  readonly inspectorDock: InspectorDockOrientation;
  readonly inspectorRightSplitPct: number;
  readonly inspectorBottomSplitPct: number;
  readonly inspectorCollapsed: boolean;
  readonly inspectorTab: 'design' | 'envelope' | 'json';
  readonly debugUiEnabled: boolean;
  readonly referenceStripHeightPx: number;
  readonly showBBoxTags: boolean;
  readonly showTextPreview: boolean;
  readonly autoProposeNormalization: boolean;
}

export const DEFAULT_CANVAS_UI_PREFERENCES: CanvasUiPreferences = Object.freeze({
  appearance: 'auto',
  leftPanelMode: 'expanded',
  leftSplitPct: 16,
  leftOpenSections: Object.freeze(['grammar', 'elements']),
  inspectorDock: 'right',
  inspectorRightSplitPct: 72,
  inspectorBottomSplitPct: 60,
  inspectorCollapsed: false,
  inspectorTab: 'design',
  debugUiEnabled: false,
  referenceStripHeightPx: 184,
  showBBoxTags: true,
  showTextPreview: true,
  autoProposeNormalization: true,
});

export interface BoardsUiPreferences {
  readonly leftSplitPct: number;
  readonly leftPanelMode: LeftPanelDisclosureMode;
  readonly leftActiveTab: 'artboards' | 'palette';
  readonly inspectorRightSplitPct: number;
  readonly inspectorCollapsed: boolean;
  readonly showBBoxOverlays: boolean;
}

export const DEFAULT_BOARDS_UI_PREFERENCES: BoardsUiPreferences = Object.freeze({
  leftSplitPct: 20,
  leftPanelMode: 'expanded',
  leftActiveTab: 'artboards',
  inspectorRightSplitPct: 70,
  inspectorCollapsed: false,
  showBBoxOverlays: true,
});

export interface PersistedReferenceAssetMeta {
  readonly id: string;
  readonly label: string;
  readonly fileName: string;
  readonly imageUrl: string;
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sourceKind: 'generation' | 'upload' | 'sample';
  readonly roles: readonly ('plate' | 'edit-source' | 'style-ref' | 'character-ref')[];
  readonly extractedPalette: readonly string[];
  readonly linkedFrameId?: string;
}

export interface ActiveCanvasSessionRecord {
  readonly version: 1;
  readonly savedAt: string;
  readonly presetId: string;
  readonly draft: IdeogramFormDraft;
  readonly activeFrameId: string | null;
  readonly activeSavedPromptId: string | null;
  readonly selectionKind: 'scene' | 'style' | 'background' | 'element';
  readonly selectedElementId: string | null;
  readonly inspectorTab: 'design' | 'envelope' | 'json';
  readonly placeholderOverride: 'auto' | 'force-show' | 'force-hide';
  readonly deconstructionMode:
    | 'ghost-deconstruct'
    | 'split-compare'
    | 'raw-placeholder'
    | 'wireframe-only';
  readonly referenceAssets: readonly PersistedReferenceAssetMeta[];
  readonly abstractMeta?: AbstractFrameMeta;
  readonly appliedSeeds?: readonly AppliedSeedLedgerEntry[];
}

const DB_NAME = 'ideogram-studio-workspace';
const DB_VERSION = 2;
const STORE_PROMPTS = 'saved_prompts';
const STORE_GENERATIONS = 'generations';
const STORE_ASSET_PALETTE = 'asset_palette';
const STORE_MULTI_CANVASES = 'multi_canvases';

const LS_PROMPTS_KEY = 'ideogram:saved-prompts:v1';
const LS_GENERATIONS_KEY = 'ideogram:generations:v1';
const LS_PALETTE_KEY = 'ideogram:asset-palette:v1';
const LS_MULTI_CANVASES_KEY = 'ideogram:multi-canvases:v1';
const LS_ACTIVE_BOARD_CANVAS_KEY = 'ideogram:active-board-canvas-id:v1';
const LS_UI_PREFS_KEY = 'ideogram:canvas-ui-prefs:v1';
const LS_BOARDS_UI_PREFS_KEY = 'ideogram:boards-ui-prefs:v1';
const LS_ACTIVE_SESSION_KEY = 'ideogram:canvas-active-session:v1';
const SYNC_CHANNEL_NAME = 'ideogram-workspace-sync';

const MAX_STORED_GENERATIONS = 64;
const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024;

export type WorkspaceSyncTopic =
  | 'prompts'
  | 'generations'
  | 'preferences'
  | 'session'
  | 'palette'
  | 'boards';

let openDbPromise: Promise<IDBDatabase | null> | undefined;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

function openWorkspaceDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (!openDbPromise) {
    openDbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_PROMPTS)) {
            db.createObjectStore(STORE_PROMPTS, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_GENERATIONS)) {
            db.createObjectStore(STORE_GENERATIONS, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_ASSET_PALETTE)) {
            db.createObjectStore(STORE_ASSET_PALETTE, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_MULTI_CANVASES)) {
            db.createObjectStore(STORE_MULTI_CANVASES, { keyPath: 'id' });
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            openDbPromise = undefined;
          };
          resolve(db);
        };
        request.onerror = () => {
          openDbPromise = undefined;
          resolve(null);
        };
        request.onblocked = () => {
          openDbPromise = undefined;
          resolve(null);
        };
      } catch {
        openDbPromise = undefined;
        resolve(null);
      }
    });
  }
  return openDbPromise;
}

const WORKSPACE_MUTATION_LOCK_NAME = 'ideogram-workspace-mutation';
let fallbackLockChain: Promise<void> = Promise.resolve();

/**
 * Serializes mutating workspace writes across tabs using Web Locks API when available,
 * with a sequential in-process promise queue fallback for SSR/Node/test contexts.
 * Public mutators acquire this lock; internal `*InTx` helpers must never call it.
 */
export async function withWorkspaceMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  if (
    typeof navigator !== 'undefined' &&
    navigator !== null &&
    'locks' in navigator &&
    typeof navigator.locks?.request === 'function'
  ) {
    return navigator.locks.request(WORKSPACE_MUTATION_LOCK_NAME, async () => fn());
  }
  const previous = fallbackLockChain;
  let release!: () => void;
  fallbackLockChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

export function broadcastWorkspaceChange(topic: WorkspaceSyncTopic): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    channel.postMessage({ topic, at: Date.now() });
    channel.close();
  } catch {
    // Ignore restricted context errors
  }
}

export function subscribeWorkspaceStorageChanges(
  listener: (topic: WorkspaceSyncTopic) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      channel.onmessage = (ev: MessageEvent<{ readonly topic?: WorkspaceSyncTopic }>) => {
        if (ev.data?.topic) {
          listener(ev.data.topic);
        }
      };
    }
  } catch {
    channel = null;
  }

  const onStorage = (ev: StorageEvent): void => {
    if (ev.key === LS_PROMPTS_KEY) listener('prompts');
    else if (ev.key === LS_GENERATIONS_KEY) listener('generations');
    else if (ev.key === LS_UI_PREFS_KEY || ev.key === LS_BOARDS_UI_PREFS_KEY)
      listener('preferences');
    else if (ev.key === LS_PALETTE_KEY) listener('palette');
    else if (ev.key === LS_MULTI_CANVASES_KEY) listener('boards');
    else if (ev.key === LS_ACTIVE_SESSION_KEY) listener('session');
  };
  window.addEventListener('storage', onStorage);

  return () => {
    window.removeEventListener('storage', onStorage);
    channel?.close();
  };
}

function idbGet<T>(db: IDBDatabase, storeName: string, id: string): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(id);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
  });
}

function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise<T[]>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
  });
}

function idbPut<T>(db: IDBDatabase, storeName: string, record: T): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
  });
}

function idbDelete(db: IDBDatabase, storeName: string, id: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
  });
}

function readLsArray<T>(key: string): T[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeLsArray<T>(key: string, items: readonly T[]): void {
  if (!hasLocalStorage()) return;
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore quota errors
  }
}

function createPromptId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `prompt_${Date.now().toString(36)}_${rand}`;
}

export async function listSavedPrompts(): Promise<readonly SavedPromptRecord[]> {
  const db = await openWorkspaceDb();
  let records: SavedPromptRecord[];
  if (db) {
    try {
      records = await idbGetAll<SavedPromptRecord>(db, STORE_PROMPTS);
    } catch {
      records = readLsArray<SavedPromptRecord>(LS_PROMPTS_KEY);
    }
  } else {
    records = readLsArray<SavedPromptRecord>(LS_PROMPTS_KEY);
  }
  return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function savePromptToStorage(input: SavePromptInput): Promise<SavedPromptRecord> {
  const now = new Date().toISOString();
  const existing = await listSavedPrompts();
  const prior = input.id ? existing.find((item) => item.id === input.id) : undefined;
  const cleanTitle = input.title.trim() || 'Untitled Ideogram Prompt';

  const record: SavedPromptRecord = {
    id: prior?.id ?? input.id ?? createPromptId(),
    title: cleanTitle,
    operation: input.draft.operation,
    draft: structuredClone(input.draft),
    compactPrompt: input.compactPrompt,
    prettyPrompt: input.prettyPrompt,
    compactChars: input.compactChars,
    estimatedTokens: input.estimatedTokens,
    createdAt: prior?.createdAt ?? now,
    updatedAt: now,
  };

  const db = await openWorkspaceDb();
  if (db) {
    try {
      await idbPut(db, STORE_PROMPTS, record);
    } catch {
      const next = [record, ...existing.filter((item) => item.id !== record.id)];
      writeLsArray(LS_PROMPTS_KEY, next);
    }
  } else {
    const next = [record, ...existing.filter((item) => item.id !== record.id)];
    writeLsArray(LS_PROMPTS_KEY, next);
  }

  broadcastWorkspaceChange('prompts');
  return record;
}

export async function deleteSavedPromptFromStorage(id: string): Promise<void> {
  const db = await openWorkspaceDb();
  if (db) {
    try {
      await idbDelete(db, STORE_PROMPTS, id);
    } catch {
      // Fall through to localStorage cleanup
    }
  }
  if (hasLocalStorage()) {
    const remaining = readLsArray<SavedPromptRecord>(LS_PROMPTS_KEY).filter(
      (item) => item.id !== id,
    );
    writeLsArray(LS_PROMPTS_KEY, remaining);
  }
  broadcastWorkspaceChange('prompts');
}

async function fetchImageDataAndBlob(
  imageUrl: string,
): Promise<{ readonly dataUrl: string | null; readonly blob: Blob | null }> {
  if (typeof fetch === 'undefined' || typeof FileReader === 'undefined') {
    return { dataUrl: null, blob: null };
  }
  if (imageUrl.startsWith('data:')) {
    return { dataUrl: imageUrl, blob: null };
  }
  try {
    const resp = await fetch(imageUrl);
    if (!resp.ok) return { dataUrl: null, blob: null };
    const blob = await resp.blob();
    if (blob.size <= 0 || blob.size > MAX_INLINE_IMAGE_BYTES) {
      return { dataUrl: null, blob: null };
    }
    const dataUrl = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
    return { dataUrl, blob };
  } catch {
    return { dataUrl: null, blob: null };
  }
}

export async function listStoredGenerations(): Promise<readonly StoredGenerationRecord[]> {
  const db = await openWorkspaceDb();
  let records: StoredGenerationRecord[];
  if (db) {
    try {
      records = await idbGetAll<StoredGenerationRecord>(db, STORE_GENERATIONS);
    } catch {
      records = readLsArray<StoredGenerationRecord>(LS_GENERATIONS_KEY);
    }
  } else {
    records = readLsArray<StoredGenerationRecord>(LS_GENERATIONS_KEY);
  }
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function extractDraftColors(draft: IdeogramFormDraft): readonly string[] {
  const seen = new Set<string>();
  const colors: string[] = [];
  const push = (hex: string) => {
    const clean = hex.trim().toUpperCase();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    colors.push(clean);
  };
  for (const hex of draft.caption.colorPalette) push(hex);
  for (const el of draft.caption.elements) {
    for (const hex of el.colorPalette) push(hex);
  }
  return colors;
}

export async function archiveGenerationToStorage(
  introspection: IdeogramIntrospectionPackage,
  draftAtSubmission: IdeogramFormDraft,
  sourceSurface: StudioSurface,
  provenance?: Partial<GenerationProvenanceMeta>,
): Promise<StoredGenerationRecord> {
  const { dataUrl: imageDataUrl, blob: fetchedBlob } = await fetchImageDataAndBlob(
    introspection.imageUrl,
  );
  const colorsUsed = provenance?.colorsUsed ?? extractDraftColors(draftAtSubmission);
  const resolvedProvenance: GenerationProvenanceMeta = {
    surface: provenance?.surface ?? sourceSurface,
    canvasId: provenance?.canvasId,
    canvasName: provenance?.canvasName,
    artboardId: provenance?.artboardId,
    artboardTitle: provenance?.artboardTitle,
    paletteItemsUsed: provenance?.paletteItemsUsed ?? [],
    colorsUsed,
    paletteColorsUsed: provenance?.paletteColorsUsed ?? [],
  };
  const record: StoredGenerationRecord = {
    id: introspection.imageId,
    sourceSurface,
    introspection: structuredClone(introspection),
    draftAtSubmission: structuredClone(draftAtSubmission),
    imageDataUrl,
    createdAt: introspection.completedAt || new Date().toISOString(),
    provenance: resolvedProvenance,
  };

  const db = await openWorkspaceDb();
  const existing = await listStoredGenerations();
  let usedIdb = false;
  const overflowIds: string[] = [];
  if (db) {
    try {
      await idbPut(db, STORE_GENERATIONS, record);
      const overflow = existing
        .filter((item) => item.id !== record.id)
        .slice(MAX_STORED_GENERATIONS - 1);
      for (const stale of overflow) {
        await idbDelete(db, STORE_GENERATIONS, stale.id);
        overflowIds.push(stale.id);
      }
      usedIdb = true;
    } catch {
      const compactRecord = { ...record, imageDataUrl: null };
      const next = [compactRecord, ...existing.filter((item) => item.id !== record.id)].slice(
        0,
        16,
      );
      writeLsArray(LS_GENERATIONS_KEY, next);
    }
  } else {
    const next = [record, ...existing.filter((item) => item.id !== record.id)].slice(0, 12);
    writeLsArray(LS_GENERATIONS_KEY, next);
  }

  broadcastWorkspaceChange('generations');

  if (usedIdb && typeof indexedDB !== 'undefined') {
    void import('../harvest/harvest-generation-sync.js')
      .then((m) => {
        m.enqueueGenerationSnapshot(record, fetchedBlob);
        if (overflowIds.length > 0) {
          return m.markGenerationSnapshotsEvicted(overflowIds);
        }
        return undefined;
      })
      .catch(() => undefined);
  }

  return record;
}

export async function deleteStoredGenerationFromStorage(id: string): Promise<void> {
  const db = await openWorkspaceDb();
  if (db) {
    try {
      await idbDelete(db, STORE_GENERATIONS, id);
    } catch {
      // Fall through to localStorage cleanup
    }
  }
  if (hasLocalStorage()) {
    const remaining = readLsArray<StoredGenerationRecord>(LS_GENERATIONS_KEY).filter(
      (item) => item.id !== id,
    );
    writeLsArray(LS_GENERATIONS_KEY, remaining);
  }
  broadcastWorkspaceChange('generations');

  if (db && typeof indexedDB !== 'undefined') {
    void import('../harvest/harvest-generation-sync.js')
      .then((m) => m.deleteGenerationSnapshot(id))
      .catch(() => undefined);
  }
}

export function loadCanvasUiPreferences(): CanvasUiPreferences {
  if (!hasLocalStorage()) return DEFAULT_CANVAS_UI_PREFERENCES;
  try {
    const raw = localStorage.getItem(LS_UI_PREFS_KEY);
    if (!raw) return DEFAULT_CANVAS_UI_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<CanvasUiPreferences>;
    return Object.freeze({
      appearance:
        parsed.appearance === 'dark' ||
        parsed.appearance === 'light' ||
        parsed.appearance === 'auto'
          ? parsed.appearance
          : DEFAULT_CANVAS_UI_PREFERENCES.appearance,
      leftPanelMode:
        parsed.leftPanelMode === 'rail' || parsed.leftPanelMode === 'expanded'
          ? parsed.leftPanelMode
          : DEFAULT_CANVAS_UI_PREFERENCES.leftPanelMode,
      leftSplitPct:
        typeof parsed.leftSplitPct === 'number' && Number.isFinite(parsed.leftSplitPct)
          ? Math.max(11, Math.min(34, parsed.leftSplitPct))
          : DEFAULT_CANVAS_UI_PREFERENCES.leftSplitPct,
      leftOpenSections: Array.isArray(parsed.leftOpenSections)
        ? Object.freeze(parsed.leftOpenSections.filter((s): s is string => typeof s === 'string'))
        : DEFAULT_CANVAS_UI_PREFERENCES.leftOpenSections,
      inspectorDock:
        parsed.inspectorDock === 'bottom' || parsed.inspectorDock === 'right'
          ? parsed.inspectorDock
          : DEFAULT_CANVAS_UI_PREFERENCES.inspectorDock,
      inspectorRightSplitPct:
        typeof parsed.inspectorRightSplitPct === 'number' &&
        Number.isFinite(parsed.inspectorRightSplitPct)
          ? Math.max(42, Math.min(84, parsed.inspectorRightSplitPct))
          : DEFAULT_CANVAS_UI_PREFERENCES.inspectorRightSplitPct,
      inspectorBottomSplitPct:
        typeof parsed.inspectorBottomSplitPct === 'number' &&
        Number.isFinite(parsed.inspectorBottomSplitPct)
          ? Math.max(32, Math.min(82, parsed.inspectorBottomSplitPct))
          : DEFAULT_CANVAS_UI_PREFERENCES.inspectorBottomSplitPct,
      inspectorCollapsed:
        typeof parsed.inspectorCollapsed === 'boolean'
          ? parsed.inspectorCollapsed
          : DEFAULT_CANVAS_UI_PREFERENCES.inspectorCollapsed,
      inspectorTab:
        parsed.inspectorTab === 'design' ||
        parsed.inspectorTab === 'envelope' ||
        parsed.inspectorTab === 'json'
          ? parsed.inspectorTab
          : DEFAULT_CANVAS_UI_PREFERENCES.inspectorTab,
      debugUiEnabled:
        typeof parsed.debugUiEnabled === 'boolean'
          ? parsed.debugUiEnabled
          : DEFAULT_CANVAS_UI_PREFERENCES.debugUiEnabled,
      referenceStripHeightPx:
        typeof parsed.referenceStripHeightPx === 'number' &&
        Number.isFinite(parsed.referenceStripHeightPx)
          ? Math.max(128, Math.min(380, Math.round(parsed.referenceStripHeightPx)))
          : DEFAULT_CANVAS_UI_PREFERENCES.referenceStripHeightPx,
      showBBoxTags:
        typeof parsed.showBBoxTags === 'boolean'
          ? parsed.showBBoxTags
          : DEFAULT_CANVAS_UI_PREFERENCES.showBBoxTags,
      showTextPreview:
        typeof parsed.showTextPreview === 'boolean'
          ? parsed.showTextPreview
          : DEFAULT_CANVAS_UI_PREFERENCES.showTextPreview,
      autoProposeNormalization:
        typeof parsed.autoProposeNormalization === 'boolean'
          ? parsed.autoProposeNormalization
          : DEFAULT_CANVAS_UI_PREFERENCES.autoProposeNormalization,
    });
  } catch {
    return DEFAULT_CANVAS_UI_PREFERENCES;
  }
}

export function saveCanvasUiPreferences(prefs: CanvasUiPreferences): void {
  if (!hasLocalStorage()) return;
  try {
    localStorage.setItem(LS_UI_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
  updateUiPrefsCookieInBrowser({
    appearance: prefs.appearance,
    canvas: prefs,
  });
}

function isValidPersistedDraft(raw: unknown): raw is IdeogramFormDraft {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.operation !== 'string') return false;
  if (!candidate.generation || typeof candidate.generation !== 'object') return false;
  if (!candidate.caption || typeof candidate.caption !== 'object') return false;
  if (!candidate.instruction || typeof candidate.instruction !== 'object') return false;
  if (!candidate.attachments || typeof candidate.attachments !== 'object') return false;
  const cap = candidate.caption as Record<string, unknown>;
  if (!Array.isArray(cap.elements)) return false;
  return true;
}

export function saveActiveCanvasSession(session: ActiveCanvasSessionRecord): void {
  if (!hasLocalStorage()) return;
  try {
    // Strip ephemeral blob: object URLs (which cannot survive a page refresh)
    const sanitizedAssets = session.referenceAssets
      .filter((a) => !a.imageUrl.startsWith('blob:'))
      .map((a) => ({
        ...a,
        // Avoid storing huge inline data URLs inside localStorage when a generation frame ID exists
        imageUrl: a.linkedFrameId && a.imageUrl.startsWith('data:') ? '' : a.imageUrl,
      }));
    const payload: ActiveCanvasSessionRecord = {
      ...session,
      version: 1,
      savedAt: session.savedAt || new Date().toISOString(),
      referenceAssets: sanitizedAssets,
    };
    localStorage.setItem(LS_ACTIVE_SESSION_KEY, JSON.stringify(payload));
    broadcastWorkspaceChange('session');
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export type ActiveCanvasSessionLoadResult =
  | { readonly status: 'valid'; readonly session: ActiveCanvasSessionRecord }
  | { readonly status: 'missing' }
  | { readonly status: 'corrupted' };

export function loadActiveCanvasSessionState(): ActiveCanvasSessionLoadResult {
  if (!hasLocalStorage()) return { status: 'missing' };
  try {
    const raw = localStorage.getItem(LS_ACTIVE_SESSION_KEY);
    if (!raw) return { status: 'missing' };
    const parsed = JSON.parse(raw) as Partial<ActiveCanvasSessionRecord> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== 1 ||
      !isValidPersistedDraft(parsed.draft)
    ) {
      localStorage.removeItem(LS_ACTIVE_SESSION_KEY);
      return { status: 'corrupted' };
    }

    const selectionKind =
      parsed.selectionKind === 'style' ||
      parsed.selectionKind === 'background' ||
      parsed.selectionKind === 'element'
        ? parsed.selectionKind
        : 'scene';
    const inspectorTab =
      parsed.inspectorTab === 'envelope' || parsed.inspectorTab === 'json'
        ? parsed.inspectorTab
        : 'design';
    const placeholderOverride =
      parsed.placeholderOverride === 'force-show' || parsed.placeholderOverride === 'force-hide'
        ? parsed.placeholderOverride
        : 'auto';
    const deconstructionMode =
      parsed.deconstructionMode === 'split-compare' ||
      parsed.deconstructionMode === 'raw-placeholder' ||
      parsed.deconstructionMode === 'wireframe-only'
        ? parsed.deconstructionMode
        : 'ghost-deconstruct';

    return {
      status: 'valid',
      session: {
        version: 1,
        savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
        presetId: typeof parsed.presetId === 'string' ? parsed.presetId : 'ceramics-studio',
        draft: parsed.draft,
        activeFrameId: typeof parsed.activeFrameId === 'string' ? parsed.activeFrameId : null,
        activeSavedPromptId:
          typeof parsed.activeSavedPromptId === 'string' ? parsed.activeSavedPromptId : null,
        selectionKind,
        selectedElementId:
          typeof parsed.selectedElementId === 'string' ? parsed.selectedElementId : null,
        inspectorTab,
        placeholderOverride,
        deconstructionMode,
        referenceAssets: Array.isArray(parsed.referenceAssets) ? parsed.referenceAssets : [],
        ...(parsed.abstractMeta && typeof parsed.abstractMeta === 'object'
          ? { abstractMeta: parsed.abstractMeta }
          : {}),
        ...(Array.isArray(parsed.appliedSeeds) ? { appliedSeeds: parsed.appliedSeeds } : {}),
      },
    };
  } catch {
    try {
      localStorage.removeItem(LS_ACTIVE_SESSION_KEY);
    } catch {
      // Ignore cleanup errors
    }
    return { status: 'corrupted' };
  }
}

export function loadActiveCanvasSession(): ActiveCanvasSessionRecord | null {
  const result = loadActiveCanvasSessionState();
  return result.status === 'valid' ? result.session : null;
}

export function clearActiveCanvasSession(): void {
  if (!hasLocalStorage()) return;
  try {
    localStorage.removeItem(LS_ACTIVE_SESSION_KEY);
  } catch {
    // Ignore storage errors
  }
}

function createAssetId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function isValidSharedPaletteRecord(raw: unknown): raw is SharedPaletteItem {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as { id?: unknown; kind?: unknown; updatedAt?: unknown };
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    isSharedPaletteKind(candidate.kind) &&
    typeof candidate.updatedAt === 'string'
  );
}

export async function listSharedPaletteItems(): Promise<readonly SharedPaletteItem[]> {
  const db = await openWorkspaceDb();
  let records: unknown[];
  if (db) {
    try {
      records = await idbGetAll<unknown>(db, STORE_ASSET_PALETTE);
    } catch {
      records = readLsArray<unknown>(LS_PALETTE_KEY);
    }
  } else {
    records = readLsArray<unknown>(LS_PALETTE_KEY);
  }
  // Non-destructively omit unrecognized or malformed records in memory (IndexedDB is untouched).
  return records
    .filter(isValidSharedPaletteRecord)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function saveSharedPaletteItemUnlocked(
  item: SharedPaletteItemInput,
): Promise<SharedPaletteItem> {
  const now = new Date().toISOString();
  const db = await openWorkspaceDb();
  let prior: SharedPaletteItem | undefined;
  let lsRecords: SharedPaletteItem[] | null = null;

  if (item.id) {
    if (db) {
      try {
        prior = await idbGet<SharedPaletteItem>(db, STORE_ASSET_PALETTE, item.id);
      } catch {
        lsRecords = readLsArray<SharedPaletteItem>(LS_PALETTE_KEY);
        prior = lsRecords.find((rec) => rec.id === item.id);
      }
    } else {
      lsRecords = readLsArray<SharedPaletteItem>(LS_PALETTE_KEY);
      prior = lsRecords.find((rec) => rec.id === item.id);
    }
  }

  const record = {
    ...structuredClone(item),
    id: prior?.id ?? item.id ?? createAssetId('pal'),
    createdAt: prior?.createdAt ?? item.createdAt ?? now,
    updatedAt: now,
    useCount: item.useCount ?? prior?.useCount ?? 0,
  } as SharedPaletteItem;

  const prevHashes = prior ? extractPinnedContentHashes(prior) : [];
  const nextHashes = extractPinnedContentHashes(record);
  const prevSet = new Set(prevHashes);
  const nextSet = new Set(nextHashes);
  const addedHashes = nextHashes.filter((h) => !prevSet.has(h));
  const removedHashes = prevHashes.filter((h) => !nextSet.has(h));

  // Pin newly referenced hashes BEFORE persisting the workspace record so crashes never
  // create dangling visual references. Non-harvest items have empty deltas (zero import cost).
  let harvestStorage: typeof import('./harvest-storage.js') | null = null;
  if (addedHashes.length > 0 || removedHashes.length > 0) {
    harvestStorage = await import('./harvest-storage.js');
  }
  if (addedHashes.length > 0 && harvestStorage) {
    await harvestStorage.pinBlobsForPaletteItem(addedHashes, record.id);
  }

  let writeFailed = false;
  try {
    if (db) {
      try {
        await idbPut(db, STORE_ASSET_PALETTE, record);
      } catch {
        const currentLs = lsRecords ?? readLsArray<SharedPaletteItem>(LS_PALETTE_KEY);
        const next = [record, ...currentLs.filter((r) => r.id !== record.id)];
        writeLsArray(LS_PALETTE_KEY, next);
      }
    } else {
      const currentLs = lsRecords ?? readLsArray<SharedPaletteItem>(LS_PALETTE_KEY);
      const next = [record, ...currentLs.filter((r) => r.id !== record.id)];
      writeLsArray(LS_PALETTE_KEY, next);
    }
  } catch (err) {
    writeFailed = true;
    if (addedHashes.length > 0 && harvestStorage) {
      await harvestStorage.unpinBlobsForPaletteItem(addedHashes, record.id).catch(() => undefined);
    }
    throw err;
  }

  if (!writeFailed && removedHashes.length > 0 && harvestStorage) {
    await harvestStorage.unpinBlobsForPaletteItem(removedHashes, record.id).catch(() => undefined);
  }

  broadcastWorkspaceChange('palette');
  return record;
}

export async function saveSharedPaletteItem(
  item: SharedPaletteItemInput,
): Promise<SharedPaletteItem> {
  return withWorkspaceMutationLock(() => saveSharedPaletteItemUnlocked(item));
}

export async function deleteSharedPaletteItem(id: string): Promise<void> {
  return withWorkspaceMutationLock(async () => {
    const db = await openWorkspaceDb();
    let prior: SharedPaletteItem | undefined;
    if (db) {
      try {
        prior = await idbGet<SharedPaletteItem>(db, STORE_ASSET_PALETTE, id);
        await idbDelete(db, STORE_ASSET_PALETTE, id);
      } catch {
        // Fall through to localStorage cleanup
      }
    }
    if (hasLocalStorage()) {
      const lsItems = readLsArray<SharedPaletteItem>(LS_PALETTE_KEY);
      if (!prior) {
        prior = lsItems.find((r) => r.id === id);
      }
      const remaining = lsItems.filter((r) => r.id !== id);
      writeLsArray(LS_PALETTE_KEY, remaining);
    }
    // Unpin AFTER deleting from workspace so no surface can leave a dangling ref or leak a pin.
    if (prior) {
      const hashes = extractPinnedContentHashes(prior);
      if (hashes.length > 0) {
        const harvestStorage = await import('./harvest-storage.js');
        await harvestStorage.unpinBlobsForPaletteItem(hashes, id).catch(() => undefined);
      }
    }
    broadcastWorkspaceChange('palette');
  });
}

/**
 * Pure builder for a frozen legacy fork of a `SharedPaletteItem`:
 * - assigns a fresh `id`,
 * - strips `promotedFrom` (preventing `fp:v1:<kind>:entity:<entityId>` collisions & false Stale badges),
 * - migrates any legacy `promotedFrom.contentHash` into `visualRefs` so Harvest pins are preserved,
 * - attaches `forkedFrom` lineage with full-payload `descriptorHash`.
 */
export function buildForkedPaletteItem(
  originItem: SharedPaletteItem,
  nowIso = new Date().toISOString(),
  forkId = createAssetId('fork'),
): SharedPaletteItem {
  const descriptorHash = computeSeedDescriptorHash(originItem);
  const migratedRefs = extractItemVisualRefs(originItem);
  const supportsRefs = ELEMENT_KIND_REGISTRY[originItem.kind].supportsVisualRefs;
  const { promotedFrom, ...withoutPromoted } = structuredClone(originItem);
  const forkedFrom: ForkProvenance = {
    paletteItemId: originItem.id,
    ...(promotedFrom?.entityId ? { entityId: promotedFrom.entityId } : {}),
    forkedAt: nowIso,
    descriptorHash,
  };
  return {
    ...withoutPromoted,
    id: forkId,
    forkedFrom,
    ...(supportsRefs && migratedRefs.length > 0 ? { visualRefs: migratedRefs } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
    useCount: 0,
  } as SharedPaletteItem;
}

export async function listMultiBoardCanvases(): Promise<readonly MultiBoardCanvasDocument[]> {
  const db = await openWorkspaceDb();
  let records: MultiBoardCanvasDocument[];
  if (db) {
    try {
      records = await idbGetAll<MultiBoardCanvasDocument>(db, STORE_MULTI_CANVASES);
    } catch {
      records = readLsArray<MultiBoardCanvasDocument>(LS_MULTI_CANVASES_KEY);
    }
  } else {
    records = readLsArray<MultiBoardCanvasDocument>(LS_MULTI_CANVASES_KEY);
  }
  return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function saveMultiBoardCanvasUnlocked(
  doc: MultiBoardCanvasDocument,
): Promise<MultiBoardCanvasDocument> {
  const updated: MultiBoardCanvasDocument = {
    ...structuredClone(doc),
    updatedAt: new Date().toISOString(),
  };
  const existing = await listMultiBoardCanvases();
  const db = await openWorkspaceDb();
  if (db) {
    try {
      await idbPut(db, STORE_MULTI_CANVASES, updated);
    } catch {
      const next = [updated, ...existing.filter((r) => r.id !== updated.id)];
      writeLsArray(LS_MULTI_CANVASES_KEY, next);
    }
  } else {
    const next = [updated, ...existing.filter((r) => r.id !== updated.id)];
    writeLsArray(LS_MULTI_CANVASES_KEY, next);
  }
  broadcastWorkspaceChange('boards');
  return updated;
}

export async function saveMultiBoardCanvas(
  doc: MultiBoardCanvasDocument,
): Promise<MultiBoardCanvasDocument> {
  return withWorkspaceMutationLock(() => saveMultiBoardCanvasUnlocked(doc));
}

export async function deleteMultiBoardCanvas(id: string): Promise<void> {
  return withWorkspaceMutationLock(async () => {
    const db = await openWorkspaceDb();
    if (db) {
      try {
        await idbDelete(db, STORE_MULTI_CANVASES, id);
      } catch {
        // Fall through to localStorage cleanup
      }
    }
    if (hasLocalStorage()) {
      const remaining = readLsArray<MultiBoardCanvasDocument>(LS_MULTI_CANVASES_KEY).filter(
        (r) => r.id !== id,
      );
      writeLsArray(LS_MULTI_CANVASES_KEY, remaining);
    }
    broadcastWorkspaceChange('boards');
  });
}

/**
 * Rewrites one artboard inside a stored board canvas (used by Form/Canvas board-prompt sync-back).
 * Resolves `null` when the canvas or artboard no longer exists.
 */
export async function updateBoardArtboardInStorage(
  canvasId: string,
  artboardId: string,
  update: (artboard: BoardArtboardRecord) => BoardArtboardRecord,
): Promise<{
  readonly canvas: MultiBoardCanvasDocument;
  readonly artboard: BoardArtboardRecord;
} | null> {
  return withWorkspaceMutationLock(async () => {
    const canvases = await listMultiBoardCanvases();
    const canvas = canvases.find((c) => c.id === canvasId);
    const current = canvas?.artboards.find((a) => a.id === artboardId);
    if (!canvas || !current) return null;
    const nextArtboard = update(current);
    const saved = await saveMultiBoardCanvasUnlocked({
      ...canvas,
      artboards: canvas.artboards.map((a) => (a.id === artboardId ? nextArtboard : a)),
    });
    return { canvas: saved, artboard: nextArtboard };
  });
}

export interface ArtboardPropagationCasUpdate {
  readonly canvasId: string;
  readonly artboardId: string;
  readonly expectedContentKey: string;
  readonly nextArtboard: BoardArtboardRecord;
}

export interface SeedPropagationCommitInput {
  readonly previousSeed: SharedPaletteItem;
  readonly updatedSeed: SharedPaletteItem;
  readonly needsFork: boolean;
  readonly artboardUpdates: readonly ArtboardPropagationCasUpdate[];
  readonly sessionUpdate?: ActiveCanvasSessionRecord | null;
}

export interface SeedPropagationCommitResult {
  readonly savedSeed: SharedPaletteItem;
  readonly forkedSeed: SharedPaletteItem | null;
  readonly committedArtboardKeys: readonly string[];
  readonly staleConflictArtboardKeys: readonly string[];
  readonly sessionCommitted: boolean;
}

function idbReqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * Staged crash-safe propagation commit:
 * - Phase 1 (`ideogram-harvest-v1`): pin any new fork's `visualRefs` hashes (plus updated seed deltas) first.
 * - Phase 2 (`ideogram-studio-workspace`): single multi-store `readwrite` tx over `['asset_palette', 'multi_canvases']`
 *   checking per-artboard `artboardContentKey()` compare-and-swap (CAS).
 * - Phase 3 (`localStorage`): write updated `ActiveCanvasSessionRecord` if provided and broadcast topics.
 */
export async function commitSeedPropagationInStorage(
  input: SeedPropagationCommitInput,
): Promise<SeedPropagationCommitResult> {
  return withWorkspaceMutationLock(async () => {
    const now = new Date().toISOString();
    const db = await openWorkspaceDb();
    const existingPalette: SharedPaletteItem[] = db
      ? (await idbGetAll<unknown>(db, STORE_ASSET_PALETTE)).filter(isValidSharedPaletteRecord)
      : readLsArray<unknown>(LS_PALETTE_KEY).filter(isValidSharedPaletteRecord);

    const originDescriptorHash = computeSeedDescriptorHash(input.previousSeed);
    let forkedSeed: SharedPaletteItem | null = null;
    let isNewFork = false;

    if (input.needsFork) {
      const reused = existingPalette.find(
        (item) =>
          item.forkedFrom?.paletteItemId === input.previousSeed.id &&
          item.forkedFrom?.descriptorHash === originDescriptorHash,
      );
      if (reused) {
        forkedSeed = reused;
      } else {
        forkedSeed = buildForkedPaletteItem(input.previousSeed, now);
        isNewFork = true;
      }
    }

    const savedSeed: SharedPaletteItem = {
      ...structuredClone(input.updatedSeed),
      id: input.previousSeed.id,
      createdAt: input.previousSeed.createdAt,
      updatedAt: now,
    };

    const prevSeedHashes = extractPinnedContentHashes(input.previousSeed);
    const nextSeedHashes = extractPinnedContentHashes(savedSeed);
    const prevSeedSet = new Set(prevSeedHashes);
    const nextSeedSet = new Set(nextSeedHashes);
    const seedAddedHashes = nextSeedHashes.filter((h) => !prevSeedSet.has(h));
    const seedRemovedHashes = prevSeedHashes.filter((h) => !nextSeedSet.has(h));
    const forkHashes = isNewFork && forkedSeed ? extractPinnedContentHashes(forkedSeed) : [];

    let harvestStorage: typeof import('./harvest-storage.js') | null = null;
    if (seedAddedHashes.length > 0 || seedRemovedHashes.length > 0 || forkHashes.length > 0) {
      harvestStorage = await import('./harvest-storage.js');
    }
    if (isNewFork && forkedSeed && forkHashes.length > 0 && harvestStorage) {
      await harvestStorage.pinBlobsForPaletteItem(forkHashes, forkedSeed.id);
    }
    if (seedAddedHashes.length > 0 && harvestStorage) {
      await harvestStorage.pinBlobsForPaletteItem(seedAddedHashes, savedSeed.id);
    }

    const committedArtboardKeys: string[] = [];
    const staleConflictArtboardKeys: string[] = [];

    try {
      if (db) {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction([STORE_ASSET_PALETTE, STORE_MULTI_CANVASES], 'readwrite');
          const palStore = tx.objectStore(STORE_ASSET_PALETTE);
          const boardStore = tx.objectStore(STORE_MULTI_CANVASES);
          palStore.put(savedSeed);
          if (isNewFork && forkedSeed) {
            palStore.put(forkedSeed);
          }

          if (input.artboardUpdates.length > 0) {
            const byCanvas = new Map<string, ArtboardPropagationCasUpdate[]>();
            for (const upd of input.artboardUpdates) {
              const bucket = byCanvas.get(upd.canvasId) ?? [];
              bucket.push(upd);
              byCanvas.set(upd.canvasId, bucket);
            }
            const getAllReq = boardStore.getAll();
            getAllReq.onsuccess = () => {
              const canvases = (getAllReq.result as MultiBoardCanvasDocument[]) ?? [];
              const canvasById = new Map(canvases.map((c) => [c.id, c]));
              for (const [canvasId, updates] of byCanvas.entries()) {
                const canvas = canvasById.get(canvasId);
                if (!canvas) {
                  for (const u of updates)
                    staleConflictArtboardKeys.push(`${canvasId}~${u.artboardId}`);
                  continue;
                }
                const nextArtboards = [...canvas.artboards];
                let canvasMutated = false;
                for (const upd of updates) {
                  const idx = nextArtboards.findIndex((a) => a.id === upd.artboardId);
                  if (idx < 0) {
                    staleConflictArtboardKeys.push(`${canvasId}~${upd.artboardId}`);
                    continue;
                  }
                  const currentAb = nextArtboards[idx];
                  if (!currentAb || artboardContentKey(currentAb) !== upd.expectedContentKey) {
                    staleConflictArtboardKeys.push(`${canvasId}~${upd.artboardId}`);
                    continue;
                  }
                  const finalAb: BoardArtboardRecord = {
                    ...structuredClone(upd.nextArtboard),
                    updatedAt: now,
                  };
                  nextArtboards[idx] = finalAb;
                  committedArtboardKeys.push(`${canvasId}~${upd.artboardId}`);
                  canvasMutated = true;
                }
                if (canvasMutated) {
                  boardStore.put({ ...canvas, artboards: nextArtboards, updatedAt: now });
                }
              }
            };
          }

          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('Propagation IDB transaction failed'));
          tx.onabort = () => reject(tx.error ?? new Error('Propagation IDB transaction aborted'));
        });
      } else {
        // localStorage fallback (used by Node/unit tests without IndexedDB)
        const nextPalette = [
          savedSeed,
          ...(isNewFork && forkedSeed ? [forkedSeed] : []),
          ...existingPalette.filter(
            (r) => r.id !== savedSeed.id && (!isNewFork || !forkedSeed || r.id !== forkedSeed.id),
          ),
        ];
        writeLsArray(LS_PALETTE_KEY, nextPalette);

        if (input.artboardUpdates.length > 0) {
          const canvases = readLsArray<MultiBoardCanvasDocument>(LS_MULTI_CANVASES_KEY);
          const byCanvas = new Map<string, ArtboardPropagationCasUpdate[]>();
          for (const upd of input.artboardUpdates) {
            const bucket = byCanvas.get(upd.canvasId) ?? [];
            bucket.push(upd);
            byCanvas.set(upd.canvasId, bucket);
          }
          const nextCanvases = canvases.map((canvas) => {
            const updates = byCanvas.get(canvas.id);
            if (!updates) return canvas;
            const nextArtboards = [...canvas.artboards];
            let canvasMutated = false;
            for (const upd of updates) {
              const idx = nextArtboards.findIndex((a) => a.id === upd.artboardId);
              const currentAb = idx >= 0 ? nextArtboards[idx] : undefined;
              if (!currentAb || artboardContentKey(currentAb) !== upd.expectedContentKey) {
                staleConflictArtboardKeys.push(`${canvas.id}~${upd.artboardId}`);
                continue;
              }
              nextArtboards[idx] = { ...structuredClone(upd.nextArtboard), updatedAt: now };
              committedArtboardKeys.push(`${canvas.id}~${upd.artboardId}`);
              canvasMutated = true;
            }
            return canvasMutated ? { ...canvas, artboards: nextArtboards, updatedAt: now } : canvas;
          });
          writeLsArray(LS_MULTI_CANVASES_KEY, nextCanvases);
        }
      }
    } catch (err) {
      if (isNewFork && forkedSeed && forkHashes.length > 0 && harvestStorage) {
        await harvestStorage
          .unpinBlobsForPaletteItem(forkHashes, forkedSeed.id)
          .catch(() => undefined);
      }
      if (seedAddedHashes.length > 0 && harvestStorage) {
        await harvestStorage
          .unpinBlobsForPaletteItem(seedAddedHashes, savedSeed.id)
          .catch(() => undefined);
      }
      throw err;
    }

    if (seedRemovedHashes.length > 0 && harvestStorage) {
      await harvestStorage
        .unpinBlobsForPaletteItem(seedRemovedHashes, savedSeed.id)
        .catch(() => undefined);
    }

    let sessionCommitted = false;
    if (input.sessionUpdate) {
      saveActiveCanvasSession(input.sessionUpdate);
      sessionCommitted = true;
    }

    broadcastWorkspaceChange('palette');
    if (committedArtboardKeys.length > 0) {
      broadcastWorkspaceChange('boards');
    }

    return {
      savedSeed,
      forkedSeed,
      committedArtboardKeys,
      staleConflictArtboardKeys,
      sessionCommitted,
    };
  });
}

// Unused helper suppression guard — keep available for future single-store reads
export { idbReqPromise };

/** Appends an artboard to an existing stored canvas, or creates a new canvas when none is given. */
export async function appendArtboardToBoardCanvasInStorage(params: {
  readonly canvasId: string | null;
  readonly newCanvasName: string;
  readonly artboard: BoardArtboardRecord;
}): Promise<{ readonly canvas: MultiBoardCanvasDocument; readonly artboard: BoardArtboardRecord }> {
  return withWorkspaceMutationLock(async () => {
    const canvases = await listMultiBoardCanvases();
    const existing = params.canvasId ? canvases.find((c) => c.id === params.canvasId) : undefined;
    const now = new Date().toISOString();
    const base: MultiBoardCanvasDocument = existing ?? {
      id: `canvas_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      name: params.newCanvasName.trim() || 'Untitled Canvas',
      description: '',
      artboards: [],
      viewport: { zoom: 0.72, panX: 20, panY: 20 },
      createdAt: now,
      updatedAt: now,
    };
    const saved = await saveMultiBoardCanvasUnlocked({
      ...base,
      artboards: [...base.artboards, params.artboard],
    });
    return { canvas: saved, artboard: params.artboard };
  });
}

export function loadActiveBoardCanvasId(): string | null {
  if (!hasLocalStorage()) return null;
  try {
    const raw = localStorage.getItem(LS_ACTIVE_BOARD_CANVAS_KEY);
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveActiveBoardCanvasId(id: string | null): void {
  if (!hasLocalStorage()) return;
  try {
    if (id) {
      localStorage.setItem(LS_ACTIVE_BOARD_CANVAS_KEY, id);
    } else {
      localStorage.removeItem(LS_ACTIVE_BOARD_CANVAS_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadBoardsUiPreferences(): BoardsUiPreferences {
  if (!hasLocalStorage()) return DEFAULT_BOARDS_UI_PREFERENCES;
  try {
    const raw = localStorage.getItem(LS_BOARDS_UI_PREFS_KEY);
    if (!raw) return DEFAULT_BOARDS_UI_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<BoardsUiPreferences>;
    return Object.freeze({
      leftSplitPct:
        typeof parsed.leftSplitPct === 'number' && Number.isFinite(parsed.leftSplitPct)
          ? Math.min(34, Math.max(14, Math.round(parsed.leftSplitPct)))
          : DEFAULT_BOARDS_UI_PREFERENCES.leftSplitPct,
      leftPanelMode:
        parsed.leftPanelMode === 'rail' || parsed.leftPanelMode === 'expanded'
          ? parsed.leftPanelMode
          : DEFAULT_BOARDS_UI_PREFERENCES.leftPanelMode,
      leftActiveTab:
        parsed.leftActiveTab === 'palette' || parsed.leftActiveTab === 'artboards'
          ? parsed.leftActiveTab
          : DEFAULT_BOARDS_UI_PREFERENCES.leftActiveTab,
      inspectorRightSplitPct:
        typeof parsed.inspectorRightSplitPct === 'number' &&
        Number.isFinite(parsed.inspectorRightSplitPct)
          ? Math.min(82, Math.max(46, Math.round(parsed.inspectorRightSplitPct)))
          : DEFAULT_BOARDS_UI_PREFERENCES.inspectorRightSplitPct,
      inspectorCollapsed:
        typeof parsed.inspectorCollapsed === 'boolean'
          ? parsed.inspectorCollapsed
          : DEFAULT_BOARDS_UI_PREFERENCES.inspectorCollapsed,
      showBBoxOverlays:
        typeof parsed.showBBoxOverlays === 'boolean'
          ? parsed.showBBoxOverlays
          : DEFAULT_BOARDS_UI_PREFERENCES.showBBoxOverlays,
    });
  } catch {
    return DEFAULT_BOARDS_UI_PREFERENCES;
  }
}

export function saveBoardsUiPreferences(prefs: BoardsUiPreferences): void {
  if (!hasLocalStorage()) return;
  try {
    localStorage.setItem(LS_BOARDS_UI_PREFS_KEY, JSON.stringify(prefs));
    broadcastWorkspaceChange('preferences');
  } catch {
    // Ignore storage errors
  }
  updateUiPrefsCookieInBrowser({ boards: prefs });
}

export function saveBoardsViewportZoomHint(zoom: number): void {
  if (!Number.isFinite(zoom)) return;
  updateUiPrefsCookieInBrowser({ boardsZoom: zoom });
}
