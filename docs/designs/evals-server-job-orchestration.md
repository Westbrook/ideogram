# Server-Side Job Orchestration & Durable Background Queue (`/evals`)

*   **Author:** Westbrook Johnson
*   **Status:** Approved
*   **Date:** 2026-12-28

---

## Overview

The `/evals` workbench evaluates prompt generation, visual asset extraction, seed merging, and reference-image fidelity across local language, vision, and image-diffusion models. Today, the browser tab itself acts as the workflow runner: a tab-resident JavaScript loop steps through each model phase and trial over minutes or hours. Closing the tab, reloading the page, navigating to another studio route (`/canvas-pro`, `/boards-pro`, `/elements`), or letting the browser background-throttle timers interrupts the run and strands active GPU work.

This design moves `/evals` run execution and sequential (FIFO) job queueing onto the local Node server while keeping hosted, stateless Netlify previews explicitly read-only. At submission time, the browser packages browser-computed image measurements and normalized image derivatives, deduplicates them by SHA-256 content hash against the server's staging store, uploads only missing blobs, and enqueues a frozen run specification. From that point forward, the local Node server coordinates single-GPU model waves, checkpoints wave intermediates and trial records on disk, streams live progress over Server-Sent Events (SSE) to any open `/evals` tab, resumes interrupted queues across server restarts without repeating completed work or getting stuck in a crash loop, and sweeps temporary staged measurement plates once runs finish without execution errors.

## The Problem

### Current Practice and Its Limits (State of the Art)

1. **Tab-Bound Browser Execution:** All four active evaluation tracks — Prompt & Render Generation (Suites 1–8), Harvest Extraction (Suites 9–10), Seed-Modifier Merge (Suite 11), and ReferenceMultiLatent Fidelity (Suite 12) — run inside browser memory. Multi-trial (`n=3` or `n=5`) runs regularly span 45 minutes to 8 hours on a single workstation GPU. Any tab close, page refresh, accidental MPA navigation, or OS/browser timer throttling halts the orchestration loop and discards in-memory wave intermediates (such as expanded prompts awaiting later image-rendering or judging phases).
2. **No Multi-Run Queueing:** While a run is active, `/evals` hides the primary run button and blocks submitting additional suites. Developers cannot queue a second or third evaluation suite overnight behind an active run.
3. **Single-Tab Isolation:** Progress state, custom evaluation strategies, prompt overrides, and drag-and-dropped test images live in a single browser tab (`sessionStorage` and in-memory state). Opening `/evals` in a second tab or after a browser reload cannot reattach to live progress across all suites or preview dropped input images.
4. **Competing Local GPU Workloads:** Running background evaluations alongside interactive studio tools or `/harvest` vision jobs on one local GPU risks either deadlocking internal queues or loading multiple large models into VRAM simultaneously, causing out-of-memory (OOM) failures.
5. **Orphaned Downstream Work Across Server Restarts:** Local model daemons (ComfyUI and Ollama) run as separate OS processes. When the Node dev server restarts (for example during code edits), in-flight ComfyUI renders continue running unmonitored, and restarting the evaluation from scratch repeats costly GPU work.

### Objectives & New Approach

*   **Plain-English Objective:** Allow developers to package and submit one or more `/evals` runs from the browser, close or switch tabs freely while the local Node server executes GPU-batched waves sequentially in the background, monitor or control the queue live from any tab, recover cleanly from server restarts, and automatically clean up temporary input plates once runs finish without execution errors.
*   **What Is New:** Instead of executing trial loops in browser state or delegating through loopback HTTP requests, shared isomorphic evaluation scoring and suite metadata are paired with a server-side durable job runner that invokes local model clients directly in-process. Browser-only pixel preprocessing runs once before enqueue into a content-addressed SHA-256 staging folder, transient queue state stays in a gitignored runtime directory separate from Git-tracked benchmark results (`evals-results/`), downstream ComfyUI prompt IDs are persisted before polling so restarts adopt active workflows across all five ComfyUI pipelines, and temporary staged files are reclaimed by stateless reachability sweeps rather than mutable reference counters.
*   **Impact:** Unattended multi-suite and multi-trial (`n=3`, `n=5`) benchmarks finish without requiring a dedicated foreground browser tab, freeing the developer to continue using `/canvas-pro`, `/boards-pro`, and `/elements` or restart the dev server without losing hours of GPU progress. Hosted Netlify deployments also present a clear read-only preview upfront instead of failing mid-action.

### Risks, Cost, Rollout & Success Exams (Heilmeier Summary)

*   **Key Risks & Payoffs:**
    *   *Poison-pill crash loops on auto-resume:* A corrupt input or OOM-triggering step could crash Node repeatedly on startup recovery. Mitigated by recording a per-step attempt counter *before* dispatch and quarantining affected trials after 2 unrecovered crashes (halting the full run only if 3 consecutive step crashes occur), while excluding adoptable ComfyUI prompt reattachments from crash counts.
    *   *GPU self-deadlock or VRAM thrash:* Coordinating the new eval runner with the existing `/harvest` vision queue and interactive studio routes can deadlock if queues wait on their own GPU leases, or OOM if VRAM eviction is skipped. Mitigated by calling vision, LLM, and diffusion clients directly under a unified GPU turn coordinator, waiting for interactive studio leases and external ComfyUI queues to clear, and unloading all resident Ollama models at wave boundaries.
    *   *Disk bloat vs. premature input deletion:* Keeping every 1024px PNG measurement plate forever wastes gigabytes, while deleting files immediately when a trial timed out breaks **Retry N errors** and deleting dropped-fixture previews breaks Trial Inspector in reattached tabs. Mitigated by role-split stateless mark-and-sweep garbage collection that releases upload session leases on commit, unlinks heavy `measure_png8` / `compare_webp512` plates immediately when a run finishes with zero execution errors (`infra_error`, `error`, `cancelled`), retains full retry plates for 24 hours (`2 GiB` LRU cap) when execution errors exist, and keeps one compact WebP preview per dropped fixture (`128 MiB` LRU cap) until run deletion.
*   **Resource & Compute Cost:** Zero new external infrastructure, cloud services, worker-thread loader shims, or native C++ binary dependencies (no Redis, SQLite, `tsx`, or `sharp`). Disk overhead is bounded by the `2 GiB` gitignored staging ceiling (`+ 128 MiB` preview cap) plus existing `evals-results/` benchmark artifacts; checkpoint writes add `< 24 KB` of atomic local metadata I/O per GPU step.
*   **Incremental Delivery Phases (Timeline Structure):** Partitioned into five buildable, independently testable phases: (1) HTTP streaming bridge, PNG8 validation, schema extensions & atomic storage foundation, (2) shared isomorphic domain helpers & SHA-256 content-addressed staging store, (3) GPU arbitration primitives, ComfyUI prompt resumption, direct `EvalExecutionPort` & wave executors across Suites 1–12, (4) `EvalJobOrchestrator`, `LocalEvalRuntime`, SSE/API routes & serverless `501` gate, and (5) `/evals` browser input packager, multi-tab SSE queue strip UI & deterministic Vitest/Playwright verification.
*   **Mid-Term & Final Verification Exams:**
    *   *Mid-term exam (automated unit harness, zero real GPUs):* Deterministic Vitest suite verifying atomic checkpoint writes, session-leased preflight-to-commit staging + immediate clean-run PNG8 reclamation, in-flight ComfyUI `resumePromptId` adoption across render/text/cutout workflows (`POST /prompt` count remains `1` across simulated crash), 2-strike step crash quarantine advancing to the next queued run, GPU lease non-deadlock on Suites 9–10, and cross-site `HTTP 403` + stateless serverless `HTTP 501 { code: 'local_runtime_required' }`.
    *   *Final exam (end-to-end browser + server restart):* Playwright E2E test and local workstation run where Tab A drops local fixture images and enqueues two runs, Tab A closes completely, Tab B opens `/evals` and observes live SSE wave/trial updates and staged WebP image previews, the Node server restarts mid-run and resumes from the last checkpoint to completion, and temporary `measure_png8` blobs are swept once zero execution errors remain (`npm test`, `npm run typecheck`, and `npm run build` all pass).

## Goals

*   **Server-Owned Execution Across All Four `/evals` Tracks:** Execute Suites 1–8 (`generation`, upgraded to model-batched waves with trial PNG persistence), Suites 9–10 (`harvest-extraction`), Suite 11 (`seed-merge`), and Suite 12 (`reference-fidelity`) entirely on the local Node server after enqueue — including server-queued trial retries, Trial Inspector `Generate Image(s)`, Wave 5 rescore, and System 1 sidecar passes (fast binary `YES/NO` tag/rubric adjudication via `d1-omni:2b`).
*   **Concrete FIFO Eval Job Queue:** Support queueing multiple `/evals` jobs sequentially (`MAX_QUEUED_EVAL_JOBS = 8`) using a concrete `EvalQueueJob` record (`jobId`, `kind`, `runId`, `status`, `cursor`, `waveIntermediates`, `pinnedBlobHashes`) stored in a gitignored operational directory.
*   **Origin-Guarded, Fail-Closed Stateless Serverless Boundary:** Enforce `isCrossSiteVisionRequest` (`HTTP 403`) across mutating `/api/evals/*` routes and SSE, return `HTTP 501 { code: 'local_runtime_required' }` across all `/evals` staging, queue, SSE, and run-mutation routes when `enableLocalEvalQueue` is `false` (such as Netlify Functions), and advertise `evalQueueSupported: false` in `/evals` SSR bootstrap so hosted previews enter read-only inspection mode upfront.
*   **3-Phase SHA-256 Content-Addressed Input Staging & Role-Split Cleanup:**
    *   Package browser-computed Stage 0 pixel reports (deterministic Canvas heuristics in [`src/harvest/stage0-pixel-pass.ts`](../../src/harvest/stage0-pixel-pass.ts)), normalized 8-bit non-interlaced PNG measurement plates (`measure_png8`), compact WebP vision/comparison proxies (`vision_webp1024`, `compare_webp512`), and frozen suite/strategy/prompt snapshots via session-leased preflight, per-blob binary upload, and job commit.
    *   Release the upload session lease atomically on job commit, sweep heavy `measure_png8` and `compare_webp512` blobs immediately when runs finish with zero execution errors (`infra_error | error | cancelled`), retain retry plates for 24 hours (`2 GiB` LRU cap) when execution errors occur, and keep one compact `vision_webp1024` preview per dropped fixture (`128 MiB` LRU cap) until run deletion.
*   **Single-GPU Wave Coordination & Downstream Cancellation:** Coordinate GPU turns across interactive studio routes, `/harvest`'s `VisionQueueManager`, external ComfyUI queues, and `/evals` waves without self-deadlock, release `'eval'` GPU leases while paused, unload all resident Ollama models at ComfyUI handoffs, and track/cancel/adopt ComfyUI prompt IDs across all five ComfyUI workflows (T2I/Remix generation, BiRefNet cutout, Isolate `rerender-edit`, Magic Prompt LoRA, and `ReferenceMultiLatent`).
*   **Crash-Consistent Checkpointing, Restart Continuity & 2-Strike Step Quarantine:** Persist benchmark outputs atomically in `evals-results/` and transient execution journals in `evals-fixtures/.eval-runtime/`; on server restart, keep the FIFO queue intact, adopt active or completed ComfyUI `prompt_id`s via `resumePromptId` without double-submitting, and quarantine affected trials (`status: 'infra_error'`, `quarantinedCrashCount: 2`) on any step that crashes Node twice without blocking subsequent trials or queued runs (halting the run only after 3 consecutive step crashes).
*   **Multi-Tab Live SSE Reattach & Clear Submission UX:** Stream live queue, wave, and interim trial updates over a multiplexed SSE connection (`1` per open tab with `seq` replay), clearly separate `"Preparing & uploading inputs (X/Y staged, Z reused by SHA-256) — keep this tab open"` from `"Queued on server (#N in FIFO queue) — safe to close tab"` and `"Running on server — safe to close tab"`, decouple the inspected historical run from the active live run, and reframe screen wake-lock controls to reflect server-side execution.

## Non-Goals

*   **Studio IndexedDB Workflows in Milestone 1:** Migrating `/boards` / `/boards-pro` batch generation, interactive `/harvest` board ingestion, or Phase 3B seed propagation ([`docs/designs/harvest-phase3b-llm-seed-merge-and-propagation.md`](./harvest-phase3b-llm-seed-merge-and-propagation.md)) — all of which read and write browser `IndexedDB` stores directly — onto the server queue is out of scope for this milestone.
*   **Phase 4B Dynamic Multi-Image Ontology Clustering & Server `[IMG_k]` Bitmap Stamping:** Dynamic multi-image clustering waves ([`docs/designs/harvest-phase4a-reference-fidelity.md`](./harvest-phase4a-reference-fidelity.md)) and server-side `5x7` ASCII `[IMG_k]` bitmap header stamping are out of scope until Phase 4B is scheduled; fixed Suite 10 comparison batches stage browser-rendered `compare_webp512` thumbnails.
*   **External Queue Brokers, Databases, or Cloud Workers:** Introducing Redis, BullMQ, SQLite, Supabase, or Netlify Background Functions is out of scope; persistence uses atomic local filesystem journals alongside existing `EvalResultsStorage`.
*   **Native C++ Image Libraries:** Adding `sharp`, `@napi-rs/canvas`, or native image codecs is out of scope; browser packaging supplies Stage 0 reports, normalized 8-bit PNGs, and WebP proxies via native Web APIs, paired with pure-TypeScript PNG decoding/encoding (`src/server/png-codec.ts`) on Node.
*   **Cross-Run Wave Interleaving:** Merging waves from a newly queued Run B ahead of remaining waves of an already-executing Run A is out of scope; runs execute strictly FIFO while preserving model-batched wave order within each run and batch retry.
*   **Retaining Temporary Measurement Plates for Low Rubric Scores:** Heavy `measure_png8` / `compare_webp512` staged blobs are not retained solely because a completed trial scored below a quality rubric (`failed` or `schema_reject`); post-completion retry pinning applies strictly to execution failures (`infra_error`, `error`, `cancelled`).

## Open Questions

None — all milestone scope, transport (SSE via `node-bridge.ts` streaming upgrade), SHA-256 role-split mark-and-sweep retention (`infra_error | error | cancelled` only for heavy plates + compact WebP preview retention), and 2-strike step crash quarantine decisions were resolved during ideation and design review.

## Critical User Journeys (CUJs)

### CUJ 1: Enqueue Multiple Suites, Close Browser Tab, and Reattach From a New Tab

