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
| `DIFFUSIONBEAR_BASE_URL` | `http://127.0.0.1:8001` | Base URL for the DiffusionBear HTTP API (configurable for tunnels or remote hosts). |
| `DIFFUSIONBEAR_API_KEY` | *(empty)* | Optional Bearer token (`dbk_...`) when DiffusionBear remote/API-key mode is enabled. |
| `DIFFUSIONBEAR_DEFAULT_MODEL` | `ideogram-4.6-dev-fp8` | Default model ID sent as `model` (leave blank to auto-detect an installed `ideogram-4.6` model). |
| `IDEOGRAM_OUTPUT_DIR` | *(empty)* | Optional writable local directory where `.png`, `.prompt.json`, and `.meta.json` sidecars are saved. |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Base URL for local or tunneled Ollama HTTP APIs. |
| `OLLAMA_NORMALIZE_MODEL` | `qwen4:latest` | Ollama `/api/chat` model used for prompt normalization, Auto-Resolve, Start from Prompt, Magic Items/Text, and Multi-Artboard Remixing. |
| `OLLAMA_SYSTEM_ONE_MODEL` | `d1-omni:2b` | Ollama `/v1/systemone` decision model used for prompt-placeholder equivalence and semantic artboard search. |
| `OLLAMA_API_KEY` | *(empty)* | Optional Bearer token for authenticated or cloud Ollama endpoints. |
| `IDEOGRAM_API_KEY` | *(empty)* | Optional Ideogram API key enabling server-side execution of `edit`, `remix`, `reframe`, `upscale`, and `describe` operations (including hosted Netlify Functions). When unset, extended operations validate and return a ready-to-export request payload. |
| `IDEOGRAM_API_BASE_URL` | `https://api.ideogram.ai` | Base URL for the hosted Ideogram API. |
| `PORT` | `4321` | Listening port for `npm start`. |

## HTTP & Form Endpoints

- `GET /` — Server-rendered Form Studio HTML document with Declarative Shadow DOM and `@en-reve/tokens/default.css`.
- `GET /canvas` — Server-rendered single-window WebGPU Canvas Design Studio HTML document with Declarative Shadow DOM, cohesive active-session persistence across refreshes, and toggleable canvas labels (`L`) / preview text (`G`).
- `GET /boards` — Server-rendered single-window Multi-Document Canvas Studio HTML document with Shared Asset Palette, AI Remix, System 1 search, and batch generation.
- `GET /generations` — Server-rendered Standalone Generations Gallery displaying all generations across Form, Canvas, and Multi-Canvas surfaces with expandable provenance & palette metadata.
- `GET /api/models` — Discovers installed models on the configured DiffusionBear endpoint and reports whether server-side `IDEOGRAM_API_KEY` execution is configured (`ideogramApiConfigured`).
- `GET /api/ollama/status` — Checks Ollama reachability and installed `qwen4:latest` / `d1-omni:2b` models.
- `POST /api/ollama/similarity` — Evaluates prompt equivalence between a previous generation and the current draft via Ollama `d1-omni:2b` (`POST /v1/systemone`) with deterministic structural fallback.
- `POST /api/ollama/search-artboards` — Evaluates semantic relevance of artboards on a Multi-Canvas board against a natural-language or hex-color query via Ollama `d1-omni:2b` (`POST /v1/systemone`) with deterministic multi-field fallback.
- `POST /api/ollama/remix-artboard` — Remixes one or multiple artboards via Ollama `qwen4:latest` (`POST /api/chat`), preserving all subjects, text, and style while moving/resizing bounding boxes and normalizing spatial phrasing into a new artboard.
- `POST /api/ollama/normalize` — Normalizes interrelated Ideogram 4.6 Dev JSON fields via Ollama `qwen4:latest` (`POST /api/chat`) and validates sequential grammar compliance (also triggered proactively in the background for one-click Accept/Dismiss proposals).
- `POST /api/ollama/resolve-issues` — Resolves one or all blocking Ideogram 4.6 Dev validation errors via Ollama `qwen4:latest` by expanding existing prompt context.
- `POST /api/ollama/expand-prompt` — Expands a short natural-language idea (`Start from Prompt`) into a validated Ideogram 4.6 Dev structured JSON draft with positioned boxes.
- `POST /api/ollama/magic-element` — Generates a Magic Item (`obj`) or Magic Text (`text`) element via Ollama `qwen4:latest`, deriving size/position on 1-click or honoring a dragged canvas `bbox` (with offline deterministic local fallback).
- `POST /api/ollama/sync-typography` — Translates visual typography controls (font family, size, bold/italic/caps/underline, alignment, tracking, and surface finish) into natural-language Ideogram 4.6 Dev typography prompting in `element.desc` via Ollama `qwen4:latest`.
- `POST /api/validate` — Validates a `multipart/form-data`, `application/x-www-form-urlencoded`, or JSON prompt submission against Ideogram 4.6 Dev's sequential JSON grammar and 2,048-token budget.
- `POST /api/generate` — Accepts a form-based generation request (`multipart/form-data` or `application/x-www-form-urlencoded`) with real hydrated reference image bytes, validates the structured caption, submits `Create` (`generate`) jobs to DiffusionBear (`POST /api/generate`), and either executes extended operations (`edit`, `remix`, `reframe`, `upscale`, `describe`) directly against the Ideogram API when `IDEOGRAM_API_KEY` is configured or compiles a ready-to-export validated request (`status: "compiled"`).
- `GET /api/jobs/:jobId` — Polls DiffusionBear job progress (`step`, `steps`, `etaSeconds`) and completion metadata (`imageId`, `seed`).
- `GET /api/images/:imageId/file` — Streams generated PNG bytes from DiffusionBear or the server-side Ideogram API image proxy cache.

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
