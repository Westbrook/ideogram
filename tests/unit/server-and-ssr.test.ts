import { parse } from 'parse5';
import { describe, expect, it } from 'vitest';
import { serializeDraftToFormData } from '../../src/form/ideogram-form-codec.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { renderStudioComponentMarkup } from '../../src/server/ssr-entry.js';
import { createFocusedPhotoStudioDraft } from '../../src/state/ideogram-presets.js';
import {
  createMockComfyUiFetch,
  extractComfyPromptSubmission,
} from '../helpers/mock-comfyui-server.js';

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

describe('Lit SSR + Declarative Shadow DOM & ComfyUI Form Server contracts', () => {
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

  it('accepts multipart/form-data generation requests, forwards auth header, compiles strict Ideogram JSON, and returns full introspection', async () => {
    const mockComfy = createMockComfyUiFetch({
      jobIdPrefix: 'job_test_42',
      pngBytes: TINY_PNG_BYTES,
      pendingPollsBeforeDone: 1,
    });

    const handler = createIdeogramRequestHandler({
      comfyUi: {
        baseUrl: 'http://127.0.0.1:8188',
        apiKey: 'comfy_unit_test_token',
        fetchImpl: mockComfy.fetchImpl,
        pollIntervalMs: 5,
      },
    });

    const draft = {
      ...createFocusedPhotoStudioDraft(),
      generation: {
        ...createFocusedPhotoStudioDraft().generation,
        model: 'ideogram_4.6_int8_convrot.safetensors',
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
    expect(mockComfy.submittedPrompts).toHaveLength(1);
    expect(mockComfy.authHeaders.every((h) => h === 'Bearer comfy_unit_test_token')).toBe(true);

    const submitted = extractComfyPromptSubmission(mockComfy.submittedPrompts[0]?.graph ?? {});
    expect(submitted.model).toBe('ideogram_4.6_int8_convrot.safetensors');
    expect(submitted.steps).toBe(12);
    expect(submitted.seed).toBe(771234);

    const submittedCaption = JSON.parse(submitted.prompt) as Record<string, unknown>;
    expect(Object.keys(submittedCaption)).toEqual([
      'high_level_description',
      'style_description',
      'compositional_deconstruction',
    ]);

    const payload = (await response.json()) as {
      status: string;
      result: {
        imageId: string;
        seed: number;
        model: string;
        sourceProvider: string;
        prettyPrompt: string;
        compactPrompt: string;
        imageUrl: string;
        stats: { elements: number };
      };
    };

    expect(payload.status).toBe('done');
    expect(payload.result.seed).toBe(771234);
    expect(payload.result.model).toBe('ideogram_4.6_int8_convrot.safetensors');
    expect(payload.result.sourceProvider).toBe('comfyui');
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

    // Unknown non-cached, non-Comfy image IDs return 404 (no DiffusionBear fallthrough)
    const missingImgRes = await handler(
      new Request('http://127.0.0.1:4321/api/images/img_unknown_legacy_id/file', { method: 'GET' }),
    );
    expect(missingImgRes.status).toBe(404);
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
