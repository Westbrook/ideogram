/**
 * Explicit custom element registration and SSR root template for `/harvest`.
 *
 * Follows the same pattern as `define-evals.ts` and `define-boards.ts` by importing
 * `./register-en-reve.js` and calling `registerStudioIconComponent()`.
 */
import { html, type TemplateResult } from 'lit';
import type { HarvestInitialBootstrap } from '../state/ideogram-harvest-store.js';
import './register-en-reve.js';
import { IdeogramColorStrip } from './ideogram-color-strip.js';
import { IdeogramExpandableImage } from './ideogram-expandable-image.js';
import { IdeogramHarvestApp } from './ideogram-harvest-app.js';
import { IdeogramHarvestInspector } from './ideogram-harvest-inspector.js';
import { IdeogramHarvestTelemetry } from './ideogram-harvest-telemetry.js';
import { IdeogramHarvestTriageDrawer } from './ideogram-harvest-triage-drawer.js';
import { IdeogramPasteboardStage } from './ideogram-pasteboard-stage.js';
import { IdeogramSurfaceNav } from './ideogram-surface-nav.js';
import { IdeogramZoomControls } from './ideogram-zoom-controls.js';
import { registerStudioIconComponent } from './studio-icons.js';

function defineIfAbsent(tag: string, ctor: CustomElementConstructor): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tag)) {
    customElements.define(tag, ctor);
  }
}

export function registerHarvestComponents(): void {
  registerStudioIconComponent();
  defineIfAbsent('ideogram-surface-nav', IdeogramSurfaceNav);
  defineIfAbsent('ideogram-zoom-controls', IdeogramZoomControls);
  defineIfAbsent('ideogram-color-strip', IdeogramColorStrip);
  defineIfAbsent('ideogram-expandable-image', IdeogramExpandableImage);
  defineIfAbsent('ideogram-pasteboard-stage', IdeogramPasteboardStage);
  defineIfAbsent('ideogram-harvest-telemetry', IdeogramHarvestTelemetry);
  defineIfAbsent('ideogram-harvest-triage-drawer', IdeogramHarvestTriageDrawer);
  defineIfAbsent('ideogram-harvest-inspector', IdeogramHarvestInspector);
  defineIfAbsent('ideogram-harvest-app', IdeogramHarvestApp);
}

registerHarvestComponents();

export function harvestRootTemplate(bootstrap?: HarvestInitialBootstrap): TemplateResult {
  return html`<ideogram-harvest-app .bootstrap=${bootstrap ?? null}></ideogram-harvest-app>`;
}
