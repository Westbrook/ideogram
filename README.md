# Ideogram 4.6 Dev Prompt & Generation Studio

A multi-surface web server and authoring suite for building, validating, and executing **Ideogram 4.6 Dev** structured JSON image prompts against local **DiffusionBear** HTTP APIs (`http://127.0.0.1:8001`), with **Ollama** integration (`http://127.0.0.1:11434`) for interrelated prompt normalization & artboard remixing (`qwen4:latest`) and System 1 placeholder equivalence & semantic artboard search (`d1-omni:2b`).

## Four Connected Studio Surfaces

All three authoring surfaces submit canonical `multipart/form-data` payloads to `POST /api/generate`, share IndexedDB persistence (`saved_prompts`, `generations`, `asset_palette`, `multi_canvases`), and feed into the standalone Generations Gallery:

- **`GET /` — Form Studio (`<ideogram-studio-app>`):** Full-document structured form builder, Direct Raw JSON editing & re-hydration, Typography controls, AI prompt expansion & Magic element insertion, Coherency advisories, live JSON introspection rail, and shared IndexedDB **Saved Prompts** & **Generations Archive** drawers.
- **`GET /canvas` — WebGPU Canvas Design Studio (`<ideogram-canvas-app>`):** Single-window (`100dvh`, zero outer document scroll, internal panel scrolling across desktop, tablet, and mobile) professional canvas design application featuring:
  - **En Reve Compact Design-Tool Theme (`ideogram-studio`):** Token-compiled light/dark paired theme (`density: 'compact'`, `13px`/`12px` UI/input/tabular data typography, tight `5px`/`4px` concentric studio radii, neutral achromatic pasteboard/panel/recessed-input surfaces, Cobalt `#2563eb`/`#1d4ed8` action hierarchy) built via `@en-reve/tokens` (`resolveTheme`, `createThemePair`, `emitThemePairCSS`) with live `Auto / Dark / Light` appearance switching and zero token diagnostics.
  - **Pure Layers Panel & Parallel Semantic Icon Rail:** Separates compositional hierarchy on the left (**Layers**: `Scene & Camera`, `Style & Palette`, `Background`, and `Elements #1..#N`) from inspector view switching on the right, using identical 24×24 stroke-aligned semantic icons in both the expanded Layers panel and the collapsed `44px` **Icon Rail** (with slotted `<en-tooltip>` labels and `<en-toolbar>` roving focus).
  - **Upfront `+ New` Generation (`Start from Prompt`, `Blank Canvas`, `Layout Preset`, `Start from Image`):** Surfaces render and visual foundations (`Frame Aspect`, `Visual Style: Photograph vs. Art & Design`, `Workflow Mode`, `Sampling Steps`, `Seed Lock`, and `Image Weight`) immediately before authoring, including AI **Start from Prompt** expansion (`qwen4:latest`), spatial scaffolds, and **Start from Image** (`Edit Source`, `Remix`, `Style & Palette`, or `Canvas Plate`).
  - **AI Magic Item / Text (`Magic` tool, shortcut `M`):** Add new `obj` or `text` elements with 1-click **Auto-Place Now** (LLM derives size, position, description, verbatim text, and `#RRGGBB` palette) or drag directly on the canvas to lock size and location while automatically triggering LLM prompt generation.
  - **Actionable Validation & AI Auto-Resolve (`<ideogram-validation-panel>`):** Every blocking Ideogram 4.6 Dev / DiffusionBear validation issue deep-links straight to its focusable control across panels and disclosures, paired with individual **Auto Resolve** buttons and a single **Auto Resolve Batch** action (when multiple issues exist) that expands your existing prompt via `qwen4:latest`.
  - **Shared Image Color Palette Extractor (`<ideogram-palette-extractor>`):** Unified upload/drop or studio-image swatch extractor available in both Form Studio (`Style & Global Palette`) and Canvas Studio (`Style & Palette` & Reference Strip), with interactive swatch cherry-picking and 1-click Replace / Append / Element apply.
  - **Collapsible & Resizable Reference & Generations Strip (`<ideogram-reference-strip>`):** Starts collapsed on clean canvases to reduce clutter, expands with human-readable titles and a draggable `<en-splitter>` height sash, separates horizontal filmstrip scrolling from vertical-scrolling non-wrapping role/tool rows (**Canvas Plate**, **Edit Source**, **Style Ref**, **Character Ref**, **Apply Palette**, **Compare A|B**, **Lock Seed**), and supports spatial-to-`instruction_caption` syncing.
  - **Adaptive Workflow Mode Switcher & Proactive Suggestions:** Surfaces the active workflow (`Mode: Create | Edit Image | Remix | Reframe | Upscale | Describe`) directly in the top bar and raises non-intrusive contextual suggestions when canvas edits over a plate, reference role changes, or frame resizes suggest switching operations.
  - **Resizable Multi-Orientation Workspace & Tabbed JIT Inspector (`<ideogram-jit-inspector>`):** Drag or keyboard-adjust standalone `<en-splitter>` sashes to resize the left Layers panel horizontally or dock and resize the right Inspector in **both horizontal (`Right`) and vertical (`Bottom`) orientations**, including state-driven Scene helpers, quick spatial placement presets (`Center Hero`, `Left Third`, `Right Third`, `Top Banner`, `Foreground`), and `@en-reve/elements` controls throughout (`<en-dialog>`, `<en-toolbar>`, `<en-toggle-button>`, `<en-slider>`, `<en-number-field>`, `<en-segmented-control>`, `<en-link>`, `<en-drawer>`).
  - **Domain-Grouped Anchored Canvas Subbar & Toggled Debug Telemetry:** Separates pointer/pan navigation (`Select`, `Pan`), region creation (`+ Obj`, `+ Text`, `Magic`), color/context actions (`Eyedropper`, `Actions ▾`), placeholder preview modes (`Preview`, `Split`, `Original`, `Boxes`), and zoom controls; raw GPU, coordinate, token-budget, and System 1 telemetry stays hidden by default behind an explicit **Debug** toggle (`Alt+D`).
  - **Do / Undo History & Shared IndexedDB Persistence:** 60-step **Undo / Redo** stack (`⌘Z` / `⇧⌘Z` / `Ctrl+Y`) covering prompt edits, coalesced pointer drags, reference role assignments, **Place on Canvas**, and **Restore All**, backed by local **IndexedDB Saved JSON Prompts** (`localStorage` fallback) and a **Shared Generations Archive** persisted across all surfaces.
  - **WebGPU Image-Deconstruction Stage (`<ideogram-webgpu-canvas>`):** Hardware-accelerated WGSL shader pipeline (verified asynchronously via `getCompilationInfo()` and `createRenderPipelineAsync()` with automatic Canvas 2D fallback) rendering generated images directly onto the GPU stage alongside interactive `[y_min, x_min, y_max, x_max]` bounding boxes (`0..1000`) with live **Edit Delta Badges** (`+ Added`, `Moved`, `Edited`, `Tinted`), boundary-inpainted origin cavities, feathered ghost cutout sprites with motion-vector tethers, live `#RRGGBB` color-grade tinting, shallow-DOF bokeh focus previews, and interactive A|B generation comparison.
  - **Point-of-Interaction Context Menus (`<en-context-menu>`):** Right-click or keyboard context activation (`ContextMenu` / `Shift+F10`) surfaces commands tailored to the exact canvas target and `[y, x]` coordinates (creating object/typography boxes at cursor coordinates, sampling pixel/region palettes, cycling overlapping boxes, promoting hero priority, adding bokeh cues, or deleting with coherency checks).
  - **Interrelated Prompt Coherency & `qwen4:latest` Normalization (`<ideogram-coherency-panel>`):** Tracks cross-field dependencies across the Ideogram 4.6 Dev JSON grammar (removed elements still referenced in `high_level_description` or `background`, moved `bbox` coordinates contradicting spatial direction words, verbatim `text` mismatches, single-ownership prop duplicates, style-branch vs. camera-narrative conflicts, boxed background bokeh overrides, boxed spanning surfaces, and palette/lighting drift) and offers one-click normalization via Ollama `qwen4:latest` with undo support.
  - **System 1 Placeholder Equivalence (`d1-omni:2b` via `/v1/systemone`):** Automatically retains previous generations as active visual placeholders while making incremental layout, element, or style refinements, and detaches stale placeholders when `d1-omni:2b` detects a wholesale scene change.
