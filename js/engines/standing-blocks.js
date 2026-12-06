/* Engine: rectangular blocks standing on the ground around a lamp that hangs above them.
 *
 * Physics in one line: a block standing on the ground throws a shadow that starts at its
 * foot and runs straight away from the lamp; its height decides how far the shadow reaches.
 * So for every thin wedge around the lamp we walk outward, find each dark stretch of the
 * picture, stand a block at the inner end of the stretch and make it just tall enough for
 * its shadow to end where the stretch ends:
 *     shadowEnd = backRadius * ledHeight / (ledHeight - blockHeight)
 *  => blockHeight = ledHeight * (1 - backRadius / shadowEnd)
 * Each block is turned to face the lamp. Blocks are sized to their wedge, so blocks further
 * out are wider.
 */
'use strict';

const RADIAL_SAMPLE_STEP_MM = 0.5;
const SUB_RAYS_PER_SECTOR = 3;
const RUN_MERGE_GAP_MM = 1;
const LED_CLEARANCE_ABOVE_BLOCKS_MM = 5;
const MAX_BLOCKS_PER_RUN = 20;
const SMALLEST_USEFUL_DEPTH_MM = 0.2;
const GROUND_PLATE_MARGIN_MM = 5;
const GROUND_PLATE_SEGMENTS = 96;
const BLOCK_SINK_INTO_PLATE_MM = 0.2;
const PRINT_BED_WARNING_MM = 250;
const THIN_BLOCK_WARNING_MM = 1.2;
const NEIGHBOUR_SECTORS_TO_CHECK = 2;
const MAP_CANVAS_WIDTH_PX = 900;
const BLOCK_SHORT_RGB = [232, 204, 156];
const BLOCK_TALL_RGB = [112, 66, 32];

