import { parse } from 'parse5';
import { describe, expect, it } from 'vitest';
import { compileAndValidateFormDraft } from '../../src/schema/ideogram-validator.js';
import {
  buildDeterministicRemixedArtboard,
  evaluateDeterministicArtboardSearch,
  OllamaClient,
} from '../../src/server/ollama-client.js';
import {
  renderBoardsStudioComponentMarkup,
  renderBoardsStudioHtmlDocument,
  renderGenerationsComponentMarkup,
  renderGenerationsHtmlDocument,
} from '../../src/server/ssr-entry.js';
import {
  getArtboardWorldDimensions,
  IdeogramBoardsStore,
} from '../../src/state/ideogram-boards-store.js';
import type { SharedPaletteItem } from '../../src/state/workspace-storage.js';

describe('IdeogramBoardsStore & Shared Asset Palette contracts', () => {
  it('initializes starter multi-artboard canvas with valid strict Ideogram 4.6 Dev captions', () => {
    const store = new IdeogramBoardsStore();
    const snap = store.snapshot.get();

    expect(snap.activeCanvas.artboards.length).toBe(3);
    for (const ab of snap.activeCanvas.artboards) {
      const val = snap.artboardValidations[ab.id];
      expect(val?.valid).toBe(true);
      const parsed = JSON.parse(val?.compactPrompt ?? '{}') as Record<string, unknown>;
      expect(Object.keys(parsed)).toEqual([
        'high_level_description',
        'style_description',
        'compositional_deconstruction',
      ]);
      // Ensure authoring-only provenance fields never leak into serialized Ideogram captions
      expect('paletteItemIds' in parsed).toBe(false);
    }
  });

  it('supports multi-select align, distribute, batch copy/paste, and transactional Undo/Redo', () => {
    const store = new IdeogramBoardsStore();
    const initial = store.snapshot.get().activeCanvas.artboards;
    expect(initial.length).toBe(3);

    const first = initial[0];
    const second = initial[1];
    const third = initial[2];
    expect(first && second && third).toBeTruthy();
    if (!first || !second || !third) return;

    // Move them to staggered coordinates
    store.moveArtboards({
      [first.id]: { x: 40, y: 120 },
      [second.id]: { x: 500, y: 310 },
      [third.id]: { x: 900, y: 60 },
    });

    // Multi-select all and align top
    store.selectAllArtboards();
    expect(store.snapshot.get().selectedArtboardIds.length).toBe(3);
    store.alignSelectedArtboards('top');

    const alignedTop = store.snapshot.get().activeCanvas.artboards;
    expect(alignedTop.every((a) => a.y === 60)).toBe(true);

    // Undo restores staggered y positions
    store.undo();
    const afterUndo = store.snapshot.get().activeCanvas.artboards;
    expect(afterUndo.find((a) => a.id === second.id)?.y).toBe(310);

    // Redo re-applies align top
    store.redo();
    expect(store.snapshot.get().activeCanvas.artboards.every((a) => a.y === 60)).toBe(true);

    // Distribute horizontally with clean non-overlapping gaps
    store.distributeSelectedArtboards('horizontal');
    const dist = store.snapshot.get().activeCanvas.artboards;
    const sorted = [...dist].sort((a, b) => a.x - b.x);
    const s0 = sorted[0];
    const s1 = sorted[1];
    if (s0 && s1) {
      expect(s1.x).toBeGreaterThanOrEqual(s0.x + getArtboardWorldDimensions(s0.draft).width);
    }

    // Batch copy & paste selected artboards
    const copied = store.copyArtboardsToClipboard([first.id, second.id]);
    expect(copied).toBe(2);
    const pasted = store.pasteArtboardsFromClipboard();
    expect(pasted.length).toBe(2);
    expect(store.snapshot.get().activeCanvas.artboards.length).toBe(5);
    expect(new Set(store.snapshot.get().activeCanvas.artboards.map((a) => a.id)).size).toBe(5);
  });

  it('copies elements across artboards and tracks Shared Palette provenance cleanly without leaking into JSON captions', () => {
    const store = new IdeogramBoardsStore();
    const artboards = store.snapshot.get().activeCanvas.artboards;
    const ab1 = artboards[0];
    const ab2 = artboards[1];
    expect(ab1 && ab2).toBeTruthy();
    if (!ab1 || !ab2) return;

    const sourceEl = ab1.draft.caption.elements[0];
    expect(sourceEl).toBeTruthy();
    if (!sourceEl) return;

    const ab2BeforeCount = ab2.draft.caption.elements.length;
    const copiedCount = store.copyElementToArtboards(ab1.id, sourceEl.id, [ab2.id]);
    expect(copiedCount).toBe(1);

    const ab2After = store.snapshot.get().activeCanvas.artboards.find((a) => a.id === ab2.id);
    expect(ab2After?.draft.caption.elements.length).toBe(ab2BeforeCount + 1);
    const copiedEl = ab2After?.draft.caption.elements[ab2After.draft.caption.elements.length - 1];
    expect(copiedEl?.id).not.toBe(sourceEl.id);
    expect(copiedEl?.desc).toBe(sourceEl.desc);

    // Save a Shared Palette color set & element and apply both to ab2
    const paletteColorItem: SharedPaletteItem = {
      id: 'pal_test_colors_1',
      kind: 'color-palette',
      name: 'Terracotta Editorial',
      tags: ['warm'],
      canvasScopeId: null,
      origin: { surface: 'boards', canvasId: 'c1', artboardId: ab1.id, artboardTitle: ab1.title },
      colors: ['#C87B2E', '#1E293B', '#F4EFE6'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      useCount: 0,
    };
    const paletteElementItem: SharedPaletteItem = {
      id: 'pal_test_el_1',
      kind: 'element',
      name: 'Brass Pour-Over Kettle',
      tags: ['obj'],
      canvasScopeId: null,
      origin: { surface: 'boards', canvasId: 'c1', artboardId: ab1.id, artboardTitle: ab1.title },
      element: {
        id: 'el_src',
        type: 'obj',
        bboxEnabled: true,
        yMin: '220',
        xMin: '260',
        yMax: '720',
        xMax: '620',
        text: '',
        desc: 'Hammered brass gooseneck pour-over kettle catching warm morning rim light.',
        colorPalette: ['#C87B2E'],
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      useCount: 0,
    };

    store.setSavedPaletteItems([paletteColorItem, paletteElementItem]);
    store.applyPaletteItemToArtboards(paletteColorItem, [ab2.id]);
    store.applyPaletteItemToArtboards(paletteElementItem, [ab2.id]);

    const provenance = store.buildProvenanceForArtboard(ab2.id);
    expect(provenance.surface).toBe('boards');
    expect(provenance.artboardId).toBe(ab2.id);
    expect(provenance.paletteItemsUsed.map((p) => p.id).sort()).toEqual([
      'pal_test_colors_1',
      'pal_test_el_1',
    ]);
    expect(provenance.paletteColorsUsed).toContain('#C87B2E');

    // Compiled JSON must still be 100% schema-valid with zero provenance leakage
    const validation = store.snapshot.get().artboardValidations[ab2.id];
    expect(validation?.valid).toBe(true);
    const serialized = JSON.parse(validation?.compactPrompt ?? '{}') as {
      compositional_deconstruction?: { elements?: readonly Record<string, unknown>[] };
    };
    for (const el of serialized.compositional_deconstruction?.elements ?? []) {
      expect('sourcePaletteItemId' in el).toBe(false);
    }
  });

  it('creates new canvases and copies selected artboards into a new canvas with isolated IDs', () => {
    const store = new IdeogramBoardsStore();
    const sourceCanvas = store.snapshot.get().activeCanvas;
    const firstAb = sourceCanvas.artboards[0];
    expect(firstAb).toBeTruthy();
    if (!firstAb) return;

    const branched = store.copyArtboardsToNewCanvas([firstAb.id], 'Packaging Exploration');
    expect(branched.name).toBe('Packaging Exploration');
    expect(branched.id).not.toBe(sourceCanvas.id);
    expect(branched.artboards.length).toBe(1);
    expect(branched.artboards[0]?.id).not.toBe(firstAb.id);
    expect(store.snapshot.get().canvases.length).toBe(2);
    expect(store.snapshot.get().activeCanvas.id).toBe(branched.id);
  });
});

describe('Artboard LLM Remix & System 1 Semantic Search', () => {
  it('deterministically remixes artboards preserving all elements and verbatim text with valid recomposed boxes', () => {
    const store = new IdeogramBoardsStore();
    const posterAb = store.snapshot.get().activeCanvas.artboards[1];
    expect(posterAb).toBeTruthy();
    if (!posterAb) return;

    const originalTexts = posterAb.draft.caption.elements
      .filter((el) => el.type === 'text')
      .map((el) => el.text);

    const remix = buildDeterministicRemixedArtboard({
      artboards: [{ id: posterAb.id, title: posterAb.title, draft: posterAb.draft }],
      remixDirection: 'Swap focal emphasis horizontally',
    });

    expect(remix.validation.valid).toBe(true);
    expect(remix.remixedDraft.caption.elements.length).toBe(posterAb.draft.caption.elements.length);
    const remixedTexts = remix.remixedDraft.caption.elements
      .filter((el) => el.type === 'text')
      .map((el) => el.text);
    expect(remixedTexts).toEqual(originalTexts);

    // Every remixed element must have valid [y_min, x_min, y_max, x_max] bounds in 0..1000
    for (const el of remix.remixedDraft.caption.elements) {
      const y0 = Number(el.yMin);
      const x0 = Number(el.xMin);
      const y1 = Number(el.yMax);
      const x1 = Number(el.xMax);
      expect(y0).toBeGreaterThanOrEqual(0);
      expect(x0).toBeGreaterThanOrEqual(0);
      expect(y1).toBeLessThanOrEqual(1000);
      expect(x1).toBeLessThanOrEqual(1000);
      expect(y1).toBeGreaterThan(y0);
      expect(x1).toBeGreaterThan(x0);
    }

    expect(compileAndValidateFormDraft(remix.remixedDraft).valid).toBe(true);
  });

  it('scores artboards via Ollama /v1/systemone and falls back deterministically when offline', async () => {
    const store = new IdeogramBoardsStore();
    const candidates = store.snapshot.get().activeCanvas.artboards.map((ab) => ({
      id: ab.id,
      title: ab.title,
      draft: ab.draft,
      tags: ab.tags,
    }));

    // Local deterministic fallback matches "neon" to the Dive Bar Neon artboard
    const localSearch = evaluateDeterministicArtboardSearch('neon', candidates, 0.35);
    expect(localSearch.provider).toBe('heuristic-fallback');
    const neonHit = localSearch.matches.find((m) => m.artboardId === 'ab_starter_bar');
    const ceramicsHit = localSearch.matches.find((m) => m.artboardId === 'ab_starter_ceramics');
    expect(neonHit?.matched).toBe(true);
    expect((neonHit?.score ?? 0) > (ceramicsHit?.score ?? 0)).toBe(true);

    // Live mock /v1/systemone call uses d1-omni:2b scores
    const calledUrls: string[] = [];
    const client = new OllamaClient({
      baseUrl: 'http://127.0.0.1:19999',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calledUrls.push(String(input));
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          state?: { artboard?: { title?: string } };
        };
        const title = (body.state?.artboard?.title ?? '').toLowerCase();
        const isJazz = title.includes('jazz') || title.includes('risograph');
        return new Response(
          JSON.stringify({
            model: 'd1-omni:2b',
            answers: {
              matches_query: { noul: isJazz ? 0.94 : 0.12 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const sys1Result = await client.searchArtboardsSystemOne({
      query: 'jazz typography poster',
      artboards: candidates,
    });
    expect(calledUrls.every((u) => u.endsWith('/v1/systemone'))).toBe(true);
    expect(sys1Result.provider).toBe('ollama-systemone');
    expect(sys1Result.matches[0]?.artboardId).toBe('ab_starter_poster');
    expect(sys1Result.matches[0]?.matched).toBe(true);
  });
});

interface Parse5Node {
  readonly nodeName: string;
  readonly tagName?: string;
  readonly attrs?: readonly { readonly name: string; readonly value: string }[];
  readonly childNodes?: readonly Parse5Node[];
  readonly content?: Parse5Node;
}

function walkParse5(node: Parse5Node, visit: (n: Parse5Node) => void): void {
  visit(node);
  for (const child of node.childNodes ?? []) {
    walkParse5(child, visit);
  }
  if (node.content) {
    walkParse5(node.content, visit);
  }
}

describe('SSR HTML output for /boards and /generations', () => {
  it('renders Declarative Shadow DOM and correct En Reve theme stylesheet cascade order', async () => {
    const [boardsMarkup, generationsMarkup, boardsHtml, generationsHtml] = await Promise.all([
      renderBoardsStudioComponentMarkup(),
      renderGenerationsComponentMarkup(),
      renderBoardsStudioHtmlDocument(),
      renderGenerationsHtmlDocument(),
    ]);

    expect(boardsMarkup.renderedTags).toContain('ideogram-boards-app');
    expect(boardsMarkup.renderedTags).toContain('ideogram-board-canvas');
    expect(boardsMarkup.renderedTags).toContain('en-button');

    expect(generationsMarkup.renderedTags).toContain('ideogram-generations-app');
    expect(generationsMarkup.renderedTags).toContain('en-button');

    for (const doc of [boardsHtml, generationsHtml]) {
      const ast = parse(doc) as unknown as Parse5Node;
      let htmlTheme: string | undefined;
      const headStyleIds: string[] = [];
      const shadowModes: string[] = [];

      walkParse5(ast, (node) => {
        if (node.tagName === 'html') {
          htmlTheme = node.attrs?.find((a) => a.name === 'data-en-theme')?.value;
        }
        if (node.tagName === 'style') {
          const id = node.attrs?.find((a) => a.name === 'id')?.value;
          if (id) headStyleIds.push(id);
        }
        if (node.tagName === 'template') {
          const mode = node.attrs?.find((a) => a.name === 'shadowrootmode')?.value;
          if (mode) shadowModes.push(mode);
        }
      });

      expect(htmlTheme).toBe('ideogram-studio');
      expect(shadowModes.length).toBeGreaterThan(5);
      expect(shadowModes.every((m) => m === 'open')).toBe(true);
      const defaultIdx = headStyleIds.indexOf('en-reve-default-tokens');
      const studioIdx = headStyleIds.indexOf('en-reve-ideogram-studio-theme');
      expect(defaultIdx).toBeGreaterThan(-1);
      expect(studioIdx).toBeGreaterThan(defaultIdx);
    }
  });
});
