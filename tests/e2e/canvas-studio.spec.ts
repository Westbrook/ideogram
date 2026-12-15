import { createServer, type Server } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { startIdeogramNodeServer } from '../../src/server/standalone.js';

// Valid 1x1 opaque terracotta RGBA PNG binary fixture ([204, 118, 62, 255])
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x38, 0x53, 0x66, 0xf7,
  0x1f, 0x00, 0x06, 0x12, 0x02, 0x80, 0x92, 0x82, 0xb5, 0x8d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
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
              typography_controls?: {
                font_family?: string;
                italic?: boolean;
                align?: string;
                surface_treatment?: string;
              };
              verbatim_text?: string;
              current_caption?: {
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

      if (incoming?.typography_controls) {
        const tc = incoming.typography_controls;
        const typoResp = {
          desc: `Bold ${tc.italic ? 'italicized ' : ''}${tc.font_family ?? 'Editorial Serif'} lettering reading "${incoming.verbatim_text ?? 'SIGN'}" aligned ${tc.align ?? 'left'} with ${tc.surface_treatment ?? 'crisp edges'}.`,
          summary: `Synced ${tc.font_family ?? 'Editorial Serif'} (${tc.align ?? 'left'}) via qwen4:latest`,
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'qwen4:latest',
            message: {
              role: 'assistant',
              content: JSON.stringify(typoResp),
            },
          }),
        );
        return;
      }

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

  const openCanvasLink = page.locator('ideogram-surface-nav a[data-surface="canvas"]');
  await expect(openCanvasLink).toBeVisible();
  await openCanvasLink.click();

  await expect(page.getByRole('heading', { name: 'Ideogram Canvas' })).toBeVisible();
  await expect(page.locator('ideogram-surface-nav a[data-surface="form"]')).toBeVisible();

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
  await expect(syncTrigger).toContainText('1 Update');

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

