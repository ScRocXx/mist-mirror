// Water on a fogged mirror is patient. Fresh writing stays put; the water your finger pushed
// aside collects at the bottom of heavy strokes. After ~30 s a bead there swells and creeps a
// little; after ~2 min some get heavy enough to really run.

const rand = (a, b) => a + Math.random() * (b - a);

export class Drips {
  constructor(fog) {
    this.fog = fog;
    this.list = [];
    this.sources = [];
    this.clock = 0;
    this.wipeAcc = 0;
    this.enabled = true;
  }

  /** Start a bead now. opts: mass (px of trail it can leave), speed (x normal), swell (s before it moves). */
  spawn(x, y, size = 1, { mass = rand(70, 260), speed = 1, swell = rand(1.2, 2.4) } = {}) {
    if (!this.enabled || this.list.length >= 16) return;
    const r0 = rand(2.6, 3.8) * size;
    this.list.push({
      x, y,
      r0, r: r0 * 0.4,
      mass: mass * size,
      mass0: mass * size,
      speed,
      v: 0,
      delay: swell,
      swell,
      age: 0,
      phase: rand(0, 6.28),
      drift: rand(-5, 5),
      stopped: false,
      life: 0,
    });
  }

  /** Remember a spot where water collects; it'll creep at ~30 s and maybe run at ~2 min. */
  addSource(x, y, size, creepChance, runChance, sooner = 1) {
    if (!this.enabled) return;
    this.sources.push({
      x, y, size,
      creepAt: this.clock + rand(30, 48) * sooner,
      runAt: this.clock + rand(105, 150) * sooner,
      creepChance, runChance,
      crept: false, ran: false,
    });
    if (this.sources.length > 80) this.sources.shift();
  }

  /** After a pen stroke ends: water gathers at the bottom of its heavy downstrokes. */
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
    // thicker, longer strokes pushed more water
    const creep = Math.min(0.75, 0.3 + stroke.total / 3000);
    const run = Math.min(0.7, 0.25 + stroke.total / 2600);
    const n = Math.min(cands.length, stroke.total > 900 ? 2 : 1);
    for (let k = 0; k < n; k++) {
      const p = cands.splice(Math.floor(Math.random() * cands.length), 1)[0];
      const thick = (stroke.len / 2) * p.w;
      this.addSource(p.x + rand(-2, 2), p.y + thick * 0.5, 0.8 + thick / 40, creep, run);
    }
  }

  /** A hand dragged across the glass shoves a lot of water downhill. */
  onWipe(x, y, radius, distance) {
    this.wipeAcc += distance;
    if (this.wipeAcc > 320) {
      this.wipeAcc = 0;
      this.addSource(x + rand(-radius * 0.5, radius * 0.5), y + radius * 0.92, rand(1.1, 1.5), 0.6, 0.65, 0.8);
    }
  }

  update(dt) {
    const fog = this.fog;
    this.clock += dt;
    for (let i = this.sources.length - 1; i >= 0; i--) {
      const src = this.sources[i];
      if (!src.crept && this.clock >= src.creepAt) {
        src.crept = true;
        // the budge: a bead swells, then slides a little and stops
        if (Math.random() < src.creepChance) this.spawn(src.x, src.y, src.size * 0.85, { mass: rand(10, 40), speed: 0.35, swell: rand(1.5, 3) });
      }
      if (!src.ran && this.clock >= src.runAt) {
        src.ran = true;
        // later, the collected water is heavy enough to properly run
        if (Math.random() < src.runChance) this.spawn(src.x + rand(-1, 1), src.y, src.size * 1.1, { mass: rand(110, 340), speed: 1, swell: rand(1, 2) });
      }
      if (src.crept && src.ran) this.sources.splice(i, 1);
    }
    const out = [];
    for (let i = this.list.length - 1; i >= 0; i--) {
      const d = this.list[i];
      d.age += dt;
      if (d.delay > 0) {
        // bead swells as water collects
        d.delay -= dt;
        d.r = d.r0 * (0.4 + 0.6 * Math.min(1, d.age / d.swell));
      } else if (!d.stopped) {
        // stick-slip: drips lurch, pause, lurch
        const surge = 0.5 + 0.5 * Math.sin(d.age * 2.3 + d.phase) * Math.sin(d.age * 0.9 + d.phase * 2);
        const target = (22 + 95 * surge * surge) * Math.min(1, d.mass / 60 + 0.25) * d.speed;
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
      if (d.y > fog.cssH + 20 || d.life > 45) {
        this.list.splice(i, 1);
        continue;
      }
      out.push({ x: d.x, y: d.y, r: d.r, stretch: 1 + Math.min(0.9, d.v / 70) });
    }
    fog.setDrips(out);
  }

  clear() {
    this.list.length = 0;
    this.sources.length = 0;
    this.fog.setDrips([]);
  }
}