*   **Given:** Local Node server, Ollama, and ComfyUI are running; a developer opens `/evals`, drops two custom local images onto Suite 10 (`harvest-extraction`) with a custom strategy, and also prepares a Suite 12 (`reference-fidelity`, `n=3`) run.
*   **When:** The developer clicks **Run** on Suite 10 (watching the banner transition from `"Preparing & uploading inputs (X/Y staged, Z reused by SHA-256) — keep this tab open"` through SHA-256 preflight/upload to `"Running on server — safe to close tab"`), switches to Suite 12 and clicks **Enqueue (Queue #2)**, closes the browser tab completely for 30 minutes, and opens `/evals` in a fresh browser tab.
*   **Then:** Both jobs execute uninterrupted in FIFO order on the Node server with wave-boundary VRAM handoffs. Once Suite 10 finishes with zero execution errors, mark-and-sweep immediately reclaims its heavy `measure_png8` / `compare_webp512` plates while keeping the compact `vision_webp1024` previews (`inputsState: 'preview_only'`). When the fresh tab opens, SSR bootstrap and `/api/evals/events` SSE immediately display completed Suite 10 results (including custom strategy labels and dropped-fixture Trial Inspector previews) alongside live Suite 12 Wave 4 progress.

### CUJ 2: Server Restart Mid-Wave Adopts In-Flight ComfyUI Render and Preserves Queue

*   **Given:** Run #1 (Suite 12 Wave 4 ComfyUI Ideogram 4.6 render) has submitted `prompt_id` `P1` to ComfyUI after completing Waves 1–3, and Run #2 (Suite 11 Seed-Merge) is `queued` behind it.
*   **When:** The Node server process restarts (`vite dev` reload or process restart) while ComfyUI is still rendering `P1`.
*   **Then:** On startup, the server reloads the FIFO queue journal before serving traffic, detects `activeStep.comfyPromptId = P1` on Run #1 without incrementing `stepAttemptCount`, passes `resumePromptId = P1` to reattach to ComfyUI `/queue` and `/history/P1` without submitting a duplicate render or re-running Waves 1–3, completes Wave 5 scoring for Run #1, and advances automatically to Run #2.

### CUJ 3: Quarantine a Crashing Step Automatically and Retry Execution Errors Within the 24-Hour Window

*   **Given:** An overnight run encounters two ComfyUI timeout `infra_error` trials and one malformed step that crashes the Node process twice on dispatch; the server auto-resumes across both crashes and finishes the remaining healthy trials and queued runs.
*   **When:** After fixing the upstream daemon issue the next morning, the developer opens `/evals`, inspects the run (`inputsState: 'pinned'`), and clicks **Retry 3 errors**.
*   **Then:** The poison step's affected trial appears quarantined with `status: 'infra_error'` and `quarantinedCrashCount: 2` while all healthy trials are already scored; clicking **Retry 3 errors** enqueues an `'eval-retry-trials'` job that reuses the already-staged SHA-256 blobs on disk without re-uploading, and once the retried trials complete with zero execution errors, mark-and-sweep unlinks the heavy staged plates immediately.

### CUJ 4: Hosted Stateless Preview Fails Closed Upfront in Read-Only Mode

*   **Given:** A team member opens `/evals` on a hosted Netlify preview deployment (`enableLocalEvalQueue: false`), where committed historical `evals-results/` runs are bundled in the repo.
*   **When:** The `/evals` page renders via SSR and hydrates in the browser, or an API client sends a request to `/api/evals/jobs` or `/api/evals/staging/preflight`.
*   **Then:** SSR bootstrap sets `evalQueueSupported: false`, the UI displays a **`Read-Only Preview (Local Node Server Required)`** badge and alert with `Run / Enqueue`, `Retry`, `Re-score`, `Vote`, `Pin Baseline`, `Delete Run`, `Generate Image(s)`, and fixture dropzones disabled upfront (while historical run charts, matrices, and Trial Inspector remain interactive), and direct API calls to queue, staging, or run-mutation endpoints return `HTTP 501 { code: 'local_runtime_required' }`.

## Technical Plan (Architecture)

### 1. System Topology & Shared Isomorphic Layering

Today, evaluation types, scoring functions, and `fetch`-driven runners live inside `src/state/`, while Suites 1–8 execute directly inside `IdeogramEvalsStore` in the browser. To run all four evaluation tracks on Node without DOM globals or HTTP loopback while keeping live rubric recalculation (`updateCriteria`) available in the browser, the architecture enforces one-way dependencies across four layers without relocating existing zero-DOM studio modules unnecessarily:

1.  **Pure Schemas & Pixel Math (`src/schema/`, `src/form/`, pure `src/harvest/`):** Zero DOM or `node:*` imports. Includes [`src/form/ideogram-form-codec.ts`](../../src/form/ideogram-form-codec.ts), [`src/harvest/oklab-color.ts`](../../src/harvest/oklab-color.ts) (hosting `extractBoxPalette` moved out of browser-bound [`src/harvest/stage0-pixel-pass.ts`](../../src/harvest/stage0-pixel-pass.ts)), [`src/harvest/candidate-gating.ts`](../../src/harvest/candidate-gating.ts), [`src/harvest/png-metadata.ts`](../../src/harvest/png-metadata.ts), and [`src/harvest/crop-quality.ts`](../../src/harvest/crop-quality.ts), operating on `Uint8Array | Uint8ClampedArray` RGBA buffers in both browser and Node.
2.  **Shared Isomorphic Evaluation Domain (`src/evals/` + zero-DOM/zero-Signal domain modules in `src/state/`):** Zero `node:*`, zero browser globals (`window`, `OffscreenCanvas`, `createImageBitmap`, `sessionStorage`), and zero `Signal` state. New queue contracts and extracted Suites 1–8 scorers live in `src/evals/eval-queue-types.ts` and `src/evals/generation-eval-scorer.ts`, while existing pure suite catalogs, prompt compilers, and scorers stay in place in [`src/state/eval-metrics.ts`](../../src/state/eval-metrics.ts), [`src/state/harvest-eval-scoring.ts`](../../src/state/harvest-eval-scoring.ts), [`src/state/harvest-eval-color.ts`](../../src/state/harvest-eval-color.ts), [`src/state/harvest-eval-fidelity.ts`](../../src/state/harvest-eval-fidelity.ts), [`src/state/harvest-eval-keys.ts`](../../src/state/harvest-eval-keys.ts), [`src/state/seed-merge-eval-suite.ts`](../../src/state/seed-merge-eval-suite.ts), [`src/state/reference-fidelity-eval-suite.ts`](../../src/state/reference-fidelity-eval-suite.ts), [`src/state/ideogram-presets.ts`](../../src/state/ideogram-presets.ts), [`src/state/prompt-coherency.ts`](../../src/state/prompt-coherency.ts), and [`src/state/draft-field-diff.ts`](../../src/state/draft-field-diff.ts) (plus pure helpers `buildBlendedSeedMergeScoring` and `attachLiftAcrossTrials` exported from [`src/state/seed-merge-eval-runner.ts`](../../src/state/seed-merge-eval-runner.ts) and [`src/state/reference-fidelity-eval-runner.ts`](../../src/state/reference-fidelity-eval-runner.ts)).
3.  **Local Node Durable Queue, Staging Store & In-Process Executors (`src/server/evals/` + `src/server/`):** Runs exclusively on Node inside a directory-keyed `LocalEvalRuntime` registry (`globalThis.__ideogramEvalRuntimes`) sharing `{ orchestrator, resultsStorage, derivedCache, stagingStore }`. Executes wave steps against a typed in-process `EvalExecutionPort` bound directly to [`OllamaClient`](../../src/server/ollama-client.ts), [`ComfyUiClient`](../../src/server/comfyui-client.ts), `DiffusionBearClient`, [`ReferenceDeriver`](../../src/server/reference-deriver.ts), [`LocalVisionExtractor`](../../src/server/vision-extractor.ts), [`HarvestFixturesStorage`](../../src/server/harvest-fixtures-storage.ts), [`EvalResultsStorage`](../../src/server/eval-results-storage.ts), and in-process CPU pixel helpers ([`src/server/png-codec.ts`](../../src/server/png-codec.ts) + [`src/harvest/oklab-color.ts`](../../src/harvest/oklab-color.ts) + [`src/server/eval-image-auditor.ts`](../../src/server/eval-image-auditor.ts), yielding between steps via `setImmediate`).
4.  **Client Signal Packaging, SSE Subscription & Reusable Lit UI (`src/state/ideogram-evals-store.ts` & `src/components/`):** Browser [`IdeogramEvalsStore`](../../src/state/ideogram-evals-store.ts) runs Stage 0 preprocessing, stages missing SHA-256 blobs, submits job requests, subscribes to `/api/evals/events` SSE in browser lifecycle hooks, and renders queue controls via a reusable `<ideogram-evals-queue-strip>` component built on En Reve (`en-card`, `en-badge`, `en-button`, `en-button-group`, `en-progress-bar`, `en-alert`, `en-switch`).

```mermaid
flowchart TD
  subgraph Browser["Browser Tab(s) (/evals)"]
    UI["Lit + En Reve UI (ideogram-evals-app + ideogram-evals-queue-strip)"]
    Store["IdeogramEvalsStore (Signals + SSE EventSource)"]
    Packager["Browser Input Packager (Stage 0 + PNG8 + WebP + SHA-256)"]
    UI --> Store
    Store --> Packager
  end

  subgraph Bridge["Local Node HTTP & Streaming Bridge (node-bridge.ts)"]
    StagingAPI["/api/evals/staging/* (Preflight, Binary PUT, Preview GET)"]
    QueueAPI["/api/evals/jobs* & /api/evals/queue & PATCH /vote"]
    SSE["GET /api/evals/events (Chunked SSE Stream + Seq Ring Buffer)"]
  end

  subgraph ServerRuntime["Node Server Process (globalThis.__ideogramEvalRuntimes)"]
    Orch["EvalJobOrchestrator (FIFO Scheduler + Wave Checkpointer)"]
    Staging["EvalStagingStore (evals-fixtures/.eval-runtime/ + Mark-and-Sweep GC)"]
    Port["EvalExecutionPort (Direct In-Process Service Adapter)"]
    Lease["GpuLease Turn Coordinator (Interactive > Eval Wave > VisionQueue)"]
    PixelCPU["In-Process CPU Pixel Helpers (png-codec + oklab-color + eval-image-auditor)"]
    Results["EvalResultsStorage (Atomic .tmp + rename in evals-results/)"]
  end

  subgraph Daemons["External Local Model Daemons"]
    Ollama["Ollama (qwen4:latest, d1-omni:2b, VLMs)"]
    Comfy["ComfyUI / DiffusionBear (Ideogram 4.6, BiRefNet, Magic Prompt)"]
  end

  Packager -->|"1. Preflight + 2. Binary PUT"| StagingAPI
  Store -->|"3. Enqueue / Pause / Cancel / Retry"| QueueAPI
  SSE -->|"Push seq events"| Store
  StagingAPI --> Staging
  QueueAPI --> Orch
  Orch --> SSE
  Orch --> Staging
  Orch --> Port
  Orch --> Lease
  Port --> PixelCPU
  Port --> Results
  Port --> Ollama
  Port --> Comfy
```

---

### 2. Data Model (`1 EvalRunRecord : N EvalQueueJob`s) & Disk Layout

Benchmark results in `evals-results/` are tracked in Git (`.json` summaries/trials in Git, `.png` artifacts in Git LFS). Writing wave cursors, crash counters, active ComfyUI prompt IDs, or staging manifests into `evals-results/` would dirty `git status` on every background step, whereas storing journals in `os.tmpdir()` risks Linux cross-filesystem `EXDEV` rename errors and OS `/tmp` sweeps.

All operational queue state and staged input blobs are therefore co-located inside a single repo-local gitignored runtime directory, `evals-fixtures/.eval-runtime/` (mode `0o700`, `realpath`-confined, added to both `.gitignore` and `vite.config.ts` `server.watch.ignored`, and defaulting in tests to `join(evalsResultsDir, '.eval-runtime')` whenever `IdeogramServerOptions.evalsResultsDir` is overridden):

```text
evals-fixtures/.eval-runtime/          # Gitignored operational directory (same mount as repo)
├── queue-index.json                   # Ordered FIFO jobId list + monotonic global event seq
├── jobs/
│   └── <jobId>.json                   # EvalQueueJob (cursors, activeStep, waveIntermediates)
├── run-inputs/
│   └── <runId>.json                   # EvalRunInputBundle (frozen suites, seeds, referenced hashes)
├── blobs/
│   └── <sha256>.<png|webp>            # Immutable content-addressed staged inputs & previews
└── tmp/
    └── <name>.<uuid>.part             # Same-filesystem atomic staging / journal temp files
```

#### Relationship Between `EvalRunRecord` and `EvalQueueJob`

Each benchmark run (`runId`) owns **one** `EvalRunRecord` in `evals-results/runs/<ts>_<runId>/summary.json` and **one** frozen `EvalRunInputBundle` in `run-inputs/<runId>.json`, while `1..N` concrete `EvalQueueJob` records (`jobs/<jobId>.json`) execute operations against that `runId` over time (`eval-initial-run`, `eval-retry-trials`, `eval-rescore`, `eval-sidecar-pass`):

*   **Concurrency Invariant:** At most **one** non-terminal (`queued | running | paused`) `EvalQueueJob` may target a given `runId` at any time. Submitting a second job (or direct `POST /api/evals/runs` write) for the same `runId` while one is active returns `HTTP 409 { code: 'run_job_already_active' }`.
*   **Queue Depth & Metadata Retention Caps:** At most `MAX_QUEUED_EVAL_JOBS = 8` non-terminal jobs (`queued | running | paused`) may exist simultaneously (`HTTP 429 { code: 'eval_queue_full' }`). Terminal `jobs/<jobId>.json` records are pruned beyond the most recent `MAX_TERMINAL_JOB_HISTORY = 64` finished jobs, and `run-inputs/<runId>.json` is retained while `runId` has a non-terminal job or remains in `EvalResultsStorage`'s index (unlinked on `DELETE /api/evals/runs/:runId` or index eviction).
*   **Concrete Eval Job Record (`EvalQueueJob`):**
    *   `jobId: string` (`job_<timestamp36>_<rand4>`)
    *   `kind: 'eval-initial-run' | 'eval-retry-trials' | 'eval-rescore' | 'eval-sidecar-pass'`
    *   `runId: string`
    *   `targetTrialIds?: readonly string[]` and `forceRender?: boolean` (for single-trial or failed-batch retries and Trial Inspector `Generate Image(s)`)
    *   `status: 'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'`
    *   `enqueuedAt: string`, `startedAt?: string`, `completedAt?: string`
    *   `pinnedBlobHashes: readonly string[]` and `pinnedDerivedCacheKeys: readonly string[]`
    *   `cursor: { currentWaveIndex: number; totalWaves: number; waveLabel: string; completedStepKeys: readonly string[] }`
    *   `waveIntermediates?: Record<string, unknown>` (persisting multi-wave intermediates such as Suite 12 Wave 2 `qwenExpandedByCaseArm`, derived `cacheKey`s, and Suites 1–8 pre-render compiled prompt drafts across server restarts)
    *   `activeStep: { stepKey: string; stepKind: 'llm' | 'vlm' | 'comfy' | 'cpu'; waveIndex: number; affectedTrialIds: readonly string[]; seed: number; runtimeTag: string; stepAttemptCount: number; startedAt: string; serverBootId: string; comfyPromptId?: string; cleanShutdown?: boolean } | null`
    *   `submittedComfyPromptIds: readonly string[]` (accumulated across all waves for post-restart cancel/delete)
    *   `consecutiveStepCrashes: number`
    *   `error?: string | null`
*   **Frozen Run Input Bundle (`EvalRunInputBundle` in `run-inputs/<runId>.json`):**
    *   Snapshots the resolved `EvalSuiteSpec[]` slice (including user-added `custom_*` strategies, active Suites 9–10 `HarvestEvalFixtureEntry[]`, and Suite 12 `ReferenceFidelityManifestCase[]`), `EvalRunConfig`, `EvalSuccessCriteria`, `promptOverrides`, `customVisionModelId`, and pre-rolled deterministic `seedsByTrialKey: Readonly<Record<string, number>>` (so `seedPolicy: 'random'` never re-rolls seeds across restarts).
    *   Tracks `referencedBlobHashes: readonly string[]` (heavy `measure_png8` and `compare_webp512` inputs), `previewBlobHashes: readonly string[]` (compact `vision_webp1024` hashes for user-dropped fixtures absent from `HarvestFixturesStorage`), and `fixturesById` mapping each fixture to `{ diskFixtureId?, measurePng8Sha256?, visionWebp1024Sha256?, compareWebp512BySlot?: Readonly<Record<string, string>>, normalizedWidth, normalizedHeight, stage0Report? }`.
*   **Backward-Compatible Extensions to `EvalRunRecord` & `EvalTrialRecord`:**
    *   `EvalRunRecord.status` widens from `'running' | 'paused' | 'completed' | 'cancelled'` to `'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'halted_crash_loop'`.
    *   `EvalRunRecord` adds optional metadata fields: `strategyLabels?: Readonly<Record<string, string>>` (so tabs without tab-local `custom_*` strategies render rollups accurately), `inputsState?: 'not_required' | 'pinned' | 'preview_only' | 'expired'`, `inputsExpiresAt?: string`, and `missingInputHashes?: readonly string[]`.
    *   `EvalTrialRecord` adds optional `upstreamJobId?: string` (recording the exact ComfyUI `prompt_id` as a first-class field instead of scraping timeout strings) and `quarantinedCrashCount?: number`.

#### Atomic Persistence Upgrades to `EvalResultsStorage`

*   All writes to `evals-results/` (`trials/<stem>.json`, `trials/<stem>.png`, `summary.json`, `baselines/<suiteId>.baseline.json`, and `index.json`) are serialized through an in-process async mutex per normalized `rootDir` on `globalThis` and written via same-directory `.<name>.<uuid>.tmp` + `fileHandle.datasync()` + `rename()` (with `*.tmp` added to `.gitignore` and swept on startup).
*   `saveRun(run, trialImagesBase64?, options?: { dirtyTrialIds?: ReadonlySet<string> })` writes **only** the dirty `trials/<stem>.json` file(s) (`O(1)` trial file writes per checkpoint instead of rewriting all `N` trials) and flushes `summary.json` and `index.json` synchronously in the same mutex turn — with zero trailing debounce window — so `readRun(runId)`, `listRuns()`, and `readIndex()` always match `EvalQueueJob.cursor.completedStepKeys`.
*   Trial file stems (`trials/<stem>.json`) include `trial.seedMergeMeta?.fixtureId` whenever present so Suite 11 `apply` and `replace` fixtures write distinct files instead of colliding on 5 shared stems.
*   If `index.json` fails `JSON.parse` on startup, `EvalResultsStorage` rebuilds the index by scanning `evals-results/runs/*/summary.json` and `evals-results/baselines/*.baseline.json` rather than resetting to an empty index.
*   On `cache-resume` hits (reusing matching completed trials from an older run of the same suite, case, strategy, and seed without re-executing GPU steps), any referenced trial PNG artifacts (`imageUrl`, `beforeImageUrl`, `derivedRefUrl` pointing to `<oldRunId>/files/...`) are copied into `<newRunId>/trials/` so deleting `<oldRunId>` never leaves dangling URLs or breaks `eval-rescore`.

---

### 3. 3-Phase SHA-256 Input Staging & Role-Split Mark-and-Sweep GC

```mermaid
sequenceDiagram
  participant Tab as Browser Tab (/evals)
  participant API as Staging & Queue API
  participant Disk as .eval-runtime/ (Staging & Jobs)
  participant Worker as EvalJobOrchestrator

  Tab->>Tab: Compute Stage 0 report, PNG8 plate (<=1024px), WebP proxies, SHA-256 digests
  Tab->>API: POST /api/evals/staging/preflight { items: [{ sha256, role, bytes }] }
  API->>Disk: Check blobs/:sha256 & create 15-min uploadSessionId lease
  API-->>Tab: 200 { uploadSessionId, missingHashes, leaseExpiresAt }
  loop For each missing sha256
    Tab->>API: PUT /api/evals/staging/blobs/:sha256 (raw binary image/png or image/webp)
    API->>Disk: Verify SHA-256 & PNG8/WebP header -> atomic rename + bind to uploadSessionId
    API-->>Tab: 201 { sha256, bytes, leaseExpiresAt }
  end
  Tab->>API: POST /api/evals/jobs { kind, uploadSessionId, inputBundle }
  API->>Disk: Verify hashes -> write run-inputs/{runId}.json & jobs/{jobId}.json -> release uploadSessionId lease
  API-->>Tab: 201 { seq, job, run } ("Queued / Running on server — safe to close tab")
  Worker->>Disk: Execute waves 1..K -> checkpoint trials to EvalResultsStorage
  Worker->>Disk: Run mark-and-sweep GC on terminal transition (sweep PNG8, keep WebP preview)
```

#### Browser-Packaged Derivatives & Validation Rules

*   **`measure_png8` (`blobs/<sha256>.png`):** Browser-normalized `<= 1024px` long-edge, EXIF-oriented, **8-bit non-interlaced RGB/RGBA/Grayscale PNG** (`canvas.toBlob('image/png')`) paired with browser-computed `Stage0ImageReport` (deterministic Canvas pixel heuristics in [`src/harvest/stage0-pixel-pass.ts`](../../src/harvest/stage0-pixel-pass.ts) measuring palette, aspect ratio, border mattes, and candidate regions). On `PUT`, the server validates magic bytes, `IHDR` `bitDepth === 8`, `colorType` in `{0, 2, 6}`, `interlaceMethod === 0` (rejecting Adam7 interlaced and `colorType === 3` indexed PNGs in `png-codec.ts`), zero `eXIf` orientation chunk, and `max(width, height) <= 1024`. An existing file in `evals-fixtures/images/` satisfies `measure_png8` without browser re-upload only when `inspectPng8Header` confirms this exact normalized PNG8 contract.
*   **`vision_webp1024` (`blobs/<sha256>.webp`):** Browser-encoded `<= 1024px` `image/webp` (`quality = 0.86`, `~150–300 KB`) sent to Ollama VLM inference (`extractSingle`, `confirmCandidates`) and retained as the compact server-backed Trial Inspector preview for user-dropped local files absent from `HarvestFixturesStorage`.
*   **`compare_webp512` (`blobs/<sha256>.webp`):** Browser-encoded `<= 512px` `image/webp` comparison thumbnails with `[IMG_1]`..`[IMG_k]` headers produced by `renderLabeledComparisonThumb` in [`src/harvest/stage0-pixel-pass.ts`](../../src/harvest/stage0-pixel-pass.ts) for fixed Suite 10 (`batch-cooccurrence`) slots.

#### Stateless Role-Split Mark-and-Sweep Garbage Collection

*   **Zero mutable refcount counters:** Staging stores no `refCount` integers that could drift across abrupt process termination.
*   **Commit-Released 15-Minute Upload Session Lease (`UPLOAD_LEASE_MS = 15 * 60_000`):** `preflight` issues an `uploadSessionId` tracking all matched and newly uploaded `sha256` hashes in memory (`uploadLeasesBySession`) for up to 15 minutes while uploads are in progress, preventing concurrent GC sweeps from unlinking preflighted files. `POST /api/evals/jobs` accepts `uploadSessionId` and **releases that session lease atomically upon job commit** so runs finishing in `< 15 minutes` (including short local runs and Playwright E2E tests) reclaim temporary `measure_png8` / `compare_webp512` plates immediately upon completion.
*   **Execution-Error-Only Pinning for Heavy Measurement & Comparison Blobs (`referencedBlobHashes`):** On server boot, terminal job transitions, `DELETE /api/evals/runs/:runId`, and periodic sweep checks, a `runId`'s `referencedBlobHashes` (`measure_png8` and `compare_webp512`) are marked live if and only if:
    1.  Any `EvalQueueJob` targeting `runId` has `status` in `'queued' | 'running' | 'paused'`, **OR**
    2.  The run's latest `EvalRunRecord` contains **at least one execution-error trial** (`trial.status === 'infra_error' || trial.status === 'error' || trial.status === 'cancelled'`) **AND** `(nowMs - completedAtMs) <= ERROR_RETRY_TTL_MS` (`24 hours`).
    Runs that complete with **zero** execution errors — including runs with low-rubric `failed` or `schema_reject` trials — transition to `inputsState: 'preview_only'` (or `'not_required'` when only disk fixtures were used) and unlink unshared `measure_png8` / `compare_webp512` blobs immediately. If marked error-retained blobs exceed `MAX_STAGING_BYTES` (`2 GiB`), oldest completed error-retained runs are evicted first (`inputsState: 'expired'`).
*   **Compact Dropped-Fixture Preview Retention (`previewBlobHashes`):** One `vision_webp1024` preview blob (`~150–300 KB`) per user-dropped fixture remains marked under a dedicated `MAX_PREVIEW_CACHE_BYTES` (`128 MiB`) LRU budget as long as `runId` exists in `EvalResultsStorage`'s index, and is unlinked immediately on `DELETE /api/evals/runs/:runId`. Reattached tabs opened 30 minutes or hours after a clean run therefore still render dropped-fixture thumbnails in Trial Inspector while multi-megabyte PNG8 measurement plates are already reclaimed.
*   **Directory-Keyed `EvalDerivedCacheStore` Pinning:** `EvalDerivedCacheStore` (`evals-fixtures/.derived-cache/`) tracks pinned keys in a module-level `Map<string, Set<string>>` keyed by normalized `rootDir`, protecting Wave 1–4 derived crops and cutouts from LRU eviction across all `EvalDerivedCacheStore` instances targeting that directory until active jobs and 24h error-retryable runs release them.

---

### 4. Wave Execution Topology & Unified Single-GPU Turn Coordination

#### Per-Track Wave Plans (`src/server/evals/eval-wave-executors.ts`)

| Track | Wave Sequence (Model-Homogeneous Batching Within Each Job) | Key Server Improvements Over Current Browser Runners |
| :--- | :--- | :--- |
| **Suites 1–8 (`generation`)** | **Wave 1** (`ollama:qwen4:latest`: `expandPromptToDraft`, `generateMagicElement`, `normalizePrompt`) -> *VRAM handoff* -> **Wave 2** (`comfy:magic-prompt` LoRA text expansion) -> **Wave 3** (`cpu` static/schema/coherency compile) -> **Wave 4** (`comfy:ideogram` / `diffusionbear` renders incl. Suite 1 `1mp`/`2mp` resolution overrides and Suite 7 `multi-turn-edit` sequential turn pair `beforeImageUrl` -> `imageUrl`, saving PNGs to `<runDir>/trials/`) -> *VRAM handoff* -> **Wave 5** (`cpu` `auditRenderedPng` PSNR/deltaE/contrast scoring). (`batchMode: 'preflight-only'` — dry-run prompt/schema validation without image rendering — skips Waves 4–5 and falls back to static compile when daemons are offline; live `vram-two-phase` / `interleaved` runs set `allowFallback: false` and record `infra_error` on daemon failures.) | Eliminates per-trial Qwen4 <-> ComfyUI VRAM thrashing, stops burning ComfyUI hours on silent Ollama fallbacks during live runs, tracks all ComfyUI `prompt_id`s, and persists trial PNGs to `evals-results/`. |
| **Suites 9–10 (`harvest-extraction`)** | **Waves 1..M** (`ollama:<visionModelId>` grouped by sticky `modelKey`: direct `LocalVisionExtractor` `extractSingle` [Suite 9], `compareBatch` using staged `compare_webp512` thumbs [Suite 10], and `confirmCandidates` + in-process `cpu` `extractBoxPalette` on `measure_png8`) -> *VRAM handoff (when MagicPrompt probe enabled)* -> **Wave M+1** (`comfy:magic-prompt` dedicated wave for Suite 9 opt-in `comfy-magic-prompt-probe`) -> *VRAM handoff* -> **Wave M+2** (`ollama:d1-omni:2b` non-destructive System 1 sidecar pass — fast binary `YES/NO` tag-equivalence adjudication — with `affectedTrialIds: []`) | Calls `LocalVisionExtractor` directly without `VisionQueueManager` 64-job/128 MiB caps or `'confirm'` reordering, brackets Suite 9's ComfyUI MagicPrompt probe with explicit VRAM handoffs, and preserves post-VLM OKLab crop palette scoring on Node. |
| **Suite 11 (`seed-merge`)** | **Wave 1** (`ollama:qwen4:latest` seed merge, persisting `compiledPrompt` per trial) -> *VRAM handoff* -> **Wave 2** (`ollama:d1-omni:2b` System 1 merge judge scored via `buildBlendedSeedMergeScoring`) -> *VRAM handoff* | Persists Wave 1 merged JSON per trial to disk with collision-free `fixtureId` stems so a Wave 2 interruption never re-runs Qwen4; unloads `d1-omni:2b` before any queued ComfyUI run. |
| **Suite 12 (`reference-fidelity`)** | **Wave 1** (`cpu` raw-bbox + wearer crops into pinned `EvalDerivedCacheStore`) -> **Wave 2** (`ollama:qwen4:latest` prompt expansion saved in `job.waveIntermediates`) -> *VRAM handoff* -> **Wave 3** (`comfy:birefnet` `#808080` cutouts) -> **Wave 4** (`comfy:ideogram` `rerender-edit` isolate pass + target `ReferenceMultiLatent`/T2I renders, streaming `preflight-only` interim trials) -> *VRAM handoff* -> **Wave 5** (`cpu` OKLab + `ollama:d1-omni:2b` identity/bleed/layout-leakage probe & `attachLiftAcrossTrials` rollups) | Persists Wave 2 expanded prompts in `jobs/<jobId>.json` across restarts, adopts in-flight BiRefNet + `rerender-edit` + target render `prompt_id`s, and pins `EvalDerivedCacheStore` keys through Wave 5. |

#### Single-GPU Arbitration Rules (`src/server/gpu-lease.ts` + `VisionQueueManager`)

1.  **Zero Self-Deadlock & In-Process Pixel Execution:** Server eval jobs invoke `EvalExecutionPort` services directly in-process (never enqueuing into `VisionQueueManager` or calling `/api/*` via HTTP loopback) and yield via `setImmediate` between synchronous CPU pixel steps.
2.  **Draining In-Flight `/harvest` Jobs & External ComfyUI Queues:** Before dispatching its first GPU step after idle/yield, `EvalJobOrchestrator` acquires `acquireEvalLease('eval-orchestrator', runId)` (pausing new `VisionQueueManager` dequeues) and awaits `visionQueue.waitForRunningJobToSettle(timeoutMs = 60_000)`. Before starting any `ollama:*` wave, it also checks `ComfyUiClient.getQueueDepth()` (`GET /queue` `queue_running` + `queue_pending`); if external ComfyUI work is active, it releases the eval lease, emits `gpuState: 'yielding_to_comfy'`, and polls until ComfyUI's queue reaches `0`.
3.  **Cooperative Yielding to Interactive Studio Routes & Lease Release on Pause:** Between steps, if `isExternalInteractiveLeaseActive()` (`owner === 'interactive'`) is `true`, `EvalJobOrchestrator` releases its `'eval'` lease, emits `gpuState: 'yielding_to_interactive'` (naming the active route tag from `getActiveInteractiveRoutes()`), and polls every `500 ms` until interactive leases clear — continuing to wait cooperatively even if an interactive render exceeds `60s` rather than launching concurrent GPU work. Likewise, whenever a running job transitions to `status === 'paused'`, it releases its `'eval'` GPU lease immediately while remaining at the head of the `/evals` FIFO queue so `/harvest` and studio routes are never starved by a paused eval run.
4.  **Full Resident-Model VRAM Handoffs & DiffusionBear Fallback:** At every model-domain transition (`ollama:*` -> `comfy:*`, `comfy:*` -> `ollama:*`, or `ollama:qwen4` -> `ollama:d1-omni:2b`), the orchestrator yields while `isInteractiveStudioLeaseActive()` (`owner === 'interactive'`, ignoring its own `'eval'` lease) or ComfyUI `/queue` is non-empty, unloads **all** currently resident Ollama models via `OllamaClient.unloadAllModels()` (`GET /api/ps` -> `keep_alive: 0` per loaded model) before ComfyUI waves (or calls `comfyClient.freeMemory` before Ollama waves), and records `{ target, ok, durationMs }` in job diagnostics. When `LOCAL_IMAGE_BACKEND=diffusionbear` is configured, `EvalExecutionPort` routes T2I renders through `DiffusionBearClient` and skips ComfyUI-only workflows (`ReferenceMultiLatent`, BiRefNet, MagicPrompt LoRA) cleanly (`status: 'skipped'`).

---

### 5. Crash-Consistent Checkpointing, ComfyUI `resumePromptId` Adoption, & 2-Strike Quarantine

1.  **Pre-Dispatch Write-Ahead Checkpoint:** Immediately before invoking an upstream step, the orchestrator atomically writes `activeStep` (`{ stepKey, stepKind, waveIndex, affectedTrialIds, seed, runtimeTag, stepAttemptCount: prev + 1, startedAt, serverBootId }`) to `jobs/<jobId>.json`.
2.  **Immediate ComfyUI `prompt_id` Journaling & `resumePromptId` Across All 5 Workflows:** `ComfyUiClient` (`submitGenerateJob`, `runBiRefNetCutout`, `runMagicPrompt`) and `ReferenceDeriver.derive` (BiRefNet cutout + `rerender-edit` isolate pass) accept `onPromptSubmitted?: (promptId: string) => Promise<void> | void`, `resumePromptId?: string`, and `evalExtraData?: Record<string, unknown>` (embedded as `extra_data.ideogramEval` in `POST /prompt`). `onPromptSubmitted` flushes `activeStep.comfyPromptId = promptId` and appends `promptId` to `submittedComfyPromptIds` on disk **before** polling `/history`.
3.  **Eager Startup Recovery & Synchronous Clean-Shutdown Stamping (`standalone.ts` & `vite.config.ts`):** Both `startIdeogramNodeServer` and Vite's `configureServer` (`httpServer.once('listening')` via `server.ssrLoadModule('/src/server/api-handler.ts')`) eagerly boot `bootLocalEvalOrchestratorIfEnabled()`. On `SIGINT`/`SIGTERM` (registered inside `standalone.ts`'s `if (isDirectEntry)` block), `standalone.ts` `close()`, or Vite `httpServer.once('close')`, `orchestrator.markCleanShutdown()` synchronously stamps `activeStep.cleanShutdown = true` via `fs.writeFileSync` + `fs.fsyncSync` + `fs.renameSync` and closes open SSE streams before exit.
4.  **Recovery Decision Tree for Interrupted `activeStep`:**
    *   **Case A — ComfyUI `resumePromptId` Reattachment (Zero Crash Penalty):** If `activeStep.comfyPromptId` is set (or if `findPromptByEvalStepKey` scanning ComfyUI `GET /queue` and bounded `GET /history?max_items=32` finds a prompt with matching `extra_data.ideogramEval.stepKey`), and ComfyUI reports the prompt is `pending`, `running`, or `completed`, the orchestrator passes `resumePromptId` into the corresponding workflow executor using persisted `activeStep.seed` — salvaging rendered PNGs, MagicPrompt `outputs['52' | '7'].text[0]`, or BiRefNet/`rerender-edit` plates (writing `#808080` matte composites into `EvalDerivedCacheStore`) **without incrementing `stepAttemptCount` or re-submitting `POST /prompt`**.
    *   **Case B — Clean Shutdown / Dev Reload Resume:** If `activeStep.cleanShutdown === true`, the orchestrator decrements `stepAttemptCount` back by `1` and re-dispatches the step cleanly.
    *   **Case C — Unrecovered Process Crash & 2-Strike Step Quarantine:** If `activeStep` was neither cleanly shut down nor adoptable in ComfyUI:
        *   If `activeStep.stepAttemptCount < 2` (`MAX_STEP_ATTEMPTS = 2`), retry the step (flushing `stepAttemptCount = 2`).
        *   If `activeStep.stepAttemptCount >= 2`, **quarantine** the step: for every uncompleted `trialId` in `activeStep.affectedTrialIds`, write an `EvalTrialRecord` with `status: 'infra_error'`, `quarantinedCrashCount: activeStep.stepAttemptCount`, and `error: 'Quarantined after 2 unrecovered server crashes during <runtimeTag> (<stepKey>).'` (for non-destructive enrichment steps with `affectedTrialIds: []`, preserve existing trial scores and record a job warning), append `stepKey` to `completedStepKeys` (skipping downstream wave steps for quarantined trials), clear `activeStep`, and increment `job.consecutiveStepCrashes` (which resets to `0` whenever any step completes without crashing).
        *   If `job.consecutiveStepCrashes >= 3` (`MAX_CONSECUTIVE_STEP_CRASHES = 3`), transition `job.status = 'failed'` and `EvalRunRecord.status = 'halted_crash_loop'` with a plain-English diagnostic, and advance the FIFO queue to the next independent queued job.

