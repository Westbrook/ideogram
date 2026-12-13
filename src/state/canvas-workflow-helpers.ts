/**
 * Pure, SSR-safe workflow helpers for Canvas Studio:
 * - Spatial bounding-box region naming (`[y_min, x_min, y_max, x_max]` -> human-readable camera zone)
 * - Edit delta computation comparing live canvas draft against an active reference/generation plate
 * - Spatial-to-`instruction_caption` compiler (translating added, moved, edited, removed, and untouched
 *   canvas elements + style/lighting shifts into Ideogram 4.6 Dev's `instruction_caption` schema)
 * - Layout-first scene narrative composer (`composeSceneNarrativeFromBoxes`)
 * - Quick spatial placement presets & blank-canvas starter scaffolds
 */
import type {
  AspectRatioPreset,
  ElementFormDraft,
  IdeogramBBox,
  IdeogramFormDraft,
  IdeogramOperation,
  InstructionCaptionFormDraft,
  InstructionEntryFormDraft,
  StyleBranch,
} from '../schema/ideogram-types.js';
import { ASPECT_RATIO_PRESETS } from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import {
  type PromptMutationLedger,
  parseElementBBox,
  type RemovedElementRecord,
  summarizeElementLabel,
} from './prompt-coherency.js';

export type ElementEditBadgeKind = 'added' | 'moved' | 'edited' | 'recolored' | 'unchanged';

export interface CanvasEditDeltaSummary {
  readonly hasSourceBaseline: boolean;
  readonly totalEdits: number;
  readonly elementBadges: Readonly<Record<string, ElementEditBadgeKind>>;
  readonly addedCount: number;
  readonly movedCount: number;
  readonly editedCount: number;
  readonly recoloredCount: number;
  readonly removedCount: number;
  readonly paletteChanged: boolean;
  readonly lightingChanged: boolean;
  readonly aspectChanged: boolean;
  readonly summaryItems: readonly string[];
}

export interface CompiledInstructionSyncResult {
  readonly instruction: InstructionCaptionFormDraft;
  readonly changeCount: number;
  readonly summary: string;
}

export interface SpatialPlacementPreset {
  readonly id: string;
  readonly label: string;
  readonly bbox: IdeogramBBox;
}

export const CANVAS_BBOX_PLACEMENT_PRESETS: readonly SpatialPlacementPreset[] = Object.freeze([
  { id: 'center-hero', label: 'Center Hero', bbox: [180, 240, 840, 760] },
  { id: 'left-third', label: 'Left Third', bbox: [220, 80, 850, 440] },
  { id: 'right-third', label: 'Right Third', bbox: [220, 560, 850, 920] },
  { id: 'top-banner', label: 'Top Banner', bbox: [80, 120, 235, 880] },
  { id: 'foreground', label: 'Foreground', bbox: [640, 140, 940, 860] },
]);

export type BlankCanvasScaffoldId = 'empty' | 'single-hero' | 'two-subject' | 'poster-headline';

export function describeBBoxRegion(bbox: IdeogramBBox): string {
  const cy = (bbox[0] + bbox[2]) / 2;
  const cx = (bbox[1] + bbox[3]) / 2;
  const area = ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) / 1_000_000;

  const vert = cy < 340 ? 'upper' : cy > 680 ? 'lower foreground' : 'midground';
  const horiz = cx < 360 ? 'left' : cx > 640 ? 'right' : 'center';

  if (area >= 0.42 && horiz === 'center') {
    return 'central hero frame';
  }
  if (vert === 'midground' && horiz === 'center') {
    return 'center frame';
  }
  if (vert === 'lower foreground') {
    return horiz === 'center' ? 'center foreground' : `${horiz} foreground`;
  }
  return `${vert}-${horiz}`;
}

function significantBBoxDelta(a: IdeogramBBox | null, b: IdeogramBBox | null): boolean {
  if (!a && !b) return false;
  if (!a || !b) return true;
  return (
    Math.abs(a[0] - b[0]) >= 20 ||
    Math.abs(a[1] - b[1]) >= 20 ||
    Math.abs(a[2] - b[2]) >= 20 ||
    Math.abs(a[3] - b[3]) >= 20
  );
}

