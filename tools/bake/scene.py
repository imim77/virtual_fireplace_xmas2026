"""Builds the camera-matched cabin in Blender (bpy) for light baking.

The photo supplies surface colour, projected from the camera onto real geometry; the Malm,
slate, logs, coals and chandelier are modelled. Every light sits in its own named group so
bake.py can path-trace it alone.
"""
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Vector, noise as mnoise

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from calib import *  # noqa: E402,F403

IDS = {}          # object name -> pass index, used when flattening the photo's own lighting
LIGHTS = {}       # layer name -> list of light objects


# ---------------------------------------------------------------- helpers
def link(ob, coll=None):
    (coll or bpy.context.scene.collection).objects.link(ob)
    return ob


def mesh_ob(name, verts, faces, mat=None, smooth=False, pid=0):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], [tuple(map(int, f)) for f in faces])
    me.update()
    if mat:
        me.materials.append(mat)
    if smooth:
        me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    ob = bpy.data.objects.new(name, me)
    ob.pass_index = pid
    return link(ob)


def grid_ob(name, P, mat=None, smooth=True, pid=0, closed_u=False, attrs=None):
    """P: (nu, nv, 3) vertex lattice."""
    nu, nv = P.shape[:2]
    idx = np.arange(nu * nv).reshape(nu, nv)
    if closed_u:
        idx = np.vstack([idx, idx[:1]])
    f = np.stack([idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]], -1).reshape(-1, 4)
    me = bpy.data.meshes.new(name)
    me.vertices.add(nu * nv)
    me.vertices.foreach_set('co', P.reshape(-1).astype(np.float32))
    me.loops.add(f.size)
    me.loops.foreach_set('vertex_index', f.reshape(-1).astype(np.int32))
    me.polygons.add(len(f))
    me.polygons.foreach_set('loop_start', np.arange(0, f.size, 4, dtype=np.int32))
    me.update(calc_edges=True)
    for k, v in (attrs or {}).items():
        a = me.attributes.new(k, 'FLOAT', 'POINT')
        a.data.foreach_set('value', v.reshape(-1).astype(np.float32))
    if smooth:
        me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    if mat:
        me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    ob.pass_index = pid
    return link(ob)


def lathe(name, prof, mat, cx=0.0, cy=HEARTH_Y, seg=256, pid=0):
    prof = np.asarray(prof, float)
    a = np.linspace(0, 2 * np.pi, seg, endpoint=False)
    P = np.zeros((seg, len(prof), 3))
    P[..., 0] = cx + prof[None, :, 0] * np.sin(a)[:, None]
    P[..., 1] = cy - prof[None, :, 0] * np.cos(a)[:, None]
    P[..., 2] = prof[None, :, 1]
    return grid_ob(name, P[::-1], mat, pid=pid, closed_u=True)


def box(name, x0, x1, y0, y1, z0, z1, mat, pid=0, bevel=0.0):
    v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    ob = mesh_ob(name, v, f, mat, pid=pid)
    if bevel:
        m = ob.modifiers.new('b', 'BEVEL')
        m.width, m.segments = bevel, 3
    return ob


def tube(name, a, b, r, mat, seg=32, r2=None):
    a, b = Vector(a), Vector(b)
    d = (b - a).normalized()
    u = d.orthogonal().normalized()
    w = d.cross(u)
    ang = np.linspace(0, 2 * np.pi, seg, endpoint=False)
    rows = []
    for p, rr in ((a, 1e-4), (a, r), (b, r2 or r), (b, 1e-4)):
        rows.append([p + (u * math.cos(t) + w * math.sin(t)) * rr for t in ang])
    ob = grid_ob(name, np.array(rows).transpose(1, 0, 2), mat, closed_u=True)
    m = ob.modifiers.new('es', 'EDGE_SPLIT')
    m.split_angle = math.radians(40)
    return ob


def fbm(P, scale, octaves=5, gain=0.5, seed=0.0):
    off = Vector((seed * 13.1, seed * 7.7, seed * 3.3))
    flat = P.reshape(-1, 3)
    out = np.empty(len(flat))
    for i, p in enumerate(flat):
        out[i] = mnoise.fractal(Vector(p) * scale + off, gain and 1.0, 2.0, octaves)
    return out.reshape(P.shape[:-1])


def ridged(P, scale, seed=0.0):
    off = Vector((seed * 5.1, seed * 9.7, seed * 2.3))
    flat = P.reshape(-1, 3)
    out = np.empty(len(flat))
    for i, p in enumerate(flat):
        d, _ = mnoise.voronoi(Vector(p) * scale + off)
        out[i] = d[1] - d[0]
    return out.reshape(P.shape[:-1])


# ---------------------------------------------------------------- materials
class N:
    """Tiny node-graph helper."""

    def __init__(self, name):
        self.mat = bpy.data.materials.new(name)
        self.mat.use_nodes = True
        self.t = self.mat.node_tree
        self.t.nodes.clear()

    def __call__(self, kind, inputs=None, **props):
        n = self.t.nodes.new('ShaderNode' + kind)
        for k, v in props.items():
            setattr(n, k, v)
        for k, v in (inputs or {}).items():
            if hasattr(v, 'is_output'):
                self.t.links.new(v, n.inputs[k])
            else:
                n.inputs[k].default_value = v
        return n

    def math(self, op, a, b=0.0, c=0.0):
        return self('Math', {0: a, 1: b, 2: c}, operation=op).outputs[0]

    def ramp(self, fac, stops):
        n = self('ValToRGB', {0: fac})
        e = n.color_ramp.elements
        while len(e) < len(stops):
            e.new(0.5)
        for el, (p, c) in zip(e, stops):
            el.position = p
            el.color = (*c, 1) if len(c) == 3 else c
        return n.outputs[0]

    def out(self, surf, sampled=True):
        self('OutputMaterial', {'Surface': surf})
        if not sampled:
            self.mat.cycles.emission_sampling = 'NONE'
        return self.mat


def camera_uv(n):
    pos = n('NewGeometry').outputs['Position']
    s = n('SeparateXYZ', {0: pos})
    x, y, z = s.outputs
    y = n.math('MAXIMUM', y, 0.05)
    u = n.math('ADD', n.math('DIVIDE', n.math('MULTIPLY', x, F / W), y), CX / W)
    v = n.math('ADD', n.math('DIVIDE', n.math('MULTIPLY', n.math('SUBTRACT', z, EYE), F / H), y), 1 - CY / H)
    return n('CombineXYZ', {0: u, 1: v}).outputs[0]


IMAGES = {}


def np_image(name, arr, color=False):
    """arr: (H, W, 3|1) float, top row first."""
    h, w = arr.shape[:2]
    a = np.ones((h, w, 4), np.float32)
    a[..., :3] = arr if arr.ndim == 3 else arr[..., None]
    im = bpy.data.images.new(name, w, h, alpha=False, float_buffer=True)
    im.colorspace_settings.name = 'Linear Rec.709' if color else 'Non-Color'
    im.pixels.foreach_set(a[::-1].reshape(-1))
    im.pack()
    IMAGES[name] = im
    return im


