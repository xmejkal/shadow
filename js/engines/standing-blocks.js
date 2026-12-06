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
const SUB_RAYS_PER_SECTOR = 5;
const RUN_MERGE_GAP_MM = 1;
const LED_CLEARANCE_ABOVE_BLOCKS_MM = 5;
const MAX_BLOCKS_PER_RUN = 20;
const SMALLEST_USEFUL_DEPTH_MM = 0.2;
const GROUND_PLATE_MARGIN_MM = 5;
const GROUND_PLATE_SEGMENTS = 96;
const BLOCK_SINK_INTO_PLATE_MM = 0.2;
const PRINT_BED_WARNING_MM = 250;
const THIN_BLOCK_WARNING_MM = 1.2;
const NEIGHBOUR_SECTORS_EXTRA = 1;     // safety margin on top of each block's measured angular reach
const POST_SEGMENTS = 24;              // round posts are printed as 24-sided prisms
const ROTATION_STEP_DEG = 5;
const ROTATION_SCORE_STEP_MM = 1;      // sampling grid when scoring a block's shadow against the picture
const ROTATION_MIN_GAIN = 0.03;        // a turn must improve the block's score by 3 % of its shadow area to be worth it
const MAP_CANVAS_WIDTH_PX = 900;
const BLOCK_SHORT_RGB = [232, 204, 156];
const BLOCK_TALL_RGB = [112, 66, 32];

/* ------------------------------------------------------------------ *
 * Layout styles (strategy pattern): how slices, block sizes and turns are chosen.
 * Interface: { id, label, description,
 *   makeSlices(sliceCount, random)              -> [{ start, width }] covering 2*PI in order
 *   splitRun([start, end], blockDepth, random)  -> sub-runs, each gets its own chain of blocks
 *   blockDepth(baseDepth, random)               -> depth for one block
 *   angleJitter(sliceWidth, random)             -> offset of the block from its slice centre (radians)
 *   randomTurnLimitDeg                          -> boxes may be turned at random up to this, if the fit allows
 * } created per plan with the randomness amount via create(amount).
 * ------------------------------------------------------------------ */
const ORGANIC_SLICE_WIDTH_SPREAD = 1.6;    // slice widths vary by up to ±80 % at full randomness
const ORGANIC_MIN_SLICE_SHARE = 0.25;
const ORGANIC_SPLIT_PROBABILITY = 0.8;     // chance (at full randomness) that a dark stretch is split over several blocks
const ORGANIC_THREE_PIECE_PROBABILITY = 0.4;
const ORGANIC_DEPTH_SPREAD = 1.2;          // depth varies by up to ±60 %
const ORGANIC_CENTRE_JITTER = 0.35;        // share of the slice width a block may drift sideways
const ORGANIC_TURN_LIMIT_DEG = 40;
const ORGANIC_TURN_PROBABILITY = 0.7;
const RANDOM_TURN_ATTEMPTS = 4;
const RANDOM_TURN_TOLERANCE = 0.02;        // a random turn may cost at most 2 % of the block's shadow score

const regularLayoutStyle = {
  id: 'regular',
  label: 'Regular rings',
  description: 'Equal slices; every block faces the lamp. The most exact fit, but with the light off it looks like rings.',
  create() {
    return {
      makeSlices: (sliceCount) => Array.from({ length: sliceCount }, (_, index) => ({ start: index * 2 * Math.PI / sliceCount, width: 2 * Math.PI / sliceCount })),
      splitRun: (run) => [run],
      blockDepth: (baseDepth) => baseDepth,
      angleJitter: () => 0,
      randomTurnLimitDeg: 0,
    };
  },
};

