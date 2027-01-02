/**
 * Lossless bidirectional compiler between human-first `AbstractScene` (Canvas Pro & Boards Pro)
 * and `IdeogramFormDraft` (Ideogram 4.6 Dev structured JSON pipeline), plus delta-only Compare
 * diffing, Variation Matrix planning, Cross-Pollinate remixing, and Board Recipe Insights.
 */
import {
  ASPECT_RATIO_PRESETS,
  type AspectRatioPreset,
  type ElementFormDraft,
  type IdeogramFormDraft,
} from '../schema/ideogram-types.js';
import { ABSTRACT_LOOK_PRESETS, findLookPresetById } from './abstract-look-presets.js';
import type {
  AbstractCraftLevel,
  AbstractFrameMeta,
  AbstractIdeaRegion,
  AbstractLookPreset,
  AbstractLookSpec,
  AbstractRegionBounds,
  AbstractScene,
  AbstractSceneDiffItem,
  BoardRecipeInsight,
  CompositionZoneId,
} from './abstract-scene-model.js';
import { IDEOGRAM_STARTER_PRESETS } from './ideogram-presets.js';
import { summarizeElementLabel } from './prompt-coherency.js';
import type { BoardArtboardRecord } from './workspace-storage.js';

export function craftToSteps(craft: AbstractCraftLevel): number {
  if (craft === 'draft') return 8;
  if (craft === 'high') return 24;
  return 12;
}

export function stepsToCraft(stepsRaw: string | number): AbstractCraftLevel {
  const n = typeof stepsRaw === 'number' ? stepsRaw : Number.parseInt(String(stepsRaw), 10);
  if (!Number.isFinite(n)) return 'balanced';
  if (n <= 9) return 'draft';
  if (n >= 20) return 'high';
  return 'balanced';
}

export function clampRegionBounds(bounds: AbstractRegionBounds): AbstractRegionBounds {
  const width = Math.max(4, Math.min(100, Math.round(bounds.width * 10) / 10));
  const height = Math.max(4, Math.min(100, Math.round(bounds.height * 10) / 10));
  const left = Math.max(0, Math.min(100 - width, Math.round(bounds.left * 10) / 10));
  const top = Math.max(0, Math.min(100 - height, Math.round(bounds.top * 10) / 10));
  return { top, left, width, height };
}

export function boundsToBBoxStrings(bounds: AbstractRegionBounds): {
  readonly yMin: string;
  readonly xMin: string;
  readonly yMax: string;
  readonly xMax: string;
} {
  const c = clampRegionBounds(bounds);
  const yMin = Math.max(0, Math.min(990, Math.round(c.top * 10)));
  const xMin = Math.max(0, Math.min(990, Math.round(c.left * 10)));
  const yMax = Math.max(yMin + 10, Math.min(1000, Math.round((c.top + c.height) * 10)));
  const xMax = Math.max(xMin + 10, Math.min(1000, Math.round((c.left + c.width) * 10)));
  return {
    yMin: String(yMin),
    xMin: String(xMin),
    yMax: String(yMax),
    xMax: String(xMax),
  };
}

export function bboxStringsToBounds(
  el: Pick<ElementFormDraft, 'yMin' | 'xMin' | 'yMax' | 'xMax'>,
): AbstractRegionBounds {
  const yMin = Number.parseInt(el.yMin, 10);
  const xMin = Number.parseInt(el.xMin, 10);
  const yMax = Number.parseInt(el.yMax, 10);
  const xMax = Number.parseInt(el.xMax, 10);
  if (
    !Number.isFinite(yMin) ||
    !Number.isFinite(xMin) ||
    !Number.isFinite(yMax) ||
    !Number.isFinite(xMax) ||
    yMax <= yMin ||
    xMax <= xMin
  ) {
    return { top: 20, left: 20, width: 40, height: 40 };
  }
  return clampRegionBounds({
    top: yMin / 10,
    left: xMin / 10,
    width: (xMax - xMin) / 10,
    height: (yMax - yMin) / 10,
  });
}

export function zoneToBounds(zone: CompositionZoneId): AbstractRegionBounds {
  switch (zone) {
    case 'top-left':
      return { top: 8, left: 8, width: 32, height: 28 };
    case 'top-center':
      return { top: 8, left: 34, width: 32, height: 28 };
    case 'top-right':
      return { top: 8, left: 60, width: 32, height: 28 };
    case 'middle-left':
      return { top: 34, left: 8, width: 34, height: 34 };
    case 'center':
      return { top: 26, left: 26, width: 48, height: 48 };
    case 'middle-right':
      return { top: 34, left: 58, width: 34, height: 34 };
    case 'bottom-left':
      return { top: 64, left: 8, width: 32, height: 28 };
    case 'bottom-center':
      return { top: 64, left: 34, width: 32, height: 28 };
    case 'bottom-right':
      return { top: 64, left: 60, width: 32, height: 28 };
    case 'top-banner':
      return { top: 6, left: 10, width: 80, height: 18 };
    case 'bottom-banner':
      return { top: 76, left: 10, width: 80, height: 18 };
  }
}