---

### 6. HTTP Endpoints, Streaming `node-bridge.ts`, Origin Guard, & Serverless `501` Gate

#### Streaming Upgrade in `src/server/node-bridge.ts`

`writeWebResponseToServerResponse` inspects `webResponse.headers.get('content-type')`. When the content type begins with `text/event-stream` or `application/x-ndjson` and `webResponse.body` is non-null:
1.  Set `res.socket?.setNoDelay(true)`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, and `X-Accel-Buffering: no`, then call `res.flushHeaders()`.
2.  Read chunks via `webResponse.body.getReader()` (falling back to `Symbol.asyncIterator` if needed); if `res.write(chunk)` returns `false`, await `once(res, 'drain', { signal: closeController.signal })` where `closeController` aborts on `res.once('close')` (catching `AbortError` cleanly so abrupt client disconnects never leak hanging `drain` promises).
3.  On `res.once('close')`, abort `closeController` and cancel the reader (`void reader.cancel()`) so disconnecting a browser tab unsubscribes its SSE listener without aborting background server jobs, and close all open SSE controllers inside `EvalJobOrchestrator.shutdown()` so `http.Server.close()` resolves immediately.

#### Origin Validation (`HTTP 403`) & API Contract (`resolveMaxBodyBytes`)

Every mutating `/api/evals/*` route (`POST`, `PUT`, `PATCH`, `DELETE`) and `GET /api/evals/events` checks `isCrossSiteVisionRequest(request)` **first** (returning `HTTP 403` before the `HTTP 501` serverless gate) and validates `Content-Type`. Every route is explicitly registered in `resolveMaxBodyBytes` (`src/server/node-bridge.ts`) and delegated from `src/server/api-handler.ts` to `src/server/evals-api-routes.ts`:

