# TV loops

AirPlay can only show video that the TV can fetch from an address. Safari sends the sound of a live canvas,
but [not its picture](https://bugs.webkit.org/show_bug.cgi?id=281693). So every mood is also recorded as a
seamless 24 second loop with hearth sound, and the AirPlay button sends that.

Record them again whenever the look of the cabin changes:

```sh
cd tools/tv
for mood in cozy blizzard aurora embers; do
  node record.js frames $mood out     # draws 750 frames; about 20 minutes without a GPU (set GPU=1 if there is one)
  node record.js sound  $mood out
  node record.js pack   $mood out     # writes public/assets/tv/$mood
done
```

Needs `ffmpeg` and Playwright with Chromium. A new mood needs its own recording, or the AirPlay button has
nothing to send for it.

`index.m3u8` lists the same six pieces over and over for six hours, as `r0/0.ts`, `r0/1.ts` ... `r1/0.ts` and so
on. Those folders do not exist: `tv-stream.js` in the server hands out the same pieces with their clock moved on,
so a TV sees one ordinary continuous video. A plain file host cannot do that; the loops need `server.js`.

The TV fetches every round again: see the size of one loop for what an hour on the TV costs in traffic.
