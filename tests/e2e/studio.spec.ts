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
let lastDiffusionBearPayloads: Record<string, unknown>[] = [];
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
      const jobId = `job_e2e_${jobCounter}`;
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
      if (count === 1) {
        res.end(
          JSON.stringify({
            status: 'running',
            progress: { step: 6, steps: 12, eta_seconds: 1.5 },
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            status: 'done',
            last_result: { id: `img_${jobId}`, seed: 818283 },
          }),
        );
      }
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

  await new Promise<void>((resolveListen) => {
    mockDiffusionBear.listen(0, '127.0.0.1', () => resolveListen());
  });
  const dbAddr = mockDiffusionBear.address();
  const dbPort = typeof dbAddr === 'object' && dbAddr ? dbAddr.port : 8001;

  studioServer = await startIdeogramNodeServer({
    port: 0,
    diffusionBear: {
      baseUrl: `http://127.0.0.1:${dbPort}`,
      pollIntervalMs: 30,
    },
  });
});

test.afterAll(async () => {
  await studioServer?.close();
  await new Promise<void>((resolveClose) => {
    mockDiffusionBear?.close(() => resolveClose());
  });
});

test.beforeEach(() => {
  lastDiffusionBearPayloads = [];
});

test('hydrates SSR document cleanly, passes axe accessibility audit, and renders sequential JSON', async ({
  page,
}) => {
  await page.goto(studioServer.url);

  await expect(
    page.getByRole('heading', { name: 'Ideogram 4.6 Dev Prompt & Generation Studio' }),
  ).toBeVisible();

  const themeState = await page.evaluate(() => {
    const headNodes = Array.from(document.head.querySelectorAll('style, link[rel="stylesheet"]'));
    return {
      theme: document.documentElement.dataset.enTheme,
      defaultTokensIdx: headNodes.findIndex((n) => n.id === 'en-reve-default-tokens'),
      studioThemeIdx: headNodes.findIndex((n) => n.id === 'en-reve-ideogram-studio-theme'),
      totalStyleNodes: headNodes.length,
    };
  });
  expect(themeState.theme).toBe('ideogram-studio');
  expect(themeState.defaultTokensIdx).toBeGreaterThanOrEqual(0);
  expect(themeState.studioThemeIdx).toBe(themeState.totalStyleNodes - 1);
  expect(themeState.studioThemeIdx).toBeGreaterThan(themeState.defaultTokensIdx);

  const jsonPre = page.getByTestId('pretty-json-output');
  await expect(jsonPre).toBeVisible();
  const parsed = JSON.parse((await jsonPre.textContent()) ?? '{}') as Record<string, unknown>;

  expect(Object.keys(parsed)).toEqual([
    'high_level_description',
    'style_description',
    'compositional_deconstruction',
  ]);
  const styleObj = parsed.style_description as Record<string, unknown>;
  expect(Object.keys(styleObj)).toEqual([
    'aesthetics',
    'lighting',
    'photo',
    'medium',
    'color_palette',
  ]);

  const axeScan = await new AxeBuilder({ page }).analyze();
  expect(axeScan.violations).toEqual([]);
});

