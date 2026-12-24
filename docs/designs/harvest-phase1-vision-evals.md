# /harvest — Umbrella Architecture & Phase 1 Vision Extraction Evaluation Spec

*   **Author:** Westbrook Johnson
*   **Status:** Proposed
*   **Date:** 2026-12-20
*   **Document Scope:** Umbrella Cross-Phase Architecture Contract (Phases 1–4) + Detailed Implementation Scoped Strictly to Phase 1

--------------------------------------------------------------------------------

## Overview

This project builds a standalone spatial moodboard page (`/harvest`) for creators building visual worlds—places characters live in, visit, and move through across a story or day. Creators collect reference images, organize them into named Collections (single-level spatial frames inside a project), and analyze them using only local AI models on their machine.

Over time, the pipeline extracts colors, layouts, lighting, text, objects, costumes, characters, locations, and times of day. Creators verify recurring items across images and promote selected parts or cropped image patches into the studio's shared `/elements` library.

Because the repository currently has no local vision-extraction pipeline or benchmark to choose which local model performs reliably, this document covers two scopes:

1.  **Umbrella architecture contract (Phases 1–4):** Locks the shared storage, spatial rendering, scheduling, data-ownership, and user-facing naming rules so each phase fits the next without rework.
2.  **Detailed implementation scope (Phase 1 only):** Builds the local vision-extraction interface, browser pixel-analysis pass, and `/evals` benchmark track so model choice, prompt design, bounding-box accuracy, and batch sizing are measured before building the `/harvest` interface.

### Heilmeier Summary

*   **Objectives (Plain Language):** Let a visual creator collect reference images in one workspace, automatically break each image down into reusable visual parts and story-world tags using local hardware, spot what recurs across images, and send chosen parts directly into future image prompts without losing track of where they came from.
*   **State of the Art (Current Practice & Limits):** Today, collecting references, dissecting colors or text, and reusing them happen across separate tools and surfaces. Within this repository, there is no vision-extraction client for local Ollama vision models, `/evals` only evaluates text-to-image caption generation, existing workspace storage embeds base64 strings inside a single database capped at 64 generations, and multi-card pages render full DOM trees that stutter during pinch-zoom at scale.
*   **New Approach:** Split extraction into two lanes. The first lane is a Stage 0 (zero-LLM browser pixel and fingerprint pass) targeting `< 20 ms/image` for pure pixel-buffer compute on a `<= 256×256` RGBA8 buffer on desktop Apple Silicon or modern x86_64 hardware (separate from `~30–120 ms` bitmap decode and WebP proxy encode). It runs asynchronously on the main thread in Phase 1 and moves into a Web Worker in Phase 2 for bulk drops. The second lane is a single-writer, model-sticky local GPU queue that drains one model before swapping weights. Keep extracted model claims immutable, store user-verified entities separately, and render Ideogram 4.6 Dev JSON captions and transient filter/sort views as pure derived outputs. On the Phase 2 canvas, pair a bounded-memory WebGPU image plane with a just-in-time (JIT) DOM overlay for accessible controls. Measure model and prompt behavior first inside `/evals` before constructing the board UI.
*   **Impact:** Creators building multi-scene visual worlds move from manual tagging and guesswork prompt writing to an evidence-backed library of verified visual parts, palettes, and world-building tags. Running the Phase 1 benchmark first prevents weeks of UI work built around a local model that hallucinates boxes or stalls VRAM.
*   **Risks & Payoffs:**
    *   *Primary risks:* Local vision extraction takes `10–40 s/image` (50 images = 8–33 minutes; 300 images = 50–200 minutes), demanding a process-global local server queue that survives full-page MPA navigation. Phase 1 persists finished `/evals` trials incrementally to disk before ACK; Phase 2 pairs the queue with IndexedDB job replay across dev-server restarts. Swapping between Ollama vision models, `d1-omni:2b`, and ComfyUI (`ideogram_4.6_*` + `qwen3vl_8b` [ComfyUI Ideogram 4.6 text-vision encoder] + `flux2-vae` [variational autoencoder weights]) causes weight evictions and timeouts. Adding a second database and a hybrid WebGPU/DOM canvas introduces recovery and focus-sync complexity. Silent naming drift across vision outputs can pollute cross-image matching.
    *   *Payoffs:* One reusable extraction and spatial foundation serves `/harvest` (Phase 2), `/boards`, `/boards-pro`, and future world-building `/elements` types (Phase 3), while user confirmations create ground-truth test sets for Phase 4 reference-fidelity evaluations.
*   **Cost (Compute, Storage & Infrastructure):** Zero new hosted services, zero paid APIs, and zero new server daemons. All AI runs on existing local hardware: Ollama vision models (`qwen4:latest`, optional `qwen3.8`, optional `inkling2-mini`), Ollama `d1-omni:2b` (`/v1/systemone`), and ComfyUI Ideogram 4.6 (`Ideogram46MagicPrompt`). Browser-local IndexedDB holds content-addressed tiers (`originals`, `mid_1024` proxies adding `~15–25%` disk usage assuming `~150–350 KB` WebP proxies vs. `1.5–2.5 MB` source JPEG/PNG files, `256–512 px` thumbnails, and raw crops) targeting 50–150 active images (250–300 ceiling). The Phase 2 WebGPU image plane budgets `~90–150 MB` of VRAM (`300 × 256×256 RGBA8` mipmapped atlas plus `4–8 × 1024/2048 RGBA8` LRU slots) rather than loading 300 full-resolution textures (`~6.4 GB`, computed as `300 × 2048×2048 RGBA8 × 1.33` mipchain).
*   **Timeline & Gated Delivery:** Four gated phases, with explicit user confirmation required before both planning and implementing each phase (plus a later fifth phase):
    *   **Phase 1:** `VisionExtractorAdapter`, main-thread Stage 0 browser pixel pass, process-global local queue, and `/evals` foundational extraction benchmarks.
    *   **Phase 2:** Standalone `/harvest` page, Stage 0 Web Worker wrapper, `CropQualityReport` badges, shared 2D viewport controller, Hybrid WebGPU/DOM pasteboard, in-situ `<ideogram-harvest-drawer>`, and promotion to existing `/elements` kinds.
    *   **Phase 3:** Expanded `/elements` world-building seed types, shared asset-kind registry, and entity-based reverse provenance.
    *   **Phase 4:** Deep cross-image clustering and `ReferenceMultiLatent` (ComfyUI Ideogram 4.6 multi-image latent conditioning node) crop-vs-cutout `/evals`, followed by `/harvest` refinement.
    *   **Phase 5 (later, out of scope here):** `/harvest-pro` and a separate dedicated server backend specification.
*   **Metrics & Exams:**
    *   *Mid-term exam (Phase 1 exit):* `/evals` completes side-by-side single-image extraction runs and small-batch co-occurrence checks across available local vision models with zero synthetic fallbacks, reporting schema survival, bounding-box IoU/F1, hallucination rate, OKLab color ΔE, verbatim OCR accuracy, co-occurrence F1, per-image latency (targeting `<= 40 s/image`), bisect rate (targeting `<= 15%`), and VRAM swap cost.
    *   *Final exam (Phase 4 exit):* `/harvest` targets `60 fps` pan/zoom on 50–150 active images stored locally, produces user-verified cross-image entity intersections across expanded Phase 3 `/elements` types, and `/evals` supplies empirical data on whether raw bounding-box crops suffice for `ReferenceMultiLatent` or require cutouts/re-renders.

### Studio Terminology Glossary

Current surfaces overload several nouns (`"Harvest"`, `"Board"`, `"Canvas"`, `"Element"`, and `"Abstract data store"`). This contract standardizes them across `/harvest`, `/evals`, and existing pages:

| Term | Standard Meaning | Disambiguates From |
| --- | --- | --- |
| **Harvest** (verb) | Extract reusable visual parts, colors, and metadata from an image or artboard. Always triggers the unified in-situ `<ideogram-harvest-drawer>` on authoring/library surfaces (zero-GPU Stage 0, opt-in vision pass, non-navigating send to `/harvest`). | Replaces Boards Pro's prompt-only copy action (`data-harvest-insight` in `src/components/ideogram-boards-pro-app.ts:1086–1093`). |
| **Harvest Project** | Top-level container for a world-building harvesting session, owning reference cards, collections, immutable observations, entities, jobs, and batch logs. | Distinguishes from `/boards` **Canvas** and `/boards-pro` **Active board**. |
| **Collection** | A named spatial sub-group inside a Harvest Project (single-level `parentId` frame, such as a scene, location, or character group) enabling the "board of boards" workflow. | Distinguishes from `/boards` **Artboard**, `/boards-pro` **Section**, and `/elements` **Board**. |
| **Reference Card** | A single pasted, dropped, uploaded, or sent-in image placed at persisted `(x, y)` coordinates inside a Harvest Project or Collection. | Distinguishes from a generated **Artboard** draft on `/boards`. |
| **Prompt Element** | An Ideogram 4.6 Dev `compositional_deconstruction.elements[]` item (`type: 'obj' \| 'text'`, `bbox`, `desc`, mandatory `text` when `type === 'text'`, optional `color_palette` capped at 5 hexes; studio UI `typography` metadata lives only on `ElementFormDraft`, never in serialized JSON). | Distinguishes from **World Entity** and **Library Asset**. |
| **World Entity** | A mutable, user-curated canonical concept (`character`, `costume`, `location`, `prop`, `style`, `season`, `time_of_day`) linking recurring observations across multiple Reference Cards with `tentative`/`confirmed`/`rejected` status. | Distinguishes from raw **Prompt Elements** and immutable model claims (`HarvestObservation`). |
| **Library Asset** | A promoted snapshot saved in `/elements` (`SharedPaletteItem`). Starts with existing kinds (`element`, `color-palette`, `style`, `background`) in Phase 2 and expands to world-building seed kinds in Phase 3. | Distinguishes from local unpromoted board extractions. |
| **Sidecar Extraction Metadata** | Element-level `style` and `background` annotations plus world-building tags stored outside `IdeogramTextToImageCaption` so future recursive prompt composition has source data without violating Ideogram's JSON schema. | Distinguishes from Pro-mode `AbstractFrameMeta` (Pro-surface scene metadata stored alongside Ideogram captions, `src/state/abstract-scene-model.ts:109–117`). |

--------------------------------------------------------------------------------

## The Problem

Creators building cohesive visual worlds currently split reference collection, visual breakdown, cross-image tracking, and prompt reuse across disconnected tools. Inside this studio, there is no single surface where raw reference images turn into structured, cross-referenced prompts and reusable reference crops—and six concrete gaps in the current codebase block building `/harvest` directly:

1.  **No real local vision-extraction client or truthful failure contract.** All six `/api/chat` methods in `src/server/ollama-client.ts` (lines 1028–2047) are text-only (no `images` field), force `think: false`, apply `normalizeModel` (defaulting to `qwen4:latest` when no model override is passed; `remixArtboards` accepts optional `params.model`), and default to `allowFallback !== false`, returning synthetic HTTP `200` payloads on timeouts, HTTP errors, or malformed JSON. Only `measurePromptEquivalence` (`d1-omni:2b`, lines 925–932) accepts an image, and `searchArtboardsSystemOne` (lines 2081–2167) launches unbounded `Promise.all` requests under one `5.5 s` timeout and discards every result if a single call returns `null` (line 2150). Meanwhile, ComfyUI's `buildIdeogramMagicPromptWorkflow` (`src/server/comfyui-ideogram-workflows.ts:560–601`) wires `UNETLoader` (`ideogram_4.6_*`) into `LoraLoader` with `strength_model: 0` alongside `CLIPLoader` (`qwen3vl_8b_*`) and its MagicPrompt LoRA; when `images.image1` is connected, its output for full text-to-image `compositional_deconstruction` bounding boxes vs. edit `instruction_caption` envelopes has not yet been benchmarked locally against Ollama vision models.
2.  **`/evals` cannot test vision extraction or non-PNG moodboard images.** `src/state/eval-metrics.ts` and `src/state/ideogram-evals-store.ts` assume text-to-image prompt validation (defaulting `allowFallback: true` and weighting 85/100 points on caption grammar and token budget). `src/server/eval-image-auditor.ts` decodes only 8-bit non-interlaced PNGs (no JPEG or WebP). `src/server/eval-results-storage.ts` isolates each run in its own `runs/${ts}_${runId}/` folder (with `listRuns` reading `summary.json`), yet writes per-trial filename stems as `${caseId}__${strategyId}__seed-${seed}`, overwriting trial files within the same multi-model run when strategies share IDs across different models or `trialIndex` values.
3.  **Palette and metadata extraction lose fidelity and drop fields silently.** `extractDominantHexPaletteFromImageUrl` (`src/canvas/palette-extractor.ts:29`) samples at `48×48` using raw RGB Euclidean distance and defaults to 6 colors, while `src/schema/ideogram-validator.ts` caps element palettes at 5 (line 620) and global palettes at 16 (line 448) and rejects unknown element keys. Elsewhere, `normalizePrompt` and `mergeLlmCaptionIntoDraft` (`src/server/ollama-client.ts:1160–1181, 2319–2344`) already drop `typography` and `sourcePaletteItemId`; `loadActiveCanvasSessionState` (`src/state/workspace-storage.ts:810–825`) drops `abstractMeta`; and element fingerprinting disagrees between `ideogram-boards-store.ts:384` and `ideogram-generations-app.ts:1363`.
4.  **Current storage and HTTP transport cannot hold 50–300 high-resolution reference images.** `src/state/workspace-storage.ts` (`DB_NAME = 'ideogram-studio-workspace'`, `DB_VERSION = 2`) embeds base64 `imageDataUrl` strings (up to 8 MB each), caps retained generations at 64 (line 291), runs full-table `idbGetAll()` + `structuredClone()` on writes, swallows `QuotaExceededError` in its `localStorage` fallback (lines 435–442), and omits `onversionchange` while caching `null` forever after a blocked/failed open (lines 316–346). On the server bridge, `src/server/node-bridge.ts` (lines 24–33, 56) buffers full request and response bodies in RAM, and `vite.config.ts:54` recreates the request handler on every `/api/*` request, wiping any in-memory server queue.
5.  **Pure DOM pasteboards stall at moodboard scale while naive WebGPU starves local AI.** `/boards`, `/boards-pro`, and `/canvas-pro` mount full DOM subtrees that defeat culling when zoomed out and hitch during continuous pinch-zoom across dozens or hundreds of cards. Only `/canvas` uses WebGPU (`src/canvas/webgpu-renderer.ts`), where textures use `mipLevelCount: 1` without `mipmapFilter`. Uploading 300 full-resolution mipmapped textures directly to VRAM would consume `~6.4 GB` (`300 × 2048×2048 RGBA8 × 1.33` mipchain) and evict Ollama or ComfyUI weights.
6.  **Existing UX collisions.** Boards Pro already has a `Harvest` button (`ideogram-boards-pro-app.ts:1086–1093`) that copies authored prompt fields without pixel or vision analysis. `ideogram-surface-nav.ts` (lines 16–35, 146–175) packs 4 pills tightly at `<= 560 px` and redirects unknown surfaces' `Pro`/`API` (canvas-first minimal vs. schema-explicit) toggle to `/canvas` or `/canvas-pro`. `ideogram-generations-app.ts` defaults unknown surfaces to `'Multi-Canvas'` (lines 884–909), drops `artboardId` in `#boardRef()` (lines 1031–1036), and reloads all three stores without debounce on broadcasts (line 814).

**Proposed direction:** Build `/harvest` in four gated phases starting with Phase 1's vision-extraction adapter, main-thread browser pixel/fingerprint pass, process-global local queue, and `/evals` benchmark track. Only after real measurements identify the best local models, prompts, and batch sizes does work advance to Phase 2 (`/harvest` UI, dedicated `ideogram-harvest-v1` IndexedDB, Hybrid WebGPU/DOM pasteboard, and in-situ `<ideogram-harvest-drawer>`), Phase 3 (expanded `/elements` world-building seed types), and Phase 4 (deep clustering and reference-crop fidelity evals).

--------------------------------------------------------------------------------

## Goals

### Phase 1 Implementation Goals (Mid-Term Exam)

