import './style.css';
import { FogRenderer } from './fog.js';
import { Room } from './room.js';
import { Writer } from './writer.js';
import { Drips } from './drips.js';
import { BreathMeter } from './breath.js';
import { HandController } from './hands.js';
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
  : '<span>point to write</span><span>make a fist to wipe</span><span>breathe to fog it up</span>';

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
  mouth: null,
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
  tween(dur, (k) => (fog.steam = -0.2 + 1.45 * k), () => (fog.steam = -1));
}
function squeegee() {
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
  const xh = Math.min(fog.cssH * 0.2, fog.cssW * 0.17);
  return { cx: fog.cssW / 2, baseline: fog.cssH * 0.5 + xh * 0.35, xh };
}
// Everything in the intro runs on the frame clock (not setTimeout), so it stays in order
// however slow the first frames are.
after(0.7, () => {
  const { cx, baseline, xh } = layoutMist();
  const dur = writer.writeMist(cx, baseline, xh);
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
  const videoC = { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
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
  if (withCamera) tween(1.0, (k) => (fog.mix = ease(k)));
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
      const r = tracker.detect(video);
      if (r) {
        hands.update(r);
        state.mouth = r.mouth;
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
  breath.update(dt);
  ui.breathLvl.style.opacity = (breath.level * 0.9).toFixed(3);
  ui.breathLvl.style.transform = `scale(${(0.8 + breath.level * 0.35).toFixed(3)})`;

  // breath: blooms from your mouth if we can see it, else from the bottom of the glass
  const manual = state.keyBreath || state.holdBreath;
  const breathing = breath.active || manual;
  const strength = manual ? 0.85 : breath.strength;
  ui.breath.classList.toggle('hearing', breathing);
  if (breathing) {
    state.breathTime += dt;
    let x = fog.cssW / 2, y = fog.cssH * 0.82;
    if (state.mouth && fog.mix > 0.5) [x, y] = fog.cameraToScreen(state.mouth.x, state.mouth.y);
    const grow = Math.min(1, state.breathTime / 1.5);
    const r = 0.1 + 0.36 * grow * (2 - grow);
    fog.setBreath([
      { x, y, radius: r, rate: 2.8 * strength },
      { x, y: y - fog.cssH * 0.05, radius: r * 2.1, rate: 0.4 * strength },
    ]);
  } else {
    state.breathTime = Math.max(0, state.breathTime - dt * 3);
    fog.setBreath([]);
  }

  drips.update(dt);
  const cursors = [...hands.cursors()];
  if (writer.cursor) cursors.push(writer.cursor);
  if (pointer.cursor) cursors.push(pointer.cursor);
  else if (pointer.hover && state.live) cursors.push(pointer.hover);
  fog.setCursors(cursors);

  fog.render(dt);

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
window.mist = { fog, writer, hands, drips, breath, tracker, steam, squeegee, nib, Stroke };
