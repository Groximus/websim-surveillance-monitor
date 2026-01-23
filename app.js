const video = document.getElementById("video");
const overlay = document.getElementById("overlay");
const activeList = document.getElementById("active-list");
const logEl = document.getElementById("log");
const galleryToggle = document.getElementById("gallery-toggle");
const galleryModal = document.getElementById("gallery-modal");
const galleryClose = document.getElementById("gallery-close");
const galleryGrid = document.getElementById("gallery-grid");

// Snapshot viewer elements
const snapshotViewer = document.getElementById("snapshot-viewer");
const snapshotViewerCanvas = document.getElementById("snapshot-canvas");
const snapshotViewerClose = document.getElementById("snapshot-close");
const snapshotTitle = document.getElementById("snapshot-title");

const ctx = overlay.getContext("2d");

let tracker = null;
let lastSnapshotSave = 0;

// In-memory snapshot store (each entry holds a canvas)
const snapshots = [];
// Track which subjects have already had a snapshot scheduled
const subjectsWithSnapshotScheduled = new Set();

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

function scheduleSubjectSnapshot(id) {
  if (subjectsWithSnapshotScheduled.has(id)) return;
  subjectsWithSnapshotScheduled.add(id);

  setTimeout(() => {
    takeSnapshot(id);
  }, 1000);
}

function takeSnapshot(id) {
  if (!video || video.readyState < 2) return;

  const frameWidth = video.videoWidth || overlay.width;
  const frameHeight = video.videoHeight || overlay.height;
  if (!frameWidth || !frameHeight) return;

  const targetWidth = 160;
  const aspect = frameWidth / frameHeight;
  const targetHeight = Math.round(targetWidth / aspect);

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  canvas.className = "snapshot";
  canvas.title = `ID ${id.toString().padStart(3, "0")}`;

  const cctx = canvas.getContext("2d");
  cctx.drawImage(video, 0, 0, targetWidth, targetHeight);

  snapshots.push({
    id,
    canvas,
    timestamp: Date.now(),
  });

  renderGallery();
}

function renderGallery() {
  if (!galleryGrid) return;
  galleryGrid.innerHTML = "";

  snapshots.forEach((snap) => {
    const item = document.createElement("div");
    item.className = "gallery-item";

    const idLabel = document.createElement("div");
    idLabel.className = "snapshot-id";
    idLabel.textContent = `ID ${snap.id.toString().padStart(3, "0")}`;

    const timeLabel = document.createElement("div");
    timeLabel.className = "snapshot-time";
    const d = new Date(snap.timestamp);
    const dateStr = `${d.getFullYear()}-${(d.getMonth() + 1)
      .toString()
      .padStart(2, "0")}-${d.getDate().toString().padStart(2, "0")}`;
    const timeStr = `${d.getHours().toString().padStart(2, "0")}:${d
      .getMinutes()
      .toString()
      .padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;
    timeLabel.textContent = `${dateStr} ${timeStr}`;

    // Clone the canvas node so it's not moved out of snapshots array
    const thumbCanvas = snap.canvas.cloneNode(true);
    thumbCanvas.getContext("2d").drawImage(snap.canvas, 0, 0);
    thumbCanvas.className = "snapshot";
    thumbCanvas.title = `ID ${snap.id.toString().padStart(3, "0")}`;

    thumbCanvas.addEventListener("click", () => {
      openSnapshotViewer(snap);
    });

    item.appendChild(thumbCanvas);
    item.appendChild(idLabel);
    item.appendChild(timeLabel);
    galleryGrid.appendChild(item);
  });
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

function openGallery() {
  if (!galleryModal) return;
  galleryModal.classList.add("open");
  galleryModal.setAttribute("aria-hidden", "false");
}

function closeGallery() {
  if (!galleryModal) return;
  galleryModal.classList.remove("open");
  galleryModal.setAttribute("aria-hidden", "true");
}

function openSnapshotViewer(snap) {
  if (!snapshotViewer || !snapshotViewerCanvas || !snap) return;

  const srcCanvas = snap.canvas;
  const scaleFactor = 3;
  const w = srcCanvas.width * scaleFactor;
  const h = srcCanvas.height * scaleFactor;

  snapshotViewerCanvas.width = w;
  snapshotViewerCanvas.height = h;

  const ctx = snapshotViewerCanvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(srcCanvas, 0, 0, w, h);

  if (snapshotTitle) {
    const d = new Date(snap.timestamp);
    const dateStr = `${d.getFullYear()}-${(d.getMonth() + 1)
      .toString()
      .padStart(2, "0")}-${d.getDate().toString().padStart(2, "0")}`;
    const timeStr = `${d.getHours().toString().padStart(2, "0")}:${d
      .getMinutes()
      .toString()
      .padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;
    snapshotTitle.textContent = `ID ${snap.id
      .toString()
      .padStart(3, "0")} • ${dateStr} ${timeStr}`;
  }

  snapshotViewer.classList.add("open");
  snapshotViewer.setAttribute("aria-hidden", "false");
}

function closeSnapshotViewer() {
  if (!snapshotViewer) return;
  snapshotViewer.classList.remove("open");
  snapshotViewer.setAttribute("aria-hidden", "true");
}

if (galleryToggle) {
  galleryToggle.addEventListener("click", () => {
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

if (snapshotViewerClose) {
  snapshotViewerClose.addEventListener("click", () => {
    closeSnapshotViewer();
  });
}

if (snapshotViewer) {
  snapshotViewer.addEventListener("click", (e) => {
    if (e.target === snapshotViewer || e.target.classList.contains("snapshot-backdrop")) {
      closeSnapshotViewer();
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