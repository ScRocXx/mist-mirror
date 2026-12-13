import './style.css';
import { FogRenderer } from './fog.js';
import { Room } from './room.js';
import { Writer, MIST_DRIP_POINTS } from './writer.js';
import { Drips } from './drips.js';
import { BreathMeter } from './breath.js';
import { HandController, HAND_LINKS } from './hands.js';
import { Tracker } from './tracking.js';
import { Stroke, nib } from './pen.js';

const $ = (id) => document.getElementById(id);
const canvas = $('glass');
const video = $('cam');
const ui = {
  start: $('intro'),
  open: $('open'),
  hint: $('hint'),
  dock: $('dock'),
  density: $('density'),
  breath: $('b-breath'),
  breathLvl: $('b-breath').querySelector('.lvl'),
  clear: $('b-clear'),
  rec: $('b-rec'),
  recTime: $('b-rec').querySelector('.time'),
  snap: $('b-snap'),
  toast: $('toast'),
};
ui.hint.innerHTML = matchMedia('(pointer: coarse)').matches && !navigator.mediaDevices
  ? '<span>drag to write</span>'
  : '<span>point to write</span><span>two fingers to move</span><span>open hand to wipe</span><span>breathe to fog</span>';

let fog;
try {
  fog = new FogRenderer(canvas);
} catch (e) {
  document.body.innerHTML = `<p style="font:15px system-ui;color:#fff;text-align:center;margin-top:40vh">mist needs WebGL2. Try a recent Chrome, Edge, Safari or Firefox.</p>`;
  throw e;
}

const room = new Room();
fog.setSourceA(room.canvas);
const drips = new Drips(fog);
const writer = new Writer(fog);
const breath = new BreathMeter();
const tracker = new Tracker();
const hands = new HandController(fog, drips, { onFirstStroke: () => dismissHint() });

const state = {
  live: false,
  keyBreath: false,
  holdBreath: false,
  breathTime: 0,
  face: null,
  calib: null,
  snap: false,
  hintTimer: 0,
};

/* ---------- settings ---------- */

const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem('mist.' + k);
      return v === null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('mist.' + k, JSON.stringify(v));
    } catch {
      /* private mode */
    }
  },
};
fog.settings.density = store.get('density', 0.56);
ui.density.value = fog.settings.density;
const paintSlider = () => ui.density.style.setProperty('--p', `${((ui.density.value - ui.density.min) / (ui.density.max - ui.density.min)) * 100}%`);
paintSlider();
nib.scale = store.get('nib', 1);
breath.openT = Math.max(0.2, store.get('openT', breath.openT));
breath.audioT = store.get('audioT', breath.audioT);
ui.density.addEventListener('input', () => {
  fog.settings.density = +ui.density.value;
  store.set('density', fog.settings.density);
  paintSlider();
});

/* ---------- tiny tween system ---------- */

const tweens = [];
function tween(dur, fn, done) {
  tweens.push({ t: 0, dur, fn, done });
}
function after(sec, fn) {
  tween(sec, () => {}, fn);
}
const ease = (x) => 1 - Math.pow(1 - x, 3);
function steam(dur = 2.4) {
  drips.clear();
  tween(dur, (k) => (fog.steam = -0.2 + 1.45 * k), () => (fog.steam = -1));
}
function squeegee() {
  drips.clear();
  tween(0.9, (k) => (fog.sweep = -0.02 + 1.06 * ease(k)), () => (fog.sweep = -1));
}

/* ---------- toast / hint ---------- */

let toastTimer;
function toast(msg, ms = 2600) {
  ui.toast.textContent = msg;
  ui.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('show'), ms);
}
function showHint() {
  ui.hint.classList.add('show');
  clearTimeout(state.hintTimer);
  state.hintTimer = setTimeout(dismissHint, 7000);
}
function dismissHint() {
  ui.hint.classList.remove('show');
}

/* ---------- idle UI ---------- */

