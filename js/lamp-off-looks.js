/* Lamp-off looks: what the standing blocks should look like with the lamp OFF (hidden-shape mode).
 *
 * With the lamp on, the blocks throw the wanted shadow picture. With the lamp off, the same blocks should read
 * as a different picture, the "look". A look strategy turns that second picture into extra terms of the
 * placement score in js/engines/scattered-placement.js, so the learning balances shadow match against look match.
 *
 * Physics that makes this possible: a block may stand anywhere inside the dark part of the shadow picture, as long
 * as its own shadow stays inside that dark part. So the look can only be drawn where the shadow is dark. Blocks the
 * shadow needs anyway (at the inner edge of each dark part) are free to be part of the look; extra "decoy" blocks
 * fill in the rest. How tall a block may be at a spot is limited by its "ceiling": the height at which its shadow
 * just reaches the end of the dark stretch.
 *
 * Architecture: a look strategy is a list of reusable TERMS on top of one shared LAYER.
 *   layer: the look picture cut into coarse look cells over the scoring grid (createLookCellLayer)
 *   term:  one thing to score, e.g. "blocks cover the solid parts" (inkTerm) or "heights follow a relief" (heightTerm)
 *   look strategy = terms (createLookStrategy); new looks reuse terms or add one (e.g. a side-skyline term).
 * Term interface: createPart(layer, settings, context) -> part; applyPeg(part, peg, sign) -> score change;
 *   optional suggestSpot(part, random) -> spot or null; refineSpot(part, spot) -> spot; summarize(part) -> object.
 * Strategy interface (used by scattered-placement.js): id, label, description, createState(...), describePeg,
 *   applyPeg, suggestSpot, summarize, viewShade(lookTarget, settings).
 * `grid` is the scoring grid of scattered-placement.js (cell size, columns, rows, wanted shadow per cell).
 * `lookTarget` is { widthPx, heightPx, darkMask } (1 = the look is solid there).
 * A spot is { x, y, lookIndex, heightFactor? } in mm; heightFactor 1 = tall enough to reach the end of the dark stretch. */
'use strict';

const LOOK_NONE_ID = 'none';
const LOOK_TOP_VIEW_DOTS_ID = 'top-view-dots';
const LOOK_RELIEF_ID = 'relief';

const LOOK_SUGGEST_ATTEMPTS = 40;
const LOOK_SPOT_ATTEMPTS = 6;
const LOOK_MIN_DEFICIT_TO_SUGGEST = 0.06;   // a look cell must be this much emptier than wanted before a decoy goes there
const LOOK_MIN_CELL_COUNT_FOR_INK = 1;
const LOOK_CEILING_SAMPLE_STRIDE = 5;       // the ceiling is sampled on every Nth fine cell of a look cell
const LOOK_RELIEF_MIN_DEPTH_PX = 3;         // the relief dome never gets steeper than this many look pixels from edge to top
const LOOK_RELIEF_MIN_HEIGHT_FACTOR = 0.3;  // a decoy is never started lower than this share of its ceiling
const LOOK_NO_RELIEF_HEIGHT = 0;

/* ---------- Layer: the look picture on coarse cells ---------- */

/**
 * Cuts the look picture into coarse look cells laid over the scoring grid and measures which parts of it can be reached.
 * Returns null without a look picture. Fields: grid, lookTarget, cellsPerLookCell, lookColumns, lookRows, lookIndexOfCell
 * (fine cell -> look cell), lookPixelIndexOfCell (fine cell -> look picture pixel), fineCellCount and reachableCount per
 * look cell, isReachableSolid per fine cell, reachableShare (share of the look's solid area that lies in the dark shadow).
 */
