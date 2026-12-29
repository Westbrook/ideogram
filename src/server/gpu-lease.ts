/**
 * Process-global passive GPU lease arbiter for local Node execution.
 *
 * Coordinates local GPU routes (`/api/generate`, `/api/comfy/magic-prompt`,
 * `/api/ollama/*`, `/api/vision/compare-sidecar`) with `VisionQueueManager`
 * without issuing forced Ollama `keep_alive: 0` or ComfyUI `/free` evictions.
 * Stored on `globalThis` so active leases survive Vite dev handler recreation.
 */

export type GpuLeaseOwner = 'interactive' | { readonly kind: 'eval'; readonly runId: string };

interface ActiveLeaseEntry {
  readonly id: symbol;
  readonly routeTag: string;
  readonly owner: GpuLeaseOwner;
  readonly acquiredAtMs: number;
}

interface GraceWindowEntry {
  readonly expiresAt: number;
  readonly owner: GpuLeaseOwner;
}

interface GpuLeaseState {
  readonly activeLeases: Map<symbol, ActiveLeaseEntry>;
  graceUntilByKey: Map<string, GraceWindowEntry>;
}

export interface GpuLeaseDiagnostics {
  readonly interactiveRouteTags: readonly string[];
  readonly evalRunIds: readonly string[];
  readonly interactiveGraceRemainingMs: number;
  readonly anyLeaseActive: boolean;
}

declare global {
  var __ideogramGpuLease: GpuLeaseState | undefined;
}

function getState(): GpuLeaseState {
  if (!globalThis.__ideogramGpuLease) {
    globalThis.__ideogramGpuLease = {
      activeLeases: new Map<symbol, ActiveLeaseEntry>(),
      graceUntilByKey: new Map<string, GraceWindowEntry>(),
    };
  }
  return globalThis.__ideogramGpuLease;
}

function isInteractiveOwner(owner: GpuLeaseOwner): boolean {
  return owner === 'interactive';
}

function ownerGraceKey(routeTag: string, owner: GpuLeaseOwner): string {
  return owner === 'interactive' ? `interactive:${routeTag}` : `eval:${owner.runId}:${routeTag}`;
}

function pruneExpiredGraceWindows(state: GpuLeaseState, nowMs: number): void {
  for (const [key, entry] of state.graceUntilByKey) {
    if (entry.expiresAt <= nowMs) {
      state.graceUntilByKey.delete(key);
    }
  }
}

function acquireLease(routeTag: string, owner: GpuLeaseOwner): () => void {
  const state = getState();
  const id = Symbol(routeTag);
  state.activeLeases.set(id, { id, routeTag, owner, acquiredAtMs: Date.now() });
  let released = false;

  return () => {
    if (released) return;
    released = true;
    state.activeLeases.delete(id);
  };
}

/**
 * Acquires a passive interactive GPU lease for the duration of a local GPU route handler.
 * Returns an idempotent release function safe to call inside `finally`.
 */
export function acquireInteractiveLease(routeTag: string): () => void {
  return acquireLease(routeTag, 'interactive');
}

/**
 * Acquires a partitioned eval GPU lease scoped to a specific `runId`.
 * `VisionQueueManager` yields to eval leases, while `POST /api/evals/vram-handoff`
 * ignores completed eval grace windows when deciding whether to free VRAM.
 */
export function acquireEvalLease(routeTag: string, runId: string): () => void {
  const safeRunId = runId.trim() || 'eval';
  return acquireLease(routeTag, { kind: 'eval', runId: safeRunId });
}

/**
 * Extends a short grace window after async HTTP `202 Accepted` submission (e.g. `/api/generate`)
 * so the vision queue holds off until ComfyUI `/queue` registers the submitted job.
 */
export function extendInteractiveGraceWindow(
  routeTag: string,
  graceMs = 5_000,
  owner: GpuLeaseOwner = 'interactive',
): void {
  if (!Number.isFinite(graceMs) || graceMs <= 0) return;
  const state = getState();
  const key = ownerGraceKey(routeTag, owner);
  const expiresAt = Date.now() + graceMs;
  const current = state.graceUntilByKey.get(key)?.expiresAt ?? 0;
  if (expiresAt > current) {
    state.graceUntilByKey.set(key, { expiresAt, owner });
  }
}

