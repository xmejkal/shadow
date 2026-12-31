/* Self-learning: searches for the settings that work best for a picture (or a set of test pictures).
 * The search method is a swappable strategy (js/learning-strategies.js); where the pictures come from is a
 * swappable source (js/learning-sources.js). This file is the runner, the result picking and the advanced panel.
 * The guided flow (js/guided-flow.js) drives the same runner through startLearning(), stopLearning() and
 * onLearningEvent().
 *
 * Score of a setup = average "match with picture" over the learning pictures,
 * minus a small penalty per warning (fragile, too big, too blurry...) if enabled.
 *
 * Result = up to MAX_CANDIDATES setups that score well AND differ clearly from each other, so the user picks
 * between real alternatives, not near-copies. For a single picture each is re-checked at full size.
 */
'use strict';

const LEARNING_SIMULATION_LONG_SIDE_PX = 140;
const WARNING_PENALTY = 0.02;
/** Printability floor: a learned setup whose thinnest piece is below this loses score in proportion to the shortfall. */
const DEFAULT_MIN_PRINTABLE_PIECE_MM = 1.2;
/** Score lost by a piece of (almost) zero width. A 0.1 mm sliver costs about 0.14, more than the margin that separates candidates. */
const THIN_PIECE_MAX_PENALTY = 0.15;
const DEFAULT_LEARNING_PICTURES = ['circle', 'star', 'bird', 'cat', 'hello', 'spiral'];
/** Locked unless the user unticks them. learningSteps is locked because it makes every try several times slower. */
const LOCKED_BY_DEFAULT = ['wallImageWidthMm', 'ledEmitterSizeMm', 'cellSizeMm', 'maxBlockRotationDeg', 'groundPlateThicknessMm', 'learningSteps'];
const LEADERBOARD_SIZE = 5;
const DEFAULT_LEARNING_SOURCE_ID = 'current-picture';
const MIN_EVALUATIONS_FOR_TIME_LEFT = 3;
const SEED_SHARE_OF_POPULATION = 0.6;    // the rest of the first generation is random newcomers

/* Choosing the candidate presets */
const MAX_CANDIDATES = 4;
const CANDIDATE_SCORE_MARGIN = 0.06;     // a candidate must score within 6 points of the best
const DISTINCT_MIN_DISTANCE = 0.12;      // root-mean-square gap between two setups, every setting scaled to 0..1
const DESCRIPTION_WORD_COUNT = 2;
const DESCRIPTION_MIN_DEVIATION = 0.08;

/** How much searching to do. Total setups tried = generations x population. */
const LEARNING_EFFORTS = [
  { id: 'quick', label: 'Quick', generations: 8, population: 10 },
  { id: 'normal', label: 'Normal', generations: 15, population: 12 },
  { id: 'thorough', label: 'Thorough', generations: 30, population: 16 },
];
const DEFAULT_EFFORT_ID = 'quick';

/** Plain words for a setting being low or high. Settings not listed here are left out of the descriptions. */
const TRAIT_WORDS = {
  ledDistanceMm: ['low lamp', 'high lamp'],
  blockSectorCount: ['fewer, wider blocks', 'many thin blocks'],
  pegWidthMm: ['fine pieces', 'wide pieces'],
  layoutRandomness: ['regular layout', 'wild layout'],
  maxBlockHeightMm: ['short blocks', 'tall blocks'],
  blockWidthPercent: ['slim blocks', 'overlapping blocks'],
  blockDepthMm: ['shallow blocks', 'deep blocks'],
  shadowBias: ['avoids extra shadow', 'avoids missing shadow'],
  lampKeepOutRadiusMm: ['small clear circle', 'big clear circle'],
  ledEmitterSizeMm: ['sharp edges', 'soft edges'],
  minBlockHeightMm: ['very short blocks allowed', 'no tiny blocks'],
};

