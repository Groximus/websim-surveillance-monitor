 // Simple motion-based subject tracker (no external models)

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

  _detectMotionRegions(frame) {
    const { data } = frame;
    const len = data.length;
    const gray = new Uint8Array((len / 4) | 0);

    // Convert to grayscale
    for (let i = 0, gi = 0; i < len; i += 4, gi++) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      gray[gi] = (r * 0.299 + g * 0.587 + b * 0.114) | 0;
    }

    // Initialize or slowly update background
    if (!this.background) {
      this.background = gray;
      return []; // skip first frame
    }

    const bg = this.background;
    const w = this.procWidth;
    const h = this.procHeight;
    const bs = this.motionBlockSize;
    const blocksX = Math.floor(w / bs);
    const blocksY = Math.floor(h / bs);

    const blockMotion = new Array(blocksX * blocksY).fill(0);

    // Background update + diff
    for (let by = 0; by < blocksY; by++) {
      for (let bx = 0; bx < blocksX; bx++) {
        let sumDiff = 0;
        let count = 0;

        for (let dy = 0; dy < bs; dy++) {
          const y = by * bs + dy;
          if (y >= h) continue;
          let idx = y * w + bx * bs;
          for (let dx = 0; dx < bs; dx++, idx++) {
            if (idx >= gray.length) break;
            const gVal = gray[idx];
            const bVal = bg[idx];

            const diff = Math.abs(gVal - bVal);
            sumDiff += diff;
            count++;

            // Slow background adaptation
            bg[idx] = (bVal * 0.98 + gVal * 0.02) | 0;
          }
        }

        const avgDiff = sumDiff / (count || 1);
        const bi = by * blocksX + bx;
        blockMotion[bi] = avgDiff > this.diffThreshold ? 1 : 0;
      }
    }

    // Connected blocks into regions
    const visited = new Uint8Array(blockMotion.length);
    const regions = [];

    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    for (let by = 0; by < blocksY; by++) {
      for (let bx = 0; bx < blocksX; bx++) {
        const startIdx = by * blocksX + bx;
        if (!blockMotion[startIdx] || visited[startIdx]) continue;

        let minX = bx,
          minY = by,
          maxX = bx,
          maxY = by;
        let count = 0;
        const stack = [[bx, by]];

        visited[startIdx] = 1;

        while (stack.length) {
          const [cx, cy] = stack.pop();
          const ci = cy * blocksX + cx;
          count++;

          if (cx < minX) minX = cx;
          if (cy < minY) minY = cy;
          if (cx > maxX) maxX = cx;
          if (cy > maxY) maxY = cy;

          for (const [dx, dy] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= blocksX || ny >= blocksY) continue;
            const ni = ny * blocksX + nx;
            if (!blockMotion[ni] || visited[ni]) continue;
            visited[ni] = 1;
            stack.push([nx, ny]);
          }
        }

        if (count >= this.minRegionBlocks) {
          regions.push({ minX, minY, maxX, maxY });
        }
      }
    }

    return regions;
  }

  _regionsToBoxes(regions) {
    const bs = this.motionBlockSize;
    return regions.map((r) => ({
      x: r.minX * bs,
      y: r.minY * bs,
      w: (r.maxX - r.minX + 1) * bs,
      h: (r.maxY - r.minY + 1) * bs,
    }));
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

  _updateTracks(detections, now) {
    this.frameCount++;

    const unmatchedDetections = new Set(detections.map((_, i) => i));
    const unmatchedSubjects = new Set(
      this.subjects
        .map((s, i) => ({ s, i }))
        .filter((p) => p.s.active)
        .map((p) => p.i)
    );

    // Match detections to existing subjects by nearest center
    for (let si = 0; si < this.subjects.length; si++) {
      const subj = this.subjects[si];
      if (!subj.active) continue;

      let bestDi = -1;
      let bestDist = Infinity;

      for (const di of unmatchedDetections) {
        const d = detections[di];
        const dcx = d.x + d.w / 2;
        const dcy = d.y + d.h / 2;
        const dist = this._dist(dcx, dcy, subj.cx, subj.cy);
        if (dist < bestDist) {
          bestDist = dist;
          bestDi = di;
        }
      }

      if (bestDi !== -1 && bestDist <= this.matchDistance) {
        const d = detections[bestDi];
        this._updateSubject(subj, d, now);
        unmatchedDetections.delete(bestDi);
        unmatchedSubjects.delete(si);
      }
    }

    // Create new subjects for unmatched detections
    for (const di of unmatchedDetections) {
      const d = detections[di];
      const subj = this._createSubject(d, now);
      this.subjects.push(subj);
    }

    // Age out unmatched subjects
    for (const si of unmatchedSubjects) {
      const subj = this.subjects[si];
      subj.missedFrames++;
      if (subj.missedFrames > this.maxMissedFrames) {
        subj.active = false;
        subj.endedAt = now;
      }
    }
  }

  _createSubject(box, now) {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    return {
      id: this.nextId++,
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      cx,
      cy,
      firstSeen: now,
      lastSeen: now,
      missedFrames: 0,
      active: true,
      startedAt: now,
      endedAt: null,
      history: [{ t: now, x: cx, y: cy }],
    };
  }

  _updateSubject(subj, box, now) {
    subj.x = box.x;
    subj.y = box.y;
    subj.w = box.w;
    subj.h = box.h;
    subj.cx = box.x + box.w / 2;
    subj.cy = box.y + box.h / 2;
    subj.lastSeen = now;
    subj.missedFrames = 0;
    subj.history.push({ t: now, x: subj.cx, y: subj.cy });
    if (subj.history.length > 100) subj.history.shift();
  }

  _dist(x1, y1, x2, y2) {
    const dx = x1 - x2;
    const dy = y1 - y2;
    return Math.hypot(dx, dy);
  }

  getSnapshot() {
    // Return a serializable snapshot of tracked subjects
    return this.subjects.map((s) => ({
      id: s.id,
      active: s.active,
      firstSeen: s.firstSeen,
      lastSeen: s.lastSeen,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      history: s.history.slice(),
    }));
  }
}

window.MotionTracker = MotionTracker;

/**
 * @typedef {Object} TrackedSubject
 * @property {number} id
 * @property {number} x
 * @property {number} y
 * @property {number} w
 * @property {number} h
 * @property {number} cx
 * @property {number} cy
 * @property {number} firstSeen
 * @property {number} lastSeen
 * @property {number} missedFrames
 * @property {boolean} active
 * @property {number} startedAt
 * @property {number|null} endedAt
 * @property {{t:number,x:number,y:number}[]} history
 */