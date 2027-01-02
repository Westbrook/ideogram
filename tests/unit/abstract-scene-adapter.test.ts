import { describe, expect, it } from 'vitest';
import { compileAndValidateFormDraft } from '../../src/schema/ideogram-validator.js';
import {
  ABSTRACT_LOOK_PRESETS,
  findLookPresetById,
} from '../../src/state/abstract-look-presets.js';
import {
  abstractSceneToDraft,
  computeBoardInsights,
  crossPollinateScenes,
  diffAbstractScenes,
  draftToAbstractScene,
  lookPresetToSpec,
  planVariationMatrix,
  zoneToBounds,
} from '../../src/state/abstract-scene-adapter.js';
import { createDefaultMultiBoardCanvas } from '../../src/state/ideogram-boards-store.js';
import { IDEOGRAM_STARTER_PRESETS } from '../../src/state/ideogram-presets.js';

describe('abstract-scene-adapter', () => {
  it('round-trips an IdeogramFormDraft losslessly and preserves strict JSON key order & mutual exclusion', () => {
    const preset = IDEOGRAM_STARTER_PRESETS[0];
    expect(preset).toBeDefined();
    const baseDraft = preset!.createDraft();

    const scene = draftToAbstractScene(baseDraft);
    expect(scene.concept).toBe(baseDraft.caption.highLevelDescription);
    expect(scene.ideas.length).toBe(baseDraft.caption.elements.length);

    const compiled = abstractSceneToDraft(scene, baseDraft);
    const validated = compileAndValidateFormDraft(compiled.draft);
    expect(validated.valid).toBe(true);
    expect(validated.stats.compactChars).toBeLessThanOrEqual(6200);
    expect(Object.keys(validated.caption)).toEqual([
      'high_level_description',
      'style_description',
      'compositional_deconstruction',
    ]);
    // Verify photo xor art_style
    const style = (validated.caption as { style_description?: Record<string, unknown> })
      .style_description;
    expect(Boolean(style?.photo) && Boolean(style?.art_style)).toBe(false);
  });

  it('omits muted ideas from compiled JSON while retaining them in mutedIdeas metadata', () => {
    const baseDraft = IDEOGRAM_STARTER_PRESETS[0]!.createDraft();
    const scene = draftToAbstractScene(baseDraft);
    expect(scene.ideas.length).toBeGreaterThanOrEqual(2);

    const withMuted = {
      ...scene,
      ideas: scene.ideas.map((idea, idx) => (idx === 0 ? { ...idea, muted: true } : idea)),
    };
    const compiled = abstractSceneToDraft(withMuted, baseDraft);
    expect(compiled.draft.caption.elements.length).toBe(scene.ideas.length - 1);
    expect(compiled.mutedIdeas.length).toBe(1);
    expect(compiled.mutedIdeas[0]?.id).toBe(scene.ideas[0]?.id);

    // Re-hydrating with abstractMeta restores the muted idea seamlessly
    const restored = draftToAbstractScene(compiled.draft, {
      mutedIdeas: compiled.mutedIdeas,
      lookPresetId: compiled.lookPresetId,
    });
    expect(restored.ideas.length).toBe(scene.ideas.length);
    expect(restored.ideas.find((i) => i.id === scene.ideas[0]?.id)?.muted).toBe(true);
  });

  it('computes delta-only plain-language diffs between scenes', () => {
    const baseDraft = IDEOGRAM_STARTER_PRESETS[0]!.createDraft();
    const baseScene = draftToAbstractScene(baseDraft);
    const riso = findLookPresetById('look_risograph')!;

    const candidateScene = {
      ...baseScene,
      look: lookPresetToSpec(riso),
      palette: ['#1B2A4A', '#D94330', '#F4EBD9'],
      format: '2:3' as const,
      ideas: [
        ...baseScene.ideas.map((idea, i) => (i === 0 ? { ...idea, muted: true } : idea)),
        {
          id: 'idea_banner',
          kind: 'copy' as const,
          label: 'AUTUMN EDITION',
          description: 'Bold headline lettering',
          copyText: 'AUTUMN EDITION',
          placed: true,
          bounds: zoneToBounds('top-banner'),
          colors: ['#F4EBD9'],
          muted: false,
        },
      ],
    };

    const diffs = diffAbstractScenes(baseScene, candidateScene);
    const dims = diffs.map((d) => d.dimension);
    expect(dims).toContain('look');
    expect(dims).toContain('palette');
    expect(dims).toContain('format');
    expect(dims).toContain('ideas');
    expect(dims).not.toContain('concept');
    expect(dims).not.toContain('backdrop');
  });

  it('plans a 2x2 Variation Matrix and cross-pollinates traits cleanly', () => {
    const baseDraft = IDEOGRAM_STARTER_PRESETS[0]!.createDraft();
    const matrix = planVariationMatrix(
      'Ceramics Hero',
      baseDraft,
      undefined,
      {
        lookIds: [ABSTRACT_LOOK_PRESETS[0]!.id, ABSTRACT_LOOK_PRESETS[4]!.id],
        palettes: [
          { name: 'Warm Clay', colors: ['#3A2F26', '#C87B2E', '#F4EBD9'] },
          { name: 'Cobalt Print', colors: ['#1B2A4A', '#2563EB', '#F6F6F4'] },
        ],
      },
      'mx_1',
    );
    expect(matrix.length).toBe(4);
    expect(matrix[0]?.abstractMeta.matrixGroupId).toBe('mx_1');

    const sceneA = draftToAbstractScene(matrix[0]!.draft, matrix[0]!.abstractMeta);
    const sceneB = draftToAbstractScene(matrix[3]!.draft, matrix[3]!.abstractMeta);
    const hybrid = crossPollinateScenes({
      subjectsSource: { title: 'Frame A', scene: sceneA, draft: matrix[0]!.draft },
      lookSource: { title: 'Frame B', scene: sceneB },
      paletteSource: { title: 'Frame B', scene: sceneB },
      backdropSource: { title: 'Frame A', scene: sceneA },
    });
    const hybridValidated = compileAndValidateFormDraft(hybrid.draft);
    expect(hybridValidated.valid).toBe(true);
    expect(hybrid.draft.caption.styleBranch).toBe('art_style');
    expect(hybrid.draft.caption.colorPalette).toEqual(['#1B2A4A', '#2563EB', '#F6F6F4']);
  });

  it('computes board recipe insights across starred frames', () => {
    const starter = createDefaultMultiBoardCanvas();
    const riso = findLookPresetById('look_risograph')!;
    const artboards = starter.artboards.map((ab, idx) => {
      if (idx > 1) return ab;
      const scene = draftToAbstractScene(ab.draft);
      const compiled = abstractSceneToDraft({ ...scene, look: lookPresetToSpec(riso) }, ab.draft);
      return {
        ...ab,
        draft: compiled.draft,
        abstractMeta: {
          rating: 'starred' as const,
          lookPresetId: riso.id,
        },
      };
    });
    const insights = computeBoardInsights(artboards);
    expect(insights.length).toBeGreaterThan(0);
    const lookInsight = insights.find((i) => i.kind === 'look' && i.label === riso.name);
    expect(lookInsight?.count).toBe(2);
    expect(lookInsight?.totalStarred).toBe(2);
  });
});