const learning = {
  isRunning: false, stopRequested: false,
  lockedKeys: new Set(LOCKED_BY_DEFAULT),
  pictureIds: new Set(DEFAULT_LEARNING_PICTURES),
  history: [], leaderboard: [], bestSettings: null,
  candidates: [], evaluated: new Map(), lastRun: null,
  baselineMatch: null,   // full-size match of the settings the run started from (single-picture runs only)
};
const learningElements = {};
const learningListeners = {};

/** Subscribes to 'started', 'progress' or 'finished'. */
function onLearningEvent(eventName, callback) { (learningListeners[eventName] = learningListeners[eventName] || []).push(callback); }
function emitLearningEvent(eventName, detail) { for (const callback of learningListeners[eventName] || []) callback(detail); }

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
/** Thinnest piece the learned result may contain: the build setup's rule when the build card is loaded. */
function minPrintablePieceMm() {
  const fromBuildSetup = typeof BuildSetup !== 'undefined' && BuildSetup.minPieceWidthMm ? BuildSetup.minPieceWidthMm() : null;
  return Math.max(DEFAULT_MIN_PRINTABLE_PIECE_MM, fromBuildSetup || 0);
}
/** 0 when every piece is wide enough, up to THIN_PIECE_MAX_PENALTY for a sliver. Engines without a thinnestBlock are not judged. */
function thinPiecePenalty(design) {
  if (!Number.isFinite(design.thinnestBlock)) return 0;
  const floor = minPrintablePieceMm();
  const shortfall = Math.max(0, floor - design.thinnestBlock) / floor;
  return THIN_PIECE_MAX_PENALTY * shortfall;
}
/** Score (0..1, minus the penalties for warnings and unprintably thin pieces) of one planned design for one picture. */
function scorePlannedDesign(engine, design, picture, penaliseWarnings) {
  const simulation = simulateShadow(design, picture.target, true, LEARNING_SIMULATION_LONG_SIDE_PX);
  let score = compareShadowWithPicture(simulation, picture.target).match;
  if (penaliseWarnings) score -= WARNING_PENALTY * engine.summarize(design).filter((row) => row.isWarning).length;
  return score - thinPiecePenalty(design);
}
function scoreSettings(engine, settings, pictures, penaliseWarnings) {
  let total = 0;
  for (const picture of pictures) {
    try { total += scorePlannedDesign(engine, engine.plan(settings, picture.target, picture.ledPosition), picture, penaliseWarnings); }
    catch { /* impossible setup for this picture scores 0 */ }
  }
  return total / Math.max(1, pictures.length);
}
/** The same score, planning in slices so the page stays usable. Resolves to null if cancelled. Options: { isCancelled, stats } (see SlicedRun). */
async function scoreSettingsAsync(engine, settings, pictures, penaliseWarnings, { isCancelled = () => false, stats = null } = {}) {
  let total = 0;
  for (const picture of pictures) {
    try {
      const steps = typeof engine.planSteps === 'function'
        ? engine.planSteps(settings, picture.target, picture.ledPosition)
        : (function* () { return engine.plan(settings, picture.target, picture.ledPosition); })();
      const design = await SlicedRun.runInSlices(steps, { isCancelled, stats });
      if (design === null) return null;
      const scoringStartedAt = performance.now();
      total += scorePlannedDesign(engine, design, picture, penaliseWarnings);
      if (stats) stats.workMs = (stats.workMs || 0) + performance.now() - scoringStartedAt;
    } catch { /* impossible setup for this picture scores 0 */ }
  }
  return total / Math.max(1, pictures.length);
}

/** How many different setups are timed to estimate the cost of a run. */
const TIMING_SAMPLE_COUNT = 3;

/**
 * Seconds one setup takes to score on this device with the picture on screen. Times your current settings and
 * a couple of the engine's presets (so one cheap or costly setup does not skew it), after one warm-up try.
 * Runs in slices so the page stays usable; resolves to undefined if cancelled.
 */
