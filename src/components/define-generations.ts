import './register-en-reve.js';
import { html, type TemplateResult } from 'lit';
import type { IdeogramGenerationsInitialBootstrap } from '../state/workspace-storage.js';
import { IdeogramGenerationsApp } from './ideogram-generations-app.js';
import { registerStudioIconComponent } from './studio-icons.js';

export function registerGenerationsPageComponents(): void {
  registerStudioIconComponent();
  if (!customElements.get('ideogram-generations-app')) {
    customElements.define('ideogram-generations-app', IdeogramGenerationsApp);
  }
}

registerGenerationsPageComponents();

export function generationsRootTemplate(
  bootstrap?: IdeogramGenerationsInitialBootstrap,
): TemplateResult {
  return html`<ideogram-generations-app .bootstrap=${bootstrap}></ideogram-generations-app>`;
}
