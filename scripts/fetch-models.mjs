// Optional: downloads the two tracking models into public/models so mist works offline.
// Without this, the app loads them from Google's model storage at startup.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dest = join(root, 'public', 'models');
mkdirSync(dest, { recursive: true });

const models = {
  'hand_landmarker.task':
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  'blaze_face_short_range.tflite':
    'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
};

for (const [name, url] of Object.entries(models)) {
  process.stdout.write(`[mist] ${name} ... `);
  const res = await fetch(url);
  if (!res.ok) {
    console.log(`failed (${res.status})`);
    process.exitCode = 1;
    continue;
  }
  writeFileSync(join(dest, name), Buffer.from(await res.arrayBuffer()));
  console.log('ok');
}
