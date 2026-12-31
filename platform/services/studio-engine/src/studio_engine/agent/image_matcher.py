from __future__ import annotations

import base64
import html as html_lib
import ipaddress
import re
import socket
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
import numpy as np
from PIL import Image

from studio_engine.agent.image_analyzer import _open_rgb, decode_image_base64

_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg")
_TEXT_EXTS = (".html", ".htm", ".css", ".scss", ".mjs", ".js", ".ts", ".tsx", ".jsx", ".json")
_IMG_URL_RE = re.compile(
    r"""(?:src|href|poster|srcset|url)\s*(?:=|\()\s*['"]?((?:https?://|/|assets/|public/|\./|data:image/)[^'"\s\)\>]+)""",
    flags=re.IGNORECASE,
)
_QUOTED_IMG_RE = re.compile(
    r"""['"]((?:https?://[^'"\s]+|(?:\./|/)?(?:assets|images|img|public|media)/[^'"\s]+)\.(?:png|jpe?g|webp|gif|svg)(?:\?[^'"\s]*)?)['"]""",
    flags=re.IGNORECASE,
)
_MAX_REMOTE_BYTES = 4 * 1024 * 1024
_REMOTE_TIMEOUT_SECONDS = 3.0


def _is_safe_public_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return False
        host = parsed.hostname.lower()
        if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0"):
            return False
        for info in socket.getaddrinfo(host, None):
            ip_str = info[4][0]
            ip = ipaddress.ip_address(ip_str)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
                return False
        return True
    except Exception:
        return False


def _looks_like_image_ref(ref: str) -> bool:
    r = ref.strip()
    if not r or len(r) > 600:
        return False
    if r.lower().startswith("data:image/"):
        return True
    path_only = r.split("?", 1)[0].split("#", 1)[0].lower()
    if path_only.endswith(_IMAGE_EXTS):
        return True
    if "framerusercontent.com/images/" in r.lower() or "images.unsplash.com/" in r.lower():
        return True
    return False


def _alt_map_from_html(files: dict[str, str]) -> dict[str, str]:
    alts: dict[str, str] = {}
    for path, content in files.items():
        if not path.endswith((".html", ".htm")):
            continue
        for m in re.finditer(r"<img\b[^>]*>", content, flags=re.IGNORECASE):
            tag = m.group(0)
            src_m = re.search(r"""src\s*=\s*['"]([^'"]+)['"]""", tag, flags=re.IGNORECASE)
            alt_m = re.search(r"""alt\s*=\s*['"]([^'"]*)['"]""", tag, flags=re.IGNORECASE)
            if src_m and alt_m and alt_m.group(1).strip():
                alts[html_lib.unescape(src_m.group(1).strip())] = alt_m.group(1).strip()[:120]
    return alts


def discover_template_images(files: dict[str, str]) -> list[dict[str, Any]]:
    """Scan workspace files for local image assets and referenced URLs (HTML, CSS, Framer .mjs)."""
    found: dict[str, dict[str, Any]] = {}
    alts = _alt_map_from_html(files)

    def register(src: str, file_path: str, *, is_local_file: bool = False) -> None:
        cleaned = html_lib.unescape(src.strip().rstrip(",;"))
        if not _looks_like_image_ref(cleaned):
            return
        entry = found.get(cleaned)
        if entry is None:
            kind = (
                "data-uri" if cleaned.lower().startswith("data:image/")
                else ("remote" if cleaned.lower().startswith(("http://", "https://")) else "local")
            )
            label = Path(cleaned.split("?", 1)[0]).name or cleaned[:48]
            entry = {
                "src": cleaned,
                "label": label[:80],
                "kind": kind,
                "alt": alts.get(cleaned, ""),
                "is_local_file": is_local_file,
                "files": [],
                "occurrences": 0,
            }
            found[cleaned] = entry
        if file_path not in entry["files"]:
            entry["files"].append(file_path)
        entry["occurrences"] += 1

    for path, content in files.items():
        if path.lower().endswith(_IMAGE_EXTS):
            register(path, path, is_local_file=True)
            continue
        if not path.lower().endswith(_TEXT_EXTS):
            continue
        seen_spans: set[tuple[int, int]] = set()
        for match in _IMG_URL_RE.finditer(content):
            raw_ref = match.group(1).strip()
            if " " in raw_ref:
                raw_ref = raw_ref.split(" ", 1)[0]
            span = (match.start(1), match.start(1) + len(raw_ref))
            seen_spans.add(span)
            register(raw_ref, path)
        for match in _QUOTED_IMG_RE.finditer(content):
            if match.span(1) in seen_spans:
                continue
            register(match.group(1), path)

    items = list(found.values())
    items.sort(key=lambda item: (-item["occurrences"], item["kind"] != "local", item["label"]))
    return items