let idleTimer;
let dockHover = false;
ui.dock.addEventListener('pointerenter', () => (dockHover = true));
ui.dock.addEventListener('pointerleave', () => (dockHover = false));
function wake() {
  if (!state.live) return;
  ui.dock.classList.add('show');
  ui.dock.setAttribute('aria-hidden', 'false');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(function idle() {
    if (dockHover || recorder) {
      idleTimer = setTimeout(idle, 1200);
      return;
    }
    ui.dock.classList.remove('show');
    ui.dock.setAttribute('aria-hidden', 'true');
  }, 2800);
}
window.addEventListener('pointermove', wake, { passive: true });
window.addEventListener('pointerdown', wake, { passive: true });

/* ---------- intro ---------- */

fog.fade = 0;
tween(1.4, (k) => (fog.fade = ease(k)));
function layoutMist() {
  const xh = Math.min(fog.cssH * 0.19, fog.cssW * 0.28);
  return { cx: fog.cssW / 2, baseline: fog.cssH * 0.5 + xh * 0.35, xh };
}
// Everything in the intro runs on the frame clock (not setTimeout), so it stays in order
// however slow the first frames are.
after(0.7, () => {
  const { cx, baseline, xh } = layoutMist();
  const dur = writer.writeMist(cx, baseline, xh);
  // once it's written, a couple of drops gather at the bottoms of the letters and run
  after(dur + 0.3, () => {
    const pts = [...MIST_DRIP_POINTS].sort(() => Math.random() - 0.5).slice(0, 2);
    pts.forEach(([ux, uy], i) => {
      const [x, y] = writer.toScreen(ux, uy);
      drips.spawn(x, y + xh * 0.03, 0.9 + xh / 400, { mass: 50 + Math.random() * 60 + xh * 0.3, swell: 0.7 + i * 0.9 });
    });
  });
  after(dur * 0.7, () => {
    if (state.live) return;
    ui.start.classList.add('show');
    ui.start.style.top = `${Math.min(fog.cssH - 120, baseline + xh * 0.9)}px`;
  });
});

/* ---------- camera ---------- */

async function openMirror() {
  ui.open.disabled = true;
  let stream;
  const videoC = { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } };
  const audioC = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: videoC, audio: audioC });
  } catch (e) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoC });
      toast('no mic — hold space to breathe instead', 3600);
    } catch (e2) {
      ui.open.disabled = false;
      const msg = e2?.name === 'NotAllowedError'
        ? 'camera blocked — allow it from the address bar, then try again'
        : 'no camera found — you can still draw with the mouse';
      toast(msg, 5000);
      if (e2?.name !== 'NotAllowedError') goLive(false);
      return;
    }
  }
  video.srcObject = stream;
  try {
    await video.play();
  } catch {
    /* autoplay with muted should be fine */
  }
  await new Promise((r) => (video.readyState >= 2 ? r() : video.addEventListener('loadeddata', r, { once: true })));
  fog.setCamera(video, true);
  if (stream.getAudioTracks().length) {
    try {
      await breath.start(stream);
    } catch (e) {
      console.warn('[mist] mic analysis failed', e);
    }
  }
  updateBreathBtn();
  goLive(true);
  startTracking();
}

function goLive(withCamera) {
  state.live = true;
  ui.start.classList.remove('show');
  ui.start.classList.add('gone');
  document.body.classList.add('live');
  if (withCamera) tween(1.4, (k) => (fog.mix = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2));
  // let "mist" show you through its letters for a beat, then the steam comes back
  // (waiting for the wordmark to finish if you clicked early)
  const resteam = () => {
    if (writer.busy) return after(0.2, resteam);
    steam(2.6);
    after(1.5, showHint);
  };
  after(withCamera ? 2.2 : 0.6, resteam);
  wake();
}

ui.open.addEventListener('click', openMirror);

/* ---------- tracking ---------- */

async function startTracking() {
  try {
    await tracker.init();
  } catch (e) {
    console.warn('[mist] hand tracking unavailable', e);
    toast('hand tracking couldn’t load — you can draw with the mouse or touch', 5000);
    return;
  }
  const step = () => {
    try {
      const r = tracker.wantsFrame() ? tracker.detect(video) : null;
      if (r) {
        hands.update(r);
        state.face = r.face;
      }
    } catch (e) {
      console.warn('[mist] tracking frame failed', e);
    }
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(step);
    else setTimeout(step, 33);
  };
  step();
}

/* ---------- mouse, touch, stylus ---------- */

