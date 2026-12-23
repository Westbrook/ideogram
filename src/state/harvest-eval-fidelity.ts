/**
 * Pure, SSR-safe caption-fidelity and identity-agreement units for the Harvest single-image rubric.
 *
 * Fidelity asks: does the caption a model produced state the presentation details a regeneration
 * needs (the ground-truth `mustMention` attributes)? Identity asks: does the model's identity
 * phrase for a matched element describe the same subject as the ground-truth `visualDescriptor`?
 *
 * Both are judged in two tiers so most checks cost nothing and System 1 (`d1-omni:2b`) only sees the
 * hard cases: a lexical shortcut accepts attributes whose content words all appear in the text, and
 * everything else becomes a text-only System 1 pair. With no verdicts available the result is the
 * lexical (provisional) score, which never over-credits.
 */
import type {
  HarvestEvalFixtureEntry,
  HarvestObservation,
  SidecarSemanticPairRequest,
} from '../schema/harvest-types.js';
import { buildSidecarPairKey } from './harvest-eval-keys.js';

export type FidelityTextScope = 'element' | 'caption';

export interface HarvestFidelityUnit {
  readonly unitId: string;
  readonly scope: 'box' | 'scene';
  /** Index into the fixture's `groundTruthBoxes` for box-scoped units. */
  readonly gtIndex?: number;
  /** Matched predicted box index (into `predictedBoxes`), when the GT box was matched. */
  readonly predIndex?: number;
  readonly attribute: string;
  /** Predicted text judged against the attribute (trimmed for transport). */
  readonly text: string;
  readonly textScope: FidelityTextScope;
  /** `1`, or `0.5` when the GT box was missed and the whole caption was searched instead. */
  readonly credit: number;
  /** `true` when the lexical shortcut already satisfies the attribute (no System 1 call needed). */
  readonly lexical: boolean;
}

export interface HarvestIdentityUnit {
  readonly unitId: string;
  readonly gtIndex: number;
  readonly predIndex?: number;
  readonly predicted: string;
  readonly groundTruth: string;
  /** Share of ground-truth content words present in the prediction (provisional fallback). */
  readonly lexicalOverlap: number;
}

export interface HarvestFidelityUnitResult extends HarvestFidelityUnit {
  readonly status: 'lexical' | 'system1' | 'missed' | 'unjudged';
  readonly confidence: number | null;
  readonly satisfied: boolean;
}

export interface HarvestIdentityUnitResult extends HarvestIdentityUnit {
  readonly status: 'system1' | 'lexical' | 'missed';
  readonly confidence: number | null;
  readonly agreed: number;
}

/** Minimal verdict shape shared with the sidecar System 1 pass. */
export type FidelityVerdict = {
  readonly equivalent: boolean | null;
  readonly confidence: number | null;
};

const STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'of',
  'in',
  'on',
  'at',
  'to',
  'with',
  'and',
  'his',
  'her',
  'their',
  'its',
  'is',
  'are',
  'by',
  'for',
]);

function stem(token: string): string {
  let out = token;
  if (out.length > 4 && out.endsWith('ing')) out = out.slice(0, -3);
  else if (out.length > 3 && out.endsWith('ed')) out = out.slice(0, -2);
  else if (out.length > 3 && out.endsWith('es')) out = out.slice(0, -2);
  else if (out.length > 3 && out.endsWith('s')) out = out.slice(0, -1);
  if (out.length > 3 && out[out.length - 1] === out[out.length - 2]) out = out.slice(0, -1);
  return out;
}

export function contentTokens(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0 && !STOPWORDS.has(t))
    .map(stem);
}

/** Share (0..1) of the attribute's content words that appear in `text`. */
export function lexicalOverlap(text: string, attribute: string): number {
  const need = contentTokens(attribute);
  if (need.length === 0) return 1;
  const have = new Set(contentTokens(text));
  let hit = 0;
  for (const token of need) if (have.has(token)) hit += 1;
  return hit / need.length;
}

function trimForTransport(text: string, max = 700): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function styleText(
  style: { readonly photo?: string; readonly art_style?: string } | undefined,
): string | undefined {
  if (!style) return undefined;
  if ('photo' in style && typeof style.photo === 'string') return style.photo;
  if ('art_style' in style && typeof style.art_style === 'string') return style.art_style;
  return undefined;
}