export function lookPresetToSpec(preset: AbstractLookPreset): AbstractLookSpec {
  return {
    presetId: preset.id,
    name: preset.name,
    branch: preset.branch,
    aesthetics: preset.aesthetics,
    lighting: preset.lighting,
    medium: preset.medium,
    signature: preset.signature,
  };
}

function inferLookFromDraft(
  draft: IdeogramFormDraft,
  preferredPresetId?: string,
): AbstractLookSpec {
  const cap = draft.caption;
  const signature = cap.styleBranch === 'photo' ? cap.photo : cap.artStyle;

  const preferred = findLookPresetById(preferredPresetId);
  if (
    preferred &&
    preferred.branch === cap.styleBranch &&
    preferred.medium.trim().toLowerCase() === cap.medium.trim().toLowerCase()
  ) {
    return {
      presetId: preferred.id,
      name: preferred.name,
      branch: cap.styleBranch,
      aesthetics: cap.aesthetics,
      lighting: cap.lighting,
      medium: cap.medium,
      signature,
    };
  }

  const matched = ABSTRACT_LOOK_PRESETS.find(
    (p) =>
      p.branch === cap.styleBranch &&
      (p.medium.trim().toLowerCase() === cap.medium.trim().toLowerCase() ||
        (signature.trim() && p.signature.trim().toLowerCase() === signature.trim().toLowerCase())),
  );
  if (matched) {
    return {
      presetId: matched.id,
      name: matched.name,
      branch: cap.styleBranch,
      aesthetics: cap.aesthetics,
      lighting: cap.lighting,
      medium: cap.medium,
      signature,
    };
  }

  const fallbackName =
    cap.medium.trim() ||
    signature.trim().split(',')[0]?.trim() ||
    (cap.styleBranch === 'photo' ? 'Custom Photography' : 'Custom Art Direction');

  return {
    presetId: 'custom',
    name: fallbackName.length > 28 ? `${fallbackName.slice(0, 27)}…` : fallbackName,
    branch: cap.styleBranch,
    aesthetics: cap.aesthetics,
    lighting: cap.lighting,
    medium: cap.medium,
    signature,
  };
}

export function elementDraftToAbstractIdea(
  el: ElementFormDraft,
  muted = false,
  index = 0,
): AbstractIdeaRegion {
  const kind = el.type === 'text' ? 'copy' : 'subject';
  const label = summarizeElementLabel(el, index);
  return {
    id: el.id,
    kind,
    label,
    description: el.desc,
    copyText: el.text,
    placed: el.bboxEnabled,
    bounds: bboxStringsToBounds(el),
    colors: [...el.colorPalette],
    ...(el.typography ? { typography: el.typography } : {}),
    muted,
    ...(el.sourcePaletteItemId ? { sourceElementId: el.sourcePaletteItemId } : {}),
  };
}

export function abstractIdeaToElementDraft(idea: AbstractIdeaRegion): ElementFormDraft {
  const bbox = boundsToBBoxStrings(idea.bounds);
  return {
    id: idea.id,
    type: idea.kind === 'copy' ? 'text' : 'obj',
    bboxEnabled: idea.placed,
    yMin: bbox.yMin,
    xMin: bbox.xMin,
    yMax: bbox.yMax,
    xMax: bbox.xMax,
    text: idea.kind === 'copy' ? idea.copyText : '',
    desc:
      idea.description.trim() ||
      (idea.kind === 'copy' ? `Crisp legible lettering reading "${idea.copyText}"` : idea.label),
    colorPalette: [...idea.colors],
    ...(idea.typography ? { typography: idea.typography } : {}),
    ...(idea.sourceElementId ? { sourcePaletteItemId: idea.sourceElementId } : {}),
  };
}

