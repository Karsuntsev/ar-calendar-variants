import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path(__file__).with_name('january-reference.png')
PREVIEW = ROOT / 'outputs' / 'january-classicism-loop.webp'
RATE = 20
SECONDS = 10
TOP, BOTTOM = 230, 625

paper = Image.open(SOURCE).convert('RGB')
image = Image.new('RGB', (paper.width, paper.height + paper.height % 2), 'white')
image.paste(paper, (0, 0))
artwork = image.crop((0, TOP, image.width, BOTTOM))
base = np.asarray(artwork, dtype=np.float32)
Y, X = np.mgrid[TOP:BOTTOM, :image.width].astype(np.float32)
ORANGE = (
    (X >= 339) & (X <= 516) & (Y <= 394)
    & (base[..., 0] > 170) & (base[..., 0] > 1.26 * base[..., 1])
    & (base[..., 1] > 1.25 * base[..., 2])
).astype(np.float32)
ORANGE = np.asarray(Image.fromarray((ORANGE * 255).astype('uint8')).filter(ImageFilter.GaussianBlur(2))) / 255
ANGLE = np.arctan2(Y-350, X-425)
GOLD = np.array([255, 230, 179], dtype=np.float32)


def ease(t):
    t = np.clip(t, 0, 1)
    return t*t*(3-2*t)


def window(t, start, peak, end):
    return float(ease((t-start)/(peak-start)) * ease((end-t)/(end-peak)))


def bezier(points):
    a, b, c, d = (np.array(p) for p in points)
    return [tuple((1-t)**3*a+3*(1-t)**2*t*b+3*(1-t)*t*t*c+t**3*d)
            for t in np.linspace(0, 1, 150)]


UPPER_ARC = bezier([(127, 407), (206, 188), (465, 175), (555, 404)])
LOWER_ARC = bezier([(231, 579), (302, 626), (402, 629), (481, 572)])
PORCH = [(187, 427), (340, 382), (491, 426)]
PEDIMENT = [(195, 335), (340, 291), (480, 336)]
COLUMNS = [204, 244, 282, 322, 360, 399, 439, 475]
ENTRANCES = [263, 302, 339, 374, 409]


def stroke(draw, points, color, alpha, width=2):
    if alpha > 1:
        draw.line([(round(x), round(y-TOP)) for x, y in points],
                  fill=(*color, min(255, round(alpha))), width=width, joint='curve')


def traveling_arc(draw, points, time, start, end, size, color):
    progress = float(ease((time-start)/(end-start)))
    head = round(progress*(len(points)+size))
    envelope = window(time, start, (start+end)/2, end)
    for i in range(max(1, head-size), min(head, len(points))):
        strong = math.sin(math.pi*(i+size-head)/size)**1.4
        stroke(draw, points[i-1:i+1], color, 248*strong*envelope, 3)


def render(t):
    # Colour moves within the printed orange disk. The façade silhouette stays registered.
    turn = 2*math.pi*t/SECONDS
    rays = ((1+np.cos(ANGLE-turn+1.4))/2)**6
    orange_light = 0.30 * rays * ORANGE * window(t, 0.05, 2.45, 9.85)
    lit = base + (GOLD-base)*orange_light[..., None]
    panel = Image.fromarray(np.uint8(np.clip(lit, 0, 255))).convert('RGBA')
    marks = Image.new('RGBA', artwork.size)
    draw = ImageDraw.Draw(marks)
    warm, blue, pink = (196, 89, 46), (34, 111, 153), (192, 34, 85)
    traveling_arc(draw, UPPER_ARC, t, .35, 5.6, 48, warm)
    traveling_arc(draw, LOWER_ARC, t, 3.2, 8.6, 51, blue)
    for start, path in [(1.8, PEDIMENT), (3.15, PORCH)]:
        opacity = window(t, start, start+0.9, start+3.1)
        stroke(draw, path, (255, 248, 220), 204*opacity, 3)
        stroke(draw, [(x, y+1.8) for x, y in path], warm, 107*opacity)
    for i, x in enumerate(COLUMNS):
        opacity = window(t, 3.6+i*.24, 4.65+i*.23, 7.30+i*.16)
        stroke(draw, [(x, 452), (x, 551)], (255, 243, 212), 184*opacity, 4)
    for i, x in enumerate(ENTRANCES):
        opacity = window(t, 5.05+i*.17, 6.05+i*.15, 8.65+i*.12)
        if opacity:
            draw.rounded_rectangle((x-3, 532-TOP, x+3, 551-TOP), radius=2,
                                   fill=(255, 221, 130, round(169*opacity)))
    measure = window(t, .35, 1.65, 3.55)
    if measure:
        y = 282 + 266*float(ease((t-.35)/3.2))
        stroke(draw, [(50, 282), (50, y)], (137, 108, 108), 208*measure)
        draw.ellipse((45, 330-TOP, 55, 340-TOP), outline=(169, 60, 67, round(183*measure)))
    for i in range(6):
        y = 407 + i*9
        opacity = window(t, 1.25+i*.12, 2.25+i*.13, 4.65+i*.12)
        stroke(draw, [(76, y), (94, y)], (139, 112, 132), 161*opacity)
    for i, (x, y, width, height, color) in enumerate([
        (556, 363, 45, 38, (156, 118, 167)),
        (552, 456, 47, 76, (145, 105, 156)),
        (536, 508, 42, 30, (26, 107, 157)),
        (55, 522, 64, 31, (62, 115, 160)),
    ]):
        opacity = window(t, 1.8+i*.55, 3.2+i*.55, 6.8+i*.55)
        if opacity:
            draw.rectangle((x, y-TOP, x+width, y-TOP+height), fill=(*color, round(57*opacity)))
    for start, coordinates, color in [
        (0.25, [(111, 348), (196, 348)], pink),
        (4.0, [(130, 522), (203, 522)], pink),
        (5.0, [(487, 555), (621, 555)], pink),
        (5.6, [(88, 553), (172, 553)], blue),
        (6.1, [(184, 570), (496, 570)], warm),
    ]:
        phase = window(t, start, start+.88, min(start+3.0, 9.5))
        done = float(ease((t-start)/1.1))
        (x1,y1),(x2,y2) = coordinates
        stroke(draw, [(x1,y1), (x1+done*(x2-x1), y2)], color, 159*phase, 3)
    panel = Image.alpha_composite(panel, marks.filter(ImageFilter.GaussianBlur(2.4)))
    panel = Image.alpha_composite(panel, marks)
    frame = image.copy()
    frame.paste(panel.convert('RGB'), (0, TOP))
    return frame


