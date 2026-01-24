/// Simple motion-based subject tracker (no external models)

class MotionTracker {
  constructor(width, height) {
    this.width = width;
    this.height = height;

    // Processing resolution (lower for speed - smaller = faster)
    this.procWidth = 120;
    this.procHeight = Math.round((height / width) * this.procWidth);

    this.offscreen = document.createElement("canvas");
    this.offscreen.width = this.procWidth;
    this.offscreen.height = this.procHeight;
    this.ctx = this.offscreen.getContext("2d", { willReadFrequently: true });

    // Keep the last low-res frame for appearance descriptors
    this.lastFrame = null;

    this.background = null;
    this.frameCount = 0;

    /** @type {TrackedSubject[]} */
    this.subjects = [];
    this.nextId = 1;
    this.noDetectionFrames = 0;

    // Pending detections buffer (to avoid instant subject creation on tiny parts)
    this.pendingDetections = [];
    this.pendingFramesForNewSubject = 6; // frames to accumulate before creating a subject
    this.minPendingAreaRatioForNewSubject = 0.04; // min area ratio of accumulated box

    // Parameters
    this.diffThreshold = 30; // pixel difference threshold 0-255
    // Coarser motion grid for faster region detection (bigger blocks = fewer to process)
    this.motionBlockSize = 8;
    this.minRegionBlocks = 5; // adjusted for larger blocks so real subjects are still detected
    this.matchDistance = 70;

    // Missed-frame handling:
    // - Interior subjects can be kept much longer (for still people)
    // - Edge-near subjects are dropped sooner (people exiting frame)
    this.maxMissedFramesEdge = 45;       // ~1.5s at 30fps
    this.maxMissedFramesInterior = 900;  // ~30s at 30fps
    this.edgeMarginRatio = 0.12;         // 12% of width/height from edges
    this.maxDetectionsPerRegion = 1;

    // Extra filters
    this.minBoxAreaRatio = 0.01; // min box area relative to frame (1%)
    this.maxBoxAreaRatio = 0.9;  // discard only near-full-frame blobs

    // Appearance / likeness parameters
    this.appearanceSampleSize = 6;      // grid size (6x6)
    this.appearanceBlend = 0.65;        // how much new appearance overwrites old
  }

  /**
   * Process a frame from a video element and return tracked subjects
   * with bounding boxes in full-resolution coordinates.
   */
  processFrame(video) {
    if (video.readyState < 2) return [];

    this.ctx.drawImage(video, 0, 0, this.procWidth, this.procHeight);
    const frame = this.ctx.getImageData(0, 0, this.procWidth, this.procHeight);
    this.lastFrame = frame;

    const motionMask = this._computeMotionMask(frame);
    const motionRegions = this._detectMotionRegions(motionMask);
    const boxes = this._regionsToBoxes(motionRegions);
    const mergedBoxes = this._mergeOverlappingBoxes(boxes);

    // Compute appearance descriptors for each merged box at processing resolution
    const descriptors = mergedBoxes.map((b) =>
      this._computeAppearanceDescriptor(b, frame)
    );

    const scaledBoxes = mergedBoxes.map((b) => this._scaleBox(b));

    const now = performance.now();
    this._updateTracks(scaledBoxes, now, descriptors, frame);

    return this.subjects.filter((s) => s.active);
  }

