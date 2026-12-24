import { createServer, type Server } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { startIdeogramNodeServer } from '../../src/server/standalone.js';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let mockDbServer: Server;
let mockDbPort = 0;
let studioServer: Awaited<ReturnType<typeof startIdeogramNodeServer>>;
let jobCounter = 0;

test.beforeAll(async () => {
  mockDbServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/api/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [{ id: 'ideogram-4.6-dev-fp8', label: 'Ideogram 4.6 Dev FP8', installed: true }],
        }),
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/generate') {
      jobCounter += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ job_id: `job_pro_${jobCounter}` }));
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/jobs/')) {
      const id = url.pathname.split('/').pop() ?? 'job_pro_1';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'done',
          last_result: { id: `img_${id}`, seed: 4200 + jobCounter },
        }),
      );
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/images/')) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(TINY_PNG_BYTES);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    mockDbServer.listen(0, '127.0.0.1', () => {
      const addr = mockDbServer.address();
      mockDbPort = typeof addr === 'object' && addr ? addr.port : 0;
      resolve();
    });
  });

  studioServer = await startIdeogramNodeServer({
    port: 0,
    diffusionBear: {
      baseUrl: `http://127.0.0.1:${mockDbPort}`,
      pollIntervalMs: 30,
    },
  });
});

test.afterAll(async () => {
  await studioServer?.close();
  await new Promise<void>((resolve) => mockDbServer?.close(() => resolve()));
});

test('Canvas Pro (/canvas-pro) hydrates cleanly with zero axe violations, JIT Idea Shelf, Proximity HUD, and live render', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(`${studioServer.url}/canvas-pro`, { waitUntil: 'networkidle' });
  await expect(page.locator('ideogram-canvas-pro-app')).toBeVisible();
  await expect(page.locator('ideogram-surface-nav a[data-surface="canvas-pro"]')).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.locator('ideogram-surface-nav a[data-studio-lens="pro"]')).toHaveAttribute(
    'data-active',
    'true',
  );

  // Summon JIT Idea Shelf via button, add a quick subject idea, verify Proximity HUD Mute & Save.
  await page.locator('[data-open-idea-palette]').click();
  await expect(page.locator('ideogram-jit-idea-palette')).toHaveAttribute('open', '');
  const quickInput = page.locator('[data-quick-idea-input]');
  await quickInput.fill('Brass espresso tamper');
  await quickInput.press('Enter');

  // Newly added idea region is selected and displays its Proximity HUD.
  const selectedRegion = page.locator('[data-idea-region][data-selected="true"]');
  await expect(selectedRegion).toBeVisible();
  const muteBtn = selectedRegion.locator('[data-mute-idea]');
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'false');
  await muteBtn.click();
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'true');
  await muteBtn.click();
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'false');

  // Switch Look preset via floating composer token popover.
  await page.locator('[data-composer-token="look"]').click();
  await page.locator('[data-look-preset="look_risograph"]').click();
  await expect(page.locator('[data-composer-token="look"]')).toContainText('Risograph Print');

  // Render via mock DiffusionBear and verify take pill appears.
  await page.locator('[data-composer-render]').click();
  await expect(page.locator('#canvas-pro-take-trigger')).toBeVisible();

  // Verify zero accessibility violations.
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.html).join('; ')})`)).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('Boards Pro (/boards-pro) supports Make (Variation Matrix) -> Remix (Cross-Pollinate) -> Compare (Delta Diff) -> Learn (Star & Save to Elements)', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(`${studioServer.url}/boards-pro`, { waitUntil: 'networkidle' });
  await expect(page.locator('ideogram-boards-pro-app')).toBeVisible();
  await expect(page.locator('ideogram-surface-nav a[data-surface="boards-pro"]')).toHaveAttribute(
    'aria-current',
    'page',
  );

  // Starter board has 3 artboards shared with /boards.
  const frames = page.locator('article[data-pro-frame]');
  await expect(frames).toHaveCount(3);

  // 1. MAKE: Open Variation Matrix and create 2 frames (2 default looks selected).
  await page.locator('[data-open-matrix]').click();
  await page.locator('[data-confirm-matrix]').click();
  await expect(frames).toHaveCount(5);

  // 2. REMIX: The 2 newly created matrix frames are auto-selected -> Multi-Frame bar is visible.
  await expect(page.locator('[data-multi-frame-bar]')).toBeVisible();
  await page.locator('[data-cross-pollinate]').click();
  await expect(frames).toHaveCount(6);

  // 3. COMPARE: Shift-select 2 frames and open Compare Loupe.
  await frames.nth(0).click();
  await frames.nth(3).click({ modifiers: ['Shift'] });
  await page.locator('[data-open-compare]').click();
  await expect(page.locator('ideogram-compare-loupe')).toHaveAttribute('open', '');
  await expect(page.locator('[data-compare-col]')).toHaveCount(2);

  // 4. LEARN: Star a winner inside Compare, close Compare, verify topbar Winners Insights & Save to Elements.
  await page.locator('[data-compare-star]').first().click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-winners-badge]')).toBeVisible();
  await page.locator('[data-winners-badge]').click();
  await expect(page.locator('[data-harvest-insight]').first()).toHaveText('Save to Elements');
  await page.locator('[data-harvest-insight]').first().click();

  // Verify zero accessibility violations.
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.html).join('; ')})`)).toEqual([]);
  expect(pageErrors).toEqual([]);
});
