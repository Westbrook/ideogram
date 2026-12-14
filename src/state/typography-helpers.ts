import type {
  ElementFormDraft,
  ElementTypographyStyle,
  IdeogramBBox,
  TypographyAlign,
  TypographyFontFamily,
  TypographyLetterSpacing,
  TypographyTreatment,
  TypographyVerticalAlign,
} from '../schema/ideogram-types.js';
import { DEFAULT_ELEMENT_TYPOGRAPHY } from '../schema/ideogram-types.js';
import { normalizeHexColor } from '../schema/ideogram-validator.js';
import { parseElementBBox } from './prompt-coherency.js';

export interface TypographyOptionMeta<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly promptPhrase: string;
}

export interface TypographyFontOption extends TypographyOptionMeta<TypographyFontFamily> {
  readonly cssStack: string;
}

export const TYPOGRAPHY_FONT_OPTIONS: readonly TypographyFontOption[] = Object.freeze([
  {
    id: 'sans-geometric',
    label: 'Geometric Sans',
    promptPhrase: 'clean geometric sans-serif lettering',
    cssStack: '"Avenir Next", "Futura", "Inter", system-ui, sans-serif',
  },
  {
    id: 'sans-grotesque',
    label: 'Grotesque Sans',
    promptPhrase: 'crisp Swiss grotesque sans-serif typography',
    cssStack: '"Helvetica Neue", "Inter", Arial, sans-serif',
  },
  {
    id: 'serif-editorial',
    label: 'Editorial Serif',
    promptPhrase: 'high-contrast editorial serif lettering',
    cssStack: '"Georgia", "Iowan Old Style", "Times New Roman", serif',
  },
  {
    id: 'serif-slab',
    label: 'Slab Serif',
    promptPhrase: 'sturdy vintage slab-serif display lettering',
    cssStack: '"Rockwell", "Roboto Slab", "Courier Prime", Georgia, serif',
  },
  {
    id: 'display-condensed',
    label: 'Condensed Display',
    promptPhrase: 'tall condensed poster display typography',
    cssStack: '"Impact", "Arial Narrow", "Oswald", sans-serif',
  },
  {
    id: 'script-handwritten',
    label: 'Handwritten Script',
    promptPhrase: 'expressive brush-lettered handwritten script',
    cssStack: '"Brush Script MT", "Snell Roundhand", "Segoe Script", cursive',
  },
  {
    id: 'monospace',
    label: 'Technical Mono',
    promptPhrase: 'precision technical monospace typography',
    cssStack: 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace',
  },
  {
    id: 'neon-tube',
    label: 'Neon Glass Tube',
    promptPhrase: 'bent glowing glass neon tube sign lettering',
    cssStack: '"Avenir Next", "Trebuchet MS", system-ui, sans-serif',
  },
]);

export const TYPOGRAPHY_TREATMENT_OPTIONS: readonly TypographyOptionMeta<TypographyTreatment>[] =
  Object.freeze([
    {
      id: 'clean-flat',
      label: 'Clean Flat',
      promptPhrase: 'sharp crisp matte ink edges',
    },
    {
      id: 'letterpress-ink',
      label: 'Letterpress Ink',
      promptPhrase: 'subtle debossed letterpress ink impression with fine paper texture',
    },
    {
      id: 'embossed-foil',
      label: 'Embossed Foil',
      promptPhrase: 'raised metallic embossed foil finish catching soft directional specular sheen',
    },
    {
      id: 'neon-glow',
      label: 'Neon Glow',
      promptPhrase: 'luminous glowing neon glass tubing with realistic soft colored halation',
    },
    {
      id: 'hand-painted',
      label: 'Hand-Painted',
      promptPhrase: 'hand-painted sign-painter brushstrokes with slight organic pigment texture',
    },
    {
      id: 'outlined-shadow',
      label: 'Outlined & Shadow',
      promptPhrase: 'clean contrasting outline with a subtle dimensional drop shadow',
    },
  ]);

