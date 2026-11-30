"""Draws the Blush logo: app.ico, assets/logo.png, assets/social.png.

Run: python tools/make-logo.py   (needs Pillow)
Three soft colour petals mixed like light on a dark plum tile, with a small spark.
"""
import math
import os

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SS = 4  # supersampling for smooth edges


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def tile(size):
    """The rounded plum tile with a diagonal gradient."""
    s = size * SS
    grad = Image.new('RGBA', (s, s))
    top, bottom = (74, 22, 58, 255), (24, 8, 22, 255)
    d = ImageDraw.Draw(grad)
    for i in range(2 * s):
        c = lerp(top, bottom, i / (2 * s))
        d.line([(i, 0), (0, i)], fill=c, width=2)
    mask = Image.new('L', (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.23), fill=255)
    out = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    out.paste(grad, (0, 0), mask)
    return out, mask


def petal(s, cx, cy, r, color):
    """One soft glowing disc."""
    layer = Image.new('RGB', (s, s), (0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=color)
    glow = layer.filter(ImageFilter.GaussianBlur(r * 0.35))
    return ImageChops.add(ImageChops.multiply(glow, Image.new('RGB', (s, s), (110, 110, 110))), layer)


def spark(d, cx, cy, r, fill):
    """A four-point twinkle."""
    pts = []
    for k in range(8):
        a = math.pi / 4 * k - math.pi / 2
        rr = r if k % 2 == 0 else r * 0.22
        pts.append((cx + rr * math.cos(a), cy + rr * math.sin(a)))
    d.polygon(pts, fill=fill)


def logo(size):
    base, mask = tile(size)
    s = size * SS
    c = s / 2
    r = s * 0.205
    off = s * 0.115
    colors = [(255, 70, 160), (150, 90, 255), (255, 140, 110)]
    light = Image.new('RGB', (s, s), (0, 0, 0))
    for k, col in enumerate(colors):
        a = -math.pi / 2 + k * 2 * math.pi / 3
        light = ImageChops.screen(light, petal(s, c + off * math.cos(a), c + 0.02 * s + off * math.sin(a), r, col))
    # light over the tile: screen blend, clipped to the tile
    rgb = ImageChops.screen(base.convert('RGB'), light)
    out = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    out.paste(rgb, (0, 0), mask)
    d = ImageDraw.Draw(out)
    spark(d, s * 0.76, s * 0.235, s * 0.085, (255, 244, 250, 255))
    spark(d, s * 0.83, s * 0.37, s * 0.035, (255, 225, 240, 230))
    # a thin inner highlight on the tile edge
    edge = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(edge).rounded_rectangle([SS, SS, s - 1 - SS, s - 1 - SS], radius=int(s * 0.23), outline=(255, 150, 200, 60), width=max(1, int(s * 0.006)))
    out = Image.alpha_composite(out, edge)
    return out.resize((size, size), Image.LANCZOS)


def social():
    w, h = 1280, 640
    img = Image.new('RGBA', (w, h), (20, 7, 18, 255))
    d = ImageDraw.Draw(img)
    for y in range(h):
        d.line([(0, y), (w, y)], fill=lerp((44, 12, 36, 255), (16, 6, 14, 255), y / h))
    glow = Image.new('RGB', (w, h), (0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([120, 60, 700, 640], fill=(120, 20, 80))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    img = ImageChops.screen(img.convert('RGB'), glow).convert('RGBA')
    img.alpha_composite(logo(300), (120, 170))
    d = ImageDraw.Draw(img)
    try:
        big = ImageFont.truetype('segoeuib.ttf', 132)
        small = ImageFont.truetype('segoeui.ttf', 34)
    except OSError:
        big = small = ImageFont.load_default()
    d.text((480, 190), 'Blush', font=big, fill=(255, 236, 246))
    d.text((486, 360), 'Themes, animations and handy mods', font=small, fill=(246, 180, 214))
    d.text((486, 406), 'for Claude Code and the Claude desktop app', font=small, fill=(246, 180, 214))
    return img


if __name__ == '__main__':
    os.makedirs(os.path.join(ROOT, 'assets'), exist_ok=True)
    big = logo(512)
    big.save(os.path.join(ROOT, 'assets', 'logo.png'))
    logo(256).save(os.path.join(ROOT, 'app.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    social().save(os.path.join(ROOT, 'assets', 'social.png'))
    print('logo written')
