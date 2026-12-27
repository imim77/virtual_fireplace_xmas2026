/** GLSL for the cabin. All light is linear HDR until FINAL. Photo pixels (1600x900, y down) are the shared space. */

export const NOISE = `
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 hash22(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx) * 2.0 - 1.0;
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
float snoise(vec3 p) {
  vec3 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float r = mix(
    mix(mix(dot(hash33(i), f), dot(hash33(i + vec3(1,0,0)), f - vec3(1,0,0)), u.x),
        mix(dot(hash33(i + vec3(0,1,0)), f - vec3(0,1,0)), dot(hash33(i + vec3(1,1,0)), f - vec3(1,1,0)), u.x), u.y),
    mix(mix(dot(hash33(i + vec3(0,0,1)), f - vec3(0,0,1)), dot(hash33(i + vec3(1,0,1)), f - vec3(1,0,1)), u.x),
        mix(dot(hash33(i + vec3(0,1,1)), f - vec3(0,1,1)), dot(hash33(i + vec3(1,1,1)), f - vec3(1,1,1)), u.x), u.y), u.z);
  return r * 1.25;
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;
in vec2 vUv;
out vec4 o;
`;

// uView: canvas offset x, offset y, pixels per photo pixel, canvas height (device px)
// uCam: camera shift in metres (x, z), focal length in photo px, 1 / focus depth
const VIEW = `
uniform vec4 uView, uCam;
const vec2 VP = vec2(801.0, 487.0);
vec2 toClip(vec2 px, vec2 canvas) { vec2 c = px * uView.z + uView.xy; return vec2(c.x / canvas.x * 2.0 - 1.0, 1.0 - c.y / canvas.y * 2.0); }
// How far a point at 1/depth slides on screen when the camera moves; the hearth stays put
vec2 slide(float inv) { return vec2(-uCam.x, uCam.y) * uCam.z * (inv - uCam.w); }
`;

const PHOTO_PX = `
vec2 photoPx() { return vec2(gl_FragCoord.x - uView.x, uView.w - gl_FragCoord.y - uView.y) / uView.z; }
`;

// The aurora is all soft light, so it is marched on a small canvas and enlarged
export const AURORA_FS = `${FRAG}${NOISE}
uniform vec4 uView, uCam, uAurora;    // see EXTERIOR_FS
const vec2 VP = vec2(801.0, 487.0);

// A curtain hangs along a wandering line on the ground plan; the eye looks up through it
float ribbon(vec2 p, float t) {
  vec2 w = vec2(vnoise(p * 0.75 + vec2(t * 0.07, 3.0)), vnoise(p * 0.75 + vec2(9.0, -t * 0.06))) - 0.5;
  p += w * 1.9 + (vnoise(p * 2.6 + t * 0.10) - 0.5) * 0.28;
  float a = abs(sin(p.y * 1.05 + 0.85 * sin(p.x * 0.85 + t * 0.06) + t * 0.035));
  float b = abs(sin(p.y * 0.72 - 0.9 * sin(p.x * 0.55 - t * 0.045) + 1.9 + p.x * 0.5));
  return pow(1.0 - a, 11.0) + 0.55 * pow(1.0 - b, 15.0);
}

vec3 aurora(vec3 d, vec2 frag) {
  if (d.z < 0.012) return vec3(0.0);
  vec3 sum = vec3(0.0);
  float t = uAurora.y, jit = fract(52.9829189 * fract(dot(frag, vec2(0.06711056, 0.00583715)))), keep = 0.0;
  const float N = 36.0;
  vec3 low = mix(vec3(0.07, 1.0, 0.40), vec3(0.10, 0.95, 0.62), uAurora.z);
  vec3 high = mix(vec3(0.06, 0.42, 0.62), vec3(0.62, 0.14, 0.80), clamp(uAurora.z * 1.25, 0.0, 1.0));
  for (float i = 0.0; i < N; i++) {
    float k = (i + jit) / N;
    float h = 0.80 + k * 0.62 + k * k * 0.55;                 // sheet of sky at this altitude
    vec2 p = d.xy * h / (d.z + 0.13) * vec2(1.25, 0.95);
    float r = ribbon(p, t);
    float rays = 0.35 + 1.05 * vnoise(vec2(p.x * 7.0 + vnoise(p * 1.9 + t * 0.05) * 2.2, t * 0.4 + p.y * 0.35));
    float v = r * rays * smoothstep(0.0, 0.09, k) * exp(-k * 2.3);
    keep = mix(keep, v, 0.6);
    sum += keep * mix(low, high, smoothstep(0.12, 0.70, k));
  }
  float veil = 0.55 + 0.75 * vnoise(vec2(d.x * 3.0 + t * 0.05, t * 0.07));   // brightness wanders along the arc
  return sum / N * 7.0 * veil * smoothstep(0.012, 0.13, d.z);
}

void main() {
  vec2 px = (vec2(gl_FragCoord.x, uView.w - gl_FragCoord.y) - uView.xy) / uView.z;
  px += vec2(-uCam.x, uCam.y) * uCam.z * uCam.w;
  o = vec4(aurora(normalize(vec3((px.x - VP.x) / uCam.z, 1.0, -(px.y - VP.y) / uCam.z)), gl_FragCoord.xy), 1.0);
}`;

