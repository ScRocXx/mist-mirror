# mist

A fogged mirror for your webcam. Point a finger to write on it, make a fist to wipe it, breathe on your laptop to fog it back up.

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:5173 in Chrome or Edge, click **open the mirror**, and allow camera + mic.

The first launch downloads the hand and face models (~11 MB) from Google's model storage. To keep a local copy so it works offline:

```bash
npm run models
```

## How to use it

| Do this | What happens |
| --- | --- |
| Point your index finger | Writes, like a fingertip on wet glass (broad calligraphy nib, thick and thin) |
| Open hand (all fingers out) | Wipes with your whole hand — palm and fingers, streaky like real skin on glass. Hold it still to leave a handprint |
| Two fingers up (a V) | Pen up: move without writing. The ring shows exactly where your next stroke will start |
| Make a fist | Also pen up |
| Breathe on it: open your mouth like "haaa" and hold it | Fog blooms around your mouth and a little beyond, like breath on a real mirror |
| Mouse / touch / stylus | Drag to write (stylus pressure works); right-drag or Shift-drag wipes |

Writing stays crisp for about a minute, then the fog very slowly creeps back: edges soften first, it's about a third gone at 2½ min, and by ~3 min it's a fresh fogged mirror again (breathe on it or press `C`/`F` to clear sooner). Water collects like on a real mirror: around 1½ min beads at the bottom of heavy strokes swell and creep a little; around 2–2½ min some get heavy enough to properly run, wandering slightly, snagging and leaving droplets behind, thin where they run fast.

**Writing tips:** write bigger than feels natural (arm, not wrist). Lift the pen between letters or words with a V, not a fist; in a V your fingertip stays put. A quick point-and-lift makes a dot. `[` / `]` change the pen size.

**Breath** is read from your mouth (camera) and your mic together. Opening your mouth wider than when you talk and holding it is a breath; talking isn't, because the jaw keeps moving. A blow (rounded lips) works too, and so does a strong breath the mic hears. If the camera sees your mouth closed, the mic is ignored. **Press `B` once to calibrate:** breathe on the glass for 3 seconds and mist learns how wide *you* open and how loud your breath is on *your* mic (saved).

**Keys:** `Space` (hold) breathe · `B` learn my breath · `C` squeegee it clean · `F` fog it all · `[` `]` pen size · `R` record a clip · `S` save a still · `M` mute the mic · `H` hide the dock · `D` debug view

**Debug view (`D`)** draws what the tracker sees: your hand skeleton coloured by pose (blue = writing, green = wiping, yellow = fist), tracking fps, how open your mouth is vs. your threshold, and what the mic hears. If something misbehaves, press `D` and you'll see why.

Recordings capture only the mirror (no UI) and download as MP4 where the browser supports it, WebM otherwise.

## Tuning

- **Fog thickness:** slider in the dock (saved between visits).
- **Pen size:** `[` / `]` (saved). Default is ~2.6% of the screen width.
- **How long strokes last:** `hold` and `regrow` in `src/fog.js` (`this.settings`).
- **When drips happen:** `addSource()` in `src/drips.js` (`creepAt` ~80–100 s, `runAt` ~115–150 s).
- **Fog colour:** `haze` in `src/fog.js`, plus the desaturate/tint line in the composite shader (`src/shaders.js`).
- **Breath:** press `B` first. Manual thresholds are `openT` / `audioT` in `src/breath.js`; patch size is in the breath block of `src/main.js` (it scales with your face).
- **Gestures:** `classify()` in `src/hands.js`.

## Build / deploy

```bash
npm run build
```

`dist/` is a static site; it deploys anywhere (Cloudflare Pages, Vercel, Netlify). The camera needs HTTPS, or localhost.

## Tech stack

- **Vite**, plain JavaScript, no framework
- **WebGL2**, hand-written shaders: two-radius blur for the view through fog; a fog simulation that re-condenses and takes breath; instanced calligraphy-nib and wipe stamps; water beads and drips rendered as little lenses
- **MediaPipe Tasks Vision**: Hand Landmarker for gestures; Face Landmarker (mouth landmarks + jawOpen/mouthFunnel blendshapes) for the breath gesture, where it lands and how big it is
- **Web Audio**: the mic half of breath detection (loud + spectrally flat + sustained = breath; speech and music are tonal)
- **One Euro filter** for jitter-free fingertip writing
- **MediaRecorder** for clips

Nothing leaves your device. Video and audio are processed locally in the browser.

## Files

```
src/
  main.js      wiring: intro, camera, input, breath, recording
  fog.js       the renderer (all GPU passes)
  shaders.js   GLSL
  pen.js       One Euro filter + calligraphy strokes
  hands.js     gestures -> glass contact
  tracking.js  MediaPipe wrapper
  breath.js    mic breath detector
  drips.js     drips
  writer.js    the self-writing "mist" intro
  room.js      what's behind the glass before the camera turns on
```
