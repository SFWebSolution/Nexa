#!/usr/bin/env python3
"""
Generate the social share card (og:image) for Nexa.

Why SQUARE: this link gets posted to WhatsApp Status, which is a tall/square
canvas. A 1.91:1 landscape banner renders there as a thin strip with a tiny
logo -- the mark was only ~70px on a phone. A 1:1, logo-dominant card renders
large in Status, in WhatsApp chat, and as a Slack/iMessage thumbnail.

The composition stays inside a centre band so the 1.91:1 crops used by Facebook
and X still show the whole logo mark (the logo art has ~20% built-in padding,
so a small trim of the tile never touches the mark itself).

Output: social-preview.jpg, 1200x1200, ~57 KB. JPEG rather than PNG because a
dark gradient is pathological for PNG: the same card was 296 KB as PNG (over
WhatsApp's ~300 KB preview budget) versus 57 KB as JPEG q90, and JPEG measured
CLOSER to the source than any 256-colour PNG quantisation.

Usage: python3 scripts/make-social-preview.py
Requires: Pillow. Brand fonts are fetched to /tmp on first run.
"""
import os
import subprocess
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "social-preview.jpg")
LOGO = os.path.join(ROOT, "icon-512.png")

W, H = 1200, 1200
FONT_DIR = "/tmp/nexafonts"

BG_TOP = (8, 14, 32)
BG_BOTTOM = (3, 6, 18)
ACCENT = (29, 107, 243)
ACCENT_2 = (0, 170, 235)
INK = (255, 255, 255)

SAFE_W = int(W * 0.62)

FONTS = {
    "name": ("Sora_wght_800.ttf", "Sora:wght@800"),
}
FALLBACK = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def fetch_fonts():
    os.makedirs(FONT_DIR, exist_ok=True)
    ua = "Mozilla/5.0 (X11; Linux x86_64)"
    for fname, family in FONTS.values():
        path = os.path.join(FONT_DIR, fname)
        if os.path.exists(path):
            continue
        css = subprocess.run(
            ["curl", "-s", "-A", ua,
             "https://fonts.googleapis.com/css2?family=%s&display=swap" % family],
            capture_output=True, text=True).stdout
        url = ""
        for line in css.splitlines():
            if "fonts.gstatic.com" in line:
                url = line.split("url(")[1].split(")")[0]
                break
        if not url:
            print("  ! could not resolve %s, using fallback" % family)
            continue
        subprocess.run(["curl", "-s", url, "-o", path], check=False)
        print("  fetched", fname)


def load_font(key, size):
    path = os.path.join(FONT_DIR, FONTS[key][0])
    if os.path.exists(path):
        try:
            return ImageFont.truetype(path, size)
        except Exception:
            pass
    return ImageFont.truetype(FALLBACK, size)


def gradient(size, top, bottom):
    w, h = size
    strip = Image.new("RGB", (1, h))
    d = ImageDraw.Draw(strip)
    for y in range(h):
        f = y / max(1, h - 1)
        d.point((0, y), tuple(int(top[i] + (bottom[i] - top[i]) * f) for i in range(3)))
    return strip.resize((w, h), Image.BILINEAR)


def radial_glow(size, center, radius, color, strength=100):
    layer = Image.new("RGB", size, (0, 0, 0))
    d = ImageDraw.Draw(layer)
    steps = 44
    for i in range(steps, 0, -1):
        f = i / steps
        r = int(radius * f)
        a = int(strength * (1 - f) ** 2)
        d.ellipse([center[0] - r, center[1] - r, center[0] + r, center[1] + r],
                  fill=tuple(int(c * a / 255) for c in color))
    return layer.filter(ImageFilter.GaussianBlur(radius * 0.16))


def rounded_logo(path, size, radius_ratio=0.225):
    src = Image.open(path).convert("RGBA").resize((size, size), Image.LANCZOS)
    radius = int(size * radius_ratio)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(src, (0, 0), mask)

    rim = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(rim).rounded_rectangle(
        [0, 0, size - 1, size - 1], radius=radius,
        outline=(255, 255, 255, 96), width=max(2, size // 140))
    return Image.alpha_composite(out, rim)


def draw_centered(draw, text, y, fnt, fill, max_width):
    size = fnt.size
    while size > 12:
        f = ImageFont.truetype(fnt.path, size)
        if draw.textbbox((0, 0), text, font=f)[2] <= max_width:
            break
        size -= 2
    f = ImageFont.truetype(fnt.path, size)
    box = draw.textbbox((0, 0), text, font=f)
    draw.text(((W - (box[2] - box[0])) / 2, y), text, font=f, fill=fill)
    return box[3] - box[1]


def main():
    print("Nexa social preview (square)")
    fetch_fonts()

    img = gradient((W, H), BG_TOP, BG_BOTTOM)
    glow = radial_glow((W, H), (W // 2, 495), 470, ACCENT_2, 120)
    img = ImageChops.screen(img, glow)
    draw = ImageDraw.Draw(img)

    # The logo dominates -- that is the point of the square layout.
    logo_size = 560
    logo_y = 215
    logo = rounded_logo(LOGO, logo_size)
    img.paste(logo, ((W - logo_size) // 2, logo_y), logo)
    draw = ImageDraw.Draw(img)

    name_font = load_font("name", 112)
    name_y = logo_y + logo_size + 40
    name_h = draw_centered(draw, "Nexa", name_y, name_font, INK, SAFE_W)

    bar_w, bar_h = 130, 8
    bar_y = name_y + name_h + 34
    draw.rounded_rectangle(
        [(W - bar_w) // 2, bar_y, (W + bar_w) // 2, bar_y + bar_h],
        radius=bar_h // 2, fill=ACCENT)

    img.save(OUT, "JPEG", quality=90, optimize=True, progressive=True)
    kb = os.path.getsize(OUT) / 1024
    print("  wrote %s (%dx%d, %.0f KB)" % (OUT, W, H, kb))
    if kb > 300:
        print("  ! over WhatsApp's ~300 KB preview budget")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