export const EXTERIOR_FS = `${FRAG}${NOISE}
uniform vec4 uView, uCam;
uniform sampler2D uBackdrop, uCurtains, uMask;
uniform vec2 uTexel;
uniform vec3 uSkyTop, uSkyLow, uAuroraTint, uWarm;
uniform vec4 uAurora;    // intensity, speed-integrated phase, hue shift, surge
uniform vec4 uMeteor;    // photo px position, age 0..1, angle
uniform float uTime, uMoon, uFrost, uWind;
const vec2 VP = vec2(801.0, 487.0);

void main() {
  vec2 px = (vec2(gl_FragCoord.x, uView.w - gl_FragCoord.y) - uView.xy) / uView.z;
  if (textureLod(uMask, px / vec2(1600.0, 900.0), 2.0).r > 0.995) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }   // behind a wall
  px += vec2(-uCam.x, uCam.y) * uCam.z * uCam.w;               // infinitely far: moves with the viewer
  vec3 d = normalize(vec3((px.x - VP.x) / uCam.z, 1.0, -(px.y - VP.y) / uCam.z));

  float up = clamp(d.z / 0.42, 0.0, 1.0);
  vec3 sky = mix(uSkyLow, uSkyTop, pow(up, 0.62));
  float clear = 1.0 - uFrost;

  // Stars: a few bright, many faint, slightly coloured
  vec2 g = px / 5.2;
  vec2 cell = floor(g), rnd = hash22(cell + 3.0);
  float pick = hash12(cell + 91.0), mag = pow(pick, 150.0) * 2.6 + pow(pick, 28.0) * 0.16;
  float dist = length(g - cell - 0.2 - rnd * 0.6) * 5.2;
  float tw = 0.72 + 0.28 * sin(uTime * (1.2 + rnd.x * 3.0) + rnd.y * 40.0);
  vec3 star = mix(vec3(1.0, 0.82, 0.62), vec3(0.68, 0.82, 1.0), rnd.x) * mag * tw * exp(-dist * dist / (0.42 + mag * 0.35)) * 1.7;
  float band = fbm(vec2(px.x * 0.004 + px.y * 0.006, px.y * 0.004 - px.x * 0.003) * 2.0);
  sky += (star + vec3(0.006, 0.008, 0.013) * smoothstep(0.42, 0.8, band)) * clear * clear * smoothstep(0.0, 0.10, d.z);

  vec3 au = texture(uCurtains, vUv).rgb * 0.36;
  for (int i = 0; i < 4; i++) au += texture(uCurtains, vUv + (vec2(i & 1, i >> 1) * 2.0 - 1.0) * uTexel).rgb * 0.16;
  sky += au * uAurora.x;

  if (uMeteor.z > 0.0) {
    vec2 dir = vec2(cos(uMeteor.w), sin(uMeteor.w)), r = px - (uMeteor.xy + dir * uMeteor.z * 230.0);
    float along = dot(r, -dir), across = abs(dot(r, vec2(-dir.y, dir.x)));
    float tail = step(0.0, along) * exp(-along / 42.0) * exp(-across * across * 1.3);
    sky += vec3(0.85, 0.95, 1.0) * tail * sin(3.14159 * uMeteor.z) * 1.6 * clear;
  }

  // The valley: moonlit snow that also catches the aurora, thinning into haze with distance
  vec2 b = (px - vec2(177.0, 6.0)) / vec2(1248.0, 702.0);
  vec4 t = texture(uBackdrop, vec2(clamp(b.x, 0.001, 0.999), clamp(b.y, 0.001, 0.999)));
  vec3 photo = pow(t.rgb, vec3(2.2));
  float lum = dot(photo, vec3(0.3, 0.6, 0.1));
  float snowy = smoothstep(0.06, 0.32, lum);
  vec3 land = mix(photo, vec3(lum), 0.35) * (vec3(0.30, 0.42, 0.66) * (0.10 + 0.62 * uMoon) + uSkyLow * 1.1);
  land += lum * snowy * uAuroraTint * 0.55;
  float nearGround = smoothstep(560.0, 720.0, px.y);
  land += lum * uWarm * nearGround * exp(-abs(px.x - 801.0) / 520.0) * 0.55;   // light spilling from our own windows
  float far = smoothstep(610.0, 455.0, px.y);
  float drift = fbm(vec2(px.x * 0.006 - uTime * (0.02 + uWind * 0.25), px.y * 0.018));
  float haze = clamp(far * (0.20 + 0.25 * drift) + uFrost * (0.35 + 0.65 * drift) * (0.55 + 0.45 * far), 0.0, 0.94);
  land = mix(land, uSkyLow * 1.25 + uAuroraTint * 0.05, haze);
  sky = mix(sky, uSkyLow * 1.15, uFrost * 0.75 * (0.5 + 0.5 * drift));
  o = vec4(mix(sky, land, t.a), 1.0);
}`;

