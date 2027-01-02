# Phase 4B: Multi-Image Ontology Clustering Eval Spec

**Author:** Westbrook  
**Date:** 2026-12-30  
**Status:** Approved (Post-Goldfish Review)  
**Suite ID:** `harvest-clustering-v1` (Suite 14)

---

## 1. The Problem

`/harvest` extracts per-image observations (`qwen4:latest`), packs images into batches using Stage 0 pixel features (`globalPalette`, `dHashHex64`) and sidecar identity tokens (`src/harvest/candidate-gating.ts`), compares image batches to propose cross-image entity links (`qwen4:latest`), and confirms candidate memberships (`d1-omni:2b`). Existing Suites 9–10 measure single-image grounding and single-batch co-occurrence in isolation, but nothing in `/evals` measures the **end-to-end clustering outcome** across a full image set:

- Whether distinct appearances of the same character, costume, or location collapse into one entity cluster (recall / avoiding false splits).
- Whether different characters, outfits, or rooms stay in separate clusters (precision / avoiding false merges).
- How batch size (`4` vs `6`) and conflict pruning (`d1-omni:2b` flag-only vs pruning members where `confirmed === false` or `confidence < 0.70`) shift cluster quality when applied to the same workflow `/harvest` uses. (Sweeping confirmation threshold values, compare ordering, or prompt versions is deferred to follow-up arms once the initial baseline is pinned.)

Without a set-level clustering eval, changes to `/harvest` clustering rules or defaults cannot be measured against regressions before rolling them into the live page.

## 2. Overview

This design adds **Suite 14 (`harvest-clustering-v1`)** in `/evals` built directly on the existing `/harvest` server pipeline (`extract` → `packComparisonBatches` → `compare` → cluster assembly → `confirm` → conflict handling).

- **Initial corpus:** Set 1 (`set-01-harbor`) references the existing 7 Harbor fixtures in `evals-fixtures/manifests/harvest-phase1-manifest.json` (`fx-harbor-01`..`fx-harbor-07`) and derives its ground-truth clusters directly from that manifest's `entities[]` and `linkAcrossImages` annotations so Harbor ground truth is never duplicated.
- **Multi-set schema:** The manifest and suite runner are keyed by `setId` with an optional `sourceManifest` field (defaulting to `harvest-phase1-manifest.json`), so 2–4 additional curated sets can be added as JSON entries without changing runner or scorer code.
- **Direct `/harvest` feedback loop:** The suite shares the pure cluster-assembly and confirmation reducer (`src/harvest/harvest-clustering.ts`) with `/harvest`, so reducer changes tested in Suite 14 apply to `/harvest` without a second implementation, and winning parameter values (`batchSize`, conflict pruning) map directly to `HARVEST_PHASE2_DEFAULTS`.

## 3. Goals

1. **Measure end-to-end clustering quality per image set** using entity-aligned pairwise Precision, Recall, F1, false merges, false splits, singleton decoy resistance, and per-kind breakdown for `character`, `costume`, and `location`.
2. **Reuse existing `/harvest` tooling** (`packComparisonBatches`, `port.extractVisionSingle`, `port.compareVisionBatch`, `port.confirmVisionCandidates`, and the shared clustering reducer) so eval runs mirror live `/harvest` behavior.
3. **Bootstrap with Harbor (7 images)** as Set 1 while supporting **3–5 image sets** (`6–10` images each) via `evals-fixtures/manifests/harvest-phase4b-clustering-manifest.json`.
4. **Run inside the existing durable server-side `/evals` queue** using 3 model-homogeneous waves so `qwen4:latest` and `d1-omni:2b` swap VRAM once per run.
5. **Surface diagnostics** in `/evals`: exact false-merge pairs, false-split pairs, predicted-to-ground-truth cluster alignment, and `d1-omni:2b` confirmation confidence scores.

## 4. Non-Goals

- Adding new clustering algorithms, embedding models, or external vector stores before establishing a baseline on the current `/harvest` pipeline.
- Building or curating Sets 2–5 inside this initial batch (only the multi-set schema and Set 1 Harbor entry are required first).
- Modifying Suites 9, 10, 11, 12, or 13 schemas or pinned baselines.
- Wiring IndexedDB entity deletion/archival flows into `IdeogramHarvestStore` for `pruneConflicts: true` before eval data justifies enabling pruning in production.
- Replicating browser-only `[IMG_1]..[IMG_N]` margin-labeled comparison thumbnails (`renderLabeledComparisonThumb`) on the Node server.

---

## 5. Technical Plan

### 5.1 Shared Pure Clustering Reducer

Cluster assembly and confirmation handling currently live privately inside `IdeogramHarvestStore` (`#applyCompareResult` and `#applyConfirmResult` in `src/state/ideogram-harvest-store.ts`), coupled to IndexedDB persistence (`saveHarvestEntity`).