def photo_mat(name, rough=0.6, spec=0.5, bump=0.004, mask=None, sheen=0.0, coat=0.0, sss=0.0, glow=False, gain=1.0):
    n = N(name)
    uv = camera_uv(n)
    tex = n('TexImage', {0: uv}, image=IMAGES['albedo'], interpolation='Cubic', extension='MIRROR')
    col = tex.outputs[0]
    if gain != 1.0:
        col = n('Mix', {0: 1.0, 6: col, 7: (gain, gain, gain, 1)}, data_type='RGBA', blend_type='MULTIPLY').outputs[2]
    hgt = n('TexImage', {0: uv}, image=IMAGES['height'], interpolation='Cubic', extension='MIRROR').outputs[0]
    b = n('Bump', {'Strength': 0.9, 'Distance': bump, 'Height': hgt})
    r = n.math('ADD', rough, n.math('MULTIPLY', n.math('SUBTRACT', 0.5, hgt), 0.25))
    p = n('BsdfPrincipled', {'Base Color': col, 'Roughness': r, 'Specular IOR Level': spec, 'Normal': b.outputs[0],
                             'Sheen Weight': sheen, 'Sheen Roughness': 0.4, 'Coat Weight': coat,
                             'Coat Roughness': 0.18})
    if sss:
        p.inputs['Subsurface Weight'].default_value = sss
        p.inputs['Subsurface Radius'].default_value = (0.02, 0.014, 0.008)
        p.inputs['Subsurface Scale'].default_value = 1.0
    surf = p.outputs[0]
    if glow:
        gm = n('TexImage', {0: uv}, image=IMAGES['m_bulbglow'], interpolation='Linear', extension='CLIP').outputs[0]
        n.t.links.new(n.math('MULTIPLY', gm, n.math('MULTIPLY', n('Value', label='BULB').outputs[0], 5.0)), p.inputs['Emission Strength'])
        p.inputs['Emission Color'].default_value = (1.0, 0.60, 0.25, 1)
    if mask:
        m = n('TexImage', {0: uv}, image=IMAGES[mask], interpolation='Linear', extension='CLIP').outputs[0]
        surf = n('MixShader', {0: m, 1: n('BsdfTransparent').outputs[0], 2: surf}).outputs[0]
    return n.out(surf, sampled=False)


def enamel(name, base, rough=0.12, coat=1.0, peel=0.00012, metallic=0.0):
    n = N(name)
    nz = n('TexNoise', {'Scale': 160.0, 'Detail': 2.0}).outputs[0]
    dirt = n('TexNoise', {'Scale': 6.0, 'Detail': 6.0, 'Roughness': 0.65}).outputs[0]
    b = n('Bump', {'Strength': 1.0, 'Distance': peel, 'Height': nz})
    r = n.math('ADD', rough, n.math('MULTIPLY', dirt, 0.12))
    p = n('BsdfPrincipled', {'Base Color': (*base, 1), 'Roughness': r, 'Metallic': metallic, 'Coat Weight': coat,
                             'Coat Roughness': 0.05, 'Normal': b.outputs[0], 'Coat Normal': b.outputs[0]})
    return n.out(p.outputs[0])


def iron(name, base=(0.018, 0.017, 0.016), rough=0.46):
    n = N(name)
    nz = n('TexNoise', {'Scale': 240.0, 'Detail': 4.0, 'Roughness': 0.6}).outputs[0]
    wear = n('TexNoise', {'Scale': 9.0, 'Detail': 6.0, 'Roughness': 0.7}).outputs[0]
    b = n('Bump', {'Strength': 0.8, 'Distance': 0.0006, 'Height': nz})
    p = n('BsdfPrincipled', {'Base Color': (*base, 1), 'Roughness': n.math('ADD', rough - 0.1, n.math('MULTIPLY', wear, 0.25)),
                             'Specular IOR Level': 0.6, 'Normal': b.outputs[0]})
    return n.out(p.outputs[0])


def emitter(name, color, strength):
    n = N(name)
    return n.out(n('Emission', {0: (*color, 1), 1: strength}).outputs[0])


def slate_mat():
    n = N('slate')
    geo = n('NewGeometry').outputs['Position']
    s = n('SeparateXYZ', {0: geo})
    dx, dy = s.outputs[0], n.math('SUBTRACT', s.outputs[1], HEARTH_Y)
    ang = n.math('ADD', n.math('ARCTAN2', dx, dy), 0.02)
    seg = n.math('MULTIPLY', ang, 8 / (2 * math.pi))
    fr = n.math('ABSOLUTE', n.math('SUBTRACT', n.math('FRACT', seg), 0.5))
    rad = n.math('SQRT', n.math('ADD', n.math('MULTIPLY', dx, dx), n.math('MULTIPLY', dy, dy)))
    dist = n.math('MULTIPLY', n.math('SUBTRACT', 0.5, fr), n.math('MULTIPLY', rad, 2 * math.pi / 8))
    wob = n('TexNoise', {'Vector': geo, 'Scale': 14.0, 'Detail': 3.0}).outputs[0]
    dist = n.math('ADD', dist, n.math('MULTIPLY', n.math('SUBTRACT', wob, 0.5), 0.006))
    grout = n.math('SUBTRACT', 1.0, n.math('SMOOTH_MIN', n.math('DIVIDE', dist, 0.006), 1.0, 0.3))
    grout = n.math('MAXIMUM', grout, 0.0)
    cell = n('TexWhiteNoise', {'W': n.math('FLOOR', seg)}, noise_dimensions='1D').outputs[0]
    cleft = n('TexNoise', {'Vector': n('Mapping', {'Vector': geo, 'Scale': (1.0, 1.6, 6.0)}).outputs[0], 'Scale': 5.0,
                           'Detail': 12.0, 'Roughness': 0.62, 'Distortion': 0.8}).outputs[0]
    fine = n('TexNoise', {'Vector': geo, 'Scale': 60.0, 'Detail': 8.0, 'Roughness': 0.7}).outputs[0]
    tone = n.math('ADD', n.math('MULTIPLY', cleft, 0.75), n.math('MULTIPLY', cell, 0.22))
    col = n.ramp(tone, [(0.22, (0.016, 0.019, 0.022)), (0.5, (0.038, 0.042, 0.045)), (0.66, (0.062, 0.062, 0.060)),
                        (0.86, (0.10, 0.088, 0.072))])
    col = n('Mix', {0: grout, 6: col, 7: (0.16, 0.135, 0.105, 1)}, data_type='RGBA').outputs[2]
    h = n.math('ADD', n.math('MULTIPLY', cleft, 0.8), n.math('MULTIPLY', fine, 0.14))
    h = n.math('SUBTRACT', h, n.math('MULTIPLY', grout, 0.35))
    b = n('Bump', {'Strength': 1.0, 'Distance': 0.010, 'Height': h})
    r = n.math('ADD', 0.34, n.math('MULTIPLY', fine, 0.34))
    p = n('BsdfPrincipled', {'Base Color': col, 'Roughness': r, 'Specular IOR Level': 0.55, 'Normal': b.outputs[0]})
    return n.out(p.outputs[0])