export const COPY_FS = `${FRAG}
uniform sampler2D uTex; uniform float uGain;
void main() { o = vec4(texture(uTex, vUv).rgb * uGain, 1.0); }`;

// ---------------------------------------------------------------- snowfall
export const SNOW_VS = `#version 300 es
precision highp float;
${VIEW}
uniform vec2 uCanvas;
uniform vec4 uSnow;      // fall phase, wind phase, wind slope, streak
uniform vec3 uAmbient, uWarm;
uniform float uTime;
out vec2 vP; out vec3 vCol;
float h(float n) { return fract(sin(n * 78.233) * 43758.5453); }
void main() {
  float id = float(gl_InstanceID);
  float r1 = h(id + 0.1), r2 = h(id + 5.3), r3 = h(id + 9.7), r4 = h(id + 13.9);
  float y = 6.45 + 13.0 * r1 * r1;                       // more flakes near the glass
  float half_ = y * 0.62;
  float speed = 0.65 + 0.7 * r4;
  float x = (fract(r2 + uSnow.y * speed / (half_ * 2.0)) - 0.5) * 2.0 * half_;
  float z = 1.4 + y * 0.46 - fract(r3 + uSnow.x * speed / (y * 0.74)) * y * 0.74;
  x += sin(uTime * (0.7 + r4) + r1 * 40.0) * 0.07 * (1.0 - uSnow.w * 0.7);
  float s = (0.0045 + 0.0075 * r4 * r4) * uCam.z / y;     // photo px radius
  float coc = 9.0 * abs(1.0 / y - uCam.w) * (0.5 + r4 * 0.5);
  float rad = max(s * 1.25, 1.25 / uView.z) + coc * 0.55;
  float energy = (s * s) / (rad * rad);
  vec2 c = vec2(801.0 + uCam.z * x / y, 487.0 - uCam.z * (z - 1.4) / y) + slide(1.0 / y);
  vec2 q = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2.0 - 1.0;
  vec2 dir = normalize(vec2(uSnow.z, 1.0));
  float len = 1.0 + uSnow.w * 55.0 * speed / y / rad;
  vec2 off = dir * q.y * rad * len + vec2(-dir.y, dir.x) * q.x * rad;
  vP = q;
  float glow = exp(-(y - 6.4) * 0.75);
  vCol = (uAmbient + uWarm * glow) * energy / pow(len, 0.55);
  gl_Position = vec4(toClip(c + off, uCanvas), 0.0, 1.0);
}`;

