/* Picture editor: crop, rotate and mirror the loaded picture before it becomes the wanted shadow.
 * Always works from the full-resolution original, so edits can be redone without losing quality.
 * Loaded after app.js (uses its state and functions); initialises itself at the bottom. */
'use strict';

const MAX_ORIGINAL_SIDE_PX = 2400;        // keep photos sharp enough to crop into
const EDITOR_PREVIEW_SIDE_PX = 1400;      // working size inside the editor
const EDITOR_MAX_ZOOM = 6;
const EDITOR_ZOOM_STEP = 1.4;
const CROP_HANDLE_GRAB_PX = 14;
const MIN_CROP_SHARE = 0.02;
const FINE_ROTATION_LIMIT_DEG = 45;

const NO_EDITS = () => ({ quarterTurns: 0, fineRotationDeg: 0, isMirrored: false, crop: null });
const pictureEditor = {
  edits: NO_EDITS(),       // applied edits for the current picture
  draft: null,             // edits being made in the open editor
  previewSource: null,     // downscaled original for fast editor redraws
  rotatedPreview: null,
  zoom: 1, drag: null, isOpen: false,
};

/* ---------- Geometry: rotate, mirror, crop ---------- */
const totalRotationDeg = (edits) => edits.quarterTurns * 90 + edits.fineRotationDeg;

