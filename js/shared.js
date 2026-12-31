/* Shadow art: shared constants, settings schema and geometry helpers.
 * Plain browser script (no build step); loaded before the engines and app.js. */
'use strict';

/* ------------------------------------------------------------------ *
 * Shared constants (engine-specific ones live in their engine file)
 * ------------------------------------------------------------------ */
const SETTINGS_STORAGE_KEY = 'shadow-art:v2';
const MAX_IMAGE_SIDE_PX = 1000;
const SIMULATION_LONG_SIDE_PX = 640;
const LED_SAMPLE_COUNT = 8;
const GOLDEN_ANGLE_RAD = 2.399963229728653;
const REGENERATE_DEBOUNCE_MS = 350;
const QUICK_PREVIEW_LONG_SIDE_PX = 320; // simulation size while a slider is being dragged
const LED_NUDGE_SMALL_PX = 2;
const LED_NUDGE_LARGE_PX = 20;
const WALL_LIT_RGB = [243, 231, 210];
const WALL_SHADOW_RGB = [38, 36, 40];
const MISSING_SHADOW_RGB = [224, 71, 58];
const EXTRA_SHADOW_RGB = [54, 120, 214];

const CYLINDER_ENGINE_ID = 'cylinder-stencil';
const BLOCKS_ENGINE_ID = 'standing-blocks';
const ONLY_CYLINDER = [CYLINDER_ENGINE_ID];
const ONLY_BLOCKS = [BLOCKS_ENGINE_ID];
const TERRAIN_ENGINE_ID = 'terrain-board';
const ONLY_TERRAIN = [TERRAIN_ENGINE_ID];
const BLOCKS_AND_TERRAIN = [BLOCKS_ENGINE_ID, TERRAIN_ENGINE_ID];

const DEFAULT_SETTINGS = {
  engineId: BLOCKS_ENGINE_ID,
  wallImageWidthMm: 400, darknessThreshold: 0.5, invertImage: false, shadowBias: 0.5,
  // Picture cleanup (for photos of drawings)
  autoThreshold: false, pictureBlurPx: 0, lightingCorrectionPx: 0, growShrinkPx: 0, fillEnclosedAreas: false, removeSpecksPx: 0,
  ledDistanceMm: 120, ledEmitterSizeMm: 1.5, realisticFalloff: false,
  // Cylinder stencil
  tubeRadiusMm: 35, wallThicknessMm: 1.2, cellSizeMm: 0.6,
  baseHeightMm: 5, rimHeightMm: 2,
  islandMode: 'show', skinThicknessMm: 0.4, supportRibCount: 3, supportRibWidthMm: 1.2,
  includeLedBridge: true, ledBodyHeightMm: 2,
  // Standing blocks
  blockSectorCount: 120, blockDepthMm: 6, minBlockHeightMm: 1.5, maxBlockHeightMm: 90,
  lampKeepOutRadiusMm: 20, minShadowLengthMm: 3, blockShape: 'box', blockWidthPercent: 100, maxBlockRotationDeg: 0,
  blockLayoutStyle: 'organic', layoutRandomness: 0.6, layoutSeed: 1, detailStrategy: 'finer-outside', pegWidthMm: 4, placementStrategy: 'scattered', learningSteps: 3000,
  includeGroundPlate: true, groundPlateThicknessMm: 2,
  // Terrain board
  terrainMaxReliefMm: 60, terrainCellMm: 1, terrainBaseThicknessMm: 3, terrainClearanceMm: 0.6, terrainShadowTiltPercent: 12, terrainFloorStyle: 'rolling-hills', terrainHillHeightMm: 8, terrainHillSizeMm: 60, terrainCrestLeadMm: 1,
  // Hidden shape: what the blocks look like with the lamp off (scattered placement only)
  lampOffLookId: 'none', lookStrength: 8, lookDensityPercent: 45, lookCellMm: 8, lookReliefMaxMm: 60, lookReliefStrength: 10,
};

/** Form schema, grouped by fieldset. Fields without `engines` are shared by every engine.
 *  Fields with `slider: [min, max]` also get a live slider under the wall preview.
 *  `essential: true` fields are the only ones shown in Simple mode. */
