import './register-en-reve.js';
import { html, type TemplateResult } from 'lit';
import type { IdeogramBoardsInitialBootstrap } from '../state/ideogram-boards-store.js';
import type { IdeogramCanvasInitialBootstrap } from '../state/ideogram-canvas-store.js';
import type { IdeogramStudioInitialBootstrap } from '../state/ideogram-store.js';
import type { IdeogramGenerationsInitialBootstrap } from '../state/workspace-storage.js';
import { registerHarvestDrawerElements } from './define-harvest-drawer.js';
import { IdeogramAssetPalette } from './ideogram-asset-palette.js';
import { IdeogramBoardCanvas } from './ideogram-board-canvas.js';
import { IdeogramBoardLinkBanner } from './ideogram-board-link-banner.js';
import { IdeogramBoardsApp } from './ideogram-boards-app.js';
import { IdeogramBudgetMeter } from './ideogram-budget-meter.js';
import { IdeogramCanvasApp } from './ideogram-canvas-app.js';
import { IdeogramCoherencyPanel } from './ideogram-coherency-panel.js';
import { IdeogramColorStrip } from './ideogram-color-strip.js';
import { IdeogramGenerationsApp } from './ideogram-generations-app.js';
import { IdeogramInspectorPanel } from './ideogram-inspector-panel.js';
import { IdeogramJitInspector } from './ideogram-jit-inspector.js';
import { IdeogramPaletteExtractor } from './ideogram-palette-extractor.js';
import { IdeogramPromptForm } from './ideogram-prompt-form.js';
import { IdeogramReferenceStrip } from './ideogram-reference-strip.js';
import { IdeogramStudioApp } from './ideogram-studio-app.js';
import { IdeogramSurfaceNav } from './ideogram-surface-nav.js';
import { IdeogramTypographyControls } from './ideogram-typography-controls.js';
import { IdeogramValidationPanel } from './ideogram-validation-panel.js';
import { IdeogramWebGpuCanvas } from './ideogram-webgpu-canvas.js';
import { IdeogramZoomControls } from './ideogram-zoom-controls.js';
import { registerStudioIconComponent } from './studio-icons.js';

export function registerIdeogramComponents(): void {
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
  if (!customElements.get('ideogram-prompt-form')) {
    customElements.define('ideogram-prompt-form', IdeogramPromptForm);
  }
  if (!customElements.get('ideogram-inspector-panel')) {
    customElements.define('ideogram-inspector-panel', IdeogramInspectorPanel);
  }
  if (!customElements.get('ideogram-studio-app')) {
    customElements.define('ideogram-studio-app', IdeogramStudioApp);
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
  if (!customElements.get('ideogram-asset-palette')) {
    customElements.define('ideogram-asset-palette', IdeogramAssetPalette);
  }
  if (!customElements.get('ideogram-board-canvas')) {
    customElements.define('ideogram-board-canvas', IdeogramBoardCanvas);
  }
  if (!customElements.get('ideogram-boards-app')) {
    customElements.define('ideogram-boards-app', IdeogramBoardsApp);
  }
  if (!customElements.get('ideogram-generations-app')) {
    customElements.define('ideogram-generations-app', IdeogramGenerationsApp);
  }
}

registerIdeogramComponents();

export function studioRootTemplate(bootstrap?: IdeogramStudioInitialBootstrap): TemplateResult {
  return html`<ideogram-studio-app .bootstrap=${bootstrap}></ideogram-studio-app>`;
}

export function canvasRootTemplate(bootstrap?: IdeogramCanvasInitialBootstrap): TemplateResult {
  return html`<ideogram-canvas-app .bootstrap=${bootstrap}></ideogram-canvas-app>`;
}

export function boardsRootTemplate(bootstrap?: IdeogramBoardsInitialBootstrap): TemplateResult {
  return html`<ideogram-boards-app .bootstrap=${bootstrap}></ideogram-boards-app>`;
}

export function generationsRootTemplate(
  bootstrap?: IdeogramGenerationsInitialBootstrap,
): TemplateResult {
  return html`<ideogram-generations-app .bootstrap=${bootstrap}></ideogram-generations-app>`;
}
