"""Pack baked EXR layers into the textures the web renderer streams.

    python pack.py BAKE_DIR ../../public/assets/bake

Each light layer is stored as the sRGB-encoded square root of its value against its own white level
(see manifest.json; the shader squares it back), so eight ordinary 8-bit images reconstruct a
high-dynamic-range frame without banding in the dark corners.
"""
import json
import os
import sys

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import frost  # noqa: E402
import photo  # noqa: E402
import props as PR  # noqa: E402
from bake import INSET, LAYERS, PR_BOX, SHADE_LIFT, read_exr, rgb_of  # noqa: E402
from calib import *  # noqa: E402,F403

BAKE, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
ROOM = [k for k in LAYERS if k != 'embers']
PLATE = (1920, 1080)


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - 0.055)


def enc(a, white):
    return u8(srgb(np.sqrt(np.clip(a[..., :3] / white, 0, 1))))


def u8(x):
    return np.uint8(np.clip(x, 0, 1) * 255 + 0.5)


def save(name, arr, q=88, lossless=False):
    p = os.path.join(OUT, name + '.webp')
    Image.fromarray(arr).save(p, quality=q, method=6, lossless=lossless, exact=True, use_sharp_yuv=True)
    return os.path.getsize(p)


def load(part, layer):
    a = np.nan_to_num(rgb_of(read_exr(os.path.join(BAKE, f'{part}_{layer}.exr'))), posinf=60, neginf=0)
    return np.clip(a, 0, 60)


total, man = 0, dict(layers=LAYERS, image=[W, H], inset=INSET, camera=dict(f=F, cx=CX, cy=CY, eye=EYE),
                     hearthDepth=HEARTH_Y, white=dict(room={}, hearth={}, props={}), shadeLift=SHADE_LIFT)

# --- whole room
ix0, iy0, ix1, iy1 = [int(v * PLATE[0] / W) for v in INSET]
main = {}
for k in ROOM:
    a = load('main', k)
    if a.shape[1] != PLATE[0]:
        a = cv2.resize(a, PLATE, interpolation=cv2.INTER_CUBIC).clip(0)
    main[k] = a
    outside = np.ones(a.shape[:2], bool)
    outside[iy0:iy1, ix0:ix1] = False
    white = float(np.percentile(a[..., :3].max(-1)[outside], 99.93))
    man['white']['room'][k] = white
    total += save('room_' + k, enc(a, white), 88)

# --- hearth close-up
for k in LAYERS:
    a = load('hearth', k)
    white = float(np.percentile(a[..., :3].max(-1), 99.6))
    man['white']['hearth'][k] = white
    total += save('hearth_' + k, enc(a, white), 88)
hs = a.shape[1], a.shape[0]
man['hearthSize'] = hs
ids = np.load(os.path.join(BAKE, 'hearth_ids.npy'))
frac = lambda sel: cv2.resize(np.isin(ids, sel).astype(np.float32), hs, interpolation=cv2.INTER_AREA)  # noqa: E731
total += save('hearth_mask', u8(np.stack([frac([21, 25, 26]), frac([25]), frac([26])], -1)), 90)

# --- glass / depth / frost
ch = read_exr(os.path.join(BAKE, 'ids.exr'))
z = next(v for k, v in ch.items() if k.endswith('.Z') or k.endswith('Depth.V'))
z = np.where(z > 50, WALL_Y, z)
inv = cv2.resize(cv2.medianBlur((1 / np.clip(z, 1.5, 50)).astype(np.float32), 5), PLATE, interpolation=cv2.INTER_LINEAR)
# Let each edge travel with whatever is in front, and ease into the background behind it
inv = cv2.GaussianBlur(cv2.dilate(inv, np.ones((7, 7))), (0, 0), 2.2)
glass = photo.pane_mask()
dist = cv2.distanceTransform((glass > .5).astype(np.uint8), cv2.DIST_L2, 5) / 90
dist = cv2.resize(dist.astype(np.float32), PLATE, interpolation=cv2.INTER_LINEAR)
total += save('room_mask', u8(np.stack([main['sky'][..., 3], (inv - 0.10) / 0.40, dist], -1)), 94)
man['invDepth'] = [0.10, 0.40]
total += save('frost', u8(np.repeat(frost.build()[..., None], 3, -1)), 82)

# --- levitating props on one sheet: the book tucked under the chair, the balloon beside them
PROPS = ('chair', 'book', 'balloon')
boxes = {k: PR_BOX(k) for k in PROPS}
sheet = None
for k in ROOM:
    parts = {p: load(p, k) for p in PROPS}
    (ch_, cw), (bh, bw), (lh, lw) = (parts[p].shape[:2] for p in PROPS)
    s = np.zeros((max(ch_ + bh, lh), max(cw, bw) + lw, 4), np.float32)
    rects = dict(chair=[0, 0, cw, ch_], book=[0, ch_, bw, bh], balloon=[max(cw, bw), 0, lw, lh])
    for name, (x, y, w_, h_) in rects.items():
        s[y:y + h_, x:x + w_] = parts[name]
    al = s[..., 3:]
    white = float(np.percentile(s[..., :3].max(-1)[al[..., 0] > .5], 99.7))
    man['white']['props'][k] = white
    # premultiplied, alpha stored once with the sky layer
    img = enc(s, white)
    total += save('props_' + k, img, 88)
    sheet = s
total += save('props_mask', u8(np.repeat(sheet[..., 3:], 3, -1)), 92)
man['props'] = {k: dict(box=boxes[k], rect=rects[k], hit=PR.PROPS[k].get('hit', boxes[k])) for k in boxes}
man['propSheet'] = [sheet.shape[1], sheet.shape[0]]

# --- shadows the props cast: lit-with / lit-without, per light, at two heights
SH = (960, 540)
for i in range(len(SHADE_LIFT)):
    r = {}
    def ratio(part, k):
        lum = lambda a: cv2.resize(a[..., :3].mean(-1), SH, interpolation=cv2.INTER_AREA)  # noqa: E731
        wi, wo = lum(load(part, k)), lum(load('shade_none', k) if k == 'bounce' else main[k])
        floor = np.percentile(wo, 35) + 1e-5
        q = (cv2.GaussianBlur(wi, (0, 0), 0.8) + floor) / (cv2.GaussianBlur(wo, (0, 0), 0.8) + floor)
        # Keep the shadows, drop what is only sampling noise between the two renders
        q = cv2.medianBlur(np.clip(q, 0, 1).astype(np.float32), 5)
        q = cv2.GaussianBlur(q, (0, 0), 1.0 if k == 'moon' else 2.2)
        d = 1 - q
        return 1 - d * np.clip((d - 0.05) / 0.12, 0, 1)
    for k in ('flameL', 'flameR', 'flameC', 'moon', 'sky', 'bounce'):
        r[k] = ratio(f'shade{i}', k) * ratio('shade_balloon', k)
    total += save(f'shade{i}_fire', u8(np.stack([r['flameL'], r['flameR'], r['flameC']], -1)), 90)
    total += save(f'shade{i}_night', u8(np.stack([r['moon'], r['sky'], r['bounce']], -1)), 90)

json.dump(man, open(os.path.join(OUT, 'manifest.json'), 'w'), indent=1)
print('total KB', total // 1024)
print(json.dumps(man['white'], indent=0))
