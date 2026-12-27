"""Grows window-frost ferns from the edges of every pane. The renderer reveals them as the night gets colder."""
import cv2
import numpy as np

from calib import *  # noqa: F403

S = 2.4      # supersampled plate


def grow(img, rng, p, ang, length, width, depth):
    """One curved stem with barbs at the hexagonal angle, each barb a smaller stem."""
    n = max(3, int(length / 2.2))
    step = length / n
    bend = rng.normal(0, 0.034)
    pts = [np.array(p, float)]
    for i in range(n):
        ang += bend + rng.normal(0, 0.022)
        pts.append(pts[-1] + step * np.array([np.cos(ang), np.sin(ang)]))
        t = i / n
        if depth > 0 and i > 0:
            for side in (-1, 1):
                if rng.random() < 0.86:
                    reach = length * (0.40 if depth > 1 else 0.34) * (1 - t) ** 0.8 * rng.uniform(0.6, 1.1) * min(1, 0.65 + t * 3)
                    if reach > 1.2:
                        grow(img, rng, pts[-1], ang + side * rng.normal(1.0, 0.07), reach, width * 0.62, depth - 1)
    for i in range(n):
        t = i / n
        v = (0.78 - 0.25 * t) * (0.80 + 0.10 * depth)
        a, b = pts[i] * S * 16, pts[i + 1] * S * 16
        cv2.line(img, tuple(int(q) for q in a), tuple(int(q) for q in b), float(v), max(1, int(round(width * S * (1 - 0.6 * t)))), cv2.LINE_AA, 4)


def build(seed=7):
    rng = np.random.default_rng(seed)
    out = np.zeros((int(H * S), int(W * S)), np.float32)
    for pane in PANES:
        q = np.array(pane, float)
        c = q.mean(0)
        layer = np.zeros_like(out)
        for a, b in zip(q, np.roll(q, -1, 0)):
            L = np.linalg.norm(b - a)
            if L < 8:
                continue
            nrm = np.array([-(b - a)[1], (b - a)[0]]) / L
            if nrm @ (c - (a + b) / 2) < 0:
                nrm = -nrm
            base = np.arctan2(nrm[1], nrm[0])
            for _ in range(int(L / 4.2)):
                t = rng.random()
                corner = 1 + 0.9 * np.exp(-min(t, 1 - t) * L / 22)
                size = rng.gamma(2.2, 11.0) * corner
                grow(layer, rng, a + (b - a) * t, base + rng.normal(0, 0.55), min(size, 110), 0.42, 2)
        m = np.zeros(out.shape, np.uint8)
        cv2.fillPoly(m, [np.int32(q * S)], 1)
        out = np.maximum(out, layer * m)
    out = cv2.resize(out, (1920, 1080), interpolation=cv2.INTER_AREA)
    # Rime between the crystals
    soft = cv2.GaussianBlur(out, (0, 0), 2.6)
    grain = cv2.GaussianBlur(rng.normal(0, 1, out.shape).astype(np.float32), (0, 0), 0.8)
    return np.clip(out * 0.95 + soft * 0.45 * (1 + 0.5 * grain), 0, 1)
