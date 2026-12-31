/* Sculpture lab core: several lamps, one object, each lamp throws its own picture on its own wall.
 *
 * Method (voxel carving, after Mitra and Pauly 2009): a voxel may exist only if EVERY lamp sees it land on a dark
 * pixel of that lamp's picture. Carving away all other voxels leaves the biggest object that never throws an unwanted
 * shadow. Three steps make that object printable:
 *   1. struts   parts that would float are tied to the rest along the path that throws the least stray shadow; a part
 *               that adds less wanted shadow than its strut spoils is dropped (connectFloatingParts)
 *   2. plate    a round base plate joins everything that stands on it; it lies below the lamps, so it throws no shadow
 *   3. mesh     the surface runs exactly along the edge of the pictures instead of along voxel cubes (buildObject)
 * A learner searches for the lamp positions and picture placements (the "genome", a plain list of numbers) under which
 * the printable object shadows the wanted pictures best.
 *
 * Geometry: lamp i has azimuth phi_i. It sits at -D_i * (cos phi_i, sin phi_i), level with the top of the base plate
 * (height 0); its wall is the vertical plane at +W_i * (cos phi_i, sin phi_i). The sculpture stands around the origin.
 *
 * Lamp list shape (shared with the hidden-shape work): { x, y, heightMm, azimuthDeg, lightDistanceMm, wallDistanceMm, picture }.
 * Everything is a plain function over typed arrays: no DOM, runs in node and in the page. Numbers are simulation only. */
