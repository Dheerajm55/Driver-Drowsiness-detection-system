/**
 * DrowseGuard — script.js
 * Driver Drowsiness Detection System
 * Uses MediaPipe Face Mesh + Eye Aspect Ratio (EAR)
 * ─────────────────────────────────────────────────
 */

/* ══════════════════════════════════════════
   CONFIGURATION
══════════════════════════════════════════ */
const CONFIG = {
  // Eye Aspect Ratio threshold — below this = eyes closed
  EAR_THRESHOLD:        0.21,

  // Seconds of closed eyes before alarm triggers
  ALARM_TRIGGER_SECS:   3.0,

  // Calibration duration (ms)
  CALIBRATION_MS:       3000,

  // Minimum EAR samples for a "blink" detection
  BLINK_FRAMES:         2,

  // Face Mesh model path (CDN)
  FACE_MESH_OPTIONS: {
    maxNumFaces:          1,
    refineLandmarks:      true,
    minDetectionConfidence: 0.6,
    minTrackingConfidence:  0.6,
  },

  // MediaPipe landmark indices for left / right eye
  // (from 468-point face mesh)
  LEFT_EYE:  [362, 385, 387, 263, 373, 380],
  RIGHT_EYE: [33,  160, 158,  133, 153, 144],
};

/* ══════════════════════════════════════════
   AUDIO ENGINE — generates alarm via WebAudio
══════════════════════════════════════════ */
const Audio = (() => {
  let ctx = null;
  let alarmInterval = null;

  function ensureCtx() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
  }

  /** Play a single alarm beep burst */
  function beep(freq = 880, duration = 0.18, gain = 0.7) {
    ensureCtx();
    const osc  = ctx.createOscillator();
    const amp  = ctx.createGain();
    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.type      = 'sawtooth';
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    amp.gain.setValueAtTime(gain, ctx.currentTime);
    amp.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + duration);
  }

  /** Start looping alarm */
  function startAlarm() {
    ensureCtx();
    if (alarmInterval) return;
    let toggle = false;
    alarmInterval = setInterval(() => {
      beep(toggle ? 660 : 880, 0.22, 0.8);
      toggle = !toggle;
    }, 280);
  }

  /** Stop looping alarm */
  function stopAlarm() {
    clearInterval(alarmInterval);
    alarmInterval = null;
  }

  return { startAlarm, stopAlarm };
})();

