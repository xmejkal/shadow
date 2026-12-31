/* Scores a photo of the real shadow with the same match score as the simulation (compareShadowWithPicture in app.js).
 *
 * The photo is not straight, not evenly lit, and the board is not flat, so three things are undone first:
 *   1. Camera angle: the four corners of the board, marked in the photo, give the perspective of the floor.
 *   2. Height: a ridge is closer to the camera than the floor, so it shows up shifted. The distance from phone to board
 *      gives the camera position, and every point is looked up where a point at ITS height appears in the photo.
 *   3. Lamp brightness: far parts get less light. The brightness an open floor would have there is divided out.
 * What is left is "how much lamp light arrives here", 0 to 1, in the same shape as a simulation result. The wanted picture is
 * never used on the way, so a bad shadow cannot be read as a good one.
 *
 * Board coordinates are those of the engines: mm, lamp foot at 0, 0, x right, y up in the picture, z up from the floor.
 * One global, `PhotoScore`. No DOM in here; the page part is photo-score-ui.js. */
(function (root) {
  'use strict';

  const ROWS_PER_STEP = 4;
  const SUB_SAMPLES = 2;                  // photo samples per score pixel and direction
  const FOCAL_SEARCH_STEPS = 60;
  const BRIGHTNESS_FIT_ROUNDS = 8;
  const FIT_SAMPLE_STRIDE = 7;            // the smooth brightness needs only every 7th pixel
  const LIT_PERCENTILE = 0.9;
  const LOW_CONTRAST_DARK_LEVEL = 0.6;    // shadows brighter than this share of the lit floor are too weak to judge
  const STEEP_CAMERA_DEG = 20;            // beyond this, ridges start to hide parts of the shadow behind them
  const SMOOTH_TERMS = 6;
  const EDGE_SAMPLES = 60;                // places along each side where the board's edge is looked for
  const EDGE_REACH_SHARE = 0.03;          // how far from the marked side, as a share of its length
  const EDGE_STEP_PX = 0.5;
  const EDGE_MIN_STEP = 0.25;             // relative brightness step that counts as an edge
  const EDGE_MIN_POINTS = 12;
  const EDGE_FIT_ROUNDS = 4;
  const EDGE_MIN_TOLERANCE_PX = 0.7;
  const GUESS_LONG_SIDE_CELLS = 400;      // the first guess of the corners works on a small copy of the photo
  const GUESS_SURROUNDINGS_CELLS = 40;
  const GUESS_BRIGHT_SHARE = 0.35;        // at least this bright compared with the brightest spot nearby
  const GUESS_MIN_BRIGHTNESS = 0.03;      // and compared with the brightest spot of the photo
  const GUESS_MIN_AREA_SHARE = 0.01;
  const SIGHT_LINE_STEP_MM = 0.8;         // how finely the line to the camera is checked for ridges
  const SIGHT_LINE_TOLERANCE_MM = 0.3;

  /** Solves a small linear system by Gaussian elimination; `rows` are [coefficients..., right side]. */
  function solveLinear(rows) {
    const size = rows.length;
    for (let column = 0; column < size; column++) {
      let pivot = column;
      for (let row = column + 1; row < size; row++) if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
      [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
      if (Math.abs(rows[column][column]) < 1e-12) throw new Error('The four corners do not form a proper rectangle. Drag them onto the corners of the board.');
      for (let row = 0; row < size; row++) {
        if (row === column) continue;
        const factor = rows[row][column] / rows[column][column];
        for (let index = column; index <= size; index++) rows[row][index] -= factor * rows[column][index];
      }
    }
    return rows.map((row, index) => row[size] / row[index]);
  }

  /** 3 x 3 matrix (row by row) that takes board points [x, y] to photo points [column, row]. */
  function homography(boardPoints, photoPoints) {
    const rows = [];
    boardPoints.forEach(([x, y], index) => {
      const [u, v] = photoPoints[index];
      rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    });
    return [...solveLinear(rows), 1];
  }

  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const scaled = (vector, factor) => vector.map((value) => value * factor);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  /**
   * Where the camera was. Corners alone leave open whether a near wide lens or a far long lens took the photo, so the
   * measured distance from the phone to the middle of the board settles it. Assumes an uncropped photo (lens axis in its middle).
   * Returns { project(x, y, z) -> [column, row], positionMm, tiltDeg }.
   */
  function findCamera({ boardCornersMm, photoCornersPx, photoWidthPx, photoHeightPx, cameraDistanceMm }) {
    const centred = photoCornersPx.map(([u, v]) => [u - photoWidthPx / 2, v - photoHeightPx / 2]);
    const floor = homography(boardCornersMm, centred);
    const middle = [0, 1].map((axis) => boardCornersMm.reduce((sum, corner) => sum + corner[axis], 0) / boardCornersMm.length);
    const poseFor = (focalPx) => {
      const column = (index) => [floor[index] / focalPx, floor[index + 3] / focalPx, floor[index + 6]];
      const size = 2 / (Math.hypot(...column(0)) + Math.hypot(...column(1)));
      const [right, up, offset] = [0, 1, 2].map((index) => scaled(column(index), size));
      const toMiddle = right.map((value, axis) => value * middle[0] + up[axis] * middle[1] + offset[axis]);
      return { size, right, up, offset, distance: Math.hypot(...toMiddle) };
    };
    let low = Math.log(photoWidthPx * 0.05), high = Math.log(photoWidthPx * 100);
    for (let step = 0; step < FOCAL_SEARCH_STEPS; step++) {
      const middleFocal = (low + high) / 2;
      if (poseFor(Math.exp(middleFocal)).distance < cameraDistanceMm) low = middleFocal; else high = middleFocal;
    }
    const focalPx = Math.exp((low + high) / 2), pose = poseFor(focalPx);
    const outward = cross(pose.right, pose.up), length = Math.hypot(...outward);
    if (outward[2] >= 0 || !(length > 0)) throw new Error('The corners are in mirrored order. Go around the board: back left, back right, front right, front left.');
    const normal = scaled(outward, 1 / length);
    const perMm = [normal[0] * focalPx / pose.size, normal[1] * focalPx / pose.size, normal[2] / pose.size];   // what one mm of height adds
    const positionMm = [pose.right, pose.up, normal].map((axis) => -dot(axis, pose.offset));
    const project = (x, y, z) => {
      const depth = floor[6] * x + floor[7] * y + 1 + perMm[2] * z;
      return [(floor[0] * x + floor[1] * y + floor[2] + perMm[0] * z) / depth + photoWidthPx / 2, (floor[3] * x + floor[4] * y + floor[5] + perMm[1] * z) / depth + photoHeightPx / 2];
    };
    const tiltDeg = Math.atan2(Math.hypot(positionMm[0] - middle[0], positionMm[1] - middle[1]), positionMm[2]) * 180 / Math.PI;
    return { project, positionMm, tiltDeg };
  }

  const smoothTerms = (u, v) => [1, u, v, u * u, u * v, v * v];

  function quantile(values, share) {
    const sorted = Float32Array.from(values).sort();
    return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] : 0;
  }

  /**
   * Turns relative brightness into "share of lamp light", 0 to 1. The lit parts get a smooth brightness surface (lamp beam, lens
   * shading); the shadow level is the middle value of everything darker than halfway. Repeats until both settle.
   */
  function separateLitFromDark(relative, isKnown, width, height) {
    const size = relative.length, gain = new Float32Array(size).fill(1);
    const known = [];
    for (let index = 0; index < size; index += FIT_SAMPLE_STRIDE) if (isKnown[index]) known.push(index);
    const terms = (index) => smoothTerms((index % width) / width * 2 - 1, Math.floor(index / width) / height * 2 - 1);
    const start = quantile(known.map((index) => relative[index]), LIT_PERCENTILE) || 1;
    let coefficients = [Math.log(start), 0, 0, 0, 0, 0], darkLevel = 0;
    const gainAt = (index) => Math.exp(terms(index).reduce((sum, term, position) => sum + term * coefficients[position], 0));
    for (let round = 0; round < BRIGHTNESS_FIT_ROUNDS; round++) {
      const threshold = (1 + darkLevel) / 2;
      const rows = Array.from({ length: SMOOTH_TERMS }, () => new Array(SMOOTH_TERMS + 1).fill(0)), dark = [];
      let litCount = 0;
      for (const index of known) {
        const share = relative[index] / gainAt(index);
        if (share < threshold) { dark.push(share); continue; }
        litCount++;
        const values = terms(index), wanted = Math.log(relative[index]);
        for (let row = 0; row < SMOOTH_TERMS; row++) {
          for (let column = 0; column < SMOOTH_TERMS; column++) rows[row][column] += values[row] * values[column];
          rows[row][SMOOTH_TERMS] += values[row] * wanted;
        }
      }
      if (litCount < SMOOTH_TERMS * 10) throw new Error('No lit floor found inside the corners. Check the corners and that the lamp was on.');
      for (let row = 0; row < SMOOTH_TERMS; row++) rows[row][row] += litCount * 1e-6;   // keeps the fit stable when one side is all shadow
      coefficients = solveLinear(rows);
      darkLevel = dark.length ? quantile(dark, 0.5) : 0;
    }
    const litFraction = new Float32Array(size);
    for (let index = 0; index < size; index++) litFraction[index] = Math.min(1, Math.max(0, (relative[index] / gainAt(index) - darkLevel) / Math.max(1e-6, 1 - darkLevel)));
    return { litFraction, darkLevel };
  }

  /**
   * Reads the shadow out of a photo. A generator for SlicedRun (js/sliced-run.js), because it takes a second or two.
   *   photo: { widthPx, heightPx, light(column, row) -> linear brightness }
   *   photoCornersPx: the picture's corners in the photo: top left, top right, bottom right, bottom left as seen in the picture
   *   cameraDistanceMm: phone lens to the middle of the board
   *   design: a finished design; simulation: its simulation (fills what the camera cannot see, and sets the size of the result)
   *   surfaceHeightAt(x, y): height of the object there in mm (0 = floor), never above tallestMm; lampRadiusMm: size of the lamp holder in the camera's way
   * Returns { width, height, scale, litFraction, straightened, hiddenShare, darkLevel, tiltDeg, warnings }.
   */
  function* readShadowSteps({ photo, photoCornersPx, cameraDistanceMm, design, simulation, surfaceHeightAt, tallestMm, lampRadiusMm }) {
    const { ledPosition, pixelsPerMm, settings } = design, { width, height, scale } = simulation;
    const lampHeight = settings.ledDistanceMm, left = -ledPosition.xPx / pixelsPerMm, top = ledPosition.yPx / pixelsPerMm;
    const right = left + width / scale / pixelsPerMm, bottom = top - height / scale / pixelsPerMm;
    const camera = findCamera({ boardCornersMm: [[left, top], [right, top], [right, bottom], [left, bottom]], photoCornersPx, photoWidthPx: photo.widthPx, photoHeightPx: photo.heightPx, cameraDistanceMm });
    const relative = new Float32Array(width * height), straightened = new Float32Array(width * height), isKnown = new Uint8Array(width * height);
    let hiddenCount = 0, lampHidesPicture = false;
    /** True when the lamp or a ridge stands between this point and the camera. */
    const isHiddenFromCamera = (x, y) => {
      const z = surfaceHeightAt(x, y), rise = camera.positionMm[2] - z, stepX = (camera.positionMm[0] - x) / rise, stepY = (camera.positionMm[1] - y) / rise;   // sideways mm per mm up
      if (Math.hypot(x + stepX * (lampHeight - z), y + stepY * (lampHeight - z)) < lampRadiusMm) {
        if (Math.hypot(x, y) > settings.lampKeepOutRadiusMm + lampRadiusMm) lampHidesPicture = true;
        return true;
      }
      const upPerStep = SIGHT_LINE_STEP_MM / Math.max(1e-6, Math.hypot(stepX, stepY));
      for (let up = upPerStep; z + up < tallestMm; up += upPerStep) if (surfaceHeightAt(x + stepX * up, y + stepY * up) > z + up + SIGHT_LINE_TOLERANCE_MM) return true;
      return false;
    };
    for (let row = 0; row < height; row++) {
      if (row % ROWS_PER_STEP === 0) yield { progress: row / height };
      for (let column = 0; column < width; column++) {
        let light = 0, openFloorLight = 0;
        const index = row * width + column;
        for (let sub = 0; sub < SUB_SAMPLES * SUB_SAMPLES; sub++) {
          const x = left + (column + (sub % SUB_SAMPLES + 0.5) / SUB_SAMPLES) / scale / pixelsPerMm;
          const y = top - (row + (Math.floor(sub / SUB_SAMPLES) + 0.5) / SUB_SAMPLES) / scale / pixelsPerMm;
          const z = surfaceHeightAt(x, y), [photoColumn, photoRow] = camera.project(x, y, z);
          light += photo.light(photoColumn, photoRow);
          const drop = lampHeight - z;
          openFloorLight += (drop * lampHeight / (x * x + y * y + drop * drop)) ** 2;   // 1 on the floor right under the lamp
        }
        const isHidden = isHiddenFromCamera(left + (column + 0.5) / scale / pixelsPerMm, top - (row + 0.5) / scale / pixelsPerMm);
        isKnown[index] = isHidden ? 0 : 1; if (isHidden) hiddenCount++;
        straightened[index] = light / (SUB_SAMPLES * SUB_SAMPLES);
        relative[index] = Math.max(1e-6, light / openFloorLight);
      }
    }
    const { litFraction, darkLevel } = separateLitFromDark(relative, isKnown, width, height);
    for (let index = 0; index < litFraction.length; index++) if (!isKnown[index]) litFraction[index] = simulation.litFraction[index];
    const warnings = [];
    if (darkLevel > LOW_CONTRAST_DARK_LEVEL) warnings.push('The shadow is weak against the lit floor. Switch off every other light and take the photo again.');
    if (lampHidesPicture) warnings.push('The lamp stands in front of the picture in this photo, and its arm may count as shadow. Hold the phone straight above the lamp.');
    if (camera.tiltDeg > STEEP_CAMERA_DEG) warnings.push(`The phone was tilted ${Math.round(camera.tiltDeg)}°. Ridges hide shadow behind them from there; hold it closer to straight above.`);
    return { width, height, scale, litFraction, straightened, hiddenShare: hiddenCount / litFraction.length, darkLevel, tiltDeg: camera.tiltDeg, warnings };
  }

  /** Largest value within `radius` cells of every cell (rows first, then columns). */
  function localMaximum(values, columns, rows, radius) {
    const along = (source, count, lines, indexOf) => {
      const result = new Float32Array(source.length);
      for (let line = 0; line < lines; line++) for (let cell = 0; cell < count; cell++) {
        let highest = 0;
        for (let near = Math.max(0, cell - radius); near <= Math.min(count - 1, cell + radius); near++) highest = Math.max(highest, source[indexOf(line, near)]);
        result[indexOf(line, cell)] = highest;
      }
      return result;
    };
    return along(along(values, columns, rows, (row, column) => row * columns + column), rows, columns, (column, row) => row * columns + column);
  }

  const isInside = ([x, y], corners) => corners.every(([startX, startY], index) => { const [endX, endY] = corners[(index + 1) % 4]; return (endX - startX) * (y - startY) - (endY - startY) * (x - startX) >= 0; });

  /**
   * First guess for the corners: patches that are bright compared with their surroundings, and of those the biggest one that has no
   * other patch inside it (the paper or table around a board surrounds it). Null if there is none.
   */
  function guessCorners({ widthPx, heightPx, light }) {
    const step = Math.max(1, Math.max(widthPx, heightPx) / GUESS_LONG_SIDE_CELLS), columns = Math.floor(widthPx / step), rows = Math.floor(heightPx / step);
    const values = Float32Array.from({ length: columns * rows }, (_, index) => light((index % columns + 0.5) * step, (Math.floor(index / columns) + 0.5) * step));
    const nearby = localMaximum(values, columns, rows, GUESS_SURROUNDINGS_CELLS), floorLevel = quantile(values, 0.995) * GUESS_MIN_BRIGHTNESS;
    const isBright = (index) => values[index] > floorLevel && values[index] > nearby[index] * GUESS_BRIGHT_SHARE;
    const seen = new Uint8Array(values.length), patches = [];
    for (let first = 0; first < values.length; first++) {
      if (seen[first] || !isBright(first)) continue;
      const cells = [first]; seen[first] = 1;
      for (let position = 0; position < cells.length; position++) {
        const index = cells[position], column = index % columns;
        for (const next of [column > 0 ? index - 1 : -1, column < columns - 1 ? index + 1 : -1, index - columns, index + columns]) {
          if (next >= 0 && next < values.length && !seen[next] && isBright(next)) { seen[next] = 1; cells.push(next); }
        }
      }
      if (cells.length < values.length * GUESS_MIN_AREA_SHARE) continue;
      const outermost = (towardsColumn, towardsRow) => {
        const reach = (index) => (index % columns) * towardsColumn + Math.floor(index / columns) * towardsRow;
        const best = cells.reduce((found, index) => (reach(index) > reach(found) ? index : found), first);
        return [best % columns + 0.5 + towardsColumn / 2, Math.floor(best / columns) + 0.5 + towardsRow / 2];
      };
      patches.push({ size: cells.length, corners: [outermost(-1, -1), outermost(1, -1), outermost(1, 1), outermost(-1, 1)] });
    }
    const centreOf = (corners) => [0, 1].map((axis) => corners.reduce((sum, corner) => sum + corner[axis], 0) / 4);
    const innermost = patches.filter((patch) => !patches.some((other) => other.size < patch.size && isInside(centreOf(other.corners), patch.corners)));
    const board = innermost.sort((a, b) => b.size - a.size)[0];
    return board ? board.corners.map((corner) => scaled(corner, step)) : null;
  }

  /** Fits column/row positions with a line { point, direction }, dropping points that sit far off it. Null if too few agree. */
  function fitEdgeLine(points) {
    let kept = points;
    for (let round = 0; round < EDGE_FIT_ROUNDS; round++) {
      if (kept.length < EDGE_MIN_POINTS) return null;
      const point = [0, 1].map((axis) => kept.reduce((sum, entry) => sum + entry[axis], 0) / kept.length);
      let xx = 0, xy = 0, yy = 0;
      for (const [x, y] of kept) { const dx = x - point[0], dy = y - point[1]; xx += dx * dx; xy += dx * dy; yy += dy * dy; }
      const angle = Math.atan2(2 * xy, xx - yy) / 2, direction = [Math.cos(angle), Math.sin(angle)];
      const distanceTo = ([x, y]) => Math.abs((x - point[0]) * direction[1] - (y - point[1]) * direction[0]);
      const allowed = Math.max(EDGE_MIN_TOLERANCE_PX, 2.5 * quantile(kept.map(distanceTo), 0.5));
      if (round === EDGE_FIT_ROUNDS - 1) return { point, direction };
      kept = kept.filter((entry) => distanceTo(entry) <= allowed);
    }
    return null;
  }

  /**
   * Moves roughly placed corners onto the real ones: along every side it looks for the step from light board to dark table,
   * draws a line through those steps and crosses neighbouring lines. A side without a clear step keeps its place.
   */
  function refineCorners({ light }, corners) {
    const middle = [0, 1].map((axis) => corners.reduce((sum, corner) => sum + corner[axis], 0) / 4);
    const sides = corners.map((start, index) => {
      const end = corners[(index + 1) % 4], length = Math.hypot(end[0] - start[0], end[1] - start[1]), along = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
      let outward = [along[1], -along[0]];
      if ((start[0] - middle[0]) * outward[0] + (start[1] - middle[1]) * outward[1] < 0) outward = scaled(outward, -1);
      const reach = Math.max(4, length * EDGE_REACH_SHARE), steps = [];
      for (let sample = 0; sample < EDGE_SAMPLES; sample++) {
        const position = length * (0.08 + 0.84 * sample / (EDGE_SAMPLES - 1));
        const at = (offset) => [start[0] + along[0] * position + outward[0] * offset, start[1] + along[1] * position + outward[1] * offset];
        const brightness = (offset) => light(...at(offset));
        let bestOffset = 0, bestStep = 0;
        for (let offset = -reach; offset <= reach; offset += EDGE_STEP_PX) {
          const inside = brightness(offset - 1.5) + brightness(offset - 3), outside = brightness(offset + 1.5) + brightness(offset + 3), step = (inside - outside) / (inside + outside + 1e-6);
          if (step > bestStep) { bestStep = step; bestOffset = offset; }
        }
        if (bestStep < EDGE_MIN_STEP) continue;
        // The edge itself is where the brightness is halfway between the two sides.
        const half = (brightness(bestOffset - 3) + brightness(bestOffset + 3)) / 2;
        let offset = bestOffset - 3;
        while (offset < bestOffset + 3 && brightness(offset) > half) offset += 0.1;
        steps.push(at(offset));
      }
      return fitEdgeLine(steps) || { point: start, direction: along };
    });
    return corners.map((_, index) => {
      const first = sides[(index + 3) % 4], second = sides[index];
      const crossing = first.direction[0] * second.direction[1] - first.direction[1] * second.direction[0];
      const travel = ((second.point[0] - first.point[0]) * second.direction[1] - (second.point[1] - first.point[1]) * second.direction[0]) / crossing;
      return [first.point[0] + travel * first.direction[0], first.point[1] + travel * first.direction[1]];
    });
  }

  const LINEAR_OF_SRGB = Float32Array.from({ length: 256 }, (_, value) => { const share = value / 255; return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4; });
  /** Wraps canvas pixels (RGBA) as a photo with linear brightness, read between pixels. */
  function photoFromPixels({ data, width, height }) {
    const linear = new Float32Array(width * height);
    for (let index = 0; index < linear.length; index++) linear[index] = 0.2126 * LINEAR_OF_SRGB[data[index * 4]] + 0.7152 * LINEAR_OF_SRGB[data[index * 4 + 1]] + 0.0722 * LINEAR_OF_SRGB[data[index * 4 + 2]];
    const light = (column, row) => {
      const x = Math.min(width - 1.001, Math.max(0, column - 0.5)), y = Math.min(height - 1.001, Math.max(0, row - 0.5));
      const x0 = Math.floor(x), y0 = Math.floor(y), u = x - x0, v = y - y0, base = y0 * width + x0;
      return (linear[base] * (1 - u) + linear[base + 1] * u) * (1 - v) + (linear[base + width] * (1 - u) + linear[base + width + 1] * u) * v;
    };
    return { widthPx: width, heightPx: height, light };
  }

  const api = { findCamera, readShadowSteps, guessCorners, refineCorners, photoFromPixels };
  root.PhotoScore = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
