import { PRESETS, clonePresetState, lerpPresetState } from './presets.js';
import { FIRE_DOMAIN, FireSimulation } from './fire-sim.js';
import {
  FULLSCREEN_VS,
  Program,
  bindTarget,
  freeTarget,
  loadBitmap,
  makeTarget,
  texture2D,
  textureArray,
} from './gl.js';
import * as S from './shaders.js';

/**
 * Alpine Hearth renderer.
 *
 * The cabin was path-traced offline once per light source (tools/bake). Here those layers are
 * re-lit every frame in linear HDR by the live fire, moon, sky and lamps, so shadows, bounce and
 * reflections are physically consistent and still move with the flames.
 */

const ASSETS = 'assets/bake/';
const LAYERS = ['coals', 'flameL', 'flameR', 'flameC', 'moon', 'sky', 'lamps', 'embers'];
const MAX_PARTICLES = 900;
const BLOOM_LEVELS = 6;
const MAX_PIXELS = 2560 * 1440;

// Firebox mouth as fractions of the 1600x900 plate (hit-testing and spark spawning)
const FIREBOX = { x: 0.415, y: 0.668, w: 0.172, h: 0.158, cx: 0.5006, topY: 0.668, bottomY: 0.826 };

const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
const linear = (c) => Math.pow(c / 255, 2.2);
const mix = (a, b, t) => a + (b - a) * t;

/** Hot things by hue: 20 is deep ember, 50 is pale gold. Linear light. */
function emberColor(hue, gain) {
  const t = clamp((hue - 14) / 42, 0, 1);
  return [gain, gain * mix(0.16, 0.62, t), gain * mix(0.012, 0.22, t * t)];
}

