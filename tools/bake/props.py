"""What levitates. The photos of the chair and book become relief geometry so each light shades them properly,
and simple solids stand in for them when they cast shadows into the room."""
import math

import bpy
import cv2
import numpy as np
from PIL import Image

import scene as S
from calib import *  # noqa: F403

# u, v = centre in plate coordinates; frac = width as a fraction of the plate; y = depth in metres
PROPS = {
    'chair': dict(src='floating-chair.webp', u=0.700, v=0.688, frac=0.145, y=4.30),
    'book': dict(src='floating-book.webp', u=0.310, v=0.632, frac=0.084, y=4.25),
    # A real mesh, so it needs no sprite: box is what gets rendered (ribbon included), hit is the balloon itself
    'balloon': dict(u=0.415, v=0.350, frac=0.104, y=4.40, box=(566, 218, 762, 598), hit=(582, 230, 746, 402)),
}


def sprite(src):
    import os
    im = Image.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'source', src)).convert('RGBA')
    return np.asarray(im).astype(np.float32) / 255


def chair_height(h, w):
    """Relief toward the camera, in sprite widths, painted from the photo's own construction lines."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    z = np.zeros((h, w), np.float32)
    k = np.zeros((h, w), np.float32)

    def part(pts, fn, blur=3):
        m = np.zeros((h, w), np.uint8)
        cv2.fillPoly(m, [np.int32(pts)], 255)
        m = cv2.GaussianBlur(m.astype(np.float32) / 255, (0, 0), blur)
        nonlocal z, k
        z = z * (1 - m) + fn * m
        k = np.maximum(k, m)
    X, Y = xx / w, yy / w
    # inner back leans away and bows forward at the middle
    part([(195, 20), (300, 5), (400, 15), (380, 262), (180, 262)], -0.42 + 0.22 * (Y - .1) - 0.35 * (X - .62) ** 2 * 4)
    # wings: left one turns to face right, right one turns to face left
    part([(128, 30), (165, 15), (205, 28), (190, 190), (140, 190)], -0.16 - 1.1 * np.maximum(X - .34, 0) - 1.6 * np.maximum(.33 - X, 0))
    part([(372, 40), (420, 10), (440, 40), (415, 215), (372, 200)], -0.12 - 0.9 * np.maximum(.91 - X, 0) - 1.4 * np.maximum(X - .93, 0))
    # seat cushion top, then its front
    part([(38, 262), (175, 246), (272, 262), (262, 305), (34, 298)], 0.02 + 1.25 * (Y - .68))
    part([(32, 296), (264, 306), (258, 350), (28, 326)], 0.06 - 5.0 * (Y - .735 - .02 * X) ** 2)
    part([(20, 328), (262, 350), (262, 428), (22, 398)], 0.03 + 0.0 * X)
    # right side panel recedes
    part([(268, 235), (400, 215), (398, 385), (268, 428)], 0.05 - 0.95 * (X - .61))
    # arms: rolls seen end-on at the front
    def roll(cx, cy, rx, ry, base):
        q = np.clip(1 - ((xx - cx) / rx) ** 2 * .9 - ((yy - cy) / ry) ** 2 * .9, 0, 1)
        return base + 0.085 * np.sqrt(q)
    part([(8, 196), (60, 182), (178, 184), (182, 250), (60, 262), (30, 330), (8, 330)], roll(80, 216, 120, 44, -0.02) - 0.35 * np.maximum(X - .1, 0))
    part([(262, 212), (300, 194), (402, 190), (404, 240), (330, 262), (296, 340), (262, 350)], roll(320, 222, 90, 46, 0.04) - 0.45 * np.maximum(X - .66, 0))
    part([(2, 200), (32, 196), (46, 230), (30, 392), (4, 392)], 0.07 - 6 * (X - .05) ** 2, 2)
    part([(268, 222), (302, 205), (318, 235), (292, 428), (262, 428)], 0.12 - 6 * (X - .645) ** 2, 2)
    # legs
    for x0, x1, y0, y1, b in ((8, 44, 396, 482, .0), (262, 298, 424, 520, .08), (366, 392, 380, 460, -.2), (165, 190, 412, 436, -.25)):
        c = (x0 + x1) / 2
        part([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], b + 0.04 * np.sqrt(np.clip(1 - ((xx - c) / (x1 - x0) * 2) ** 2, 0, 1)), 1.2)
    # carry the relief past the painted parts so no silhouette falls off a cliff
    from scipy.ndimage import distance_transform_edt
    iy, ix = distance_transform_edt(k < 0.85, return_distances=False, return_indices=True)
    return z[iy, ix]


def book_height(h, w):
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    # spine runs from (143, 25) down to (196, 200)
    t = (yy - 25) / 175
    d = (xx - (143 + 53 * t)) / 150
    curl = 0.10 * np.exp(-((np.abs(d) - 0.28) / 0.30) ** 2) - 0.10 * np.exp(-(d / 0.07) ** 2)
    return curl.astype(np.float32) - 0.28 * (0.5 - yy / h) - 0.06 * np.abs(d)


def place(key, lift=0.0):
    p = PROPS[key]
    return np.array(at(p['u'] * W, p['v'] * H - lift, p['y']))


def prop_mat(name, img, alpha, rough, bump):
    n = S.N(name)
    uv = n('TexCoord').outputs['UV']
    col = n('TexImage', {0: uv}, image=img, interpolation='Cubic', extension='EXTEND').outputs[0]
    a = n('TexImage', {0: uv}, image=alpha, interpolation='Linear', extension='CLIP').outputs[0]
    b = n('Bump', {'Strength': 0.7, 'Distance': bump, 'Height': n('RGBToBW', {0: col}).outputs[0]})
    s = n('BsdfPrincipled', {'Base Color': col, 'Roughness': rough, 'Specular IOR Level': 0.10,
                             'Normal': b.outputs[0]})
    return n.out(n('MixShader', {0: a, 1: n('BsdfTransparent').outputs[0], 2: s.outputs[0]}).outputs[0])


def flatten_sprite(rgb, a, s=60, amount=0.45):
    from photo import to_lin
    lin = to_lin(rgb)
    lum = np.maximum(lin @ np.array([.2126, .7152, .0722], np.float32), 2e-4)
    m = (a > .5).astype(np.float32)
    den = cv2.GaussianBlur(m, (0, 0), s) + 1e-4
    ill = np.exp(cv2.GaussianBlur(np.log(lum) * m, (0, 0), s) / den)
    ref = np.exp((np.log(lum) * m).sum() / m.sum())
    return np.clip(lin * np.clip((ref / ill) ** amount, .4, 2.5)[..., None], 0.002, 0.85)


def foil(name, base, rough=0.16):
    n = S.N(name)
    nz = n('TexNoise', {'Vector': n('TexCoord').outputs['Object'], 'Scale': 26.0, 'Detail': 3.0}).outputs[0]
    b = n('Bump', {'Strength': 0.35, 'Distance': 0.0012, 'Height': nz})
    p = n('BsdfPrincipled', {'Base Color': (*base, 1), 'Metallic': 1.0, 'Roughness': rough, 'Normal': b.outputs[0]})
    return n.out(p.outputs[0])


def build_balloon():
    """The inflated foil balloon from balloon.py with the picture printed on its front, a weld and a satin ribbon."""
    import balloon as BL
    from photo import to_lin
    p = PROPS['balloon']
    d = BL.shape()
    size = p['frac'] * W * p['y'] / F
    world = lambda q: np.stack([q[:, 0], -q[:, 2], q[:, 1]], -1) * size      # the print faces the room  # noqa: E731
    V, Q, M, UV = [], [], [], []

    def add(verts, quads, mat, uv=None):
        base = sum(len(x) for x in V)
        V.append(np.asarray(verts, float))
        Q.append(np.asarray(quads) + base)
        M.append(np.full(len(quads), mat))
        UV.append(np.asarray(uv if uv is not None else np.zeros((len(verts), 2)), np.float32))
    add(world(d['front']), d['quads'], 0, d['uv'])
    add(world(d['back']), d['quads'][:, ::-1], 1)
    # The heat-sealed edge
    r = world(d['rim'])
    mid = r.mean(0)
    out = r - mid
    out[:, 1] = 0
    out /= np.linalg.norm(out, axis=1)[:, None]
    n = len(r)
    add(np.vstack([r, r + out * 0.013]), [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)], 1)
    # Filling neck, then the ribbon: a flat strip that twists as it hangs and curls at its end
    foot = r[np.argmin(np.abs(r[:, 0] - mid[0]) + 10 * (r[:, 2] - r[:, 2].min()))]
    t = np.linspace(0, 1, 9)[:, None]
    w = (0.020 - 0.011 * np.sin(np.pi * np.minimum(t * 1.3, 1)) ** 1)
    c = foot + np.array([0, 0, 0.012]) - np.array([0, 0, 0.055]) * t
    add(np.vstack([c - [1, 0, 0] * w, c + [1, 0, 0] * w]), [(i, i + 1, 10 + i, 9 + i) for i in range(8)], 1)
    m, L = 420, 0.66
    t = np.linspace(0, 1, m)
    curl = np.clip((t - 0.55) / 0.45, 0, 1) ** 1.4
    a = 2 * np.pi * (1.1 * t + 5.2 * curl)
    rad = 0.004 + 0.020 * curl
    c = np.stack([foot[0] + 0.016 * np.sin(t * 4.2) + rad * np.cos(a), foot[1] + rad * np.sin(a), foot[2] - 0.036 - L * (t - 0.10 * curl)], -1)
    tw = a + 0.6
    side = np.stack([np.cos(tw), np.sin(tw), np.zeros(m)], -1)
    side = side * np.sqrt(1 - 0.55 * curl)[:, None] + np.stack([np.zeros(m), np.zeros(m), np.sqrt(0.55 * curl)], -1)
    add(np.vstack([c - side * 0.0045, c + side * 0.0045]), [(i, i + 1, m + i + 1, m + i) for i in range(m - 1)], 2)

    P, F_, mats, uv = np.vstack(V), np.vstack(Q), np.concatenate(M), np.vstack(UV)
    # Turned a little toward the hearth and leaning back, as they hang
    yaw, tip = math.radians(9), math.radians(-4)
    P = P @ np.array([[1, 0, 0], [0, math.cos(tip), math.sin(tip)], [0, -math.sin(tip), math.cos(tip)]])
    P = P @ np.array([[math.cos(yaw), math.sin(yaw), 0], [-math.sin(yaw), math.cos(yaw), 0], [0, 0, 1]])

    pic = S.np_image('p_balloon', to_lin(np.asarray(Image.open(BL.PHOTO).convert('RGB')).astype(np.float32) / 255) * 0.62, color=True)
    k = S.N('pm_balloon')
    tex = k('TexImage', {0: k('TexCoord').outputs['UV']}, image=pic, interpolation='Cubic', extension='EXTEND').outputs[0]
    printed = k.out(k('BsdfPrincipled', {'Base Color': tex, 'Roughness': 0.45, 'Specular IOR Level': 0.12, 'Coat Weight': 0.75,
                                         'Coat Roughness': 0.045}).outputs[0])
    skin = [printed, foil('foil_gold', (0.66, 0.46, 0.22), 0.30), foil('ribbon', (0.55, 0.030, 0.028), 0.30)]

    def mesh(name):
        ob = S.mesh_ob(name, P, F_, None, smooth=True, pid=30)
        for x in skin:
            ob.data.materials.append(x)
        ob.data.polygons.foreach_set('material_index', mats.astype(np.int32))
        lay = ob.data.uv_layers.new(name='UVMap')
        vi = np.empty(len(ob.data.loops), np.int32)
        ob.data.loops.foreach_get('vertex_index', vi)
        lay.data.foreach_set('uv', uv[vi].reshape(-1))
        ob.location = place('balloon')
        return ob
    ob, solid = mesh('prop_balloon'), mesh('balloon_s0')
    solid.visible_camera = False
    e = bpy.data.objects.new('ctl_balloon', None)
    S.link(e)
    return ob, e, [solid]


def build(key):
    """Returns (relief object, control, [shadow solids])."""
    if key == 'balloon':
        return build_balloon()
    p = PROPS[key]
    im = sprite(p['src'])
    h, w = im.shape[:2]
    rgb, a = im[..., :3], im[..., 3]
    # bleed colour outward so edges never pick up the matte
    fill = cv2.inpaint(np.uint8(rgb * 255), np.uint8(a < .9), 3, cv2.INPAINT_TELEA).astype(np.float32) / 255
    alb = S.np_image('p_' + key, flatten_sprite(fill, a) * (1.35 if key == 'chair' else 1.0), color=True)
    alp = S.np_image('pa_' + key, np.clip((a - .35) / .5, 0, 1))
    z = chair_height(h, w) if key == 'chair' else book_height(h, w)
    z = cv2.GaussianBlur(z, (0, 0), 2.2)
    WW = p['frac'] * W * p['y'] / F
    step = 2
    gx, gy = np.arange(0, w, step), np.arange(0, h, step)
    GX, GY = np.meshgrid(gx, gy)
    c = place(key)
    # displace along the view ray so the silhouette never moves
    X = (GX / w - .5) * WW
    Z = -(GY - h / 2) / w * WW
    P = np.stack([c[0] + X, np.full_like(X, c[1]), c[2] + Z], -1)
    o = np.array([0, 0, EYE])
    P = o + (P - o) * (1 - z[GY, GX] * WW / c[1])[..., None]
    P -= c
    nr, nc = GX.shape
    idx = np.arange(nr * nc).reshape(nr, nc)
    f = np.stack([idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]], -1).reshape(-1, 4)
    amax = cv2.dilate(a, np.ones((5, 5)))[GY, GX]
    f = f[(amax.reshape(-1)[f] > .1).any(1)]
    mat = prop_mat('pm_' + key, alb, alp, 0.85 if key == 'chair' else 0.7, 0.004 if key == 'chair' else 0.001)
    ob = S.mesh_ob('prop_' + key, P.reshape(-1, 3), f, mat, smooth=True, pid=30)
    uvl = ob.data.uv_layers.new(name='UVMap')
    vi = np.empty(len(ob.data.loops), np.int32)
    ob.data.loops.foreach_get('vertex_index', vi)
    uv = np.stack([(GX.reshape(-1) + .5) / w, 1 - (GY.reshape(-1) + .5) / h], -1)[vi]
    uvl.data.foreach_set('uv', uv.reshape(-1).astype(np.float32))
    ob.location = c

    n = S.N('solid_' + key)
    mt = n.out(n('BsdfDiffuse', {0: (0.16, 0.10, 0.065, 1) if key == 'chair' else (0.45, 0.36, 0.24, 1)}).outputs[0])
    solids = []

    def bx(cx, cy, cz, sx, sy, sz, rx=0, rz=0, r=0.03):
        o_ = S.box(f'{key}_s{len(solids)}', -sx / 2, sx / 2, -sy / 2, sy / 2, -sz / 2, sz / 2, mt, bevel=min(r, sx / 3, sy / 3, sz / 3))
        o_.location = (cx, cy, cz)
        o_.rotation_euler = (rx, 0, rz)
        solids.append(o_)
    if key == 'chair':
        # wing chair in its own frame, front = -y, origin at the sprite centre
        bx(0, 0.02, -0.14, .60, .62, .26)
        bx(0, .30, .20, .58, .14, .74, rx=-.16, r=.05)
        for s in (-1, 1):
            bx(s * .31, .02, -.02, .13, .60, .46, r=.05)
            bx(s * .30, .20, .30, .07, .24, .44, rx=-.12)
            bx(s * .26, -.25, -.38, .05, .05, .26, r=.01)
            bx(s * .26, .27, -.38, .05, .05, .26, r=.01)
        rz = -0.52
    else:
        for s in (-1, 1):
            bx(s * .12, 0, .012 * 1, .235, .32, .035, r=.006)
        rz = 0.25
    e = bpy.data.objects.new('ctl_' + key, None)
    S.link(e)
    for o_ in solids:
        o_.parent = e
        o_.visible_camera = False
    e.location = c + (np.array([0.02, 0.10, 0]) if key == 'chair' else np.array([0, 0.02, 0]))
    e.rotation_euler = (0, 0, rz) if key == 'chair' else (0.95, 0.0, rz)
    return ob, e, solids
