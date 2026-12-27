"""Path-trace the cabin one light at a time.

    python bake.py OUT_DIR [--scale 1.2] [--spp 160] [--only main,hearth,...] [--layers flameL,moon]

Writes linear EXRs to OUT_DIR; pack.py turns them into the web textures.
"""
import argparse
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402

import photo  # noqa: E402
import props as PR  # noqa: E402
import scene as S  # noqa: E402
from calib import *  # noqa: E402,F403

LAYERS = ['coals', 'flameL', 'flameR', 'flameC', 'moon', 'sky', 'lamps', 'embers']
# Hearth close-up in photo pixels: rendered far denser than the plate because every eye lands there
INSET = (636, 508, 966, 772)
INSET_SCALE = 3.4


# How far the props sit above their rest point in the two shadow keyframes, photo pixels
SHADE_LIFT = (-12, 34)


def PR_BOX(key, pad=8):
    p = PR.PROPS[key]
    if 'box' in p:
        return p['box']
    im = PR.sprite(p['src'])
    w = p['frac'] * W
    h = w * im.shape[0] / im.shape[1]
    cx, cy = p['u'] * W, p['v'] * H
    return (round(cx - w / 2 - pad), round(cy - h / 2 - pad), round(cx + w / 2 + pad), round(cy + h / 2 + pad))


def read_exr(path):
    import OpenEXR
    with OpenEXR.File(path, separate_channels=True) as f:
        return {k: np.asarray(c.pixels) for part in f.parts for k, c in part.channels.items()}


def rgb_of(ch):
    pick = lambda c: next(v for k, v in ch.items() if k == c or k.endswith('.' + c))  # noqa: E731
    return np.stack([pick('R'), pick('G'), pick('B'), pick('A')], -1).astype(np.float32)


def cycles(sc, spp, denoise=True):
    c = sc.cycles
    c.device = 'CPU'
    c.samples = spp
    c.use_adaptive_sampling = True
    c.adaptive_threshold = 0.012
    c.max_bounces, c.diffuse_bounces, c.glossy_bounces = 8, 5, 4
    c.transparent_max_bounces = 24
    c.sample_clamp_indirect = 8.0
    c.caustics_reflective = c.caustics_refractive = False
    c.blur_glossy = 0.6
    c.use_denoising = denoise
    if denoise:
        c.denoiser = 'OPENIMAGEDENOISE'
        c.denoising_input_passes = 'RGB_ALBEDO_NORMAL'
        c.denoising_prefilter = 'ACCURATE'
        c.denoising_quality = 'HIGH'
    sc.render.film_transparent = True
    sc.render.use_persistent_data = True
    c.pixel_filter_type = 'BLACKMAN_HARRIS'
    c.filter_width = 1.35
    sc.view_settings.view_transform = 'Raw' if 'Raw' in [v.identifier for v in bpy.types.ColorManagedViewSettings.bl_rna.properties['view_transform'].enum_items] else 'Standard'


def render(sc, path, multilayer=False):
    st = sc.render.image_settings
    if hasattr(st, 'media_type'):
        st.media_type = 'MULTI_LAYER_IMAGE' if multilayer else 'IMAGE'
    st.file_format = 'OPEN_EXR_MULTILAYER' if multilayer else 'OPEN_EXR'
    if not multilayer:
        st.color_mode = 'RGBA'
    st.color_depth = '32' if multilayer else '16'
    sc.render.filepath = path
    t = time.time()
    bpy.ops.render.render(write_still=True)
    print(f'  rendered {os.path.basename(path)} in {time.time() - t:.0f}s', flush=True)


def region(sc, box=None, scale=1.0):
    r = sc.render
    r.resolution_x, r.resolution_y = round(W * scale), round(H * scale)
    r.use_border = box is not None
    r.use_crop_to_border = box is not None
    if box:
        x0, y0, x1, y1 = box
        r.border_min_x, r.border_max_x = x0 / W, x1 / W
        r.border_min_y, r.border_max_y = 1 - y1 / H, 1 - y0 / H


def solo(layer):
    for k, obs in S.LIGHTS.items():
        for o in obs:
            o.hide_render = k != layer
    S.set_ember(9.0 if layer == 'embers' else 0.0)
    S.set_bulbs(1.0 if layer == 'lamps' else 0.0)


