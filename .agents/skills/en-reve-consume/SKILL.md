---
name: en-reve-consume
description: Integrate an existing En Reve component into an application through its installed public imports, properties, events and slots. Use for individual component consumption; application architecture, new library components and theme design have separate skills.
---

# Consume En Reve

## Responsibility

Own: Select and wire existing public component APIs inside an application.

Whole-application routing, service adapters and workflow state belong to `en-reve-app`. New library components belong to `en-reve-component`. Theme design belongs to `en-reve-theme`. Keep a one-control integration a one-control task.

Load another skill only when that separate responsibility is needed for the user's request. References provide contracts; they are not an instruction to execute another entire workflow.

## Inspect the installed contract first

Use the application's installed `@en-reve` versions and its existing framework, state ownership and delivery choices. Do not assume hosted latest documentation matches the installed package.

Run the deterministic contract lookup against the installed package or source checkout before writing integration code:

```sh
node ./scripts/inspect-component.mjs <en-tag> [--root <path>] [--json]
```

This resolves `public-api.json`, `custom-elements.json`, and `public-types.json` to emit exact `define/*`, class, and definition imports plus attributes, properties, events, slots, CSS Parts, and `--en-*` custom properties.

For multi-element composition recipes (including `en-button-group`, `en-toggle-group`, `en-splitter`, and overlays), expected script output, and troubleshooting, read [recipes and troubleshooting](./references/recipes-and-troubleshooting.md). For live hosted examples, see [the developer handbook](https://westbrook.github.io/en-reve/guides.html#developers), `/api-examples/`, and `/api-reference.html`.

## Choose the smallest supported composition

- Register explicit `@en-reve/elements/define/<name>.js` entries for a global registry. Class, definition, catalog and main-barrel imports register nothing. For an existing scoped/lazy application, keep its registry pathway (`packages/elements/SCOPED-REGISTRIES.md`).
- Generated children are definition dependencies; authored children (`en-menu-item`, `en-select-option`, `en-segmented-item`, editor extensions) require their own explicit registration.
- Load `@en-reve/tokens/default.css` through the application's stylesheet pipeline. Native import maps resolve JavaScript, not CSS URLs.
- Prefer authored slots for application-owned content; use data APIs for the documented collection contract with stable keys. Do not nest a second row, cell, slide or activity wrapper inside a renderer that already supplies one.
- Use supported public exports only. An importable private deep path (`/dist/`, `/src/`, `/internal/`) is not a supported API.

## Preserve ownership and native behavior

- Tentative semantic changes use synchronous cancelable `en-change`; programmatic authoritative writes are silent. Cancel before awaiting an async decision, guard stale completions by revision, and apply only the still-current result. Do not reintroduce the removed `controlled` / `en-request-change` protocol.
- `en-action`, draft events, load responses, and calendar notifications intentionally differ: verify payloads via `inspect-component.mjs` instead of guessing.
- Keep native editing drafts and composition intact; do not repeatedly overwrite a field's live value during typing. SSR hydration must adopt pre-upgrade edits rather than rerendering the form.
- Name the actual control with its documented label API (use a named `label` slot for multiline choice markup). Keep interactive help in the `description` slot, not inside a noninteractive label. External `for` references resolve in the same Document or ShadowRoot.

## Customize and verify

- Style delivered components through documented CSS Parts and `--en-*` properties, never private shadow classes. Style slotted content with ordinary application CSS.
- Exercise the requested behavior and its cancellation/recovery path in the application's test harness. Verify `inspect-component.mjs <en-tag>` exits `0` against the target checkout/install. Report actual package, browser, and fixture scope without equating DOM snapshots to manual AT acceptance.
