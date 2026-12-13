import { parse } from 'parse5';
import { describe, expect, it } from 'vitest';
import { TOP_LEVEL_KEY_ORDER } from '../../src/schema/ideogram-validator.js';
import { createIdeogramRequestHandler } from '../../src/server/api-handler.js';
import { OllamaClient } from '../../src/server/ollama-client.js';
import { renderCanvasStudioComponentMarkup } from '../../src/server/ssr-entry.js';
import {
  formatHumanGenerationLabel,
  isOpaqueHashLabel,
} from '../../src/state/canvas-workflow-helpers.js';
import { IdeogramCanvasStore } from '../../src/state/ideogram-canvas-store.js';
import {
  createBlankStructuredDraft,
  createDiveBarPlaybookDraft,
  createFocusedPhotoStudioDraft,
} from '../../src/state/ideogram-presets.js';
import {
  getIdeogramStudioThemePair,
  IDEOGRAM_STUDIO_THEME_NAME,
} from '../../src/theme/studio-theme.js';

interface Parse5Node {
  readonly nodeName: string;
  readonly tagName?: string;
  readonly attrs?: readonly { readonly name: string; readonly value: string }[];
  readonly childNodes?: readonly Parse5Node[];
  readonly content?: Parse5Node;
}

function collectTagNamesAndShadowModes(
  node: Parse5Node,
  tags = new Set<string>(),
  shadowModes: string[] = [],
): { readonly tags: ReadonlySet<string>; readonly shadowModes: readonly string[] } {
  if (node.tagName) {
    tags.add(node.tagName);
  }
  if (node.tagName === 'template' && node.attrs) {
    const modeAttr = node.attrs.find((a) => a.name === 'shadowrootmode');
    if (modeAttr) {
      shadowModes.push(modeAttr.value);
    }
  }
  for (const child of node.childNodes ?? []) {
    collectTagNamesAndShadowModes(child, tags, shadowModes);
  }
  if (node.content) {
    collectTagNamesAndShadowModes(node.content, tags, shadowModes);
  }
  return { tags, shadowModes };
}

describe('Canvas Design Studio SSR + Declarative Shadow DOM contracts', () => {
  it('renders Declarative Shadow DOM for <ideogram-canvas-app>, WebGPU canvas, JIT inspector, and en-reve overlays', async () => {
    const rendered = await renderCanvasStudioComponentMarkup();

    expect(rendered.renderedTags.includes('ideogram-canvas-app')).toBe(true);
    expect(rendered.renderedTags.includes('ideogram-webgpu-canvas')).toBe(true);
    expect(rendered.renderedTags.includes('ideogram-jit-inspector')).toBe(true);
    expect(rendered.renderedTags.includes('ideogram-coherency-panel')).toBe(true);
    expect(rendered.renderedTags.includes('en-context-menu')).toBe(true);
    expect(rendered.renderedTags.includes('en-popover')).toBe(true);
    expect(rendered.renderedTags.includes('en-button')).toBe(true);

    const ast = parse(rendered.markup) as unknown as Parse5Node;
    const inspected = collectTagNamesAndShadowModes(ast);
    expect(inspected.tags.has('ideogram-canvas-app')).toBe(true);
    expect(inspected.shadowModes.length).toBeGreaterThan(10);
    expect(inspected.shadowModes.every((m) => m === 'open')).toBe(true);
  });

  it('serves GET /canvas with SSR HTML document and bootstrap script node', async () => {
    const handler = createIdeogramRequestHandler({
      diffusionBear: {
        fetchImpl: async () => new Response('[]', { status: 200 }),
      },
      ollama: {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              models: [{ name: 'qwen4:latest' }, { name: 'd1-omni:2b' }],
            }),
            { status: 200 },
          ),
      },
    });

    const response = await handler(new Request('http://127.0.0.1:4321/canvas', { method: 'GET' }));
    expect(response.status).toBe(200);
    const docAst = parse(await response.text()) as unknown as Parse5Node;
    const inspected = collectTagNamesAndShadowModes(docAst);
    expect(inspected.tags.has('ideogram-canvas-app')).toBe(true);
    expect(inspected.shadowModes.length).toBeGreaterThan(10);
  });
});

