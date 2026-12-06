/* Preview tools: zoom and pan on the pinned preview, the always-visible toolbar, and undo/redo of settings.
 * Loaded after app.js (uses its state and functions); initialises itself at the bottom. */
'use strict';

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const ZOOM_BUTTON_FACTOR = 1.5;
const WHEEL_ZOOM_SPEED = 0.0025;
const DRAG_THRESHOLD_PX = 4;
const MAX_SIMULATION_ZOOM_BOOST = 2.5;    // when zoomed in, the full simulation renders up to 2.5x sharper
const ZOOM_RESIMULATE_DELAY_MS = 500;
const HISTORY_LIMIT = 60;

const previewZoom = { scale: 1, offsetX: 0, offsetY: 0, suppressNextClick: false, pointers: new Map(), gesture: null, resimulateTimer: 0, simulatedBoost: 1 };
const settingsHistory = { entries: [], position: -1, isRestoring: false };

/* ---------- Zoom and pan ---------- */
const canvasFrame = () => document.getElementById('canvasFrame');

/** Simulation size for the full (non-quick) render: sharper while zoomed in. */
function fullSimulationLongSide() {
  return Math.round(SIMULATION_LONG_SIDE_PX * Math.min(previewZoom.scale, MAX_SIMULATION_ZOOM_BOOST));
}

function applyZoomTransform() {
  const frame = canvasFrame();
  const maximumOffsetX = 0, minimumOffsetX = frame.clientWidth - frame.clientWidth * previewZoom.scale;
  const maximumOffsetY = 0, minimumOffsetY = frame.clientHeight - frame.clientHeight * previewZoom.scale;
  previewZoom.offsetX = Math.min(maximumOffsetX, Math.max(minimumOffsetX, previewZoom.offsetX));
  previewZoom.offsetY = Math.min(maximumOffsetY, Math.max(minimumOffsetY, previewZoom.offsetY));
  elements.wallCanvas.style.transform = `translate(${previewZoom.offsetX}px, ${previewZoom.offsetY}px) scale(${previewZoom.scale})`;
  frame.classList.toggle('is-zoomed', previewZoom.scale > MIN_ZOOM);
  document.getElementById('zoomLevel').textContent = `${Math.round(previewZoom.scale * 100)} %`;
  scheduleZoomResimulation();
}

/** Zooms by `factor`, keeping the point under (clientX, clientY) where it is. */
function zoomAt(factor, clientX, clientY) {
  const frameRect = canvasFrame().getBoundingClientRect();
  const anchorX = (clientX ?? frameRect.left + frameRect.width / 2) - frameRect.left;
  const anchorY = (clientY ?? frameRect.top + frameRect.height / 2) - frameRect.top;
  const newScale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, previewZoom.scale * factor));
  const appliedFactor = newScale / previewZoom.scale;
  previewZoom.offsetX = anchorX - (anchorX - previewZoom.offsetX) * appliedFactor;
  previewZoom.offsetY = anchorY - (anchorY - previewZoom.offsetY) * appliedFactor;
  previewZoom.scale = newScale;
  applyZoomTransform();
}
function resetZoom() { previewZoom.scale = 1; previewZoom.offsetX = 0; previewZoom.offsetY = 0; applyZoomTransform(); }

/** Re-runs only the shadow simulation (not the design) at a sharper size after zooming settles. */
function scheduleZoomResimulation() {
  clearTimeout(previewZoom.resimulateTimer);
  previewZoom.resimulateTimer = setTimeout(() => {
    const boost = Math.min(previewZoom.scale, MAX_SIMULATION_ZOOM_BOOST);
    if (Math.abs(boost - previewZoom.simulatedBoost) < 0.25 || !state.design || !state.triangles) return;
    previewZoom.simulatedBoost = boost;
    state.simulation = simulateShadow(state.design, state.target, false, fullSimulationLongSide());
    drawWall();
  }, ZOOM_RESIMULATE_DELAY_MS);
}

function onFramePointerDown(event) {
  previewZoom.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (previewZoom.pointers.size === 1) previewZoom.gesture = { type: 'maybe-pan', startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY };
  if (previewZoom.pointers.size === 2) {
    const [first, second] = [...previewZoom.pointers.values()];
    previewZoom.gesture = { type: 'pinch', startDistance: Math.hypot(first.x - second.x, first.y - second.y), startScale: previewZoom.scale };
    previewZoom.suppressNextClick = true;
  }
}
function onFramePointerMove(event) {
  if (!previewZoom.pointers.has(event.pointerId)) return;
  previewZoom.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  const gesture = previewZoom.gesture;
  if (!gesture) return;
  if (gesture.type === 'pinch' && previewZoom.pointers.size === 2) {
    const [first, second] = [...previewZoom.pointers.values()];
    const distance = Math.hypot(first.x - second.x, first.y - second.y);
    zoomAt(gesture.startScale * distance / Math.max(1, gesture.startDistance) / previewZoom.scale, (first.x + second.x) / 2, (first.y + second.y) / 2);
    event.preventDefault();
    return;
  }
  if (previewZoom.scale <= MIN_ZOOM) return; // nothing to pan at 100 %: let the page scroll
  if (gesture.type === 'maybe-pan' && Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > DRAG_THRESHOLD_PX) {
    gesture.type = 'pan';
    canvasFrame().setPointerCapture(event.pointerId);
  }
  if (gesture.type === 'pan') {
    previewZoom.offsetX += event.clientX - gesture.lastX;
    previewZoom.offsetY += event.clientY - gesture.lastY;
    gesture.lastX = event.clientX; gesture.lastY = event.clientY;
    previewZoom.suppressNextClick = true;
    applyZoomTransform();
    event.preventDefault();
  }
}
function onFramePointerUp(event) {
  previewZoom.pointers.delete(event.pointerId);
  if (previewZoom.pointers.size === 0) {
    previewZoom.gesture = null;
    // a click event follows a pan's pointerup; clear the flag after it has been consumed
    setTimeout(() => { previewZoom.suppressNextClick = false; }, 0);
  }
}
function onFrameWheel(event) {
  if (!event.ctrlKey && !event.metaKey) return; // plain scrolling keeps scrolling the page; trackpad pinch sends ctrl+wheel
  event.preventDefault();
  zoomAt(Math.exp(-event.deltaY * WHEEL_ZOOM_SPEED), event.clientX, event.clientY);
}