export const TYPOGRAPHY_SPACING_OPTIONS: readonly (TypographyOptionMeta<TypographyLetterSpacing> & {
  readonly cssLetterSpacing: string;
})[] = Object.freeze([
  { id: 'tight', label: 'Tight', promptPhrase: 'tightly kerned', cssLetterSpacing: '-0.03em' },
  { id: 'normal', label: 'Normal', promptPhrase: 'balanced tracking', cssLetterSpacing: '0.02em' },
  {
    id: 'wide',
    label: 'Wide',
    promptPhrase: 'generously tracked wide letter-spacing',
    cssLetterSpacing: '0.11em',
  },
  {
    id: 'ultra-wide',
    label: 'Ultra',
    promptPhrase: 'expansive wide-tracked editorial letter-spacing',
    cssLetterSpacing: '0.2em',
  },
]);

export function clampTypographyFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_ELEMENT_TYPOGRAPHY.fontSize;
  return Math.max(16, Math.min(180, Math.round(size)));
}

/**
 * Resolves an element's authoring typography settings, inferring sensible defaults from
 * its current description, verbatim text, and bounding box when not yet explicitly set.
 */
export function resolveElementTypography(el: ElementFormDraft): ElementTypographyStyle {
  if (el.typography) {
    return {
      ...DEFAULT_ELEMENT_TYPOGRAPHY,
      ...el.typography,
      fontSize: clampTypographyFontSize(el.typography.fontSize),
    };
  }

  const desc = el.desc.toLowerCase();
  let fontFamily: TypographyFontFamily = DEFAULT_ELEMENT_TYPOGRAPHY.fontFamily;
  if (/\bneon\b/.test(desc)) fontFamily = 'neon-tube';
  else if (/\bslab\b/.test(desc)) fontFamily = 'serif-slab';
  else if (/\bserif\b/.test(desc) && !/\bsans[-\s]?serif\b/.test(desc)) {
    fontFamily = 'serif-editorial';
  } else if (/\bcondensed\b|\bposter\b|\btall display\b/.test(desc)) {
    fontFamily = 'display-condensed';
  } else if (/\bscript\b|\bhandwritten\b|\bcalligraph|\bbrush/.test(desc)) {
    fontFamily = 'script-handwritten';
  } else if (/\bmono\b|\bmonospace\b|\btypewriter\b|\bcode\b/.test(desc)) {
    fontFamily = 'monospace';
  } else if (/\bgrotesque\b|\bswiss\b|\bhelvetica\b/.test(desc)) {
    fontFamily = 'sans-grotesque';
  }

  let treatment: TypographyTreatment = DEFAULT_ELEMENT_TYPOGRAPHY.treatment;
  if (/\bneon\b|\bhalation\b|\bglowing\b/.test(desc)) treatment = 'neon-glow';
  else if (/\bfoil\b|\bemboss|\bmetallic\b|\bgold leaf\b/.test(desc)) treatment = 'embossed-foil';
  else if (/\bletterpress\b|\bdeboss|\bscreenprint\b|\brisograph\b/.test(desc)) {
    treatment = 'letterpress-ink';
  } else if (/\bhand[-\s]?paint|\bbrushstroke|\bchalk\b/.test(desc)) treatment = 'hand-painted';
  else if (/\boutline|\bdrop shadow\b|\bextrud/.test(desc)) treatment = 'outlined-shadow';

  let align: TypographyAlign = 'center';
  if (/\bleft[-\s]?align|\bflush left\b/.test(desc)) align = 'left';
  else if (/\bright[-\s]?align|\bflush right\b/.test(desc)) align = 'right';

  let verticalAlign: TypographyVerticalAlign = 'middle';
  const bbox = parseElementBBox(el);
  if (bbox) {
    const centerY = (bbox[0] + bbox[2]) / 2;
    if (centerY < 260) verticalAlign = 'top';
    else if (centerY > 740) verticalAlign = 'bottom';
  }

  let letterSpacing: TypographyLetterSpacing = 'normal';
  if (/\bwide[-\s]?track|\bwide letter|\bspaced out\b/.test(desc)) letterSpacing = 'wide';
  else if (/\btight\b/.test(desc)) letterSpacing = 'tight';

  const trimmedText = el.text.trim();
  const hasLetters = /[a-z]/i.test(trimmedText);
  const uppercase =
    (hasLetters && trimmedText === trimmedText.toUpperCase()) ||
    /\ball[-\s]?caps\b|\buppercase\b/.test(desc);
  const italic = /\bitalic\b|\boblique\b|\bslanted\b/.test(desc);
  const underline = /\bunderlin/.test(desc);
  const bold = !/\bthin\b|\blight weight\b|\bregular weight\b/.test(desc);

  let fontSize = DEFAULT_ELEMENT_TYPOGRAPHY.fontSize;
  if (bbox) {
    const h = Math.max(24, bbox[2] - bbox[0]);
    fontSize = clampTypographyFontSize(Math.round(h * 0.52));
  }

  return Object.freeze({
    fontFamily,
    fontSize,
    bold,
    italic,
    uppercase,
    underline,
    align,
    verticalAlign,
    letterSpacing,
    treatment,
  });
}

