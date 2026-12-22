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

On a clean checkout where `evals-fixtures/images/` is empty, open `/evals`, switch to **Harvest Extraction**, and drag-and-drop local images directly onto the fixture readiness banner to bind them in the browser by matching `SHA-256`.

## Scoring-relevant manifest fields

- `exhaustive` (fixture, default `true`): set `false` when `groundTruthBoxes` are only the salient subset (the Widow's Bay fixtures label people only). Extra predicted boxes are then reported in the Inspector but not penalized; bbox scoring uses recall + IoU (a spam allowance still applies).
- `entityClusters[].visualDescriptor` (optional): a name-free visual description (e.g. `bearded older man with a grey beard`). The d1-omni presence probe sends it as the query instead of `label`, since a 2B model cannot recognize a character by name. Falls back to `label`.

The d1-omni presence probe covers every `(cluster, image)` pair, so absent clusters (negatives) are measured; the score is balanced accuracy `(recall + specificity) / 2`.