1.  **Zero-LLM Browser Pixel & Fingerprint Pass (`< 20 ms/image` pixel-buffer target):** Decode PNG, JPEG, WebP, AVIF, GIF, and BMP with EXIF orientation normalization via `createImageBitmap`; produce `thumb_256` and `mid_1024` tiers plus margin-labeled `<= 512 px` comparison thumbnails; extract OKLab perceptual palettes clamped to Ideogram validator caps (`<= 16` global, `<= 5` per element crop with center weighting); compute luminance/dynamic-range stats (`meanLuminance`, `p5`, `p50`, `p95`, `< 40` shadow %, `> 200` highlight %); and emit `dHash`/`aHash` perceptual fingerprints and edge-density/sharpness scores.
2.  **Model-Agnostic `VisionExtractorAdapter` & Process-Global Local Vision Queue (`/api/vision/queue`):**
    *   Add `src/server/vision-extractor.ts` separate from `src/server/ollama-client.ts` with explicit per-request model selection (`qwen4:latest`, `qwen3.8`, `inkling2-mini`, `d1-omni:2b`, and ComfyUI `Ideogram46MagicPrompt`), `/api/show` vision-capability probing, `AbortSignal` cancellation, per-item partial success, and `allowFallback: false` by default so errors never masquerade as synthetic HTTP `200` results.
    *   Expose a process-global bounded in-memory queue (`globalThis.__ideogramVisionQueue`) surviving `vite.config.ts:54` per-request handler recreation and MPA page navigations with zero new server daemons, returning HTTP `501` (`queue_unavailable`) when `enableAsyncVisionQueue` is `false` on hosted serverless runtimes.
    *   Keep a single job-submission API: `GET /api/vision/status`, `GET /api/vision/queue` (combining Ollama `GET /api/ps` VRAM residency, ComfyUI `GET /queue`, and running/pending/`completedBuffer` vision jobs with live token counts), `POST /api/vision/jobs` (`202 Accepted` async default or `?wait=true` sync JSON mode with `16 MB` `/api/vision/*` body cap returning HTTP `413`), `GET / DELETE /api/vision/jobs/:jobId`, and `POST /api/vision/jobs/ack`.
3.  **Discriminated `trackKind: 'harvest-extraction'` Track in `/evals`:** Extend `/evals` without disrupting existing generation-prompt benchmarks, adding browser-capable multi-format image decoding (`createImageBitmap` for JPEG/WebP/PNG/AVIF/GIF/BMP), intra-run model-identity and `trialIndex` filename stems in `evals-results/`, explicit extraction scoring metrics (schema survival, bounding-box IoU/F1, hallucination rate, OKLab palette ΔE, verbatim OCR accuracy, co-occurrence F1, `d1-omni:2b` presence F1 vs. ground truth, wall-clock latency, and VRAM swap cost), and extraction metric explanations inside `? Config Guide` (`/evals` configuration help drawer).
4.  **Reproducible Local Benchmark Suite:** Support gitignored third-party moodboard fixture images paired with Git-tracked hash and ground-truth JSON manifests so single-image extraction shootouts and small-batch (`2–6` image) cross-image co-occurrence / `d1-omni:2b` confirmation-gate runs execute repeatably and compare models side by side.
5.  **Model-Selection Exit Evidence:** Produce empirical Phase 1 results answering which local model(s) handle single-image grounding vs. confirmation vs. comparison within `<= 40 s/image` and `<= 15%` bisect rate to configure Phase 2's scheduler defaults—without touching `/harvest` UI files.

### Umbrella Architecture Goals (Phases 2–4 Contract Invariants & Final Exam)