export const SNOW_FS = `#version 300 es
precision highp float;
in vec2 vP; in vec3 vCol; out vec4 o;
void main() { float d = dot(vP, vP); if (d > 1.0) discard; float a = (1.0 - d); a *= a * (3.0 - 2.0 * a); o = vec4(vCol * a, a * 0.25); }`;

// ---------------------------------------------------------------- the cabin
export const ROOM_FS = `${FRAG}${NOISE}${VIEW}${PHOTO_PX}
uniform sampler2DArray uRoom, uHearth;
uniform sampler2D uMask, uFrostMap, uHearthMask, uShade0F, uShade0N, uShade1F, uShade1N;
uniform vec3 uRoomLight[7];      // coals, left, right, centre, moon, sky, lamps - already times white level
uniform vec3 uHearthLight[8];    // the same, then embers
uniform vec4 uInset;             // photo px rect of the close-up
uniform vec2 uInv;               // inverse-depth encoding
uniform vec2 uLift;              // shadow keyframe blend: book, chair
uniform vec3 uFrostLight;
uniform float uFrost, uTime;

// One steady mip level per texture, immune to the parallax seams. size: photo px the texture spans
float level(ivec2 texels, vec2 size) { return log2(max(float(texels.x) / size.x, float(texels.y) / size.y) * 0.85 / uView.z); }
vec3 lit(sampler2DArray t, vec2 uv, float lod, int i) {
  vec3 c = textureLod(t, vec3(uv, float(i)), lod).rgb;
  return c * c;                  // layers are stored as square roots
}

void main() {
  vec2 px = photoPx();
  vec2 s = px;
  for (int i = 0; i < 2; i++) {
    float inv = uInv.x + uInv.y * textureLod(uMask, s / vec2(1600.0, 900.0), 0.0).g;
    s = px - slide(inv);
  }
  vec2 uv = s / vec2(1600.0, 900.0);
  vec4 m = textureLod(uMask, uv, level(textureSize(uMask, 0), vec2(1600.0, 900.0)));

  // Shadows of the drifting armchair and book, path-traced at two heights and blended as they bob
  float k = mix(uLift.x, uLift.y, smoothstep(0.46, 0.54, uv.x));
  vec3 sf = mix(texture(uShade0F, uv).rgb, texture(uShade1F, uv).rgb, k);
  vec3 sn = mix(texture(uShade0N, uv).rgb, texture(uShade1N, uv).rgb, k);
  float under = mix(1.0, sn.z, 0.62);      // light bouncing down off the ceiling cannot reach beneath them
  sf *= under;
  float sh[7] = float[7](0.5 * (sf.x + sf.y), sf.x, sf.y, sf.z, sn.x * under, sn.y * under, sn.z);

  vec3 c = vec3(0.0);
  float lod = level(textureSize(uRoom, 0).xy, vec2(1600.0, 900.0));
  for (int i = 0; i < 7; i++) c += lit(uRoom, uv, lod, i) * uRoomLight[i] * sh[i];

  vec2 iuv = (s - uInset.xy) / (uInset.zw - uInset.xy);
  vec2 e = min(iuv, 1.0 - iuv) * (uInset.zw - uInset.xy);
  float inside = smoothstep(1.0, 9.0, min(e.x, e.y));
  if (inside > 0.0) {
    vec2 size = uInset.zw - uInset.xy;
    vec3 hm = textureLod(uHearthMask, iuv, level(textureSize(uHearthMask, 0), size)).rgb;
    vec3 h = vec3(0.0);
    lod = level(textureSize(uHearth, 0).xy, size);
    for (int i = 0; i < 7; i++) h += lit(uHearth, iuv, lod, i) * uHearthLight[i];
    // Inside the hood the wood is centimetres from the flame: hold it back like a photographer would,
    // so logs read as silhouettes with hot edges
    h *= mix(1.0, 1.25 / (dot(h, vec3(0.4, 0.5, 0.1)) + 42.0), hm.r);
    float breathe = 0.62 + 0.75 * vnoise(s * 0.085 + vec2(uTime * 0.21, -uTime * 0.16)) * (0.7 + 0.6 * vnoise(s * 0.31 - uTime * 0.7));
    h += lit(uHearth, iuv, lod, 7) * uHearthLight[7] * breathe;
    c = mix(c, h, inside);
  }

  // Ice ferns creep in from the edges of each pane as it gets colder
  float a = m.r;
  float glass = 1.0 - a;
  if (glass > 0.01) {
    float ice = textureLod(uFrostMap, uv, level(textureSize(uFrostMap, 0), vec2(1600.0, 900.0))).r;
    float reach = (0.10 + uFrost * 1.25) * (0.60 + 0.80 * vnoise(s * 0.031));
    float body = smoothstep(reach, reach * 0.30, m.b);
    float f = body * (ice * 0.92 + 0.10 + 0.16 * uFrost) * (0.40 + uFrost * 0.85);
    f = clamp(f, 0.0, 0.85) * glass;
    c += f * uFrostLight * (0.62 + 0.75 * ice);
    a = min(1.0, a + f * 0.75);
  }
  o = vec4(c, a);
}`;

