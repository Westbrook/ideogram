#!/usr/bin/env python3
"""Zero-dependency validator, DiffusionBear generator, and visual audit CLI for Ideogram 4.6 Dev JSON captions."""

import argparse
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

HEX_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
PHOTO_STYLE_ORDER = ["aesthetics", "lighting", "photo", "medium", "color_palette"]
ART_STYLE_ORDER = ["aesthetics", "lighting", "medium", "art_style", "color_palette"]
OBJ_KEY_ORDER = ["type", "bbox", "desc", "color_palette"]
TEXT_KEY_ORDER = ["type", "bbox", "text", "desc", "color_palette"]


def _check_subsequence_order(actual_keys, allowed_order, context):
    errors = []
    unknown = [k for k in actual_keys if k not in allowed_order]
    if unknown:
        errors.append(f"{context}: unknown or disallowed keys {unknown} (allowed: {allowed_order})")
        return errors
    indices = [allowed_order.index(k) for k in actual_keys]
    if indices != sorted(indices):
        expected = [k for k in allowed_order if k in actual_keys]
        errors.append(f"{context}: key order {actual_keys} violates training order {expected}")
    return errors


def _check_palette(palette, max_len, context):
    errors = []
    if not isinstance(palette, list) or not palette:
        return [f"{context}: color_palette must be a non-empty list of #RRGGBB strings"]
    if len(palette) > max_len:
        errors.append(f"{context}: color_palette has {len(palette)} colors (max {max_len})")
    bad = [c for c in palette if not isinstance(c, str) or not HEX_RE.match(c)]
    if bad:
        errors.append(f"{context}: invalid hex colors {bad} (must be full 6-digit #RRGGBB)")
    return errors


def validate_prompt_obj(obj):
    """Return (errors, warnings, compact_json, stats)."""
    errors = []
    warnings = []

    if not isinstance(obj, dict):
        return ["Root JSON caption must be an object"], [], "", {}

    keys = list(obj.keys())
    errors.extend(
        _check_subsequence_order(
            keys,
            ["high_level_description", "style_description", "compositional_deconstruction"],
            "Top-level",
        )
    )

    hld = obj.get("high_level_description")
    if not isinstance(hld, str) or not hld.strip():
        errors.append("Top-level: 'high_level_description' is required and must be a non-empty string")

    if "style_description" in obj:
        sd = obj["style_description"]
        if not isinstance(sd, dict):
            errors.append("'style_description' must be an object")
        else:
            sd_keys = list(sd.keys())
            if "photo" in sd and "art_style" in sd:
                errors.append("style_description: 'photo' and 'art_style' are mutually exclusive; choose one")
            elif "art_style" in sd:
                errors.extend(_check_subsequence_order(sd_keys, ART_STYLE_ORDER, "style_description (art branch)"))
            else:
                errors.extend(_check_subsequence_order(sd_keys, PHOTO_STYLE_ORDER, "style_description (photo branch)"))

            if "color_palette" in sd:
                errors.extend(_check_palette(sd["color_palette"], 16, "style_description"))

    cd = obj.get("compositional_deconstruction")
    if not isinstance(cd, dict):
        errors.append("Top-level: 'compositional_deconstruction' is required and must be an object")
        elements = []
    else:
        cd_keys = list(cd.keys())
        if cd_keys != ["background", "elements"]:
            errors.append(
                f"compositional_deconstruction: keys must be ['background', 'elements'] in exact order (got {cd_keys})"
            )
        bg = cd.get("background")
        if not isinstance(bg, str) or not bg.strip():
            errors.append("compositional_deconstruction.background: required non-empty string")

        elements = cd.get("elements")
        if not isinstance(elements, list) or not elements:
            errors.append("compositional_deconstruction.elements: required non-empty array")
            elements = []

    for idx, el in enumerate(elements, 1):
        ctx = f"elements[{idx}]"
        if not isinstance(el, dict):
            errors.append(f"{ctx}: must be an object")
            continue
        etype = el.get("type")
        el_keys = list(el.keys())
        if etype == "obj":
            errors.extend(_check_subsequence_order(el_keys, OBJ_KEY_ORDER, f"{ctx} (obj)"))
        elif etype == "text":
            errors.extend(_check_subsequence_order(el_keys, TEXT_KEY_ORDER, f"{ctx} (text)"))
            if not isinstance(el.get("text"), str) or not el["text"].strip():
                errors.append(f"{ctx} (text): 'text' field is required and must be a non-empty string")
        else:
            errors.append(f"{ctx}: 'type' must be 'obj' or 'text' (got {etype!r})")

        if not isinstance(el.get("desc"), str) or not el["desc"].strip():
            errors.append(f"{ctx}: 'desc' is required and must be a non-empty string")

        if "bbox" in el:
            bbox = el["bbox"]
            if (
                not isinstance(bbox, list)
                or len(bbox) != 4
                or not all(isinstance(v, int) and not isinstance(v, bool) for v in bbox)
            ):
                errors.append(f"{ctx}: 'bbox' must be 4 integers [y_min, x_min, y_max, x_max]")
            else:
                y0, x0, y1, x1 = bbox
                if not (0 <= y0 < y1 <= 1000 and 0 <= x0 < x1 <= 1000):
                    errors.append(
                        f"{ctx}: invalid bbox {bbox}; require 0 <= y_min < y_max <= 1000 and 0 <= x_min < x_max <= 1000"
                    )

        if "color_palette" in el:
            errors.extend(_check_palette(el["color_palette"], 5, ctx))

    compact = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    char_len = len(compact)
    # Empirically calibrated: 8,369 JSON chars tokenized to 2,450 tokens (~3.41 chars/token).
    # Use 3.30 chars/token as a conservative upper-bound estimator.
    est_tokens = int(round(char_len / 3.30))

    if char_len >= 10000:
        errors.append(f"Compact JSON length ({char_len} chars) exceeds 10,000-char limit")
    if est_tokens > 2048:
        errors.append(
            f"Estimated token count (~{est_tokens} tokens at {char_len} compact chars) likely exceeds encoder max_length=2048; "
            "shorten element descriptions or reduce per-element hex counts"
        )
    elif char_len > 6200:
        warnings.append(
            f"Compact JSON is {char_len} chars (~{est_tokens} est. tokens), close to max_length=2048; "
            "keep <= 6,200 chars for safety margin"
        )

    stats = {
        "elements": len(elements),
        "compact_chars": char_len,
        "estimated_tokens": est_tokens,
        "token_limit": 2048,
    }
    return errors, warnings, compact, stats