This design extracts the pure cluster-state transitions into a shared SSR-safe module **`src/harvest/harvest-clustering.ts`** called by both `/harvest` and Suite 14:

- **`applyCompareLinksToClusters(existingEntities, entityLinks, options)`**
  - Inputs: current `HarvestEntity[]`, ordered `BatchComparisonResult.entityLinks`, `cardsByHash` (mapping `contentHash` → `{ itemId, contentHash }`), `projectId`, `nowIso`, and injectable `idFactory` (deterministic in tests/evals; `createId('ent')` in `/harvest`).
  - Matching rule: matches each incoming link to the first non-merged entity (`mergedIntoId === null`) with the same `kind` and normalized `canonicalName` or `aliases` equality (`normalizeText`), preserving existing `/harvest` behavior. Unmatched links create a new entity with `status: 'tentative'` (unreviewed candidate awaiting user confirmation or promotion in `/harvest`), `canonicalName: link.label.trim()`, and `visualDescriptor: link.evidence?.trim() || link.label.trim()`.
  - Deterministic batch ordering: callers feed Wave 2/3 compare results in deterministic batch index order so `canonicalName` and `visualDescriptor` assignment is reproducible.
  - Return shape: `{ entities, createdIds, updatedIds }`, so `IdeogramHarvestStore.#applyCompareResult` persists only created/updated entities to IndexedDB instead of rewriting unchanged rows.

- **`applyConfirmOutcomesToClusters(entities, outcomesByEntityId, options)`**
  - Inputs: `entities`, map of `entityId → readonly CandidateConfirmationOutcome[]`, `confirmThreshold` (default `SIDECAR_EQUIVALENCE_THRESHOLD = 0.70`), `pruneConflicts: boolean`, `nowIso`.
  - Conflict rule: an outcome is a conflict when `outcome.confirmed === false || (outcome.confidence !== null && outcome.confidence < confirmThreshold)`. When `outcome.confirmed === null && outcome.confidence === null` (model parse/error), the member is **not** flagged or pruned (preserving live `/harvest` semantics) and is counted in an info-only `nullConfirmOutcomeCount` diagnostic.
  - Flag vs prune: records `conflictFlags` on matching `memberRefs` (`member.contentHash === outcome.imageId`). When `pruneConflicts: true`, removes flagged members from `memberRefs` and drops any cluster whose remaining `memberRefs.length < 2`.
  - Return shape: `{ entities, updatedIds, droppedEntityIds, conflictFlagCount, prunedMemberCount }`. `IdeogramHarvestStore.#applyConfirmResult` invokes this with a single-entry map `{ [job.entityId]: result.outcomes }` and `pruneConflicts: false` (flag-only, preserving current IndexedDB behavior).

### 5.2 Strategy Arms (Config-Only Parameter Sweep)

Suite 14 compares **3 config-only arms** over the same `/harvest` pipeline (`packComparisonBatches` uses `scope: 'project'`, `minAffinityScore: 0.35`, `maxBatches: HARVEST_PHASE2_DEFAULTS.maxAutoCompareBatchesPerWave = 12`):

| Arm ID | `batchSize` | `minAffinityScore` | `confirmThreshold` | `pruneConflicts` | Purpose |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `harvest-default` | `4` | `0.35` | `0.70` | `false` | Mirror of live `/harvest` (`HARVEST_PHASE2_DEFAULTS`, flag-only). |
| `batch-n6` | `6` | `0.35` | `0.70` | `false` | Tests whether packing up to the `N=6` cap reduces cross-batch exact-name splits without hurting compare precision. |
| `confirm-prune` | `4` | `0.35` | `0.70` | `true` | Tests whether pruning `d1-omni:2b`-flagged conflicts (`confirmed === false` or `confidence < 0.70`) reduces false merges without collapsing recall. |

### 5.3 Multi-Set Manifest Schema

Add **`evals-fixtures/manifests/harvest-phase4b-clustering-manifest.json`** (`manifestKind: 'harvest-clustering-v1'`) structured by `sets[]`:

- Each set entry contains:
  - `setId` (e.g. `set-01-harbor`), `title`, `description`
  - `sourceManifest?: string` (optional relative filename under `evals-fixtures/manifests/`, defaulting to `'harvest-phase1-manifest.json'`)
  - `fixtureIds`: ordered list of fixture IDs from `sourceManifest`
