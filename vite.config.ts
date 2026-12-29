import { resolve } from 'node:path';
import { createLogger, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import {
  incomingMessageToWebRequest,
  PayloadTooLargeError,
  resolveMaxBodyBytes,
  writeBridgeErrorResponse,
  writeWebResponseToServerResponse,
} from './src/server/node-bridge.js';

const SSR_PAGE_PATHS = new Set<string>([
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

function ideogramNetlifyEmulationPlugin(): Plugin {
  return {
    name: 'ideogram-netlify-functions-dev',
    configureServer(server) {
      if (server.httpServer) {
        let bootedOrchestrator: { markCleanShutdown: () => void } | null = null;
        server.httpServer.once('listening', () => {
          void server
            .ssrLoadModule('/src/server/api-handler.ts')
            .then((mod) => {
              const apiMod = mod as {
                bootLocalEvalOrchestratorIfEnabled?: typeof import('./src/server/api-handler.js').bootLocalEvalOrchestratorIfEnabled;
              };
              return apiMod.bootLocalEvalOrchestratorIfEnabled?.();
            })
            .then((orch) => {
              bootedOrchestrator = orch ?? null;
            })
            .catch(() => {});
        });
        server.httpServer.once('close', () => {
          bootedOrchestrator?.markCleanShutdown();
        });
      }

      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? '/';
        const pathname = rawUrl.split('?')[0] ?? '/';
        const isApi = pathname.startsWith('/api/');
        const isSsrPage = SSR_PAGE_PATHS.has(pathname);

        if (!isApi && !isSsrPage) {
          next();
          return;
        }

        try {
          const mod = (await server.ssrLoadModule('/src/server/api-handler.ts')) as {
            createIdeogramRequestHandler: typeof import('./src/server/api-handler.js').createIdeogramRequestHandler;
          };
          const handler = mod.createIdeogramRequestHandler({
            clientScriptSrc: '/src/client/main.ts',
            canvasClientScriptSrc: '/src/client/canvas-main.ts',
            boardsClientScriptSrc: '/src/client/boards-main.ts',
            generationsClientScriptSrc: '/src/client/generations-main.ts',
            canvasProClientScriptSrc: '/src/client/canvas-pro-main.ts',
            boardsProClientScriptSrc: '/src/client/boards-pro-main.ts',
            evalsClientScriptSrc: '/src/client/evals-main.ts',
            harvestClientScriptSrc: '/src/client/harvest-main.ts',
          });
          const maxBodyBytes = resolveMaxBodyBytes(pathname);
          const webReq = await incomingMessageToWebRequest(req, 'http://127.0.0.1:5173', {
            ...(maxBodyBytes !== undefined ? { maxBodyBytes } : {}),
            response: res,
          });
          const webRes = await handler(webReq);

          if (isSsrPage && (webRes.headers.get('content-type') ?? '').includes('text/html')) {
            const rawHtml = await webRes.text();
            const transformed = await server.transformIndexHtml(rawUrl, rawHtml);
            res.statusCode = webRes.status;
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.end(transformed);
            return;
          }

          await writeWebResponseToServerResponse(webRes, res);
        } catch (error) {
          if (error instanceof PayloadTooLargeError) {
            writeBridgeErrorResponse(error, res);
            return;
          }
          next(error);
        }
      });
    },
  };
}

const baseLogger = createLogger();
const customLogger = {
  ...baseLogger,
  warnOnce(msg: string, options?: Parameters<typeof baseLogger.warnOnce>[1]) {
    if (
      msg.includes('points to missing source files') &&
      (msg.includes('node_modules/@en-reve/') || msg.includes('node_modules\\@en-reve\\'))
    ) {
      return;
    }
    baseLogger.warnOnce(msg, options);
  },
};

export default defineConfig({
  customLogger,
  plugins: [ideogramNetlifyEmulationPlugin()],
  server: {
    watch: {
      ignored: [
        '**/evals-fixtures/.eval-runtime/**',
        '**/evals-fixtures/.derived-cache/**',
        '**/evals-results/**',
      ],
    },
  },
  build: {
    outDir: 'dist/client',
    manifest: true,
    target: 'es2023',
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        canvas: resolve(import.meta.dirname, 'canvas.html'),
        boards: resolve(import.meta.dirname, 'boards.html'),
        generations: resolve(import.meta.dirname, 'generations.html'),
        canvasPro: resolve(import.meta.dirname, 'canvas-pro.html'),
        boardsPro: resolve(import.meta.dirname, 'boards-pro.html'),
        evals: resolve(import.meta.dirname, 'evals.html'),
        harvest: resolve(import.meta.dirname, 'harvest.html'),
      },
    },
  },
  ssr: {
    noExternal: [/^@en-reve\//],
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15000,
  },
});
