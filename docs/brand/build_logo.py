"""Cut the RealtyVA logo PNG into web assets, with dark-background variants.

usage (needs Pillow and numpy):
    python3 build_logo.py realtyva-logo-original.png OUT_DIR
then copy OUT_DIR/brand/* to frontend/public/brand/ and the favicon and icon
files in OUT_DIR to frontend/public/.

The "-on-dark" files turn the logo's navy near-white and keep its teal, so the
logo reads on the dark theme. Favicons put that version on a navy tile, which
reads on both light and dark browser tab bars.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SRC, OUT = Path(sys.argv[1]), Path(sys.argv[2])
(OUT / "brand").mkdir(parents=True, exist_ok=True)

LIGHT_INK = np.array([241, 245, 249], dtype=float)  # slate-100, replaces navy on dark backgrounds
TEAL_REF = np.array([0, 176, 162], dtype=float)  # the logo's teal, used where navy blends into teal


def load_clean(path: Path) -> np.ndarray:
    im = Image.open(path).convert("RGBA")
    a = np.array(im).astype(float)
    alpha = a[..., 3]
    # Drop the faint haze left by background removal: near-invisible pixels and
    # specks that are not next to any solid part of the logo.
    solid = Image.fromarray(((alpha > 128) * 255).astype(np.uint8))
    near = np.array(solid.filter(ImageFilter.MaxFilter(9))) > 0
    alpha[(alpha <= 12) | ~near] = 0
    a[..., 3] = alpha
    return a


def to_dark(a: np.ndarray) -> np.ndarray:
    """Navy parts become light ink, teal stays teal, the navy-to-teal gradient blends between them."""
    out = a.copy()
    rgb = a[..., :3]
    g = rgb[..., 1]
    t = np.clip((g - 55) / (135 - 55), 0, 1)[..., None]
    # Fully teal pixels keep their own shade, lifted a touch so the darkest teal still reads on near-black.
    lift = np.maximum(1.0, 150 / np.maximum(g, 1))[..., None]
    teal = np.where(g[..., None] >= 135, np.clip(rgb * lift, 0, 255), TEAL_REF)
    out[..., :3] = (1 - t) * LIGHT_INK + t * teal
    return out


def img(a: np.ndarray) -> Image.Image:
    return Image.fromarray(np.clip(a, 0, 255).round().astype(np.uint8))


def crop(a: np.ndarray, x0, y0, x1, y1) -> np.ndarray:
    return a[y0:y1, x0:x1].copy()


def trim(a: np.ndarray) -> np.ndarray:
    ys, xs = np.nonzero(a[..., 3] > 0)
    return a[ys.min(): ys.max() + 1, xs.min(): xs.max() + 1]


def resize(im: Image.Image, w: int, h: int) -> Image.Image:
    # Premultiply so transparent pixels do not bleed colour into the edges.
    return im.convert("RGBa").resize((w, h), Image.LANCZOS).convert("RGBA")


def fit_h(im: Image.Image, h: int) -> Image.Image:
    return resize(im, round(im.width * h / im.height), h)


def fit_w(im: Image.Image, w: int) -> Image.Image:
    return resize(im, w, round(im.height * w / im.width))


def pad(im: Image.Image, px: int) -> Image.Image:
    c = Image.new("RGBA", (im.width + 2 * px, im.height + 2 * px), (0, 0, 0, 0))
    c.paste(im, (px, px), im)
    return c


def save(im: Image.Image, name: str):
    p = OUT / name
    im.save(p, optimize=True)
    print(f"{name:36s} {im.width}x{im.height}  {p.stat().st_size // 1024} KB")


NAVY = (2, 30, 64, 255)  # the logo's navy, #021E40


def tile_icon(mark_dark: np.ndarray, size: int, inset: float, radius: float | None) -> Image.Image:
    """The mark (light-on-dark version) on a navy tile. radius=None gives a full square (Apple touch icon)."""
    S = 1024
    c = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    m = Image.new("L", (S, S), 0)
    d = ImageDraw.Draw(m)
    if radius is None:
        d.rectangle((0, 0, S - 1, S - 1), fill=255)
    else:
        d.rounded_rectangle((0, 0, S - 1, S - 1), radius=int(S * radius), fill=255)
    c.paste(Image.new("RGBA", (S, S), NAVY), (0, 0), m)
    mk = img(mark_dark)
    box = int(S * (1 - 2 * inset))
    w, h = box, round(mk.height * box / mk.width)
    if h > box:
        h, w = box, round(mk.width * box / mk.height)
    c.alpha_composite(resize(mk, w, h), ((S - w) // 2, (S - h) // 2))
    return resize(c, size, size)


def save_web(im: Image.Image, name: str):
    p = OUT / name
    im.save(p, quality=90, alpha_quality=100, method=6)
    print(f"{name:36s} {im.width}x{im.height}  {p.stat().st_size // 1024} KB")


src = load_clean(SRC)
variants = {"": src, "-on-dark": to_dark(src)}
parts = {}

for suffix, a in variants.items():
    full = trim(crop(a, 80, 140, 2100, 570))
    mark = trim(crop(a, 80, 140, 600, 530))
    word = trim(crop(a, 700, 180, 2100, 478))
    parts[suffix] = mark

    # Full logo with the tagline: footer and sign-in pages.
    save_web(pad(fit_w(img(full), 960), 2), f"brand/realtyva-logo{suffix}.webp")

    # Compact logo: mark + "RealtyVA" with no divider or tagline, for headers where the tagline would be
    # unreadable. The wordmark's cap height is centred on the mark; the y's descender hangs below.
    mh, mw = mark.shape[:2]
    wh, ww = word.shape[:2]
    gap = 96
    cap_h = 228  # R top to baseline, measured on the source
    top = round((mh - cap_h) / 2)
    H = max(mh, top + wh)
    canvas = np.zeros((H, mw + gap + ww, 4))
    canvas[0:mh, 0:mw] = mark
    canvas[top: top + wh, mw + gap: mw + gap + ww] = word
    compact = img(canvas)
    save_web(pad(fit_h(compact, 144), 2), f"brand/realtyva-logo-compact{suffix}.webp")
    if suffix == "":
        # Emails: PNG (Outlook cannot show WebP), shown 32px tall, so 3x.
        save(pad(fit_h(compact, 96), 1), "brand/realtyva-logo-email.png")

    # Mark alone, square: the collapsed sidebar.
    side = max(mh, mw)
    sq = np.zeros((side, side, 4))
    sq[(side - mh) // 2: (side - mh) // 2 + mh, (side - mw) // 2: (side - mw) // 2 + mw] = mark
    save_web(resize(img(sq), 256, 256), f"brand/realtyva-mark{suffix}.webp")

# Browser and home-screen icons: the light-on-dark mark on a navy tile reads on light and dark tab bars.
md = parts["-on-dark"]
save(tile_icon(md, 16, 0.08, 0.2), "favicon-16x16.png")
save(tile_icon(md, 32, 0.12, 0.22), "favicon-32x32.png")
save(tile_icon(md, 180, 0.17, None), "apple-touch-icon.png")
save(tile_icon(md, 192, 0.17, 0.22), "icon-192.png")
save(tile_icon(md, 512, 0.17, 0.22), "icon-512.png")
ico = [tile_icon(md, 16, 0.08, 0.2), tile_icon(md, 32, 0.12, 0.22), tile_icon(md, 48, 0.13, 0.22)]
ico[-1].save(OUT / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)], append_images=ico[:-1])
print("favicon.ico", (OUT / "favicon.ico").stat().st_size // 1024, "KB")
