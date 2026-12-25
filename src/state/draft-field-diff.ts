/**
 * Shared SSR-safe draft diff helper used by both `/api/ollama/*` normalization
 * previews and Phase 3B seed-merge field-diff dialogs.
 *
 * Matches elements by stable `element.id` (never array index) and covers
 * `styleBranch`, `colorPalette`, `bbox`, `text`, and `desc` changes.
 */
import type {
  ElementFormDraft,
  IdeogramBBox,
  IdeogramFormDraft,
} from '../schema/ideogram-types.js';

export interface PromptNormalizationFieldDiff {
  readonly field: string;
  readonly before: string;
  readonly after: string;
  readonly elementId?: string;
}

export interface SuggestedBboxAdjustment {
  readonly elementId: string;
  readonly bbox: IdeogramBBox;
  readonly reason: string;
}

function formatElementBBox(el: ElementFormDraft): string {
  if (!el.bboxEnabled) return '(no bbox)';
  return `[${el.yMin}, ${el.xMin}, ${el.yMax}, ${el.xMax}]`;
}

function formatBBoxTuple(bbox: IdeogramBBox): string {
  return `[${bbox[0]}, ${bbox[1]}, ${bbox[2]}, ${bbox[3]}]`;
}

function formatHexList(colors: readonly string[]): string {
  return colors
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean)
    .join(', ');
}

function elementLabel(el: ElementFormDraft, index: number): string {
  return el.id ? `elements[${el.id}]` : `elements[${index + 1}]`;
}

