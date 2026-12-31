/* Scattered (learned) placement for the standing-blocks engine: no rings, no slices.
 *
 * 1. Greedy random placement: pick a random spot in a dark part of the picture that no shadow covers yet,
 *    try a couple of dozen random pegs there (size, turn), keep the one that adds the most wanted shadow
 *    for the least extra shadow. Repeat until the picture is covered or nothing helps any more.
 * 2. Learning (simulated annealing): over and over, nudge / turn / resize / remove / add a random peg.
 *    Improvements are always kept; slightly worse changes are sometimes kept early on, less and less
 *    later, so the layout can escape dead ends.
 * Each peg starts with a calculated height (its shadow ends where the dark part ends) times a random
 * factor; learning then makes pegs taller or shorter, turns, moves and resizes them.
 * Scoring works on a coarse grid over the picture (fast enough to try thousands of changes).
 */
'use strict';

const SCATTER_GRID_CELLS_ACROSS = 260;
const SCATTER_CANDIDATES_PER_PEG = 24;
const SCATTER_MAX_PEGS = 3000;
const SCATTER_TARGET_COVERAGE = 0.99;
const SCATTER_STALL_LIMIT = 80;            // give up placing after this many tries in a row that don't help
const SCATTER_PEG_COST = 3;                // in grid cells: every peg must earn its place
const SCATTER_OVERLAP_COST = 2;            // per grid cell where two pegs stand on each other
const SCATTER_MAX_RANDOM_TURN_DEG = 60;    // at full randomness
const SCATTER_SIZE_SPREAD = 1.2;           // sizes vary by up to ±60 % at full randomness
const SCATTER_RAY_STEP_MM = 0.5;
const SCATTER_RAY_GAP_MM = 1;              // gaps in the dark part shorter than this are bridged
const ANNEAL_START_TEMPERATURE = 2;
const ANNEAL_END_TEMPERATURE = 0.05;
const ANNEAL_ADD_PROBABILITY = 0.15;
const ANNEAL_REMOVE_PROBABILITY = 0.12;
const ANNEAL_TURN_JITTER_DEG = 15;
const SCATTER_HEIGHT_SPREAD = 0.8;         // start heights vary by up to ±40 % around the calculated one at full randomness
const MIN_HEIGHT_FACTOR = 0.3;
const MAX_HEIGHT_FACTOR = 1.6;
const ANNEAL_HEIGHT_JITTER = 0.12;
const POST_GRID_RESOLUTION_SEGMENTS = 16;
const ANNEAL_DECOY_SHARE = 0.5;            // with a lamp-off look, this share of "add" moves go where the look wants more material
const DECOY_MAX_HEIGHT_FACTOR = 1;         // decoys stay low enough that their shadow ends inside the dark part

const SCATTER_PROGRESS_EVERY_STEPS = 64;   // how often the stepwise version reports progress (and can be interrupted)
const SCATTER_PROGRESS_EVERY_PEGS = 8;     // same, during the greedy first placement
const SCATTER_GREEDY_PROGRESS_SHARE = 0.1; // the greedy placement counts as this much of the total progress

/** Places pegs at random spots and then improves the layout by trial and error. Returns { blocks, summary }. Blocks the page until done. */
const placeScatteredPegs = (options) => SlicedRun.runToCompletion(placeScatteredPegsSteps(options));