function palettesDiffer(a: readonly string[], b: readonly string[]): boolean {
  const normA = a.map(normalizeHexColor);
  const normB = b.map(normalizeHexColor);
  if (normA.length !== normB.length) return true;
  return normA.some((hex, idx) => hex !== normB[idx]);
}

export function computeCanvasEditDelta(
  currentDraft: IdeogramFormDraft,
  sourceDraft: IdeogramFormDraft | null,
  removedElements: readonly RemovedElementRecord[],
): CanvasEditDeltaSummary {
  if (!sourceDraft) {
    return Object.freeze({
      hasSourceBaseline: false,
      totalEdits: 0,
      elementBadges: Object.freeze({}),
      addedCount: 0,
      movedCount: 0,
      editedCount: 0,
      recoloredCount: 0,
      removedCount: 0,
      paletteChanged: false,
      lightingChanged: false,
      aspectChanged: false,
      summaryItems: Object.freeze([]),
    });
  }

  const sourceById = new Map<string, ElementFormDraft>(
    sourceDraft.caption.elements.map((el) => [el.id, el]),
  );
  const currentIds = new Set<string>(currentDraft.caption.elements.map((el) => el.id));

  const badges: Record<string, ElementEditBadgeKind> = {};
  const summaryItems: string[] = [];
  let addedCount = 0;
  let movedCount = 0;
  let editedCount = 0;
  let recoloredCount = 0;

  currentDraft.caption.elements.forEach((curEl, idx) => {
    const label = summarizeElementLabel(curEl, idx);
    const curBBox = parseElementBBox(curEl);
    const origEl = sourceById.get(curEl.id);

    if (!origEl) {
      if (!curEl.desc.trim() && !curEl.text.trim() && !curEl.bboxEnabled) {
        badges[curEl.id] = 'unchanged';
        return;
      }
      badges[curEl.id] = 'added';
      addedCount += 1;
      const where = curBBox ? ` at ${describeBBoxRegion(curBBox)}` : '';
      summaryItems.push(`+#${idx + 1} ${label} added${where}`);
      return;
    }

    const origBBox = parseElementBBox(origEl);
    const moved = significantBBoxDelta(origBBox, curBBox);
    const textChanged =
      curEl.type !== origEl.type ||
      (curEl.type === 'text' && curEl.text.trim() !== origEl.text.trim());
    const descChanged = curEl.desc.trim() !== origEl.desc.trim();
    const colorChanged = palettesDiffer(curEl.colorPalette, origEl.colorPalette);

    if (moved) {
      badges[curEl.id] = 'moved';
      movedCount += 1;
      const dest = curBBox ? describeBBoxRegion(curBBox) : 'unboxed';
      summaryItems.push(`#${idx + 1} ${label} moved to ${dest}`);
    } else if (textChanged || descChanged) {
      badges[curEl.id] = 'edited';
      editedCount += 1;
      summaryItems.push(
        textChanged && curEl.type === 'text'
          ? `#${idx + 1} text changed to "${curEl.text.trim()}"`
          : `#${idx + 1} ${label} description updated`,
      );
    } else if (colorChanged) {
      badges[curEl.id] = 'recolored';
      recoloredCount += 1;
      summaryItems.push(`#${idx + 1} ${label} palette retinted`);
    } else {
      badges[curEl.id] = 'unchanged';
    }
  });

  // Count elements present in sourceDraft that are no longer in currentDraft
  const missingFromSource = sourceDraft.caption.elements.filter((orig) => !currentIds.has(orig.id));
  const removedLabels = new Set<string>();
  for (const orig of missingFromSource) {
    if (!orig.desc.trim() && !orig.text.trim()) continue;
    const lbl = summarizeElementLabel(orig, 0);
    removedLabels.add(lbl);
    summaryItems.push(`Removed ${lbl}`);
  }
  for (const rem of removedElements) {
    if (!currentIds.has(rem.id) && !removedLabels.has(rem.label)) {
      removedLabels.add(rem.label);
      summaryItems.push(`Removed ${rem.label}`);
    }
  }
  const removedCount = removedLabels.size;

  const paletteChanged = palettesDiffer(
    currentDraft.caption.colorPalette,
    sourceDraft.caption.colorPalette,
  );
  if (paletteChanged) {
    summaryItems.push('Global color palette updated');
  }

  const lightingChanged =
    currentDraft.caption.lighting.trim() !== sourceDraft.caption.lighting.trim() ||
    currentDraft.caption.styleBranch !== sourceDraft.caption.styleBranch;
  if (lightingChanged) {
    summaryItems.push('Lighting / style treatment updated');
  }

  const aspectChanged =
    currentDraft.generation.width.trim() !== sourceDraft.generation.width.trim() ||
    currentDraft.generation.height.trim() !== sourceDraft.generation.height.trim();
  if (aspectChanged) {
    summaryItems.push(
      `Frame resized (${sourceDraft.generation.width}×${sourceDraft.generation.height} → ${currentDraft.generation.width}×${currentDraft.generation.height})`,
    );
  }

  const totalEdits =
    addedCount +
    movedCount +
    editedCount +
    recoloredCount +
    removedCount +
    (paletteChanged ? 1 : 0) +
    (lightingChanged ? 1 : 0) +
    (aspectChanged ? 1 : 0);

  return Object.freeze({
    hasSourceBaseline: true,
    totalEdits,
    elementBadges: Object.freeze(badges),
    addedCount,
    movedCount,
    editedCount,
    recoloredCount,
    removedCount,
    paletteChanged,
    lightingChanged,
    aspectChanged,
    summaryItems: Object.freeze(summaryItems),
  });
}

