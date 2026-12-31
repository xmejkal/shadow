/* Engine: terrain board. One continuous printed landscape; the lamp hangs above it and the picture appears
 * as the shadows the landscape casts on itself, seen from above.
 *
 * Physics in one line: look along any straight line that runs outward from the point under the lamp. A point
 * of the surface is in shadow exactly when an earlier point on that line rises above the ray from the lamp to it.
 * So every dark stretch of the picture along that line is made by one ridge standing at its inner end, with a
 * back slope that runs parallel to the light ray just below it (the shadow), and a steep front face. Where the
 * ray would reach the floor before the stretch ends, a new ridge starts there (a sawtooth). Lit stretches are
 * the floor itself, tilted toward the lamp, so they are lit.
 *
 * Each of those lines is a one-dimensional problem, solved on many angular bins; the bins are then stitched
 * into one height grid, which is both the printed surface and what the shadow simulation traces.
 */
'use strict';

const TERRAIN_FLOOR_LIFT_MM = 0.05;            // the floor sits a hair above zero so it is not painted as "ground plate" in the lamp-off view
const TERRAIN_LED_HEADROOM_MM = 5;             // ridges stay at least this far below the LED
const TERRAIN_PROFILE_STEP_SHARE = 0.5;        // radial sample spacing along a line, as a share of the grid cell
const TERRAIN_BIN_ARC_SHARE = 0.5;             // angular bin width at the far edge, as a share of the grid cell
const TERRAIN_MIN_BIN_COUNT = 360;
const TERRAIN_SUB_RAYS = 3;                    // picture samples per bin, so thin features are not missed
const TERRAIN_FLOOR_TABLE_STEP_MM = 2;           // smooth floors are evaluated on a table this fine, then interpolated
const TERRAIN_MAX_VERTICES = 360000;           // the grid is coarsened when the board would need more
const TERRAIN_MIN_STRETCH_MM = 1;              // dark stretches shorter than this along a line are ignored
const TERRAIN_MERGE_GAP_MM = 1;                // lit gaps shorter than this between two dark stretches are closed
const TERRAIN_VISIBILITY_STEP_SHARE = 0.35;    // shadow tracing step as a share of the grid cell
const TERRAIN_SHADOW_TOLERANCE_MM = 0.01;
const TERRAIN_MAP_WIDTH_PX = 900;
const TERRAIN_JUMP_OUTLINE_MM = 6;             // height jumps between map pixels bigger than this are outlined (ridge fronts)
const TERRAIN_LOW_RGB = [236, 226, 205];
const TERRAIN_HIGH_RGB = [92, 52, 28];
const TERRAIN_BED_WARNING_MM = 250;

/* ------------------------------------------------------------------ *
 * Floor styles (strategy pattern): the surface the ridges rise from.
 * Interface: { id, label, description, create(settings, context) -> (x, y) => floor height in mm (>= 0) }
 * context carries { target, ledPosition, pixelsPerMm, bounds, ledHeight }.
 * A floor must stay gentle: along any line from the lamp it may not fall faster than the light ray does,
 * or it would shade itself. plan() enforces that afterwards, so a style only needs to be smooth.
 * ------------------------------------------------------------------ */
const HILL_WAVE_COUNT = 5;
const HILL_WAVELENGTH_SPREAD = 0.45;           // waves are between 1 - spread and 1 + spread times the hill size
const HILL_KEEP_AWAY_FROM_PICTURE_SHARE = 0.45; // hills stay this share of the hill size away from any shadow
const HILL_FADE_IN_SHARE = 0.5;                 // and rise over this share of the hill size beyond that
const HILL_KEEP_AWAY_FROM_LAMP_MM = 25;
const DISTANCE_GRID_STEP_PX = 4;                // distance to the picture is measured on a grid this coarse
const FLOOR_MAX_FALL_SHARE_OF_RAY = 0.5;        // the floor may fall at most this share as steeply as the light ray

const flatTerrainFloorStyle = {
  id: 'flat',
  label: 'Flat floor',
  description: 'A level floor with the ridges standing on it. The most exact fit.',
  create: () => () => 0,
};