test('toggles debug telemetry, keeps inspector steppers free of overflow/overlap, and resizes panels horizontally and vertically at 100% viewport height', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Debug UI is hidden by default and toggles cleanly on/off
  await expect(page.getByTestId('debug-telemetry-bar')).toHaveCount(0);
  await page.locator('#toggle-debug-ui-button').locator('button').click();
  await expect(page.getByTestId('debug-telemetry-bar')).toBeVisible();
  const debugOnAxe = await new AxeBuilder({ page }).analyze();
  expect(debugOnAxe.violations).toEqual([]);
  await page.locator('#toggle-debug-ui-button').locator('button').click();
  await expect(page.getByTestId('debug-telemetry-bar')).toHaveCount(0);

  // 2. Envelope inspector has no nested en-card, surfaces Quality presets & Keep same composition, and keeps all en-number-field steppers inside their frame without overlap
  await page.locator('#layer-btn-envelope').click();
  await expect(page.getByTestId('jit-panel-envelope')).toBeVisible();
  await expect(page.locator('#field-quality-preset')).toBeVisible();
  await expect(page.locator('#field-keep-composition-switch')).toBeVisible();
  // Width & Height inputs are revealed only when Custom Dimensions is selected
  await expect(page.locator('#field-generation-width')).toHaveCount(0);
  await page.locator('#field-aspect-preset').evaluate((host: HTMLElement & { value: string }) => {
    const innerSelect = host.shadowRoot?.querySelector('select');
    if (innerSelect) {
      innerSelect.value = 'custom';
      innerSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await expect(page.locator('#field-generation-width')).toBeVisible();
  await page
    .locator('#advanced-quality-accordion')
    .getByRole('button', { name: 'Advanced (Steps & Seed)' })
    .click();
  await expect(page.locator('#field-generation-steps')).toBeVisible();

  const envelopeGeometry = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app');
    const inspector = app?.shadowRoot?.querySelector('ideogram-jit-inspector');
    const envelope = inspector?.shadowRoot?.querySelector('[data-testid="jit-panel-envelope"]');
    const nestedCards = envelope?.querySelectorAll('en-card').length ?? -1;

    const checkNumberField = (id: string) => {
      const host = inspector?.shadowRoot?.querySelector(id) as HTMLElement | null;
      const stepper = host?.shadowRoot?.querySelector('[part~="stepper"]') as HTMLElement | null;
      const control = host?.shadowRoot?.querySelector('[part~="control"]') as HTMLElement | null;
      const dec = host?.shadowRoot?.querySelector('[part~="decrement"]') as HTMLElement | null;
      const inc = host?.shadowRoot?.querySelector('[part~="increment"]') as HTMLElement | null;
      if (!host || !stepper || !control || !dec || !inc) {
        return { found: false, overflowsStepper: true, controlWidth: 0, rect: null };
      }
      const sRect = stepper.getBoundingClientRect();
      const cRect = control.getBoundingClientRect();
      const dRect = dec.getBoundingClientRect();
      const iRect = inc.getBoundingClientRect();
      const hRect = host.getBoundingClientRect();
      const overflowsStepper =
        dRect.left < sRect.left - 1.5 ||
        iRect.right > sRect.right + 1.5 ||
        sRect.right > hRect.right + 1.5;
      return {
        found: true,
        overflowsStepper,
        controlWidth: cRect.width,
        rect: { left: hRect.left, right: hRect.right, top: hRect.top, bottom: hRect.bottom },
      };
    };

    const widthField = checkNumberField('#field-generation-width');
    const heightField = checkNumberField('#field-generation-height');
    const stepsField = checkNumberField('#field-generation-steps');
    const seedField = checkNumberField('#field-generation-seed');

    const rectsOverlap = (
      a: { left: number; right: number; top: number; bottom: number } | null,
      b: { left: number; right: number; top: number; bottom: number } | null,
    ) => {
      if (!a || !b) return true;
      const horiz = a.left < b.right - 1 && a.right > b.left + 1;
      const vert = a.top < b.bottom - 1 && a.bottom > b.top + 1;
      return horiz && vert;
    };

    return {
      nestedCards,
      widthField,
      heightField,
      stepsField,
      seedField,
      widthOverlapsHeight: rectsOverlap(widthField.rect, heightField.rect),
      stepsOverlapsSeed: rectsOverlap(stepsField.rect, seedField.rect),
    };
  });

  expect(envelopeGeometry.nestedCards).toBe(0);
  expect(envelopeGeometry.widthField.found).toBe(true);
  expect(envelopeGeometry.widthField.overflowsStepper).toBe(false);
  expect(envelopeGeometry.widthField.controlWidth).toBeGreaterThanOrEqual(36);
  expect(envelopeGeometry.heightField.overflowsStepper).toBe(false);
  expect(envelopeGeometry.heightField.controlWidth).toBeGreaterThanOrEqual(36);
  expect(envelopeGeometry.stepsField.overflowsStepper).toBe(false);
  expect(envelopeGeometry.seedField.overflowsStepper).toBe(false);
  expect(envelopeGeometry.widthOverlapsHeight).toBe(false);
  expect(envelopeGeometry.stepsOverlapsSeed).toBe(false);

  // 3. Resize left layer panel horizontally via #left-panel-splitter
  const readLeftWidth = () =>
    page.evaluate(() => {
      const app = document.querySelector('ideogram-canvas-app');
      return (
        app?.shadowRoot?.querySelector('#layers-outline-pane')?.getBoundingClientRect().width ?? 0
      );
    });
  const initialLeftWidth = await readLeftWidth();
  const leftSplitterBox = await page.locator('#left-panel-splitter').boundingBox();
  if (!leftSplitterBox) throw new Error('Missing #left-panel-splitter');
  await page.mouse.move(
    leftSplitterBox.x + leftSplitterBox.width / 2,
    leftSplitterBox.y + leftSplitterBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(leftSplitterBox.x + 110, leftSplitterBox.y + leftSplitterBox.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  const widenedLeftWidth = await readLeftWidth();
  expect(widenedLeftWidth).toBeGreaterThan(initialLeftWidth + 40);

  // 4. Resize right-docked inspector horizontally via #inspector-panel-splitter and assert ALL panes reach window.innerHeight
  const readInspectorRect = () =>
    page.evaluate(() => {
      const app = document.querySelector('ideogram-canvas-app');
      const leftRect = (
        app?.shadowRoot?.querySelector('#layers-outline-pane') ??
        app?.shadowRoot?.querySelector('.compact-icon-rail')
      )?.getBoundingClientRect();
      const stageRect = app?.shadowRoot
        ?.querySelector('#canvas-stage-pane')
        ?.getBoundingClientRect();
      const rect = app?.shadowRoot?.querySelector('#inspector-pane')?.getBoundingClientRect();
      return {
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
        leftBottom: leftRect?.bottom ?? 0,
        stageBottom: stageRect?.bottom ?? 0,
        inspectorBottom: rect?.bottom ?? 0,
        appHeight: app?.getBoundingClientRect().height ?? 0,
        innerHeight: window.innerHeight,
      };
    });
  const initialInspector = await readInspectorRect();
  expect(Math.round(initialInspector.appHeight)).toBe(initialInspector.innerHeight);
  expect(Math.round(initialInspector.leftBottom)).toBe(initialInspector.innerHeight);
  expect(Math.round(initialInspector.stageBottom)).toBe(initialInspector.innerHeight);
  expect(Math.round(initialInspector.inspectorBottom)).toBe(initialInspector.innerHeight);

  const rightSplitterBox = await page.locator('#inspector-panel-splitter').boundingBox();
  if (!rightSplitterBox) throw new Error('Missing #inspector-panel-splitter');
  await page.mouse.move(
    rightSplitterBox.x + rightSplitterBox.width / 2,
    rightSplitterBox.y + rightSplitterBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    rightSplitterBox.x - 120,
    rightSplitterBox.y + rightSplitterBox.height / 2,
    { steps: 6 },
  );
  await page.mouse.up();
  const widenedRightInspector = await readInspectorRect();
  expect(widenedRightInspector.width).toBeGreaterThan(initialInspector.width + 50);

  // 5. Switch inspector to Bottom dock, verify full-page fill to bottom edge, and resize vertically
  await page.locator('#toggle-inspector-dock-button').locator('button').click();
  const bottomInitial = await readInspectorRect();
  expect(Math.round(bottomInitial.appHeight)).toBe(bottomInitial.innerHeight);
  expect(Math.round(bottomInitial.leftBottom)).toBe(bottomInitial.innerHeight);
  expect(Math.round(bottomInitial.inspectorBottom)).toBe(bottomInitial.innerHeight);

  const bottomSplitterBox = await page.locator('#inspector-panel-splitter').boundingBox();
  if (!bottomSplitterBox) throw new Error('Missing bottom #inspector-panel-splitter');
  await page.mouse.move(
    bottomSplitterBox.x + bottomSplitterBox.width / 2,
    bottomSplitterBox.y + bottomSplitterBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    bottomSplitterBox.x + bottomSplitterBox.width / 2,
    bottomSplitterBox.y - 95,
    { steps: 6 },
  );
  await page.mouse.up();
  const tallerBottomInspector = await readInspectorRect();
  expect(tallerBottomInspector.height).toBeGreaterThan(bottomInitial.height + 45);
  expect(Math.round(tallerBottomInspector.appHeight)).toBe(tallerBottomInspector.innerHeight);

  await page.locator('#field-generation-magic-prompt').scrollIntoViewIfNeeded();
  const bottomDockAxe = await new AxeBuilder({ page }).analyze();
  expect(bottomDockAxe.violations).toEqual([]);
});

test('collapses left panel to semantic En Reve icon rail with non-empty slotted tooltips and preserves full-height layout across responsive viewports', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  await page.locator('#collapse-left-rail-button').locator('button').click();
  await expect(page.locator('#expand-left-rail-button')).toBeVisible();
  const railCheck = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app');
    const leftRect = app?.shadowRoot?.querySelector('.compact-icon-rail')?.getBoundingClientRect();
    return {
      leftBottom: leftRect?.bottom ?? 0,
      appHeight: app?.getBoundingClientRect().height ?? 0,
      innerHeight: window.innerHeight,
    };
  });
  expect(Math.round(railCheck.appHeight)).toBe(railCheck.innerHeight);
  expect(Math.round(railCheck.leftBottom)).toBe(railCheck.innerHeight);

  await page.locator('#rail-icon-style').hover();
  const railStyleBox = await page.locator('#rail-icon-style').boundingBox();
  expect(railStyleBox).not.toBeNull();
  if (railStyleBox) {
    await page.mouse.move(
      railStyleBox.x + railStyleBox.width / 2 + 2,
      railStyleBox.y + railStyleBox.height / 2,
    );
  }
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const app = document.querySelector('ideogram-canvas-app');
        const rail = app?.shadowRoot?.querySelector('.compact-icon-rail');
        const tooltip = rail?.querySelector('en-tooltip[for="rail-icon-style"]') as
          | (HTMLElement & { open?: boolean })
          | null;
        return Boolean(tooltip?.open);
      }),
    )
    .toBe(true);

  const railAudit = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app');
    const rail = app?.shadowRoot?.querySelector('.compact-icon-rail');
    const tooltip = rail?.querySelector('en-tooltip[for="rail-icon-style"]') as
      | (HTMLElement & { open?: boolean })
      | null;
    const iconElements = [...(rail?.querySelectorAll('en-icon, ideogram-studio-icon') ?? [])];
    const iconCount = iconElements.filter(
      (iconEl) => iconEl.shadowRoot?.querySelector('svg.en-icon') !== null,
    ).length;
    const visibleDigitLabels = [...(rail?.querySelectorAll('en-toggle-button, en-button') ?? [])]
      .map((el) => {
        const btn = el.shadowRoot?.querySelector('button');
        return btn && !el.hasAttribute('icon-only') ? (el.textContent?.trim() ?? '') : '';
      })
      .filter(Boolean);
    return {
      iconCount,
      visibleDigitLabels,
      tooltipOpen: Boolean(tooltip?.open),
      tooltipSlotText: tooltip?.querySelector('[slot="content"]')?.textContent?.trim() ?? '',
    };
  });
  expect(railAudit.iconCount).toBeGreaterThanOrEqual(7);
  expect(railAudit.visibleDigitLabels).toEqual([]);
  expect(railAudit.tooltipOpen).toBe(true);
  expect(railAudit.tooltipSlotText).toBe('Style & Palette');

  const compactRailAxe = await new AxeBuilder({ page }).analyze();
  expect(compactRailAxe.violations).toEqual([]);

  // 7. Intermediate (1024px, 820px) and mobile (390px) viewports keep topbar & mobile layer bar free of overflow or overlap
  for (const vp of [
    { width: 1024, height: 800 },
    { width: 820, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(vp);
    const chromeMetrics = await page.evaluate(() => {
      const app = document.querySelector('ideogram-canvas-app');
      const appRect = app?.getBoundingClientRect();
      const leftRect = app?.shadowRoot?.querySelector('.topbar-left')?.getBoundingClientRect();
      const rightRect = app?.shadowRoot?.querySelector('.topbar-right')?.getBoundingClientRect();
      const mobileBar = app?.shadowRoot?.querySelector('.mobile-layer-bar') as HTMLElement | null;
      return {
        appFillsHeight: Math.round(appRect?.height ?? 0) === window.innerHeight,
        appFillsWidth: Math.round(appRect?.width ?? 0) === window.innerWidth,
        topbarGap: leftRect && rightRect ? rightRect.left - leftRect.right : 0,
        rightWithinViewport: rightRect ? rightRect.right <= window.innerWidth + 1 : false,
        mobileBarOverflowX:
          mobileBar && getComputedStyle(mobileBar).display !== 'none'
            ? mobileBar.scrollWidth - mobileBar.clientWidth
            : 0,
      };
    });
    expect(chromeMetrics.appFillsHeight).toBe(true);
    expect(chromeMetrics.appFillsWidth).toBe(true);
    expect(chromeMetrics.topbarGap).toBeGreaterThanOrEqual(0);
    expect(chromeMetrics.rightWithinViewport).toBe(true);
    expect(chromeMetrics.mobileBarOverflowX).toBeLessThanOrEqual(1);
  }
});

