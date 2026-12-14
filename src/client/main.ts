import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { hydrate } from '@lit-labs/ssr-client';
import { render } from 'lit';
import { studioRootTemplate } from '../components/define-studio.js';
import type { IdeogramStudioApp } from '../components/ideogram-studio-app.js';
import type { IdeogramStudioInitialBootstrap } from '../state/ideogram-store.js';
import { loadCanvasUiPreferences } from '../state/workspace-storage.js';
import { installIdeogramStudioThemeInBrowser } from '../theme/studio-theme.js';

function readInitialBootstrap(): IdeogramStudioInitialBootstrap | undefined {
  const script = document.getElementById('ideogram-bootstrap');
  if (!script?.textContent) return undefined;
  try {
    return JSON.parse(script.textContent) as IdeogramStudioInitialBootstrap;
  } catch {
    return undefined;
  }
}

function mountStudio(): void {
  const appearance = loadCanvasUiPreferences().appearance;
  if (!document.getElementById('en-reve-default-tokens')) {
    void import('@en-reve/tokens/default.css').then(() => {
      installIdeogramStudioThemeInBrowser(appearance);
    });
  }
  installIdeogramStudioThemeInBrowser(appearance);
  const container = document.getElementById('app');
  if (!container) return;

  const bootstrap = readInitialBootstrap();
  const hasServerRenderedChild = container.querySelector('ideogram-studio-app') !== null;

  if (hasServerRenderedChild) {
    try {
      hydrate(studioRootTemplate(bootstrap), container);
    } catch {
      // Fallback cleanly to client render only if static dev HTML had no SSR payload.
      container.replaceChildren();
      render(studioRootTemplate(bootstrap), container);
    }
  } else {
    render(studioRootTemplate(bootstrap), container);
  }

  const app = container.querySelector<IdeogramStudioApp>('ideogram-studio-app');
  if (app) {
    void app.updateComplete.then(() => app.refreshModelsStatus());
  }
}

mountStudio();
