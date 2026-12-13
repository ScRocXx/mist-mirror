// Water that a wipe pushes aside gathers into beads; some of them get heavy and run.

const rand = (a, b) => a + Math.random() * (b - a);

export class Drips {
  constructor(fog) {
    this.fog = fog;
    this.list = [];
    this.wipeAcc = 0;
    this.enabled = true;
  }

  spawn(x, y, size = 1, delay = rand(0.5, 2.2)) {
    if (!this.enabled || this.list.length >= 16) return;
    const r0 = rand(2.6, 3.8) * size;
    this.list.push({
      x, y,
      r0, r: r0 * 0.5,
      mass: rand(70, 260) * size,
      mass0: 0,
      v: 0,
      delay,
      age: 0,
      phase: rand(0, 6.28),
      drift: rand(-6, 6),
      stopped: false,
      life: 0,
    });
    const d = this.list[this.list.length - 1];
    d.mass0 = d.mass;
  }

  /** After a pen stroke ends: maybe start a drip at the bottom of a heavy downstroke. */
  onStroke(stroke) {
    const pts = stroke.pts;
    if (pts.length < 4) return;
    const cands = [];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      if (b.y >= a.y && b.y > c.y) cands.push(b); // lowest point of a downstroke
    }
    const lastP = pts[pts.length - 1];
    if (lastP.y > pts[pts.length - 2].y) cands.push(lastP);
    if (!cands.length) return;
    const chance = Math.min(0.6, 0.12 + stroke.total / 2600);
    const count = Math.random() < chance ? (Math.random() < 0.2 ? 2 : 1) : 0;
    for (let k = 0; k < count; k++) {
      const p = cands[Math.floor(Math.random() * cands.length)];
      const thick = (stroke.len / 2) * p.w;
      this.spawn(p.x + rand(-2, 2), p.y + thick * 0.55, 0.8 + thick / 40);
    }
  }

  /** A fist dragging across the glass shoves a lot of water downhill. */
  onWipe(x, y, radius, distance) {
    this.wipeAcc += distance;
    if (this.wipeAcc > 320) {
      this.wipeAcc = 0;
      if (Math.random() < 0.55) this.spawn(x + rand(-radius * 0.5, radius * 0.5), y + radius * 0.92, rand(1.1, 1.5), rand(0.3, 1.2));
    }
  }

  update(dt) {
    const fog = this.fog;
    const out = [];
    for (let i = this.list.length - 1; i >= 0; i--) {
      const d = this.list[i];
      d.age += dt;
      if (d.delay > 0) {
        // bead swells as water collects
        d.delay -= dt;
        d.r = d.r0 * (0.55 + 0.45 * Math.min(1, d.age / 1.2));
      } else if (!d.stopped) {
        // stick-slip: drips lurch, pause, lurch
        const surge = 0.5 + 0.5 * Math.sin(d.age * 2.3 + d.phase) * Math.sin(d.age * 0.9 + d.phase * 2);
        const target = (22 + 95 * surge * surge) * Math.min(1, d.mass / 60 + 0.25);
        d.v += (target - d.v) * Math.min(1, dt * 4);
        const ox = d.x, oy = d.y;
        d.y += d.v * dt;
        d.x += (Math.sin(d.y * 0.045 + d.phase) * 6 + d.drift) * dt * 0.6;
        const step = Math.hypot(d.x - ox, d.y - oy);
        d.mass -= step;
        d.r = d.r0 * (0.6 + 0.4 * Math.sqrt(Math.max(0, d.mass) / d.mass0));
        const trail = Math.max(1.1, d.r * 0.52);
        const n = Math.max(1, Math.ceil(step / 0.8));
        for (let k = 1; k <= n; k++) {
          const t = k / n;
          fog.ellipse(ox + (d.x - ox) * t, oy + (d.y - oy) * t - d.r * 0.4, trail, trail, 0, 1);
        }
        if (d.mass <= 0) {
          d.stopped = true;
          d.v = 0;
        }
      } else {
        d.life += dt;
        d.r *= 1 - dt * 0.02;
      }
      // the bead itself keeps the glass under it clear
      fog.ellipse(d.x, d.y, d.r * 0.85, d.r * 0.85, 0, 1);
      if (d.y > fog.cssH + 20 || d.life > 25) {
        this.list.splice(i, 1);
        continue;
      }
      out.push({ x: d.x, y: d.y, r: d.r, stretch: 1 + Math.min(0.9, d.v / 70) });
    }
    fog.setDrips(out);
  }

  clear() {
    this.list.length = 0;
    this.fog.setDrips([]);
  }
}