/** Distance in mm from every coarse grid cell to the nearest dark pixel of the picture (two-pass chamfer transform). */
function measureDistanceToShadow(target, pixelsPerMm) {
  const columns = Math.ceil(target.widthPx / DISTANCE_GRID_STEP_PX), rows = Math.ceil(target.heightPx / DISTANCE_GRID_STEP_PX);
  const distance = new Float32Array(columns * rows).fill(1e9);
  for (let y = 0; y < target.heightPx; y++) {
    for (let x = 0; x < target.widthPx; x++) {
      if (target.darkMask[y * target.widthPx + x]) distance[Math.floor(y / DISTANCE_GRID_STEP_PX) * columns + Math.floor(x / DISTANCE_GRID_STEP_PX)] = 0;
    }
  }
  const straight = 1, diagonal = Math.SQRT2;
  const relax = (index, neighbour, cost) => { if (neighbour >= 0 && neighbour < distance.length && distance[neighbour] + cost < distance[index]) distance[index] = distance[neighbour] + cost; };
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const index = row * columns + column;
    if (column > 0) relax(index, index - 1, straight);
    if (row > 0) { relax(index, index - columns, straight); if (column > 0) relax(index, index - columns - 1, diagonal); if (column < columns - 1) relax(index, index - columns + 1, diagonal); }
  }
  for (let row = rows - 1; row >= 0; row--) for (let column = columns - 1; column >= 0; column--) {
    const index = row * columns + column;
    if (column < columns - 1) relax(index, index + 1, straight);
    if (row < rows - 1) { relax(index, index + columns, straight); if (column < columns - 1) relax(index, index + columns + 1, diagonal); if (column > 0) relax(index, index + columns - 1, diagonal); }
  }
  const cellMm = DISTANCE_GRID_STEP_PX / pixelsPerMm;
  return { columns, rows, cellMm, at: (xPx, yPx) => distance[Math.min(rows - 1, Math.max(0, Math.floor(yPx / DISTANCE_GRID_STEP_PX))) * columns + Math.min(columns - 1, Math.max(0, Math.floor(xPx / DISTANCE_GRID_STEP_PX)))] * cellMm };
}

const smoothStep = (value) => { const clamped = Math.min(1, Math.max(0, value)); return clamped * clamped * (3 - 2 * clamped); };

const rollingHillsTerrainFloorStyle = {
  id: 'rolling-hills',
  label: 'Rolling hills',
  description: 'Soft hills on the lit parts of the board, so the lamp-off look is a landscape. They stay away from the shadows, so the fit is almost unchanged.',
  create(settings, { target, ledPosition, pixelsPerMm }) {
    const random = createSeededRandom(Math.round(settings.layoutSeed) * 104729 + 17);
    const hillSizeMm = Math.max(10, settings.terrainHillSizeMm), hillHeightMm = Math.max(0, settings.terrainHillHeightMm);
    const waves = Array.from({ length: HILL_WAVE_COUNT }, () => {
      const direction = random() * 2 * Math.PI, wavelength = hillSizeMm * (1 - HILL_WAVELENGTH_SPREAD + 2 * HILL_WAVELENGTH_SPREAD * random());
      return { cosine: Math.cos(direction) * 2 * Math.PI / wavelength, sine: Math.sin(direction) * 2 * Math.PI / wavelength, phase: random() * 2 * Math.PI, weight: 0.5 + random() };
    });
    const totalWeight = waves.reduce((sum, wave) => sum + wave.weight, 0);
    const distanceToShadow = measureDistanceToShadow(target, pixelsPerMm);
    const keepAway = hillSizeMm * HILL_KEEP_AWAY_FROM_PICTURE_SHARE, fadeIn = hillSizeMm * HILL_FADE_IN_SHARE;
    return (x, y) => {
      const wavy = waves.reduce((sum, wave) => sum + wave.weight * Math.sin(wave.cosine * x + wave.sine * y + wave.phase), 0) / totalWeight;
      const hillShape = (0.5 + 0.5 * wavy) ** 1.5;
      const away = smoothStep((distanceToShadow.at(ledPosition.xPx + x * pixelsPerMm, ledPosition.yPx - y * pixelsPerMm) - keepAway) / fadeIn);
      const awayFromLamp = smoothStep((Math.hypot(x, y) - HILL_KEEP_AWAY_FROM_LAMP_MM) / HILL_KEEP_AWAY_FROM_LAMP_MM);
      return hillHeightMm * hillShape * away * awayFromLamp;
    };
  },
};
const TERRAIN_FLOOR_STYLES = [flatTerrainFloorStyle, rollingHillsTerrainFloorStyle];
const findTerrainFloorStyle = (styleId) => TERRAIN_FLOOR_STYLES.find((style) => style.id === styleId) || flatTerrainFloorStyle;

/** Evaluates a floor style once on a coarse table over the board and interpolates it (floors are smooth; lines ask millions of times). */
function makeFloorLookup(floorStyleFunction, bounds, isFlat) {
  if (isFlat) return floorStyleFunction;
  const columns = Math.ceil((bounds.maxX - bounds.minX) / TERRAIN_FLOOR_TABLE_STEP_MM) + 2, rows = Math.ceil((bounds.maxY - bounds.minY) / TERRAIN_FLOOR_TABLE_STEP_MM) + 2;
  const table = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    table[row * columns + column] = floorStyleFunction(bounds.minX + column * TERRAIN_FLOOR_TABLE_STEP_MM, bounds.minY + row * TERRAIN_FLOOR_TABLE_STEP_MM);
  }
  return (x, y) => {
    const fx = Math.min(columns - 1.001, Math.max(0, (x - bounds.minX) / TERRAIN_FLOOR_TABLE_STEP_MM)), fy = Math.min(rows - 1.001, Math.max(0, (y - bounds.minY) / TERRAIN_FLOOR_TABLE_STEP_MM));
    const column = Math.floor(fx), row = Math.floor(fy), u = fx - column, v = fy - row, base = row * columns + column;
    return (table[base] * (1 - u) + table[base + 1] * u) * (1 - v) + (table[base + columns] * (1 - u) + table[base + columns + 1] * u) * v;
  };
}

