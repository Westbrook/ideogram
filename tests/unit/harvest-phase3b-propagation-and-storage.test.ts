import { beforeEach, describe, expect, it } from 'vitest';
import {
  computeAssetDedupeKey,
  computeSeedDescriptorHash,
} from '../../src/schema/elements-registry.js';
import { artboardContentKey } from '../../src/state/board-canvas-merge.js';
import { createBlankStructuredDraft } from '../../src/state/ideogram-presets.js';
import {
  commitPropagationPlan,
  findMutableSeedConsumers,
  findStaleSeedIds,
  listCharacterTargetCandidates,
  upsertAppliedSeedLedger,
} from '../../src/state/seed-propagation.js';
import {
  type ActiveCanvasSessionRecord,
  type BoardArtboardRecord,
  buildForkedPaletteItem,
  commitSeedPropagationInStorage,
  loadActiveCanvasSessionState,
  type MultiBoardCanvasDocument,
  type SharedPaletteItem,
  saveActiveCanvasSession,
  saveMultiBoardCanvas,
  saveSharedPaletteItem,
} from '../../src/state/workspace-storage.js';

function createMemoryLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function makeArtboard(overrides: Partial<BoardArtboardRecord> = {}): BoardArtboardRecord {
  const now = '2026-12-24T00:00:00.000Z';
  const draft = createBlankStructuredDraft();
  return {
    id: 'ab_1',
    title: 'Pier Shot',
    x: 0,
    y: 0,
    draft,
    tags: [],
    latestGenerationId: null,
    latestImageUrl: null,
    latestSeed: null,
    paletteItemIds: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Phase 3B storage durability, fork-on-diverge, and propagation', () => {
  beforeEach(() => {
    const ls = createMemoryLocalStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: ls,
      configurable: true,
      writable: true,
    });
  });

  it('detects paletteItemIds and appliedSeeds mutations in artboardContentKey()', () => {
    const a = makeArtboard({ paletteItemIds: ['seed_1'], appliedSeeds: [] });
    const b = makeArtboard({ paletteItemIds: ['seed_fork'], appliedSeeds: [] });
    const c = makeArtboard({
      paletteItemIds: ['seed_1'],
      appliedSeeds: [
        {
          seedId: 'seed_1',
          kind: 'location',
          mode: 'modifier',
          appliedName: 'Pier',
          appliedDescriptor: 'wooden pier',
          appliedUpdatedAt: '2026-12-24T00:00:00.000Z',
          syncState: 'synced',
        },
      ],
    });
    expect(artboardContentKey(a)).not.toBe(artboardContentKey(b));
    expect(artboardContentKey(a)).not.toBe(artboardContentKey(c));
  });

  it('preserves abstractMeta and appliedSeeds in loadActiveCanvasSessionState() at version 1', () => {
    const draft = createBlankStructuredDraft();
    const session: ActiveCanvasSessionRecord = {
      version: 1,
      savedAt: '2026-12-24T00:00:00.000Z',
      presetId: 'ceramics-studio',
      draft,
      activeFrameId: null,
      activeSavedPromptId: null,
      selectionKind: 'scene',
      selectedElementId: null,
      inspectorTab: 'design',
      placeholderOverride: 'auto',
      deconstructionMode: 'ghost-deconstruct',
      referenceAssets: [],
      abstractMeta: {
        lookPresetId: 'documentary-35mm',
        remixLabel: 'Pier Study',
      },
      appliedSeeds: [
        {
          seedId: 'loc_pier',
          kind: 'location',
          mode: 'modifier',
          appliedName: 'Harbor Pier',
          appliedDescriptor: 'weathered wooden pier',
          appliedUpdatedAt: '2026-12-24T00:00:00.000Z',
          syncState: 'stale',
        },
      ],
    };
    saveActiveCanvasSession(session);
    const loaded = loadActiveCanvasSessionState();
    expect(loaded.status).toBe('valid');
    if (loaded.status === 'valid') {
      expect(loaded.session.version).toBe(1);
      expect(loaded.session.abstractMeta?.lookPresetId).toBe('documentary-35mm');
      expect(loaded.session.appliedSeeds?.[0]?.syncState).toBe('stale');
    }
  });

  it('strips promotedFrom, migrates legacy contentHash into visualRefs, and deduplicates forks', () => {
    const origin: SharedPaletteItem = {
      id: 'loc_origin',
      kind: 'location',
      name: 'Harbor Pier',
      descriptor: 'weathered wooden pier in mist',
      aliases: ['pier'],
      tags: [],
      canvasScopeId: null,
      origin: { surface: 'harvest' },
      promotedFrom: {
        projectId: 'proj_1',
        itemId: 'item_1',
        contentHash: 'abc123legacyhash',
        entityId: 'ent_pier',
        promotedAt: '2026-12-24T00:00:00.000Z',
      },
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
      useCount: 2,
    };

    const fork = buildForkedPaletteItem(origin, '2026-12-24T01:00:00.000Z', 'fork_1');
    expect(fork.id).toBe('fork_1');
    expect(fork.promotedFrom).toBeUndefined();
    expect(fork.forkedFrom?.paletteItemId).toBe('loc_origin');
    expect(fork.forkedFrom?.entityId).toBe('ent_pier');
    expect(fork.forkedFrom?.descriptorHash).toBe(computeSeedDescriptorHash(origin));
    if (fork.kind === 'location') {
      expect(fork.visualRefs?.[0]?.contentHash).toBe('abc123legacyhash');
    }
    expect(computeAssetDedupeKey(fork)).not.toBe(computeAssetDedupeKey(origin));
  });

  it('replaces singleton ledger entries and removes superseded seedId from paletteItemIds', () => {
    const res = upsertAppliedSeedLedger(
      [
        {
          seedId: 'loc_old',
          kind: 'location',
          mode: 'modifier',
          appliedName: 'Old Pier',
          appliedDescriptor: 'old pier',
          appliedUpdatedAt: '2026-12-24T00:00:00.000Z',
          syncState: 'synced',
        },
      ],
      ['loc_old', 'char_1'],
      {
        seedId: 'loc_new',
        kind: 'location',
        mode: 'modifier',
        appliedName: 'New Pier',
        appliedDescriptor: 'foggy iron pier',
        appliedUpdatedAt: '2026-12-24T01:00:00.000Z',
        syncState: 'synced',
      },
    );
    expect(res.appliedSeeds).toHaveLength(1);
    expect(res.appliedSeeds[0]?.seedId).toBe('loc_new');
    expect(res.paletteItemIds).toEqual(['char_1', 'loc_new']);
  });

  it('prioritizes explicit character targets and auto-targets only when exactly 1 exists', () => {
    const base = createBlankStructuredDraft();
    const draft = {
      ...base,
      caption: {
        ...base.caption,
        elements: [
          {
            id: 'el_lamp',
            type: 'obj' as const,
            bboxEnabled: true,
            yMin: '200',
            xMin: '100',
            yMax: '400',
            xMax: '250',
            text: '',
            desc: 'Brass lantern',
            colorPalette: [],
          },
          {
            id: 'el_hero',
            type: 'obj' as const,
            bboxEnabled: true,
            yMin: '150',
            xMin: '300',
            yMax: '850',
            xMax: '600',
            text: '',
            desc: 'Harbor courier',
            colorPalette: [],
          },
        ],
      },
    };
    const withoutCharLink = listCharacterTargetCandidates({ draft });
    expect(withoutCharLink.candidates).toHaveLength(2);
    expect(withoutCharLink.autoTargetElementId).toBeNull();

    const withOneCharLink = listCharacterTargetCandidates({
      draft,
      appliedSeeds: [
        {
          seedId: 'char_hero',
          kind: 'character',
          mode: 'element',
          targetElementId: 'el_hero',
          appliedName: 'Courier',
          appliedDescriptor: 'harbor courier',
          appliedUpdatedAt: '2026-12-24T00:00:00.000Z',
          syncState: 'synced',
        },
      ],
    });
    expect(withOneCharLink.autoTargetElementId).toBe('el_hero');
    expect(withOneCharLink.candidates[0]?.element.id).toBe('el_hero');
    expect(withOneCharLink.candidates[0]?.isExplicitCharacter).toBe(true);
  });

  it('commits propagation with fork reuse, stale offline deferral, and CAS conflict detection', async () => {
    const origin = await saveSharedPaletteItem({
      id: 'loc_1',
      kind: 'location',
      name: 'Harbor Pier',
      descriptor: 'wooden harbor pier',
      aliases: [],
      tags: [],
      canvasScopeId: null,
      origin: { surface: 'boards' },
    });

    const abA = makeArtboard({
      id: 'ab_a',
      title: 'Board A',
      paletteItemIds: ['loc_1'],
      appliedSeeds: [
        {
          seedId: 'loc_1',
          kind: 'location',
          mode: 'modifier',
          appliedName: 'Harbor Pier',
          appliedDescriptor: 'wooden harbor pier',
          appliedUpdatedAt: origin.updatedAt,
          syncState: 'synced',
        },
      ],
    });
    const abB = makeArtboard({
      id: 'ab_b',
      title: 'Board B',
      paletteItemIds: ['loc_1'],
      appliedSeeds: [
        {
          seedId: 'loc_1',
          kind: 'location',
          mode: 'modifier',
          appliedName: 'Harbor Pier',
          appliedDescriptor: 'wooden harbor pier',
          appliedUpdatedAt: origin.updatedAt,
          syncState: 'synced',
        },
      ],
    });
    const canvas: MultiBoardCanvasDocument = {
      id: 'cv_1',
      name: 'Main Board',
      description: '',
      artboards: [abA, abB],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
    };
    await saveMultiBoardCanvas(canvas);

    const consumers = await findMutableSeedConsumers('loc_1', 'location');
    expect(consumers).toHaveLength(2);

    if (origin.kind !== 'location') {
      throw new Error('Expected location item');
    }
    const updatedSeed: SharedPaletteItem = {
      ...origin,
      name: 'Foggy Iron Pier',
      descriptor: 'foggy rusted iron pier',
    };

    const result = await commitPropagationPlan({
      previousSeed: origin,
      updatedSeed,
      rowResults: [
        {
          consumer: consumers[0]!,
          decision: 'discarded_to_fork',
        },
        {
          consumer: consumers[1]!,
          decision: 'deferred_stale',
        },
      ],
    });

    expect(result.forkedSeed).not.toBeNull();
    expect(result.committedArtboardKeys).toHaveLength(2);
    const staleIds = await findStaleSeedIds();
    expect(staleIds.has('loc_1')).toBe(true);

    // CAS mismatch test: wrong expectedContentKey must be flagged as staleConflictArtboardKeys.
    const casRes = await commitSeedPropagationInStorage({
      previousSeed: result.savedSeed,
      updatedSeed: result.savedSeed,
      needsFork: false,
      artboardUpdates: [
        {
          canvasId: 'cv_1',
          artboardId: 'ab_a',
          expectedContentKey: 'intentionally-stale-key',
          nextArtboard: abA,
        },
      ],
    });
    expect(casRes.staleConflictArtboardKeys).toEqual(['cv_1~ab_a']);
  });
});
