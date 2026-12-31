/* Shadow art app: UI, shadow simulation, 3D preview and STL export. Engine-agnostic. */
'use strict';

/* Engine registry: add new engines here (each lives in js/engines/). */
const SHADE_ENGINES = [cylinderStencilEngine, standingBlocksEngine, terrainBoardEngine];
const findEngine = (engineId) => SHADE_ENGINES.find((engine) => engine.id === engineId) || SHADE_ENGINES[0];

/* ------------------------------------------------------------------ *
 * Shadow simulation (engine-agnostic)
 * ------------------------------------------------------------------ */
/**
 * Renders what the surface would show. Quick mode (slider dragging) uses a smaller image
 * and a single point-light sample so it keeps up with the pointer.
 */
function simulateShadow(design, target, isQuick = false, longSideOverridePx = 0) {
  const longSidePx = longSideOverridePx || (isQuick ? QUICK_PREVIEW_LONG_SIDE_PX : SIMULATION_LONG_SIDE_PX);
  const scale = longSidePx / Math.max(target.widthPx, target.heightPx);
  const width = Math.max(1, Math.round(target.widthPx * scale)), height = Math.max(1, Math.round(target.heightPx * scale));
  const ledSamples = isQuick ? [[0, 0]] : makeLedSampleOffsets(design.settings.ledEmitterSizeMm);
  const litFraction = new Float32Array(width * height);
  const brightness = new Float32Array(width * height);
  const { ledPosition, pixelsPerMm } = design;
  const ledDistance = design.settings.ledDistanceMm;
  const referenceDistance = ledDistance; // brightness 1 directly under the lamp
  for (let y = 0; y < height; y++) {
    const wallY = (ledPosition.yPx - (y + 0.5) / scale) / pixelsPerMm;
    for (let x = 0; x < width; x++) {
      const wallX = ((x + 0.5) / scale - ledPosition.xPx) / pixelsPerMm;
      let coverageSum = 0;
      for (const [offsetX, offsetY] of ledSamples) coverageSum += design.engine.shadowCoverageAt(design, wallX, wallY, offsetX, offsetY);
      const lit = 1 - coverageSum / ledSamples.length;
      let falloff = 1;
      if (design.settings.realisticFalloff) {
        const distance = Math.hypot(wallX, wallY, ledDistance);
        falloff = Math.min(1, Math.pow(Math.pow(referenceDistance / distance, 3), 1 / 2.2));
      }
      litFraction[y * width + x] = lit;
      brightness[y * width + x] = lit * falloff;
    }
  }
  return { width, height, scale, litFraction, brightness };
}

/**
 * Compares the simulated shadow with the picture.
 * match: shared shadow / shadow in either (intersection over union, 1 = perfect);
 * missing / extra: shadow the picture wants but doesn't get, and shadow it gets but doesn't want,
 * both as a share of the wanted shadow area.
 */
function compareShadowWithPicture(simulation, target) {
  let shadowInBoth = 0, shadowInEither = 0, wantedShadow = 0, missingShadow = 0, extraShadow = 0;
  for (let y = 0; y < simulation.height; y++) {
    for (let x = 0; x < simulation.width; x++) {
      const wantsShadow = isTargetDarkAt(target, (x + 0.5) / simulation.scale, (y + 0.5) / simulation.scale);
      const hasShadow = simulation.litFraction[y * simulation.width + x] < 0.5;
      if (wantsShadow && hasShadow) shadowInBoth++;
      if (wantsShadow || hasShadow) shadowInEither++;
      if (wantsShadow) wantedShadow++;
      if (wantsShadow && !hasShadow) missingShadow++;
      if (hasShadow && !wantsShadow) extraShadow++;
    }
  }
  return {
    match: shadowInEither ? shadowInBoth / shadowInEither : 0,
    missing: wantedShadow ? missingShadow / wantedShadow : 0,
    extra: wantedShadow ? extraShadow / wantedShadow : 0,
  };
}

/* ------------------------------------------------------------------ *
 * App state and UI
 * ------------------------------------------------------------------ */
const elements = {
  wallCanvas: document.getElementById('wallCanvas'), settingsForm: document.getElementById('settingsForm'),
  status: document.getElementById('status'), stats: document.getElementById('stats'), unrolled: document.getElementById('unrolled'),
  downloadButton: document.getElementById('downloadButton'), downloadNote: document.getElementById('downloadNote'),
  fileInput: document.getElementById('fileInput'), wallLegend: document.getElementById('wallLegend'),
  viewerCanvas: document.getElementById('viewerCanvas'), viewerFig: document.getElementById('viewerFig'),
  viewerNote: document.getElementById('viewerNote'), mapTitle: document.getElementById('mapTitle'),
  mapCaption: document.getElementById('mapCaption'), mapLegend: document.getElementById('mapLegend'),
  limits: document.getElementById('limits'), sliders: document.getElementById('sliders'),
  presetGallery: document.getElementById('presetGallery'),
  testPictureSelect: document.getElementById('testPictureSelect'), setupName: document.getElementById('setupName'),
  savedSetups: document.getElementById('savedSetups'), pictureTestGallery: document.getElementById('pictureTestGallery'),
  pictureTestSummary: document.getElementById('pictureTestSummary'), settingsModeNote: document.getElementById('settingsModeNote'), exportSetupsButton: document.getElementById('exportSetupsButton'),
};
const state = { uiMode: 'simple', settingImpacts: null, sliderOrder: null, resortSlidersPending: true, impactRunToken: 0, impactTimer: 0, isSliderDragging: false, pictureTestRunToken: 0, quickPreviewPending: false, presetRunToken: 0, presetTimer: 0, activePresetId: null, settings: loadSettings(), sourceLuminance: null, target: null, ledPosition: null, design: null, simulation: null, triangles: null, view: 'target', regenerateTimer: 0, downloads: null };

function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}') }; }
  catch { return { ...DEFAULT_SETTINGS }; }
}
function saveSettings() { try { localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(state.settings)); } catch { /* storage unavailable: fine */ } }

function setStatus(message, isError = false) { elements.status.textContent = message; elements.status.classList.toggle('error', isError); }

/** Fields without an `engines` list are shared by every engine. */
const isFieldForEngine = (field, engineId) => !field.engines || field.engines.includes(engineId);
/* ---------- Simple / All settings ---------- */
const UI_MODE_STORAGE_KEY = 'shadow-art:ui-mode';
const GROUPS_OPEN_BY_DEFAULT = ['Engine', 'Picture', 'Lamp', 'Blocks', 'Shade'];
function readUiMode() { try { return localStorage.getItem(UI_MODE_STORAGE_KEY) === 'all' ? 'all' : 'simple'; } catch { return 'simple'; } }
/** In Simple mode only `essential` fields (and the engine choice) are shown. */
const isFieldShown = (field) => isFieldForEngine(field, state.settings.engineId) && (state.uiMode === 'all' || field.essential || field.type === 'engine');
function setUiMode(mode) {
  state.uiMode = mode;
  try { localStorage.setItem(UI_MODE_STORAGE_KEY, mode); } catch { /* fine */ }
  for (const button of document.querySelectorAll('[data-ui-mode]')) button.setAttribute('aria-pressed', String(button.dataset.uiMode === mode));
  renderSettingsForm(); renderSliders();
}
function renderSettingsForm() {
  const visibleFields = SETTINGS_SCHEMA.filter(isFieldShown);
  const groups = [...new Set(visibleFields.map((field) => field.group))];
  elements.settingsForm.innerHTML = groups.map((group) => {
    const fieldsHtml = visibleFields.filter((field) => field.group === group).map(renderField).join('');
    if (state.uiMode === 'simple') return `<fieldset><legend>${group}</legend>${fieldsHtml}</fieldset>`;
    return `<details class="settings-group" ${GROUPS_OPEN_BY_DEFAULT.includes(group) ? 'open' : ''}><summary>${group}</summary>${fieldsHtml}</details>`;
  }).join('');
  const hiddenCount = SETTINGS_SCHEMA.filter((field) => isFieldForEngine(field, state.settings.engineId)).length - visibleFields.length;
  elements.settingsModeNote.innerHTML = state.uiMode === 'simple'
    ? `Showing the essentials. <button type="button" class="link-button" data-ui-mode-link="all">Show all ${hiddenCount ? `(${hiddenCount} more)` : ''}</button>, including photo cleanup and printing details.`
    : 'All settings. Groups fold open and closed.';
}
function renderField(field) {
  const id = `setting-${field.key}`;
  const value = state.settings[field.key];
  if (field.type === 'check') return `<label class="check"><input type="checkbox" id="${id}" data-key="${field.key}" ${value ? 'checked' : ''}>${field.label}</label>`;
  if (field.type === 'select') return `<div class="row"><label for="${id}">${field.label}</label><select id="${id}" data-key="${field.key}">${field.options.map(([optionValue, text]) => `<option value="${optionValue}" ${optionValue === value ? 'selected' : ''}>${text}</option>`).join('')}</select></div>`;
  if (field.type === 'engine') return `<div class="row"><label for="${id}">Shade engine<small>${findEngine(value).description}</small></label><select id="${id}" data-key="${field.key}">${SHADE_ENGINES.map((engine) => `<option value="${engine.id}" ${engine.id === value ? 'selected' : ''}>${engine.label}</option>`).join('')}</select></div>`;
  return `<div class="row"><label for="${id}">${field.label}${field.unit ? ` (${field.unit})` : ''}${field.hint ? `<small>${field.hint}</small>` : ''}</label><input type="number" id="${id}" data-key="${field.key}" value="${value}" min="${field.min}" max="${field.max}" step="${field.step}" inputmode="decimal"></div>`;
}
function onSettingsInput(event) {
  const input = event.target;
  const key = input.dataset.key;
  if (!key) return;
  if (input.type === 'checkbox') state.settings[key] = input.checked;
  else if (input.tagName === 'SELECT') state.settings[key] = input.value;
  else { const number = parseFloat(input.value); if (!Number.isFinite(number)) return; state.settings[key] = number; }
  saveSettings();
  clearActivePreset();
  syncSliderToSetting(key);
  if (key === 'engineId' && event.type === 'change') { requestSliderResort(); renderSettingsForm(); renderSliders(); setView(state.view); }
  if (key === 'darknessThreshold' && state.settings.autoThreshold) { state.settings.autoThreshold = false; syncSliderToSetting('autoThreshold'); }
  if (findField(key)?.affectsPicture) rebuildTargetMask();
  scheduleRegenerate();
}

