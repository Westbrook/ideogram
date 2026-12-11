# Ideogram 4.6 Dev Prompt & Generation Studio

A form-driven web server and studio interface for authoring, validating, and executing **Ideogram 4.6 Dev** structured JSON image prompts against local **DiffusionBear** HTTP APIs (`http://127.0.0.1:8001`), architected for seamless expansion across the full Ideogram API.

## Capabilities

- **Sequential Ideogram 4.6 Dev JSON Grammar Enforcement:** Compiles and validates strict sequential key ordering at every level (`high_level_description` → `style_description` → `compositional_deconstruction`), enforces mutual exclusion between the **Photograph** (`photo` → `medium`) and **Art & Design** (`medium` → `art_style`) branches, validates `[y_min, x_min, y_max, x_max]` (`0..1000`, vertical `y` first) bounding boxes and 6-digit `#RRGGBB` hex palettes, keeps `magic_prompt: false`, and keeps generation parameters strictly outside the JSON caption.
- **Form-First Transport (`multipart/form-data` & `application/x-www-form-urlencoded`):** Every UI input participates natively in an HTML `<form>` via `ElementInternals` and serializes through `src/form/ideogram-form-codec.ts`. The form transport already accommodates binary file controls (`reference_images`, `mask`, `style_reference_images`, `character_reference_images`), `instruction_caption` reference-editing workflows, and extended Ideogram API parameters (`operation`, `rendering_speed`, `style_type`, `num_images`, `negative_prompt`, `image_weight`).
- **Live Encoder Budget & Mandatory Introspection Package:** Reactive `Signal.Computed` derivations continuously report compact serialized character counts (`≤ 6,200` recommended ceiling) and estimated token counts (`2,048` hard encoder cap), while every completed generation returns the rendered image, downloadable `.png` and `.prompt.json` sidecars, generation metadata (`model`, `image_id`, `seed` with one-click **Lock Seed in Form**, dimensions, `steps`), and the complete pretty-printed JSON prompt.
- **Lit SSR + Declarative Shadow DOM + `en-reve`:** Built with reusable Lit web components (`<ideogram-studio-app>`, `<ideogram-prompt-form>`, `<ideogram-inspector-panel>`, `<ideogram-budget-meter>`), explicit `@en-reve/elements/define/*.js` registrations, `@en-reve/tokens/default.css`, `@en-reve/ssr` server rendering, and `@lit-labs/ssr-client` hydration.
- **Netlify-First Hosting & Local Standalone Execution:** Standard Web `Request` → `Response` handlers power Netlify Functions v2 (`netlify/functions/ssr.mts` and `netlify/functions/api.mts`), Vite local development (`npm run dev`), and the standalone Node HTTP server (`npm start`).

## Quick Start

1. Copy `.env.example` to `.env` if you need a non-default DiffusionBear URL, API key, or local sidecar output folder:

   ```bash
   cp .env.example .env
   ```

2. Install dependencies, build client and SSR bundles, and start the server:

   ```bash
   npm install
   npm run build
   npm start
   ```

   For interactive Vite development with live SSR and `/api/*` form handling:

   ```bash
   npm run dev
   ```

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `DIFFUSIONBEAR_BASE_URL` | `http://127.0.0.1:8001` | Base URL for the DiffusionBear HTTP API (configurable for tunnels or remote hosts). |
| `DIFFUSIONBEAR_API_KEY` | *(empty)* | Optional Bearer token (`dbk_...`) when DiffusionBear remote/API-key mode is enabled. |
| `DIFFUSIONBEAR_DEFAULT_MODEL` | `ideogram-4.6-dev-fp8` | Default model ID sent as `model` (leave blank to auto-detect an installed `ideogram-4.6` model). |
| `IDEOGRAM_OUTPUT_DIR` | *(empty)* | Optional writable local directory where `.png`, `.prompt.json`, and `.meta.json` sidecars are saved. |
| `PORT` | `4321` | Listening port for `npm start`. |

## HTTP & Form Endpoints

- `GET /` — Server-rendered HTML document with Declarative Shadow DOM and `@en-reve/tokens/default.css`.
- `GET /api/models` — Discovers installed models on the configured DiffusionBear endpoint.
- `POST /api/validate` — Validates a `multipart/form-data`, `application/x-www-form-urlencoded`, or JSON prompt submission against Ideogram 4.6 Dev's sequential JSON grammar and 2,048-token budget.
- `POST /api/generate` — Accepts a form-based generation request (`multipart/form-data` or `application/x-www-form-urlencoded`), validates the structured caption, submits the compact JSON caption to DiffusionBear (`POST /api/generate`), handles `HTTP 429` queue retries, and returns either an immediate `202 Accepted` job handle (`wait=false`) or the completed Mandatory Introspection Package (`wait=true`, default).
- `GET /api/jobs/:jobId` — Polls DiffusionBear job progress (`step`, `steps`, `etaSeconds`) and completion metadata (`imageId`, `seed`).
- `GET /api/images/:imageId/file` — Streams generated PNG bytes from DiffusionBear.

### Example CLI Form Submission

```bash
curl -X POST http://127.0.0.1:4321/api/generate \
  -H "Accept: application/json" \
  -F "operation=generate" \
  -F "model=ideogram-4.6-dev-fp8" \
  -F "width=1024" \
  -F "height=1024" \
  -F "steps=12" \
  -F "high_level_description=Three-quarter angle 35mm photograph of a stoneware pour-over carafe on an oak workbench." \
  -F "style_branch=photo" \
  -F "style_aesthetics=Tactile craft realism, subtle 35mm film grain" \
  -F "style_lighting=Directional morning window light from camera-left, no flat studio fill" \
  -F "style_photo=35mm color negative film, 50mm f/1.8 lens" \
  -F "style_medium=photograph" \
  -F "style_color_palette[0]=#1B1613" \
  -F "style_color_palette[1]=#D9C7B2" \
  -F "background=Quiet studio interior with limewashed wall and oak workbench, no cluttered text signs or stickers." \
  -F "elements[0].type=obj" \
  -F "elements[0].bbox=290,210,840,535" \
  -F "elements[0].desc=Wheel-thrown speckled stoneware carafe with satin sage-ash glaze collar."
```

## Refreshing `@en-reve/*` Tarballs

The five `@en-reve/*` packages (`tokens`, `styles`, `primitives`, `elements`, `ssr`) are consumed from local `.tgz` tarballs in `vendor/`. To rebuild them from a checkout of [Westbrook/en-reve](https://github.com/Westbrook/en-reve):

```bash
git clone https://github.com/Westbrook/en-reve.git /tmp/en-reve
cd /tmp/en-reve
npm install
npm run build -w @en-reve/tokens
npm run build -w @en-reve/styles
npm run build -w @en-reve/primitives
npm run build -w @en-reve/elements
npm run metadata:after-build
npm run build -w @en-reve/ssr
npm pack \
  --workspace @en-reve/tokens \
  --workspace @en-reve/styles \
  --workspace @en-reve/primitives \
  --workspace @en-reve/elements \
  --workspace @en-reve/ssr \
  --pack-destination /path/to/ideogram/vendor
```

## Verification & Testing

Run the full test suite (production bundle build, Vitest schema/FormData/SSR contract tests, and Playwright Chromium end-to-end & `axe-core` accessibility tests) with one command:

```bash
npm test
```

Additional checks:

```bash
npm run typecheck   # Strict TypeScript check (tsc --noEmit)
npm run lint        # Biome format and lint check
```
