/**
 * Dual-mode local backup and restore for Harvest Projects (`manifest.json` + originals).
 *
 * - Primary (Chromium desktop): File System Access API incremental folder sync
 *   (`showDirectoryPicker`), writing only missing `blobs/<contentHash>.<ext>` files.
 * - Portable fallback (all browsers): uncompressed store-only `.harvest.zip` powered by `fflate`
 *   (`level: 0`) so images are never double-compressed or parsed via bespoke ZIP64 framing.
 *
 * Both restore paths validate paths, entry/byte caps, raster magic bytes, and SHA-256 digests
 * *before* writing metadata in `idbBatchTx`, then rebuild `blobs.refCount`.
 */
import { unzipSync, zipSync } from 'fflate';
import {
  detectRasterImageMimeType,
  type HarvestArchiveBlobEntry,
  type HarvestArchiveManifest,
  type HarvestEntity,
  type HarvestObservationRecord,
  type HarvestProjectRecord,
  type HarvestReferenceCard,
} from '../schema/harvest-types.js';
import {
  HARVEST_STORES,
  type HarvestBlobRecord,
  harvestGet,
  harvestIndexGetAll,
  idbBatchTx,
} from '../state/harvest-storage.js';

export const ARCHIVE_LIMITS = Object.freeze({
  maxEntries: 2_000,
  maxTotalBytes: 2 * 1024 * 1024 * 1024, // 2 GB
});

const MIME_TO_EXT: Readonly<Record<string, HarvestArchiveBlobEntry['ext']>> = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
});

export function mimeTypeToArchiveExt(mimeType: string): HarvestArchiveBlobEntry['ext'] {
  return MIME_TO_EXT[mimeType.toLowerCase()] ?? 'png';
}

export function isSafeArchivePath(entryPath: string): boolean {
  if (!entryPath || entryPath.startsWith('/') || entryPath.startsWith('\\')) return false;
  if (entryPath.includes('\0') || entryPath.includes('\\')) return false;
  const parts = entryPath.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return false;
  }
  return true;
}

/** Minimal structural File System Access API types (avoids `@types/wicg-file-system-access`). */
export interface ArchiveWritableStream {
  write(data: Uint8Array | string | Blob): Promise<void>;
  close(): Promise<void>;
}

export interface ArchiveFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<Blob>;
  createWritable(): Promise<ArchiveWritableStream>;
}

export interface ArchiveDirectoryHandle {
  readonly kind: 'directory';
  readonly name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<ArchiveFileHandle>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<ArchiveDirectoryHandle>;
}

export interface HarvestArchivePayload {
  readonly manifest: HarvestArchiveManifest;
  readonly blobBytesByHash: ReadonlyMap<string, Uint8Array>;
}

export type ArchiveConflictPolicy = 'fork' | 'replace';

export interface ArchiveRestoreResult {
  readonly projectId: string;
  readonly forkedFromProjectId: string | null;
  readonly itemsCount: number;
  readonly blobsImported: number;
  readonly observationsCount: number;
  readonly entitiesCount: number;
}