/* ---------- Loading pictures ---------- */
/** Draws a picture onto a white canvas (longest side <= MAX_IMAGE_SIDE_PX) and returns its luminance. */
function rasterizePicture(width, height, draw) {
  const scale = Math.min(1, MAX_IMAGE_SIDE_PX / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
  draw(context, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const luminance = new Float32Array(canvas.width * canvas.height);
  for (let index = 0; index < luminance.length; index++) luminance[index] = (0.2126 * pixels[index * 4] + 0.7152 * pixels[index * 4 + 1] + 0.0722 * pixels[index * 4 + 2]) / 255;
  return { widthPx: canvas.width, heightPx: canvas.height, luminance, canvas };
}
function loadTargetFromDrawing(width, height, draw) {
  requestSliderResort();
  const raster = rasterizePicture(width, height, draw);
  state.sourceLuminance = raster;
  state.sourceCanvas = raster.canvas;
  state.ledPosition = { xPx: raster.widthPx / 2, yPx: raster.heightPx / 2 };
  elements.wallCanvas.width = raster.widthPx; elements.wallCanvas.height = raster.heightPx;
  rebuildTargetMask();
  setView('target');
  scheduleRegenerate(0);
}
function loadImageFile(file) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => {
    const width = image.naturalWidth || 1000, height = image.naturalHeight || 750;
    try {
      storeOriginalPicture(image, width, height);
      applyPictureEdits();
      openPictureEditor(); // photos usually need trimming: choose the part to keep straight away
      setStatus(`Loaded ${file.name}. Crop or rotate it, then "Use this part". Photo of a drawing? Try "Auto-clean photo" afterwards.`);
    }
    catch { setStatus('Could not read that picture. Try a PNG.', true); }
    URL.revokeObjectURL(url);
  };
  image.onerror = () => { setStatus('Could not open that file as a picture.', true); URL.revokeObjectURL(url); };
  image.src = url;
}

/* ---------- Built-in test pictures (js/test-pictures.js) ---------- */
const testPictureRasterCache = new Map();
/** Draw function scaled from the 1200 x 800 design space to the canvas size. */
const scaledTestPictureDraw = (picture) => (context, width, height) => {
  context.save(); context.scale(width / TEST_PICTURE_WIDTH, height / TEST_PICTURE_HEIGHT);
  picture.draw(context, TEST_PICTURE_WIDTH, TEST_PICTURE_HEIGHT);
  context.restore();
};
function rasterizeTestPicture(picture) {
  if (!testPictureRasterCache.has(picture.id)) testPictureRasterCache.set(picture.id, rasterizePicture(TEST_PICTURE_WIDTH, TEST_PICTURE_HEIGHT, scaledTestPictureDraw(picture)));
  return testPictureRasterCache.get(picture.id);
}
function renderTestPictureSelect() {
  const groups = [...new Set(TEST_PICTURES.map((picture) => picture.group))];
  elements.testPictureSelect.innerHTML = '<option value="">Test pictures…</option>' + groups.map((group) =>
    `<optgroup label="${group}">${TEST_PICTURES.filter((picture) => picture.group === group).map((picture) => `<option value="${picture.id}">${picture.name}</option>`).join('')}</optgroup>`).join('');
}
function requestSliderResort() { state.resortSlidersPending = true; state.sliderOrder = null; state.settingImpacts = null; if (typeof resetPreviewTools === 'function') resetPreviewTools(); }
function loadTestPicture(pictureId) {
  const picture = TEST_PICTURES.find((candidate) => candidate.id === pictureId);
  if (picture) loadPictureDefinition(picture);
}
/** Loads a picture object { id, name, ledAt, draw } as the wanted shadow (built-in test pictures and hidden pairs). */
function loadPictureDefinition(picture) {
  const pictureId = picture.id;
  requestSliderResort();
  const raster = rasterizeTestPicture(picture);
  state.sourceLuminance = raster;
  state.sourceCanvas = raster.canvas;
  state.originalPicture = raster.canvas; // test pictures can be cropped and rotated too
  if (typeof pictureEditor !== 'undefined') pictureEditor.edits = NO_EDITS();
  elements.wallCanvas.width = raster.widthPx; elements.wallCanvas.height = raster.heightPx;
  state.ledPosition = { xPx: raster.widthPx * picture.ledAt[0], yPx: raster.heightPx * picture.ledAt[1] };
  elements.testPictureSelect.value = pictureId;
  rebuildTargetMask();
  setView('target');
  setStatus(`Test picture: ${picture.name}.`);
  scheduleRegenerate(0);
}

/** Re-runs the picture cleanup pipeline (js/picture-cleanup.js) into the wanted-shadow mask. */
function rebuildTargetMask() {
  const source = state.sourceLuminance;
  if (!source) return;
  const { darkMask, thresholdUsed } = buildDarkMask(source, state.settings);
  state.target = { widthPx: source.widthPx, heightPx: source.heightPx, darkMask, lookTarget: state.lookTarget || null };
  if (state.settings.autoThreshold) {
    // Show the automatically chosen threshold on the slider and number box.
    state.settings.darknessThreshold = Math.round(thresholdUsed * 100) / 100;
    syncSliderToSetting('darknessThreshold');
    const numberInput = document.getElementById('setting-darknessThreshold');
    if (numberInput) numberInput.value = state.settings.darknessThreshold;
  }
}

/** One-click settings that usually rescue a phone photo of a marker drawing. */
const PHOTO_CLEANUP_SETTINGS = { autoThreshold: true, lightingCorrectionPx: 60, pictureBlurPx: 1, removeSpecksPx: 8, growShrinkPx: 1 };
function applyPhotoCleanup() {
  Object.assign(state.settings, PHOTO_CLEANUP_SETTINGS);
  saveSettings();
  renderSettingsForm(); renderSliders();
  rebuildTargetMask();
  setView('target');
  setStatus('Photo cleanup applied: lighting evened out, threshold picked automatically, specks removed. Fine-tune with the sliders.');
  scheduleRegenerate(0);
}
/* ---------- Generating ---------- */
function scheduleRegenerate(delay = REGENERATE_DEBOUNCE_MS) {
  clearTimeout(state.regenerateTimer);
  drawWall();
  state.regenerateTimer = setTimeout(regenerate, delay);
}
/* Background and drag-time plans must stay fast: scattered placement is capped to a few learning steps there
 * (a full run can take many seconds), and the hidden look is left out of the background measurements. */
const BACKGROUND_MAX_LEARNING_STEPS = 1500;
const cappedLearningSettings = (settings) => ({ ...settings, learningSteps: Math.min(settings.learningSteps, BACKGROUND_MAX_LEARNING_STEPS) });
const backgroundSettings = (settings) => ({ ...cappedLearningSettings(settings), lampOffLookId: LOOK_NONE_ID });

/** Fast preview while a slider moves: plan + small simulation, no mesh. */
function runQuickPreview() {
  state.quickPreviewPending = false;
  if (!state.target) return;
  regenerateRunNumber++;   // a full calculation still running is out of date now
  try {
    const engine = findEngine(state.settings.engineId);
    const design = engine.plan(cappedLearningSettings(state.settings), state.target, state.ledPosition);
    state.design = design;
    state.simulation = simulateShadow(design, state.target, true);
    state.triangles = null;
    engine.drawMap(design, elements.unrolled);
    renderStats(design);
    drawWall();
    setStatus('Previewing… let go for the full result.');
  } catch (error) {
    state.design = null; state.simulation = null; state.triangles = null;
    drawWall(); renderStats(null);
    setStatus(error.message || String(error), true);
  }
  updateDownloadButton();
}
function scheduleQuickPreview() {
  clearTimeout(state.regenerateTimer);
  if (state.quickPreviewPending) return;
  state.quickPreviewPending = true;
  requestAnimationFrame(runQuickPreview);
}

/* Each full calculation gets a number; a newer calculation or a quick preview makes older ones stop (they resolve to null). */
let regenerateRunNumber = 0;
const LEARNING_STATUS_PERCENT_STEP = 2;   // the status line only changes every few percent, so it stays calm
/** The design for the current settings. Engines with planSteps run in slices (the page stays usable); others block briefly. Resolves to null if replaced. */
async function planForCurrentSettings(engine, runNumber) {
  if (typeof engine.planSteps !== 'function') return engine.plan(state.settings, state.target, state.ledPosition);
  let shownPercent = -LEARNING_STATUS_PERCENT_STEP;
  return SlicedRun.runInSlices(engine.planSteps(state.settings, state.target, state.ledPosition), {
    isCancelled: () => runNumber !== regenerateRunNumber,
    onProgress: ({ progress, label }) => {
      const percent = Math.round(progress * 100);
      if (percent - shownPercent < LEARNING_STATUS_PERCENT_STEP) return;
      shownPercent = percent;
      setStatus(`Calculating (${label.toLowerCase()})… ${percent} %`);
    },
  });
}
function regenerate() {
  if (!state.target) return;
  const runNumber = ++regenerateRunNumber;
  setStatus('Calculating…');
  requestAnimationFrame(() => setTimeout(async () => {
    try {
      const engine = findEngine(state.settings.engineId);
      const design = await planForCurrentSettings(engine, runNumber);
      if (design === null || runNumber !== regenerateRunNumber) return;   // a newer calculation took over
      state.design = design;
      state.simulation = simulateShadow(design, state.target, false, typeof fullSimulationLongSide === 'function' ? fullSimulationLongSide() : 0);
      state.triangles = engine.buildTriangles(design);
      engine.drawMap(design, elements.unrolled);
      elements.mapTitle.textContent = engine.mapInfo.title;
      elements.mapCaption.textContent = engine.mapInfo.caption;
      elements.mapLegend.innerHTML = engine.mapInfo.legendHtml;
      elements.viewerNote.textContent = engine.viewNote;
      elements.limits.innerHTML = engine.limitsHtml;
      renderStats(design);
      updateViewer(state.triangles, design);
      drawWall();
      const islandHint = state.settings.islandMode === 'show' && design.islandCount ? ` ${design.islandCount} floating island${design.islandCount > 1 ? 's' : ''} (red in the stencil): under Printing, remove them or add a backing skin.` : '';
      setStatus(`Done: ${(state.triangles.length / 9).toLocaleString()} triangles.${islandHint}`);
      schedulePresetPreviews();
      scheduleImpactMeasurement();
      if (typeof recordSettingsHistory === 'function') recordSettingsHistory();
    } catch (error) {
      if (runNumber !== regenerateRunNumber) return;   // an out-of-date calculation failed; the newer one decides what is shown
      state.design = null; state.simulation = null; state.triangles = null;
      drawWall(); renderStats(null);
      setStatus(error.message || String(error), true);
    }
    updateDownloadButton();
  }, 0));
}
function describeShadowComparison(comparison) {
  return [
    { label: 'Match with picture', value: formatPercent(comparison.match) },
    { label: 'Shadow missing', value: formatPercent(comparison.missing), isWarning: comparison.missing > 0.15 },
    { label: 'Extra shadow', value: formatPercent(comparison.extra), isWarning: comparison.extra > 0.15 },
  ];
}
function renderStats(design) {
  if (!design) { elements.stats.innerHTML = ''; return; }
  const triangleCount = state.triangles ? state.triangles.length / 9 : null;
  const rows = [
    ...(state.simulation ? describeShadowComparison(state.lastComparison = compareShadowWithPicture(state.simulation, state.target)) : []),
    ...design.engine.summarize(design),
    { label: 'Triangles', value: triangleCount === null ? 'updating…' : triangleCount.toLocaleString() },
    { label: 'STL size', value: triangleCount === null ? 'updating…' : `${((84 + triangleCount * 50) / 1048576).toFixed(1)} MB` }];
  elements.stats.innerHTML = rows.map((row) => `<div><dt>${row.label}</dt><dd class="${row.isWarning ? 'bad' : ''}">${row.value}</dd></div>`).join('');
}


/* ---------- Live sliders under the wall preview ---------- */
/** Formats a setting for the slider readout, e.g. "120 mm" or "0.45". */
function formatSettingValue(field, value) {
  if (field.formatValue) return field.formatValue(Number(value));
  if (field.type === 'select') return (field.options.find(([optionValue]) => optionValue === value) || [value, String(value)])[1];
  const decimals = field.step >= 1 ? 0 : field.step >= 0.1 ? 1 : 2;
  return `${Number(value).toFixed(decimals)}${field.unit ? ` ${field.unit}` : ''}`;
}
const findField = (key) => SETTINGS_SCHEMA.find((candidate) => candidate.key === key);

/* ---------- Setting impact: how much each slider changes the shadow right now ---------- */
const IMPACT_SIMULATION_LONG_SIDE_PX = 120;
const IMPACT_NUDGE_SHARE = 0.2;     // nudge each setting by 20 % of its slider range, both ways
const IMPACT_REFRESH_DELAY_MS = 900;

/** Dropdowns and switches first, then sliders by measured impact (largest first). */
function orderByImpact(fields) {
  const impact = (field) => (state.settingImpacts && field.key in state.settingImpacts ? state.settingImpacts[field.key] : -1);
  const categorical = fields.filter((field) => field.type === 'check' || field.type === 'select');
  const numeric = fields.filter((field) => !categorical.includes(field));
  if (state.sliderOrder) numeric.sort((first, second) => state.sliderOrder.indexOf(first.key) - state.sliderOrder.indexOf(second.key));
  else numeric.sort((first, second) => impact(second) - impact(first));
  return [...categorical, ...numeric];
}
function impactBarPercent(key) {
  if (!state.settingImpacts || !(key in state.settingImpacts)) return 0;
  const largest = Math.max(1e-6, ...Object.values(state.settingImpacts));
  return Math.round(Math.max(3, 100 * state.settingImpacts[key] / largest));
}
function countShadowPixels(simulation) { let count = 0; for (const lit of simulation.litFraction) if (lit < 0.5) count++; return count; }
function countChangedShadowPixels(first, second) { let count = 0; for (let index = 0; index < first.litFraction.length; index++) if ((first.litFraction[index] < 0.5) !== (second.litFraction[index] < 0.5)) count++; return count; }

function scheduleImpactMeasurement() {
  clearTimeout(state.impactTimer);
  state.impactTimer = setTimeout(measureSettingImpacts, IMPACT_REFRESH_DELAY_MS);
}
/** Nudges every slider setting of the current engine and measures how much of the shadow changes. One setting per tick. */
function measureSettingImpacts() {
  if (!state.target || !state.design) return;
  const runToken = ++state.impactRunToken;
  const engine = findEngine(state.settings.engineId);
  const baseSettings = backgroundSettings(state.settings), target = state.target, ledPosition = state.ledPosition;
  const simulate = (settings) => simulateShadow(engine.plan(settings, target, ledPosition), target, true, IMPACT_SIMULATION_LONG_SIDE_PX);
  let baseline;
  try { baseline = simulate(baseSettings); } catch { return; }
  const shadowArea = Math.max(1, countShadowPixels(baseline));
  // LED size only blurs edges; the quick point-light preview can't see that, so it gets no bar.
  const fields = SETTINGS_SCHEMA.filter((field) => field.slider && !field.affectsPicture && !field.impactNotMeasured && isFieldForEngine(field, engine.id));
  const impacts = {};
  const measureNext = (fieldIndex) => {
    if (runToken !== state.impactRunToken) return;
    if (fieldIndex >= fields.length) { finishImpactMeasurement(impacts); return; }
    const field = fields[fieldIndex];
    const [minimum, maximum] = field.slider;
    const nudge = (maximum - minimum) * IMPACT_NUDGE_SHARE;
    let largestChange = 0;
    for (const direction of [-1, 1]) {
      const value = Math.min(maximum, Math.max(minimum, Math.round((baseSettings[field.key] + direction * nudge) / field.step) * field.step));
      if (value === baseSettings[field.key]) continue;
      try { largestChange = Math.max(largestChange, countChangedShadowPixels(baseline, simulate({ ...baseSettings, [field.key]: value })) / shadowArea); }
      catch { largestChange = Math.max(largestChange, 1); } // the nudge breaks the design: that is a big impact
    }
    impacts[field.key] = largestChange;
    setTimeout(() => measureNext(fieldIndex + 1), 0);
  };
  measureNext(0);
}
function finishImpactMeasurement(impacts) {
  state.settingImpacts = impacts;
  if (state.resortSlidersPending && !state.isSliderDragging) {
    state.sliderOrder = null; // re-sort once per engine or picture, so sliders don't jump around while tuning
    const numericKeys = Object.keys(impacts).sort((first, second) => impacts[second] - impacts[first]);
    state.sliderOrder = numericKeys.concat(SETTINGS_SCHEMA.filter((field) => field.slider && !(field.key in impacts)).map((field) => field.key));
    state.resortSlidersPending = false;
    renderSliders();
    return;
  }
  for (const key of Object.keys(impacts)) {
    const bar = document.getElementById(`impact-${key}`);
    if (bar) bar.style.width = `${impactBarPercent(key)}%`;
  }
  const footerText = elements.sliders.querySelector('.sliders-footer span');
  if (footerText) footerText.textContent = 'Sorted by how much each one changes your shadow right now (orange bar).';
}
function renderSliders() {
  if (typeof renderLearningOptions === 'function' && !learning.isRunning) renderLearningOptions();
  const allPanelFields = SETTINGS_SCHEMA.filter((field) => (field.slider || field.panel) && isFieldForEngine(field, state.settings.engineId));
  const panelFields = orderByImpact(allPanelFields.filter(isFieldShown));
  const hiddenCount = allPanelFields.length - panelFields.length;
  const footer = `<div class="sliders-footer"><span>${state.settingImpacts ? 'Sorted by how much each one changes your shadow right now (orange bar).' : 'Measuring how much each setting changes your shadow…'}</span>` +
    (hiddenCount ? `<button type="button" class="link-button" data-ui-mode-link="all">Show ${hiddenCount} more controls</button>` : state.uiMode === 'all' ? '<button type="button" class="link-button" data-ui-mode-link="simple">Show only the essentials</button>' : '') + '</div>';
  elements.sliders.innerHTML = panelFields.map((field) => {
    if (field.type === 'check') return `<label class="slider slider-check"><input type="checkbox" id="slider-${field.key}" data-key="${field.key}" ${state.settings[field.key] ? 'checked' : ''}><span>${field.label}</span></label>`;
    if (field.type === 'select') return `<label class="slider"><span>${field.label}</span><select id="slider-${field.key}" data-key="${field.key}">${field.options.map(([optionValue, text]) => `<option value="${optionValue}" ${optionValue === state.settings[field.key] ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;
    const [sliderMin, sliderMax] = field.slider;
    const value = Math.min(sliderMax, Math.max(sliderMin, state.settings[field.key]));
    const impactBar = field.affectsPicture || field.impactNotMeasured ? '' : `<span class="impact"><i id="impact-${field.key}" style="width:${impactBarPercent(field.key)}%"></i></span>`;
    return `<label class="slider"><span>${field.label}<output id="slider-output-${field.key}">${formatSettingValue(field, state.settings[field.key])}</output></span>${impactBar}` +
      `<input type="range" id="slider-${field.key}" data-key="${field.key}" min="${sliderMin}" max="${sliderMax}" step="${field.step}" value="${value}"></label>`;
  }).join('') + footer;
}
function syncSliderToSetting(key) {
  if (typeof renderLearningOptions === 'function' && !learning.isRunning) renderLearningOptions();
  const field = findField(key);
  const slider = document.getElementById(`slider-${key}`);
  if (!field || !slider) return;
  if (field.type === 'check') { slider.checked = Boolean(state.settings[key]); return; }
  slider.value = state.settings[key];
  if (field.type === 'select') return;
  document.getElementById(`slider-output-${key}`).textContent = formatSettingValue(field, state.settings[key]);
}
function onSliderInput(event) {
  const key = event.target.dataset.key;
  if (!key) return;
  const field = findField(key);
  const formInput = document.getElementById(`setting-${key}`);
  if (field.type === 'check' || field.type === 'select') {
    if (event.type !== 'change') return;
    state.settings[key] = field.type === 'check' ? event.target.checked : event.target.value;
    if (formInput) { if (field.type === 'check') formInput.checked = state.settings[key]; else formInput.value = state.settings[key]; }
  } else {
    state.settings[key] = parseFloat(event.target.value);
    document.getElementById(`slider-output-${key}`).textContent = formatSettingValue(field, state.settings[key]);
    if (formInput) formInput.value = state.settings[key];
  }
  if (key === 'darknessThreshold' && state.settings.autoThreshold) { state.settings.autoThreshold = false; syncSliderToSetting('autoThreshold'); const box = document.getElementById('setting-autoThreshold'); if (box) box.checked = false; }
  if (field.affectsPicture) { rebuildTargetMask(); if (state.view === 'target' || state.view === 'original') { drawWall(); } }
  if (state.view === 'target' && !field.affectsPicture) setView('shadow'); // sliding is about seeing the shadow change
  if (event.type === 'change') { saveSettings(); clearActivePreset(); scheduleRegenerate(0); }
  else scheduleQuickPreview();
}


/* ---------- Suggested versions (preset gallery) ---------- */
const PRESET_THUMBNAIL_LONG_SIDE_PX = 220;
const PRESET_REFRESH_DELAY_MS = 600;

function renderPresetGallery() {
  elements.presetGallery.innerHTML = SHADE_PRESETS.map((preset) => `
    <button type="button" class="preset" data-preset="${preset.id}" aria-pressed="${preset.id === state.activePresetId}">
      <canvas id="preset-canvas-${preset.id}" width="220" height="147"></canvas>
      <span class="preset-name">${preset.name}</span>
      <span class="preset-engine">${findEngine(preset.engineId).label}</span>
      <span class="preset-description">${preset.description}</span>
      <span class="preset-facts" id="preset-facts-${preset.id}">Working…</span>
    </button>`).join('');
}

/** Settings a preset would produce: current settings with the preset's keys on top. */
const settingsForPreset = (preset) => ({ ...state.settings, ...preset.settings, engineId: preset.engineId });

function schedulePresetPreviews() {
  clearTimeout(state.presetTimer);
  state.presetTimer = setTimeout(computePresetPreviews, PRESET_REFRESH_DELAY_MS);
}

/** Computes one preset per frame so the page stays responsive; a newer run cancels an older one. */
function computePresetPreviews() {
  if (!state.target) return;
  const runToken = ++state.presetRunToken;
  const results = [];
  const computeNext = (presetIndex) => {
    if (runToken !== state.presetRunToken) return;
    if (presetIndex >= SHADE_PRESETS.length) { markBestPreset(results); return; }
    const preset = SHADE_PRESETS[presetIndex];
    const factsElement = document.getElementById(`preset-facts-${preset.id}`);
    try {
      const engine = findEngine(preset.engineId);
      const design = engine.plan(backgroundSettings(settingsForPreset(preset)), state.target, state.ledPosition);
      const simulation = simulateShadow(design, state.target, true, PRESET_THUMBNAIL_LONG_SIDE_PX);
      const { match } = compareShadowWithPicture(simulation, state.target);
      results.push({ presetId: preset.id, match });
      drawShadowThumbnail(simulation, design, document.getElementById(`preset-canvas-${preset.id}`));
      factsElement.textContent = `${Math.round(match * 100)} % match · ${engine.previewFacts(design)}`;
      factsElement.classList.remove('bad');
    } catch (error) {
      factsElement.textContent = `Not possible here: ${error.message}`;
      factsElement.classList.add('bad');
    }
    setTimeout(() => computeNext(presetIndex + 1), 0);
  };
  computeNext(0);
}

function markBestPreset(results) {
  for (const badge of elements.presetGallery.querySelectorAll('.preset-badge')) badge.remove();
  if (!results.length) return;
  const best = results.reduce((top, result) => (result.match > top.match ? result : top));
  const card = elements.presetGallery.querySelector(`[data-preset="${best.presetId}"]`);
  if (card) card.insertAdjacentHTML('afterbegin', '<span class="preset-badge">Best match</span>');
}

function drawShadowThumbnail(simulation, design, canvas) {
  canvas.width = simulation.width; canvas.height = simulation.height;
  const context = canvas.getContext('2d');
  const image = context.createImageData(simulation.width, simulation.height);
  for (let index = 0; index < simulation.brightness.length; index++) {
    const light = simulation.brightness[index];
    image.data.set([...WALL_SHADOW_RGB.map((dark, channel) => dark + (WALL_LIT_RGB[channel] - dark) * light), 255], index * 4);
  }
  context.putImageData(image, 0, 0);
  context.fillStyle = '#ffb54a'; context.strokeStyle = '#1b1300';
  context.beginPath(); context.arc(design.ledPosition.xPx * simulation.scale, design.ledPosition.yPx * simulation.scale, 4, 0, 2 * Math.PI); context.fill(); context.stroke();
}

function clearActivePreset() {
  if (!state.activePresetId) return;
  state.activePresetId = null;
  for (const card of elements.presetGallery.querySelectorAll('.preset')) card.setAttribute('aria-pressed', 'false');
}

function applyPreset(presetId) {
  const preset = SHADE_PRESETS.find((candidate) => candidate.id === presetId);
  if (!preset) return;
  state.settings = settingsForPreset(preset);
  state.activePresetId = presetId;
  saveSettings();
  for (const card of elements.presetGallery.querySelectorAll('.preset')) card.setAttribute('aria-pressed', String(card.dataset.preset === presetId));
  renderSettingsForm(); renderSliders();
  setView('shadow');
  setStatus(`Applied "${preset.name}". Tweak it with the sliders.`);
  scheduleRegenerate(0);
}


/* ---------- Saved setups (this browser) ---------- */
const SAVED_SETUPS_STORAGE_KEY = 'shadow-art:saved-setups';
function readSavedSetups() {
  try { const parsed = JSON.parse(localStorage.getItem(SAVED_SETUPS_STORAGE_KEY) || '[]'); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}
function writeSavedSetups(setups) {
  try { localStorage.setItem(SAVED_SETUPS_STORAGE_KEY, JSON.stringify(setups)); return true; }
  catch { setStatus('This browser would not let the page save. Use "Export all" to keep your setups in a file.', true); return false; }
}
function renderSavedSetups() {
  const setups = readSavedSetups();
  elements.savedSetups.innerHTML = setups.length
    ? setups.map((setup, index) => `<li><span>${escapeHtml(setup.name)}<small>${escapeHtml(findEngine(setup.settings.engineId).label)}</small></span>` +
        `<button type="button" class="btn small" data-load-setup="${index}">Load</button><button type="button" class="btn small" data-delete-setup="${index}" aria-label="Delete ${escapeHtml(setup.name)}">Delete</button></li>`).join('')
    : '<li class="empty">Nothing saved yet. Name your current settings and press Save.</li>';
}
function saveCurrentSetup() {
  const name = elements.setupName.value.trim() || `Setup ${new Date().toLocaleString()}`;
  const setups = readSavedSetups().filter((setup) => setup.name !== name);
  setups.unshift({ name, settings: { ...state.settings }, savedAt: new Date().toISOString() });
  if (writeSavedSetups(setups)) { elements.setupName.value = ''; renderSavedSetups(); setStatus(`Saved "${name}".`); }
}
function loadSavedSetup(index) {
  const setup = readSavedSetups()[index];
  if (!setup) return;
  state.settings = { ...DEFAULT_SETTINGS, ...setup.settings };
  saveSettings(); clearActivePreset();
  renderSettingsForm(); renderSliders();
  rebuildTargetMask();
  setStatus(`Loaded "${setup.name}".`);
  scheduleRegenerate(0);
}
function deleteSavedSetup(index) {
  const setups = readSavedSetups();
  const [removed] = setups.splice(index, 1);
  if (removed && writeSavedSetups(setups)) { renderSavedSetups(); setStatus(`Deleted "${removed.name}".`); }
}
async function exportSavedSetups() {
  if (!state.downloads) return;
  const setups = readSavedSetups();
  const payload = JSON.stringify({ format: 'shadow-art-setups', version: 1, setups: setups.length ? setups : [{ name: 'Current settings', settings: state.settings }] }, null, 2);
  try { await state.downloads.save({ filename: 'shadow-art-setups.json', data: payload }); setStatus('Setups exported.'); }
  catch (error) { if (error && error.code !== 'declined') setStatus('Export is not available in this view.', true); }
}
function importSavedSetups(file) {
  file.text().then((text) => {
    const parsed = JSON.parse(text);
    const incoming = (parsed.setups || []).filter((setup) => setup && typeof setup.name === 'string' && setup.settings && typeof setup.settings === 'object');
    if (!incoming.length) throw new Error('no setups');
    const byName = new Map(readSavedSetups().map((setup) => [setup.name, setup]));
    for (const setup of incoming) byName.set(setup.name, { name: setup.name, settings: setup.settings, savedAt: setup.savedAt || new Date().toISOString() });
    if (writeSavedSetups([...byName.values()])) { renderSavedSetups(); setStatus(`Imported ${incoming.length} setup${incoming.length > 1 ? 's' : ''}.`); }
  }).catch(() => setStatus('That file does not look like exported shadow-art setups.', true));
}

/* ---------- Try the current settings on every test picture ---------- */
function renderPictureTestGallery() {
  elements.pictureTestGallery.innerHTML = TEST_PICTURES.map((picture) => `
    <button type="button" class="preset" data-test-picture="${picture.id}">
      <canvas id="picture-test-canvas-${picture.id}" width="220" height="147"></canvas>
      <span class="preset-name">${picture.name}</span>
      <span class="preset-engine">${picture.group}</span>
      <span class="preset-facts" id="picture-test-facts-${picture.id}">Not run yet</span>
    </button>`).join('');
}
/** Runs the current settings on each test picture, one per frame, and fills in thumbnails and scores. */
function runSettingsOnAllTestPictures() {
  const runToken = ++state.pictureTestRunToken;
  const engine = findEngine(state.settings.engineId);
  const scores = [];
  elements.pictureTestSummary.textContent = `Running ${engine.label} on ${TEST_PICTURES.length} pictures…`;
  const runNext = (pictureIndex) => {
    if (runToken !== state.pictureTestRunToken) return;
    if (pictureIndex >= TEST_PICTURES.length) {
      const average = scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : 0;
      elements.pictureTestSummary.textContent = `Average match ${Math.round(average * 100)} % over ${scores.length} of ${TEST_PICTURES.length} pictures with these settings. Click a picture to open it.`;
      return;
    }
    const picture = TEST_PICTURES[pictureIndex];
    const facts = document.getElementById(`picture-test-facts-${picture.id}`);
    try {
      const raster = rasterizeTestPicture(picture);
      const target = { widthPx: raster.widthPx, heightPx: raster.heightPx, darkMask: buildDarkMask(raster, state.settings).darkMask };
      const ledPosition = { xPx: raster.widthPx * picture.ledAt[0], yPx: raster.heightPx * picture.ledAt[1] };
      const design = engine.plan(state.settings, target, ledPosition);
      const simulation = simulateShadow(design, target, true, PRESET_THUMBNAIL_LONG_SIDE_PX);
      const comparison = compareShadowWithPicture(simulation, target);
      scores.push(comparison.match);
      drawShadowThumbnail(simulation, design, document.getElementById(`picture-test-canvas-${picture.id}`));
      facts.textContent = `${Math.round(comparison.match * 100)} % match · ${Math.round(comparison.missing * 100)} % missing · ${Math.round(comparison.extra * 100)} % extra`;
      facts.classList.remove('bad');
    } catch (error) {
      facts.textContent = `Not possible: ${error.message}`;
      facts.classList.add('bad');
    }
    setTimeout(() => runNext(pictureIndex + 1), 0);
  };
  runNext(0);
}

/* ---------- Wall canvas ---------- */
function setView(view) {
  state.view = view;
  for (const button of document.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  const legends = {
    target: findEngine(state.settings.engineId).targetLegendHtml,
    original: '<span>The picture as loaded, before cleanup. Compare with "Wanted shadow" while using the photo cleanup sliders.</span>',
    shadow: '<span>Predicted shadow. Change it in "Shape the result".</span>',
    diff: `<span><i style="background:rgb(${MISSING_SHADOW_RGB})"></i>shadow missing</span><span><i style="background:rgb(${EXTRA_SHADOW_RGB})"></i>extra shadow</span>`,
    look: '<span>The hidden picture the blocks should draw with the lamp off. Block tops are drawn over it, so you can see how well they follow it.</span>',
    daylight: `<span>The piece with the lamp off.</span>` +
      `<label class="inline-control">Lighting <select id="daylightLighting" aria-label="Kind of light in the lamp-off view">${DAYLIGHT_LIGHTING_STRATEGIES.map((strategy) => `<option value="${strategy.id}" ${strategy.id === daylightView.lightingId ? 'selected' : ''}>${strategy.label}</option>`).join('')}</select></label>` +
      `<label class="inline-control">Light from <input type="range" id="daylightAngle" min="0" max="355" step="5" value="${daylightView.sunAngleDeg}" aria-label="Direction of the daylight"></label>` +
      `<label class="inline-control"><input type="checkbox" id="daylightTilt" ${daylightView.isTilted ? 'checked' : ''}> Tilted view</label>`,
  };
  elements.wallLegend.innerHTML = legends[view];
  drawWall();
}
function drawWall() {
  const canvas = elements.wallCanvas, context = canvas.getContext('2d');
  context.fillStyle = `rgb(${WALL_LIT_RGB})`; context.fillRect(0, 0, canvas.width, canvas.height);
  if (!state.target) return;
  const { target, simulation, design } = state;
  if (state.view === 'daylight') {
    drawDaylightView(context, canvas);
    updateDockStatus();
    return; // the lamp is off: no LED marker or engine overlays
  }
  if (state.view === 'look' && typeof drawLookView === 'function' && state.lookTarget) {
    drawLookView(context, canvas);
  } else if (state.view === 'original' && state.sourceCanvas) {
    context.drawImage(state.sourceCanvas, 0, 0, canvas.width, canvas.height);
  } else if (state.view === 'target' || state.view === 'original' || !simulation) {
    const image = context.createImageData(target.widthPx, target.heightPx);
    for (let index = 0; index < target.darkMask.length; index++) {
      const rgb = target.darkMask[index] ? WALL_SHADOW_RGB : WALL_LIT_RGB;
      image.data.set([rgb[0], rgb[1], rgb[2], 255], index * 4);
    }
    context.putImageData(image, 0, 0);
  } else {
    const offscreen = document.createElement('canvas');
    offscreen.width = simulation.width; offscreen.height = simulation.height;
    const offscreenContext = offscreen.getContext('2d');
    const image = offscreenContext.createImageData(simulation.width, simulation.height);
    for (let y = 0; y < simulation.height; y++) {
      for (let x = 0; x < simulation.width; x++) {
        const index = y * simulation.width + x;
        let rgb;
        if (state.view === 'shadow') {
          const light = simulation.brightness[index];
          rgb = WALL_SHADOW_RGB.map((dark, channel) => dark + (WALL_LIT_RGB[channel] - dark) * light);
        } else {
          const wantsShadow = isTargetDarkAt(target, (x + 0.5) / simulation.scale, (y + 0.5) / simulation.scale);
          const hasShadow = simulation.litFraction[index] < 0.5;
          rgb = wantsShadow === hasShadow ? (hasShadow ? [120, 116, 112] : WALL_LIT_RGB) : wantsShadow ? MISSING_SHADOW_RGB : EXTRA_SHADOW_RGB;
        }
        image.data.set([rgb[0], rgb[1], rgb[2], 255], index * 4);
      }
    }
    offscreenContext.putImageData(image, 0, 0);
    context.imageSmoothingEnabled = true;
    context.drawImage(offscreen, 0, 0, canvas.width, canvas.height);
  }
  // Overlays drawn by the engine (tube footprint, block footprints, ...), then the LED marker.
  const { xPx, yPx } = state.ledPosition;
  const markerScale = Math.max(canvas.width, canvas.height) / 800;
  if (design) design.engine.drawWallOverlay(design, context, markerScale, state.view);
  context.fillStyle = '#ffb54a'; context.strokeStyle = '#1b1300'; context.lineWidth = 2 * markerScale;
  context.beginPath(); context.arc(xPx, yPx, 7 * markerScale, 0, 2 * Math.PI); context.fill(); context.stroke();
  updateDockStatus();
}


/* ---------- "Lamp off" view: the printed piece itself in soft daylight (three.js, rendered offscreen) ---------- */
const DAYLIGHT_SUN_ELEVATION_DEG = 32;
const DAYLIGHT_TILT_ELEVATION_DEG = 38;      // camera elevation for the tilted view
const DAYLIGHT_SHADOW_MAP_SIZE = 2048;
const DAYLIGHT_GROUND_COLOUR = 0x6b5a45;      // the table the piece stands on (kept mid-dark: the lights add up to more than 1, light colours burn out to white)
const DAYLIGHT_BACKDROP_COLOUR = 0x2b2e34;    // dark surround, so the table reads as a slab with an edge
const DAYLIGHT_SLAB_EDGE_COLOUR = 0x3a3226;   // the table's side faces
const DAYLIGHT_PLATE_COLOUR = 0x8e9aa6;       // the printed ground plate: cool grey, clearly different from the warm blocks standing on it
const DAYLIGHT_SLAB_THICKNESS_MM = 8;
// isTilted false: the lamp-off view opens from straight above, lined up with the other views
const daylightView = { sunAngleDeg: 135, isTilted: false, lightingId: 'room', renderer: null, renderedKey: null, renderedCanvas: null };

/* Room light: several soft lights spread around the chosen direction, so shadows are short with blurred edges. */
const ROOM_LIGHT_ELEVATION_DEG = 62;
const ROOM_LIGHT_SAMPLE_OFFSETS_DEG = [[0, 0], [18, 0], [-18, 0], [0, 12], [10, -10], [-10, -10]];   // [azimuth, elevation] offsets, one soft-shadow sample each
const ROOM_LIGHT_TOTAL_INTENSITY = 0.8;
const ROOM_LIGHT_SHADOW_MAP_SIZE = 1024;
const ROOM_FILL_LIGHT = { skyColour: 0xfff6e8, groundColour: 0x9a9080, intensity: 0.9 };
const LOW_SUN_FILL_LIGHT = { skyColour: 0xfff6e8, groundColour: 0x8a8070, intensity: 0.65 };

/**
 * Adds one directional light that casts a shadow over the whole picture area.
 * `scene` is a THREE.Scene; `view` carries sceneRadius and totalHeightMm. Returns the light.
 */
function addShadowCastingDirectionalLight(scene, view, { azimuthDeg, elevationDeg, intensity, colour, shadowMapSize }) {
  const azimuth = azimuthDeg * Math.PI / 180, elevation = elevationDeg * Math.PI / 180;
  const distance = view.sceneRadius * 3 + view.totalHeightMm * 2;
  const light = new THREE.DirectionalLight(colour, intensity);
  light.position.set(Math.cos(azimuth) * Math.cos(elevation) * distance, Math.sin(azimuth) * Math.cos(elevation) * distance, Math.sin(elevation) * distance);
  light.castShadow = true;
  light.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  const reach = view.sceneRadius * 1.2;
  Object.assign(light.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: distance * 2.5 });
  light.shadow.bias = -0.0004;
  scene.add(light); scene.add(light.target);
  return light;
}

/** Lighting strategy: a low sun giving one long, crisp-ish shadow. Returns the shadow-casting lights. */
function addLowSunLights(scene, view) {
  scene.add(new THREE.HemisphereLight(LOW_SUN_FILL_LIGHT.skyColour, LOW_SUN_FILL_LIGHT.groundColour, LOW_SUN_FILL_LIGHT.intensity));
  return [addShadowCastingDirectionalLight(scene, view, { azimuthDeg: view.lightAzimuthDeg, elevationDeg: DAYLIGHT_SUN_ELEVATION_DEG, intensity: 0.95, colour: 0xfff1dc, shadowMapSize: DAYLIGHT_SHADOW_MAP_SIZE })];
}

/** Lighting strategy: normal room light, strong ambient fill plus a cluster of soft lights from high up. Returns the shadow-casting lights. */
function addRoomLights(scene, view) {
  scene.add(new THREE.HemisphereLight(ROOM_FILL_LIGHT.skyColour, ROOM_FILL_LIGHT.groundColour, ROOM_FILL_LIGHT.intensity));
  const perLightIntensity = ROOM_LIGHT_TOTAL_INTENSITY / ROOM_LIGHT_SAMPLE_OFFSETS_DEG.length;
  return ROOM_LIGHT_SAMPLE_OFFSETS_DEG.map(([azimuthOffsetDeg, elevationOffsetDeg]) => addShadowCastingDirectionalLight(scene, view, {
    azimuthDeg: view.lightAzimuthDeg + azimuthOffsetDeg, elevationDeg: ROOM_LIGHT_ELEVATION_DEG + elevationOffsetDeg,
    intensity: perLightIntensity, colour: 0xfff4e6, shadowMapSize: ROOM_LIGHT_SHADOW_MAP_SIZE,
  }));
}

/** Swappable lighting for the lamp-off view: add an entry here to offer another kind of light. */
const DAYLIGHT_LIGHTING_STRATEGIES = [
  { id: 'room', label: 'Room light', addLights: addRoomLights },
  { id: 'sun', label: 'Low sun', addLights: addLowSunLights },
];
const findDaylightLighting = (lightingId) => DAYLIGHT_LIGHTING_STRATEGIES.find((strategy) => strategy.id === lightingId) || DAYLIGHT_LIGHTING_STRATEGIES[0];

/**
 * Per-vertex colours for the piece: triangles that lie entirely at or below the ground (the ground plate)
 * get `plateColour`, everything else (blocks, tube) gets `objectColour`. Colours are 0xRRGGBB numbers.
 */
function colourPieceTriangles(triangles, objectColour, plateColour) {
  const colours = new Float32Array(triangles.length);
  const object = new THREE.Color(objectColour), plate = new THREE.Color(plateColour);
  for (let offset = 0; offset < triangles.length; offset += 9) {
    const isOnGround = Math.max(triangles[offset + 2], triangles[offset + 5], triangles[offset + 8]) <= 1e-6;
    const colour = isOnGround ? plate : object;
    for (let vertex = 0; vertex < 3; vertex++) colours.set([colour.r, colour.g, colour.b], offset + vertex * 3);
  }
  return colours;
}

function drawDaylightView(context, canvas) {
  const { design, triangles } = state;
  const message = (text) => {
    context.fillStyle = '#6b665e'; context.font = `${Math.round(canvas.width / 40)}px Inter, sans-serif`; context.textAlign = 'center';
    context.fillText(text, canvas.width / 2, canvas.height / 2);
  };
  if (typeof THREE === 'undefined') { message('The 3D library did not load, so this view is not available.'); return; }
  if (!design || !triangles) {
    if (daylightView.renderedCanvas) context.drawImage(daylightView.renderedCanvas, 0, 0, canvas.width, canvas.height);
    else message('Release the slider to see the piece.');
    return;
  }
  const renderKey = [triangles.length, triangles[0], triangles[triangles.length - 1], daylightView.sunAngleDeg, daylightView.isTilted, daylightView.lightingId, canvas.width, canvas.height].join('|');
  if (daylightView.renderedKey !== renderKey) {
    daylightView.renderedCanvas = renderDaylightScene(design, triangles, canvas.width, canvas.height);
    daylightView.renderedKey = renderKey;
  }
  context.drawImage(daylightView.renderedCanvas, 0, 0, canvas.width, canvas.height);
}

/** Renders the mesh on its surface with a low sun casting soft shadows. Seen from straight above (lined up with the picture) or tilted. */
function renderDaylightScene(design, triangles, width, height) {
  if (!daylightView.renderer) {
    daylightView.renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: true, preserveDrawingBuffer: true });
    daylightView.renderer.shadowMap.enabled = true;
    daylightView.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    daylightView.renderer.setPixelRatio(1);
  }
  const renderer = daylightView.renderer;
  renderer.setSize(width, height, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(DAYLIGHT_BACKDROP_COLOUR);

  // Picture area in mm, relative to the lamp axis (x right, y up), so the top view lines up with the wall canvas.
  const left = -design.ledPosition.xPx / design.pixelsPerMm, right = (state.target.widthPx - design.ledPosition.xPx) / design.pixelsPerMm;
  const top = design.ledPosition.yPx / design.pixelsPerMm, bottom = -(state.target.heightPx - design.ledPosition.yPx) / design.pixelsPerMm;
  const sceneRadius = Math.max(Math.hypot(left, top), Math.hypot(right, bottom), Math.hypot(left, bottom), Math.hypot(right, top));
  const groundZ = design.groundPlaneZ ?? 0;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(triangles, 3));
  geometry.computeVertexNormals();
  geometry.setAttribute('color', new THREE.BufferAttribute(colourPieceTriangles(triangles, design.engine.meshColor, DAYLIGHT_PLATE_COLOUR), 3));
  const piece = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0, side: THREE.DoubleSide }));
  piece.castShadow = true; piece.receiveShadow = true;
  scene.add(piece);
  // The floor is a slab exactly as big as the picture area: light top, darker sides, on a dark surround.
  const slabMaterials = [DAYLIGHT_SLAB_EDGE_COLOUR, DAYLIGHT_SLAB_EDGE_COLOUR, DAYLIGHT_SLAB_EDGE_COLOUR, DAYLIGHT_SLAB_EDGE_COLOUR, DAYLIGHT_GROUND_COLOUR, DAYLIGHT_SLAB_EDGE_COLOUR]
    .map((colour) => new THREE.MeshStandardMaterial({ color: colour, roughness: 1 }));   // box faces: +x, -x, +y, -y, top, bottom
  const ground = new THREE.Mesh(new THREE.BoxGeometry(right - left, top - bottom, DAYLIGHT_SLAB_THICKNESS_MM), slabMaterials);
  ground.position.set((left + right) / 2, (top + bottom) / 2, groundZ - 0.05 - DAYLIGHT_SLAB_THICKNESS_MM / 2);
  ground.receiveShadow = true;
  scene.add(ground);

  const shadowLights = findDaylightLighting(daylightView.lightingId).addLights(scene, { sceneRadius, totalHeightMm: design.totalHeightMm, lightAzimuthDeg: daylightView.sunAngleDeg });

  let camera;
  const cameraDistance = sceneRadius * 4 + design.totalHeightMm * 4;
  if (daylightView.isTilted) {
    camera = new THREE.PerspectiveCamera(30, width / height, 1, cameraDistance * 4);
    const tilt = DAYLIGHT_TILT_ELEVATION_DEG * Math.PI / 180, viewDistance = sceneRadius * 2.6;
    camera.up.set(0, 0, 1);
    camera.position.set((left + right) / 2, (top + bottom) / 2 - Math.cos(tilt) * viewDistance, Math.sin(tilt) * viewDistance);
    camera.lookAt((left + right) / 2, (top + bottom) / 2, 0);
  } else {
    camera = new THREE.OrthographicCamera(left, right, top, bottom, 1, cameraDistance * 2);
    camera.position.set(0, 0, cameraDistance);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
  }
  renderer.render(scene, camera);
  geometry.dispose(); piece.material.dispose(); ground.geometry.dispose(); slabMaterials.forEach((material) => material.dispose());
  for (const light of shadowLights) light.shadow.map && light.shadow.map.dispose();
  const snapshot = document.createElement('canvas');
  snapshot.width = width; snapshot.height = height;
  snapshot.getContext('2d').drawImage(renderer.domElement, 0, 0);
  return snapshot;
}

