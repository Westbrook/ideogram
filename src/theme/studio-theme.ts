/**
 * Professional design-tool En Reve theme pair (`ideogram-studio`) built with the
 * official `@en-reve/tokens` pure resolver (`resolveTheme` + `createThemePair` + `emitThemePairCSS`).
 *
 * Uses `compact` density (`2rem` control baseline, `1rem` panel padding, `.5rem` row gap,
 * `.25rem` action gap) and calibrated neutral graphite/slate surfaces suited for visual
 * image composition without hue cast onto artwork.
 */
import {
  colorFromHex,
  createThemePair,
  emitThemePairCSS,
  type ResolvedThemePair,
  resolveTheme,
} from '@en-reve/tokens';

export const IDEOGRAM_STUDIO_THEME_NAME = 'ideogram-studio' as const;

export type StudioAppearancePreference = 'auto' | 'dark' | 'light';

let cachedThemePair: ResolvedThemePair | undefined;
let cachedThemeCss: string | undefined;

export function getIdeogramStudioThemePair(): ResolvedThemePair {
  if (!cachedThemePair) {
    const sharedStudioPins = {
      'radius.control': { value: 0.3125, unit: 'rem' },
      'radius.choice': { value: 0.25, unit: 'rem' },
      'radius.container': { value: 0.4375, unit: 'rem' },
      'radius.dialog': { value: 0.5625, unit: 'rem' },
      'component.segmented-control.frame-inset': { value: 0.125, unit: 'rem' },
      // Professional design-tool 13px UI/input scale & 12px metadata/data scale
      'font.ui.size': { value: 0.8125, unit: 'rem' },
      'font.ui.size-small': { value: 0.75, unit: 'rem' },
      'font.ui.size-medium': { value: 0.8125, unit: 'rem' },
      'font.ui.line-height': 1.35,
      'font.input.size': { value: 0.8125, unit: 'rem' },
      'font.input.size-small': { value: 0.75, unit: 'rem' },
      'font.input.size-medium': { value: 0.8125, unit: 'rem' },
      'font.input.line-height': 1.4,
      'font.metadata.size': { value: 0.75, unit: 'rem' },
      'font.metadata.size-small': { value: 0.71875, unit: 'rem' },
      'font.metadata.size-medium': { value: 0.75, unit: 'rem' },
      'font.data.size': { value: 0.75, unit: 'rem' },
      'font.data.size-small': { value: 0.71875, unit: 'rem' },
      'font.data.size-medium': { value: 0.75, unit: 'rem' },
      'font.heading-small.size': { value: 0.8125, unit: 'rem' },
      'font.heading-medium.size': { value: 0.875, unit: 'rem' },
    } as const;

    const light = resolveTheme({
      name: IDEOGRAM_STUDIO_THEME_NAME,
      mode: 'light',
      density: 'compact',
      pins: {
        ...sharedStudioPins,
        'palette.canvas': colorFromHex('#e3e5e8'),
        'palette.surface': colorFromHex('#f5f6f8'),
        'palette.surface-subtle': colorFromHex('#eceef1'),
        'palette.surface-raised': colorFromHex('#ffffff'),
        'palette.line': colorFromHex('#dcdfe4'),
        'palette.boundary': colorFromHex('#c1c6cf'),
        'palette.text': colorFromHex('#141518'),
        'palette.text-muted': colorFromHex('#565b66'),
        'palette.accent': colorFromHex('#2563eb'),
        'color.action': colorFromHex('#1d4ed8'),
        'color.on-action': colorFromHex('#ffffff'),
        'color.action-text': colorFromHex('#1d4ed8'),
        'component.input.background': colorFromHex('#ffffff'),
        'component.input.border-color': colorFromHex('#c6cbd4'),
        'component.input.hover-border-color': colorFromHex('#9da4b0'),
      },
    });

    const dark = resolveTheme({
      name: IDEOGRAM_STUDIO_THEME_NAME,
      mode: 'dark',
      density: 'compact',
      pins: {
        ...sharedStudioPins,
        'palette.canvas': colorFromHex('#131416'),
        'palette.surface': colorFromHex('#1c1d20'),
        'palette.surface-subtle': colorFromHex('#232529'),
        'palette.surface-raised': colorFromHex('#2a2c31'),
        'palette.line': colorFromHex('#2e3036'),
        'palette.boundary': colorFromHex('#3e4149'),
        'palette.text': colorFromHex('#f1f2f4'),
        'palette.text-muted': colorFromHex('#9ca0ab'),
        'palette.accent': colorFromHex('#3b82f6'),
        'color.action': colorFromHex('#2563eb'),
        'color.action-hover': colorFromHex('#1d4ed8'),
        'color.action-pressed': colorFromHex('#1e40af'),
        'color.on-action': colorFromHex('#ffffff'),
        'color.action-text': colorFromHex('#6eb0ff'),
        'component.input.background': colorFromHex('#141518'),
        'component.input.border-color': colorFromHex('#33363d'),
        'component.input.hover-border-color': colorFromHex('#4b505b'),
      },
    });

    cachedThemePair = createThemePair({
      name: IDEOGRAM_STUDIO_THEME_NAME,
      light,
      dark,
    });
  }
  return cachedThemePair;
}

export function getIdeogramStudioThemeCss(): string {
  if (cachedThemeCss === undefined) {
    cachedThemeCss = emitThemePairCSS(getIdeogramStudioThemePair());
  }
  return cachedThemeCss;
}

/**
 * Installs the `ideogram-studio` paired theme stylesheet and root scope attributes
 * in a browser document (safe no-op during SSR).
 */
export function installIdeogramStudioThemeInBrowser(
  appearance: StudioAppearancePreference = 'auto',
): void {
  if (typeof document === 'undefined') return;
  const styleId = 'en-reve-ideogram-studio-theme';
  let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = styleId;
    styleEl.textContent = getIdeogramStudioThemeCss();
  }
  // Always keep the studio theme stylesheet after any default token stylesheet in <head>
  // so equal-specificity :where() rules in @layer en.tokens never revert to En Reve defaults.
  document.head.append(styleEl);
  document.documentElement.dataset.enTheme = IDEOGRAM_STUDIO_THEME_NAME;
  applyStudioAppearanceInBrowser(appearance);
}

export function applyStudioAppearanceInBrowser(appearance: StudioAppearancePreference): void {
  if (typeof document === 'undefined') return;
  if (appearance === 'auto') {
    delete document.documentElement.dataset.enAppearance;
  } else {
    document.documentElement.dataset.enAppearance = appearance;
  }
}
