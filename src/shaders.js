// All GLSL for mist. Every pass works in "gamma" space except the fog mix,
// which is done in approximate linear light so the haze scatters brightly like real condensation.

const COMMON = /* glsl */ `
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 hash3(vec2 p, float s) {
  ivec2 ip = ivec2(floor(p)) + 65536;
  uvec3 u = pcg3d(uvec3(uint(ip.x), uint(ip.y), uint(int(s) + 4096)));
  return vec3(u) * (1.0 / 4294967295.0);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash3(i, 7.0).x, b = hash3(i + vec2(1, 0), 7.0).x;
  float c = hash3(i + vec2(0, 1), 7.0).x, d = hash3(i + vec2(1, 1), 7.0).x;
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
`;

export const FULLSCREEN_VS = /* glsl */ `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// Shared by the composite and the blur downsample: two sources (synthetic room / camera)
// with object-fit: cover transforms, cross-faded.
const SOURCES = /* glsl */ `
uniform sampler2D u_srcA;
uniform sampler2D u_srcB;
uniform vec4 u_xfA;   // xy: cover scale, z: mirror
uniform vec4 u_xfB;
uniform float u_mix;  // 0 = A, 1 = B
vec2 srcUV(vec2 uv, vec4 xf) {
  vec2 v = (uv - 0.5) * xf.xy + 0.5;
  if (xf.z > 0.5) v.x = 1.0 - v.x;
  v.y = 1.0 - v.y;
  return v;
}
vec3 sharpAt(vec2 uv) {
  if (u_mix >= 0.999) return texture(u_srcB, srcUV(uv, u_xfB)).rgb;
  vec3 a = texture(u_srcA, srcUV(uv, u_xfA)).rgb;
  if (u_mix <= 0.001) return a;
  return mix(a, texture(u_srcB, srcUV(uv, u_xfB)).rgb, u_mix);
}
`;

export const DOWN_SRC_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
${SOURCES}
uniform vec2 u_step;
void main() {
  vec3 c = vec3(0.0);
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++)
      c += sharpAt(v_uv + (vec2(i, j) - 1.5) * u_step);
  o = vec4(c / 16.0, 1.0);
}`;

export const DOWN_TEX_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_step;
void main() {
  vec3 c = vec3(0.0);
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++)
      c += texture(u_tex, v_uv + (vec2(i, j) - 1.5) * u_step).rgb;
  o = vec4(c / 16.0, 1.0);
}`;

export const BLUR_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_dir;
void main() {
  vec3 c = texture(u_tex, v_uv).rgb * 0.2270270270;
  c += (texture(u_tex, v_uv + u_dir * 1.3846153846).rgb + texture(u_tex, v_uv - u_dir * 1.3846153846).rgb) * 0.3162162162;
  c += (texture(u_tex, v_uv + u_dir * 3.2307692308).rgb + texture(u_tex, v_uv - u_dir * 3.2307692308).rgb) * 0.0702702703;
  o = vec4(c, 1.0);
}`;