const pointer = { id: null, mode: null, stroke: null, last: null, cursor: null, hover: null };
canvas.addEventListener('pointerleave', () => (pointer.hover = null));
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  if (pointer.id !== null) return;
  canvas.setPointerCapture(e.pointerId);
  pointer.id = e.pointerId;
  pointer.mode = e.button === 2 || e.shiftKey ? 'wipe' : 'pen';
  pointer.last = [e.clientX, e.clientY];
  if (pointer.mode === 'pen') {
    pointer.stroke = new Stroke(fog);
    pointer.stroke.add(e.clientX, e.clientY, e.timeStamp / 1000, pressureOf(e));
    dismissHint();
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') pointer.hover = { x: e.clientX, y: e.clientY, mode: 2, size: 9 };
  if (e.pointerId !== pointer.id) return;
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of evs.length ? evs : [e]) {
    const x = ev.clientX, y = ev.clientY;
    if (pointer.mode === 'pen') {
      pointer.stroke.add(x, y, ev.timeStamp / 1000, pressureOf(ev));
      pointer.cursor = { x, y, mode: 1, size: 10 };
    } else {
      const r = Math.max(34, Math.min(fog.cssW, fog.cssH) * 0.06);
      const [lx, ly] = pointer.last;
      fog.capsule(lx, ly, x, y, r, r * 0.28, 0.55, 0);
      drips.onWipe(x, y, r, Math.hypot(x - lx, y - ly));
    }
    pointer.last = [x, y];
  }
});
const endPointer = (e) => {
  if (e.pointerId !== pointer.id) return;
  if (pointer.stroke) {
    pointer.stroke.end();
    drips.onStroke(pointer.stroke);
  }
  pointer.id = null;
  pointer.stroke = null;
  pointer.cursor = null;
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
function pressureOf(e) {
  return e.pointerType === 'pen' ? 0.45 + Math.min(1, e.pressure || 0.5) * 0.9 : 1;
}

/* ---------- breath button + keys ---------- */

function updateBreathBtn() {
  ui.breath.classList.toggle('off', !breath.enabled);
}
let holdTimer = null, held = false;
ui.breath.addEventListener('pointerdown', () => {
  held = false;
  holdTimer = setTimeout(() => {
    held = true;
    state.holdBreath = true;
  }, 220);
});
const releaseBreathBtn = () => {
  clearTimeout(holdTimer);
  state.holdBreath = false;
};
ui.breath.addEventListener('pointerup', releaseBreathBtn);
ui.breath.addEventListener('pointerleave', releaseBreathBtn);
ui.breath.addEventListener('click', () => {
  if (held) return;
  if (!breath.analyser) {
    toast('no mic — hold this button or space to breathe');
    return;
  }
  breath.setEnabled(!breath.enabled);
  updateBreathBtn();
  toast(breath.enabled ? 'listening for your breath' : 'mic muted — hold space to breathe', 1800);
});

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement && e.key !== ' ') return;
  wake();
  switch (e.key) {
    case ' ':
      state.keyBreath = true;
      e.preventDefault();
      break;
    case 'c':
    case 'C':
      squeegee();
      break;
    case 'f':
    case 'F':
      steam(1.8);
      break;
    case '[':
      nib.scale = Math.max(0.5, +(nib.scale - 0.1).toFixed(2));
      store.set('nib', nib.scale);
      toast(`pen ${Math.round(nib.scale * 100)}%`, 900);
      break;
    case ']':
      nib.scale = Math.min(2, +(nib.scale + 0.1).toFixed(2));
      store.set('nib', nib.scale);
      toast(`pen ${Math.round(nib.scale * 100)}%`, 900);
      break;
    case 'h':
    case 'H':
      clearTimeout(idleTimer);
      ui.dock.classList.toggle('show');
      return;
    case 'r':
    case 'R':
      if (!e.repeat) toggleRecord();
      break;
    case 's':
    case 'S':
      if (!e.repeat) state.snap = true;
      break;
    case 'b':
    case 'B':
      if (!e.repeat) calibrate();
      break;
    case 'd':
    case 'D':
      debug.on = !debug.on;
      debug.canvas.style.display = debug.on ? 'block' : 'none';
      break;
    case 'm':
    case 'M':
      ui.breath.click();
      break;
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key === ' ') state.keyBreath = false;
});
window.addEventListener('blur', () => (state.keyBreath = false));

