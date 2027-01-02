import { createServer, type Server } from 'node:http';

// Valid 1x1 opaque terracotta RGBA PNG binary fixture
export const MOCK_COMFY_TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x38, 0x53, 0x66, 0xf7,
  0x1f, 0x00, 0x06, 0x12, 0x02, 0x80, 0x92, 0x82, 0xb5, 0x8d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

export interface MockComfySubmittedPrompt {
  readonly promptId: string;
  readonly graph: Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  readonly authHeader: string | null;
}

export interface MockComfyExtractedSubmission {
  readonly model: string;
  readonly prompt: string;
  readonly width: number;
  readonly height: number;
  readonly steps: number;
  readonly seed: number;
}

export function extractComfyPromptSubmission(
  graph: MockComfySubmittedPrompt['graph'],
): MockComfyExtractedSubmission {
  const unet = graph['1']?.inputs ?? {};
  const clipEncode = graph['9']?.inputs ?? {};
  const noise = graph['11']?.inputs ?? {};
  const scheduler = graph['15']?.inputs ?? {};
  return {
    model: String(unet.unet_name ?? ''),
    prompt: String(clipEncode.text ?? ''),
    width: Number(scheduler.width ?? 0),
    height: Number(scheduler.height ?? 0),
    steps: Number(scheduler.steps ?? 0),
    seed: Number(noise.noise_seed ?? 0),
  };
}

export interface MockComfyUiOptions {
  readonly jobIdPrefix?: string;
  readonly diffusionModel?: string;
  readonly textEncoder?: string;
  readonly vae?: string;
  readonly lora?: string;
  readonly pngBytes?: Uint8Array;
  /** Number of /history polls per job that return empty (in-progress) before completing. */
  readonly pendingPollsBeforeDone?: number;
  /** If true, /system_stats and /object_info return 503 (simulates offline/unavailable ComfyUI). */
  readonly offline?: boolean;
}

const DEFAULT_DIFFUSION_MODEL = 'ideogram_4.6_int8_convrot.safetensors';
const DEFAULT_TEXT_ENCODER = 'qwen3vl_8b_int8_convrot.safetensors';
const DEFAULT_VAE = 'flux2-vae.safetensors';
const DEFAULT_LORA = 'qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors';

function buildObjectInfoResponse(
  nodeName: string,
  options: MockComfyUiOptions,
): Record<string, unknown> | null {
  const diffusionModel = options.diffusionModel ?? DEFAULT_DIFFUSION_MODEL;
  const textEncoder = options.textEncoder ?? DEFAULT_TEXT_ENCODER;
  const vae = options.vae ?? DEFAULT_VAE;
  const lora = options.lora ?? DEFAULT_LORA;

  switch (nodeName) {
    case 'UNETLoader':
      return {
        UNETLoader: { input: { required: { unet_name: [[diffusionModel]] } } },
      };
    case 'CLIPLoader':
      return {
        CLIPLoader: { input: { required: { clip_name: [[textEncoder]] } } },
      };
    case 'VAELoader':
      return {
        VAELoader: { input: { required: { vae_name: [[vae]] } } },
      };
    case 'LoraLoader':
      return {
        LoraLoader: { input: { required: { lora_name: [[lora]] } } },
      };
    case 'Ideogram4Scheduler':
    case 'ReferenceMultiLatent':
    case 'Ideogram46Snapback':
    case 'Ideogram46MagicPrompt':
      return { [nodeName]: { input: { required: {} } } };
    default:
      return null;
  }
}

export interface MockComfyUiController {
  readonly fetchImpl: typeof fetch;
  readonly submittedPrompts: MockComfySubmittedPrompt[];
  readonly authHeaders: Array<string | null>;
  reset(): void;
}

