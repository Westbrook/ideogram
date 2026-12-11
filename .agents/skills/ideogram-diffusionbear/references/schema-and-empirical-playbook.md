# Ideogram 4.6 Dev Schema Reference & Empirical Playbook

Deep reference for the `ideogram-diffusionbear` skill: complete Text-to-Image and Image-Editing JSON schemas, DiffusionBear HTTP contract details, empirical failure modes discovered across multi-pass testing, and a full worked expansion example.

---

## 1. Complete Text-to-Image JSON Schema

Ideogram 4.6 Dev was trained on structured JSON captions with **strict key ordering**. Invalid JSON syntax, missing required fields (`high_level_description`, `compositional_deconstruction.background`, `compositional_deconstruction.elements`), or scrambled key ordering causes the parser to fall back silently to treating the entire string as unstructured plain text.

### Branch A: Photographic Schema (`photo` — omit `art_style`)

```json
{
  "high_level_description": "1-2 sentences summarizing camera angle, setting, subjects, exact hero prop counts, and action.",
  "style_description": {
    "aesthetics": "Mood, era, finish, film grain, lived-in vs. editorial polish.",
    "lighting": "Light sources, direction, contrast ratio, shadow depth (explicitly forbid unwanted studio fill).",
    "photo": "Film stock/sensor, focal length, aperture (e.g. '50mm f/1.4'), focus plane, bokeh quality, framing.",
    "medium": "photograph",
    "color_palette": [
      "#0E0907",
      "#1C110C",
      "#5A321C",
      "#C87B2E",
      "#FDE09E"
    ]
  },
  "compositional_deconstruction": {
    "background": "Base environment, walls, floors, sky, dividing planes, and ambient bokeh details.",
    "elements": [
      {
        "type": "obj",
        "bbox": [185, 25, 945, 415],
        "desc": "Primary subject with tactile material, posture, and lighting cues.",
        "color_palette": ["#2F3A2B", "#685B4D", "#1C110C"]
      },
      {
        "type": "text",
        "bbox": [65, 640, 205, 950],
        "text": "EXACT VERBATIM COPY",
        "desc": "Typography style, weight, casing, physical material (neon, print, foil), alignment, color, glow.",
        "color_palette": ["#D62E22", "#7A1612"]
      }
    ]
  }
}
```

### Branch B: Non-Photographic / Art & Design Schema (`art_style` — omit `photo`)

Notice that in the non-photo branch, `medium` comes **before** `art_style`:

```json
{
  "high_level_description": "A modernist jazz concert poster featuring bold geometric forms and crisp display typography.",
  "style_description": {
    "aesthetics": "Clean Swiss grid, confident negative space, tactile matte cotton cardstock",
    "lighting": "Flat print-ink lighting with no 3D drop shadows",
    "medium": "risograph print poster",
    "art_style": "Mid-century Bauhaus geometric abstraction, crisp screen-printed ink registration, subtle paper grain",
    "color_palette": [
      "#0F172A",
      "#1E293B",
      "#E8C97A",
      "#D93829",
      "#F8F5EE"
    ]
  },
  "compositional_deconstruction": {
    "background": "Warm off-white textured matte cardstock filling the frame with clean equal margins.",
    "elements": [
      {
        "type": "obj",
        "bbox": [160, 140, 660, 860],
        "desc": "Overlapping crimson and ochre geometric arcs forming an abstract brass horn silhouette.",
        "color_palette": ["#D93829", "#E8C97A", "#0F172A"]
      },
      {
        "type": "text",
        "bbox": [710, 140, 860, 860],
        "text": "MIDNIGHT BLUE",
        "desc": "Centered heavy uppercase geometric sans-serif display type printed in deep navy ink.",
        "color_palette": ["#0F172A"]
      }
    ]
  }
}
```

### Field-by-Field Constraints Checklist

