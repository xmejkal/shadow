/* Shadow art app: UI, shadow simulation, 3D preview and STL export. Engine-agnostic. */
'use strict';

/* Engine registry: add new engines here (each lives in js/engines/). */
const SHADE_ENGINES = [cylinderStencilEngine, standingBlocksEngine];
const findEngine = (engineId) => SHADE_ENGINES.find((engine) => engine.id === engineId) || SHADE_ENGINES[0];

/* ------------------------------------------------------------------ *
 * Shadow simulation (engine-agnostic)
 * ------------------------------------------------------------------ */
/**
 * Renders what the surface would show. Quick mode (slider dragging) uses a smaller image
 * and a single point-light sample so it keeps up with the pointer.
 */
function simulateShadow(design, target, isQuick = false) {
  const longSidePx = isQuick ? QUICK_PREVIEW_LONG_SIDE_PX : SIMULATION_LONG_SIDE_PX;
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
};
const state = { quickPreviewPending: false, settings: loadSettings(), sourceLuminance: null, target: null, ledPosition: null, design: null, simulation: null, triangles: null, view: 'target', regenerateTimer: 0, downloads: null };

function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}') }; }
  catch { return { ...DEFAULT_SETTINGS }; }
}
function saveSettings() { try { localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(state.settings)); } catch { /* storage unavailable: fine */ } }

function setStatus(message, isError = false) { elements.status.textContent = message; elements.status.classList.toggle('error', isError); }

/** Fields without an `engines` list are shared by every engine. */
const isFieldForEngine = (field, engineId) => !field.engines || field.engines.includes(engineId);
function renderSettingsForm() {
  const visibleFields = SETTINGS_SCHEMA.filter((field) => isFieldForEngine(field, state.settings.engineId));
  const groups = [...new Set(visibleFields.map((field) => field.group))];
  elements.settingsForm.innerHTML = groups.map((group) => `<fieldset><legend>${group}</legend>${visibleFields.filter((field) => field.group === group).map(renderField).join('')}</fieldset>`).join('');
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
  syncSliderToSetting(key);
  if (key === 'engineId' && event.type === 'change') { renderSettingsForm(); renderSliders(); setView(state.view); }
  if (key === 'darknessThreshold' || key === 'invertImage') rebuildTargetMask();
  scheduleRegenerate();
}

