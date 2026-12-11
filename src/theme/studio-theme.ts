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
    const sharedGeometryPins = {
      'radius.control': { value: 0.375, unit: 'rem' },
      'radius.choice': { value: 0.3125, unit: 'rem' },
      'radius.container': { value: 0.5, unit: 'rem' },
      'radius.dialog': { value: 0.625, unit: 'rem' },
    } as const;

    const light = resolveTheme({
      name: IDEOGRAM_STUDIO_THEME_NAME,
      mode: 'light',
      density: 'compact',
      pins: {
        ...sharedGeometryPins,
        'palette.canvas': colorFromHex('#e8ebf0'),
        'palette.surface': colorFromHex('#f7f8fa'),
        'palette.surface-subtle': colorFromHex('#eef1f5'),
        'palette.surface-raised': colorFromHex('#ffffff'),
        'palette.line': colorFromHex('#d8dde6'),
        'palette.boundary': colorFromHex('#bcc4d0'),
        'palette.text': colorFromHex('#14171f'),
        'palette.text-muted': colorFromHex('#525b6a'),
        'palette.accent': colorFromHex('#2563eb'),
        'color.action': colorFromHex('#1d4ed8'),
      },
    });

    const dark = resolveTheme({
      name: IDEOGRAM_STUDIO_THEME_NAME,
      mode: 'dark',
      density: 'compact',
      pins: {
        ...sharedGeometryPins,
        'palette.canvas': colorFromHex('#111317'),
        'palette.surface': colorFromHex('#181b21'),
        'palette.surface-subtle': colorFromHex('#20242c'),
        'palette.surface-raised': colorFromHex('#252a34'),
        'palette.line': colorFromHex('#2c323d'),
        'palette.boundary': colorFromHex('#3d4554'),
        'palette.text': colorFromHex('#eef1f6'),
        'palette.text-muted': colorFromHex('#9aa3b2'),
        'palette.accent': colorFromHex('#60a5fa'),
        'color.action': colorFromHex('#3b82f6'),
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
    document.head.append(styleEl);
  }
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
