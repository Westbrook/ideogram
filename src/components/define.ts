import './register-en-reve.js';
import { html, type TemplateResult } from 'lit';
import type { IdeogramCanvasInitialBootstrap } from '../state/ideogram-canvas-store.js';
import type { IdeogramStudioInitialBootstrap } from '../state/ideogram-store.js';
import { IdeogramBudgetMeter } from './ideogram-budget-meter.js';
import { IdeogramCanvasApp } from './ideogram-canvas-app.js';
import { IdeogramCoherencyPanel } from './ideogram-coherency-panel.js';
import { IdeogramInspectorPanel } from './ideogram-inspector-panel.js';
import { IdeogramJitInspector } from './ideogram-jit-inspector.js';
import { IdeogramPaletteExtractor } from './ideogram-palette-extractor.js';
import { IdeogramPromptForm } from './ideogram-prompt-form.js';
import { IdeogramReferenceStrip } from './ideogram-reference-strip.js';
import { IdeogramStudioApp } from './ideogram-studio-app.js';
import { IdeogramTypographyControls } from './ideogram-typography-controls.js';
import { IdeogramValidationPanel } from './ideogram-validation-panel.js';
import { IdeogramWebGpuCanvas } from './ideogram-webgpu-canvas.js';
import { registerStudioIconComponent } from './studio-icons.js';

export function registerIdeogramComponents(): void {
  registerStudioIconComponent();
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
}

registerIdeogramComponents();

export function studioRootTemplate(bootstrap?: IdeogramStudioInitialBootstrap): TemplateResult {
  return html`<ideogram-studio-app .bootstrap=${bootstrap}></ideogram-studio-app>`;
}

export function canvasRootTemplate(bootstrap?: IdeogramCanvasInitialBootstrap): TemplateResult {
  return html`<ideogram-canvas-app .bootstrap=${bootstrap}></ideogram-canvas-app>`;
}
