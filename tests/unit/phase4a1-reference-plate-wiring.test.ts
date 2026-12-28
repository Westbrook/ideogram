import { describe, expect, it } from 'vitest';
import { parseIdeogramFormData } from '../../src/form/ideogram-form-codec.js';
import { resolveReferencePlateInfo } from '../../src/harvest/reference-plate-client.js';
import { SeedMergeController } from '../../src/state/seed-merge-controller.js';
import type {
  CharacterPaletteAssetItem,
  CostumePaletteAssetItem,
  ElementPaletteItem,
} from '../../src/state/workspace-storage.js';

function makeBaseElementDraft() {
  return {
    id: 'el-1',
    type: 'obj' as const,
    bboxEnabled: true,
    yMin: '100',
    xMin: '100',
    yMax: '800',
    xMax: '800',
    desc: 'Test entity',
    colorPalette: [] as string[],
    text: '',
    textColor: '',
    fontStyle: '',
  };
}

describe('Phase 4A.1 — ReferenceMultiLatent plate defaults & SeedMergeController remix wiring', () => {
  const now = '2026-12-28T00:00:00.000Z';

  const charItem: CharacterPaletteAssetItem = {
    id: 'char-1',
    kind: 'character',
    name: 'Bearded Man',
    tags: ['harvest'],
    canvasScopeId: null,
    origin: { surface: 'harvest' },
    element: makeBaseElementDraft(),
    descriptor: 'Bearded older man',
    aliases: [],
    visualRefs: [
      {
        contentHash: 'hash_char_1',
        role: 'primary',
        cropRecipe: {
          recipeVersion: 1,
          derivationMode: 'raw-bbox',
          sourceContentHash: 'hash_char_1',
          bbox: [10, 20, 900, 700],
          paddingPct: 5,
        },
      },
    ],
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };

  const costumeItem: CostumePaletteAssetItem = {
    id: 'costume-1',
    kind: 'costume',
    name: 'Yellow Rain Jacket',
    tags: ['harvest'],
    canvasScopeId: null,
    origin: { surface: 'harvest' },
    element: makeBaseElementDraft(),
    descriptor: 'Bright yellow rain jacket',
    aliases: [],
    visualRefs: [
      {
        contentHash: 'hash_costume_1',
        role: 'primary',
        referencePlate: {
          mode: 'cutout',
          artifactUrl: '/api/evals/derived/cutout-1.png',
          cacheKey: 'cutout-1',
          updatedAt: now,
        },
      },
    ],
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };

  const propItemDefault: ElementPaletteItem = {
    id: 'el-prop-1',
    kind: 'element',
    name: 'Ceramic Mug',
    tags: ['harvest'],
    canvasScopeId: null,
    origin: { surface: 'harvest' },
    element: makeBaseElementDraft(),
    visualRefs: [{ contentHash: 'hash_prop_1', role: 'primary' }],
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  };

  const propItemOptedIn: ElementPaletteItem = {
    ...propItemDefault,
    id: 'el-prop-2',
    visualRefs: [
      {
        contentHash: 'hash_prop_1',
        role: 'primary',
        referencePlate: { mode: 'raw-bbox', updatedAt: now },
      },
    ],
  };

  it('defaults reference plates ON (raw-bbox) for Character/Costume and opt-in for Object/Prop', () => {
    const charInfo = resolveReferencePlateInfo(charItem);
    expect(charInfo?.enabled).toBe(true);
    expect(charInfo?.mode).toBe('raw-bbox');
    expect(charInfo?.bbox).toEqual([10, 20, 900, 700]);

    const costumeInfo = resolveReferencePlateInfo(costumeItem);
    expect(costumeInfo?.enabled).toBe(true);
    expect(costumeInfo?.mode).toBe('cutout');
    expect(costumeInfo?.artifactUrl).toBe('/api/evals/derived/cutout-1.png');

    const propDefaultInfo = resolveReferencePlateInfo(propItemDefault);
    expect(propDefaultInfo?.enabled).toBe(false);

    const propOptedInfo = resolveReferencePlateInfo(propItemOptedIn);
    expect(propOptedInfo?.enabled).toBe(true);
    expect(propOptedInfo?.mode).toBe('raw-bbox');
  });

  it('switches accepted seed-merge draft to operation=remix when attachReferenceImage is enabled', async () => {
    const baseDraft = parseIdeogramFormData(new FormData()).draft;
    const controller = new SeedMergeController({
      fetchImpl: async () => ({
        mergedDraft: { ...baseDraft, operation: 'generate' },
        patch: {},
        telemetry: {
          requestId: 'req-1',
          model: 'qwen4:latest',
          ollamaLoadMs: 5,
          ollamaEvalMs: 12,
          promptTokens: 100,
          completionTokens: 40,
          patchedFields: [],
        },
      }),
    });

    const preview = await controller.propose({
      target: {
        seedId: costumeItem.id,
        kind: 'costume',
        name: costumeItem.name,
        descriptor: costumeItem.descriptor,
        mode: 'apply',
        referencePlateItem: costumeItem,
      },
      draft: baseDraft,
      draftRevision: 1,
    });
    expect(preview?.attachReferenceImage).toBe(true);

    const acceptedRemix = controller.buildAcceptedDraft();
    expect(acceptedRemix?.draft.operation).toBe('remix');

    controller.setAttachReferenceImage(false);
    const acceptedTextOnly = controller.buildAcceptedDraft();
    expect(acceptedTextOnly?.draft.operation).toBe('generate');
  });

  it('serializes artboard remix draft with attached reference plate File into reference_images FormData', async () => {
    const { serializeDraftToFormData } = await import('../../src/form/ideogram-form-codec.js');
    const baseDraft = parseIdeogramFormData(new FormData()).draft;
    const plateFile = new File([new Uint8Array([137, 80, 78, 71])], 'ref-character-char-1.png', {
      type: 'image/png',
    });
    const fd = serializeDraftToFormData(
      { ...baseDraft, operation: 'remix' },
      {
        wait: false,
        files: {
          referenceImages: [plateFile],
          maskImage: null,
          styleReferenceImages: [],
          characterReferenceImages: [],
        },
      },
    );
    expect(fd.get('operation')).toBe('remix');
    const attached = fd.getAll('reference_images');
    expect(attached).toHaveLength(1);
    expect((attached[0] as File).name).toBe('ref-character-char-1.png');
  });
});
