// An invisible finger that writes on the glass — used for the intro wordmark.
import { Stroke } from './pen.js';

// Cursive "mist": x-height = 1, baseline = 0, y up. Each array is one pen-down stroke.
const MIST = [
  [
    [-0.2, 0.02], [-0.05, 0.5], [0.06, 0.9], [0.13, 0.98], [0.15, 0.6], [0.13, 0.02],
    [0.18, 0.52], [0.29, 0.92], [0.39, 0.99], [0.46, 0.8], [0.46, 0.4], [0.45, 0.02],
    [0.5, 0.52], [0.61, 0.92], [0.71, 0.99], [0.78, 0.8], [0.78, 0.4], [0.79, 0.08], [0.88, 0.0], [0.99, 0.12],
    [1.09, 0.6], [1.14, 0.97],
    [1.12, 0.5], [1.12, 0.12], [1.19, 0.0], [1.3, 0.1],
    [1.42, 0.6], [1.5, 1.02],
    [1.6, 0.75], [1.7, 0.45], [1.68, 0.14], [1.56, 0.0], [1.44, 0.04], [1.41, 0.16],
    [1.55, 0.05], [1.72, 0.12],
    [1.84, 0.8], [1.95, 1.62],
    [1.91, 1.0], [1.88, 0.4], [1.88, 0.1], [1.96, 0.0], [2.08, 0.08], [2.18, 0.3],
  ],
  [[1.72, 1.0], [1.93, 1.04], [2.16, 1.08]],
  [[1.17, 1.38], [1.185, 1.39]],
];
const SLANT = 0.22;
const NIB = 0.15; // nib length in x-heights
// where water would collect: bottoms of the m's first leg and of the t
export const MIST_DRIP_POINTS = [[0.13, 0.02], [0.45, 0.02], [1.96, 0.0]];

function catmull(pts, perSeg = 14) {
  const out = [];
  const P = (i) => pts[Math.max(0, Math.min(pts.length - 1, i))];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    for (let k = 0; k < perSeg; k++) {
      const t = k / perSeg, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

export class Writer {
  constructor(fog) {
    this.fog = fog;
    this.queue = [];
    this.stroke = null;
    this.busy = false;
    this.cursor = null;
  }

  /** Writes "mist" centred at (cx, baseline). Returns the duration in seconds. */
  writeMist(cx, baseline, xHeight, speed = 2.6) {
    const minX = -0.2, maxX = 2.18 + SLANT * 1.4;
    const w = (maxX - minX) * xHeight;
    const x0 = cx - w / 2 - minX * xHeight;
    this.toScreen = (ux, uy) => [x0 + (ux + uy * SLANT) * xHeight, baseline - uy * xHeight];
    this.queue = [];
    let time = 0;
    for (const s of MIST) {
      const pts = catmull(s).map(([x, y]) => [x0 + (x + y * SLANT) * xHeight, baseline - y * xHeight]);
      const timed = [];
      for (let i = 0; i < pts.length; i++) {
        if (i > 0) {
          const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
          // a hand slows into a turn and speeds up on the straights
          let turn = 0;
          if (i > 1) {
            const px = pts[i - 1][0] - pts[i - 2][0], py = pts[i - 1][1] - pts[i - 2][1];
            const c = (dx * px + dy * py) / ((Math.hypot(dx, dy) * Math.hypot(px, py)) || 1);
            turn = Math.acos(Math.max(-1, Math.min(1, c)));
          }
          time += (Math.hypot(dx, dy) / (speed * xHeight)) * (0.8 + turn * 2.2);
        }
        timed.push({ x: pts[i][0], y: pts[i][1], t: time });
      }
      this.queue.push({ pts: timed, len: xHeight * NIB });
      time += 0.14;
    }
    this.t = 0;
    this.busy = true;
    return time;
  }

  update(dt) {
    if (!this.busy) return;
    this.t += dt;
    while (this.queue.length) {
      const s = this.queue[0];
      if (!this.stroke) {
        if (s.pts[0].t > this.t) break;
        this.stroke = new Stroke(this.fog, { length: s.len });
      }
      while (s.pts.length && s.pts[0].t <= this.t) {
        const p = s.pts.shift();
        this.stroke.add(p.x, p.y, p.t);
        this.cursor = { x: p.x, y: p.y, mode: 1, size: 10 };
      }
      if (s.pts.length) break;
      this.stroke.end();
      this.stroke = null;
      this.queue.shift();
    }
    if (!this.queue.length && !this.stroke) {
      this.busy = false;
      this.cursor = null;
    }
  }
}
