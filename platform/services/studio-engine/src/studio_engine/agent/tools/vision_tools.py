from __future__ import annotations

import colorsys
import hashlib
import re
import uuid
from pathlib import Path
from typing import Any

from bs4 import BeautifulSoup
from PIL import Image, ImageDraw

from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.config import get_settings

_NAMED_COLORS = {
    "black": "#000000", "white": "#ffffff", "red": "#ff0000", "green": "#008000", "blue": "#0000ff",
    "gray": "#808080", "grey": "#808080", "yellow": "#ffff00", "orange": "#ffa500", "purple": "#800080",
    "transparent": None,
}


def parse_color(value: str | None) -> tuple[int, int, int] | None:
    if not value:
        return None
    text = str(value).strip().lower().split("!important")[0].strip()
    if text in _NAMED_COLORS:
        named = _NAMED_COLORS[text]
        if named is None:
            return None
        text = named
    match = re.match(r"^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$", text)
    if match:
        raw = match.group(1)
        if len(raw) == 3:
            raw = "".join(ch * 2 for ch in raw)
        return int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)
    rgb = re.match(r"^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)", text)
    if rgb:
        return max(0, min(255, int(rgb.group(1)))), max(0, min(255, int(rgb.group(2)))), max(0, min(255, int(rgb.group(3))))
    hsl = re.match(r"^hsla?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)%\s*[,\s]\s*(\d+(?:\.\d+)?)%", text)
    if hsl:
        r, g, b = colorsys.hls_to_rgb(float(hsl.group(1)) / 360.0, float(hsl.group(3)) / 100.0, float(hsl.group(2)) / 100.0)
        return int(r * 255), int(g * 255), int(b * 255)
    return None


def luminance(rgb: tuple[int, int, int]) -> float:
    def channel(value: int) -> float:
        c = value / 255.0
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = rgb
    return round(0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b) * 255, 2)


def _relative_luminance(rgb: tuple[int, int, int]) -> float:
    def channel(value: int) -> float:
        c = value / 255.0
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = rgb
    return round((0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)) * 255, 2)


def extract_css(files: dict[str, str]) -> str:
    chunks: list[str] = []
    for path, content in files.items():
        if path.endswith((".css", ".scss", ".sass", ".less")):
            chunks.append(content)
        if path.endswith((".html", ".htm")):
            soup = BeautifulSoup(content, "html.parser")
            for style in soup.find_all("style"):
                chunks.append(style.get_text())
    return "\n".join(chunks)


def _css_rules(css: str) -> list[tuple[str, dict[str, str]]]:
    rules: list[tuple[str, dict[str, str]]] = []
    for match in re.finditer(r"([^{}]+)\{([^{}]*)\}", css, flags=re.DOTALL):
        selectors = [part.strip() for part in match.group(1).split(",")]
        declarations: dict[str, str] = {}
        for declaration in match.group(2).split(";"):
            if ":" in declaration:
                key, value = declaration.split(":", 1)
                declarations[key.strip().lower()] = value.strip()
        for selector in selectors:
            if selector:
                rules.append((selector, declarations))
    return rules


def _resolve_vars(value: str, variables: dict[str, str]) -> str:
    def replace(match: re.Match) -> str:
        name = match.group(1)
        return variables.get(name, match.group(0))
    previous = None
    current = value
    for _ in range(5):
        if current == previous:
            break
        previous = current
        current = re.sub(r"var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[^)]+)?\)", replace, current)
    return current


def computed_theme(files: dict[str, str]) -> dict[str, Any]:
    css = extract_css(files)
    rules = _css_rules(css)
    variables: dict[str, str] = {}
    body_bg = None
    header_bg = None
    text_color = None
    for selector, declarations in rules:
        if selector in (":root", "html"):
            for key, value in declarations.items():
                if key.startswith("--"):
                    variables[key] = value
        lowered = selector.lower()
        background = declarations.get("background-color") or declarations.get("background")
        if "body" in lowered and background:
            body_bg = _resolve_vars(background, variables)
        if ("header" in lowered or "navbar" in lowered or ".nav" in lowered or lowered == "nav") and background:
            header_bg = _resolve_vars(background, variables)
        if "body" in lowered and declarations.get("color"):
            text_color = _resolve_vars(declarations["color"], variables)
    if header_bg is None and "--header-bg" in variables:
        header_bg = _resolve_vars("var(--header-bg)", variables)
    if body_bg is None and "--bg" in variables:
        body_bg = _resolve_vars("var(--bg)", variables)
    if body_bg is None and "--background" in variables:
        body_bg = _resolve_vars("var(--background)", variables)
    return {
        "body_background": parse_color(body_bg) or (255, 255, 255),
        "header_background": parse_color(header_bg) or parse_color(body_bg) or (255, 255, 255),
        "text_color": parse_color(text_color) or (17, 17, 17),
        "variables": variables,
        "css": css,
    }


