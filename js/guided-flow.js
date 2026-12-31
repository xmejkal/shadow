/* Guided flow: photo -> frame -> clean -> learn -> pick. One simple path through the tools that already exist.
 *
 *   1. Take or choose a photo (phone camera, webcam, file, or a built-in example)   -> loadImageFile / loadTestPicture (app.js)
 *   2. Choose the part of the picture and rotate it                                 -> picture editor (picture-editor.js)
 *   3. Clean up: photo -> black-and-white wanted shadow                             -> applyPhotoCleanup (app.js)
 *   4. Learn the best settings for THIS picture                                     -> startLearning (learning.js)
 *   5. Pick, name and save one of a few clearly different results                   -> applyLearnedEntry / saveLearnedEntry
 *
 * Loaded after learning.js. It only reads app state and calls the functions above; nothing else calls into it
 * except learning-sources.js, which reads guidedFlow.pictureName.
 */
'use strict';

const GUIDED_PREVIEW_SIDE_PX = 260;
const GUIDED_POLL_INTERVAL_MS = 600;
const GUIDED_ESTIMATE_DELAY_MS = 800;
const WEBCAM_IDEAL_WIDTH_PX = 1920;
const WEBCAM_JPEG_QUALITY = 0.92;
const MASK_DARK_RGB = [27, 28, 31];
const MASK_LIGHT_RGB = [243, 231, 210];
const MOSTLY_DARK_SHARE = 0.5;      // above this the mask probably needs swapping
const ALMOST_EMPTY_SHARE = 0.005;   // below this nothing useful was found
const ROUND_SECONDS_TO = 5;
/* Measured on a desktop over four pictures: real Quick runs took 1.3 to 1.5 times the timed estimate
 * (the search tries costlier setups than the timed ones), plus a few seconds to check the results. */
const ESTIMATE_COST_FACTOR = 1.4;
const ESTIMATE_FIXED_SECONDS = 4;

const guidedFlow = {
  pictureName: '',          // shown in saved names; empty for built-in pictures
  awaitingFrame: false,     // a photo was just loaded: clean it once the crop window closes
  hasCleaned: false,
  lastTarget: null, lastSource: null,
  secondsPerSetup: null, estimateTimer: 0,
  effortId: DEFAULT_EFFORT_ID,
};
const guidedElements = {};
let webcamStream = null;

const guidedCleanName = (fileName) => fileName.replace(/\.[^.]+$/, '').trim().slice(0, 40);

/* ---------- Step 1: getting a picture ---------- */
function loadGuidedFile(file) {
  if (!file) return;
  guidedFlow.awaitingFrame = true;
  guidedFlow.hasCleaned = false;
  loadImageFile(file); // opens the crop window when the picture is ready
}

async function openWebcam() {
  try {
    webcamStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: WEBCAM_IDEAL_WIDTH_PX } }, audio: false });
  } catch {
    setStatus('The camera is not available here. On a phone or iPad use "Take a photo"; otherwise choose a file.', true);
    return;
  }
  guidedElements.webcamVideo.srcObject = webcamStream;
  guidedElements.webcamDialog.hidden = false;
  guidedElements.webcamCapture.focus();
}
function closeWebcam() {
  if (webcamStream) for (const track of webcamStream.getTracks()) track.stop();
  webcamStream = null;
  guidedElements.webcamVideo.srcObject = null;
  guidedElements.webcamDialog.hidden = true;
}
function captureWebcamPhoto() {
  const video = guidedElements.webcamVideo;
  if (!video.videoWidth) return;
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  closeWebcam();
  canvas.toBlob((blob) => {
    if (!blob) { setStatus('Could not take the photo. Try again.', true); return; }
    guidedFlow.pictureName = 'webcam photo';
    loadGuidedFile(new File([blob], 'webcam photo.jpg', { type: 'image/jpeg' }));
  }, 'image/jpeg', WEBCAM_JPEG_QUALITY);
}

/* ---------- Step 3: cleaning ---------- */
function cleanPictureNow() {
  applyPhotoCleanup();
  guidedFlow.hasCleaned = true;
}
/** Runs when the crop window closes after a guided photo: clean it automatically if that is switched on. */
function onFramingFinished() {
  if (!guidedFlow.awaitingFrame) return;
  guidedFlow.awaitingFrame = false;
  if (guidedElements.autoClean.checked) cleanPictureNow();
  refreshGuidedPictures();
}
/** Cleanup settings that leave a ready-made black-and-white shape exactly as it is. */
const SILHOUETTE_CLEANUP_SETTINGS = { autoThreshold: false, darknessThreshold: 0.5, invertImage: false, lightingCorrectionPx: 0, pictureBlurPx: 1, growShrinkPx: 0, removeSpecksPx: 0, fillEnclosedAreas: false };

