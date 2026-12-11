import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseIdeogramFormData,
  serializeDraftToFormData,
} from '../../src/form/ideogram-form-codec.js';
import {
  ART_STYLE_KEY_ORDER,
  COMPOSITION_KEY_ORDER,
  compileAndValidateFormDraft,
  OBJ_ELEMENT_KEY_ORDER,
  PHOTO_STYLE_KEY_ORDER,
  TEXT_ELEMENT_KEY_ORDER,
  TOP_LEVEL_KEY_ORDER,
  validateCaptionPayload,
} from '../../src/schema/ideogram-validator.js';
import {
  createBauhausPosterDraft,
  createDiveBarPlaybookDraft,
  createFocusedPhotoStudioDraft,
  IDEOGRAM_STARTER_PRESETS,
} from '../../src/state/ideogram-presets.js';
import { IdeogramStudioStore } from '../../src/state/ideogram-store.js';

describe('Ideogram 4.6 Dev sequential JSON grammar & validation contracts', () => {
  it('enforces exact sequential key ordering on the photographic branch and omits art_style', () => {
    const draft = createDiveBarPlaybookDraft();
    const result = compileAndValidateFormDraft(draft);

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);

    const parsed = JSON.parse(result.compactPrompt) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual([...TOP_LEVEL_KEY_ORDER]);

    const styleDesc = parsed.style_description as Record<string, unknown>;
    expect('art_style' in styleDesc).toBe(false);
    expect(Object.keys(styleDesc)).toEqual([...PHOTO_STYLE_KEY_ORDER]);

    const comp = parsed.compositional_deconstruction as Record<string, unknown>;
    expect(Object.keys(comp)).toEqual([...COMPOSITION_KEY_ORDER]);

    const elements = comp.elements as Record<string, unknown>[];
    expect(elements.length).toBe(7);
    expect(Object.keys(elements[0] ?? {})).toEqual([...OBJ_ELEMENT_KEY_ORDER]);
    expect('text' in (elements[0] ?? {})).toBe(false);
    expect(Object.keys(elements[6] ?? {})).toEqual([...TEXT_ELEMENT_KEY_ORDER]);
    expect(elements[6]?.text).toBe('COLD BEER');
  });

  it('enforces medium before art_style on the non-photographic branch and omits photo', () => {
    const draft = createBauhausPosterDraft();
    const result = compileAndValidateFormDraft(draft);

    expect(result.valid).toBe(true);
    const parsed = JSON.parse(result.compactPrompt) as Record<string, unknown>;
    const styleDesc = parsed.style_description as Record<string, unknown>;

    expect('photo' in styleDesc).toBe(false);
    expect(Object.keys(styleDesc)).toEqual([...ART_STYLE_KEY_ORDER]);
    expect(Object.keys(styleDesc).indexOf('medium')).toBeLessThan(
      Object.keys(styleDesc).indexOf('art_style'),
    );
  });

  it('rejects out-of-order keys, mutual-exclusion violations, and embedded generation parameters', () => {
    const invalidRaw = JSON.parse(
      '{"style_description":{"photo":"50mm","art_style":"vector"},"high_level_description":"Test","width":1024,"compositional_deconstruction":{"elements":[],"background":""}}',
    ) as unknown;

    const result = validateCaptionPayload(invalidRaw);
    expect(result.valid).toBe(false);

    const errorPaths = result.errors.map((err) => err.path);
    expect(errorPaths.includes('Top-level')).toBe(true);
    expect(errorPaths.includes('style_description')).toBe(true);
    expect(errorPaths.includes('compositional_deconstruction')).toBe(true);
  });

  it('validates [y_min, x_min, y_max, x_max] integer bounds and #RRGGBB hex palettes', () => {
    const base = createFocusedPhotoStudioDraft();
    const firstElement = base.caption.elements[0];
    if (!firstElement) throw new Error('Expected initial element');

    const badDraft = {
      ...base,
      caption: {
        ...base.caption,
        colorPalette: ['#FFF', '#12345G'],
        elements: [
          {
            ...firstElement,
            yMin: '850',
            yMax: '200',
            xMin: '-10',
            xMax: '1050',
          },
        ],
      },
    };

    const result = compileAndValidateFormDraft(badDraft);
    expect(result.valid).toBe(false);
    const errorFieldIds = result.errors.map((e) => e.fieldId);
    expect(errorFieldIds.includes('field-style-palette-0')).toBe(true);
    expect(errorFieldIds.includes('field-style-palette-1')).toBe(true);
    expect(errorFieldIds.includes('field-element-0-bbox-ymin')).toBe(true);
  });

  it('enforces magic_prompt=false and flags prompts exceeding the 2,048-token encoder cap', () => {
    const base = createFocusedPhotoStudioDraft();
    const magicOn = compileAndValidateFormDraft({
      ...base,
      generation: {
        ...base.generation,
        magicPrompt: true,
      },
    });
    expect(magicOn.valid).toBe(false);
    expect(magicOn.errors.some((e) => e.fieldId === 'field-generation-magic-prompt')).toBe(true);

    const hugeDescription = 'detailed stoneware ceramic vessel surface '.repeat(190);
    const oversized = compileAndValidateFormDraft({
      ...base,
      caption: {
        ...base.caption,
        highLevelDescription: hugeDescription,
      },
    });
    expect(oversized.valid).toBe(false);
    expect(oversized.stats.estimatedTokens).toBeGreaterThan(2048);
  });

  it('matches the reference Python validator (ideogram_db.py validate) across non-empty starter presets', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'ideogram-validate-'));
    const scriptPath = resolve(
      process.cwd(),
      '.agents/skills/ideogram-diffusionbear/scripts/ideogram_db.py',
    );

    try {
      const activePresets = IDEOGRAM_STARTER_PRESETS.filter((p) => p.id !== 'blank');
      for (const preset of activePresets) {
        const compiled = compileAndValidateFormDraft(preset.createDraft());
        expect(compiled.valid).toBe(true);

        const promptPath = join(tempDir, `${preset.id}.prompt.json`);
        writeFileSync(promptPath, `${compiled.prettyPrompt}\n`, 'utf8');

        const stdout = execFileSync('python3', [scriptPath, 'validate', promptPath], {
          encoding: 'utf8',
        });
        const pyReport = JSON.parse(stdout) as {
          valid: boolean;
          errors: string[];
          stats: { elements: number; compact_chars: number };
        };
        expect(pyReport.valid).toBe(true);
        expect(pyReport.errors).toEqual([]);
        expect(pyReport.stats.elements).toBe(compiled.stats.elements);
        expect(pyReport.stats.compact_chars).toBe(compiled.stats.compactChars);
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('FormData codec & Signal store reactivity contracts', () => {
  it('round-trips structured Text-to-Image and Reference-Edit multipart FormData payloads including files', () => {
    const original = createFocusedPhotoStudioDraft();
    const serialized = serializeDraftToFormData(original, { wait: false });
    const reparsed = parseIdeogramFormData(serialized);

    expect(reparsed.waitForCompletion).toBe(false);
    expect(reparsed.draft.operation).toBe('generate');
    expect(reparsed.draft.generation.model).toBe(original.generation.model);
    expect(reparsed.draft.generation.steps).toBe('12');
    expect(reparsed.draft.caption.colorPalette).toEqual(original.caption.colorPalette);
    expect(reparsed.draft.caption.elements.length).toBe(original.caption.elements.length);
    expect(reparsed.draft.caption.elements[0]?.yMin).toBe(original.caption.elements[0]?.yMin);

    const refFile = new File([new Uint8Array([137, 80, 78, 71])], 'bar-source.png', {
      type: 'image/png',
    });
    const editDraft = {
      ...original,
      operation: 'edit' as const,
    };
    const editFormData = serializeDraftToFormData(editDraft, {
      files: {
        referenceImages: [refFile],
        maskImage: null,
        styleReferenceImages: [],
        characterReferenceImages: [],
      },
    });

    const parsedEdit = parseIdeogramFormData(editFormData);
    expect(parsedEdit.draft.operation).toBe('edit');
    expect(parsedEdit.files.referenceImages.length).toBe(1);
    expect(parsedEdit.draft.attachments.referenceImages[0]?.name).toBe('bar-source.png');

    const compiledEdit = compileAndValidateFormDraft(parsedEdit.draft);
    expect(compiledEdit.valid).toBe(true);
    const parsedEditJson = JSON.parse(compiledEdit.compactPrompt) as Record<string, unknown>;
    expect(Object.keys(parsedEditJson)).toEqual(['instruction_caption']);
  });

  it('derives live Signal.Computed captions when mutating store branches, elements, and seed locks', () => {
    const store = new IdeogramStudioStore();
    expect(store.validation.get().valid).toBe(true);

    store.setStyleBranch('art_style');
    store.setCaptionField('artStyle', 'Flat screenprint geometric poster');
    const artParsed = JSON.parse(store.validation.get().compactPrompt) as {
      style_description: Record<string, unknown>;
    };
    expect('photo' in artParsed.style_description).toBe(false);
    expect(artParsed.style_description.art_style).toBe('Flat screenprint geometric poster');

    const countBefore = store.draft.get().caption.elements.length;
    store.addElement('text');
    store.updateElement(countBefore, {
      text: 'STUDIO EDITION',
      desc: 'Bold condensed sans-serif headline printed in matte black ink.',
    });
    expect(store.draft.get().caption.elements.length).toBe(countBefore + 1);
    expect(store.validation.get().valid).toBe(true);

    store.moveElement(countBefore, -1);
    expect(store.draft.get().caption.elements[countBefore - 1]?.type).toBe('text');

    store.setSeed('987654', true);
    expect(store.validation.get().generation?.seed).toBe(987654);
  });
});