async function measureSecondsPerSetup(isCancelled = () => false) {
  const engine = findEngine(state.settings.engineId);
  const pictures = findLearningSource(DEFAULT_LEARNING_SOURCE_ID).prepare(state.settings, { testPictureIds: learning.pictureIds });
  if (!pictures.length) return null;
  const presetSettings = SHADE_PRESETS.filter((preset) => preset.engineId === engine.id).map((preset) => ({ ...state.settings, ...preset.settings }));
  const samples = [state.settings, ...presetSettings].slice(0, TIMING_SAMPLE_COUNT);
  if (await scoreSettingsAsync(engine, samples[0], pictures, true, { isCancelled }) === null) return undefined;
  const stats = { workMs: 0 };    // calculating time only: the pauses that keep the page usable do not count
  for (const settings of samples) if (await scoreSettingsAsync(engine, settings, pictures, true, { isCancelled, stats }) === null) return undefined;
  return stats.workMs / 1000 / samples.length;
}

/* ---------- Running ---------- */
const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));
const formatScore = (score) => `${(score * 100).toFixed(1)} %`;

function readEffortFromSliders() {
  return { generationCount: Number(learningElements.generations.value), populationSize: Number(learningElements.population.value) };
}
/** Puts an effort level's numbers on the advanced sliders, which are what a run reads. */
function setLearningEffort(effortId) {
  const effort = LEARNING_EFFORTS.find((candidate) => candidate.id === effortId);
  if (!effort) return;
  for (const [slider, value] of [[learningElements.generations, effort.generations], [learningElements.population, effort.population]]) {
    slider.value = value;
    document.getElementById(`${slider.id}-output`).textContent = value;
  }
}

/**
 * Runs one search. options: { sourceId, keepImproving }.
 * keepImproving starts from the previous result's candidates instead of from your settings and the presets.
 */
async function startLearning(options = {}) {
  if (learning.isRunning) return;
  const engine = findEngine(state.settings.engineId);
  const freeFields = tunableFieldsFor(engine.id).filter((field) => !learning.lockedKeys.has(field.key));
  const source = findLearningSource(options.sourceId || learningElements.sourceSelect.value);
  const pictures = source.prepare(state.settings, { testPictureIds: learning.pictureIds });
  if (!pictures.length) { reportLearningProgress('Pick at least one test picture to learn on.'); return; }
  if (!freeFields.length) { reportLearningProgress('Unlock at least one setting for the search to change.'); return; }

  const strategy = LEARNING_STRATEGIES.find((candidate) => candidate.id === learningElements.strategySelect.value) || LEARNING_STRATEGIES[0];
  const { generationCount, populationSize } = readEffortFromSliders();
  const penaliseWarnings = learningElements.penaliseWarnings.checked;
  const baseSettings = { ...state.settings };
  const seeds = buildSearchSeeds({ engine, freeFields, baseSettings, populationSize, previousCandidates: options.keepImproving ? learning.candidates : [] });
  const search = strategy.create({ dimensionCount: freeFields.length, populationSize, seeds, random: Math.random });

  Object.assign(learning, { isRunning: true, stopRequested: false, history: [], leaderboard: [], bestSettings: null, candidates: [], evaluated: new Map(), baselineMatch: null, freeFields, baseSettings, engineId: engine.id });
  setLearningButtons();
  emitLearningEvent('started', { source, pictures });
  const scoreCache = new Map();
  const totalAttempts = generationCount * populationSize;
  let attempts = 0, evaluations = 0;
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
      attempts++;
      recordCandidate(settings, score, cacheKey, genome);
      const elapsedSeconds = (performance.now() - startedAt) / 1000;
      const secondsLeft = evaluations >= MIN_EVALUATIONS_FOR_TIME_LEFT ? Math.max(0, (totalAttempts - attempts) * (elapsedSeconds / attempts)) : null;
      reportLearningProgress(`Generation ${generation} of ${generationCount} · ${evaluations} setups tried · best ${formatScore(learning.leaderboard[0].score)} · ${elapsedSeconds.toFixed(0)} s`,
        { generation, generationCount, attempts, totalAttempts, bestScore: learning.leaderboard[0].score, elapsedSeconds, secondsLeft });
      await nextTick();
    }
    if (scores.length < genomes.length) break;
    search.tell(genomes, scores);
    learning.history.push({ best: Math.max(...scores), average: scores.reduce((sum, score) => sum + score, 0) / scores.length, bestSoFar: learning.leaderboard[0].score });
    drawLearningChart();
    renderLeaderboard();
  }
  const startScore = scoreCache.get(JSON.stringify(freeFields.map((field) => baseSettings[field.key])));
  const wasStopped = learning.stopRequested;
  learning.lastRun = { sourceId: source.id, pictureName: pictures.length === 1 ? pictures[0].name : `${pictures.length} test pictures`, evaluations, startScore, wasStopped };
  if (!learning.leaderboard.length) {
    learning.isRunning = false; setLearningButtons();
    reportLearningProgress('Stopped before anything was tried.');
    emitLearningEvent('finished', learning.lastRun);
    return;
  }

  reportLearningProgress('Checking the best setups at full size…');
  learning.candidates = await buildCandidates(engine, source, pictures);
  learning.isRunning = false;
  if (learning.candidates.length) autosaveBestCandidate();
  reportLearningProgress(`${wasStopped ? 'Stopped' : 'Finished'} after ${evaluations} setups. Best score ${formatScore(learning.leaderboard[0].score)}` +
    (startScore !== undefined ? ` (your current settings: ${formatScore(startScore)}).` : '.'));
  setLearningButtons();
  renderLeaderboard();
  emitLearningEvent('finished', learning.lastRun);
}
function stopLearning() { learning.stopRequested = true; }