| Method & Path | Max Body | Purpose, Request / Response Contract & Status Codes |
| :--- | :--- | :--- |
| `POST /api/evals/staging/preflight` | `256 KiB` | Accepts `{ items: [{ sha256, role: 'measure_png8' \| 'vision_webp1024' \| 'compare_webp512', bytes, normalizedWidth?, normalizedHeight? }] }`. Creates a 15-min `uploadSessionId` lease covering hits; returns `200 { uploadSessionId, missingHashes: string[], leaseExpiresAt: string }`. |
| `PUT /api/evals/staging/blobs/:sha256` | `16 MiB` | Accepts raw binary `image/png` or `image/webp` (`?role=measure_png8\|vision_webp1024\|compare_webp512&uploadSessionId=...`). Verifies `Content-Type`, SHA-256 digest (`422` on mismatch), and magic bytes / normalized 8-bit non-interlaced PNG header (`415` on invalid format) before atomic `.part` -> `blobs/<sha256>.<ext>` rename + session lease binding. Returns `201 { sha256, bytes, leaseExpiresAt }`, `400` invalid hash. |
| `GET /api/evals/staging/blobs/:sha256` | — | Serves staged blob bytes with `Cross-Origin-Resource-Policy: same-origin`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'` so reattached tabs render dropped-fixture WebP previews in Trial Inspector (`200` or `404`). |
| `GET /api/evals/staging/status` | — | Returns `200 { totalBlobs, totalBytes, pinnedBlobs, pinnedBytes, previewBlobs, previewBytes, activeUploadSessions, derivedCacheBytes, maxStagingBytes }`. |
| `GET /api/evals/queue` | — | Snapshot returning `200 { seq, evalQueueSupported, gpuState, activeRouteTags, jobs: QueueJobSummary[], stagingSummary }`. Works when `evalQueueSupported: false` (returning `{ evalQueueSupported: false, jobs: [] }`). |
| `GET /api/evals/events` | — | Multiplexed SSE (`text/event-stream`). Supports `Last-Event-ID` or `?sinceSeq=<n>` replay from a 512-event ring buffer (`resync_required` on gap, otherwise `queue_updated`, `job_progress`, `trial_checkpointed`, `run_updated`), 15s `: heartbeat`, max 16 concurrent connections (evicting oldest stale connection). |
| `POST /api/evals/jobs` | `2 MiB` | Enqueues `{ kind: 'eval-initial-run', uploadSessionId?, inputBundle }`, `{ kind: 'eval-retry-trials', runId, targetTrialIds?, forceRender?, uploadSessionId? }`, `{ kind: 'eval-rescore', runId, criteria? }`, or `{ kind: 'eval-sidecar-pass', runId }`. Verifies `referencedBlobHashes` exist on disk for `eval-initial-run` / `eval-retry-trials` (skipping staged `measure_png8` checks for `eval-rescore` / `eval-sidecar-pass` which read persisted trial artifacts/outputs), writes `run-inputs/<runId>.json` (on initial run), `EvalRunRecord` (`status: 'queued'`), and `jobs/<jobId>.json`, and releases `uploadSessionId`'s 15-min upload lease. Returns `201 { seq, job, run }`, `409` (`run_job_already_active` or `staged_blob_missing`), `429` (`eval_queue_full`). |
| `POST /api/evals/jobs/:jobId/pause` | `16 KiB` | Requests cooperative pause at the next step completion boundary and releases the `'eval'` GPU lease once paused (`200 { seq, job }`). |
| `POST /api/evals/jobs/:jobId/resume` | `16 KiB` | Resumes a paused job in place at the head of the FIFO queue (`200 { seq, job }`). |
| `POST /api/evals/jobs/:jobId/cancel` | `16 KiB` | Aborts active step signal, calls `comfyClient.cancelPrompts(job.submittedComfyPromptIds)` to purge `/queue` and `/interrupt`, marks job/run `cancelled`, and runs mark-and-sweep GC (`200 { seq, job }`). |
| `PATCH /api/evals/runs/:runId/trials/:trialId/vote` | `64 KiB` | Atomically updates `humanVote` (`'pass' \| 'fail' \| null`) and trial pass/fail status under the `EvalResultsStorage` mutex without clobbering concurrent server checkpoints (`200 { run }`). |
| `POST /api/evals/runs` | `16 MiB` | Existing run persistence route upgraded with an active-job guard returning `HTTP 409 { code: 'run_job_already_active' }` whenever `runId` has a non-terminal `EvalQueueJob`. |
| `DELETE /api/evals/runs/:runId` | — | Cancels any active/queued `EvalQueueJob` for `runId`, purges ComfyUI prompts across `union(getEvalRunComfyJobsMap().get(runId), job.submittedComfyPromptIds)`, deletes `<runDir>` and `run-inputs/<runId>.json`, sweeps staged blobs and `previewBlobHashes` immediately, and returns `200 { deleted, purgedComfyPending, interruptedComfyRunning }`. |

#### Stateless Serverless Fail-Closed Gate (`enableLocalEvalQueue`)

*   `IdeogramServerOptions` adds `enableLocalEvalQueue?: boolean`, resolved as `options?.enableLocalEvalQueue ?? (process.env.NETLIFY !== 'true' && !process.env.AWS_LAMBDA_FUNCTION_NAME)` (explicitly decoupled from `enableAsyncVisionQueue` so existing unit tests disabling the background `/harvest` vision queue keep local `/api/evals/runs*` routes enabled).
*   Both `netlify/functions/api.mts` and `netlify/functions/ssr.mts` explicitly pass `enableLocalEvalQueue: false`.
*   When `enableLocalEvalQueue === false`:
    *   `IdeogramEvalsBootstrap` (SSR payload on `GET /evals`) includes `evalQueueSupported: false` and `initialQueue: { seq: 0, evalQueueSupported: false, gpuState: 'idle', activeRouteTags: [], jobs: [], stagingSummary: null }`.
    *   After enforcing `isCrossSiteVisionRequest` (`HTTP 403`), all `/api/evals/staging/*`, `/api/evals/jobs*`, `/api/evals/events`, `POST /api/evals/runs*`, `PATCH /api/evals/runs/:runId/trials/:trialId/vote`, `DELETE /api/evals/runs/:runId`, `POST /api/evals/baselines/:suiteId`, and legacy `/api/evals/{vram-handoff,reference-probe,audit}` routes immediately return `HTTP 501 { code: 'local_runtime_required', message: 'Background eval orchestration requires the local Node server.' }` without touching disk or `globalThis`.
    *   `GET /evals`, `GET /api/evals/queue` (returning `evalQueueSupported: false`), `GET /api/evals/runs`, and `GET /api/evals/runs/:runId/files/:fileName` remain active in read-only mode.

---

### 7. Client Packaging, Multi-Tab Reattach, & En Reve UI Behavior

1.  **Three-Phase Submission Status & `beforeunload` Safety:**
    *   **Phase 1 — Packaging & Uploading (`clientSubmissionPhase: 'packaging' | 'uploading'`):** Computes Stage 0 pixel reports, normalizes `measure_png8` (`image/png`), `vision_webp1024` (`image/webp`), and Suite 10 `compare_webp512` (`image/webp`), executes SHA-256 preflight (`uploadSessionId`) + missing binary `PUT`s, holds a temporary `navigator.wakeLock` automatically (when supported), registers a browser `beforeunload` guard, and renders `"Preparing & uploading inputs (X/Y staged, Z reused by SHA-256) — keep this tab open"` with a local **Abort Upload** button.
    *   **Phase 2 — Queued on Server (`job.status === 'queued'`):** Releases `uploadSessionId` on `POST /api/evals/jobs` commit, clears `beforeunload`, releases the temporary upload wake lock (unless monitor wake-lock is toggled on), and displays `"Queued on server (#N in FIFO queue) — safe to close tab"`.
    *   **Phase 3 — Running on Server (`job.status === 'running'`):** Displays plain-English wave progress, GPU yield status (e.g., `"Waiting for GPU — active Studio Canvas generation"`), and `"Running on server — safe to close tab"`.