(function (root) {
  'use strict';
  if (typeof module !== 'undefined') {   // node only; the page loads these by script tag
    if (!root.ParameterSearch) root.ParameterSearch = require('./parameter-search.js');
    if (!root.SlicedRun) root.SlicedRun = require('./sliced-run.js');
    if (!root.distanceToNearest) require('vm').runInThisContext(require('fs').readFileSync(require('path').join(__dirname, 'mask-tools.js'), 'utf8'));
  }

  const DEFAULTS = Object.freeze({
    pictureColumns: 160, pictureRows: 120,
    voxelMm: 2, halfExtentMm: 60, heightMm: 90,
    lampHeightMm: 0,
    meshCellMm: 1.5, edgeSmoothingRounds: 1, plateMm: 3, plateMarginMm: 3,
    strutDiameterMm: 2.6,
  });
  const MIN_PICTURE_RETAINED = 0.985;        // share of a picture's dark pixels that must stay inside its frame
  const OBJECTIVE_WEIGHT_ALL_VOXELS = 0.3;

  /* ---------- genome: a flat vector of named numbers, each with a range ---------- */
  const PICTURE_LABELS = ['A', 'B', 'C'];
  const LAMP_AZIMUTH_REACH_DEG = { 2: 40, 3: 25 };   // how far lamps B and C may move from an even spread over the half circle

  /** The genes of a set-up with `lampCount` lamps. Lamp A stays at angle 0. */
  function genesFor(lampCount) {
    const letters = PICTURE_LABELS.slice(0, lampCount), reach = LAMP_AZIMUTH_REACH_DEG[lampCount];
    return [
      ...letters.slice(1).map((letter, index) => { const start = 180 * (index + 1) / lampCount; return { name: `lamp${letter}AzimuthDeg`, label: `Angle from lamp A to lamp ${letter}`, unit: '°', min: start - reach, max: start + reach, start, step: 1 }; }),
      ...letters.flatMap((letter) => [
        { name: `lamp${letter}LightDistanceMm`, label: `Lamp ${letter} distance from the object`, unit: ' mm', min: 250, max: 900, start: 500, step: 5 },
        { name: `lamp${letter}WallDistanceMm`, label: `Wall ${letter} distance from the object`, unit: ' mm', min: 250, max: 900, start: 500, step: 5 },
      ]),
      ...letters.flatMap((letter) => [
        { name: `picture${letter}ScaleX`, label: `Picture ${letter} width`, unit: '×', min: 0.5, max: 1.0, start: 1, step: 0.01 },
        { name: `picture${letter}ScaleY`, label: `Picture ${letter} height`, unit: '×', min: 0.5, max: 1.0, start: 1, step: 0.01 },
        { name: `picture${letter}ShiftX`, label: `Picture ${letter} sideways`, unit: '', min: -0.25, max: 0.25, start: 0, step: 0.01 },
        { name: `picture${letter}ShiftY`, label: `Picture ${letter} up or down`, unit: '', min: -0.25, max: 0.25, start: 0, step: 0.01 },
      ]),
    ];
  }
  const startVector = (genes) => genes.map((gene) => gene.start);
  const genesByName = (vector, genes) => Object.fromEntries(genes.map((gene, index) => [gene.name, vector[index]]));

  /** The lamps (shared shape) that a genome describes. */
  function lampsFromGenome(vector, genes, config) {
    const values = genesByName(vector, genes);
    return PICTURE_LABELS.filter((letter) => `lamp${letter}LightDistanceMm` in values).map((picture) => {
      const azimuthDeg = values[`lamp${picture}AzimuthDeg`] || 0, lightDistanceMm = values[`lamp${picture}LightDistanceMm`], phi = azimuthDeg * Math.PI / 180;
      return { x: -lightDistanceMm * Math.cos(phi), y: -lightDistanceMm * Math.sin(phi), heightMm: config.lampHeightMm, azimuthDeg, lightDistanceMm, wallDistanceMm: values[`lamp${picture}WallDistanceMm`], picture };
    });
  }

  /* ---------- views, grid, projection ---------- */
  function makeView(lamp, config) {
    const phi = lamp.azimuthDeg * Math.PI / 180;
    const axis = [Math.cos(phi), Math.sin(phi)];
    const right = [axis[1], -axis[0]];
    const magnificationAtOrigin = (lamp.lightDistanceMm + lamp.wallDistanceMm) / lamp.lightDistanceMm;
    const wallWidthMm = 2 * config.halfExtentMm * magnificationAtOrigin;
    return { lamp, axis, right, lightDistanceMm: lamp.lightDistanceMm, wallDistanceMm: lamp.wallDistanceMm, pixelMm: wallWidthMm / config.pictureColumns, wallWidthMm };
  }
  /** Cell grid around the origin. `layersBelow` cells reach under height 0 (room for the base plate). */
  function makeGrid(config, voxelMm = config.voxelMm, layersBelow = 0) {
    const cellsXY = Math.round(2 * config.halfExtentMm / voxelMm), cellsZ = Math.round(config.heightMm / voxelMm) + layersBelow;
    return { cellsXY, cellsZ, voxelMm, half: config.halfExtentMm, layersBelow, data: new Uint8Array(cellsXY * cellsXY * cellsZ) };
  }
  const voxelIndex = (grid, ix, iy, iz) => (iz * grid.cellsXY + iy) * grid.cellsXY + ix;
  const voxelCenter = (grid, ix, iy, iz) => [-grid.half + (ix + 0.5) * grid.voxelMm, -grid.half + (iy + 0.5) * grid.voxelMm, (iz - grid.layersBelow + 0.5) * grid.voxelMm];
  function centerOfIndex(grid, index) {
    const layer = grid.cellsXY * grid.cellsXY;
    return voxelCenter(grid, index % grid.cellsXY, Math.floor(index / grid.cellsXY) % grid.cellsXY, Math.floor(index / layer));
  }

  /** Where a world point lands on a view's wall picture: [column, row] as floats. */
  function projectToWall(view, config, x, y, z) {
    const along = x * view.axis[0] + y * view.axis[1];
    const sideways = x * view.right[0] + y * view.right[1];
    const magnification = (view.lightDistanceMm + view.wallDistanceMm) / (view.lightDistanceMm + along);
    const lampHeight = view.lamp.heightMm;
    return [sideways * magnification / view.pixelMm + config.pictureColumns / 2, config.pictureRows - (lampHeight + (z - lampHeight) * magnification) / view.pixelMm];
  }
  /** What a shadow does at a place of the wall picture: spoils it, is wanted, or falls on the table in front of the wall (only under a raised lamp). */
  const LANDING = { stray: 0, wanted: 1, table: 2 };
  function landingAt(mask, config, column, row) {
    if (row >= config.pictureRows) return LANDING.table;
    const c = Math.floor(column), r = Math.floor(row);
    return c >= 0 && r >= 0 && c < config.pictureColumns && mask[r * config.pictureColumns + c] ? LANDING.wanted : LANDING.stray;
  }

  /** Carve: keep a voxel if no view sees it on a light pixel and at least one sees it on a dark one. masks[i] is the picture
   *  of view i (1 = shadow). Returns the grid and, per view, `stray`: 1 where a voxel would throw an unwanted shadow. */
  function carve(masks, lamps, config) {
    const views = lamps.map((lamp) => makeView(lamp, config));
    const grid = makeGrid(config), stray = views.map(() => new Uint8Array(grid.data.length));
    let index = 0;
    for (let iz = 0; iz < grid.cellsZ; iz++) for (let iy = 0; iy < grid.cellsXY; iy++) for (let ix = 0; ix < grid.cellsXY; ix++, index++) {
      const [x, y, z] = voxelCenter(grid, ix, iy, iz);
      let spoils = false, isWanted = false;
      for (let v = 0; v < views.length; v++) {
        const [column, row] = projectToWall(views[v], config, x, y, z), landing = landingAt(masks[v], config, column, row);
        if (landing === LANDING.stray) { spoils = true; stray[v][index] = 1; } else if (landing === LANDING.wanted) isWanted = true;
      }
      grid.data[index] = isWanted && !spoils ? 1 : 0;
    }
    return { grid, views, stray };
  }

  /** Match (intersection over union), missing and extra shadow as shares of the wanted shadow. */
  function compare(shadow, wanted) {
    let both = 0, either = 0, wantedCount = 0, missing = 0, extra = 0;
    for (let i = 0; i < wanted.length; i++) {
      if (shadow[i] && wanted[i]) both++;
      if (shadow[i] || wanted[i]) either++;
      if (wanted[i]) { wantedCount++; if (!shadow[i]) missing++; }
      if (shadow[i] && !wanted[i]) extra++;
    }
    return { match: either ? both / either : 0, missing: wantedCount ? missing / wantedCount : 0, extra: wantedCount ? extra / wantedCount : 0 };
  }

  /* ---------- pieces ---------- */
  const NEIGHBOUR_STEPS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], UPWARDS = 4;
  const forEachNeighbour = (grid, index, visit) => {
    const { cellsXY, cellsZ } = grid, layer = cellsXY * cellsXY;
    const ix = index % cellsXY, iy = Math.floor(index / cellsXY) % cellsXY, iz = Math.floor(index / layer);
    if (ix + 1 < cellsXY) visit(index + 1, 0); if (ix > 0) visit(index - 1, 1);
    if (iy + 1 < cellsXY) visit(index + cellsXY, 2); if (iy > 0) visit(index - cellsXY, 3);
    if (iz + 1 < cellsZ) visit(index + layer, 4); if (iz > 0) visit(index - layer, 5);
  };

  /** Splits the filled voxels into pieces that hang together face to face. pieces[k] = { voxels, standing } (standing = touches the base);
   *  pieceOf[voxel] = k, or -1 for an empty voxel. */
  function findPieces(grid) {
    const pieces = [], pieceOf = new Int32Array(grid.data.length).fill(-1), baseEnd = (grid.layersBelow + 1) * grid.cellsXY * grid.cellsXY;
    for (let start = 0; start < pieceOf.length; start++) {
      if (!grid.data[start] || pieceOf[start] >= 0) continue;
      const voxels = [start], number = pieces.length; pieceOf[start] = number;
      for (let at = 0; at < voxels.length; at++) forEachNeighbour(grid, voxels[at], (next) => { if (grid.data[next] && pieceOf[next] < 0) { pieceOf[next] = number; voxels.push(next); } });
      pieces.push({ voxels, standing: start < baseEnd });   // the scan goes upwards, so the first voxel is the lowest
    }
    return { pieces, pieceOf };
  }

  /** Adds the shadow of a voxel (a square footprint of `sizeMm`) to one wall; calls visit(pixel) for every pixel it covers. */
  function forEachShadowPixel(view, config, [x, y, z], sizeMm, visit) {
    const { pictureColumns: columns, pictureRows: rows } = config;
    const [column, row] = projectToWall(view, config, x, y, z), reach = sizeMm / 2 * columns / (2 * config.halfExtentMm);
    const firstColumn = Math.max(0, Math.ceil(column - reach - 0.5)), lastColumn = Math.min(columns - 1, Math.floor(column + reach - 0.5));
    const firstRow = Math.max(0, Math.ceil(row - reach - 0.5)), lastRow = Math.min(rows - 1, Math.floor(row + reach - 0.5));
    for (let r = firstRow; r <= lastRow; r++) for (let c = firstColumn; c <= lastColumn; c++) visit(r * columns + c);
  }

  /* ---------- struts: tie floating parts to the rest where it spoils the shadows least ---------- */
  const COST_PER_PIXEL = 8;            // whole-number costs: one stray pixel = 8, one step of strut = 1 (so ties go to the shorter strut)
  const VISITS_PER_SLICE = 30000;      // voxels looked at between two pauses of a sliced run
  const MAX_STRUT_STRAY_PIXELS = 600;  // a strut that spoils more than this is never worth it

  /** Pixels that a strut newly shades when it goes one voxel further, per view and direction (order of NEIGHBOUR_STEPS). */
  function strayPixelsPerStep(views, config, voxelMm) {
    const pixelsPerMm = config.pictureColumns / (2 * config.halfExtentMm);
    return views.map((view) => NEIGHBOUR_STEPS.map(([dx, dy, dz]) => Math.hypot(dx * view.right[0] + dy * view.right[1], dz) * voxelMm * pixelsPerMm * config.strutDiameterMm * pixelsPerMm));
  }

  /**
   * Cheapest way from the base plate or a held part to every voxel (Dijkstra with whole-number buckets). Going through the
   * object is free; going through empty space costs the stray shadow it throws.
   */
  function createPathFinder(grid, stray, views, config) {
    const size = grid.data.length, stepCosts = strayPixelsPerStep(views, config, grid.voxelMm).map((perStep) => perStep.map((pixels) => Math.round(pixels * COST_PER_PIXEL)));
    const limit = MAX_STRUT_STRAY_PIXELS * COST_PER_PIXEL, distance = new Int32Array(size).fill(limit), previous = new Int32Array(size).fill(-1);
    const costToEnter = (index, direction) => {
      if (grid.data[index]) return 0;
      let cost = 1; for (let v = 0; v < stray.length; v++) if (stray[v][index]) cost += stepCosts[v][direction];
      return cost;
    };
    function* spread(buckets) {
      let visited = 0;
      for (let cost = 0; cost < buckets.length; cost++) {
        const bucket = buckets[cost]; if (!bucket) continue;
        for (let at = 0; at < bucket.length; at++) {
          const index = bucket[at]; if (distance[index] !== cost) continue;
          if (++visited % VISITS_PER_SLICE === 0) yield {};
          forEachNeighbour(grid, index, (next, direction) => {
            const total = cost + costToEnter(next, direction);
            if (total >= distance[next]) return;
            distance[next] = total; previous[next] = index;
            (buckets[total] || (buckets[total] = [])).push(next);
          });
        }
        buckets[cost] = null;
      }
    }
    return {
      /** Every place on the base plate is a start. */
      * startFromPlate() {
        const buckets = [], first = grid.layersBelow * grid.cellsXY * grid.cellsXY;
        for (let index = first; index < first + grid.cellsXY * grid.cellsXY; index++) {
          const [x, y] = centerOfIndex(grid, index); if (Math.hypot(x, y) > config.halfExtentMm) continue;
          const cost = costToEnter(index, UPWARDS); if (cost >= limit) continue;
          distance[index] = cost; (buckets[cost] || (buckets[cost] = [])).push(index);
        }
        yield* spread(buckets);
      },
      /** These voxels are held now, so struts may start from them. */
      * startFrom(voxels) { for (const index of voxels) { distance[index] = 0; previous[index] = -1; } yield* spread([voxels]); },
      pathFrom(index) { const path = [index]; while (previous[path[path.length - 1]] >= 0) path.push(previous[path[path.length - 1]]); return path; },
      costAt: (index) => distance[index] / COST_PER_PIXEL,
      isReachable: (index) => distance[index] < limit,
    };
  }

  /**
   * Decides which floating parts are worth a strut, best first: the part whose new wanted shadow exceeds the stray shadow
   * of its strut by most. Returns { kept (voxels of the object that hang together), struts (voxel paths from a part to
   * its support), shadows (per view: wanted pixels the object shades and every pixel the struts shade),
   * droppedCount }. A generator, because a big grid takes a while.
   */
  function* connectFloatingParts(grid, stray, views, wanted, config) {
    const { pieces, pieceOf } = findPieces(grid), kept = new Uint8Array(grid.data.length), struts = [];
    const shadows = views.map(() => new Uint8Array(wanted[0].length)), counted = new Uint32Array(wanted[0].length);
    let countRound = 0;
    const forEachPieceShadowPixel = (piece, v, visit) => { for (const index of piece.voxels) forEachShadowPixel(views[v], config, centerOfIndex(grid, index), grid.voxelMm, visit); };
    const keep = (piece) => {
      for (const index of piece.voxels) kept[index] = 1;
      for (let v = 0; v < views.length; v++) forEachPieceShadowPixel(piece, v, (pixel) => { if (wanted[v][pixel]) shadows[v][pixel] = 1; });
    };
    const newWantedPixels = (piece) => {
      let gain = 0;
      for (let v = 0; v < views.length; v++) { countRound++; forEachPieceShadowPixel(piece, v, (pixel) => { if (wanted[v][pixel] && !shadows[v][pixel] && counted[pixel] !== countRound) { counted[pixel] = countRound; gain++; } }); }
      return gain;
    };
    const standing = pieces.filter((piece) => piece.standing);
    standing.forEach(keep);
    let floating = pieces.filter((piece) => !piece.standing);
    const finder = floating.length ? createPathFinder(grid, stray, views, config) : null;
    if (finder) { yield* finder.startFromPlate(); yield* finder.startFrom(standing.flatMap((piece) => piece.voxels)); }
    while (floating.length) {
      let best = null;
      for (const piece of floating) {
        const foot = piece.voxels.reduce((cheapest, index) => (finder.costAt(index) < finder.costAt(cheapest) ? index : cheapest));
        if (!finder.isReachable(foot)) continue;
        const profit = newWantedPixels(piece) - finder.costAt(foot);
        if (profit > 0 && (!best || profit > best.profit)) best = { foot, profit };
      }
      if (!best) break;
      const path = finder.pathFrom(best.foot), joined = new Set(path.map((index) => pieces[pieceOf[index]]).filter((piece) => piece && floating.includes(piece)));
      joined.forEach(keep);
      const outside = path.filter((index) => !grid.data[index]);
      for (const index of outside) views.forEach((view, v) => forEachShadowPixel(view, config, centerOfIndex(grid, index), config.strutDiameterMm, (pixel) => { shadows[v][pixel] = 1; }));
      struts.push(path);
      yield* finder.startFrom([...outside, ...[...joined].flatMap((piece) => piece.voxels)]);
      floating = floating.filter((piece) => !joined.has(piece));
    }
    return { kept, struts, shadows, droppedCount: floating.length };
  }

  /* ---------- picture preparation (strategies): how a picture is fitted into its frame before carving ---------- */
  function darkBounds(mask, config) {
    let top = config.pictureRows, bottom = -1, left = config.pictureColumns, right = -1;
    for (let r = 0; r < config.pictureRows; r++) for (let c = 0; c < config.pictureColumns; c++) if (mask[r * config.pictureColumns + c]) { top = Math.min(top, r); bottom = Math.max(bottom, r); left = Math.min(left, c); right = Math.max(right, c); }
    return { top, bottom, left, right };
  }
  function stretchTo(mask, config, stretchRows, stretchColumns) {
    const b = darkBounds(mask, config), out = new Uint8Array(mask.length);
    if (b.bottom < 0) return out;
    for (let r = 0; r < config.pictureRows; r++) for (let c = 0; c < config.pictureColumns; c++) {
      const sr = stretchRows ? Math.min(config.pictureRows - 1, Math.floor(b.top + (r + 0.5) / config.pictureRows * (b.bottom - b.top + 1))) : r;
      const sc = stretchColumns ? Math.min(config.pictureColumns - 1, Math.floor(b.left + (c + 0.5) / config.pictureColumns * (b.right - b.left + 1))) : c;
      out[r * config.pictureColumns + c] = mask[sr * config.pictureColumns + sc];
    }
    return out;
  }
  const PICTURE_FITS = {
    'stretch-rows': { label: 'Fill the height (recommended)', apply: (mask, config) => stretchTo(mask, config, true, false) },
    'stretch-box': { label: 'Fill height and width', apply: (mask, config) => stretchTo(mask, config, true, true) },
    'as-is': { label: 'Keep the picture as drawn', apply: (mask) => mask },
  };

  /** Scales and shifts a picture inside its frame (shares of the frame size). */
  function placePicture(mask, config, scaleX, scaleY, shiftX, shiftY) {
    const { pictureColumns: COLS, pictureRows: ROWS } = config, out = new Uint8Array(mask.length);
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const sc = Math.floor(((c + 0.5) / COLS - 0.5 - shiftX) / scaleX * COLS + COLS / 2), sr = Math.floor(((r + 0.5) / ROWS - 0.5 - shiftY) / scaleY * ROWS + ROWS / 2);
      out[r * COLS + c] = sc >= 0 && sr >= 0 && sc < COLS && sr < ROWS ? mask[sr * COLS + sc] : 0;
    }
    return out;
  }
  const countDark = (mask) => { let sum = 0; for (let i = 0; i < mask.length; i++) sum += mask[i]; return sum; };

  /* ---------- a problem = one raw picture per lamp + a fit + the grid settings; evaluating a genome on it ---------- */
  function makeProblem(rawMasks, fitName, overrides = {}) {
    const config = { ...DEFAULTS, ...overrides };
    config.heightMm += config.lampHeightMm / 2;   // under a raised lamp the object must be taller to fill the same picture (exact when lamp and wall are equally far away)
    const fitted = rawMasks.map((mask) => PICTURE_FITS[fitName].apply(mask, config));
    return { config, genes: genesFor(rawMasks.length), fitted, fittedDarkCounts: fitted.map(countDark) };
  }

  /** The lamps and the placed pictures a genome describes. */
  function placeEverything(vector, problem) {
    const { config, genes } = problem, g = genesByName(vector, genes), lamps = lampsFromGenome(vector, genes, config);
    const placed = problem.fitted.map((mask, index) => {
      const letter = PICTURE_LABELS[index];
      return placePicture(mask, config, g[`picture${letter}ScaleX`], g[`picture${letter}ScaleY`], g[`picture${letter}ShiftX`], g[`picture${letter}ShiftY`]);
    });
    const retained = Math.min(...placed.map((mask, index) => (problem.fittedDarkCounts[index] ? countDark(mask) / problem.fittedDarkCounts[index] : 1)));
    return { lamps, placed, retained, config };
  }

  /** Shadow of everything the carving left, as if floating parts could hover (the best the lamps could do). */
  function shadowOfAll(grid, views, wanted, config) {
    const shadows = views.map(() => new Uint8Array(wanted[0].length));
    for (let index = 0; index < grid.data.length; index++) if (grid.data[index]) { const centre = centerOfIndex(grid, index); for (let v = 0; v < views.length; v++) forEachShadowPixel(views[v], config, centre, grid.voxelMm, (pixel) => { if (wanted[v][pixel]) shadows[v][pixel] = 1; }); }
    return shadows;
  }
  const worstMatch = (shadows, wanted) => Math.min(...shadows.map((shadow, v) => compare(shadow, wanted[v]).match));

  /** Scores a genome quickly on the coarse voxels (the learner's yardstick). buildObject gives the exact numbers. */
  function evaluate(vector, problem) {
    const { lamps, placed, retained, config } = placeEverything(vector, problem);
    if (retained < MIN_PICTURE_RETAINED) return { score: retained - 2, worstHeld: 0, clipped: true, retained };
    const { grid, views, stray } = carve(placed, lamps, config);
    const worstHeld = worstMatch(root.SlicedRun.runToCompletion(connectFloatingParts(grid, stray, views, placed, config)).shadows, placed);
    const worstAll = worstMatch(shadowOfAll(grid, views, placed, config), placed);
    return { score: worstHeld + OBJECTIVE_WEIGHT_ALL_VOXELS * worstAll, worstHeld, worstAll, clipped: false, retained };
  }

  /* ---------- the learner: the shared (1+1) evolution strategy from parameter-search.js, stepped so a page stays responsive ---------- */
  const SEARCH_STRATEGY_ID = 'evolution';
  function createSearch(problem, options = {}) {
    const searchKit = root.ParameterSearch;
    if (!searchKit) throw new Error('parameter-search.js must be loaded before the sculpture lab core');
    const search = searchKit.findParameterSearchStrategy(SEARCH_STRATEGY_ID).createSearch({ genes: problem.genes, start: options.startVector || startVector(problem.genes), tries: Infinity, seed: options.seed });
    let best = null, bestResult = null, tries = 0, first = null;
    const tryNext = () => {
      const { request } = search.next();
      const result = evaluate(request.vector, problem);
      search.report(result.score);
      if (!bestResult) { first = bestResult = result; best = request.vector; return; }
      tries++;
      if (result.score >= bestResult.score) { best = request.vector; bestResult = result; }   // same keep-if-not-worse rule as the strategy
    };
    tryNext();   // the first request scores the start vector
    return {
      first,
      /** Runs `count` more tries and returns the current state. */
      step(count) { for (let n = 0; n < count; n++) tryNext(); return this.state(); },
      state() { return { best: best.slice(), bestResult, tries, sigma: search.sigma }; },
    };
  }

  /* ---------- the printable object: a smooth surface through the edges of the pictures ---------- */
  const OUTSIDE = -0.5;                      // field value (in cells) of dropped parts and of everything beyond the grid
  const MIN_PLATE_RADIUS_MM = 15, NOTCH_RADIUS_MM = 2, NOTCH_SPACING_DEG = 8;

  /** One round of smoothing with the 1-2-1 weights in both directions; takes the pixel steps out of the edges. */
  function smoothOnce(values, columns, rows) {
    const along = (source, step, position, last) => source.map((value, index) => { const at = position(index); return (source[at > 0 ? index - step : index] + 2 * value + source[at < last ? index + step : index]) / 4; });
    return along(along(values, 1, (index) => index % columns, columns - 1), columns, (index) => Math.floor(index / columns), rows - 1);
  }

  /** Signed distance to the picture's edge for every pixel (pixels, plus = dark). The frame counts as light, except below it. */
  function edgeDistance(mask, config) {
    const columns = config.pictureColumns, rows = config.pictureRows, paddedColumns = columns + 2, paddedRows = rows + 2;
    const dark = new Uint8Array(paddedColumns * paddedRows);
    for (let r = 0; r < paddedRows; r++) for (let c = 1; c <= columns; c++) if (r > 0) dark[r * paddedColumns + c] = mask[(Math.min(r, rows) - 1) * columns + c - 1];
    const toDark = root.distanceToNearest(dark, paddedColumns, paddedRows), toLight = root.distanceToNearest(dark.map((value) => 1 - value), paddedColumns, paddedRows);
    let values = toDark.map((distance, index) => (dark[index] ? toLight[index] - 0.5 : 0.5 - distance));
    for (let round = 0; round < config.edgeSmoothingRounds; round++) values = smoothOnce(values, paddedColumns, paddedRows);
    return { columns: paddedColumns, rows: paddedRows, values };
  }

  /** A function (x, y, z) -> how far inside the dark part of picture `index` that point is, in mm at the object. */
  function pictureDepth(vector, problem, view, index) {
    const { config } = problem, g = genesByName(vector, problem.genes), letter = PICTURE_LABELS[index], edge = problem.edges[index];
    const scaleX = g[`picture${letter}ScaleX`], scaleY = g[`picture${letter}ScaleY`], shiftX = g[`picture${letter}ShiftX`], shiftY = g[`picture${letter}ShiftY`];
    const mmPerPixel = 2 * config.halfExtentMm / config.pictureColumns * Math.sqrt(scaleX * scaleY);
    return (x, y, z) => {
      const [column, row] = projectToWall(view, config, x, y, z);
      if (row > config.pictureRows) return Infinity;   // shadow on the table
      const pictureRow = ((row / config.pictureRows - 0.5 - shiftY) / scaleY + 0.5) * config.pictureRows;
      if (pictureRow > config.pictureRows) return (config.pictureRows - pictureRow) * mmPerPixel;   // under a picture that was moved up
      const c = Math.min(edge.columns - 1.001, Math.max(0, ((column / config.pictureColumns - 0.5 - shiftX) / scaleX + 0.5) * config.pictureColumns + 0.5));
      const r = Math.min(edge.rows - 1.001, Math.max(0, pictureRow + 0.5));
      const c0 = Math.floor(c), r0 = Math.floor(r), fc = c - c0, fr = r - r0, at = r0 * edge.columns + c0, v = edge.values;
      return ((v[at] * (1 - fc) + v[at + 1] * fc) * (1 - fr) + (v[at + edge.columns] * (1 - fc) + v[at + edge.columns + 1] * fc) * fr) * mmPerPixel;
    };
  }

  /** Straightens the stepped voxel path of a strut wherever a straight rod throws no more stray shadow. Returns corner points (mm). */
  function straightenStrut(path, grid, stray, views, config) {
    const points = path.map((index) => centerOfIndex(grid, index)), pixelsPerMm = config.pictureColumns / (2 * config.halfExtentMm);
    const strayAlong = (from, to) => {   // stray shadow length (pixels) of the straight rod between two points
      const delta = to.map((value, axis) => value - from[axis]), steps = Math.max(1, Math.ceil(Math.hypot(...delta) / grid.voxelMm));
      const perStep = views.map((view) => Math.hypot(delta[0] * view.right[0] + delta[1] * view.right[1], delta[2]) * pixelsPerMm / steps);
      let total = 0;
      for (let n = 0; n < steps; n++) {
        const [ix, iy, iz] = from.map((value, axis) => Math.floor((value + delta[axis] * (n + 0.5) / steps + (axis < 2 ? grid.half : grid.layersBelow * grid.voxelMm)) / grid.voxelMm));
        const index = voxelIndex(grid, ix, iy, iz); if (grid.data[index]) continue;
        for (let v = 0; v < views.length; v++) if (stray[v][index]) total += perStep[v];
      }
      return total;
    };
    const strayUpTo = [0]; for (let n = 1; n < points.length; n++) strayUpTo.push(strayUpTo[n - 1] + strayAlong(points[n - 1], points[n]));
    const corners = [points[0]];
    const straighten = (first, last) => {
      if (last - first <= 1 || strayAlong(points[first], points[last]) <= strayUpTo[last] - strayUpTo[first]) { corners.push(points[last]); return; }
      const middle = (first + last) >> 1; straighten(first, middle); straighten(middle, last);
    };
    straighten(0, points.length - 1);
    return corners;
  }

  /** Adds a round rod between two points to the field. */
  function addRod(field, grid, from, to, radiusMm) {
    const delta = to.map((value, axis) => value - from[axis]), lengthSquared = delta.reduce((sum, value) => sum + value * value, 0) || 1;
    const offsets = [grid.half, grid.half, grid.layersBelow * grid.voxelMm], limits = [grid.cellsXY, grid.cellsXY, grid.cellsZ], reach = radiusMm + grid.voxelMm;
    const [low, high] = [Math.min, Math.max].map((pick, side) => [0, 1, 2].map((axis) => Math.min(limits[axis] - 1, Math.max(0, Math.round((pick(from[axis], to[axis]) + (side ? reach : -reach) + offsets[axis]) / grid.voxelMm - 0.5)))));
    for (let iz = low[2]; iz <= high[2]; iz++) for (let iy = low[1]; iy <= high[1]; iy++) for (let ix = low[0]; ix <= high[0]; ix++) {
      const p = voxelCenter(grid, ix, iy, iz), index = voxelIndex(grid, ix, iy, iz);
      const t = Math.min(1, Math.max(0, p.reduce((sum, value, axis) => sum + (value - from[axis]) * delta[axis], 0) / lengthSquared));
      field[index] = Math.max(field[index], radiusMm - Math.hypot(...p.map((value, axis) => value - from[axis] - t * delta[axis])));
    }
  }

  /** Adds the round base plate (top at height 0) under everything that stands. Notches in its rim point to the lamps: one for lamp A, two for lamp B, and so on. */
  function addPlate(field, grid, lamps, config) {
    const layer = grid.cellsXY * grid.cellsXY, base = grid.layersBelow * layer;
    let radius = MIN_PLATE_RADIUS_MM;
    for (let index = base; index < base + layer; index++) if (field[index] > 0) { const [x, y] = centerOfIndex(grid, index); radius = Math.max(radius, Math.hypot(x, y) + config.plateMarginMm); }
    const notches = lamps.flatMap((lamp, number) => Array.from({ length: number + 1 }, (_, n) => {
      const angle = Math.atan2(lamp.y, lamp.x) + (n - number / 2) * NOTCH_SPACING_DEG * Math.PI / 180, toGridEdge = grid.half / Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle)));
      const rim = Math.min(radius, toGridEdge); return [rim * Math.cos(angle), rim * Math.sin(angle)];
    }));
    for (let index = 0; index < base; index++) {
      const [x, y, z] = centerOfIndex(grid, index);
      field[index] = Math.min(radius - Math.hypot(x, y), -z, z + grid.layersBelow * grid.voxelMm, ...notches.map(([nx, ny]) => Math.hypot(x - nx, y - ny) - NOTCH_RADIUS_MM));
    }
  }

  /** Last check on the finished field: only what hangs together with the plate stays, and closed hollows inside are filled. */
  function keepOneSolidBody(field, grid) {
    const mark = (isFilled) => { for (let index = 0; index < field.length; index++) grid.data[index] = isFilled(field[index]) ? 1 : 0; return findPieces(grid); };
    const solid = mark((value) => value > 0), middle = Math.floor(grid.cellsXY / 2) * (grid.cellsXY + 1), body = solid.pieceOf[middle];
    for (let index = 0; index < field.length; index++) if (field[index] > 0 && solid.pieceOf[index] !== body) field[index] = OUTSIDE * grid.voxelMm;
    const air = mark((value) => value <= 0), touchesOutside = (piece) => piece.voxels.some((index) => { let neighbours = 0; forEachNeighbour(grid, index, () => neighbours++); return neighbours < NEIGHBOUR_STEPS.length; });
    for (const piece of air.pieces) if (!touchesOutside(piece)) for (const index of piece.voxels) field[index] = -OUTSIDE * grid.voxelMm;
  }

  /** Six tetrahedra around the main diagonal of a cube; corner number = x + 2 y + 4 z. Neighbouring cubes split their shared face alike, so the surface has no gaps. */
  const CUBE_TETRAHEDRA = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]];
  const MIN_EDGE_SHARE = 0.02;   // keeps surface points a little away from the grid points, so no triangle collapses

  /** The surface where the field crosses zero (marching tetrahedra), as flat triangles facing outwards. Yields between layers. */
  function* fieldSurface(field, grid) {
    const { cellsXY, cellsZ, voxelMm } = grid, out = [], outside = OUTSIDE * voxelMm;
    const valueAt = (ix, iy, iz) => (ix < 0 || iy < 0 || iz < 0 || ix >= cellsXY || iy >= cellsXY || iz >= cellsZ ? outside : field[voxelIndex(grid, ix, iy, iz)]);
    const values = new Float64Array(8), points = Array.from({ length: 8 }, () => [0, 0, 0]);
    const crossing = (inside, empty) => {
      const share = Math.min(1 - MIN_EDGE_SHARE, Math.max(MIN_EDGE_SHARE, values[inside] / (values[inside] - values[empty]))), a = points[inside], b = points[empty];
      return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share];
    };
    const addTriangle = (a, b, c, inside) => {   // wound so that it faces away from an inside corner
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const towards = (uy * vz - uz * vy) * (inside[0] - a[0]) + (uz * vx - ux * vz) * (inside[1] - a[1]) + (ux * vy - uy * vx) * (inside[2] - a[2]);
      if (towards > 0) out.push(...a, ...c, ...b); else out.push(...a, ...b, ...c);
    };
    for (let iz = -1; iz < cellsZ; iz++) {
      for (let iy = -1; iy < cellsXY; iy++) for (let ix = -1; ix < cellsXY; ix++) {
        let filledCorners = 0;
        for (let corner = 0; corner < 8; corner++) if ((values[corner] = valueAt(ix + (corner & 1), iy + (corner >> 1 & 1), iz + (corner >> 2))) > 0) filledCorners++;
        if (filledCorners === 0 || filledCorners === 8) continue;
        for (let corner = 0; corner < 8; corner++) points[corner] = voxelCenter(grid, ix + (corner & 1), iy + (corner >> 1 & 1), iz + (corner >> 2));
        for (const tetrahedron of CUBE_TETRAHEDRA) {
          const filled = tetrahedron.filter((corner) => values[corner] > 0), empty = tetrahedron.filter((corner) => values[corner] <= 0);
          if (filled.length === 1) addTriangle(...empty.map((corner) => crossing(filled[0], corner)), points[filled[0]]);
          else if (filled.length === 3) addTriangle(...filled.map((corner) => crossing(corner, empty[0])), points[filled[0]]);
          else if (filled.length === 2) {
            const [a, b, c, d] = [crossing(filled[0], empty[0]), crossing(filled[0], empty[1]), crossing(filled[1], empty[1]), crossing(filled[1], empty[0])];
            addTriangle(a, b, c, points[filled[0]]); addTriangle(a, c, d, points[filled[0]]);
          }
        }
      }
      yield {};
    }
    return Float32Array.from(out);
  }

  /** Exact shadow of a triangle list on one wall: every triangle is projected from the lamp and filled (a pixel counts when its centre is covered). */
  function* meshShadow(triangles, view, config) {
    const { pictureColumns: columns, pictureRows: rows } = config, shadow = new Uint8Array(columns * rows), tolerance = 1e-9;
    for (let t = 0; t < triangles.length; t += 9) {
      if (t % 90000 === 0) yield {};
      const [ax, ay] = projectToWall(view, config, triangles[t], triangles[t + 1], triangles[t + 2]);
      const [bx, by] = projectToWall(view, config, triangles[t + 3], triangles[t + 4], triangles[t + 5]);
      const [cx, cy] = projectToWall(view, config, triangles[t + 6], triangles[t + 7], triangles[t + 8]);
      const side = Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
      const firstColumn = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), lastColumn = Math.min(columns - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
      const firstRow = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), lastRow = Math.min(rows - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
      for (let r = firstRow; side && r <= lastRow; r++) for (let c = firstColumn; c <= lastColumn; c++) {
        const x = c + 0.5, y = r + 0.5;
        if (side * ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) >= -tolerance && side * ((cx - bx) * (y - by) - (cy - by) * (x - bx)) >= -tolerance && side * ((ax - cx) * (y - cy) - (ay - cy) * (x - cx)) >= -tolerance) shadow[r * columns + c] = 1;
      }
    }
    return shadow;
  }

  /**
   * The printable object of a genome and the exact shadows of its triangles. A generator (run it with SlicedRun), because
   * it takes a few hundred milliseconds. Returns { clipped } or { triangles, walls: [{ match, missing, extra, shadow }],
   * worst, strutCount, droppedCount, size, lamps, views, placed, config }.
   */
  function* buildObject(vector, problem) {
    const { lamps, placed, retained, config } = placeEverything(vector, problem);
    if (retained < MIN_PICTURE_RETAINED) return { clipped: true, retained };
    const views = lamps.map((lamp) => makeView(lamp, config));
    if (!problem.edges) problem.edges = problem.fitted.map((mask) => edgeDistance(mask, config));
    const depths = views.map((view, index) => pictureDepth(vector, problem, view, index));
    const grid = makeGrid(config, config.meshCellMm, Math.round(config.plateMm / config.meshCellMm)), layer = grid.cellsXY * grid.cellsXY;
    const field = new Float32Array(grid.data.length).fill(OUTSIDE * grid.voxelMm), stray = views.map(() => new Uint8Array(field.length));
    for (let index = grid.layersBelow * layer; index < field.length; index++) {
      const [x, y, z] = centerOfIndex(grid, index);
      let depth = Infinity;
      for (let v = 0; v < views.length; v++) { const own = depths[v](x, y, z); if (own <= 0) stray[v][index] = 1; depth = Math.min(depth, own); }
      if (depth === Infinity) depth = OUTSIDE * grid.voxelMm;   // no lamp needs anything here
      field[index] = depth; grid.data[index] = depth > 0 ? 1 : 0;
      if (index % layer === 0) yield {};
    }
    const { kept, struts, droppedCount } = yield* connectFloatingParts(grid, stray, views, placed, config);
    yield {};
    for (let index = 0; index < field.length; index++) if (field[index] > 0 && !kept[index]) field[index] = OUTSIDE * grid.voxelMm;
    for (const path of struts) {
      const corners = straightenStrut(path, grid, stray, views, config);
      for (let n = 1; n < corners.length; n++) addRod(field, grid, corners[n - 1], corners[n], config.strutDiameterMm / 2);
    }
    addPlate(field, grid, lamps, config);
    keepOneSolidBody(field, grid);
    yield {};
    const triangles = yield* fieldSurface(field, grid), walls = [];
    for (let v = 0; v < views.length; v++) { const shadow = yield* meshShadow(triangles, views[v], config); walls.push({ ...compare(shadow, placed[v]), shadow }); }
    return { clipped: false, triangles, walls, worst: Math.min(...walls.map((wall) => wall.match)), strutCount: struts.length, droppedCount, size: boxSize(triangles), lamps, views, placed, config };
  }

  /** Width, depth and height (mm) of a triangle list. */
  function boxSize(triangles) {
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < triangles.length; i++) { low[i % 3] = Math.min(low[i % 3], triangles[i]); high[i % 3] = Math.max(high[i % 3], triangles[i]); }
    return high.map((value, axis) => value - low[axis]);
  }

  /** Binary STL bytes for a flat triangle list. */
  function binaryStl(positions) {
    const triangleCount = positions.length / 9, buffer = new ArrayBuffer(84 + triangleCount * 50), view = new DataView(buffer);
    view.setUint32(80, triangleCount, true);
    for (let t = 0; t < triangleCount; t++) {
      const o = t * 9, a = [positions[o], positions[o + 1], positions[o + 2]], b = [positions[o + 3], positions[o + 4], positions[o + 5]], c = [positions[o + 6], positions[o + 7], positions[o + 8]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], length = Math.hypot(...n) || 1;
      let at = 84 + t * 50;
      for (const value of [n[0] / length, n[1] / length, n[2] / length, ...a, ...b, ...c]) { view.setFloat32(at, value, true); at += 4; }
    }
    return new Uint8Array(buffer);
  }

  /** Plain-words description of where to put the lamps and walls, for the downloaded zip. */
  function describeRig(object) {
    const { lamps, walls, config } = object, notches = ['one notch', 'two notches', 'three notches'];
    const level = config.lampHeightMm > 0 ? `${config.lampHeightMm} mm above the top of the base plate` : 'level with the top of the base plate';
    return [
      `Sculpture lab: ${lamps.length} lamps, one object (simulation only, not yet printed)`, '',
      'The object is one piece with a round base plate. Its centre is the centre of the plate. Print it standing on the plate, with supports.',
      `Each lamp is one small bare LED, ${level}. The notches in the rim of the plate point to the lamps.`, '',
      ...lamps.map((lamp, index) => `Lamp ${lamp.picture} (${notches[index]}): ${Math.round(lamp.lightDistanceMm)} mm from the centre at angle ${Math.round(lamp.azimuthDeg)}°. Its wall stands ${Math.round(lamp.wallDistanceMm)} mm from the centre on the opposite side, square to the light.`), '',
      `Simulated match of the printed surface: ${walls.map((wall, index) => `${lamps[index].picture} ${Math.round(wall.match * 100)} %`).join(', ')}.`,
      `Thin struts that hold loose parts: ${object.strutCount}. They throw thin stray lines. Loose parts left out: ${object.droppedCount}.`,
    ].join('\n');
  }

  const api = { DEFAULTS, PICTURE_LABELS, PICTURE_FITS, genesFor, startVector, lampsFromGenome, makeView, carve, compare, findPieces, connectFloatingParts, placePicture, makeProblem, evaluate, createSearch, buildObject, meshShadow, binaryStl, describeRig, voxelIndex, voxelCenter, projectToWall };
  root.SculptureLab = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