/**
 * Computes bbox updates when typography size changes so the canvas bounding box
 * grows/shrinks proportionally around the element's alignment anchor while staying inside 0..1000.
 */
export function computeTypographyBBoxUpdate(
  el: ElementFormDraft,
  prev: ElementTypographyStyle,
  next: ElementTypographyStyle,
): Pick<ElementFormDraft, 'yMin' | 'xMin' | 'yMax' | 'xMax'> | null {
  if (!el.bboxEnabled || prev.fontSize === next.fontSize) return null;
  const bbox = parseElementBBox(el);
  if (!bbox) return null;

  const [y0, x0, y1, x1] = bbox;
  const curH = Math.max(24, y1 - y0);
  const curW = Math.max(48, x1 - x0);
  const ratio = next.fontSize / Math.max(16, prev.fontSize);

  const targetH = Math.max(36, Math.min(600, Math.round(curH * ratio)));
  const estimatedLines = Math.max(1, el.text.split(/\n/).length);
  const charCount = Math.max(4, Math.min(36, el.text.trim().length || 8));
  const minWidthForSize = Math.min(
    940,
    Math.round((charCount / estimatedLines) * next.fontSize * 0.52),
  );
  const targetW = Math.max(
    64,
    Math.min(960, Math.max(Math.round(curW * (0.45 + 0.55 * ratio)), minWidthForSize)),
  );

  let nextY0 = y0;
  if (next.verticalAlign === 'top') {
    nextY0 = y0;
  } else if (next.verticalAlign === 'bottom') {
    nextY0 = y1 - targetH;
  } else {
    nextY0 = Math.round((y0 + y1) / 2 - targetH / 2);
  }
  nextY0 = Math.max(0, Math.min(1000 - targetH, nextY0));
  const nextY1 = Math.min(1000, nextY0 + targetH);

  let nextX0 = x0;
  if (next.align === 'left') {
    nextX0 = x0;
  } else if (next.align === 'right') {
    nextX0 = x1 - targetW;
  } else {
    nextX0 = Math.round((x0 + x1) / 2 - targetW / 2);
  }
  nextX0 = Math.max(0, Math.min(1000 - targetW, nextX0));
  const nextX1 = Math.min(1000, nextX0 + targetW);

  return {
    yMin: String(nextY0),
    xMin: String(nextX0),
    yMax: String(nextY1),
    xMax: String(nextX1),
  };
}

/**
 * Generates live WYSIWYG inline CSS for `.bbox-text-preview` on the canvas artboard,
 * sizing the preview text to fill its bounding box cleanly across both short headlines
 * and multi-line callouts while respecting user font-size adjustments and preventing overflow.
 */
