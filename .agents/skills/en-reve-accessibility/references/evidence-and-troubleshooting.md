# Accessibility Evidence and Troubleshooting

Use `audit-a11y-surface.mjs` to inspect an element's semantic owner, labeling hooks, axe-core coverage, and automated-vs-manual evidence boundaries.

- Accessibility contracts: `plans/accessibility.md`, `plans/accessibility-review.md`, `plans/support-coverage.md`
- Choice label contract: `packages/elements/src/checkbox/README.md` ([Checkbox API](https://westbrook.github.io/en-reve/api-reference.html?component=en-checkbox))

## Auditing an Accessibility Surface

Run from `skills/en-reve-accessibility` (pass `--json` for structured output):

```sh
node ./scripts/audit-a11y-surface.mjs en-checkbox
node ./scripts/audit-a11y-surface.mjs en-checkbox --json
```

Expected human-readable output:

```text
Accessibility surface audit: en-checkbox
  semanticOwner: native <input type="checkbox"> (ShadowRoot referenceTarget: control)
  namingSurface: aria-labelledby="label-text" -> <span id="label-text" part="label-text">
  description:   aria-describedby="description error"
  axeRuleCheck:  [PASS] no aria-hidden="true" inside wrapping <label>
  specs:         packages/elements/src/checkbox/choice.spec.ts
  evidenceGap:   manual VoiceOver/NVDA/TalkBack and physical IME/touch review pending
```

Expected `--json` output:

```json
{
  "tagName": "en-checkbox",
  "passed": true,
  "semanticOwner": "input[type=checkbox]",
  "referenceTarget": "control",
  "checks": {
    "ariaHiddenInLabel": { "ok": true },
    "labelPart": { "ok": true, "part": "label-text", "labelledBy": "label-text" },
    "descriptionSlot": { "ok": true, "part": "description" }
  },
  "manualAcceptance": "pending"
}
```

## Understanding `aria-hidden-in-label`

Choice controls (`en-checkbox`, `en-switch`, `en-radio`) render a wrapping `<label>` containing the native `#control` and `<span class="en-label" id="label-text" part="label-text">`:

- **Why `aria-hidden="true"` inside `<label>` fails**: When a choice control is scrolled outside an `overflow-y: auto` container or inspected in fallback name computation, `aria-hidden="true"` on the label text strips `axe-core` and screen-reader accessible-name fallback while leaving the control unlabelled.
- **Supported nonvisual naming pattern**: Keep `#label-text` without `aria-hidden="true"` and bind `#control` with `aria-labelledby="label-text"` (managed by `FieldLabels` in `packages/elements/src/checkbox/choice-base.ts`). Consumers needing a compact icon/table cell omit the visible text via `::part(label-text) { display: none; }` — `aria-labelledby` still computes the full accessible name from the hidden part without creating an extra reading-order node (`packages/elements/src/checkbox/choice.spec.ts`).
- **Scope rule**: Only hide plain, noninteractive labels where surrounding context (such as a table row header) identifies the control; never hide labels containing interactive links.

## Automated vs. Manual AT Evidence Template

Report automated checks and manual AT status separately; never treat Playwright ARIA snapshots or empty `@axe-core/playwright` violations as manual conformance:

```markdown
- **Automated (`<command>`)**:
  - Engines & version: Playwright <version> (Chromium <v>, Firefox <v>, WebKit <v>)
  - States audited: default, invalid/error, expanded/open, scrolled/offscreen, forced-colors
  - Axe tags: WCAG 2.0/2.1/2.2 A/AA (`@axe-core/playwright` <v>); best-practice findings listed separately
  - CDP native AX tree (Chromium-only): <pass/fail/not-run>
- **Manual AT & Platform**:
  - Safari + VoiceOver (macOS / iOS): <not-run | version + observed speech/focus>
  - NVDA / JAWS / TalkBack: <not-run | browser + AT + version + outcome>
```

### Safari and VoiceOver Caveats

- Playwright WebKit is **not** retail Safari certification (`plans/accessibility.md`).
- Safari applies different Tab / visible-focus defaults than Chrome; preserve platform behavior rather than forcing Chrome rules or mutating OS preferences.
- `webkit-fixed-host-rem` remains an open WebKit 26.6 finding (root `font-size` changes can leave `rem` text stale inside fixed-font shadow hosts; distinct from browser zoom).
- Newly hydrated modal islands can leave the VoiceOver cursor outside immediately after upgrade even when DOM focus moves; see `probes/scoped-hydration/production/settle-before-focus.mjs` (`packages/ssr/README.md`).
