import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { hydrate } from '@lit-labs/ssr-client';
import { render } from 'lit';
import { evalsRootTemplate } from '../components/define-evals.js';
import type { IdeogramEvalsBootstrap } from '../state/ideogram-evals-store.js';
import { loadCanvasUiPreferences } from '../state/workspace-storage.js';
import { installIdeogramStudioThemeInBrowser } from '../theme/studio-theme.js';

function readEvalsBootstrap(): IdeogramEvalsBootstrap | undefined {
  const script = document.getElementById('ideogram-evals-bootstrap');
  if (!script?.textContent) return undefined;
  try {
    return JSON.parse(script.textContent) as IdeogramEvalsBootstrap;
  } catch {
    return undefined;
  }
}

function hasLitHydrationMarkers(container: Element): boolean {
  for (const node of container.childNodes) {
    if (node.nodeType === Node.COMMENT_NODE && (node.textContent ?? '').includes('lit-part')) {
      return true;
    }
  }
  return false;
}

function mountEvalsWorkbench(): void {
  const appearance = loadCanvasUiPreferences().appearance;
  if (!document.getElementById('en-reve-default-tokens')) {
    void import('@en-reve/tokens/default.css').then(() => {
      installIdeogramStudioThemeInBrowser(appearance);
    });
  }
  installIdeogramStudioThemeInBrowser(appearance);

  const container = document.getElementById('app') ?? document.body;
  if (container.dataset.evalsMounted === '1') {
    return;
  }
  container.dataset.evalsMounted = '1';

  const bootstrap = readEvalsBootstrap();
  const hasServerRenderedChild = container.querySelector('ideogram-evals-app') !== null;

  if (hasServerRenderedChild && hasLitHydrationMarkers(container)) {
    try {
      hydrate(evalsRootTemplate(bootstrap), container);
      return;
    } catch {
      // Fall through to clean client render
    }
  }

  container.replaceChildren();
  render(evalsRootTemplate(bootstrap), container);
}

mountEvalsWorkbench();
