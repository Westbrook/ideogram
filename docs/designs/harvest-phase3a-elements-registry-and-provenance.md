# Harvest Phase 3A — Expanded `/elements` World-Building Seed Types, Shared Asset-Kind Registry & Entity Reverse Provenance

* **Author:** Westbrook Johnson
* **Status:** Proposed
* **Date:** 2026-12-24
* **Document Scope:** First of two Phase 3 specifications following [Harvest Phase 2E](./harvest-phase2e-insitu-drawer-and-generations.md). Covers the shared 10-kind `/elements` registry, unified canonical deduplication keys, memoized `/elements` catalog index, two-level faceted navigation, immutable `entityId`-linked snapshots with bounded visual-ref pinning and explicit user-triggered refresh/sync, and deterministic apply for element-shaped kinds. LLM-managed scene-modifier merging and `/evals` seed-merge benchmarks belong to the separate Phase 3B follow-up specification.

---

## Overview

Phase 3A upgrades the Studio asset library (`/elements`—served by `generations.html` and `<ideogram-generations-app>`—plus `<ideogram-asset-palette>` and `<ideogram-jit-idea-palette>`) from 4 hardcoded Ideogram-native primitives (`element`, `color-palette`, `style`, `background`) to a single **10-kind registry** that adds the 6 world-building seed kinds already extracted by Harvest Phase 1 and Phase 2 (`character`, `costume`, `location`, `composition`, `time_of_day`, `season`).

Promoted Harvest entities and card extractions become immutable snapshots in `ideogram-studio-workspace` (`asset_palette`, keeping `DB_VERSION = 2` to avoid IndexedDB `VersionError` on downgrade) carrying `entityId` reverse provenance, bounded metadata-only visual references (`<= 3` `refCount`-pinned hashes in `ideogram-harvest-v1`), and an explicit user-triggered refresh/sync action. Deterministic kinds (`element`, `color-palette`, `style`, `background`, `character`, and standalone `costume`) apply synchronously offline across `/boards`, `/boards-pro`, and `/canvas-pro`. Cross-cutting scene modifiers (`location`, `composition`, `time_of_day`, `season`) remain inspectable, refreshable, copyable, and deletable across `/elements` and authoring sidebars with visibly disabled apply controls until Phase 3B's local-LLM merge pipeline lands.

---

## The Problem