/** Keeps a floor from falling faster than the light ray along a line (raises it where it would), so it never shades itself. */
function limitFloorFall(floor, ledHeight, stepMm) {
  for (let index = 1; index < floor.length; index++) {
    const raySlope = (ledHeight - floor[index - 1]) / (index * stepMm);
    const lowest = floor[index - 1] - FLOOR_MAX_FALL_SHARE_OF_RAY * raySlope * stepMm;
    if (floor[index] < lowest) floor[index] = lowest;
  }
}

/* ------------------------------------------------------------------ *
 * One radial line
 * ------------------------------------------------------------------ */

/** Dark stretches of a line as [firstDarkIndex, firstLitIndexAfter), small lit gaps closed and tiny stretches dropped. */
function findDarkIndexRuns(flags, mergeGapSamples, minimumSamples) {
  const runs = [];
  let runStart = -1;
  for (let index = 0; index <= flags.length; index++) {
    const isDark = index < flags.length && flags[index] === 1;
    if (isDark && runStart < 0) runStart = index;
    if (!isDark && runStart >= 0) {
      const previous = runs[runs.length - 1];
      if (previous && runStart - previous[1] < mergeGapSamples) previous[1] = index;
      else runs.push([runStart, index]);
      runStart = -1;
    }
  }
  return runs.filter(([start, end]) => end - start >= minimumSamples);
}

/**
 * Builds the height profile along one line: floor everywhere, plus a ridge at the inner end of every dark stretch.
 * `context` carries { ledHeight, stepMm, maxReliefMm, clearanceMm, tiltShare, mergeGapSamples, minimumSamples, emitterSizeMm, stats }.
 * stats collects { stretchCount, chainedStretchCount, toothCount, worstBlurMm } over all lines.
 */
function carveRadialProfile(profile, darkFlags, floor, context) {
  const { ledHeight, stepMm, maxReliefMm, clearanceMm, tiltShare, stats } = context;
  profile.set(floor);
  const radiusOf = (index) => index * stepMm;
  for (const [runStart, runEnd] of findDarkIndexRuns(darkFlags, context.mergeGapSamples, context.minimumSamples)) {
    stats.stretchCount++;
    const endIndex = Math.min(runEnd, profile.length - 1);
    let crest = Math.max(1, runStart - 1 - context.crestLeadSamples);
    let toothsInStretch = 0;
    while (crest < endIndex - 1) {
      // The ray that just grazes the floor where the stretch ends.
      const endSlope = (ledHeight - floor[endIndex]) / radiusOf(endIndex);
      const wantedCrestHeight = ledHeight - endSlope * radiusOf(crest);
      const allowedCrestHeight = Math.min(floor[crest] + maxReliefMm, ledHeight - TERRAIN_LED_HEADROOM_MM);
      const isChained = wantedCrestHeight > allowedCrestHeight;
      const crestHeight = Math.max(floor[crest], Math.min(wantedCrestHeight, allowedCrestHeight));
      profile[crest] = crestHeight;
      const slope = (ledHeight - crestHeight) / radiusOf(crest);
      // The back slope sits just under the ray and falls a little steeper than it. That way every point on it is
      // below the ray of any earlier point on it, so it stays dark even though the grid cannot keep the exact crest.
      const backSlopeFall = slope * (1 + tiltShare);
      let index = crest + 1;
      for (; index < endIndex; index++) {
        const rayHeight = ledHeight - slope * radiusOf(index);
        if (isChained && rayHeight <= floor[index]) break;
        profile[index] = Math.max(floor[index], crestHeight - clearanceMm - backSlopeFall * (index - crest) * stepMm);
      }
      const shadowLengthMm = (index - crest) * stepMm;
      const distanceLampToCrest = Math.hypot(radiusOf(crest), ledHeight - crestHeight);
      const distanceCrestToShadowEnd = Math.hypot(shadowLengthMm, crestHeight - floor[Math.min(index, floor.length - 1)]);
      stats.worstBlurMm = Math.max(stats.worstBlurMm, context.emitterSizeMm * distanceCrestToShadowEnd / distanceLampToCrest);
      stats.toothCount++; toothsInStretch++;
      if (!isChained) break;
      crest = index; // the ray met the floor here: the next ridge stands on this sample
    }
    if (toothsInStretch > 1) stats.chainedStretchCount++;
  }
}

/* ------------------------------------------------------------------ *
 * Height grid
 * ------------------------------------------------------------------ */