/* ---------- capture ---------- */

let recorder = null, chunks = [], recStart = 0, recTick = null;
function pickMime() {
  const opts = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
  return opts.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function toggleRecord() {
  if (recorder) {
    recorder.stop();
    return;
  }
  if (!window.MediaRecorder || !canvas.captureStream) {
    toast('recording isn’t supported in this browser');
    return;
  }
  const mime = pickMime();
  const stream = canvas.captureStream(30);
  recorder = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: 14e6 });
  chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => {
    const type = recorder.mimeType || mime || 'video/webm';
    download(new Blob(chunks, { type }), `mist-${stamp()}.${type.includes('mp4') ? 'mp4' : 'webm'}`);
    stream.getTracks().forEach((t) => t.stop());
    recorder = null;
    clearInterval(recTick);
    ui.rec.classList.remove('on');
    toast('clip saved', 1600);
  };
  recorder.start(500);
  recStart = performance.now();
  ui.rec.classList.add('on');
  const tick = () => {
    const s = Math.floor((performance.now() - recStart) / 1000);
    ui.recTime.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  tick();
  recTick = setInterval(tick, 250);
}
ui.rec.addEventListener('click', toggleRecord);
ui.snap.addEventListener('click', () => (state.snap = true));
ui.clear.addEventListener('click', () => squeegee());

/* ---------- breath calibration (B) ---------- */

function calibrate() {
  if (state.calib || !state.live) return;
  if (!state.face && !breath.enabled) {
    toast('need your face in view (or the mic on) to learn your breath', 3000);
    return;
  }
  let n = 3;
  const tick = () => {
    if (n > 0) {
      toast(`breathe on the glass like it's a mirror · ${n}`, 1100);
      n--;
      return after(1, tick);
    }
    const learned = state.calib.finish();
    state.calib = null;
    if (learned) {
      for (const [k, v] of Object.entries(learned)) store.set(k, v);
      toast('got it — that’s your breath now', 2200);
    } else toast('didn’t catch that — open your mouth a bit more and try B again', 3200);
  };
  toast('get ready…', 900);
  after(1, () => {
    state.calib = breath.calibration();
    tick();
  });
}

/* ---------- debug overlay (D) ---------- */

const debug = { on: false, canvas: document.createElement('canvas') };
debug.canvas.id = 'debug';
document.body.appendChild(debug.canvas);
debug.ctx = debug.canvas.getContext('2d');
const POSE_COLOR = { point: '#7fe3ff', open: '#b6ffcf', fist: '#ffd27f', other: '#ffffff', none: '#999' };
function drawDebug() {
  const c = debug.canvas, g = debug.ctx;
  const dpr = Math.min(2, devicePixelRatio || 1);
  if (c.width !== Math.round(innerWidth * dpr)) {
    c.width = Math.round(innerWidth * dpr);
    c.height = Math.round(innerHeight * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, innerWidth, innerHeight);
  g.lineWidth = 2;
  g.font = '600 13px ui-sans-serif, system-ui, sans-serif';
  for (const h of hands.debug()) {
    if (!h.L) continue;
    const col = POSE_COLOR[h.pose] || '#fff';
    g.strokeStyle = col;
    g.fillStyle = col;
    g.globalAlpha = h.missing > 0 ? 0.35 : 0.9;
    g.beginPath();
    for (const [a, b] of HAND_LINKS) {
      g.moveTo(h.L[a][0], h.L[a][1]);
      g.lineTo(h.L[b][0], h.L[b][1]);
    }
    g.stroke();
    for (const p of h.L) {
      g.beginPath();
      g.arc(p[0], p[1], 3, 0, Math.PI * 2);
      g.fill();
    }
    g.fillText(h.pose === h.raw ? h.pose : `${h.pose} (${h.raw})`, h.L[0][0] + 10, h.L[0][1] + 22);
  }
  g.globalAlpha = 1;
  g.fillStyle = 'rgba(10,14,24,0.55)';
  g.fillRect(12, 12, 236, 78);
  g.fillStyle = '#fff';
  g.fillText(`tracking ${tracker.fps.toFixed(0)} fps · ${tracker.ms.toFixed(1)} ms${tracker.skip ? ' · skipping' : ''}`, 22, 34);
  g.fillText(`hands ${hands.debug().length} · mouth ${state.face ? `open ${breath.open.toFixed(2)} / ${breath.openT.toFixed(2)}` : '—'}`, 22, 54);
  g.fillText(`mic ${(breath.level * 100).toFixed(0)}% · flat ${breath.flat.toFixed(2)} · ${breath.source ? 'BREATH: ' + breath.source : ''}`, 22, 74);
}

/* ---------- resize ---------- */

let resizeRaf = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => fog.resize());
});