def _dhash(img: Image.Image, hash_size: int = 8) -> np.ndarray:
    gray = img.convert("L").resize((hash_size + 1, hash_size), Image.Resampling.BILINEAR)
    arr = np.asarray(gray, dtype=np.int16)
    return (arr[:, 1:] > arr[:, :-1]).flatten()


def image_similarity_score(query_bytes: bytes, candidate_bytes: bytes) -> float:
    """Compute honest perceptual + pixel similarity (0-100%) using dHash + resized RGB MAE."""
    q_img = _open_rgb(query_bytes)
    c_img = _open_rgb(candidate_bytes)

    q_hash = _dhash(q_img, 8)
    c_hash = _dhash(c_img, 8)
    dhash_sim = 100.0 * (1.0 - float(np.mean(q_hash != c_hash)))

    q_rgb = np.asarray(q_img.resize((64, 64), Image.Resampling.BILINEAR), dtype=np.float32)
    c_rgb = np.asarray(c_img.resize((64, 64), Image.Resampling.BILINEAR), dtype=np.float32)
    mae = float(np.mean(np.abs(q_rgb - c_rgb)))
    pixel_sim = 100.0 * (1.0 - mae / 255.0)

    return round(max(0.0, min(100.0, 0.55 * dhash_sim + 0.45 * pixel_sim)), 2)


def _decode_candidate_bytes(src: str, files: dict[str, str], *, fetch_remote: bool, candidate_images: dict[str, bytes] | None) -> bytes | None:
    if candidate_images and src in candidate_images:
        return candidate_images[src]
    if src.lower().startswith("data:image/"):
        try:
            data, _ = decode_image_base64(src)
            return data
        except ValueError:
            return None
    # Try matching file in workspace (e.g. "assets/images/foo.png" or "/assets/images/foo.png")
    rel = src.lstrip("./").lstrip("/")
    if rel in files:
        raw = files[rel]
        if isinstance(raw, bytes):
            return raw
        if isinstance(raw, str) and raw.startswith("data:image/"):
            try:
                data, _ = decode_image_base64(raw)
                return data
            except ValueError:
                return None
    if fetch_remote and src.lower().startswith(("http://", "https://")) and _is_safe_public_url(src):
        try:
            with httpx.Client(timeout=_REMOTE_TIMEOUT_SECONDS, follow_redirects=True) as client:
                resp = client.get(src, headers={"User-Agent": "AbhibhiStudioImageMatcher/1.0"})
                if resp.status_code == 200 and len(resp.content) <= _MAX_REMOTE_BYTES:
                    ct = (resp.headers.get("content-type") or "").lower()
                    if "image/" in ct or src.lower().split("?", 1)[0].endswith((".png", ".jpg", ".jpeg", ".webp", ".gif")):
                        return resp.content
        except Exception:
            return None
    return None


def match_screenshot_to_template_images(
    query_bytes: bytes,
    files: dict[str, str],
    *,
    fetch_remote: bool = True,
    max_remote: int = 8,
    candidate_images: dict[str, bytes] | None = None,
) -> list[dict[str, Any]]:
    """Rank template images against an uploaded screenshot/crop using dHash + RGB pixel similarity."""
    candidates = discover_template_images(files)
    scored: list[dict[str, Any]] = []
    remote_checked = 0

    for item in candidates:
        src = item["src"]
        allow_fetch = fetch_remote and item["kind"] == "remote" and remote_checked < max_remote
        if allow_fetch and not (candidate_images and src in candidate_images):
            remote_checked += 1
        cand_bytes = _decode_candidate_bytes(src, files, fetch_remote=allow_fetch, candidate_images=candidate_images)
        entry = dict(item)
        if cand_bytes is not None:
            try:
                entry["match_pct"] = image_similarity_score(query_bytes, cand_bytes)
                entry["compared"] = True
            except Exception:
                entry["match_pct"] = None
                entry["compared"] = False
        else:
            entry["match_pct"] = None
            entry["compared"] = False
        scored.append(entry)

    scored.sort(key=lambda x: (-(x["match_pct"] if x["match_pct"] is not None else -1.0), -x["occurrences"], x["label"]))
    return scored