const standingBlocksEngine = {
  id: BLOCKS_ENGINE_ID,
  label: 'Standing blocks around the lamp',
  description: 'Blocks stand on the ground around a lamp that hangs above them, each turned to face it. A block\'s shadow starts at its foot; its height sets how far the shadow reaches.',
  mapInfo: {
    title: 'Block layout from above',
    caption: 'Where each block stands, with the wanted shadow faintly behind. Colour shows height. The download includes this as a 1:1 SVG placement template and a CSV cut list.',
    legendHtml: `<span><i style="width:48px;background:linear-gradient(90deg,rgb(${BLOCK_SHORT_RGB}),rgb(${BLOCK_TALL_RGB}))"></i>short to tall block</span><span><i style="background:#d6cdbd"></i>wanted shadow</span><span><i style="background:#ffb54a"></i>lamp</span>`,
  },
  viewNote: 'Drag to orbit, scroll to zoom. The amber dot is the LED hanging above the blocks; the flat plane is the ground the shadow falls on.',
  targetLegendHtml: '<span><i style="background:#26242a"></i>wanted shadow</span><span><i style="background:#c8a06a"></i>block footprints</span><span><i style="background:#ffb54a"></i>lamp</span><span>Dashed: keep-clear circle</span>',
  meshColor: 0xc8a06a,
  limitsHtml: `
    <li><b>Every shadow starts at the foot of a block.</b> A standing block can only throw shadow outward, away from the lamp. So the blocks sit at the inner edge of each dark part, spread across the picture area, and their shadows stream outward. The blocks are part of the picture.</li>
    <li><b>Shadows are wedges pointing away from the lamp</b>, like on a sundial. "Blocks around the circle" sets how fine the detail is across them.</li>
    <li><b>Long shadows need tall blocks.</b> When the tallest allowed block can't reach, the tool stands another block where the first shadow ends.</li>
    <li><b>Hang the LED above the blocks, facing down.</b> Anything above the LED casts no shadow, so hold it with an arm or arch from above. The LED must light very wide angles; see "LED must light up to".</li>
    <li><b>A big picture means a big board.</b> If the ground plate is bigger than your printer bed, untick it and print the blocks loose. Then glue them down using the 1:1 SVG template, or cut real wooden blocks from the CSV list.</li>
    <li><b>Thin blocks near the lamp are fragile.</b> Fewer blocks around the circle, or a bigger keep-clear circle, makes them thicker.</li>`,

  plan(settings, target, ledPosition) {
    const ledHeight = settings.ledDistanceMm;
    const pixelsPerMm = target.widthPx / settings.wallImageWidthMm;
    const sectorCount = Math.max(3, Math.round(settings.blockSectorCount));
    const sectorAngle = 2 * Math.PI / sectorCount;
    const keepOutRadius = Math.max(0, settings.lampKeepOutRadiusMm);
    const minBlockHeight = settings.minBlockHeightMm;
    const maxBlockHeight = Math.min(settings.maxBlockHeightMm, ledHeight - LED_CLEARANCE_ABOVE_BLOCKS_MM);
    if (maxBlockHeight <= minBlockHeight) throw new Error('The LED hangs too low for these blocks. Raise the LED or allow shorter blocks.');

    const pictureRadiusMm = Math.max(...[[0, 0], [target.widthPx, 0], [0, target.heightPx], [target.widthPx, target.heightPx]]
      .map(([x, y]) => Math.hypot(x - ledPosition.xPx, y - ledPosition.yPx) / pixelsPerMm));

    let darkPixelCount = 0, unreachableDarkPixelCount = 0;
    const keepOutRadiusPx = keepOutRadius * pixelsPerMm;
    for (let y = 0; y < target.heightPx; y += 2) {
      for (let x = 0; x < target.widthPx; x += 2) {
        if (!target.darkMask[y * target.widthPx + x]) continue;
        darkPixelCount++;
        if (Math.hypot(x - ledPosition.xPx, y - ledPosition.yPx) < keepOutRadiusPx) unreachableDarkPixelCount++;
      }
    }
    if (!darkPixelCount) throw new Error('The picture has no dark parts. Try raising the dark threshold, or tick Invert.');

    const sampleCount = Math.ceil((pictureRadiusMm - keepOutRadius) / RADIAL_SAMPLE_STEP_MM);
    if (sampleCount < 2) throw new Error('The keep-clear circle covers the whole picture. Make it smaller.');

    const blocks = [];
    const blocksBySector = Array.from({ length: sectorCount }, () => []);
    const profile = new Uint8Array(sampleCount);
    let chainedRunCount = 0;
    for (let sector = 0; sector < sectorCount; sector++) {
      for (let sample = 0; sample < sampleCount; sample++) {
        const radius = keepOutRadius + (sample + 0.5) * RADIAL_SAMPLE_STEP_MM;
        let darkVotes = 0;
        for (let subRay = 0; subRay < SUB_RAYS_PER_SECTOR; subRay++) {
          const angle = (sector + (subRay + 0.5) / SUB_RAYS_PER_SECTOR) * sectorAngle;
          if (isTargetDarkAt(target, ledPosition.xPx + radius * Math.cos(angle) * pixelsPerMm, ledPosition.yPx - radius * Math.sin(angle) * pixelsPerMm)) darkVotes++;
        }
        profile[sample] = darkVotes * 2 > SUB_RAYS_PER_SECTOR ? 1 : 0;
      }
      for (const run of findDarkRuns(profile, keepOutRadius, RADIAL_SAMPLE_STEP_MM, RUN_MERGE_GAP_MM, settings.minShadowLengthMm)) {
        const placed = placeBlocksAlongRun(run, sector, sectorAngle, settings.blockDepthMm, ledHeight, minBlockHeight, maxBlockHeight);
        if (placed.length > 1) chainedRunCount++;
        for (const block of placed) { block.index = blocks.length + 1; blocks.push(block); blocksBySector[sector].push(block); }
      }
    }
    if (!blocks.length) throw new Error('No blocks were needed. Is the dark part inside the keep-clear circle?');

    const outermostCornerRadius = Math.max(...blocks.map((block) => Math.max(...block.footprint.map(([x, y]) => Math.hypot(x, y)))));
    const groundPlate = settings.includeGroundPlate ? { radius: outermostCornerRadius + GROUND_PLATE_MARGIN_MM, thickness: settings.groundPlateThicknessMm } : null;
    const tallestBlock = Math.max(...blocks.map((block) => block.height));

    return {
      engine: this, settings, ledPosition, pixelsPerMm, ledHeight, sectorCount, sectorAngle, keepOutRadius,
      blocks, blocksBySector, chainedRunCount, groundPlate, pictureRadiusMm, tallestBlock,
      target, targetWidthPx: target.widthPx, targetHeightPx: target.heightPx,
      minBlockHeightUsed: Math.min(...blocks.map((block) => block.height)),
      thinnestBlock: Math.min(...blocks.map((block) => block.width)),
      edgeBlurMm: Math.max(...blocks.map((block) => settings.ledEmitterSizeMm * (block.shadowEnd - block.backRadius) / block.backRadius)),
      unreachableDarkFraction: unreachableDarkPixelCount / darkPixelCount,
      viewRadiusMm: (groundPlate ? groundPlate.radius : outermostCornerRadius) + 10,
      totalHeightMm: tallestBlock,
      groundPlaneZ: groundPlate ? -groundPlate.thickness : 0,
    };
  },

  shadowCoverageAt(design, wallX, wallY, ledOffsetX, ledOffsetY) {
    let angle = Math.atan2(wallY, wallX);
    if (angle < 0) angle += 2 * Math.PI;
    const sector = Math.floor(angle / design.sectorAngle) % design.sectorCount;
    for (let offset = -NEIGHBOUR_SECTORS_TO_CHECK; offset <= NEIGHBOUR_SECTORS_TO_CHECK; offset++) {
      const sectorBlocks = design.blocksBySector[(sector + offset + design.sectorCount) % design.sectorCount];
      for (const block of sectorBlocks) {
        if (doesRayHitBlock(block, ledOffsetX, ledOffsetY, design.ledHeight, wallX, wallY)) return 1;
      }
    }
    return 0;
  },

  buildTriangles(design) {
    const triangles = new TriangleBuffer();
    const blockBottomZ = design.groundPlate ? -Math.min(BLOCK_SINK_INTO_PLATE_MM, design.groundPlate.thickness / 2) : 0;
    for (const block of design.blocks) triangles.pushPrism(block.footprint, blockBottomZ, block.height);
    if (design.groundPlate) {
      const outline = Array.from({ length: GROUND_PLATE_SEGMENTS }, (_, index) => {
        const angle = index * 2 * Math.PI / GROUND_PLATE_SEGMENTS;
        return [design.groundPlate.radius * Math.cos(angle), design.groundPlate.radius * Math.sin(angle)];
      });
      triangles.pushPrism(outline, -design.groundPlate.thickness, 0);
    }
    return triangles.toFloat32Array();
  },

  drawWallOverlay(design, context, markerScale, view) {
    const toCanvas = ([x, y]) => [design.ledPosition.xPx + x * design.pixelsPerMm, design.ledPosition.yPx - y * design.pixelsPerMm];
    context.save();
    context.setLineDash([6 * markerScale, 5 * markerScale]); context.lineWidth = 1.5 * markerScale;
    context.strokeStyle = 'rgba(255,181,74,0.95)';
    context.beginPath(); context.arc(design.ledPosition.xPx, design.ledPosition.yPx, design.keepOutRadius * design.pixelsPerMm, 0, 2 * Math.PI); context.stroke();
    context.setLineDash([]);
    context.lineWidth = Math.max(0.5, 0.8 * markerScale);
    for (const block of design.blocks) {
      context.beginPath();
      block.footprint.map(toCanvas).forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
      context.closePath();
      if (view !== 'diff') { context.fillStyle = blockColour(block.height, design, view === 'shadow' ? 0.95 : 0.8); context.fill(); }
      context.strokeStyle = view === 'diff' ? 'rgba(90,52,20,0.9)' : 'rgba(60,34,12,0.7)';
      context.stroke();
    }
    context.restore();
  },

  drawMap(design, canvas) {
    canvas.style.objectFit = 'contain'; canvas.style.imageRendering = 'auto';
    const scale = MAP_CANVAS_WIDTH_PX / design.targetWidthPx;
    canvas.width = MAP_CANVAS_WIDTH_PX; canvas.height = Math.round(design.targetHeightPx * scale);
    const context = canvas.getContext('2d');
    context.fillStyle = `rgb(${WALL_LIT_RGB})`; context.fillRect(0, 0, canvas.width, canvas.height);
    const target = design.target;
    {
      const faint = document.createElement('canvas');
      faint.width = target.widthPx; faint.height = target.heightPx;
      const faintContext = faint.getContext('2d');
      const image = faintContext.createImageData(target.widthPx, target.heightPx);
      for (let index = 0; index < target.darkMask.length; index++) if (target.darkMask[index]) image.data.set([214, 205, 189, 255], index * 4);
      faintContext.putImageData(image, 0, 0);
      context.drawImage(faint, 0, 0, canvas.width, canvas.height);
    }
    const toCanvas = ([x, y]) => [(design.ledPosition.xPx + x * design.pixelsPerMm) * scale, (design.ledPosition.yPx - y * design.pixelsPerMm) * scale];
    context.lineWidth = 0.6;
    for (const block of design.blocks) {
      context.beginPath();
      block.footprint.map(toCanvas).forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
      context.closePath();
      context.fillStyle = blockColour(block.height, design, 1); context.fill();
      context.strokeStyle = 'rgba(50,28,10,0.6)'; context.stroke();
    }
    const [lampX, lampY] = toCanvas([0, 0]);
    context.fillStyle = '#ffb54a'; context.strokeStyle = '#1b1300'; context.lineWidth = 1.5;
    context.beginPath(); context.arc(lampX, lampY, 6, 0, 2 * Math.PI); context.fill(); context.stroke();
  },

  summarize(design) {
    const { settings, pictureRadiusMm, ledHeight } = design;
    const maxAngleDeg = Math.atan2(pictureRadiusMm, ledHeight) * 180 / Math.PI;
    const rows = [
      { label: 'Blocks', value: design.blocks.length.toLocaleString() },
      { label: 'Tallest block', value: `${design.tallestBlock.toFixed(1)} mm` },
      { label: 'Shortest block', value: `${design.minBlockHeightUsed.toFixed(1)} mm` },
      { label: 'Thinnest block', value: `${design.thinnestBlock.toFixed(1)} mm`, isWarning: design.thinnestBlock < THIN_BLOCK_WARNING_MM },
      { label: 'Stacked runs (chained blocks)', value: String(design.chainedRunCount) },
      { label: 'Edge blur, worst block', value: `${design.edgeBlurMm.toFixed(1)} mm`, isWarning: design.edgeBlurMm > 15 },
      { label: 'LED must light up to', value: `${maxAngleDeg.toFixed(0)}° off axis`, isWarning: maxAngleDeg > 60 },
      { label: 'Shadow lost in keep-clear circle', value: `${(design.unreachableDarkFraction * 100).toFixed(1)} %`, isWarning: design.unreachableDarkFraction > 0.02 },
    ];
    if (design.groundPlate) {
      const diameter = 2 * design.groundPlate.radius;
      rows.push({ label: 'Ground plate diameter', value: `${diameter.toFixed(0)} mm`, isWarning: diameter > PRINT_BED_WARNING_MM });
    }
    rows.push({ label: 'LED above tallest block', value: `${(ledHeight - design.tallestBlock).toFixed(1)} mm` });
    return rows;
  },

  extraFiles(design) {
    const csvHeader = 'block,center_x_mm,center_y_mm,facing_angle_deg,depth_mm,width_mm,height_mm,distance_from_lamp_mm';
    const csvRows = design.blocks.map((block) => [block.index, block.centerX.toFixed(2), block.centerY.toFixed(2), (block.centerAngle * 180 / Math.PI).toFixed(2), block.depth.toFixed(2), block.width.toFixed(2), block.height.toFixed(2), block.footRadius.toFixed(2)].join(','));
    return [
      { name: 'blocks.csv', content: [csvHeader, ...csvRows].join('\n') + '\n' },
      { name: 'placement-template-1to1.svg', content: buildPlacementTemplateSvg(design) },
    ];
  },
};

