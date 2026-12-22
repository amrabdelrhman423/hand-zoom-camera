/**
 * AeroGrid 3D — Gesture Math & Smoothed Camera Controller
 * ------------------------------------------------------------
 * Intentionally has ZERO external imports (only ./config.js) so
 * the gesture math can be unit-tested cleanly in Node.js as well
 * as executed natively in the browser.
 *
 * Key MediaPipe Hand Landmark indices used here:
 *   0  = Wrist
 *   4  = Thumb Tip
 *   6/8   = Index PIP / Tip
 *   9  = Middle Finger MCP (stable palm center)
 *   10/12 = Middle PIP / Tip
 *   14/16 = Ring PIP / Tip
 *   18/20 = Pinky PIP / Tip
 */

import { SCENE_CONFIG, GESTURE_CONFIG } from './config.js';

// ---------------------------------------------------------------------------
// Pure Math Utilities
// ---------------------------------------------------------------------------

/** Clamp a numeric value to [min, max]. */
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** Standard linear interpolation between a and b by factor t in [0, 1]. */
export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Frame-rate-independent exponential smoothing factor.
 * Converts a continuous decay rate (1/sec) and frame dt (sec) into a lerp alpha.
 * Clamping dt prevents huge jumps after backgrounding a browser tab.
 */
export function dampLerpFactor(rate, dt) {
  const safeDt = clamp(dt, 0, 0.05);
  return 1 - Math.exp(-rate * safeDt);
}

/** Shortest signed angular delta from angle `a` to angle `b` (radians). */
export function shortestAngleDelta(a, b) {
  const diff = (b - a + Math.PI) % (Math.PI * 2);
  return diff < 0 ? diff + Math.PI : diff - Math.PI;
}

/** Convert a Cartesian offset vector (dx, dy, dz) into spherical (radius, theta, phi). */
export function cartesianToSpherical(dx, dy, dz) {
  const radius = Math.max(0.001, Math.hypot(dx, dy, dz));
  const phi = Math.acos(clamp(dy / radius, -1, 1));
  const theta = Math.atan2(dx, dz);
  return { radius, theta, phi };
}

/** Convert spherical coordinates (radius, theta, phi) to Cartesian offset (x, y, z). */
export function sphericalToCartesian(radius, theta, phi) {
  const sinPhi = Math.sin(phi);
  return {
    x: radius * sinPhi * Math.sin(theta),
    y: radius * Math.cos(phi),
    z: radius * sinPhi * Math.cos(theta),
  };
}

// ---------------------------------------------------------------------------
// Adaptive Temporal Filtering (One-Euro Filter)
// ---------------------------------------------------------------------------

function smoothingFactor(dt, cutoff) {
  const r = 2 * Math.PI * cutoff * dt;
  return r / (r + 1);
}

/**
 * One-Euro adaptive low-pass filter: heavy jitter suppression when moving
 * slowly, low-latency responsiveness during fast intentional gestures.
 */
export class OneEuroFilter {
  constructor(
    minCutoff = GESTURE_CONFIG.landmarkFilterMinCutoff,
    beta = GESTURE_CONFIG.landmarkFilterBeta,
    dCutoff = GESTURE_CONFIG.landmarkFilterDCutoff
  ) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.prevRaw = null;
    this.prevFiltered = null;
    this.prevDeriv = 0;
  }

  reset() {
    this.prevRaw = null;
    this.prevFiltered = null;
    this.prevDeriv = 0;
  }

  filter(value, dt) {
    const safeDt = clamp(dt, 1 / 240, 0.2);
    if (this.prevRaw === null) {
      this.prevRaw = value;
      this.prevFiltered = value;
      this.prevDeriv = 0;
      return value;
    }

    const dValue = (value - this.prevRaw) / safeDt;
    const alphaD = smoothingFactor(safeDt, this.dCutoff);
    const edx = lerp(this.prevDeriv, dValue, alphaD);
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const alpha = smoothingFactor(safeDt, cutoff);
    const filtered = lerp(this.prevFiltered, value, alpha);

    this.prevRaw = value;
    this.prevFiltered = filtered;
    this.prevDeriv = edx;
    return filtered;
  }
}

// ---------------------------------------------------------------------------
// Pure Gesture Feature Extractors
// ---------------------------------------------------------------------------

/**
 * Mirror the rigid palm polygon centroid horizontally so moving your hand right
 * in front of the webcam corresponds to moving right on screen.
 *
 * Uses a weighted average of Wrist (#0), Index MCP (#5), Middle MCP (#9),
 * Ring MCP (#13), and Pinky MCP (#17) to resist single-landmark drift caused
 * by flexing fingers during pinch zoom. Falls back to #9 for partial inputs.
 */
