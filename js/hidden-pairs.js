/* Hidden-shape pairs: ready-made combinations of two pictures.
 * The lamp-off look is what the blocks draw when the lamp is off; the shadow is what appears when it is on.
 * Both are drawn in code on the 1200 x 800 test-picture canvas (black ink on white), no image files.
 *
 * Rule for a good pair: the look must fit inside the dark part of the shadow picture, because a block
 * can only stand where its own shadow lands on dark parts. Pairs are ordered from simple to fun.
 * Each pair also says where the lamp goes and which settings suit it. */
'use strict';

const PAIR_CENTRE_X = 600;
const PAIR_CENTRE_Y = 400;
const HEART_CENTRE_Y = 330;     // the pairs' heart is bigger than the test-picture heart, to leave room for the hidden look
const HEART_SIZE = 420;
const PAIR_BASE_SETTINGS = {
  wallImageWidthMm: 400, engineId: BLOCKS_ENGINE_ID, placementStrategy: 'scattered', blockShape: 'box', lampOffLookId: LOOK_TOP_VIEW_DOTS_ID,
  lookStrength: DEFAULT_SETTINGS.lookStrength, lookDensityPercent: DEFAULT_SETTINGS.lookDensityPercent, lookCellMm: DEFAULT_SETTINGS.lookCellMm,
  lookReliefMaxMm: DEFAULT_SETTINGS.lookReliefMaxMm, lookReliefStrength: DEFAULT_SETTINGS.lookReliefStrength,
  learningSteps: 20000, pegWidthMm: 5, blockDepthMm: 6,
  ledDistanceMm: 150, maxBlockHeightMm: 120, lampKeepOutRadiusMm: 20, layoutRandomness: 0.6, includeGroundPlate: true,
};

/** For looks made of thin strokes, such as letters: the blocks fill the strokes nearly completely and stay inside them, instead of a loose halftone. */
const FILLED_STROKES_SETTINGS = { lookDensityPercent: 95, lookStrength: 5, lookCellMm: 3 };

/** Outline of the example face profile, clockwise from the top of the head (design pixels). The bottom corners lie below the picture, so the shoulders run off its edge. */
const FACE_PROFILE_POINTS = [
  [520, 60], [640, 90], [720, 170], [745, 250], [748, 300], [762, 336], [806, 392], [792, 410], [752, 418],
  [764, 442], [756, 458], [766, 478], [752, 512], [742, 548], [702, 588], [664, 604], [656, 664], [704, 706],
  [820, 744], [920, 840], [140, 840], [200, 750], [330, 696], [404, 640], [382, 562], [300, 500],
  [254, 400], [272, 262], [354, 132], [438, 78],
];

/** A smooth closed curve through the points (Catmull-Rom turned into cubic Bezier segments). */
function smoothClosedPath(points, tension = 0.5) {
  const path = new Path2D();
  const count = points.length;
  path.moveTo(points[0][0], points[0][1]);
  for (let index = 0; index < count; index++) {
    const before = points[(index - 1 + count) % count], from = points[index], to = points[(index + 1) % count], after = points[(index + 2) % count];
    path.bezierCurveTo(
      from[0] + (to[0] - before[0]) * tension / 3, from[1] + (to[1] - before[1]) * tension / 3,
      to[0] - (after[0] - from[0]) * tension / 3, to[1] - (after[1] - from[1]) * tension / 3,
      to[0], to[1]);
  }
  path.closePath();
  return path;
}

/** Draws `paint` around the point (x, y) of the design canvas, scaled by `scale`. The painted picture has its own centre at (600, 400). */
function paintScaled(context, x, y, scale, paint) {
  context.save(); context.translate(x, y); context.scale(scale, scale); context.translate(-PAIR_CENTRE_X, -PAIR_CENTRE_Y);
  paint(context); context.restore();
}

/** Fills circles given as [x, y, radius]. */
function fillCircles(context, circles) {
  for (const [x, y, radius] of circles) { context.beginPath(); context.arc(x, y, radius, 0, 2 * Math.PI); context.fill(); }
}

