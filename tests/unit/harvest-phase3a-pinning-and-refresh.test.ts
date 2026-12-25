import { describe, expect, it } from 'vitest';
import {
  checkSnapshotFreshness,
  computeEntitySourceDigest,
  resolveCanonicalEntity,
} from '../../src/harvest/harvest-snapshot-sync.js';
import type { HarvestEntity } from '../../src/schema/harvest-types.js';
import type { SharedPaletteItem } from '../../src/state/workspace-storage.js';

function makeEntity(overrides?: Partial<HarvestEntity>): HarvestEntity {
  return {
    entityId: 'ent-1',
    projectId: 'proj-1',
    kind: 'character',
    canonicalName: 'Harbor Courier',
    visualDescriptor: 'Older man in waxed blue coat',
    aliases: ['courier'],
    status: 'confirmed',
    memberRefs: [{ itemId: 'item-1', contentHash: 'hash-1' }],
    mergedIntoId: null,
    conflictFlags: [],
    updatedAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}

function makeCharItem(entity: HarvestEntity, digest: string): SharedPaletteItem {
  return {
    id: 'pal-char-1',
    kind: 'character',
    name: entity.canonicalName,
    tags: ['harvest'],
    canvasScopeId: null,
    origin: { surface: 'harvest' },
    descriptor: entity.visualDescriptor,
    aliases: entity.aliases,
    element: {
      id: 'el-1',
      type: 'obj',
      bboxEnabled: true,
      yMin: '150',
      xMin: '250',
      yMax: '850',
      xMax: '750',
      text: '',
      desc: entity.visualDescriptor,
      colorPalette: [],
    },
    promotedFrom: {
      projectId: entity.projectId,
      itemId: 'item-1',
      contentHash: 'hash-1',
      entityId: entity.entityId,
      sourceCanonicalName: entity.canonicalName,
      sourceDigest: digest,
      pinnedContentHashes: ['hash-1'],
      promotedAt: '2026-12-24T00:00:00.000Z',
    },
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    useCount: 0,
  };
}

describe('Harvest Phase 3A: entity merge chains & snapshot freshness', () => {
  it('resolves mergedIntoId chains safely even when a cycle exists', () => {
    const a = makeEntity({ entityId: 'ent-a', mergedIntoId: 'ent-b' });
    const b = makeEntity({ entityId: 'ent-b', mergedIntoId: 'ent-a' });
    const map = new Map([
      [a.entityId, a],
      [b.entityId, b],
    ]);
    const res = resolveCanonicalEntity(map, 'ent-a');
    expect(res.followedMerge).toBe(true);
    expect(res.entity?.entityId).toBe('ent-b');
  });

  it('reports synced, stale, merged, rejected, and missing-source freshness states accurately', () => {
    const ent = makeEntity();
    const digest = computeEntitySourceDigest(ent, [{ contentHash: 'hash-1', role: 'primary' }]);
    const item = makeCharItem(ent, digest);

    expect(checkSnapshotFreshness(item, new Map([[ent.entityId, ent]]))?.state).toBe('synced');

    const renamed = makeEntity({ visualDescriptor: 'Older man in red oilskin coat' });
    expect(checkSnapshotFreshness(item, new Map([[renamed.entityId, renamed]]))?.state).toBe(
      'stale',
    );

    const rejected = makeEntity({ status: 'rejected' });
    expect(checkSnapshotFreshness(item, new Map([[rejected.entityId, rejected]]))?.state).toBe(
      'rejected',
    );

    const mergedFrom = makeEntity({ entityId: 'ent-1', mergedIntoId: 'ent-2' });
    const mergedInto = makeEntity({ entityId: 'ent-2', canonicalName: 'Pier Courier' });
    const mergedCheck = checkSnapshotFreshness(
      item,
      new Map([
        [mergedFrom.entityId, mergedFrom],
        [mergedInto.entityId, mergedInto],
      ]),
    );
    expect(mergedCheck?.state).toBe('merged');
    expect(mergedCheck?.canonicalEntity?.entityId).toBe('ent-2');

    expect(checkSnapshotFreshness(item, new Map())?.state).toBe('missing-source');
  });
});