test('hydrates shared Form Studio generations onto the WebGPU canvas artboard with real image pixels and supports Place on Canvas Undo/Redo', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  // 1. Generate an image in Form Studio (/) so it archives into shared IndexedDB
  await page.goto(studioServer.url);
  await page.locator('#submit-generate-button').locator('button').click();
  await expect(page.locator('#form-generations-archive-trigger')).toContainText('Generations (1)', {
    timeout: 10000,
  });

  // 2. Navigate to Canvas Studio (/canvas) -> verify shared generation automatically hydrates & paints non-zero WebGPU pixels!
  await page.locator('ideogram-surface-nav a[data-surface="canvas"]').click();
  await expect(page.getByRole('heading', { name: 'Ideogram Canvas' })).toBeVisible();
  await expect(page.locator('#generations-drawer-trigger')).toContainText('Generations (1)', {
    timeout: 8000,
  });

  const readWebGpuPixelState = () =>
    page.evaluate(() => {
      const app = document.querySelector('ideogram-canvas-app') as HTMLElement & {
        store: { deconstruction: { get: () => { placeholderVisible: boolean } } };
      };
      const canvasHost = app?.shadowRoot?.querySelector('ideogram-webgpu-canvas') as
        | (HTMLElement & {
            gpuStatus: { backend: string };
            repaintNow: () => void;
            renderer: { hasLoadedBitmap: boolean };
          })
        | null;
      const gpuCanvas = canvasHost?.shadowRoot?.querySelector(
        'canvas.gpu-surface',
      ) as HTMLCanvasElement | null;
      if (!canvasHost || !gpuCanvas || gpuCanvas.width === 0 || gpuCanvas.height === 0) {
        return {
          backend: 'none',
          placeholderVisible: false,
          hasLoadedBitmap: false,
          centerAlpha: 0,
          centerChannelSum: 0,
        };
      }
      // WebGPU swapchain textures only retain pixels within the synchronous task that submitted the render pass
      canvasHost.repaintNow();
      const probe = document.createElement('canvas');
      probe.width = gpuCanvas.width;
      probe.height = gpuCanvas.height;
      const ctx = probe.getContext('2d');
      ctx?.drawImage(gpuCanvas, 0, 0);
      const px = ctx?.getImageData(
        Math.floor(gpuCanvas.width / 2),
        Math.floor(gpuCanvas.height / 2),
        1,
        1,
      ).data;
      return {
        backend: canvasHost.gpuStatus.backend,
        placeholderVisible: app?.store.deconstruction.get().placeholderVisible ?? false,
        hasLoadedBitmap: canvasHost.renderer.hasLoadedBitmap,
        centerAlpha: px ? px[3] : 0,
        centerChannelSum: px ? px[0] + px[1] + px[2] : 0,
      };
    });

  await expect.poll(readWebGpuPixelState, { timeout: 8000 }).toEqual({
    backend: 'webgpu',
    placeholderVisible: true,
    hasLoadedBitmap: true,
    centerAlpha: 255,
    centerChannelSum: expect.any(Number),
  });
  const livePixels = await readWebGpuPixelState();
  expect(livePixels.centerChannelSum).toBeGreaterThan(60);

  // 3. Generations drawer disables "On Canvas" / "Current State" when already active, and pushes Place on Canvas onto Undo/Redo when invoked!
  const undoBtn = page.locator('#undo-button').locator('button');
  const redoBtn = page.locator('#redo-button').locator('button');

  await page.locator('#generations-drawer-trigger').locator('button').click();
  const genCard = page.getByTestId('stored-generations-list').locator('.generation-card').first();
  await expect(genCard.getByRole('button', { name: 'On Canvas' })).toBeDisabled();
  await expect(genCard.getByRole('button', { name: 'Current State' })).toBeDisabled();
  await page.keyboard.press('Escape');

  // Switch to another preset so the stored generation detaches, then Place on Canvas and Undo/Redo it!
  nextSystemOneNoul = 0.08;
  await page.locator('#prompts-drawer-trigger').locator('button').click();
  await page.getByRole('button', { name: 'Load Preset' }).nth(1).click();
  await expect.poll(async () => (await readWebGpuPixelState()).placeholderVisible).toBe(false);

  await page.locator('#generations-drawer-trigger').locator('button').click();
  await genCard.getByRole('button', { name: 'Place on Canvas' }).click();
  await expect
    .poll(
      async () => {
        const s = await readWebGpuPixelState();
        return s.placeholderVisible && s.centerAlpha === 255;
      },
      { timeout: 10000 },
    )
    .toBe(true);

  // Undo reverts Place on Canvas!
  await undoBtn.click();
  await expect.poll(async () => (await readWebGpuPixelState()).placeholderVisible).toBe(false);
  // Redo re-applies Place on Canvas!
  await redoBtn.click();
  await expect.poll(async () => (await readWebGpuPixelState()).placeholderVisible).toBe(true);
});