/* ---------- Pinned preview: the picture stays docked at the top while the settings scroll under it ---------- */
const VIEW_NAMES = { original: 'Original photo', target: 'Wanted shadow', shadow: 'Simulated shadow', diff: 'Differences', daylight: 'Lamp off', look: 'Hidden look' };
/** Shows the current match score next to the view tabs, so it stays visible while docked. */
function updateDockStatus() {
  const label = document.getElementById('dockMatch');
  if (!label) return;
  const lookSummary = state.design && state.design.scatterSummary && state.design.scatterSummary.look;
  const shadowText = state.lastComparison ? `Shadow ${Math.round(state.lastComparison.match * 100)} %` : '';
  label.textContent = lookSummary ? `${shadowText} · Look ${Math.round(lookSummary.match * 100)} %` : shadowText.replace('Shadow', 'Match');
}
/** Adds `is-stuck` to the dock once the page scrolls past its top, which makes the picture a little smaller. */
function initPreviewDock() {
  const dock = document.getElementById('previewDock'), sentinel = document.getElementById('dockSentinel');
  const dockObserver = new IntersectionObserver(([entry]) => dock.classList.toggle('is-stuck', !entry.isIntersecting));
  dockObserver.observe(sentinel);
}

/** The spot of the picture (px) under a pointer event, kept inside the picture. */
function pictureSpotAt(event) {
  const { width: widthPx, height: heightPx } = elements.wallCanvas, rect = elements.wallCanvas.getBoundingClientRect();
  return {
    xPx: Math.min(widthPx, Math.max(0, (event.clientX - rect.left) / rect.width * widthPx)),
    yPx: Math.min(heightPx, Math.max(0, (event.clientY - rect.top) / rect.height * heightPx)),
  };
}
function placeLedFromPointer(event) {
  if (!state.target) return;
  if (typeof previewZoom !== 'undefined' && previewZoom.suppressNextClick) { previewZoom.suppressNextClick = false; return; } // that was a pan, not a click
  state.ledPosition = pictureSpotAt(event);
  scheduleRegenerate();
}
function nudgeLed(event) {
  const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const move = moves[event.key];
  if (!move || !state.ledPosition) return;
  event.preventDefault();
  const step = event.shiftKey ? LED_NUDGE_LARGE_PX : LED_NUDGE_SMALL_PX;
  state.ledPosition = { xPx: state.ledPosition.xPx + move[0] * step, yPx: state.ledPosition.yPx + move[1] * step };
  scheduleRegenerate();
}