/** Height of the grid surface at (x, y) mm, following the same triangles that are printed. */
function terrainHeightAt(grid, x, y) {
  const { vertexCountX, vertexCountY, minX, minY, cellX, cellY, heights, diagonals } = grid;
  let fx = (x - minX) / cellX, fy = (y - minY) / cellY;
  fx = Math.min(vertexCountX - 1 - 1e-9, Math.max(0, fx)); fy = Math.min(vertexCountY - 1 - 1e-9, Math.max(0, fy));
  const column = Math.floor(fx), row = Math.floor(fy), u = fx - column, v = fy - row;
  const base = row * vertexCountX + column;
  const h00 = heights[base], h10 = heights[base + 1], h01 = heights[base + vertexCountX], h11 = heights[base + vertexCountX + 1];
  if (diagonals[row * (vertexCountX - 1) + column] === 0) {
    return u >= v ? h00 + u * (h10 - h00) + v * (h11 - h10) : h00 + u * (h11 - h01) + v * (h01 - h00);
  }
  return u + v <= 1 ? h00 + u * (h10 - h00) + v * (h01 - h00) : h11 + (1 - u) * (h01 - h11) + (1 - v) * (h10 - h11);
}

/** Splits every grid cell along the diagonal whose corners differ least in height (keeps ridge fronts crisp). */
function chooseGridDiagonals(grid) {
  const { vertexCountX, vertexCountY, heights } = grid;
  const diagonals = new Uint8Array((vertexCountX - 1) * (vertexCountY - 1));
  for (let row = 0; row < vertexCountY - 1; row++) {
    for (let column = 0; column < vertexCountX - 1; column++) {
      const base = row * vertexCountX + column;
      const mainDifference = Math.abs(heights[base] - heights[base + vertexCountX + 1]);
      const otherDifference = Math.abs(heights[base + 1] - heights[base + vertexCountX]);
      diagonals[row * (vertexCountX - 1) + column] = mainDifference <= otherDifference ? 0 : 1;
    }
  }
  grid.diagonals = diagonals;
}

/* ------------------------------------------------------------------ *
 * Shadow tracing: for one LED sample, which surface points are hidden?
 * ------------------------------------------------------------------ */

/**
 * Walks outward along many lines from the point under the LED sample, remembering the flattest ray seen so far
 * (the "horizon"). A surface point below that ray is in shadow. Result: bins x steps table of 1 = shadow.
 */
function buildTerrainShadowMap(design, offsetX, offsetY) {
  const { grid, ledHeight, bounds, visibilityStepMm } = design;
  const farthestMm = Math.max(...[[bounds.minX, bounds.minY], [bounds.maxX, bounds.minY], [bounds.minX, bounds.maxY], [bounds.maxX, bounds.maxY]]
    .map(([cornerX, cornerY]) => Math.hypot(cornerX - offsetX, cornerY - offsetY)));
  const stepCount = Math.ceil(farthestMm / visibilityStepMm) + 2;
  const binCount = Math.max(TERRAIN_MIN_BIN_COUNT, Math.ceil(2 * Math.PI * farthestMm / visibilityStepMm));
  const data = new Uint8Array(binCount * stepCount);
  for (let bin = 0; bin < binCount; bin++) {
    const angle = bin * 2 * Math.PI / binCount, cosine = Math.cos(angle), sine = Math.sin(angle);
    let flattestSlope = Infinity;
    for (let step = 1; step < stepCount; step++) {
      const radius = step * visibilityStepMm;
      const x = offsetX + radius * cosine, y = offsetY + radius * sine;
      if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) break;
      const height = terrainHeightAt(grid, x, y);
      if (height < ledHeight - flattestSlope * radius - TERRAIN_SHADOW_TOLERANCE_MM) data[bin * stepCount + step] = 1;
      else flattestSlope = Math.min(flattestSlope, (ledHeight - height) / radius);
    }
  }
  return { data, binCount, stepCount, stepMm: visibilityStepMm };
}

/* ------------------------------------------------------------------ *
 * The engine
 * ------------------------------------------------------------------ */