- **No duplicate ground truth:** Ground-truth clusters for each set are derived deterministically at load/scoring time from `sourceManifest`'s `fixtures[].entities[]` filtered to `set.fixtureIds`:
  - Group all entity annotations across `set.fixtureIds` by `entityId`.
  - `canonicalLabel` comes from `identityName || visualDescriptor`.
  - `recurring: uniqueFixtureIds.length >= 2` (matching `linkAcrossImages: true` in Harbor).
  - For Set 1 (`set-01-harbor`, all 7 Harbor fixtures `fx-harbor-01`..`fx-harbor-07`), this automatically yields the 7 recurring clusters (`char-patricia-moyer` `n=4`, `char-wyck-crawford` `n=4`, `char-tom-loftis` `n=2`, `cost-daisy-top` `n=2`, `cost-plaid-flannel-blue-white-red` `n=2`, `cost-utility-vest` `n=2`, `loc-wooden-cabin` `n=2`) and all singletons (`cost-plaid-flannel-orange-gray`, `loc-wood-study`, `loc-concrete-room`, `loc-dim-hallway`, etc.).
- Manifest validation (`validateHarvestClusteringManifest`) verifies no duplicate `setId`, every set has `>= 2` unique `fixtureIds`, every `fixtureId` resolves in `sourceManifest`, and derived recurring clusters have `>= 2` unique `fixtureIds`.

### 5.4 Model-Homogeneous 3-Wave Server Pipeline

Suite 14 runs inside the existing durable `/evals` job orchestrator (`src/server/evals/eval-wave-executors.ts`) under `EvalTrackKind: 'harvest-clustering'` with **3 waves** (single GPU model swap: `qwen4:latest` → `d1-omni:2b`).

Stage 0 pixel features (`globalPalette`, `dHashHex64`) are **not** a separate wave: `src/state/ideogram-evals-store.ts` already computes `stage0Report` during staging, and when a disk-resident fixture lacks `stage0Report` in `bundle.fixturesById`, Wave 2 lazily computes `globalPalette` and `dHashHex64` from `decodePngToRgba` (`src/server/png-codec.ts`) + `extractOkLabPalette` + `computeDHashHex64` (`src/harvest/oklab-color.ts`) using `port.loadFixtureBytes(asset, 'measure_png8')` (synthesizing `{ fixtureId, diskFixtureId: fixtureId }` when absent from `bundle.fixturesById`). Those Stage 0 features plus Wave 1 sidecar identity tokens feed `scoreCardPairAffinity` inside `packComparisonBatches` (`src/harvest/candidate-gating.ts`), which filters pairs below `minAffinityScore` (`0.35`).

```mermaid
flowchart LR
  W1["Wave 1 (Ollama qwen4:latest)<br/>Shared Single-Image Extract<br/>(port.extractVisionSingle, 1x per fixture/seed)"]
  W2["Wave 2 (Ollama qwen4:latest)<br/>packComparisonBatches + compareBatch<br/>(port.compareVisionBatch for N=4 and N=6)<br/>+ applyCompareLinksToClusters"]
  W3["Wave 3 (Ollama d1-omni:2b)<br/>Deduplicated confirmCandidates<br/>(port.confirmVisionCandidates)<br/>+ applyConfirmOutcomesToClusters + Score (3 arms)"]
  W1 --> W2 --> W3
```

Key orchestration & durability rules:
- **Seeds & trials:** Uses the canonical seed bank (`CANONICAL_SEED_BANK[t]`, with `n` = number of seeds `trialsN` and `k` = `targetK` for `pass^k`; smoke preset defaults to `n=1 / k=1`).
- **Disk fixture missing handling:** If `port.loadFixtureBytes` returns `null` for a required set fixture, all trials for that `(setId, seed)` record `status: 'skipped'` with a clear missing-fixture note.
- **Wave 1 (`stepKind: 'shared-derivation'`, `affectedTrialIds: []`):** Runs `port.extractVisionSingle` once per `(setId, fixtureId, seed)` and persists compact sidecar observations into `job.waveIntermediates` under `hc:obs:${setId}:${seed}:${fixtureId}`.
- **Wave 2 (`stepKind: 'shared-derivation'`, `affectedTrialIds: []`):** Runs `packComparisonBatches` + `port.compareVisionBatch` once per `(setId, batchSize, seed)` (`batchSize = 4` shared by `harvest-default` and `confirm-prune`; `batchSize = 6` for `batch-n6`), persists ordered `entityLinks`, `batchCount`, and `uncomparedPairs` into `job.waveIntermediates` under `hc:cmp:${setId}:${seed}:n${batchSize}`, and builds tentative clusters via `applyCompareLinksToClusters` **before** Wave 3 confirmation. Any `uncomparedPairs` returned by bisection are recorded in the trial diagnostics (single-pass Wave 2 does not re-queue them).
- **Wave 3 (`stepKind: 'trial'`, `affectedTrialIds` = all 3 arm trial IDs for `(setId, seed)`):**
  - Collects candidate confirmations across the assembled `N=4` and `N=6` clusters using live `/harvest`'s exact query string (`queryLabel = entity.visualDescriptor || entity.canonicalName`), deduplicating by `(queryLabel, kind, fixtureId)` and capping total probes per `(setId, seed)` at `MAX_CLUSTERING_CONFIRM_PROBES_PER_SET = 96` (recording `truncatedConfirmProbes` if exceeded).
  - Dispatches `port.confirmVisionCandidates` in batches (matching `VISION_QUEUE_LIMITS.maxConfirmItems`), persists confirm outcomes into `job.waveIntermediates` under `hc:cfm:${setId}:${seed}`, then runs `applyConfirmOutcomesToClusters` and `scoreHarvestClusteringTrial` for each of the 3 arms (`harvest-default`, `batch-n6`, `confirm-prune`) and checkpoints all 3 trials.