/** Everything the caption says about one element plus the sidecar presentation fields. */
export function elementEvidenceText(
  observation: HarvestObservation,
  elementIndex: number,
  desc: string,
): string {
  const side = observation.sidecar.elements.find((e) => e.elementIndex === elementIndex);
  const parts = [
    desc,
    side?.identity,
    side?.pose,
    side?.expression,
    side?.gaze,
    side?.action,
    side?.relation,
  ].filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  return parts.join('; ');
}

/** Whole-caption text: scene description, style, background and every element description. */
export function captionEvidenceText(observation: HarvestObservation): string {
  const payload = observation.captionPayload;
  if (!payload || 'instruction_caption' in payload) return '';
  const style = payload.style_description;
  const elements = payload.compositional_deconstruction?.elements ?? [];
  return [
    payload.high_level_description,
    styleText(style),
    payload.compositional_deconstruction?.background,
    ...elements.map((el) => el.desc),
    ...observation.sidecar.elements.flatMap((e) => [e.pose, e.expression, e.gaze, e.action]),
  ]
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .join('; ');
}

/** Scene-level evidence: the sentences that describe the whole frame rather than one element. */
export function sceneEvidenceText(observation: HarvestObservation): string {
  const payload = observation.captionPayload;
  if (!payload || 'instruction_caption' in payload) return '';
  const style = payload.style_description;
  return [
    payload.high_level_description,
    styleText(style),
    payload.compositional_deconstruction?.background,
    observation.sidecar.composition,
    observation.sidecar.timeOfDay,
  ]
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .join('; ');
}

export interface BuildFidelityInput {
  readonly observation: HarvestObservation;
  readonly fixture: HarvestEvalFixtureEntry;
  /** Matched `(predIndex, gtIndex)` pairs from bbox matching. */
  readonly matches: readonly { readonly predIndex: number; readonly gtIndex: number }[];
  /** Caption element index for each predicted box (boxes without bbox are skipped upstream). */
  readonly elementIndexByPredBox: readonly number[];
  readonly predictedDescs: readonly string[];
}

export function buildFidelityUnits(input: BuildFidelityInput): readonly HarvestFidelityUnit[] {
  const { observation, fixture, matches, elementIndexByPredBox, predictedDescs } = input;
  const units: HarvestFidelityUnit[] = [];
  const matchByGt = new Map(matches.map((m) => [m.gtIndex, m.predIndex]));
  const caption = captionEvidenceText(observation);

  fixture.groundTruthBoxes.forEach((box, gtIndex) => {
    const attrs = box.mustMention ?? [];
    if (attrs.length === 0) return;
    const predIndex = matchByGt.get(gtIndex);
    const hasMatch = predIndex !== undefined;
    const rawText = hasMatch
      ? elementEvidenceText(
          observation,
          elementIndexByPredBox[predIndex] ?? predIndex,
          predictedDescs[predIndex] ?? '',
        )
      : caption;
    const text = trimForTransport(rawText);
    attrs.forEach((attribute, i) => {
      units.push({
        unitId: `box:${gtIndex}:${i}`,
        scope: 'box',
        gtIndex,
        ...(hasMatch ? { predIndex } : {}),
        attribute,
        text,
        textScope: hasMatch ? 'element' : 'caption',
        credit: hasMatch ? 1 : 0.5,
        lexical: lexicalOverlap(rawText, attribute) >= 1,
      });
    });
  });

  const sceneAttrs = fixture.sceneMustMention ?? [];
  if (sceneAttrs.length > 0) {
    const rawText = sceneEvidenceText(observation);
    const text = trimForTransport(rawText);
    sceneAttrs.forEach((attribute, i) => {
      units.push({
        unitId: `scene:${i}`,
        scope: 'scene',
        attribute,
        text,
        textScope: 'caption',
        credit: 1,
        lexical: lexicalOverlap(rawText, attribute) >= 1,
      });
    });
  }
  return units;
}