def _render_local_image(files: dict[str, str], viewport: str = "desktop", full_page: bool = False) -> Image.Image:
    width = 1280 if viewport == "desktop" else 834 if viewport == "tablet" else 375
    height = 720 if viewport == "desktop" else 1112 if viewport == "tablet" else 812
    theme = computed_theme(files)
    image = Image.new("RGB", (width, height), theme["body_background"])
    draw = ImageDraw.Draw(image)
    header_height = min(height // 6, 88)
    draw.rectangle([0, 0, width, header_height], fill=theme["header_background"])
    text = theme["text_color"]
    if sum(text) < 200:
        text = (245, 245, 245)
    html = files.get("index.html", "")
    soup = BeautifulSoup(html, "html.parser")
    lines: list[str] = []
    for heading in soup.find_all(["h1", "h2", "p", "a", "button"])[:12]:
        value = heading.get_text(" ", strip=True)
        if value and value not in lines:
            lines.append(value[:60])
    y = header_height + 28
    for index, line in enumerate(lines):
        draw.text((28, y), line, fill=text if index == 0 or theme["body_background"] == (255, 255, 255) else text)
        y += 34 if index == 0 else 24
        if y > height - 20:
            break
    if "form" in html:
        draw.rectangle([28, min(y + 8, height - 80), min(width - 28, 340), min(y + 48, height - 40)], outline=text, width=2)
    return image


async def tool_screenshot_preview(runtime: ToolRuntime, viewport: str = "desktop", full_page: bool = False) -> dict:
    viewport = viewport if viewport in ("desktop", "mobile", "tablet") else "desktop"
    settings = get_settings()
    screenshot_dir = settings.storage_path / "screenshots"
    screenshot_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{runtime.workspace_id[:12]}_{viewport}_{uuid.uuid4().hex[:10]}.png"
    target = screenshot_dir / filename
    engine = "local-dom-renderer"
    width = 1280 if viewport == "desktop" else 834 if viewport == "tablet" else 375
    height = 720 if viewport == "desktop" else 1112 if viewport == "tablet" else 812
    if settings.allow_playwright:
        try:
            from playwright.async_api import async_playwright  # type: ignore
            html = runtime.files.get("index.html", "<html></html>")
            async with async_playwright() as playwright:
                browser = await playwright.chromium.launch(headless=True)
                page = await browser.new_page(viewport={"width": width, "height": height})
                await page.set_content(html)
                await page.screenshot(path=str(target), full_page=full_page)
                await browser.close()
            engine = "playwright"
        except Exception:
            engine = "local-dom-renderer"
    if engine != "playwright":
        image = _render_local_image(runtime.files, viewport, full_page)
        image.save(target, format="PNG")
    size = target.stat().st_size
    runtime.screenshots.append(str(target))
    runtime.metadata["last_screenshot"] = str(target)
    runtime.metadata["screenshot_viewport"] = viewport
    return {"ok": True, "image_url": f"/api/studio/preview/screenshot/{filename}", "path": str(target), "width": width, "height": height, "bytes": size, "engine": engine, "viewport": viewport}


def tool_inspect_dom(runtime: ToolRuntime, selector: str | None = None) -> dict:
    html = runtime.files.get("index.html", "")
    soup = BeautifulSoup(html, "html.parser")
    theme = computed_theme(runtime.files)
    nodes = []
    try:
        selected = soup.select(selector)[:100] if selector else soup.find_all(["header", "nav", "main", "section", "h1", "h2", "a", "button", "form", "footer", "input"])[:100]
    except Exception:
        selected = []
    for node in selected:
        if not getattr(node, "name", None):
            continue
        style = node.get("style", "") or ""
        background = None
        for declaration in style.split(";"):
            if "background" in declaration and ":" in declaration:
                background = declaration.split(":", 1)[1].strip()
        computed_bg = parse_color(background) if background else (theme["header_background"] if node.name == "header" else theme["body_background"])
        nodes.append({
            "tag": node.name,
            "id": node.get("id"),
            "classes": node.get("class", []),
            "text": node.get_text(" ", strip=True)[:240],
            "computed_styles": {"background-color": f"rgb{computed_bg}" if computed_bg else None, "color": node.get("style", "")[:120]},
            "href": node.get("href") if node.name == "a" else None,
        })
    title = soup.title.get_text(strip=True) if soup.title else ""
    return {"ok": True, "title": title, "elements": nodes, "count": len(nodes)}


def _sample_region(image: Image.Image, x: int, y: int, w: int, h: int) -> dict:
    width, height = image.size
    left, top = max(0, min(width - 1, int(x))), max(0, min(height - 1, int(y)))
    right, bottom = max(left + 1, min(width, left + max(1, int(w)))), max(top + 1, min(height, top + max(1, int(h))))
    crop = image.crop((left, top, right, bottom))
    pixels = list(crop.get_flattened_data()) if hasattr(crop, "get_flattened_data") else list(crop.getdata())
    if not pixels:
        return {"avg_rgb": [0, 0, 0], "dominant_color": "#000000", "luminance": 0.0}
    r = sum(p[0] for p in pixels) // len(pixels)
    g = sum(p[1] for p in pixels) // len(pixels)
    b = sum(p[2] for p in pixels) // len(pixels)
    counts: dict[tuple[int, int, int], int] = {}
    for pixel in pixels[:: max(1, len(pixels) // 500)]:
        key = (pixel[0] // 8 * 8, pixel[1] // 8 * 8, pixel[2] // 8 * 8)
        counts[key] = counts.get(key, 0) + 1
    dominant = max(counts.items(), key=lambda item: item[1])[0] if counts else (r, g, b)
    return {"avg_rgb": [r, g, b], "dominant_color": "#%02x%02x%02x" % dominant, "luminance": _relative_luminance((r, g, b))}


def tool_pixel_sample(runtime: ToolRuntime, regions: list[dict] | None = None) -> dict:
    path = runtime.metadata.get("last_screenshot")
    if not path or not Path(path).exists():
        # Synchronous render for direct tool invocation; avoids requiring screenshot first.
        image = _render_local_image(runtime.files, runtime.metadata.get("screenshot_viewport", "desktop"))
        settings = get_settings()
        screenshot_dir = settings.storage_path / "screenshots"
        screenshot_dir.mkdir(parents=True, exist_ok=True)
        target = screenshot_dir / f"{runtime.workspace_id[:12]}_pixel_{uuid.uuid4().hex[:8]}.png"
        image.save(target, format="PNG")
        path = str(target)
        runtime.metadata["last_screenshot"] = path
        runtime.screenshots.append(path)
    image = Image.open(path).convert("RGB")
    regions = regions or [{"name": "header", "x": 0, "y": 0, "w": image.size[0], "h": 80}]
    samples = []
    for region in regions:
        if isinstance(region, str):
            region = {"name": region, "x": 0, "y": 0 if region == "header" else image.size[1], "w": image.size[0], "h": 80 if region == "header" else image.size[1]}
        name = region.get("name") or region.get("selector") or "region"
        if name == "header" and "x" not in region:
            x, y, w, h = 0, 0, image.size[0], 80
        elif name in ("background", "body") and "x" not in region:
            x, y, w, h = 0, 0, image.size[0], image.size[1]
        else:
            x, y, w, h = int(region.get("x", 0)), int(region.get("y", 0)), int(region.get("w", region.get("width", image.size[0]))), int(region.get("h", region.get("height", image.size[1])))
        sample = _sample_region(image, x, y, w, h)
        sample["region"] = name
        sample["box"] = {"x": x, "y": y, "w": w, "h": h}
        samples.append(sample)
    return {"ok": True, "samples": samples, "path": path, "image_size": list(image.size)}