export function draftToAbstractScene(
  draft: IdeogramFormDraft,
  meta?: AbstractFrameMeta,
): AbstractScene {
  const activeIdeas = draft.caption.elements.map((el) => elementDraftToAbstractIdea(el, false));
  const activeIds = new Set(activeIdeas.map((i) => i.id));
  const mutedIdeas = (meta?.mutedIdeas ?? [])
    .filter((m) => !activeIds.has(m.id))
    .map((m) => ({ ...m, muted: true }));

  const width = Number.parseInt(draft.generation.width, 10) || 1024;
  const height = Number.parseInt(draft.generation.height, 10) || 1024;
  const format = draft.generation.aspectPreset || '1:1';
  const seed = draft.generation.seed.trim();

  return {
    concept: draft.caption.highLevelDescription,
    look: inferLookFromDraft(draft, meta?.lookPresetId),
    backdrop: draft.caption.background,
    palette: [...draft.caption.colorPalette],
    ideas: [...activeIdeas, ...mutedIdeas],
    format,
    width,
    height,
    craft: stepsToCraft(draft.generation.steps),
    lockVariation: seed.length > 0,
    variationSeed: seed,
  };
}

export function abstractSceneToDraft(
  scene: AbstractScene,
  baseDraft?: IdeogramFormDraft,
): {
  readonly draft: IdeogramFormDraft;
  readonly mutedIdeas: readonly AbstractIdeaRegion[];
  readonly lookPresetId: string;
} {
  const base = baseDraft ?? IDEOGRAM_STARTER_PRESETS[0]!.createDraft();
  const activeElements = scene.ideas
    .filter((idea) => !idea.muted)
    .map((idea) => abstractIdeaToElementDraft(idea));
  const mutedIdeas = scene.ideas
    .filter((idea) => idea.muted)
    .map((idea) => ({ ...idea, muted: true }));

  const presetDim =
    scene.format !== 'custom'
      ? ASPECT_RATIO_PRESETS.find((p) => p.preset === scene.format)
      : undefined;
  const width = presetDim ? presetDim.width : Math.max(256, Math.round(scene.width / 64) * 64);
  const height = presetDim ? presetDim.height : Math.max(256, Math.round(scene.height / 64) * 64);

  const isPhoto = scene.look.branch === 'photo';
  const draft: IdeogramFormDraft = {
    ...base,
    operation: 'generate',
    generation: {
      ...base.generation,
      aspectPreset: scene.format,
      width: String(width),
      height: String(height),
      steps: String(craftToSteps(scene.craft)),
      seed: scene.lockVariation
        ? scene.variationSeed.trim() || String(Math.floor(Math.random() * 1_000_000))
        : '',
      magicPrompt: false,
    },
    caption: {
      ...base.caption,
      highLevelDescription: scene.concept,
      styleBranch: scene.look.branch,
      aesthetics: scene.look.aesthetics,
      lighting: scene.look.lighting,
      medium: scene.look.medium,
      // Enforce strict photo xor art_style mutual exclusion
      photo: isPhoto ? scene.look.signature : '',
      artStyle: isPhoto ? '' : scene.look.signature,
      colorPalette: [...scene.palette],
      background: scene.backdrop,
      elements: activeElements,
    },
  };

  return {
    draft,
    mutedIdeas,
    lookPresetId: scene.look.presetId,
  };
}

/**
 * Computes plain-language, delta-only differences between two `AbstractScene`s for the
 * Compare Loupe in `/boards-pro`. Identical traits are omitted.
 */