export const FLAME_FS = `${FRAG}${NOISE}${VIEW}${PHOTO_PX}
uniform sampler2D uDye, uHearthMask;
uniform vec4 uInset, uDomain;    // x0, z0, w, h
uniform vec3 uDepth;
uniform vec2 uDyeRes;
uniform float uGain, uTime;

// Soot glow by temperature: deep amber skins to a pale gold heart, never paper white
vec3 fire(float T, float F) {
  float e = smoothstep(0.10, 0.85, T);
  vec3 c = mix(vec3(1.0, 0.13, 0.008), vec3(1.0, 0.33, 0.040), smoothstep(0.12, 0.45, T));
  c = mix(c, vec3(1.0, 0.56, 0.150), smoothstep(0.45, 1.0, T));
  float hollow = 1.0 - 0.60 * smoothstep(0.25, 0.85, F);    // unburnt gas at the root is nearly clear
  vec3 blue = vec3(0.03, 0.10, 0.42) * smoothstep(0.18, 0.5, F) * smoothstep(0.55, 0.2, T) * 0.16;
  return c * (0.10 * smoothstep(0.05, 0.2, T) + e * e * 2.3) * hollow + blue;
}

void main() {
  vec2 px = photoPx();
  vec2 iuv = (px - uInset.xy) / (uInset.zw - uInset.xy);
  vec3 hm = texture(uHearthMask, iuv).rgb;
  vec3 c = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float y = i == 0 ? uDepth.x : i == 1 ? uDepth.y : uDepth.z;
    vec2 s = px - slide(1.0 / y);
    vec2 l = vec2((s.x - 801.0) * y / uCam.z - uDomain.x, 1.4 - (s.y - 487.0) * y / uCam.z - uDomain.y) / uDomain.zw;
    if (l.x < 0.0 || l.x > 1.0 || l.y < 0.0 || l.y > 1.0) continue;
    // Fine wisps below the grid's resolution
    vec2 w = vec2(snoise(vec3(l * vec2(26.0, 15.0) - vec2(0.0, uTime * 3.4), uTime * 0.8 + float(i) * 7.0)),
                  snoise(vec3(l * vec2(22.0, 12.0) - vec2(5.0, uTime * 3.0), uTime * 0.7 + float(i) * 3.0)));
    l += w * vec2(0.0065, 0.0085) * smoothstep(0.05, 0.6, l.y);
    vec2 pad = 0.75 / vec2(uDyeRes.x / 3.0, uDyeRes.y);
    l = clamp(l, pad, 1.0 - pad);
    vec4 d = texture(uDye, vec2((l.x + float(i)) / 3.0, l.y));
    float cover = i == 0 ? 1.0 - 0.94 * hm.g : i == 1 ? 1.0 - 0.45 * hm.g : 1.0;
    c += fire(d.r, d.g) * cover * (i == 1 ? 1.0 : 0.8);
  }
  o = vec4(c * uGain * hm.r, 0.0);
}`;

