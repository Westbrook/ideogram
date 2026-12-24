/**
 * Process-global passive GPU lease arbiter for local Node execution.
 *
 * Coordinates local GPU routes (`/api/generate`, `/api/comfy/magic-prompt`,
 * `/api/ollama/*`, `/api/vision/compare-sidecar`) with `VisionQueueManager`
 * without issuing forced Ollama `keep_alive: 0` or ComfyUI `/free` evictions.
 * Stored on `globalThis` so active leases survive Vite dev handler recreation.
 */

interface ActiveLeaseEntry {
  readonly id: symbol;
  readonly routeTag: string;
}

interface GpuLeaseState {
  readonly activeLeases: Map<symbol, ActiveLeaseEntry>;
  graceUntilByRoute: Map<string, number>;
}

declare global {
  var __ideogramGpuLease: GpuLeaseState | undefined;
}

function getState(): GpuLeaseState {
  if (!globalThis.__ideogramGpuLease) {
    globalThis.__ideogramGpuLease = {
      activeLeases: new Map<symbol, ActiveLeaseEntry>(),
      graceUntilByRoute: new Map<string, number>(),
    };
  }
  return globalThis.__ideogramGpuLease;
}

function pruneExpiredGraceWindows(state: GpuLeaseState, nowMs: number): void {
  for (const [routeTag, expiresAt] of state.graceUntilByRoute) {
    if (expiresAt <= nowMs) {
      state.graceUntilByRoute.delete(routeTag);
    }
  }
}

/**
 * Acquires a passive interactive GPU lease for the duration of a local GPU route handler.
 * Returns an idempotent release function safe to call inside `finally`.
 */
export function acquireInteractiveLease(routeTag: string): () => void {
  const state = getState();
  const id = Symbol(routeTag);
  state.activeLeases.set(id, { id, routeTag });
  let released = false;

  return () => {
    if (released) return;
    released = true;
    state.activeLeases.delete(id);
  };
}

/**
 * Extends a short grace window after async HTTP `202 Accepted` submission (e.g. `/api/generate`)
 * so the vision queue holds off until ComfyUI `/queue` registers the submitted job.
 */
export function extendInteractiveGraceWindow(routeTag: string, graceMs = 5_000): void {
  if (!Number.isFinite(graceMs) || graceMs <= 0) return;
  const state = getState();
  const expiresAt = Date.now() + graceMs;
  const current = state.graceUntilByRoute.get(routeTag) ?? 0;
  if (expiresAt > current) {
    state.graceUntilByRoute.set(routeTag, expiresAt);
  }
}

/**
 * Returns `true` while any local interactive GPU lease or post-`202` grace window is active.
 */
export function isInteractiveLeaseActive(nowMs = Date.now()): boolean {
  const state = getState();
  if (state.activeLeases.size > 0) return true;
  pruneExpiredGraceWindows(state, nowMs);
  return state.graceUntilByRoute.size > 0;
}

/**
 * Returns sorted route tags currently holding an active lease or grace window.
 */
export function getActiveInteractiveRoutes(nowMs = Date.now()): readonly string[] {
  const state = getState();
  pruneExpiredGraceWindows(state, nowMs);
  const tags = new Set<string>();
  for (const entry of state.activeLeases.values()) {
    tags.add(entry.routeTag);
  }
  for (const routeTag of state.graceUntilByRoute.keys()) {
    tags.add(routeTag);
  }
  return [...tags].sort();
}

export function resetGpuLeaseForTests(): void {
  globalThis.__ideogramGpuLease = {
    activeLeases: new Map<symbol, ActiveLeaseEntry>(),
    graceUntilByRoute: new Map<string, number>(),
  };
}