/** Starting points for a search: where you are now plus well-known presets, or the previous result when improving it. */
function buildSearchSeeds({ engine, freeFields, baseSettings, populationSize, previousCandidates }) {
  const current = encodeSettings(baseSettings, freeFields);
  if (previousCandidates.length) return [...previousCandidates.map((candidate) => encodeSettings(candidate.settings, freeFields)), current];
  const presetSeeds = SHADE_PRESETS.filter((preset) => preset.engineId === engine.id).map((preset) => encodeSettings({ ...baseSettings, ...preset.settings }, freeFields));
  return [current, ...presetSeeds].slice(0, Math.ceil(populationSize * SEED_SHARE_OF_POPULATION));
}

function reportLearningProgress(message, detail) {
  if (learningElements.progress) learningElements.progress.textContent = message;
  emitLearningEvent('progress', { message, ...detail });
}

function recordCandidate(settings, score, cacheKey, genome) {
  learning.evaluated.set(cacheKey, { settings, score, cacheKey, genome });
  if (learning.leaderboard.some((entry) => entry.cacheKey === cacheKey)) return;
  learning.leaderboard.push({ settings, score, cacheKey, genome });
  learning.leaderboard.sort((first, second) => second.score - first.score);
  learning.leaderboard.length = Math.min(learning.leaderboard.length, LEADERBOARD_SIZE);
  learning.bestSettings = learning.leaderboard[0].settings;
}

/* ---------- Picking distinct candidates ---------- */
/** Root-mean-square gap between two genomes (every setting scaled to 0..1). */
function genomeDistance(first, second) {
  let sum = 0;
  for (let index = 0; index < first.length; index++) sum += (first[index] - second[index]) ** 2;
  return Math.sqrt(sum / Math.max(1, first.length));
}

/** Best-first list of setups that score close to the best and sit far apart from each other. */
function pickDistinctEntries(evaluatedEntries) {
  const ranked = [...evaluatedEntries].sort((first, second) => second.score - first.score);
  if (!ranked.length) return [];
  const chosen = [ranked[0]];
  for (const entry of ranked.slice(1)) {
    if (chosen.length >= MAX_CANDIDATES || ranked[0].score - entry.score > CANDIDATE_SCORE_MARGIN) break;
    if (chosen.every((other) => genomeDistance(other.genome, entry.genome) >= DISTINCT_MIN_DISTANCE)) chosen.push(entry);
  }
  return chosen;
}

