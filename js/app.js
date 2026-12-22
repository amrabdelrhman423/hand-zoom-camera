/**
 * AeroGrid 3D — Main Application Orchestrator
 * ------------------------------------------------------------
 * Connects:
 *   1. Three.js WebGLRenderer, PerspectiveCamera, & OrbitControls
 *   2. Modular City Scene Loader (procedural city or .glb drop-in)
 *   3. MediaPipe HandTracker (lazy-loaded on Start Camera)
 *   4. GestureCameraController (smooth pinch zoom + palm navigation)
 *   5. Minimal Glassmorphic HUD & PiP Preview
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SCENE_CONFIG, GESTURE_CONFIG } from './config.js';
import { loadCityScene } from './cityScene.js';
import { HandTracker } from './handTracker.js';
import { GestureCameraController } from './gestureController.js';

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------

const canvasContainer = document.getElementById('canvas-container');
const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');
const gestureBadge = document.getElementById('gesture-badge');

const errorToast = document.getElementById('error-toast');
const errorMessage = document.getElementById('error-message');
const btnDismissError = document.getElementById('btn-dismiss-error');

const btnCamera = document.getElementById('btn-camera');
const cameraBtnLabel = document.getElementById('camera-btn-label');
const btnPause = document.getElementById('btn-pause');
const pauseBtnLabel = document.getElementById('pause-btn-label');
const btnReset = document.getElementById('btn-reset');

const sensitivitySlider = document.getElementById('sensitivity-slider');
const sensitivityValue = document.getElementById('sensitivity-value');
const modeButtons = Array.from(document.querySelectorAll('.seg-btn[data-mode]'));

const pipPanel = document.getElementById('pip-panel');
const pipLiveDot = document.getElementById('pip-live-dot');
const pipModeTag = document.getElementById('pip-mode-tag');
const pipPlaceholder = document.getElementById('pip-placeholder');
const btnTogglePip = document.getElementById('btn-toggle-pip');
const btnClosePip = document.getElementById('btn-close-pip');

const webcamVideo = document.getElementById('webcam-video');
const landmarkCanvas = document.getElementById('landmark-canvas');

const btnHelp = document.getElementById('btn-help');
const btnCloseHelp = document.getElementById('btn-close-help');
const helpPopover = document.getElementById('help-popover');

// ---------------------------------------------------------------------------
// Three.js Core Setup
// ---------------------------------------------------------------------------

const scene = new THREE.Scene();
// Light sky color immediately so there is no dark flash before the city loads
scene.background = new THREE.Color(SCENE_CONFIG.skyHorizonColor);

const camera = new THREE.PerspectiveCamera(
  50,
  window.innerWidth / window.innerHeight,
  0.5,
  800
);
camera.position.set(
  SCENE_CONFIG.defaultCamera.position.x,
  SCENE_CONFIG.defaultCamera.position.y,
  SCENE_CONFIG.defaultCamera.position.z
);

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
canvasContainer.appendChild(renderer.domElement);

// Standard Mouse / Trackpad OrbitControls fallback
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.065;
controls.minDistance = SCENE_CONFIG.cameraLimits.minRadius;
controls.maxDistance = SCENE_CONFIG.cameraLimits.maxRadius;
controls.minPolarAngle = SCENE_CONFIG.cameraLimits.minPhi;
controls.maxPolarAngle = SCENE_CONFIG.cameraLimits.maxPhi;
controls.target.set(
  SCENE_CONFIG.defaultCamera.target.x,
  SCENE_CONFIG.defaultCamera.target.y,
  SCENE_CONFIG.defaultCamera.target.z
);
controls.update();

// ---------------------------------------------------------------------------
// Controllers & App State
// ---------------------------------------------------------------------------

const gestureController = new GestureCameraController();
gestureController.syncFromCamera(camera.position, controls.target);

const handTracker = new HandTracker();

let cityHandle = null;
let cameraRunning = false;
let cameraLoading = false;
let trackingPaused = false;
let pipVisible = true;
let lastHandSeenMs = -Infinity;
let lastHudKey = '';
let prevFrameMs = performance.now();

// Stop any reset glide immediately when the user grabs the scene with mouse/trackpad
controls.addEventListener('start', () => {
  gestureController.cancelReset();
});

// ---------------------------------------------------------------------------
// UI Helpers
// ---------------------------------------------------------------------------

function setHudStatus(state, text, badgeText) {
  const key = `${state}|${text}|${badgeText}`;
  if (key === lastHudKey) return;
  lastHudKey = key;
  statusDot.dataset.state = state;
  statusText.textContent = text;
  gestureBadge.textContent = badgeText;
}

function showError(message) {
  errorMessage.textContent = message;
  errorToast.classList.remove('hidden');
}

function hideError() {
  errorToast.classList.add('hidden');
}

function setPipVisible(visible) {
  pipVisible = visible;
  pipPanel.classList.toggle('hidden', !visible);
  btnTogglePip.classList.toggle('active', visible);
}

function syncCameraButtonsUI() {
  btnCamera.classList.toggle('running', cameraRunning);
  btnCamera.disabled = cameraLoading;

  if (cameraLoading) {
    cameraBtnLabel.textContent = 'Starting...';
  } else if (cameraRunning) {
    cameraBtnLabel.textContent = 'Stop Camera';
  } else {
    cameraBtnLabel.textContent = 'Start Camera';
  }

  btnPause.disabled = !cameraRunning;
  btnPause.classList.toggle('active', cameraRunning && trackingPaused);
  pauseBtnLabel.textContent = trackingPaused ? 'Resume' : 'Pause';

  pipPlaceholder.classList.toggle('hidden', cameraRunning);
  pipLiveDot.classList.toggle('live', cameraRunning && !trackingPaused);
  pipModeTag.classList.toggle('live', cameraRunning && !trackingPaused);
  pipModeTag.textContent = !cameraRunning
    ? 'OFF'
    : trackingPaused
      ? 'PAUSED'
      : 'LIVE';
}

// ---------------------------------------------------------------------------
// Camera Start / Stop Actions
// ---------------------------------------------------------------------------

async function handleToggleCamera() {
  if (cameraLoading) return;

  if (cameraRunning) {
    handTracker.stop();
    cameraRunning = false;
    trackingPaused = false;
    lastHandSeenMs = -Infinity;
    gestureController.onHandLost();
    handTracker.drawOverlay(landmarkCanvas, null, null);
    syncCameraButtonsUI();
    setHudStatus('idle', 'Mouse Controls', 'Ready');
    return;
  }

  hideError();
  cameraLoading = true;
  syncCameraButtonsUI();
  setHudStatus('loading', 'Initializing', 'Connecting...');

  try {
    await handTracker.start(webcamVideo, (progressText) => {
      setHudStatus('loading', progressText, 'Please wait');
    });
    cameraRunning = true;
    trackingPaused = false;
    lastHandSeenMs = -Infinity;
    // Ensure preview is visible when starting camera so user sees feedback
    setPipVisible(true);
    syncCameraButtonsUI();
    setHudStatus('lost', 'Camera Active', 'Show Your Hand');
  } catch (err) {
    console.error('[AeroGrid] Camera start failed:', err);
    cameraRunning = false;
    trackingPaused = false;
    showError(err?.message || 'Unable to start webcam hand tracking.');
    syncCameraButtonsUI();
    setHudStatus('error', 'Camera Unavailable', 'Mouse Fallback');
  } finally {
    cameraLoading = false;
    syncCameraButtonsUI();
  }
}

function handleTogglePause() {
  if (!cameraRunning) return;
  trackingPaused = !trackingPaused;
  if (trackingPaused) {
    gestureController.onHandLost();
    setHudStatus('paused', 'Tracking Paused', 'Mouse Controls');
  } else {
    lastHandSeenMs = -Infinity;
    gestureController.syncFromCamera(camera.position, controls.target);
    setHudStatus('lost', 'Camera Active', 'Show Your Hand');
  }
  syncCameraButtonsUI();
}

function handleResetCamera() {
  gestureController.resetCamera();
  setHudStatus(
    cameraRunning && !trackingPaused ? 'tracking' : 'idle',
    cameraRunning && !trackingPaused ? 'Resetting View' : 'Mouse Controls',
    'Reset View'
  );
}

// ---------------------------------------------------------------------------
// Wire HUD Event Listeners
// ---------------------------------------------------------------------------

btnCamera.addEventListener('click', handleToggleCamera);
btnPause.addEventListener('click', handleTogglePause);
btnReset.addEventListener('click', handleResetCamera);
btnDismissError.addEventListener('click', hideError);

sensitivitySlider.addEventListener('input', (event) => {
  const value = parseFloat(event.target.value);
  gestureController.setSensitivity(value);
  sensitivityValue.textContent = `${value.toFixed(1)}×`;
});

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode;
    gestureController.setNavMode(mode);
    modeButtons.forEach((other) => other.classList.toggle('active', other === btn));
  });
});

btnTogglePip.addEventListener('click', () => setPipVisible(!pipVisible));
btnClosePip.addEventListener('click', () => setPipVisible(false));

btnHelp.addEventListener('click', () => {
  helpPopover.classList.toggle('hidden');
  btnHelp.classList.toggle('active', !helpPopover.classList.contains('hidden'));
});
btnCloseHelp.addEventListener('click', () => {
  helpPopover.classList.add('hidden');
  btnHelp.classList.remove('active');
});

// Keyboard shortcuts: Space (pause/resume), R (reset view), Escape (close guide)
window.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
    return;
  }
  if (event.code === 'Space' && cameraRunning) {
    event.preventDefault();
    handleTogglePause();
  } else if (event.key === 'r' || event.key === 'R') {
    handleResetCamera();
  } else if (event.key === 'Escape') {
    helpPopover.classList.add('hidden');
    btnHelp.classList.remove('active');
  }
});

// Responsive canvas resize
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Clean up webcam stream when leaving page
window.addEventListener('beforeunload', () => {
  handTracker.stop();
  cityHandle?.dispose?.();
});

// ---------------------------------------------------------------------------
// Main Animation Loop (requestAnimationFrame)
// ---------------------------------------------------------------------------

function animate(nowMs) {
  requestAnimationFrame(animate);

  // Clamp delta time so tab-switching never causes huge motion spikes
  const dt = Math.min((nowMs - prevFrameMs) / 1000, 0.05);
  prevFrameMs = nowMs;

  if (cameraRunning && !trackingPaused) {
    const detection = handTracker.detect(nowMs);

    if (detection?.hands?.length > 0) {
      lastHandSeenMs = nowMs;
      const gestureState = gestureController.processHands(detection.hands, dt, {
        isNewFrame: detection.isNewFrame,
        videoDt: detection.videoDt,
        aspect: detection.aspect,
      });

      // Disable OrbitControls while hand(s) actively drive the camera
      controls.enabled = false;
      gestureController.applyToCamera(camera, controls.target, dt);

      if (pipVisible) {
        handTracker.drawOverlay(landmarkCanvas, detection.hands, gestureState);
      }

      const isTwo = gestureState.handCount === 2;
      const modeText =
        gestureState.mode === 'zoom'
          ? isTwo
            ? '2-Hand Zoom'
            : 'Zoom Mode'
          : gestureState.mode === 'orbit'
            ? isTwo
              ? '2-Hand Orbit'
              : 'Orbit Mode'
            : isTwo
              ? '2-Hand Pan'
              : 'Pan Mode';
      setHudStatus('tracking', modeText, gestureState.actionLabel);
    } else {
      if (pipVisible) {
        handTracker.drawOverlay(landmarkCanvas, null, null);
      }

      const timeSinceHand = nowMs - lastHandSeenMs;
      if (timeSinceHand > GESTURE_CONFIG.handLostGraceMs) {
        // Hand absent past grace window -> seamlessly yield to mouse fallback
        gestureController.onHandLost();

        if (gestureController.isResetting) {
          controls.enabled = false;
          gestureController.applyToCamera(camera, controls.target, dt);
        } else {
          controls.enabled = true;
          controls.update();
          gestureController.syncFromCamera(camera.position, controls.target);
          setHudStatus('lost', 'No Hand Detected', 'Mouse Fallback');
        }
      } else {
        // Brief grace period keeps camera gliding smoothly through 1-2 dropped frames
        gestureController.applyToCamera(camera, controls.target, dt);
      }
    }
  } else if (gestureController.isResetting) {
    // Smooth glide back to default aerial view
    controls.enabled = false;
    gestureController.applyToCamera(camera, controls.target, dt);
    if (!gestureController.isResetting) {
      controls.enabled = true;
      controls.update();
      setHudStatus(
        cameraRunning ? 'paused' : 'idle',
        cameraRunning ? 'Tracking Paused' : 'Mouse Controls',
        'Ready'
      );
    }
  } else {
    // Standard OrbitControls mouse / trackpad fallback
    controls.enabled = true;
    controls.update();
    gestureController.syncFromCamera(camera.position, controls.target);
  }

  // Advance city ambient animations (street traffic & rooftop beacons)
  cityHandle?.update(dt);

  renderer.render(scene, camera);
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function init() {
  // Draw empty deadzone reticle in PiP preview immediately
  handTracker.drawOverlay(landmarkCanvas, null, null);
  syncCameraButtonsUI();

  // Start rendering right away so the viewport stays responsive
  prevFrameMs = performance.now();
  requestAnimationFrame(animate);

  try {
    cityHandle = await loadCityScene(scene, {
      glbUrl: SCENE_CONFIG.cityGlbUrl,
      renderer,
    });
  } catch (err) {
    console.error('[AeroGrid] Failed to load city scene:', err);
    showError(`Failed to load 3D city model: ${err?.message || 'Unknown error'}`);
  }
}

init();