- **Pause/resume, retry & rescore:** Because Wave 1–3 outputs live in `job.waveIntermediates`, cooperative pause/resume, `eval-retry-trials`, and CPU-only `eval-rescore` reuse persisted intermediate results without re-running completed GPU waves.

### 5.5 Entity-Aligned Pairwise Clustering Scoring

Scoring is pure, deterministic TypeScript (`src/state/harvest-clustering-eval-suite.ts`) requiring no LLM calls, reusing canonical unordered fixture-pair builders from `src/state/harvest-eval-scoring.ts`.

Evaluated kinds are `character`, `costume`, and `location` (`text` and `prop` links are recorded as ungraded/info-only in Pass 1 because Set 1 Harbor has no recurring `text` or `prop` clusters).

1. **Deterministic Cluster-to-Ground-Truth Alignment (Greedy Best-First Jaccard):**
   Within each evaluated kind $k$, compute the fixture-set Jaccard similarity between every predicted cluster $p$ (`memberRefs.length >= 2`) and every recurring ground-truth cluster $g$. Following `matchBoundingBoxes` (`src/state/harvest-eval-scoring.ts:225–260`), sort candidate `(p, g)` pairs by descending Jaccard (tie-breaking by larger intersection, then lexicographical `g.entityId`, then `p.canonicalName`) and greedily assign one-to-one matches where Jaccard `> 0`.
2. **Entity-Level Pairwise Counts (No Multi-Entity Masking):**
   - For each matched pair `(p, g)`, compare unordered fixture pairs inside $p$ against unordered fixture pairs inside $g$: pairs in $p \cap g$ are **True Positives ($TP$)**, pairs in $p \setminus g$ are **False Merges ($FP$)**, and pairs in $g \setminus p$ are **False Splits ($FN$)**.
   - For any **unmatched** recurring ground-truth cluster $g$, all $\binom{|g|}{2}$ ground-truth pairs count as **$FN$** (false splits).
   - For any **unmatched** predicted cluster $p$, all $\binom{|p|}{2}$ predicted pairs count as **$FP$** (false merges).
   - **Cross-batch split count:** number of unmatched predicted clusters $p$ that overlap (`>= 1` shared `fixtureId`) with a ground-truth cluster $g$ of the same kind that is already matched to another predicted cluster.
   - **Singleton decoy resistance (`10 pts`):** let $S$ be the set of fixtures that contain a singleton (`recurring: false`) ground-truth entity of kind $k$ and **no** recurring ground-truth entity of kind $k$ (or any unmatched predicted cluster whose members are all singletons of kind $k$). `falseLinkRateOnSingletons` = `(count of singleton-only ground-truth entities falsely linked into any predicted cluster of kind k) / (total singleton-only ground-truth entities across evaluated kinds)`. If the denominator is `0`, decoy resistance defaults to `1.0`.
3. **Overall Averaging & Empty-Set Handling:**
   - The scorer reports per-kind Precision, Recall, and F1 plus both **micro-averaged** (pooled $TP, FP, FN$ across `character`, `costume`, `location`) and macro-averaged summaries.
   - The **Composite Score (`0..100`, pass threshold `75`, `status = compositeScore >= 75 ? 'passed' : 'failed'`)** uses **micro-averaged** overall Precision, Recall, and F1 so a single recurring location pair does not outweigh 12+ character pairs:
     - `50 pts`: Micro-averaged pairwise F1
     - `25 pts`: Micro-averaged pairwise precision (penalizes false merges explicitly, since bad merges corrupt promoted `/elements` assets — the reusable asset library fed by `/harvest`)
     - `15 pts`: Micro-averaged pairwise recall (penalizes false splits)
     - `10 pts`: Singleton decoy resistance (`1 - falseLinkRateOnSingletons`)
   - Empty-set rules: if $TP + FP = 0$ and $TP + FN = 0$, Precision = Recall = F1 = `1.0`; if $TP + FP = 0$ and $TP + FN > 0$, Precision = `1.0`, Recall = `0`, F1 = `0`; if $TP + FP > 0$ and $TP + FN = 0$, Precision = `0`, Recall = `1.0`, F1 = `0`.
