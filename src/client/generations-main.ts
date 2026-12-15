import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { hydrate } from '@lit-labs/ssr-client';
import { render } from 'lit';
import { generationsRootTemplate } from '../components/define-generations.js';
import {
  type IdeogramGenerationsInitialBootstrap,
  loadCanvasUiPreferences,
} from '../state/workspace-storage.js';
import { installIdeogramStudioThemeInBrowser } from '../theme/studio-theme.js';

function readGenerationsBootstrap(): IdeogramGenerationsInitialBootstrap | undefined {
  const script = document.getElementById('ideogram-generations-bootstrap');
  if (!script?.textContent) return undefined;
  try {
    return JSON.parse(script.textContent) as IdeogramGenerationsInitialBootstrap;
  } catch {
    return undefined;
  }
}

function mountGenerationsGallery(): void {
  const appearance = loadCanvasUiPreferences().appearance;
  if (!document.getElementById('en-reve-default-tokens')) {
    void import('@en-reve/tokens/default.css').then(() => {
      installIdeogramStudioThemeInBrowser(appearance);
    });
  }
  installIdeogramStudioThemeInBrowser(appearance);
  const container = document.getElementById('app');
  if (!container) return;

  const bootstrap = readGenerationsBootstrap();
  const hasServerRenderedChild = container.querySelector('ideogram-generations-app') !== null;

  if (hasServerRenderedChild) {
    try {
      hydrate(generationsRootTemplate(bootstrap), container);
    } catch {
      container.replaceChildren();
      render(generationsRootTemplate(bootstrap), container);
    }
  } else {
    render(generationsRootTemplate(bootstrap), container);
  }
}

mountGenerationsGallery();
