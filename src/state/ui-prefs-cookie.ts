/**
 * Compact same-origin HTTP cookie mirror for lightweight UI layout & chrome preferences.
 *
 * Why a cookie in addition to `localStorage` / `IndexedDB`?
 * `localStorage` and `IndexedDB` are invisible to the SSR server, so the first HTML paint
 * always falls back to default tabs, split-pane widths, overlay toggles, and zoom until
 * client hydration finishes. Mirroring the small (~250 B) layout subset into a first-party
 * `SameSite=Lax` cookie lets SSR render the user's exact chrome on frame 0 with zero flash
 * and zero Lit Declarative Shadow DOM hydration mismatch.
 */
import type { BoardsUiPreferences, CanvasUiPreferences } from './workspace-storage.js';

export const UI_PREFS_COOKIE_NAME = 'ideogram_ui_prefs';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365; // 1 year

export interface UiPrefsCookieState {
  /** Shared appearance preference (`auto` | `light` | `dark`). */
  readonly appearance?: CanvasUiPreferences['appearance'];
  /** Subset of `/boards` layout & chrome preferences. */
  readonly boards?: Partial<BoardsUiPreferences>;
  /** Last active `/boards` viewport zoom (e.g. `0.35`). */
  readonly boardsZoom?: number;
  /** Subset of `/canvas` layout & chrome preferences. */
  readonly canvas?: Partial<CanvasUiPreferences>;
}

interface CompactCookieWire {
  readonly v?: 1;
  readonly ap?: 'auto' | 'light' | 'dark';
  readonly b?: {
    readonly lp?: number;
    readonly lm?: 'rail' | 'expanded';
    readonly lt?: 'artboards' | 'palette';
    readonly ip?: number;
    readonly ic?: 0 | 1;
    readonly bb?: 0 | 1;
    readonly z?: number;
  };
  readonly c?: {
    readonly lm?: 'rail' | 'expanded';
    readonly lp?: number;
    readonly id?: 'right' | 'bottom';
    readonly ip?: number;
    readonly bp?: number;
    readonly ic?: 0 | 1;
    readonly it?: 'design' | 'envelope' | 'json';
    readonly db?: 0 | 1;
    readonly rs?: number;
    readonly bt?: 0 | 1;
    readonly tp?: 0 | 1;
    readonly an?: 0 | 1;
  };
}

function clampNum(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, value));
}

function clampInt(value: unknown, min: number, max: number): number | undefined {
  const n = clampNum(value, min, max);
  return n === undefined ? undefined : Math.round(n);
}

function roundZoom(value: unknown): number | undefined {
  const n = clampNum(value, 0.1, 4);
  return n === undefined ? undefined : Math.round(n * 1000) / 1000;
}

