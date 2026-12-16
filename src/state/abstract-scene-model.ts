/**
 * Creative domain model for Canvas Pro (`/canvas-pro`) and Boards Pro (`/boards-pro`).
 *
 * Abstracts away Ideogram 4.6 Dev API structure (`high_level_description`, `photo` xor
 * `art_style`, `compositional_deconstruction`, integer 0–1000 `[y_min, x_min, y_max, x_max]`,
 * steps/token budgets) into five composable, human-first creative primitives:
 *
 *   1. Concept (short creative brief)
 *   2. Ideas (placed Subjects & Copy blocks with non-destructive Mute toggles)
 *   3. Look (unified visual style lens + lighting/mood modifiers)
 *   4. Backdrop (swappable environment)
 *   5. Palette (hex color strip)
 */
import type {
  AspectRatioPreset,
  ElementTypographyStyle,
  StyleBranch,
} from '../schema/ideogram-types.js';

export type AbstractIdeaKind = 'subject' | 'copy';

export type AbstractCraftLevel = 'draft' | 'balanced' | 'high';

export type AbstractFrameRating = 'starred' | 'archived' | null;

/** Normalized 0..100 percentage coordinates relative to the image frame. */
export interface AbstractRegionBounds {
  /** Top edge percentage (0..100). */
  readonly top: number;
  /** Left edge percentage (0..100). */
  readonly left: number;
  /** Width percentage (2..100). */
  readonly width: number;
  /** Height percentage (2..100). */
  readonly height: number;
}

export type CompositionZoneId =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'middle-left'
  | 'center'
  | 'middle-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'
  | 'top-banner'
  | 'bottom-banner';

export interface AbstractIdeaRegion {
  readonly id: string;
  readonly kind: AbstractIdeaKind;
  /** Short human label derived from the description or copy text. */
  readonly label: string;
  /** Visual description of the subject or typographic treatment notes. */
  readonly description: string;
  /** Exact rendered copy when `kind === 'copy'`. */
  readonly copyText: string;
  /** Whether this idea is spatially placed on the frame. */
  readonly placed: boolean;
  /** Percentage bounds (0..100) on the frame. */
  readonly bounds: AbstractRegionBounds;
  /** Optional per-idea color accents. */
  readonly colors: readonly string[];
  /** Visual typography controls for `kind === 'copy'`. */
  readonly typography?: ElementTypographyStyle;
  /** When true, the idea remains visible as a ghost on stage hover but is omitted from renders. */
  readonly muted: boolean;
  /** Optional link back to a Shared Asset Palette item in `/elements`. */
  readonly sourceElementId?: string;
}

export interface AbstractLookSpec {
  /** Matched preset ID from `ABSTRACT_LOOK_PRESETS`, or `'custom'`. */
  readonly presetId: string;
  /** Human-readable Look name (e.g. "35mm Documentary", "Risograph Print", or "Custom Look"). */
  readonly name: string;
  /** Underlying Ideogram branch kept completely hidden in Pro UI. */
  readonly branch: StyleBranch;
  /** Primary visual aesthetic & finish notes. */
  readonly aesthetics: string;
  /** Lighting direction / mood. */
  readonly lighting: string;
  /** Medium / camera / art technique descriptor. */
  readonly medium: string;
  /** Specific photo treatment or art style descriptor (mapped to `photo` or `art_style`). */
  readonly signature: string;
}

export interface AbstractScene {
  readonly concept: string;
  readonly look: AbstractLookSpec;
  readonly backdrop: string;
  readonly palette: readonly string[];
  readonly ideas: readonly AbstractIdeaRegion[];
  readonly format: Exclude<AspectRatioPreset, 'custom'> | 'custom';
  readonly width: number;
  readonly height: number;
  readonly craft: AbstractCraftLevel;
  readonly lockVariation: boolean;
  readonly variationSeed: string;
}

/**
 * Authoring-only Pro metadata attached to `BoardArtboardRecord` or `ActiveCanvasSessionRecord`.
 * Persisted in IndexedDB for rich Canvas Pro / Boards Pro UX; never emitted into Ideogram JSON.
 */
export interface AbstractFrameMeta {
  readonly rating?: AbstractFrameRating;
  readonly sectionId?: string | null;
  readonly lookPresetId?: string;
  readonly matrixGroupId?: string | null;
  readonly remixLabel?: string | null;
  /** Ideas currently muted on stage so they can be restored without losing their text/bounds. */
  readonly mutedIdeas?: readonly AbstractIdeaRegion[];
}

export interface TabletopSectionRecord {
  readonly id: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly tone?: 'neutral' | 'accent' | 'warm' | 'cool';
}

export interface AbstractLookPreset {
  readonly id: string;
  readonly name: string;
  readonly category: 'photography' | 'art';
  readonly tagline: string;
  readonly swatches: readonly [string, string, string];
  readonly branch: StyleBranch;
  readonly aesthetics: string;
  readonly lighting: string;
  readonly medium: string;
  readonly signature: string;
}

export interface AbstractSceneDiffItem {
  readonly dimension: 'concept' | 'look' | 'backdrop' | 'palette' | 'format' | 'craft' | 'ideas';
  readonly label: string;
  readonly summary: string;
}

export interface BoardRecipeInsight {
  readonly kind: 'look' | 'palette' | 'backdrop' | 'idea';
  readonly label: string;
  readonly count: number;
  readonly totalStarred: number;
  readonly matchingArtboardIds: readonly string[];
  readonly previewColors?: readonly string[];
}
