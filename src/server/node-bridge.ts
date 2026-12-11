import type { IncomingMessage, ServerResponse } from 'node:http';

export async function incomingMessageToWebRequest(
  req: IncomingMessage,
  defaultOrigin = 'http://127.0.0.1:4321',
): Promise<Request> {
  const host = req.headers.host;
  const protocol = 'http';
  const origin = host ? `${protocol}://${host}` : defaultOrigin;
  const url = new URL(req.url ?? '/', origin);
  const method = (req.method ?? 'GET').toUpperCase();

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else if (typeof value === 'string') {
      headers.set(key, value);
    }
  }

  let body: Uint8Array<ArrayBuffer> | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const merged = Buffer.concat(chunks);
    body = new Uint8Array(merged.byteLength);
    body.set(merged);
  }

  return new Request(url.href, {
    method,
    headers,
    ...(body ? { body } : {}),
  });
}

export async function writeWebResponseToServerResponse(
  webResponse: Response,
  res: ServerResponse,
): Promise<void> {
  res.statusCode = webResponse.status;
  webResponse.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });

  if (!webResponse.body) {
    res.end();
    return;
  }

  const buffer = Buffer.from(await webResponse.arrayBuffer());
  res.end(buffer);
}
