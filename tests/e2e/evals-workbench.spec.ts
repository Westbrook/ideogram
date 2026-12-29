import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    test.setTimeout(90_000);
    const base = studioServer.url;

    // 1. Confirm /evals is NOT linked from Form or Canvas Pro
    await page.goto(`${base}/`);
    await expect(page.locator('a[href="/evals"]')).toHaveCount(0);

    await page.goto(`${base}/canvas-pro`);
    await expect(page.locator('a[href="/evals"]')).toHaveCount(0);

    // 2. Load /evals and verify single render + outbound links to all 6 studio surfaces
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.goto(`${base}/evals`);
    const evalsApp = page.locator('ideogram-evals-app');
    await expect(evalsApp).toHaveCount(1);
    await expect(evalsApp).toBeVisible();

    for (const href of ['/canvas-pro', '/boards-pro', '/', '/canvas', '/boards', '/elements']) {
      await expect(evalsApp.locator(`a.outbound-link[href="${href}"]`)).toBeVisible();
    }

    // Select Generation track explicitly before running generation suites
    await evalsApp
      .locator('#evals-track-filter-group')
      .getByRole('button', { name: 'Generation' })
      .click();

    // 2b. Verify Configuration Guide drawer opens and closes
    await evalsApp.locator('#evals-config-guide-btn').click();
    await expect(evalsApp.locator('#evals-config-guide-drawer')).toHaveAttribute('open', '');
    await page.keyboard.press('Escape');
    await expect(evalsApp.locator('#evals-config-guide-drawer')).not.toHaveAttribute('open', '');

    // 2c. Verify opt-in Keep screen awake switch defaults off, toggles, and persists
    const wakeSwitch = evalsApp.locator('#evals-wake-lock-switch');
    await expect(wakeSwitch).toBeVisible();
    await expect(wakeSwitch).not.toHaveAttribute('checked', '');
    await wakeSwitch.click();
    await expect(wakeSwitch).toHaveAttribute('checked', '');
    expect(
      await page.evaluate(() => window.localStorage.getItem('ideogram:evals-wake-lock:v1')),
    ).toBe('1');
    await wakeSwitch.click();
    await expect(wakeSwitch).not.toHaveAttribute('checked', '');
    expect(
      await page.evaluate(() => window.localStorage.getItem('ideogram:evals-wake-lock:v1')),
    ).toBe('0');

    // 3. Intercept server job enqueue so CI verifies the real POST /api/evals/jobs contract
    //    without requiring a live Ollama/ComfyUI daemon or dirtying evals-results/.
    await page.route('**/api/evals/jobs', async (route) => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON() as {
          inputBundle: {
            runId: string;
            trackKind: string;
            suites: Array<{
              id: string;
              cases: Array<{
                id: string;
                strategies: Array<{
                  id: string;
                  label: string;
                  stimulus: string;
                  samplePromptJson?: string;
                }>;
              }>;
            }>;
            config: {
              presetId: string;
              trialsN: number;
              targetK: number;
              seedPolicy: string;
              megapixelTier: string;
              batchMode: string;
            };
          };
        };
        const bundle = body.inputBundle;
        const firstSuite = bundle.suites[0]!;
        const firstCase = firstSuite.cases[0]!;
        const nowIso = new Date().toISOString();
        const compiledPrompt = JSON.stringify({
          high_level_description: 'A studio ceramic mug resting on warm oak wood',
          style_description: {
            aesthetics: 'natural light photography',
            lighting: 'soft window light',
            photo: '50mm lens',
            color_palette: ['#8C6A4A', '#EAE4DC'],
          },
          compositional_deconstruction: {
            background: 'softly blurred studio wall',
            elements: [
              {
                id: 'elem-1',
                type: 'obj',
                desc: 'hand-thrown stoneware mug',
                bbox: [200, 300, 720, 700],
              },
            ],
          },
        });
        const trials = firstCase.strategies.map((st, idx) => ({
          id: `${bundle.runId}_${firstCase.id}_${st.id}_t0`,
          runId: bundle.runId,
          suiteId: firstSuite.id,
          caseId: firstCase.id,
          strategyId: st.id,
          trialIndex: 0,
          seed: 1001 + idx,
          stimulus: st.stimulus,
          status: idx === 0 ? 'passed' : 'failed',
          schemaValid: true,
          coherencyConflictCount: 0,
          compactChars: compiledPrompt.length,
          estimatedTokens: Math.ceil(compiledPrompt.length / 3.4),
          durationMs: 120,
          cacheHit: false,
          compositeScore: idx === 0 ? 92 : 68,
          scoreBreakdown: [
            {
              id: 'schema_valid',
              label: 'Schema Valid',
              earned: 100,
              max: 100,
              passed: true,
              kind: 'gate',
            },
          ],
          compiledPrompt,
          completedAt: nowIso,
        }));
        const summaries = firstCase.strategies.map((st, idx) => ({
          suiteId: firstSuite.id,
          caseId: firstCase.id,
          strategyId: st.id,
          strategyLabel: st.label,
          trialsN: 1,
          passedC: idx === 0 ? 1 : 0,
          passAt1: idx === 0 ? 1 : 0,
          passAtK: idx === 0 ? 1 : 0,
          passPowK: idx === 0 ? 1 : 0,
          meanCompositeScore: idx === 0 ? 92 : 68,
          schemaValidRate: 1,
          meanDurationMs: 120,
        }));
        await route.fulfill({
          status: 202,
          contentType: 'application/json',
          body: JSON.stringify({
            seq: 1,
            job: {
              jobId: `job_${bundle.runId}`,
              kind: 'eval-initial-run',
              runId: bundle.runId,
              trackKind: bundle.trackKind,
              suiteIds: bundle.suites.map((s) => s.id),
              status: 'completed',
              queuePosition: 0,
              currentWaveIndex: 0,
              totalWaves: 1,
              waveLabel: 'Completed',
              completedSteps: trials.length,
              enqueuedAt: nowIso,
              startedAt: nowIso,
              completedAt: nowIso,
            },
            run: {
              runId: bundle.runId,
              trackKind: bundle.trackKind,
              startedAt: nowIso,
              completedAt: nowIso,
              status: 'completed',
              suiteIds: bundle.suites.map((s) => s.id),
              config: bundle.config,
              modelLabel: 'mock-e2e-server',
              trials,
              summaries,
            },
          }),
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

    // 5b. Toggling Pretty Print / Escape multiple times must NOT close the Inspector drawer
    const prettyToggle = evalsApp.locator('[data-testid="evals-json-pretty-toggle"]');
    const escapeToggle = evalsApp.locator('[data-testid="evals-json-escape-toggle"]');
    const firstJsonPre = evalsApp.locator('#evals-trial-drawer .json-preview').first();
    await expect(prettyToggle).toBeVisible();
    await expect(escapeToggle).toBeVisible();

    await prettyToggle.click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');
    await expect.poll(async () => (await firstJsonPre.textContent())?.includes('\n')).toBe(false);

    await prettyToggle.click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');
    await expect.poll(async () => (await firstJsonPre.textContent())?.includes('\n')).toBe(true);

    await prettyToggle.click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');

    await escapeToggle.click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');
    await expect.poll(async () => (await firstJsonPre.textContent())?.includes('\\"')).toBe(true);

    await escapeToggle.click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');
    await expect.poll(async () => (await firstJsonPre.textContent())?.includes('\\"')).toBe(false);

    await escapeToggle.click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');
    await prettyToggle.click();
    await escapeToggle.click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');

    // 6. Accessibility check with axe-core while inspector drawer is open
    const axeResults = await new AxeBuilder({ page }).analyze();
    expect(axeResults.violations).toEqual([]);

    // 7. Confirm zero SSR hydration errors
    const hydrationErrors = consoleErrors.filter((msg) => msg.toLowerCase().includes('hydration'));
    expect(hydrationErrors).toEqual([]);

    // 8. Click "Open in Canvas Pro" and verify session handoff to /canvas-pro
    await evalsApp.locator('#evals-open-canvas-pro-btn').click();
    await page.waitForURL('**/canvas-pro');
    const savedSession = await page.evaluate(() =>
      window.localStorage.getItem('ideogram:canvas-active-session:v1'),
    );
    expect(savedSession).toBeTruthy();
  });

  test('supports Harvest Extraction track, SHA-256 fixture attachment, queue strip, MPA reattach, bbox SVG overlay, and axe', async ({
    page,
  }) => {
    const base = studioServer.url;
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const { createHash } = await import('node:crypto');
    const pngHash = createHash('sha256').update(pngBytes).digest('hex');

    await page.route('**/api/evals/harvest-fixtures', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          fixturesDir: 'evals-fixtures',
          manifestVersion: 1,
          fixtures: [
            {
              fixtureId: 'fx-harbor-01',
              filename: 'fx-harbor-01.png',
              contentHash: pngHash,
              isPlaceholderHash: false,
              normalizedWidth: 1024,
              normalizedHeight: 1024,
              licenseNote: 'Synthetic E2E fixture',
              groundTruthBoxes: [{ type: 'obj', bbox: [100, 100, 500, 500], desc: 'Wooden boat' }],
              expectedPalette: ['#1E3A5F', '#D97706'],
              groundTruthSidecar: {
                characters: ['captain'],
                costumes: ['yellow coat'],
                locations: ['harbor'],
                timeOfDay: 'dusk',
                season: 'autumn',
                composition: 'wide',
              },
              entityClusters: [{ kind: 'character', clusterId: 'captain', label: 'Captain' }],
              availableOnDisk: false,
            },
          ],
        }),
      });
    });

    await page.route('**/api/vision/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          asyncQueueSupported: true,
          sampledAt: new Date().toISOString(),
          capabilities: [
            {
              provider: 'ollama-chat',
              modelId: 'qwen4:latest',
              installed: true,
              supportsVision: true,
              supportsStructuredJson: true,
            },
          ],
        }),
      });
    });

    await page.route('**/api/vision/queue', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          asyncQueueSupported: true,
          running: {
            jobId: 'vj-live-1',
            runId: 'run_reattach_01',
            operation: 'extract',
            provider: 'ollama-chat',
            modelId: 'qwen4:latest',
            phase: 'streaming',
            imageCount: 1,
            enqueuedAt: new Date().toISOString(),
            tokensGenerated: 42,
            bisectCount: 0,
            elapsedMs: 1200,
            position: null,
          },
          pending: [],
          completedBuffer: [],
          queuedBytes: 0,
          daemonVram: {
            ollamaModels: [
              {
                model: 'qwen4:latest',
                sizeVramBytes: 4_000_000_000,
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
              },
            ],
            comfyRunningCount: 0,
            comfyPendingCount: 0,
            sampledAt: new Date().toISOString(),
          },
        }),
      });
    });

    await page.route('**/api/evals/runs', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ persistedToDisk: true, diskPath: 'evals-results/runs/mock' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          runs: [
            {
              runId: 'run_reattach_01',
              trackKind: 'harvest-extraction',
              startedAt: new Date().toISOString(),
              status: 'running',
              suiteIds: ['harvest-single-grounding-v1'],
              config: {
                presetId: 'smoke',
                trialsN: 1,
                targetK: 1,
                seedPolicy: 'canonical-bank',
                batchMode: 'vram-two-phase',
                megapixelTier: '1mp',
              },
              modelLabel: 'qwen4:latest',
              trials: [
                {
                  id: 't-harvest-1',
                  runId: 'run_reattach_01',
                  suiteId: 'harvest-single-grounding-v1',
                  caseId: 'harvest-single-fx-harbor-01',
                  strategyId: 'vlm-qwen4',
                  modelId: 'qwen4:latest',
                  trialIndex: 0,
                  seed: 1104,
                  stimulus: 'ollama-vision',
                  status: 'passed',
                  schemaValid: true,
                  coherencyConflictCount: 0,
                  compactChars: 120,
                  estimatedTokens: 35,
                  durationMs: 250,
                  cacheHit: false,
                  compositeScore: 88,
                  compiledPrompt: '{"high_level_description":"Harbor"}',
                  harvestAudit: {
                    fixtureId: 'fx-harbor-01',
                    batchSize: 1,
                    outputKind: 't2i-caption',
                    schemaValid: true,
                    bboxPrecision: 1,
                    bboxRecall: 1,
                    bboxF1: 1,
                    meanMatchedIoU: 0.9,
                    hallucinatedElementCount: 0,
                    spanningSurfaceBoxCount: 0,
                    globalPaletteDeltaE: 0.02,
                    ocrCharAccuracy: 1,
                    sidecarTagF1: 1,
                    cooccurrenceF1: null,
                    d1AgreementRate: null,
                    stage0Recall: null,
                    bisectCount: 0,
                    activeWeightSum: 100,
                    loadDurationMs: 120,
                    inferenceDurationMs: 130,
                    predictedBoxes: [
                      {
                        type: 'obj',
                        bbox: [110, 110, 490, 490],
                        desc: 'Woman with straight shoulder-length dark brown hair in a short-sleeve navy top with daisy embroidery holding a wooden clipboard',
                      },
                    ],
                    groundTruthBoxes: [
                      {
                        type: 'obj',
                        bbox: [100, 100, 500, 500],
                        desc: 'Dark-haired woman in a navy top with embroidered daisies beside the harbor wooden pier',
                        identityName: "Patricia Moyer (Kate O'Flynn)",
                      },
                    ],
                    stage0Palette: ['#1E3A5F'],
                    predictedPalette: ['#1E3A5F', '#D97706'],
                    groundTruthPalette: ['#1E3A5F', '#D97706'],
                    vlmPalette: ['#233E63', '#B45309'],
                    vlmPaletteDeltaE: 0.08,
                    predictedSidecar: {
                      characters: ['captain'],
                      costumes: ['yellow coat'],
                      locations: ['harbor'],
                      timeOfDay: 'dusk',
                      season: 'autumn',
                      composition: 'wide',
                    },
                    groundTruthSidecar: {
                      characters: ['captain'],
                      costumes: ['yellow coat'],
                      locations: ['harbor'],
                      timeOfDay: 'dusk',
                      season: 'autumn',
                      composition: 'wide',
                    },
                  },
                  completedAt: new Date().toISOString(),
                },
              ],
              summaries: [
                {
                  suiteId: 'harvest-single-grounding-v1',
                  caseId: 'harvest-single-fx-harbor-01',
                  strategyId: 'vlm-qwen4',
                  strategyLabel: 'Qwen 4 Vision',
                  modelId: 'qwen4:latest',
                  stimulus: 'ollama-vision',
                  trialsN: 1,
                  passedC: 1,
                  targetK: 1,
                  passAt1: 1,
                  passAtK: 1,
                  passPowK: 1,
                  avgCompositeScore: 88,
                  avgDurationMs: 250,
                  verdict: 'winner',
                },
              ],
            },
          ],
          baselines: {},
        }),
      });
    });

    // Seed activeHarvestRunId in sessionStorage to exercise MPA reattachment
    await page.goto(`${base}/evals`);
    await page.evaluate(() => {
      window.sessionStorage.setItem('ideogram.evals.activeHarvestRunId', 'run_reattach_01');
    });
    await page.goto(`${base}/`);
    await page.goto(`${base}/evals`);

    const evalsApp = page.locator('ideogram-evals-app');
    await expect(evalsApp).toBeVisible();

    // Switch to Harvest Extraction track via toggle group
    await evalsApp
      .locator('#evals-track-filter-group')
      .getByRole('button', { name: 'Harvest Extraction' })
      .click();

    await expect(evalsApp.locator('.vision-queue-strip')).toBeVisible();
    await expect(evalsApp.locator('.vision-queue-strip')).toContainText('qwen4:latest');
    await expect(evalsApp.locator('.harvest-fixtures-banner')).toBeVisible();

    // Attach fixture image matching SHA-256
    await evalsApp.locator('#evals-harvest-fixture-file-input').setInputFiles({
      name: 'fx-harbor-01.png',
      mimeType: 'image/png',
      buffer: pngBytes,
    });
    await expect(evalsApp.locator('.harvest-fixtures-banner')).toContainText(
      '1 matched by SHA-256',
    );
    await expect(evalsApp.locator('[data-testid="evals-harvest-rollup"]')).toContainText(
      'qwen4:latest',
    );
    await expect(evalsApp.locator('[data-testid="evals-pin-baseline-btn"]')).toHaveCount(1);
    await expect(
      evalsApp.locator('[data-testid="evals-results-table"]').getByText('Pin Baseline'),
    ).toHaveCount(0);

    // Open Prompts drawer on a harvest case and verify real extraction prompt + modelId (never ceramicist fallback)
    await evalsApp
      .locator('[data-testid="evals-results-table"]')
      .getByRole('button', { name: 'Prompts' })
      .first()
      .click();
    await expect(evalsApp.locator('#evals-prompts-drawer')).toHaveAttribute('open', '');
    await expect(evalsApp.locator('#evals-prompts-drawer')).toContainText('inkling-2-mini');
    await expect(evalsApp.locator('#evals-prompts-drawer')).not.toContainText(
      'ceramicist baseline prompt',
    );
    await expect(evalsApp.locator('#evals-prompts-drawer en-textarea').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(evalsApp.locator('#evals-prompts-drawer')).not.toHaveAttribute('open', '');

    // Open Trial Inspect drawer and verify source image under bbox SVG overlay, color strips, and sidecar table
    await evalsApp.locator('[data-testid="evals-inspect-btn"]').first().click();
    await expect(evalsApp.locator('#evals-trial-drawer')).toHaveAttribute('open', '');
    await expect(evalsApp.locator('.inspect-bbox-stage ideogram-expandable-image')).toBeVisible();
    await expect(evalsApp.locator('.inspect-bbox-stage ideogram-expandable-image')).toHaveAttribute(
      'src',
      /^blob:/,
    );
    await expect(evalsApp.locator('.inspect-bbox-stage svg rect')).toHaveCount(2);
    await expect(evalsApp.locator('.harvest-inspect-section ideogram-color-strip')).toHaveCount(3);
    await expect(evalsApp.locator('.harvest-inspect-section')).toContainText('captain');

    // Boxes are numbered and labelled by origin; the source image appears once; no generation actions
    await expect(evalsApp.locator('.harvest-inspect-section')).toContainText('G1');
    await expect(evalsApp.locator('.harvest-inspect-section')).toContainText('P1');
    await expect(evalsApp.locator('.harvest-inspect-section')).toContainText('Matched');
    await expect(evalsApp.locator('.harvest-inspect-section')).toContainText('Whole-image palette');
    await expect(evalsApp.locator('.harvest-inspect-section')).toContainText('In the caption');
    await expect(evalsApp.locator('.harvest-inspect-section')).toContainText('Model’s own guess');
    await expect(evalsApp.locator('#evals-trial-drawer ideogram-expandable-image')).toHaveCount(1);
    await expect(evalsApp.locator('#evals-trial-drawer')).not.toContainText('Generate Image(s)');
    await expect(evalsApp.locator('#evals-trial-drawer')).not.toContainText('Generated Output');

    // Inspector drawer is wide on desktop and stays free of horizontal overflow at desktop & mobile widths
    const drawerOverflowAt = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      return page.evaluate(() => {
        const app = document.querySelector('ideogram-evals-app');
        const drawer = app?.shadowRoot?.querySelector('#evals-trial-drawer');
        const surface = drawer?.shadowRoot?.querySelector('dialog');
        const body = app?.shadowRoot?.querySelector('.drawer-body');
        return {
          surfaceWidth: surface ? Math.round(surface.getBoundingClientRect().width) : 0,
          surfaceScroll: surface ? surface.scrollWidth : 0,
          surfaceClient: surface ? surface.clientWidth : 0,
          bodyScroll: body ? body.scrollWidth : 0,
          bodyClient: body ? body.clientWidth : 0,
        };
      });
    };
    const desktopMetrics = await drawerOverflowAt(1280, 900);
    expect(desktopMetrics.surfaceWidth).toBeGreaterThan(640);
    expect(desktopMetrics.surfaceScroll).toBeLessThanOrEqual(desktopMetrics.surfaceClient + 1);
    expect(desktopMetrics.bodyScroll).toBeLessThanOrEqual(desktopMetrics.bodyClient + 1);

    const mobileMetrics = await drawerOverflowAt(430, 844);
    expect(mobileMetrics.surfaceScroll).toBeLessThanOrEqual(mobileMetrics.surfaceClient + 1);
    expect(mobileMetrics.bodyScroll).toBeLessThanOrEqual(mobileMetrics.bodyClient + 1);
    await page.setViewportSize({ width: 1280, height: 900 });

    // Keyboard close via Escape
    await page.keyboard.press('Escape');
    await expect(evalsApp.locator('#evals-trial-drawer')).not.toHaveAttribute('open', '');

    const axeResults = await new AxeBuilder({ page }).analyze();
    expect(axeResults.violations).toEqual([]);

    const hydrationErrors = consoleErrors.filter((msg) => msg.toLowerCase().includes('hydration'));
    expect(hydrationErrors).toEqual([]);
  });

  test('runs Reference Fidelity track with BiRefNet skipped banner, 5-column matrix, keyboard nav, and zero axe violations', async ({
    page,
  }) => {
    const base = studioServer.url;
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    const tinyPngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const tinyPngBuf = Buffer.from(tinyPngB64, 'base64');

    await page.route('**/api/evals/reference-manifest', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          manifestKind: 'reference-fidelity-v1',
          description: 'Mock Phase 4A manifest for E2E',
          cases: [
            {
              id: 'rf-char-test',
              title: 'Character Test Case',
              fixtureId: 'fx-harbor-02',
              contentHash: '4cd6ef432a40befef4d8a7ceffeef6e03c3a0e031086f7a9384acf471f756356',
              entityKind: 'character',
              entityLabel: 'bearded older man',
              stratum: 'clean',
              bbox: [10, 10, 990, 740],
              paddingPct: 0.04,
              sourceSettingSummary: 'dim hallway',
              targetSettingSummary: 'sunlit cafe terrace',
              targetPrompt:
                '{"high_level_description":"Portrait at sunlit cafe","style_description":{"aesthetics":"Clean","lighting":"Sunlit","photo":"35mm","color_palette":["#F0ECE0","#334455"]},"compositional_deconstruction":{"background":"Cafe terrace","elements":[{"type":"obj","bbox":[100,200,900,800],"desc":"Bearded older man"}]}}',
              targetBBox: [100, 200, 900, 800],
              width: 1024,
              height: 1024,
              availableOnDisk: true,
            },
          ],
        }),
      });
    });

    await page.route('**/api/ollama/expand-reference-prompt', async (route) => {
      const expanded = JSON.stringify({
        high_level_description: 'Hero from image 1 in the target scene.',
        style_description: {
          aesthetics: 'natural',
          lighting: 'daylight',
          photo: '50mm f/2.8',
          medium: 'photograph',
          color_palette: ['#112233', '#DDEEFF'],
        },
        compositional_deconstruction: {
          background: 'Target scene backdrop.',
          elements: [
            {
              type: 'obj',
              bbox: [100, 100, 900, 900],
              desc: 'Hero matching image 1.',
            },
          ],
        },
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          expandedPromptJson: expanded,
          compactChars: expanded.length,
          estimatedTokens: Math.round(expanded.length / 3.4),
          targetElementId: 'el_0',
          targetElementIndex: 0,
          model: 'qwen4:latest',
          durationMs: 12,
        }),
      });
    });

    await page.route('**/api/harvest/derive-reference', async (route) => {
      const reqBody = route.request().postDataJSON() as { mode?: string };
      if (reqBody.mode === 'cutout') {
        await route.fulfill({
          status: 501,
          contentType: 'application/json',
          body: JSON.stringify({
            code: 'birefnet_unavailable',
            error: 'No supported BiRefNet node installed in ComfyUI.',
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          cacheKey: 'bbbb00001111222233334444',
          mode: reqBody.mode ?? 'raw-bbox',
          cropKey: 'mock:v2',
          artifactUrl: '/api/evals/derived-cache/bbbb00001111222233334444/rgb.png',
          width: 64,
          height: 64,
          backdropHex: '#808080',
          cacheHit: false,
          durationMs: 15,
        }),
      });
    });

    await page.route('**/api/evals/derived-cache/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'image/png', body: tinyPngBuf });
    });
    await page.route('**/api/evals/runs/*/files/*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'image/png', body: tinyPngBuf });
    });
    await page.route('**/api/generate', async (route) => {
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({ jobId: 'mock_ref_job_1' }),
      });
    });
    await page.route('**/api/jobs/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jobId: 'mock_ref_job_1',
          status: 'done',
          imageUrl: '/api/images/mock_img/file',
        }),
      });
    });
    await page.route('**/api/images/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'image/png', body: tinyPngBuf });
    });
    await page.route('**/api/evals/vram-handoff', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, skipped: false }),
      });
    });
    await page.route('**/api/evals/reference-probe', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          available: true,
          model: 'd1-omni:2b',
          identityNoul: 0.84,
          backgroundBleedNoul: 0.12,
          framingBleedNoul: 0.08,
          oklabChromaDrift: 0.032,
          oklabFullDeltaE: 0.061,
          sourceSwatches: ['#445566'],
          targetSwatches: ['#485868'],
          imagesSentToJudge: { identity: 2, wearerFaceBleed: 0, bleed: 1 },
          durationMs: 25,
        }),
      });
    });
    await page.route('**/api/evals/runs/*/artifacts', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          persistedToDisk: true,
          diskImagePath: 'evals-results/runs/mock/trials/mock.png',
        }),
      });
    });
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

    await page.goto(`${base}/evals`);
    const evalsApp = page.locator('ideogram-evals-app');
    await evalsApp
      .locator('#evals-track-filter-group')
      .getByRole('button', { name: 'Reference Fidelity' })
      .click();

    await expect(evalsApp.locator('#evals-birefnet-status-alert')).toBeVisible();
    await expect(evalsApp.locator('#evals-birefnet-status-alert')).toContainText(
      'BiRefNet Unavailable',
    );
    await expect(evalsApp.locator('#evals-ref-refresh-manifest-btn')).toBeVisible();

    await evalsApp.locator('#evals-run-suite-btn').click();
    const matrix = evalsApp.locator('#evals-ref-fidelity-matrix');
    await expect(matrix).toBeVisible({ timeout: 20000 });
    await expect(matrix).toContainText('7-Column ReferenceMultiLatent Comparison Matrix');
    await expect(matrix).toContainText('No Ref (T2I Control)');
    await expect(matrix).toContainText('Raw BBox Crop (Qwen JSON)');
    await expect(matrix).toContainText('Raw BBox Crop (Edit Prompt)');
    await expect(matrix).toContainText('BiRefNet Cutout (#808080) (Qwen JSON)');
    await expect(matrix).toContainText('BiRefNet Cutout (#808080) (Edit Prompt)');
    await expect(matrix).toContainText('Rerender (Isolate Pass) (Qwen JSON)');
    await expect(matrix).toContainText('Rerender (Isolate Pass) (Edit Prompt)');
    await expect(matrix).toContainText('Skipped');
    await expect(matrix).toContainText('0.840');

    // Element bbox SVG overlays render over Target Renders in the matrix
    await expect(
      matrix.locator('[data-testid="evals-ref-target-bbox-overlay"] rect').first(),
    ).toBeVisible();

    // Clicking Inspect inside any matrix cell opens the Trial Inspector drawer for that arm & trial
    const inspectCellBtn = matrix.locator('[data-testid="evals-ref-inspect-cell-btn"]').first();
    await expect(inspectCellBtn).toBeVisible();
    await inspectCellBtn.click();
    const drawer = evalsApp.locator('#evals-trial-drawer');
    await expect(drawer).toHaveAttribute('open', '');
    await expect(drawer).toContainText('0.840');
    await expect(
      drawer.locator('[data-testid="evals-ref-target-bbox-overlay"] rect').first(),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).not.toHaveAttribute('open', '');

    // Keyboard focus reaches Re-score run button cleanly (delegated into en-button shadow <button>)
    const rescoreBtn = evalsApp.locator('#evals-ref-rescore-btn');
    await expect(rescoreBtn).toBeEnabled();
    const rescoreNativeBtn = rescoreBtn.locator('button');
    await rescoreNativeBtn.focus();
    await expect(rescoreNativeBtn).toBeFocused();

    const axeResults = await new AxeBuilder({ page }).analyze();
    expect(axeResults.violations).toEqual([]);

    const hydrationErrors = consoleErrors.filter((msg) => msg.toLowerCase().includes('hydration'));
    expect(hydrationErrors).toEqual([]);
  });
});