/** Draws `source` rotated and mirrored onto a new white canvas big enough to hold it. */
function renderRotated(source, edits) {
  const angle = totalRotationDeg(edits) * Math.PI / 180;
  const width = Math.ceil(Math.abs(source.width * Math.cos(angle)) + Math.abs(source.height * Math.sin(angle)));
  const height = Math.ceil(Math.abs(source.width * Math.sin(angle)) + Math.abs(source.height * Math.cos(angle)));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff'; context.fillRect(0, 0, width, height);
  context.translate(width / 2, height / 2);
  context.rotate(angle);
  if (edits.isMirrored) context.scale(-1, 1);
  context.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

/** Applies rotation, mirroring and crop (crop is stored as shares 0..1 of the rotated picture). */
function renderEditedPicture(source, edits) {
  const rotated = renderRotated(source, edits);
  if (!edits.crop) return rotated;
  const cropX = Math.round(edits.crop.x * rotated.width), cropY = Math.round(edits.crop.y * rotated.height);
  const cropWidth = Math.max(1, Math.round(edits.crop.width * rotated.width)), cropHeight = Math.max(1, Math.round(edits.crop.height * rotated.height));
  const cropped = document.createElement('canvas');
  cropped.width = cropWidth; cropped.height = cropHeight;
  cropped.getContext('2d').drawImage(rotated, cropX, cropY, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
  return cropped;
}

function downscaleCanvas(source, maxSidePx) {
  const scale = Math.min(1, maxSidePx / Math.max(source.width, source.height));
  if (scale === 1) return source;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(source.width * scale); canvas.height = Math.round(source.height * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/* ---------- Loading originals ---------- */
/** Keeps the loaded image at up to MAX_ORIGINAL_SIDE_PX as the editing original. */
function storeOriginalPicture(image, width, height) {
  const scale = Math.min(1, MAX_ORIGINAL_SIDE_PX / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  state.originalPicture = canvas;
  pictureEditor.edits = NO_EDITS();
}

/** Turns the original + edits into the working picture (then cleanup, mask and a fresh design). */
function applyPictureEdits() {
  const edited = renderEditedPicture(state.originalPicture, pictureEditor.edits);
  loadTargetFromDrawing(edited.width, edited.height, (context, width, height) => context.drawImage(edited, 0, 0, width, height));
}

/* ---------- Editor dialog ---------- */
const editorElements = {};

function openPictureEditor() {
  if (!state.originalPicture) { setStatus('Load a picture first.', true); return; }
  pictureEditor.draft = JSON.parse(JSON.stringify(pictureEditor.edits));
  pictureEditor.previewSource = downscaleCanvas(state.originalPicture, EDITOR_PREVIEW_SIDE_PX);
  pictureEditor.zoom = 1;
  pictureEditor.isOpen = true;
  editorElements.dialog.hidden = false;
  document.body.classList.add('editor-open');
  syncEditorControls();
  refreshRotatedPreview();
  editorElements.applyButton.focus();
}
function closePictureEditor() {
  pictureEditor.isOpen = false;
  editorElements.dialog.hidden = true;
  document.body.classList.remove('editor-open');
}
function applyEditorChanges() {
  pictureEditor.edits = pictureEditor.draft;
  closePictureEditor();
  applyPictureEdits();
  const parts = [];
  if (pictureEditor.edits.crop) parts.push('cropped');
  if (totalRotationDeg(pictureEditor.edits)) parts.push(`rotated ${totalRotationDeg(pictureEditor.edits)}°`);
  if (pictureEditor.edits.isMirrored) parts.push('mirrored');
  setStatus(parts.length ? `Picture ${parts.join(', ')}. Click on it to place the light.` : 'Using the whole picture. Click on it to place the light.');
}

function refreshRotatedPreview() {
  pictureEditor.rotatedPreview = renderRotated(pictureEditor.previewSource, pictureEditor.draft);
  layoutEditorCanvas();
  drawEditor();
}
/** Sizes the editor canvas to fit the stage at zoom 1; larger zoom makes the stage scroll. */
function layoutEditorCanvas() {
  const stage = editorElements.stage, canvas = editorElements.canvas, rotated = pictureEditor.rotatedPreview;
  canvas.width = rotated.width; canvas.height = rotated.height;
  const fitScale = Math.min((stage.clientWidth - 16) / rotated.width, (stage.clientHeight - 16) / rotated.height);
  canvas.style.width = `${Math.round(rotated.width * fitScale * pictureEditor.zoom)}px`;
  canvas.style.height = `${Math.round(rotated.height * fitScale * pictureEditor.zoom)}px`;
  editorElements.zoomLevel.textContent = `${Math.round(pictureEditor.zoom * 100)} %`;
}

function drawEditor() {
  const canvas = editorElements.canvas, context = canvas.getContext('2d');
  const { width, height } = canvas;
  context.drawImage(pictureEditor.rotatedPreview, 0, 0);
  const crop = pictureEditor.draft.crop;
  if (!crop) return;
  const x = crop.x * width, y = crop.y * height, cropWidth = crop.width * width, cropHeight = crop.height * height;
  const lineScale = width / canvas.getBoundingClientRect().width;
  context.save();
  context.fillStyle = 'rgba(20,20,24,0.6)';
  context.beginPath(); context.rect(0, 0, width, height); context.rect(x, y, cropWidth, cropHeight); context.fill('evenodd');
  context.strokeStyle = '#ffb54a'; context.lineWidth = 2 * lineScale; context.strokeRect(x, y, cropWidth, cropHeight);
  context.strokeStyle = 'rgba(255,181,74,0.45)'; context.lineWidth = 1 * lineScale;
  for (const share of [1 / 3, 2 / 3]) {
    context.beginPath(); context.moveTo(x + cropWidth * share, y); context.lineTo(x + cropWidth * share, y + cropHeight); context.stroke();
    context.beginPath(); context.moveTo(x, y + cropHeight * share); context.lineTo(x + cropWidth, y + cropHeight * share); context.stroke();
  }
  context.fillStyle = '#ffb54a';
  const handleSize = 10 * lineScale;
  for (const [handleX, handleY] of cropHandlePositions(crop, width, height)) context.fillRect(handleX - handleSize / 2, handleY - handleSize / 2, handleSize, handleSize);
  context.restore();
}

/** Corner and edge handle positions in canvas pixels: [x, y, horizontalSide, verticalSide]. */
function cropHandlePositions(crop, width, height) {
  const left = crop.x * width, top = crop.y * height, right = (crop.x + crop.width) * width, bottom = (crop.y + crop.height) * height;
  const middleX = (left + right) / 2, middleY = (top + bottom) / 2;
  return [[left, top, 'left', 'top'], [right, top, 'right', 'top'], [left, bottom, 'left', 'bottom'], [right, bottom, 'right', 'bottom'],
    [middleX, top, null, 'top'], [middleX, bottom, null, 'bottom'], [left, middleY, 'left', null], [right, middleY, 'right', null]];
}

/* ---------- Crop dragging ---------- */
function pointerToShare(event) {
  const rect = editorElements.canvas.getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)), rect };
}
function onEditorPointerDown(event) {
  const point = pointerToShare(event);
  const crop = pictureEditor.draft.crop;
  editorElements.canvas.setPointerCapture(event.pointerId);
  if (crop) {
    const grabShareX = CROP_HANDLE_GRAB_PX / point.rect.width, grabShareY = CROP_HANDLE_GRAB_PX / point.rect.height;
    for (const [handleX, handleY, horizontalSide, verticalSide] of cropHandlePositions(crop, 1, 1)) {
      if (Math.abs(point.x - handleX) < grabShareX && Math.abs(point.y - handleY) < grabShareY) {
        pictureEditor.drag = { type: 'resize', horizontalSide, verticalSide, start: { ...crop } };
        return;
      }
    }
    if (point.x > crop.x && point.x < crop.x + crop.width && point.y > crop.y && point.y < crop.y + crop.height) {
      pictureEditor.drag = { type: 'move', offsetX: point.x - crop.x, offsetY: point.y - crop.y };
      return;
    }
  }
  pictureEditor.drag = { type: 'draw', anchorX: point.x, anchorY: point.y };
  pictureEditor.draft.crop = { x: point.x, y: point.y, width: 0, height: 0 };
}
function onEditorPointerMove(event) {
  const drag = pictureEditor.drag;
  if (!drag) return;
  const point = pointerToShare(event);
  const crop = pictureEditor.draft.crop;
  if (drag.type === 'draw') {
    Object.assign(crop, { x: Math.min(drag.anchorX, point.x), y: Math.min(drag.anchorY, point.y), width: Math.abs(point.x - drag.anchorX), height: Math.abs(point.y - drag.anchorY) });
  } else if (drag.type === 'move') {
    crop.x = Math.min(1 - crop.width, Math.max(0, point.x - drag.offsetX));
    crop.y = Math.min(1 - crop.height, Math.max(0, point.y - drag.offsetY));
  } else {
    const start = drag.start;
    let left = start.x, top = start.y, right = start.x + start.width, bottom = start.y + start.height;
    if (drag.horizontalSide === 'left') left = Math.min(point.x, right - MIN_CROP_SHARE);
    if (drag.horizontalSide === 'right') right = Math.max(point.x, left + MIN_CROP_SHARE);
    if (drag.verticalSide === 'top') top = Math.min(point.y, bottom - MIN_CROP_SHARE);
    if (drag.verticalSide === 'bottom') bottom = Math.max(point.y, top + MIN_CROP_SHARE);
    Object.assign(crop, { x: left, y: top, width: right - left, height: bottom - top });
  }
  drawEditor();
}
function onEditorPointerUp() {
  if (pictureEditor.drag && pictureEditor.drag.type === 'draw') {
    const crop = pictureEditor.draft.crop;
    if (crop.width < MIN_CROP_SHARE || crop.height < MIN_CROP_SHARE) pictureEditor.draft.crop = null; // a tap clears the crop
  }
  pictureEditor.drag = null;
  syncEditorControls();
  drawEditor();
}

/* ---------- Controls ---------- */
function syncEditorControls() {
  const draft = pictureEditor.draft;
  editorElements.fineRotation.value = draft.fineRotationDeg;
  editorElements.fineRotationOutput.textContent = `${draft.fineRotationDeg.toFixed(1)}°`;
  editorElements.mirrorButton.setAttribute('aria-pressed', String(draft.isMirrored));
  editorElements.cropInfo.textContent = draft.crop
    ? `Keeping ${Math.round(draft.crop.width * 100)} % × ${Math.round(draft.crop.height * 100)} % of the picture.`
    : 'Keeping the whole picture. Drag across it to choose the part you want.';
}
function setEditorZoom(zoom) {
  const stage = editorElements.stage;
  const centreX = (stage.scrollLeft + stage.clientWidth / 2) / Math.max(1, stage.scrollWidth);
  const centreY = (stage.scrollTop + stage.clientHeight / 2) / Math.max(1, stage.scrollHeight);
  pictureEditor.zoom = Math.min(EDITOR_MAX_ZOOM, Math.max(1, zoom));
  layoutEditorCanvas();
  drawEditor();
  stage.scrollLeft = centreX * stage.scrollWidth - stage.clientWidth / 2;
  stage.scrollTop = centreY * stage.scrollHeight - stage.clientHeight / 2;
}
function changeRotation(update) {
  update(pictureEditor.draft);
  pictureEditor.draft.crop = null; // the old crop no longer frames the same part after turning
  syncEditorControls();
  refreshRotatedPreview();
}

function initPictureEditor() {
  for (const id of ['dialog', 'stage', 'canvas', 'fineRotation', 'fineRotationOutput', 'mirrorButton', 'cropInfo', 'zoomLevel', 'applyButton']) {
    editorElements[id] = document.getElementById(`editor-${id}`);
  }
  const canvas = editorElements.canvas;
  canvas.addEventListener('pointerdown', onEditorPointerDown);
  canvas.addEventListener('pointermove', onEditorPointerMove);
  canvas.addEventListener('pointerup', onEditorPointerUp);
  canvas.addEventListener('pointercancel', onEditorPointerUp);
  editorElements.stage.addEventListener('wheel', (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    setEditorZoom(pictureEditor.zoom * Math.exp(-event.deltaY * 0.0025));
  }, { passive: false });
  document.getElementById('editor-rotateLeft').addEventListener('click', () => changeRotation((draft) => { draft.quarterTurns = (draft.quarterTurns + 3) % 4; }));
  document.getElementById('editor-rotateRight').addEventListener('click', () => changeRotation((draft) => { draft.quarterTurns = (draft.quarterTurns + 1) % 4; }));
  editorElements.fineRotation.addEventListener('input', () => changeRotation((draft) => { draft.fineRotationDeg = Number(editorElements.fineRotation.value); }));
  editorElements.mirrorButton.addEventListener('click', () => changeRotation((draft) => { draft.isMirrored = !draft.isMirrored; }));
  document.getElementById('editor-wholePicture').addEventListener('click', () => { pictureEditor.draft.crop = null; syncEditorControls(); drawEditor(); });
  document.getElementById('editor-resetAll').addEventListener('click', () => { pictureEditor.draft = NO_EDITS(); syncEditorControls(); refreshRotatedPreview(); });
  document.getElementById('editor-zoomIn').addEventListener('click', () => setEditorZoom(pictureEditor.zoom * EDITOR_ZOOM_STEP));
  document.getElementById('editor-zoomOut').addEventListener('click', () => setEditorZoom(pictureEditor.zoom / EDITOR_ZOOM_STEP));
  document.getElementById('editor-zoomFit').addEventListener('click', () => setEditorZoom(1));
  document.getElementById('editor-cancel').addEventListener('click', closePictureEditor);
  editorElements.applyButton.addEventListener('click', applyEditorChanges);
  editorElements.dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closePictureEditor();
    if (event.key === 'Enter' && event.target.tagName !== 'BUTTON') applyEditorChanges();
  });
  window.addEventListener('resize', () => { if (pictureEditor.isOpen) { layoutEditorCanvas(); drawEditor(); } });
  for (const id of ['toolbarEditButton', 'editPictureButton']) document.getElementById(id).addEventListener('click', openPictureEditor);
  if (state.sourceCanvas && !state.originalPicture) state.originalPicture = state.sourceCanvas;
}

initPictureEditor();
