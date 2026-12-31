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
/* Block tops drawn over the wall preview: kept faint so the shadow stays the main thing. */
const BLOCK_TOP_OPACITY_BY_VIEW = { target: 0.4, diff: 0, look: 0.85 };
const BLOCK_OUTLINE_OPACITY_BY_VIEW = { shadow: 0.12, target: 0.45, diff: 0.4, look: 0.6 };
/* In the simulated shadow view the block tops are painted in the shadow colour, so tops and shadow read as one dark
   shape and the shadow is what stands out. 1 = exactly the shadow colour, 0 = the lit ground colour. */
const SIMULATED_TOP_SHADOW_SHARE = 0.85;
const BLOCK_OUTLINE_RGB = '60,34,12';

const ANGULAR_BUCKET_COUNT = 2048;        // shadow lookup: obstacles are filed by the angles their shadows cover
const ANGULAR_BUCKET_WIDTH = 2 * Math.PI / ANGULAR_BUCKET_COUNT;
const ANGULAR_BUCKET_MARGIN = 0.03;       // radians; covers rays from the edge of a non-point LED
const FREEFORM_EDGE_INSET = 0.04;         // sample slice edges just inside the slice
const FREEFORM_MIN_DEPTH_MM = 0.4;
const FREEFORM_OVERLAP_MM = 0.1;          // neighbouring pieces overlap a hair: no coinciding faces, no light gaps
const RING_GROWTH = 1.6;                  // "finer further out": each ring is 1.6x as far out as the last
const RING_MIN_WIDTH_MM = 15;
const MIN_SLICES_PER_RING = 12;
const MAX_SLICES_PER_RING = 1440;

/* ------------------------------------------------------------------ *
 * Detail strategies (strategy pattern): how the area around the lamp is cut into rings and slices.
 * Interface: { id, label, description, makeRings({ keepOutRadius, pictureRadiusMm, sectorCount, pegWidthMm })
 *              -> [{ innerRadius, outerRadius, sliceCount }] }
 * ------------------------------------------------------------------ */
