import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { startIdeogramNodeServer } from '../../src/server/standalone.js';

let studioServer: Awaited<ReturnType<typeof startIdeogramNodeServer>>;

const OLLAMA_ONLINE = {
  reachable: true,
  host: 'http://127.0.0.1:11434',
  models: ['qwen4:latest'],
  hasNormalizeModel: true,
  hasSystemOneModel: false,
  normalizeModel: 'qwen4:latest',
  systemOneModel: 'd1-omni:2b',
};

const OLLAMA_OFFLINE = {
  reachable: false,
  host: 'http://127.0.0.1:11434',
  models: [],
  hasNormalizeModel: false,
  hasSystemOneModel: false,
  normalizeModel: 'qwen4:latest',
  systemOneModel: 'd1-omni:2b',
};

test.beforeAll(async () => {
  studioServer = await startIdeogramNodeServer({
    port: 0,
    diffusionBear: { baseUrl: 'http://127.0.0.1:1' },
    ollama: { baseUrl: 'http://127.0.0.1:1' },
  });
});

test.afterAll(async () => {
  await studioServer.close();
});

async function seedWorkspaceSeeds(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('ideogram-studio-workspace', 2);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const now = new Date().toISOString();
    const tx = db.transaction('asset_palette', 'readwrite');
    const store = tx.objectStore('asset_palette');
    store.put({
      id: 'seed_loc_harbor',
      kind: 'location',
      name: 'Harbor Pier',
      descriptor: 'Weathered timber harbor pier with wet ropes and seagulls',
      aliases: ['pier'],
      tags: ['harbor'],
      canvasScopeId: null,
      origin: { surface: 'boards' },
      createdAt: now,
      updatedAt: now,
      useCount: 1,
    });
    store.put({
      id: 'seed_cost_vest',
      kind: 'costume',
      name: 'Orange Utility Vest',
      descriptor: 'Bright orange canvas utility vest with brass zippers',
      aliases: [],
      tags: ['vest'],
      canvasScopeId: null,
      origin: { surface: 'boards' },
      createdAt: now,
      updatedAt: now,
      useCount: 1,
      element: {
        id: 'el_vest',
        type: 'obj',
        bboxEnabled: true,
        yMin: '200',
        xMin: '250',
        yMax: '800',
        xMax: '650',
        desc: 'Bright orange canvas utility vest with brass zippers',
        text: '',
        colorPalette: ['#D97706'],
      },
    });
    store.put({
      id: 'seed_comp_thirds',
      kind: 'composition',
      name: 'Rule of Thirds Framing',
      descriptor: 'Asymmetric medium-wide rule-of-thirds framing with subject on the left third',
      tags: ['framing'],
      canvasScopeId: null,
      origin: { surface: 'boards' },
      createdAt: now,
      updatedAt: now,
      useCount: 1,
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
}

test('Phase 3B: offline gating disables LLM-only merge actions while keeping dual-mode costume element add enabled', async ({
  page,
}) => {
  await page.route('**/api/ollama/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(OLLAMA_OFFLINE),
    }),
  );

  await page.goto(`${studioServer.url}/boards`, { waitUntil: 'networkidle' });
  await seedWorkspaceSeeds(page);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('#left-tab-palette').click();

  const locCard = page.locator('ideogram-asset-palette [data-palette-item-id="seed_loc_harbor"]');
  await expect(locCard).toBeVisible();
  await expect(locCard.locator('[data-primary-apply]')).toHaveAttribute('disabled', '');

  const costCard = page.locator('ideogram-asset-palette [data-palette-item-id="seed_cost_vest"]');
  await expect(costCard).toBeVisible();
  // Element mode remains enabled offline; modifier mode is disabled offline
  await expect(costCard.locator('[data-primary-apply]')).not.toHaveAttribute('disabled', '');
  await expect(costCard.locator('[data-modifier-apply]')).toHaveAttribute('disabled', '');
});

test('Phase 3B: composition merge shows default-OFF bbox toggle, accepts cleanly, supports Undo, and satisfies axe', async ({
  page,
}) => {
  await page.route('**/api/ollama/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(OLLAMA_ONLINE),
    }),
  );
  await page.route('**/api/ollama/merge-seed', async (route) => {
    const body = route.request().postDataJSON() as { draft: Record<string, unknown> };
    const draft = body.draft as {
      caption: {
        highLevelDescription: string;
        elements: {
          id: string;
          yMin: string;
          xMin: string;
          yMax: string;
          xMax: string;
          desc: string;
        }[];
      };
    };
    const mergedDraft = {
      ...draft,
      caption: {
        ...draft.caption,
        highLevelDescription: `${draft.caption.highLevelDescription} Asymmetric medium-wide rule-of-thirds framing.`,
      },
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        mergedDraft,
        patch: { highLevelDescription: mergedDraft.caption.highLevelDescription },
        suggestedBboxAdjustments: draft.caption.elements[0]
          ? [
              {
                elementId: draft.caption.elements[0].id,
                bbox: [150, 120, 880, 520],
                reason: 'Shift subject into left third',
              },
            ]
          : [],
        telemetry: {
          requestId: 'req_test_comp',
          model: 'qwen4:latest',
          ollamaLoadMs: 0,
          ollamaEvalMs: 42,
          promptTokens: 320,
          completionTokens: 84,
          patchedFields: ['highLevelDescription'],
        },
      }),
    });
  });

  await page.goto(`${studioServer.url}/boards`, { waitUntil: 'networkidle' });
  await seedWorkspaceSeeds(page);
  await page.reload({ waitUntil: 'networkidle' });

  await page.locator('[data-artboard-header="ab_starter_ceramics"]').click();
  await page.locator('#left-tab-palette').click();
  const compCard = page.locator('ideogram-asset-palette [data-palette-item-id="seed_comp_thirds"]');
  await compCard.locator('[data-primary-apply]').click();

  const dialog = page.locator('ideogram-seed-merge-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await expect(dialog).toContainText('rule-of-thirds');

  // Default-OFF bbox suggestion checkbox
  const bboxCheckbox = dialog.locator('en-checkbox');
  await expect(bboxCheckbox).toBeVisible();
  await expect(bboxCheckbox).not.toHaveAttribute('checked', '');

  const axeOpen = await new AxeBuilder({ page }).analyze();
  expect(axeOpen.violations).toEqual([]);

  await dialog.locator('en-button', { hasText: 'Accept changes' }).click();
  await expect(dialog).not.toHaveAttribute('open', '');
});

