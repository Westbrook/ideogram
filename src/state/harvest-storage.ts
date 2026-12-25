/**
 * Dedicated 9-store IndexedDB persistence layer for `/harvest` (`ideogram-harvest-v1`).
 *
 * Strictly isolated from `ideogram-studio-workspace` (`DB_VERSION = 2`) so bulk image
 * Blobs, proxies, thumbnails, and raw-bbox crops never contend with studio prompts or
 * trigger `DB_VERSION` upgrade deadlocks. Uses key-addressed transactions and an isolated
 * `BroadcastChannel('ideogram-harvest-sync')`.
 *
 * Strictly SSR-safe: zero browser globals accessed at module evaluation time.
 */

import { computeCropKey } from '../harvest/crop-quality.js';
import type {
  GenerationSnapshotRecord,
  HarvestCropRecipe,
  HarvestEntity,
  HarvestJobRecord,
  HarvestObservationRecord,
  HarvestProjectRecord,
  HarvestReferenceCard,
} from '../schema/harvest-types.js';

export const HARVEST_DB_NAME = 'ideogram-harvest-v1';
export const HARVEST_DB_VERSION = 2;
export const HARVEST_SYNC_CHANNEL_NAME = 'ideogram-harvest-sync';
export const HARVEST_UPGRADE_BLOCKED_TIMEOUT_MS = 2_500;

export const HARVEST_STORES = Object.freeze({
  blobs: 'blobs',
  proxies: 'proxies',
  thumbs: 'thumbs',
  crops: 'crops',
  boards: 'boards',
  items: 'items',
  observations: 'observations',
  entities: 'entities',
  jobs: 'jobs',
  generationSnapshots: 'generation_snapshots',
} as const);

export type HarvestStoreName = (typeof HARVEST_STORES)[keyof typeof HARVEST_STORES];

export interface HarvestBlobRecord {
  readonly contentHash: string;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly refCount: number;
  readonly pinnedByPaletteItemIds: readonly string[];
  readonly createdAt: string;
}

export interface HarvestDerivativeRecord {
  readonly contentHash: string;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
}

export interface HarvestCropRecord {
  readonly cropKey: string;
  readonly sourceContentHash: string;
  readonly recipe: HarvestCropRecipe;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly createdAt: string;
}

export interface HarvestSyncDelta {
  readonly store: HarvestStoreName;
  readonly changedIds: readonly string[];
  readonly rev: number;
  readonly at: number;
  readonly originId?: string;
}

export interface StorageQuotaCheckResult {
  readonly supported: boolean;
  readonly persisted: boolean;
  readonly usageBytes: number;
  readonly quotaBytes: number;
  readonly projectedRatio: number;
  readonly warning: boolean;
}

let openHarvestDbPromise: Promise<IDBDatabase | null> | undefined;
let harvestDbUpgradeBlocked = false;
let persistRequested = false;
let syncRev = 0;