describe('Interrelated JSON prompt coherency & GPU deconstruction plans', () => {
  it('detects lingering narrative/sibling references when a person or prop element is removed', () => {
    const store = new IdeogramCanvasStore({
      presetId: 'dive-bar-playbook',
      draft: createDiveBarPlaybookDraft(),
    });
    expect(store.coherencyAdvisories.get().length).toBe(0);

    // Remove Right Friend (el-2) while high_level_description, background, and Left Friend still mention two friends
    store.removeElementWithTracking('el-2');
    const advisories = store.coherencyAdvisories.get();
    const removedAdv = advisories.find((a) => a.kind === 'removed-element-lingering-reference');

    expect(removedAdv).toBeDefined();
    expect(removedAdv?.targetLocations.includes('high_level_description')).toBe(true);
    expect(removedAdv?.targetLocations.includes('background')).toBe(true);
    expect(removedAdv?.targetLocations.includes('element:el-1')).toBe(true);
  });

  it('detects spatial bbox drift, verbatim text mismatches, style-branch conflicts, single-ownership duplicates, bokeh boxes, and spanning surfaces', () => {
    const store = new IdeogramCanvasStore({
      presetId: 'dive-bar-playbook',
      draft: createDiveBarPlaybookDraft(),
    });

    // 1. Move "Left friend" (el-1) from left (x: 25..415) to far right (x: 640..980)
    store.updateElementBBoxById('el-1', [185, 640, 945, 980]);
    expect(
      store.coherencyAdvisories.get().some((a) => a.kind === 'spatial-bbox-narrative-drift'),
    ).toBe(true);

    // 2. Switch style branch to art_style while high_level_description still says "35mm documentary photograph"
    store.studioStore.setStyleBranch('art_style');
    expect(
      store.coherencyAdvisories.get().some((a) => a.kind === 'style-branch-narrative-conflict'),
    ).toBe(true);
    store.studioStore.setStyleBranch('photo');

    // 3. Re-claim a boxed countable prop ("holding his pint") inside Left Friend's description
    store.studioStore.updateElement(0, {
      desc: 'Man seated at the bar counter holding his pint glass and smiling.',
    });
    expect(
      store.coherencyAdvisories.get().some((a) => a.kind === 'single-ownership-prop-duplicate'),
    ).toBe(true);

    // 4. Box a distant back-wall element without a shallow bokeh cue
    const newId = store.addElementAtBBox('obj', [60, 120, 220, 340], {
      desc: 'Framed landscape print mounted on the distant back wall.',
    });
    const bokehAdv = store.coherencyAdvisories
      .get()
      .find((a) => a.kind === 'bokeh-boxed-background-conflict' && a.id === `bokeh-box:${newId}`);
    expect(bokehAdv).toBeDefined();
    if (bokehAdv) {
      store.applyQuickFix(bokehAdv);
    }
    expect(
      store.coherencyAdvisories
        .get()
        .some((a) => a.kind === 'bokeh-boxed-background-conflict' && a.id === `bokeh-box:${newId}`),
    ).toBe(false);

    // 5. Box a spanning plaster wall surface
    store.addElementAtBBox('obj', [0, 0, 600, 1000], {
      desc: 'Plaster wall spanning behind the counter.',
    });
    expect(store.coherencyAdvisories.get().some((a) => a.kind === 'spanning-surface-boxed')).toBe(
      true,
    );
  });

  it('computes WebGPU ghost cutout patches and erased origin cavities when manipulating a previous generation', () => {
    const initialDraft = createFocusedPhotoStudioDraft();
    const store = new IdeogramCanvasStore({ draft: initialDraft });

    store.registerPlaceholderFrame({
      id: 'gen-ceramics-1',
      label: 'Ceramics Generation 1',
      imageUrl: '/api/images/gen-ceramics-1/file',
      width: 1024,
      height: 1024,
      draftAtCapture: initialDraft,
      introspection: null,
      isSyntheticDemo: false,
    });

    expect(store.deconstruction.get().placeholderVisible).toBe(true);
    expect(store.deconstruction.get().ghostPatches.length).toBe(0);
    expect(store.deconstruction.get().erasedCavities.length).toBe(0);

    // Move Carafe (el-1) from [290, 210, 840, 535] to [250, 580, 800, 905]
    store.updateElementBBoxById('el-1', [250, 580, 800, 905]);
    const afterMove = store.deconstruction.get();
    expect(afterMove.placeholderVisible).toBe(true);
    expect(afterMove.ghostPatches.length).toBe(1);
    expect(afterMove.ghostPatches[0]?.elementId).toBe('el-1');
    expect(afterMove.ghostPatches[0]?.originBBox).toEqual([290, 210, 840, 535]);
    expect(afterMove.ghostPatches[0]?.currentBBox).toEqual([250, 580, 800, 905]);
    expect(afterMove.erasedCavities.length).toBe(1);
    expect(afterMove.erasedCavities[0]?.originBBox).toEqual([290, 210, 840, 535]);

    // Delete Dripper Cone (el-2) -> adds second erased cavity while keeping placeholder mounted
    store.removeElementWithTracking('el-2');
    expect(store.deconstruction.get().placeholderVisible).toBe(true);
    expect(store.deconstruction.get().erasedCavities.length).toBe(2);

    // Wholesale prompt replacement -> automatically detaches stale placeholder
    store.loadPreset('bauhaus-poster');
    expect(store.deconstruction.get().placeholderVisible).toBe(false);
    expect(store.deconstruction.get().similarity?.classification).toBe('wholesale_change');
  });
});