/** The same, as a generator for SlicedRun: yields { progress, label } now and then, returns { blocks, summary }. */
function* placeScatteredPegsSteps({ settings, target, ledPosition, pixelsPerMm, ledHeight, keepOutRadius, minBlockHeight, maxBlockHeight, random }) {
  const grid = buildScatterGrid(target, ledPosition, pixelsPerMm, keepOutRadius, settings.shadowBias);
  // Hidden-shape mode: a second picture the blocks should draw when the lamp is off (js/lamp-off-looks.js).
  const lookStrategy = findLampOffLook(settings.lampOffLookId);
  /** The tallest a block can stand at (x, y) mm without its shadow leaving the dark part: its shadow just reaches the end of the dark stretch. */
  const ceilingHeightAt = (x, y) => {
    const radius = Math.hypot(x, y), shadowEnd = findDarkStretchEnd(target, ledPosition, pixelsPerMm, Math.atan2(y, x), radius);
    return shadowEnd > radius ? Math.min(maxBlockHeight, ledHeight * (1 - radius / shadowEnd)) : minBlockHeight;
  };
  grid.look = lookStrategy ? lookStrategy.createState({ grid, lookTarget: target.lookTarget, settings, ceilingHeightAt }) : null;
  const randomness = settings.layoutRandomness;
  const shape = settings.blockShape === 'cylinder' ? 'cylinder' : 'box';
  const pegs = [];

  /**
   * A peg at (x, y) with a turn away from facing the lamp, a size factor and a height factor
   * (1 = exactly tall enough for its shadow to end where the dark part ends; learning may change it).
   */
  const createPeg = (x, y, turnDeg, sizeFactor, heightFactor) => {
    const radius = Math.hypot(x, y);
    const width = Math.max(0.6, settings.pegWidthMm * sizeFactor);
    const depth = shape === 'cylinder' ? width : Math.max(0.6, settings.blockDepthMm * sizeFactor);
    if (radius - depth < keepOutRadius) return null;
    const angleToLamp = Math.atan2(y, x);
    const backRadius = radius + depth / 2;
    const shadowEnd = findDarkStretchEnd(target, ledPosition, pixelsPerMm, angleToLamp, backRadius);
    const neededHeight = shadowEnd > backRadius ? ledHeight * (1 - backRadius / shadowEnd) : minBlockHeight;
    const height = Math.min(maxBlockHeight, Math.max(minBlockHeight, neededHeight * heightFactor));
    const block = {
      shape, sector: 0, centerX: x, centerY: y, centerAngle: angleToLamp, sliceCenterAngle: angleToLamp,
      sliceHalfAngle: Math.atan2(width / 2, radius), footRadius: radius - depth / 2, backRadius, depth, width, height,
      shadowEnd: backRadius * ledHeight / (ledHeight - height), turnDeg, sizeFactor, heightFactor,
    };
    setBlockFacing(block, angleToLamp + turnDeg * Math.PI / 180);
    block.shadowCells = rasterizeConvexPolygon(grid, blockShadowOutline(block, ledHeight));
    block.footCells = rasterizeConvexPolygon(grid, block.footprint);
    if (!block.shadowCells.length) return null;
    if (grid.look) grid.look.strategy.describePeg(grid.look, block);
    return block;
  };
  const randomTurn = () => (random() * 2 - 1) * SCATTER_MAX_RANDOM_TURN_DEG * randomness;
  const randomSize = () => 1 + randomness * (random() - 0.5) * SCATTER_SIZE_SPREAD;
  const randomHeightFactor = () => 1 + randomness * (random() - 0.5) * SCATTER_HEIGHT_SPREAD;
  const randomPegInUncoveredDark = () => {
    const cell = pickUncoveredDarkCell(grid, random);
    if (cell < 0) return null;
    const [x, y] = gridCellCentre(grid, cell);
    return createPeg(x + (random() - 0.5) * grid.cellSize, y + (random() - 0.5) * grid.cellSize, randomTurn(), randomSize(), randomHeightFactor());
  };

  /** A low peg where the lamp-off look wants more material (its shadow must stay inside the dark part), or null. */
  const randomDecoyForLook = () => {
    const spot = grid.look && grid.look.strategy.suggestSpot(grid.look, random);
    if (!spot) return null;
    const heightFactor = spot.heightFactor ?? MIN_HEIGHT_FACTOR + random() * (DECOY_MAX_HEIGHT_FACTOR - MIN_HEIGHT_FACTOR);
    return createPeg(spot.x, spot.y, randomTurn(), randomSize(), heightFactor);
  };

  // 1. Greedy random placement.
  let stalledTries = 0;
  while (pegs.length < SCATTER_MAX_PEGS && stalledTries < SCATTER_STALL_LIMIT && grid.coveredDarkCount < SCATTER_TARGET_COVERAGE * grid.darkCellCount) {
    let bestPeg = null, bestGain = 0;
    for (let candidate = 0; candidate < SCATTER_CANDIDATES_PER_PEG; candidate++) {
      const peg = randomPegInUncoveredDark();
      if (!peg) continue;
      const gain = applyPegToGrid(grid, peg, 1);
      applyPegToGrid(grid, peg, -1);
      if (gain > bestGain) { bestGain = gain; bestPeg = peg; }
    }
    if (bestPeg) { applyPegToGrid(grid, bestPeg, 1); pegs.push(bestPeg); stalledTries = 0; }
    else stalledTries++;
    if (pegs.length % SCATTER_PROGRESS_EVERY_PEGS === 0) yield { progress: SCATTER_GREEDY_PROGRESS_SHARE * grid.coveredDarkCount / Math.max(1, SCATTER_TARGET_COVERAGE * grid.darkCellCount), label: 'Placing blocks' };
  }
  const coverageAfterPlacement = grid.coveredDarkCount / Math.max(1, grid.darkCellCount);

  // 2. Learning by trial and error (simulated annealing).
  const learningSteps = Math.round(settings.learningSteps);
  let acceptedChanges = 0;
  for (let step = 0; step < learningSteps && pegs.length; step++) {
    if (step % SCATTER_PROGRESS_EVERY_STEPS === 0) yield { progress: SCATTER_GREEDY_PROGRESS_SHARE + (1 - SCATTER_GREEDY_PROGRESS_SHARE) * step / learningSteps, label: 'Learning' };
    const temperature = ANNEAL_START_TEMPERATURE * Math.pow(ANNEAL_END_TEMPERATURE / ANNEAL_START_TEMPERATURE, step / learningSteps);
    const accept = (delta) => delta >= 0 || random() < Math.exp(delta / temperature);
    const choice = random();
    if (choice < ANNEAL_ADD_PROBABILITY) {
      const peg = (grid.look && random() < ANNEAL_DECOY_SHARE ? randomDecoyForLook() : null) || randomPegInUncoveredDark();
      if (!peg) continue;
      const delta = applyPegToGrid(grid, peg, 1);
      if (accept(delta)) { pegs.push(peg); acceptedChanges++; } else applyPegToGrid(grid, peg, -1);
    } else if (choice < ANNEAL_ADD_PROBABILITY + ANNEAL_REMOVE_PROBABILITY) {
      const index = Math.floor(random() * pegs.length);
      const delta = applyPegToGrid(grid, pegs[index], -1);
      if (accept(delta)) { pegs.splice(index, 1); acceptedChanges++; } else applyPegToGrid(grid, pegs[index], 1);
    } else {
      const index = Math.floor(random() * pegs.length), oldPeg = pegs[index];
      const newPeg = createPeg(
        oldPeg.centerX + gaussianRandom(random) * settings.pegWidthMm * 0.6,
        oldPeg.centerY + gaussianRandom(random) * settings.pegWidthMm * 0.6,
        oldPeg.turnDeg + gaussianRandom(random) * ANNEAL_TURN_JITTER_DEG,
        Math.max(0.4, oldPeg.sizeFactor * (1 + gaussianRandom(random) * 0.15)),
        Math.min(MAX_HEIGHT_FACTOR, Math.max(MIN_HEIGHT_FACTOR, oldPeg.heightFactor + gaussianRandom(random) * ANNEAL_HEIGHT_JITTER)),
      );
      if (!newPeg) continue;
      const delta = applyPegToGrid(grid, oldPeg, -1) + applyPegToGrid(grid, newPeg, 1);
      if (accept(delta)) { pegs[index] = newPeg; acceptedChanges++; }
      else { applyPegToGrid(grid, newPeg, -1); applyPegToGrid(grid, oldPeg, 1); }
    }
  }

  const lookSummary = grid.look ? { strategyId: lookStrategy.id, ...lookStrategy.summarize(grid.look) } : null;
  for (const peg of pegs) { delete peg.shadowCells; delete peg.footCells; delete peg.lookCells; delete peg.lookShares; }
  return {
    blocks: pegs,
    summary: { coverageAfterPlacement, finalCoverage: grid.coveredDarkCount / Math.max(1, grid.darkCellCount), learningSteps, acceptedChanges, look: lookSummary },
  };
}

