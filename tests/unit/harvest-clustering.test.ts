import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyCompareLinksToClusters,
  applyConfirmOutcomesToClusters,
  buildLabelMergeCandidatePairs,
  makeClusterLabelPairKey,
  mergeSimilarClustersByLabelScores,
} from '../../src/harvest/harvest-clustering.js';
import type { HarvestEntity } from '../../src/schema/harvest-types.js';
import {
  deriveGroundTruthClustersFromFixtures,
  getHarvestClusteringArmSpec,
  HARVEST_CLUSTERING_ARMS,
  HARVEST_CLUSTERING_SUITE_ID,
  type HarvestClusteringManifest,
  type RawManifestFixtureLike,
  scoreHarvestClusteringTrial,
  validateHarvestClusteringManifest,
} from '../../src/state/harvest-clustering-eval-suite.js';

function loadHarborFixtures(): readonly RawManifestFixtureLike[] {
  const path = join(process.cwd(), 'evals-fixtures', 'manifests', 'harvest-phase1-manifest.json');
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
    fixtures: readonly RawManifestFixtureLike[];
  };
  return parsed.fixtures;
}

function loadClusteringManifest(): HarvestClusteringManifest {
  const path = join(
    process.cwd(),
    'evals-fixtures',
    'manifests',
    'harvest-phase4b-clustering-manifest.json',
  );
  return JSON.parse(readFileSync(path, 'utf8')) as HarvestClusteringManifest;
}