describe('Ollama d1-omni:2b (/v1/systemone) & qwen4:latest (/api/chat) server endpoints', () => {
  it('calls Ollama /v1/systemone with d1-omni:2b and /api/chat with qwen4:latest, enforcing sequential JSON validity', async () => {
    const capturedRequests: {
      readonly pathname: string;
      readonly body: Record<string, unknown>;
    }[] = [];

    const mockOllamaFetch: typeof fetch = async (input, init) => {
      const reqUrl = new URL(typeof input === 'string' ? input : input.toString());

      if (reqUrl.pathname === '/api/tags') {
        return new Response(
          JSON.stringify({
            models: [{ name: 'qwen4:latest' }, { name: 'd1-omni:2b' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (reqUrl.pathname === '/v1/systemone') {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedRequests.push({ pathname: reqUrl.pathname, body: parsedBody });
        return new Response(
          JSON.stringify({
            model: 'd1-omni:2b',
            answers: {
              same_scene: { type: 'noul', noul: 0.9412 },
              edit_classification: {
                type: 'choice',
                choice: 'spatial_or_element_edit',
                confidence: 0.91,
                probabilities: {
                  identical: 0.03,
                  spatial_or_element_edit: 0.92,
                  style_or_lighting_edit: 0.04,
                  wholesale_change: 0.01,
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (reqUrl.pathname === '/api/chat') {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedRequests.push({ pathname: reqUrl.pathname, body: parsedBody });

        const base = createFocusedPhotoStudioDraft();
        const normalizedContent = {
          high_level_description:
            'Three-quarter angle 35mm documentary photograph of a sunlit ceramicist workbench: one stoneware pour-over carafe rests on a raw oak table beside a folded oatmeal-linen cloth.',
          style_branch: 'photo',
          aesthetics: base.caption.aesthetics,
          lighting: base.caption.lighting,
          photo: base.caption.photo,
          medium: 'photograph',
          art_style: '',
          color_palette: base.caption.colorPalette,
          background: base.caption.background,
          elements: [base.caption.elements[0], base.caption.elements[2]]
            .filter((e): e is NonNullable<typeof e> => Boolean(e))
            .map((e) => ({
              id: e.id,
              type: e.type,
              text: e.text,
              desc: e.desc,
              color_palette: e.colorPalette,
            })),
          summary_of_changes: [
            'Removed deleted ceramic dripper cone from high_level_description so element count matches elements[].',
          ],
        };

        return new Response(
          JSON.stringify({
            model: 'qwen4:latest',
            message: {
              role: 'assistant',
              content: JSON.stringify(normalizedContent),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    };

    const handler = createIdeogramRequestHandler({
      ollama: {
        baseUrl: 'http://127.0.0.1:11434',
        fetchImpl: mockOllamaFetch,
      },
    });

    // 1. Check status
    const statusRes = await handler(
      new Request('http://127.0.0.1:4321/api/ollama/status', { method: 'GET' }),
    );
    const statusJson = (await statusRes.json()) as {
      reachable: boolean;
      hasNormalizeModel: boolean;
      hasSystemOneModel: boolean;
    };
    expect(statusJson.reachable).toBe(true);
    expect(statusJson.hasNormalizeModel).toBe(true);
    expect(statusJson.hasSystemOneModel).toBe(true);

    // 2. Measure prompt equivalence via d1-omni:2b (/v1/systemone)
    const prevDraft = createFocusedPhotoStudioDraft();
    const store = new IdeogramCanvasStore({ draft: prevDraft });
    store.removeElementWithTracking('el-2');
    const candDraft = store.studioStore.draft.get();

    const simRes = await handler(
      new Request('http://127.0.0.1:4321/api/ollama/similarity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          previousDraft: prevDraft,
          candidateDraft: candDraft,
          previousImageBase64: 'data:image/png;base64,iVBORw0KGgo=',
        }),
      }),
    );
    expect(simRes.status).toBe(200);
    const simDecision = (await simRes.json()) as {
      keepPlaceholder: boolean;
      sameSceneProbability: number;
      classification: string;
      provider: string;
      model: string;
    };
    expect(simDecision.provider).toBe('ollama-systemone');
    expect(simDecision.model).toBe('d1-omni:2b');
    expect(simDecision.keepPlaceholder).toBe(true);
    expect(simDecision.sameSceneProbability).toBe(0.9412);
    expect(simDecision.classification).toBe('spatial_or_element_edit');

    const sys1Req = capturedRequests.find((r) => r.pathname === '/v1/systemone');
    expect(sys1Req?.body.model).toBe('d1-omni:2b');
    expect(sys1Req?.body.images).toEqual(['iVBORw0KGgo=']);

    // 3. Normalize interrelated prompt via qwen4:latest (/api/chat)
    const normRes = await handler(
      new Request('http://127.0.0.1:4321/api/ollama/normalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draft: candDraft,
          advisories: store.coherencyAdvisories.get(),
          removedElements: store.snapshot.get().ledger.removedElements,
          allowFallback: false,
        }),
      }),
    );
    expect(normRes.status).toBe(200);
    const normPayload = (await normRes.json()) as {
      provider: string;
      model: string;
      validation: { valid: boolean; compactPrompt: string };
      changedFields: readonly { field: string }[];
    };
    expect(normPayload.provider).toBe('ollama-qwen4');
    expect(normPayload.model).toBe('qwen4:latest');
    expect(normPayload.validation.valid).toBe(true);
    expect(normPayload.changedFields.some((diff) => diff.field === 'high_level_description')).toBe(
      true,
    );

    const compiledCaption = JSON.parse(normPayload.validation.compactPrompt) as Record<
      string,
      unknown
    >;
    expect(Object.keys(compiledCaption)).toEqual([...TOP_LEVEL_KEY_ORDER]);
  });
});

function findAstNode(
  node: Parse5Node,
  predicate: (candidate: Parse5Node) => boolean,
): Parse5Node | null {
  if (predicate(node)) return node;
  for (const child of node.childNodes ?? []) {
    const found = findAstNode(child, predicate);
    if (found) return found;
  }
  if (node.content) {
    const found = findAstNode(node.content, predicate);
    if (found) return found;
  }
  return null;
}

describe('En Reve compact studio theme & Undo/Redo workspace history contracts', () => {
  it('resolves the ideogram-studio light/dark paired theme in compact density with zero token diagnostics and emits SSR theme scope', async () => {
    const pair = getIdeogramStudioThemePair();
    expect(pair.name).toBe(IDEOGRAM_STUDIO_THEME_NAME);
    expect(pair.light.density).toBe('compact');
    expect(pair.dark.density).toBe('compact');
    expect(pair.light.diagnostics).toEqual([]);
    expect(pair.dark.diagnostics).toEqual([]);

    const handler = createIdeogramRequestHandler({
      diffusionBear: {
        fetchImpl: async () => new Response('[]', { status: 200 }),
      },
      ollama: {
        fetchImpl: async () => new Response('{"models":[]}', { status: 200 }),
      },
    });
    const response = await handler(new Request('http://127.0.0.1:4321/canvas', { method: 'GET' }));
    const docAst = parse(await response.text()) as unknown as Parse5Node;

    const htmlNode = findAstNode(docAst, (n) => n.tagName === 'html');
    const themeAttr = htmlNode?.attrs?.find((a) => a.name === 'data-en-theme');
    expect(themeAttr?.value).toBe(IDEOGRAM_STUDIO_THEME_NAME);

    const themeStyleNode = findAstNode(
      docAst,
      (n) =>
        n.tagName === 'style' &&
        Boolean(
          n.attrs?.some((a) => a.name === 'id' && a.value === 'en-reve-ideogram-studio-theme'),
        ),
    );
    expect(themeStyleNode).not.toBeNull();

    const inspected = collectTagNamesAndShadowModes(docAst);
    expect(inspected.tags.has('en-splitter')).toBe(true);
    expect(inspected.tags.has('en-drawer')).toBe(true);
    expect(inspected.tags.has('en-accordion')).toBe(true);
  });

  it('tracks multi-step undo/redo across draft and canvas mutations and coalesces pointer drag transactions into one undo step', () => {
    const store = new IdeogramCanvasStore({ draft: createFocusedPhotoStudioDraft() });
    expect(store.snapshot.get().canUndo).toBe(false);
    expect(store.snapshot.get().canRedo).toBe(false);

    // 1. Add a new object box
    const createdId = store.addElementAtBBox('obj', [100, 100, 300, 300], {
      desc: 'Brass gooseneck kettle beside the pour-over setup.',
    });
    expect(store.studioStore.draft.get().caption.elements.length).toBe(4);
    expect(store.snapshot.get().canUndo).toBe(true);

    // 2. Simulate a 5-frame pointer drag wrapped in beginHistoryTransaction / endHistoryTransaction
    store.beginHistoryTransaction('Move bounding box');
    store.updateElementBBoxById(createdId, [110, 120, 310, 320]);
    store.updateElementBBoxById(createdId, [130, 150, 330, 350]);
    store.updateElementBBoxById(createdId, [160, 200, 360, 400]);
    store.updateElementBBoxById(createdId, [200, 260, 400, 460]);
    store.endHistoryTransaction();

    const movedEl = store.studioStore.draft
      .get()
      .caption.elements.find((el) => el.id === createdId);
    expect(movedEl?.yMin).toBe('200');
    expect(movedEl?.xMin).toBe('260');

    // Single undo() reverts the entire 4-step drag back to [100, 100, 300, 300]
    expect(store.undo()).toBe(true);
    expect(store.snapshot.get().canRedo).toBe(true);
    const revertedDragEl = store.studioStore.draft
      .get()
      .caption.elements.find((el) => el.id === createdId);
    expect(revertedDragEl?.yMin).toBe('100');
    expect(revertedDragEl?.xMin).toBe('100');

    // Second undo() removes the added element back to the initial 3 elements
    expect(store.undo()).toBe(true);
    expect(store.studioStore.draft.get().caption.elements.length).toBe(3);
    expect(store.snapshot.get().canUndo).toBe(false);

    // Redo x2 restores both the created element and its final dragged coordinates
    expect(store.redo()).toBe(true);
    expect(store.studioStore.draft.get().caption.elements.length).toBe(4);
    expect(store.redo()).toBe(true);
    const redoneEl = store.studioStore.draft
      .get()
      .caption.elements.find((el) => el.id === createdId);
    expect(redoneEl?.yMin).toBe('200');
    expect(redoneEl?.xMin).toBe('260');
  });

  it('activates stored generations onto the GPU placeholder stage even if wireframe-only mode was previously active', () => {
    const initialDraft = createFocusedPhotoStudioDraft();
    const store = new IdeogramCanvasStore({ draft: initialDraft });
    store.setDeconstructionMode('wireframe-only');
    expect(store.snapshot.get().deconstructionMode).toBe('wireframe-only');

    const validation = store.studioStore.validation.get();
    store.activateStoredGeneration(
      {
        id: 'img_stored_42',
        sourceSurface: 'form',
        createdAt: '2026-12-11T12:00:00.000Z',
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        draftAtSubmission: initialDraft,
        introspection: {
          jobId: 'job_42',
          imageId: 'img_stored_42',
          imageUrl: '/api/images/img_stored_42/file',
          promptDownloadFilename: 'ideogram-img_stored_42.prompt.json',
          model: 'ideogram-4.6-dev-fp8',
          seed: 778899,
          width: 1024,
          height: 1024,
          steps: 12,
          operation: 'generate',
          styleBranch: 'photo',
          stats: validation.stats,
          prettyPrompt: validation.prettyPrompt,
          compactPrompt: validation.compactPrompt,
          caption: validation.caption,
          warnings: [],
          completedAt: '2026-12-11T12:00:00.000Z',
        },
      },
      { restorePrompt: false },
    );

    expect(store.snapshot.get().deconstructionMode).toBe('ghost-deconstruct');
    expect(store.deconstruction.get().placeholderVisible).toBe(true);
    expect(store.deconstruction.get().frame?.imageUrl).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(store.snapshot.get().canUndo).toBe(true);

    // Repeating Place on Canvas when already visible does not push a duplicate no-op undo entry
    store.activateStoredGeneration(
      {
        id: 'img_stored_42',
        sourceSurface: 'form',
        createdAt: '2026-12-11T12:00:00.000Z',
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        draftAtSubmission: initialDraft,
        introspection: {
          jobId: 'job_42',
          imageId: 'img_stored_42',
          imageUrl: '/api/images/img_stored_42/file',
          promptDownloadFilename: 'ideogram-img_stored_42.prompt.json',
          model: 'ideogram-4.6-dev-fp8',
          seed: 778899,
          width: 1024,
          height: 1024,
          steps: 12,
          operation: 'generate',
          styleBranch: 'photo',
          stats: validation.stats,
          prettyPrompt: validation.prettyPrompt,
          compactPrompt: validation.compactPrompt,
          caption: validation.caption,
          warnings: [],
          completedAt: '2026-12-11T12:00:00.000Z',
        },
      },
      { restorePrompt: false },
    );

    // Single undo() reverts Place on Canvas back to no active frame & wireframe-only mode
    expect(store.undo()).toBe(true);
    expect(store.snapshot.get().activeFrameId).toBeNull();
    expect(store.snapshot.get().deconstructionMode).toBe('wireframe-only');
    expect(store.deconstruction.get().placeholderVisible).toBe(false);
    expect(store.snapshot.get().canUndo).toBe(false);

    // redo() places the stored generation right back onto the canvas
    expect(store.redo()).toBe(true);
    expect(store.snapshot.get().activeFrameId).toBe('img_stored_42');
    expect(store.deconstruction.get().placeholderVisible).toBe(true);
  });

  it('decouples right-inspector Design/Render/JSON tabs from active canvas layer selection', () => {
    const store = new IdeogramCanvasStore({ draft: createFocusedPhotoStudioDraft() });
    store.select({ kind: 'element', elementId: 'el-2' });
    expect(store.snapshot.get().selection).toEqual({ kind: 'element', elementId: 'el-2' });
    expect(store.snapshot.get().inspectorTab).toBe('design');

    // Switching to Render ('envelope') or JSON ('json') preserves the selected canvas element
    store.select({ kind: 'envelope' });
    expect(store.snapshot.get().inspectorTab).toBe('envelope');
    expect(store.snapshot.get().selection).toEqual({ kind: 'element', elementId: 'el-2' });

    store.setInspectorTab('json');
    expect(store.snapshot.get().inspectorTab).toBe('json');
    expect(store.snapshot.get().selection).toEqual({ kind: 'element', elementId: 'el-2' });

    // Returning to Design tab immediately inspects el-2 again
    store.setInspectorTab('design');
    expect(store.snapshot.get().inspectorTab).toBe('design');
    expect(store.snapshot.get().selectedElement?.id).toBe('el-2');
  });

  it('syncs Reference Strip role toggles to draft.attachments, applies extracted palettes, and supports Undo/Redo', () => {
    const store = new IdeogramCanvasStore({ draft: createFocusedPhotoStudioDraft() });

    const asset = store.upsertReferenceAsset(
      {
        id: 'ref-editorial-1',
        label: 'editorial-lighting.png',
        fileName: 'editorial-lighting.png',
        imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
        width: 1024,
        height: 1024,
        mimeType: 'image/png',
        sizeBytes: 180_000,
        sourceKind: 'upload',
        extractedPalette: ['#12161F', '#B85D3B', '#E3C178', '#F2ECE1'],
      },
      { makeActivePlate: true, initialRoles: ['style-ref'] },
    );

    expect(asset.id).toBe('ref-editorial-1');
    expect(store.snapshot.get().studio.draft.attachments.styleReferenceImages).toEqual([
      {
        name: 'editorial-lighting.png',
        mimeType: 'image/png',
        sizeBytes: 180_000,
      },
    ]);

    // Style Ref with unapplied palette raises a proactive suggestion
    const styleSug = store.operationSuggestions
      .get()
      .find((s) => s.id === 'op:style-palette:ref-editorial-1');
    expect(styleSug).toBeDefined();

    // Apply extracted palette via suggestion action
    store.applyOperationSuggestionAction(styleSug!.id, styleSug!.actions[0]!);
    expect(store.studioStore.draft.get().caption.colorPalette).toEqual([
      '#12161F',
      '#B85D3B',
      '#E3C178',
      '#F2ECE1',
    ]);

    // Tag as Edit Source & Character Ref -> updates attachments and suggests Edit Image / Remix while in Create
    store.toggleReferenceRole('ref-editorial-1', 'edit-source');
    store.toggleReferenceRole('ref-editorial-1', 'character-ref');
    expect(store.studioStore.draft.get().attachments.referenceImages.length).toBe(1);
    expect(store.studioStore.draft.get().attachments.characterReferenceImages.length).toBe(1);
    expect(
      store.operationSuggestions
        .get()
        .some((s) => s.id === 'op:edit-source-assigned:ref-editorial-1'),
    ).toBe(true);

    // Undo reverts Character Ref and Edit Source cleanly
    expect(store.undo()).toBe(true);
    expect(store.studioStore.draft.get().attachments.characterReferenceImages.length).toBe(0);
    expect(store.undo()).toBe(true);
    expect(store.studioStore.draft.get().attachments.referenceImages.length).toBe(0);
  });

  it('compiles spatial canvas additions, moves, removals, and palette shifts into valid instruction_caption JSON', () => {
    const sourceDraft = createFocusedPhotoStudioDraft();
    const store = new IdeogramCanvasStore({ draft: structuredClone(sourceDraft) });

    store.placeReferenceFrame({
      id: 'frame-source-1',
      label: 'Ceramics Source (1024×1024)',
      imageUrl: '/samples/ceramics-studio-reference.jpg',
      width: 1024,
      height: 1024,
      draftAtCapture: structuredClone(sourceDraft),
      introspection: null,
      isSyntheticDemo: true,
    });

    // 1. Move el-1 to right foreground, remove el-2, and add a new typography headline
    store.applyElementSpatialPreset('el-1', 'right-third');
    store.removeElementWithTracking('el-2');
    store.addElementAtBBox('text', [80, 120, 220, 880], {
      text: 'KILN NOTES',
      desc: 'Crisp uppercase display serif headline centered at top.',
    });

    const delta = store.editDelta.get();
    expect(delta.hasSourceBaseline).toBe(true);
    expect(delta.movedCount).toBe(1);
    expect(delta.removedCount).toBe(1);
    expect(delta.addedCount).toBe(1);
    expect(delta.elementBadges['el-1']).toBe('moved');

    // Proactive suggestion surfaces editing over active plate
    const plateSug = store.operationSuggestions
      .get()
      .find((s) => s.id === 'op:editing-active-plate:frame-source-1');
    expect(plateSug).toBeDefined();

    // Switch to Edit Image & sync spatial edits into instruction_caption
    const syncedCount = store.syncSpatialEditsToInstructionCaption({ switchToEdit: true });
    expect(syncedCount).toBeGreaterThanOrEqual(3);

    const updatedDraft = store.studioStore.draft.get();
    expect(updatedDraft.operation).toBe('edit');
    expect(updatedDraft.attachments.referenceImages.length).toBe(1);
    expect(updatedDraft.instruction.contentChanges.some((c) => c.type === 'object_remove')).toBe(
      true,
    );
    expect(updatedDraft.instruction.contentChanges.some((c) => c.type === 'object_replace')).toBe(
      true,
    );
    expect(updatedDraft.instruction.contentChanges.some((c) => c.type === 'text_replace')).toBe(
      true,
    );
    expect(updatedDraft.instruction.contentPreserved.length).toBeGreaterThan(0);

    // Compiled Edit payload passes strict Ideogram 4.6 Dev schema validation
    const validation = store.studioStore.validation.get();
    expect(validation.valid).toBe(true);
    const parsedJson = JSON.parse(validation.compactPrompt) as Record<string, unknown>;
    expect(Object.keys(parsedJson)).toEqual(['instruction_caption']);
  });

  it('supports startNewGeneration across Blank scaffolds, Start from Image, Reframe suggestions, and A/B frame comparison', () => {
    const store = new IdeogramCanvasStore({ draft: createFocusedPhotoStudioDraft() });

    // 1. Blank empty canvas -> add first box -> composeSceneFromBoxes produces valid prompt
    store.startNewGeneration({
      startMode: 'blank',
      blankScaffold: 'empty',
      aspectPreset: '16:9',
      styleBranch: 'art_style',
      model: 'ideogram-4.6-dev-fp8',
      steps: '18',
      seed: '4040',
    });

    expect(store.studioStore.draft.get().generation.width).toBe('1344');
    expect(store.studioStore.draft.get().generation.height).toBe('768');
    expect(store.studioStore.draft.get().caption.styleBranch).toBe('art_style');
    expect(store.studioStore.draft.get().caption.elements.length).toBe(0);

    store.addElementAtBBox('obj', [180, 240, 840, 760], {
      desc: 'Bold geometric risograph sun emblem in vermilion ink.',
    });
    store.composeSceneFromBoxes();
    expect(store.studioStore.validation.get().valid).toBe(true);

    // 2. Start from Image (intent: edit-source) places plate, sets Edit Image mode, and applies palette
    store.startNewGeneration({
      startMode: 'image',
      blankScaffold: 'single-hero',
      aspectPreset: '1:1',
      styleBranch: 'photo',
      model: 'ideogram-4.6-dev-fp8',
      steps: '14',
      seed: '',
      imageAsset: {
        id: 'start-img-1',
        label: 'portrait-source.jpg',
        fileName: 'portrait-source.jpg',
        imageUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        width: 1024,
        height: 1024,
        mimeType: 'image/jpeg',
        sizeBytes: 210_000,
        sourceKind: 'upload',
        intent: 'edit-source',
        extractedPalette: ['#151312', '#6E4F3A', '#D29B68', '#EFE6DA'],
      },
    });

    expect(store.studioStore.draft.get().operation).toBe('edit');
    expect(store.deconstruction.get().placeholderVisible).toBe(true);
    expect(store.studioStore.draft.get().attachments.referenceImages[0]?.name).toBe(
      'portrait-source.jpg',
    );
    expect(store.studioStore.draft.get().caption.colorPalette[0]).toBe('#151312');

    // Changing aspect ratio relative to active 1024x1024 image raises Reframe suggestion
    store.studioStore.setAspectPreset('16:9');
    const reframeSug = store.operationSuggestions
      .get()
      .find((s) => s.recommendedOperation === 'reframe');
    expect(reframeSug).toBeDefined();
    store.applyOperationSuggestionAction(reframeSug!.id, reframeSug!.actions[0]!);
    expect(store.studioStore.draft.get().operation).toBe('reframe');

    // Register a second completed generation and activate A/B compare wipe against start-img-1
    store.registerPlaceholderFrame(
      {
        id: 'gen-second-2',
        label: 'gen-second-2 (1344×768)',
        imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
        width: 1344,
        height: 768,
        draftAtCapture: structuredClone(store.studioStore.draft.get()),
        introspection: null,
        isSyntheticDemo: false,
      },
      true,
    );
    store.setCompareFrameId('start-img-1');
    expect(store.snapshot.get().compareFrame?.id).toBe('start-img-1');
    // Toggling same frame ID again exits compare cleanly
    store.setCompareFrameId('start-img-1');
    expect(store.snapshot.get().compareFrame).toBeNull();
  });

  it('guards setLeftOpenSections against non-iterable inputs and humanizes opaque hex generation IDs', () => {
    const store = new IdeogramCanvasStore();
    expect(store.snapshot.get().leftOpenSections).toEqual(['grammar', 'elements']);

    // Simulate bubbling boolean from child <en-toggle-button> inside <en-accordion>
    store.setLeftOpenSections(true as unknown as readonly string[]);
    expect(store.snapshot.get().leftOpenSections).toEqual(['grammar', 'elements']);

    store.setLeftOpenSections(['grammar']);
    expect(store.snapshot.get().leftOpenSections).toEqual(['grammar']);

    expect(isOpaqueHashLabel('74888d73d918497693b854e9ada47b58')).toBe(true);
    expect(isOpaqueHashLabel('Ceramics Studio Workbench')).toBe(false);

    const baseDraft = createBlankStructuredDraft();
    const draft = {
      ...baseDraft,
      caption: {
        ...baseDraft.caption,
        highLevelDescription:
          'A family of tiny elephants graze under the shade of a magic mushroom forest.',
      },
    };
    const label = formatHumanGenerationLabel(draft, {
      fallbackLabel: '74888d73d918497693b854e9ada47b58',
      seed: 1797132396,
    });
    expect(label).toContain('Family of tiny elephants');
    expect(label).not.toContain('74888d73');
  });

  it('auto-resolves single and batch Ideogram validation issues, expands Start from Prompt, and builds Magic Items/Text with or without locked bbox', async () => {
    const client = new OllamaClient({
      baseUrl: 'http://127.0.0.1:1',
      fetchImpl: async () => {
        throw new Error('Ollama offline in unit fallback test');
      },
    });

    // 1. Single & Batch Auto-Resolve from partial user draft (narrative only, missing background & elements)
    const blankBase = createBlankStructuredDraft();
    const partial = {
      ...blankBase,
      caption: {
        ...blankBase.caption,
        highLevelDescription:
          'A family of tiny elephants graze under the shade of a magic mushroom forest.',
        background: '',
        elements: [],
      },
    };

    const singleRes = await client.resolveValidationIssues({
      draft: partial,
      issuePaths: ['compositional_deconstruction.elements'],
      allowFallback: true,
    });
    expect(singleRes.resolvedDraft.caption.elements.length).toBeGreaterThanOrEqual(1);
    expect(singleRes.resolvedDraft.caption.elements[0]?.desc.toLowerCase()).toContain('elephants');

    const batchRes = await client.resolveValidationIssues({
      draft: partial,
      allowFallback: true,
    });
    expect(batchRes.validation.valid).toBe(true);
    expect(batchRes.resolvedDraft.caption.background.trim().length).toBeGreaterThan(10);
    expect(batchRes.resolvedDraft.caption.elements.length).toBeGreaterThanOrEqual(1);

    // 2. Start from Prompt expansion produces strict key-ordered valid draft
    const expanded = await client.expandPromptToDraft({
      prompt: 'A cozy coastal lighthouse perched above misty basalt cliffs at dusk',
      aspectPreset: '16:9',
      styleBranch: 'photo',
      steps: '12',
      allowFallback: true,
    });
    expect(expanded.validation.valid).toBe(true);
    expect(expanded.expandedDraft.generation.width).toBe('1344');
    expect(expanded.expandedDraft.caption.elements.length).toBeGreaterThanOrEqual(1);

    // 3. Magic Item / Text: 1-click derives unoccupied bbox; dragged bbox preserves exact coordinates
    const magicOneClick = await client.generateMagicElement({
      draft: expanded.expandedDraft,
      kind: 'text',
      idea: 'NORTH POINT',
      allowFallback: true,
    });
    expect(magicOneClick.element.type).toBe('text');
    expect(magicOneClick.element.text).toBe('NORTH POINT');
    expect(magicOneClick.element.bbox.length).toBe(4);

    const draggedBox: [number, number, number, number] = [320, 140, 760, 480];
    const magicDragged = await client.generateMagicElement({
      draft: expanded.expandedDraft,
      kind: 'obj',
      idea: 'weathered brass lantern',
      bbox: draggedBox,
      allowFallback: true,
    });
    expect(magicDragged.element.bbox).toEqual(draggedBox);
    expect(magicDragged.element.desc.toLowerCase()).toContain('brass lantern');
  });

  it('tracks compiled envelopes, debug state dump + trace, bbox tag visibility, proactive proposals, and typography sync without leaking extra JSON keys', async () => {
    const store = new IdeogramCanvasStore();

    // 1. BBox tag visibility toggles and persists via UI preferences
    expect(store.snapshot.get().showBBoxTags).toBe(true);
    store.toggleBBoxTags();
    expect(store.snapshot.get().showBBoxTags).toBe(false);
    expect(store.getUiPreferences().showBBoxTags).toBe(false);
    store.hydrateUiPreferences({ ...store.getUiPreferences(), showBBoxTags: true });
    expect(store.snapshot.get().showBBoxTags).toBe(true);

    // 2. Compiled envelope & diagnostic trace surface inside buildDebugStateDump()
    store.studioStore.setOperation('edit');
    store.studioStore.setAttachmentFiles('referenceImages', [
      { name: 'ref.png', mimeType: 'image/png', sizeBytes: 64 },
    ]);
    const validation = store.studioStore.validation.get();
    store.studioStore.recordCompiledEnvelope({
      compiledAt: '2026-12-13T22:00:00.000Z',
      httpStatus: 200,
      durationMs: 14,
      operation: 'edit',
      model: 'ideogram-4.6-dev-fp8',
      width: 1024,
      height: 1024,
      steps: 12,
      attachments: store.studioStore.draft.get().attachments,
      stats: validation.stats,
      warnings: validation.warnings,
      prettyPrompt: validation.prettyPrompt,
      compactPrompt: validation.compactPrompt,
      caption: validation.caption,
      hasSyntheticAttachments: true,
    });
    store.recordDiagnosticTrace({
      kind: 'generate',
      method: 'POST',
      endpoint: '/api/generate',
      httpStatus: 200,
      durationMs: 14,
      summary: 'Compiled edit API envelope',
    });

    const dump = store.buildDebugStateDump({ gpuBackend: 'WebGPU' }) as {
      workflow: { operation: string; localDiffusionBearSupport: string };
      attachments: { syntheticPlaceholderWarning: string | null };
      lastCompiledEnvelope: { operation: string; httpStatus: number } | null;
      recentTrace: readonly { endpoint: string }[];
    };
    expect(dump.workflow.operation).toBe('edit');
    expect(dump.workflow.localDiffusionBearSupport).toBe('caption-compile-only');
    expect(dump.attachments.syntheticPlaceholderWarning).toContain('64-byte');
    expect(dump.lastCompiledEnvelope?.operation).toBe('edit');
    expect(dump.recentTrace[0]?.endpoint).toBe('/api/generate');

    // 3. Proactive normalization proposal accepts cleanly & dismisses cleanly
    store.studioStore.setOperation('generate');
    const firstEl = store.studioStore.draft.get().caption.elements[0];
    expect(firstEl).toBeDefined();
    if (firstEl) {
      store.removeElementWithTracking(firstEl.id);
    }
    const sig = store.computeCoherencySignature();
    const cleanedDraft = structuredClone(store.studioStore.draft.get());
    const proposalDraft = {
      ...cleanedDraft,
      caption: {
        ...cleanedDraft.caption,
        highLevelDescription: 'Updated coherent scene without removed hero.',
      },
    };
    store.setPendingNormalizationProposal({
      id: 'prop-test-1',
      sourceSignature: sig,
      triggerReason: 'coherency',
      createdAt: '2026-12-13T22:01:00.000Z',
      result: {
        normalizedDraft: proposalDraft,
        validation: store.studioStore.validation.get(),
        changedFields: [
          {
            field: 'high_level_description',
            before: cleanedDraft.caption.highLevelDescription,
            after: 'Updated coherent scene without removed hero.',
          },
        ],
        summaryOfChanges: ['Removed lingering mention of deleted element.'],
        provider: 'ollama-qwen4',
        model: 'qwen4:latest',
      },
    });
    expect(store.snapshot.get().normalization.pendingProposal).not.toBeNull();
    expect(store.acceptPendingNormalizationProposal()).toBe(true);
    expect(store.studioStore.draft.get().caption.highLevelDescription).toBe(
      'Updated coherent scene without removed hero.',
    );
    expect(store.snapshot.get().normalization.pendingProposal).toBeNull();

    // 4. Typography customization scales bbox proportionally, syncs via Ollama/fallback, and emits zero extra JSON caption keys
    const textId = store.addElementAtBBox('text', [120, 200, 240, 800], {
      text: 'OPEN LATE',
      desc: 'Simple header text.',
      colorPalette: ['#22C55E'],
    });
    const prevEl = store.studioStore.draft.get().caption.elements.find((e) => e.id === textId);
    expect(prevEl).toBeDefined();
    const prevHeight = Number(prevEl?.yMax) - Number(prevEl?.yMin);

    const updatedTypo = store.updateElementTypography(textId, {
      fontFamily: 'serif-editorial',
      fontSize: 112,
      italic: true,
      align: 'left',
      treatment: 'neon-glow',
    });
    expect(updatedTypo?.fontFamily).toBe('serif-editorial');
    expect(updatedTypo?.italic).toBe(true);
    if (!updatedTypo) throw new Error('Expected updatedTypo');

    const afterEl = store.studioStore.draft.get().caption.elements.find((e) => e.id === textId);
    const nextHeight = Number(afterEl?.yMax) - Number(afterEl?.yMin);
    expect(nextHeight).toBeGreaterThan(prevHeight);

    const offlineOllama = new OllamaClient({
      baseUrl: 'http://127.0.0.1:1',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const synced = await offlineOllama.syncTypographyToPrompt({
      draft: store.studioStore.draft.get(),
      elementId: textId,
      text: 'OPEN LATE',
      existingDesc: afterEl?.desc ?? '',
      typography: updatedTypo,
      bbox: [
        Number(afterEl?.yMin),
        Number(afterEl?.xMin),
        Number(afterEl?.yMax),
        Number(afterEl?.xMax),
      ],
      colorHex: '#22C55E',
      allowFallback: true,
    });
    expect(synced.desc.toLowerCase()).toContain('editorial serif');
    expect(synced.desc.toLowerCase()).toContain('italicized');
    expect(synced.desc.toLowerCase()).toContain('left-aligned');

    store.applyTypographyPromptSync(textId, synced.desc, {
      provider: synced.provider,
      model: synced.model,
      summary: synced.summary,
    });
    const compiledCaption = JSON.parse(store.studioStore.validation.get().compactPrompt) as {
      compositional_deconstruction: { elements: Array<Record<string, unknown>> };
    };
    const textJsonEl = compiledCaption.compositional_deconstruction.elements.find(
      (e) => e.type === 'text',
    );
    expect(textJsonEl).toBeDefined();
    expect(Object.keys(textJsonEl ?? {})).toEqual([
      'type',
      'bbox',
      'text',
      'desc',
      'color_palette',
    ]);
    expect(textJsonEl?.typography).toBeUndefined();
  });
});
