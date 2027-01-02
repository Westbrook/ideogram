import { parse } from 'parse5';
import { describe, expect, it } from 'vitest';
import { buildDefaultHarvestProjectRecord } from '../../src/harvest/harvest-board-ingest.js';
import type { GenerationSnapshotRecord } from '../../src/schema/harvest-types.js';
import {
  renderBoardsProComponentMarkup,
  renderBoardsStudioComponentMarkup,
  renderCanvasProComponentMarkup,
  renderCanvasStudioComponentMarkup,
  renderGenerationsComponentMarkup,
  renderHarvestComponentMarkup,
} from '../../src/server/ssr-entry.js';
import {
  GEN_NODE_PREFIX,
  GEN_THUMB_PREFIX,
  IdeogramHarvestStore,
  STUDIO_GENERATIONS_GROUP_ID,
} from '../../src/state/ideogram-harvest-store.js';

interface Parse5Node {
  readonly nodeName: string;
  readonly tagName?: string;
  readonly attrs?: readonly { readonly name: string; readonly value: string }[];
  readonly childNodes?: readonly Parse5Node[];
  readonly content?: Parse5Node;
}

function collectShadowRootModes(node: Parse5Node, found: string[] = []): string[] {
  if (node.tagName === 'template' && node.attrs) {
    const modeAttr = node.attrs.find((a) => a.name === 'shadowrootmode');
    if (modeAttr) found.push(modeAttr.value);
  }
  for (const child of node.childNodes ?? []) {
    collectShadowRootModes(child, found);
  }
  if (node.content) collectShadowRootModes(node.content, found);
  return found;
}

function makeSnapshot(
  index: number,
  overrides?: Partial<GenerationSnapshotRecord>,
): GenerationSnapshotRecord {
  const id = `gen-${index}`;
  return {
    generationId: id,
    contentHash: null,
    sourceSurface: 'canvas',
    title: `Studio Gen ${index}`,
    searchText: `studio gen ${index} prompt summary cobalt harbor`,
    palette: ['#1E3A5F', '#D4A574'],
    paletteSource: 'stage0-measured',
    dHashHex64: '0123456789abcdef',
    normalizedWidth: 1024,
    normalizedHeight: 1024,
    thumbBlob: null,
    imageUrlFallback: null,
    evictedFromWorkspace: false,
    createdAt: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    ...overrides,
  };
}

describe('Harvest Phase 2E Batch 2: Virtual projection, guards, and SSR', () => {
  it('projects generation snapshots into a readonly virtual band capped at 64 when includeGenerations is on', () => {
    const store = new IdeogramHarvestStore();
    store.activeProject.set(buildDefaultHarvestProjectRecord());
    const snaps = Array.from({ length: 80 }, (_, i) => makeSnapshot(i));
    store.generationSnapshots.set(snaps);

    expect(store.isCrossReferenceViewActive.get()).toBe(false);
    expect(store.matchedGenerationSnapshots.get()).toEqual([]);
    expect(store.projectedGroups.get().some((g) => g.id === STUDIO_GENERATIONS_GROUP_ID)).toBe(
      false,
    );

    store.setFilter({ includeGenerations: true });

    expect(store.isCrossReferenceViewActive.get()).toBe(true);
    expect(store.matchedGenerationSnapshots.get().length).toBe(80);

    const virtualGroup = store.projectedGroups
      .get()
      .find((g) => g.id === STUDIO_GENERATIONS_GROUP_ID);
    expect(virtualGroup).toBeDefined();
    expect(virtualGroup?.virtual).toBe(true);

    const genNodes = store.projectedNodes.get().filter((n) => n.id.startsWith(GEN_NODE_PREFIX));
    expect(genNodes.length).toBe(64);
    for (const node of genNodes) {
      expect(node.readonly).toBe(true);
      expect(node.nodeKind).toBe('generation');
      expect(node.groupId).toBe(STUDIO_GENERATIONS_GROUP_ID);
      expect(node.imageKey.startsWith(GEN_THUMB_PREFIX)).toBe(true);
    }
  });

  it('exposes selectedGenerationSnapshot for gen: selection and guards deleteSelectedCards against virtual nodes', async () => {
    const store = new IdeogramHarvestStore();
    const snap = makeSnapshot(42, { evictedFromWorkspace: true });
    store.generationSnapshots.set([snap]);
    store.setFilter({ includeGenerations: true });

    store.selectedCardIds.set(new Set([`${GEN_NODE_PREFIX}${snap.generationId}`]));
    expect(store.selectedGenerationSnapshot.get()?.generationId).toBe(snap.generationId);
    expect(store.selectedGenerationSnapshot.get()?.evictedFromWorkspace).toBe(true);

    await store.deleteSelectedCards();
    // Virtual generation snapshots are never deleted via deleteSelectedCards().
    expect(store.generationSnapshots.get().length).toBe(1);
    expect(store.generationSnapshots.get()[0]?.generationId).toBe(snap.generationId);
  });

  it('renders Declarative Shadow DOM with ideogram-harvest-drawer registered on all wired host pages and /harvest', async () => {
    const surfaces = [
      {
        name: '/canvas',
        render: renderCanvasStudioComponentMarkup,
        expectedRoot: 'ideogram-canvas-app',
      },
      {
        name: '/canvas-pro',
        render: renderCanvasProComponentMarkup,
        expectedRoot: 'ideogram-canvas-pro-app',
      },
      {
        name: '/boards',
        render: renderBoardsStudioComponentMarkup,
        expectedRoot: 'ideogram-boards-app',
      },
      {
        name: '/boards-pro',
        render: renderBoardsProComponentMarkup,
        expectedRoot: 'ideogram-boards-pro-app',
      },
      {
        name: '/generations',
        render: renderGenerationsComponentMarkup,
        expectedRoot: 'ideogram-generations-app',
      },
      {
        name: '/harvest',
        render: renderHarvestComponentMarkup,
        expectedRoot: 'ideogram-harvest-app',
      },
    ];

    for (const surface of surfaces) {
      const rendered = await surface.render();
      expect(rendered.renderedTags.includes(surface.expectedRoot), surface.name).toBe(true);
      const ast = parse(rendered.markup) as unknown as Parse5Node;
      const modes = collectShadowRootModes(ast);
      expect(modes.length, `${surface.name} shadow roots`).toBeGreaterThan(5);
      expect(
        modes.every((m) => m === 'open'),
        `${surface.name} open shadow roots`,
      ).toBe(true);
    }
  });
});
