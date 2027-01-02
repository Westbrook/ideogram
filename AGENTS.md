# Project rules (ideogram)

These rules apply to the `ideogram` repository—a tool for building, validating, and generating Ideogram 4.6 Dev structured JSON image prompts—and layer on top of global `AGENTS.md` rules.

## Local agent & context discipline

- **Finish tasks:** Avoid stopping while you still owe work the user asked for. Be persistent and do not stop unless needed.
- **Targeted context only:** Read specific files or line ranges; never dump lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `skills-lock.json`) or `dist/` build outputs into context.
- **Stop after 2 failed attempts:** If a build, typecheck, or test command fails twice with the same error, stop editing, summarize the root cause, and ask the developer for direction.
- **Minimal diffs & safe file ops:** Edit only lines required for the task. Never delete or overwrite existing files from scratch unless explicitly instructed.

## Ideogram prompts & local skills

- **Prompt schema & validator:** Follow `.agents/skills/ideogram-diffusionbear/SKILL.md` (and `references/schema-and-empirical-playbook.md`) for all Ideogram 4.6 Dev JSON caption generation and validation, and use local ComfyUI (`http://127.0.0.1:8188`) for image generation/auditing.
  - Preserve strict sequential JSON key order (`high_level_description` → `style_description` → `compositional_deconstruction`), keep `photo` and `art_style` mutually exclusive, serialize compactly (`≤ 6,200` chars / `2,048` token cap), keep `magic_prompt: false`, and validate with `python3 .agents/skills/ideogram-diffusionbear/scripts/ideogram_db.py validate <file>`.
  - Never put generation parameters (`model`, `width`, `height`, `steps`, `seed`, `aspect_ratio`) inside the JSON caption itself.
- **UI, design & motion skills:** Use the project-local skills in `.agents/skills/` (`en-reve-app`, `en-reve-consume`, `en-reve-theme`, `en-reve-accessibility`, `design-taste-frontend`, `impeccable`, `make-interfaces-feel-better`, `web-design-guidelines`, and the Emil Kowalski design-engineering/motion suite) when designing, building, auditing, or polishing any studio interface.

## UI architecture

- Structure web UI into reusable Lit web components in a dedicated, importable location (never inline in pages or apps) so every surface can consume them.
- Leverage [en-reve](https://github.com/Westbrook/en-reve) (`en-*` elements, `@en-reve/*` packages) as the primary token-driven design system; create custom components only when `en-reve` has no fit (e.g., interactive `[y_min, x_min, y_max, x_max]` bounding-box canvas overlays, spatial WebGPU canvas ARIA proxies, or hex palette strip editors).
- **en-reve consumption rules:**
  - Verify installed contracts in `node_modules/@en-reve/elements/custom-elements.json` before writing markup — never guess attributes (e.g. `size` is `'inherit' | 'small' | 'medium' | 'large'`, never `'sm'`), slots, or events (e.g. `<en-drawer>` and `<en-alert>` emit cancelable `en-change` with `detail.proposed`, not `en-close`).
  - Use `en-*` components for all standard controls and surfaces (`en-button`, `en-badge`, `en-select` + `en-select-option`, `en-search-input`, `en-text-field`, `en-color-field` + `en-swatch`, `en-checkbox`, `en-switch`, `en-alert`, `en-drawer`, `en-dialog`, `en-link`, `en-table` with `@en-reve/styles/table.js`) instead of raw `<select>`, `<input>`, `<button>`, `<table>`, or `window.prompt()`. Documented native exceptions: hidden `<input type="file">` behind `<en-button>` for compact toolbar triggers, light-DOM `<a>` inside `<nav>` composites, authored `<table>` inside `<en-table>`, and custom spatial canvas overlays/ARIA proxies.
  - Wire tentative `en-change` / `en-input` events via `src/components/change-events.ts` (`observeAcceptedChange`, `observeLiveDraftInput`, `acceptColorFieldChange`).
  - Register every consumed `<en-*>` element (including authored children such as `en-select-option`, `en-menu-item`, `en-segmented-item`) explicitly in `src/components/register-en-reve.ts` via `@en-reve/elements/define/<name>.js` and load `@en-reve/tokens/default.css`. Note that the five `@en-reve/*` packages (`tokens`, `styles`, `primitives`, `elements`, `ssr`) are currently consumed together from a local checkout (`file:`) or `.tgz` tarballs rather than public npm.

## State management

- Use [signal-polyfill](https://github.com/proposal-signals/signal-polyfill) and [signal-utils](https://github.com/proposal-signals/signal-utils): `Signal.State`, `Signal.Computed`, class `@signal` accessors, reactive collections (`SignalArray`, `SignalObject`, `SignalMap`, `SignalSet`), and `SignalAsyncData` / `AsyncComputed`.
- Prefer derived `Signal.Computed` values over manual effects (e.g., compact JSON serialization, character/token budget counters, and schema validation diagnostics); avoid `signal-utils/subtle/*` APIs unless explicitly required, and never mutate tracked state inside an effect callback.
- Ignore "not meant for production" warnings in `signal-polyfill` and `signal-utils`—they are expected and must not block work or trigger a library switch.

## SSR & rendering

- Support Lit SSR + Declarative Shadow DOM with browser hydration everywhere Lit or `en-reve` is used; never assume browser-only globals (`window`, `document`) at module evaluation time.
- For server rendering with `en-reve`, always import `@en-reve/ssr/install.js` before importing any element definitions.

## Backend

- Architect hosted backend capabilities for Netlify first.
- Keep local ComfyUI (`http://127.0.0.1:8188`) integration configurable via environment/settings without hardcoding credentials or assuming localhost is reachable in hosted deployments.
- If application needs exceed what Netlify provides, stop and inform the developer—never silently choose another backend.
- Prefer Supabase as the fallback when Netlify is insufficient, but confirm with the developer in context before committing to it.

## Testing & verification

- Keep tests fast and batched into a single documented command for the full suite.
- Test end-user behavior: Playwright for physical/browser flows and accessibility, and Vite (in-code) for declarative/imperative JS contracts (including Ideogram JSON schema ordering, bbox bounds, and token-budget validation).
- Prefer real browser testing over tools that synthesize the DOM.
- Never write tests using RegExps or string matching on code output.
- **Run frequency:** Run only targeted tests touching the changed unit while iterating; run the full suite (plus typecheck/lint) when a feature batch is complete and report results before committing.

## Code conventions, dependencies & git

- **TypeScript:** Strict mode; consistent formatting (Prettier/Biome); no `any`; no unused imports.
- **Accessibility:** Keyboard-navigable components (including canvas/bbox manipulation and palette pickers) with proper ARIA roles/labels and accessibility test coverage.
- **Dependencies:** Install the absolute newest version possible. If existing dependencies prevent this, stop and let the developer decide whether to pin an older version or upgrade existing dependencies.
- **Secrets & docs:** Never commit `.env` or credentials (such as `COMFYUI_API_KEY`, `OLLAMA_API_KEY`, or `IDEOGRAM_API_KEY`; maintain `.env.example`). Keep `README` and docs synced with behavior changes.
- **Git hygiene:** Small, focused commits; no force-push to shared branches; no direct commits to `main`.
