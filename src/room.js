// What sits behind the glass before the camera is on: a dim room with warm light,
// slowly breathing. Only seen through the letters you (or the intro) wipe.

export class Room {
  constructor(w = 960, h = 540) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d');
    this.t = 0;
    this.draw(0);
  }

  draw(dt) {
    this.t += dt;
    const { ctx } = this;
    const { width: w, height: h } = this.canvas;
    const t = this.t;

    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#2a2133');
    g.addColorStop(0.55, '#3a2a3d');
    g.addColorStop(1, '#1b1726');
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    const blob = (x, y, r, c0, a) => {
      const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
      rg.addColorStop(0, c0.replace('A', a));
      rg.addColorStop(1, c0.replace('A', 0));
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, w, h);
    };
    ctx.globalCompositeOperation = 'lighter';
    blob(w * (0.24 + 0.03 * Math.sin(t * 0.21)), h * (0.3 + 0.03 * Math.cos(t * 0.17)), w * 0.42, 'rgba(240,160,96,A)', 0.75);
    blob(w * (0.55 + 0.04 * Math.sin(t * 0.13 + 1)), h * (0.6 + 0.02 * Math.sin(t * 0.19)), w * 0.36, 'rgba(206,96,132,A)', 0.55);
    blob(w * (0.84 + 0.02 * Math.cos(t * 0.11)), h * (0.36 + 0.04 * Math.sin(t * 0.15 + 2)), w * 0.34, 'rgba(84,112,196,A)', 0.6);
    blob(w * 0.5, h * 1.05, w * 0.5, 'rgba(120,80,150,A)', 0.35);
    ctx.globalCompositeOperation = 'source-over';
  }
}
