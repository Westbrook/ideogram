/**
 * SSR-safe explicit registration entrypoint for `<ideogram-harvest-drawer>` and
 * `<ideogram-color-strip>`.
 *
 * Strictly forbids importing `pasteboard-gpu-plane.ts`, `ideogram-pasteboard-stage.ts`,
 * `ideogram-harvest-store.ts`, or `fflate`.
 */
import './register-en-reve.js';
import { IdeogramColorStrip } from './ideogram-color-strip.js';
import { IdeogramHarvestDrawer } from './ideogram-harvest-drawer.js';

function defineIfAbsent(tag: string, ctor: CustomElementConstructor): void {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get(tag)) {
    customElements.define(tag, ctor);
  }
}

export function registerHarvestDrawerElements(): void {
  defineIfAbsent('ideogram-color-strip', IdeogramColorStrip);
  defineIfAbsent('ideogram-harvest-drawer', IdeogramHarvestDrawer);
}

if (typeof customElements !== 'undefined') {
  registerHarvestDrawerElements();
}

declare global {
  interface HTMLElementTagNameMap {
    'ideogram-color-strip': IdeogramColorStrip;
    'ideogram-harvest-drawer': IdeogramHarvestDrawer;
  }
}