- **`GET /boards` — Multi-Document Canvas Studio (`<ideogram-boards-app>`):** Infinite pan/zoom multi-artboard prompt board built for managing multiple Ideogram 4.6 Dev prompts side-by-side:
  - **Multi-Artboard Pasteboard (`<ideogram-board-canvas>`):** Add artboards from **Blank**, **From Artboard**, **From Prompt** (with optional AI expansion), **From Image** (with automatic dominant-color extraction), or **Starter Preset**; duplicate, rename, remove, drag, marquee multi-select, and edit spatial bounding boxes directly inside artboards with point-of-interaction context menus, icon Undo/Redo, normalized `<ideogram-zoom-controls>` (including **Fit All**), and aligned `44px` studio panel headers.
  - **Artboard Multi-Select & Batch Workflows:** Batch generate all selected artboards sequentially with live per-artboard progress and active-LLM confirmation guard, align (`Left`, `Center H`, `Right`, `Top`, `Middle V`, `Bottom`) & distribute (`Row`, `Column`, `Tidy Grid`), and copy/paste artboards in batch (`⌘C` / `⌘V`).
  - **AI Layout Remix (`POST /api/ollama/remix-artboard`):** Takes one or multiple selected artboards and uses `qwen4:latest` (with deterministic fallback) to preserve all subjects, verbatim text, and style while moving/resizing bounding boxes and normalizing spatial phrasing into a new artboard.
  - **Shared Asset Palette (`<ideogram-asset-palette>`):** Manages current live and saved IndexedDB reusable elements (`obj`/`text`), color palettes (`<ideogram-color-strip>` with hover hex tooltips and click-to-copy), style presets, and backgrounds—with **Highlight Usage** spotlighting across artboards and elements.
  - **System 1 Semantic Search (`POST /api/ollama/search-artboards`):** Powered by Ollama `/v1/systemone` (`d1-omni:2b` with local fallback) to highlight matching artboards with relevance badges, filter to matches only, and select all matches in one click (`Select N Matches`).
  - **Multi-Canvas Management & Copy to New Canvas:** Create, switch, rename, and delete named canvases in IndexedDB, and copy selected artboards directly onto a new canvas and/or copy elements & palettes directly into the new canvas's Shared Palette.
