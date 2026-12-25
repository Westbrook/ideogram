/**
 * Custom element registration and SSR template for Canvas Pro (`/canvas-pro`).
 */
import { html, type TemplateResult } from 'lit';
import type { IdeogramCanvasProBootstrap } from '../state/ideogram-canvas-pro-store.js';
import { registerHarvestDrawerElements } from './define-harvest-drawer.js';
import { IdeogramBoardLinkBanner } from './ideogram-board-link-banner.js';
import { IdeogramCanvasProApp } from './ideogram-canvas-pro-app.js';
import { IdeogramCanvasProStage } from './ideogram-canvas-pro-stage.js';
import { IdeogramColorStrip } from './ideogram-color-strip.js';
import { IdeogramFloatingComposer } from './ideogram-floating-composer.js';
import { IdeogramJitIdeaPalette } from './ideogram-jit-idea-palette.js';
import { IdeogramLookPicker } from './ideogram-look-picker.js';
import { IdeogramSeedMergeDialog } from './ideogram-seed-merge-dialog.js';
import { IdeogramSurfaceNav } from './ideogram-surface-nav.js';
import { IdeogramZoomControls } from './ideogram-zoom-controls.js';
import './register-en-reve.js';
import { registerStudioIconComponent } from './studio-icons.js';

let registered = false;

export function registerCanvasProElements(): void {
  if (registered) return;
  registered = true;
  registerStudioIconComponent();
  registerHarvestDrawerElements();

  if (typeof customElements === 'undefined') return;
  const defs: readonly [string, CustomElementConstructor][] = [
    ['ideogram-surface-nav', IdeogramSurfaceNav],
    ['ideogram-board-link-banner', IdeogramBoardLinkBanner],
    ['ideogram-color-strip', IdeogramColorStrip],
    ['ideogram-zoom-controls', IdeogramZoomControls],
    ['ideogram-look-picker', IdeogramLookPicker],
    ['ideogram-floating-composer', IdeogramFloatingComposer],
    ['ideogram-jit-idea-palette', IdeogramJitIdeaPalette],
    ['ideogram-canvas-pro-stage', IdeogramCanvasProStage],
    ['ideogram-seed-merge-dialog', IdeogramSeedMergeDialog],
    ['ideogram-canvas-pro-app', IdeogramCanvasProApp],
  ];
  for (const [tag, ctor] of defs) {
    if (!customElements.get(tag)) {
      customElements.define(tag, ctor);
    }
  }
}

export function canvasProRootTemplate(bootstrap?: IdeogramCanvasProBootstrap): TemplateResult {
  registerCanvasProElements();
  return html`<ideogram-canvas-pro-app .bootstrap=${bootstrap}></ideogram-canvas-pro-app>`;
}