/* ---------- Scoring grid ---------- */
/** Coarse grid over the picture in mm (lamp at the origin): which cells should be dark, and running counts. */
function buildScatterGrid(target, ledPosition, pixelsPerMm, keepOutRadius, shadowBias) {
  const left = -ledPosition.xPx / pixelsPerMm, top = ledPosition.yPx / pixelsPerMm;
  const widthMm = target.widthPx / pixelsPerMm, heightMm = target.heightPx / pixelsPerMm;
  const cellSize = widthMm / SCATTER_GRID_CELLS_ACROSS;
  const columns = SCATTER_GRID_CELLS_ACROSS, rows = Math.max(1, Math.round(heightMm / cellSize));
  const wanted = new Int8Array(columns * rows); // 1 = wants shadow, -1 = wants light, 0 = ignore (inside the keep-clear circle)
  let darkCellCount = 0;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = left + (column + 0.5) * cellSize, y = top - (row + 0.5) * cellSize;
      const index = row * columns + column;
      if (Math.hypot(x, y) < keepOutRadius) continue;
      const isDark = isTargetDarkAt(target, ledPosition.xPx + x * pixelsPerMm, ledPosition.yPx - y * pixelsPerMm);
      wanted[index] = isDark ? 1 : -1;
      if (isDark) darkCellCount++;
    }
  }
  const darkCells = new Int32Array(darkCellCount);
  for (let index = 0, next = 0; index < wanted.length; index++) if (wanted[index] === 1) darkCells[next++] = index;
  return {
    left, top, cellSize, columns, rows, wanted, darkCells, darkCellCount,
    shadowCount: new Uint16Array(columns * rows), footCount: new Uint16Array(columns * rows), coveredDarkCount: 0,
    darkWeight: 2 * shadowBias, lightWeight: 2 * (1 - shadowBias),
  };
}
const gridCellCentre = (grid, index) => [grid.left + (index % grid.columns + 0.5) * grid.cellSize, grid.top - (Math.floor(index / grid.columns) + 0.5) * grid.cellSize];