  /**
   * Compute a simple appearance descriptor (likeness) for a box in
   * processing-resolution coordinates using a small grayscale grid.
   */
  _computeAppearanceDescriptor(box, frame) {
    if (!frame) return null;
    const { data, width, height } = frame;
    const { x, y, w, h } = box;

    if (w < 4 || h < 4) return null;

    const grid = this.appearanceSampleSize;
    const desc = new Float32Array(grid * grid);

    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++) {
        const px = Math.min(
          width - 1,
          Math.max(0, Math.round(x + ((gx + 0.5) / grid) * w))
        );
        const py = Math.min(
          height - 1,
          Math.max(0, Math.round(y + ((gy + 0.5) / grid) * h))
        );
        const idx = (py * width + px) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const gray = 0.299 * r + 0.587 * g + 0.114 * b;
        desc[gy * grid + gx] = gray / 255; // normalize to [0,1]
      }
    }

    // L2 normalize descriptor
    let norm = 0;
    for (let i = 0; i < desc.length; i++) norm += desc[i] * desc[i];
    norm = Math.sqrt(norm);
    if (norm < 1e-6) return null;
    for (let i = 0; i < desc.length; i++) desc[i] /= norm;

    return desc;
  }

  _computeMotionMask(frame) {
    const { data, width, height } = frame;

    if (!this.background) {
      // Initialize background model
      this.background = new Uint8ClampedArray(data.length);
      this.background.set(data);
      return new Uint8ClampedArray(width * height); // all zeros
    }

    const mask = new Uint8ClampedArray(width * height);

    // Simple running average background update
    const alpha = 0.02;
    for (let i = 0, j = 0; i < data.length; i += 4, j++) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      const br = this.background[i];
      const bg = this.background[i + 1];
      const bb = this.background[i + 2];

      const dr = r - br;
      const dg = g - bg;
      const db = b - bb;

      const diff = Math.abs(dr) * 0.3 + Math.abs(dg) * 0.59 + Math.abs(db) * 0.11;

      if (diff > this.diffThreshold) {
        mask[j] = 1;
      } else {
        mask[j] = 0;
      }

      // Update background towards current frame
      this.background[i] = br + alpha * (r - br);
      this.background[i + 1] = bg + alpha * (g - bg);
      this.background[i + 2] = bb + alpha * (b - bb);
    }

    return mask;
  }

  _detectMotionRegions(mask) {
    const w = this.procWidth;
    const h = this.procHeight;
    const bs = this.motionBlockSize;
    const bw = Math.floor(w / bs);
    const bh = Math.floor(h / bs);

    const blockActive = new Uint8Array(bw * bh);

    // Aggregate motion into blocks
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        let count = 0;
        for (let y = 0; y < bs; y++) {
          for (let x = 0; x < bs; x++) {
            const ix = bx * bs + x;
            const iy = by * bs + y;
            const idx = iy * w + ix;
            if (mask[idx]) count++;
          }
        }
        const idxBlock = by * bw + bx;
        // Require significant motion inside block
        blockActive[idxBlock] = count > (bs * bs * 0.4) ? 1 : 0;
      }
    }

    // Connected components (4-neighbour) on block grid
    const visited = new Uint8Array(bw * bh);
    const regions = [];

    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        const idx = by * bw + bx;
        if (!blockActive[idx] || visited[idx]) continue;

        const queue = [[bx, by]];
        visited[idx] = 1;

        let minX = bx;
        let maxX = bx;
        let minY = by;
        let maxY = by;
        let blocks = 0;

        while (queue.length) {
          const [cx, cy] = queue.shift();
          blocks++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          for (const [dx, dy] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
            const nidx = ny * bw + nx;
            if (!blockActive[nidx] || visited[nidx]) continue;
            visited[nidx] = 1;
            queue.push([nx, ny]);
          }
        }

        if (blocks >= this.minRegionBlocks) {
          regions.push({
            minX,
            minY,
            maxX,
            maxY,
            blocks,
          });
        }
      }
    }

    return regions;
  }

  _regionsToBoxes(regions) {
    const bs = this.motionBlockSize;
    const boxes = [];

    const frameArea = this.procWidth * this.procHeight;
    const minArea = frameArea * this.minBoxAreaRatio;
    const maxArea = frameArea * this.maxBoxAreaRatio;

    for (const r of regions) {
      let x = r.minX * bs;
      let y = r.minY * bs;
      let w = (r.maxX - r.minX + 1) * bs;
      let h = (r.maxY - r.minY + 1) * bs;

      const area = w * h;
      if (area < minArea || area > maxArea) continue;

      const aspect = w / h;
      // First, discard clearly non-human shapes
      if (aspect < 0.25 || aspect > 3.5) continue;

      // Apply a stronger filter that keeps only "person-like" regions
      let candidate = { x, y, w, h };
      if (!this._isPersonLike(candidate)) continue;

      // Expand the box around its center so we capture the whole silhouette,
      // not just the most active (moving) part.
      const frameW = this.procWidth;
      const frameH = this.procHeight;

      const cx = candidate.x + candidate.w / 2;
      const cy = candidate.y + candidate.h / 2;

      // Inflate factors: much taller and wider to approximate the whole visible person
      const inflateH = 2.4;
      const inflateW = 1.6;

      let newH = candidate.h * inflateH;
      let newW = candidate.w * inflateW;

      // Clamp maximum size so we don't span the whole frame
      const maxH = frameH * 0.98;
      const maxW = frameW * 0.9;
      if (newH > maxH) newH = maxH;
      if (newW > maxW) newW = maxW;

      let newX = cx - newW / 2;
      let newY = cy - newH / 2;

      // Clamp to frame bounds
      if (newX < 0) newX = 0;
      if (newY < 0) newY = 0;
      if (newX + newW > frameW) newX = frameW - newW;
      if (newY + newH > frameH) newY = frameH - newH;

      candidate = {
        x: newX,
        y: newY,
        w: newW,
        h: newH,
      };

      boxes.push(candidate);
    }

    return boxes;
  }

  /**
   * Heuristic to keep only regions that look like a person silhouette.
   * This is NOT a real model – just geometric rules:
   * - Tall-ish (height >> width)
   * - Large enough on screen
   * - Not spanning almost the whole frame
   * - Centered within a plausible vertical band
   */
  _isPersonLike(box) {
    const { x, y, w, h } = box;

    const frameW = this.procWidth;
    const frameH = this.procHeight;

    const aspect = w / h; // width / height

    // Person is usually taller than wide, but not an ultra-thin line
    if (aspect < 0.25 || aspect > 0.9) return false;

    // Size relative to frame
    const hRatio = h / frameH;
    const wRatio = w / frameW;

    // Require a minimum vertical coverage so tiny flickers/objects are dropped
    if (hRatio < 0.25 || hRatio > 0.95) return false;

    // Too narrow or spanning almost full width is unlikely to be a single person
    if (wRatio < 0.05 || wRatio > 0.6) return false;

    // Vertical position: center of the box should be within a plausible band
    const cy = y + h / 2;
    const cyNorm = cy / frameH;
    if (cyNorm < 0.10 || cyNorm > 0.98) return false;

    return true;
  }

  _mergeOverlappingBoxes(boxes) {
    if (boxes.length <= 1) return boxes;

    // Non-maximum suppression style merge based on IoU
    const sorted = boxes
      .map((b) => ({ ...b, area: b.w * b.h }))
      .sort((a, b) => b.area - a.area);

    const result = [];
    const used = new Array(sorted.length).fill(false);

    for (let i = 0; i < sorted.length; i++) {
      if (used[i]) continue;
      let base = { ...sorted[i] };
      used[i] = true;

      for (let j = i + 1; j < sorted.length; j++) {
        if (used[j]) continue;
        const iou = this._iou(base, sorted[j]);
        const dist = this._boxDistance(base, sorted[j]);
        const mergeDistance = Math.max(base.w, base.h) * 1.5;

        // Merge if overlapping OR nearby (more aggressive merge)
        if (iou > 0.2 || dist < mergeDistance) {
          const nx = Math.min(base.x, sorted[j].x);
          const ny = Math.min(base.y, sorted[j].y);
          const nx2 = Math.max(base.x + base.w, sorted[j].x + sorted[j].w);
          const ny2 = Math.max(base.y + base.h, sorted[j].y + sorted[j].h);
          base = { x: nx, y: ny, w: nx2 - nx, h: ny2 - ny };
          used[j] = true;
        }
      }

      result.push({ x: base.x, y: base.y, w: base.w, h: base.h });
    }

    // Extra consolidation pass: if one large box dominates, treat all motion as a single person
    if (result.length > 1) {
      const frameArea = this.procWidth * this.procHeight;
      let largestIdx = 0;
      let largestArea = result[0].w * result[0].h;
      for (let i = 1; i < result.length; i++) {
        const a = result[i].w * result[i].h;
        if (a > largestArea) {
          largestArea = a;
          largestIdx = i;
        }
      }

      const dominantRatio = largestArea / frameArea;

      // If a single region takes a good chunk of the frame, aggressively merge everything into it
      if (dominantRatio > 0.1) {
        let merged = { ...result[largestIdx] };
        for (let i = 0; i < result.length; i++) {
          if (i === largestIdx) continue;
          const b = result[i];
          const nx = Math.min(merged.x, b.x);
          const ny = Math.min(merged.y, b.y);
          const nx2 = Math.max(merged.x + merged.w, b.x + b.w);
          const ny2 = Math.max(merged.y + merged.h, b.y + b.h);
          merged = { x: nx, y: ny, w: nx2 - nx, h: ny2 - ny };
        }
        return [merged];
      }
    }

    return result;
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

  _updateTracks(boxes, now, descriptors, frame) {
    // Predict existing tracks with simple constant-velocity model
    for (const s of this.subjects) {
      if (!s.active) continue;
      const dt = (now - s.lastSeen) / 1000;
      s.predX = s.x + (s.vx || 0) * dt;
      s.predY = s.y + (s.vy || 0) * dt;
      s.predW = s.w;
      s.predH = s.h;
    }

    // Assign detections to tracks
    const assignments = new Array(boxes.length).fill(null);
    const usedTracks = new Set();

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      let bestTrack = null;
      let bestScore = Infinity;
      const appearance = descriptors ? descriptors[i] : null;

      for (const s of this.subjects) {
        if (!s.active || usedTracks.has(s.id)) continue;

        const score = this._boxDistance(box, {
          x: s.predX ?? s.x,
          y: s.predY ?? s.y,
          w: s.predW ?? s.w,
          h: s.predH ?? s.h,
        });

        // We do not use appearance here; this is just a coarse gating
        if (score < bestScore && score < this.matchDistance) {
          bestScore = score;
          bestTrack = s;
        }
      }

      if (bestTrack) {
        assignments[i] = bestTrack;
        usedTracks.add(bestTrack.id);
      }
    }

    // Update matched tracks
    for (let i = 0; i < boxes.length; i++) {
      const track = assignments[i];
      const box = boxes[i];

      if (!track) continue;
      const appearance = descriptors ? descriptors[i] : null;

      const prevCenterX = track.centerX ?? (track.x + track.w / 2);
      const prevCenterY = track.centerY ?? (track.y + track.h / 2);
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;

      // Update smoothed subject center (where the person really is)
      const centerAlpha = 0.7;
      track.centerX = centerAlpha * cx + (1 - centerAlpha) * prevCenterX;
      track.centerY = centerAlpha * cy + (1 - centerAlpha) * prevCenterY;

      const dt = (now - track.lastSeen) / 1000 || 1 / 30;
      track.vx = (track.centerX - prevCenterX) / dt;
      track.vy = (track.centerY - prevCenterY) / dt;

      // Temporal smoothing for box size
      const alpha = 0.6;
      track.w = alpha * box.w + (1 - alpha) * track.w;
      track.h = alpha * box.h + (1 - alpha) * track.h;

      // Position will be derived from the smoothed center later

      // Per-frame expansion around the current center so the box covers
      // as much of the visible subject as possible, not just the moving patch.
      {
        const frameW = this.width;
        const frameH = this.height;
        const centerX = track.centerX ?? (track.x + track.w / 2);
        const centerY = track.centerY ?? (track.y + track.h / 2);

        const expandW = 1.2;
        const expandH = 1.4;

        let newW = track.w * expandW;
        let newH = track.h * expandH;

        const maxW = frameW * 0.98;
        const maxH = frameH * 0.98;

        if (newW > maxW) newW = maxW;
        if (newH > maxH) newH = maxH;

        let newX = centerX - newW / 2;
        let newY = centerY - newH / 2;

        if (newX < 0) newX = 0;
        if (newY < 0) newY = 0;
        if (newX + newW > frameW) newX = frameW - newW;
        if (newY + newH > frameH) newY = frameH - newH;

        track.x = newX;
        track.y = newY;
        track.w = newW;
        track.h = newH;
      }

      // Prevent the box from collapsing to a tiny moving patch:
      // keep it consistent with the largest "human-like" box we've seen.
      this._enforceHumanMemoryBox(track);

      // Finally, re-center the box on the smoothed subject center
      if (track.centerX != null && track.centerY != null) {
        track.x = track.centerX - track.w / 2;
        track.y = track.centerY - track.h / 2;

        // Clamp to frame bounds
        if (track.x < 0) track.x = 0;
        if (track.y < 0) track.y = 0;
        if (track.x + track.w > this.width) track.x = this.width - track.w;
        if (track.y + track.h > this.height) track.y = this.height - track.h;
      }

      // Update appearance / likeness descriptor for the matched subject
      if (appearance) {
        if (!track.appearanceDescriptor) {
          track.appearanceDescriptor = appearance.slice();
        } else {
          const blend = this.appearanceBlend;
          const desc = track.appearanceDescriptor;
          for (let k = 0; k < desc.length && k < appearance.length; k++) {
            desc[k] = blend * appearance[k] + (1 - blend) * desc[k];
          }
          // Re-normalize
          let norm = 0;
          for (let k = 0; k < desc.length; k++) norm += desc[k] * desc[k];
          norm = Math.sqrt(norm);
          if (norm > 1e-6) {
            for (let k = 0; k < desc.length; k++) desc[k] /= norm;
          }
        }
      }

      track.lastSeen = now;
      track.missedFrames = 0;
    }

    // Create new tracks for unassigned detections
    // Be extremely conservative about making new subjects: always try to
    // map detections back onto existing subjects (life-or-death bias).
    const activeSubjects = this.subjects.filter((s) => s.active);

    for (let i = 0; i < boxes.length; i++) {
      if (assignments[i]) continue;
      const box = boxes[i];
      const appearance = descriptors ? descriptors[i] : null;

      // Find most similar existing subject (even if inactive or already matched)
      let mostSimilar = null;
      let bestSimilarity = 0;
      let closestSubject = null;
      let closestDist = Infinity;

      for (const s of this.subjects) {
        // Only consider subjects seen recently to avoid reusing very old IDs
        if (now - s.lastSeen > 2000) continue;

        // Compare to last known box for that subject
        const subjBox = {
          x: s.x,
          y: s.y,
          w: s.w,
          h: s.h,
        };

        const similarity = this._computeSimilarity(box, subjBox, appearance, s);
        if (similarity > bestSimilarity) {
          bestSimilarity = similarity;
          mostSimilar = s;
        }

        const dist = this._boxDistance(box, subjBox);
        if (dist < closestDist) {
          closestDist = dist;
          closestSubject = s;
        }
      }

      // Use a stricter similarity threshold so different people are less likely
      // to be merged into the same subject. Appearance must also be close.
      const similarityThreshold = 0.9;

      // 1) If very similar to an existing subject, merge into it instead of creating new
      if (mostSimilar && bestSimilarity > similarityThreshold) {
        const alpha = 0.7;
        mostSimilar.x = alpha * box.x + (1 - alpha) * mostSimilar.x;
        mostSimilar.y = alpha * box.y + (1 - alpha) * mostSimilar.y;
        mostSimilar.w = alpha * box.w + (1 - alpha) * mostSimilar.w;
        mostSimilar.h = alpha * box.h + (1 - alpha) * mostSimilar.h;

        this._enforceHumanMemoryBox(mostSimilar);

        // Update appearance when we aggressively reuse a subject
        if (appearance) {
          if (!mostSimilar.appearanceDescriptor) {
            mostSimilar.appearanceDescriptor = appearance.slice();
          } else {
            const blend = this.appearanceBlend;
            const desc = mostSimilar.appearanceDescriptor;
            for (let k = 0; k < desc.length && k < appearance.length; k++) {
              desc[k] = blend * appearance[k] + (1 - blend) * desc[k];
            }
            let norm = 0;
            for (let k = 0; k < desc.length; k++) norm += desc[k] * desc[k];
            norm = Math.sqrt(norm);
            if (norm > 1e-6) {
              for (let k = 0; k < desc.length; k++) desc[k] /= norm;
            }
          }
        }

        mostSimilar.lastSeen = now;
        mostSimilar.missedFrames = 0;
        mostSimilar.active = true;
        continue;
      }

      // 2) Previously, in "single person mode" we force-assigned all detections
      // to the one active subject; this is disabled to avoid merging different
      // people into the same ID.

      // 3) If this detection is spatially close to any known subject, treat it as that subject,
      // but require strong similarity so different people are not merged.
      const proximityLimit = this.matchDistance * 0.6;
      if (closestSubject && closestDist < proximityLimit && bestSimilarity > 0.7) {
        const s = closestSubject;
        const alpha = 0.65;
        s.x = alpha * box.x + (1 - alpha) * s.x;
        s.y = alpha * box.y + (1 - alpha) * s.y;
        s.w = alpha * box.w + (1 - alpha) * s.w;
        s.h = alpha * box.h + (1 - alpha) * s.h;

        this._enforceHumanMemoryBox(s);

        if (appearance) {
          if (!s.appearanceDescriptor) {
            s.appearanceDescriptor = appearance.slice();
          } else {
            const blend = this.appearanceBlend;
            const desc = s.appearanceDescriptor;
            for (let k = 0; k < desc.length && k < appearance.length; k++) {
              desc[k] = blend * appearance[k] + (1 - blend) * desc[k];
            }
            let norm = 0;
            for (let k = 0; k < desc.length; k++) norm += desc[k] * desc[k];
            norm = Math.sqrt(norm);
            if (norm > 1e-6) {
              for (let k = 0; k < desc.length; k++) desc[k] /= norm;
            }
          }
        }

        s.lastSeen = now;
        s.missedFrames = 0;
        s.active = true;
        continue;
      }

      // 4) Only now, if it's not similar and not close to any existing subject,
      // do NOT immediately create a new subject – instead accumulate this detection
      // into a pending region so we can grow a full-body box over multiple frames.
      this._accumulatePendingDetection(box, now);
    }

    // Promote any sufficiently strong pending detections to full subjects
    this._promotePendingDetections(now, frame);

    // Mark missed tracks
    // Track how many frames in a row have zero detections
    if (boxes.length === 0) {
      this.noDetectionFrames++;
    } else {
      this.noDetectionFrames = 0;
    }

    for (const s of this.subjects) {
      if (!s.active) continue;
      if (s.lastSeen !== now) {
        s.missedFrames = (s.missedFrames || 0) + 1;

        // Decide whether this subject is near the edge or in the interior
        const cx = s.x + s.w / 2;
        const cy = s.y + s.h / 2;
        const marginX = this.width * this.edgeMarginRatio;
        const marginY = this.height * this.edgeMarginRatio;

        const nearLeft = cx < marginX;
        const nearRight = cx > this.width - marginX;
        const nearTop = cy < marginY;
        const nearBottom = cy > this.height - marginY;
        const isNearEdge = nearLeft || nearRight || nearTop || nearBottom;

        const limit = isNearEdge
          ? this.maxMissedFramesEdge
          : this.maxMissedFramesInterior;

        if (s.missedFrames > limit) {
          s.active = false;
        }
      }
    }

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

  _suppressDuplicateTracks() {
    const active = this.subjects.filter((s) => s.active);
    if (active.length <= 1) return;

    // Keep the oldest track when multiple boxes overlap strongly
    active.sort((a, b) => a.startedAt - b.startedAt);

    const toDisable = new Set();

    for (let i = 0; i < active.length; i++) {
      const a = active[i];
      if (toDisable.has(a.id)) continue;

      for (let j = i + 1; j < active.length; j++) {
        const b = active[j];
        if (toDisable.has(b.id)) continue;

        const iou = this._iou(a, b);
        const dist = this._boxDistance(a, b);
        const proximityThresh = Math.max(a.w, a.h) * 1.1;

        const ax1 = a.x;
        const ay1 = a.y;
        const ax2 = a.x + a.w;
        const ay2 = a.y + a.h;
        const bx1 = b.x;
        const by1 = b.y;
        const bx2 = b.x + b.w;
        const by2 = b.y + b.h;
        const bcx = b.x + b.w / 2;
        const bcy = b.y + b.h / 2;
        const centerInside =
          bcx >= ax1 && bcx <= ax2 && bcy >= ay1 && bcy <= ay2;

        const areaA = a.w * a.h;
        const areaB = b.w * b.h;
        const areaRatio = Math.min(areaA, areaB) / Math.max(areaA, areaB);

        // Mark as duplicate if boxes are clearly on the same physical person:
        // - decent overlap OR one center inside the other
        // - reasonably similar size
        // - centers close in space
        const samePerson =
          ((iou > 0.35 || centerInside) &&
            areaRatio > 0.35 &&
            dist < proximityThresh);

        if (samePerson) {
          // b is newer (started later), mark as duplicate of a
          toDisable.add(b.id);
        }
      }
    }

    for (const s of this.subjects) {
      if (toDisable.has(s.id)) {
        s.active = false;
      }
    }
  }

  _boxDistance(a, b) {
    const acx = a.x + a.w / 2;
    const acy = a.y + a.h / 2;
    const bcx = b.x + b.w / 2;
    const bcy = b.y + b.h / 2;
    const dx = acx - bcx;
    const dy = acy - bcy;
    return Math.sqrt(dx * dx + dy * dy);
  }

  _computeSimilarity(box, subject, appearanceBox, subjectWithAppearance) {
    // Combine spatial proximity and shape similarity
    const dist = this._boxDistance(box, subject);
    const maxDist = Math.max(this.width, this.height) * 0.5;
    const distScore = Math.max(0, 1 - dist / maxDist);

    // Size similarity (aspect ratio and area)
    const aspectA = box.w / box.h;
    const aspectB = subject.w / subject.h;
    const aspectSim = 1 - Math.min(1, Math.abs(aspectA - aspectB));

    const areaA = box.w * box.h;
    const areaB = subject.w * subject.h;
    const areaSim = Math.min(areaA, areaB) / Math.max(areaA, areaB);

    // IoU also helps
    const iou = this._iou(box, subject);

    // Appearance similarity (cosine) if we have descriptors
    let appearanceSim = 0;
    const subjDesc = subjectWithAppearance && subjectWithAppearance.appearanceDescriptor;
    if (appearanceBox && subjDesc && appearanceBox.length === subjDesc.length) {
      let dot = 0;
      for (let i = 0; i < subjDesc.length; i++) {
        dot += appearanceBox[i] * subjDesc[i];
      }
      // clamp to [0,1]
      appearanceSim = Math.max(0, Math.min(1, dot));
    }

    // Weighted combination – appearance heavily weighted when available
    const geomPart = distScore * 0.35 + aspectSim * 0.15 + areaSim * 0.15 + iou * 0.15;
    const appearanceWeight = appearanceBox && subjDesc ? 0.4 : 0;
    const geomWeight = 1 - appearanceWeight;

    return geomPart * geomWeight + appearanceSim * appearanceWeight;
  }

  _iou(a, b) {
    const ax1 = a.x;
    const ay1 = a.y;
    const ax2 = a.x + a.w;
    const ay2 = a.y + a.h;

    const bx1 = b.x;
    const by1 = b.y;
    const bx2 = b.x + b.w;
    const by2 = b.y + b.h;

    const ix1 = Math.max(ax1, bx1);
    const iy1 = Math.max(ay1, by1);
    const ix2 = Math.min(ax2, bx2);
    const iy2 = Math.min(ay2, by2);

    const iw = Math.max(0, ix2 - ix1);
    const ih = Math.max(0, iy2 - iy1);
    const inter = iw * ih;
    if (inter <= 0) return 0;

    const union = a.w * a.h + b.w * b.h - inter;
    return union <= 0 ? 0 : inter / union;
  }

  _accumulatePendingDetection(box, now) {
    // Merge this box into an existing pending region if it's close,
    // otherwise start a new pending region.
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;

    const mergeDistance = Math.max(box.w, box.h) * 1.5;
    let best = null;
    let bestDist = Infinity;

    for (const p of this.pendingDetections) {
      const pcx = p.x + p.w / 2;
      const pcy = p.y + p.h / 2;
      const dx = cx - pcx;
      const dy = cy - pcy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < bestDist && d < mergeDistance) {
        bestDist = d;
        best = p;
      }
    }

    if (best) {
      // Expand pending region to cover both boxes
      const nx = Math.min(best.x, box.x);
      const ny = Math.min(best.y, box.y);
      const nx2 = Math.max(best.x + best.w, box.x + box.w);
      const ny2 = Math.max(best.y + best.h, box.y + box.h);
      best.x = nx;
      best.y = ny;
      best.w = nx2 - nx;
      best.h = ny2 - ny;
      best.lastSeen = now;
      best.frames += 1;
    } else {
      this.pendingDetections.push({
        x: box.x,
        y: box.y,
        w: box.w,
        h: box.h,
        firstSeen: now,
        lastSeen: now,
        frames: 1,
      });
    }
  }

  _promotePendingDetections(now, frame) {
    if (!this.pendingDetections.length) return;

    const frameArea = this.width * this.height;
    const newPending = [];

    for (const p of this.pendingDetections) {
      const ageFrames = p.frames;
      const area = p.w * p.h;
      const areaRatio = area / frameArea;

      // If not yet strong enough, keep it pending (unless it's stale)
      const ageMs = now - p.lastSeen;
      const stale = ageMs > 2000; // drop pending if no support for 2s

      if (
        ageFrames < this.pendingFramesForNewSubject ||
        areaRatio < this.minPendingAreaRatioForNewSubject
      ) {
        if (!stale) newPending.push(p);
        continue;
      }

      // We have a sufficiently stable and large region: create a subject
      // but inflate the box to better cover the whole visible silhouette.
      const cx = p.x + p.w / 2;
      const cy = p.y + p.h / 2;

      const inflateW = 1.3;
      const inflateH = 1.6;

      let newW = p.w * inflateW;
      let newH = p.h * inflateH;

      const maxW = this.width * 0.95;
      const maxH = this.height * 0.98;

      if (newW > maxW) newW = maxW;
      if (newH > maxH) newH = maxH;

      let newX = cx - newW / 2;
      let newY = cy - newH / 2;

      if (newX < 0) newX = 0;
      if (newY < 0) newY = 0;
      if (newX + newW > this.width) newX = this.width - newW;
      if (newY + newH > this.height) newY = this.height - newH;

      // Before creating a brand new subject, check if this region
      // clearly belongs to an existing one (same physical person).
      const candidateBox = { x: newX, y: newY, w: newW, h: newH };
      let reusedExisting = false;

      for (const s of this.subjects) {
        if (!s.active) continue;

        const iou = this._iou(candidateBox, s);
        const dist = this._boxDistance(candidateBox, s);
        const proximityThresh = Math.max(s.w, s.h) * 1.2;

        const cxS = s.x + s.w / 2;
        const cyS = s.y + s.h / 2;
        const centerInside =
          cxS >= candidateBox.x &&
          cxS <= candidateBox.x + candidateBox.w &&
          cyS >= candidateBox.y &&
          cyS <= candidateBox.y + candidateBox.h;

        const areaA = candidateBox.w * candidateBox.h;
        const areaB = s.w * s.h;
        const areaRatio = Math.min(areaA, areaB) / Math.max(areaA, areaB);

        const samePerson =
          ((iou > 0.3 || centerInside) &&
            areaRatio > 0.35 &&
            dist < proximityThresh);

        if (samePerson) {
          // Merge this pending region into the existing subject instead
          const alpha = 0.7;
          s.x = alpha * candidateBox.x + (1 - alpha) * s.x;
          s.y = alpha * candidateBox.y + (1 - alpha) * s.y;
          s.w = alpha * candidateBox.w + (1 - alpha) * s.w;
          s.h = alpha * candidateBox.h + (1 - alpha) * s.h;

          this._enforceHumanMemoryBox(s);

          s.lastSeen = now;
          s.missedFrames = 0;
          s.active = true;
          reusedExisting = true;
          break;
        }
      }

      if (reusedExisting) {
        continue;
      }

      // Compute an initial appearance descriptor for the new subject if we still have the frame
      let appearanceDescriptor = null;
      if (frame) {
        const scaleX = this.procWidth / this.width;
        const scaleY = this.procHeight / this.height;
        const procBox = {
          x: newX * scaleX,
          y: newY * scaleY,
          w: newW * scaleX,
          h: newH * scaleY,
        };
        appearanceDescriptor = this._computeAppearanceDescriptor(procBox, frame);
      }

      const subject = {
        id: this.nextId++,
        x: newX,
        y: newY,
        w: newW,
        h: newH,
        vx: 0,
        vy: 0,
        active: true,
        startedAt: now,
        lastSeen: now,
        missedFrames: 0,
        // Remember the largest "human" box we have seen for this subject
        maxW: newW,
        maxH: newH,
        // Track the perceived center of the person for stable centering
        centerX: newX + newW / 2,
        centerY: newY + newH / 2,
        // Likeness descriptor
        appearanceDescriptor,
      };

      this.subjects.push(subject);
    }

    this.pendingDetections = newPending;
  }

  /**
   * Keep each subject's box consistent with a remembered "human" silhouette:
   * - Track the largest width/height we've seen
   * - Do not let the box shrink below a fraction of that size
   *   (prevents collapsing to a tiny moving patch when the person becomes still).
   */
  _enforceHumanMemoryBox(track) {
    if (track.maxW == null || track.maxH == null) {
      track.maxW = track.w;
      track.maxH = track.h;
    }

    // Update max seen human-like size
    if (track.w > track.maxW) track.maxW = track.w;
    if (track.h > track.maxH) track.maxH = track.h;

    const minFactor = 0.7; // allow some shrink, but not too much
    const minW = track.maxW * minFactor;
    const minH = track.maxH * minFactor;

    const cx = track.x + track.w / 2;
    const cy = track.y + track.h / 2;

    if (track.w < minW) {
      track.w = minW;
      track.x = cx - track.w / 2;
    }

    if (track.h < minH) {
      track.h = minH;
      track.y = cy - track.h / 2;
    }

    // Clamp to frame bounds
    if (track.x < 0) track.x = 0;
    if (track.y < 0) track.y = 0;
    if (track.x + track.w > this.width) track.x = this.width - track.w;
    if (track.y + track.h > this.height) track.y = this.height - track.h;
  }

  /**
   * Return a snapshot of known subjects (for saving in localStorage)
   */
  getSnapshot() {
    return this.subjects.map((s) => ({
      id: s.id,
      x: s.x,
      y: s.y,
      w: s.w,
      h: s.h,
      active: s.active,
      startedAt: s.startedAt,
      lastSeen: s.lastSeen,
    }));
  }
}