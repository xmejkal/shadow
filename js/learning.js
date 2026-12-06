/* Self-learning: searches for the settings that work best across a chosen set of test pictures.
 * The search method is a swappable strategy (js/learning-strategies.js); this file is the runner and UI.
 *
 * Score of a setup = average "match with picture" over the chosen pictures,
 * minus a small penalty per warning (fragile, too big, too blurry...) if enabled.
 */
'use strict';

const LEARNING_SIMULATION_LONG_SIDE_PX = 140;
const WARNING_PENALTY = 0.02;
const DEFAULT_LEARNING_PICTURES = ['circle', 'star', 'bird', 'cat', 'hello', 'spiral'];
const LOCKED_BY_DEFAULT = ['wallImageWidthMm', 'ledEmitterSizeMm', 'cellSizeMm', 'maxBlockRotationDeg', 'groundPlateThicknessMm'];
const LEADERBOARD_SIZE = 5;

const learning = {
  isRunning: false, stopRequested: false,
  lockedKeys: new Set(LOCKED_BY_DEFAULT),
  pictureIds: new Set(DEFAULT_LEARNING_PICTURES),
  history: [], leaderboard: [], bestSettings: null,
};
const learningElements = {};

/** Settings the search may change for an engine: numeric sliders and panel dropdowns that don't change the picture itself. */
function tunableFieldsFor(engineId) {
  return SETTINGS_SCHEMA.filter((field) => isFieldForEngine(field, engineId) && !field.affectsPicture && field.group !== 'Hidden shape' &&
    ((field.slider && field.type !== 'check' && field.type !== 'select') || (field.type === 'select' && field.panel)));
}

/* ---------- Genome <-> settings ---------- */
function decodeGenome(genome, freeFields, baseSettings) {
  const settings = { ...baseSettings };
  freeFields.forEach((field, index) => {
    if (field.type === 'select') { settings[field.key] = field.options[Math.floor(genome[index] * field.options.length)][0]; return; }
    const [minimum, maximum] = field.slider;
    const steps = Math.round((maximum - minimum) / field.step);
    settings[field.key] = Number((minimum + Math.round(genome[index] * steps) * field.step).toFixed(6));
  });
  return settings;
}
function encodeSettings(settings, freeFields) {
  return freeFields.map((field) => {
    if (field.type === 'select') {
      const optionIndex = Math.max(0, field.options.findIndex(([value]) => value === settings[field.key]));
      return (optionIndex + 0.5) / field.options.length;
    }
    const [minimum, maximum] = field.slider;
    return clampGene((settings[field.key] - minimum) / (maximum - minimum));
  });
}

/* ---------- Scoring ---------- */
function prepareLearningPictures(settings) {
  return TEST_PICTURES.filter((picture) => learning.pictureIds.has(picture.id)).map((picture) => {
    const raster = rasterizeTestPicture(picture);
    return {
      name: picture.name,
      target: { widthPx: raster.widthPx, heightPx: raster.heightPx, darkMask: buildDarkMask(raster, settings).darkMask },
      ledPosition: { xPx: raster.widthPx * picture.ledAt[0], yPx: raster.heightPx * picture.ledAt[1] },
    };
  });
}
function scoreSettings(engine, settings, pictures, penaliseWarnings) {
  let total = 0;
  for (const picture of pictures) {
    try {
      const design = engine.plan(settings, picture.target, picture.ledPosition);
      const simulation = simulateShadow(design, picture.target, true, LEARNING_SIMULATION_LONG_SIDE_PX);
      let score = compareShadowWithPicture(simulation, picture.target).match;
      if (penaliseWarnings) score -= WARNING_PENALTY * engine.summarize(design).filter((row) => row.isWarning).length;
      total += score;
    } catch { /* impossible setup for this picture scores 0 */ }
  }
  return total / Math.max(1, pictures.length);
}

