"""Export the Lotus sample artwork from verified Fraunces and Poppins font inputs."""

import argparse
from io import BytesIO
from pathlib import Path

import cairosvg
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from PIL import Image, PngImagePlugin
from pypdf import PdfReader, PdfWriter
from pypdf.generic import NumberObject

DPI = 300
PLUM = "#54244E"
IVORY = "#F7F0E2"
LAVENDER = "#A17CBE"


def text_line(font, text, center, baseline, size, width, spacing=0):
    glyphs = font.getGlyphSet()
    names = [font.getBestCmap()[ord(character)] for character in text]
    em = font["head"].unitsPerEm
    advances = [glyphs[name].width + spacing * em for name in names]
    advance = sum(advances) - spacing * em
    scale = min(size / em, width / advance)
    point = center - (advance * scale / 2)
    drawing = []
    for name, step in zip(names, advances):
        pen = SVGPathPen(glyphs)
        glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, point, baseline)))
        if path := pen.getCommands():
            drawing.append(f'<path d="{path}"/>')
        point += step * scale
    return "\n".join(drawing)


def lines(font, text, width, baselines, size, space, spacing=0):
    return "\n".join(
        text_line(font, line, width / 2, baseline, size, space, spacing)
        for line, baseline in zip(text, baselines)
    )


def cap_line(font, words, center, baseline):
    glyphs = font.getGlyphSet()
    cmap = font.getBestCmap()
    scale = 148 / font["head"].unitsPerEm
    point = 0
    placements = []
    for word in words.split():
        for character in word:
            glyph = glyphs[cmap[ord(character)]]
            bounds = BoundsPen(glyphs)
            glyph.draw(bounds)
            left, _, right, _ = bounds.bounds
            placements.append((glyph, point - left * scale))
            end = point + (right - left) * scale
            point = end + 82
        point = end + 128

    offset = center - end / 2
    paths = []
    for glyph, x in placements:
        path = SVGPathPen(glyphs)
        glyph.draw(TransformPen(path, (scale, 0, 0, -scale, x + offset, baseline)))
        paths.append(f'<path d="{path.getCommands()}"/>')
    return "\n".join(paths)


def artwork(width, height, title, layer, color, background=""):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{width / DPI:g}in" height="{height / DPI:g}in" viewBox="0 0 {width} {height}">
<title>{title}</title>
{background}
<g fill="{color}">
{layer}
</g>
</svg>
'''


def save(name, design, width, height, directory):
    (directory / f"{name}.svg").write_text(design, encoding="utf-8")
    rendered = cairosvg.svg2png(bytestring=design.encode(), output_width=width, output_height=height)
    with Image.open(BytesIO(rendered)) as image:
        profile = PngImagePlugin.PngInfo()
        profile.add(b"sRGB", b"\x00")
        image.save(directory / f"{name}.png", dpi=(DPI, DPI), pnginfo=profile)


def save_black_plate(design, path):
    source = PdfReader(BytesIO(cairosvg.svg2pdf(bytestring=design.encode())))
    writer = PdfWriter()
    page = writer.add_page(source.pages[0])
    content = page.get_contents()
    colors = [(index, operands, operator) for index, (operands, operator) in enumerate(content.operations)
              if operator in {b"rg", b"RG", b"g", b"G", b"k", b"K", b"sc", b"SC", b"scn", b"SCN"}]
    if len(colors) != 1:
        raise ValueError("Expected exactly one fill color in the tee artwork")
    index, operands, operator = colors[0]
    if operator != b"rg" or operands != [0, 0, 0]:
        raise ValueError("Expected a solid black RGB fill before plate conversion")
    content.operations[index] = ([NumberObject(value) for value in (0, 0, 0, 1)], b"k")
    page.replace_contents(content)
    page.compress_content_streams()
    writer.write(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fraunces", required=True, type=Path)
    parser.add_argument("--poppins", required=True, type=Path)
    parser.add_argument("--output", type=Path, default=Path(__file__).parent / "downloads")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    serif = instantiateVariableFont(TTFont(args.fraunces), {"SOFT": 15, "WONK": 1, "opsz": 68, "wght": 780})
    embroidery = TTFont(args.poppins)
    money = ("Money is", "what we", "make it.")

    tee_width, tee_height = 3150, 2160
    tee = lines(serif, money, tee_width, (690, 1300, 1910), 850, 2800, -0.035)
    save("lotus-tee", artwork(tee_width, tee_height, "Money is what we make it.", tee, PLUM),
         tee_width, tee_height, args.output)
    separation = artwork(tee_width, tee_height, "Lotus tee one ink separation", tee, "#000000")
    save_black_plate(separation, args.output / "lotus-tee-one-ink.pdf")

    cap_width, cap_height = 1650, 600
    cap = "\n".join(cap_line(embroidery, text, cap_width / 2, baseline)
                    for text, baseline in (("WE DECIDE", 160), ("WHAT", 350), ("COUNTS", 540)))
    save("lotus-cap", artwork(cap_width, cap_height, "We decide what counts.", cap, IVORY),
         cap_width, cap_height, args.output)

    mug_width, mug_height = 900, 720
    mug = lines(serif, money, mug_width, (227, 407, 587), 242, 824, -0.035)
    save("lotus-mug", artwork(mug_width, mug_height, "Money is what we make it.", mug, PLUM),
         mug_width, mug_height, args.output)

    sticker_size = 900
    sticker = lines(serif, ("We", "decide", "what", "counts."), sticker_size, (246, 390, 535, 680), 196, 655, -0.036)
    disk = f'''<circle cx="450" cy="450" r="430" fill="{IVORY}"/>
<circle cx="450" cy="450" r="398" fill="none" stroke="{PLUM}" stroke-width="5"/>
<path fill="{LAVENDER}" d="M450 720l30 30-30 30-30-30z"/>'''
    save("lotus-sticker", artwork(sticker_size, sticker_size, "We decide what counts.", sticker, PLUM, disk),
         sticker_size, sticker_size, args.output)


if __name__ == "__main__":
    main()
