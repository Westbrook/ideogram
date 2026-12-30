# Combined Multi-Reference Shootouts (`reference-multi-fidelity-v1`)

* **Author:** Westbrook Johnson
* **Date:** 2026-12-29
* **Status:** Ready for Review
* **Predecessor Brief:** `concepts_brief.md`

## The Problem

Single-reference testing in Suite 12 (`reference-fidelity-v1`, pinned in `evals-results/baselines/reference-fidelity-v1.baseline.json` from `run_my6lw2gp_fj03`) showed that `raw-bbox` and BiRefNet `cutout` plates already work reliably for a single character reference (`pass^3 = 1.0` across all five character cases, `82–91` composite). Live authoring surfaces (`/boards-pro` and `/canvas-pro`) also already forward multiple reference images into `ReferenceMultiLatent` (`remix` mode).

What remains unmeasured is whether attaching **two references simultaneously**—a `character` plate (`image 1`) and a `costume` plate (`image 2`)—actually applies both references cleanly in real workflows without:
1. Dragging source background, framing, or layout from either plate into the generated scene.
2. Failing to bind each reference to the right subject when two characters appear in the same frame (for example, placing `image 2`'s costume onto `image 1`'s character, or copying `image 1`'s face onto the second character).
3. Failing silently inside `qwen-json` prompt expansion before rendering even begins.

Additionally, two latent issues exist in the Suite 12 server wave executor (`src/server/evals/eval-wave-executors.ts`):
- Wave 5 omits `wearerCacheKey` when calling `probeReferenceFidelity()`, skipping costume wearer-face-bleed checks in server-executed runs.
- Wave 3 runs Qwen prompt expansion per trial instead of once per `(caseId, armId)`, tripling Ollama work at `n=3`.

## Overview

`reference-multi-fidelity-v1` is a new, isolated `/evals` suite that benchmarks simultaneous dual-reference `ReferenceMultiLatent` (`remix`) conditioning using `qwen-json` prompts across two distinct scenarios:
- **Same-subject binding:** The character from `image 1` wears the costume from `image 2` in a new target scene.
- **Cross-subject binding:** The character from `image 1` appears in the target scene alongside a second character who wears the costume from `image 2`.

Each case compares three arms (`no-ref`, `raw-bbox-qwen`, `cutout-qwen`). Renders are evaluated by a unified single-call `d1-omni:2b` probe that receives the **input JSON prompt, both reference images, the output JSON prompt, and the rendered output image** together, combining prompt-application grading (in the style of Suite 11) with image fidelity, bleed, framing, and layout-leakage checks for both references (in the style of Suite 12).

Suite 12 (`reference-fidelity-v1`) and its pinned baseline remain untouched in schema and arms, while its two latent server-executor bugs (`wearerCacheKey` forwarding and Wave 3 Qwen deduplication) are fixed in the same implementation batch.

## Goals

* Introduce an isolated suite (`reference-multi-fidelity-v1`) and manifest (`harvest-phase4b-multi-reference-manifest.json`) without mutating Suite 12's schema, arms, or pinned baseline.
* Cover both `same-subject` and `cross-subject` multi-reference binding using a composable N-slot reference contract (`slotIndex`, `role: 'character' | 'costume'`, `fixtureId`, `bbox`, optional `wearerBBox`, `targetBBox`, `targetElementIndex`).
* Keep the Pass 1 comparison matrix compact at 3 arms: `no-ref`, `raw-bbox-qwen`, and `cutout-qwen` (`qwen-json` + `remix`, deduplicating Qwen expansion once per `(caseId, armId)`).
* Evaluate each trial with a single unified `d1-omni:2b` `/v1/systemone` test containing: input JSON prompt, 2 reference images, output JSON prompt, and rendered output image—scoring both prompt binding and image fidelity/bleed/layout leakage (including cross-subject anti-bleed checks).
* Enforce fixture hygiene: disjoint `fixtureId` / `contentHash` across slots in every pair, no overlapping material or lighting terms between source and target setting summaries, and at least one low-floor character (`rf-char-patricia-occluded` or `rf-char-tom-profile`).
* Store scoring weights in a single declarative table keyed by `bindingMode` (`same-subject` | `cross-subject`) so scoring code, assertions, and documentation cannot drift.
* Fix Suite 12's missing `wearerCacheKey` forwarding (Wave 5) and per-trial Qwen expansion redundancy (Wave 3) in the same batch.
* Add a sibling multi-reference comparison matrix and Inspector UI displaying both source crops, both derived plates, the target render, and dual role scores.

## Non-Goals

* `edit-instruction` prompt passes (excluded after Suite 12 results).
* `rerender-isolate-*` derivation arms (scored `80.0` vs. `no-ref`'s `80.1` in Suite 12, with `layoutLeak = 0.82` on `rf-costume-rain-jacket`).
* Modifying Suite 12 (`reference-fidelity-v1`) arm definitions, scoring weights, or pinned baseline.
* Adding new multi-reference UI or workflow plumbing to `/boards-pro` or `/canvas-pro` (both already pass multi-image arrays to `ReferenceMultiLatent` `remix`).
* Running single-reference ablations (`char-only`, `costume-only`) across the full Pass 1 matrix (reserved strictly for on-demand investigation of failing cases).
* Full slot-order reversal (`[costume=1, character=2]`) across the Pass 1 matrix.

## Technical Plan

### 1. Data Flow (5-Wave Server-Executed Pipeline)

The new suite reuses the existing local-Node `EvalJobOrchestrator`, `ReferenceDeriver`, `ComfyUiClient` (`ReferenceMultiLatent` `remix`), and `OllamaClient` (`qwen4:latest` and `d1-omni:2b`).

```mermaid
flowchart TD
  M["harvest-phase4b-multi-reference-manifest.json\n(same-subject & cross-subject cases, disjoint fixtureIds)"]
  W1["Wave 1/5 (CPU)\nDerive raw-bbox crop per unique (fixtureId, bbox)\n+ optional costume wearerBBox crop"]
  W2["Wave 2/5 (ComfyUI)\nDerive BiRefNet cutout plate per unique (fixtureId, bbox)\n(shared across trials; cached in .derived-cache/)"]
  W3["Wave 3/5 (Ollama qwen4:latest)\nExpand input JSON prompt ONCE per (caseId, armId)\nbinding 'image 1' (char) & 'image 2' (costume)"]
  W4["Wave 4/5 (ComfyUI Ideogram 4.6)\nRender target PNG:\nno-ref -> T2I (0 ref)\nraw-bbox-qwen / cutout-qwen -> remix (2 refs)"]
  W5["Wave 5/5 (Ollama d1-omni:2b)\nUnified single-call probe:\ninput JSON + ref1 + ref2 + output JSON + render PNG\n-> prompt-app + fidelity + bleed + cross-bleed + layout"]
  UI["Sibling Multi-Ref Matrix & Inspector UI\n2 source crops + 2 derived plates + 1 target render\n+ dual role scores & lift vs no-ref"]

  M --> W1 --> W2 --> W3 --> W4 --> W5 --> UI
```

### 2. Schema Contracts (`src/schema/harvest-types.ts`)

Keep all single-reference Suite 12 interfaces untouched. Add composable multi-reference types alongside them:

* **`MultiRefArmId`:** `'no-ref' | 'raw-bbox-qwen' | 'cutout-qwen'`
* **`MultiRefBindingMode`:** `'same-subject' | 'cross-subject'`
* **`MultiRefSlotSpec`:**
  * `slotIndex`: `1 | 2` (1-based positional index matching `"image 1"` / `"image 2"` in prompts and `0`-based `images.image0` / `images.image1` in `ReferenceMultiLatent`).
  * `role`: `'character' | 'costume'`
  * `entityLabel`: string
  * `fixtureId`: string (enforced **disjoint** across slots in the same case)
  * `contentHash`: string (enforced **disjoint** across slots in the same case)
  * `bbox`: `[y_min, x_min, y_max, x_max]`
  * `wearerBBox?`: `[y_min, x_min, y_max, x_max]` (for costume wearer-face-bleed checks)
  * `paddingPct?`: number
  * `sourceSettingSummary`: string
  * `targetElementIndex`: number (same index on both slots for `same-subject`; two distinct indices for `cross-subject`)
  * `targetBBox`: `[y_min, x_min, y_max, x_max]`
* **`MultiRefManifestCase`:** `id`, `title`, `bindingMode`, `slots: readonly MultiRefSlotSpec[]`, `targetSettingSummary`, `targetPrompt` (base T2I JSON "input prompt"), `availableOnDisk?`.
* **`MultiRefSlotAudit`:** `slotIndex`, `role`, `entityLabel`, `fixtureId`, `mode?`, `sourceCacheKey`, `derivedCacheKey?`, `wearerCacheKey?`, `sourceCropUrl?`, `derivedRefUrl?`, `targetElementIndex`, `targetBBox`, `oklabChromaDrift?`, `oklabFullDeltaE?`.
* **`MultiRefAuditMetrics`:** `caseId`, `bindingMode`, `armId`, `workflowKind: 'ReferenceMultiLatent' | 'T2I'`, `referenceImageCount`, `slots: readonly MultiRefSlotAudit[]`, `renderFileName?`, `inputPromptJson`, `expandedPromptJson?`, all `d1-omni:2b` probe `noul` scores (prompt application + image fidelity + bleed + cross-subject anti-bleed + layout leakage), `bindingLiftVsNoRef?`, `phaseDurationsMs?`, `probeErrors?`, and `skippedReason?`.

### 3. Manifest & Fixture Hygiene (`evals-fixtures/manifests/harvest-phase4b-multi-reference-manifest.json`)

Add a dedicated manifest loaded by a new `GET /api/evals/multi-reference-manifest` route (or extended manifest helper) with strict validation at load time:
* Every case has exactly 2 slots (`slotIndex: 1` `character`, `slotIndex: 2` `costume`).
* Hard invariant check: `slot1.fixtureId !== slot2.fixtureId` and `slot1.contentHash !== slot2.contentHash` (preventing same-image pairing like `fx-harbor-01` `wyck-multi` + `utility-vest`).
* No overlapping material/lighting words between either slot's `sourceSettingSummary` and `targetSettingSummary` (avoiding the `"concrete"` `0.44` `no-ref` background-bleed floor seen on `rf-costume-utility-vest`).
* Include 4 initial cases (2 `same-subject`, 2 `cross-subject`), with at least one low-floor character (`rf-char-patricia-occluded` or `rf-char-tom-profile`) for measurable lift.

### 4. Dual-Slot Qwen4 Prompt Expansion (`src/server/reference-prompt-expander.ts`)

Add `expandMultiReferencePromptWithQwen(...)` alongside the existing single-ref expander:
* Accepts `inputPromptJson`, `bindingMode`, `references: readonly MultiRefPromptBinding[]` (`slotIndex`, `role`, `entityLabel`, `targetElementIndex`, `referenceMode: 'raw-bbox' | 'cutout'`, optional `backdropHex`, `sourceSettingSummary`), and `targetSettingSummary`.
* Uses one shared plate-source description helper keyed by `referenceMode` and `slotIndex` (`"image ${slotIndex}"`):
  * `'raw-bbox'`: *"raw cropped source photo; discard all original background and surrounding clutter."*
  * `'cutout'`: *"BiRefNet cutout on flat #808080 gray matte; discard the flat gray matte."*
* For **`same-subject`**: instructs Qwen4 to bind both `"image 1"` (character face/hair/identity) and `"image 2"` (costume cut/color/fabric; discard original wearer) onto the single target element `elements[targetIdx].desc` and update `high_level_description`.
* For **`cross-subject`**: instructs Qwen4 to bind `"image 1"` strictly to `elements[targetA].desc`, bind `"image 2"` strictly to `elements[targetB].desc`, and explicitly forbid transferring `image 2`'s costume onto `elements[targetA]` or `image 1`'s face onto `elements[targetB]`.
* Preserves strict sequential Ideogram 4.6 JSON key order (`high_level_description` -> `style_description` -> `compositional_deconstruction`) and compact serialization (`<= 6,200` chars / `2,048` tokens).
* Returns `patchedElements: readonly { targetElementId: string; targetElementIndex: number; boundSlots: readonly number[] }[]`.

### 5. Unified Single-Call `d1-omni:2b` Probe (`src/server/reference-multi-probe.ts`)

Per the locked Decision 1, implement `runMultiReferenceProbe(...)` calling `OllamaClient.callSystemOne()` **once per trial** with:
* **Images (`3` images in deterministic order):**
  1. `characterPlate` (preferred `rgba.png` / `rgb.png` for slot 1)
  2. `costumePlate` (preferred `rgba.png` / `rgb.png` for slot 2)
  3. `targetRender` (full rendered PNG)
* **State text:** Structured summary containing:
  * `binding_mode`: `'same-subject'` or `'cross-subject'`
  * `input_prompt_json`: base T2I JSON prompt (compact)
  * `output_prompt_json`: Qwen4-expanded JSON prompt (or base prompt for `no-ref`)
  * Expected target bboxes `[y_min, x_min, y_max, x_max]` for slot 1 and slot 2
* **Questions (single call, `noul` probabilities):**
  * *Prompt application (Suite 11 style):*
    * `prompt_bound_image1`: Did the output JSON prompt accurately bind `image 1` (character) to its target element description and bbox?
    * `prompt_bound_image2`: Did the output JSON prompt accurately bind `image 2` (costume) to its target element description and bbox?
    * `prompt_disambiguated_slots`: Did the output JSON prompt keep target setting, lighting, and slot separation intact (no cross-assignment)?
  * *Image fidelity & bleed (Suite 12 style, covering both references):*
    * `character_identity`: Does the intended target subject match the character in `image 1`?
    * `garment_fidelity`: Does the intended target subject wear the costume from `image 2`?
    * `wearer_face_bleed` (inverted `1 - noul`): Did the original wearer's face/identity from `image 2` leak onto the target subject?
    * `background_bleed` (inverted `1 - noul`): Did the background from `image 1` or `image 2` leak into the rendered scene?
    * `framing_bleed` (inverted `1 - noul`): Did the crop/framing from `image 1` or `image 2` dictate the output framing?
    * `layout_leakage` (inverted `1 - noul`): Did the pose/layout from `image 1` or `image 2` override the target JSON layout?
  * *Cross-subject negative binding (only scored when `bindingMode === 'cross-subject'`, inverted `1 - noul`):*
    * `costume_bleed_onto_char`: Did `image 2`'s costume mistakenly land on `image 1`'s target character?
    * `char_face_bleed_onto_costume_wearer`: Did `image 1`'s face mistakenly copy onto the second character wearing `image 2`'s costume?
* **Smoke-test observability:** Log per-call duration, prompt token count, image count (`3`), and raw error message if `/v1/systemone` rejects or truncates the 3-image + dual-JSON payload. Never silently swallow probe errors.
* **Deterministic CPU metrics:** Still compute per-slot alpha-masked OKLab chroma drift (`computeMaskedOkLabDrift`) in Node against each slot's `targetBBox`.

### 6. Declarative Scoring Weight Table (`src/state/reference-multi-fidelity-eval-suite.ts`)

Store all scoring weights in **one single constant table** keyed by `bindingMode` so `scoreMultiRefTrial()`, `targetAssertions`, and docs never drift:

| Check | `same-subject` weight | `cross-subject` weight | Polarity |
| --- | ---: | ---: | --- |
| `prompt_bound_image1` + `prompt_bound_image2` + `prompt_disambiguated_slots` | `15` (5 each) | `15` (5 each) | positive |
| `character_identity` | `25` | `15` | positive |
| `garment_fidelity` | `25` | `15` | positive |
| `costume_bleed_onto_char` | — | `15` | inverted (`1 - noul`) |
| `char_face_bleed_onto_costume_wearer` | — | `15` | inverted (`1 - noul`) |
| `wearer_face_bleed` | `10` | `10` | inverted (`1 - noul`) |
| `background_bleed` | `10` | `5` | inverted (`1 - noul`) |
| `framing_bleed` | `7.5` | `5` | inverted (`1 - noul`) |
| `layout_leakage` | `7.5` | `5` | inverted (`1 - noul`) |
| **Total** | **100** | **100** | — |

`bindingLiftVsNoRef` is emitted as `kind: 'info'` comparing composite score against the case's `no-ref` control on the same seed (never mutating composite score).

### 7. Server Orchestrator & Suite 12 Bug Fixes (`src/server/evals/eval-wave-executors.ts`, `eval-execution-port.ts`)

* Add optional `expandMultiReferencePrompt`, `probeMultiReferenceFidelity` to `EvalExecutionPort` and wire them directly to `expandMultiReferencePromptWithQwen` and `runMultiReferenceProbe` in `createLocalEvalExecutionPort` (zero HTTP loopback).
* Add `bundle.trackKind === 'reference-multi-fidelity'` 5-wave branch in `buildEvalWavePlan`:
  * **Wave 1 (`cpu`):** Derive `raw-bbox` source crops for both slots + optional costume `wearerBBox` crop once per unique `(fixtureId, bbox)`.
  * **Wave 2 (`comfy`):** Derive BiRefNet `cutout` plates once per unique `(fixtureId, bbox)`.
  * **Wave 3 (`ollama`):** Run `expandMultiReferencePrompt` **once per `(caseId, armId)`** and cache in `waveIntermediates` (reused across all `trialsN` seeds).
  * **Wave 4 (`comfy`):** Render `generate` (`no-ref`, 0 refs) or `remix` (`raw-bbox-qwen` / `cutout-qwen`, `[slot1Rgb, slot2Rgb]`).
  * **Wave 5 (`ollama`):** Run `probeMultiReferenceFidelity` (`3` images + input/output JSON prompts), score via `scoreMultiRefTrial`, and attach `bindingLiftVsNoRef`.
* **Suite 12 fixes in the same batch:**
  * Wave 5: derive/cache `wearerCacheKey` in Wave 1 when `mc.wearerBBox` exists and pass `wearerCacheKey` into `probeReferenceFidelity()`.
  * Wave 3: key Qwen expansion steps by `(caseId, armId)` instead of `trialId` so `n=3` runs expand each prompt once instead of three times.

### 8. Eval Workbench UI (`src/components/ideogram-evals-multi-ref-panel.ts`)

Add a sibling SSR-safe Lit template module (keeping `ideogram-evals-ref-panel.ts` untouched for Suite 12):
* **3-Column Comparison Matrix** (`no-ref`, `raw-bbox-qwen`, `cutout-qwen`) grouped by `bindingMode` (`same-subject` vs. `cross-subject`).
* Row header displays **both source crops** (`Slot 1: Character`, `Slot 2: Costume`), disjoint `fixtureId`s, target setting, and seed.
* Cells display **both derived plates** (on ref arms), target render with existing multi-box SVG overlay (`extractTargetRenderBBoxes` already handles multiple boxes), dual primary scores (`Char`, `Garment`), prompt-application score, cross-bleed badges (on `cross-subject`), and `Inspect` / `Retry` buttons wired to the existing durable queue and `evalQueueSupported` read-only guards.
* **Trial Inspector section:** Displays input JSON vs. expanded output JSON, per-slot OKLab chroma drift swatches, all `d1-omni:2b` probe `noul` bars (grouped into Prompt Application, Identity/Garment, and Bleed/Leakage), and any `probeErrors` transparently.

## Alternatives Considered

### 1. Extend Suite 12 (`reference-fidelity-v1`) in place
* **Why rejected:** Mutating Suite 12 breaks the pinned baseline (`evals-results/baselines/reference-fidelity-v1.baseline.json`, 168 trials in `run_my6lw2gp_fj03`), invalidates the flat 7-arm `REFERENCE_FIDELITY_ARMS` matrix, and forces brittle optional `secondary*` fields onto single-reference manifest, probe, audit, and UI interfaces. Creating `reference-multi-fidelity-v1` preserves backward compatibility and clean baseline diffs.

### 2. Include `edit-instruction` and `rerender-isolate-*` arms
* **Why rejected:** Rejected by author: in Suite 12 (`run_my6lw2gp_fj03`), `rerender-isolate-qwen` averaged `80.0` (worse than `no-ref`'s `80.1`) and hit `layoutLeak = 0.82` on `rf-costume-rain-jacket`, while `edit-instruction` passes were not selected for this pass. Including them doubles or triples GPU render time without answering whether dual-reference `raw-bbox` and BiRefNet `cutout` plates work productively.

### 3. Tune `rf-costume-utility-vest` before starting multi-reference testing
* **Why rejected:** Rejected by author after reviewing `run_my6lw2gp_fj03` sub-scores: on `rf-costume-utility-vest`, `no-ref` already hits `0.78` garment fidelity and `0.44` background bleed (with zero reference image attached) because both source (`"dim concrete room..."`) and target (`"...polished concrete floor..."`) share `"concrete"` vocabulary. Tuning the derivation pipeline around that fixture would overfit to noise rather than fixing a real dual-reference problem.

### 4. Run a 5-arm matrix (`no-ref`, `char-only`, `costume-only`, `raw-bbox-qwen`, `cutout-qwen`) in Pass 1
* **Why rejected:** Rejected by author: adding single-reference ablation arms to every case increases render time by `+67%` (12 → 20 renders at `n=1`, 36 → 60 renders at `n=3`). The Pass 1 smoke gate runs 3 arms (`no-ref`, `raw-bbox-qwen`, `cutout-qwen`), and single-reference ablations are run on demand only when a case fails or produces ambiguous scores.

### 5. Decomposed pairwise-only `d1-omni:2b` judge (without combined prompt + 3-image evaluation)
* **Why rejected:** Rejected by author for Pass 1: evaluating input JSON, both reference images, output JSON, and the output image in separate disconnected calls loses the coherent link between prompt binding and image application. The unified single-call `d1-omni:2b` probe keeps all evidence together, while logging call latency, token count, and any errors so 3-image capacity can be verified empirically during the `n=1` smoke run. If the 2B model shows poor separation margin or token truncation in smoke testing, the existing Wave 5 re-score boundary allows swapping to decomposed pairwise crops + color-coded box overlays against the same persisted render PNGs with zero extra ComfyUI compute.

### 6. Build new multi-reference UI / workflow plumbing in `/boards-pro` and `/canvas-pro` first
* **Why rejected:** Unnecessary—both surfaces already forward arbitrary `referenceImages` arrays into `ReferenceMultiLatent` (`remix` mode). The open question is prompt-binding quality and bleed severity across two plates, which this benchmark measures directly before changing studio UX.

## Detailed Implementation

Single ordered implementation list covering every file created or modified. Zero production code changes are made during drafting.

### Phase 1 — Schema, Suite Spec & Manifest (No GPU, Pure TypeScript)

1. **`src/schema/harvest-types.ts`** *(modify)*
   * Add `MultiRefArmId` (`'no-ref' | 'raw-bbox-qwen' | 'cutout-qwen'`), `MultiRefBindingMode` (`'same-subject' | 'cross-subject'`), `MultiRefSlotSpec`, `MultiRefManifestCase`, `MultiRefManifest`, `MultiRefSlotAudit`, `MultiRefProbeRequest`, `MultiRefProbeResult`, `MultiRefAuditMetrics`, `MultiRefPromptBinding`, `MultiRefPromptExpandRequest`, and `MultiRefPromptExpandResponse`.
   * Leave all existing single-reference Suite 12 interfaces untouched for pinned baseline compatibility.
2. **`src/state/eval-metrics.ts`** *(modify)*
   * Add `'reference-multi-fidelity'` to `EvalTrackKind` (or keep track filter aligned across store/UI).
   * Add optional `multiRefAudit?: MultiRefAuditMetrics` on `EvalTrialRecord`.
3. **`src/state/reference-multi-fidelity-eval-suite.ts`** *(create)*
   * Define `MULTI_REF_SUITE_ID = 'reference-multi-fidelity-v1'`, `MULTI_REF_ARMS` (`no-ref`, `raw-bbox-qwen`, `cutout-qwen`), and a **single declarative weight table** keyed by `MultiRefBindingMode` (`same-subject` | `cross-subject`) from which both `scoreMultiRefTrial()` and generated `targetAssertions` read.
   * Add `validateMultiRefManifest()` enforcing disjoint `fixtureId` / `contentHash` across slots in each case and flagging overlapping setting terms between source and target summaries.
   * Add `buildMultiRefCasesFromManifest()`, `buildMultiRefSuiteSpec()`, and `attachMultiRefLiftAcrossTrials()` (`bindingLiftVsNoRef` as `kind: 'info'`).
4. **`evals-fixtures/manifests/harvest-phase4b-multi-reference-manifest.json`** *(create)*
   * Author 4 initial cases (2 `same-subject`, 2 `cross-subject`) using disjoint `fixtureId` / `contentHash` pairs and non-overlapping source vs. target setting summaries. Include at least one low-floor character (`rf-char-patricia-occluded` or `rf-char-tom-profile`).
5. **`src/evals/eval-queue-types.ts`** *(modify)*
   * Add optional `multiRefCases?: readonly MultiRefManifestCase[]` on `EvalRunInputBundle`.

### Phase 2 — Dual-Slot Prompt Expander, Unified 3-Image Judge & Latent Suite 12 Fixes

6. **`src/server/reference-prompt-expander.ts`** *(modify)*
   * Extract a shared `describeReferencePlateSource(slotIndex, referenceMode)` helper used by both single-ref and multi-ref paths so plate wording lives in one place.
   * Add `expandMultiReferencePromptWithQwen(...)` handling both `same-subject` (binding `"image 1"` and `"image 2"` onto one element) and `cross-subject` (binding `"image 1"` strictly to `targetA`, `"image 2"` strictly to `targetB`, forbidding cross-assignment). Preserve strict sequential Ideogram 4.6 JSON key order and the `<= 6,200`-char / `2,048`-token cap.
7. **`src/server/reference-multi-probe.ts`** *(create)*
   * Implement `runMultiReferenceProbe(req, deps, signal)` calling `ollamaClient.callSystemOne()` **once per trial** with 3 images (`[charPlate, costumePlate, fullRender]`), state containing `binding_mode`, `input_prompt_json`, `output_prompt_json`, and expected target bboxes, plus the full set of prompt-application, fidelity, bleed, framing, layout-leakage, and cross-subject anti-bleed questions.
   * Compute per-slot alpha-masked OKLab chroma drift (`computeMaskedOkLabDrift`) in Node against each slot's `targetBBox`.
   * Record `durationMs`, prompt token estimate, `imageCount: 3`, and explicit `probeErrors` (never swallowing failures).
8. **`src/server/reference-fidelity-probe.ts`** *(modify — small bugfix)*
   * Include `wearerRes.error` in the returned `errors` / `note` string instead of silently dropping it when the wearer-bleed call fails.
9. **`src/server/evals/eval-execution-port.ts`** *(modify)*
   * Add optional `expandMultiReferencePrompt` and `probeMultiReferenceFidelity` methods on `EvalExecutionPort` and wire them directly to `expandMultiReferencePromptWithQwen` and `runMultiReferenceProbe` in `createLocalEvalExecutionPort` (zero HTTP loopback).
10. **`src/server/evals/eval-wave-executors.ts`** *(modify)*
    * **Suite 12 fixes (same batch):**
      * In Wave 1, derive and cache `wearerCacheKey` when `mc.wearerBBox` exists, and forward `wearerCacheKey` into `probeReferenceFidelity()` in Wave 5.
      * In Wave 3, key Qwen prompt expansion steps by `(caseId, armId)` instead of `trialId` so `n=3` runs expand each prompt once instead of three times.
    * **Suite 13 (`reference-multi-fidelity-v1`) 5-wave branch:**
      * Wave 1 (`cpu`): derive `raw-bbox` source crops for both slots + optional costume `wearerBBox` crop once per unique `(fixtureId, bbox)`.
      * Wave 2 (`comfy`): derive BiRefNet `cutout` plates once per unique `(fixtureId, bbox)`.
      * Wave 3 (`ollama`): run `expandMultiReferencePrompt` once per `(caseId, armId)` and store in `waveIntermediates`.
      * Wave 4 (`comfy`): render `generate` (`no-ref`, 0 refs) or `remix` (`raw-bbox-qwen` / `cutout-qwen`, `[slot1Rgb, slot2Rgb]`), saving PNG artifacts and writing `MultiRefAuditMetrics`.
      * Wave 5 (`ollama`): run `probeMultiReferenceFidelity`, score via `scoreMultiRefTrial`, and attach `bindingLiftVsNoRef` via `attachMultiRefLiftAcrossTrials`.

### Phase 3 — Server API Route, Store & Workbench UI

11. **`src/server/api-handler.ts`** *(modify)*
    * Add `GET /api/evals/multi-reference-manifest` (reads and validates `harvest-phase4b-multi-reference-manifest.json`, returns `cases` with `availableOnDisk` flags and validation warnings).
    * Add `POST /api/evals/multi-reference-probe` for single-trial Wave 5 re-scoring against persisted PNGs (gated by local runtime / CSRF checks like `reference-probe`).
12. **`src/state/ideogram-evals-store.ts`** *(modify)*
    * Track `multiRefManifestCases` signal, refresh from `GET /api/evals/multi-reference-manifest`, and populate `multiRefCases` inside `enqueueSelectedSuiteOnServer()` when `trackKind === 'reference-multi-fidelity'`.
13. **`src/components/ideogram-evals-multi-ref-panel.ts`** *(create)*
    * Sibling SSR-safe Lit template module (keeping `ideogram-evals-ref-panel.ts` untouched for Suite 12) following `en-reve` rules and no inline styles:
      * Preflight banner showing disjoint fixture count, BiRefNet readiness, retention/quarantine badges, and read-only preview guards (`evalQueueSupported`).
      * **3-Column Comparison Matrix** (`no-ref`, `raw-bbox-qwen`, `cutout-qwen`) grouped by `bindingMode` (`same-subject` vs. `cross-subject`), displaying 2 source crops in the row header, 2 derived plates per ref cell, target render with existing multi-box SVG overlay (`extractTargetRenderBBoxes`), dual scores (`Char` + `Garment` + `Prompt`), cross-bleed badges, and `Inspect` / `Retry` controls.
      * Trial Inspector section displaying input JSON vs. output JSON diff/preview, per-slot OKLab drift swatches, grouped `d1-omni:2b` `noul` score rows (Prompt Application, Fidelity, Bleed/Leakage), and any `probeErrors`.
14. **`src/components/ideogram-evals-app.ts`** *(modify)*
    * Add `Multi-Ref Fidelity` track filter option alongside `Reference Fidelity`, render the new preflight banner / matrix / inspector section when active, and thread `evalQueueSupported` and `activeRun.inputsState`.

### Phase 4 — Tests & Documentation

15. **`tests/unit/evals-server-job-orchestrator.test.ts`** *(modify)*
    * Add a unit test verifying `reference-multi-fidelity-v1` 5-wave execution order (`raw-bbox` -> `cutout` -> deduplicated Wave 3 Qwen expand -> `remix` 2-ref render -> unified 3-image probe -> `bindingLiftVsNoRef`).
    * Add a unit test verifying Suite 12 Wave 5 now forwards `wearerCacheKey` and Wave 3 deduplicates Qwen expansion across `trialsN > 1`.
16. **`tests/unit/reference-multi-fidelity.test.ts`** *(create)*
    * Test `validateMultiRefManifest()` (rejects same-`fixtureId` slot pairs, flags overlapping setting vocabulary).
    * Test declarative scoring weights (`same-subject` and `cross-subject` both sum to `100`, negative probes invert `1 - noul`).
    * Test `expandMultiReferencePromptWithQwen()` schema key ordering (`high_level_description` -> `style_description` -> `compositional_deconstruction`) and cross-subject disambiguation wording.
17. **`README.md` & `docs/BACKLOG.md`** *(modify)*
    * Document `reference-multi-fidelity-v1` routes, manifest invariants, and update backlog status once implemented.

### Verification Sequence
1. Run `npm run typecheck && npm run build`.
2. Run targeted unit tests (`evals-server-job-orchestrator.test.ts`, `reference-multi-fidelity.test.ts`, `harvest-phase4a-reference-fidelity.test.ts`).
3. Run `node .agents/skills/en-reve-app/scripts/audit-app-imports.mjs ./src`.
4. Run an `n=1` smoke pass (`4` cases × `3` arms = `12` renders, `~33–36 min`) locally to verify `d1-omni:2b` 3-image + dual-JSON token budget and separation margin before committing to `n=3`.