// ---------------------------------------------------------------- levitating props
export const PROP_VS = `#version 300 es
precision highp float;
${VIEW}
uniform vec2 uCanvas; uniform vec4 uBox, uPose; uniform float uDepthInv;
out vec2 vQ;
void main() {
  vec2 q = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vec2 p = (q - 0.5) * uBox.zw;
  float c = cos(uPose.z), s = sin(uPose.z);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y) * uPose.w + uBox.xy + uPose.xy + slide(uDepthInv);
  vQ = q;
  gl_Position = vec4(toClip(p, uCanvas), 0.0, 1.0);
}`;

export const PROP_FS = `#version 300 es
precision highp float; precision highp sampler2D; precision highp sampler2DArray;
in vec2 vQ; out vec4 o;
uniform sampler2DArray uProps; uniform sampler2D uPropMask; uniform vec3 uPropLight[7];
uniform vec4 uRect; uniform vec3 uRibbon;    // where the ribbon starts (0..1 down the sprite), swing, phase
void main() {
  vec2 q = vQ;
  float d = max(0.0, q.y - uRibbon.x) / max(1.0 - uRibbon.x, 1e-3);
  q.x += uRibbon.y * d * sin(uRibbon.z - d * 3.6);
  vec2 vT = uRect.xy + clamp(q, 0.0, 1.0) * uRect.zw;
  float a = smoothstep(0.04, 0.96, texture(uPropMask, vT).r);
  vec3 c = vec3(0.0);
  for (int i = 0; i < 7; i++) { vec3 t = texture(uProps, vec3(vT, float(i))).rgb; c += t * t * uPropLight[i]; }
  o = vec4(c, a);
}`;

// ---------------------------------------------------------------- sparks, embers, dust
export const PARTICLE_VS = `#version 300 es
precision highp float;
${VIEW}
uniform vec2 uCanvas;
layout(location = 0) in vec4 aPos;     // photo px, radius px, softness
layout(location = 1) in vec4 aDir;     // streak vector px, 1/depth, inside-hood flag
layout(location = 2) in vec3 aCol;
out vec2 vP; out vec3 vCol; out float vSoft; out float vInside; out vec2 vPx;
void main() {
  vec2 q = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2.0 - 1.0;
  float len = length(aDir.xy);
  vec2 d = len > 1e-3 ? aDir.xy / len : vec2(0.0, 1.0);
  float rad = max(aPos.z, 0.6 / uView.z), stretch = 1.0 + len / rad * 0.5;
  vec2 c = aPos.xy + slide(aDir.z) - aDir.xy * 0.5;
  vPx = c + d * q.y * rad * stretch + vec2(-d.y, d.x) * q.x * rad;
  vP = vec2(q.x, q.y); vSoft = aPos.w; vInside = aDir.w;
  vCol = aCol * (aPos.z * aPos.z) / (rad * rad) / sqrt(stretch);
  gl_Position = vec4(toClip(vPx, uCanvas), 0.0, 1.0);
}`;