export function computeMirroredPalmOffset(landmarks) {
  let palmX;
  let palmY;

  if (
    landmarks[0] &&
    landmarks[5] &&
    landmarks[9] &&
    landmarks[13] &&
    landmarks[17]
  ) {
    palmX =
      0.4 * landmarks[9].x +
      0.18 * landmarks[5].x +
      0.18 * landmarks[13].x +
      0.12 * landmarks[17].x +
      0.12 * landmarks[0].x;
    palmY =
      0.4 * landmarks[9].y +
      0.18 * landmarks[5].y +
      0.18 * landmarks[13].y +
      0.12 * landmarks[17].y +
      0.12 * landmarks[0].y;
  } else {
    palmX = landmarks[9].x;
    palmY = landmarks[9].y;
  }

  const mirroredX = 1.0 - palmX;
  return {
    x: mirroredX,
    y: palmY,
    dx: mirroredX - 0.5,
    dy: palmY - 0.5,
  };
}

/**
 * Apply a smooth isotropic radial deadzone around the center of the webcam frame.
 * Horizontal offset is scaled by `aspect` so the deadzone is circular in physical
 * video/display space. Inside `deadzoneRadius`, output is exact (0, 0).
 */
export function applyRadialDeadzone(
  dx,
  dy,
  deadzoneRadius = GESTURE_CONFIG.deadzoneRadius,
  exponent = GESTURE_CONFIG.responseExponent,
  aspect = 1
) {
  const adx = dx * aspect;
  const ady = dy;
  const radialDist = Math.hypot(adx, ady);
  if (radialDist <= deadzoneRadius || radialDist === 0) {
    return { x: 0, y: 0, magnitude: 0, insideDeadzone: true };
  }

  const maxUsefulRadius = 0.5;
  const normalized = clamp(
    (radialDist - deadzoneRadius) / Math.max(0.001, maxUsefulRadius - deadzoneRadius),
    0,
    1
  );
  const curved = Math.pow(normalized, exponent);
  const scale = curved / radialDist;

  return {
    x: adx * scale,
    y: ady * scale,
    magnitude: curved,
    insideDeadzone: false,
  };
}

function distPoints(a, b, use3D, aspect = 1) {
  if (use3D) {
    return Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));
  }
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

/**
 * Compute scale-normalized distance between Thumb Tip (#4) and Index Finger Tip (#8).
 * Prefers metric 3D `worldLandmarks` (rotation & perspective invariant) when available,
 * falling back to aspect-corrected 2D distances divided by composite palm scale.
 */
export function computeNormalizedPinch(landmarks, worldLandmarks = null, aspect = 1) {
  const use3D = Boolean(worldLandmarks && worldLandmarks.length >= 21);
  const pts = use3D ? worldLandmarks : landmarks;

  const pinchDist = distPoints(pts[4], pts[8], use3D, aspect);
  const wristToMid = distPoints(pts[0], pts[9], use3D, aspect);
  const knuckleSpan =
    pts[5] && pts[17] ? distPoints(pts[5], pts[17], use3D, aspect) : wristToMid;
  const minScale = use3D ? 0.03 : 0.05;
  const palmScale = Math.max(minScale, 0.5 * (wristToMid + knuckleSpan));

  return pinchDist / palmScale;
}

function isFingerCurled(pts, mcpIdx, pipIdx, tipIdx, use3D, curlRatioThresh, cosThresh) {
  const wrist = pts[0];
  const mcp = pts[mcpIdx];
  const pip = pts[pipIdx];
  const tip = pts[tipIdx];

  const tipDist = distPoints(wrist, tip, use3D, 1);
  const pipDist = distPoints(wrist, pip, use3D, 1);
  if (tipDist < pipDist * curlRatioThresh) {
    return true;
  }

  const v1x = pip.x - mcp.x;
  const v1y = pip.y - mcp.y;
  const v1z = use3D ? (pip.z ?? 0) - (mcp.z ?? 0) : 0;
  const v2x = tip.x - pip.x;
  const v2y = tip.y - pip.y;
  const v2z = use3D ? (tip.z ?? 0) - (pip.z ?? 0) : 0;

  const len1 = Math.hypot(v1x, v1y, v1z);
  const len2 = Math.hypot(v2x, v2y, v2z);
  if (len1 < 1e-6 || len2 < 1e-6) {
    return false;
  }

  const cosAngle = (v1x * v2x + v1y * v2y + v1z * v2z) / (len1 * len2);
  return cosAngle < cosThresh;
}

/**
 * Classify hand posture into `'palm'`, `'pinch'`, or `'fist'` using both
 * wrist-distance curl ratio and MCP->PIP->TIP extension angle, with small
 * hysteresis based on `prevPosture` to stop borderline flickering.
 */