/** Contiguous dark stretches along one ray, as [startMm, endMm], with small gaps merged and tiny bits dropped. */
function findDarkRuns(profile, startRadius, stepMm, mergeGapMm, minimumLengthMm) {
  const rawRuns = [];
  let runStartIndex = -1;
  for (let index = 0; index <= profile.length; index++) {
    const isDark = index < profile.length && profile[index] === 1;
    if (isDark && runStartIndex < 0) runStartIndex = index;
    if (!isDark && runStartIndex >= 0) { rawRuns.push([startRadius + runStartIndex * stepMm, startRadius + index * stepMm]); runStartIndex = -1; }
  }
  const mergedRuns = [];
  for (const run of rawRuns) {
    const previous = mergedRuns[mergedRuns.length - 1];
    if (previous && run[0] - previous[1] < mergeGapMm) previous[1] = run[1];
    else mergedRuns.push([...run]);
  }
  return mergedRuns.filter(([start, end]) => end - start >= minimumLengthMm);
}

/** Stands one block at the inner end of a dark stretch; chains more blocks if one cannot reach. */
function placeBlocksAlongRun([runStart, shadowEnd], sector, sectorAngle, blockDepth, ledHeight, minBlockHeight, maxBlockHeight) {
  const placed = [];
  const centerAngle = (sector + 0.5) * sectorAngle;
  const cosine = Math.cos(centerAngle), sine = Math.sin(centerAngle);
  let footRadius = runStart;
  for (let attempt = 0; attempt < MAX_BLOCKS_PER_RUN; attempt++) {
    const depth = Math.min(blockDepth, shadowEnd - footRadius);
    if (depth < SMALLEST_USEFUL_DEPTH_MM) break;
    const backRadius = footRadius + depth;
    const neededHeight = ledHeight * (1 - backRadius / shadowEnd);
    const height = Math.min(maxBlockHeight, Math.max(minBlockHeight, neededHeight));
    const reach = backRadius * ledHeight / (ledHeight - height);
    const width = 2 * backRadius * Math.tan(sectorAngle / 2); // matches the wedge at the back so neighbours leave no light gaps
    const centerRadius = footRadius + depth / 2;
    const block = {
      sector, centerAngle, footRadius, backRadius, depth, width, height, shadowEnd: reach,
      centerX: centerRadius * cosine, centerY: centerRadius * sine, cosine, sine,
    };
    block.footprint = [[-depth / 2, -width / 2], [depth / 2, -width / 2], [depth / 2, width / 2], [-depth / 2, width / 2]]
      .map(([along, across]) => [block.centerX + along * cosine - across * sine, block.centerY + along * sine + across * cosine]);
    placed.push(block);
    if (neededHeight <= maxBlockHeight || reach >= shadowEnd) break;
    footRadius = reach; // next block starts where this shadow ends
  }
  return placed;
}

