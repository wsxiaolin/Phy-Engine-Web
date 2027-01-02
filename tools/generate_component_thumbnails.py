#!/usr/bin/env python3
"""Generate the checked-in WebP palette from the repository's offline GLB renders (Pillow)."""
import json
from pathlib import Path
import re

from PIL import Image, ImageChops, ImageDraw

BUILD = Path(__file__).resolve().parents[1] / 'build'
ASSETS = BUILD / 'assets'
OUTPUT = ASSETS / 'thumbnails'
SIZE = (240, 160)
BACKGROUND = (216, 221, 227)  # web/refshot.html


def preview(stem):
    if stem == 'Square_Source':
        # Preserve the existing square-wave symbol from components.js, not the generic board.
        icon = Image.new('RGBA', (640, 480))
        draw = ImageDraw.Draw(icon)
        draw.ellipse((126, 38, 514, 426), outline='#154378', width=20)
        draw.line([(220, 260), (220, 156), (296, 156), (296, 348),
                   (380, 348), (380, 240), (420, 240)], fill='#154378', width=24, joint='curve')
        return icon
    source = BUILD / 'refshot' / (stem + '.png')
    if stem == 'Yes_Gate' and not source.exists():
        # This one refshot only survives as the left panel from tools/compose_pairs.py.
        image = Image.open(BUILD / 'compare' / 'Yes_Gate.png').crop((0, 34, 560, 594))
    else:
        image = Image.open(source)
    image = image.convert('RGB')
    if image.getpixel((0, 0)) != BACKGROUND:
        raise ValueError(f'Unexpected refshot background: {stem}')
    diff = ImageChops.difference(image, Image.new('RGB', image.size, BACKGROUND))
    mask = diff.convert('L').point(lambda v: 255 if v else 0)
    if not mask.getbbox():
        raise ValueError(f'Empty refshot: {stem}')
    image.putalpha(mask)
    return image.crop(mask.getbbox())


def main():
    catalog = json.loads((ASSETS / 'catalog.json').read_text(encoding='utf-8'))
    OUTPUT.mkdir(exist_ok=True)
    for entry in catalog:
        name = entry['glb']
        if not re.fullmatch(r'[A-Za-z0-9_-]+\.glb', name):
            raise ValueError(f'Unsupported GLB name: {name}')
        stem = Path(name).stem
        image = preview(stem)
        image.thumbnail((220, 144), Image.Resampling.LANCZOS)
        canvas = Image.new('RGBA', SIZE)
        canvas.paste(image, ((SIZE[0] - image.width) // 2, (SIZE[1] - image.height) // 2))
        canvas.save(OUTPUT / (stem + '.webp'), quality=90, method=6)
    print(f'Generated {len(catalog)} WebP thumbnails in {OUTPUT}')


if __name__ == '__main__':
    main()