test('preserves selected canvas element across Inspector tabs, supports bbox Undo/Redo, and persists saved JSON prompts in IndexedDB', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Verify decoupled Inspector Tabs preserve selected canvas element
  const bbox1 = page.locator('#canvas-bbox-el-1');
  await bbox1.click();
  await page.locator('#layer-btn-json').click();
  await expect(page.getByTestId('jit-panel-json')).toBeVisible();
  await page.locator('#inspector-tab-design').click();
  const xMinInput = page.locator('#field-element-0-bbox-xmin').locator('input');
  await expect(xMinInput).toHaveValue('210');

  // 2. Test Undo & Redo across canvas bbox edits (toolbar buttons + keyboard shortcut)
  await bbox1.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(xMinInput).toHaveValue('235');

  const undoBtn = page.locator('#undo-button').locator('button');
  const redoBtn = page.locator('#redo-button').locator('button');
  await expect(undoBtn).toBeEnabled();
  await undoBtn.click();
  await expect(xMinInput).toHaveValue('210');

  await expect(redoBtn).toBeEnabled();
  await redoBtn.click();
  await expect(xMinInput).toHaveValue('235');

  await bbox1.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(xMinInput).toHaveValue('210');

  // 3. Save a named JSON prompt to IndexedDB, reload /canvas, and verify persistence + restoration
  await page.locator('#layer-btn-style').locator('button').click();
  await page
    .locator('#field-style-aesthetics')
    .locator('input')
    .fill('IndexedDB Saved Studio Aesthetics');

  await page.locator('#prompts-drawer-trigger').locator('button').click();
  const titleInput = page.locator('#save-prompt-title-input').locator('input');
  await expect(titleInput).toBeVisible();
  await titleInput.fill('Kiln Shelf Study v2');
  await page.locator('#save-prompt-confirm-button').locator('button').click();
  await expect(page.getByTestId('saved-prompts-list')).toContainText('Kiln Shelf Study v2');

  await page.reload();
  await expect(page.locator('#prompts-drawer-trigger')).toContainText('Prompts (1)');
  await page.locator('#prompts-drawer-trigger').locator('button').click();
  await expect(page.getByTestId('saved-prompts-list')).toContainText('Kiln Shelf Study v2');
  await page
    .getByTestId('saved-prompts-list')
    .getByRole('button', { name: 'Load' })
    .first()
    .click();

  await page.locator('#layer-btn-style').locator('button').click();
  await expect(page.locator('#field-style-aesthetics').locator('input')).toHaveValue(
    'IndexedDB Saved Studio Aesthetics',
  );
});

test('supports New Generation workflow across Blank Canvas launchpad, Draft Scene from Boxes, and Start from Image with zero axe violations', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Open "+ New" Generation dialog and verify modal accessibility
  await page.locator('#new-generation-button').locator('button').click();
  const dialog = page.locator('#new-generation-dialog');
  await expect(dialog.locator('dialog')).toBeVisible();

  const dialogAxe = await new AxeBuilder({ page }).analyze();
  expect(dialogAxe.violations).toEqual([]);

  // 2. Choose Empty Frame + Art & Design + Quality preset -> expand Advanced for custom 16 steps -> verify empty-canvas launchpad appears
  await page.locator('#new-gen-blank-scaffold').getByText('Empty Frame').click();
  await page.locator('#new-gen-style-branch').getByText('Art & Design').click();
  await page.locator('#new-gen-quality-preset').getByText('High Detail (24)').click();
  await page
    .locator('#new-gen-advanced-accordion')
    .getByRole('button', { name: 'Advanced (Steps & Seed)' })
    .click();
  await page.locator('#new-gen-steps-input').locator('input').fill('16');
  await page.locator('#confirm-new-generation-button').locator('button').click();

  const launchpad = page.getByTestId('empty-canvas-launchpad');
  await expect(launchpad).toBeVisible();

  // Click "+ Headline + Subject" scaffold on empty canvas -> creates 2 boxes & composes scene narrative
  await page.locator('#launchpad-poster-button').locator('button').click();
  await expect(launchpad).toBeHidden();
  await page.locator('#layer-btn-scene').locator('button').click();
  const narrativeInput = page.locator('#field-high-level-description').locator('textarea');
  await expect(narrativeInput).not.toHaveValue('');

  // Clear narrative and click "Draft Scene from Boxes" in Scene & Camera
  await narrativeInput.fill('');
  await page.locator('#compose-scene-from-boxes-button').locator('button').click();
  await expect(narrativeInput).toContainText('STUDIO EDITION');

  // 3. Open "+ New" -> "Start from Image" with Sample Ceramics Plate & Edit Source intent
  await page.locator('#new-generation-button').locator('button').click();
  await page.locator('#new-gen-start-mode').getByText('Start from Image').click();
  await page.locator('#new-gen-use-sample-button').locator('button').click();
  await expect(page.getByTestId('new-gen-image-preview')).toBeVisible();
  await page.locator('#confirm-new-generation-button').locator('button').click();

  await expect(page.locator('#workflow-mode-trigger')).toContainText('Mode: Edit Image');
  await expect(page.locator('#canvas-generate-button')).toContainText('Prepare Request');
  await expect(page.getByTestId('reference-role-controls')).toBeVisible();
});