export const PARTICLE_FS = `#version 300 es
precision highp float;
in vec2 vP; in vec3 vCol; in float vSoft; in float vInside; in vec2 vPx; out vec4 o;
uniform sampler2D uHearthMask; uniform vec4 uInset;
void main() {
  float d = length(vP);
  if (d > 1.0) discard;
  float core = exp(-d * d * 5.0) * (1.0 - d);
  float bokeh = smoothstep(1.0, 0.86, d) * (0.72 + 0.28 * smoothstep(0.5, 0.95, d));
  float a = mix(core * 1.6, bokeh, vSoft);
  if (vInside > 0.5) a *= texture(uHearthMask, (vPx - uInset.xy) / (uInset.zw - uInset.xy)).r;
  o = vec4(vCol * a, 0.0);
}`;

// ---------------------------------------------------------------- lens and film
export const DOWN_FS = `${FRAG}
uniform sampler2D uTex; uniform vec2 uTexel; uniform float uFirst;
vec3 s(vec2 d) { vec3 c = min(texture(uTex, vUv + d * uTexel).rgb, vec3(40.0)); return c; }
vec3 karis(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b)) * uFirst); }
void main() {
  vec3 c = karis(s(vec2(0))) * 0.125;
  c += (karis(s(vec2(-1, -1))) + karis(s(vec2(1, -1))) + karis(s(vec2(-1, 1))) + karis(s(vec2(1, 1)))) * 0.125;
  c += (karis(s(vec2(-2, 0))) + karis(s(vec2(2, 0))) + karis(s(vec2(0, -2))) + karis(s(vec2(0, 2)))) * 0.0625;
  c += (karis(s(vec2(-2, -2))) + karis(s(vec2(2, -2))) + karis(s(vec2(-2, 2))) + karis(s(vec2(2, 2)))) * 0.03125;
  o = vec4(c, 1.0);
}`;

export const UP_FS = `${FRAG}
uniform sampler2D uTex; uniform vec2 uTexel; uniform float uGain;
void main() {
  vec3 c = texture(uTex, vUv).rgb * 4.0;
  for (int i = 0; i < 4; i++) {
    vec2 d = vec2(i & 1, i >> 1) * 2.0 - 1.0;
    c += texture(uTex, vUv + d * uTexel).rgb;
    c += texture(uTex, vUv + (i < 2 ? vec2(d.x, 0.0) : vec2(0.0, d.x)) * uTexel).rgb * 2.0;
  }
  o = vec4(c / 16.0 * uGain, 1.0);
}`;

export const FINAL_FS = `${FRAG}${NOISE}
uniform sampler2D uHdr, uBloom;
uniform vec2 uCanvas, uFocus;
uniform float uExposure, uBloomGain, uGrain, uTime;
vec3 aces(vec3 v) {
  v = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * v;
  v = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
  return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * v, 0.0, 1.0);
}
void main() {
  vec3 c = texture(uHdr, vUv).rgb;
  vec3 b = texture(uBloom, vUv).rgb;
  c += b * uBloomGain * vec3(1.0, 0.90, 0.82);
  vec2 v = (vUv - uFocus) * vec2(uCanvas.x / uCanvas.y, 1.0);
  c *= 1.0 / pow(1.0 + dot(v, v) * 0.42, 1.6);             // natural lens falloff, centred on the hearth
  c *= uExposure;
  c *= 1.0 + 1.1 / (1.0 + dot(c, vec3(0.3, 0.6, 0.1)) * 22.0);   // open the shadows the way film does
  c = aces(c);
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 0.94);
  c = mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float l = dot(c, vec3(0.3, 0.6, 0.1));
  float g = hash12(gl_FragCoord.xy + fract(uTime * 7.13) * 511.0) + hash12(gl_FragCoord.yx + fract(uTime * 3.77) * 293.0) - 1.0;
  c += g * uGrain * mix(0.020, 0.008, smoothstep(0.0, 0.6, l));
  o = vec4(c, 1.0);
}`;