export function compileCanvasSpatialEditsToInstruction(
  currentDraft: IdeogramFormDraft,
  sourceDraft: IdeogramFormDraft | null,
  ledger: PromptMutationLedger,
): CompiledInstructionSyncResult {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-sync-${seq++}`;

  const contentChanges: InstructionEntryFormDraft[] = [];
  const contentPreserved: InstructionEntryFormDraft[] = [];
  const styleChanges: InstructionEntryFormDraft[] = [];
  const stylePreserved: InstructionEntryFormDraft[] = [];
  const headlineClauses: string[] = [];

  const sourceElements = sourceDraft?.caption.elements ?? [];
  const sourceById = new Map<string, ElementFormDraft>(sourceElements.map((el) => [el.id, el]));
  const currentIds = new Set<string>(currentDraft.caption.elements.map((el) => el.id));

  // 1. Removed elements
  const handledRemovedIds = new Set<string>();
  for (const origEl of sourceElements) {
    if (!currentIds.has(origEl.id) && (origEl.desc.trim() || origEl.text.trim())) {
      handledRemovedIds.add(origEl.id);
      const origBBox = parseElementBBox(origEl);
      const region = origBBox ? ` from the ${describeBBoxRegion(origBBox)}` : '';
      const label = summarizeElementLabel(origEl, 0);
      contentChanges.push({
        id: nextId('cc'),
        type: 'object_remove',
        desc: `Remove ${origEl.desc.trim() || label}${region} and cleanly reconstruct the surrounding background surface.`,
      });
      headlineClauses.push(`remove ${label}`);
    }
  }
  for (const rem of ledger.removedElements) {
    if (!handledRemovedIds.has(rem.id) && !currentIds.has(rem.id)) {
      handledRemovedIds.add(rem.id);
      contentChanges.push({
        id: nextId('cc'),
        type: 'object_remove',
        desc: `Remove ${rem.desc.trim() || rem.label} and cleanly reconstruct the background behind it.`,
      });
      headlineClauses.push(`remove ${rem.label}`);
    }
  }

  // 2. Added, moved, edited, or preserved elements
  const preservedLabels: string[] = [];
  currentDraft.caption.elements.forEach((curEl, idx) => {
    if (!curEl.desc.trim() && !curEl.text.trim()) return;
    const label = summarizeElementLabel(curEl, idx);
    const curBBox = parseElementBBox(curEl);
    const curRegion = curBBox ? describeBBoxRegion(curBBox) : 'the scene';
    const paletteCue =
      curEl.colorPalette.length > 0
        ? ` using color accents ${curEl.colorPalette.slice(0, 3).map(normalizeHexColor).join(', ')}`
        : '';

    const origEl = sourceById.get(curEl.id);
    const ledgerBase = ledger.baselineElementsById[curEl.id];

    if (!origEl && !ledgerBase) {
      if (curEl.type === 'text' && curEl.text.trim()) {
        contentChanges.push({
          id: nextId('cc'),
          type: 'text_replace',
          desc: `Add verbatim text "${curEl.text.trim()}" in the ${curRegion}: ${curEl.desc.trim()}${paletteCue}.`,
        });
        headlineClauses.push(`add "${curEl.text.trim()}" typography in the ${curRegion}`);
      } else {
        contentChanges.push({
          id: nextId('cc'),
          type: 'object_add',
          desc: `Add in the ${curRegion}: ${curEl.desc.trim()}${paletteCue}.`,
        });
        headlineClauses.push(`add ${label} in the ${curRegion}`);
      }
      return;
    }

    const origBBox = origEl ? parseElementBBox(origEl) : (ledgerBase?.bbox ?? null);
    const origText = origEl ? origEl.text.trim() : (ledgerBase?.verbatimText.trim() ?? '');
    const origDesc = origEl ? origEl.desc.trim() : (ledgerBase?.desc.trim() ?? '');
    const origPalette = origEl ? origEl.colorPalette : (ledgerBase?.colorPalette ?? []);

    const moved = significantBBoxDelta(origBBox, curBBox);
    const textChanged = curEl.type === 'text' && curEl.text.trim() !== origText;
    const descChanged = curEl.desc.trim() !== origDesc;
    const colorChanged = palettesDiffer(curEl.colorPalette, origPalette);

    if (textChanged) {
      const fromClause = origText ? `from "${origText}" ` : '';
      contentChanges.push({
        id: nextId('cc'),
        type: 'text_replace',
        desc: `Change the ${curRegion} typography ${fromClause}to "${curEl.text.trim()}": ${curEl.desc.trim()}${paletteCue}.`,
      });
      headlineClauses.push(`update text to "${curEl.text.trim()}"`);
    } else if (moved || descChanged || colorChanged) {
      const fromRegion = origBBox ? describeBBoxRegion(origBBox) : 'its original position';
      const moveClause = moved
        ? `Reposition ${label} from ${fromRegion} to ${curRegion}`
        : `Update ${label} in the ${curRegion}`;
      contentChanges.push({
        id: nextId('cc'),
        type: 'object_replace',
        desc: `${moveClause}: ${curEl.desc.trim()}${paletteCue}.`,
      });
      headlineClauses.push(moved ? `move ${label} to the ${curRegion}` : `update ${label}`);
    } else {
      preservedLabels.push(curEl.desc.trim() || label);
    }
  });

  if (preservedLabels.length > 0) {
    contentPreserved.push({
      id: nextId('cp'),
      type: 'preserve',
      desc: `Keep unchanged: ${preservedLabels.join('; ')}.`,
    });
  } else if (currentDraft.caption.background.trim()) {
    contentPreserved.push({
      id: nextId('cp'),
      type: 'preserve',
      desc: `Preserve the surrounding environment and camera perspective (${currentDraft.caption.background.trim()}).`,
    });
  }

  // 3. Style & palette changes vs preservation
  const paletteChanged = sourceDraft
    ? palettesDiffer(currentDraft.caption.colorPalette, sourceDraft.caption.colorPalette)
    : false;
  const lightingChanged = sourceDraft
    ? currentDraft.caption.lighting.trim() !== sourceDraft.caption.lighting.trim() ||
      currentDraft.caption.styleBranch !== sourceDraft.caption.styleBranch
    : false;

  if (paletteChanged || lightingChanged) {
    const styleDescParts: string[] = [];
    if (lightingChanged && currentDraft.caption.lighting.trim()) {
      styleDescParts.push(currentDraft.caption.lighting.trim());
    }
    if (paletteChanged && currentDraft.caption.colorPalette.length > 0) {
      styleDescParts.push(
        `shift color palette toward ${currentDraft.caption.colorPalette.slice(0, 6).map(normalizeHexColor).join(', ')}`,
      );
    }
    if (styleDescParts.length > 0) {
      styleChanges.push({
        id: nextId('sc'),
        type: 'style_change',
        desc: `${styleDescParts.join('; ')}.`,
      });
      headlineClauses.push('adjust lighting and color grade');
    }
  } else {
    const keepStyle = [
      currentDraft.caption.styleBranch === 'photo'
        ? currentDraft.caption.photo.trim()
        : currentDraft.caption.artStyle.trim(),
      currentDraft.caption.lighting.trim(),
    ]
      .filter(Boolean)
      .join('; ');
    if (keepStyle) {
      stylePreserved.push({
        id: nextId('sp'),
        type: 'preserve',
        desc: keepStyle,
      });
    }
  }

  // Fallback if user clicked Sync before making any spatial delta: seed from current elements
  if (contentChanges.length === 0 && styleChanges.length === 0) {
    const firstEl = currentDraft.caption.elements.find((e) => e.desc.trim() || e.text.trim());
    if (firstEl) {
      const box = parseElementBBox(firstEl);
      const region = box ? describeBBoxRegion(box) : 'center frame';
      contentChanges.push({
        id: nextId('cc'),
        type: 'object_replace',
        desc: `Refine the ${region} subject: ${firstEl.desc.trim() || firstEl.text.trim()}.`,
      });
      headlineClauses.push(`refine ${summarizeElementLabel(firstEl, 0)} in the ${region}`);
    }
  }

  const clauseText =
    headlineClauses.length > 0
      ? `${headlineClauses[0]!.charAt(0).toUpperCase()}${headlineClauses[0]!.slice(1)}${
          headlineClauses.length > 1 ? `, ${headlineClauses.slice(1).join(', ')}` : ''
        }`
      : 'Apply targeted spatial edits from the reference image';

  const highLevelInstruction = `${clauseText} while preserving the remaining reference composition, camera framing, and surface continuity.`;
  const changeCount = contentChanges.length + styleChanges.length;

  return {
    instruction: {
      highLevelInstruction,
      contentChanges,
      contentPreserved,
      styleChanges,
      stylePreserved,
    },
    changeCount,
    summary: `Synced ${changeCount} canvas edit rule${changeCount === 1 ? '' : 's'} into instruction_caption.`,
  };
}

export function composeSceneNarrativeFromBoxes(draft: IdeogramFormDraft): {
  readonly highLevelDescription: string;
  readonly background: string;
} {
  const validElements = draft.caption.elements.filter((el) => el.desc.trim() || el.text.trim());
  const isArt = draft.caption.styleBranch === 'art_style';
  const mediumLead = isArt
    ? draft.caption.medium.trim() || 'Graphic editorial illustration'
    : 'Three-quarter angle 35mm photograph';

  if (validElements.length === 0) {
    return {
      highLevelDescription: `${mediumLead} of a clearly staged primary subject in balanced natural light with crisp foreground focus.`,
      background:
        draft.caption.background.trim() ||
        (isArt
          ? 'Clean textured paper ground with balanced negative space and subtle print grain.'
          : 'Quiet architectural interior with soft natural window light and uncluttered background planes.'),
    };
  }

  const subjectPhrases = validElements.slice(0, 4).map((el, idx) => {
    const bbox = parseElementBBox(el);
    const where = bbox ? ` in the ${describeBBoxRegion(bbox)}` : '';
    if (el.type === 'text' && el.text.trim()) {
      return `typography reading "${el.text.trim()}"${where}`;
    }
    const cleanDesc = el.desc.trim().replace(/\.$/, '');
    const concise =
      cleanDesc.length > 95 ? summarizeElementLabel(el, idx) : cleanDesc.toLowerCase();
    return `${concise}${where}`;
  });

  const joined =
    subjectPhrases.length === 1
      ? subjectPhrases[0]!
      : `${subjectPhrases.slice(0, -1).join(', ')}, and ${subjectPhrases[subjectPhrases.length - 1]}`;

  const bg =
    draft.caption.background.trim() ||
    (isArt
      ? 'Textured editorial backdrop with clean negative space and cohesive color harmony.'
      : 'Cohesive environmental setting with directional lighting and uncluttered spanning surfaces.');

  return {
    highLevelDescription: `${mediumLead} featuring ${joined}, set against ${bg.charAt(0).toLowerCase()}${bg.slice(1).replace(/\.$/, '')}.`,
    background: bg,
  };
}

export function buildScaffoldDraft(options: {
  readonly scaffold: BlankCanvasScaffoldId;
  readonly operation: IdeogramOperation;
  readonly aspectPreset: AspectRatioPreset;
  readonly styleBranch: StyleBranch;
  readonly model: string;
  readonly steps: string;
  readonly seed: string;
  readonly imageWeight?: string;
}): IdeogramFormDraft {
  const aspect =
    ASPECT_RATIO_PRESETS.find((p) => p.preset === options.aspectPreset) ?? ASPECT_RATIO_PRESETS[0]!;
  const isArt = options.styleBranch === 'art_style';

  const baseStyle = isArt
    ? {
        styleEnabled: true,
        styleBranch: 'art_style' as const,
        aesthetics:
          'Crisp graphic editorial composition, intentional negative space, tactile ink texture.',
        lighting: 'Clean directional key illumination with defined form separation.',
        photo: '',
        medium: 'risograph print poster',
        artStyle: 'Modernist editorial illustration with layered spot-ink geometry.',
        colorPalette: ['#141821', '#D94E34', '#E8C574', '#F4EFE6'],
      }
    : {
        styleEnabled: true,
        styleBranch: 'photo' as const,
        aesthetics:
          'Tactile documentary realism, authentic material micro-texture, natural color rendition.',
        lighting:
          'Directional natural key light from camera-left with soft shadow falloff and no flat fill.',
        photo:
          '35mm color film photograph, 50mm f/1.8 lens, sharp foreground subject with gentle background bokeh.',
        medium: 'photograph',
        artStyle: '',
        colorPalette: ['#181512', '#5C4738', '#C48F5A', '#EAE2D6'],
      };

  let elements: ElementFormDraft[] = [];
  let highLevelDescription = '';
  let background = '';

  switch (options.scaffold) {
    case 'empty':
      elements = [];
      highLevelDescription = '';
      background = '';
      break;
    case 'single-hero':
      elements = [
        {
          id: 'el-1',
          type: 'obj',
          bboxEnabled: true,
          yMin: '180',
          xMin: '240',
          yMax: '840',
          xMax: '760',
          text: '',
          desc: isArt
            ? 'Central hero subject rendered with bold geometric silhouette and crisp spot-color shading.'
            : 'Central hero subject in sharp focus with tactile surface detail and directional rim light.',
          colorPalette: isArt ? ['#D94E34', '#E8C574'] : ['#C48F5A', '#5C4738'],
        },
      ];
      background = isArt
        ? 'Warm archival paper backdrop with clean negative space around the central figure.'
        : 'Quiet sunlit studio environment with softly blurred architectural planes behind the subject.';
      highLevelDescription = isArt
        ? 'Graphic risograph poster featuring one central hero subject framed against warm archival paper.'
        : 'Three-quarter angle 35mm photograph of a central hero subject lit by directional window light in a quiet studio.';
      break;
    case 'two-subject':
      elements = [
        {
          id: 'el-1',
          type: 'obj',
          bboxEnabled: true,
          yMin: '220',
          xMin: '90',
          yMax: '860',
          xMax: '460',
          text: '',
          desc: 'Primary left-side foreground subject angled toward center frame with crisp lighting separation.',
          colorPalette: isArt ? ['#D94E34'] : ['#C48F5A'],
        },
        {
          id: 'el-2',
          type: 'obj',
          bboxEnabled: true,
          yMin: '240',
          xMin: '540',
          yMax: '860',
          xMax: '910',
          text: '',
          desc: 'Complementary right-side subject balanced on the opposite rule-of-thirds vertical.',
          colorPalette: isArt ? ['#E8C574'] : ['#5C4738'],
        },
      ];
      background =
        'Uncluttered spanning environment connecting both subjects with consistent perspective and depth.';
      highLevelDescription = isArt
        ? 'Balanced two-subject editorial illustration arranged across left and right thirds against a clean textured ground.'
        : '35mm medium two-shot photograph framing two distinct subjects across the left and right thirds in natural directional light.';
      break;
    case 'poster-headline':
      elements = [
        {
          id: 'el-1',
          type: 'text',
          bboxEnabled: true,
          yMin: '85',
          xMin: '120',
          yMax: '240',
          xMax: '880',
          text: 'STUDIO EDITION',
          desc: 'Centered bold uppercase display typography with clean kerning and high contrast.',
          colorPalette: [baseStyle.colorPalette[0]!],
        },
        {
          id: 'el-2',
          type: 'obj',
          bboxEnabled: true,
          yMin: '290',
          xMin: '180',
          yMax: '880',
          xMax: '820',
          text: '',
          desc: 'Hero visual centerpiece anchored cleanly beneath the display headline.',
          colorPalette: baseStyle.colorPalette.slice(1, 3),
        },
      ];
      background =
        'Clean full-bleed background surface with generous top margin for high-contrast display typography.';
      highLevelDescription = isArt
        ? 'Editorial poster composition with bold uppercase display typography "STUDIO EDITION" above a central graphic centerpiece.'
        : 'Editorial cover photograph with bold uppercase display headline "STUDIO EDITION" above a crisp central subject.';
      break;
  }

  return {
    operation: options.operation,
    generation: {
      model: options.model || 'ideogram-4.6-dev-fp8',
      aspectPreset: aspect.preset,
      width: String(aspect.width),
      height: String(aspect.height),
      steps: options.steps || '12',
      seed: options.seed,
      magicPrompt: false,
      renderingSpeed: 'DEFAULT',
      numImages: '1',
      negativePrompt: '',
      apiStyleType: 'AUTO',
      imageWeight: options.imageWeight ?? (options.operation === 'remix' ? '65' : ''),
    },
    caption: {
      highLevelDescription,
      ...baseStyle,
      background,
      elements,
    },
    instruction: {
      highLevelInstruction:
        options.operation === 'edit'
          ? 'Apply targeted spatial edits to the reference image while preserving unedited regions, camera angle, and lighting.'
          : '',
      contentChanges:
        options.operation === 'edit'
          ? [
              {
                id: 'cc-init-1',
                type: 'object_replace',
                desc: 'Refine the target region on the reference image while matching surrounding perspective and lighting.',
              },
            ]
          : [],
      contentPreserved:
        options.operation === 'edit'
          ? [
              {
                id: 'cp-init-1',
                type: 'preserve',
                desc: 'Preserve all untouched subjects, background architecture, and camera framing from the reference image.',
              },
            ]
          : [],
      styleChanges: [],
      stylePreserved: [],
    },
    attachments: {
      referenceImages: [],
      maskImage: null,
      styleReferenceImages: [],
      characterReferenceImages: [],
    },
  };
}

/**
 * Detects opaque hex/UUID-like image IDs (e.g. `74888d73d918497693b854e9ada47b58`)
 * so the UI never displays unreadable content hashes as primary titles.
 */
export function isOpaqueHashLabel(label: string): boolean {
  const cleaned =
    label
      .trim()
      .split(' ')[0]
      ?.replace(/\.(png|jpe?g|webp)$/i, '') ?? '';
  if (cleaned.length < 16) return false;
  let hexOrDashCount = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned.charCodeAt(i);
    const isHex =
      (ch >= 48 && ch <= 57) ||
      (ch >= 65 && ch <= 70) ||
      (ch >= 97 && ch <= 102) ||
      ch === 45 ||
      ch === 95;
    if (isHex) hexOrDashCount += 1;
  }
  return hexOrDashCount === cleaned.length;
}

/**
 * Produces a concise, human-readable title for a generation or reference plate from its
 * scene narrative, first element, or filename — avoiding raw hex hash IDs in UI chrome.
 */
export function formatHumanGenerationLabel(
  draft: IdeogramFormDraft | null | undefined,
  options: {
    readonly fallbackLabel?: string;
    readonly seed?: number | null;
    readonly indexHint?: number;
  } = {},
): string {
  const hld = draft?.caption.highLevelDescription.trim() ?? '';
  if (hld) {
    const firstSentence = hld.split(/[.!?\n]/)[0]?.trim() ?? hld;
    const strippedLead = firstSentence
      .replace(
        /^(a|an|the|three-quarter angle|eye-level|wide-angle|candid|cinematic|editorial|minimalist|35mm|documentary|photograph of|photo of|illustration of)\s+/i,
        '',
      )
      .replace(/^(photograph of|photo of|illustration of|scene of|view of)\s+/i, '')
      .trim();
    const words = (strippedLead || firstSentence).split(/\s+/).filter(Boolean).slice(0, 5);
    if (words.length > 0) {
      const joined = words.join(' ').replace(/[,:;]+$/, '');
      const titled = `${joined.charAt(0).toUpperCase()}${joined.slice(1)}`;
      return titled.length > 34 ? `${titled.slice(0, 33).trimEnd()}…` : titled;
    }
  }

  const firstEl = draft?.caption.elements[0];
  if (firstEl) {
    const elSummary = summarizeElementLabel(firstEl, 0);
    if (elSummary && !isOpaqueHashLabel(elSummary)) {
      return elSummary.length > 32 ? `${elSummary.slice(0, 31).trimEnd()}…` : elSummary;
    }
  }

  const fallback = options.fallbackLabel?.trim() ?? '';
  if (fallback && !isOpaqueHashLabel(fallback)) {
    const noExt = fallback.replace(/\.(png|jpe?g|webp)$/i, '');
    return noExt.length > 32 ? `${noExt.slice(0, 31).trimEnd()}…` : noExt;
  }

  if (options.indexHint !== undefined) {
    return `Generation #${options.indexHint}`;
  }
  if (options.seed !== undefined && options.seed !== null) {
    return `Generation · Seed ${String(options.seed).slice(-5)}`;
  }
  return 'Generated Image';
}