export function isHarvestDbUpgradeBlocked(): boolean {
  return harvestDbUpgradeBlocked;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

export function openHarvestDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (!openHarvestDbPromise) {
    openHarvestDbPromise = new Promise<IDBDatabase | null>((resolve) => {
      let settled = false;
      let blockedTimer: ReturnType<typeof setTimeout> | null = null;

      const clearBlockedTimer = () => {
        if (blockedTimer !== null) {
          clearTimeout(blockedTimer);
          blockedTimer = null;
        }
      };

      const finish = (db: IDBDatabase | null, blocked = false) => {
        if (settled) return;
        settled = true;
        clearBlockedTimer();
        harvestDbUpgradeBlocked = blocked;
        if (!db) openHarvestDbPromise = undefined;
        resolve(db);
      };

      try {
        const request = indexedDB.open(HARVEST_DB_NAME, HARVEST_DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(HARVEST_STORES.blobs)) {
            db.createObjectStore(HARVEST_STORES.blobs, { keyPath: 'contentHash' });
          }
          if (!db.objectStoreNames.contains(HARVEST_STORES.proxies)) {
            db.createObjectStore(HARVEST_STORES.proxies, { keyPath: 'contentHash' });
          }
          if (!db.objectStoreNames.contains(HARVEST_STORES.thumbs)) {
            db.createObjectStore(HARVEST_STORES.thumbs, { keyPath: 'contentHash' });
          }
          if (!db.objectStoreNames.contains(HARVEST_STORES.crops)) {
            const store = db.createObjectStore(HARVEST_STORES.crops, { keyPath: 'cropKey' });
            store.createIndex('by_sourceHash', 'sourceContentHash', { unique: false });
          }
          if (!db.objectStoreNames.contains(HARVEST_STORES.boards)) {
            const store = db.createObjectStore(HARVEST_STORES.boards, { keyPath: 'projectId' });
            store.createIndex('by_updatedAt', 'updatedAt', { unique: false });
          }
          if (!db.objectStoreNames.contains(HARVEST_STORES.items)) {
            const store = db.createObjectStore(HARVEST_STORES.items, { keyPath: 'itemId' });
            store.createIndex('by_project', 'projectId', { unique: false });
            store.createIndex('by_hash', 'contentHash', { unique: false });
          }
          if (!db.objectStoreNames.contains(HARVEST_STORES.observations)) {
            const store = db.createObjectStore(HARVEST_STORES.observations, {
              keyPath: 'observationId',
            });
            store.createIndex('by_hash', 'contentHash', { unique: false });
            store.createIndex('by_jobId', 'jobId', { unique: false });
          }
          if (!db.objectStoreNames.contains(HARVEST_STORES.entities)) {
            const store = db.createObjectStore(HARVEST_STORES.entities, { keyPath: 'entityId' });
            store.createIndex('by_project', 'projectId', { unique: false });
            store.createIndex('by_kind', 'kind', { unique: false });
          }
          if (!db.objectStoreNames.contains(HARVEST_STORES.jobs)) {
            const store = db.createObjectStore(HARVEST_STORES.jobs, { keyPath: 'jobId' });
            store.createIndex('by_project', 'projectId', { unique: false });
            store.createIndex('by_status', 'phase', { unique: false });
            store.createIndex('by_createdAt', 'createdAt', { unique: false });
          }
          if (!db.objectStoreNames.contains(HARVEST_STORES.generationSnapshots)) {
            db.createObjectStore(HARVEST_STORES.generationSnapshots, {
              keyPath: 'generationId',
            });
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          if (settled) {
            db.close();
            return;
          }
          db.onversionchange = () => {
            db.close();
            openHarvestDbPromise = undefined;
          };
          finish(db, false);
        };
        request.onerror = () => {
          finish(null, false);
        };
        request.onblocked = () => {
          harvestDbUpgradeBlocked = true;
          if (blockedTimer === null) {
            blockedTimer = setTimeout(() => {
              finish(null, true);
            }, HARVEST_UPGRADE_BLOCKED_TIMEOUT_MS);
          }
        };
      } catch {
        finish(null, false);
      }
    });
  }
  return openHarvestDbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

export async function idbBatchTx<T>(
  stores: readonly HarvestStoreName[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => Promise<T>,
): Promise<T | null> {
  const db = await openHarvestDb();
  if (!db) return null;
  const tx = db.transaction([...stores], mode);
  const done = txDone(tx);
  const result = await fn(tx);
  await done;
  return result;
}

export async function harvestGet<T>(store: HarvestStoreName, key: IDBValidKey): Promise<T | null> {
  const db = await openHarvestDb();
  if (!db) return null;
  const tx = db.transaction(store, 'readonly');
  const val = await requestToPromise(tx.objectStore(store).get(key));
  await txDone(tx);
  return (val as T | undefined) ?? null;
}

export async function harvestPut<T>(
  store: HarvestStoreName,
  record: T,
  changedId?: string,
): Promise<boolean> {
  const db = await openHarvestDb();
  if (!db) return false;
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(record);
  await txDone(tx);
  if (changedId) emitHarvestSyncDelta(store, [changedId]);
  return true;
}

export async function harvestDelete(
  store: HarvestStoreName,
  key: IDBValidKey,
  changedId?: string,
): Promise<boolean> {
  const db = await openHarvestDb();
  if (!db) return false;
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  await txDone(tx);
  if (changedId) emitHarvestSyncDelta(store, [changedId]);
  return true;
}

export async function harvestIndexGetAll<T>(
  store: HarvestStoreName,
  indexName: string,
  query: IDBValidKey,
): Promise<readonly T[]> {
  const db = await openHarvestDb();
  if (!db) return [];
  const tx = db.transaction(store, 'readonly');
  const results = await requestToPromise(tx.objectStore(store).index(indexName).getAll(query));
  await txDone(tx);
  return results as T[];
}

export async function listHarvestProjects(): Promise<readonly HarvestProjectRecord[]> {
  const db = await openHarvestDb();
  if (!db) return [];
  const tx = db.transaction(HARVEST_STORES.boards, 'readonly');
  const results = await requestToPromise(tx.objectStore(HARVEST_STORES.boards).getAll());
  await txDone(tx);
  return (results as HarvestProjectRecord[]).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Checks quota before bulk imports and requests `navigator.storage.persist()` once per session.
 */
export async function checkStorageQuotaBeforeImport(
  estimatedBytes: number,
): Promise<StorageQuotaCheckResult> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return {
      supported: false,
      persisted: false,
      usageBytes: 0,
      quotaBytes: 0,
      projectedRatio: 0,
      warning: false,
    };
  }
  let persisted = false;
  if (!persistRequested && navigator.storage.persist) {
    persistRequested = true;
    try {
      persisted = await navigator.storage.persist();
    } catch {
      persisted = false;
    }
  } else if (navigator.storage.persisted) {
    try {
      persisted = await navigator.storage.persisted();
    } catch {
      persisted = false;
    }
  }
  try {
    const estimate = await navigator.storage.estimate();
    const usageBytes = estimate.usage ?? 0;
    const quotaBytes = estimate.quota ?? 0;
    const projectedRatio =
      quotaBytes > 0 ? (usageBytes + Math.max(0, estimatedBytes)) / quotaBytes : 0;
    return {
      supported: true,
      persisted,
      usageBytes,
      quotaBytes,
      projectedRatio,
      warning: projectedRatio >= 0.8,
    };
  } catch {
    return {
      supported: false,
      persisted,
      usageBytes: 0,
      quotaBytes: 0,
      projectedRatio: 0,
      warning: false,
    };
  }
}

/**
 * Stores an original blob plus its `mid_1024` and `thumb_256` derivatives, incrementing
 * `blobs.refCount` when the `contentHash` already exists in `ideogram-harvest-v1`.
 */
export async function putMediaBlobsWithRef(params: {
  readonly contentHash: string;
  readonly originalBlob: Blob;
  readonly mimeType: string;
  readonly proxyBlob: Blob;
  readonly proxyMimeType: string;
  readonly proxyWidth: number;
  readonly proxyHeight: number;
  readonly thumbBlob: Blob;
  readonly thumbMimeType: string;
  readonly thumbWidth: number;
  readonly thumbHeight: number;
}): Promise<void> {
  await idbBatchTx(
    [HARVEST_STORES.blobs, HARVEST_STORES.proxies, HARVEST_STORES.thumbs],
    'readwrite',
    async (tx) => {
      const blobsStore = tx.objectStore(HARVEST_STORES.blobs);
      const existing = (await requestToPromise(blobsStore.get(params.contentHash))) as
        | HarvestBlobRecord
        | undefined;
      if (existing) {
        blobsStore.put({ ...existing, refCount: existing.refCount + 1 });
      } else {
        const record: HarvestBlobRecord = {
          contentHash: params.contentHash,
          blob: params.originalBlob,
          mimeType: params.mimeType,
          byteLength: params.originalBlob.size,
          refCount: 1,
          pinnedByPaletteItemIds: [],
          createdAt: new Date().toISOString(),
        };
        blobsStore.put(record);
      }

      const proxyStore = tx.objectStore(HARVEST_STORES.proxies);
      const existingProxy = await requestToPromise(proxyStore.get(params.contentHash));
      if (!existingProxy) {
        const proxyRecord: HarvestDerivativeRecord = {
          contentHash: params.contentHash,
          blob: params.proxyBlob,
          mimeType: params.proxyMimeType,
          width: params.proxyWidth,
          height: params.proxyHeight,
        };
        proxyStore.put(proxyRecord);
      }

      const thumbStore = tx.objectStore(HARVEST_STORES.thumbs);
      const existingThumb = await requestToPromise(thumbStore.get(params.contentHash));
      if (!existingThumb) {
        const thumbRecord: HarvestDerivativeRecord = {
          contentHash: params.contentHash,
          blob: params.thumbBlob,
          mimeType: params.thumbMimeType,
          width: params.thumbWidth,
          height: params.thumbHeight,
        };
        thumbStore.put(thumbRecord);
      }
    },
  );
  emitHarvestSyncDelta(HARVEST_STORES.blobs, [params.contentHash]);
}

async function pruneIfUnreferenced(tx: IDBTransaction, contentHash: string): Promise<boolean> {
  const blobsStore = tx.objectStore(HARVEST_STORES.blobs);
  const blobRec = (await requestToPromise(blobsStore.get(contentHash))) as
    | HarvestBlobRecord
    | undefined;
  if (!blobRec) return false;
  if (blobRec.refCount > 0 || blobRec.pinnedByPaletteItemIds.length > 0) return false;

  blobsStore.delete(contentHash);
  tx.objectStore(HARVEST_STORES.proxies).delete(contentHash);
  tx.objectStore(HARVEST_STORES.thumbs).delete(contentHash);

  const cropsStore = tx.objectStore(HARVEST_STORES.crops);
  const cropKeys = await requestToPromise(
    cropsStore.index('by_sourceHash').getAllKeys(contentHash),
  );
  for (const key of cropKeys) {
    cropsStore.delete(key);
  }
  return true;
}

/**
 * Deletes Reference Cards and decrements `blobs.refCount` inside one atomic transaction.
 * Prunes orphaned `blobs`, `proxies`, `thumbs`, and `crops` only when unreferenced AND unpinned.
 */
export async function deleteCardsAndGcBlobs(itemIds: readonly string[]): Promise<void> {
  if (itemIds.length === 0) return;
  const prunedHashes: string[] = [];

  await idbBatchTx(
    [
      HARVEST_STORES.items,
      HARVEST_STORES.blobs,
      HARVEST_STORES.proxies,
      HARVEST_STORES.thumbs,
      HARVEST_STORES.crops,
    ],
    'readwrite',
    async (tx) => {
      const itemsStore = tx.objectStore(HARVEST_STORES.items);
      const blobsStore = tx.objectStore(HARVEST_STORES.blobs);
      const decrements = new Map<string, number>();

      for (const itemId of itemIds) {
        const card = (await requestToPromise(itemsStore.get(itemId))) as
          | HarvestReferenceCard
          | undefined;
        if (!card) continue;
        itemsStore.delete(itemId);
        decrements.set(card.contentHash, (decrements.get(card.contentHash) ?? 0) + 1);
      }

      for (const [contentHash, count] of decrements) {
        const blobRec = (await requestToPromise(blobsStore.get(contentHash))) as
          | HarvestBlobRecord
          | undefined;
        if (!blobRec) continue;
        blobsStore.put({ ...blobRec, refCount: Math.max(0, blobRec.refCount - count) });
        const pruned = await pruneIfUnreferenced(tx, contentHash);
        if (pruned) prunedHashes.push(contentHash);
      }
    },
  );

  emitHarvestSyncDelta(HARVEST_STORES.items, itemIds);
  if (prunedHashes.length > 0) {
    emitHarvestSyncDelta(HARVEST_STORES.blobs, prunedHashes);
  }
}

export async function pinBlobsForPaletteItem(
  contentHashes: readonly string[],
  paletteItemId: string,
): Promise<void> {
  const uniqueHashes = [...new Set(contentHashes.filter((h) => h.length > 0))];
  if (uniqueHashes.length === 0) return;
  await idbBatchTx([HARVEST_STORES.blobs], 'readwrite', async (tx) => {
    const blobsStore = tx.objectStore(HARVEST_STORES.blobs);
    for (const contentHash of uniqueHashes) {
      const existing = (await requestToPromise(blobsStore.get(contentHash))) as
        | HarvestBlobRecord
        | undefined;
      if (!existing) continue;
      if (existing.pinnedByPaletteItemIds.includes(paletteItemId)) continue;
      blobsStore.put({
        ...existing,
        pinnedByPaletteItemIds: [...existing.pinnedByPaletteItemIds, paletteItemId],
      });
    }
  });
}

export async function unpinBlobsForPaletteItem(
  contentHashes: readonly string[],
  paletteItemId: string,
): Promise<void> {
  const uniqueHashes = [...new Set(contentHashes.filter((h) => h.length > 0))];
  if (uniqueHashes.length === 0) return;
  await idbBatchTx(
    [HARVEST_STORES.blobs, HARVEST_STORES.proxies, HARVEST_STORES.thumbs, HARVEST_STORES.crops],
    'readwrite',
    async (tx) => {
      const blobsStore = tx.objectStore(HARVEST_STORES.blobs);
      for (const contentHash of uniqueHashes) {
        const existing = (await requestToPromise(blobsStore.get(contentHash))) as
          | HarvestBlobRecord
          | undefined;
        if (!existing) continue;
        const nextPins = existing.pinnedByPaletteItemIds.filter((id) => id !== paletteItemId);
        if (nextPins.length === existing.pinnedByPaletteItemIds.length) continue;
        blobsStore.put({ ...existing, pinnedByPaletteItemIds: nextPins });
        await pruneIfUnreferenced(tx, contentHash);
      }
    },
  );
}

export async function pinBlobForPaletteItem(
  contentHash: string,
  paletteItemId: string,
): Promise<void> {
  await pinBlobsForPaletteItem([contentHash], paletteItemId);
}

export async function unpinBlobForPaletteItem(
  contentHash: string,
  paletteItemId: string,
): Promise<void> {
  await unpinBlobsForPaletteItem([contentHash], paletteItemId);
}

export type HarvestVisualRefResolveResult =
  | { readonly url: string }
  | {
      readonly url: null;
      readonly reason: 'ssr' | 'db_unavailable' | 'crop_missing' | 'blob_missing';
    };

/**
 * Unified resolver for metadata-only `AssetVisualRef` previews:
 * `crop` (`HARVEST_STORES.crops`) -> `thumb` (`HARVEST_STORES.thumbs`) -> `proxy` (`HARVEST_STORES.proxies`).
 * Callers must revoke the returned `blob:` URL on item refresh and `disconnectedCallback`.
 */
export async function resolveHarvestVisualRefObjectUrl(ref: {
  readonly contentHash: string;
  readonly cropRecipe?: HarvestCropRecipe;
}): Promise<HarvestVisualRefResolveResult> {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return { url: null, reason: 'ssr' };
  }
  try {
    if (ref.cropRecipe) {
      const cropKey = computeCropKey(ref.cropRecipe);
      const cropRec = await harvestGet<HarvestCropRecord>(HARVEST_STORES.crops, cropKey);
      if (cropRec?.blob) {
        return { url: URL.createObjectURL(cropRec.blob) };
      }
    }
    const thumbRec = await harvestGet<HarvestDerivativeRecord>(
      HARVEST_STORES.thumbs,
      ref.contentHash,
    );
    if (thumbRec?.blob) {
      return { url: URL.createObjectURL(thumbRec.blob) };
    }
    const proxyRec = await harvestGet<HarvestDerivativeRecord>(
      HARVEST_STORES.proxies,
      ref.contentHash,
    );
    if (proxyRec?.blob) {
      return { url: URL.createObjectURL(proxyRec.blob) };
    }
    return { url: null, reason: ref.cropRecipe ? 'crop_missing' : 'blob_missing' };
  } catch {
    return { url: null, reason: 'db_unavailable' };
  }
}

