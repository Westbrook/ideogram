import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { hydrate } from '@lit-labs/ssr-client';
import { render } from 'lit';
import { boardsRootTemplate } from '../components/define-boards.js';
import type { IdeogramBoardsApp } from '../components/ideogram-boards-app.js';
import type { IdeogramBoardsInitialBootstrap } from '../state/ideogram-boards-store.js';
import { loadCanvasUiPreferences } from '../state/workspace-storage.js';
import { installIdeogramStudioThemeInBrowser } from '../theme/studio-theme.js';

function readBoardsBootstrap(): IdeogramBoardsInitialBootstrap | undefined {
  const script = document.getElementById('ideogram-boards-bootstrap');
  if (!script?.textContent) return undefined;
  try {
    return JSON.parse(script.textContent) as IdeogramBoardsInitialBootstrap;
  } catch {
    return undefined;
  }
}

function mountBoardsStudio(): void {
  const appearance = loadCanvasUiPreferences().appearance;
  if (!document.getElementById('en-reve-default-tokens')) {
    void import('@en-reve/tokens/default.css').then(() => {
      installIdeogramStudioThemeInBrowser(appearance);
    });
  }
  installIdeogramStudioThemeInBrowser(appearance);
  const container = document.getElementById('app');
  if (!container) return;

  const bootstrap = readBoardsBootstrap();
  const hasServerRenderedChild = container.querySelector('ideogram-boards-app') !== null;

  if (hasServerRenderedChild) {
    try {
      hydrate(boardsRootTemplate(bootstrap), container);
    } catch {
      container.replaceChildren();
      render(boardsRootTemplate(bootstrap), container);
    }
  } else {
    render(boardsRootTemplate(bootstrap), container);
  }

  const app = container.querySelector<IdeogramBoardsApp>('ideogram-boards-app');
  if (app) {
    void app.updateComplete.then(() => app.refreshServiceStatuses());
  }
}

mountBoardsStudio();
