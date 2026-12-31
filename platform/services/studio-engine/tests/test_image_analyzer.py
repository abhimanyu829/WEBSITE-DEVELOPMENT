from __future__ import annotations

import base64
import io

import pytest
from PIL import Image, ImageDraw

from studio_engine.agent.image_analyzer import (
    analyze_image_bytes,
    build_visual_apply_draft,
    compare_pixels,
    decode_image_base64,
    render_workspace_png_bytes,
    sanitize_upload_filename,
    validate_content_files,
)


def _make_png(width: int = 320, height: int = 180, *, header=(11, 18, 32), body=(15, 23, 42), accent=(16, 185, 129)) -> bytes:
    img = Image.new("RGB", (width, height), body)
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, width, int(height * 0.14)], fill=header)
    draw.rectangle([20, 40, 120, 70], fill=accent)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_decode_image_base64_data_uri_and_reject_invalid():
    raw = _make_png(64, 64)
    uri = "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
    decoded, mime = decode_image_base64(uri)
    assert decoded == raw
    assert mime == "image/png"

    with pytest.raises(ValueError):
        decode_image_base64("data:image/png;base64,not-valid!!!")
    with pytest.raises(ValueError):
        decode_image_base64(base64.b64encode(b"<html>not an image</html>").decode("ascii"))


def test_analyze_image_extracts_dark_theme_and_regions():
    raw = _make_png(320, 180, header=(11, 18, 32), body=(15, 23, 42), accent=(16, 185, 129))
    info = analyze_image_bytes(raw)
    assert info["theme"] == "dark"
    assert info["width"] == 320 and info["height"] == 180
    assert info["orientation"] == "landscape"
    assert len(info["palette"]) >= 2
    assert info["regions"]["header"]["luminance"] < 50
    assert info["regions"]["body"]["luminance"] < 60


def test_compare_pixels_identical_vs_inverted_and_heatmap():
    dark = _make_png(320, 180, header=(10, 10, 10), body=(15, 15, 15), accent=(16, 185, 129))
    light = _make_png(320, 180, header=(250, 250, 250), body=(255, 255, 255), accent=(239, 68, 68))

    same = compare_pixels(dark, dark)
    assert same["similarity"] >= 99.9
    assert same["changed_pixel_pct"] == 0.0
    assert len(same["region_scores"]) == 9
    assert same["diff_image_base64"].startswith("data:image/png;base64,")

    diff = compare_pixels(dark, light)
    assert diff["similarity"] < 20.0
    assert diff["changed_pixel_pct"] > 90.0
    assert diff["target_theme"] == "dark"
    assert diff["current_theme"] == "light"


def test_apply_visual_draft_improves_pixel_similarity_and_adds_content_file():
    target_png = _make_png(320, 180, header=(8, 24, 40), body=(8, 24, 40), accent=(16, 185, 129))
    files = {
        "index.html": "<!doctype html><html><head><title>Test</title><style>body{background:#ffffff;color:#111111;}</style></head><body><header>Brand</header><main><h1>Hello</h1></main></body></html>"
    }
    before_png = render_workspace_png_bytes(files)
    before = compare_pixels(target_png, before_png)

    analysis = analyze_image_bytes(target_png)
    uploads = validate_content_files([{"name": "../about-copy.md", "content": "# About\nReal uploaded copy."}])
    assert uploads[0][0] == "assets/uploads/about-copy.md"

    changes, applied_colors = build_visual_apply_draft(
        files,
        pixel_analysis=analysis,
        apply_header=True,
        apply_background=True,
        apply_accent=True,
        content_files=uploads,
    )
    assert "index.html" in changes
    assert 'data-studio-edit="vision"' in changes["index.html"]
    assert "assets/uploads/about-copy.md" in changes
    assert applied_colors["background"].startswith("#")

    merged = {**files, **changes}
    after_png = render_workspace_png_bytes(merged)
    after = compare_pixels(target_png, after_png)
    assert after["similarity"] > before["similarity"] + 50.0


def test_content_file_security_blocks_env_and_secrets():
    with pytest.raises(ValueError):
        sanitize_upload_filename(".env.production")
    with pytest.raises(ValueError):
        sanitize_upload_filename("evil.exe")
    with pytest.raises(ValueError):
        validate_content_files([{"name": "keys.txt", "content": "OPENAI_API_KEY=sk-1234567890abcdefghijklmnop"}])