def log_mat(name, birch=False):
    """Charred firewood: checked black char, grey ash on the ridges, ember light in the deepest checks."""
    n = N(name)
    at_ = lambda k: n('Attribute', attribute_name=k).outputs['Fac']  # noqa: E731
    char, crack, end, ash = at_('char'), at_('crack'), at_('end'), at_('ash')
    geo = n('NewGeometry').outputs['Position']
    fine = n('TexNoise', {'Vector': geo, 'Scale': 95.0, 'Detail': 8.0, 'Roughness': 0.72}).outputs[0]
    if birch:
        streak = n('TexNoise', {'Vector': n('Mapping', {'Vector': geo, 'Scale': (6, 40, 40)}).outputs[0], 'Scale': 2.2,
                                'Detail': 6.0}).outputs[0]
        bark = n.ramp(streak, [(0.34, (0.035, 0.026, 0.02)), (0.44, (0.42, 0.36, 0.29)), (0.75, (0.66, 0.60, 0.52))])
    else:
        bark = n.ramp(fine, [(0.25, (0.03, 0.018, 0.011)), (0.55, (0.105, 0.062, 0.036)), (0.8, (0.22, 0.15, 0.10))])
    coal = n.ramp(fine, [(0.3, (0.006, 0.0055, 0.005)), (0.62, (0.022, 0.020, 0.019)), (0.85, (0.085, 0.080, 0.075))])
    col = n('Mix', {0: char, 6: bark, 7: coal}, data_type='RGBA').outputs[2]
    wood = n.ramp(fine, [(0.3, (0.075, 0.034, 0.015)), (0.7, (0.21, 0.108, 0.048))])
    endcol = n('Mix', {0: n.math('MULTIPLY', char, 0.82), 6: wood, 7: coal}, data_type='RGBA').outputs[2]
    col = n('Mix', {0: end, 6: col, 7: endcol}, data_type='RGBA').outputs[2]
    col = n('Mix', {0: ash, 6: col, 7: (0.24, 0.22, 0.205, 1)}, data_type='RGBA').outputs[2]
    b = n('Bump', {'Strength': 1.0, 'Distance': 0.0035, 'Height': fine})
    p = n('BsdfPrincipled', {'Base Color': col, 'Roughness': 0.82, 'Specular IOR Level': 0.35, 'Normal': b.outputs[0]})
    glow = n.math('MULTIPLY', crack, n.math('ADD', 0.35, n.math('MULTIPLY', fine, 1.3)))
    p.inputs['Emission Color'].default_value = (1.0, 0.17, 0.018, 1)
    n.t.links.new(n.math('MULTIPLY', glow, n('Value', label='EMBER').outputs[0]), p.inputs['Emission Strength'])
    return n.out(p.outputs[0], sampled=False)


def coal_mat():
    n = N('coals')
    geo = n('NewGeometry').outputs['Position']
    a = n('TexNoise', {'Vector': geo, 'Scale': 26.0, 'Detail': 9.0, 'Roughness': 0.66}).outputs[0]
    v = n('TexVoronoi', {'Vector': geo, 'Scale': 75.0}, feature='DISTANCE_TO_EDGE').outputs[0]
    rnd = n('ObjectInfo').outputs['Random']
    heat = n('Attribute', attribute_name='heat').outputs['Fac']
    col = n.ramp(a, [(0.35, (0.010, 0.009, 0.008)), (0.58, (0.05, 0.045, 0.042)), (0.70, (0.32, 0.30, 0.285))])
    b = n('Bump', {'Strength': 1.0, 'Distance': 0.006, 'Height': a})
    p = n('BsdfPrincipled', {'Base Color': col, 'Roughness': 0.93, 'Normal': b.outputs[0]})
    vein = n.math('POWER', n.math('MAXIMUM', n.math('SUBTRACT', 1.0, n.math('MULTIPLY', v, 9.0)), 0.0), 2.0)
    body = n.math('POWER', n.math('MAXIMUM', n.math('SUBTRACT', 0.62, a), 0.0), 1.4)
    # Coals breathe from the gaps: bright in the crevices, ash-skinned on top
    ao = n('AmbientOcclusion', {'Distance': 0.035}, samples=6).outputs['AO']
    gap = n.math('POWER', n.math('SUBTRACT', 1.0, ao), 1.3)
    nz = n('SeparateXYZ', {0: n('NewGeometry').outputs['Normal']}).outputs[2]
    skin = n.math('SUBTRACT', 1.0, n.math('MULTIPLY', n.math('MAXIMUM', nz, 0.0), 0.80))
    e = n.math('ADD', n.math('MULTIPLY', n.math('MULTIPLY', body, skin), 3.6), n.math('MULTIPLY', gap, 1.7))
    e = n.math('ADD', e, n.math('MULTIPLY', n.math('MULTIPLY', vein, skin), 0.10))
    g = n.math('MULTIPLY', e, n.math('POWER', heat, 1.6))
    temp = n.ramp(g, [(0.0, (1.0, 0.075, 0.004)), (0.25, (1.0, 0.19, 0.02)), (0.8, (1.0, 0.40, 0.085))])
    g = n.math('MULTIPLY', g, n('Value', label='EMBER').outputs[0])
    n.t.links.new(temp, p.inputs['Emission Color'])
    n.t.links.new(g, p.inputs['Emission Strength'])
    _ = rnd
    return n.out(p.outputs[0], sampled=False)


def set_ember(v):
    for m in bpy.data.materials:
        if m.node_tree:
            for nd in m.node_tree.nodes:
                if nd.label == 'EMBER':
                    nd.outputs[0].default_value = v
                elif nd.label == 'BULB':
                    pass


def set_bulbs(v):
    for m in bpy.data.materials:
        if m.node_tree:
            for nd in m.node_tree.nodes:
                if nd.label == 'BULB':
                    nd.outputs[0].default_value = v


