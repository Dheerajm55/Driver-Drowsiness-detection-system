# DrowseGuard — Driver Drowsiness Detection System

A fully browser-based real-time drowsiness detection system using MediaPipe Face Mesh and Eye Aspect Ratio (EAR) analysis. No backend, no Python — runs entirely in the browser.

---

## Features

- **Real-time eye tracking** via MediaPipe Face Mesh (468 landmarks)
- **Eye Aspect Ratio (EAR)** algorithm to detect closed eyes
- **Adaptive calibration** — learns your personal EAR baseline before monitoring
- **3-second alarm trigger** — if eyes stay closed, a loud audio alarm fires
- **Looping alarm** via Web Audio API (no external sound files needed)
- **Stop Alarm button** — large emergency button to silence and reset
- **Session stats** — alerts, blinks, uptime, FPS
- **Face-not-detected warning**
- **Canvas overlay** — draws eye landmarks in real time
- **Flashing red overlay** during drowsiness alert
- **Fully responsive** — works on desktop and mobile

---

## Folder Structure

```
drowsiness-detector/
├── index.html       ← Main app shell
├── style.css        ← Dark futuristic HUD theme
├── script.js        ← All detection logic
├── assets/          ← Icons / future sound assets
└── README.md        ← This file
```

---

## How to Run

### Option A — Local (recommended)
1. Clone or unzip the folder
2. Serve with any static server:
   ```bash
   npx serve .
   # or
   python3 -m http.server 8080
   ```
3. Open `http://localhost:8080` in Chrome or Edge
4. Allow camera access when prompted

> **Note:** Do NOT open `index.html` directly via `file://` — browsers block webcam access on file:// origins. You must use a local server.

### Option B — Deploy
Upload the folder to any static host (Netlify, Vercel, GitHub Pages). HTTPS is required for webcam access.

---

## How It Works

### Eye Aspect Ratio (EAR)
Based on the paper by Soukupová & Čech (2016):

```
EAR = (|p2−p6| + |p3−p5|) / (2 × |p1−p4|)
```

Where p1–p6 are the 6 eye landmark points. When eyes are open, EAR ≈ 0.25–0.35. When closed, it drops below ~0.21.

### Detection Pipeline
1. **Calibration (3s):** Samples your open-eye EAR baseline and sets an adaptive threshold at 75% of your average
2. **Frame-by-frame:** MediaPipe sends each webcam frame through Face Mesh
3. **EAR computed** for both eyes, averaged
4. **If EAR < threshold** for ≥ 3 consecutive seconds → alarm triggers
5. **Alarm resets** only when the user presses STOP ALARM

---

## Browser Compatibility

| Browser | Status |
|---------|--------|
| Chrome 90+ | ✅ Full support |
| Edge 90+   | ✅ Full support |
| Firefox    | ⚠ MediaPipe may have issues |
| Safari     | ⚠ Limited WebRTC support |
| Mobile Chrome | ✅ Works (use front camera) |

---

## Configuration (script.js)

```js
const CONFIG = {
  EAR_THRESHOLD:       0.21,   // Fallback EAR threshold
  ALARM_TRIGGER_SECS:  3.0,    // Seconds before alarm fires
  CALIBRATION_MS:      3000,   // Calibration duration
};
```

---

## Privacy
All processing is done **locally in your browser**. No video, images, or data are sent to any server.
# Driver-Drowsiness-detection-system
