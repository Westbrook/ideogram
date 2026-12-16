import { describe, expect, it } from 'vitest';
import { compileAndValidateFormDraft } from '../../src/schema/ideogram-validator.js';
import { mergeExternalBoardCanvases } from '../../src/state/board-canvas-merge.js';
import {
  buildElementsEntityKey,
  buildElementsHref,
  buildGenerationOpenHref,
  collectBoardGenerations,
  type ElementsEntityRef,
  findBoardHoldingGeneration,
  listGenerationOpenTargets,
  parseElementsEntityKey,
  planArtboardFromGeneration,
  summarizeBoardDraft,
} from '../../src/state/generation-routing.js';
import { createStarterBoardArtboard } from '../../src/state/ideogram-boards-store.js';
import { IDEOGRAM_STARTER_PRESETS } from '../../src/state/ideogram-presets.js';
import type {
  BoardArtboardRecord,
  MultiBoardCanvasDocument,
  StoredGenerationRecord,
  StudioSurface,
} from '../../src/state/workspace-storage.js';

function presetDraft() {
  const preset = IDEOGRAM_STARTER_PRESETS[0];
  if (!preset) throw new Error('Expected at least one starter preset.');
  return preset.createDraft();
}

function makeRecord(
  id: string,
  surface: StudioSurface,
  options: {
    readonly canvasId?: string;
    readonly artboardId?: string;
    readonly artboardTitle?: string;
    readonly createdAt?: string;
  } = {},
): StoredGenerationRecord {
  const draft = presetDraft();
  const validation = compileAndValidateFormDraft(draft);
  return {
    id,
    sourceSurface: surface,
    draftAtSubmission: draft,
    imageDataUrl: null,
    createdAt: options.createdAt ?? '2026-12-01T10:00:00.000Z',
    introspection: {
      jobId: `job_${id}`,
      imageId: id,
      imageUrl: `/api/images/${id}/file`,
      promptDownloadFilename: `${id}.prompt.json`,
      model: 'ideogram-4.6-dev-fp8',
      seed: 42,
      width: 1024,
      height: 1024,
      steps: 12,
      operation: 'generate',
      stats: validation.stats,
      prettyPrompt: validation.prettyPrompt,
      compactPrompt: validation.compactPrompt,
      caption: validation.caption,
      warnings: [],
      completedAt: options.createdAt ?? '2026-12-01T10:00:00.000Z',
    },
    provenance: {
      surface,
      canvasId: options.canvasId,
      canvasName: options.canvasId ? 'Campaign Board 1' : undefined,
      artboardId: options.artboardId,
      artboardTitle: options.artboardTitle,
      paletteItemsUsed: [],
      colorsUsed: [],
      paletteColorsUsed: [],
    },
  };
}

