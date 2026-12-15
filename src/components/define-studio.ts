import '@en-reve/elements/define/accordion-item.js';
import '@en-reve/elements/define/accordion.js';
import '@en-reve/elements/define/alert.js';
import '@en-reve/elements/define/badge.js';
import '@en-reve/elements/define/button.js';
import '@en-reve/elements/define/card.js';
import '@en-reve/elements/define/checkbox.js';
import '@en-reve/elements/define/color-field.js';
import '@en-reve/elements/define/drawer.js';
import '@en-reve/elements/define/file-upload.js';
import '@en-reve/elements/define/icon.js';
import '@en-reve/elements/define/number-field.js';
import '@en-reve/elements/define/progress-bar.js';
import '@en-reve/elements/define/segmented-control.js';
import '@en-reve/elements/define/segmented-item.js';
import '@en-reve/elements/define/select-option.js';
import '@en-reve/elements/define/select.js';
import '@en-reve/elements/define/swatch.js';
import '@en-reve/elements/define/switch.js';
import '@en-reve/elements/define/text-field.js';
import '@en-reve/elements/define/textarea.js';
import '@en-reve/elements/define/toggle-button.js';
import '@en-reve/elements/define/validation-summary.js';
import { html, type TemplateResult } from 'lit';
import type { IdeogramStudioInitialBootstrap } from '../state/ideogram-store.js';
import { IdeogramBoardLinkBanner } from './ideogram-board-link-banner.js';
import { IdeogramBudgetMeter } from './ideogram-budget-meter.js';
import { IdeogramInspectorPanel } from './ideogram-inspector-panel.js';
import { IdeogramPaletteExtractor } from './ideogram-palette-extractor.js';
import { IdeogramPromptForm } from './ideogram-prompt-form.js';
import { IdeogramStudioApp } from './ideogram-studio-app.js';
import { IdeogramTypographyControls } from './ideogram-typography-controls.js';
import { IdeogramValidationPanel } from './ideogram-validation-panel.js';
import { registerStudioIconComponent } from './studio-icons.js';

export function registerStudioPageComponents(): void {
  registerStudioIconComponent();
  if (!customElements.get('ideogram-board-link-banner')) {
    customElements.define('ideogram-board-link-banner', IdeogramBoardLinkBanner);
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
}

registerStudioPageComponents();

export function studioRootTemplate(bootstrap?: IdeogramStudioInitialBootstrap): TemplateResult {
  return html`<ideogram-studio-app .bootstrap=${bootstrap}></ideogram-studio-app>`;
}
