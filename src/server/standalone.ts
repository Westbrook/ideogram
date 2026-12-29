import { readFile, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bootLocalEvalOrchestratorIfEnabled,
  createIdeogramRequestHandler,
  type IdeogramServerOptions,
} from './api-handler.js';
import {
  incomingMessageToWebRequest,
  resolveMaxBodyBytes,
  writeBridgeErrorResponse,
  writeWebResponseToServerResponse,
} from './node-bridge.js';

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

interface ViteManifestEntry {
  readonly file: string;
  readonly css?: readonly string[];
  readonly imports?: readonly string[];
  readonly isEntry?: boolean;
}

function collectEntryCssLinks(
  manifest: Readonly<Record<string, ViteManifestEntry>>,
  entry: ViteManifestEntry,
): string {
  const seenCss = new Set<string>();
  const visitedChunks = new Set<string>();

  const walk = (item: ViteManifestEntry) => {
    for (const href of item.css ?? []) {
      seenCss.add(href);
    }
    for (const importedKey of item.imports ?? []) {
      if (visitedChunks.has(importedKey)) continue;
      visitedChunks.add(importedKey);
      const child = manifest[importedKey];
      if (child) walk(child);
    }
  };

  walk(entry);
  return [...seenCss].map((href) => `<link rel="stylesheet" href="/${href}" />`).join('\n    ');
}

export async function resolveBuiltClientAssets(clientDistDir: string): Promise<{
  readonly clientScriptSrc: string;
  readonly extraHeadTags: string;
  readonly canvasClientScriptSrc: string;
  readonly canvasExtraHeadTags: string;
  readonly boardsClientScriptSrc: string;
  readonly boardsExtraHeadTags: string;
  readonly generationsClientScriptSrc: string;
  readonly generationsExtraHeadTags: string;
  readonly canvasProClientScriptSrc: string;
  readonly canvasProExtraHeadTags: string;
  readonly boardsProClientScriptSrc: string;
  readonly boardsProExtraHeadTags: string;
  readonly evalsClientScriptSrc: string;
  readonly evalsExtraHeadTags: string;
  readonly harvestClientScriptSrc: string;
  readonly harvestExtraHeadTags: string;
}> {
  const candidates = [
    resolve(clientDistDir, '.vite/manifest.json'),
    resolve(clientDistDir, 'manifest.json'),
  ];

  for (const manifestPath of candidates) {
    try {
      const raw = await readFile(manifestPath, 'utf8');
      const manifest = JSON.parse(raw) as Record<string, ViteManifestEntry>;
      const mainEntry =
        manifest['index.html'] ??
        manifest['src/client/main.ts'] ??
        Object.values(manifest).find((item) => item.isEntry);

      const canvasEntry = manifest['canvas.html'] ?? manifest['src/client/canvas-main.ts'];
      const boardsEntry = manifest['boards.html'] ?? manifest['src/client/boards-main.ts'];
      const generationsEntry =
        manifest['generations.html'] ?? manifest['src/client/generations-main.ts'];
      const canvasProEntry =
        manifest['canvas-pro.html'] ?? manifest['src/client/canvas-pro-main.ts'];
      const boardsProEntry =
        manifest['boards-pro.html'] ?? manifest['src/client/boards-pro-main.ts'];
      const evalsEntry = manifest['evals.html'] ?? manifest['src/client/evals-main.ts'];
      const harvestEntry = manifest['harvest.html'] ?? manifest['src/client/harvest-main.ts'];

      if (mainEntry) {
        return {
          clientScriptSrc: `/${mainEntry.file}`,
          extraHeadTags: collectEntryCssLinks(manifest, mainEntry),
          canvasClientScriptSrc: canvasEntry
            ? `/${canvasEntry.file}`
            : '/src/client/canvas-main.ts',
          canvasExtraHeadTags: canvasEntry ? collectEntryCssLinks(manifest, canvasEntry) : '',
          boardsClientScriptSrc: boardsEntry
            ? `/${boardsEntry.file}`
            : '/src/client/boards-main.ts',
          boardsExtraHeadTags: boardsEntry ? collectEntryCssLinks(manifest, boardsEntry) : '',
          generationsClientScriptSrc: generationsEntry
            ? `/${generationsEntry.file}`
            : '/src/client/generations-main.ts',
          generationsExtraHeadTags: generationsEntry
            ? collectEntryCssLinks(manifest, generationsEntry)
            : '',
          canvasProClientScriptSrc: canvasProEntry
            ? `/${canvasProEntry.file}`
            : '/src/client/canvas-pro-main.ts',
          canvasProExtraHeadTags: canvasProEntry
            ? collectEntryCssLinks(manifest, canvasProEntry)
            : '',
          boardsProClientScriptSrc: boardsProEntry
            ? `/${boardsProEntry.file}`
            : '/src/client/boards-pro-main.ts',
          boardsProExtraHeadTags: boardsProEntry
            ? collectEntryCssLinks(manifest, boardsProEntry)
            : '',
          evalsClientScriptSrc: evalsEntry ? `/${evalsEntry.file}` : '/src/client/evals-main.ts',
          evalsExtraHeadTags: evalsEntry ? collectEntryCssLinks(manifest, evalsEntry) : '',
          harvestClientScriptSrc: harvestEntry
            ? `/${harvestEntry.file}`
            : '/src/client/harvest-main.ts',
          harvestExtraHeadTags: harvestEntry ? collectEntryCssLinks(manifest, harvestEntry) : '',
        };
      }
    } catch {
      // Try next candidate or fall back to dev script URLs.
    }
  }

  return {
    clientScriptSrc: '/src/client/main.ts',
    extraHeadTags: '',
    canvasClientScriptSrc: '/src/client/canvas-main.ts',
    canvasExtraHeadTags: '',
    boardsClientScriptSrc: '/src/client/boards-main.ts',
    boardsExtraHeadTags: '',
    generationsClientScriptSrc: '/src/client/generations-main.ts',
    generationsExtraHeadTags: '',
    canvasProClientScriptSrc: '/src/client/canvas-pro-main.ts',
    canvasProExtraHeadTags: '',
    boardsProClientScriptSrc: '/src/client/boards-pro-main.ts',
    boardsProExtraHeadTags: '',
    evalsClientScriptSrc: '/src/client/evals-main.ts',
    evalsExtraHeadTags: '',
    harvestClientScriptSrc: '/src/client/harvest-main.ts',
    harvestExtraHeadTags: '',
  };
}