/* ---------- 3D viewer (three.js, optional) ---------- */
const viewer = { ready: false };
function initViewer() {
  if (typeof THREE === 'undefined' || !THREE.OrbitControls) {
    elements.viewerFig.insertAdjacentHTML('beforeend', '<p class="note" style="position:absolute;inset:auto 12px 12px">3D preview library did not load. Everything else still works.</p>');
    return;
  }
  viewer.renderer = new THREE.WebGLRenderer({ canvas: elements.viewerCanvas, antialias: true, alpha: true });
  viewer.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  viewer.scene = new THREE.Scene();
  viewer.camera = new THREE.PerspectiveCamera(35, 1, 1, 10000);
  viewer.controls = new THREE.OrbitControls(viewer.camera, elements.viewerCanvas);
  viewer.controls.enableDamping = true;
  viewer.scene.add(new THREE.HemisphereLight(0xfff4e0, 0x404048, 0.9));
  const keyLight = new THREE.DirectionalLight(0xffffff, 0.6); keyLight.position.set(1, 2, 1.5); viewer.scene.add(keyLight);
  viewer.group = new THREE.Group(); viewer.group.rotation.x = -Math.PI / 2; viewer.scene.add(viewer.group); // z-up -> y-up
  viewer.ready = true;
  const resize = () => {
    const width = elements.viewerFig.clientWidth, height = elements.viewerFig.clientHeight;
    viewer.renderer.setSize(width, height, false); viewer.camera.aspect = width / Math.max(1, height); viewer.camera.updateProjectionMatrix();
  };
  const viewerResizeObserver = new ResizeObserver(resize); viewerResizeObserver.observe(elements.viewerFig); resize();
  const isShown = () => !elements.viewerFig.checkVisibility || elements.viewerFig.checkVisibility();
  const animate = () => { if (isShown()) { viewer.controls.update(); viewer.renderer.render(viewer.scene, viewer.camera); } requestAnimationFrame(animate); };
  animate();
}
function updateViewer(triangles, design) {
  if (!viewer.ready) return;
  while (viewer.group.children.length) {
    const child = viewer.group.children.pop();
    child.geometry && child.geometry.dispose(); child.material && child.material.dispose();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(triangles, 3));
  geometry.computeVertexNormals();
  viewer.group.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: design.engine.meshColor, roughness: 0.7, metalness: 0, side: THREE.DoubleSide })));
  const wallSize = design.viewRadiusMm * 2;
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(wallSize, wallSize), new THREE.MeshStandardMaterial({ color: 0xf3e7d2, roughness: 1 }));
  wall.position.z = (design.groundPlaneZ ?? 0) - 0.2; viewer.group.add(wall);
  const led = new THREE.Mesh(new THREE.SphereGeometry(Math.max(1.5, design.settings.ledEmitterSizeMm), 16, 12), new THREE.MeshBasicMaterial({ color: 0xffb54a }));
  led.position.set(0, 0, design.settings.ledDistanceMm); viewer.group.add(led);
  const height = Math.max(design.totalHeightMm, design.settings.ledDistanceMm);
  const size = Math.max(height, design.viewRadiusMm * 0.8);
  viewer.camera.position.set(size * 1.6, size * 1.3, size * 1.6);
  viewer.controls.target.set(0, height / 3, 0); viewer.controls.update();
}