test('updates JSON grammar across style branch toggles, dynamic typography elements, bbox inputs, and reordering', async ({
  page,
}) => {
  await page.goto(studioServer.url);

  // Switch Style Grammar Branch from Photograph to Art & Design via segmented control radio label
  await page.locator('#field-style-branch label:has(input[value="art_style"])').click();
  const artStyleTextarea = page.locator('#field-style-art-style').locator('textarea');
  await artStyleTextarea.fill('Crisp Bauhaus risograph screenprint geometric shapes');

  const jsonAfterBranch = JSON.parse(
    (await page.getByTestId('pretty-json-output').textContent()) ?? '{}',
  ) as {
    style_description: Record<string, unknown>;
  };
  expect('photo' in jsonAfterBranch.style_description).toBe(false);
  expect(Object.keys(jsonAfterBranch.style_description)).toEqual([
    'aesthetics',
    'lighting',
    'medium',
    'art_style',
    'color_palette',
  ]);

  // Add a Typography element (4th element, index 3)
  await page.locator('#field-add-text-element').locator('button').click();

  const textInput = page.locator('#field-element-3-text').locator('input');
  await textInput.fill('ATELIER NORD');

  const descTextarea = page.locator('#field-element-3-desc').locator('textarea');
  await descTextarea.fill('Heavy uppercase geometric sans-serif title printed in deep slate ink.');

  const yMinInput = page.locator('#field-element-3-bbox-ymin').locator('input');
  await yMinInput.fill('95');

  // Reorder the new typography element up to position 3 (index 2)
  await page.locator('#field-element-3-move-up').locator('button').click();

  const updatedJson = JSON.parse(
    (await page.getByTestId('pretty-json-output').textContent()) ?? '{}',
  ) as {
    compositional_deconstruction: {
      elements: Array<Record<string, unknown>>;
    };
  };

  const movedEl = updatedJson.compositional_deconstruction.elements[2];
  expect(movedEl?.type).toBe('text');
  expect(movedEl?.text).toBe('ATELIER NORD');
  const bbox = Array.isArray(movedEl?.bbox) ? (movedEl.bbox as number[]) : [];
  expect(bbox[0]).toBe(95);
  expect(Object.keys(movedEl ?? {})).toEqual(['type', 'bbox', 'text', 'desc']);
});

test('submits multipart/form-data to local server, completes DiffusionBear job polling, renders image, and locks seed', async ({
  page,
}) => {
  let postedContentType = '';
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/api/generate')) {
      postedContentType = req.headers()['content-type'] ?? '';
    }
  });

  await page.goto(studioServer.url);
  await page.locator('#submit-generate-button').locator('button').click();

  const pkg = page.getByTestId('introspection-package');
  await expect(pkg).toBeVisible({ timeout: 10000 });

  expect(postedContentType.startsWith('multipart/form-data')).toBe(true);
  expect(lastDiffusionBearPayloads.length).toBe(1);
  expect(Object.keys(lastDiffusionBearPayloads[0] ?? {}).sort()).toEqual([
    'height',
    'model',
    'prompt',
    'steps',
    'width',
  ]);

  const renderedImg = pkg.locator('img');
  await expect(renderedImg).toBeVisible();
  const imgLoaded = await renderedImg.evaluate(
    (el: HTMLImageElement) => el.complete && el.naturalWidth > 0,
  );
  expect(imgLoaded).toBe(true);

  // Lock the returned seed into the form control
  await page.locator('#lock-seed-button').locator('button').click();
  const seedInputVal = await page.locator('#field-generation-seed').locator('input').inputValue();
  expect(seedInputVal).toBe('818283');

  const postGenAxe = await new AxeBuilder({ page }).analyze();
  expect(postGenAxe.violations).toEqual([]);
});

test('blocks invalid submission and displays validation summary when required fields are empty', async ({
  page,
}) => {
  await page.goto(studioServer.url);

  // Clear high_level_description to trigger required-field validation
  const hldTextarea = page.locator('#field-high-level-description').locator('textarea');
  await hldTextarea.fill('');

  await page.locator('#submit-generate-button').locator('button').click();

  const summaryRegion = page.getByRole('region', {
    name: 'Resolve Prompt & Envelope Issues Before Submitting',
  });
  await expect(summaryRegion).toBeVisible();
  const itemCount = await page
    .locator('#prompt-validation-summary')
    .evaluate((el: HTMLElement & { items?: unknown[] }) => el.items?.length ?? 0);
  expect(itemCount).toBeGreaterThan(0);
  expect(lastDiffusionBearPayloads.length).toBe(0);
});

