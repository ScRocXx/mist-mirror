// Hears you breathe on the screen. A breath (or a blow) is loud, noisy and flat across
// the spectrum; speech and music are tonal. We look for sustained, flat, loud sound.

export class BreathMeter {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.buf = null;
    this.floor = -70;
    this.score = 0;
    this.held = 0;
    this.active = false;
    this.strength = 0;
    this.level = 0; // 0..1 for UI feedback
    this.enabled = false;
  }

  async start(stream) {
    const track = stream.getAudioTracks()[0];
    if (!track) return false;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});
    const src = this.ctx.createMediaStreamSource(new MediaStream([track]));
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.25;
    src.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.frequencyBinCount);
    this.track = track;
    this.enabled = true;
    return true;
  }

  setEnabled(on) {
    this.enabled = on && !!this.analyser;
    if (this.track) this.track.enabled = this.enabled;
    if (!this.enabled) {
      this.active = false;
      this.score = 0;
    }
  }

  update(dt) {
    if (!this.enabled) {
      this.level = 0;
      return;
    }
    const a = this.analyser;
    a.getFloatFrequencyData(this.buf);
    const binHz = this.ctx.sampleRate / a.fftSize;
    const lo = Math.max(1, Math.floor(90 / binHz));
    const hi = Math.min(this.buf.length - 1, Math.ceil(5000 / binHz));
    let sum = 0, logSum = 0, n = 0;
    for (let i = lo; i <= hi; i++) {
      const p = Math.pow(10, this.buf[i] / 10);
      sum += p;
      logSum += Math.log(p + 1e-14);
      n++;
    }
    const mean = sum / n;
    const db = 10 * Math.log10(mean + 1e-14);
    const flat = Math.exp(logSum / n) / (mean + 1e-14);

    // noise floor: drops instantly, rises slowly (so a long breath doesn't become "silence")
    if (db < this.floor) this.floor = db;
    else this.floor += (db - this.floor) * Math.min(1, dt * 0.06);

    const over = db - this.floor;
    const raw = over > 13 && flat > 0.26 ? Math.min(1, (over - 13) / 16 + 0.25) : 0;
    const k = raw > this.score ? Math.min(1, dt / 0.06) : Math.min(1, dt / 0.22);
    this.score += (raw - this.score) * k;

    this.held = this.score > 0.18 ? this.held + dt : 0;
    this.active = this.held > 0.14;
    this.strength = this.active ? Math.min(1, this.score * 1.3) : 0;
    this.level = Math.min(1, Math.max(0, over / 30));
  }
}