const organicLayoutStyle = {
  id: 'organic',
  label: 'Organic (random)',
  description: 'Uneven slices, mixed block sizes and heights, long shadows split over several blocks, some blocks turned. Looks like a little random city with the light off.',
  create(amount) {
    return {
      makeSlices(sliceCount, random) {
        const shares = Array.from({ length: sliceCount }, () => Math.max(ORGANIC_MIN_SLICE_SHARE, 1 + amount * (random() - 0.5) * ORGANIC_SLICE_WIDTH_SPREAD));
        const total = shares.reduce((sum, share) => sum + share, 0);
        let start = 0;
        return shares.map((share) => { const slice = { start, width: share / total * 2 * Math.PI }; start += slice.width; return slice; });
      },
      splitRun([runStart, runEnd], blockDepth, random) {
        const minimumPiece = Math.max(4, blockDepth * 1.5);
        if (random() > amount * ORGANIC_SPLIT_PROBABILITY || runEnd - runStart < 2 * minimumPiece) return [[runStart, runEnd]];
        const pieceCount = random() < amount * ORGANIC_THREE_PIECE_PROBABILITY && runEnd - runStart >= 3 * minimumPiece ? 3 : 2;
        const cuts = [];
        for (let cut = 1; cut < pieceCount; cut++) cuts.push(runStart + (runEnd - runStart) * (cut + (random() - 0.5) * 0.6) / pieceCount);
        const edges = [runStart, ...cuts.sort((first, second) => first - second), runEnd];
        const pieces = edges.slice(0, -1).map((edge, index) => [edge, edges[index + 1]]);
        return pieces.every(([start, end]) => end - start >= minimumPiece) ? pieces : [[runStart, runEnd]];
      },
      blockDepth: (baseDepth, random) => Math.max(1, baseDepth * (1 + amount * (random() - 0.5) * ORGANIC_DEPTH_SPREAD)),
      angleJitter: (sliceWidth, random) => (random() - 0.5) * sliceWidth * ORGANIC_CENTRE_JITTER * amount,
      randomTurnLimitDeg: ORGANIC_TURN_LIMIT_DEG * amount,
      randomTurnProbability: ORGANIC_TURN_PROBABILITY * amount,
    };
  },
};