/** Solid black shapes used as shadows. */
const SHADOW_SHAPES = {
  disc: (context) => { context.fillStyle = INK; context.beginPath(); context.arc(PAIR_CENTRE_X, PAIR_CENTRE_Y, 340, 0, 2 * Math.PI); context.fill(); },
  heart: (context) => { context.fillStyle = INK; context.fill(heartPath(PAIR_CENTRE_X, HEART_CENTRE_Y, HEART_SIZE)); },
  star: (context) => { context.fillStyle = INK; context.fill(starPath(PAIR_CENTRE_X, 420, 350)); },
  /** A face in profile looking right, with neck and shoulders: the built-in example for "a name hidden in a face". */
  faceProfile: (context) => { context.fillStyle = INK; context.fill(smoothClosedPath(FACE_PROFILE_POINTS)); },
  roundedSquare: (context) => {
    context.fillStyle = INK; context.beginPath();
    context.roundRect(70, 40, 1060, 720, 110); context.fill();
  },
  tree: (context) => {
    context.fillStyle = INK;
    context.beginPath(); context.ellipse(PAIR_CENTRE_X, 350, 420, 285, 0, 0, 2 * Math.PI); context.fill();
    fillCircles(context, [[300, 270, 150], [250, 440, 140], [420, 170, 145], [610, 140, 130], [790, 175, 145], [910, 285, 150], [950, 440, 140], [800, 535, 120], [400, 535, 120]]);
    context.fill(new Path2D('M540 580 L660 580 L675 720 Q690 765 760 790 L440 790 Q510 765 525 720 Z'));
  },
  house: (context) => { context.fillStyle = INK; context.fill(new Path2D('M600 40 L960 340 L890 340 L890 750 L310 750 L310 340 L240 340 Z M760 70 L840 70 L840 250 L760 185 Z')); },
  cloud: (context) => {
    context.fillStyle = INK;
    fillCircles(context, [[330, 470, 190], [530, 310, 220], [770, 340, 210], [900, 490, 170]]);
    context.fillRect(330, 440, 570, 220);
  },
};

