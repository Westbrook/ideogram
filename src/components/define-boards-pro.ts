/**
 * Custom element registration and SSR template for Boards Pro (`/boards-pro`).
 */
import { html, type TemplateResult } from 'lit';
import type { IdeogramBoardsInitialBootstrap } from '../state/ideogram-boards-store.js';
import { registerHarvestDrawerElements } from './define-harvest-drawer.js';
import { IdeogramBoardsProApp } from './ideogram-boards-pro-app.js';
import { IdeogramColorStrip } from './ideogram-color-strip.js';
import { IdeogramCompareLoupe } from './ideogram-compare-loupe.js';
import { IdeogramFloatingComposer } from './ideogram-floating-composer.js';
import { IdeogramJitIdeaPalette } from './ideogram-jit-idea-palette.js';
import { IdeogramLookPicker } from './ideogram-look-picker.js';
import { IdeogramSeedMergeDialog } from './ideogram-seed-merge-dialog.js';
import { IdeogramSurfaceNav } from './ideogram-surface-nav.js';
import { IdeogramVariationMatrixDialog } from './ideogram-variation-matrix-dialog.js';
import { IdeogramZoomControls } from './ideogram-zoom-controls.js';
import './register-en-reve.js';
import { registerStudioIconComponent } from './studio-icons.js';

let registered = false;

export function registerBoardsProElements(): void {
  if (registered) return;
  registered = true;
  registerStudioIconComponent();
  registerHarvestDrawerElements();

  if (typeof customElements === 'undefined') return;
  const defs: readonly [string, CustomElementConstructor][] = [
    ['ideogram-surface-nav', IdeogramSurfaceNav],
    ['ideogram-color-strip', IdeogramColorStrip],
    ['ideogram-zoom-controls', IdeogramZoomControls],
    ['ideogram-look-picker', IdeogramLookPicker],
    ['ideogram-floating-composer', IdeogramFloatingComposer],
    ['ideogram-jit-idea-palette', IdeogramJitIdeaPalette],
    ['ideogram-compare-loupe', IdeogramCompareLoupe],
    ['ideogram-variation-matrix-dialog', IdeogramVariationMatrixDialog],
    ['ideogram-seed-merge-dialog', IdeogramSeedMergeDialog],
    ['ideogram-boards-pro-app', IdeogramBoardsProApp],
  ];
  for (const [tag, ctor] of defs) {
    if (!customElements.get(tag)) {
      customElements.define(tag, ctor);
    }
  }
}

export function boardsProRootTemplate(bootstrap?: IdeogramBoardsInitialBootstrap): TemplateResult {
  registerBoardsProElements();
  return html`<ideogram-boards-pro-app .bootstrap=${bootstrap}></ideogram-boards-pro-app>`;
}
