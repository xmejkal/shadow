/* Lamp-off looks: what the standing blocks should look like with the lamp OFF (hidden-shape mode).
 *
 * With the lamp on, the blocks throw the wanted shadow picture. With the lamp off, the same blocks should read
 * as a different picture, the "look". A look strategy turns that second picture into one more term of the
 * placement score in js/engines/scattered-placement.js, so the learning balances shadow match against look match.
 *
 * Physics that makes this possible: a block may stand anywhere inside the dark part of the shadow picture, as long
 * as its own shadow stays inside that dark part. So the look can only be drawn where the shadow is dark. Pegs the
 * shadow needs anyway (at the inner edge of each dark part) are free to be part of the look; extra "decoy" pegs
 * fill in the rest.
 *
 * Strategy interface (all look strategies provide these):
 *   id, label, description
 *   createState({ grid, lookTarget, settings })  -> running state for one placement run, or null when there is no look
 *   describePeg(state, peg)                      -> stores what the peg adds to the look on the peg itself
 *   applyPeg(state, peg, sign)                   -> score change when a peg is added (+1) or removed (-1)
 *   suggestSpot(state, random)                   -> [x, y] in mm where a decoy would help most, or null
 *   summarize(state)                             -> { match, reachableShare } for the stats panel (0..1)
 * `grid` is the scoring grid of scattered-placement.js (cell size, columns, rows, wanted shadow per cell).
 * `lookTarget` is { widthPx, heightPx, darkMask } (1 = the look is dark/solid there).
 */
'use strict';

const LOOK_NONE_ID = 'none';
const LOOK_TOP_VIEW_DOTS_ID = 'top-view-dots';

const LOOK_SUGGEST_ATTEMPTS = 40;
const LOOK_SPOT_ATTEMPTS = 6;
const LOOK_MIN_DEFICIT_TO_SUGGEST = 0.06;   // a look cell must be this much emptier than wanted before a decoy goes there
const LOOK_MIN_CELL_COUNT = 1;

/**
 * Top-view dots: seen from above, the blocks themselves draw the hidden picture, like a halftone.
 * The picture is cut into coarse "look cells". In each one the blocks' footprints should cover about
 * (look density) x (how much of the cell is solid in the look picture and reachable by shadow).
 * Error per look cell = (ink - wanted ink)^2, weighted by the cell's size and the look strength setting.
 */
