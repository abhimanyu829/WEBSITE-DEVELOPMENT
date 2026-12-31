from __future__ import annotations

import base64
import io
import json
import re
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageOps
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine import editor_contracts
from studio_engine.agent import safe_apply as tx
from studio_engine.agent.tools.vision_tools import _render_local_image, _relative_luminance
from studio_engine.llm.gateway import LlmGateway, LlmGatewayError

MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_IMAGE_DIMENSION = 4096
MAX_CONTENT_FILE_BYTES = 256 * 1024
MAX_CONTENT_FILES = 8
ALLOWED_IMAGE_FORMATS = {"PNG", "JPEG", "WEBP", "GIF"}
ALLOWED_CONTENT_EXTS = {
    ".txt", ".md", ".json", ".csv", ".html", ".htm", ".css", ".scss",
    ".js", ".mjs", ".ts", ".tsx", ".jsx", ".svg",
}
COMPARE_SIZE = (320, 180)
PIXEL_DIFF_THRESHOLD = 18.0
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION


def _rgb_to_hex(rgb: tuple[int, int, int] | list[int] | np.ndarray) -> str:
    r, g, b = (int(max(0, min(255, v))) for v in rgb[:3])
    return f"#{r:02x}{g:02x}{b:02x}"


def _saturation(rgb: tuple[int, int, int]) -> float:
    r, g, b = (c / 255.0 for c in rgb)
    hi, lo = max(r, g, b), min(r, g, b)
    if hi == 0:
        return 0.0
    return (hi - lo) / hi


def _contrast_text_hex(rgb: tuple[int, int, int]) -> str:
    return "#f8fafc" if _relative_luminance(rgb) < 128 else "#0f172a"


def decode_image_base64(raw: str) -> tuple[bytes, str]:
    """Decode a raw base64 string or data URI into validated image bytes and MIME type."""
    if not raw or not isinstance(raw, str):
        raise ValueError("Image payload is required.")
    payload = raw.strip()
    if "," in payload and payload.lower().startswith("data:"):
        payload = payload.split(",", 1)[1]
    try:
        data = base64.b64decode(payload, validate=True)
    except Exception as exc:
        raise ValueError("Invalid base64 image encoding.") from exc
    if not data:
        raise ValueError("Decoded image is empty.")
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError(f"Image exceeds {MAX_IMAGE_BYTES // (1024 * 1024)} MB limit.")
    try:
        with Image.open(io.BytesIO(data)) as img:
            fmt = (img.format or "").upper()
            if fmt not in ALLOWED_IMAGE_FORMATS:
                raise ValueError(f"Unsupported image format: {fmt or 'unknown'}. Use PNG, JPEG, WEBP, or GIF.")
            w, h = img.size
            if w <= 0 or h <= 0 or w > MAX_IMAGE_DIMENSION or h > MAX_IMAGE_DIMENSION:
                raise ValueError(f"Image dimensions {w}x{h} out of allowed bounds (max {MAX_IMAGE_DIMENSION}px).")
            img.verify()
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("Corrupted or invalid image file.") from exc
    mime = "image/jpeg" if fmt == "JPEG" else f"image/{fmt.lower()}"
    return data, mime


def _open_rgb(data: bytes) -> Image.Image:
    with Image.open(io.BytesIO(data)) as img:
        return ImageOps.exif_transpose(img).convert("RGB")


def _dominant_palette(img: Image.Image, max_colors: int = 6) -> list[dict[str, Any]]:
    thumb = img.copy()
    thumb.thumbnail((160, 160))
    quantized = thumb.quantize(colors=max_colors, method=Image.Quantize.MEDIANCUT)
    raw_palette = quantized.getpalette() or []
    counts = sorted(quantized.getcolors() or [], key=lambda item: item[0], reverse=True)
    total = sum(c for c, _ in counts) or 1
    out: list[dict[str, Any]] = []
    for count, idx in counts[:max_colors]:
        base = idx * 3
        if base + 2 >= len(raw_palette):
            continue
        rgb = (raw_palette[base], raw_palette[base + 1], raw_palette[base + 2])
        out.append({
            "hex": _rgb_to_hex(rgb),
            "rgb": [int(c) for c in rgb],
            "pct": round(100.0 * count / total, 1),
            "luminance": _relative_luminance(rgb),
            "saturation": round(_saturation(rgb), 3),
        })
    return out


