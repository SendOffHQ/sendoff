# Puts the app's real screenshots onto Jason's phone in photos he took at the
# Sangre de Cristo 100 with the screen switched off. Run by `npm run shots`
# after it captures brand/marketing/shot-pit.png and shot-race.png; it writes
# phone-pit.jpg and phone-map.jpg next to them, which the landing page shows.
#
#   python3 tools/phone-composite.py        (needs Pillow, numpy and scipy)
#
# How. Each blank photo has its screen's four corners measured by hand (the
# table below), the screenshot is warped into that quadrilateral with its
# corners rounded and the camera hole drawn in, and the reflection that was on
# the dark glass is screened back over it, faintly, so it still reads as glass.
# Thin dark things in front of the screen (the grass blades on the rocks) are
# found with a black-hat and kept in front.
#
# A new blank photo needs its corners measured: the inner edge of the black
# bezel, top-left, top-right, bottom-right, bottom-left, as straight-edge
# intersections (ignore the rounding). The screenshots are 390x952 CSS pixels,
# the shape of this phone's screen (a Galaxy Z Flip, about 22:9).
import os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
M = os.path.join(ROOT, 'brand', 'marketing')

# Corners set by hand in the corner editor (an Artifact, 5 December 2026).
HAND = [(665, 405), (1036, 362.5), (1013.5, 1325.5), (616.5, 1303)]
LOG_CLOSE = [(583, 113), (1220, 144), (1035, 1753), (422, 1645)]
JOBS = [
    # blank photo, screenshot, output, screen corners, crop to 4:5, keep what is in front.
    # The hand photo keeps the crew page here: the landing page's words beside
    # it are about the crew page. The racer-page version is a spare below.
    ('blank/phone-hand.jpg', 'shot-pit.png', 'phone-pit.jpg', HAND, (390, 270, 1290, 1395), False),
    ('blank/phone-log-close.jpg', 'shot-map.png', 'phone-map.jpg', LOG_CLOSE, (0, 90, 1500, 1965), False),
]
# Spares for later (posts, slides), not on the site: the whole photo, no crop.
SPARES = [
    ('blank/phone-hand.jpg', 'shot-racer.png', 'phones/hand-racer.jpg', HAND, False),
    ('blank/phone-trunk.jpg', 'shot-race-live.png', 'phones/trunk-race-live.jpg',
     [(694, 691.5), (861, 697.5), (790, 1161), (610.5, 1083.5)], False),
    ('blank/phone-weathered-wood.jpg', 'shot-charts.png', 'phones/weathered-wood-charts.jpg',
     [(423.5, 242.5), (843, 261), (725, 1330), (280.5, 1270.5)], False),
    ('blank/phone-snag.jpg', 'shot-pit.png', 'phones/snag-crew.jpg',
     [(489, 241.5), (1080, 214), (1092, 1700), (442, 1693.5)], False),
    ('blank/phone-log-close.jpg', 'shot-map.png', 'phones/log-map.jpg', LOG_CLOSE, False),
    ('blank/phone-rocks.jpg', 'shot-race.png', 'phones/rocks-race.jpg',
     [(347.5, 140.5), (782, 129), (892.5, 1192.5), (458.5, 1257)], True),
    ('blank/phone-log-wide.jpg', 'shot-race.png', 'phones/log-race.jpg',
     [(440.5, 402.5), (683.5, 416), (589, 1046.5), (353, 993.5)], False),
    ('blank/phone-hand-clouds.jpg', 'shot-racer.png', 'phones/hand-clouds-racer.jpg',
     [(499.5, 181), (1147.5, 131.5), (1114, 1839), (380, 1791)], False),
    ('blank/phone-hand-pines.jpg', 'shot-pit.png', 'phones/hand-pines-crew.jpg',
     [(605.5, 144), (1232.5, 147), (976.5, 1832.5), (306.5, 1700)], False),
]
REFLECTION = 0.22   # how much of the glass's reflection shows over the lit screen
OUT_WIDTH = 900


def coeffs(dst, src):
    a, b = [], []
    for (x, y), (u, v) in zip(dst, src):
        a += [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
        b += [u, v]
    return np.linalg.solve(np.array(a, float), np.array(b, float)).tolist()


def composite(photo, shot, quad, keep_front):
    P = Image.open(photo).convert('RGB')
    S = Image.open(shot).convert('RGB').copy()
    W, H = S.size
    mask = Image.new('L', (W, H), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, W - 1, H - 1), radius=int(W * 0.075), fill=255)
    cx, cy, r = W / 2, H * 0.022, W * 0.021
    ImageDraw.Draw(S).ellipse((cx - r, cy - r, cx + r, cy + r), fill=(6, 8, 10))

    c = coeffs(quad, [(0, 0), (W, 0), (W, H), (0, H)])
    warp = S.transform(P.size, Image.PERSPECTIVE, c, Image.BICUBIC)
    wm = mask.transform(P.size, Image.PERSPECTIVE, c, Image.BICUBIC).filter(ImageFilter.GaussianBlur(0.8))

    p = np.asarray(P).astype(float) / 255
    w = np.asarray(warp).astype(float) / 255 * 0.94   # a lit screen outdoors reads a touch dimmer
    lum = p.mean(axis=2, keepdims=True)
    glass = 1 - (1 - w) * (1 - p * REFLECTION * np.clip(lum * 1.6, 0, 1))
    m = np.asarray(wm).astype(float)[..., None] / 255
    o = p * (1 - m) + glass * m
    if keep_front:
        L = p.mean(axis=2)
        bh = ndimage.grey_closing(L, size=(15, 15)) - L
        k = np.clip((bh - 0.03) / 0.06, 0, 1)
        k = ndimage.gaussian_filter(k, 0.7)[..., None] * m
        o = o * (1 - k) + p * k
    return Image.fromarray((o * 255).clip(0, 255).astype('uint8'))


for blank, shot, out, quad, crop, keep in JOBS:
    img = composite(os.path.join(M, blank), os.path.join(M, shot), quad, keep).crop(crop)
    img = img.resize((OUT_WIDTH, round(OUT_WIDTH * img.height / img.width)), Image.LANCZOS)
    # Saved without EXIF: Pillow writes none unless asked.
    img.save(os.path.join(M, out), quality=82, optimize=True, progressive=True)
    print(f'  {out} written, {img.width}x{img.height}')

os.makedirs(os.path.join(M, 'phones'), exist_ok=True)
for blank, shot, out, quad, keep in SPARES:
    img = composite(os.path.join(M, blank), os.path.join(M, shot), quad, keep)
    img.save(os.path.join(M, out), quality=86, optimize=True, progressive=True)
    print(f'  {out} written, {img.width}x{img.height}')
