import './register-en-reve.js';
import { html, type TemplateResult } from 'lit';
import type { IdeogramCanvasInitialBootstrap } from '../state/ideogram-canvas-store.js';
import { registerHarvestDrawerElements } from './define-harvest-drawer.js';
import { IdeogramBoardLinkBanner } from './ideogram-board-link-banner.js';
import { IdeogramBudgetMeter } from './ideogram-budget-meter.js';
import { IdeogramCanvasApp } from './ideogram-canvas-app.js';
import { IdeogramCoherencyPanel } from './ideogram-coherency-panel.js';
import { IdeogramColorStrip } from './ideogram-color-strip.js';
import { IdeogramJitInspector } from './ideogram-jit-inspector.js';
import { IdeogramPaletteExtractor } from './ideogram-palette-extractor.js';
import { IdeogramReferenceStrip } from './ideogram-reference-strip.js';
import { IdeogramSurfaceNav } from './ideogram-surface-nav.js';
import { IdeogramTypographyControls } from './ideogram-typography-controls.js';
import { IdeogramValidationPanel } from './ideogram-validation-panel.js';
import { IdeogramWebGpuCanvas } from './ideogram-webgpu-canvas.js';
import { IdeogramZoomControls } from './ideogram-zoom-controls.js';
import { registerStudioIconComponent } from './studio-icons.js';

export function registerCanvasPageComponents(): void {
  registerStudioIconComponent();
  registerHarvestDrawerElements();
  if (!customElements.get('ideogram-board-link-banner')) {
    customElements.define('ideogram-board-link-banner', IdeogramBoardLinkBanner);
  }
  if (!customElements.get('ideogram-surface-nav')) {
    customElements.define('ideogram-surface-nav', IdeogramSurfaceNav);
  }
  if (!customElements.get('ideogram-color-strip')) {
    customElements.define('ideogram-color-strip', IdeogramColorStrip);
  }
  if (!customElements.get('ideogram-zoom-controls')) {
    customElements.define('ideogram-zoom-controls', IdeogramZoomControls);
  }
  if (!customElements.get('ideogram-budget-meter')) {
    customElements.define('ideogram-budget-meter', IdeogramBudgetMeter);
  }
  if (!customElements.get('ideogram-validation-panel')) {
    customElements.define('ideogram-validation-panel', IdeogramValidationPanel);
  }
  if (!customElements.get('ideogram-palette-extractor')) {
    customElements.define('ideogram-palette-extractor', IdeogramPaletteExtractor);
  }
  if (!customElements.get('ideogram-typography-controls')) {
    customElements.define('ideogram-typography-controls', IdeogramTypographyControls);
  }
  if (!customElements.get('ideogram-coherency-panel')) {
    customElements.define('ideogram-coherency-panel', IdeogramCoherencyPanel);
  }
  if (!customElements.get('ideogram-webgpu-canvas')) {
    customElements.define('ideogram-webgpu-canvas', IdeogramWebGpuCanvas);
  }
  if (!customElements.get('ideogram-reference-strip')) {
    customElements.define('ideogram-reference-strip', IdeogramReferenceStrip);
  }
  if (!customElements.get('ideogram-jit-inspector')) {
    customElements.define('ideogram-jit-inspector', IdeogramJitInspector);
  }
  if (!customElements.get('ideogram-canvas-app')) {
    customElements.define('ideogram-canvas-app', IdeogramCanvasApp);
  }
}

registerCanvasPageComponents();

export function canvasRootTemplate(bootstrap?: IdeogramCanvasInitialBootstrap): TemplateResult {
  return html`<ideogram-canvas-app .bootstrap=${bootstrap}></ideogram-canvas-app>`;
}
