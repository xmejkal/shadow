/* Picture prep window: pick how the shape is cut out of a photo, switch simple effects on and off, see the result live.
 * One window for both pictures (the wanted shadow and the hidden lamp-off look): the caller says what to do with the result.
 *
 *   openPicturePrep({ title, note, sourceCanvas, onUse(resultCanvas, summary) })
 *
 * The window builds its own markup, so nothing in index.html is needed. Logic is in js/picture-prep.js.
 */
'use strict';

const PREP_DEFAULT_CUTOUT_ID = 'person-ai';
const PREP_FALLBACK_CUTOUT_ID = 'main-subject';
const PREP_EFFECT_REDRAW_DELAY_MS = 30;
const PREP_PREVIEW_MAX_SIDE_PX = 360;

const picturePrep = {
  elements: null, sourceCanvas: null, workingCanvas: null, onUse: null,
  cutoutId: PREP_DEFAULT_CUTOUT_ID, tolerance: PREP_DEFAULT_TOLERANCE, effects: {},
  subject: null, runToken: 0, redrawTimer: 0, resultCanvas: null, isOpen: false,
  notice: '',              // a message that stays until the user picks another cut-out (e.g. why the AI one was skipped)
};

function buildPrepDialog() {
  const backdrop = document.createElement('div');
  backdrop.className = 'editor-backdrop'; backdrop.id = 'prep-dialog'; backdrop.hidden = true;
  backdrop.setAttribute('role', 'dialog'); backdrop.setAttribute('aria-modal', 'true'); backdrop.setAttribute('aria-labelledby', 'prep-title');
  backdrop.innerHTML = `
    <div class="editor prep">
      <div class="editor-head"><h2 id="prep-title"></h2><p class="note" id="prep-note"></p></div>
      <div class="prep-body">
        <div class="prep-pictures">
          <figure><canvas id="prep-original" aria-label="Your photo"></canvas><figcaption>Your photo</figcaption></figure>
          <figure><canvas id="prep-result" aria-label="The result, black is the shape"></canvas><figcaption>Result (black = shape)</figcaption></figure>
        </div>
        <div class="prep-controls">
          <h3>What to cut out</h3>
          <div class="mode-switch" id="prep-cutouts" role="group" aria-label="How to cut the shape out"></div>
          <p class="note" id="prep-cutoutNote" style="margin-top:6px"></p>
          <label class="slider light" id="prep-toleranceRow" hidden><span>Background tolerance<output id="prep-toleranceOutput"></output></span><input type="range" id="prep-tolerance" min="10" max="200" step="5"></label>
          <h3>Effects</h3>
          <div id="prep-effects"></div>
        </div>
      </div>
      <div class="editor-controls">
        <p class="status" id="prep-status" role="status" style="flex:1 1 240px"></p>
        <div class="editor-group editor-actions">
          <button type="button" class="btn" id="prep-cancel">Cancel</button>
          <button type="button" class="btn primary" id="prep-use">Use this picture</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(backdrop);
  const find = (id) => document.getElementById(`prep-${id}`);
  const elements = Object.fromEntries(['dialog', 'title', 'note', 'original', 'result', 'cutouts', 'cutoutNote', 'toleranceRow', 'tolerance', 'toleranceOutput', 'effects', 'status', 'cancel', 'use'].map((id) => [id, find(id)]));
  elements.cutouts.addEventListener('click', (event) => { const button = event.target.closest('[data-cutout]'); if (button) chooseCutout(button.dataset.cutout); });
  elements.tolerance.addEventListener('input', () => { picturePrep.tolerance = Number(elements.tolerance.value); elements.toleranceOutput.textContent = picturePrep.tolerance; scheduleCutout(); });
  elements.effects.addEventListener('input', onEffectInput);
  elements.effects.addEventListener('change', onEffectInput);
  elements.cancel.addEventListener('click', closePicturePrep);
  elements.use.addEventListener('click', usePrepResult);
  backdrop.addEventListener('keydown', (event) => { if (event.key === 'Escape') closePicturePrep(); });
  picturePrep.elements = elements;
}

/* ---------- Opening and closing ---------- */
/** Opens the window for a photo. onUse receives a black-on-white canvas and a short text such as "person cut-out, smoother edges". */
function openPicturePrep({ title, note, sourceCanvas, onUse }) {
  if (!picturePrep.elements) buildPrepDialog();
  const elements = picturePrep.elements;
  Object.assign(picturePrep, { sourceCanvas, onUse, workingCanvas: prepWorkingCanvas(sourceCanvas), subject: null, isOpen: true });
  elements.title.textContent = title;
  elements.note.textContent = note || '';
  drawFitted(picturePrep.workingCanvas, elements.original);
  elements.dialog.hidden = false;
  document.body.classList.add('editor-open');
  chooseCutout(PREP_DEFAULT_CUTOUT_ID);
  elements.use.focus();
}
function closePicturePrep() {
  picturePrep.isOpen = false; picturePrep.runToken++;
  picturePrep.elements.dialog.hidden = true;
  document.body.classList.remove('editor-open');
}
function usePrepResult() {
  if (!picturePrep.resultCanvas) return;
  const strategy = findCutoutStrategy(picturePrep.cutoutId);
  // The summary names the cut-out and only the effects the user added on top of its defaults.
  const addedEffects = PICTURE_EFFECTS.filter((effect) => picturePrep.effects[effect.id].enabled && !strategy.defaultEffects[effect.id]).map((effect) => effect.label.toLowerCase());
  const summary = `${strategy.label.toLowerCase()} cut-out${addedEffects.length ? `, ${addedEffects.join(', ')}` : ''}`;
  const { resultCanvas, onUse } = picturePrep;
  closePicturePrep();
  onUse(resultCanvas, summary);
}

/* ---------- Choosing the cut-out ---------- */
function renderCutoutButtons() {
  picturePrep.elements.cutouts.innerHTML = PICTURE_CUTOUT_STRATEGIES.map((strategy) =>
    `<button type="button" data-cutout="${strategy.id}" aria-pressed="${strategy.id === picturePrep.cutoutId}">${strategy.label}</button>`).join('');
}
/** Selects a cut-out strategy, resets the effects to its defaults and runs it. */
function chooseCutout(cutoutId, notice = '') {
  const strategy = findCutoutStrategy(cutoutId);
  const elements = picturePrep.elements;
  picturePrep.cutoutId = strategy.id;
  picturePrep.notice = notice;
  picturePrep.effects = defaultEffectSettings(strategy);
  elements.cutoutNote.textContent = strategy.description;
  elements.toleranceRow.hidden = !strategy.hasTolerance;
  elements.tolerance.value = picturePrep.tolerance; elements.toleranceOutput.textContent = picturePrep.tolerance;
  renderCutoutButtons();
  renderEffectControls();
  runCutout();
}
let cutoutTimer = 0;
function scheduleCutout() { clearTimeout(cutoutTimer); cutoutTimer = setTimeout(runCutout, PREP_EFFECT_REDRAW_DELAY_MS * 4); }

/** Runs the chosen cut-out on the photo (the AI one may need to download its model first), then draws the result. */
async function runCutout() {
  const token = ++picturePrep.runToken;
  const strategy = findCutoutStrategy(picturePrep.cutoutId);
  const elements = picturePrep.elements;
  elements.use.disabled = true;
  setPrepStatus(picturePrep.notice, Boolean(picturePrep.notice));
  if (!picturePrep.notice) elements.status.textContent = strategy.needsInternet ? 'Finding the person… the first time this downloads a small model (a few seconds).' : 'Cutting out…';
  await new Promise((resolve) => setTimeout(resolve, 0)); // let the message show before the work starts
  try {
    const { mask, width, height } = await strategy.run({ canvas: picturePrep.workingCanvas, tolerance: picturePrep.tolerance });
    if (token !== picturePrep.runToken) return;
    picturePrep.subject = { mask, width, height };
    redrawResult();
  } catch (error) {
    if (token !== picturePrep.runToken) return;
    if (strategy.needsInternet) {
      chooseCutout(PREP_FALLBACK_CUTOUT_ID, `The person model could not be loaded (${error && error.message ? error.message : 'no internet, or blocked here'}), so "Main subject" is used instead. The person model may work from a plain page.`);
    } else {
      elements.status.textContent = `Could not cut that out (${error && error.message ? error.message : 'unknown problem'}).`;
      elements.status.classList.add('error');
    }
  }
}

/* ---------- Effects ---------- */
function renderEffectControls() {
  picturePrep.elements.effects.innerHTML = PICTURE_EFFECTS.map((effect) => {
    const setting = picturePrep.effects[effect.id];
    const slider = effect.slider
      ? `<input type="range" data-effect-value="${effect.id}" min="${effect.slider.min}" max="${effect.slider.max}" step="${effect.slider.step}" value="${setting.value}" aria-label="${effect.label}, strength" ${setting.enabled ? '' : 'disabled'}><output>${setting.value} ${effect.slider.unit}</output>`
      : '';
    return `<div class="prep-effect"><label class="check"><input type="checkbox" data-effect-toggle="${effect.id}" ${setting.enabled ? 'checked' : ''}>${effect.label}</label>${slider}<small>${effect.description}</small></div>`;
  }).join('');
}
function onEffectInput(event) {
  const toggleId = event.target.dataset.effectToggle, valueId = event.target.dataset.effectValue;
  if (toggleId) {
    picturePrep.effects[toggleId].enabled = event.target.checked;
    const slider = picturePrep.elements.effects.querySelector(`[data-effect-value="${toggleId}"]`);
    if (slider) slider.disabled = !event.target.checked;
  }
  if (valueId) {
    const effect = PICTURE_EFFECTS.find((candidate) => candidate.id === valueId);
    picturePrep.effects[valueId].value = Number(event.target.value);
    event.target.nextElementSibling.textContent = `${event.target.value} ${effect.slider.unit}`;
  }
  clearTimeout(picturePrep.redrawTimer);
  picturePrep.redrawTimer = setTimeout(redrawResult, PREP_EFFECT_REDRAW_DELAY_MS);
}

/* ---------- Drawing ---------- */
function drawFitted(source, canvas) {
  const scale = Math.min(1, PREP_PREVIEW_MAX_SIDE_PX / Math.max(source.width, source.height));
  canvas.width = Math.round(source.width * scale); canvas.height = Math.round(source.height * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
}
function redrawResult() {
  if (!picturePrep.subject || !picturePrep.isOpen) return;
  const { mask, width, height } = picturePrep.subject;
  const result = applyPictureEffects(mask, width, height, picturePrep.effects);
  picturePrep.resultCanvas = prepMaskToCanvas(result, width, height);
  drawFitted(picturePrep.resultCanvas, picturePrep.elements.result);
  const share = prepShapeShare(result);
  picturePrep.elements.use.disabled = share < PREP_MIN_SHAPE_SHARE;
  if (share < PREP_MIN_SHAPE_SHARE) setPrepStatus('Almost nothing is left of the shape. Try another cut-out, or switch an effect off.', true);
  else if (picturePrep.notice) setPrepStatus(picturePrep.notice, true);
  else setPrepStatus(`The shape covers ${Math.round(share * 100)} % of the picture.`, false);
}
function setPrepStatus(message, isError) {
  picturePrep.elements.status.textContent = message;
  picturePrep.elements.status.classList.toggle('error', isError);
}
const PREP_MIN_SHAPE_SHARE = 0.005;