/** Short plain-words names such as "High lamp, many thin blocks": what makes each candidate differ from the rest. */
function describeEntries(entries, freeFields, baseSettings) {
  const referenceGenome = entries.length > 1
    ? freeFields.map((_, index) => entries.reduce((sum, entry) => sum + entry.genome[index], 0) / entries.length)
    : encodeSettings(baseSettings, freeFields);
  const usedDescriptions = new Map();
  return entries.map((entry, entryIndex) => {
    const words = freeFields.map((field, index) => ({ field, deviation: entry.genome[index] - referenceGenome[index] }))
      .filter(({ field, deviation }) => TRAIT_WORDS[field.key] && Math.abs(deviation) >= DESCRIPTION_MIN_DEVIATION)
      .sort((first, second) => Math.abs(second.deviation) - Math.abs(first.deviation))
      .slice(0, DESCRIPTION_WORD_COUNT)
      .map(({ field, deviation }) => TRAIT_WORDS[field.key][deviation < 0 ? 0 : 1]);
    let description = words.length ? words.join(', ') : (entryIndex === 0 ? 'best overall' : `alternative ${entryIndex + 1}`);
    description = description.charAt(0).toUpperCase() + description.slice(1);
    const timesUsed = (usedDescriptions.get(description) || 0) + 1;
    usedDescriptions.set(description, timesUsed);
    return timesUsed > 1 ? `${description} (${timesUsed})` : description;
  });
}

/**
 * Turns the search results into result cards. For a single picture each candidate is re-checked with the
 * full-size simulation (what you see on screen) and gets a preview. Sorted by that checked match.
 */
async function buildCandidates(engine, source, pictures) {
  const entries = pickDistinctEntries([...learning.evaluated.values()]);
  const descriptions = describeEntries(entries, learning.freeFields, learning.baseSettings);
  const candidates = entries.map((entry, index) => ({ ...entry, description: descriptions[index], name: descriptions[index] }));
  if (source.canPreview && pictures.length === 1) {
    learning.baselineMatch = checkSetupAtFullSize(engine, learning.baseSettings, pictures[0]).checkedMatch;
    for (const candidate of candidates) {
      Object.assign(candidate, checkSetupAtFullSize(engine, candidate.settings, pictures[0]));
      await nextTick();
    }
    candidates.sort((first, second) => (second.checkedMatch ?? second.score) - (first.checkedMatch ?? first.score));
  }
  return candidates;
}
function checkSetupAtFullSize(engine, settings, picture) {
  try {
    const design = engine.plan(settings, picture.target, picture.ledPosition);
    const simulation = simulateShadow(design, picture.target, false);
    return { checkedMatch: compareShadowWithPicture(simulation, picture.target).match, preview: { simulation, design }, warnings: engine.summarize(design).filter((row) => row.isWarning).map((row) => `${row.label}: ${row.value}`) };
  } catch { return { checkedMatch: null, preview: null, warnings: [] }; }
}

/* ---------- Using and keeping results ---------- */
const learnedFieldValues = (entry) => Object.fromEntries(learning.freeFields.map((field) => [field.key, entry.settings[field.key]]));

/** Applies an entry's learned settings on top of the current ones. */
function applyLearnedEntry(entry, label = 'learned setup') {
  state.settings = { ...state.settings, ...learnedFieldValues(entry), engineId: learning.engineId };
  saveSettings(); clearActivePreset();
  renderSettingsForm(); renderSliders();
  setView('shadow');
  setStatus(`Applied ${label} (score ${formatScore(entry.score)} on the learning pictures).`);
  scheduleRegenerate(0);
}
function applyLearnedSettings(rank) {
  const entry = learning.leaderboard[rank];
  if (entry) applyLearnedEntry(entry, `learned setup #${rank + 1}`);
}

