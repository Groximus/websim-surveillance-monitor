const video = document.getElementById("video");
const overlay = document.getElementById("overlay");
const activeList = document.getElementById("active-list");
const logEl = document.getElementById("log");
const galleryToggle = document.getElementById("gallery-toggle");
const galleryOverlay = document.getElementById("gallery-overlay");
const galleryClose = document.getElementById("gallery-close");
const galleryGrid = document.getElementById("gallery-grid");

const ctx = overlay.getContext("2d");

// Snapshot storage for gallery
const snapshots = [];
const snapshotCanvas = document.createElement("canvas");
const snapshotCtx = snapshotCanvas.getContext("2d");
const snapshotTimeouts = new Map();

let tracker = null;
let lastSnapshotSave = 0;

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

// Schedule a one-time snapshot for a newly detected subject
function scheduleSubjectSnapshot(id) {
  if (snapshotTimeouts.has(id)) return;

  const timeoutId = setTimeout(() => {
    snapshotTimeouts.delete(id);
    captureSnapshotForSubject(id);
  }, 1000);

  snapshotTimeouts.set(id, timeoutId);
}

// Capture the current video frame as an image for the gallery
function captureSnapshotForSubject(id) {
  if (!video.videoWidth || !video.videoHeight) return;

  snapshotCanvas.width = video.videoWidth;
  snapshotCanvas.height = video.videoHeight;
  snapshotCtx.drawImage(video, 0, 0, snapshotCanvas.width, snapshotCanvas.height);

  try {
    const dataUrl = snapshotCanvas.toDataURL("image/png");
    snapshots.push({
      id,
      timestamp: Date.now(),
      dataUrl,
    });
    renderGallery();
  } catch (e) {
    console.warn("Snapshot capture failed:", e);
  }
}

// Gallery UI

function openGallery() {
  renderGallery();
  galleryOverlay.classList.add("open");
}

function closeGallery() {
  galleryOverlay.classList.remove("open");
}

function renderGallery() {
  if (!galleryGrid) return;
  galleryGrid.innerHTML = "";

  if (!snapshots.length) return;

  snapshots.forEach((snap) => {
    const item = document.createElement("div");
    item.className = "gallery-item";

    const img = document.createElement("img");
    img.src = snap.dataUrl;
    img.alt = `Subject ${snap.id}`;

    const meta = document.createElement("div");
    meta.className = "gallery-item-meta";

    const idSpan = document.createElement("div");
    idSpan.className = "gallery-item-id";
    idSpan.textContent = `ID ${snap.id.toString().padStart(3, "0")}`;

    const t = new Date(snap.timestamp);
    const tStr = `${t.getHours().toString().padStart(2, "0")}:${t
      .getMinutes()
      .toString()
      .padStart(2, "0")}:${t.getSeconds().toString().padStart(2, "0")}`;

    const timeSpan = document.createElement("div");
    timeSpan.className = "gallery-item-time";
    timeSpan.textContent = tStr;

    meta.appendChild(idSpan);
    meta.appendChild(timeSpan);

    item.appendChild(img);
    item.appendChild(meta);
    galleryGrid.appendChild(item);
  });
}

// Adjust canvas when layout changes
window.addEventListener("resize", () => {
  resizeCanvas();
  if (tracker) {
    tracker = new MotionTracker(overlay.width, overlay.height);
  }
});

if (galleryToggle) {
  galleryToggle.addEventListener("click", openGallery);
}
if (galleryClose) {
  galleryClose.addEventListener("click", closeGallery);
}
if (galleryOverlay) {
  galleryOverlay.addEventListener("click", (e) => {
    if (e.target === galleryOverlay) {
      closeGallery();
    }
  });
}

if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
  setupCamera();
} else {
  console.error("Camera not supported in this browser.");
}