/** Step 3, photos of people and things: opens the picture prep window on the framed photo. */
function openCutoutWindow() {
  if (typeof openPicturePrep !== 'function') { setStatus('The cut-out window is not available.', true); return; }
  if (!state.originalPicture) { setStatus('Load a picture first.', true); return; }
  openPicturePrep({
    title: 'Cut out the shape for the shadow', sourceCanvas: renderEditedPicture(state.originalPicture, pictureEditor.edits),
    note: 'Black becomes shadow. Choose how to find the shape, then add effects.',
    onUse: useSilhouetteAsPicture,
  });
}
/** Makes a finished black-on-white shape the picture on screen (the wanted shadow). */
function useSilhouetteAsPicture(canvas, summary) {
  Object.assign(state.settings, SILHOUETTE_CLEANUP_SETTINGS);
  saveSettings();
  state.originalPicture = canvas;      // later crops work on the shape, not on the photo
  pictureEditor.edits = NO_EDITS();
  guidedFlow.awaitingFrame = false; guidedFlow.hasCleaned = true;
  applyPictureEdits();
  renderSettingsForm(); renderSliders();
  setView('target');
  setStatus(`Shadow picture ready: ${summary}. Click on the picture to place the lamp, then use the dials, or "Search deeper" for a more thorough search.`);
  refreshGuidedPictures();
}
function swapBlackAndWhite() {
  state.settings.invertImage = !state.settings.invertImage;
  saveSettings();
  renderSettingsForm(); renderSliders();
  rebuildTargetMask();
  setView('target');
  scheduleRegenerate(0);
  refreshGuidedPictures();
}

