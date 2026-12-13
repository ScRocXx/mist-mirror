// Turns tracked hands into glass contact:
//   point (index only)  -> write with the fingertip
//   open hand           -> wipe with the whole hand (palm + fingers), streaky like real skin on glass
//   fist / anything else -> pen up: a small ring shows where your fingertip is
import { PointFilter, Stroke } from './pen.js';

const FINGERS = [
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
];
const THUMB = [1, 2, 3, 4];
export const HAND_LINKS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];
const HOLD_MS = 75; // fingertip positions wait this long before drawing, so the curl-up when you stop never draws
const LEAVE_MS = 70; // how long a non-pointing shape must last to lift the pen
const ENTER_MS = { point: 35, open: 60 }; // ...and to start writing / wiping (others: 90)
const GRACE = 0.18; // seconds a hand may drop out of tracking without lifting the pen

const sub = (a, b) => [a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0)];
const len = (v) => Math.hypot(v[0], v[1], v[2]);
const dotn = (a, b) => (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / ((len(a) * len(b)) || 1);

/** Per-finger geometry from 3D world landmarks (metres, rotation independent). */
function fingerGeo(w, [m, p, d, t]) {
  const straight = (dotn(sub(w[p], w[m]), sub(w[d], w[p])) + dotn(sub(w[d], w[p]), sub(w[t], w[d]))) / 2;
  const reach = len(sub(w[t], w[0])) / (len(sub(w[m], w[0])) || 1);
  return { straight, reach };
}
const isExt = (g, loose) => (loose ? g.straight > 0.55 && g.reach > 1.3 : g.straight > 0.7 && g.reach > 1.42);
const isCurl = (g) => g.straight < 0.35 || g.reach < 1.22;

/**
 * Pose from landmarks. `prev` adds hysteresis: once you're pointing or wiping it takes
 * a clearer change of hand shape to stop, so noisy frames don't break strokes.
 */
export function classify(world, prev = 'none') {
  const g = FINGERS.map((ch) => fingerGeo(world, ch));
  const nExt = g.filter((x) => isExt(x, prev === 'open')).length;
  if (nExt >= (prev === 'open' ? 3 : 4)) return 'open';

  const lead = g[0].reach - Math.max(g[1].reach, g[2].reach);
  const indexUp = isExt(g[0], prev === 'point');
  const othersDown = !isExt(g[1], false) && !isExt(g[2], false) && !isExt(g[3], false);
  if (indexUp && othersDown && (isCurl(g[1]) || isCurl(g[2]) || lead > (prev === 'point' ? 0.2 : 0.3))) return 'point';

  if (g.every(isCurl)) return 'fist';
  return 'other';
}

class HandState {
  constructor() {
    this.pose = 'none';
    this.raw = 'none';
    this.cand = 'none';
    this.candN = 0;
    this.tipF = new PointFilter(1.1, 0.006);
    this.candT = 0;
    this.hist = []; // recent fingertip positions + raw pose, for backfilling a stroke's start
    this.stroke = null;
    this.pending = [];
    this.pen = null; // lazy-brush pen position
    this.tip = null;
    this.L = null; // 21 landmarks in screen css px
    this.prevWipe = null;
    this.center = null;
    this.lastT = 0;
    this.missing = 0;
  }
}

export class HandController {
  constructor(fog, drips, { onFirstStroke } = {}) {
    this.fog = fog;
    this.drips = drips;
    this.states = [];
    this.onFirstStroke = onFirstStroke;
    this.cursorList = [];
  }

  update(frame) {
    const fog = this.fog;
    const dets = frame.hands.map((h) => {
      const L = h.lm.map((p) => fog.cameraToScreen(p.x, p.y));
      const c = [0, 5, 9, 13, 17].reduce((s, i) => [s[0] + L[i][0] / 5, s[1] + L[i][1] / 5], [0, 0]);
      return { ...h, L, c };
    });

    // Match detections to known hands by position (MediaPipe's left/right labels flicker).
    const maxD = Math.max(180, Math.min(fog.cssW, fog.cssH) * 0.35);
    const pairs = [];
    for (const [di, d] of dets.entries())
      for (const [si, s] of this.states.entries()) {
        const dd = Math.hypot(d.c[0] - s.center[0], d.c[1] - s.center[1]);
        if (dd < maxD) pairs.push([dd, di, si]);
      }
    pairs.sort((a, b) => a[0] - b[0]);
    const takenD = new Set(), takenS = new Set(), match = new Map();
    for (const [, di, si] of pairs) {
      if (takenD.has(di) || takenS.has(si)) continue;
      takenD.add(di);
      takenS.add(si);
      match.set(di, this.states[si]);
    }

    this.cursorList = [];
    const live = [];
    for (const [di, d] of dets.entries()) {
      let st = match.get(di);
      if (!st) st = new HandState();
      this._step(st, d, frame.t);
      live.push(st);
    }
    // hands we didn't see this frame: keep them (and their stroke) for a short grace period
    for (const [si, st] of this.states.entries()) {
      if (takenS.has(si)) continue;
      st.missing = frame.t - st.lastT;
      if (st.missing < GRACE) live.push(st);
      else if (st.stroke) this._endStroke(st);
    }
    this.states = live;
  }

  _step(st, d, t) {
    const fog = this.fog;
    const dt = st.lastT ? Math.min(0.1, Math.max(1 / 120, t - st.lastT)) : 1 / 30;
    const gap = st.missing;
    st.lastT = t;
    st.missing = 0;
    st.L = d.L;
    st.center = d.c;
    st.raw = classify(d.world, st.pose);
    this._debounce(st, st.raw, t);

    const [tx, ty] = d.L[8];
    st.tip = st.tipF.filter(tx, ty, t);
    st.hist.push({ x: st.tip[0], y: st.tip[1], t, raw: st.raw });
    if (st.hist.length > 12) st.hist.shift();
    const palmW = Math.hypot(d.L[5][0] - d.L[17][0], d.L[5][1] - d.L[17][1]);

    // writing
    if (st.pose === 'point') {
      if (st.stroke && gap > 0) {
        // came back after a dropout: carry on the same stroke unless the finger jumped far
        const last = st.stroke.pts[st.stroke.pts.length - 1];
        if (last && Math.hypot(st.tip[0] - last.x, st.tip[1] - last.y) > palmW * 2.5) this._endStroke(st);
      }
      if (!st.stroke) {
        st.stroke = new Stroke(fog);
        // backfill: start where the finger was when it began pointing, not where the debounce noticed
        let i = st.hist.length - 1;
        while (i > 0 && st.hist[i - 1].raw === 'point' && t - st.hist[i - 1].t < 0.15) i--;
        st.pending = st.hist.slice(i).map((h) => [h.x, h.y, h.t]);
        st.pen = null;
        this.onFirstStroke?.();
      } else {
        st.pending.push([st.tip[0], st.tip[1], t]);
      }
      // the stroke draws a short moment behind the finger, through a lazy-brush stabilizer:
      // the pen hangs on a short string from your fingertip, so tremor never reaches the glass
      const rope = Math.max(3, Math.min(fog.cssW, fog.cssH) * 0.0055);
      while (st.pending.length && t - st.pending[0][2] >= HOLD_MS / 1000) {
        const [x, y, pt] = st.pending.shift();
        if (!st.pen) st.pen = [x, y];
        else {
          const dx = x - st.pen[0], dy = y - st.pen[1], dd = Math.hypot(dx, dy);
          if (dd > rope) {
            const k = (dd - rope) / dd;
            st.pen = [st.pen[0] + dx * k, st.pen[1] + dy * k];
          }
        }
        st.stroke.add(st.pen[0], st.pen[1], pt);
      }
      this.cursorList.push({ x: st.tip[0], y: st.tip[1], mode: 1, size: 10 });
    } else if (st.stroke) {
      this._endStroke(st);
    }

    // wiping with an open hand
    if (st.pose === 'open') {
      this._wipe(st, d.L, palmW, dt);
      this.onFirstStroke?.();
    } else {
      st.prevWipe = null;
      if (st.pose !== 'point') {
        // in a fist the fingertip is curled away; show where it will be when you point again
        let [cx, cy] = st.tip;
        if (st.pose === 'fist') {
          const a5 = d.L[5], a6 = d.L[6];
          cx = a6[0] + (a6[0] - a5[0]) * 1.5;
          cy = a6[1] + (a6[1] - a5[1]) * 1.5;
        }
        this.cursorList.push({ x: cx, y: cy, mode: 2, size: 9 });
      }
    }
  }

  _debounce(st, pose, t) {
    if (pose !== st.cand) {
      st.cand = pose;
      st.candT = t;
    }
    if (st.cand === st.pose) return;
    let need = ENTER_MS[pose] ?? 90;
    if (st.pose === 'point') need = Math.max(need, LEAVE_MS);
    // count the first frame too: a shape seen on two frames 35 ms apart has lasted ~35 ms
    if ((t - st.candT) * 1000 + 1000 / 60 >= need) st.pose = st.cand;
  }

  _endStroke(st) {
    // a quick tap (the dot on an i) never got past the hold-back: keep its first point as a dot
    if (!st.stroke.pts.length && st.pending.length) {
      const [x, y, t] = st.pending[0];
      st.stroke.add(x, y, t);
    }
    st.pending = []; // drop the frames where the finger was already curling away
    st.stroke.end();
    this.drips.onStroke(st.stroke);
    st.stroke = null;
  }

  /** Radius of skin contact around each landmark. */
  static radii(palmW) {
    const fr = palmW * 0.12;
    const r = new Array(21).fill(fr);
    for (const i of [0, 1, 5, 9, 13, 17]) r[i] = palmW * 0.26;
    r[0] = palmW * 0.34;
    for (const i of [2, 3]) r[i] = fr * 1.15;
    for (const i of [4, 8, 12, 16]) r[i] = fr * 0.92;
    for (const i of [18, 19, 20]) r[i] = fr * 0.85;
    return r;
  }

  _wipe(st, L, palmW, dt) {
    const fog = this.fog;
    const R = HandController.radii(palmW);
    const prev = st.prevWipe;
    let moved = 0;
    if (prev) {
      // sweep every point of contact from where it was to where it is: continuous swaths,
      // with streaks between the fingers like a real hand dragged across wet glass
      for (let i = 0; i < 21; i++) {
        const a = prev.L[i], b = L[i];
        moved = Math.max(moved, Math.hypot(b[0] - a[0], b[1] - a[1]));
        fog.capsule(a[0], a[1], b[0], b[1], R[i], R[i] * 0.35, 0.72, 0);
      }
      const c0 = prev.c, c1 = st.center;
      fog.capsule(c0[0], c0[1], c1[0], c1[1], palmW * 0.42, palmW * 0.12, 0.72, 0);
      this.drips.onWipe(c1[0], c1[1] + palmW * 0.3, palmW * 0.6, Math.hypot(c1[0] - c0[0], c1[1] - c0[1]));
    }
    // the hand's own shape, pressed against the glass (clears fully if you hold it there)
    const s = 1 - Math.exp(-dt / 0.09);
    const bone = (a, b) => fog.capsule(L[a][0], L[a][1], L[b][0], L[b][1], Math.min(R[a], R[b]) * 1.02, 3, s, 1);
    for (const [m, p, d, t] of FINGERS) {
      bone(m, p);
      bone(p, d);
      bone(d, t);
    }
    bone(THUMB[0], THUMB[1]);
    bone(THUMB[1], THUMB[2]);
    bone(THUMB[2], THUMB[3]);
    const palm = (a, b, r) => fog.capsule(L[a][0], L[a][1], L[b][0], L[b][1], r, 4, s, 1);
    palm(0, 9, palmW * 0.42);
    palm(0, 13, palmW * 0.38);
    palm(0, 5, palmW * 0.3);
    palm(5, 17, palmW * 0.2);
    palm(1, 5, palmW * 0.22);
    st.prevWipe = { L, c: st.center };
    return moved;
  }

  cursors() {
    return this.cursorList;
  }

  /** For the debug overlay. */
  debug() {
    return this.states.map((s) => ({ L: s.L, pose: s.pose, raw: s.raw, missing: s.missing }));
  }

  reset() {
    for (const st of this.states) if (st.stroke) this._endStroke(st);
    this.states = [];
    this.cursorList = [];
  }
}
