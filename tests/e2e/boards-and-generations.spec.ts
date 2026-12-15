import { createServer, type Server } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { startIdeogramNodeServer } from '../../src/server/standalone.js';

// Valid 1x1 opaque terracotta RGBA PNG binary fixture
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x38, 0x53, 0x66, 0xf7,
  0x1f, 0x00, 0x06, 0x12, 0x02, 0x80, 0x92, 0x82, 0xb5, 0x8d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

let mockDiffusionBear: Server;
let mockOllama: Server;
let studioServer: Awaited<ReturnType<typeof startIdeogramNodeServer>>;
let diffusionBearGeneratePayloads: Record<string, unknown>[] = [];
let ollamaSystemOneRequests: Record<string, unknown>[] = [];
let ollamaChatRequests: Record<string, unknown>[] = [];

test.beforeAll(async () => {
  let jobSeq = 0;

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
      diffusionBearGeneratePayloads.push(parsed);
      jobSeq += 1;
      const jobId = `job_boards_${jobSeq}`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ job_id: jobId }));
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/jobs/')) {
      const jobId = url.pathname.slice('/api/jobs/'.length);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'done',
          last_result: { id: `img_${jobId}`, seed: 882244 + jobSeq },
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
      res.end(JSON.stringify({ models: [{ name: 'qwen4:latest' }, { name: 'd1-omni:2b' }] }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/systemone') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      ollamaSystemOneRequests.push(body);
      const state = body.state as
        | { search_query?: string; artboard?: { title?: string; high_level_description?: string } }
        | undefined;
      const q = (state?.search_query ?? '').toLowerCase();
      const text =
        `${state?.artboard?.title ?? ''} ${state?.artboard?.high_level_description ?? ''}`.toLowerCase();
      const matched = q.length > 0 && text.includes(q);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'd1-omni:2b',
          answers: {
            matches_query: { noul: matched ? 0.94 : 0.08 },
            same_scene: { noul: 0.92 },
            edit_classification: { choice: 'spatial_or_element_edit', confidence: 0.9 },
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
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: readonly { role: string; content: string }[];
      };
      ollamaChatRequests.push(body as unknown as Record<string, unknown>);

      // Respond with a valid remix payload preserving source element count
      const userMsg = body.messages?.find((m) => m.role === 'user')?.content ?? '';
      let elementCount = 2;
      try {
        const jsonStart = userMsg.indexOf('{');
        if (jsonStart >= 0) {
          const parsed = JSON.parse(userMsg.slice(jsonStart)) as {
            elements_to_preserve_and_recompose?: readonly { desc?: string }[];
          };
          if (Array.isArray(parsed.elements_to_preserve_and_recompose)) {
            elementCount = parsed.elements_to_preserve_and_recompose.length;
          }
        }
      } catch {
        // default count
      }

      const remixedElements = Array.from({ length: elementCount }, (_, idx) => ({
        bbox: [
          100 + idx * 140,
          120 + idx * 60,
          Math.min(920, 420 + idx * 140),
          Math.min(900, 620 + idx * 60),
        ],
        desc: `Recomposed studio element ${idx + 1} with refreshed framing and balanced negative space.`,
      }));

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'qwen4:latest',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              suggested_title: 'AI Remixed Composition',
              high_level_description:
                'Recomposed editorial studio photograph balancing every preserved subject across an inverted diagonal.',
              background: 'Warm sunlit studio environment with clean architectural separation.',
              elements: remixedElements,
              summary_of_changes: ['Re-balanced bounding boxes and normalized spatial wording.'],
            }),
          },
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockDiffusionBear.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => mockOllama.listen(0, '127.0.0.1', resolve));

  const dbAddr = mockDiffusionBear.address();
  const dbPort = typeof dbAddr === 'object' && dbAddr ? dbAddr.port : 0;
  const olAddr = mockOllama.address();
  const olPort = typeof olAddr === 'object' && olAddr ? olAddr.port : 0;

  studioServer = await startIdeogramNodeServer({
    port: 0,
    host: '127.0.0.1',
    diffusionBear: { baseUrl: `http://127.0.0.1:${dbPort}` },
    ollama: { baseUrl: `http://127.0.0.1:${olPort}` },
  });
});

