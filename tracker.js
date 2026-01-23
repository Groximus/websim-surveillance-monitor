/// Simple motion-based subject tracker (no external models)

class MotionTracker {
  constructor(width, height) {
    this.width = width;
    this.height = height;

    // Processing resolution (lower for speed)
    this.procWidth = 160;
    this.procHeight = Math.round((height / width) * this.procWidth);

    this.offscreen = document.createElement("canvas");
    this.offscreen.width = this.procWidth;
    this.offscreen.height = this.procHeight;
    this.ctx = this.offscreen.getContext("2d", { willReadFrequently: true });

    this.background = null;
    this.frameCount = 0;

    /** @type {TrackedSubject[]} */
    this.subjects = [];
    this.nextId = 1;
    this.noDetectionFrames = 0;
=======
class MotionTracker {
  constructor(width, height) {
    this.width = width;
    this.height = height;

    // Processing resolution (lower for speed)
    this.procWidth = 160;
    this.procHeight = Math.round((height / width) * this.procWidth);

    this.offscreen = document.createElement("canvas");
    this.offscreen.width = this.procWidth;
    this.offscreen.height = this.procHeight;
    this.ctx = this.offscreen.getContext("2d", { willReadFrequently: true });

    this.background = null;
    this.frameCount = 0;

    /** @type {TrackedSubject[]} */
    this.subjects = [];
    this.nextId = 1;
    this.noDetectionFrames = 0;

    // Face detection (if supported by the browser)
    this.faceDetector = typeof window !== "undefined" && "FaceDetector" in window
      ? new window.FaceDetector({ fastMode: true })
      : null;
    this._facePromisePending = false;
    this.lastFaces = []; // faces scaled to full-resolution coordinates
>>>>>>> REPLACE

  /**
   * Process a frame from a video element and return tracked subjects
   * with bounding boxes in full-resolution coordinates.
   */
  processFrame(video) {
    if (video.readyState < 2) return [];

    this.ctx.drawImage(video, 0, 0, this.procWidth, this.procHeight);
    const frame = this.ctx.getImageData(0, 0, this.procWidth, this.procHeight);

    const motionMask = this._computeMotionMask(frame);
=======
  /**
   * Process a frame from a video element and return tracked subjects
   * with bounding boxes in full-resolution coordinates.
   */
  processFrame(video) {
    if (video.readyState < 2) return [];

    this.ctx.drawImage(video, 0, 0, this.procWidth, this.procHeight);
    const frame = this.ctx.getImageData(0, 0, this.procWidth, this.procHeight);

    // Opportunistically run face detection on the low-res frame
    this._maybeRunFaceDetector();

    const motionMask = this._computeMotionMask(frame);
>>>>>>> REPLACE

    const scaledBoxes = mergedBoxes.map((b) => this._scaleBox(b));

    const now = performance.now();
    this._updateTracks(scaledBoxes, now);

    return this.subjects.filter((s) => s.active);
=======
    const scaledBoxes = mergedBoxes.map((b) => this._scaleBox(b));

    const now = performance.now();
    this._updateTracks(scaledBoxes, now);

    // After motion-based tracking, refine subject centers using faces/eyes if available
    this._applyFaceCenters();

    return this.subjects.filter((s) => s.active);
>>>>>>> REPLACE

    this.maxBoxAreaRatio = 0.9;  // discard only near-full-frame blobs
  }
=======
    this.maxBoxAreaRatio = 0.9;  // discard only near-full-frame blobs
  }

  _maybeRunFaceDetector() {
    if (!this.faceDetector || this._facePromisePending) return;

    this._facePromisePending = true;
    // Run on the low-res offscreen canvas we just drew into
    this.faceDetector
      .detect(this.offscreen)
      .then((faces) => {
        const scaleX = this.width / this.procWidth;
        const scaleY = this.height / this.procHeight;
        this.lastFaces = faces.map((f) => {
          const { x, y, width, height } = f.boundingBox;
          return {
            x: x * scaleX,
            y: y * scaleY,
            w: width * scaleX,
            h: height * scaleY,
          };
        });
      })
      .catch(() => {
        // If detection fails, just clear faces for this cycle
        this.lastFaces = [];
      })
      .finally(() => {
        this._facePromisePending = false;
      });
  }
>>>>>>> REPLACE

    // If we've gone a very long time with absolutely no detections,
    // consider all remaining tracks as lost (scene is empty).
    if (this.noDetectionFrames > this.maxMissedFramesInterior) {
      for (const s of this.subjects) {
        if (s.active) {
          s.active = false;
        }
      }
      // Scene is empty; also clear any pending detections
      this.pendingDetections = [];
    }

    // Suppress duplicate tracks that overlap the same person area
    this._suppressDuplicateTracks();
  }
=======
    // If we've gone a very long time with absolutely no detections,
    // consider all remaining tracks as lost (scene is empty).
    if (this.noDetectionFrames > this.maxMissedFramesInterior) {
      for (const s of this.subjects) {
        if (s.active) {
          s.active = false;
        }
      }
      // Scene is empty; also clear any pending detections
      this.pendingDetections = [];
    }

    // Suppress duplicate tracks that overlap the same person area
    this._suppressDuplicateTracks();
  }

  _applyFaceCenters() {
    if (!this.lastFaces || !this.lastFaces.length) return;
    const faces = this.lastFaces;

    for (const s of this.subjects) {
      if (!s.active) continue;

      // Find the face most overlapped with this subject box
      let bestFace = null;
      let bestIoU = 0;

      for (const f of faces) {
        const iou = this._iou(
          { x: s.x, y: s.y, w: s.w, h: s.h },
          { x: f.x, y: f.y, w: f.w, h: f.h }
        );
        if (iou > bestIoU) {
          bestIoU = iou;
          bestFace = f;
        }
      }

      // Require some overlap so we don't assign random faces
      if (!bestFace || bestIoU < 0.1) continue;

      const fx = bestFace.x;
      const fy = bestFace.y;
      const fw = bestFace.w;
      const fh = bestFace.h;

      // Approximate eye positions inside the face box:
      // horizontally at ~30% and ~70%, vertically at ~40% from the top
      const eyeY = fy + fh * 0.4;
      const leftEyeX = fx + fw * 0.3;
      const rightEyeX = fx + fw * 0.7;

      const eyeCenterX = (leftEyeX + rightEyeX) / 2;
      const eyeCenterY = eyeY;

      // Store for drawing
      s.leftEyeX = leftEyeX;
      s.leftEyeY = eyeY;
      s.rightEyeX = rightEyeX;
      s.rightEyeY = eyeY;
      s.eyeCenterX = eyeCenterX;
      s.eyeCenterY = eyeCenterY;

      // Use the eye midpoint as the reference for subject center,
      // but smooth it so the box doesn't jitter.
      const prevCenterX = s.centerX ?? (s.x + s.w / 2);
      const prevCenterY = s.centerY ?? (s.y + s.h / 2);
      const alpha = 0.8;

      s.centerX = alpha * eyeCenterX + (1 - alpha) * prevCenterX;
      s.centerY = alpha * eyeCenterY + (1 - alpha) * prevCenterY;

      // Recenter the subject rectangle around this new center
      s.x = s.centerX - s.w / 2;
      s.y = s.centerY - s.h / 2;

      // Clamp to frame bounds
      if (s.x < 0) s.x = 0;
      if (s.y < 0) s.y = 0;
      if (s.x + s.w > this.width) s.x = this.width - s.w;
      if (s.y + s.h > this.height) s.y = this.height - s.h;
    }
  }
>>>>>>> REPLACE