/** Slab test of the segment LED sample -> ground point against an upright, rotated box. */
function doesRayHitBlock(block, ledOffsetX, ledOffsetY, ledHeight, groundX, groundY) {
  const relativeX = ledOffsetX - block.centerX, relativeY = ledOffsetY - block.centerY;
  const directionX = groundX - ledOffsetX, directionY = groundY - ledOffsetY;
  const originAlong = relativeX * block.cosine + relativeY * block.sine;
  const originAcross = -relativeX * block.sine + relativeY * block.cosine;
  const directionAlong = directionX * block.cosine + directionY * block.sine;
  const directionAcross = -directionX * block.sine + directionY * block.cosine;
  let tEnter = 1 - block.height / ledHeight, tExit = 1; // height along the ray: z = ledHeight * (1 - t)
  const clipSlab = (origin, direction, halfSize) => {
    if (Math.abs(direction) < 1e-12) return origin >= -halfSize && origin <= halfSize;
    let tNear = (-halfSize - origin) / direction, tFar = (halfSize - origin) / direction;
    if (tNear > tFar) [tNear, tFar] = [tFar, tNear];
    if (tNear > tEnter) tEnter = tNear;
    if (tFar < tExit) tExit = tFar;
    return tEnter <= tExit;
  };
  return clipSlab(originAlong, directionAlong, block.depth / 2) && clipSlab(originAcross, directionAcross, block.width / 2);
}

