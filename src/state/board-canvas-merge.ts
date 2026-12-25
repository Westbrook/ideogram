/**
 * Pure merge of board canvases written by another surface/tab into the in-memory `/boards` state.
 * Kept dependency-free (types only) so both the boards store and routing helpers can import it.
 */
import type { BoardArtboardRecord, MultiBoardCanvasDocument } from './workspace-storage.js';

export function artboardContentKey(ab: BoardArtboardRecord): string {
  return JSON.stringify([
    ab.title,
    ab.draft,
    ab.latestGenerationId,
    ab.latestImageUrl,
    ab.latestSeed,
    ab.tags,
    ab.paletteItemIds,
    ab.appliedSeeds ?? [],
  ]);
}

/**
 * Merges board documents written by another surface/tab into the in-memory `/boards` state:
 * - adds canvases that do not exist yet,
 * - patches artboards whose stored copy is strictly newer and differs in content,
 * - appends artboards created externally after the in-memory canvas was last changed (so locally
 *   deleted artboards are never resurrected by a stale broadcast).
 */
export function mergeExternalBoardCanvases(
  memory: readonly MultiBoardCanvasDocument[],
  stored: readonly MultiBoardCanvasDocument[],
): {
  readonly canvases: readonly MultiBoardCanvasDocument[];
  readonly patchedArtboardIds: readonly string[];
  readonly changed: boolean;
} {
  const patched: string[] = [];
  let changed = false;
  const memoryIds = new Set(memory.map((c) => c.id));
  const storedById = new Map(stored.map((c) => [c.id, c]));

  const merged = memory.map((memCanvas) => {
    const storedCanvas = storedById.get(memCanvas.id);
    if (!storedCanvas) return memCanvas;
    let canvasChanged = false;
    const memArtboardIds = new Set(memCanvas.artboards.map((a) => a.id));
    const storedAbById = new Map(storedCanvas.artboards.map((a) => [a.id, a]));
    const nextArtboards = memCanvas.artboards.map((memAb) => {
      const storedAb = storedAbById.get(memAb.id);
      if (!storedAb) return memAb;
      if (storedAb.updatedAt <= memAb.updatedAt) return memAb;
      if (artboardContentKey(storedAb) === artboardContentKey(memAb)) return memAb;
      canvasChanged = true;
      patched.push(memAb.id);
      return { ...memAb, ...storedAb, x: memAb.x, y: memAb.y };
    });
    for (const storedAb of storedCanvas.artboards) {
      if (memArtboardIds.has(storedAb.id)) continue;
      if (storedAb.createdAt <= memCanvas.updatedAt) continue;
      canvasChanged = true;
      patched.push(storedAb.id);
      nextArtboards.push(storedAb);
    }
    if (!canvasChanged) return memCanvas;
    changed = true;
    return { ...memCanvas, artboards: nextArtboards };
  });

  for (const storedCanvas of stored) {
    if (memoryIds.has(storedCanvas.id)) continue;
    changed = true;
    merged.push(storedCanvas);
  }

  return { canvases: merged, patchedArtboardIds: patched, changed };
}
