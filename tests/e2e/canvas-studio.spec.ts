import { createServer, type Server } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { startIdeogramNodeServer } from '../../src/server/standalone.js';

// Valid 1x1 RGBA PNG binary fixture
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

let mockDiffusionBear: Server;
let mockOllama: Server;
let lastDiffusionBearPayloads: Record<string, unknown>[] = [];
let lastOllamaSystemOnePayloads: Record<string, unknown>[] = [];
let lastOllamaChatPayloads: Record<string, unknown>[] = [];
let nextSystemOneNoul = 0.93;
let studioServer: Awaited<ReturnType<typeof startIdeogramNodeServer>>;

test.beforeAll(async () => {
  let jobCounter = 0;
  const jobPolls = new Map<string, number>();

  mockDiffusionBear = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 'ideogram-4.6-dev-fp8',
            label: 'Ideogram 4.6 Dev Q4 8.7B',
            installed: true,
            default_steps: 12,
            max_steps: 48,
            default_width: 1024,
            default_height: 1024,
            supports_bounding_box: true,
            supports_magic_prompt: true,
          },
        ]),
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/generate') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      lastDiffusionBearPayloads.push(parsed);
      jobCounter += 1;
      const jobId = `job_canvas_${jobCounter}`;
      jobPolls.set(jobId, 0);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ job_id: jobId }));
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/jobs/')) {
      const jobId = url.pathname.slice('/api/jobs/'.length);
      const count = (jobPolls.get(jobId) ?? 0) + 1;
      jobPolls.set(jobId, count);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'done',
          last_result: { id: `img_${jobId}`, seed: 404505 },
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.pathname.endsWith('/file')) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(VALID_PNG);
      return;
    }

    res.writeHead(404);
    res.end();
  });

  mockOllama = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [{ name: 'qwen4:latest' }, { name: 'd1-omni:2b' }],
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/systemone') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      lastOllamaSystemOnePayloads.push(parsed);

      const noul = nextSystemOneNoul;
      const isSame = noul >= 0.55;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'd1-omni:2b',
          answers: {
            same_scene: { type: 'noul', noul },
            edit_classification: {
              type: 'choice',
              choice: isSame ? 'spatial_or_element_edit' : 'wholesale_change',
              confidence: 0.9,
              probabilities: {
                identical: 0.02,
                spatial_or_element_edit: isSame ? 0.91 : 0.04,
                style_or_lighting_edit: 0.03,
                wholesale_change: isSame ? 0.04 : 0.91,
              },
            },
          },
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/chat') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        readonly model?: string;
        readonly messages?: readonly { readonly role: string; readonly content: string }[];
      };
      lastOllamaChatPayloads.push(parsed as Record<string, unknown>);

      const userMsg = parsed.messages?.find((m) => m.role === 'user')?.content ?? '';
      const jsonStart = userMsg.indexOf('{');
      const incoming =
        jsonStart >= 0
          ? (JSON.parse(userMsg.slice(jsonStart)) as {
              current_caption: {
                style_branch: string;
                aesthetics: string;
                lighting: string;
                photo: string;
                medium: string;
                art_style: string;
                color_palette: string[];
                background: string;
                elements: Array<{
                  id: string;
                  type: string;
                  text: string;
                  desc: string;
                  color_palette: string[];
                }>;
              };
            })
          : null;

      const cap = incoming?.current_caption;
      const responseContent = {
        high_level_description:
          'Three-quarter angle 35mm documentary photograph of a sunlit ceramicist workbench: one stoneware pour-over carafe rests on a raw oak table beside a folded linen studio cloth.',
        style_branch: cap?.style_branch ?? 'photo',
        aesthetics: cap?.aesthetics ?? 'Tactile craft editorial realism',
        lighting: cap?.lighting ?? 'Directional morning window light from camera-left',
        photo: cap?.photo ?? '35mm color negative film, 50mm f/1.8 lens',
        medium: cap?.medium ?? 'photograph',
        art_style: cap?.art_style ?? '',
        color_palette: cap?.color_palette ?? ['#1B1613', '#D9C7B2'],
        background: cap?.background ?? 'Quiet ceramics studio interior with limewashed wall.',
        elements: cap?.elements ?? [],
        summary_of_changes: [
          'Updated high_level_description via qwen4:latest to remove the deleted ceramic dripper cone.',
        ],
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'qwen4:latest',
          message: {
            role: 'assistant',
            content: JSON.stringify(responseContent),
          },
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await Promise.all([
    new Promise<void>((resolveListen) => {
      mockDiffusionBear.listen(0, '127.0.0.1', () => resolveListen());
    }),
    new Promise<void>((resolveListen) => {
      mockOllama.listen(0, '127.0.0.1', () => resolveListen());
    }),
  ]);

  const dbAddr = mockDiffusionBear.address();
  const dbPort = typeof dbAddr === 'object' && dbAddr ? dbAddr.port : 8001;
  const olAddr = mockOllama.address();
  const olPort = typeof olAddr === 'object' && olAddr ? olAddr.port : 11434;

  studioServer = await startIdeogramNodeServer({
    port: 0,
    diffusionBear: {
      baseUrl: `http://127.0.0.1:${dbPort}`,
      pollIntervalMs: 25,
    },
    ollama: {
      baseUrl: `http://127.0.0.1:${olPort}`,
    },
  });
});