test.afterAll(async () => {
  await studioServer?.close();
  await new Promise<void>((resolve) => mockDiffusionBear?.close(() => resolve()));
  await new Promise<void>((resolve) => mockOllama?.close(() => resolve()));
});

test.beforeEach(() => {
  diffusionBearGeneratePayloads = [];
  ollamaSystemOneRequests = [];
  ollamaChatRequests = [];
});

test('Multi-Canvas (/boards) hydrates cleanly with En Reve studio theme, 100dvh layout, aligned headers, and zero axe violations', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/boards`, { waitUntil: 'networkidle' });

  await expect(page.locator('ideogram-boards-app')).toBeVisible();
  await expect(page.locator('.artboard[data-artboard-id="ab_starter_ceramics"]')).toBeVisible();
  await expect(page.locator('.artboard[data-artboard-id="ab_starter_poster"]')).toBeVisible();
  await expect(page.locator('.artboard[data-artboard-id="ab_starter_bar"]')).toBeVisible();

  const layoutMetrics = await page.evaluate(() => {
    const htmlEl = document.documentElement;
    const styles = Array.from(document.head.querySelectorAll('style')).map((s) => s.id);
    const app = document.querySelector('ideogram-boards-app');
    const root = app?.shadowRoot;
    const topbar = root?.querySelector<HTMLElement>('.topbar');
    const leftHeader = root?.querySelector<HTMLElement>('#boards-left-panel .pane-header');
    const subbar = root?.querySelector<HTMLElement>('.stage-subbar');
    const rightHeader = root?.querySelector<HTMLElement>('#boards-inspector-pane .pane-header');
    return {
      theme: htmlEl.dataset.enTheme,
      defaultIdx: styles.indexOf('en-reve-default-tokens'),
      studioIdx: styles.indexOf('en-reve-ideogram-studio-theme'),
      docOverflowY: document.documentElement.scrollHeight - window.innerHeight,
      topbarH: topbar?.getBoundingClientRect().height ?? 0,
      leftHeaderH: leftHeader?.getBoundingClientRect().height ?? 0,
      subbarH: subbar?.getBoundingClientRect().height ?? 0,
      rightHeaderH: rightHeader?.getBoundingClientRect().height ?? 0,
    };
  });

  expect(pageErrors).toEqual([]);
  expect(layoutMetrics.theme).toBe('ideogram-studio');
  expect(layoutMetrics.studioIdx).toBeGreaterThan(layoutMetrics.defaultIdx);
  expect(layoutMetrics.docOverflowY).toBeLessThanOrEqual(1);
  expect(Math.round(layoutMetrics.leftHeaderH)).toBe(Math.round(layoutMetrics.subbarH));
  expect(Math.round(layoutMetrics.rightHeaderH)).toBe(Math.round(layoutMetrics.subbarH));

  const axeResults = await new AxeBuilder({ page }).analyze();
  expect(axeResults.violations).toEqual([]);
});

test('Multi-Canvas supports cross-artboard element copy, Shared Palette reuse, AI Remix, System 1 search, multi-select align/batch generate, and Copy to New Canvas', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studioServer.url}/boards`, { waitUntil: 'networkidle' });

  // 1. Select an element on Artboard 1, save to Shared Palette, and copy to Artboard 2
  const firstElementBox = page
    .locator('.artboard[data-artboard-id="ab_starter_ceramics"] .bbox-item')
    .first();
  await firstElementBox.click();
  await expect(page.locator('#copy-element-to-artboard-btn')).toBeVisible();

  // Save element to Shared Palette
  await page.locator('#save-element-to-palette-btn').click();
  // Copy element directly to Artboard 2 (default target in select)
  const ab2CountBefore = await page
    .locator('.artboard[data-artboard-id="ab_starter_poster"] .bbox-item')
    .count();
  await page.locator('#copy-element-to-artboard-btn').click();
  await expect(
    page.locator('.artboard[data-artboard-id="ab_starter_poster"] .bbox-item'),
  ).toHaveCount(ab2CountBefore + 1);

  // Switch back to Artboard 1 and save its color palette to Shared Palette
  await page.locator('[data-outline-artboard-id="ab_starter_ceramics"]').click();
  await page.locator('#save-colors-palette-btn').click();

  // Verify icon-only Undo/Redo buttons & shared surface nav exist on Boards
  await expect(page.locator('ideogram-surface-nav a[data-surface="boards"]')).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.locator('#boards-undo-btn')).toBeVisible();
  await expect(page.locator('#boards-redo-btn')).toBeVisible();

  // Open Shared Palette tab, verify Highlight Usage toggle, and apply saved colors to Artboard 2
  await page.locator('#left-tab-palette').click();
  await page.locator('[data-outline-artboard-id="ab_starter_poster"]').waitFor({ state: 'hidden' });
  const savedColorCard = page
    .locator('ideogram-asset-palette [data-palette-kind="color-palette"]')
    .first();
  await expect(savedColorCard).toBeVisible();
  await expect(savedColorCard.locator('[data-highlight-usage]')).toBeVisible();
  await savedColorCard.locator('[data-highlight-usage]').click();
  await expect(page.locator('[data-testid="palette-usage-banner"]')).toBeVisible();
  await expect(page.locator('.artboard[data-artboard-id="ab_starter_ceramics"]')).toHaveAttribute(
    'data-usage-highlighted',
    'true',
  );
  await savedColorCard.locator('[data-highlight-usage]').click();
  await expect(page.locator('[data-testid="palette-usage-banner"]')).toBeHidden();

  await page.locator('[data-artboard-header="ab_starter_poster"]').click();
  await savedColorCard.locator('[data-primary-apply]').click();

  // Verify Add Artboard dialog creates a Blank Artboard cleanly
  await page.locator('#stage-add-artboard-btn').click();
  await expect(page.locator('#add-artboard-dialog')).toHaveAttribute('open', '');
  await page.locator('#add-artboard-title-input input').fill('Blank Concept Board');
  await page.locator('#confirm-add-artboard-btn').click();
  await expect(page.locator('.artboard')).toHaveCount(4);
  // Undo adding the blank artboard via icon Undo button
  await page.locator('#boards-undo-btn').click();
  await expect(page.locator('.artboard')).toHaveCount(3);

  // 2. AI Remix creates a new artboard via Ollama qwen4:latest
  await page.locator('[data-artboard-header="ab_starter_poster"]').click();
  await page.locator('#jit-remix-artboard-btn').click();
  await expect(page.locator('.artboard')).toHaveCount(4);
  expect(ollamaChatRequests.length).toBeGreaterThanOrEqual(1);

  // 3. System 1 Semantic Search highlights, labels Select N Matches clearly, and filters matching artboards
  const searchInput = page.locator('#board-search-input input');
  await searchInput.fill('neon');
  await searchInput.press('Enter');

  await expect(page.locator('.artboard[data-artboard-id="ab_starter_bar"]')).toHaveAttribute(
    'data-search-matched',
    'true',
  );
  await expect(page.locator('.artboard[data-artboard-id="ab_starter_ceramics"]')).toHaveAttribute(
    'data-search-dimmed',
    'true',
  );
  await expect(page.locator('#board-search-select-matches')).toContainText('Select 1 Match');
  expect(ollamaSystemOneRequests.length).toBeGreaterThanOrEqual(1);

  // Toggle Filter mode -> hides non-matching artboards
  await page.locator('#board-search-filter-toggle').click();
  await expect(page.locator('.artboard')).toHaveCount(1);
  await page.locator('#board-search-clear-btn').click();
  await expect(page.locator('.artboard')).toHaveCount(4);

  // 4. Multi-select artboards -> tidy grid -> batch copy/paste -> batch generate 2 artboards
  await page.locator('#left-tab-artboards').click();
  await page.locator('#outline-select-all-btn').click();
  await expect(page.locator('[data-testid="multi-select-jit-bar"]')).toBeVisible();

  await page.locator('#jit-tidy-grid-btn').click();
  await page.locator('#jit-batch-copy-btn').click();
  await page.locator('#jit-batch-paste-btn').click();
  await expect(page.locator('.artboard')).toHaveCount(8);

  // Select just Artboard 1 + Artboard 2 and batch generate both
  await page.locator('[data-outline-artboard-id="ab_starter_ceramics"]').click();
  await page
    .locator('[data-outline-artboard-id="ab_starter_poster"]')
    .click({ modifiers: ['Shift'] });
  await expect(page.locator('#jit-batch-generate-btn')).toContainText('Generate All (2)');
  await page.locator('#jit-batch-generate-btn').click();

  await expect(
    page.locator('[data-artboard-id="ab_starter_ceramics"] .artboard-rendered-img'),
  ).toBeVisible();
  await expect(
    page.locator('[data-artboard-id="ab_starter_poster"] .artboard-rendered-img'),
  ).toBeVisible();
  expect(diffusionBearGeneratePayloads.length).toBe(2);

  // Confirm strict DiffusionBear wire contract & Ideogram 4.6 Dev JSON key order on generated payloads
  for (const payload of diffusionBearGeneratePayloads) {
    expect(payload.model).toBe('ideogram-4.6-dev-fp8');
    expect('base_model' in payload).toBe(false);
    expect('magic_prompt' in payload).toBe(false);
    const caption = JSON.parse(String(payload.prompt)) as Record<string, unknown>;
    expect(Object.keys(caption)).toEqual([
      'high_level_description',
      'style_description',
      'compositional_deconstruction',
    ]);
    expect('paletteItemIds' in caption).toBe(false);
  }

  // 5. Copy selected artboards + elements to a Brand-New Canvas
  await page.locator('#jit-copy-to-new-canvas-btn').click();
  const copyCanvasName = page.locator('#copy-canvas-name-input input');
  await copyCanvasName.fill('Branched Campaign Canvas');
  await page.locator('#confirm-copy-new-canvas-btn').click();

  // New canvas becomes active with the 2 copied artboards and its Shared Palette populated
  await expect(page.locator('.artboard')).toHaveCount(2);
  await page.locator('#left-tab-palette').click();
  await expect(page.locator('ideogram-asset-palette [data-palette-item-id]').first()).toBeVisible();

  // 6. Navigate to Standalone Elements Hub (/elements) and verify 5 tabs + <en-drawer> provenance & reverse provenance
  await page.goto(`${studioServer.url}/elements`, { waitUntil: 'networkidle' });
  await expect(page.locator('ideogram-generations-app')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Elements' })).toBeVisible();

  const cards = page.locator('article.gen-card');
  await expect(cards).toHaveCount(2);

  // Provenance drawer MUST be initially closed
  const drawer = page.locator('#element-provenance-drawer');
  await expect(drawer).not.toHaveAttribute('open', '');

  // Open <en-drawer> provenance on Risograph Jazz Poster generation
  const posterCard = page.locator('article.gen-card', { hasText: 'Risograph Jazz Poster' });
  await expect(posterCard).toBeVisible();
  await posterCard.locator('[data-open-provenance]').click();

  await expect(drawer).toHaveAttribute('open', '');
  await expect(drawer).toContainText('Multi-Canvas');
  await expect(drawer).toContainText('Campaign Exploration Board');
  await expect(drawer).toContainText('Risograph Jazz Poster');
  await expect(drawer).toContainText('Ceramics Workbench Hero Colors');

  // Deep link back to source canvas & artboard exists inside the drawer
  const deepLink = drawer.locator('a.provenance-link', { hasText: 'Jump to Artboard' });
  const href = await deepLink.getAttribute('href');
  expect(href?.startsWith('/boards?canvasId=')).toBe(true);
  expect(href?.includes('artboardId=ab_starter_poster')).toBe(true);

  // Close drawer, switch to Colors tab, and verify reverse provenance back to canvases & artboards
  await page.keyboard.press('Escape');
  await page.locator('[data-elements-tab="colors"]').click();
  const colorCard = page.locator('article.asset-card[data-asset-kind="color-palette"]').first();
  await expect(colorCard).toBeVisible();
  await colorCard.locator('[data-open-provenance]').click();
  await expect(drawer).toHaveAttribute('open', '');
  await expect(drawer).toContainText('Used In Canvases & Artboards');
  await expect(drawer).toContainText('Open Board');
  await page.keyboard.press('Escape');

  // Accessibility check on /elements
  const axeGen = await new AxeBuilder({ page }).analyze();
  expect(axeGen.violations).toEqual([]);
});