const BLOCK_LAYOUT_STYLES = [regularLayoutStyle, organicLayoutStyle];
const findLayoutStyle = (styleId) => BLOCK_LAYOUT_STYLES.find((style) => style.id === styleId) || regularLayoutStyle;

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
  previewFacts(design) { return `${design.blocks.length} blocks${design.groundPlate ? `, plate ${(design.groundPlate.radius / 5).toFixed(0)} cm` : ''}`; },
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

    const layout = findLayoutStyle(settings.blockLayoutStyle).create(settings.layoutRandomness);
    const random = createSeededRandom(Math.round(settings.layoutSeed) * 7919 + sectorCount);
    const slices = layout.makeSlices(sectorCount, random);
    const blocks = [];
    const blocksBySlice = slices.map(() => []);
    const profile = new Uint8Array(sampleCount);
    let chainedRunCount = 0;
    const darkVotesNeeded = requiredDarkVotes(SUB_RAYS_PER_SECTOR, settings.shadowBias);
    slices.forEach((slice, sliceIndex) => {
      for (let sample = 0; sample < sampleCount; sample++) {
        const radius = keepOutRadius + (sample + 0.5) * RADIAL_SAMPLE_STEP_MM;
        let darkVotes = 0;
        for (let subRay = 0; subRay < SUB_RAYS_PER_SECTOR; subRay++) {
          const angle = slice.start + (subRay + 0.5) / SUB_RAYS_PER_SECTOR * slice.width;
          if (isTargetDarkAt(target, ledPosition.xPx + radius * Math.cos(angle) * pixelsPerMm, ledPosition.yPx - radius * Math.sin(angle) * pixelsPerMm)) darkVotes++;
        }
        profile[sample] = darkVotes >= darkVotesNeeded ? 1 : 0;
      }
      for (const run of findDarkRuns(profile, keepOutRadius, RADIAL_SAMPLE_STEP_MM, RUN_MERGE_GAP_MM, settings.minShadowLengthMm)) {
        const pieces = layout.splitRun(run, settings.blockDepthMm, random);
        if (pieces.length > 1) chainedRunCount++;
        for (const piece of pieces) {
          const blockOptions = {
            depth: layout.blockDepth(settings.blockDepthMm, random), shape: settings.blockShape, widthScale: settings.blockWidthPercent / 100,
            centerAngle: slice.start + slice.width / 2 + layout.angleJitter(slice.width, random),
          };
          const placed = placeBlocksAlongRun(piece, sliceIndex, slice, blockOptions, ledHeight, minBlockHeight, maxBlockHeight);
          if (placed.length > 1 && pieces.length === 1) chainedRunCount++;
          for (const block of placed) { block.index = blocks.length + 1; blocks.push(block); blocksBySlice[sliceIndex].push(block); }
        }
      }
    });
    if (!blocks.length) throw new Error('No blocks were needed. Is the dark part inside the keep-clear circle?');

    const scoring = { target, ledPosition, pixelsPerMm, ledHeight, shadowBias: settings.shadowBias };
    // Organic style: turn some boxes at random, but only if their shadow still fits about as well.
    let randomlyTurnedCount = 0;
    if (settings.blockShape === 'box' && layout.randomTurnLimitDeg > 0) {
      for (const block of blocks) if (random() < layout.randomTurnProbability && turnBlockAtRandom(block, layout.randomTurnLimitDeg, scoring, random)) randomlyTurnedCount++;
    }
    // Optional: let each box turn (within the limit) to the angle whose shadow best fits the picture.
    let turnedBlockCount = 0;
    if (settings.blockShape === 'box' && settings.maxBlockRotationDeg > 0) {
      for (const block of blocks) if (turnBlockToBestFit(block, settings.maxBlockRotationDeg, scoring)) turnedBlockCount++;
    }
    // How many neighbouring slices a ray must check: shadows keep the angular spread of their footprints.
    const widestAngularReach = Math.max(...blocks.map((block) => Math.max(...block.footprint.map(([x, y]) => Math.abs(angleDifference(Math.atan2(y, x), block.sliceCenterAngle))))));
    const narrowestSlice = Math.min(...slices.map((slice) => slice.width));
    const neighbourSectorsToCheck = Math.ceil(widestAngularReach / narrowestSlice) + NEIGHBOUR_SECTORS_EXTRA;
    const sliceStarts = Float64Array.from(slices.map((slice) => slice.start));

    const outermostCornerRadius = Math.max(...blocks.map((block) => Math.max(...block.footprint.map(([x, y]) => Math.hypot(x, y)))));
    const groundPlate = settings.includeGroundPlate ? { radius: outermostCornerRadius + GROUND_PLATE_MARGIN_MM, thickness: settings.groundPlateThicknessMm } : null;
    const tallestBlock = Math.max(...blocks.map((block) => block.height));

    return {
      engine: this, settings, ledPosition, pixelsPerMm, ledHeight, sectorCount, sectorAngle, keepOutRadius, sliceStarts, randomlyTurnedCount,
      blocks, blocksBySector: blocksBySlice, chainedRunCount, turnedBlockCount, neighbourSectorsToCheck, groundPlate, pictureRadiusMm, tallestBlock,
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
    const sector = findSliceIndex(design.sliceStarts, angle);
    const reach = Math.min(design.neighbourSectorsToCheck, Math.floor(design.sectorCount / 2));
    for (let offset = -reach; offset <= reach; offset++) {
      const sectorBlocks = design.blocksBySector[(sector + offset + design.sectorCount) % design.sectorCount];
      for (const block of sectorBlocks) {
        const isHit = block.shape === 'cylinder'
          ? doesRayHitPost(block, ledOffsetX, ledOffsetY, design.ledHeight, wallX, wallY)
          : doesRayHitBlock(block, ledOffsetX, ledOffsetY, design.ledHeight, wallX, wallY);
        if (isHit) return 1;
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
      { label: settings.blockShape === 'cylinder' ? 'Thinnest post' : 'Thinnest block', value: `${design.thinnestBlock.toFixed(1)} mm`, isWarning: design.thinnestBlock < THIN_BLOCK_WARNING_MM },
      { label: 'Obstacle shape', value: settings.blockShape === 'cylinder' ? 'round posts' : 'rectangular blocks' },
      { label: 'Layout style', value: `${findLayoutStyle(settings.blockLayoutStyle).label}${settings.blockLayoutStyle === 'organic' ? `, ${design.randomlyTurnedCount} turned at random` : ''}` },
      { label: 'Shadows split over several blocks', value: String(design.chainedRunCount) },
      ...(settings.blockShape === 'box' && settings.maxBlockRotationDeg > 0 ? [{ label: 'Blocks turned for a better fit', value: `${design.turnedBlockCount} of ${design.blocks.length}` }] : []),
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
    const csvHeader = 'block,shape,center_x_mm,center_y_mm,facing_angle_deg,depth_mm,width_mm,height_mm,distance_from_lamp_mm';
    const csvRows = design.blocks.map((block) => [block.index, block.shape, block.centerX.toFixed(2), block.centerY.toFixed(2), (block.facingAngle * 180 / Math.PI).toFixed(2), block.depth.toFixed(2), block.width.toFixed(2), block.height.toFixed(2), block.footRadius.toFixed(2)].join(','));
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
function placeBlocksAlongRun([runStart, shadowEnd], sector, slice, blockOptions, ledHeight, minBlockHeight, maxBlockHeight) {
  const placed = [];
  const centerAngle = blockOptions.centerAngle;
  const halfAngleTangent = Math.tan(slice.width / 2);
  let footRadius = runStart;
  for (let attempt = 0; attempt < MAX_BLOCKS_PER_RUN; attempt++) {
    let depth, width;
    if (blockOptions.shape === 'cylinder') {
      // A round post fills its slice at its back edge: diameter = 2 * (foot + diameter) * tan(half slice) * scale.
      const sliceFactor = 2 * halfAngleTangent * blockOptions.widthScale;
      depth = width = Math.min(shadowEnd - footRadius, sliceFactor < 1 ? footRadius * sliceFactor / (1 - sliceFactor) : blockOptions.depth);
    } else {
      depth = Math.min(blockOptions.depth, shadowEnd - footRadius);
      width = 2 * (footRadius + depth) * halfAngleTangent * blockOptions.widthScale; // 100 % matches the slice at the back: no light gaps
    }
    if (depth < SMALLEST_USEFUL_DEPTH_MM) break;
    const backRadius = footRadius + depth;
    const neededHeight = ledHeight * (1 - backRadius / shadowEnd);
    const height = Math.min(maxBlockHeight, Math.max(minBlockHeight, neededHeight));
    const reach = backRadius * ledHeight / (ledHeight - height);
    const centerRadius = footRadius + depth / 2;
    const block = {
      shape: blockOptions.shape, sector, centerAngle, sliceCenterAngle: slice.start + slice.width / 2, sliceHalfAngle: slice.width / 2, facingAngle: centerAngle, footRadius, backRadius, depth, width, height, shadowEnd: reach,
      centerX: centerRadius * Math.cos(centerAngle), centerY: centerRadius * Math.sin(centerAngle),
    };
    setBlockFacing(block, centerAngle);
    placed.push(block);
    if (neededHeight <= maxBlockHeight || reach >= shadowEnd) break;
    footRadius = reach; // next block starts where this shadow ends
  }
  return placed;
}

/** Points the block's depth axis along `facingAngle` and rebuilds its footprint polygon. */
function setBlockFacing(block, facingAngle) {
  block.facingAngle = facingAngle;
  block.cosine = Math.cos(facingAngle); block.sine = Math.sin(facingAngle);
  if (block.shape === 'cylinder') {
    block.footprint = Array.from({ length: POST_SEGMENTS }, (_, index) => {
      const angle = index * 2 * Math.PI / POST_SEGMENTS;
      return [block.centerX + block.width / 2 * Math.cos(angle), block.centerY + block.width / 2 * Math.sin(angle)];
    });
    return;
  }
  block.footprint = [[-block.depth / 2, -block.width / 2], [block.depth / 2, -block.width / 2], [block.depth / 2, block.width / 2], [-block.depth / 2, block.width / 2]]
    .map(([along, across]) => [block.centerX + along * block.cosine - across * block.sine, block.centerY + along * block.sine + across * block.cosine]);
}

const angleDifference = (first, second) => Math.atan2(Math.sin(first - second), Math.cos(first - second));

/** Outline of a standing block's shadow on the ground: hull of its footprint and its projected top. */
function blockShadowOutline(block, ledHeight) {
  const projection = ledHeight / (ledHeight - block.height);
  return convexHull([...block.footprint, ...block.footprint.map(([x, y]) => [x * projection, y * projection])]);
}

/** Andrew's monotone chain; returns the hull counter-clockwise. */
function convexHull(points) {
  const sorted = [...points].sort((first, second) => first[0] - second[0] || first[1] - second[1]);
  const cross = (origin, first, second) => (first[0] - origin[0]) * (second[1] - origin[1]) - (first[1] - origin[1]) * (second[0] - origin[0]);
  const lower = [], upper = [];
  for (const point of sorted) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop(); lower.push(point); }
  for (const point of sorted.reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop(); upper.push(point); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function isInsideConvexPolygon(polygon, x, y) {
  for (let index = 0; index < polygon.length; index++) {
    const [ax, ay] = polygon[index], [bx, by] = polygon[(index + 1) % polygon.length];
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0) return false;
  }
  return true;
}

/**
 * Scores how well a block's shadow fits the picture within the block's own slice:
 * dark ground inside its slice earns points, light ground anywhere costs points, and
 * dark ground in a neighbour's slice is neutral (the neighbour's block already covers it).
 * shadowBias weighs covering against spilling (1 = only covering counts).
 * Returns { score, sampleCount }.
 */
function scoreBlockShadow(block, scoring) {
  const outline = blockShadowOutline(block, scoring.ledHeight);
  const xs = outline.map((point) => point[0]), ys = outline.map((point) => point[1]);
  let score = 0, sampleCount = 0;
  for (let y = Math.min(...ys); y <= Math.max(...ys); y += ROTATION_SCORE_STEP_MM) {
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += ROTATION_SCORE_STEP_MM) {
      if (!isInsideConvexPolygon(outline, x, y)) continue;
      sampleCount++;
      const isDark = isTargetDarkAt(scoring.target, scoring.ledPosition.xPx + x * scoring.pixelsPerMm, scoring.ledPosition.yPx - y * scoring.pixelsPerMm);
      const isInOwnSlice = Math.abs(angleDifference(Math.atan2(y, x), block.sliceCenterAngle)) <= block.sliceHalfAngle;
      if (!isDark) score -= 1 - scoring.shadowBias;
      else if (isInOwnSlice) score += scoring.shadowBias;
    }
  }
  return { score, sampleCount };
}

/** Index of the slice containing `angle` (0..2*PI), by binary search over the slice start angles. */
function findSliceIndex(sliceStarts, angle) {
  let low = 0, high = sliceStarts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (sliceStarts[middle] <= angle) low = middle; else high = middle - 1;
  }
  return low;
}

/** Turns a box by a random angle within the limit if its shadow still fits almost as well. Returns true if turned. */
function turnBlockAtRandom(block, turnLimitDeg, scoring, random) {
  const facing = scoreBlockShadow(block, scoring);
  const allowedLoss = RANDOM_TURN_TOLERANCE * Math.max(1, facing.sampleCount);
  for (let attempt = 0; attempt < RANDOM_TURN_ATTEMPTS; attempt++) {
    const turnDeg = (random() * 2 - 1) * turnLimitDeg;
    setBlockFacing(block, block.centerAngle + turnDeg * Math.PI / 180);
    if (scoreBlockShadow(block, scoring).score >= facing.score - allowedLoss) return true;
  }
  setBlockFacing(block, block.centerAngle);
  return false;
}

/** Tries turns within ±maxRotationDeg and keeps the best-fitting one. Returns true if the block turned. */
function turnBlockToBestFit(block, maxRotationDeg, scoring) {
  const facingScore = scoreBlockShadow(block, scoring);
  const requiredGain = ROTATION_MIN_GAIN * Math.max(1, facingScore.sampleCount);
  let bestTurnDeg = 0, bestScore = facingScore.score + requiredGain; // turning must clearly beat facing the lamp
  for (let turnDeg = -maxRotationDeg; turnDeg <= maxRotationDeg; turnDeg += ROTATION_STEP_DEG) {
    if (turnDeg === 0) continue;
    setBlockFacing(block, block.centerAngle + turnDeg * Math.PI / 180);
    const { score } = scoreBlockShadow(block, scoring);
    if (score > bestScore) { bestScore = score; bestTurnDeg = turnDeg; }
  }
  setBlockFacing(block, block.centerAngle + bestTurnDeg * Math.PI / 180);
  return bestTurnDeg !== 0;
}

/** Segment LED sample -> ground point against an upright round post. */
function doesRayHitPost(post, ledOffsetX, ledOffsetY, ledHeight, groundX, groundY) {
  const directionX = groundX - ledOffsetX, directionY = groundY - ledOffsetY;
  const relativeX = ledOffsetX - post.centerX, relativeY = ledOffsetY - post.centerY;
  const radius = post.width / 2;
  const a = directionX * directionX + directionY * directionY;
  if (a < 1e-12) return relativeX * relativeX + relativeY * relativeY <= radius * radius;
  const b = 2 * (relativeX * directionX + relativeY * directionY);
  const c = relativeX * relativeX + relativeY * relativeY - radius * radius;
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return false;
  const root = Math.sqrt(discriminant);
  const tEnter = Math.max((-b - root) / (2 * a), 1 - post.height / ledHeight);
  const tExit = Math.min((-b + root) / (2 * a), 1);
  return tEnter <= tExit;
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
