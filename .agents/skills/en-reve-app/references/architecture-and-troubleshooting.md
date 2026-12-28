# Application Architecture and Troubleshooting

Use `audit-app-imports.mjs` to catch unsupported deep imports, missing explicit child registrations, and legacy event/SSR anti-patterns across an application's source tree.

- Workflow architecture & request lanes: `apps/docs/src/workflows/shared/README.md` ([Hosted workflows](https://westbrook.github.io/en-reve/workflows.html))
- Scoped registries & SSR hydration: `packages/elements/SCOPED-REGISTRIES.md`, `packages/ssr/README.md`

## Auditing Application Imports

Run from `skills/en-reve-app` against an application source directory (pass `--json` for structured output):

```sh
node ./scripts/audit-app-imports.mjs ./src
node ./scripts/audit-app-imports.mjs ./src --json
```

Expected human-readable output:

```text
Application import audit: ./src
  filesScanned: 14
  [PASS] publicExports       no private /src/ or /dist/internal/ deep imports
  [PASS] childRegistrations  explicit define/* imports cover authored children
  [PASS] legacyApis          no removed controlled or en-request-change usage
  [PASS] ssrIsolation        no module-level mutable Signals or implicit DOM shims
Audit passed with 0 errors.
```

Expected `--json` output:

```json
{
  "targetDir": "./src",
  "filesScanned": 14,
  "passed": true,
  "findings": [],
  "checks": {
    "publicExports": { "ok": true },
    "childRegistrations": { "ok": true },
    "legacyApis": { "ok": true },
    "ssrIsolation": { "ok": true }
  }
}
```

## Async Cancel and Supersede Transaction Pattern

When a control change triggers async validation or persistence, cancel synchronously **before** `await`, guard completion with a request/revision token, and write accepted state silently (`apps/docs/src/workflows/shared/README.md`, `apps/docs/src/change-consumption.ts`):

```ts
let activeRevision = 0;

async function handleSelectChange(event: CustomEvent<{ proposed: string }>) {
  const control = event.currentTarget as HTMLElement & { value: string };
  if (event.target !== control) return; // Ignore bubbling descendant events.
  event.preventDefault();               // Must run synchronously before awaiting.
  const revision = ++activeRevision;
  const candidate = event.detail.proposed;

  const result = await service.savePreference(candidate);
  if (revision !== activeRevision || !control.isConnected) return; // Stale/unmounted.
  if (result.ok) control.value = result.acceptedValue;             // Silent write.
}
```

Never reintroduce `controlled` or `en-request-change`, and abort/invalidate pending lanes on disconnect/dispose.

## Troubleshooting Non-Zero Exits

- **Deep-import failures on packed consumers (`ERR_PACKAGE_PATH_NOT_EXPORTED`)**: Importing `@en-reve/elements/src/...` or `@en-reve/elements/dist/internal/...` fails against packed tarballs. Replace with documented `exports` entries (`@en-reve/elements/define/<name>.js`, `@en-reve/elements/definitions/<name>.js`, `@en-reve/elements/<name>.js`, `@en-reve/primitives/state/*.js`, `@en-reve/styles/*.js`).
- **Missing `define/*` registration for authored children**: Parents register generated shadow children only; authored light-DOM children (`en-button` in `en-button-group`, `en-menu-item` in `en-menu`, `en-choice-option` in `en-checkbox-group`) remain unupgraded until explicitly registered via `@en-reve/elements/define/<child>.js` or `scope.register([...])`.
- **SSR/hydration & responsive drawer pitfalls**: Install `@en-reve/ssr/install.js` only in the server entry, keep request snapshots local (no mutable module-level Signals), and avoid overwriting live `.value` during pre-upgrade editing. For responsive sidebar-to-drawer navigation (`SidebarDrawerDemo` in `apps/docs/src/examples.ts`), keep one mounted `en-navigation` and toggle its `slot` (`desktop` vs. `mobile` inside `en-drawer`) rather than duplicating live controls/IDs, restoring focus across breakpoint transitions.
