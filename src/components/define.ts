import './register-en-reve.js';
import { html, type TemplateResult } from 'lit';
import type { IdeogramStudioInitialBootstrap } from '../state/ideogram-store.js';
import { IdeogramBudgetMeter } from './ideogram-budget-meter.js';
import { IdeogramInspectorPanel } from './ideogram-inspector-panel.js';
import { IdeogramPromptForm } from './ideogram-prompt-form.js';
import { IdeogramStudioApp } from './ideogram-studio-app.js';

export function registerIdeogramComponents(): void {
  if (!customElements.get('ideogram-budget-meter')) {
    customElements.define('ideogram-budget-meter', IdeogramBudgetMeter);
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

registerIdeogramComponents();

export function studioRootTemplate(bootstrap?: IdeogramStudioInitialBootstrap): TemplateResult {
  return html`<ideogram-studio-app .bootstrap=${bootstrap}></ideogram-studio-app>`;
}