export function serializeUiPrefsCookieValue(state: UiPrefsCookieState): string {
  const wire: {
    v: 1;
    ap?: 'auto' | 'light' | 'dark';
    b?: CompactCookieWire['b'];
    c?: CompactCookieWire['c'];
  } = { v: 1 };

  if (state.appearance === 'auto' || state.appearance === 'light' || state.appearance === 'dark') {
    wire.ap = state.appearance;
  }

  if (state.boards || state.boardsZoom !== undefined) {
    const b = state.boards;
    const bWire: NonNullable<CompactCookieWire['b']> = {
      ...(b?.leftSplitPct !== undefined ? { lp: clampInt(b.leftSplitPct, 14, 34) } : {}),
      ...(b?.leftPanelMode === 'rail' || b?.leftPanelMode === 'expanded'
        ? { lm: b.leftPanelMode }
        : {}),
      ...(b?.leftActiveTab === 'artboards' || b?.leftActiveTab === 'palette'
        ? { lt: b.leftActiveTab }
        : {}),
      ...(b?.inspectorRightSplitPct !== undefined
        ? { ip: clampInt(b.inspectorRightSplitPct, 46, 82) }
        : {}),
      ...(typeof b?.inspectorCollapsed === 'boolean' ? { ic: b.inspectorCollapsed ? 1 : 0 } : {}),
      ...(typeof b?.showBBoxOverlays === 'boolean' ? { bb: b.showBBoxOverlays ? 1 : 0 } : {}),
      ...(state.boardsZoom !== undefined ? { z: roundZoom(state.boardsZoom) } : {}),
    };
    if (Object.keys(bWire).length > 0) {
      wire.b = bWire;
    }
  }

  if (state.canvas) {
    const c = state.canvas;
    const cWire: NonNullable<CompactCookieWire['c']> = {
      ...(c.leftPanelMode === 'rail' || c.leftPanelMode === 'expanded'
        ? { lm: c.leftPanelMode }
        : {}),
      ...(c.leftSplitPct !== undefined ? { lp: clampInt(c.leftSplitPct, 11, 34) } : {}),
      ...(c.inspectorDock === 'right' || c.inspectorDock === 'bottom'
        ? { id: c.inspectorDock }
        : {}),
      ...(c.inspectorRightSplitPct !== undefined
        ? { ip: clampInt(c.inspectorRightSplitPct, 42, 84) }
        : {}),
      ...(c.inspectorBottomSplitPct !== undefined
        ? { bp: clampInt(c.inspectorBottomSplitPct, 32, 82) }
        : {}),
      ...(typeof c.inspectorCollapsed === 'boolean' ? { ic: c.inspectorCollapsed ? 1 : 0 } : {}),
      ...(c.inspectorTab === 'design' ||
      c.inspectorTab === 'envelope' ||
      c.inspectorTab === 'json'
        ? { it: c.inspectorTab }
        : {}),
      ...(typeof c.debugUiEnabled === 'boolean' ? { db: c.debugUiEnabled ? 1 : 0 } : {}),
      ...(c.referenceStripHeightPx !== undefined
        ? { rs: clampInt(c.referenceStripHeightPx, 128, 380) }
        : {}),
      ...(typeof c.showBBoxTags === 'boolean' ? { bt: c.showBBoxTags ? 1 : 0 } : {}),
      ...(typeof c.showTextPreview === 'boolean' ? { tp: c.showTextPreview ? 1 : 0 } : {}),
      ...(typeof c.autoProposeNormalization === 'boolean'
        ? { an: c.autoProposeNormalization ? 1 : 0 }
        : {}),
    };
    if (Object.keys(cWire).length > 0) {
      wire.c = cWire;
    }
  }

  return encodeURIComponent(JSON.stringify(wire));
}

