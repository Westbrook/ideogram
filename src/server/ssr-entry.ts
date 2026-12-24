/**
 * Server-side rendering entry for Ideogram Studio (`/`), Canvas Studio (`/canvas`),
 * Multi-Canvas Studio (`/boards`), and Generations Gallery (`/generations`)
 * using `@en-reve/ssr` and Lit Declarative Shadow DOM.
 * Always installs `@en-reve/ssr/install.js` before evaluating any element definitions.
 */
import '@en-reve/ssr/install.js';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { IdeogramBoardsInitialBootstrap } from '../state/ideogram-boards-store.js';
import type { IdeogramCanvasProBootstrap } from '../state/ideogram-canvas-pro-store.js';
import type { IdeogramCanvasInitialBootstrap } from '../state/ideogram-canvas-store.js';
import type { HarvestInitialBootstrap } from '../state/ideogram-harvest-store.js';
import type { IdeogramStudioInitialBootstrap } from '../state/ideogram-store.js';
import type { IdeogramGenerationsInitialBootstrap } from '../state/workspace-storage.js';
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

function appearanceAttr(appearance?: 'auto' | 'light' | 'dark'): string {
  return appearance === 'light' || appearance === 'dark'
    ? ` data-en-appearance="${appearance}"`
    : '';
}

export interface RenderDocumentOptions {
  readonly bootstrap?: IdeogramStudioInitialBootstrap;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
  readonly initialAppearance?: 'auto' | 'light' | 'dark';
}

export interface RenderCanvasDocumentOptions {
  readonly bootstrap?: IdeogramCanvasInitialBootstrap;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
  readonly initialAppearance?: 'auto' | 'light' | 'dark';
}

export interface RenderBoardsDocumentOptions {
  readonly bootstrap?: IdeogramBoardsInitialBootstrap;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
  readonly initialAppearance?: 'auto' | 'light' | 'dark';
}

