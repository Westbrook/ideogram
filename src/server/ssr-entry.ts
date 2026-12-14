/**
 * Server-side rendering entry for Ideogram Studio (`/`) and Ideogram Canvas Studio (`/canvas`)
 * using `@en-reve/ssr` and Lit Declarative Shadow DOM.
 * Always installs `@en-reve/ssr/install.js` before evaluating any element definitions.
 */
import '@en-reve/ssr/install.js';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { IdeogramCanvasInitialBootstrap } from '../state/ideogram-canvas-store.js';
import type { IdeogramStudioInitialBootstrap } from '../state/ideogram-store.js';
import { getIdeogramStudioThemeCss, IDEOGRAM_STUDIO_THEME_NAME } from '../theme/studio-theme.js';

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

function serializeBootstrapJson(data: unknown): string {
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

export interface RenderCanvasDocumentOptions {
  readonly bootstrap?: IdeogramCanvasInitialBootstrap;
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

export async function renderCanvasStudioComponentMarkup(
  bootstrap?: IdeogramCanvasInitialBootstrap,
): Promise<{ readonly markup: string; readonly renderedTags: readonly string[] }> {
  const [{ renderToString }, { canvasRootTemplate }] = await Promise.all([
    import('@en-reve/ssr'),
    import('../components/define.js'),
  ]);

  const tags = new Set<string>();
  const markup = await renderToString(canvasRootTemplate(bootstrap), {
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
  const studioThemeCss = getIdeogramStudioThemeCss();

  const scriptSrc = options?.clientScriptSrc ?? '/src/client/main.ts';
  const extraHead = options?.extraHeadTags ?? '';
  const bootstrapJson = serializeBootstrapJson(options?.bootstrap);

  return `<!doctype html>
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f5f6f8" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131416" />
    <meta
      name="description"
      content="Form-based Ideogram 4.6 Dev structured JSON prompt builder and local DiffusionBear image generation server."
    />
    <title>Ideogram 4.6 Dev Prompt &amp; Generation Studio</title>
    <script>
      (function () {
        try {
          var raw = localStorage.getItem('ideogram:canvas-ui-prefs:v1');
          if (!raw) return;
          var parsed = JSON.parse(raw);
          if (parsed && (parsed.appearance === 'light' || parsed.appearance === 'dark')) {
            document.documentElement.dataset.enAppearance = parsed.appearance;
          }
        } catch (_) {}
      })();
    </script>
    <style id="en-reve-default-tokens">${tokensCss}</style>
    <style id="en-reve-ideogram-studio-theme">${studioThemeCss}</style>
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

export async function renderCanvasStudioHtmlDocument(
  options?: RenderCanvasDocumentOptions,
): Promise<string> {
  const [tokensCss, rendered] = await Promise.all([
    loadEnReveDefaultTokensCss(),
    renderCanvasStudioComponentMarkup(options?.bootstrap),
  ]);
  const studioThemeCss = getIdeogramStudioThemeCss();

  const scriptSrc = options?.clientScriptSrc ?? '/src/client/canvas-main.ts';
  const extraHead = options?.extraHeadTags ?? '';
  const bootstrapJson = serializeBootstrapJson(options?.bootstrap);

  return `<!doctype html>
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f5f6f8" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131416" />
    <meta
      name="description"
      content="WebGPU canvas-based Ideogram 4.6 Dev structured JSON design application with just-in-time paneling, GPU placeholder deconstruction, and Ollama prompt coherency."
    />
    <title>Ideogram 4.6 Dev Canvas Design Studio</title>
    <script>
      (function () {
        try {
          var raw = localStorage.getItem('ideogram:canvas-ui-prefs:v1');
          if (!raw) return;
          var parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object') return;
          var root = document.documentElement;
          if (parsed.appearance === 'light' || parsed.appearance === 'dark') {
            root.dataset.enAppearance = parsed.appearance;
          }
          var clamp = function (v, lo, hi) {
            return typeof v === 'number' && Number.isFinite(v)
              ? Math.max(lo, Math.min(hi, Math.round(v)))
              : null;
          };
          var leftPct = clamp(parsed.leftSplitPct, 12, 34);
          if (leftPct !== null) root.style.setProperty('--studio-prepaint-left-pct', leftPct + '%');
          var inspRight = clamp(parsed.inspectorRightSplitPct, 42, 80);
          if (inspRight !== null)
            root.style.setProperty('--studio-prepaint-inspector-right-pct', inspRight + '%');
          var inspBottom = clamp(parsed.inspectorBottomSplitPct, 30, 78);
          if (inspBottom !== null)
            root.style.setProperty('--studio-prepaint-inspector-bottom-pct', inspBottom + '%');
          var stripH = clamp(parsed.referenceStripHeightPx, 128, 380);
          if (stripH !== null)
            root.style.setProperty('--studio-prepaint-strip-height', stripH + 'px');
        } catch (_) {}
      })();
    </script>
    <style id="en-reve-default-tokens">${tokensCss}</style>
    <style id="en-reve-ideogram-studio-theme">${studioThemeCss}</style>
    <style>
      html, body, #app {
        margin: 0;
        padding: 0;
        inline-size: 100%;
        block-size: 100%;
        min-block-size: 100dvh;
        max-block-size: 100dvh;
        overflow: hidden;
        background: var(--en-color-canvas, Canvas);
        color: var(--en-color-text, CanvasText);
      }
    </style>
    ${extraHead}
  </head>
  <body>
    <div id="app">${rendered.markup}</div>
    <script id="ideogram-canvas-bootstrap" type="application/json">${bootstrapJson}</script>
    <script type="module" src="${scriptSrc}"></script>
  </body>
</html>`;
}
