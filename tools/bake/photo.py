"""Turns the cabin photo into bake inputs: soft object masks, bulb positions, a de-lit albedo and a height map."""
import os

import cv2
import numpy as np

from calib import *  # noqa: F403

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'source', 'chalet-scene.webp')


def load():
    from PIL import Image
    a = np.asarray(Image.open(SRC).convert('RGBA')).astype(np.float32) / 255
    return a[..., :3].copy(), a[..., 3].copy()


def to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def poly(polys, blur=0.7):
    S = 4
    m = np.zeros((H * S, W * S), np.uint8)
    for p in polys:
        cv2.fillPoly(m, [np.int32(np.array(p, float) * S)], 255)
    m = cv2.resize(m, (W, H), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    return cv2.GaussianBlur(m, (0, 0), blur) if blur else m


def pane_mask(grow=0):
    m = poly([[(x, y) for x, y in p] for p in PANES], 0)
    return cv2.dilate(m, np.ones((3, 3)), iterations=grow) if grow else m


def masks(rgb, alpha):
    luma = rgb @ np.array([.3, .59, .11], np.float32)
    solid = np.clip((luma - 0.10) / 0.10, 0, 1) * np.clip((alpha - 0.3) / 0.4, 0, 1)
    solid = cv2.morphologyEx(solid, cv2.MORPH_CLOSE, np.ones((5, 5)))
    glass = pane_mask()
    # Over glass the photo itself tells object from night; elsewhere the outline does
    fit = lambda m: np.where(glass > 0.5, np.minimum(np.clip(cv2.dilate(m, np.ones((3, 3))), 0, 1), solid), m)  # noqa: E731
    out = {'sling': fit(poly([SLING_CHAIR['body']])), 'basket': fit(poly([BASKET]))}
    for k in ('front', 'side', 'rear'):
        out['sling_' + k] = poly(SLING_CHAIR[k])
    out['slinglegs'] = np.maximum.reduce([out['sling_' + k] for k in ('front', 'side', 'rear')])
    sat = rgb.max(-1) - rgb.min(-1)
    wool = np.clip((luma - 0.42) / 0.12, 0, 1) * np.clip((0.36 - sat) / 0.08, 0, 1) * out['sling']
    out['wool'] = cv2.GaussianBlur(cv2.morphologyEx(wool, cv2.MORPH_CLOSE, np.ones((9, 9))), (0, 0), 3)
    region = np.zeros((H, W), np.float32)
    cv2.fillPoly(region, [np.int32([(0, 610), (50, 590), (120, 610), (225, 590), (222, 636), (160, 662), (0, 690)])], 1)
    cv2.fillPoly(region, [np.int32([(1362, 640), (1400, 590), (1445, 580), (1600, 610), (1600, 690), (1500, 672), (1370, 658)])], 1)
    green = np.clip((rgb[..., 1] - rgb[..., 0] * 0.90) / 0.05, 0, 1)
    g = cv2.morphologyEx(green * region, cv2.MORPH_CLOSE, np.ones((7, 7)))
    out['garland'] = cv2.GaussianBlur(g, (0, 0), 1.0)
    # Fairy bulbs
    hot = ((luma > 0.90) & (region > 0)).astype(np.uint8)
    n, _, st, ce = cv2.connectedComponentsWithStats(hot)
    out['bulbs'] = [tuple(ce[i]) for i in range(1, n) if 2 <= st[i, 4] <= 90 and ce[i][1] < 668]
    out['bulbglow'] = cv2.GaussianBlur(np.clip((luma - 0.80) / 0.18, 0, 1) * region, (0, 0), 0.6)
    return out


def clean(rgb, keep=None):
    """Remove the photographed chandelier from the rafters by sliding clean timber up the grain."""
    im = rgb.copy()
    for pts, dx, dy in (([(655, 0), (700, 0), (700, 52), (664, 56), (652, 22)], -61, 80), ([(900, 0), (948, 0), (950, 22), (936, 56), (900, 52)], 61, 80)):
        m = poly([pts], 2.0)[..., None]
        M = np.float32([[1, 0, -dx], [0, 1, -dy]])
        shifted = cv2.warpAffine(rgb, M, (W, H), borderMode=cv2.BORDER_REPLICATE)
        im = im * (1 - m) + shifted * m
    # Ragged remains of the old bowl beside the new one
    for x0, x1, dx in ((640, 676, -40), (926, 962, 40)):
        m = poly([[(x0, 700), (x1, 700), (x1, 780), (x0, 780)]], 2.0)[..., None]
        im = im * (1 - m) + np.roll(im, -dx, 1) * m
    # Pull frame colour a couple of pixels over the matte's dark fringe
    g = pane_mask()
    if keep is not None:        # furniture standing in front of a pane is not fringe
        g = np.where(cv2.dilate(keep, np.ones((3, 3))) > 0.15, 0, g)
    inside = (g > 0.02).astype(np.uint8)
    near = cv2.dilate(inside, np.ones((3, 3)), iterations=1)
    u8 = np.uint8(np.clip(im, 0, 1) * 255)
    fixed = cv2.inpaint(u8, cv2.dilate(inside, np.ones((3, 3))) & 1, 4, cv2.INPAINT_TELEA).astype(np.float32) / 255
    return np.where(near[..., None] > 0, fixed, im)


def flatten(lin, ids, amount=0.72):
    """Divide out the photo's broad lighting inside each surface so only our lights light it."""
    L = lin @ np.array([.2126, .7152, .0722], np.float32)
    lum = np.maximum(L, 1e-4)
    out = lin.copy()
    for i in np.unique(ids):
        if i == 0:
            continue
        m = (ids == i).astype(np.float32)
        if m.sum() < 400:
            continue
        s = 46 if i in (1, 5, 6, 7) else 26
        den = cv2.GaussianBlur(m, (0, 0), s) + 1e-4
        ill = np.exp(cv2.GaussianBlur(np.log(lum) * m, (0, 0), s) / den)
        ref = np.exp((np.log(lum) * m).sum() / m.sum())
        gain = np.clip((ref / ill) ** amount, 0.4, 3.0)
        out = np.where(m[..., None] > 0, lin * gain[..., None], out)
    return np.clip(out, 0.0015, 0.88)


def height(rgb):
    g = rgb @ np.array([.3, .59, .11], np.float32)
    lo = cv2.GaussianBlur(g, (0, 0), 7)
    sd = np.sqrt(cv2.GaussianBlur((g - lo) ** 2, (0, 0), 18)) + 0.02
    return np.clip(0.5 + 0.22 * (g - lo) / sd, 0, 1).astype(np.float32)
