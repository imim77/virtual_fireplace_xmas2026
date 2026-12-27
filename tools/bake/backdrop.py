"""Backdrop: photo colour plus a sky matte in alpha, so live stars and aurora sit behind the ridgeline."""
import os
import sys

import cv2
import numpy as np
from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
rgb = np.asarray(Image.open(os.path.join(here, 'source', 'alpine-backdrop.webp')).convert('RGB')).astype(np.float32) / 255
b = rgb ** 0.55
blur = cv2.GaussianBlur(b, (0, 0), 0.8)
# Sky colour drifts slowly down the frame: model it per row from the open valley gap, then measure distance to it
row = np.stack([np.median(blur[y, 690:860], 0) for y in range(560)])
row[525:] = row[524]
d = np.linalg.norm(blur[:560] - row[:, None], axis=-1)
blue = (blur[:560, :, 2] - blur[:560, :, 0]) / np.maximum(blur[:560, :, 2], 0.02)
land = np.ones(blur.shape[:2], np.float32)
land[:560] = np.maximum(np.clip((d - 0.055) / 0.05, 0, 1), np.clip((0.19 - blue) / 0.08, 0, 1) * (np.arange(560) < 470)[:, None])
n, lab, st, _ = cv2.connectedComponentsWithStats((land > 0.35).astype(np.uint8))
land[(lab > 0) & (st[lab, 4] < 5000)] = 0       # bright stars are not mountains
solid = cv2.erode((land > 0.5).astype(np.uint8), np.ones((4, 1)))
solid[:300] = 0
top = np.argmax(solid, 0)           # below the first solid ground in a column, everything is ground
yy = np.arange(blur.shape[0])[:, None]
land = np.where(yy >= top[None] - 1, 1.0, np.where(yy > 300, land, 0.0)).astype(np.float32)
sm = cv2.GaussianBlur(land, (0, 0), 0.7)
land = np.where(yy > top[None] + 6, 1.0, sm).astype(np.float32)
# lift the photo out of its own darkness; the renderer lights it
out = np.clip(rgb ** 0.62 * 1.12, 0, 1)
Image.fromarray(np.uint8(np.dstack([out, land]) * 255)).save(os.path.join(sys.argv[1], 'backdrop.webp'), quality=88, method=6, exact=True)