test('guides Reference Strip role assignment, palette extraction, proactive operation suggestion, spatial instruction sync, and A/B generation comparison', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Load sample plate directly from the docked Reference Strip & extract its pixel palette into Style
  await page.locator('#strip-load-sample-button').locator('button').click();
  await expect(page.getByTestId('reference-role-controls')).toBeVisible();
  await page.locator('#extract-apply-palette-button').locator('button').click();

  const paletteCount = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app') as HTMLElement & {
      store: {
        studioStore: { draft: { get: () => { caption: { colorPalette: readonly string[] } } } };
      };
    };
    return app.store.studioStore.draft.get().caption.colorPalette.length;
  });
  expect(paletteCount).toBeGreaterThanOrEqual(4);

  // 2. Select Element #1 and use 1-click Quick Spatial Placement ("Right Third")
  const bbox1 = page.locator('#canvas-bbox-el-1');
  await bbox1.click();
  await page.locator('#field-element-0-place-right-third').locator('button').click();

  // Verify live on-canvas "Moved" edit delta badge and proactive Operation Suggestion banner
  await expect(bbox1.locator('.bbox-edit-badge')).toHaveText('Moved');
  await expect(page.getByTestId('reference-edit-delta-badge')).toContainText('change');
  const suggestionBanner = page.getByTestId('operation-suggestion-banner');
  await expect(suggestionBanner).toBeVisible();

  // Verify single-window 100dvh layout & zero axe-core accessibility violations with Reference Strip + Suggestion Banner active
  const viewportFit = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(viewportFit.scrollHeight).toBe(viewportFit.innerHeight);

  const axeReport = await new AxeBuilder({ page }).analyze();
  expect(axeReport.violations).toEqual([]);

  // 3. Accept proactive suggestion ("Switch to Edit Image") and prepare the edit request
  await suggestionBanner
    .locator('en-button')
    .filter({ hasText: 'Switch to Edit Image' })
    .locator('button')
    .click();
  await expect(page.locator('#workflow-mode-trigger')).toContainText('Mode: Edit Image');
  // Boxes remain interactive on canvas in Edit Image mode!
  await expect(bbox1).toBeVisible();

  await page.locator('#canvas-generate-button').locator('button').click();
  await expect(page.getByTestId('pretty-json-output')).toContainText('instruction_caption');

  // 4. Switch to Create mode via topbar Workflow Mode switcher (full clickable row), generate an image, and toggle A/B Split Compare
  await page.locator('#workflow-mode-trigger').locator('button').click();
  await page.locator('#workflow-switch-generate').click();
  await expect(page.locator('#canvas-generate-button')).toContainText('Generate');

  await page.locator('#canvas-generate-button').locator('button').click();
  await expect
    .poll(async () => page.locator('.asset-card').count(), { timeout: 10000 })
    .toBeGreaterThanOrEqual(2);

  // Verify Reference Strip is collapsible, resizable, and displays human-readable titles (no raw hex hashes)
  await expect(page.locator('#reference-strip-splitter')).toBeVisible();
  const assetLabels = await page.locator('.asset-card en-button').allInnerTexts();
  expect(assetLabels.some((lbl) => /^[0-9a-f]{16,}/i.test(lbl.trim()))).toBe(false);

  await page.locator('#compare-ab-toggle').locator('button').click();
  await expect(page.getByTestId('ab-compare-overlay')).toBeVisible();
  await expect(page.getByTestId('ab-compare-badges')).toContainText('A ·');

  await page.locator('#exit-ab-compare-button').locator('button').click();
  await expect(page.getByTestId('ab-compare-overlay')).toBeHidden();
});

