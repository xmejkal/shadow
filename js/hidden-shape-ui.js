/* Hidden-shape mode, page side: the gallery of pairs, loading a look picture, and the "Hidden look" view.
 * Loaded after app.js and uses its functions. The placement itself lives in js/lamp-off-looks.js and
 * js/engines/scattered-placement.js; the pairs live in js/hidden-pairs.js. */
'use strict';

const LOOK_DARK_LUMINANCE = 0.5;                 // a look pixel darker than this is solid
const PAIR_THUMBNAIL_WIDTH_PX = 150, PAIR_THUMBNAIL_HEIGHT_PX = 100;
const LOOK_VIEW_SOLID_RGB = [92, 84, 96];        // the hidden picture's solid parts in the "Hidden look" view
const LOOK_VIEW_PAPER_RGB = [243, 231, 210];

const hiddenShape = { activePairId: null, lookName: null, narrowing: null };   // narrowing: see restoreBlockSize
const hiddenShapeElements = {
  gallery: document.getElementById('hiddenPairGallery'), lookFileInput: document.getElementById('lookFileInput'),
  clearButton: document.getElementById('clearLookButton'), note: document.getElementById('lookNote'), lookViewButton: document.getElementById('lookViewButton'),
};

function renderHiddenPairGallery() {
  hiddenShapeElements.gallery.innerHTML = HIDDEN_PAIRS.map((pair) => `
    <button type="button" class="preset" data-hidden-pair="${pair.id}" aria-pressed="${pair.id === hiddenShape.activePairId}">
      <span style="display:flex;gap:6px;align-items:center;justify-content:center">
        <canvas id="pair-look-${pair.id}" width="${PAIR_THUMBNAIL_WIDTH_PX}" height="${PAIR_THUMBNAIL_HEIGHT_PX}" aria-label="Lamp off: ${pair.name}" style="width:46%;height:auto;border-radius:4px"></canvas>
        <span aria-hidden="true">→</span>
        <canvas id="pair-shadow-${pair.id}" width="${PAIR_THUMBNAIL_WIDTH_PX}" height="${PAIR_THUMBNAIL_HEIGHT_PX}" aria-label="Lamp on" style="width:46%;height:auto;border-radius:4px"></canvas>
      </span>
      <span class="preset-name">${pair.name}</span>
      <span class="preset-engine">${pair.level}: lamp off, then lamp on</span>
      <span class="preset-description">${pair.description}</span>
    </button>`).join('');
  for (const pair of HIDDEN_PAIRS) {
    paintDrawFunction(document.getElementById(`pair-look-${pair.id}`), pair.look);
    paintDrawFunction(document.getElementById(`pair-shadow-${pair.id}`), pair.shadow);
  }
}

/** Turns drawn or loaded luminance into a look target the placement can use. */
function lookTargetFromRaster(raster) {
  const darkMask = new Uint8Array(raster.widthPx * raster.heightPx);
  for (let index = 0; index < darkMask.length; index++) darkMask[index] = raster.luminance[index] < LOOK_DARK_LUMINANCE ? 1 : 0;
  return { widthPx: raster.widthPx, heightPx: raster.heightPx, darkMask };
}

/** Makes `lookTarget` the hidden look (null removes it) and refreshes everything that shows it. */
function setLookTarget(lookTarget, lookName) {
  state.lookTarget = lookTarget;
  hiddenShape.lookName = lookTarget ? lookName : null;
  if (state.target) state.target.lookTarget = lookTarget;
  hiddenShapeElements.lookViewButton.hidden = !lookTarget;
  hiddenShapeElements.note.textContent = lookTarget ? `Hidden look: ${lookName}.` : 'No hidden look loaded.';
  if (!lookTarget && state.view === 'look') setView('shadow');
}

/** Loads a pair from the built-in list by id. */
function loadHiddenPair(pairId) {
  const pair = HIDDEN_PAIRS.find((candidate) => candidate.id === pairId);
  if (pair) loadHiddenPairDefinition(pair);
}