4. **Info-only `EvalScoreCheck` entries (`check.kind === 'info'`):**
   - `packComparisonBatches` batch count & uncompared pair count
   - Cross-batch split count
   - `d1-omni:2b` conflict flag count, pruned member count, null-outcome count, and truncated-probe count

### 5.6 API, Store & `/evals` UI Surfaces

- **API (`src/server/api-handler.ts`):**
  - `GET /api/evals/clustering-manifest` — loads `harvest-phase4b-clustering-manifest.json` (realpath-contained under `fixturesStorage.manifestsDir`), resolves each set's `sourceManifest`, checks fixture disk availability via `fixturesStorage.listFixtures()`, runs `validateHarvestClusteringManifest()`, and returns HTTP `200` with `{ manifestKind: 'harvest-clustering-v1', description, sets, validationIssues }` (each set includes `availableFixtureIds`, `missingFixtureIds`, `availableOnDisk: boolean`, and derived `groundTruthClusters`). On missing manifest file, returns HTTP `200` with `{ manifestKind: 'harvest-clustering-v1', description: '...', sets: [], validationIssues: [] }` (matching `/api/evals/reference-manifest`).
- **Store (`src/state/ideogram-evals-store.ts`):**
  - Adds `#clusteringManifestSets` signal, `clusteringManifestSets` snapshot property, `refreshClusteringManifest()`, and `setTrackFilter('harvest-clustering')` handling (defaults to `smoke` `n=1 / k=1` preset and calls `refreshClusteringManifest()` + `refreshFixtures()`).
  - In `enqueueSelectedSuiteOnServer()`, attaches `clusteringSets`, `harvestFixtures`, and disk-fixture `fixturesById` entries (`{ fixtureId, diskFixtureId: fixtureId }`) when `trackKind === 'harvest-clustering'`.
- **UI (`src/components/ideogram-evals-clustering-panel.ts` + `src/components/ideogram-evals-app.ts`):**
  - Uses existing registered En Reve (`en-*`) components (`en-badge`, `en-button`, `en-card`, `en-table`) with zero inline styles and no new tag registrations required in `src/components/register-en-reve.ts`.
  - Adds `{ value: 'harvest-clustering', label: 'Clustering' }` to the Evaluation Track toggle group.
  - Registers `clusteringPanelStyles` in `IdeogramEvalsApp.styles`.
  - Adds `&& trackFilter !== 'harvest-clustering'` to the `Vision Model Override` / `Include MagicPrompt Probe` guard (`ideogram-evals-app.ts:1796–1799`) and renders `renderClusteringPreflightBanner` before the `trackFilter !== 'generation'` fallback (`ideogram-evals-app.ts:2011`).
  - **3-Column Comparison Matrix** (grouped by `setId`): columns for `harvest-default`, `batch-n6`, and `confirm-prune` showing composite score, micro Precision / Recall / F1 badges, per-kind F1 pills (`character`, `costume`, `location`), and false-merge / false-split counts.
  - **Trial Inspector section:** lists each predicted cluster with aligned ground-truth ID, member fixture previews (resolved via `this.#store.getFixturePreview(fixtureId)`), and `d1-omni:2b` confidence badges, plus **False Merges** and **False Splits** tables so failures can be traced to `src/harvest/candidate-gating.ts`, `compareVisionBatch`, or `confirmVisionCandidates`.

---

## 6. Risks & Limits

1. **Partial-wave failures & Ollama timeouts:** If `qwen4:latest` or `d1-omni:2b` times out mid-wave, the durable orchestrator checkpoints completed steps in `job.waveIntermediates` and marks failed trials `infra_error` (excluded from model pass-rate denominators via `summarizeEvalTrials`).
2. **Empty `packComparisonBatches` output:** If all pairwise affinities in a set fall below `minAffinityScore` (`0.35`), Wave 2 emits zero compare batches and all recurring entities become false splits. The `packComparisonBatches` batch count info check exposes this immediately.
3. **Wave 4 `d1-omni:2b` fan-out:** Noisy `compareVisionBatch` outputs on hard-negative sets can multiply confirmation calls. Capping probes at `MAX_CLUSTERING_CONFIRM_PROBES_PER_SET = 96` per `(setId, seed)` bounds wall-clock time; Set 1 Harbor (7 images) runs ~7 extracts + 2–3 compare batches + ~15–30 confirm items (~45–90s per seed), and 5 sets × 10 images stays within ~8–15 minutes per seed.
4. **Thumbnail-label parity vs live `/harvest`:** Live `/harvest` draws `[IMG_1]..[IMG_N]` margins on 512px thumbnails in a browser `OffscreenCanvas` worker (`renderLabeledComparisonThumb`), whereas Suite 14 (like Suite 10) sends staged fixture bytes from `bundle.fixturesById`. This known difference is accepted rather than adding server-side canvas rendering; if future runs show label-confusion errors in `compareVisionBatch`, thumbnail labeling can be added as a separate follow-up.
5. **Cross-seed variance:** `qwen4:latest` and `d1-omni:2b` outputs can vary across seeds; `n=1` smoke runs validate pipeline health, while `n=3 / k=3` runs are required before pinning baselines or changing `HARVEST_PHASE2_DEFAULTS`.
6. **Manifest security & path containment:** `GET /api/evals/clustering-manifest` resolves both the clustering manifest and any `sourceManifest` strictly inside `fixturesStorage.manifestsDir` (rejecting path traversal segments) and runs only on the local server.

