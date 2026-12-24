# /harvest — Phase 2 Spatial Workbench, Storage & Hybrid Pasteboard Spec

*   **Author:** Westbrook Johnson
*   **Status:** Proposed (Goldfish-Resolved)
*   **Date:** 2026-12-24
*   **Document Scope:** Detailed Phase 2 Core Specification (Milestones 2A–2D: Durable Vision Queue & Passive GPU Leasing, `ideogram-harvest-v1` Storage & Stage 0 Worker, Generic 2D Viewport + `/harvest` WebGPU/JIT-DOM Pasteboard, and `/harvest` Spatial Workbench). Cross-surface `<ideogram-harvest-drawer>` (Milestone 2E), studio-generation cross-referencing (`generation_snapshots`), and generalizing/adopting the pasteboard into `/boards` and `/boards-pro` are split into dedicated follow-up specs.
*   **Predecessors:** [harvest-phase1-vision-evals.md](./harvest-phase1-vision-evals.md), pinned Phase 1 baselines [harvest-single-grounding-v1.baseline.json](../../evals-results/baselines/harvest-single-grounding-v1.baseline.json) (`run_my0w8uwu_f34c`, `p2-v2`) and [harvest-batch-cooccurrence-v1.baseline.json](../../evals-results/baselines/harvest-batch-cooccurrence-v1.baseline.json) (`run_my085bm4_e51z`, `p2-v1`).

--------------------------------------------------------------------------------

## Overview

Phase 1 delivered the local vision-extraction adapter, browser Stage 0 pixel analysis, a process-global in-memory vision queue, and `/evals` benchmark suites (Suite 9 for single-image grounding using prompt template version `p2-v2`, and Suite 10 for multi-image co-occurrence using prompt template version `p2-v1`). The pinned Phase 1 baselines established the Phase 2 model and batching defaults:

*   **Single default VLM (`qwen4:latest`):** Leads single-image extraction (`69.3/100` mean score, `21/21` schema survival, `0` errors, `0.95` required-box recall, `0.91` IoU, `0.94` identity agreement, `0.69` semantic sidecar F1, `0.58` OCR accuracy across `n=3` text trials, `29.2 s` all-trial p50 and `28.81 s` warm-only p50 under the `<= 40 s` target) and matches or beats larger models on batch comparison at `N=4` and `N=6` (`92.3/100` / `0.91` pair F1 at `N=4` in `6.0 s`, `1.00` kind accuracy, `0%` bisect; `compare-qwen38` beats `qwen4:latest` at `N=2` with `1.00` vs. `0.89` F1). Running one model for both extraction and comparison eliminates VRAM swaps between stages.
*   **Default comparison batch size (`N=4`, cap `N=6`):** For `qwen4:latest`, peak pair F1 occurs at `N=4` (`0.91` in `6.0 s`, `0%` bisect); `N=6` stays bisect-free (`0.84` F1 in `9.0 s`).
*   **Targeted confirmation gate (`d1-omni:2b` via Ollama `/v1/systemone`):** Reaches `83–90%` balanced accuracy across `8–42` probes in `2.4–12.9 s` total (`~0.3 s` per candidate probe; specificity drops from `1.00` at `N=2` to `0.72` at `N=6`), usable as a targeted verification pass on candidate clusters rather than an exhaustive all-pairs driver.
*   **`Ideogram46MagicPrompt` (ComfyUI Ideogram 4.6 prompt-expansion node):** Excluded from the pinned baselines (specialized for edit-instruction generation rather than full text-to-image grounding) and kept opt-in only.