export function buildTypographyPreviewCss(
  el: ElementFormDraft,
  displayHeightPx: number,
  displayWidthPx?: number,
): string {
  const typo = resolveElementTypography(el);
  const fontOpt =
    TYPOGRAPHY_FONT_OPTIONS.find((f) => f.id === typo.fontFamily) ?? TYPOGRAPHY_FONT_OPTIONS[0];
  const spacingOpt =
    TYPOGRAPHY_SPACING_OPTIONS.find((s) => s.id === typo.letterSpacing) ??
    TYPOGRAPHY_SPACING_OPTIONS[1];

  const colorHex = el.colorPalette[0] ? normalizeHexColor(el.colorPalette[0]) : 'currentColor';
  const safeDisplayH = Math.max(200, displayHeightPx);
  const safeDisplayW = Math.max(200, displayWidthPx ?? displayHeightPx);
  const bbox = parseElementBBox(el);

  let scaledPx = Math.max(12, Math.min(96, Math.round((typo.fontSize / 1000) * safeDisplayH)));

  if (bbox) {
    const [y0, x0, y1, x1] = bbox;
    const boxWpx = Math.max(28, ((x1 - x0) / 1000) * safeDisplayW - 8);
    const boxHpx = Math.max(18, ((y1 - y0) / 1000) * safeDisplayH - 6);

    const rawText = (el.text || '').trim();
    const explicitLines = rawText.length > 0 ? rawText.split(/\n+/) : ['TEXT'];
    const totalChars = Math.max(1, rawText.replace(/\s+/g, ' ').length);
    const longestExplicitLine = Math.max(...explicitLines.map((l) => Math.max(1, l.trim().length)));

    let charWidthFactor = 0.56;
    if (typo.fontFamily === 'display-condensed') charWidthFactor = 0.44;
    else if (typo.fontFamily === 'monospace') charWidthFactor = 0.62;
    else if (typo.fontFamily === 'script-handwritten') charWidthFactor = 0.5;
    if (typo.uppercase) charWidthFactor *= 1.08;
    if (typo.letterSpacing === 'wide') charWidthFactor += 0.08;
    else if (typo.letterSpacing === 'ultra-wide') charWidthFactor += 0.16;
    else if (typo.letterSpacing === 'tight') charWidthFactor -= 0.04;

    // Estimate optimal line wrapping inside the bounding box so text fills both height & width
    let bestFillPx = 12;
    const maxCandidateLines = Math.min(
      6,
      Math.max(explicitLines.length, Math.ceil(totalChars / 4)),
    );
    for (let lines = explicitLines.length; lines <= maxCandidateLines; lines += 1) {
      const charsPerLine =
        lines === explicitLines.length
          ? longestExplicitLine
          : Math.max(3, Math.ceil(totalChars / lines) + 1);
      const maxByWidth = boxWpx / Math.max(1, charsPerLine * charWidthFactor);
      const maxByHeight = (boxHpx * 0.92) / (lines * 1.06);
      const candidate = Math.min(maxByWidth, maxByHeight);
      if (candidate > bestFillPx) {
        bestFillPx = candidate;
      }
    }

    // Honor explicit user font-size customization gently relative to the box-fill baseline
    const defaultSizeForBox = clampTypographyFontSize(Math.round(Math.max(24, y1 - y0) * 0.52));
    const userRatio = el.typography
      ? Math.max(0.65, Math.min(1.45, typo.fontSize / Math.max(16, defaultSizeForBox)))
      : 1;
    const heightCeiling = Math.max(12, boxHpx * 0.94);
    scaledPx = Math.max(
      11,
      Math.min(160, Math.min(heightCeiling, Math.round(bestFillPx * userRatio))),
    );
  }

  const justifyItems = typo.align === 'left' ? 'start' : typo.align === 'right' ? 'end' : 'center';
  const alignItems =
    typo.verticalAlign === 'top' ? 'start' : typo.verticalAlign === 'bottom' ? 'end' : 'center';

  let textShadow = '0 1px 4px oklch(0 0 0 / 0.32)';
  if (typo.treatment === 'neon-glow') {
    const glowColor = colorHex === 'currentColor' ? '#38bdf8' : colorHex;
    textShadow = `0 0 6px ${glowColor}, 0 0 16px ${glowColor}`;
  } else if (typo.treatment === 'outlined-shadow') {
    textShadow =
      '1px 1px 0 oklch(0 0 0 / 0.72), -1px -1px 0 oklch(0 0 0 / 0.55), 0 3px 8px oklch(0 0 0 / 0.45)';
  } else if (typo.treatment === 'embossed-foil') {
    textShadow = '0 -1px 0 oklch(1 0 0 / 0.55), 0 2px 4px oklch(0 0 0 / 0.42)';
  } else if (typo.treatment === 'clean-flat') {
    textShadow = '0 1px 2px oklch(0 0 0 / 0.18)';
  }

  return [
    `color:${colorHex}`,
    `font-family:${fontOpt?.cssStack ?? 'system-ui, sans-serif'}`,
    `font-size:${scaledPx}px`,
    `font-weight:${typo.bold ? '800' : '400'}`,
    `font-style:${typo.italic ? 'italic' : 'normal'}`,
    `text-transform:${typo.uppercase ? 'uppercase' : 'none'}`,
    `text-decoration:${typo.underline ? 'underline' : 'none'}`,
    `text-align:${typo.align}`,
    `justify-items:${justifyItems}`,
    `align-items:${alignItems}`,
    `letter-spacing:${spacingOpt?.cssLetterSpacing ?? '0.02em'}`,
    `text-shadow:${textShadow}`,
  ].join(';');
}

