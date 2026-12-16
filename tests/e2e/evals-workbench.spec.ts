import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { startIdeogramNodeServer } from '../../src/server/standalone.js';

let studioServer: Awaited<ReturnType<typeof startIdeogramNodeServer>>;

test.beforeAll(async () => {
  studioServer = await startIdeogramNodeServer({ port: 0 });
});

test.afterAll(async () => {
  await studioServer?.close();
});

test.describe('Evaluation Workbench (/evals) & Navigation Boundary', () => {
  test('is unlinked from studio surfaces, links outbound to all 6 pages, runs preflight batch, and passes axe', async ({
    page,
  }) => {
    const base = studioServer.url;

    // 1. Confirm /evals is NOT linked from Form or Canvas Pro
    await page.goto(`${base}/`);
    await expect(page.locator('a[href="/evals"]')).toHaveCount(0);

    await page.goto(`${base}/canvas-pro`);
    await expect(page.locator('a[href="/evals"]')).toHaveCount(0);

    // 2. Load /evals and verify outbound links to all 6 studio surfaces
    await page.goto(`${base}/evals`);
    const evalsApp = page.locator('ideogram-evals-app');
    await expect(evalsApp).toBeVisible();

    for (const href of ['/canvas-pro', '/boards-pro', '/', '/canvas', '/boards', '/elements']) {
      await expect(evalsApp.locator(`a.outbound-link[href="${href}"]`)).toBeVisible();
    }

    // 3. Intercept disk write so E2E does not dirty repo evals-results/
    await page.route('**/api/evals/runs', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ persistedToDisk: true, diskPath: 'evals-results/runs/mock' }),
        });
        return;
      }
      await route.continue();
    });

    // 4. Run preflight suite and verify results table, Winners/Losers, and native <en-chart>
    const runBtn = evalsApp.locator('#evals-run-suite-btn');
    await expect(runBtn).toBeVisible();
    await runBtn.click();

    await expect(evalsApp.locator('[data-testid="evals-results-table"]')).toBeVisible({
      timeout: 15000,
    });
    await expect(evalsApp.locator('[data-testid="evals-winners-card"]')).toBeVisible();
    await expect(evalsApp.locator('#evals-shootout-chart')).toBeVisible();

    // 5. Open Trial Inspector <en-drawer>
    await evalsApp.locator('[data-testid="evals-results-table"] en-button').first().click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');

    // 6. Accessibility check with axe-core
    const axeResults = await new AxeBuilder({ page }).analyze();
    expect(axeResults.violations).toEqual([]);
  });
});