const SETTINGS_SCHEMA = [
  { group: 'Engine', key: 'engineId', type: 'engine' },
  { group: 'Picture', key: 'wallImageWidthMm', essential: true, slider: [100, 1200], label: 'Picture width on the surface', unit: 'mm', min: 50, max: 3000, step: 10 },
  { group: 'Picture', key: 'darknessThreshold', essential: true, affectsPicture: true, slider: [0.1, 0.9], label: 'Dark threshold', hint: '0 to 1; darker than this becomes shadow', min: 0.05, max: 0.95, step: 0.05 },
  { group: 'Picture', key: 'shadowBias', essential: true, slider: [0, 1], label: 'Missing vs. extra shadow', hint: '0 = never extra shadow, 1 = never missing shadow', min: 0, max: 1, step: 0.05,
    formatValue: (value) => `${value < 0.35 ? 'avoid extra' : value > 0.65 ? 'avoid missing' : 'balanced'} ${value.toFixed(2)}` },
  { group: 'Picture', key: 'invertImage', essential: true, affectsPicture: true, panel: true, type: 'check', label: 'Invert (light parts become shadow)' },
  { group: 'Photo cleanup', key: 'autoThreshold', affectsPicture: true, panel: true, type: 'check', label: 'Pick the dark threshold automatically' },
  { group: 'Photo cleanup', key: 'lightingCorrectionPx', affectsPicture: true, slider: [0, 150], label: 'Even out lighting', hint: 'for photos: removes shading across the paper (0 = off)', unit: 'px', min: 0, max: 300, step: 5 },
  { group: 'Photo cleanup', key: 'pictureBlurPx', affectsPicture: true, slider: [0, 6], label: 'Smooth noise', unit: 'px', min: 0, max: 20, step: 1 },
  { group: 'Photo cleanup', key: 'growShrinkPx', affectsPicture: true, slider: [-6, 6], label: 'Thicken (+) or thin (-) lines', unit: 'px', min: -20, max: 20, step: 1 },
  { group: 'Photo cleanup', key: 'removeSpecksPx', affectsPicture: true, slider: [0, 40], label: 'Remove specks smaller than', unit: 'px', min: 0, max: 200, step: 1 },
  { group: 'Photo cleanup', key: 'fillEnclosedAreas', affectsPicture: true, panel: true, type: 'check', label: 'Fill outlines into solid shapes' },
  { group: 'Lamp', key: 'ledDistanceMm', essential: true, slider: [30, 400], label: 'LED height above the surface', hint: 'the wall or the ground the shadow falls on', unit: 'mm', min: 10, max: 1000, step: 5 },
  { group: 'Lamp', key: 'ledEmitterSizeMm', impactNotMeasured: true, slider: [0, 8], label: 'LED emitter size', hint: 'bigger means softer edges', unit: 'mm', min: 0, max: 20, step: 0.1 },
  { group: 'Lamp', key: 'realisticFalloff', type: 'check', label: 'Realistic brightness (dimmer far from the lamp)' },

  { group: 'Shade', engines: ONLY_CYLINDER, key: 'tubeRadiusMm', essential: true, slider: [10, 80], label: 'Tube inner radius', unit: 'mm', min: 5, max: 300, step: 1 },
  { group: 'Shade', engines: ONLY_CYLINDER, key: 'wallThicknessMm', slider: [0.6, 3], label: 'Wall thickness', unit: 'mm', min: 0.4, max: 6, step: 0.1 },
  { group: 'Shade', engines: ONLY_CYLINDER, key: 'cellSizeMm', essential: true, slider: [0.3, 3], label: 'Cut-out resolution', hint: 'about your nozzle width', unit: 'mm', min: 0.2, max: 5, step: 0.05 },
  { group: 'Shade', engines: ONLY_CYLINDER, key: 'baseHeightMm', slider: [0, 20], label: 'Base ring height', unit: 'mm', min: 0, max: 50, step: 0.5 },
  { group: 'Shade', engines: ONLY_CYLINDER, key: 'rimHeightMm', slider: [0.4, 10], label: 'Top rim height', unit: 'mm', min: 0.4, max: 20, step: 0.2 },
  { group: 'Printing', engines: ONLY_CYLINDER, key: 'islandMode', essential: true, type: 'select', label: 'Floating islands', options: [['show', 'Show them in red'], ['remove', 'Remove them'], ['skin', 'Add thin backing skin (print in clear)']] },
  { group: 'Printing', engines: ONLY_CYLINDER, key: 'skinThicknessMm', label: 'Backing skin thickness', unit: 'mm', min: 0.2, max: 2, step: 0.1 },
  { group: 'Printing', engines: ONLY_CYLINDER, key: 'supportRibCount', label: 'Support ribs if the rim floats', hint: 'only added when needed', min: 1, max: 12, step: 1 },
  { group: 'Printing', engines: ONLY_CYLINDER, key: 'supportRibWidthMm', label: 'Support rib width', unit: 'mm', min: 0.4, max: 5, step: 0.1 },
  { group: 'Printing', engines: ONLY_CYLINDER, key: 'includeLedBridge', type: 'check', label: 'Add LED bridge (holds LED facing the wall)' },
  { group: 'Printing', engines: ONLY_CYLINDER, key: 'ledBodyHeightMm', label: 'LED + board height', unit: 'mm', min: 0.5, max: 20, step: 0.5 },

  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'blockSectorCount', essential: true, slider: [24, 360], label: 'Blocks around the circle', hint: '"same slices everywhere" only; more means finer detail, thinner blocks', min: 12, max: 720, step: 1 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'placementStrategy', essential: true, panel: true, type: 'select', label: 'Placement', options: [['scattered', 'Scattered (learned)'], ['rings', 'Rings around the lamp']] },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'learningSteps', essential: true, slider: [0, 20000], label: 'Learning steps', hint: 'scattered only: more steps, better fit, slower', min: 0, max: 100000, step: 500 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'detailStrategy', essential: true, panel: true, type: 'select', label: 'Detail', options: [['finer-outside', 'Finer further out'], ['uniform', 'Same slices everywhere']] },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'pegWidthMm', essential: true, slider: [0.8, 15], label: 'Peg width', hint: '"finer further out" only: how wide each piece is', unit: 'mm', min: 0.3, max: 50, step: 0.1 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'blockLayoutStyle', essential: true, panel: true, type: 'select', label: 'Layout style', options: [['organic', 'Organic (random)'], ['regular', 'Regular rings']] },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'layoutRandomness', essential: true, slider: [0, 1], label: 'Randomness', hint: 'organic style only: 0 = regular, 1 = wild', min: 0, max: 1, step: 0.05 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'layoutSeed', essential: true, slider: [1, 99], label: 'Random pattern number', hint: 'try another to reshuffle the layout', min: 1, max: 9999, step: 1 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'blockShape', essential: true, panel: true, type: 'select', label: 'Obstacle shape', options: [['box', 'Rectangular blocks'], ['cylinder', 'Round posts'], ['freeform', 'Free-form (3D printed, exact)']] },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'blockWidthPercent', slider: [30, 150], label: 'Block thickness (share of its slice)', hint: 'under 100 % leaves light gaps, over 100 % overlaps', unit: '%', min: 10, max: 200, step: 5 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'maxBlockRotationDeg', slider: [0, 60], label: 'Max turn away from the lamp', hint: 'each block picks the best angle within this limit (boxes only)', unit: '°', min: 0, max: 90, step: 5 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'blockDepthMm', slider: [2, 30], label: 'Block depth (toward the lamp)', unit: 'mm', min: 1, max: 50, step: 0.5 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'minBlockHeightMm', slider: [0.4, 30], label: 'Shortest block', unit: 'mm', min: 0.4, max: 50, step: 0.1 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'maxBlockHeightMm', essential: true, slider: [10, 300], label: 'Tallest block', hint: 'kept below the LED', unit: 'mm', min: 2, max: 900, step: 1 },
  { group: 'Blocks', engines: BLOCKS_AND_TERRAIN, key: 'lampKeepOutRadiusMm', slider: [0, 100], label: 'Keep clear around the lamp', unit: 'mm', min: 0, max: 300, step: 1 },
  { group: 'Blocks', engines: ONLY_BLOCKS, key: 'minShadowLengthMm', slider: [1, 20], label: 'Ignore shadow bits shorter than', unit: 'mm', min: 0.5, max: 50, step: 0.5 },
  { group: 'Hidden shape', engines: ONLY_BLOCKS, key: 'lampOffLookId', essential: true, panel: true, type: 'select', label: 'Look with the lamp off', hint: 'scattered placement only; pick a hidden pair below or load your own look picture',
    options: [['none', 'Off: just the shadow'], ['top-view-dots', 'Top view: the blocks draw a second picture'], ['relief', 'Relief: the blocks also form a 3D mound']] },
  { group: 'Hidden shape', engines: ONLY_BLOCKS, key: 'lookStrength', essential: true, impactNotMeasured: true, slider: [0, 10], label: 'How much the look matters', hint: 'higher draws the hidden picture better but may cost shadow match', min: 0, max: 30, step: 0.5 },
  { group: 'Hidden shape', engines: ONLY_BLOCKS, key: 'lookDensityPercent', impactNotMeasured: true, slider: [10, 100], label: 'How full the hidden picture is', hint: 'share of its solid parts covered by blocks; more blocks, bolder picture', unit: '%', min: 5, max: 100, step: 1 },
  { group: 'Hidden shape', engines: ONLY_BLOCKS, key: 'lookCellMm', impactNotMeasured: true, slider: [3, 20], label: 'Hidden picture detail size', hint: 'smaller keeps finer detail but needs more blocks; 3 mm for letters', unit: 'mm', min: 2, max: 40, step: 0.5 },
  { group: 'Hidden shape', engines: ONLY_BLOCKS, key: 'lookReliefMaxMm', impactNotMeasured: true, slider: [10, 120], label: 'Relief height', hint: 'relief look only: height of the tallest part of the hidden mound; capped where it would spoil the shadow', unit: 'mm', min: 5, max: 300, step: 1 },
  { group: 'Hidden shape', engines: ONLY_BLOCKS, key: 'lookReliefStrength', impactNotMeasured: true, slider: [0, 20], label: 'How closely heights follow the relief', hint: 'relief look only', min: 0, max: 60, step: 0.5 },
  { group: 'Terrain', engines: ONLY_TERRAIN, key: 'terrainMaxReliefMm', essential: true, slider: [10, 150], label: 'Tallest ridge above the floor', hint: 'taller ridges throw longer shadows, so fewer ridges in a row; kept below the LED', unit: 'mm', min: 5, max: 400, step: 1 },
  { group: 'Terrain', engines: ONLY_TERRAIN, key: 'terrainCellMm', essential: true, slider: [0.8, 4], label: 'Surface detail (grid cell)', hint: 'smaller is sharper but a bigger file and slower', unit: 'mm', min: 0.4, max: 8, step: 0.1 },
  { group: 'Terrain', engines: ONLY_TERRAIN, key: 'terrainFloorStyle', essential: true, panel: true, type: 'select', label: 'Floor style', options: [['flat', 'Flat floor'], ['rolling-hills', 'Rolling hills']] },
  { group: 'Terrain', engines: ONLY_TERRAIN, key: 'terrainHillHeightMm', slider: [0, 25], label: 'Hill height', hint: 'rolling hills only; hills keep away from the shadows', unit: 'mm', min: 0, max: 60, step: 0.5 },
  { group: 'Terrain', engines: ONLY_TERRAIN, key: 'terrainHillSizeMm', slider: [20, 150], label: 'Hill size', hint: 'rolling hills only: distance from hill to hill', unit: 'mm', min: 10, max: 400, step: 5 },
  { group: 'Terrain', engines: ONLY_TERRAIN, key: 'terrainClearanceMm', impactNotMeasured: true, slider: [0.2, 2], label: 'Shadow safety margin', hint: 'how far under the light ray the shaded slopes sit', unit: 'mm', min: 0.1, max: 3, step: 0.1 },
  { group: 'Terrain', engines: ONLY_TERRAIN, key: 'terrainShadowTiltPercent', impactNotMeasured: true, slider: [0, 15], label: 'Shaded slope extra steepness', hint: 'how much steeper the shaded slopes fall than the light ray; keeps them dark, also when the lamp hangs a few mm too high', unit: '%', min: 0, max: 40, step: 0.5 },
  { group: 'Terrain', engines: ONLY_TERRAIN, key: 'terrainCrestLeadMm', impactNotMeasured: true, slider: [0, 4], label: 'Ridge edge placement', hint: 'moves each ridge front this far toward the lamp so its lit line falls outside the shadow', unit: 'mm', min: 0, max: 10, step: 0.25 },
  { group: 'Printing', engines: ONLY_TERRAIN, key: 'terrainBaseThicknessMm', slider: [1, 10], label: 'Solid base under the floor', unit: 'mm', min: 0.6, max: 30, step: 0.2 },
  { group: 'Printing', engines: ONLY_BLOCKS, key: 'includeGroundPlate', type: 'check', label: 'Ground plate under the blocks (one printed piece)' },
  { group: 'Printing', engines: ONLY_BLOCKS, key: 'groundPlateThicknessMm', slider: [0.6, 6], label: 'Ground plate thickness', unit: 'mm', min: 0.6, max: 10, step: 0.2 },
];