/* ---------- Running ---------- */
const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function startLearning() {
  if (learning.isRunning) return;
  const engine = findEngine(state.settings.engineId);
  const freeFields = tunableFieldsFor(engine.id).filter((field) => !learning.lockedKeys.has(field.key));
  const pictures = prepareLearningPictures(state.settings);
  if (!pictures.length) { learningElements.progress.textContent = 'Pick at least one test picture to learn on.'; return; }
  if (!freeFields.length) { learningElements.progress.textContent = 'Unlock at least one setting for the search to change.'; return; }

  const strategy = LEARNING_STRATEGIES.find((candidate) => candidate.id === learningElements.strategySelect.value) || LEARNING_STRATEGIES[0];
  const generationCount = Number(learningElements.generations.value), populationSize = Number(learningElements.population.value);
  const penaliseWarnings = learningElements.penaliseWarnings.checked;
  const baseSettings = { ...state.settings };
  const engineSeeds = SHADE_PRESETS.filter((preset) => preset.engineId === engine.id).map((preset) => encodeSettings({ ...baseSettings, ...preset.settings }, freeFields));
  const search = strategy.create({ dimensionCount: freeFields.length, populationSize, seeds: [encodeSettings(baseSettings, freeFields), ...engineSeeds], random: Math.random });

  Object.assign(learning, { isRunning: true, stopRequested: false, history: [], leaderboard: [], bestSettings: null, freeFields, baseSettings, engineId: engine.id });
  setLearningButtons();
  const scoreCache = new Map();
  let evaluations = 0;
  const startedAt = performance.now();

  for (let generation = 1; generation <= generationCount && !learning.stopRequested; generation++) {
    const genomes = search.ask();
    const scores = [];
    for (const genome of genomes) {
      if (learning.stopRequested) break;
      const settings = decodeGenome(genome, freeFields, baseSettings);
      const cacheKey = JSON.stringify(freeFields.map((field) => settings[field.key]));
      if (!scoreCache.has(cacheKey)) { scoreCache.set(cacheKey, scoreSettings(engine, settings, pictures, penaliseWarnings)); evaluations++; }
      const score = scoreCache.get(cacheKey);
      scores.push(score);
      recordCandidate(settings, score, cacheKey);
      learningElements.progress.textContent = `Generation ${generation} of ${generationCount} · ${evaluations} setups tried · best ${formatScore(learning.leaderboard[0].score)} · ${((performance.now() - startedAt) / 1000).toFixed(0)} s`;
      await nextTick();
    }
    if (scores.length < genomes.length) break;
    search.tell(genomes, scores);
    learning.history.push({ best: Math.max(...scores), average: scores.reduce((sum, score) => sum + score, 0) / scores.length, bestSoFar: learning.leaderboard[0].score });
    drawLearningChart();
    renderLeaderboard();
  }
  const startScore = scoreCache.get(JSON.stringify(freeFields.map((field) => baseSettings[field.key])));
  learning.isRunning = false;
  learningElements.progress.textContent = `${learning.stopRequested ? 'Stopped' : 'Finished'} after ${evaluations} setups. Best score ${formatScore(learning.leaderboard[0].score)}` +
    (startScore !== undefined ? ` (your current settings: ${formatScore(startScore)}).` : '.');
  setLearningButtons();
  renderLeaderboard();
}

const formatScore = (score) => `${(score * 100).toFixed(1)} %`;

function recordCandidate(settings, score, cacheKey) {
  if (learning.leaderboard.some((entry) => entry.cacheKey === cacheKey)) return;
  learning.leaderboard.push({ settings, score, cacheKey });
  learning.leaderboard.sort((first, second) => second.score - first.score);
  learning.leaderboard.length = Math.min(learning.leaderboard.length, LEADERBOARD_SIZE);
  learning.bestSettings = learning.leaderboard[0].settings;
}

/* ---------- Results ---------- */
function renderLeaderboard() {
  if (!learning.leaderboard.length) { learningElements.leaderboard.innerHTML = ''; return; }
  const fields = learning.freeFields;
  const header = `<tr><th>Rank</th><th>Score</th>${fields.map((field) => `<th>${field.label}</th>`).join('')}<th></th></tr>`;
  const rows = learning.leaderboard.map((entry, rank) => `<tr><td>${rank + 1}</td><td>${formatScore(entry.score)}</td>` +
    fields.map((field) => `<td>${formatSettingValue(field, entry.settings[field.key])}</td>`).join('') +
    `<td><button type="button" class="btn small" data-apply-learned="${rank}" ${learning.isRunning ? 'disabled' : ''}>Use</button> <button type="button" class="btn small" data-save-learned="${rank}" ${learning.isRunning ? 'disabled' : ''}>Save</button></td></tr>`).join('');
  const current = `<tr class="current"><td>now</td><td></td>${fields.map((field) => `<td>${formatSettingValue(field, learning.baseSettings[field.key])}</td>`).join('')}<td>your settings when the run started</td></tr>`;
  learningElements.leaderboard.innerHTML = `<table><thead>${header}</thead><tbody>${rows}${current}</tbody></table>`;
}
function applyLearnedSettings(rank) {
  const entry = learning.leaderboard[rank];
  if (!entry) return;
  state.settings = { ...state.settings, ...Object.fromEntries(learning.freeFields.map((field) => [field.key, entry.settings[field.key]])), engineId: learning.engineId };
  saveSettings(); clearActivePreset();
  renderSettingsForm(); renderSliders();
  setView('shadow');
  setStatus(`Applied learned setup #${rank + 1} (score ${formatScore(entry.score)} on the learning pictures).`);
  scheduleRegenerate(0);
}
function saveLearnedSettings(rank) {
  const entry = learning.leaderboard[rank];
  if (!entry) return;
  const name = `Learned ${formatScore(entry.score)} · ${new Date().toLocaleString()}`;
  const setups = readSavedSetups();
  setups.unshift({ name, settings: { ...state.settings, ...Object.fromEntries(learning.freeFields.map((field) => [field.key, entry.settings[field.key]])), engineId: learning.engineId }, savedAt: new Date().toISOString() });
  if (writeSavedSetups(setups)) { renderSavedSetups(); setStatus(`Saved "${name}" to your setups.`); }
}

