/**
 * Custom element registration and SSR template for the `/evals` workbench.
 */
import '@en-reve/elements/define/chart.js';
import '@en-reve/elements/define/progress-bar.js';
import { html, type TemplateResult } from 'lit';
import type { IdeogramEvalsBootstrap } from '../state/ideogram-evals-store.js';
import { IdeogramColorStrip } from './ideogram-color-strip.js';
import { IdeogramEvalsApp } from './ideogram-evals-app.js';
import { IdeogramEvalsQueueStrip } from './ideogram-evals-queue-strip.js';
import { IdeogramExpandableImage } from './ideogram-expandable-image.js';
import './register-en-reve.js';
import { registerStudioIconComponent } from './studio-icons.js';

let registered = false;

export function registerEvalsElements(): void {
  if (registered) return;
  registered = true;
  registerStudioIconComponent();

  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ideogram-color-strip')) {
    customElements.define('ideogram-color-strip', IdeogramColorStrip);
  }
  if (!customElements.get('ideogram-expandable-image')) {
    customElements.define('ideogram-expandable-image', IdeogramExpandableImage);
  }
  if (!customElements.get('ideogram-evals-queue-strip')) {
    customElements.define('ideogram-evals-queue-strip', IdeogramEvalsQueueStrip);
  }
  if (!customElements.get('ideogram-evals-app')) {
    customElements.define('ideogram-evals-app', IdeogramEvalsApp);
  }
}

export function evalsRootTemplate(bootstrap?: IdeogramEvalsBootstrap): TemplateResult {
  registerEvalsElements();
  return html`<ideogram-evals-app .bootstrap=${bootstrap}></ideogram-evals-app>`;
}
