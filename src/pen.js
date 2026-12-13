// Smoothing + calligraphy. A finger becomes a broad-nib pen held at a fixed angle,
// so strokes go thick and thin with direction, and thin out a little when you write fast.

class LowPass {
  constructor() { this.y = null; }
  filter(x, a) {
    this.y = this.y === null ? x : this.y + a * (x - this.y);
    return this.y;
  }
}

/** One Euro filter (Casiez et al.) — removes jitter when slow, stays responsive when fast. */
export class OneEuro {
  constructor(minCutoff = 1.6, beta = 0.004, dCutoff = 1.2) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.reset();
  }
  reset() {
    this.x = new LowPass();
    this.dx = new LowPass();
    this.t = null;
    this.prev = null;
  }
  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(v, t) {
    if (this.t === null) {
      this.t = t;
      this.prev = v;
      this.dx.filter(0, 1);
      return this.x.filter(v, 1);
    }
    const dt = Math.max(1e-3, t - this.t);
    this.t = t;
    const d = (v - this.prev) / dt;
    this.prev = v;
    const ed = this.dx.filter(d, OneEuro.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(ed);
    return this.x.filter(v, OneEuro.alpha(cutoff, dt));
  }
}

export class PointFilter {
  constructor(minCutoff, beta) {
    this.fx = new OneEuro(minCutoff, beta);
    this.fy = new OneEuro(minCutoff, beta);
  }
  reset() { this.fx.reset(); this.fy.reset(); }
  filter(x, y, t) { return [this.fx.filter(x, t), this.fy.filter(y, t)]; }
}

/** Shared nib settings. */
export const nib = {
  scale: 1,
  angle: -0.72, // ~41° up-right, like a broad pen held by a right-handed writer
  aspect: 2.7,
  base(fog) {
    // full nib length in css px, relative to the screen
    const s = Math.min(fog.cssW, fog.cssH * 1.78);
    return Math.max(14, Math.min(70, s * 0.021)) * this.scale;
  },
};

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * A single continuous stroke. Points go in at whatever rate the input gives;
 * the path between them is a chain of quadratic curves through the midpoints,
 * stamped densely with the nib.
 */
export class Stroke {
  constructor(fog, { length = null, strength = 1 } = {}) {
    this.fog = fog;
    this.len = length ?? nib.base(fog);
    this.strength = strength;
    this.pts = [];
    this.speed = 0;
    this.total = 0;
  }

  add(x, y, t, pressure = 1) {
    const pts = this.pts;
    const last = pts[pts.length - 1];
    if (last) {
      const d = Math.hypot(x - last.x, y - last.y);
      if (d < 0.35) return;
      const dt = Math.max(1 / 240, t - last.t);
      this.speed += (d / dt - this.speed) * 0.35;
      this.total += d;
    }
    const w = (1 - 0.36 * smooth(260, 2300, this.speed)) * pressure;
    const p = { x, y, t, w };
    pts.push(p);
    const n = pts.length;
    if (n === 1) {
      this._stamp(x, y, w);
    } else if (n === 2) {
      const a = pts[0];
      this._line(a, mid(a, p), a.w, (a.w + p.w) / 2);
    } else {
      const p0 = pts[n - 3], p1 = pts[n - 2], p2 = p;
      this._quad(mid(p0, p1), p1, mid(p1, p2), (p0.w + p1.w) / 2, (p1.w + p2.w) / 2);
    }
  }

  end() {
    const n = this.pts.length;
    if (n >= 2) {
      const a = this.pts[n - 2], b = this.pts[n - 1];
      this._line(mid(a, b), b, (a.w + b.w) / 2, b.w);
    }
  }

  _stamp(x, y, w) {
    const ra = (this.len / 2) * w;
    const rb = Math.max(1.1, ra / nib.aspect);
    this.fog.ellipse(x, y, ra, rb, nib.angle, this.strength);
  }

  _spacing(w) {
    const rb = Math.max(1.1, ((this.len / 2) * w) / nib.aspect);
    return Math.max(0.5, Math.min(2.5, rb * 0.3));
  }

  _line(a, b, wa, wb) {
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(L / this._spacing(Math.min(wa, wb))));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      this._stamp(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, wa + (wb - wa) * t);
    }
  }

  _quad(a, c, b, wa, wb) {
    const L = Math.hypot(c.x - a.x, c.y - a.y) + Math.hypot(b.x - c.x, b.y - c.y);
    const n = Math.max(1, Math.ceil(L / this._spacing(Math.min(wa, wb))));
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      const x = u * u * a.x + 2 * u * t * c.x + t * t * b.x;
      const y = u * u * a.y + 2 * u * t * c.y + t * t * b.y;
      this._stamp(x, y, wa + (wb - wa) * t);
    }
  }
}

function mid(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
