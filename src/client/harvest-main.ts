import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { hydrate } from '@lit-labs/ssr-client';
import { render } from 'lit';
import { harvestRootTemplate } from '../components/define-harvest.js';
import type { HarvestInitialBootstrap } from '../state/ideogram-harvest-store.js';
import { loadCanvasUiPreferences } from '../state/workspace-storage.js';
import { installIdeogramStudioThemeInBrowser } from '../theme/studio-theme.js';

function readHarvestBootstrap(): HarvestInitialBootstrap | undefined {
  const script = document.getElementById('ideogram-harvest-bootstrap');
  if (!script?.textContent) return undefined;
  try {
    return JSON.parse(script.textContent) as HarvestInitialBootstrap;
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

function mountHarvestWorkbench(): void {
  const appearance = loadCanvasUiPreferences().appearance;
  if (!document.getElementById('en-reve-default-tokens')) {
    void import('@en-reve/tokens/default.css').then(() => {
      installIdeogramStudioThemeInBrowser(appearance);
    });
  }
  installIdeogramStudioThemeInBrowser(appearance);

  const container = document.getElementById('app') ?? document.body;
  if (container.dataset.harvestMounted === '1') {
    return;
  }
  container.dataset.harvestMounted = '1';

  const bootstrap = readHarvestBootstrap();
  const hasServerRenderedChild = container.querySelector('ideogram-harvest-app') !== null;

  if (hasServerRenderedChild && hasLitHydrationMarkers(container)) {
    try {
      hydrate(harvestRootTemplate(bootstrap), container);
      return;
    } catch {
      // Fall through to clean client render
    }
  }

  container.replaceChildren();
  render(harvestRootTemplate(bootstrap), container);
}

mountHarvestWorkbench();