def cmd_validate(args):
    data = json.loads(Path(args.prompt_file).read_text(encoding="utf-8"))
    if isinstance(data, dict) and "prompt" in data and isinstance(data["prompt"], str):
        data = json.loads(data["prompt"])
    errors, warnings, _, stats = validate_prompt_obj(data)
    result = {"valid": len(errors) == 0, "stats": stats, "warnings": warnings, "errors": errors}
    print(json.dumps(result, indent=2))
    sys.exit(0 if not errors else 1)


def _http_json(url, method="GET", body=None, headers=None, timeout=30):
    hdrs = dict(headers or {})
    raw_body = None
    if body is not None:
        raw_body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=raw_body, headers=hdrs, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def cmd_generate(args):
    prompt_path = Path(args.prompt_file)
    prompt_obj = json.loads(prompt_path.read_text(encoding="utf-8"))
    if isinstance(prompt_obj, dict) and "prompt" in prompt_obj and isinstance(prompt_obj["prompt"], str):
        prompt_obj = json.loads(prompt_obj["prompt"])

    errors, warnings, compact_prompt, stats = validate_prompt_obj(prompt_obj)
    for w in warnings:
        print(f"[warning] {w}", file=sys.stderr)
    if errors:
        for e in errors:
            print(f"[error] {e}", file=sys.stderr)
        sys.exit(1)

    base = args.base_url.rstrip("/")
    headers = {}
    api_key = args.api_key or os.environ.get("DIFFUSIONBEAR_API_KEY")
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    models = _http_json(f"{base}/api/models", headers=headers)
    model_id = args.model
    if not model_id:
        for m in models:
            if m.get("installed") and "ideogram-4.6" in m.get("id", "").lower():
                model_id = m["id"]
                break
        if not model_id:
            print("[error] No installed Ideogram 4.6 model found via GET /api/models", file=sys.stderr)
            sys.exit(1)
    else:
        matched = [m for m in models if m.get("id") == model_id]
        if matched and not matched[0].get("installed"):
            print(f"[error] Model '{model_id}' exists but installed=false", file=sys.stderr)
            sys.exit(1)

    gen_body = {
        "model": model_id,
        "prompt": compact_prompt,
        "width": args.width,
        "height": args.height,
        "steps": args.steps,
    }
    if args.seed is not None:
        gen_body["seed"] = args.seed

    job_id = None
    for attempt in range(1, 16):
        try:
            resp = _http_json(f"{base}/api/generate", method="POST", body=gen_body, headers=headers)
            job_id = resp["job_id"]
            break
        except urllib.error.HTTPError as exc:
            if exc.code == 429 and attempt < 15:
                print(f"[retry] Queue busy (HTTP 429), waiting 4s (attempt {attempt}/15)...", file=sys.stderr)
                time.sleep(4)
                continue
            detail = exc.read().decode("utf-8", errors="replace")
            print(f"[error] POST /api/generate failed (HTTP {exc.code}): {detail}", file=sys.stderr)
            sys.exit(1)

    print(f"[job] Submitted job_id={job_id} (model={model_id}, {args.width}x{args.height}, steps={args.steps})", file=sys.stderr)

    job_data = None
    while True:
        job_data = _http_json(f"{base}/api/jobs/{job_id}", headers=headers)
        status = job_data.get("status")
        prog = job_data.get("progress") or {}
        if prog:
            print(
                f"[poll] status={status} step={prog.get('step')}/{prog.get('steps')} eta={prog.get('eta_seconds')}s",
                file=sys.stderr,
                flush=True,
            )
        if status in ("done", "error", "cancelled"):
            break
        time.sleep(2.0)

    if job_data.get("status") != "done":
        print(f"[error] Job ended with status={job_data.get('status')}: {job_data.get('error')}", file=sys.stderr)
        sys.exit(1)

    last_result = job_data.get("last_result") or {}
    image_id = last_result.get("id") or (job_data.get("last_saved") or {}).get("id")
    seed = last_result.get("seed")

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(f"{base}/api/images/{image_id}/file", headers=headers)
    with urllib.request.urlopen(req, timeout=60) as resp:
        out_path.write_bytes(resp.read())

    sidecar_prompt = out_path.with_suffix(".prompt.json")
    sidecar_prompt.write_text(json.dumps(prompt_obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    summary = {
        "output_image": str(out_path.resolve()),
        "saved_prompt_json": str(sidecar_prompt.resolve()),
        "job_id": job_id,
        "image_id": image_id,
        "seed": seed,
        "model": model_id,
        "width": args.width,
        "height": args.height,
        "steps": args.steps,
        "stats": stats,
    }
    sidecar_meta = out_path.with_suffix(".meta.json")
    sidecar_meta.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))


