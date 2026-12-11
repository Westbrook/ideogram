import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import {
  incomingMessageToWebRequest,
  writeWebResponseToServerResponse,
} from './src/server/node-bridge.js';

function ideogramNetlifyEmulationPlugin(): Plugin {
  return {
    name: 'ideogram-netlify-functions-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? '/';
        const pathname = rawUrl.split('?')[0] ?? '/';
        const isApi = pathname.startsWith('/api/');
        const isRoot = pathname === '/' || pathname === '/index.html';

        if (!isApi && !isRoot) {
          next();
          return;
        }

        try {
          const mod = (await server.ssrLoadModule('/src/server/api-handler.ts')) as {
            createIdeogramRequestHandler: typeof import('./src/server/api-handler.js').createIdeogramRequestHandler;
          };
          const handler = mod.createIdeogramRequestHandler({
            clientScriptSrc: '/src/client/main.ts',
          });
          const webReq = await incomingMessageToWebRequest(req, 'http://127.0.0.1:5173');
          const webRes = await handler(webReq);

          if (isRoot && (webRes.headers.get('content-type') ?? '').includes('text/html')) {
            const rawHtml = await webRes.text();
            const transformed = await server.transformIndexHtml(rawUrl, rawHtml);
            res.statusCode = webRes.status;
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.end(transformed);
            return;
          }

          await writeWebResponseToServerResponse(webRes, res);
        } catch (error) {
          next(error);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [ideogramNetlifyEmulationPlugin()],
  build: {
    outDir: 'dist/client',
    manifest: true,
    target: 'es2023',
  },
  ssr: {
    noExternal: [/^@en-reve\//],
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