export interface RenderGenerationsDocumentOptions {
  readonly bootstrap?: IdeogramGenerationsInitialBootstrap;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
  readonly initialAppearance?: 'auto' | 'light' | 'dark';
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

export async function renderBoardsStudioComponentMarkup(
  bootstrap?: IdeogramBoardsInitialBootstrap,
): Promise<{ readonly markup: string; readonly renderedTags: readonly string[] }> {
  const [{ renderToString }, { boardsRootTemplate }] = await Promise.all([
    import('@en-reve/ssr'),
    import('../components/define-boards.js'),
  ]);

  const tags = new Set<string>();
  const markup = await renderToString(boardsRootTemplate(bootstrap), {
    onCustomElementRendered: (tagName: string) => tags.add(tagName),
  });

  return {
    markup,
    renderedTags: [...tags].sort(),
  };
}

export async function renderGenerationsComponentMarkup(
  bootstrap?: IdeogramGenerationsInitialBootstrap,
): Promise<{ readonly markup: string; readonly renderedTags: readonly string[] }> {
  const [{ renderToString }, { generationsRootTemplate }] = await Promise.all([
    import('@en-reve/ssr'),
    import('../components/define-generations.js'),
  ]);

  const tags = new Set<string>();
  const markup = await renderToString(generationsRootTemplate(bootstrap), {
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
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}"${appearanceAttr(options?.initialAppearance)}>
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
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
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
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}"${appearanceAttr(options?.initialAppearance)}>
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
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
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

export async function renderBoardsStudioHtmlDocument(
  options?: RenderBoardsDocumentOptions,
): Promise<string> {
  const [tokensCss, rendered] = await Promise.all([
    loadEnReveDefaultTokensCss(),
    renderBoardsStudioComponentMarkup(options?.bootstrap),
  ]);
  const studioThemeCss = getIdeogramStudioThemeCss();

  const scriptSrc = options?.clientScriptSrc ?? '/src/client/boards-main.ts';
  const extraHead = options?.extraHeadTags ?? '';
  const bootstrapJson = serializeBootstrapJson(options?.bootstrap);

  return `<!doctype html>
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}"${appearanceAttr(options?.initialAppearance)}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f5f6f8" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131416" />
    <meta
      name="description"
      content="Multi-document Ideogram 4.6 Dev artboard canvas studio with shared element palette, AI layout remixing, System 1 search, and batch generation."
    />
    <title>Ideogram 4.6 Dev Multi-Canvas Studio</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <script>
      (function () {
        try {
          var root = document.documentElement;
          var rawCanvas = localStorage.getItem('ideogram:canvas-ui-prefs:v1');
          if (rawCanvas) {
            var parsedCanvas = JSON.parse(rawCanvas);
            if (parsedCanvas && (parsedCanvas.appearance === 'light' || parsedCanvas.appearance === 'dark')) {
              root.dataset.enAppearance = parsedCanvas.appearance;
            }
          }
          var rawBoards = localStorage.getItem('ideogram:boards-ui-prefs:v1');
          if (rawBoards) {
            var parsedBoards = JSON.parse(rawBoards);
            var clamp = function (v, lo, hi) {
              return typeof v === 'number' && Number.isFinite(v)
                ? Math.max(lo, Math.min(hi, Math.round(v)))
                : null;
            };
            var leftPct = clamp(parsedBoards && parsedBoards.leftSplitPct, 14, 34);
            if (leftPct !== null) root.style.setProperty('--studio-boards-left-pct', leftPct + '%');
            var inspPct = clamp(parsedBoards && parsedBoards.inspectorRightSplitPct, 46, 82);
            if (inspPct !== null) root.style.setProperty('--studio-boards-inspector-pct', (100 - inspPct) + '%');
          }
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
    <script id="ideogram-boards-bootstrap" type="application/json">${bootstrapJson}</script>
    <script type="module" src="${scriptSrc}"></script>
  </body>
</html>`;
}

export async function renderGenerationsHtmlDocument(
  options?: RenderGenerationsDocumentOptions,
): Promise<string> {
  const [tokensCss, rendered] = await Promise.all([
    loadEnReveDefaultTokensCss(),
    renderGenerationsComponentMarkup(options?.bootstrap),
  ]);
  const studioThemeCss = getIdeogramStudioThemeCss();

  const scriptSrc = options?.clientScriptSrc ?? '/src/client/generations-main.ts';
  const extraHead = options?.extraHeadTags ?? '';
  const bootstrapJson = serializeBootstrapJson(options?.bootstrap);

  return `<!doctype html>
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}"${appearanceAttr(options?.initialAppearance)}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f5f6f8" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131416" />
    <meta
      name="description"
      content="Standalone Ideogram 4.6 Dev generations gallery across Form Studio, Canvas Studio, and Multi-Canvas Studio with expandable provenance and palette details."
    />
    <title>Ideogram 4.6 Dev Generations Gallery</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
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
    </style>
    ${extraHead}
  </head>
  <body>
    <div id="app">${rendered.markup}</div>
    <script id="ideogram-generations-bootstrap" type="application/json">${bootstrapJson}</script>
    <script type="module" src="${scriptSrc}"></script>
  </body>
</html>`;
}

export interface RenderCanvasProDocumentOptions {
  readonly bootstrap?: IdeogramCanvasProBootstrap;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
  readonly initialAppearance?: 'auto' | 'light' | 'dark';
}

export async function renderCanvasProComponentMarkup(
  bootstrap?: IdeogramCanvasProBootstrap,
): Promise<{ readonly markup: string; readonly renderedTags: readonly string[] }> {
  const [{ renderToString }, { canvasProRootTemplate }] = await Promise.all([
    import('@en-reve/ssr'),
    import('../components/define-canvas-pro.js'),
  ]);

  const tags = new Set<string>();
  const markup = await renderToString(canvasProRootTemplate(bootstrap), {
    onCustomElementRendered: (tagName: string) => tags.add(tagName),
  });

  return { markup, renderedTags: [...tags].sort() };
}

export async function renderCanvasProHtmlDocument(
  options?: RenderCanvasProDocumentOptions,
): Promise<string> {
  const [tokensCss, rendered] = await Promise.all([
    loadEnReveDefaultTokensCss(),
    renderCanvasProComponentMarkup(options?.bootstrap),
  ]);
  const studioThemeCss = getIdeogramStudioThemeCss();
  const scriptSrc = options?.clientScriptSrc ?? '/src/client/canvas-pro-main.ts';
  const extraHead = options?.extraHeadTags ?? '';
  const bootstrapJson = serializeBootstrapJson(options?.bootstrap);

  return `<!doctype html>
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}"${appearanceAttr(options?.initialAppearance)}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f5f6f8" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131416" />
    <meta name="description" content="Canvas Pro — full-bleed, artwork-first creative image composition studio." />
    <title>Ideogram Studio — Canvas Pro</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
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
    <script id="ideogram-canvas-pro-bootstrap" type="application/json">${bootstrapJson}</script>
    <script type="module" src="${scriptSrc}"></script>
  </body>
</html>`;
}

export async function renderBoardsProComponentMarkup(
  bootstrap?: IdeogramBoardsInitialBootstrap,
): Promise<{ readonly markup: string; readonly renderedTags: readonly string[] }> {
  const [{ renderToString }, { boardsProRootTemplate }] = await Promise.all([
    import('@en-reve/ssr'),
    import('../components/define-boards-pro.js'),
  ]);

  const tags = new Set<string>();
  const markup = await renderToString(boardsProRootTemplate(bootstrap), {
    onCustomElementRendered: (tagName: string) => tags.add(tagName),
  });

  return { markup, renderedTags: [...tags].sort() };
}

export async function renderBoardsProHtmlDocument(
  options?: RenderBoardsDocumentOptions,
): Promise<string> {
  const [tokensCss, rendered] = await Promise.all([
    loadEnReveDefaultTokensCss(),
    renderBoardsProComponentMarkup(options?.bootstrap),
  ]);
  const studioThemeCss = getIdeogramStudioThemeCss();
  const scriptSrc = options?.clientScriptSrc ?? '/src/client/boards-pro-main.ts';
  const extraHead = options?.extraHeadTags ?? '';
  const bootstrapJson = serializeBootstrapJson(options?.bootstrap);

  return `<!doctype html>
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}"${appearanceAttr(options?.initialAppearance)}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f5f6f8" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131416" />
    <meta name="description" content="Boards Pro — minimalist multi-frame creative tabletop for Make, Remix, Compare, and Learn." />
    <title>Ideogram Studio — Boards Pro</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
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
    <script id="ideogram-boards-pro-bootstrap" type="application/json">${bootstrapJson}</script>
    <script type="module" src="${scriptSrc}"></script>
  </body>
</html>`;
}

export interface RenderEvalsDocumentOptions {
  readonly bootstrap?: import('../state/ideogram-evals-store.js').IdeogramEvalsBootstrap;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
  readonly initialAppearance?: 'auto' | 'light' | 'dark';
}

export async function renderEvalsComponentMarkup(
  bootstrap?: import('../state/ideogram-evals-store.js').IdeogramEvalsBootstrap,
): Promise<{ readonly markup: string; readonly renderedTags: readonly string[] }> {
  const [{ renderToString }, { evalsRootTemplate }] = await Promise.all([
    import('@en-reve/ssr'),
    import('../components/define-evals.js'),
  ]);

  const tags = new Set<string>();
  const markup = await renderToString(evalsRootTemplate(bootstrap), {
    onCustomElementRendered: (tagName: string) => tags.add(tagName),
  });

  return { markup, renderedTags: [...tags].sort() };
}

export async function renderEvalsHtmlDocument(
  options?: RenderEvalsDocumentOptions,
): Promise<string> {
  const [tokensCss, rendered] = await Promise.all([
    loadEnReveDefaultTokensCss(),
    renderEvalsComponentMarkup(options?.bootstrap),
  ]);
  const studioThemeCss = getIdeogramStudioThemeCss();
  const scriptSrc = options?.clientScriptSrc ?? '/src/client/evals-main.ts';
  const extraHead = options?.extraHeadTags ?? '';
  const bootstrapJson = serializeBootstrapJson(options?.bootstrap);

  return `<!doctype html>
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}"${appearanceAttr(options?.initialAppearance)}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f5f6f8" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131416" />
    <meta name="description" content="Ideogram 4.6 Dev & ComfyUI Prompt Evaluation Workbench (pass@k, pass^k, Snapback, and Pro UX abstraction evals)." />
    <title>Ideogram Evals Workbench</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <style id="en-reve-default-tokens">${tokensCss}</style>
    <style id="en-reve-ideogram-studio-theme">${studioThemeCss}</style>
    <style>
      html, body, #app {
        margin: 0;
        padding: 0;
        inline-size: 100%;
        min-block-size: 100dvh;
        background: var(--en-color-canvas, Canvas);
        color: var(--en-color-text, CanvasText);
      }
    </style>
    ${extraHead}
  </head>
  <body>
    <div id="app">${rendered.markup}</div>
    <script id="ideogram-evals-bootstrap" type="application/json">${bootstrapJson}</script>
    <script type="module" src="${scriptSrc}"></script>
  </body>
</html>`;
}

export interface RenderHarvestDocumentOptions {
  readonly bootstrap?: HarvestInitialBootstrap;
  readonly clientScriptSrc?: string;
  readonly extraHeadTags?: string;
  readonly initialAppearance?: 'auto' | 'light' | 'dark';
}

export async function renderHarvestComponentMarkup(
  bootstrap?: HarvestInitialBootstrap,
): Promise<{ markup: string; renderedTags: string[] }> {
  const [{ renderToString }, { harvestRootTemplate }] = await Promise.all([
    import('@en-reve/ssr'),
    import('../components/define-harvest.js'),
  ]);

  const tags = new Set<string>();
  const markup = await renderToString(harvestRootTemplate(bootstrap), {
    onCustomElementRendered: (tagName: string) => tags.add(tagName),
  });

  return { markup, renderedTags: [...tags].sort() };
}

export async function renderHarvestHtmlDocument(
  options?: RenderHarvestDocumentOptions,
): Promise<string> {
  const [tokensCss, rendered] = await Promise.all([
    loadEnReveDefaultTokensCss(),
    renderHarvestComponentMarkup(options?.bootstrap),
  ]);
  const studioThemeCss = getIdeogramStudioThemeCss();
  const scriptSrc = options?.clientScriptSrc ?? '/src/client/harvest-main.ts';
  const extraHead = options?.extraHeadTags ?? '';
  const bootstrapJson = serializeBootstrapJson(options?.bootstrap);

  return `<!doctype html>
<html lang="en" data-en-theme="${IDEOGRAM_STUDIO_THEME_NAME}"${appearanceAttr(options?.initialAppearance)}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f5f6f8" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131416" />
    <meta name="description" content="Ideogram Harvest reference board, Stage 0 color/fingerprint extraction, and cross-image entity triage." />
    <title>Ideogram Harvest</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <style id="en-reve-default-tokens">${tokensCss}</style>
    <style id="en-reve-ideogram-studio-theme">${studioThemeCss}</style>
    <style>
      html, body, #app {
        margin: 0;
        padding: 0;
        inline-size: 100%;
        min-block-size: 100dvh;
        background: var(--en-color-canvas, Canvas);
        color: var(--en-color-text, CanvasText);
      }
    </style>
    ${extraHead}
  </head>
  <body>
    <div id="app">${rendered.markup}</div>
    <script id="ideogram-harvest-bootstrap" type="application/json">${bootstrapJson}</script>
    <script type="module" src="${scriptSrc}"></script>
  </body>
</html>`;
}
