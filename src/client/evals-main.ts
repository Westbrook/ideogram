import '@en-reve/tokens/default.css';
import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { registerEvalsElements } from '../components/define-evals.js';
import type { IdeogramEvalsApp } from '../components/ideogram-evals-app.js';
import type { IdeogramEvalsBootstrap } from '../state/ideogram-evals-store.js';
import { applyStudioAppearanceInBrowser } from '../theme/studio-theme.js';

registerEvalsElements();
applyStudioAppearanceInBrowser('auto');

const app = document.querySelector<IdeogramEvalsApp>('ideogram-evals-app');
const bootstrapEl = document.getElementById('ideogram-evals-bootstrap');
if (app && bootstrapEl?.textContent) {
  try {
    app.bootstrap = JSON.parse(bootstrapEl.textContent) as IdeogramEvalsBootstrap;
  } catch {
    // Ignore malformed bootstrap
  }
}