export function parseUiPrefsCookieValue(rawValue: string | null | undefined): UiPrefsCookieState {
  if (!rawValue) return {};
  try {
    const decoded = decodeURIComponent(rawValue);
    const parsed = JSON.parse(decoded) as CompactCookieWire;
    if (!parsed || typeof parsed !== 'object') return {};

    const appearance =
      parsed.ap === 'auto' || parsed.ap === 'light' || parsed.ap === 'dark'
        ? parsed.ap
        : undefined;

    let boards: Partial<BoardsUiPreferences> | undefined;
    let boardsZoom: number | undefined;
    if (parsed.b && typeof parsed.b === 'object') {
      const b = parsed.b;
      const lp = clampInt(b.lp, 14, 34);
      const ip = clampInt(b.ip, 46, 82);
      const out: {
        leftSplitPct?: number;
        leftPanelMode?: 'rail' | 'expanded';
        leftActiveTab?: 'artboards' | 'palette';
        inspectorRightSplitPct?: number;
        inspectorCollapsed?: boolean;
        showBBoxOverlays?: boolean;
      } = {};
      if (lp !== undefined) out.leftSplitPct = lp;
      if (b.lm === 'rail' || b.lm === 'expanded') out.leftPanelMode = b.lm;
      if (b.lt === 'artboards' || b.lt === 'palette') out.leftActiveTab = b.lt;
      if (ip !== undefined) out.inspectorRightSplitPct = ip;
      if (b.ic === 0 || b.ic === 1) out.inspectorCollapsed = b.ic === 1;
      if (b.bb === 0 || b.bb === 1) out.showBBoxOverlays = b.bb === 1;
      if (Object.keys(out).length > 0) boards = out;
      boardsZoom = roundZoom(b.z);
    }

    let canvas: Partial<CanvasUiPreferences> | undefined;
    if (parsed.c && typeof parsed.c === 'object') {
      const c = parsed.c;
      const lp = clampInt(c.lp, 11, 34);
      const ip = clampInt(c.ip, 42, 84);
      const bp = clampInt(c.bp, 32, 82);
      const rs = clampInt(c.rs, 128, 380);
      const out: {
        appearance?: 'auto' | 'light' | 'dark';
        leftPanelMode?: 'rail' | 'expanded';
        leftSplitPct?: number;
        inspectorDock?: 'right' | 'bottom';
        inspectorRightSplitPct?: number;
        inspectorBottomSplitPct?: number;
        inspectorCollapsed?: boolean;
        inspectorTab?: 'design' | 'envelope' | 'json';
        debugUiEnabled?: boolean;
        referenceStripHeightPx?: number;
        showBBoxTags?: boolean;
        showTextPreview?: boolean;
        autoProposeNormalization?: boolean;
      } = {};
      if (appearance) out.appearance = appearance;
      if (c.lm === 'rail' || c.lm === 'expanded') out.leftPanelMode = c.lm;
      if (lp !== undefined) out.leftSplitPct = lp;
      if (c.id === 'right' || c.id === 'bottom') out.inspectorDock = c.id;
      if (ip !== undefined) out.inspectorRightSplitPct = ip;
      if (bp !== undefined) out.inspectorBottomSplitPct = bp;
      if (c.ic === 0 || c.ic === 1) out.inspectorCollapsed = c.ic === 1;
      if (c.it === 'design' || c.it === 'envelope' || c.it === 'json') out.inspectorTab = c.it;
      if (c.db === 0 || c.db === 1) out.debugUiEnabled = c.db === 1;
      if (rs !== undefined) out.referenceStripHeightPx = rs;
      if (c.bt === 0 || c.bt === 1) out.showBBoxTags = c.bt === 1;
      if (c.tp === 0 || c.tp === 1) out.showTextPreview = c.tp === 1;
      if (c.an === 0 || c.an === 1) out.autoProposeNormalization = c.an === 1;
      if (Object.keys(out).length > 0) canvas = out;
    } else if (appearance) {
      canvas = { appearance };
    }

    return {
      ...(appearance ? { appearance } : {}),
      ...(boards ? { boards } : {}),
      ...(boardsZoom !== undefined ? { boardsZoom } : {}),
      ...(canvas ? { canvas } : {}),
    };
  } catch {
    return {};
  }
}

export function extractCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  const prefix = `${name}=`;
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length);
    }
  }
  return null;
}

export function parseUiPrefsCookieHeader(cookieHeader: string | null | undefined): UiPrefsCookieState {
  const raw = extractCookieValue(cookieHeader, UI_PREFS_COOKIE_NAME);
  return parseUiPrefsCookieValue(raw);
}

/**
 * Browser-only helper: merges `patch` into the existing `ideogram_ui_prefs` cookie
 * and writes it back for SSR on subsequent navigations/reloads.
 */
export function updateUiPrefsCookieInBrowser(patch: UiPrefsCookieState): void {
  if (typeof document === 'undefined') return;
  try {
    const current = parseUiPrefsCookieHeader(document.cookie);
    const merged: UiPrefsCookieState = {
      appearance: patch.appearance ?? current.appearance,
      boards: patch.boards ? { ...current.boards, ...patch.boards } : current.boards,
      boardsZoom: patch.boardsZoom !== undefined ? patch.boardsZoom : current.boardsZoom,
      canvas: patch.canvas ? { ...current.canvas, ...patch.canvas } : current.canvas,
    };
    const encoded = serializeUiPrefsCookieValue(merged);
    document.cookie = `${UI_PREFS_COOKIE_NAME}=${encoded}; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
  } catch {
    // Ignore restricted cookie contexts
  }
}