/** Looks (the picture the blocks draw with the lamp off). */
const LOOK_DRAWINGS = {
  smiley(context) {
    context.fillStyle = INK; context.strokeStyle = INK; context.lineCap = 'round';
    context.lineWidth = 40; context.beginPath(); context.arc(PAIR_CENTRE_X, PAIR_CENTRE_Y, 290, 0, 2 * Math.PI); context.stroke();
    for (const eyeX of [480, 720]) { context.beginPath(); context.ellipse(eyeX, 320, 38, 62, 0, 0, 2 * Math.PI); context.fill(); }
    context.lineWidth = 48; context.beginPath(); context.arc(PAIR_CENTRE_X, 420, 170, 0.18 * Math.PI, 0.82 * Math.PI); context.stroke();
  },
  hill(context) {
    context.fillStyle = INK;
    context.beginPath(); context.moveTo(380, 490); context.bezierCurveTo(470, 250, 740, 250, 820, 490); context.closePath(); context.fill();
    context.beginPath(); context.arc(770, 225, 55, 0, 2 * Math.PI); context.fill();
  },
  christmasTree(context) {
    context.fillStyle = INK;
    const tier = (topY, bottomY, halfWidth) => { context.beginPath(); context.moveTo(PAIR_CENTRE_X, topY); context.lineTo(PAIR_CENTRE_X + halfWidth, bottomY); context.lineTo(PAIR_CENTRE_X - halfWidth, bottomY); context.closePath(); context.fill(); };
    tier(150, 290, 95); tier(230, 400, 135); tier(320, 520, 175);
    context.fillRect(PAIR_CENTRE_X - 28, 515, 56, 60);
  },
  catFace(context) {
    context.fillStyle = INK;
    context.beginPath(); context.ellipse(PAIR_CENTRE_X, 440, 235, 195, 0, 0, 2 * Math.PI); context.fill();
    for (const side of [-1, 1]) {
      context.beginPath(); context.moveTo(PAIR_CENTRE_X + side * 225, 360); context.lineTo(PAIR_CENTRE_X + side * 215, 150); context.lineTo(PAIR_CENTRE_X + side * 70, 270); context.closePath(); context.fill();
    }
    context.fillStyle = PAPER;
    for (const side of [-1, 1]) { context.beginPath(); context.ellipse(PAIR_CENTRE_X + side * 105, 410, 42, 48, 0, 0, 2 * Math.PI); context.fill(); }
    context.fillStyle = INK;
    for (const side of [-1, 1]) { context.beginPath(); context.ellipse(PAIR_CENTRE_X + side * 105, 412, 12, 38, 0, 0, 2 * Math.PI); context.fill(); }
    context.fillStyle = PAPER; context.beginPath(); context.moveTo(PAIR_CENTRE_X - 32, 490); context.lineTo(PAIR_CENTRE_X + 32, 490); context.lineTo(PAIR_CENTRE_X, 530); context.closePath(); context.fill();
  },
  /** Drawn as shapes, not with a font: every device then gets the same stroke thickness and the same gaps between the letters. */
  loveText(context) {
    const topY = 243, bottomY = 405, stroke = 36;
    context.fillStyle = INK; context.strokeStyle = INK; context.lineWidth = stroke;
    context.fillRect(302, topY, stroke, bottomY - topY); context.fillRect(302, bottomY - stroke, 120, stroke);
    context.beginPath(); context.ellipse(518, (topY + bottomY) / 2, 80 - stroke / 2, (bottomY - topY - stroke) / 2, 0, 0, 2 * Math.PI); context.stroke();
    context.beginPath();
    for (const [x, y] of [[608, topY], [650, topY], [683, 355], [716, topY], [758, topY], [706, bottomY], [660, bottomY]]) context.lineTo(x, y);
    context.closePath(); context.fill();
    context.fillRect(778, topY, stroke, bottomY - topY);
    for (const armY of [topY, 308, bottomY - 32]) context.fillRect(778, armY, 122, 32);
  },
  bird(context) { TEST_PICTURES.find((picture) => picture.id === 'bird').draw(context); },
  yinYang(context) {
    const radius = 240;
    context.fillStyle = INK; context.strokeStyle = INK; context.lineWidth = 22;
    context.beginPath(); context.arc(PAIR_CENTRE_X, PAIR_CENTRE_Y, radius, 0, 2 * Math.PI); context.stroke();
    context.beginPath();
    context.arc(PAIR_CENTRE_X, PAIR_CENTRE_Y, radius, Math.PI / 2, Math.PI * 1.5);
    context.arc(PAIR_CENTRE_X, PAIR_CENTRE_Y - radius / 2, radius / 2, -Math.PI / 2, Math.PI / 2);
    context.arc(PAIR_CENTRE_X, PAIR_CENTRE_Y + radius / 2, radius / 2, -Math.PI / 2, Math.PI / 2, true);
    context.fill();
    context.fillStyle = PAPER; context.beginPath(); context.arc(PAIR_CENTRE_X, PAIR_CENTRE_Y - radius / 2, radius / 6, 0, 2 * Math.PI); context.fill();
    context.fillStyle = INK; context.beginPath(); context.arc(PAIR_CENTRE_X, PAIR_CENTRE_Y + radius / 2, radius / 6, 0, 2 * Math.PI); context.fill();
  },
  skull(context) {
    context.fillStyle = INK;
    context.beginPath(); context.ellipse(PAIR_CENTRE_X, 350, 175, 150, 0, 0, 2 * Math.PI); context.fill();
    context.beginPath(); context.roundRect(PAIR_CENTRE_X - 100, 440, 200, 160, 30); context.fill();
    context.fillStyle = PAPER;
    for (const side of [-1, 1]) { context.beginPath(); context.ellipse(PAIR_CENTRE_X + side * 72, 350, 44, 50, 0, 0, 2 * Math.PI); context.fill(); }
    context.beginPath(); context.moveTo(PAIR_CENTRE_X, 400); context.lineTo(PAIR_CENTRE_X + 22, 448); context.lineTo(PAIR_CENTRE_X - 22, 448); context.closePath(); context.fill();
    for (const toothX of [-50, -17, 17, 50]) context.fillRect(PAIR_CENTRE_X + toothX - 4, 490, 8, 100);
  },
  bicycle(context) {
    context.fillStyle = INK; context.strokeStyle = INK; context.lineWidth = 34; context.lineCap = 'round'; context.lineJoin = 'round';
    for (const wheelX of [400, 800]) { context.beginPath(); context.arc(wheelX, 440, 125, 0, 2 * Math.PI); context.stroke(); }
    context.stroke(new Path2D('M400 440 L510 300 L725 300 L580 440 Z M580 440 L495 260 M800 440 L705 235 L770 220'));
    context.fill(new Path2D('M432 228 L550 228 Q575 252 545 276 L472 276 Q436 266 432 228 Z'));
    fillCircles(context, [[580, 440, 42], [400, 440, 28], [800, 440, 28]]);
  },
  anchor: (context) => paintScaled(context, PAIR_CENTRE_X, 415, 0.62, () => {
    context.fillStyle = INK; context.strokeStyle = INK; context.lineWidth = 40;
    context.beginPath(); context.arc(600, 160, 48, 0, 2 * Math.PI); context.stroke();
    context.fillRect(570, 210, 60, 410); context.fillRect(465, 265, 270, 56);
    context.fill(new Path2D('M385 440 L495 485 L455 505 C475 560 525 588 575 590 L625 590 C675 588 725 560 745 505 L705 485 L815 440 L835 560 L800 540 C760 615 690 655 600 660 C510 655 440 615 400 540 L365 560 Z'));
  }),
  key(context) {
    context.fillStyle = INK; context.strokeStyle = INK; context.lineWidth = 42;
    context.beginPath(); context.arc(455, 530, 72, 0, 2 * Math.PI); context.stroke();
    context.fillRect(530, 509, 290, 42); context.fillRect(700, 545, 40, 60); context.fillRect(780, 545, 40, 75);
  },
  lightning(context) { context.fillStyle = INK; context.fill(new Path2D('M620 180 L760 180 L690 340 L800 340 L540 620 L610 420 L500 420 Z')); },
};

