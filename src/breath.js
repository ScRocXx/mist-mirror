// Knows when you're breathing on the glass. Two witnesses:
//   your mouth  — opened wider than when you talk, and held there (or rounded for a blow)
//   the mic     — a breath is loud, noisy and flat across the spectrum; speech and music are tonal
// Either one is enough; both together make a denser cloud. Talking doesn't count: the jaw
// moves too much, and a held breath doesn't.

export class BreathMeter {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.buf = null;
    this.floor = -70;
    this.score = 0;
    this.held = 0;
    this.tail = 0;
    this.level = 0; // 0..1 for UI feedback
    this.flat = 0;
    this.over = 0;
    this.enabled = false;
    this.audioBreath = false;
    this.audioStrength = 0;

    this.openT = 0.34; // mouth openness that counts as "breathing" (jawOpen), calibrated per person
    this.audioT = 10; // dB above the room's noise floor
    this.hist = [];
    this.mouthHeld = 0;
    this.mouthActive = false;
    this.open = 0;

    this.active = false;
    this.strength = 0;
    this.source = '';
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
      this.audioBreath = false;
      this.score = 0;
    }
  }

  /** face: {open, funnel, t} from the tracker (or null); now: ms */
  update(dt, face, now) {
    this._audio(dt);
    this._mouth(dt, face, now);
    // you can't breathe on a mirror with your mouth shut: if we can see it closed, ignore the mic
    const seen = face && now - face.t < 500;
    if (seen && face.open < this.openT * 0.6 && face.funnel < 0.35) this.audioBreath = false;
    this.active = this.mouthActive || this.audioBreath;
    if (!this.active) this.strength = 0;
    else if (this.audioBreath) this.strength = Math.max(0.8, this.audioStrength);
    else this.strength = 0.8;
    this.source = this.mouthActive && this.audioBreath ? 'mouth + mic' : this.mouthActive ? 'mouth' : this.audioBreath ? 'mic' : '';
  }

  _mouth(dt, face, now) {
    if (!face || now - face.t > 500) {
      this.mouthActive = false;
      this.mouthHeld = 0;
      this.open = 0;
      return;
    }
    this.open = face.open;
    if (!this.hist.length || this.hist[this.hist.length - 1].t !== face.t) this.hist.push({ t: face.t, o: face.open });
    while (this.hist.length && now - this.hist[0].t > 600) this.hist.shift();
    // Talking makes the jaw bounce: open, close, open. A breath opens and stays.
    // So count how much the mouth *closed* in the last half second.
    let drop = 0;
    for (let i = 1; i < this.hist.length; i++) {
      if (now - this.hist[i].t > 500) continue;
      drop += Math.max(0, this.hist[i - 1].o - this.hist[i].o);
    }
    const thresh = this.mouthActive ? this.openT * 0.75 : this.openT;
    const wide = face.open > thresh && face.open < 0.92;
    const blow = face.funnel > 0.55 && face.open > 0.05;
    const steady = drop < (this.mouthActive ? 0.25 : 0.1);
    const ok = (wide || blow) && steady;
    this.mouthHeld = ok ? this.mouthHeld + dt : 0;
    this.mouthActive = ok && (this.mouthActive || this.mouthHeld > 0.28);
  }

  _audio(dt) {
    if (!this.enabled) {
      this.level = 0;
      this.audioBreath = false;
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
    this.over = over;
    this.flat += (flat - this.flat) * Math.min(1, dt * 8);
    const raw = over > this.audioT && flat > 0.22 ? Math.min(1, (over - this.audioT) / 16 + 0.3) : 0;
    const k = raw > this.score ? Math.min(1, dt / 0.06) : Math.min(1, dt / 0.22);
    this.score += (raw - this.score) * k;

    this.held = this.score > 0.18 ? this.held + dt : 0;
    // short tail so one breath reads as one breath, not a stutter
    // (a cough or a clap is short; a breath lasts)
    if (this.held > 0.3) this.tail = 0.25;
    else this.tail = Math.max(0, this.tail - dt);
    this.audioBreath = this.held > 0.3 || this.tail > 0;
    this.audioStrength = this.audioBreath ? Math.min(1, this.score * 1.3) : 0;
    this.level = Math.min(1, Math.max(0, over / 30));
  }

  /**
   * Learn this person's breath: call sample() every frame while they breathe on the glass,
   * then finish() to set thresholds. Returns what it learned (or null if it saw nothing).
   */
  calibration() {
    const opens = [], overs = [];
    return {
      sample: (face, now) => {
        if (face && now - face.t < 400) opens.push(face.open);
        if (this.enabled) overs.push(this.over);
      },
      finish: () => {
        const med = (a) => {
          const s = [...a].sort((x, y) => x - y);
          return s.length ? s[Math.floor(s.length / 2)] : 0;
        };
        // use the more open half of the samples: people ease into a breath
        const top = [...opens].sort((x, y) => x - y).slice(Math.floor(opens.length / 2));
        const learned = {};
        if (top.length > 8 && med(top) > 0.08) {
          learned.openT = Math.min(0.55, Math.max(0.2, med(top) * 0.75));
          this.openT = learned.openT;
        }
        const loud = [...overs].sort((x, y) => x - y).slice(Math.floor(overs.length / 2));
        if (loud.length > 8 && med(loud) > 7) {
          learned.audioT = Math.min(14, Math.max(5, med(loud) * 0.6));
          this.audioT = learned.audioT;
        }
        return Object.keys(learned).length ? learned : null;
      },
    };
  }
}
