/* Searching for good numbers: one small toolkit for "find the best values of a few parameters".
 * Used by the best-lamp search (2 parameters: lamp x, y) and the sculpture lab (13 parameters with two lamps, 20 with three).
 * Pure logic, no page access, runs in node and in the page.
 *
 *   gene                 { name, min, max, start, step? }  one parameter with its range (same shape as SculptureLab.genesFor())
 *   vector               array of numbers, one per gene, in gene order
 *   PARAMETER_SEARCH_STRATEGIES  swappable methods, each { id, label, createSearch({ genes, start, ...options }) }
 *   a search is a stepper:
 *     next()          -> { request: { vector, effort }, progress } to be scored, or { done: true, result }
 *     report(score, details?)   hand back the score of the last request before calling next() again
 *     result          { vector, score, details, startScore, gain }  (startScore = score of the start vector)
 *   runParameterSearch   drives a search one request per turn of the event loop, so a page stays responsive
 *
 * Everything is reached through the one global `ParameterSearch` (so its names cannot clash with other files).
 * Scores are "bigger is better". Numbers a strategy finds are simulation numbers only. */
(function (root) {
'use strict';

const SEARCH_EFFORT = { screening: 'screening', careful: 'careful' };
const SEARCH_PAUSE_MS = 30;                  // breathing space between two requests (one request can take 0.2 s or more)

const clampToGene = (value, gene) => Math.min(gene.max, Math.max(gene.min, value));
const startVectorOf = (genes) => genes.map((gene) => gene.start);

/* ---------- strategy: grid, then refine (few genes, expensive scores) ---------- */
const GRID_SIDE_DEFAULT = 5;                 // grid points per gene
const GRID_FINALISTS_DEFAULT = 2;            // best grid points scored again carefully
const RING_SHARE_OF_CELL = 0.5;              // neighbours of the winner are half a grid cell away

/** Vectors on a regular grid of cell centres over the genes' ranges. */
function gridVectors(genes, side) {
  let vectors = [[]];
  for (const gene of genes) {
    const values = Array.from({ length: side }, (_, index) => gene.min + (gene.max - gene.min) * (index + 0.5) / side);
    vectors = vectors.flatMap((prefix) => values.map((value) => [...prefix, value]));
  }
  return vectors;
}

/**
 * Screens a grid quickly, then scores carefully: the start vector, the best few grid points, and a ring of
 * neighbours (one step up and down along each gene) around the winner. The result is the best carefully scored vector,
 * so it is compared fairly with the start vector.
 */
const gridThenRefineStrategy = {
  id: 'grid-then-refine',
  label: 'Grid screening, then careful scoring of the best few',
  createSearch({ genes, start = startVectorOf(genes), gridSide = GRID_SIDE_DEFAULT, finalists = GRID_FINALISTS_DEFAULT }) {
    const screeningQueue = gridVectors(genes, gridSide);
    const cellSizes = genes.map((gene) => (gene.max - gene.min) / gridSide);
    const screened = [], careful = [];
    const expectedRequests = screeningQueue.length + 1 + finalists + 2 * genes.length;
    let phase = 'screening', carefulQueue = [], doneRequests = 0, pending = null, result = null;

    const startCarefulPhase = () => {
      phase = 'careful';
      const best = screened.slice().sort((first, second) => second.score - first.score).slice(0, finalists);
      carefulQueue = [start, ...best.map((entry) => entry.vector)];
    };
    const startRingPhase = () => {
      const winner = careful.filter((entry) => entry.vector !== start).sort((first, second) => second.score - first.score)[0];
      if (!winner) return false;
      phase = 'ring';
      carefulQueue = genes.flatMap((gene, geneIndex) => [1, -1].map((direction) =>
        winner.vector.map((value, index) => (index === geneIndex ? clampToGene(value + direction * RING_SHARE_OF_CELL * cellSizes[geneIndex], gene) : value))));
      return true;
    };
    const finish = () => {
      const startEntry = careful.find((entry) => entry.vector === start);
      const best = careful.slice().sort((first, second) => second.score - first.score)[0];
      result = { vector: best.vector, score: best.score, details: best.details, startScore: startEntry.score, gain: best.score - startEntry.score };
    };

    return {
      next() {
        if (pending) throw new Error('report(score) must be called before next()');
        if (phase === 'screening' && screeningQueue.length === 0) startCarefulPhase();
        if (phase === 'careful' && carefulQueue.length === 0 && !startRingPhase()) phase = 'finished';
        if (phase === 'ring' && carefulQueue.length === 0) phase = 'finished';
        if (phase === 'finished') { if (!result) finish(); return { done: true, result }; }
        const vector = phase === 'screening' ? screeningQueue.shift() : carefulQueue.shift();
        pending = { vector, effort: phase === 'screening' ? SEARCH_EFFORT.screening : SEARCH_EFFORT.careful };
        return { request: pending, progress: Math.min(1, doneRequests / expectedRequests) };
      },
      report(score, details) {
        if (!pending) return;
        (pending.effort === SEARCH_EFFORT.screening ? screened : careful).push({ vector: pending.vector, score, details });
        pending = null; doneRequests++;
      },
    };
  },
};

/* ---------- strategy: (1+1) evolution with an adaptive step (many genes, cheap scores) ---------- */
const EVOLUTION_START_SIGMA = 0.15, EVOLUTION_MIN_SIGMA = 0.02, EVOLUTION_MAX_SIGMA = 0.3;
const EVOLUTION_SIGMA_GROW = 1.1, EVOLUTION_SIGMA_SHRINK = 0.985;
const EVOLUTION_TRIES_DEFAULT = 400;
const EVOLUTION_SEED_DEFAULT = 12345;

/** Small deterministic random numbers (same seed, same search). */
function makeRandom(seed) {
  let state = seed >>> 0;
  const uniform = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(uniform() + 1e-12)) * Math.cos(2 * Math.PI * uniform());
  return { uniform, gauss };
}

/** Keeps the best vector; each try nudges it by a random step scaled to every gene's range. A try that is not worse is kept. */
const evolutionStrategy = {
  id: 'evolution',
  label: '(1+1) evolution with an adaptive step',
  createSearch({ genes, start = startVectorOf(genes), tries = EVOLUTION_TRIES_DEFAULT, seed = EVOLUTION_SEED_DEFAULT }) {
    const random = makeRandom(seed);
    let best = start.slice(), bestScore = null, bestDetails = null, startScore = null, sigma = EVOLUTION_START_SIGMA, doneRequests = 0, pending = null;
    return {
      get sigma() { return sigma; },
      next() {
        if (pending) throw new Error('report(score) must be called before next()');
        if (doneRequests > tries) return { done: true, result: { vector: best, score: bestScore, details: bestDetails, startScore, gain: bestScore - startScore } };
        const vector = bestScore === null ? best.slice()
          : best.map((value, index) => clampToGene(value + random.gauss() * sigma * (genes[index].max - genes[index].min), genes[index]));
        pending = { vector, effort: SEARCH_EFFORT.careful };
        return { request: pending, progress: Math.min(1, doneRequests / (tries + 1)) };
      },
      report(score, details) {
        if (!pending) return;
        if (bestScore === null) { startScore = score; bestScore = score; bestDetails = details; }
        else if (score >= bestScore) {
          if (score > bestScore) sigma = Math.min(EVOLUTION_MAX_SIGMA, sigma * EVOLUTION_SIGMA_GROW);
          best = pending.vector; bestScore = score; bestDetails = details;
        } else sigma = Math.max(EVOLUTION_MIN_SIGMA, sigma * EVOLUTION_SIGMA_SHRINK);
        pending = null; doneRequests++;
      },
    };
  },
};

const PARAMETER_SEARCH_STRATEGIES = [gridThenRefineStrategy, evolutionStrategy];
const findParameterSearchStrategy = (id) => PARAMETER_SEARCH_STRATEGIES.find((strategy) => strategy.id === id) || PARAMETER_SEARCH_STRATEGIES[0];

/**
 * Drives a search, one request per turn of the event loop. `score(request)` returns a number or { score, details };
 * it may throw for a vector that breaks the design (that scores as `failureScore`).
 * Options: { onProgress(share), isCancelled(), pauseMs, failureScore }. Resolves with the result, or null when cancelled.
 */
function runParameterSearch(search, score, { onProgress = () => {}, isCancelled = () => false, pauseMs = SEARCH_PAUSE_MS, failureScore = -1 } = {}) {
  return new Promise((resolve) => {
    const scoreNext = () => {
      if (isCancelled()) { resolve(null); return; }
      const step = search.next();
      if (step.done) { resolve(step.result); return; }
      let outcome;
      try { outcome = score(step.request); } catch { outcome = failureScore; }
      if (typeof outcome === 'number') search.report(outcome); else search.report(outcome.score, outcome.details);
      onProgress(step.progress);
      setTimeout(scoreNext, pauseMs);
    };
    scoreNext();
  });
}

const api = { SEARCH_EFFORT, PARAMETER_SEARCH_STRATEGIES, findParameterSearchStrategy, runParameterSearch, gridVectors, makeRandom, clampToGene, startVectorOf };
root.ParameterSearch = api;
if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