const terrainBoardEngine = {
  id: TERRAIN_ENGINE_ID,
  label: 'Terrain board, shadows on a landscape',
  description: 'One continuous printed landscape. The lamp hangs above it and the picture appears as the shadows the ridges throw on the land itself. No holes, so letters like O, A and B work.',
  mapInfo: {
    title: 'Terrain from above',
    caption: 'Height of the printed landscape seen from above: light is low floor, dark brown is the tallest ridge. Thin dark lines are the steep ridge fronts that face the lamp.',
    legendHtml: `<span><i style="width:48px;background:linear-gradient(90deg,rgb(${TERRAIN_LOW_RGB}),rgb(${TERRAIN_HIGH_RGB}))"></i>low to high</span><span><i style="background:#2a1608"></i>steep ridge front</span><span><i style="background:#ffb54a"></i>lamp</span>`,
  },
  viewNote: 'Drag to orbit, scroll to zoom. The amber dot is the LED hanging above the board. The board prints flat in one piece, no supports needed.',
  targetLegendHtml: '<span><i style="background:#26242a"></i>wanted shadow</span><span><i style="background:#ffb54a"></i>LED</span><span>Dashed: keep-clear circle</span>',
  previewFacts(design) { return `board ${design.boardWidthMm.toFixed(0)} × ${design.boardDepthMm.toFixed(0)} mm, ${design.maxHeightMm.toFixed(0)} mm tall`; },
  meshColor: 0xc9b48f,
  limitsHtml: `
    <li><b>The picture appears on the landscape itself.</b> Hang the LED above the board, facing down, and look from straight above. From the side the picture is stretched, as with any shadow art.</li>
    <li><b>Every shadow starts at a ridge.</b> The ridge stands at the inner end of each dark part, seen from under the lamp. Its back slope runs parallel to the light just below it.</li>
    <li><b>Long shadows are made of several ridges in a row.</b> When one ridge cannot reach, the next one starts where its shadow ends. Each ridge top is a thin lit line, so very long dark areas show faint light lines.</li>
    <li><b>No holes.</b> The board is one solid surface, so enclosed shapes like the inside of an O need nothing extra.</li>
    <li><b>No supports.</b> A landscape never overhangs. Print it flat on its base.</li>
    <li><b>Hang the LED above the board.</b> Anything above the LED casts no shadow, so hold it with an arm or arch from above. The LED must light very wide angles; see "LED must light up to".</li>`,

  plan(settings, target, ledPosition) {
    const ledHeight = settings.ledDistanceMm;
    const pixelsPerMm = target.widthPx / settings.wallImageWidthMm;
    const keepOutRadiusMm = Math.max(0, settings.lampKeepOutRadiusMm);
    const maxReliefMm = Math.min(settings.terrainMaxReliefMm, ledHeight - TERRAIN_LED_HEADROOM_MM);
    if (maxReliefMm < 1) throw new Error('The LED hangs too low for any ridge. Raise the LED or allow taller ridges.');

    // Picture rectangle in mm around the point under the lamp (x right, y up).
    const bounds = {
      minX: -ledPosition.xPx / pixelsPerMm, maxX: (target.widthPx - ledPosition.xPx) / pixelsPerMm,
      minY: -(target.heightPx - ledPosition.yPx) / pixelsPerMm, maxY: ledPosition.yPx / pixelsPerMm,
    };
    const boardWidthMm = bounds.maxX - bounds.minX, boardDepthMm = bounds.maxY - bounds.minY;
    const farthestMm = Math.max(...[[bounds.minX, bounds.minY], [bounds.maxX, bounds.minY], [bounds.minX, bounds.maxY], [bounds.maxX, bounds.maxY]].map(([x, y]) => Math.hypot(x, y)));

    let darkPixelCount = 0, unreachableDarkPixelCount = 0;
    const keepOutRadiusPx = keepOutRadiusMm * pixelsPerMm;
    for (let y = 0; y < target.heightPx; y += 2) {
      for (let x = 0; x < target.widthPx; x += 2) {
        if (!target.darkMask[y * target.widthPx + x]) continue;
        darkPixelCount++;
        if (Math.hypot(x - ledPosition.xPx, y - ledPosition.yPx) < keepOutRadiusPx) unreachableDarkPixelCount++;
      }
    }
    if (!darkPixelCount) throw new Error('The picture has no dark parts. Try raising the dark threshold, or tick Invert.');
    if (farthestMm - keepOutRadiusMm < 2) throw new Error('The keep-clear circle covers the whole picture. Make it smaller.');

    // Grid: cells of about the chosen size, coarser if the board would need too many vertices.
    let cellMm = Math.max(0.3, settings.terrainCellMm);
    cellMm = Math.max(cellMm, Math.sqrt(boardWidthMm * boardDepthMm / TERRAIN_MAX_VERTICES));
    const vertexCountX = Math.ceil(boardWidthMm / cellMm) + 1, vertexCountY = Math.ceil(boardDepthMm / cellMm) + 1;
    const cellX = boardWidthMm / (vertexCountX - 1), cellY = boardDepthMm / (vertexCountY - 1);

    // Radial lines: step along each line and angular bins around the lamp.
    const stepMm = cellMm * TERRAIN_PROFILE_STEP_SHARE;
    const sampleCount = Math.ceil(farthestMm / stepMm) + 2;
    const binCount = Math.max(TERRAIN_MIN_BIN_COUNT, Math.ceil(2 * Math.PI * farthestMm / (cellMm * TERRAIN_BIN_ARC_SHARE)));
    const binAngle = 2 * Math.PI / binCount;
    const profiles = new Float32Array(binCount * sampleCount);

    const isFlatFloor = settings.terrainFloorStyle === flatTerrainFloorStyle.id;
    const floorAt = makeFloorLookup(findTerrainFloorStyle(settings.terrainFloorStyle).create(settings, { target, ledPosition, pixelsPerMm, bounds, ledHeight }), bounds, isFlatFloor);
    const darkVotesNeeded = requiredDarkVotes(TERRAIN_SUB_RAYS, settings.shadowBias);
    const stats = { stretchCount: 0, chainedStretchCount: 0, toothCount: 0, worstBlurMm: 0 };
    const context = {
      ledHeight, stepMm, maxReliefMm, clearanceMm: settings.terrainClearanceMm, tiltShare: settings.terrainShadowTiltPercent / 100, stats, crestLeadSamples: Math.round((settings.terrainCrestLeadMm || 0) / stepMm), emitterSizeMm: settings.ledEmitterSizeMm,
      mergeGapSamples: Math.max(1, Math.round(TERRAIN_MERGE_GAP_MM / stepMm)), minimumSamples: Math.max(1, Math.round(TERRAIN_MIN_STRETCH_MM / stepMm)),
    };
    const firstCarvableIndex = Math.max(1, Math.ceil(keepOutRadiusMm / stepMm));
    const darkFlags = new Uint8Array(sampleCount), floor = new Float32Array(sampleCount);
    for (let bin = 0; bin < binCount; bin++) {
      const angle = bin * binAngle;
      const subAngles = Array.from({ length: TERRAIN_SUB_RAYS }, (_, sub) => angle + (sub / (TERRAIN_SUB_RAYS - 1) - 0.5) * binAngle);
      darkFlags.fill(0);
      for (let sample = firstCarvableIndex; sample < sampleCount; sample++) {
        const radius = sample * stepMm;
        let darkVotes = 0;
        for (const subAngle of subAngles) {
          if (isTargetDarkAt(target, ledPosition.xPx + radius * Math.cos(subAngle) * pixelsPerMm, ledPosition.yPx - radius * Math.sin(subAngle) * pixelsPerMm)) darkVotes++;
        }
        darkFlags[sample] = darkVotes >= darkVotesNeeded ? 1 : 0;
      }
      const cosine = Math.cos(angle), sine = Math.sin(angle);
      for (let sample = 0; sample < sampleCount; sample++) floor[sample] = TERRAIN_FLOOR_LIFT_MM + floorAt(sample * stepMm * cosine, sample * stepMm * sine);
      if (!isFlatFloor) limitFloorFall(floor, ledHeight, stepMm);
      carveRadialProfile(profiles.subarray(bin * sampleCount, (bin + 1) * sampleCount), darkFlags, floor, context);
    }

    // Stitch the lines into one height grid: every vertex takes the nearest line, interpolated along it.
    const heights = new Float32Array(vertexCountX * vertexCountY);
    let maxHeightMm = 0;
    for (let row = 0; row < vertexCountY; row++) {
      const y = bounds.minY + row * cellY;
      for (let column = 0; column < vertexCountX; column++) {
        const x = bounds.minX + column * cellX;
        let angle = Math.atan2(y, x); if (angle < 0) angle += 2 * Math.PI;
        const bin = Math.round(angle / binAngle) % binCount;
        const position = Math.min(sampleCount - 1.001, Math.hypot(x, y) / stepMm);
        const lower = Math.floor(position), share = position - lower;
        const height = profiles[bin * sampleCount + lower] * (1 - share) + profiles[bin * sampleCount + lower + 1] * share;
        heights[row * vertexCountX + column] = height;
        if (height > maxHeightMm) maxHeightMm = height;
      }
    }
    const grid = { vertexCountX, vertexCountY, minX: bounds.minX, minY: bounds.minY, cellX, cellY, heights, diagonals: null };
    chooseGridDiagonals(grid);

    const baseThicknessMm = Math.max(0.6, settings.terrainBaseThicknessMm);
    return {
      engine: this, settings, ledPosition, pixelsPerMm, ledHeight, grid, bounds, cellMm, baseThicknessMm, maxHeightMm, stats, keepOutRadiusMm, farthestMm,
      boardWidthMm, boardDepthMm, visibilityStepMm: cellMm * TERRAIN_VISIBILITY_STEP_SHARE, shadowMaps: new Map(),
      target, targetWidthPx: target.widthPx, targetHeightPx: target.heightPx,
      pictureRadiusMm: farthestMm, maxReliefMm,
      unreachableDarkFraction: unreachableDarkPixelCount / darkPixelCount,
      viewRadiusMm: Math.max(boardWidthMm, boardDepthMm) / 2 + 10 + Math.max(Math.abs(bounds.minX + bounds.maxX), Math.abs(bounds.minY + bounds.maxY)) / 2,
      totalHeightMm: maxHeightMm, groundPlaneZ: -baseThicknessMm,
    };
  },

  shadowCoverageAt(design, wallX, wallY, ledOffsetX, ledOffsetY) {
    const key = `${ledOffsetX.toFixed(4)},${ledOffsetY.toFixed(4)}`;
    let map = design.shadowMaps.get(key);
    if (!map) { map = buildTerrainShadowMap(design, ledOffsetX, ledOffsetY); design.shadowMaps.set(key, map); }
    const deltaX = wallX - ledOffsetX, deltaY = wallY - ledOffsetY;
    const step = Math.round(Math.hypot(deltaX, deltaY) / map.stepMm);
    if (step < 1 || step >= map.stepCount) return 0;
    let angle = Math.atan2(deltaY, deltaX); if (angle < 0) angle += 2 * Math.PI;
    const bin = Math.round(angle * map.binCount / (2 * Math.PI)) % map.binCount;
    return map.data[bin * map.stepCount + step];
  },

  buildTriangles(design) {
    const { grid, baseThicknessMm } = design;
    const { vertexCountX, vertexCountY, minX, minY, cellX, cellY, heights, diagonals } = grid;
    const bottomZ = -baseThicknessMm;
    const triangles = new TriangleBuffer(2 * vertexCountX * vertexCountY + 4 * (vertexCountX + vertexCountY));
    const point = (column, row, z = heights[row * vertexCountX + column]) => [minX + column * cellX, minY + row * cellY, z];
    // Top surface, split along the same diagonals the shadow tracing uses.
    for (let row = 0; row < vertexCountY - 1; row++) {
      for (let column = 0; column < vertexCountX - 1; column++) {
        const corner00 = point(column, row), corner10 = point(column + 1, row), corner11 = point(column + 1, row + 1), corner01 = point(column, row + 1);
        if (diagonals[row * (vertexCountX - 1) + column] === 0) { triangles.pushTriangle(corner00, corner10, corner11); triangles.pushTriangle(corner00, corner11, corner01); }
        else { triangles.pushTriangle(corner00, corner10, corner01); triangles.pushTriangle(corner10, corner11, corner01); }
      }
    }
    // Walls and bottom: walk the outline counter-clockwise seen from above.
    const outline = [];
    for (let column = 0; column < vertexCountX - 1; column++) outline.push([column, 0]);
    for (let row = 0; row < vertexCountY - 1; row++) outline.push([vertexCountX - 1, row]);
    for (let column = vertexCountX - 1; column > 0; column--) outline.push([column, vertexCountY - 1]);
    for (let row = vertexCountY - 1; row > 0; row--) outline.push([0, row]);
    const center = [minX + (vertexCountX - 1) * cellX / 2, minY + (vertexCountY - 1) * cellY / 2, bottomZ];
    for (let index = 0; index < outline.length; index++) {
      const [columnA, rowA] = outline[index], [columnB, rowB] = outline[(index + 1) % outline.length];
      const topA = point(columnA, rowA), topB = point(columnB, rowB);
      const bottomA = point(columnA, rowA, bottomZ), bottomB = point(columnB, rowB, bottomZ);
      triangles.pushTriangle(bottomA, bottomB, topB); triangles.pushTriangle(bottomA, topB, topA);
      triangles.pushTriangle(center, bottomB, bottomA);
    }
    return triangles.toFloat32Array();
  },

  drawWallOverlay(design, context, markerScale) {
    context.save();
    context.setLineDash([6 * markerScale, 5 * markerScale]); context.lineWidth = 1.5 * markerScale;
    context.strokeStyle = 'rgba(255,181,74,0.95)';
    context.beginPath(); context.arc(design.ledPosition.xPx, design.ledPosition.yPx, design.keepOutRadiusMm * design.pixelsPerMm, 0, 2 * Math.PI); context.stroke();
    context.restore();
  },

  drawMap(design, canvas) {
    canvas.style.objectFit = 'contain'; canvas.style.imageRendering = 'auto';
    const { grid, maxHeightMm } = design;
    const { vertexCountX, vertexCountY, heights } = grid;
    const small = document.createElement('canvas');
    small.width = vertexCountX; small.height = vertexCountY;
    const smallContext = small.getContext('2d');
    const image = smallContext.createImageData(vertexCountX, vertexCountY);
    const span = Math.max(1, maxHeightMm);
    for (let row = 0; row < vertexCountY; row++) {
      const canvasRow = vertexCountY - 1 - row; // y points up in the design
      for (let column = 0; column < vertexCountX; column++) {
        const height = heights[row * vertexCountX + column];
        const share = Math.min(1, height / span);
        const jump = Math.max(column > 0 ? Math.abs(height - heights[row * vertexCountX + column - 1]) : 0, row > 0 ? Math.abs(height - heights[(row - 1) * vertexCountX + column]) : 0);
        const rgb = jump > TERRAIN_JUMP_OUTLINE_MM ? [42, 22, 8] : TERRAIN_LOW_RGB.map((low, channel) => low + (TERRAIN_HIGH_RGB[channel] - low) * share);
        image.data.set([rgb[0], rgb[1], rgb[2], 255], (canvasRow * vertexCountX + column) * 4);
      }
    }
    smallContext.putImageData(image, 0, 0);
    const scale = TERRAIN_MAP_WIDTH_PX / vertexCountX;
    canvas.width = TERRAIN_MAP_WIDTH_PX; canvas.height = Math.round(vertexCountY * scale);
    const context = canvas.getContext('2d');
    context.imageSmoothingEnabled = false;
    context.drawImage(small, 0, 0, canvas.width, canvas.height);
    const lampX = (0 - design.bounds.minX) / design.cellX * scale, lampY = canvas.height - (0 - design.bounds.minY) / design.cellY * scale;
    context.fillStyle = '#ffb54a'; context.strokeStyle = '#1b1300'; context.lineWidth = 1.5;
    context.beginPath(); context.arc(lampX, lampY, 6, 0, 2 * Math.PI); context.fill(); context.stroke();
  },

  summarize(design) {
    const { settings, stats, ledHeight } = design;
    const maxAngleDeg = Math.atan2(design.farthestMm, ledHeight) * 180 / Math.PI;
    const chainedShare = stats.stretchCount ? stats.chainedStretchCount / stats.stretchCount : 0;
    const boardDiagonal = Math.max(design.boardWidthMm, design.boardDepthMm);
    return [
      { label: 'Board size', value: `${design.boardWidthMm.toFixed(0)} × ${design.boardDepthMm.toFixed(0)} mm`, isWarning: boardDiagonal > TERRAIN_BED_WARNING_MM },
      { label: 'Highest point above floor', value: `${design.maxHeightMm.toFixed(1)} mm` },
      { label: 'Board thickness under the floor', value: `${design.baseThicknessMm.toFixed(1)} mm` },
      { label: 'Dark stretches made of several ridges', value: `${Math.round(chainedShare * 100)} %`, isWarning: chainedShare > 0.5 },
      { label: 'Surface grid', value: `${design.grid.vertexCountX} × ${design.grid.vertexCountY}, cell ${design.cellMm.toFixed(1)} mm${design.cellMm > settings.terrainCellMm + 0.01 ? ' (coarsened to fit)' : ''}` },
      { label: 'Edge blur, worst ridge', value: `${stats.worstBlurMm.toFixed(1)} mm`, isWarning: stats.worstBlurMm > 15 },
      { label: 'LED must light up to', value: `${maxAngleDeg.toFixed(0)}° off axis`, isWarning: maxAngleDeg > 60 },
      { label: 'Shadow lost in keep-clear circle', value: `${(design.unreachableDarkFraction * 100).toFixed(1)} %`, isWarning: design.unreachableDarkFraction > 0.02 },
      { label: 'LED above highest point', value: `${(ledHeight - design.maxHeightMm).toFixed(1)} mm` },
    ];
  },

  extraFiles(design) {
    const lampFromLeft = -design.bounds.minX, lampFromFront = -design.bounds.minY;
    const lines = [
      'Terrain board: where the lamp goes',
      '',
      `Board footprint: ${design.boardWidthMm.toFixed(1)} x ${design.boardDepthMm.toFixed(1)} mm (x to the right, y away from you, as in the preview).`,
      `Put the LED ${lampFromLeft.toFixed(1)} mm from the left edge and ${lampFromFront.toFixed(1)} mm from the front edge,`,
      `${design.ledHeight.toFixed(1)} mm above the floor level of the board, facing straight down.`,
      `The tallest ridge is ${design.maxHeightMm.toFixed(1)} mm above the floor; the LED must stay above it.`,
      '',
      'Print the board flat on its base. It needs no supports.',
    ];
    return [
      { name: 'terrain-board-lamp-position.txt', content: lines.join('\n') + '\n' },
      { name: 'README.txt', content: terrainReadmeText(design) },
    ];
  },
};