test('deep-links all blocking validation issues, supports individual & batch Auto Resolve, Start from Prompt, 1-click & drag Magic Item, shared Palette Extractor, and zero accordion TypeErrors', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Clicking layer buttons inside the left <en-accordion> must never throw `sections is not iterable`
  await page.locator('#layer-btn-style').locator('button').click();
  await page.locator('#layer-btn-background').locator('button').click();
  await page.locator('#layer-btn-scene').locator('button').click();
  expect(pageErrors).toEqual([]);

  // 2. Start Empty Frame with only narrative & cleared background -> triggers multiple blocking issues
  await page.locator('#new-generation-button').locator('button').click();
  await page.locator('#new-gen-blank-scaffold').getByText('Empty Frame').click();
  await page.locator('#confirm-new-generation-button').locator('button').click();

  await page
    .locator('#field-high-level-description')
    .locator('textarea')
    .fill('A family of tiny elephants graze under the shade of a magic mushroom forest.');
  await page.locator('#layer-btn-background').locator('button').click();
  await page.locator('#field-background').locator('textarea').fill('');

  // Submit -> reveals validation summary with individual Auto Resolve buttons AND single Auto Resolve Batch button
  await page.locator('#canvas-generate-button').locator('button').click();
  const validationPanel = page.getByTestId('validation-panel');
  await expect(validationPanel).toBeVisible();
  await expect(page.locator('#auto-resolve-batch-button')).toBeVisible();
  const singleResolveCount = await page
    .getByTestId('validation-auto-resolve-list')
    .locator('en-button[data-resolve-path]')
    .count();
  expect(singleResolveCount).toBeGreaterThanOrEqual(2);

  // Clicking the elements issue link deep-links straight to #field-add-obj-element
  await validationPanel
    .locator('en-validation-summary')
    .locator('a', { hasText: 'compositional_deconstruction.elements' })
    .click();
  await expect(page.locator('#field-add-obj-element')).toBeVisible();

  // Click Auto Resolve Batch -> LLM resolves missing background & elements cleanly
  await page.locator('#auto-resolve-batch-button').locator('button').click();
  await expect(validationPanel).toBeHidden({ timeout: 8000 });
  await expect(page.locator('.bbox-item')).toHaveCount(1);

  // 3. Start from Prompt inside "+ New" dialog expands natural-language prompt into positioned boxes
  await page.locator('#new-generation-button').locator('button').click();
  await page.locator('#new-gen-start-mode').getByText('Start from Prompt').click();
  await page
    .locator('#new-gen-prompt-input')
    .locator('textarea')
    .fill('A sunlit greenhouse with terracotta pots and hanging ferns');
  await page.locator('#confirm-new-generation-button').locator('button').click();
  await expect(page.locator('.bbox-item').first()).toBeVisible({ timeout: 8000 });

  // 4. Select Magic tool -> 1-click Auto-Place Now AND drag-on-canvas auto-populates LLM element at locked bbox
  const countBeforeMagic = await page.locator('.bbox-item').count();
  await page.locator('#tool-magic-element').locator('button').click();
  await expect(page.getByTestId('magic-element-bar')).toBeVisible();
  await page.locator('#magic-auto-place-button').locator('button').click();
  await expect(page.locator('.bbox-item')).toHaveCount(countBeforeMagic + 1, { timeout: 8000 });

  // Drag on canvas while Magic tool is selected -> creates box at dragged region and auto-fills via LLM
  await page.locator('#tool-magic-element').locator('button').click();
  const artboard = page.locator('.artboard');
  const artRect = await artboard.boundingBox();
  expect(artRect).not.toBeNull();
  if (artRect) {
    await page.mouse.move(artRect.x + artRect.width * 0.12, artRect.y + artRect.height * 0.15);
    await page.mouse.down();
    await page.mouse.move(artRect.x + artRect.width * 0.42, artRect.y + artRect.height * 0.45, {
      steps: 6,
    });
    await page.mouse.up();
  }
  await expect(page.locator('.bbox-item')).toHaveCount(countBeforeMagic + 2, { timeout: 8000 });

  // 5. Shared Image Palette Extractor inside Style & Palette extracts swatches from uploaded PNG & applies to Style Palette
  await page.locator('#layer-btn-style').locator('button').click();
  await expect(page.getByTestId('palette-extractor')).toBeVisible();
  await page.locator('#palette-extractor-file-input').setInputFiles({
    name: 'emerald-reference.png',
    mimeType: 'image/png',
    buffer: VALID_PNG,
  });
  await expect(page.getByTestId('palette-extractor-preview')).toBeVisible({ timeout: 5000 });
  await page.locator('#palette-extractor-replace-button').locator('button').click();

  const axeReport = await new AxeBuilder({ page }).analyze();
  expect(axeReport.violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('supports full-row Workflow Mode clicks, Compile feedback + Debug State Dump, bbox-tag visibility toggle, proactive AI sync proposal, and live Typography controls with LLM prompt sync', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Clicking anywhere on the Workflow & Operation Mode option card (not just the Use pill) switches modes
  await page.locator('#workflow-mode-trigger').locator('button').click();
  await page.locator('#workflow-switch-edit .workflow-option-desc').click();
  await expect(page.locator('#workflow-mode-trigger')).toContainText('Mode: Edit Image');
  await expect(page.locator('#canvas-generate-button')).toContainText('Prepare Request');

  // 2. Pressing Prepare Request displays clear banner + Prepared Request card even when already on JSON tab, plus Debug State Dump
  await page.locator('#layer-btn-json').click();
  await page.locator('#canvas-generate-button').locator('button').click();
  await expect(page.getByTestId('run-feedback-banner')).toBeVisible();
  await expect(page.getByTestId('compiled-envelope-card')).toBeVisible();
  await expect(page.getByTestId('compiled-envelope-card')).toContainText('Prepared EDIT Request');

  await page.locator('#toggle-debug-ui-button').locator('button').click();
  await expect(page.getByTestId('debug-telemetry-bar')).toContainText('POST /api/generate');
  await page.locator('#open-debug-dump-button').locator('button').click();
  await expect(page.getByTestId('debug-trace-list')).toContainText('POST /api/generate');
  const dumpText = (await page.getByTestId('debug-state-dump-json').textContent()) ?? '{}';
  const parsedDump = JSON.parse(dumpText) as {
    workflow: { operation: string; localDiffusionBearSupport: string };
    lastCompiledEnvelope: { operation: string } | null;
  };
  expect(parsedDump.workflow.operation).toBe('edit');
  expect(parsedDump.workflow.localDiffusionBearSupport).toBe('caption-compile-only');
  expect(parsedDump.lastCompiledEnvelope?.operation).toBe('edit');

  // Close debug drawer & switch back to Create mode
  await page.keyboard.press('Escape');
  await page.locator('#compiled-switch-to-create-button').locator('button').click();
  await expect(page.locator('#canvas-generate-button')).toContainText('Generate');

  // 3. Toggle .bbox-tag visibility off and back on via canvas subbar Tags toggle
  await expect(page.locator('.bbox-tag')).toHaveCount(3);
  await page.locator('#toggle-bbox-tags-button').locator('button').click();
  await expect(page.locator('.bbox-tag')).toHaveCount(0);
  await expect(page.locator('.bbox-item')).toHaveCount(3);
  await page.locator('#toggle-bbox-tags-button').locator('button').click();
  await expect(page.locator('.bbox-tag')).toHaveCount(3);

  // 4. Deleting an element proactively triggers background LLM sync proposal -> user accepts in 1 click
  await page.locator('#canvas-bbox-el-2').click();
  await page.locator('#field-element-1-remove').locator('button').click();
  await expect(page.getByTestId('proactive-sync-banner')).toBeVisible({ timeout: 5000 });
  await page.locator('#accept-proactive-sync-button').locator('button').click();
  await expect(page.getByTestId('proactive-sync-banner')).toBeHidden();
  await page.locator('#layer-btn-json').click();
  const syncedJson = JSON.parse(
    (await page.getByTestId('pretty-json-output').textContent()) ?? '{}',
  ) as { high_level_description: string };
  expect(syncedJson.high_level_description.includes('dripper')).toBe(false);

  // 5. Add a Typography element, customize Font Family, Italic, Alignment, and Size -> live canvas preview & automatic LLM prompt sync
  await page.locator('#rail-add-text-button').locator('button').click();
  await expect(page.getByTestId('typography-controls')).toBeVisible();
  const textInput = page.locator('en-text-field[id$="-text"]').locator('input');
  await textInput.fill('OPEN LATE');

  await page.locator('#typo-toggle-italic').locator('button').click();
  await page.locator('#typo-align-left').locator('button').click();

  // Wait for automatic debounced Ollama typography sync to rewrite element.desc
  const descTextarea = page.locator('en-textarea[id$="-desc"]').locator('textarea');
  await expect
    .poll(async () => (await descTextarea.inputValue()).toLowerCase(), { timeout: 6000 })
    .toContain('italicized');
  expect((await descTextarea.inputValue()).toLowerCase()).toContain('left');
  await expect(page.getByTestId('typography-sync-badge')).toContainText('Description Updated');

  // Verify live canvas text preview reflects italic & left-aligned styling
  const previewStyle = await page.locator('.bbox-text-preview').first().getAttribute('style');
  expect(previewStyle).toContain('font-style:italic');
  expect(previewStyle).toContain('text-align:left');

  const axeReport = await new AxeBuilder({ page }).analyze();
  expect(axeReport.violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('handles Magic Auto-Place offline gracefully with aligned controls, resizes & scrolls Reference Strip with single-line badges, and toggles text preview overlay', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Magic Auto-Place alignment & offline resilience (abort network call -> zero pageerror, local fallback still places item)
  await page.route('**/api/ollama/magic-element', (route) => route.abort('failed'));
  const beforeMagic = await page.locator('.bbox-item').count();
  await page.locator('#tool-magic-element').locator('button').click();
  await expect(page.getByTestId('magic-element-bar')).toBeVisible();

  const alignMetrics = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app');
    const ideaField = app?.shadowRoot?.querySelector('#magic-idea-input');
    const autoBtn = app?.shadowRoot?.querySelector('#magic-auto-place-button');
    const ideaRect = ideaField?.getBoundingClientRect();
    const btnRect = autoBtn?.getBoundingClientRect();
    return {
      bottomDiffPx: ideaRect && btnRect ? Math.abs(ideaRect.bottom - btnRect.bottom) : 999,
    };
  });
  expect(alignMetrics.bottomDiffPx).toBeLessThanOrEqual(4);

  await page.locator('#magic-auto-place-button').locator('button').click();
  await expect(page.locator('.bbox-item')).toHaveCount(beforeMagic + 1, { timeout: 5000 });
  expect(pageErrors).toEqual([]);
  await page.unroute('**/api/ollama/magic-element');

  // 2. Reference Strip internal vertical scroll, functional splitter resizing, and single-line edit delta badge
  await page.locator('#strip-load-sample-button').locator('button').click();
  await expect(page.locator('#reference-strip-splitter')).toBeVisible();
  await page.locator('#canvas-bbox-el-1').click();
  await page.locator('#field-element-0-place-right-third').locator('button').click();

  const stripMetricsBefore = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app');
    const strip = app?.shadowRoot?.querySelector('#canvas-reference-strip');
    const splitter = app?.shadowRoot?.querySelector('#reference-strip-splitter');
    const body = strip?.shadowRoot?.querySelector('.strip-body');
    const badge = strip?.shadowRoot?.querySelector('[data-testid="reference-edit-delta-badge"]');
    return {
      stripHeight: strip?.getBoundingClientRect().height ?? 0,
      splitterMin: splitter?.getAttribute('aria-valuemin'),
      splitterMax: splitter?.getAttribute('aria-valuemax'),
      bodyOverflowY: body ? getComputedStyle(body).overflowY : '',
      badgeHeight: badge?.getBoundingClientRect().height ?? 999,
    };
  });
  expect(Number(stripMetricsBefore.splitterMin)).toBeLessThan(
    Number(stripMetricsBefore.splitterMax),
  );
  expect(stripMetricsBefore.bodyOverflowY).toBe('auto');
  expect(stripMetricsBefore.badgeHeight).toBeLessThan(30);

  // Resize Reference Strip taller via ArrowUp on the focusable splitter
  const stripSplitter = page.locator('#reference-strip-splitter');
  await stripSplitter.focus();
  await page.keyboard.press('Shift+ArrowUp');

  await expect
    .poll(async () => {
      return page.evaluate(() => {
        const app = document.querySelector('ideogram-canvas-app');
        const strip = app?.shadowRoot?.querySelector('#canvas-reference-strip');
        return Math.round(strip?.getBoundingClientRect().height ?? 0);
      });
    })
    .toBeGreaterThan(stripMetricsBefore.stripHeight + 25);

  // 3. Text element preview fills bounding box & can be omitted via canvas subbar Text toggle
  await page.locator('#rail-add-text-button').locator('button').click();
  await page.locator('en-text-field[id$="-text"]').locator('input').fill('NEON CAFE');
  await expect(page.locator('.bbox-text-preview')).toHaveCount(1);

  await page.locator('#toggle-text-preview-button').locator('button').click();
  await expect(page.locator('.bbox-text-preview')).toHaveCount(0);
  await page.locator('#toggle-text-preview-button').locator('button').click();
  await expect(page.locator('.bbox-text-preview')).toHaveCount(1);

  const axeReport = await new AxeBuilder({ page }).analyze();
  expect(axeReport.violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('persists active canvas layout and matching generated image cohesively across page refreshes and reverts all state cleanly when persisted state is invalid', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Edit narrative + generate image -> reload restores BOTH layout & generated image together
  await page
    .locator('#field-high-level-description')
    .locator('textarea')
    .fill('Warm rainy evening inside a cedar-lined jazz listening bar with amber lamps.');
  await page.locator('#canvas-generate-button').locator('button').click();

  await expect
    .poll(
      async () => {
        return page.evaluate(() => {
          const app = document.querySelector('ideogram-canvas-app') as HTMLElement & {
            store: { snapshot: { get: () => { activeFrameId: string | null } } };
          };
          return app.store.snapshot.get().activeFrameId;
        });
      },
      { timeout: 10000 },
    )
    .toMatch(/^img_job_canvas_/);

  await page.waitForTimeout(350);
  await page.reload();

  await expect
    .poll(async () =>
      page.locator('#field-high-level-description').locator('textarea').inputValue(),
    )
    .toContain('jazz listening bar');

  const restoredFrameId = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app') as HTMLElement & {
      store: { snapshot: { get: () => { activeFrameId: string | null } } };
    };
    return app.store.snapshot.get().activeFrameId;
  });
  expect(restoredFrameId).toMatch(/^img_job_canvas_/);

  // 2. Corrupt persisted session -> reload reverts ALL state cleanly (default layout AND no orphaned image overlay)
  await page.evaluate(() => {
    localStorage.setItem('ideogram:canvas-active-session:v1', '{invalid-json');
  });
  await page.reload();

  await expect
    .poll(async () =>
      page.locator('#field-high-level-description').locator('textarea').inputValue(),
    )
    .toContain('ceramicist');

  const revertedActiveFrame = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app') as HTMLElement & {
      store: { snapshot: { get: () => { activeFrameId: string | null } } };
    };
    return app.store.snapshot.get().activeFrameId;
  });
  expect(revertedActiveFrame).toBeNull();

  const axeReport = await new AxeBuilder({ page }).analyze();
  expect(axeReport.violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('hydrates cleanly with persisted preferences and supports mouse pointer dragging, resizing, and Undo/Redo on canvas elements', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Mutate client preferences (hide bbox tags, explicit dark appearance) and move Element #1 so persisted state differs from SSR defaults
  await page.locator('#toggle-bbox-tags-button').locator('button').click();
  await page.locator('#canvas-bbox-el-1').click();
  const xMinInput = page.locator('#field-element-0-bbox-xmin').locator('input');
  const yMinInput = page.locator('#field-element-0-bbox-ymin').locator('input');
  const xMaxInput = page.locator('#field-element-0-bbox-xmax').locator('input');
  const yMaxInput = page.locator('#field-element-0-bbox-ymax').locator('input');
  await xMinInput.fill('80');
  await xMinInput.press('Enter');
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    const raw = localStorage.getItem('ideogram:canvas-ui-prefs:v1');
    const prefs = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    localStorage.setItem(
      'ideogram:canvas-ui-prefs:v1',
      JSON.stringify({ ...prefs, appearance: 'dark' }),
    );
  });

  // 2. Reload with persisted prefs + session -> zero hydration errors, studio theme wins cascade order, single bbox node, 8 resize handles visible
  await page.reload();
  const themeCascadeState = await page.evaluate(() => {
    const headNodes = Array.from(document.head.querySelectorAll('style, link[rel="stylesheet"]'));
    const defaultTokensIdx = headNodes.findIndex((n) => n.id === 'en-reve-default-tokens');
    const studioThemeIdx = headNodes.findIndex((n) => n.id === 'en-reve-ideogram-studio-theme');
    return {
      appearance: document.documentElement.dataset.enAppearance,
      theme: document.documentElement.dataset.enTheme,
      defaultTokensIdx,
      studioThemeIdx,
      totalStyleNodes: headNodes.length,
    };
  });
  expect(themeCascadeState.appearance).toBe('dark');
  expect(themeCascadeState.theme).toBe('ideogram-studio');
  expect(themeCascadeState.defaultTokensIdx).toBeGreaterThanOrEqual(0);
  expect(themeCascadeState.studioThemeIdx).toBe(themeCascadeState.totalStyleNodes - 1);
  expect(themeCascadeState.studioThemeIdx).toBeGreaterThan(themeCascadeState.defaultTokensIdx);

  const bbox1 = page.locator('#canvas-bbox-el-1');
  await expect(bbox1).toHaveCount(1);
  await expect(xMinInput).toHaveValue('80');
  await expect(bbox1.locator('.resize-handle')).toHaveCount(8);

  // 3. Mouse-drag Element #1 on the canvas and confirm both rendered box position and Inspector coordinates update
  const beforeDragBox = await bbox1.boundingBox();
  if (!beforeDragBox) throw new Error('Expected Element #1 bounding box before drag');
  const beforeXMin = Number(await xMinInput.inputValue());
  const beforeYMin = Number(await yMinInput.inputValue());

  await page.mouse.move(
    beforeDragBox.x + beforeDragBox.width / 2,
    beforeDragBox.y + beforeDragBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    beforeDragBox.x + beforeDragBox.width / 2 + 90,
    beforeDragBox.y + beforeDragBox.height / 2 + 45,
    { steps: 8 },
  );
  await page.mouse.up();

  await expect
    .poll(async () => Number(await xMinInput.inputValue()))
    .toBeGreaterThan(beforeXMin + 80);
  await expect
    .poll(async () => Number(await yMinInput.inputValue()))
    .toBeGreaterThan(beforeYMin + 30);
  const afterDragBox = await bbox1.boundingBox();
  if (!afterDragBox) throw new Error('Expected Element #1 bounding box after drag');
  expect(afterDragBox.x).toBeGreaterThan(beforeDragBox.x + 60);
  expect(afterDragBox.y).toBeGreaterThan(beforeDragBox.y + 25);

  // 4. Undo / Redo reverts and re-applies the pointer drag cleanly
  const movedXMin = await xMinInput.inputValue();
  await page.locator('#undo-button').locator('button').click();
  await expect(xMinInput).toHaveValue(String(beforeXMin));
  await page.locator('#redo-button').locator('button').click();
  await expect(xMinInput).toHaveValue(movedXMin);

  // 5. Mouse-resize via bottom-right handle (se) updates box dimensions & Inspector Bottom/Right coordinates
  const beforeXMax = Number(await xMaxInput.inputValue());
  const beforeYMax = Number(await yMaxInput.inputValue());
  const seHandle = bbox1.locator('.resize-handle[data-dir="se"]');
  const handleBox = await seHandle.boundingBox();
  if (!handleBox) throw new Error('Expected SE resize handle bounding box');

  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    handleBox.x + handleBox.width / 2 + 55,
    handleBox.y + handleBox.height / 2 + 40,
    { steps: 6 },
  );
  await page.mouse.up();

  await expect
    .poll(async () => Number(await xMaxInput.inputValue()))
    .toBeGreaterThan(beforeXMax + 40);
  await expect
    .poll(async () => Number(await yMaxInput.inputValue()))
    .toBeGreaterThan(beforeYMax + 25);
  expect(pageErrors).toEqual([]);
});

