import type { Config } from '@netlify/functions';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';

const handler = createIdeogramRequestHandler({
  enableAsyncVisionQueue: false,
  enableLocalEvalQueue: false,
});

export default async function netlifyApiHandler(request: Request): Promise<Response> {
  return handler(request);
}

export const config: Config = {
  path: ['/api/*'],
};