/**
 * Returns `true` while any external studio `'interactive'` lease or grace window is active.
 * Ignores `'eval'` leases so Phase 4A wave-boundary VRAM handoffs never self-block.
 */
export function isExternalInteractiveLeaseActive(nowMs = Date.now()): boolean {
  const state = getState();
  for (const entry of state.activeLeases.values()) {
    if (isInteractiveOwner(entry.owner)) return true;
  }
  pruneExpiredGraceWindows(state, nowMs);
  for (const entry of state.graceUntilByKey.values()) {
    if (isInteractiveOwner(entry.owner)) return true;
  }
  return false;
}

/**
 * Returns `true` while ANY GPU lease or grace window (`'interactive'` or `'eval'`) is active.
 * Consumed by `VisionQueueManager` so background extraction pauses during both studio and eval work.
 */
export function isAnyGpuLeaseActive(nowMs = Date.now()): boolean {
  const state = getState();
  if (state.activeLeases.size > 0) return true;
  pruneExpiredGraceWindows(state, nowMs);
  return state.graceUntilByKey.size > 0;
}

/**
 * Backwards-compatible alias for `isExternalInteractiveLeaseActive()`.
 */
export function isInteractiveLeaseActive(nowMs = Date.now()): boolean {
  return isExternalInteractiveLeaseActive(nowMs);
}

/**
 * Returns sorted route tags currently holding an active `'interactive'` lease or grace window.
 * Eval-owned leases are excluded so background eval runs never report themselves as interactive blockers.
 */
export function getActiveInteractiveRoutes(nowMs = Date.now()): readonly string[] {
  const state = getState();
  pruneExpiredGraceWindows(state, nowMs);
  const tags = new Set<string>();
  for (const entry of state.activeLeases.values()) {
    if (isInteractiveOwner(entry.owner)) {
      tags.add(entry.routeTag);
    }
  }
  for (const [key, entry] of state.graceUntilByKey) {
    if (isInteractiveOwner(entry.owner) && key.startsWith('interactive:')) {
      tags.add(key.slice('interactive:'.length));
    }
  }
  return [...tags].sort();
}

/**
 * Returns structured diagnostics covering interactive studio routes, active eval leases,
 * and remaining interactive grace windows.
 */
export function getGpuLeaseDiagnostics(nowMs = Date.now()): GpuLeaseDiagnostics {
  const state = getState();
  pruneExpiredGraceWindows(state, nowMs);
  const interactiveTags = new Set<string>();
  const evalRunIds = new Set<string>();
  let interactiveGraceRemainingMs = 0;

  for (const entry of state.activeLeases.values()) {
    if (isInteractiveOwner(entry.owner)) {
      interactiveTags.add(entry.routeTag);
    } else if (typeof entry.owner === 'object' && entry.owner.kind === 'eval') {
      evalRunIds.add(entry.owner.runId);
    }
  }
  for (const [key, entry] of state.graceUntilByKey) {
    if (isInteractiveOwner(entry.owner)) {
      if (key.startsWith('interactive:')) {
        interactiveTags.add(key.slice('interactive:'.length));
      }
      interactiveGraceRemainingMs = Math.max(interactiveGraceRemainingMs, entry.expiresAt - nowMs);
    } else if (typeof entry.owner === 'object' && entry.owner.kind === 'eval') {
      evalRunIds.add(entry.owner.runId);
    }
  }

  return {
    interactiveRouteTags: [...interactiveTags].sort(),
    evalRunIds: [...evalRunIds].sort(),
    interactiveGraceRemainingMs,
    anyLeaseActive: state.activeLeases.size > 0 || state.graceUntilByKey.size > 0,
  };
}

export function resetGpuLeaseForTests(): void {
  globalThis.__ideogramGpuLease = {
    activeLeases: new Map<symbol, ActiveLeaseEntry>(),
    graceUntilByKey: new Map<string, GraceWindowEntry>(),
  };
}
