/* Sculpture lab card: pick a picture for each of two or three lamps, let the learner find lamp positions and picture
 * placements, look at the carved object in 3D, check every shadow, download the STL. Needs SculptureLab
 * (sculpture-lab-core.js), SlicedRun (long calculations run in short slices) and the page's TEST_PICTURES. The card builds itself and inserts after the "Hidden shapes" card; it touches no other part
 * of the page. All numbers are simulation only. */
(function () {
  'use strict';
  if (typeof SculptureLab === 'undefined') { console.warn('Sculpture lab: core script missing, card not added.'); return; }

  const { DEFAULTS, PICTURE_LABELS, PICTURE_FITS } = SculptureLab;
  const TEST_PICTURE_SIZE = [1200, 800];
  const DEFAULT_PICTURE_IDS = ['star', 'cat', 'heart'];   // one per lamp; the third is used with three lamps
  const LAMP_COUNTS = [2, 3], LAMP_HEIGHT_MAX_MM = 80, LAMP_HEIGHT_STEP_MM = 5;
  const DEFAULT_FIT = 'stretch-rows';
  const TRIES_MIN = 100, TRIES_MAX = 3000, TRIES_STEP = 100, TRIES_DEFAULT = 600;
  const REBUILD_INTERVAL_MS = 2500, GENE_DEBOUNCE_MS = 150;
  const DARK_THRESHOLD = 128;
  const WALL_COLORS = { background: [243, 231, 210], both: [34, 34, 40], extra: [214, 69, 61], missing: [111, 168, 220] };
  const OBJECT_COLOR = 0xd9a35b, LAMP_COLOR = 0xffd27a;
  const OBJECT_CENTER_HEIGHT_MM = 40, TABLE_RADIUS_MM = 95, LAMP_MARKER_LIFT_MM = 6, NEAR_CAMERA_MM = [170, 150, 230], WHOLE_RIG_FACTOR = 3.2;
  const SAVE_WAIT_MS = 3000;
  const FIRST_SEARCH_TRIES = 250;   // a short search when the card first scrolls into view, so it opens on a real result


  /* ---------- pictures: rasterise to the lab's small black-and-white grid ---------- */
  function maskFromSource(source, sourceWidth, sourceHeight) {
    const columns = DEFAULTS.pictureColumns, rows = DEFAULTS.pictureRows;
    const canvas = document.createElement('canvas'); canvas.width = columns; canvas.height = rows;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff'; context.fillRect(0, 0, columns, rows);
    context.imageSmoothingQuality = 'high';
    const scale = Math.min(columns / sourceWidth, rows / sourceHeight), width = sourceWidth * scale, height = sourceHeight * scale;
    context.drawImage(source, (columns - width) / 2, (rows - height) / 2, width, height);
    const pixels = context.getImageData(0, 0, columns, rows).data, mask = new Uint8Array(columns * rows);
    for (let i = 0; i < mask.length; i++) mask[i] = 0.299 * pixels[i * 4] + 0.587 * pixels[i * 4 + 1] + 0.114 * pixels[i * 4 + 2] < DARK_THRESHOLD ? 1 : 0;
    return mask;
  }
  function maskFromTestPicture(picture) {
    const [width, height] = TEST_PICTURE_SIZE;
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff'; context.fillRect(0, 0, width, height);
    picture.draw(context);
    return maskFromSource(canvas, width, height);
  }
  function loadImageFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), image = new Image();
      image.onload = () => { try { resolve(maskFromSource(image, image.naturalWidth || 300, image.naturalHeight || 300)); } finally { URL.revokeObjectURL(url); } };
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file could not be read as a picture.')); };
      image.src = url;
    });
  }

  /* ---------- 3D viewer (three.js r128, loaded by the page) ---------- */
  function createViewer(container, messageElement) {
    if (typeof THREE === 'undefined' || !THREE.OrbitControls) { messageElement.textContent = '3D preview needs the three.js library, which did not load.'; return null; }
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch { messageElement.textContent = '3D preview is not available in this browser.'; return null; }
    messageElement.hidden = true;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.prepend(renderer.domElement);
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x1c1d21);
    const camera = new THREE.PerspectiveCamera(40, 4 / 3, 5, 6000);
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 0.85));
    const sun = new THREE.DirectionalLight(0xffffff, 0.6); sun.position.set(200, 400, 150); scene.add(sun);
    const table = new THREE.Mesh(new THREE.CircleGeometry(TABLE_RADIUS_MM, 48), new THREE.MeshStandardMaterial({ color: 0x3a3d44, side: THREE.DoubleSide }));
    table.rotation.x = -Math.PI / 2; table.position.y = -DEFAULTS.plateMm - 0.2; scene.add(table);
    const dynamic = new THREE.Group(); scene.add(dynamic);
    let wholeRig = false, rigRadius = 600;

    const render = () => renderer.render(scene, camera);
    const placeCamera = () => {
      const factor = wholeRig ? rigRadius * WHOLE_RIG_FACTOR / Math.hypot(...NEAR_CAMERA_MM) : 1;
      camera.position.set(NEAR_CAMERA_MM[0] * factor, NEAR_CAMERA_MM[1] * factor, NEAR_CAMERA_MM[2] * factor);
      controls.target.set(0, OBJECT_CENTER_HEIGHT_MM, 0); controls.update(); render();
    };
    const resize = () => {
      const { clientWidth: width, clientHeight: height } = container; if (!width || !height) return;
      renderer.setSize(width, height, false); camera.aspect = width / height; camera.updateProjectionMatrix(); render();
    };
    controls.addEventListener('change', render);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(container); else window.addEventListener('resize', resize);

    const clearDynamic = () => {
      for (const child of [...dynamic.children]) {
        dynamic.remove(child);
        child.traverse((node) => { if (node.geometry) node.geometry.dispose(); if (node.material) { if (node.material.map) node.material.map.dispose(); node.material.dispose(); } });
      }
    };
    /** z-up millimetre triangles to the viewer's y-up space (a proper rotation, so winding stays outward). */
    const toViewerSpace = (positions) => { const out = new Float32Array(positions.length); for (let i = 0; i < positions.length; i += 3) { out[i] = positions[i]; out[i + 1] = positions[i + 2]; out[i + 2] = -positions[i + 1]; } return out; };

    return {
      /** Replaces the object, the lamp markers and the walls (each wall shows the canvas given for it). */
      update({ triangles, lamps, views, config }, wallCanvases) {
        clearDynamic();
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(toViewerSpace(triangles), 3)); geometry.computeVertexNormals();
        dynamic.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: OBJECT_COLOR, roughness: 0.8 })));
        let farthest = 150;
        lamps.forEach((lamp, index) => {
          const view = views[index], lampPoint = new THREE.Vector3(lamp.x, lamp.heightMm + LAMP_MARKER_LIFT_MM, -lamp.y);
          const marker = new THREE.Mesh(new THREE.SphereGeometry(7, 16, 12), new THREE.MeshBasicMaterial({ color: LAMP_COLOR })); marker.position.copy(lampPoint); dynamic.add(marker);
          const wallCentre = new THREE.Vector3(view.axis[0] * lamp.wallDistanceMm, 0, -view.axis[1] * lamp.wallDistanceMm);
          const wallWidth = config.pictureColumns * view.pixelMm, wallHeight = config.pictureRows * view.pixelMm;
          const texture = new THREE.CanvasTexture(wallCanvases[index]);
          const wall = new THREE.Mesh(new THREE.PlaneGeometry(wallWidth, wallHeight), new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0.75, side: THREE.DoubleSide }));
          const rightVector = new THREE.Vector3(view.right[0], 0, -view.right[1]), upVector = new THREE.Vector3(0, 1, 0), normal = new THREE.Vector3().crossVectors(rightVector, upVector);
          wall.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(rightVector, upVector, normal));
          wall.position.set(wallCentre.x, wallHeight / 2, wallCentre.z); dynamic.add(wall);
          const beam = new THREE.Line(new THREE.BufferGeometry().setFromPoints([lampPoint, new THREE.Vector3(wallCentre.x, OBJECT_CENTER_HEIGHT_MM, wallCentre.z)]), new THREE.LineBasicMaterial({ color: LAMP_COLOR, transparent: true, opacity: 0.35 }));
          dynamic.add(beam);
          farthest = Math.max(farthest, lamp.lightDistanceMm, lamp.wallDistanceMm + wallWidth / 2);
        });
        rigRadius = farthest; if (wholeRig) placeCamera(); else render();
      },
      showWholeRig(value) { wholeRig = value; placeCamera(); },
      resetCamera: placeCamera,
      resize, renderer,
    };
  }

  /* ---------- saving a file: the page's artifact download service where there is one, otherwise a normal download ---------- */
  async function saveFile(filename, blob) {
    const waitUntil = Date.now() + SAVE_WAIT_MS;
    while (!(window.shadeTool && window.shadeTool.state && window.shadeTool.state.downloads) && Date.now() < waitUntil && window.claude) await new Promise((r) => setTimeout(r, 200));
    const service = window.shadeTool && window.shadeTool.state && window.shadeTool.state.downloads;
    if (service) { await service.save({ filename, data: blob }); return 'saved'; }
    const url = URL.createObjectURL(blob), anchor = document.createElement('a');
    anchor.href = url; anchor.download = filename; document.body.appendChild(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return 'downloaded';
  }

  /* ---------- the card ---------- */
  function buildCard() {
    const section = document.createElement('section');
    section.className = 'card sculpture-lab'; section.id = 'sculptureLab'; section.setAttribute('aria-labelledby', 'lab-title'); section.style.marginTop = '20px';
    section.innerHTML = `
      <h2 id="lab-title">Sculpture lab: several lamps, one object</h2>
      <p class="note" style="margin:0 0 12px">One printed object, two or three small lamps, a wall for each. Every lamp throws its own picture on its own wall. The learner moves the lamps and fits the pictures; the object is what is left when everything that would spoil a shadow is carved away. It comes as one piece on a round base plate. Loose parts, such as the stars beside a moon, are held by thin struts, which show as thin lines in the shadow. Simulation only, nothing printed yet.</p>
      <div class="lab-layout">
        <div>
          <label class="lab-field">Number of lamps<select id="lab-lampCount" aria-label="Number of lamps">${LAMP_COUNTS.map((count) => `<option value="${count}">${count} lamps, ${count} pictures</option>`).join('')}</select></label>
          <div class="lab-pickers">
            ${PICTURE_LABELS.map((letter) => `<div class="lab-picker" id="lab-picker${letter}"><strong>Picture for lamp ${letter}</strong><div class="lab-picker-row"><select id="lab-pick${letter}" aria-label="Picture for lamp ${letter}"></select><label class="btn small file">Use my own<input type="file" id="lab-file${letter}" accept="image/*,.svg"></label></div></div>`).join('')}
          </div>
          <label class="lab-field">How the pictures are fitted<select id="lab-fit" aria-label="How the pictures are fitted"></select></label>
          <label class="lab-field"><span>Lamps stand above the base plate by <output id="lab-lampHeightOutput"></output></span><input type="range" id="lab-lampHeight" min="0" max="${LAMP_HEIGHT_MAX_MM}" step="${LAMP_HEIGHT_STEP_MM}" value="0"></label>
          <label class="lab-field"><span>Tries per search <output id="lab-triesOutput"></output></span><input type="range" id="lab-tries" min="${TRIES_MIN}" max="${TRIES_MAX}" step="${TRIES_STEP}" value="${TRIES_DEFAULT}"></label>
          <div class="btns" style="margin-top:12px"><button type="button" class="btn primary" id="lab-learn">Find lamp positions</button><button type="button" class="btn" id="lab-stop" disabled>Stop</button><button type="button" class="btn" id="lab-reset">Start over</button></div>
          <progress id="lab-progress" max="1" value="0" hidden aria-label="Search progress"></progress>
          <p class="status" id="lab-status" role="status" aria-live="polite"></p>
          <dl class="stats lab-stats" id="lab-stats"></dl>
          <p class="lab-rig" id="lab-rig"></p>
          <div class="btns" style="margin-top:10px"><button type="button" class="btn primary" id="lab-download" disabled>Download STL and lamp positions (zip)</button></div>
          <p class="note" id="lab-downloadNote"></p>
        </div>
        <div class="lab-views">
          <div class="lab-viewer" id="lab-viewer"><div class="lab-viewer-message" id="lab-viewerMessage">Preparing the 3D view…</div>
            <div class="lab-viewer-tools"><button type="button" id="lab-camNear">Object</button><button type="button" id="lab-camRig">Whole set-up</button></div></div>
          <div class="lab-walls">
            ${PICTURE_LABELS.map((letter) => `<figure class="lab-wall" id="lab-figure${letter}"><canvas id="lab-wall${letter}" width="${DEFAULTS.pictureColumns}" height="${DEFAULTS.pictureRows}" role="img" aria-label="Wall of lamp ${letter}: wanted and simulated shadow"></canvas><figcaption id="lab-caption${letter}"></figcaption></figure>`).join('')}
          </div>
          <div class="lab-legend"><span><i style="background:rgb(${WALL_COLORS.both})"></i>shadow where wanted</span><span><i style="background:rgb(${WALL_COLORS.extra})"></i>stray shadow</span><span><i style="background:rgb(${WALL_COLORS.missing})"></i>missing shadow</span></div>
        </div>
      </div>
      <details class="builder">
        <summary>Fine-tune the numbers by hand</summary>
        <p class="note" style="margin:6px 0 0">These are the numbers the learner changes (the "genome"). Move one and the object and shadows update.</p>
        <div class="lab-genes" id="lab-genes"></div>
      </details>`;
    return section;
  }

  function startCard() {
    const section = buildCard();
    const anchor = document.getElementById('hiddenShapes');
    if (anchor) anchor.insertAdjacentElement('afterend', section); else (document.querySelector('main') || document.body).appendChild(section);
    const $ = (id) => section.querySelector(`#lab-${id}`);
    const byLetter = (name) => PICTURE_LABELS.map((letter) => $(name + letter));
    const el = { pickers: byLetter('picker'), picks: byLetter('pick'), files: byLetter('file'), figures: byLetter('figure'), walls: byLetter('wall'), captions: byLetter('caption'), lampCount: $('lampCount'), lampHeight: $('lampHeight'), lampHeightOutput: $('lampHeightOutput'), fit: $('fit'), tries: $('tries'), triesOutput: $('triesOutput'), learn: $('learn'), stop: $('stop'), reset: $('reset'), progress: $('progress'), status: $('status'), stats: $('stats'), rig: $('rig'), download: $('download'), downloadNote: $('downloadNote'), viewer: $('viewer'), viewerMessage: $('viewerMessage'), genes: $('genes'), camNear: $('camNear'), camRig: $('camRig') };

    const testPictures = typeof TEST_PICTURES !== 'undefined' ? TEST_PICTURES : [];
    const state = {
      pictures: DEFAULT_PICTURE_IDS.map((id) => ({ id, custom: null })), lampCount: LAMP_COUNTS[0],
      fit: DEFAULT_FIT, vector: [], problem: null, search: null, object: null, running: false, runToken: 0, buildToken: 0, isBuilding: false, viewer: null, viewerReady: false,
    };
    const maskCache = new Map();
    const maskFor = (id) => { if (!maskCache.has(id)) maskCache.set(id, maskFromTestPicture(testPictures.find((p) => p.id === id))); return maskCache.get(id); };
    const pictureName = (index) => { const picture = state.pictures[index]; return picture.custom ? picture.custom.name : (testPictures.find((p) => p.id === picture.id) || {}).name || picture.id; };

    /* ----- controls ----- */
    function fillPicker(select, index) {
      const groups = new Map();
      for (const picture of testPictures) { if (!groups.has(picture.group)) groups.set(picture.group, []); groups.get(picture.group).push(picture); }
      select.innerHTML = '';
      for (const [group, pictures] of groups) {
        const optgroup = document.createElement('optgroup'); optgroup.label = group;
        for (const picture of pictures) { const option = document.createElement('option'); option.value = picture.id; option.textContent = picture.name; optgroup.appendChild(option); }
        select.appendChild(optgroup);
      }
      select.value = state.pictures[index].id;
    }
    function ensureCustomOption(select, index) {
      let option = select.querySelector('option[value="custom"]');
      if (!option) { option = document.createElement('option'); option.value = 'custom'; select.prepend(option); }
      option.textContent = `My picture: ${state.pictures[index].custom.name}`;
    }
    for (const [name, fit] of Object.entries(PICTURE_FITS)) { const option = document.createElement('option'); option.value = name; option.textContent = fit.label; el.fit.appendChild(option); }
    el.fit.value = state.fit;
    el.triesOutput.textContent = el.tries.value;
    el.tries.addEventListener('input', () => { el.triesOutput.textContent = el.tries.value; });

    function pickPicture(index, select) {
      state.pictures[index].id = select.value;   // 'custom' keeps the picture the person loaded
      problemChanged(true);
    }
    el.picks.forEach((select, index) => select.addEventListener('change', () => pickPicture(index, select)));
    el.lampCount.addEventListener('change', () => { state.lampCount = Number(el.lampCount.value); showLampCount(); problemChanged(true); });
    function showLampCount() { for (const list of [el.pickers, el.figures]) list.forEach((element, index) => { element.hidden = index >= state.lampCount; }); }
    const showLampHeight = () => { el.lampHeightOutput.textContent = `${el.lampHeight.value} mm`; };
    el.lampHeight.addEventListener('input', showLampHeight);
    el.lampHeight.addEventListener('change', () => problemChanged(false));
    el.fit.addEventListener('change', () => { state.fit = el.fit.value; problemChanged(true); });
    for (const [index, input] of el.files.entries()) {
      const select = el.picks[index];
      input.addEventListener('change', async () => {
        const file = input.files && input.files[0]; if (!file) return;
        try {
          const mask = await loadImageFile(file);
          state.pictures[index].custom = { name: file.name.slice(0, 30), mask }; state.pictures[index].id = 'custom';
          ensureCustomOption(select, index); select.value = 'custom'; problemChanged(true);
        } catch (error) { setStatus(error.message, true); }
        input.value = '';
      });
    }

    /* ----- gene sliders ----- */
    let geneInputs = [];
    function buildGeneSliders() {
      el.genes.innerHTML = '';
      geneInputs = state.problem.genes.map((gene, index) => {
        const wrapper = document.createElement('label'); wrapper.className = 'lab-gene';
        wrapper.innerHTML = `<span>${escapeHtml(gene.label)}<output></output></span><input type="range" min="${gene.min}" max="${gene.max}" step="${gene.step}" aria-label="${escapeHtml(gene.label)}">`;
        const input = wrapper.querySelector('input'), output = wrapper.querySelector('output');
        input.addEventListener('input', () => { state.vector[index] = Number(input.value); showGeneValue(index); scheduleRefresh(); });
        el.genes.appendChild(wrapper);
        return { input, output, gene };
      });
      syncGenes();
    }
    function showGeneValue(index) { const { input, output, gene } = geneInputs[index]; input.value = state.vector[index]; output.textContent = `${gene.step < 1 ? state.vector[index].toFixed(2) : Math.round(state.vector[index])}${gene.unit}`; }
    function syncGenes() { geneInputs.forEach((_, index) => showGeneValue(index)); }
    function setControlsEnabled(enabled) {
      for (const control of [...el.picks, ...el.files, el.lampCount, el.lampHeight, el.fit, el.tries, el.reset, ...geneInputs.map((g) => g.input)]) control.disabled = !enabled;
      el.learn.disabled = !enabled; el.stop.disabled = enabled;
    }

    /* ----- drawing ----- */
    function setStatus(text, isError = false) { el.status.textContent = text; el.status.classList.toggle('error', isError); }
    function drawWall(canvas, wanted, shadow) {
      const context = canvas.getContext('2d'), image = context.createImageData(canvas.width, canvas.height);
      for (let i = 0; i < wanted.length; i++) {
        const color = shadow[i] ? (wanted[i] ? WALL_COLORS.both : WALL_COLORS.extra) : (wanted[i] ? WALL_COLORS.missing : WALL_COLORS.background);
        image.data[i * 4] = color[0]; image.data[i * 4 + 1] = color[1]; image.data[i * 4 + 2] = color[2]; image.data[i * 4 + 3] = 255;
      }
      context.putImageData(image, 0, 0);
    }
    function showObject(object) {
      state.object = object;
      if (object.clipped) { el.download.disabled = true; setStatus('This setting would cut a picture off at the edge, so there is no object. Move the sliders back or press "Start over".', true); return; }
      object.walls.forEach((wall, index) => {
        drawWall(el.walls[index], object.placed[index], wall.shadow);
        el.captions[index].textContent = `Lamp ${PICTURE_LABELS[index]}: ${pictureName(index)}, ${formatPercent(wall.match)} match`;
      });
      const facts = [
        ['Worst of the shadows', formatPercent(object.worst), object.worst < 0.7],
        ['Struts for loose parts', String(object.strutCount), false],
        ['Loose parts left out', String(object.droppedCount), false],
        ['Object size', object.size.map((side) => Math.round(side)).join(' × ') + ' mm', false],
        ['Triangles', String(object.triangles.length / 9), false],
      ];
      el.stats.innerHTML = facts.map(([label, value, bad]) => `<div><dt>${escapeHtml(label)}</dt><dd${bad ? ' class="bad"' : ''}>${escapeHtml(value)}</dd></div>`).join('');
      el.rig.innerHTML = object.lamps.map((lamp) => `<b>Lamp ${lamp.picture}</b>: ${Math.round(lamp.lightDistanceMm)} mm from the object at ${Math.round(lamp.azimuthDeg)}°, wall ${Math.round(lamp.wallDistanceMm)} mm behind it.`).join('<br>');
      el.download.disabled = false;
      el.downloadNote.textContent = 'The STL is one piece with a smooth surface. Notches in the rim of the plate point to the lamps: one for lamp A, two for lamp B' + (state.lampCount > 2 ? ', three for lamp C.' : '.');
      updateViewer();
    }
    function updateViewer() { if (state.viewer && state.object && !state.object.clipped) state.viewer.update(state.object, el.walls); }

    /* ----- computing ----- */
    function rebuildProblem() {
      const masks = state.pictures.slice(0, state.lampCount).map((picture) => (picture.id === 'custom' && picture.custom ? picture.custom.mask : maskFor(picture.id)));
      state.problem = SculptureLab.makeProblem(masks, state.fit, { lampHeightMm: Number(el.lampHeight.value) });
    }
    /** Builds and shows the object of the current numbers, in short slices. A newer call replaces an older one, which then resolves with null. */
    async function refreshNow() {
      const token = ++state.buildToken; state.isBuilding = true;
      const object = await SlicedRun.runInSlices(SculptureLab.buildObject(state.vector.slice(), state.problem), { isCancelled: () => token !== state.buildToken });
      if (token !== state.buildToken) return null;
      state.isBuilding = false; showObject(object);
      return object;
    }
    let refreshTimer = null;
    function scheduleRefresh() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => { if (!state.running) refreshNow(); }, GENE_DEBOUNCE_MS); }
    function problemChanged(resetGenome) {
      if (state.running) return;
      rebuildProblem();
      if (resetGenome) state.vector = SculptureLab.startVector(state.problem.genes);
      buildGeneSliders(); refreshNow();
      setStatus('Changed. Press "Find lamp positions" to search.');
    }

    /** Shows the best numbers found; `describe(object)` gives the closing words once the object is built. */
    async function finishSearch(describe) {
      syncGenes();
      const object = await refreshNow();
      state.running = false; setControlsEnabled(true); el.progress.hidden = true;
      if (object && !object.clipped) setStatus(describe(object));
    }
    /** The search as a sliced calculation: one try per step. */
    function* searchSteps(search, total) { let current = search.state(); while (current.tries < total) { current = search.step(1); yield current; } }
    async function learn(total = Number(el.tries.value)) {
      if (state.running) return;
      const search = state.search = SculptureLab.createSearch(state.problem, { startVector: state.vector, seed: Math.floor(Math.random() * 1e9) });
      state.running = true; const token = ++state.runToken; setControlsEnabled(false);
      el.progress.hidden = false; el.progress.max = total; el.progress.value = 0;
      const startedAt = performance.now(); let lastBuild = startedAt;
      const showProgress = (current) => {
        el.progress.value = current.tries; state.vector = current.best;
        setStatus(`Searching… try ${current.tries} of ${total}, best worst-shadow match about ${formatPercent(current.bestResult.worstHeld)}`);
        if (!state.isBuilding && performance.now() - lastBuild > REBUILD_INTERVAL_MS) { lastBuild = performance.now(); syncGenes(); refreshNow(); }
      };
      await SlicedRun.runInSlices(searchSteps(search, total), { isCancelled: () => token !== state.runToken, onProgress: showProgress });
      if (token !== state.runToken) return;   // "Stop" shows the result itself
      state.vector = search.state().best;
      const seconds = Math.round((performance.now() - startedAt) / 1000);
      await finishSearch((object) => `Done in ${seconds} s (simulation only). Worst shadow matches ${formatPercent(object.worst)}; press the button again to keep improving.`);
    }
    el.tries.addEventListener('input', () => { });
    el.learn.addEventListener('click', () => learn());
    el.stop.addEventListener('click', () => { if (!state.running) return; state.runToken++; el.stop.disabled = true; finishSearch(() => 'Stopped. The best setting found so far is shown.'); });
    el.reset.addEventListener('click', () => { if (state.running) return; state.vector = SculptureLab.startVector(state.problem.genes); syncGenes(); refreshNow(); setStatus('Back to the starting lamp positions.'); });

    el.download.addEventListener('click', async () => {
      const object = state.object; if (!object || object.clipped) return;
      try {
        const stl = SculptureLab.binaryStl(object.triangles), readme = SculptureLab.describeRig(object);
        let blob, filename;
        if (typeof JSZip !== 'undefined') { const zip = new JSZip(); zip.file('sculpture.stl', stl); zip.file('lamp-positions.txt', readme); blob = await zip.generateAsync({ type: 'blob' }); filename = 'sculpture.zip'; }
        else { blob = new Blob([stl], { type: 'model/stl' }); filename = 'sculpture.stl'; }
        const how = await saveFile(filename, blob);
        setStatus(how === 'saved' ? 'Saved.' : 'Download started.');
      } catch (error) { setStatus(`Could not save the file: ${error.message}`, true); }
    });
    el.camNear.addEventListener('click', () => state.viewer && state.viewer.showWholeRig(false));
    el.camRig.addEventListener('click', () => state.viewer && state.viewer.showWholeRig(true));

    /* ----- start: fill the pickers; the 3D view and a first search wait until the card comes near the screen ----- */
    if (!testPictures.length) { setStatus('The built-in test pictures are missing, so only your own pictures can be used.', true); }
    el.picks.forEach(fillPicker); showLampCount(); showLampHeight();
    // The card is hidden until its tab opens, so nothing is calculated before it comes near the screen.
    const startViewer = () => {
      if (state.viewerReady) return; state.viewerReady = true;
      try {
        state.viewer = createViewer(el.viewer, el.viewerMessage);
        if (state.viewer) { state.viewer.resize(); state.viewer.resetCamera(); }
        rebuildProblem(); state.vector = SculptureLab.startVector(state.problem.genes); buildGeneSliders(); refreshNow();
        learn(FIRST_SEARCH_TRIES);
      } catch (error) { console.error('Sculpture lab', error); setStatus('The lab could not start: ' + error.message, true); }
    };
    if (typeof IntersectionObserver !== 'undefined') { const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { observer.disconnect(); startViewer(); } }, { rootMargin: '300px' }); observer.observe(section); } else startViewer();

    window.sculptureLab = { state, refreshNow, learn, startViewer };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startCard); else startCard();
})();
