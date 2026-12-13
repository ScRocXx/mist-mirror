// What sits behind the glass before the camera is on: a dim bathroom at night.
// Slate walls, a warm vanity light, out-of-focus highlights, the edge of a door.
// Through the fog it's a soft glow with depth; through the letters it's dark and rich.

const rand = (a, b) => a + Math.random() * (b - a);

export class Room {
  constructor(w = 960, h = 540) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d');
    this.t = 0;
    // static photographic grain, drawn once
    this.grain = document.createElement('canvas');
    this.grain.width = 256;
    this.grain.height = 256;
    const g = this.grain.getContext('2d');
    const img = g.createImageData(256, 256);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 128 + (Math.random() - 0.5) * 60;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    this.bokeh = Array.from({ length: 13 }, (_, i) => ({
      x: rand(0.05, 0.95),
      y: rand(0.08, 0.7),
      r: rand(0.015, 0.05),
      warm: i % 3 !== 0,
      a: rand(0.12, 0.35),
      ph: rand(0, 6.28),
    }));
    this.draw(0);
  }

  draw(dt) {
    this.t += dt;
    const { ctx } = this;
    const { width: w, height: h } = this.canvas;
    const t = this.t;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    // walls: cool slate, darker toward the floor
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#5a6c86');
    g.addColorStop(0.5, '#3c4b62');
    g.addColorStop(1, '#1c2533');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    // the edge of a door / tile seam, lit from the left
    const dx = w * 0.74;
    const dg = ctx.createLinearGradient(dx - 30, 0, dx + 50, 0);
    dg.addColorStop(0, 'rgba(160,180,205,0)');
    dg.addColorStop(0.45, 'rgba(160,180,205,0.16)');
    dg.addColorStop(0.55, 'rgba(10,14,22,0.35)');
    dg.addColorStop(1, 'rgba(10,14,22,0)');
    ctx.fillStyle = dg;
    ctx.fillRect(dx - 30, 0, 80, h);

    const glow = (x, y, r, rgb, a) => {
      const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
      rg.addColorStop(0, `rgba(${rgb},${a})`);
      rg.addColorStop(0.45, `rgba(${rgb},${a * 0.35})`);
      rg.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, w, h);
    };
    ctx.globalCompositeOperation = 'lighter';
    // vanity light above the mirror, breathing very slightly
    const flick = 1 + 0.04 * Math.sin(t * 0.7) + 0.02 * Math.sin(t * 2.3);
    glow(w * 0.3, h * 0.12, w * 0.6, '255,196,140', 0.5 * flick);
    glow(w * 0.3, h * 0.1, w * 0.12, '255,225,185', 0.5 * flick);
    // cool window light from the right
    glow(w * 0.95, h * 0.45, w * 0.55, '140,180,235', 0.3);

    // out-of-focus highlights drifting a touch
    for (const b of this.bokeh) {
      const x = (b.x + 0.006 * Math.sin(t * 0.2 + b.ph)) * w;
      const y = (b.y + 0.004 * Math.cos(t * 0.17 + b.ph)) * h;
      const r = b.r * w;
      const a = b.a * (0.85 + 0.15 * Math.sin(t * 0.5 + b.ph));
      const rg = ctx.createRadialGradient(x, y, r * 0.55, x, y, r);
      const rgb = b.warm ? '255,200,150' : '170,200,240';
      rg.addColorStop(0, `rgba(${rgb},${a})`);
      rg.addColorStop(0.85, `rgba(${rgb},${a * 0.8})`);
      rg.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // grain
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = 0.18;
    const pat = ctx.createPattern(this.grain, 'repeat');
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
}