describe('harvest-clustering shared reducer', () => {
  const cardsByHash = new Map([
    ['h1', { itemId: 'fx-1', contentHash: 'h1' }],
    ['h2', { itemId: 'fx-2', contentHash: 'h2' }],
    ['h3', { itemId: 'fx-3', contentHash: 'h3' }],
  ]);

  it('merges exact-name matches and splits divergent labels across batches', () => {
    let seq = 0;
    const first = applyCompareLinksToClusters(
      [],
      [
        {
          label: 'Older Man',
          kind: 'character',
          imageIds: ['h1', 'h2'],
          evidence: 'grey beard',
        },
      ],
      {
        cardsByHash,
        projectId: 'p1',
        nowIso: '2027-01-01T00:00:00Z',
        idFactory: () => `ent_${++seq}`,
      },
    );
    expect(first.createdIds).toEqual(['ent_1']);
    expect(first.updatedIds).toEqual([]);
    expect(first.entities[0]?.memberRefs.map((m) => m.itemId)).toEqual(['fx-1', 'fx-2']);

    const second = applyCompareLinksToClusters(
      first.entities,
      [
        { label: '  older man ', kind: 'character', imageIds: ['h2', 'h3'], evidence: '' },
        { label: 'Bearded Man', kind: 'character', imageIds: ['h1', 'h3'], evidence: '' },
      ],
      {
        cardsByHash,
        projectId: 'p1',
        nowIso: '2027-01-01T00:01:00Z',
        idFactory: () => `ent_${++seq}`,
      },
    );
    expect(second.updatedIds).toEqual(['ent_1']);
    expect(second.createdIds).toEqual(['ent_2']);
    expect(second.entities[0]?.memberRefs.map((m) => m.itemId)).toEqual(['fx-1', 'fx-2', 'fx-3']);
  });

  it('flags conflicts in flag-only mode and drops <2-member clusters in pruneConflicts mode', () => {
    const entity: HarvestEntity = {
      entityId: 'ent_1',
      projectId: 'p1',
      kind: 'character',
      canonicalName: 'Older Man',
      visualDescriptor: 'grey beard',
      aliases: [],
      status: 'tentative',
      memberRefs: [
        { itemId: 'fx-1', contentHash: 'h1' },
        { itemId: 'fx-2', contentHash: 'h2' },
      ],
      mergedIntoId: null,
      conflictFlags: [],
      updatedAt: '2027-01-01T00:00:00Z',
    };

    const outcomes = {
      ent_1: [
        {
          pairId: 'p1',
          imageId: 'h1',
          queryLabel: 'grey beard',
          kind: 'character',
          confirmed: true,
          confidence: 0.9,
        },
        {
          pairId: 'p2',
          imageId: 'h2',
          queryLabel: 'grey beard',
          kind: 'character',
          confirmed: false,
          confidence: 0.4,
        },
        {
          pairId: 'p3',
          imageId: 'h1',
          queryLabel: 'grey beard',
          kind: 'character',
          confirmed: null,
          confidence: null,
        },
      ],
    };

    const flagged = applyConfirmOutcomesToClusters([entity], outcomes, {
      confirmThreshold: 0.7,
      pruneConflicts: false,
      nowIso: '2027-01-01T00:02:00Z',
    });
    expect(flagged.entities.length).toBe(1);
    expect(flagged.conflictFlagCount).toBe(1);
    expect(flagged.prunedMemberCount).toBe(0);
    expect(flagged.nullConfirmOutcomeCount).toBe(1);

    const pruned = applyConfirmOutcomesToClusters([entity], outcomes, {
      confirmThreshold: 0.7,
      pruneConflicts: true,
      nowIso: '2027-01-01T00:02:00Z',
    });
    expect(pruned.entities.length).toBe(0);
    expect(pruned.droppedEntityIds).toEqual(['ent_1']);
    expect(pruned.prunedMemberCount).toBe(1);
  });
  it('merges duplicate overlapping clusters when d1-omni label proximity >= threshold', () => {
    const c1: HarvestEntity = {
      entityId: 'e1',
      projectId: 'p1',
      kind: 'costume',
      canonicalName: 'blue t-shirt with embroidered daisies',
      visualDescriptor: 'blue knit tee with white daisies',
      aliases: [],
      status: 'confirmed',
      memberRefs: [
        { itemId: 'fx-1', contentHash: 'h1' },
        { itemId: 'fx-3', contentHash: 'h3' },
      ],
      mergedIntoId: null,
      conflictFlags: [],
      updatedAt: '2027-01-01T00:00:00Z',
    };
    const c2: HarvestEntity = {
      entityId: 'e2',
      projectId: 'p1',
      kind: 'costume',
      canonicalName: 'blue t-shirt with embroidered flowers',
      visualDescriptor: 'blue shirt with floral embroidery',
      aliases: [],
      status: 'tentative',
      memberRefs: [
        { itemId: 'fx-1', contentHash: 'h1' },
        { itemId: 'fx-3', contentHash: 'h3' },
      ],
      mergedIntoId: null,
      conflictFlags: [],
      updatedAt: '2027-01-01T00:00:00Z',
    };
    const c3: HarvestEntity = {
      entityId: 'e3',
      projectId: 'p1',
      kind: 'costume',
      canonicalName: 'dark green fleece-lined vest',
      visualDescriptor: 'olive utility vest',
      aliases: [],
      status: 'tentative',
      memberRefs: [
        { itemId: 'fx-1', contentHash: 'h1' },
        { itemId: 'fx-4', contentHash: 'h4' },
      ],
      mergedIntoId: null,
      conflictFlags: [],
      updatedAt: '2027-01-01T00:00:00Z',
    };

    const pairs = buildLabelMergeCandidatePairs([c1, c2, c3]);
    expect(pairs.length).toBe(3);

    const mergeKey = makeClusterLabelPairKey('costume', c1.canonicalName, c2.canonicalName);
    const keepKey = makeClusterLabelPairKey('costume', c1.canonicalName, c3.canonicalName);
    const merged = mergeSimilarClustersByLabelScores(
      [c1, c2, c3],
      { [mergeKey]: 0.91, [keepKey]: 0.12 },
      { mergeThreshold: 0.7, nowIso: '2027-01-01T00:05:00Z' },
    );

    expect(merged.mergedPairCount).toBe(1);
    expect(merged.absorbedEntityCount).toBe(1);
    expect(merged.entities.length).toBe(2);
    const mergedDaisy = merged.entities.find((e) => e.entityId === 'e1')!;
    expect(mergedDaisy.aliases).toContain('blue t-shirt with embroidered flowers');
    expect(mergedDaisy.status).toBe('confirmed');
  });
});