def _region_summary(arr: np.ndarray) -> dict[str, Any]:
    if arr.size == 0:
        return {"hex": "#ffffff", "rgb": [255, 255, 255], "luminance": 255.0}
    flat = arr.reshape(-1, 3)
    # Quantize slightly so dominant flat surface beats thin text pixels.
    bucketed = (flat // 16) * 16 + 8
    vals, counts = np.unique(bucketed, axis=0, return_counts=True)
    dom = tuple(int(c) for c in vals[int(np.argmax(counts))])
    return {
        "hex": _rgb_to_hex(dom),
        "rgb": list(dom),
        "luminance": _relative_luminance(dom),
    }


def _pick_accent(palette: list[dict[str, Any]], body_hex: str) -> dict[str, Any] | None:
    candidates = [
        p for p in palette
        if p["hex"].lower() != body_hex.lower() and p["saturation"] >= 0.22 and p["pct"] >= 1.0
    ]
    if not candidates:
        return None
    return max(candidates, key=lambda p: p["saturation"] * min(p["pct"], 25.0) ** 0.5)


def analyze_image_bytes(data: bytes, mime: str = "image/png") -> dict[str, Any]:
    img = _open_rgb(data)
    w, h = img.size
    arr = np.asarray(img, dtype=np.float32)
    lum = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]
    mean_lum = float(np.mean(lum))
    std_lum = float(np.std(lum))
    palette = _dominant_palette(img, max_colors=6)

    uint_arr = np.asarray(img, dtype=np.uint8)
    header_end = max(1, int(h * 0.14))
    footer_start = max(header_end, int(h * 0.86))
    header = _region_summary(uint_arr[:header_end, :, :])
    body = _region_summary(uint_arr[header_end:footer_start, :, :])
    footer = _region_summary(uint_arr[footer_start:, :, :])
    accent = _pick_accent(palette, body["hex"]) or {
        "hex": "#10b981",
        "rgb": [16, 185, 129],
        "luminance": _relative_luminance((16, 185, 129)),
        "saturation": 0.914,
        "pct": 0.0,
        "fallback": True,
    }

    return {
        "mime": mime,
        "width": w,
        "height": h,
        "aspect_ratio": round(w / max(h, 1), 3),
        "orientation": "landscape" if w > h else ("portrait" if h > w else "square"),
        "theme": "dark" if mean_lum < 115 else "light",
        "mean_luminance": round(mean_lum, 2),
        "contrast_std": round(std_lum, 2),
        "palette": palette,
        "regions": {
            "header": header,
            "body": body,
            "footer": footer,
        },
        "accent": accent,
    }


def render_workspace_png_bytes(files: dict[str, str], viewport: str = "desktop") -> bytes:
    img = _render_local_image(files, viewport=viewport, full_page=False)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def compare_pixels(target_bytes: bytes, site_bytes: bytes) -> dict[str, Any]:
    target_img = _open_rgb(target_bytes).resize(COMPARE_SIZE, Image.Resampling.BILINEAR)
    site_img = _open_rgb(site_bytes).resize(COMPARE_SIZE, Image.Resampling.BILINEAR)

    t_arr = np.asarray(target_img, dtype=np.float32)
    s_arr = np.asarray(site_img, dtype=np.float32)
    diff = np.abs(t_arr - s_arr)
    mae = float(np.mean(diff))
    rmse = float(np.sqrt(np.mean((t_arr - s_arr) ** 2)))
    similarity = round(max(0.0, min(100.0, 100.0 * (1.0 - mae / 255.0))), 2)

    max_channel_diff = np.max(diff, axis=2)
    changed_mask = max_channel_diff > PIXEL_DIFF_THRESHOLD
    changed_pct = round(100.0 * float(np.mean(changed_mask)), 2)

    # 3x3 region similarity grid
    cw, ch = COMPARE_SIZE
    row_names = ("top", "middle", "bottom")
    col_names = ("left", "center", "right")
    regions: list[dict[str, Any]] = []
    for r_idx, r_name in enumerate(row_names):
        y0, y1 = (r_idx * ch) // 3, ((r_idx + 1) * ch) // 3
        for c_idx, c_name in enumerate(col_names):
            x0, x1 = (c_idx * cw) // 3, ((c_idx + 1) * cw) // 3
            patch_mae = float(np.mean(diff[y0:y1, x0:x1]))
            patch_sim = round(max(0.0, min(100.0, 100.0 * (1.0 - patch_mae / 255.0))), 2)
            regions.append({
                "region": f"{r_name}-{c_name}",
                "similarity": patch_sim,
                "mae": round(patch_mae, 2),
            })

    # Real diff heatmap PNG (dimmed site render + magenta highlight on changed pixels)
    heat = (s_arr * 0.45).astype(np.float32)
    strength = np.clip(max_channel_diff / 180.0, 0.0, 1.0)[:, :, None]
    magenta = np.array([[[236.0, 72.0, 153.0]]], dtype=np.float32)
    overlay = np.where(changed_mask[:, :, None], heat * (1.0 - strength * 0.8) + magenta * (strength * 0.8), heat)
    heatmap_img = Image.fromarray(np.clip(overlay, 0, 255).astype(np.uint8), mode="RGB")
    buf = io.BytesIO()
    heatmap_img.save(buf, format="PNG")
    heatmap_uri = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")

    target_analysis = analyze_image_bytes(target_bytes)
    site_analysis = analyze_image_bytes(site_bytes)

    return {
        "similarity": similarity,
        "mae": round(mae, 2),
        "rmse": round(rmse, 2),
        "changed_pixel_pct": changed_pct,
        "region_scores": regions,
        "diff_image_base64": heatmap_uri,
        "palette_delta": {
            "header": {"current": site_analysis["regions"]["header"]["hex"], "target": target_analysis["regions"]["header"]["hex"]},
            "body": {"current": site_analysis["regions"]["body"]["hex"], "target": target_analysis["regions"]["body"]["hex"]},
            "footer": {"current": site_analysis["regions"]["footer"]["hex"], "target": target_analysis["regions"]["footer"]["hex"]},
            "accent": {"current": site_analysis["accent"]["hex"], "target": target_analysis["accent"]["hex"]},
        },
        "target_theme": target_analysis["theme"],
        "current_theme": site_analysis["theme"],
    }