export class FireplaceRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.vw = 1280;
    this.vh = 720;
    this.dpr = 1;
    this.metrics = { imageWidth: 1600, imageHeight: 900, firebox: FIREBOX };
    this.assetsReady = false;
    this.supported = true;

    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;

    this.targetPresetId = 'cozy';
    this.targetPreset = PRESETS.cozy;
    this.state = clonePresetState(PRESETS.cozy);
    this.stokeBoost = 0;
    this.time = 0;
    this.loopSeconds = 0;    // set by tools/tv while recording a loop
    this.grain = 1;

    // Running phases, so changing speed never makes snow or aurora jump
    this.snowFall = 0;
    this.snowDrift = 0;
    this.auroraPhase = 40;
    this.auroraSurge = 0;
    this.meteor = { life: 0, x: 0, y: 0, angle: 0, wait: 14 };

    // Gentle head movement: idle drift plus the pointer
    this.pointer = { x: 0, y: 0 };
    this.cam = { x: 0, z: 0 };
    this.calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    this.sparks = [];
    this.roomEmbers = [];
    this.motes = [];
    this.floatingProps = {
      book: { u: 0.31, v: 0.632, bobAmp: 0.01, bobSpeed: 1.05, tiltAmp: 0.045, phase: 0.6, impulse: 0, spinImpulse: 0 },
      chair: { u: 0.7, v: 0.688, bobAmp: 0.009, bobSpeed: 0.82, tiltAmp: 0.02, phase: 2.3, impulse: 0, spinImpulse: 0 },
      balloon: { u: 0.415, v: 0.35, bobAmp: 0.011, bobSpeed: 0.55, tiltAmp: 0.042, phase: 4.4, impulse: 0, spinImpulse: 0, swayAmp: 0.0042 },
    };
    for (let i = 0; i < 110; i++) this.roomEmbers.push(this._createRoomEmber(true));
    for (let i = 0; i < 70; i++) this.motes.push(this._createMote());

    this.particleData = new Float32Array(MAX_PARTICLES * 11);
    this.particleCount = 0;
    this.renderScale = 1;
    this._frameMs = 16;
    this._sinceScale = 0;

    this._initGL();
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      this.pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
      this.pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
    });
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.assetsReady = false;
      this.canvas.classList.remove('is-live');
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this._initGL();
      this.resize();
      this.loadAssets().catch((err) => console.error('Asset loading error:', err));
    });
    this.resize();
  }

  // ------------------------------------------------------------------ setup

  _initGL() {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    const floats = gl && (gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    if (!gl || !floats) {
      this._unsupported('WebGL2 with float render targets is unavailable');
      return;
    }
    gl.getExtension('OES_texture_float_linear');
    this.gl = gl;
    this.targets = null;
    try {
      const P = (vs, fs, n) => new Program(gl, vs, fs, n);
      this.p = {
        aurora: P(FULLSCREEN_VS, S.AURORA_FS, 'aurora'),
        exterior: P(FULLSCREEN_VS, S.EXTERIOR_FS, 'exterior'),
        copy: P(FULLSCREEN_VS, S.COPY_FS, 'copy'),
        snow: P(S.SNOW_VS, S.SNOW_FS, 'snow'),
        room: P(FULLSCREEN_VS, S.ROOM_FS, 'room'),
        flame: P(FULLSCREEN_VS, S.FLAME_FS, 'flame'),
        prop: P(S.PROP_VS, S.PROP_FS, 'prop'),
        particle: P(S.PARTICLE_VS, S.PARTICLE_FS, 'particle'),
        down: P(FULLSCREEN_VS, S.DOWN_FS, 'bloom.down'),
        up: P(FULLSCREEN_VS, S.UP_FS, 'bloom.up'),
        final: P(FULLSCREEN_VS, S.FINAL_FS, 'final'),
      };
      this.fireSim = new FireSimulation(gl, this._isSmallDevice() ? 0.6 : 1);
      if (!this.fireSim.ok) throw new Error('float render targets are incomplete');
    } catch (err) {
      this._unsupported(err);
      return;
    }

    this.emptyVao = gl.createVertexArray();
    this.particleVao = gl.createVertexArray();
    this.particleVbo = gl.createBuffer();
    gl.bindVertexArray(this.particleVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.particleData.byteLength, gl.DYNAMIC_DRAW);
    [[0, 4, 0], [1, 4, 16], [2, 3, 32]].forEach(([loc, size, off]) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 44, off);
      gl.vertexAttribDivisor(loc, 1);
    });
    gl.bindVertexArray(this.emptyVao);
  }

  /** Without a capable GPU the pre-rendered still behind the canvas stays on screen. */
  _unsupported(reason) {
    console.warn('Showing the still cabin instead of the live scene:', reason);
    this.supported = false;
    this.gl = null;
    this.canvas.classList.remove('is-live');
  }

  _isSmallDevice() {
    return Math.min(window.innerWidth, window.innerHeight) < 600;
  }

  async loadAssets() {
    if (!this.supported) return;
    const gl = this.gl;
    const room = LAYERS.slice(0, 7);
    const image = (n) => loadBitmap(`${ASSETS}${n}.webp`);
    const all = (prefix, names) => Promise.all(names.map((n) => image(prefix + n)));
    const [man, roomImg, hearthImg, propImg, backdrop, roomMask, frost, hearthMask, propMask, s0f, s0n, s1f, s1n] =
      await Promise.all([
        fetch(`${ASSETS}manifest.json`).then((r) => r.json()),
        all('room_', room),
        all('hearth_', LAYERS),
        all('props_', room),
        image('backdrop'),
        image('room_mask'),
        image('frost'),
        image('hearth_mask'),
        image('props_mask'),
        image('shade0_fire'),
        image('shade0_night'),
        image('shade1_fire'),
        image('shade1_night'),
      ]);
    if (gl.isContextLost()) return;
    this.man = man;
    this.tex = {
      room: textureArray(gl, roomImg),
      hearth: textureArray(gl, hearthImg),
      props: textureArray(gl, propImg),
      backdrop: texture2D(gl, backdrop),
      roomMask: texture2D(gl, roomMask),
      frost: texture2D(gl, frost),
      hearthMask: texture2D(gl, hearthMask),
      propMask: texture2D(gl, propMask),
      shade0F: texture2D(gl, s0f),
      shade0N: texture2D(gl, s0n),
      shade1F: texture2D(gl, s1f),
      shade1N: texture2D(gl, s1n),
    };
    [...roomImg, ...hearthImg, ...propImg, backdrop, roomMask, frost, hearthMask, propMask, s0f, s0n, s1f, s1n].forEach((b) =>
      b.close?.()
    );
    // Let the flames establish themselves before the first frame is shown
    for (let i = 0; i < 70; i++) this.fireSim.step(1 / 60, this.state, 0);
    this.assetsReady = true;
    this.canvas.classList.add('is-live');
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.vw = Math.max(1, rect.width || window.innerWidth);
    this.vh = Math.max(1, rect.height || window.innerHeight);
    const wanted = Math.min(window.devicePixelRatio || 1, 2);
    const cap = Math.sqrt(MAX_PIXELS / (this.vw * this.vh));
    this.dpr = Math.min(wanted, cap) * this.renderScale;
    const w = Math.max(1, Math.round(this.vw * this.dpr));
    const h = Math.max(1, Math.round(this.vh * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h || !this.targets) {
      this.canvas.width = w;
      this.canvas.height = h;
      if (this.gl) this._buildTargets(w, h);
    }
    this._updateCoverTransform();
  }

  _buildTargets(w, h) {
    const gl = this.gl;
    if (this.targets) {
      freeTarget(gl, this.targets.hdr);
      freeTarget(gl, this.targets.sky);
      freeTarget(gl, this.targets.curtains);
      this.targets.bloom.forEach((t) => freeTarget(gl, t));
    }
    const bloom = [];
    for (let i = 1; i <= BLOOM_LEVELS; i++) {
      bloom.push(makeTarget(gl, Math.max(2, w >> i), Math.max(2, h >> i)));
    }
    this.targets = {
      hdr: makeTarget(gl, w, h),
      sky: makeTarget(gl, Math.max(2, Math.ceil(w / 1.5)), Math.max(2, Math.ceil(h / 1.5))),
      curtains: makeTarget(gl, Math.max(2, Math.ceil(w / 4)), Math.max(2, Math.ceil(h / 4))),
      bloom,
    };
  }

  _updateCoverTransform() {
    const { imageWidth: iw, imageHeight: ih } = this.metrics;
    // A whisper of overscan gives the parallax room to move
    // and in portrait the hearth is lifted clear of the controls
    const portrait = this.vh / this.vw > 1.2;
    this.scale = Math.max(this.vw / iw, this.vh / ih) * (portrait ? 1.0795 : 1.018);
    this.offsetX = (this.vw - iw * this.scale) * 0.5;
    this.offsetY = (this.vh - ih * this.scale) * (portrait ? 0.9 : 0.54);
    // On narrow screens the balloon drifts in from the side so the whole picture stays in view
    const left = -this.offsetX / this.scale + 8;
    const need = left - (this.floatingProps.balloon.u * iw - 72);
    this.balloonFit = left > 586 && need < 60 ? { shift: need / iw, scale: 0.88 } : { shift: 0, scale: 1 };
  }

  // ------------------------------------------------------------------ coordinates & interaction

  imageToCanvas(u, v) {
    return {
      x: this.offsetX + u * this.metrics.imageWidth * this.scale,
      y: this.offsetY + v * this.metrics.imageHeight * this.scale,
    };
  }

  canvasToImage(px, py) {
    return {
      u: (px - this.offsetX) / (this.metrics.imageWidth * this.scale),
      v: (py - this.offsetY) / (this.metrics.imageHeight * this.scale),
    };
  }

  _clientToImage(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    return this.canvasToImage(clientX - rect.left, clientY - rect.top);
  }

  isPointInFirebox(clientX, clientY, pad = 0.02) {
    const { u, v } = this._clientToImage(clientX, clientY);
    const fb = this.metrics.firebox;
    return u >= fb.x - pad && u <= fb.x + fb.w + pad && v >= fb.y - pad && v <= fb.y + fb.h + pad;
  }

  /** Current offset of a levitating prop in plate fractions, plus its tilt. */
  /** Phase of a slow motion. In a recorded loop it completes whole cycles, so the end meets the start. */
  _cycle(rate) {
    const turns = (rate * this.loopSeconds) / (Math.PI * 2);
    return this.time * (this.loopSeconds ? (rate * Math.max(1, Math.round(turns))) / turns : rate);
  }

  _propPose(key) {
    const p = this.floatingProps[key];
    const bob = Math.sin(this._cycle(p.bobSpeed) + p.phase) * p.bobAmp - p.impulse * 0.022;
    const angle = Math.sin(this._cycle(p.bobSpeed * 0.72) + p.phase * 1.3) * p.tiltAmp + p.spinImpulse * 0.14;
    const sway = Math.sin(this._cycle(p.bobSpeed * 0.43) + p.phase * 2.1) * (p.swayAmp ?? 0.0016);
    if (key !== 'balloon') return { bob, angle, sway, scale: 1 };
    return { bob, angle, sway: sway + this.balloonFit.shift, scale: this.balloonFit.scale };
  }

  isPointOnFloatingProp(clientX, clientY) {
    if (!this.man) return null;
    const { u, v } = this._clientToImage(clientX, clientY);
    for (const key of ['book', 'chair', 'balloon']) {
      const { box, hit: [x0, y0, x1, y1] } = this.man.props[key];
      const { bob, sway, scale } = this._propPose(key);
      // Undo the pose: props move, and scale about the middle of their sprite
      const bx = (box[0] + box[2]) / 2;
      const by = (box[1] + box[3]) / 2;
      const x = ((u - sway) * 1600 - bx) / scale + bx;
      const y = ((v - bob) * 900 - by) / scale + by;
      const mx = (x1 - x0) * 0.06;
      const my = (y1 - y0) * 0.05;
      if (x > x0 + mx && x < x1 - mx && y > y0 + my && y < y1 - my) return key;
    }
    return null;
  }

  pokeFloatingProp(clientX, clientY) {
    const key = this.isPointOnFloatingProp(clientX, clientY);
    if (!key) return null;
    const prop = this.floatingProps[key];
    prop.impulse = Math.min(1.4, prop.impulse + 0.95);
    prop.spinImpulse = (Math.random() < 0.5 ? -1 : 1) * 0.9;
    const pose = this._propPose(key);
    const u = prop.u + pose.sway;
    const v = prop.v + pose.bob;
    for (let i = 0; i < 16; i++) {
      const ang = (Math.PI * 2 * i) / 16 + (Math.random() - 0.5) * 0.4;
      const speed = 0.028 + Math.random() * 0.045;
      this._addSpark(u + Math.cos(ang) * 0.018, v + Math.sin(ang) * 0.024, Math.cos(ang) * speed, Math.sin(ang) * speed - 0.035, {
        size: 0.9 + Math.random() * 0.9,
        maxLife: 0.8 + Math.random() * 0.8,
        hue: 34 + Math.random() * 20,
        drag: 0.95,
        buoyancy: 0.03,
      });
    }
    return key;
  }

  setPreset(presetId) {
    if (!PRESETS[presetId]) return;
    this.targetPresetId = presetId;
    this.targetPreset = PRESETS[presetId];
  }

  getPresetAudioParams() {
    return this.state.audio;
  }

  getStokeLevel() {
    return this.stokeBoost;
  }

  _stoke(u, v, count, boost, power) {
    const fb = this.metrics.firebox;
    this.fireSim?.injectStokeBurst((u - fb.x) / fb.w, (v - fb.y) / fb.h, power);
    this._spawnSparkBurst(u, v, count);
    this.stokeBoost = Math.min(1, this.stokeBoost + boost);
    // The flue carries it up and out: a moment later the northern lights answer
    this.auroraSurge = Math.min(1.6, this.auroraSurge + 0.55);
  }

  tossSparks(clientX, clientY, force = false) {
    if (!force && !this.isPointInFirebox(clientX, clientY, 0.025)) return false;
    const fb = this.metrics.firebox;
    const p = this._clientToImage(clientX, clientY);
    const u = clamp(p.u, fb.x + 0.03, fb.x + fb.w - 0.03);
    const v = clamp(p.v, fb.y + 0.06, fb.y + fb.h - 0.02);
    this._stoke(u, v, 36 + Math.floor(Math.random() * 18), 0.58, 1.05);
    return true;
  }

  stokeCenter() {
    const fb = this.metrics.firebox;
    this._stoke(fb.cx + (Math.random() - 0.5) * 0.04, fb.bottomY - 0.05, 42, 0.65, 1.15);
  }

  // ------------------------------------------------------------------ particles

  _addSpark(u, v, vu, vv, o) {
    this.sparks.push({ u, v, vu, vv, life: 0, inside: false, wobble: Math.random() * 6.283, inv: 0.215, ...o });
    if (this.sparks.length > 380) this.sparks.splice(0, this.sparks.length - 380);
  }

  _spawnSparkBurst(u, v, count) {
    for (let i = 0; i < count; i++) {
      const hero = i < 10;
      this._addSpark(
        u + (Math.random() - 0.5) * 0.024,
        v + (Math.random() - 0.5) * 0.016,
        (Math.random() - 0.5) * (hero ? 0.16 : 0.1) + this.state.draftLean * 0.025,
        -(hero ? 0.14 + Math.random() * 0.2 : 0.07 + Math.random() * 0.15),
        {
          size: hero ? 1.0 + Math.random() * 0.7 : 0.45 + Math.random() * 0.6,
          maxLife: hero ? 1.1 + Math.random() * 1.4 : 0.6 + Math.random(),
          hue: 26 + Math.random() * 28,
          drag: 0.94 + Math.random() * 0.04,
          buoyancy: 0.06 + Math.random() * 0.09,
          inside: !hero && Math.random() < 0.6,
          inv: hero ? 0.23 + Math.random() * 0.05 : 0.215,
        }
      );
    }
  }

  _createRoomEmber(anywhere = false) {
    const fb = this.metrics.firebox;
    const near = Math.random();
    return {
      u: anywhere ? 0.08 + Math.random() * 0.84 : fb.cx + (Math.random() - 0.5) * fb.w * 0.9,
      v: anywhere ? Math.random() * 0.95 : fb.topY + 0.04 + Math.random() * 0.1,
      vu: (Math.random() - 0.5) * 0.028,
      vv: -(0.018 + Math.random() * 0.045),
      life: anywhere ? Math.random() : 0,
      maxLife: 5 + Math.random() * 8,
      phase: Math.random() * 6.283,
      hue: 18 + Math.random() * 30,
      // A few drift close to the lens and melt into bokeh
      inv: near > 0.86 ? 0.42 + Math.random() * 0.5 : 0.19 + Math.random() * 0.12,
      size: 0.55 + Math.random() * 0.65,
    };
  }

  _createMote() {
    return {
      u: 0.12 + Math.random() * 0.76,
      v: 0.2 + Math.random() * 0.75,
      phase: Math.random() * 6.283,
      speed: 0.4 + Math.random() * 0.8,
      size: 0.35 + Math.random() * 0.5,
      inv: 0.18 + Math.random() * 0.2,
    };
  }

  step(dt) {
    const d = Math.min(dt, 0.05);
    this.time += d;
    this._adaptQuality();
    lerpPresetState(this.state, this.targetPreset, 1 - Math.exp(-d * 2.1));
    const s = this.state;

    this.stokeBoost *= Math.exp(-d * 0.85);
    if (this.stokeBoost < 0.004) this.stokeBoost = 0;
    if (this.assetsReady) this.fireSim.step(d, s, this.stokeBoost);

    this.snowFall += d * (0.22 + s.snowSpeed * 0.55);
    this.snowDrift += d * Math.sin(s.windAngle) * s.snowSpeed * 1.9;
    this.auroraSurge *= Math.exp(-d * 0.32);
    this._surge = (this._surge || 0) + (this.auroraSurge - (this._surge || 0)) * (1 - Math.exp(-d * 1.1));
    this.auroraPhase += d * (0.35 + s.auroraSpeed * 0.75 + this._surge * 0.8);

    const m = this.meteor;
    if (m.life > 0) {
      m.life = m.life + d * 1.25 >= 1 ? 0 : m.life + d * 1.25;
    } else if ((m.wait -= d) < 0) {
      Object.assign(m, { life: 0.01, x: 380 + Math.random() * 700, y: 150 + Math.random() * 170, wait: 22 + Math.random() * 45 });
      m.angle = Math.random() < 0.5 ? 0.35 + Math.random() * 0.4 : Math.PI - 0.35 - Math.random() * 0.4;
    }

    for (const p of Object.values(this.floatingProps)) {
      p.impulse *= Math.exp(-d * 2.6);
      p.spinImpulse *= Math.exp(-d * 2.9);
    }

    // The camera breathes
    const k = 1 - Math.exp(-d * 2.2);
    const drift = this.calm ? 0 : 1;
    const wantX = drift * (this.pointer.x * 0.05 + Math.sin(this.time * 0.11) * 0.018);
    const wantZ = drift * (-this.pointer.y * 0.022 + Math.sin(this.time * 0.083 + 1) * 0.008);
    this.cam.x += (wantX - this.cam.x) * k;
    this.cam.z += (wantZ - this.cam.z) * k;

    this._stepSparks(d);
    this._stepEmbers(d);
  }

  _stepSparks(dt) {
    const s = this.state;
    const heat = s.fireIntensity + this.stokeBoost * 0.52;
    const want = (s.fireboxSparkRate * 1.3 + this.stokeBoost * 24) * dt;
    const fb = this.metrics.firebox;
    for (let n = Math.floor(want) + (Math.random() < want % 1 ? 1 : 0); n > 0; n--) {
      this._addSpark(
        fb.cx + (Math.random() - 0.5) * fb.w * 0.66,
        fb.bottomY - 0.03 - Math.random() * 0.06,
        (Math.random() - 0.5) * 0.03 + s.draftLean * 0.02,
        -(0.06 + Math.random() * 0.1) * (0.85 + heat * 0.25),
        {
          size: 0.32 + Math.random() * 0.5,
          maxLife: 0.7 + Math.random() * 1.2,
          hue: 26 + Math.random() * 26,
          drag: 0.985,
          buoyancy: 0.03,
          inside: Math.random() < 0.92,
        }
      );
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i];
      p.life += dt / p.maxLife;
      if (p.life >= 1) {
        this.sparks.splice(i, 1);
        continue;
      }
      const swirl = Math.sin(this.time * 7.5 + p.wobble + p.life * 8) * 0.11;
      p.vu = p.vu * Math.pow(p.drag, dt * 60) + (swirl + s.draftLean * 0.04) * dt;
      p.vv = p.vv * Math.pow(0.97, dt * 60) - p.buoyancy * dt + 0.03 * dt;
      p.u += p.vu * dt;
      p.v += p.vv * dt;
    }
  }

  _stepEmbers(dt) {
    const active = this._activeEmbers();
    this.roomEmbers.forEach((e, i) => {
      e.life += dt / e.maxLife;
      if (e.life >= 1 || e.v < -0.05 || e.u < 0.02 || e.u > 0.98) {
        if (i < active) this.roomEmbers[i] = this._createRoomEmber(false);
        return;
      }
      e.u += (e.vu + Math.sin(this.time * 1.15 + e.phase) * 0.018 + this.state.draftLean * 0.01) * dt;
      e.v += e.vv * dt;
    });
    for (const m of this.motes) {
      m.u += (Math.sin(this.time * 0.21 * m.speed + m.phase) * 0.004 + 0.0012) * dt;
      m.v += (Math.cos(this.time * 0.17 * m.speed + m.phase * 2) * 0.005 - 0.001) * dt;
      if (m.u > 0.9) m.u = 0.1;
      if (m.v < 0.15) m.v = 0.95;
    }
  }

  _activeEmbers() {
    return Math.min(this.roomEmbers.length, Math.round(this.roomEmbers.length * (this.state.roomEmberDensity / 1.35)));
  }

  _push(u, v, r, soft, dx, dy, inv, inside, color) {
    if (this.particleCount >= MAX_PARTICLES) return;
    this.particleData.set([u * 1600, v * 900, r, soft, dx, dy, inv, inside ? 1 : 0, ...color], this.particleCount++ * 11);
  }

  _gatherParticles(light) {
    this.particleCount = 0;
    const shutter = 1 / 45;
    for (const p of this.sparks) {
      const fade = Math.pow(1 - p.life, 1.25) * Math.min(1, p.life * 14);
      this._push(p.u, p.v, p.size * 1.35, 0, p.vu * 1600 * shutter, p.vv * 900 * shutter, p.inv, p.inside, emberColor(p.hue - p.life * 16, 34 * fade));
    }
    const density = this.state.roomEmberDensity;
    // Large out-of-focus embers fade as they pass the balloon: over the picture they read as smudges
    const balloon = this._propPose('balloon');
    const [x0, y0, x1, y1] = this.man.props.balloon.hit;
    const clearOfPicture = (e, r) => {
      const slide = 1132 * (e.inv - 1 / 4.4);      // parallax between the ember and the balloon
      const du = Math.abs(e.u * 1600 - this.cam.x * slide - (x0 + x1) / 2 - balloon.sway * 1600) - (x1 - x0) / 2;
      const dv = Math.abs(e.v * 900 + this.cam.z * slide - (y0 + y1) / 2 - balloon.bob * 900) - (y1 - y0) / 2;
      return clamp((Math.max(du, dv) - r) / 24, 0, 1);
    };
    this.roomEmbers.slice(0, this._activeEmbers()).forEach((e) => {
      const fade = Math.min(1, e.life * 6) * Math.min(1, (1 - e.life) * 2.5);
      const glow = fade * (0.6 + 0.4 * Math.sin(this.time * 5.2 + e.phase)) * clamp(0.5 + density * 0.4, 0, 1);
      const coc = Math.max(0, e.inv - 0.32) * 26;
      const r = e.size * (e.inv / 0.21) * 1.25 + coc;
      const show = coc > 0 ? clearOfPicture(e, r) : 1;
      this._push(e.u, e.v, r, clamp(coc / 3, 0, 1), 0, 0, e.inv, false, emberColor(e.hue, (22 * glow * show) / (1 + coc * coc * 1.1)));
    });
    // Dust only shows where moonlight or firelight finds it
    for (const m of this.motes) {
      const beam = clamp(1 - Math.abs(m.u - (0.26 + (1 - m.v) * -0.1 + 0.3)) * 2.4, 0, 1) * clamp((m.v - 0.3) * 2, 0, 1);
      const fire = clamp(1 - Math.hypot((m.u - 0.5) * 1.8, m.v - 0.68) * 2.1, 0, 1);
      const tw = 0.55 + 0.45 * Math.sin(this.time * m.speed * 1.7 + m.phase * 3);
      const c = [
        (light.moon * 0.35 * beam + light.fire * 0.42 * fire) * tw,
        (light.moon * 0.45 * beam + light.fire * 0.2 * fire) * tw,
        (light.moon * 0.65 * beam + light.fire * 0.07 * fire) * tw,
      ];
      this._push(m.u, m.v, m.size, 0, 0, 0, m.inv, false, c);
    }
    // The book sheds a little gold as it turns its pages
    const pose = this._propPose('book');
    for (let i = 0; i < 9; i++) {
      const c = (this.time * 0.13 + i * 0.111) % 1;
      const u = 0.31 + pose.sway + Math.sin(this.time * 0.6 + i * 2.3) * 0.022 + (i % 3) * 0.008 - 0.008;
      const v = 0.632 + pose.bob - 0.02 - c * 0.15;
      this._push(u, v, 0.62 + (i % 2) * 0.28, 0, 0, 0, 0.235, false, emberColor(46, Math.sin(c * Math.PI) * (4 + this._surge * 6)));
    }
  }

  // ------------------------------------------------------------------ drawing

  /** Drop resolution a notch when the GPU cannot hold a smooth frame. */
  _adaptQuality() {
    const now = performance.now();
    const ms = now - (this._lastFrameAt ?? now);     // wall clock: the simulation step is clamped
    this._lastFrameAt = now;
    if (!this.assetsReady || document.hidden || ms > 1000) return;
    this._frameMs += (ms - this._frameMs) * 0.06;
    this._sinceScale += ms / 1000;
    if (this._sinceScale < 2.5) return;
    this._sinceScale = 0;
    const last = this._lastDrop;
    if (last && this._frameMs > last.ms * 0.93) {
      // Fewer pixels bought nothing: the display itself is capped (battery saver, 30 Hz), so stay sharp
      this.renderScale = last.scale;
      this._adaptDone = true;
      this._lastDrop = null;
      this.resize();
      return;
    }
    this._lastDrop = null;
    if (this._adaptDone || this._frameMs < 24 || this.renderScale <= 0.5) return;
    this._lastDrop = { ms: this._frameMs, scale: this.renderScale };
    this.renderScale = Math.max(0.5, this.renderScale * 0.8);
    this.resize();
  }

  /** What each baked light layer is worth right now. */
  _lights() {
    const s = this.state;
    const f = this.fireSim.flicker;
    const fire = (0.12 + 0.86 * Math.pow(s.fireIntensity, 1.25)) * s.hearthGlowIntensity * (1 + this.stokeBoost * 0.55);
    const height = 0.7 + 0.32 * s.flameHeight;
    const [ar, ag, ab] = this._auroraTint();
    const surge = 1 + (this._surge || 0);
    const breathe = 0.9 + 0.1 * Math.sin(this.auroraPhase * 0.9);
    const sky = s.skyFill;
    const glow = s.auroraIntensity * s.auroraIntensity * 1.5 * surge * breathe;
    return {
      fire,
      moon: s.moonlight,
      coals: [1, 1.35, 1.7].map((v) => v * 6.8 * s.emberBedGlow * s.emberBedGlow * (0.9 + 0.1 * f[2])),
      flameL: [1, 1.2, 1.55].map((v) => v * 7.2 * fire * f[0]),
      flameR: [1, 1.2, 1.55].map((v) => v * 7.2 * fire * f[1]),
      flameC: [1, 1.2, 1.55].map((v) => v * 8.8 * fire * f[2] * height),
      moonC: [1.5, 1.72, 2.05].map((v) => v * s.moonlight),
      sky: [
        sky * 0.62 + ar * glow,
        sky * 0.86 + ag * glow,
        sky * 1.42 + ab * glow,
      ],
      lamps: [1, 1.12, 1.35].map((v) => v * 4.2 * s.lampGlow),
      embers: [1, 1, 1].map((v) => v * 0.36 * s.emberBedGlow * (0.88 + 0.12 * f[2]) * (1 + this.stokeBoost * 0.4)),
    };
  }

  _auroraTint() {
    const h = clamp(this.state.auroraHueShift, 0, 1);
    return [mix(0.10, 0.30, h), mix(0.72, 0.62, h), mix(0.44, 0.66, h)];
  }

  _scaled(light, whites, names) {
    const out = [];
    names.forEach((n) => {
      const c = n === 'moon' ? light.moonC : light[n];
      out.push(c[0] * whites[n], c[1] * whites[n], c[2] * whites[n]);
    });
    return out;
  }

  render() {
    if (!this.assetsReady || !this.gl || this.gl.isContextLost()) return;
    const gl = this.gl;
    const { hdr, sky, curtains, bloom } = this.targets;
    const s = this.state;
    const man = this.man;
    const light = this._lights();
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const px = cw / this.vw;
    const canvas = [cw, ch];
    const uView = [this.offsetX * px, this.offsetY * px, this.scale * px, ch];
    const uCam = [this.cam.x, this.cam.z, man.camera.f, 1 / man.hearthDepth];
    const uInset = man.inset;
    const uTime = this.time % 3600;
    const surge = this._surge || 0;
    const tint = this._auroraTint().map((v) => v * s.auroraIntensity * (1 + surge) * 0.20);
    const warm = [1, 0.5, 0.18].map((v) => v * 0.42 * light.fire * this.fireSim.energy);
    // A storm swallows the light and most of the colour with it
    const storm = clamp((s.frostIntensity - 0.2) * 2, 0, 1);
    const night = (rgb, gain) => {
      const c = rgb.map((v) => linear(v) * gain * (1 - storm * 0.45));
      const grey = (c[0] + c[1] + c[2]) / 3;
      return c.map((v) => mix(v, grey, storm * 0.35));
    };
    const skyTop = night(s.skyTop, 0.9);
    const skyLow = night(s.skyBottom, 1.35);
    gl.bindVertexArray(this.emptyVao);
    gl.disable(gl.BLEND);

    const quad = (program, target, uniforms) => {
      bindTarget(gl, target, this.canvas);
      program.use(uniforms);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    // 1. Night outside, a little under full resolution
    const viewFor = (t) => [uView[0], uView[1], uView[2]].map((v) => (v * t.w) / cw).concat(t.h);
    const uAurora = [s.auroraIntensity * (0.42 + 0.2 * s.auroraCurtains) * (1 + surge * 0.9), this.auroraPhase, clamp(s.auroraHueShift, 0, 1), surge];
    quad(this.p.aurora, curtains, { uView: viewFor(curtains), uCam, uAurora });
    quad(this.p.exterior, sky, {
      uView: viewFor(sky),
      uCam,
      uCurtains: curtains,
      uTexel: [1 / curtains.w, 1 / curtains.h],
      uMask: this.tex.roomMask,
      uBackdrop: this.tex.backdrop,
      uSkyTop: skyTop,
      uSkyLow: skyLow,
      uAuroraTint: tint,
      uWarm: warm,
      uAurora,
      uMeteor: [this.meteor.x, this.meteor.y, this.meteor.life, this.meteor.angle],
      uTime,
      uMoon: s.moonlight * 0.75 + 0.12,
      uFrost: clamp((s.frostIntensity - 0.1) * 1.35, 0, 1),
      uWind: Math.min(1, Math.sin(s.windAngle) * s.snowSpeed * 0.5),
    });
    quad(this.p.copy, hdr, { uTex: sky, uGain: 1 });

    // 2. Falling snow, warmed where it passes our windows
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const slope = Math.tan(clamp(s.windAngle, -1.1, 1.1)) * 1.4;
    this.p.snow.use({
      uView,
      uCam,
      uCanvas: canvas,
      uSnow: [this.snowFall, this.snowDrift, slope, s.snowStreak],
      uAmbient: [0.16 + tint[0], 0.2 + tint[1], 0.29 + tint[2]].map((v) => v * (0.7 + s.moonlight * 0.9 + s.frostIntensity * 0.4)),
      uWarm: warm.map((v) => v * 1.5),
      uTime,
    });
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.round(s.snowCount * 7));

    // 3. The cabin, lit
    const lift = (key) => {
      const { bob } = this._propPose(key);
      const [lo, hi] = man.shadeLift;
      return clamp((-bob * 900 - lo) / (hi - lo), 0, 1);
    };
    const white = man.white;
    const roomNames = LAYERS.slice(0, 7);
    this.p.room.use({ uView, uCam, uInset, uTime });
    gl.uniform3fv(this.p.room.loc('uRoomLight'), this._scaled(light, white.room, roomNames));
    gl.uniform3fv(this.p.room.loc('uHearthLight'), this._scaled(light, white.hearth, LAYERS));
    this.p.room.set({
      uRoom: this.tex.room,
      uHearth: this.tex.hearth,
      uMask: this.tex.roomMask,
      uFrostMap: this.tex.frost,
      uHearthMask: this.tex.hearthMask,
      uShade0F: this.tex.shade0F,
      uShade0N: this.tex.shade0N,
      uShade1F: this.tex.shade1F,
      uShade1N: this.tex.shade1N,
      uInv: [man.invDepth[0], man.invDepth[1]],
      uLift: [lift('book'), lift('chair')],
      uFrost: s.frostIntensity,
      uFrostLight: [0.05 + tint[0] * 0.5 + warm[0] * 0.09, 0.075 + tint[1] * 0.5 + warm[1] * 0.10, 0.12 + tint[2] * 0.5 + warm[2] * 0.12],
    });
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 4. Flames, only where the hood's mouth is open
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.enable(gl.SCISSOR_TEST);
    const x0 = uView[0] + (uInset[0] - 4) * uView[2];
    const y1 = uView[1] + (uInset[3] + 4) * uView[2];
    gl.scissor(Math.floor(x0), Math.floor(ch - y1), Math.ceil((uInset[2] - uInset[0] + 8) * uView[2]), Math.ceil((uInset[3] - uInset[1] + 8) * uView[2]));
    this.p.flame.use({
      uView,
      uCam,
      uInset,
      uDye: this.fireSim.texture,
      uHearthMask: this.tex.hearthMask,
      uDomain: [FIRE_DOMAIN.x0, FIRE_DOMAIN.z0, FIRE_DOMAIN.w, FIRE_DOMAIN.h],
      uDepth: FIRE_DOMAIN.depth,
      uDyeRes: this.fireSim.dyeRes,
      uGain: 1.5,
      uTime,
    });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);

    // 5. The balloon, the armchair and the book
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.p.prop.use({ uView, uCam, uCanvas: canvas, uProps: this.tex.props, uPropMask: this.tex.propMask });
    const propLight = this._scaled(light, white.props, roomNames);
    for (const [key, depth, gain] of [['balloon', 4.4, 0.52], ['chair', 4.3, 1], ['book', 4.25, 1]]) {
      // gain: the glossy print sits closer to its key light than the upholstery, so it gets less of the fire
      gl.uniform3fv(this.p.prop.loc('uPropLight'), propLight.map((v, i) => (i < 12 ? v * gain : v)));
      const { box, rect, hit } = man.props[key];
      const { bob, angle, sway, scale } = this._propPose(key);
      const [sw, sh] = man.propSheet;
      this.p.prop.set({
        uBox: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2, box[2] - box[0], box[3] - box[1]],
        uPose: [sway * 1600, bob * 900, angle, scale],
        uRect: [rect[0] / sw, rect[1] / sh, rect[2] / sw, rect[3] / sh],
        uDepthInv: 1 / depth,
        // The balloon's ribbon trails behind its drift, more so toward the loose end
        uRibbon: key === 'balloon' ? [(hit[3] - box[1]) / (box[3] - box[1]), (4.5 + this.floatingProps[key].impulse * 5) / (box[2] - box[0]), this._cycle(1.15)] : [1, 0, 0],
      });
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // 6. Sparks, embers, dust
    this._gatherParticles(light);
    if (this.particleCount) {
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.bindVertexArray(this.particleVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.particleVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.particleData, 0, this.particleCount * 11);
      this.p.particle.use({ uView, uCam, uCanvas: canvas, uInset, uHearthMask: this.tex.hearthMask });
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.particleCount);
      gl.bindVertexArray(this.emptyVao);
    }
    gl.disable(gl.BLEND);

    // 7. Lens glow
    let src = hdr;
    bloom.forEach((t, i) => {
      quad(this.p.down, t, { uTex: src, uTexel: [1 / src.w, 1 / src.h], uFirst: i === 0 ? 0.12 : 0 });
      src = t;
    });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = bloom.length - 1; i > 0; i--) {
      quad(this.p.up, bloom[i - 1], { uTex: bloom[i], uTexel: [1 / bloom[i].w, 1 / bloom[i].h], uGain: 0.82 });
    }
    gl.disable(gl.BLEND);

    // 8. Film
    const focus = this.imageToCanvas(0.5, 0.62);
    quad(this.p.final, null, {
      uHdr: hdr,
      uBloom: bloom[0],
      uCanvas: canvas,
      uFocus: [focus.x / this.vw, 1 - focus.y / this.vh],
      // Eyes adjust: a roaring fire stops the lens down, embers open it up
      uExposure: 1.12 * Math.pow(Math.max(0.3, light.fire), -0.32),
      uBloomGain: 0.05,
      uGrain: this.grain,
      uTime,
    });
  }
}