- **`GET /canvas-pro` — Canvas Pro (`<ideogram-canvas-pro-app>`):** Full-bleed, artwork-first single-image studio that abstracts Ideogram 4.6 Dev API structure into five composable creative primitives (**Concept**, **Ideas**, **Look**, **Backdrop**, **Palette**) with zero permanent sidebars, quiet-at-rest regions, **Draw-to-Place**, **Proximity Region HUD** (inline edit, non-destructive **Mute**, 9-zone snap, save to `/elements`), instant `/` **JIT Idea Shelf**, floating translucent **Composer Dock**, corner `vN ▾` take badge with `\` `clip-path` A/B peel, and a quiet `⋯` overflow escape hatch to `/canvas`, `/boards`, or `/`.
- **`GET /boards-pro` — Boards Pro (`<ideogram-boards-pro-app>`):** Minimalist infinite tabletop sharing `MultiBoardCanvasDocument` storage and `/elements` provenance with `/boards`, built around the **Make → Remix → Compare → Learn** loop: **Variation Matrix** sweeps, **Cross-Pollinate** multi-frame remixing, **Lift & Stamp Look** eyedropper, in-place **Compare Loupe** (`C`) with curtain wipe and delta-only Recipe Diffs, `★` Winner curation, and topbar **Board Insights** with 1-click Harvest to `/elements`.
- **`GET /elements` (alias `GET /generations`) — Standalone Elements & Generations Hub (`<ideogram-generations-app>`):** Unified 6-tab archive switching between **Generations**, **Boards**, **Prompt Elements**, **Colors**, **Styles**, and **Backgrounds** across Form Studio (`/`), Canvas Studio (`/canvas`, `/canvas-pro`), and Multi-Canvas Studio (`/boards`, `/boards-pro`), with live cross-tab sync, interactive `<ideogram-color-strip>` swatches, and a unified `<en-drawer>` provenance & reverse-provenance inspector linking every asset back to every canvas, artboard, and generation where it is used.
  - **Boards tab:** One card per artboard with an `<en-carousel>` of that board's generations (newest first), its prompt description, canvas, size, style, element/text counts, generation count, last update, tags, palette, and remix lineage.
  - **Backlinks:** Whenever a listing's provenance points at another listing (generation ⇄ board ⇄ prompt element/color/style/background, board ⇄ remixes), it renders an in-page link that switches tabs, scrolls to and highlights the target, and updates the URL (`/elements?tab=<tab>&focus=<kind>:<id>`, boards use `board:<canvasId>~<artboardId>`) so browser Back/Forward move between them. Deep links with `?tab=` and `?focus=` work on first load.
  - **Equal row heights:** Cards sharing a grid row stretch to the same height; the free space sits below the description when there is one, otherwise below the title row, so palettes and actions stay bottom-aligned.
  - **Open in…:** Every generation can open in Form Studio, Canvas Studio, or a new board (plus a deep link to its original board for board-made generations). Form/Canvas generations continue the same prompt wherever they open. Board-made generations opened in Form or Canvas ask whether to **continue on the board** (edits and new renders sync back to the originating artboard, shown by a sticky board-link banner with Detach) or **start a new prompt**. A generation can live on only one board, so opening a board-made (or already-boarded) generation in a new board starts a new, unlinked prompt on the canvas you pick (or a new canvas).

## Capabilities

- **Sequential Ideogram 4.6 Dev JSON Grammar Enforcement:** Compiles and validates strict sequential key ordering at every level (`high_level_description` → `style_description` → `compositional_deconstruction`), enforces mutual exclusion between the **Photograph** (`photo` → `medium`) and **Art & Design** (`medium` → `art_style`) branches, validates `[y_min, x_min, y_max, x_max]` (`0..1000`, vertical `y` first) bounding boxes and 6-digit `#RRGGBB` hex palettes, keeps `magic_prompt: false`, and keeps generation parameters strictly outside the JSON caption.
- **Form-First Transport (`multipart/form-data` & `application/x-www-form-urlencoded`):** Every authoring surface (`/`, `/canvas`, `/boards`) serializes through `src/form/ideogram-form-codec.ts`, accommodating binary file controls (`reference_images`, `mask`, `style_reference_images`, `character_reference_images`), `instruction_caption` reference-editing workflows, and extended Ideogram API parameters (`operation`, `rendering_speed`, `style_type`, `num_images`, `negative_prompt`, `image_weight`).
- **Live Encoder Budget & Mandatory Introspection Package:** Reactive `Signal.Computed` derivations continuously report compact serialized character counts (`≤ 6,200` recommended ceiling) and estimated token counts (`2,048` hard encoder cap), while every completed generation returns the rendered image, downloadable `.png` and `.prompt.json` sidecars, generation metadata (`model`, `image_id`, `seed` with one-click **Lock Seed**, dimensions, `steps`), and the complete pretty-printed JSON prompt.
- **Shared Studio Primitives & Lit SSR + Declarative Shadow DOM + `en-reve`:** Built with reusable Lit web components (`<ideogram-surface-nav>`, `<ideogram-zoom-controls>`, `<ideogram-color-strip>`), explicit `@en-reve/elements/define/*.js` registrations, `@en-reve/tokens/default.css`, `@en-reve/ssr` server rendering, and `@lit-labs/ssr-client` hydration across `/`, `/canvas`, `/boards`, and `/elements` (`/generations`).
- **Netlify-First Hosting & Local Standalone Execution:** Standard Web `Request` → `Response` handlers power Netlify Functions v2 (`netlify/functions/ssr.mts` and `netlify/functions/api.mts`), Vite local development (`npm run dev`), and the standalone Node HTTP server (`npm start`).