test('aligns panel headers and closed footer to equal height, restores cached panel sizes pre-paint, and confirms before generating while LLM updates are active', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/canvas`);

  // 1. Aligned panel headers (Left Layers header, Center Canvas toolbar, Right Inspector tab bar) & closed Reference Strip footer share the exact same height
  const barHeights = await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app');
    const sr = app?.shadowRoot;
    const leftHeader =
      sr?.querySelector('.layer-panel-header')?.getBoundingClientRect().height ?? 0;
    const centerBar = sr?.querySelector('.canvas-subbar')?.getBoundingClientRect().height ?? 0;
    const inspector = sr?.querySelector('ideogram-jit-inspector');
    const inspectorBar =
      inspector?.shadowRoot?.querySelector('.jit-tab-bar')?.getBoundingClientRect().height ?? 0;
    const strip = sr?.querySelector('ideogram-reference-strip');
    const stripHostHeight = strip?.getBoundingClientRect().height ?? 0;
    const stripHeader =
      strip?.shadowRoot?.querySelector('.strip-header')?.getBoundingClientRect().height ?? 0;
    return { leftHeader, centerBar, inspectorBar, stripHostHeight, stripHeader };
  });
  expect(barHeights.leftHeader).toBeGreaterThanOrEqual(42);
  expect(Math.abs(barHeights.leftHeader - barHeights.centerBar)).toBeLessThanOrEqual(1);
  expect(Math.abs(barHeights.leftHeader - barHeights.inspectorBar)).toBeLessThanOrEqual(1);
  expect(Math.abs(barHeights.leftHeader - barHeights.stripHeader)).toBeLessThanOrEqual(1);
  expect(Math.abs(barHeights.leftHeader - barHeights.stripHostHeight)).toBeLessThanOrEqual(1);

  // 2. Cached resizable panel dimensions hydrate as --studio-prepaint-* CSS custom properties on reload
  await page.evaluate(() => {
    const raw = localStorage.getItem('ideogram:canvas-ui-prefs:v1');
    const prefs = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    localStorage.setItem(
      'ideogram:canvas-ui-prefs:v1',
      JSON.stringify({
        ...prefs,
        leftSplitPct: 24,
        inspectorRightSplitPct: 62,
        inspectorBottomSplitPct: 54,
        referenceStripHeightPx: 240,
      }),
    );
  });
  await page.reload();
  const prepaintVars = await page.evaluate(() => {
    const s = document.documentElement.style;
    return {
      left: s.getPropertyValue('--studio-prepaint-left-pct'),
      inspRight: s.getPropertyValue('--studio-prepaint-inspector-right-pct'),
      inspBottom: s.getPropertyValue('--studio-prepaint-inspector-bottom-pct'),
      stripH: s.getPropertyValue('--studio-prepaint-strip-height'),
    };
  });
  expect(prepaintVars).toEqual({
    left: '24%',
    inspRight: '62%',
    inspBottom: '54%',
    stripH: '240px',
  });

  // 3. When LLM-based updates are active, clicking Generate asks for confirmation before submitting
  let generateRequests = 0;
  await page.route('**/api/generate', async (route) => {
    generateRequests += 1;
    await route.continue();
  });

  await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app') as HTMLElement & {
      store: { setProactiveNormalizationBusy: (busy: boolean) => void };
    };
    app.store.setProactiveNormalizationBusy(true);
  });

  await page.locator('#canvas-generate-button').locator('button').click();
  const confirmDialog = page.locator('#llm-active-confirm-dialog');
  await expect(confirmDialog.locator('dialog')).toBeVisible();
  expect(generateRequests).toBe(0);

  // Cancel & Wait keeps generation unstarted
  await page.locator('#llm-confirm-cancel-button').locator('button').click();
  await expect(confirmDialog.locator('dialog')).toBeHidden();
  expect(generateRequests).toBe(0);

  // Clicking Generate again and choosing "Generate Anyway" proceeds with generation
  await page.locator('#canvas-generate-button').locator('button').click();
  await expect(confirmDialog.locator('dialog')).toBeVisible();
  await page.locator('#llm-confirm-generate-anyway-button').locator('button').click();
  await expect(confirmDialog.locator('dialog')).toBeHidden();
  await expect.poll(() => generateRequests, { timeout: 5000 }).toBe(1);

  await page.evaluate(() => {
    const app = document.querySelector('ideogram-canvas-app') as HTMLElement & {
      store: { setProactiveNormalizationBusy: (busy: boolean) => void };
    };
    app.store.setProactiveNormalizationBusy(false);
  });
  await page.unroute('**/api/generate');

  // 4. Background server-side validation runs automatically and marks JSON tab as Verified
  await page.locator('#layer-btn-json').click();
  await expect(page.getByTestId('canvas-server-validation-badge')).toContainText('Verified', {
    timeout: 8000,
  });

  expect(pageErrors).toEqual([]);
});