// Fog mask simulation. R = fog amount (1 = fogged), G = age since last wiped (0 fresh .. 1 old).
export const MASK_UPDATE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_mask;
uniform vec2 u_texel;
uniform float u_dt, u_time, u_frame, u_aspect;
uniform float u_ageRate, u_regrow, u_diffuse, u_dither;
uniform vec4 u_breath[3];
uniform int u_breathCount;
uniform float u_steam;
uniform float u_sweep;
${COMMON}
void main() {
  vec4 m = texture(u_mask, v_uv);
  float f = m.r, age = m.g;
  vec4 a = texture(u_mask, v_uv + vec2(u_texel.x, 0.0));
  vec4 b = texture(u_mask, v_uv - vec2(u_texel.x, 0.0));
  vec4 c = texture(u_mask, v_uv + vec2(0.0, u_texel.y));
  vec4 d = texture(u_mask, v_uv - vec2(0.0, u_texel.y));
  float nAvg = (a.r + b.r + c.r + d.r) * 0.25;
  float nAge = min(min(a.g, b.g), min(c.g, d.g));

  // Re-condensation: fresh wipes stay crisp, old ones soften at the edges and haze back over.
  // age 0..1 spans the life of a wipe (~3 min). Nothing for the first third (~1 min), then the
  // fog creeps back very slowly, gathering pace, softening edges as it goes.
  float old = smoothstep(0.3, 1.0, min(age, nAge));
  f = mix(f, nAvg, u_diffuse * old);
  float back = smoothstep(0.3, 1.0, age);
  f += u_regrow * u_dt * back * (0.3 + 0.7 * back);
  age += u_ageRate * u_dt;

  // Breath: soft blooms with a cloudy, uneven edge.
  for (int i = 0; i < 3; i++) {
    if (i >= u_breathCount) break;
    vec4 B = u_breath[i];
    vec2 dd = (v_uv - B.xy) * vec2(u_aspect, 1.0);
    float dist = length(dd);
    float warp = fbm(dd * 6.0 + vec2(u_time * 0.35, -u_time * 0.2) + B.xy * 11.0);
    float r = max(B.z * (0.7 + 0.6 * warp), 1e-3);
    float amt = exp(-(dist * dist) / (r * r) * 2.2);
    f += B.w * u_dt * amt * (1.04 - f);
  }

  // Steam rising from the bottom (intro / fog-all).
  if (u_steam > -0.5) {
    float nf = (fbm(vec2(v_uv.x * 4.0, u_time * 0.5)) - 0.5) * 0.22
             + (fbm(v_uv * vec2(10.0, 5.0) + u_time * 0.8) - 0.5) * 0.08;
    float fill = smoothstep(u_steam + 0.04, u_steam - 0.1, v_uv.y + nf);
    f = max(f, fill);
  }

  // Squeegee sweep (clear-all), left to right.
  if (u_sweep > -0.5) {
    float wob = (vnoise(vec2(v_uv.y * 30.0, 1.0)) - 0.5) * 0.006 + sin(v_uv.y * 3.0) * 0.012;
    float clr = smoothstep(u_sweep + 0.003, u_sweep - 0.003, v_uv.x + wob);
    f = min(f, 1.0 - clr);
    age = mix(age, 0.0, step(0.5, clr));
  }

  vec3 h = hash3(gl_FragCoord.xy, u_frame);
  f += (h.x - 0.5) * u_dither;
  age += (h.y - 0.5) * u_dither;
  o = vec4(clamp(f, 0.0, 1.0), clamp(age, 0.0, 1.0), 0.0, 1.0);
}`;

// Calligraphy nib / drip trail stamps: instanced rotated ellipses, written with MIN blending.
export const ELLIPSE_VS = /* glsl */ `#version 300 es
in vec2 a_corner;
in vec4 a_ell;   // cx, cy, ra, rb (mask px)
in vec3 a_ang;   // angle (rad), strength, age to give the wiped glass (0 = fresh)
uniform vec2 u_res;
out vec2 v_local;
flat out vec2 v_axes;
flat out float v_str;
flat out float v_age;
void main() {
  vec2 ext = a_ell.zw + 1.5;
  vec2 local = a_corner * ext;
  float c = cos(a_ang.x), s = sin(a_ang.x);
  vec2 p = a_ell.xy + vec2(c * local.x - s * local.y, s * local.x + c * local.y);
  v_local = local;
  v_axes = max(a_ell.zw, vec2(0.75));
  v_str = a_ang.y;
  v_age = a_ang.z;
  gl_Position = vec4(p.x / u_res.x * 2.0 - 1.0, 1.0 - p.y / u_res.y * 2.0, 0.0, 1.0);
}`;

export const ELLIPSE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_local;
flat in vec2 v_axes;
flat in float v_str;
flat in float v_age;
out vec4 o;
void main() {
  vec2 ab = v_axes;
  float k0 = length(v_local / ab);
  float k1 = length(v_local / (ab * ab));
  float d = k0 * (k0 - 1.0) / max(k1, 1e-5);
  float cov = clamp(0.6 - d * 0.85, 0.0, 1.0) * v_str;
  if (cov <= 0.002) discard;
  o = vec4(1.0 - cov, cov > 0.05 ? v_age : 1.0, 1.0, 1.0);
}`;