test('expands form to Reference Edit operation with instruction_caption and multipart file controls', async ({
  page,
}) => {
  await page.goto(studioServer.url);

  // Programmatically select 'edit' operation through en-select's native select or interaction
  await page.locator('#field-operation').evaluate((host: HTMLElement & { value: string }) => {
    const innerSelect = host.shadowRoot?.querySelector('select');
    if (innerSelect) {
      innerSelect.value = 'edit';
      innerSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });

  await expect(page.locator('#field-high-level-instruction')).toBeVisible();
  await expect(page.locator('#field-reference-images')).toBeVisible();

  const editJson = JSON.parse(
    (await page.getByTestId('pretty-json-output').textContent()) ?? '{}',
  ) as Record<string, unknown>;
  expect(Object.keys(editJson)).toEqual(['instruction_caption']);
});

test('supports Direct Raw JSON editing, canvas-free Typography controls, AI Expansion & Magic Element insertion, and Coherency advisories in Form Studio', async ({
  page,
}) => {
  await page.goto(studioServer.url);

  // 1. Direct Raw JSON Editing & Re-Hydration in Inspector Panel
  await page.locator('#toggle-edit-raw-json-button').locator('button').click();
  const rawArea = page.locator('#raw-json-editor-textarea').locator('textarea');
  await expect(rawArea).toBeVisible();
  const currentRaw = await rawArea.inputValue();
  const parsed = JSON.parse(currentRaw) as { high_level_description: string };
  parsed.high_level_description =
    'Sunlit artisan bakery with crusty sourdough loaves on oak counter.';
  await rawArea.fill(JSON.stringify(parsed, null, 2));
  await page.locator('#apply-raw-json-button').locator('button').click();
  await expect(page.locator('#field-high-level-description').locator('textarea')).toHaveValue(
    'Sunlit artisan bakery with crusty sourdough loaves on oak counter.',
  );

  // 2. Typography Styling Controls appear on text elements without canvas-only preview toggle
  await page.locator('#field-add-text-element').locator('button').click();
  const typoControls = page.locator('ideogram-typography-controls').first();
  await expect(typoControls).toBeVisible();
  await expect(typoControls.locator('#typo-toggle-text-preview')).toHaveCount(0);

  // 3. AI Prompt Expansion card & canvas-free Magic Element bar are present and functional
  await expect(page.locator('#form-expand-prompt-input')).toBeVisible();
  await expect(page.getByTestId('form-magic-element-bar')).toBeVisible();
  const beforeCount = await page.locator('.element-card').count();
  await page.locator('#form-magic-idea-input').locator('input').fill('copper watering can');
  await page.locator('#form-magic-add-obj-button').locator('button').click();
  await expect(page.locator('.element-card')).toHaveCount(beforeCount + 1, { timeout: 8000 });

  // 4. Removing an element referenced in the narrative surfaces the Coherency panel
  await page.locator('#field-element-0-remove').locator('button').click();
  await expect(page.getByTestId('form-coherency-panel')).toBeVisible();

  // 5. Expand with AI sends { prompt } cleanly and updates the form without 400 error
  await page
    .locator('#form-expand-prompt-input')
    .locator('input')
    .fill('Retro Swiss alpine ski poster with crisp typography');
  await page.locator('#form-expand-prompt-button').locator('button').click();
  await expect(page.locator('#form-expand-prompt-button')).not.toContainText('Expanding', {
    timeout: 8000,
  });
  await expect(page.locator('.form-expand-error')).toHaveCount(0);

  // 6. Save prompt and Load into Form from Saved Prompts drawer closes drawer and restores draft
  await page.locator('#form-saved-prompts-trigger').locator('button').click();
  const savedDrawer = page.locator('#form-saved-prompts-drawer');
  await expect(savedDrawer).toHaveAttribute('open', '');
  await page.locator('#form-save-prompt-title input').fill('Bakery Snapshot');
  await page.locator('#form-save-prompt-button').locator('button').click();
  await expect(savedDrawer).toContainText('Bakery Snapshot');

  // Mutate the form description, then click Load into Form
  await page.keyboard.press('Escape');
  await page
    .locator('#field-high-level-description')
    .locator('textarea')
    .fill('Temporary mutated description');
  await page.locator('#form-saved-prompts-trigger').locator('button').click();
  await expect(savedDrawer).toHaveAttribute('open', '');
  await savedDrawer.getByRole('button', { name: 'Load into Form' }).first().click();

  // Drawer MUST close and description MUST revert from temporary mutation
  await expect(savedDrawer).not.toHaveAttribute('open', '');
  await expect(page.locator('#field-high-level-description').locator('textarea')).not.toHaveValue(
    'Temporary mutated description',
  );
});
