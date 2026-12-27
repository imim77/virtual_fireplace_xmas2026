'use strict';
/**
 * Records the cabin for the TV: one seamless loop per mood, with its hearth sound, as an HLS stream.
 *
 *   node record.js frames cozy OUT_DIR     draws and stores the frames (about 20 minutes per mood without a GPU)
 *   node record.js sound  cozy OUT_DIR     renders the soundscape
 *   node record.js pack   cozy OUT_DIR     joins both and writes public/assets/tv/cozy/
 *   node record.js lists  cozy OUT_DIR     rewrites only the playlists
 *
 * Needs ffmpeg and Playwright with Chromium.
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..', 'public');
const FPS = 30;
const LOOP = 24;                         // seconds, as in tv-stream.js; a whole number of AAC frames at 48 kHz, so sound joins cleanly
const FADE = 1;                          // the end melts into the start over this long
const SEGMENT = 4;
const HOURS = 6;
const [W, H] = (process.env.SIZE || '1920x1080').split('x').map(Number);
const FRAMES = Number(process.env.FRAMES) || (LOOP + FADE) * FPS;

const [, , job, mood, out] = process.argv;
if (!['frames', 'sound', 'pack', 'lists'].includes(job) || !mood || !out) {
  console.error('usage: node record.js frames|sound|pack|lists cozy|blizzard|aurora|embers OUT_DIR');
  process.exit(1);
}
fs.mkdirSync(out, { recursive: true });
const raw = path.join(out, `${mood}.mkv`);
const pcm = path.join(out, `${mood}.f32`);

const run = (args) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg failed');
};

/** Serves the app plus an empty page to drive it from, and hands posted bodies to onData. */
function serve(onData) {
  const types = { '.js': 'text/javascript', '.webp': 'image/webp', '.json': 'application/json' };
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      const parts = [];
      req.on('data', (d) => parts.push(d));
      req.on('end', () => onData(Buffer.concat(parts)).then(() => res.end('ok')));
      return;
    }
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<!doctype html><style>*{margin:0}canvas{display:block;width:${W}px;height:${H}px}</style><canvas></canvas>`);
      return;
    }
    const file = path.join(ROOT, path.normalize(new URL(req.url, 'http://x').pathname));
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).on('error', () => res.writeHead(404).end()).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

async function inPage(onData, fn, arg) {
  const { chromium } = require('playwright');
  const server = await serve(onData);
  const browser = await chromium.launch({
    args: ['--use-gl=angle', ...(process.env.GPU ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--ignore-gpu-blocklist', '--js-flags=--expose-gc'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H } });
    page.on('console', (m) => console.log(m.text()));
    page.on('pageerror', (e) => console.error('page error', e.message));
    page.setDefaultTimeout(0);
    // Same dice every time, so a mood can be recorded again and look the same
    await page.addInitScript(() => {
      let s = 20261224;
      Math.random = () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(fn, arg);
  } finally {
    await browser.close();
    server.close();
  }
}

async function frames() {
  const part = `${raw}.part.mkv`;
  const head = `${raw}.head.mkv`;
  let first = 0;
  const join = (to) => {
    const list = `${raw}.txt`;
    const tmp = `${raw}.join.mkv`;
    fs.writeFileSync(list, [head, part].map((f) => `file '${path.resolve(f)}'\n`).join(''));
    run(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', tmp]);
    for (const f of [head, part, list]) fs.rmSync(f);
    fs.renameSync(tmp, to);
  };
  if (fs.existsSync(part)) {
    if (fs.existsSync(head)) join(head);
    else fs.renameSync(part, head);
  }
  if (fs.existsSync(head)) {
    // An earlier run was cut short: the scene is repeatable, so replay up to there without drawing and carry on
    first = Number(spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets',
      '-of', 'csv=p=0', head]).stdout.toString().trim());
    console.log(mood, 'resumes at frame', first);
  }
  const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS),
    '-i', '-', '-vf', 'vflip,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', part],
  { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((ok, no) => ff.on('close', (c) => (c === 0 ? ok() : no(new Error(`ffmpeg ${c}`)))));
  let n = first;
  const t0 = Date.now();
  await inPage(async (buf) => {
    if (!ff.stdin.write(buf)) await new Promise((ok) => ff.stdin.once('drain', ok));
    if (++n % 30 === 0) console.log(mood, n, 'of', FRAMES, `${((Date.now() - t0) / 1000 / (n - first)).toFixed(2)} s/frame`);
  }, async ([id, fps, count, loop, skip]) => {
    const { FireplaceRenderer } = await import('/js/renderer.js');
    const canvas = document.querySelector('canvas');
    const r = new FireplaceRenderer(canvas);
    r._adaptQuality = () => {};
    r.calm = true;                       // a still camera
    r.loopSeconds = loop;
    r.grain = 0.3;                       // enough to hide banding without starving the encoder
    r.meteor.wait = Infinity;            // a shooting star every loop would give the game away
    r.setPreset(id);
    await r.loadAssets();
    // Settle into the mood first, then let the fire find its shape
    r.assetsReady = false;
    for (let i = 0; i < 240; i++) r.step(1 / fps);
    r.assetsReady = true;
    for (let i = 0; i < 75; i++) r.step(1 / fps);
    const gl = r.gl;
    const px = new Uint8Array(canvas.width * canvas.height * 4);
    for (let i = 0; i < count; i++) {
      r.step(1 / fps);
      if (i < skip) continue;
      r.render();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      // As a blob, and swept up now and then, or the browser holds on to every frame it ever sent
      if (i % 30 === 0) window.gc();
      await (await fetch('/frame', { method: 'POST', body: new Blob([px]) })).text();
    }
  }, [mood, FPS, FRAMES, LOOP, first]);
  ff.stdin.end();
  await done;
  if (first) join(raw);
  else fs.renameSync(part, raw);
}

async function sound() {
  await inPage(async (buf) => fs.writeFileSync(pcm, buf), async ([id, loop, fade]) => {
    const seconds = loop + fade;
    const rate = 48000;
    const lead = 2;                      // the first moments, while filters and gains settle, are thrown away
    const ctx = new OfflineAudioContext(2, (seconds + lead) * rate, rate);
    window.AudioContext = function Offline() { return ctx; };
    const { FireplaceAudio } = await import('/js/audio.js');
    const { PRESETS } = await import('/js/presets.js');
    const audio = new FireplaceAudio();
    audio.ensureReadySync();
    audio.setPresetParams(PRESETS[id].audio);
    const dt = 1 / 30;
    for (let t = dt; t < seconds + lead; t += dt) {
      ctx.suspend(t).then(() => {
        audio.update(dt, 0);
        ctx.resume();
      });
    }
    const buf = await ctx.startRendering();
    const [l, r] = [buf.getChannelData(0), buf.getChannelData(1)];
    const pcm = new Float32Array(loop * rate * 2);
    for (let i = 0; i < loop * rate; i++) {
      const j = i + lead * rate;
      const k = Math.min(1, i / (fade * rate)) * Math.PI / 2;      // equal power: the two takes are unrelated noise
      const past = k < Math.PI / 2 ? j + loop * rate : j;
      pcm[i * 2] = l[j] * Math.sin(k) + l[past] * Math.cos(k);
      pcm[i * 2 + 1] = r[j] * Math.sin(k) + r[past] * Math.cos(k);
    }
    await fetch('/sound', { method: 'POST', body: pcm });
  }, [mood, LOOP, FADE]);
}

function pack() {
  const loopV = path.join(out, `${mood}.loop.mkv`);
  run(['-i', raw, '-filter_complex',
    `[0]split[a][b];[a]trim=end_frame=${LOOP * FPS},setpts=PTS-STARTPTS[head];[b]trim=start_frame=${LOOP * FPS},setpts=PTS-STARTPTS[tail];` +
    `[tail][head]xfade=transition=fade:duration=${FADE}:offset=0,format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', loopV]);
  const once = fs.readFileSync(pcm);
  const loopA = path.join(out, `${mood}.loop.f32`);
  fs.writeFileSync(loopA, Buffer.concat([once, once, once]));

  // Encode three turns and keep the middle one: its first and last frames were coded next to their true neighbours
  const dir = path.join(ROOT, 'assets', 'tv', mood);
  const tmp = path.join(out, `${mood}.hls`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp);
  run(['-stream_loop', '2', '-i', loopV, '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', loopA, '-map', '0:v', '-map', '1:a', '-t', String(LOOP * 3),
    '-c:v', 'libx264', '-preset', 'slow', '-profile:v', 'high', '-level', '4.1', '-crf', '21', '-maxrate', '5M', '-bufsize', '8M',
    '-aq-mode', '3', '-g', String(SEGMENT * FPS), '-keyint_min', String(SEGMENT * FPS), '-sc_threshold', '0',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-c:a', 'aac', '-b:a', '128k',
    '-f', 'hls', '-hls_time', String(SEGMENT), '-hls_list_size', '0', '-hls_segment_filename', path.join(tmp, '%02d.ts'), path.join(tmp, 'all.m3u8')]);
  const per = LOOP / SEGMENT;
  fs.mkdirSync(dir, { recursive: true });
  // Rewrapped as a stream of its own, so packet counters start afresh at the join instead of jumping
  const middle = Array.from({ length: per }, (_, i) => path.join(tmp, `${String(per + i).padStart(2, '0')}.ts`));
  run(['-copyts', '-i', `concat:${middle.join('|')}`, '-c', 'copy', '-f', 'hls', '-hls_time', String(SEGMENT), '-hls_list_size', '0',
    '-hls_segment_options', 'mpegts_flags=+initial_discontinuity', '-hls_segment_filename', path.join(dir, '%d.ts'), path.join(tmp, 'middle.m3u8')]);

  lists();
}

