import { parse } from 'parse5';
import { describe, expect, it } from 'vitest';
import { serializeDraftToFormData } from '../../src/form/ideogram-form-codec.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { renderStudioComponentMarkup } from '../../src/server/ssr-entry.js';
import { createFocusedPhotoStudioDraft } from '../../src/state/ideogram-presets.js';

const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

interface Parse5Node {
  readonly nodeName: string;
  readonly tagName?: string;
  readonly attrs?: readonly { readonly name: string; readonly value: string }[];
  readonly childNodes?: readonly Parse5Node[];
  readonly content?: Parse5Node;
}

function collectShadowRootModes(node: Parse5Node, found: string[] = []): string[] {
  if (node.tagName === 'template' && node.attrs) {
    const modeAttr = node.attrs.find((a) => a.name === 'shadowrootmode');
    if (modeAttr) {
      found.push(modeAttr.value);
    }
  }
  for (const child of node.childNodes ?? []) {
    collectShadowRootModes(child, found);
  }
  if (node.content) {
    collectShadowRootModes(node.content, found);
  }
  return found;
}

describe('Lit SSR + Declarative Shadow DOM & DiffusionBear Form Server contracts', () => {
  it('renders Declarative Shadow DOM templates for Ideogram Studio and en-reve elements on the server', async () => {
    const rendered = await renderStudioComponentMarkup();

    expect(rendered.renderedTags.includes('ideogram-studio-app')).toBe(true);
    expect(rendered.renderedTags.includes('ideogram-prompt-form')).toBe(true);
    expect(rendered.renderedTags.includes('ideogram-inspector-panel')).toBe(true);
    expect(rendered.renderedTags.includes('ideogram-budget-meter')).toBe(true);
    expect(rendered.renderedTags.includes('en-button')).toBe(true);
    expect(rendered.renderedTags.includes('en-select')).toBe(true);
    expect(rendered.renderedTags.includes('en-textarea')).toBe(true);
    expect(rendered.renderedTags.includes('en-color-field')).toBe(true);

    const ast = parse(rendered.markup) as unknown as Parse5Node;
    const shadowModes = collectShadowRootModes(ast);
    expect(shadowModes.length).toBeGreaterThan(15);
    expect(shadowModes.every((mode) => mode === 'open')).toBe(true);
  });

  it('accepts multipart/form-data generation requests, retries HTTP 429, strips extended fields, and returns full introspection', async () => {
    let generateAttempts = 0;
    let pollCalls = 0;
    const capturedBodies: Record<string, unknown>[] = [];
    let capturedAuthHeader: string | null = null;

    const mockFetch: typeof fetch = async (input, init) => {
      const reqUrl = new URL(typeof input === 'string' ? input : input.toString());
      const headers = new Headers(init?.headers);
      capturedAuthHeader = headers.get('authorization');

      if (reqUrl.pathname === '/api/models') {
        return new Response(
          JSON.stringify([
            {
              id: 'ideogram-4.6-dev-fp8',
              label: 'Ideogram 4.6 Dev Q4 8.7B',
              installed: true,
              default_steps: 12,
              max_steps: 48,
              default_width: 1024,
              default_height: 1024,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (reqUrl.pathname === '/api/generate') {
        generateAttempts += 1;
        if (generateAttempts === 1) {
          return new Response(JSON.stringify({ detail: 'Queue busy' }), { status: 429 });
        }
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ job_id: 'job_test_42' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (reqUrl.pathname === '/api/jobs/job_test_42') {
        pollCalls += 1;
        if (pollCalls === 1) {
          return new Response(
            JSON.stringify({
              status: 'running',
              progress: { step: 6, steps: 12, eta_seconds: 3.2 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            status: 'done',
            last_result: { id: 'img_ceramics_01', seed: 771234 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (reqUrl.pathname === '/api/images/img_ceramics_01/file') {
        return new Response(TINY_PNG_BYTES, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }

      return new Response('Not Found', { status: 404 });
    };

    const handler = createIdeogramRequestHandler({
      diffusionBear: {
        baseUrl: 'http://127.0.0.1:8001',
        apiKey: 'dbk_unit_test_token',
        fetchImpl: mockFetch,
        queueRetryDelayMs: 5,
        pollIntervalMs: 5,
      },
    });

    const draft = {
      ...createFocusedPhotoStudioDraft(),
      generation: {
        ...createFocusedPhotoStudioDraft().generation,
        seed: '771234',
        negativePrompt: 'extra limbs',
        renderingSpeed: 'QUALITY' as const,
      },
    };
    const formData = serializeDraftToFormData(draft, { wait: true });

    const response = await handler(
      new Request('http://127.0.0.1:4321/api/generate', {
        method: 'POST',
        body: formData,
        headers: { Accept: 'application/json' },
      }),
    );

    expect(response.status).toBe(200);
    expect(generateAttempts).toBe(2);
    expect(capturedAuthHeader).toBe('Bearer dbk_unit_test_token');

    // Verify DiffusionBear received strictly allowed keys (never base_model, magic_prompt, or cloud fields)
    const capturedGenerateBody = capturedBodies[0];
    expect(capturedGenerateBody).toBeDefined();
    expect(Object.keys(capturedGenerateBody ?? {}).sort()).toEqual([
      'height',
      'model',
      'prompt',
      'seed',
      'steps',
      'width',
    ]);
    expect(capturedGenerateBody?.model).toBe('ideogram-4.6-dev-fp8');
    expect(capturedGenerateBody?.steps).toBe(12);
    expect(capturedGenerateBody?.seed).toBe(771234);

    const payload = (await response.json()) as {
      status: string;
      result: {
        imageId: string;
        seed: number;
        model: string;
        prettyPrompt: string;
        compactPrompt: string;
        imageUrl: string;
        stats: { elements: number };
      };
    };

    expect(payload.status).toBe('done');
    expect(payload.result.imageId).toBe('img_ceramics_01');
    expect(payload.result.seed).toBe(771234);
    expect(payload.result.model).toBe('ideogram-4.6-dev-fp8');
    expect(payload.result.stats.elements).toBe(3);

    const introspectedCaption = JSON.parse(payload.result.prettyPrompt) as Record<string, unknown>;
    expect(Object.keys(introspectedCaption)).toEqual([
      'high_level_description',
      'style_description',
      'compositional_deconstruction',
    ]);

    // Verify image proxy streams the PNG bytes cleanly
    const imageRes = await handler(
      new Request(`http://127.0.0.1:4321${payload.result.imageUrl}`, { method: 'GET' }),
    );
    expect(imageRes.status).toBe(200);
    expect(imageRes.headers.get('content-type')).toBe('image/png');
    const downloadedBytes = new Uint8Array(await imageRes.arrayBuffer());
    expect(downloadedBytes.byteLength).toBe(TINY_PNG_BYTES.byteLength);
  });

  it('serves SSR /harvest with Declarative Shadow DOM and guards /api/vision/queue/control', async () => {
    const handler = createIdeogramRequestHandler({ enableAsyncVisionQueue: false });

    const pageRes = await handler(
      new Request('http://127.0.0.1:4321/harvest', {
        method: 'GET',
        headers: { Accept: 'text/html' },
      }),
    );
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get('content-type')).toContain('text/html');
    const html = await pageRes.text();
    expect(html).toContain('<ideogram-harvest-app');
    expect(html).toContain('shadowrootmode="open"');
    expect(html).toContain('id="en-reve-default-tokens"');
    expect(html).toContain('active="harvest"');

    const crossSiteRes = await handler(
      new Request('http://127.0.0.1:4321/api/vision/queue/control', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ action: 'pause' }),
      }),
    );
    expect(crossSiteRes.status).toBe(403);

    const serverlessRes = await handler(
      new Request('http://127.0.0.1:4321/api/vision/queue/control', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:4321',
        },
        body: JSON.stringify({ action: 'pause' }),
      }),
    );
    expect(serverlessRes.status).toBe(501);
  });
});