2.  **Persistent Multi-Suite Enqueue, Server-Queued Trial Actions & Unified `<ideogram-evals-queue-strip>`:**
    *   `#evals-run-suite-btn` remains visible while server jobs execute, switching its label from **`Run N Cases`** (queue idle) to **`Enqueue N Cases (Queue #M)`** (queue active), disabled only while the current tab is actively uploading Phase 1 inputs or when `evalQueueSupported === false`.
    *   Trial Inspector's **`Generate Image(s)`** action (`generateImagesForTrial`), single-trial **`Retry Trial`**, **`Retry N errors`**, **`Re-score`**, and **`System 1 Sidecar`** all enqueue server `EvalQueueJob` records (`forceRender: true` on `eval-retry-trials` for `generateImagesForTrial`), while client-side live threshold previews in `updateCriteria()` preserve `infra_error` and `schema_reject` trial statuses without overwriting `quarantinedCrashCount` trials.
    *   Replaces global topbar `Pause`/`Cancel` buttons and the duplicate Vision Queue banner on `/evals` with `<ideogram-evals-queue-strip>` across all tracks, listing active and queued jobs with per-job **Inspect**, **Pause / Resume**, and **Cancel** buttons.
3.  **Decoupled Inspection (`inspectingRunId` vs. `followLiveRun`) & Multi-Tab Sync:**
    *   Removes `sessionStorage` (`ACTIVE_HARVEST_RUN_STORAGE_KEY`); on load, every browser tab hydrates atomically from SSR `IdeogramEvalsBootstrap` (`{ initialRuns, initialQueue, evalQueueSupported }`) and opens one SSR-safe `EventSource('/api/evals/events?sinceSeq=...')` inside `IdeogramEvalsApp.firstUpdated()` (closing it in `disconnectedCallback()`).
    *   Selecting a historical run in `#evals-run-selector` pins `inspectingRunId` and sets `followLiveRun = false` so incoming SSE trial checkpoints update the queue strip and background run store without hijacking the currently viewed matrix or Trial Inspector; clicking **Inspect** (or toggling **Follow live run**) on an active queue entry re-links the view.
    *   Trial Inspector resolves dropped-fixture image previews via `/api/evals/staging/blobs/<visionWebp1024Sha256>` when tab-local `droppedBlobsByHash` is empty, and disables single-trial **Retry Trial** with plain-English helper text when a clean or expired run's dropped-fixture `measure_png8` plate has already been swept (`inputsState === 'preview_only' | 'expired'`).
4.  **Reframed Wake Lock & Upfront Hosted Read-Only Mode:**
    *   Renames `<en-switch id="evals-wake-lock-switch">` to **`Keep display awake while monitoring queue`** with helper text clarifying that closing the tab does not stop server runs.
    *   When `evalQueueSupported === false`, replaces `"ComfyUI Offline (Preflight Ready)"` with a **`Read-Only Preview (Local Node Server Required)`** `<en-badge>` and top `<en-alert ?open=${true}>`, disabling `Run / Enqueue`, `Retry`, `Re-score`, `Vote`, `Pin Baseline`, `Delete Run`, Trial Inspector `Generate Image(s)`, and fixture dropzones upfront while keeping historical charts, comparison matrices, and Trial Inspector views interactive.

## Alternatives Considered

### Alternative A: Keep Browser Orchestration with Screen Wake Lock and `sessionStorage` Resume

*   **Pros:** Requires zero new server endpoints, disk journals, or input staging routes; keeps Stage 0 Canvas decoding and post-inference OKLab crop measurement inside the browser tab.
*   **Cons:** Browser `navigator.wakeLock` sentinels release automatically whenever a tab is minimized, hidden behind another tab, or closed, and cannot prevent MPA navigation (`/canvas-pro`, `/boards-pro`, `/elements`) from tearing down the JavaScript execution loop. `window.sessionStorage` is isolated per tab, preventing multi-tab monitoring, and browser reloads mid-run lose volatile wave maps (such as Wave 2 expanded prompts awaiting Wave 4 renders or Wave 1 seed merges awaiting Wave 2 judging).
*   **Reason for Rejection:** Rejected by author: fails the core requirement that multi-hour evaluation queues survive tab close, navigation, multi-tab inspection, and server restarts.

### Alternative B: Chain Server Eval Waves Through `VisionQueueManager` or HTTP Loopback (`fetch('http://127.0.0.1:.../api/...')`)

*   **Pros:** Reuses existing `fetch`-based runner functions and `/api/*` route handlers with minimal refactoring.
*   **Cons:** `VisionQueueManager.#drainLoop()` pauses whenever `isAnyGpuLeaseActive()` is true — including `'eval'` leases — causing an immediate self-deadlock if an eval wave holds a GPU lease while enqueuing Suites 9–10 (`harvest-extraction`) jobs into `VisionQueueManager`. Even without the lease deadlock, `VisionQueueManager` caps pending work at `64` jobs / `128 MiB` in Node heap (rejecting `n=5` sweeps with `queue_full`) and prioritizes `'confirm'` jobs out of wave order. Invoking `api-handler.ts` over HTTP loopback also triggers `handleIdeogramRequestWithGpuLease` to stamp `'interactive'` leases on background eval LLM calls (causing `/api/evals/vram-handoff` to skip VRAM unloads) and duplicates multi-megabyte Base64 buffers in memory.
*   **Reason for Rejection:** Rejected by author: introduces GPU lease deadlocks, 64-job queue caps, skipped VRAM evictions, and avoidable memory copies compared to an in-process `EvalExecutionPort`.

### Alternative C: Monolithic Multipart/Base64 Upload at Enqueue + Raw-File SHA-256 Deduplication Against `evals-fixtures/images/`

*   **Pros:** Single HTTP request to submit a run; avoids tracking separate measurement and vision derivatives.
*   **Cons:** `resolveMaxBodyBytes` in `src/server/node-bridge.ts` enforces a `16 MiB` per-route body policy while `incomingMessageToWebRequest` copies buffered request bodies 3x in memory; uploading 10–30 normalized 1024px PNG plates (`1.5–3.0 MiB` each) in one request either fails with `413 PayloadTooLargeError` or spikes Node heap memory if the route cap is raised. Sending lossless 1024px PNGs as Base64 into Ollama inflates multi-image VLM requests ~10x over compact `image/webp` proxies. Deduplicating solely by raw file SHA-256 against `evals-fixtures/images/` also throws format errors in `decodePngToRgba` whenever an on-disk fixture is JPEG, WebP, 16-bit PNG, or 8-bit indexed (`colorType=3`) PNG, and produces silent scanline or bounding-box coordinate mismatches on Adam7 interlaced, EXIF-rotated, or `> 1024px` PNGs.
*   **Reason for Rejection:** Rejected by author: exceeds the `16 MiB` route policy on normal fixture sets, bloats Ollama vision payloads, and breaks `png-codec.ts` pixel audits on unnormalized disk fixtures.

### Alternative D: Mutable Reference-Count Ledger (`refCount += 1 / -= 1`) or Retaining Staged Measurement Plates on Low Rubric Scores (`failed` / `schema_reject`)

*   **Pros:** Reference counters offer `O(1)` unlink checks on job completion, and pinning all staged blobs on low rubric scores preserves single-trial retry without re-dropping local files.
*   **Cons:** Any `SIGKILL`, power loss, or unhandled exception between blob write, job commit, and terminal decrement leaves mutable `refCount` ledgers out of sync (either leaking gigabytes indefinitely or unlinking blobs during a concurrent preflight-to-enqueue TOCTOU window). Retaining multi-megabyte `measure_png8` plates whenever a trial scores below a quality rubric (`failed` or `schema_reject`) pins almost every `n=3` or `n=5` multi-arm run for the full TTL even when every model call executed without system errors.
*   **Reason for Rejection:** Rejected by author: stateless mark-and-sweep with a commit-released 15-minute upload session lease (`uploadSessionId`) eliminates refcount drift, unlinks heavy `measure_png8` / `compare_webp512` blobs immediately when a run finishes with zero execution errors (`infra_error | error | cancelled`), and retains only one compact `vision_webp1024` preview per dropped fixture (`<= 128 MiB` LRU) until run deletion so Trial Inspector previews stay available.

### Alternative E: WebSockets or Polling-Only Progress Transport Instead of Multiplexed SSE

*   **Pros:** WebSockets provide bidirectional framing on one socket; JSON polling (`GET /api/evals/queue`) requires zero changes to `writeWebResponseToServerResponse` in `src/server/node-bridge.ts`.
*   **Cons:** Queue progress is strictly one-way (server -> browser), while infrequent control mutations (`enqueue`, `pause`, `cancel`, `retry`, `vote`) benefit from standard HTTP `POST`/`PATCH`/`DELETE` routes, body caps, and status codes (`403`, `409`, `413`, `429`, `501`). Adding WebSockets requires a `ws` dependency and separate `httpServer.on('upgrade')` plumbing across `standalone.ts` and `vite.config.ts` alongside Vite's own HMR WebSocket. Polling-only adds unnecessary idle timer traffic across tabs and leaves `node-bridge.ts`'s full-body buffering unfixed for streaming responses.
*   **Reason for Rejection:** Rejected by author: upgrading `node-bridge.ts` to stream `ReadableStream` chunks lets browser `EventSource` deliver live push updates with native reconnect and `Last-Event-ID` (`seq`) replay with zero new dependencies.

### Alternative F: Halt the Entire Run or Wedge the FIFO Queue After One Step Crashes Twice

*   **Pros:** Stops execution immediately at the first sign of a repeatable process crash so an operator can inspect logs before any further GPU work runs.
*   **Cons:** During unattended overnight multi-suite queues, a single malformed trial or isolated OOM edge case would abort dozens of remaining healthy trials in the current run and block independent runs queued behind it.
*   **Reason for Rejection:** Rejected by author: quarantining the affected trial(s) with `status: 'infra_error'` and `quarantinedCrashCount: 2` after 2 unrecovered crashes isolates the fault while allowing remaining trials and queued runs to finish, escalating to a full-run halt (`halted_crash_loop`) only when 3 consecutive step crashes occur.

### Alternative G: Add Native Image Dependencies (`sharp` or `@napi-rs/canvas`) for Server Stage 0 Decoding and `[IMG_k]` Banners

*   **Pros:** Allows the browser to upload raw arbitrary image formats (AVIF, HEIC, WebP, EXIF-rotated JPEG) and runs Stage 0 decoding and Canvas text rendering natively in C++/Rust on Node.
*   **Cons:** Introduces platform-specific native binaries (`libvips` / Cairo / Skia) that complicate cross-platform local installs and bloat serverless Netlify Function bundles where native dependencies are unused.
*   **Reason for Rejection:** Rejected by author: browser packaging already produces Stage 0 pixel reports, normalized 8-bit PNG measurement plates, and Suite 10 `[IMG_k]` comparison WebP thumbnails (`renderLabeledComparisonThumb`) via native Web APIs, paired with pure-TypeScript `decodePngToRgba` / `encodeRgbaPng` in `src/server/png-codec.ts`.

### Alternative H: Store Operational Queue Journals Inside `evals-results/` or `os.tmpdir()`

*   **Pros:** Avoids creating a dedicated runtime directory inside the repository workspace.
*   **Cons:** `evals-results/` is tracked in Git and Git LFS; writing queue cursors, step attempt counters, and temporary staged plates there dirties `git status` continuously and risks committing transient operational files. Conversely, `os.tmpdir()` on Linux frequently resides on a `tmpfs` mount separate from `/home`, breaking atomic cross-directory `rename()` (`EXDEV`) and exposing staged inputs to OS `/tmp` cleanup daemons while a queue is paused or awaiting retry.
*   **Reason for Rejection:** Rejected by author: co-locating journals and staged blobs under gitignored `evals-fixtures/.eval-runtime/` keeps Git clean while guaranteeing same-filesystem atomic renames and matching lifecycle with `evals-fixtures/.derived-cache/`.

---

## Non-Functional Requirements

*   **Security, Origin Validation & Filesystem Confinement:**
    *   Every mutating `/api/evals/*` route (`POST`, `PUT`, `PATCH`, `DELETE`) and `GET /api/evals/events` enforces `isCrossSiteVisionRequest(request)` first — returning `HTTP 403` on cross-site `Sec-Fetch-Site` / mismatched `Origin` **before** checking the `HTTP 501` serverless capability gate — and validates `Content-Type` (`image/png` or `image/webp` on `PUT /api/evals/staging/blobs/:sha256`, `application/json` on JSON mutation endpoints).
    *   `evals-fixtures/.eval-runtime/` and its subdirectories are created with mode `0o700`.
    *   Every `:sha256` route parameter must match `/^[0-9a-f]{64}$/` before constructing any filesystem path, and all reads/writes verify `realpath` containment under `evalRuntimeDir` (matching `HarvestFixturesStorage`).
    *   `PUT /api/evals/staging/blobs/:sha256` verifies both actual byte SHA-256 equality (`422` on mismatch) and raster magic bytes / 8-bit non-interlaced PNG `IHDR` headers (`415` on invalid format), and `GET /api/evals/staging/blobs/:sha256` serves responses with `Cross-Origin-Resource-Policy: same-origin`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'`.
    *   Every new `/api/evals/*` route has an explicit byte limit in `resolveMaxBodyBytes` (`16 KiB` to `16 MiB`); zero routes are left unbounded.
*   **Performance, Event-Loop Responsiveness & Resource Ceilings:**
    *   Pure-TS PNG decode/encode (`decodePngToRgba`, `encodeRgbaPng`), OKLab bounding-box palette extraction (`extractBoxPalette`, subsampled to `<= 8,192` pixels), and 1MP/2MP pixel audits (`auditRenderedPng`) run in-process behind `EvalExecutionPort` and yield to the Node event loop via `setImmediate` between steps so HTTP requests and 15-second SSE heartbeats remain responsive on the sequential (`concurrency = 1`) local queue without `node:worker_threads` loader shims.
    *   Per-trial disk checkpoints pass `dirtyTrialIds` to `EvalResultsStorage.saveRun` so only newly updated `trials/<stem>.json` files are written (`O(1)` trial file writes per checkpoint) alongside synchronous atomic `summary.json` and `index.json` updates under the storage mutex, avoiding any trailing debounce crash-loss window.
    *   Disk and memory footprints are bounded by `MAX_STAGING_BYTES = 2 GiB`, `MAX_PREVIEW_CACHE_BYTES = 128 MiB` (for retained `vision_webp1024` dropped-fixture Inspector previews), `ERROR_RETRY_TTL_MS = 24 hours`, `UPLOAD_LEASE_MS = 15 minutes` (released early on `POST /api/evals/jobs` commit), `MAX_QUEUED_EVAL_JOBS = 8`, `MAX_TERMINAL_JOB_HISTORY = 64` (pruning oldest terminal `jobs/<jobId>.json` records), `COMFY_RECOVERY_HISTORY_MAX_ITEMS = 32` (`GET /history?max_items=32`), and `MAX_SSE_SUBSCRIBERS = 16` (with a 512-event replay ring buffer).
*   **Rollout, Backward Compatibility & Rollback:**
    *   Existing committed `evals-results/index.json` (`version: 1`), `evals-results/baselines/*.baseline.json`, and `evals-results/runs/*/summary.json` files remain readable without migration scripts; new fields on `EvalRunRecord` (`inputsState`, `strategyLabels`, `'queued' | 'halted_crash_loop'` status values) and `EvalTrialRecord` (`upstreamJobId`, `quarantinedCrashCount`) are optional or handled with safe fallbacks in `EvalResultsStorage` and `IdeogramEvalsStore`.
    *   Rolling back the feature requires no data migration: `evals-fixtures/.eval-runtime/` is gitignored and self-contained, while completed `evals-results/runs/` records conform to the existing on-disk summary + trials layout.

---

## Additional Resources

