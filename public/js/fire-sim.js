/**
 * Real-time 2D advected fluid-heat fire simulation on lightweight offscreen
 * buffers. Produces genuinely rising, curling, detaching wood-fire tongues
 * mapped through a photographic blackbody HDR color LUT at 60fps.
 */
export class FireSimulation {
  constructor(width = 128, height = 104) {
    this.w = width;
    this.h = height;
    this.size = width * height;

    // Back (primary blazing hearth) and front (licking log-wrap wisps) heat fields
    this.heatBack = new Float32Array(this.size);
    this.nextBack = new Float32Array(this.size);
    this.heatFront = new Float32Array(this.size);
    this.nextFront = new Float32Array(this.size);

    this.backCanvas = document.createElement('canvas');
    this.backCanvas.width = width;
    this.backCanvas.height = height;
    this.backCtx = this.backCanvas.getContext('2d');
    this.backImg = this.backCtx.createImageData(width, height);

    this.frontCanvas = document.createElement('canvas');
    this.frontCanvas.width = width;
    this.frontCanvas.height = height;
    this.frontCtx = this.frontCanvas.getContext('2d');
    this.frontImg = this.frontCtx.createImageData(width, height);

    this.palette = this._buildBlackbodyPalette();
    this.time = 0;
    this.energy = 0.85;
    this._accum = 0;
    this._bursts = [];

    // Pre-warm the simulation so flames are already blazing cleanly on frame 1
    for (let i = 0; i < 42; i++) {
      this._stepFixed(1 / 48, 0.96, 1.0, 0.75, 0.04, 0);
    }
    this._renderBuffer(this.heatBack, this.backImg, this.backCtx, 1.0);
    this._renderBuffer(this.heatFront, this.frontImg, this.frontCtx, 0.86);
  }

