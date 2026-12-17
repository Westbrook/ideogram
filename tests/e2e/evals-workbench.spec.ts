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

    // 2. Load /evals and verify single render + outbound links to all 6 studio surfaces
    await page.goto(`${base}/evals`);
    const evalsApp = page.locator('ideogram-evals-app');
    await expect(evalsApp).toHaveCount(1);
    await expect(evalsApp).toBeVisible();

    for (const href of ['/canvas-pro', '/boards-pro', '/', '/canvas', '/boards', '/elements']) {
      await expect(evalsApp.locator(`a.outbound-link[href="${href}"]`)).toBeVisible();
    }

    // 2b. Verify Configuration Guide drawer opens and closes
    await evalsApp.locator('#evals-config-guide-btn').click();
    await expect(evalsApp.locator('#evals-config-guide-drawer')).toHaveAttribute('open', '');
    await page.keyboard.press('Escape');
    await expect(evalsApp.locator('#evals-config-guide-drawer')).not.toHaveAttribute('open', '');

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

    // 4. Run suite and verify results table, actionable verdict, Winners/Losers, and <en-chart>
    const runBtn = evalsApp.locator('#evals-run-suite-btn');
    await expect(runBtn).toBeVisible();
    await runBtn.click();

    await expect(evalsApp.locator('[data-testid="evals-results-table"]')).toBeVisible({
      timeout: 20000,
    });
    await expect(evalsApp.locator('#evals-actionable-verdict')).toBeVisible();
    await expect(evalsApp.locator('[data-testid="evals-winners-card"]')).toBeVisible();
    await expect(evalsApp.locator('#evals-shootout-chart')).toBeVisible();

    // 5. Open Trial Inspector <en-drawer>, close it, and verify Inspect works a SECOND time
    const firstInspectBtn = evalsApp.locator('[data-testid="evals-inspect-btn"]').first();
    await firstInspectBtn.click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');
    await page.keyboard.press('Escape');
    await expect(evalsApp.locator('#evals-trial-drawer')).not.toHaveAttribute('open', '');

    await firstInspectBtn.click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');

    // 6. Accessibility check with axe-core while inspector drawer is open
    const axeResults = await new AxeBuilder({ page }).analyze();
    expect(axeResults.violations).toEqual([]);

    // 7. Click "Open in Canvas Pro" and verify session handoff to /canvas-pro
    await evalsApp.locator('#evals-open-canvas-pro-btn').click();
    await page.waitForURL('**/canvas-pro');
    const savedSession = await page.evaluate(() =>
      window.localStorage.getItem('ideogram:canvas-active-session:v1'),
    );
    expect(savedSession).toBeTruthy();
  });
});
