const video = document.getElementById("video");
const overlay = document.getElementById("overlay");
const activeList = document.getElementById("active-list");
const logEl = document.getElementById("log");

const galleryBtn = document.getElementById("gallery-btn");
const galleryModal = document.getElementById("gallery-modal");
const galleryGrid = document.getElementById("gallery-grid");
const galleryClose = document.getElementById("gallery-close");

const ctx = overlay.getContext("2d");

let tracker = null;
let lastSnapshotSave = 0;

// In-memory snapshot store for the gallery
const snapshots = [];
// Track which subjects already have their "first-detected" snapshot scheduled
const snapshotScheduledForId = new Set();

function setupCamera() {
  const constraints = {
    video: {
      facingMode: "user",
    },
    audio: false,
  };

  navigator.mediaDevices
    .getUserMedia(constraints)
    .then((stream) => {
      video.srcObject = stream;
      video.onloadedmetadata = () => {
        resizeCanvas();
        tracker = new MotionTracker(overlay.width, overlay.height);
        startLoop();
      };
    })
    .catch((err) => {
      console.error("Camera access error:", err);
    });
}

function resizeCanvas() {
  const rect = video.getBoundingClientRect();
  overlay.width = rect.width;
  overlay.height = rect.height;
}

function openGallery() {
  if (!galleryModal) return;
  galleryModal.classList.remove("hidden");
}

function closeGallery() {
  if (!galleryModal) return;
  galleryModal.classList.add("hidden");
}

