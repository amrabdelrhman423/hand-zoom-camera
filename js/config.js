/**
 * AeroGrid 3D — Central Configuration
 * ------------------------------------------------------------
 * All tunable scene, gesture, smoothing, and MediaPipe settings
 * live here so you can dial in feel without digging through code.
 */

export const SCENE_CONFIG = {
  // Set this to a relative or remote .glb URL (e.g., './assets/city.glb')
  // to automatically replace the procedural city with your GLB model.
  cityGlbUrl: null,

  // World-space bounds that keep camera navigation inside the waterfront skyline footprint.
  cityBounds: {
    minX: -115,
    maxX: 115,
    minZ: -105,
    maxZ: 115,
    minY: 0,
    maxY: 60,
  },

  // Default aerial camera pose framing the waterfront skyline, hero towers, and bridge.
  defaultCamera: {
    position: { x: 86, y: 54, z: 108 },
    target: { x: 0, y: 12, z: 8 },
  },

  // Spherical orbit limits around the focal target (shared by OrbitControls & gestures).
  cameraLimits: {
    minRadius: 8,
    maxRadius: 210,
    minPhi: 0.18, // Near top-down zenith limit (radians)
    maxPhi: Math.PI / 2 - 0.06, // Keeps camera safely above ground/water plane
  },

  // Crisp coastal daytime sky gradient & light horizon haze.
  skyTopColor: 0x3b82d6,
  skyHorizonColor: 0xdbe9f6,
  skyGroundColor: 0xc5d4df,
  fogColor: 0xdbe9f6,
  fogDensity: 0.0024,
};

export const GESTURE_CONFIG = {
  // --- Center Deadzone & Response Curve ---
  // Aspect-normalized radius around frame center (0.5, 0.5) where hand movement is ignored.
  // Increase if your hand drifts slightly while hovering; decrease for snappier response.
  deadzoneRadius: 0.11,

  // Exponent applied to remapped deflection outside the deadzone (0..1 -> 0..1).
  // > 1 gives fine precision for small movements and faster travel near frame edges.
  responseExponent: 1.45,

  // --- Adaptive Temporal Smoothing (One-Euro Filter) ---
  // Smooths webcam landmark jitter while staying responsive during fast gestures.
  landmarkFilterMinCutoff: 1.4,
  landmarkFilterBeta: 3.5,
  landmarkFilterDCutoff: 1.0,
  pinchFilterMinCutoff: 1.2,
  pinchFilterBeta: 2.5,

  // --- Pinch Zoom (Thumb Tip #4 <-> Index Tip #8) ---
  // Minimum frame-to-frame normalized pinch change before entering zoom when hand is steady.
  pinchDeltaDeadzone: 0.015,

  // Finer continuation threshold once zoom-locked or in dedicated 2-finger pinch posture.
  pinchActiveDeadzone: 0.006,

  // Higher entry threshold while actively panning/orbiting so palm motion doesn't false-zoom.
  pinchPanSuppressThreshold: 0.032,

  // Reject single-frame landmark glitches by capping max pinch delta per video frame.
  maxPinchDeltaPerFrame: 0.22,

  // Freeze pan/orbit during active zoom and for this cooldown (ms) afterward to prevent drift.
  zoomLockDurationMs: 360,

  // Base zoom travel per 1.0 unit of normalized pinch delta (scaled by HUD sensitivity).
  zoomSpeed: 90,

  // --- Two-Hand Bimanual Zoom & Navigation ---
  // Adaptive One-Euro smoothing for inter-hand palm distance (span).
  twoHandSpanFilterMinCutoff: 1.4,
  twoHandSpanFilterBeta: 3.0,

  // Minimum span change per video frame before entering 2-hand zoom when midpoint is steady.
  twoHandZoomDeadzone: 0.009,

  // Finer continuation threshold once zoom-locked or in both-hands 2-finger pinch posture.
  twoHandZoomActiveDeadzone: 0.0035,

  // Higher entry threshold while panning both open hands together to prevent false zoom.
  twoHandZoomPanSuppressThreshold: 0.022,

  // Reject single-frame landmark glitches by capping max span delta per video frame.
  twoHandMaxSpanDeltaPerFrame: 0.16,

  // Base zoom travel per 1.0 unit of normalized inter-hand span delta.
  twoHandZoomSpeed: 185,

  // Consecutive fresh video frames required to switch between 1-hand and 2-hand mode.
  handCountConfirmFrames: 2,

  // --- Palm Navigation (Rigid Palm Centroid) ---
  // Base horizontal pan/fly speed in world units/sec at full edge deflection.
  panSpeed: 58,

  // Base horizontal orbit speed in radians/sec (Fist / Orbit mode).
  orbitSpeed: 1.85,

  // Base vertical tilt (elevation) speed in radians/sec (Fist / Orbit mode).
  pitchSpeed: 1.05,

  // --- Posture Debounce & Camera Smoothing ---
  // Consecutive fresh video frames required before switching between palm / pinch / fist.
  postureConfirmFrames: 3,

  // Higher values track hand motion more tightly; lower values feel silkier and heavier.
  // Formula per frame: alpha = 1 - Math.exp(-cameraLerpRate * dt)
  cameraLerpRate: 7.5,

  // Smoothing rate specifically for the "Reset Camera" glide animation.
  resetLerpRate: 5.5,

  // Grace window (ms) after losing hand detection before returning control to mouse.
  handLostGraceMs: 350,

  // Sensitivity slider bounds shown in the HUD.
  defaultSensitivity: 1.0,
  minSensitivity: 0.3,
  maxSensitivity: 2.5,
};

export const TRACKER_CONFIG = {
  // Pinned MediaPipe Tasks Vision CDN bundle and matching WASM directory.
  visionBundleUrl:
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs',
  wasmPath:
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm',
  modelAssetPath:
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',

  minHandDetectionConfidence: 0.68,
  minHandPresenceConfidence: 0.62,
  minTrackingConfidence: 0.5,
  maxHands: 2,
};
