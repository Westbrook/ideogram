import type { IncomingMessage, ServerResponse } from 'node:http';

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413 as const;
  readonly code = 'payload_too_large' as const;

  constructor(maxBodyBytes: number) {
    super(`Request body exceeded ${maxBodyBytes} bytes.`);
    this.name = 'PayloadTooLargeError';
  }
}

export interface IncomingRequestBridgeOptions {
  readonly maxBodyBytes?: number;
  readonly response?: ServerResponse;
}

const SIXTEEN_MIB = 16 * 1024 * 1024;
const ONE_TWENTY_EIGHT_KIB = 128 * 1024;

/**
 * Shared request body-size cap policy consumed by both `vite.config.ts` and `src/server/standalone.ts`.
 */
export function resolveMaxBodyBytes(pathname: string): number | undefined {
  if (
    pathname.startsWith('/api/vision/') ||
    pathname === '/api/harvest/derive-reference' ||
    (pathname.startsWith('/api/evals/runs/') && pathname.endsWith('/artifacts'))
  ) {
    return SIXTEEN_MIB;
  }
  if (
    pathname === '/api/ollama/merge-seed' ||
    pathname === '/api/ollama/expand-reference-prompt' ||
    pathname === '/api/evals/reference-probe' ||
    pathname === '/api/evals/vram-handoff'
  ) {
    return ONE_TWENTY_EIGHT_KIB;
  }
  return undefined;
}

export async function incomingMessageToWebRequest(
  req: IncomingMessage,
  defaultOrigin = 'http://127.0.0.1:4321',
  options?: IncomingRequestBridgeOptions,
): Promise<Request> {
  const host = req.headers.host;
  const protocol = 'http';
  const origin = host ? `${protocol}://${host}` : defaultOrigin;
  const url = new URL(req.url ?? '/', origin);
  const method = (req.method ?? 'GET').toUpperCase();
  const maxBodyBytes = options?.maxBodyBytes;
  const res = options?.response;

  const disconnectController = new AbortController();
  const abortIfDisconnected = (): void => {
    if (!disconnectController.signal.aborted) {
      disconnectController.abort();
    }
  };
  req.on('aborted', abortIfDisconnected);
  if (res) {
    res.on('close', () => {
      if (!res.writableEnded) {
        abortIfDisconnected();
      }
    });
  }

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
    if (typeof maxBodyBytes === 'number' && maxBodyBytes > 0) {
      const contentLengthHeader = req.headers['content-length'];
      if (typeof contentLengthHeader === 'string') {
        const declared = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(declared) && declared > maxBodyBytes) {
          req.destroy();
          throw new PayloadTooLargeError(maxBodyBytes);
        }
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (typeof maxBodyBytes === 'number' && maxBodyBytes > 0 && totalBytes > maxBodyBytes) {
        req.destroy();
        throw new PayloadTooLargeError(maxBodyBytes);
      }
      chunks.push(buf);
    }
    const merged = Buffer.concat(chunks);
    body = new Uint8Array(merged.byteLength);
    body.set(merged);
  }

  return new Request(url.href, {
    method,
    headers,
    signal: disconnectController.signal,
    ...(body ? { body } : {}),
  });
}

export function writeBridgeErrorResponse(error: unknown, res: ServerResponse): void {
  if (res.headersSent || res.writableEnded) return;
  if (error instanceof PayloadTooLargeError) {
    res.statusCode = 413;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        code: error.code,
        message: error.message,
      }),
    );
    return;
  }
  res.statusCode = 500;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(
    JSON.stringify({
      code: 'internal_error',
      message: error instanceof Error ? error.message : 'Internal server error.',
    }),
  );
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