---

## 7. Alternatives Considered

### 7.1 Single Baseline Arm (`harvest-default`) Only

- **Mechanism:** Run only the live `/harvest` default (`N=4`, `minAffinity=0.35`, `confirm=0.70`, flag-only) in Pass 1 and defer `batch-n6` and `confirm-prune` until a later iteration.
- **Why rejected:** Comparing existing `/harvest` config knobs (`N=4` vs `N=6`, flag-only vs `confirm-prune`) in the same sweep gives immediate A/B signal on whether batch size or confirmation pruning improves clustering without adding new algorithm code, and reuses the shared Wave 1 `extractVisionSingle` pass across all three arms.

### 7.2 Introduce New Cross-Batch Overlap Merging in Pass 1

- **Mechanism:** Add a zero-LLM cross-batch merger (merging same-kind `entityLinks` that share `>= 1` image across batches) alongside the live exact-name reducer in the initial suite.
- **Why rejected:** The initial suite must mirror tooling currently in `/harvest` to establish an unconfounded baseline and measure how often exact-name cross-batch splits actually occur (tracked via the cross-batch split counter) before designing reducer changes.

### 7.3 Extend Suite 10 (`harvest-batch-cooccurrence-v1`) Instead of Adding Suite 14

- **Mechanism:** Add set-level clustering arms and pairwise scoring inside Suite 10's existing manifest and baseline.
- **Why rejected:** Mutating Suite 10 would invalidate its pinned `p2-v1` baseline (`evals-results/baselines/harvest-batch-cooccurrence-v1.baseline.json`) and conflate single-batch raw co-occurrence recall with end-to-end multi-batch clustering and confirmation outcomes. Keeping Suite 14 isolated preserves Suite 10's regression history.

### 7.4 Use an LLM Judge (`d1-omni:2b` or `qwen4:latest`) to Grade Cluster Quality

- **Mechanism:** Feed predicted clusters and ground-truth cluster names to an LLM judge for a subjective quality score.
- **Why rejected:** Because every fixture carries ground-truth `entityId` memberships per kind, entity-aligned pairwise Precision / Recall / F1 and singleton decoy resistance are deterministic and require no LLM calls. `d1-omni:2b` is reserved strictly for the candidate confirmation step that `/harvest` itself executes.

---

## 8. Detailed Implementation

All files to create or modify, grouped into 4 sequential phases:

### Phase 1 — Shared `/harvest` Reducer, Types, Manifest & Pure Scoring

1. **Create `src/harvest/harvest-clustering.ts`**
   - *What:* Pure SSR-safe cluster reducer extracted from `IdeogramHarvestStore`:
     - `applyCompareLinksToClusters(existingEntities, entityLinks, { cardsByHash, projectId, nowIso, idFactory })` → `{ entities, createdIds, updatedIds }`.
     - `applyConfirmOutcomesToClusters(entities, outcomesByEntityId, { confirmThreshold, pruneConflicts, nowIso })` → `{ entities, updatedIds, droppedEntityIds, conflictFlagCount, prunedMemberCount, nullConfirmOutcomeCount }`.
   - *Why:* Ensures live `/harvest` and Suite 14 execute the same cluster assembly and confirmation handling without code duplication.
2. **Modify `src/state/ideogram-harvest-store.ts`**
   - *What:* Refactor `#applyCompareResult` and `#applyConfirmResult` to delegate to `applyCompareLinksToClusters` and `applyConfirmOutcomesToClusters` (`pruneConflicts: false`), persisting only `createdIds` / `updatedIds` to IndexedDB via `saveHarvestEntity`.
   - *Why:* Connects live `/harvest` to the shared reducer while keeping IndexedDB writes selective and flag-only.
3. **Modify `src/state/eval-metrics.ts`**
   - *What:* Add `'harvest-clustering'` to `EvalTrackKind`, include `'harvest-clustering'` in `isStrictPass` inside `summarizeEvalTrials`, define Suite 14's eval-only audit types (`HarvestClusteringArmId`, `HarvestGroundTruthCluster`, `HarvestClusteringManifestSet`, `HarvestClusteringManifest`, `HarvestClusteringFalseMerge`, `HarvestClusteringFalseSplit`, `HarvestClusteringKindMetrics`, `HarvestClusteringPredictedCluster`, `HarvestClusteringAuditMetrics`) or import them from `src/state/harvest-clustering-eval-suite.ts`, add `readonly clusteringAudit?: HarvestClusteringAuditMetrics | null;` to `EvalTrialRecord`, and register `buildHarvestClusteringSuiteSpec()` in **`SEEDED_EVAL_SUITES`**.
   - *Why:* Integrates Suite 14 into the eval catalog without polluting core `/harvest` runtime types in `src/schema/harvest-types.ts`.
