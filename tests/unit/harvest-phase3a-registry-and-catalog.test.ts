import { describe, expect, it } from 'vitest';
import {
  canApplySeedKind,
  computeAssetContentDedupeKey,
  computeAssetDedupeKey,
  ELEMENT_KIND_REGISTRY,
  extractPinnedContentHashes,
  mapHarvestEntityKindToPaletteKind,
  SHARED_PALETTE_KINDS,
} from '../../src/schema/elements-registry.js';
import type { ElementFormDraft } from '../../src/schema/ideogram-types.js';
import { buildElementsCatalogSnapshot } from '../../src/state/elements-catalog-index.js';
import { parseElementsRouteQuery } from '../../src/state/generation-routing.js';
import type { SharedPaletteItem } from '../../src/state/workspace-storage.js';

function makeElement(overrides?: Partial<ElementFormDraft>): ElementFormDraft {
  return {
    id: 'el-1',
    type: 'obj',
    bboxEnabled: true,
    yMin: '100',
    xMin: '200',
    yMax: '600',
    xMax: '700',
    text: '',
    desc: 'Weathered brass lantern',
    colorPalette: ['#AA6622'],
    ...overrides,
  };
}

describe('Harvest Phase 3A: 10-kind registry, dedupe keys, routing & catalog index', () => {
  it('defines descriptors for all 10 SharedPaletteKind entries and maps HarvestEntityKind cleanly', () => {
    expect(SHARED_PALETTE_KINDS.length).toBe(10);
    for (const kind of SHARED_PALETTE_KINDS) {
      expect(ELEMENT_KIND_REGISTRY[kind].kind).toBe(kind);
    }
    expect(mapHarvestEntityKindToPaletteKind('prop')).toBe('element');
    expect(mapHarvestEntityKindToPaletteKind('text')).toBe('element');
    expect(mapHarvestEntityKindToPaletteKind('character')).toBe('character');
    expect(mapHarvestEntityKindToPaletteKind('costume')).toBe('costume');
    expect(mapHarvestEntityKindToPaletteKind('location')).toBe('location');
    expect(mapHarvestEntityKindToPaletteKind('time_of_day')).toBe('time_of_day');
    expect(mapHarvestEntityKindToPaletteKind('season')).toBe('season');
    expect(mapHarvestEntityKindToPaletteKind('style')).toBe('style');
  });

  it('distinguishes text elements by verbatim text, ignores bbox, anchors entities, and includes location palette', () => {
    const t1 = computeAssetContentDedupeKey({
      kind: 'element',
      element: makeElement({ type: 'text', text: 'HARBOR', desc: 'Wooden sign' }),
    });
    const t2 = computeAssetContentDedupeKey({
      kind: 'element',
      element: makeElement({ type: 'text', text: 'FERRY', desc: 'Wooden sign' }),
    });
    expect(t1).not.toBe(t2);

    const moved1 = computeAssetContentDedupeKey({
      kind: 'element',
      element: makeElement({ yMin: '10', xMin: '10' }),
    });
    const moved2 = computeAssetContentDedupeKey({
      kind: 'element',
      element: makeElement({ yMin: '300', xMin: '400' }),
    });
    expect(moved1).toBe(moved2);

    const entKey = computeAssetDedupeKey({
      kind: 'character',
      element: makeElement({ desc: 'Old sailor' }),
      descriptor: 'Old sailor',
      aliases: [],
      promotedFrom: {
        projectId: 'p1',
        itemId: 'i1',
        contentHash: 'h1',
        entityId: 'ent-sailor',
        promotedAt: '2026-12-24T00:00:00.000Z',
      },
    });
    expect(entKey).toBe('fp:v1:character:entity:ent-sailor');

    const loc1 = computeAssetContentDedupeKey({
      kind: 'location',
      descriptor: 'Foggy pier',
      aliases: [],
      palette: ['#112233'],
    });
    const loc2 = computeAssetContentDedupeKey({
      kind: 'location',
      descriptor: 'Foggy pier',
      aliases: [],
      palette: ['#445566'],
    });
    expect(loc1).not.toBe(loc2);
  });

  it('parses legacy and new /elements URL queries with ?kind= taking precedence on mismatch', () => {
    expect(parseElementsRouteQuery(new URLSearchParams('tab=elements'))).toEqual({
      section: 'subjects',
      kind: 'element',
    });
    expect(parseElementsRouteQuery(new URLSearchParams('tab=colors'))).toEqual({
      section: 'look',
      kind: 'color-palette',
    });
    expect(parseElementsRouteQuery(new URLSearchParams('tab=scene&kind=character'))).toEqual({
      section: 'subjects',
      kind: 'character',
    });
    expect(parseElementsRouteQuery(new URLSearchParams('tab=unknown&kind=nope'))).toEqual({
      section: 'generations',
      kind: null,
    });
  });

  it('extracts pinned hashes across Phase 3A visualRefs and legacy Phase 2 cropRecipe/promotedFrom', () => {
    const hashes = extractPinnedContentHashes({
      kind: 'element',
      element: makeElement(),
      cropRecipe: {
        sourceContentHash: 'legacy-crop-hash',
      },
      visualRefs: [
        { contentHash: 'ref-1', role: 'primary' },
        { contentHash: 'ref-2', role: 'supporting' },
      ],
      promotedFrom: {
        projectId: 'p1',
        itemId: 'i1',
        contentHash: 'prov-hash',
        pinnedContentHashes: ['ref-1', 'pinned-extra'],
        promotedAt: '2026-12-24T00:00:00.000Z',
      },
    });
    expect(new Set(hashes)).toEqual(
      new Set(['ref-1', 'pinned-extra', 'ref-2', 'legacy-crop-hash', 'prov-hash']),
    );
  });

  it('indexes multiple saved items sharing an entityId and builds accurate super-group counts', () => {
    const now = '2026-12-24T00:00:00.000Z';
    const baseItem = {
      tags: ['harvest'],
      origin: { surface: 'harvest' as const },
      createdAt: now,
      updatedAt: now,
      useCount: 0,
      promotedFrom: {
        projectId: 'proj-1',
        itemId: 'item-1',
        contentHash: 'hash-1',
        entityId: 'ent-1',
        promotedAt: now,
      },
    };
    const items: SharedPaletteItem[] = [
      {
        ...baseItem,
        id: 'char-global',
        kind: 'character',
        name: 'Harbor Courier',
        canvasScopeId: null,
        descriptor: 'Older courier in blue coat',
        aliases: [],
        element: makeElement({ desc: 'Older courier in blue coat' }),
      },
      {
        ...baseItem,
        id: 'char-copy',
        kind: 'character',
        name: 'Harbor Courier Copy',
        canvasScopeId: 'canvas-1',
        descriptor: 'Older courier in blue coat',
        aliases: [],
        element: makeElement({ desc: 'Older courier in blue coat' }),
      },
    ];

    const snap = buildElementsCatalogSnapshot(items, [], []);
    expect(snap.countsByKind.character).toBe(2);
    expect(snap.countsBySuperGroup.subjects).toBe(2);
    expect(snap.byEntityId.get('ent-1')?.length).toBe(2);
  });

  it('gates applyModes via canApplySeedKind across online, missing-model, and offline Ollama states', () => {
    const online = { reachable: true, hasNormalizeModel: true };
    const missingModel = { reachable: true, hasNormalizeModel: false };
    const offline = { reachable: false, hasNormalizeModel: false };

    expect(ELEMENT_KIND_REGISTRY.costume.applyModes).toEqual(['deterministic', 'llm-merge']);
    expect(canApplySeedKind('costume', 'deterministic', offline).allowed).toBe(true);
    expect(canApplySeedKind('costume', 'llm-merge', offline).allowed).toBe(false);
    expect(canApplySeedKind('costume', 'llm-merge', missingModel).allowed).toBe(false);
    expect(canApplySeedKind('costume', 'llm-merge', online).allowed).toBe(true);

    for (const kind of ['location', 'time_of_day', 'season', 'composition'] as const) {
      expect(ELEMENT_KIND_REGISTRY[kind].applyModes).toEqual(['llm-merge']);
      expect(canApplySeedKind(kind, 'deterministic', online).allowed).toBe(false);
      expect(canApplySeedKind(kind, 'llm-merge', offline).allowed).toBe(false);
      expect(canApplySeedKind(kind, 'llm-merge', missingModel).allowed).toBe(false);
      expect(canApplySeedKind(kind, 'llm-merge', online).allowed).toBe(true);
    }

    for (const kind of ['element', 'character', 'background', 'style', 'color-palette'] as const) {
      expect(ELEMENT_KIND_REGISTRY[kind].applyModes).toEqual(['deterministic']);
      expect(canApplySeedKind(kind, 'deterministic', offline).allowed).toBe(true);
      expect(canApplySeedKind(kind, 'llm-merge', online).allowed).toBe(false);
    }
  });
});
