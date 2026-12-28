# Consumption Recipes and Troubleshooting

Use installed package declarations (`@en-reve/elements/package.json`, `custom-elements.json`, `public-api.json`, `public-types.json`) as the source of truth for your installed version. Pair hosted documentation links with repo-relative paths when working offline.

- Developer handbook: [Guides](https://westbrook.github.io/en-reve/guides.html#developers) (`apps/docs/guides.html`)
- API reference & examples: [API reference](https://westbrook.github.io/en-reve/api-reference.html) (`packages/elements/public-api.json`), [API examples](https://westbrook.github.io/en-reve/api-examples.html) (`apps/docs/src/examples.ts`)
- Contract digests: [Contract index](https://westbrook.github.io/en-reve/guides/contract-index.json) (`apps/docs/scripts/prepare-guides.mjs`)

## Composition Recipes

Pattern sections below are authored in `apps/docs/src/component-patterns.ts`; section IDs match the hosted fragments. Register only the selected components and authored children.

| Elements | Recipe (hosted + repo-relative) |
| --- | --- |
| `en-button-group` | [Choices and authored options](https://westbrook.github.io/en-reve/component-patterns.html#choices), [Button group API example](https://westbrook.github.io/en-reve/api-examples/button-group.html) (`apps/docs/src/component-patterns.ts`, `packages/elements/src/button-group/README.md`) |
| `en-checkbox-group`, `en-choice-option`, `en-multiselect`, `en-tag`, `en-toggle-button`, `en-toggle-group` | [Choices and authored options](https://westbrook.github.io/en-reve/component-patterns.html#choices) (`apps/docs/src/component-patterns.ts#choices`) |
| `en-otp-field`, `en-range-slider` | [Field composition](https://westbrook.github.io/en-reve/component-patterns.html#fields) (`apps/docs/src/component-patterns.ts#fields`) |
| `en-context-menu`, `en-hover-card` | [Contextual surfaces](https://westbrook.github.io/en-reve/component-patterns.html#context) (`apps/docs/src/component-patterns.ts#context`) |
| `en-action-overflow`, `en-selection-collection` | [Selection with independent actions](https://westbrook.github.io/en-reve/component-patterns.html#collection) (`apps/docs/src/component-patterns.ts#collection`) |
| `en-menubar`, `en-sheet` | [Commands and destinations](https://westbrook.github.io/en-reve/component-patterns.html#navigation) (`apps/docs/src/component-patterns.ts#navigation`) |
| `en-chart` | [Feedback and measurement](https://westbrook.github.io/en-reve/component-patterns.html#feedback) (`apps/docs/src/component-patterns.ts#feedback`) |
| `en-query-builder` | [Structured query](https://westbrook.github.io/en-reve/component-patterns.html#workflows) (`apps/docs/src/component-patterns.ts#workflows`) |
| `en-questionnaire` | [Questionnaire](https://westbrook.github.io/en-reve/component-patterns.html#questionnaire) (`apps/docs/src/component-patterns.ts#questionnaire`) |
| `en-transcript` | [Conversation following](https://westbrook.github.io/en-reve/component-patterns.html#transcript) (`apps/docs/src/component-patterns.ts#transcript`) |
| `en-media-viewer` | [Media viewer](https://westbrook.github.io/en-reve/component-patterns.html#media) (`apps/docs/src/component-patterns.ts#media`) |
| `en-splitter` | [Split-view composition](https://westbrook.github.io/en-reve/api-examples/split-view.html) (`packages/elements/src/split-view/README.md`) |

> Note: `en-split-view` owns and registers its internal splitter; use standalone `en-splitter` only when the application owns pane sizing.

## Inspecting a Component Contract

Run from `skills/en-reve-consume` (pass `--json` for machine-readable output):

```sh
node ./scripts/inspect-component.mjs en-button-group
node ./scripts/inspect-component.mjs en-button-group --json
```

Expected human-readable output:

```text
en-button-group (EnButtonGroup)
  define:     @en-reve/elements/define/button-group.js
  definition: @en-reve/elements/definitions/button-group.js
  class:      @en-reve/elements/button-group.js
  props:      label (string), orientation ('horizontal'|'vertical'), joined (boolean), justified (boolean), size
  slots:      (default)
  parts:      base
  deps:       (none; register authored children such as en-button explicitly)
```

Expected `--json` output:

```json
{
  "tagName": "en-button-group",
  "className": "EnButtonGroup",
  "definitionImport": "@en-reve/elements/define/button-group.js",
  "classImport": "@en-reve/elements/button-group.js",
  "dependencies": [],
  "attributes": ["label", "orientation", "joined", "justified", "size"],
  "slots": [""],
  "parts": ["base"],
  "events": []
}
```

## Troubleshooting Non-Zero Exits

- **Unknown tag (`Unknown component tag: en-...`)**: Verify the exact `en-*` tag in installed `packages/elements/public-api.json` (`components[].tagName`) or `custom-elements.json`. Do not guess sibling names from another design system; native HTML recipes (`@en-reve/styles/recipes.css`) cover tables, headings, and prose without custom tags.
- **Stale installed manifest vs. hosted docs (`Manifest mismatch` / missing member)**: Hosted `https://westbrook.github.io/en-reve/` tracks `main` and may differ from your installed `@en-reve/elements` tarball. Compare installed `custom-elements.json` / `public-types.json` against [contract-index.json](https://westbrook.github.io/en-reve/guides/contract-index.json), trust the installed files, and report any missing API rather than assuming hosted latest behavior.
- **Missing `define/<name>.js` for authored children (unupgraded slotted tags)**: Generated shadow dependencies register with their parent, but authored light-DOM children do not. Import explicit entries (for example `@en-reve/elements/define/button.js`, `define/menu-item.js`, `define/choice-option.js`) alongside the parent `define/<parent>.js`, or include child definitions in `scope.register([...])`.