## Quick Start

1. Copy `.env.example` to `.env` if you need non-default DiffusionBear or Ollama URLs, API keys, or a local sidecar output folder:

   ```bash
   cp .env.example .env
   ```

2. *(Optional)* Pull the Ollama models used by `/canvas` and `/boards` for prompt normalization, artboard remixing, and System 1 equivalence/search:

   ```bash
   ollama pull qwen4:latest
   ollama pull d1-omni:2b
   ```

   *(When Ollama is offline locally, `/canvas` and `/boards` fall back gracefully to deterministic local coherency sync, layout remixing, and semantic/structural scoring.)*

3. Install dependencies, build client and SSR bundles, and start the server:

   ```bash
   npm install
   npm run build
   npm start
   ```

   Open `http://127.0.0.1:4321/` (**Form Studio**), `http://127.0.0.1:4321/canvas` (**Canvas Design Studio**), `http://127.0.0.1:4321/boards` (**Multi-Canvas Studio**), and `http://127.0.0.1:4321/generations` (**Generations Gallery**).

   For interactive Vite development with live SSR and `/api/*` handling:

   ```bash
   npm run dev
   ```

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `LOCAL_IMAGE_BACKEND` | `comfyui` | Active local execution engine: `comfyui` (default, ComfyUI ≥ 0.48.0 with `ideogram-ai/Ideogram-4.6-dev-Comfy`) or `diffusionbear` (temporary fallback). |
| `COMFYUI_BASE_URL` | `http://127.0.0.1:8188` | Base URL for local or tunneled ComfyUI HTTP API. |
| `COMFYUI_API_KEY` | *(empty)* | Optional Bearer token for authenticated ComfyUI tunnels. |
| `COMFYUI_DIFFUSION_MODEL` | `ideogram_4.6_int8_convrot.safetensors` | Ideogram 4.6 Dev diffusion checkpoint (`int8_convrot` or `bf16`). |
| `COMFYUI_TEXT_ENCODER` | `qwen3vl_8b_int8_convrot.safetensors` | Qwen3-VL-8B text encoder checkpoint paired with `ideogram4` CLIP type. |
| `COMFYUI_VAE` | `flux2-vae.safetensors` | FLUX.2 VAE checkpoint required by `VAEDecode` and `ReferenceMultiLatent`. |
| `COMFYUI_MAGIC_PROMPT_LORA` | `qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors` | Official Magic Prompt LoRA for vision-aware `Ideogram46MagicPrompt` rewriting. |
| `COMFYUI_MAGIC_PROMPT_TIMEOUT_MS` | `300000` | Polling timeout (ms) for ComfyUI `Ideogram46MagicPrompt` execution (default 5 min for cold model loads). |
| `COMFYUI_BIREFNET_NODE` | *(empty)* | Optional ComfyUI node class override for BiRefNet background removal (auto-probes core `LoadBackgroundRemovalModel` + `RemoveBackground`, then `RMBG`, then `LayerMask: BiRefNetUltraV2`). |
| `COMFYUI_BIREFNET_MODEL` | `birefnet.safetensors` | Optional BiRefNet weights override matched inside `/object_info` model combos (`models/background_removal`). |
| `DIFFUSIONBEAR_BASE_URL` | `http://127.0.0.1:8001` | Temporary legacy DiffusionBear fallback URL (only used when `LOCAL_IMAGE_BACKEND=diffusionbear`). |
| `DIFFUSIONBEAR_API_KEY` | *(empty)* | Optional Bearer token for legacy DiffusionBear fallback. |
| `DIFFUSIONBEAR_DEFAULT_MODEL` | `ideogram-4.6-dev-fp8` | Default model ID for legacy DiffusionBear fallback. |
| `IDEOGRAM_OUTPUT_DIR` | *(empty)* | Optional writable local directory where `.png`, `.prompt.json`, and `.meta.json` sidecars are saved. |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Base URL for local or tunneled Ollama HTTP APIs. |
| `OLLAMA_NORMALIZE_MODEL` | `qwen4:latest` | Ollama `/api/chat` model used for prompt normalization, Auto-Resolve, Start from Prompt, Magic Items/Text, and Multi-Artboard Remixing. |
| `OLLAMA_SYSTEM_ONE_MODEL` | `d1-omni:2b` | Ollama `/v1/systemone` decision model used for prompt-placeholder equivalence and semantic artboard search. |
| `OLLAMA_API_KEY` | *(empty)* | Optional Bearer token for authenticated or cloud Ollama endpoints. |
| `OLLAMA_VISION_MODELS` | `qwen4:latest,qwen3.8:27b,inkling-2-mini` | Comma-separated Ollama vision model tags probed by `GET /api/vision/status`. |
| `IDEOGRAM_EVALS_FIXTURES_DIR` | `evals-fixtures` | Local directory containing Git-tracked `manifests/*.json` and gitignored `images/*` for `/evals` `harvest-extraction` runs. |
| `IDEOGRAM_API_KEY` | *(empty)* | Optional Ideogram API key enabling server-side execution of cloud-only operations (`reframe`, `upscale`, `describe`). |
| `IDEOGRAM_API_BASE_URL` | `https://api.ideogram.ai` | Base URL for the hosted Ideogram API. |
| `PORT` | `4321` | Listening port for `npm start`. |