/* ---------- Loading pictures ---------- */
function loadTargetFromDrawing(width, height, draw) {
  const scale = Math.min(1, MAX_IMAGE_SIDE_PX / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
  draw(context, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const luminance = new Float32Array(canvas.width * canvas.height);
  for (let index = 0; index < luminance.length; index++) luminance[index] = (0.2126 * pixels[index * 4] + 0.7152 * pixels[index * 4 + 1] + 0.0722 * pixels[index * 4 + 2]) / 255;
  state.sourceLuminance = { widthPx: canvas.width, heightPx: canvas.height, luminance };
  state.ledPosition = { xPx: canvas.width / 2, yPx: canvas.height / 2 };
  elements.wallCanvas.width = canvas.width; elements.wallCanvas.height = canvas.height;
  rebuildTargetMask();
  setView('target');
  scheduleRegenerate(0);
}
function rebuildTargetMask() {
  const source = state.sourceLuminance;
  if (!source) return;
  const darkMask = new Uint8Array(source.luminance.length);
  for (let index = 0; index < darkMask.length; index++) {
    const isDark = 1 - source.luminance[index] >= state.settings.darknessThreshold;
    darkMask[index] = isDark !== state.settings.invertImage ? 1 : 0;
  }
  state.target = { widthPx: source.widthPx, heightPx: source.heightPx, darkMask };
}
function loadImageFile(file) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => {
    const width = image.naturalWidth || 1000, height = image.naturalHeight || 750;
    try { loadTargetFromDrawing(width, height, (context, w, h) => context.drawImage(image, 0, 0, w, h)); setStatus(`Loaded ${file.name}.`); }
    catch { setStatus('Could not read that picture. Try a PNG.', true); }
    URL.revokeObjectURL(url);
  };
  image.onerror = () => { setStatus('Could not open that file as a picture.', true); URL.revokeObjectURL(url); };
  image.src = url;
}

const SAMPLE_DRAWINGS = {
  bird: {
    width: 1200, height: 800, ledAt: [0.45, 0.75],
    draw(context, w, h) {
      context.save(); context.scale(w / 1200, h / 800); context.fillStyle = '#000';
      // Generic flying bird silhouette: body, raised wing, lower wing, tail, head.
      context.fill(new Path2D('M300 470 C380 420 470 400 560 410 C640 418 700 440 760 430 C800 424 830 400 860 392 C890 386 915 398 930 414 C950 420 975 418 1000 424 C975 436 952 444 930 452 C905 480 860 500 800 508 C720 520 640 520 560 512 C470 504 380 500 300 470 Z'));
      context.fill(new Path2D('M560 420 C560 330 600 220 690 140 C760 80 860 50 960 60 C890 100 820 160 770 240 C730 300 700 360 690 430 Z'));
      context.fill(new Path2D('M600 500 C560 560 500 610 420 640 C470 590 500 550 520 505 Z'));
      context.fill(new Path2D('M310 470 C250 440 190 440 130 420 C170 470 200 480 230 500 C190 520 150 560 120 600 C200 580 260 540 320 492 Z'));
      context.fillStyle = '#fff'; context.beginPath(); context.arc(905, 418, 7, 0, 2 * Math.PI); context.fill();
      context.restore();
    },
  },
  moon: {
    width: 1200, height: 800, ledAt: [0.5, 0.5],
    draw(context, w, h) {
      context.save(); context.scale(w / 1200, h / 800); context.fillStyle = '#000';
      const crescent = new Path2D(); crescent.arc(330, 300, 170, 0, 2 * Math.PI);
      context.fill(crescent);
      context.fillStyle = '#fff'; context.beginPath(); context.arc(400, 250, 160, 0, 2 * Math.PI); context.fill();
      context.fillStyle = '#000';
      const stars = [[820, 200, 70], [980, 420, 45], [760, 560, 55], [1080, 160, 30], [560, 640, 35], [200, 620, 40]];
      for (const [cx, cy, radius] of stars) {
        const star = new Path2D();
        for (let point = 0; point < 10; point++) {
          const angle = -Math.PI / 2 + point * Math.PI / 5, distance = point % 2 ? radius * 0.42 : radius;
          const x = cx + distance * Math.cos(angle), y = cy + distance * Math.sin(angle);
          point ? star.lineTo(x, y) : star.moveTo(x, y);
        }
        star.closePath(); context.fill(star);
      }
      context.restore();
    },
  },
};
function loadSample(sampleName) {
  const sample = SAMPLE_DRAWINGS[sampleName];
  loadTargetFromDrawing(sample.width, sample.height, sample.draw);
  state.ledPosition = { xPx: elements.wallCanvas.width * sample.ledAt[0], yPx: elements.wallCanvas.height * sample.ledAt[1] };
  setStatus(`Sample loaded. Sample picture: ${sampleName === 'bird' ? 'a flying bird' : 'a moon and stars'}.`);
  scheduleRegenerate(0);
}

/* ---------- Generating ---------- */
function scheduleRegenerate(delay = REGENERATE_DEBOUNCE_MS) {
  clearTimeout(state.regenerateTimer);
  drawWall();
  state.regenerateTimer = setTimeout(regenerate, delay);
}
/** Fast preview while a slider moves: plan + small simulation, no mesh. */
function runQuickPreview() {
  state.quickPreviewPending = false;
  if (!state.target) return;
  try {
    const engine = findEngine(state.settings.engineId);
    const design = engine.plan(state.settings, state.target, state.ledPosition);
    state.design = design;
    state.simulation = simulateShadow(design, state.target, true);
    state.triangles = null;
    engine.drawMap(design, elements.unrolled);
    renderStats(design);
    drawWall();
    setStatus('Previewing… release the slider for the full result.');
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

function regenerate() {
  if (!state.target) return;
  setStatus('Calculating…');
  requestAnimationFrame(() => setTimeout(() => {
    try {
      const engine = findEngine(state.settings.engineId);
      const design = engine.plan(state.settings, state.target, state.ledPosition);
      state.design = design;
      state.simulation = simulateShadow(design, state.target);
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
    } catch (error) {
      state.design = null; state.simulation = null; state.triangles = null;
      drawWall(); renderStats(null);
      setStatus(error.message || String(error), true);
    }
    updateDownloadButton();
  }, 0));
}
function renderStats(design) {
  if (!design) { elements.stats.innerHTML = ''; return; }
  const triangleCount = state.triangles ? state.triangles.length / 9 : null;
  const rows = [...design.engine.summarize(design),
    { label: 'Triangles', value: triangleCount === null ? 'updating…' : triangleCount.toLocaleString() },
    { label: 'STL size', value: triangleCount === null ? 'updating…' : `${((84 + triangleCount * 50) / 1048576).toFixed(1)} MB` }];
  elements.stats.innerHTML = rows.map((row) => `<div><dt>${row.label}</dt><dd class="${row.isWarning ? 'bad' : ''}">${row.value}</dd></div>`).join('');
}


/* ---------- Live sliders under the wall preview ---------- */
/** Formats a setting for the slider readout, e.g. "120 mm" or "0.45". */
function formatSettingValue(field, value) {
  const decimals = field.step >= 1 ? 0 : field.step >= 0.1 ? 1 : 2;
  return `${Number(value).toFixed(decimals)}${field.unit ? ` ${field.unit}` : ''}`;
}
function renderSliders() {
  const sliderFields = SETTINGS_SCHEMA.filter((field) => field.slider && isFieldForEngine(field, state.settings.engineId));
  elements.sliders.innerHTML = sliderFields.map((field) => {
    const [sliderMin, sliderMax] = field.slider;
    const value = Math.min(sliderMax, Math.max(sliderMin, state.settings[field.key]));
    return `<label class="slider"><span>${field.label}<output id="slider-output-${field.key}">${formatSettingValue(field, state.settings[field.key])}</output></span>` +
      `<input type="range" id="slider-${field.key}" data-key="${field.key}" min="${sliderMin}" max="${sliderMax}" step="${field.step}" value="${value}"></label>`;
  }).join('');
}
function syncSliderToSetting(key) {
  const field = SETTINGS_SCHEMA.find((candidate) => candidate.key === key);
  const slider = document.getElementById(`slider-${key}`);
  if (!field || !slider) return;
  slider.value = state.settings[key];
  document.getElementById(`slider-output-${key}`).textContent = formatSettingValue(field, state.settings[key]);
}
function onSliderInput(event) {
  const key = event.target.dataset.key;
  if (!key) return;
  const field = SETTINGS_SCHEMA.find((candidate) => candidate.key === key);
  state.settings[key] = parseFloat(event.target.value);
  document.getElementById(`slider-output-${key}`).textContent = formatSettingValue(field, state.settings[key]);
  const numberInput = document.getElementById(`setting-${key}`);
  if (numberInput) numberInput.value = state.settings[key];
  if (key === 'darknessThreshold') rebuildTargetMask();
  if (state.view === 'target') setView('shadow'); // sliding is about seeing the shadow change
  if (event.type === 'change') { saveSettings(); scheduleRegenerate(0); }
  else scheduleQuickPreview();
}

/* ---------- Wall canvas ---------- */
function setView(view) {
  state.view = view;
  for (const button of document.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  const legends = {
    target: findEngine(state.settings.engineId).targetLegendHtml,
    shadow: '<span>What the surface would show with this design and LED size. Drag the sliders below to play.</span>',
    diff: `<span><i style="background:rgb(${MISSING_SHADOW_RGB})"></i>shadow missing</span><span><i style="background:rgb(${EXTRA_SHADOW_RGB})"></i>extra shadow</span>`,
  };
  elements.wallLegend.innerHTML = legends[view];
  drawWall();
}
function drawWall() {
  const canvas = elements.wallCanvas, context = canvas.getContext('2d');
  context.fillStyle = `rgb(${WALL_LIT_RGB})`; context.fillRect(0, 0, canvas.width, canvas.height);
  if (!state.target) return;
  const { target, simulation, design } = state;
  if (state.view === 'target' || !simulation) {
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
}
function placeLedFromPointer(event) {
  if (!state.target) return;
  const rect = elements.wallCanvas.getBoundingClientRect();
  state.ledPosition = {
    xPx: (event.clientX - rect.left) / rect.width * elements.wallCanvas.width,
    yPx: (event.clientY - rect.top) / rect.height * elements.wallCanvas.height,
  };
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
  const animate = () => { viewer.controls.update(); viewer.renderer.render(viewer.scene, viewer.camera); requestAnimationFrame(animate); };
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
renderSettingsForm();
elements.settingsForm.addEventListener('input', onSettingsInput);
elements.settingsForm.addEventListener('change', onSettingsInput);
renderSliders();
elements.sliders.addEventListener('input', onSliderInput);
elements.sliders.addEventListener('change', onSliderInput);
document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
document.querySelectorAll('[data-sample]').forEach((button) => button.addEventListener('click', () => loadSample(button.dataset.sample)));
elements.fileInput.addEventListener('change', () => { const file = elements.fileInput.files[0]; if (file) loadImageFile(file); elements.fileInput.value = ''; });
elements.wallCanvas.addEventListener('click', placeLedFromPointer);
elements.wallCanvas.addEventListener('keydown', nudgeLed);
elements.wallCanvas.addEventListener('dragover', (event) => event.preventDefault());
elements.wallCanvas.addEventListener('drop', (event) => { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) loadImageFile(file); });
elements.downloadButton.addEventListener('click', downloadStl);
initViewer();
setView('target');
loadSample('bird');

(async () => {
  // The artifact runtime may attach window.claude shortly after load.
  for (let attempt = 0; attempt < 20 && !(window.claude && window.claude.use); attempt++) await new Promise((resolve) => setTimeout(resolve, 250));
  try { if (window.claude && window.claude.use) state.downloads = await window.claude.use('downloads'); } catch { state.downloads = null; }
  if (!state.downloads) elements.downloadNote.textContent = 'STL download works when this page is opened as a Claude artifact.';
  updateDownloadButton();
})();

window.shadeTool = { state, buildBinaryStl, SHADE_ENGINES }; // handy for debugging in the console