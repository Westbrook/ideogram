/**
 * Pure, SSR-safe helpers for aggregating cross-image entity connections on `/harvest`.
 *
 * Groups entity links by unordered node pair so multiple shared entities between two
 * images produce a single readable edge with hover summaries and full inspector metadata,
 * and computes shared-entity breakdowns for arbitrary multi-card selections.
 */
import type {
  HarvestStageEdge,
  HarvestStageEdgeEntity,
  HarvestStageEdgeMemberLink,
} from '../canvas/pasteboard-types.js';
import type {
  HarvestEntity,
  HarvestObservationRecord,
  HarvestReferenceCard,
} from '../schema/harvest-types.js';

export interface HarvestSharedConnectionItem {
  readonly entity: HarvestEntity;
  readonly matchedItemIds: readonly string[];
  readonly isSharedByAllSelected: boolean;
  readonly memberLinks: readonly {
    readonly itemId: string;
    readonly title: string;
    readonly elementIndex?: number;
    readonly elementLabel?: string;
    readonly isSelected: boolean;
  }[];
}

export function makeEdgePairKey(nodeA: string, nodeB: string): string {
  return nodeA <= nodeB ? `${nodeA}::${nodeB}` : `${nodeB}::${nodeA}`;
}

function getElementLabel(
  card: HarvestReferenceCard | undefined,
  obsMap: ReadonlyMap<string, HarvestObservationRecord>,
  elementIndex: number | undefined,
): string | undefined {
  if (elementIndex === undefined || !card) return undefined;
  const obs = obsMap.get(card.contentHash);
  const payload = obs?.observation.captionPayload;
  if (!payload || !('compositional_deconstruction' in payload)) return undefined;
  const el = payload.compositional_deconstruction?.elements?.[elementIndex];
  if (!el) return undefined;
  const desc = el.desc?.trim();
  if (!desc) return `${el.type} #${elementIndex + 1}`;
  return desc.length > 56 ? `${desc.slice(0, 53)}…` : desc;
}

function buildEdgeEntity(
  entity: HarvestEntity,
  fromNodeId: string,
  toNodeId: string,
  cardById: ReadonlyMap<string, HarvestReferenceCard>,
  obsMap: ReadonlyMap<string, HarvestObservationRecord>,
): HarvestStageEdgeEntity {
  const fromRef = entity.memberRefs.find((m) => m.itemId === fromNodeId);
  const toRef = entity.memberRefs.find((m) => m.itemId === toNodeId);

  const fromMember: HarvestStageEdgeMemberLink | undefined = fromRef
    ? {
        itemId: fromRef.itemId,
        elementIndex: fromRef.elementIndex,
        elementLabel: getElementLabel(cardById.get(fromRef.itemId), obsMap, fromRef.elementIndex),
      }
    : undefined;

  const toMember: HarvestStageEdgeMemberLink | undefined = toRef
    ? {
        itemId: toRef.itemId,
        elementIndex: toRef.elementIndex,
        elementLabel: getElementLabel(cardById.get(toRef.itemId), obsMap, toRef.elementIndex),
      }
    : undefined;

  const allMemberItemIds = [...new Set(entity.memberRefs.map((m) => m.itemId))];
  const conflictCount = entity.conflictFlags.filter((f) => f.confirmed === false).length;

  return {
    entityId: entity.entityId,
    kind: entity.kind,
    canonicalName: entity.canonicalName,
    visualDescriptor: entity.visualDescriptor,
    aliases: entity.aliases,
    status: entity.status,
    conflictCount,
    memberCount: allMemberItemIds.length,
    fromMember,
    toMember,
    allMemberItemIds,
  };
}

export function buildEdgeSummary(entities: readonly HarvestStageEdgeEntity[]): string {
  if (entities.length === 0) return 'Related images';
  const tentativeCount = entities.filter((e) => e.status !== 'confirmed').length;
  const conflictTotal = entities.reduce((acc, e) => acc + e.conflictCount, 0);

  if (entities.length === 1) {
    const e = entities[0]!;
    const statusText = e.status === 'confirmed' ? 'confirmed' : 'tentative';
    const conflictSuffix = conflictTotal > 0 ? ` · ${conflictTotal} conflict` : '';
    return `${e.canonicalName} (${e.kind}) · ${statusText}${conflictSuffix}`;
  }

  const head = entities
    .slice(0, 2)
    .map((e) => `${e.canonicalName} (${e.kind})`)
    .join(', ');
  const more = entities.length > 2 ? `, +${entities.length - 2} more` : '';
  const statusPart =
    tentativeCount === 0
      ? 'all confirmed'
      : tentativeCount === entities.length
        ? 'all tentative'
        : `${tentativeCount} tentative`;
  const conflictSuffix = conflictTotal > 0 ? ` · ${conflictTotal} conflict` : '';
  return `${entities.length} shared: ${head}${more} · ${statusPart}${conflictSuffix}`;
}

