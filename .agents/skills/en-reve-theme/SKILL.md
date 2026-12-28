---
name: en-reve-theme
description: Customize En Reve themes, component groups, scoped appearance, CSS Parts and token relationships. Use for En Reve styling and theme authoring; avoid treating internal shadow markup or a raw accent variable as the theme API.
---

# Theme En Reve

## Responsibility

Own: Token relationships, appearance/scoping, group/component properties and candidate theme authoring.

Runtime behavior belongs to `en-reve-component`, application architecture to `en-reve-app`, and acceptance testing to the relevant test skill. A theme edit does not authorize adoption or baseline promotion.

Load another skill only when that separate responsibility is needed for the user's request. References provide contracts; they are not an instruction to execute another entire workflow.

Start from the installed `@en-reve/tokens` and `@en-reve/styles` versions and matching guides (`packages/tokens/README.md`, `packages/styles/README.md`, and [the designer handbook](https://westbrook.github.io/en-reve/guides.html#designers)).

## Inspect hooks and authoring boundaries first

Before editing a token, custom property, or CSS file, verify its registry status and whether it is managed by `packages/styles/css-authoring.json`:

```sh
node ./scripts/inspect-theme-hook.mjs [<token-or-css-prop>] [--css-file <path>] [--root <path>] [--json]
```

## Pick the appropriate boundary

| Need | Surface |
| --- | --- |
| Coordinated palette, derived states and typography | Pure token resolver (`resolveTheme`) and a full emitted theme |
| Shared input/control, canvas, or overlay treatment | Documented group `--en-*` roles (e.g. `--en-canvas-background`, `--en-overlay-transform-origin`) |
| One component family or instance | Optional documented component property, then CSS Part for layout/style |
| Rich authored label/body/attachment content | Application CSS on slotted nodes |
| Application-owned native recipe | Explicit reusable style family and its documented semantic contract |

- Full themes redeclare the token graph and reset registered optional component pins (`styleOverrideNames`, including `--en-canvas-background` and `--en-overlay-transform-origin`) to `initial`. Partial overrides (`createThemePatchPlan` / `emitThemePatchCSS`) preserve unspecified pins.
- Changing a raw palette variable on a descendant does not recompute derived contrast/hover tokens; compile coordinated changes through `resolveTheme`.
- Dimension tokens support `px`, `rem`, and `em` (used for optical heading tracking). Semantic `color.selection-background` and `color.caret` control text selection and input carets.
- Density and component `size` are separate: `size` defaults to `medium`, and `size="inherit"` explicitly opts into the nearest containing size scope.
- `default.css` installs document-level `@property` registrations; never register optional overrides with concrete initial values that mask fallback chains.

## Author, build, and validate

- Use Theme Review for candidate edits, managed presets (including dual-layer shadows and press-scale choices), undo, and export/reopen. Exported previews are not adopted source.
- For source changes, edit token sources (`packages/tokens/src/source.ts`) or authored CSS (`packages/styles/src/css/` for files listed in `packages/styles/css-authoring.json`), then rebuild (`npm run build -w @en-reve/tokens`, `npm run build -w @en-reve/styles`). Never hand-edit `packages/styles/src/generated/` or build output.
- Every newly registered `--en-*` override in `customization-data.ts` must have matching `@cssprop` JSDoc on consuming elements so `tooling/customization/verify.mjs` passes with `0` failures.
- For opt-in overlay pointers (`arrow` on `en-tooltip`, `en-popover`, `en-hover-card`), paint `fill`, `stroke`, and `stroke-width` on `::part(arrow)` (or prefer `--en-overlay-background`, `--en-overlay-border-color`, `--en-overlay-arrow-size`). Do not override `fill` only on `::part(arrow-shape)`, because the internal border-seam bridge inherits `fill` from `::part(arrow)`; match `stroke-width` whenever changing `border-width` on `::part(surface)`.
- Gate hover-only rules on `@media (hover: hover)`, prefer `:focus-visible` over `:focus`, preserve target floors, forced colors, reduced motion, and tabular numerals where applicable.

For expected script output, full-vs-partial scope details, and troubleshooting, read [scoping and troubleshooting](./references/scoping-and-troubleshooting.md).
