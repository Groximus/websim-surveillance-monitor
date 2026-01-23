class MotionTracker {
  constructor(width, height) {
    this.width = width;
    this.height = height;

    // Internal working canvas for frame analysis
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.canvas.width = width;
    this.canvas.height = height;

    this.prevImageData = null;
    this.frameIndex = 0;

    // Tracking state
    this.nextId = 1;
    this.tracks = new Map(); // id -> track
    this.maxMissedFrames = 12; // how long to keep subjects after they vanish
  }

  _resizeIfNeeded(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.width = w;
      this.height = h;
      this.prevImageData = null;
      this.tracks.clear();
      this.nextId = 1;
    }
  }

  /**
   * Process one video frame and return active subject tracks.
   * Each subject: { id, x, y, w, h, startedAt }
   */
  processFrame(videoEl) {
    const w = this.width;
    const h = this.height;
    if (!w || !h || !videoEl.videoWidth || !videoEl.videoHeight) {
      return [];
    }

    this._resizeIfNeeded(w, h);

    // Draw current frame scaled to working canvas
    this.ctx.drawImage(videoEl, 0, 0, w, h);
    const currImage = this.ctx.getImageData(0, 0, w, h);

    let motionMask = null;

    if (this.prevImageData) {
      motionMask = this._computeMotionMask(currImage, this.prevImageData, w, h);
    }

    this.prevImageData = currImage;
    this.frameIndex++;

    // If no motion mask yet (first frame), just decay existing tracks
    if (!motionMask) {
      return this._updateTracks([], performance.now());
    }

    // Find bounding boxes of moving regions
    const blobs = this._extractBlobs(motionMask, w, h);

    // Smooth/expand blobs a bit to better approximate full human size
    const expandedBlobs = blobs.map((b) => {
      const padX = b.w * 0.25;
      const padY = b.h * 0.4;
      const x = Math.max(0, b.x - padX);
      const y = Math.max(0, b.y - padY);
      const wBox = Math.min(this.width - x, b.w + padX * 2);
      const hBox = Math.min(this.height - y, b.h + padY * 2);
      return { x, y, w: wBox, h: hBox };
    });

    const now = performance.now();
    return this._updateTracks(expandedBlobs, now);
  }

  /**
   * Simple frame-diff motion mask (grayscale difference).
   */
  _computeMotionMask(curr, prev, w, h) {
    const len = w * h;
    const mask = new Uint8Array(len);
    const threshold = 25; // per-channel difference
    const stride = 4;

    const currData = curr.data;
    const prevData = prev.data;

    for (let i = 0, p = 0; i < len; i++, p += stride) {
      const dr = Math.abs(currData[p] - prevData[p]);
      const dg = Math.abs(currData[p + 1] - prevData[p + 1]);
      const db = Math.abs(currData[p + 2] - prevData[p + 2]);

      // Simple threshold on sum of differences
      const diff = (dr + dg + db) / 3;
      mask[i] = diff > threshold ? 1 : 0;
    }

    return mask;
  }

  /**
   * Extract connected components (very simple 4-neighbour BFS) from motion mask.
   * Returns array of {x, y, w, h}
   */
  _extractBlobs(mask, w, h) {
    const visited = new Uint8Array(mask.length);
    const blobs = [];
    const minPixels = Math.max(200, (w * h) * 0.002); // ignore tiny specks

    const index = (x, y) => y * w + x;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = index(x, y);
        if (visited[idx] || !mask[idx]) continue;

        // BFS flood-fill
        let queue = [idx];
        visited[idx] = 1;

        let minX = x, maxX = x;
        let minY = y, maxY = y;
        let count = 0;

        while (queue.length) {
          const current = queue.pop();
          const cx = current % w;
          const cy = (current / w) | 0;
          count++;

          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          // Neighbours: 4-way
          const neighbours = [
            [cx - 1, cy],
            [cx + 1, cy],
            [cx, cy - 1],
            [cx, cy + 1],
          ];

          for (const [nx, ny] of neighbours) {
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
            const nIdx = index(nx, ny);
            if (!visited[nIdx] && mask[nIdx]) {
              visited[nIdx] = 1;
              queue.push(nIdx);
            }
          }
        }

        if (count >= minPixels) {
          blobs.push({
            x: minX,
            y: minY,
            w: maxX - minX + 1,
            h: maxY - minY + 1,
          });
        }
      }
    }

    return blobs;
  }

  /**
   * Associate new blobs with existing tracks, update them, and
   * keep a stable ID across frames even when motion stops.
   */
  _updateTracks(detections, now) {
    const usedDetections = new Set();
    const updatedTracks = new Map();

    // Helper to compute IoU between boxes
    const iou = (a, b) => {
      const x1 = Math.max(a.x, b.x);
      const y1 = Math.max(a.y, b.y);
      const x2 = Math.min(a.x + a.w, b.x + b.w);
      const y2 = Math.min(a.y + a.h, b.y + b.h);
      const iw = Math.max(0, x2 - x1);
      const ih = Math.max(0, y2 - y1);
      const inter = iw * ih;
      if (inter <= 0) return 0;
      const union =
        a.w * a.h + b.w * b.h - inter;
      return inter / union;
    };

    // Try to match each existing track to a detection
    for (const [id, track] of this.tracks.entries()) {
      let bestIdx = -1;
      let bestScore = 0;

      for (let i = 0; i < detections.length; i++) {
        if (usedDetections.has(i)) continue;
        const det = detections[i];
        const score = iou(track, det);

        // Require some overlap or closeness
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }

      if (bestIdx !== -1 && bestScore > 0.1) {
        // Update existing track with smoothed position/size
        const det = detections[bestIdx];
        usedDetections.add(bestIdx);

        const alpha = 0.5; // smoothing factor
        const newX = alpha * det.x + (1 - alpha) * track.x;
        const newY = alpha * det.y + (1 - alpha) * track.y;
        const newW = alpha * det.w + (1 - alpha) * track.w;
        const newH = alpha * det.h + (1 - alpha) * track.h;

        updatedTracks.set(id, {
          id,
          x: newX,
          y: newY,
          w: newW,
          h: newH,
          startedAt: track.startedAt,
          lastSeen: now,
          missed: 0,
        });
      } else {
        // No detection matched – keep the track for a few frames
        const missed = (track.missed || 0) + 1;
        if (missed <= this.maxMissedFrames) {
          updatedTracks.set(id, {
            ...track,
            missed,
          });
        }
      }
    }

    // Create new tracks for unused detections
    for (let i = 0; i < detections.length; i++) {
      if (usedDetections.has(i)) continue;
      const det = detections[i];

      const id = this.nextId++;
      updatedTracks.set(id, {
        id,
        x: det.x,
        y: det.y,
        w: det.w,
        h: det.h,
        startedAt: now,
        lastSeen: now,
        missed: 0,
      });
    }

    this.tracks = updatedTracks;

    // Return active tracks (even if temporarily not moving)
    const subjects = [];
    for (const track of this.tracks.values()) {
      subjects.push({
        id: track.id,
        x: track.x,
        y: track.y,
        w: track.w,
        h: track.h,
        startedAt: track.startedAt,
      });
    }

    return subjects;
  }

  /**
   * Snapshot for persistence – current subjects and some timing info.
   */
  getSnapshot() {
    const snapshot = [];
    for (const t of this.tracks.values()) {
      snapshot.push({
        id: t.id,
        x: t.x,
        y: t.y,
        w: t.w,
        h: t.h,
        startedAt: t.startedAt,
        lastSeen: t.lastSeen,
      });
    }
    return snapshot;
  }
}