/* ---------- Picture thumbnails (steps 2 and 3) ---------- */
function drawScaledCanvas(source, canvas) {
  const scale = Math.min(1, GUIDED_PREVIEW_SIDE_PX / Math.max(source.width, source.height));
  canvas.width = Math.max(1, Math.round(source.width * scale)); canvas.height = Math.max(1, Math.round(source.height * scale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
}
/** Draws the wanted-shadow mask (dark = shadow) and returns the share of the picture that is dark. */
function drawMaskThumbnail(target, canvas) {
  const scale = Math.min(1, GUIDED_PREVIEW_SIDE_PX / Math.max(target.widthPx, target.heightPx));
  const width = Math.max(1, Math.round(target.widthPx * scale)), height = Math.max(1, Math.round(target.heightPx * scale));
  canvas.width = width; canvas.height = height;
  const image = canvas.getContext('2d').createImageData(width, height);
  let darkCount = 0;
  for (let y = 0; y < height; y++) {
    const sourceY = Math.min(target.heightPx - 1, Math.floor(y / scale));
    for (let x = 0; x < width; x++) {
      const isDark = target.darkMask[sourceY * target.widthPx + Math.min(target.widthPx - 1, Math.floor(x / scale))] === 1;
      if (isDark) darkCount++;
      image.data.set([...(isDark ? MASK_DARK_RGB : MASK_LIGHT_RGB), 255], (y * width + x) * 4);
    }
  }
  canvas.getContext('2d').putImageData(image, 0, 0);
  return darkCount / (width * height);
}
function describeDarkShare(share) {
  const percent = `${Math.round(share * 100)} % of the picture will be shadow.`;
  if (share > MOSTLY_DARK_SHARE) return `${percent} That is a lot: if the shape is the light part, press "Swap black and white".`;
  if (share < ALMOST_EMPTY_SHARE) return 'Almost nothing counts as shadow. Try "Swap black and white", or crop closer to the drawing.';
  return percent;
}
/** Redraws step 2 and 3 pictures when the picture on screen changed (by any tool). */
function refreshGuidedPictures() {
  if (!state.target || !state.sourceCanvas) return;
  guidedFlow.lastTarget = state.target; guidedFlow.lastSource = state.sourceCanvas;
  drawScaledCanvas(state.sourceCanvas, guidedElements.photoCanvas);
  const darkShare = drawMaskThumbnail(state.target, guidedElements.maskCanvas);
  guidedElements.cleanInfo.textContent = describeDarkShare(darkShare);
  scheduleEffortEstimate();
}
function pollPictureChange() {
  if (state.target !== guidedFlow.lastTarget || state.sourceCanvas !== guidedFlow.lastSource) refreshGuidedPictures();
}

/* ---------- Step 4: learning ---------- */
function secondsToWords(seconds) {
  if (seconds < 1.5 * 60) return `${Math.max(ROUND_SECONDS_TO, Math.round(seconds / ROUND_SECONDS_TO) * ROUND_SECONDS_TO)} s`;
  return `${Math.round(seconds / 60)} min`;
}
function renderEffortButtons() {
  guidedElements.effort.innerHTML = LEARNING_EFFORTS.map((effort) => {
    const seconds = guidedFlow.secondsPerSetup === null ? null : effort.generations * effort.population * guidedFlow.secondsPerSetup * ESTIMATE_COST_FACTOR + ESTIMATE_FIXED_SECONDS;
    return `<button type="button" data-effort="${effort.id}" aria-pressed="${effort.id === guidedFlow.effortId}">${effort.label}${seconds === null ? '' : ` · about ${secondsToWords(seconds)}`}</button>`;
  }).join('');
}
/** Times one setup on this device (about a quarter of a second), so the buttons can say how long each effort takes. */
function scheduleEffortEstimate() {
  clearTimeout(guidedFlow.estimateTimer);
  guidedFlow.estimateTimer = setTimeout(async () => {
    if (learning.isRunning) return;
    const runNumber = guidedFlow.estimateRunNumber = (guidedFlow.estimateRunNumber || 0) + 1;
    let seconds;
    try { seconds = await measureSecondsPerSetup(() => learning.isRunning || runNumber !== guidedFlow.estimateRunNumber); } catch { seconds = null; }
    if (seconds === undefined) return;   // stopped: a learning run started, or a newer estimate took over
    guidedFlow.secondsPerSetup = seconds;
    renderEffortButtons();
  }, GUIDED_ESTIMATE_DELAY_MS);
}
function chooseEffort(effortId) {
  guidedFlow.effortId = effortId;
  setLearningEffort(effortId);
  renderEffortButtons();
}
function startGuidedLearning(keepImproving = false) {
  setLearningEffort(guidedFlow.effortId);
  guidedElements.results.innerHTML = '';
  guidedElements.resultActions.hidden = true;
  startLearning({ sourceId: currentPictureSource.id, keepImproving });
}
function setGuidedLearningButtons() {
  guidedElements.learnButton.disabled = learning.isRunning;
  guidedElements.improveButton.disabled = learning.isRunning;
  guidedElements.stopButton.disabled = !learning.isRunning;
}
function onLearningProgress(detail) {
  guidedElements.progressBar.hidden = detail.attempts === undefined;
  if (detail.attempts !== undefined) {
    guidedElements.progressBar.value = detail.attempts / detail.totalAttempts;
    const timeLeft = detail.secondsLeft === null ? '' : ` · about ${secondsToWords(detail.secondsLeft)} left`;
    guidedElements.progress.textContent = `Setup ${detail.attempts} of ${detail.totalAttempts} · best so far ${formatScore(detail.bestScore)}${timeLeft}`;
  } else guidedElements.progress.textContent = detail.message;
}

/* ---------- Step 5: result cards ---------- */
function renderResultCards() {
  const candidates = learning.candidates;
  const baseline = learning.baselineMatch;
  guidedElements.results.innerHTML = candidates.map((candidate, index) => {
    const match = candidate.checkedMatch ?? candidate.score;
    const comparison = candidate.checkedMatch != null && baseline != null ? ` · ${candidate.checkedMatch >= baseline ? '+' : ''}${((candidate.checkedMatch - baseline) * 100).toFixed(1)} points vs. your settings` : '';
    return `<article class="guided-card" data-candidate="${index}">
      ${candidate.preview ? `<canvas aria-label="Simulated shadow of ${escapeHtml(candidate.description)}"></canvas>` : ''}
      <div class="guided-card-body">
        <p class="guided-card-title"><strong>${formatScore(match)}</strong> match${comparison}</p>${candidate.warnings && candidate.warnings.length ? `<p class="guided-warning">Heads up: ${candidate.warnings.map(escapeHtml).join('; ')}</p>` : ''}
        <label class="guided-name">Name <input type="text" data-candidate-name value="${escapeHtml(candidate.name)}" maxlength="60"></label>
        <div class="btns"><button type="button" class="btn primary small" data-use-candidate>Use this</button><button type="button" class="btn small" data-save-candidate>Save</button></div>
      </div></article>`;
  }).join('');
  candidates.forEach((candidate, index) => {
    const canvas = guidedElements.results.querySelector(`[data-candidate="${index}"] canvas`);
    if (canvas && candidate.preview) drawShadowThumbnail(candidate.preview.simulation, candidate.preview.design, canvas);
  });
  guidedElements.resultActions.hidden = !candidates.length;
  guidedElements.exportButton.hidden = !state.downloads;
}
function onLearningFinished() {
  setGuidedLearningButtons();
  guidedElements.progressBar.hidden = true;
  if (!learning.candidates.length) { guidedElements.progress.textContent = 'Nothing to show yet. Press the button to start.'; return; }
  const best = learning.candidates[0];
  const startNote = learning.baselineMatch != null ? ` Your settings before: ${formatScore(learning.baselineMatch)}.` : '';
  guidedElements.progress.textContent = `${learning.lastRun.wasStopped ? 'Stopped' : 'Done'}: ${learning.lastRun.evaluations} setups tried, best ${formatScore(best.checkedMatch ?? best.score)}.${startNote} The best one was saved automatically.`;
  renderResultCards();
}
function onResultsClick(event) {
  const card = event.target.closest('[data-candidate]');
  if (!card) return;
  const candidate = learning.candidates[Number(card.dataset.candidate)];
  if (!candidate) return;
  if (event.target.closest('[data-use-candidate]')) {
    applyLearnedEntry(candidate, `"${candidate.name}"`);
    for (const other of guidedElements.results.querySelectorAll('.guided-card')) other.classList.toggle('is-in-use', other === card);
  }
  if (event.target.closest('[data-save-candidate]')) {
    const savedName = saveLearnedEntry(candidate, candidate.name);
    const button = event.target.closest('[data-save-candidate]');
    if (savedName) { button.textContent = 'Saved ✓'; setStatus(`Saved "${savedName}" to your setups.`); }
  }
}

/* ---------- Setup ---------- */
function initGuidedFlow() {
  for (const id of ['cameraInput', 'fileInput', 'webcamButton', 'exampleSelect', 'photoCanvas', 'maskCanvas', 'cropButton', 'autoClean', 'cutoutButton', 'cleanButton', 'swapButton', 'cleanInfo',
    'effort', 'learnButton', 'stopButton', 'progressBar', 'progress', 'results', 'resultActions', 'improveButton', 'exportButton', 'webcamDialog', 'webcamVideo', 'webcamCapture', 'webcamCancel']) {
    guidedElements[id] = document.getElementById(`guided-${id}`);
  }
  // Remember the picture's name for saved setups; built-in pictures have none.
  document.addEventListener('change', (event) => {
    const target = event.target;
    if (target.type === 'file' && target.files && target.files[0] && /image/.test(target.accept)) guidedFlow.pictureName = guidedCleanName(target.files[0].name);
    if (target.id === 'testPictureSelect') guidedFlow.pictureName = '';
  }, true);

  for (const input of [guidedElements.cameraInput, guidedElements.fileInput]) {
    input.addEventListener('change', () => { loadGuidedFile(input.files[0]); input.value = ''; });
  }
  guidedElements.exampleSelect.innerHTML = '<option value="">Or try an example…</option>' + TEST_PICTURES.map((picture) => `<option value="${picture.id}">${picture.name}</option>`).join('');
  guidedElements.exampleSelect.addEventListener('change', () => {
    if (!guidedElements.exampleSelect.value) return;
    guidedFlow.pictureName = ''; guidedFlow.awaitingFrame = false;
    loadTestPicture(guidedElements.exampleSelect.value);
    guidedElements.exampleSelect.value = '';
  });
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) guidedElements.webcamButton.hidden = false;
  guidedElements.webcamButton.addEventListener('click', openWebcam);
  guidedElements.webcamCapture.addEventListener('click', captureWebcamPhoto);
  guidedElements.webcamCancel.addEventListener('click', closeWebcam);

  guidedElements.cropButton.addEventListener('click', openPictureEditor);
  guidedElements.cleanButton.addEventListener('click', () => { cleanPictureNow(); refreshGuidedPictures(); });
  guidedElements.cutoutButton.addEventListener('click', openCutoutWindow);
  guidedElements.swapButton.addEventListener('click', swapBlackAndWhite);
  // The crop window closing (applied or cancelled) is the moment to clean a freshly loaded photo.
  new MutationObserver(() => { if (document.getElementById('editor-dialog').hidden) onFramingFinished(); })
    .observe(document.getElementById('editor-dialog'), { attributes: true, attributeFilter: ['hidden'] });

  guidedElements.effort.addEventListener('click', (event) => { const button = event.target.closest('[data-effort]'); if (button) chooseEffort(button.dataset.effort); });
  guidedElements.learnButton.addEventListener('click', () => startGuidedLearning(false));
  guidedElements.improveButton.addEventListener('click', () => startGuidedLearning(true));
  guidedElements.stopButton.addEventListener('click', stopLearning);
  guidedElements.exportButton.addEventListener('click', () => exportSavedSetups());
  guidedElements.results.addEventListener('click', onResultsClick);
  guidedElements.results.addEventListener('input', (event) => {
    if (!event.target.matches('[data-candidate-name]')) return;
    const candidate = learning.candidates[Number(event.target.closest('[data-candidate]').dataset.candidate)];
    if (candidate) candidate.name = event.target.value;
  });
  onLearningEvent('started', setGuidedLearningButtons);
  onLearningEvent('progress', onLearningProgress);
  onLearningEvent('finished', onLearningFinished);

  renderEffortButtons();
  setGuidedLearningButtons();
  refreshGuidedPictures();
  setInterval(pollPictureChange, GUIDED_POLL_INTERVAL_MS);
}

initGuidedFlow();