/* ---------- STL export ---------- */
function buildBinaryStl(triangles) {
  const triangleCount = triangles.length / 9;
  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  const header = 'Shadow shade maker - units mm, z = distance from wall';
  for (let index = 0; index < header.length; index++) view.setUint8(index, header.charCodeAt(index));
  view.setUint32(80, triangleCount, true);
  let offset = 84;
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const base = triangle * 9;
    const ux = triangles[base + 3] - triangles[base], uy = triangles[base + 4] - triangles[base + 1], uz = triangles[base + 5] - triangles[base + 2];
    const vx = triangles[base + 6] - triangles[base], vy = triangles[base + 7] - triangles[base + 1], vz = triangles[base + 8] - triangles[base + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1; nx /= length; ny /= length; nz /= length;
    for (const value of [nx, ny, nz]) { view.setFloat32(offset, value, true); offset += 4; }
    for (let component = 0; component < 9; component++) { view.setFloat32(offset, triangles[base + component], true); offset += 4; }
    view.setUint16(offset, 0, true); offset += 2;
  }
  return buffer;
}
function updateDownloadButton() {
  const canDownload = Boolean(state.downloads && state.triangles && typeof JSZip !== 'undefined');
  elements.downloadButton.hidden = !state.downloads;
  elements.downloadButton.disabled = !canDownload;
  const toolbarDownload = document.getElementById('toolbarDownloadButton');
  if (toolbarDownload) { toolbarDownload.hidden = !state.downloads; toolbarDownload.disabled = !canDownload; }
}
async function downloadStl() {
  if (!state.triangles || !state.downloads) return;
  elements.downloadButton.disabled = true;
  elements.downloadNote.textContent = 'Packing files…';
  try {
    const zip = new JSZip();
    zip.file('shadow-art.stl', buildBinaryStl(state.triangles));
    for (const extraFile of state.design.engine.extraFiles(state.design)) zip.file(extraFile.name, extraFile.content);
    zip.file('shadow-art-settings.json', JSON.stringify({ engine: state.settings.engineId, settings: state.settings, ledPositionPx: state.ledPosition, pictureSizePx: [state.target.widthPx, state.target.heightPx] }, null, 2));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    await state.downloads.save({ filename: `shadow-art-${state.settings.engineId}.zip`, data: blob });
    elements.downloadNote.textContent = 'Saved. The zip holds the STL and the settings used.';
  } catch (error) {
    const code = error && error.code;
    elements.downloadNote.textContent = code === 'declined' ? 'Download cancelled.' : code === 'rate_limited' ? 'A save prompt is already open. Try again in a moment.' : 'Saving is not available in this view. Open the page in a browser.';
  }
  updateDownloadButton();
}

