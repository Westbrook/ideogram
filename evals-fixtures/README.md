# Harvest Evaluation Fixtures (`evals-fixtures/`)

This directory separates **Git-tracked benchmark metadata** from **local gitignored reference images** so copyrighted or third-party moodboard images are never committed into Git or Git LFS.

## Directory Layout

- `manifests/harvest-manifest.schema.json` (**tracked in Git**): Draft 2020-12 JSON Schema documenting all fields and scorer rules (suitable for editor validation or passing to an LLM when drafting ground-truth entries).
- `manifests/*.json` (**tracked in Git**): Fixture IDs, raw-byte `SHA-256` `contentHash` values, EXIF-normalized dimensions, `'obj'` / verbatim `'text'` ground-truth bounding boxes, expected palettes, 6-field world-building sidecar tags, and cross-image `entityClusters`.
- `images/*` (**gitignored locally**): Local PNG, JPEG, WebP, AVIF, GIF, or BMP images served through `GET /api/evals/harvest-fixtures/:fixtureId/file` (verified against `realpath`, leading magic bytes, and `SHA-256`).

## Registering Local Fixture Images

1. Place authorized fixture images inside `evals-fixtures/images/` matching the filenames in `manifests/harvest-phase1-manifest.json`.
2. Compute raw-byte `SHA-256` digests and copy them into each manifest entry's `contentHash` field (setting `isPlaceholderHash: false`):

```bash
shasum -a 256 evals-fixtures/images/*
```

Or stamp `contentHash`, `isPlaceholderHash: false`, EXIF-normalized dimensions, `expectedPalette`, and each box's `colorPalette` in one step using the exact Stage 0 pixel math (via headless Chromium):

```bash
npm run harvest:stamp -- fx-text-01
# or for every fixture whose image is present locally:
npm run harvest:stamp -- --all
# preview without writing, or cap global palette size (default 16):
npm run harvest:stamp -- fx-text-01 --max-colors 6 --dry-run
```

On a clean checkout where `evals-fixtures/images/` is empty, open `/evals`, switch to **Harvest Extraction**, and drag-and-drop local images directly onto the fixture readiness banner to bind them in the browser by matching `SHA-256`.

## Scoring-relevant manifest fields

- `exhaustive` (fixture, default `true`): set `false` when `groundTruthBoxes` are only the salient subset (the Widow's Bay fixtures label people only). Extra predicted boxes are then reported in the Inspector but not penalized; bbox scoring uses recall + IoU (a spam allowance still applies).
- `entities[]` (fixture): the single source for cross-image identity. Each entry has `entityId`, `kind` (`character`, `costume`, `location`, …), a name-free `visualDescriptor` (e.g. `bearded older man with a grey beard`), an optional `identityName` (the real name, kept out of every scored description), and `linkAcrossImages` (default `true`; set `false` for one-off items that should not be clustered). Clusters and the GT sidecar are derived from `entities[]`; the older `entityClusters[].visualDescriptor` still loads and is normalized into the same shape. The d1-omni presence probe sends `visualDescriptor` as the query, since a 2B model cannot recognize a character by name.
- `groundTruthBoxes[]`:
  - `entityId` ties a box to an entity.
  - `desc` is name-free and describes the *presentation* (clothing, pose, expression, gaze, action, relation to other items), not who it is.
  - `required` (default `true`): when `false`, a missed box is never penalized and is shown grey in the Inspector.
  - `mustMention` lists phrases a regeneration caption must carry for this box. The `caption-fidelity` check looks for each one in the matched predicted element (a missed box scores 0 for its phrases).
  - `colorPalette` is the per-box reference palette (Stage 0 output, ≤5 hex).
- `mustMentionStatus` (fixture): `draft` or `reviewed`. Drafts were written from existing GT text without viewing the image, so add expression, pose and scene details, then set `reviewed`. The Inspector shows a draft badge until then. `sceneMustMention` lists scene-level phrases (lighting, camera, mood).
- Palettes: `expectedPalette` and each box's `colorPalette` come from Stage 0 pixel measurement. The score compares them with *measured* palettes the runner injects into the model's caption (global and per-element crop). The VLM is told not to guess hex values; its own guess is only kept in run metadata as a diagnostic.
- Kind labels: a predicted element linked to the right images under the wrong `kind` counts as linked for pair F1 and is scored by `link-kind-accuracy`.

The d1-omni presence probe covers every `(cluster, image)` pair, so absent clusters (negatives) are measured; the score is balanced accuracy `(recall + specificity) / 2`.

## Phase 4A Reference Fidelity Manifest (`harvest-phase4a-reference-manifest.json`)

`manifests/harvest-phase4a-reference-manifest.json` uses `"manifestKind": "reference-fidelity-v1"` (intentionally omitting `manifestVersion: 1` + `fixtures[]`) so `HarvestFixturesStorage.loadAllEntries()` ignores it while `GET /api/evals/reference-manifest` loads it for `/evals`'s **Reference Fidelity** track.

All derived reference plates (`raw-bbox`, BiRefNet `cutout`, `rerender-edit`, `rerender-qwen4-ref`) are stored locally in **gitignored** `evals-fixtures/.derived-cache/` (capped at `512 MB` LRU) so copyrighted fixture pixels never enter Git or Git LFS (`evals-results/`).

### Offline Garment-Box Authoring Prompt Template

When adding or tightening `costume` cases in `harvest-phase4a-reference-manifest.json`, run the following prompt offline against the local fixture image:

```text
Inspect this image and identify ONLY the specified garment ("<entityLabel>").
Return a compact JSON object with integer [y_min, x_min, y_max, x_max] coordinates in 0..1000 space:
{
  "bbox": [y_min, x_min, y_max, x_max],
  "wearerBBox": [y_min, x_min, y_max, x_max],
  "notes": "tight garment-only bounds excluding face/head/hands vs. enclosing wearer bounds"
}
Rules:
- `bbox` must frame ONLY the garment (neck/collar edge down to hem/visible bottom), excluding the wearer's face, head, hair, and unrelated scenery.
- `wearerBBox` must enclose the full visible wearer including head/face so `wearer_face_bleed` can check whether identity leaked into target renders.
```
