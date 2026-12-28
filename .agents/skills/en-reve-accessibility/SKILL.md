---
name: en-reve-accessibility
description: Investigate and test En Reve accessibility, including semantic ownership, keyboard/focus behavior, labels, responsive preferences and assistive-technology evidence. Use for accessibility work; do not equate automated snapshots or axe results with manual conformance.
---

# Test En Reve accessibility

## Responsibility

Own: Semantic ownership, keyboard/focus, accessibility preferences and automated/manual evidence.

General state-machine and transport tests belong to `en-reve-test`; component implementation and theme fixes retain their own owners. Accessibility findings do not authorize changes to platform settings or acceptance scope.

Load another skill only when that separate responsibility is needed for the user's request. References provide contracts; they are not an instruction to execute another entire workflow.

Read `plans/accessibility.md`, `plans/accessibility-review.md`, the affected component's contract, and `plans/support-coverage.md`. The baseline is applicable WCAG 2.2 AA criteria plus complete-process review, not a claim that an isolated element is conformant.

## Audit static surface and semantic ownership

Run the static surface audit first to catch known template traps (such as `aria-hidden="true"` on `#label-text` inside `<label>`, which breaks `axe-core` screen-reader fallback when scrolled out of an `overflow-y: auto` container) and get the matching Playwright/axe invocation:

```sh
node ./scripts/audit-a11y-surface.mjs <en-tag> [--root <path>] [--json]
```

Identify the native element or host exposing role, name, state, and value. Inspect for duplicate interactive roles/tab stops, repeated labels, invalid table/list structure, and broken cross-shadow relationships. Interactive help belongs in the `description` slot, not inside a noninteractive label.

Exercise keyboard entry, arrow behavior, Home/End where documented, activation, Escape/cancellation, disabled behavior, exit, and focus return after closure, removal, and virtualization. Keep text editing and IME shortcuts native. Distinguish DOM `activeElement`, visible focus, `:focus-visible`, and trusted events; do not force Chrome focus rules onto Safari.

## Build layered evidence

1. Run the existing Playwright fixture via `tooling/test-pipeline/with-toolchain.sh` with a fresh `EN_EXECUTION_OUTPUT`.
2. Assert accessible roles, names, states, and order in default, expanded, error, selected, and scrolled states (including virtualized offscreen retained focus).
3. Run the pinned `axe-core` version at meaningful states (open menus, dialogs, validation errors, scrolled containers) using applicable WCAG 2.0/2.1/2.2 A/AA tags.
4. Use the maintained CDP fixture when native Chrome AX tree evidence matters (distinct from Playwright ARIA snapshots).
5. Verify narrow reflow/zoom, text expansion, RTL, reduced motion, forced colors, contrast, and target geometry where relevant.

For expected script output, `aria-hidden-in-label` details, Safari/VoiceOver caveats, and the automated-vs-manual reporting template, read [evidence and troubleshooting](./references/evidence-and-troubleshooting.md).

## Correct and document proportionately

Prefer a coherent native semantic structure over hiding focusable content, inserting redundant live announcements, or adding focus delays. Keep automated findings, manual observations, and untested coverage separate. Update owning docs and the support ledger without rewriting historical receipts.