function drawLearningChart() {
  const svg = learningElements.chart;
  const width = svg.clientWidth || 600, height = svg.clientHeight || 200;
  const padding = { left: 44, right: 12, top: 12, bottom: 26 };
  const history = learning.history;
  if (!history.length) { svg.innerHTML = ''; return; }
  const values = history.flatMap((entry) => [entry.average, entry.bestSoFar]);
  const lowest = Math.max(0, Math.floor(Math.min(...values) * 20) / 20), highest = Math.min(1, Math.ceil(Math.max(...values) * 20) / 20 + 0.001);
  const x = (index) => padding.left + (history.length === 1 ? 0 : index / (history.length - 1)) * (width - padding.left - padding.right);
  const y = (value) => padding.top + (1 - (value - lowest) / Math.max(1e-6, highest - lowest)) * (height - padding.top - padding.bottom);
  const line = (key) => history.map((entry, index) => `${x(index).toFixed(1)},${y(entry[key]).toFixed(1)}`).join(' ');
  const ticks = [lowest, (lowest + highest) / 2, highest];
  svg.innerHTML = ticks.map((tick) => `<line x1="${padding.left}" x2="${width - padding.right}" y1="${y(tick)}" y2="${y(tick)}" class="grid"/><text x="${padding.left - 6}" y="${y(tick) + 4}" text-anchor="end">${Math.round(tick * 100)}%</text>`).join('') +
    `<text x="${padding.left}" y="${height - 6}">generation 1</text><text x="${width - padding.right}" y="${height - 6}" text-anchor="end">${history.length}</text>` +
    `<polyline points="${line('average')}" class="average"/><polyline points="${line('bestSoFar')}" class="best"/>`;
}

/* ---------- UI ---------- */
function renderLearningOptions() {
  const engineId = state.settings.engineId;
  learningElements.parameters.innerHTML = tunableFieldsFor(engineId).map((field) =>
    `<label class="check"><input type="checkbox" data-learn-key="${field.key}" ${learning.lockedKeys.has(field.key) ? '' : 'checked'}>${field.label} <small>(now ${formatSettingValue(field, state.settings[field.key])})</small></label>`).join('');
  learningElements.pictures.innerHTML = TEST_PICTURES.map((picture) =>
    `<label class="check"><input type="checkbox" data-learn-picture="${picture.id}" ${learning.pictureIds.has(picture.id) ? 'checked' : ''}>${picture.name}</label>`).join('');
  learningElements.engineName.textContent = findEngine(engineId).label;
}
function setLearningButtons() {
  learningElements.startButton.disabled = learning.isRunning;
  learningElements.stopButton.disabled = !learning.isRunning;
}
function updateStrategyDescription() {
  const strategy = LEARNING_STRATEGIES.find((candidate) => candidate.id === learningElements.strategySelect.value);
  learningElements.strategyDescription.textContent = strategy ? strategy.description : '';
}

function initLearning() {
  for (const id of ['strategySelect', 'strategyDescription', 'parameters', 'pictures', 'generations', 'population', 'penaliseWarnings', 'startButton', 'stopButton', 'progress', 'chart', 'leaderboard', 'engineName']) {
    learningElements[id] = document.getElementById(`learning-${id}`);
  }
  learningElements.strategySelect.innerHTML = LEARNING_STRATEGIES.map((strategy) => `<option value="${strategy.id}">${strategy.label}</option>`).join('');
  updateStrategyDescription();
  learningElements.strategySelect.addEventListener('change', updateStrategyDescription);
  learningElements.parameters.addEventListener('change', (event) => {
    const key = event.target.dataset.learnKey;
    if (key) { if (event.target.checked) learning.lockedKeys.delete(key); else learning.lockedKeys.add(key); }
  });
  learningElements.pictures.addEventListener('change', (event) => {
    const pictureId = event.target.dataset.learnPicture;
    if (pictureId) { if (event.target.checked) learning.pictureIds.add(pictureId); else learning.pictureIds.delete(pictureId); }
  });
  for (const slider of [learningElements.generations, learningElements.population]) {
    slider.addEventListener('input', () => { document.getElementById(`${slider.id}-output`).textContent = slider.value; });
  }
  learningElements.startButton.addEventListener('click', startLearning);
  learningElements.stopButton.addEventListener('click', () => { learning.stopRequested = true; });
  learningElements.leaderboard.addEventListener('click', (event) => {
    const applyButton = event.target.closest('[data-apply-learned]'), saveButton = event.target.closest('[data-save-learned]');
    if (applyButton) applyLearnedSettings(Number(applyButton.dataset.applyLearned));
    if (saveButton) saveLearnedSettings(Number(saveButton.dataset.saveLearned));
  });
  const chartResizeObserver = new ResizeObserver(drawLearningChart);
  chartResizeObserver.observe(learningElements.chart);
  renderLearningOptions();
  setLearningButtons();
}

initLearning();