function bboxOverlapArea(a: IdeogramBBox, b: IdeogramBBox): number {
  const yOverlap = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const xOverlap = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return yOverlap * xOverlap;
}

/**
 * Picks a balanced, least-overlapping `[y_min, x_min, y_max, x_max]` bounding box
 * for 1-click Magic Item / Text placement when no explicit region is dragged.
 */
export function computeNextUnoccupiedBBox(
  existingElements: readonly ElementFormDraft[],
  kind: 'obj' | 'text',
): IdeogramBBox {
  const existingBoxes = existingElements
    .map((el) => parseElementBBox(el))
    .filter((b): b is IdeogramBBox => b !== null);

  const candidates: readonly IdeogramBBox[] =
    kind === 'text'
      ? [
          [75, 130, 225, 870],
          [785, 130, 920, 870],
          [75, 520, 225, 930],
          [75, 70, 225, 480],
          [420, 180, 560, 820],
        ]
      : [
          [240, 280, 780, 720],
          [260, 90, 820, 440],
          [260, 560, 820, 910],
          [560, 280, 910, 720],
          [160, 580, 520, 910],
          [160, 90, 520, 420],
          [560, 80, 910, 420],
          [560, 580, 910, 920],
        ];

  let best = candidates[0] ?? ([240, 280, 780, 720] as IdeogramBBox);
  let lowestOverlap = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    let overlapSum = 0;
    for (const ex of existingBoxes) {
      overlapSum += bboxOverlapArea(cand, ex);
    }
    if (overlapSum < lowestOverlap) {
      lowestOverlap = overlapSum;
      best = cand;
      if (overlapSum === 0) break;
    }
  }
  return best;
}
