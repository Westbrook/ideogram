# Backlog & Roadmap

Prioritized engineering backlog for the Ideogram 4.6 Dev Prompt & Generation Studio across authoring surfaces, `/harvest`, `/elements`, `/evals`, and shared backend infrastructure.

---

## Important

### Server-Side Job Orchestration & Durable Background Queue

**Status:** `/evals` foundation implemented (`docs/designs/evals-server-job-orchestration.md`); Studio IndexedDB workflows & full UI wiring pending · **Priority:** Important

Today, long-running multi-step workflows (including all `/evals` batch runners, multi-artboard generation loops, and serial LLM propagation batches) execute their orchestration loop inside the browser tab. Even with the opt-in **Keep screen awake** toggle (`navigator.wakeLock`) in `/evals`, a browser refresh, tab close, hidden-tab timer throttling, OS sleep on a closed lid, or crash interrupts work mid-flight.

Moving orchestration into a durable server-side job queue (for local standalone deployments; gracefully gated with HTTP `501` / disabled on hosted stateless Netlify Functions per `AGENTS.md`) will unlock resilient, fire-and-forget execution across the entire studio.

#### Key Architectural Capabilities

- **Durable job records & checkpointing:** Persist job definitions, per-step status, artifacts, and error details to local disk so jobs survive browser refreshes, tab closes, and server restarts (resumable from the last completed wave or item).
- **Server-owned GPU lease & VRAM handoff arbitration:** Coordinate `ollama-unload` ↔ `comfy-free` transitions and single-active-GPU-job serialization centrally across all concurrent browser tabs, rather than per-tab polling loops.
- **Unified progress stream & cancellation:** Expose SSE (with polling fallback) for live progress updates, per-step logs, pause/resume/cancel, and clean reattachment from any tab or device.
- **Safe hosted-mode degradation:** Keep the hosted Netlify deployment stateless and fail closed (`501 local_runtime_required`) unless a dedicated external worker backend is explicitly approved.

#### Work That Benefits — Current `/evals`

- **All existing eval suites:** Suites 1–10 (Generation), Suite 10 (Harvest Extraction), Suite 11 (Seed-Modifier Merge), and Suite 12 (`ReferenceMultiLatent` Fidelity Shootout) — including unattended multi-hour `n=5 / k=3` sweeps across all 5 runtime-homogeneous waves.
- **Future eval suites:** Phase 4B multi-image ontology clustering evals, combined multi-reference (`character + costume`) shootouts, and scheduled or CLI-triggered regression runs.

#### Work Beyond Current `/evals` That Benefits

- **Batch Studio Generation (`/boards` & `/boards-pro`):** Multi-artboard sequential generation queues, Variation Matrix sweeps, Cross-Pollinate multi-frame remixes, and large 2 MP / 4 MP render batches that keep running even when the user closes the tab or switches devices.
- **Batch Seed Propagation & Deferred LLM Re-Apply (Phase 3B):** Running serial `qwen4:latest` diff-preview generation and re-apply across many consuming artboards/prompts after editing or refreshing a promoted `/elements` seed — including one-click **Resume propagation** for `stale` deferred consumers once Ollama reconnects.
- **Bulk `/harvest` Ingestion, Vision Extraction & Cutout Pre-Computation:** Queuing folders of reference stills for `qwen4:latest` extraction, `d1-omni:2b` entity confirmation, BiRefNet cutout pre-computation (`POST /api/harvest/derive-reference`), and Phase 4A.1 live `visualRefs` plate derivation (`cutout`, `rerender-edit`, `rerender-qwen4-ref`) without starving interactive studio requests.
- **Multi-Step Asset Derivation & Cleanup Pipelines:** Future location object-removal cleanup passes, multi-angle character/costume turnaround generation, and queued ComfyUI `Ideogram46MagicPrompt` rewrites with cold model-load waits (up to several minutes each).
- **Multi-Tab & Cross-Device Continuity:** Submitting a heavy render or extraction batch on one tab/machine and monitoring or inspecting completed artifacts from another tab or after restarting the browser.

---

## Planned Feature Phases

- **Phase 4A.1 — Live `visualRefs` Wiring:** Hydrate promoted `character`, `costume`, `location`, and `composition` `visualRefs` into live `ReferenceMultiLatent` attachments across `/canvas-pro`, `/boards`, and `/boards-pro` using the winning derivation mode selected by Phase 4A benchmarks.
- **Phase 4B — Curated Multi-Image Ontology Clustering:** Suite 14 (`harvest-clustering-v1`, see [harvest-clustering.md](designs/harvest-clustering.md)) implemented over the shared `/harvest` reducer (`src/harvest/harvest-clustering.ts`) with Set 1 Harbor manifest, 3-wave server executor, and `/evals` UI. Next: live `n=1` smoke run, baseline pin, and curating Sets 2–5.
- **Combined Multi-Reference Shootouts:** Suite 13 (`reference-multi-fidelity-v1`, see [reference-multi-fidelity.md](designs/reference-multi-fidelity.md)) pinned at `n=3` (`run_my9myode_lwdb`, `raw-bbox-qwen` `4/4` `pass^3`, `cutout-qwen` leads `cross-subject`).
- **Location Object-Removal Cleanup Pass:** Optional pre-processing workflow to remove foreground subjects/props from harvested `location` plates for clean background reuse.

---

## Deferred Follow-Ups

- **Legacy Surface Palette Adoption:** Adopt the Phase 3A/3B expanded 10-kind `/elements` registry and merge dialogs on Form Studio (`/`) and Classic Canvas (`/canvas`).
- **Optional 7 Sidecar Harvest Tags:** Add the optional extended sidecar tag set deferred from Phase 3A planning.
- **Persistent `/harvest-pro` & `/boards` Pasteboard Migration:** Deferred from Phase 3B / Phase 4A scopes.