/**
 * Lazily resolves a promoted `HarvestCropRecipe` preview blob from `ideogram-harvest-v1`
 * into a browser object URL. Callers must revoke the returned URL on disconnect.
 */
export async function resolveHarvestCropObjectUrl(
  cropRecipe: HarvestCropRecipe,
): Promise<string | null> {
  const res = await resolveHarvestVisualRefObjectUrl({
    contentHash: cropRecipe.sourceContentHash,
    cropRecipe,
  });
  return res.url;
}

export async function saveObservationIfAbsentByJobId(
  record: HarvestObservationRecord,
): Promise<boolean> {
  const existing = await harvestIndexGetAll<HarvestObservationRecord>(
    HARVEST_STORES.observations,
    'by_jobId',
    record.jobId,
  );
  if (existing.length > 0) return false;
  await harvestPut(HARVEST_STORES.observations, record, record.observationId);
  return true;
}

export async function saveHarvestEntity(entity: HarvestEntity): Promise<void> {
  await harvestPut(HARVEST_STORES.entities, entity, entity.entityId);
}

export async function saveHarvestJob(job: HarvestJobRecord): Promise<void> {
  await harvestPut(HARVEST_STORES.jobs, job, job.jobId);
}

export async function deleteHarvestJob(jobId: string): Promise<void> {
  await harvestDelete(HARVEST_STORES.jobs, jobId, jobId);
}