/** Loads a pair object { id, name, shadow, look, ledAt, settings }: its shadow picture, its hidden look, and settings that suit it. */
function loadHiddenPairDefinition(pair) {
  hiddenShape.activePairId = pair.id;
  Object.assign(state.settings, PAIR_BASE_SETTINGS);
  applyLookSettings(pair.settings, PAIR_BASE_SETTINGS);
  saveSettings();
  setLookTarget(lookTargetFromRaster(rasterizePicture(TEST_PICTURE_WIDTH, TEST_PICTURE_HEIGHT, scaledTestPictureDraw({ draw: pair.look }))), pair.name.split(', ')[1] || pair.name);
  loadPictureDefinition(hiddenPairShadowPicture(pair));
  clearActivePreset();
  renderSettingsForm(); renderSliders();
  setView('shadow');
  setStatus(`Hidden pair: ${pair.name}. Learning the layout… then compare "Simulated shadow" (lamp on) with "Lamp off".`);
  for (const button of hiddenShapeElements.gallery.querySelectorAll('[data-hidden-pair]')) button.setAttribute('aria-pressed', String(button.dataset.hiddenPair === pair.id));
}

/**
 * Undoes the narrower blocks that a thin look brought (hiddenShape.narrowing = { normal, narrowed }, both holding pegWidthMm and blockDepthMm).
 * A size that differs from the narrowed one was set by hand since, so it stays.
 * shortcut: not saved, so after a page reload a narrowed size counts as the person's own; save it with the settings if that bothers anyone.
 */
function restoreBlockSize() {
  if (!hiddenShape.narrowing) return;
  const { normal, narrowed } = hiddenShape.narrowing;
  for (const key of ['pegWidthMm', 'blockDepthMm']) if (state.settings[key] === narrowed[key]) state.settings[key] = normal[key];
  hiddenShape.narrowing = null;
}

/** Applies look settings that may narrow the blocks, and remembers the `normal` size for restoreBlockSize. */
function applyLookSettings(lookSettings, normal) {
  hiddenShape.narrowing = lookSettings.pegWidthMm ? { normal: { pegWidthMm: normal.pegWidthMm, blockDepthMm: normal.blockDepthMm }, narrowed: lookSettings } : null;
  Object.assign(state.settings, lookSettings);
}

/** Makes a black-on-white canvas the hidden look and switches the look mode on. */
function applyLookCanvas(canvas, lookName) {
  const raster = rasterizePicture(canvas.width, canvas.height, (context, canvasWidth, canvasHeight) => context.drawImage(canvas, 0, 0, canvasWidth, canvasHeight));
  hiddenShape.activePairId = null;
  state.settings.lampOffLookId = LOOK_TOP_VIEW_DOTS_ID;
  const strokeMm = estimateStrokeThicknessMm(canvasDrawFunction(canvas), state.settings.wallImageWidthMm);
  const { lookDensityPercent, lookStrength, lookCellMm } = PAIR_BASE_SETTINGS;   // a bold look after a thin one goes back to the normal fill
  restoreBlockSize();
  applyLookSettings({ lookDensityPercent, lookStrength, lookCellMm, ...settingsForThinStrokes(strokeMm, state.settings) }, state.settings);
  setLookTarget(lookTargetFromRaster(raster), lookName);
  saveSettings(); renderSettingsForm(); renderSliders();
  setStatus(`Hidden look loaded: ${lookName}. Dark parts of it become blocks; it only shows inside the dark part of the shadow picture.`);
  scheduleRegenerate(0);
}