*   Project Architecture & Rules: [`AGENTS.md`](../../AGENTS.md)
*   Backlog & Future Background Job Consumers: [`docs/BACKLOG.md`](../BACKLOG.md)
*   Sibling `/evals` & Harvest Design Specifications:
    *   [`docs/designs/harvest-phase1-vision-evals.md`](./harvest-phase1-vision-evals.md) (Suites 9–10 Harvest Extraction & Vision Queue)
    *   [`docs/designs/harvest-phase2-board-and-storage.md`](./harvest-phase2-board-and-storage.md) (Harvest Fixtures & Board Storage)
    *   [`docs/designs/harvest-phase3b-llm-seed-merge-and-propagation.md`](./harvest-phase3b-llm-seed-merge-and-propagation.md) (Suite 11 Seed-Modifier Merge & Phase 3B Propagation)
    *   [`docs/designs/harvest-phase4a-reference-fidelity.md`](./harvest-phase4a-reference-fidelity.md) (Suite 12 ReferenceMultiLatent Fidelity & Phase 4B Roadmap)
*   Existing GPU Lease, Vision & Model Client Primitives: [`src/server/gpu-lease.ts`](../../src/server/gpu-lease.ts), [`src/server/vision-queue.ts`](../../src/server/vision-queue.ts), [`src/server/vision-queue-journal.ts`](../../src/server/vision-queue-journal.ts), [`src/server/vision-extractor.ts`](../../src/server/vision-extractor.ts), [`src/server/ollama-client.ts`](../../src/server/ollama-client.ts), [`src/server/comfyui-client.ts`](../../src/server/comfyui-client.ts)
*   Existing Benchmark, Fixture & Pixel Audit Modules: [`src/server/eval-results-storage.ts`](../../src/server/eval-results-storage.ts), [`src/server/harvest-fixtures-storage.ts`](../../src/server/harvest-fixtures-storage.ts), [`src/server/reference-deriver.ts`](../../src/server/reference-deriver.ts), [`src/server/eval-image-auditor.ts`](../../src/server/eval-image-auditor.ts)

## Future Improvements

*   **Phase 4B Dynamic Multi-Image Ontology Clustering & Server `[IMG_k]` Bitmap Stamping:** Add pure-TypeScript `downsampleRgbaBox` and `stampComparisonHeaderRgba` (`5x7` ASCII `[IMG_k]` top-bar glyphs) to `src/server/png-codec.ts` when Phase 4B lands so Wave 2+ can dynamically form and stamp multi-image comparison batches on the server from Wave 1 VLM extraction outputs without pre-staging fixed batch thumbnails.
*   **Studio Background Job Kinds (`board-batch`, `harvest-ingest`, `seed-propagation`):** Introduce concrete studio job records alongside `EvalQueueJob` on the local job scheduler once studio asset/board persistence adds a server-export/import synchronization contract alongside browser `IndexedDB`.

---

## Detailed Implementation Plan

### Incremental Build Phases & Checkpoints

Implementation proceeds in five sequential checkpoints, each leaving `npm run typecheck`, `npm run build`, and existing tests passing (every file in the 37-file allowlist is mapped explicitly below):

1. **Phase 1 — Streaming Bridge, PNG8 Validation, Schema Extensions & Atomic Storage Foundation:**
   * Files: `#1 .gitignore`, `#2 vite.config.ts` (watcher exclusions; startup/shutdown hooks land in Phase 4), `#9 src/state/eval-metrics.ts`, `#13 src/server/node-bridge.ts`, `#14 src/server/png-codec.ts`, `#20 src/server/eval-results-storage.ts`.
2. **Phase 2 — Isomorphic Domain Helpers & Content-Addressed Staging Store:**
   * Files: `#5 src/harvest/oklab-color.ts`, `#6 src/harvest/stage0-pixel-pass.ts`, `#7 src/evals/eval-queue-types.ts`, `#8 src/evals/generation-eval-scorer.ts`, `#10 src/state/harvest-eval-runner.ts`, `#11 src/state/seed-merge-eval-runner.ts`, `#12 src/state/reference-fidelity-eval-runner.ts`, `#21 src/server/evals/eval-staging-store.ts`.
3. **Phase 3 — GPU Arbitration Primitives, ComfyUI Prompt Resumption, Direct `EvalExecutionPort` & Wave Executors:**
   * Files: `#15 src/server/gpu-lease.ts`, `#16 src/server/vision-queue.ts`, `#17 src/server/vision-extractor.ts`, `#18 src/server/comfyui-client.ts`, `#19 src/server/reference-deriver.ts`, `#22 src/server/evals/eval-execution-port.ts`, `#23 src/server/evals/eval-wave-executors.ts`.
4. **Phase 4 — `EvalJobOrchestrator`, `LocalEvalRuntime`, SSE & API Routes, Startup/Shutdown Hooks & Serverless `501` Gate:**
   * Files: `#2 vite.config.ts` (startup `listening` & shutdown `close` hooks), `#3 netlify/functions/api.mts`, `#4 netlify/functions/ssr.mts`, `#24 src/server/evals/eval-job-orchestrator.ts`, `#25 src/server/evals-api-routes.ts`, `#26 src/server/api-handler.ts`, `#27 src/server/standalone.ts`, `#28 src/state/ideogram-evals-store.ts` (`IdeogramEvalsBootstrap` type additions `evalQueueSupported` & `initialQueue`; full store refactor lands in Phase 5).
5. **Phase 5 — Browser Input Packager, Multi-Tab SSE UI (`<ideogram-evals-queue-strip>`), Verification Suite & Docs:**
   * Files: `#28 src/state/ideogram-evals-store.ts` (client packager + SSE subscription + queue actions), `#29 src/components/ideogram-evals-queue-strip.ts`, `#30 src/components/define-evals.ts`, `#31 src/components/ideogram-evals-app.ts`, `#32 src/components/ideogram-evals-harvest-panel.ts`, `#33 src/components/ideogram-evals-ref-panel.ts`, `#34 tests/unit/evals-server-job-orchestrator.test.ts`, `#35 tests/e2e/evals-workbench.spec.ts`, `#36 README.md`, `#37 docs/BACKLOG.md`.

### Target Files to Create/Modify (Unified Allowlist — 37 Files: 9 Created, 28 Modified, 0 Deleted)

#### 1. [`.gitignore`](../../.gitignore) (Modify)

* **Type / Scope:** Repository Git Configuration
* **Rationale & Proposed Changes:** Add `evals-fixtures/.eval-runtime/` and `evals-results/**/*.tmp` so operational queue journals, staged SHA-256 blobs, and interrupted atomic write temp files never dirty `git status` or trigger Git LFS tracking.

#### 2. [`vite.config.ts`](../../vite.config.ts) (Modify)

* **Type / Scope:** Dev Server Configuration & Netlify Emulation Plugin
* **Rationale & Proposed Changes:**
  * *Phase 1:* Add `server.watch.ignored` entries for `**/evals-fixtures/.eval-runtime/**`, `**/evals-fixtures/.derived-cache/**`, and `**/evals-results/**` so background checkpoint writes do not trigger Chokidar rebuilds.
  * *Phase 4:* In `ideogramNetlifyEmulationPlugin.configureServer`, guard `if (server.httpServer)` and attach `server.httpServer.once('listening', ...)` calling `(await server.ssrLoadModule('/src/server/api-handler.ts')).bootLocalEvalOrchestratorIfEnabled()` so interrupted FIFO queues auto-resume immediately on `vite dev` start, plus `server.httpServer.once('close', ...)` calling `orchestrator?.markCleanShutdown()` synchronously so dev restarts never count toward the 2-strike crash quarantine.

#### 3. [`netlify/functions/api.mts`](../../netlify/functions/api.mts) (Modify)

* **Type / Scope:** Serverless API Entrypoint
* **Rationale & Proposed Changes:** Pass `enableLocalEvalQueue: false` alongside `enableAsyncVisionQueue: false` into `createIdeogramRequestHandler` so stateless Netlify Function invocations fail closed with `HTTP 501 { code: 'local_runtime_required' }` on all `/evals` queue, staging, SSE, and mutation routes.

#### 4. [`netlify/functions/ssr.mts`](../../netlify/functions/ssr.mts) (Modify)

* **Type / Scope:** Serverless SSR Entrypoint
* **Rationale & Proposed Changes:** Pass `enableLocalEvalQueue: false` into `createIdeogramRequestHandler` so SSR renders of `GET /evals` on hosted Netlify deployments emit `evalQueueSupported: false` in `IdeogramEvalsBootstrap`, enabling read-only preview UI immediately on initial load.

#### 5. [`src/harvest/oklab-color.ts`](../../src/harvest/oklab-color.ts) (Modify)

