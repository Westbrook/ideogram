/**
 * Pure, SSR-safe normalization of on-disk Harvest eval manifests.
 *
 * A fixture may declare `entities[]` once. The sidecar `characters` / `costumes` / `locations`
 * ground truth, the batch `entityClusters`, and each box's `visualDescriptor` / `identityName`
 * are then derived from it, so the three views cannot drift apart. Legacy fixtures without
 * `entities` pass through unchanged.
 */
import type {
  HarvestEntityClusterTag,
  HarvestEvalFixtureEntry,
  HarvestGroundTruthBox,
  HarvestManifestEntity,
  HarvestManifestFixtureEntry,
} from './harvest-types.js';

const KIND_TO_SIDECAR_FIELD = {
  character: 'characters',
  costume: 'costumes',
  location: 'locations',
} as const;

function isManifestFixture(
  item: HarvestManifestFixtureEntry | HarvestEvalFixtureEntry,
): item is HarvestManifestFixtureEntry {
  return Array.isArray((item as HarvestManifestFixtureEntry).entities);
}

/** Display label for an entity: the identity name (if any) followed by the visual descriptor. */
export function entityDisplayLabel(entity: HarvestManifestEntity): string {
  return entity.identityName
    ? `${entity.identityName}: ${entity.visualDescriptor}`
    : entity.visualDescriptor;
}

/**
 * Returns the problems that would make a manifest fixture unsafe to score with (unknown or
 * duplicate entity ids, boxes pointing at missing entities). Empty when the fixture is sound.
 */
export function validateManifestFixture(
  item: HarvestManifestFixtureEntry | HarvestEvalFixtureEntry,
): readonly string[] {
  const problems: string[] = [];
  if (!isManifestFixture(item)) return problems;
  const ids = new Set<string>();
  for (const entity of item.entities ?? []) {
    if (ids.has(entity.entityId)) {
      problems.push(`${item.fixtureId}: duplicate entityId "${entity.entityId}".`);
    }
    ids.add(entity.entityId);
    if (!entity.visualDescriptor.trim()) {
      problems.push(
        `${item.fixtureId}: entity "${entity.entityId}" has an empty visualDescriptor.`,
      );
    }
  }
  item.groundTruthBoxes.forEach((box, index) => {
    if (box.entityId !== undefined && !ids.has(box.entityId)) {
      problems.push(
        `${item.fixtureId}: box ${index} references unknown entityId "${box.entityId}".`,
      );
    }
  });
  return problems;
}

/** Converts a manifest fixture (new or legacy shape) into the shape the scorer consumes. */
export function normalizeHarvestFixture(
  item: HarvestManifestFixtureEntry | HarvestEvalFixtureEntry,
): HarvestEvalFixtureEntry {
  if (!isManifestFixture(item)) return item;

  const entities = item.entities ?? [];
  const byId = new Map(entities.map((entity) => [entity.entityId, entity]));

  const tagsFor = (kind: keyof typeof KIND_TO_SIDECAR_FIELD): string[] =>
    entities.filter((e) => e.kind === kind).map((e) => e.visualDescriptor.trim().toLowerCase());

  const entityClusters: HarvestEntityClusterTag[] = entities
    .filter((entity) => entity.linkAcrossImages !== false)
    .map((entity) => ({
      clusterId: entity.entityId,
      kind: entity.kind,
      label: entityDisplayLabel(entity),
      visualDescriptor: entity.visualDescriptor,
    }));

  const groundTruthBoxes: HarvestGroundTruthBox[] = item.groundTruthBoxes.map((box) => {
    const entity = box.entityId ? byId.get(box.entityId) : undefined;
    return {
      ...box,
      ...(entity
        ? {
            visualDescriptor: entity.visualDescriptor,
            ...(entity.identityName ? { identityName: entity.identityName } : {}),
          }
        : {}),
    };
  });

  const sidecar = item.groundTruthSidecar;
  return {
    ...item,
    groundTruthBoxes,
    groundTruthSidecar: {
      characters: sidecar.characters ?? tagsFor('character'),
      costumes: sidecar.costumes ?? tagsFor('costume'),
      locations: sidecar.locations ?? tagsFor('location'),
      timeOfDay: sidecar.timeOfDay,
      season: sidecar.season,
      composition: sidecar.composition,
    },
    entityClusters: item.entityClusters ?? entityClusters,
  };
}
