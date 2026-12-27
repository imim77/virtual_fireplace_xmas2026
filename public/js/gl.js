/** Thin WebGL2 helpers: programs with cached uniforms, float render targets, layered textures. */

export const FULLSCREEN_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export class Program {
  constructor(gl, vs, fs, name = 'program') {
    this.gl = gl;
    this.name = name;
    const p = gl.createProgram();
    const shaders = [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ].map(([type, src]) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
      return s;
    });
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
      const log = shaders.map((s) => gl.getShaderInfoLog(s)).join('\n') + gl.getProgramInfoLog(p);
      throw new Error(`${name}: ${log}`);
    }
    shaders.forEach((s) => gl.deleteShader(s));
    this.program = p;
    this.uniforms = new Map();
    this.units = new Map();
  }

  loc(name) {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name);
  }

  use(values = {}) {
    this.gl.useProgram(this.program);
    this.set(values);
    return this;
  }

  /** Numbers become floats, arrays become vecN, typed arrays become vec4[], textures bind themselves. */
  set(values) {
    const gl = this.gl;
    for (const [name, v] of Object.entries(values)) {
      const loc = this.loc(name);
      if (loc === null) continue;
      if (typeof v === 'number') gl.uniform1f(loc, v);
      else if (v instanceof Float32Array) gl.uniform4fv(loc, v);
      else if (Array.isArray(v)) gl[`uniform${v.length}fv`](loc, v);
      else if (v && v.texture) {
        if (!this.units.has(name)) this.units.set(name, this.units.size);
        const unit = this.units.get(name);
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(v.target || gl.TEXTURE_2D, v.texture);
        gl.uniform1i(loc, unit);
      }
    }
  }
}

export function makeTarget(gl, w, h, { internal = gl.RGBA16F, format = gl.RGBA, type = gl.HALF_FLOAT, filter = gl.LINEAR } = {}) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  return { texture, fbo, w, h, ok };
}

export function freeTarget(gl, t) {
  if (!t) return;
  gl.deleteTexture(t.texture);
  gl.deleteFramebuffer(t.fbo);
}

export class PingPong {
  constructor(gl, w, h, opts) {
    this.read = makeTarget(gl, w, h, opts);
    this.write = makeTarget(gl, w, h, opts);
  }

  swap() {
    [this.read, this.write] = [this.write, this.read];
  }
}

export function bindTarget(gl, t, canvas) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null);
  gl.viewport(0, 0, t ? t.w : canvas.width, t ? t.h : canvas.height);
}

export async function loadBitmap(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Failed to load ${url} (${r.status})`);
  return createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

function sampling(gl, target, mips = false) {
  if (mips) gl.generateMipmap(target);
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** One texture layer per light. sRGB storage means the hardware hands back linear light. */
export function textureArray(gl, images) {
  const { width: w, height: h } = images[0];
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
  const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.SRGB8_ALPHA8, w, h, images.length);
  images.forEach((img, i) => {
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, img);
  });
  sampling(gl, gl.TEXTURE_2D_ARRAY, true);
  return { texture, target: gl.TEXTURE_2D_ARRAY, w, h };
}

export function texture2D(gl, image) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
  sampling(gl, gl.TEXTURE_2D, true);
  return { texture, target: gl.TEXTURE_2D, w: image.width, h: image.height };
}
