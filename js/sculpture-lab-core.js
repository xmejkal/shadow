/* Sculpture lab core: several lamps, one object, each lamp throws its own picture on its own wall.
 *
 * Method (voxel carving, after Mitra and Pauly 2009): a voxel may exist only if EVERY lamp sees it land on a dark
 * pixel of that lamp's picture. Carving away all other voxels leaves the biggest object that never throws an unwanted
 * shadow. A learner then searches for the lamp positions and picture placements (the "genome", a plain list of
 * numbers) under which the carved object shadows the wanted pictures best AND can be printed (no floating pieces).
 *
 * Geometry: lamp i has azimuth phi_i. It sits at -D_i * (cos phi_i, sin phi_i) on the table (height 0); its wall is the
 * vertical plane at +W_i * (cos phi_i, sin phi_i). The sculpture stands on the table around the origin.
 *
 * Lamp list shape (shared with the hidden-shape work): { x, y, heightMm, azimuthDeg, lightDistanceMm, wallDistanceMm, picture }.
 * Everything is a plain function over typed arrays: no DOM, runs in node and in the page. Numbers are simulation only. */
(function (root) {
  'use strict';
  if (!root.ParameterSearch && typeof require !== 'undefined') root.ParameterSearch = require('./parameter-search.js');   // node only; the page loads it by script tag

  const DEFAULTS = Object.freeze({
    pictureColumns: 160, pictureRows: 120,
    voxelMm: 2, halfExtentMm: 60, heightMm: 90,
    rayStepMm: 1,
  });
  const MIN_PICTURE_RETAINED = 0.985;        // share of a picture's dark pixels that must stay inside its frame
  const FIRST_LAMP_AZIMUTH_DEG = 0;
  const OBJECTIVE_WEIGHT_ALL_VOXELS = 0.3, OBJECTIVE_WEIGHT_SUPPORTED_SHARE = 0.1;

  /* ---------- genome: a flat vector of named numbers, each with a range ---------- */
  const PICTURE_LABELS = ['A', 'B'];
  const GENES = [
    { name: 'lampBAzimuthDeg', label: 'Angle between the two lamps', unit: '°', min: 50, max: 130, start: 90, step: 1 },
    { name: 'lampALightDistanceMm', label: 'Lamp A distance from the object', unit: ' mm', min: 250, max: 900, start: 500, step: 5 },
    { name: 'lampAWallDistanceMm', label: 'Wall A distance from the object', unit: ' mm', min: 250, max: 900, start: 500, step: 5 },
    { name: 'lampBLightDistanceMm', label: 'Lamp B distance from the object', unit: ' mm', min: 250, max: 900, start: 500, step: 5 },
    { name: 'lampBWallDistanceMm', label: 'Wall B distance from the object', unit: ' mm', min: 250, max: 900, start: 500, step: 5 },
    ...PICTURE_LABELS.flatMap((letter) => [
      { name: `picture${letter}ScaleX`, label: `Picture ${letter} width`, unit: '×', min: 0.5, max: 1.0, start: 1, step: 0.01 },
      { name: `picture${letter}ScaleY`, label: `Picture ${letter} height`, unit: '×', min: 0.5, max: 1.0, start: 1, step: 0.01 },
      { name: `picture${letter}ShiftX`, label: `Picture ${letter} sideways`, unit: '', min: -0.25, max: 0.25, start: 0, step: 0.01 },
      { name: `picture${letter}ShiftY`, label: `Picture ${letter} up or down`, unit: '', min: -0.25, max: 0.25, start: 0, step: 0.01 },
    ]),
  ];
  const startVector = () => GENES.map((gene) => gene.start);
  const clampGene = (value, gene) => Math.min(gene.max, Math.max(gene.min, value));
  const genesByName = (vector) => Object.fromEntries(GENES.map((gene, index) => [gene.name, vector[index]]));

  /** The lamps (shared shape) that a genome describes. */
  function lampsFromGenome(vector) {
    const g = genesByName(vector);
    const make = (azimuthDeg, lightDistanceMm, wallDistanceMm, picture) => {
      const phi = azimuthDeg * Math.PI / 180;
      return { x: -lightDistanceMm * Math.cos(phi), y: -lightDistanceMm * Math.sin(phi), heightMm: 0, azimuthDeg, lightDistanceMm, wallDistanceMm, picture };
    };
    return [
      make(FIRST_LAMP_AZIMUTH_DEG, g.lampALightDistanceMm, g.lampAWallDistanceMm, 'A'),
      make(g.lampBAzimuthDeg, g.lampBLightDistanceMm, g.lampBWallDistanceMm, 'B'),
    ];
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
  function makeGrid(config) {
    const cellsXY = Math.round(2 * config.halfExtentMm / config.voxelMm), cellsZ = Math.round(config.heightMm / config.voxelMm);
    return { cellsXY, cellsZ, voxelMm: config.voxelMm, half: config.halfExtentMm, data: new Uint8Array(cellsXY * cellsXY * cellsZ) };
  }
  const voxelIndex = (grid, ix, iy, iz) => (iz * grid.cellsXY + iy) * grid.cellsXY + ix;
  const voxelCenter = (grid, ix, iy, iz) => [-grid.half + (ix + 0.5) * grid.voxelMm, -grid.half + (iy + 0.5) * grid.voxelMm, (iz + 0.5) * grid.voxelMm];

  /** Where a world point lands on a view's wall picture: [column, row] as floats. */
  function projectToWall(view, config, x, y, z) {
    const along = x * view.axis[0] + y * view.axis[1];
    const sideways = x * view.right[0] + y * view.right[1];
    const magnification = (view.lightDistanceMm + view.wallDistanceMm) / (view.lightDistanceMm + along);
    return [sideways * magnification / view.pixelMm + config.pictureColumns / 2, config.pictureRows - z * magnification / view.pixelMm];
  }
  function maskAt(mask, config, column, row) {
    const c = Math.floor(column), r = Math.floor(row);
    if (c < 0 || r < 0 || c >= config.pictureColumns || r >= config.pictureRows) return 0;
    return mask[r * config.pictureColumns + c];
  }

  /** Carve: keep a voxel only if every view sees it on a dark pixel. masks[i] is the picture of view i (1 = shadow). */
  function carve(masks, lamps, config) {
    const views = lamps.map((lamp) => makeView(lamp, config));
    const grid = makeGrid(config);
    for (let iz = 0; iz < grid.cellsZ; iz++) for (let iy = 0; iy < grid.cellsXY; iy++) for (let ix = 0; ix < grid.cellsXY; ix++) {
      const [x, y, z] = voxelCenter(grid, ix, iy, iz);
      let allowed = 1;
      for (let v = 0; v < views.length && allowed; v++) {
        const [column, row] = projectToWall(views[v], config, x, y, z);
        if (!maskAt(masks[v], config, column, row)) allowed = 0;
      }
      grid.data[voxelIndex(grid, ix, iy, iz)] = allowed;
    }
    return { grid, views };
  }

  /** Shadow of the voxels on one view's wall (marching a ray from the lamp through every wall pixel). */
  function simulateWall(grid, view, config, voxels = grid.data) {
    const shadow = new Uint8Array(config.pictureColumns * config.pictureRows);
    const D = view.lightDistanceMm, W = view.wallDistanceMm, step = config.rayStepMm;
    for (let row = 0; row < config.pictureRows; row++) {
      const wallZ = (config.pictureRows - row - 0.5) * view.pixelMm;
      for (let column = 0; column < config.pictureColumns; column++) {
        const wallU = (column + 0.5 - config.pictureColumns / 2) * view.pixelMm;
        let hit = 0;
        for (let along = -grid.half; along < grid.half && !hit; along += step) {
          const t = (along + D) / (W + D);
          const u = wallU * t, z = wallZ * t;
          const x = along * view.axis[0] + u * view.right[0], y = along * view.axis[1] + u * view.right[1];
          const ix = Math.floor((x + grid.half) / grid.voxelMm), iy = Math.floor((y + grid.half) / grid.voxelMm), iz = Math.floor(z / grid.voxelMm);
          if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.cellsXY || iy >= grid.cellsXY || iz >= grid.cellsZ) continue;
          if (voxels[voxelIndex(grid, ix, iy, iz)]) hit = 1;
        }
        shadow[row * config.pictureColumns + column] = hit;
      }
    }
    return shadow;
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

  const NEIGHBOUR_STEPS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

  /** Which voxels are held up (reachable from the table layer through face-touching voxels), and how many pieces there are. */
  function analyseConnectivity(grid) {
    const { cellsXY, cellsZ, data } = grid;
    const supported = new Uint8Array(data.length), seen = new Uint8Array(data.length), stack = new Int32Array(data.length);
    const flood = (startIndexes, mark) => {
      let top = 0, size = 0;
      for (const index of startIndexes) if (data[index] && !mark[index]) { mark[index] = 1; stack[top++] = index; }
      while (top > 0) {
        const index = stack[--top]; size++;
        const ix = index % cellsXY, iy = Math.floor(index / cellsXY) % cellsXY, iz = Math.floor(index / (cellsXY * cellsXY));
        for (const [dx, dy, dz] of NEIGHBOUR_STEPS) {
          const nx = ix + dx, ny = iy + dy, nz = iz + dz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= cellsXY || ny >= cellsXY || nz >= cellsZ) continue;
          const next = voxelIndex(grid, nx, ny, nz);
          if (data[next] && !mark[next]) { mark[next] = 1; stack[top++] = next; }
        }
      }
      return size;
    };
    const tableLayer = []; for (let i = 0; i < cellsXY * cellsXY; i++) tableLayer.push(i);
    flood(tableLayer, supported);
    let voxelCount = 0, supportedCount = 0;
    for (let i = 0; i < data.length; i++) { voxelCount += data[i]; supportedCount += supported[i]; }
    let pieces = 0, largest = 0;
    for (let i = 0; i < data.length; i++) if (data[i] && !seen[i]) { pieces++; largest = Math.max(largest, flood([i], seen)); }
    return { voxelCount, supportedCount, supported, supportedShare: voxelCount ? supportedCount / voxelCount : 0, pieceCount: pieces, largestPieceShare: voxelCount ? largest / voxelCount : 0 };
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

  /* ---------- a problem = two raw pictures + a fit + the grid settings; evaluating a genome on it ---------- */
  function makeProblem(rawMasks, fitName, overrides = {}) {
    const config = { ...DEFAULTS, ...overrides };
    const fitted = rawMasks.map((mask) => PICTURE_FITS[fitName].apply(mask, config));
    return { config, fitted, fittedDarkCounts: fitted.map(countDark) };
  }

  /** The lamps and the placed pictures a genome describes. */
  function placeEverything(vector, problem) {
    const { config } = problem, g = genesByName(vector), lamps = lampsFromGenome(vector);
    const placed = problem.fitted.map((mask, index) => {
      const letter = PICTURE_LABELS[index];
      return placePicture(mask, config, g[`picture${letter}ScaleX`], g[`picture${letter}ScaleY`], g[`picture${letter}ShiftX`], g[`picture${letter}ShiftY`]);
    });
    const retained = Math.min(...placed.map((mask, index) => (problem.fittedDarkCounts[index] ? countDark(mask) / problem.fittedDarkCounts[index] : 1)));
    return { lamps, placed, retained, config };
  }

  /** Scores a genome. `wantDetail` also returns the object, its shadows and the placed pictures (for drawing and export). */
  function evaluate(vector, problem, wantDetail = false) {
    const base = placeEverything(vector, problem);
    if (base.retained < MIN_PICTURE_RETAINED) {
      return { score: base.retained - 2, worstHeld: 0, worstAll: 0, supportedShare: 0, pieceCount: 0, clipped: true, retained: base.retained };
    }
    const { grid, views } = carve(base.placed, base.lamps, base.config);
    const connectivity = analyseConnectivity(grid);
    const held = grid.data.map((value, index) => (connectivity.supported[index] ? value : 0));
    const walls = views.map((view, index) => {
      const heldShadow = simulateWall(grid, view, base.config, held), allShadow = simulateWall(grid, view, base.config);
      return { held: compare(heldShadow, base.placed[index]), all: compare(allShadow, base.placed[index]), heldShadow, allShadow };
    });
    const worstHeld = Math.min(...walls.map((wall) => wall.held.match)), worstAll = Math.min(...walls.map((wall) => wall.all.match));
    const result = {
      score: worstHeld + OBJECTIVE_WEIGHT_ALL_VOXELS * worstAll + OBJECTIVE_WEIGHT_SUPPORTED_SHARE * connectivity.supportedShare,
      worstHeld, worstAll, supportedShare: connectivity.supportedShare, pieceCount: connectivity.pieceCount, clipped: false, retained: base.retained,
      voxelCount: connectivity.voxelCount, supportedCount: connectivity.supportedCount,
    };
    if (wantDetail) Object.assign(result, { grid, held, connectivity, walls, lamps: base.lamps, placed: base.placed, config: base.config, views });
    return result;
  }

  /* ---------- the learner: the shared (1+1) evolution strategy from parameter-search.js, stepped so a page stays responsive ---------- */
  const SEARCH_STRATEGY_ID = 'evolution';
  function createSearch(problem, options = {}) {
    const searchKit = root.ParameterSearch;
    if (!searchKit) throw new Error('parameter-search.js must be loaded before the sculpture lab core');
    const search = searchKit.findParameterSearchStrategy(SEARCH_STRATEGY_ID).createSearch({ genes: GENES, start: options.startVector || startVector(), tries: Infinity, seed: options.seed });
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

  /* ---------- mesh: the printable voxels as an outer surface ---------- */
  /** Outer faces of the voxels flagged in `keep`, as flat triangles (x, y, z in mm, z up). Returns a Float32Array. */
  function voxelSurface(grid, keep) {
    const { cellsXY, cellsZ, voxelMm, half } = grid;
    const isFilled = (ix, iy, iz) => ix >= 0 && iy >= 0 && iz >= 0 && ix < cellsXY && iy < cellsXY && iz < cellsZ && keep[voxelIndex(grid, ix, iy, iz)];
    const out = [];
    const corner = (origin, axisU, axisV, axisN, u, v, n) => { const p = [0, 0, 0]; p[axisU] = origin[axisU] + u * voxelMm; p[axisV] = origin[axisV] + v * voxelMm; p[axisN] = origin[axisN] + n * voxelMm; return p; };
    for (let iz = 0; iz < cellsZ; iz++) for (let iy = 0; iy < cellsXY; iy++) for (let ix = 0; ix < cellsXY; ix++) {
      if (!isFilled(ix, iy, iz)) continue;
      const origin = [-half + ix * voxelMm, -half + iy * voxelMm, iz * voxelMm];
      for (let axisN = 0; axisN < 3; axisN++) for (const sign of [1, -1]) {
        const step = [0, 0, 0]; step[axisN] = sign;
        if (isFilled(ix + step[0], iy + step[1], iz + step[2])) continue;
        const axisU = (axisN + 1) % 3, axisV = (axisN + 2) % 3, n = sign > 0 ? 1 : 0;   // u x v = +n, so p0..p3 runs counter-clockwise seen from +n
        const p = [corner(origin, axisU, axisV, axisN, 0, 0, n), corner(origin, axisU, axisV, axisN, 1, 0, n), corner(origin, axisU, axisV, axisN, 1, 1, n), corner(origin, axisU, axisV, axisN, 0, 1, n)];
        const order = sign > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
        for (const index of order) out.push(p[index][0], p[index][1], p[index][2]);
      }
    }
    return Float32Array.from(out);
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
  function describeRig(lamps, result) {
    const lines = ['Sculpture lab: two lamps, one object (simulation only, not yet printed)', '',
      'Put the object in the middle of the table (its centre is the origin, its base touches the table).',
      'Each lamp is a small LED at table height. Seen from above, lamp A sits straight "behind" the object along the angle 0 line.', ''];
    lamps.forEach((lamp) => lines.push(`Lamp ${lamp.picture}: ${Math.round(lamp.lightDistanceMm)} mm from the object centre at angle ${Math.round(lamp.azimuthDeg)}°, wall ${Math.round(lamp.wallDistanceMm)} mm on the other side (picture ${lamp.picture}).`));
    lines.push('', `Simulated match, printable parts only: ${Math.round(result.worstHeld * 100)} % (worst of the two pictures).`, `Pieces: ${result.pieceCount}. Share of voxels that touch the table: ${Math.round(result.supportedShare * 100)} %.`, 'Parts that would float are left out of the STL.');
    return lines.join('\n');
  }

  const api = { DEFAULTS, GENES, PICTURE_FITS, startVector, clampGene, lampsFromGenome, makeView, carve, simulateWall, compare, analyseConnectivity, placePicture, makeProblem, evaluate, createSearch, voxelSurface, binaryStl, describeRig, voxelIndex, voxelCenter, projectToWall };
  root.SculptureLab = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