1.  **Gated, User-Confirmed Delivery:** Pause for explicit user confirmation before both planning and implementing each phase (Phases 1, 2, 3, and 4). Keep Phase 1 free of `/harvest` UI changes and Phase 2 scoped to existing `/elements` kinds (`element`, `color-palette`, `style`, `background`) while labeling world-building tags as board-local until Phase 3.
2.  **Isolated Blob Storage (`ideogram-harvest-v1`) & Scale Target:** Support 50–150 active images per project (250–300 browser-local ceiling) in a dedicated content-addressed SHA-256 IndexedDB database (`originals`, persisted `proxies` for `mid_1024`, `thumbs`, `crops`, `boards`, `items`, `observations`, `entities`, `jobs`, `batch_logs`) with `navigator.storage.estimate()`/`persist()` checks and local archive export/import backup. Hardening `workspace-storage.ts` (`onversionchange`, retryable open promise) prevents cross-tab stalls.
3.  **Two-Layer Hybrid Spatial Architecture:** Build (a) a shared headless 2D Viewport & Coordinate Controller (`screen ↔ world ↔ 0..1000 bbox`, pan/zoom/pinch, Fit-All/Fit-Selection, marquee hit-testing, keyboard nudging) across all canvas and board surfaces plus WGSL trilinear mipmaps on `WebGpuStageRenderer`, and (b) a reusable Hybrid Multi-Node Pasteboard pairing a bounded-VRAM WebGPU `<canvas>` image/shader plane (`~90–150 MB` mipmapped `thumbs` atlas + `4–8` slot `mid_1024`/`original` LRU, `Canvas2D` fallback, `device.lost` rebuild from IndexedDB) with a same-frame `rAF`-synced `@en-reve/*` (the studio's token-driven Lit web-component design system) JIT DOM overlay and spatial ARIA/keyboard focus proxies. Deploy on `/harvest` first, then adopt incrementally into `/boards` and `/boards-pro`.
4.  **Resumable Two-Lane Scheduler & Two-Tier Telemetry:** Run single-writer model-sticky GPU draining inside the local Node process-global vision queue (surviving MPA navigation across `/harvest`, `/boards`, `/elements`, and `/evals` without browser `navigator.locks` races). In Phase 2, pair that queue with `os.tmpdir()` binary staging, a disk recovery journal, `ideogram-harvest-v1` IndexedDB job records that flush `completedBuffer[]` observations via ACK on page open, adaptive wave scheduling, pause/resume/cancel, and two-tier telemetry (calm ambient strip plus expandable request/batch drawer showing plain-English task labels, exact image counts, split reasons, queue wait vs. inference time, and per-batch retry/cancel).
5.  **Three-Tier Ownership, Clean Schema Boundary & Transient Lenses:** Keep `HarvestObservation` immutable, `HarvestEntity` mutable with manual confirm/merge/split-undo/rename triage (`tentative`/`confirmed`/`rejected`), and promoted `SharedPaletteItem` snapshots linked via `promotedFrom`. Keep sidecar extraction metadata outside `IdeogramTextToImageCaption` (compiled downward only on export/compile). Preserve stored `(x, y)` coordinates during filtering/sorting via pure `Signal.Computed` transient view lenses (`Highlight`/`Filtered`, `Match all`/`Match any`, text, OKLab color, and OKLab+`dHash` visual-fingerprint search).
6.  **Unified `"Harvest"` Verb & Cross-Surface Continuity:** Expose `<ideogram-harvest-drawer>` across `/boards-pro`, `/boards`, `/canvas`, and `/elements` with zero-GPU Stage 0, opt-in Vision Pass, and non-navigating `"Send to /harvest Board"`. Add `/harvest` to `<ideogram-surface-nav>` in Phase 2 with responsive 5-pill overflow handling and the `Pro` lens toggle hidden/disabled until Phase 5. Cross-reference scope covers harvest boards plus the 64 retained generations and lightweight `/harvest` generation snapshots.
7.  **Phase 3 Library Expansion & Phase 4 Evaluation Loop:** Replace duplicated asset-kind unions and divergent fingerprints with a shared asset-kind registry and memoized catalog index in Phase 3 (`entityId` reverse provenance for `composition`, `costume`, `character`, `location`, `time_of_day`, `season`, and selected scope-expansion fields). Use Phase 4 `/evals` to benchmark deep multi-image clustering and raw bbox crops vs. cutouts / re-rendered reference plates inside `ReferenceMultiLatent` before refining `/harvest`.

--------------------------------------------------------------------------------

## Non-Goals

### Phase 1 Cutline (Excluded from Phase 1 Implementation)

*   Creating the `harvest.html` route, `<ideogram-surface-nav>` fifth pill, or any `/harvest` board UI components.
*   Creating the `ideogram-harvest-v1` IndexedDB database, Phase 2 reconnect-replay/ACK sync into IndexedDB, or the `/harvest` telemetry drawer (Phase 1 implements only the server-side bounded in-memory `VisionQueueManager` + `/api/vision/queue` consumed by `/evals`).
*   Implementing cross-route GPU leasing across `/api/generate`, `/api/comfy/magic-prompt`, and `/api/ollama/*`, or automated `keep_alive: 0` / ComfyUI `/free` eviction (deferred to Phase 2; Phase 1 passively waits when ComfyUI `GET /queue` reports active external work).
*   Implementing `os.tmpdir()` binary staging, startup orphan temp-dir sweepers, disk journals, or `8–12` job fairness turn-quantum scheduling (deferred to Phase 2).
*   Adding a dedicated Stage 0 Web Worker (`stage0-worker.ts`), PNG `tEXt`/`iTXt` chunk recovery parsing, `evaluateBBoxCropQuality` / `CropQualityReport` distortion badges, or convenience routes (`/api/vision/extract`, `/compare`, `/confirm`, `?async=true`, and SSE/NDJSON response streaming in `node-bridge.ts`).
*   Implementing the shared Hybrid WebGPU/DOM pasteboard or adding mipmap generation to `WebGpuStageRenderer`.
*   Building or wiring the shared `<ideogram-harvest-drawer>` on `/boards-pro`, `/boards`, `/canvas`, or `/elements`.
*   Expanding `SharedPaletteKind` or `/elements` tabs beyond the existing four kinds (`element`, `color-palette`, `style`, `background`).
*   Modifying `src/server/ollama-client.ts` (zero modifications in Phase 1; new vision-extraction logic lives in a dedicated module).

### Cross-Phase Exclusions (Out of Scope for Phases 1–4)

*   Building the dedicated server backend (will be specified separately before moving past the 250–300 browser-local image ceiling).
*   Building `/harvest-pro` (deferred to Phase 5 after Phase 4 completes).
*   Drawing interactive UI controls, buttons, or editable text fields inside WebGPU shaders; all interactive chrome stays in `@en-reve/*` JIT DOM overlays for SSR and native ARIA/keyboard support, and uncached full-resolution textures never load en masse into GPU VRAM.
*   Automatic background removal or ComfyUI re-rendered reference plates before Phase 4 `/evals` evidence justifies the extra compute and identity-drift risk.
*   Silent auto-merging of suspected cross-image entities without explicit user confirmation.
*   Emitting element-level non-schema keys (`elements[].style`, `elements[].background`) or world-building keys (`character`, `costume`, `location`, etc.) inside `IdeogramTextToImageCaption` JSON prompts (top-level `compositional_deconstruction.background` remains required by the Ideogram 4.6 Dev schema).
*   Shipping recursive JSON-in-JSON prompt dispersion UI during initial `/harvest` delivery (sidecar metadata preserves the boundary; the compiler lands later).
*   Adding a dedicated visual embedding model (CLIP, SigLIP, DINOv2) unless explicitly approved by the user; `"Search by image"` stays labeled as local OKLab + `dHash` visual fingerprint similarity.
*   Committing copyrighted or third-party moodboard benchmark images into Git LFS (only hash and ground-truth manifests are tracked in Git).
*   DiffusionBear (`127.0.0.1:8001`, prior local HTTP image server superseded by ComfyUI) integration inside `/harvest` or the new vision-extraction adapter.

--------------------------------------------------------------------------------

## Open Questions

All architectural questions for Phases 1–4 were resolved during brainstorming and are reflected in the Goals and Glossary above. Three empirical questions remain intentionally open for Phase 1 `/evals` to measure before Phase 2 starts:

*   **Question 1 (VLM Grounding Winner & Latency):** Across local Ollama models (`qwen4:latest`, `qwen3.8`, and `inkling2-mini`), which model achieves the highest bounding-box IoU/F1, lowest hallucination rate, and `<= 40 s/image` latency when emitting structured Ideogram elements plus world-building sidecar tags? Does a single model win both grounding and tagging, or should Phase 2 assign separate models per stage?
*   **Question 2 (`Ideogram46MagicPrompt` Extraction Utility & VRAM Cost):** When invoked with a reference image (`images.image1`), can ComfyUI `Ideogram46MagicPrompt` emit usable text-to-image `compositional_deconstruction` bounding boxes and world-building tags, or does it return edit `instruction_caption` envelopes? In addition, check ComfyUI `GET /object_info` for CLIP-only LoRA loading so measured wall-clock VRAM swap penalty distinguishes true model requirements from unused `UNETLoader` (`strength_model: 0`) wiring when alternating between ComfyUI and Ollama.
*   **Question 3 (Comparison Batch Size & Crop Resolution):** For cross-image relational comparison calls (not single-image bbox grounding), what thumbnail/crop batch size within `2–6` images (`<= 512 px`, margin-labeled) stays within a `<= 15%` bisect rate against cross-image attribution bleed and `num_predict` truncation before bisect-on-failure (`N → ceil(N/2) + floor(N/2)`, floor `N = 2`) triggers?

--------------------------------------------------------------------------------

## Critical User Journeys (CUJs)

### CUJ 1: Phase 1 Single-Image Extraction & Bounding-Box Shootout in `/evals`

*   **Given:** The user has local fixture images (JPEG, WebP, PNG, AVIF, GIF, or BMP, including phone photos with EXIF rotation tags) placed in the gitignored fixtures folder with matching tracked ground-truth JSON manifests, and local Ollama (`qwen4:latest`, `qwen3.8`, `inkling2-mini`) and/or ComfyUI (`Ideogram46MagicPrompt`) are reachable.
*   **When:** The user opens `/evals`, selects the `harvest-extraction` benchmark track, chooses one or more installed vision models, and starts a single-image extraction run (passing `mid_1024` `multipart/form-data` payloads to `POST /api/vision/jobs` with `allowFallback: false`).
*   **Then:** The main-thread Stage 0 pixel pass completes locally (`< 20 ms/image` pixel-buffer compute target, separate from `~30–120 ms` decode/encode), normalizing EXIF orientation and recording OKLab palette, luminance stats, `dHash`, and sharpness. Each selected model runs in model-sticky order without silent synthetic HTTP `200` fallbacks; if a model is offline or lacks vision capability, `/evals` marks that item failed with the actual HTTP/error reason. Results persist incrementally to `evals-results/` using filename stems that include `modelId` and `trialIndex`, and `/evals` displays schema survival, bounding-box IoU/F1, hallucination rate, OKLab ΔE, verbatim OCR accuracy, and per-image latency side by side so the user can pick winners for Phase 2.

### CUJ 2: Phase 1 Small-Batch Cross-Image Co-Occurrence & Confirmation Gate Benchmark in `/evals`

*   **Given:** A curated manifest groups `4–6` related images depicting recurring characters, costumes, locations, and signage across lighting changes, plus recorded `dHash` and OKLab candidate scores from Stage 0.
*   **When:** The user runs the small-batch relational comparison and `d1-omni:2b` confirmation-gate suite inside `/evals` across batch sizes `2`, `4`, and `6` (with browser-rendered `<= 512 px` margin-labeled `[IMG_1]..[IMG_6]` thumbnails).
*   **Then:** If a multi-image batch truncates or fails JSON parsing, the runner performs strict full-JSON parsing per sub-batch and bisects (`N → ceil(N/2) + floor(N/2)`, floor `N = 2`, `maxBisectDepth = 2`, `180 s` job deadline), recording dropped cross-half pairs in `uncomparedPairs[]`. `/evals` reports co-occurrence precision/recall/F1, `d1-omni:2b` binary presence F1 scored against manifest ground-truth entity labels (not VLM outputs), standalone Stage 0 top-5 candidate recall, and batch failure/bisect rates.

### CUJ 3: Umbrella Phase 2 Spatial World-Building Ingest, Live Batch Telemetry & Promotion on `/harvest`

*   **Given:** Phase 1 winners are configured as defaults, and the user opens `/harvest` with an active Harvest Project containing two Collections and 60 Reference Cards stored in `ideogram-harvest-v1`.
*   **When:** The user drops 15 new images (mixing PNG, JPEG, and WebP) onto a Collection while a transient OKLab color filter is active and a background VLM run is draining.
*   **Then:** New cards appear at persisted `(x, y)` slots or inside an `"Added just now"` tray if excluded by the active filter (stored coordinates remain untouched, and exiting the filter restores the spatial board). The Phase 2 browser worker extracts palettes, hashes, and crop-quality indicators; the ambient telemetry strip shows active task progress (`Extracting colors`, `Detecting characters`, batch image counts) and expanding it reveals exact split reasons (`Added during run`, `Batch limit`, `Model switch`, `Retry bisect`). Once observations finish, the user opens the bulk triage drawer to confirm or merge tentative cross-image entities and promotes selected items or raw bbox crops (with quality indicators) into `/elements` (`element`, `color-palette`, `style`, `background`), while world-building tags state they remain board-local until Phase 3.

### CUJ 4: Umbrella Phase 2 In-Situ Harvest Drawer Without Evicting ComfyUI VRAM

*   **Given:** The user is iterating on a ComfyUI-rendered artboard in `/boards-pro` (or `/boards`, `/canvas`, or `/elements`) and wants to inspect and reuse its visual parts without unloading ComfyUI weights from GPU VRAM.
*   **When:** The user clicks the unified `Harvest` button on the artboard or generation card.
*   **Then:** The shared `<ideogram-harvest-drawer>` opens in place with zero navigation and zero GPU swap, displaying Stage 0 results (authored prompt fields plus pixel-extracted palette and crop previews). The user can trigger **Run Vision Pass** when ready to pay the VRAM swap cost, or click **Send to `/harvest` Board** to queue the image and its prompt provenance into `ideogram-harvest-v1` with a non-navigating toast (`"Added to Harvest · Open /harvest →"`).

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

This section keeps **Phases 2–4** at boundary and interface altitude so their internal specs wait for empirical Phase 1 measurements, while specifying **Phase 1** at full architectural depth (modules, contracts, wire endpoints, failure semantics, and scoring).

### 1. System Topology & Cross-Phase Seam Map

Phase 1 delivers a self-contained extraction and evaluation pipeline that plugs straight into existing `/evals` surfaces without modifying `/harvest`, `/boards`, `/canvas`, or `/elements` UI code. Phases 2–4 consume those same contracts across clean module seams.

```mermaid
flowchart TD
  subgraph P1["Phase 1 — Implemented Now (Foundation & /evals Track)"]
    IMG["Local Fixture or Uploaded Image (PNG / JPEG / WebP / AVIF / GIF / BMP)"]
    S0["Stage 0 Main-Thread Pass (src/harvest/stage0-pixel-pass.ts)"]
    S0OUT["Content-Addressed Tiers + Fingerprints (mid_1024, thumb_256, labeled <=512px, OKLab, dHash)"]
    BRIDGE["node-bridge.ts (16 MB /api/vision/* cap, PayloadTooLargeError HTTP 413)"]
    ROUTES["6 /api/vision/* Routes + Process-Global VisionQueueManager (globalThis, bounded memory)"]
    QSNAP["GET /api/vision/queue (Ollama /api/ps + ComfyUI /queue + running/pending/completedBuffer)"]
    ADAPTER["VisionExtractorAdapter (src/server/vision-extractor.ts)"]
    OLLAMA_VLM["Ollama /api/chat (stream: true; qwen4:latest, qwen3.8, inkling2-mini)"]
    OLLAMA_SYS1["Ollama /v1/systemone (d1-omni:2b Confirmation)"]
    COMFY_MP["ComfyUI Ideogram46MagicPrompt (via ComfyUiClient.runMagicPrompt)"]
    OBS["Immutable HarvestObservation + SidecarExtractionMetadata"]
    EVALS["/evals Workbench (trackKind: 'harvest-extraction') + runId Reattach & ACK"]
    DISK["evals-results/ (Model-ID + trialIndex Stems) + evals-fixtures/manifests/"]
  end

  subgraph P24["Phases 2–4 — Interface Consumers Only (Deferred Specs)"]
    IDB["Phase 2: ideogram-harvest-v1 IndexedDB + Reconnect Replay & completedBuffer ACK Sync"]
    STAGE["Phase 2: Shared 2D Viewport + Hybrid WebGPU/JIT-DOM Pasteboard"]
    DRAWER["Phase 2: In-Situ &lt;ideogram-harvest-drawer&gt; (Zero-GPU Stage 0)"]
    ELEM["Phase 3: Shared /elements Asset-Kind Registry (entityId Provenance)"]
    P4EVAL["Phase 4: Deep Clustering & ReferenceMultiLatent Crop-Fidelity /evals"]
  end

  IMG --> S0
  S0 --> S0OUT
  S0OUT -->|"multipart/form-data (mid_1024 or <=512px crops)"| BRIDGE
  BRIDGE --> ROUTES
  ROUTES --> QSNAP
  ROUTES --> ADAPTER
  ADAPTER -->|"allowFallback: false"| OLLAMA_VLM
  ADAPTER -->|"top-5 Stage 0 pairs"| OLLAMA_SYS1
  ADAPTER -->|"optional T2I vs edit probe"| COMFY_MP
  ADAPTER --> OBS
  S0OUT --> EVALS
  QSNAP -->|"live VRAM, tokens, pending/running"| EVALS
  OBS --> EVALS
  EVALS --> DISK

  S0OUT -.->|"reused as Stage 0 & LOD tiers"| IDB
  S0OUT -.->|"zero-GPU preview"| DRAWER
  QSNAP -.->|"telemetry & VRAM check"| DRAWER
  QSNAP -.->|"live telemetry & ACK drain"| IDB
  OBS -.->|"immutable source rows"| IDB
  IDB -.-> STAGE
  OBS -.-> ELEM
  OBS -.-> P4EVAL
```

### 2. Cross-Phase Data & Boundary Invariants (Phases 1–4 Contract)

Four invariants lock the seams between Phase 1 and Phases 2–4 so later work builds on Phase 1 outputs without rewriting adapter or pixel contracts:

1.  **Content-Addressed Media Tiers & Versioned Crop Recipes:**
    *   Every ingested asset is keyed by the raw-byte `SHA-256` digest (`contentHash`), never by filename or upload order.
    *   EXIF orientation is normalized once via `createImageBitmap(blob, { imageOrientation: 'from-image' })` before any `[y_min, x_min, y_max, x_max]` (`0..1000`) bounding-box math or crop extraction runs.
    *   Four canonical image tiers share one naming contract across phases: `original` (source bytes), `mid_1024` (long edge `<= 1024 px`, serving both Phase 1 VLM input and Phase 2 persisted `proxies` LOD streaming), `thumb_256` (long edge `<= 256 px`, serving thumbnails and Phase 2 atlas tiles), and `crop` (derived patch).
    *   Every cropped patch carries a versioned `HarvestCropRecipe` (`{ sourceContentHash, bbox, paddingPct, derivationMode: 'raw-bbox' | 'cutout' | 'rerender', recipeVersion: 1 }`), allowing Phase 4 to swap `raw-bbox` for `cutout` or `rerender` without destroying source coordinates. `CropQualityReport` distortion badges land in Phase 2/4.
2.  **Three-Tier Ownership Contract:**
    *   *Tier 1 — Immutable `HarvestObservation` (implemented in Phase 1):* Append-only record whose primary key `observationId` is always a fresh `crypto.randomUUID()` per execution. The tuple `(contentHash, extractorId, modelId, promptVersion, inferenceParams.promptHash)` acts as a non-unique grouping index so multi-trial `pass@k` runs and sampling-parameter sweeps append without key collisions.
    *   *Tier 2 — Mutable `HarvestEntity` (Phase 2 consumer):* User-curated canonical entity holding `entityId`, `kind`, `canonicalName`, `aliases[]`, `status: 'tentative' | 'confirmed' | 'rejected'`, `observationRefs[]`, `mergedFromIds[]`, and an append-only merge/split log so user decisions survive re-extraction.
    *   *Tier 3 — Promoted `SharedPaletteItem` Snapshot (Phase 2/3 consumer):* Stored in `ideogram-studio-workspace` with an immutable `promotedFrom` backlink and explicit opt-in re-sync.
3.  **Ideogram 4.6 Dev Schema Isolation & Sidecar Boundary:**
    *   `IdeogramTextToImageCaption` (`src/schema/ideogram-types.ts:130`) stays unchanged and validated by `validateCaptionPayload`: sequential key order (`high_level_description` → `style_description` → `compositional_deconstruction`), mutually exclusive `photo` vs. `art_style`, `<= 16` global hexes, `<= 5` element hexes, `<= 6,200` compact chars (`~1,800` estimated tokens, below the `2,048` hard token cap), and only valid element keys (`type: 'obj' | 'text'`, mandatory `text` on `'text'` items, no `typography` in JSON).
    *   Phase 1 non-schema element annotations (`elementIndex`, `style`, `background`) and core world-building metadata (`characters`, `costumes`, `locations`, `timeOfDay`, `season`, `composition`) reside exclusively in `SidecarExtractionMetadata` outside the caption JSON. Speculative expansion fields (`cameraOptics`, `lightingRig`, `weatherAtmosphere`, `materialsPatina`, `spatialPortals`, `poseActionProps`, `diegeticSignage`) are deferred to Phase 3/4.
    *   A pure projection helper `projectExtractionToIdeogramDraft(observation, baseDraft)` delegates to `hydrateDraftFromRawCaptionJson` (`src/form/ideogram-form-codec.ts:271–404`) while preserving `ElementFormDraft.typography` and `sourcePaletteItemId` (avoiding the drops currently present in `src/server/ollama-client.ts:1160–1181, 2319–2344`).
4.  **Deferred Phase 2–4 Platform Seams (Interface Constraints Only):**
    *   *Storage isolation:* Phase 2 persists `/harvest` blobs, observations, entities, jobs, and batch logs in a separate `ideogram-harvest-v1` IndexedDB database (while hardening `src/state/workspace-storage.ts` with `onversionchange` and retryable open promises).
    *   *Process-global local queue + IndexedDB durability:* Because `vite.config.ts:54` recreates `createIdeogramRequestHandler` on every `/api/*` call and this studio is a multi-page app (`evals.html`, `harvest.html`, `boards.html`, `generations.html`) where top-nav clicks unload the document, local GPU serialization lives in `globalThis.__ideogramVisionQueue` inside the existing Vite/standalone Node server. On hosted serverless runtimes, `enableAsyncVisionQueue` is set to `false` so async enqueue endpoints return HTTP `501` (`queue_unavailable`). Phase 2 pairs that queue with `os.tmpdir()` binary staging, a disk recovery journal, and `ideogram-harvest-v1` IndexedDB ACK/replay across Node/Vite restarts.
    *   *Hybrid spatial & VRAM envelope:* Phase 2's reusable multi-node pasteboard pairs a bounded `~90–150 MB` VRAM WebGPU image/shader plane (`Canvas2D` fallback, `device.lost` recovery) with a synchronized `@en-reve/*` JIT DOM overlay and ARIA focus proxies.
    *   *Pure derived lenses & unified entry:* Filter/sort views on `/harvest` remain pure `Signal.Computed` projections over immutable `(x, y)` coordinates. `"Harvest"` across existing surfaces invokes `<ideogram-harvest-drawer>` with zero-GPU Stage 0 before any opt-in vision call.
    *   *Cross-reference & image-search scope:* Cross-referencing scopes to harvest boards plus the `64` retained generations (`workspace-storage.ts:291`) and lightweight `/harvest` generation snapshots; `"Search by image"` uses local OKLab + `dHash` visual-fingerprint similarity without requiring an unapproved embedding model.

**Spec Boundary:** Internal mechanics for Phases 2–4 (WebGPU atlas packing and WGSL shaders, `Stage 0` Web Worker wrapping, `CropQualityReport` badges, PNG `tEXt`/`iTXt` chunk recovery, `os.tmpdir()` staging and disk journals, cross-route GPU lease arbitration, IndexedDB indexes and replay/ACK UI wiring, `/harvest` telemetry drawer layout, Phase 3 asset-kind registry migrations, and Phase 4 clustering/cutout workflows) are intentionally omitted here and deferred to dedicated phase specs written after Phase 1 benchmarks complete.

### 3. Phase 1 Architecture: Browser Stage 0 Media & Pixel Pipeline

Stage 0 lives in `src/harvest/stage0-pixel-pass.ts` and executes asynchronously on the main thread in Phase 1 with zero browser-global access at module import time (preserving Lit SSR compatibility). Wrapping `runStage0PixelPass` in a dedicated Web Worker (`stage0-worker.ts`) is deferred to Phase 2 for 50–300 image drops.

*   **Format Ingest & Hygiene:** Accepts PNG, JPEG, WebP, AVIF (ISO-BMFF `ftyp` brands `avif` / `avis` at byte offset `4..11`), GIF, and BMP; rejects raw SVG payloads. Validates leading magic bytes via `hasValidRasterImageMagicBytes` in SSR-safe `src/schema/harvest-types.ts`, reused by `src/server/comfyui-client.ts` (`hasValidImageMagicBytes`).
*   **Digest, EXIF Normalization & Derivative Tiers:** Computes raw-byte `SHA-256` via `crypto.subtle.digest`, decodes once with `createImageBitmap(blob, { imageOrientation: 'from-image' })` (throwing typed `Stage0DecodeError` with `code: 'invalid_image'` on decode failure), and scales via `OffscreenCanvas` (falling back to a detached `<canvas>` when `OffscreenCanvas` is absent) to emit `mid_1024` (long edge `<= 1024 px`), `thumb_256` (`<= 256 px`), and browser-rendered `<= 512 px` margin-labeled `[IMG_1]..[IMG_6]` comparison thumbnails (`renderLabeledComparisonThumb`) for `compareBatch`.
*   **Pixel & Fingerprint Pass (`< 20 ms/image` pure pixel-buffer target on `<= 256×256` RGBA8 buffer on desktop Apple Silicon or modern x86_64 hardware, separate from `~30–120 ms` decode/encode):**
    *   *Perceptual OKLab palette:* Clusters pixels in OKLab space (alongside existing `src/canvas/palette-extractor.ts:29`, which stays unchanged for `/canvas` and `/boards` in Phase 1), clamped to `<= 16` global hexes and `<= 5` center-weighted hexes for element bbox crops. Places dark anchor shades first when `deepShadowLt40Pct >= 18%`, and records color temperature band, chroma spread, and a 12-bin hue histogram.
    *   *Luminance & dynamic range:* Emits `meanLuminance`, `deepShadowLt40Pct`, and `highlightGt200Pct` (matching `EvalPixelAuditMetrics` in `src/state/eval-metrics.ts:91–102`), plus new Stage 0 percentile fields `p5`, `p50`, and `p95`.
    *   *Structural fingerprints & sharpness:* Computes `64-bit dHash`, `64-bit aHash`, a `3×3` edge-density / saliency grid, negative-space ratio (flagging open regions suited to `type: 'text'`), Laplacian variance sharpness, and aspect-ratio class (`16:9`, `21:9`, `3:4`, `1:1`, etc.).

### 4. Phase 1 Architecture: `VisionExtractorAdapter` & Process-Global Local Vision Queue

New extraction types live in an SSR-safe shared schema module (`src/schema/harvest-types.ts`), model execution lives in `src/server/vision-extractor.ts`, and local GPU queue serialization lives in `src/server/vision-queue.ts`. The existing 3,082-line `src/server/ollama-client.ts` receives zero modifications in Phase 1.

#### Core Contract Shapes

```ts
export type HarvestTierName = 'original' | 'mid_1024' | 'thumb_256' | 'crop';

export type VisionProviderId = 'ollama-chat' | 'ollama-systemone' | 'comfyui-magic-prompt';

export type VisionJobPhase =
  | 'queued'
  | 'loading_weights'
  | 'generating_tokens'
  | 'bisect_retry'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type VisionExtractionErrorCode =
  | 'model_unreachable'
  | 'model_not_installed'
  | 'vision_unsupported'
  | 'payload_too_large'
  | 'queue_full'
  | 'storage_full'
  | 'queue_unavailable'
  | 'invalid_image'
  | 'timeout'
  | 'malformed_json'
  | 'schema_invalid';

export interface HarvestCropRecipe {
  readonly sourceContentHash: string;
  readonly bbox: readonly [number, number, number, number];
  readonly paddingPct: number;
  readonly derivationMode: 'raw-bbox' | 'cutout' | 'rerender';
  readonly recipeVersion: 1;
}

export interface Stage0PixelReport {
  readonly contentHash: string;
  readonly mimeType: string;
  readonly normalizedWidth: number;
  readonly normalizedHeight: number;
  readonly aspectRatioPreset: string;
  readonly globalPalette: readonly string[];
  readonly temperatureBand: 'warm' | 'neutral' | 'cool';
  readonly chromaSpread: number;
  readonly hueHistogram12: readonly number[];
  readonly meanLuminance: number;
  readonly p5: number;
  readonly p50: number;
  readonly p95: number;
  readonly deepShadowLt40Pct: number;
  readonly highlightGt200Pct: number;
  readonly dHashHex64: string;
  readonly aHashHex64: string;
  readonly edgeGrid3x3: readonly number[];
  readonly negativeSpaceRatio: number;
  readonly laplacianSharpness: number;
  readonly computeDurationMs: number;
}

export interface SidecarElementAnnotation {
  readonly elementIndex: number;
  readonly style?: string;
  readonly background?: string;
}

export interface SidecarExtractionMetadata {
  readonly elements: readonly SidecarElementAnnotation[];
  readonly characters: readonly string[];
  readonly costumes: readonly string[];
  readonly locations: readonly string[];
  readonly timeOfDay: string | null;
  readonly season: string | null;
  readonly composition: string | null;
}

export interface VisionModelCapability {
  readonly provider: VisionProviderId;
  readonly modelId: string;
  readonly installed: boolean;
  readonly supportsVision: boolean;
  readonly supportsStructuredJson: boolean;
  readonly notes?: string;
}

export interface VisionStatusResponse {
  readonly asyncQueueSupported: boolean;
  readonly sampledAt: string;
  readonly capabilities: readonly VisionModelCapability[];
}

export interface HarvestObservation {
  readonly observationId: string; // fresh crypto.randomUUID() per execution
  readonly contentHash: string;
  readonly extractorId: string;
  readonly provider: VisionProviderId;
  readonly modelId: string;
  readonly promptVersion: string;
  readonly createdAt: string;
  readonly inputMeta: {
    readonly mimeType: string;
    readonly sentWidth: number;
    readonly sentHeight: number;
    readonly byteLength: number;
  };
  readonly inferenceParams: {
    readonly promptHash: string;
    readonly temperature: number;
    readonly think: boolean;
    readonly numPredict: number;
  };
  readonly tokenUsage: {
    readonly promptTokens: number | null;
    readonly evalTokens: number | null;
  };
  readonly loadDurationMs: number | null;
  readonly inferenceDurationMs: number;
  readonly captionPayload: IdeogramCaptionPayload | null; // IdeogramTextToImageCaption | IdeogramInstructionCaptionEnvelope | null
  readonly outputKind: 't2i-caption' | 'instruction-caption' | 'unstructured';
  readonly sidecar: SidecarExtractionMetadata;
  readonly rawText: string;
  readonly validationErrors: readonly string[];
}

export interface VisionProgressEvent {
  readonly phase: VisionJobPhase;
  readonly tokensGenerated: number;
  readonly bisectCount: number;
  readonly elapsedMs: number;
}

export interface SingleImageExtractionRequest {
  readonly provider: 'ollama-chat' | 'comfyui-magic-prompt';
  readonly modelId: string;
  readonly contentHash: string;
  readonly imageBytes: Uint8Array;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly promptTemplate?: string;
  readonly promptVersion: string;
  readonly temperature?: number;
  readonly think?: boolean;
  readonly numPredict?: number;
  readonly allowFallback?: false;
}

export interface BatchComparisonRequest {
  readonly provider: 'ollama-chat';
  readonly modelId: string;
  readonly images: readonly {
    readonly imageId: string;
    readonly label: string; // '[IMG_1]'..'[IMG_6]'
    readonly imageBytes: Uint8Array;
    readonly mimeType: string;
  }[];
  readonly promptTemplate?: string;
  readonly promptVersion: string;
  readonly temperature?: number;
  readonly think?: boolean;
  readonly numPredict?: number;
  readonly allowFallback?: false;
}

export interface BatchComparisonResult {
  readonly modelId: string;
  readonly bisectCount: number;
  readonly loadDurationMs: number | null;
  readonly inferenceDurationMs: number;
  readonly entityLinks: readonly {
    readonly label: string;
    readonly kind: 'character' | 'costume' | 'location' | 'text';
    readonly imageIds: readonly string[];
  }[];
  readonly uncomparedPairs: readonly (readonly [string, string])[];
  readonly rawText: string;
}

export interface CandidateConfirmationRequest {
  readonly provider: 'ollama-systemone';
  readonly modelId: string;
  readonly items: readonly {
    readonly pairId: string;
    readonly imageId: string;
    readonly queryLabel: string;
    readonly kind: 'character' | 'costume' | 'location' | 'text';
    readonly imageBytes: Uint8Array;
    readonly mimeType: string;
  }[];
  readonly allowFallback?: false;
}

export interface CandidateConfirmationResult {
  readonly modelId: string;
  readonly loadDurationMs: number | null;
  readonly inferenceDurationMs: number;
  readonly outcomes: readonly {
    readonly pairId: string;
    readonly imageId: string;
    readonly queryLabel: string;
    readonly kind: string;
    readonly confirmed: boolean | null;
    readonly confidence: number | null;
    readonly error?: string;
  }[];
}

export interface VisionQueuedJobSummary {
  readonly jobId: string;
  readonly runId?: string;
  readonly operation: 'extract' | 'compare' | 'confirm';
  readonly provider: VisionProviderId;
  readonly modelId: string;
  readonly imageCount: number;
  readonly phase: VisionJobPhase;
  readonly tokensGenerated: number;
  readonly bisectCount: number;
  readonly elapsedMs: number;
  readonly position: number | null;
  readonly enqueuedAt: string;
  readonly completedAt?: string;
  readonly errorCode?: VisionExtractionErrorCode;
}

export interface VisionQueueSnapshot {
  readonly asyncQueueSupported: boolean;
  readonly daemonVram: {
    readonly ollamaModels: readonly {
      readonly model: string;
      readonly sizeVramBytes: number;
      readonly expiresAt: string;
    }[];
    readonly comfyRunningCount: number;
    readonly comfyPendingCount: number;
    readonly sampledAt: string;
  };
  readonly running: VisionQueuedJobSummary | null;
  readonly pending: readonly VisionQueuedJobSummary[];
  readonly completedBuffer: readonly VisionQueuedJobSummary[];
  readonly queuedBytes: number;
}

export interface HarvestEvalFixtureEntry {
  readonly fixtureId: string;
  readonly filename: string;
  readonly contentHash: string;
  readonly isPlaceholderHash: boolean;
  readonly normalizedWidth: number;
  readonly normalizedHeight: number;
  readonly licenseNote: string;
  readonly expectedPalette: readonly string[];
  readonly groundTruthBoxes: readonly {
    readonly type: 'obj' | 'text';
    readonly bbox: readonly [number, number, number, number];
    readonly desc: string;
    readonly text?: string;
    readonly colorPalette?: readonly string[];
  }[];
  readonly groundTruthSidecar: Omit<SidecarExtractionMetadata, 'elements'>;
  readonly entityClusters: readonly {
    readonly clusterId: string;
    readonly kind: 'character' | 'costume' | 'location' | 'text';
    readonly label: string;
  }[];
}

export interface HarvestEvalFixtureManifest {
  readonly manifestVersion: 1;
  readonly fixtures: readonly HarvestEvalFixtureEntry[];
}

export interface VisionExtractorAdapter {
  probeCapabilities(timeoutMs?: number): Promise<readonly VisionModelCapability[]>;
  extractSingle(
    req: SingleImageExtractionRequest,
    signal?: AbortSignal,
    onProgress?: (event: VisionProgressEvent) => void,
  ): Promise<HarvestObservation>;
  compareBatch(
    req: BatchComparisonRequest,
    signal?: AbortSignal,
    onProgress?: (event: VisionProgressEvent) => void,
  ): Promise<BatchComparisonResult>;
  confirmCandidates(
    req: CandidateConfirmationRequest,
    signal?: AbortSignal,
    onProgress?: (event: VisionProgressEvent) => void,
  ): Promise<CandidateConfirmationResult>;
}
```

All failure responses return non-`2xx` HTTP statuses with `{ code: VisionExtractionErrorCode, message, provider, modelId }` because `allowFallback` defaults to `false`.

#### Process-Global Local Queue Manager (`src/server/vision-queue.ts`)

*   **Singleton Residency Across Vite Reloads:** Stores the active `VisionQueueManager` on `globalThis.__ideogramVisionQueue` with a schema version stamp so `vite.config.ts:54` shares one live queue across requests and MPA navigations without a separate daemon. On HMR schema version mismatch, the manager drains or aborts running jobs before replacing the singleton. It also exports `resetProcessVisionQueueForTests()`. When `enableAsyncVisionQueue` is `false` (hosted serverless deployments), `asyncQueueSupported` is `false` and enqueue calls return HTTP `501` (`queue_unavailable`).
*   **Bounded In-Memory Phase 1 Limits:** Holds pending `Uint8Array` payloads in bounded memory (deferring `os.tmpdir()` binary staging, startup temp-dir sweepers, and disk recovery journals to Phase 2). Caps: `<= 64` pending jobs (`HTTP 429` `queue_full`), `<= 128 MB` `queuedBytes` across pending + running + `completedBuffer` (`HTTP 507` `storage_full`), freeing input bytes upon job completion/failure/cancellation. Caps `completedBuffer` at `<= 128` terminal jobs or `30 min` TTL until pruned by `POST /api/vision/jobs/ack`.
*   **Single-Writer Model-Sticky FIFO Loop:** One worker drains jobs matching the currently loaded `(provider, modelId)` in FIFO order before switching weights (deferring the `8–12` job turn quantum to Phase 2). Before dispatching a job, it checks `ComfyUiClient.getQueueStatus()`; if an external ComfyUI prompt is already active, it passively waits (`1 s..4 s` exponential backoff within the job timeout). Full cross-route GPU leasing across `/api/generate`, `/api/comfy/magic-prompt`, and `/api/ollama/*` is deferred to Phase 2.
*   **Live Progress & Abort Control:** Internally, Ollama `/api/chat` runs with `stream: true` to update `phase`, `tokensGenerated`, `bisectCount`, and `elapsedMs`. Each active job holds an `AbortController`. On `DELETE /api/vision/jobs/:jobId`, active Ollama streams abort; active ComfyUI jobs delete the queued `promptId` or issue `POST /interrupt` only when `runningPromptIds` contains `promptId`, holding the worker slot (up to a `10 s` drain cap) until `promptId` exits `runningPromptIds`.

#### Local Same-Origin Vision Routes (`src/server/api-handler.ts`)

Phase 1 exposes six `/api/vision/*` endpoints (duplicate convenience endpoints `/extract`, `/compare`, `/confirm`, `?async=true`, and SSE/NDJSON streaming are omitted until a caller needs them). Mutating endpoints (`POST`/`DELETE`) reject cross-site requests with HTTP `403` when `Sec-Fetch-Site` is `'cross-site'` or when `Origin` is present and differs from the request URL's `origin`. Route matching checks `POST /api/vision/jobs/ack` **before** `matchPathParam(pathname, '/api/vision/jobs/:jobId')`.

| Endpoint | Request Encoding & Caps | Response Envelope & Behavior |
| --- | --- | --- |
| `GET /api/vision/status` | No body | `200` `VisionStatusResponse`. Probes Ollama `/api/tags` + `/api/show` (`capabilities?.includes('vision')` or `model_info` key matching `/\.vision\.|projector|mmproj/i`, `5 min` TTL cached on `globalThis.__ideogramVisionProbeCache`) over candidate tags from `OLLAMA_VISION_MODELS` (default `'qwen4:latest,qwen3.8,inkling2-mini'`), plus `ComfyUiClient.listModels()` (`supportsMagicPrompt` requires both the `Ideogram46MagicPrompt` node and MagicPrompt LoRA per `comfyui-client.ts:379`). Reuses pre-fetched `modelsStatus` inside `GET /evals`. |
| `GET /api/vision/queue` | No body | `200` `VisionQueueSnapshot`. Combines cached (`750 ms` TTL on `globalThis.__ideogramVisionProbeCache`, `800 ms` upstream fetch timeout) Ollama `GET /api/ps` and `ComfyUiClient.getQueueStatus()` data with live `running`, `pending[]`, `completedBuffer[]`, and `queuedBytes`. |
| `POST /api/vision/jobs` | `multipart/form-data` (`<= 12` parts total, `<= 10` file parts): `config` JSON (`<= 64 KB`, discriminated by `operation: 'extract' \| 'compare' \| 'confirm'`, `provider`, `modelId`, optional `runId`, `promptTemplate`, `temperature`, `think`, `numPredict`, `confirmItems`) plus `image` (`1` file `<= 6 MB` for `extract`) or `images` (`2..6` files `<= 1.5 MB` each / `<= 10 MB` total for `compare`, `1..10` files `<= 1 MB` each / `<= 4 MB` total for `confirm`, aligned to `config.imageIds`). Optional `?wait=true`. | Validates requested Ollama `modelId` against installed `/api/tags` (`404 model_not_installed`) and checks `hasValidRasterImageMagicBytes`. Async default returns **`202 Accepted`** `{ jobId, status: 'queued', position }`. With `?wait=true`, waits and returns `200` with the terminal job envelope below. |
| `GET /api/vision/jobs/:jobId` | No body | `200` `{ summary: VisionQueuedJobSummary, result?: HarvestObservation \| BatchComparisonResult \| CandidateConfirmationResult, error?: { code: VisionExtractionErrorCode; message: string; provider: VisionProviderId; modelId: string } }`. Returns `404` for unknown or ACKed IDs. |
| `DELETE /api/vision/jobs/:jobId` | No body | Cancels a pending job and drops queued bytes, or triggers `AbortController.abort()` on the active job (ComfyUI waits up to `10 s` for `promptId` exit). Returns `200` `{ jobId, status: 'cancelled' }` or `404`. |
| `POST /api/vision/jobs/ack` | JSON `{ jobIds: string[] }` | Matched before `:jobId`. Removes acknowledged terminal job entries from `completedBuffer` and returns `200` `{ removedCount: number }`. |

**`VisionExtractionErrorCode` → HTTP Status Mapping:** `invalid_image: 400`, `vision_unsupported: 400`, `model_not_installed: 404`, `payload_too_large: 413`, `malformed_json: 422`, `schema_invalid: 422`, `queue_full: 429`, `queue_unavailable: 501`, `model_unreachable: 502`, `timeout: 504`, `storage_full: 507`.

**Provider Execution Contracts (Inline Specifications):**

*   **Ollama `/api/chat` (`extractSingle` & `compareBatch`):** Sends `stream: true`, `images: [base64]`, explicit `modelId` (never defaulting to `normalizeModel`), combined JSON `format` schema `{ type: 'object', required: ['caption', 'sidecar'], properties: { caption: IdeogramTextToImageCaptionJsonSchema, sidecar: SidecarExtractionMetadataJsonSchema } }` (or `{ entityLinks }` schema for `compareBatch`), `options: { temperature: 0.1, num_predict: 2048 /* extract */ | 1536 /* compare */, num_ctx: 8192 }`, `think: false` (configurable per strategy), `keep_alive: '10m'`, and `timeoutMs: 90_000`. Converts `load_duration` and `eval_duration` from nanoseconds via `Math.round(ns / 1_000_000)`.
*   **`compareBatch` Bisection Rules:** Consumes browser-rendered `<= 512 px` margin-labeled `[IMG_1]..[IMG_6]` thumbnails (`renderLabeledComparisonThumb` in `stage0-pixel-pass.ts`; no server raster libraries exist in `package.json`). Performs full `JSON.parse` + schema validation per sub-batch (no partial-JSON truncation salvage). On parse/truncation failure, bisects `N → ceil(N/2) + floor(N/2)` stopping at floor `N = 2`, records dropped cross-half pairs in `uncomparedPairs[]`, and enforces `maxBisectDepth = 2` within a `180 s` total job deadline before failing with `malformed_json` or `timeout`.
*   **Stage 0 Shortlisting & Ollama `/v1/systemone` (`confirmCandidates`):** Shortlists candidate pairs strictly from pixel data (`0.5 * normalizedOkLabPaletteDeltaE + 0.5 * (hammingDistanceHex64(dHashA, dHashB) / 64)`, top `K = 5` neighbors per image). Sends one image per request (`src/server/ollama-client.ts:910–943`) at `concurrency = 2` and `timeoutMs = 12_000`: `{ model: modelId || 'd1-omni:2b', prompt: JSON.stringify({ candidate_label, entity_kind }), schema: { present: { type: 'boolean', instructions: '...', criteria: { true: '...', false: '...' } } } }`. Reads boolean `response.present` (and optional `confidence`, else `null`) and returns partial-success `outcomes[]`.
*   **ComfyUI `Ideogram46MagicPrompt` (`extractSingle`):** Calls `ComfyUiClient.runMagicPrompt` with a `shortPrompt` requesting a structured Ideogram JSON caption, `width`/`height` aligned to 32 from `inputMeta`, `referenceImages: [attachment]`, optional `models` override, `signal`, and `timeoutMs: 90_000`. Classifies `outputKind` by parsing trimmed JSON: object containing `'instruction_caption'` → `'instruction-caption'`; object containing `'high_level_description'` or `'compositional_deconstruction'` → `'t2i-caption'` (validated with `validateCaptionPayload`); else `'unstructured'` (`captionPayload: null`).

#### Node HTTP Bridge Hardening (`src/server/node-bridge.ts`)

*   **Scoped Streaming Body Cap (HTTP `413`):** Add optional `options?: { maxBodyBytes?: number }` to `incomingMessageToWebRequest`. Check declared `Content-Length` upfront and track cumulative chunk bytes during stream iteration, destroying/draining the request stream and throwing `PayloadTooLargeError` before `Buffer.concat` allocation when exceeded. `vite.config.ts` and `src/server/standalone.ts` pass `{ maxBodyBytes: 16 * 1024 * 1024 }` only for `/api/vision/*` requests (leaving `POST /api/generate` uncapped for multi-reference PNGs).
*   **Guarded Error Response Helper:** Export `writeBridgeErrorResponse(error, res)` returning early when `res.headersSent || res.writableEnded` is true, and otherwise writing HTTP `413` JSON `{ code: 'payload_too_large', message }` (or `500` for unexpected errors). Standard buffered `arrayBuffer()` response delivery stays unchanged (no SSE/NDJSON pass-through in Phase 1).

### 5. Phase 1 Architecture: `/evals` `harvest-extraction` Track, Fixtures & Scoring

*   **Backward-Compatible Discriminated Track (`src/state/eval-metrics.ts`):**
    *   Add optional `trackKind?: 'generation' | 'harvest-extraction'` on `EvalSuiteSpec` and `EvalRunRecord` (defaulting undefined records to `'generation'` so existing saved runs in `evals-results/` stay readable without migrating saved JSON files).
    *   Allow `'harvest'` in `EvalSuiteSpec['category']`.
    *   Expand `EvalStimulusMode` with provider-level `'ollama-vision' | 'ollama-systemone'` (reusing existing `'comfy-magic-prompt'`), paired with optional `modelId?: string` and `promptTemplate?: string` on `EvalStrategySpec`, plus `readonly modelId?: string;` on both `EvalTrialRecord` and `EvalStrategySummary`.
    *   Expand `EvalTrialRecord['status']` to `'passed' | 'failed' | 'preflight-only' | 'error' | 'skipped' | 'cancelled'`. Key `EvalTrialRecord.id`, `computeTrialCacheKey`, `summarizeEvalTrials` grouping, and `EvalSuiteBaseline` lookups by `${caseId}::${strategyId}::${modelId ?? 'default'}` when `modelId` is present. For `trackKind === 'harvest-extraction'`, count only `t.status === 'passed'` toward `passedC` (excluding `'preflight-only'`, `'skipped'`, and `'cancelled'`).
    *   Add optional `harvestAudit?: HarvestExtractionAuditMetrics` on `EvalTrialRecord` recording `fixtureId`, `batchSize`, `outputKind`, `schemaValid`, `bboxPrecision`, `bboxRecall`, `bboxF1`, `meanMatchedIoU`, `hallucinatedElementCount`, `spanningSurfaceBoxCount`, `globalPaletteDeltaE`, `ocrCharAccuracy`, `sidecarTagF1`, `cooccurrenceF1`, `d1AgreementRate`, `stage0Recall`, `bisectCount`, `activeWeightSum`, `loadDurationMs`, `inferenceDurationMs`, plus persisted diff/overlay payloads (`predictedBoxes`, `groundTruthBoxes`, `stage0Palette`, `predictedPalette`, `groundTruthPalette`, `predictedSidecar`, `groundTruthSidecar`).
*   **Git-Safe Local Fixtures (`evals-fixtures/`):**
    *   `evals-fixtures/manifests/*.json` (tracked in Git): fixture ID, raw-byte `contentHash` (`SHA-256`), EXIF-normalized dimensions, source/license note, ground-truth bounding boxes (`'obj'` and verbatim `'text'`), expected global/element hex palettes, 6-field world-building sidecar tags, and cross-image entity cluster IDs.
    *   `evals-fixtures/images/*` (gitignored, never stored in Git LFS). When disk images are absent (such as on a clean checkout), `/evals` accepts drag-and-dropped local images and binds them to manifests strictly by matching `SHA-256`.

| Endpoint | Request Encoding | Response Envelope & Error Contract |
| --- | --- | --- |
| `GET /api/evals/harvest-fixtures` | No body | `200` `{ manifestVersion: 1, fixturesDir, fixtures: readonly (HarvestEvalFixtureEntry & { availableOnDisk: boolean })[] }`. |
| `GET /api/evals/harvest-fixtures/:fixtureId/file` | No body | Resolves `await realpath(candidatePath)` against `${await realpath(imagesRoot)}${sep}`, verifies leading magic bytes and manifest `SHA-256`, sets magic-byte-derived `Content-Type` and `X-Content-Type-Options: nosniff`. Errors: `400` traversal/invalid ID, `404` missing manifest or disk file, `422` magic-byte or `SHA-256` mismatch. |

*   **Queued Model-Sticky Runner, `runId` Reattach & Truthful Accounting (`src/state/harvest-eval-runner.ts` + `src/state/ideogram-evals-store.ts`):**
    *   Group `harvest-extraction` trials by `(provider, modelId)` and submit via `POST /api/vision/jobs` (finishing one model before swapping weights). Poll `GET /api/vision/queue` + `GET /api/vision/jobs/:jobId` for live phase/token/VRAM updates.
    *   Store only active `runId` in `sessionStorage` so navigating away in the same tab keeps the local Node queue draining; returning to `/evals` reconciles live jobs from `GET /api/vision/queue` (`job.runId === activeRunId`) and saved trials from `GET /api/evals/runs`.
    *   Persist `EvalRunRecord` (`status: 'running'` → `'completed'`) incrementally after each finished trial via `POST /api/evals/runs`, and call `POST /api/vision/jobs/ack` only when the response confirms `persistedToDisk === true`.
    *   Record cold-swap `loadDurationMs` separately from warm `inferenceDurationMs`. Guard `IdeogramEvalsStore.updateCriteria` by `trackKind` so `harvest-extraction` trials evaluate `compositeScore >= criteria.minCompositeScore && (!criteria.requireSchemaValid || harvestAudit?.schemaValid === true)` instead of generation-caption character or coherency checks.
    *   Enforce `allowFallback: false` on every `harvest-extraction` request and never assign `status: 'passed'` to skipped, offline, cancelled, or unexecuted trials.
*   **Deterministic `0..100` Scoring Rubrics (Paired with `EvalScoreCheck[]` & `activeWeightSum`):**
    *   *Matching algorithm:* Greedy best-first bipartite IoU matching (sort candidate `(predIdx, gtIdx)` pairs with matching `type` by descending IoU, tie-break by `gtIdx` then `predIdx`, accept pairs with `IoU >= 0.50`).
    *   *Single-image grounding rubric (`100 pts` before missing-section re-normalization):*
        *   **Schema & validator survival (`20 pts`):** `10 pts` valid JSON parse + `10 pts` zero `validateCaptionPayload` errors when `outputKind === 't2i-caption'`. Valid `IdeogramInstructionCaptionEnvelope` (`outputKind === 'instruction-caption'`) earns `10 pts` parse/envelope survival and `0 pts` on T2I grounding sub-checks.
        *   **Bounding-box grounding (`30 pts`, active when `gtBoxes.length > 0`):** `30 * (0.7 * bboxF1 + 0.3 * meanMatchedIoU)`, minus `3 pts` per unmatched prediction with max IoU `< 0.15` (hallucination) and `3 pts` per predicted `'obj'` box matching `isSpanningSurfaceElementDesc(el.desc)` with area `> 0.55` of frame, clamped `[0, 30]`.
        *   **OKLab palette match (`15 pts`, active when `gtPalette.length > 0`):** Bidirectional symmetric mean-minimum OKLab `ΔE` (`d`), mapped linearly via `15 * clamp(1 - d / 0.20, 0, 1)` (`d = 0 → 15 pts`, `d >= 0.20 → 0 pts`).
        *   **Verbatim OCR accuracy (`15 pts`, active when GT has `type: 'text'` boxes):** Match each GT text box to its IoU-matched `'text'` prediction (`0` if unmatched), normalize (`NFKC`, trim, collapse internal whitespace, case-preserving), compute `clamp(1 - levenshtein(pred, gt) / max(1, gt.length), 0, 1)`, and multiply mean accuracy by `15`.
        *   **Sidecar world-building tag F1 (`20 pts`, active when GT populates any of the 6 core fields):** Macro-averaged token/label set F1 across active fields (`characters`, `costumes`, `locations`, `timeOfDay`, `season`, `composition`, normalized lowercase trimmed) multiplied by `20`.
    *   *Batch co-occurrence & confirmation rubric (`100 pts`):*
        *   **VLM `compareBatch` strategies:** `30 pts` JSON parse and valid image-ID attribution minus `5 pts` per `bisectCount` (clamped `[0, 30]`), plus `70 * pairwiseClusterF1` over GT recurring `(kind, clusterId)` image pairs (`uncomparedPairs` count as false negatives when positive in GT). `stage0TopKRecall` (`K = 5` nearest neighbor pairs per image) is recorded as a standalone diagnostic metric and never added to a VLM's score.
        *   **`ollama-systemone` (`d1-omni:2b`) confirmation strategies:** `20 * completedOutcomeRatio + 80 * binaryF1VsGroundTruth`.
*   **Rubric revision (v2, supersedes the point splits above where they conflict):**
    *   `schema-survival` and `batch-parse-attribution` / `confirm-completion` are **gates** (must pass; no points). Free parse points no longer inflate a trial that produced nothing.
    *   Single-image: `bbox-grounding` (30) uses recall + IoU when the fixture is `exhaustive: false`, otherwise F1 + IoU; predictions whose center lies inside a GT box are not "hallucinations". The OKLab palette check is **informational** (Stage 0 measured ΔE vs model ΔE) because models guess colors. OCR (15) and sidecar F1 (20) are unchanged; sidecar equivalence uses System 1 at confidence ≥ 0.7, matched 1:1 in descending confidence.
    *   Batch compare: composite = `100 * pairwiseClusterF1`; bisect count is informational.
    *   d1-omni: every `(cluster, image)` pair is probed with the cluster's `visualDescriptor`; composite = `100 * balancedAccuracy`. It is a presence probe against ground truth, not a verification of Compare output.
    *   `stage0TopKRecall` is now the nearest-neighbour hit rate (the old top-5 recall was always 1.0 for 2–6 images).
    *   Seeds are forwarded to Ollama and recorded; retried trials record `attempt` / `retriedFrom`.
 *   **Rubric revision (v3, prompt `p2-v2`; supersedes v2 where they conflict).** Goal: score whether an extraction carries enough to regenerate the image without pixel references, not only whether it finds boxes.
     *   *Single-image weights:* schema gate · `bbox-grounding` 25 (required boxes only; optional boxes are never penalized when missed) · `palette-global` 5 · `palette-elements` 10 · `caption-fidelity` 30 · `identity-agreement` 10 · `sidecar-tag-f1` 20 · OCR 15 (active automatically whenever a fixture has `type: "text"` boxes; Suite 9 loads fixtures dynamically from the manifest). Inactive checks re-normalize.
     *   *Named `bbox` wire object (`p2-v2`):* `EXTRACTION_FORMAT_SCHEMA` requests `bbox: { x_min, y_min, x_max, y_max }` (integers `0..1000`, X left-to-right, Y top-to-bottom) so VLMs pretrained on `xyxy` (such as `qwen4:latest` and `inkling-2-mini`) never swap axes; `classifyCaptionOutput` converts it deterministically to Ideogram's canonical `[y_min, x_min, y_max, x_max]` tuple (while remaining backward compatible with 4-tuple arrays). `ollamaChatTimeoutMs` is `120 s` for dense multi-sign OCR frames.
     *   *Palette is scored again, as measurement rather than a guess.* The VLM is told not to emit hex values. The runner injects Stage 0's global palette into `style_description.color_palette` and a center-weighted OKLab crop of each predicted box into that element's `color_palette`. `palette-global` is a pipeline regression check (the GT palette is itself Stage 0 output); `palette-elements` compares each element crop against the matched GT box palette (ΔE; a missed box scores 0). The model's own palette is kept in run metadata as `vlmPalette` / `vlmPaletteDeltaE` (diagnostic only).
     *   *Identity vs presentation.* Fixtures declare `entities[]` (`entityId`, `kind`, `visualDescriptor`, optional `identityName`, `linkAcrossImages`). Each GT box points at an entity via `entityId`. Box `desc` is name-free and describes the presentation (clothing, pose, expression, gaze, action, relation). Extraction emits `kind`, `identity` (stable, cross-image) separately from `desc` / `pose` / `expression` / `gaze` / `action` / `relation` (per-image).
     *   *`caption-fidelity`:* every atomic GT `mustMention` phrase (per box, plus fixture `sceneMustMention`) is checked against the matched predicted element's text (lexical first, then System 1 `attribute` containment using `{ caption_text, target_attribute }` state keys). A missed box searches the whole caption at half credit. `identity-agreement` asks System 1 (`{ predicted_subject, ground_truth_subject }`) whether the predicted `identity` and GT `visualDescriptor` describe the same entity. Both use the same confidence threshold (`0.70`) as the sidecar check.
     *   *Draft `mustMention`.* `mustMentionStatus: 'draft'` marks unreviewed phrases; once verified against the frames, flip to `'reviewed'`.
     *   *Batch:* composite = `85 * pairwiseClusterF1 + 15 * linkKindAccuracy`. Kind-mismatched links (right images, wrong kind) count as linked for F1 and are scored by the kind check. d1-omni stays a presence probe (`100 * balancedAccuracy`).
     *   *System 1 batching:* the post-run pass sends sidecar, `attribute` and `identity` pairs together in requests of at most `MAX_SIDECAR_PAIRS_PER_REQUEST` (200); the route returns 413 above that instead of silently truncating. Results are stored in run metadata (`fidelityUnits`, `identityUnits`, `kindMismatches`, `promptVersion`) and not shown as separate UI.
     *   Runs scored under v1/v2 or `p2-v1` are not directly comparable to `p2-v2` and should be treated as references.
*   **Model-Identity Persistence (`src/server/eval-results-storage.ts`):** Write trial stems as `${sanitizeSegment(trial.caseId)}__${sanitizeSegment(trial.strategyId)}${trial.modelId ? `__${sanitizeSegment(trial.modelId)}` : ''}__trial-${trial.trialIndex}_seed-${trial.seed}` so multi-model and `N > 1` multi-trial runs within the same run folder never collide. Append an 8-hex hash suffix in `sanitizeSegment` when raw input exceeds 80 chars, and derive `diskPath`/`diskImagePath` from `basename(this.rootDir)` rather than hardcoding `'evals-results'`. (`listRuns` continues reading `summary.json`.)
*   **Workbench UI (`src/components/ideogram-evals-app.ts` + `src/components/ideogram-evals-harvest-panel.ts`):**
    *   Render the track filter as `<en-toggle-group joined>` (`'all' | 'generation' | 'harvest-extraction'`, defaulting to `'all'`). Update both stimulus `<en-select>` controls (`lines 790–806`, `1631–1648`) with `'ollama-vision'` and `'ollama-systemone'` plus a model `<en-select>` / custom `<en-text-field>` populated from `visionStatus.capabilities` (keeping existing `'generation'` preset labels untouched).
    *   Surface an `aria-live="polite"` live `/api/vision/queue` status strip (resident Ollama VRAM models, ComfyUI queue counts, active job phase, `tokensGenerated`, pending count, and Cancel control).
    *   Plot normalized `0..100` series (`avgCompositeScore`, `bboxF1 * 100`, `sidecarTagF1 * 100`, `cooccurrenceF1 * 100`) in `<en-chart>` via a metric-series selector, and display non-percentage diagnostics (`OKLab ΔE`, `loadDurationMs`, `inferenceDurationMs`, `bisectCount`, `hallucinatedElementCount`) in the strategy comparison table.
    *   Extend the Trial Inspect `<en-drawer>` with thumbnail-scoped `.inspect-bbox-stage` SVG bbox wireframe overlays (`pointer-events: none` over `<ideogram-expandable-image>` so its hover Expand button opens the full-window source image modal), Stage 0 vs. VLM `<ideogram-color-strip>` diffs (registered inside `src/components/define-evals.ts`), sidecar tag diffs, and editable extraction prompt variants. Disable `#openTrialInSurface` (`Open in Canvas / Form / Boards`) with an explanatory tooltip whenever `harvestAudit?.outputKind !== 't2i-caption'` or `!trial.compiledPrompt`.
    *   Add extraction metrics, cold-vs-warm timing, and bisect count explanations inside `? Config Guide`.

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A1: Client-Tab-Driven Queue with Read-Only `/api/vision/queue`

*   **Pros:** Zero server-side job memory, zero `completedBuffer` ACK draining, and stateless parity on Netlify Functions.
*   **Cons:** Clicking `<ideogram-surface-nav>` in this multi-page app (`evals.html`, `harvest.html`, `boards.html`, `generations.html`) unloads the document and aborts open `fetch` streams, halting 15–30 minute runs.
*   **Decision:** Rejected. Local execution uses a single process-global Node queue (`globalThis.__ideogramVisionQueue`, returning HTTP `501` `queue_unavailable` when `enableAsyncVisionQueue` is `false` on serverless hosts) so runs survive MPA navigation across tabs.

### Alternative A2: Pure Client Queue Without `/api/vision/queue`

*   **Pros:** No new server queue routes or daemon-probe caching.
*   **Cons:** Hides Ollama `GET /api/ps` VRAM residency, ComfyUI `GET /queue` activity, and live token generation counts during `10–40 s` calls, and cannot serialize single-GPU work across open studio tabs.
*   **Decision:** Rejected in favor of `GET /api/vision/queue` backed by `globalThis.__ideogramVisionQueue`.

### Alternative B1: Full 4-Phase Implementation Specs Upfront

*   **Pros:** Maps every cross-surface file on paper before writing code.
*   **Cons:** Bakes unmeasured VLM bounding-box accuracy, `Ideogram46MagicPrompt` reference-image behavior, VRAM swap latency, and batch sizes into Phases 2–4 specs that go stale while Phase 1 executes.
*   **Decision:** Rejected. Combining an umbrella Phase 1–4 boundary contract with a Phase 1–only implementation plan defers Phase 2–4 file plans until empirical Phase 1 results arrive.

### Alternative B2: Isolated Phase 1 Spec Without Cross-Phase Boundaries

*   **Pros:** Shorter initial specification document.
*   **Cons:** Without locked media-tier, ownership, and sidecar invariants, Phase 1 risks throwaway adapter and pixel shapes that Phase 2 has to rewrite.
*   **Decision:** Rejected in favor of defining cross-phase invariants in `Technical Plan §2`.

### Alternative C: Single Monolithic `/evals` Phase

*   **Pros:** Touching `/evals` once avoids revisiting evaluation suites in Phase 4.
*   **Cons:** Either blocks `/harvest` UI behind deep multi-image ontology and cutout benchmarks that have no user-curated ground truth yet, or forces building `/harvest` UI before selecting a working local VLM.
*   **Decision:** Rejected. Two-stage `/evals` keeps per-stage run counts small, front-loads foundational VLM and prompt selection in Phase 1, and defers deep entity clustering and `ReferenceMultiLatent` crop-fidelity tests to Phase 4.

### Alternative D: Multi-Image VLM Megabatches for Bounding-Box Grounding & OCR

*   **Pros:** Amortizes system-prompt tokens across many images in one `/api/chat` request.
*   **Cons:** Causes cross-image `[y_min, x_min, y_max, x_max]` attribution bleed, `num_predict` JSON truncation, and total batch loss on `JSON.parse` failure.
*   **Decision:** Rejected. Single-image grounding (`1` `mid_1024` image per call while keeping one model hot in VRAM) protects bounding-box and OCR accuracy, while relational comparisons stay limited to `2–6` `<= 512 px` margin-labeled thumbnails with strict full-JSON parsing and bisect-on-failure (`N → ceil(N/2) + floor(N/2)`, floor `N = 2`, `maxBisectDepth = 2`).

### Alternative E: Extend `src/server/ollama-client.ts` Instead of Adding a Separate `VisionExtractorAdapter`

*   **Pros:** Reuses existing internal HTTP request helpers inside `ollama-client.ts`.
*   **Cons:** `src/server/ollama-client.ts` is already 3,082 lines of text-only prompt logic that defaults to `normalizeModel` (`qwen4:latest`), forces `think: false`, and uses synthetic HTTP `200` fallbacks (`allowFallback !== false`), which would mask offline/broken models and pollute `/evals` scores.
*   **Decision:** Rejected. Isolating `VisionExtractorAdapter` in `src/server/vision-extractor.ts` with `allowFallback: false` keeps existing text callers untouched and guarantees truthful benchmark failures.

### Alternative F: Pure DOM/CSS Pasteboard or Pure WebGPU UI Pasteboard (Phase 2 Boundary)

*   **Pros:** Pure DOM/CSS reuses existing `<ideogram-board-canvas>` card markup directly; pure WebGPU draws the entire stage inside a single `<canvas>` pass.
*   **Cons:** Pure DOM/CSS mounts hundreds of card subtrees when zoomed out, hitches during continuous pinch-zoom re-rasterization, and lacks WGSL pixel-inspection shaders. Pure WebGPU UI sacrifices `@en-reve/*` Lit SSR and native ARIA/keyboard accessibility, and naive full-resolution uploads consume `~6.4 GB` VRAM alongside Ollama and ComfyUI.
*   **Decision:** Rejected. Phase 2 adopts the Hybrid WebGPU Image Plane (bounded `~90–150 MB` mipmapped `thumbs` atlas + `4–8` slot high-res LRU + `Canvas2D` fallback) paired with a synchronized `@en-reve/*` JIT DOM overlay.

### Alternative G: Bump Shared `ideogram-studio-workspace` IndexedDB `DB_VERSION` (`2 → 3`) (Phase 2 Boundary)

*   **Pros:** Keeps all browser persistence under a single IndexedDB database name.
*   **Cons:** `openWorkspaceDb()` (`src/state/workspace-storage.ts:274–346`) lacks `onversionchange`, caches `null` permanently on `onblocked`, and falls back to `localStorage` where Blobs serialize as `{}`. Bumping `DB_VERSION` risks cross-tab deadlocks, `VersionError` rollback failures, and Blob quota churn against existing boards and prompts.
*   **Decision:** Rejected. Dedicated `ideogram-harvest-v1` isolates content-addressed Blobs and additive stores while `workspace-storage.ts` receives only `onversionchange`/retry hardening.

### Alternative H1: Rename Boards Pro's `"Harvest"` Button or Force Navigation

*   **Pros:** Renaming avoids verb overlap; immediate navigation jumps straight to the moodboard.
*   **Cons:** Renaming splits one user concept into two verbs; forced navigation pulls creators out of active canvas work and risks unloading ComfyUI weights if extraction runs eagerly.
*   **Decision:** Rejected. Unified `"Harvest"` opens an in-situ `<ideogram-harvest-drawer>` (zero-GPU Stage 0, opt-in Vision Pass, and non-navigating `"Send to /harvest Board"`).

### Alternative H2: Fold `/harvest` into `/boards` or Omit from `<ideogram-surface-nav>`

*   **Pros:** Avoids a new SSR route and avoids 5-pill narrow-viewport crowding in `<ideogram-surface-nav>`.
*   **Cons:** Conflicts with the standalone moodboard requirement and hides a primary studio surface from navigation.
*   **Decision:** Rejected. `/harvest` joins `<ideogram-surface-nav>` in Phase 2 sharing extracted viewport and pasteboard primitives (with its `Pro` lens toggle hidden/disabled until Phase 5).

### Alternative I: Upfront Background-Removed Cutouts or ComfyUI Re-Rendered Reference Plates

*   **Pros:** Removes background clutter before feeding element crops into `ReferenceMultiLatent`.
*   **Cons:** Adds segmentation or diffusion compute per element before benchmarks show raw crops fail, and re-rendering risks drifting away from the source reference's face, costume, or material details.
*   **Decision:** Rejected. Start with raw bounding-box crops backed by a versioned `HarvestCropRecipe` (adding `CropQualityReport` in Phase 2/4), deferring cutouts or re-renders until Phase 4 `/evals` shows they are necessary.

### Alternative J1: Silent Entity Auto-Merging or Mutable Extraction Rows

*   **Pros:** Fewer manual confirmation clicks and fewer database tables.
*   **Cons:** Auto-merging silently conflates distinct characters or locations across lighting changes; mutating extraction rows overwrites user renames/merges on model re-runs.
*   **Decision:** Rejected. Keep observations immutable with explicit `tentative`/`confirmed`/`rejected` entity triage.

### Alternative J2: Coordinate-Mutating Filter Reflow or Live `d1-omni:2b` Image Search

*   **Pros:** Eliminates a separate virtual lens layer and enables live VLM similarity queries.
*   **Cons:** Reflowing `(x, y)` coordinates scrambles spatial memory and undo history; running live `d1-omni:2b` calls per image-search query scales poorly across 50–300 cards.
*   **Decision:** Rejected. Keep filter/sort views as pure `Signal.Computed` lenses over persisted `(x, y)` coordinates, and drive `"Search by image"` with local OKLab + `dHash` visual fingerprints unless a dedicated embedding model is explicitly approved.

### Alternative K1: Ship `/harvest` and `/harvest-pro` Together

*   **Pros:** Avoids hiding the `Pro` toggle on `/harvest` in Phase 2.
*   **Cons:** Building `/harvest-pro` before Phase 4 eval learnings doubles UI maintenance prematurely.
*   **Decision:** Rejected. Defer `/harvest-pro` to Phase 5 after Phase 4 completes.

### Alternative K2: Commit Third-Party Moodboard Fixtures to Git LFS

*   **Pros:** Makes fresh checkouts self-contained without local fixture placement.
*   **Cons:** Creates copyright/licensing exposure and permanent binary repository growth.
*   **Decision:** Rejected. Keep fixture images gitignored locally while tracking only `SHA-256` and ground-truth manifests in Git.

--------------------------------------------------------------------------------

## Non-Functional Requirements

### Security, Credentials & Ingest Hygiene

*   **Server-side credentials only:** All vision requests run through same-origin `/api/vision/*` endpoints reading `OLLAMA_BASE_URL`, `OLLAMA_API_KEY`, and `COMFYUI_*` from server environment variables so browser clients never reach `127.0.0.1:11434` directly or expose tokens (`AGENTS.md`).
*   **Cross-origin CSRF guard & allowlisting:** Mutating `/api/vision/*` (`POST`/`DELETE`) endpoints reject requests with HTTP `403` when `Sec-Fetch-Site` is `'cross-site'` or when `Origin` is present and differs from the request URL's `origin`. Requested Ollama `modelId` values are validated against installed `/api/tags` names (`404 model_not_installed`), and multipart requests enforce part-count and `config`-size bounds (`§4`).
*   **Strict input and fixture validation:** Reject raw SVG payloads and validate leading image magic bytes on both uploads and disk reads. Never fetch arbitrary pasted URLs server-side (SSRF risk). In `GET /api/evals/harvest-fixtures/:fixtureId/file`, verify `realpath` containment with trailing `path.sep`, manifest `SHA-256`, magic-byte `Content-Type`, and `X-Content-Type-Options: nosniff`. Generate job and observation IDs with `crypto.randomUUID()`, not `Math.random()`.
*   **Fixture licensing hygiene:** Keep `evals-fixtures/images/*` gitignored locally; commit only `evals-fixtures/manifests/*.json` metadata and ground-truth labels.

### Performance, Latency & Resource Bounds

*   **Stage 0 budget:** Main-thread async pixel/fingerprint pass targets `< 20 ms/image` for pure pixel-buffer compute on a `<= 256×256` RGBA8 buffer on desktop Apple Silicon or modern x86_64 hardware (separate from `~30–120 ms` decode/encode), with zero browser globals at module import time.
*   **HTTP bridge & queue limits:** Scoped `/api/vision/*` `16 MB` body cap (`PayloadTooLargeError`, HTTP `413` before `Buffer.concat`) and bounded in-memory queue limits (`pending`, `queuedBytes`, `completedBuffer`, TTL, timeouts, and bisect depth) follow the single source of truth defined in `Technical Plan §4`.
*   **Per-model VRAM discipline:** Single-writer model-sticky FIFO draining avoids concurrent Ollama and ComfyUI weight loads within the queue; Ollama `/api/chat` runs with `stream: true` for live `tokensGenerated` progress and `AbortController` cancellation, while ComfyUI cancellation waits up to `10 s` for `promptId` exit before releasing the worker slot.

### Risks & Mitigations

| Risk | Affected Phases | Mitigation |
| --- | --- | --- |
| Ollama / ComfyUI VRAM weight-swap evictions and timeouts (`10–40 s/image`) | Phases 1–4 | Single-writer model-sticky FIFO draining in `VisionQueueManager`; passive wait on active external ComfyUI `/queue` jobs in Phase 1; cross-route GPU lease arbiter + measured `keep_alive: 0` / `/free` handoffs in Phase 2. |
| Phase 1 in-memory queue volatility across Node restarts or tab closes | Phase 1 | Incremental `POST /api/evals/runs` persistence after every finished trial (ACKing `completedBuffer` only when `persistedToDisk === true`); `os.tmpdir()` binary staging, recovery journal, and IndexedDB replay in Phase 2. |
| Dual-DB (`ideogram-studio-workspace` + `ideogram-harvest-v1`) and WebGPU/DOM focus-sync complexity | Phase 2 | Keep `ideogram-studio-workspace` v2 unmodified in Phase 1, add `onversionchange` + retryable open promise in Phase 2, and treat `Canvas2D` fallback + ARIA focus proxies as required Phase 2 deliverables. |
| Silent entity-naming drift across VLM outputs polluting cross-image matching | Phases 1–4 | Evaluate normalized label/tag F1 in Phase 1 `/evals` first; keep `HarvestObservation` immutable and require explicit manual `tentative`/`confirmed`/`rejected` entity triage in Phase 2. |

### Accessibility

*   Phase 1 `/evals` additions—`<en-toggle-group joined>` track filter (`All` / `Generation` / `Harvest Extraction`), live queue status region (`aria-live="polite"`), thumbnail-scoped bounding-box SVG overlays, extraction prompt-variant editors, and the hover full-window image Expand modal—must be keyboard-navigable with explicit ARIA roles/labels and covered by Playwright accessibility checks (`AGENTS.md`).

### Rollout, Backward Compatibility & Rollback

*   **Additive `/evals` schema:** Optional `trackKind?: 'generation' | 'harvest-extraction'` defaults legacy suites and saved runs to `'generation'`. `eval-results-storage.ts` writes `trial-${trialIndex}` and optional `modelId` stems while `listRuns` keeps reading `summary.json`.
*   **Zero disruption to existing paths:** `src/server/ollama-client.ts` receives zero modifications and `ideogram-studio-workspace` IndexedDB v2 remains unmodified in Phase 1. Phase 1 changes can be reverted directly in Git without data migration.
*   **Serverless graceful degradation:** On hosts without a persistent local Node process (`enableAsyncVisionQueue: false` in `netlify/functions/api.mts`), `GET /api/vision/status` reports `asyncQueueSupported: false` and async queue endpoints return HTTP `501` (`queue_unavailable`).

--------------------------------------------------------------------------------

## Additional Resources

*   Ideogram 4.6 Dev schema rules: [SKILL.md](../../.agents/skills/ideogram-diffusionbear/SKILL.md)
*   ComfyUI Ideogram 4.6 workflows: [comfyui-ideogram-workflows.ts](../../src/server/comfyui-ideogram-workflows.ts)
*   Existing local-Node disk persistence: [eval-results-storage.ts](../../src/server/eval-results-storage.ts)
*   Note on repo doc drift: `AGENTS.md` still cites DiffusionBear (`127.0.0.1:8001`), whereas `README.md:86` and `src/server/api-handler.ts:189` default to ComfyUI (`127.0.0.1:8188`).

## Future Improvements

*   **Phase 2 (`/harvest` Spatial Workbench & Platform Hardening):** Standalone `harvest.html` SSR page in `<ideogram-surface-nav>`, dedicated `ideogram-harvest-v1` IndexedDB with `completedBuffer` ACK drain and reconnect replay, Stage 0 Web Worker wrapper (`stage0-worker.ts`), PNG `tEXt`/`iTXt` chunk recovery parser, `evaluateBBoxCropQuality` / `CropQualityReport` badges, shared 2D Viewport Controller + Hybrid WebGPU/JIT-DOM pasteboard, WGSL trilinear mipmaps on `WebGpuStageRenderer`, in-situ `<ideogram-harvest-drawer>`, plus three deferred queue/GPU upgrades from Phase 1 review: (a) cross-route single-GPU lease/arbiter coordinating `/api/vision/*`, `/api/generate`, `/api/comfy/magic-prompt`, and `/api/ollama/*` with measured `keep_alive: 0` / ComfyUI `/free` weight handoffs, (b) `os.tmpdir()` binary upload staging with a lightweight job recovery journal for 50–300 image batches, and (c) adaptive model-wave / fairness scheduling calibrated from Phase 1's measured cold-load `loadDurationMs` vs. warm `inferenceDurationMs` ratios.
*   **Phase 3 (Expanded `/elements`):** Shared asset-kind registry, memoized catalog index, unified element fingerprinting, `entityId` reverse provenance for `composition`, `costume`, `character`, `location`, `time_of_day`, `season`, and deferred scope-expansion sidecar tags (`cameraOptics`, `lightingRig`, `weatherAtmosphere`, `materialsPatina`, `spatialPortals`, `poseActionProps`, `diegeticSignage`).
*   **Phase 4 (Deep Clustering & Reference Fidelity):** Multi-image ontology clustering evals using user-curated Phase 2/3 ground truth, `ReferenceMultiLatent` crop-vs-cutout-vs-re-render benchmarks, and `/harvest` default refinements.
*   **Phase 5 (`/harvest-pro` & Backend Spec):** Pro spatial experience, dedicated persistent server backend for projects beyond 250–300 local images, and recursive JSON-in-JSON prompt dispersion (`flattenSceneGraphToIdeogramDraft`).

--------------------------------------------------------------------------------

## Detailed Implementation Plan

This plan enumerates **only Phase 1 files** (`12` created, `17` modified, `0` deleted), partitioned into three buildable and testable milestones (**1A**, **1B**, **1C**). Phases 2–4 (`/harvest` UI, `ideogram-harvest-v1` IndexedDB, Hybrid WebGPU/JIT-DOM pasteboard, `<ideogram-harvest-drawer>`, expanded `/elements` world-building seed types, and deep clustering/cutout evaluations) receive separate implementation specs after Phase 1 benchmarks complete and are confirmed by the user.

### Milestone 1A — Contracts, OKLab/Stage 0 & Scoring

#### 1. `./src/schema/harvest-types.ts` (Create)

*   **Type / Scope:** Shared SSR-safe TypeScript schema and pure projection module.
*   **Rationale:** Provides a single contract consumed by browser Stage 0, server vision adapters, the process-global queue, `/evals` scoring, and future Phase 2–4 surfaces without pulling Node filesystem imports into browser bundles or leaking non-schema keys into Ideogram captions.
*   **Proposed Changes:** Define every Phase 1 interface specified in `Technical Plan §4` (`HarvestTierName`, `HarvestCropRecipe`, `Stage0PixelReport`, `SidecarElementAnnotation`, `SidecarExtractionMetadata`, `HarvestObservation` with `IdeogramCaptionPayload | null`, `inputMeta`, `inferenceParams`, `tokenUsage`, and fresh `crypto.randomUUID()` `observationId`, `VisionProviderId`, `VisionJobPhase`, `VisionExtractionErrorCode`, `VisionModelCapability`, `VisionStatusResponse`, `VisionQueuedJobSummary` with `runId?`, `VisionQueueSnapshot` with `queuedBytes`, `VisionProgressEvent`, `SingleImageExtractionRequest`, `BatchComparisonRequest`, `BatchComparisonResult`, `CandidateConfirmationRequest`, `CandidateConfirmationResult`, `VisionExtractorAdapter`, `HarvestEvalFixtureEntry`, and `HarvestEvalFixtureManifest`). Export `hasValidRasterImageMagicBytes(bytes)` accepting PNG, JPEG, WebP, GIF, BMP, and ISO-BMFF `ftyp` `avif`/`avis` (byte offset `4..11`) while rejecting raw SVG payloads. Export pure `projectExtractionToIdeogramDraft(observation, baseDraft)` delegating to `hydrateDraftFromRawCaptionJson` (`src/form/ideogram-form-codec.ts`): return `baseDraft` unchanged when `captionPayload` is `null`; populate `operation: 'edit'` instruction fields while keeping `baseDraft.generation` and `baseDraft.attachments` when `outputKind === 'instruction-caption'`; and for `outputKind === 't2i-caption'`, match elements against `baseDraft.caption.elements` by `(type, normalized text || desc, bbox IoU >= 0.85)` to preserve `ElementFormDraft.typography` and `sourcePaletteItemId`.

#### 2. `./src/form/ideogram-form-codec.ts` (Modify)

*   **Type / Scope:** Form codec reuse hook.
*   **Rationale:** Reuses existing JSON-to-`IdeogramFormDraft` hydration instead of maintaining a parallel mapper in `src/schema/harvest-types.ts`.
*   **Proposed Changes:** Export `hydrateDraftFromRawCaptionJson` (`lines 271–404`) with an optional `baseElements?: readonly ElementFormDraft[]` parameter used to preserve `typography` and `sourcePaletteItemId` on matching elements.

#### 3. `./src/state/prompt-coherency.ts` (Modify)

*   **Type / Scope:** Shared spanning-surface classifier export.
*   **Rationale:** Reuses existing `SPANNING_SURFACE_PHRASES`, `SPANNING_HEAD_NOUNS`, and `DISCRETE_WALL_OBJECT_NOUNS` (`lines 286–330`) so `/evals` bounding-box penalties stay aligned with `/canvas` and `/boards` coherency checks.
*   **Proposed Changes:** Export `isSpanningSurfaceElementDesc(desc: string): boolean`.

#### 4. `./src/harvest/oklab-color.ts` (Create)

*   **Type / Scope:** Pure SSR-safe perceptual color and structural fingerprint math module.
*   **Rationale:** Provides perceptual OKLab palette extraction clamped to Ideogram validator limits (`<= 16` global, `<= 5` element crop) and zero-LLM similarity fingerprints for Stage 0 and `/evals` alongside existing `src/canvas/palette-extractor.ts:29`.
*   **Proposed Changes:** Reuse `normalizeHexColor` (`src/schema/ideogram-validator.ts:95`) and implement pure pixel-buffer helpers on `Uint8ClampedArray` / `Uint8Array`:
    *   Deterministic farthest-point OKLab `k`-means (`maxIterations = 12`, post-merge `ΔE < 0.04`, skipping pixels with `alpha < 96`, `1.75×` weight inside the inner `50%` width/height box for element crops, dark-anchor shade ordered first when `deepShadowLt40Pct >= 18%`).
    *   `computeOkLabDeltaE`, color temperature band, chroma spread, and 12-bin hue histogram.
    *   Rec. 709 luminance `Y = 0.2126 * R + 0.7152 * G + 0.0722 * B` (`[0..255]`) stats (`meanLuminance`, `p5`, `p50`, `p95`, `deepShadowLt40Pct`, `highlightGt200Pct`).
    *   Row-major MSB-first 16-char lowercase hex `dHashHex64` (`9×8` horizontal `left > right`) and `aHashHex64` (`8×8` `lum >= mean`), `hammingDistanceHex64`, and `3×3` Sobel edge-density / negative-space ratio / Laplacian variance sharpness estimators.

#### 5. `./src/harvest/stage0-pixel-pass.ts` (Create)

*   **Type / Scope:** Main-thread async browser Stage 0 media decoder and derivative scaler (zero browser globals at module evaluation time; Web Worker wrapping deferred to Phase 2).
*   **Rationale:** Normalizes EXIF rotation before `[y_min, x_min, y_max, x_max]` bounding-box math, decodes JPEG/WebP/PNG/AVIF/GIF/BMP beyond `eval-image-auditor.ts`'s PNG-only limit, builds `mid_1024` and `thumb_256` tiers once per asset, and stamps margin labels for `compareBatch` in the browser (since `package.json` has no server raster libraries).
*   **Proposed Changes:**
    *   Export `Stage0DecodeError` (`code: 'invalid_image'`) and `runStage0PixelPass(blob, options?)`: validate magic bytes via `hasValidRasterImageMagicBytes`, compute raw-byte `SHA-256` via `crypto.subtle.digest`, decode once via `createImageBitmap(blob, { imageOrientation: 'from-image' })`, scale `mid_1024` (`<= 1024 px`) and `thumb_256` (`<= 256 px`) via `OffscreenCanvas` (detached `<canvas>` fallback) encoding `image/webp` at `quality = 0.86` (re-encoding `mid_1024` at `quality = 0.72` if `> 6 MB`, falling back to `image/png` only when WebP encode is unavailable), and run `./oklab-color.js` on a `<= 256×256` buffer (`< 20 ms/image` pixel-buffer target).
    *   Export `renderLabeledComparisonThumb(bitmap, label)` rendering a `<= 512 px` thumbnail with a high-contrast top-left `[IMG_1]..[IMG_6]` header bar for `compareBatch`.

#### 6. `./src/state/harvest-eval-scoring.ts` (Create)

*   **Type / Scope:** Pure SSR-safe evaluation rubric and geometry scoring module.
*   **Rationale:** Keeps `harvest-extraction` scoring separate from `eval-metrics.ts`'s generation grammar/budget checks and emits auditable `EvalScoreCheck[]` reasons plus `activeWeightSum`.
*   **Proposed Changes:** Import OKLab helpers from `../harvest/oklab-color.js`, `normalizeHexColor` from `../schema/ideogram-validator.js`, and `isSpanningSurfaceElementDesc` from `./prompt-coherency.js`. Implement `computeBBoxIoU`, greedy best-first bipartite IoU matching (`IoU >= 0.50`), `computeMeanMinPaletteDeltaE`, normalized Levenshtein verbatim OCR accuracy (`NFKC`, trim, collapse whitespace, case-preserving), macro-averaged 6-field sidecar tag F1, pairwise cluster F1, standalone `stage0TopKRecall` (`K = 5`), `scoreSingleImageHarvestTrial`, and `scoreBatchCooccurrenceHarvestTrial` using the exact formulas defined in `Technical Plan §5`.

### Milestone 1B — Vision Adapter, Process-Global Queue, Bridge Cap & API Routes

#### 7. `./src/server/comfyui-client.ts` (Modify)

*   **Type / Scope:** ComfyUI queue inspection, targeted cancellation, model override, and magic-byte reuse.
*   **Rationale:** `VisionQueueManager` needs authenticated `GET /queue` inspection and matching-`prompt_id` cancellation so it holds its single-GPU worker slot until an aborted ComfyUI job exits without interrupting unrelated `/canvas` or `/boards` renders.
*   **Proposed Changes:** Delegate `hasValidImageMagicBytes` (`lines 130–154`) to `hasValidRasterImageMagicBytes` from `../schema/harvest-types.js`. Add `getQueueStatus(): Promise<{ runningCount: number; pendingCount: number; runningPromptIds: readonly string[] }>` reusing private `#authHeaders`. Extend `runMagicPrompt` (`lines 635–697`) with optional `signal?: AbortSignal` and `models?: Partial<ComfyUiResolvedModelPair>`: on abort, delete `promptId` from `/queue` if pending or send `POST /interrupt` only when `runningPromptIds` contains `promptId`, waiting up to a `10 s` drain cap until `promptId` leaves `runningPromptIds`.

#### 8. `./src/server/vision-extractor.ts` (Create)

*   **Type / Scope:** Server-side local vision adapter implementing `VisionExtractorAdapter`.
*   **Rationale:** Isolates Ollama `/api/chat`, Ollama `d1-omni:2b` `/v1/systemone`, and ComfyUI `Ideogram46MagicPrompt` calls outside `src/server/ollama-client.ts`, avoiding forced `normalizeModel`, hardcoded `think: false`, synthetic HTTP `200` fallbacks, and all-or-nothing confirmation failures (`ollama-client.ts:2150`).
*   **Proposed Changes:**
    *   Export `VisionExtractionError` (`code`, `statusCode`, `provider`, `modelId`) and `LocalVisionExtractor` (accepting injected Ollama settings/`fetch` and `comfyClient`).
    *   Store TTL caches on `globalThis.__ideogramVisionProbeCache` so `vite.config.ts:54` handler recreation does not wipe them: `5 min` `/api/show` capability cache (`capabilities?.includes('vision')` or `model_info` key matching `/\.vision\.|projector|mmproj/i`, iterating `OLLAMA_VISION_MODELS` defaulting to `'qwen4:latest,qwen3.8,inkling2-mini'`) and `750 ms` VRAM cache (`800 ms` upstream fetch timeout) combining Ollama `GET /api/ps` and `ComfyUiClient.getQueueStatus()`.
    *   Implement `extractSingle` (`allowFallback: false`, Ollama `/api/chat` with `stream: true`, `images: [base64]`, combined `{ caption, sidecar }` JSON `format` schema, `temperature = 0.1`, `think = false` configurable, `num_predict = 2048`, `num_ctx = 8192`, `keep_alive = '10m'`, `timeoutMs = 90_000`, `Math.round(ns / 1_000_000)` conversion; or `ComfyUiClient.runMagicPrompt` with `outputKind` classification per `§4`).
    *   Implement `compareBatch` (`2..6` browser-labeled `<= 512 px` thumbs, `num_predict = 1536`, strict full `JSON.parse` + schema check without partial-JSON salvage, bisect `N → ceil(N/2) + floor(N/2)` stopping at floor `N = 2`, `uncomparedPairs[]`, `maxBisectDepth = 2`, `180 s` job deadline).
    *   Implement `confirmCandidates` (`concurrency = 2`, `timeoutMs = 12_000`, 1-image-per-request `/v1/systemone` schema per `§4`, `AbortSignal`, partial-success `outcomes[]`). Generate IDs with `crypto.randomUUID()`.

#### 9. `./src/server/vision-queue.ts` (Create)

*   **Type / Scope:** Process-global single-writer GPU queue manager for local Node execution.
*   **Rationale:** Preserves multi-minute `/evals` (and Phase 2 `/harvest`) extraction runs across MPA navigations and `vite.config.ts:54` per-request handler recreation without a separate daemon, returning HTTP `501` when `enableAsyncVisionQueue` is `false` on serverless hosts.
*   **Proposed Changes:**
    *   Export `VisionQueueManager`, `getOrCreateProcessVisionQueue(config)`, and `resetProcessVisionQueueForTests()`, backed by `globalThis.__ideogramVisionQueue` with a schema version stamp (draining or aborting running jobs on HMR version mismatch before replacing the singleton).
    *   Hold pending `Uint8Array` payloads in bounded memory (`<= 64` pending jobs → HTTP `429` `queue_full`; `<= 128 MB` `queuedBytes` → HTTP `507` `storage_full`), freeing input bytes upon terminal state and capping `completedBuffer` at `<= 128` jobs or `30 min` TTL until `acknowledgeJobs(jobIds)` runs. Tag summaries with optional `runId`.
    *   Drain jobs single-writer and model-stickily in FIFO order. Before dispatching, passively wait (`1 s..4 s` backoff within job timeout) if `ComfyUiClient.getQueueStatus()` reports active external ComfyUI work. Hold per-job `AbortController` handles so `cancelJob(jobId)` aborts active Ollama streams or triggers ComfyUI's targeted interrupt (holding the worker slot up to `10 s` for `promptId` exit).
    *   When `enableAsyncVisionQueue` is `false`, report `asyncQueueSupported: false` and throw HTTP `501` (`queue_unavailable`) on enqueue calls.

#### 10. `./src/server/harvest-fixtures-storage.ts` (Create)

*   **Type / Scope:** Local fixture manifest and gitignored image reader.
*   **Rationale:** Keeps third-party moodboard benchmark images out of Git LFS while verifying disk fixtures against tracked `SHA-256` hashes and blocking symlink/prefix path traversal.
*   **Proposed Changes:** Export `HarvestFixturesStorage` reading `evals-fixtures/manifests/*.json` (overridable via `IDEOGRAM_EVALS_FIXTURES_DIR`), reporting `availableOnDisk` flags for `evals-fixtures/images/`, resolving `await realpath(candidatePath)` against `${await realpath(imagesRoot)}${sep}`, validating magic bytes via `hasValidRasterImageMagicBytes`, verifying raw-byte `SHA-256`, and returning magic-byte-derived `Content-Type` with `400`/`404`/`422` errors per `Technical Plan §5`.

#### 11. `./src/server/node-bridge.ts` (Modify)

*   **Type / Scope:** Node HTTP ↔ Web Fetch bridge body-size hardening.
*   **Rationale:** Prevents unbounded `Buffer.concat` RAM spikes on oversized multipart vision uploads (`lines 24–33`) without regressing multi-reference `POST /api/generate` PNG uploads.
*   **Proposed Changes:** Export `PayloadTooLargeError` (`statusCode = 413`, `code = 'payload_too_large'`) and `writeBridgeErrorResponse(error, res)` (returning early if `res.headersSent || res.writableEnded`, writing HTTP `413` JSON `{ code: 'payload_too_large', message }` or `500` otherwise). Add optional `options?: { maxBodyBytes?: number }` to `incomingMessageToWebRequest`, checking declared `Content-Length` upfront and counting incoming chunk bytes during iteration (destroying/draining and throwing `PayloadTooLargeError` before `Buffer.concat` allocation). Keep standard buffered `arrayBuffer()` response delivery unchanged.

#### 12. `./vite.config.ts` (Modify)

*   **Type / Scope:** Vite dev server middleware body-cap and error handling.
*   **Rationale:** Enforces the `16 MB` cap only on `/api/vision/*` and translates `PayloadTooLargeError` into HTTP `413` JSON during `npm run dev`.
*   **Proposed Changes:** Pass `{ maxBodyBytes: 16 * 1024 * 1024 }` when `req.url` targets `/api/vision/*`, and update the `catch` block in `ideogramNetlifyEmulationPlugin` (`lines 76–78`) to call `writeBridgeErrorResponse(error, res)` for `PayloadTooLargeError` before delegating unrelated errors to `next(error)`.

#### 13. `./src/server/standalone.ts` (Modify)

*   **Type / Scope:** Standalone Node HTTP server body-cap and error handling.
*   **Rationale:** Ensures `npm start` and Playwright E2E runs enforce the same `/api/vision/*`-scoped `16 MB` cap and return HTTP `413` JSON.
*   **Proposed Changes:** Pass `{ maxBodyBytes: 16 * 1024 * 1024 }` when `req.url` targets `/api/vision/*`, and update the request `catch` block in `startIdeogramNodeServer` (`lines 252–260`) to write `PayloadTooLargeError` via `writeBridgeErrorResponse(error, res)`.

#### 14. `./src/server/api-handler.ts` (Modify)

*   **Type / Scope:** Server API route registration and `/evals` SSR bootstrap.
*   **Rationale:** Exposes the six `/api/vision/*` endpoints and two `/api/evals/harvest-fixtures*` endpoints behind same-origin routes while keeping credentials server-side.
*   **Proposed Changes:** Extend `IdeogramServerOptions` with optional `enableAsyncVisionQueue?: boolean` (default `true`), `vision`, `visionQueue`, and `harvestFixturesDir`. Inject `options?.ollama` and `comfyClient` into `LocalVisionExtractor`. Enforce `Origin` / `Sec-Fetch-Site` HTTP `403` CSRF checks on mutating `/api/vision/*` requests, multipart part/`config` bounds, installed `/api/tags` `modelId` allowlisting, and `allowFallback: false`. Register `GET /api/vision/status`, `GET /api/vision/queue`, `POST /api/vision/jobs` (`202` or `?wait=true`), **`POST /api/vision/jobs/ack` (matched before `:jobId`)**, `GET /api/vision/jobs/:jobId`, `DELETE /api/vision/jobs/:jobId`, `GET /api/evals/harvest-fixtures`, and `GET /api/evals/harvest-fixtures/:fixtureId/file` (`X-Content-Type-Options: nosniff`). Add a non-blocking `800 ms` `visionStatus` probe (`.catch(() => null)`, reusing pre-fetched `modelsStatus`) to the `GET /evals` SSR bootstrap.

#### 15. `./netlify/functions/api.mts` (Modify)

*   **Type / Scope:** Hosted Netlify Functions API entrypoint.
*   **Rationale:** Disables ephemeral in-memory async vision queues on serverless invocations so clients receive deterministic HTTP `501` (`queue_unavailable`).
*   **Proposed Changes:** Pass `{ enableAsyncVisionQueue: false }` into `createIdeogramRequestHandler` (`line 4`).

### Milestone 1C — `/evals` Runner/Panel UI, Fixtures, Docs & E2E

#### 16. `./src/state/eval-metrics.ts` (Modify)

*   **Type / Scope:** Evaluation domain types, multi-model summary math, and seeded suite catalog.
*   **Rationale:** Adds the discriminated `harvest-extraction` track and fixes multi-model grouping / `'preflight-only'` accounting without migrating saved `evals-results/` JSON files.
*   **Proposed Changes:** Export `EvalTrackKind` (`'generation' | 'harvest-extraction'`), add optional `trackKind` on `EvalSuiteSpec` and `EvalRunRecord`, allow `'harvest'` in `EvalSuiteSpec['category']`, add provider-level `'ollama-vision' | 'ollama-systemone'` to `EvalStimulusMode`, add optional `modelId` and `promptTemplate` on `EvalStrategySpec`, add `readonly modelId?: string;` to `EvalTrialRecord` and `EvalStrategySummary`, expand `EvalTrialRecord['status']` with `'skipped' | 'cancelled'`, key IDs/cache keys/`summarizeEvalTrials`/`EvalSuiteBaseline` lookups by `modelId`, count only `status === 'passed'` toward `passedC` for `harvest-extraction`, expand `HarvestExtractionAuditMetrics` per `Technical Plan §5` (including `stage0Recall`, `activeWeightSum`, and persisted overlay/diff payloads), and seed `harvest-single-grounding-v1` (`6` single-image cases comparing `ollama-vision` across `qwen4:latest`, `qwen3.8`, `inkling2-mini` plus `comfy-magic-prompt`) and `harvest-batch-cooccurrence-v1` (`3` cases testing batch sizes `2`, `4`, and `6` plus `ollama-systemone` `d1-omni:2b` confirmation).

#### 17. `./src/server/eval-results-storage.ts` (Modify)

*   **Type / Scope:** Disk persistence manager for `evals-results/`.
*   **Rationale:** Prevents intra-run overwrites across multi-model and `N > 1` multi-trial runs sharing `(caseId, strategyId, seed)`, avoids 80-char truncation collisions, and stops hardcoding `'evals-results'` for custom `rootDir`.
*   **Proposed Changes:** Build trial stems as `${sanitizeSegment(trial.caseId)}__${sanitizeSegment(trial.strategyId)}${trial.modelId ? `__${sanitizeSegment(trial.modelId)}` : ''}__trial-${trial.trialIndex}_seed-${trial.seed}`, append an 8-hex hash suffix in `sanitizeSegment` when raw input exceeds 80 chars, and derive `diskPath`/`diskImagePath` from `basename(this.rootDir)`. (`listRuns` continues reading `summary.json`.)

#### 18. `./src/state/harvest-eval-runner.ts` (Create)

*   **Type / Scope:** Extracted `harvest-extraction` run coordinator and MPA reattach controller.
*   **Rationale:** Keeps `src/state/ideogram-evals-store.ts` (`1,499` lines) concise and makes queued execution, incremental persistence, and ACK-after-disk-write directly unit-testable.
*   **Proposed Changes:** Run `runStage0PixelPass` on each fixture image, batch jobs by `(provider, modelId)`, submit via `POST /api/vision/jobs` (`allowFallback: false`), save only active `runId` in `sessionStorage` to reattach via `GET /api/vision/queue` + `GET /api/evals/runs` across MPA navigation, poll queue/job endpoints for live phase/token/VRAM updates, support cancel via `DELETE /api/vision/jobs/:jobId`, score terminal outputs via `./harvest-eval-scoring.js`, persist `EvalRunRecord` incrementally after each finished trial via `POST /api/evals/runs`, and call `POST /api/vision/jobs/ack` only when `persistedToDisk === true`.

#### 19. `./src/state/ideogram-evals-store.ts` (Modify)

*   **Type / Scope:** Thin Signal-backed `/evals` store wiring.
*   **Rationale:** Connects `harvest-eval-runner.ts`, `visionStatus` bootstrap data, and `trackKind`-guarded criteria evaluation with minimal diffs.
*   **Proposed Changes:** Add `readonly visionStatus?: VisionStatusResponse | null;` to `IdeogramEvalsBootstrap`, add Signal state for `trackFilter` (default `'all'`), `visionStatus`, `visionQueueSnapshot`, `fixtureManifests`, SHA-256-matched dropped fixture `Blob`s, custom vision `modelId`, and extraction prompt-variant overrides, delegate `harvest-extraction` execution to `./harvest-eval-runner.js`, and guard `updateCriteria` (`lines 281–297`) by `trackKind`.

#### 20. `./src/components/define-evals.ts` (Modify)

*   **Type / Scope:** `/evals` custom element registration.
*   **Rationale:** `src/components/ideogram-color-strip.ts` does not call `customElements.define` itself, and `/evals` needs both `<ideogram-color-strip>` and `<ideogram-expandable-image>` registered for SSR and hydration.
*   **Proposed Changes:** Import `IdeogramColorStrip` and `IdeogramExpandableImage` and guard-register both custom elements inside `registerEvalsElements()`.

#### 21. `./src/components/ideogram-evals-harvest-panel.ts` (Create)

*   **Type / Scope:** Extracted SSR-safe Lit rendering helpers/components for `/evals` extraction UI.
*   **Rationale:** Keeps `src/components/ideogram-evals-app.ts` (`1,693` lines) small while isolating harvest-specific templates and overlay rendering.
*   **Proposed Changes:** Implement the `aria-live="polite"` live `/api/vision/queue` status strip (resident Ollama VRAM models, ComfyUI queue counts, active phase, `tokensGenerated`, pending count, Cancel button), fixture manifest readiness banner with drag-and-drop `SHA-256` matching, non-percentage diagnostic comparison table (`OKLab ΔE`, `loadDurationMs`, `inferenceDurationMs`, `bisectCount`, `hallucinatedElementCount`, `stage0Recall`), and Trial Inspect `<en-drawer>` panels for thumbnail-scoped `.inspect-bbox-stage` SVG wireframes (`pointer-events: none` over `<ideogram-expandable-image>`), Stage 0 vs. VLM `<ideogram-color-strip>` diffs, and 6-field sidecar tag diffs.

#### 22. `./src/components/ideogram-evals-app.ts` (Modify)

*   **Type / Scope:** `/evals` workbench shell integration.
*   **Rationale:** Integrates the `harvest-extraction` track filter, stimulus pickers, charts, surface guards, and help docs with minimal diffs.
*   **Proposed Changes:** Add `<en-toggle-group joined>` track filter (`'all' | 'generation' | 'harvest-extraction'`, defaulting to `'all'`); update both stimulus `<en-select>` controls (`lines 790–806`, `1631–1648`) with `'ollama-vision'` and `'ollama-systemone'` plus a model `<en-select>` / custom `<en-text-field>` populated from `visionStatus.capabilities` (keeping existing `'generation'` preset labels untouched); feed normalized `0..100` series (`avgCompositeScore`, `bboxF1 * 100`, `sidecarTagF1 * 100`, `cooccurrenceF1 * 100`) into `<en-chart>` via a metric-series selector; guard `#openTrialInSurface` (`lines 469–494`) with a disabled state and tooltip whenever `harvestAudit?.outputKind !== 't2i-caption'` or `!trial.compiledPrompt`; compose `./ideogram-evals-harvest-panel.js`; and add extraction metric explanations inside `? Config Guide`.

#### 23. `./evals-fixtures/manifests/harvest-phase1-manifest.json` (Create)

*   **Type / Scope:** Git-tracked evaluation fixture manifest JSON.
*   **Rationale:** Enables repeatable single-image and small-batch co-occurrence benchmarks across machines without committing third-party image binaries to Git LFS.
*   **Proposed Changes:** Define `{ manifestVersion: 1, fixtures: HarvestEvalFixtureEntry[] }` with `6` entries (`fx-harbor-01`..`fx-harbor-06`), recurring `character`, `costume`, `location`, and `'text'` cluster IDs across lighting/angle variations, `'obj'` and verbatim `'text'` ground-truth boxes, expected hex palettes, 6-field sidecar tags, and 64-hex placeholder hashes (`0000...0001`..`06`, flagged `isPlaceholderHash: true` until local images are registered).

#### 24. `./evals-fixtures/README.md` (Create)

*   **Type / Scope:** Fixture usage documentation.
*   **Rationale:** Documents how developers supply local gitignored fixture images, compute hashes, and use `/evals` drag-and-drop matching on clean checkouts.
*   **Proposed Changes:** Explain the `evals-fixtures/images/` gitignore boundary, licensing rules prohibiting third-party fixture images in Git LFS, and include a 2-line `shasum -a 256 evals-fixtures/images/*` registration snippet for updating `contentHash` and clearing `isPlaceholderHash`.

#### 25. `./.gitignore` (Modify)

*   **Type / Scope:** Git ignore configuration.
*   **Rationale:** Prevents accidental commits of local third-party moodboard fixture binaries while keeping manifests version-controlled.
*   **Proposed Changes:** Add `evals-fixtures/images/` with a short comment noting manifests remain tracked.

#### 26. `./.env.example` (Modify)

*   **Type / Scope:** Environment variable template.
*   **Rationale:** Documents Phase 1 vision-model and fixture-directory overrides following the file's uncommented `KEY=value` convention (`AGENTS.md`).
*   **Proposed Changes:** Add uncommented `OLLAMA_VISION_MODELS=qwen4:latest,qwen3.8,inkling2-mini` and `IDEOGRAM_EVALS_FIXTURES_DIR=evals-fixtures`.

#### 27. `./README.md` (Modify)

*   **Type / Scope:** Project documentation.
*   **Rationale:** Keeps repository documentation synced with new HTTP routes, env vars, and `/evals` capabilities (`AGENTS.md`).
*   **Proposed Changes:** Document `GET /api/vision/status`, `GET /api/vision/queue`, `POST /api/vision/jobs`, `GET / DELETE /api/vision/jobs/:jobId`, `POST /api/vision/jobs/ack`, `GET /api/evals/harvest-fixtures`, `GET /api/evals/harvest-fixtures/:fixtureId/file`, add `OLLAMA_VISION_MODELS` and `IDEOGRAM_EVALS_FIXTURES_DIR` to the Environment Variables table, and summarize the `harvest-extraction` `/evals` track and `evals-fixtures/` layout.

#### 28. `./tests/unit/harvest-phase1-vision-and-evals.test.ts` (Create)

*   **Type / Scope:** Vitest Node-compatible unit and contract test suite (zero regex/string matching on code output).
*   **Rationale:** Verifies every pure Phase 1 contract deterministically without live GPU daemons.
*   **Proposed Changes:** Test OKLab `ΔE`, farthest-point clustering, `alpha < 96`, `deepShadowLt40Pct >= 18%`, Rec. 709 `dHash`/`aHash`; `hasValidRasterImageMagicBytes` (PNG/JPEG/WebP/GIF/BMP/AVIF accept, SVG reject); `projectExtractionToIdeogramDraft` (`null`, `'instruction-caption'`, `'t2i-caption'` `typography`/`sourcePaletteItemId` preservation, zero leaked sidecar keys); `LocalVisionExtractor` with mocked `fetch` (`allowFallback: false`, `stream: true` token count, `Math.round(ns / 1_000_000)`, `compareBatch` floor `N = 2` + `uncomparedPairs[]` + `maxBisectDepth = 2` + strict JSON parse, `confirmCandidates` partial success); `VisionQueueManager` (model-sticky FIFO, `64` job / `128 MB` caps → `429`/`507`, `AbortController` cancel + ComfyUI `promptId` exit wait, `ack` pruning, `enableAsyncVisionQueue: false` → `501`, `resetProcessVisionQueueForTests()`); `node-bridge.ts` (`Content-Length` + chunk `PayloadTooLargeError` `413`, `headersSent` guard); `api-handler.ts` (`403` CSRF, `/ack` before `:jobId`, `404` unknown model/job, `413`, `429`, `501`, `allowFallback: false`); `harvest-eval-scoring.ts` (greedy IoU `>= 0.50`, hallucination/spanning deductions, linear OKLab `ΔE`, OCR Levenshtein, 6-field sidecar F1, `instruction-caption` 10-pt rule, cluster F1); `HarvestFixturesStorage` (happy-path read + `realpath` traversal `400` + missing `404` + hash mismatch `422`); and `EvalResultsStorage` (`modelId` + `trialIndex` stems, 80-char suffix, custom `rootDir` `diskPath`, `listRuns`). *(Browser `runStage0PixelPass` using `createImageBitmap`/`OffscreenCanvas` is covered in Playwright Item 29.)*

#### 29. `./tests/e2e/evals-workbench.spec.ts` (Modify)

*   **Type / Scope:** Playwright real-browser end-to-end and `axe-core` accessibility test suite.
*   **Rationale:** Verifies real Chromium `runStage0PixelPass`, SSR hydration parity, `runId` MPA navigation reattachment, keyboard navigation, and accessibility (`AGENTS.md`).
*   **Proposed Changes:** Intercept `GET /api/evals/harvest-fixtures`, `/api/vision/*`, and `POST /api/evals/runs` so tests stay fast and never dirty `evals-results/`. Attach explicit `page.on('console')` and `page.on('pageerror')` assertions for zero hydration errors. Switch `<en-toggle-group joined>` to `Harvest Extraction`, drop a browser-generated test image matching a manifest hash, assert `runStage0PixelPass` pixel metrics and live `aria-live` `/api/vision/queue` status rendering, navigate away to `/` mid-run and return to `/evals` confirming `runId` reattachment, open the Trial Inspect `<en-drawer>` verifying thumbnail-scoped bbox SVG wireframes, `<ideogram-color-strip>` diffs, sidecar tag diffs, and the Expand modal, assert `Tab`/`Enter`/`Escape` keyboard navigation across the track filter, drawer, and modal, and pass `AxeBuilder` with zero violations.

### Verification Plan

*   **Compilation & Build:** Run `npm run typecheck` (`tsc --noEmit`, zero errors) and `npm run build` (client and SSR bundles build cleanly).
*   **Static Analysis & Formatting:** Run `npm run lint` (`biome check`, zero errors or warnings introduced).
*   **Ideogram Caption Schema Check:** Compile sample outputs through `compileAndValidateFormDraft(projectExtractionToIdeogramDraft(sampleObservation, baseDraft)).compactPrompt` and validate with `python3 .agents/skills/ideogram-diffusionbear/scripts/ideogram_db.py validate <sample.json>`, confirming key ordering (`high_level_description` → `style_description` → `compositional_deconstruction`), `magic_prompt: false`, `<= 6,200` chars / `2,048` tokens, and zero leaked sidecar keys.
*   **Targeted Iteration Tests:** Run `npx vitest run tests/unit/harvest-phase1-vision-and-evals.test.ts` and `npx playwright test tests/e2e/evals-workbench.spec.ts` while implementing Milestones 1A–1C.
*   **Full Batched Suite (`AGENTS.md`):** Run `npm test` (`npm run build && vitest run && playwright test`) once Phase 1 is complete; confirm unit tests, Playwright flows, and `axe-core` checks pass with zero SSR hydration errors. *(Note: `/api/*` routes run under `npm run dev` or `npm start` [`src/server/standalone.ts`], not static `vite preview`.)*
*   **Phase 1 Exit & User Confirmation Gate:** With local Ollama (`qwen4:latest`, `qwen3.8`, `inkling2-mini`, `d1-omni:2b`) running (required for Open Questions 1 & 3) and ComfyUI (`Ideogram46MagicPrompt`) running (required alongside Ollama for Open Question 2), execute `harvest-single-grounding-v1` and `harvest-batch-cooccurrence-v1` in `/evals`, review persisted `evals-results/` artifacts, and stop for explicit user confirmation before drafting the Phase 2 `/harvest` design doc. If no single-call 8B VLM achieves `>= 60%` schema survival and `>= 0.45` bbox F1, test splitting bounding-box grounding and sidecar world-building tagging into two sequential calls inside `/evals` before locking Phase 2 defaults.

--------------------------------------------------------------------------------

*Drafted with EGM*