4. **Modify `src/evals/eval-queue-types.ts`**
   - *What:* Import `HarvestClusteringManifestSet` and add `readonly clusteringSets?: readonly HarvestClusteringManifestSet[];` to `EvalRunInputBundle`.
   - *Why:* Allows the browser to submit clustering sets into the durable server queue job bundle.
5. **Create `evals-fixtures/manifests/harvest-phase4b-clustering-manifest.json`**
   - *What:* Multi-set clustering manifest (`manifestKind: 'harvest-clustering-v1'`) containing Set 1 (`set-01-harbor`, `sourceManifest: 'harvest-phase1-manifest.json'`, `fixtureIds: ['fx-harbor-01'..'fx-harbor-07']`).
   - *Why:* Provides the initial Harbor set without duplicating `harvest-phase1-manifest.json` ground-truth entities, in a schema ready for Sets 2–5.
6. **Create `src/state/harvest-clustering-eval-suite.ts`**
   - *What:* `HARVEST_CLUSTERING_SUITE_ID = 'harvest-clustering-v1'`, `HARVEST_CLUSTERING_ARMS` (`harvest-default`, `batch-n6`, `confirm-prune`), `deriveGroundTruthClustersFromFixtures()`, `validateHarvestClusteringManifest()`, `buildHarvestClusteringSuiteSpec()` (emitting `caseId = set.setId`, `strategyId = arm.id`, `stimulus = 'ollama-vision'`), and `scoreHarvestClusteringTrial()` implementing greedy best-first Jaccard cluster alignment, entity-level pairwise TP/FP/FN (reusing canonical pair helpers from `src/state/harvest-eval-scoring.ts`), micro-averaged `50/25/15` + `10` singleton decoy resistance composite (`>= 75` → `'passed'`), and `check.kind === 'info'` diagnostics.
   - *Why:* Pure, SSR-safe, deterministic suite specification and scoring engine.

### Phase 2 — Server 3-Wave Executor

7. **Modify `src/server/evals/eval-wave-executors.ts`**
   - *What:* Add `bundle.trackKind === 'harvest-clustering'` branch implementing the 3-wave model-homogeneous executor with `trialId = ${bundle.runId}_${set.setId}_${arm.id}_t${t}`:
     - **Wave 1 (`qwen4:latest`, `shared-derivation`):** Lazily resolve Stage 0 `globalPalette` + `dHashHex64` from `bundle.fixturesById[id].stage0Report` (or `decodePngToRgba` on `port.loadFixtureBytes(asset, 'measure_png8')` + `extractOkLabPalette` + `computeDHashHex64`, synthesizing `{ fixtureId, diskFixtureId: fixtureId }` if absent); run `port.extractVisionSingle` once per `(setId, fixtureId, seed)` (guarded by existence check) and persist via `waveIntermediatesPatch` (`hc:obs:...`).
     - **Wave 2 (`qwen4:latest`, `shared-derivation`):** Run `packComparisonBatches` (`scope: 'project'`, `minAffinityScore: 0.35`, `maxBatches: 12`) and `port.compareVisionBatch` once per `(setId, batchSize, seed)` (`N=4` shared by `harvest-default` and `confirm-prune`; `N=6` for `batch-n6`), run `applyCompareLinksToClusters` deterministically, and persist via `waveIntermediatesPatch` (`hc:cmp:...`).
     - **Wave 3 (`d1-omni:2b`, `trial`):** Deduplicate confirmation queries by `(queryLabel, kind, fixtureId)` where `queryLabel = entity.visualDescriptor || entity.canonicalName`, cap at `MAX_CLUSTERING_CONFIRM_PROBES_PER_SET = 96`, call `port.confirmVisionCandidates` in chunks, persist via `waveIntermediatesPatch` (`hc:cfm:...`), then run `applyConfirmOutcomesToClusters` and `scoreHarvestClusteringTrial` for all 3 arms.
     - Also wire `job.kind === 'eval-rescore'` to re-score `clusteringAudit` using persisted `job.waveIntermediates`.
   - *Why:* Keeps GPU model swaps to a single `qwen4:latest` → `d1-omni:2b` transition while supporting pause/resume, `eval-retry-trials`, and CPU-only `eval-rescore`.

### Phase 3 — API, Store & `/evals` UI

