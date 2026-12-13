# mist

A fogged mirror for your webcam. Point a finger to write on it, make a fist to wipe it, breathe on your laptop to fog it back up.

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:5173 in Chrome or Edge, click **open the mirror**, and allow camera + mic.

The first launch downloads the hand-tracking model (~8 MB) from Google's model storage. To keep a local copy so it works offline:

```bash
npm run models
```

## How to use it

| Do this | What happens |
| --- | --- |
| Point your index finger | Writes, like a fingertip on wet glass (broad calligraphy nib, thick and thin) |
| Make a fist and move it | Wipes a wide, streaky path |
| Hold an open palm still for half a second | Presses a handprint; move it slowly to smear |
| Blow or breathe "haaa" at the laptop | Fog blooms back from where your mouth is |
| Mouse / touch / stylus | Drag to write (stylus pressure works); right-drag or Shift-drag wipes |

Wiped areas stay clear for about 14 seconds, then slowly fog back over. Heavy strokes sometimes drip.

**Keys:** `Space` (hold) breathe · `C` squeegee it clean · `F` fog it all · `[` `]` pen size · `R` record a clip · `S` save a still · `M` mute the mic · `H` hide the dock

Recordings capture only the mirror (no UI) and download as MP4 where the browser supports it, WebM otherwise.

## Tuning

- **Fog thickness:** slider in the dock (saved between visits).
- **Pen size:** `[` / `]` (saved). Default is ~2.6% of the screen width.
- **How long strokes last:** `hold` and `regrow` in `src/fog.js` (`this.settings`).
- **Breath sensitivity:** thresholds in `src/breath.js` (`over > 13 && flat > 0.26`). If it fogs while you talk, raise `13`; if it doesn't hear you, lower it. Laptop mics hear a blow much better than a gentle exhale.
- **Gestures:** `classify()` in `src/hands.js`.

## Build / deploy

```bash
npm run build
```

`dist/` is a static site; it deploys anywhere (Cloudflare Pages, Vercel, Netlify). The camera needs HTTPS, or localhost.

## Tech stack

- **Vite**, plain JavaScript, no framework
- **WebGL2**, hand-written shaders: two-radius blur for the view through fog; a fog simulation that re-condenses and takes breath; instanced calligraphy-nib and wipe stamps; water beads and drips rendered as little lenses
- **MediaPipe Tasks Vision**: Hand Landmarker for gestures, BlazeFace to find your mouth so breath lands in the right place
- **Web Audio**: breath detection (loud + spectrally flat + sustained = breath; speech and music are tonal)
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