export function diffAbstractScenes(
  baseline: AbstractScene,
  candidate: AbstractScene,
): readonly AbstractSceneDiffItem[] {
  const diffs: AbstractSceneDiffItem[] = [];

  if (
    baseline.look.name !== candidate.look.name ||
    baseline.look.lighting !== candidate.look.lighting
  ) {
    const detail =
      baseline.look.name !== candidate.look.name
        ? candidate.look.name
        : `${candidate.look.name} · lighting shifted`;
    diffs.push({ dimension: 'look', label: 'Look', summary: detail });
  }

  const basePal = baseline.palette.map((c) => c.toUpperCase()).join(',');
  const candPal = candidate.palette.map((c) => c.toUpperCase()).join(',');
  if (basePal !== candPal) {
    diffs.push({
      dimension: 'palette',
      label: 'Palette',
      summary:
        candidate.palette.length > 0
          ? `${candidate.palette.length} swatches (${candidate.palette.slice(0, 3).join(' ')})`
          : 'Cleared palette',
    });
  }

  if (baseline.backdrop.trim() !== candidate.backdrop.trim()) {
    const trimmed = candidate.backdrop.trim();
    diffs.push({
      dimension: 'backdrop',
      label: 'Backdrop',
      summary: trimmed ? (trimmed.length > 44 ? `${trimmed.slice(0, 43)}…` : trimmed) : 'Cleared',
    });
  }

  if (baseline.format !== candidate.format) {
    diffs.push({ dimension: 'format', label: 'Format', summary: candidate.format });
  }

  if (baseline.craft !== candidate.craft) {
    const craftLabel =
      candidate.craft === 'draft'
        ? 'Draft'
        : candidate.craft === 'high'
          ? 'High Craft'
          : 'Balanced';
    diffs.push({ dimension: 'craft', label: 'Craft', summary: craftLabel });
  }

  if (baseline.concept.trim() !== candidate.concept.trim()) {
    diffs.push({ dimension: 'concept', label: 'Concept', summary: 'Updated scene brief' });
  }

  const baseByLabel = new Map(baseline.ideas.map((i) => [i.label.toLowerCase(), i]));
  const candByLabel = new Map(candidate.ideas.map((i) => [i.label.toLowerCase(), i]));
  const ideaChanges: string[] = [];

  for (const [key, idea] of candByLabel) {
    const prev = baseByLabel.get(key);
    if (!prev) {
      ideaChanges.push(`+ ${idea.label}`);
    } else if (prev.muted !== idea.muted) {
      ideaChanges.push(`${idea.muted ? 'Muted' : 'Unmuted'} "${idea.label}"`);
    } else if (
      Math.abs(prev.bounds.left - idea.bounds.left) > 4 ||
      Math.abs(prev.bounds.top - idea.bounds.top) > 4
    ) {
      ideaChanges.push(`Moved "${idea.label}"`);
    }
  }
  for (const [key, prev] of baseByLabel) {
    if (!candByLabel.has(key)) {
      ideaChanges.push(`− ${prev.label}`);
    }
  }
  if (ideaChanges.length > 0) {
    diffs.push({
      dimension: 'ideas',
      label: 'Ideas',
      summary:
        ideaChanges.slice(0, 3).join(' · ') +
        (ideaChanges.length > 3 ? ` (+${ideaChanges.length - 3})` : ''),
    });
  }

  return diffs;
}

export interface VariationMatrixPlanItem {
  readonly title: string;
  readonly draft: IdeogramFormDraft;
  readonly abstractMeta: AbstractFrameMeta;
  readonly row: number;
  readonly col: number;
}

export interface VariationMatrixAxes {
  readonly lookIds?: readonly string[];
  readonly palettes?: readonly { readonly name: string; readonly colors: readonly string[] }[];
  readonly formats?: readonly Exclude<AspectRatioPreset, 'custom'>[];
}

/**
 * Generates a structured 1D or 2D grid of variation frames from a base frame.
 * Caps output at 9 frames so batch tabletop placement stays crisp and manageable.
 */
export function planVariationMatrix(
  baseTitle: string,
  baseDraft: IdeogramFormDraft,
  baseMeta: AbstractFrameMeta | undefined,
  axes: VariationMatrixAxes,
  matrixGroupId: string,
): readonly VariationMatrixPlanItem[] {
  const baseScene = draftToAbstractScene(baseDraft, baseMeta);
  const looks = (axes.lookIds ?? [])
    .map((id) => findLookPresetById(id))
    .filter((p): p is AbstractLookPreset => Boolean(p));
  const palettes = axes.palettes ?? [];
  const formats = axes.formats ?? [];

  const rows: {
    readonly label: string;
    readonly apply: (scene: AbstractScene) => AbstractScene;
  }[] =
    looks.length > 0
      ? looks.map((preset) => ({
          label: preset.name,
          apply: (s) => ({ ...s, look: lookPresetToSpec(preset) }),
        }))
      : [{ label: '', apply: (s) => s }];

  const cols: {
    readonly label: string;
    readonly apply: (scene: AbstractScene) => AbstractScene;
  }[] =
    palettes.length > 0
      ? palettes.map((pal) => ({
          label: pal.name,
          apply: (s) => ({ ...s, palette: [...pal.colors] }),
        }))
      : formats.length > 0
        ? formats.map((fmt) => ({
            label: fmt,
            apply: (s) => ({ ...s, format: fmt }),
          }))
        : [{ label: '', apply: (s) => s }];

  const items: VariationMatrixPlanItem[] = [];
  for (let r = 0; r < rows.length; r += 1) {
    const rowOp = rows[r];
    if (!rowOp) continue;
    for (let c = 0; c < cols.length; c += 1) {
      if (items.length >= 9) break;
      const colOp = cols[c];
      if (!colOp) continue;
      const nextScene = colOp.apply(rowOp.apply(baseScene));
      const compiled = abstractSceneToDraft(nextScene, baseDraft);
      const suffix = [rowOp.label, colOp.label].filter(Boolean).join(' · ');
      items.push({
        title: suffix ? `${baseTitle} — ${suffix}` : `${baseTitle} Variation ${items.length + 1}`,
        draft: compiled.draft,
        abstractMeta: {
          ...baseMeta,
          lookPresetId: compiled.lookPresetId,
          mutedIdeas: compiled.mutedIdeas,
          matrixGroupId,
          remixLabel: suffix || 'Matrix variation',
        },
        row: r,
        col: c,
      });
    }
  }
  return items;
}