Phase 2 turns that measured pipeline into the standalone `/harvest` spatial workbench where creators drop 50–150 reference images (up to a 250–300 browser-local ceiling), organize them into named Collections, run background extraction with `allowFallback: false` (never substituting synthetic placeholder JSON on VLM timeout or error), filter and sort without mutating saved spatial coordinates, verify tentative cross-image entities in bulk, and promote selected elements, palettes, styles, backgrounds, and raw bounding-box crops into `/elements` (preparing versioned crop recipes for Phase 4 `ReferenceMultiLatent` — ComfyUI's Ideogram 4.6 multi-reference latent node).

Phase 2 extracts a pure, surface-agnostic 2D Viewport Controller (`SpatialViewportController`) reusable across `/harvest`, `/canvas`, `/boards`, and `/boards-pro`, paired with a concrete `/harvest` Hybrid WebGPU (`texture_2d_array<f32>`) / JIT-DOM pasteboard stage decoupled from IndexedDB by a thin `PasteboardImageSource` callback. Generalizing and adopting the pasteboard into `/boards` and `/boards-pro` is deferred to a follow-up spec.

### Studio Terminology (Carried Forward from Phase 1)

This specification follows the studio glossary locked in [harvest-phase1-vision-evals.md](./harvest-phase1-vision-evals.md):

*   **Harvest Project:** Top-level world-building container owning Collections, Reference Cards, immutable observations, mutable entities, compared-pair keys, and job telemetry.
*   **Collection:** Single-level named spatial frame (`collectionId`) inside a Harvest Project (such as a location, scene, or character group). Cards may also sit ungrouped (`collectionId: null`).
*   **Reference Card:** One pasted, dropped, or uploaded image positioned at persisted `(x, y)` world coordinates.
*   **Prompt Element:** One Ideogram 4.6 Dev `compositional_deconstruction.elements[]` entry (`type: 'obj' | 'text'`, `[y_min, x_min, y_max, x_max]`, `desc`, optional `text` / `color_palette <= 5`).
*   **World Entity (`HarvestEntityKind`):** Mutable, user-curated canonical concept with `kind` in `'character' | 'costume' | 'location' | 'prop' | 'text' | 'style' | 'season' | 'time_of_day'` and `status` in `'tentative' | 'confirmed' | 'rejected'`. The subset `'character' | 'costume' | 'location' | 'text'` maps to Phase 1's `HarvestEntityLinkKind` during VLM comparison; `'prop'`, `'style'`, `'season'`, and `'time_of_day'` remain board-local tags until Phase 3.
*   **Library Asset:** Promoted snapshot saved to `/elements` (`SharedPaletteItem`), limited to existing kinds (`element`, `color-palette`, `style`, `background`) until Phase 3.
*   **Sidecar Extraction Metadata:** Non-schema element annotations (`kind`, `identity`, `pose`, `expression`, `gaze`, `action`, `relation`, `style`, `background`) and world-building tags kept strictly outside `IdeogramTextToImageCaption`.
*   **Studio Lenses (`API` vs. `Pro`):** The studio top bar separates `API` surfaces (direct Ideogram 4.6 Dev JSON/schema editing on `/`, `/canvas`, `/boards`, `/elements`) from `Pro` surfaces (artwork-first workspaces on `/canvas-pro`, `/boards-pro`). `/harvest` ships API-first in Phase 2 (`Pro` toggle hidden until `/harvest-pro` lands in Phase 5).

--------------------------------------------------------------------------------

## The Problem

Even with a verified extraction pipeline in `/evals`, creators still have no workspace to harvest real moodboards at project scale. Four concrete limitations remain in the current codebase:

1.  **The Phase 1 vision queue loses completed results on dev-server restart and does not serialize cross-route GPU launches properly.** `src/server/vision-queue.ts` holds `completedBuffer` strictly in Node RAM (`globalThis.__ideogramVisionQueue`), hard-caps pending jobs at `64` (`VISION_QUEUE_LIMITS`), checks only ComfyUI `runningCount === 0` (ignoring `pendingCount` and timing out after `120 s` into concurrent GPU execution), and lacks a cross-route interactive GPU lease covering `/api/generate`, `/api/comfy/magic-prompt`, `/api/ollama/*`, and `/api/vision/compare-sidecar`.
2.  **Existing workspace storage cannot hold 50–300 reference images or survive cross-tab upgrades.** `src/state/workspace-storage.ts` (`ideogram-studio-workspace`, `DB_VERSION = 2`) stores base64 `imageDataUrl` strings (up to 8 MB each), runs full-table `idbGetAll()` + `structuredClone()` on writes, swallows `QuotaExceededError` in its `localStorage` fallback, and lacks `onversionchange` and retryable open promises. `runStage0PixelPass` runs on the browser main thread without a Web Worker, falls back from WebP directly to PNG on Safari, does not recover uncompressed PNG `tEXt`/`iTXt` metadata, and does not score bbox crop quality.
3.  **Current DOM pasteboards stutter at moodboard scale, and naive GPU rendering starves local AI.** `<ideogram-board-canvas>` mounts full DOM subtrees for every card, causing pinch-zoom hitches across dozens or hundreds of cards. Conversely, uploading 250–300 full-resolution mipmapped textures directly to WebGPU consumes `~6.4 GB` of VRAM and triggers Ollama/ComfyUI weight evictions. The repository also lacks a shared headless 2D viewport controller.
4.  **No `/harvest` workflow exists for transient lenses, bulk entity triage, or provenance-preserving promotion.** Creators have no way to drop 50–150 images, filter by OKLab palette distance or visual fingerprint (`dHash`) without scrambling saved `(x, y)` coordinates, inspect queue telemetry and batch split reasons, confirm or merge tentative cross-image entities with undo, or promote raw bbox crops and extracted fields into `/elements` with immutable `promotedFrom` backlinks.

Phase 2 Core addresses these four gaps across two independently buildable batches: **Batch 1 (Milestones 2A–2B)** hardens local queue durability, passive GPU leasing, isolated IndexedDB media storage, Stage 0 Web Worker ingest, and local archive backup; **Batch 2 (Milestones 2C–2D)** delivers the reusable 2D viewport controller, `/harvest` WebGPU/JIT-DOM pasteboard, SSR workbench, transient lenses, telemetry, entity triage, and `/elements` / Canvas Pro promotion.

--------------------------------------------------------------------------------

## Goals

1.  **Phase 1 Defaults, Bounded Client Feeding & Passive GPU Leasing (Milestone 2A):**
    *   Lock Phase 2 defaults from the pinned Phase 1 baselines (`qwen4:latest` for single-image `p2-v2` extraction and `N=4` default / `N=6` cap `p2-v1` batch comparison; `d1-omni:2b` for targeted candidate confirmation; `allowFallback: false`).
    *   Feed server vision jobs from browser `ideogram-harvest-v1` IndexedDB through a bounded client feeder (`<= 16` in-flight jobs) so 150–300 card waves never hit `VISION_QUEUE_LIMITS.maxPendingJobs` (`64`) or `maxQueuedBytes` (`128 MB`), while persisting small completed JSON results (`outputs/<jobId>.json`, `0o700`, `24 h` TTL) on local Node until `POST /api/vision/jobs/ack`.
    *   Prioritize interactive `operation === 'confirm'` jobs ahead of queued background `extract`/`compare` waves, add `POST /api/vision/queue/control` (`pause`/`resume`), and serialize local GPU launches passively across `/api/vision/*`, local `/api/generate`, `/api/comfy/magic-prompt`, `/api/ollama/*`, and `/api/vision/compare-sidecar` without forced model eviction.
    *   Preserve serverless parity (`enableAsyncVisionQueue: false` in both `netlify/functions/api.mts` and `netlify/functions/ssr.mts`, returning HTTP `501` `queue_unavailable`).
2.  **Isolated 9-Store Content-Addressed Storage, Single Stage 0 Worker & Dual Backup (Milestone 2B):**
    *   Create `ideogram-harvest-v1` IndexedDB (`DB_VERSION = 1`) with 9 object stores (`blobs`, `proxies`, `thumbs`, `crops`, `boards`, `items`, `observations`, `entities`, `jobs`), key-addressed transactions (`idbBatchTx`), `blobs.refCount` + promotion-pin garbage collection, `navigator.storage.estimate()` / `persist()` quota warnings, and an isolated `BroadcastChannel('ideogram-harvest-sync')`.
    *   Provide dual local backup/restore (`File System Access` incremental folder sync + uncompressed store-only `.harvest.zip` backed by a vetted ZIP library) so users can recover backed-up extractions after browser eviction.
    *   Harden `src/state/workspace-storage.ts` (`onversionchange` + retryable `openWorkspaceDb()`, metadata-only `promotedFrom` + `cropRecipe` on `ElementPaletteItem`, `SharedPaletteOriginSurface = StudioSurface | 'harvest'`) without bumping `DB_VERSION = 2` or widening `StudioSurface`.
    *   Run Stage 0 (decode, EXIF normalization, WebP → JPEG `0.86` → PNG derivative encoding, OKLab/luminance/`dHash`, uncompressed PNG `tEXt`/`iTXt` recovery, `measureElementPalettes`, `renderBBoxCropBlob`, and `renderLabeledComparisonThumb`) inside a single dedicated ES module Web Worker with main-thread fallback, plus `CropQualityReport` non-blocking warnings.
3.  **Reusable 2D Viewport Controller & Concrete `/harvest` WebGPU/JIT-DOM Pasteboard (Milestone 2C):**
    *   Build a pure, SSR-safe `SpatialViewportController` (`screen ↔ world ↔ 0..1000 bbox`, pan/zoom/pinch, `fitAll`, `fitSelection`, `fitBounds`, marquee hit-testing, keyboard nudging) reusable across `/harvest`, `/canvas`, `/boards`, and `/boards-pro`.
    *   Build `/harvest`'s Hybrid WebGPU/JIT-DOM Pasteboard (`<ideogram-pasteboard-stage>`) pairing a chunked `texture_2d_array<f32>` WebGPU raster plane (`~105 MB` mipmapped thumbs at 300 cards, `~150–180 MB` including `mid_1024` LRU, zero cross-tile mip bleed, per-layer aspect UV sub-rects, per-pixel OKLab spotlight, `Canvas2D` fallback, and idle-gated `device.lost` recovery) with a same-frame `rAF`-synced `@en-reve/*` JIT DOM overlay (capped with deterministic tie-breaking) and roving-tabindex ARIA focus proxies. Leave `src/canvas/webgpu-renderer.ts` untouched.
4.  **Standalone `/harvest` SSR Workbench, Transient Lenses, Telemetry, Triage & Promotion (Milestone 2D):**
    *   Deliver SSR-rendered `/harvest` (`harvest.html`, Lit SSR + Declarative Shadow DOM hydration, `@en-reve/tokens` + `ideogram-studio` theme) and add `/harvest` as the 5th pill in `<ideogram-surface-nav>` with narrow-viewport horizontal scroll and `.lens-pill` hidden on `/harvest` until Phase 5.
    *   Provide pure `Signal.Computed` transient lenses (`Highlight` / `Filtered`, `Match all` / `Match any`, text, OKLab color similarity, OKLab + `dHash` visual-fingerprint search, `This Collection` vs. `All Collections`, and `"Added just now"` tray) that never mutate persisted `(x, y)` coordinates.
    *   Provide two-tier telemetry (single-line status strip + expandable drawer with plain-English task labels, image counts, split reasons, queue wait vs. inference time, and per-batch Retry/Cancel), bulk entity triage (`tentative` / `confirmed` / `rejected`, Confirm, Reject, Merge, Rename, Remove Member, Undo Merge, `d1-omni:2b` conflict indicators), metadata-only promotion into `/elements` with lazy crop preview lookup and `/harvest?projectId=&itemId=` focus backlinks, and Command-Click-friendly `<a href="/canvas-pro">` / `<a href="/canvas">` handoff via `saveActiveCanvasSession()`.

--------------------------------------------------------------------------------

## Non-Goals

*   **Cross-surface in-situ `<ideogram-harvest-drawer>` (Milestone 2E):** Deferred to its own follow-up spec. Until 2E lands, the existing `"Harvest"` button in `/boards-pro` (`data-harvest-insight`) retains its prompt-only behavior.
*   **Generalizing or adopting `<ideogram-pasteboard-stage>` into `/boards` or `/boards-pro`:** Deferred to a dedicated follow-up spec. Phase 2 keeps `SpatialViewportController` surface-agnostic and `<ideogram-pasteboard-stage>` concrete to `/harvest` (decoupled from IndexedDB via `PasteboardImageSource`).
*   **Modifying `/canvas`, `/canvas-pro`, `/boards`, or `/boards-pro` renderers (including `src/canvas/webgpu-renderer.ts`):** All existing stage renderers stay untouched in Phase 2.
*   **Cross-referencing studio generations (`generation_snapshots` / `"+ 64 recent generations"` scope):** Deferred to Milestone 2E / Phase 3. Users can still drop generated studio PNGs onto `/harvest` directly to recover embedded `tEXt`/`iTXt` prompt metadata.
*   **Server-side binary `.bin` input staging or headless boot auto-resume WAL:** Browser IndexedDB owns durable input media; local Node persists only small completed JSON outputs until ACK.
*   **Editable or draggable element bounding boxes on `/harvest`:** Extracted element bboxes on Reference Cards are read-only selectable in Phase 2 (`HarvestObservation` records are immutable).
*   **Expanding `/elements` asset kinds (`SharedPaletteKind`) beyond `element`, `color-palette`, `style`, and `background`:** Deferred to Phase 3.
*   **Background-removed cutouts or ComfyUI re-rendered reference plates:** Deferred until Phase 4 `/evals` evaluates `ReferenceMultiLatent` fidelity on raw bbox crops.
*   **Silent auto-merging of cross-image entities, dedicated backend servers past the 250–300 browser ceiling, `/harvest-pro` (Phase 5), CLIP/SigLIP/DINOv2 embedding models, non-schema keys inside Ideogram JSON, WebGPU-rendered interactive UI widgets, or modifying `src/server/ollama-client.ts` for vision extraction.**

--------------------------------------------------------------------------------

## Resolved Architectural Decisions

All six Phase 2 architectural decisions were resolved prior to implementation:

1.  **Locked Decision 1 — Cross-route GPU lease policy:** Passive yield only (serialize local GPU launches across `/api/vision/*`, local `/api/generate`, `/api/comfy/magic-prompt`, `/api/ollama/*`, and `/api/vision/compare-sidecar` without forced Ollama `keep_alive: 0` or ComfyUI `/free` eviction).
2.  **Locked Decision 2 — Local archive backup format:** Dual-mode backup using Chromium File System Access incremental folder sync (`showDirectoryPicker`) plus an uncompressed store-only `.harvest.zip` portable fallback backed by a vetted ZIP library (`fflate`).
3.  **Locked Decision 3 — Queue durability & server-restart recovery:** Bounded client feeder (`<= 16` in-flight jobs) backed by `ideogram-harvest-v1` IndexedDB plus small JSON-only `outputs/<jobId>.json` persistence on local Node (`0o700`, `24 h` TTL) until `POST /api/vision/jobs/ack`—dropping server binary `.bin` staging and headless crash auto-resume.
4.  **Locked Decision 4 — Candidate pre-gating & batch compare scope:** Automatic wave-completed `N=4` comparison batches within each Collection using zero-LLM pre-gating, plus an explicit **Find Links Across Project** scan across Collections and optional **Verify with d1-omni** checks.
5.  **Locked Decision 5 — Milestone 2C renderer & pasteboard scope:** Keep WebGPU in Milestone 2C using chunked `texture_2d_array<f32>` (`Canvas2D` fallback, idle-gated `device.lost` recovery) while leaving `src/canvas/webgpu-renderer.ts` untouched; keep `SpatialViewportController` generic and `<ideogram-pasteboard-stage>` concrete to `/harvest`.
6.  **Locked Decision 6 — Studio generation cross-reference scope:** Defer `generation_snapshots` and `"+ 64 recent generations"` filtering to Milestone 2E / Phase 3, and collapse `jobs` + `batch_logs` into one `jobs` IndexedDB store.

--------------------------------------------------------------------------------

## Critical User Journeys (CUJs)

### CUJ 1: Bulk Drop, Instant Stage 0 & Transient Lens Filtering on `/harvest`

*   **Given:** The user opens `/harvest` with an active Harvest Project containing two Collections and 60 Reference Cards stored in `ideogram-harvest-v1`, and activates a transient OKLab color + text filter (`Filtered` mode, `Match all`).
*   **When:** The user drops 15 new images (mixing PNG with uncompressed studio `tEXt` metadata, EXIF-rotated JPEG, WebP, and 1 duplicate SHA-256 image) onto the active Collection while a background `qwen4:latest` wave is already running.
*   **Then:** The single Stage 0 Web Worker decodes, normalizes EXIF orientation, recovers uncompressed PNG prompt chunks, computes OKLab palettes / `dHash` / sharpness, stores `blobs`, `proxies`, and `thumbs` in `ideogram-harvest-v1`, and places new cards in a row-major grid inside the active Collection (auto-expanding Collection bounds). The duplicate image creates a new Reference Card referencing the existing `contentHash` (`blobs.refCount++`) and reuses existing `HarvestObservation` records without re-running the VLM. Cards matching the filter appear immediately; cards excluded by the active filter surface in an `"Added just now (N)"` tray while their persisted `(x, y)` coordinates remain intact. Clearing the filter (`Esc` or **Return to spatial board**) restores the exact spatial layout with zero IndexedDB writes or undo entries.

### CUJ 2: Background Extraction, Live Telemetry & Restart Replay

*   **Given:** The user has dropped 40 Reference Cards in `/harvest`, with the bounded client feeder submitting up to `16` single-image extractions (`qwen4:latest`, `p2-v2`) at a time to the local Node vision queue.
*   **When:** The user navigates to `/boards-pro` (unloading `/harvest`), submits an async ComfyUI generation, restarts the local Vite dev server after 12 jobs finish, and later reopens `/harvest`.
*   **Then:** While on `/boards-pro`, the passive GPU lease and ComfyUI `/queue` (`runningCount === 0 && pendingCount === 0`) pause new vision launches so queued vision jobs do not launch concurrently with ComfyUI generation. Completed observations written to `outputs/<jobId>.json` survive the server restart. When `/harvest` reopens, it replays all unacknowledged `outputs/<jobId>.json` results into `ideogram-harvest-v1` (idempotently keyed by `jobId`), sends `POST /api/vision/jobs/ack`, and automatically re-feeds remaining unfinished cards from IndexedDB `proxies`. Once the Collection's pending extraction wave reaches zero, zero-LLM candidate pre-gating queues `N=4` margin-labeled comparison batches. The single-line status strip shows plain-English stage and progress (`Extracting scenes · 18/40`), and expanding the telemetry drawer lists per-batch rows with image counts, split reasons (`Batch limit`, `Added during run`, `Model switch`, `Retry bisect`), queue wait vs. inference time, and per-batch Retry/Cancel controls.

### CUJ 3: Bulk Cross-Image Entity Triage & Provenance-Preserving `/elements` Promotion

*   **Given:** Extraction and `N=4` comparison waves have finished across a 60-image Harvest Project, producing immutable `HarvestObservationRecord` entries and tentative cross-image `World Entity` clusters (plus optional `d1-omni:2b` conflict markers).
*   **When:** The user opens the bulk triage drawer, reviews grouped cropped thumbnails and conflict markers, confirms two character clusters, removes a mismatched card from a tentative cluster (**Remove member**), merges two costume clusters and tests **Undo merge**, selects a Reference Card's extracted character element and measured palette, inspects its non-blocking `CropQualityReport` badge, and clicks **Promote to `/elements`**.
*   **Then:** User confirmations, member removals, and merges write exclusively to `entities` records (never mutating `observations`, so re-running a newer VLM later preserves manual curation). Promoted `element` (metadata-only with versioned `HarvestCropRecipe` and a `blobs.refCount` promotion pin), `color-palette`, `style`, and `background` snapshots appear in `/elements` (`SharedPaletteItem`) carrying immutable `promotedFrom` backlinks linking to `/harvest?projectId=&itemId=`, while unpromotable world-building tags (`character`, `costume`, `location`, `prop`, `season`, `time_of_day`) remain clearly labeled `"Saved on this board · Library promotion arrives in Phase 3"`.

### CUJ 4: Large-Board Zoom, Keyboard Accessibility & WebGPU Recovery

*   **Given:** A Harvest Project contains 150 Reference Cards across four Collections.
*   **When:** The user pinch-zooms out to inspect the entire project, toggles the WGSL per-pixel OKLab color-match spotlight shader, navigates between cards and read-only extracted element bboxes via keyboard (`Tab`, Arrow keys, `Enter`, `Esc`), and an external Ollama/ComfyUI memory spike triggers a WebGPU `device.lost` event.
*   **Then:** Pan and pinch-zoom target `60 fps` using chunked mipmapped `texture_2d_array<f32>` thumbnails and the `mid_1024` LRU cache (`~150–180 MB` VRAM envelope at 300 cards) while `@en-reve/*` JIT DOM controls mount only for the active subset of cards. Keyboard focus stays synchronized through spatial ARIA focus proxies. On `device.lost`, the stage falls back to `Canvas2D` (card-level spotlight fallback) without losing selection, viewport position, or edits, and retries WebGPU rebuild only after queue/lease telemetry reports local GPU idle (up to 3 idle-gated attempts plus a manual **Retry GPU acceleration** button).

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### 1. System Topology & Data Flow

Phase 2 connects browser storage, a single Stage 0 Web Worker, a concrete `/harvest` WebGPU/JIT-DOM pasteboard, and the local Node vision queue while keeping hosted Netlify builds SSR-safe (`enableAsyncVisionQueue: false`):

```mermaid
flowchart LR
  subgraph Browser["Browser (/harvest SSR + Hydration)"]
    DROP["Drop / Paste / Upload"] --> WORKER["Single Stage 0 Web Worker\n(EXIF, OKLab, dHash,\nPNG tEXt/iTXt, Crops)"]
    WORKER --> IDB["ideogram-harvest-v1\n(9 IndexedDB Stores)"]
    IDB <--> STORE["IdeogramHarvestStore\n(Signal.State + Signal.Computed\nBounded Feeder <= 16)"]
    STORE --> PASTE["ideogram-pasteboard-stage\n(WebGPU texture_2d_array + LRU\n+ Canvas2D + JIT DOM + ARIA)"]
    STORE --> PROMO["Metadata Snapshot\n(promotedFrom + cropRecipe)"] --> WS["ideogram-studio-workspace\n(/elements SharedPaletteItem)"]
    STORE <--> BACKUP["Archive Sync\n(FS Access Dir / fflate .harvest.zip)"]
  end

  subgraph NodeServer["Local Vite / Standalone Node Server"]
    API["/api/vision/* + local /api/generate\n+ /api/comfy/* + /api/ollama/*"] --> LEASE["Process-Global GPU Lease\n(Passive Yield Arbiter)"]
    LEASE --> VQ["VisionQueueManager v2\n(Confirm Priority + Pause\n+ JSON Output Persistence)"]
    VQ <--> TMP["os.tmpdir()/ideogram-vision-queue/\n(outputs/jobId.json, 0o700, 24h TTL)"]
    VQ --> EXT["LocalVisionExtractor\n(qwen4:latest p2-v2 / N=4 p2-v1,\nd1-omni:2b confirm)"]
  end

  STORE <-->|"POST /api/vision/jobs\nGET /api/vision/queue\nPOST /api/vision/queue/control\nPOST /api/vision/jobs/ack\nDELETE /api/vision/jobs/:id"| API
```

### 2. Milestone 2A — Bounded Queue Durability, Interactive Confirm Priority & Passive GPU Lease

#### 2A.1 Phase 1 Baseline Defaults & Scheduling

*   **Default models (`src/schema/harvest-types.ts`):** Export `HARVEST_PHASE2_DEFAULTS` referencing existing `HARVEST_PROMPT_VERSION` (`'p2-v2'`) for single-image extraction, `comparePromptVersion: 'p2-v1'`, `extractModelId: 'qwen4:latest'`, `compareModelId: 'qwen4:latest'`, `confirmModelId: 'd1-omni:2b'`, `compareBatchSize: 4`, `compareBatchCap: 6`, `allowFallback: false`, `maxClientInFlightJobs: 16`, and `completedOutputTtlMs: 24 * 60 * 60 * 1000`. Users can override models against `GET /api/vision/status`.
*   **Interactive `confirm` priority (`VisionQueueManager`):** Because `qwen4:latest` serves both extraction and comparison, multi-model contention arises only when the user clicks **Verify with d1-omni** during a background wave. `#pickNextPending()` prioritizes queued `operation === 'confirm'` jobs ahead of background `extract`/`compare` jobs after the currently running job finishes, while keeping background waves model-sticky on `qwen4:latest`.

#### 2A.2 Bounded Client Feeder & JSON-Only Output Persistence (Locked Decision 3)

*   **Bounded client feeder (`IdeogramHarvestStore`):** Persists every pending extraction/comparison request in `ideogram-harvest-v1` `jobs` and submits at most `maxClientInFlightJobs` (`16`) concurrent queued jobs to `POST /api/vision/jobs`. This guarantees 150–300 image waves never hit `VISION_QUEUE_LIMITS.maxPendingJobs` (`64`) or `maxQueuedBytes` (`128 MB`) and eliminates staging raw binary `.bin` files in `os.tmpdir()`.
*   **Small JSON-only output persistence (`src/server/vision-queue-journal.ts`):** When `enableDiskOutputs` is active (enabled automatically in `getOrCreateProcessVisionQueue` on local Node when `asyncQueueSupported === true`; disabled by default in bare `new VisionQueueManager` unless `stagingDir` is explicitly supplied so Phase 1 unit tests remain isolated):
    *   Directory: `process.env.IDEOGRAM_VISION_STAGING_DIR ?? resolve(os.tmpdir(), 'ideogram-vision-queue', workspaceHash)` (where `workspaceHash` is the first 12 hex chars of `SHA-256(process.cwd())`), created with `mode: 0o700`.
    *   Strict `jobId` validation (safe alphanumeric/dash/underscore IDs only) guards every path resolution before disk I/O.
    *   Uses synchronous `node:fs` (`writeFileSync` to unique `outputs/<jobId>.<uuid>.tmp` + `renameSync` → `outputs/<jobId>.json`) so `VisionQueueManager`'s synchronous `constructor`, `enqueue`, `getJob`, `cancelJob`, and `acknowledgeJobs` signatures remain fully compatible with Phase 1 callers and tests.
    *   On startup, scans `outputs/*.json`, sweeps expired (`> 24 h`) or corrupt JSON files (logging and unlinking corrupt files), and loads valid unacknowledged job summaries into `#completedBuffer` (lazy-reading full payload JSON inside `getJob(jobId)`). `acknowledgeJobs(jobIds)` removes entries from `#completedBuffer` and unlinks their `outputs/<jobId>.json`.
*   **Pause/resume & split-reason telemetry:**
    *   Add `batchReason?: VisionBatchSplitReason` (`'initial' | 'batch_limit' | 'added_during_run' | 'model_switch' | 'retry_bisect'`) inside existing `VisionJobConfigPayload` (`config` JSON multipart field on `POST /api/vision/jobs`, validated against the enum allowlist, HTTP `400 schema_invalid` on unknown strings). Server automatically marks `'model_switch'` when `(provider, modelId)` differs from `#lastModelKey` and reports `'retry_bisect'` whenever `bisectCount > 0`.
    *   Extend `VisionQueuedJobSummary` with optional `batchReason`, `queueWaitMs`, and `startedAt`; extend `VisionQueueSnapshot` with `paused: boolean` and `pausedReason: 'user' | 'yielding_to_generation' | 'comfy_busy' | null`.
    *   Add `POST /api/vision/queue/control` (`{ action: 'pause' | 'resume' }`) guarded by existing `isCrossSiteVisionRequest` (HTTP `403` on mismatched `Origin`, `Origin: 'null'`, or `Sec-Fetch-Site: cross-site`; HTTP `400` on invalid JSON/action; HTTP `501` when `enableAsyncVisionQueue === false`; HTTP `200` returning `Promise<VisionQueueSnapshot>` from `await visionQueue.setPaused(boolean)`). Cancel buttons continue calling existing `DELETE /api/vision/jobs/:jobId`.

#### 2A.3 Cross-Route Passive GPU Lease Arbiter (Locked Decision 1)

*   Create `src/server/gpu-lease.ts` backed by `globalThis.__ideogramGpuLease` (surviving `vite.config.ts` per-request handler recreation).
*   **Local-GPU-only scoping & async `202` grace window:**
    *   Wrap local GPU execution paths in `acquireInteractiveLease(routeTag)` with `try/finally` release: local `/api/generate` (excluding `dry_run=true` and hosted Ideogram Cloud API branches), `/api/comfy/magic-prompt`, mutating `/api/ollama/*` routes, and `POST /api/vision/compare-sidecar`.
    *   When `/api/generate` returns HTTP `202 Accepted` (`waitForCompletion: false`), call `extendInteractiveGraceWindow(routeTag, graceMs)` (default `5 s`) so the vision queue holds off until ComfyUI `/queue` registers the newly submitted job.
*   **Pre-dequeue checks & non-spinning pause loop (`src/server/vision-queue.ts`):**
    *   Check `#paused`, `isInteractiveLeaseActive()`, and external ComfyUI `/queue` (`runningCount === 0 && pendingCount === 0`) **before** calling `#pickNextPending()`.
    *   Report `pausedReason` in strict precedence order: `'user' > 'yielding_to_generation' > 'comfy_busy'`.
    *   While yielding to interactive leases or external ComfyUI, remain paused and poll periodically until idle or cancelled—never falling through into concurrent GPU execution after `120 s`.
    *   Guard `#drainLoop`'s `finally` block with `if (this.#pending.length > 0 && !this.#paused) this.#scheduleDrain();` and wake explicitly inside `setPaused(false)` so pausing never spins microtasks.

### 3. Milestone 2B — 9-Store `ideogram-harvest-v1` IndexedDB, Workspace Hardening, Stage 0 Worker & Dual Backup

#### 2B.1 Dedicated 9-Store `ideogram-harvest-v1` Schema (`src/state/harvest-storage.ts`)

Separate IndexedDB database (`DB_NAME = 'ideogram-harvest-v1'`, `DB_VERSION = 1`) isolating bulk binary Blobs from `ideogram-studio-workspace` (`DB_VERSION = 2` unchanged). All writes use key-addressed `get`/`put`/`delete` inside single or multi-store `idbBatchTx` transactions—zero `idbGetAll()` read-modify-write amplification.

| Object Store | Key Path | Indexes | Contents & Retention |
| --- | --- | --- | --- |
| `blobs` | `contentHash` | — | `{ contentHash, blob, mimeType, byteLength, refCount, pinnedByPaletteItemIds, createdAt }`. |
| `proxies` | `contentHash` | — | `{ contentHash, blob, mimeType, width, height }` (`mid_1024` serving VLM uploads + zoomed pasteboard LOD). |
| `thumbs` | `contentHash` | — | `{ contentHash, blob, mimeType, width, height }` (`thumb_256` feeding WebGPU `texture_2d_array` + triage). |
| `crops` | `cropKey` | `by_sourceHash` | `{ cropKey, sourceContentHash, recipe, blob, mimeType, createdAt }` keyed by `${contentHash}:${y0}_${x0}_${y1}_${x1}:p${pad}:v1`. |
| `boards` | `projectId` | `by_updatedAt` | `HarvestProjectRecord`: project metadata, `collections: HarvestCollectionRecord[]`, `comparedPairKeys: string[]`, active model settings (viewport stays tab-local). |
| `items` | `itemId` | `by_project`, `by_hash` | `HarvestReferenceCard`: `{ itemId, projectId, collectionId: string \| null, contentHash, x, y, width, height, title, stage0Report, embeddedMeta, createdAt }`. |
| `observations` | `observationId` | `by_hash`, `by_jobId` | `HarvestObservationRecord`: immutable wrapper `{ observationId, contentHash, jobId, promptHash, observation, measuredElementPalettes, cropQualityByIndex, createdAt }`. Projects resolve observations via `items.by_project` → `contentHash`. |
| `entities` | `entityId` | `by_project`, `by_kind` | Mutable `HarvestEntity`: `{ entityId, projectId, kind, canonicalName, visualDescriptor, aliases, status: 'tentative' \| 'confirmed' \| 'rejected', memberRefs, mergedIntoId, conflictFlags, updatedAt }`. |
| `jobs` | `jobId` | `by_project`, `by_status`, `by_createdAt` | Unified client queue + telemetry log (`HarvestJobRecord`): tracks queued, in-flight, completed, failed, and cancelled jobs (replacing separate `batch_logs`). |

*   **Storage quota & promotion-pin GC:** Before any bulk import, call `navigator.storage.estimate()` and request `navigator.storage.persist()` once per session, surfacing a non-blocking `<en-alert>` when projected usage exceeds `80%`. Deleting Reference Cards decrements `blobs.refCount` inside the same transaction; orphaned `blobs`/`proxies`/`thumbs`/`crops` are pruned only when `refCount === 0 && pinnedByPaletteItemIds.length === 0`. Deleting a promoted item from `/elements` releases its pin in `ideogram-harvest-v1` (and unreferenced blobs prune on the next GC pass).
*   **Isolated cross-tab sync:** Emit debounced delta envelopes `{ store, changedIds, rev }` on a dedicated `BroadcastChannel('ideogram-harvest-sync')` so `/harvest` tabs stay synchronized without waking open `/canvas`, `/boards`, or `/elements` tabs on `ideogram-workspace-sync`.

#### 2B.2 Safe Hardening of `src/state/workspace-storage.ts` & `/elements` Provenance

Without changing `DB_VERSION = 2` or widening `StudioSurface` (`'form' | 'canvas' | 'boards'` stays unchanged so `src/state/generation-routing.ts` compiles untouched):

*   Attach `db.onversionchange = () => { db.close(); openDbPromise = undefined; }` inside `onsuccess`, and clear `openDbPromise = undefined` inside `onerror`, `onblocked`, and `catch` in `openWorkspaceDb()`.
*   Export `SharedPaletteOriginSurface = StudioSurface | 'harvest'` and widen only `SharedPaletteOrigin['surface']` to `SharedPaletteOriginSurface`.
*   Add optional `promotedFrom?: HarvestPromotionProvenance` to `SharedPaletteItemBase` and optional `cropRecipe?: HarvestCropRecipe` to `ElementPaletteItem` (strictly metadata-only—zero base64 `cropPreviewUrl` strings in `ideogram-studio-workspace`).
*   Update `ideogram-generations-app.ts` `#surfaceLabel(surface: SharedPaletteOriginSurface)` (`'harvest' → 'Harvest'`), render a `Promoted snapshot · Source card →` link (`/harvest?projectId=&itemId=`) inside `#renderAssetCard` and `#renderAssetDrawerBody`, lazily resolve crop thumbnails from `ideogram-harvest-v1` via `resolveHarvestCropObjectUrl(cropRecipe)` (revoking object URLs on disconnect with a graceful `"Source media unavailable"` fallback), and release `pinnedByPaletteItemIds` when a promoted item is deleted.

#### 2B.3 Single Stage 0 Web Worker, PNG Chunk Recovery & Crop Quality (`src/harvest/`)

*   **`src/harvest/stage0-pixel-pass.ts` (Modify):** Update `encodeDerivative` fallback chain from `image/webp → image/png` to `image/webp → image/jpeg (0.86) → image/png` to avoid 5–10× IndexedDB bloat on Safari.
*   **`src/harvest/png-metadata.ts` (Create, pure SSR-safe):** Scans raw PNG `tEXt` and uncompressed `iTXt` chunks (skipping compressed `iTXt` safely without dual-runtime zlib plumbing) to recover studio-authored Ideogram JSON prompts, seeds, or ComfyUI workflow metadata into `HarvestEmbeddedMeta`.
*   **`src/harvest/crop-quality.ts` (Create, pure SSR-safe + canvas cropper):** Evaluates `[y_min, x_min, y_max, x_max]` boxes against `normalizedWidth`/`normalizedHeight` and Stage 0 sharpness to emit versioned `HarvestCropRecipe` (`paddingPct: 0.04`, `derivationMode: 'raw-bbox'`, `recipeVersion: 1`) and `CropQualityReport` (`good` / `fair` / `poor` non-blocking warnings for small short edge, extreme aspect ratio, border clipping, or low sharpness), plus `renderBBoxCropBlob(sourceBlob, recipe)`.
*   **`src/harvest/stage0-worker.ts` + `src/harvest/stage0-worker-client.ts` (Create):** Single dedicated ES module Web Worker executing all four media operations off the main thread (`runStage0` including `extractPngEmbeddedMeta`, `measureElementPalettes`, `sliceCrop`, and `renderLabeledComparisonThumb`), relying on `runStage0PixelPass`'s existing `detectRasterImageMimeType` magic-byte allowlist (which already rejects SVG/XML with `Stage0DecodeError`). `stage0-worker-client.ts` falls back asynchronously to main-thread execution for all four operations when `Worker` or `OffscreenCanvas` is unavailable, and uses strict local structural typing for worker `self` (zero `any`, compatible with `tsconfig.json`).

#### 2B.4 Dual Local Archive Backup (`src/harvest/harvest-archive.ts`, Locked Decision 2)

*   **Manifest contract (`HarvestArchiveManifest`, `archiveVersion: 1`):** Serializes only durable project data: `{ archiveVersion: 1, exportedAt, project, items, observations, entities, blobs: readonly { contentHash, mimeType, byteLength, ext }[] }`. Explicitly excludes regenerable `proxies`, `thumbs`, `crops`, and ephemeral `jobs`. Uses a locked MIME-to-extension map (`image/png → 'png'`, `image/jpeg → 'jpg'`, `image/webp → 'webp'`, `image/gif → 'gif'`, `image/avif → 'avif'`).
*   **Primary path (File System Access API `showDirectoryPicker`):** Typed with minimal local structural TypeScript interfaces (zero `any`, no `@types/wicg-file-system-access` dependency). Writes `manifest.json` and incrementally writes only missing `blobs/<contentHash>.<ext>` originals into the chosen folder.
*   **Portable fallback path (`.harvest.zip` via `fflate`):** Uses the vetted `fflate` npm package (newest version per `AGENTS.md`, `level: 0` uncompressed store mode) for `.harvest.zip` export and import instead of bespoke ZIP64 framing.
*   **Blob-first validated restore & collision policy:** Both restore paths validate archive bounds (rejecting `../` or absolute paths, enforcing max entry count and max byte limits), verify every blob with `detectRasterImageMimeType` and `SHA-256 === contentHash`, write verified blobs *before* metadata in `idbBatchTx`, recompute `blobs.refCount`, and queue Stage 0 regeneration of `proxies`/`thumbs`. When an imported `projectId` already exists locally, default to forking a fresh `projectId` (`"${name} (Imported)"`) unless the user explicitly selects **Replace existing project**.

### 4. Milestone 2C — Generic 2D Viewport & Concrete `/harvest` WebGPU/JIT-DOM Pasteboard (Locked Decision 5)

#### 2C.1 Headless 2D Viewport Controller (`src/canvas/spatial-viewport-controller.ts`)

Pure, SSR-safe TypeScript controller backed by `Signal.State` / `Signal.Computed`, reusable across `/harvest`, `/canvas`, `/boards`, and `/boards-pro`:

*   Coordinate transforms: `screenToWorld(sx, sy)`, `worldToScreen(wx, wy)`, `worldToNormalizedBBox(node, wx, wy)`, and `normalizedBBoxToScreen(node, bbox)`.
*   Camera operations: clamped zoom (`0.08..4.0`), cursor-anchored wheel/pinch zoom reusing `attachCanvasPinchZoom` (`src/components/canvas-pinch-zoom.ts`), space-drag / middle-mouse pan, `fitAll(nodes, padding)`, `fitSelection(nodeIds, padding)`, `fitBounds(bounds, padding)`, `hitTestMarquee(worldRect, nodes)`, and `nudgeSelection(dx, dy)` (`Arrow` / `Shift+Arrow`).
*   `src/canvas/webgpu-renderer.ts` is left untouched in Phase 2.

#### 2C.2 Concrete `/harvest` Hybrid WebGPU/JIT-DOM Pasteboard (`src/components/ideogram-pasteboard-stage.ts` + `src/canvas/pasteboard-gpu-plane.ts`)

Decoupled from IndexedDB via a thin `PasteboardImageSource` (`getThumbBitmap(key)`, `getHiResBitmap(key)`) so storage stays injectable while component UX stays concrete to `/harvest` (generalization for `/boards` and `/boards-pro` happens in their adoption follow-up):

*   **Bottom WebGPU `<canvas>` plane (`pasteboard-gpu-plane.ts`, `~150–180 MB` VRAM envelope at 300 cards):**
    *   **Chunked `texture_2d_array<f32>` thumbnails:** Allocates `256×256 × 64` layers per chunk (up to 5 chunks = 320 layers; stays well within WebGPU's guaranteed `maxTextureArrayLayers >= 256` per array) with isolated 9-level WGSL box-filter mipchains per layer and per-layer content UV sub-rects (preventing non-square aspect distortion and eliminating cross-tile mip bleeding). Scales linearly: `~22 MB` for 60 cards, `~105 MB` for 300 cards.
    *   **High-res LRU cache:** `4–8` mipmapped `mid_1024` texture slots (`~22–45 MB`) promoted from `PasteboardImageSource.getHiResBitmap` only when a card's on-screen pixel width exceeds the configurable high-res LOD threshold.
    *   **Rendered GPU layers & spotlight contract:** Infinite grid, Collection frames, instanced card quads with per-node opacity and optional per-pixel WGSL sRGB→OKLab ΔE color-match spotlight shader (`PasteboardSpotlightConfig { targetHex, threshold }` dimming non-matching pixels), instanced read-only bbox wireframes, and Bezier entity threads.
    *   **`Canvas2D` fallback & idle-gated `device.lost` recovery:** If `navigator.gpu` is absent or `device.lost` fires, falls back to `Canvas2D` drawing the same `ImageBitmap`s (using card-level `spotlightScore` opacity/ring highlight when spotlight mode is toggled), preserving viewport state, selection, and focus. Waits until queue/lease telemetry reports local GPU idle before retrying WebGPU rebuild (up to 3 idle-gated attempts + manual **Retry GPU acceleration** button). Exposes a deterministic `simulateDeviceLostForTest()` hook on `<ideogram-pasteboard-stage>` for Playwright verification.
*   **Top synchronized JIT DOM overlay:**
    *   Single `requestAnimationFrame` loop updates `transform: translate3d(...)` anchors strictly for the active subset (capped at `MAX_MOUNTED_CARD_OVERLAYS = 24`, prioritized deterministically: `focused/selected > hovered > closest to viewport center`) mounting `@en-reve/*` controls (`<en-button>`, `<en-badge>`, `<ideogram-color-strip>`, inline title edit, bbox click targets).
    *   Pairs with existing `<ideogram-zoom-controls>` (`src/components/ideogram-zoom-controls.ts`) for zoom/fit toolbar buttons.
    *   **Spatial ARIA focus proxy list:** Roving-tabindex buttons mirror visible cards and read-only extracted element overlays (`Tab`, Arrow navigation, `Enter` to inspect/select element bboxes, `Space` to pan, `Esc` to exit element selection or transient lens), honoring `prefers-reduced-motion`.
    *   **Distinct card vs. read-only element selection:** Clicking a card selects `selectedCardIds`; clicking an element bbox (or pressing `Enter` on a selected card) selects `selectedElementRef: { cardId, elementIndex }` with a distinct accent outline. Element bboxes are read-only in Phase 2 (never dragging or mutating immutable `HarvestObservation` records).

### 5. Milestone 2D — `/harvest` SSR Surface, Transient Lenses, Telemetry, Triage & Promotion

#### 2D.1 Additive SSR Surface Wiring & Navigation

Add `/harvest` across the existing SSR surface wiring **without** refactoring the 7 live page templates in `src/server/ssr-entry.ts` (keeping zero blast radius on existing routes):

1.  `harvest.html` (Vite client entry loading `/src/client/harvest-main.ts`).
2.  `src/client/harvest-main.ts` (top-of-file static import of `@lit-labs/ssr-client/lit-element-hydrate-support.js` matching `src/client/evals-main.ts`, `#en-reve-default-tokens` deduplication guard, `installIdeogramStudioThemeInBrowser(appearance)`, and `hydrate` vs. `render` branch via `hasLitHydrationMarkers`).
3.  `src/components/define-harvest.ts` (imports `./register-en-reve.js`, calls `registerStudioIconComponent()`, registers Harvest components + `<ideogram-surface-nav>`, `<ideogram-zoom-controls>`, `<ideogram-color-strip>`, `<ideogram-expandable-image>`, and exports `harvestRootTemplate(bootstrap)`).
4.  `vite.config.ts` (adds `/harvest`, `/harvest/`, `/harvest.html` to `SSR_PAGE_PATHS`, passes `harvestClientScriptSrc`, adds `harvest` to `rollupOptions.input`).
5.  `src/server/ssr-entry.ts` (keeps `@en-reve/ssr/install.js` imported first; adds `RenderHarvestDocumentOptions`, `renderHarvestComponentMarkup`, and `renderHarvestHtmlDocument` additively).
6.  `src/server/standalone.ts` and `src/server/api-handler.ts` (adds `/harvest` SSR paths, `harvestClientScriptSrc`/`harvestExtraHeadTags`, and `800 ms` non-blocking `visionStatus` bootstrap).
7.  `netlify/functions/ssr.mts` (forwards `harvestClientScriptSrc`/`harvestExtraHeadTags`, adds `'/harvest'` and `'/harvest.html'` to `config.path`, and explicitly passes `enableAsyncVisionQueue: false` matching `netlify/functions/api.mts`).
8.  `src/components/ideogram-surface-nav.ts` (adds `'harvest'` to `StudioNavSurface`, appends `Harvest` pill to `API_NAV_ITEMS` and `PRO_NAV_ITEMS`, hides `.lens-pill` when `active === 'harvest'`, and enables narrow-viewport horizontal scroll on `.surface-nav` so 5 pills never wrap or clip).

#### 2D.2 Pure `Signal.Computed` Transient View Lenses (`src/state/ideogram-harvest-store.ts`)

Stored `(x, y, collectionId)` coordinates on `HarvestReferenceCard` are immutable during filtering and sorting. `IdeogramHarvestStore` computes `projectedNodes: Signal.Computed<readonly HarvestStageNode[]>`:

*   **Filter dimensions:** Text query (card title, caption, sidecar tags, confirmed/tentative entities), OKLab color similarity (`computeMeanMinPaletteDeltaE`), visual-fingerprint similarity (weighted OKLab ΔE + `dHash` Hamming distance, labeled *"Visual fingerprint similarity (OKLab + dHash)"*), entity filter, and extraction status.
*   **Controls:** Mode toggle (`Highlight` dims non-matches in place vs. `Filtered` arranges matches into virtual grid coordinates `(vx, vy)`), boolean toggle (`Match all` AND vs. `Match any` OR with `k/m matched` badge), scope toggle (`This Collection` vs. `All Collections`), and persistent banner with one-click **Return to spatial board** (`Esc`).
*   **`"Added just now"` tray:** Cards dropped while excluded by an active filter persist at their real `(x, y)` coordinates and appear in a collapsible `"Added just now (N)"` tray.

#### 2D.3 Zero-LLM Candidate Pre-Gating & Wave-Triggered Collection Compare (Locked Decision 4)

*   `src/harvest/candidate-gating.ts` stays strictly zero-LLM (reusing sidecar token normalization helpers from `src/state/harvest-eval-scoring.ts` rather than invoking `POST /api/vision/compare-sidecar`). Configurable default scoring combines sidecar identity token overlap, OKLab palette similarity, and `dHash` similarity with a minimum affinity cutoff (`defaultMinAffinity = 0.35`) and per-wave cap (`defaultMaxAutoBatches = 12`).
*   **Wave-completion trigger:** Instead of a short completion debounce, `IdeogramHarvestStore` triggers `packComparisonBatches` when a Collection's pending single-image extraction count reaches `0` (or at a watermark of every `12` newly extracted cards), skipping already-compared canonical pair keys (`[hashA, hashB].sort().join('::')`) persisted on `HarvestProjectRecord.comparedPairKeys` and retaining any `uncomparedPairs[]` returned after `vision-extractor.ts` bisects (`N → N/2 → 2` floor). Ungrouped cards (`collectionId: null`) participate only in **Find Links Across Project**.
*   Each packed batch (`N=4`, cap `N=6`) renders individual `[IMG_1]..[IMG_N]` margin-labeled thumbnails (`<= 512 px`) via `renderLabeledComparisonThumb` in the Stage 0 worker and enqueues a `compare` job (`qwen4:latest`, `promptVersion: 'p2-v1'`, `batchReason: 'batch_limit' | 'added_during_run'`).
*   **Deterministic entity reconciliation & `d1-omni:2b` verification:** Incoming `BatchComparisonResult.entityLinks[]` match existing entities in the project by normalized `(kind, canonicalName)` or alias to append unlinked `memberRefs` without altering `confirmed` names/statuses, or create new `tentative` entities otherwise. When the user clicks **Verify with d1-omni** on cross-Collection or multi-batch overlap clusters (capped at `<= 96` probes per `VISION_QUEUE_LIMITS.maxConfirmItems`), `verifyEntityWithD1Omni(entityId)` attaches `conflictFlags` whenever `confirmed === false` or `confidence < 0.7` without auto-merging.

#### 2D.4 Two-Tier Telemetry, Bulk Entity Triage & `/elements` / Canvas Pro Handoff

*   **Two-tier telemetry (`src/components/ideogram-harvest-telemetry.ts`):** Reuses shared queue-status formatting helpers extracted from `src/components/ideogram-evals-harvest-panel.ts` (`renderVisionQueueStrip`).
    *   *Tier 1 (single-line status strip):* Plain-English active stage (`Extracting scenes · 18/40`, `Comparing Collection · 2 batches left`, `Queue paused`, `Yielding to active studio generation/LLM request`, `Yielding to ComfyUI`, or `Ollama offline`), Pause/Resume (`POST /api/vision/queue/control`), Cancel (`DELETE /api/vision/jobs/:jobId`), and Details toggle.
    *   *Tier 2 (expandable `<en-drawer>`):* Per-request table reading `GET /api/vision/queue` + IndexedDB `jobs` showing plain-English task label, secondary model ID, exact image count, split-reason `<en-badge>` (`Batch limit`, `Added during run`, `Model switch`, `Retry bisect`), queue wait vs. inference ms, Cancel, and per-batch **Retry** (re-enqueuing a fresh job from client IndexedDB `proxies`).
*   **Bulk entity triage (`src/components/ideogram-harvest-triage-drawer.ts`):** Groups `HarvestEntity` records by `HarvestEntityKind` with cropped member thumbnails, `tentative`/`confirmed`/`rejected` badges, and `d1-omni:2b` conflict indicators. Supports bulk Confirm/Reject, inline Rename, **Remove member** (splits any card out of a tentative or confirmed cluster), multi-select **Merge** (soft-archiving merged source entities with `mergedIntoId: targetEntityId`), and one-click **Undo merge** (restoring the archived source entity directly without mutating `observations`).
*   **Promotion & Canvas Pro handoff (`src/harvest/harvest-promotion.ts`):**
    *   Reuses `injectMeasuredColor` and `listBoxedElements` (`src/state/harvest-eval-color.ts`) when assembling measured palettes for extracted observations.
    *   Promotes metadata-only snapshots into `ideogram-studio-workspace` (`saveSharedPaletteItem`, `origin.surface = 'harvest'`, `canvasScopeId: null`, `promotedFrom`, `cropRecipe`, pinning `blobs.refCount` in `ideogram-harvest-v1`), displaying *"Promoted as a snapshot in `/elements` · linked back to source card"* and labeling board-local world-building tags with *"Saved on this board · Library promotion arrives in Phase 3"*.
    *   Provides Command-Click-capable `<a href="/canvas-pro">` (**"Open in Canvas Pro →"**) and `<a href="/canvas">` (**"API Canvas →"**) links on inspected cards calling `prepareHarvestCanvasSession(observation, card)` (validated by `validateCaptionPayload` with zero sidecar keys, writing `saveActiveCanvasSession(...)` inside `@click` and `@auxclick`, matching `src/components/ideogram-evals-app.ts`, and disabling the links when `captionPayload === null` or validation has blocking errors).

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative 1: Active VRAM Eviction on Interactive Generation (`keep_alive: 0` / ComfyUI `/free`)

*   **Mechanism:** When `/api/generate` or `/api/comfy/magic-prompt` arrives while a vision job is running or resident, actively call Ollama with `keep_alive: 0` or ComfyUI `/free` to evict VLM weights immediately before allocating diffusion weights.
*   **Pros:** Frees VRAM faster when switching from a large vision wave to interactive image generation on constrained GPUs.
*   **Cons:** Forces cold model reloads (`15–40 s` penalty) when returning to queued vision jobs, risks aborting an in-flight Ollama stream mid-generation, and adds vendor-specific eviction calls across both Ollama and ComfyUI.
*   **Reason for Rejection:** Passive yield (preventing new vision launches while local interactive GPU leases or ComfyUI jobs are active) avoids forced cold reloads and mid-request aborts while protecting interactive runs from concurrent queue launches.

### Alternative 2: Single-File `.harvest.zip`-Only or Bespoke Zero-Dependency ZIP64 Codec

*   **Mechanism:** Either drop File System Access folder sync in favor of re-packing a monolithic `.harvest.zip` on every backup, or hand-roll a zero-dependency binary ZIP64 writer and central-directory parser.
*   **Pros:** Single `.harvest.zip` avoids Chromium-only directory picker branching; zero-dependency avoids adding an npm package.
*   **Cons:** Re-packing 150–300 originals into a full `.harvest.zip` on every incremental save incurs heavy repeated disk I/O; hand-rolling binary ZIP64 framing, CRC32, and path/size validation carries high format and security defect risk compared to a vetted library.
*   **Reason for Rejection:** Pairing File System Access incremental folder sync with `fflate` for uncompressed store-only `.harvest.zip` archives provides low-I/O desktop backups without hand-rolling binary archive parsing.

### Alternative 3: Server-Side Binary `.bin` Input Staging & Headless Auto-Resume WAL

*   **Mechanism:** Stage raw uploaded image bytes to `os.tmpdir()/ideogram-vision-queue/inputs/<jobId>/*.bin` with an atomic `journal.json` WAL and auto-resume interrupted jobs on Node startup with a 1-retry cap (`recovery_exhausted`).
*   **Pros:** Allows up to 16 already-submitted jobs to resume headlessly after a dev-server restart before `/harvest` is reopened.
*   **Cons:** Duplicates raw image binaries already persisted in browser `ideogram-harvest-v1` IndexedDB, adds `ENOSPC` risk on small `/tmp` (`tmpfs`) mounts, requires a WAL write-mutex and crash-loop state machine, and still stalls remaining cards in a 150-card wave until `/harvest` reopens.
*   **Reason for Rejection:** A bounded client feeder (`<= 16` jobs) paired with small JSON-only `outputs/<jobId>.json` persistence until ACK protects completed results across server restarts while cutting ~70% of server filesystem/recovery complexity.

### Alternative 4: Automatic Project-Wide Cross-Image Comparisons or Manual-Only Comparisons

*   **Mechanism:** Either run `N=4` comparison waves automatically across every Collection in a 150–300 image project after each import, or disable automatic comparisons completely.
*   **Pros:** Project-wide auto-compare finds cross-Collection links without extra clicks; manual-only uses zero comparison GPU time until requested.
*   **Cons:** Project-wide automatic comparison scales poorly across unrelated Collections; manual-only breaks the extraction-first discovery loop inside a newly imported Collection.
*   **Reason for Rejection:** Wave-triggered zero-LLM pre-gated `N=4` batches scoped to each Collection provide fast local discovery without burning GPU time across unrelated Collections, while **Find Links Across Project** covers cross-Collection linking on demand.

### Alternative 5: Pure DOM/CSS Pasteboard, `Canvas2D`-Only Pasteboard, or Flat `4096×4096` WebGPU Atlas

*   **Mechanism:** Extend `<ideogram-board-canvas>`'s pure DOM layout, ship `Canvas2D` alone without WebGPU, or pack `256×256` thumbnails into flat `4096×4096 RGBA8` atlas pages.
*   **Pros:** Pure DOM reuses Lit templates; `Canvas2D`-only avoids GPU code; flat 2D atlases use a single `texture_2d<f32>` binding.
*   **Cons:** Pure DOM hitches during pinch-zoom across hundreds of cards; `Canvas2D`-only cannot run per-pixel WGSL OKLab spotlight shaders; flat `4096×4096` atlases suffer cross-tile mip bleeding and exceed `150 MB` VRAM at card #257 (`~179 MB` before LRU).
*   **Reason for Rejection:** Chunked `texture_2d_array<f32>` (`256×256 × 64` layers) paired with `Canvas2D` fallback and a synchronized `@en-reve/*` JIT DOM overlay eliminates cross-tile mip bleed, scales linearly (`~105 MB` at 300 cards), preserves per-pixel WGSL spotlighting, and keeps interactive chrome accessible.

### Alternative 6: Immediate `/boards` & `/boards-pro` Pasteboard Generalization and Bundling Milestone 2E

*   **Mechanism:** Build full `/boards` (`BoardArtboardRecord`) and `/boards-pro` (`TabletopSectionRecord`) adapter seams—wireframe artboards, overlay slot callbacks, resize events—and ship the cross-surface `<ideogram-harvest-drawer>` (Milestone 2E) inside Phase 2.
*   **Pros:** Unifies all spatial surfaces and the `Harvest` button workflow in one release.
*   **Cons:** Expands blast radius across four live production surfaces and risks designing speculative `/boards*` component adapters before the second consumer is wired.
*   **Reason for Rejection:** Keep `SpatialViewportController` surface-agnostic and `<ideogram-pasteboard-stage>` concrete to `/harvest` (decoupled from IndexedDB via `PasteboardImageSource`), deferring Milestone 2E and `/boards*` pasteboard generalization/adoption to dedicated follow-up specs.

### Alternative 7: Upgrading Shared `ideogram-studio-workspace` IndexedDB (`DB_VERSION` `2 → 3`)

*   **Mechanism:** Add Harvest binary Blob stores and graph tables directly inside `ideogram-studio-workspace` by bumping `DB_VERSION` from `2` to `3`.
*   **Pros:** Keeps all client data inside one IndexedDB database.
*   **Cons:** `openWorkspaceDb()` lacks `onversionchange` and caches `null` on `onblocked`/`onerror`; bumping `DB_VERSION` risks tab-open upgrade deadlocks, `VersionError` rollback hazards, and Blob quota contention with studio prompts.
*   **Reason for Rejection:** Isolating Harvest in `ideogram-harvest-v1` eliminates `DB_VERSION` migration hazards while allowing safe `onversionchange` + retry hardening on `workspace-storage.ts` at `DB_VERSION = 2`.

### Alternative 8: Browser-Only `navigator.locks` Vision Queue (No Local Node Queue)

*   **Mechanism:** Remove process-global server queueing and drive `/api/vision/*` as synchronous per-request calls coordinated across tabs via browser `navigator.locks`.
*   **Pros:** Avoids any server-side queue state on local Node.
*   **Cons:** Regresses Phase 1's async `/api/vision/jobs` contract, breaks passive cross-route GPU leasing against `/api/generate` and `/api/ollama/*`, and forces `/harvest` tabs to stay open to advance already-submitted jobs.
*   **Reason for Rejection:** Process-global `VisionQueueManager v2` with JSON-only output persistence survives Vite handler reloads and dev-server restarts while remaining disabled (`enableAsyncVisionQueue: false`) on Netlify serverless deploys.

### Alternative 9: Destructive In-Place Spatial Reflow During Filtering/Sorting

*   **Mechanism:** Mutate persisted `(x, y)` card coordinates when users filter or sort a Harvest Project.
*   **Pros:** Uses one layout pipeline for both default and filtered views.
*   **Cons:** Destroys spatial memory on moodboards and pollutes undo history.
*   **Reason for Rejection:** Pure `Signal.Computed` transient lenses (`Highlight` / `Filtered`) preserve persisted `(x, y)` coordinates with zero IndexedDB writes.

### Alternative 10: Silent Auto-Merging of Cross-Image Entity Links

*   **Mechanism:** Automatically merge high-similarity VLM entity links into canonical `HarvestEntity` records without user review.
*   **Pros:** Eliminates the triage confirmation step.
*   **Cons:** Silently corrupts canonical characters, costumes, and locations across lighting or wardrobe shifts.
*   **Reason for Rejection:** Every automated link starts `tentative` and requires explicit user confirmation/merge in the triage drawer, with non-destructive **Remove member** and **Undo merge**.

### Alternative 11: Live `d1-omni:2b` Inference for "Search by Image"

*   **Mechanism:** Run live `d1-omni:2b` queries across every Reference Card whenever the user searches by visual similarity.
*   **Pros:** Semantic matching beyond pixel statistics.
*   **Cons:** Scales linearly in GPU time (`O(N)` calls per query) and contends with extraction waves.
*   **Reason for Rejection:** Instant local OKLab + `dHash` visual-fingerprint similarity serves interactive search offline, reserving `d1-omni:2b` for targeted cluster verification.

### Alternative 12: Upfront Background-Removed Cutouts or ComfyUI Re-Rendered Reference Plates

*   **Mechanism:** Run segmentation or ComfyUI diffusion re-renders on every extracted element bbox during ingest.
*   **Pros:** Potentially cleaner isolated subject plates.
*   **Cons:** Adds heavy GPU latency and identity-drift risk before Phase 4 `/evals` establishes whether raw bbox crops degrade `ReferenceMultiLatent` fidelity.
*   **Reason for Rejection:** Versioned `raw-bbox` `HarvestCropRecipe` records + non-blocking `CropQualityReport` warnings keep Phase 4 cutout/re-render upgrades nondestructive.

--------------------------------------------------------------------------------

## Risks & Mitigations

| Risk / Failure Mode | Impact | Mitigation |
| --- | --- | --- |
| **Long-running 150–300 image wave interruptions** (`~73 min` for 150 cards, `~2.4 h` for 300 cards at `29.2 s` p50; laptop sleep, Ollama crash, or dev-server restart) | Unfinished jobs stall or duplicate on reconnect. | Bounded client feeder (`<= 16` in-flight) tracks job state in `ideogram-harvest-v1` `jobs`; completed results persist in `outputs/<jobId>.json` (`24 h` TTL) until ACK; idempotent replay indexes `observations` by `by_jobId` to prevent duplicate writes. |
| **Single in-flight GPU overlap under passive yield** | Starting ComfyUI `/api/generate` while one `qwen4:latest` vision job is mid-inference (`29–120 s`) can overlap VRAM briefly on constrained GPUs. | Passive lease + `5 s` post-`202` grace window + ComfyUI `runningCount === 0 && pendingCount === 0` prevent any *new* vision job from launching concurrently; Tier 1 strip exposes one-click **Pause** / **Cancel** (`DELETE /api/vision/jobs/:jobId`) if the user wants immediate headroom. |
| **Browser IndexedDB eviction & Safari storage bloat** | Clearing site data or Safari WebP→PNG fallback can exhaust quota or erase hours of extraction work. | `navigator.storage.estimate()` / `persist()` warns at `>= 80%`; `encodeDerivative` falls back to `image/jpeg` (`0.86`) before PNG; dual FS Access + `fflate` `.harvest.zip` backup lets users recover backed-up projects. |
| **VLM OCR (`0.58`), semantic sidecar (`0.69`), and `d1-omni:2b` specificity drop (`1.00 → 0.72` at `N=6`)** | Noisy extracted tags or false-positive confirmation links entering user clusters. | Immutable `observations` remain isolated from mutable `entities`; all automated links begin `tentative`; `d1-omni:2b` runs only on explicit targeted probes (`<= 96` cap) and attaches `conflictFlags` without auto-merging. |
| **Crafted `.harvest.zip` / folder restore archive** | Path traversal (`../`), zip bombs, or smuggled SVG payloads bypassing ingest validation. | Blob-first validated restore rejects relative/absolute traversal paths, caps entry count and total bytes, verifies every blob with `detectRasterImageMimeType` + `SHA-256 === contentHash`, and rebuilds `blobs.refCount` transactionally. |
| **WebGPU `device.lost` during local AI VRAM spikes** | Blank canvas or repeated rebuild crashes while Ollama/ComfyUI is busy. | Immediate fallback to `Canvas2D` preserving viewport/selection; idle-gated rebuild retries only after queue/lease telemetry reports GPU idle (max 3 attempts + manual **Retry GPU acceleration**). |
| **24-hour unacknowledged output TTL expiration** | If `/harvest` stays closed for >24 hours after a dev-server restart, un-ACKed `outputs/<jobId>.json` files expire. | Client `jobs` store detects missing server results on reconnect and lets the user re-run remaining cards from persisted IndexedDB `proxies`. |

--------------------------------------------------------------------------------

## Non-Functional Requirements

### Security & Privacy

*   **CSRF & Origin Safety:** All mutating vision endpoints—including `POST /api/vision/queue/control`, `POST /api/vision/jobs`, `POST /api/vision/jobs/ack`, and `DELETE /api/vision/jobs/:jobId`—use existing `isCrossSiteVisionRequest` (rejecting mismatched `Origin`, `Origin: 'null'`, and `Sec-Fetch-Site: cross-site` with HTTP `403`) and localhost-only Ollama/ComfyUI access. No API keys (`OLLAMA_API_KEY`, `IDEOGRAM_API_KEY`) enter client bundles, IndexedDB, or archive exports.
*   **Ingest & Staging Hygiene:** Reject raw SVG/XML files on ingest and archive restore via `detectRasterImageMimeType` (preventing script execution if opened via direct `blob:` navigation, `<object>`/`<iframe>`, or inline DOM injection). Normalize EXIF orientation via `createImageBitmap(blob, { imageOrientation: 'from-image' })` before generating proxies, thumbnails, or bbox coordinates. Validate `jobId` strictly before resolving `outputs/<jobId>.json` inside `os.tmpdir()/ideogram-vision-queue/` (`mode: 0o700`). Never fetch arbitrary external image URLs server-side.
*   **Local-Only Data Ownership:** Reference images and extracted metadata stay on the user's machine. Hosted Netlify deployments serve `/harvest` SSR and offline Stage 0 features with `enableAsyncVisionQueue: false` in both `netlify/functions/api.mts` and `netlify/functions/ssr.mts`.

### Performance & Latency

*   **Stage 0 Main-Thread Isolation:** Single module Web Worker keeps UI responsive during bulk drops; pure pixel-buffer compute targets `< 20 ms/image` on `<= 256×256` RGBA8 buffers on modern desktop CPUs, separate from `~30–120 ms/image` browser decode and WebP/JPEG derivative encoding (matching Phase 1 calibration).
*   **Bounded GPU & RAM Envelopes:**
    *   WebGPU pasteboard VRAM scales linearly via chunked `texture_2d_array<f32>` (`~22 MB` at 60 cards, `~105 MB` at 300 cards) plus `4–8` mipmapped `mid_1024` LRU slots (`~22–45 MB`), staying within `~150–180 MB` total texture VRAM at the 300-card ceiling.
    *   JIT DOM overlay caps mounted card control subtrees at `<= 24` simultaneous active cards with deterministic tie-breaking.
    *   Bounded client feeder (`<= 16` in-flight jobs) keeps server in-memory input payloads well under `VISION_QUEUE_LIMITS.maxQueuedBytes` (`128 MB`).
*   **VLM & Comparison Latency Baselines (Pinned Phase 1 Runs):**
    *   Single-image extraction (`qwen4:latest`, `p2-v2`): `29.2 s` all-trial p50 (`28.81 s` warm-only p50), `120 s` per-call abort timeout.
    *   Collection batch comparison (`qwen4:latest`, `p2-v1`, `N=4`, cap `N=6`): `~6–9 s` per batch with server-side bisect-on-failure (`N → N/2 → 2` floor in `vision-extractor.ts`).
    *   `d1-omni:2b` targeted verification: `~0.3 s` per candidate probe (`2.4–12.9 s` total for `8–42` probe batches), capped at `<= 96` items per request.

### Storage Durability & Browser Resilience

*   **IndexedDB Isolation & GC:** `ideogram-harvest-v1` uses 9 stores, key-addressed `idbBatchTx` transactions, `blobs.refCount` + `pinnedByPaletteItemIds` GC, `>= 80%` quota warnings, and isolated `BroadcastChannel('ideogram-harvest-sync')` deltas.
*   **WebGPU `device.lost` & Degraded Browsers:** Automatic `Canvas2D` fallback when `navigator.gpu` is absent or `device.lost` fires, with idle-gated WebGPU rebuild from `PasteboardImageSource` (`thumbs` Blobs) and zero loss of selection or viewport position.

### Accessibility & SSR Conformance

*   **SSR + Declarative Shadow DOM:** `/harvest` renders valid HTML via Lit SSR (`@en-reve/ssr/install.js` imported first) with zero browser-global evaluation at import time and hydration via `hasLitHydrationMarkers`.
*   **Keyboard & Automated Accessibility:** Spatial ARIA focus proxies support `Tab`, Arrow keys, `Enter`, `Space`, and `Esc` across Reference Cards, read-only element bboxes, lenses, telemetry, and triage drawers, targeting zero critical/serious `@axe-core/playwright` violations and honoring `prefers-reduced-motion`.

### Rollout & Rollback

*   **Additive Surface Rollout:** `/harvest` ships as a new standalone route without modifying existing `/boards`, `/boards-pro`, `/canvas`, or `/canvas-pro` renderers (including `src/canvas/webgpu-renderer.ts`) and without refactoring the 7 existing page templates in `src/server/ssr-entry.ts`. `ideogram-studio-workspace` stays at `DB_VERSION = 2` with additive optional fields (`promotedFrom`, `cropRecipe`).
*   **Safe Rollback:** Reverting the Phase 2 branch leaves `ideogram-studio-workspace` v2 records readable without `VersionError`; orphaned `ideogram-harvest-v1` IndexedDB data or `os.tmpdir()/ideogram-vision-queue/` JSON outputs do not affect other studio surfaces.

--------------------------------------------------------------------------------

## Additional Resources

*   [Harvest Phase 1 Design Doc](./harvest-phase1-vision-evals.md) — Phase 1 extractor, async vision queue, and `/evals` benchmark specification.
*   [Phase 1 Single-Image Baseline](../../evals-results/baselines/harvest-single-grounding-v1.baseline.json) — Pinned `p2-v2` Suite 9 baseline (`run_my0w8uwu_f34c`).
*   [Phase 1 Batch Co-Occurrence Baseline](../../evals-results/baselines/harvest-batch-cooccurrence-v1.baseline.json) — Pinned `p2-v1` Suite 10 baseline (`run_my085bm4_e51z`).
*   [Project Rules (AGENTS.md)](../../AGENTS.md) — Lit SSR, `@en-reve/*`, `signal-polyfill`, Netlify-first, and Playwright/Vitest testing standards.

--------------------------------------------------------------------------------

## Future Improvements

*   **Milestone 2E (Follow-up Spec):** Lightweight cross-surface in-situ `<ideogram-harvest-drawer>` triggered from `Harvest` buttons on `/boards-pro`, `/boards`, `/canvas`, and `/elements` (instant Stage 0 + opt-in Vision Pass + `"Send to /harvest Board"`), plus optional studio-generation cross-referencing (`generation_snapshots`).
*   **`/boards` & `/boards-pro` Pasteboard Generalization & Adoption (Follow-up Spec):** Generalize `<ideogram-pasteboard-stage>` (wireframe artboard rendering, overlay slot callbacks, mutation events) and migrate `/boards` and `/boards-pro` after `/harvest` validates the chunked WebGPU/JIT-DOM renderer in local use.
*   **Phase 3 — Expanded `/elements` World-Building Seed Types:** Promote `character`, `costume`, `location`, `prop`, `season`, `time_of_day`, and `composition` into `/elements` with a unified asset-kind registry and `entityId` reverse provenance.
*   **Phase 4 — Deep Clustering & Reference-Crop Fidelity `/evals`:** Benchmark raw bbox crops against background-removed cutouts and ComfyUI re-rendered reference plates in `ReferenceMultiLatent` generations, upgrading `HarvestCropRecipe.derivationMode` nondestructively where justified.
*   **Phase 5 — `/harvest-pro` & Dedicated Backend Specification:** Add Pro-lens curation workflows and an external server/database sync specification for 1,000+ image projects.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Phase 2 Core is organized into **two independently buildable, testable commit batches** so every milestone boundary passes `npm run typecheck`, `npm run lint`, `npm run build`, and targeted tests before advancing:

*   **Batch 1 (Milestones 2A + 2B):** Server queue output persistence, passive GPU lease, `POST /api/vision/queue/control`, `ideogram-harvest-v1` IndexedDB + `workspace-storage.ts` hardening, single Stage 0 worker, PNG metadata, crop quality, candidate pre-gating, dual archive backup (`fflate`), promotion helpers, and unit tests.
*   **Batch 2 (Milestones 2C + 2D):** Generic `SpatialViewportController`, concrete `/harvest` WebGPU `texture_2d_array` + `Canvas2D` + JIT-DOM pasteboard, `/harvest` Signal store & Lit components, additive SSR wiring (Vite, standalone, Netlify with `enableAsyncVisionQueue: false`), `<ideogram-surface-nav>`, `/elements` provenance UI, docs, and Playwright E2E + `@axe-core/playwright` suite.

No existing `/boards`, `/boards-pro`, `/canvas`, or `/canvas-pro` pages or renderers (including `src/canvas/webgpu-renderer.ts`) are modified in Phase 2.

### Locked TypeScript Domain & Store Schemas (`src/schema/harvest-types.ts`)

```ts
export type VisionBatchSplitReason =
  | 'initial'
  | 'batch_limit'
  | 'added_during_run'
  | 'model_switch'
  | 'retry_bisect';

export type HarvestEntityKind =
  | 'character'
  | 'costume'
  | 'location'
  | 'prop'
  | 'text'
  | 'style'
  | 'season'
  | 'time_of_day';

export interface HarvestPromotionProvenance {
  readonly projectId: string;
  readonly itemId: string;
  readonly contentHash: string;
  readonly observationId?: string;
  readonly entityId?: string;
  readonly cropRecipe?: HarvestCropRecipe;
  readonly promotedAt: string;
}

export interface CropQualityReport {
  readonly cropWidthPx: number;
  readonly cropHeightPx: number;
  readonly aspectRatio: number;
  readonly touchesBorder: boolean;
  readonly sharpness: number;
  readonly grade: 'good' | 'fair' | 'poor';
  readonly warnings: readonly string[];
}

export interface HarvestEmbeddedMeta {
  readonly source: 'ideogram-json' | 'comfyui-workflow' | 'png-text';
  readonly promptJson?: string;
  readonly seed?: number;
  readonly model?: string;
  readonly rawKeywords: Readonly<Record<string, string>>;
}

export interface HarvestCollectionRecord {
  readonly collectionId: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly accentToken?: string;
  readonly createdAt: string;
}

export interface HarvestProjectRecord {
  readonly projectId: string;
  readonly name: string;
  readonly collections: readonly HarvestCollectionRecord[];
  readonly comparedPairKeys: readonly string[];
  readonly settings: {
    readonly extractModelId: string;
    readonly compareModelId: string;
    readonly confirmModelId: string;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HarvestReferenceCard {
  readonly itemId: string;
  readonly projectId: string;
  readonly collectionId: string | null;
  readonly contentHash: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly title: string;
  readonly stage0Report: Stage0PixelReport;
  readonly embeddedMeta: HarvestEmbeddedMeta | null;
  readonly createdAt: string;
}

export interface HarvestObservationRecord {
  readonly observationId: string;
  readonly contentHash: string;
  readonly jobId: string;
  readonly promptHash: string;
  readonly observation: HarvestObservation;
  readonly measuredElementPalettes: readonly (readonly string[])[];
  readonly cropQualityByIndex: Readonly<Record<number, CropQualityReport>>;
  readonly createdAt: string;
}

export interface HarvestEntityMemberRef {
  readonly itemId: string;
  readonly contentHash: string;
  readonly elementIndex?: number;
}

export interface HarvestEntityConflictFlag {
  readonly itemId: string;
  readonly source: 'd1-omni';
  readonly confirmed: boolean | null;
  readonly confidence: number | null;
  readonly checkedAt: string;
}

export interface HarvestEntity {
  readonly entityId: string;
  readonly projectId: string;
  readonly kind: HarvestEntityKind;
  readonly canonicalName: string;
  readonly visualDescriptor: string;
  readonly aliases: readonly string[];
  readonly status: 'tentative' | 'confirmed' | 'rejected';
  readonly memberRefs: readonly HarvestEntityMemberRef[];
  readonly mergedIntoId: string | null;
  readonly conflictFlags: readonly HarvestEntityConflictFlag[];
  readonly updatedAt: string;
}

export interface HarvestJobRecord {
  readonly jobId: string;
  readonly projectId: string;
  readonly collectionId: string | null;
  readonly operation: 'extract' | 'compare' | 'confirm';
  readonly provider: VisionProviderId;
  readonly modelId: string;
  readonly itemIds: readonly string[];
  readonly contentHashes: readonly string[];
  readonly entityId?: string;
  readonly batchReason: VisionBatchSplitReason;
  readonly phase: VisionJobPhase;
  readonly queueWaitMs?: number;
  readonly elapsedMs: number;
  readonly bisectCount: number;
  readonly errorCode?: VisionExtractionErrorCode;
  readonly errorMessage?: string;
  readonly acknowledged: boolean;
  readonly createdAt: string;
  readonly completedAt?: string;
}

export interface HarvestArchiveManifest {
  readonly archiveVersion: 1;
  readonly exportedAt: string;
  readonly project: HarvestProjectRecord;
  readonly items: readonly HarvestReferenceCard[];
  readonly observations: readonly HarvestObservationRecord[];
  readonly entities: readonly HarvestEntity[];
  readonly blobs: readonly {
    readonly contentHash: string;
    readonly mimeType: string;
    readonly byteLength: number;
    readonly ext: 'png' | 'jpg' | 'webp' | 'gif' | 'avif';
  }[];
}
```

### Target Files — Batch 1 (Milestones 2A + 2B)

#### 1. `package.json` (Modify)
*   **Type / Scope:** Dependencies manifest.
*   **Proposed Changes:** Install the newest version of `fflate` (per `AGENTS.md` dependency rules) for store-only `.harvest.zip` export/import in `src/harvest/harvest-archive.ts`.
*   **Rationale:** Eliminates bespoke ZIP64 binary framing and central-directory parser risks.

#### 2. `src/schema/harvest-types.ts` (Modify)
*   **Type / Scope:** Shared SSR-safe TypeScript schemas & constants.
*   **Proposed Changes:**
    *   Export `HARVEST_PHASE2_DEFAULTS` referencing `HARVEST_PROMPT_VERSION` (`'p2-v2'`), `comparePromptVersion: 'p2-v1'`, `extractModelId: 'qwen4:latest'`, `compareModelId: 'qwen4:latest'`, `confirmModelId: 'd1-omni:2b'`, `compareBatchSize: 4`, `compareBatchCap: 6`, `allowFallback: false`, `maxClientInFlightJobs: 16`, and `completedOutputTtlMs: 24 * 60 * 60 * 1000`.
    *   Add `VisionBatchSplitReason` and add optional `batchReason?: VisionBatchSplitReason` to `VisionJobConfigPayload`.
    *   Extend `VisionQueuedJobSummary` with optional `batchReason`, `queueWaitMs`, `startedAt`; extend `VisionQueueSnapshot` with optional/defaulted `paused?: boolean` and `pausedReason?: 'user' | 'yielding_to_generation' | 'comfy_busy' | null` (set always by `VisionQueueManager.getSnapshot()`).
    *   Export all Phase 2 interfaces defined in the schema block above.
*   **Rationale:** Centralizes Phase 1 baseline defaults and all Phase 2 contracts in one SSR-safe module without breaking existing `VisionExtractionErrorCode` or `VISION_ERROR_HTTP_STATUS`.

#### 3. `src/server/gpu-lease.ts` (Create)
*   **Type / Scope:** Local Node process-global passive GPU lease arbiter.
*   **Proposed Changes:**
    *   Back state via `globalThis.__ideogramGpuLease` (surviving `vite.config.ts` handler recreation).
    *   Export `acquireInteractiveLease(routeTag: string): () => void` (idempotent `try/finally` release), `extendInteractiveGraceWindow(routeTag: string, graceMs?: number): void` (default `5000 ms` for async `202` `/api/generate`), `isInteractiveLeaseActive(): boolean`, `getActiveInteractiveRoutes(): readonly string[]`, and `resetGpuLeaseForTests(): void`.
*   **Rationale:** Implements Locked Decision 1 passive yield across local GPU endpoints without forced weight eviction.

#### 4. `src/server/vision-queue-journal.ts` (Create)
*   **Type / Scope:** Local Node synchronous JSON-only output persistence helper (`node:fs`, `node:crypto`, `node:os`, `node:path`).
*   **Proposed Changes:**
    *   Manage `outputs/<jobId>.json` under `process.env.IDEOGRAM_VISION_STAGING_DIR ?? resolve(os.tmpdir(), 'ideogram-vision-queue', sha256(cwd).slice(0, 12))` created with `mode: 0o700`.
    *   Validate `jobId` strictly (safe ID regex) before every path resolution.
    *   Provide synchronous `writeJobOutputAtomic(jobId, envelope)` (unique `outputs/<jobId>.<uuid>.tmp` → `renameSync`), `readJobOutput(jobId)`, `removeJobOutput(jobId)`, and `loadAndSweepOutputs(ttlMs)` (deleting expired `> 24 h` or corrupt JSON files and returning valid unacknowledged `VisionQueuedJobSummary[]`).
*   **Rationale:** Preserves unacknowledged completed observations across Vite/Node restarts while keeping `VisionQueueManager`'s existing synchronous methods intact and avoiding binary `.bin` staging in `/tmp`.

#### 5. `src/server/vision-queue.ts` (Modify)
*   **Type / Scope:** Process-global single-writer GPU queue manager.
*   **Proposed Changes:**
    *   Bump `QUEUE_SCHEMA_VERSION = 2`; add optional `stagingDir` and `enableDiskOutputs?: boolean` on `VisionQueueManagerConfig` (defaulting `true` in `getOrCreateProcessVisionQueue` when `asyncQueueSupported === true`, and `false` in bare `new VisionQueueManager` unless `stagingDir` is explicitly provided so Phase 1 tests remain isolated).
    *   On construction when `enableDiskOutputs`, load surviving `outputs/<jobId>.json` summaries into `#completedBuffer`; lazy-read full payloads in `getJob(jobId)`; write `outputs/<jobId>.json` on terminal state; delete output files inside `acknowledgeJobs(jobIds)` and `#pruneCompletedBuffer()` (`24 h` TTL aligned with disk).
    *   Update `#pickNextPending()` to prioritize waiting `operation === 'confirm'` jobs ahead of background `extract`/`compare` waves while keeping background waves model-sticky; stamp `'model_switch'` on `batchReason` when switching `(provider, modelId)` from `#lastModelKey`.
    *   Update `#drainLoop()` to check `#paused`, `isInteractiveLeaseActive()`, and external ComfyUI `/queue` (`runningCount === 0 && pendingCount === 0`) **before** `#pickNextPending()`, staying paused (`pausedReason` precedence: `'user' > 'yielding_to_generation' > 'comfy_busy'`) with no `120 s` fall-through; guard `finally` with `&& !this.#paused`; record `queueWaitMs` and `startedAt`.
    *   Add `async setPaused(paused: boolean): Promise<VisionQueueSnapshot>` (waking `#scheduleDrain()` when resumed).
*   **Rationale:** Fixes passive GPU yielding, pause spin, interactive confirm responsiveness, and restart output survival without breaking Phase 1 callers.

#### 6. `src/server/api-handler.ts` (Modify — Batch 1 Vision & Lease Changes)
*   **Type / Scope:** Local/serverless HTTP router (`createIdeogramRequestHandler`).
*   **Proposed Changes:**
    *   Add `POST /api/vision/queue/control` (`{ action: 'pause' | 'resume' }`) guarded by `isCrossSiteVisionRequest` (HTTP `403` on mismatched `Origin`, `Origin: 'null'`, or `Sec-Fetch-Site: cross-site`; HTTP `400` on invalid JSON/action; HTTP `501` when `enableAsyncVisionQueue === false`; HTTP `200` returning `await visionQueue.setPaused(...)`).
    *   Validate optional `config.batchReason` inside `POST /api/vision/jobs` (`VisionJobConfigPayload`, HTTP `400 schema_invalid` on unknown string) and forward to `visionQueue.enqueue(...)`.
    *   Wrap local GPU routes in `acquireInteractiveLease(pathname)` with `try/finally`: local `/api/generate` (skipping `dry_run` and Ideogram Cloud API branches, calling `extendInteractiveGraceWindow(pathname)` on async `202` return), `/api/comfy/magic-prompt`, mutating `/api/ollama/*` routes, and `POST /api/vision/compare-sidecar`.
*   **Rationale:** Completes Milestone 2A server API contracts independently of Milestone 2D SSR files so Batch 1 compiles and passes all tests standalone.

#### 7. `src/state/workspace-storage.ts` (Modify)
*   **Type / Scope:** Existing studio workspace storage (`ideogram-studio-workspace`, `DB_VERSION = 2` unchanged).
*   **Proposed Changes:**
    *   Keep `StudioSurface = 'form' | 'canvas' | 'boards'` unchanged (zero impact on `src/state/generation-routing.ts`) and keep `WorkspaceSyncTopic` unchanged (Harvest uses its own `BroadcastChannel`).
    *   Export `SharedPaletteOriginSurface = StudioSurface | 'harvest'` on `SharedPaletteOrigin['surface']`.
    *   Add optional `promotedFrom?: HarvestPromotionProvenance` to `SharedPaletteItemBase` and optional `cropRecipe?: HarvestCropRecipe` to `ElementPaletteItem` (metadata-only, no base64 preview strings).
    *   Harden `openWorkspaceDb()`: attach `db.onversionchange = () => { db.close(); openDbPromise = undefined; }` inside `onsuccess`, and reset `openDbPromise = undefined` inside `onerror`, `onblocked`, and `catch`.
*   **Rationale:** Supports metadata-only Harvest promotion snapshots and eliminates `openWorkspaceDb()` stuck-`null` / upgrade-lock hazards at `DB_VERSION = 2`.

#### 8. `src/state/harvest-storage.ts` (Create)
*   **Type / Scope:** Dedicated 9-store IndexedDB persistence layer (`ideogram-harvest-v1`, `DB_VERSION = 1`).
*   **Proposed Changes:**
    *   Create the 9 stores and exact indexes specified in `2B.1`: `blobs` (`contentHash`), `proxies` (`contentHash`), `thumbs` (`contentHash`), `crops` (`cropKey`, index `by_sourceHash`), `boards` (`projectId`, index `by_updatedAt`), `items` (`itemId`, indexes `by_project`, `by_hash`), `observations` (`observationId`, indexes `by_hash`, `by_jobId`), `entities` (`entityId`, indexes `by_project`, `by_kind`), `jobs` (`jobId`, indexes `by_project`, `by_status`, `by_createdAt`).
    *   Implement key-addressed `idbGet`, `idbPut`, `idbDelete`, `idbIndexGetAll`, atomic multi-store `idbBatchTx`, `putMediaBlobsWithRef`, `deleteCardsAndGcBlobs`, `pinBlobForPaletteItem` / `unpinBlobForPaletteItem`, `resolveHarvestCropObjectUrl(cropRecipe)`, and `checkStorageQuotaBeforeImport(estimatedBytes)` (`navigator.storage.estimate()` + once-per-session `persist()`, warning at `>= 80%`).
    *   Emit debounced deltas on `BroadcastChannel('ideogram-harvest-sync')`, returning an unsubscribe callback.
*   **Rationale:** Isolates 50–300 multi-tier image Blobs and graph records from `ideogram-studio-workspace` with promotion-safe GC and zero cross-surface channel noise.

#### 9. `src/harvest/stage0-pixel-pass.ts` (Modify)
*   **Type / Scope:** Existing browser Stage 0 media encoder.
*   **Proposed Changes:** Update `encodeDerivative` fallback sequence from `image/webp → image/png` to `image/webp → image/jpeg` (quality `0.86`) `→ image/png`.
*   **Rationale:** Prevents 5–10× IndexedDB derivative bloat on Safari where WebP canvas encoding is unavailable.

#### 10. `src/harvest/png-metadata.ts` (Create)
*   **Type / Scope:** Pure SSR-safe binary PNG chunk reader.
*   **Proposed Changes:** Export `extractPngEmbeddedMeta(bytes: Uint8Array): HarvestEmbeddedMeta | null` scanning PNG signature + uncompressed `tEXt` and uncompressed `iTXt` chunks (safely skipping compressed `iTXt`) to recover studio Ideogram JSON prompts, seeds, or ComfyUI workflow metadata.
*   **Rationale:** Recovers studio prompt provenance automatically when generated PNGs are dropped onto `/harvest` without dual-runtime zlib complexity.

#### 11. `src/harvest/crop-quality.ts` (Create)
*   **Type / Scope:** Pure SSR-safe bbox crop evaluator + browser crop slicer.
*   **Proposed Changes:** Export `buildRawBBoxCropRecipe`, `computeCropKey`, `evaluateCropQuality` (configurable defaults for min short edge, max aspect ratio, border margin, and sharpness emitting non-blocking `CropQualityReport` warnings), and `renderBBoxCropBlob(sourceBlob, recipe)`.
*   **Rationale:** Flags low-resolution, extreme-aspect, or border-clipped crops with non-blocking warnings before library promotion and versions crop recipes for Phase 4 `ReferenceMultiLatent` evaluations.

#### 12. `src/harvest/stage0-worker.ts` (Create)
*   **Type / Scope:** Single dedicated ES module Web Worker.
*   **Proposed Changes:**
    *   Define strict local structural interface for worker `self.postMessage(msg, transfer)` (zero `any`, compatible with `tsconfig.json`).
    *   Handle four typed operations: `runStage0` (invoking `runStage0PixelPass`—which already rejects SVG/XML via `detectRasterImageMimeType`—plus `extractPngEmbeddedMeta`), `measureElementPalettes`, `sliceCrop` (`renderBBoxCropBlob`), and `renderLabeledComparisonThumb`.
*   **Rationale:** Moves all Stage 0 decoding, encoding, crop slicing, and comparison thumbnail labeling off the UI thread.

#### 13. `src/harvest/stage0-worker-client.ts` (Create)
*   **Type / Scope:** SSR-safe single-worker client & async main-thread fallback.
*   **Proposed Changes:** Export `createStage0WorkerClient()` lazily spawning one module worker (`new Worker(new URL('./stage0-worker.ts', import.meta.url), { type: 'module' })`), queuing requests sequentially with `AbortSignal` support, and falling back asynchronously to main-thread implementations of all four operations when `Worker` or `OffscreenCanvas` is absent.
*   **Rationale:** Keeps main-thread panning responsive while capping peak simultaneous decoded `ImageBitmap` memory and remaining SSR-safe.

#### 14. `src/harvest/harvest-archive.ts` (Create)
*   **Type / Scope:** Dual-mode local backup/restore engine (Locked Decision 2).
*   **Proposed Changes:**
    *   Define minimal local structural TypeScript interfaces for `showDirectoryPicker`, `FileSystemDirectoryHandle`, and `FileSystemFileHandle` (zero `any`).
    *   **FS Access folder sync:** `syncProjectToDirectory` / `restoreProjectFromDirectory` writing `manifest.json` (`HarvestArchiveManifest`) and incrementally writing only missing `blobs/<contentHash>.<ext>`.
    *   **Portable `.harvest.zip` via `fflate`:** `exportProjectToZipBlob` (`level: 0` store mode) and `importProjectFromZipBlob`.
    *   **Blob-first validated restore:** Reject `../` or absolute paths, enforce max entry count (`2,000`) and max total bytes (`2 GB`), verify every blob with `detectRasterImageMimeType` + `SHA-256 === contentHash`, persist blobs before metadata in `idbBatchTx`, recompute `blobs.refCount`, queue Stage 0 regeneration of `proxies`/`thumbs`, and resolve `projectId` collisions by forking a new ID unless `onConflict: 'replace'` is selected.
*   **Rationale:** Protects local Harvest projects against storage eviction using incremental desktop folder sync plus a vetted portable ZIP library.

#### 15. `src/harvest/candidate-gating.ts` (Create)
*   **Type / Scope:** Pure SSR-safe zero-LLM candidate scorer & `N=4` batch packer (Locked Decision 4).
*   **Proposed Changes:**
    *   Reuse sidecar token normalization helpers from `src/state/harvest-eval-scoring.ts`.
    *   Export `canonicalPairKey(hashA, hashB)`, `scoreCardPairAffinity(cardA, obsA, cardB, obsB, weights?)`, and `packComparisonBatches(candidates, options)` packing uncompared pairs above `minAffinityScore` (`0.35`) into `N=4` batches (cap `N=6`, max auto waves `12`), honoring `scope: 'collection' | 'project'` and skipping `alreadyComparedPairKeys`.
*   **Rationale:** Limits `O(N²)` VLM comparison growth on large boards while prioritizing high-affinity uncompared pairs.

#### 16. `src/harvest/harvest-promotion.ts` (Create)
*   **Type / Scope:** Promotion & Canvas Pro / Canvas handoff helper.
*   **Proposed Changes:**
    *   Reuse `injectMeasuredColor` and `listBoxedElements` from `src/state/harvest-eval-color.ts`.
    *   Export `promoteHarvestElementToLibrary`, `promoteHarvestPaletteToLibrary`, `promoteHarvestStyleToLibrary`, and `promoteHarvestBackgroundToLibrary` writing metadata-only snapshots via `saveSharedPaletteItem` (`origin.surface = 'harvest'`, `canvasScopeId: null`, `promotedFrom`, `cropRecipe`, converting `IdeogramBBox` to `ElementFormDraft` via `projectExtractionToIdeogramDraft`) and calling `pinBlobForPaletteItem` in `ideogram-harvest-v1`.
    *   Export `prepareHarvestCanvasSession(observation, card): IdeogramFormDraft | null` validating via `validateCaptionPayload` (`src/schema/ideogram-validator.ts`) and returning `null` if `captionPayload === null` or validation has blocking errors; otherwise writing `saveActiveCanvasSession(...)` (matching `src/components/ideogram-evals-app.ts`).
*   **Rationale:** Writes metadata-only library snapshots with promotion-safe GC pins and reuses the studio's existing `saveActiveCanvasSession()` handoff for Command-Click `/canvas-pro` and `/canvas` navigation.

#### 17. `tests/unit/harvest-phase2-queue-and-lease.test.ts` (Create — Batch 1 Verification)
*   **Type / Scope:** Vitest contract tests for Milestone 2A.
*   **Proposed Changes:** Verifies `gpu-lease.ts` ref-counting and `5 s` async-`202` grace window; `vision-queue-journal.ts` atomic JSON write/read/ACK delete, `0o700` dir creation, path-traversal rejection, corrupt-JSON quarantine, and `24 h` TTL sweep; `VisionQueueManager` `confirm` front-of-queue priority, `#waitForExternalComfyIdle` (`runningCount === 0 && pendingCount === 0`, no `120 s` fall-through), non-spinning pause/resume, `config.batchReason` validation, and `POST /api/vision/queue/control` CSRF (`isCrossSiteVisionRequest`) + HTTP `501` serverless checks using mocked extractors.
*   **Rationale:** Verifies Milestone 2A server queue, lease, and output-persistence behaviors deterministically without live daemons.

#### 18. `tests/unit/harvest-phase2-storage-and-logic.test.ts` (Create — Batch 1 Verification)
*   **Type / Scope:** Vitest contract tests for Milestone 2B pure modules.
*   **Proposed Changes:** Verifies `png-metadata.ts` uncompressed `tEXt`/`iTXt` recovery, `crop-quality.ts` grading & `cropKey`, `candidate-gating.ts` affinity scoring / `N=4` packing / `alreadyComparedPairKeys` skipping, `harvest-archive.ts` `fflate` `.harvest.zip` round-trip + traversal/SVG/hash rejection + mocked FS Access folder sync, and `harvest-promotion.ts` `validateCaptionPayload` compliance with zero sidecar keys + `promotedFrom` metadata-only snapshots.
*   **Rationale:** Verifies Milestone 2B pure modules and Ideogram schema compliance in Node unit tests.

---

### Target Files — Batch 2 (Milestones 2C + 2D)

#### 19. `src/canvas/spatial-viewport-controller.ts` (Create)
*   **Type / Scope:** Pure SSR-safe `Signal.State` / `Signal.Computed` 2D viewport controller.
*   **Proposed Changes:** Manages `{ panX, panY, zoom, viewportWidth, viewportHeight }` (`0.08..4.0` zoom clamp), `screenToWorld`, `worldToScreen`, `worldToNormalizedBBox`, `normalizedBBoxToScreen`, `zoomAtScreenPoint`, `panByScreenDelta`, `fitAll(nodes, padding)`, `fitSelection(nodeIds, padding)`, `fitBounds(bounds, padding)`, `hitTestMarquee(worldRect, nodes)`, `nudgeSelection(dx, dy)`, and `attachPointerAndPinchHandlers` reusing `attachCanvasPinchZoom` (`src/components/canvas-pinch-zoom.ts`).
*   **Rationale:** Surface-agnostic camera math foundation shared across `/harvest` and future `/boards*` adoption.

#### 20. `src/canvas/pasteboard-types.ts` (Create)
*   **Type / Scope:** SSR-safe `/harvest` pasteboard stage types.
*   **Proposed Changes:** Export `HarvestStageGroup`, `HarvestStageNode`, `HarvestStageOverlayBox`, `HarvestStageEdge`, `PasteboardSpotlightConfig { targetHex: string; threshold: number }`, and `PasteboardImageSource { getThumbBitmap(key: string): Promise<ImageBitmap | null>; getHiResBitmap(key: string): Promise<ImageBitmap | null> }`.
*   **Rationale:** Decouples the WebGPU/Canvas2D renderer from IndexedDB without introducing speculative `/boards*` abstractions before adoption.

#### 21. `src/canvas/pasteboard-gpu-plane.ts` (Create)
*   **Type / Scope:** WebGPU `texture_2d_array<f32>` raster plane + `Canvas2D` fallback.
*   **Proposed Changes:**
    *   Allocates chunked `texture_2d_array<f32>` (`256×256 × 64` layers per chunk, isolated 9-level WGSL box-filter mipchains, per-layer content UV sub-rects, free-layer allocator) plus a `4–8` slot mipmapped `mid_1024` LRU cache (`~150–180 MB` total texture VRAM at 300 cards).
    *   Renders infinite grid, Collection frames, instanced card quads with per-pixel WGSL sRGB→OKLab ΔE spotlight (`PasteboardSpotlightConfig`), read-only bbox wireframes, and Bezier entity threads.
    *   Falls back to `Canvas2D` (card-level `spotlightScore` highlight fallback) when `navigator.gpu` is absent or `device.lost` fires; retries WebGPU rebuild only when queue/lease telemetry reports GPU idle (up to 3 attempts + manual retry trigger).
*   **Rationale:** Targets `60 fps` pan/zoom across 50–150 active cards (up to 300 ceiling), bounds pasteboard texture VRAM to `~150–180 MB` without tile bleed, and recovers from `device.lost` via `Canvas2D` fallback.

#### 22. `src/components/ideogram-pasteboard-stage.ts` (Create)
*   **Type / Scope:** Concrete `/harvest` Lit web component (`<ideogram-pasteboard-stage>`).
*   **Proposed Changes:**
    *   Pairs `<canvas>` (`pasteboard-gpu-plane.ts` + `SpatialViewportController`) with a same-frame `rAF`-synced JIT DOM overlay capped at `24` active cards (`focused/selected > hovered > closest to viewport center`), hosting `@en-reve/*` card controls and `<ideogram-zoom-controls>`.
    *   Renders roving-tabindex spatial ARIA focus proxies (`Tab`, Arrow keys, `Enter`, `Space`, `Esc`, `prefers-reduced-motion`).
    *   Enforces distinct card selection (`selectedCardIds`) vs. read-only element bbox selection (`selectedElementRef`); emits `pasteboard-select`, `pasteboard-select-element`, `pasteboard-move-nodes`, `pasteboard-move-group`, `pasteboard-drop-files`, `pasteboard-viewport-change`; exposes `simulateDeviceLostForTest()` for Playwright.
*   **Rationale:** Provides an accessible, SSR-safe 50–300 card spatial stage for `/harvest`.

#### 23. `src/state/ideogram-harvest-store.ts` (Create)
*   **Type / Scope:** Signal-based (`signal-polyfill` + `signal-utils`) `/harvest` store (SSR-safe).
*   **Proposed Changes:**
    *   Holds `Signal.State` for active `HarvestProjectRecord`, cards, observations, entities, `HarvestJobRecord` list, `VisionQueueSnapshot`, selection, filter/lens controls, and `"Added just now"` card IDs; handles `?projectId=&itemId=` focus hydration.
    *   Derives `Signal.Computed` `projectedNodes`, `projectedGroups`, `projectedEdges`, `isTransientLensActive`, and grouped triage clusters across text, OKLab ΔE, visual-fingerprint (OKLab + `dHash`), entity, and status filters (`Highlight` / `Filtered`, `Match all` / `Match any`, `This Collection` / `All Collections`) without mutating persisted `(x, y)`.
    *   Orchestrates ingest (quota check → single Stage 0 worker → row-major grid placement + SHA-256 duplicate `refCount++` + observation reuse → bounded client feeder `<= 16` in-flight jobs → queue polling + `by_jobId`-deduped replay + ACK).
    *   Triggers wave-completed Collection `N=4` comparison batches via `candidate-gating.ts`, plus `findLinksAcrossProject()` and `verifyEntityWithD1Omni(entityId)`.
    *   Implements `confirmEntity`, `rejectEntity`, `renameEntity`, `removeEntityMember`, `mergeEntities` (setting `mergedIntoId`), and `undoEntityMerge` (never mutating `observations`).
*   **Rationale:** Centralizes reactive `/harvest` projections, bounded queue feeding, and entity curation without effect-loop mutations.

#### 24. `src/components/ideogram-evals-harvest-panel.ts` (Modify) & `src/components/ideogram-harvest-telemetry.ts` (Create)
*   **Type / Scope:** Shared queue-status formatting + `/harvest` two-tier telemetry Lit component.
*   **Proposed Changes:**
    *   Extract pure `VisionQueueSnapshot` status-formatting helpers from `renderVisionQueueStrip` so `/evals` and `/harvest` share one status formatter.
    *   Build `<ideogram-harvest-telemetry>`: Tier 1 single-line status strip (plain-English active stage, done/total, `pausedReason` copy for `'user'`, `'yielding_to_generation'`, `'comfy_busy'`, offline indicator, Pause/Resume via `POST /api/vision/queue/control`, Cancel via `DELETE /api/vision/jobs/:jobId`, Details toggle) + Tier 2 expandable `<en-drawer>` listing `GET /api/vision/queue` + IndexedDB `jobs` rows with task label, secondary model ID, image count, split-reason badge, wait vs. inference ms, Cancel, and client-backed Retry.
*   **Rationale:** Gives collapsed status summary alongside per-batch timing, split-reason, and retry/cancel diagnostics without duplicating queue formatting logic.

#### 25. `src/components/ideogram-harvest-triage-drawer.ts` (Create)
*   **Type / Scope:** Bulk entity triage `<en-drawer>` Lit component.
*   **Proposed Changes:** Groups `HarvestEntity` records by `HarvestEntityKind` with cropped member thumbnails, `tentative`/`confirmed`/`rejected` badges, and `d1-omni:2b` conflict markers; provides bulk Confirm/Reject, inline Rename, **Remove member**, multi-select **Merge**, **Verify with d1-omni**, and one-click **Undo merge**.
*   **Rationale:** Replaces per-card confirmation clicks with batch cluster triage while preventing silent auto-merge corruption.

#### 26. `src/components/ideogram-harvest-inspector.ts` (Create)
*   **Type / Scope:** Selected card & element inspector Lit component.
*   **Proposed Changes:** Renders Stage 0 visual metrics, embedded PNG provenance, extracted Ideogram JSON caption preview + compact char/token budget counter, read-only element list synced with pasteboard selection, board-local world-building tags (*"Saved on this board · Library promotion arrives in Phase 3"*), non-blocking `CropQualityReport` warnings, metadata-only `/elements` promotion buttons (*"Promoted as a snapshot in `/elements` · linked back to source card"*), and Command-Click-capable `<a href="/canvas-pro">` / `<a href="/canvas">` links wired to `prepareHarvestCanvasSession` on `@click` and `@auxclick`.
*   **Rationale:** Connects visual inspection to `/elements` reuse and `/canvas-pro` / `/canvas` regeneration while maintaining strict Ideogram schema boundaries.

#### 27. `src/components/ideogram-harvest-app.ts` (Create)
*   **Type / Scope:** Top-level `/harvest` workbench Lit component.
*   **Proposed Changes:** Composes `<ideogram-surface-nav active="harvest">`, Project selector, Backup/Restore menu (`Sync Folder` when `showDirectoryPicker` exists + `Export/Import .harvest.zip`), **Find Links Across Project**, Triage trigger, Collection rail, drop/paste/file-picker ingest zone, transient filter/lens bar (labeled *"Visual fingerprint similarity (OKLab + dHash)"*, `Highlight`/`Filtered`, `Match all`/`Match any`, `This Collection`/`All Collections`, WGSL spotlight toggle), persistent **Return to spatial board** banner (`Esc`), `"Added just now (N)"` tray, `<ideogram-pasteboard-stage>`, `<ideogram-harvest-telemetry>`, `<ideogram-harvest-triage-drawer>`, `<ideogram-harvest-inspector>`, manual **Retry GPU acceleration** control when `device.lost` recovery pauses, and non-blocking `<en-alert>` banners (`>= 80%` quota, SVG rejection, hosted serverless offline guidance).
*   **Rationale:** Integrates all Phase 2 user journeys into one SSR-renderable `@en-reve/*` workbench.

#### 28. `src/components/define-harvest.ts` (Create)
*   **Type / Scope:** Element registration & SSR root template module.
*   **Proposed Changes:** Import `./register-en-reve.js`, call `registerStudioIconComponent()`, register Harvest components + `<ideogram-surface-nav>`, `<ideogram-zoom-controls>`, `<ideogram-color-strip>`, `<ideogram-expandable-image>`, and export `harvestRootTemplate(bootstrap)`.
*   **Rationale:** Matches existing `define-evals.ts` / `define-boards.ts` conventions and `AGENTS.md` explicit registration rules.

#### 29. `src/components/ideogram-surface-nav.ts` (Modify)
*   **Type / Scope:** Shared studio top-bar navigation component.
*   **Proposed Changes:** Add `'harvest'` to `StudioNavSurface`, append `{ id: 'harvest', label: 'Harvest', href: '/harvest' }` to `API_NAV_ITEMS` and `PRO_NAV_ITEMS`, omit `.lens-pill` when `active === 'harvest'`, and add horizontal scroll (`overflow-x: auto; scrollbar-width: none; max-inline-size: 100%`) at narrow viewports so 5 pills never clip or wrap.
*   **Rationale:** Adds `/harvest` to top-level studio navigation without breaking narrow headers or routing to a nonexistent `/harvest-pro`.

#### 30. `src/components/ideogram-generations-app.ts` (Modify)
*   **Type / Scope:** `/elements` library & generations surface.
*   **Proposed Changes:** Update `#surfaceLabel(surface: SharedPaletteOriginSurface)` (`'harvest' → 'Harvest'`), render `#buildHarvestProvenanceHref(promotedFrom)` (`Promoted snapshot · Source card →` linking to `/harvest?projectId=&itemId=`) inside `#renderAssetCard` and `#renderAssetDrawerBody`, lazily resolve promoted `ElementPaletteItem.cropRecipe` thumbnails via `resolveHarvestCropObjectUrl` (revoking URLs on disconnect), release `blobs.refCount` pin via `unpinBlobForPaletteItem` on item deletion, and add `'harvest'` origin filtering for library assets.
*   **Rationale:** Completes bi-directional provenance and metadata-only crop rendering between `/harvest` and `/elements`.

#### 31. `harvest.html` (Create) & `src/client/harvest-main.ts` (Create)
*   **Type / Scope:** Vite multi-page client entry HTML & hydration entrypoint.
*   **Proposed Changes:** `harvest.html` loads `/src/client/harvest-main.ts`. `harvest-main.ts` matches `src/client/evals-main.ts`: static top-of-file import of `@lit-labs/ssr-client/lit-element-hydrate-support.js` before any `LitElement` module, conditional `@en-reve/tokens/default.css` load when `#en-reve-default-tokens` is absent, `installIdeogramStudioThemeInBrowser(appearance)`, `hasLitHydrationMarkers` check, and `hydrate` vs. `render` mounting reading `#ideogram-harvest-bootstrap`.
*   **Rationale:** Hydrates Lit Declarative Shadow DOM without double-mounting or losing SSR styles.

#### 32. `src/server/ssr-entry.ts` (Modify)
*   **Type / Scope:** Lit SSR HTML document renderer (`@en-reve/ssr/install.js` imported first).
*   **Proposed Changes:** Add `RenderHarvestDocumentOptions`, `renderHarvestComponentMarkup(bootstrap)`, and `renderHarvestHtmlDocument(options)` additively without refactoring the 7 existing studio page templates.
*   **Rationale:** Keeps `/harvest` inside `ssr-entry.ts` where `@en-reve/ssr/install.js` is imported first while leaving all 7 existing production SSR pages untouched.

#### 33. `src/server/api-handler.ts` (Modify — Batch 2 SSR Wiring), `src/server/standalone.ts` (Modify), `vite.config.ts` (Modify), `netlify/functions/ssr.mts` (Modify)
*   **Type / Scope:** Multi-surface SSR routing & asset manifest wiring.
*   **Proposed Changes:**
    *   `api-handler.ts`: Extend `IdeogramServerOptions` with `harvestClientScriptSrc` / `harvestExtraHeadTags` and add `GET /harvest`, `/harvest/`, `/harvest.html` calling `renderHarvestHtmlDocument` with an `800 ms` non-blocking `visionStatus` bootstrap.
    *   `standalone.ts`: Add `/harvest`, `/harvest/`, `/harvest.html` to `SSR_HTML_PATHS` and resolve `harvest.html` assets in `resolveBuiltClientAssets` / `startIdeogramNodeServer`.
    *   `vite.config.ts`: Add `/harvest`, `/harvest/`, `/harvest.html` to `SSR_PAGE_PATHS`, forward `harvestClientScriptSrc`, and add `harvest` to `rollupOptions.input`.
    *   `netlify/functions/ssr.mts`: Forward `harvestClientScriptSrc` / `harvestExtraHeadTags`, add `'/harvest'` and `'/harvest.html'` to `config.path`, and pass `enableAsyncVisionQueue: false` explicitly (matching `netlify/functions/api.mts`).
*   **Rationale:** Serves `/harvest` SSR through one shared route handler across dev, standalone, and Netlify (adapting `visionStatus` bootstrap to `enableAsyncVisionQueue`).

#### 34. `.env.example` (Modify) & `README.md` (Modify)
*   **Type / Scope:** Configuration template & project documentation.
*   **Proposed Changes:** Document optional `IDEOGRAM_VISION_STAGING_DIR` in `.env.example`; document `/harvest`, Phase 1 model defaults, dual backup options, and test suites in `README.md`.
*   **Rationale:** Keeps documentation and configuration synced with shipped surfaces (`AGENTS.md`).

#### 35. `tests/unit/server-and-ssr.test.ts` (Modify), `tests/unit/harvest-phase2-storage-and-logic.test.ts` (Extend), `tests/e2e/evals-workbench.spec.ts` (Modify), `tests/e2e/harvest-workbench.spec.ts` (Create)
*   **Type / Scope:** Unit, SSR, and real-browser Playwright + `@axe-core/playwright` verification suites.
*   **Proposed Changes:**
    *   `server-and-ssr.test.ts`: Assert `GET /harvest` returns HTTP `200`, valid Declarative Shadow DOM containing `<ideogram-harvest-app>` and `<ideogram-surface-nav active="harvest">`, inlined `@en-reve/tokens` CSS, zero runtime browser-global evaluation errors in Node, and `POST /api/vision/queue/control` rejects cross-site origins (`403`) and returns `501` when `enableAsyncVisionQueue: false`.
    *   `harvest-phase2-storage-and-logic.test.ts`: Add Batch 2 contract tests for `SpatialViewportController` (`screen ↔ world ↔ 0..1000 bbox`, zoom clamp, marquee hit-test, `nudgeSelection`) and `IdeogramHarvestStore` transient `Signal.Computed` lenses leaving persisted `(x, y)` unchanged.
    *   `evals-workbench.spec.ts`: Add `paused: false, pausedReason: null` to mocked `VisionQueueSnapshot` fixtures.
    *   `harvest-workbench.spec.ts`: Exercises CUJs 1–4 in a real browser (with mocked `/api/vision/*` routes and `.harvest.zip` backup): `/harvest` SSR hydration and 5-pill nav at `1280×900` & `430×844` (no clipping, `.lens-pill` hidden); multi-image drop → single Stage 0 worker → IndexedDB persistence across reload + SHA-256 duplicate `refCount++` + SVG rejection alert; bounded extraction + two-tier telemetry (Pause/Resume, split reasons, Retry/Cancel) + wave-triggered `N=4` compare + triage Confirm / Remove member / Merge / Undo merge without mutating `observations`; transient `Highlight` / `Filtered` lenses (`Match all` / `Match any`) + `"Added just now"` tray + `Esc` restoring exact `(x, y)`; metadata-only promotion to `/elements` (`promotedFrom` backlink + lazy crop preview + `/harvest?projectId=&itemId=` focus return) and `<a href="/canvas-pro">` `saveActiveCanvasSession()` handoff; `.harvest.zip` export/import round-trip; `Canvas2D` fallback and `simulateDeviceLostForTest()` idle-gated recovery preserving selection & viewport; keyboard navigation (`Tab`, Arrow keys, `Enter`, `Esc`); and zero critical/serious `@axe-core/playwright` violations.
*   **Rationale:** Verifies end-to-end browser behavior, SSR module safety, and automated accessibility without synthetic DOM mocks.

--------------------------------------------------------------------------------

### Verification Plan

#### Batch 1 Checkpoint (after Milestones 2A + 2B)
*   `npm run typecheck` (`tsc --noEmit`, strict mode, `noUnusedLocals`/`noUnusedParameters`).
*   `npm run lint` (`biome check`, zero explicit `any`, zero unused imports, formatting).
*   `npx vitest run tests/unit/harvest-phase2-queue-and-lease.test.ts tests/unit/harvest-phase2-storage-and-logic.test.ts tests/unit/harvest-phase1-vision-and-evals.test.ts`
*   Validate sample projected captions exported by `harvest-promotion.ts` against `python3 .agents/skills/ideogram-diffusionbear/scripts/ideogram_db.py validate <file>`.

#### Batch 2 Checkpoint (after Milestones 2C + 2D)
*   `npm run typecheck` (`tsc --noEmit`) and `npm run lint` (`biome check`).
*   `npm run build` (`vite build && vite build --ssr src/server/standalone.ts --outDir dist/ssr`), verifying `harvest.html` appears in `dist/client/.vite/manifest.json` and the SSR bundle compiles.
*   `npx vitest run tests/unit/server-and-ssr.test.ts tests/unit/harvest-phase2-storage-and-logic.test.ts` (verifying runtime SSR module evaluation in Node with zero browser globals).
*   `npx playwright test tests/e2e/harvest-workbench.spec.ts tests/e2e/evals-workbench.spec.ts` (checking real IndexedDB, Web Worker, `Canvas2D`/WebGPU `device.lost` recovery, keyboard navigation, and zero critical/serious `@axe-core/playwright` violations).
*   **Full Regression Suite (before committing final Phase 2 batch):** `npm test` (`npm run build && vitest run && playwright test`) confirming zero regressions across `/`, `/canvas`, `/canvas-pro`, `/boards`, `/boards-pro`, `/elements`, `/evals`, and `/harvest`.

--------------------------------------------------------------------------------

*Drafted with EGM*