/* ------------------------------------------------------------------ *
 * Small geometry helpers
 * ------------------------------------------------------------------ */

/** Growable flat list of triangles (9 floats each), avoids huge JS arrays. */
class TriangleBuffer {
  constructor(initialTriangles = 65536) { this.data = new Float32Array(initialTriangles * 9); this.triangleCount = 0; }
  ensureCapacity(extraTriangles) {
    const needed = (this.triangleCount + extraTriangles) * 9;
    if (needed <= this.data.length) return;
    let newLength = this.data.length * 2;
    while (newLength < needed) newLength *= 2;
    const grown = new Float32Array(newLength);
    grown.set(this.data);
    this.data = grown;
  }
  pushTriangle(a, b, c) {
    this.ensureCapacity(1);
    const offset = this.triangleCount * 9;
    this.data.set(a, offset); this.data.set(b, offset + 3); this.data.set(c, offset + 6);
    this.triangleCount++;
  }
  /** Adds quad a-b-c-d, wound so its normal points away from insidePoint. */
  pushQuadFacingAwayFrom(a, b, c, d, insidePoint) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const cx = (a[0] + b[0] + c[0] + d[0]) / 4 - insidePoint[0];
    const cy = (a[1] + b[1] + c[1] + d[1]) / 4 - insidePoint[1];
    const cz = (a[2] + b[2] + c[2] + d[2]) / 4 - insidePoint[2];
    if (nx * cx + ny * cy + nz * cz >= 0) { this.pushTriangle(a, b, c); this.pushTriangle(a, c, d); }
    else { this.pushTriangle(a, c, b); this.pushTriangle(a, d, c); }
  }
  /** Axis-aligned closed box. */
  pushBox(minX, minY, minZ, maxX, maxY, maxZ) {
    const corner = (i) => [i & 1 ? maxX : minX, i & 2 ? maxY : minY, i & 4 ? maxZ : minZ];
    const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    const faces = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]];
    for (const face of faces) this.pushQuadFacingAwayFrom(...face.map(corner), center);
  }
  /**
   * Box standing upright, rotated about the vertical axis.
   * `radialAngle` points the box's depth axis; width runs across it.
   */
  pushRotatedBox(centerX, centerY, radialAngle, depth, width, bottomZ, topZ) {
    const cosine = Math.cos(radialAngle), sine = Math.sin(radialAngle);
    const footprint = [[-depth / 2, -width / 2], [depth / 2, -width / 2], [depth / 2, width / 2], [-depth / 2, width / 2]]
      .map(([along, across]) => [centerX + along * cosine - across * sine, centerY + along * sine + across * cosine]);
    this.pushPrism(footprint, bottomZ, topZ);
  }
  /** Closed vertical prism over a convex footprint polygon [[x, y], ...]. */
  pushPrism(footprint, bottomZ, topZ) {
    const center = [footprint.reduce((sum, p) => sum + p[0], 0) / footprint.length, footprint.reduce((sum, p) => sum + p[1], 0) / footprint.length, (bottomZ + topZ) / 2];
    const bottomCenter = [center[0], center[1], bottomZ], topCenter = [center[0], center[1], topZ];
    for (let index = 0; index < footprint.length; index++) {
      const [ax, ay] = footprint[index], [bx, by] = footprint[(index + 1) % footprint.length];
      this.pushQuadFacingAwayFrom([ax, ay, bottomZ], [bx, by, bottomZ], [bx, by, topZ], [ax, ay, topZ], center);
      this.pushTriangleFacingAwayFrom([ax, ay, topZ], [bx, by, topZ], topCenter, center);
      this.pushTriangleFacingAwayFrom([ax, ay, bottomZ], [bx, by, bottomZ], bottomCenter, center);
    }
  }
  /** Closed prism over a convex footprint whose top corners have their own heights (sloped top). */
  pushPrismWithTopHeights(footprint, bottomZ, topHeights) {
    const count = footprint.length;
    const lowestTop = Math.min(...topHeights);
    const inside = [footprint.reduce((sum, p) => sum + p[0], 0) / count, footprint.reduce((sum, p) => sum + p[1], 0) / count, (bottomZ + lowestTop) / 2];
    const top = footprint.map(([x, y], index) => [x, y, topHeights[index]]);
    const bottom = footprint.map(([x, y]) => [x, y, bottomZ]);
    for (let index = 0; index < count; index++) {
      const next = (index + 1) % count;
      this.pushQuadFacingAwayFrom(bottom[index], bottom[next], top[next], top[index], inside);
    }
    for (let index = 1; index < count - 1; index++) {
      this.pushTriangleFacingAwayFrom(top[0], top[index], top[index + 1], inside);
      this.pushTriangleFacingAwayFrom(bottom[0], bottom[index], bottom[index + 1], inside);
    }
  }
  pushTriangleFacingAwayFrom(a, b, c, insidePoint) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const dx = (a[0] + b[0] + c[0]) / 3 - insidePoint[0], dy = (a[1] + b[1] + c[1]) / 3 - insidePoint[1], dz = (a[2] + b[2] + c[2]) / 3 - insidePoint[2];
    if (nx * dx + ny * dy + nz * dz >= 0) this.pushTriangle(a, b, c); else this.pushTriangle(a, c, b);
  }
  toFloat32Array() { return this.data.slice(0, this.triangleCount * 9); }
}

