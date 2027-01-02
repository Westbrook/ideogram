import { describe, expect, it } from 'vitest';
import {
  buildAggregatedStageEdges,
  buildSharedConnectionsForSelection,
  makeEdgePairKey,
} from '../../src/harvest/harvest-connections.js';
import type {
  HarvestEntity,
  HarvestObservationRecord,
  HarvestReferenceCard,
} from '../../src/schema/harvest-types.js';

function makeCard(itemId: string, title: string): HarvestReferenceCard {
  return {
    itemId,
    projectId: 'proj-1',
    collectionId: 'col-1',
    contentHash: `hash-${itemId}`,
    title,
    x: 0,
    y: 0,
    width: 240,
    height: 180,
    stage0Report: {
      normalizedWidth: 1024,
      normalizedHeight: 768,
      originalWidth: 1024,
      originalHeight: 768,
      aspectRatioPreset: '4:3',
      temperatureBand: 'neutral',
      measuredPalette: [],
      dHashHex64: '0000000000000000',
      byteLength: 1000,
      mimeType: 'image/png',
    },
    thumbKey: `thumb-${itemId}`,
    proxyKey: `proxy-${itemId}`,
    extractionStatus: 'complete',
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  } as unknown as HarvestReferenceCard;
}

function makeEntity(overrides: Partial<HarvestEntity> & { entityId: string; canonicalName: string }): HarvestEntity {
  return {
    projectId: 'proj-1',
    kind: 'character',
    visualDescriptor: 'Weathered captain in navy peacoat',
    aliases: [],
    status: 'tentative',
    memberRefs: [],
    mergedIntoId: null,
    conflictFlags: [],
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('harvest-connections', () => {
  it('aggregates multiple entities between the same pair into one edge with summary', () => {
    const cards = [makeCard('a', 'Harbor Dock'), makeCard('b', 'Harbor Boat')];
    const entities: HarvestEntity[] = [
      makeEntity({
        entityId: 'e1',
        canonicalName: 'Wyck',
        kind: 'character',
        status: 'confirmed',
        memberRefs: [
          { itemId: 'a', contentHash: 'hash-a', elementIndex: 0 },
          { itemId: 'b', contentHash: 'hash-b', elementIndex: 1 },
        ],
      }),
      makeEntity({
        entityId: 'e2',
        canonicalName: 'Blue Jacket',
        kind: 'costume',
        status: 'tentative',
        memberRefs: [
          { itemId: 'b', contentHash: 'hash-b' },
          { itemId: 'a', contentHash: 'hash-a' },
        ],
        conflictFlags: [
          {
            itemId: 'b',
            source: 'd1-omni',
            confirmed: false,
            confidence: 0.3,
            checkedAt: '2027-01-01T00:00:00.000Z',
          },
        ],
      }),
      makeEntity({
        entityId: 'e3',
        canonicalName: 'Ignored',
        status: 'rejected',
        memberRefs: [
          { itemId: 'a', contentHash: 'hash-a' },
          { itemId: 'b', contentHash: 'hash-b' },
        ],
      }),
    ];

    const edges = buildAggregatedStageEdges({
      entities,
      visibleNodeIds: new Set(['a', 'b']),
      cards,
      observationsByHash: new Map<string, HarvestObservationRecord>(),
    });

    expect(edges).toHaveLength(1);
    const edge = edges[0]!;
    expect(edge.id).toBe(makeEdgePairKey('a', 'b'));
    expect(edge.dashed).toBe(true); // because Blue Jacket is tentative
    expect(edge.color).toBe('#f59e0b');
    expect(edge.entities.map((e) => e.canonicalName)).toEqual(['Wyck', 'Blue Jacket']);
    expect(edge.summary).toContain('2 shared: Wyck (character), Blue Jacket (costume)');
    expect(edge.summary).toContain('1 tentative');
    expect(edge.summary).toContain('1 conflict');
  });

  it('produces solid green edge when all shared entities are confirmed', () => {
    const cards = [makeCard('a', 'Frame 1'), makeCard('b', 'Frame 2')];
    const edges = buildAggregatedStageEdges({
      entities: [
        makeEntity({
          entityId: 'e1',
          canonicalName: 'Patricia',
          status: 'confirmed',
          memberRefs: [
            { itemId: 'a', contentHash: 'hash-a' },
            { itemId: 'b', contentHash: 'hash-b' },
          ],
        }),
      ],
      visibleNodeIds: new Set(['a', 'b']),
      cards,
      observationsByHash: new Map(),
    });

    expect(edges).toHaveLength(1);
    expect(edges[0]!.dashed).toBe(false);
    expect(edges[0]!.color).toBe('#10b981');
    expect(edges[0]!.summary).toBe('Patricia (character) · confirmed');
  });

  it('computes shared connections for multi-card selection sorted by full-overlap first', () => {
    const cards = [makeCard('a', 'A'), makeCard('b', 'B'), makeCard('c', 'C'), makeCard('d', 'D')];
    const entities: HarvestEntity[] = [
      makeEntity({
        entityId: 'pair-only',
        canonicalName: 'Anchor',
        kind: 'prop',
        status: 'confirmed',
        memberRefs: [
          { itemId: 'a', contentHash: 'hash-a' },
          { itemId: 'b', contentHash: 'hash-b' },
        ],
      }),
      makeEntity({
        entityId: 'all-three',
        canonicalName: 'Wyck',
        kind: 'character',
        status: 'tentative',
        memberRefs: [
          { itemId: 'a', contentHash: 'hash-a', elementIndex: 0 },
          { itemId: 'b', contentHash: 'hash-b' },
          { itemId: 'c', contentHash: 'hash-c' },
          { itemId: 'd', contentHash: 'hash-d' },
        ],
      }),
    ];

    const shared = buildSharedConnectionsForSelection({
      selectedIds: new Set(['a', 'b', 'c']),
      entities,
      cards,
      observationsByHash: new Map(),
    });

    expect(shared.map((s) => s.entity.entityId)).toEqual(['all-three', 'pair-only']);
    expect(shared[0]!.isSharedByAllSelected).toBe(true);
    expect(shared[0]!.memberLinks.map((m) => m.itemId)).toEqual(['a', 'b', 'c', 'd']);
    expect(shared[0]!.memberLinks.find((m) => m.itemId === 'd')?.isSelected).toBe(false);
    expect(shared[1]!.isSharedByAllSelected).toBe(false);
  });
});