function blockColour(height, design, alpha) {
  const span = Math.max(1e-6, design.tallestBlock - design.minBlockHeightUsed);
  const mix = Math.min(1, Math.max(0, (height - design.minBlockHeightUsed) / span));
  const rgb = BLOCK_SHORT_RGB.map((short, channel) => Math.round(short + (BLOCK_TALL_RGB[channel] - short) * mix));
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}

/** 1:1 SVG (millimetres) of the picture area with every block footprint and number, centred on the lamp. */
function buildPlacementTemplateSvg(design) {
  const widthMm = design.targetWidthPx / design.pixelsPerMm, heightMm = design.targetHeightPx / design.pixelsPerMm;
  const left = -design.ledPosition.xPx / design.pixelsPerMm, top = -design.ledPosition.yPx / design.pixelsPerMm;
  const polygons = design.blocks.map((block) => {
    const points = block.footprint.map(([x, y]) => `${x.toFixed(2)},${(-y).toFixed(2)}`).join(' ');
    return `<polygon points="${points}"/><text x="${block.centerX.toFixed(2)}" y="${(-block.centerY).toFixed(2)}">${block.index}</text>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm.toFixed(1)}mm" height="${heightMm.toFixed(1)}mm" viewBox="${left.toFixed(2)} ${top.toFixed(2)} ${widthMm.toFixed(2)} ${heightMm.toFixed(2)}">
<style>polygon{fill:#e8cc9c;stroke:#5a3414;stroke-width:0.2}text{font:1.4px sans-serif;text-anchor:middle;dominant-baseline:middle;fill:#3a2008}</style>
<rect x="${left.toFixed(2)}" y="${top.toFixed(2)}" width="${widthMm.toFixed(2)}" height="${heightMm.toFixed(2)}" fill="none" stroke="#999" stroke-width="0.3"/>
<circle cx="0" cy="0" r="${design.keepOutRadius.toFixed(2)}" fill="none" stroke="#c80" stroke-width="0.3" stroke-dasharray="2 1.5"/>
<path d="M-4 0H4M0 -4V4" stroke="#c80" stroke-width="0.4"/>
${polygons}
</svg>
`;
}