/** Evenly spread points on a disc (Vogel spiral), used to model a non-point LED. */
function makeLedSampleOffsets(emitterSizeMm) {
  if (!(emitterSizeMm > 0)) return [[0, 0]];
  const radius = emitterSizeMm / 2;
  return Array.from({ length: LED_SAMPLE_COUNT }, (_, index) => {
    const distance = Math.sqrt((index + 0.5) / LED_SAMPLE_COUNT) * radius;
    const angle = index * GOLDEN_ANGLE_RAD;
    return [distance * Math.cos(angle), distance * Math.sin(angle)];
  });
}

/** A fraction (0..1) as a whole-number percentage text, e.g. 0.874 -> "87 %". */
const formatPercent = (fraction) => `${Math.round(fraction * 100)} %`;

/** Text made safe to put into HTML, also inside a quoted attribute. */
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

/** Small deterministic random generator (LCG): same seed, same sequence. */
function createSeededRandom(seed) {
  let value = seed >>> 0;
  return () => { value = (value * 1664525 + 1013904223) >>> 0; return value / 4294967296; };
}

/**
 * How many of `sampleCount` samples must be dark before a piece blocks light.
 * shadowBias 0 = all of them (no extra shadow), 0.5 = majority, 1 = any one (no missing shadow).
 */