export function createMockComfyUiFetch(options: MockComfyUiOptions = {}): MockComfyUiController {
  const prefix = options.jobIdPrefix ?? 'prompt_mock';
  const pngBytes = options.pngBytes ?? MOCK_COMFY_TINY_PNG;
  const pendingPollsBeforeDone = options.pendingPollsBeforeDone ?? 0;

  let seq = 0;
  const submittedPrompts: MockComfySubmittedPrompt[] = [];
  const authHeaders: Array<string | null> = [];
  const pollCounts = new Map<string, number>();
  const completedIds = new Set<string>();

  const fetchImpl: typeof fetch = async (input, init) => {
    const reqUrl = new URL(typeof input === 'string' ? input : input.toString());
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    const authHeader = headers.get('authorization');
    authHeaders.push(authHeader);

    if (options.offline) {
      return new Response(JSON.stringify({ error: 'ComfyUI offline' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (method === 'GET' && reqUrl.pathname === '/system_stats') {
      return new Response(JSON.stringify({ system: { comfyui_version: '0.48.0' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (method === 'GET' && reqUrl.pathname.startsWith('/object_info/')) {
      const nodeName = decodeURIComponent(reqUrl.pathname.slice('/object_info/'.length));
      const payload = buildObjectInfoResponse(nodeName, options);
      if (!payload) {
        return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (method === 'POST' && reqUrl.pathname === '/upload/image') {
      return new Response(
        JSON.stringify({ name: 'uploaded_ref.png', subfolder: '', type: 'input' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (method === 'POST' && reqUrl.pathname === '/prompt') {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const parsed = JSON.parse(rawBody) as { prompt?: MockComfySubmittedPrompt['graph'] };
      seq += 1;
      const promptId = `${prefix}_${seq}`;
      submittedPrompts.push({
        promptId,
        graph: parsed.prompt ?? {},
        authHeader,
      });
      pollCounts.set(promptId, 0);
      return new Response(JSON.stringify({ prompt_id: promptId }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (method === 'GET' && reqUrl.pathname.startsWith('/history/')) {
      const promptId = decodeURIComponent(reqUrl.pathname.slice('/history/'.length));
      const count = (pollCounts.get(promptId) ?? 0) + 1;
      pollCounts.set(promptId, count);

      if (count <= pendingPollsBeforeDone) {
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      completedIds.add(promptId);
      return new Response(
        JSON.stringify({
          [promptId]: {
            status: { status_str: 'success', completed: true, messages: [] },
            outputs: {
              '18': {
                images: [
                  {
                    filename: `${promptId}.png`,
                    subfolder: '',
                    type: 'output',
                  },
                ],
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (method === 'GET' && reqUrl.pathname === '/queue') {
      const active = submittedPrompts
        .filter((p) => !completedIds.has(p.promptId))
        .map((p, idx) => [idx + 1, p.promptId]);
      return new Response(
        JSON.stringify({
          queue_running: active.slice(0, 1),
          queue_pending: active.slice(1),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (method === 'GET' && reqUrl.pathname === '/view') {
      return new Response(new Uint8Array(pngBytes), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }

    if (method === 'POST' && (reqUrl.pathname === '/free' || reqUrl.pathname === '/interrupt')) {
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    return new Response('Not Found', { status: 404 });
  };

  return {
    fetchImpl,
    submittedPrompts,
    authHeaders,
    reset() {
      seq = 0;
      submittedPrompts.length = 0;
      authHeaders.length = 0;
      pollCounts.clear();
      completedIds.clear();
    },
  };
}

export interface MockComfyUiServerHandle {
  readonly server: Server;
  readonly baseUrl: string;
  readonly port: number;
  readonly submittedPrompts: MockComfySubmittedPrompt[];
  reset(): void;
  close(): Promise<void>;
}

export async function startMockComfyUiServer(
  options: MockComfyUiOptions = {},
): Promise<MockComfyUiServerHandle> {
  const controller = createMockComfyUiFetch(options);

  const server = createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : undefined;
    const headers: Record<string, string> = {};
    if (req.headers.authorization) {
      headers.authorization = req.headers.authorization;
    }
    if (req.headers['content-type']) {
      headers['content-type'] = req.headers['content-type'];
    }

    const response = await controller.fetchImpl(url.toString(), {
      method,
      headers,
      ...(method !== 'GET' && method !== 'HEAD' && body !== undefined ? { body } : {}),
    });

    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    const out = Buffer.from(await response.arrayBuffer());
    res.end(out);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    submittedPrompts: controller.submittedPrompts,
    reset: () => controller.reset(),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
