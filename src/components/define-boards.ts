import './register-en-reve.js';
import { html, type TemplateResult } from 'lit';
import type { IdeogramBoardsInitialBootstrap } from '../state/ideogram-boards-store.js';
import { registerHarvestDrawerElements } from './define-harvest-drawer.js';
import { IdeogramAssetPalette } from './ideogram-asset-palette.js';
import { IdeogramBoardCanvas } from './ideogram-board-canvas.js';
import { IdeogramBoardsApp } from './ideogram-boards-app.js';
import { IdeogramBudgetMeter } from './ideogram-budget-meter.js';
import { IdeogramColorStrip } from './ideogram-color-strip.js';
import { IdeogramPaletteExtractor } from './ideogram-palette-extractor.js';
import { IdeogramSeedMergeDialog } from './ideogram-seed-merge-dialog.js';
import { IdeogramSurfaceNav } from './ideogram-surface-nav.js';
import { IdeogramTypographyControls } from './ideogram-typography-controls.js';
import { IdeogramZoomControls } from './ideogram-zoom-controls.js';
import { registerStudioIconComponent } from './studio-icons.js';

export function registerBoardsPageComponents(): void {
  registerStudioIconComponent();
  registerHarvestDrawerElements();
  if (!customElements.get('ideogram-surface-nav')) {
    customElements.define('ideogram-surface-nav', IdeogramSurfaceNav);
  }
  if (!customElements.get('ideogram-color-strip')) {
    customElements.define('ideogram-color-strip', IdeogramColorStrip);
  }
  if (!customElements.get('ideogram-palette-extractor')) {
    customElements.define('ideogram-palette-extractor', IdeogramPaletteExtractor);
  }
  if (!customElements.get('ideogram-zoom-controls')) {
    customElements.define('ideogram-zoom-controls', IdeogramZoomControls);
  }
  if (!customElements.get('ideogram-budget-meter')) {
    customElements.define('ideogram-budget-meter', IdeogramBudgetMeter);
  }
  if (!customElements.get('ideogram-typography-controls')) {
    customElements.define('ideogram-typography-controls', IdeogramTypographyControls);
  }
  if (!customElements.get('ideogram-asset-palette')) {
    customElements.define('ideogram-asset-palette', IdeogramAssetPalette);
  }
  if (!customElements.get('ideogram-board-canvas')) {
    customElements.define('ideogram-board-canvas', IdeogramBoardCanvas);
  }
  if (!customElements.get('ideogram-seed-merge-dialog')) {
    customElements.define('ideogram-seed-merge-dialog', IdeogramSeedMergeDialog);
  }
  if (!customElements.get('ideogram-boards-app')) {
    customElements.define('ideogram-boards-app', IdeogramBoardsApp);
  }
}

registerBoardsPageComponents();

export function boardsRootTemplate(bootstrap?: IdeogramBoardsInitialBootstrap): TemplateResult {
  return html`<ideogram-boards-app .bootstrap=${bootstrap}></ideogram-boards-app>`;
}