/* ---------- Undo / redo of settings (and the lamp position) ---------- */
const snapshotOfCurrentState = () => JSON.stringify({ settings: state.settings, ledPosition: state.ledPosition });
/** Called after every full regenerate: remembers the settings if they changed. */
function recordSettingsHistory() {
  if (settingsHistory.isRestoring) { settingsHistory.isRestoring = false; updateHistoryButtons(); return; }
  const snapshot = snapshotOfCurrentState();
  if (settingsHistory.entries[settingsHistory.position] === snapshot) return;
  settingsHistory.entries = settingsHistory.entries.slice(0, settingsHistory.position + 1);
  settingsHistory.entries.push(snapshot);
  if (settingsHistory.entries.length > HISTORY_LIMIT) settingsHistory.entries.shift();
  settingsHistory.position = settingsHistory.entries.length - 1;
  updateHistoryButtons();
}
function stepHistory(direction) {
  const newPosition = settingsHistory.position + direction;
  if (newPosition < 0 || newPosition >= settingsHistory.entries.length) return;
  settingsHistory.position = newPosition;
  const { settings, ledPosition } = JSON.parse(settingsHistory.entries[newPosition]);
  settingsHistory.isRestoring = true;
  state.settings = settings; state.ledPosition = ledPosition;
  saveSettings(); clearActivePreset();
  renderSettingsForm(); renderSliders();
  rebuildTargetMask();
  setStatus(direction < 0 ? 'Undone.' : 'Redone.');
  scheduleRegenerate(0);
  updateHistoryButtons();
}
function updateHistoryButtons() {
  document.getElementById('undoButton').disabled = settingsHistory.position <= 0;
  document.getElementById('redoButton').disabled = settingsHistory.position >= settingsHistory.entries.length - 1;
}
/** New picture: start a fresh history and zoom out. */
function resetPreviewTools() {
  settingsHistory.entries = []; settingsHistory.position = -1;
  if (document.getElementById('undoButton')) { updateHistoryButtons(); resetZoom(); }
}

/* ---------- Toolbar ---------- */
function quickSaveSetup() {
  const engine = findEngine(state.settings.engineId);
  const name = `${engine.label.split(' ')[0]} setup ${new Date().toLocaleString()}`;
  const setups = readSavedSetups();
  setups.unshift({ name, settings: { ...state.settings }, savedAt: new Date().toISOString() });
  if (writeSavedSetups(setups)) { renderSavedSetups(); setStatus(`Saved as "${name}". Rename or load it under Saved setups.`); }
}

function initPreviewTools() {
  const frame = canvasFrame();
  frame.addEventListener('pointerdown', onFramePointerDown);
  frame.addEventListener('pointermove', onFramePointerMove);
  frame.addEventListener('pointerup', onFramePointerUp);
  frame.addEventListener('pointercancel', onFramePointerUp);
  frame.addEventListener('wheel', onFrameWheel, { passive: false });
  const resizeObserver = new ResizeObserver(() => applyZoomTransform());
  resizeObserver.observe(frame);

  document.getElementById('zoomInButton').addEventListener('click', () => zoomAt(ZOOM_BUTTON_FACTOR));
  document.getElementById('zoomOutButton').addEventListener('click', () => zoomAt(1 / ZOOM_BUTTON_FACTOR));
  document.getElementById('zoomFitButton').addEventListener('click', resetZoom);
  document.getElementById('undoButton').addEventListener('click', () => stepHistory(-1));
  document.getElementById('redoButton').addEventListener('click', () => stepHistory(1));
  document.getElementById('quickSaveButton').addEventListener('click', quickSaveSetup);
  document.getElementById('toolbarLoadInput').addEventListener('change', (event) => { const file = event.target.files[0]; if (file) loadImageFile(file); event.target.value = ''; });
  document.getElementById('toolbarDownloadButton').addEventListener('click', downloadStl);
  document.addEventListener('keydown', (event) => {
    const isTyping = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '') && document.activeElement.type !== 'range';
    if (isTyping || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
    event.preventDefault();
    stepHistory(event.shiftKey ? 1 : -1);
  });
  updateHistoryButtons();
  applyZoomTransform();
}

initPreviewTools();