test.describe('Server-Side Job Queue & 3-Phase Input Packaging (/evals)', () => {
  test('stages PNG8 blobs by SHA-256, enqueues server job, survives Tab A close, and reattaches in Tab B with zero axe violations', async ({
    browser,
  }) => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'ideogram-e2e-queue-'));
    const isolatedServer = await startIdeogramNodeServer({
      port: 0,
      evalsResultsDir: join(tempRoot, 'results'),
      evalRuntimeDir: join(tempRoot, 'runtime'),
      derivedCacheDir: join(tempRoot, 'derived'),
    });

    try {
      const ctxA = await browser.newContext();
      const tabA = await ctxA.newPage();
      const base = isolatedServer.url;

      await tabA.goto(`${base}/evals`);
      const appA = tabA.locator('ideogram-evals-app');
      await expect(appA).toBeVisible();
      await expect(appA.locator('#evals-run-suite-btn')).toBeEnabled();

      // 3-phase SHA-256 input packaging + enqueue inside browser context
      const result = await tabA.evaluate(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 8;
        canvas.height = 8;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#336699';
        ctx.fillRect(0, 0, 8, 8);
        const pngBlob = await new Promise<Blob>((resolve) =>
          canvas.toBlob((b) => resolve(b!), 'image/png'),
        );
        const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
        const digestBuf = await crypto.subtle.digest('SHA-256', pngBytes);
        const sha256 = Array.from(new Uint8Array(digestBuf))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');

        // Phase 1: preflight
        const pf1 = await fetch('/api/evals/staging/preflight', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: [
              {
                sha256,
                role: 'measure_png8',
                bytes: pngBytes.byteLength,
                normalizedWidth: 8,
                normalizedHeight: 8,
              },
            ],
          }),
        }).then((r) => r.json() as Promise<{ uploadSessionId: string; missingHashes: string[] }>);

        // Phase 2: binary PUT
        const putRes = await fetch(
          `/api/evals/staging/blobs/${sha256}?role=measure_png8&uploadSessionId=${encodeURIComponent(pf1.uploadSessionId)}`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'image/png' },
            body: pngBytes,
          },
        );

        // Idempotent re-preflight should report zero missing hashes
        const pf2 = await fetch('/api/evals/staging/preflight', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: [{ sha256, role: 'measure_png8', bytes: pngBytes.byteLength }],
          }),
        }).then((r) => r.json() as Promise<{ missingHashes: string[] }>);

        // Phase 3: enqueue preflight-only static job releasing uploadSessionId
        const createRes = await fetch('/api/evals/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'eval-initial-run',
            uploadSessionId: pf1.uploadSessionId,
            inputBundle: {
              version: 1,
              runId: 'e2e_server_run_1',
              trackKind: 'generation',
              suites: [
                {
                  id: 'prompt-quality',
                  title: 'Prompt Quality',
                  category: 'core',
                  trackKind: 'generation',
                  summary: 'E2E server suite',
                  cases: [
                    {
                      id: 'e2e-case-1',
                      suiteId: 'prompt-quality',
                      title: 'E2E Case',
                      description: 'Ceramic mug',
                      topology: 'single-quality',
                      targetAssertions: [],
                      strategies: [
                        {
                          id: 'static-1mp',
                          label: 'Static 1MP',
                          description: 'Static',
                          stimulus: 'static-json',
                          samplePromptJson: JSON.stringify({
                            high_level_description: 'Ceramic mug on wood table.',
                            style_description: { medium: 'photograph' },
                            compositional_deconstruction: { background: 'wood', elements: [] },
                          }),
                        },
                      ],
                    },
                  ],
                },
              ],
              config: {
                presetId: 'smoke',
                trialsN: 1,
                targetK: 1,
                seedPolicy: 'canonical-bank',
                batchMode: 'preflight-only',
                megapixelTier: '1mp',
              },
              criteria: {
                minCompositeScore: 70,
                requireSchemaValid: true,
                maxCoherencyConflicts: 0,
                maxChars: 6200,
              },
              modelLabel: 'e2e-stub',
              strategyLabels: { 'static-1mp': 'Static 1MP' },
              seedsByTrialKey: {},
              referencedBlobHashes: [sha256],
              previewBlobHashes: [],
              fixturesById: {
                e2e_fx: {
                  fixtureId: 'e2e_fx',
                  measurePng8Sha256: sha256,
                  normalizedWidth: 8,
                  normalizedHeight: 8,
                },
              },
              createdAt: new Date().toISOString(),
            },
          }),
        });

        return {
          pf1Missing: pf1.missingHashes,
          putStatus: putRes.status,
          pf2Missing: pf2.missingHashes,
          createStatus: createRes.status,
        };
      });

      expect(result.pf1Missing).toHaveLength(1);
      expect(result.putStatus).toBe(201);
      expect(result.pf2Missing).toEqual([]);
      expect(result.createStatus).toBe(201);

      // Close Tab A completely
      await ctxA.close();

      // Open Tab B and confirm server run completed & is discoverable with zero axe violations
      const ctxB = await browser.newContext();
      const tabB = await ctxB.newPage();
      await tabB.goto(`${base}/evals`);
      const appB = tabB.locator('ideogram-evals-app');
      await expect(appB).toBeVisible();

      await expect
        .poll(async () => {
          const res = await tabB.request.get(`${base}/api/evals/runs`);
          const data = (await res.json()) as {
            runs: Array<{ runId: string; status: string; trials: unknown[] }>;
          };
          const found = data.runs.find((r) => r.runId === 'e2e_server_run_1');
          return found ? `${found.status}:${found.trials.length}` : 'missing';
        })
        .toBe('completed:1');

      const axeResults = await new AxeBuilder({ page: tabB }).analyze();
      expect(axeResults.violations).toEqual([]);
      await ctxB.close();
    } finally {
      await isolatedServer.close();
      await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
    }
  });

  test('renders upfront read-only preview when enableLocalEvalQueue is false', async ({ page }) => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'ideogram-e2e-readonly-'));
    const readOnlyServer = await startIdeogramNodeServer({
      port: 0,
      enableLocalEvalQueue: false,
      enableAsyncVisionQueue: false,
      evalsResultsDir: join(tempRoot, 'results'),
      evalRuntimeDir: join(tempRoot, 'runtime'),
      derivedCacheDir: join(tempRoot, 'derived'),
    });

    try {
      await page.goto(`${readOnlyServer.url}/evals`);
      const evalsApp = page.locator('ideogram-evals-app');
      await expect(evalsApp.locator('#evals-readonly-badge')).toContainText(
        'Read-Only Preview (Local Node Server Required)',
      );
      await expect(evalsApp.locator('#evals-readonly-alert')).toBeVisible();
      await expect(evalsApp.locator('#evals-run-suite-btn')).toHaveAttribute('disabled', '');
      await expect(evalsApp.locator('#evals-run-suite-btn button')).toBeDisabled();

      const axeResults = await new AxeBuilder({ page }).analyze();
      expect(axeResults.violations).toEqual([]);
    } finally {
      await readOnlyServer.close();
      await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
    }
  });
});
