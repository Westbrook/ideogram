---
name: ideogram-diffusionbear
description: >-
  Expand short natural-language prompts into validated Ideogram 4.6 Dev structured
  JSON captions, generate and iterate on images locally via the DiffusionBear HTTP
  API (http://127.0.0.1:8001), audit output adherence with bounding-box overlays
  and palette checks, and always return the full JSON prompt for user introspection.
  Use whenever generating, refining, or reviewing images with Ideogram 4 / 4.6 Dev
  or DiffusionBear, or when asked to expand a prompt into an Ideogram JSON caption.
---

# Ideogram 4.6 Dev JSON Prompt Expansion & DiffusionBear Workflow

Turn a short prompt (e.g., *"Two friends having beer at the bar of an old fashioned dive bar."*) into a spatially coherent, schema-valid Ideogram 4.6 Dev JSON caption, generate the image via DiffusionBear, verify the result visually, and return **both the image and the exact JSON prompt** so the user can introspect and iterate alongside you.

For deep schema details, image-editing (`instruction_caption`) notes, and empirical failure-mode case studies, read [references/schema-and-empirical-playbook.md](./references/schema-and-empirical-playbook.md).

---

## Hard Rules

1. **Always return the full JSON prompt to the user.** Every generation response MUST include the complete, pretty-printed JSON caption actually sent to the model (plus a saved `<image>.prompt.json` sidecar file), alongside the saved image link, `model`, `image_id`, `seed`, dimensions, `steps`, and serialized character/estimated token counts. Never hide the expanded JSON behind a summary.
2. **Preserve exact key ordering at every level.** Ideogram 4.6 Dev was trained on a sequential JSON grammar; out-of-order keys or invalid JSON cause silent fallback to plain-text parsing:
   - **Top-level:** `high_level_description` → `style_description` → `compositional_deconstruction`
   - **`style_description` (Photo branch — omit `art_style`):** `aesthetics` → `lighting` → `photo` → `medium` → `color_palette`
   - **`style_description` (Art/Design branch — omit `photo`):** `aesthetics` → `lighting` → `medium` → `art_style` → `color_palette`
   - **`compositional_deconstruction`:** `background` → `elements`
   - **`elements` (`obj`):** `type` → `bbox` *(optional)* → `desc` → `color_palette` *(optional)* — never include `text`
   - **`elements` (`text`):** `type` → `bbox` *(optional)* → `text` → `desc` → `color_palette` *(optional)*
3. **Serialize compactly for the API & respect the 2,048-token hard cap.** While guides cite a 10,000-character ceiling, the local text encoder enforces `max_length=2048` tokens (JSON punctuation, `bbox` integers, and `#RRGGBB` codes average ~3.3–3.5 chars/token; an 8.3k-char prompt exceeds 2,048 tokens and errors). Serialize the `"prompt"` string with `json.dumps(obj, ensure_ascii=False, separators=(",", ":"))` (no Markdown code fences), keep compact length **≤ 6,200 characters** (~1,800 tokens), and place the most important hero elements first.
4. **Keep `magic_prompt` off (`false`).** Hand-crafted JSON captions require `magic_prompt: false` (DiffusionBear's default). Enabling Magic Prompt invokes a VLM rewriter that mutates explicit `bbox` layouts and `#RRGGBB` palettes.
5. **Keep generation settings out of the JSON prompt.** `model`, `width`, `height`, `steps`, and `seed` go only in the `/api/generate` request body—never inside the JSON caption (do not add `"aspect_ratio"` inside the JSON). Send `"model"`, never `"base_model"`.
6. **Lock 3D camera geometry before writing `bbox` coordinates.** Remember `bbox` order is **`[y_min, x_min, y_max, x_max]`** (vertical `y` first, `0..1000`, `[0, 0]` top-left). Never place a subject's `bbox` astride a dividing plane's centerline or vanishing point.
7. **Single-ownership rule for countable props.** Never describe a countable prop (e.g., a beer glass, phone, sword) as held inside a person's `desc` *and* also list it as a separate `obj` element—doing both spawns ghost duplicates. Give each hero prop its own `obj` element and describe the person's hands/posture relative to the surface without re-claiming the prop.

---

## Expansion Procedure (Short Prompt → Validated JSON)

Run these steps in order when expanding a short user prompt:

### 1. Commit to One Physical 3D Camera Viewpoint
Before writing descriptions or boxes, resolve the physical layout:
- **Avoid contradictory frontal planes:** If a counter, desk, or barrier separates Zone A (customers) from Zone B (back-bar shelves/taps), a straight-on frontal camera cannot place the counter in the foreground *and* Zone B behind the subjects without seating the subjects *inside* Zone B's service aisle. Use an **oblique three-quarter angle** along the dividing plane instead.
- **Check vanishing lines against subject boxes:** Trace where the edges of tables, counters, roads, or hallways run in `[y, x]` canvas coordinates. Keep every person's torso `bbox` cleanly on their valid side of the dividing edge—never centered over a counter's vanishing point (which plants their torso *inside* or at the short end of the counter).

### 2. Build `high_level_description` (1–2 Sentences)
State: **(a)** camera framing/angle, **(b)** setting & atmosphere, **(c)** primary subjects & exact counts of key props, and **(d)** core action/emotion.

### 3. Build `style_description`
Choose **either** the **Photo** branch or the **Art/Design** branch (never both):

| Sub-field | Guidance |
|---|---|
| `aesthetics` | Mood, era, finish, polish vs. lived-in grit, film/paper texture. |
| `lighting` | Name actual light sources, direction, shadow depth, and contrast. **Crucial:** Models default to bright, even commercial fill light; for moody/dim scenes explicitly add `"low-key lighting, deep shadows, high contrast, no bright studio fill light"`. |
| `photo` *(Photo only)* | Film stock/sensor, focal length & aperture (`"35mm tungsten film, 50mm f/1.4"`), focus plane, bokeh quality, framing. |
| `medium` | Specific medium: `"photograph"`, `"35mm film still"`, `"polaroid"` (Photo) or `"vector illustration"`, `"graphic design poster"`, `"oil painting"`, `"risograph print"`, `"3D hard-surface render"` (Art—avoid vague `"digital art"`). |
| `art_style` *(Art only)* | Movement, brushwork, line weight, shading technique (e.g., `"Bauhaus modernist poster, flat geometric shapes, crisp edges"`). |
| `color_palette` | Up to **16** uppercase 6-digit hex codes (`#RRGGBB`, never `#RGB`). Always include **shadow-floor hexes** (e.g. `#0E0907`, `#1C110C`), **midtones**, **highlight/light-source hexes** (e.g. `#FDE09E`), and **key wardrobe/accent hexes** to anchor global exposure and tone. |

### 4. Deconstruct `compositional_deconstruction`

1. **`background` (Required):**
   - Describe the overall space, architectural layout, dividing planes, and ambient background.
   - Keep base spanning surfaces (*walls, wainscoting, floors, ground, sky*) inside `background`—**do not** give wall panels or floors their own `bbox`, as adjacent subject/furniture boxes easily bleed color and material into them.
   - **Artifact hygiene:** If the scene has background walls, explicitly add `"no cluttered text signs or stickers"` (prevents garbled AI micro-text) and prefer architectural/landscape wall prints over tiny crowd portraits (prevents distorted micro-faces).

2. **`elements` (Required array — most important hero elements FIRST):**
   - **Granularity sweet spot (5–18 elements):**
     - Split countable foreground subjects and hero props into **individual `obj` boxes** (e.g., `Left friend`, `Right friend`, `Left pint glass`, `Right pint glass`, `Primary pendant lamp`) rather than lumping pairs into one box. Individual boxes lock exact counts, eliminate repetitive "infinity-mirror" stacks (like endlessly repeating ceiling lamps), and prevent edge props from getting cropped by the frame border.
     - Scale foreground prop `bbox` dimensions realistically relative to human subjects (oversized boxes produce comically large glasses/props).
   - **Depth-of-Field (`bokeh`) vs. `bbox` trade-off:**
     - Assigning a `bbox` to a background object biases Ideogram 4.6 Dev toward rendering that box *sharply*, overriding global `f/1.4 shallow depth of field`.
     - Leave purely atmospheric background clutter unboxed in `background` so it blurs naturally. If you *must* box a background element for placement (such as a `"COLD BEER"` neon sign or tap tower), explicitly state `"softly blurred in shallow f/1.4 bokeh"` inside **that element's own `desc`**.
   - **Material & structural specificity:**
     - Replace generic nouns that drift (`"flannel shirt"` → smooth cotton; `"denim jacket"` → thin button-up; `"cold glass"` → dry glass) with tactile structural cues (`"faded olive-green plaid brushed flannel"`, `"structured navy denim trucker jacket with metal buttons and chest flap pockets"`, `"visibly beaded with glistening condensation droplets and cold mist"`).
   - **Typography (`"type": "text"`):**
     - Put exact verbatim characters in `"text"`, reserve generous non-overlapping `bbox` padding, and specify font family/style, weight, casing, material (e.g., neon glass tubing, embossed gold foil, matte ink), alignment, and color in `"desc"`.
   - **Per-element `color_palette`:**
     - 2–5 `#RRGGBB` hex codes per element (prefer 2–3 on scenes with 12+ elements to conserve tokens).

---

## Validation, Generation & Audit Workflow (DiffusionBear)

Use the zero-dependency helper [scripts/ideogram_db.py](./scripts/ideogram_db.py) (uses only Python stdlib + macOS `sips` for audits) or direct HTTP/JSON calls against `http://127.0.0.1:8001`.

### Step 1: Write & Validate the Prompt JSON
Save your pretty-printed JSON caption to `<output_stem>.prompt.json` and validate schema, key order, hex format, `bbox` bounds, and token budget:

```bash
python3 .agents/skills/ideogram-diffusionbear/scripts/ideogram_db.py validate /path/to/scene.prompt.json
```

### Step 2: Generate via DiffusionBear (`http://127.0.0.1:8001`)
Either run the helper's `generate` subcommand or execute the 4-step HTTP sequence directly:

```bash
python3 .agents/skills/ideogram-diffusionbear/scripts/ideogram_db.py generate \
  --prompt-file /path/to/scene.prompt.json \
  --out /path/to/scene.png \
  --width 1024 --height 1024 --steps 12
```

*(Note: Localhost network calls require running outside the terminal sandbox if `127.0.0.1:8001` is blocked inside the sandbox; keep validation and image-audit steps sandboxed.)*

**Direct HTTP API contract (when calling manually):**
1. `GET /api/models` → pick the installed Ideogram 4.6 Dev model (`"id": "ideogram-4.6-dev-fp8"`, `"label": "Ideogram 4.6 Dev Q4 8.7B"`, `"installed": true`). Ideogram 4.6 Dev natively runs in **`12` steps** (`default_width: 1024`, `default_height: 1024`).
2. `POST /api/generate` with JSON body `{"model": "ideogram-4.6-dev-fp8", "prompt": "<compact-json-string>", "width": 1024, "height": 1024, "steps": 12}` (add `"seed": <int>` only when locking seed across layout edits). Unknown fields are rejected. Only one job runs at a time—on `HTTP 429`, wait 2–5s and retry. If remote/API key mode is enabled, pass `Authorization: Bearer dbk_...`.
3. Poll `GET /api/jobs/{job_id}` every `2s` until `status` is `done`, `error`, or `cancelled`. Extract `last_result.id` and `last_result.seed`. (If `status == "error"` reports `exceeds max_length=2048`, tighten element descriptions/palettes and re-validate.)
4. `GET /api/images/{id}/file` → save the PNG bytes.

### Step 3: Visual Inspection & Diagnostic Audit
Always inspect the saved image with `read_file`. When reviewing quality, debugging layout drift, or iterating, run the audit subcommand to produce `bbox` overlay PNGs plus luminance and per-box color-palette coverage metrics:

```bash
python3 .agents/skills/ideogram-diffusionbear/scripts/ideogram_db.py audit \
  --image /path/to/scene.png \
  --prompt-file /path/to/scene.prompt.json \
  --out-dir /path/to/audit_dir
```

Check specifically for:
- Subject positioning relative to counters/tables/vanishing lines (no straddling centerlines or missing leg room)
- Exact object counts (no ghost extra glasses/lamps/limbs)
- Scale realism of foreground props vs. hands/faces
- Requested depth of field and shadow floor (`mean luminance < 85/255` for low-key scenes)

### Step 4: Return the Mandatory Introspection Package
In your response to the user, **always** present:
1. **Clickable links** to the generated image and the saved `.prompt.json` file.
2. **Generation metadata:** `model`, `image_id`, `seed`, `width × height`, `steps`, element count, and compact character / estimated token count.
3. **Key design choices** (camera angle chosen, `photo` vs `art_style` branch, and how dividing planes / bboxes were arranged—or what changed vs. the prior iteration).
4. **The complete, pretty-printed JSON prompt** inside a `json` code block so the user can directly read, critique, and co-edit every field.