/**
 * Cross-pollinates traits from 2+ frames into a new hybrid frame.
 */
export function crossPollinateScenes(params: {
  readonly subjectsSource: {
    readonly title: string;
    readonly scene: AbstractScene;
    readonly draft: IdeogramFormDraft;
  };
  readonly lookSource: { readonly title: string; readonly scene: AbstractScene };
  readonly paletteSource: { readonly title: string; readonly scene: AbstractScene };
  readonly backdropSource: { readonly title: string; readonly scene: AbstractScene };
}): {
  readonly title: string;
  readonly draft: IdeogramFormDraft;
  readonly abstractMeta: AbstractFrameMeta;
} {
  const hybridScene: AbstractScene = {
    ...params.subjectsSource.scene,
    look: params.lookSource.scene.look,
    palette: [...params.paletteSource.scene.palette],
    backdrop: params.backdropSource.scene.backdrop,
    lockVariation: false,
    variationSeed: '',
  };
  const compiled = abstractSceneToDraft(hybridScene, params.subjectsSource.draft);
  const title = `${params.subjectsSource.title} × ${params.lookSource.scene.look.name}`;
  return {
    title,
    draft: compiled.draft,
    abstractMeta: {
      lookPresetId: compiled.lookPresetId,
      mutedIdeas: compiled.mutedIdeas,
      remixLabel: `Subjects: ${params.subjectsSource.title} · Look: ${params.lookSource.title}`,
    },
  };
}

/**
 * Computes shared recipe insights across `★` starred frames on a board (the "Learn" loop).
 */
export function computeBoardInsights(
  artboards: readonly BoardArtboardRecord[],
): readonly BoardRecipeInsight[] {
  const starred = artboards.filter((ab) => ab.abstractMeta?.rating === 'starred');
  if (starred.length === 0) return [];

  const lookCounts = new Map<string, string[]>();
  const paletteCounts = new Map<
    string,
    { readonly colors: readonly string[]; readonly ids: string[] }
  >();
  const backdropCounts = new Map<string, string[]>();
  const ideaCounts = new Map<string, string[]>();

  for (const ab of starred) {
    const scene = draftToAbstractScene(ab.draft, ab.abstractMeta);
    const lookName = scene.look.name;
    lookCounts.set(lookName, [...(lookCounts.get(lookName) ?? []), ab.id]);

    if (scene.palette.length > 0) {
      const palKey = scene.palette.map((c) => c.toUpperCase()).join(',');
      const existing = paletteCounts.get(palKey);
      if (existing) {
        existing.ids.push(ab.id);
      } else {
        paletteCounts.set(palKey, { colors: scene.palette, ids: [ab.id] });
      }
    }

    const bg = scene.backdrop.trim();
    if (bg) {
      const shortBg = bg.length > 48 ? `${bg.slice(0, 47)}…` : bg;
      backdropCounts.set(shortBg, [...(backdropCounts.get(shortBg) ?? []), ab.id]);
    }

    for (const idea of scene.ideas) {
      if (idea.muted) continue;
      ideaCounts.set(idea.label, [...(ideaCounts.get(idea.label) ?? []), ab.id]);
    }
  }

  const insights: BoardRecipeInsight[] = [];

  for (const [label, ids] of lookCounts) {
    insights.push({
      kind: 'look',
      label,
      count: ids.length,
      totalStarred: starred.length,
      matchingArtboardIds: ids,
    });
  }
  for (const { colors, ids } of paletteCounts.values()) {
    insights.push({
      kind: 'palette',
      label: colors.slice(0, 3).join(' · '),
      count: ids.length,
      totalStarred: starred.length,
      matchingArtboardIds: ids,
      previewColors: colors,
    });
  }
  for (const [label, ids] of backdropCounts) {
    if (ids.length >= 2 || starred.length === 1) {
      insights.push({
        kind: 'backdrop',
        label,
        count: ids.length,
        totalStarred: starred.length,
        matchingArtboardIds: ids,
      });
    }
  }
  for (const [label, ids] of ideaCounts) {
    if (ids.length >= 2) {
      insights.push({
        kind: 'idea',
        label,
        count: ids.length,
        totalStarred: starred.length,
        matchingArtboardIds: ids,
      });
    }
  }

  return insights.sort((a, b) => b.count - a.count).slice(0, 8);
}
