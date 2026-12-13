// Turns tracked hands into glass contact:
//   point (index only)        -> write
//   fist                      -> wipe a broad, streaky path
//   open palm held still      -> press a handprint (move slowly to smear it)
//   anything else             -> hover ring at the fingertip
import { PointFilter, Stroke } from './pen.js';

const FINGERS = [
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
];
const HOLDBACK = 2; // tracked frames kept uncommitted, so the curl-up when you stop writing never draws

const sub = (a, b) => [a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0)];
const len = (v) => Math.hypot(v[0], v[1], v[2]);
const dotn = (a, b) => (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / ((len(a) * len(b)) || 1);

/** Per-finger state from 3D world landmarks (metres, rotation independent). */
function fingerState(w, [m, p, d, t]) {
  const straight = (dotn(sub(w[p], w[m]), sub(w[d], w[p])) + dotn(sub(w[d], w[p]), sub(w[t], w[d]))) / 2;
  const reach = len(sub(w[t], w[0])) / (len(sub(w[m], w[0])) || 1);
  const ext = straight > 0.7 && reach > 1.42;
  const curl = straight < 0.35 || reach < 1.22;
  return { ext, curl, reach };
}

export function classify(world) {
  const f = FINGERS.map((ch) => fingerState(world, ch));
  const nExt = f.filter((s) => s.ext).length;
  // Pointing: index straight, the others not — tightly curled or just loosely bent,
  // as long as the index clearly reaches past them.
  const others = [f[1], f[2], f[3]];
  const lead = f[0].reach - Math.max(f[1].reach, f[2].reach);
  if (f[0].ext && others.every((s) => !s.ext) && (f[1].curl || f[2].curl || lead > 0.3)) return 'point';
  if (nExt >= 4) return 'open';
  if (f.every((s) => s.curl)) return 'fist';
  return 'other';
}

class HandState {
  constructor() {
    this.pose = 'none';
    this.cand = 'none';
    this.candN = 0;
    this.tipF = new PointFilter(1.7, 0.004);
    this.palmF = new PointFilter(2.5, 0.006);
    this.stroke = null;
    this.pending = [];
    this.tip = null;
    this.palm = null;
    this.prevFist = null;
    this.still = 0;
    this.pressed = false;
    this.lastT = 0;
  }
}

export class HandController {
  constructor(fog, drips, { onFirstStroke } = {}) {
    this.fog = fog;
    this.drips = drips;
    this.states = new Map();
    this.onFirstStroke = onFirstStroke;
    this.cursorList = [];
  }

  update(frame) {
    const fog = this.fog;
    const seen = new Set();
    this.cursorList = [];
    for (const h of frame.hands) {
      seen.add(h.key);
      let st = this.states.get(h.key);
      if (!st) {
        st = new HandState();
        this.states.set(h.key, st);
      }
      const dt = st.lastT ? Math.min(0.1, frame.t - st.lastT) : 1 / 30;
      st.lastT = frame.t;
      this._debounce(st, classify(h.world));

      const lm = h.lm;
      const scr = (i) => fog.cameraToScreen(lm[i].x, lm[i].y);
      const [tx, ty] = scr(8);
      st.tip = st.tipF.filter(tx, ty, frame.t);
      const pts = [0, 5, 9, 13, 17].map(scr);
      const cx = pts.reduce((s, p) => s + p[0], 0) / 5;
      const cy = pts.reduce((s, p) => s + p[1], 0) / 5;
      const prevPalm = st.palm;
      st.palm = st.palmF.filter(cx, cy, frame.t);
      const palmW = Math.hypot(pts[1][0] - pts[4][0], pts[1][1] - pts[4][1]);
      const palmSpeed = prevPalm ? Math.hypot(st.palm[0] - prevPalm[0], st.palm[1] - prevPalm[1]) / dt : 0;

      // writing
      if (st.pose === 'point') {
        if (!st.stroke) {
          st.stroke = new Stroke(fog);
          st.pending = [];
          this.onFirstStroke?.();
        }
        st.pending.push([st.tip[0], st.tip[1], frame.t]);
        while (st.pending.length > HOLDBACK) {
          const [x, y, t] = st.pending.shift();
          st.stroke.add(x, y, t);
        }
        this.cursorList.push({ x: st.tip[0], y: st.tip[1], mode: 1, size: 10 });
      } else if (st.stroke) {
        this._endStroke(st);
      }

      // fist wipe
      if (st.pose === 'fist') {
        const r = Math.max(26, palmW * 0.78);
        const c = [st.palm[0], st.palm[1] + palmW * 0.08];
        const from = st.prevFist || c;
        const s = 1 - Math.exp(-dt / 0.05);
        fog.capsule(from[0], from[1], c[0], c[1], r, r * 0.28, s, 0);
        this.drips.onWipe(c[0], c[1], r, Math.hypot(c[0] - from[0], c[1] - from[1]));
        st.prevFist = c;
        this.onFirstStroke?.();
      } else {
        st.prevFist = null;
      }

      // palm print
      if (st.pose === 'open') {
        st.still = palmSpeed < 150 ? st.still + dt : palmSpeed > 520 ? 0 : st.still;
        if (!st.pressed && st.still > 0.5) st.pressed = true;
        if (st.pressed && palmSpeed > 700) this._release(st, lm);
        if (st.pressed) this._print(lm, palmW, 1 - Math.exp(-dt / 0.22));
      } else if (st.pressed) {
        this._release(st, lm);
      } else {
        st.still = 0;
      }

      if (st.pose !== 'point' && st.pose !== 'fist' && !st.pressed) {
        this.cursorList.push({ x: st.tip[0], y: st.tip[1], mode: 2, size: 9 });
      }
    }

    for (const [key, st] of this.states) {
      if (seen.has(key)) continue;
      if (st.stroke) this._endStroke(st);
      this.states.delete(key);
    }
  }

  _debounce(st, pose) {
    if (pose === st.cand) st.candN++;
    else {
      st.cand = pose;
      st.candN = 1;
    }
    const need = st.pose === 'point' && pose !== 'point' ? HOLDBACK : 3;
    if (st.cand !== st.pose && st.candN >= need) st.pose = st.cand;
  }

  _endStroke(st) {
    st.pending = []; // drop the frames where the finger was already curling away
    st.stroke.end();
    this.drips.onStroke(st.stroke);
    st.stroke = null;
  }

  _release(st, lm) {
    st.pressed = false;
    st.still = 0;
    if (Math.random() < 0.45) {
      const f = [8, 12, 16][Math.floor(Math.random() * 3)];
      const [x, y] = this.fog.cameraToScreen(lm[f].x, lm[f].y);
      this.drips.spawn(x, y + 8, 0.9, 0.4);
    }
  }

  _print(lm, palmW, s) {
    const fog = this.fog;
    const P = (i) => fog.cameraToScreen(lm[i].x, lm[i].y);
    const cap = (a, b, r) => {
      const A = P(a), B = P(b);
      fog.capsule(A[0], A[1], B[0], B[1], r, 3, s, 1);
    };
    const fr = palmW * 0.115;
    for (const [m, p, d, t] of FINGERS) {
      const r = m === 17 ? fr * 0.85 : fr;
      cap(m, p, r);
      cap(p, d, r * 0.95);
      cap(d, t, r * 0.88);
    }
    cap(1, 2, fr * 1.15);
    cap(2, 3, fr * 1.05);
    cap(3, 4, fr);
    cap(0, 9, palmW * 0.42);
    cap(0, 13, palmW * 0.36);
    cap(5, 17, palmW * 0.2);
    cap(1, 5, palmW * 0.2);
  }

  cursors() {
    return this.cursorList;
  }

  reset() {
    for (const st of this.states.values()) if (st.stroke) this._endStroke(st);
    this.states.clear();
    this.cursorList = [];
  }
}
