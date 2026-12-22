/**
 * AeroGrid 3D — MediaPipe Hand Tracking & PiP Overlay Renderer
 * ------------------------------------------------------------
 * Lazy-loads @mediapipe/tasks-vision (HandLandmarker) only when
 * the user clicks "Start Camera", so the 3D city renders instantly.
 * Automatically falls back from GPU delegate to CPU delegate if needed.
 */

import { GESTURE_CONFIG, TRACKER_CONFIG } from './config.js';

// Standard MediaPipe 21-point hand skeleton connections
const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // Index
  [5, 9], [9, 10], [10, 11], [11, 12],  // Middle
  [9, 13], [13, 14], [14, 15], [15, 16],// Ring
  [13, 17], [17, 18], [18, 19], [19, 20], // Pinky
  [0, 17],                              // Palm base
];

/** Translate DOMException camera errors into friendly, actionable messages. */
function formatCameraError(error) {
  const name = error?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera permission was denied. Please allow webcam access in your browser settings and try again. You can still navigate with your mouse or trackpad.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No webcam was found on this device. Connect a camera to use hand gestures, or continue exploring with mouse/trackpad controls.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Your webcam is currently in use by another application. Close the other app and click Start Camera again.';
  }
  if (name === 'OverconstrainedError') {
    return 'Your webcam does not support the requested video constraints. Try disconnecting external cameras or refreshing the page.';
  }
  if (name === 'SecurityError') {
    return 'Webcam access requires a secure context (localhost or HTTPS). Serve this app via npx serve or VS Code Live Server.';
  }
  return error?.message || 'Unable to start webcam or hand-tracking model.';
}

export class HandTracker {
  constructor() {
    this.handLandmarker = null;
    this.visionModule = null;
    this.videoEl = null;
    this.stream = null;
    this.lastVideoTime = -1;
    this.lastTimestampMs = 0;
    this.lastNewFrameMs = 0;
    this.lastHands = [];
    this.delegate = 'GPU';
  }

  /** Lazy-load MediaPipe Tasks Vision bundle and create HandLandmarker instance. */
  async #ensureModel() {
    if (this.handLandmarker) return;

    if (!this.visionModule) {
      this.visionModule = await import(TRACKER_CONFIG.visionBundleUrl);
    }

    const { FilesetResolver, HandLandmarker } = this.visionModule;
    const vision = await FilesetResolver.forVisionTasks(TRACKER_CONFIG.wasmPath);