## HTTP & Form Endpoints

- `GET /` — Server-rendered Form Studio HTML document with Declarative Shadow DOM and `@en-reve/tokens/default.css`.
- `GET /canvas` — Server-rendered single-window WebGPU Canvas Design Studio HTML document.
- `GET /boards` — Server-rendered single-window Multi-Document Canvas Studio HTML document.
- `GET /canvas-pro` — Server-rendered minimalist Canvas Pro studio with Refine (Snapback) mode.
- `GET /boards-pro` — Server-rendered minimalist Boards Pro tabletop.
- `GET /elements` (alias `GET /generations`) — Server-rendered Elements & Generations Hub.
- `GET /evals` — Standalone Prompt & Abstraction Evaluation Workbench (`pass@k` / `pass^k`, Winner/Loser `<en-chart>` analytics, `generation` and `harvest-extraction` tracks, `evals-results/` persistence with Git LFS PNG tracking, intentionally unlinked from studio nav while linking outbound to all 6 studio pages).
- `GET /api/models` — Discovers ComfyUI 0.48+ nodes (`Ideogram4Scheduler`, `ReferenceMultiLatent`, `Ideogram46Snapback`, `Ideogram46MagicPrompt`) and installed Ideogram 4.6 weights (or legacy DiffusionBear models when configured).
- `POST /api/comfy/magic-prompt` — Runs ComfyUI's vision-aware `Ideogram46MagicPrompt` LoRA node standalone (with optional `reference_images`) to draft structured JSON or `instruction_caption` prompts.
- `GET /api/vision/status` — Probes installed Ollama vision models (`OLLAMA_VISION_MODELS`), `d1-omni:2b`, ComfyUI `Ideogram46MagicPrompt`, and local async queue availability.
- `GET /api/vision/queue` — ComfyUI-style queue snapshot combining Ollama `GET /api/ps` VRAM residency, ComfyUI `GET /queue` counts, and active/pending/`completedBuffer` vision jobs.
- `POST /api/vision/jobs` — Enqueues a `multipart/form-data` extraction, batch comparison, or confirmation job (`202 Accepted` async default, or `?wait=true` sync; `16 MB` `/api/vision/*` body cap returning HTTP `413`; HTTP `501` when `enableAsyncVisionQueue` is `false` on serverless hosts).
- `GET /api/vision/jobs/:jobId` & `DELETE /api/vision/jobs/:jobId` — Inspects live job progress/results or cancels a pending/active job (targeted ComfyUI interrupt when running).
- `POST /api/vision/jobs/ack` — Removes acknowledged terminal job entries from `completedBuffer` after persistence.
- `GET /api/evals/harvest-fixtures` & `GET /api/evals/harvest-fixtures/:fixtureId/file` — Lists Git-tracked `evals-fixtures/manifests/*.json` entries with disk availability flags and serves gitignored `evals-fixtures/images/*` files after `realpath`, magic-byte, and `SHA-256` verification (`X-Content-Type-Options: nosniff`).
- `GET /api/evals/runs` & `POST /api/evals/runs` — Reads and writes structured evaluation runs & trial PNGs to `evals-results/`.
- `GET /api/evals/queue`, `GET /api/evals/events`, `POST /api/evals/inputs/check`, `PUT /api/evals/inputs/:sha256`, & `POST|DELETE|PATCH /api/evals/jobs` — Local-Node durable `/evals` FIFO job orchestrator with 3-phase `SHA-256` PNG8 input staging (`evals-fixtures/.eval-runtime/`, gitignored), `EventSource` SSE live progress streaming with replay, pause/resume/cancel controls, crash-loop quarantine, and startup restart recovery. Hosted Netlify deployments set `enableLocalEvalQueue: false` and serve `/evals` in read-only preview mode (HTTP `501` on mutating queue/input routes).
- `POST /api/evals/baselines/:suiteId` — Pins a suite's `pass^k` and composite baseline to `evals-results/baselines/<suiteId>.baseline.json`.
- `POST /api/evals/audit` — Pure-TypeScript PNG decoder & spatial/palette/Snapback outside-bbox PSNR pixel auditor.
- `POST /api/harvest/derive-reference` — Shared stateless `ReferenceMultiLatent` derivation endpoint (`raw-bbox`, BiRefNet `cutout` alpha-composited on `#808080`, `rerender-edit`, two-stage `rerender-qwen4-ref`) backed by gitignored `evals-fixtures/.derived-cache/` (`512 MB` LRU).
- `GET /api/evals/reference-manifest`, `POST /api/evals/reference-probe`, `POST /api/evals/vram-handoff`, `POST /api/evals/runs/:runId/artifacts`, `GET /api/evals/runs/:runId/files/:fileName`, & `GET /api/evals/derived-cache/:cacheKey/:fileName` — Phase 4A `reference-fidelity-v1` 5-wave shootout routes (`realpath`-contained, `CORP: same-origin`, incremental PNG persistence).
- `GET /api/evals/multi-reference-manifest` & `POST /api/evals/multi-reference-probe` — Phase 4B `reference-multi-fidelity-v1` combined 2-reference shootout routes (`same-subject` and `cross-subject`, unified single-call 3-image `d1-omni:2b` judge).
- `GET /api/evals/clustering-manifest` — Phase 4B Suite 14 (`harvest-clustering-v1`) multi-set ontology clustering manifest endpoint (realpath-contained, derives ground-truth clusters directly from `sourceManifest`, reports disk availability & validation issues).
- `GET /api/ollama/status`, `POST /api/ollama/*` — Ollama `qwen4:latest` & `d1-omni:2b` endpoints.
- `POST /api/validate` — Validates structured JSON captions against Ideogram 4.6 Dev's sequential JSON grammar and 2,048-token budget.
- `POST /api/generate` — Executes `generate` (T2I), `edit` (Multi-Ref + `Ideogram46Snapback` + optional BBox mask), and `remix` (Multi-Ref Compose) locally on ComfyUI 0.48+.
- `GET /api/jobs/:jobId` — Polls ComfyUI `/history` & `/queue` (or legacy DiffusionBear) job status.
- `GET /api/images/:imageId/file` — Streams generated PNG bytes from ComfyUI `/view`, DiffusionBear, or the Ideogram API proxy cache.

