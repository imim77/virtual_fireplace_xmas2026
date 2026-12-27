"""The foil balloon: prepares the picture printed on it and works out its inflated shape.

    python balloon.py PICTURE      writes source/balloon-photo.webp
"""
import os
import sys

import cv2
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
PHOTO = os.path.join(HERE, 'source', 'balloon-photo.webp')


def without_logo(rgb):
    """Replaces the white badge in the top left corner with the snowy sky around it. Nothing else changes."""
    h, w = rgb.shape[:2]
    corner = np.zeros((h, w), np.uint8)
    corner[:130, 40:185] = 1
    n, lab, st, _ = cv2.connectedComponentsWithStats(((rgb.min(-1) > 228) & (corner > 0)).astype(np.uint8))
    badge = (lab == 1 + np.argmax(st[1:, 4])).astype(np.uint8)
    pts = cv2.findNonZero(badge)
    hole = np.zeros((h, w), np.uint8)
    cv2.fillPoly(hole, [cv2.convexHull(pts)], 1)
    hole = cv2.dilate(hole, np.ones((9, 9)))
    img = rgb.astype(np.float32)
    # Broad colour: spread inward from every side, looking only at sky (not lamps, flakes or branches)
    sky = (hole == 0) & (img[..., 2] > img[..., 0] + 14) & (img.max(-1) < 150)
    k = sky.astype(np.float32)
    base = sum(cv2.GaussianBlur(img * k[..., None], (0, 0), s) * g for s, g in ((9, 1.0), (22, 0.2), (50, 0.04)))
    base /= sum(cv2.GaussianBlur(k, (0, 0), s) * g for s, g in ((9, 1.0), (22, 0.2), (50, 0.04)))[..., None] + 1e-6
    # Fine detail: flakes and texture borrowed from the clear sky just below
    dx, dy = -42, 121
    src = np.roll(img, (-dy, -dx), (0, 1))
    detail = src - cv2.GaussianBlur(cv2.medianBlur(np.uint8(src), 21).astype(np.float32), (0, 0), 7)
    m = cv2.GaussianBlur(hole.astype(np.float32), (0, 0), 1.2)[..., None]
    return np.uint8(np.clip(img * (1 - m) + (base + detail) * m, 0, 255) + 0.5)


def shape(nt=960, nr=110, seed=5):
    """Unit-wide rounded square, x right, y up, z out of the print. Smooth where the picture is, and
    gathered into small puckers along the seal, the way flat foil has to give when it is blown up."""
    rng = np.random.default_rng(seed)
    th = np.linspace(0, 2 * np.pi, nt, endpoint=False)
    c, s = np.abs(np.cos(th)), np.abs(np.sin(th))
    outline = 0.5 * (c ** 3.6 + s ** 3.6) ** (-1 / 3.6)
    # Irregular puckers: random spacing, depth and reach; corners stay smoother than the long sides
    n = 58
    knots = np.sort((np.arange(n) + rng.uniform(-0.32, 0.32, n)) / n) * 2 * np.pi
    ext = np.concatenate([knots, [knots[0] + 2 * np.pi]])
    i = np.clip(np.searchsorted(ext, np.where(th < knots[0], th + 2 * np.pi, th), side='right') - 1, 0, n - 1)
    f = (np.where(th < knots[0], th + 2 * np.pi, th) - ext[i]) / (ext[i + 1] - ext[i])
    ridge = np.sin(np.pi * f) ** 0.75
    side = 0.40 + 0.60 * np.abs(np.cos(2 * th))
    soft = lambda x, k: np.real(np.fft.ifft(np.fft.fft(x) * np.exp(-(np.fft.fftfreq(nt) * nt / k) ** 2)))  # noqa: E731
    depth = soft(rng.uniform(0.45, 1.25, n)[i], 60) * side
    start = soft(rng.uniform(0.58, 0.84, n)[i], 60)

    rho = np.linspace(0, 1, nr) ** 0.80
    R, T = np.meshgrid(rho, th, indexing='ij')
    puff = 0.185 * np.clip(1 - R ** 2.5, 0, 1) ** 0.60
    grow = np.clip((R - start) / (1 - start), 0, 1)
    gather = grow ** 1.5 * depth
    z = puff * (1 + 0.22 * gather * (ridge - 0.6)) + 0.010 * gather * (ridge - 0.6) * (1 - R ** 8)
    # A little unevenness so highlights wander like they do on foil
    z += 0.0016 * (1 - R ** 4) * (np.sin(R * np.cos(T) * 9 + 1) * np.cos(R * np.sin(T) * 7) + 0.6 * np.sin(R * np.sin(T) * 13 + 2))
    r = R * outline * (1 - 0.012 * gather * (1 - ridge))
    front = np.stack([r * np.cos(T), r * np.sin(T), z], -1)
    back = front * [1, 1, -1]
    # The print was flat before it was inflated, so it follows the surface a little toward the edge
    arc = np.concatenate([[0], np.cumsum(np.hypot(np.diff(rho) * 0.5, np.diff(puff[:, 0])))])
    printed = 0.65 * rho + 0.35 * arc / arc[-1]
    uv = np.stack([printed[:, None] * outline * np.cos(T), printed[:, None] * outline * np.sin(T)], -1) + 0.5
    ids = np.arange(nr * nt).reshape(nr, nt)
    nxt = np.roll(ids, -1, 1)
    quads = np.stack([ids[:-1], ids[1:], nxt[1:], nxt[:-1]], -1).reshape(-1, 4)
    return dict(front=front.reshape(-1, 3), back=back.reshape(-1, 3), quads=quads, uv=uv.reshape(-1, 2), rim=front[-1])


if __name__ == '__main__':
    rgb = np.asarray(Image.open(sys.argv[1]).convert('RGB'))
    Image.fromarray(without_logo(rgb)).save(PHOTO, quality=94, method=6)