/** A random dark cell no shadow covers yet (rejection sampling), or -1. */
function pickUncoveredDarkCell(grid, random) {
  if (!grid.darkCellCount) return -1;
  for (let attempt = 0; attempt < 40; attempt++) {
    const cell = grid.darkCells[Math.floor(random() * grid.darkCellCount)];
    if (grid.shadowCount[cell] === 0) return cell;
  }
  return -1;
}

/** Grid cells whose centres lie inside a convex polygon (mm, counter-clockwise). Always at least the cell under its centre. */
function rasterizeConvexPolygon(grid, polygon) {
  const xs = polygon.map((point) => point[0]), ys = polygon.map((point) => point[1]);
  const firstColumn = Math.max(0, Math.floor((Math.min(...xs) - grid.left) / grid.cellSize));
  const lastColumn = Math.min(grid.columns - 1, Math.floor((Math.max(...xs) - grid.left) / grid.cellSize));
  const firstRow = Math.max(0, Math.floor((grid.top - Math.max(...ys)) / grid.cellSize));
  const lastRow = Math.min(grid.rows - 1, Math.floor((grid.top - Math.min(...ys)) / grid.cellSize));
  const cells = [];
  for (let row = firstRow; row <= lastRow; row++) {
    for (let column = firstColumn; column <= lastColumn; column++) {
      if (isInsideConvexPolygon(polygon, grid.left + (column + 0.5) * grid.cellSize, grid.top - (row + 0.5) * grid.cellSize)) cells.push(row * grid.columns + column);
    }
  }
  if (!cells.length) {
    const centreX = xs.reduce((sum, value) => sum + value, 0) / xs.length, centreY = ys.reduce((sum, value) => sum + value, 0) / ys.length;
    const column = Math.floor((centreX - grid.left) / grid.cellSize), row = Math.floor((grid.top - centreY) / grid.cellSize);
    if (column >= 0 && row >= 0 && column < grid.columns && row < grid.rows) cells.push(row * grid.columns + column);
  }
  return Int32Array.from(cells);
}

/**
 * Adds (sign +1) or removes (sign -1) a peg's shadow and footprint on the grid.
 * Returns the change in score: wanted shadow gained, unwanted shadow and overlap and the peg itself cost.
 */
function applyPegToGrid(grid, peg, sign) {
  let delta = 0;
  for (const cell of peg.shadowCells) {
    const wanted = grid.wanted[cell];
    if (sign > 0) {
      if (grid.shadowCount[cell]++ === 0 && wanted) {
        delta += wanted > 0 ? grid.darkWeight : -grid.lightWeight;
        if (wanted > 0) grid.coveredDarkCount++;
      }
    } else if (--grid.shadowCount[cell] === 0 && wanted) {
      delta -= wanted > 0 ? grid.darkWeight : -grid.lightWeight;
      if (wanted > 0) grid.coveredDarkCount--;
    }
  }
  for (const cell of peg.footCells) {
    if (sign > 0) { if (grid.footCount[cell]++ >= 1) delta -= SCATTER_OVERLAP_COST; }
    else if (--grid.footCount[cell] >= 1) delta += SCATTER_OVERLAP_COST;
  }
  if (grid.look) delta += grid.look.strategy.applyPeg(grid.look, peg, sign);
  return delta - sign * SCATTER_PEG_COST;
}

/** Walks outward along a ray from `startRadius` while the picture stays dark; returns where it turns light. */
function findDarkStretchEnd(target, ledPosition, pixelsPerMm, angle, startRadius) {
  const cosine = Math.cos(angle), sine = Math.sin(angle);
  let radius = startRadius, lastDarkRadius = startRadius;
  const limit = startRadius + Math.max(target.widthPx, target.heightPx) / pixelsPerMm * 1.5;
  while (radius < limit) {
    if (isTargetDarkAt(target, ledPosition.xPx + radius * cosine * pixelsPerMm, ledPosition.yPx - radius * sine * pixelsPerMm)) lastDarkRadius = radius;
    else if (radius - lastDarkRadius > SCATTER_RAY_GAP_MM) break;
    radius += SCATTER_RAY_STEP_MM;
  }
  return lastDarkRadius + SCATTER_RAY_STEP_MM / 2;
}