def build(out):
    sc = S.reset()
    rgb, alpha = photo.load()
    raw = photo.masks(rgb, alpha)
    rgb = photo.clean(rgb, keep=np.maximum(raw['sling'], raw['basket']))
    mk = photo.masks(rgb, alpha)
    lin = photo.to_lin(rgb)
    S.np_image('albedo', lin, color=True)
    S.np_image('height', photo.height(rgb))
    for k in ('sling', 'slinglegs', 'basket', 'garland', 'bulbglow'):
        S.np_image('m_' + k, mk[k])
    S.build_room()
    S.build_furniture(mk)
    S.build_malm()
    S.build_fire_contents()
    chand = S.build_chandelier()
    S.build_lights(mk['bulbs'], chand)
    S.setup_camera(W, H)

    # First light: which surface owns each pixel, so the photo can be flattened per surface
    cycles(sc, 4, denoise=False)
    vl = sc.view_layers[0]
    vl.use_pass_object_index = True
    vl.use_pass_z = True
    region(sc)
    solo('none')
    p = os.path.join(out, 'ids.exr')
    sc.cycles.samples = 1
    render(sc, p, multilayer=True)
    ch = read_exr(p)
    ids = next(v for k, v in ch.items() if 'IndexOB' in k or 'Object Index' in k)
    ids = np.round(ids).astype(int)
    np.save(os.path.join(out, 'ids.npy'), ids)
    alb = photo.flatten(lin, ids)
    # Bulb pixels are light sources, not white paint
    a = np.ones((H, W, 4), np.float32)
    a[..., :3] = alb
    S.IMAGES['albedo'].pixels.foreach_set(a[::-1].reshape(-1))
    S.IMAGES['albedo'].pack()
    S.IMAGES['albedo'].update()
    vl.use_pass_object_index = False
    from PIL import Image
    Image.fromarray(np.uint8(255 * np.clip(alb, 0, 1) ** (1 / 2.2))).save(os.path.join(out, 'albedo.png'))
    return sc, mk


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('out')
    ap.add_argument('--scale', type=float, default=1.2)
    ap.add_argument('--spp', type=int, default=160)
    ap.add_argument('--only', default='main,hearth')
    ap.add_argument('--layers', default=','.join(LAYERS))
    ap.add_argument('--inset-scale', type=float, default=INSET_SCALE)
    ap.add_argument('--prop-scale', type=float, default=2.6)
    ap.add_argument('--shade-scale', type=float, default=0.6)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    sc, mk = build(a.out)
    props = {k: PR.build(k) for k in PR.PROPS}
    room = [o for o in sc.objects if o.type in ('MESH', 'CURVE') and not o.name.startswith(('prop_', 'chair_s', 'book_s', 'balloon_s'))]
    cam_seen = {o.name: o.visible_camera for o in room}

    def stage(relief=None, solids=()):
        """What takes part: the bare room, the room under the props' shadows, or one prop lit by the room."""
        for k, (ob, ctl, sol) in props.items():
            ob.hide_render = k != relief
        # Motivated key: the props float level with the hearth, so their sprites are lit from just in
        # front of its mouth. The shadows they throw still come from the true flame positions.
        for k in ('coals', 'flameL', 'flameR', 'flameC'):
            for o in S.LIGHTS[k]:
                # The balloon hangs higher, so its key comes from further out to light the picture evenly
                o.location.y = {None: 0.0, 'balloon': -1.5}.get(relief, -0.85)
                o.location.z = 0.42 if relief == 'balloon' else 0.0
        for o in room:
            if o.name.startswith(('hood', 'bowl', 'log_', 'coals', 'ashbed')):
                o.hide_render = relief is not None
        for k, (ob, ctl, sol) in props.items():
            for o in sol:
                o.hide_render = k not in solids
        for o in room:
            o.visible_camera = cam_seen[o.name] and relief is None

    def id_masks():
        # Supersampled object ids: where flames may show, and which logs stand in front of them
        stage()
        cycles(sc, 1, denoise=False)
        sc.view_layers[0].use_pass_object_index = True
        region(sc, INSET, a.inset_scale * 4)
        p = os.path.join(a.out, 'hearth_ids.exr')
        render(sc, p, multilayer=True)
        sc.view_layers[0].use_pass_object_index = False
        ids = np.round(next(v for k, v in read_exr(p).items() if 'IndexOB' in k or 'Object Index' in k)).astype(np.uint8)
        os.remove(p)
        np.save(os.path.join(a.out, 'hearth_ids.npy'), ids)

    for part in a.only.split(','):
        if part == 'masks':
            id_masks()
            continue
        for layer in a.layers.split(','):
            if layer == 'embers' and part != 'hearth':
                continue
            name = f'{part}_{layer}'
            solo(layer)
            if part in ('main', 'hearth'):
                stage()
                cycles(sc, a.spp)
                region(sc, INSET if part == 'hearth' else None, a.inset_scale if part == 'hearth' else a.scale)
            elif part in PR.PROPS:
                stage(relief=part)
                cycles(sc, a.spp)
                region(sc, PR_BOX(part), a.prop_scale)
            else:       # shade0 / shade1: room under the props' shadows, resting low and lifted high
                # The balloon hangs so high that one pose will do; pack.py folds its shadow into the other two
                stage(solids={'shade_none': (), 'shade_balloon': ('balloon',)}.get(part, ('chair', 'book')))
                lift = SHADE_LIFT[int(part[-1])] if part[-1].isdigit() else 0
                for k, (_, ctl, _s) in props.items():
                    if k == 'balloon':
                        continue
                    base = PR.place(k)
                    ctl.location = ctl.location + type(ctl.location)(PR.place(k, lift) - base) - type(ctl.location)(ctl.get('moved', (0, 0, 0)))
                    ctl['moved'] = tuple(PR.place(k, lift) - base)
                cycles(sc, a.spp)
                region(sc, None, a.shade_scale)
            render(sc, os.path.join(a.out, name + '.exr'))
