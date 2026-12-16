import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { hydrate } from '@lit-labs/ssr-client';
import { render } from 'lit';
import { boardsProRootTemplate } from '../components/define-boards-pro.js';
import type { IdeogramBoardsProApp } from '../components/ideogram-boards-pro-app.js';
import type { IdeogramBoardsInitialBootstrap } from '../state/ideogram-boards-store.js';
import { loadCanvasUiPreferences } from '../state/workspace-storage.js';
import { installIdeogramStudioThemeInBrowser } from '../theme/studio-theme.js';

function readBoardsProBootstrap(): IdeogramBoardsInitialBootstrap | undefined {
  const script = document.getElementById('ideogram-boards-pro-bootstrap');
  if (!script?.textContent) return undefined;
  try {
    return JSON.parse(script.textContent) as IdeogramBoardsInitialBootstrap;
  } catch {
    return undefined;
  }
}

function mountBoardsPro(): void {
  const appearance = loadCanvasUiPreferences().appearance;
  if (!document.getElementById('en-reve-default-tokens')) {
    void import('@en-reve/tokens/default.css').then(() => {
      installIdeogramStudioThemeInBrowser(appearance);
    });
  }
  installIdeogramStudioThemeInBrowser(appearance);
  const container = document.getElementById('app');
  if (!container) return;

  const bootstrap = readBoardsProBootstrap();
  const hasServerRenderedChild = container.querySelector('ideogram-boards-pro-app') !== null;

  if (hasServerRenderedChild) {
    try {
      hydrate(boardsProRootTemplate(bootstrap), container);
    } catch {
      container.replaceChildren();
      render(boardsProRootTemplate(bootstrap), container);
    }
  } else {
    render(boardsProRootTemplate(bootstrap), container);
  }

  const app = container.querySelector<IdeogramBoardsProApp>('ideogram-boards-pro-app');
  if (app) {
    void app.updateComplete.then(() => app.refreshServiceStatuses());
  }
}

mountBoardsPro();