// Fist smears and palm prints: instanced capsules, written with multiplicative blending
// so a hand held in place keeps clearing until the glass is dry.
export const CAPSULE_VS = /* glsl */ `#version 300 es
in vec2 a_corner;
in vec4 a_seg;  // ax, ay, bx, by (mask px)
in vec4 a_par;  // radius, soft, strength, kind (0 smear, 1 print)
uniform vec2 u_res;
out vec2 v_p;
flat out vec4 v_seg;
flat out vec4 v_par;
void main() {
  vec2 a = a_seg.xy, b = a_seg.zw;
  vec2 dir = b - a;
  float len = length(dir);
  vec2 t = len > 1e-3 ? dir / len : vec2(1.0, 0.0);
  vec2 n = vec2(-t.y, t.x);
  float ext = a_par.x + a_par.y + 1.5;
  float along = a_corner.x < 0.0 ? -ext : len + ext;
  vec2 p = a + t * along + n * (a_corner.y * ext);
  v_p = p; v_seg = a_seg; v_par = a_par;
  gl_Position = vec4(p.x / u_res.x * 2.0 - 1.0, 1.0 - p.y / u_res.y * 2.0, 0.0, 1.0);
}`;

export const CAPSULE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_p;
flat in vec4 v_seg;
flat in vec4 v_par;
out vec4 o;
uniform float u_pxScale; // mask px per css px
${COMMON}
void main() {
  vec2 a = v_seg.xy, b = v_seg.zw;
  vec2 pa = v_p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  float d = length(pa - ba * h) - v_par.x;
  float soft = max(v_par.y, 0.5);
  float cov = 1.0 - smoothstep(-soft, soft * 0.3 + 0.6, d);
  float s = v_par.z * cov;
  vec2 pc = v_p / u_pxScale;
  if (v_par.w > 0.5) {
    // skin leaves an uneven print before it fully clears
    float n = vnoise(pc * 0.11) * 0.6 + vnoise(pc * 0.42 + 9.0) * 0.4;
    s *= mix(0.15, 1.0, smoothstep(0.2, 0.7, n));
  } else {
    // a wiping fist drags streaks along its path
    vec2 t = dot(ba, ba) > 1e-3 ? normalize(ba) : vec2(1.0, 0.0);
    vec2 q = vec2(dot(pc, t) * 0.015, dot(pc, vec2(-t.y, t.x)) * 0.32);
    s *= mix(0.55, 1.0, vnoise(q));
  }
  if (s <= 0.001) discard;
  o = vec4(1.0 - s, cov > 0.3 ? 0.0 : 1.0, 1.0, 1.0);
}`;

export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
${SOURCES}
uniform sampler2D u_blurMid;
uniform sampler2D u_blurWide;
uniform sampler2D u_mask;
uniform vec2 u_css;
uniform float u_dpr;
uniform float u_density;
uniform vec3 u_haze;
uniform float u_frame;
uniform vec4 u_drips[32];
uniform int u_dripCount;
uniform vec4 u_cursors[4];  // xy css (top-left origin), z mode (1 pen, 2 hover), w size
uniform int u_cursorCount;
uniform float u_fade;       // global fade from black (intro)
${COMMON}

vec4 cubicW(float v) {
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
  vec4 s = n * n * n;
  float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x;
  return vec4(x, y, z, 6.0 - x - y - z) * (1.0 / 6.0);
}
vec3 texBicubic(sampler2D t, vec2 uv) {
  vec2 res = vec2(textureSize(t, 0));
  vec2 inv = 1.0 / res;
  uv = uv * res - 0.5;
  vec2 fxy = fract(uv);
  uv -= fxy;
  vec4 xc = cubicW(fxy.x), yc = cubicW(fxy.y);
  vec4 c = uv.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
  vec4 off = (c + vec4(xc.yw, yc.yw) / s) * inv.xxyy;
  vec3 s0 = texture(t, off.xz).rgb, s1 = texture(t, off.yz).rgb;
  vec3 s2 = texture(t, off.xw).rgb, s3 = texture(t, off.yw).rgb;
  float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
  return mix(mix(s3, s2, sx), mix(s1, s0, sx), sy);
}

float maskAt(vec2 uv) { return texture(u_mask, uv).r; }

// A water bead acting as a tiny lens: shows a flipped, magnified view of the scene,
// dark refraction rim, sharp window highlight.
vec3 bead(vec3 under, vec2 uv, vec2 d, float rCss, float m, float clarity) {
  if (m <= 0.0) return under;
  float l = length(d);
  vec3 seen = sharpAt(uv - d * rCss * 1.8 / u_css);
  vec3 body = mix(under, seen * 0.94 + 0.02, clarity);
  // the dark refraction ring only reads on bigger drops; tiny beads are mostly light
  float ring = smoothstep(0.6, 1.0, l) * mix(0.06, 0.3, smoothstep(2.0, 6.0, rCss));
  body *= 1.0 - ring;
  vec2 h1 = d - vec2(-0.3, 0.34);
  body += exp(-dot(h1, h1) * 26.0) * mix(0.18, 0.45, smoothstep(2.0, 6.0, rCss));
  vec2 h2 = d - vec2(0.25, -0.55);
  body += exp(-dot(h2, h2) * 22.0) * 0.1;
  return mix(under, body, m);
}

void main() {
  vec2 uv = v_uv;
  vec2 p = gl_FragCoord.xy / u_dpr;           // css px, y up
  vec2 pt = vec2(p.x, u_css.y - p.y);          // css px, y down
  vec2 px = 1.0 / u_css;                       // one css px in uv

  vec3 sharp = sharpAt(uv);
  vec3 bm = texBicubic(u_blurMid, uv);
  vec3 bw = texBicubic(u_blurWide, uv);
  vec3 diffuse = mix(bm, bw, 0.4);
  // light scattered by condensation loses most of its colour and picks up the cool cast of the haze
  float lum = dot(diffuse, vec3(0.299, 0.587, 0.114));
  diffuse = mix(vec3(lum), diffuse, 0.4) * vec3(0.93, 0.985, 1.05);

  // Condensation scatters light: low contrast, lifted, cool white. Mostly a gamma-space
  // mix (keeps your silhouette readable through it, like real fog), a touch of linear for glow.
  vec3 fogG = mix(diffuse, u_haze, u_density);
  vec3 fogL = sqrt(mix(diffuse * diffuse, u_haze * u_haze, u_density));
  vec3 fogCol = mix(fogG, fogL, 0.15);
  // faint large-scale unevenness so the fog never looks like a flat filter
  float cloud = fbm(p * 0.004 + 3.1) - 0.5;
  fogCol *= 1.0 + cloud * 0.05;

  float f = maskAt(uv);

  // Neighbourhood of the mask: where the glass changes from wet to wiped.
  float mn = f, mx = f;
  for (int i = 0; i < 8; i++) {
    float an = float(i) * 0.785398;
    vec2 dir = vec2(cos(an), sin(an));
    float s1 = maskAt(uv + dir * 3.5 * px);
    float s2 = maskAt(uv + dir * 8.0 * px);
    mn = min(mn, min(s1, s2));
    mx = max(mx, max(s1, s2));
  }
  float edge = smoothstep(0.2, 0.8, mx - mn);
  float gx = maskAt(uv + vec2(1.2, 0.0) * px) - maskAt(uv - vec2(1.2, 0.0) * px);
  float gy = maskAt(uv + vec2(0.0, 1.2) * px) - maskAt(uv - vec2(0.0, 1.2) * px);
  float grad = length(vec2(gx, gy));

  // Fine condensation: millions of micro-droplets read as a soft grain.
  {
    float cell = 3.0;
    vec2 g = p / cell;
    vec3 h = hash3(g, 1.0);
    float r = mix(0.16, 0.44, h.z * h.z);
    vec2 c = (h.xy - 0.5) * (1.0 - 2.0 * r);
    vec2 d = (fract(g) - 0.5 - c) / r;
    float l = length(d);
    float m = 1.0 - smoothstep(0.7, 1.0, l);
    float shade = 1.0 - smoothstep(0.3, 1.0, l) * 0.05 + exp(-dot(d - vec2(-0.3, 0.35), d - vec2(-0.3, 0.35)) * 14.0) * 0.035;
    fogCol = mix(fogCol, fogCol * shade, m * 0.9);
  }

  float fv = smoothstep(0.0, 1.0, f);
  vec3 col = mix(sharp, fogCol, fv);

  // Wet edge: the meniscus where the wipe stops.
  float lip = smoothstep(0.08, 0.5, grad);
  col = mix(col, col * 0.93, lip * (1.0 - f) * 0.5);
  col += lip * f * 0.04;

  // Beads of pushed water collect along wiped edges, on the wet side.
  if (edge > 0.02) {
    float cell = 7.0;
    vec2 g = p / cell;
    vec3 h = hash3(g, 3.0);
    vec3 h2 = hash3(g, 5.0);
    float r = mix(0.16, 0.42, h.z * h.z);
    vec2 c = (h.xy - 0.5) * (1.0 - 2.0 * r);
    vec2 centerPx = (floor(g) + 0.5 + c) * cell;
    float fc = maskAt(vec2(centerPx.x, centerPx.y) / u_css);
    vec2 d = (fract(g) - 0.5 - c) / r;
    float present = step(h2.x, edge * 0.24) * smoothstep(0.35, 0.85, fc);
    float m = (1.0 - smoothstep(0.7, 1.0, length(d))) * present * 0.85;
    col = bead(col, uv, d, r * cell, m, 0.45);
  }

  // Drips running down the glass.
  for (int i = 0; i < 32; i++) {
    if (i >= u_dripCount) break;
    vec4 D = u_drips[i];
    vec2 q = (pt - D.xy) / D.z;
    if (q.y < 0.0) q.y /= D.w;          // tail stretches upward while it runs
    if (dot(q, q) > 2.0) continue;
    float m = 1.0 - smoothstep(0.78, 1.0, length(q));
    col = bead(col, uv, vec2(q.x, -q.y), D.z, m, 0.92);
  }

  // Cursors: a tiny sparkle on the writing fingertip, a ring when just hovering.
  for (int i = 0; i < 4; i++) {
    if (i >= u_cursorCount) break;
    vec4 C = u_cursors[i];
    vec2 cd = (pt - C.xy) / C.w;
    float l = length(cd);
    if (l > 3.0) continue;
    if (C.z < 1.5) {
      col *= 1.0 - 0.16 * exp(-l * l * 2.5);
      float arms = clamp(1.0 - abs(cd.x * cd.y) * 55.0 - l * 0.85, 0.0, 1.0);
      float star = arms * arms * arms + exp(-l * l * 40.0) * 0.8;
      col = mix(col, vec3(1.0), clamp(star, 0.0, 1.0));
    } else {
      float ring = 1.0 - smoothstep(0.05, 0.16, abs(l - 1.0));
      float shadow = 1.0 - smoothstep(0.0, 0.35, abs(l - 1.08));
      col = mix(col, col * 0.75, shadow * 0.35);
      col = mix(col, vec3(1.0), ring * 0.85);
    }
  }

  // Grain to keep gradients clean.
  col += (hash3(gl_FragCoord.xy, u_frame).x - 0.5) * (1.6 / 255.0);
  o = vec4(col * u_fade, 1.0);
}`;
