// Water on a fogged mirror is patient. Fresh writing stays put; the water your finger pushed
// aside collects at the bottom of heavy strokes. ~1.5 min in, a bead there swells and creeps;
// ~2–2.5 min in, some get heavy enough to really run. A running drop:
//   swells -> lets go suddenly -> wanders a little as it falls -> snags, pauses, leaves a
//   droplet behind -> slows as it spends its water -> stops as a fat bead.
// Its trail is thin where it ran fast and wider where it lingered, and it fogs back over
// together with the writing it came from.

const rand = (a, b) => a + Math.random() * (b - a);

// smooth 1D value noise, 0..1
function noise1(x) {
  const i = Math.floor(x), f = x - i;
  const h = (n) => {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const u = f * f * (3 - 2 * f);
  return h(i) * (1 - u) + h(i + 1) * u;
}

const MAX_RUNNING = 14;
const MAX_LEFTOVER = 18;

export class Drips {
  constructor(fog) {
    this.fog = fog;
    this.list = [];
    this.left = []; // small droplets left behind where a drip snagged
    this.sources = [];
    this.clock = 0;
    this.wipeAcc = 0;
    this.enabled = true;
  }

  /**
   * Start a drop now.
   * opts: mass (px of trail it can leave), speed (x normal), swell (s before it lets go),
   *       age (how old the glass it clears should count as, 0..1 of the fog's life)
   */
  spawn(x, y, size = 1, { mass = rand(80, 240), speed = 1, swell = rand(1.2, 2.4), age = 0 } = {}) {
    if (!this.enabled || this.list.length >= MAX_RUNNING) return;
    const r0 = rand(3.2, 4.4) * size;
    this.list.push({
      x, y, x0: x, y0: y,
      r0, r: r0 * 0.35,
      mass: mass * size,
      mass0: mass * size,
      vmax: rand(75, 140) * speed,
      v: 0,
      swell,
      t: 0,
      run: 0,
      pause: 0,
      seed: rand(0, 1000),
      sway: rand(2.5, 6) * size,
      lean: rand(-0.04, 0.04),
      stopped: false,
      life: 0,
      age,
    });
  }

  /** Remember a spot where water collects; it'll creep at ~1.5 min and maybe run at ~2–2.5 min. */
  addSource(x, y, size, creepChance, runChance, sooner = 1) {
    if (!this.enabled) return;
    this.sources.push({
      x, y, size,
      born: this.clock,
      creepAt: this.clock + rand(80, 100) * sooner,
      runAt: this.clock + rand(115, 150) * sooner,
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
      this.addSource(x + rand(-radius * 0.5, radius * 0.5), y + radius * 0.92, rand(1.1, 1.5), 0.6, 0.65, 0.85);
    }
  }

  update(dt) {
    const fog = this.fog;
    const life = fog.settings?.life || 195;
    this.clock += dt;

    for (let i = this.sources.length - 1; i >= 0; i--) {
      const src = this.sources[i];
      const age = Math.min(1, (this.clock - src.born) / life);
      if (!src.crept && this.clock >= src.creepAt) {
        src.crept = true;
        // the budge: a bead swells, slides a little and stops
        if (Math.random() < src.creepChance) this.spawn(src.x, src.y, src.size * 0.85, { mass: rand(8, 30), speed: 0.35, swell: rand(2, 3.5), age });
      }
      if (!src.ran && this.clock >= src.runAt) {
        src.ran = true;
        if (Math.random() < src.runChance) this.spawn(src.x + rand(-1, 1), src.y, src.size * 1.1, { mass: rand(110, 320), swell: rand(1.2, 2.2), age });
      }
      if (src.crept && src.ran) this.sources.splice(i, 1);
    }

    const out = [];
    for (let i = this.list.length - 1; i >= 0; i--) {
      const d = this.list[i];
      d.t += dt;
      if (d.t < d.swell) {
        // gathering water: the bead swells in place
        const k = d.t / d.swell;
        d.r = d.r0 * (0.35 + 0.65 * k * k * (3 - 2 * k));
        fog.ellipse(d.x, d.y, d.r * 0.8, d.r * 0.8, 0, 1, d.age);
      } else if (!d.stopped) {
        d.run += dt;
        if (d.pause > 0) {
          d.pause -= dt;
          d.v *= Math.exp(-dt * 14);
        } else {
          const spent = d.mass / d.mass0;
          // it lets go suddenly, then the flow surges and eases as it goes
          const surge = 0.6 + 0.8 * noise1(d.seed + d.run * 1.4);
          const target = d.vmax * Math.pow(Math.max(0.05, spent), 0.55) * surge;
          d.v += (target - d.v) * Math.min(1, dt * (d.run < 0.25 ? 9 : 4));
          // snags on the glass: brief pause, leaves a little droplet behind
          if (d.run > 0.4 && Math.random() < dt * 0.45) {
            d.pause = rand(0.25, 0.9);
            this._leave(d.x, d.y - d.r * 0.2, d.r * rand(0.35, 0.55), d.age);
          }
        }
        const ox = d.x, oy = d.y;
        d.y += d.v * dt;
        // a gentle, unhurried wander rather than a ruler line
        d.x = d.x0 + (noise1(d.seed * 3 + (d.y - d.y0) * 0.012) - 0.5) * 2 * d.sway + (d.y - d.y0) * d.lean;
        const step = Math.hypot(d.x - ox, d.y - oy);
        // it spends water on its trail but sweeps up a little fog water as it goes
        d.mass -= step * 0.85;
        d.r = d.r0 * (0.72 + 0.28 * Math.sqrt(Math.max(0, d.mass) / d.mass0));
        // trail: thin where it's fast, wider where it lingered, slightly uneven
        const n = Math.max(1, Math.ceil(step / 0.6));
        for (let k = 1; k <= n; k++) {
          const t = k / n;
          const px = ox + (d.x - ox) * t, py = oy + (d.y - oy) * t;
          const w = d.r * (0.3 + 0.32 * Math.exp(-d.v / 40)) * (0.85 + 0.3 * noise1(d.seed + py * 0.09));
          fog.ellipse(px, py - d.r * 0.25, Math.max(1, w), Math.max(1, w), 0, 1, d.age);
        }
        if (d.mass <= 0) {
          d.stopped = true;
          d.v = 0;
          fog.ellipse(d.x, d.y, d.r * 0.8, d.r * 0.8, 0, 1, d.age);
        }
      } else {
        d.life += dt;
      }
      if (d.y > fog.cssH + 20 || d.life > 60) {
        this.list.splice(i, 1);
        continue;
      }
      out.push({ x: d.x, y: d.y, r: d.r, stretch: 1 + Math.min(0.8, d.v / 80) });
    }

    for (let i = this.left.length - 1; i >= 0; i--) {
      const l = this.left[i];
      l.life += dt;
      if (l.life > 70) this.left.splice(i, 1);
      else out.push({ x: l.x, y: l.y, r: l.r, stretch: 1 });
    }
    fog.setDrips(out);
  }

  _leave(x, y, r, age) {
    if (r < 1.2) return;
    this.left.push({ x, y, r, life: 0 });
    if (this.left.length > MAX_LEFTOVER) this.left.shift();
    this.fog.ellipse(x, y, r * 0.9, r * 0.9, 0, 1, age);
  }

  clear() {
    this.list.length = 0;
    this.left.length = 0;
    this.sources.length = 0;
    this.fog.setDrips([]);
  }
}
