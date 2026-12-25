# Harvest Phase 3B — LLM-Managed Scene-Modifier Merging, Dual-Mode Costume Apply, Immediate Propagation / Fork-on-Diverge & `/evals` Seed-Merge Suite

*   **Author:** Westbrook Johnson
*   **Status:** Proposed
*   **Date:** 2026-12-24

--------------------------------------------------------------------------------

## Overview

Harvest Phase 3B completes the two-tier asset application model established in [Harvest Phase 3A](./harvest-phase3a-elements-registry-and-provenance.md).

It adds local-LLM (`qwen4:latest`) kind-scoped JSON-patch merging for the four scene-modifier asset kinds (`location`, `composition`, `time_of_day`, `season`) plus modifier-mode `costume` (applied onto an existing subject element alongside Phase 3A's offline deterministic `"Add as element"` mode). Every LLM merge runs behind an undoable **Accept / Discard** field-diff preview and is gated on local Ollama availability across `/boards`, `/boards-pro`, `/canvas-pro`, and `/elements`.

Each consuming artboard or active canvas session records compact text-only provenance for its applied seeds. When a depended-on seed is updated in `/elements` (either via Harvest `asset-refresh` or a minimal `/elements` seed editor dialog), an immediate **All / None / Some** propagation dialog lets the user re-apply the update to chosen consumers, fork the previous version (visible by default with a `"Forked"` badge) for opt-out consumers, or defer re-apply while offline. An additive LLM-only `/evals` benchmark suite measures schema validity and replacement fidelity without requiring ComfyUI renders.

## The Problem

Phase 3A introduced the 10-kind `/elements` registry, visual reference pinning, and Harvest snapshot refresh helpers, but deliberately stopped at deterministic application:

1. **Scene modifiers cannot be applied:** `location`, `composition`, `time_of_day`, and `season` cards render disabled in `/boards`, `/boards-pro`, and `/canvas-pro`, and `costume` can only append a standalone element rather than modifying a character's attire in place.
2. **No safe LLM merge contract or diff preview:** Existing `ollama-client.ts` methods use `stream: false`, `node-bridge.ts` omits `signal` on bridged Web `Request` objects (leaving orphaned Ollama inference holding the GPU lease after client cancellation), Ollama defaults to a 4,096-token context window, and index-based `computeDraftFieldDiffs()` hides `bbox`, `colorPalette`, and `styleBranch` mutations.
3. **Inconsistent offline gating and missing provenance plumbing:** `GET /canvas-pro` and `GET /elements` do not bootstrap Ollama status, `IdeogramCanvasProStore` never writes `paletteItemIds`, both `ideogram-canvas-pro-app.ts` and `ideogram-boards-pro-app.ts` hardcode `paletteItemsUsed: []`, and `ideogram-generations-app.ts` (which serves the `/elements` route) has not yet mounted `<ideogram-asset-card>` or wired `asset-refresh`.
4. **Cross-tab data loss and no seed-evolution workflow:** `artboardContentKey()` omits `paletteItemIds` and any seed ledger (causing open `/boards` tabs to ignore or overwrite external updates on their debounced autosave), `loadActiveCanvasSessionState()` drops optional `abstractMeta` (the `/canvas-pro` `AbstractScene` projection metadata), and `updateBoardArtboardInStorage()` lacks cross-tab lock serialization. Users have no way to preserve a previously applied seed when the underlying seed changes, choose which consumers adopt the update, or fork the legacy version for consumers that stay behind.
5. **No seed-merge regression harness:** `/evals` has no benchmark for initial apply or replacement across scene modifiers, and `ideogram-evals-store.ts` silently falls through on HTTP errors instead of separating infrastructure errors from model rejections.

## Goals

*   **Kind-Scoped LLM Merge Endpoint (`POST /api/ollama/merge-seed`):** Execute JSON patch merges with `allowFallback: false`, same-origin enforcement, `acquireInteractiveLease`, client-disconnect abort propagation from `node-bridge.ts` through streaming NDJSON, Ollama structured-output `format` + `think: false`, explicit `num_ctx: 8192`, server-side `compileAndValidateFormDraft()` (`<= 6,200` chars / `<= 2,048` tokens, preserved `photo`/`art_style`, untouched non-target elements), and structured latency/token telemetry.
*   **Undoable Field-Diff Preview & Shared Diff Engine:** Extract and upgrade `computeDraftFieldDiffs()` into one shared SSR-safe ID-keyed diff helper covering `highLevelDescription`, `styleBranch`, `aesthetics`, `lighting`, `photo`/`artStyle`, `colorPalette`, `background`, and per-element `desc`/`bbox`/`colorPalette`. Provide one SSR-safe `SeedMergeController` and reusable `<ideogram-seed-merge-dialog>` (`<en-dialog>`) committing accepted merges as a single coalesced undo step.
*   **Dual-Mode `costume` & Safe `composition` BBox Suggestions:** Expose `"Add as element"` (offline deterministic) and `"Apply to character"` (LLM merge with unambiguous target-element selection) on `costume` items without nested `<button>` markup. Keep `elements[].bbox` immutable by default on `composition` merges, with validated non-text `suggestedBboxAdjustments` (`[0..1000]`) exposed as a default-OFF opt-in toggle in the diff preview (dropping invalid suggestions while preserving the valid narrative patch).
*   **Uniform Offline Gating:** Bootstrap and poll `ollamaStatus` (`reachable && hasNormalizeModel`, where `hasNormalizeModel` indicates `qwen4:latest` is available locally) on `/boards`, `/boards-pro`, `/canvas-pro`, and `/elements`. Disable LLM scene-modifier apply and LLM re-apply controls when offline while keeping deterministic kinds, `costume` `"Add as element"`, and seed editing + offline **Fork now** / **Defer re-apply** functional offline.
*   **Per-Consumer Seed Ledger, Immediate All / None / Some Propagation & Visible Fork-on-Diverge:** Persist compact text-only `appliedSeeds` entries on `BoardArtboardRecord` and `ActiveCanvasSessionRecord` (keeping `DB_VERSION = 2` and `ActiveCanvasSessionRecord.version = 1`). Whenever a depended-on seed is updated in `/elements` (via Harvest `asset-refresh` or the minimal `/elements` seed editor dialog), immediately open the **All / None / Some** propagation dialog. Accepted consumers re-apply (with per-consumer diff preview for LLM kinds); opt-out consumers trigger deduplicated fork-on-diverge (visible by default with a `"Forked"` badge); offline LLM consumers may also choose **Defer re-apply** (`syncState: 'stale'`). Commit via a staged crash-safe write sequence with cross-tab `BroadcastChannel` reconciliation across `/boards`, `/boards-pro`, `/canvas-pro`, and `/canvas`.
*   **Additive LLM-Only `/evals` Seed-Merge Suite:** Add a dedicated `seed-merge-eval-runner.ts` and benchmark suite covering initial apply and replacement across all 5 LLM-merge kinds (`location`, `composition`, `time_of_day`, `season`, modifier-mode `costume`), recording `infra_error` on HTTP `503`/network/abort and `schema_reject` on HTTP `422`, requiring zero ComfyUI renders by default, and leaving existing `evals-results/` and pinned Harvest baselines untouched.

## Non-Goals

*   **7 Speculative Sidecar Tags:** `cameraOptics`, `lightingRig`, `weatherAtmosphere`, `materialsPatina`, `spatialPortals`, `poseActionProps`, and `diegeticSignage` remain out of scope (tracked in `## Future Improvements`).
*   **Mutating Historical Generations:** `StoredGenerationRecord` entries are immutable historical provenance and are never modified by propagation or forking.
*   **Form Studio (`/`) & Classic Canvas (`/canvas`) Seed-Merge UI:** Neither `/` nor `/canvas` gains LLM seed-merge or propagation initiation UI in Phase 3B (only passive `'session'` BroadcastChannel reload on `/canvas` is added to prevent clobbering shared `ActiveCanvasSessionRecord` state).
*   **Inline Seed Editing in Board/Canvas Sidebars:** Manual seed editing is scoped to one minimal `<en-dialog>` on `/elements`, not inline forms inside `/boards`, `/boards-pro`, or `/canvas-pro` sidebars.
*   **IndexedDB or Session Schema Version Bumps:** Do not bump `ideogram-studio-workspace` past `DB_VERSION = 2` or `ActiveCanvasSessionRecord.version` past `1`.
*   **Phase 4 / Phase 5 Scope:** Deep clustering evals, `ReferenceMultiLatent` crop-vs-cutout benchmarks, `/harvest-pro`, and `/boards` pasteboard migration remain deferred.

## Open Questions

None.

## Critical User Journeys (CUJs)

### CUJ 1: Apply a Scene-Modifier Seed with Undoable Diff Preview
*   **Given**: Local Ollama is online with `qwen4:latest` available, and the user has an active artboard on `/boards` or `/boards-pro` (or an active scene on `/canvas-pro`) containing a valid prompt draft.
*   **When**: The user applies a `location`, `time_of_day`, or `season` seed from the asset palette or Just-In-Time (JIT) idea palette.
*   **Then**: Generation controls pause while the server streams a kind-scoped patch (cancellable at any time), and a diff preview dialog opens showing before/after changes across affected fields (`highLevelDescription`, `lighting`, `colorPalette`, `background`, and matched elements). Clicking **Accept** applies the patch, records the applied seed in the consumer's ledger, and creates one undo step; pressing Undo reverts both the prompt fields and the ledger entry. Clicking **Discard** leaves the draft and ledger unchanged.

### CUJ 2: Dual-Mode `costume` Application (Element vs. Character Modifier)
*   **Given**: The user views a `costume` seed in `/boards`, `/boards-pro`, or `/canvas-pro`.
*   **When**: The user clicks **Add as element** (works online or offline), or clicks **Apply to character** while Ollama is online.
*   **Then**: **Add as element** deterministically appends the costume as a standalone element with no LLM call and records its element ID in the ledger. **Apply to character** auto-targets when exactly 1 explicitly character/subject-linked element exists, opens a target picker listing all `type === 'obj'` elements (with character/subject elements prioritized and badged) when multiple candidates or only generic objects exist, or shows inline guidance when zero `type === 'obj'` elements exist. The resulting merge modifies only the targeted element's `desc` (and optional element `colorPalette`) plus an optional `highLevelDescription` summary update, leaving all other elements, bounding boxes, and verbatim text untouched.

### CUJ 3: Uniform Offline Gating Without Fallback Corruption
*   **Given**: Local Ollama is unreachable or lacks `qwen4:latest`.
*   **When**: The user opens `/boards`, `/boards-pro`, `/canvas-pro`, or `/elements`.
*   **Then**: Deterministic kinds (`element`, `character`, `style`, `background`, `color-palette`) and `costume`'s **Add as element** remain enabled and function normally. Scene-modifier apply buttons (`location`, `composition`, `time_of_day`, `season`) and `costume`'s **Apply to character** are disabled with an offline status explanation (never falling back to string concatenation). In `/elements`, saving an edited seed or refreshing from Harvest still works offline: the propagation dialog disables LLM re-apply checkboxes while offering **Fork now** (preserving the old version for non-following consumers) or **Defer re-apply (keep linked)** (marking the consumer stale until Ollama reconnects).

### CUJ 4: Immediate All / None / Some Propagation & Visible Fork-on-Diverge
*   **Given**: A `location` seed `"Harbor Pier"` is currently applied to Artboard A and Artboard B on `/boards` (and optionally the active `/canvas-pro` session), and Ollama is online.
*   **When**: The user edits `"Harbor Pier"` in the `/elements` seed editor dialog (or clicks `asset-refresh` from `/harvest`) to `"Foggy Iron Pier"` and confirms save.
*   **Then**: The **All / None / Some** propagation dialog opens immediately in `/elements` listing all mutable consumers (excluding immutable historical generation records). If the user selects Artboard A to update and leaves Artboard B unchecked:
    1. Artboard A runs a replacement merge (`"Harbor Pier"` -> `"Foggy Iron Pier"`) and shows its before/after field diff inside the dialog for explicit **Accept** or **Discard** (discarding converts Artboard A to fork-on-diverge).
    2. Artboard B triggers **fork-on-diverge**: a frozen fork of `"Harbor Pier"` is created (or reused via deduplication) with a visible `"Forked"` badge in `/elements` and palettes, preserved Harvest visual-reference pins, and Artboard B's ledger repointed to the fork ID while its prompt stays unchanged.
    3. Committing persists the seed, fork, and accepted consumer updates in a crash-safe write order, and any open `/boards`, `/boards-pro`, `/canvas-pro`, or `/canvas` tab reconciles the updated state automatically without clobbering. Cancelling the dialog before commit leaves the seed and all consumers untouched.

### CUJ 5: `composition` Merge with Default-OFF BBox Suggestions
*   **Given**: A draft contains 2 subject elements and 1 `text` element with hand-placed bounding boxes, and the user applies a `composition` seed (`"rule-of-thirds left-weighted hero"`).
*   **When**: The diff preview dialog opens with the proposed patch.
*   **Then**: By default, only narrative/framing fields (`highLevelDescription`, `background`, element `desc`) are applied and all `elements[].bbox` values remain immutable. If the model returned valid non-text `suggestedBboxAdjustments` (`[0..1000]`), they appear behind an explicit, default-OFF checkbox in the dialog; invalid suggestions (e.g., targeting `type === 'text'` or out-of-range coordinates) are silently dropped without failing the valid narrative patch.

### CUJ 6: Additive LLM-Only `/evals` Seed-Merge Benchmark
*   **Given**: The developer opens `/evals` to evaluate `POST /api/ollama/merge-seed` quality across models or prompt revisions.
*   **When**: The developer runs the **Seed-Modifier Merge** suite (with Ollama running, or with Ollama intentionally stopped).
*   **Then**: The suite executes with zero ComfyUI renders by default, scoring initial apply and replacement trials on schema validity, char/token budget, non-target preservation, and structured cue adoption/removal. If Ollama is offline or returns HTTP `503`/network abort, the trial is recorded as `infra_error`; if the server rejects an invalid model patch with HTTP `422`, the trial is recorded as `schema_reject` (never silently falling back to the unmerged prompt). Existing `evals-results/` and pinned Harvest baselines remain untouched.

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### Terminology & Existing Surface Map
*   **En Reve (`<en-*>`):** Project Lit web-component design system (`@en-reve/elements`).
*   **JIT Idea Palette (`<ideogram-jit-idea-palette>`):** Compact Just-In-Time palette drawer used in `/boards-pro` and `/canvas-pro` (distinct from the full `<ideogram-asset-palette>` sidebar in `/boards`).
*   **`/elements` Shell (`src/components/ideogram-generations-app.ts`):** Hosts both generation history and the `/elements` reusable asset catalog.
*   **`abstractMeta` (`ActiveCanvasSessionRecord.abstractMeta`):** Stores `/canvas-pro`'s `AbstractScene` spatial layout (`AbstractIdeaRegion[]` with `kind: 'subject' | 'copy'`) alongside the compiled `IdeogramFormDraft`.
*   **`hasNormalizeModel` (`OllamaServiceStatus.hasNormalizeModel`):** Existing status flag verifying that `qwen4:latest` is pulled and callable in local Ollama.
*   **Automatic Harvest Pin Ref-Counting:** `saveSharedPaletteItem()` extracts pinned `contentHash` values from `visualRefs` and increments/decrements reference counts in `ideogram-harvest-v1` so referenced image crops are never garbage-collected.

### 1. End-to-End Architecture & Data Flow

```mermaid
flowchart TD
  subgraph Surfaces["Studio Surfaces (/boards, /boards-pro, /canvas-pro, /elements)"]
    PAL["Asset & JIT Palettes\n(Dual-mode costume + scene modifiers)"]
    EDIT["Seed Edit Dialog / Harvest Refresh\n(ideogram-asset-card on /elements)"]
    CTRL["SeedMergeController\n(SSR-safe signal state machine,\nsingle in-flight slot, AbortController)"]
    DIFF["ideogram-seed-merge-dialog\n(ID-keyed diff, Accept/Discard,\ndefault-OFF bbox toggle)"]
    PROP["ideogram-seed-propagation-dialog\n(All / None / Some, Fork-on-Diverge,\nOffline Defer / Stale Resume)"]
  end

  subgraph Server["Node API Server (src/server)"]
    BRIDGE["node-bridge.ts\n(req/res close -> Request.signal)"]
    API["POST /api/ollama/merge-seed\n(same-origin + outer acquireInteractiveLease)"]
    ENG["seed-merge-engine.ts\n(kind-scoped JSON patch + compileAndValidateFormDraft)"]
    OL["OllamaClient.mergeSeed()\n(stream: true, format JSON Schema, think: false)"]
  end

  subgraph Storage["Browser Storage (DB_VERSION=2, session v1)"]
    LOCK["navigator.locks('ideogram-workspace-mutation')"]
    PIN["ideogram-harvest-v1\n(Phase 1: pin fork visualRefs)"]
    IDB["ideogram-studio-workspace\n(Phase 2 single IDB tx: asset_palette + multi_canvases)"]
    LS["localStorage LS_ACTIVE_SESSION_KEY\n(Phase 3: ActiveCanvasSessionRecord)"]
    BC["BroadcastChannel 'ideogram-workspace-sync'\n(topics: 'boards' | 'session' | 'palette')"]
  end

  PAL --> CTRL
  EDIT --> PROP
  PROP --> CTRL
  CTRL --> BRIDGE --> API --> ENG --> OL
  ENG --> API --> CTRL --> DIFF
  DIFF -->|"Accept"| LOCK
  PROP -->|"Staged Commit"| LOCK
  LOCK --> PIN --> IDB --> LS --> BC
```

### 2. Backend: `src/server/node-bridge.ts`, `src/server/seed-merge-engine.ts` & `POST /api/ollama/merge-seed`

Prompt-merge domain logic is isolated in `src/server/seed-merge-engine.ts` so `src/server/ollama-client.ts` (3,082 lines) stays a thin streaming transport wrapper.

*   **Client-Disconnect Abort at the Bridge Layer (`src/server/node-bridge.ts`):**
    *   `incomingMessageToWebRequest(req, res?)` creates an `AbortController` and passes `signal: controller.signal` into `new Request(...)`, aborting only when the client disconnects before response completion (`res.on('close', ...)` when `!res.writableEnded`, avoiding false aborts on normal completed POST bodies). Every route in `api-handler.ts` inherits real `request.signal` cancellation automatically.
*   **Route, Security & Lease Discipline (`src/server/api-handler.ts`):**
    *   Enforce `isCrossSiteVisionRequest(request, url)` across `/api/ollama/*` routes: allow `same-origin` and loopback requests with absent `Origin`/`Sec-Fetch-Site` (SSR, Playwright, `/evals`), and reject `cross-site` browser requests with HTTP `403`.
    *   Enforce a `<= 128 KB` JSON request body cap on `POST /api/ollama/merge-seed` (HTTP `413` on overflow).
    *   Rely on the existing outer `handleIdeogramRequestWithGpuLease()` wrapper (`api-handler.ts:2114–2128`), which already acquires `acquireInteractiveLease(pathname)` for all `POST /api/ollama/*` routes (do not double-acquire inside the route handler).
    *   **`allowFallback: false`:** Never synthesize string-concatenated prompts on failure. Return HTTP `400` (malformed request / invalid kind / missing `targetElementId` for `costume`), `403` (cross-site), `413` (payload too large), `503` (Ollama unreachable or `hasNormalizeModel === false`), or `422` (unparseable JSON, disallowed field mutation, or failed `compileAndValidateFormDraft()`).
*   **Streaming Transport & Structured Output (`src/server/ollama-client.ts`):**
    *   `OllamaClient.mergeSeed(request, signal)` calls Ollama `/api/chat` with `stream: true`, `think: false`, per-kind JSON Schema via Ollama's native `format` parameter, `options: { num_ctx: 8192, num_predict: 2048, temperature: 0.2 }`, and `AbortSignal.any([signal, AbortSignal.timeout(45_000)])`.
*   **Request, Patch & Response Contracts (`src/server/seed-merge-engine.ts`):**
    *   `SeedMergeKind = 'location' | 'composition' | 'time_of_day' | 'season' | 'costume'`.
    *   `SeedMergeRequest`: `{ draft: IdeogramFormDraft; seed: { id: string; kind: SeedMergeKind; name: string; descriptor: string; colorPalette?: readonly string[] }; mode: 'apply' | 'replace'; previousSeed?: { name: string; descriptor: string; colorPalette?: readonly string[] }; targetElementId?: string; allowBboxSuggestions?: boolean }`.
    *   `SeedMergePatch`:
        ```ts
        interface SeedMergeElementPatch {
          readonly elementId: string;
          readonly desc?: string;
          readonly colorPalette?: readonly string[]; // <= 5 uppercase #RRGGBB
        }
        interface SeedMergePatch {
          readonly highLevelDescription?: string;
          readonly background?: string;
          readonly lighting?: string;
          readonly colorPalette?: readonly string[]; // <= 16 uppercase #RRGGBB
          readonly elementPatches?: readonly SeedMergeElementPatch[];
        }
        ```
    *   `SeedMergeSuggestedBbox`: `{ readonly elementId: string; readonly bbox: readonly [number, number, number, number]; readonly reason: string }`.
    *   `SeedMergeResponse`: `{ mergedDraft: IdeogramFormDraft; patch: SeedMergePatch; suggestedBboxAdjustments?: readonly SeedMergeSuggestedBbox[]; telemetry: SeedMergeTelemetry }`.
    *   `SeedMergeTelemetry`: `{ requestId: string; model: string; ollamaLoadMs: number; ollamaEvalMs: number; promptTokens: number; completionTokens: number; patchedFields: readonly string[]; rejectReason?: string }`.
*   **Kind-Scoped Allowlists & Server Validation Gate:**
    *   Out-of-scope top-level or element keys in `SeedMergePatch` are always rejected with HTTP `422` (`rejectReason: 'disallowed_field:<key>'`):
        *   `location`, `time_of_day`, `season`: `highLevelDescription`, `background`, `lighting`, `colorPalette` (`<= 16`), and `elementPatches` (`desc` only, keyed by existing `element.id`).
        *   `composition`: `highLevelDescription`, `background`, and `elementPatches` (`desc` only). Default `ElementFormDraft` coordinates (`bboxEnabled`, `yMin`, `xMin`, `yMax`, `xMax`) remain immutable. When `allowBboxSuggestions` is true, each `suggestedBboxAdjustments` entry is validated against existing `type === 'obj'` (never `type === 'text'`) elements with integer `[0..1000]` bounds (`y_min < y_max`, `x_min < x_max`); invalid suggestion entries are dropped without failing the valid narrative patch.
        *   `costume` (modifier mode): requires `targetElementId` matching an existing `type === 'obj'` element; only `elementPatches` targeting `targetElementId` (`desc` and optional `colorPalette <= 5`) plus optional `highLevelDescription` may change.
    *   After applying the patch onto a deep clone of `IdeogramFormDraft`, verify that `styleBranch`, element count, and every element's `id`, `type`, `text`, and default coordinate fields (`bboxEnabled`, `yMin`, `xMin`, `yMax`, `xMax`) are preserved, then run `compileAndValidateFormDraft()` (`<= 6,200` chars / `<= 2,048` tokens, `<= 16` global and `<= 5` element `#RRGGBB` colors). Failures return HTTP `422` with `rejectReason`.

### 3. Schema, Asset Registry & Crash-Safe Storage Durability

*   **Asset-Kind Registry (`src/schema/elements-registry.ts`):**
    *   Add `applyModes: readonly ('deterministic' | 'llm-merge')[]` (`costume`: `['deterministic', 'llm-merge']`; `location`, `time_of_day`, `season`, `composition`: `['llm-merge']`; others: `['deterministic']`) and `canApplySeedKind(kind, mode, ollamaStatus)`.
    *   Retain `@deprecated` `applyMode` and `PHASE3B_APPLY_DISABLED_TEXT` through Batch 1 so Batch 1 passes typecheck/build; remove both at the end of Batch 2 once all 4 UI consumers migrate.
*   **Per-Consumer Seed Ledger (`src/state/workspace-storage.ts`):**
    *   Add optional `appliedSeeds?: readonly AppliedSeedLedgerEntry[]` to `BoardArtboardRecord` and `ActiveCanvasSessionRecord` (keeping `DB_VERSION = 2` and `ActiveCanvasSessionRecord.version = 1`):
        *   `AppliedSeedLedgerEntry`: `{ seedId: string; kind: SharedPaletteKind; mode: 'element' | 'modifier'; targetElementId?: string; appliedName: string; appliedDescriptor: string; appliedPalette?: readonly string[]; appliedUpdatedAt: string; syncState: 'synced' | 'diverged' | 'stale' }`.
    *   **Ledger Keying & Replacement:**
        *   Singleton kinds (`location`, `time_of_day`, `season`, `composition`, `background`, `style`, `color-palette`): keyed by `kind`. Applying a new seed of the same kind replaces the prior ledger entry and removes the superseded `seedId` from `paletteItemIds` (and passes the prior entry as `previousSeed` for LLM kinds).
        *   Multi-instance kinds (`element`, `character`, `costume`): keyed by `(seedId, mode, targetElementId)`. Deterministic `element`, `character`, and `costume` (`mode: 'element'`) applications record the created element's `id` in `targetElementId` so propagation updates it in place (if that element was manually deleted, propagation skips/prunes the stale ledger entry or forks instead of duplicating).
    *   Entries are text-only metadata (never duplicating `visualRefs`/`promotedFrom`, never emitted into compiled Ideogram JSON). `/canvas-pro` tracks `paletteItemIds` on `draft.caption.paletteItemIds`.
*   **Fork-on-Diverge Provenance & Pin Preservation (`src/state/workspace-storage.ts`, `src/schema/elements-registry.ts`):**
    *   Add optional `forkedFrom?: { readonly paletteItemId: string; readonly entityId?: string; readonly forkedAt: string; readonly descriptorHash: string }` to `SharedPaletteItem`.
    *   Compute `descriptorHash` over the full canonical payload of the item's kind (normalized `name` plus all kind-specific content fields: `descriptor`/`element.desc`/`element.text`/`element.colorPalette`/`style` subfields/`palette`).
    *   When an opt-out consumer forks, reuse an existing fork matching `(forkedFrom.paletteItemId === originSeedId && forkedFrom.descriptorHash === descriptorHash)` or create a new `SharedPaletteItem` with a fresh `id`, `forkedFrom` populated, `promotedFrom` stripped (avoiding `fp:v1:<kind>:entity:<entityId>` dedupe collisions and false `Stale` badges), and `visualRefs` preserved (migrating any legacy `promotedFrom.contentHash` into `visualRefs` if not already present so `ideogram-harvest-v1` pin ref-counts remain intact).
    *   Repointed opt-out consumers set `seedId` to the fork ID and `syncState: 'synced'` (they match their frozen fork). Forked items are **visible by default** in `/elements` and palettes with a `"Forked"` badge.
*   **Staged Crash-Safe Write Protocol & Lock Discipline:**
    *   Because `ideogram-harvest-v1` (IDB), `ideogram-studio-workspace` (`asset_palette` + `multi_canvases` IDB), and `LS_ACTIVE_SESSION_KEY` (`localStorage`) span separate storage backends, propagation commits use a staged crash-safe sequence under `withWorkspaceMutationLock(fn)` (`navigator.locks.request('ideogram-workspace-mutation', fn)` with sequential promise-queue fallback):
        1. **Stage in memory (zero writes):** Compute `{ previousItem, nextItem }` without mutating storage (adding non-persisting `stageRefreshPromotedSnapshotFromHarvest()` to `src/harvest/harvest-snapshot-sync.ts`).
        2. **Phase 1 — Pin fork blobs (`ideogram-harvest-v1`):** If creating a new fork, pin its `visualRefs` hashes in `ideogram-harvest-v1` first (idempotent; unpin on failure).
        3. **Phase 2 — Single multi-store IDB transaction (`ideogram-studio-workspace`):** Open one `readwrite` transaction covering `['asset_palette', 'multi_canvases']` using unlocked `*InTx(tx, ...)` primitives (preventing Web Locks reentrancy deadlocks). Verify each target artboard's persisted `artboardContentKey()` against the key captured when its merge was dispatched (CAS); write the updated seed, any new fork, and all non-conflicting artboards together.
        4. **Phase 3 — `localStorage` session update & broadcasts:** If `/canvas-pro`'s active session was updated, write `ActiveCanvasSessionRecord` (preserving `appliedSeeds` and `abstractMeta`) and emit `broadcastWorkspaceChange('boards' | 'session' | 'palette')` (exported from `workspace-storage.ts`) on channel `'ideogram-workspace-sync'`.
    *   Every mutating writer (`/boards` 220ms debounced autosave, `/boards-pro`, `saveSharedPaletteItem`, `deleteSharedPaletteItem`, `updateBoardArtboardsInStorage`) acquires `withWorkspaceMutationLock()` at its public boundary while delegating internally to unlocked `*InTx` helpers.
    *   Update `artboardContentKey()` in `src/state/board-canvas-merge.ts` to include `ab.paletteItemIds` and `ab.appliedSeeds`, and subscribe `src/components/ideogram-canvas-app.ts` (`/canvas`) to `'session'` BroadcastChannel updates so `/canvas` reloads rather than clobbering `LS_ACTIVE_SESSION_KEY`.

### 4. Shared Diff Engine, Merge Controller, Dual-Mode UI & `/canvas-pro` Projection

*   **Unified ID-Keyed Diff Engine (`src/state/draft-field-diff.ts`):**
    *   Extract and upgrade `computeDraftFieldDiffs(before, after, suggestedBboxAdjustments?)` from `src/server/ollama-client.ts:616` into `src/state/draft-field-diff.ts` (re-exported from `ollama-client.ts` for existing `/`, `/canvas`, and coherency panel callers). Match `elements[]` by `element.id` and cover `highLevelDescription`, `styleBranch`, `aesthetics`, `lighting`, `photo`/`artStyle`, `colorPalette`, `background`, and per-element `desc`/`colorPalette`/`bbox` (mapping `[y_min, x_min, y_max, x_max]` ↔ `{ bboxEnabled, yMin, xMin, yMax, xMax }`).
*   **Headless `SeedMergeController` (`src/state/seed-merge-controller.ts`):**
    *   SSR-safe `signal-polyfill` state machine (`idle | proposing | previewing | applying | error`) with a **single in-flight slot** (`AbortController` + busy guard), `baseDraftRevision` staleness check, and a reactive `busy` signal. Host stores expose `seedMergeBusy` on their snapshot (`IdeogramBoardsSnapshot`, `CanvasProSnapshot`), and host shells (`IdeogramBoardsApp.#activeLlmReasons`, `IdeogramBoardsProApp`, `IdeogramCanvasProApp`) read `seedMergeBusy` to pause generation controls while a merge is in flight.
*   **Reusable `<ideogram-seed-merge-dialog>` (`src/components/ideogram-seed-merge-dialog.ts`):**
    *   Built with registered `<en-dialog>` (`@en-change` checking `detail.proposed === false`), `<en-button>`, `<en-badge>`, and `<en-checkbox>`. Renders ID-keyed before/after diffs from `computeDraftFieldDiffs()`, default-OFF `<en-checkbox>` for validated `composition` `suggestedBboxAdjustments`, staleness notice if `draftRevision` advanced, and **Accept** / **Discard** actions. Accepting commits the patch + `appliedSeeds` + `paletteItemIds` in one coalesced undo step.
*   **Dual-Mode `costume`, Character-Element Targeting & Palette Events:**
    *   Refactor `<ideogram-jit-idea-palette>` cards from `<button>` to `<article>` so `costume` renders sibling `<en-button size="small">` actions (**Add as element** offline-capable, **Apply to character** gated on `canApplySeedKind`) without nested buttons.
    *   Extend existing `apply-palette-item` (`<ideogram-jit-idea-palette>`) and `palette-apply` (`<ideogram-asset-palette>`) event details with optional `mode?: 'element' | 'modifier'` (default `'element'`) and update listeners in `ideogram-boards-app.ts`, `ideogram-boards-pro-app.ts`, and `ideogram-canvas-pro-app.ts`.
    *   **Character-element candidate rule:** All `type === 'obj'` elements are eligible targets in the `<en-select>` picker, with elements linked to `kind === 'character'` in `appliedSeeds` or `AbstractIdeaRegion.kind === 'subject'` prioritized and badged. Auto-target without a picker only when exactly 1 explicitly character/subject-linked element exists; show inline guidance only when `0` `type === 'obj'` elements exist.
*   **`/canvas-pro` `AbstractScene` Projection & Uniform Offline Gating:**
    *   Bootstrap `ollamaStatus` in `GET /elements` (Batch 1 via `IdeogramGenerationsInitialBootstrap`) and `GET /canvas-pro` (Batch 2 via `IdeogramCanvasProBootstrap`) plus visibility-aware polling on `/boards-pro`, `/canvas-pro`, and `/elements`.
    *   Wire `IdeogramBoardsStore.buildProvenanceForArtboard()` into `ideogram-boards-pro-app.ts:720` and real `paletteItemsUsed` into `ideogram-canvas-pro-app.ts:602` (eliminating both hardcoded `paletteItemsUsed: []`).
    *   In `/canvas-pro`, `IdeogramFormDraft.caption.elements[].id` maps 1:1 to `AbstractScene.ideas[].id`; `applySeedMergeToCanvasPro()` updates both the compiled `IdeogramFormDraft` and the corresponding `AbstractScene` / `abstractMeta` (`sceneSummary`, `background`, `lighting`, `palette`, and matching `idea.description` / `idea.bbox`) so subsequent spatial edits never overwrite accepted LLM merges.

### 5. Immediate Propagation, Minimal `/elements` Seed Editor & Offline Deferral

*   **`/elements` Card Mounting & Minimal Seed Editor (`src/components/ideogram-generations-app.ts`):**
    *   Render `<ideogram-asset-card>` in the `/elements` catalog grid (preserving existing `asset:<id>` scroll-focus attributes), wire `asset-refresh` to `stageRefreshPromotedSnapshotFromHarvest()`, and wire `asset-edit` to a minimal `<en-dialog>` seed editor on `/elements` (editing `name`, `descriptor` or `element.desc`, and optional `colorPalette`).
*   **Mutable Consumer Discovery (`src/state/seed-propagation.ts`):**
    *   `findMutableSeedConsumers(seedId)` inspects `listMultiBoardCanvases()` and `loadActiveCanvasSessionState()` for references to `seedId` in `appliedSeeds` or `draft.caption.paletteItemIds` / `paletteItemIds`, excluding immutable `StoredGenerationRecord` entries.
    *   For pre-3B `paletteItemIds`-only consumers lacking `appliedSeeds`, use the pre-update seed record as `previousSeed` (or mark fork-only if `costume` `mode`/`targetElementId` is ambiguous).
*   **Immediate `<ideogram-seed-propagation-dialog>` (`src/components/ideogram-seed-propagation-dialog.ts`):**
    *   Opens immediately whenever a staged edit or Harvest refresh affects `>= 1` mutable consumer. Displays the seed diff (`previousDescriptor -> nextDescriptor`), **All / None / Some** consumer selection, and per-consumer row states (`pending | proposing | preview_ready | accepted | discarded_to_fork | deferred_stale | error | stale_conflict`).
    *   **Online execution:** Checked deterministic consumers re-apply without Ollama; checked LLM consumers iterate serially through `POST /api/ollama/merge-seed` (`mode: 'replace'`, `previousSeed` + `seed`) and show per-consumer ID-keyed diffs for **Accept** or **Discard** (Discard converts that row to `discarded_to_fork`; HTTP `422`/`503`/timeout allows per-row **Retry** or **Fork instead**).
    *   **Offline execution:** LLM re-apply checkboxes are disabled with an offline notice; each LLM consumer offers **Fork now** (`discarded_to_fork`) or **Defer re-apply (keep linked)** (`deferred_stale`, keeping `seedId` linked with its original `appliedDescriptor` preserved across consecutive offline edits and setting `syncState: 'stale'`). Once Ollama reconnects, `<ideogram-asset-card>` on `/elements` displays a **Resume propagation** action that re-opens `<ideogram-seed-propagation-dialog>` for stale consumers.
    *   **Cancel & Cross-Tab Sync:** Dismissing/cancelling the dialog aborts with zero storage writes. On commit, the staged crash-safe write sequence runs; open consumer tabs reconcile via `BroadcastChannel` without pushing an external undo snapshot (preserving fork provenance integrity).

### 6. Additive LLM-Only `/evals` Seed-Merge Suite

*   **Eval Types & Dedicated Runner (`src/state/eval-metrics.ts`, `src/state/seed-merge-eval-runner.ts`):**
    *   Extend `EvalTrackKind` in `src/state/eval-metrics.ts` with `'seed-merge'`, extend `EvalTrialRecord['status']` with `'infra_error' | 'schema_reject'` (segregating `infra_error` from model pass-rate denominators in `summarizeEvalTrials()`), and register the additive **Seed-Modifier Merge** suite in `SEEDED_EVAL_SUITES`.
    *   Update `runSelectedSuite()` in `src/state/ideogram-evals-store.ts` to route `trackKind === 'seed-merge'` exclusively to `seed-merge-eval-runner.ts` (zero ComfyUI T2I calls by default) and update binary `trackKind === 'harvest-extraction'` checks in `src/components/ideogram-evals-app.ts` so `'seed-merge'` renders its own telemetry/status badges instead of falling into `'generation'`.
    *   Never fall through to the unmerged base prompt on HTTP error: HTTP `503`/network/abort → `infra_error`; HTTP `422` → `schema_reject`.
*   **Fixtures, Rubric & Thresholds (`src/state/seed-merge-eval-suite.ts`):**
    *   Fixtures covering `mode: 'apply'` and `mode: 'replace'` across `location`, `time_of_day`, `season`, `composition` (default bbox-locked + opt-in bbox suggestions), and modifier-mode `costume`.
    *   Deterministic checks: `compileAndValidateFormDraft()` validity, char/token cap, `styleBranch` preservation, non-target element immutability, plus structured synonym/stem cue groups for adoption and forbidden-cue lists for replacement removal.
    *   **Pass/Fail Gates:** `100%` Ideogram schema validity & non-target immutability, `< 5%` `schema_reject` rate. Existing `evals-results/` and pinned Harvest baselines remain untouched.

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: Omit All / None / Some Propagation and Fork-on-Diverge
*   **Pros:** Removes `<ideogram-seed-propagation-dialog>`, `appliedSeeds` ledger tracking, fork deduplication, and cross-tab batch writes from Phase 3B.
*   **Cons:** Updating or refreshing a seed in `/elements` either strands existing artboards with mismatched provenance or overwrites their prompts without consent, breaking world-building continuity across boards.
*   **Reason for Rejection:** Preserving previously applied seeds on non-following artboards via explicit opt-in propagation and fork-on-diverge is a core world-building requirement for reusable seeds.

### Alternative B: Pull-Based Pending Propagation Mailbox (Deferring All Approvals to Consumer Tabs)
*   **Pros:** Decouples `/elements` seed updates from running LLM merges inside `/elements`.
*   **Cons:** Separates approval from the seed edit that caused it; users must visit each affected board later to reconstruct why a pending update badge appeared.
*   **Reason for Rejection:** Raising the approval UI immediately at the seed update site keeps cause and effect together in context, while offline `syncState: 'stale'` deferral handles temporary Ollama downtime without forcing unwanted forks.

### Alternative C: Full-Caption LLM Rewrites Instead of Kind-Scoped JSON Patches
*   **Pros:** Single generic system prompt across all five kinds without per-kind allowlist schemas.
*   **Cons:** Emits the entire caption JSON on every edit (increasing output token count and latency), risks exceeding Ollama's default 4,096-token context window, and makes accidental edits to unrelated elements, verbatim text, or `photo`/`art_style` branches harder to prevent.
*   **Reason for Rejection:** Kind-scoped JSON patches with Ollama structured-output `format` schemas minimize output tokens and allow deterministic server-side protection of all non-target fields.

### Alternative D: Allow `composition` to Mutate `elements[].bbox` Inside the Default Patch
*   **Pros:** One-step spatial reflow when applying a composition seed.
*   **Cons:** Unconstrained LLM coordinate edits can collide with hand-positioned subjects and `type === 'text'` overlays, forcing users to discard otherwise useful narrative framing updates.
*   **Reason for Rejection:** Keeping `elements[].bbox` immutable by default while exposing validated non-text `suggestedBboxAdjustments` behind a default-OFF opt-in toggle protects hand-placed layouts without blocking opt-in spatial suggestions.

### Alternative E: Create a Separate Parallel Diff Engine Alongside `computeDraftFieldDiffs()`
*   **Pros:** Zero edits to existing `/`, `/canvas`, or coherency panel diff callers.
*   **Cons:** Duplicates draft-diffing logic across two modules and leaves existing index-matching and missing-field blind spots unfixed on older surfaces.
*   **Reason for Rejection:** Extracting and upgrading `computeDraftFieldDiffs()` into one shared SSR-safe `src/state/draft-field-diff.ts` module fixes all surfaces simultaneously with a single source of truth.

### Alternative F: Hide Forked Legacy Seeds Behind an `"Archived forks"` Toggle
*   **Pros:** Keeps `/elements` grids smaller when a single seed is edited repeatedly across divergent boards.
*   **Cons:** Hides active dependencies of non-following artboards and prevents users from intentionally reusing a preserved variant on a new artboard.
*   **Reason for Rejection:** Showing forked legacy seeds by default with a `"Forked"` badge and `(originSeedId, descriptorHash)` deduplication keeps active artboard dependencies transparent and reusable.

--------------------------------------------------------------------------------

## Risks & Mitigations

*   **Multi-Consumer Propagation Latency & Partial Failures:** Serial LLM merges across `N` consumers can take tens of seconds and fail mid-batch (`422`/`503`/timeout). **Mitigation:** `<ideogram-seed-propagation-dialog>` tracks per-consumer row state with per-row **Retry** or **Fork instead**, and supports cancelling without mutating storage.
*   **Cross-Tab Concurrent Edits During Open Propagation Dialog:** An open `/boards` tab can edit an artboard while the user reviews diffs in `/elements`. **Mitigation:** Phase 2 of the staged commit checks each target artboard's persisted `artboardContentKey()` inside `withWorkspaceMutationLock()`; stale rows transition to `stale_conflict` for targeted re-run or fork instead of silently clobbering edits.
*   **Cross-Database Pin / Storage Crash Windows & `QuotaExceededError`:** Pinning blobs in `ideogram-harvest-v1`, writing `ideogram-studio-workspace`, and updating `localStorage` cannot share a single atomic transaction. **Mitigation:** Execute pins before IDB writes (unpinning on IDB failure), write `asset_palette` + `multi_canvases` in a single multi-store IDB transaction, and surface `QuotaExceededError` without corrupting existing records.
*   **LLM Output Truncation or Schema Rejection (`422`):** Thinking tokens or verbose rewrites can exhaust `num_predict` or emit invalid JSON. **Mitigation:** Pass `think: false`, per-kind Ollama `format` JSON Schema, `num_ctx: 8192`, `num_predict: 2048`, and validate via the `/evals` Seed-Modifier Merge suite (`< 5%` `schema_reject` threshold).
*   **Fork Card Growth Under Repeated Edits:** Repeatedly diverging a single seed across many boards creates multiple visible `"Forked"` cards. **Mitigation:** Deduplicate forks by `(originSeedId, descriptorHash)`; optional `"Hide forks"` filtering is noted under `## Future Improvements`.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy:**
    *   Enforce `isCrossSiteVisionRequest(request, url)` across `/api/ollama/*` (allowing `same-origin` and loopback requests without `Origin`/`Sec-Fetch-Site`; rejecting `cross-site` with HTTP `403`) and cap `POST /api/ollama/merge-seed` JSON bodies at `<= 128 KB` (HTTP `413`).
    *   Never log or commit `.env` secrets or raw image binaries; `appliedSeeds` stores only text metadata and never leaks into compiled Ideogram JSON payloads.
*   **Performance & Latency:**
    *   Kind-scoped JSON patches with Ollama `format` schemas and `think: false` minimize generation tokens.
    *   `node-bridge.ts` abort plumbing + `stream: true` NDJSON reading + `AbortSignal.any([request.signal, AbortSignal.timeout(45_000)])` ensures client cancellations immediately abort upstream Ollama inference and release `acquireInteractiveLease`.
    *   Single in-flight slot in `SeedMergeController` and serial iteration in `<ideogram-seed-propagation-dialog>` prevent VRAM thrashing.
*   **Durability, Rollout & Rollback:**
    *   Zero IndexedDB `DB_VERSION` bump (stays `2`) and zero `ActiveCanvasSessionRecord.version` bump (stays `1`); all new fields (`appliedSeeds`, `forkedFrom`) are optional.
    *   `withWorkspaceMutationLock()` + single multi-store IDB transaction + `artboardContentKey()` CAS prevent cross-tab lost updates.
    *   **Rollback behavior:** Reverting Phase 3B leaves stored `appliedSeeds` and `forkedFrom` fields ignored by Phase 3A readers, while any persisted forked `SharedPaletteItem` records remain visible in `asset_palette` as unbadged standalone palette entries with their `visualRefs` pins intact.
*   **Accessibility, En Reve Compliance & Bundle Isolation:**
    *   All new dialogs, buttons, badges, checkboxes, and selects use registered `<en-*>` components (`size="small"`, `@en-change` dismissal, keyboard focus management, zero nested `<button>` markup in `<ideogram-jit-idea-palette>`).
    *   Non-harvest bundles (`/boards`, `/boards-pro`, `/canvas-pro`, `/elements`) must remain isolated from Harvest WebGPU/archive modules (`pasteboard-gpu-plane`, `ideogram-pasteboard-stage`, `ideogram-harvest-store`, `fflate`), verified by `tests/unit/harvest-phase2e-bundle-and-enreve.test.ts`.

--------------------------------------------------------------------------------

## Additional Resources

*   [Harvest Phase 3A Design Spec](./harvest-phase3a-elements-registry-and-provenance.md)
*   [Harvest Phase 2E Design Spec](./harvest-phase2e-insitu-drawer-and-generations.md)
*   [Ideogram 4.6 Dev Schema & Playbook](../../.agents/skills/ideogram-diffusionbear/references/schema-and-empirical-playbook.md)

## Future Improvements

*   **7 Speculative Sidecar Tags:** Extend the taxonomy and LLM merge allowlists with `cameraOptics`, `lightingRig`, `weatherAtmosphere`, `materialsPatina`, `spatialPortals`, `poseActionProps`, and `diegeticSignage` once the core 5 LLM-merge kinds have stable `/evals` baselines.
*   **Propagation UX Enhancements:** Optional 1-deep lookahead prefetch during multi-consumer review and a non-default `"Hide forks"` filter in `/elements` if fork counts grow.
*   **Legacy Surfaces & Phase 4 / Phase 5:** Form Studio (`/`) and Classic Canvas (`/canvas`) palette adoption, deep clustering evals, `ReferenceMultiLatent` crop-vs-cutout benchmarks, `/harvest-pro`, and `/boards` pasteboard migration.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

All files below are grouped into three independently buildable batches so `npm run typecheck`, `npx vitest run`, and `npm run build` pass after every batch.

### Target Files to Create/Modify

#### Batch 1: Backend Engine, Bridge Abort, Asset Registry, Storage Durability & Core State

1.  **`src/server/node-bridge.ts`** (Modify)
    *   **Type / Scope:** Node-to-Fetch Request Bridge.
    *   **Proposed Changes:** Wire an `AbortController` to client disconnect (`res.on('close', ...)` when `!res.writableEnded`) inside `incomingMessageToWebRequest()` and attach `signal: controller.signal` to `new Request(...)` so all `api-handler.ts` routes receive real cancellation signals without aborting completed POST bodies.
2.  **`src/server/seed-merge-engine.ts`** (Create)
    *   **Type / Scope:** Pure TypeScript Server Domain Module (zero browser globals).
    *   **Proposed Changes:** Define `SeedMergeKind`, `SeedMergeRequest`, `SeedMergePatch`, `SeedMergeElementPatch`, `SeedMergeSuggestedBbox`, `SeedMergeTelemetry`, and `SeedMergeResponse`. Implement per-kind prompt builders (`'apply'` and `'replace'` with `previousSeed`), per-kind Ollama `format` JSON Schemas, out-of-scope key rejection (`422`, `disallowed_field:<key>`), deterministic patch application onto a cloned `IdeogramFormDraft` (mapping `[y_min, x_min, y_max, x_max]` ↔ `ElementFormDraft` `{ bboxEnabled, yMin, xMin, yMax, xMax }`), `suggestedBboxAdjustments` validation (dropping invalid entries without failing the valid narrative patch), structural preservation checks, and server-side `compileAndValidateFormDraft()` gate (`<= 6,200` chars / `<= 2,048` tokens, `<= 16` global and `<= 5` element `#RRGGBB` colors).
3.  **`src/server/ollama-client.ts`** (Modify)
    *   **Type / Scope:** Server Transport Wrapper.
    *   **Proposed Changes:** Add `OllamaClient.mergeSeed(request, signal)` calling `/api/chat` with `stream: true`, `think: false`, per-kind `format` JSON Schema, NDJSON chunk reading, `AbortSignal.any([signal, AbortSignal.timeout(45_000)])`, `options: { num_ctx: 8192, num_predict: 2048, temperature: 0.2 }`, and `allowFallback: false`. Re-export upgraded `computeDraftFieldDiffs()` from `src/state/draft-field-diff.ts` for backward compatibility.
4.  **`src/server/api-handler.ts`** (Modify)
    *   **Type / Scope:** HTTP API & SSR Bootstrap Handler.
    *   **Proposed Changes:**
        *   Enforce `isCrossSiteVisionRequest(request, url)` (HTTP `403` on cross-site browser requests; allow `same-origin` and absent-Origin loopback callers) across `/api/ollama/*` routes.
        *   Add `POST /api/ollama/merge-seed` (relying on the existing outer `acquireInteractiveLease(pathname)` wrapper in `handleIdeogramRequestWithGpuLease`), enforcing a `<= 128 KB` JSON body cap (HTTP `413`), passing `request.signal` to `ollamaClient.mergeSeed()`, and returning HTTP `400`, `403`, `413`, `503`, or `422`.
        *   Fetch `ollamaClient.getStatus(800)` in `GET /elements` SSR handler and pass `ollamaStatus` via `IdeogramGenerationsInitialBootstrap`.
5.  **`src/schema/elements-registry.ts`** (Modify)
    *   **Type / Scope:** Shared SSR-Safe Asset Registry.
    *   **Proposed Changes:** Add `applyModes: readonly ('deterministic' | 'llm-merge')[]`, `canApplySeedKind(kind, mode, ollamaStatus)`, `ForkProvenance`, and full-payload `computeSeedDescriptorHash(item)`. Keep `@deprecated` `applyMode` and `PHASE3B_APPLY_DISABLED_TEXT` through Batch 1 (removed in Batch 2 cleanup).
6.  **`src/harvest/harvest-snapshot-sync.ts`** (Modify)
    *   **Type / Scope:** Leaf-Isolated Harvest Snapshot Sync Helper.
    *   **Proposed Changes:** Add non-persisting `stageRefreshPromotedSnapshotFromHarvest(item)` returning `{ previousItem, nextItem, changed }` in memory without writing to IDB, so `/elements` can open `<ideogram-seed-propagation-dialog>` before committing storage mutations.
7.  **`src/state/workspace-storage.ts`** (Modify)
    *   **Type / Scope:** Browser IndexedDB & LocalStorage Persistence (`DB_VERSION = 2`, `ActiveCanvasSessionRecord.version = 1`).
    *   **Proposed Changes:**
        *   Add `readonly ollamaStatus?: OllamaServiceStatus` to `IdeogramGenerationsInitialBootstrap`, optional `appliedSeeds?: readonly AppliedSeedLedgerEntry[]` (`syncState: 'synced' | 'diverged' | 'stale'`) to `BoardArtboardRecord` and `ActiveCanvasSessionRecord`, and optional `forkedFrom?: ForkProvenance` to `SharedPaletteItem`.
        *   Export `broadcastWorkspaceChange(topic)`.
        *   Fix `loadActiveCanvasSessionState()` to preserve `appliedSeeds` and `abstractMeta`; emit `broadcastWorkspaceChange('session')` from `saveActiveCanvasSession()`.
        *   Add `withWorkspaceMutationLock(fn)` (`navigator.locks.request('ideogram-workspace-mutation', fn)` with sequential promise-queue fallback), separate unlocked `*InTx(tx, ...)` primitives from locked public writers (covering `/boards` autosave, `saveSharedPaletteItem`, `deleteSharedPaletteItem`, and propagation commits), and add `commitSeedPropagationInStorage()` implementing the staged crash-safe sequence (pin fork blobs in `ideogram-harvest-v1`, migrating any legacy `promotedFrom.contentHash` into `visualRefs`, then one multi-store `readwrite` transaction on `['asset_palette', 'multi_canvases']` with per-artboard `artboardContentKey()` CAS, followed by `localStorage` session update).
8.  **`src/state/board-canvas-merge.ts`** (Modify)
    *   **Type / Scope:** Pure Cross-Tab Board Merge Helper.
    *   **Proposed Changes:** Include `ab.paletteItemIds` and `ab.appliedSeeds` in `artboardContentKey(ab)` so external propagation/fork updates from `/elements` are detected and merged instead of dropped on `/boards`'s 220ms debounced autosave.
9.  **`src/state/draft-field-diff.ts`** (Create)
    *   **Type / Scope:** Shared SSR-Safe Draft Diff Helper.
    *   **Proposed Changes:** Extract and upgrade `computeDraftFieldDiffs(before, after, suggestedBboxAdjustments?)` with ID-keyed (`element.id`) element matching covering `highLevelDescription`, `styleBranch`, `aesthetics`, `lighting`, `photo`/`artStyle`, `colorPalette`, `background`, and per-element `desc`/`colorPalette`/`bbox`.
10. **`src/state/seed-merge-controller.ts`** (Create)
    *   **Type / Scope:** Shared SSR-Safe Signal State Machine.
    *   **Proposed Changes:** Implement `SeedMergeController` using `signal-polyfill` (`idle | proposing | previewing | applying | error`), single in-flight slot (`AbortController` + busy guard), `baseDraftRevision` staleness check, and reactive `busy` signal.
11. **`src/state/seed-propagation.ts`** (Create)
    *   **Type / Scope:** Seed Consumer Discovery & Propagation Coordinator.
    *   **Proposed Changes:** Export `findMutableSeedConsumers(seedId)` (inspects `multi_canvases` artboards and `ActiveCanvasSessionRecord` via `appliedSeeds` or `paletteItemIds`/`draft.caption.paletteItemIds`, excluding `StoredGenerationRecord` entries), deterministic in-place re-apply helpers (using `targetElementId` and singleton kind replacement), legacy `paletteItemIds`-only consumer fallback, and staged commit orchestration delegating to `commitSeedPropagationInStorage()`.
12. **`tests/unit/harvest-phase3b-merge-engine.test.ts`** (Create)
    *   **Type / Scope:** Unit Test (Vitest).
    *   **Proposed Changes:** Test kind-scoped allowlists, `disallowed_field:<key>` `422` rejections, `costume` `targetElementId` enforcement, `composition` default bbox immutability vs. validated `suggestedBboxAdjustments` (dropping invalid `text`/out-of-range entries), `compileAndValidateFormDraft()` `422` gate, `allowFallback: false` `503` behavior, `isCrossSiteVisionRequest` `403` + `413` body-size cap, and ID-keyed `computeDraftFieldDiffs()`.
13. **`tests/unit/harvest-phase3b-propagation-and-storage.test.ts`** (Create)
    *   **Type / Scope:** Unit Test (Vitest).
    *   **Proposed Changes:** Test `artboardContentKey()` detecting `paletteItemIds`/`appliedSeeds`, `loadActiveCanvasSessionState()` preserving `appliedSeeds`/`abstractMeta` at `version === 1`, `findMutableSeedConsumers()` excluding `StoredGenerationRecord`, fork deduplication by `(originSeedId, descriptorHash)` + legacy `promotedFrom.contentHash` pin migration, `syncState: 'stale'` offline deferral preserving original `appliedDescriptor`, and CAS conflict detection.
14. **`tests/unit/harvest-phase3a-registry-and-catalog.test.ts`** (Modify)
    *   **Type / Scope:** Existing Registry Unit Test (Vitest).
    *   **Proposed Changes:** Add new assertions covering `applyModes` and `canApplySeedKind()` across all 10 kinds (online and offline).

#### Batch 2: Merge & Propagation Dialogs, Minimal `/elements` Seed Editor, Dual-Mode UI & Surface Wiring

15. **`src/components/ideogram-seed-merge-dialog.ts`** (Create)
    *   **Type / Scope:** Lit + En Reve Web Component (`<ideogram-seed-merge-dialog>`).
    *   **Proposed Changes:** Render `<en-dialog>` (`@en-change` checking `detail.proposed === false`), loading/cancel state wired to `AbortController`, ID-keyed before/after diff table from `computeDraftFieldDiffs()`, default-OFF `<en-checkbox>` for `composition` `suggestedBboxAdjustments`, staleness warning if `draftRevision` advanced, and **Accept** / **Discard** `<en-button>` actions.
16. **`src/components/ideogram-seed-propagation-dialog.ts`** (Create)
    *   **Type / Scope:** Lit + En Reve Web Component (`<ideogram-seed-propagation-dialog>`).
    *   **Proposed Changes:** Render `<en-dialog>` opened when a referenced seed is updated in `/elements`. Show `previousDescriptor -> nextDescriptor` summary, **All / None / Some** consumer selection, per-row states (`pending | proposing | preview_ready | accepted | discarded_to_fork | deferred_stale | error | stale_conflict`), offline **Fork now** / **Defer re-apply** choices with disabled LLM re-apply checkboxes, serial LLM preview stepper with per-row Accept/Discard/Retry/Fork, Cancel with zero storage writes, and staged commit action.
17. **`src/components/ideogram-asset-card.ts`** (Modify)
    *   **Type / Scope:** Lit + En Reve Web Component.
    *   **Proposed Changes:** Migrate from `applyMode` to `applyModes` + `canApplySeedKind()`; render a visible `"Forked"` `<en-badge variant="neutral">` and `forkedFrom` lineage note when `item.forkedFrom` is present; render a **Resume propagation** button when stale consumers exist and Ollama is online; emit `asset-edit` alongside `asset-refresh`.
18. **`src/components/ideogram-jit-idea-palette.ts`** (Modify)
    *   **Type / Scope:** Lit + En Reve Web Component.
    *   **Proposed Changes:** Refactor item cards from `<button>` to `<article>` (eliminating nested `<button>` violations). Accept `ollamaStatus`; render sibling `<en-button size="small">` actions for `costume` (**Add as element** offline-capable, **Apply to character** gated on `canApplySeedKind`), disable LLM actions with an offline status message/tooltip when offline, and extend `apply-palette-item` detail with `mode?: 'element' | 'modifier'`.
19. **`src/components/ideogram-asset-palette.ts`** (Modify)
    *   **Type / Scope:** Lit + En Reve Web Component.
    *   **Proposed Changes:** Adopt `canApplySeedKind()`, expose dual-mode `costume` actions (**Add as element** + **Apply to character**), render `"Forked"` badge on forked items, and extend `palette-apply` detail with `mode?: 'element' | 'modifier'`.
20. **`src/state/ideogram-boards-store.ts`** (Modify)
    *   **Type / Scope:** Boards & Boards Pro Store.
    *   **Proposed Changes:** Migrate to `applyModes` + `canApplySeedKind()`, add `seedMergeBusy` snapshot state (`setSeedMergeBusy()`), track `draftRevision` per artboard, record `appliedSeeds` (including `targetElementId` for deterministic element/character/costume applies and singleton replacement), commit accepted LLM patches as one coalesced `#undoStack` entry, acquire `withWorkspaceMutationLock()` in debounced autosave, and reconcile external `mergeExternalBoardCanvases()` updates without pushing an external undo snapshot.
21. **`src/components/ideogram-boards-app.ts`** & **`src/components/ideogram-boards-pro-app.ts`** (Modify)
    *   **Type / Scope:** Boards & Boards Pro Shell Components.
    *   **Proposed Changes:** Mount `SeedMergeController`, `<ideogram-seed-merge-dialog>`, character-element target picker (`<en-select>` listing `type === 'obj'` with character/subject badges, auto-targeting only a single explicit character/subject element, inline guidance when 0 `obj` elements exist), update `@palette-apply` / `@apply-palette-item` listeners for `mode`, read `seedMergeBusy` in `#activeLlmReasons` / generate-disable guards, wire `IdeogramBoardsStore.buildProvenanceForArtboard()` into `ideogram-boards-pro-app.ts:720` (replacing hardcoded `paletteItemsUsed: []`), and poll `ollamaStatus` on `/boards-pro`.
22. **`src/state/ideogram-canvas-pro-store.ts`**, **`src/components/ideogram-canvas-pro-app.ts`**, **`src/server/api-handler.ts`** & **`src/components/ideogram-canvas-app.ts`** (Modify)
    *   **Type / Scope:** Canvas Pro Store/Shell, SSR Bootstrap & Legacy Canvas Session Sync.
    *   **Proposed Changes:** Add `readonly ollamaStatus?: OllamaServiceStatus` to `IdeogramCanvasProBootstrap` and wire `ollamaClient.getStatus(800)` in `GET /canvas-pro` (`api-handler.ts`); add `ollamaStatus` polling, `seedMergeBusy`, `draftRevision`, `draft.caption.paletteItemIds` tracking, `appliedSeeds` persistence, populated `paletteItemsUsed` (replacing hardcoded `paletteItemsUsed: []`), and `AbstractScene` / `abstractMeta` projection for `SeedMergePatch` (1:1 element-to-idea ID mapping); subscribe `ideogram-canvas-pro-app.ts` and `ideogram-canvas-app.ts` (`/canvas`) to `'session'` `BroadcastChannel` updates so neither tab clobbers `LS_ACTIVE_SESSION_KEY`; mount `SeedMergeController`, `<ideogram-seed-merge-dialog>`, and character target picker on `/canvas-pro`.
23. **`src/components/ideogram-generations-app.ts`** (Modify)
    *   **Type / Scope:** `/elements` Catalog Shell Component.
    *   **Proposed Changes:** Accept SSR-bootstrapped `ollamaStatus` + visibility-aware polling; mount `<ideogram-asset-card>` (preserving `asset:<id>` scroll-focus attributes); add a minimal `<en-dialog>` seed editor (editing `name`, `descriptor`/`element.desc`, optional `colorPalette`); wire `asset-refresh` (`stageRefreshPromotedSnapshotFromHarvest()`), seed editor save, and **Resume propagation** (for stale consumers) to open `<ideogram-seed-propagation-dialog>` immediately whenever `>= 1` mutable consumer exists; show forked cards by default.
24. **`src/schema/elements-registry.ts`** (Modify — Batch 2 Cleanup)
    *   **Type / Scope:** Shared Asset Registry Cleanup.
    *   **Proposed Changes:** Remove `@deprecated` `applyMode` and `PHASE3B_APPLY_DISABLED_TEXT` now that all 4 UI consumers use `applyModes` + `canApplySeedKind()`.
25. **`src/components/define-boards.ts`**, **`src/components/define-boards-pro.ts`**, **`src/components/define-canvas-pro.ts`**, **`src/components/define-generations.ts`** (Modify)
    *   **Type / Scope:** Custom Element Registration Entrypoints.
    *   **Proposed Changes:** Register `<ideogram-seed-merge-dialog>` and `<ideogram-seed-propagation-dialog>` in the relevant surface entrypoints while preserving Vite bundle isolation.

#### Batch 3: Additive `/evals` Seed-Merge Suite, Docs & Verification

26. **`src/state/eval-metrics.ts`** (Modify)
    *   **Type / Scope:** Shared Eval Types & Seeded Suite Registry.
    *   **Proposed Changes:** Extend `EvalTrackKind` with `'seed-merge'`, extend `EvalTrialRecord['status']` with `'infra_error' | 'schema_reject'`, update `summarizeEvalTrials()` to separate `infra_error` from model pass-rate denominators, and register the additive **Seed-Modifier Merge** suite in `SEEDED_EVAL_SUITES`.
27. **`src/state/seed-merge-eval-suite.ts`** (Create)
    *   **Type / Scope:** Benchmark Suite Definition & Deterministic Scorer.
    *   **Proposed Changes:** Define seed-merge fixtures covering `mode: 'apply'` and `mode: 'replace'` across `location`, `time_of_day`, `season`, `composition` (default bbox-locked + opt-in bbox suggestions), and modifier-mode `costume`, with deterministic contract checks and structured synonym/stem cue adoption + forbidden-cue removal scorers (`100%` schema validity & non-target immutability, `< 5%` `schema_reject` gate).
28. **`src/state/seed-merge-eval-runner.ts`** (Create)
    *   **Type / Scope:** LLM-Only Eval Execution Runner.
    *   **Proposed Changes:** Execute seed-merge suite trials directly against `POST /api/ollama/merge-seed` with zero ComfyUI T2I calls by default, recording `infra_error` (HTTP `503`/network/abort) and `schema_reject` (HTTP `422`) without falling back to the unmerged base prompt.
29. **`src/state/ideogram-evals-store.ts`** & **`src/components/ideogram-evals-app.ts`** (Modify)
    *   **Type / Scope:** `/evals` Store & UI.
    *   **Proposed Changes:** Route `trackKind === 'seed-merge'` in `runSelectedSuite()` to `seed-merge-eval-runner.ts`, update binary `trackKind === 'harvest-extraction'` checks in `ideogram-evals-app.ts`, and render `infra_error` / `schema_reject` / telemetry badges without altering existing `evals-results/` records or pinned Harvest baselines.
30. **`tests/unit/harvest-phase3b-eval-runner.test.ts`** (Create)
    *   **Type / Scope:** Unit Test (Vitest).
    *   **Proposed Changes:** Verify LLM-only execution (zero ComfyUI requests), `infra_error` on HTTP `503`, `schema_reject` on HTTP `422`, `summarizeEvalTrials()` denominator segregation, and deterministic contract scoring across all 5 kinds.
31. **`tests/unit/harvest-phase2e-bundle-and-enreve.test.ts`** (Modify)
    *   **Type / Scope:** Bundle-Isolation & En Reve Contract Test (Vitest).
    *   **Proposed Changes:** Verify zero harvest/WebGPU/fflate leakage and En Reve contract compliance across all new Phase 3B components.
32. **`tests/e2e/harvest-phase3b-seed-merge.spec.ts`** (Create)
    *   **Type / Scope:** Playwright E2E & Accessibility Test.
    *   **Proposed Changes:** Exercise (with mocked `/api/ollama/merge-seed` and `/api/ollama/status` routes) offline gating across `/boards`, `/canvas-pro`, and `/elements`, dual-mode `costume` apply without nested buttons, Accept/Discard diff preview + Undo, `composition` default-OFF bbox toggle, immediate All / None / Some propagation + visible `"Forked"` card + offline `'stale'` deferral/resume in `/elements`, and `axe` accessibility checks.
33. **`README.md`** (Modify)
    *   **Type / Scope:** Project Documentation.
    *   **Proposed Changes:** Document `POST /api/ollama/merge-seed`, dual-mode `costume`, uniform offline gating, `/elements` seed editor, immediate All / None / Some propagation with visible fork-on-diverge and offline deferral, and the LLM-only `/evals` Seed-Modifier Merge suite.

### Verification Plan

*   **Typecheck:** `npm run typecheck` (0 errors, strict TypeScript, no `any`, no unused imports).
*   **Lint & Format:** `npx biome check src tests` (0 errors).
*   **Production Build & Bundle Isolation:** `npm run build` followed by `npx vitest run tests/unit/harvest-phase2e-bundle-and-enreve.test.ts` confirming zero `pasteboard-gpu-plane`, `ideogram-pasteboard-stage`, `ideogram-harvest-store`, or `fflate` leakage into non-harvest bundles.
*   **Full Unit Test Suite:** `npx vitest run` (all existing 20 test files + 3 new Phase 3B unit test files passing).
*   **Browser E2E & Accessibility:** `npx playwright test tests/e2e/harvest-phase3b-seed-merge.spec.ts tests/e2e/boards-and-generations.spec.ts tests/e2e/canvas-and-boards-pro.spec.ts` verifying browser flows, keyboard navigation, and zero `axe` violations.

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