const uniformDetailStrategy = {
  id: 'uniform',
  label: 'Same slices everywhere',
  description: 'One set of equal slices; pieces get wider further from the lamp, so far-away detail is coarser.',
  makeRings: ({ keepOutRadius, pictureRadiusMm, sectorCount }) => [{ innerRadius: keepOutRadius, outerRadius: pictureRadiusMm, sliceCount: sectorCount }],
};
const finerOutsideDetailStrategy = {
  id: 'finer-outside',
  label: 'Finer further out',
  description: 'Rings that grow outward; each ring gets more slices so every piece stays about one peg width wide. Far-away detail stays sharp.',
  makeRings({ keepOutRadius, pictureRadiusMm, pegWidthMm }) {
    const rings = [];
    let innerRadius = Math.max(keepOutRadius, 1);
    while (innerRadius < pictureRadiusMm) {
      const outerRadius = Math.min(pictureRadiusMm, Math.max(innerRadius * RING_GROWTH, innerRadius + RING_MIN_WIDTH_MM));
      const middleRadius = (innerRadius + outerRadius) / 2;
      const sliceCount = Math.min(MAX_SLICES_PER_RING, Math.max(MIN_SLICES_PER_RING, Math.round(2 * Math.PI * middleRadius / Math.max(0.3, pegWidthMm))));
      rings.push({ innerRadius, outerRadius, sliceCount });
      innerRadius = outerRadius;
    }
    return rings;
  },
};
const BLOCK_DETAIL_STRATEGIES = [uniformDetailStrategy, finerOutsideDetailStrategy];
const findDetailStrategy = (strategyId) => BLOCK_DETAIL_STRATEGIES.find((strategy) => strategy.id === strategyId) || uniformDetailStrategy;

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

  /** The design for these settings. Blocks the page until done; use planSteps with SlicedRun to keep the page usable. */
  plan(settings, target, ledPosition) { return SlicedRun.runToCompletion(this.planSteps(settings, target, ledPosition)); },

  /** Same as plan, as a generator for SlicedRun: yields { progress, label } during the slow scattered placement. */
  *planSteps(settings, target, ledPosition) {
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

    if (pictureRadiusMm - keepOutRadius < 2 * RADIAL_SAMPLE_STEP_MM) throw new Error('The keep-clear circle covers the whole picture. Make it smaller.');

    const layout = findLayoutStyle(settings.blockLayoutStyle).create(settings.layoutRandomness);
    const random = createSeededRandom(Math.round(settings.layoutSeed) * 7919 + sectorCount);
    const isScattered = settings.placementStrategy === 'scattered';
    const isFreeform = settings.blockShape === 'freeform' && !isScattered;
    let blocks = [], rings = [], scatterSummary = null;
    let chainedRunCount = 0, freeformFallbackCount = 0;
    if (isScattered) {
      // Placement strategy "scattered": random spots + learning, no rings or slices at all.
      ({ blocks, summary: scatterSummary } = yield* placeScatteredPegsSteps({ settings, target, ledPosition, pixelsPerMm, ledHeight, keepOutRadius, minBlockHeight, maxBlockHeight, random }));
      blocks.forEach((block, index) => { block.index = index + 1; });
    } else {
    // Detail strategy: rings around the lamp, each cut into slices (more slices further out = finer detail there).
    rings = findDetailStrategy(settings.detailStrategy).makeRings({ keepOutRadius, pictureRadiusMm, sectorCount, pegWidthMm: settings.pegWidthMm });
    const darkVotesNeeded = requiredDarkVotes(SUB_RAYS_PER_SECTOR, settings.shadowBias);
    const darkAt = (radius, angle) => isTargetDarkAt(target, ledPosition.xPx + radius * Math.cos(angle) * pixelsPerMm, ledPosition.yPx - radius * Math.sin(angle) * pixelsPerMm);
    for (const ring of rings) {
      const ringSampleCount = Math.max(1, Math.ceil((ring.outerRadius - ring.innerRadius) / RADIAL_SAMPLE_STEP_MM));
      const sampleProfile = (angles, votesNeeded) => {
        const profile = new Uint8Array(ringSampleCount);
        for (let sample = 0; sample < ringSampleCount; sample++) {
          const radius = ring.innerRadius + (sample + 0.5) * RADIAL_SAMPLE_STEP_MM;
          let darkVotes = 0;
          for (const angle of angles) if (darkAt(radius, angle)) darkVotes++;
          profile[sample] = darkVotes >= votesNeeded ? 1 : 0;
        }
        return profile;
      };
      const runsOf = (profile) => findDarkRuns(profile, ring.innerRadius, RADIAL_SAMPLE_STEP_MM, RUN_MERGE_GAP_MM, settings.minShadowLengthMm)
        .map(([runStart, runEnd]) => [runStart, Math.min(runEnd, ring.outerRadius)]);
      for (const slice of layout.makeSlices(ring.sliceCount, random)) {
        const subRayAngles = Array.from({ length: SUB_RAYS_PER_SECTOR }, (_, subRay) => slice.start + (subRay + 0.5) / SUB_RAYS_PER_SECTOR * slice.width);
        const runs = runsOf(sampleProfile(subRayAngles, darkVotesNeeded));
        // Free-form pieces follow the picture along both slice edges, so sample those too.
        const edgeInset = slice.width * FREEFORM_EDGE_INSET;
        const leftEdgeRuns = isFreeform ? runsOf(sampleProfile([slice.start + edgeInset], 1)) : null;
        const rightEdgeRuns = isFreeform ? runsOf(sampleProfile([slice.start + slice.width - edgeInset], 1)) : null;
        runs.forEach((run, runIndex) => {
          if (isFreeform) {
            // An edge stretch may only reach as far as the neighbouring stretches, so two pieces never share one edge.
            const bounds = [runIndex > 0 ? runs[runIndex - 1][1] : ring.innerRadius, runIndex < runs.length - 1 ? runs[runIndex + 1][0] : ring.outerRadius];
            const piece = placeFreeformPiece(run, closestRun(leftEdgeRuns, run, bounds), closestRun(rightEdgeRuns, run, bounds), slice, settings, ledHeight, minBlockHeight, maxBlockHeight);
            if (piece) { piece.index = blocks.length + 1; blocks.push(piece); return; }
            freeformFallbackCount++; // too long for one sloped piece: fall back to a chain of boxes
          }
          const pieces = layout.splitRun(run, settings.blockDepthMm, random);
          if (pieces.length > 1) chainedRunCount++;
          for (const piece of pieces) {
            const blockOptions = {
              depth: layout.blockDepth(settings.blockDepthMm, random), shape: isFreeform ? 'box' : settings.blockShape, widthScale: settings.blockWidthPercent / 100,
              centerAngle: slice.start + slice.width / 2 + (isFreeform ? 0 : layout.angleJitter(slice.width, random)),
            };
            const placed = placeBlocksAlongRun(piece, 0, slice, blockOptions, ledHeight, minBlockHeight, maxBlockHeight);
            if (placed.length > 1 && pieces.length === 1) chainedRunCount++;
            for (const block of placed) { block.index = blocks.length + 1; blocks.push(block); }
          }
        });
      }
    }
    }
    if (!blocks.length) throw new Error('No blocks were needed. Is the dark part inside the keep-clear circle?');

    const scoring = { target, ledPosition, pixelsPerMm, ledHeight, shadowBias: settings.shadowBias };
    // Organic style: turn some boxes at random, but only if their shadow still fits about as well.
    let randomlyTurnedCount = 0;
    if (!isScattered && settings.blockShape === 'box' && layout.randomTurnLimitDeg > 0) {
      for (const block of blocks) if (random() < layout.randomTurnProbability && turnBlockAtRandom(block, layout.randomTurnLimitDeg, scoring, random)) randomlyTurnedCount++;
    }
    // Optional: let each box turn (within the limit) to the angle whose shadow best fits the picture.
    let turnedBlockCount = 0;
    if (settings.blockShape === 'box' && settings.maxBlockRotationDeg > 0) {
      for (const block of blocks) if (turnBlockToBestFit(block, settings.maxBlockRotationDeg, scoring)) turnedBlockCount++;
    }
    const angularBuckets = buildAngularBucketIndex(blocks);

    const outermostCornerRadius = Math.max(...blocks.map((block) => Math.max(...block.footprint.map(([x, y]) => Math.hypot(x, y)))));
    const groundPlate = settings.includeGroundPlate ? { radius: outermostCornerRadius + GROUND_PLATE_MARGIN_MM, thickness: settings.groundPlateThicknessMm } : null;
    const tallestBlock = Math.max(...blocks.map((block) => block.height));

    return {
      engine: this, settings, ledPosition, pixelsPerMm, ledHeight, sectorCount, sectorAngle, keepOutRadius, angularBuckets, randomlyTurnedCount, rings, freeformFallbackCount, scatterSummary,
      blocks, chainedRunCount, turnedBlockCount, groundPlate, pictureRadiusMm, tallestBlock,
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
    const bucket = design.angularBuckets[Math.floor(angle / ANGULAR_BUCKET_WIDTH) % ANGULAR_BUCKET_COUNT];
    for (const block of bucket) {
      if (doesRayHitObstacle(block, ledOffsetX, ledOffsetY, design.ledHeight, wallX, wallY)) return 1;
    }
    return 0;
  },

  buildTriangles(design) {
    const triangles = new TriangleBuffer();
    const blockBottomZ = design.groundPlate ? -Math.min(BLOCK_SINK_INTO_PLATE_MM, design.groundPlate.thickness / 2) : 0;
    for (const block of design.blocks) {
      if (block.topHeights) triangles.pushPrismWithTopHeights(block.footprint, blockBottomZ, block.topHeights);
      else triangles.pushPrism(block.footprint, blockBottomZ, block.height);
    }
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
      if (view === 'shadow') {
        const topRgb = WALL_LIT_RGB.map((lit, channel) => Math.round(lit + (WALL_SHADOW_RGB[channel] - lit) * SIMULATED_TOP_SHADOW_SHARE));
        context.fillStyle = `rgb(${topRgb})`; context.fill();
      } else {
        const topOpacity = BLOCK_TOP_OPACITY_BY_VIEW[view] ?? 0.4;
        if (topOpacity > 0) { context.fillStyle = blockColour(block.height, design, topOpacity); context.fill(); }
      }
      context.strokeStyle = `rgba(${BLOCK_OUTLINE_RGB},${BLOCK_OUTLINE_OPACITY_BY_VIEW[view] ?? 0.45})`;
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
      { label: 'Obstacle shape', value: { cylinder: 'round posts', freeform: 'free-form (3D printed)', box: 'rectangular blocks' }[settings.blockShape] || settings.blockShape },
      design.scatterSummary
        ? { label: 'Placement', value: `scattered: ${design.blocks.length} pegs, ${Math.round(design.scatterSummary.coverageAfterPlacement * 100)} % → ${Math.round(design.scatterSummary.finalCoverage * 100)} % covered after ${design.scatterSummary.learningSteps} learning steps` }
        : { label: 'Detail', value: `${findDetailStrategy(settings.detailStrategy).label}, ${design.rings.length} ring${design.rings.length > 1 ? 's' : ''}` },
      ...describeLampOffLook(design),
      ...(settings.blockShape === 'freeform' && design.freeformFallbackCount ? [{ label: 'Long shadows done with box chains', value: String(design.freeformFallbackCount) }] : []),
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


/**
 * The run on a slice edge that overlaps `run` the most, clipped to [lowerBound, upperBound]
 * (the space between the neighbouring runs), or null. Free-form pieces follow it.
 */
function closestRun(edgeRuns, [runStart, runEnd], [lowerBound, upperBound]) {
  let best = null, bestOverlap = 0;
  for (const edgeRun of edgeRuns) {
    const clipped = [Math.max(edgeRun[0], lowerBound), Math.min(edgeRun[1], upperBound)];
    const overlap = Math.min(runEnd, clipped[1]) - Math.max(runStart, clipped[0]);
    if (overlap > bestOverlap && clipped[1] - clipped[0] > 2 * FREEFORM_MIN_DEPTH_MM) { bestOverlap = overlap; best = clipped; }
  }
  return best;
}

/**
 * Free-form piece for 3D printing: fills its slice exactly. Along each slice edge it starts where the
 * picture's dark part starts, and its top slopes so the shadow ends where that edge's dark part ends.
 * Returns null when one sloped piece can't reach (the caller falls back to a chain of boxes).
 */
function placeFreeformPiece(run, leftRun, rightRun, slice, settings, ledHeight, minBlockHeight, maxBlockHeight) {
  const sliceCenter = slice.start + slice.width / 2, halfWidth = slice.width / 2 * settings.blockWidthPercent / 100;
  const shapeEdge = ([edgeStart, edgeEnd]) => {
    const foot = edgeStart;
    const back = Math.max(foot + FREEFORM_MIN_DEPTH_MM, Math.min(foot + settings.blockDepthMm, edgeEnd - FREEFORM_MIN_DEPTH_MM));
    const neededHeight = ledHeight * (1 - back / Math.max(back + 1e-6, edgeEnd));
    return { foot, back, end: edgeEnd, neededHeight, height: Math.min(maxBlockHeight, Math.max(minBlockHeight, neededHeight)) };
  };
  const left = shapeEdge(leftRun || run), right = shapeEdge(rightRun || run);
  if (left.neededHeight > maxBlockHeight || right.neededHeight > maxBlockHeight) return null;
  const polar = (radius, angle) => [radius * Math.cos(angle), radius * Math.sin(angle)];
  const overlapAngle = FREEFORM_OVERLAP_MM / 2 / Math.max(1, Math.min(left.foot, right.foot));
  const leftAngle = sliceCenter - halfWidth - overlapAngle, rightAngle = sliceCenter + halfWidth + overlapAngle;
  const footprint = [polar(left.foot, leftAngle), polar(right.foot, rightAngle), polar(right.back, rightAngle), polar(left.back, leftAngle)];
  if (!isConvexPolygon(footprint)) return null;
  const topHeights = [left.height, right.height, right.height, left.height];
  const centerX = footprint.reduce((sum, point) => sum + point[0], 0) / 4, centerY = footprint.reduce((sum, point) => sum + point[1], 0) / 4;
  const triangles = new TriangleBuffer(16);
  triangles.pushPrismWithTopHeights(footprint, 0, topHeights);
  return {
    shape: 'freeform', sector: 0, centerAngle: sliceCenter, facingAngle: sliceCenter, sliceCenterAngle: sliceCenter, sliceHalfAngle: slice.width / 2,
    footRadius: Math.min(left.foot, right.foot), backRadius: Math.max(left.back, right.back), shadowEnd: Math.max(left.end, right.end),
    depth: Math.max(left.back - left.foot, right.back - right.foot), width: 2 * Math.max(left.back, right.back) * Math.sin(halfWidth),
    height: Math.max(left.height, right.height), centerX, centerY, footprint, topHeights, triangles: triangles.toFloat32Array(),
    boundingRadius: Math.max(...footprint.map(([x, y]) => Math.hypot(x - centerX, y - centerY))),
  };
}

function isConvexPolygon(points) {
  let sign = 0;
  for (let index = 0; index < points.length; index++) {
    const [ax, ay] = points[index], [bx, by] = points[(index + 1) % points.length], [cx, cy] = points[(index + 2) % points.length];
    const cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(cross) < 1e-9) continue;
    if (sign === 0) sign = Math.sign(cross); else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

/** Files every obstacle under the angle buckets its footprint (and so its shadow) covers. */
function buildAngularBucketIndex(blocks) {
  const buckets = Array.from({ length: ANGULAR_BUCKET_COUNT }, () => []);
  for (const block of blocks) {
    const offsets = block.footprint.map(([x, y]) => angleDifference(Math.atan2(y, x), block.sliceCenterAngle));
    const firstAngle = block.sliceCenterAngle + Math.min(...offsets) - ANGULAR_BUCKET_MARGIN;
    const lastAngle = block.sliceCenterAngle + Math.max(...offsets) + ANGULAR_BUCKET_MARGIN;
    const firstBucket = Math.floor(firstAngle / ANGULAR_BUCKET_WIDTH), lastBucket = Math.floor(lastAngle / ANGULAR_BUCKET_WIDTH);
    for (let bucket = firstBucket; bucket <= lastBucket; bucket++) buckets[((bucket % ANGULAR_BUCKET_COUNT) + ANGULAR_BUCKET_COUNT) % ANGULAR_BUCKET_COUNT].push(block);
  }
  return buckets;
}

/** Does the segment from an LED sample to a ground point pass through this obstacle? Any shape. */
function doesRayHitObstacle(block, ledOffsetX, ledOffsetY, ledHeight, groundX, groundY) {
  if (block.shape === 'cylinder') return doesRayHitPost(block, ledOffsetX, ledOffsetY, ledHeight, groundX, groundY);
  if (block.triangles) {
    if (!isSegmentNearObstacle(block, ledOffsetX, ledOffsetY, ledHeight, groundX, groundY)) return false;
    return doesSegmentHitTriangles(block.triangles, ledOffsetX, ledOffsetY, ledHeight, groundX - ledOffsetX, groundY - ledOffsetY, -ledHeight);
  }
  return doesRayHitBlock(block, ledOffsetX, ledOffsetY, ledHeight, groundX, groundY);
}

/**
 * Cheap rejection before the triangle test: the ray is only low enough to hit the obstacle near its
 * ground end (t >= 1 - height / ledHeight); that part must pass within the obstacle's bounding circle.
 */
function isSegmentNearObstacle(block, ledOffsetX, ledOffsetY, ledHeight, groundX, groundY) {
  const lowestT = Math.max(0, 1 - block.height / ledHeight);
  const startX = ledOffsetX + (groundX - ledOffsetX) * lowestT, startY = ledOffsetY + (groundY - ledOffsetY) * lowestT;
  const segmentX = groundX - startX, segmentY = groundY - startY;
  const lengthSquared = segmentX * segmentX + segmentY * segmentY;
  const along = lengthSquared > 0 ? Math.min(1, Math.max(0, ((block.centerX - startX) * segmentX + (block.centerY - startY) * segmentY) / lengthSquared)) : 0;
  return Math.hypot(startX + segmentX * along - block.centerX, startY + segmentY * along - block.centerY) <= block.boundingRadius;
}

/** Möller-Trumbore test of the segment origin + t * direction (0 <= t <= 1) against a triangle list. */
function doesSegmentHitTriangles(triangles, originX, originY, originZ, directionX, directionY, directionZ) {
  for (let offset = 0; offset < triangles.length; offset += 9) {
    const ax = triangles[offset], ay = triangles[offset + 1], az = triangles[offset + 2];
    const edge1X = triangles[offset + 3] - ax, edge1Y = triangles[offset + 4] - ay, edge1Z = triangles[offset + 5] - az;
    const edge2X = triangles[offset + 6] - ax, edge2Y = triangles[offset + 7] - ay, edge2Z = triangles[offset + 8] - az;
    const pX = directionY * edge2Z - directionZ * edge2Y, pY = directionZ * edge2X - directionX * edge2Z, pZ = directionX * edge2Y - directionY * edge2X;
    const determinant = edge1X * pX + edge1Y * pY + edge1Z * pZ;
    if (Math.abs(determinant) < 1e-12) continue;
    const inverse = 1 / determinant;
    const tX = originX - ax, tY = originY - ay, tZ = originZ - az;
    const u = (tX * pX + tY * pY + tZ * pZ) * inverse;
    if (u < 0 || u > 1) continue;
    const qX = tY * edge1Z - tZ * edge1Y, qY = tZ * edge1X - tX * edge1Z, qZ = tX * edge1Y - tY * edge1X;
    const v = (directionX * qX + directionY * qY + directionZ * qZ) * inverse;
    if (v < 0 || u + v > 1) continue;
    const t = (edge2X * qX + edge2Y * qY + edge2Z * qZ) * inverse;
    if (t >= 0 && t <= 1) return true;
  }
  return false;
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

/** Colour of a block on the height scale, from short (light) to tall (dark), as [r, g, b]. */
function blockColourRgb(height, design) {
  const span = Math.max(1e-6, design.tallestBlock - design.minBlockHeightUsed);
  const mix = Math.min(1, Math.max(0, (height - design.minBlockHeightUsed) / span));
  return BLOCK_SHORT_RGB.map((short, channel) => Math.round(short + (BLOCK_TALL_RGB[channel] - short) * mix));
}
function blockColour(height, design, alpha) {
  const rgb = blockColourRgb(height, design);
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

/** Stats rows for the hidden-shape mode (lamp-off look); empty when the mode is off or has no look picture yet. */
function describeLampOffLook(design) {
  const lookSummary = design.scatterSummary && design.scatterSummary.look;
  if (!lookSummary) return design.settings.lampOffLookId !== LOOK_NONE_ID ? [{ label: 'Hidden look', value: 'no look picture yet: pick a pair or load one', isWarning: true }] : [];
  return [
    { label: 'Hidden look match', value: formatPercent(lookSummary.match), isWarning: lookSummary.match < 0.4 },
    { label: 'Hidden look that fits in the shadow', value: formatPercent(lookSummary.reachableShare), isWarning: lookSummary.reachableShare < 0.8 },
    ...(lookSummary.reliefErrorMm === undefined ? [] : [
      { label: 'Relief height error', value: `${lookSummary.reliefErrorMm.toFixed(1)} mm`, isWarning: lookSummary.reliefErrorMm > 15 },
      { label: 'Relief height the shadow allows', value: formatPercent(lookSummary.reachableReliefShare), isWarning: lookSummary.reachableReliefShare < 0.6 },
    ]),
  ];
}
