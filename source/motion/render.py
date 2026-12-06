import json
import math
import runpy
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


WORK = Path(__file__).resolve().parent
STAGE = WORK / 'build'
STAGE.mkdir(exist_ok=True)
T = runpy.run_path(str(WORK / 'base-effects.py'))
image, base, X, Y, TOP, BOTTOM = [T[name] for name in ('image', 'base', 'X', 'Y', 'TOP', 'BOTTOM')]
ease, window = T['ease'], T['window']
W, H = image.size
SHAPE = [(104,570),(123,552),(125,405),(164,392),(198,390),(198,351),(192,336),
         (340,290),(487,336),(481,389),(516,395),(557,404),(556,550),(564,560),
         (560,569),(506,580),(158,580)]
mask = Image.new('L', (W, BOTTOM-TOP))
ImageDraw.Draw(mask).polygon([(x,y-TOP) for x,y in SHAPE], fill=255)
shape = np.asarray(mask.filter(ImageFilter.GaussianBlur(2.4)), dtype=np.float32)/255
wall = np.full_like(base, (252, 249, 246))
warm = np.exp(-((X-439)/113)**2 - ((Y-346)/65)**2) * 0.18
wall += (np.array((255, 201, 140), dtype=np.float32)-wall)*warm[...,None]
orbital = [(339+207*math.cos(math.radians(i)), 427+186*math.sin(math.radians(i))-TOP)
           for i in range(720)]
date_box = (52, 667, 399, 889)
date_region = np.asarray(image.crop(date_box), dtype=np.float32)
date_y = np.mgrid[date_box[1]:date_box[3], date_box[0]:date_box[2]][0]


def arc(draw, start, span, color, width):
    draw.line([orbital[(start+i)%360] for i in range(span+1)], fill=color, width=width)


def frame(t):
    t %= 10
    frame = T['render'](t)
    artwork = np.asarray(frame.crop((0, TOP, W, BOTTOM)), dtype=np.float32)
    # A rising reveal crosses the steps, the portico and the upper pediment.
    epoch = float(ease(t/8.9))
    reset = 1-float(ease((t-8.8)/1.2))
    front = 604 - 365*epoch + 9*np.sin((X-338)/52) + (X-338)*.085
    veil = ease((Y-front+36)/72) * reset
    reveal = .10 + .90*veil
    under = artwork + (wall-artwork)*(shape*(1-reveal))[...,None]
    layer = Image.fromarray(np.uint8(np.clip(under, 0, 255))).convert('RGBA')

    lines = Image.new('RGBA', layer.size)
    draw = ImageDraw.Draw(lines)
    phase = round(18*t)
    for half in (0,180):
        arc(draw, phase+half+190, 43, (146,77,83,166), 2)
        arc(draw, phase+half+222, 15, (211,125,73,199), 2)
        for offset in range(0, 108, 12):
            arc(draw, phase+half+offset, 5, (149,86,105,143), 1)
    orbit_alpha = np.asarray(lines.getchannel('A'), dtype=np.float32)
    lines.putalpha(Image.fromarray(np.uint8(orbit_alpha*(1-shape*reveal))))
    layer = Image.alpha_composite(layer, lines)

    contour = Image.new('RGBA', layer.size)
    sketch = ImageDraw.Draw(contour)
    strength = int(167*window(t, .14, 2.45, 7.35))
    sketch.line([(x, y-TOP) for x,y in SHAPE+[SHAPE[0]]],
                fill=(143,103,87,strength), width=1, joint='curve')
    for left,right,y,start in [(156,523,558,.9),(178,499,538,1.5),(192,486,449,2.1),(204,467,353,3.8)]:
        p = float(ease((t-start)/1.3))
        opacity = int(153*window(t,start,start+1.15,start+3.1))
        sketch.line([(left,y-TOP),(left+p*(right-left),y-TOP)], fill=(171,119,89,opacity), width=1)
    for i,x in enumerate(T['COLUMNS']):
        start = 2.65 + i*.12
        h = 98*float(ease((t-start)/1.2))
        opacity = int(157*window(t,start,start+.95,start+3.2))
        sketch.line([(x,551-TOP),(x,551-h-TOP)], fill=(156,114,83,opacity), width=1)
    layer = Image.alpha_composite(layer, contour)
    frame.paste(layer.convert('RGB'), (0,TOP))
    delay = np.clip((date_y-670)/190, 0, 1)*.65
    date_fade = .22*(1-ease((t-.18-delay)/1.38)*reset)
    brightened = date_region + (255-date_region)*date_fade[...,None]
    frame.paste(Image.fromarray(np.uint8(brightened)), date_box[:2])
    return frame


if __name__ == '__main__':
    assert frame(0).tobytes() == frame(10).tobytes()
    initial = frame(0)
    assert np.abs(np.asarray(frame(9.999), dtype=float)-np.asarray(initial, dtype=float)).mean() < .05
    for t in (0,2.5,4.5,6.5,8.75):
        frame(t).save(STAGE / f'classicism-preview-{t:g}.jpg', quality=89)
    assert np.abs(np.asarray(frame(8.7),dtype=float)-np.asarray(initial,dtype=float)).mean() > 5
    frames = [frame(i/20) for i in range(200)]
    output = STAGE / 'calendar-motion.webp'
    frames[0].save(output, save_all=True, append_images=frames[1:], duration=50,
                   loop=0, quality=82, method=4)
    image.save(STAGE / 'calendar-static.webp', quality=91)
    with Image.open(output) as check:
        total=0
        for i in range(check.n_frames):
            check.seek(i)
            check.load()
            total+=check.info['duration']
        assert check.info['loop']==0 and total==10000
    print('Verified 10,000 ms and infinite loop')