const topViewDotsLook = {
  id: LOOK_TOP_VIEW_DOTS_ID,
  label: 'Top view: the blocks draw it',
  description: 'Seen from above with the lamp off, the blocks form the hidden picture like a halftone.',

  createState({ grid, lookTarget, settings }) {
    if (!lookTarget || !lookTarget.darkMask) return null;
    const cellsPerLookCell = Math.max(2, Math.round(settings.lookCellMm / grid.cellSize));
    const lookColumns = Math.ceil(grid.columns / cellsPerLookCell), lookRows = Math.ceil(grid.rows / cellsPerLookCell);
    const lookCellCount = lookColumns * lookRows;
    const lookIndexOfCell = new Int32Array(grid.columns * grid.rows);
    const fineCellCount = new Float32Array(lookCellCount), reachableCount = new Float32Array(lookCellCount);
    let solidCount = 0, reachableSolidCount = 0;
    for (let row = 0; row < grid.rows; row++) {
      const lookRow = Math.floor(row / cellsPerLookCell);
      const lookPixelRow = Math.min(lookTarget.heightPx - 1, Math.floor((row + 0.5) / grid.rows * lookTarget.heightPx));
      for (let column = 0; column < grid.columns; column++) {
        const index = row * grid.columns + column, lookIndex = lookRow * lookColumns + Math.floor(column / cellsPerLookCell);
        lookIndexOfCell[index] = lookIndex;
        fineCellCount[lookIndex]++;
        const lookPixelColumn = Math.min(lookTarget.widthPx - 1, Math.floor((column + 0.5) / grid.columns * lookTarget.widthPx));
        const isSolidInLook = lookTarget.darkMask[lookPixelRow * lookTarget.widthPx + lookPixelColumn] === 1;
        if (!isSolidInLook) continue;
        solidCount++;
        if (grid.wanted[index] === 1) { reachableCount[lookIndex]++; reachableSolidCount++; }
      }
    }
    const wantedInk = new Float32Array(lookCellCount);
    const cellsWithInk = [];
    for (let lookIndex = 0; lookIndex < lookCellCount; lookIndex++) {
      if (fineCellCount[lookIndex] < LOOK_MIN_CELL_COUNT) continue;
      wantedInk[lookIndex] = settings.lookDensityPercent / 100 * reachableCount[lookIndex] / fineCellCount[lookIndex];
      if (wantedInk[lookIndex] > 0) cellsWithInk.push(lookIndex);
    }
    return {
      strategy: topViewDotsLook, grid, cellsPerLookCell, lookColumns, lookRows, lookIndexOfCell, fineCellCount, wantedInk,
      cellsWithInk: Int32Array.from(cellsWithInk), ink: new Float32Array(lookCellCount),
      strength: settings.lookStrength, reachableShare: solidCount ? reachableSolidCount / solidCount : 0,
    };
  },

  /** Which look cells the peg's footprint touches, and how much of each it covers (share of the cell, 0..1). */
  describePeg(state, peg) {
    const shares = new Map();
    for (const cell of peg.footCells) {
      const lookIndex = state.lookIndexOfCell[cell];
      shares.set(lookIndex, (shares.get(lookIndex) || 0) + 1);
    }
    peg.lookCells = Int32Array.from(shares.keys());
    peg.lookShares = Float32Array.from(shares.values(), (count, position) => count / state.fineCellCount[peg.lookCells[position]]);
  },

  applyPeg(state, peg, sign) {
    let scoreChange = 0;
    for (let position = 0; position < peg.lookCells.length; position++) {
      const lookIndex = peg.lookCells[position], share = sign * peg.lookShares[position];
      const errorBefore = state.ink[lookIndex] - state.wantedInk[lookIndex], errorAfter = errorBefore + share;
      scoreChange -= state.strength * state.fineCellCount[lookIndex] * (errorAfter * errorAfter - errorBefore * errorBefore);
      state.ink[lookIndex] += share;
    }
    return scoreChange;
  },

  suggestSpot(state, random) {
    if (!state.cellsWithInk.length) return null;
    const { grid, cellsPerLookCell, lookColumns } = state;
    for (let attempt = 0; attempt < LOOK_SUGGEST_ATTEMPTS; attempt++) {
      const lookIndex = state.cellsWithInk[Math.floor(random() * state.cellsWithInk.length)];
      if (state.wantedInk[lookIndex] - state.ink[lookIndex] < LOOK_MIN_DEFICIT_TO_SUGGEST) continue;
      const firstColumn = (lookIndex % lookColumns) * cellsPerLookCell, firstRow = Math.floor(lookIndex / lookColumns) * cellsPerLookCell;
      for (let spotAttempt = 0; spotAttempt < LOOK_SPOT_ATTEMPTS; spotAttempt++) {
        const column = Math.min(grid.columns - 1, firstColumn + Math.floor(random() * cellsPerLookCell));
        const row = Math.min(grid.rows - 1, firstRow + Math.floor(random() * cellsPerLookCell));
        if (grid.wanted[row * grid.columns + column] === 1) return [grid.left + (column + random()) * grid.cellSize, grid.top - (row + random()) * grid.cellSize];
      }
    }
    return null;
  },

  /** match: how much of the wanted ink the blocks supply in the right places (1 = a perfect halftone of the look). */
  summarize(state) {
    let overlap = 0, union = 0;
    for (let lookIndex = 0; lookIndex < state.ink.length; lookIndex++) {
      overlap += Math.min(state.ink[lookIndex], state.wantedInk[lookIndex]);
      union += Math.max(state.ink[lookIndex], state.wantedInk[lookIndex]);
    }
    return { match: union ? overlap / union : 0, reachableShare: state.reachableShare };
  },
};

/** Swappable looks: add an entry for another idea (e.g. a height relief or a side skyline). */
const LAMP_OFF_LOOK_STRATEGIES = [topViewDotsLook];
const findLampOffLook = (lookId) => LAMP_OFF_LOOK_STRATEGIES.find((strategy) => strategy.id === lookId) || null;
