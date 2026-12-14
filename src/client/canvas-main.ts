import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { hydrate } from '@lit-labs/ssr-client';
import { render } from 'lit';
import { canvasRootTemplate } from '../components/define-canvas.js';
import type { IdeogramCanvasApp } from '../components/ideogram-canvas-app.js';
import type { IdeogramCanvasInitialBootstrap } from '../state/ideogram-canvas-store.js';
import { loadCanvasUiPreferences } from '../state/workspace-storage.js';
import { installIdeogramStudioThemeInBrowser } from '../theme/studio-theme.js';

function readCanvasBootstrap(): IdeogramCanvasInitialBootstrap | undefined {
  const script = document.getElementById('ideogram-canvas-bootstrap');
  if (!script?.textContent) return undefined;
  try {
    return JSON.parse(script.textContent) as IdeogramCanvasInitialBootstrap;
  } catch {
    return undefined;
  }
}

function mountCanvasStudio(): void {
  const appearance = loadCanvasUiPreferences().appearance;
  if (!document.getElementById('en-reve-default-tokens')) {
    void import('@en-reve/tokens/default.css').then(() => {
      installIdeogramStudioThemeInBrowser(appearance);
    });
  }
  installIdeogramStudioThemeInBrowser(appearance);
  const container = document.getElementById('app');
  if (!container) return;

  const bootstrap = readCanvasBootstrap();
  const hasServerRenderedChild = container.querySelector('ideogram-canvas-app') !== null;

  if (hasServerRenderedChild) {
    try {
      hydrate(canvasRootTemplate(bootstrap), container);
    } catch {
      container.replaceChildren();
      render(canvasRootTemplate(bootstrap), container);
    }
  } else {
    render(canvasRootTemplate(bootstrap), container);
  }

  const app = container.querySelector<IdeogramCanvasApp>('ideogram-canvas-app');
  if (app) {
    void app.updateComplete.then(() => app.refreshServiceStatuses());
  }
}

mountCanvasStudio();