/* ---------- main loop ---------- */

let lastT = performance.now();
function frame(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastT) / 1000));
  lastT = now;

  if (fog.mix < 1) {
    room.draw(dt);
    fog.refreshSourceA();
  }
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t += dt;
    const k = Math.min(1, tw.t / tw.dur);
    tw.fn(k);
    if (k >= 1) {
      tweens.splice(i, 1);
      tw.done?.();
    }
  }

  writer.update(dt);
  const nowMs = performance.now();
  breath.update(dt, fog.mix > 0.5 ? state.face : null, nowMs);
  if (state.calib) state.calib.sample(state.face, nowMs);
  ui.breathLvl.style.opacity = (breath.level * 0.9).toFixed(3);
  ui.breathLvl.style.transform = `scale(${(0.8 + breath.level * 0.35).toFixed(3)})`;

  // breath: blooms from your mouth if we can see it, else from the bottom of the glass
  const manual = state.keyBreath || state.holdBreath;
  const breathing = breath.active || manual;
  const strength = manual ? 1 : breath.strength;
  ui.breath.classList.toggle('hearing', breathing);
  if (breathing) {
    state.breathTime += dt;
    // The cloud lands where your mouth is and is sized by your face, like breath on a real
    // mirror: a dense patch round your mouth with a softer halo, the same on a phone or a monitor.
    let x = fog.cssW / 2, y = fog.cssH * 0.78;
    let faceW = Math.min(fog.cssW, fog.cssH) * 0.28;
    const face = state.face;
    if (face && fog.mix > 0.5) {
      [x, y] = fog.cameraToScreen(face.x, face.y);
      faceW = (face.w * fog.cssW) / fog.coverXf(fog.srcB)[0];
    }
    const k = Math.min(1, state.breathTime / 1.0);
    const grow = 1 - (1 - k) * (1 - k);
    const r = (faceW * (0.4 + 0.55 * grow)) / fog.cssH;
    const s = 0.6 + 0.4 * strength;
    fog.setBreath([
      { x, y, radius: r, rate: 7.5 * s },
      { x, y, radius: r * 1.7, rate: 0.5 * s },
    ]);
  } else {
    state.breathTime = Math.max(0, state.breathTime - dt * 3);
    fog.setBreath([]);
  }

  drips.update(dt);
  // hand cursors update at tracking rate (~30 Hz); ease them at frame rate so they glide
  const handCur = hands.cursors();
  state.curs = handCur.map((c, i) => {
    const p = state.curs?.[i];
    if (!p || Math.hypot(c.x - p.x, c.y - p.y) > 220) return { ...c };
    const k = Math.min(1, dt * 30);
    return { ...c, x: p.x + (c.x - p.x) * k, y: p.y + (c.y - p.y) * k };
  });
  const cursors = [...state.curs];
  if (writer.cursor) cursors.push(writer.cursor);
  if (pointer.cursor) cursors.push(pointer.cursor);
  else if (pointer.hover && state.live) cursors.push(pointer.hover);
  fog.setCursors(cursors);

  fog.render(dt);
  if (debug.on) drawDebug();

  if (state.snap) {
    state.snap = false;
    canvas.toBlob((b) => b && download(b, `mist-${stamp()}.png`), 'image/png');
    toast('still saved', 1400);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  toast('the graphics card reset — reload to continue', 8000);
});

// handy for poking at it from the console
window.mist = { fog, writer, hands, drips, breath, tracker, steam, squeegee, nib, Stroke, state };