/** The TV fetches these itself and simply plays on, round after round. tv-stream.js moves the clock on. */
function lists() {
  const dir = path.join(ROOT, 'assets', 'tv', mood);
  const per = LOOP / SEGMENT;
  const sizes = Array.from({ length: per }, (_, i) => fs.statSync(path.join(dir, `${i}.ts`)).size);
  const rate = (bytes, seconds) => Math.ceil((bytes * 8) / seconds / 1000) * 1000;
  let rows = '';
  for (let r = 0; r < (HOURS * 3600) / LOOP; r++) for (let i = 0; i < per; i++) rows += `#EXTINF:${SEGMENT}.0,\nr${r}/${i}.ts\n`;
  fs.writeFileSync(path.join(dir, 'video.m3u8'),
    `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${SEGMENT}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n${rows}#EXT-X-ENDLIST\n`);
  // Says up front that this is video, and of which kind, before a single piece is loaded
  fs.writeFileSync(path.join(dir, 'master.m3u8'),
    `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=${rate(Math.max(...sizes), SEGMENT)},` +
    `AVERAGE-BANDWIDTH=${rate(sizes.reduce((x, y) => x + y), LOOP)},CODECS="avc1.640029,mp4a.40.2",RESOLUTION=${W}x${H},FRAME-RATE=${FPS}.000\nvideo.m3u8\n`);
}

Promise.resolve({ frames, sound, pack, lists }[job]()).catch((e) => {
  console.error(e);
  process.exit(1);
});