function makeArtboard(
  id: string,
  overrides: Partial<BoardArtboardRecord> = {},
): BoardArtboardRecord {
  return {
    ...createStarterBoardArtboard({ id, title: `Board ${id}`, x: 0, y: 0 }),
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeCanvas(
  id: string,
  artboards: readonly BoardArtboardRecord[],
  updatedAt = '2026-12-01T00:00:00.000Z',
): MultiBoardCanvasDocument {
  return {
    id,
    name: `Canvas ${id}`,
    description: '',
    artboards,
    viewport: { zoom: 1, panX: 0, panY: 0 },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt,
  };
}

function parseHref(href: string): URL {
  return new URL(href, 'http://ideogram.test');
}

describe('generation "Open in…" routing', () => {
  it('lists the origin first and every other surface for Form and Canvas generations', () => {
    const form = listGenerationOpenTargets(makeRecord('g_form', 'form'));
    expect(form.map((t) => t.id)).toEqual(['form', 'canvas', 'new-board']);
    expect(form.map((t) => t.isOrigin)).toEqual([true, false, false]);
    expect(form.some((t) => t.requiresContinuationChoice)).toBe(false);

    const canvas = listGenerationOpenTargets(makeRecord('g_canvas', 'canvas'));
    expect(canvas.map((t) => t.id)).toEqual(['canvas', 'form', 'new-board']);
    expect(canvas[0]?.isOrigin).toBe(true);
  });

  it('requires a continuation choice when a board generation opens in Form or Canvas', () => {
    const targets = listGenerationOpenTargets(
      makeRecord('g_board', 'boards', { canvasId: 'c1', artboardId: 'ab1' }),
    );
    expect(targets.map((t) => t.id)).toEqual(['origin-board', 'form', 'canvas', 'new-board']);
    expect(targets.map((t) => t.requiresContinuationChoice)).toEqual([false, true, true, false]);
  });

  it('continues Form/Canvas prompts by generation id and links board continuations back', () => {
    const formRecord = makeRecord('g_form', 'form');
    const toCanvas = parseHref(buildGenerationOpenHref(formRecord, 'canvas'));
    expect(toCanvas.pathname).toBe('/canvas');
    expect(toCanvas.searchParams.get('generationId')).toBe('g_form');
    expect(toCanvas.searchParams.has('artboardId')).toBe(false);

    const boardRecord = makeRecord('g_board', 'boards', { canvasId: 'c1', artboardId: 'ab1' });
    const continued = parseHref(buildGenerationOpenHref(boardRecord, 'form', 'continue-on-board'));
    expect(continued.pathname).toBe('/');
    expect(continued.searchParams.get('generationId')).toBe('g_board');
    expect(continued.searchParams.get('canvasId')).toBe('c1');
    expect(continued.searchParams.get('artboardId')).toBe('ab1');

    const fresh = parseHref(buildGenerationOpenHref(boardRecord, 'canvas', 'new-prompt'));
    expect(fresh.pathname).toBe('/canvas');
    expect(fresh.searchParams.has('canvasId')).toBe(false);
    expect(fresh.searchParams.has('artboardId')).toBe(false);

    const origin = parseHref(buildGenerationOpenHref(boardRecord, 'origin-board'));
    expect(origin.pathname).toBe('/boards');
    expect(origin.searchParams.get('canvasId')).toBe('c1');
    expect(origin.searchParams.get('artboardId')).toBe('ab1');
  });

  it('never lets one generation live on two boards when opening in a new board', () => {
    const formRecord = makeRecord('g_form', 'form');
    const continuation = planArtboardFromGeneration(formRecord, {
      existingArtboards: [],
      holdingBoard: null,
    });
    expect(continuation.reason).toBe('continuation');
    expect(continuation.carriesGeneration).toBe(true);
    expect(continuation.artboard.latestGenerationId).toBe('g_form');

    const holder = makeArtboard('ab_holder', { latestGenerationId: 'g_form' });
    const holdingCanvas = makeCanvas('c1', [holder]);
    const alreadyHeld = planArtboardFromGeneration(formRecord, {
      existingArtboards: [holder],
      holdingBoard: findBoardHoldingGeneration([holdingCanvas], formRecord),
    });
    expect(alreadyHeld.reason).toBe('already-on-board-new-prompt');
    expect(alreadyHeld.artboard.latestGenerationId).toBeNull();

    const boardRecord = makeRecord('g_board', 'boards', { canvasId: 'c1', artboardId: 'ab1' });
    const fromBoard = planArtboardFromGeneration(boardRecord, {
      existingArtboards: [],
      holdingBoard: null,
    });
    expect(fromBoard.reason).toBe('board-origin-new-prompt');
    expect(fromBoard.carriesGeneration).toBe(false);
    expect(fromBoard.artboard.remixedFromArtboardId).toBeUndefined();
    expect(fromBoard.artboard.draft).toEqual(boardRecord.draftAtSubmission);
  });

  it('places the new artboard to the right of the existing artboards', () => {
    const existing = makeArtboard('ab_a', { x: 100, y: 80 });
    const plan = planArtboardFromGeneration(makeRecord('g', 'form'), {
      existingArtboards: [existing],
      holdingBoard: null,
    });
    expect(plan.artboard.x).toBeGreaterThan(existing.x);
    expect(plan.artboard.y).toBe(existing.y);
  });
});

describe('/elements backlinks and board catalog', () => {
  it('round-trips entity keys for every listing kind', () => {
    const refs: readonly ElementsEntityRef[] = [
      { kind: 'generation', id: 'img_1' },
      { kind: 'asset', id: 'live-col-ab_1' },
      { kind: 'board', canvasId: 'mbc_1', artboardId: 'ab_starter_poster' },
    ];
    for (const ref of refs) {
      expect(parseElementsEntityKey(buildElementsEntityKey(ref))).toEqual(ref);
    }
    expect(parseElementsEntityKey('board:canvas_1')).toEqual({
      kind: 'board',
      canvasId: 'canvas_1',
    });
    expect(parseElementsEntityKey('board:canvas_1~')).toBeNull();
    expect(parseElementsEntityKey('unknown:x')).toBeNull();
    expect(parseElementsEntityKey(null)).toBeNull();
  });

  it('builds /elements deep links with tab and focus parameters', () => {
    const ref: ElementsEntityRef = { kind: 'board', canvasId: 'c1', artboardId: 'ab1' };
    const url = parseHref(buildElementsHref('boards', ref));
    expect(url.pathname).toBe('/elements');
    expect(url.searchParams.get('tab')).toBe('boards');
    expect(parseElementsEntityKey(url.searchParams.get('focus'))).toEqual(ref);
  });

  it('collects a board’s generations newest first, scoped to its canvas', () => {
    const artboard = makeArtboard('ab1', { latestGenerationId: 'g_latest' });
    const records = [
      makeRecord('g_old', 'boards', {
        canvasId: 'c1',
        artboardId: 'ab1',
        createdAt: '2026-12-01T09:00:00.000Z',
      }),
      makeRecord('g_new', 'boards', {
        canvasId: 'c1',
        artboardId: 'ab1',
        createdAt: '2026-12-02T09:00:00.000Z',
      }),
      makeRecord('g_other_canvas', 'boards', { canvasId: 'c2', artboardId: 'ab1' }),
      makeRecord('g_latest', 'form', { createdAt: '2026-11-30T09:00:00.000Z' }),
      makeRecord('g_unrelated', 'canvas'),
    ];
    expect(collectBoardGenerations('c1', artboard, records).map((r) => r.id)).toEqual([
      'g_new',
      'g_old',
      'g_latest',
    ]);
  });

  it('summarizes a board draft for list scanning', () => {
    const draft = presetDraft();
    const summary = summarizeBoardDraft(draft);
    expect(summary.elementCount).toBe(draft.caption.elements.length);
    expect(summary.textElementCount).toBe(
      draft.caption.elements.filter((el) => el.type === 'text').length,
    );
    expect(summary.operation).toBe(draft.operation);
  });
});

describe('mergeExternalBoardCanvases (board continuation sync into /boards)', () => {
  it('patches artboards edited elsewhere while keeping local positions', () => {
    const local = makeArtboard('ab1', { x: 10, y: 20 });
    const remoteDraft = structuredClone(local.draft);
    const edited: BoardArtboardRecord = {
      ...local,
      x: 999,
      y: 999,
      title: 'Edited in Form Studio',
      draft: remoteDraft,
      updatedAt: '2026-12-03T00:00:00.000Z',
    };
    const result = mergeExternalBoardCanvases(
      [makeCanvas('c1', [local])],
      [makeCanvas('c1', [edited])],
    );
    expect(result.changed).toBe(true);
    expect(result.patchedArtboardIds).toEqual(['ab1']);
    const merged = result.canvases[0]?.artboards[0];
    expect(merged?.title).toBe('Edited in Form Studio');
    expect([merged?.x, merged?.y]).toEqual([10, 20]);
  });

  it('ignores stale copies and never resurrects locally deleted artboards', () => {
    const local = makeArtboard('ab1', { updatedAt: '2026-12-05T00:00:00.000Z' });
    const stale: BoardArtboardRecord = {
      ...local,
      title: 'Stale',
      updatedAt: '2026-12-04T00:00:00.000Z',
    };
    const deleted = makeArtboard('ab_deleted', { createdAt: '2026-12-01T00:00:00.000Z' });
    const result = mergeExternalBoardCanvases(
      [makeCanvas('c1', [local], '2026-12-05T00:00:00.000Z')],
      [makeCanvas('c1', [stale, deleted])],
    );
    expect(result.changed).toBe(false);
    expect(result.canvases[0]?.artboards.map((a) => a.id)).toEqual(['ab1']);
  });

  it('adds artboards and canvases created by "Open in new board"', () => {
    const local = makeArtboard('ab1');
    const created = makeArtboard('ab_new', { createdAt: '2026-12-06T00:00:00.000Z' });
    const freshCanvas = makeCanvas('c_new', [makeArtboard('ab_c_new')]);
    const result = mergeExternalBoardCanvases(
      [makeCanvas('c1', [local])],
      [makeCanvas('c1', [local, created]), freshCanvas],
    );
    expect(result.changed).toBe(true);
    expect(result.canvases.map((c) => c.id)).toEqual(['c1', 'c_new']);
    expect(result.canvases[0]?.artboards.map((a) => a.id)).toEqual(['ab1', 'ab_new']);
  });
});
