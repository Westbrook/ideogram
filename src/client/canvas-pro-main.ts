import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { hydrate } from '@lit-labs/ssr-client';
import { render } from 'lit';
import { canvasProRootTemplate } from '../components/define-canvas-pro.js';
import type { IdeogramCanvasProApp } from '../components/ideogram-canvas-pro-app.js';
import type { IdeogramCanvasProBootstrap } from '../state/ideogram-canvas-pro-store.js';
import { loadCanvasUiPreferences } from '../state/workspace-storage.js';
import { installIdeogramStudioThemeInBrowser } from '../theme/studio-theme.js';

function readCanvasProBootstrap(): IdeogramCanvasProBootstrap | undefined {
  const script = document.getElementById('ideogram-canvas-pro-bootstrap');
  if (!script?.textContent) return undefined;
  try {
    return JSON.parse(script.textContent) as IdeogramCanvasProBootstrap;
  } catch {
    return undefined;
  }
}

function mountCanvasPro(): void {
  const appearance = loadCanvasUiPreferences().appearance;
  if (!document.getElementById('en-reve-default-tokens')) {
    void import('@en-reve/tokens/default.css').then(() => {
      installIdeogramStudioThemeInBrowser(appearance);
    });
  }
  installIdeogramStudioThemeInBrowser(appearance);
  const container = document.getElementById('app');
  if (!container) return;

  const bootstrap = readCanvasProBootstrap();
  const hasServerRenderedChild = container.querySelector('ideogram-canvas-pro-app') !== null;

  if (hasServerRenderedChild) {
    try {
      hydrate(canvasProRootTemplate(bootstrap), container);
    } catch {
      container.replaceChildren();
      render(canvasProRootTemplate(bootstrap), container);
    }
  } else {
    render(canvasProRootTemplate(bootstrap), container);
  }

  const app = container.querySelector<IdeogramCanvasProApp>('ideogram-canvas-pro-app');
  if (app) {
    void app.updateComplete.then(() => app.refreshServiceStatuses());
  }
}

mountCanvasPro();
