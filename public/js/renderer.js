import { PRESETS, clonePresetState, lerpPresetState } from './presets.js';
import { FireSimulation } from './fire-sim.js';

const DEFAULT_METRICS = {
  imageWidth: 1600,
  imageHeight: 900,
  firebox: { x: 0.41437, y: 0.67778, w: 0.17125, h: 0.14222, cx: 0.49969, topY: 0.67778, bottomY: 0.82 },
  windows: { x: 0.17688, y: 0.05556, w: 0.65063, h: 0.74556, cx: 0.50187, topY: 0.05556, bottomY: 0.80111 },
};

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${src}`));
    img.src = src;
  });
}

function makeSeededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export class FireplaceRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.vw = 1280;
    this.vh = 720;
    this.dpr = 1;

    this.metrics = DEFAULT_METRICS;
    this.assetsReady = false;
    this.images = {
      scene: null,
      alpineBackdrop: null,
      logBack: null,
      logLeft: null,
      logRight: null,
      floatingBook: null,
      floatingChair: null,
    };
    this.shaded = {
      logBack: null,
      logLeft: null,
      logRight: null,
      floatingBook: null,
      floatingChair: null,
    };

    // Cover transform metrics
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;

    // Preset state & smooth blending
    this.targetPresetId = 'cozy';
    this.targetPreset = PRESETS.cozy;
    this.state = clonePresetState(PRESETS.cozy);
    this.stokeBoost = 0;
    this.time = 0;

    // Real-time fluid fire simulation (128x104 advected heat grid)
    this.fireSim = new FireSimulation(128, 104);

    // Procedural particles
    this.stars = [];
    this.snowflakes = [];
    this.fireboxMotes = [];
    this.sparks = [];
    this.roomEmbers = [];

    // Levitating photographic cabin elements positioned cleanly in the chalet
    this.floatingProps = {
      book: {
        u: 0.31,
        v: 0.64,
        widthFrac: 0.084,
        bobAmp: 0.010,
        bobSpeed: 1.05,
        tiltAmp: 0.045,
        phase: 0.6,
        impulse: 0,
        spinImpulse: 0,
      },
      chair: {
        u: 0.70,
        v: 0.69,
        widthFrac: 0.145,
        bobAmp: 0.009,
        bobSpeed: 0.82,
        tiltAmp: 0.020,
        phase: 2.3,
        impulse: 0,
        spinImpulse: 0,
      },
    };

    // Lightweight offscreen buffer for silky, banding-free aurora without ctx.filter blur
    this.auroraCanvas = document.createElement('canvas');
    this.auroraCanvas.width = 160;
    this.auroraCanvas.height = 90;
    this.auroraCtx = this.auroraCanvas.getContext('2d');

    this._initSceneGeometry();
    this.resize();
  }

  _initSceneGeometry() {
    const rand = makeSeededRandom(20261227);

    // Subtle twinkling pinpoint stars in the upper Arctic night sky above the photographic peaks
    this.stars = [];
    for (let i = 0; i < 85; i++) {
      this.stars.push({
        u: 0.16 + rand() * 0.68,
        v: 0.03 + rand() * 0.44,
        r: 0.45 + rand() * 0.95,
        phase: rand() * Math.PI * 2,
        speed: 0.8 + rand() * 2.0,
        alpha: 0.28 + rand() * 0.55,
      });
    }

    // Snowflakes pool (up to 300 active)
    this.snowflakes = [];
    for (let i = 0; i < 300; i++) {
      const depth = rand();
      this.snowflakes.push({
        u: 0.15 + rand() * 0.72,
        v: 0.02 + rand() * 0.82,
        depth,
        size: 0.8 + depth * 2.6,
        speedMul: 0.55 + depth * 1.15,
        driftPhase: rand() * Math.PI * 2,
        driftAmp: 0.008 + rand() * 0.018,
        alpha: 0.25 + depth * 0.65,
      });
    }

    // Ambient floating room embers pool
    this.roomEmbers = [];
    for (let i = 0; i < 110; i++) {
      this.roomEmbers.push(this._createRoomEmber(true));
    }

    // Crisp golden micro-sparks & embers suspended inside the firebox cavity
    this.fireboxMotes = [];
    for (let i = 0; i < 48; i++) {
      this.fireboxMotes.push({
        rx: (rand() - 0.5) * 0.94,
        ry: 0.08 + rand() * 0.88,
        speed: 0.14 + rand() * 0.34,
        size: 0.65 + rand() * 1.65,
        phase: rand() * Math.PI * 2,
        drift: 0.025 + rand() * 0.055,
        hue: 22 + rand() * 34,
      });
    }
  }

  _createRoomEmber(randomY = false) {
    const fb = this.metrics.firebox;
    return {
      u: randomY ? 0.12 + Math.random() * 0.76 : fb.cx + (Math.random() - 0.5) * fb.w * 0.9,
      v: randomY ? Math.random() * 0.92 : fb.topY + 0.02 + Math.random() * 0.08,
      vu: (Math.random() - 0.5) * 0.028,
      vv: -(0.022 + Math.random() * 0.055),
      size: 0.8 + Math.random() * 2.2,
      life: randomY ? Math.random() : 0,
      maxLife: 4.5 + Math.random() * 7.5,
      phase: Math.random() * Math.PI * 2,
      hue: 16 + Math.random() * 34,
    };
  }

  async loadAssets() {
    const [
      metricsResp,
      scene,
      alpineBackdrop,
      logBack,
      logLeft,
      logRight,
      floatingBook,
      floatingChair,
    ] = await Promise.all([
      fetch('assets/scene-metrics.json').then((r) => (r.ok ? r.json() : DEFAULT_METRICS)).catch(() => DEFAULT_METRICS),
      loadImage('assets/chalet-scene.webp'),
      loadImage('assets/alpine-backdrop.webp?v=2'),
      loadImage('assets/log-back.webp'),
      loadImage('assets/log-left.webp'),
      loadImage('assets/log-right.webp'),
      loadImage('assets/floating-book.webp?v=2'),
      loadImage('assets/floating-chair.webp?v=2'),
    ]);

    this.metrics = metricsResp || DEFAULT_METRICS;
    this.images.scene = scene;
    this.images.alpineBackdrop = alpineBackdrop;
    this.images.logBack = logBack;
    this.images.logLeft = logLeft;
    this.images.logRight = logRight;
    this.images.floatingBook = floatingBook;
    this.images.floatingChair = floatingChair;
    this._buildShadedSprites();
    this.assetsReady = true;
    this._updateCoverTransform();
  }

  _shadeSprite(img, shadeFn) {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth || img.width;
    c.height = img.naturalHeight || img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    g.globalCompositeOperation = 'source-atop';
    shadeFn(g, c.width, c.height);
    g.globalCompositeOperation = 'source-over';
    return c;
  }

  _buildShadedSprites() {
    // 1. Pre-bake dark midnight chalet lighting strictly onto opaque cabin pixels (source-atop preserves transparent windows & firebox!)
    this.shaded.darkChalet = this._shadeSprite(this.images.scene, (g, w, h) => {
      const fb = this.metrics.firebox;
      const cx = fb.cx * w;
      const cy = (fb.y + fb.h * 0.62) * h;

      // Rich nocturnal multiply lighting radiating from the Malm fireplace across the chalet
      g.globalCompositeOperation = 'source-atop';
      const roomLight = g.createRadialGradient(cx, cy, w * 0.06, cx, cy - h * 0.04, w * 0.64);
      roomLight.addColorStop(0.0, 'rgba(32, 16, 8, 0.06)');
      roomLight.addColorStop(0.24, 'rgba(20, 10, 6, 0.30)');
      roomLight.addColorStop(0.52, 'rgba(12, 7, 5, 0.64)');
      roomLight.addColorStop(0.80, 'rgba(7, 4, 3, 0.84)');
      roomLight.addColorStop(1.0, 'rgba(4, 2, 2, 0.92)');
      g.fillStyle = roomLight;
      g.fillRect(0, 0, w, h);

      // Dim the bright overhead chandelier at top center so the fire owns the room (full-canvas rect avoids any horizontal seam)
      const chand = g.createRadialGradient(w * 0.50, h * 0.02, w * 0.01, w * 0.50, h * 0.03, w * 0.21);
      chand.addColorStop(0, 'rgba(8, 5, 4, 0.74)');
      chand.addColorStop(0.55, 'rgba(10, 6, 4, 0.34)');
      chand.addColorStop(1, 'rgba(0, 0, 0, 0)');
      g.fillStyle = chand;
      g.fillRect(0, 0, w, h);

      // Deep A-frame left/right corner shadows & ceiling darkness
      const leftWall = g.createLinearGradient(0, 0, w * 0.34, 0);
      leftWall.addColorStop(0, 'rgba(3, 2, 1, 0.68)');
      leftWall.addColorStop(1, 'rgba(3, 2, 1, 0)');
      g.fillStyle = leftWall;
      g.fillRect(0, 0, w * 0.34, h);

      const rightWall = g.createLinearGradient(w, 0, w * 0.66, 0);
      rightWall.addColorStop(0, 'rgba(3, 2, 1, 0.68)');
      rightWall.addColorStop(1, 'rgba(3, 2, 1, 0)');
      g.fillStyle = rightWall;
      g.fillRect(w * 0.66, 0, w * 0.34, h);
    });

    // 2. Deep charred wood contrast so glowing fluid flames wrap dramatically around dark logs
    const charLog = (img, darkness) =>
      this._shadeSprite(img, (g, w, h) => {
        const grad = g.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, `rgba(14, 7, 4, ${darkness})`);
        grad.addColorStop(0.62, `rgba(26, 11, 5, ${(darkness * 0.85).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(92, 24, 4, 0.36)');
        g.fillStyle = grad;
        g.fillRect(0, 0, w, h);
      });

    this.shaded.logBack = charLog(this.images.logBack, 0.72);
    this.shaded.logLeft = charLog(this.images.logLeft, 0.58);
    this.shaded.logRight = charLog(this.images.logRight, 0.62);

    // 3. Floating book (left of hearth): firelit warm right side, deep twilight shadow on left edge
    this.shaded.floatingBook = this._shadeSprite(this.images.floatingBook, (g, w, h) => {
      const grad = g.createLinearGradient(0, 0, w, h * 0.2);
      grad.addColorStop(0, 'rgba(8, 5, 3, 0.74)');
      grad.addColorStop(0.55, 'rgba(18, 10, 6, 0.48)');
      grad.addColorStop(1, 'rgba(54, 24, 6, 0.22)');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);

      // Warm amber firelight sheen strictly clipped inside the book's exact pixel silhouette
      const rim = g.createRadialGradient(w * 0.88, h * 0.52, w * 0.04, w * 0.78, h * 0.52, w * 0.52);
      rim.addColorStop(0, 'rgba(255, 146, 48, 0.24)');
      rim.addColorStop(1, 'rgba(255, 92, 16, 0)');
      g.fillStyle = rim;
      g.fillRect(0, 0, w, h);
    });

    // 4. Floating plaid chair (right of hearth): firelit warm left side, deep nocturnal shadow on far right
    this.shaded.floatingChair = this._shadeSprite(this.images.floatingChair, (g, w, h) => {
      const grad = g.createLinearGradient(0, h * 0.2, w, h * 0.1);
      grad.addColorStop(0, 'rgba(42, 18, 6, 0.24)');
      grad.addColorStop(0.48, 'rgba(16, 9, 5, 0.56)');
      grad.addColorStop(1, 'rgba(5, 3, 2, 0.82)');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);

      // Under-seat occlusion shadow
      const bot = g.createLinearGradient(0, h * 0.65, 0, h);
      bot.addColorStop(0, 'rgba(0, 0, 0, 0)');
      bot.addColorStop(1, 'rgba(5, 2, 1, 0.58)');
      g.fillStyle = bot;
      g.fillRect(0, h * 0.65, w, h * 0.35);

      // Warm amber firelight highlight strictly clipped inside the chair's exact pixel silhouette
      const rim = g.createRadialGradient(w * 0.08, h * 0.56, w * 0.04, w * 0.18, h * 0.56, w * 0.48);
      rim.addColorStop(0, 'rgba(255, 136, 40, 0.26)');
      rim.addColorStop(1, 'rgba(255, 82, 14, 0)');
      g.fillStyle = rim;
      g.fillRect(0, 0, w, h);
    });
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.vw = Math.max(1, rect.width || window.innerWidth);
    this.vh = Math.max(1, rect.height || window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.round(this.vw * this.dpr);
    this.canvas.height = Math.round(this.vh * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._updateCoverTransform();
  }

  _updateCoverTransform() {
    const iw = this.metrics.imageWidth || 1600;
    const ih = this.metrics.imageHeight || 900;
    this.scale = Math.max(this.vw / iw, this.vh / ih);
    this.offsetX = (this.vw - iw * this.scale) * 0.5;
    // Slight vertical anchor keeps the Malm hearth richly centered across tall & wide screens
    this.offsetY = (this.vh - ih * this.scale) * 0.54;
  }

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

  getFireboxRect() {
    const fb = this.metrics.firebox;
    const tl = this.imageToCanvas(fb.x, fb.y);
    return {
      x: tl.x,
      y: tl.y,
      w: fb.w * this.metrics.imageWidth * this.scale,
      h: fb.h * this.metrics.imageHeight * this.scale,
    };
  }

  isPointInFirebox(clientX, clientY, pad = 0.025) {
    const rect = this.canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const { u, v } = this.canvasToImage(px, py);
    const fb = this.metrics.firebox;
    return (
      u >= fb.x - pad &&
      u <= fb.x + fb.w + pad &&
      v >= fb.y - pad &&
      v <= fb.y + fb.h + pad * 0.9
    );
  }

  _getFloatingPropBox(key) {
    const prop = this.floatingProps[key];
    const img = key === 'book' ? this.images.floatingBook : this.images.floatingChair;
    if (!prop || !img) return null;
    const bobV = Math.sin(this.time * prop.bobSpeed + prop.phase) * prop.bobAmp - prop.impulse * 0.022;
    const center = this.imageToCanvas(prop.u, prop.v + bobV);
    const w = this.metrics.imageWidth * prop.widthFrac * this.scale;
    const h = w * (img.height / img.width);
    const angle = Math.sin(this.time * prop.bobSpeed * 0.72 + prop.phase * 1.3) * prop.tiltAmp + prop.spinImpulse * 0.14;
    return { x: center.x, y: center.y, w, h, angle, bobV, prop, img };
  }

  isPointOnFloatingProp(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    for (const key of ['book', 'chair']) {
      const box = this._getFloatingPropBox(key);
      if (!box) continue;
      if (
        px >= box.x - box.w * 0.46 &&
        px <= box.x + box.w * 0.46 &&
        py >= box.y - box.h * 0.46 &&
        py <= box.y + box.h * 0.46
      ) {
        return key;
      }
    }
    return null;
  }

  pokeFloatingProp(clientX, clientY) {
    const key = this.isPointOnFloatingProp(clientX, clientY);
    if (!key) return null;
    const prop = this.floatingProps[key];
    prop.impulse = Math.min(1.4, prop.impulse + 0.95);
    prop.spinImpulse = (Math.random() < 0.5 ? -1 : 1) * 0.9;

    const box = this._getFloatingPropBox(key);
    if (box) {
      const { u, v } = this.canvasToImage(box.x, box.y);
      for (let i = 0; i < 14; i++) {
        const ang = (Math.PI * 2 * i) / 14 + (Math.random() - 0.5) * 0.4;
        const speed = 0.032 + Math.random() * 0.048;
        this.sparks.push({
          u: u + Math.cos(ang) * 0.015,
          v: v + Math.sin(ang) * 0.015,
          vu: Math.cos(ang) * speed,
          vv: Math.sin(ang) * speed - 0.035,
          size: 1.4 + Math.random() * 1.9,
          life: 0,
          maxLife: 0.75 + Math.random() * 0.65,
          hue: 32 + Math.random() * 24,
          drag: 0.95,
          buoyancy: 0.03,
          prevU: u,
          prevV: v,
          wobblePhase: Math.random() * Math.PI * 2,
        });
      }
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

  tossSparks(clientX, clientY, force = false) {
    const rect = this.canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const inBox = this.isPointInFirebox(clientX, clientY, 0.03);
    if (!inBox && !force) return false;

    const fb = this.metrics.firebox;
    let { u, v } = this.canvasToImage(px, py);
    u = clamp(u, fb.x + 0.015, fb.x + fb.w - 0.015);
    v = clamp(v, fb.y + 0.02, fb.y + fb.h - 0.01);

    const normX = (u - fb.x) / fb.w;
    const normY = (v - fb.y) / fb.h;
    this.fireSim.injectStokeBurst(normX, normY, 1.05);

    this._spawnSparkBurst(u, v, 36 + Math.floor(Math.random() * 18));
    this.stokeBoost = Math.min(1, this.stokeBoost + 0.58);
    return true;
  }

  stokeCenter() {
    const fb = this.metrics.firebox;
    this.fireSim.injectStokeBurst(0.5 + (Math.random() - 0.5) * 0.16, 0.72, 1.15);
    this._spawnSparkBurst(fb.cx + (Math.random() - 0.5) * 0.04, fb.bottomY - 0.045, 42);
    this.stokeBoost = Math.min(1, this.stokeBoost + 0.65);
  }

  _spawnSparkBurst(originU, originV, count) {
    for (let i = 0; i < count; i++) {
      const spread = (Math.random() - 0.5) * 1.15;
      const isHero = i < 9;
      this.sparks.push({
        u: originU + (Math.random() - 0.5) * 0.024,
        v: originV + (Math.random() - 0.5) * 0.016,
        vu: spread * (isHero ? 0.14 : 0.095) + this.state.draftLean * 0.025,
        vv: -(isHero ? 0.14 + Math.random() * 0.18 : 0.07 + Math.random() * 0.14),
        size: isHero ? 2.0 + Math.random() * 1.8 : 0.9 + Math.random() * 1.5,
        life: 0,
        maxLife: isHero ? 1.1 + Math.random() * 1.25 : 0.55 + Math.random() * 0.95,
        hue: 22 + Math.random() * 32,
        drag: 0.94 + Math.random() * 0.04,
        buoyancy: 0.06 + Math.random() * 0.09,
        prevU: originU,
        prevV: originV,
        wobblePhase: Math.random() * Math.PI * 2,
      });
    }
    if (this.sparks.length > 360) {
      this.sparks.splice(0, this.sparks.length - 360);
    }
  }

  step(dt) {
    const clampedDt = Math.min(dt, 0.05);
    this.time += clampedDt;

    // Smooth preset morphing (~1.6s transition)
    const blend = 1 - Math.exp(-clampedDt * 2.1);
    lerpPresetState(this.state, this.targetPreset, blend);

    // Decay interactive stoke boost gracefully
    this.stokeBoost *= Math.exp(-clampedDt * 0.85);
    if (this.stokeBoost < 0.004) this.stokeBoost = 0;

    // Advance real-time advected fluid fire simulation
    this.fireSim.step(clampedDt, this.state, this.stokeBoost);

    // Decay gentle levitation bounce on floating book & chair
    for (const key of ['book', 'chair']) {
      const p = this.floatingProps[key];
      p.impulse *= Math.exp(-clampedDt * 2.6);
      p.spinImpulse *= Math.exp(-clampedDt * 2.9);
      if (p.impulse < 0.002) p.impulse = 0;
      if (Math.abs(p.spinImpulse) < 0.002) p.spinImpulse = 0;
    }

    // Drift suspended firebox micro-sparks
    const heat = this.state.fireIntensity + this.stokeBoost * 0.45;
    for (let i = 0; i < this.fireboxMotes.length; i++) {
      const m = this.fireboxMotes[i];
      m.ry -= m.speed * (0.72 + heat * 0.35) * clampedDt;
      m.rx += Math.sin(this.time * 2.4 + m.phase) * m.drift * clampedDt;
      if (m.ry < 0.06) {
        m.ry = 0.88 + Math.random() * 0.10;
        m.rx = (Math.random() - 0.5) * 0.84;
      }
      if (m.rx < -0.52) m.rx = 0.50;
      if (m.rx > 0.52) m.rx = -0.50;
    }

    this._updateSnow(clampedDt);
    this._updateAmbientFireSparks(clampedDt);
    this._updateSparks(clampedDt);
    this._updateRoomEmbers(clampedDt);
  }

  _updateSnow(dt) {
    const s = this.state;
    const vxBase = Math.sin(s.windAngle) * s.snowSpeed * 0.16;
    const vyBase = Math.cos(s.windAngle) * s.snowSpeed * 0.12 + 0.025;
    const active = Math.round(s.snowCount);

    for (let i = 0; i < this.snowflakes.length; i++) {
      const f = this.snowflakes[i];
      if (i > active) continue;
      const sway = Math.sin(this.time * 1.4 + f.driftPhase) * f.driftAmp * (1 - s.snowStreak * 0.65);
      f.u += (vxBase * f.speedMul + sway) * dt;
      f.v += vyBase * f.speedMul * dt;

      if (f.v > 0.84) {
        f.v = 0.02;
        f.u = 0.14 + Math.random() * 0.72;
      }
      if (f.u > 0.89) f.u = 0.13;
      if (f.u < 0.11) f.u = 0.87;
    }
  }

  _updateAmbientFireSparks(dt) {
    const s = this.state;
    const heat = s.fireIntensity + this.stokeBoost * 0.52;
    // Continuous fine firebox sparks rising from hot embers
    const sparkProb = (s.fireboxSparkRate + this.stokeBoost * 24) * dt;
    const spawns = Math.floor(sparkProb) + (Math.random() < sparkProb % 1 ? 1 : 0);
    const fb = this.metrics.firebox;
    for (let i = 0; i < spawns; i++) {
      if (this.sparks.length > 340) break;
      const su = fb.cx + (Math.random() - 0.5) * fb.w * 0.56;
      const sv = fb.bottomY - 0.028 - Math.random() * 0.04;
      this.sparks.push({
        u: su,
        v: sv,
        vu: (Math.random() - 0.5) * 0.026 + s.draftLean * 0.02,
        vv: -(0.048 + Math.random() * 0.082) * (0.85 + heat * 0.25),
        size: 0.85 + Math.random() * 1.25,
        life: 0,
        maxLife: 0.65 + Math.random() * 1.15,
        hue: 26 + Math.random() * 28,
        drag: 0.985,
        buoyancy: 0.022,
        prevU: su,
        prevV: sv,
        wobblePhase: Math.random() * Math.PI * 2,
      });
    }
  }

  _updateSparks(dt) {
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i];
      sp.life += dt / sp.maxLife;
      if (sp.life >= 1) {
        this.sparks.splice(i, 1);
        continue;
      }
      sp.prevU = sp.u;
      sp.prevV = sp.v;
      const swirl = Math.sin(this.time * 7.5 + sp.wobblePhase + sp.life * 8) * 0.055;
      sp.vu = sp.vu * Math.pow(sp.drag, dt * 60) + (swirl + this.state.draftLean * 0.04) * dt;
      sp.vv = sp.vv * Math.pow(0.97, dt * 60) - sp.buoyancy * dt + 0.03 * dt;
      sp.u += sp.vu * dt;
      sp.v += sp.vv * dt;
    }
  }

  _updateRoomEmbers(dt) {
    const activeCount = Math.min(this.roomEmbers.length, Math.round(this.roomEmbers.length * (this.state.roomEmberDensity / 1.35)));
    for (let i = 0; i < this.roomEmbers.length; i++) {
      const e = this.roomEmbers[i];
      e.life += dt / e.maxLife;
      if (e.life >= 1 || e.v < -0.05 || e.u < 0.04 || e.u > 0.96) {
        if (i < activeCount) {
          this.roomEmbers[i] = this._createRoomEmber(false);
        }
        continue;
      }
      const sway = Math.sin(this.time * 1.15 + e.phase) * 0.018;
      e.u += (e.vu + sway + this.state.draftLean * 0.01) * dt;
      e.v += e.vv * dt;
    }
  }

  render() {
    const ctx = this.ctx;
    ctx.fillStyle = '#050403';
    ctx.fillRect(0, 0, this.vw, this.vh);

    if (!this.assetsReady) return;

    // Pass 1: Deep nocturnal Arctic mountain backdrop, misty horizon, stars & aurora curtains
    this._renderExteriorScene(ctx);

    // Pass 2: Depth-of-field snowfall, frost & warm interior glass reflection
    this._renderSnowAndFrost(ctx);

    // Pass 3 & 4: Soot-dark firebox, glowing coal bed, real-time fluid fire & charred crossed logs
    this._renderFireboxAndLogs(ctx);

    // Pass 5: Transparent cutout dark-lit chalet scene overlay (windows remain crystal-clear)
    ctx.drawImage(
      this.shaded.darkChalet || this.images.scene,
      this.offsetX,
      this.offsetY,
      this.metrics.imageWidth * this.scale,
      this.metrics.imageHeight * this.scale
    );

    // Pass 6: Grounded architectural cast shadows on floor & under furniture
    this._renderDarkChaletLighting(ctx);

    // Pass 7: Directionally shadowed floating book & chair, live flickering firelight bounce, embers & sparks
    this._renderFloatingProps(ctx);
    this._renderAtmosphereAndGlow(ctx);
    this._renderRoomEmbers(ctx);
    this._renderSparks(ctx);
  }

  _renderExteriorScene(ctx) {
    const win = this.metrics.windows;
    const tl = this.imageToCanvas(win.x - 0.02, win.y - 0.03);
    const br = this.imageToCanvas(win.x + win.w + 0.02, win.y + win.h + 0.04);
    const x = tl.x;
    const y = tl.y;
    const w = br.x - tl.x;
    const h = br.y - tl.y;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();

    // Deep midnight winter sky base
    ctx.fillStyle = '#050b18';
    ctx.fillRect(x, y, w, h);

    // Real 35mm mountain landscape positioned lower & wider for authentic A-frame window horizon alignment
    if (this.images.alpineBackdrop) {
      const bgW = this.metrics.imageWidth * this.scale * 1.05;
      const bgH = this.metrics.imageHeight * this.scale * 1.05;
      const bgX = this.offsetX - (bgW - this.metrics.imageWidth * this.scale) * 0.5;
      const bgY = this.offsetY + this.metrics.imageHeight * this.scale * 0.038;
      ctx.drawImage(this.images.alpineBackdrop, bgX, bgY, bgW, bgH);
    }

    // Balanced moonlit Arctic midnight grading: moody dark blue-silver ridges, never bright daytime white or crushed black
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    const nightGrade = ctx.createLinearGradient(0, y, 0, br.y);
    nightGrade.addColorStop(0.0, 'rgba(92, 128, 178, 0.90)');
    nightGrade.addColorStop(0.46, 'rgba(84, 118, 166, 0.92)');
    nightGrade.addColorStop(0.76, 'rgba(64, 92, 134, 0.94)');
    nightGrade.addColorStop(1.0, 'rgba(34, 52, 78, 0.96)');
    ctx.fillStyle = nightGrade;
    ctx.fillRect(x, y, w, h);
    ctx.restore();

    // Subtle cold alpine mist receding into valley depth + blizzard whiteout haze
    const [r1, g1, b1] = this.state.skyTop.map(Math.round);
    const [r2, g2, b2] = this.state.skyBottom.map(Math.round);
    const mistGrad = ctx.createLinearGradient(0, y + h * 0.35, 0, br.y);
    mistGrad.addColorStop(0, `rgba(${r1},${g1},${b1},0.16)`);
    mistGrad.addColorStop(0.55, `rgba(${r2},${g2},${b2},${(0.18 + this.state.frostIntensity * 0.34).toFixed(3)})`);
    mistGrad.addColorStop(1, `rgba(8, 15, 26, ${(0.34 + this.state.frostIntensity * 0.14).toFixed(3)})`);
    ctx.fillStyle = mistGrad;
    ctx.fillRect(x, y + h * 0.35, w, h * 0.65);

    // Subtle twinkling pinpoint stars in the dark upper Arctic sky
    const starVis = clamp(1.0 - this.state.frostIntensity * 0.9, 0.08, 0.9);
    for (let i = 0; i < this.stars.length; i++) {
      const st = this.stars[i];
      const p = this.imageToCanvas(st.u, st.v);
      const twinkle = 0.45 + 0.55 * Math.sin(this.time * st.speed + st.phase);
      ctx.fillStyle = `rgba(225, 240, 255, ${(st.alpha * twinkle * starVis).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, st.r * this.scale * 0.72, 0, Math.PI * 2);
      ctx.fill();
    }

    // Animated volumetric Northern Lights curtains blooming across the dark upper sky
    this._renderAurora(ctx, x, y, w, h * 0.85);

    // Subtle emerald/teal aurora glow gently grazing the distant snowy ridges
    if (this.state.auroraIntensity > 0.15) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const bounceGrad = ctx.createLinearGradient(0, y + h * 0.46, 0, br.y);
      bounceGrad.addColorStop(0, 'rgba(34, 186, 152, 0)');
      bounceGrad.addColorStop(0.45, `rgba(42, 206, 168, ${(this.state.auroraIntensity * 0.12).toFixed(3)})`);
      bounceGrad.addColorStop(1, 'rgba(14, 72, 82, 0)');
      ctx.fillStyle = bounceGrad;
      ctx.fillRect(x, y + h * 0.46, w, h * 0.54);
      ctx.restore();
    }

    ctx.restore();
  }

  _renderAurora(ctx, x, y, w, h) {
    const intensity = this.state.auroraIntensity;
    if (intensity <= 0.02) return;

    const ac = this.auroraCanvas;
    const actx = this.auroraCtx;
    const aw = ac.width;
    const ah = ac.height;
    actx.clearRect(0, 0, aw, ah);
    actx.globalCompositeOperation = 'lighter';

    const speed = this.state.auroraSpeed;
    const hueShift = this.state.auroraHueShift;
    const ribbons = [
      { baseV: 0.25, amp: 0.072, freq: 5.8, speedMul: 0.72, height: 0.36, phase: 0.4, colorTop: [72, 224, 178], colorBot: [22, 198, 140] },
      { baseV: 0.35, amp: 0.058, freq: 4.5, speedMul: 0.56, height: 0.31, phase: 2.1, colorTop: [62, 168, 226], colorBot: [40, 212, 166] },
      { baseV: 0.19, amp: 0.052, freq: 7.0, speedMul: 0.94, height: 0.25, phase: 4.3, colorTop: [142, 86, 204], colorBot: [48, 206, 180] },
    ];

    for (let r = 0; r < ribbons.length; r++) {
      const rb = ribbons[r];
      const ribbonAlpha = (r === 2 ? 0.20 * hueShift + 0.07 : 0.32) * intensity * this.state.auroraCurtains;
      if (ribbonAlpha <= 0.008) continue;

      const [br, bg, bb] = rb.colorBot;
      const [tr, tg, tb] = rb.colorTop;

      for (let ix = 0; ix < aw; ix += 2) {
        const t = (ix + 1) / aw;
        const wave =
          Math.sin(t * rb.freq + this.time * 0.42 * speed * rb.speedMul + rb.phase) * rb.amp +
          Math.sin(t * rb.freq * 1.85 - this.time * 0.28 * speed + rb.phase * 1.7) * (rb.amp * 0.32);

        const shimmer = 0.52 + 0.48 * Math.sin(t * 11 + this.time * 0.92 * speed + rb.phase);
        const edgeFade = Math.sin(t * Math.PI);
        const alpha = ribbonAlpha * (0.45 + 0.55 * shimmer) * Math.pow(Math.max(0, edgeFade), 0.72);
        if (alpha < 0.008) continue;

        const botY = (rb.baseV + 0.21 + wave) * ah;
        const curH = ah * rb.height * (0.80 + 0.38 * shimmer);
        const topY = botY - curH;

        const grad = actx.createLinearGradient(0, botY, 0, topY);
        grad.addColorStop(0, `rgba(${br},${bg},${bb},0)`);
        grad.addColorStop(0.22, `rgba(${br},${bg},${bb},${(alpha * 0.94).toFixed(4)})`);
        grad.addColorStop(0.58, `rgba(${tr},${tg},${tb},${(alpha * 0.52).toFixed(4)})`);
        grad.addColorStop(1, `rgba(${tr},${tg},${tb},0)`);

        actx.fillStyle = grad;
        actx.fillRect(ix, topY, 2, curH);
      }
    }

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(ac, x, y, w, h);
    ctx.restore();
  }

  _renderSnowAndFrost(ctx) {
    const win = this.metrics.windows;
    const tl = this.imageToCanvas(win.x - 0.01, win.y - 0.01);
    const br = this.imageToCanvas(win.x + win.w + 0.01, win.y + win.h + 0.01);
    const w = br.x - tl.x;
    const h = br.y - tl.y;

    ctx.save();
    ctx.beginPath();
    ctx.rect(tl.x, tl.y, w, h);
    ctx.clip();

    const active = Math.round(this.state.snowCount);
    const streak = this.state.snowStreak;
    const dxNorm = Math.sin(this.state.windAngle);
    const dyNorm = Math.cos(this.state.windAngle);

    for (let i = 0; i < active && i < this.snowflakes.length; i++) {
      const f = this.snowflakes[i];
      const p = this.imageToCanvas(f.u, f.v);
      const sz = f.size * this.scale;

      if (streak > 0.25) {
        const len = sz * (3.2 + streak * 6.0) * f.speedMul;
        ctx.strokeStyle = `rgba(218, 232, 248, ${(f.alpha * (0.42 + streak * 0.42)).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.65, sz * 0.44);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - dxNorm * len, p.y - dyNorm * len);
        ctx.stroke();
      } else if (f.depth > 0.72) {
        const r = sz * 1.3;
        const g = ctx.createRadialGradient(p.x, p.y, r * 0.12, p.x, p.y, r);
        g.addColorStop(0, `rgba(230, 242, 255, ${(f.alpha * 0.68).toFixed(3)})`);
        g.addColorStop(0.55, `rgba(205, 224, 248, ${(f.alpha * 0.25).toFixed(3)})`);
        g.addColorStop(1, 'rgba(190, 215, 245, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(225, 238, 252, ${(f.alpha * 0.72).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, sz * 0.60, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Frost mist clinging near window perimeter during Blizzard Night
    if (this.state.frostIntensity > 0.03) {
      const fGrad = ctx.createRadialGradient(
        tl.x + w * 0.5,
        tl.y + h * 0.46,
        Math.min(w, h) * 0.20,
        tl.x + w * 0.5,
        tl.y + h * 0.5,
        Math.max(w, h) * 0.65
      );
      fGrad.addColorStop(0, 'rgba(195, 218, 242, 0)');
      fGrad.addColorStop(1, `rgba(182, 210, 238, ${(this.state.frostIntensity * 0.34).toFixed(3)})`);
      ctx.fillStyle = fGrad;
      ctx.fillRect(tl.x, tl.y, w, h);
    }

    // Subtle window-frame edge shadow so exterior peaks sit convincingly recessed outside the glass
    const winVig = ctx.createRadialGradient(
      tl.x + w * 0.5,
      tl.y + h * 0.46,
      Math.min(w, h) * 0.30,
      tl.x + w * 0.5,
      tl.y + h * 0.50,
      Math.max(w, h) * 0.68
    );
    winVig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    winVig.addColorStop(1, 'rgba(2, 5, 10, 0.44)');
    ctx.fillStyle = winVig;
    ctx.fillRect(tl.x, tl.y, w, h);

    // Subtle warm firelight reflection caught on the cold night glass right above the Malm hearth
    const fbCenter = this.imageToCanvas(this.metrics.firebox.cx, this.metrics.firebox.y - 0.08);
    const fireBounce = clamp(this.fireSim.energy * this.state.hearthGlowIntensity, 0.3, 1.4);
    const refl = ctx.createRadialGradient(
      fbCenter.x,
      fbCenter.y,
      w * 0.02,
      fbCenter.x,
      fbCenter.y,
      w * 0.34
    );
    refl.addColorStop(0, `rgba(255, 134, 48, ${(0.065 * fireBounce).toFixed(3)})`);
    refl.addColorStop(0.55, `rgba(220, 88, 22, ${(0.024 * fireBounce).toFixed(3)})`);
    refl.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = refl;
    ctx.fillRect(tl.x, tl.y, w, h);

    ctx.restore();
  }

  _traceFireboxArch(ctx, fb) {
    const cx = fb.x + fb.w * 0.5;
    const rx = fb.w * 0.525;
    const topY = fb.y - fb.h * 0.02;
    const midY = fb.y + fb.h * 0.72;
    const botY = fb.y + fb.h * 1.03;
    ctx.beginPath();
    ctx.moveTo(cx - rx, midY);
    ctx.bezierCurveTo(cx - rx * 0.88, topY + fb.h * 0.08, cx - rx * 0.42, topY, cx, topY);
    ctx.bezierCurveTo(cx + rx * 0.42, topY, cx + rx * 0.88, topY + fb.h * 0.08, cx + rx, midY);
    ctx.quadraticCurveTo(cx + rx * 0.96, botY, cx, botY);
    ctx.quadraticCurveTo(cx - rx * 0.96, botY, cx - rx, midY);
    ctx.closePath();
  }

  _drawLogSprite(ctx, img, fb, cxFrac, bottomFrac, widthFrac, angleDeg, glowFrac = 0.28) {
    if (!img) return;
    const w = fb.w * widthFrac;
    const h = w * (img.height / img.width);
    const x = fb.x + fb.w * cxFrac;
    const y = fb.y + fb.h * bottomFrac;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((angleDeg * Math.PI) / 180);
    ctx.drawImage(img, -w * 0.5, -h, w, h);

    // Pulsing incandescent crimson-amber ember edge along the burning underside
    ctx.globalCompositeOperation = 'lighter';
    const glowPulse = (0.78 + 0.22 * Math.sin(this.time * 7.4 + cxFrac * 14)) * clamp(this.fireSim.energy, 0.5, 1.4);
    const hotGrad = ctx.createRadialGradient(w * 0.02, -h * 0.28, w * 0.02, 0, -h * 0.28, w * 0.42);
    hotGrad.addColorStop(0, `rgba(255, 146, 36, ${(glowFrac * glowPulse * this.state.emberBedGlow).toFixed(3)})`);
    hotGrad.addColorStop(0.55, `rgba(210, 52, 6, ${(glowFrac * 0.58 * glowPulse * this.state.emberBedGlow).toFixed(3)})`);
    hotGrad.addColorStop(1, 'rgba(130, 14, 0, 0)');
    ctx.fillStyle = hotGrad;
    ctx.fillRect(-w * 0.5, -h, w, h);
    ctx.restore();
  }

  _renderFireboxAndLogs(ctx) {
    const fb = this.getFireboxRect();
    const cx = fb.x + fb.w * 0.5;
    const energy = clamp(this.fireSim.energy, 0.45, 1.45);
    const intensity = this.state.fireIntensity + this.stokeBoost * 0.45;
    const bed = this.state.emberBedGlow * (0.86 + 0.14 * energy);

    ctx.save();
    this._traceFireboxArch(ctx, fb);
    ctx.clip();

    // Pitch-dark cast-iron interior with warm flickering red-orange bounce on the concave steel wall
    const backGrad = ctx.createRadialGradient(
      cx - fb.w * 0.02,
      fb.y + fb.h * 0.66,
      fb.w * 0.02,
      cx,
      fb.y + fb.h * 0.56,
      fb.w * 0.64
    );
    backGrad.addColorStop(0, `rgba(148, 38, 6, ${clamp(0.58 * bed, 0.18, 0.80)})`);
    backGrad.addColorStop(0.42, `rgba(52, 11, 2, ${clamp(0.58 * bed, 0.18, 0.78)})`);
    backGrad.addColorStop(0.76, '#0a0402');
    backGrad.addColorStop(1, '#040201');
    ctx.fillStyle = backGrad;
    ctx.fillRect(fb.x - fb.w * 0.1, fb.y - fb.h * 0.1, fb.w * 1.2, fb.h * 1.2);

    // Intense incandescent ember bed glowing on the Malm hearth bowl floor
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const poolGrad = ctx.createRadialGradient(
      cx,
      fb.y + fb.h * 0.93,
      fb.w * 0.02,
      cx,
      fb.y + fb.h * 0.93,
      fb.w * 0.38
    );
    poolGrad.addColorStop(0, `rgba(255, 186, 68, ${clamp(0.76 * bed, 0.25, 0.95)})`);
    poolGrad.addColorStop(0.35, `rgba(232, 72, 10, ${clamp(0.54 * bed, 0.18, 0.80)})`);
    poolGrad.addColorStop(0.74, `rgba(148, 22, 2, ${clamp(0.24 * bed, 0.08, 0.42)})`);
    poolGrad.addColorStop(1, 'rgba(80, 8, 0, 0)');
    ctx.fillStyle = poolGrad;
    ctx.beginPath();
    ctx.ellipse(cx, fb.y + fb.h * 0.93, fb.w * 0.42, fb.h * 0.14, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Pass A: Real-time advected fluid fire rising behind & through the logs
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalCompositeOperation = 'screen';
    ctx.drawImage(
      this.fireSim.backCanvas,
      fb.x - fb.w * 0.04,
      fb.y - fb.h * 0.08,
      fb.w * 1.08,
      fb.h * 1.10
    );
    ctx.restore();

    // Recessed charred dark oak log
    this._drawLogSprite(ctx, this.shaded.logBack || this.images.logBack, fb, 0.55, 0.92, 0.44, -8, 0.28);

    // Sculptural open crossed charred birch & cedar logs seated above the glowing coal bed
    this._drawLogSprite(ctx, this.shaded.logLeft || this.images.logLeft, fb, 0.44, 0.97, 0.46, -19, 0.34);
    this._drawLogSprite(ctx, this.shaded.logRight || this.images.logRight, fb, 0.48, 0.80, 0.36, -30, 0.36);

    // Pass B: Secondary fluid fire licking & curling cleanly IN FRONT of the crossed logs
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.95;
    ctx.drawImage(
      this.fireSim.frontCanvas,
      fb.x - fb.w * 0.02,
      fb.y - fb.h * 0.05,
      fb.w * 1.04,
      fb.h * 1.08
    );
    ctx.restore();

    // Crisp suspended pinpoint sparks & embers swirling inside the dark firebox arch
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this.fireboxMotes.length; i++) {
      const m = this.fireboxMotes[i];
      const mx = cx + m.rx * fb.w * 0.84;
      const my = fb.y + m.ry * fb.h;
      const twinkle = 0.40 + 0.60 * Math.sin(this.time * 7.2 + m.phase);
      const edgeFade = Math.min(1, m.ry * 3.5) * Math.min(1, (1 - m.ry) * 4.5);
      const alpha = twinkle * edgeFade * clamp(0.55 + intensity * 0.28, 0.28, 0.92);
      if (alpha < 0.06) continue;

      const r = m.size * this.scale * 0.72;
      const g = ctx.createRadialGradient(mx, my, 0, mx, my, r * 1.8);
      g.addColorStop(0, `hsla(${m.hue + 18}, 100%, 90%, ${alpha.toFixed(3)})`);
      g.addColorStop(0.48, `hsla(${m.hue}, 100%, 58%, ${(alpha * 0.55).toFixed(3)})`);
      g.addColorStop(1, `hsla(${m.hue - 10}, 95%, 40%, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(mx, my, r * 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.restore();
  }

  _renderDarkChaletLighting(ctx) {
    // Grounded architectural cast shadows on floor & under furniture (never darkening transparent window glass)
    ctx.save();
    const drawShadowEllipse = (u, v, rxFrac, ryFrac, alpha) => {
      const p = this.imageToCanvas(u, v);
      const rx = this.metrics.imageWidth * rxFrac * this.scale;
      const ry = this.metrics.imageHeight * ryFrac * this.scale;
      const g = ctx.createRadialGradient(p.x, p.y, rx * 0.08, p.x, p.y, rx);
      g.addColorStop(0, `rgba(3, 2, 1, ${alpha})`);
      g.addColorStop(0.65, `rgba(5, 2, 1, ${(alpha * 0.48).toFixed(3)})`);
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    };

    // Grounded contact shadows under hearth slate, sheepskin chair, log basket, and side credenzas
    drawShadowEllipse(0.50, 0.945, 0.155, 0.045, 0.62);
    drawShadowEllipse(0.20, 0.910, 0.120, 0.048, 0.58);
    drawShadowEllipse(0.795, 0.878, 0.072, 0.035, 0.62);
    drawShadowEllipse(0.06, 0.900, 0.115, 0.068, 0.66);
    drawShadowEllipse(0.94, 0.900, 0.115, 0.068, 0.66);
    ctx.restore();
  }

  _renderFloatingProps(ctx) {
    const energy = clamp(this.fireSim.energy, 0.55, 1.45);
    const flicker = (0.86 + 0.14 * energy) + this.stokeBoost * 0.22;

    // 1. Dark-graded floating wool plaid armchair on the right with rich 2-layer floor shadow
    const chair = this._getFloatingPropBox('chair');
    if (chair) {
      const floatHeight = clamp((0.011 - chair.bobV) / 0.030, 0, 1);
      const shadowPos = this.imageToCanvas(chair.prop.u + 0.014, 0.872);
      const shadowRx = chair.w * (0.48 - floatHeight * 0.06);
      const shadowRy = chair.w * (0.088 - floatHeight * 0.012);
      const shadowAlpha = 0.76 - floatHeight * 0.14;

      ctx.save();
      const sGrad = ctx.createRadialGradient(shadowPos.x, shadowPos.y, shadowRx * 0.08, shadowPos.x, shadowPos.y, shadowRx);
      sGrad.addColorStop(0, `rgba(2, 1, 1, ${shadowAlpha.toFixed(3)})`);
      sGrad.addColorStop(0.55, `rgba(5, 2, 1, ${(shadowAlpha * 0.54).toFixed(3)})`);
      sGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = sGrad;
      ctx.beginPath();
      ctx.ellipse(shadowPos.x, shadowPos.y, shadowRx, shadowRy, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const chairSprite = this.shaded.floatingChair || chair.img;
      ctx.save();
      ctx.translate(chair.x, chair.y);
      ctx.rotate(chair.angle);
      ctx.drawImage(chairSprite, -chair.w * 0.5, -chair.h * 0.5, chair.w, chair.h);
      ctx.restore();
    }

    // 2. Dark-graded floating antique open book on the left with ambient shadow & subtle dust motes
    const book = this._getFloatingPropBox('book');
    if (book) {
      ctx.save();
      const bShad = ctx.createRadialGradient(book.x - book.w * 0.14, book.y + book.h * 0.48, book.w * 0.05, book.x - book.w * 0.14, book.y + book.h * 0.48, book.w * 0.52);
      bShad.addColorStop(0, 'rgba(2, 1, 1, 0.48)');
      bShad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = bShad;
      ctx.beginPath();
      ctx.ellipse(book.x - book.w * 0.14, book.y + book.h * 0.48, book.w * 0.52, book.h * 0.22, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const bookSprite = this.shaded.floatingBook || book.img;
      ctx.save();
      ctx.translate(book.x, book.y);
      ctx.rotate(book.angle);
      ctx.drawImage(bookSprite, -book.w * 0.5, -book.h * 0.5, book.w, book.h);
      ctx.restore();

      // Ultra-subtle firelit dust motes drifting softly off the open pages
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 4; i++) {
        const cycle = (this.time * 0.24 + i * 0.27) % 1;
        const mx = book.x + Math.sin(this.time * 1.2 + i * 2.3) * book.w * 0.28;
        const my = book.y + book.h * 0.10 - cycle * book.h * 0.95;
        const alpha = Math.sin(cycle * Math.PI) * 0.34 * flicker;
        const r = (0.85 + (i % 2) * 0.45) * this.scale;
        ctx.fillStyle = `rgba(255, 210, 132, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(mx, my, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  _renderAtmosphereAndGlow(ctx) {
    const fb = this.getFireboxRect();
    const cx = fb.x + fb.w * 0.5;
    const cy = fb.y + fb.h * 0.62;
    const energy = clamp(this.fireSim.energy, 0.55, 1.42);
    const glowStrength = this.state.hearthGlowIntensity * (0.82 + 0.18 * energy + this.stokeBoost * 0.24);

    // Real-time fire-synced warm amber firelight radiating onto the burnt-orange Malm hood, slate & rug
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const bigRadius = Math.max(this.vw, this.vh) * 0.42;
    const hearthGrad = ctx.createRadialGradient(cx, cy, fb.w * 0.06, cx, cy, bigRadius);
    hearthGrad.addColorStop(0, `rgba(255, 140, 44, ${(0.34 * glowStrength).toFixed(3)})`);
    hearthGrad.addColorStop(0.28, `rgba(222, 82, 18, ${(0.17 * glowStrength).toFixed(3)})`);
    hearthGrad.addColorStop(0.60, `rgba(148, 40, 8, ${(0.055 * glowStrength).toFixed(3)})`);
    hearthGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = hearthGrad;
    ctx.fillRect(0, 0, this.vw, this.vh);

    // Subtle cool northern-lights / blizzard ambient rim washing over the upper cabin
    const win = this.metrics.windows;
    const winTop = this.imageToCanvas(win.cx, win.y + 0.24);
    const [tr, tg, tb] = this.state.windowTintColor.map(Math.round);
    const winAlpha = this.state.windowTintAlpha * 0.72 * (0.85 + 0.15 * Math.sin(this.time * 0.9));
    if (winAlpha > 0.01) {
      const winGrad = ctx.createRadialGradient(
        winTop.x,
        winTop.y,
        this.vw * 0.05,
        winTop.x,
        winTop.y,
        Math.max(this.vw, this.vh) * 0.48
      );
      winGrad.addColorStop(0, `rgba(${tr},${tg},${tb},${winAlpha.toFixed(3)})`);
      winGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = winGrad;
      ctx.fillRect(0, 0, this.vw, this.vh);
    }
    ctx.restore();

    // Deep dramatic cinema vignette wrapping the dark chalet edges
    const vig = ctx.createRadialGradient(
      this.vw * 0.5,
      this.vh * 0.58,
      Math.min(this.vw, this.vh) * 0.28,
      this.vw * 0.5,
      this.vh * 0.52,
      Math.max(this.vw, this.vh) * 0.76
    );
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(0.65, 'rgba(4, 2, 1, 0.24)');
    vig.addColorStop(1, 'rgba(2, 1, 1, 0.68)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, this.vw, this.vh);
  }

  _renderRoomEmbers(ctx) {
    const density = this.state.roomEmberDensity;
    const activeCount = Math.min(this.roomEmbers.length, Math.round(this.roomEmbers.length * (density / 1.35)));
    if (activeCount <= 0) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < activeCount; i++) {
      const e = this.roomEmbers[i];
      const p = this.imageToCanvas(e.u, e.v);
      const fadeIn = Math.min(1, e.life * 6);
      const fadeOut = Math.min(1, (1 - e.life) * 2.5);
      const twinkle = 0.6 + 0.4 * Math.sin(this.time * 5.2 + e.phase);
      const alpha = fadeIn * fadeOut * twinkle * clamp(0.45 + density * 0.35, 0, 0.92);
      if (alpha < 0.02) continue;

      const r = e.size * this.scale * 1.45;
      const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 2.8);
      grad.addColorStop(0, `hsla(${e.hue + 14}, 100%, 86%, ${alpha.toFixed(3)})`);
      grad.addColorStop(0.35, `hsla(${e.hue}, 96%, 58%, ${(alpha * 0.65).toFixed(3)})`);
      grad.addColorStop(1, `hsla(${e.hue - 10}, 90%, 40%, 0)`);

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  _renderSparks(ctx) {
    if (this.sparks.length === 0) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    for (let i = 0; i < this.sparks.length; i++) {
      const sp = this.sparks[i];
      const p = this.imageToCanvas(sp.u, sp.v);
      const prev = this.imageToCanvas(sp.prevU, sp.prevV);
      const alpha = Math.pow(1 - sp.life, 1.35);
      const sz = sp.size * this.scale * (0.65 + (1 - sp.life) * 0.5);

      // Glowing streak tail
      ctx.strokeStyle = `hsla(${sp.hue}, 100%, 66%, ${(alpha * 0.78).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.8, sz * 0.85);
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      // White-hot head spark
      ctx.fillStyle = `hsla(${sp.hue + 18}, 100%, 88%, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.9, sz * 0.72), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}
