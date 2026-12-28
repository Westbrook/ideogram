---
name: en-reve-app
description: Build an application or complete workflow with En Reve, including state, routing, service adapters, themes and component composition. Use for application-level delivery, rather than adding a library component or building a static component specimen.
---

# Build an application with En Reve

## Responsibility

Own: Application-level state, routing, service boundaries, composition and responsive task flow.

Delegate individual component contracts to `en-reve-consume` and visual theme rules to `en-reve-theme`. Do not alter library internals or create a new component merely to deliver an app.

Load another skill only when that separate responsibility is needed for the user's request. References provide contracts; they are not an instruction to execute another entire workflow.

Preserve the user's product, framework and deployment choice. Inspect the existing application and installed packages before proposing a new architecture. In the library checkout, runnable workflow models live under `apps/docs/src/workflows/` (shared contract in `apps/docs/src/workflows/shared/README.md`).

## Model the task and service boundaries

- Separate local editing drafts, accepted application values, pending requests, and delivered results. Keep auth, routing, storage, upload/message transport, permissions, and offline policy in the application layer.
- Compose real landmarks, form/label relationships, links for destinations, and actions for same-page commands. Plan focus return on close, removal, route change, and async errors.
- Keep responsive layout single-source-of-truth: move a desktop sidebar into an accessible drawer without duplicating live controls or IDs.
- Centralize state and service adapters so async requests can be canceled or superseded: cancel synchronous `en-change` proposals before awaiting approval, guard completions by revision, write accepted properties silently, and dispose work on unmount. Do not clear drafts on dispatch before confirmation.
- For demos, use explicit deterministic adapters with visible simulation disclosure; never present demo behavior as production backend readiness.

## Plan delivery, theming, and import hygiene

- Keep selective `@en-reve/elements/define/<name>.js` and authored-child registrations explicit (or preserve the app's existing scoped/lazy registry profile).
- Keep SSR request state local, align initial server/client snapshots, and preserve pre-upgrade native edits.
- Apply full themes at the appearance boundary, partial scoped properties for local intent, and documented CSS Parts for layout. Account for portal inheritance, RTL, density, `size="inherit"`, reduced motion, and forced colors. Never fork component internals.

## Audit and qualify

Run the deterministic import and registration audit against the application source directory:

```sh
node ./scripts/audit-app-imports.mjs <target-path> [--allow-unregistered] [--json]
```

Verify it exits `0` with zero private deep imports (`/dist/`, `/src/`, `/internal/`), zero unregistered `<en-*>` tags, and explicit theme stylesheet setup (`@en-reve/tokens/default.css` or `emitThemeCSS`).

Qualify end-to-end journeys (complete, interrupt, reject, retry, stale result, navigate, reset) in the app's Playwright harness (`en-reve-test`, `en-reve-accessibility`). For expected script output, async transaction patterns, and troubleshooting, read [architecture and troubleshooting](./references/architecture-and-troubleshooting.md).