# ---------------------------------------------------------------- room
def build_room():
    wood = photo_mat('ceiling', rough=0.55, spec=0.35, bump=0.006)
    beam = photo_mat('beam', rough=0.62, spec=0.3, bump=0.006)
    floor = photo_mat('floor', rough=0.30, spec=0.5, bump=0.0022, coat=0.25)
    frame = photo_mat('frame', rough=0.48, spec=0.4, bump=0.003)
    cab = photo_mat('cabinet', rough=0.30, spec=0.5, bump=0.0015, coat=0.35)
    rug = photo_mat('rug', rough=1.0, spec=0.1, bump=0.008, sheen=0.25)

    fl = [(-5, 2.0, 0), (5, 2.0, 0), (5, WALL_Y + .02, 0), (-5, WALL_Y + .02, 0)]
    mesh_ob('floor', fl, [(0, 1, 2, 3)], floor, pid=1)
    rugpx = [(446, 781), (1131, 781), (1286, 925), (314, 925)]
    r = [on_floor(px, py, 0.006) for px, py in rugpx]
    n = 60
    P = np.zeros((n, n, 3))
    for i in range(n):
        for j in range(n):
            u, v = i / (n - 1), j / (n - 1)
            top = np.array(r[0]) * (1 - u) + np.array(r[1]) * u
            bot = np.array(r[3]) * (1 - u) + np.array(r[2]) * u
            P[i, j] = top * (1 - v) + bot * v
    grid_ob('rug', P, rug, pid=2)

    # Window wall with real openings: a thin camera-facing face plus a deeper hidden core that shapes moonlight
    def wall(name, y, depth, mat, pid):
        cu = bpy.data.curves.new(name, 'CURVE')
        cu.dimensions = '2D'
        cu.fill_mode = 'BOTH'
        cu.extrude = depth / 2
        outline = [(800, -270), (1520, 700), (1520, 760), (80, 760), (80, 700)]
        for poly in [outline] + PANES:
            sp = cu.splines.new('POLY')
            sp.points.add(len(poly) - 1)
            for pt, (px, py) in zip(sp.points, poly):
                x, _, z = at(px, py, WALL_Y)
                pt.co = (x, z, 0, 1)
            sp.use_cyclic_u = True
        ob = link(bpy.data.objects.new(name, cu))
        ob.rotation_euler = (math.pi / 2, 0, 0)
        ob.location = (0, y + depth / 2, 0)
        cu.materials.append(mat)
        ob.pass_index = pid
        return ob
    wall('frames', WALL_Y, 0.02, frame, 3)
    core = wall('frames_core', WALL_Y + 0.021, 0.09, frame, 3)
    core.visible_camera = False

    # Glass: transmits freely, mirrors the lit room faintly like a night window
    g = N('glass')
    fres = g('Fresnel', {'IOR': 1.52}).outputs[0]
    ripple = g('Bump', {'Strength': 0.25, 'Distance': 0.002,
                        'Height': g('TexNoise', {'Scale': 2.2, 'Detail': 1.0}).outputs[0]})
    gl = g('BsdfAnisotropic', {'Roughness': 0.012, 'Normal': ripple.outputs[0]})
    lp = g('LightPath').outputs['Is Camera Ray']
    fac = g.math('MULTIPLY', g.math('MINIMUM', g.math('MULTIPLY', fres, 1.9), 1.0), lp)
    glass = g.out(g('MixShader', {0: fac, 1: g('BsdfTransparent').outputs[0], 2: gl.outputs[0]}).outputs[0])
    gy = WALL_Y + 0.016
    mesh_ob('glass', [(-4.5, gy, 0), (4.5, gy, 0), (4.5, gy, 5.2), (-4.5, gy, 5.2)], [(0, 1, 2, 3)], glass, pid=4)

    # Snow drifted against the outside of each pane, deeper in the corners
    n = N('snow')
    nz = n('TexNoise', {'Scale': 130.0, 'Detail': 4.0}).outputs[0]
    sb = n('Bump', {'Strength': 0.6, 'Distance': 0.002, 'Height': nz})
    snow = n.out(n('BsdfPrincipled', {'Base Color': (0.86, 0.89, 0.93, 1), 'Roughness': 0.75, 'Normal': sb.outputs[0],
                                      'Subsurface Weight': 0.4, 'Subsurface Scale': 0.02}).outputs[0])
    for k, pane in enumerate(PANES):
        yb = max(p[1] for p in pane)
        xs = [p[0] for p in pane if p[1] == yb]
        x0, _, zb = at(min(xs) - 3, yb + 2, WALL_Y)
        x1 = at(max(xs) + 3, yb, WALL_Y)[0]
        nu, nv = 90, 12
        t = np.linspace(0, 1, nu)
        span = x1 - x0
        nse = np.array([mnoise.fractal(Vector((x0 + span * u, k * 3.7, 0)) * 3.0, 1.0, 2.0, 4) for u in t])
        edge = np.exp(-t * span / 0.16) + 0.8 * np.exp(-(1 - t) * span / 0.13)
        hh = np.clip(0.028 + 0.078 * edge + 0.022 * nse, 0.008, 0.15)
        P = np.zeros((nu, nv, 3))
        for j, q in enumerate(np.linspace(0, 1, nv)):
            P[:, j, 0] = x0 + span * t
            P[:, j, 1] = gy + 0.004 + 0.085 * q ** 1.6
            P[:, j, 2] = zb + hh * np.sin(np.pi * (0.0 + 0.5 * min(1, q * 2.4))) ** 0.7
        P[:, 0, 2] = zb
        grid_ob(f'drift{k}', P, snow, pid=12)

    # Roof boards and rafters
    for side, rafters in RAFTERS.items():
        def ln(line, y, ylen=(-160, 760)):
            (x0, y0), (x1, y1) = line
            s = (x1 - x0) / (y1 - y0)
            return [np.array(at(x0 + s * (yy - y0), yy, y)) for yy in ylen]
        near = rafters[0]
        a = ln(near[2], near[0])
        o = np.array([0, 0, EYE])
        pull = [o + (p - o) * np.array([1, 0, 1]) + np.array([0, 2.0 - near[0], 0]) for p in a]
        for p, q in zip(pull, a):
            p[0], p[2] = q[0], q[2]
        strips = [pull] + [ln(rf[2], rf[0]) for rf in rafters]
        strips.append([p + np.array([0, 0.25, 0]) for p in strips[-1]])
        v, f = [], []
        for s in strips:
            v += s
        for i in range(len(strips) - 1):
            f.append((2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2))
        mesh_ob('deck' + side, v, f, wood, pid=5)
        for k, (y0, y1, l0, l1, l2) in enumerate(rafters):
            v = ln(l0, y0) + ln(l1, y0) + ln(l2, y1)
            back = [np.array([p[0], y1, p[2]]) for p in v[:2]]
            v += back
            mesh_ob(f'rafter{side}{k}', v, [(0, 1, 3, 2), (2, 3, 5, 4), (4, 5, 7, 6)], beam, pid=6)

    # Sideboards
    for sgn, nm in ((-1, 'L'), (1, 'R')):
        xf, xb = sgn * 2.68, sgn * 3.35
        box('cab' + nm, min(xf, xb), max(xf, xb), 2.05, 5.78, 0.215, 0.70, cab, pid=7)
        for y in (5.45, 3.2):
            tube(f'cableg{nm}{y}', (sgn * 2.75, y, 0.22), (sgn * 2.74, y, 0.0), 0.028, cab, r2=0.017)

    # Unseen half of the cabin behind the camera, so bounce light has somewhere to go
    n = N('backroom')
    dark = n.out(n('BsdfDiffuse', {0: (0.20, 0.095, 0.042, 1)}).outputs[0])
    y0, y1 = -2.5, 2.02
    v = []
    for y in (y0, y1):
        v += [(-3.75, y, 0), (0, y, 4.95), (3.75, y, 0)]
    mesh_ob('back', v, [(0, 3, 4, 1), (1, 4, 5, 2), (0, 2, 5, 3), (0, 1, 2)], dark)