8. **Modify `src/server/api-handler.ts`**
   - *What:* Add `GET /api/evals/clustering-manifest` (realpath-contained under `fixturesStorage.manifestsDir`) that loads `harvest-phase4b-clustering-manifest.json`, resolves `sourceManifest`, derives `groundTruthClusters`, checks fixture disk availability via `fixturesStorage.listFixtures()`, runs `validateHarvestClusteringManifest()`, and returns HTTP `200` with `{ manifestKind, description, sets, validationIssues }` (or `sets: []` when missing).
   - *Why:* Serves validated multi-set clustering definitions and disk availability to `/evals`.
9. **Modify `src/state/ideogram-evals-store.ts`**
   - *What:* Add `#clusteringManifestSets` signal, `clusteringManifestSets` snapshot property, `refreshClusteringManifest()`, `setTrackFilter('harvest-clustering')` handling (defaults to `smoke` `n=1 / k=1` preset, calls `refreshClusteringManifest()` and `refreshFixtures()`), and attach `clusteringSets`, `harvestFixtures`, and disk-fixture `fixturesById` entries (`{ fixtureId, diskFixtureId: fixtureId }`) in `enqueueSelectedSuiteOnServer()`.
   - *Why:* Loads Suite 14 cases in the browser and packages disk fixtures for server-side queue execution.
10. **Create `src/components/ideogram-evals-clustering-panel.ts`**
    - *What:* SSR-safe Lit templates (`clusteringPanelStyles`, `renderClusteringPreflightBanner({ sets, validationIssues })`, `renderClusteringMatrix(trials, { onInspect })`, `renderClusteringTrialInspectSection(trial, { getFixturePreview })`) using registered `en-*` components and zero inline styles. Renders set-grouped 3-column comparison cards and Inspector tables for predicted clusters, member previews, `d1-omni:2b` confidence scores, false merges, and false splits.
    - *Why:* Surfaces clustering failure modes so findings map back to `src/harvest/candidate-gating.ts`, `compareVisionBatch`, or `confirmVisionCandidates`.
11. **Modify `src/components/ideogram-evals-app.ts`**
    - *What:* Call `refreshClusteringManifest()` on mount, register `clusteringPanelStyles` in `IdeogramEvalsApp.styles`, add `{ value: 'harvest-clustering', label: 'Clustering' }` to the Evaluation Track toggle group, add `&& trackFilter !== 'harvest-clustering'` to the `Vision Model Override` / `Include MagicPrompt Probe` guard (`ideogram-evals-app.ts:1796–1799`), render `renderClusteringPreflightBanner` before the `trackFilter !== 'generation'` fallback (`ideogram-evals-app.ts:2011`), render `renderClusteringMatrix` for runs with `clusteringAudit`, and render `renderClusteringTrialInspectSection` in the Trial Inspector drawer.
    - *Why:* Integrates Suite 14 cleanly into `/evals` Shadow DOM and navigation.

### Phase 4 — Tests, Verification & Documentation

12. **Create `tests/unit/harvest-clustering.test.ts`**
    - *What:* Unit tests covering `applyCompareLinksToClusters` (exact-name merge, cross-batch split, selective `createdIds`/`updatedIds`), `applyConfirmOutcomesToClusters` (flag-only vs `pruneConflicts: true` dropping `< 2`-member clusters, `null` outcome handling), `validateHarvestClusteringManifest` (valid Set 1 Harbor manifest + duplicate `setId` / missing fixture rejection paths), `scoreHarvestClusteringTrial` (perfect score, multi-entity collision handling on shared fixtures, false merge/split penalties, singleton decoy resistance including zero-singleton sets, empty predicted clusters), and `GET /api/evals/clustering-manifest` route response + missing-manifest fallback.
    - *Why:* Verifies cluster reducer behavior, manifest validation, API contract, and deterministic scoring math without GPU dependencies.
13. **Modify `tests/unit/evals-server-job-orchestrator.test.ts`**
    - *What:* Add a mocked in-process 3-wave Suite 14 orchestrator test asserting shared Wave 1 extraction, shared `N=4` Wave 2 compare between `harvest-default` and `confirm-prune`, separate `N=6` compare for `batch-n6`, Wave 3 deduplicated `d1-omni:2b` confirmation (`visualDescriptor || canonicalName`), `job.waveIntermediates` persistence, and pairwise scoring on persisted run output.
    - *Why:* Prevents regressions in wave ordering, deduplication, intermediate persistence, and scoring integration.
14. **Modify `README.md` and `docs/BACKLOG.md`**
    - *What:* Document `GET /api/evals/clustering-manifest` in `README.md`, and update `docs/BACKLOG.md` to mark Suite 13 as `n=3` pinned (`run_my9myode_lwdb`) and Suite 14 (`harvest-clustering-v1`) as implemented.
    - *Why:* Keeps repository documentation in sync with shipped behavior.
