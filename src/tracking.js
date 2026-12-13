// MediaPipe wrapper. Hands every camera frame; the face every other frame, which gives us
// where your mouth is, how big your face is on screen, and how open your mouth is
// (the breath gesture).
import { FilesetResolver, HandLandmarker, FaceLandmarker } from '@mediapipe/tasks-vision';

const REMOTE = {
  hand: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  face: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
};

async function pick(local, remote) {
  try {
    const r = await fetch(local, { method: 'HEAD' });
    const type = r.headers.get('content-type') || '';
    if (r.ok && !type.includes('text/html')) return local;
  } catch {
    /* fall through */
  }
  return remote;
}

async function create(Kind, vision, options) {
  try {
    return await Kind.createFromOptions(vision, { ...options, baseOptions: { ...options.baseOptions, delegate: 'GPU' } });
  } catch (e) {
    console.warn('[mist] GPU delegate failed, using CPU', e);
    return Kind.createFromOptions(vision, { ...options, baseOptions: { ...options.baseOptions, delegate: 'CPU' } });
  }
}

const dist = (a, b, w, h) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);

export class Tracker {
  constructor() {
    this.hand = null;
    this.face = null;
    this.n = 0;
    this.lastFace = null;
    this.lastTs = 0;
    this.ms = 0; // average detection time
    this.fps = 0; // tracked frames per second
    this.lastFrameAt = 0;
    this.skip = false;
    this.lastRun = 0;
  }

  async init() {
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    const vision = await FilesetResolver.forVisionTasks(new URL('mediapipe/wasm', base).href);
    const [handPath, facePath] = await Promise.all([
      pick(base + 'models/hand_landmarker.task', REMOTE.hand),
      pick(base + 'models/face_landmarker.task', REMOTE.face),
    ]);
    const facePromise = create(FaceLandmarker, vision, {
      baseOptions: { modelAssetPath: facePath },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    }).catch((e) => {
      console.warn('[mist] face landmarker unavailable; breath falls back to the mic only', e);
      return null;
    });
    this.hand = await create(HandLandmarker, vision, {
      baseOptions: { modelAssetPath: handPath },
      runningMode: 'VIDEO',
      numHands: 2,
      // lower thresholds keep hold of a fast-moving, motion-blurred hand
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.45,
      minTrackingConfidence: 0.4,
    });
    this.face = await facePromise;
  }

  /**
   * Detection runs on the main thread, so it must leave room for rendering. A fast GPU tracks
   * every camera frame; a mid one every other 60 fps frame (30 Hz is plenty for handwriting);
   * a slow one drops to ~20 Hz so drawing never stutters.
   */
  wantsFrame() {
    const now = performance.now();
    const gap = this.ms < 7 ? 0 : this.ms < 13 ? 21 : 45;
    if (now - this.lastRun < gap) return false;
    this.lastRun = now;
    return true;
  }

  detect(video) {
    if (!this.hand || video.readyState < 2) return null;
    let ts = performance.now();
    if (ts <= this.lastTs) ts = this.lastTs + 0.01;
    this.lastTs = ts;
    const t0 = performance.now();
    const res = this.hand.detectForVideo(video, ts);
    const hands = [];
    for (let i = 0; i < (res.landmarks?.length || 0); i++) {
      hands.push({ lm: res.landmarks[i], world: res.worldLandmarks?.[i] || res.landmarks[i] });
    }
    if (this.face && this.n++ % (this.skip ? 4 : 3) === 0) {
      try {
        this.lastFace = this._face(this.face.detectForVideo(video, ts), video, ts) || this._stale(ts);
      } catch (e) {
        console.warn('[mist] face frame failed', e);
      }
    }
    const took = performance.now() - t0;
    this.ms = this.ms ? this.ms + (took - this.ms) * 0.1 : took;
    this.skip = this.ms > 13; // (shown in the debug view)
    if (this.lastFrameAt) this.fps += (1000 / Math.max(1, ts - this.lastFrameAt) - this.fps) * 0.1;
    this.lastFrameAt = ts;
    return { t: ts / 1000, hands, face: this.lastFace };
  }

  _stale(ts) {
    // keep the last face for a moment if the detector blinks, then forget it
    return this.lastFace && ts - this.lastFace.t < 600 ? { ...this.lastFace, open: 0, funnel: 0 } : null;
  }

  _face(r, video, ts) {
    const L = r.faceLandmarks?.[0];
    if (!L) return null;
    const w = video.videoWidth || 1, h = video.videoHeight || 1;
    const shapes = {};
    for (const c of r.faceBlendshapes?.[0]?.categories || []) shapes[c.categoryName] = c.score;
    const faceH = dist(L[10], L[152], w, h) || 1; // forehead to chin
    const gap = dist(L[13], L[14], w, h); // inner lips
    // Openness: the jawOpen blendshape (it measures the jaw, so lips merely parting don't count);
    // lip gap relative to face height only if blendshapes are missing.
    const open = shapes.jawOpen !== undefined ? shapes.jawOpen : Math.min(1, (gap / faceH) * 3.2);
    return {
      t: ts,
      x: (L[13].x + L[14].x) / 2, // mouth centre, normalized video coords
      y: (L[13].y + L[14].y) / 2,
      w: dist(L[234], L[454], w, h) / w, // face width as a fraction of the video width
      open,
      funnel: Math.max(shapes.mouthFunnel || 0, shapes.mouthPucker || 0),
    };
  }
}
