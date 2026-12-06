/* Engine: cylinder stencil with ray-aligned cut-outs. */
'use strict';

const PATTERN_SUBSAMPLES_PER_AXIS = 3;
const MAX_STENCIL_COLUMNS = 2000;
const MAX_STENCIL_CELLS = 600000;
const BASE_TOP_CLEARANCE_MM = 0.6;
const BRIDGE_POST_WIDTH_MM = 4;
const BRIDGE_BAR_THICKNESS_MM = 2.4;
const BRIDGE_BAR_CLEARANCE_ABOVE_RIM_MM = 1;
const SKIN_SHADOW_OPACITY = 0.3; // rough guess for thin clear PETG; tune after a test print
const CELL_EMPTY = 0, CELL_SOLID = 1, CELL_SKIN = 2;

const cylinderStencilEngine = {
  id: CYLINDER_ENGINE_ID,
  label: 'Cylinder stencil, ray-aligned cut-outs',
  description: 'A tube stands on the wall around the LED. Every cut-out is traced straight from the LED, so the picture lands on the wall undistorted.',

  plan(settings, target, ledPosition) {
    const ledDistance = settings.ledDistanceMm;
    const tubeRadius = settings.tubeRadiusMm;
    const wallThickness = settings.wallThicknessMm;
    const cellSize = settings.cellSizeMm;
    const pixelsPerMm = target.widthPx / settings.wallImageWidthMm;

    // Shadow that no shade can make (dark parts inside the tube footprint), and how far the dark parts reach.
    let darkPixelCount = 0, unreachableDarkPixelCount = 0, farthestDarkPx = 0;
    const footprintRadiusPx = tubeRadius * pixelsPerMm;
    for (let y = 0; y < target.heightPx; y += 2) {
      for (let x = 0; x < target.widthPx; x += 2) {
        if (!target.darkMask[y * target.widthPx + x]) continue;
        darkPixelCount++;
        const distancePx = Math.hypot(x - ledPosition.xPx, y - ledPosition.yPx);
        if (distancePx < footprintRadiusPx) unreachableDarkPixelCount++;
        if (distancePx > farthestDarkPx) farthestDarkPx = distancePx;
      }
    }
    if (!darkPixelCount) throw new Error('The picture has no dark parts. Try raising the dark threshold, or tick Invert.');
    // The shade only needs to reach as far as the outermost dark part of the picture.
    const pictureRadiusMm = (farthestDarkPx + 3) / pixelsPerMm + cellSize;

    if (tubeRadius >= ledDistance) throw new Error('Tube radius must be smaller than the LED distance from the wall.');
    if (pictureRadiusMm <= tubeRadius * 1.2) throw new Error('The dark parts are all too close to the LED for this tube. Make the picture wider, the tube thinner, or move the LED.');

    const patternTopZ = ledDistance * (1 - tubeRadius / pictureRadiusMm);
    const minimumBaseTopZ = ledDistance * wallThickness / (tubeRadius + wallThickness) + BASE_TOP_CLEARANCE_MM;
    const baseTopZ = Math.max(settings.baseHeightMm, minimumBaseTopZ);
    if (patternTopZ - baseTopZ < 2 * cellSize) throw new Error('No room for a pattern. Lower the base ring, or move the LED further from the wall.');

    const rowCount = Math.max(1, Math.round((patternTopZ - baseTopZ) / cellSize));
    const columnCount = Math.min(MAX_STENCIL_COLUMNS, Math.ceil(2 * Math.PI * tubeRadius / cellSize));
    if (rowCount * columnCount > MAX_STENCIL_CELLS) throw new Error(`That is ${(rowCount * columnCount).toLocaleString()} cells, too fine to build in the browser. Increase the cut-out resolution.`);
    const rowHeight = (patternTopZ - baseTopZ) / rowCount;
    const angleStep = 2 * Math.PI / columnCount;

    // 1. Sample the picture through every stencil cell (supersampled).
    const cells = new Uint8Array(rowCount * columnCount);
    const subsamples = PATTERN_SUBSAMPLES_PER_AXIS;
    const darkVotesNeeded = requiredDarkVotes(subsamples * subsamples, settings.shadowBias);
    for (let row = 0; row < rowCount; row++) {
      for (let column = 0; column < columnCount; column++) {
        let darkVotes = 0;
        for (let subRow = 0; subRow < subsamples; subRow++) {
          const z = baseTopZ + (row + (subRow + 0.5) / subsamples) * rowHeight;
          const projectionScale = ledDistance / (ledDistance - z);
          for (let subColumn = 0; subColumn < subsamples; subColumn++) {
            const angle = (column + (subColumn + 0.5) / subsamples) * angleStep;
            const wallX = tubeRadius * Math.cos(angle) * projectionScale;
            const wallY = tubeRadius * Math.sin(angle) * projectionScale;
            if (isTargetDarkAt(target, ledPosition.xPx + wallX * pixelsPerMm, ledPosition.yPx - wallY * pixelsPerMm)) darkVotes++;
          }
        }
        cells[row * columnCount + column] = darkVotes >= darkVotesNeeded ? CELL_SOLID : CELL_EMPTY;
      }
    }

    // 2. The top rim (and LED bridge) must be held by solid cells reaching down to the base ring.
    //    If nothing holds it, add a few thin ribs where the stencil is already mostly solid.
    let supportRibCount = 0;
    if (settings.islandMode !== 'skin' && !isTopRowConnectedToBase(cells, rowCount, columnCount)) {
      supportRibCount = settings.supportRibCount;
      addSupportRibs(cells, rowCount, columnCount, supportRibCount, Math.max(1, Math.round(settings.supportRibWidthMm / (2 * Math.PI * tubeRadius / columnCount))));
    }

    // 3. Find solid cells not connected to the base ring or the (now held) top rim.
    const islandMask = findFloatingIslands(cells, rowCount, columnCount);
    let islandCellCount = 0;
    for (let index = 0; index < islandMask.length; index++) islandCellCount += islandMask[index];
    const islandCount = countConnectedRegions(islandMask, rowCount, columnCount);
    if (settings.islandMode === 'remove') {
      for (let index = 0; index < cells.length; index++) if (islandMask[index]) cells[index] = CELL_EMPTY;
    } else if (settings.islandMode === 'skin') {
      for (let index = 0; index < cells.length; index++) if (cells[index] === CELL_EMPTY) cells[index] = CELL_SKIN;
    }

    const rimTopZ = patternTopZ + settings.rimHeightMm;
    const bridge = settings.includeLedBridge ? (() => {
      const barBottomZ = Math.max(ledDistance + settings.ledBodyHeightMm, rimTopZ + BRIDGE_BAR_CLEARANCE_ABOVE_RIM_MM);
      return { barBottomZ, barTopZ: barBottomZ + BRIDGE_BAR_THICKNESS_MM };
    })() : null;

    return {
      engine: this, settings, ledPosition, pixelsPerMm,
      ledDistance, tubeRadius, wallThickness, skinThickness: settings.skinThicknessMm,
      rowCount, columnCount, rowHeight, angleStep, cells, islandMask: settings.islandMode === 'show' ? islandMask : null,
      islandCount, islandCellCount, supportRibCount, baseTopZ, patternTopZ, rimTopZ, bridge, pictureRadiusMm,
      unreachableDarkFraction: darkPixelCount ? unreachableDarkPixelCount / darkPixelCount : 0,
      baseShadowRadiusMm: tubeRadius * ledDistance / (ledDistance - baseTopZ),
      viewRadiusMm: tubeRadius * 3, totalHeightMm: bridge ? bridge.barTopZ : rimTopZ,
    };
  },

  /** Is the ray from an LED sample to a wall point blocked? Checks the inner and outer tube surfaces. */
  shadowCoverageAt(design, wallX, wallY, ledOffsetX, ledOffsetY) {
    const { ledDistance, tubeRadius, wallThickness } = design;
    const innerHit = intersectRayWithTube(ledOffsetX, ledOffsetY, ledDistance, wallX, wallY, tubeRadius);
    if (!innerHit) return 0; // wall point lies inside the tube footprint: lit by direct light
    const innerCoverage = tubeBlockingAt(design, innerHit.angle, innerHit.z, innerHit.z, true);
    if (innerCoverage >= 1) return 1;
    const outerRadius = tubeRadius + wallThickness;
    const outerHit = intersectRayWithTube(ledOffsetX, ledOffsetY, ledDistance, wallX, wallY, outerRadius);
    if (!outerHit) return innerCoverage;
    const equivalentInnerZ = ledDistance + (outerHit.z - ledDistance) * tubeRadius / outerRadius;
    return Math.max(innerCoverage, tubeBlockingAt(design, outerHit.angle, equivalentInnerZ, outerHit.z, false));
  },

  buildTriangles(design) {
    const { ledDistance, tubeRadius, wallThickness, skinThickness, rowCount, columnCount, rowHeight, baseTopZ, rimTopZ, cells, angleStep } = design;
    const extendedRowCount = rowCount + 2;          // row 0 = base ring, last row = top rim
    const lastBoundary = extendedRowCount;          // boundaries 0..extendedRowCount
    const cosines = new Float64Array(columnCount + 1), sines = new Float64Array(columnCount + 1);
    for (let column = 0; column <= columnCount; column++) {
      cosines[column] = Math.cos((column % columnCount) * angleStep);
      sines[column] = Math.sin((column % columnCount) * angleStep);
    }
    // Node on boundary b, column c, at distance rho from the axis. Pattern boundaries follow LED rays.
    const nodePoint = (boundary, column, rho) => {
      let z;
      if (boundary === 0) z = 0;
      else if (boundary === lastBoundary) z = rimTopZ;
      else z = ledDistance + (baseTopZ + (boundary - 1) * rowHeight - ledDistance) * rho / tubeRadius;
      return [rho * cosines[column], rho * sines[column], z];
    };
    const thicknessOf = (column, extendedRow) => {
      if (extendedRow < 0 || extendedRow >= extendedRowCount) return 0;
      if (extendedRow === 0 || extendedRow === extendedRowCount - 1) return wallThickness;
      const state = cells[(extendedRow - 1) * columnCount + ((column + columnCount) % columnCount)];
      return state === CELL_SOLID ? wallThickness : state === CELL_SKIN ? skinThickness : 0;
    };
    const cellCenter = (column, extendedRow, innerOffset, outerOffset) => {
      const rho = tubeRadius + (innerOffset + outerOffset) / 2;
      const corners = [nodePoint(extendedRow, column, rho), nodePoint(extendedRow, column + 1, rho), nodePoint(extendedRow + 1, column + 1, rho), nodePoint(extendedRow + 1, column, rho)];
      return [0, 1, 2].map((axis) => corners.reduce((sum, point) => sum + point[axis], 0) / 4);
    };

    const triangles = new TriangleBuffer();
    for (let extendedRow = 0; extendedRow < extendedRowCount; extendedRow++) {
      for (let column = 0; column < columnCount; column++) {
        const thickness = thicknessOf(column, extendedRow);
        if (thickness <= 0) continue;
        const inside = cellCenter(column, extendedRow, 0, thickness);
        for (const rho of [tubeRadius, tubeRadius + thickness]) {
          triangles.pushQuadFacingAwayFrom(nodePoint(extendedRow, column, rho), nodePoint(extendedRow, column + 1, rho), nodePoint(extendedRow + 1, column + 1, rho), nodePoint(extendedRow + 1, column, rho), inside);
        }
        // Side walls where the neighbour is thinner (or missing).
        const sideNeighbours = [
          { thickness: thicknessOf(column - 1, extendedRow), edge: (rho) => [nodePoint(extendedRow, column, rho), nodePoint(extendedRow + 1, column, rho)] },
          { thickness: thicknessOf(column + 1, extendedRow), edge: (rho) => [nodePoint(extendedRow, column + 1, rho), nodePoint(extendedRow + 1, column + 1, rho)] },
          { thickness: thicknessOf(column, extendedRow - 1), edge: (rho) => [nodePoint(extendedRow, column, rho), nodePoint(extendedRow, column + 1, rho)] },
          { thickness: thicknessOf(column, extendedRow + 1), edge: (rho) => [nodePoint(extendedRow + 1, column, rho), nodePoint(extendedRow + 1, column + 1, rho)] },
        ];
        for (const neighbour of sideNeighbours) {
          if (neighbour.thickness >= thickness) continue;
          const [innerA, innerB] = neighbour.edge(tubeRadius + neighbour.thickness);
          const [outerA, outerB] = neighbour.edge(tubeRadius + thickness);
          triangles.pushQuadFacingAwayFrom(innerA, innerB, outerB, outerA, cellCenter(column, extendedRow, neighbour.thickness, thickness));
        }
      }
    }

    if (design.bridge) {
      const halfPost = BRIDGE_POST_WIDTH_MM / 2;
      const outerRadius = tubeRadius + wallThickness;
      const postBottomZ = rimTopZ - Math.min(1, design.settings.rimHeightMm / 2);
      triangles.pushBox(tubeRadius, -halfPost, postBottomZ, outerRadius, halfPost, design.bridge.barTopZ);
      triangles.pushBox(-outerRadius, -halfPost, postBottomZ, -tubeRadius, halfPost, design.bridge.barTopZ);
      triangles.pushBox(-outerRadius, -halfPost, design.bridge.barBottomZ, outerRadius, halfPost, design.bridge.barTopZ);
    }
    return triangles.toFloat32Array();
  },

  mapInfo: {
    title: 'Unrolled stencil',
    caption: 'The tube wall cut open and laid flat: the wall end at the bottom, the open end at the top.',
    legendHtml: '<span><i style="background:#26272b"></i>solid</span><span><i style="background:#9a958c"></i>thin backing skin</span><span><i style="background:#e0473a"></i>floating island (would fall out)</span><span><i style="background:#e9dfcd;border:1px solid #bbb"></i>cut-out</span>',
  },
  viewNote: 'Drag to orbit, scroll to zoom. The amber dot is the LED; the flat plane is the wall. The tube stands on its wall side, so it prints upright with no supports.',
  targetLegendHtml: '<span><i style="background:#26242a"></i>wanted shadow</span><span><i style="background:#ffb54a"></i>LED</span><span>Dashed: tube footprint and base-ring shadow</span>',
  previewFacts(design) { return `tube ${(2 * (design.tubeRadius + design.wallThickness)).toFixed(0)} × ${design.totalHeightMm.toFixed(0)} mm`; },
  meshColor: 0xd8d2c6,
  limitsHtml: `
      <li><b>Use a tiny, bright light.</b> The sharpness depends on how small the light source is. The "edge blur" figure above is how soft the shadow edges get at the outer edge of the picture with your LED size.</li>
      <li><b>The LED must light the wall at a wide angle.</b> Light runs from the LED back toward the wall. A plain SMD LED (about 120°) misses the outer edges of a large picture, so use a wide-angle or omnidirectional emitter that faces the wall. The optional bridge holds it there.</li>
      <li><b>The outer edges come out dim.</b> Light falls off with distance and angle. Tick "realistic brightness" to see it.</li>
      <li><b>The dark ring around the outside is the top rim's shadow.</b> It frames the picture. A lower rim makes the ring thinner.</li>
      <li><b>Nothing can cast shadow inside the tube's own footprint.</b> The base ring also always casts a thin dark ring around the tube.</li>
      <li><b>Islands fall out.</b> Enclosed shapes, like the inside of an "O", hang in mid-air. You can remove them, or add a thin backing skin and print the shade in clear PETG.</li>
      <li><b>The top rim has to be held up.</b> If no part of the picture connects it to the base, the tool adds a few thin ribs. Each one casts a thin line pointing away from the lamp, and they go where the picture is already dark so they show least.</li>
      <li><b>The cut-out walls follow the light rays</b>, so the wall thickness doesn't narrow the holes.</li>
  `,

  drawWallOverlay(design, context, markerScale) {
    const { xPx, yPx } = design.ledPosition;
    context.save(); context.setLineDash([6 * markerScale, 5 * markerScale]); context.lineWidth = 1.5 * markerScale;
    context.strokeStyle = 'rgba(255,181,74,0.95)';
    context.beginPath(); context.arc(xPx, yPx, design.tubeRadius * design.pixelsPerMm, 0, 2 * Math.PI); context.stroke();
    context.strokeStyle = 'rgba(255,181,74,0.55)';
    context.beginPath(); context.arc(xPx, yPx, design.baseShadowRadiusMm * design.pixelsPerMm, 0, 2 * Math.PI); context.stroke();
    context.restore();
  },

  extraFiles() { return []; },

  drawMap(design, canvas) {
    canvas.style.objectFit = 'fill'; canvas.style.imageRendering = 'pixelated';
    const { rowCount, columnCount, cells, islandMask } = design;
    canvas.width = columnCount; canvas.height = rowCount;
    const context = canvas.getContext('2d');
    const image = context.createImageData(columnCount, rowCount);
    const colours = { [CELL_EMPTY]: [233, 223, 205], [CELL_SOLID]: [38, 39, 43], [CELL_SKIN]: [154, 149, 140] };
    for (let row = 0; row < rowCount; row++) {
      const canvasRow = rowCount - 1 - row; // wall end at the bottom
      for (let column = 0; column < columnCount; column++) {
        const index = row * columnCount + column;
        const rgb = islandMask && islandMask[index] ? [224, 71, 58] : colours[cells[index]];
        const offset = (canvasRow * columnCount + column) * 4;
        image.data[offset] = rgb[0]; image.data[offset + 1] = rgb[1]; image.data[offset + 2] = rgb[2]; image.data[offset + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  },

  summarize(design) {
    const { settings, tubeRadius, wallThickness, pictureRadiusMm, ledDistance } = design;
    const totalHeight = design.bridge ? design.bridge.barTopZ : design.rimTopZ;
    const edgeBlurMm = settings.ledEmitterSizeMm * (pictureRadiusMm - tubeRadius) / tubeRadius;
    const maxAngleDeg = Math.atan2(pictureRadiusMm, ledDistance) * 180 / Math.PI;
    return [
      { label: 'Shade height', value: `${totalHeight.toFixed(1)} mm` },
      { label: 'Outer diameter', value: `${(2 * (tubeRadius + wallThickness)).toFixed(1)} mm` },
      { label: 'Stencil grid', value: `${design.columnCount} × ${design.rowCount}` },
      { label: 'Edge blur at picture corner', value: `${edgeBlurMm.toFixed(1)} mm`, isWarning: edgeBlurMm > 15 },
      { label: 'LED must light up to', value: `${maxAngleDeg.toFixed(0)}° off axis`, isWarning: maxAngleDeg > 60 },
      { label: 'Floating islands', value: settings.islandMode === 'remove' ? `${design.islandCount} removed` : settings.islandMode === 'skin' ? 'held by skin' : `${design.islandCount}`, isWarning: settings.islandMode === 'show' && design.islandCount > 0 },
      { label: 'Support ribs added', value: design.supportRibCount ? `${design.supportRibCount} (thin lines in shadow)` : 'none needed' },
      { label: 'Shadow lost inside tube', value: `${(design.unreachableDarkFraction * 100).toFixed(1)} %`, isWarning: design.unreachableDarkFraction > 0.02 },
      { label: 'Base ring shadow radius', value: `${design.baseShadowRadiusMm.toFixed(0)} mm` },
    ];
  },
};

/** Ray from LED sample (offsetX, offsetY, ledDistance) to wall point (wallX, wallY, 0) vs. tube of given radius. */
function intersectRayWithTube(offsetX, offsetY, ledDistance, wallX, wallY, radius) {
  const directionX = wallX - offsetX, directionY = wallY - offsetY;
  const a = directionX * directionX + directionY * directionY;
  if (a < 1e-12) return null;
  const b = 2 * (offsetX * directionX + offsetY * directionY);
  const c = offsetX * offsetX + offsetY * offsetY - radius * radius;
  const t = (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
  if (!(t < 1)) return null; // reaches the wall before the tube
  let angle = Math.atan2(offsetY + t * directionY, offsetX + t * directionX);
  if (angle < 0) angle += 2 * Math.PI;
  return { angle, z: ledDistance * (1 - t) };
}

/** How much the tube blocks at a given angle and (inner-equivalent) height. */
function tubeBlockingAt(design, angle, innerEquivalentZ, actualZ, isInnerSurface) {
  if (innerEquivalentZ < design.baseTopZ) return 1;
  if (innerEquivalentZ >= design.patternTopZ) return actualZ <= design.rimTopZ ? 1 : 0;
  const row = Math.min(design.rowCount - 1, Math.floor((innerEquivalentZ - design.baseTopZ) / design.rowHeight));
  const column = Math.floor(angle / design.angleStep) % design.columnCount;
  const state = design.cells[row * design.columnCount + column];
  if (state === CELL_SOLID) return 1;
  if (state === CELL_SKIN && isInnerSurface) return SKIN_SHADOW_OPACITY;
  return 0;
}

/** Flood fill over solid cells (4-neighbour, wrapping around the tube) from the given seed rows. */
function floodSolidCells(cells, rowCount, columnCount, seedRows) {
  const reached = new Uint8Array(cells.length);
  const queue = new Int32Array(cells.length);
  let head = 0, tail = 0;
  const visit = (index) => { if (!reached[index] && cells[index] === CELL_SOLID) { reached[index] = 1; queue[tail++] = index; } };
  for (const seedRow of seedRows) for (let column = 0; column < columnCount; column++) visit(seedRow * columnCount + column);
  while (head < tail) {
    const index = queue[head++];
    const row = Math.floor(index / columnCount), column = index % columnCount;
    visit(row * columnCount + (column + 1) % columnCount);
    visit(row * columnCount + (column - 1 + columnCount) % columnCount);
    if (row > 0) visit(index - columnCount);
    if (row < rowCount - 1) visit(index + columnCount);
  }
  return reached;
}

function isTopRowConnectedToBase(cells, rowCount, columnCount) {
  const reached = floodSolidCells(cells, rowCount, columnCount, [0]);
  const topRowStart = (rowCount - 1) * columnCount;
  for (let column = 0; column < columnCount; column++) if (reached[topRowStart + column]) return true;
  return false;
}

/** Adds evenly spread vertical ribs, each placed in its sector where the stencil is already most solid (least visible). */
function addSupportRibs(cells, rowCount, columnCount, ribCount, ribWidthColumns) {
  for (let rib = 0; rib < ribCount; rib++) {
    const sectorStart = Math.floor(rib * columnCount / ribCount), sectorEnd = Math.floor((rib + 1) * columnCount / ribCount);
    let bestColumn = sectorStart, bestSolidCount = -1;
    for (let column = sectorStart; column < sectorEnd; column++) {
      let solidCount = 0;
      for (let offset = 0; offset < ribWidthColumns; offset++) {
        const ribColumn = (column + offset) % columnCount;
        for (let row = 0; row < rowCount; row++) solidCount += cells[row * columnCount + ribColumn] === CELL_SOLID ? 1 : 0;
      }
      if (solidCount > bestSolidCount) { bestSolidCount = solidCount; bestColumn = column; }
    }
    for (let offset = 0; offset < ribWidthColumns; offset++) {
      const ribColumn = (bestColumn + offset) % columnCount;
      for (let row = 0; row < rowCount; row++) cells[row * columnCount + ribColumn] = CELL_SOLID;
    }
  }
}

/** Marks solid cells that are not connected to the base ring or (if it is held) the top rim. */
function findFloatingIslands(cells, rowCount, columnCount) {
  const reached = floodSolidCells(cells, rowCount, columnCount, [0, rowCount - 1]);
  const islands = new Uint8Array(cells.length);
  for (let index = 0; index < cells.length; index++) islands[index] = cells[index] === CELL_SOLID && !reached[index] ? 1 : 0;
  return islands;
}

function countConnectedRegions(mask, rowCount, columnCount) {
  const seen = new Uint8Array(mask.length);
  const stack = new Int32Array(mask.length);
  let regionCount = 0;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    regionCount++;
    let top = 0; stack[top++] = start; seen[start] = 1;
    while (top > 0) {
      const index = stack[--top];
      const row = Math.floor(index / columnCount), column = index % columnCount;
      const neighbours = [row * columnCount + (column + 1) % columnCount, row * columnCount + (column - 1 + columnCount) % columnCount];
      if (row > 0) neighbours.push(index - columnCount);
      if (row < rowCount - 1) neighbours.push(index + columnCount);
      for (const next of neighbours) if (mask[next] && !seen[next]) { seen[next] = 1; stack[top++] = next; }
    }
  }
  return regionCount;
}