test.afterAll(async () => {
  await studioServer?.close();
  await Promise.all([
    new Promise<void>((resolveClose) => mockDiffusionBear?.close(() => resolveClose())),
    new Promise<void>((resolveClose) => mockOllama?.close(() => resolveClose())),
  ]);
});

test.beforeEach(() => {
  lastDiffusionBearPayloads = [];
  lastOllamaSystemOnePayloads = [];
  lastOllamaChatPayloads = [];
  nextSystemOneNoul = 0.93;
});

test('navigates between Form Studio (/) and Canvas Studio (/canvas), enforces single-window 100dvh layout with internal panel scroll across viewports, and passes axe accessibility', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(studioServer.url);

  const openCanvasLink = page.locator('#open-canvas-studio-link');
  await expect(openCanvasLink).toBeVisible();
  await openCanvasLink.click();

  await expect(page.getByRole('heading', { name: 'Ideogram Canvas' })).toBeVisible();
  await expect(page.locator('#compare-form-studio-link')).toBeVisible();

  // Verify strict single-window viewport height (no outer document scroll) on desktop
  const desktopBounds = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app');
    const inspector = app?.shadowRoot?.querySelector('ideogram-jit-inspector');
    const scrollBody = inspector?.shadowRoot?.querySelector('[data-testid="jit-scroll-body"]');
    const overflowY = scrollBody ? getComputedStyle(scrollBody).overflowY : '';
    return {
      innerHeight: window.innerHeight,
      docScrollHeight: document.documentElement.scrollHeight,
      bodyScrollHeight: document.body.scrollHeight,
      panelOverflowY: overflowY,
    };
  });
  expect(desktopBounds.docScrollHeight).toBeLessThanOrEqual(desktopBounds.innerHeight);
  expect(desktopBounds.bodyScrollHeight).toBeLessThanOrEqual(desktopBounds.innerHeight);
  expect(desktopBounds.panelOverflowY).toBe('auto');

  const desktopAxe = await new AxeBuilder({ page }).analyze();
  expect(desktopAxe.violations).toEqual([]);

  // Verify single-window viewport discipline and non-overlapping header on mobile (390x844)
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileBounds = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app');
    const leftRect = app?.shadowRoot?.querySelector('.topbar-left')?.getBoundingClientRect();
    const rightRect = app?.shadowRoot?.querySelector('.topbar-right')?.getBoundingClientRect();
    return {
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      docScrollHeight: document.documentElement.scrollHeight,
      bodyScrollHeight: document.body.scrollHeight,
      docScrollWidth: document.documentElement.scrollWidth,
      topbarGapPx: leftRect && rightRect ? rightRect.left - leftRect.right : 0,
    };
  });
  expect(mobileBounds.docScrollHeight).toBeLessThanOrEqual(mobileBounds.innerHeight);
  expect(mobileBounds.bodyScrollHeight).toBeLessThanOrEqual(mobileBounds.innerHeight);
  expect(mobileBounds.docScrollWidth).toBeLessThanOrEqual(mobileBounds.innerWidth);
  expect(mobileBounds.topbarGapPx).toBeGreaterThanOrEqual(0);

  const mobileAxe = await new AxeBuilder({ page }).analyze();
  expect(mobileAxe.violations).toEqual([]);
});