| Field | Required? | Rules & Constraints |
|---|---|---|
| `high_level_description` | **Required** | 1st top-level key. 1–2 sentences setting global narrative, perspective, and key counts. |
| `style_description` | Optional | 2nd top-level key. All sub-fields optional. **`photo` and `art_style` are mutually exclusive.** |
| `style_description.medium` | Optional | Be concrete (`"photograph"`, `"35mm film still"`, `"polaroid"`, `"oil painting"`, `"vector illustration"`, `"graphic design poster"`, `"risograph print"`, `"watercolor"`, `"3D hard-surface render"`). Avoid vague `"digital art"`. |
| `style_description.color_palette` | Optional | 1–16 uppercase 6-digit hex strings (`#RRGGBB`, never `#RGB`). Include dark shadow floor + highlights + key accents. |
| `compositional_deconstruction` | **Required** | 3rd top-level key. Must contain `background` followed by `elements`. |
| `background` | **Required** | Base environment, walls, floors, ground, sky. Never box base spanning surfaces as `elements`. |
| `elements` | **Required** | Ordered array (most important hero elements first). Each entry is `"obj"` or `"text"`. |
| `elements[*].bbox` | Optional | `[y_min, x_min, y_max, x_max]` — 4 integers in `0..1000`, `[0,0]` top-left, **vertical `y` first**. `0 <= y_min < y_max <= 1000` and `0 <= x_min < x_max <= 1000`. Omit to let model place automatically. |
| `elements[*].text` | **`text` only** | Exact verbatim string to render. Never add `"text"` to an `"obj"` element. |
| `elements[*].color_palette` | Optional | 1–5 `#RRGGBB` hex strings steering local element color. |

---

## 2. Image-to-Image / Reference Editing JSON Schema (`instruction_caption`)

When using Ideogram 4.6 Dev with `reference_images` for targeted image editing rather than from-scratch text-to-image generation, the native caption schema changes to `instruction_caption` (using natural-language spatial references instead of pixel `bbox` arrays):

```json
{
  "instruction_caption": {
    "high_level_instruction": "Replace the red neon 'COLD BEER' sign on the upper-right wall with a warm green neon 'OPEN LATE' sign while keeping the rest of the dive bar scene identical.",
    "content_change_instructions": [
      {
        "type": "object_replace",
        "desc": "Change the upper-right wall neon sign text to 'OPEN LATE' in glowing emerald-green neon glass tubing with soft green halation."
      }
    ],
    "content_that_stay_the_same": [
      {
        "type": "preserve",
        "desc": "Both friends at the wooden bar counter, their outfits, faces, expressions, the two pint glasses, coasters, peanut bowl, brass taps, and pendant lamp."
      }
    ],
    "style_change_instructions": [],
    "style_that_stay_the_same": [
      {
        "type": "preserve",
        "desc": "Low-key 35mm tungsten film look, film grain, camera angle, and deep barroom shadows."
      }
    ]
  }
}
```

> **Note:** For consistent layout iteration *without* reference-image artifacts, reusing the **Text-to-Image** JSON structure with identical `bbox` coordinates (and optionally locking `"seed"`) while swapping individual element descriptions or `color_palette` hexes is often cleaner and faster.

---

## 3. DiffusionBear Local HTTP API Notes (`http://127.0.0.1:8001`)