def sanitize_upload_filename(name: str) -> str:
    base = Path(str(name or "upload.txt").replace("\\", "/")).name
    base = re.sub(r"[^A-Za-z0-9._-]", "_", base).strip("._")
    if not base:
        base = "upload.txt"
    lowered = base.lower()
    if lowered.startswith(".env") or lowered in {"id_rsa", "credentials.json", "secrets.json"}:
        raise ValueError(f"Blocked sensitive filename: {base}")
    ext = Path(base).suffix.lower()
    if ext not in ALLOWED_CONTENT_EXTS:
        raise ValueError(f"Unsupported content file extension: {ext or 'none'}")
    return base


def validate_content_files(content_files: list[dict[str, str]] | None) -> list[tuple[str, str]]:
    if not content_files:
        return []
    if len(content_files) > MAX_CONTENT_FILES:
        raise ValueError(f"Too many content files (max {MAX_CONTENT_FILES}).")
    out: list[tuple[str, str]] = []
    for item in content_files:
        safe_name = sanitize_upload_filename(item.get("name", ""))
        content = str(item.get("content", ""))
        if len(content.encode("utf-8")) > MAX_CONTENT_FILE_BYTES:
            raise ValueError(f"Content file {safe_name} exceeds {MAX_CONTENT_FILE_BYTES // 1024} KB limit.")
        target_path = f"assets/uploads/{safe_name}"
        if tx.contains_secret(content) or editor_contracts.security_findings({target_path: content}):
            raise ValueError(f"Content file {safe_name} blocked: sensitive content detected.")
        out.append((target_path, content))
    return out


async def analyze_with_optional_vision_llm(
    session: AsyncSession | None,
    *,
    workspace_id: str,
    image_bytes: bytes,
    mime: str,
    pixel_analysis: dict[str, Any],
    prompt: str,
) -> tuple[dict[str, Any] | None, str, str | None]:
    """Ask a configured Vision LLM for structured guidance; return honest fallback info on failure."""
    if session is None:
        return None, "pixel-analyzer", None
    try:
        data_uri = f"data:{mime};base64," + base64.b64encode(image_bytes).decode("ascii")
        user_text = (
            "Analyze this UI screenshot and return strict JSON ONLY with keys: "
            "summary (string), target_colors ({header, background, accent, text} hex strings), "
            "changes (array of concise actionable CSS/layout bullets). "
            f"Detected pixel stats: theme={pixel_analysis['theme']}, "
            f"header={pixel_analysis['regions']['header']['hex']}, "
            f"body={pixel_analysis['regions']['body']['hex']}, "
            f"accent={pixel_analysis['accent']['hex']}. "
            f"User request: {prompt or 'Match visual design and palette of screenshot.'}"
        )
        gateway = LlmGateway(session)
        resp = await gateway.generate(
            "coding",
            messages=[
                {"role": "system", "content": "You are a senior UI engineer. Return strict JSON only."},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": user_text},
                        {"type": "image_url", "image_url": {"url": data_uri}},
                    ],
                },
            ],
            workspace_id=workspace_id,
            max_tokens=500,
            temperature=0.1,
        )
        raw = str(resp.text or "").strip()
        json_match = re.search(r"\{[\s\S]*\}", raw)
        parsed = json.loads(json_match.group(0)) if json_match else None
        if isinstance(parsed, dict):
            return parsed, "vision-llm", None
        return {"summary": raw[:400]}, "vision-llm", None
    except (LlmGatewayError, ValueError, Exception) as exc:
        return None, "pixel-analyzer", f"Vision LLM unavailable ({type(exc).__name__}); used local pixel analyzer."