export function classifyHandPosture(landmarks, worldLandmarks = null, prevPosture = 'palm') {
  const use3D = Boolean(worldLandmarks && worldLandmarks.length >= 21);
  const pts = use3D ? worldLandmarks : landmarks;

  const fistCurlThresh = prevPosture === 'fist' ? 1.15 : 1.08;
  const fistCosThresh = prevPosture === 'fist' ? 0.38 : 0.25;

  const fingers = [
    [5, 6, 8],    // Index
    [9, 10, 12],  // Middle
    [13, 14, 16], // Ring
    [17, 18, 20], // Pinky
  ];

  // Check closed fist first (with hysteresis when already holding a fist)
  const fistCurled = fingers.map(([mcp, pip, tip]) =>
    isFingerCurled(pts, mcp, pip, tip, use3D, fistCurlThresh, fistCosThresh)
  );
  const fistCount = fistCurled.filter(Boolean).length;

  // Check dedicated 2-finger pinch posture (middle/ring/pinky curled, index active)
  const pinchCurlThresh = prevPosture === 'pinch' ? 1.16 : 1.08;
  const pinchCosThresh = prevPosture === 'pinch' ? 0.4 : 0.25;
  const backThreeCurled =
    isFingerCurled(pts, 9, 10, 12, use3D, pinchCurlThresh, pinchCosThresh) &&
    isFingerCurled(pts, 13, 14, 16, use3D, pinchCurlThresh, pinchCosThresh) &&
    isFingerCurled(pts, 17, 18, 20, use3D, pinchCurlThresh, pinchCosThresh);

  const indexCurlThresh = prevPosture === 'pinch' ? 0.92 : 1.04;
  const indexCosThresh = prevPosture === 'pinch' ? -0.35 : 0.15;
  const indexCurledForPinch = isFingerCurled(
    pts,
    5,
    6,
    8,
    use3D,
    indexCurlThresh,
    indexCosThresh
  );

  if (backThreeCurled && !indexCurledForPinch) {
    return 'pinch';
  }

  if (prevPosture === 'fist' ? fistCount >= 3 : fistCount === 4) {
    return 'fist';
  }

  return 'palm';
}

/**
 * Detect whether the user is holding a closed fist using scale-invariant
 * finger curl ratios and joint extension angles.
 */
export function detectFistPosture(landmarks, worldLandmarks = null) {
  const use3D = Boolean(worldLandmarks && worldLandmarks.length >= 21);
  const pts = use3D ? worldLandmarks : landmarks;

  const fingers = [
    [5, 6, 8],    // Index
    [9, 10, 12],  // Middle
    [13, 14, 16], // Ring
    [17, 18, 20], // Pinky
  ];

  let curledCount = 0;
  for (const [mcp, pip, tip] of fingers) {
    if (isFingerCurled(pts, mcp, pip, tip, use3D, 1.08, 0.25)) {
      curledCount += 1;
    }
  }

  return curledCount === 4;
}

/**
 * Compute symmetric, order-invariant two-hand metrics using the rigid palm
 * centroid of each hand:
 *   - `palmA`, `palmB`: mirrored palm coordinates (0..1)
 *   - `midpoint`: mirrored midpoint between both palms (0..1) & center offsets
 *   - `span`: aspect-corrected Euclidean distance between both palms
 */
export function computeTwoHandMetrics(landmarksA, landmarksB, aspect = 1) {
  const palmA = computeMirroredPalmOffset(landmarksA);
  const palmB = computeMirroredPalmOffset(landmarksB);
  const midX = (palmA.x + palmB.x) * 0.5;
  const midY = (palmA.y + palmB.y) * 0.5;
  const span = Math.hypot((palmA.x - palmB.x) * aspect, palmA.y - palmB.y);

  return {
    palmA,
    palmB,
    midpoint: {
      x: midX,
      y: midY,
      dx: midX - 0.5,
      dy: midY - 0.5,
    },
    span,
  };
}

// ---------------------------------------------------------------------------
// Stateful Smoothed Gesture Camera Controller
// ---------------------------------------------------------------------------

export class GestureCameraController {
  constructor() {
    this.sensitivity = GESTURE_CONFIG.defaultSensitivity;
    this.navMode = 'auto'; // 'auto' | 'pan' | 'orbit'

    this.currentTarget = { ...SCENE_CONFIG.defaultCamera.target };
    this.desiredTarget = { ...SCENE_CONFIG.defaultCamera.target };

    const defaultSph = cartesianToSpherical(
      SCENE_CONFIG.defaultCamera.position.x - SCENE_CONFIG.defaultCamera.target.x,
      SCENE_CONFIG.defaultCamera.position.y - SCENE_CONFIG.defaultCamera.target.y,
      SCENE_CONFIG.defaultCamera.position.z - SCENE_CONFIG.defaultCamera.target.z
    );
    this.currentSpherical = { ...defaultSph };
    this.desiredSpherical = { ...defaultSph };

    // Adaptive One-Euro filters for palm/midpoint centroid, 1-hand pinch, and 2-hand span
    this.palmFilterX = new OneEuroFilter(
      GESTURE_CONFIG.landmarkFilterMinCutoff,
      GESTURE_CONFIG.landmarkFilterBeta,
      GESTURE_CONFIG.landmarkFilterDCutoff
    );
    this.palmFilterY = new OneEuroFilter(
      GESTURE_CONFIG.landmarkFilterMinCutoff,
      GESTURE_CONFIG.landmarkFilterBeta,
      GESTURE_CONFIG.landmarkFilterDCutoff
    );
    this.pinchFilter = new OneEuroFilter(
      GESTURE_CONFIG.pinchFilterMinCutoff,
      GESTURE_CONFIG.pinchFilterBeta,
      GESTURE_CONFIG.landmarkFilterDCutoff
    );
    this.twoHandSpanFilter = new OneEuroFilter(
      GESTURE_CONFIG.twoHandSpanFilterMinCutoff,
      GESTURE_CONFIG.twoHandSpanFilterBeta,
      GESTURE_CONFIG.landmarkFilterDCutoff
    );

    // Previous filtered zoom metrics used to compute per-video-frame deltas
    this.prevFilteredPinch = null;
    this.prevTwoHandSpan = null;
    this.zoomLockRemaining = 0;

    // Debounced posture state ('palm' | 'pinch' | 'fist')
    this.confirmedPosture = 'palm';
    this.candidatePosture = 'palm';
    this.candidateFrames = 0;

    // Debounced hand-count state (0 | 1 | 2) for flicker-free 1 <-> 2 transitions
    this.activeHandCount = 0;
    this.candidateHandCount = 0;
    this.handCountFrames = 0;

    // Cached values reused between duplicate video frames (e.g., 120Hz render / 30fps cam)
    this.lastPalm = { x: 0.5, y: 0.5, dx: 0, dy: 0 };
    this.lastPalmA = null;
    this.lastPalmB = null;
    this.lastTwoHandSpan = 0;
    this.lastDeadzone = { x: 0, y: 0, magnitude: 0, insideDeadzone: true };
    this.lastPinchNormalized = 0;
    this.lastPinchDelta = 0;
    this.lastZoomDirection = 'none';

    this.isResetting = false;
    this.lastGestureState = this.#createIdleState();
  }

