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

    // Parameters
    this.diffThreshold = 25; // 0-255
    this.motionBlockSize = 4;
    this.minRegionBlocks = 5;
    this.matchDistance = 60;
    this.maxMissedFrames = 10;
  }

  /**
   * Process a frame from a video element and return tracked subjects
   * with bounding boxes in full-resolution coordinates.
   */
  processFrame(video) {
    if (video.readyState < 2) return [];

    this.ctx.drawImage(video, 0, 0, this.procWidth, this.procHeight);
    const frame = this.ctx.getImageData(0, 0, this.procWidth, this.procHeight);
    const motionRegions = this._detectMotionRegions(frame);
    const boxes = this._regionsToBoxes(motionRegions);
    const scaledBoxes = boxes.map((b) => this._scaleBox(b));

    const now = performance.now();
    this._updateTracks(scaledBoxes, now);

    return this.subjects.filter((s) => s.active);
  }

  _scaleBox(box) {
    const scaleX = this.width / this.procWidth;
    const scaleY = this.height / this.procHeight;
    return {
      x: box.x * scaleX,
      y: box.y * scaleY,
      w: box.w * scaleX,
      h: box.h * scaleY,
    };
  }