- **Model Discovery (`GET /api/models`):**
  - Look for `"id": "ideogram-4.6-dev-fp8"` (`"label": "Ideogram 4.6 Dev Q4 8.7B"`, `"installed": true`).
  - Model metadata reports `"default_steps": 10`, `"max_steps": 48`, `"default_width": 1024`, `"default_height": 1024`, `"supports_guidance": false`, `"supports_negative": false`, `"supports_bounding_box": true`, `"supports_magic_prompt": true`.
  - **Recommended steps:** Pass `"steps": 12` (Ideogram 4.6 Dev's native step count).
- **Job Submission (`POST /api/generate`):**
  - Minimal clean body: `{"model": "ideogram-4.6-dev-fp8", "prompt": "<compact-json>", "width": 1024, "height": 1024, "steps": 12}` (plus optional `"seed": <int>`).
  - Send `"model"`, **never** `"base_model"`. Unknown fields are rejected (`HTTP 422`).
  - Leave `"magic_prompt"` unset or explicitly `false` so `ideogram-4.6-magic-prompt-q4` does not rewrite your JSON caption.
  - Concurrency: 1 active job at a time. On `HTTP 429`, sleep 2–5 seconds and retry.
  - Auth: Local default needs no header; if remote/API key mode is enabled, pass `Authorization: Bearer dbk_...`.
- **Job Polling (`GET /api/jobs/{job_id}`):**
  - Poll every `2s` until `status` is `"done"`, `"error"`, or `"cancelled"`.
  - On `"error"`, inspect the `"error"` string (most common failure on dense JSON prompts: `"prompt has <N> tokens, exceeds max_length=2048"`).
  - On `"done"`, extract `last_result["id"]` (image ID) and `last_result["seed"]` (always record and report the seed!).
- **Image Download (`GET /api/images/{id}/file`):**
  - Streams raw PNG bytes (`default_output_format: "png"`).

---

## 4. Empirical Failure Modes & Proven Fixes (Learnings from v1 → v5)

| # | Failure Mode Observed | Root Cause in JSON Prompt | Proven Fix |
|---|---|---|---|
| **1** | **Impossible Double-Bar Architecture** *(v1)* — Friends seated in the bartender's alley between two parallel bars. | Frontal camera with `"wooden bar counter across the foreground"` *and* `"back-bar bottles and taps behind them"`. Physically impossible for customers facing a frontal camera to have both the counter in front of them and the back-bar behind them. | Switch to an **oblique 3/4 camera angle** along a single counter: customers sit along the left customer edge; taps/bottles sit across the counter on the right bartender side. |
| **2** | **Subject Straddling / Merged Into Counter** *(v4)* — Right friend's chest aligned with bar's vanishing point, left arm on bartender's drip tray, no plausible leg space. | Diagonal bar `bbox` (`[540, 220, 1000, 1000]`) had its centerline aimed straight into Right Friend's `bbox` (`[205, 415, 835, 745]`). | Trace counter edges in `[y, x]` coordinates first. Offset subject boxes cleanly to one side of the counter's edge (`x=360..650` vs. taps at `x=750..1000`) and specify torso orientation relative to the edge. |
| **3** | **Ghost Duplicate Props ("3 Pint Glasses")** *(v2)* — 3 beers rendered when only 2 were intended. | Right Friend's `desc` said `"hand wrapped around his cold pint glass"` while Element 3 *also* requested `"Two chilled pint glasses"`. | **Single-Ownership Rule:** Give each countable prop its own `obj` box (`Left pint`, `Right pint`) and explicitly state `"forearms resting on the bar, holding no extra glass"` on the subjects. |
| **4** | **Deep `f/8` Focus Despite Requesting `50mm f/1.4` Bokeh** *(v1, v4)* — Distant neon sign, wall photos, and liquor bottles rendered tack-sharp. | Putting explicit `bbox` entries on small distant background props cues the DiT to resolve sharp detail inside each box, overriding global `style_description.photo` bokeh. | Leave ambient background clutter unboxed in `background`. For any background element that *must* be boxed (e.g., `"COLD BEER"` neon), repeat `"softly blurred in shallow f/1.4 bokeh"` inside **that element's own `desc`**. |
| **5** | **Material Bleed Onto Spanning Walls** *(v4)* — Dark wood wainscoting box (`[480, 0, 635, 115]`) turned into a tufted red vinyl booth. | Boxing a flat wall region directly touching a scuffed oxblood-red vinyl barstool box (`[625, 0, 995, 235]`) caused texture/color bleed across the shared boundary. | Keep walls, wainscoting, floors, ground, and sky inside `background`—never as boxed `elements`. |
| **6** | **Bright Commercial TV-Set Lighting** *(v1)* — Evenly lit faces despite asking for `"dimly lit dive bar"`. | Diffusion models default to balanced fill light unless negative lighting constraints and dark palette anchors are supplied. | Add `"low-key lighting, deep shadows, high contrast, no bright studio fill light"` in `lighting` and include dark shadow-floor hexes (`#0E0907`, `#1C110C`) in `style_description.color_palette`. |
| **7** | **Encoder Error: `exceeds max_length=2048`** *(v4 draft)* — 8,369-char JSON (under 10k chars!) rejected with 2,450 tokens. | Pretty-printed whitespace, `bbox` integers, and `#RRGGBB` hex codes tokenize densely (~3.4 chars/token; ~4–5 tokens per hex code). | Serialize compactly (`separators=(",", ":")`), keep compact JSON **≤ 6,200 chars** (~1,800 tokens), and trim per-element `color_palette` to 2–3 key hexes when listing 12+ elements. |
| **8** | **Generic Material Drift & Micro-Artifacts** *(v1, v3, v4)* — `"flannel"` → smooth cotton; `"denim jacket"` → shirt; `"cold glass"` → dry glass; `"infinity-stack"` ceiling lamps; garbled wall stickers & blobby photo faces. | Under-specified nouns, unboxed repeating fixtures, oversized foreground glass bboxes, and inviting tiny background text/portraits. | Use structural nouns (`"plaid brushed flannel"`, `"structured denim trucker jacket with metal buttons and chest flap pockets"`, `"visibly beaded with glistening condensation droplets"`), box the primary lamp individually, scale 16oz pints realistically, ban cluttered stickers in `background`, and use architectural/landscape wall prints instead of tiny portraits. |

---

## 5. Worked Expansion Example

**Short input prompt:**
> `"Two friends having beer at the bar of an old fashioned dive bar."`

**Final validated expansion (17 elements, 6,518 compact chars, ~1,850 tokens):**

```json
{
  "high_level_description": "Candid 35mm documentary photograph shot at a three-quarter angle along the customer side of a dimly lit old-fashioned dive bar: two close friends in their early thirties sit side by side on worn red vinyl barstools along the left customer edge of the scarred mahogany bar counter, laughing together over two cold, condensation-beaded pints of beer.",
  "style_description": {
    "aesthetics": "moody, low-key, intimate dive-bar documentary realism, authentic unpolished textures, subtle 35mm tungsten film grain",
    "lighting": "dim low-key tungsten lighting with deep rich shadows and high contrast, no bright studio fill; warm amber light pooling down from vintage stained-glass pendant lamps, glowing red neon reflections skimming across the scarred mahogany counter and wet glassware",
    "photo": "35mm tungsten color film photograph, 50mm f/1.4 lens, strong shallow depth of field, tack-sharp focus on the two friends and their two beer glasses with pronounced creamy out-of-focus background bokeh blurring the back-bar bottles, distant lamps, and neon sign",
    "medium": "photograph",
    "color_palette": [
      "#0E0907",
      "#1C110C",
      "#361E14",
      "#5A321C",
      "#8C4E22",
      "#C87B2E",
      "#F0B857",
      "#FDE09E",
      "#7A1612",
      "#D62E22",
      "#2F3A2B",
      "#1F2C3B",
      "#685B4D",
      "#BFA88B"
    ]
  },
  "compositional_deconstruction": {
    "background": "Dimly lit old-fashioned dive bar seen along a single scarred mahogany bar counter running diagonally from bottom-center-left into the shadowed right background. Both friends sit clearly on the left customer side of the counter; across the counter on the right bartender side sit brass draft taps mounted behind a recessed drip tray, stacked glassware, a tarnished metal cocktail tin, and a mirrored back bar of backlit liquor bottles melted into soft golden bokeh orbs. Dark aged wood paneling fades into deep shadow on the left wall with no extra lamps on the left edge and no cluttered signs.",
    "elements": [
      {
        "type": "obj",
        "bbox": [185, 25, 945, 415],
        "desc": "Left friend seated on a worn red vinyl barstool on the left customer side of the bar, closer to camera in three-quarter profile facing right toward his friend. Early 30s man with tousled dark brown hair and stubble, wearing an unbuttoned faded olive-green plaid brushed flannel over a heather grey t-shirt, laughing warmly with his right forearm resting on the customer edge of the bar.",
        "color_palette": ["#2F3A2B", "#685B4D", "#1C110C"]
      },
      {
        "type": "obj",
        "bbox": [205, 360, 745, 650],
        "desc": "Right friend seated beside him further down the same left customer side of the bar counter, torso angled in three-quarter view toward the left friend and bar edge rather than facing straight down the bar. Early 30s man with neat short beard and tortoiseshell glasses, wearing a structured faded navy denim trucker jacket with metal buttons and chest flap pockets over a dark charcoal henley, smiling warmly with his elbows resting on the customer side of the bar counter, well clear of the bartender drip tray and holding no extra glass.",
        "color_palette": ["#1F2C3B", "#0E0907", "#BFA88B"]
      },
      {
        "type": "obj",
        "bbox": [635, 360, 905, 515],
        "desc": "Left chilled standard 16oz pint glass of amber draft beer with dense creamy white foam, realistically proportioned and visibly beaded with glistening condensation droplets.",
        "color_palette": ["#C87B2E", "#F0B857", "#FDE09E"]
      },
      {
        "type": "obj",
        "bbox": [615, 565, 885, 715],
        "desc": "Right chilled standard 16oz pint glass of golden draft beer with thick creamy white foam, realistically proportioned and visibly beaded with glistening condensation droplets.",
        "color_palette": ["#C87B2E", "#F0B857", "#FDE09E"]
      },
      {
        "type": "obj",
        "bbox": [870, 350, 935, 525],
        "desc": "Worn, slightly damp vintage cardboard bar coaster flat underneath the left pint glass.",
        "color_palette": ["#BFA88B", "#685B4D"]
      },
      {
        "type": "obj",
        "bbox": [850, 555, 915, 725],
        "desc": "Worn, slightly damp vintage cardboard bar coaster flat underneath the right pint glass.",
        "color_palette": ["#BFA88B", "#685B4D"]
      },
      {
        "type": "obj",
        "bbox": [765, 480, 895, 590],
        "desc": "Small scuffed dark wooden snack bowl filled with roasted salted peanuts resting cleanly between the two pint glasses.",
        "color_palette": ["#C87B2E", "#5A321C", "#BFA88B"]
      },
      {
        "type": "obj",
        "bbox": [810, 455, 915, 575],
        "desc": "Folded slightly crinkled white paper cocktail napkins tucked beside the wooden peanut bowl.",
        "color_palette": ["#FDE09E", "#BFA88B"]
      },
      {
        "type": "obj",
        "bbox": [635, 0, 1000, 255],
        "desc": "Scuffed oxblood-red vinyl padded barstool with worn stitching supporting the left friend on the customer side.",
        "color_palette": ["#7A1612", "#361E14", "#1C110C"]
      },
      {
        "type": "obj",
        "bbox": [560, 290, 1000, 1000],
        "desc": "Long deeply scratched dark mahogany bar counter running diagonally from bottom-center-left to mid-right, separating the two friends on the left customer side from the bartender taps on the right, reflecting amber lamp pools and red neon.",
        "color_palette": ["#361E14", "#5A321C", "#D62E22"]
      },
      {
        "type": "obj",
        "bbox": [0, 250, 175, 510],
        "desc": "Single primary vintage tarnished brass and amber stained-glass pendant lamp hanging low above the bar counter, glowing with a warm tungsten bulb.",
        "color_palette": ["#FDE09E", "#F0B857", "#8C4E22"]
      },
      {
        "type": "text",
        "bbox": [65, 640, 205, 950],
        "text": "COLD BEER",
        "desc": "Glowing vintage red neon tube sign on the dark back wall, noticeably softened by shallow f/1.4 depth of field bokeh, uppercase retro sans-serif neon tubing with warm red halation.",
        "color_palette": ["#D62E22", "#7A1612"]
      },
      {
        "type": "obj",
        "bbox": [360, 775, 585, 955],
        "desc": "Antique tarnished brass multi-faucet draft beer tap tower mounted on the bartender side behind the drip tray with faucets overhanging the tray, softly out-of-focus.",
        "color_palette": ["#C87B2E", "#8C4E22", "#361E14"]
      },
      {
        "type": "obj",
        "bbox": [555, 750, 695, 1000],
        "desc": "Perforated brushed stainless-steel bar drip tray recessed into the counter beneath the overhanging brass draft faucets.",
        "color_palette": ["#685B4D", "#BFA88B", "#1C110C"]
      },
      {
        "type": "obj",
        "bbox": [230, 645, 445, 995],
        "desc": "Mirrored back-bar shelves of warmly backlit whiskey and spirits bottles heavily blurred into soft golden f/1.4 bokeh orbs.",
        "color_palette": ["#F0B857", "#C87B2E", "#1C110C"]
      },
      {
        "type": "obj",
        "bbox": [445, 675, 555, 795],
        "desc": "Clean inverted pint and rocks glasses stacked on a dark rubber mat behind the taps, softly blurred.",
        "color_palette": ["#BFA88B", "#685B4D"]
      },
      {
        "type": "obj",
        "bbox": [105, 15, 225, 245],
        "desc": "Dark-framed vintage landscape and architectural black-and-white prints on the dimly shadowed dark wood left wall, softly blurred in background focus.",
        "color_palette": ["#685B4D", "#361E14", "#0E0907"]
      }
    ]
  }
}
```
