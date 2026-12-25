import './register-en-reve.js';
import { html, type TemplateResult } from 'lit';
import type { IdeogramGenerationsInitialBootstrap } from '../state/workspace-storage.js';
import { registerHarvestDrawerElements } from './define-harvest-drawer.js';
import { IdeogramAssetCard } from './ideogram-asset-card.js';
import { IdeogramColorStrip } from './ideogram-color-strip.js';
import { IdeogramGenerationsApp } from './ideogram-generations-app.js';
import { IdeogramSeedPropagationDialog } from './ideogram-seed-propagation-dialog.js';
import { IdeogramSurfaceNav } from './ideogram-surface-nav.js';
import { registerStudioIconComponent } from './studio-icons.js';

export function registerGenerationsPageComponents(): void {
  registerStudioIconComponent();
  registerHarvestDrawerElements();
  if (!customElements.get('ideogram-surface-nav')) {
    customElements.define('ideogram-surface-nav', IdeogramSurfaceNav);
  }
  if (!customElements.get('ideogram-color-strip')) {
    customElements.define('ideogram-color-strip', IdeogramColorStrip);
  }
  if (!customElements.get('ideogram-asset-card')) {
    customElements.define('ideogram-asset-card', IdeogramAssetCard);
  }
  if (!customElements.get('ideogram-seed-propagation-dialog')) {
    customElements.define('ideogram-seed-propagation-dialog', IdeogramSeedPropagationDialog);
  }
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
