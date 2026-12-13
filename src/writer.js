// An invisible finger that writes on the glass — used for the intro wordmark.
import { Stroke } from './pen.js';

// Cursive "mist": x-height = 1, baseline = 0, y up. Each array is one pen-down stroke.
const MIST = [
  [
    [-0.1, 0.02], [0.02, 0.45], [0.12, 0.9], [0.2, 1.0], [0.25, 0.82], [0.23, 0.4], [0.2, 0.02],
    [0.26, 0.55], [0.37, 0.95], [0.45, 0.98], [0.49, 0.76], [0.47, 0.36], [0.45, 0.02],
    [0.51, 0.55], [0.62, 0.95], [0.7, 0.98], [0.74, 0.76], [0.72, 0.36], [0.72, 0.1], [0.78, 0.0], [0.87, 0.2],
    [0.94, 0.62], [0.98, 0.96],
    [0.96, 0.55], [0.95, 0.15], [1.01, 0.0], [1.1, 0.14],
    [1.22, 0.6], [1.33, 1.04],
    [1.39, 0.78], [1.44, 0.44], [1.42, 0.14], [1.33, 0.0], [1.22, 0.04], [1.2, 0.16],
    [1.32, 0.1], [1.44, 0.12], [1.55, 0.38],
    [1.66, 1.0], [1.74, 1.78],
    [1.68, 1.18], [1.64, 0.55], [1.63, 0.15], [1.69, 0.0], [1.79, 0.07], [1.9, 0.32],
  ],
  [[1.47, 1.1], [1.66, 1.13], [1.92, 1.2]],
  [[0.99, 1.44], [1.005, 1.45]],
];
const SLANT = 0.24;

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
    const minX = -0.1, maxX = 1.92 + SLANT * 1.2;
    const w = (maxX - minX) * xHeight;
    const x0 = cx - w / 2 - minX * xHeight;
    this.queue = [];
    let time = 0;
    for (const s of MIST) {
      const pts = catmull(s).map(([x, y]) => [x0 + (x + y * SLANT) * xHeight, baseline - y * xHeight]);
      const timed = [];
      for (let i = 0; i < pts.length; i++) {
        if (i > 0) time += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) / (speed * xHeight);
        timed.push({ x: pts[i][0], y: pts[i][1], t: time });
      }
      this.queue.push({ pts: timed, len: xHeight * 0.24 });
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