    try {
      this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: TRACKER_CONFIG.modelAssetPath,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numHands: TRACKER_CONFIG.maxHands,
        minHandDetectionConfidence: TRACKER_CONFIG.minHandDetectionConfidence,
        minHandPresenceConfidence: TRACKER_CONFIG.minHandPresenceConfidence,
        minTrackingConfidence: TRACKER_CONFIG.minTrackingConfidence,
      });
      this.delegate = 'GPU';
    } catch (gpuError) {
      console.warn('[HandTracker] GPU delegate unavailable, falling back to CPU:', gpuError);
      this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: TRACKER_CONFIG.modelAssetPath,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numHands: TRACKER_CONFIG.maxHands,
        minHandDetectionConfidence: TRACKER_CONFIG.minHandDetectionConfidence,
        minHandPresenceConfidence: TRACKER_CONFIG.minHandPresenceConfidence,
        minTrackingConfidence: TRACKER_CONFIG.minTrackingConfidence,
      });
      this.delegate = 'CPU';
    }
  }

  /**
   * Request webcam permission, attach stream to video element, and initialize
   * the MediaPipe HandLandmarker model.
   */
  async start(videoEl, onStatusChange) {
    this.videoEl = videoEl;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Webcam API is unavailable. Make sure you are running on localhost or HTTPS (not file://).'
      );
    }

    onStatusChange?.('Requesting Camera...');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
          facingMode: 'user',
        },
        audio: false,
      });
    } catch (err) {
      throw new Error(formatCameraError(err));
    }

    try {
      this.videoEl.srcObject = this.stream;
      await new Promise((resolve, reject) => {
        const onLoaded = () => {
          cleanup();
          resolve();
        };
        const onErr = (e) => {
          cleanup();
          reject(e);
        };
        const cleanup = () => {
          this.videoEl.removeEventListener('loadedmetadata', onLoaded);
          this.videoEl.removeEventListener('error', onErr);
        };
        this.videoEl.addEventListener('loadedmetadata', onLoaded);
        this.videoEl.addEventListener('error', onErr);
      });
      await this.videoEl.play();

      onStatusChange?.('Loading Hand Model...');
      await this.#ensureModel();
    } catch (err) {
      this.stop();
      throw new Error(formatCameraError(err));
    }

    this.lastVideoTime = -1;
    this.lastTimestampMs = 0;
    this.lastNewFrameMs = 0;
    this.lastHands = [];
  }

  /** Stop all webcam tracks and clear element bindings. */
  stop() {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    this.lastVideoTime = -1;
    this.lastNewFrameMs = 0;
    this.lastHands = [];
  }

  /**
   * Run hand detection on the current video frame when a fresh frame is ready.
   * Tracks up to `TRACKER_CONFIG.maxHands` (2) hands sorted deterministically
   * left-to-right in mirrored screen space. Cached frames are tagged
   * `isNewFrame: false` so gesture math never double-applies deltas on 120Hz+ displays.
   */
  detect(nowMs) {
    if (!this.handLandmarker || !this.videoEl || this.videoEl.readyState < 2) {
      return null;
    }

    const aspect =
      this.videoEl.videoWidth && this.videoEl.videoHeight
        ? this.videoEl.videoWidth / this.videoEl.videoHeight
        : 4 / 3;

    if (this.videoEl.currentTime === this.lastVideoTime) {
      if (this.lastHands.length === 0) return null;
      return {
        hands: this.lastHands,
        landmarks: this.lastHands[0].landmarks,
        worldLandmarks: this.lastHands[0].worldLandmarks,
        isNewFrame: false,
        videoDt: 0,
        aspect,
      };
    }

    this.lastVideoTime = this.videoEl.currentTime;
    const videoDt =
      this.lastNewFrameMs > 0
        ? Math.min((nowMs - this.lastNewFrameMs) / 1000, 0.2)
        : 1 / 30;
    this.lastNewFrameMs = nowMs;

    // MediaPipe requires strictly monotonically increasing timestamps in VIDEO mode.
    const timestamp = Math.max(nowMs, this.lastTimestampMs + 1);
    this.lastTimestampMs = timestamp;

    const result = this.handLandmarker.detectForVideo(this.videoEl, timestamp);
    const detectedHands = [];
    if (result?.landmarks && result.landmarks.length > 0) {
      for (let i = 0; i < result.landmarks.length; i += 1) {
        const landmarks = result.landmarks[i];
        if (!landmarks || landmarks.length < 21) continue;
        detectedHands.push({
          landmarks,
          worldLandmarks: result.worldLandmarks?.[i] ?? null,
          handedness: result.handednesses?.[i]?.[0]?.categoryName ?? null,
        });
      }
      // Sort left-to-right in mirrored screen space so MediaPipe swaps never flicker
      detectedHands.sort(
        (a, b) => (1.0 - a.landmarks[9].x) - (1.0 - b.landmarks[9].x)
      );
    }

    this.lastHands = detectedHands;
    if (this.lastHands.length === 0) return null;

    return {
      hands: this.lastHands,
      landmarks: this.lastHands[0].landmarks,
      worldLandmarks: this.lastHands[0].worldLandmarks,
      isNewFrame: true,
      videoDt,
      aspect,
    };
  }

  /**
   * Draw mirrored hand skeletons (1 or 2 hands), true circular deadzone reticle,
   * inter-hand zoom bridge (2 hands) or pinch indicator (1 hand), and smoothed
   * palm/midpoint marker onto the PiP canvas.
   *
   * Accounts for `#webcam-video`'s `object-fit: cover` crop on wide (e.g. 16:9)
   * webcams so skeleton lines align accurately with the rendered video feed.
   */
  drawOverlay(canvas, handsOrLandmarks, gestureState) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Normalize input: accept array of hand objects, single landmark array, or null
    let hands = [];
    if (Array.isArray(handsOrLandmarks) && handsOrLandmarks.length > 0) {
      if (handsOrLandmarks[0]?.landmarks) {
        hands = handsOrLandmarks.filter((hand) => hand?.landmarks?.length >= 21);
      } else if (handsOrLandmarks.length >= 21) {
        hands = [{ landmarks: handsOrLandmarks }];
      }
    }

    const canvasAspect = w / Math.max(1, h);
    const videoAspect =
      this.videoEl?.videoWidth > 0 && this.videoEl?.videoHeight > 0
        ? this.videoEl.videoWidth / this.videoEl.videoHeight
        : canvasAspect;

    // Map normalized mirrored video coords (mx in 0..1, y in 0..1) into cover-cropped canvas px
    const mapMirroredToPx = (mx, y) => {
      if (videoAspect > canvasAspect) {
        const scaleX = videoAspect / canvasAspect;
        return {
          x: (0.5 + (mx - 0.5) * scaleX) * w,
          y: y * h,
        };
      }
      const scaleY = canvasAspect / videoAspect;
      return {
        x: mx * w,
        y: (0.5 + (y - 0.5) * scaleY) * h,
      };
    };

    const toPx = (lm) => mapMirroredToPx(1.0 - lm.x, lm.y);

    const cx = w * 0.5;
    const cy = h * 0.5;
    const dzRadiusPx = GESTURE_CONFIG.deadzoneRadius * h;

    // 1. Center Deadzone Reticle (true circle matching aspect-normalized radial deadzone)
    const isZoomLocked = Boolean(gestureState?.zoomLocked);
    const inDeadzone = hands.length === 0 || gestureState?.insideDeadzone;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, dzRadiusPx, 0, Math.PI * 2);
    if (isZoomLocked) {
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
      ctx.lineWidth = 2;
    } else {
      ctx.strokeStyle = inDeadzone
        ? 'rgba(52, 211, 153, 0.55)'
        : 'rgba(148, 163, 184, 0.38)';
      ctx.lineWidth = 1.5;
    }
    ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Center crosshair
    ctx.beginPath();
    ctx.moveTo(cx - 6, cy);
    ctx.lineTo(cx + 6, cy);
    ctx.moveTo(cx, cy - 6);
    ctx.lineTo(cx, cy + 6);
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    if (hands.length === 0) return;

    // 2. Hand Skeleton Connections & Joints for every detected hand
    let skeletonColor = 'rgba(56, 189, 248, 0.65)';
    if (isZoomLocked || gestureState?.isPinchPosture) {
      skeletonColor = 'rgba(129, 140, 248, 0.82)';
    } else if (gestureState?.isFist) {
      skeletonColor = 'rgba(245, 158, 11, 0.72)';
    }

    let pinchColor = 'rgba(165, 180, 252, 0.85)';
    if (gestureState?.zoomDirection === 'in') {
      pinchColor = 'rgba(34, 211, 238, 0.95)'; // Bright cyan = Zoom In
    } else if (gestureState?.zoomDirection === 'out') {
      pinchColor = 'rgba(251, 146, 60, 0.95)'; // Warm orange = Zoom Out
    }

    const isTwoHand = hands.length >= 2;

    for (const hand of hands) {
      const landmarks = hand.landmarks;
      ctx.save();
      ctx.strokeStyle = skeletonColor;
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) {
        const pa = toPx(landmarks[a]);
        const pb = toPx(landmarks[b]);
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
      }
      ctx.stroke();
      ctx.restore();

      for (let i = 0; i < landmarks.length; i += 1) {
        if (!isTwoHand && i === 9) continue; // Single-hand draws smoothed marker below
        const pt = toPx(landmarks[i]);
        const isPinchTip = !isTwoHand && (i === 4 || i === 8);

        ctx.beginPath();
        if (isPinchTip) {
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = pinchColor;
          ctx.fill();
          ctx.lineWidth = 1.2;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
        } else {
          ctx.arc(pt.x, pt.y, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(226, 232, 240, 0.8)';
          ctx.fill();
        }
      }
    }

    if (isTwoHand) {
      // 3a. Two-hand inter-palm connecting bridge line
      const pA = gestureState?.palmA
        ? mapMirroredToPx(gestureState.palmA.x, gestureState.palmA.y)
        : toPx(hands[0].landmarks[9]);
      const pB = gestureState?.palmB
        ? mapMirroredToPx(gestureState.palmB.x, gestureState.palmB.y)
        : toPx(hands[1].landmarks[9]);

      let bridgeColor = 'rgba(56, 189, 248, 0.78)';
      if (gestureState?.zoomDirection === 'in') {
        bridgeColor = 'rgba(34, 211, 238, 0.96)';
      } else if (gestureState?.zoomDirection === 'out') {
        bridgeColor = 'rgba(251, 146, 60, 0.96)';
      } else if (isZoomLocked || gestureState?.isPinchPosture) {
        bridgeColor = 'rgba(129, 140, 248, 0.9)';
      } else if (gestureState?.isFist) {
        bridgeColor = 'rgba(251, 191, 36, 0.9)';
      }

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.strokeStyle = bridgeColor;
      ctx.lineWidth = gestureState?.zoomDirection !== 'none' ? 3.4 : 2.2;
      ctx.stroke();
      ctx.restore();

      // Draw both palm anchor dots
      for (const anchor of [pA, pB]) {
        ctx.beginPath();
        ctx.arc(anchor.x, anchor.y, 4.4, 0, Math.PI * 2);
        ctx.fillStyle = bridgeColor;
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }

      // Draw smoothed midpoint & displacement arrow (hidden while zoom-locked)
      const pMid = gestureState?.palm
        ? mapMirroredToPx(gestureState.palm.x, gestureState.palm.y)
        : { x: (pA.x + pB.x) * 0.5, y: (pA.y + pB.y) * 0.5 };

      if (gestureState && !gestureState.insideDeadzone && !isZoomLocked) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(pMid.x, pMid.y);
        ctx.strokeStyle = gestureState.isFist
          ? 'rgba(251, 191, 36, 0.85)'
          : 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }

      ctx.beginPath();
      ctx.arc(pMid.x, pMid.y, 5.5, 0, Math.PI * 2);
      if (isZoomLocked || gestureState?.isPinchPosture) {
        ctx.fillStyle = '#818cf8';
      } else {
        ctx.fillStyle = gestureState?.isFist ? '#fbbf24' : '#38bdf8';
      }
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    } else {
      // 3b. Single-hand pinch line & smoothed palm marker
      const landmarks = hands[0].landmarks;
      const pPalm = gestureState?.palm
        ? mapMirroredToPx(gestureState.palm.x, gestureState.palm.y)
        : toPx(landmarks[9]);

      if (gestureState && !gestureState.insideDeadzone && !isZoomLocked) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(pPalm.x, pPalm.y);
        ctx.strokeStyle = gestureState.isFist
          ? 'rgba(251, 191, 36, 0.85)'
          : 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }

      const pThumb = toPx(landmarks[4]);
      const pIndex = toPx(landmarks[8]);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pThumb.x, pThumb.y);
      ctx.lineTo(pIndex.x, pIndex.y);
      ctx.strokeStyle = pinchColor;
      ctx.lineWidth = gestureState?.zoomDirection !== 'none' ? 3.2 : 2;
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(pPalm.x, pPalm.y, 5.5, 0, Math.PI * 2);
      if (isZoomLocked || gestureState?.isPinchPosture) {
        ctx.fillStyle = '#818cf8';
      } else {
        ctx.fillStyle = gestureState?.isFist ? '#fbbf24' : '#38bdf8';
      }
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
  }
}
