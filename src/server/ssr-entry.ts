/**
 * Server-side rendering entry for Ideogram Studio using `@en-reve/ssr` and Lit Declarative Shadow DOM.
 * Always installs `@en-reve/ssr/install.js` before evaluating any element definitions.
 */
import '@en-reve/ssr/install.js';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { IdeogramStudioInitialBootstrap } from '../state/ideogram-store.js';

const require = createRequire(import.meta.url);

let cachedTokenCssPromise: Promise<string> | undefined;

async function loadEnReveDefaultTokensCss(): Promise<string> {
  if (!cachedTokenCssPromise) {
    cachedTokenCssPromise = (async () => {
      const cssPath = require.resolve('@en-reve/tokens/default.css');
      return readFile(cssPath, 'utf8');
    })();
  }
  return cachedTokenCssPromise;
}

function serializeBootstrapJson(data: IdeogramStudioInitialBootstrap | undefined): string {
  if (!data) return '{}';
  return JSON.stringify(data)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
}

export interface RenderDocumentOptions {
  readonly bootstrap?: IdeogramStudioInitialBootstrap;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
}

export async function renderStudioComponentMarkup(
  bootstrap?: IdeogramStudioInitialBootstrap,
): Promise<{ readonly markup: string; readonly renderedTags: readonly string[] }> {
  const [{ renderToString }, { studioRootTemplate }] = await Promise.all([
    import('@en-reve/ssr'),
    import('../components/define.js'),
  ]);

  const tags = new Set<string>();
  const markup = await renderToString(studioRootTemplate(bootstrap), {
    onCustomElementRendered: (tagName: string) => tags.add(tagName),
  });

  return {
    markup,
    renderedTags: [...tags].sort(),
  };
}

export async function renderStudioHtmlDocument(options?: RenderDocumentOptions): Promise<string> {
  const [tokensCss, rendered] = await Promise.all([
    loadEnReveDefaultTokensCss(),
    renderStudioComponentMarkup(options?.bootstrap),
  ]);

  const scriptSrc = options?.clientScriptSrc ?? '/src/client/main.ts';
  const extraHead = options?.extraHeadTags ?? '';
  const bootstrapJson = serializeBootstrapJson(options?.bootstrap);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f8f8f7" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#141413" />
    <meta
      name="description"
      content="Form-based Ideogram 4.6 Dev structured JSON prompt builder and local DiffusionBear image generation server."
    />
    <title>Ideogram 4.6 Dev Prompt &amp; Generation Studio</title>
    <style id="en-reve-default-tokens">${tokensCss}</style>
    <style>
      html, body {
        margin: 0;
        padding: 0;
        min-block-size: 100%;
        background: var(--en-color-canvas, Canvas);
        color: var(--en-color-text, CanvasText);
      }
      @media (pointer: fine) {
        html {
          overscroll-behavior: none;
        }
      }
    </style>
    ${extraHead}
  </head>
  <body>
    <div id="app">${rendered.markup}</div>
    <script id="ideogram-bootstrap" type="application/json">${bootstrapJson}</script>
    <script type="module" src="${scriptSrc}"></script>
  </body>
</html>`;
}
