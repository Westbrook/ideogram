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
        boardsClientScriptSrc: assets.boardsClientScriptSrc,
        boardsExtraHeadTags: assets.boardsExtraHeadTags,
        generationsClientScriptSrc: assets.generationsClientScriptSrc,
        generationsExtraHeadTags: assets.generationsExtraHeadTags,
        canvasProClientScriptSrc: assets.canvasProClientScriptSrc,
        canvasProExtraHeadTags: assets.canvasProExtraHeadTags,
        boardsProClientScriptSrc: assets.boardsProClientScriptSrc,
        boardsProExtraHeadTags: assets.boardsProExtraHeadTags,
        evalsClientScriptSrc: assets.evalsClientScriptSrc,
        evalsExtraHeadTags: assets.evalsExtraHeadTags,
        harvestClientScriptSrc: assets.harvestClientScriptSrc,
        harvestExtraHeadTags: assets.harvestExtraHeadTags,
        enableAsyncVisionQueue: false,
        enableLocalEvalQueue: false,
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
  path: [
    '/',
    '/canvas',
    '/canvas.html',
    '/boards',
    '/boards.html',
    '/canvas-pro',
    '/canvas-pro.html',
    '/boards-pro',
    '/boards-pro.html',
    '/elements',
    '/elements.html',
    '/generations',
    '/generations.html',
    '/evals',
    '/evals.html',
    '/harvest',
    '/harvest.html',
  ],
};