function describeVerticalBand(bbox: IdeogramBBox | null): string {
  if (!bbox) return 'prominently placed in the composition';
  const cy = (bbox[0] + bbox[2]) / 2;
  const cx = (bbox[1] + bbox[3]) / 2;
  const vert = cy < 280 ? 'upper' : cy > 720 ? 'lower' : 'center';
  const horiz = cx < 330 ? 'left' : cx > 670 ? 'right' : 'center';
  if (vert === 'center' && horiz === 'center') return 'centered in the frame';
  if (horiz === 'center') return `spanning the ${vert} band of the frame`;
  return `positioned in the ${vert}-${horiz} region of the frame`;
}

function describeFontScale(fontSize: number): string {
  if (fontSize >= 108) return 'oversized hero display scale';
  if (fontSize >= 74) return 'large headline scale';
  if (fontSize >= 46) return 'medium subheading scale';
  return 'refined compact caption scale';
}

/**
 * Deterministic high-craft Ideogram 4.6 Dev typography prompt builder used both as instant
 * fallback when Ollama is offline and as structural reference guidance for `qwen4:latest`.
 */
export function buildDeterministicTypographyDescription(params: {
  readonly text: string;
  readonly existingDesc?: string;
  readonly typography: ElementTypographyStyle;
  readonly bbox: IdeogramBBox | null;
  readonly colorHex?: string | null;
}): string {
  const { text, typography, bbox, colorHex } = params;
  const fontOpt =
    TYPOGRAPHY_FONT_OPTIONS.find((f) => f.id === typography.fontFamily) ??
    TYPOGRAPHY_FONT_OPTIONS[0];
  const treatOpt =
    TYPOGRAPHY_TREATMENT_OPTIONS.find((t) => t.id === typography.treatment) ??
    TYPOGRAPHY_TREATMENT_OPTIONS[0];
  const spacingOpt =
    TYPOGRAPHY_SPACING_OPTIONS.find((s) => s.id === typography.letterSpacing) ??
    TYPOGRAPHY_SPACING_OPTIONS[1];

  const weightParts: string[] = [];
  if (typography.bold) weightParts.push('bold');
  else weightParts.push('regular-weight');
  if (typography.italic) weightParts.push('italicized');
  if (typography.uppercase) weightParts.push('all-caps');
  if (typography.underline) weightParts.push('underlined');

  const alignPhrase =
    typography.align === 'left'
      ? 'left-aligned'
      : typography.align === 'right'
        ? 'right-aligned'
        : 'center-aligned';
  const scalePhrase = describeFontScale(typography.fontSize);
  const placementPhrase = describeVerticalBand(bbox);
  const colorClause = colorHex ? ` rendered in ${normalizeHexColor(colorHex)}` : '';
  const quotedCopy = text.trim() ? ` reading "${text.trim()}"` : '';

  const sentence = `${weightParts.join(' ')} ${fontOpt?.promptPhrase ?? 'sans-serif lettering'}${quotedCopy} at ${scalePhrase}, ${alignPhrase} with ${spacingOpt?.promptPhrase ?? 'balanced tracking'}${colorClause}, finished with ${treatOpt?.promptPhrase ?? 'crisp edges'} and ${placementPhrase}.`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}