# ---------------------------------------------------------------- photographed furniture as relief geometry
def relief(name, mask, depth_fn, mat, pid, step=1.5, pad=3):
    ys, xs = np.where(mask > 0.02)
    x0, x1, y0, y1 = xs.min() - pad, xs.max() + pad, ys.min() - pad, ys.max() + pad
    gx, gy = np.arange(x0, x1, step), np.arange(y0, y1, step)
    PX, PY = np.meshgrid(gx, gy)
    D = depth_fn(PX, PY)
    keep = mask[np.clip(PY.astype(int), 0, H - 1), np.clip(PX.astype(int), 0, W - 1)] > 0.01
    X = (PX - CX) * D / F
    Z = EYE - (PY - CY) * D / F
    P = np.stack([X, D, Z], -1)
    nr, nc = PX.shape
    idx = np.arange(nr * nc).reshape(nr, nc)
    ok = keep[:-1, :-1] | keep[1:, :-1] | keep[1:, 1:] | keep[:-1, 1:]
    # Do not bridge separate parts that sit at different depths
    dd = np.maximum.reduce([np.abs(D[:-1, :-1] - D[1:, 1:]), np.abs(D[1:, :-1] - D[:-1, 1:])])
    ok &= dd < 0.12
    f = np.stack([idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]], -1)[ok]
    ob = mesh_ob(name, P.reshape(-1, 3), f, mat, smooth=True, pid=pid)
    return ob


def plane_depth(PX, PY, p0, nrm):
    nrm = np.asarray(nrm, float)
    den = nrm[0] * (PX - CX) / F + nrm[1] - nrm[2] * (PY - CY) / F
    return np.dot(np.asarray(p0) - np.array([0, 0, EYE]), nrm) / den


