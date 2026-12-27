import { FULLSCREEN_VS, PingPong, Program, bindTarget, makeTarget } from './gl.js';
import { NOISE } from './shaders.js';

/**
 * GPU fluid fire.
 *
 * Three upright sheets of gas (behind, between and in front of the logs) are solved together,
 * side by side in one texture. Fuel boils off the wood, burns where it meets air - which is what
 * gives real flames their hollow base and bright skins - and the heat drives the flow upward.
 *
 * The same three flicker signals feed the burners here and the baked light layers in the room, so
 * when the left flame leaps, the shadows it throws leap with it.
 */

const SLABS = 3;
export const FIRE_DOMAIN = { x0: -0.65, z0: 0.36, w: 1.3, h: 0.78, depth: [4.95, 4.8, 4.6] };

// x, z, radius (m), sheet, flicker group (0 left, 1 right, 2 centre), strength
const BURNERS = [
  [-0.25, 0.47, 0.062, 0, 0, 0.92],
  [-0.05, 0.50, 0.075, 0, 2, 1.0],
  [0.12, 0.50, 0.066, 0, 2, 0.94],
  [0.28, 0.47, 0.058, 0, 1, 0.9],
  [-0.17, 0.475, 0.058, 1, 0, 0.95],
  [0.0, 0.53, 0.068, 1, 2, 1.0],
  [0.17, 0.50, 0.058, 1, 1, 0.95],
  [-0.26, 0.41, 0.046, 2, 0, 0.8],
  [-0.09, 0.42, 0.040, 2, 0, 0.78],
  [0.08, 0.42, 0.044, 2, 1, 0.8],
  [0.25, 0.41, 0.046, 2, 1, 0.8],
  [0.0, 0.60, 0.040, 1, 2, 0.8],
];

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 o;
uniform float uTime, uDt, uDraw;
const float N = ${SLABS.toFixed(1)};
const vec2 DOM = vec2(${FIRE_DOMAIN.w}, ${FIRE_DOMAIN.h});
// Steady pull of the flue, strongest over the middle of the hearth
vec2 draw(vec2 l) { float x = (l.x - 0.5) * 2.0; return vec2(-x * 0.32 * smoothstep(0.1, 0.9, l.y), (0.55 + 0.75 * l.y) * exp(-x * x * 1.1)) * uDraw; }
float slab(vec2 uv) { return min(floor(uv.x * N), N - 1.0); }
vec2 local(vec2 uv) { return vec2(fract(min(uv.x * N, N - 1e-4)), uv.y); }
// Sheets share a texture but must never leak into each other
vec2 tile(vec2 l, float s, vec2 res) {
  vec2 m = 0.5 / vec2(res.x / N, res.y);
  l = clamp(l, m, 1.0 - m);
  return vec2((l.x + s) / N, l.y);
}
`;

const ADVECT_VEL = `${HEAD}
uniform sampler2D uVel; uniform vec2 uRes;
void main() {
  float s = slab(vUv); vec2 l = local(vUv);
  vec2 v = texture(uVel, vUv).xy + draw(l);
  vec2 back = l - v * uDt / DOM;
  o = vec4(texture(uVel, tile(back, s, uRes)).xy * exp(-uDt * vec2(2.6, 1.1)), 0.0, 1.0);
}`;

const FORCES = `${HEAD}
${NOISE}
uniform sampler2D uVel, uDye; uniform vec2 uRes, uDyeRes;
uniform float uBuoyancy, uTurb, uDraft, uSwirl;
float curl(vec2 l, float s) {
  vec2 e = vec2(N / uRes.x, 1.0 / uRes.y);
  float a = texture(uVel, tile(l + vec2(e.x, 0), s, uRes)).y - texture(uVel, tile(l - vec2(e.x, 0), s, uRes)).y;
  float b = texture(uVel, tile(l + vec2(0, e.y), s, uRes)).x - texture(uVel, tile(l - vec2(0, e.y), s, uRes)).x;
  return a - b;
}
void main() {
  float s = slab(vUv); vec2 l = local(vUv);
  vec2 v = texture(uVel, vUv).xy;
  vec2 e = vec2(N / uRes.x, 1.0 / uRes.y);
  // A trace of viscosity stops neighbouring cells drifting out of step
  v = mix(v, 0.25 * (texture(uVel, tile(l + vec2(e.x, 0), s, uRes)).xy + texture(uVel, tile(l - vec2(e.x, 0), s, uRes)).xy
                   + texture(uVel, tile(l + vec2(0, e.y), s, uRes)).xy + texture(uVel, tile(l - vec2(0, e.y), s, uRes)).xy), 0.16);
  vec4 d = texture(uDye, tile(l, s, uDyeRes));
  vec2 p = l * DOM;
  float T = d.r;
  v.y += uDt * uBuoyancy * T;
  // Vorticity confinement keeps the curls the grid would otherwise blur away
  float c = curl(l, s);
  vec2 g = vec2(abs(curl(l + vec2(e.x, 0), s)) - abs(curl(l - vec2(e.x, 0), s)),
                abs(curl(l + vec2(0, e.y), s)) - abs(curl(l - vec2(0, e.y), s)));
  g /= length(g) + 1e-3;
  v += uDt * uSwirl * c * vec2(g.y, -g.x);
  // Room air tugging at the flames, riding upward with them
  float t = uTime;
  vec2 q = vec2(p.x * 7.0 + s * 9.1, p.y * 5.5 - t * 1.9);
  float n1 = snoise(vec3(q, t * 0.9 + s * 3.7));
  float n2 = snoise(vec3(q * 2.3 + 4.0, t * 1.7 + s));
  v.x += uDt * uTurb * (n1 * 7.5 + n2 * 6.5) * smoothstep(0.02, 0.35, T + d.g * 0.5);
  v.x += uDt * uDraft * 3.0 * l.y;
  // The hood gathers everything toward the flue
  v.x -= uDt * (p.x - DOM.x * 0.5) * smoothstep(0.15, 0.8, l.y) * 6.0;
  v.y = max(v.y, l.y < 0.03 ? 0.0 : -0.35);
  o = vec4(clamp(v, -4.0, 4.0), 0.0, 1.0);
}`;

const DIVERGENCE = `${HEAD}
uniform sampler2D uVel, uDye; uniform vec2 uRes, uDyeRes;
void main() {
  float s = slab(vUv); vec2 l = local(vUv); vec2 e = vec2(N / uRes.x, 1.0 / uRes.y);
  float r = texture(uVel, tile(l + vec2(e.x, 0), s, uRes)).x, q = texture(uVel, tile(l - vec2(e.x, 0), s, uRes)).x;
  float u = texture(uVel, tile(l + vec2(0, e.y), s, uRes)).y, d = texture(uVel, tile(l - vec2(0, e.y), s, uRes)).y;
  if (l.y < e.y) d = -u;
  // Burning gas swells, which fattens the flames instead of folding them into smoke rings
  float T = texture(uDye, tile(l, s, uDyeRes)).r;
  o = vec4(0.5 * (r - q + u - d) - 0.012 * T, 0.0, 0.0, 1.0);
}`;

const PRESSURE = `${HEAD}
uniform sampler2D uPrs, uDiv; uniform vec2 uRes;
void main() {
  float s = slab(vUv); vec2 l = local(vUv); vec2 e = vec2(N / uRes.x, 1.0 / uRes.y);
  // Open air at the sides and top, solid hearth below
  float a = (l.x > 1.0 - e.x ? 0.0 : texture(uPrs, tile(l + vec2(e.x, 0), s, uRes)).x)
          + (l.x < e.x ? 0.0 : texture(uPrs, tile(l - vec2(e.x, 0), s, uRes)).x)
          + texture(uPrs, tile(l - vec2(0, e.y), s, uRes)).x + (l.y > 1.0 - e.y ? 0.0 : texture(uPrs, tile(l + vec2(0, e.y), s, uRes)).x);
  o = vec4((a - texture(uDiv, vUv).x) * 0.25, 0.0, 0.0, 1.0);
}`;

const PROJECT = `${HEAD}
uniform sampler2D uPrs, uVel; uniform vec2 uRes;
void main() {
  float s = slab(vUv); vec2 l = local(vUv); vec2 e = vec2(N / uRes.x, 1.0 / uRes.y);
  vec2 g = vec2(texture(uPrs, tile(l + vec2(e.x, 0), s, uRes)).x - texture(uPrs, tile(l - vec2(e.x, 0), s, uRes)).x,
                texture(uPrs, tile(l + vec2(0, e.y), s, uRes)).x - texture(uPrs, tile(l - vec2(0, e.y), s, uRes)).x);
  o = vec4(texture(uVel, vUv).xy - 0.5 * g, 0.0, 1.0);
}`;

// r: temperature, g: unburnt fuel
const BURN = `${HEAD}
${NOISE}
uniform sampler2D uVel, uDye; uniform vec2 uRes, uDyeRes;
uniform vec4 uBurners[${BURNERS.length}];
uniform vec4 uGain[${BURNERS.length}];
uniform vec4 uStoke;
uniform float uCool;
vec4 sharp(vec2 l, float s) {            // Catmull-Rom: keeps flame edges from going soft
  vec2 res = vec2(uDyeRes.x / N, uDyeRes.y);
  vec2 p = l * res, c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f), w12 = w1 + w2;
  vec2 a = (c - 1.0) / res, b = (c + w2 / w12) / res, d = (c + 2.0) / res;
  vec4 r = texture(uDye, tile(vec2(b.x, a.y), s, uDyeRes)) * w12.x * w0.y + texture(uDye, tile(vec2(a.x, b.y), s, uDyeRes)) * w0.x * w12.y
         + texture(uDye, tile(b, s, uDyeRes)) * w12.x * w12.y + texture(uDye, tile(vec2(d.x, b.y), s, uDyeRes)) * w3.x * w12.y
         + texture(uDye, tile(vec2(b.x, d.y), s, uDyeRes)) * w12.x * w3.y;
  float k = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return max(r / k, 0.0);
}
void main() {
  float s = slab(vUv); vec2 l = local(vUv);
  vec2 v = texture(uVel, tile(l, s, uRes)).xy + draw(l);
  vec2 mid = l - 0.5 * v * uDt / DOM;
  v = texture(uVel, tile(mid, s, uRes)).xy + draw(mid);
  vec4 d = sharp(l - v * uDt / DOM, s);
  float T = d.r, F = texture(uDye, tile(l - v * uDt / DOM, s, uDyeRes)).g;
  vec2 p = l * DOM + vec2(${FIRE_DOMAIN.x0}, ${FIRE_DOMAIN.z0});
  for (int i = 0; i < ${BURNERS.length}; i++) {
    vec4 b = uBurners[i];
    if (abs(b.w - s) > 0.5) continue;
    vec2 q = (p - b.xy) / vec2(b.z, b.z * 0.55);
    float n = 0.66 + 0.50 * snoise(vec3(p.x * 26.0, p.y * 9.0 - uTime * 1.4, uTime * 1.9 + b.x * 40.0));
    float g = exp(-dot(q, q)) * uGain[i].x * n;
    F = max(F, g);
    T = max(T, g * 0.62);
  }
  vec2 sq = (p - uStoke.xy) / vec2(0.13, 0.08);
  float st = exp(-dot(sq, sq)) * uStoke.z;
  F = max(F, st); T = max(T, st * 0.8);
  // Oxygen only reaches the outside of the fuel, so it burns in skins
  float burn = min(F, uDt * 7.5 * F * smoothstep(0.02, 0.55, 1.0 - F) * smoothstep(0.05, 0.2, T));
  F = max(F - burn - uDt * 0.10, 0.0);
  T += burn * 1.45;
  T = max(T - uDt * uCool * (0.72 + 1.5 * T * T) * (1.0 + smoothstep(0.62, 1.0, l.y) * 1.5), 0.0);
  o = vec4(min(T, 1.6), F, 0.0, 1.0);
}`;

/** Smooth 1D noise, the raw material of a flicker. */
function wobble(t, seed) {
  const i = Math.floor(t);
  const f = t - i;
  const h = (n) => {
    const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const u = f * f * (3 - 2 * f);
  return h(i) * (1 - u) + h(i + 1) * u;
}

export class FireSimulation {
  constructor(gl, quality = 1) {
    this.gl = gl;
    this.time = 0;
    this.energy = 0.9;
    /** Live brightness of the left, right and centre flames; drives both burners and room light. */
    this.flicker = [1, 1, 1];
    this.stoke = { x: 0, z: 0.5, power: 0 };
    this._accum = 0;

    this.velRes = [160 * SLABS, 96];
    const d = quality >= 1 ? [480, 288] : [320, 192];
    this.dyeRes = [d[0] * SLABS, d[1]];
    const P = (fs, n) => new Program(gl, FULLSCREEN_VS, fs, n);
    this.p = {
      advect: P(ADVECT_VEL, 'fire.advect'),
      forces: P(FORCES, 'fire.forces'),
      div: P(DIVERGENCE, 'fire.divergence'),
      prs: P(PRESSURE, 'fire.pressure'),
      project: P(PROJECT, 'fire.project'),
      burn: P(BURN, 'fire.burn'),
    };
    this.vel = new PingPong(gl, ...this.velRes);
    this.prs = new PingPong(gl, ...this.velRes);
    this.dye = new PingPong(gl, ...this.dyeRes);
    this.div = makeTarget(gl, ...this.velRes);
    this.ok = this.vel.read.ok && this.dye.read.ok;

    this.burners = new Float32Array(BURNERS.length * 4);
    this.gain = new Float32Array(BURNERS.length * 4);
    BURNERS.forEach((b, i) => this.burners.set(b.slice(0, 4), i * 4));
  }

  get texture() {
    return this.dye.read;
  }

  /** normX/normY in the firebox rectangle, y down. */
  injectStokeBurst(normX = 0.5, normY = 0.7, power = 1) {
    this.stoke.x = (normX - 0.5) * 0.9;
    this.stoke.z = 0.40 + (1 - normY) * 0.34;
    this.stoke.power = Math.min(1.25, power);
  }

  _updateFlicker(dt, state, stokeBoost) {
    const t = this.time;
    const rough = 0.55 + state.flameTurbulence * 0.55;
    for (let i = 0; i < 3; i++) {
      const slow = wobble(t * 0.55, i * 7 + 1) - 0.5;
      const lick = wobble(t * 2.3, i * 7 + 2) - 0.5;
      const flutter = wobble(t * 7.5, i * 7 + 3) - 0.5;
      // Every so often a pocket of gas gives out and that side dips
      const dip = Math.max(0, wobble(t * 0.9, i * 7 + 4) - 0.78) * 2.1;
      const target = 1 + rough * (slow * 0.55 + lick * 0.5 + flutter * 0.22) - dip * 0.7 + stokeBoost * 0.45;
      this.flicker[i] += (Math.max(0.25, target) - this.flicker[i]) * (1 - Math.exp(-dt * 16));
    }
    this.energy = ((this.flicker[0] + this.flicker[1] + this.flicker[2]) / 3) * (0.55 + 0.45 * state.fireIntensity);
  }

  step(dt, state, stokeBoost = 0) {
    this._updateFlicker(dt, state, stokeBoost);
    this._accum = Math.min(this._accum + dt, 1 / 24);
    const h = 1 / 60;
    let n = 0;
    while (this._accum >= h * 0.98 && n < 2) {
      this._accum -= h;
      this._substep(h, state, stokeBoost);
      n++;
    }
  }

  _pass(program, target, uniforms) {
    const gl = this.gl;
    bindTarget(gl, target);
    program.use(uniforms);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  _substep(dt, s, stokeBoost) {
    const gl = this.gl;
    this.time += dt;
    const t = this.time;
    gl.disable(gl.BLEND);
    const base = { uTime: t % 1000, uDt: dt, uRes: this.velRes, uDyeRes: this.dyeRes, uDraw: 0.40 + 0.30 * s.flameHeight + stokeBoost * 0.35 };

    this._pass(this.p.advect, this.vel.write, { ...base, uVel: this.vel.read });
    this.vel.swap();
    this._pass(this.p.forces, this.vel.write, {
      ...base,
      uVel: this.vel.read,
      uDye: this.dye.read,
      uBuoyancy: 6.2 * (0.72 + 0.3 * s.flameHeight),
      uTurb: 0.55 + s.flameTurbulence * 0.75 + stokeBoost * 0.4,
      uSwirl: 0.05 + s.flameTurbulence * 0.06,
      uDraft: s.draftLean + (wobble(t * 0.4, 91) - 0.5) * 0.35 * s.flameTurbulence,
    });
    this.vel.swap();
    this._pass(this.p.div, this.div, { ...base, uVel: this.vel.read, uDye: this.dye.read });
    for (let i = 0; i < 14; i++) {
      this._pass(this.p.prs, this.prs.write, { ...base, uPrs: this.prs.read, uDiv: this.div });
      this.prs.swap();
    }
    this._pass(this.p.project, this.vel.write, { ...base, uPrs: this.prs.read, uVel: this.vel.read });
    this.vel.swap();

    BURNERS.forEach((b, i) => {
      const own = 0.78 + 0.5 * wobble(t * (1.7 + (i % 3) * 0.6), 40 + i);
      const g = b[5] * own * this.flicker[b[4]] * (0.42 + 0.60 * s.fireIntensity) + stokeBoost * 0.12;
      this.gain[i * 4] = Math.min(1.15, g);
    });
    const st = this.stoke;
    st.power *= Math.exp(-dt * 7);
    this._pass(this.p.burn, this.dye.write, {
      ...base,
      uVel: this.vel.read,
      uDye: this.dye.read,
      uBurners: this.burners,
      uGain: this.gain,
      uStoke: [st.x, st.z, st.power > 0.02 ? st.power : 0, 0],
      uCool: 1.75 / Math.max(0.55, s.flameHeight * (0.86 + 0.14 * s.fireIntensity) + stokeBoost * 0.35),
    });
    this.dye.swap();
  }
}