export function buildAggregatedStageEdges(params: {
  readonly entities: readonly HarvestEntity[];
  readonly visibleNodeIds: ReadonlySet<string>;
  readonly cards: readonly HarvestReferenceCard[];
  readonly observationsByHash: ReadonlyMap<string, HarvestObservationRecord>;
}): readonly HarvestStageEdge[] {
  const cardById = new Map(params.cards.map((c) => [c.itemId, c]));
  const pairMap = new Map<
    string,
    {
      fromNodeId: string;
      toNodeId: string;
      entityMap: Map<string, HarvestStageEdgeEntity>;
    }
  >();

  for (const entity of params.entities) {
    if (entity.status === 'rejected') continue;
    const uniqueIds = [
      ...new Set(
        entity.memberRefs
          .map((m) => m.itemId)
          .filter((id) => params.visibleNodeIds.has(id)),
      ),
    ];
    for (let i = 0; i < uniqueIds.length - 1; i += 1) {
      const a = uniqueIds[i]!;
      const b = uniqueIds[i + 1]!;
      const key = makeEdgePairKey(a, b);
      const fromNodeId = a <= b ? a : b;
      const toNodeId = a <= b ? b : a;
      let bucket = pairMap.get(key);
      if (!bucket) {
        bucket = { fromNodeId, toNodeId, entityMap: new Map() };
        pairMap.set(key, bucket);
      }
      if (!bucket.entityMap.has(entity.entityId)) {
        bucket.entityMap.set(
          entity.entityId,
          buildEdgeEntity(entity, fromNodeId, toNodeId, cardById, params.observationsByHash),
        );
      }
    }
  }

  const edges: HarvestStageEdge[] = [];
  for (const [id, bucket] of pairMap) {
    const entities = [...bucket.entityMap.values()].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'confirmed' ? -1 : 1;
      return a.canonicalName.localeCompare(b.canonicalName);
    });
    const hasTentative = entities.some((e) => e.status !== 'confirmed');
    edges.push({
      id,
      fromNodeId: bucket.fromNodeId,
      toNodeId: bucket.toNodeId,
      color: hasTentative ? '#f59e0b' : '#10b981',
      dashed: hasTentative,
      entities,
      summary: buildEdgeSummary(entities),
    });
  }
  return edges;
}

/**
 * Finds all non-rejected entities shared by at least two items in `selectedIds`.
 * Ordered by: shared by all selected first, then confirmed before tentative, then match count desc.
 */
export function buildSharedConnectionsForSelection(params: {
  readonly selectedIds: ReadonlySet<string>;
  readonly entities: readonly HarvestEntity[];
  readonly cards: readonly HarvestReferenceCard[];
  readonly observationsByHash: ReadonlyMap<string, HarvestObservationRecord>;
}): readonly HarvestSharedConnectionItem[] {
  if (params.selectedIds.size < 2) return [];
  const cardById = new Map(params.cards.map((c) => [c.itemId, c]));
  const items: HarvestSharedConnectionItem[] = [];

  for (const entity of params.entities) {
    if (entity.status === 'rejected') continue;
    const uniqueMemberIds = [...new Set(entity.memberRefs.map((m) => m.itemId))];
    const matchedItemIds = uniqueMemberIds.filter((id) => params.selectedIds.has(id));
    if (matchedItemIds.length < 2) continue;

    const memberLinks = uniqueMemberIds.map((itemId) => {
      const ref = entity.memberRefs.find((m) => m.itemId === itemId);
      const card = cardById.get(itemId);
      return {
        itemId,
        title: card?.title ?? itemId,
        elementIndex: ref?.elementIndex,
        elementLabel: getElementLabel(card, params.observationsByHash, ref?.elementIndex),
        isSelected: params.selectedIds.has(itemId),
      };
    });

    items.push({
      entity,
      matchedItemIds,
      isSharedByAllSelected: matchedItemIds.length === params.selectedIds.size,
      memberLinks,
    });
  }

  return items.sort((a, b) => {
    if (a.isSharedByAllSelected !== b.isSharedByAllSelected) {
      return a.isSharedByAllSelected ? -1 : 1;
    }
    if (a.matchedItemIds.length !== b.matchedItemIds.length) {
      return b.matchedItemIds.length - a.matchedItemIds.length;
    }
    if (a.entity.status !== b.entity.status) {
      return a.entity.status === 'confirmed' ? -1 : 1;
    }
    return a.entity.canonicalName.localeCompare(b.entity.canonicalName);
  });
}