export class HarvestArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HarvestArchiveError';
  }
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle === 'undefined') {
    throw new HarvestArchiveError('Web Crypto SHA-256 is unavailable in this runtime.');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += (view[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

export function supportsDirectoryPicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
      'function'
  );
}

export async function pickArchiveDirectory(): Promise<ArchiveDirectoryHandle | null> {
  if (!supportsDirectoryPicker()) return null;
  const picker = (
    window as unknown as {
      showDirectoryPicker: (options?: {
        mode?: 'read' | 'readwrite';
      }) => Promise<ArchiveDirectoryHandle>;
    }
  ).showDirectoryPicker;
  return picker({ mode: 'readwrite' });
}

export function validateArchiveManifest(raw: unknown): HarvestArchiveManifest {
  if (!raw || typeof raw !== 'object') {
    throw new HarvestArchiveError('Archive manifest is missing or not an object.');
  }
  const candidate = raw as Partial<HarvestArchiveManifest>;
  if (candidate.archiveVersion !== 1) {
    throw new HarvestArchiveError(
      `Unsupported archiveVersion: ${String(candidate.archiveVersion)}.`,
    );
  }
  if (!candidate.project || typeof candidate.project.projectId !== 'string') {
    throw new HarvestArchiveError('Archive manifest is missing a valid project record.');
  }
  if (
    !Array.isArray(candidate.items) ||
    !Array.isArray(candidate.observations) ||
    !Array.isArray(candidate.entities) ||
    !Array.isArray(candidate.blobs)
  ) {
    throw new HarvestArchiveError('Archive manifest arrays are missing or malformed.');
  }
  return candidate as HarvestArchiveManifest;
}

export async function buildProjectArchivePayload(
  projectId: string,
): Promise<HarvestArchivePayload> {
  const project = await harvestGet<HarvestProjectRecord>(HARVEST_STORES.boards, projectId);
  if (!project) {
    throw new HarvestArchiveError(`Harvest project '${projectId}' was not found.`);
  }
  const items = await harvestIndexGetAll<HarvestReferenceCard>(
    HARVEST_STORES.items,
    'by_project',
    projectId,
  );
  const entities = await harvestIndexGetAll<HarvestEntity>(
    HARVEST_STORES.entities,
    'by_project',
    projectId,
  );

  const uniqueHashes = new Set(items.map((item) => item.contentHash));
  const observationsById = new Map<string, HarvestObservationRecord>();
  const blobs: HarvestArchiveBlobEntry[] = [];
  const blobBytesByHash = new Map<string, Uint8Array>();

  for (const contentHash of uniqueHashes) {
    const obs = await harvestIndexGetAll<HarvestObservationRecord>(
      HARVEST_STORES.observations,
      'by_hash',
      contentHash,
    );
    for (const rec of obs) {
      observationsById.set(rec.observationId, rec);
    }
    const blobRec = await harvestGet<HarvestBlobRecord>(HARVEST_STORES.blobs, contentHash);
    if (!blobRec) continue;
    const bytes = new Uint8Array(await blobRec.blob.arrayBuffer());
    const ext = mimeTypeToArchiveExt(blobRec.mimeType);
    blobs.push({
      contentHash,
      mimeType: blobRec.mimeType,
      byteLength: bytes.byteLength,
      ext,
    });
    blobBytesByHash.set(contentHash, bytes);
  }

  const manifest: HarvestArchiveManifest = {
    archiveVersion: 1,
    exportedAt: new Date().toISOString(),
    project,
    items,
    observations: [...observationsById.values()],
    entities,
    blobs,
  };

  return { manifest, blobBytesByHash };
}

/**
 * Pure: packs a `HarvestArchivePayload` into an uncompressed store-only `.harvest.zip` byte array.
 */
export function encodeArchiveToZipBytes(payload: HarvestArchivePayload): Uint8Array {
  const files: Record<string, Uint8Array> = {
    'manifest.json': new TextEncoder().encode(JSON.stringify(payload.manifest, null, 2)),
  };
  for (const entry of payload.manifest.blobs) {
    const bytes = payload.blobBytesByHash.get(entry.contentHash);
    if (!bytes) continue;
    files[`blobs/${entry.contentHash}.${entry.ext}`] = bytes;
  }
  return zipSync(files, { level: 0 });
}

export async function exportProjectToZipBlob(projectId: string): Promise<Blob> {
  const payload = await buildProjectArchivePayload(projectId);
  const zipBytes = encodeArchiveToZipBytes(payload);
  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  return new Blob([copy.buffer], { type: 'application/zip' });
}

/**
 * Pure: extracts, path-validates, size-limits, MIME-verifies, and SHA-256-verifies a `.harvest.zip`.
 */
export async function decodeAndVerifyArchiveZipBytes(
  zipBytes: Uint8Array,
): Promise<HarvestArchivePayload> {
  if (zipBytes.byteLength > ARCHIVE_LIMITS.maxTotalBytes) {
    throw new HarvestArchiveError('Archive exceeds the maximum allowed byte size.');
  }
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(zipBytes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new HarvestArchiveError(`Failed to read .harvest.zip archive: ${msg}`);
  }

  const entryNames = Object.keys(unzipped);
  if (entryNames.length > ARCHIVE_LIMITS.maxEntries) {
    throw new HarvestArchiveError(
      `Archive contains too many entries (${entryNames.length} > ${ARCHIVE_LIMITS.maxEntries}).`,
    );
  }

  let totalBytes = 0;
  for (const name of entryNames) {
    if (!isSafeArchivePath(name)) {
      throw new HarvestArchiveError(`Rejected unsafe archive entry path: '${name}'.`);
    }
    totalBytes += unzipped[name]?.byteLength ?? 0;
    if (totalBytes > ARCHIVE_LIMITS.maxTotalBytes) {
      throw new HarvestArchiveError('Uncompressed archive payload exceeds size limit.');
    }
  }

  const manifestBytes = unzipped['manifest.json'];
  if (!manifestBytes) {
    throw new HarvestArchiveError('Archive is missing manifest.json.');
  }
  let parsedManifest: unknown;
  try {
    parsedManifest = JSON.parse(new TextDecoder('utf-8').decode(manifestBytes));
  } catch {
    throw new HarvestArchiveError('Archive manifest.json contains invalid JSON.');
  }
  const manifest = validateArchiveManifest(parsedManifest);

  const blobBytesByHash = new Map<string, Uint8Array>();
  for (const entry of manifest.blobs) {
    const relPath = `blobs/${entry.contentHash}.${entry.ext}`;
    if (!isSafeArchivePath(relPath)) {
      throw new HarvestArchiveError(`Unsafe blob path in manifest: '${relPath}'.`);
    }
    const bytes = unzipped[relPath];
    if (!bytes) {
      throw new HarvestArchiveError(`Missing blob file in archive: '${relPath}'.`);
    }
    const detectedMime = detectRasterImageMimeType(bytes);
    if (!detectedMime) {
      throw new HarvestArchiveError(`Rejected non-raster or SVG payload at '${relPath}'.`);
    }
    const actualHash = await computeSha256Hex(bytes);
    if (actualHash !== entry.contentHash) {
      throw new HarvestArchiveError(
        `SHA-256 mismatch for '${relPath}' (expected ${entry.contentHash}, got ${actualHash}).`,
      );
    }
    blobBytesByHash.set(entry.contentHash, bytes);
  }

  return { manifest, blobBytesByHash };
}

function forkManifestForCollision(manifest: HarvestArchiveManifest): {
  readonly project: HarvestProjectRecord;
  readonly items: readonly HarvestReferenceCard[];
  readonly entities: readonly HarvestEntity[];
} {
  const newProjectId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `proj-${crypto.randomUUID()}`
      : `proj-${Date.now()}`;
  const itemIdMap = new Map<string, string>();
  const entityIdMap = new Map<string, string>();

  for (const item of manifest.items) {
    itemIdMap.set(
      item.itemId,
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `item-${crypto.randomUUID()}`
        : `item-${Math.random().toString(36).slice(2)}`,
    );
  }
  for (const entity of manifest.entities) {
    entityIdMap.set(
      entity.entityId,
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `ent-${crypto.randomUUID()}`
        : `ent-${Math.random().toString(36).slice(2)}`,
    );
  }

  const project: HarvestProjectRecord = {
    ...manifest.project,
    projectId: newProjectId,
    name: `${manifest.project.name} (Imported)`,
    updatedAt: new Date().toISOString(),
  };
  const items: HarvestReferenceCard[] = manifest.items.map((item) => ({
    ...item,
    itemId: itemIdMap.get(item.itemId) ?? item.itemId,
    projectId: newProjectId,
  }));
  const entities: HarvestEntity[] = manifest.entities.map((entity) => ({
    ...entity,
    entityId: entityIdMap.get(entity.entityId) ?? entity.entityId,
    projectId: newProjectId,
    mergedIntoId: entity.mergedIntoId ? (entityIdMap.get(entity.mergedIntoId) ?? null) : null,
    memberRefs: entity.memberRefs.map((ref) => ({
      ...ref,
      itemId: itemIdMap.get(ref.itemId) ?? ref.itemId,
    })),
    conflictFlags: entity.conflictFlags.map((flag) => ({
      ...flag,
      itemId: itemIdMap.get(flag.itemId) ?? flag.itemId,
    })),
  }));

  return { project, items, entities };
}

/**
 * Blob-first restore into `ideogram-harvest-v1`, rebuilding `blobs.refCount` transactionally.
 */
export async function restoreArchivePayloadToStorage(
  payload: HarvestArchivePayload,
  options?: { readonly onConflict?: ArchiveConflictPolicy },
): Promise<ArchiveRestoreResult> {
  const existing = await harvestGet<HarvestProjectRecord>(
    HARVEST_STORES.boards,
    payload.manifest.project.projectId,
  );
  const policy: ArchiveConflictPolicy = options?.onConflict ?? 'fork';
  const shouldFork = Boolean(existing) && policy === 'fork';

  const resolved = shouldFork
    ? forkManifestForCollision(payload.manifest)
    : {
        project: payload.manifest.project,
        items: payload.manifest.items,
        entities: payload.manifest.entities,
      };

  // Compute exact refCount additions for restored cards
  const refCountsByHash = new Map<string, number>();
  for (const item of resolved.items) {
    refCountsByHash.set(item.contentHash, (refCountsByHash.get(item.contentHash) ?? 0) + 1);
  }

  // Step 1: persist verified blobs FIRST before any metadata references
  let blobsImported = 0;
  await idbBatchTx([HARVEST_STORES.blobs], 'readwrite', async (tx) => {
    const store = tx.objectStore(HARVEST_STORES.blobs);
    for (const entry of payload.manifest.blobs) {
      const bytes = payload.blobBytesByHash.get(entry.contentHash);
      if (!bytes) continue;
      const existing = await new Promise<HarvestBlobRecord | undefined>((resolve, reject) => {
        const req = store.get(entry.contentHash);
        req.onsuccess = () => resolve(req.result as HarvestBlobRecord | undefined);
        req.onerror = () => reject(req.error ?? new Error('Failed to read existing blob record'));
      });
      const importedRefCount = refCountsByHash.get(entry.contentHash) ?? 1;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const record: HarvestBlobRecord = {
        contentHash: entry.contentHash,
        blob: new Blob([copy.buffer], { type: entry.mimeType }),
        mimeType: entry.mimeType,
        byteLength: bytes.byteLength,
        refCount: existing ? existing.refCount + importedRefCount : importedRefCount,
        pinnedByPaletteItemIds: existing ? [...existing.pinnedByPaletteItemIds] : [],
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      };
      store.put(record);
      blobsImported += 1;
    }
  });

  // Step 2: persist project, items, observations, entities in one atomic transaction
  await idbBatchTx(
    [
      HARVEST_STORES.boards,
      HARVEST_STORES.items,
      HARVEST_STORES.observations,
      HARVEST_STORES.entities,
    ],
    'readwrite',
    async (tx) => {
      tx.objectStore(HARVEST_STORES.boards).put(resolved.project);
      const itemsStore = tx.objectStore(HARVEST_STORES.items);
      for (const item of resolved.items) itemsStore.put(item);
      const obsStore = tx.objectStore(HARVEST_STORES.observations);
      for (const obs of payload.manifest.observations) obsStore.put(obs);
      const entStore = tx.objectStore(HARVEST_STORES.entities);
      for (const ent of resolved.entities) entStore.put(ent);
    },
  );

  return {
    projectId: resolved.project.projectId,
    forkedFromProjectId: shouldFork ? payload.manifest.project.projectId : null,
    itemsCount: resolved.items.length,
    blobsImported,
    observationsCount: payload.manifest.observations.length,
    entitiesCount: resolved.entities.length,
  };
}

export async function importProjectFromZipBlob(
  zipBlob: Blob,
  options?: { readonly onConflict?: ArchiveConflictPolicy },
): Promise<ArchiveRestoreResult> {
  const bytes = new Uint8Array(await zipBlob.arrayBuffer());
  const payload = await decodeAndVerifyArchiveZipBytes(bytes);
  return restoreArchivePayloadToStorage(payload, options);
}

/**
 * Incrementally syncs a Harvest Project to a user-selected File System Access directory,
 * writing only missing `blobs/<contentHash>.<ext>` originals.
 */
export async function syncProjectToDirectory(
  projectId: string,
  dirHandle: ArchiveDirectoryHandle,
): Promise<{ readonly blobsWritten: number; readonly blobsSkipped: number }> {
  const payload = await buildProjectArchivePayload(projectId);
  const blobsDir = await dirHandle.getDirectoryHandle('blobs', { create: true });

  let blobsWritten = 0;
  let blobsSkipped = 0;

  for (const entry of payload.manifest.blobs) {
    const filename = `${entry.contentHash}.${entry.ext}`;
    let alreadyExists = false;
    try {
      const existingHandle = await blobsDir.getFileHandle(filename, { create: false });
      const file = await existingHandle.getFile();
      alreadyExists = file.size === entry.byteLength;
    } catch {
      alreadyExists = false;
    }
    if (alreadyExists) {
      blobsSkipped += 1;
      continue;
    }
    const bytes = payload.blobBytesByHash.get(entry.contentHash);
    if (!bytes) continue;
    const handle = await blobsDir.getFileHandle(filename, { create: true });
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
    blobsWritten += 1;
  }

  const manifestHandle = await dirHandle.getFileHandle('manifest.json', { create: true });
  const manifestWritable = await manifestHandle.createWritable();
  await manifestWritable.write(JSON.stringify(payload.manifest, null, 2));
  await manifestWritable.close();

  return { blobsWritten, blobsSkipped };
}

export async function restoreProjectFromDirectory(
  dirHandle: ArchiveDirectoryHandle,
  options?: { readonly onConflict?: ArchiveConflictPolicy },
): Promise<ArchiveRestoreResult> {
  const manifestHandle = await dirHandle.getFileHandle('manifest.json', { create: false });
  const manifestText = await (await manifestHandle.getFile()).text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestText);
  } catch {
    throw new HarvestArchiveError('Folder manifest.json contains invalid JSON.');
  }
  const manifest = validateArchiveManifest(parsed);
  if (manifest.blobs.length > ARCHIVE_LIMITS.maxEntries) {
    throw new HarvestArchiveError('Folder archive exceeds maximum allowed blob count.');
  }

  const blobsDir = await dirHandle.getDirectoryHandle('blobs', { create: false });
  const blobBytesByHash = new Map<string, Uint8Array>();

  for (const entry of manifest.blobs) {
    const filename = `${entry.contentHash}.${entry.ext}`;
    if (!isSafeArchivePath(`blobs/${filename}`)) {
      throw new HarvestArchiveError(`Unsafe blob filename in manifest: '${filename}'.`);
    }
    const handle = await blobsDir.getFileHandle(filename, { create: false });
    const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
    const detectedMime = detectRasterImageMimeType(bytes);
    if (!detectedMime) {
      throw new HarvestArchiveError(`Rejected non-raster or SVG payload at '${filename}'.`);
    }
    const actualHash = await computeSha256Hex(bytes);
    if (actualHash !== entry.contentHash) {
      throw new HarvestArchiveError(`SHA-256 mismatch for '${filename}'.`);
    }
    blobBytesByHash.set(entry.contentHash, bytes);
  }

  return restoreArchivePayloadToStorage({ manifest, blobBytesByHash }, options);
}