function createLookCellLayer({ grid, lookTarget, settings }) {
  if (!lookTarget || !lookTarget.darkMask) return null;
  const cellsPerLookCell = Math.max(2, Math.round(settings.lookCellMm / grid.cellSize));
  const lookColumns = Math.ceil(grid.columns / cellsPerLookCell), lookRows = Math.ceil(grid.rows / cellsPerLookCell);
  const lookCellCount = lookColumns * lookRows, fineCount = grid.columns * grid.rows;
  const lookIndexOfCell = new Int32Array(fineCount), lookPixelIndexOfCell = new Int32Array(fineCount), isReachableSolid = new Uint8Array(fineCount);
  const fineCellCount = new Float32Array(lookCellCount), reachableCount = new Float32Array(lookCellCount);
  let solidCount = 0, reachableSolidCount = 0;
  for (let row = 0; row < grid.rows; row++) {
    const lookRow = Math.floor(row / cellsPerLookCell);
    const pixelRow = Math.min(lookTarget.heightPx - 1, Math.floor((row + 0.5) / grid.rows * lookTarget.heightPx));
    for (let column = 0; column < grid.columns; column++) {
      const index = row * grid.columns + column, lookIndex = lookRow * lookColumns + Math.floor(column / cellsPerLookCell);
      const pixelColumn = Math.min(lookTarget.widthPx - 1, Math.floor((column + 0.5) / grid.columns * lookTarget.widthPx));
      lookIndexOfCell[index] = lookIndex;
      lookPixelIndexOfCell[index] = pixelRow * lookTarget.widthPx + pixelColumn;
      fineCellCount[lookIndex]++;
      if (lookTarget.darkMask[lookPixelIndexOfCell[index]] !== 1) continue;
      solidCount++;
      if (grid.wanted[index] !== 1) continue;
      isReachableSolid[index] = 1; reachableCount[lookIndex]++; reachableSolidCount++;
    }
  }
  return {
    grid, lookTarget, cellsPerLookCell, lookColumns, lookRows, lookCellCount, lookIndexOfCell, lookPixelIndexOfCell, fineCellCount, reachableCount, isReachableSolid,
    reachableShare: solidCount ? reachableSolidCount / solidCount : 0,
  };
}

/** Stores on the peg which look cells its footprint touches and how much of each it covers (share of the cell, 0..1). */
function describePegCells(layer, peg) {
  const counts = new Map();
  for (const cell of peg.footCells) {
    const lookIndex = layer.lookIndexOfCell[cell];
    counts.set(lookIndex, (counts.get(lookIndex) || 0) + 1);
  }
  peg.lookCells = Int32Array.from(counts.keys());
  peg.lookShares = Float32Array.from(counts.values(), (count, position) => count / layer.fineCellCount[peg.lookCells[position]]);
}

/* ---------- Term: the blocks cover the solid parts of the look ---------- */

/**
 * Seen from above, the blocks' footprints should cover about (look density) x (how much of each look cell is solid and
 * reachable). Error per look cell = (ink - wanted ink)^2, weighted by the cell's size and the look strength setting.
 */
const inkTerm = {
  id: 'ink',

  createPart(layer, settings) {
    const wantedInk = new Float32Array(layer.lookCellCount), cellsWithInk = [];
    for (let lookIndex = 0; lookIndex < layer.lookCellCount; lookIndex++) {
      if (layer.fineCellCount[lookIndex] < LOOK_MIN_CELL_COUNT_FOR_INK) continue;
      wantedInk[lookIndex] = settings.lookDensityPercent / 100 * layer.reachableCount[lookIndex] / layer.fineCellCount[lookIndex];
      if (wantedInk[lookIndex] > 0) cellsWithInk.push(lookIndex);
    }
    return { layer, wantedInk, cellsWithInk: Int32Array.from(cellsWithInk), ink: new Float32Array(layer.lookCellCount), strength: settings.lookStrength };
  },

  applyPeg(part, peg, sign) {
    let scoreChange = 0;
    for (let position = 0; position < peg.lookCells.length; position++) {
      const lookIndex = peg.lookCells[position], share = sign * peg.lookShares[position];
      const errorBefore = part.ink[lookIndex] - part.wantedInk[lookIndex], errorAfter = errorBefore + share;
      scoreChange -= part.strength * part.layer.fineCellCount[lookIndex] * (errorAfter * errorAfter - errorBefore * errorBefore);
      part.ink[lookIndex] += share;
    }
    return scoreChange;
  },

  /** A random spot (mm) inside a look cell that wants more material, on a fine cell that the shadow can cover; or null. */
  suggestSpot(part, random) {
    if (!part.cellsWithInk.length) return null;
    const { grid, cellsPerLookCell, lookColumns } = part.layer;
    for (let attempt = 0; attempt < LOOK_SUGGEST_ATTEMPTS; attempt++) {
      const lookIndex = part.cellsWithInk[Math.floor(random() * part.cellsWithInk.length)];
      if (part.wantedInk[lookIndex] - part.ink[lookIndex] < LOOK_MIN_DEFICIT_TO_SUGGEST) continue;
      const firstColumn = (lookIndex % lookColumns) * cellsPerLookCell, firstRow = Math.floor(lookIndex / lookColumns) * cellsPerLookCell;
      for (let spotAttempt = 0; spotAttempt < LOOK_SPOT_ATTEMPTS; spotAttempt++) {
        const column = Math.min(grid.columns - 1, firstColumn + Math.floor(random() * cellsPerLookCell));
        const row = Math.min(grid.rows - 1, firstRow + Math.floor(random() * cellsPerLookCell));
        if (grid.wanted[row * grid.columns + column] === 1) return { x: grid.left + (column + random()) * grid.cellSize, y: grid.top - (row + random()) * grid.cellSize, lookIndex };
      }
    }
    return null;
  },

  /** match: how much of the wanted ink the blocks supply in the right places (1 = a perfect halftone of the look). */
  summarize(part) {
    let overlap = 0, union = 0;
    for (let lookIndex = 0; lookIndex < part.ink.length; lookIndex++) {
      overlap += Math.min(part.ink[lookIndex], part.wantedInk[lookIndex]);
      union += Math.max(part.ink[lookIndex], part.wantedInk[lookIndex]);
    }
    return { match: union ? overlap / union : 0 };
  },
};

