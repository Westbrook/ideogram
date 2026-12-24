# Harvest Phase 2E — In-Situ Harvest Drawer & Studio Generation Cross-Referencing

*   **Author:** Westbrook Johnson
*   **Status:** Proposed
*   **Date:** 2026-12-24
*   **Document Scope:** Follow-up specification to [Harvest Phase 2 Core](./harvest-phase2-board-and-storage.md) covering (1) the cross-surface in-situ `<ideogram-harvest-drawer>` triggered from five existing studio surfaces, and (2) studio-generation cross-referencing via `generation_snapshots` in `ideogram-harvest-v1` without increasing `ideogram-studio-workspace` schema version or storage footprint.

--------------------------------------------------------------------------------

## Overview

Phase 2 Core delivered the standalone `/harvest` spatial reference board, Stage 0 browser-worker pixel analysis, durable async vision queueing with passive GPU leasing, and metadata-only promotion into `/elements` (`generations.html`, which hosts both the four-kind reusable asset library and the stored generations archive tab). Primary authoring and generation workflows occur on `/canvas`, `/canvas-pro`, `/boards`, `/boards-pro`, and `/elements`. Today, harvesting an artboard or generated image from those surfaces requires exporting or saving a PNG and manually switching to `/harvest` to drop it in—and `/boards-pro` still carries an existing `"Harvest"` button (`data-harvest-insight`) that copies authored draft fields to `/elements` without pixel palette measurement or vision extraction.

Meanwhile, `/harvest` only searches and filters `Reference Card`s explicitly imported into a `Harvest Project`. Studio generations saved in `ideogram-studio-workspace` (`StoredGenerationRecord`, capped at `MAX_STORED_GENERATIONS = 64` with FIFO eviction) cannot be cross-referenced against moodboard references by OKLab color, perceptual `dHash` visual fingerprint, or prompt text.

Milestone 2E closes both gaps:

1.  **Shared In-Situ `<ideogram-harvest-drawer>`:** A bundle-isolated `@en-reve/elements` `<en-drawer>` mounted across five studio surfaces (`/boards-pro`, `/boards`, `/canvas`, `/canvas-pro`, and `/elements`) that displays authored draft fields alongside zero-GPU Stage 0 pixel metrics (targeting `< 20 ms` pure pixel-buffer compute on `<= 256×256` RGBA8 buffers on desktop Apple Silicon / modern x86_64 after decode), offers an opt-in local Vision Pass, promotes snapshots directly to `/elements`, and sends `Reference Card`s with studio provenance to a chosen `Harvest Project` / `Collection` via a non-navigating `<en-alert open variant="success">` banner (`"Added to <Project> / <Collection>"` with an `"Open /harvest →"` `<en-link>`).
2.  **Studio Generation Cross-Referencing (`generation_snapshots`):** An additive `generation_snapshots` store in `ideogram-harvest-v1` (`HARVEST_DB_VERSION = 1 → 2`) that indexes compact visual fingerprints, OKLab palettes, prompt tokens, and `thumb_256` thumbnails for studio generations—retaining snapshots past `ideogram-studio-workspace`'s 64-item eviction cap—and projects them inside `/harvest` transient lenses with explicit `"Studio Generations"` scope and eviction badges.

--------------------------------------------------------------------------------

## The Problem

1.  **Conflicting `"Harvest"` behavior across studio surfaces:** `"Harvest"` currently means two incompatible actions. On `/harvest`, it means staged pixel + VLM extraction, entity review, and reference-board curation. On `/boards-pro` (`src/components/ideogram-boards-pro-app.ts`), `data-harvest-insight` directly writes authored draft style/palette fields to `/elements` with zero pixel inspection and no connection to `/harvest`. On `/boards`, `/canvas`, `/canvas-pro`, and `/elements`, there is no in-situ Harvest action.
2.  **Forced context switching disrupts active generation sessions:** Navigating away from `/canvas`, `/canvas-pro`, `/boards`, or `/boards-pro` to `/harvest` breaks spatial focus and risks interrupting active ComfyUI sessions if a VLM pass fires automatically without user intent.
3.  **Bundle-size contamination risk:** Existing studio surfaces must not pull in `/harvest`'s WebGPU raster plane (`src/canvas/pasteboard-gpu-plane.ts`), spatial pasteboard (`src/components/ideogram-pasteboard-stage.ts`), store (`src/state/ideogram-harvest-store.ts`), or `fflate` to render an in-situ drawer.
4.  **Studio generations are invisible to `/harvest` and evicted past 64:** `src/state/workspace-storage.ts` caps `generations` at `MAX_STORED_GENERATIONS = 64`, strips `imageDataUrl` to `null` under storage pressure, and stores base64 data URLs instead of deduplicated Blobs. As a result, users cannot cross-reference recent studio generations by color or visual similarity inside `/harvest`, and older generations are evicted without retaining visual fingerprints.

--------------------------------------------------------------------------------

## Goals