const SYNC_ORIGIN_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}-${Date.now()}`;

export function emitHarvestSyncDelta(store: HarvestStoreName, changedIds: readonly string[]): void {
  if (typeof BroadcastChannel === 'undefined' || changedIds.length === 0) return;
  try {
    syncRev += 1;
    const channel = new BroadcastChannel(HARVEST_SYNC_CHANNEL_NAME);
    const payload: HarvestSyncDelta = {
      store,
      changedIds: [...changedIds],
      rev: syncRev,
      at: Date.now(),
      originId: SYNC_ORIGIN_ID,
    };
    channel.postMessage(payload);
    channel.close();
  } catch {
    // Ignore restricted context errors
  }
}

export function subscribeHarvestSyncDeltas(
  listener: (delta: HarvestSyncDelta) => void,
  debounceMs = 150,
): () => void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return () => {};
  }
  let channel: BroadcastChannel | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<HarvestStoreName, Set<string>>();
  let latestRev = 0;

  const flush = () => {
    timer = null;
    for (const [store, ids] of pending) {
      listener({ store, changedIds: [...ids], rev: latestRev, at: Date.now() });
    }
    pending.clear();
  };

  try {
    channel = new BroadcastChannel(HARVEST_SYNC_CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<Partial<HarvestSyncDelta>>) => {
      const data = event.data;
      if (!data?.store || !Array.isArray(data.changedIds)) return;
      if (data.originId === SYNC_ORIGIN_ID) return;
      latestRev = Math.max(latestRev, typeof data.rev === 'number' ? data.rev : 0);
      let bucket = pending.get(data.store);
      if (!bucket) {
        bucket = new Set<string>();
        pending.set(data.store, bucket);
      }
      for (const id of data.changedIds) {
        if (typeof id === 'string') bucket.add(id);
      }
      if (timer === null) {
        timer = setTimeout(flush, debounceMs);
      }
    };
  } catch {
    return () => {};
  }

  return () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending.clear();
    channel?.close();
    channel = null;
  };
}

export async function listGenerationSnapshots(): Promise<readonly GenerationSnapshotRecord[]> {
  const db = await openHarvestDb();
  if (!db) return [];
  const tx = db.transaction(HARVEST_STORES.generationSnapshots, 'readonly');
  const results = await requestToPromise(
    tx.objectStore(HARVEST_STORES.generationSnapshots).getAll(),
  );
  await txDone(tx);
  return (results as GenerationSnapshotRecord[]).sort((a, b) => {
    if (a.evictedFromWorkspace !== b.evictedFromWorkspace) {
      return a.evictedFromWorkspace ? 1 : -1;
    }
    return b.createdAt.localeCompare(a.createdAt);
  });
}

export async function getGenerationSnapshot(
  generationId: string,
): Promise<GenerationSnapshotRecord | null> {
  return harvestGet<GenerationSnapshotRecord>(HARVEST_STORES.generationSnapshots, generationId);
}

export async function putGenerationSnapshot(record: GenerationSnapshotRecord): Promise<boolean> {
  return harvestPut(HARVEST_STORES.generationSnapshots, record, record.generationId);
}

export async function deleteGenerationSnapshot(generationId: string): Promise<boolean> {
  return harvestDelete(HARVEST_STORES.generationSnapshots, generationId, generationId);
}

export async function markGenerationSnapshotsEvicted(
  evictedIds: readonly string[],
): Promise<number> {
  if (evictedIds.length === 0) return 0;
  const changed: string[] = [];
  const updated = await idbBatchTx(
    [HARVEST_STORES.generationSnapshots],
    'readwrite',
    async (tx) => {
      const store = tx.objectStore(HARVEST_STORES.generationSnapshots);
      for (const id of evictedIds) {
        const existing = (await requestToPromise(store.get(id))) as
          | GenerationSnapshotRecord
          | undefined;
        if (existing && !existing.evictedFromWorkspace) {
          store.put({ ...existing, evictedFromWorkspace: true });
          changed.push(id);
        }
      }
      return changed.length;
    },
  );
  if (changed.length > 0) {
    emitHarvestSyncDelta(HARVEST_STORES.generationSnapshots, changed);
  }
  return updated ?? 0;
}

export async function reconcileGenerationSnapshotEvictionFlags(
  liveIds: ReadonlySet<string>,
): Promise<number> {
  const changed: string[] = [];
  const updated = await idbBatchTx(
    [HARVEST_STORES.generationSnapshots],
    'readwrite',
    async (tx) => {
      const store = tx.objectStore(HARVEST_STORES.generationSnapshots);
      const all = (await requestToPromise(store.getAll())) as GenerationSnapshotRecord[];
      for (const snap of all) {
        const shouldBeEvicted = !liveIds.has(snap.generationId);
        if (snap.evictedFromWorkspace !== shouldBeEvicted) {
          store.put({ ...snap, evictedFromWorkspace: shouldBeEvicted });
          changed.push(snap.generationId);
        }
      }
      return changed.length;
    },
  );
  if (changed.length > 0) {
    emitHarvestSyncDelta(HARVEST_STORES.generationSnapshots, changed);
  }
  return updated ?? 0;
}

export async function pruneEvictedGenerationSnapshots(maxEvicted: number): Promise<number> {
  const deleted: string[] = [];
  const limit = Math.max(0, Math.floor(maxEvicted));
  const count = await idbBatchTx([HARVEST_STORES.generationSnapshots], 'readwrite', async (tx) => {
    const store = tx.objectStore(HARVEST_STORES.generationSnapshots);
    const all = (await requestToPromise(store.getAll())) as GenerationSnapshotRecord[];
    const evicted = all
      .filter((s) => s.evictedFromWorkspace)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const excess = evicted.length - limit;
    if (excess <= 0) return 0;
    for (let i = 0; i < excess; i += 1) {
      const target = evicted[i];
      if (!target) continue;
      store.delete(target.generationId);
      deleted.push(target.generationId);
    }
    return deleted.length;
  });
  if (deleted.length > 0) {
    emitHarvestSyncDelta(HARVEST_STORES.generationSnapshots, deleted);
  }
  return count ?? 0;
}