const HIDDEN_PAIRS = [
  { id: 'disc-smiley', level: 'Warm-up', name: 'Plain disc, smiley face',
    description: 'A round shadow on the wall. The blocks on the floor draw a smiley.',
    shadow: SHADOW_SHAPES.disc, look: LOOK_DRAWINGS.smiley, ledAt: [0.5, 0.41], settings: {} },
  { id: 'heart-hill', level: 'Warm-up', name: 'Heart shadow, a hill and the sun',
    description: 'Lamp off: a quiet hill under the sun. Lamp on: a heart.',
    shadow: SHADOW_SHAPES.heart, look: LOOK_DRAWINGS.hill, ledAt: [0.5, 0.71], settings: {} },
  { id: 'star-tree', level: 'Easy', name: 'Star shadow, a Christmas tree',
    description: 'A tree stands there with the lamp off. Switch it on and a star lights the wall.',
    shadow: SHADOW_SHAPES.star, look: LOOK_DRAWINGS.christmasTree, ledAt: [0.58, 0.76], settings: {} },
  { id: 'disc-cat', level: 'Easy', name: 'Full moon shadow, a cat face',
    description: 'The moon appears with the lamp on. By day the blocks are a cat.',
    shadow: SHADOW_SHAPES.disc, look: LOOK_DRAWINGS.catFace, ledAt: [0.5, 0.875], settings: {} },
  { id: 'heart-love', level: 'Medium', name: 'Heart shadow, the word LOVE',
    description: 'Blocks that spell LOVE throw a heart.',
    shadow: SHADOW_SHAPES.heart, look: LOOK_DRAWINGS.loveText, ledAt: [0.5, 0.675], settings: FILLED_STROKES_SETTINGS },
  { id: 'disc-yin-yang', level: 'Medium', name: 'Plain disc, yin and yang',
    description: 'Two swirls of blocks, one round shadow.',
    shadow: SHADOW_SHAPES.disc, look: LOOK_DRAWINGS.yinYang, ledAt: [0.5, 0.88], settings: { lampKeepOutRadiusMm: 15 } },
  { id: 'window-bird', level: 'Hard', name: 'Window shadow, a bird in flight',
    description: 'A big rounded window of shadow. Hidden in the blocks: a bird.',
    shadow: SHADOW_SHAPES.roundedSquare, look: LOOK_DRAWINGS.bird, ledAt: [0.58, 0.88], settings: { learningSteps: 30000 } },
  { id: 'heart-mound', level: 'Relief', name: 'Heart shadow, a real 3D hill',
    description: 'The blocks rise into a rounded hill with a sun. Tilt the lamp-off view to see the relief.',
    shadow: SHADOW_SHAPES.heart, look: LOOK_DRAWINGS.hill, ledAt: [0.5, 0.71], settings: { lampOffLookId: LOOK_RELIEF_ID, lookReliefMaxMm: 70 } },
  { id: 'disc-cat-relief', level: 'Relief', name: 'Full moon shadow, a plump cat',
    description: 'A cat that bulges up from the floor with the lamp off. A round moon with the lamp on.',
    shadow: SHADOW_SHAPES.disc, look: LOOK_DRAWINGS.catFace, ledAt: [0.5, 0.875], settings: { lampOffLookId: LOOK_RELIEF_ID, lookReliefMaxMm: 50 } },
  { id: 'cloud-lightning', level: 'Easy', name: 'Cloud shadow, a lightning bolt',
    description: 'A bolt of blocks by day, a storm cloud by lamplight.',
    shadow: SHADOW_SHAPES.cloud, look: LOOK_DRAWINGS.lightning, ledAt: [0.3, 0.6], settings: FILLED_STROKES_SETTINGS },
  { id: 'house-key', level: 'Medium', name: 'House shadow, a key',
    description: 'For a new home: a key on the table, a house when the lamp goes on.',
    shadow: SHADOW_SHAPES.house, look: LOOK_DRAWINGS.key, ledAt: [0.5, 0.4], settings: FILLED_STROKES_SETTINGS },
  { id: 'heart-anchor', level: 'Medium', name: 'Heart shadow, an anchor',
    description: 'An anchor for a sailor, with a heart hidden in its shadow.',
    shadow: SHADOW_SHAPES.heart, look: LOOK_DRAWINGS.anchor, ledAt: [0.34, 0.32], settings: FILLED_STROKES_SETTINGS },
  { id: 'tree-bicycle', level: 'Hard', name: 'Tree shadow, a bicycle',
    description: 'A bicycle leans there by day. At night it grows into a big tree.',
    shadow: SHADOW_SHAPES.tree, look: LOOK_DRAWINGS.bicycle, ledAt: [0.5, 0.18], settings: { ...FILLED_STROKES_SETTINGS, learningSteps: 30000 } },
  { id: 'heart-skull', level: 'Hard', name: 'Heart shadow, a skull',
    description: 'Sweet on the wall, spooky on the floor.',
    shadow: SHADOW_SHAPES.heart, look: LOOK_DRAWINGS.skull, ledAt: [0.5, 0.8], settings: { learningSteps: 30000, lampKeepOutRadiusMm: 12 } },
];

/** The shadow picture of a pair, shaped like a test picture so the app can load it the same way. */
const hiddenPairShadowPicture = (pair) => ({ id: `pair-${pair.id}`, name: pair.name, ledAt: pair.ledAt, draw: pair.shadow });