function requiredDarkVotes(sampleCount, shadowBias) {
  return Math.max(1, Math.min(sampleCount, Math.ceil(sampleCount * (1 - shadowBias) + 1e-9)));
}

/** True when the target picture is dark (should be shadow) at image pixel (x, y). Outside the picture = lit. */
function isTargetDarkAt(target, xPx, yPx) {
  const column = Math.floor(xPx), row = Math.floor(yPx);
  if (column < 0 || row < 0 || column >= target.widthPx || row >= target.heightPx) return false;
  return target.darkMask[row * target.widthPx + column] === 1;
}

/* ------------------------------------------------------------------ *
 * Shade engines (strategy pattern)
 *
 * An engine turns (settings, target picture, LED position) into a
 * printable shade. Each engine object provides:
 *   id, label, description
 *   plan(settings, target, ledPosition)            -> design (throws Error with a friendly message)
 *   shadowCoverageAt(design, wallX, wallY, ledOffX, ledOffY) -> 0..1 for one LED sample,
 *        wall coordinates in mm relative to the point under the LED (x right, y up)
 *   buildTriangles(design)                          -> Float32Array, 9 floats per triangle, mm,
 *        z = distance from wall (the wall side prints on the bed)
 *   drawMap(design, canvas)                         -> flat map (stencil / top view)
 *   drawWallOverlay(design, context, markerScale, view) -> extra marks on the wall view
 *   summarize(design)                               -> [{label, value, isWarning}]
 *   extraFiles(design)                              -> [{name, content}] added to the download zip
 *   mapInfo {title, caption, legendHtml}, viewNote, targetLegendHtml, meshColor
 * The design must carry viewRadiusMm and totalHeightMm for the 3D view.
 * Register new engines in SHADE_ENGINES (e.g. a dome shade, or one that
 * exports an OpenSCAD / build123d script instead of building the mesh here).
 * ------------------------------------------------------------------ */

