/* Sculpture lab card: pick two pictures, let the learner find lamp positions and picture placements, look at the
 * carved object in 3D, check both shadows, download the STL. Needs SculptureLab (sculpture-lab-core.js) and the
 * page's TEST_PICTURES. The card builds itself and inserts after the "Hidden shapes" card; it touches no other part
 * of the page. All numbers are simulation only. */
(function () {
  'use strict';
  if (typeof SculptureLab === 'undefined') { console.warn('Sculpture lab: core script missing, card not added.'); return; }

  const { DEFAULTS, GENES, PICTURE_FITS } = SculptureLab;
  const TEST_PICTURE_SIZE = [1200, 800];
  const DEFAULT_PICTURE_IDS = ['star', 'cat'];
  const DEFAULT_FIT = 'stretch-rows';
  const TRIES_MIN = 100, TRIES_MAX = 3000, TRIES_STEP = 100, TRIES_DEFAULT = 600;
  const TIME_SLICE_MS = 40, REDRAW_INTERVAL_MS = 700, GENE_DEBOUNCE_MS = 150, FIRST_DRAW_DELAY_MS = 250;
  const DARK_THRESHOLD = 128;
  const WALL_COLORS = { background: [243, 231, 210], both: [34, 34, 40], extra: [214, 69, 61], missing: [111, 168, 220] };
  const OBJECT_COLOR = 0xd9a35b, LAMP_COLOR = 0xffd27a;
  const OBJECT_CENTER_HEIGHT_MM = 40, NEAR_CAMERA_MM = [170, 150, 230], WHOLE_RIG_FACTOR = 3.2;
  const SAVE_WAIT_MS = 3000;
  const FIRST_SEARCH_TRIES = 250;   // a short search when the card first scrolls into view, so it opens on a real result

  const percent = (fraction) => `${Math.round(fraction * 100)} %`;
  const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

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
    const table = new THREE.Mesh(new THREE.CircleGeometry(70, 48), new THREE.MeshStandardMaterial({ color: 0x3a3d44, side: THREE.DoubleSide }));
    table.rotation.x = -Math.PI / 2; table.position.y = -0.2; scene.add(table);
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
      update(positions, lamps, views, wallCanvases, config) {
        clearDynamic();
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(toViewerSpace(positions), 3)); geometry.computeVertexNormals();
        dynamic.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: OBJECT_COLOR, roughness: 0.8 })));
        let farthest = 150;
        lamps.forEach((lamp, index) => {
          const view = views[index], lampPoint = new THREE.Vector3(lamp.x, 6, -lamp.y);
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
      <h2 id="lab-title">Sculpture lab: two lamps, one object</h2>
      <p class="note" style="margin:0 0 12px">One printed object, two small lamps, two walls. Lamp A throws picture A on its wall and lamp B throws picture B on another wall. The learner moves the lamps and fits the pictures; the object is whatever is left when every block that would spoil a shadow is carved away. Parts that would float are left out. Simulation only, nothing printed yet: pictures with very different shapes (the moon and a house, for example) do not work.</p>
      <div class="lab-layout">
        <div>
          <div class="lab-pickers">
            <div class="lab-picker"><strong>Picture for lamp A</strong><div class="lab-picker-row"><select id="lab-pickA" aria-label="Picture for lamp A"></select><label class="btn small file">Use my own<input type="file" id="lab-fileA" accept="image/*,.svg"></label></div></div>
            <div class="lab-picker"><strong>Picture for lamp B</strong><div class="lab-picker-row"><select id="lab-pickB" aria-label="Picture for lamp B"></select><label class="btn small file">Use my own<input type="file" id="lab-fileB" accept="image/*,.svg"></label></div></div>
          </div>
          <label class="lab-field">How the pictures are fitted<select id="lab-fit" aria-label="How the pictures are fitted"></select></label>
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
            <figure class="lab-wall"><canvas id="lab-wallA" width="${DEFAULTS.pictureColumns}" height="${DEFAULTS.pictureRows}" role="img" aria-label="Wall of lamp A: wanted and simulated shadow"></canvas><figcaption id="lab-captionA"></figcaption></figure>
            <figure class="lab-wall"><canvas id="lab-wallB" width="${DEFAULTS.pictureColumns}" height="${DEFAULTS.pictureRows}" role="img" aria-label="Wall of lamp B: wanted and simulated shadow"></canvas><figcaption id="lab-captionB"></figcaption></figure>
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
    const el = { pickA: $('pickA'), pickB: $('pickB'), fileA: $('fileA'), fileB: $('fileB'), fit: $('fit'), tries: $('tries'), triesOutput: $('triesOutput'), learn: $('learn'), stop: $('stop'), reset: $('reset'), progress: $('progress'), status: $('status'), stats: $('stats'), rig: $('rig'), download: $('download'), downloadNote: $('downloadNote'), viewer: $('viewer'), viewerMessage: $('viewerMessage'), wallA: $('wallA'), wallB: $('wallB'), captionA: $('captionA'), captionB: $('captionB'), genes: $('genes'), camNear: $('camNear'), camRig: $('camRig') };

    const testPictures = typeof TEST_PICTURES !== 'undefined' ? TEST_PICTURES : [];
    const state = {
      pictures: [{ id: DEFAULT_PICTURE_IDS[0], name: '', mask: null, custom: null }, { id: DEFAULT_PICTURE_IDS[1], name: '', mask: null, custom: null }],
      fit: DEFAULT_FIT, vector: SculptureLab.startVector(), problem: null, detail: null, search: null, running: false, runToken: 0, viewer: null, viewerReady: false,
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
    el.pickA.addEventListener('change', () => pickPicture(0, el.pickA));
    el.pickB.addEventListener('change', () => pickPicture(1, el.pickB));
    el.fit.addEventListener('change', () => { state.fit = el.fit.value; problemChanged(true); });
    for (const [index, input, select] of [[0, el.fileA, el.pickA], [1, el.fileB, el.pickB]]) {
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
    const geneInputs = GENES.map((gene, index) => {
      const wrapper = document.createElement('label'); wrapper.className = 'lab-gene';
      wrapper.innerHTML = `<span>${escapeHtml(gene.label)}<output></output></span><input type="range" min="${gene.min}" max="${gene.max}" step="${gene.step}" aria-label="${escapeHtml(gene.label)}">`;
      const input = wrapper.querySelector('input'), output = wrapper.querySelector('output');
      input.addEventListener('input', () => { state.touched = true; state.vector[index] = Number(input.value); showGeneValue(index); scheduleRefresh(); });
      el.genes.appendChild(wrapper);
      return { input, output, gene };
    });
    function showGeneValue(index) { const { input, output, gene } = geneInputs[index]; input.value = state.vector[index]; output.textContent = `${gene.step < 1 ? state.vector[index].toFixed(2) : Math.round(state.vector[index])}${gene.unit}`; }
    function syncGenes() { geneInputs.forEach((_, index) => showGeneValue(index)); }
    function setControlsEnabled(enabled) {
      for (const control of [el.pickA, el.pickB, el.fit, el.tries, el.reset, el.fileA, el.fileB, ...geneInputs.map((g) => g.input)]) control.disabled = !enabled;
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
    function objectExtent(detail) {
      const { grid, held } = detail; let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, maxZ = 0;
      for (let iz = 0; iz < grid.cellsZ; iz++) for (let iy = 0; iy < grid.cellsXY; iy++) for (let ix = 0; ix < grid.cellsXY; ix++) if (held[SculptureLab.voxelIndex(grid, ix, iy, iz)]) { minX = Math.min(minX, ix); maxX = Math.max(maxX, ix + 1); minY = Math.min(minY, iy); maxY = Math.max(maxY, iy + 1); maxZ = Math.max(maxZ, iz + 1); }
      return maxZ ? { width: (maxX - minX) * grid.voxelMm, depth: (maxY - minY) * grid.voxelMm, height: maxZ * grid.voxelMm } : null;
    }
    function showDetail(detail) {
      state.detail = detail;
      if (detail.clipped) { setStatus('This setting would cut a picture off at the edge, so there is no object. Move the sliders back or press "Start over".', true); return; }
      drawWall(el.wallA, detail.placed[0], detail.walls[0].heldShadow); drawWall(el.wallB, detail.placed[1], detail.walls[1].heldShadow);
      el.captionA.textContent = `Lamp A: ${pictureName(0)}, ${percent(detail.walls[0].held.match)} match`;
      el.captionB.textContent = `Lamp B: ${pictureName(1)}, ${percent(detail.walls[1].held.match)} match`;
      const extent = objectExtent(detail), triangles = SculptureLab.voxelSurface(detail.grid, detail.held);
      detail.triangles = triangles;
      const facts = [
        ['Worst of the two shadows', percent(detail.worstHeld), detail.worstHeld < 0.7],
        ['Pieces', String(detail.pieceCount), detail.pieceCount > 3],
        ['Parts touching the table', percent(detail.supportedShare), detail.supportedShare < 0.6],
        ['Object size', extent ? `${Math.round(extent.width)} × ${Math.round(extent.depth)} × ${Math.round(extent.height)} mm` : 'empty', !extent],
        ['Triangles', triangles.length ? String(triangles.length / 9) : '0', false],
      ];
      el.stats.innerHTML = facts.map(([label, value, bad]) => `<div><dt>${escapeHtml(label)}</dt><dd${bad ? ' class="bad"' : ''}>${escapeHtml(value)}</dd></div>`).join('');
      el.rig.innerHTML = detail.lamps.map((lamp) => `<b>Lamp ${lamp.picture}</b>: ${Math.round(lamp.lightDistanceMm)} mm from the object at ${Math.round(lamp.azimuthDeg)}°, wall ${Math.round(lamp.wallDistanceMm)} mm behind it.`).join('<br>');
      el.download.disabled = !triangles.length;
      el.downloadNote.textContent = triangles.length ? 'The STL holds only the parts that touch the table. Blocks are 2 mm; the surface is stepped, not smoothed.' : '';
      updateViewer();
    }
    function updateViewer() {
      const detail = state.detail; if (!detail || detail.clipped || !state.viewer) return;
      state.viewer.update(detail.triangles, detail.lamps, detail.views, [el.wallA, el.wallB], detail.config);
    }

    /* ----- computing ----- */
    function rebuildProblem() {
      const masks = state.pictures.map((picture, index) => (picture.id === 'custom' && picture.custom ? picture.custom.mask : maskFor(picture.id)));
      state.problem = SculptureLab.makeProblem(masks, state.fit);
    }
    function refreshNow() { if (!state.problem) rebuildProblem(); showDetail(SculptureLab.evaluate(state.vector, state.problem, true)); }
    let refreshTimer = null;
    function scheduleRefresh() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => { if (!state.running) refreshNow(); }, GENE_DEBOUNCE_MS); }
    function problemChanged(resetGenome) {
      if (state.running) return;
      state.touched = true;
      state.problem = null;
      if (resetGenome) state.vector = SculptureLab.startVector();
      syncGenes(); setStatus(''); refreshNow();
      setStatus('Pictures changed. Press "Find lamp positions" to search.');
    }

    function finishSearch(message) {
      state.running = false; setControlsEnabled(true); el.progress.hidden = true;
      syncGenes(); refreshNow(); setStatus(message);
    }
    function learn(total = Number(el.tries.value)) {
      if (state.running) return;
      rebuildProblem();
      state.search = SculptureLab.createSearch(state.problem, { startVector: state.vector, seed: Math.floor(Math.random() * 1e9) });
      state.running = true; const token = ++state.runToken; setControlsEnabled(false);
      el.progress.hidden = false; el.progress.max = total; el.progress.value = 0;
      const startedAt = performance.now(); let lastRedraw = 0;
      const tick = () => {
        if (token !== state.runToken) return;
        const sliceStart = performance.now(); let current = state.search.state();
        while (current.tries < total && performance.now() - sliceStart < TIME_SLICE_MS) current = state.search.step(1);
        el.progress.value = current.tries; state.vector = current.best;
        setStatus(`Searching… try ${current.tries} of ${total}, best worst-shadow match ${percent(current.bestResult.worstHeld)}`);
        if (performance.now() - lastRedraw > REDRAW_INTERVAL_MS) { lastRedraw = performance.now(); syncGenes(); showDetail(SculptureLab.evaluate(state.vector, state.problem, true)); }
        if (current.tries >= total) finishSearch(`Done in ${Math.round((performance.now() - startedAt) / 1000)} s (simulation only). Worst shadow matches ${percent(current.bestResult.worstHeld)}; press the button again to keep improving.`);
        else setTimeout(tick, 0);
      };
      setTimeout(tick, 0);
    }
    el.tries.addEventListener('input', () => { state.touched = true; });
    el.learn.addEventListener('click', () => learn());
    el.stop.addEventListener('click', () => { if (!state.running) return; state.runToken++; finishSearch('Stopped. The best setting found so far is shown.'); });
    el.reset.addEventListener('click', () => { if (state.running) return; state.vector = SculptureLab.startVector(); syncGenes(); refreshNow(); setStatus('Back to the starting lamp positions.'); });

    el.download.addEventListener('click', async () => {
      const detail = state.detail; if (!detail || !detail.triangles || !detail.triangles.length) return;
      try {
        const stl = SculptureLab.binaryStl(detail.triangles), readme = SculptureLab.describeRig(detail.lamps, detail);
        let blob, filename;
        if (typeof JSZip !== 'undefined') { const zip = new JSZip(); zip.file('sculpture.stl', stl); zip.file('lamp-positions.txt', readme); blob = await zip.generateAsync({ type: 'blob' }); filename = 'sculpture-two-lamps.zip'; }
        else { blob = new Blob([stl], { type: 'model/stl' }); filename = 'sculpture-two-lamps.stl'; }
        const how = await saveFile(filename, blob);
        setStatus(how === 'saved' ? 'Saved.' : 'Download started.');
      } catch (error) { setStatus(`Could not save the file: ${error.message}`, true); }
    });
    el.camNear.addEventListener('click', () => state.viewer && state.viewer.showWholeRig(false));
    el.camRig.addEventListener('click', () => state.viewer && state.viewer.showWholeRig(true));

    /* ----- start: fill pickers, draw once, set up the 3D view when the card comes near the screen ----- */
    if (!testPictures.length) { setStatus('The built-in test pictures are missing, so only your own pictures can be used.', true); }
    fillPicker(el.pickA, 0); fillPicker(el.pickB, 1); syncGenes();
    const firstDraw = () => { try { refreshNow(); setStatus('Press "Find lamp positions" to let the learner search.'); } catch (error) { console.error('Sculpture lab', error); setStatus('The lab could not start: ' + error.message, true); } };
    setTimeout(firstDraw, FIRST_DRAW_DELAY_MS);
    const startViewer = () => { if (state.viewerReady) return; state.viewerReady = true; if (!state.running && !state.touched) learn(FIRST_SEARCH_TRIES); state.viewer = createViewer(el.viewer, el.viewerMessage); if (state.viewer) { state.viewer.resize(); state.viewer.resetCamera(); updateViewer(); } };
    if (typeof IntersectionObserver !== 'undefined') { const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { observer.disconnect(); startViewer(); } }, { rootMargin: '300px' }); observer.observe(section); } else startViewer();

    window.sculptureLab = { state, refreshNow, learn, startViewer };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startCard); else startCard();
})();