def _hex_to_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def cmd_audit(args):
    img_path = Path(args.image)
    prompt_obj = json.loads(Path(args.prompt_file).read_text(encoding="utf-8"))
    if isinstance(prompt_obj, dict) and "prompt" in prompt_obj and isinstance(prompt_obj["prompt"], str):
        prompt_obj = json.loads(prompt_obj["prompt"])

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp:
        bmp_path = Path(tmp) / "src.bmp"
        subprocess.run(
            ["sips", "-s", "format", "bmp", str(img_path), "--out", str(bmp_path)],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        raw = bytearray(bmp_path.read_bytes())

    pixel_offset = struct.unpack_from("<I", raw, 10)[0]
    width, height = struct.unpack_from("<ii", raw, 18)
    bpp = struct.unpack_from("<H", raw, 28)[0]
    top_down = height < 0
    height = abs(height)
    bytes_per_px = bpp // 8
    row_stride = ((width * bytes_per_px + 3) // 4) * 4

    def get_px(buf, x, y):
        row = y if top_down else (height - 1 - y)
        off = pixel_offset + row * row_stride + x * bytes_per_px
        b, g, r = buf[off], buf[off + 1], buf[off + 2]
        return r, g, b

    def set_px(buf, x, y, r, g, b):
        if 0 <= x < width and 0 <= y < height:
            row = y if top_down else (height - 1 - y)
            off = pixel_offset + row * row_stride + x * bytes_per_px
            buf[off], buf[off + 1], buf[off + 2] = b, g, r

    elements = prompt_obj["compositional_deconstruction"]["elements"]
    boxed_elements = [(i + 1, el) for i, el in enumerate(elements) if "bbox" in el]
    box_colors = [
        "#00FF00", "#00FFFF", "#FFFF00", "#FF00FF", "#FF4444",
        "#FFA500", "#88FF00", "#00AAFF", "#FF66CC", "#FFFFFF",
    ]

    overlay_files = []
    for batch_start in range(0, len(boxed_elements), 10):
        batch = boxed_elements[batch_start : batch_start + 10]
        buf = bytearray(raw)
        for j, (_, el) in enumerate(batch):
            y0, x0, y1, x1 = el["bbox"]
            px0, py0 = int(x0 * width / 1000), int(y0 * height / 1000)
            px1, py1 = min(width - 1, int(x1 * width / 1000)), min(height - 1, int(y1 * height / 1000))
            r, g, b = _hex_to_rgb(box_colors[j % len(box_colors)])
            for t in range(3):
                for x in range(px0, px1 + 1):
                    set_px(buf, x, py0 + t, r, g, b)
                    set_px(buf, x, py1 - t, r, g, b)
                for y in range(py0, py1 + 1):
                    set_px(buf, px0 + t, y, r, g, b)
                    set_px(buf, px1 - t, y, r, g, b)
        first_idx, last_idx = batch[0][0], batch[-1][0]
        out_png = out_dir / f"bbox_overlay_{first_idx:02d}_{last_idx:02d}.png"
        with tempfile.TemporaryDirectory() as tmp:
            tmp_bmp = Path(tmp) / "ov.bmp"
            tmp_bmp.write_bytes(buf)
            subprocess.run(
                ["sips", "-s", "format", "png", str(tmp_bmp), "--out", str(out_png)],
                check=True,
                stdout=subprocess.DEVNULL,
            )
        overlay_files.append(str(out_png.resolve()))

    samples = [get_px(raw, x, y) for y in range(0, height, 4) for x in range(0, width, 4)]
    lums = [0.2126 * r + 0.7152 * g + 0.0722 * b for r, g, b in samples]

    global_palette = (prompt_obj.get("style_description") or {}).get("color_palette") or []
    global_hits = {}
    for h in global_palette:
        r0, g0, b0 = _hex_to_rgb(h)
        close = sum(1 for r, g, b in samples if ((r - r0) ** 2 + (g - g0) ** 2 + (b - b0) ** 2) <= 45**2)
        global_hits[h] = round(100.0 * close / len(samples), 2)

    element_hits = []
    for idx, el in enumerate(elements, 1):
        entry = {"index": idx, "type": el["type"], "bbox": el.get("bbox")}
        if "bbox" in el and "color_palette" in el:
            y0, x0, y1, x1 = el["bbox"]
            px0, py0 = int(x0 * width / 1000), int(y0 * height / 1000)
            px1, py1 = max(px0 + 4, min(width, int(x1 * width / 1000))), max(py0 + 4, min(height, int(y1 * height / 1000)))
            b_samples = [get_px(raw, x, y) for y in range(py0, py1, 4) for x in range(px0, px1, 4)]
            entry["palette_coverage_pct"] = {
                h: round(
                    100.0
                    * sum(
                        1
                        for r, g, b in b_samples
                        if ((r - _hex_to_rgb(h)[0]) ** 2 + (g - _hex_to_rgb(h)[1]) ** 2 + (b - _hex_to_rgb(h)[2]) ** 2)
                        <= 45**2
                    )
                    / max(1, len(b_samples)),
                    1,
                )
                for h in el["color_palette"]
            }
        element_hits.append(entry)

    report = {
        "dimensions": [width, height],
        "overlay_files": overlay_files,
        "luminance": {
            "mean_0_255": round(sum(lums) / len(lums), 1),
            "deep_shadow_lt40_pct": round(100.0 * sum(1 for l in lums if l < 40) / len(lums), 1),
            "highlight_gt200_pct": round(100.0 * sum(1 for l in lums if l > 200) / len(lums), 1),
        },
        "global_palette_coverage_pct": global_hits,
        "element_palette_coverage": element_hits,
    }
    print(json.dumps(report, indent=2))


def main():
    parser = argparse.ArgumentParser(description="Ideogram 4.6 Dev JSON Validator, DiffusionBear Generator & Auditor")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_val = sub.add_parser("validate", help="Validate an Ideogram 4.6 Dev JSON prompt or /api/generate payload")
    p_val.add_argument("prompt_file", help="Path to JSON prompt file")
    p_val.set_defaults(func=cmd_validate)

    p_gen = sub.add_parser("generate", help="Validate, submit to DiffusionBear, poll, and download PNG + sidecars")
    p_gen.add_argument("--prompt-file", required=True, help="Path to JSON caption file")
    p_gen.add_argument("--out", required=True, help="Output PNG file path")
    p_gen.add_argument("--base-url", default="http://127.0.0.1:8001", help="DiffusionBear base URL")
    p_gen.add_argument("--model", default="ideogram-4.6-dev-fp8", help="Model ID (empty to auto-detect installed)")
    p_gen.add_argument("--width", type=int, default=1024, help="Image width")
    p_gen.add_argument("--height", type=int, default=1024, help="Image height")
    p_gen.add_argument("--steps", type=int, default=12, help="Generation steps (Ideogram 4.6 Dev native: 12)")
    p_gen.add_argument("--seed", type=int, default=None, help="Optional fixed seed for layout-consistent iteration")
    p_gen.add_argument("--api-key", default=None, help="Optional Bearer dbk_... key (or set DIFFUSIONBEAR_API_KEY)")
    p_gen.set_defaults(func=cmd_generate)

    p_aud = sub.add_parser("audit", help="Render bbox overlays and measure luminance + hex palette adherence")
    p_aud.add_argument("--image", required=True, help="Generated PNG path")
    p_aud.add_argument("--prompt-file", required=True, help="Prompt JSON path")
    p_aud.add_argument("--out-dir", required=True, help="Directory for bbox overlay PNGs")
    p_aud.set_defaults(func=cmd_audit)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