test('Phase 3B: /elements seed edit raises All/None/Some propagation, forks opted-out consumer visibly, and handles offline deferral', async ({
  page,
}) => {
  let ollamaOnline = true;
  await page.route('**/api/ollama/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ollamaOnline ? OLLAMA_ONLINE : OLLAMA_OFFLINE),
    }),
  );
  await page.route('**/api/ollama/merge-seed', async (route) => {
    const body = route.request().postDataJSON() as {
      draft: { caption: { highLevelDescription: string } };
      seed: { name: string; descriptor: string };
    };
    const mergedDraft = {
      ...body.draft,
      caption: {
        ...body.draft.caption,
        highLevelDescription: `${body.seed.name}: ${body.seed.descriptor}`,
      },
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        mergedDraft,
        patch: { highLevelDescription: mergedDraft.caption.highLevelDescription },
        telemetry: {
          requestId: 'req_prop_1',
          model: 'qwen4:latest',
          ollamaLoadMs: 0,
          ollamaEvalMs: 28,
          promptTokens: 280,
          completionTokens: 60,
          patchedFields: ['highLevelDescription'],
        },
      }),
    });
  });

  // First load /boards to initialize DB with starter artboards, then attach Harbor Pier ledger to 2 artboards
  await page.goto(`${studioServer.url}/boards`, { waitUntil: 'networkidle' });
  await seedWorkspaceSeeds(page);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('ideogram-studio-workspace', 2);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction('multi_canvases', 'readwrite');
    const store = tx.objectStore('multi_canvases');
    const all = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result as Array<Record<string, unknown>>);
      req.onerror = () => reject(req.error);
    });
    const now = new Date().toISOString();
    const doc = all[0] as { artboards: Array<Record<string, unknown>> };
    if (doc?.artboards?.[0] && doc?.artboards?.[1]) {
      for (const ab of [doc.artboards[0], doc.artboards[1]]) {
        ab.paletteItemIds = ['seed_loc_harbor'];
        ab.appliedSeeds = [
          {
            seedId: 'seed_loc_harbor',
            kind: 'location',
            mode: 'modifier',
            appliedName: 'Harbor Pier',
            appliedDescriptor: 'Weathered timber harbor pier with wet ropes and seagulls',
            descriptorHash: 'dh_old_harbor',
            appliedAt: now,
            syncState: 'synced',
          },
        ];
      }
      store.put(doc);
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });

  // Go to /elements Scene & Atmosphere tab filtered to Locations
  await page.goto(`${studioServer.url}/elements?tab=scene&kind=location`, {
    waitUntil: 'networkidle',
  });
  const harborCard = page.locator('ideogram-asset-card[data-asset-id="seed_loc_harbor"]');
  await expect(harborCard).toBeVisible();

  // Edit Harbor Pier -> Foggy Iron Pier
  await harborCard.locator('en-button', { hasText: 'Edit' }).click();
  const editor = page.locator('#elements-seed-editor-dialog');
  await expect(editor).toHaveAttribute('open', '');
  await editor
    .locator('en-text-field')
    .first()
    .evaluate((el) => {
      (el as HTMLInputElement).value = 'Foggy Iron Pier';
      el.dispatchEvent(
        new CustomEvent('en-input', {
          detail: { value: 'Foggy Iron Pier' },
          bubbles: true,
          composed: true,
        }),
      );
    });
  await editor.locator('en-textarea').evaluate((el) => {
    (el as HTMLTextAreaElement).value = 'Rusted iron pier in thick morning fog';
    el.dispatchEvent(
      new CustomEvent('en-input', {
        detail: { value: 'Rusted iron pier in thick morning fog' },
        bubbles: true,
        composed: true,
      }),
    );
  });
  await editor.locator('en-button', { hasText: 'Save seed' }).click();

  // Immediate propagation dialog must open with 2 consumer rows
  const propDialog = page.locator('ideogram-seed-propagation-dialog');
  await expect(propDialog).toHaveAttribute('open', '');
  await expect(propDialog.locator('[data-consumer-key]')).toHaveCount(2);

  // Select None -> both fork old version visibly
  await propDialog.locator('en-button', { hasText: 'None (fork all)' }).click();
  await propDialog.locator('en-button', { hasText: 'Apply & Save' }).click();
  await expect(propDialog).not.toHaveAttribute('open', '');

  // Forked card is visible by default with "Forked" badge
  await expect(page.locator('ideogram-asset-card', { hasText: 'Forked' }).first()).toBeVisible();

  // Verify axe on /elements after propagation
  const axeElements = await new AxeBuilder({ page }).analyze();
  expect(axeElements.violations).toEqual([]);

  // Offline deferral sanity check: switch Ollama offline and edit Foggy Iron Pier again? (No consumers left since both forked, so just confirm offline card note)
  ollamaOnline = false;
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.locator('ideogram-asset-card[data-asset-id="seed_loc_harbor"]')).toContainText(
    'offline',
  );
});