/** Saves an entry under a name in the saved setups (this browser). `extra` adds fields such as autoSaved. Returns the saved name, or false. */
function saveLearnedEntry(entry, name, extra = {}) {
  const setupName = (name || '').trim() || `Learned ${formatScore(entry.score)} · ${new Date().toLocaleString()}`;
  const setups = readSavedSetups().filter((setup) => setup.name !== setupName && !(extra.autoSaved && setup.autoSaved));
  setups.unshift({ name: setupName, settings: { ...state.settings, ...learnedFieldValues(entry), engineId: learning.engineId }, savedAt: new Date().toISOString(), ...extra });
  if (!writeSavedSetups(setups)) return false;
  renderSavedSetups();
  return setupName;
}
function saveLearnedSettings(rank) {
  const entry = learning.leaderboard[rank];
  const savedName = entry && saveLearnedEntry(entry);
  if (savedName) setStatus(`Saved "${savedName}" to your setups.`);
}
/** After every finished or stopped run the best setup is kept, so a closed tab loses nothing. Only the latest auto-save is kept. */
function autosaveBestCandidate() {
  const best = learning.candidates[0];
  saveLearnedEntry(best, `Best for ${learning.lastRun.pictureName} · ${formatScore(best.checkedMatch ?? best.score)} (auto-saved)`, { autoSaved: true });
}

/* ---------- Advanced panel: leaderboard and chart ---------- */
function renderLeaderboard() {
  if (!learning.leaderboard.length) { learningElements.leaderboard.innerHTML = ''; return; }
  const fields = learning.freeFields;
  const header = `<tr><th>Rank</th><th>Score</th>${fields.map((field) => `<th>${field.label}</th>`).join('')}<th></th></tr>`;
  const rows = learning.leaderboard.map((entry, rank) => `<tr><td>${rank + 1}</td><td>${formatScore(entry.score)}</td>` +
    fields.map((field) => `<td>${formatSettingValue(field, entry.settings[field.key])}</td>`).join('') +
    `<td><button type="button" class="btn small" data-apply-learned="${rank}">Use</button> <button type="button" class="btn small" data-save-learned="${rank}">Save</button></td></tr>`).join('');
  const current = `<tr class="current"><td>now</td><td></td>${fields.map((field) => `<td>${formatSettingValue(field, learning.baseSettings[field.key])}</td>`).join('')}<td>your settings when the run started</td></tr>`;
  learningElements.leaderboard.innerHTML = `<table><thead>${header}</thead><tbody>${rows}${current}</tbody></table>`;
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

/* ---------- Advanced panel: controls ---------- */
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
function updateSourceDescription() {
  const source = findLearningSource(learningElements.sourceSelect.value);
  learningElements.sourceDescription.textContent = source.description;
  learningElements.picturesBox.hidden = source.id !== testPicturesSource.id;
}

function initLearning() {
  for (const id of ['strategySelect', 'strategyDescription', 'sourceSelect', 'sourceDescription', 'picturesBox', 'parameters', 'pictures', 'generations', 'population', 'penaliseWarnings', 'startButton', 'stopButton', 'progress', 'chart', 'leaderboard', 'engineName']) {
    learningElements[id] = document.getElementById(`learning-${id}`);
  }
  learningElements.strategySelect.innerHTML = LEARNING_STRATEGIES.map((strategy) => `<option value="${strategy.id}">${strategy.label}</option>`).join('');
  learningElements.sourceSelect.innerHTML = LEARNING_PICTURE_SOURCES.map((source) => `<option value="${source.id}">${source.label}</option>`).join('');
  learningElements.sourceSelect.value = DEFAULT_LEARNING_SOURCE_ID;
  updateStrategyDescription();
  updateSourceDescription();
  setLearningEffort(DEFAULT_EFFORT_ID);
  learningElements.strategySelect.addEventListener('change', updateStrategyDescription);
  learningElements.sourceSelect.addEventListener('change', updateSourceDescription);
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
  learningElements.startButton.addEventListener('click', () => startLearning());
  learningElements.stopButton.addEventListener('click', stopLearning);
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