/** Loads any picture file as the hidden look. A photo goes through the picture prep window (cut-out and effects) first. */
function loadLookImageFile(file) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => {
    const photo = document.createElement('canvas');
    photo.width = image.naturalWidth || TEST_PICTURE_WIDTH; photo.height = image.naturalHeight || TEST_PICTURE_HEIGHT;
    const photoContext = photo.getContext('2d');
    photoContext.fillStyle = '#ffffff'; photoContext.fillRect(0, 0, photo.width, photo.height);
    photoContext.drawImage(image, 0, 0);
    URL.revokeObjectURL(url);
    if (typeof openPicturePrep === 'function') {
      openPicturePrep({
        title: 'Prepare the hidden look', sourceCanvas: photo,
        note: 'The dark parts of this picture become the blocks you see with the lamp off. Choose how to find the shape, then add effects.',
        onUse: (canvas, summary) => applyLookCanvas(canvas, `${file.name} (${summary})`),
      });
    } else applyLookCanvas(photo, file.name);
  };
  image.onerror = () => { setStatus('Could not open that file as a picture.', true); URL.revokeObjectURL(url); };
  image.src = url;
}

function clearHiddenLook() {
  hiddenShape.activePairId = null;
  state.settings.lampOffLookId = LOOK_NONE_ID;
  restoreBlockSize();
  setLookTarget(null, null);
  saveSettings(); renderSettingsForm(); renderSliders();
  for (const button of hiddenShapeElements.gallery.querySelectorAll('[data-hidden-pair]')) button.setAttribute('aria-pressed', 'false');
  scheduleRegenerate(0);
}

/** Colour for a look pixel between empty (0) and fully solid or highest (1). */
const lookViewRgb = (shade) => LOOK_VIEW_PAPER_RGB.map((paper, channel) => Math.round(paper + (LOOK_VIEW_SOLID_RGB[channel] - paper) * shade));

/** The "Hidden look" view: the wanted hidden picture (shaded by height for the relief look); the engine then draws the block tops over it. */
function drawLookView(context, canvas) {
  const { lookTarget } = state;
  const shades = lookViewShade(lookTarget, state.settings);
  const offscreen = document.createElement('canvas');
  offscreen.width = lookTarget.widthPx; offscreen.height = lookTarget.heightPx;
  const offscreenContext = offscreen.getContext('2d');
  const image = offscreenContext.createImageData(lookTarget.widthPx, lookTarget.heightPx);
  for (let index = 0; index < shades.length; index++) image.data.set([...lookViewRgb(shades[index]), 255], index * 4);
  offscreenContext.putImageData(image, 0, 0);
  context.imageSmoothingEnabled = true;
  context.drawImage(offscreen, 0, 0, canvas.width, canvas.height);
}