test('drives selection-powered JIT paneling from on-canvas bounding boxes, keyboard nudging, and point-of-interaction context menu commands', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // Minimalist startup focuses JIT panel on Scene & Camera only
  await expect(page.getByTestId('jit-panel-scene')).toBeVisible();
  await expect(page.getByTestId('jit-panel-element')).toHaveCount(0);

  // Click Element 1 bounding box directly on the canvas -> JIT panel switches to Element 1
  const bbox1 = page.locator('#canvas-bbox-el-1');
  await expect(bbox1).toBeVisible();
  await bbox1.click();

  await expect(page.getByTestId('jit-panel-element')).toBeVisible();
  const xMinInput = page.locator('#field-element-0-bbox-xmin').locator('input');
  await expect(xMinInput).toHaveValue('210');

  // Nudge bounding box right with Shift+ArrowRight (+25 normalized units -> 235)
  await bbox1.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(xMinInput).toHaveValue('235');

  // Activate point-of-interaction context menu on empty artboard space to create a Typography box at that point
  const artboard = page.locator('#canvas-artboard-surface');
  const box = await artboard.boundingBox();
  if (!box) throw new Error('Expected artboard bounding box');

  await page.mouse.click(box.x + box.width * 0.78, box.y + box.height * 0.16, {
    button: 'right',
  });

  const addTextItem = page.locator('#canvas-context-menu en-menu-item[action="add-text-at-point"]');
  await expect(addTextItem).toBeVisible();
  await addTextItem.click();

  // JIT panel immediately focuses the newly created Typography element (#4, index 3)
  const newTextField = page.locator('#field-element-3-text').locator('input');
  await expect(newTextField).toBeVisible();
  await newTextField.fill('STUDIO EDITION');

  // Switch to JSON view and confirm sequential grammar includes all 4 elements
  await page.locator('#layer-btn-json').click();
  const parsed = JSON.parse(
    (await page.getByTestId('pretty-json-output').textContent()) ?? '{}',
  ) as {
    compositional_deconstruction: {
      elements: Array<{ type: string; bbox: number[]; text?: string }>;
    };
  };
  expect(parsed.compositional_deconstruction.elements.length).toBe(4);
  expect(parsed.compositional_deconstruction.elements[3]?.type).toBe('text');
  expect(parsed.compositional_deconstruction.elements[3]?.text).toBe('STUDIO EDITION');
  expect(parsed.compositional_deconstruction.elements[0]?.bbox[1]).toBe(235);
});