describe('harvest-clustering-v1 manifest & scoring', () => {
  it('defines 5 config-only arms (2x2 + label-merge) and validates Set 1 Harbor manifest derived from phase1', () => {
    expect(HARVEST_CLUSTERING_SUITE_ID).toBe('harvest-clustering-v1');
    expect(HARVEST_CLUSTERING_ARMS.map((a) => a.id)).toEqual([
      'harvest-default',
      'batch-n6',
      'confirm-prune',
      'batch-n6-prune',
      'batch-n6-label-merge',
    ]);

    const manifest = loadClusteringManifest();
    const harbor = loadHarborFixtures();
    const known = new Set(harbor.map((f) => f.fixtureId));
    const set = manifest.sets[0]!;
    const derived = deriveGroundTruthClustersFromFixtures(harbor, set.fixtureIds);

    expect(derived.filter((g) => g.recurring).length).toBe(7);
    expect(
      validateHarvestClusteringManifest([{ ...set, groundTruthClusters: derived }], known),
    ).toEqual([]);
  });

  it('rejects duplicate setId, missing fixtures, and <2-member recurring clusters', () => {
    const issues = validateHarvestClusteringManifest(
      [
        {
          setId: 'dup',
          title: 'A',
          description: '',
          fixtureIds: ['fx-1', 'fx-2'],
          groundTruthClusters: [
            {
              entityId: 'e1',
              kind: 'character',
              canonicalLabel: 'X',
              fixtureIds: ['fx-1'],
              recurring: true,
            },
          ],
        },
        {
          setId: 'dup',
          title: 'B',
          description: '',
          fixtureIds: ['fx-missing'],
        },
      ],
      new Set(['fx-1', 'fx-2']),
    );
    expect(issues.some((i) => i.message.includes('Duplicate setId'))).toBe(true);
    expect(issues.some((i) => i.message.includes('not found in source manifest'))).toBe(true);
    expect(issues.some((i) => i.message.includes('fewer than 2'))).toBe(true);
  });

  it('scores perfect clusters as 100 and catches multi-entity masking via greedy Jaccard alignment', () => {
    const arm = getHarvestClusteringArmSpec('harvest-default')!;
    const gt = [
      {
        entityId: 'char-a',
        kind: 'character',
        canonicalLabel: 'A',
        fixtureIds: ['fx-1', 'fx-2'],
        recurring: true,
      },
      {
        entityId: 'char-b',
        kind: 'character',
        canonicalLabel: 'B',
        fixtureIds: ['fx-1', 'fx-2'],
        recurring: true,
      },
    ];

    const perfect = scoreHarvestClusteringTrial({
      setId: 's1',
      arm,
      predictedEntities: [
        {
          entityId: 'p1',
          projectId: 'r',
          kind: 'character',
          canonicalName: 'A',
          visualDescriptor: 'A',
          aliases: [],
          status: 'tentative',
          memberRefs: [
            { itemId: 'fx-1', contentHash: 'h1' },
            { itemId: 'fx-2', contentHash: 'h2' },
          ],
          mergedIntoId: null,
          conflictFlags: [],
          updatedAt: 'now',
        },
        {
          entityId: 'p2',
          projectId: 'r',
          kind: 'character',
          canonicalName: 'B',
          visualDescriptor: 'B',
          aliases: [],
          status: 'tentative',
          memberRefs: [
            { itemId: 'fx-1', contentHash: 'h1' },
            { itemId: 'fx-2', contentHash: 'h2' },
          ],
          mergedIntoId: null,
          conflictFlags: [],
          updatedAt: 'now',
        },
      ],
      groundTruthClusters: gt,
      compareBatchCount: 1,
      uncomparedPairCount: 0,
      conflictFlagCount: 0,
      prunedMemberCount: 0,
      nullConfirmOutcomeCount: 0,
      truncatedConfirmProbes: 0,
    });
    expect(perfect.compositeScore).toBe(100);
    expect(perfect.passed).toBe(true);

    // Only 1 predicted cluster where 2 distinct GT entities co-occur -> 1 FN false split caught!
    const collapsed = scoreHarvestClusteringTrial({
      setId: 's1',
      arm,
      predictedEntities: [
        {
          entityId: 'p1',
          projectId: 'r',
          kind: 'character',
          canonicalName: 'A',
          visualDescriptor: 'A',
          aliases: [],
          status: 'tentative',
          memberRefs: [
            { itemId: 'fx-1', contentHash: 'h1' },
            { itemId: 'fx-2', contentHash: 'h2' },
          ],
          mergedIntoId: null,
          conflictFlags: [],
          updatedAt: 'now',
        },
      ],
      groundTruthClusters: gt,
      compareBatchCount: 1,
      uncomparedPairCount: 0,
      conflictFlagCount: 0,
      prunedMemberCount: 0,
      nullConfirmOutcomeCount: 0,
      truncatedConfirmProbes: 0,
    });
    expect(collapsed.audit.falseSplits.length).toBe(1);
    expect(collapsed.audit.microRecall).toBe(0.5);
  });
});