export function buildIdentityUnits(input: BuildFidelityInput): readonly HarvestIdentityUnit[] {
  const { observation, fixture, matches, elementIndexByPredBox, predictedDescs } = input;
  const units: HarvestIdentityUnit[] = [];
  const matchByGt = new Map(matches.map((m) => [m.gtIndex, m.predIndex]));
  fixture.groundTruthBoxes.forEach((box, gtIndex) => {
    const groundTruth = box.visualDescriptor?.trim();
    if (!groundTruth || box.required === false) return;
    const predIndex = matchByGt.get(gtIndex);
    if (predIndex === undefined) {
      units.push({
        unitId: `identity:${gtIndex}`,
        gtIndex,
        predicted: '',
        groundTruth,
        lexicalOverlap: 0,
      });
      return;
    }
    const side = observation.sidecar.elements.find(
      (e) => e.elementIndex === (elementIndexByPredBox[predIndex] ?? predIndex),
    );
    const predicted = trimForTransport(side?.identity?.trim() || predictedDescs[predIndex] || '');
    units.push({
      unitId: `identity:${gtIndex}`,
      gtIndex,
      predIndex,
      predicted,
      groundTruth,
      lexicalOverlap: lexicalOverlap(predicted, groundTruth),
    });
  });
  return units;
}

/** System 1 pairs for the units that the lexical shortcut did not already satisfy. */
export function collectFidelityPairs(
  fidelity: readonly HarvestFidelityUnit[],
  identity: readonly HarvestIdentityUnit[],
): readonly SidecarSemanticPairRequest[] {
  const out = new Map<string, SidecarSemanticPairRequest>();
  for (const unit of fidelity) {
    if (unit.lexical || unit.text.trim().length === 0) continue;
    const pairId = buildSidecarPairKey('attribute', unit.text, unit.attribute);
    out.set(pairId, {
      pairId,
      field: 'attribute',
      predicted: unit.text,
      groundTruth: unit.attribute,
    });
  }
  for (const unit of identity) {
    if (unit.predicted.trim().length === 0) continue;
    const pairId = buildSidecarPairKey('identity', unit.predicted, unit.groundTruth);
    out.set(pairId, {
      pairId,
      field: 'identity',
      predicted: unit.predicted,
      groundTruth: unit.groundTruth,
    });
  }
  return [...out.values()];
}

export function resolveFidelity(
  units: readonly HarvestFidelityUnit[],
  verdicts: ReadonlyMap<string, FidelityVerdict>,
): { readonly results: readonly HarvestFidelityUnitResult[]; readonly score: number | null } {
  if (units.length === 0) return { results: [], score: null };
  let earned = 0;
  const results = units.map((unit): HarvestFidelityUnitResult => {
    if (unit.lexical) {
      earned += unit.credit;
      return { ...unit, status: 'lexical', confidence: null, satisfied: true };
    }
    if (unit.text.trim().length === 0) {
      return { ...unit, status: 'missed', confidence: null, satisfied: false };
    }
    const verdict = verdicts.get(buildSidecarPairKey('attribute', unit.text, unit.attribute));
    if (!verdict || verdict.equivalent === null) {
      return { ...unit, status: 'unjudged', confidence: null, satisfied: false };
    }
    if (verdict.equivalent) earned += unit.credit;
    return {
      ...unit,
      status: 'system1',
      confidence: verdict.confidence,
      satisfied: verdict.equivalent,
    };
  });
  return { results, score: earned / units.length };
}

export function resolveIdentity(
  units: readonly HarvestIdentityUnit[],
  verdicts: ReadonlyMap<string, FidelityVerdict>,
): { readonly results: readonly HarvestIdentityUnitResult[]; readonly score: number | null } {
  if (units.length === 0) return { results: [], score: null };
  let earned = 0;
  const results = units.map((unit): HarvestIdentityUnitResult => {
    if (unit.predicted.trim().length === 0) {
      return { ...unit, status: 'missed', confidence: null, agreed: 0 };
    }
    const verdict = verdicts.get(buildSidecarPairKey('identity', unit.predicted, unit.groundTruth));
    if (verdict && verdict.equivalent !== null) {
      const agreed = verdict.equivalent ? 1 : 0;
      earned += agreed;
      return { ...unit, status: 'system1', confidence: verdict.confidence, agreed };
    }
    // Provisional: half credit only for a clear lexical majority, never full credit.
    const agreed = unit.lexicalOverlap >= 0.5 ? 0.5 : 0;
    earned += agreed;
    return { ...unit, status: 'lexical', confidence: null, agreed };
  });
  return { results, score: earned / units.length };
}