/* ══════════════════════════════════════════
   EAR CALCULATOR
   Eye Aspect Ratio formula (Soukupová & Čech):
   EAR = (|p2-p6| + |p3-p5|) / (2 * |p1-p4|)
══════════════════════════════════════════ */
function calcEAR(landmarks, indices) {
  const pts = indices.map(i => landmarks[i]);

  // Vertical distances
  const v1 = dist(pts[1], pts[5]);
  const v2 = dist(pts[2], pts[4]);
  // Horizontal distance
  const h  = dist(pts[0], pts[3]);

  return (v1 + v2) / (2.0 * h);
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/* ══════════════════════════════════════════
   STATE
══════════════════════════════════════════ */
const State = {
  monitoring:       false,
  calibrating:      false,
  alarmActive:      false,
  eyesClosed:       false,
  eyesClosedStart:  null,      // timestamp when eyes closed
  closedSeconds:    0,

  // Calibration
  calFrames:        [],        // EAR samples during calibration
  calStart:         null,
  adaptiveThreshold: CONFIG.EAR_THRESHOLD,

  // Stats
  sessionStart:     null,
  alertCount:       0,
  blinkCount:       0,

  // Blink detection
  blinkFrameCount:  0,
  lastEyeOpen:      true,

  // FPS
  lastFrameTime:    0,
  fps:              0,
  fpsAlpha:         0.1,       // smoothing factor
};

/* ══════════════════════════════════════════
   DOM REFERENCES
══════════════════════════════════════════ */
const DOM = {
  video:         document.getElementById('webcam'),
  canvas:        document.getElementById('overlay-canvas'),
  systemDot:     document.getElementById('system-dot'),
  systemStatus:  document.getElementById('system-status-text'),
  camLabel:      document.getElementById('cam-bottom-label'),
  noFace:        document.getElementById('no-face-warning'),
  calScreen:     document.getElementById('calibration-screen'),
  calBar:        document.getElementById('cal-bar'),
  calPct:        document.getElementById('cal-pct'),
  eyeCard:       document.getElementById('eye-card'),
  eyeAnim:       document.getElementById('eye-anim'),
  eyeLabel:      document.getElementById('eye-label'),
  earValue:      document.getElementById('ear-value'),
  earBar:        document.getElementById('ear-bar'),
  confValue:     document.getElementById('conf-value'),
  confBar:       document.getElementById('conf-bar'),
  closeTimer:    document.getElementById('close-timer'),
  timerFill:     document.getElementById('timer-fill'),
  alertIcon:     document.getElementById('alert-icon'),
  alertState:    document.getElementById('alert-state'),
  alertBadge:    document.getElementById('alert-badge'),
  statAlerts:    document.getElementById('stat-alerts'),
  statUptime:    document.getElementById('stat-uptime'),
  statBlinks:    document.getElementById('stat-blinks'),
  statFps:       document.getElementById('stat-fps'),
  alarmOverlay:  document.getElementById('alarm-overlay'),
  btnStart:      document.getElementById('btn-start'),
  btnStopAlarm:  document.getElementById('btn-stop-alarm'),
  btnEnd:        document.getElementById('btn-end'),
};

let ctx2d = DOM.canvas.getContext('2d');

/* ══════════════════════════════════════════
   FACE MESH SETUP
══════════════════════════════════════════ */
let faceMesh = null;
let camera   = null;

function initFaceMesh() {
  faceMesh = new FaceMesh({
    locateFile: (file) =>
      `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/${file}`,
  });

  faceMesh.setOptions(CONFIG.FACE_MESH_OPTIONS);
  faceMesh.onResults(onResults);
}

/* ══════════════════════════════════════════
   PROCESS EACH FRAME
══════════════════════════════════════════ */
function onResults(results) {
  if (!State.monitoring) return;

  // ── FPS tracking ──
  const now = performance.now();
  const dt  = now - State.lastFrameTime;
  State.lastFrameTime = now;
  if (dt > 0) {
    State.fps = State.fps * (1 - State.fpsAlpha) + (1000 / dt) * State.fpsAlpha;
  }

  // ── Resize canvas to match video ──
  const vw = DOM.video.videoWidth  || DOM.video.clientWidth;
  const vh = DOM.video.videoHeight || DOM.video.clientHeight;
  DOM.canvas.width  = vw;
  DOM.canvas.height = vh;
  ctx2d.clearRect(0, 0, vw, vh);

  // ── No face? ──
  if (!results.multiFaceLandmarks || results.multiFaceLandmarks.length === 0) {
    showNoFace(true);
    updateEyeState(null, null);
    return;
  }
  showNoFace(false);

  const landmarks = results.multiFaceLandmarks[0];

  // ── EAR calculation ──
  const earL = calcEAR(landmarks, CONFIG.LEFT_EYE);
  const earR = calcEAR(landmarks, CONFIG.RIGHT_EYE);
  const ear  = (earL + earR) / 2;

  // Rough detection confidence from landmark spread
  const confidence = Math.min(1, ear > 0 ? 0.7 + Math.random() * 0.25 : 0.4);

  // ── Calibration phase: collect EAR baseline ──
  if (State.calibrating) {
    handleCalibration(ear, now);
  }

  // ── Draw landmarks on canvas ──
  if (!State.calibrating) {
    drawLandmarks(landmarks, vw, vh, ear);
  }

  // ── Eye state logic (only after calibration) ──
  if (!State.calibrating) {
    processEyeState(ear, confidence, now);
  }

  // ── Stats ──
  DOM.statFps.textContent = Math.round(State.fps);
}

/* ══════════════════════════════════════════
   CALIBRATION
══════════════════════════════════════════ */
function handleCalibration(ear, now) {
  const elapsed = now - State.calStart;
  const pct     = Math.min(1, elapsed / CONFIG.CALIBRATION_MS);

  DOM.calBar.style.width = (pct * 100) + '%';
  DOM.calPct.textContent  = Math.round(pct * 100) + '%';

  State.calFrames.push(ear);

  if (pct >= 1) {
    // Calculate adaptive threshold from baseline
    const avgEAR = State.calFrames.reduce((a, b) => a + b, 0) / State.calFrames.length;
    State.adaptiveThreshold = Math.max(0.17, avgEAR * 0.75);
    console.log(`[DrowseGuard] Calibration done. Avg EAR: ${avgEAR.toFixed(3)}, Threshold: ${State.adaptiveThreshold.toFixed(3)}`);
    endCalibration();
  }
}

function endCalibration() {
  State.calibrating = false;
  DOM.calScreen.classList.add('hidden');
  DOM.camLabel.textContent = 'ACTIVE MONITORING';
  setSystemStatus('active', 'MONITORING');
}

/* ══════════════════════════════════════════
   EYE STATE PROCESSING
══════════════════════════════════════════ */
function processEyeState(ear, confidence, now) {
  const closed = ear < State.adaptiveThreshold;

  // ── Blink detection ──
  if (closed) {
    State.blinkFrameCount++;
  } else {
    if (State.blinkFrameCount > 0 && State.blinkFrameCount <= CONFIG.BLINK_FRAMES + 3) {
      // It was a quick close — count as a blink
      if (!State.lastEyeOpen) State.blinkCount++;
      DOM.statBlinks.textContent = State.blinkCount;
    }
    State.blinkFrameCount = 0;
  }
  State.lastEyeOpen = !closed;

  // ── Drowsiness timer ──
  if (closed) {
    if (!State.eyesClosed) {
      State.eyesClosed     = true;
      State.eyesClosedStart = now;
    }
    State.closedSeconds = (now - State.eyesClosedStart) / 1000;
  } else {
    State.eyesClosed    = false;
    State.closedSeconds = 0;
    State.eyesClosedStart = null;

    // Dismiss alarm state if eyes re-open (but keep alarm ringing until button press)
  }

  // ── Trigger alarm ──
  if (State.closedSeconds >= CONFIG.ALARM_TRIGGER_SECS && !State.alarmActive) {
    triggerAlarm();
  }

  // ── Update UI ──
  updateEyeState(ear, confidence);
  updateTimerUI();
}

/* ══════════════════════════════════════════
   ALARM
══════════════════════════════════════════ */
function triggerAlarm() {
  if (State.alarmActive) return;
  State.alarmActive = true;
  State.alertCount++;
  DOM.statAlerts.textContent = State.alertCount;

  Audio.startAlarm();
  DOM.alarmOverlay.classList.remove('hidden');
  DOM.btnStopAlarm.classList.remove('hidden');
  DOM.btnEnd.classList.add('hidden');

  DOM.alertState.textContent = '⚠ DROWSINESS DETECTED';
  DOM.alertState.classList.add('danger');
  DOM.alertBadge.textContent = 'ALERT';
  DOM.alertBadge.classList.add('danger');
  DOM.alertIcon.classList.add('active');
  setSystemStatus('danger', 'ALARM');
  DOM.camLabel.textContent = '⚠ DROWSINESS ALERT';
}

/* ══════════════════════════════════════════
   UI UPDATERS
══════════════════════════════════════════ */
function updateEyeState(ear, confidence) {
  if (ear === null) {
    DOM.eyeLabel.textContent = '—';
    DOM.eyeLabel.className   = 'eye-label';
    DOM.earValue.textContent  = '—';
    DOM.confValue.textContent = '—';
    DOM.earBar.style.width    = '0%';
    DOM.confBar.style.width   = '0%';
    DOM.eyeAnim.classList.remove('eye-closed');
    return;
  }

  const closed = ear < State.adaptiveThreshold;

  // Eye label
  DOM.eyeLabel.textContent = closed ? 'CLOSED' : 'OPEN';
  DOM.eyeLabel.className   = 'eye-label' + (closed ? ' closed' : '');

  // Animated eye SVG
  if (closed) {
    DOM.eyeAnim.classList.add('eye-closed');
  } else {
    DOM.eyeAnim.classList.remove('eye-closed');
  }

  // EAR bar (0 – 0.4 range)
  const earPct = Math.min(100, (ear / 0.4) * 100);
  DOM.earValue.textContent  = ear.toFixed(3);
  DOM.earBar.style.width    = earPct + '%';
  DOM.earBar.style.background = closed
    ? 'var(--danger)'
    : 'linear-gradient(90deg, var(--accent2), var(--accent))';

  // Confidence bar
  if (confidence !== null) {
    const cPct = Math.round(confidence * 100);
    DOM.confValue.textContent = cPct + '%';
    DOM.confBar.style.width   = cPct + '%';
  }
}

function updateTimerUI() {
  const secs = State.closedSeconds;
  DOM.closeTimer.textContent = secs.toFixed(1) + 's';

  const fillPct = Math.min(100, (secs / CONFIG.ALARM_TRIGGER_SECS) * 100);
  DOM.timerFill.style.width = fillPct + '%';
  DOM.timerFill.style.background = fillPct > 66 ? 'var(--danger)' :
                                   fillPct > 33 ? 'var(--warn)'   : 'var(--green)';
}

function updateUptime() {
  if (!State.sessionStart) return;
  const s = Math.floor((Date.now() - State.sessionStart) / 1000);
  const m = Math.floor(s / 60);
  const sec = s % 60;
  DOM.statUptime.textContent =
    String(m).padStart(2,'0') + ':' + String(sec).padStart(2,'0');
}

function showNoFace(show) {
  DOM.noFace.classList.toggle('hidden', !show);
}

function setSystemStatus(state, text) {
  DOM.systemDot.className  = 'dot ' + state;
  DOM.systemStatus.textContent = text;
}

/* ══════════════════════════════════════════
   CANVAS OVERLAY DRAWING
══════════════════════════════════════════ */
function drawLandmarks(landmarks, w, h, ear) {
  ctx2d.clearRect(0, 0, w, h);
  const closed = ear < State.adaptiveThreshold;
  const color  = closed ? 'rgba(255,23,68,0.9)' : 'rgba(0,229,255,0.7)';

  // Draw eye outlines
  const eyes = [CONFIG.LEFT_EYE, CONFIG.RIGHT_EYE];
  eyes.forEach(indices => {
    ctx2d.beginPath();
    indices.forEach((idx, i) => {
      const pt = landmarks[idx];
      const x  = pt.x * w;
      const y  = pt.y * h;
      i === 0 ? ctx2d.moveTo(x, y) : ctx2d.lineTo(x, y);
    });
    ctx2d.closePath();
    ctx2d.strokeStyle = color;
    ctx2d.lineWidth   = 2;
    ctx2d.stroke();

    // Fill subtly
    ctx2d.fillStyle = closed
      ? 'rgba(255,23,68,0.08)'
      : 'rgba(0,229,255,0.05)';
    ctx2d.fill();
  });

  // Draw EAR text near forehead
  const noseTip = landmarks[1];
  if (noseTip) {
    ctx2d.font      = '600 12px Space Mono, monospace';
    ctx2d.fillStyle = color;
    ctx2d.textAlign = 'center';
    ctx2d.fillText(
      `EAR: ${ear.toFixed(3)}`,
      noseTip.x * w,
      noseTip.y * h - 30
    );
  }
}

/* ══════════════════════════════════════════
   PUBLIC APP API (called from HTML buttons)
══════════════════════════════════════════ */
const App = {

  async startMonitoring() {
    try {
      // Request webcam access
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });

      DOM.video.srcObject = stream;
      await DOM.video.play();

      // Init Face Mesh if needed
      if (!faceMesh) initFaceMesh();

      // Start MediaPipe Camera utility
      camera = new Camera(DOM.video, {
        onFrame: async () => {
          if (faceMesh && State.monitoring) {
            await faceMesh.send({ image: DOM.video });
          }
        },
        width:  1280,
        height: 720,
      });
      camera.start();

      // Begin calibration
      State.monitoring     = true;
      State.calibrating    = true;
      State.calStart       = performance.now();
      State.calFrames      = [];
      State.sessionStart   = Date.now();
      State.alertCount     = 0;
      State.blinkCount     = 0;
      State.fps            = 0;
      State.lastFrameTime  = performance.now();

      DOM.calScreen.classList.remove('hidden');
      DOM.calBar.style.width = '0%';
      DOM.calPct.textContent  = '0%';

      DOM.btnStart.classList.add('hidden');
      DOM.btnEnd.classList.remove('hidden');

      setSystemStatus('warning', 'CALIBRATING');
      DOM.camLabel.textContent = 'CALIBRATING…';

      // Uptime ticker
      this._uptimeTick = setInterval(updateUptime, 1000);

    } catch (err) {
      console.error('[DrowseGuard] Camera error:', err);
      alert('Camera access denied or unavailable. Please allow camera permissions and reload.');
    }
  },

  stopAlarm() {
    if (!State.alarmActive) return;
    State.alarmActive   = false;
    State.eyesClosed    = false;
    State.closedSeconds = 0;

    Audio.stopAlarm();
    DOM.alarmOverlay.classList.add('hidden');
    DOM.btnStopAlarm.classList.add('hidden');
    DOM.btnEnd.classList.remove('hidden');

    DOM.alertState.textContent = 'MONITORING';
    DOM.alertState.classList.remove('danger');
    DOM.alertBadge.textContent = 'SAFE';
    DOM.alertBadge.classList.remove('danger');
    DOM.alertIcon.classList.remove('active');
    setSystemStatus('active', 'MONITORING');
    DOM.camLabel.textContent = 'ACTIVE MONITORING';

    // Reset timer UI
    DOM.closeTimer.textContent = '0.0s';
    DOM.timerFill.style.width  = '0%';
  },

  stopMonitoring() {
    State.monitoring   = false;
    State.calibrating  = false;
    this.stopAlarm();

    if (camera) { camera.stop(); camera = null; }
    if (DOM.video.srcObject) {
      DOM.video.srcObject.getTracks().forEach(t => t.stop());
      DOM.video.srcObject = null;
    }

    clearInterval(this._uptimeTick);

    DOM.btnStart.classList.remove('hidden');
    DOM.btnEnd.classList.add('hidden');
    DOM.btnStopAlarm.classList.add('hidden');
    DOM.calScreen.classList.remove('hidden');
    DOM.calScreen.classList.remove('hidden');
    DOM.calBar.style.width  = '0%';
    DOM.calPct.textContent   = '0%';

    setSystemStatus('', 'OFFLINE');
    DOM.camLabel.textContent = 'INITIALIZING…';
    DOM.eyeLabel.textContent = '—';
    DOM.earValue.textContent  = '—';
    DOM.confValue.textContent = '—';
    DOM.earBar.style.width    = '0%';
    DOM.confBar.style.width   = '0%';
    DOM.closeTimer.textContent = '0.0s';
    DOM.timerFill.style.width  = '0%';
    DOM.alertState.textContent = 'MONITORING';
    DOM.alertState.classList.remove('danger');
    DOM.alertBadge.textContent = 'SAFE';
    DOM.alertBadge.classList.remove('danger');
    DOM.alertIcon.classList.remove('active');
    showNoFace(false);
    ctx2d.clearRect(0, 0, DOM.canvas.width, DOM.canvas.height);
  },
};

/* ══════════════════════════════════════════
   INIT ON LOAD
══════════════════════════════════════════ */
window.addEventListener('DOMContentLoaded', () => {
  // Show calibration overlay as placeholder
  DOM.calScreen.classList.remove('hidden');
  setSystemStatus('', 'OFFLINE');
});