def build_furniture(masks):
    hide = photo_mat('sling', rough=0.75, spec=0.25, bump=0.014, mask='m_sling', sheen=0.35, sss=0.0)
    leg = photo_mat('slinglegs', rough=0.45, spec=0.4, bump=0.002, mask='m_slinglegs')
    bsk = photo_mat('basket', rough=0.8, spec=0.25, bump=0.016, mask='m_basket')
    grn = photo_mat('garland', rough=0.6, spec=0.3, bump=0.03, mask='m_garland', glow=True)

    fl, fr, rl = (np.array(on_floor(*p)) for p in ((305, 857), (450, 812), (212, 818)))
    up = np.array([0, 0, 1.0])
    w = (fr - fl) / np.linalg.norm(fr - fl)
    seat_h = 0.41
    s0 = fl + up * seat_h
    dback = (rl - fl) / np.linalg.norm(rl - fl)
    sb = fl + dback * 0.58 + up * (seat_h - 0.05)
    tl = np.array(at(212, 623, sb[1] + 0.17))
    n_seat = np.cross(w, sb - s0)
    n_back = np.cross(w, tl - sb)
    junction = lambda px: 748 + (px - 245) * (708 - 748) / (387 - 245)  # noqa: E731
    rng = np.random.default_rng(4)
    from scipy.ndimage import gaussian_filter
    fluff = gaussian_filter(rng.normal(size=(H, W)), 4) * 4 * 0.5 + gaussian_filter(rng.normal(size=(H, W)), 11) * 11 * 0.6
    wool = masks['wool']

    def d_body(PX, PY):
        ds, db = plane_depth(PX, PY, s0, n_seat), plane_depth(PX, PY, sb, n_back)
        t = np.clip((PY - junction(PX)) / 14 + 0.5, 0, 1)
        t = t * t * (3 - 2 * t)
        d = db * (1 - t) + ds * t
        iy, ix = np.clip(PY.astype(int), 0, H - 1), np.clip(PX.astype(int), 0, W - 1)
        return d - wool[iy, ix] * (0.045 + 0.013 * fluff[iy, ix])
    relief('slingbody', masks['sling'], d_body, hide, 8)
    for key, p0, d in (('front', fl, fr - fl), ('side', fl, rl - fl), ('rear', rl, fr - fl)):
        nrm = np.cross(d, up)
        relief('sling_' + key, masks['sling_' + key], lambda PX, PY, p0=p0, nrm=nrm: plane_depth(PX, PY, p0, nrm), leg, 9)

    zc, r = 5.27, 0.292
    hw = 63.0

    def d_basket(PX, PY):
        t = np.clip((PX - 1275) / hw, -1, 1)
        d = zc - r * np.sqrt(np.maximum(1 - t * t, 0.0))
        logs = np.clip((706 - PY) / 8, 0, 1)
        prof = np.zeros_like(PX)
        for cx, half in ((1231, 11), (1255, 13), (1283, 16), (1318, 14)):
            q = np.clip((PX - cx) / half, -1, 1)
            prof = np.maximum(prof, half / F * zc * np.sqrt(1 - q * q))
        return d * (1 - logs) + (zc - 0.02 - prof) * logs
    relief('basket', masks['basket'], d_basket, bsk, 10)
    core = lathe('basket_core', [(0.27, 0.0), (0.285, 0.36), (0.18, 0.40), (0.16, 0.60), (0.0, 0.60)], bsk, cx=(1275 - CX) * zc / F, cy=zc + 0.01, seg=48)
    core.visible_camera = False

    for sgn, nm in ((-1, 'L'), (1, 'R')):
        def d_gar(PX, PY, sgn=sgn):
            d = plane_depth(PX, PY, (sgn * 2.83, 0, 0), (1, 0, 0))
            iy, ix = np.clip(PY.astype(int), 0, H - 1), np.clip(PX.astype(int), 0, W - 1)
            return np.clip(d, 2.2, 6.0) * (1 + 0.012 * fluff[iy, ix])
        m = masks['garland'].copy()
        if sgn < 0:
            m[:, W // 2:] = 0
        else:
            m[:, :W // 2] = 0
        relief('garland' + nm, m, d_gar, grn, 11)


# ---------------------------------------------------------------- the Malm
HOOD_R0, HOOD_Z0 = 0.572, 0.435
NECK_R, NECK_Z = 0.134, 1.262
ARCH_TOP = 0.945


def hood_r(z):
    t = np.clip((z - HOOD_Z0) / (NECK_Z - HOOD_Z0), 0, 1)
    return HOOD_R0 + (NECK_R - HOOD_R0) * (t * 0.86 + 0.14 * (1 - (1 - t) ** 2.2))


ARCH_HALF = math.radians(74)


def arch_h(a):
    q = min(1.0, abs(a) / ARCH_HALF)
    return HOOD_Z0 + (ARCH_TOP - HOOD_Z0) * (1 - q ** 2.5) ** 0.72


def build_malm():
    orange = enamel('orange', (0.76, 0.215, 0.036), rough=0.10)
    black = iron('blackiron')
    soot = iron('soot', (0.030, 0.026, 0.023), rough=0.75)
    brass = enamel('brass', (0.78, 0.50, 0.20), rough=0.2, coat=0.0, metallic=1.0)

    # Hood with the arched mouth: the front skin's lower edge follows the arch curve exactly
    seg, nz = 768, 150
    ang = np.linspace(-np.pi, np.pi, seg, endpoint=False)
    zlow = np.empty(seg)
    for i, a in enumerate(ang):
        zlow[i] = arch_h(a)

    def skin(off):
        t = np.linspace(0, 1, nz)
        P = np.zeros((seg, nz, 3))
        for i, a in enumerate(ang):
            z = zlow[i] + (NECK_Z - zlow[i]) * t
            r = hood_r(z) - off
            P[i] = np.stack([r * np.sin(a), HEARTH_Y - r * np.cos(a), z], -1)
        return P
    outer, inner = skin(0.0), skin(0.007)
    grid_ob('hood', outer[::-1], orange, pid=20, closed_u=True)
    grid_ob('hood_in', inner, soot, pid=21, closed_u=True)
    # Rolled rim around the mouth and base
    edge = (outer[:, 0] + inner[:, 0]) / 2
    prev, nxt = np.roll(edge, 1, 0), np.roll(edge, -1, 0)
    tan = nxt - prev
    tan /= np.linalg.norm(tan, axis=1)[:, None]
    rad = edge - np.array([0, HEARTH_Y, 0])
    rad[:, 2] = 0
    rad /= np.linalg.norm(rad, axis=1)[:, None]
    bi = np.cross(tan, rad)
    bi /= np.linalg.norm(bi, axis=1)[:, None]
    n2 = np.cross(bi, tan)
    q = np.linspace(0, 2 * np.pi, 14)
    R = edge[:, None] + 0.0075 * (n2[:, None] * np.cos(q)[None, :, None] + bi[:, None] * np.sin(q)[None, :, None])
    grid_ob('hood_rim', R, orange, pid=20, closed_u=True)

    # Flue: collar, seams and pipe
    lathe('collar', [(NECK_R - .01, NECK_Z - .012), (NECK_R + .010, NECK_Z - .010), (NECK_R + .012, NECK_Z + .004),
                     (NECK_R + .010, NECK_Z + .034), (NECK_R + .002, NECK_Z + .038)], brass, pid=22)
    prof = []
    z = NECK_Z + 0.03
    seams = [1.33, 1.375, 1.945, 2.01, 2.56, 2.62, 3.12, 3.18]
    for s in seams:
        prof += [(NECK_R, z), (NECK_R, s - .011), (NECK_R + .0045, s - .007), (NECK_R + .006, s), (NECK_R + .0045, s + .007), (NECK_R, s + .011)]
        z = s + .012
    prof += [(NECK_R, z), (NECK_R, 5.0)]
    dense = [prof[0]]
    for a, b in zip(prof, prof[1:]):
        k = max(1, int((b[1] - a[1]) / 0.05))
        dense += [(a[0] + (b[0] - a[0]) * i / k, a[1] + (b[1] - a[1]) * i / k) for i in range(1, k + 1)]
    lathe('flue', dense, orange, pid=20)

    # Cast bowl on a trumpet foot
    t = np.linspace(0, 1, 24)
    foot = [(0.40 - 0.215 * math.sin(x * math.pi / 2) ** 0.75, 0.042 + 0.15 * x) for x in t]
    under = [(0.185 + 0.385 * (1 - math.cos(x * math.pi / 2)) ** 0.9, 0.192 + 0.118 * x) for x in t[1:]]
    rim = [(0.592, 0.318), (0.602, 0.325), (0.606, 0.334), (0.608, 0.390), (0.606, 0.399), (0.600, 0.404), (0.588, 0.405),
           (0.580, 0.401), (0.576, 0.392)]
    bowl_in = [(0.572, 0.378), (0.53, 0.356), (0.45, 0.345), (0.2, 0.338), (0.001, 0.336)]
    lathe('bowl', [(0.41, 0.038)] + foot + under + rim, black, pid=23)
    lathe('bowl_in', [(0.576, 0.392)] + bowl_in, soot, pid=21)

    # Slate disc with a chipped edge
    s = slate_mat()
    a = np.linspace(0, 2 * np.pi, 720, endpoint=False)
    prof = [(0.0, .040), (0.3, .040), (0.6, .040), (0.79, .040), (0.822, .0395), (0.832, .036), (0.836, .028), (0.836, .010), (0.830, 0.0)]
    P = np.zeros((len(a), len(prof), 3))
    chip = np.array([mnoise.fractal(Vector((math.cos(t) * 9, math.sin(t) * 9, 0)), 1.0, 2.0, 4) for t in a])
    for j, (r, z) in enumerate(prof):
        rr = r + (0.0045 * chip * (j >= 4))
        P[:, j] = np.stack([rr * np.sin(a), HEARTH_Y - rr * np.cos(a), np.full(len(a), z)], -1)
    grid_ob('slate', P[::-1], s, pid=24, closed_u=True)


def make_log(name, a, b, r, seed, birch=False, nu=380, nv=230, charmin=0.0, splits=()):
    """Firewood with split faces, bark plates and alligatored char. splits: (angle, depth) flats."""
    a, b = np.array(a, float), np.array(b, float)
    L = np.linalg.norm(b - a)
    d = (b - a) / L
    s = np.cross(d, [0, 0, 1.0])
    s /= np.linalg.norm(s)
    u = np.cross(s, d)
    ncap = 30
    tt = np.concatenate([np.zeros(ncap), np.linspace(0, 1, nu), np.ones(ncap)])
    rr = np.concatenate([np.linspace(0.002, 1, ncap), np.ones(nu), np.linspace(1, 0.002, ncap)])
    end = np.concatenate([np.ones(ncap), np.zeros(nu), np.ones(ncap)])
    th = np.linspace(0, 2 * np.pi, nv, endpoint=False)
    T, TH = np.meshgrid(tt, th, indexing='ij')
    RR = np.repeat(rr[:, None], nv, 1)
    E_ = np.repeat(end[:, None], nv, 1)
    # Cross-section: round, with flats where the maul split it
    sect, flat = np.ones_like(TH), np.zeros_like(TH)
    for ang, dep in splits:
        c = np.cos(TH - ang)
        lim = np.where(c > 0.05, dep / np.maximum(c, 0.05), 9.0)
        flat = np.maximum(flat, np.clip((sect - lim) / 0.04, 0, 1))
        sect = np.minimum(sect, lim)
    C, S_ = np.cos(TH) * RR * r * sect, np.sin(TH) * RR * r * sect
    pt = lambda k: np.stack([T * L * k, C, S_], -1)  # noqa: E731
    big, mid = fbm(pt(0.42), 9.0, 3, seed=seed), fbm(pt(0.42), 30.0, 4, seed=seed + 1)
    grain = fbm(pt(0.09), 85.0, 4, seed=seed + 2)
    bend = fbm(pt(0.0) * 0 + np.stack([T * L, 0 * T, 0 * T], -1), 3.2, 2, seed=seed + 5)
    # Checks: warped cells, so no two char plates match, broken up where the wood is still sound
    warp = np.stack([fbm(pt(1.0), 22.0, 3, seed=seed + 6 + k) for k in range(3)], -1) * 0.020
    ck = ridged(pt(0.62) + warp, 46.0, seed)
    ck2 = ridged(pt(0.5) + warp * 0.6, 105.0, seed + 3)
    hold = np.clip(0.62 + 0.9 * fbm(pt(0.8), 16.0, 3, seed=seed + 11), 0.0, 1.0)
    under = 0.5 - 0.5 * np.sin(TH)
    centre = np.exp(-(((T - 0.5) / 0.34) ** 2))
    char = np.clip(charmin + 0.95 * centre + 0.50 * under + 0.55 * big + 0.15 * mid - 0.42, 0, 1)
    crack = np.clip(1 - ck / (0.05 + 0.13 * hold), 0, 1) * hold
    fine = np.clip(1 - ck2 / 0.12, 0, 1) * hold
    plates = np.abs(grain) * (1 - flat)
    disp = 0.15 * big + 0.05 * mid + 0.11 * plates + 0.035 * grain * flat
    disp = disp - char * (0.15 * crack ** 1.2 + 0.05 * fine)
    rad_k = 1 + disp * ((1 - E_) + E_ * RR)
    axial = T * L + np.where(T < 0.5, -1, 1) * E_ * (0.004 * np.sin(RR * 40 + 3 * big) + 0.016 * mid + 0.02 * big)
    P = a + d * axial[..., None] + s * (C * rad_k)[..., None] + u * (S_ * rad_k)[..., None]
    P += (s * 0.5 + u * 0.35) * (bend * 0.035)[..., None]
    low = np.clip(under * 1.5 - 0.35 + 0.8 * mid + 0.4 * big, 0, 1)
    glow = np.clip(char * 1.8 - 0.95, 0, 1) * low * np.clip(np.maximum(crack, fine * 0.5) * 1.3 - 0.42, 0, 1) ** 1.6
    glow = glow * (0.45 + 1.1 * np.clip(0.5 + fbm(pt(0.9), 11.0, 2, seed=seed + 20), 0, 1) ** 2)
    ash = np.clip((0.55 - under) * 1.1 + mid * 1.1 + grain * 0.5 - 0.05, 0, 1) * char * 0.42 * (1 - crack)
    wood = np.maximum(E_, flat)
    return grid_ob(name, P.transpose(1, 0, 2)[::-1], log_mat(name + '_m', birch), pid=25, closed_u=True,
                   attrs={k: v.transpose(1, 0)[::-1] for k, v in dict(char=char, crack=glow, end=wood, ash=ash).items()})


def build_fire_contents():
    y = HEARTH_Y
    make_log('log_back', (-0.35, y + 0.17, 0.440), (0.36, y + 0.13, 0.450), 0.076, 1.0, charmin=0.55)
    make_log('log_left', (-0.38, y - 0.16, 0.424), (0.13, y + 0.06, 0.535), 0.066, 2.0, birch=True, charmin=0.34, splits=[(-0.5, 0.52)])
    make_log('log_right', (0.39, y - 0.13, 0.424), (-0.13, y + 0.03, 0.605), 0.066, 3.0, charmin=0.50, splits=[(2.4, 0.40), (0.55, 0.62)])
    make_log('log_top', (-0.15, y - 0.02, 0.580), (0.22, y + 0.15, 0.645), 0.046, 4.0, charmin=0.58, splits=[(1.9, 0.45)])
    make_log('log_front', (-0.17, y - 0.35, 0.394), (0.18, y - 0.32, 0.396), 0.030, 5.0, charmin=0.3)

    cm = coal_mat()
    # Ash bed
    n, m = 150, 260
    rad = np.linspace(0.001, 0.566, n)
    th = np.linspace(0, 2 * np.pi, m, endpoint=False)
    R, TH = np.meshgrid(rad, th, indexing='ij')
    Q = np.stack([R * np.cos(TH), R * np.sin(TH), np.zeros_like(R)], -1)
    nz, nf = fbm(Q, 9.0, 4, seed=7), fbm(Q, 42.0, 4, seed=8)
    Z = 0.374 + 0.028 * (1 - (R / 0.566) ** 2) + 0.012 * nz + 0.006 * nf
    heat = np.clip(1.15 - R / 0.40 + 0.35 * nz, 0, 1) * 0.55
    P = np.stack([Q[..., 0], y + Q[..., 1], Z], -1)
    grid_ob('ashbed', P.transpose(1, 0, 2), cm, pid=26, closed_u=True, attrs={'heat': heat.T})

    # Charcoal lumps
    rng = np.random.default_rng(11)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4, radius=1)
    base = bpy.context.object
    V0 = np.array([v.co[:] for v in base.data.vertices])
    F0 = [tuple(p.vertices) for p in base.data.polygons]
    bpy.data.objects.remove(base)
    protos = []
    for k in range(12):
        q = V0 * np.array([1.0, rng.uniform(.65, .95), rng.uniform(.55, .85)])
        for _ in range(9):      # cleave with random planes: charcoal breaks in facets
            nrm = rng.normal(size=3)
            nrm /= np.linalg.norm(nrm)
            over = np.maximum(q @ nrm - rng.uniform(0.42, 0.75), 0)
            q = q - over[:, None] * nrm * 0.94
        q = q * (1 + 0.10 * fbm(V0, 2.4, 5, seed=20 + k)[:, None])
        protos.append(q)
    allv, allf, allh, off = [], [], [], 0
    for i in range(420):
        rr = 0.48 * math.sqrt(rng.uniform()) ** 1.15
        t = rng.uniform(0, 2 * math.pi)
        size = (0.010 + 0.030 * rng.uniform() ** 2.2) * (1.12 - 0.7 * rr)
        A = np.linalg.qr(rng.normal(size=(3, 3)))[0]
        q = protos[i % 12] @ A.T * size
        c = np.array([rr * math.cos(t), y + rr * math.sin(t), 0.386 + 0.028 * (1 - (rr / .566) ** 2) + size * 0.35 + (0.018 if rng.uniform() < .25 and rr < .3 else 0)])
        allv.append(q + c)
        allf += [tuple(x + off for x in f) for f in F0]
        allh.append(np.full(len(q), np.clip(1.05 - rr / 0.46 + rng.normal() * 0.42, 0.0, 1.0)))
        off += len(q)
    ob = mesh_ob('coals', np.concatenate(allv), allf, cm, smooth=True, pid=26)
    at_ = ob.data.attributes.new('heat', 'FLOAT', 'POINT')
    at_.data.foreach_set('value', np.concatenate(allh).astype(np.float32))


def build_chandelier():
    brass = enamel('chand_brass', (0.72, 0.52, 0.27), rough=0.16, coat=0.0, metallic=1.0)
    n = N('candle')
    candle = n.out(n('BsdfPrincipled', {'Base Color': (0.75, 0.68, 0.56, 1), 'Roughness': 0.5}).outputs[0])
    n = N('bulb')
    v = n('Value', label='BULB').outputs[0]
    bulb = n.out(n('Emission', {0: (1.0, 0.55, 0.20, 1), 1: n.math('MULTIPLY', v, 26.0)}).outputs[0])
    cy, R = 4.15, 0.4326
    z = EYE + (CY - 32) * cy / F
    c = (0.0, cy)
    lathe('ch_hub', [(0.0, z - .045), (.040, z - .040), (.045, z - .028), (.026, z - .022), (.024, z + .05), (.012, z + .06), (.007, z + .07), (.007, z + 1.2)], brass, cx=0, cy=cy, seg=64)
    pts = []
    for k in range(6):
        a = k * math.pi / 3
        x, y = c[0] + R * math.cos(a), c[1] + R * math.sin(a)
        tube(f'ch_arm{k}', (0.02 * math.cos(a), cy + 0.02 * math.sin(a), z), (x, y, z), 0.0085, brass, seg=20)
        lathe(f'ch_sleeve{k}', [(0.0, z - .062), (.013, z - .061), (.014, z - .055), (.014, z + .060), (.018, z + .066), (.044, z + .078), (.046, z + .083), (.040, z + .083), (.013, z + .075)], brass, cx=x, cy=y, seg=40)
        lathe(f'ch_candle{k}', [(.0125, z + .07), (.0125, z + .155), (.009, z + .16), (0.0, z + .16)], candle, cx=x, cy=y, seg=32)
        bz = z + .16
        prof = [(0.004, 0), (.010, .008), (.0145, .022), (.0135, .036), (.008, .052), (.003, .064), (0.0005, .070)]
        lathe(f'ch_bulb{k}', [(r_, bz + h) for r_, h in prof], bulb, cx=x, cy=y, seg=24)
        pts.append((x, y, bz + .025))
    return pts


# ---------------------------------------------------------------- lights
def blob(name, centre, radii, color, strength, layer, tip=1.0):
    """Flame-shaped area emitter. Hidden from the camera; the live fluid sim is drawn there instead."""
    a = np.linspace(0, 2 * np.pi, 40, endpoint=False)
    t = np.linspace(0, 1, 24)
    prof = np.sin(np.pi * t ** (1 / (1 + 0.55 * tip))) ** 0.8
    P = np.zeros((40, 24, 3))
    P[..., 0] = centre[0] + radii[0] * prof[None] * np.cos(a)[:, None]
    P[..., 1] = centre[1] + radii[1] * prof[None] * np.sin(a)[:, None]
    P[..., 2] = centre[2] + radii[2] * (2 * t[None] - 1)
    ob = grid_ob(name, P, emitter(name + '_e', color, strength), closed_u=True)
    ob.visible_camera = False
    LIGHTS.setdefault(layer, []).append(ob)
    return ob


FLAME = (1.0, 0.53, 0.20)
COAL = (1.0, 0.29, 0.062)


def build_lights(bulb_px, chand):
    y = HEARTH_Y
    ob = lathe('coalglow', [(0.001, 0.425), (0.34, 0.418)], emitter('coalglow_e', COAL, 26.0), seg=48)
    ob.visible_camera = False
    LIGHTS['coals'] = [ob]
    blob('flameL', (-0.20, y - 0.14, 0.65), (0.11, 0.09, 0.165), FLAME, 60.0, 'flameL')
    blob('flameR', (0.21, y - 0.13, 0.66), (0.11, 0.09, 0.175), FLAME, 60.0, 'flameR')
    blob('flameC', (0.0, y - 0.10, 0.84), (0.12, 0.09, 0.22), FLAME, 60.0, 'flameC')

    sun = bpy.data.lights.new('moon', 'SUN')
    sun.energy, sun.angle, sun.color = 3.0, math.radians(0.9), (0.60, 0.76, 1.0)
    so = link(bpy.data.objects.new('moon', sun))
    d = Vector((0.40, -0.80, -0.50)).normalized()
    so.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    LIGHTS['moon'] = [so]

    def area(name, loc, size, target, energy, color=(1, 1, 1)):
        l_ = bpy.data.lights.new(name, 'AREA')
        l_.shape, l_.size, l_.size_y, l_.energy, l_.color = 'RECTANGLE', size[0], size[1], energy, color
        o = link(bpy.data.objects.new(name, l_))
        o.location = loc
        o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        o.visible_camera = False
        o.visible_glossy = False
        return o
    LIGHTS['sky'] = [area('sky_hi', (0, WALL_Y + 3.4, 4.6), (9, 5), (0, WALL_Y, 1.6), 900, (0.86, 0.95, 1.0)),
                     area('sky_lo', (0, WALL_Y + 1.6, -0.2), (9, 2.2), (0, WALL_Y, 1.5), 90, (0.8, 0.9, 1.0))]

    pl = []
    warm = (1.0, 0.56, 0.22)
    for i, (px, py) in enumerate(bulb_px):
        sx = -2.80 if px < W / 2 else 2.80
        p = on_plane(px, py, (sx, 0, 0), (1, 0, 0))
        if not 2.2 < p[1] < 6:
            continue
        l_ = bpy.data.lights.new(f'fairy{i}', 'POINT')
        l_.energy, l_.color, l_.shadow_soft_size = 0.42, warm, 0.008
        o = link(bpy.data.objects.new(f'fairy{i}', l_))
        o.location = (p[0] - math.copysign(0.03, sx), p[1] - 0.02, p[2] + 0.015)
        o.visible_camera = False
        pl.append(o)
    LIGHTS['lamps'] = pl
    # Not a visible layer: light bouncing down off the ceiling, traced only to find what the props shade
    b = area('bounce', (0, 4.35, 3.0), (3.4, 3.0), (0, 4.35, 0), 300, (1.0, 1.0, 1.0))
    b.visible_camera = False
    LIGHTS['bounce'] = [b]
    return pl


def setup_camera(resx, resy, border=None):
    sc = bpy.context.scene
    cam = bpy.data.cameras.new('cam')
    cam.sensor_width = 36
    cam.lens = F / W * 36
    cam.shift_x = (W / 2 - CX) / W
    cam.shift_y = (CY - H / 2) / W
    cam.clip_start = 0.05
    co = link(bpy.data.objects.new('cam', cam))
    co.location = (0, 0, EYE)
    co.rotation_euler = (math.pi / 2, 0, 0)
    sc.camera = co
    sc.render.resolution_x, sc.render.resolution_y = resx, resy
    sc.render.resolution_percentage = 100
    return co


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    w = bpy.data.worlds.new('w')
    w.use_nodes = True
    w.node_tree.nodes.clear()
    sc.world = w
    return sc
