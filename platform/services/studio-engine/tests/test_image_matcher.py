from __future__ import annotations

import base64
import io

import pytest
from PIL import Image, ImageDraw

from studio_engine.agent.image_matcher import (
    build_image_replace_draft,
    discover_template_images,
    image_similarity_score,
    match_screenshot_to_template_images,
)


def _img_bytes(bg=(20, 40, 80), shape_color=(16, 185, 129), rect=(30, 30, 140, 110)) -> bytes:
    img = Image.new("RGB", (200, 150), bg)
    draw = ImageDraw.Draw(img)
    draw.rectangle(rect, fill=shape_color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_discover_template_images_across_html_css_and_mjs():
    files = {
        "index.html": '<html><body><img src="https://framerusercontent.com/images/hero123.png" alt="Hero banner" /></body></html>',
        "assets/js/main.mjs": 'const hero="https://framerusercontent.com/images/hero123.png";const icon="/assets/images/logo.webp";',
        "styles.css": '.bg { background-image: url("./assets/images/card.jpg"); }',
    }
    found = discover_template_images(files)
    srcs = [f["src"] for f in found]
    assert "https://framerusercontent.com/images/hero123.png" in srcs
    hero = next(f for f in found if "hero123.png" in f["src"])
    assert hero["occurrences"] == 2
    assert hero["alt"] == "Hero banner"
    assert "index.html" in hero["files"] and "assets/js/main.mjs" in hero["files"]


def test_match_screenshot_ranks_correct_template_image_first():
    hero_png = _img_bytes(bg=(10, 20, 50), shape_color=(16, 185, 129), rect=(20, 20, 160, 100))
    other_png = _img_bytes(bg=(240, 240, 240), shape_color=(220, 38, 38), rect=(100, 10, 190, 140))
    files = {
        "index.html": (
            '<img src="https://cdn.example.com/other.png" />'
            '<img src="https://cdn.example.com/hero.png" />'
        )
    }
    assert image_similarity_score(hero_png, hero_png) >= 99.9
    ranked = match_screenshot_to_template_images(
        hero_png,
        files,
        fetch_remote=False,
        candidate_images={
            "https://cdn.example.com/hero.png": hero_png,
            "https://cdn.example.com/other.png": other_png,
        },
    )
    assert ranked[0]["src"] == "https://cdn.example.com/hero.png"
    assert ranked[0]["match_pct"] >= 99.0
    assert ranked[1]["match_pct"] < 60.0


def test_build_image_replace_draft_updates_html_and_mjs_together():
    old_url = "https://framerusercontent.com/images/hero123.png"
    new_png = _img_bytes(bg=(255, 255, 255), shape_color=(56, 189, 248))
    new_uri = "data:image/png;base64," + base64.b64encode(new_png).decode("ascii")
    files = {
        "index.html": f'<html><body><img src="{old_url}" alt="Hero" /></body></html>',
        "assets/js/chunk.mjs": f'export const img = "{old_url}";',
    }
    changed, meta = build_image_replace_draft(files, target_src=old_url, replacement_data_uri=new_uri)
    assert meta["action"] == "replace"
    assert meta["replaced_occurrences"] == 2
    assert set(changed.keys()) == {"index.html", "assets/js/chunk.mjs"}
    assert old_url not in changed["index.html"]
    assert old_url not in changed["assets/js/chunk.mjs"]
    assert "data:image/png;base64," in changed["index.html"]
    assert "data:image/png;base64," in changed["assets/js/chunk.mjs"]


def test_build_image_style_draft_applies_prompt_css():
    url = "https://framerusercontent.com/images/hero123.png"
    files = {"index.html": f'<html><head></head><body><img src="{url}" /></body></html>'}
    changed, meta = build_image_replace_draft(
        files,
        target_src=url,
        prompt="make this image rounded, grayscale, and add a shadow",
    )
    assert meta["action"] == "style"
    assert "index.html" in changed
    html = changed["index.html"]
    assert "border-radius: 16px !important;" in html
    assert "grayscale(100%)" in html
    assert "box-shadow:" in html


def test_build_image_replace_rejects_missing_target_or_empty_prompt():
    files = {"index.html": "<html><head></head><body></body></html>"}
    with pytest.raises(ValueError):
        build_image_replace_draft(files, target_src="https://cdn.example.com/missing.png", prompt="unknown vibe")

