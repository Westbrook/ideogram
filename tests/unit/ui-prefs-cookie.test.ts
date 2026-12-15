import { describe, expect, it } from 'vitest';
import {
  extractCookieValue,
  parseUiPrefsCookieHeader,
  parseUiPrefsCookieValue,
  serializeUiPrefsCookieValue,
  UI_PREFS_COOKIE_NAME,
} from '../../src/state/ui-prefs-cookie.js';
import { IdeogramBoardsStore } from '../../src/state/ideogram-boards-store.js';
import { IdeogramCanvasStore } from '../../src/state/ideogram-canvas-store.js';

describe('ui-prefs-cookie', () => {
  it('round-trips appearance, boards layout, zoom, and canvas layout compactly', () => {
    const encoded = serializeUiPrefsCookieValue({
      appearance: 'dark',
      boards: {
        leftActiveTab: 'palette',
        leftSplitPct: 22,
        leftPanelMode: 'expanded',
        inspectorRightSplitPct: 78,
        inspectorCollapsed: false,
        showBBoxOverlays: false,
      },
      boardsZoom: 0.35,
      canvas: {
        leftPanelMode: 'rail',
        leftSplitPct: 18,
        inspectorDock: 'right',
        inspectorRightSplitPct: 74,
        inspectorBottomSplitPct: 60,
        inspectorCollapsed: true,
        showBBoxTags: false,
        showTextPreview: true,
        debugUiEnabled: false,
        referenceStripHeightPx: 180,
        autoProposeNormalization: true,
      },
    });

    // Keep cookie compact (well under 1 KB)
    expect(encoded.length).toBeLessThan(400);

    const header = `other=1; ${UI_PREFS_COOKIE_NAME}=${encoded}; another=2`;
    expect(extractCookieValue(header, UI_PREFS_COOKIE_NAME)).toBe(encoded);

    const parsed = parseUiPrefsCookieHeader(header);
    expect(parsed.appearance).toBe('dark');
    expect(parsed.boards).toEqual({
      leftActiveTab: 'palette',
      leftSplitPct: 22,
      leftPanelMode: 'expanded',
      inspectorRightSplitPct: 78,
      inspectorCollapsed: false,
      showBBoxOverlays: false,
    });
    expect(parsed.boardsZoom).toBe(0.35);
    expect(parsed.canvas?.leftPanelMode).toBe('rail');
    expect(parsed.canvas?.inspectorCollapsed).toBe(true);
    expect(parsed.canvas?.showBBoxTags).toBe(false);
  });

  it('safely ignores malformed or out-of-range cookie values', () => {
    expect(parseUiPrefsCookieValue('not-valid-json')).toEqual({});
    expect(parseUiPrefsCookieHeader(null)).toEqual({});
    expect(parseUiPrefsCookieHeader('unrelated=abc')).toEqual({});

    const encoded = serializeUiPrefsCookieValue({
      boards: { leftSplitPct: 999, inspectorRightSplitPct: 1 },
      boardsZoom: 99,
    });
    const parsed = parseUiPrefsCookieValue(encoded);
    expect(parsed.boards?.leftSplitPct).toBe(34);
    expect(parsed.boards?.inspectorRightSplitPct).toBe(46);
    expect(parsed.boardsZoom).toBe(4);
  });

  it('hydrates IdeogramBoardsStore and IdeogramCanvasStore directly from SSR bootstrap prefs', () => {
    const boardsStore = new IdeogramBoardsStore({
      initialUiPrefs: {
        leftActiveTab: 'palette',
        showBBoxOverlays: false,
        inspectorRightSplitPct: 79,
      },
      initialZoom: 0.35,
    });
    const boardsSnap = boardsStore.snapshot.get();
    expect(boardsSnap.uiPrefs.leftActiveTab).toBe('palette');
    expect(boardsSnap.uiPrefs.showBBoxOverlays).toBe(false);
    expect(boardsSnap.uiPrefs.inspectorRightSplitPct).toBe(79);
    expect(boardsSnap.activeCanvas.viewport.zoom).toBe(0.35);

    const canvasStore = new IdeogramCanvasStore({
      initialUiPrefs: {
        appearance: 'dark',
        leftPanelMode: 'rail',
        inspectorCollapsed: true,
        showBBoxTags: false,
      },
    });
    const canvasPrefs = canvasStore.getUiPreferences();
    expect(canvasPrefs.appearance).toBe('dark');
    expect(canvasPrefs.leftPanelMode).toBe('rail');
    expect(canvasPrefs.inspectorCollapsed).toBe(true);
    expect(canvasPrefs.showBBoxTags).toBe(false);
  });
});
