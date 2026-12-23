/**
 * Pure, SSR-safe helper that swaps the palettes in a model's caption for measured ones.
 *
 * Vision models are poor at reporting exact hex colors, but a regeneration-grade caption needs them.
 * Harvest therefore measures color from pixels (Stage 0 for the whole frame, center-weighted OKLab
 * crops for each predicted box) and writes it into the final caption. The model's own palette is
 * returned separately as a diagnostic.
 */

import type { HarvestObservation } from '../schema/harvest-types.js';
import type { IdeogramElement, IdeogramStyleDescription } from '../schema/ideogram-types.js';

const GLOBAL_PALETTE_MAX = 16;
const ELEMENT_PALETTE_MAX = 5;

export interface MeasuredColor {
  /** Stage 0 global palette (`#RRGGBB`). */
  readonly globalPalette: readonly string[];
  /** Crop palette keyed by caption element index. */
  readonly elementPalettes: ReadonlyMap<number, readonly string[]>;
}

export interface MeasuredColorInjection {
  readonly observation: HarvestObservation;
  /** The model's own global palette before it was replaced (empty when it emitted none). */
  readonly vlmPalette: readonly string[];
}

/** Caption element indices that carry a 4-number bbox, with those boxes, in caption order. */
export function listBoxedElements(observation: HarvestObservation): readonly {
  readonly elementIndex: number;
  readonly bbox: readonly [number, number, number, number];
}[] {
  const payload = observation.captionPayload;
  if (observation.outputKind !== 't2i-caption' || !payload || 'instruction_caption' in payload) {
    return [];
  }
  const elements: readonly IdeogramElement[] = payload.compositional_deconstruction?.elements ?? [];
  const out: { elementIndex: number; bbox: readonly [number, number, number, number] }[] = [];
  for (const [elementIndex, el] of elements.entries()) {
    if (el.bbox && el.bbox.length === 4) out.push({ elementIndex, bbox: el.bbox });
  }
  return out;
}

function uppercaseHex(colors: readonly string[], max: number): readonly string[] {
  return colors.slice(0, max).map((c) => c.toUpperCase());
}

export function injectMeasuredColor(
  observation: HarvestObservation,
  measured: MeasuredColor,
): MeasuredColorInjection {
  const payload = observation.captionPayload;
  if (observation.outputKind !== 't2i-caption' || !payload || 'instruction_caption' in payload) {
    return { observation, vlmPalette: [] };
  }
  const vlmPalette = payload.style_description?.color_palette ?? [];
  const globalPalette = uppercaseHex(measured.globalPalette, GLOBAL_PALETTE_MAX);

  const style: IdeogramStyleDescription | undefined = payload.style_description
    ? {
        ...payload.style_description,
        ...(globalPalette.length > 0 ? { color_palette: globalPalette } : {}),
      }
    : globalPalette.length > 0
      ? { color_palette: globalPalette }
      : undefined;

  const elements = (payload.compositional_deconstruction?.elements ?? []).map(
    (el, elementIndex): IdeogramElement => {
      const measuredPalette = measured.elementPalettes.get(elementIndex);
      if (!measuredPalette || measuredPalette.length === 0) {
        // Never leave a guessed palette in place when a box exists: drop it.
        if (el.bbox) {
          const { color_palette: _dropped, ...rest } = el;
          return rest as IdeogramElement;
        }
        return el;
      }
      return { ...el, color_palette: uppercaseHex(measuredPalette, ELEMENT_PALETTE_MAX) };
    },
  );

  return {
    observation: {
      ...observation,
      captionPayload: {
        ...payload,
        ...(style ? { style_description: style } : {}),
        compositional_deconstruction: {
          ...payload.compositional_deconstruction,
          elements,
        },
      },
    },
    vlmPalette,
  };
}