### Example CLI Form Submission

```bash
curl -X POST http://127.0.0.1:4321/api/generate \
  -H "Accept: application/json" \
  -F "operation=generate" \
  -F "model=ideogram-4.6-dev-fp8" \
  -F "width=1024" \
  -F "height=1024" \
  -F "steps=12" \
  -F "high_level_description=Three-quarter angle 35mm photograph of a stoneware pour-over carafe on an oak workbench." \
  -F "style_branch=photo" \
  -F "style_aesthetics=Tactile craft realism, subtle 35mm film grain" \
  -F "style_lighting=Directional morning window light from camera-left, no flat studio fill" \
  -F "style_photo=35mm color negative film, 50mm f/1.8 lens" \
  -F "style_medium=photograph" \
  -F "style_color_palette[0]=#1B1613" \
  -F "style_color_palette[1]=#D9C7B2" \
  -F "background=Quiet studio interior with limewashed wall and oak workbench, no cluttered text signs or stickers." \
  -F "elements[0].type=obj" \
  -F "elements[0].bbox=290,210,840,535" \
  -F "elements[0].desc=Wheel-thrown speckled stoneware carafe with satin sage-ash glaze collar."
```

## Refreshing `@en-reve/*` Tarballs

The five `@en-reve/*` packages (`tokens`, `styles`, `primitives`, `elements`, `ssr`) are consumed from local `.tgz` tarballs in `vendor/`. To rebuild them from a checkout of [Westbrook/en-reve](https://github.com/Westbrook/en-reve):

```bash
git clone https://github.com/Westbrook/en-reve.git /tmp/en-reve
cd /tmp/en-reve
npm install
npm run build -w @en-reve/tokens
npm run build -w @en-reve/styles
npm run build -w @en-reve/primitives
npm run build -w @en-reve/elements
npm run metadata:after-build
npm run build -w @en-reve/ssr
npm pack \
  --workspace @en-reve/tokens \
  --workspace @en-reve/styles \
  --workspace @en-reve/primitives \
  --workspace @en-reve/elements \
  --workspace @en-reve/ssr \
  --pack-destination /path/to/ideogram/vendor
```

## Harvest Reference Board (`/harvest`)

`/harvest` is a local-first spatial reference board and extraction workbench backed by IndexedDB (`ideogram-harvest-v1`), a chunked WebGPU pasteboard with `Canvas2D` fallback, and a two-tier request-granularity vision queue telemetry strip/drawer.

- **Local extraction & entity triage:** Uses the Phase 1 model defaults (`qwen4:latest` for extraction/comparison, `d1-omni:2b` for entity confirmation) when local Ollama/ComfyUI is reachable. Hosted/serverless runtimes set `enableAsyncVisionQueue: false` and stay cleanly offline-capable.
- **Transient view lenses:** Filter by text, OKLab color ΔE (with optional WGSL spotlight), or deterministic visual fingerprint similarity (OKLab + dHash) in `Highlight` or `Filtered` mode without mutating persisted `(x, y)` coordinates. Press `Esc` or click **Return to spatial board** to clear.
- **Dual-mode backup & restore:** Incremental folder sync via File System Access (`Sync Folder`, Chromium browsers) plus portable store-only `.harvest.zip` export/import (all browsers, validated against path traversal and disguised SVGs).
- **Optional server staging:** Set `IDEOGRAM_VISION_STAGING_DIR` (see `.env.example`) for transient local JSON-only queue outputs (`0o700`, `24 h` TTL).
- **In-situ Harvest Drawer & Studio Generations (Phase 2E):** Open `<ideogram-harvest-drawer>` directly from `/boards-pro`, `/boards`, `/canvas-pro`, `/canvas`, and `/elements` (`generations`) to extract palettes, run optional local vision passes (aborts & deletes active jobs on close/source switch), promote items to `/elements`, or send the image to a `/harvest` board. Generated outputs saved to IndexedDB automatically enqueue lightweight `generation_snapshots` (`HARVEST_DB_VERSION = 2`), which appear on `/harvest` in a read-only **Studio Generations** virtual band (`max 64`) when toggled on.
- **IndexedDB `v1 → v2` rollback:** The `v2` upgrade adds an empty `generation_snapshots` object store without mutating `v1` stores. If rolling back to a `v1` build, close other open Studio tabs, run `indexedDB.deleteDatabase('ideogram-harvest-v1')` only if downgrading is strictly required (export `.harvest.zip` first to preserve boards/observations), then reload.
- **Expanded 10-Kind `/elements` Registry & Entity Provenance (Phase 3A):** `src/schema/elements-registry.ts` unifies `element`, `character`, `costume`, `background`, `location`, `time_of_day`, `season`, `style`, `color-palette`, and `composition` under 3 super-groups (**Subjects & Props**, **Scene & Atmosphere**, **Look & Framing**). Promoted Harvest entities carry immutable snapshots with `entityId` reverse provenance, bounded metadata-only `visualRefs` (`<= 3` hashes pinned centrally by `saveSharedPaletteItem()` and unpinned by `deleteSharedPaletteItem()`), explicit **Refresh from Harvest** (`sourceDigest` + `mergedIntoId`), and `/harvest?entityId=` deep links. `character` and standalone `costume` apply deterministically offline across `/boards`, `/boards-pro`, and `/canvas-pro`. `ideogram-studio-workspace` stays at `DB_VERSION = 2` (reverting to an unpatched Phase 2 build after creating the 6 new kinds requires removing/filtering them from `asset_palette` first).
- **Kind-Scoped LLM Seed Merge, Propagation & `/evals` (Phase 3B):** `POST /api/ollama/merge-seed` (`allowFallback: false`, strict per-kind JSON schema, `<= 128 KB` cap, client-disconnect abort propagation, HTTP `503`/`422` errors) powers interactive Accept/Discard diff-preview merging for `location`, `time_of_day`, `season`, `composition` (with default-OFF non-text `suggestedBboxAdjustments`), and dual-mode `costume` (standalone element add works offline; modifier merge requires local Ollama with `qwen4:latest`). Offline status disables LLM-only merge actions uniformly across `/boards`, `/boards-pro`, `/canvas-pro`, and `/elements`. Editing a seed in `/elements` (or refreshing from Harvest) immediately raises the **All / None / Some** propagation dialog for mutable consumers: opted-in consumers update (with serial LLM previews for modifier kinds), opted-out consumers fork the previous version into a visible `"Forked"` card, and offline LLM consumers can **Defer re-apply** (`syncState: 'stale'`) and **Resume propagation** once Ollama reconnects. An additive LLM-only **Seed-Modifier Merge** suite (`seed-modifier-merge-v1`) runs in `/evals` with zero ComfyUI renders, segregating `infra_error` from model pass-rate denominators and tracking `schema_reject` explicitly.

## Roadmap & Backlog

See [`docs/BACKLOG.md`](docs/BACKLOG.md) for prioritized upcoming work (including **Server-Side Job Orchestration & Durable Background Queue** across `/evals`, batch studio generation, seed propagation, and bulk `/harvest` pipelines).

## Verification & Testing

Run the full test suite (production multi-page client + SSR bundle build, Vitest schema/FormData/coherency/Ollama/SSR contract tests, and Playwright Chromium end-to-end & `axe-core` accessibility tests across both `/` and `/canvas`) with one command:

```bash
npm test
```

Additional checks:

```bash
npm run typecheck   # Strict TypeScript check (tsc --noEmit)
npm run lint        # Biome format and lint check
```
