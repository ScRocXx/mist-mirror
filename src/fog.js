import { createContext, createProgram, createTexture, createTarget, deleteTarget } from './gl.js';
import * as S from './shaders.js';

const MAX_ELL = 16384;
const MAX_CAP = 2048;

const COPY_FS = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform sampler2D u_tex;
void main() { o = texture(u_tex, v_uv); }`;

/**
 * The fogged mirror. Owns every GPU resource:
 *   sources (synthetic room + camera) -> blurred copies (the view through fog)
 *   mask (fog amount + age) -> simulated each frame, stamped by fingers/fists/drips
 *   composite -> what you see
 * All public coordinates are CSS pixels with a top-left origin.
 */
export class FogRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const { gl, halfFloat } = createContext(canvas);
    this.gl = gl;
    this.wantHalf = halfFloat;

    this.p = {
      down: createProgram(gl, S.FULLSCREEN_VS, S.DOWN_SRC_FS),
      downTex: createProgram(gl, S.FULLSCREEN_VS, S.DOWN_TEX_FS),
      blur: createProgram(gl, S.FULLSCREEN_VS, S.BLUR_FS),
      update: createProgram(gl, S.FULLSCREEN_VS, S.MASK_UPDATE_FS),
      ellipse: createProgram(gl, S.ELLIPSE_VS, S.ELLIPSE_FS),
      capsule: createProgram(gl, S.CAPSULE_VS, S.CAPSULE_FS),
      composite: createProgram(gl, S.FULLSCREEN_VS, S.COMPOSITE_FS),
      copy: createProgram(gl, S.FULLSCREEN_VS, COPY_FS),
    };

    // full-screen triangle
    this.triVAO = gl.createVertexArray();
    gl.bindVertexArray(this.triVAO);
    const tri = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, tri);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); // a_pos is bound to 0 in every program
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const corners = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    // instanced ellipses
    this.ellData = new Float32Array(MAX_ELL * 7);
    this.ellCount = 0;
    this.ellVAO = gl.createVertexArray();
    gl.bindVertexArray(this.ellVAO);
    {
      const pe = this.p.ellipse.a;
      const cb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, cb);
      gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(pe.a_corner);
      gl.vertexAttribPointer(pe.a_corner, 2, gl.FLOAT, false, 0, 0);
      this.ellBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.ellBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.ellData.byteLength, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(pe.a_ell);
      gl.vertexAttribPointer(pe.a_ell, 4, gl.FLOAT, false, 28, 0);
      gl.vertexAttribDivisor(pe.a_ell, 1);
      gl.enableVertexAttribArray(pe.a_ang);
      gl.vertexAttribPointer(pe.a_ang, 3, gl.FLOAT, false, 28, 16);
      gl.vertexAttribDivisor(pe.a_ang, 1);
    }
    // instanced capsules
    this.capData = new Float32Array(MAX_CAP * 8);
    this.capCount = 0;
    this.capVAO = gl.createVertexArray();
    gl.bindVertexArray(this.capVAO);
    {
      const pc = this.p.capsule.a;
      const cb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, cb);
      gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(pc.a_corner);
      gl.vertexAttribPointer(pc.a_corner, 2, gl.FLOAT, false, 0, 0);
      this.capBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.capBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.capData.byteLength, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(pc.a_seg);
      gl.vertexAttribPointer(pc.a_seg, 4, gl.FLOAT, false, 32, 0);
      gl.vertexAttribDivisor(pc.a_seg, 1);
      gl.enableVertexAttribArray(pc.a_par);
      gl.vertexAttribPointer(pc.a_par, 4, gl.FLOAT, false, 32, 16);
      gl.vertexAttribDivisor(pc.a_par, 1);
    }
    gl.bindVertexArray(null);

    this.srcA = { tex: createTexture(gl), w: 1, h: 1, mirror: false, el: null };
    this.srcB = { tex: createTexture(gl), w: 1, h: 1, mirror: true, el: null };
    this.mix = 0;

    this.settings = {
      density: 0.6,
      haze: [0.85, 0.905, 0.965], // pale sky blue
      life: 195, // seconds: crisp for ~1 min, fogs back very slowly (9% at 2 min, 35% at 2:30), gone at ~3:15
      regrow: 1 / 50, // peak re-fog rate (reached at the end of life)
      diffuse: 0.04,
    };

    this.time = 0;
    this.frameNo = 0;
    this.steam = -1;
    this.sweep = -1;
    this.fade = 1;
    this.breath = new Float32Array(12);
    this.breathCount = 0;
    this.drips = new Float32Array(128);
    this.dripCount = 0;
    this.cursors = new Float32Array(16);
    this.cursorCount = 0;

    this.mask = null;
    this.resize();
  }

  /* ---------- sizing ---------- */

  resize() {
    const gl = this.gl;
    const cssW = Math.max(1, this.canvas.clientWidth);
    const cssH = Math.max(1, this.canvas.clientHeight);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cssW * cssH * dpr * dpr > 4.2e6) dpr = Math.sqrt(4.2e6 / (cssW * cssH));
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);

    // mask at ~1 texel per css px (capped)
    let ms = 1;
    if (cssW * cssH > 2.4e6) ms = Math.sqrt(2.4e6 / (cssW * cssH));
    this.ms = ms;
    const mw = Math.max(2, Math.round(cssW * ms));
    const mh = Math.max(2, Math.round(cssH * ms));

    const old = this.mask;
    let half = this.wantHalf;
    let a = createTarget(gl, mw, mh, { half });
    let b = a && createTarget(gl, mw, mh, { half });
    if (!a || !b) {
      half = false;
      deleteTarget(gl, a);
      a = createTarget(gl, mw, mh);
      b = createTarget(gl, mw, mh);
    }
    this.halfMask = half;
    for (const t of [a, b]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
      gl.viewport(0, 0, mw, mh);
      gl.clearColor(1, 1, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    if (old) {
      // carry the current fog over, stretched to the new size
      gl.bindFramebuffer(gl.FRAMEBUFFER, a.fb);
      gl.useProgram(this.p.copy.prog);
      this._bindTex(0, old.a.tex, this.p.copy.u.u_tex);
      this._tri();
      deleteTarget(gl, old.a);
      deleteTarget(gl, old.b);
    }
    this.mask = { a, b };

    for (const k of ['b8a', 'b8b', 'mid', 'b32a', 'b32b', 'wide']) deleteTarget(gl, this[k]);
    // blur buffers are sized relative to the screen, so the fog looks the same on a phone and a 4K monitor
    const bs = 240 / Math.max(cssW, cssH);
    const w8 = Math.max(4, Math.ceil(cssW * bs)), h8 = Math.max(4, Math.ceil(cssH * bs));
    const w32 = Math.max(2, Math.ceil(w8 / 4)), h32 = Math.max(2, Math.ceil(h8 / 4));
    this.b8a = createTarget(gl, w8, h8);
    this.b8b = createTarget(gl, w8, h8);
    this.mid = createTarget(gl, w8, h8);
    this.b32a = createTarget(gl, w32, h32);
    this.b32b = createTarget(gl, w32, h32);
    this.wide = createTarget(gl, w32, h32);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /* ---------- sources ---------- */

  setSourceA(el) {
    this.srcA.el = el;
    this._upload(this.srcA, el);
  }
  refreshSourceA() {
    if (this.srcA.el) this._upload(this.srcA, this.srcA.el);
  }
  setCamera(video, mirror = true) {
    this.srcB.el = video;
    this.srcB.mirror = mirror;
  }

  _upload(src, el) {
    const gl = this.gl;
    const w = el.videoWidth || el.width;
    const h = el.videoHeight || el.height;
    if (!w || !h) return;
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (w !== src.w || h !== src.h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, el);
      src.w = w;
      src.h = h;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, el);
    }
  }

  coverXf(src) {
    const sA = this.cssW / this.cssH;
    const vA = src.w / src.h;
    const sx = sA > vA ? 1 : sA / vA;
    const sy = sA > vA ? vA / sA : 1;
    return [sx, sy, src.mirror ? 1 : 0, 0];
  }

  /** Map a normalized camera coordinate (0..1, un-mirrored, top-left) to CSS px. */
  cameraToScreen(nx, ny) {
    const [sx, sy] = this.coverXf(this.srcB);
    const mx = this.srcB.mirror ? 1 - nx : nx;
    return [((mx - 0.5) / sx + 0.5) * this.cssW, ((ny - 0.5) / sy + 0.5) * this.cssH];
  }

  /* ---------- stamps (css px) ---------- */

  ellipse(x, y, ra, rb, angle, strength = 1, age = 0) {
    if (this.ellCount >= MAX_ELL) return;
    const m = this.ms;
    const o = this.ellCount++ * 7;
    const d = this.ellData;
    d[o] = x * m;
    d[o + 1] = y * m;
    d[o + 2] = ra * m;
    d[o + 3] = rb * m;
    d[o + 4] = angle;
    d[o + 5] = strength;
    d[o + 6] = age;
  }

  capsule(ax, ay, bx, by, radius, soft, strength, kind = 0) {
    if (this.capCount >= MAX_CAP) return;
    const m = this.ms;
    const o = this.capCount++ * 8;
    const d = this.capData;
    d[o] = ax * m;
    d[o + 1] = ay * m;
    d[o + 2] = bx * m;
    d[o + 3] = by * m;
    d[o + 4] = radius * m;
    d[o + 5] = soft * m;
    d[o + 6] = strength;
    d[o + 7] = kind;
  }

  /* ---------- per-frame inputs ---------- */

  setBreath(list) {
    // list of {x, y (css), radius (fraction of screen height), rate}
    this.breathCount = Math.min(3, list.length);
    for (let i = 0; i < this.breathCount; i++) {
      const b = list[i];
      this.breath.set([b.x / this.cssW, 1 - b.y / this.cssH, b.radius, b.rate], i * 4);
    }
  }

  setDrips(list) {
    this.dripCount = Math.min(32, list.length);
    for (let i = 0; i < this.dripCount; i++) {
      const d = list[i];
      this.drips.set([d.x, d.y, d.r, d.stretch], i * 4);
    }
  }

  setCursors(list) {
    this.cursorCount = Math.min(4, list.length);
    for (let i = 0; i < this.cursorCount; i++) {
      const c = list[i];
      this.cursors.set([c.x, c.y, c.mode, c.size], i * 4);
    }
  }

  /* ---------- frame ---------- */

  render(dt) {
    const gl = this.gl;
    this.time += dt;
    this.frameNo++;

    const cam = this.srcB.el;
    if (cam && cam.readyState >= 2 && this.mix > 0) this._upload(this.srcB, cam);

    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.triVAO);

    // 1. the view through the fog: two blur radii for a long, natural scattering tail
    const down = this.p.down;
    gl.useProgram(down.prog);
    this._sources(down.u);
    this._target(this.b8a);
    gl.uniform2f(down.u.u_step, 0.25 / this.b8a.w, 0.25 / this.b8a.h);
    this._tri();
    this._blurPass(this.b8a, this.b8b, 1, 0, 1.0);
    this._blurPass(this.b8b, this.b8a, 0, 1, 1.0);
    this._blurPass(this.b8a, this.b8b, 1, 0, 2.2);
    this._blurPass(this.b8b, this.mid, 0, 1, 2.2);

    const dt2 = this.p.downTex;
    gl.useProgram(dt2.prog);
    this._target(this.b32a);
    this._bindTex(0, this.mid.tex, dt2.u.u_tex);
    gl.uniform2f(dt2.u.u_step, 1 / this.mid.w, 1 / this.mid.h);
    this._tri();
    this._blurPass(this.b32a, this.b32b, 1, 0, 1.5);
    this._blurPass(this.b32b, this.wide, 0, 1, 1.5);

    // 2. fog simulation
    const up = this.p.update;
    const src = this.mask.a, dst = this.mask.b;
    gl.useProgram(up.prog);
    this._target(dst);
    this._bindTex(0, src.tex, up.u.u_mask);
    gl.uniform2f(up.u.u_texel, 1 / src.w, 1 / src.h);
    gl.uniform1f(up.u.u_dt, dt);
    gl.uniform1f(up.u.u_time, this.time);
    gl.uniform1f(up.u.u_frame, this.frameNo % 100000);
    gl.uniform1f(up.u.u_aspect, this.cssW / this.cssH);
    gl.uniform1f(up.u.u_ageRate, 1 / this.settings.life);
    gl.uniform1f(up.u.u_regrow, this.settings.regrow);
    gl.uniform1f(up.u.u_diffuse, this.settings.diffuse);
    gl.uniform1f(up.u.u_dither, this.halfMask ? 1 / 1400 : 1 / 255);
    gl.uniform4fv(up.u.u_breath, this.breath);
    gl.uniform1i(up.u.u_breathCount, this.breathCount);
    gl.uniform1f(up.u.u_steam, this.steam);
    gl.uniform1f(up.u.u_sweep, this.sweep);
    this._tri();
    this.mask = { a: dst, b: src };

    // 3. wipes
    gl.enable(gl.BLEND);
    if (this.capCount) {
      const pc = this.p.capsule;
      gl.useProgram(pc.prog);
      gl.uniform2f(pc.u.u_res, dst.w, dst.h);
      gl.uniform1f(pc.u.u_pxScale, this.ms);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
      gl.bindVertexArray(this.capVAO);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.capBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.capData, 0, this.capCount * 8);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.capCount);
      this.capCount = 0;
    }
    if (this.ellCount) {
      const pe = this.p.ellipse;
      gl.useProgram(pe.prog);
      gl.uniform2f(pe.u.u_res, dst.w, dst.h);
      gl.blendEquation(gl.MIN);
      gl.bindVertexArray(this.ellVAO);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.ellBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.ellData, 0, this.ellCount * 7);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.ellCount);
      this.ellCount = 0;
    }
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);

    // 4. composite
    const c = this.p.composite;
    gl.bindVertexArray(this.triVAO);
    gl.useProgram(c.prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this._sources(c.u);
    this._bindTex(2, this.mid.tex, c.u.u_blurMid);
    this._bindTex(3, this.wide.tex, c.u.u_blurWide);
    this._bindTex(4, this.mask.a.tex, c.u.u_mask);
    gl.uniform2f(c.u.u_css, this.cssW, this.cssH);
    gl.uniform1f(c.u.u_dpr, this.dpr);
    gl.uniform1f(c.u.u_density, this.settings.density);
    gl.uniform3fv(c.u.u_haze, this.settings.haze);
    gl.uniform1f(c.u.u_frame, this.frameNo % 100000);
    gl.uniform4fv(c.u.u_drips, this.drips);
    gl.uniform1i(c.u.u_dripCount, this.dripCount);
    gl.uniform4fv(c.u.u_cursors, this.cursors);
    gl.uniform1i(c.u.u_cursorCount, this.cursorCount);
    gl.uniform1f(c.u.u_fade, this.fade);
    this._tri();
    gl.bindVertexArray(null);
  }

  /* ---------- helpers ---------- */

  _sources(u) {
    const gl = this.gl;
    this._bindTex(0, this.srcA.tex, u.u_srcA);
    this._bindTex(1, this.srcB.tex, u.u_srcB);
    gl.uniform4fv(u.u_xfA, this.coverXf(this.srcA));
    gl.uniform4fv(u.u_xfB, this.coverXf(this.srcB));
    gl.uniform1f(u.u_mix, this.srcB.w > 1 ? this.mix : 0);
  }

  _blurPass(from, to, dx, dy, spread) {
    const gl = this.gl;
    const b = this.p.blur;
    gl.useProgram(b.prog);
    this._target(to);
    this._bindTex(0, from.tex, b.u.u_tex);
    gl.uniform2f(b.u.u_dir, (dx * spread) / from.w, (dy * spread) / from.h);
    this._tri();
  }

  _target(t) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, t.w, t.h);
  }

  _bindTex(unit, tex, loc) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (loc) gl.uniform1i(loc, unit);
  }

  _tri() {
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }
}
