/**
 * Phase 4A.1 — Client-side ReferenceMultiLatent plate helpers for `/elements` and Studio.
 *
 * - Character & Costume items default to `raw-bbox` when they carry a primary `visualRef`.
 * - Object/Prop (`element`) items are opt-in via `setPaletteItemReferencePlateMode()`.
 * - BiRefNet Cutout (`#808080`) is opt-in via `deriveBiRefNetCutoutForItem()` (calls `/api/evals/derive-reference`).
 * - `materializeReferencePlateFile()` produces a PNG `File` ready for `attachments.referenceImages`.
 *
 * Strictly SSR-safe: never touches browser-only globals at module evaluation time.
 */
import type { AssetReferencePlate, AssetVisualRef } from '../schema/harvest-types.js';
import type { IdeogramBBox } from '../schema/ideogram-types.js';
import { resolveHarvestCropObjectUrl } from '../state/harvest-storage.js';
import { type SharedPaletteItem, saveSharedPaletteItem } from '../state/workspace-storage.js';

export interface ResolvedReferencePlateInfo {
  readonly item: SharedPaletteItem;
  readonly visualRef: AssetVisualRef;
  readonly enabled: boolean;
  readonly mode: 'raw-bbox' | 'cutout';
  readonly contentHash: string;
  readonly bbox?: IdeogramBBox;
  readonly artifactUrl?: string;
  readonly cacheKey?: string;
}

function getItemVisualRefs(item: SharedPaletteItem): readonly AssetVisualRef[] {
  if ('visualRefs' in item && Array.isArray(item.visualRefs)) {
    return item.visualRefs;
  }
  return [];
}

/**
 * Resolves whether a `/elements` item can attach a `ReferenceMultiLatent` image plate
 * and whether it is enabled by default (Character & Costume = ON; Object/Prop = opt-in).
 */
export function resolveReferencePlateInfo(
  item: SharedPaletteItem,
): ResolvedReferencePlateInfo | null {
  if (item.kind !== 'character' && item.kind !== 'costume' && item.kind !== 'element') {
    return null;
  }
  const primary = getItemVisualRefs(item)[0];
  if (!primary?.contentHash) return null;

  const isDefaultKind = item.kind === 'character' || item.kind === 'costume';
  const plate = primary.referencePlate;
  const enabled = isDefaultKind ? true : Boolean(plate);
  const mode: 'raw-bbox' | 'cutout' = plate?.mode ?? 'raw-bbox';

  return {
    item,
    visualRef: primary,
    enabled,
    mode,
    contentHash: primary.contentHash,
    ...(primary.cropRecipe?.bbox ? { bbox: primary.cropRecipe.bbox } : {}),
    ...(plate?.artifactUrl ? { artifactUrl: plate.artifactUrl } : {}),
    ...(plate?.cacheKey ? { cacheKey: plate.cacheKey } : {}),
  };
}

/**
 * Updates `visualRefs[0].referencePlate` on a Character, Costume, or Object/Prop item
 * and persists it to workspace storage.
 */
export async function updatePaletteItemReferencePlate(
  item: SharedPaletteItem,
  plate: AssetReferencePlate | null,
): Promise<SharedPaletteItem> {
  if (item.kind !== 'character' && item.kind !== 'costume' && item.kind !== 'element') {
    return item;
  }
  const refs = getItemVisualRefs(item);
  if (refs.length === 0) return item;

  const nextRefs: AssetVisualRef[] = refs.map((ref, idx) => {
    if (idx !== 0) return ref;
    if (!plate) {
      const { referencePlate: _omit, ...rest } = ref;
      return rest;
    }
    return { ...ref, referencePlate: plate };
  });

  const updated: SharedPaletteItem = {
    ...item,
    visualRefs: nextRefs,
    updatedAt: new Date().toISOString(),
  };
  await saveSharedPaletteItem(updated);
  return updated;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function loadCropBlob(
  info: ResolvedReferencePlateInfo,
  fetchImpl: typeof fetch,
): Promise<Blob | null> {
  const recipe = info.visualRef.cropRecipe ?? {
    sourceContentHash: info.contentHash,
    bbox: info.bbox ?? ([0, 0, 1000, 1000] as IdeogramBBox),
    paddingPct: 0,
    derivationMode: 'raw-bbox' as const,
    recipeVersion: 1 as const,
  };
  const objectUrl = await resolveHarvestCropObjectUrl(recipe);
  if (!objectUrl) return null;
  try {
    const res = await fetchImpl(objectUrl);
    if (!res.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

/**
 * Opt-in BiRefNet Cutout (`#808080`) derivation for a `/elements` item.
 * Calls `POST /api/evals/derive-reference` with `mode: 'cutout'` and persists the returned
 * `artifactUrl` / `cacheKey` onto `item.visualRefs[0].referencePlate`.
 */
export async function deriveBiRefNetCutoutForItem(
  item: SharedPaletteItem,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  readonly ok: boolean;
  readonly updatedItem?: SharedPaletteItem;
  readonly error?: string;
}> {
  const info = resolveReferencePlateInfo(item);
  if (!info) {
    return { ok: false, error: 'Item has no visual reference crop to derive a cutout from.' };
  }
  const blob = await loadCropBlob(info, fetchImpl);
  if (!blob) {
    return {
      ok: false,
      error: 'Source image blob is not available in local Harvest storage.',
    };
  }
  const sourceImageBase64 = await blobToBase64(blob);
  const bbox: IdeogramBBox = [0, 0, 1000, 1000];
  const entityKind: 'character' | 'costume' = item.kind === 'costume' ? 'costume' : 'character';

  const res = await fetchImpl('/api/evals/derive-reference', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'cutout',
      sourceImageBase64,
      bbox,
      entityKind,
      entityLabel: item.name,
    }),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    readonly artifactUrl?: string;
    readonly cacheKey?: string;
    readonly error?: string;
  };
  if (!res.ok || !payload.artifactUrl) {
    return {
      ok: false,
      error: payload.error ?? `BiRefNet cutout derivation failed (HTTP ${res.status}).`,
    };
  }

  const updatedItem = await updatePaletteItemReferencePlate(item, {
    mode: 'cutout',
    artifactUrl: payload.artifactUrl,
    ...(payload.cacheKey ? { cacheKey: payload.cacheKey } : {}),
    updatedAt: new Date().toISOString(),
  });
  return { ok: true, updatedItem };
}

/**
 * Materializes a `File` (PNG) from a `/elements` item's reference plate (`cutout` artifact URL
 * or `raw-bbox` crop from local Harvest IndexedDB) for attaching to `attachments.referenceImages`.
 */
export async function materializeReferencePlateFile(
  item: SharedPaletteItem,
  fetchImpl: typeof fetch = fetch,
): Promise<File | null> {
  const info = resolveReferencePlateInfo(item);
  if (!info) return null;
  const safeName = `ref-${item.kind}-${item.id.replace(/[^a-zA-Z0-9_-]/g, '')}.png`;

  if (info.mode === 'cutout' && info.artifactUrl) {
    try {
      const res = await fetchImpl(info.artifactUrl, { cache: 'no-store' });
      if (res.ok) {
        const blob = await res.blob();
        return new File([blob], safeName, { type: blob.type || 'image/png' });
      }
    } catch {
      // Fall back to raw-bbox crop below
    }
  }

  const blob = await loadCropBlob(info, fetchImpl);
  if (!blob) return null;
  return new File([blob], safeName, { type: blob.type || 'image/png' });
}