def _parse_image_css_from_prompt(prompt: str) -> list[str]:
    lowered = prompt.lower()
    decls: list[str] = []
    filters: list[str] = []

    if any(w in lowered for w in ("hide", "remove", "invisible")):
        return ["display: none !important;"]
    if any(w in lowered for w in ("circle", "circular", "avatar")):
        decls.append("border-radius: 9999px !important;")
    elif any(w in lowered for w in ("round", "rounded", "pill")):
        radius = "9999px" if "pill" in lowered else "16px"
        decls.append(f"border-radius: {radius} !important;")
    if any(w in lowered for w in ("square", "sharp")):
        decls.append("border-radius: 0px !important;")
    if any(w in lowered for w in ("shadow", "elevat", "glow")):
        decls.append("box-shadow: 0 20px 45px rgba(0,0,0,0.35) !important;")
    if "border" in lowered:
        decls.append("border: 2px solid #10b981 !important;")
    if any(w in lowered for w in ("grayscale", "greyscale", "black and white", "b&w", "monochrome")):
        filters.append("grayscale(100%)")
    if "sepia" in lowered:
        filters.append("sepia(80%)")
    if "blur" in lowered:
        filters.append("blur(4px)")
    if any(w in lowered for w in ("darken", "darker", "dim")):
        filters.append("brightness(0.65)")
    if any(w in lowered for w in ("brighten", "brighter", "lighter")):
        filters.append("brightness(1.2)")
    if "contrast" in lowered:
        filters.append("contrast(1.25)")
    if "invert" in lowered:
        filters.append("invert(100%)")
    if any(w in lowered for w in ("flip", "mirror")):
        decls.append("transform: scaleX(-1) !important;")
    if any(w in lowered for w in ("opacity", "fade", "transparent")):
        decls.append("opacity: 0.75 !important;")
    if "cover" in lowered:
        decls.append("object-fit: cover !important;")
    if "contain" in lowered:
        decls.append("object-fit: contain !important;")
    if filters:
        decls.append(f"filter: {' '.join(filters)} !important;")
    return decls


def _safe_css_attr_token(src: str) -> str:
    base = src.split("?", 1)[0].split("#", 1)[0]
    name = Path(base).name if not src.lower().startswith("data:") else src[:40]
    return re.sub(r'["\\\n\r]', "", name or base)


def build_image_replace_draft(
    files: dict[str, str],
    *,
    target_src: str,
    replacement_data_uri: str | None = None,
    prompt: str = "",
) -> tuple[dict[str, str], dict[str, Any]]:
    """Replace a matched template image across ALL files, or apply prompt-driven CSS edits to it."""
    target = str(target_src or "").strip()
    if not target:
        raise ValueError("Target template image URL or path is required.")

    if replacement_data_uri:
        decoded, mime = decode_image_base64(replacement_data_uri)
        canonical_uri = f"data:{mime};base64," + base64.b64encode(decoded).decode("ascii")
        escaped_target = html_lib.escape(target, quote=True)
        changed: dict[str, str] = {}
        total_replacements = 0
        replaced_files: list[str] = []

        for path, content in files.items():
            if not path.lower().endswith(_TEXT_EXTS):
                continue
            new_content = content
            count = 0
            if target in new_content:
                count += new_content.count(target)
                new_content = new_content.replace(target, canonical_uri)
            if escaped_target != target and escaped_target in new_content:
                count += new_content.count(escaped_target)
                new_content = new_content.replace(escaped_target, canonical_uri)
            if count > 0 and new_content != content:
                changed[path] = new_content
                total_replacements += count
                replaced_files.append(path)

        if not changed:
            raise ValueError(f"Could not find occurrences of '{target[:80]}' in workspace text files.")
        return changed, {
            "action": "replace",
            "target_src": target,
            "replaced_occurrences": total_replacements,
            "replaced_files": replaced_files,
            "replacement_bytes": len(decoded),
            "replacement_mime": mime,
        }

    # Mode B: Prompt-driven styling edit on the matched image
    decls = _parse_image_css_from_prompt(prompt)
    if not decls:
        raise ValueError(
            "Upload a replacement picture OR specify an image edit in the prompt "
            "(e.g. rounded, circle, grayscale, sepia, blur, darken, brighten, shadow, border, flip, hide)."
        )
    token = _safe_css_attr_token(target)
    selector = f'img[src*="{token}"], [style*="{token}"]'
    rule = f"{selector} {{ {' '.join(decls)} }}"
    style_id = re.sub(r"[^a-zA-Z0-9_-]", "-", token)[:32] or "target"
    style_block = f'<style data-studio-edit="vision-img-{style_id}">\n{rule}\n</style>'

    html_path = "index.html" if "index.html" in files else next((p for p in files if p.endswith((".html", ".htm"))), None)
    if not html_path:
        raise ValueError("No HTML file found in workspace to apply image style edit.")
    content = files[html_path]
    existing_re = re.compile(rf'<style[^>]*data-studio-edit="vision-img-{re.escape(style_id)}"[^>]*>[\s\S]*?</style>', flags=re.IGNORECASE)
    if existing_re.search(content):
        new_html = existing_re.sub(lambda _m: style_block, content, count=1)
    elif re.search(r"</head>", content, flags=re.IGNORECASE):
        new_html = re.sub(r"</head>", lambda _m: style_block + "\n</head>", content, count=1, flags=re.IGNORECASE)
    else:
        new_html = style_block + "\n" + content
    return {html_path: new_html}, {
        "action": "style",
        "target_src": target,
        "selector": selector,
        "css_rules": decls,
        "replaced_files": [html_path],
    }
