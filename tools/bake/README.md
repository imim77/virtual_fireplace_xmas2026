# Light bake

The app never renders the cabin's geometry. It mixes pictures of it: the room path-traced once per light
source, so that `public/js/renderer.js` can turn each light up, down or another colour every frame and get
correct shadows, bounce and reflections for free.

```sh
pip install bpy==5.3.1 numpy scipy pillow opencv-python-headless OpenEXR

cd tools/bake
python bake.py out --spp 56 --only masks,hearth,main,chair,book
python bake.py out --spp 64 --only balloon --prop-scale 3
python bake.py out --spp 28 --only shade0,shade1,shade_balloon --layers flameL,flameR,flameC,moon,sky
python bake.py out --spp 48 --only shade_none,shade0,shade1,shade_balloon --layers bounce
python pack.py out ../../public/assets/bake
```

On 4 CPU cores the full bake takes over an hour. `--spp 14` gives a usable draft in about ten minutes.

| File | What it does |
| --- | --- |
| `calib.py` | Camera match and hand-placed outlines for `source/chalet-scene.webp` |
| `photo.py` | Masks, clean-up and de-lighting of the photo, which becomes the surface colour |
| `scene.py` | Room, window wall, furniture reliefs, modelled hearth, logs, coals and lights |
| `props.py` | The levitating armchair, book and balloon, plus the solids that cast their shadows |
| `balloon.py` | The foil balloon's shape, and the picture on it (`python balloon.py PICTURE`) |
| `frost.py` | Frost ferns grown from the pane edges |
| `backdrop.py` | Mountain backdrop with its sky matted out (`python backdrop.py ../../public/assets/bake`) |
| `pack.py` | Encodes everything for the web and writes `manifest.json` |

To change the picture on the balloon, run `balloon.py` with it, then the `balloon` line above and `pack.py`.
`balloon.py` also covers the badge that sat in the top left corner of the original picture; remove the
`without_logo` call for pictures that have none.

Lights: `coals`, `flameL`, `flameR`, `flameC`, `moon`, `sky`, `lamps`, and `embers` (hearth close-up only).
`bounce` is not shown; it only measures how much soft light the levitating props block.

`public/assets/bake/poster.webp` is a screenshot of the running app at 1600x900 with the controls hidden.
`source/original-hearth` keeps the log cut-outs and metrics of the first version, which nothing uses any more.
