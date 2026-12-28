# Theme Scoping, Contracts, and Troubleshooting

Use `inspect-theme-hook.mjs` to inspect a customization hook's registry contract, reset policy, fallback chain, and CSS authoring source before editing tokens or styles.

- Designer handbook: [Guides](https://westbrook.github.io/en-reve/guides.html#designers) (`packages/tokens/README.md`, `packages/styles/README.md`)
- CSS authoring & customization checks: `tooling/css-authoring/README.md`, `tooling/customization/verify.mjs`

## Inspecting a Theme Hook

Run from `skills/en-reve-theme` (pass `--json` for structured output):

```sh
node ./scripts/inspect-theme-hook.mjs --en-canvas-background --css-file packages/styles/src/css/surface.css
node ./scripts/inspect-theme-hook.mjs --en-canvas-background --css-file packages/styles/src/css/surface.css --json
```

Expected human-readable output:

```text
Hook: --en-canvas-background
  family:       surfaces
  resetPolicy:  theme (full themes emit initial; partial themes preserve inherited value)
  fallback:     var(--en-color-canvas)
  cssSource:    packages/styles/src/css/surface.css:2 (authored; rebuild @en-reve/styles)
  registry:     packages/tokens/src/customization-data.ts
```

Expected `--json` output:

```json
{
  "cssName": "--en-canvas-background",
  "family": "surfaces",
  "reset": "theme",
  "fallbackTokens": ["color.canvas"],
  "cssFile": "packages/styles/src/css/surface.css",
  "authoredSource": true,
  "passed": true
}
```

## Full vs. Partial Scope Boundary Matrix

| Boundary / Token | Full theme (`emitThemeCSS` / `[data-en-theme]`) | Partial override (`emitThemePatchCSS` / scoped CSS) | Contract notes |
| --- | --- | --- | --- |
| `styleOverrideNames` pins | Reset to `initial` | Preserved unless explicitly patched | Prevents stale optional pins from leaking across independent child themes (`packages/tokens/src/customization-data.ts`). |
| `colorScheme` | `themes/*.css` & pairs own `color-scheme` (`colorScheme: true` optional for single themes) | Inherits surrounding scheme (`colorScheme: true` rejected) | Use `data-en-appearance="auto\|light\|dark"` on paired boundaries. |
| `--en-canvas-background` | Reset to `initial` | Preserved; falls back to `--en-color-canvas` | Authored in `packages/styles/src/css/surface.css` for `.en-canvas`. |
| `--en-overlay-transform-origin` | Reset to `initial` | Preserved; overrides `--_en-overlay-transform-origin` | Opt-in origin override for anchored popovers/tooltips (`packages/styles/src/overlays.ts`). |
| `color.selection-background`, `color.caret` | Resolved in full graph (`{color.selected}`, `{color.action}`) | Patched directly via `createThemePatchPlan` | Consumed in `foundations.ts` (`::selection`) and `caret-color`; raw descendant aliases will not recompute derived colors. |
| `'em'` dimension units (`font.*.tracking`) | Resolved in full graph (`-0.015em` medium, `-0.025em` large headings) | Patched only on `.tracking` roles (`['px','rem','em']`) | Optical heading tracking scales relative to heading font size (`packages/tokens/src/source.ts`, `css/typography.css`). |

## Troubleshooting Non-Zero Exits

- **Edited generated output instead of `packages/styles/src/css/` (`css-authoring` / `customization` failure)**: Styles listed in `packages/styles/css-authoring.json` (`surface.css`, `typography.css`, `recipes.css`) generate `packages/styles/src/generated/*` and `dist/`. Never hand-edit generated files; edit `packages/styles/src/css/` using `--token(--en-...)`, then run `npm run build -w @en-reve/tokens && npm run build -w @en-reve/styles`.
- **Missing `@cssprop` annotations (`missing-element-annotation` / `missing-cem-annotation` / `unclassified-reference` in `tooling/customization/verify.mjs`)**: Every non-semantic, non-mechanical hook in `packages/tokens/src/customization-data.ts` requires a matching JSDoc `@cssprop --en-<name>` on the owning element source and fresh CEM output. Add the annotation (or classify the hook in `customization-data.ts`), rebuild `@en-reve/tokens` and `@en-reve/styles`, run `npm run metadata`, and confirm `npm run check:customization` passes.
- **Unexpected fallback masking (`@property` registration)**: `default.css` and `properties.css` register properties deliberately; do not register optional `--en-*` overrides with concrete `initial-value` defaults, which masks fallback chains (`packages/tokens/README.md`).
- **Visible border seam between overlay surface and arrow tip**: `arrow` on `en-tooltip`, `en-popover`, and `en-hover-card` automatically paints a fill-only border-seam bridge inside `::part(arrow)` that inherits `fill` from the SVG. Customize via `--en-overlay-background` / `--en-overlay-border-color` / `--en-overlay-arrow-size` or on `::part(arrow)` (matching `stroke-width` to any custom `border-width` on `::part(surface)`). Keep custom `arrow-path` base endpoints at `(0, 0)` and `(16, 0)` in the `16×8` viewBox.

Verification sequence after CSS or token edits:

```sh
tooling/test-pipeline/with-toolchain.sh npm run check:customization
EN_EXECUTION_OUTPUT=/tmp/en-theme-run tooling/test-pipeline/with-toolchain.sh npm run test:theme
```