/* ---------- Wiring ---------- */
state.uiMode = readUiMode();
for (const button of document.querySelectorAll('[data-ui-mode]')) button.addEventListener('click', () => setUiMode(button.dataset.uiMode));
document.addEventListener('click', (event) => { const link = event.target.closest('[data-ui-mode-link]'); if (link) setUiMode(link.dataset.uiModeLink); });
for (const button of document.querySelectorAll('[data-ui-mode]')) button.setAttribute('aria-pressed', String(button.dataset.uiMode === state.uiMode));
renderSettingsForm();
elements.settingsForm.addEventListener('input', onSettingsInput);
elements.settingsForm.addEventListener('change', onSettingsInput);
renderSliders();
renderPresetGallery();
elements.presetGallery.addEventListener('click', (event) => { const card = event.target.closest('[data-preset]'); if (card) applyPreset(card.dataset.preset); });
elements.sliders.addEventListener('input', onSliderInput);
elements.sliders.addEventListener('pointerdown', () => { state.isSliderDragging = true; });
window.addEventListener('pointerup', () => { state.isSliderDragging = false; });
window.addEventListener('pointercancel', () => { state.isSliderDragging = false; });
elements.sliders.addEventListener('change', onSliderInput);
document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
renderTestPictureSelect();
elements.testPictureSelect.addEventListener('change', () => loadTestPicture(elements.testPictureSelect.value));
renderSavedSetups();
document.getElementById('saveSetupButton').addEventListener('click', saveCurrentSetup);
elements.setupName.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); saveCurrentSetup(); } });
elements.savedSetups.addEventListener('click', (event) => {
  const loadButton = event.target.closest('[data-load-setup]'), deleteButton = event.target.closest('[data-delete-setup]');
  if (loadButton) loadSavedSetup(Number(loadButton.dataset.loadSetup));
  if (deleteButton) deleteSavedSetup(Number(deleteButton.dataset.deleteSetup));
});
elements.exportSetupsButton.addEventListener('click', exportSavedSetups);
document.getElementById('importSetupsInput').addEventListener('change', (event) => { const file = event.target.files[0]; if (file) importSavedSetups(file); event.target.value = ''; });
renderPictureTestGallery();
document.getElementById('runPictureTestsButton').addEventListener('click', runSettingsOnAllTestPictures);
elements.pictureTestGallery.addEventListener('click', (event) => { const card = event.target.closest('[data-test-picture]'); if (card) { loadTestPicture(card.dataset.testPicture); elements.wallCanvas.scrollIntoView({ behavior: 'smooth', block: 'center' }); } });
elements.fileInput.addEventListener('change', () => { const file = elements.fileInput.files[0]; if (file) loadImageFile(file); elements.fileInput.value = ''; });
elements.wallCanvas.addEventListener('click', placeLedFromPointer);
elements.wallCanvas.addEventListener('keydown', nudgeLed);
elements.wallCanvas.addEventListener('dragover', (event) => event.preventDefault());
elements.wallCanvas.addEventListener('drop', (event) => { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) loadImageFile(file); });
elements.downloadButton.addEventListener('click', downloadStl);
elements.wallLegend.addEventListener('input', (event) => {
  if (event.target.id === 'daylightAngle') { daylightView.sunAngleDeg = Number(event.target.value); drawWall(); }
});
elements.wallLegend.addEventListener('change', (event) => {
  if (event.target.id === 'daylightTilt') { daylightView.isTilted = event.target.checked; drawWall(); }
  if (event.target.id === 'daylightLighting') { daylightView.lightingId = event.target.value; drawWall(); }
});
document.getElementById('photoCleanupButton').addEventListener('click', applyPhotoCleanup);
initViewer();
initPreviewDock();
loadTestPicture('bird');
setView('shadow');   // the simulated shadow is the main view, so the page opens on it (loading a picture itself switches to 'target', so this comes after)

(async () => {
  // The artifact runtime may attach window.claude shortly after load.
  for (let attempt = 0; attempt < 20 && !(window.claude && window.claude.use); attempt++) await new Promise((resolve) => setTimeout(resolve, 250));
  try { if (window.claude && window.claude.use) state.downloads = await window.claude.use('downloads'); } catch { state.downloads = null; }
  if (!state.downloads) elements.downloadNote.textContent = 'STL download works when this page is opened as a Claude artifact.';
  elements.exportSetupsButton.hidden = !state.downloads;
  updateDownloadButton();
})();

window.shadeTool = { state, buildBinaryStl, SHADE_ENGINES }; // handy for debugging in the console