test('submits multipart/form-data from JIT form, retains generation placeholder via Ollama d1-omni:2b, deconstructs moved ghost cutouts, and detaches on wholesale change', async ({
  page,
}) => {
  let postedContentType = '';
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/api/generate')) {
      postedContentType = req.headers()['content-type'] ?? '';
    }
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // Customize an off-scene layer (Style) and then return to Element #1 before submitting
  await page.locator('#layer-btn-style').click();
  await page
    .locator('#field-style-aesthetics')
    .locator('input')
    .fill('Warm tactile stoneware editorial realism, 35mm Portra grain');
  await page.locator('#canvas-bbox-el-1').click();

  // Submit form while JIT panel is showing only Element #1
  await page.locator('#canvas-generate-button').locator('button').click();

  const placeholderHud = page.getByTestId('placeholder-hud');
  await expect(placeholderHud).toBeVisible({ timeout: 10000 });
  expect(postedContentType.startsWith('multipart/form-data')).toBe(true);
  expect(lastDiffusionBearPayloads.length).toBe(1);

  // Move Element #1 on canvas while scene remains the same -> triggers GPU ghost patch + d1-omni:2b check
  nextSystemOneNoul = 0.92;
  const bbox1 = page.locator('#canvas-bbox-el-1');
  await bbox1.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');

  // Verify deconstruction state has active placeholder, 1 lifted ghost patch, and 1 inpainted cavity
  await expect
    .poll(async () => lastOllamaSystemOnePayloads.length, { timeout: 5000 })
    .toBeGreaterThan(0);

  const deconstructState = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app') as HTMLElement & {
      store: {
        deconstruction: {
          get: () => {
            placeholderVisible: boolean;
            ghostPatches: readonly unknown[];
            erasedCavities: readonly unknown[];
          };
        };
      };
    };
    const plan = app.store.deconstruction.get();
    return {
      placeholderVisible: plan.placeholderVisible,
      ghostCount: plan.ghostPatches.length,
      cavityCount: plan.erasedCavities.length,
    };
  });
  expect(deconstructState.placeholderVisible).toBe(true);
  expect(deconstructState.ghostCount).toBe(1);
  expect(deconstructState.cavityCount).toBe(1);

  // Simulate wholesale prompt rewrite where d1-omni:2b scores 0.08 (< 0.55 threshold) -> detaches placeholder
  nextSystemOneNoul = 0.08;
  await page.locator('#layer-btn-scene').click();
  await page
    .locator('#field-high-level-description')
    .locator('textarea')
    .fill('Aerial night photograph of a futuristic neon highway interchange in Tokyo rain.');

  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const app = document.querySelector('ideogram-canvas-app') as HTMLElement & {
            store: { deconstruction: { get: () => { placeholderVisible: boolean } } };
          };
          return app.store.deconstruction.get().placeholderVisible;
        }),
      { timeout: 5000 },
    )
    .toBe(false);
});

test('flags interrelated prompt drift on element removal and normalizes via Ollama qwen4:latest with undo', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // Select Element #2 (ceramic coffee dripper cone) and delete it
  await page.locator('#canvas-bbox-el-2').click();
  await page.locator('#field-element-1-remove').locator('button').click();

  // Coherency sync badge in topbar reflects 1 cross-field advisory
  const syncTrigger = page.locator('#coherency-popover-trigger');
  await expect(syncTrigger).toContainText('1 Sync');

  // Open JSON & Telemetry panel and invoke Normalize via qwen4:latest
  await page.locator('#layer-btn-json').click();
  const normalizeBtn = page.locator('#normalize-all-qwen4-button').locator('button');
  await expect(normalizeBtn).toBeEnabled();
  await normalizeBtn.click();

  await expect(page.getByTestId('normalization-summary')).toBeVisible();
  expect(lastOllamaChatPayloads.length).toBe(1);
  expect((lastOllamaChatPayloads[0] as { model?: string }).model).toBe('qwen4:latest');

  const normalizedJson = JSON.parse(
    (await page.getByTestId('pretty-json-output').textContent()) ?? '{}',
  ) as { high_level_description: string };
  expect(normalizedJson.high_level_description.includes('dripper')).toBe(false);

  // Undo restores previous narrative
  await page.locator('#undo-normalization-button').locator('button').click();
  const revertedJson = JSON.parse(
    (await page.getByTestId('pretty-json-output').textContent()) ?? '{}',
  ) as { high_level_description: string };
  expect(revertedJson.high_level_description.includes('dripper')).toBe(true);

  const postNormAxe = await new AxeBuilder({ page }).analyze();
  expect(postNormAxe.violations).toEqual([]);
});