  #createIdleState() {
    return {
      mode: 'idle',
      handCount: 0,
      posture: 'palm',
      actionLabel: 'Waiting for Hand',
      isFist: false,
      isPinchPosture: false,
      zoomLocked: false,
      insideDeadzone: true,
      palm: { x: 0.5, y: 0.5, dx: 0, dy: 0 },
      palmA: null,
      palmB: null,
      twoHandSpan: 0,
      vector: { x: 0, y: 0, magnitude: 0 },
      pinchNormalized: 0,
      pinchDelta: 0,
      zoomDirection: 'none', // 'in' | 'out' | 'none'
    };
  }

  #resetPinchState() {
    this.pinchFilter.reset();
    this.twoHandSpanFilter.reset();
    this.prevFilteredPinch = null;
    this.prevTwoHandSpan = null;
    this.zoomLockRemaining = 0;
    this.lastPinchDelta = 0;
    this.lastZoomDirection = 'none';
  }

  #resetSensorsForHandCountSwitch(newCount) {
    this.#resetPinchState();
    this.palmFilterX.reset();
    this.palmFilterY.reset();
    this.confirmedPosture = 'palm';
    this.candidatePosture = 'palm';
    this.candidateFrames = 0;
    this.lastDeadzone = { x: 0, y: 0, magnitude: 0, insideDeadzone: true };
    this.lastPinchNormalized = 0;
    if (newCount < 2) {
      this.lastPalmA = null;
      this.lastPalmB = null;
      this.lastTwoHandSpan = 0;
    }
  }

  setSensitivity(value) {
    this.sensitivity = clamp(
      Number(value) || GESTURE_CONFIG.defaultSensitivity,
      GESTURE_CONFIG.minSensitivity,
      GESTURE_CONFIG.maxSensitivity
    );
  }

  setNavMode(mode) {
    if (mode === 'auto' || mode === 'pan' || mode === 'orbit') {
      this.navMode = mode;
    }
  }

  /**
   * Synchronize both current and desired camera state from the live Three.js
   * camera + OrbitControls target so handing control back from mouse to hand
   * tracking never snaps or jumps.
   */
  syncFromCamera(cameraPos, targetPos) {
    this.currentTarget.x = targetPos.x;
    this.currentTarget.y = targetPos.y;
    this.currentTarget.z = targetPos.z;
    this.desiredTarget.x = targetPos.x;
    this.desiredTarget.y = targetPos.y;
    this.desiredTarget.z = targetPos.z;

    const sph = cartesianToSpherical(
      cameraPos.x - targetPos.x,
      cameraPos.y - targetPos.y,
      cameraPos.z - targetPos.z
    );
    sph.radius = clamp(sph.radius, SCENE_CONFIG.cameraLimits.minRadius, SCENE_CONFIG.cameraLimits.maxRadius);
    sph.phi = clamp(sph.phi, SCENE_CONFIG.cameraLimits.minPhi, SCENE_CONFIG.cameraLimits.maxPhi);

    this.currentSpherical = { ...sph };
    this.desiredSpherical = { ...sph };
  }

  /** Smoothly glide back to the default aerial city overview. */
  resetCamera() {
    this.desiredTarget = { ...SCENE_CONFIG.defaultCamera.target };
    this.desiredSpherical = cartesianToSpherical(
      SCENE_CONFIG.defaultCamera.position.x - SCENE_CONFIG.defaultCamera.target.x,
      SCENE_CONFIG.defaultCamera.position.y - SCENE_CONFIG.defaultCamera.target.y,
      SCENE_CONFIG.defaultCamera.position.z - SCENE_CONFIG.defaultCamera.target.z
    );
    this.#resetPinchState();
    this.isResetting = true;
  }

  /** Cancel any in-progress reset animation (e.g., when user grabs mouse). */
  cancelReset() {
    this.isResetting = false;
  }

  /** Clear filters, posture debounce, hand count, and zoom baseline when no hands remain. */
  onHandLost() {
    this.#resetSensorsForHandCountSwitch(0);
    this.activeHandCount = 0;
    this.candidateHandCount = 0;
    this.handCountFrames = 0;
    this.lastPalm = { x: 0.5, y: 0.5, dx: 0, dy: 0 };
    this.lastGestureState = this.#createIdleState();
  }

  #updateDebouncedPosture(rawPosture) {
    if (rawPosture === this.confirmedPosture) {
      this.candidatePosture = rawPosture;
      this.candidateFrames = 0;
    } else if (rawPosture === this.candidatePosture) {
      this.candidateFrames += 1;
      if (this.candidateFrames >= GESTURE_CONFIG.postureConfirmFrames) {
        this.confirmedPosture = rawPosture;
        this.candidateFrames = 0;
      }
    } else {
      this.candidatePosture = rawPosture;
      this.candidateFrames = 1;
    }
  }

  #applyPalmNavigation(navSubMode, safeDt) {
    if (navSubMode === 'pan') {
      const theta = this.currentSpherical.theta;
      const forwardX = -Math.sin(theta);
      const forwardZ = -Math.cos(theta);
      const rightX = Math.cos(theta);
      const rightZ = -Math.sin(theta);

      const altitudeScale = clamp(this.desiredSpherical.radius / 55, 0.35, 2.2);
      const step = GESTURE_CONFIG.panSpeed * this.sensitivity * altitudeScale * safeDt;

      // Screen Y increases downward: moving hand(s) UP (y < 0) flies FORWARD.
      const lateral = this.lastDeadzone.x * step;
      const forward = -this.lastDeadzone.y * step;

      this.desiredTarget.x = clamp(
        this.desiredTarget.x + rightX * lateral + forwardX * forward,
        SCENE_CONFIG.cityBounds.minX,
        SCENE_CONFIG.cityBounds.maxX
      );
      this.desiredTarget.z = clamp(
        this.desiredTarget.z + rightZ * lateral + forwardZ * forward,
        SCENE_CONFIG.cityBounds.minZ,
        SCENE_CONFIG.cityBounds.maxZ
      );
    } else {
      this.desiredSpherical.theta -=
        this.lastDeadzone.x * GESTURE_CONFIG.orbitSpeed * this.sensitivity * safeDt;
      this.desiredSpherical.phi = clamp(
        this.desiredSpherical.phi +
          this.lastDeadzone.y * GESTURE_CONFIG.pitchSpeed * this.sensitivity * safeDt,
        SCENE_CONFIG.cameraLimits.minPhi,
        SCENE_CONFIG.cameraLimits.maxPhi
      );
    }
  }

  /**
   * Process 1 or 2 detected MediaPipe hands (`[{ landmarks, worldLandmarks }, ...]`).
   * Automatically switches between bimanual two-hand controls and single-hand
   * fallback with frame debouncing and clean filter resets on `1 <-> 2` transitions.
   */
  processHands(hands, dt, options = {}) {
    const validHands = Array.isArray(hands)
      ? hands.filter((h) => h?.landmarks && h.landmarks.length >= 21).slice(0, 2)
      : [];

    if (validHands.length === 0) {
      this.onHandLost();
      return this.lastGestureState;
    }

    const { isNewFrame = true, videoDt = dt, aspect = 1 } = options;
    const safeDt = clamp(dt, 0, 0.05);
    const rawCount = validHands.length;
    this.isResetting = false;

    // 0. Debounce 1 <-> 2 hand transitions so transient flickers never snap the camera
    if (isNewFrame) {
      if (this.activeHandCount === 0) {
        this.activeHandCount = rawCount;
        this.candidateHandCount = rawCount;
        this.handCountFrames = 0;
        this.#resetSensorsForHandCountSwitch(rawCount);
      } else if (rawCount === this.activeHandCount) {
        this.candidateHandCount = rawCount;
        this.handCountFrames = 0;
      } else {
        if (rawCount === this.candidateHandCount) {
          this.handCountFrames += 1;
        } else {
          this.candidateHandCount = rawCount;
          this.handCountFrames = 1;
        }

        if (this.handCountFrames < GESTURE_CONFIG.handCountConfirmFrames) {
          // Hold steady while confirming hand count change
          this.zoomLockRemaining = Math.max(0, this.zoomLockRemaining - safeDt);
          this.lastGestureState = {
            ...this.lastGestureState,
            zoomDirection: 'none',
            pinchDelta: 0,
          };
          return this.lastGestureState;
        }

        this.activeHandCount = rawCount;
        this.handCountFrames = 0;
        this.#resetSensorsForHandCountSwitch(rawCount);
      }
    } else if (this.handCountFrames > 0 || validHands.length < this.activeHandCount) {
      // Duplicate render frame during transition — hold steady
      this.zoomLockRemaining = Math.max(0, this.zoomLockRemaining - safeDt);
      return this.lastGestureState;
    }

    const isTwoHand = this.activeHandCount === 2 && validHands.length >= 2;

    if (isTwoHand) {
      const handA = validHands[0];
      const handB = validHands[1];

      // 1. Update filtered two-hand midpoint, postures & inter-hand span zoom on fresh frames
      if (isNewFrame) {
        const safeVideoDt = clamp(videoDt, 1 / 120, 0.2);

        const metrics = computeTwoHandMetrics(handA.landmarks, handB.landmarks, aspect);
        this.lastPalmA = metrics.palmA;
        this.lastPalmB = metrics.palmB;
        this.lastTwoHandSpan = metrics.span;

        const filtX = this.palmFilterX.filter(metrics.midpoint.x, safeVideoDt);
        const filtY = this.palmFilterY.filter(metrics.midpoint.y, safeVideoDt);
        this.lastPalm = {
          x: filtX,
          y: filtY,
          dx: filtX - 0.5,
          dy: filtY - 0.5,
        };
        this.lastDeadzone = applyRadialDeadzone(
          this.lastPalm.dx,
          this.lastPalm.dy,
          GESTURE_CONFIG.deadzoneRadius,
          GESTURE_CONFIG.responseExponent,
          aspect
        );

        const postureA = classifyHandPosture(
          handA.landmarks,
          handA.worldLandmarks,
          this.confirmedPosture
        );
        const postureB = classifyHandPosture(
          handB.landmarks,
          handB.worldLandmarks,
          this.confirmedPosture
        );
        const eitherFist = postureA === 'fist' || postureB === 'fist';
        const bothFist = postureA === 'fist' && postureB === 'fist';
        const bothPinch = postureA === 'pinch' && postureB === 'pinch';
        const rawPosture = bothFist ? 'fist' : bothPinch ? 'pinch' : 'palm';
        this.#updateDebouncedPosture(rawPosture);

        let spanDelta = 0;
        let zoomDirection = 'none';
        if (this.confirmedPosture === 'fist' || eitherFist) {
          // Reset span baseline whenever either hand clenches so fist transitions never zoom
          this.twoHandSpanFilter.reset();
          this.prevTwoHandSpan = null;
          this.zoomLockRemaining = 0;
        } else {
          const filteredSpan = this.twoHandSpanFilter.filter(metrics.span, safeVideoDt);
          if (this.prevTwoHandSpan === null) {
            this.prevTwoHandSpan = filteredSpan;
          } else {
            const rawDelta = clamp(
              filteredSpan - this.prevTwoHandSpan,
              -GESTURE_CONFIG.twoHandMaxSpanDeltaPerFrame,
              GESTURE_CONFIG.twoHandMaxSpanDeltaPerFrame
            );
            this.prevTwoHandSpan = filteredSpan;

            const inZoomLock = this.zoomLockRemaining > 0;
            let threshold = GESTURE_CONFIG.twoHandZoomDeadzone;
            if (this.confirmedPosture === 'pinch' || inZoomLock) {
              threshold = GESTURE_CONFIG.twoHandZoomActiveDeadzone;
            } else if (!this.lastDeadzone.insideDeadzone) {
              threshold = GESTURE_CONFIG.twoHandZoomPanSuppressThreshold;
            }

            if (Math.abs(rawDelta) > threshold) {
              spanDelta = rawDelta;
              const distanceScale = Math.max(12, this.desiredSpherical.radius) / 55;
              const radiusChange =
                -rawDelta * GESTURE_CONFIG.twoHandZoomSpeed * this.sensitivity * distanceScale;

              this.desiredSpherical.radius = clamp(
                this.desiredSpherical.radius + radiusChange,
                SCENE_CONFIG.cameraLimits.minRadius,
                SCENE_CONFIG.cameraLimits.maxRadius
              );
              this.zoomLockRemaining = GESTURE_CONFIG.zoomLockDurationMs / 1000;
              // Spreading hands apart (rawDelta > 0) decreases radius -> Zoom In
              // Bringing hands together (rawDelta < 0) increases radius -> Zoom Out
              zoomDirection = rawDelta > 0 ? 'in' : 'out';
            }
          }
        }

        this.lastPinchDelta = spanDelta;
        this.lastZoomDirection = zoomDirection;
        this.lastPinchNormalized = metrics.span;
      }

      // 2. Tick zoom-lock cooldown on every animation frame
      this.zoomLockRemaining = Math.max(0, this.zoomLockRemaining - safeDt);
      const isFist = this.confirmedPosture === 'fist';
      const isPinchPosture = this.confirmedPosture === 'pinch';
      const zoomLocked =
        this.zoomLockRemaining > 0 || (this.navMode === 'auto' && isPinchPosture);

      const navSubMode =
        this.navMode === 'auto' ? (isFist ? 'orbit' : 'pan') : this.navMode;

      // 3. Midpoint Pan/Fly OR Orbit/Tilt — strictly frozen while Zoom Locked
      if (!zoomLocked && !this.lastDeadzone.insideDeadzone) {
        this.#applyPalmNavigation(navSubMode, safeDt);
      }

      let actionLabel;
      if (this.lastZoomDirection === 'in') {
        actionLabel = '2-Hand Zoom In';
      } else if (this.lastZoomDirection === 'out') {
        actionLabel = '2-Hand Zoom Out';
      } else if (zoomLocked) {
        actionLabel = '2-Hand Zoom Hold';
      } else if (this.lastDeadzone.insideDeadzone) {
        actionLabel = '2-Hand Hold';
      } else {
        actionLabel = navSubMode === 'orbit' ? '2-Hand Orbit & Tilt' : '2-Hand Pan & Fly';
      }

      this.lastGestureState = {
        mode: zoomLocked ? 'zoom' : navSubMode,
        handCount: 2,
        posture: this.confirmedPosture,
        actionLabel,
        isFist,
        isPinchPosture,
        zoomLocked,
        insideDeadzone: this.lastDeadzone.insideDeadzone,
        palm: this.lastPalm,
        palmA: this.lastPalmA,
        palmB: this.lastPalmB,
        twoHandSpan: this.lastTwoHandSpan,
        vector: {
          x: this.lastDeadzone.x,
          y: this.lastDeadzone.y,
          magnitude: this.lastDeadzone.magnitude,
        },
        pinchNormalized: this.lastPinchNormalized,
        pinchDelta: this.lastPinchDelta,
        zoomDirection: this.lastZoomDirection,
      };

      return this.lastGestureState;
    }

    // --- Single-Hand Fallback ---
    const { landmarks, worldLandmarks = null } = validHands[0];

    if (isNewFrame) {
      const safeVideoDt = clamp(videoDt, 1 / 120, 0.2);

      // 1a. Rigid palm polygon centroid smoothed with One-Euro filter
      const rawPalm = computeMirroredPalmOffset(landmarks);
      const filtX = this.palmFilterX.filter(rawPalm.x, safeVideoDt);
      const filtY = this.palmFilterY.filter(rawPalm.y, safeVideoDt);
      this.lastPalm = {
        x: filtX,
        y: filtY,
        dx: filtX - 0.5,
        dy: filtY - 0.5,
      };
      this.lastDeadzone = applyRadialDeadzone(
        this.lastPalm.dx,
        this.lastPalm.dy,
        GESTURE_CONFIG.deadzoneRadius,
        GESTURE_CONFIG.responseExponent,
        aspect
      );

      // 1b. Posture classification with consecutive-frame debounce
      const rawPosture = classifyHandPosture(
        landmarks,
        worldLandmarks,
        this.confirmedPosture
      );
      this.#updateDebouncedPosture(rawPosture);

      // 1c. Pinch Zoom (3D worldLandmarks preferred) with anti-cross-talk thresholds
      const pinchNormalized = computeNormalizedPinch(landmarks, worldLandmarks, aspect);
      this.lastPinchNormalized = pinchNormalized;
      let pinchDelta = 0;
      let zoomDirection = 'none';

      if (this.confirmedPosture === 'fist' || rawPosture === 'fist') {
        // Reset pinch baseline whenever fist is detected or confirmed so
        // clenching never zooms out during debounce frames and opening never spikes.
        this.pinchFilter.reset();
        this.prevFilteredPinch = null;
        this.zoomLockRemaining = 0;
      } else {
        const filteredPinch = this.pinchFilter.filter(pinchNormalized, safeVideoDt);
        if (this.prevFilteredPinch === null) {
          this.prevFilteredPinch = filteredPinch;
        } else {
          const rawDelta = clamp(
            filteredPinch - this.prevFilteredPinch,
            -GESTURE_CONFIG.maxPinchDeltaPerFrame,
            GESTURE_CONFIG.maxPinchDeltaPerFrame
          );
          this.prevFilteredPinch = filteredPinch;

          const inZoomLock = this.zoomLockRemaining > 0;
          let threshold = GESTURE_CONFIG.pinchDeltaDeadzone;
          if (this.confirmedPosture === 'pinch' || inZoomLock) {
            threshold = GESTURE_CONFIG.pinchActiveDeadzone;
          } else if (!this.lastDeadzone.insideDeadzone) {
            threshold = GESTURE_CONFIG.pinchPanSuppressThreshold;
          }

          if (Math.abs(rawDelta) > threshold) {
            pinchDelta = rawDelta;
            const distanceScale = Math.max(12, this.desiredSpherical.radius) / 55;
            const radiusChange =
              -rawDelta * GESTURE_CONFIG.zoomSpeed * this.sensitivity * distanceScale;

            this.desiredSpherical.radius = clamp(
              this.desiredSpherical.radius + radiusChange,
              SCENE_CONFIG.cameraLimits.minRadius,
              SCENE_CONFIG.cameraLimits.maxRadius
            );
            this.zoomLockRemaining = GESTURE_CONFIG.zoomLockDurationMs / 1000;
            // Opening pinch (rawDelta > 0) decreases radius -> Zoom In
            // Closing pinch (rawDelta < 0) increases radius -> Zoom Out
            zoomDirection = rawDelta > 0 ? 'in' : 'out';
          }
        }
      }

      this.lastPinchDelta = pinchDelta;
      this.lastZoomDirection = zoomDirection;
    }

    // 2. Tick zoom-lock cooldown on every animation frame
    this.zoomLockRemaining = Math.max(0, this.zoomLockRemaining - safeDt);
    const isFist = this.confirmedPosture === 'fist';
    const isPinchPosture = this.confirmedPosture === 'pinch';
    const zoomLocked =
      this.zoomLockRemaining > 0 || (this.navMode === 'auto' && isPinchPosture);

    const navSubMode =
      this.navMode === 'auto' ? (isFist ? 'orbit' : 'pan') : this.navMode;

    // 3. Palm Navigation (Pan/Fly OR Orbit/Tilt) — strictly frozen while Zoom Locked
    if (!zoomLocked && !this.lastDeadzone.insideDeadzone) {
      this.#applyPalmNavigation(navSubMode, safeDt);
    }

    // 4. Build clear HUD readout label
    let actionLabel;
    if (this.lastZoomDirection === 'in') {
      actionLabel = 'Zoom In';
    } else if (this.lastZoomDirection === 'out') {
      actionLabel = 'Zoom Out';
    } else if (zoomLocked) {
      actionLabel = 'Zoom Hold';
    } else if (this.lastDeadzone.insideDeadzone) {
      actionLabel = 'Center Hold';
    } else {
      actionLabel = navSubMode === 'orbit' ? 'Orbit & Tilt' : 'Pan & Fly';
    }

    this.lastGestureState = {
      mode: zoomLocked ? 'zoom' : navSubMode,
      handCount: 1,
      posture: this.confirmedPosture,
      actionLabel,
      isFist,
      isPinchPosture,
      zoomLocked,
      insideDeadzone: this.lastDeadzone.insideDeadzone,
      palm: this.lastPalm,
      palmA: null,
      palmB: null,
      twoHandSpan: 0,
      vector: {
        x: this.lastDeadzone.x,
        y: this.lastDeadzone.y,
        magnitude: this.lastDeadzone.magnitude,
      },
      pinchNormalized: this.lastPinchNormalized,
      pinchDelta: this.lastPinchDelta,
      zoomDirection: this.lastZoomDirection,
    };

    return this.lastGestureState;
  }

  /**
   * Single-hand convenience wrapper kept for backwards compatibility.
   */
  processLandmarks(landmarks, dt, options = {}) {
    if (!landmarks || landmarks.length < 21) {
      this.onHandLost();
      return this.lastGestureState;
    }
    return this.processHands(
      [{ landmarks, worldLandmarks: options.worldLandmarks ?? null }],
      dt,
      options
    );
  }

  /**
   * Smoothly interpolate current camera target & spherical offset toward desired
   * values and write the resulting world pose to Three.js camera & target.
   */
  applyToCamera(camera, targetVec, dt, rateOverride = null) {
    const rate =
      rateOverride ??
      (this.isResetting ? GESTURE_CONFIG.resetLerpRate : GESTURE_CONFIG.cameraLerpRate);
    const alpha = dampLerpFactor(rate, dt);

    // Lerp focal target position
    this.currentTarget.x = lerp(this.currentTarget.x, this.desiredTarget.x, alpha);
    this.currentTarget.y = lerp(this.currentTarget.y, this.desiredTarget.y, alpha);
    this.currentTarget.z = lerp(this.currentTarget.z, this.desiredTarget.z, alpha);

    // Lerp spherical coordinates (taking shortest wrap-around path for azimuth theta)
    this.currentSpherical.radius = lerp(
      this.currentSpherical.radius,
      this.desiredSpherical.radius,
      alpha
    );
    this.currentSpherical.phi = lerp(
      this.currentSpherical.phi,
      this.desiredSpherical.phi,
      alpha
    );
    const dTheta = shortestAngleDelta(
      this.currentSpherical.theta,
      this.desiredSpherical.theta
    );
    this.currentSpherical.theta += dTheta * alpha;

    // Convert smoothed spherical offset back to Cartesian camera world position
    const offset = sphericalToCartesian(
      this.currentSpherical.radius,
      this.currentSpherical.theta,
      this.currentSpherical.phi
    );

    camera.position.set(
      this.currentTarget.x + offset.x,
      Math.max(1.2, this.currentTarget.y + offset.y),
      this.currentTarget.z + offset.z
    );
    targetVec.set(this.currentTarget.x, this.currentTarget.y, this.currentTarget.z);
    camera.lookAt(targetVec);

    // Finish reset animation smoothly once converged
    if (this.isResetting) {
      const targetErr = Math.hypot(
        this.currentTarget.x - this.desiredTarget.x,
        this.currentTarget.y - this.desiredTarget.y,
        this.currentTarget.z - this.desiredTarget.z
      );
      const radiusErr = Math.abs(this.currentSpherical.radius - this.desiredSpherical.radius);
      const phiErr = Math.abs(this.currentSpherical.phi - this.desiredSpherical.phi);
      const thetaErr = Math.abs(
        shortestAngleDelta(this.currentSpherical.theta, this.desiredSpherical.theta)
      );
      if (targetErr < 0.08 && radiusErr < 0.08 && phiErr < 0.005 && thetaErr < 0.005) {
        this.isResetting = false;
      }
    }
  }
}