def _normalize_hex(value: str | None, fallback: str) -> str:
    if not value:
        return fallback
    v = str(value).strip()
    if re.match(r"^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$", v):
        if len(v) == 4:
            return f"#{v[1]*2}{v[2]*2}{v[3]*2}".lower()
        return v.lower()
    return fallback


def _insert_or_replace_vision_style(html: str, style_block: str) -> str:
    existing = re.compile(r'<style[^>]*data-studio-edit="vision"[^>]*>[\s\S]*?</style>', flags=re.IGNORECASE)
    if existing.search(html):
        return existing.sub(lambda _m: style_block, html, count=1)
    if re.search(r"</head>", html, flags=re.IGNORECASE):
        return re.sub(r"</head>", lambda _m: style_block + "\n</head>", html, count=1, flags=re.IGNORECASE)
    if re.search(r"<body[^>]*>", html, flags=re.IGNORECASE):
        return re.sub(r"(<body[^>]*>)", lambda m: m.group(1) + "\n" + style_block, html, count=1, flags=re.IGNORECASE)
    return style_block + "\n" + html


def build_visual_apply_draft(
    files: dict[str, str],
    *,
    pixel_analysis: dict[str, Any],
    llm_guidance: dict[str, Any] | None = None,
    apply_header: bool = True,
    apply_background: bool = True,
    apply_accent: bool = True,
    content_files: list[tuple[str, str]] | None = None,
) -> tuple[dict[str, str], dict[str, str]]:
    """Build updated workspace file copies from analyzed screenshot palette & optional safe content files."""
    updated: dict[str, str] = {}
    llm_colors = (llm_guidance or {}).get("target_colors") if isinstance(llm_guidance, dict) else {}
    if not isinstance(llm_colors, dict):
        llm_colors = {}

    header_hex = _normalize_hex(llm_colors.get("header"), pixel_analysis["regions"]["header"]["hex"])
    body_hex = _normalize_hex(llm_colors.get("background"), pixel_analysis["regions"]["body"]["hex"])
    accent_hex = _normalize_hex(llm_colors.get("accent"), pixel_analysis["accent"]["hex"])
    body_rgb = tuple(int(body_hex[i:i+2], 16) for i in (1, 3, 5))
    header_rgb = tuple(int(header_hex[i:i+2], 16) for i in (1, 3, 5))
    text_hex = _normalize_hex(llm_colors.get("text"), _contrast_text_hex(body_rgb))
    header_text_hex = _contrast_text_hex(header_rgb)

    css_lines: list[str] = [":root {"]
    if apply_background:
        css_lines.append(f"  --bg: {body_hex} !important;")
        css_lines.append(f"  --background: {body_hex} !important;")
        css_lines.append(f"  --text: {text_hex} !important;")
    if apply_header:
        css_lines.append(f"  --header-bg: {header_hex} !important;")
    if apply_accent:
        css_lines.append(f"  --accent: {accent_hex} !important;")
    css_lines.append("}")
    if apply_background:
        css_lines.append(
            f"html, body {{ background: {body_hex} !important; background-color: {body_hex} !important; color: {text_hex} !important; }}"
        )
    if apply_header:
        css_lines.append(
            f"header, .header, .navbar, nav {{ background: {header_hex} !important; background-color: {header_hex} !important; color: {header_text_hex} !important; }}"
        )
    if apply_accent:
        css_lines.append(
            f"a.cta, button.primary, .btn-primary, [data-accent] {{ background-color: {accent_hex} !important; border-color: {accent_hex} !important; }}"
        )

    style_block = '<style data-studio-edit="vision">\n' + "\n".join(css_lines) + "\n</style>"

    html_path = "index.html" if "index.html" in files else next((p for p in files if p.endswith((".html", ".htm"))), None)
    if html_path and (apply_header or apply_background or apply_accent):
        new_html = _insert_or_replace_vision_style(files[html_path], style_block)
        if new_html != files[html_path]:
            updated[html_path] = new_html

    for css_path in [p for p in files if p.endswith(".css")][:1]:
        css_content = files[css_path]
        marker = "/* studio-vision-edit */"
        addition = f"{marker}\n" + "\n".join(css_lines)
        if marker in css_content:
            new_css = re.sub(re.escape(marker) + r"[\s\S]*$", lambda _m: addition, css_content)
        else:
            new_css = css_content.rstrip() + "\n\n" + addition + "\n"
        if new_css != css_content:
            updated[css_path] = new_css

    for target_path, content in content_files or []:
        if files.get(target_path) != content:
            updated[target_path] = content

    applied_colors = {
        "header": header_hex if apply_header else "",
        "background": body_hex if apply_background else "",
        "accent": accent_hex if apply_accent else "",
        "text": text_hex if apply_background else "",
    }
    return updated, applied_colors

