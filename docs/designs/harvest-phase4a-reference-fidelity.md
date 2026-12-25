# Harvest Phase 4A — `ReferenceMultiLatent` Reference Fidelity Benchmark & Shared Derivation Engine

*   **Author:** Westbrook Johnson
*   **Status:** Approved
*   **Date:** 2026-12-25

--------------------------------------------------------------------------------

## Overview

Harvest Phase 4A establishes the shared server-side reference-derivation engine and `/evals` benchmark suite needed to pick the best pixel-preserving visual-reference preparation strategy for Ideogram 4.6 Dev `ReferenceMultiLatent` (ComfyUI's native multi-reference latent conditioning node) generations.

Promoted `character` and `costume` assets from `/harvest` (the local image-extraction workbench) already persist `visualRefs` (pinned source-image hash + crop-recipe references) in `/elements` (the workspace asset library). However, no empirical benchmark exists to show whether passing a padded raw crop, a BiRefNet cutout, a single-step Ideogram edit isolation plate, or a two-step Qwen4 + pixel-conditioned Ideogram isolation plate preserves subject/garment likeness best without leaking the source photo's background or framing. Phase 4A builds all four pixel-preserving derivation pipelines behind one stateless server engine (`src/server/reference-deriver.ts`, exposed via `POST /api/harvest/derive-reference`) and evaluates them alongside a `no-ref` text-to-image control inside a dedicated `/evals` `reference-fidelity` track.

Once Phase 4A's shootout results select the winning derivation default(s), **Phase 4A.1** wires promoted `visualRefs` directly into live generation attachments across `/canvas-pro`, `/boards`, and `/boards-pro` over the same derivation engine. Multi-image ontology clustering (curated sets, clustering evals, and `/harvest` clustering refinements) follows in **Phase 4B**.

## The Problem

1. **No empirical basis for choosing a `ReferenceMultiLatent` preparation strategy:** Raw bounding-box crops preserve source pixels at zero compute cost, but carry surrounding room walls, lighting casts, and tight crop edges that can bleed into target generations. Background removal (`cutout`) strips surroundings but requires RGB compositing because ComfyUI's `ReferenceMultiLatent` encodes 3-channel RGB without alpha. Studio isolation re-renders (`rerender-edit` and `rerender-qwen4-ref`) normalize lighting and framing but double diffusion cost and risk likeness drift. Without a controlled shootout, wiring live `visualRefs` in Phase 4A.1 would guess at defaults.
2. **Existing crop and ComfyUI contracts cannot support multi-mode derivation safely:**
   *   `HarvestCropRecipe.derivationMode` (`src/schema/harvest-types.ts`) omits the distinction between single-step and two-step rerenders, and `computeCropKey()` (`src/harvest/crop-quality.ts`) omits `derivationMode` entirely — causing different derivation modes for the same bounding box to collide in caches and IndexedDB.
   *   `renderBBoxCropBlob()` is browser-only (`createImageBitmap` / `OffscreenCanvas`), so server-side derivation has no Node-safe cropper, while `encodeRgbPng()` in `src/server/comfyui-ideogram-workflows.ts` only encodes 3-channel RGB.
   *   `ComfyUiClient.inspectCapabilities()` probes only core Ideogram nodes; BiRefNet custom node packs vary in class name, input ports, and output slots, and `getJobStatus()` reads the first output entry non-deterministically.
   *   `buildIdeogramEditWorkflow()` defaults `keepSourceResolution = snapback.enabled` (`true`), which warps target dimensions to match a small reference crop unless `operation: 'remix'` (or `snapback: false`) is enforced.
3. **Missing `costume` ground-truth boxes and inverted target semantics:** `evals-fixtures/manifests/harvest-phase1-manifest.json` contains zero `costume` `groundTruthBoxes` (only `character` and `text` boxes exist). Evaluating `costume` transfer requires garment-only bounding boxes (tighter than enclosing character boxes) plus an enclosing `wearerBBox` so `wearer_face_bleed` can check whether the original wearer's face leaked into the target render.
4. **VRAM thrashing, LFS copyright risk, and offline inspection gaps in `/evals`:**
   *   Existing `vram-two-phase` in `IdeogramEvalsStore` still interleaves LLM, ComfyUI, and audit calls per trial, which risks OOMs across four distinct model footprints (`qwen4:latest`, ComfyUI BiRefNet, ComfyUI Ideogram 4.6, and Ollama `d1-omni:2b`).
   *   `extendInteractiveGraceWindow` in `src/server/gpu-lease.ts` keeps `isInteractiveLeaseActive()` true for 5 seconds after each GPU call, which would block an undifferentiated eval VRAM-handoff route from unloading weights between waves.
   *   `.gitattributes` tracks `evals-results/**/*.png` in Git LFS, while `harvest-phase1-manifest.json` prohibits committing copyrighted fixture pixels to Git or Git LFS.
   *   `EvalResultsStorage.saveRun()` persists at most one PNG per trial, swallows write errors, and has no HTTP read route to serve persisted PNGs offline after ComfyUI clears outputs.

## Goals

*   **Shared Pixel-Preserving Derivation Engine (`src/server/reference-deriver.ts` + `POST /api/harvest/derive-reference`):** Implement all four pixel-preserving derivation modes (`raw-bbox`, ComfyUI BiRefNet `cutout` alpha-composited onto neutral `#808080` RGB while retaining alpha for auditing, `rerender-edit`, and `rerender-qwen4-ref`) behind one stateless server engine parameterized by `SourceImageResolver` and `ReferenceArtifactStore` adapters so Phase 4A `/evals` and Phase 4A.1 live `visualRefs` hydration share the same derivation logic without coupling live users to eval directories.
*   **Backward-Compatible Mode-Safe Crop Keying:** Extend `HarvestCropRecipe.derivationMode` to `'raw-bbox' | 'cutout' | 'rerender-edit' | 'rerender-qwen4-ref'` and `recipeVersion: 1 | 2` so `v2` `computeCropKey()` includes `derivationMode` and `derivationSpecHash` while `v1` `raw-bbox` keys remain byte-for-byte compatible with existing Harvest IndexedDB data.
*   **ComfyUI BiRefNet Auto-Discovery & Fail-Closed Degradation:** Probe ComfyUI `/object_info` against an ordered BiRefNet adapter table (`RMBG` and `BiRefNetUltraV2`, plus optional `COMFYUI_BIREFNET_NODE` and `COMFYUI_BIREFNET_MODEL` `.env` overrides), resolve outputs by explicit `SaveImage` node ID, and mark `cutout` trials `skipped` with structured diagnostics when no supported BiRefNet node is installed.
*   **Dedicated Phase 4A Shootout Manifest:** Add `evals-fixtures/manifests/harvest-phase4a-reference-manifest.json` (`manifestKind: 'reference-fidelity-v1'`) declaring garment-only `costume` boxes (with enclosing `wearerBBox`) and stratified clean vs. occluded `character` boxes referencing existing `evals-fixtures/` `fixtureId` + SHA-256 hashes (leaving `harvest-phase1-manifest.json` and pinned Phase 1 baselines untouched), plus an offline authoring prompt template in `evals-fixtures/README.md`.
*   **5-Wave VRAM-Batched `/evals` Runner (`reference-fidelity` track):**
    *   Execute in five sequential runtime-homogeneous waves: Wave 1 CPU `raw-bbox` crops → Wave 2 Ollama `qwen4:latest` standalone prompt extractions (then `keep_alive: 0` unload) → Wave 3 ComfyUI BiRefNet cutouts (then `POST /free`) → Wave 4 ComfyUI Ideogram 4.6 derivations, `ReferenceMultiLatent` shootout renders, and `no-ref` control renders (then `POST /free`) → Wave 5 CPU alpha-masked OKLab diagnostics and Ollama `d1-omni:2b` probes.
    *   Partition GPU lease ownership (`'interactive'` vs. `{ kind: 'eval', runId }`) in `src/server/gpu-lease.ts` so wave-boundary unloads are never blocked by the runner's own grace window while still yielding to external studio sessions.
    *   Cache derived plates once per canonical `cacheKey` (`sha256(sourceHash, bbox, paddingPct, mode, backdropHex, derivationSeed, promptHash)`) in gitignored `evals-fixtures/.derived-cache/`.
    *   Support standalone Wave 5 re-scoring over persisted runs without re-running Wave 4 ComfyUI renders.
*   **Calibrated Multi-Image `d1-omni:2b` Probes, OKLab Diagnostics & 5-Column Human Inspection:**
    *   Score visual identity via native 2-image Ollama `/v1/systemone` calls (`noul` ∈ `[0, 1]` yes-probability; `<= 896` text tokens) using `[sourceCrop, targetBBoxCrop]` (plus `[wearerSourceCrop, targetBBoxCrop]` for `costume` `wearer_face_bleed`), reporting explicit identity lift over the `no-ref` T2I control.
    *   Score background bleed and framing bleed via single-image `/v1/systemone` probes (`1 - noul` inverted polarity).
    *   Report alpha-masked per-bbox OKLab chroma-only `(a*, b*)` and full ΔE drift as unscored `kind: 'info'` diagnostics.
    *   Persist shootout render PNGs incrementally per trial (never leaking copyrighted fixture crops into LFS-tracked `evals-results/`) and render an offline-capable **5-column side-by-side comparison matrix** (`no-ref | raw-bbox | cutout | rerender-edit | rerender-qwen4-ref`, each cell stacking Source Crop, Derived Plate, and Target Render) in `/evals`.
*   **Offline Testability & Bundle Isolation:** Keep `evals.html` isolated from Harvest client stores and WebGPU modules, inject `evalsResultsDir` / `derivedCacheDir` into `IdeogramServerOptions`, and verify all four derivation paths, BiRefNet adapter probing, 5-wave ordering, OKLab math, and UI accessibility with unit and Playwright tests using synthetic PNGs.

## Non-Goals

*   **Live `visualRefs` Generation Wiring:** Wiring promoted `visualRefs` into live `ReferenceMultiLatent` attachments on `/canvas-pro`, `/boards`, and `/boards-pro` is deferred to **Phase 4A.1** once Phase 4A data selects the default derivation mode.
*   **Multi-Image Ontology Clustering:** Curating multi-image sets, clustering evals, and `/harvest` clustering refinements are deferred to **Phase 4B**.
*   **`location` & `composition` Object Removal:** Background removal does not apply to `location` or `composition`; a future "remove objects" cleanup pass for `location` is tracked under `## Future Improvements`.
*   **Blind Pixel-Less `rerender-qwen4-t2i`:** Discarding source pixels is out of scope; both `character` and `costume` isolation passes preserve source pixels.
*   **Committing Copyrighted Fixture Pixels to Git / Git LFS:** Source fixture images and derived `raw-bbox` / `cutout` crops remain gitignored locally and are never written into LFS-tracked `evals-results/`.

## Open Questions

None.

## Critical User Journeys (CUJs)

### CUJ 1: Run the 5-Column `ReferenceMultiLatent` Shootout Without VRAM OOMs
*   **Given**: Local Ollama (`qwen4:latest`, `d1-omni:2b`) and ComfyUI (Ideogram 4.6 Dev + `ReferenceMultiLatent` + BiRefNet with `birefnet.safetensor`) are running, and local `evals-fixtures/` images match `harvest-phase4a-reference-manifest.json`.
*   **When**: The user opens `/evals`, selects the **Reference Fidelity** track (`reference-fidelity`), chooses `Smoke (n=1, k=1)` (1 trial per case, `pass^1` target — default for this track), and clicks **Run Selected Suites**.
*   **Then**:
    *   The runner executes Waves 1–5 sequentially (CPU crops → Ollama `qwen4` → unload → ComfyUI BiRefNet → unload → ComfyUI Ideogram 4.6 derivations + `ReferenceMultiLatent` shootout renders + `no-ref` control → unload → CPU OKLab + Ollama `d1-omni:2b`), displaying active wave progress in `/evals`.
    *   Each model footprint loads at most once; derived plates are cached in gitignored `evals-fixtures/.derived-cache/` and generated shootout renders persist incrementally per trial.
    *   Every trial records `d1-omni:2b` identity/bleed scores, identity lift vs. `no-ref`, unscored OKLab chroma + full ΔE diagnostics, and per-phase timing/lineage.

### CUJ 2: Inspect Side-by-Side Derivation Plates & Target Renders Offline (and Re-Score Without Re-Rendering)
*   **Given**: A `reference-fidelity` shootout run has completed and ComfyUI has since been restarted or cleared its output folder.
*   **When**: The user opens the completed run in `/evals` (and optionally clicks **Re-score run** after updating probe weights or bringing `d1-omni:2b` back online).
*   **Then**:
    *   `/evals` renders a **5-column side-by-side comparison matrix** (`no-ref | raw-bbox | cutout | rerender-edit | rerender-qwen4-ref`) per `(asset, target scene, seed)`.
    *   Each cell stacks the Source Crop, the exact Derived RGB Plate sent to `ReferenceMultiLatent` (served from `/api/evals/derived-cache/...`), and the Final Render (served from `/api/evals/runs/:runId/files/:fileName`), together with `noul` scores, `no-ref` identity lift, OKLab chroma drift, and expandable lineage metadata (resolved BiRefNet node, `qwen4` prompt, phase durations).
    *   Clicking **Re-score run** re-executes Wave 5 directly against the persisted disk artifacts without re-invoking ComfyUI.

### CUJ 3: Graceful Degradation When ComfyUI BiRefNet Is Missing
*   **Given**: Local ComfyUI has Ideogram 4.6 Dev and `ReferenceMultiLatent`, but no supported BiRefNet custom node is installed (or `COMFYUI_BIREFNET_NODE` points to an absent class).
*   **When**: The user opens `/evals` on the `reference-fidelity` track and runs the shootout.
*   **Then**: Capability preflight displays a non-blocking warning naming the probed BiRefNet adapters and `.env` override. During execution, `cutout` trials are recorded as `skipped` with an explicit capability reason, while `no-ref`, `raw-bbox`, `rerender-edit`, and `rerender-qwen4-ref` run and score normally.

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### 1. High-Level Architecture & 5-Wave Data Flow

Phase 4A separates **shared stateless reference derivation** (reused verbatim by Phase 4A.1 live `visualRefs`) from **eval caching, orchestration, and scoring** (isolated to `/evals`). All GPU work executes in five runtime-homogeneous waves so each model loads at most once per shootout run.

```text
Browser (/evals — SSR-safe, zero Harvest client-store/WebGPU imports)
  ideogram-evals-app.ts
    ├── ideogram-evals-ref-panel.ts        (pure Lit TemplateResult helpers: 5-column comparison matrix + capability banner)
    └── reference-fidelity-eval-runner.ts  (5-wave orchestrator + incremental persistence + standalone Wave 5 re-score)
          │
          ├─ Wave 1 (CPU)      ──► POST /api/harvest/derive-reference { mode: 'raw-bbox' }
          │                          └─ png-codec.ts (alpha-safe crop) ─► evals-fixtures/.derived-cache/
          │
          ├─ Wave 2 (Ollama)   ──► POST /api/harvest/derive-reference { mode: 'rerender-qwen4-ref', stage: 'prompt-only' }
          │                          └─ qwen4:latest standalone prompt extraction ─► returned & cached in meta.json
          │                    ──► POST /api/evals/vram-handoff { target: 'ollama-unload', evalRunId } (POST /api/generate keep_alive: 0)
          │
          ├─ Wave 3 (ComfyUI)  ──► POST /api/harvest/derive-reference { mode: 'cutout' }
          │                          └─ ComfyUiClient BiRefNet adapter ─► rgba.png + #808080 rgb.png ─► .derived-cache/
          │                    ──► POST /api/evals/vram-handoff { target: 'comfy-free', evalRunId } (POST /free)
          │
          ├─ Wave 4 (ComfyUI)  ──► POST /api/harvest/derive-reference { mode: 'rerender-edit' | 'rerender-qwen4-ref', stage: 'render-only', extractedPrompt }
          │                          └─ Ideogram 4.6 ReferenceMultiLatent (operation: 'remix', 1024x1024) ─► .derived-cache/
          │                    ──► POST /api/generate (operation: 'remix' with derived RGB plate, or 'generate' for no-ref)
          │                          └─ POST /api/evals/runs/:runId/artifacts (incremental render PNG write to <runDir>/trials/)
          │                    ──► POST /api/evals/vram-handoff { target: 'comfy-free', evalRunId } (POST /free)
          │
          └─ Wave 5 (CPU + d1) ──► POST /api/evals/reference-probe { sourceCacheKey, wearerCacheKey?, runId, renderFileName, targetBBox, entityKind }
                                     ├─ Server reads cached source rgba/rgb + persisted render PNG locally (no 16 MB browser round-trip)
                                     ├─ Alpha-masked per-bbox OKLab chroma (a*,b*) + full ΔE (src/harvest/oklab-color.ts)
                                     └─ Ollama /v1/systemone (d1-omni:2b, <= 896 text tok):
                                          • Character identity (2 imgs): [sourceCrop, targetBBoxCrop (+10% margin)]
                                          • Costume fidelity (2 imgs):   [garmentCrop, targetBBoxCrop (+10% margin)]
                                          • Costume face bleed (2 imgs): [wearerCrop, targetBBoxCrop (+10% margin)] (1 - noul)
                                          • Bleed checks (1 img):        background_bleed, framing_bleed on full render (1 - noul)
```

### 2. Shared Derivation Contracts, Canonical Cache Key & Mode-Safe Crop Keying

*   **`src/schema/harvest-types.ts` (SSR-safe contracts):**
    *   Export `ReferenceDerivationMode = 'raw-bbox' | 'cutout' | 'rerender-edit' | 'rerender-qwen4-ref'` and update `HarvestCropRecipe` to allow `derivationMode: ReferenceDerivationMode | 'rerender'`, `recipeVersion: 1 | 2`, and optional `derivationSpecHash?: string` (first 12 hex chars of `sha256(backdropHex, derivationSeed, promptHash)`).
    *   Define storage-agnostic `ReferenceDerivationRequest`:
        *   Source: `sourceImageBase64?: string` (8-bit PNG; non-PNG returns HTTP `415`, requiring client-side EXIF-normalized PNG transcoding for Phase 4A.1 JPEG/WebP/AVIF assets) or `fixtureId?: string` (resolved via `SourceImageResolver` for local evals).
        *   Parameters: `bbox: IdeogramBBox`, `paddingPct?: number`, `entityKind: 'character' | 'costume'`, `entityLabel: string`, `sourcePromptJson?: string`, `mode: ReferenceDerivationMode`, `backdropHex?: string` (default `'#808080'`), `seed?: number`, `stage?: 'prompt-only' | 'render-only' | 'full'` (default `'full'`), `extractedPrompt?: IdeogramTextToImageCaption`, `evalRunId?: string`.
        *   Fail-closed rule: when `mode === 'rerender-qwen4-ref'` and `stage === 'render-only'`, `extractedPrompt` is required (HTTP `400` if absent) so Wave 4 never wakes Ollama while ComfyUI is loaded.
    *   Define `ReferenceDerivationResponse`: `{ cacheKey, mode, cropKey, artifactUrl?, rgbBase64?, width, height, backdropHex?, extractedPrompt?, resolvedBiRefNetNode?, resolvedBiRefNetModel?, cacheHit, durationMs }`.
*   **Canonical `cacheKey` & `computeCropKey()` (`src/harvest/crop-quality.ts`):**
    *   Canonical `cacheKey`: `sha256(JSON.stringify({ sourceHash, bbox, paddingPct, mode, backdropHex, derivationSeed, promptHash })).slice(0, 24)` where `promptHash` is `sha256(canonicalJson(extractedPrompt ?? sourcePromptJson ?? ''))`.
    *   `computeCropKey(recipe)`: preserves exact legacy `v1` format (`${sourceContentHash}:${y0}_${x0}_${y1}_${x1}:p${pad}:v1`) when `recipeVersion === 1 && derivationMode === 'raw-bbox'`; emits `${sourceContentHash}:${y0}_${x0}_${y1}_${x1}:p${pad}:m_${derivationMode}${specSuffix}:v2` for `v2` or non-`raw-bbox` recipes.

### 3. Shared Stateless Derivation Engine & PNG Codec (`src/server/png-codec.ts`, `src/server/reference-deriver.ts`)

*   **`src/server/png-codec.ts` (shared pure-Node PNG primitives):** Extracts and generalizes `encodeRgbPng` (previously in `comfyui-ideogram-workflows.ts:695`) and `decodePngToRgb` (previously in `eval-image-auditor.ts`) into one shared 3-/4-channel PNG codec (`decodePngToRgba`, `encodePng(width, height, data, channels: 3 | 4)`, `cropRgbaBBox`, `compositeRgbaOnMatte(rgba, backdropHex = '#808080')` computing `out = round(src * a + bg * (1 - a))` over `backdropHex`). Consumed by `comfyui-ideogram-workflows.ts`, `reference-deriver.ts`, and `eval-image-auditor.ts`.
*   **`src/server/reference-deriver.ts` (stateless core + injected adapters):**
    *   Accepts injected `SourceImageResolver` (`resolve(req) -> { bytes, sourceHash }`) and `ReferenceArtifactStore` (`get(cacheKey)`, `put(cacheKey, artifacts)`, `toUrl(cacheKey, fileName)`). Phase 4A binds `EvalDerivedCacheStore` (`evals-fixtures/.derived-cache/<cacheKey>/`, served at `/api/evals/derived-cache/:cacheKey/:fileName`); Phase 4A.1 can bind a workspace store or inline-bytes mode without altering derivation logic.
    *   **`raw-bbox`:** Decodes PNG via `decodePngToRgba()`, slices `[y_min, x_min, y_max, x_max]` with `paddingPct` matching `renderBBoxCropBlob()`, writes `rgb.png` + `meta.json`.
    *   **`cutout`:** Uploads the `raw-bbox` crop to ComfyUI, runs the resolved BiRefNet adapter workflow, reads the explicit `SaveImage` node ID, retains `rgba.png` (for alpha-masked OKLab), and alpha-composites onto `#808080` to produce `rgb.png`. Fails closed with HTTP `501` (`birefnet_unavailable`) when no supported BiRefNet node is installed.
    *   **`rerender-edit`:** Uploads `raw-bbox` crop to ComfyUI and executes `buildIdeogramEditWorkflow` with `operation: 'remix'` (`snapback: { enabled: false }`, `keepSourceResolution: false`, `1024×1024`) and a studio-isolation Ideogram 4.6 JSON prompt (character: unoccluded full-subject framing on flat `#808080` studio backdrop preserving facial likeness; costume: isolated garment on headless studio form on flat `#808080` backdrop preserving fabric/pattern/cut without wearer face).
    *   **`rerender-qwen4-ref`:** Builds the standalone-element extraction prompt inside `reference-deriver.ts` and calls `OllamaClient` streaming `/api/chat` (`qwen4:latest`, `think: false`, `num_ctx: 8192`, Ideogram 4.6 JSON schema, validated via `validateCaptionPayload()`) during `stage: 'prompt-only'`. During `stage: 'render-only'` (Wave 4), renders `extractedPrompt` conditioned on the `raw-bbox` crop pixels via `buildIdeogramEditWorkflow` (`operation: 'remix'`, `snapback: false`, `1024×1024`).

### 4. ComfyUI BiRefNet Auto-Discovery & Workflow Safety

*   **Targeted BiRefNet adapter table (`src/server/comfyui-cutout-workflows.ts`):** `ComfyUiClient.inspectCapabilities()` probes `GET /object_info/{className}` checking `COMFYUI_BIREFNET_NODE` first if set, then two primary adapters:
    1. **`rmbg` (`RMBG`, ComfyUI-RMBG pack):** Validates `image` input + `model` combo containing `COMFYUI_BIREFNET_MODEL` or `/birefnet/i` (e.g., `birefnet.safetensor`); wires `LoadImage` → `RMBG` → `JoinImageWithAlpha` (if RGB+MASK) or direct RGBA `SaveImage` with explicit `outputNodeId`.
    2. **`birefnet-ultra-v2` (`LayerMask: BiRefNetUltraV2` / `BiRefNetUltraV2`):** Validates `image` input; wires `LoadImage` → `BiRefNetUltraV2` → `SaveImage` with explicit `outputNodeId`.
    *   Additional adapters can be appended to the table in ~15 lines if another pack is installed.
*   **Additive capability fields (`src/schema/ideogram-types.ts`):** Extend `ComfyUiCapabilityStatus` with optional `hasBiRefNetNode?: boolean`, `biRefNetAdapterId?: string | null`, `biRefNetNodeClass?: string | null`, `biRefNetModelName?: string | null`, `biRefNetDiagnostic?: string | null`.
*   **Deterministic output node lookup (`src/server/comfyui-client.ts`):** Add `preferredOutputNodeId?: string` to job polling so BiRefNet workflows read their exact `SaveImage` node ID.
*   **Shootout render lock:** Every downstream `ReferenceMultiLatent` shootout render uses `operation: 'remix'` (`snapback: { enabled: false }`, `keepSourceResolution: false`) with locked target `width`/`height`, target Ideogram 4.6 JSON prompt, and canonical seed across all arms.

### 5. GPU Lease Partitioning & Eval VRAM Handoff (`src/server/gpu-lease.ts`)

*   Partition leases in `src/server/gpu-lease.ts` into `'interactive'` (live studio requests) and `{ kind: 'eval', runId }` (eval runner requests tagged via `evalRunId`).
*   `VisionQueueManager` yields to **both** lease classes (`isAnyGpuLeaseActive()`).
*   Synchronous `POST /api/harvest/derive-reference` uses `acquireInteractiveLease` / `acquireEvalLease` without extending a post-response interactive grace window.
*   `POST /api/evals/vram-handoff` (`{ target: 'ollama-unload' | 'comfy-free', modelName?, evalRunId }`) checks `isExternalInteractiveLeaseActive()` (ignoring the calling `evalRunId`'s own completed grace window once ComfyUI `/queue` is idle). If an external studio session is active, it returns `{ skipped: true, reason: 'interactive_lease_active' }`; otherwise it executes Ollama `POST /api/generate` (`{ model, keep_alive: 0 }`) or ComfyUI `POST /free` (`{ unload_models: true, free_memory: true }`).

### 6. Native Multi-Image `d1-omni:2b` Probes & Alpha-Masked OKLab Diagnostics (`src/server/reference-fidelity-probe.ts`)

*   **Pass-by-reference `POST /api/evals/reference-probe` (`128 KB` JSON body cap):** Accepts `{ sourceCacheKey, wearerCacheKey?, runId, renderFileName, targetBBox, entityKind, entityLabel, sourceSettingSummary, targetSettingSummary }`. The server resolves `rgba.png`/`rgb.png` via `ReferenceDeriver.readCachedArtifact()` and `<renderFileName>` via `EvalResultsStorage.readRunFile()`, and slices `targetBBoxCrop` server-side via `cropRgbaBBox(renderRgba, targetBBox, 0.10)` (+10% context margin to tolerate minor spatial drift during `operation: 'remix'`).
*   **`d1-omni:2b` `/v1/systemone` calls (thin multi-image helper on `OllamaClient`, orchestrated by `reference-fidelity-probe.ts`, `<= 896` text tokens):**
    *   **Character identity (2 images):** `[sourceCrop, targetBBoxCrop]` → `visual_identity` (`noul`).
    *   **Costume garment fidelity (2 images):** `[garmentSourceCrop, targetBBoxCrop]` → `garment_fidelity` (`noul`).
    *   **Costume wearer face bleed (2 images, when `wearerCacheKey` present):** `[wearerSourceCrop, targetBBoxCrop]` → `wearer_face_bleed` (`1 - noul`).
    *   **Background & framing bleed (1 image):** `[fullRenderedTarget]` → `background_bleed` (`1 - noul`) and `framing_bleed` (`1 - noul`).
*   **Alpha-masked per-bbox OKLab drift (CPU, unscored `kind: 'info'` diagnostic in `src/server/eval-image-auditor.ts`):** Zeroes out source pixels with `alpha < 128` before calling `extractOkLabPalette()` from `src/harvest/oklab-color.ts` (avoiding `oklab-color.ts`'s lower `96` threshold), slices `targetBBox` from the rendered target, and computes mean-minimum swatch-centroid `chromaDrift` ($\sqrt{\Delta a^2 + \Delta b^2}$) and `fullDeltaE` ($\sqrt{\Delta L^2 + \Delta a^2 + \Delta b^2}$), returning `null` if either mask/palette is empty.
*   **Composite score (`0–100`, pass threshold `>= 75` when `d1-omni:2b` is available):**
    *   `character`: Visual identity `45` pts + No background bleed `30` pts + No framing bleed `25` pts.
    *   `costume`: Garment fidelity `30` pts + No wearer-face bleed `20` pts (re-weighted to `40 / 30 / 30` if `wearerCacheKey` is absent) + No background bleed `25` pts + No framing bleed `25` pts.
    *   `no-ref` control: scored with the same probes; every reference arm also records `identityLiftVsNoRef = armIdentityNoul - noRefIdentityNoul` as an explicit diagnostic so human reviewers immediately see whether reference conditioning beat pure text.
    *   `skipped` trials (e.g. BiRefNet absent): `status: 'skipped'`, excluded from `trialsN` pass-rate denominator.

### 7. Persistence, Unified `<runDir>` Lifecycle, LFS Safety & `/evals` UI

*   **Gitignored derivation cache (`evals-fixtures/.derived-cache/`):** Excluded from Git and Git LFS tracking by default via `.gitignore`; bounded at `512 MB` LRU eviction on write (plus optional manual purge). Served via `realpath`-contained `GET /api/evals/derived-cache/:cacheKey/:fileName` with `Cross-Origin-Resource-Policy: same-origin`.
*   **Unified `<runDir>` lifecycle (`src/server/eval-results-storage.ts`):**
    *   Add `resolveOrCreateRunDir(runId, startedAt?)`: checks `index.json`, then scans `runs/*_${sanitizeSegment(runId)}` for an existing in-flight directory before creating `${ts}_${sanitizeSegment(runId)}`. Reused by `saveTrialArtifact()`, `saveRun()`, `readRunFile()`, and `deleteRun()` (so cancelled mid-Wave-4 runs clean up cleanly).
    *   `POST /api/evals/runs/:runId/artifacts` writes generated render PNGs incrementally into `<runDir>/trials/<fileName>`, returning `{ persistedToDisk, diskImagePath, error? }` with HTTP `501` on read-only serverless and HTTP `500` on local I/O failure.
    *   `GET /api/evals/runs/:runId/files/:fileName` validates single-segment `:fileName` (no `/`), resolves inside `<runDir>/trials/` with `fs.realpath` containment, and sets `Cross-Origin-Resource-Policy: same-origin`.
*   **Shared body caps (`src/server/node-bridge.ts`, `standalone.ts`, `vite.config.ts`):** Extract `resolveMaxBodyBytes(pathname)` in `node-bridge.ts` consumed by both `standalone.ts` and `vite.config.ts` so dev and production enforce identical caps (`16 MB` on `/api/vision/*`, `/api/harvest/derive-reference`, `/api/evals/runs/:runId/artifacts`; `128 KB` on `/api/ollama/merge-seed`, `/api/evals/reference-probe`, `/api/evals/vram-handoff`).
*   **Dedicated Phase 4A Manifest (`evals-fixtures/manifests/harvest-phase4a-reference-manifest.json`):** Uses `manifestKind: 'reference-fidelity-v1'` (without `manifestVersion: 1` + `fixtures: []`) so `HarvestFixturesStorage.loadAllEntries()` ignores it. Every case declares `fixtureId` (matching `fx-harbor-01`..`07`), `contentHash`, `entityKind`, `bbox`, optional `wearerBBox` (for `costume`), contrasting target Ideogram 4.6 prompt, and `targetBBox`.
*   **`/evals` Reference Fidelity UI (`src/components/ideogram-evals-ref-panel.ts`):** Pure Lit `TemplateResult` helper module (matching `ideogram-evals-harvest-panel.ts`, requiring no `define-evals.ts` edit) using En Reve components (`en-badge`, `en-alert`, `en-button`, `en-table`) and local `ideogram-expandable-image`. Renders BiRefNet capability status, wave progress, standalone **Re-score run** button, and the **5-column side-by-side comparison matrix**.

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: Blind Pixel-Less `rerender-qwen4-t2i` (Qwen4 Prompt Extraction → Pure T2I Reference)
*   **Pros:** Removes all source background pixels and produces a synthetic studio plate without passing the source crop into `ReferenceMultiLatent`.
*   **Cons:** Discards the source image's pixels before generating the reference plate, causing irreversible facial/likeness drift for `character` assets and fabric/pattern/cut drift for `costume` assets.
*   **Reason for Rejection:** Preserving the source pixels of the target element is the primary fidelity requirement for both `character` and `costume` references. Replaced with `rerender-qwen4-ref` (two-step Qwen4 prompt extraction + pixel-conditioned `ReferenceMultiLatent` isolation) so both single-step and two-step rerender workflows preserve source pixels.

### Alternative B: 2-Arm Gated Shootout (`raw-bbox` vs. `cutout`) Only
*   **Pros:** Halves ComfyUI render time and defers `rerender-edit` and `rerender-qwen4-ref` until `raw-bbox` and `cutout` are evaluated.
*   **Cons:** Leaves both single-step edit isolation and two-step Qwen4-guided isolation unmeasured under identical seeds and target prompts, forcing a second benchmark and engineering cycle before Phase 4A.1 defaults can be locked.
*   **Reason for Rejection:** Running all four pixel-preserving arms plus the `no-ref` control in one controlled, seed-matched shootout amortizes setup cost and produces directly comparable baselines for Phase 4A.1.

### Alternative C: Single-Image Side-by-Side Diptych for `d1-omni:2b` Visual Identity Probing
*   **Pros:** Works even if a decision model only accepts one image per request.
*   **Cons:** Halves horizontal pixel resolution per panel, adds extra server-side compositing/labeling complexity, and is unnecessary when multi-image input is supported natively.
*   **Reason for Rejection:** Verified on the [Ollama `d1-omni:2b` model card](https://ollama.com/library/d1-omni:2b) that `d1-omni:2b` natively supports multiple images per `/v1/systemone` state (`images: [sourceCrop, targetBBoxCrop]`, tiling large frames with a `<= 896` text-token budget).

### Alternative D: Per-Trial Execution via Existing `vram-two-phase` Loop in `IdeogramEvalsStore`
*   **Pros:** Reuses `IdeogramEvalsStore`'s existing work queue without writing a dedicated Phase 4A runner.
*   **Cons:** `vram-two-phase` only reorders LLM vs. static work and still executes LLM → ComfyUI → audit per trial, causing repeated cross-daemon model swaps and OOM risk across four distinct model footprints (`qwen4`, BiRefNet, Ideogram 4.6, `d1-omni:2b`).
*   **Reason for Rejection:** Replaced with a dedicated 5-wave VRAM-batched runner with explicit eval-only phase-boundary unloads so each model loads at most once per run.

### Alternative E: Passing Raw RGBA BiRefNet Cutouts Directly to ComfyUI `LoadImage`
*   **Pros:** Avoids explicit RGB matte compositing.
*   **Cons:** `buildIdeogramEditWorkflow` only wires `LoadImage` output slot `0` (`IMAGE`, 3-channel RGB) into `ResizeImageMaskNode` → `ReferenceMultiLatent` → FLUX.2 VAE, silently discarding alpha and exposing either un-premultiplied original background pixels or `#000000` black voids.
*   **Reason for Rejection:** Replaced with explicit alpha-compositing onto deterministic neutral `#808080` RGB for `ReferenceMultiLatent` while retaining `rgba.png` for alpha-masked OKLab auditing.

### Alternative F: Persisting Derived Fixture Crops Inside LFS-Tracked `evals-results/`
*   **Pros:** Keeps all trial images under one directory.
*   **Cons:** `.gitattributes` tracks `evals-results/**/*.png` in Git LFS, while `harvest-phase1-manifest.json` prohibits committing copyrighted fixture pixels to Git or Git LFS; also bloats single-POST JSON payloads.
*   **Reason for Rejection:** Replaced with gitignored `evals-fixtures/.derived-cache/` for all fixture-derived plates and incremental per-trial persistence for generated shootout renders only.

--------------------------------------------------------------------------------

## Risks & Mitigations

*   **Browser-Orchestrated Mid-Wave Reload or Cancellation:** A tab reload or navigation mid-run abandons the client loop. *Mitigation:* Derived plates are content-addressed in `.derived-cache/` and Wave 4 renders persist incrementally per trial; re-running skips already-cached derivations, Wave 5 can be re-triggered standalone on any persisted `runId`, and `deleteRun()` removes partial `<runDir>` folders on manual delete.
*   **Cross-Daemon VRAM Contention or OOM:** Running four model footprints sequentially on one GPU risks OOM if weights linger. *Mitigation:* Partitioned `'eval'` leases in `gpu-lease.ts` allow `POST /api/evals/vram-handoff` to unload Ollama (`keep_alive: 0`) and ComfyUI (`POST /free`) between waves whenever no external `'interactive'` lease is active, while keeping `VisionQueueManager` paused.
*   **BiRefNet Custom-Node Variance or Mask Failure:** Installed BiRefNet nodes may be absent or produce empty/inverted alpha masks. *Mitigation:* `/object_info` probing fails closed (`cutout` marked `skipped` with diagnostic); empty foreground masks return `null` OKLab drift rather than `NaN` and are visually exposed in the 5-column inspection matrix.
*   **`d1-omni:2b` Unavailability or Weak Separation:** `d1-omni:2b` may be offline or score `no-ref` renders high from text alone. *Mitigation:* Probe returns `{ available: false }` cleanly (preserving renders and OKLab diagnostics for human inspection and later Wave 5 **Re-score run**), and every arm reports explicit `identityLiftVsNoRef` against the `no-ref` control.
*   **`.derived-cache/` Disk Growth:** Repeated runs across seeds/modes accumulate PNGs on local disk. *Mitigation:* Enforce a `512 MB` LRU cap inside `EvalDerivedCacheStore` on write, evicting oldest cache keys automatically.
*   **Hosted / Serverless (Netlify) Deployments:** Local ComfyUI, local Ollama, and writable local disk are unavailable in hosted Netlify Functions. *Mitigation:* All Phase 4A GPU and local-disk routes fail closed with HTTP `501` (`local_runtime_required`) when local daemons or writable storage are absent.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Copyright Compliance:**
    *   Explicit per-route guard mapping:
        *   `POST /api/harvest/derive-reference`: `isCrossSiteVisionRequest` (same-origin/loopback CSRF guard), `16 MB` body cap, `hasValidRasterImageMagicBytes` (HTTP `415` on non-PNG), `acquireEvalLease` / `acquireInteractiveLease`.
        *   `POST /api/evals/reference-probe`: `isCrossSiteVisionRequest`, `128 KB` body cap, `acquireEvalLease`, `realpath`-contained local artifact reads.
        *   `POST /api/evals/vram-handoff`: `isCrossSiteVisionRequest`, `128 KB` body cap, checks `!isExternalInteractiveLeaseActive()`.
        *   `POST /api/evals/runs/:runId/artifacts`: `isCrossSiteVisionRequest`, `16 MB` body cap, `hasValidRasterImageMagicBytes` (PNG only), single-segment `:fileName` under `<runDir>/trials/`.
        *   `GET /api/evals/runs/:runId/files/:fileName` & `GET /api/evals/derived-cache/:cacheKey/:fileName`: `fs.realpath` root containment + `Cross-Origin-Resource-Policy: same-origin`.
        *   `GET /api/evals/reference-manifest`: read-only local manifest + `HarvestFixturesStorage` availability check.
    *   `evals-fixtures/.derived-cache/` is listed in `.gitignore` so copyrighted fixture crops are excluded from Git and Git LFS tracking by default.
*   **Performance, VRAM & Latency:**
    *   Every GPU route acquires an `'interactive'` or `'eval'` lease so background Harvest `VisionQueueManager` jobs defer until the lease expires.
    *   Derived reference plates are cached once per canonical `cacheKey` (`sha256(sourceHash, bbox, paddingPct, mode, backdropHex, derivationSeed, promptHash)`) outside the trial loop.
    *   Default preset is `Smoke (n=1, k=1)` (1 trial per case, `pass^1` target). On a representative 6-case manifest (`6 × 5 = 30` shootout renders + `6 × 2 = 12` rerender derivations = `42` Ideogram 4.6 passes, ~15 s/pass on a single 24 GB GPU), Wave 4 dominates runtime (~10–12 minutes on cold cache, ~7 minutes on warm `.derived-cache/`).
*   **Backward Compatibility & Bundle Isolation:**
    *   Zero IndexedDB `DB_VERSION` bumps (`ideogram-studio-workspace` stays `2`, `ideogram-harvest-v1` stays `2`).
    *   `computeCropKey()` preserves byte-for-byte `v1` keys for `recipeVersion === 1 && derivationMode === 'raw-bbox'`.
    *   All new `EvalTrialRecord`, `EvalRunRecord`, and `ComfyUiCapabilityStatus` fields are additive and optional so historical `evals-results/` manifests and baselines load without migration.
    *   `evals.html` remains isolated from `pasteboard-gpu-plane`, `ideogram-pasteboard-stage`, `ideogram-harvest-store`, `harvest-storage`, and `fflate` (verified by `tests/unit/harvest-phase2e-bundle-and-enreve.test.ts`).

--------------------------------------------------------------------------------

## Additional Resources

*   [Harvest Phase 1 Design Spec](./harvest-phase1-vision-evals.md)
*   [Harvest Phase 3A Design Spec](./harvest-phase3a-elements-registry-and-provenance.md)
*   [Harvest Phase 3B Design Spec](./harvest-phase3b-llm-seed-merge-and-propagation.md)
*   [Ollama `d1-omni:2b` model card](https://ollama.com/library/d1-omni:2b)

## Future Improvements

*   **Phase 4A.1 — Live `visualRefs` Wiring:** Hydrate promoted `character`, `costume`, `location`, and `composition` `visualRefs` into live `ReferenceMultiLatent` attachments across `/canvas-pro`, `/boards`, and `/boards-pro` using the winning derivation mode from Phase 4A over `POST /api/harvest/derive-reference`.
*   **Phase 4B — Curated Multi-Image Ontology Clustering:** Curate multi-image fixture sets, run clustering evals, and land `/harvest` clustering refinements.
*   **Location Object-Removal Cleanup:** Add a dedicated "remove foreground objects" cleanup derivation pass for `location` seeds so cluttered rooms/streets become reusable clean backgrounds.
*   **Combined Multi-Reference Shootouts:** Extend the Phase 4A suite with simultaneous `character + costume` multi-reference cases once single-reference defaults are pinned.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Implementation is partitioned into three independently buildable and testable batches.

### Batch 1 — Shared Contracts, Crop Keying, PNG Codec & OKLab Diagnostics

#### 1. `./.gitignore` (Modify)
*   **Type / Scope**: Git ignore configuration.
*   **Proposed Changes**: Add `evals-fixtures/.derived-cache/` directly beneath `evals-fixtures/images/` so locally cached `raw-bbox`, `cutout`, `rerender-edit`, and `rerender-qwen4-ref` plates are excluded from Git and Git LFS tracking by default.

#### 2. `./.env.example` (Modify)
*   **Type / Scope**: Environment configuration documentation.
*   **Proposed Changes**: Add uncommented `COMFYUI_BIREFNET_NODE=` and `COMFYUI_BIREFNET_MODEL=birefnet.safetensor` entries in the ComfyUI block for optional BiRefNet auto-discovery overrides.

#### 3. `./src/schema/ideogram-types.ts` (Modify)
*   **Type / Scope**: Shared SSR-safe Ideogram/ComfyUI types.
*   **Proposed Changes**: Extend `ComfyUiCapabilityStatus` additively with optional `hasBiRefNetNode?: boolean`, `biRefNetAdapterId?: string | null`, `biRefNetNodeClass?: string | null`, `biRefNetModelName?: string | null`, and `biRefNetDiagnostic?: string | null`.

#### 4. `./src/schema/harvest-types.ts` (Modify)
*   **Type / Scope**: Shared SSR-safe Harvest & Phase 4A contracts.
*   **Proposed Changes**:
    *   Export `ReferenceDerivationMode = 'raw-bbox' | 'cutout' | 'rerender-edit' | 'rerender-qwen4-ref'` and update `HarvestCropRecipe` to allow `derivationMode: ReferenceDerivationMode | 'rerender'`, `recipeVersion: 1 | 2`, and optional `derivationSpecHash?: string`.
    *   Export `ReferenceDerivationRequest` (including `stage?: 'prompt-only' | 'render-only' | 'full'`, `extractedPrompt?`, `evalRunId?`), `ReferenceDerivationResponse`, `ReferenceFidelityManifestCase` (including `fixtureId`, `contentHash`, `bbox`, optional `wearerBBox`, `targetPrompt`, `targetBBox`), `ReferenceFidelityManifest` (`manifestKind: 'reference-fidelity-v1'`), `ReferenceFidelityProbeRequest`, `ReferenceFidelityProbeResult`, and `ReferenceFidelityAuditMetrics`.

#### 5. `./src/harvest/crop-quality.ts` (Modify)
*   **Type / Scope**: Shared SSR-safe crop keying and quality grading.
*   **Proposed Changes**: Update `computeCropKey(recipe)` so `recipeVersion === 1 && recipe.derivationMode === 'raw-bbox'` preserves `${sourceContentHash}:${y0}_${x0}_${y1}_${x1}:p${pad}:v1`, while `v2` or non-`raw-bbox` recipes emit `${sourceContentHash}:${y0}_${x0}_${y1}_${x1}:p${pad}:m_${mode}${specHash ? `_${specHash}` : ''}:v2`. Add `buildDerivationCropRecipe()` helper for constructing `v2` recipes.

#### 6. `./src/server/png-codec.ts` (Create) & `./src/server/comfyui-ideogram-workflows.ts` (Modify)
*   **Type / Scope**: Shared pure-Node 3-/4-channel PNG codec and crop/matte helpers.
*   **Proposed Changes**:
    *   Create `src/server/png-codec.ts` exporting `decodePngToRgba(bytes)`, `encodePng(width, height, data, channels: 3 | 4)`, `encodeRgbPng(width, height, rgb)` (re-exported), `cropRgbaBBox(image, bbox, paddingPct)` (matching `renderBBoxCropBlob()` math), and `compositeRgbaOnMatte(rgba, backdropHex = '#808080')` returning alpha-composited 3-channel RGB bytes (`out = round(src * a + bg * (1 - a))`).
    *   Update `src/server/comfyui-ideogram-workflows.ts` to import `encodeRgbPng` from `./png-codec.js` instead of duplicating PNG framing logic.

#### 7. `./src/server/eval-image-auditor.ts` (Modify)
*   **Type / Scope**: Server-side image and OKLab color auditor.
*   **Proposed Changes**:
    *   Delegate `decodePngToRgb` to `decodePngToRgba` from `./png-codec.js`.
    *   Add `computeMaskedOkLabDrift(sourceRgba, targetRgba, targetBBox)` reusing `srgbToOkLab` and `extractOkLabPalette` from `src/harvest/oklab-color.ts`: zeroes alpha on source pixels with `alpha < 128` before palette extraction, slices `targetBBox` from `targetRgba`, computes mean-minimum swatch-centroid `chromaDrift` ($\sqrt{\Delta a^2 + \Delta b^2}$) and `fullDeltaE` ($\sqrt{\Delta L^2 + \Delta a^2 + \Delta b^2}$), and returns `null` values on empty masks.

*   **Batch 1 Checkpoint:** `npm run typecheck && npx vitest run tests/unit/comfyui-and-evals.test.ts`

---

### Batch 2 — Server Derivation Engine, BiRefNet Discovery, GPU Lease, Probes & Routes

#### 8. `./src/server/gpu-lease.ts` (Modify)
*   **Type / Scope**: Server-side GPU lease coordinator.
*   **Proposed Changes**: Partition lease ownership into `'interactive'` and `{ kind: 'eval', runId }` (`acquireEvalLease`, `isAnyGpuLeaseActive`, `isExternalInteractiveLeaseActive`). `VisionQueueManager` checks `isAnyGpuLeaseActive()`; `POST /api/evals/vram-handoff` checks `isExternalInteractiveLeaseActive()` so an eval runner never self-blocks on its own completed wave grace window.

#### 9. `./src/server/comfyui-cutout-workflows.ts` (Create) & `./src/server/comfyui-client.ts` (Modify)
*   **Type / Scope**: ComfyUI BiRefNet adapter registry, workflow builder, and client methods.
*   **Proposed Changes**:
    *   Create `src/server/comfyui-cutout-workflows.ts` with an extensible adapter interface implementing the two primary packs (`rmbg` → `RMBG`, `birefnet-ultra-v2` → `LayerMask: BiRefNetUltraV2` / `BiRefNetUltraV2`, plus `COMFYUI_BIREFNET_NODE` / `COMFYUI_BIREFNET_MODEL` overrides) and exporting `probeBiRefNetCapability(fetchNodeInfo, envOverrides)` returning `{ hasBiRefNetNode, adapterId, nodeClass, modelName, diagnostic }`.
    *   Update `src/server/comfyui-client.ts` to populate BiRefNet capability fields inside `inspectCapabilities()`, support `preferredOutputNodeId?: string` during job polling, add `runBiRefNetCutout(pngBytes, options, signal)`, and add `freeMemory(signal)` (`POST /free` with `{ unload_models: true, free_memory: true }`).

#### 10. `./src/server/ollama-client.ts` (Modify) & `./src/server/reference-fidelity-probe.ts` (Create)
*   **Type / Scope**: Thin Ollama transport primitives and dedicated Phase 4A probe orchestrator.
*   **Proposed Changes**:
    *   In `src/server/ollama-client.ts`, add only two thin transport primitives: `unloadModel(modelName, signal)` (`POST /api/generate` with `{ model: modelName, keep_alive: 0 }`) and a generic multi-image `callSystemOne(params, signal)` helper supporting `images: readonly string[]`.
    *   Create `src/server/reference-fidelity-probe.ts` implementing `runReferenceFidelityProbe(request, deps, signal)`: resolves source/wearer crops via `ReferenceDeriver.readCachedArtifact()` and render PNG via `EvalResultsStorage.readRunFile()`, slices `targetBBoxCrop` with `+10%` margin via `cropRgbaBBox()`, runs `computeMaskedOkLabDrift()`, executes native 2-image (`visual_identity` or `garment_fidelity` + `wearer_face_bleed`) and 1-image (`background_bleed`, `framing_bleed`) `d1-omni:2b` calls via `ollamaClient.callSystemOne()`, and returns `{ available: false }` cleanly when `d1-omni:2b` is unreachable.

#### 11. `./src/server/reference-deriver.ts` (Create)
*   **Type / Scope**: Shared stateless server reference-derivation engine (reused by Phase 4A and Phase 4A.1).
*   **Proposed Changes**:
    *   Implement `ReferenceDeriver` parameterized by `SourceImageResolver`, `ReferenceArtifactStore`, `comfyClient`, and `ollamaClient` (zero hardcoded `evals-fixtures/` paths in the core engine).
    *   Implement `EvalDerivedCacheStore` (local disk adapter under `derivedCacheDir` with `512 MB` LRU cap and `fs.realpath` containment).
    *   Compute canonical `cacheKey = sha256(sourceHash, bbox, paddingPct, mode, backdropHex, derivationSeed, promptHash).slice(0, 24)`.
    *   Support `raw-bbox`, `cutout` (BiRefNet + `#808080` matte; HTTP `501` when BiRefNet absent), `rerender-edit` (`operation: 'remix'`, `snapback: false`, `1024×1024`), and `rerender-qwen4-ref` (`stage: 'prompt-only'` building the standalone prompt via `qwen4:latest`, `stage: 'render-only'` requiring `extractedPrompt` and returning HTTP `400` if omitted). Return HTTP `415` on non-PNG bytes.

#### 12. `./src/server/eval-results-storage.ts` (Modify)
*   **Type / Scope**: Server-side `evals-results/` persistence module.
*   **Proposed Changes**:
    *   Add `resolveOrCreateRunDir(runId, startedAt?)` shared by `saveTrialArtifact()`, `saveRun()`, `readRunFile()`, and `deleteRun()` so incremental Wave 4 writes and final `saveRun()` target the exact same `<runDir>` and partial runs clean up on delete.
    *   Add `saveTrialArtifact(runId, fileName, pngBytes, startedAt?)` writing single-segment `:fileName` under `<runDir>/trials/` and returning `{ persistedToDisk, diskImagePath, error? }`.
    *   Add `readRunFile(runId, fileName)` resolving single-segment `:fileName` inside `<runDir>/trials/` with `fs.realpath` containment.

#### 13. `./src/server/node-bridge.ts` (Modify), `./src/server/api-handler.ts` (Modify), `./src/server/standalone.ts` (Modify), `./vite.config.ts` (Modify)
*   **Type / Scope**: Shared body-cap helper and HTTP route registration across dev and standalone Node hosts.
*   **Proposed Changes**:
    *   Export `resolveMaxBodyBytes(pathname)` in `src/server/node-bridge.ts` and consume it in both `src/server/standalone.ts` and `./vite.config.ts`.
    *   Add optional `evalsResultsDir?: string` and `derivedCacheDir?: string` to `IdeogramServerOptions` (`api-handler.ts`).
    *   Register and guard routes per `## Non-Functional Requirements`: `POST /api/harvest/derive-reference`, `POST /api/evals/reference-probe`, `POST /api/evals/vram-handoff`, `POST /api/evals/runs/:runId/artifacts`, `GET /api/evals/runs/:runId/files/:fileName`, `GET /api/evals/derived-cache/:cacheKey/:fileName`, and `GET /api/evals/reference-manifest`.

*   **Batch 2 Checkpoint:** `npm run typecheck && npx vitest run tests/unit/harvest-phase4a-reference-fidelity.test.ts` (server derivation, BiRefNet probe, lease handoff, storage, and OKLab tests).

---

### Batch 3 — Phase 4A Manifest, 5-Wave Runner, `/evals` UI, Docs & Full Verification

#### 14. `./evals-fixtures/manifests/harvest-phase4a-reference-manifest.json` (Create) & `./evals-fixtures/README.md` (Create or Modify)
*   **Type / Scope**: Phase 4A shootout fixture manifest and offline garment-box authoring guide.
*   **Proposed Changes**:
    *   Create `harvest-phase4a-reference-manifest.json` (`manifestKind: 'reference-fidelity-v1'`) declaring 4–6 stratified `character` cases and 3–4 garment-only `costume` cases (each with `fixtureId`, `contentHash`, `bbox`, optional `wearerBBox`, contrasting target Ideogram 4.6 prompt, and `targetBBox`).
    *   Document the offline garment-box extraction prompt template in `evals-fixtures/README.md` (keeping authoring-only prompt text out of client bundles).

#### 15. `./src/state/reference-fidelity-eval-suite.ts` (Create) & `./src/state/reference-fidelity-eval-runner.ts` (Create)
*   **Type / Scope**: SSR-safe Phase 4A suite spec, scoring formulas, and 5-wave browser eval runner (zero Harvest client-store imports).
*   **Proposed Changes**:
    *   In `reference-fidelity-eval-suite.ts`, export `REFERENCE_FIDELITY_SUITE_ID = 'reference-fidelity-v1'`, `buildReferenceFidelitySuiteSpec()`, and `scoreReferenceFidelityTrial()` implementing the `character` / `costume` / `no-ref` / `skipped` weights, `1 - noul` bleed inversion, and `identityLiftVsNoRef`.
    *   In `reference-fidelity-eval-runner.ts`, orchestrate:
        *   Wave 1: CPU `raw-bbox` crops (plus wearer crops for `costume`).
        *   Wave 2: `qwen4:latest` `stage: 'prompt-only'` extractions + `POST /api/evals/vram-handoff` (`ollama-unload`).
        *   Wave 3: ComfyUI BiRefNet `cutout` (or `skipped` when absent) + `POST /api/evals/vram-handoff` (`comfy-free`).
        *   Wave 4: `rerender-edit` + `rerender-qwen4-ref` (`stage: 'render-only'`) derivations → locked `operation: 'remix'` shootout renders + `no-ref` control + incremental `POST /api/evals/runs/:runId/artifacts` + `POST /api/evals/vram-handoff` (`comfy-free`).
        *   Wave 5: `POST /api/evals/reference-probe` (also exposed as standalone `rescoreReferenceFidelityRun(run)`).

#### 16. `./src/state/eval-metrics.ts` (Modify) & `./src/state/ideogram-evals-store.ts` (Modify)
*   **Type / Scope**: Eval domain types, suite catalog, and store track dispatch.
*   **Proposed Changes**:
    *   Add `'reference-fidelity'` to `EvalTrackKind`, add optional `referenceFidelityAudit?: ReferenceFidelityAuditMetrics | null` and `derivedRefUrl?: string` on `EvalTrialRecord`, and register `reference-fidelity-v1` in `SEEDED_EVAL_SUITES`.
    *   Update `IdeogramEvalsStore.runActiveSuites()` exclusive track-dispatch guards to include `referenceFidelitySuites`, default preset to `smoke` on `'reference-fidelity'`, load `/api/evals/reference-manifest`, and wire standalone Wave 5 re-scoring.

#### 17. `./src/components/ideogram-evals-ref-panel.ts` (Create) & `./src/components/ideogram-evals-app.ts` (Modify)
*   **Type / Scope**: SSR-safe Lit `TemplateResult` helper module and `/evals` app integration.
*   **Proposed Changes**:
    *   Create `ideogram-evals-ref-panel.ts` as a pure Lit `TemplateResult` helper module (matching `ideogram-evals-harvest-panel.ts`; no `define-evals.ts` edit required) using En Reve components (`en-badge`, `en-alert`, `en-button`, `en-table`) and local `ideogram-expandable-image`.
    *   Add the **Reference Fidelity** track selector in `ideogram-evals-app.ts`, display BiRefNet capability status, wave progress, and **Re-score run** button, and render the **5-column side-by-side comparison matrix** (`no-ref | raw-bbox | cutout | rerender-edit | rerender-qwen4-ref`) per `(asset, target scene, seed)`.

#### 18. `./README.md` (Modify)
*   **Type / Scope**: Repository documentation.
*   **Proposed Changes**: Document `COMFYUI_BIREFNET_NODE` / `COMFYUI_BIREFNET_MODEL`, `POST /api/harvest/derive-reference`, the `reference-fidelity-v1` `/evals` track, and gitignored `evals-fixtures/.derived-cache/`.

#### 19. `./tests/unit/harvest-phase4a-reference-fidelity.test.ts` (Create) & `./tests/e2e/evals-workbench.spec.ts` (Modify)
*   **Type / Scope**: Unit tests and Playwright E2E + accessibility tests.
*   **Proposed Changes**:
    *   Unit tests (offline, synthetic PNGs via `png-codec.ts`, temp `evalsResultsDir` + `derivedCacheDir`, mocked `fetchImpl`):
        *   `computeCropKey` `v1`/`v2` compatibility and `resolveMaxBodyBytes` parity.
        *   `decodePngToRgba`, `cropRgbaBBox`, `#808080` matte compositing, and alpha-masked OKLab chroma/full ΔE (including empty-mask `null` handling).
        *   BiRefNet adapter probing (`RMBG`, `BiRefNetUltraV2`, `.env` override) and fail-closed `skipped` behavior.
        *   `ReferenceDeriver` caching across all 4 modes, HTTP `415` on non-PNG, and Wave 4 fail-closed HTTP `400` when `stage: 'render-only'` lacks `extractedPrompt`.
        *   Partitioned `'eval'` vs. `'interactive'` GPU leases, 5-wave ordering + VRAM handoff calls, native 2-image `d1-omni:2b` probe payloads (`character` vs. `costume` + `wearer_face_bleed`), `identityLiftVsNoRef`, standalone Wave 5 re-scoring, and unified `<runDir>` + `realpath` read route.
    *   Playwright E2E test in `tests/e2e/evals-workbench.spec.ts`: mock `/api/evals/reference-manifest`, `/api/harvest/derive-reference`, `/api/generate`, `/api/jobs/**`, `/api/images/**`, `/api/evals/reference-probe`, `/api/evals/vram-handoff`, `POST /api/evals/runs`, and `POST /api/evals/runs/*/artifacts`; run the `reference-fidelity` track; verify the 5-column side-by-side comparison matrix, `skipped` BiRefNet banner, keyboard navigation across controls, zero SSR hydration errors, and zero `axe-core` violations.

### Verification Plan

1.  **Static Analysis & Typecheck:** `npx biome check` on all created/modified files and `npm run typecheck` (`tsc --noEmit`).
2.  **Production Build (Client + SSR):** `npm run build` (`vite build && vite build --ssr src/server/standalone.ts --outDir dist/ssr`) — run *before* bundle-isolation tests so `dist/client/.vite/manifest.json` is fresh.
3.  **Unit & Bundle-Isolation Tests:**
    *   `npx vitest run tests/unit/harvest-phase4a-reference-fidelity.test.ts tests/unit/comfyui-and-evals.test.ts` (Phase 4A & evals unit coverage).
    *   `npx vitest run tests/unit/harvest-phase2e-bundle-and-enreve.test.ts` (verifies zero Harvest client-store/WebGPU leakage into `evals.html` and En Reve control compliance).
4.  **Browser E2E & Accessibility:** `npx playwright test tests/e2e/evals-workbench.spec.ts` confirming real-browser 5-column comparison rendering, keyboard navigation, zero hydration errors, and zero `axe-core` violations.
5.  **Local Live Benchmark Gate (Post-Implementation):** With local Ollama (`qwen4:latest`, `d1-omni:2b`) and ComfyUI (Ideogram 4.6 Dev + `ReferenceMultiLatent` + BiRefNet `birefnet.safetensor`) online, execute `reference-fidelity-v1` in `/evals`, review the 5-column side-by-side comparison matrix + `identityLiftVsNoRef` separation, and pin `evals-results/baselines/reference-fidelity-v1.baseline.json` before starting Phase 4A.1.

--------------------------------------------------------------------------------

*Drafted with EGM*