function updateGalleryUI() {
  if (!galleryGrid) return;
  galleryGrid.innerHTML = "";

  const items = snapshots.slice().sort((a, b) => a.timestamp - b.timestamp);

  items.forEach((snap) => {
    const item = document.createElement("div");
    item.className = "gallery-item";

    const img = document.createElement("img");
    img.src = snap.dataUrl;
    img.alt = `Subject ${snap.id}`;

    const meta = document.createElement("div");
    meta.className = "gallery-meta";

    const idSpan = document.createElement("span");
    idSpan.textContent = `ID ${snap.id.toString().padStart(3, "0")}`;

    const d = new Date(snap.timestamp);
    const tStr = `${d.getHours().toString().padStart(2, "0")}:${d
      .getMinutes()
      .toString()
      .padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;

    const timeSpan = document.createElement("span");
    timeSpan.textContent = tStr;

    meta.appendChild(idSpan);
    meta.appendChild(timeSpan);

    item.appendChild(img);
    item.appendChild(meta);

    galleryGrid.appendChild(item);
  });
}

function scheduleSubjectSnapshot(id) {
  if (snapshotScheduledForId.has(id)) return;
  snapshotScheduledForId.add(id);

  setTimeout(() => {
    // Capture the current feed + overlay into an offscreen canvas
    if (!video.videoWidth || !video.videoHeight) return;

    const w = overlay.width;
    const h = overlay.height;
    if (!w || !h) return;

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const cctx = canvas.getContext("2d");

    // Draw the video frame scaled to overlay size
    cctx.drawImage(video, 0, 0, w, h);
    // Draw the overlay (bounding boxes) on top
    cctx.drawImage(overlay, 0, 0);

    const dataUrl = canvas.toDataURL("image/png");
    snapshots.push({
      id,
      timestamp: Date.now(),
      dataUrl,
    });

    // Keep gallery manageable
    if (snapshots.length > 100) {
      snapshots.splice(0, snapshots.length - 100);
    }

    updateGalleryUI();
  }, 1000);
}

function startLoop() {
  function frame() {
    if (!tracker) {
      requestAnimationFrame(frame);
      return;
    }

    const subjects = tracker.processFrame(video);
    drawOverlay(subjects);
    updateUI(subjects);
    saveSnapshotPeriodically();
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

function drawOverlay(subjects) {
  const w = overlay.width;
  const h = overlay.height;

  ctx.clearRect(0, 0, w, h);

  // Grid lines (faint)
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.05)";
  ctx.lineWidth = 0.5;
  const step = 40;
  for (let x = 0; x < w; x += step) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
    ctx.stroke();
  }
  ctx.restore();

  // Draw bounding boxes
  ctx.save();
  ctx.lineWidth = 2;
  ctx.font = "10px system-ui";
  ctx.textBaseline = "top";

  subjects.forEach((s) => {
    const margin = 4;
    const x = s.x - margin;
    const y = s.y - margin;
    const wBox = s.w + margin * 2;
    const hBox = s.h + margin * 2;

    // Outer box
    ctx.strokeStyle = "rgba(79,209,197,0.95)";
    ctx.shadowColor = "rgba(79,209,197,0.5)";
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.rect(x, y, wBox, hBox);
    ctx.stroke();

    ctx.shadowBlur = 0;

    // Corner markers
    const corner = 10;
    ctx.strokeStyle = "rgba(79,209,197,0.8)";
    ctx.beginPath();
    // TL
    ctx.moveTo(x, y + corner);
    ctx.lineTo(x, y);
    ctx.lineTo(x + corner, y);
    // TR
    ctx.moveTo(x + wBox - corner, y);
    ctx.lineTo(x + wBox, y);
    ctx.lineTo(x + wBox, y + corner);
    // BR
    ctx.moveTo(x + wBox, y + hBox - corner);
    ctx.lineTo(x + wBox, y + hBox);
    ctx.lineTo(x + wBox - corner, y + hBox);
    // BL
    ctx.moveTo(x, y + hBox - corner);
    ctx.lineTo(x, y + hBox);
    ctx.lineTo(x + corner, y + hBox);
    ctx.stroke();

    // ID label
    const label = `ID ${s.id}`;
    const labelX = x + 4;
    const labelY = y - 12 < 0 ? y + 2 : y - 12;

    ctx.fillStyle = "rgba(5, 6, 7, 0.9)";
    const textWidth = ctx.measureText(label).width;
    ctx.fillRect(labelX - 2, labelY - 1, textWidth + 4, 12);

    ctx.fillStyle = "#4fd1c5";
    ctx.fillText(label, labelX, labelY);
  });

  ctx.restore();
}

function updateUI(subjects) {
  // Active list
  activeList.innerHTML = "";
  const now = performance.now();
  const active = subjects.slice().sort((a, b) => a.id - b.id);

  active.forEach((s) => {
    const li = document.createElement("li");
    const idSpan = document.createElement("span");
    idSpan.className = "id";
    idSpan.textContent = `ID ${s.id.toString().padStart(3, "0")}`;

    const durSpan = document.createElement("span");
    durSpan.className = "duration";
    const seconds = ((now - s.startedAt) / 1000).toFixed(1);
    durSpan.textContent = `${seconds}s`;

    li.appendChild(idSpan);
    li.appendChild(durSpan);
    activeList.appendChild(li);
  });

  // Log new events
  if (!window._lastLoggedIds) window._lastLoggedIds = new Set();
  const lastIds = window._lastLoggedIds;
  const currentIds = new Set(active.map((s) => s.id));

  // New subjects
  currentIds.forEach((id) => {
    if (!lastIds.has(id)) {
      appendLog(`Subject detected`, id);
      // Schedule a snapshot 1 second after a new subject is detected
      scheduleSubjectSnapshot(id);
    }
  });

  // Subjects vanished
  lastIds.forEach((id) => {
    if (!currentIds.has(id)) {
      appendLog(`Subject lost`, id);
    }
  });

  window._lastLoggedIds = currentIds;
}

function appendLog(eventText, id) {
  const time = new Date();
  const tStr = `${time.getHours().toString().padStart(2, "0")}:${time
    .getMinutes()
    .toString()
    .padStart(2, "0")}:${time.getSeconds().toString().padStart(2, "0")}`;

  const entry = document.createElement("div");
  entry.className = "log-entry";

  const timeSpan = document.createElement("span");
  timeSpan.className = "log-time";
  timeSpan.textContent = `[${tStr}]`;

  const idSpan = document.createElement("span");
  idSpan.className = "log-id";
  idSpan.textContent = `ID ${id.toString().padStart(3, "0")}`;

  const eventSpan = document.createElement("span");
  eventSpan.className = "log-event";
  eventSpan.textContent = eventText;

  entry.appendChild(timeSpan);
  entry.appendChild(idSpan);
  entry.appendChild(eventSpan);

  logEl.appendChild(entry);
  logEl.scrollTop = logEl.scrollHeight;
}

function saveSnapshotPeriodically() {
  const now = performance.now();
  if (now - lastSnapshotSave < 3000) return; // every 3 seconds
  lastSnapshotSave = now;

  if (!tracker) return;
  const snapshot = tracker.getSnapshot();

  try {
    const data = {
      timestamp: Date.now(),
      subjects: snapshot,
    };
    const key = "surveillance-tracks";
    const prevRaw = localStorage.getItem(key);
    const prev = prevRaw ? JSON.parse(prevRaw) : [];
    prev.push(data);
    // Keep last 50 entries
    while (prev.length > 50) prev.shift();
    localStorage.setItem(key, JSON.stringify(prev));
  } catch (e) {
    console.warn("Snapshot store failed:", e);
  }
}

if (galleryBtn) {
  galleryBtn.addEventListener("click", () => {
    openGallery();
  });
}

if (galleryClose) {
  galleryClose.addEventListener("click", () => {
    closeGallery();
  });
}

if (galleryModal) {
  galleryModal.addEventListener("click", (e) => {
    if (e.target === galleryModal || e.target.classList.contains("gallery-backdrop")) {
      closeGallery();
    }
  });
}

// Adjust canvas when layout changes
window.addEventListener("resize", () => {
  resizeCanvas();
  if (tracker) {
    tracker = new MotionTracker(overlay.width, overlay.height);
  }
});

if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
  setupCamera();
} else {
  console.error("Camera not supported in this browser.");
}