/* ---------- Term: block heights follow a relief ---------- */

/** Distance (look pixels) of every look pixel from the nearest edge of the look's solid parts; cached per look picture. */
const lookDepthCache = new WeakMap();
function lookDepthMap(lookTarget) {
  if (!lookDepthCache.has(lookTarget)) {
    const depth = depthInsideInk(lookTarget.darkMask, lookTarget.widthPx, lookTarget.heightPx);
    lookDepthCache.set(lookTarget, { depth, maxDepth: depth.reduce((largest, value) => Math.max(largest, value), 0) });
  }
  return lookDepthCache.get(lookTarget);
}

/**
 * The relief wanted for a look picture: every solid part is "inflated" into a smooth dome, highest furthest from its edge.
 * Returns a Float32Array (mm per look pixel, 0 outside the solid parts). The dome is as tall as `reliefMaxMm` at the
 * deepest point of the picture; thin strokes are steeper and so reach only as high as their own depth allows.
 */
function computeLookRelief(lookTarget, reliefMaxMm) {
  const { depth, maxDepth } = lookDepthMap(lookTarget);
  const domeDepth = Math.max(maxDepth, LOOK_RELIEF_MIN_DEPTH_PX);
  return depth.map((value) => { const fraction = Math.min(1, value / domeDepth); return reliefMaxMm * (1 - (1 - fraction) * (1 - fraction)); });
}

/**
 * Block tops should lie on the relief. In each look cell the wanted height is the relief there, capped at the cell's ceiling
 * (blocks taller than that would throw shadow outside the dark part). Error per block = ((height - wanted) / relief range)^2,
 * weighted by the share of each look cell it covers, its size and the relief strength setting.
 */
const heightTerm = {
  id: 'height',

  createPart(layer, settings, { ceilingHeightAt }) {
    const { grid } = layer, reliefMaxMm = Math.max(1, settings.lookReliefMaxMm);
    const relief = computeLookRelief(layer.lookTarget, reliefMaxMm);
    const reliefSum = new Float32Array(layer.lookCellCount), ceilingSum = new Float32Array(layer.lookCellCount), ceilingSamples = new Float32Array(layer.lookCellCount);
    for (let index = 0; index < layer.isReachableSolid.length; index++) {
      if (!layer.isReachableSolid[index]) continue;
      const lookIndex = layer.lookIndexOfCell[index];
      reliefSum[lookIndex] += relief[layer.lookPixelIndexOfCell[index]];
      if (index % LOOK_CEILING_SAMPLE_STRIDE) continue;
      ceilingSum[lookIndex] += ceilingHeightAt(grid.left + (index % grid.columns + 0.5) * grid.cellSize, grid.top - (Math.floor(index / grid.columns) + 0.5) * grid.cellSize);
      ceilingSamples[lookIndex]++;
    }
    const wantedHeight = new Float32Array(layer.lookCellCount), ceiling = new Float32Array(layer.lookCellCount);
    let wantedTotal = 0, reliefTotal = 0;
    for (let lookIndex = 0; lookIndex < layer.lookCellCount; lookIndex++) {
      if (!layer.reachableCount[lookIndex]) continue;
      const reliefHere = reliefSum[lookIndex] / layer.reachableCount[lookIndex];
      ceiling[lookIndex] = ceilingSamples[lookIndex] ? ceilingSum[lookIndex] / ceilingSamples[lookIndex] : reliefHere;
      wantedHeight[lookIndex] = Math.min(reliefHere, ceiling[lookIndex]);
      wantedTotal += wantedHeight[lookIndex] * layer.reachableCount[lookIndex]; reliefTotal += reliefHere * layer.reachableCount[lookIndex];
    }
    return {
      layer, wantedHeight, ceiling, reliefMaxMm, strength: settings.lookReliefStrength, weightedSquaredError: 0, weight: 0,
      reachableReliefShare: reliefTotal ? wantedTotal / reliefTotal : 0,
    };
  },

  applyPeg(part, peg, sign) {
    let scoreChange = 0;
    for (let position = 0; position < peg.lookCells.length; position++) {
      const lookIndex = peg.lookCells[position];
      if (part.wantedHeight[lookIndex] <= LOOK_NO_RELIEF_HEIGHT) continue;   // not part of the look: the ink term already discourages blocks here
      const error = (peg.height - part.wantedHeight[lookIndex]) / part.reliefMaxMm;
      const weight = peg.lookShares[position] * part.layer.fineCellCount[lookIndex];
      scoreChange -= sign * part.strength * weight * error * error;
      part.weightedSquaredError += sign * weight * error * error; part.weight += sign * weight;
    }
    return scoreChange;
  },

  /** A decoy standing at the spot starts at the wanted height of its look cell (as a share of its ceiling). */
  refineSpot(part, spot) {
    const ceiling = part.ceiling[spot.lookIndex];
    if (ceiling <= 0 || part.wantedHeight[spot.lookIndex] <= LOOK_NO_RELIEF_HEIGHT) return spot;
    return { ...spot, heightFactor: Math.max(LOOK_RELIEF_MIN_HEIGHT_FACTOR, Math.min(1, part.wantedHeight[spot.lookIndex] / ceiling)) };
  },

  summarize(part) {
    return { reliefErrorMm: part.weight > 0 ? Math.sqrt(Math.max(0, part.weightedSquaredError) / part.weight) * part.reliefMaxMm : 0, reachableReliefShare: part.reachableReliefShare };
  },
};