renderHiddenPairGallery();
hiddenShapeElements.gallery.addEventListener('click', (event) => {
  const card = event.target.closest('[data-hidden-pair]');
  if (card) { loadHiddenPair(card.dataset.hiddenPair); elements.wallCanvas.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
});
hiddenShapeElements.lookFileInput.addEventListener('change', () => { const file = hiddenShapeElements.lookFileInput.files[0]; if (file) loadLookImageFile(file); hiddenShapeElements.lookFileInput.value = ''; });
hiddenShapeElements.clearButton.addEventListener('click', clearHiddenLook);
hiddenShapeElements.note.textContent = 'No hidden look loaded.';

/** What may look poor in a pair that was just built (see buildCustomPair), or '' when nothing stands out. */
function pairCaution({ strokeMm, lampClearanceRatio }) {
  if (strokeMm < UNREADABLE_STROKE_MM) return `Made, but the lines of the hidden picture are only about ${Math.round(strokeMm)} mm thick, so parts may be hard to read with the lamp off. A shorter name or a simpler picture reads better.`;
  return lampClearanceRatio < 1 ? 'Made. The lamp sits close to the hidden picture, so a few blocks near it may be out of place.' : '';
}

/* ---------- Describe both pictures (Claude draws them) ---------- */
const promptElements = {
  lookInput: document.getElementById('promptLook'), shadowInput: document.getElementById('promptShadow'),
  makeButton: document.getElementById('promptMakeButton'), note: document.getElementById('promptNote'),
  lookPreview: document.getElementById('promptLookPreview'), shadowPreview: document.getElementById('promptShadowPreview'),
};
const SAMPLE_PROBE_ATTEMPTS = 20, SAMPLE_PROBE_INTERVAL_MS = 250;
let askClaude = null;   // the artifact's ask-Claude function, or null where the page cannot ask

/** Shows a canvas result in a preview canvas. */
function showPreview(canvas, sourceCanvas) {
  canvas.hidden = false;
  canvas.getContext('2d').drawImage(sourceCanvas, 0, 0, canvas.width, canvas.height);
}

async function makePairFromPrompts() {
  const lookDescription = promptElements.lookInput.value.trim(), shadowDescription = promptElements.shadowInput.value.trim();
  if (!lookDescription || !shadowDescription) { promptElements.note.textContent = 'Describe both pictures first.'; return; }
  promptElements.makeButton.disabled = true;
  promptElements.note.textContent = 'Claude is drawing both pictures…';
  try {
    const result = await generatePairFromPrompts(askClaude, shadowDescription, lookDescription, AbortSignal.timeout(PROMPT_TIMEOUT_MS));
    showPreview(promptElements.lookPreview, result.lookCanvas);
    showPreview(promptElements.shadowPreview, result.shadowCanvas);
    loadHiddenPairDefinition(result.pair);
    promptElements.note.textContent = result.wasTrimmed
      ? `Done. Only ${formatPercent(result.rawFit.lookInsideShare)} of the hidden picture fitted inside the shadow, so the rest was trimmed. Try a bigger shadow or a smaller hidden picture.`
      : pairCaution(result) || 'Done. Now learning the block layout; flip between "Simulated shadow" and "Lamp off" above.';
  } catch (error) {
    promptElements.note.textContent = error.message || 'Something went wrong. Try again.';
  }
  promptElements.makeButton.disabled = false;
}

/** The artifact runtime attaches window.claude a little after load; where it never does, the prompt fields stay switched off. */
async function enablePromptPictures() {
  for (let attempt = 0; attempt < SAMPLE_PROBE_ATTEMPTS && !(window.claude && window.claude.use); attempt++) await new Promise((resolve) => setTimeout(resolve, SAMPLE_PROBE_INTERVAL_MS));
  try { if (window.claude && window.claude.use) askClaude = await window.claude.use('sample'); } catch { askClaude = null; }
  if (!askClaude) {
    promptElements.note.textContent = 'Drawing from a description works when this page is opened as a Claude artifact. The pairs above, the face builder and "Use my own picture" work everywhere.';
    return;
  }
  promptElements.makeButton.disabled = false;
  promptElements.note.textContent = 'Claude draws both from your descriptions; it can take half a minute.';
}
promptElements.makeButton.addEventListener('click', makePairFromPrompts);
enablePromptPictures();

/* ---------- A name hidden in a face ---------- */
const nameFaceElements = {
  nameInput: document.getElementById('nameFaceName'), toleranceInput: document.getElementById('nameFaceTolerance'), photoInput: document.getElementById('nameFacePhoto'),
  exampleButton: document.getElementById('nameFaceExample'), mirrorInput: document.getElementById('nameFaceMirror'), makeButton: document.getElementById('nameFaceMake'),
  note: document.getElementById('nameFaceNote'), preview: document.getElementById('nameFacePreview'),
};
const NAME_FACE_PREVIEW_DELAY_MS = 250, NAME_FACE_FIRST_PREVIEW_DELAY_MS = 1200;
const NAME_FACE_NAME_COLOUR = '#ffffff';
const nameFace = { baseDraw: SHADOW_SHAPES.faceProfile, photoImage: null, fit: null, timer: 0 };

/** The silhouette draw function, mirrored when asked. */
function currentFaceDraw() {
  if (!nameFaceElements.mirrorInput.checked) return nameFace.baseDraw;
  return (context) => { context.save(); context.translate(TEST_PICTURE_WIDTH, 0); context.scale(-1, 1); nameFace.baseDraw(context); context.restore(); };
}

/** Fits the name into the silhouette and redraws the preview: black face, white name. */
function refreshNameFacePreview() {
  const name = nameFaceElements.nameInput.value.trim();
  const faceDraw = currentFaceDraw();
  nameFace.fit = name ? fitNameInSilhouette(name, faceDraw) : null;
  paintDrawFunction(nameFaceElements.preview, (context) => { faceDraw(context); if (nameFace.fit) nameFace.fit.draw(context, NAME_FACE_NAME_COLOUR); });
  nameFaceElements.makeButton.disabled = !nameFace.fit;
  nameFaceElements.note.textContent = !name ? 'Type a name.' : nameFace.fit ? '' : 'That name does not fit in this silhouette. Try a shorter name or a bigger head.';
}
const scheduleNameFacePreview = (delay = NAME_FACE_PREVIEW_DELAY_MS) => { clearTimeout(nameFace.timer); nameFace.timer = setTimeout(refreshNameFacePreview, delay); };

/** Cuts the face out of the uploaded photo again (after a new photo or a new tolerance). */
function rebuildFaceFromPhoto() {
  const { canvas, subjectShare } = silhouetteFromPhoto(nameFace.photoImage, { tolerance: Number(nameFaceElements.toleranceInput.value) });
  if (!canvas || subjectShare < NAME_FACE_MIN_SUBJECT_SHARE || subjectShare > NAME_FACE_MAX_SUBJECT_SHARE) {
    nameFaceElements.note.textContent = subjectShare > NAME_FACE_MAX_SUBJECT_SHARE
      ? 'Nearly the whole photo counts as the face. Lower the tolerance, or use a photo with a plainer background.'
      : 'Found almost nothing. Raise the tolerance, or use a photo with a plainer background.';
    if (!canvas) return;
  }
  nameFace.baseDraw = silhouetteDrawFunction(canvas);
  scheduleNameFacePreview(0);
}

function loadFacePhoto(file) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => {
    nameFace.photoImage = image;
    nameFaceElements.toleranceInput.disabled = false;
    rebuildFaceFromPhoto();
  };
  image.onerror = () => { nameFaceElements.note.textContent = 'Could not open that file as a picture.'; URL.revokeObjectURL(url); };
  image.src = url;
}