test('/elements Boards tab carousels board generations, backlinks listings both ways, equalizes row heights, and routes "Open in…" to every surface', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.setViewportSize({ width: 1440, height: 900 });

  // Render the poster artboard twice so its board card has a multi-image carousel.
  await page.goto(`${studioServer.url}/boards`, { waitUntil: 'networkidle' });
  await page.locator('[data-artboard-header="ab_starter_poster"]').click();
  await page.locator('#boards-primary-generate-btn').click();
  await expect(
    page.locator('[data-artboard-id="ab_starter_poster"] .artboard-rendered-img'),
  ).toBeVisible();
  await page.locator('#boards-primary-generate-btn').click();
  await expect.poll(() => diffusionBearGeneratePayloads.length).toBe(2);

  await page.goto(`${studioServer.url}/elements?tab=boards`, { waitUntil: 'networkidle' });
  await expect(page.locator('[data-elements-tab="boards"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const boardCards = page.locator('article.board-card');
  await expect(boardCards).toHaveCount(3);
  const posterBoard = page.locator('article.board-card[data-artboard-id="ab_starter_poster"]');
  await expect(posterBoard.locator('[data-board-carousel] en-carousel-slide')).toHaveCount(2);
  const carouselNext = posterBoard.locator('[data-board-carousel] [part~="next"]');
  await expect(carouselNext).toBeVisible();
  await carouselNext.click();
  await expect(posterBoard.locator('[data-board-carousel]')).toHaveAttribute('index', '1');
  await posterBoard.locator('[data-board-carousel] [part~="previous"]').click();
  await expect(posterBoard.locator('[data-board-carousel]')).toHaveAttribute('index', '0');
  await expect(
    page.locator('article.board-card[data-artboard-id="ab_starter_bar"] .gen-media-fallback'),
  ).toBeVisible();

  // Cards sharing a grid row are equal height, and the free space never pushes the actions apart.
  const rowMetrics = await page.evaluate(() => {
    const root = document.querySelector('ideogram-generations-app')?.shadowRoot;
    const cards = Array.from(root?.querySelectorAll<HTMLElement>('article.board-card') ?? []);
    return cards.map((card) => {
      const box = card.getBoundingClientRect();
      const actions = card.querySelector<HTMLElement>('.gen-actions')?.getBoundingClientRect();
      const anchor = card.querySelector<HTMLElement>('.flex-anchor');
      return {
        top: Math.round(box.top),
        height: Math.round(box.height),
        actionsInset: Math.round(box.bottom - (actions?.bottom ?? 0)),
        anchorIsDescription: anchor?.classList.contains('asset-desc') ?? false,
        hasDescription: Boolean(card.querySelector('.asset-desc')),
        anchorCount: card.querySelectorAll('.flex-anchor').length,
      };
    });
  });
  const rows = new Map<number, typeof rowMetrics>();
  for (const metric of rowMetrics) {
    rows.set(metric.top, [...(rows.get(metric.top) ?? []), metric]);
  }
  for (const row of rows.values()) {
    expect(new Set(row.map((m) => m.height)).size).toBe(1);
    expect(new Set(row.map((m) => m.actionsInset)).size).toBe(1);
  }
  for (const metric of rowMetrics) {
    expect(metric.anchorCount).toBe(1);
    expect(metric.anchorIsDescription).toBe(metric.hasDescription);
  }

  // Board → generation backlink (carousel slide), then generation → board, then browser Back.
  await posterBoard.locator('a.slide-link').first().click();
  await expect(page.locator('[data-elements-tab="generations"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const focusedGeneration = page.locator('article.gen-card[data-focused="true"]');
  await expect(focusedGeneration).toHaveCount(1);
  const generationId = await focusedGeneration.getAttribute('data-generation-id');
  expect(new URL(page.url()).searchParams.get('tab')).toBe('generations');
  await focusedGeneration.locator('[data-generation-board-link] a').click();
  await expect(posterBoard).toHaveAttribute('data-focused', 'true');
  expect(new URL(page.url()).searchParams.get('tab')).toBe('boards');
  await page.goBack();
  await expect(
    page.locator(`article.gen-card[data-generation-id="${generationId}"]`),
  ).toHaveAttribute('data-focused', 'true');

  // Asset → board backlink from the color palette origin.
  await page.locator('[data-elements-tab="colors"]').click();
  const colorOrigin = page
    .locator('article.asset-card[data-asset-kind="color-palette"] [data-asset-origin-link] a')
    .first();
  await colorOrigin.click();
  await expect(page.locator('article.board-card[data-focused="true"]')).toHaveCount(1);

  // Board-origin generations offer the original board, Form, Canvas, and a new board.
  await page.locator('[data-elements-tab="generations"]').click();
  const boardGeneration = page.locator(`article.gen-card[data-generation-id="${generationId}"]`);
  await boardGeneration.locator('[data-open-in-trigger]').click();
  const menu = page.locator(`[data-open-in-menu="${generationId}"]`);
  const targets = await menu
    .locator('[data-open-target]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-open-target')));
  expect(targets).toEqual(['origin-board', 'form', 'canvas', 'new-board']);

  const axeBoards = await new AxeBuilder({ page }).analyze();
  expect(axeBoards.violations).toEqual([]);

  // Continue on the originating board from Form Studio; edits sync back to the artboard.
  await menu.locator('[data-open-target="form"]').click();
  await expect(page.locator('#open-continuation-dialog')).toHaveAttribute('open', '');
  await page.locator('[data-continue-on-board]').click();
  await page.waitForURL((url) => url.pathname === '/');
  const formUrl = new URL(page.url());
  expect(formUrl.searchParams.get('artboardId')).toBe('ab_starter_poster');
  await expect(page.locator('[data-testid="board-link-banner"]')).toBeVisible();
  const editedDescription = 'Board-linked continuation edit from Form Studio.';
  await page.locator('#field-high-level-description textarea').fill(editedDescription);
  await expect(page.locator('[data-board-sync-state]')).toHaveAttribute(
    'data-board-sync-state',
    'synced',
  );
  // Let the debounced (450ms) sync land before leaving the page.
  await page.waitForTimeout(900);
  await expect(page.locator('[data-board-sync-state]')).toHaveAttribute(
    'data-board-sync-state',
    'synced',
  );

  await page.goto(`${studioServer.url}/elements?tab=boards`, { waitUntil: 'networkidle' });
  await expect(posterBoard.locator('.asset-desc')).toHaveText(editedDescription);

  // "Start a new prompt" opens Form unlinked from the board.
  await page.locator('[data-elements-tab="generations"]').click();
  await boardGeneration.locator('[data-open-in-trigger]').click();
  await menu.locator('[data-open-target="canvas"]').click();
  await page.locator('[data-new-prompt]').click();
  await page.waitForURL((url) => url.pathname === '/canvas');
  expect(new URL(page.url()).searchParams.has('artboardId')).toBe(false);
  await expect(page.locator('ideogram-canvas-app')).toBeVisible();
  await expect(page.locator('[data-testid="board-link-banner"]')).toHaveCount(0);

  // A board generation opened in a new board becomes a new, unlinked prompt on the chosen canvas.
  await page.goto(`${studioServer.url}/elements`, { waitUntil: 'networkidle' });
  await boardGeneration.locator('[data-open-in-trigger]').click();
  await menu.locator('[data-open-target="new-board"]').click();
  await expect(page.locator('#open-new-board-dialog')).toHaveAttribute('open', '');
  await expect(page.locator('[data-new-board-reason]')).toHaveAttribute(
    'data-new-board-reason',
    'board-origin-new-prompt',
  );
  await page.locator('[data-confirm-new-board]').click();
  await page.waitForURL((url) => url.pathname === '/boards');
  const newArtboardId = new URL(page.url()).searchParams.get('artboardId');
  expect(newArtboardId).toBeTruthy();
  await expect(page.locator('.artboard')).toHaveCount(4);
  await expect(page.locator(`.artboard[data-artboard-id="${newArtboardId}"]`)).toBeVisible();

  expect(pageErrors).toEqual([]);
});