1. **Duplicated 4-kind unions and unsafe fallthroughs:** `SharedPaletteKind` (`src/state/workspace-storage.ts:61`) is hand-mirrored across 9 files (`generation-routing.ts`, SSR `?tab=` allowlists in `api-handler.ts:461-469`, `ideogram-generations-app.ts`, `ideogram-asset-palette.ts`, `ideogram-jit-idea-palette.ts`, `ideogram-boards-app.ts:1221-1266`, `ideogram-boards-pro-app.ts`, `ideogram-boards-store.ts`, and `ideogram-canvas-pro-store.ts`). Several branches use implicit `else` fallbacks to `'background'`, causing any new kind to render broken cards, copy malformed data, or append unapplied IDs to an artboard's `paletteItemIds`.
2. **Divergent fingerprints and `O(A × (B + G))` catalog scans** (where `A` = saved + live assets, `B` = artboards across canvases, `G` = stored generations): `ideogram-boards-store.ts:381` and `ideogram-generations-app.ts:1405` compute incompatible deduplication keys (the latter drops `element.text`, colliding distinct text elements). `#buildCatalogAssets()` runs unmemoized 5+ times per render/action, `saveSharedPaletteItem()` scans the entire `asset_palette` store on every write, and exact-prose reverse-usage matching breaks whenever text is edited.
3. **Cross-database blob-pinning leaks and missing media resolvers:** `ideogram-boards-app.ts:1752-1756` deletes palette items without calling `unpinBlobForPaletteItem()`, leaking pinned blobs in `ideogram-harvest-v1` indefinitely; `ideogram-generations-app.ts:1651-1655` unpins *before* deleting; `harvest-archive.ts:408-417` wipes `pinnedByPaletteItemIds: []` during archive restore; and `harvest-storage.ts` only resolves bounding-box crops (no full-frame thumb/proxy resolver for `location`, `composition`, or entity members created by Harvest's multi-image `compareBatch` co-occurrence pass, which omit `elementIndex`).
4. **Board-local world-building metadata and flat tab overflow:** Confirmed Harvest `character`, `costume`, `location`, `composition`, `time_of_day`, and `season` extractions cannot be promoted into `/elements` with `entityId` reverse provenance or multi-card visual references. Adding 6 flat tabs to `/elements` (12 total) and 6 filter pills to `320px` sidebars (`<ideogram-jit-idea-palette>`, the Just-In-Time floating palette sheet on `/canvas-pro` and `/boards-pro`, and `<ideogram-asset-palette>` on `/boards`) overflows narrow layouts.

---

## Goals

* **Single Exhaustive 10-Kind Registry:** Define one SSR-safe `src/schema/elements-registry.ts` exporting `SHARED_PALETTE_KINDS` and `Record<SharedPaletteKind, ElementKindDescriptor>` consumed by storage, routing (`src/state/generation-routing.ts`), `/elements`, `<ideogram-asset-palette>`, `<ideogram-jit-idea-palette>`, `/boards`, `/boards-pro`, and `/canvas-pro`, eliminating every implicit `else` fallthrough.
* **Unified Canonical Dedupe Key & Memoized `O(B + G + A)` Catalog Index:** Replace divergent fingerprints with a versioned, kind-namespaced `computeAssetDedupeKey(item)` (preserving `element.text`), move catalog aggregation and single-pass inverted reverse-usage maps into an instance-scoped `Signal.Computed` `src/state/elements-catalog-index.ts`, and replace the full-store scan in `saveSharedPaletteItem()` with a single-key `idbGet`.
* **Two-Level Faceted Navigation:** Organize the 10 kinds under 3 super-groups (**Subjects & Props**, **Scene & Atmosphere**, **Look & Framing**) with count-badged sub-filters on `/elements`, flat `<en-select-option>` filters in narrow sidebars, and backward-compatible `?tab=` / `?kind=` deep links synchronized between SSR and client hydration.
* **Immutable `entityId`-Linked Snapshots, Bounded Visual Refs & Explicit Refresh:** Support promoting single-card extractions and multi-card `HarvestEntity` clusters (`prop`/`text` → `element`; `composition` as a card/observation seed) into `ideogram-studio-workspace` (`DB_VERSION = 2` unchanged) with bounded metadata-only `AssetVisualRef`s (`<= 3` pinned hashes), full-frame thumb/proxy preview resolution, `sourceDigest` staleness detection, `mergedIntoId` chain resolution, explicit user-triggered Refresh/Sync, and `/harvest?entityId=` deep links.
* **Centralized Crash-Safe Cross-DB Pin Lifecycle:** Centralize `pin(added) → put(next) → unpin(removed)` inside `saveSharedPaletteItem()` and `delete → unpin` inside `deleteSharedPaletteItem()`, fix the `/boards` delete pin leak, remove pre-delete manual unpinning in `ideogram-generations-app.ts`, and preserve `pinnedByPaletteItemIds` in `harvest-archive.ts` restores.
* **Deterministic Apply & Strict Bundle Isolation:** Apply `element`, `color-palette`, `style`, `background`, `character`, and standalone `costume` synchronously offline; keep scene-modifier apply controls (`location`, `composition`, `time_of_day`, `season`) visibly disabled with an explicit Phase 3B status note across `/elements` and sidebars; keep non-harvest Vite bundles free of `pasteboard-gpu-plane`, `ideogram-pasteboard-stage`, `ideogram-harvest-store`, and `fflate`.

---

## Non-Goals

* **Phase 3B (Separate Follow-Up Spec — LLM-Managed Scene-Modifier Merging & `/evals`):** `POST /api/ollama/merge-seed`, kind-scoped JSON patch merging, `/canvas-pro` `ollamaStatus` wiring, modifier-mode `costume` target selection, and the additive `/evals` seed-merge benchmark suite are excluded from Phase 3A.
* **7 Speculative Sidecar Tags (Optional Follow-Up):** `cameraOptics`, `lightingRig`, `weatherAtmosphere`, `materialsPatina`, `spatialPortals`, `poseActionProps`, and `diegeticSignage` remain excluded so Phase 1/2 VLM extraction prompts and pinned Harvest eval baselines stay untouched.
* **Live Two-Way Auto-Sync:** Promoted `/elements` snapshots never auto-mutate when `/harvest` entities change, and refreshing a snapshot never silently rewrites existing artboard prompts or historical generations.
* **Offline String-Concatenation Fallback for Scene Modifiers:** Rejected to preserve Ideogram 4.6 Dev prompt coherency rather than concatenating unharmonized prose across fields.
* **Cross-DB Orphan-Pin Sweep & Pin-Timestamp Metadata:** Deferred from Phase 3A; once centralized `save`/`delete` pin coordination (with rollback on write failure) and `harvest-archive.ts` restore preservation land, the only remaining orphan vector is a hard browser crash inside a ~2 ms window between two IndexedDB writes.
* **IndexedDB Version Bump on `ideogram-studio-workspace`:** Keep `DB_VERSION = 2` to avoid `VersionError` and `localStorage` split-brain on downgrade.
* **Phase 4 / Phase 5 Scope:** Deep multi-image clustering evals, `ReferenceMultiLatent` cutout/re-render benchmarks, `/harvest-pro`, Form Studio (`/`) drawer mounting, and `/boards` pasteboard migration remain deferred.

---

## Critical User Journeys (CUJs)

### CUJ 1: Promote a Confirmed Multi-Card Harvest Entity & Reuse Deterministically
* **Given:** A user has a confirmed `character` or `costume` `HarvestEntity` spanning 4 reference cards on `/harvest` (with Stage 0—Harvest's deterministic local pixel-extraction pass—measured palettes and crops).
* **When:** The user clicks **Promote to `/elements`** in the Harvest triage drawer.
* **Then:** One immutable `character` (or `costume`) snapshot is saved in `ideogram-studio-workspace` (`asset_palette`) with `promotedFrom.entityId`, `sourceCanonicalName`, `sourceDigest`, and at most 3 `AssetVisualRef` entries ranked by crop quality (pinned in `ideogram-harvest-v1` *before* writing to `ideogram-studio-workspace` by `saveSharedPaletteItem()`). In `/elements`, `/boards`, `/boards-pro`, and `/canvas-pro`, the seed appears under **Subjects & Props** with its thumbnail preview and applies synchronously offline to `compositional_deconstruction.elements[]` (or `AbstractScene.ideas` on `/canvas-pro`, Canvas Pro's structured scene model) in a single undoable step.

### CUJ 2: Detect Upstream Drift & Explicitly Refresh a Promoted Snapshot
* **Given:** A promoted `character` or `location` snapshot in `/elements` links to a `HarvestEntity` (`entityId`) that the user later renames, adds a sharper reference card to, or merges into another entity (`mergedIntoId`) on `/harvest`.
* **When:** The user opens `/elements` (or receives a `BroadcastChannel('ideogram-harvest-sync')` update while `/elements` is open), inspects the snapshot, and clicks **Refresh from Harvest**.
* **Then:** `/elements` detects staleness via `sourceDigest` (following `mergedIntoId` with a cycle guard), shows a `Stale` or `Merged` badge without auto-mutating the snapshot, and upon clicking **Refresh from Harvest** delegates pin delta (`pin added → put updated snapshot preserving id, useCount, canvasScopeId, and any custom user rename → unpin removed`) to `saveSharedPaletteItem()`, leaving previously generated prompts untouched. If the source entity was deleted or marked `rejected`, `/elements` displays a non-destructive `Source removed` / `Rejected in /harvest` state.

### CUJ 3: Promote & Inspect World-Building Scene Modifiers with Clear Phase 3B Boundary
* **Given:** A user promotes a `location`, `composition`, `time_of_day`, or `season` seed from `/harvest` (with full-frame visual references on `location` and `composition`).
* **When:** The user browses `/elements` or opens `<ideogram-asset-palette>` / `<ideogram-jit-idea-palette>` on `/boards`, `/boards-pro`, or `/canvas-pro`.
* **Then:** The seed renders under **Scene & Atmosphere** or **Look & Framing** with its visual reference thumbnail (when applicable), descriptor text, tags, and `/harvest?projectId=...&entityId=...` reverse-provenance link. Inspect, copy descriptor, refresh, and delete remain enabled; the prompt-apply control is visibly disabled with an accessible explanation that LLM scene-modifier merging arrives in Phase 3B.

### CUJ 4: Delete a Promoted Asset from Any Surface Without Leaking Storage
* **Given:** A promoted `character` or `location` snapshot pins 2 blobs in `ideogram-harvest-v1` and is deleted by the user from `/boards` (`<ideogram-asset-palette>`) or `/elements`.
* **When:** Deletion completes (or an archive restore runs in `/harvest`).
* **Then:** `deleteSharedPaletteItem()` deletes the workspace record first and unpins all pinned hashes via `unpinBlobsForPaletteItem()` (triggering `pruneIfUnreferenced` if no Harvest card references them). Archive restores in `/harvest` preserve existing `pinnedByPaletteItemIds` within the same `readwrite` transaction.

---

## Technical Plan (Architecture)

### 1. System Architecture & Bundle-Isolation Boundary

Phase 3A keeps `ideogram-studio-workspace` (`DB_VERSION = 2`) and `ideogram-harvest-v1` (`DB_VERSION = 2`) as separate schemas with no static client bundle coupling, coordinating cross-database media pins and explicit entity refresh through a dynamically imported leaf module. Non-harvest pages (`index.html`, `canvas.html`, `canvas-pro.html`, `boards.html`, `boards-pro.html`, `generations.html`, `evals.html`) never import WebGPU pasteboard, Harvest store, or `fflate` code.

```text
┌───────────────────────────────────────────────────────────────────────────┐
│ Studio Surfaces (/elements, /boards, /boards-pro, /canvas-pro, /harvest)  │
│  ├─ <ideogram-generations-app>  ──► <ideogram-asset-card> (registry UI)   │
│  ├─ <ideogram-asset-palette>    ──► flat <en-select> filter (10 kinds)    │
│  └─ <ideogram-jit-idea-palette> ──► flat <en-select> filter (10 kinds)    │
└───────────────────────────────┬───────────────────────────┬───────────────┘
                                │ static import (SSR-safe)  │
                                ▼                           ▼
┌─────────────────────────────────────────┐  ┌──────────────────────────────┐
│ src/schema/elements-registry.ts         │  │ src/state/                   │
│  • SHARED_PALETTE_KINDS (10 kinds)      │  │  elements-catalog-index.ts   │
│  • ElementKindDescriptor (exhaustive)   │  │  • Signal.Computed (per-inst)│
│  • computeAssetDedupeKey(item)          │  │  • O(B+G+A) inverted usage   │
│  • extractItemVisualRefs / PinnedHashes │  │  • byKind / bySuperGroup /   │
│ src/state/generation-routing.ts         │  │    byEntityId (multi-map)    │
│  • parseElementsRouteQuery(params)      │  └──────────────┬───────────────┘
│  • buildElementsHref(...)               │                 │
└────────────────────┬────────────────────┘                 │
                     ▼                                      ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ src/state/workspace-storage.ts (ideogram-studio-workspace, DB_VERSION=2)  │
│  • Non-destructive listSharedPaletteItems() filter/normalizer             │
│  • Single-key idbGet + pin(added)->put->unpin(removed) in save            │
│  • delete->unpin in deleteSharedPaletteItem() via dynamic import()        │
└────────────────────────────────────┬──────────────────────────────────────┘
                                     │ dynamic import() ONLY (leaf modules)
                                     ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ Leaf-Only Harvest Bridge (NO pasteboard-*, NO harvest-store, NO fflate)   │
│  • src/harvest/harvest-snapshot-sync.ts                                   │
│      - computeEntitySourceDigest(), resolveCanonicalEntity()              │
│      - checkSnapshotFreshness(), refreshPromotedSnapshotFromHarvest()     │
│      - shared entity-to-snapshot payload builder                          │
│  • src/state/harvest-storage.ts (ideogram-harvest-v1, DB_VERSION=2)       │
│      - pinBlobsForPaletteItem() / unpinBlobsForPaletteItem()              │
│      - resolveHarvestVisualRefObjectUrl() (crop -> thumb -> proxy)        │
│      - harvestIndexGetAll(entities, 'by_project', projectId)              │
└───────────────────────────────────────────────────────────────────────────┘
```

### 2. Shared 10-Kind Registry, Routing & Storage Contracts

#### 2.1 `src/schema/elements-registry.ts` (New, SSR-Safe) & `src/state/generation-routing.ts`
`src/schema/elements-registry.ts` is the single source of truth for all 10 `SharedPaletteKind` values and their UI/behavior metadata:

| Kind | Super-Group | Apply Mode (Phase 3A) | Visual Refs (`<= 3`) | Harvest Origin |
| :--- | :--- | :--- | :--- | :--- |
| `element` | `subjects` (`Subjects & Props`) | `deterministic` (`elements[]`) | Yes (crop/full) | `element`, `prop`, `text` |
| `character` | `subjects` (`Subjects & Props`) | `deterministic` (`elements[]`, `type: 'obj'`; `AbstractScene.ideas` `'subject'`) | Yes (crop/full) | `HarvestEntity` (`character`) or card extraction |
| `costume` | `subjects` (`Subjects & Props`) | `deterministic` (standalone `elements[]` `type: 'obj'` / `'prop'` in 3A; modifier-mode targeting a character in 3B) | Yes (crop/full) | `HarvestEntity` (`costume`) or card extraction |
| `background` | `scene` (`Scene & Atmosphere`) | `deterministic` (`caption.background`) | No | Card background extraction / studio |
| `location` | `scene` (`Scene & Atmosphere`) | `llm-merge-phase3b` (disabled in 3A) | Yes (full/crop) | `HarvestEntity` (`location`) or card sidecar |
| `time_of_day` | `scene` (`Scene & Atmosphere`) | `llm-merge-phase3b` (disabled in 3A) | No | `HarvestEntity` (`time_of_day`) or card sidecar |
| `season` | `scene` (`Scene & Atmosphere`) | `llm-merge-phase3b` (disabled in 3A) | No | `HarvestEntity` (`season`) or card sidecar |
| `style` | `look` (`Look & Framing`) | `deterministic` (`style_description`) | No | `HarvestEntity` (`style`) or studio |
| `color-palette` | `look` (`Look & Framing`) | `deterministic` (`color_palette`) | No | Stage 0 measured palette / studio |
| `composition` | `look` (`Look & Framing`) | `llm-merge-phase3b` (disabled in 3A) | Yes (full-frame) | Card `sidecar.composition` (per-card metadata outside caption JSON; not an entity cluster kind) |

Key exports:
* `src/schema/elements-registry.ts`: `SHARED_PALETTE_KINDS` (`as const`), `ELEMENT_SUPER_GROUPS` (`'subjects' | 'scene' | 'look'`), `ElementKindDescriptor` (label, pluralLabel, superGroup, badgeVariant, applyMode, supportsVisualRefs, hasDescription, searchableText extractor), `mapHarvestEntityKindToPaletteKind(kind: HarvestEntityKind)` (`prop` / `text` → `'element'`; `character`, `costume`, `location`, `style`, `season`, `time_of_day` → 1:1), `assertNeverKind(x: never)`, `computeAssetDedupeKey(item)`, `extractItemVisualRefs(item)`, and `extractPinnedContentHashes(item)` (unions `pinnedContentHashes`, `visualRefs[].contentHash`, and legacy `promotedFrom?.contentHash` / `cropRecipe?.contentHash`).
* `src/state/generation-routing.ts`: Owns `ElementsTab`, `parseElementsRouteQuery(params): { readonly section: ElementsSectionTab; readonly kind: SharedPaletteKind | null }`, and `buildElementsHref(...)`, shared by `src/server/api-handler.ts` (SSR) and `ideogram-generations-app.ts` (client hydration).
  * Legacy slug mapping: `?tab=elements` → `{ section: 'subjects', kind: 'element' }`, `?tab=colors` → `{ section: 'look', kind: 'color-palette' }`, `?tab=styles` → `{ section: 'look', kind: 'style' }`, `?tab=backgrounds` → `{ section: 'scene', kind: 'background' }`, `?tab=boards` → `{ section: 'boards', kind: null }`, `?tab=generations` → `{ section: 'generations', kind: null }`.
  * Mismatch precedence: when a valid `?kind=<SharedPaletteKind>` is supplied alongside a conflicting `?tab=`, `?kind=` derives its owning super-group and overrides `?tab=`; unrecognized values fall back silently to `{ section: 'generations', kind: null }`.

#### 2.2 Schema Additions in `src/state/workspace-storage.ts` & `src/schema/harvest-types.ts`
* **Keep `ideogram-studio-workspace` at `DB_VERSION = 2`:** `asset_palette` is an unindexed object store keyed by `id`. Adding 6 discriminated union members requires zero IndexedDB version bump and avoids `VersionError` / `localStorage` split-brain on downgrade.
* **Unified Metadata-Only Visual Reference (`AssetVisualRef`):**
  ```ts
  export const MAX_ASSET_VISUAL_REFS = 3;

  export interface AssetVisualRef {
    readonly contentHash: string;
    readonly cropRecipe?: HarvestCropRecipe;
    readonly role: 'primary' | 'supporting';
  }
  ```
  * Legacy `ElementPaletteItem.cropRecipe` remains readable for backward compatibility; new promotions populate `visualRefs: readonly AssetVisualRef[]` (capped at `3`, ranked by `CropQualityReport.grade` then `sharpness`, falling back to full-frame `{ contentHash, role }` when `HarvestEntity.memberRefs` omits `elementIndex`).
* **New `SharedPaletteItem` Union Members:**
  * `CharacterPaletteAssetItem`: `kind: 'character'`, `element: ElementFormDraft` (`type: 'obj'`, with Stage 0 measured palette stored in `element.colors`), `descriptor: string`, `aliases: readonly string[]`, `visualRefs?: readonly AssetVisualRef[]`.
  * `CostumePaletteAssetItem`: `kind: 'costume'`, `element: ElementFormDraft` (`type: 'obj'`, with Stage 0 measured palette stored in `element.colors`), `descriptor: string`, `aliases: readonly string[]`, `visualRefs?: readonly AssetVisualRef[]`.
  * `LocationPaletteAssetItem`: `kind: 'location'`, `descriptor: string`, `aliases: readonly string[]`, `palette?: readonly string[]`, `visualRefs?: readonly AssetVisualRef[]`.
  * `CompositionPaletteAssetItem`: `kind: 'composition'`, `descriptor: string`, `visualRefs?: readonly AssetVisualRef[]`.
  * `TimeOfDayPaletteAssetItem`: `kind: 'time_of_day'`, `descriptor: string`.
  * `SeasonPaletteAssetItem`: `kind: 'season'`, `descriptor: string`.
* **Extended `HarvestPromotionProvenance` (additive optional fields):**
  * `sourceCanonicalName?: string` — entity `canonicalName` captured at promotion or latest refresh, used to preserve custom user renames on refresh.
  * `sourceDigest?: string` — deterministic digest of upstream `HarvestEntity` (`canonicalName`, `visualDescriptor`, `aliases`, `status`, `mergedIntoId`, and top-3 `memberRefs` hashes/cropKeys). Freshness/refresh in Phase 3A is scoped strictly to `entityId`-linked snapshots.
  * `lastSyncedAt?: string` — ISO timestamp of initial promotion or latest explicit refresh.
  * `pinnedContentHashes?: readonly string[]` — deduplicated set of `contentHash`es (`<= 3`) pinned in `ideogram-harvest-v1` on behalf of this snapshot.
* **Storage Hardening in `workspace-storage.ts`:**
  * `listSharedPaletteItems()` validates each record's `kind` against `SHARED_PALETTE_KINDS` and omits unrecognized or malformed records from the in-memory return array without deleting or mutating IndexedDB records.
  * `saveSharedPaletteItem()` adds and uses a single-key `idbGet<T>(db, STORE_ASSET_PALETTE, id)` lookup instead of scanning the entire store on every write.
  * `IdeogramGenerationsInitialBootstrap` adds `readonly initialKind?: SharedPaletteKind | null` so SSR and client hydration agree on `?tab=...&kind=...` and legacy `?tab=elements|colors|styles|backgrounds`.

### 3. Unified Canonical Dedupe Key & Memoized Catalog Index

#### 3.1 `computeAssetDedupeKey(item)` (in `src/schema/elements-registry.ts`)
Replaces both divergent implementations (`ideogram-boards-store.ts:381` and `ideogram-generations-app.ts:1405`) with a single versioned, kind-namespaced key:
* **Invariants:** Entity-anchored when `promotedFrom.entityId` is present (so re-promotions of the same Harvest entity match by identity rather than exact prose matching); preserves `element.text` on `element`, `character`, and `costume` (fixing the text-collision bug); excludes ephemeral `bbox` coordinates; includes `location.palette` on non-entity locations; normalizes hex palettes to sorted unique uppercase `#RRGGBB`.
* **Live-Board Deduplication:** Dedupe keys are used only to avoid duplicating live artboard-derived entries that already exist as saved `SharedPaletteItem` records—never to hide two distinct saved `SharedPaletteItem` records. To prevent applying an entity-anchored `character` or `costume` from spawning a duplicate live-only `element` entry on `/elements`, `ElementsCatalogIndex` suppresses live-board element entries when the owning artboard's `paletteItemIds` already links a saved `character`/`costume`/`element` with matching normalized content (and indexes a secondary content-derived key alongside the entity key).

#### 3.2 `src/state/elements-catalog-index.ts` (New, Instance-Scoped `Signal.Computed`)
Extracts `#buildCatalogAssets()` and `#computeReverseUsage()` out of `ideogram-generations-app.ts` into a pure, per-instance `ElementsCatalogIndex` backed by `Signal.Computed` (zero module-level mutable state, safe for concurrent Node SSR renders):
* **Single-Pass `O(B + G + A)` Indexing:**
  1. One pass over `canvases` → builds `boardUsageByAssetId: Map<string, Set<BoardRef>>` (from each artboard's `paletteItemIds`) and `boardUsageByDedupeKey: Map<string, Set<BoardRef>>`.
  2. One pass over `records` (generations) → builds `generationUsageByAssetId: Map<string, Set<string>>` (from `rec.provenance.paletteItemsUsed`).
  3. One pass over `paletteItems` + live-only board entries → produces `byId`, `byKind`, `bySuperGroup`, `byEntityId: Map<string, readonly CatalogAsset[]>` (multi-map supporting copies and merged entities), `countsByKind`, and `countsBySuperGroup` with `O(1)` map lookups.

### 4. Centralized Cross-DB Pin Lifecycle, Visual Media Resolution & Explicit Refresh

#### 4.1 Centralized Pin Coordinator (`workspace-storage.ts` + `harvest-storage.ts`)
All create, copy, refresh, and delete pin management is owned centrally by `workspace-storage.ts` (no UI component or promotion helper calls `pinBlobsForPaletteItem` / `unpinBlobsForPaletteItem` directly):
* **Write / Copy / Refresh Ordering (`saveSharedPaletteItem()`):**
  1. Fetch `existing` via single-key `idbGet(db, STORE_ASSET_PALETTE, id)`.
  2. Compute `prevHashes = existing ? extractPinnedContentHashes(existing) : []` and `nextHashes = extractPinnedContentHashes(next)`.
  3. Compute `addedHashes = nextHashes \ prevHashes` and `removedHashes = prevHashes \ nextHashes`.
  4. Only when `addedHashes.length > 0 || removedHashes.length > 0`, dynamically import `harvest-storage.ts`:
     * Call `pinBlobsForPaletteItem(addedHashes, id)` in a single `readwrite` `blobs` transaction *before* `idbPut`.
     * Write `next` via `idbPut`; if `idbPut` throws, run a best-effort rollback `unpinBlobsForPaletteItem(addedHashes, id)` and rethrow.
     * After `idbPut` succeeds, call `unpinBlobsForPaletteItem(removedHashes, id)` (which invokes `pruneIfUnreferenced` per hash).
* **Deletion Ordering (`deleteSharedPaletteItem(id)`):**
  * Fetch `existing` via `idbGet`, delete from `asset_palette`, then dynamically import `harvest-storage.ts` to call `unpinBlobsForPaletteItem(extractPinnedContentHashes(existing), id)`. This fixes the `/boards` delete leak (`ideogram-boards-app.ts:1753`) and replaces the pre-delete unpin call in `ideogram-generations-app.ts:1651-1655`.
* **Crop Preservation While Pinned (`harvest-storage.ts`):**
  * `pruneIfUnreferenced` and card deletion preserve entries in `HARVEST_STORES.crops` for any `contentHash` whose `HarvestBlobRecord.pinnedByPaletteItemIds.length > 0`, preventing promoted subject crops from silently degrading to full-frame thumbnails.
* **`harvest-archive.ts` Restore Fix:**
  * Inside the same `readwrite` transaction in `restoreArchivePayloadToStorage()` (`src/harvest/harvest-archive.ts:408-417`), read any existing `HarvestBlobRecord` for `hash`, preserve its `pinnedByPaletteItemIds`, reconcile `refCount`, and `put` atomically instead of overwriting `pinnedByPaletteItemIds: []`.

#### 4.2 Unified Full-Frame & Crop Visual Media Resolver (`src/state/harvest-storage.ts`)
Replace/delegate `resolveHarvestCropObjectUrl()` through `resolveHarvestVisualRefObjectUrl(ref: AssetVisualRef): Promise<{ url: string | null; reason?: 'ssr' | 'db_unavailable' | 'crop_missing' | 'blob_missing' }>`:
1. Returns `{ url: null, reason: 'ssr' }` outside the browser.
2. If `ref.cropRecipe` is present, attempts `HARVEST_STORES.crops` lookup by `computeCropKey(ref.cropRecipe)`.
3. Otherwise (or on crop miss for full-frame `location` / `composition` / `compareBatch` members without `elementIndex`), falls back to `HARVEST_STORES.thumbs` (`ref.contentHash`), then `HARVEST_STORES.proxies` (`ref.contentHash`).
4. Callers track every returned `blob:` URL in a component-owned `Map` and revoke URLs on item refresh and `disconnectedCallback`. When `url` is `null`, cards render a text-only fallback without broken `<img>` icons.

#### 4.3 Explicit Entity Refresh & Staleness Detection (`src/harvest/harvest-snapshot-sync.ts`)
* **Zero Startup Overhead for Non-Harvest Users:** If no `SharedPaletteItem` in `/elements` carries `promotedFrom.entityId`, `ideogram-harvest-v1` is never opened on `/elements` mount.
* **Project-Scoped Entity Loading & Cross-Tab Updates:** For the distinct `promotedFrom.projectId`s referenced by `/elements` items, reuse `harvestIndexGetAll<HarvestEntity>(HARVEST_STORES.entities, 'by_project', projectId)` so the full project merge graph is loaded in one indexed query per project. When at least one `entityId` snapshot exists, `/elements` subscribes to `BroadcastChannel('ideogram-harvest-sync')` (`entities` / `projects` deltas) to recompute freshness badges without a page reload.
* **Cycle-Safe Merge Chain Resolution:** `resolveCanonicalEntity(entitiesById, entityId)` walks `mergedIntoId` with a `visited: Set<string>` guard.
* **`checkSnapshotFreshness(item, entitiesById)` → `SnapshotFreshnessState`:**
  * `'synced'` — canonical entity exists, is not rejected, `entity.entityId === item.promotedFrom.entityId`, and `computeEntitySourceDigest(entity) === item.promotedFrom.sourceDigest`.
  * `'stale'` — canonical entity exists (`confirmed` or `tentative`), same `entityId`, digest differs.
  * `'merged'` — `mergedIntoId` resolved to a different surviving `entityId` (surfaces `"Merged into <canonicalName>"`).
  * `'rejected'` — canonical entity has `status === 'rejected'`.
  * `'missing-source'` — entity or project no longer exists in `ideogram-harvest-v1`.
* **`refreshPromotedSnapshotFromHarvest(item)` → `RefreshSnapshotOutcome`:**
  * Executes only on explicit user click (**Refresh from Harvest** or **Follow merged entity**).
  * Shares a single pure entity-to-snapshot payload builder with `harvest-promotion.ts`. Updates `descriptor`, `aliases`, `element.desc` / `element.colors`, `visualRefs` (`<= 3`), `promotedFrom.entityId` (if following merge), `sourceCanonicalName`, `sourceDigest`, `lastSyncedAt`, and `updatedAt` in place while preserving `item.id`, `useCount`, and `canvasScopeId`. Updates `item.name` only when `item.name === item.promotedFrom.sourceCanonicalName` (preserving custom user renames without a modal diff). Delegates persistence + pin delta to `saveSharedPaletteItem()`. Never mutates existing artboards or generations.

### 5. UI Composition, Deterministic Apply & Deep-Links

* **`/elements` (`ideogram-generations-app.ts` + new `src/components/ideogram-asset-card.ts`):**
  * Top-level section tabs stay compact (**5 tabs**: `Generations`, `Boards`, `Subjects & Props`, `Scene & Atmosphere`, `Look & Framing`). Within each asset super-group, render count-badged `<en-button size="small">` sub-filters for its member kinds (muting zero-count kinds) while supporting legacy `?tab=elements|colors|styles|backgrounds` URLs via `parseElementsRouteQuery`.
  * Extract `<ideogram-asset-card>` to keep `ideogram-generations-app.ts` maintainable; renders visual ref thumbnail (`AssetVisualRef`), kind badge, freshness badge (`Stale` / `Merged` / `Rejected` / `Source removed`), **Refresh from Harvest** / **Follow merged entity** action, `/harvest?projectId=...&entityId=...` link, and **Copy descriptor** action.
* **Narrow Sidebars (`<ideogram-asset-palette>` & `<ideogram-jit-idea-palette>`):**
  * Replace the wrapping flat pill bar with a compact `<en-select>` using flat `<en-select-option>` entries (matching installed `@en-reve/elements`, which has no `<optgroup>` or `en-select-group`): values `'all'`, `'group:subjects'`, `'group:scene'`, `'group:look'`, and `'kind:<SharedPaletteKind>'` with counts.
  * Deterministic kinds (`element`, `color-palette`, `style`, `background`, `character`, standalone `costume`) apply synchronously offline in a single undoable step across `/boards`, `/boards-pro`, and `/canvas-pro`:
    * On `/boards` and `/boards-pro`, `character` and standalone `costume` append an `ElementFormDraft` with `type: 'obj'`, `desc` from `item.element.desc || item.descriptor`, `colors` from `item.element.colors`, and standard non-overlapping default `bbox` placement (matching existing `element` apply); `buildProvenanceForArtboard()` reads `item.element.colors` for both kinds.
    * On `/canvas-pro`, `character` appends an `AbstractIdeaRegion` with `kind: 'subject'` and standalone `costume` appends `kind: 'prop'`; `ideogram-canvas-pro-app.ts` persists the session only when `applySharedPaletteItem()` returns `true`.
  * Scene-modifier kinds (`location`, `composition`, `time_of_day`, `season`) remain visible in both sidebars with a visibly disabled **Apply** button (`disabled` `<en-button>` + accessible helper text `"LLM merge arrives in Phase 3B — inspect or copy descriptor"`) while inspect, copy descriptor, and delete remain enabled; `applyPaletteItemToArtboards` never mutates `artboard.paletteItemIds` for these kinds.
* **`/harvest` Deep-Link & Promotion (`ideogram-harvest-app.ts`, `ideogram-harvest-triage-drawer.ts`, `ideogram-harvest-inspector.ts`):**
  * Parse `?entityId=` on `/harvest` boot to open the triage drawer focused on that entity.
  * Add **Promote to `/elements`** (and an `"In /elements"` badge when already promoted) on confirmed entities in `ideogram-harvest-triage-drawer.ts`.
  * Update `ideogram-harvest-inspector.ts` (`"World-Building Tags"`, lines 418–428) to render `sidecar.composition` and expose card-level **Promote** actions for `location`, `composition`, `time_of_day`, and `season` (replacing the Phase 2 placeholder text `"Library promotion arrives in Phase 3."`). `<ideogram-harvest-drawer>` (`src/components/ideogram-harvest-drawer.ts`) is unchanged in Phase 3A.

---

## Alternatives Considered

### Alternative A: Ship Phase 3A and Phase 3B Together in One Combined Specification
* **Pros:** Avoids a second planning and review pass; delivers LLM-managed scene-modifier merging and `/evals` benchmarks in the same release as the 10-kind registry.
* **Cons:** Couples storage, registry, cross-DB pinning, and UI refactoring across 9 files with a new `POST /api/ollama/merge-seed` endpoint, async multi-artboard undo/revision conflict handling, `/canvas-pro` `ollamaStatus` plumbing, and a new `/evals` track. Regressions in either subsystem block the other.
* **Reason for Rejection:** Rejected: splitting into Phase 3A (registry, catalog index, cross-DB pin safety, entity reverse provenance/refresh, deterministic apply) and Phase 3B (LLM scoped-patch merge + `/evals`) isolates risk and delivers immediate offline value in 3A.

### Alternative B: Collapse the 6 New World-Building Seeds into Subtypes/Tags on the Existing 4 `SharedPaletteKind` Variants
* **Pros:** Keeps `SharedPaletteKind` at 4 union members and minimizes immediate switch-statement changes.
* **Cons:** Obscures the sharp behavioral boundary between deterministic primitives (`background`, `element`) and LLM-managed scene modifiers (`location`, `time_of_day`, `season`, `composition`), weakens static typing for metadata-only `AssetVisualRef` payloads, and forces runtime tag-sniffing across every consumer.
* **Reason for Rejection:** Rejected: keeping all 10 kinds as top-level union members in `src/schema/elements-registry.ts` gives compile-time exhaustiveness while the 3-super-group faceted UI solves tab and sidebar clutter.

### Alternative C: Deterministic Offline String-Concatenation Fallback + Existing `/api/ollama/normalize` for Scene Modifiers
* **Pros:** Keeps all 10 kinds clickable offline and on hosted Netlify deployments without requiring a local LLM.
* **Cons:** Concatenating `location`, `composition`, `time_of_day`, or `season` prose directly into `high_level_description`, `lighting`, or `elements[].desc` degrades Ideogram 4.6 Dev prompt coherency and risks colliding with existing `style` or `background` copy until manually normalized.
* **Reason for Rejection:** Rejected: disabling scene-modifier apply/update when no local LLM is reachable (and until Phase 3B lands) protects prompt quality.

### Alternative D: Live Two-Way Auto-Sync Between `ideogram-harvest-v1` Entities and `/elements` Snapshots
* **Pros:** Eliminates the manual **Refresh from Harvest** click when a Harvest entity is renamed or gains a sharper crop.
* **Cons:** Silently mutates `/elements` assets already cited in historical `generation.provenance.paletteItemsUsed` records, introduces cross-database write races between two separate IndexedDB instances, and makes rollback/undo behavior unpredictable.
* **Reason for Rejection:** Rejected: promoted snapshots stay immutable at promotion time and only update when the user explicitly triggers **Refresh from Harvest**.

### Alternative E: Bump `ideogram-studio-workspace` `DB_VERSION` from 2 to 3 to Add an IndexedDB `kind` Index
* **Pros:** Enables native IndexedDB cursor queries filtered by `kind`.
* **Cons:** Breaks downgrade to Phase 2 builds—older code calling `indexedDB.open('ideogram-studio-workspace', 2)` fails with `VersionError` and silently degrades to `localStorage` (`workspace-storage.ts:352-355`), splitting user data across two stores.
* **Reason for Rejection:** Rejected: for expected studio library sizes (tens to low hundreds of items), an in-memory per-instance `Signal.Computed` index at `DB_VERSION = 2` avoids async IndexedDB round-trips on filter/tab changes while remaining zero-migration.

### Alternative F: Add a Cross-DB Orphan-Pin Reconciler (`reconcileOrphanedPalettePins`) & Pin-Timestamp Schema in Phase 3A
* **Pros:** Automatically reclaims any blob pin left behind if the browser crashes in the ~2 ms gap between `pinBlobsForPaletteItem()` and `idbPut()`.
* **Cons:** Requires mutating `HarvestBlobRecord` to store per-pin timestamps, complicates `harvest-archive.ts` and legacy pin handling, and risks grace-window races or violating `/elements`'s zero-startup-overhead guarantee.
* **Reason for Rejection:** Rejected: centralized `saveSharedPaletteItem()` / `deleteSharedPaletteItem()` pin coordination (with immediate rollback on `idbPut` failure) plus `harvest-archive.ts` restore pin preservation close all real leak paths; leaving a ~2 ms hard-crash window is an acceptable trade-off to avoid extra cross-DB sweeps.

---

## Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| **Partial cross-DB write failure** (`ideogram-harvest-v1` pin succeeds, `ideogram-studio-workspace` `idbPut` fails or tab crashes in ~2 ms gap) | Temporary over-pinning of up to 3 blobs in `ideogram-harvest-v1` (never a dangling image reference). | `saveSharedPaletteItem()` runs best-effort rollback `unpinBlobsForPaletteItem(addedHashes, id)` on `idbPut` error; `pin → put → unpin` ordering guarantees zero premature GC. |
| **`localStorage` fallback divergence** when `ideogram-studio-workspace` IndexedDB is unavailable/blocked | Palette items fall back to `ideogram:asset-palette:v1` while `ideogram-harvest-v1` may still hold blobs. | `deleteSharedPaletteItem()` and `saveSharedPaletteItem()` run pin delta hooks on both IDB and `localStorage` branches; `resolveHarvestVisualRefObjectUrl()` degrades to text-only cards when `ideogram-harvest-v1` is unavailable. |
| **Unpatched Phase 2 downgrade fallthrough at `DB_VERSION = 2`** | Reverting a deployment to unpatched Phase 2 after creating any of the 6 new kinds causes Phase 2 readers to fall through to the `'background'` branch (`item.background === undefined`). | `DB_VERSION = 2` avoids `VersionError` / `localStorage` split-brain; production rollback requires either forward-fixing or filtering the 6 new kinds out of `asset_palette` before downgrading to an unpatched Phase 2 build. |
| **Crop-cache eviction or missing Harvest blob** (e.g., cleared Harvest DB or cross-device import) | Visual reference thumbnail unavailable for `element`, `character`, `costume`, `location`, or `composition`. | `pruneIfUnreferenced` preserves `crops` while `pinnedByPaletteItemIds.length > 0`; `resolveHarvestVisualRefObjectUrl()` falls back `crop → thumb → proxy → text-only card` with zero broken `<img>` elements. |
| **URL query validation & `blob:` URL memory leaks** (`?tab=`, `?kind=`, `?entityId=`, `?projectId=`) | Invalid deep-links could cause hydration mismatch; unrevoked `blob:` URLs leak memory on `/elements` navigation. | `parseElementsRouteQuery()` validates strictly against `SHARED_PALETTE_KINDS` and super-group allowlists (no innerHTML/untrusted interpolation); `<ideogram-asset-card>` resolves object URLs client-side only and revokes every created URL on refresh and `disconnectedCallback`. |
| **Catalog & entity scan ceilings** (hundreds of assets, artboards, or generations) | Repeated re-indexing or cross-project entity scans could stall rendering on `/elements`. | `ElementsCatalogIndex` computes `O(B + G + A)` inverted maps inside a per-instance `Signal.Computed`; entity freshness loads only referenced `projectId`s via `by_project` index and skips `ideogram-harvest-v1` entirely when zero `entityId` snapshots exist. |

---

## Non-Functional Requirements

* **Performance & Storage Footprint:**
  * Catalog indexing runs in `O(B + G + A)` inside a per-instance `Signal.Computed` (replacing repeated `O(A × (B + G))` scans), and `saveSharedPaletteItem()` uses a single-key `idbGet` lookup instead of reading the entire `asset_palette` store on every write.
  * Each promoted snapshot caps pinned hashes at `MAX_ASSET_VISUAL_REFS = 3` (metadata-only `contentHash` + optional `HarvestCropRecipe`; zero base64 blobs stored in `ideogram-studio-workspace`).
  * `/elements` does not open `ideogram-harvest-v1` on startup when zero palette items carry `promotedFrom.entityId`.
  * Strict Vite client bundle isolation: `index.html`, `canvas.html`, `canvas-pro.html`, `boards.html`, `boards-pro.html`, `generations.html`, and `evals.html` must never transitively import `pasteboard-gpu-plane`, `ideogram-pasteboard-stage`, `ideogram-harvest-store`, or `fflate`.
* **SSR Safety & Accessibility:**
  * `src/schema/elements-registry.ts`, `src/state/generation-routing.ts`, and `src/state/elements-catalog-index.ts` must not access browser-only globals (`window`, `document`, `URL.createObjectURL`) at module evaluation time and must hold zero module-level mutable user state.
  * Every new and modified UI control uses registered `@en-reve/*` components (`en-button`, `en-select` + `en-select-option`, `en-badge`, `en-alert`, `en-link`) with valid `size` values (`small` / `medium` / `large`, never `sm`) and `@en-change` (never `@en-close`). Disabled Phase 3B scene-modifier apply controls remain keyboard-discoverable with explicit reason copy.
* **Rollout & Rollback:**
  * `ideogram-studio-workspace` remains at `DB_VERSION = 2` and `ideogram-harvest-v1` remains at `DB_VERSION = 2` (zero schema-version upgrades).
  * `listSharedPaletteItems()` filters out unrecognized kinds in memory without mutating IndexedDB. Because `DB_VERSION` remains `2`, reverting to an unpatched Phase 2 build after creating Phase 3A kinds requires a forward-fix or removing/filtering the 6 new kinds from `asset_palette` beforehand so Phase 2 readers do not fall through to `'background'`.

---

## Detailed Implementation

This plan enumerates every file created or modified for **Harvest Phase 3A** (`0` files deleted), grouped into two independently buildable (`npm run typecheck` green) and testable implementation batches.

### Batch 1: Registry, Storage Hardening, Catalog Index & Cross-DB Pin/Refresh Services

#### Created Files
1. **`src/schema/elements-registry.ts`**
   * *What:* Define `SHARED_PALETTE_KINDS` (10 kinds), `ELEMENT_SUPER_GROUPS` (`'subjects' | 'scene' | 'look'`), `ElementApplyMode` (`'deterministic' | 'llm-merge-phase3b'`), exhaustive `ELEMENT_KIND_REGISTRY: Record<SharedPaletteKind, ElementKindDescriptor>`, `mapHarvestEntityKindToPaletteKind(kind)`, `assertNeverKind(x: never)`, `computeAssetDedupeKey(item)` (`fp:v1:<kind>:<canonical>` — entity-anchored `fp:v1:<kind>:entity:<entityId>` when `promotedFrom.entityId` is set; structural `fp:v1:element:<type>:<normalizedText>|<normalizedDesc>|<sortedUpperHexes>` excluding `bbox`; `character`/`costume` including `element.text`; `location` including sorted `palette`), `computeAssetContentDedupeKey(item)` (secondary content-only key for live-board deduplication), `extractItemVisualRefs(item)`, and `extractPinnedContentHashes(item)` (unions `pinnedContentHashes`, `visualRefs[].contentHash`, and legacy `promotedFrom?.contentHash`/`cropRecipe?.contentHash`).
   * *Why:* Eliminates duplicated 4-kind unions, fixes silent `'background'` fallthroughs across 9 files, and unifies divergent deduplication keys.
2. **`src/state/elements-catalog-index.ts`**
   * *What:* Implement an instance-scoped `ElementsCatalogIndex` backed by `Signal.Computed` over `(paletteItems, canvases, records)` producing `byId`, `byKind`, `bySuperGroup`, `byEntityId: Map<string, readonly CatalogAsset[]>` (multi-map), `countsByKind`, `countsBySuperGroup`, `boardUsageByAssetId`, and `generationUsageByAssetId` in a single `O(B + G + A)` pass, suppressing live-board element entries when `artboard.paletteItemIds` already links a saved item with matching content, and logging `catalogRebuildMs` / `itemCount` when `debugUiEnabled` is active.
   * *Why:* Replaces unmemoized 5×-per-render `#buildCatalogAssets()` and `O(A × (B + G))` reverse-usage scans while staying SSR-safe (zero module-global state).
3. **`src/harvest/harvest-snapshot-sync.ts`**
   * *What:* Leaf-only module (importing only `../schema/harvest-types.js`, `../schema/elements-registry.js`, `../state/harvest-storage.js`, `../state/workspace-storage.js`, `../state/harvest-eval-color.js`, and `./crop-quality.js` — zero imports of `ideogram-harvest-store.ts`, `pasteboard-*`, `stage0-*`, or `fflate`). Exports the shared pure `buildEntitySnapshotFields(entity, cardsById, obsByHash)` payload builder (reused by `harvest-promotion.ts`), `computeEntitySourceDigest(entity, topRefs)`, cycle-safe `resolveCanonicalEntity(entitiesById, entityId)`, `selectTopEntityVisualRefs(entity, cardsById, obsByHash)` (capped at `3`, ranked by `CropQualityReport.grade` then `sharpness`, full-frame fallback when `elementIndex` is absent), `loadEntitiesForSnapshots(items)` (using `harvestIndexGetAll(HARVEST_STORES.entities, 'by_project', projectId)` per distinct referenced `projectId`), `checkSnapshotFreshness(item, entitiesById)`, and `refreshPromotedSnapshotFromHarvest(item)` (delegating pin delta + write to `saveSharedPaletteItem()`, preserving `id`/`useCount`/`canvasScopeId` and custom user renames via `sourceCanonicalName`).
   * *Why:* Keeps cross-DB refresh and merge-chain traversal testable, shared with promotion, and strictly isolated from non-harvest Vite bundles.

#### Modified Files
4. **`src/schema/harvest-types.ts`**
   * *What:* Export `MAX_ASSET_VISUAL_REFS = 3`, `AssetVisualRef` (`{ contentHash, cropRecipe?, role: 'primary' | 'supporting' }`), `SnapshotFreshnessState`, and `RefreshSnapshotOutcome`. Extend `HarvestPromotionProvenance` with optional `sourceCanonicalName?: string`, `sourceDigest?: string`, `lastSyncedAt?: string`, and `pinnedContentHashes?: readonly string[]`.
   * *Why:* Gives promoted snapshots bounded multi-card visual references, rename preservation, and staleness metadata without breaking existing Phase 2 records.
5. **`src/state/workspace-storage.ts`**
   * *What:* Keep `DB_VERSION = 2`. Import `SharedPaletteKind` from `src/schema/elements-registry.ts`, add the 6 new discriminated `SharedPaletteItem` variants (`CharacterPaletteAssetItem`, `CostumePaletteAssetItem`, `LocationPaletteAssetItem`, `CompositionPaletteAssetItem`, `TimeOfDayPaletteAssetItem`, `SeasonPaletteAssetItem`), and add optional `visualRefs?: readonly AssetVisualRef[]` on `ElementPaletteItem` (preserving legacy `cropRecipe`). Keep `IdeogramGenerationsInitialBootstrap.initialSection` accepting both legacy and new section slugs during Batch 1 (adding optional `initialKind?: SharedPaletteKind | null`) so Batch 1 passes `npm run typecheck` standalone. Add `idbGet<T>(db, storeName, id)` helper. Add non-destructive `listSharedPaletteItems()` validation omitting unrecognized kinds in memory. Update `saveSharedPaletteItem()` to fetch `existing` via single-key `idbGet`, compute `addedHashes` / `removedHashes` via `extractPinnedContentHashes()`, and (only when non-empty) dynamically import `harvest-storage.ts` to run `pinBlobsForPaletteItem(addedHashes, id)` → `idbPut` (with rollback unpin on failure) → `unpinBlobsForPaletteItem(removedHashes, id)`. Update `deleteSharedPaletteItem(id)` to fetch `existing`, delete from `asset_palette`, and dynamically import `harvest-storage.ts` to call `unpinBlobsForPaletteItem(extractPinnedContentHashes(existing), id)`.
   * *Why:* Centralizes all write/copy/refresh/delete pin management in one place (fixing `/boards` delete leaks), eliminates full-store write scans, and avoids IndexedDB `VersionError` on downgrade by keeping `DB_VERSION = 2`.
6. **`src/state/harvest-storage.ts`**
   * *What:* Keep `HarvestBlobRecord.pinnedByPaletteItemIds: readonly string[]` unchanged. Add `pinBlobsForPaletteItem(contentHashes, paletteItemId)` (single `readwrite` `blobs` transaction), `unpinBlobsForPaletteItem(contentHashes, paletteItemId)` (calling `pruneIfUnreferenced` per hash), preserve `HARVEST_STORES.crops` entries while `pinnedByPaletteItemIds.length > 0`, and unify `resolveHarvestCropObjectUrl()` through `resolveHarvestVisualRefObjectUrl(ref)` (`crop → thumb → proxy` with typed miss reason).
   * *Why:* Supports atomic multi-ref pinning (`<= 3` hashes), prevents premature crop eviction, and provides full-frame previews for `location`, `composition`, and `compareBatch` entity members.
7. **`src/harvest/harvest-archive.ts`**
   * *What:* In `restoreArchivePayloadToStorage()`, perform `get`, merge `existing.pinnedByPaletteItemIds` + reconciled `refCount`, and `put` within the same IndexedDB `readwrite` transaction instead of resetting `pinnedByPaletteItemIds: []`.
   * *Why:* Fixes the archive-restore bug that wipes `/elements` blob pins and causes premature GC of referenced media.
8. **`src/harvest/harvest-promotion.ts`**
   * *What:* Consolidate duplicated per-kind promotion boilerplate onto a shared `buildPromotedPaletteItem(...)` helper (reusing `buildEntitySnapshotFields` from `harvest-snapshot-sync.ts`) and remove direct `pinBlobForPaletteItem` calls (now owned centrally by `saveSharedPaletteItem()`). Add `promoteHarvestEntityToLibrary(entity, cardsById, obsByHash)` and `promoteHarvestSidecarSeedToLibrary(card, obsRec, kind, value)`.
   * *Why:* Enables one-click entity and world-building seed promotion with centralized pin management and `sourceDigest` / `sourceCanonicalName` stamps.
9. **`src/state/generation-routing.ts`**
   * *What:* Derive `ElementsTab`, `parseElementsRouteQuery(params): { readonly section: ElementsSectionTab; readonly kind: SharedPaletteKind | null }` (with full legacy slug mapping and valid `?kind=` overriding `?tab=`), and `buildElementsHref()` from `src/schema/elements-registry.ts`.
   * *Why:* Keeps all `/elements` URL routing in one module with backward-compatible deep links.

---

### Batch 2: Faceted UI Components, Surface Integration, Documentation & Tests

#### Created Files
10. **`src/components/ideogram-asset-card.ts`**
    * *What:* Reusable En Reve Lit component rendering any `SharedPaletteItem` driven by `ELEMENT_KIND_REGISTRY`: visual reference thumbnail (`resolveHarvestVisualRefObjectUrl` with client-only `blob:` URL revocation and text-only fallback), kind `<en-badge size="small">`, Harvest freshness `<en-badge size="small">` (`Stale` / `Merged` / `Rejected` / `Source removed`), **Refresh from Harvest** / **Follow merged entity** `<en-button size="small">`, `/harvest?projectId=...&entityId=...` `<en-link>`, **Copy descriptor** button, and reverse-usage links.
    * *Why:* Prevents `ideogram-generations-app.ts` (3,056 lines) from growing further and isolates visual-ref URL lifecycle.
11. **`tests/unit/harvest-phase3a-registry-and-catalog.test.ts`**
    * *What:* Unit tests verifying all 10 kinds in `ELEMENT_KIND_REGISTRY`, `computeAssetDedupeKey` (including `element.text` non-collision, `bbox` exclusion, `location.palette`, entity anchoring), `ElementsCatalogIndex` `O(B + G + A)` reverse-usage accuracy + live-board duplicate suppression + `byEntityId` multi-map, `parseElementsRouteQuery` SSR/legacy/mismatch precedence, non-destructive `listSharedPaletteItems()` filtering, and `saveSharedPaletteItem()` single-key write.
    * *Why:* Verifies core registry, dedupe, routing, and catalog invariants.
12. **`tests/unit/harvest-phase3a-pinning-and-refresh.test.ts`**
    * *What:* Unit tests verifying centralized `saveSharedPaletteItem()` `pin(added) → put → unpin(removed)` + rollback on `idbPut` failure, `deleteSharedPaletteItem()` `delete → unpin` from any surface, `<= 3` visual-ref capping + quality ranking, full-frame `crop → thumb → proxy` fallback + crop preservation while pinned, `harvest-archive.ts` same-transaction pin preservation, `mergedIntoId` cycle-safe chain resolution, `sourceCanonicalName` rename preservation, and all 5 `SnapshotFreshnessState` outcomes (`synced`, `stale`, `merged`, `rejected`, `missing-source`).
    * *Why:* Verifies cross-DB storage integrity and refresh lifecycle edge cases.
13. **`tests/e2e/harvest-phase3a-elements-and-provenance.spec.ts`**
    * *What:* Playwright Chromium E2E + `axe-core` accessibility test verifying: (a) `/elements` SSR hydration on legacy `?tab=elements` and new `?tab=subjects&kind=character` deep-links, (b) promoting a confirmed `character` entity and a `location` seed from `/harvest`, (c) deterministic apply of `character` on `/boards` and visibly disabled Phase 3B affordance on `location`, (d) explicit **Refresh from Harvest** after upstream entity rename/merge, and (e) deleting from `/boards` unpins `ideogram-harvest-v1`.
    * *Why:* Verifies end-user behavior, keyboard accessibility, and cross-DB cleanup in a real browser.

#### Modified Files
14. **`src/server/api-handler.ts`**
    * *What:* Replace the hardcoded 6-tab allowlist at `GET /elements` (`lines 461-469`) with `parseElementsRouteQuery(url.searchParams)` from `src/state/generation-routing.ts`, forwarding both `initialSection` and `initialKind` into `renderGenerationsDoc({ bootstrap })`.
    * *Why:* Guarantees SSR/client hydration parity on `/elements?tab=...&kind=...` and legacy deep-links.
15. **`src/components/define-generations.ts`**
    * *What:* Register `<ideogram-asset-card>` alongside the existing `import './register-en-reve.js'` side-effect import (which already registers `en-alert`, `en-badge`, `en-button`, `en-link`, `en-select`, and `en-select-option`).
    * *Why:* Guarantees SSR + client registration parity on `/elements`.
16. **`src/components/ideogram-generations-app.ts`**
    * *What:* Replace `#buildCatalogAssets()` and `#computeReverseUsage()` with `ElementsCatalogIndex`. Switch top-level tabs to 5 tabs (`Generations`, `Boards`, `Subjects & Props`, `Scene & Atmosphere`, `Look & Framing`) honoring `bootstrap.initialSection` and `bootstrap.initialKind`, with count-badged kind sub-filters (muting zero-count kinds) and `<ideogram-asset-card>` items. Remove the manual pre-delete `unpinBlobForPaletteItem` call (`lines 1651-1655`) and unused import (`line 39`) so deletion relies on `deleteSharedPaletteItem()`. Lazily open `ideogram-harvest-v1` (via `loadEntitiesForSnapshots`) and subscribe to `BroadcastChannel('ideogram-harvest-sync')` only when at least one item carries `promotedFrom.entityId`, computing freshness badges and wiring explicit **Refresh from Harvest**.
    * *Why:* Eliminates per-render latency spikes, fixes flat tab overflow, enforces `delete → unpin` ordering, and wires entity freshness/refresh with zero startup overhead for non-Harvest users.
17. **`src/components/ideogram-asset-palette.ts`**
    * *What:* Replace hardcoded 4-kind badges/renderers and wrapping filter pills with `ELEMENT_KIND_REGISTRY` exhaustive dispatch and a compact `<en-select>` using flat `<en-select-option>` values (`'all'`, `'group:subjects'`, `'group:scene'`, `'group:look'`, `'kind:<SharedPaletteKind>'`). Keep all 10 kinds visible, rendering a visibly disabled **Apply** button with explicit `"LLM merge arrives in Phase 3B — inspect or copy descriptor"` helper text for `llm-merge-phase3b` kinds while keeping inspect, copy, and delete enabled.
    * *Why:* Eliminates silent `'background'` fallthroughs and prevents filter-pill overflow in `/boards` sidebars.
18. **`src/components/ideogram-jit-idea-palette.ts`**
    * *What:* Replace hardcoded 4-tab filter (`Ideas`, `Looks`, `Backdrops`, `Palettes`) and `'Backdrop'` fallthrough with `ELEMENT_KIND_REGISTRY` exhaustive dispatch, flat `<en-select-option>` filter (`'all'`, `'group:*'`, `'kind:*'`), and visibly disabled Phase 3B apply affordances for scene-modifier kinds.
    * *Why:* Fixes both `/canvas-pro` and `/boards-pro` floating `320px` palette sheets.
19. **`src/state/ideogram-boards-store.ts`**
    * *What:* Replace ad-hoc element/palette fingerprinting with `computeAssetDedupeKey()`. Update `applyPaletteItemToArtboards()` to use exhaustive `switch (item.kind)`: apply `character` and standalone `costume` deterministically to `compositional_deconstruction.elements[]` (`type: 'obj'`, non-overlapping default `bbox`, `colors` from `item.element.colors`, single undo step), and return without mutating `artboard.paletteItemIds` for `llm-merge-phase3b` kinds. Update `buildProvenanceForArtboard()` to read `item.element.colors` for `character` and `costume`.
    * *Why:* Unifies `/boards` deduplication, enables deterministic `character`/`costume` reuse, and prevents `paletteItemIds` corruption.
20. **`src/components/ideogram-boards-app.ts`**
    * *What:* Replace the unsafe `else` fallthrough in `"Copy to New Canvas"` (`lines 1221-1266`) with an exhaustive helper that preserves all 10 kinds and clones `visualRefs`/`promotedFrom`, relying on `saveSharedPaletteItem()` and `deleteSharedPaletteItem()` for centralized blob pinning/unpinning.
    * *Why:* Fixes copy fallthrough bugs and the `/boards` delete blob-pin leak with zero direct `harvest-storage.ts` imports in the UI component.
21. **`src/components/ideogram-boards-pro-app.ts`**
    * *What:* Guard `<ideogram-jit-idea-palette>` apply handler on `applyMode === 'deterministic'` (no-op with status notice if a disabled scene-modifier event is dispatched programmatically).
    * *Why:* Keeps `/boards-pro` aligned with the exhaustive 10-kind contract.
22. **`src/state/ideogram-canvas-pro-store.ts` & `src/components/ideogram-canvas-pro-app.ts`**
    * *What:* Update `applySharedPaletteItem()` to exhaustive `switch (item.kind)` returning `boolean`: apply `character` (`kind: 'subject'`) and standalone `costume` (`kind: 'prop'`) into `AbstractScene.ideas` deterministically and return `false` without mutating scene state on `llm-merge-phase3b` kinds; guard `ideogram-canvas-pro-app.ts:958-961` so `#persistSession()` runs only when `applySharedPaletteItem()` returns `true`.
    * *Why:* Enables deterministic `character`/`costume` reuse on `/canvas-pro` without spurious session writes.
23. **`src/components/ideogram-harvest-triage-drawer.ts`, `src/components/ideogram-harvest-inspector.ts` & `src/components/ideogram-harvest-app.ts`**
    * *What:* Add **Promote to `/elements`** (and `"In /elements"` badge when already promoted) on confirmed entities in `ideogram-harvest-triage-drawer.ts`; update `ideogram-harvest-inspector.ts` (`lines 418-428`) to render `sidecar.composition` and expose card-level **Promote** actions for `location`, `composition`, `time_of_day`, and `season` (replacing `"Library promotion arrives in Phase 3."`); parse `?entityId=` on `/harvest` boot in `ideogram-harvest-app.ts` to open the triage drawer focused on that entity. (`src/components/ideogram-harvest-drawer.ts` is unchanged in Phase 3A.)
    * *Why:* Completes bidirectional `/harvest` ↔ `/elements` reverse provenance and entity/sidecar promotion.
24. **`tests/unit/harvest-phase2e-bundle-and-enreve.test.ts`**
    * *What:* Extend `checkedEntries` to include `evals.html` (keeping `forbiddenSubstrings` as `pasteboard-gpu-plane`, `ideogram-pasteboard-stage`, `ideogram-harvest-store`, and `fflate`), and include `src/components/ideogram-asset-card.ts`, `src/components/ideogram-asset-palette.ts`, and `src/components/ideogram-jit-idea-palette.ts` in the En Reve contract audit (`size="sm"` / `@en-close` checks).
    * *Why:* Enforces strict bundle isolation and En Reve compliance across all Phase 3A surfaces.
25. **`README.md`**
    * *What:* Document Phase 3A's 10-kind `/elements` registry, 3-super-group navigation, `entityId` reverse provenance + explicit refresh, and `DB_VERSION = 2` downgrade notes.
    * *Why:* Keeps repository documentation synced with behavior changes.

### Verification Command Sequence
1. Targeted unit iteration: `npx vitest run tests/unit/harvest-phase3a-registry-and-catalog.test.ts tests/unit/harvest-phase3a-pinning-and-refresh.test.ts`
2. Full build + static checks: `npm run typecheck && npm run lint && npm run build`
3. Full unit, SSR & bundle-isolation suite: `npx vitest run`
4. Playwright E2E + `axe-core`: `npx playwright test tests/e2e/harvest-phase3a-elements-and-provenance.spec.ts tests/e2e/canvas-and-boards-pro.spec.ts`