/** Plain-words README for the terrain zip, with the honest limits of what has been checked so far. */
function terrainReadmeText(design) {
  const hasComparison = typeof state !== 'undefined' && state.lastComparison && Number.isFinite(state.lastComparison.match);
  const predictedMatch = hasComparison ? `${Math.round(state.lastComparison.match * 100)} %` : null;
  const lines = [
    'SHADOW ART: terrain board',
    '',
    'Print it (shadow-art.stl), put one LED at the position in terrain-board-lamp-position.txt, and look at the board from straight above: the picture is the shadow on the board itself.',
    ...(predictedMatch ? [`Predicted match with your picture: ${predictedMatch} (computer simulation).`] : []),
    `Board: ${design.boardWidthMm.toFixed(0)} x ${design.boardDepthMm.toFixed(0)} mm, highest point ${design.maxHeightMm.toFixed(1)} mm above the floor.`,
    '',
    'Please read: what is and is not known',
    '  The numbers come from a simulation only. When this was written no terrain board had been printed and photographed yet.',
    '  If your real result is far below the prediction (more than about 10 points), tell the author: that is useful, it tests the model.',
    '  Expect a faint thin lit line at the front of each ridge, most visible in long dark areas.',
    '  Thin line drawings come out weakest. Bold shapes (moon, heart, bird) work best.',
    '  Shadow that falls inside the clear circle around the lamp is lost.',
    '  Hang the lamp at the exact height. A few mm too high costs the most: light then reaches over the ridges.',
    '  Use opaque filament. Light-coloured thin walls can leak light, and a small LED gives a sharper shadow.',
    '',
    'Printing',
    '  Print flat on its base, no supports needed. The file is large (many small triangles): if your slicer is slow, use a larger surface cell in the settings.',
  ];
  return lines.join('\n') + '\n';
}
