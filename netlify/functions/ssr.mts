import { resolve } from 'node:path';
import type { Config } from '@netlify/functions';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { resolveBuiltClientAssets } from '../../src/server/standalone.js';

let cachedHandlerPromise: Promise<(request: Request) => Promise<Response>> | undefined;

async function getHandler() {
  if (!cachedHandlerPromise) {
    cachedHandlerPromise = (async () => {
      const assets = await resolveBuiltClientAssets(resolve(process.cwd(), 'dist/client'));
      return createIdeogramRequestHandler({
        clientScriptSrc: assets.clientScriptSrc,
        extraHeadTags: assets.extraHeadTags,
        canvasClientScriptSrc: assets.canvasClientScriptSrc,
        canvasExtraHeadTags: assets.canvasExtraHeadTags,
      });
    })();
  }
  return cachedHandlerPromise;
}

export default async function netlifySsrHandler(request: Request): Promise<Response> {
  const handler = await getHandler();
  return handler(request);
}

export const config: Config = {
  path: ['/', '/canvas', '/canvas.html'],
};
