/**
 * Shared NDJSON / Ollama stream reader that works across every Node, Vite, undici,
 * and Web Fetch `Response` implementation:
 *   1. Web `ReadableStream` (`body.getReader()`)
 *   2. Node / polyfill async iterables (`body[Symbol.asyncIterator]()`)
 *   3. Buffered fallback (`response.text()`)
 *
 * Centralizes stream consumption so callers never assume `response.body.getReader` exists.
 */
export async function readNdjsonResponseLines(
  response: Response,
  onLine: (line: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = '';

  const pushChunk = (value: unknown): void => {
    if (typeof value === 'string') {
      buffer += value;
    } else if (value instanceof Uint8Array) {
      buffer += decoder.decode(value, { stream: true });
    } else if (ArrayBuffer.isView(value)) {
      buffer += decoder.decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), {
        stream: true,
      });
    } else if (value !== null && value !== undefined) {
      buffer += String(value);
    }

    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      onLine(line);
    }
  };

  const body = response.body as unknown;
  if (body && typeof (body as { getReader?: unknown }).getReader === 'function') {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      pushChunk(value);
    }
  } else if (
    body &&
    typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  ) {
    for await (const chunk of body as AsyncIterable<unknown>) {
      pushChunk(chunk);
    }
  } else if (typeof response.text === 'function') {
    pushChunk(await response.text());
  } else {
    throw new Error('Response body is not readable as a stream or text.');
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    onLine(buffer);
  }
}