  _buildBlackbodyPalette() {
    // 256-entry RGBA photographic wood-fire blackbody ramp
    const lut = new Uint8ClampedArray(256 * 4);
    const stops = [
      { t: 0.00, r: 0,   g: 0,   b: 0,   a: 0   },
      { t: 0.11, r: 28,  g: 4,   b: 0,   a: 0   },
      { t: 0.22, r: 96,  g: 10,  b: 1,   a: 135 },
      { t: 0.36, r: 172, g: 28,  b: 2,   a: 218 },
      { t: 0.52, r: 228, g: 72,  b: 6,   a: 246 },
      { t: 0.68, r: 255, g: 134, b: 18,  a: 255 },
      { t: 0.82, r: 255, g: 204, b: 68,  a: 255 },
      { t: 0.93, r: 255, g: 240, b: 158, a: 255 },
      { t: 1.00, r: 255, g: 252, b: 226, a: 255 },
    ];

    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let s0 = stops[0];
      let s1 = stops[stops.length - 1];
      for (let j = 0; j < stops.length - 1; j++) {
        if (t >= stops[j].t && t <= stops[j + 1].t) {
          s0 = stops[j];
          s1 = stops[j + 1];
          break;
        }
      }
      const f = s1.t > s0.t ? (t - s0.t) / (s1.t - s0.t) : 0;
      const idx = i * 4;
      lut[idx]     = Math.round(s0.r + (s1.r - s0.r) * f);
      lut[idx + 1] = Math.round(s0.g + (s1.g - s0.g) * f);
      lut[idx + 2] = Math.round(s0.b + (s1.b - s0.b) * f);
      lut[idx + 3] = Math.round(s0.a + (s1.a - s0.a) * f);
    }
    return lut;
  }

  injectStokeBurst(normX = 0.5, normY = 0.72, power = 1.0) {
    this._bursts.push({
      x: Math.max(0.22, Math.min(0.78, normX)),
      y: Math.max(0.45, Math.min(0.92, normY)),
      power,
      life: 0.28,
    });
  }

  step(dt, state, stokeBoost = 0) {
    const fixedDt = 1 / 48;
    this._accum = Math.min(0.08, this._accum + dt);
    let stepped = false;

    while (this._accum >= fixedDt) {
      this._accum -= fixedDt;
      this._stepFixed(
        fixedDt,
        state.fireIntensity,
        state.flameHeight,
        state.flameTurbulence,
        state.draftLean,
        stokeBoost
      );
      stepped = true;
    }

    if (stepped) {
      this._renderBuffer(this.heatBack, this.backImg, this.backCtx, 1.0);
      this._renderBuffer(this.heatFront, this.frontImg, this.frontCtx, 0.88);
    }
  }

  _injectFuel(field, cx, cy, rx, ry, strength) {
    const w = this.w;
    const h = this.h;
    const x0 = Math.max(1, Math.floor(cx - rx));
    const x1 = Math.min(w - 2, Math.ceil(cx + rx));
    const y0 = Math.max(1, Math.floor(cy - ry));
    const y1 = Math.min(h - 2, Math.ceil(cy + ry));
    const invRx = 1 / Math.max(1, rx);
    const invRy = 1 / Math.max(1, ry);

    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) * invRy;
      const dy2 = dy * dy;
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) * invRx;
        const d2 = dx * dx + dy2;
        if (d2 >= 1) continue;
        const falloff = (1 - d2) * (1 - d2);
        const val = strength * falloff;
        if (val > field[row + x]) {
          field[row + x] = val;
        } else {
          field[row + x] = Math.min(1.25, field[row + x] + val * 0.35);
        }
      }
    }
  }

  _stepFixed(dt, intensity, heightScale, turbulence, draftLean, stokeBoost) {
    this.time += dt;
    const t = this.time;
    const w = this.w;
    const h = this.h;
    const heatScale = Math.max(0.45, intensity + stokeBoost * 0.45);

    // 1. Inject flickering fuel emitters along the glowing ember bed and crossed log seams
    const back = this.heatBack;
    const front = this.heatFront;

    // Ember bed base emitters (organic travelling flame waves across the hearth floor)
    for (let i = 0; i < 9; i++) {
      const u = 0.25 + (i / 8) * 0.50;
      const centerWeight = 1 - Math.abs(u - 0.50) * 1.85;
      const flicker =
        0.64 +
        0.26 * Math.sin(t * (4.4 + i * 0.7) + i * 1.9) +
        0.22 * Math.sin(t * (9.8 + i * 1.1) - i * 2.4) +
        (Math.random() - 0.34) * 0.34;
      const str = Math.max(0, (0.72 + centerWeight * 0.52) * flicker * heatScale);
      this._injectFuel(back, u * w, (0.90 - centerWeight * 0.05) * h, 7.5, 4.8, str);
    }

    // Main central ignition nexus where the birch logs cross (strong roaring flame plume)
    const nexusFlicker = 0.84 + 0.22 * Math.sin(t * 7.1) + 0.16 * Math.sin(t * 13.4 + 0.9) + Math.random() * 0.24;
    this._injectFuel(back, 0.48 * w, 0.72 * h, 13.5, 7.2, 1.12 * nexusFlicker * heatScale);
    this._injectFuel(back, 0.55 * w, 0.76 * h, 11.0, 6.0, 0.96 * (0.82 + 0.18 * Math.cos(t * 6.3)) * heatScale);
    this._injectFuel(back, 0.44 * w, 0.61 * h, 9.5, 5.2, 0.92 * (0.78 + 0.24 * Math.sin(t * 8.2 + 1.4)) * heatScale);

    // Front licking wisps igniting along the upper edges and gaps of the crossed logs
    for (let i = 0; i < 7; i++) {
      const u = 0.30 + (i / 6) * 0.38;
      const v = 0.86 - Math.sin((i / 6) * Math.PI) * 0.14;
      const fPulse = 0.64 + 0.30 * Math.sin(t * (5.6 + i * 1.2) + i * 2.1) + (Math.random() - 0.26) * 0.40;
      if (fPulse > 0.26) {
        this._injectFuel(front, u * w, v * h, 7.0, 4.8, fPulse * 1.08 * heatScale);
      }
    }

    // Active interactive click/stoke bursts
    for (let i = this._bursts.length - 1; i >= 0; i--) {
      const b = this._bursts[i];
      b.life -= dt;
      if (b.life <= 0) {
        this._bursts.splice(i, 1);
        continue;
      }
      const p = (b.life / 0.28) * b.power;
      this._injectFuel(back, b.x * w, b.y * h, 14, 9, 1.25 * p);
      this._injectFuel(front, b.x * w, b.y * h, 11, 7, 1.12 * p);
    }

    // 2. Advect & cool both heat fields upward with swirling multi-octave curl turbulence
    const energyBack = this._advectField(back, this.nextBack, heightScale, turbulence, draftLean, stokeBoost, 0.96);
    this._advectField(front, this.nextFront, heightScale * 0.95, turbulence * 1.15, draftLean, stokeBoost, 1.08);

    // Swap buffers
    let tmp = this.heatBack;
    this.heatBack = this.nextBack;
    this.nextBack = tmp;
    tmp = this.heatFront;
    this.heatFront = this.nextFront;
    this.nextFront = tmp;

    // Smoothly expose live fire energy so the room firelight flickers in sync with real flames
    this.energy = this.energy * 0.82 + Math.min(1.5, energyBack * 2.5) * 0.18;
  }

  _advectField(src, dst, heightScale, turbulence, draftLean, stokeBoost, coolMul) {
    const w = this.w;
    const h = this.h;
    const t = this.time;
    const invW = 1 / w;
    const invH = 1 / h;

    const riseBase = (2.38 + stokeBoost * 0.72) * (0.84 + heightScale * 0.32);
    const coolBase = (0.0094 / Math.max(0.55, heightScale * 0.98)) * coolMul;
    const turbAmp = 0.74 + turbulence * 1.04 + stokeBoost * 0.45;
    const leanPx = draftLean * 1.55;

    let energySum = 0;

    for (let y = 1; y < h - 1; y++) {
      const ny = y * invH; // 0 = top of firebox, 1 = floor
      const row = y * w;
      // Gently pull outer edges inward as fire rises into the conical Malm hood throat
      const funnelPull = (1 - ny) * 0.30;
      const topCool = ny < 0.18 ? (0.18 - ny) * 0.22 : 0;

      for (let x = 1; x < w - 1; x++) {
        const nx = x * invW;
        const dxCenter = nx - 0.5;

        // Multi-octave swirling curl velocity creates licking, curling, detaching flame tongues
        const w1 = Math.sin(y * 0.13 - t * 5.8 + x * 0.08 + Math.sin(t * 2.1 + x * 0.06) * 1.4);
        const w2 = Math.cos(y * 0.27 - t * 9.4 - x * 0.17 + Math.sin(y * 0.09 + t * 3.7));
        const vx = (w1 * 0.72 + w2 * 0.38) * turbAmp + leanPx * (1.15 - ny) - dxCenter * funnelPull * 2.2;

        // Faster buoyancy in hot central column, varied by turbulent eddies
        const centerBoost = Math.max(0.45, 1.28 - Math.abs(dxCenter) * 1.9);
        const vy = riseBase * centerBoost * (0.86 + 0.26 * Math.sin(x * 0.18 + t * 6.5 - y * 0.11));

        // Semi-Lagrangian upstream sample (bilinear interpolation for silky fluid motion)
        let sx = x - vx;
        let sy = y + vy;
        if (sx < 1) sx = 1;
        else if (sx > w - 2.001) sx = w - 2.001;
        if (sy < 1) sy = 1;
        else if (sy > h - 2.001) sy = h - 2.001;

        const ix = sx | 0;
        const iy = sy | 0;
        const fx = sx - ix;
        const fy = sy - iy;
        const idx00 = iy * w + ix;
        const idx10 = idx00 + 1;
        const idx01 = idx00 + w;
        const idx11 = idx01 + 1;

        const topVal = src[idx00] * (1 - fx) + src[idx10] * fx;
        const botVal = src[idx01] * (1 - fx) + src[idx11] * fx;
        let val = topVal * (1 - fy) + botVal * fy;

        // Organic turbulent cooling creates realistic dark pockets and licking flame tips
        const edgeCool = dxCenter * dxCenter * 0.16;
        const eddyCool = (0.5 + 0.5 * Math.sin(x * 0.23 - y * 0.19 + t * 7.4)) * 0.016 * coolMul;
        val -= coolBase + topCool + edgeCool + eddyCool;

        if (val < 0) val = 0;
        else if (val > 1.15) val = 1.15;

        dst[row + x] = val;
        if (val > 0.15) energySum += val;
      }
    }

    // Keep borders zeroed so upscaled canvas never bleeds
    for (let x = 0; x < w; x++) {
      dst[x] = 0;
      dst[(h - 1) * w + x] = 0;
    }
    for (let y = 0; y < h; y++) {
      dst[y * w] = 0;
      dst[y * w + w - 1] = 0;
    }

    return energySum / this.size;
  }

  _renderBuffer(field, imgData, ctx, alphaScale) {
    const data = imgData.data;
    const lut = this.palette;
    const size = this.size;

    for (let i = 0; i < size; i++) {
      let v = field[i];
      if (v <= 0.08) {
        const p = i * 4;
        data[p] = 0;
        data[p + 1] = 0;
        data[p + 2] = 0;
        data[p + 3] = 0;
        continue;
      }
      // Subtle non-linear HDR contrast curve keeps tips crisp orange-red and core golden
      const ci = Math.min(255, (Math.pow(Math.min(1, v), 0.92) * 255) | 0) * 4;
      const p = i * 4;
      data[p]     = lut[ci];
      data[p + 1] = lut[ci + 1];
      data[p + 2] = lut[ci + 2];
      data[p + 3] = (lut[ci + 3] * alphaScale) | 0;
    }
    ctx.putImageData(imgData, 0, 0);
  }
}