export function computeDraftFieldDiffs(
  before: IdeogramFormDraft,
  after: IdeogramFormDraft,
  suggestedBboxAdjustments?: readonly SuggestedBboxAdjustment[],
): PromptNormalizationFieldDiff[] {
  const diffs: PromptNormalizationFieldDiff[] = [];

  if (before.caption.highLevelDescription !== after.caption.highLevelDescription) {
    diffs.push({
      field: 'high_level_description',
      before: before.caption.highLevelDescription,
      after: after.caption.highLevelDescription,
    });
  }
  if (before.caption.styleBranch !== after.caption.styleBranch) {
    diffs.push({
      field: 'style_description.branch',
      before: before.caption.styleBranch,
      after: after.caption.styleBranch,
    });
  }
  if (before.caption.aesthetics !== after.caption.aesthetics) {
    diffs.push({
      field: 'style_description.aesthetics',
      before: before.caption.aesthetics,
      after: after.caption.aesthetics,
    });
  }
  if (before.caption.lighting !== after.caption.lighting) {
    diffs.push({
      field: 'style_description.lighting',
      before: before.caption.lighting,
      after: after.caption.lighting,
    });
  }
  if (before.caption.photo !== after.caption.photo) {
    diffs.push({
      field: 'style_description.photo',
      before: before.caption.photo,
      after: after.caption.photo,
    });
  }
  if (before.caption.medium !== after.caption.medium) {
    diffs.push({
      field: 'style_description.medium',
      before: before.caption.medium,
      after: after.caption.medium,
    });
  }
  if (before.caption.artStyle !== after.caption.artStyle) {
    diffs.push({
      field: 'style_description.art_style',
      before: before.caption.artStyle,
      after: after.caption.artStyle,
    });
  }
  if (formatHexList(before.caption.colorPalette) !== formatHexList(after.caption.colorPalette)) {
    diffs.push({
      field: 'style_description.color_palette',
      before: formatHexList(before.caption.colorPalette),
      after: formatHexList(after.caption.colorPalette),
    });
  }
  if (before.caption.background !== after.caption.background) {
    diffs.push({
      field: 'compositional_deconstruction.background',
      before: before.caption.background,
      after: after.caption.background,
    });
  }

  const beforeById = new Map<string, { el: ElementFormDraft; index: number }>();
  const afterById = new Map<string, { el: ElementFormDraft; index: number }>();
  before.caption.elements.forEach((el, index) => {
    if (el.id) beforeById.set(el.id, { el, index });
  });
  after.caption.elements.forEach((el, index) => {
    if (el.id) afterById.set(el.id, { el, index });
  });

  const seenIds = new Set<string>();
  const orderedIds: string[] = [];
  for (const el of before.caption.elements) {
    if (el.id && !seenIds.has(el.id)) {
      seenIds.add(el.id);
      orderedIds.push(el.id);
    }
  }
  for (const el of after.caption.elements) {
    if (el.id && !seenIds.has(el.id)) {
      seenIds.add(el.id);
      orderedIds.push(el.id);
    }
  }

  const hasStableIds =
    orderedIds.length ===
      new Set(
        [...before.caption.elements, ...after.caption.elements].map((e) => e.id).filter(Boolean),
      ).size &&
    before.caption.elements.every((e) => Boolean(e.id)) &&
    after.caption.elements.every((e) => Boolean(e.id));

  if (hasStableIds) {
    for (const id of orderedIds) {
      const bEntry = beforeById.get(id);
      const aEntry = afterById.get(id);
      if (!bEntry && aEntry) {
        diffs.push({
          field: elementLabel(aEntry.el, aEntry.index),
          before: '(absent)',
          after: aEntry.el.desc || aEntry.el.text,
          elementId: id,
        });
      } else if (bEntry && !aEntry) {
        diffs.push({
          field: elementLabel(bEntry.el, bEntry.index),
          before: bEntry.el.desc || bEntry.el.text,
          after: '(merged into background / removed)',
          elementId: id,
        });
      } else if (bEntry && aEntry) {
        const prefix = elementLabel(aEntry.el, aEntry.index);
        if (bEntry.el.desc !== aEntry.el.desc) {
          diffs.push({
            field: `${prefix}.desc`,
            before: bEntry.el.desc,
            after: aEntry.el.desc,
            elementId: id,
          });
        }
        if (bEntry.el.text !== aEntry.el.text) {
          diffs.push({
            field: `${prefix}.text`,
            before: bEntry.el.text,
            after: aEntry.el.text,
            elementId: id,
          });
        }
        if (formatHexList(bEntry.el.colorPalette) !== formatHexList(aEntry.el.colorPalette)) {
          diffs.push({
            field: `${prefix}.color_palette`,
            before: formatHexList(bEntry.el.colorPalette),
            after: formatHexList(aEntry.el.colorPalette),
            elementId: id,
          });
        }
        if (formatElementBBox(bEntry.el) !== formatElementBBox(aEntry.el)) {
          diffs.push({
            field: `${prefix}.bbox`,
            before: formatElementBBox(bEntry.el),
            after: formatElementBBox(aEntry.el),
            elementId: id,
          });
        }
      }
    }
  } else {
    const maxLen = Math.max(before.caption.elements.length, after.caption.elements.length);
    for (let i = 0; i < maxLen; i += 1) {
      const bEl = before.caption.elements[i];
      const aEl = after.caption.elements[i];
      if (!bEl && aEl) {
        diffs.push({
          field: `elements[${i + 1}]`,
          before: '(absent)',
          after: aEl.desc || aEl.text,
        });
      } else if (bEl && !aEl) {
        diffs.push({
          field: `elements[${i + 1}]`,
          before: bEl.desc || bEl.text,
          after: '(merged into background / removed)',
        });
      } else if (bEl && aEl) {
        if (bEl.desc !== aEl.desc) {
          diffs.push({
            field: `elements[${i + 1}].desc`,
            before: bEl.desc,
            after: aEl.desc,
          });
        }
        if (bEl.text !== aEl.text) {
          diffs.push({
            field: `elements[${i + 1}].text`,
            before: bEl.text,
            after: aEl.text,
          });
        }
        if (formatHexList(bEl.colorPalette) !== formatHexList(aEl.colorPalette)) {
          diffs.push({
            field: `elements[${i + 1}].color_palette`,
            before: formatHexList(bEl.colorPalette),
            after: formatHexList(aEl.colorPalette),
          });
        }
        if (formatElementBBox(bEl) !== formatElementBBox(aEl)) {
          diffs.push({
            field: `elements[${i + 1}].bbox`,
            before: formatElementBBox(bEl),
            after: formatElementBBox(aEl),
          });
        }
      }
    }
  }

  if (suggestedBboxAdjustments && suggestedBboxAdjustments.length > 0) {
    for (const suggestion of suggestedBboxAdjustments) {
      const entry = beforeById.get(suggestion.elementId);
      if (!entry) continue;
      const beforeBox = formatElementBBox(entry.el);
      const afterBox = formatBBoxTuple(suggestion.bbox);
      if (beforeBox === afterBox) continue;
      diffs.push({
        field: `${elementLabel(entry.el, entry.index)}.bbox (suggested)`,
        before: beforeBox,
        after: `${afterBox} — ${suggestion.reason}`,
        elementId: suggestion.elementId,
      });
    }
  }

  if (before.instruction.highLevelInstruction !== after.instruction.highLevelInstruction) {
    diffs.push({
      field: 'instruction_caption.high_level_instruction',
      before: before.instruction.highLevelInstruction,
      after: after.instruction.highLevelInstruction,
    });
  }

  return diffs;
}

export function applySuggestedBboxAdjustmentsToDraft(
  draft: IdeogramFormDraft,
  adjustments: readonly SuggestedBboxAdjustment[],
): IdeogramFormDraft {
  if (adjustments.length === 0) return draft;
  const byId = new Map(adjustments.map((adj) => [adj.elementId, adj.bbox]));
  let changed = false;
  const elements = draft.caption.elements.map((el) => {
    const bbox = byId.get(el.id);
    if (!bbox || el.type !== 'obj') return el;
    changed = true;
    return {
      ...el,
      bboxEnabled: true,
      yMin: String(bbox[0]),
      xMin: String(bbox[1]),
      yMax: String(bbox[2]),
      xMax: String(bbox[3]),
    };
  });
  if (!changed) return draft;
  return {
    ...draft,
    caption: {
      ...draft.caption,
      elements,
    },
  };
}
