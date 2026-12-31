/* The card "Check the real shadow": load a photo of the lit object, mark its four corners, get the same match score as the simulation.
 * The reading itself is js/photo-score.js; this file is the page part. Talks to app.js through its globals and to the layout through UX. */
(function () {
  'use strict';

  const CARD_ID = 'photoScoreCard';
  const MAX_PHOTO_SIDE_PX = 4096;            // iPhones refuse canvases much bigger than this
  const DEFAULT_CAMERA_DISTANCE_CM = 60;
  const LAMP_HOLDER_RADIUS_MM = 8;
  const ALLOWED_DROP = 0.10;                 // the simulation counts as wrong when the real match is more than this below it
  const FALLBACK_INSET = 0.25;
  const NUDGE_PX = 1, BIG_NUDGE_PX = 10;
  const LOUPE_SIZE_PX = 130, LOUPE_ZOOM = 4;
  const CORNER_NAMES = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];

  /** The first real test print: files and setup sheet were made with exactly these settings. */
  const FIRST_PRINT = {
    pictureId: 'heart', ledAt: [0.92, 0.08],
    settings: { engineId: TERRAIN_ENGINE_ID, wallImageWidthMm: 150, ledDistanceMm: 120, ledEmitterSizeMm: 1.5, lampKeepOutRadiusMm: 7, terrainFloorStyle: 'flat', terrainMaxReliefMm: 45, terrainCellMm: 0.5, terrainShadowTiltPercent: 14 },
  };

  const view = { photo: null, corners: null, runNumber: 0, reading: null, comparison: null };
  window.photoScore = view;
  let body = null;
  const part = (name) => body.querySelector(`[data-photo="${name}"]`);
  const setMessage = (text, isError = false) => { part('message').textContent = text; part('message').classList.toggle('error', isError); };

  /* ---------- The photo and its corners ---------- */
  async function loadPhoto(file) {
    if (!file) return;
    setMessage('Opening the photo…');
    const image = new Image();
    image.src = URL.createObjectURL(file);
    try { await image.decode(); } catch { setMessage('This file could not be opened as a picture.', true); return; } finally { URL.revokeObjectURL(image.src); }
    const share = Math.min(1, MAX_PHOTO_SIDE_PX / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = part('canvas');
    canvas.width = Math.round(image.naturalWidth * share); canvas.height = Math.round(image.naturalHeight * share);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    view.photo = PhotoScore.photoFromPixels(context.getImageData(0, 0, canvas.width, canvas.height));
    part('stage').hidden = false; part('corner-tools').hidden = false;
    findCorners();
  }

  function findCorners() {
    const { widthPx, heightPx } = view.photo, guess = PhotoScore.guessCorners(view.photo);
    const inset = (x, y) => [widthPx * (x ? 1 - FALLBACK_INSET : FALLBACK_INSET), heightPx * (y ? 1 - FALLBACK_INSET : FALLBACK_INSET)];
    view.corners = guess ? PhotoScore.refineCorners(view.photo, guess) : [inset(0, 0), inset(1, 0), inset(1, 1), inset(0, 1)];
    placeHandles();
    if (guess) score(); else setMessage('Drag the four corners onto the corners of the object.');
  }

  function placeHandles() {
    view.corners.forEach(([x, y], index) => { const { style } = part(`corner-${index}`); style.left = `${100 * x / view.photo.widthPx}%`; style.top = `${100 * y / view.photo.heightPx}%`; });
    part('outline').setAttribute('viewBox', `0 0 ${view.photo.widthPx} ${view.photo.heightPx}`);
    part('outline').firstElementChild.setAttribute('points', view.corners.map((corner) => corner.join(',')).join(' '));
  }

  function moveCorner(index, x, y) {
    view.corners[index] = [Math.min(view.photo.widthPx, Math.max(0, x)), Math.min(view.photo.heightPx, Math.max(0, y))];
    placeHandles();
  }

  /** After a corner was moved by hand: pull all corners onto the edges nearby (unless switched off) and score again. */
  function settleCorners() {
    if (part('snap').checked) { view.corners = PhotoScore.refineCorners(view.photo, view.corners); placeHandles(); }
    score();
  }

  function drawLoupe(index) {
    const loupe = part('loupe'), [x, y] = view.corners[index], canvas = part('canvas'), shown = canvas.width / canvas.clientWidth;
    const context = loupe.getContext('2d'), half = LOUPE_SIZE_PX / 2, source = LOUPE_SIZE_PX * shown / LOUPE_ZOOM;
    loupe.hidden = false;
    loupe.style.left = x < view.photo.widthPx / 2 ? 'auto' : '8px'; loupe.style.right = x < view.photo.widthPx / 2 ? '8px' : 'auto';
    context.fillStyle = '#000'; context.fillRect(0, 0, LOUPE_SIZE_PX, LOUPE_SIZE_PX);
    context.drawImage(canvas, x - source / 2, y - source / 2, source, source, 0, 0, LOUPE_SIZE_PX, LOUPE_SIZE_PX);
    context.strokeStyle = '#ffb54a'; context.beginPath(); context.moveTo(half, 0); context.lineTo(half, LOUPE_SIZE_PX); context.moveTo(0, half); context.lineTo(LOUPE_SIZE_PX, half); context.stroke();
  }

  function wireHandle(handle, index) {
    let grab = null;
    const photoPoint = (event) => { const box = part('canvas').getBoundingClientRect(); return [(event.clientX - box.left) / box.width * view.photo.widthPx, (event.clientY - box.top) / box.height * view.photo.heightPx]; };
    handle.addEventListener('pointerdown', (event) => {
      const [x, y] = photoPoint(event);
      grab = [view.corners[index][0] - x, view.corners[index][1] - y];   // the finger may sit beside the corner, so it stays visible
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', (event) => { if (!grab) return; const [x, y] = photoPoint(event); moveCorner(index, x + grab[0], y + grab[1]); drawLoupe(index); });
    const release = () => { if (!grab) return; grab = null; part('loupe').hidden = true; settleCorners(); };
    handle.addEventListener('pointerup', release); handle.addEventListener('pointercancel', release);
    handle.addEventListener('keydown', (event) => {
      const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!direction) return;
      event.preventDefault();
      const nudge = event.shiftKey ? BIG_NUDGE_PX : NUDGE_PX, [x, y] = view.corners[index];
      moveCorner(index, x + direction[0] * nudge, y + direction[1] * nudge); score();
    });
  }

  /* ---------- Scoring ---------- */
  /** Height of the object's surface. Only the terrain board is one surface; for blocks and wall lamps the picture lies on the flat ground. */
  const surfaceOf = (design) => (design.engine.id === TERRAIN_ENGINE_ID
    ? { surfaceHeightAt: (x, y) => terrainHeightAt(design.grid, x, y), tallestMm: design.maxHeightMm }
    : { surfaceHeightAt: () => 0, tallestMm: 0 });

  async function score() {
    const runNumber = ++view.runNumber, { design, simulation, target } = state;
    if (!view.photo) return;
    if (!design || !simulation) { setMessage('Waiting for the simulation…'); return; }
    const cameraDistanceMm = 10 * parseFloat(part('distance').value);
    if (!(cameraDistanceMm > design.settings.ledDistanceMm)) { setMessage('The phone must be farther from the object than the lamp. Check the distance.', true); return; }
    setMessage('Reading the shadow…');
    try {
      const steps = PhotoScore.readShadowSteps({ photo: view.photo, photoCornersPx: view.corners, cameraDistanceMm, design, simulation, lampRadiusMm: LAMP_HOLDER_RADIUS_MM, ...surfaceOf(design) });
      const reading = await SlicedRun.runInSlices(steps, { isCancelled: () => runNumber !== view.runNumber });
      if (!reading) return;   // a newer reading took over
      view.reading = reading; view.comparison = compareShadowWithPicture(reading, target);
      showResult(view.comparison, compareShadowWithPicture(simulation, target), reading);
    } catch (error) {
      if (runNumber === view.runNumber) { part('result').hidden = true; setMessage(error.message, true); }
    }
  }

  function showResult(real, simulated, reading) {
    const row = (label, key) => `<tr><th scope="row">${label}</th><td>${formatPercent(real[key])}</td><td>${formatPercent(simulated[key])}</td></tr>`;
    part('numbers').innerHTML = `<tr><td></td><th scope="col">Photo</th><th scope="col">Simulation</th></tr>${row('Match', 'match')}${row('Missing shadow', 'missing')}${row('Extra shadow', 'extra')}`;
    const drop = simulated.match - real.match;
    part('verdict').textContent = drop > ALLOWED_DROP
      ? `The real shadow is ${Math.round(drop * 100)} points below the simulation. Check the height and place of the lamp first, then measure again. If it stays more than ${ALLOWED_DROP * 100} points below, the simulation is wrong for this object.`
      : `Within ${ALLOWED_DROP * 100} points of the simulation, so the simulation holds for this photo.`;
    const notes = [...reading.warnings];
    if (reading.hiddenShare > 0) notes.push(`${(reading.hiddenShare * 100).toFixed(1)} % of the picture was hidden from the camera by the lamp or a ridge. There the simulated shadow is used.`);
    part('notes').innerHTML = notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('');
    const brightest = reading.straightened.reduce((highest, value) => Math.max(highest, value), 1e-6);
    paint(part('straight'), reading, (index) => { const grey = 255 * Math.sqrt(reading.straightened[index] / brightest); return [grey, grey, grey]; });
    paint(part('differences'), reading, (index) => {
      const hasShadow = reading.litFraction[index] < 0.5, column = index % reading.width, row = Math.floor(index / reading.width);
      const wantsShadow = isTargetDarkAt(state.target, (column + 0.5) / reading.scale, (row + 0.5) / reading.scale);
      return wantsShadow === hasShadow ? (hasShadow ? [120, 116, 112] : WALL_LIT_RGB) : wantsShadow ? MISSING_SHADOW_RGB : EXTRA_SHADOW_RGB;
    });
    part('result').hidden = false;
    setMessage('');
    UX.setFoldedNote(CARD_ID, `Photo ${formatPercent(real.match)}, simulation ${formatPercent(simulated.match)}`);
  }

  function paint(canvas, { width, height }, colourAt) {
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d'), image = context.createImageData(width, height);
    for (let index = 0; index < width * height; index++) { const [red, green, blue] = colourAt(index); image.data.set([red, green, blue, 255], index * 4); }
    context.putImageData(image, 0, 0);
  }

  /* ---------- The first test print ---------- */
  function openFirstPrint() {
    loadPictureDefinition({ ...TEST_PICTURES.find((picture) => picture.id === FIRST_PRINT.pictureId), ledAt: FIRST_PRINT.ledAt });
    if (window.lampSpot) { clearTimeout(lampSpot.autoTimer); lampSpot.searchedSource = state.sourceLuminance; }   // the board is printed, so its lamp spot must not move
    UX.applySettingsPatch({ ...DEFAULT_SETTINGS, ...FIRST_PRINT.settings }, 'Heart test board: the settings the printed board was made with.');
  }

  /* ---------- The card ---------- */
  function build() {
    body = UX.panel(CARD_ID, 'Check the real shadow', 'Take a photo of the lit object and get the same match score as the simulation. The photo stays on this device.');
    const handles = CORNER_NAMES.map((name, index) => `<button type="button" class="photo-corner" data-photo="corner-${index}" aria-label="${name} corner, arrow keys move it">${index + 1}</button>`).join('');
    body.innerHTML = `
      <p>The score belongs to the object shown in the preview. For the first test print, <button type="button" class="link-button" data-photo="first-print">open the heart test board</button> first.</p>
      <div class="field-row">
        <label>Photo of the lit object <input type="file" accept="image/*" data-photo="file"></label>
        <label>Phone to object (cm) <small>from the lens to the middle, for the ridges</small><input type="number" min="10" max="500" step="1" value="${DEFAULT_CAMERA_DISTANCE_CM}" inputmode="decimal" data-photo="distance"></label>
      </div>
      <p class="status" role="status" data-photo="message"></p>
      <div class="photo-stage" data-photo="stage" hidden>
        <canvas data-photo="canvas" role="img" aria-label="Your photo"></canvas>
        <svg data-photo="outline" preserveAspectRatio="none" aria-hidden="true"><polygon points=""/></svg>
        ${handles}
        <canvas class="photo-loupe" data-photo="loupe" width="${LOUPE_SIZE_PX}" height="${LOUPE_SIZE_PX}" aria-hidden="true" hidden></canvas>
      </div>
      <div data-photo="corner-tools" hidden>
        <p class="build-note">Corner 1 is the top left of the picture, then clockwise. Drag a corner if it is off.</p>
        <div class="btns"><button type="button" class="btn small" data-photo="turn">Turn the corners by 90°</button><button type="button" class="btn small" data-photo="find">Find the corners again</button>
        <label class="chip"><input type="checkbox" data-photo="snap" checked> Snap to the edges</label></div>
      </div>
      <div data-photo="result" hidden>
        <table class="photo-numbers" data-photo="numbers"></table>
        <p data-photo="verdict"></p>
        <ul class="build-note" data-photo="notes"></ul>
        <div class="photo-pictures">
          <figure><canvas data-photo="straight" role="img" aria-label="The photo seen straight from above"></canvas><figcaption>Your photo, straightened</figcaption></figure>
          <figure><canvas data-photo="differences" role="img" aria-label="Differences between the real shadow and the picture"></canvas><figcaption>Red: shadow is missing. Blue: shadow is extra.</figcaption></figure>
        </div>
      </div>`;
    part('first-print').addEventListener('click', openFirstPrint);
    part('file').addEventListener('change', (event) => loadPhoto(event.target.files[0]));
    part('distance').addEventListener('change', score);
    part('find').addEventListener('click', findCorners);
    part('turn').addEventListener('click', () => { view.corners.push(view.corners.shift()); placeHandles(); score(); });
    CORNER_NAMES.forEach((_, index) => wireHandle(part(`corner-${index}`), index));
    UX.onDesign((design, isFullResult) => { if (isFullResult && view.photo) score(); });   // a photo loaded before the right object was open
  }
  build();
})();