*   **Unified `"Harvest"` verb across five studio surfaces:** Expose a consistent `Harvest` action on selected frames, artboards, and stored generations across `/boards-pro`, `/boards`, `/canvas`, `/canvas-pro`, and `/elements` that opens the shared `<ideogram-harvest-drawer>` (`<en-drawer>`).
*   **On-open zero-GPU Stage 0 inside the drawer:** Opening `<ideogram-harvest-drawer>` displays authored prompt/draft fields (when present) alongside Stage 0 pixel metrics (OKLab dominant palette, luminance/temperature band, `dHash` fingerprint, aspect ratio; targeting `< 20 ms` pure pixel-buffer compute on `<= 256×256` RGBA8 on desktop hardware after image decode) with zero Ollama/ComfyUI GPU contention.
*   **Opt-in Vision Pass respecting passive GPU leases:** Provide a user-triggered **Run Vision Pass** button inside the drawer backed by `/api/vision/jobs` (reusing `qwen4:latest` Phase 1 defaults and the server's passive GPU lease so queued Vision Pass jobs yield while an interactive generation lease or ComfyUI queue entry is active). Degrade clearly offline or on hosted Netlify deploys (server option `enableAsyncVisionQueue: false`, reported by `GET /api/vision/status` as `asyncQueueSupported: false`) by showing Stage 0 + draft-field promotion without dead controls.
*   **Non-navigating `"Send to /harvest Board"` handoff:** Let users choose a target `Harvest Project` and `Collection` and persist the image Blob, Stage 0 report, optional observation, and studio provenance (`surface`, `canvasId`, `artboardId`, `generationId`) into `ideogram-harvest-v1`, showing an inline confirmation `<en-alert>` with an `"Open /harvest →"` `<en-link>` deep-linking to `/harvest?projectId=&itemId=` (already handled by `ideogram-harvest-app.ts`).
*   **Strict bundle isolation & En Reve contracts:** Keep `<ideogram-harvest-drawer>` decoupled from `pasteboard-gpu-plane.ts`, `ideogram-pasteboard-stage.ts`, `ideogram-harvest-store.ts`, and `fflate`; build drawer controls with registered `@en-reve/*` elements (`en-drawer`, `en-button`, `en-select`, `en-select-option`, `en-badge`, `en-alert`, `en-link`) plus the custom `<ideogram-color-strip>` component, with SSR-safe module evaluation.
*   **Generation cross-referencing via `generation_snapshots`:** Add a `generation_snapshots` store to `ideogram-harvest-v1` (`HARVEST_DB_VERSION = 2`) holding compact per-generation fingerprints (generation ID, source surface, caption/tag search tokens, OKLab palette, `dHash`, `thumb_256` Blob, and `evictedFromWorkspace` status) so `/harvest` transient lenses can match both `Reference Card`s and studio generations without mutating board layout or re-decoding 64 base64 strings on every render.
*   **Explicit scope & eviction honesty:** Clearly label generation matches in `/harvest` (`"Studio Generations"` switch, `"Studio Generations (N)"` virtual band, `"Generation"` vs. `"Evicted"` badges distinguishing live workspace generations from retained snapshots evicted past 64) and allow two-step board import (select virtual generation card → **Add to Collection** in the inspector) to copy any matched generation onto the active `Harvest Project` as a full `Reference Card`.

--------------------------------------------------------------------------------

## Non-Goals

*   **No Form Studio (`/`) drawer integration in Milestone 2E:** Form Studio (`src/components/ideogram-studio-app.ts`, `index.html`) is deferred from `<ideogram-harvest-drawer>` mounting in 2E. Generations archived from `/` (`surface: 'form'`) still sync into `generation_snapshots` and can be harvested from `/elements`, and `index.html` is verified in the Vite bundle-isolation gate.
*   **No `/boards` or `/boards-pro` pasteboard migration:** Replacing DOM board rendering on `/boards` or `/boards-pro` with `<ideogram-pasteboard-stage>` belongs to a dedicated follow-up spec.
*   **No Phase 3 `/elements` ontology expansion:** Promotion from `<ideogram-harvest-drawer>` targets the existing four `/elements` kinds (`element`, `color-palette`, `style`, `background`) only; world-building seed types (`character`, `costume`, `location`, `prop`, `season`, `time_of_day`) remain board-local until Phase 3.
*   **No automatic VLM execution on drawer open or generation finish:** Vision extraction is always user-triggered inside the drawer so ComfyUI generation VRAM is never evicted unexpectedly.
*   **No automatic cross-image entity merging from generations:** Matched generations participate in transient search/color/fingerprint lenses and can be imported into a `Harvest Project` explicitly, but are never silently merged into `HarvestEntity` clusters (named cross-image entity groups persisted on a `Harvest Project`).
*   **No modification to `workspace-storage.ts` `MAX_STORED_GENERATIONS = 64` retention limit or `DB_VERSION = 2`:** All snapshot persistence lives in `ideogram-harvest-v1` (`v1 → v2`) to avoid `ideogram-studio-workspace` schema bumps or quota expansion.
*   **No `.harvest.zip` bundling of unimported workspace generations:** Exported `.harvest.zip` project archives remain scoped to the active `Harvest Project`'s `Reference Card`s, observations, entities, and referenced Blobs unless a generation was explicitly added to that project.

--------------------------------------------------------------------------------

## Resolved Architectural Decisions

1.  **`/boards-pro` Trigger Separation:** Keep `#harvestInsight()` one-click inside the `"Board Recipe Insights"` popover (`data-harvest-insight`) and relabel its button from `"Harvest"` to `"Save to Elements"`. Reserve the `"Harvest"` label strictly for opening `<ideogram-harvest-drawer>` on selected frames/artboards and stored generations across the five wired surfaces.
2.  **`generation_snapshots` Capture Lifecycle:** Run a throttled, serialized eager snapshot hook after `archiveGenerationToStorage()` commits to `ideogram-studio-workspace` via non-blocking dynamic `import()` (zero static bundle dependency on authoring pages), paired with cold-start reconciliation on `/harvest` (`initialize()`) and explicit FIFO-eviction / user-deletion hooks.
3.  **Matched Studio Generation Presentation:** Project matched `generation_snapshots` as read-only, non-draggable virtual generation cards inside a virtual `"Studio Generations"` band directly on `<ideogram-pasteboard-stage>`, with unified inspector selection (**Add to Collection** + **Open in /elements →**) and a **Jump to Studio Generations (N)** quick-pan button in the lens banner for `Highlight` mode.
4.  **Drawer Vision Pass Close & Pre-Board Element Promotion Policies:**
    *   Closing `<ideogram-harvest-drawer>` or switching `.source` while a drawer Vision Pass is running immediately cancels the server job via `DELETE /api/vision/jobs/:jobId` and aborts polling.
    *   Promoting an extracted Element inside `<ideogram-harvest-drawer>` *before* clicking **Send to /harvest Board** saves metadata-only (`cropRecipe` omitted, zero `blobs`/`crops` writes in `ideogram-harvest-v1`) so `/elements` never renders broken crop placeholders; promoting *after* sending attaches the persisted `Reference Card`'s `cropRecipe` and `promotedFrom` provenance.
5.  **Host Surface Trigger Placement & Scope:** Mount `Harvest` triggers inside each surface's existing action/inspector containers (`/boards-pro` `[data-single-frame-bar]`, `/boards` `#renderJitSelectionBar` + `#renderSingleArtboardInspector`, `/canvas-pro` `.topbar-right`, `/canvas` `<ideogram-jit-inspector>` + `#renderGenerationsDrawer`, `/elements` generation cards + provenance drawer) without modifying child canvas-card components; defer Form Studio (`/`) to a follow-up while covering `index.html` in the bundle-isolation check.

--------------------------------------------------------------------------------

## Critical User Journeys (CUJs)

### CUJ 1: In-Situ Zero-GPU Harvest from `/canvas`, `/canvas-pro`, `/boards`, `/boards-pro`, or `/elements`

*   **Given:** The user is inspecting a generated artboard or frame on `/boards-pro`, `/boards`, `/canvas`, `/canvas-pro`, or a stored generation card on `/elements` with an available raster image (and optional authored `IdeogramFormDraft`). Local Ollama may be running or offline.
*   **When:** The user clicks **Harvest**.
*   **Then:**
    1.  `<ideogram-harvest-drawer>` opens on the trailing edge (`placement="end"`) without navigating away from the current page and without firing any VLM/Ollama request.
    2.  Within one Stage 0 worker pass (targeting `< 20 ms` pure pixel-buffer compute on `<= 256×256` RGBA8 after image decode), the drawer renders the measured OKLab palette (`<ideogram-color-strip>`), luminance/temperature metrics, resolution/aspect ratio, and any authored prompt fields already attached to the source draft.
    3.  The user can promote the palette, style, or background snapshot to `/elements` (carrying source provenance), or click **Run Vision Pass** (when local vision is reachable with an installed vision-capable model) to queue a single-image `extract` job through `/api/vision/jobs` and inspect extracted bboxes/elements + Ideogram JSON inside the drawer.

### CUJ 2: Non-Navigating `"Send to /harvest Board"` Handoff

*   **Given:** `<ideogram-harvest-drawer>` is open for an artboard or generation, and `ideogram-harvest-v1` has at least one `Harvest Project` (or auto-creates the default project if `boards` is empty).
*   **When:** The user selects a target `Harvest Project` and `Collection` inside the drawer and clicks **Send to /harvest Board**.
*   **Then:**
    1.  The image's original Blob, `mid_1024` proxy, `thumb_256` derivative, Stage 0 report, any completed drawer `HarvestObservationRecord`, expanded `Collection` bounds, and studio origin provenance (`surface`, `canvasId`, `artboardId`, `generationId`) are persisted in one multi-store IndexedDB transaction to `ideogram-harvest-v1` (checking SHA-256 `contentHash` deduplication *before* writing blobs or incrementing `blobs.refCount`).
    2.  A `BroadcastChannel('ideogram-harvest-sync')` delta notifies open `/harvest` tabs without waking open tabs on `ideogram-workspace-sync`.
    3.  The user stays on the current surface and sees an inline `<en-alert open variant="success">` banner (`"Added to <Project> / <Collection>"`, or `"Already in <Project> / <Collection>"` on deduplicated hits) with a working `<en-link href="/harvest?projectId=...&itemId=...">Open /harvest →</en-link>` link that focuses the card when opened.

### CUJ 3: Cross-Referencing Studio Generations Inside `/harvest` Lenses

*   **Given:** The user has existing studio generations in `ideogram-studio-workspace` (including older entries evicted past the 64-item cap whose `generation_snapshots` remain in `ideogram-harvest-v1`) and is viewing a `Harvest Project` on `/harvest`.
*   **When:** The user enables the **Studio Generations** switch in `/harvest` and applies a text, OKLab color ΔE, or visual-fingerprint (`OKLab + dHash`) filter.
*   **Then:**
    1.  `/harvest` evaluates the filter across both `Reference Card`s and `generation_snapshots` without mutating any persisted card `(x, y)` coordinates or re-decoding base64 `imageDataUrl` strings.
    2.  Matching studio generations appear as read-only virtual generation cards inside a dashed `"Studio Generations (N)"` band on `<ideogram-pasteboard-stage>`, participating in WebGPU/Canvas2D texture rendering and WGSL OKLab pixel spotlighting within the 320-slot GPU texture budget.
    3.  Selecting a virtual generation card opens its read-only details in `<ideogram-harvest-inspector>`, displaying a source surface badge, eviction status (when trimmed past 64), **Open in /elements →** link (when live, using `focus=generation:<id>`), and **Add to Collection** to import it onto the active `Harvest Project` as a persisted `Reference Card`.

### CUJ 4: Safe `ideogram-harvest-v1` `v1 → v2` Schema Upgrade & Offline/Serverless Degradation

*   **Given:** A browser already has Phase 2 Core data in `ideogram-harvest-v1` (`v1`)—potentially with another tab open—or runs on hosted Netlify (server option `enableAsyncVisionQueue: false`, returning `asyncQueueSupported: false` from `GET /api/vision/status`).
*   **When:** The user opens `/harvest` or triggers `<ideogram-harvest-drawer>`.
*   **Then:**
    1.  Existing `v1` tabs close their handles via `onversionchange` so the additive `v1 → v2` upgrade creates `generation_snapshots` without deadlocking (awaiting transient `onblocked` states up to a bounded grace timeout) and without losing existing Phase 2 records.
    2.  On serverless/offline hosts, Stage 0 extraction, `/elements` promotion, **Send to /harvest Board**, and local generation cross-referencing remain functional, while **Run Vision Pass** displays a disabled button with an inline offline/serverless explanation.

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### 1. High-Level Architecture & Bundle Isolation

```text
  Five Wired Authoring & Library Surfaces            Dedicated /harvest Surface
  (/boards-pro, /boards, /canvas,                    (/harvest)
   /canvas-pro, /elements)
  ┌──────────────────────────────────┐               ┌───────────────────────────────────────┐
  │ "Harvest" trigger in surface UI  │               │ IdeogramHarvestApp                    │
  │   │                              │               │  ├─ Lens Bar (+ Studio Generations    │
  │   ▼                              │               │  │  switch + Jump to Generations btn) │
  │ <ideogram-harvest-drawer>        │               │  ├─ <ideogram-pasteboard-stage>       │
  │   ├─ Shared Stage 0 Worker       │               │  │    ├─ Reference Cards (editable)   │
  │   ├─ harvest-vision-extract.ts   │               │  │    └─ Virtual "Studio Generations" │
  │   ├─ Promote → /elements         │               │  │       band (read-only, WGSL spot)  │
  │   └─ Send to /harvest Board      │               │  └─ <ideogram-harvest-inspector>      │
  └───────────────┬──────────────────┘               │       (Card OR Generation Snapshot)   │
                  │                                  └──────────────────┬────────────────────┘
                  │  NO import of pasteboard-gpu-plane,                 │
                  │  ideogram-pasteboard-stage,                         │
                  │  ideogram-harvest-store, or fflate                  │
                  ▼                                                     ▼
  ┌──────────────────────────────────────────────────────────────────────────────────────────┐
  │ Shared Bundle-Isolated Harvest Services (SSR-safe, decoupled from WebGPU pasteboard)     │
  │  ├─ src/harvest/harvest-generation-sync.ts (dynamic-imported eager hook + reconciliation)│
  │  ├─ src/harvest/harvest-board-ingest.ts    (shared atomic Send-to-Board / ingest path)   │
  │  ├─ src/harvest/harvest-vision-extract.ts  (runId-scoped drawer Vision Pass + finalizer) │
  │  ├─ src/harvest/stage0-worker-client.ts    (shared lazy Stage 0 worker, runStage0())     │
  │  ├─ src/harvest/harvest-promotion.ts       (metadata-only & post-board /elements export) │
  │  └─ src/state/harvest-storage.ts           (ideogram-harvest-v1, HARVEST_DB_VERSION = 2) │
  └──────────────────────────┬──────────────────────────────────────────┬────────────────────┘
                             │                                          │
                             ▼                                          ▼
          ┌────────────────────────────────────┐     ┌─────────────────────────────────────┐
          │ ideogram-harvest-v1 (IDB v2)       │     │ ideogram-studio-workspace (IDB v2)  │
          │  • blobs, proxies, thumbs, crops   │     │  • generations (MAX 64 FIFO)        │
          │  • boards, items, observations     │     │  • canvases, shared_palette         │
          │  • entities, jobs                  │     │  • UNCHANGED schema (DB_VERSION=2)  │
          │  • NEW: generation_snapshots (up   │     └─────────────────────────────────────┘
          │    to 64 live + 192 evicted = 256) │
          └────────────────────────────────────┘
```

**Strict Bundle Boundary:** Existing surfaces import only `<ideogram-harvest-drawer>` (`src/components/define-harvest-drawer.ts`) and trigger `harvest-generation-sync.ts` via dynamic `import()`. Neither module (nor any transitive static or dynamic dependency reachable from `index.html`, `canvas.html`, `canvas-pro.html`, `boards.html`, `boards-pro.html`, or `generations.html`) may import `src/canvas/pasteboard-gpu-plane.ts`, `src/components/ideogram-pasteboard-stage.ts`, `src/state/ideogram-harvest-store.ts`, or `fflate`.

### 2. Storage Schema Extension (`ideogram-harvest-v1`, `HARVEST_DB_VERSION = 1 → 2`)

Add a 10th object store `generation_snapshots` in `src/state/harvest-storage.ts` inside `onupgradeneeded` (guarded by `!db.objectStoreNames.contains('generation_snapshots')`):

*   **Key Path & Indexing:** `keyPath: 'generationId'` (matching `StoredGenerationRecord.id`) with **no secondary indexes**. W3C IndexedDB forbids indexing `boolean` fields (such as `evictedFromWorkspace`), and scanning/filtering `<= 256` records in memory takes `< 0.5 ms`.
*   **Thumb Ownership Isolation:** Store `thumbBlob: Blob | null` directly on each `GenerationSnapshotRecord` rather than referencing `thumbs` or `blobs`. This decouples snapshot retention from `blobs.refCount` garbage collection so deleting a `Reference Card` never breaks a generation snapshot thumbnail, and pruning an evicted snapshot never touches `blobs`.
*   **Bounded Retention:** Retain all live workspace generations (up to `MAX_STORED_GENERATIONS = 64`) plus up to `MAX_EVICTED_GENERATION_SNAPSHOTS = 192` evicted snapshots (`256` total; `~25–35 KB` per `thumb_256` WebP ≈ `6–9 MB` estimated WebP thumbnail footprint, higher under JPEG/PNG fallback plus record metadata). When over `192` evicted records, prune the oldest `evictedFromWorkspace === true` records by `createdAt`.
*   **Multi-Tab Upgrade Safety:** `openHarvestDb()` already closes handles on `db.onversionchange`. Because IndexedDB `onblocked` is non-terminal (the same `IDBOpenDBRequest` advances once blocking tabs close), `openHarvestDb()` keeps awaiting the original request up to a bounded grace timeout instead of resolving `null` and issuing duplicate `indexedDB.open()` calls that can leak unclosed handles.

```ts
export interface GenerationSnapshotRecord {
  readonly generationId: string;
  readonly contentHash: string | null;
  readonly sourceSurface: StudioSurface;
  readonly title: string;
  readonly searchText: string; // normalized prompt, style, background, element desc/text, tags
  readonly palette: readonly string[]; // measured OKLab palette (falls back to authored draft palette)
  readonly paletteSource: 'stage0-measured' | 'authored-draft';
  readonly dHashHex64: string | null;
  readonly normalizedWidth: number; // falls back to introspection.width or 0 when offline
  readonly normalizedHeight: number; // falls back to introspection.height or 0 when offline
  readonly thumbBlob: Blob | null;
  readonly imageUrlFallback: string | null;
  readonly evictedFromWorkspace: boolean;
  readonly createdAt: string;
}
```

Add optional studio provenance metadata to `HarvestReferenceCard` in `src/schema/harvest-types.ts`. Note that `StudioSurface` (`'form' | 'canvas' | 'boards'`) collapses `-pro` variants (`/canvas-pro` → `'canvas'`, `/boards-pro` → `'boards'`) so provenance remains directly assignable to `SharedPaletteOrigin['surface']` (`StudioSurface | 'harvest'`):

```ts
export interface HarvestCardStudioProvenance {
  readonly surface: StudioSurface;
  readonly canvasId?: string;
  readonly canvasName?: string;
  readonly artboardId?: string;
  readonly artboardTitle?: string;
  readonly generationId?: string;
}
```

### 3. Single-Owner Eager & Reconciliation Sync Engine (`src/harvest/harvest-generation-sync.ts`)

1.  **Throttled Eager Hook & Explicit Lifecycle Hooks in `workspace-storage.ts`:**
    *   At the end of `archiveGenerationToStorage()` (browser-only IndexedDB path; skipped on the 12-item `localStorage` fallback so records 13–64 are never falsely marked evicted), trigger a fire-and-forget dynamic `import('../harvest/harvest-generation-sync.js')` passing the `record` **and** the already-fetched `Blob` (avoiding redundant base64-to-Blob re-decoding).
    *   Pass any exact FIFO `overflow` IDs trimmed past `MAX_STORED_GENERATIONS = 64` inside `archiveGenerationToStorage()` directly to `markGenerationSnapshotsEvicted(overflowIds)` so FIFO eviction is tracked explicitly rather than inferred.
    *   At the end of `deleteStoredGenerationFromStorage(id)`, fire a best-effort dynamic-imported `deleteGenerationSnapshot(id)` so explicitly deleted generations never resurrect as `"Evicted snapshot"`.
    *   `enqueueGenerationSnapshot(record, preloadedBlob?)` serializes work through a module-local FIFO queue (deduplicated by `generationId`) spaced during multi-frame Variation Matrix bursts (8–12 generated artboard variations in one run), runs `runStage0(blob, { skipMidProxy: true })` so discarded `1024px` proxies are not encoded, falls back to a metadata-only snapshot (`paletteSource: 'authored-draft'` via existing `extractDraftColors()`, `dHashHex64: null`, `thumbBlob: null`) when image bytes are unavailable offline, broadcasts `'generation_snapshots'` on `ideogram-harvest-sync`, and auto-disposes the idle eager worker after queue drain. All errors are caught so snapshot failures never reject `archiveGenerationToStorage()` callers.
2.  **Cold-Start Reconciliation & Self-Healing on `/harvest`:**
    *   To avoid dual-writer races with the eager hook, `/harvest` does **not** re-run `reconcileGenerationSnapshots()` on every `'generations'` workspace broadcast; instead, open `/harvest` tabs reload `listGenerationSnapshots()` whenever `'generation_snapshots'` deltas arrive on `ideogram-harvest-sync`.
    *   `IdeogramHarvestStore.initialize()` runs `reconcileGenerationSnapshots()` once on cold start behind an in-tab single-flight promise guard: it diffs `listStoredGenerations()` against `generation_snapshots`, backfills missing live records in throttled batches, performs bounded one-shot visual re-hydration for live records stuck at `thumbBlob === null`, reconciles eviction flags for records evicted before 2E shipped, and prunes evicted snapshots beyond `MAX_EVICTED_GENERATION_SNAPSHOTS = 192`.

### 4. Shared In-Situ `<ideogram-harvest-drawer>` & Headless Extraction Services

Keep `<ideogram-harvest-drawer>` a thin `@en-reve/*` view component backed by three bundle-isolated headless services (`harvest-board-ingest.ts`, `harvest-vision-extract.ts`, and `harvest-promotion.ts`):

*   **Normalized Input Contract (`HarvestDrawerSource`):**
    ```ts
    export interface HarvestDrawerSource {
      readonly title: string;
      readonly imageUrl: string | null; // data: URL, blob: URL, or same-origin /api/images/... URL
      readonly draft?: IdeogramFormDraft | null;
      readonly provenance: HarvestCardStudioProvenance;
    }
    ```
*   **Stage 0 & Draft-Only Mode:** On open or source change, `<ideogram-harvest-drawer>` validates `source.imageUrl` (`data:`, `blob:`, or same-origin URL with `redirect: 'error'` and raster magic-byte validation rejecting SVG), runs `runStage0()` via the shared Stage 0 worker, checks cached `observations` by `contentHash` (`by_hash`), and loads `Harvest Project`s for the target picker. When `imageUrl` is null or unreachable offline, the drawer renders authored draft fields and allows Palette/Style/Background promotion while showing an inline notice that pixel Stage 0, Vision Pass, and **Send to /harvest Board** require a rendered raster image.
*   **Opt-In Vision Pass & `runId` Queue Isolation (`src/harvest/harvest-vision-extract.ts`):**
    *   Probes `GET /api/vision/status` once per open and enables **Run Vision Pass** only when reachable, `asyncQueueSupported === true`, and at least one installed model reports `supportsVision === true`.
    *   Submits `stage0.mid1024Blob` via `POST /api/vision/jobs` using the singular `image` FormData field (required by the server for `operation: 'extract'`), `allowFallback: false` (disabling silent cross-model fallback so Phase 1 `qwen4:latest` guarantees hold), full `VisionJobConfigPayload`, and consumer-scoped `runId: 'drawer:<sessionId>'`.
    *   `IdeogramHarvestStore` stamps `runId: 'harvest-board:<projectId>'` on board jobs and ignores/never ACKs `completedBuffer` entries belonging to other `runId` consumers (`drawer:*`, `run_*` from `/evals`), preventing cross-tab ACK stealing and HTTP 404s.
    *   Reuses one shared observation-finalization helper (`measureElementPalettes` + `evaluateCropQuality` — producing non-blocking `CropQualityReport` badges indicating crop sharpness/resolution warnings — + `saveObservationIfAbsentByJobId`) across both the drawer and `IdeogramHarvestStore`.
    *   Closing `<ideogram-harvest-drawer>` or switching `.source` while a drawer Vision Pass is running immediately issues `DELETE /api/vision/jobs/:jobId` and aborts polling so no server job or `outputs/<jobId>.json` file is orphaned.
*   **Promotion (`src/harvest/harvest-promotion.ts`) & Atomic Board Ingest (`src/harvest/harvest-board-ingest.ts`):**
    *   Dedicated drawer promotion entrypoints (`promoteDrawerPaletteToLibrary`, `promoteDrawerStyleToLibrary`, `promoteDrawerBackgroundToLibrary`, `promoteDrawerElementToLibrary`) always populate `SharedPaletteItem.origin` from `source.provenance` (`StudioSurface`) and additively attach `promotedFrom` only on promotions performed after a `Reference Card` exists (no retroactive patching). Pre-board Element promotion saves metadata-only (`cropRecipe` omitted, zero `blobs`/`crops` writes) so `/elements` never renders broken crop previews; post-board Element promotion delegates to the `Reference Card` crop-pinning path.
    *   `sendSourceToHarvestBoard()` runs `checkStorageQuotaBeforeImport()`, then executes a single multi-store `idbBatchTx(['boards', 'items', 'blobs', 'proxies', 'thumbs', 'observations'], 'readwrite', ...)` that checks for an existing `(projectId, collectionId, contentHash)` card **first** (avoiding `blobs.refCount` leaks on deduplicated hits, saving any newly completed observation, and returning `{ projectId, collectionId, itemId, deduplicated: true }`), otherwise writes blobs/card, expands `Collection` bounds in the `boards` object store (which holds `Harvest Project`s), and broadcasts all mutated topics (`'boards'`, `'items'`, `'observations'`). `IdeogramHarvestStore.ingestFiles()` and `defaultProjectRecord()` reuse `harvest-board-ingest.ts` as the single source of truth.
    *   The drawer remains on the current surface and displays `<en-alert open variant="success">` (`"Added to <Project> / <Collection>"`, or `"Already in <Project> / <Collection>"` when deduplicated) with a native `<en-link href="/harvest?projectId=...&itemId=...">Open /harvest →</en-link>` (already parsed by `ideogram-harvest-app.ts`).

### 5. Surface Trigger Integration Matrix

All five wired surfaces mount one `<ideogram-harvest-drawer>` inside their top-level host component and place `<en-button size="small">Harvest</en-button>` (`data-harvest-trigger`) inside existing surface action/inspector containers without modifying child canvas-card components:

| Surface | Host Component & Registration | Trigger Placement | `HarvestDrawerSource` Payload |
| :--- | :--- | :--- | :--- |
| `/boards-pro` | `ideogram-boards-pro-app.ts` + `define-boards-pro.ts` | Floating single-frame dock `[data-single-frame-bar]`; relabel existing `data-harvest-insight` popover button to `"Save to Elements"` | `title: ab.title`, `imageUrl: ab.latestImageUrl`, `draft: ab.draft`, `provenance: { surface: 'boards', canvasId, canvasName, artboardId, artboardTitle, generationId: ab.latestGenerationId }` |
| `/boards` | `ideogram-boards-app.ts` + `define-boards.ts` | `#renderJitSelectionBar` (`[data-testid="single-select-jit-bar"]`) & `#renderSingleArtboardInspector` | Same `BoardArtboardRecord` fields + `surface: 'boards'` |
| `/canvas-pro` | `ideogram-canvas-pro-app.ts` + `define-canvas-pro.ts` | `.topbar-right` (next to `#canvas-pro-refine-toggle`; works for active take or draft-only) | `title`, `imageUrl: snap.activeTake?.imageUrl ?? null`, `draft: snap.draft`, `provenance: { surface: 'canvas', generationId: snap.activeTake?.id }` |
| `/canvas` | `ideogram-canvas-app.ts` + `define-canvas.ts` + `define.ts` (for SSR via `ssr-entry.ts:98`) | `<ideogram-jit-inspector>` active-frame actions & `#renderGenerationsDrawer` cards | `title`, `imageUrl: snap.deconstruction.frame?.imageUrl ?? null`, `draft: snap.studio.draft`, `provenance: { surface: 'canvas', generationId }` |
| `/elements` | `ideogram-generations-app.ts` + `define-generations.ts` | Generation card action row & generation provenance drawer | `title: #recordTitle(record)`, `imageUrl: record.imageDataUrl \|\| record.introspection.imageUrl`, `draft: record.draftAtSubmission`, `provenance: { surface: record.provenance?.surface ?? record.sourceSurface, generationId: record.id, canvasId, canvasName, artboardId, artboardTitle }` (explicit fields, no object spread) |

### 6. `/harvest` Virtual `"Studio Generations"` Band & Inspector Support

In `/harvest`, transient lenses operate in two existing view modes: **`Highlight` mode** keeps every `Reference Card` at its persisted `(x, y)` coordinates inside its `Collection` frame while dimming non-matches, whereas **`Filtered` mode** compacts matching `Reference Card`s into a temporary grid without mutating persisted positions.

1.  **Lens State, Separation of Predicates & Virtual Band Projection (`ideogram-harvest-store.ts`):**
    *   Store `generationSnapshots` in a `Signal.State` and add `includeGenerations: boolean` (default `false`) to `HarvestFilterState`.
    *   Keep `hasActiveFilterPredicates` separate from `isCrossReferenceViewActive` so enabling `includeGenerations` alone does **not** hide real `Collection` frames in `Filtered` mode or divert newly dropped files into the `"Added just now"` tray.
    *   Evaluate active predicates (`query`, `colorHex` OKLab ΔE, `similarToCardId` — falling back to OKLab palette distance alone when `dHashHex64 === null` — `matchLogic: 'all' | 'any'`, and `statusFilter`: included for `'all' | 'pending'`, excluded for `'extracted'`) against `generationSnapshots` (omitting generations when an entity-cluster `entityId` filter is active).
    *   Sort matches live-first then `createdAt` descending, cap projected virtual nodes to `Math.min(64, Math.max(0, 320 - activeBoardCardCount))` (displaying `"Showing K of N matches — refine filter"` when truncated), hide the virtual group when `N === 0` (reporting `0 generation matches` in the lens banner), and anchor the 5-column virtual `"Studio Generations (N)"` group `80px` below `Math.max(maxCollectionBottom, maxVisibleCardBottom, 60)`.
    *   Guard `'gen:...'` selections in `deleteSelectedCards()` and disable `"Visual fingerprint similarity"` when a virtual node is selected.
2.  **WebGPU Budget, Negative Bitmap Cache & DOM-Overlay Dashed Borders (`pasteboard-gpu-plane.ts` & `ideogram-pasteboard-stage.ts`):**
    *   Add `pruneUnusedSlots(activeKeys)` on `PasteboardGpuPlane` (invoked when `includeGenerations` toggles off or projects switch) so virtual `gen-thumb:` slots never starve real `Reference Card`s past the `320`-slot (`5 × 64`) texture-array ceiling.
    *   Add negative-lookup caches (`#missingThumbKeys`, `#missingHiResKeys`, invalidated on sync deltas) and short-circuit `imageSource.getHiResBitmap('gen-thumb:*')` to return `null` immediately (eliminating 60 Hz IndexedDB storms on metadata-only snapshots or zoomed virtual cards). Render a titled palette placeholder card when `thumbBlob === null`.
    *   Render virtual generation cards through the same WebGPU/Canvas2D texture and WGSL OKLab spotlight pipeline; render dashed `virtual === true` group frames in `Canvas2D` **and** via a lightweight `.group-frame` in `<ideogram-pasteboard-stage>`'s existing `rAF`-synced JIT DOM overlay (the HTML layer synchronized over the GPU canvas for crisp accessible headers and badges, requiring zero new WGSL pipelines).
    *   Add `evicted?: boolean` alongside `readonly?`, `nodeKind?`, and `generationId?` on `HarvestStageNode` so JIT card headers display `"Generation"` vs. `"Evicted"` badges. Block drag and `Shift+Arrow` nudging on `readonly === true` nodes (including mixed Shift-selections), and expose `fitGroup(groupId)` (synchronizing zoom HUD, redraw, and viewport change events) wired to the lens banner's **Jump to Studio Generations (N)** button.
3.  **Unified Inspector & 4-Tier Media Recovery (`ideogram-harvest-inspector.ts`):**
    *   When a `'gen:...'` node is selected, render its title, `<ideogram-color-strip>`, dimensions, source surface `<en-badge size="small">`, eviction `<en-alert open variant="warning">` when `evictedFromWorkspace === true`, **Open in /elements →** `<en-link>` built via `buildElementsHref('generations', { kind: 'generation', id: snap.generationId })` (emitting `focus=generation:...`, already handled by `ideogram-generations-app.ts`), and **Add to Collection**.
    *   **Add to Collection** (`importGenerationSnapshotToActiveCollection(generationId)`) resolves full image bytes via a 4-tier cascade: (1) `HARVEST_STORES.blobs[snap.contentHash]` → (2) live `StoredGenerationRecord` (`imageDataUrl` / `imageUrl`) → (3) same-origin `snap.imageUrlFallback` → (4) `snap.thumbBlob`. When only `snap.thumbBlob` survives, display an inline low-resolution warning and **suppress automatic VLM enqueue** (manual opt-in only). When all four fail (`thumbBlob === null`), disable **Add to Collection** with `"Source image unavailable offline"`.

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: Route `/boards-pro` Insight-Bar `"Harvest"` Into `<ideogram-harvest-drawer>`

*   **Pros:** Every button historically labeled `"Harvest"` on `/boards-pro` opens the same extraction drawer and exposes measured Stage 0 pixel checks before saving.
*   **Cons:** Adds an extra confirmation click for quick aggregate saves, collapses a multi-frame starred insight (`N/M` consensus) onto a single representative frame (`matchingArtboardIds[0]`), and creates friction when that representative frame is draft-only with no rendered image.
*   **Reason for Rejection:** Relabeling insight-bar chips to `"Save to Elements"` preserves one-click saving for multi-frame aggregate patterns while keeping `"Harvest"` strictly bound to `<ideogram-harvest-drawer>` on individual frame actions.

### Alternative B: Lazy-Only or Metadata-Only `generation_snapshots` Capture

*   **Pros:** Lazy-only avoids any work during `archiveGenerationToStorage()`. Metadata-only (`< 2 ms`) avoids worker decoding during generation bursts while keeping prompt text past the 64-item cap.
*   **Cons:** Lazy-only permanently misses generations created and evicted past 64 before the user opens `/harvest`. Metadata-only leaves evicted generations without thumbnails, measured OKLab palettes, or `dHash` fingerprints, breaking color and visual-similarity searches.
*   **Reason for Rejection:** A throttled, dynamic-imported eager hook after `archiveGenerationToStorage()` paired with cold-start reconciliation on `/harvest` preserves visual fingerprints before eviction with zero static bundle dependency on authoring pages.

### Alternative C: Collapsible DOM Strip/Drawer (or Hybrid Split) for Matched Studio Generations in `/harvest`

*   **Pros:** A DOM strip keeps `<ideogram-pasteboard-stage>` untouched and never places virtual nodes outside the active camera viewport in `Highlight` mode.
*   **Cons:** A scrolling DOM strip cramps side-by-side comparison across dozens of generations and excludes them from WebGPU pan/zoom and WGSL OKLab pixel spotlighting. A hybrid split duplicates rendering, selection, and accessibility testing across two presentation paths.
*   **Reason for Rejection:** Projecting read-only virtual generation cards into a `"Studio Generations"` band on `<ideogram-pasteboard-stage>` (paired with a one-click **Jump to Studio Generations (N)** camera button in the lens banner) keeps comparison and inspection unified on the GPU stage.

### Alternative D: Raise `MAX_STORED_GENERATIONS` or Store Snapshots in `ideogram-studio-workspace` (`DB_VERSION = 2 → 3`)

*   **Pros:** Single IndexedDB database for generation records and snapshots with no cross-DB sync.
*   **Cons:** `ideogram-studio-workspace` stores base64 `imageDataUrl` strings and runs full-table `idbGetAll()` loads on `/elements` and `/boards`; raising the 64-item cap spikes RAM and storage quota. Bumping `workspace-storage.ts` `DB_VERSION = 2 → 3` also introduces cross-tab upgrade blocking and `VersionError` rollback hazards across every studio surface.
*   **Reason for Rejection:** Keeping `ideogram-studio-workspace` at `DB_VERSION = 2` (`MAX_STORED_GENERATIONS = 64`) and placing `generation_snapshots` in `ideogram-harvest-v1` (`v1 → v2`) isolates binary Blobs and schema upgrades inside the Harvest database.

### Alternative E: Store Snapshot Thumbnails Inside `ideogram-harvest-v1`'s Shared `thumbs` Store

*   **Pros:** Deduplicates `thumb_256` Blobs when a studio generation is also imported onto a Harvest board.
*   **Cons:** Couples `generation_snapshots` retention to `blobs.refCount` garbage collection (`deleteCardsAndGcBlobs()`), risking dangling thumbnail keys when a `Reference Card` is deleted or leaking unused blobs when snapshots are pruned.
*   **Reason for Rejection:** Storing `thumbBlob` directly on each `GenerationSnapshotRecord` (`~25–35 KB` WebP, up to 256 records) keeps snapshot pruning and `Reference Card` GC strictly independent.

### Alternative F: Auto-Run VLM Vision Pass on Drawer Open or Generation Completion

*   **Pros:** Extracted bboxes and Ideogram JSON fields appear automatically without clicking **Run Vision Pass**.
*   **Cons:** Triggers Ollama `qwen4:latest` weight loads during active ComfyUI sessions, causing VRAM evictions and multi-second generation stalls, and wastes compute on exploratory takes the user discards.
*   **Reason for Rejection:** Running Stage 0 on open avoids GPU contention while keeping VLM extraction strictly user-triggered inside the drawer.

--------------------------------------------------------------------------------

## Risks & Mitigations

*   **Cross-Tab Vision Queue ACK Stealing (`HTTP 404` & Degraded Observations):** If `/harvest` is open in another tab while `<ideogram-harvest-drawer>` submits a Vision Pass, an unscoped `completedBuffer` sweep in `IdeogramHarvestStore.pollQueueAndReplay()` would claim and ACK the drawer's job.
    *   *Mitigation:* Stamp consumer-scoped `runId` values (`harvest-board:<projectId>` vs. `drawer:<sessionId>`) on `POST /api/vision/jobs` and skip/never ACK non-board `runId` entries in `IdeogramHarvestStore.pollQueueAndReplay()`. Immediately issue `DELETE /api/vision/jobs/:jobId` when the drawer closes or switches `.source` mid-pass.
*   **WebGPU 320-Slot Texture-Array Ceiling & 60 Hz IndexedDB Query Storms:** Combining up to `256` virtual generation cards with `150–300` `Reference Card`s breaches `PasteboardGpuPlane`'s `5 × 64 = 320` slot limit, and uncached `null` bitmap lookups (`thumbBlob: null` or zoomed `getHiResBitmap('gen-thumb:*')`) trigger per-frame IDB queries.
    *   *Mitigation:* Reclaim unreferenced slots via `pruneUnusedSlots(activeKeys)` on toggle-off/project switches, cap rendered virtual nodes to `Math.min(64, Math.max(0, 320 - activeBoardCardCount))` with an explicit truncation subtitle, cache negative bitmap lookups (`#missingThumbKeys`, `#missingHiResKeys`), and short-circuit `getHiResBitmap('gen-thumb:*')` to `null`.
*   **Multi-Tab `ideogram-harvest-v1` `v1 → v2` Upgrade Blocking & Handle Leaks:** Background `v1` tabs throttled to `>= 1000 ms` can delay `onversionchange` closes; resolving `null` on `onblocked` and issuing duplicate `indexedDB.open()` retries leaks unclosed handles.
    *   *Mitigation:* Keep awaiting the single `IDBOpenDBRequest` up to a `2500 ms` grace timeout, immediately call `request.result.close()` if `onsuccess` fires after timeout, and show a non-blocking `<en-alert>` asking the user to reload older tabs if still blocked.
*   **Cross-DB Sync Drift, Deletion Resurrection & Tab-Close Snapshot Loss:** Closing a tab mid-Variation-Matrix burst can drop queued eager snapshots, while inferring eviction from `listStoredGenerations()` alone resurrects explicitly deleted generations or falsely evicts records 13–64 under the `localStorage` fallback.
    *   *Mitigation:* Skip the eager hook on `localStorage` fallback, pass exact FIFO `overflow` IDs from `archiveGenerationToStorage()` to `markGenerationSnapshotsEvicted()`, delete snapshots on `deleteStoredGenerationFromStorage(id)`, and run cold-start `reconcileGenerationSnapshots()` on `/harvest` `initialize()` to backfill any tab-close gaps and re-hydrate live `thumbBlob === null` entries.
*   **Offline / Evicted Media Loss on `"Add to Collection"`:** Evicted snapshots whose original bytes were stripped or stored on an unreachable local server cannot produce full-resolution cards from `thumbBlob` alone.
    *   *Mitigation:* Use the 4-tier media cascade (`blobs[contentHash]` → live `StoredGenerationRecord` → same-origin `imageUrlFallback` → `thumbBlob`), suppress automatic VLM queueing when only `thumbBlob` survives, and disable **Add to Collection** with `"Source image unavailable offline"` when all four fail.
*   **Same-Origin Redirect Bypass & Oversized Raster Payloads:** Pre-fetch origin checks alone can be bypassed via HTTP `30x` redirects, and large `data:`/`blob:` URLs can spike decode memory.
    *   *Mitigation:* Enforce `fetch(url, { redirect: 'error', credentials: 'same-origin', signal })`, a `25 MB` pre-decode byte cap, and strict raster magic-byte validation (rejecting SVG) in `resolveImageUrlToValidatedBlob()`.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy:**
    *   `<ideogram-harvest-drawer>` and `harvest-generation-sync.ts` must only read `data:`, `blob:`, or same-origin URLs (`/api/images/...`) using `fetch(url, { redirect: 'error', credentials: 'same-origin', signal })`, enforce a `25 MB` pre-decode byte ceiling, reject cross-origin URLs, and validate raster magic bytes (rejecting raw SVGs) before Stage 0 decode or `POST /api/vision/jobs`.
    *   Vision Pass requests reuse Phase 1/2 same-origin CSRF/Origin guards on `/api/vision/jobs` and never expose `OLLAMA_API_KEY` or `COMFYUI_API_KEY` to browser code.
*   **Performance, Bundle Isolation & Storage Footprint:**
    *   **Bundle isolation:** `vite build` output (`dist/client/.vite/manifest.json`) for `index.html`, `canvas.html`, `canvas-pro.html`, `boards.html`, `boards-pro.html`, and `generations.html` (walking both `imports` and `dynamicImports` transitively) must NOT pull in `pasteboard-gpu-plane.ts`, `ideogram-pasteboard-stage.ts`, `ideogram-harvest-store.ts`, or `fflate`.
    *   **Stage 0 latency:** Drawer Stage 0 targets `< 20 ms` pure pixel-buffer compute on `<= 256×256` RGBA8 buffers on desktop Apple Silicon / modern x86_64 after image decode (excluding `~30–120 ms` bitmap decode and WebP derivative encode), reusing the shared lazy `getSharedStage0WorkerClient()`.
    *   **Burst throttling:** Eager generation snapshotting runs concurrency `1` with `100 ms` inter-item spacing and `skipMidProxy: true` to bound main-thread and IndexedDB write contention during 8–12 frame Variation Matrix runs.
    *   **Storage footprint:** `generation_snapshots` retains up to `64` live workspace records plus up to `192` evicted snapshots (`256` total; `~6–9 MB` estimated WebP thumbnail footprint, higher under JPEG/PNG fallback plus record metadata), respecting `checkStorageQuotaBeforeImport()` warnings when copying snapshots onto a Harvest board.
*   **SSR & Hydration Safety:**
    *   `define-harvest-drawer.ts`, `ideogram-harvest-drawer.ts`, `harvest-vision-extract.ts`, `harvest-generation-sync.ts`, and `harvest-board-ingest.ts` must access zero browser globals (`window`, `document`, `indexedDB`, `Worker`, `BroadcastChannel`) at module evaluation time or during initial Lit SSR render.
    *   All five wired host pages (`/boards-pro`, `/boards`, `/canvas`, `/canvas-pro`, `/elements`) must continue to render Declarative Shadow DOM with zero hydration mismatches (including `/canvas` via `src/components/define.ts` imported by `src/server/ssr-entry.ts:98`).
*   **Rollout & Rollback:**
    *   `ideogram-harvest-v1` upgrade `1 → 2` is strictly additive (`generation_snapshots` store only). Existing Phase 2 Core stores (`blobs`, `proxies`, `thumbs`, `crops`, `boards`, `items`, `observations`, `entities`, `jobs`) are untouched.
    *   Rollback blast radius & procedure: IndexedDB cannot downgrade `HARVEST_DB_VERSION = 2 → 1` in place. Rolling back to Phase 2 Core without clearing `ideogram-harvest-v1` triggers `VersionError` on every surface that opens `ideogram-harvest-v1` (`/harvest` and Phase 2 Core's `/elements` crop-thumbnail lookup—both gracefully degrading via `openHarvestDb() → null` rather than crashing; `ideogram-studio-workspace` stays at `DB_VERSION = 2`). Concrete operator rollback sequence: (1) export each active `Harvest Project` via `.harvest.zip` or sync the local File System Access folder, (2) clear `ideogram-harvest-v1` in DevTools / `indexedDB.deleteDatabase('ideogram-harvest-v1')`, (3) deploy Phase 2 Core and re-import the `.harvest.zip` / folder.

--------------------------------------------------------------------------------

## Additional Resources

*   [Harvest Phase 2 Core Design Spec](./harvest-phase2-board-and-storage.md) — Locked Phase 2 storage, Stage 0 worker, passive GPU lease, and pasteboard architecture.
*   [Harvest Phase 1 Vision & Evals Design Spec](./harvest-phase1-vision-evals.md) — `/api/vision/jobs` multipart contract and Phase 1 model defaults (`qwen4:latest`, `d1-omni:2b`).

--------------------------------------------------------------------------------

## Future Improvements

*   **Form Studio (`/`) In-Situ Harvest Drawer:** Mount `<ideogram-harvest-drawer>` on Form Studio (`src/components/ideogram-studio-app.ts`) for active form outputs and archive drawer items.
*   **Phase 3 World-Building Seed Promotion:** Once `/elements` expands beyond the four core asset kinds, add direct promotion buttons for `character`, `costume`, `location`, `prop`, `season`, and `time_of_day` inside `<ideogram-harvest-drawer>`.
*   **Cross-Tab Vision Job Streaming:** Share live Vision Pass job progress between `<ideogram-harvest-drawer>` and `/harvest`'s telemetry drawer when both tabs are open simultaneously.
*   **Selective Snapshot Export Option:** Add an opt-in checkbox in `.harvest.zip` export for users who want to bundle cross-referenced studio generation snapshots alongside `Reference Card`s.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Implementation is organized into **two sequential verification batches**, each with an explicit file boundary and verification gate:

*   **Batch 1:** Schema, `ideogram-harvest-v1` `v1 → v2` storage upgrade, shared Stage 0 worker handle, atomic board ingest, single-owner generation sync engine, `workspace-storage.ts` hooks, `runId`-scoped Vision Pass service, drawer promotion exports, `<ideogram-harvest-drawer>`, and Batch 1 unit + `v1 → v2` migration tests.
*   **Batch 2:** Five-surface trigger & SSR registration wiring, pasteboard WebGPU slot reclamation / DOM-overlay dashed group frames / read-only guards, `/harvest` store/app/inspector cross-referencing, `README.md`, bundle-isolation + En Reve audit tests, and Playwright E2E + axe verification.

---

### Batch 1: Storage, Sync Engine, Shared Services & `<ideogram-harvest-drawer>`

#### 1. `src/schema/harvest-types.ts` (Modify)

*   **Type / Scope:** Shared SSR-safe TypeScript domain schema.
*   **Proposed Changes:**
    *   Add `HarvestCardStudioProvenance` (`surface: StudioSurface`, `canvasId?`, `canvasName?`, `artboardId?`, `artboardTitle?`, `generationId?`) and optional `studioProvenance?: HarvestCardStudioProvenance` on `HarvestReferenceCard`.
    *   Add trimmed `GenerationSnapshotRecord` (`generationId`, `contentHash`, `sourceSurface`, `title`, `searchText`, `palette`, `paletteSource`, `dHashHex64`, `normalizedWidth`, `normalizedHeight`, `thumbBlob`, `imageUrlFallback`, `evictedFromWorkspace`, `createdAt`).
    *   Add `HarvestDrawerSource` (`title`, `imageUrl`, `draft?`, `provenance`).
    *   Export top-level `export const MAX_EVICTED_GENERATION_SNAPSHOTS = 192;` (retaining up to `MAX_STORED_GENERATIONS = 64` live records plus `192` evicted snapshots = `256` total).
*   **Rationale:** Centralizes all Milestone 2E contracts in the SSR-safe Harvest schema module with exact, non-speculative types and zero circular imports.

#### 2. `src/state/harvest-storage.ts` (Modify)

*   **Type / Scope:** Dedicated `ideogram-harvest-v1` IndexedDB layer.
*   **Proposed Changes:**
    *   Bump `HARVEST_DB_VERSION = 2` and add `generationSnapshots: 'generation_snapshots'` to `HARVEST_STORES`.
    *   In `onupgradeneeded`, create `generation_snapshots` (`{ keyPath: 'generationId' }`) with **no secondary indexes** if absent.
    *   Update `openHarvestDb()` `onblocked` handling: keep awaiting the single `IDBOpenDBRequest` up to a `2500 ms` grace timeout instead of resolving `null` immediately; if the timeout expires, mark the request settled so any late `onsuccess` immediately calls `request.result.close()`, clear `openHarvestDbPromise`, and resolve `null` (setting an inspectable blocked flag so UI can show a non-blocking `<en-alert>`).
    *   Export read-only `listGenerationSnapshots()` and `getGenerationSnapshot(generationId)`, plus mutating `putGenerationSnapshot(record)`, `markGenerationSnapshotsEvicted(evictedIds: readonly string[])`, `reconcileGenerationSnapshotEvictionFlags(liveIds: ReadonlySet<string>)`, `deleteGenerationSnapshot(generationId: string)`, and `pruneEvictedGenerationSnapshots(maxEvicted: number)` — with mutating functions broadcasting `'generation_snapshots'` on `BroadcastChannel('ideogram-harvest-sync')` only when records change.
*   **Rationale:** Persists compact generation snapshots and isolated `thumbBlob` thumbnails inside `ideogram-harvest-v1` safely across multi-tab `v1 → v2` upgrades without invalid IndexedDB boolean indexes or handle leaks.

#### 3. `src/harvest/stage0-worker-client.ts` (Modify)

*   **Type / Scope:** Shared browser Stage 0 worker client.
*   **Proposed Changes:**
    *   Add optional `skipMidProxy?: boolean` to `Stage0PassOptions` (skipping `mid_1024` WebP encoding and PNG metadata parsing when `true`, returning `mid1024Blob: null` in `Stage0RunResult` or narrow union).
    *   Export an SSR-safe lazy shared accessor `getSharedStage0WorkerClient(): Stage0WorkerClient` whose returned handle delegates `runStage0(blob, options?, signal?)` to the shared worker instance and exposes a non-destructive `dispose()` (no-op on the shared singleton so `IdeogramHarvestStore.dispose()` or drawer unmount cannot terminate an active worker shared with background snapshotting), plus an internal `disposeIdleSharedStage0Worker()` invoked after eager-queue idle drain (`10 s` idle timer).
*   **Rationale:** Eliminates wasted `mid_1024` encoding during background generation snapshotting and prevents one consumer's unmount from breaking another consumer's Stage 0 worker.

#### 4. `src/harvest/harvest-board-ingest.ts` (Create)

*   **Type / Scope:** Shared SSR-safe Harvest board ingestion helper (decoupled from WebGPU pasteboard).
*   **Proposed Changes:**
    *   Export `resolveImageUrlToValidatedBlob(imageUrl: string, signal?: AbortSignal): Promise<Blob>`: permits only `data:`, `blob:`, or same-origin URLs fetched with `fetch(url, { redirect: 'error', credentials: 'same-origin', signal })`, enforces a `25 MB` pre-decode byte ceiling, and validates raster magic bytes (rejecting cross-origin URLs and raw SVGs).
    *   Export `ensureDefaultHarvestProject(): Promise<HarvestProjectRecord>` (single source of truth for `proj-default` / `col-main` when the `boards` object store holding `Harvest Project`s is empty).
    *   Export `sendSourceToHarvestBoard(params)` accepting `{ projectId?, collectionId?, title, blob, stage0Result, observation?, studioProvenance? }`:
        1. Runs `checkStorageQuotaBeforeImport()` outside IndexedDB.
        2. Executes a single multi-store `idbBatchTx(['boards', 'items', 'blobs', 'proxies', 'thumbs', 'observations'], 'readwrite', ...)`:
           * Checks `HARVEST_STORES.items` (`by_project`) for an existing `(projectId, collectionId, contentHash)` `Reference Card` **first**; if found, writes any newly supplied `observation` if absent by `jobId` and returns `{ projectId, collectionId, itemId, deduplicated: true }` **without** writing blobs or incrementing `blobs.refCount`.
           * Otherwise inserts/increments `blobs`/`proxies`/`thumbs`, computes row-major grid placement inside the target `Collection`, expands `Collection` `width`/`height` in `boards` if needed, inserts the new `HarvestReferenceCard` with `studioProvenance`, and writes any supplied `observation`.
        3. Broadcasts all mutated store topics (`'boards'`, `'items'`, and `'observations'` when written) on `BroadcastChannel('ideogram-harvest-sync')`.
*   **Rationale:** Provides one atomic, `refCount`-safe, deduplicated ingestion path shared by `<ideogram-harvest-drawer>`, `/harvest`'s **Add to Collection**, and `IdeogramHarvestStore.ingestFiles()` without importing `IdeogramHarvestStore` or WebGPU code into authoring bundles.

#### 5. `src/harvest/harvest-generation-sync.ts` (Create)

*   **Type / Scope:** Shared SSR-safe background snapshot & cold-start reconciliation service.
*   **Proposed Changes:**
    *   Export `buildSearchTextFromGeneration(record: StoredGenerationRecord): string` (normalized prompt, style, background, element desc/text, tags) and reuse `extractDraftColors()` from `src/state/workspace-storage.ts` + `record.provenance?.colorsUsed` for authored-palette fallbacks.
    *   Export `enqueueGenerationSnapshot(record: StoredGenerationRecord, preloadedBlob?: Blob | null): void`: appends to a module-local serialized FIFO queue (concurrency `1`, `100 ms` spacing, deduplicated by `generationId`), uses `preloadedBlob` directly (or resolves via `resolveImageUrlToValidatedBlob()`), runs `getSharedStage0WorkerClient().runStage0(blob, { skipMidProxy: true })` (falling back to a metadata-only `authored-draft` snapshot with `normalizedWidth: record.introspection.width || 0`, `normalizedHeight: record.introspection.height || 0`, `dHashHex64: null`, `thumbBlob: null` when bytes are unavailable offline), writes `GenerationSnapshotRecord`, logs warnings (`console.warn`) on error without rejecting callers, and schedules idle worker disposal after queue drain.
    *   Export `reconcileGenerationSnapshots(onBatchProgress?: (snapshots: readonly GenerationSnapshotRecord[]) => void): Promise<readonly GenerationSnapshotRecord[]>`: uses an in-tab single-flight promise guard (returning the in-flight promise if already running), diffs `listStoredGenerations()` against `listGenerationSnapshots()`, backfills missing live records and performs one-shot visual re-hydration for live records with `thumbBlob === null` in throttled batches of `4` (`50 ms` inter-batch delay), reconciles eviction flags, prunes oldest evicted snapshots past `MAX_EVICTED_GENERATION_SNAPSHOTS = 192`, and returns snapshots sorted live-first then `createdAt` descending.
    *   Export deterministic test hooks `flushGenerationSnapshotQueueForTests()` and `setGenerationSnapshotHookEnabledForTests(enabled: boolean)` so Vitest suites never suffer post-teardown async leaks.
*   **Rationale:** Captures visual fingerprints before `workspace-storage`'s 64-item FIFO cap evicts them, avoids dual-writer cross-tab races and wasted `mid_1024` proxy encoding, and keeps tests deterministic.

#### 6. `src/state/workspace-storage.ts` (Modify)

*   **Type / Scope:** Existing studio workspace persistence (`DB_VERSION = 2` and `MAX_STORED_GENERATIONS = 64` unchanged).
*   **Proposed Changes:**
    *   Inside `archiveGenerationToStorage()` (`src/state/workspace-storage.ts:589–643`), keep the already-fetched `Blob` alongside `imageDataUrl`; on the browser IndexedDB branch right after `broadcastWorkspaceChange('generations')` (skipped on the 12-item `localStorage` fallback), fire `void import('../harvest/harvest-generation-sync.js').then((m) => { m.enqueueGenerationSnapshot(record, fetchedBlob); if (overflowIds.length > 0) return m.markGenerationSnapshotsEvicted(overflowIds); }).catch(() => undefined)`.
    *   At the end of `deleteStoredGenerationFromStorage(id)` (`src/state/workspace-storage.ts:645–661`, browser IndexedDB guard), fire `void import('../harvest/harvest-generation-sync.js').then((m) => m.deleteGenerationSnapshot(id)).catch(() => undefined)`.
*   **Rationale:** Wires eager snapshotting, exact FIFO eviction tracking, and user-deletion cleanup with zero static bundle dependency on Harvest code and without rejecting `archiveGenerationToStorage()` callers.

#### 7. `src/harvest/harvest-vision-extract.ts` (Create)

*   **Type / Scope:** Shared SSR-safe, bundle-isolated drawer Vision Pass client and observation finalizer.
*   **Proposed Changes:**
    *   Export `probeDrawerVisionStatus(signal?: AbortSignal): Promise<{ available: boolean; modelId: string | null; reason?: string }>`: probes `GET /api/vision/status` (`1500 ms` timeout) and returns `available: true` only when reachable, `asyncQueueSupported === true`, and at least one installed model reports `supportsVision === true` (preferring `HARVEST_PHASE2_DEFAULTS.extractModelId`, falling back to the first installed vision model).
    *   Export `finalizeVisionObservation(params: { contentHash: string; jobId: string; imageBlob: Blob; observation: HarvestObservation; workerClient?: Stage0WorkerClient }): Promise<HarvestObservationRecord>`: runs `listBoxedElements` → `measureElementPalettes` → `evaluateCropQuality` → `saveObservationIfAbsentByJobId` (reused by both the drawer and `IdeogramHarvestStore.#applyCompletedEnvelope()`).
    *   Export `runDrawerVisionExtract(params: { sessionId: string; mid1024Blob: Blob; contentHash: string; width: number; height: number; measuredPalette: readonly string[]; modelId: string; signal: AbortSignal; onJobId?: (jobId: string) => void; onPhase?: (phase: string) => void }): Promise<HarvestObservationRecord>`: posts `POST /api/vision/jobs` with singular `image` FormData field (`mid1024Blob`) and full `VisionJobConfigPayload` (`operation: 'extract'`, `provider: 'ollama-chat'`, `modelId`, `promptVersion: HARVEST_PHASE2_DEFAULTS.extractPromptVersion`, `contentHash`, `width`, `height`, `measuredPalette`, `allowFallback: false`, `runId: 'drawer:' + sessionId`), polls `GET /api/vision/jobs/:jobId` every `1200 ms`, calls `POST /api/vision/jobs/ack`, finalizes and persists via `finalizeVisionObservation()`, maps HTTP `429 queue_full`, `404 model_not_installed`, `501`, `502`, and `phase === 'failed'` to user-readable error messages, and issues best-effort `DELETE /api/vision/jobs/:jobId` on `signal` abort.
*   **Rationale:** Keeps `<ideogram-harvest-drawer>` thin and testable, eliminates cross-tab ACK stealing via `runId` scoping, and shares one observation-finalization routine with `/harvest`.

#### 8. `src/harvest/harvest-promotion.ts` (Modify)

*   **Type / Scope:** Shared `/elements` promotion helper.
*   **Proposed Changes:**
    *   Export dedicated drawer promotion functions: `promoteDrawerPaletteToLibrary`, `promoteDrawerStyleToLibrary`, `promoteDrawerBackgroundToLibrary`, and `promoteDrawerElementToLibrary`, each accepting `{ title: string; provenance: HarvestCardStudioProvenance; draft?: IdeogramFormDraft | null; stage0Report?: Stage0PixelReport | null; observation?: HarvestObservationRecord | null; elementIndex?: number; harvestCard?: HarvestReferenceCard | null }`.
    *   Always populate `SharedPaletteItem.origin` from `provenance` (`StudioSurface` — directly assignable to `SharedPaletteOriginSurface`). Attach `promotedFrom` additively only when `harvestCard` is already present (promotions executed after **Send to /harvest Board**; never retroactively patch earlier `/elements` records).
    *   For `promoteDrawerElementToLibrary`: when `harvestCard` is null (pre-board), save metadata-only (`cropRecipe` omitted, zero `blobs`/`crops` writes or `pinBlobForPaletteItem` calls); when `harvestCard` is present, delegate to `promoteHarvestElementToLibrary()` so `cropRecipe` and blob pinning work identically to `/harvest`.
*   **Rationale:** Locks exact promotion signatures, preserves strict `SharedPaletteOriginSurface` typing, and prevents broken `"Source media unavailable"` crop previews in `/elements` for pre-board promotions.

#### 9. `src/components/ideogram-harvest-drawer.ts` & `src/components/define-harvest-drawer.ts` (Create)

*   **Type / Scope:** Shared Lit Web Component (`<ideogram-harvest-drawer>`) and SSR-safe explicit registration module.
*   **Proposed Changes:**
    *   `ideogram-harvest-drawer.ts`:
        *   Renders `<en-drawer placement="end" label="Harvest">` wired through `observeAcceptedChange` (`src/components/change-events.ts`), dispatching `new CustomEvent('harvest-drawer-close', { bubbles: true, composed: true })` when closed.
        *   Accepts `.open` and `.source` (`HarvestDrawerSource | null`); increments `#sessionRev` and aborts prior `AbortController` on open, close, or source change (immediately triggering best-effort `DELETE /api/vision/jobs/:jobId` via `runDrawerVisionExtract`'s `AbortSignal` if a Vision Pass is in flight).
        *   Runs Stage 0 via `getSharedStage0WorkerClient().runStage0()`, checks cached `observations` (`by_hash`), loads `Harvest Project`s (`listHarvestProjects()`), and supports draft-only mode (authored draft preview + Palette/Style/Background promotion + `<en-alert open variant="info">` when no raster image is available).
        *   Calls `probeDrawerVisionStatus()` once per open (`1500 ms` timeout) for opt-in **Run Vision Pass** (rendering `<ideogram-color-strip>`, element list with `CropQualityReport` `<en-badge size="small">`, **Cancel**, and dismissible `<en-alert open dismissible dismiss-label="Dismiss">` error banners via `@en-change`).
        *   Renders `/elements` promotion buttons (calling `harvest-promotion.ts`), `Harvest Project` / `Collection` `<en-select>` + `<en-select-option>` pickers (`observeAcceptedChange`), and **Send to /harvest Board** (calling `sendSourceToHarvestBoard()`, displaying `<en-alert open variant="success">` with `"Added to <Project> / <Collection>"` or `"Already in <Project> / <Collection>"` and native `<en-link href="/harvest?projectId=...&itemId=...">Open /harvest →</en-link>`).
    *   `define-harvest-drawer.ts`: Imports `./register-en-reve.js`, defines a local SSR-safe `defineIfAbsent` helper, exports `registerHarvestDrawerElements()` registering `ideogram-color-strip` and `ideogram-harvest-drawer`, and self-invokes `registerHarvestDrawerElements()` guarded by `typeof customElements !== 'undefined'`. Strictly forbids importing `pasteboard-gpu-plane.ts`, `ideogram-pasteboard-stage.ts`, `ideogram-harvest-store.ts`, or `fflate`.
*   **Rationale:** Delivers the unified in-situ Harvest drawer using registered `@en-reve/*` controls (adhering to `size="small"` and cancelable `en-change` conventions) and strict bundle isolation.

#### 10. Batch 1 Unit & Migration Tests (`tests/unit/harvest-phase2e-batch1.test.ts`) (Create)

*   **Type / Scope:** Vitest unit and IndexedDB migration suite for Batch 1 modules.
*   **Proposed Changes:**
    *   Test seeded `ideogram-harvest-v1` `v1 → v2` upgrade preserving all existing Phase 2 stores while creating `generation_snapshots` (`keyPath: 'generationId'`, zero secondary indexes).
    *   Test `resolveImageUrlToValidatedBlob()` rejecting cross-origin URLs, HTTP redirects (`redirect: 'error'`), payloads over `25 MB`, and raw SVG bytes.
    *   Test `sendSourceToHarvestBoard()` atomic multi-store persistence, deduplication without leaking `blobs.refCount`, `Collection` bounds expansion, and observation attachment on duplicate hits.
    *   Test `buildSearchTextFromGeneration()`, `enqueueGenerationSnapshot()`, explicit `markGenerationSnapshotsEvicted()`, `deleteGenerationSnapshot()`, `pruneEvictedGenerationSnapshots(192)`, and `reconcileGenerationSnapshots()` sort order and single-flight behavior.
    *   Test `harvest-vision-extract.ts` (`runId: 'drawer:*'`, `mid1024Blob` singular `image` upload, `DELETE` on abort, HTTP `429`/`404` handling) and `harvest-promotion.ts` (pre-board metadata-only Element promotion vs. post-board `cropRecipe` + `promotedFrom`).
*   **Rationale:** Proves all Batch 1 storage, sync, ingest, vision, and promotion invariants before wiring UI surfaces.

#### Batch 1 Verification Checkpoint

*   `npm run typecheck` (`tsc --noEmit`, strict mode, `noUnusedLocals`/`noUnusedParameters`).
*   `npm run lint` (`biome check`, zero explicit `any`, zero unused imports).
*   `npx vitest run tests/unit/harvest-phase2e-batch1.test.ts tests/unit/harvest-phase2-storage-and-logic.test.ts`.

---

### Batch 2: Five-Surface Wiring, `/harvest` Virtual `"Studio Generations"` Band, Docs & Full Verification

#### 11. Five Surface Apps & Registration Entrypoints (Modify)

*   **Files:**
    *   `src/components/ideogram-boards-pro-app.ts` + `src/components/define-boards-pro.ts`
    *   `src/components/ideogram-boards-app.ts` + `src/components/define-boards.ts`
    *   `src/components/ideogram-canvas-pro-app.ts` + `src/components/define-canvas-pro.ts`
    *   `src/components/ideogram-canvas-app.ts` + `src/components/define-canvas.ts` + `src/components/define.ts` (imported by `src/server/ssr-entry.ts:98` for `/canvas` SSR)
    *   `src/components/ideogram-generations-app.ts` + `src/components/define-generations.ts`
*   **Type / Scope:** Host surface Lit components and SSR/client custom element registration modules.
*   **Proposed Changes:**
    *   Import `./define-harvest-drawer.js` in each `define-*.ts` file and `src/components/define.ts`, and invoke `registerHarvestDrawerElements()` inside `registerBoardsProElements()` and `registerCanvasProElements()`.
    *   Mount one `<ideogram-harvest-drawer>` per host app bound to `@state` (`harvestDrawerOpen`, `harvestDrawerSource`), setting `harvestDrawerOpen = false` and clearing `harvestDrawerSource` on `harvest-drawer-close` while returning focus to the invoking trigger when still connected.
    *   Add `<en-button size="small">Harvest</en-button>` (`data-harvest-trigger`) in the exact containers listed in Section 5's Surface Trigger Integration Matrix (picking explicit provenance fields on `/elements` with `surface: record.provenance?.surface ?? record.sourceSurface`).
    *   In `src/components/ideogram-boards-pro-app.ts`, relabel the existing `data-harvest-insight` button in `"Board Recipe Insights"` from `"Harvest"` to `"Save to Elements"` (keeping its `data-harvest-insight` attribute and one-click `#harvestInsight()` handler intact).
*   **Rationale:** Exposes the same in-situ Harvest drawer across all five wired surfaces with verified DOM anchors, SSR Declarative Shadow DOM parity (including `/canvas`), and zero collision with `/boards-pro` insight-bar saves.

#### 12. `src/canvas/pasteboard-types.ts`, `src/canvas/pasteboard-gpu-plane.ts`, & `src/components/ideogram-pasteboard-stage.ts` (Modify)

*   **Type / Scope:** `/harvest` spatial pasteboard types, WebGPU/Canvas2D renderer, and JIT DOM stage.
*   **Proposed Changes:**
    *   `pasteboard-types.ts`: Add `readonly?: boolean`, `nodeKind?: 'card' | 'generation'`, `generationId?: string`, `evicted?: boolean` to `HarvestStageNode`, and `virtual?: boolean` to `HarvestStageGroup`.
    *   `pasteboard-gpu-plane.ts`: Add `pruneUnusedSlots(activeKeys: ReadonlySet<string>)` to reclaim texture-array slots within the `320`-slot (`5 × 64`) budget; add negative-lookup caches (`#missingThumbKeys`, `#missingHiResKeys`, cleared via `invalidateMissingKey(key)`); render dashed strokes on `virtual === true` groups in `#renderCanvas2d()`; render a titled palette placeholder for nodes whose bitmap resolves `null`.
    *   `ideogram-pasteboard-stage.ts`: Render dashed `.group-frame` elements (`border-style: dashed`) for `virtual === true` groups in the existing `rAF`-synced JIT DOM overlay (providing crisp dashed borders under WebGPU with zero new WGSL); filter out `readonly === true` nodes in mixed Shift-select `#onPointerDown` (`origPositions`, aborting `#draggingCard` when `origPositions.size === 0`) and `Shift+Arrow` `#onKeyDown` (`nudgeSelection`); render `"Generation"` (`evicted !== true`) or `"Evicted"` (`evicted === true`) `<en-badge size="small">` in the JIT card header; expose `fitGroup(groupId: string)` delegating to `this.viewport.fitBounds(...)` and calling `#syncZoomPct()`, `#scheduleRender()`, and `#emitViewportChange()`.
*   **Rationale:** Keeps virtual generation cards within the WebGPU VRAM budget, eliminates 60 Hz IDB query storms, avoids new WGSL shaders, and enforces non-destructive selection and interaction.

#### 13. `src/state/ideogram-harvest-store.ts`, `src/components/ideogram-harvest-app.ts`, & `src/components/ideogram-harvest-inspector.ts` (Modify)

*   **Type / Scope:** `/harvest` Signal store, top-level workbench, and right-hand inspector.
*   **Proposed Changes:**
    *   `ideogram-harvest-store.ts`:
        *   Stamp `runId: 'harvest-board:' + proj.projectId` in `#submitLocalJob()`, ignore and never ACK `completedBuffer` entries whose `runId` belongs to another consumer (`drawer:*`, `run_*`) in `pollQueueAndReplay()`, and delegate `#applyCompletedEnvelope()` finalization to `finalizeVisionObservation()`.
        *   Delegate `defaultProjectRecord()` and `ingestFiles()` persistence to `ensureDefaultHarvestProject()` and `sendSourceToHarvestBoard()` in `harvest-board-ingest.ts`; handle `delta.store === HARVEST_STORES.boards` (reloading projects) and `delta.store === HARVEST_STORES.generationSnapshots` (reloading snapshots and invalidating negative bitmap cache keys) in `initialize()`.
        *   Add `generationSnapshots` `Signal.State`, `includeGenerations: boolean` (default `false`) on `HarvestFilterState`, separate `hasActiveFilterPredicates` from `isCrossReferenceViewActive`, and compute `matchedGenerationSnapshots` (applying `query`, `colorHex`, `similarToCardId` with OKLab-only fallback when `dHashHex64 === null`, `matchLogic`, `statusFilter: 'all' | 'pending'` only, omitted when `entityId` is active, sorted live-first then `createdAt` desc).
        *   Emit virtual `'__studio-generations__'` group (5-column `CARD_WIDTH`/`CARD_GAP` grid anchored at `x = 0`, `y = Math.max(maxCollectionBottom, maxVisibleCardBottom, 60) + 80`, hidden when `N === 0`) and up to `Math.min(64, Math.max(0, 320 - activeBoardCardCount))` read-only `'gen:...'` nodes (`evicted: snap.evictedFromWorkspace`, truncation subtitle when `K < N`); invoke `pruneUnusedSlots()` when `includeGenerations` toggles off or projects switch.
        *   Extend `imageSource`: resolve `gen-thumb:` keys from `generation_snapshots` in `getThumbBitmap` and return `null` immediately in `getHiResBitmap('gen-thumb:*')`.
        *   Filter out `'gen:...'` IDs in `deleteSelectedCards()`; implement 4-tier `importGenerationSnapshotToActiveCollection(generationId)` (`blobs[snap.contentHash]` → live `StoredGenerationRecord` → same-origin `imageUrlFallback` → `thumbBlob`, suppressing automatic VLM enqueue on `thumbBlob` fallback); run `reconcileGenerationSnapshots()` once on `initialize()` and unsubscribe all listeners/timers cleanly in `dispose()`.
    *   `ideogram-harvest-app.ts`:
        *   Add `<en-switch size="small" label="Studio Generations">` in `.lensbar` wired via `observeAcceptedChange`.
        *   Add **Jump to Studio Generations (N)** `<en-button size="small">` inside `.return-banner` calling `stage.fitGroup('__studio-generations__')` (or showing `0 generation matches` when `N === 0`).
        *   Disable `"Visual fingerprint similarity"` button when a `'gen:...'` node is selected, resolve `selectedGenerationSnapshot`, and forward `inspector-import-generation` to `importGenerationSnapshotToActiveCollection()`.
    *   `ideogram-harvest-inspector.ts`:
        *   Accept `.generationSnapshot`, render read-only snapshot inspection (`<ideogram-color-strip>`, dimensions, source surface `<en-badge size="small">`, eviction `<en-alert open variant="warning">` when `evictedFromWorkspace === true`, `<en-link href="${buildElementsHref('generations', { kind: 'generation', id: snap.generationId })}">Open in /elements →</en-link>` when live, and **Add to Collection** `<en-button size="small" variant="primary">` disabled with `"Source image unavailable offline"` when evicted and `thumbBlob === null`).
        *   Dispatch `new CustomEvent('inspector-import-generation', { detail: { generationId: snap.generationId }, bubbles: true, composed: true })` when clicking **Add to Collection**.
*   **Rationale:** Integrates generation cross-referencing into `/harvest` cleanly while protecting Phase 2 Core queue isolation, GPU slots, and card mutation invariants.

#### 14. Documentation (`README.md`) (Modify)

*   **Type / Scope:** Project documentation.
*   **Proposed Changes:** Document the five-surface `<ideogram-harvest-drawer>`, the `"Studio Generations"` lens switch (`generation_snapshots`, up to 64 live + 192 evicted = 256 snapshots, eviction badges), and the `ideogram-harvest-v1` `v1 → v2` schema and rollback procedure.
*   **Rationale:** Keeps `README.md` synced with shipped behavior per `AGENTS.md`.

#### 15. Batch 2 Unit, Bundle/En Reve Audit & E2E Tests (Create / Modify)

*   **Type / Scope:** Vitest SSR/store/bundle/audit suites and Playwright + `@axe-core/playwright` real-browser tests.
*   **Proposed Changes:**
    *   `tests/unit/harvest-phase2e-batch2-and-ssr.test.ts` (Create): Tests `IdeogramHarvestStore` virtual `"Studio Generations"` projection (`evicted`, 320-slot virtual cap, `hasActiveFilterPredicates` vs. `isCrossReferenceViewActive`, `deleteSelectedCards()` guard, `pollQueueAndReplay()` `runId` isolation, 4-tier `importGenerationSnapshotToActiveCollection()` recovery), and Lit SSR rendering of all five wired host pages (`/boards-pro`, `/boards`, `/canvas`, `/canvas-pro`, `/elements`, verifying `<ideogram-harvest-drawer>` registers cleanly with zero browser-global errors).
    *   `tests/unit/harvest-phase2e-bundle-and-enreve.test.ts` (Create): (1) Walks `dist/client/.vite/manifest.json` (`imports` and `dynamicImports` transitively) for `index.html`, `canvas.html`, `canvas-pro.html`, `boards.html`, `boards-pro.html`, and `generations.html`, asserting zero reachable references to `pasteboard-gpu-plane`, `ideogram-pasteboard-stage`, `ideogram-harvest-store`, or `fflate`; (2) Audits all new/modified Phase 2E component files for registered `<en-*>` tags, zero `size="sm"`, and zero `@en-close`.
    *   `tests/e2e/canvas-and-boards-pro.spec.ts` (Modify): Update test title at line 126 and **add** `expect(page.locator('[data-harvest-insight]').first()).toHaveText('Save to Elements')` while confirming one-click insight save continues to pass.
    *   `tests/e2e/harvest-phase2e-insitu-and-generations.spec.ts` (Create): Real-browser Playwright + `@axe-core/playwright` suite covering:
        1.  Opening `<ideogram-harvest-drawer>` from `/boards-pro`, `/boards`, `/canvas`, `/canvas-pro`, and `/elements` with zero VLM requests fired automatically, Stage 0 palette visible, and zero critical/serious axe violations.
        2.  **Send to /harvest Board** non-navigating handoff + deep-linking via `<en-link href="/harvest?projectId=...&itemId=...">` verifying `Reference Card` persistence, deduplication (`"Already in ..."`), and focus.
        3.  Mocked opt-in **Run Vision Pass** (`POST /api/vision/jobs` singular `image` field, `runId: 'drawer:*'`) + close-mid-pass `DELETE /api/vision/jobs/:jobId` + serverless offline disabled state (`GET /api/vision/status` returning `asyncQueueSupported: false` under `enableAsyncVisionQueue: false`).
        4.  Seeding workspace generations (both live and simulated eviction past 64) → opening `/harvest` → enabling **Studio Generations** switch → verifying virtual generation cards cannot be dragged or nudged with `Shift+Arrow`, **Jump to Studio Generations** pans viewport, selecting a live virtual card shows `<en-link href="/elements?tab=generations&focus=generation:...">Open in /elements →</en-link>` without eviction warning, selecting an evicted virtual card shows the eviction `<en-alert open variant="warning">` without `/elements` link, and **Add to Collection** creates a persisted `Reference Card`.
*   **Rationale:** Verifies every architectural invariant, bundle boundary, En Reve contract, SSR path, and user journey in automated CI commands.

---

### Verification Plan (Batch 2 & Full Release Gate)

*   **Compilation & Typecheck:** `npm run typecheck` (`tsc --noEmit`, strict mode, `noUnusedLocals` / `noUnusedParameters`).
*   **Lint & Format:** `npm run lint` (`biome check`, enforcing zero explicit `any` and zero unused imports across all touched/created files).
*   **Production Build, Bundle-Isolation & En Reve Audit:** `npm run build && npx vitest run tests/unit/harvest-phase2e-bundle-and-enreve.test.ts` (verifying `dist/client/.vite/manifest.json` transitive `imports` + `dynamicImports` across `index.html`, `canvas.html`, `canvas-pro.html`, `boards.html`, `boards-pro.html`, and `generations.html`, plus En Reve registration/`size="sm"`/`@en-close` audit).
*   **Unit & SSR Tests:** `npx vitest run tests/unit/harvest-phase2e-batch1.test.ts tests/unit/harvest-phase2e-batch2-and-ssr.test.ts tests/unit/server-and-ssr.test.ts tests/unit/harvest-phase2-storage-and-logic.test.ts`, followed by full `npx vitest run`.
*   **Playwright E2E & Accessibility:** `npx playwright test tests/e2e/harvest-phase2e-insitu-and-generations.spec.ts tests/e2e/harvest-workbench.spec.ts tests/e2e/canvas-and-boards-pro.spec.ts`, followed by full `npm test` before commit.

### Delivery Checklist

*   [ ] Batch 1 complete and passing Batch 1 Verification Checkpoint (`typecheck`, `lint`, Batch 1 Vitest including `v1 → v2` migration test).
*   [ ] Batch 2 complete across all 5 wired surfaces (including `/canvas` SSR via `src/components/define.ts`) and `/harvest` virtual `"Studio Generations"` band.
*   [ ] `npm run build` + `tests/unit/harvest-phase2e-bundle-and-enreve.test.ts` green across all 6 HTML entrypoints (including `index.html`) and zero forbidden imports (`pasteboard-gpu-plane`, `ideogram-pasteboard-stage`, `ideogram-harvest-store`, `fflate`).
*   [ ] Full `npx vitest run` and full `npm test` (Playwright + `@axe-core/playwright`) green.
*   [ ] `README.md` updated with Milestone 2E behavior and `v1 → v2` rollback steps.

--------------------------------------------------------------------------------

*Drafted with EGM*
