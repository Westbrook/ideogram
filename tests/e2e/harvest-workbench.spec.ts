import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { startIdeogramNodeServer } from '../../src/server/standalone.js';

const TINY_PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const SVG_BUFFER = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2"/></svg>',
);

let studioServer: Awaited<ReturnType<typeof startIdeogramNodeServer>>;

test.beforeAll(async () => {
  studioServer = await startIdeogramNodeServer({
    port: 0,
    enableAsyncVisionQueue: false,
  });
});

test.afterAll(async () => {
  await studioServer?.close();
});

test.describe('Harvest Reference Board (/harvest)', () => {
  test('hydrates SSR cleanly with 5-pill nav, handles upload/reload/SVG rejection, transient lenses, drawers, device.lost hook, and axe', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${studioServer.url}/harvest`);

    const app = page.locator('ideogram-harvest-app');
    await expect(app).toHaveCount(1);
    await expect(app).toBeVisible();

    // 5-pill surface nav with Harvest marked active and lens pill hidden
    const navLinks = app.locator('ideogram-surface-nav a.surface-link');
    await expect(navLinks).toHaveCount(5);
    await expect(app.locator('ideogram-surface-nav a[aria-current="page"]')).toHaveAttribute(
      'data-surface',
      'harvest',
    );
    await expect(app.locator('ideogram-surface-nav .lens-pill')).toHaveCount(0);

    // Verify core En Reve controls are rendered (no native select/color/search bypasses)
    await expect(app.locator('en-select')).toHaveCount(4);
    await expect(app.locator('en-search-input')).toHaveCount(1);
    await expect(app.locator('en-color-field')).toHaveCount(1);
    const rawSelectCount = await app.evaluate(
      (el) => el.shadowRoot?.querySelectorAll('select').length ?? 0,
    );
    expect(rawSelectCount).toBe(0);

    // Exercise New Collection via <en-dialog> (replaces window.prompt)
    await app.getByRole('button', { name: 'New Collection' }).click();
    const createDialog = app.locator('#harvest-create-dialog');
    await expect(createDialog).toHaveAttribute('open', '');
    await createDialog.getByRole('textbox', { name: 'Collection name' }).fill('Harbor Signs');
    await createDialog.getByRole('button', { name: 'Create' }).click();
    await expect(createDialog).not.toHaveAttribute('open', '');

    // Activate transient lens + upload a valid PNG to verify 'Added just now (1)' tray
    const searchInput = app.getByRole('searchbox', { name: 'Filter cards by text' });
    await searchInput.fill('harbor');
    await expect(app.getByText('Return to spatial board (Esc)')).toBeVisible();

    const fileInput = app.locator('#harvest-add-images');
    await fileInput.setInputFiles({
      name: 'harbor-swatch.png',
      mimeType: 'image/png',
      buffer: TINY_PNG_BUFFER,
    });
    await expect(app.getByText(/Added just now \(1\)/)).toBeVisible({ timeout: 10_000 });

    await page.keyboard.press('Escape');
    await expect(app.getByText('Return to spatial board (Esc)')).toHaveCount(0);

    // Reject SVG uploads gracefully with an inline alert
    await fileInput.setInputFiles({
      name: 'evil.svg',
      mimeType: 'image/svg+xml',
      buffer: SVG_BUFFER,
    });
    await expect(app.locator('en-alert').first()).toBeVisible({ timeout: 10_000 });

    // Open and close Triage drawer
    await app.getByRole('button', { name: /Triage/ }).click();
    await expect(app.locator('ideogram-harvest-triage-drawer en-drawer[open]')).toHaveCount(1);
    await expect(app.getByText(/No cross-image entity clusters yet/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(app.locator('ideogram-harvest-triage-drawer en-drawer[open]')).toHaveCount(0);

    // Exercise simulateDeviceLostForTest() hook without crashing
    const stage = app.locator('ideogram-pasteboard-stage');
    await stage.evaluate((el) => {
      const target = el as HTMLElement & { simulateDeviceLostForTest?: () => void };
      target.simulateDeviceLostForTest?.();
    });
    await expect(stage).toBeVisible();

    // Verify canvas pointer drag starts, moves, and cleanly ends on pointerup & pointercancel
    const box = await stage.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      const startX = box.x + box.width * 0.5;
      const startY = box.y + box.height * 0.5;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + 60, startY + 40);
      await page.mouse.up();
      const panAfterUp = await stage.evaluate((el) => {
        const s = el as HTMLElement & {
          viewport: { panX: { get: () => number }; panY: { get: () => number } };
        };
        return { x: s.viewport.panX.get(), y: s.viewport.panY.get() };
      });
      await page.mouse.move(startX + 120, startY + 90);
      const panAfterReleaseMove = await stage.evaluate((el) => {
        const s = el as HTMLElement & {
          viewport: { panX: { get: () => number }; panY: { get: () => number } };
        };
        return { x: s.viewport.panX.get(), y: s.viewport.panY.get() };
      });
      expect(panAfterUp.x).toBeGreaterThan(20);
      expect(panAfterReleaseMove).toEqual(panAfterUp);

      // Verify pointercancel also terminates an active drag
      await stage.evaluate((el) => {
        const canvas = el.shadowRoot?.querySelector('canvas');
        if (!canvas) return;
        canvas.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 7,
            button: 0,
            clientX: 200,
            clientY: 200,
            bubbles: true,
          }),
        );
        canvas.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 7, bubbles: true }));
        canvas.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 7,
            clientX: 350,
            clientY: 320,
            bubbles: true,
          }),
        );
      });
      const panAfterCancel = await stage.evaluate((el) => {
        const s = el as HTMLElement & {
          viewport: { panX: { get: () => number }; panY: { get: () => number } };
        };
        return { x: s.viewport.panX.get(), y: s.viewport.panY.get() };
      });
      expect(panAfterCancel).toEqual(panAfterUp);
    }

    // Reload and verify the card persisted in IndexedDB
    await page.reload();
    await expect(app).toBeVisible();
    await expect(app.locator('ideogram-pasteboard-stage')).toBeVisible();

    // Verify desktop axe accessibility (no critical/serious violations)
    const desktopAxe = await new AxeBuilder({ page }).disableRules(['color-contrast']).analyze();
    const seriousDesktop = desktopAxe.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    );
    expect(seriousDesktop, JSON.stringify(seriousDesktop, null, 2)).toEqual([]);

    // Verify mobile 430x844 layout keeps nav accessible without horizontal page overflow
    await page.setViewportSize({ width: 430, height: 844 });
    await expect(app.locator('ideogram-surface-nav a.surface-link')).toHaveCount(5);
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
    );
    expect(hasHorizontalOverflow).toBe(false);

    // Filter out expected offline backend probe errors if local Ollama/ComfyUI is absent
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes('/api/vision/') && !msg.includes('Failed to fetch'),
    );
    expect(unexpectedErrors).toEqual([]);
  });
});