/* ---------- Look strategies: terms put together ---------- */

/** Pixel shading for the "Hidden look" preview: 1 = solid, 0 = empty (the default shows the plain mask). */
const maskViewShade = (lookTarget) => Float32Array.from(lookTarget.darkMask);

/** Builds a look strategy from terms. Every term's part is created on the same layer and their scores add up. */
function createLookStrategy({ id, label, description, terms, viewShade = maskViewShade }) {
  const strategy = {
    id, label, description, viewShade,
    createState({ grid, lookTarget, settings, ceilingHeightAt }) {
      const layer = createLookCellLayer({ grid, lookTarget, settings });
      if (!layer) return null;
      return { strategy, layer, parts: terms.map((term) => term.createPart(layer, settings, { ceilingHeightAt })) };
    },
    describePeg(state, peg) { describePegCells(state.layer, peg); },
    applyPeg(state, peg, sign) { return terms.reduce((total, term, index) => total + term.applyPeg(state.parts[index], peg, sign), 0); },
    suggestSpot(state, random) {
      const sourceIndex = terms.findIndex((term) => term.suggestSpot);
      const spot = sourceIndex >= 0 ? terms[sourceIndex].suggestSpot(state.parts[sourceIndex], random) : null;
      if (!spot) return null;
      return terms.reduce((current, term, index) => (term.refineSpot ? term.refineSpot(state.parts[index], current) : current), spot);
    },
    summarize(state) {
      return Object.assign({ reachableShare: state.layer.reachableShare }, ...terms.map((term, index) => (term.summarize ? term.summarize(state.parts[index]) : {})));
    },
  };
  return strategy;
}

const topViewDotsLook = createLookStrategy({
  id: LOOK_TOP_VIEW_DOTS_ID, label: 'Top view: the blocks draw it',
  description: 'Seen from above with the lamp off, the blocks form the hidden picture like a halftone.',
  terms: [inkTerm],
});

const reliefLook = createLookStrategy({
  id: LOOK_RELIEF_ID, label: 'Relief: block heights form a 3D mound',
  description: 'Like the top view, and the block heights also follow a smooth dome of the hidden picture, so it reads as a 3D relief.',
  terms: [inkTerm, heightTerm],
  viewShade: (lookTarget, settings) => {
    const relief = computeLookRelief(lookTarget, settings.lookReliefMaxMm);
    return relief.map((height, index) => (lookTarget.darkMask[index] ? 0.35 + 0.65 * height / Math.max(1, settings.lookReliefMaxMm) : 0));
  },
});

/** Swappable looks: add an entry for another idea (e.g. a side skyline built from a new term). */
const LAMP_OFF_LOOK_STRATEGIES = [topViewDotsLook, reliefLook];
const findLampOffLook = (lookId) => LAMP_OFF_LOOK_STRATEGIES.find((strategy) => strategy.id === lookId) || null;

/** Shading (0..1 per look pixel) for the "Hidden look" preview under the current settings. */
function lookViewShade(lookTarget, settings) {
  const strategy = findLampOffLook(settings.lampOffLookId);
  return (strategy ? strategy.viewShade : maskViewShade)(lookTarget, settings);
}
