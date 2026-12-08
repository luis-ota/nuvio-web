#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Generate Nuvio Web PWA icons (180 apple-touch, 192, 512).

Design: full-bleed near-black square (maskable-safe: glyph lives in the
center 60%), single lime stroke forming an "N".
Run: uv run scripts/make_icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

BG = (11, 11, 15)
FG = (232, 255, 71)
OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "icons"
SIZES = {"apple-touch-icon.png": 180, "icon-192.png": 192, "icon-512.png": 512}


def make(size: int) -> Image.Image:
    img = Image.new("RGB", (size, size), BG)
    draw = ImageDraw.Draw(img)
    x0, x1 = size * 0.34, size * 0.66
    y0, y1 = size * 0.30, size * 0.70
    width = max(4, int(size * 0.105))
    points = [(x0, y1), (x0, y0), (x1, y1), (x1, y0)]
    draw.line(points, fill=FG, width=width, joint="curve")
    # round caps
    r = width / 2
    for x, y in points:
        draw.ellipse([x - r, y - r, x + r, y + r], fill=FG)
    return img


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, size in SIZES.items():
        path = OUT_DIR / name
        make(size).save(path, optimize=True)
        print(f"wrote {path} ({size}x{size})")


if __name__ == "__main__":
    main()