export interface StandaloneServerConfig extends IdeogramServerOptions {
  readonly port?: number;
  readonly host?: string;
  readonly clientDistDir?: string;
}

const SSR_HTML_PATHS = new Set<string>([
  '/',
  '/index.html',
  '/canvas',
  '/canvas/',
  '/canvas.html',
  '/boards',
  '/boards/',
  '/boards.html',
  '/canvas-pro',
  '/canvas-pro/',
  '/canvas-pro.html',
  '/boards-pro',
  '/boards-pro/',
  '/boards-pro.html',
  '/elements',
  '/elements/',
  '/elements.html',
  '/generations',
  '/generations/',
  '/generations.html',
  '/evals',
  '/evals/',
  '/evals.html',
  '/harvest',
  '/harvest/',
  '/harvest.html',
]);

export async function startIdeogramNodeServer(config?: StandaloneServerConfig): Promise<{
  readonly server: Server;
  readonly port: number;
  readonly url: string;
  readonly close: () => Promise<void>;
}> {
  const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
  const clientDistDir = config?.clientDistDir ?? resolve(projectRoot, 'dist/client');
  const assets = await resolveBuiltClientAssets(clientDistDir);

  const handler = createIdeogramRequestHandler({
    ...config,
    clientScriptSrc: config?.clientScriptSrc ?? assets.clientScriptSrc,
    extraHeadTags: config?.extraHeadTags ?? assets.extraHeadTags,
    canvasClientScriptSrc: config?.canvasClientScriptSrc ?? assets.canvasClientScriptSrc,
    canvasExtraHeadTags: config?.canvasExtraHeadTags ?? assets.canvasExtraHeadTags,
    boardsClientScriptSrc: config?.boardsClientScriptSrc ?? assets.boardsClientScriptSrc,
    boardsExtraHeadTags: config?.boardsExtraHeadTags ?? assets.boardsExtraHeadTags,
    generationsClientScriptSrc:
      config?.generationsClientScriptSrc ?? assets.generationsClientScriptSrc,
    generationsExtraHeadTags: config?.generationsExtraHeadTags ?? assets.generationsExtraHeadTags,
    canvasProClientScriptSrc: config?.canvasProClientScriptSrc ?? assets.canvasProClientScriptSrc,
    canvasProExtraHeadTags: config?.canvasProExtraHeadTags ?? assets.canvasProExtraHeadTags,
    boardsProClientScriptSrc: config?.boardsProClientScriptSrc ?? assets.boardsProClientScriptSrc,
    boardsProExtraHeadTags: config?.boardsProExtraHeadTags ?? assets.boardsProExtraHeadTags,
    evalsClientScriptSrc: config?.evalsClientScriptSrc ?? assets.evalsClientScriptSrc,
    evalsExtraHeadTags: config?.evalsExtraHeadTags ?? assets.evalsExtraHeadTags,
    harvestClientScriptSrc: config?.harvestClientScriptSrc ?? assets.harvestClientScriptSrc,
    harvestExtraHeadTags: config?.harvestExtraHeadTags ?? assets.harvestExtraHeadTags,
  });

  const host = config?.host ?? '127.0.0.1';
  const requestedPort = config?.port ?? Number.parseInt(process.env.PORT ?? '4321', 10);

  const server = createServer(async (req, res) => {
    try {
      const rawUrl = new URL(
        req.url ?? '/',
        `http://${req.headers.host ?? `${host}:${requestedPort}`}`,
      );
      const method = (req.method ?? 'GET').toUpperCase();

      // Serve static built assets from dist/client when not SSR pages or /api/*
      if (
        (method === 'GET' || method === 'HEAD') &&
        !SSR_HTML_PATHS.has(rawUrl.pathname) &&
        !rawUrl.pathname.startsWith('/api/')
      ) {
        const safeRel = normalize(rawUrl.pathname).replace(/^(\.\.(\/|\\|$))+/, '');
        const candidatePath = join(clientDistDir, safeRel);
        if (candidatePath.startsWith(clientDistDir)) {
          try {
            const fileStat = await stat(candidatePath);
            if (fileStat.isFile()) {
              const ext = extname(candidatePath).toLowerCase();
              const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
              const bytes = await readFile(candidatePath);
              res.statusCode = 200;
              res.setHeader('Content-Type', contentType);
              res.setHeader('Cache-Control', 'public, max-age=3600');
              res.end(method === 'HEAD' ? undefined : bytes);
              return;
            }
          } catch {
            // Fall through to application handler.
          }
        }
      }

      const maxBodyBytes = resolveMaxBodyBytes(rawUrl.pathname);
      const webReq = await incomingMessageToWebRequest(req, `http://${host}:${requestedPort}`, {
        ...(maxBodyBytes !== undefined ? { maxBodyBytes } : {}),
        response: res,
      });
      const webRes = await handler(webReq);
      await writeWebResponseToServerResponse(webRes, res);
    } catch (error) {
      writeBridgeErrorResponse(error, res);
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(requestedPort, host, () => resolveListen());
  });

  const evalOrchestrator = await bootLocalEvalOrchestratorIfEnabled(config);

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : requestedPort;
  const url = `http://${host}:${actualPort}`;

  const close = () =>
    new Promise<void>((resolveClose, rejectClose) => {
      evalOrchestrator?.markCleanShutdown();
      server.close((err) => (err ? rejectClose(err) : resolveClose()));
    });

  return {
    server,
    port: actualPort,
    url,
    close,
  };
}

// Run directly when executed via `node src/server/standalone.ts`
const isDirectEntry =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  startIdeogramNodeServer().then(({ url, close }) => {
    const shutdown = () => {
      void close().finally(() => process.exit(0));
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    console.log(
      `Ideogram 4.6 Dev Studio server listening at ${url} (Canvas Studio: ${url}/canvas)`,
    );
  });
}
