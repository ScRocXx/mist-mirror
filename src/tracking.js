// MediaPipe wrapper: hands every camera frame, the face (for where your breath lands) every few.
import { FilesetResolver, HandLandmarker, FaceDetector } from '@mediapipe/tasks-vision';

const REMOTE = {
  hand: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  face: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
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

export class Tracker {
  constructor() {
    this.hand = null;
    this.face = null;
    this.n = 0;
    this.lastFace = null;
    this.lastTs = 0;
  }

  async init() {
    const wasm = new URL('mediapipe/wasm', new URL(import.meta.env.BASE_URL, location.href)).href;
    const vision = await FilesetResolver.forVisionTasks(wasm);
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    const [handPath, facePath] = await Promise.all([
      pick(base + 'models/hand_landmarker.task', REMOTE.hand),
      pick(base + 'models/blaze_face_short_range.tflite', REMOTE.face),
    ]);
    this.hand = await create(HandLandmarker, vision, {
      baseOptions: { modelAssetPath: handPath },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.55,
      minTrackingConfidence: 0.5,
    });
    try {
      this.face = await create(FaceDetector, vision, {
        baseOptions: { modelAssetPath: facePath },
        runningMode: 'VIDEO',
        minDetectionConfidence: 0.5,
      });
    } catch (e) {
      console.warn('[mist] face detector unavailable; breath will bloom from the bottom', e);
    }
  }

  detect(video) {
    if (!this.hand || video.readyState < 2) return null;
    let ts = performance.now();
    if (ts <= this.lastTs) ts = this.lastTs + 0.01;
    this.lastTs = ts;
    const res = this.hand.detectForVideo(video, ts);
    const hands = [];
    const seen = {};
    for (let i = 0; i < (res.landmarks?.length || 0); i++) {
      let key = res.handedness?.[i]?.[0]?.categoryName || `h${i}`;
      if (seen[key]) key += i;
      seen[key] = true;
      hands.push({ key, lm: res.landmarks[i], world: res.worldLandmarks?.[i] || res.landmarks[i] });
    }
    if (this.face && this.n++ % 3 === 0) {
      try {
        const f = this.face.detectForVideo(video, ts);
        const det = f.detections?.[0];
        const mouth = det?.keypoints?.[3];
        this.lastFace = mouth ? { x: mouth.x, y: mouth.y, t: ts } : this.lastFace && ts - this.lastFace.t < 1500 ? this.lastFace : null;
      } catch {
        /* ignore */
      }
    }
    return { t: ts / 1000, hands, mouth: this.lastFace };
  }
}