function makeNameFacePair() {
  if (!nameFace.fit) return;
  const name = nameFaceElements.nameInput.value.trim();
  const built = buildCustomPair({ name: `${name} hidden in a face`, drawShadow: currentFaceDraw(), drawLook: nameFace.fit.draw });
  loadHiddenPairDefinition(built.pair);
  nameFaceElements.note.textContent = pairCaution(built)
    || 'Made. Now learning the block layout; flip between "Simulated shadow" and "Lamp off" above.';
}

nameFaceElements.nameInput.addEventListener('input', () => scheduleNameFacePreview());
nameFaceElements.mirrorInput.addEventListener('change', () => scheduleNameFacePreview(0));
nameFaceElements.toleranceInput.addEventListener('input', () => { if (nameFace.photoImage) { clearTimeout(nameFace.timer); nameFace.timer = setTimeout(rebuildFaceFromPhoto, NAME_FACE_PREVIEW_DELAY_MS); } });
nameFaceElements.photoInput.addEventListener('change', () => { const file = nameFaceElements.photoInput.files[0]; if (file) loadFacePhoto(file); nameFaceElements.photoInput.value = ''; });
nameFaceElements.exampleButton.addEventListener('click', () => { nameFace.baseDraw = SHADOW_SHAPES.faceProfile; nameFace.photoImage = null; nameFaceElements.toleranceInput.disabled = true; scheduleNameFacePreview(0); });
nameFaceElements.makeButton.addEventListener('click', makeNameFacePair);
scheduleNameFacePreview(NAME_FACE_FIRST_PREVIEW_DELAY_MS);