* **Type / Scope:** Pure Isomorphic Pixel & Color Math Module
* **Rationale & Proposed Changes:** Move and export pure `extractBoxPalette(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, bbox: readonly [number, number, number, number]): readonly string[]` here from browser-bound `stage0-pixel-pass.ts` (widening the input buffer type to accept `Uint8Array` from Node's `decodePngToRgba`) so both browser and Node measure identical center-weighted OKLab element palettes with zero DOM dependencies.

#### 6. [`src/harvest/stage0-pixel-pass.ts`](../../src/harvest/stage0-pixel-pass.ts) (Modify)

* **Type / Scope:** Browser Stage 0 Preprocessing Module
* **Rationale & Proposed Changes:** Re-export `extractBoxPalette` from `./oklab-color.js` for backward compatibility, export existing `computeSha256Hex(bytes: Uint8Array): Promise<string>`, and add `encodeNormalizedPng8Plate(blob: Blob, maxEdge?: number): Promise<{ pngBytes: Uint8Array; width: number; height: number; sha256: string }>` using `OffscreenCanvas` / `HTMLCanvasElement` (`image/png`) so Phase 1 browser packaging produces `measure_png8` plates alongside existing `vision_webp1024` (`mid1024Blob`) and `compare_webp512` (`renderLabeledComparisonThumb`) WebP derivatives.

#### 7. `src/evals/eval-queue-types.ts` (Create)

* **Type / Scope:** Isomorphic Queue, Staging & SSE Schema Module
* **Rationale & Proposed Changes:** Define zero-dependency TypeScript contracts and constants shared between `src/evals/`, `src/server/`, `src/state/`, and `src/components/`:
  * `EvalJobKind` (`'eval-initial-run' | 'eval-retry-trials' | 'eval-rescore' | 'eval-sidecar-pass'`), `EvalJobStatus` (`'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'`), `EvalQueueJob`, `QueueJobSummary`, `EvalActiveStepCheckpoint` (`affectedTrialIds: readonly string[]`, `stepKind: 'trial' | 'shared-derivation' | 'post-run-enrichment'`), `EvalJobWaveCursor`, `EvalStagedBlobRole` (`'measure_png8' | 'vision_webp1024' | 'compare_webp512'`), `EvalStagedFixtureAsset`, `EvalRunInputBundle`, `EvalCreateJobRequest` (discriminated union per `kind`), `StagingPreflightRequest`, `StagingPreflightResponse` (`{ readonly uploadSessionId: string; readonly missingHashes: readonly string[]; readonly leaseExpiresAt: string }`), `EvalQueueSnapshotResponse`, `EvalQueueSseEvent` (`queue_updated | job_progress | trial_checkpointed | run_updated | resync_required`), and `ClientSubmissionPhase` (`'idle' | 'packaging' | 'uploading'`).
  * Authoritative ceiling constants: `MAX_QUEUED_EVAL_JOBS = 8`, `MAX_TERMINAL_JOB_HISTORY = 64`, `UPLOAD_LEASE_MS = 900_000` (15 min), `ERROR_RETRY_TTL_MS = 86_400_000` (24 h), `MAX_STAGING_BYTES = 2_147_483_648` (2 GiB), `MAX_PREVIEW_CACHE_BYTES = 134_217_728` (128 MiB), `MAX_STEP_ATTEMPTS = 2`, `MAX_CONSECUTIVE_STEP_CRASHES = 3`, `MAX_SSE_SUBSCRIBERS = 16`, `SSE_REPLAY_RING_SIZE = 512`, and `COMFY_RECOVERY_HISTORY_MAX_ITEMS = 32`.

#### 8. `src/evals/generation-eval-scorer.ts` (Create)

* **Type / Scope:** Isomorphic Suites 1–8 Planner & Scorer Module
* **Rationale & Proposed Changes:** Extract pure Suites 1–8 (`generation`) work-item expansion (grouping items into model-homogeneous Waves 1–5 while preserving per-strategy resolution overrides in Suite 1 and `multi-turn-edit` chaining in Suite 7), deterministic seed derivation, prompt mutation helpers, and trial rubric scoring (`scoreGenerationTrial`) out of `src/state/ideogram-evals-store.ts` with zero DOM, `Signal`, or `fetch` dependencies.

#### 9. [`src/state/eval-metrics.ts`](../../src/state/eval-metrics.ts) (Modify)

* **Type / Scope:** Evaluation Data Model & Metrics Module
* **Rationale & Proposed Changes:** Widen `EvalRunRecord['status']` to include `'queued' | 'halted_crash_loop'`; add optional `strategyLabels?: Readonly<Record<string, string>>`, `inputsState?: 'not_required' | 'pinned' | 'preview_only' | 'expired'`, and `inputsExpiresAt?: string` to `EvalRunRecord`; add optional `upstreamJobId?: string` and `quarantinedCrashCount?: number` to `EvalTrialRecord`; update `summarizeEvalTrials` to fall back to `strategyLabels` when a custom strategy ID is absent from a reattaching tab's base suite catalog.

#### 10. [`src/state/harvest-eval-runner.ts`](../../src/state/harvest-eval-runner.ts) (Modify)

* **Type / Scope:** Suites 9–10 Harvest Extraction Helper & Legacy Test Adapter Module
* **Rationale & Proposed Changes:** Delete `ACTIVE_HARVEST_RUN_STORAGE_KEY`, `saveActiveRunId`, and `readStoredActiveHarvestRunId` (`sessionStorage` single-tab state), export pure scoring/observation helpers needed by `src/server/evals/eval-wave-executors.ts`, and preserve `runSemanticSidecarPassForTrials` so existing unit tests (`harvest-phase1-vision-and-evals.test.ts`, `harvest-baseline-v3.test.ts`) continue passing unchanged.

#### 11. [`src/state/seed-merge-eval-runner.ts`](../../src/state/seed-merge-eval-runner.ts) (Modify)

* **Type / Scope:** Suite 11 Seed-Merge Scoring Helper & Legacy Test Adapter Module
* **Rationale & Proposed Changes:** Export `buildBlendedSeedMergeScoring` so `src/server/evals/eval-wave-executors.ts` shares the exact Wave 2 System 1 blended scoring formula without duplication, while preserving `runSeedMergeEvalSuite` for `tests/unit/harvest-phase3b-eval-runner.test.ts`.

#### 12. [`src/state/reference-fidelity-eval-runner.ts`](../../src/state/reference-fidelity-eval-runner.ts) (Modify)

* **Type / Scope:** Suite 12 Reference Fidelity Helper & Legacy Test Adapter Module
* **Rationale & Proposed Changes:** Export pure wave/rollup helpers (including `attachLiftAcrossTrials` and `ReferenceWorkItem` planning helpers) for reuse by `src/server/evals/eval-wave-executors.ts`, while preserving `runReferenceFidelitySuite`, `rescoreReferenceFidelityRun`, `extractTimedOutRenderJobId`, and `tryRecoverCompletedJobPng` for `tests/unit/harvest-phase4a-reference-fidelity.test.ts`.

#### 13. [`src/server/node-bridge.ts`](../../src/server/node-bridge.ts) (Modify)

* **Type / Scope:** Local Node HTTP Request/Response Bridge
* **Rationale & Proposed Changes:**
  * Register explicit byte caps in `resolveMaxBodyBytes` for `/api/evals/staging/preflight` (`256 KiB`), `/api/evals/staging/blobs/` (`16 MiB`), `/api/evals/jobs` (`2 MiB`), `/api/evals/jobs/:jobId/pause` / `/resume` / `/cancel` (`16 KiB`), `/api/evals/runs/:runId/trials/:trialId/vote` (`64 KiB`), `/api/evals/runs` (`16 MiB`), and `/api/evals/baselines/` (`256 KiB`).
  * Upgrade `writeWebResponseToServerResponse` so responses whose `Content-Type` starts with `text/event-stream` or `application/x-ndjson` disable Nagle buffering (`res.socket?.setNoDelay(true)`), set `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, call `res.flushHeaders()`, iterate chunks via `getReader()` or `Symbol.asyncIterator`, pass an `AbortSignal` aborted on `res.once('close')` into `once(res, 'drain', { signal })` (preventing hung backpressure promises on abrupt client disconnects), cancel the reader on close, and skip `res.end()` if `res.writableEnded || res.destroyed`.

#### 14. [`src/server/png-codec.ts`](../../src/server/png-codec.ts) (Modify)

* **Type / Scope:** Pure-TypeScript PNG Codec Module
* **Rationale & Proposed Changes:** Check `IHDR` byte 12 (`interlaceMethod === 0`) inside `decodePngToRgba` so Adam7 interlaced PNGs throw a descriptive `UnsupportedPngError` instead of mis-reconstructing scanlines, and export `inspectPng8Header(bytes: Uint8Array): { valid: boolean; width: number; height: number; colorType: number; hasExif: boolean; reason?: string }` for fast upload validation on `PUT /api/evals/staging/blobs/:sha256`.

#### 15. [`src/server/gpu-lease.ts`](../../src/server/gpu-lease.ts) (Modify)

* **Type / Scope:** Process-Global GPU Arbitration Module
* **Rationale & Proposed Changes:** Filter `getActiveInteractiveRoutes(nowMs?)` strictly to `owner === 'interactive'` entries (fixing eval lease tag leakage), record `acquiredAtMs: number` on `ActiveLeaseEntry`, and export `getGpuLeaseDiagnostics(nowMs?: number)` returning active interactive route tags, active eval lease `runId`s, and remaining grace windows.

#### 16. [`src/server/vision-queue.ts`](../../src/server/vision-queue.ts) (Modify)

* **Type / Scope:** Background `/harvest` Vision Queue Module
* **Rationale & Proposed Changes:** Add `waitForRunningJobToSettle(timeoutMs?: number): Promise<boolean>` on `VisionQueueManager` (resolving immediately if `this.#running === null`, or awaiting completion of the single in-flight `/harvest` inference while `isAnyGpuLeaseActive()` blocks dequeuing further `/harvest` jobs).

#### 17. [`src/server/vision-extractor.ts`](../../src/server/vision-extractor.ts) (Modify)

* **Type / Scope:** Local Vision & ComfyUI Magic-Prompt Extraction Service
* **Rationale & Proposed Changes:** Extend `extractSingle` options to accept optional `onPromptSubmitted?: (promptId: string) => Promise<void> | void`, `resumePromptId?: string`, and `evalExtraData?: Readonly<Record<string, unknown>>`, forwarding them to `comfyClient.runMagicPrompt` when `strategyId === 'comfy-magic-prompt-probe'` so Suite 9's ComfyUI Magic Prompt wave supports pre-poll `prompt_id` journaling, restart adoption, and cancellation.

#### 18. [`src/server/comfyui-client.ts`](../../src/server/comfyui-client.ts) (Modify)

* **Type / Scope:** ComfyUI HTTP Client
* **Rationale & Proposed Changes:** Add optional `onPromptSubmitted?: (promptId: string) => Promise<void> | void` and `evalExtraData?: Readonly<Record<string, unknown>>` to `submitGenerateJob`, `runBiRefNetCutout`, and `runMagicPrompt` (embedding `extra_data: { ideogramEval: evalExtraData }` in `POST /prompt` and awaiting `onPromptSubmitted(promptId)` before polling `/history`). Add optional `resumePromptId?: string` to `runMagicPrompt` and `runBiRefNetCutout` (skipping `uploadImage` + `#queueWorkflow` while running the full `/history` text/image extraction), add `findPromptByEvalStepKey(stepKey: string)` querying `/queue` and `/history?max_items=32`, and accept `fallbackSeed?: number` in `getJobStatus`.

#### 19. [`src/server/reference-deriver.ts`](../../src/server/reference-deriver.ts) (Modify)

* **Type / Scope:** Derived Reference Plate Cache & Generator
* **Rationale & Proposed Changes:** Store `EvalDerivedCacheStore` pinned keys in a process-global `globalThis` map keyed by normalized `rootDir` (`setPinnedKeysForRoot(rootDir, keys)`) so every `EvalDerivedCacheStore` instance skips pinned keys during `#evictIfOverBudget()`. Thread `onPromptSubmitted`, `resumePromptId`, and `evalExtraData` through `ReferenceDeriver.derive` for Wave 3 BiRefNet cutouts and Wave 4a `rerender-edit` isolate passes (executing `#808080` matte compositing and `EvalDerivedCacheStore.put` on resumed prompts), and call `await this.#comfyClient.cancelPrompts([submitted.jobId])` inside `#waitForComfyImage` when `signal` aborts.

#### 20. [`src/server/eval-results-storage.ts`](../../src/server/eval-results-storage.ts) (Modify)

* **Type / Scope:** Git-Tracked Benchmark Results Storage (`evals-results/`)
* **Rationale & Proposed Changes:** Serialize all writes through a directory-keyed async mutex; switch all file writes (`summary.json`, `trials/*.json`, `trials/*.png`, `baselines/*.baseline.json`, `index.json`) to same-directory `.<name>.<uuid>.tmp` + `datasync` + `rename`; add `saveRun(run, trialImagesBase64?, options?: { dirtyTrialIds?: ReadonlySet<string> })` writing only dirty `trials/<stem>.json` files (`O(1)`) while flushing `summary.json` and `index.json` synchronously on every call (zero trailing debounce); include `seedMergeMeta?.fixtureId` in `stem` so Suite 11 `apply` and `replace` fixtures never overwrite each other; add `readRun(runId: string): Promise<EvalRunRecord | null>` and `copyTrialArtifactFromRun(sourceRunId, fileName, targetRunId)`; sweep orphan `.tmp` files on startup; and rebuild a corrupt `index.json` by scanning `runs/*/summary.json` + `baselines/*.baseline.json`.

#### 21. `src/server/evals/eval-staging-store.ts` (Create)

* **Type / Scope:** Content-Addressed Input Store & Role-Split Mark-and-Sweep GC
* **Rationale & Proposed Changes:** Manage `evals-fixtures/.eval-runtime/{blobs,run-inputs,tmp}` (`mode: 0o700`, `realpath` validation, injectable `nowMs`). Implement:
  * `preflight(items)` generating `uploadSessionId` and attaching 15-minute in-memory leases `(sha256, uploadSessionId)` on hits;
  * `putBlob(sha256, role, bytes, uploadSessionId?)` verifying SHA-256 equality (`422`), `inspectPng8Header` (`<= 1024px`, 8-bit non-interlaced, `415` otherwise) for `measure_png8`, or WebP magic bytes for `vision_webp1024` / `compare_webp512` before atomic rename;
  * `releaseUploadSession(uploadSessionId)` called atomically on `POST /api/evals/jobs` commit or client upload abort;
  * `saveRunInputBundle` / `readRunInputBundle` / `computeRunInputsState`;
  * `sweepUnreferencedBlobs(nonTerminalRunIds, indexedRunsById)` unlinking heavy `measure_png8` and `compare_webp512` blobs immediately when a run finishes with zero `infra_error | error | cancelled` trials (retaining error-retryable runs for `24h` under `2 GiB` LRU), retaining one compact `vision_webp1024` preview per dropped fixture under `128 MiB` preview LRU while `runId` remains in `EvalResultsStorage` (unlinking on `DELETE /api/evals/runs/:runId`), and sweeping `run-inputs/<runId>.json` when `runId` is absent from both non-terminal jobs and `EvalResultsStorage`.

#### 22. `src/server/evals/eval-execution-port.ts` (Create)

* **Type / Scope:** In-Process Server Execution Adapter
* **Rationale & Proposed Changes:** Define the typed `EvalExecutionPort` interface (`probeModelsAndVram`, `unloadAllOllamaModels`, `freeComfyMemory`, `expandPromptToDraft`, `generateMagicElement`, `normalizePrompt`, `runComfyMagicPrompt`, `expandReferencePrompt`, `mergeSeed`, `judgeSeedMerge`, `deriveReferencePlate`, `submitAndWaitImageRender`, ` cancelComfyPrompts`, `findComfyPromptByStepKey`, `extractVisionSingle`, `extractVisionCompare`, `confirmVisionCandidates`, `compareSidecarTags`, `runReferenceProbe`, `measureElementPalettesFromPng`, `auditPng`, `saveTrialArtifact`, `copyCachedTrialArtifact`) and `createLocalEvalExecutionPort(...)` binding directly in-process to `OllamaClient`, `ComfyUiClient` (or `DiffusionBearClient` for T2I `generation` renders when `LOCAL_IMAGE_BACKEND=diffusionbear`), `ReferenceDeriver`, `LocalVisionExtractor`, `HarvestFixturesStorage`, `EvalStagingStore`, `EvalResultsStorage`, and pure-TS `png-codec` / `oklab-color` / `eval-image-auditor` functions (yielding via `setImmediate` between CPU steps).

#### 23. `src/server/evals/eval-wave-executors.ts` (Create)

* **Type / Scope:** Server Wave Executors for All `/evals` Tracks
* **Rationale & Proposed Changes:** Implement deterministic, step-resumable wave execution against `EvalRunInputBundle`, `EvalQueueJob.waveIntermediates`, and `EvalExecutionPort` across:
  * **Suites 1–8 (`generation`):** Waves 1–5 mapping `element-scaling` -> `expandPromptToDraft` + `generateMagicElement`, `norm-remove-element` / `norm-edit-overall` -> `normalizePrompt`, and custom `ollama-qwen4` strategies -> `expandPromptToDraft`; preserving Suite 1 resolution overrides and Suite 7 `multi-turn-edit` chaining; skipping Wave 4–5 renders/audits (and falling back to static preflight compilation if daemons are offline) when `batchMode === 'preflight-only'`, while recording `status: 'infra_error'` (`allowFallback: false`) when required daemons fail in `vram-two-phase` / `interleaved` (or single-trial `forceRender: true`).
  * **Suites 9–10 (`harvest-extraction`):** Model-sticky Ollama VLM waves (`extractSingle`, `compareBatch` using staged `compare_webp512` thumbs, `confirmCandidates`) + dedicated VRAM-bracketed `comfy:magic-prompt` wave for Suite 9 `comfy-magic-prompt-probe` + in-process `extractBoxPalette` on `measure_png8` + final non-destructive `ollama:d1-omni:2b` System 1 sidecar equivalence wave (`affectedTrialIds: []`).
  * **Suite 11 (`seed-merge`):** Wave 1 `ollama:qwen4:latest` persisting merged prompts -> Wave 2 `ollama:d1-omni:2b` judge scored via `buildBlendedSeedMergeScoring`.
  * **Suite 12 (`reference-fidelity`):** Waves 1–5 storing Wave 2 `qwenExpandedByCaseArm` and derived `cacheKey`s in `job.waveIntermediates`, streaming `preflight-only` Wave 4 interim trial checkpoints, copying cached PNGs on `cache-resume` hits, and handling `'eval-retry-trials'` / `'eval-rescore'` / `'eval-sidecar-pass'`.

#### 24. `src/server/evals/eval-job-orchestrator.ts` (Create)

* **Type / Scope:** Durable FIFO Queue Coordinator, `LocalEvalRuntime` Registry, Recovery Engine & SSE Broadcaster
* **Rationale & Proposed Changes:** Manage `globalThis.__ideogramEvalRuntimes` (`Map<string, LocalEvalRuntime>` keyed by normalized directory paths, awaiting `previous.shutdown()` on HMR reload, isolating test overrides, and exporting `resetProcessEvalRuntimesForTests()`). Persist `queue-index.json` and `jobs/<jobId>.json` atomically (pruning terminal job files beyond `MAX_TERMINAL_JOB_HISTORY = 64`); coordinate `acquireEvalLease` (releasing on `paused`), `visionQueue.waitForRunningJobToSettle()`, external ComfyUI `/queue` + interactive lease yielding, and full Ollama `/api/ps` wave-boundary VRAM handoffs; implement pre-dispatch `activeStep` journaling, ComfyUI `resumePromptId` adoption, step-boundary cooperative pause, 2-strike `affectedTrialIds` crash quarantine (`status: 'infra_error'`, `quarantinedCrashCount: 2`), and 3-strike consecutive step-crash run halt (`halted_crash_loop`); maintain the 512-event `seq` ring buffer + max-16 SSE subscriber registry (closing all subscriber streams on shutdown); and expose `recoverAndStart()`, `deleteRunAndPurge(runId)`, synchronous `markCleanShutdown()` (`writeFileSync` + `fsyncSync` + `renameSync`), and `haltForCrashSimulation()`.

#### 25. `src/server/evals-api-routes.ts` (Create)

* **Type / Scope:** `/api/evals/*` HTTP Route Handler Module
* **Rationale & Proposed Changes:** Enforce `isCrossSiteVisionRequest` (`HTTP 403 { error: 'Cross-site request blocked.', rejectReason: 'cross_site' }`) *before* `requireLocalEvalQueue()` (`HTTP 501 { code: 'local_runtime_required' }`), validate `Content-Type`, and implement `POST /api/evals/staging/preflight`, `PUT /api/evals/staging/blobs/:sha256`, `GET /api/evals/staging/blobs/:sha256` (`Cross-Origin-Resource-Policy: same-origin`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`), `GET /api/evals/staging/status`, `GET /api/evals/queue`, `GET /api/evals/events`, `POST /api/evals/jobs` (per-kind payload validation), `POST /api/evals/jobs/:jobId/pause`, `POST /api/evals/jobs/:jobId/resume`, `POST /api/evals/jobs/:jobId/cancel`, and `PATCH /api/evals/runs/:runId/trials/:trialId/vote`.

#### 26. [`src/server/api-handler.ts`](../../src/server/api-handler.ts) (Modify)

* **Type / Scope:** Top-Level HTTP Router & Server Options
* **Rationale & Proposed Changes:**
  * Extend `IdeogramServerOptions` with `enableLocalEvalQueue?: boolean` (defaulting to `process.env.NETLIFY !== 'true' && !process.env.AWS_LAMBDA_FUNCTION_NAME`, decoupled from `enableAsyncVisionQueue`), `evalRuntimeDir?: string` (defaulting to `join(evalsResultsDir, '.eval-runtime')` when `evalsResultsDir` is overridden in tests, otherwise `evals-fixtures/.eval-runtime`), `evalExecutionPort?: EvalExecutionPort`, `evalOrchestrator?: EvalJobOrchestrator`, and `nowMs?: () => number`.
  * Bind `evalStorage` and `evalDerivedCache` from the shared `LocalEvalRuntime`; delegate staging/queue/SSE/vote routes to `src/server/evals-api-routes.ts`; apply `isCrossSiteVisionRequest` (`403`) + `enableLocalEvalQueue === false` (`501`) across `POST /api/evals/runs*`, `DELETE /api/evals/runs/:runId`, `POST /api/evals/baselines/:suiteId`, and legacy `/api/evals/{vram-handoff,reference-probe,audit}`; return `HTTP 409` on `POST /api/evals/runs` when `runId` has a non-terminal job; route `DELETE /api/evals/runs/:runId` through `evalOrchestrator.deleteRunAndPurge(runId)` (unioning `getEvalRunComfyJobsMap().get(runId)` with `submittedComfyPromptIds` and returning `{ deleted, purgedComfyPending, interruptedComfyRunning }`); capture `evalQueueSupported` and `initialQueue` atomically alongside `initialRuns` in `/evals` SSR bootstrap; and export `bootLocalEvalOrchestratorIfEnabled(options?: IdeogramServerOptions): Promise<EvalJobOrchestrator | null>`.

#### 27. [`src/server/standalone.ts`](../../src/server/standalone.ts) (Modify)

* **Type / Scope:** Production / E2E Standalone Node HTTP Server
* **Rationale & Proposed Changes:** Obtain the active orchestrator via `await bootLocalEvalOrchestratorIfEnabled(config)` inside `startIdeogramNodeServer(config?: StandaloneServerConfig)` (`StandaloneServerConfig` already extends `IdeogramServerOptions`), call `orchestrator?.markCleanShutdown()` inside server `close()` before `server.close()` (so active SSE streams close cleanly), and register `SIGINT`/`SIGTERM` shutdown hooks strictly inside the `if (isDirectEntry)` CLI block.

#### 28. [`src/state/ideogram-evals-store.ts`](../../src/state/ideogram-evals-store.ts) (Modify)

* **Type / Scope:** Browser `/evals` Reactive Signal Store
* **Rationale & Proposed Changes:**
  * *Phase 4:* Add `evalQueueSupported?: boolean` and `initialQueue?: EvalQueueSnapshotResponse` to `IdeogramEvalsBootstrap`.
  * *Phase 5:* Replace in-browser trial orchestration loops with 3-phase input packaging/uploading (`packaging` -> `uploading` -> `POST /api/evals/jobs` releasing `uploadSessionId`, with local `AbortController` support); add SSR-safe `connectLiveQueue()` and `disconnectLiveQueue()` methods opening `EventSource('/api/evals/events?sinceSeq=...')` only when `typeof EventSource !== 'undefined'` and `evalQueueSupported !== false`; decouple `inspectingRunId` and `followLiveRun`; route `enqueueSuiteRun`, `pauseJob`, `resumeJob`, `cancelJob`, `retryTrial`, `retryFailedTrials`, `generateImagesForTrial` (`kind: 'eval-retry-trials'` with `forceRender: true`), `rescoreRun`, `runSidecarCheck`, and `PATCH` `voteTrial` through the server APIs; preserve `infra_error` and `schema_reject` trial statuses inside `updateCriteria()`; and resolve dropped-fixture preview URLs via `/api/evals/staging/blobs/<visionWebp1024Sha256>` when tab-local `droppedBlobsByHash` is empty.

#### 29. `src/components/ideogram-evals-queue-strip.ts` (Create)

* **Type / Scope:** Reusable Lit + En Reve Queue Monitor Component
* **Rationale & Proposed Changes:** Implement `<ideogram-evals-queue-strip>` using semantic CSS classes (zero inline styles) and already-registered En Reve elements in `src/components/register-en-reve.ts` (`en-card`, `en-badge`, `en-button`, `en-button-group`, `<en-progress-bar label="...">`, `<en-alert ?open=${true}>`, `en-switch`). Render Phase 1 client upload status (`"Preparing & uploading inputs (X/Y staged, Z reused by SHA-256) — keep this tab open"` + `Abort Upload`), active and queued FIFO server jobs (`"Queued on server (#N in FIFO queue) — safe to close tab"` / `"Running on server — safe to close tab"`, plain-English wave & GPU wait labels, per-job `Inspect`, `Pause / Resume`, and `Cancel` buttons), and the `Follow live run` switch.

#### 30. [`src/components/define-evals.ts`](../../src/components/define-evals.ts) (Modify)

* **Type / Scope:** `/evals` Custom Element Registry
* **Rationale & Proposed Changes:** Import and register `ideogram-evals-queue-strip` (`IdeogramEvalsQueueStrip`) alongside `ideogram-evals-app` for Lit SSR Declarative Shadow DOM and client hydration.

#### 31. [`src/components/ideogram-evals-app.ts`](../../src/components/ideogram-evals-app.ts) (Modify)

* **Type / Scope:** `/evals` Workbench Shell Component
* **Rationale & Proposed Changes:**
  * Call `store.connectLiveQueue()` in `firstUpdated()` and `store.disconnectLiveQueue()` in `disconnectedCallback()`.
  * Keep `#evals-run-suite-btn` visible while server jobs run (`Run N Cases` when queue idle, `Enqueue N Cases (Queue #M)` when jobs are active, disabled only during local Phase 1 upload or when `!evalQueueSupported`), replacing global topbar `Pause`/`Cancel` buttons with `<ideogram-evals-queue-strip>`.
  * Attach/remove `window` `beforeunload` and automatic temporary Wake Lock strictly during Phase 1 packaging/upload, and rename `#evals-wake-lock-switch` to `Keep display awake while monitoring queue` with server-execution helper copy.
  * When `!evalQueueSupported`, render an upfront `Read-Only Preview (Local Node Server Required)` `<en-badge>` and `<en-alert ?open=${true}>`, and disable `Run / Enqueue`, `Retry`, `Re-score`, `Vote`, `Pin Baseline`, `Delete Run`, Trial Inspector `Generate Image(s)`, and fixture dropzones.
  * Render plain-English banners and trial badges for `halted_crash_loop` and `quarantinedCrashCount` runs.

#### 32. [`src/components/ideogram-evals-harvest-panel.ts`](../../src/components/ideogram-evals-harvest-panel.ts) (Modify)

* **Type / Scope:** Suites 9–10 Harvest Extraction Panel Component
* **Rationale & Proposed Changes:** Replace the duplicate standalone Vision Queue banner with `<ideogram-evals-queue-strip>` while **keeping `formatVisionQueueHeadline` and `formatVisionQueuePausedLabel` exported** for `src/components/ideogram-harvest-telemetry.ts`; render `/api/evals/staging/blobs/<sha256>` WebP preview URLs in Trial Inspector when viewing dropped fixtures from reattached tabs; and disable single-trial `Retry Trial` with plain-English helper text when a trial's dropped-fixture `measure_png8` plate has already been swept (`inputsState === 'preview_only' | 'expired'`).

#### 33. [`src/components/ideogram-evals-ref-panel.ts`](../../src/components/ideogram-evals-ref-panel.ts) (Modify)

* **Type / Scope:** Suite 12 ReferenceMultiLatent Fidelity Panel Component
* **Rationale & Proposed Changes:** Bind `Retry Trial`, `Retry N errors`, and `Re-score` disabled/busy states to server-broadcast `QueueJobSummary` for `activeRun.runId` (preventing multi-tab double submission), display retention countdown hints (`inputsExpiresAt`) next to `Retry N errors`, and show `quarantinedCrashCount` badges on crash-quarantined trial cells and Inspector cards.

#### 34. `tests/unit/evals-server-job-orchestrator.test.ts` (Create)

* **Type / Scope:** Vitest Deterministic Unit & Integration Suite
* **Rationale & Proposed Changes:** Verify all server orchestration, staging, crash-recovery, GPU arbitration, streaming, CSRF `403`, and serverless `501` contracts against isolated `mkdtemp` directories and injected `EvalExecutionPort` / `nowMs` clocks with zero real GPUs.

#### 35. [`tests/e2e/evals-workbench.spec.ts`](../../tests/e2e/evals-workbench.spec.ts) (Modify)

* **Type / Scope:** Playwright Real-Browser E2E & Accessibility Suite
* **Rationale & Proposed Changes:**
  * Isolate `startIdeogramNodeServer` to per-worker temp `evalsResultsDir` and `evalRuntimeDir` directories and back server-side model calls with an ephemeral local Node stub server for Ollama + ComfyUI instead of browser `page.route()` mocks.
  * Cover multi-suite FIFO enqueue, Phase 1 -> Phase 3 banner transitions, closing Tab A and reattaching live SSE + dropped-fixture WebP preview + `Follow live run` decoupling in Tab B, mid-run server restart auto-resume adopting an in-flight ComfyUI `prompt_id` (verifying `server.close()` resolves promptly with open SSE streams), `Cancel` / `Delete Run` ComfyUI `/queue` purge + immediate `measure_png8` GC sweep, read-only hosted mode (`enableLocalEvalQueue: false`), and `@axe-core/playwright` zero-violation checks.

#### 36. [`README.md`](../../README.md) (Modify)

* **Type / Scope:** Project Documentation
* **Rationale & Proposed Changes:** Document the local-Node `/evals` durable job queue architecture, local Ollama/ComfyUI daemon prerequisites, gitignored `evals-fixtures/.eval-runtime/` staging lifecycle, SSE live reattachment, restart recovery behavior, and read-only Netlify preview boundary.

#### 37. [`docs/BACKLOG.md`](../BACKLOG.md) (Modify)

* **Type / Scope:** Engineering Backlog Documentation
* **Rationale & Proposed Changes:** Mark the `/evals` track of *Server-Side Job Orchestration & Durable Background Queue* as delivered and scope the remaining backlog items to future Studio IndexedDB workflows (`/boards` batch generation, `/harvest` ingestion, and Phase 3B seed propagation) and Phase 4B dynamic multi-image ontology clustering (including server-side `[IMG_k]` bitmap header stamping).

### Verification Plan

* **Static Analysis, Formatting & Typechecking:**
  * `npm run typecheck` (`tsc --noEmit` strict mode, zero `any`, zero unused imports).
  * `npx biome check .` (formatting and lint rules clean).
  * `node .agents/skills/en-reve-app/scripts/audit-app-imports.mjs ./src` (exact registration parity with `src/components/register-en-reve.ts` and `src/components/define-evals.ts`, zero unknown `--en-*` hooks).
* **Compilation & SSR Build:**
  * `npm run build` (both Vite client bundle and SSR bundle compile cleanly with zero `node:*` leaks into client chunks and zero DOM global access at SSR evaluation time).
* **Deterministic Unit & Integration Tests (`npx vitest run`, zero real GPUs):**
  * *Streaming Bridge, CSRF & Body Limits:* `writeWebResponseToServerResponse` flushes `text/event-stream` chunks incrementally, handles backpressure without leaking `once(res, 'drain', { signal })` on abrupt client disconnect, and supports both `getReader()` and `AsyncIterable`; cross-site `Sec-Fetch-Site: cross-site` / mismatched `Origin` mutations return `HTTP 403` before `HTTP 501`; `resolveMaxBodyBytes` enforces `413 PayloadTooLargeError` across all new routes.
  * *PNG8 Header Validation:* `png-codec.ts` rejects Adam7 interlaced and `colorType=3` indexed PNGs with `UnsupportedPngError`, and `inspectPng8Header` distinguishes valid `<= 1024px` 8-bit non-interlaced PNGs from JPEGs, WebPs, EXIF-tagged PNGs, and oversized PNGs.
  * *Atomic `EvalResultsStorage` & Collision-Free Stems:* Interrupted `.tmp` files are swept on startup, concurrent `saveRun` + `PATCH /vote` + `saveBaseline` calls serialize cleanly with immediate synchronous `summary.json` / `index.json` flushes, Suite 11 `apply` and `replace` fixtures write distinct `trials/<stem>.json` files, `cache-resume` copies PNG artifacts across run directories, and a truncated `index.json` rebuilds from `runs/*/summary.json` + `baselines/*.baseline.json`.
  * *Session-Leased Staging & Role-Split Mark-and-Sweep GC:* Concurrent `preflight` (`uploadSessionId`) + `sweepUnreferencedBlobs` + `POST /api/evals/jobs` protects in-flight uploads during the 15-minute lease and releases the lease atomically upon commit; clean runs (including runs with low-rubric `failed` or `schema_reject` trials) immediately unlink heavy `measure_png8` / `compare_webp512` blobs while keeping compact `vision_webp1024` previews until `DELETE /api/evals/runs/:runId`; runs with `infra_error | error | cancelled` trials retain `measure_png8` for `24 hours` (verified via injected `nowMs()`).
  * *Mid-Wave Crash Recovery & Multi-Workflow ComfyUI `resumePromptId` Adoption:* Using `haltForCrashSimulation()` after `onPromptSubmitted('prompt-123')`, booting a second `EvalJobOrchestrator` against the same `evalRuntimeDir` adopts `'prompt-123'` across T2I/ReferenceMultiLatent renders, `runMagicPrompt` text jobs, and `ReferenceDeriver` BiRefNet/`rerender-edit` cache derivations with `POST /prompt` count `=== 1`, preserves `job.waveIntermediates` without re-running Qwen4, finishes Run 1, and drains queued Run 2.
  * *2-Strike `affectedTrialIds` Quarantine & 3-Strike Run Halt:* Simulating 2 unrecovered crashes on a step marks `affectedTrialIds` as `infra_error` (`quarantinedCrashCount: 2`), skips downstream wave steps for quarantined trials, preserves Wave `1..M` scores on non-destructive sidecar enrichment errors (`affectedTrialIds: []`), and transitions the run to `halted_crash_loop` (advancing FIFO to Run 2) only after 3 consecutive step crashes.
  * *Single-GPU Arbitration:* Suite 9/10 execution waits for an in-flight `/harvest` `VisionQueueManager` job without self-deadlock, pauses pending `/harvest` jobs, yields cooperatively when `isExternalInteractiveLeaseActive()` or external ComfyUI `/queue` work is present, releases `acquireEvalLease` while `paused`, and unloads all resident Ollama `/api/ps` models at `ollama -> comfy` transitions.
  * *Serverless Fail-Closed Gate & Backward-Compatible Existing Tests:* With `enableLocalEvalQueue: false`, `/evals` SSR bootstrap renders `evalQueueSupported: false` and all staging/queue/SSE/run-mutation/baseline endpoints return `HTTP 501 { code: 'local_runtime_required' }` while `GET /api/evals/runs` stays `200`; all 25 existing unit test files (including `harvest-phase4a-reference-fidelity.test.ts` with `enableAsyncVisionQueue: false` and `eval_run_id` `DELETE` purge) pass without modification.
* **End-to-End Browser & Accessibility Suite (`npm test` / `npx playwright test tests/e2e/evals-workbench.spec.ts`):**
  * Tab A drops a local PNG fixture, transitions from `"Preparing & uploading inputs (X/Y staged, Z reused by SHA-256) — keep this tab open"` to `"Queued on server (#N in FIFO queue) — safe to close tab"` / `"Running on server — safe to close tab"`, enqueues a second suite into the FIFO queue, and closes Tab A.
  * Tab B opens `/evals`, verifies live SSE wave/trial updates, dropped-fixture WebP preview in Trial Inspector, and `Follow live run` inspection decoupling.
  * Simulated server restart closes active SSE connections cleanly, adopts an in-flight ComfyUI `prompt_id`, and drains the remaining FIFO queue to completion.
  * `Cancel` and `Delete Run` purge ComfyUI `/queue` + `/interrupt` and sweep staged blobs on disk.
  * Hosted read-only mode (`enableLocalEvalQueue: false`) disables mutation controls upfront, and `@axe-core/playwright` reports zero accessibility violations on `/evals` including `<ideogram-evals-queue-strip>`.

---

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*

