/* Picture mask helpers shared by the hidden-shape features (look strategies, custom pairs, name in a face, prompts).
 * A "draw function" paints a picture in the 1200 x 800 design space of the test pictures (js/test-pictures.js):
 * draw(context) with black ink on white. A "mask" is the same picture as a grid of 0 / 1 (1 = ink).
 * Loaded after test-pictures.js, which defines the design size and the ink colour. */
'use strict';

const MASK_INK_MAX_CHANNEL_VALUE = 128;   // a pixel whose red channel is below this counts as ink

/** Paints a draw function onto a canvas: white paper first, then the picture scaled from the design space to the canvas size. */
function paintDrawFunction(canvas, draw) {
  const context = canvas.getContext('2d');
  context.fillStyle = PAPER; context.fillRect(0, 0, canvas.width, canvas.height);
  context.save();
  context.scale(canvas.width / TEST_PICTURE_WIDTH, canvas.height / TEST_PICTURE_HEIGHT);
  draw(context, TEST_PICTURE_WIDTH, TEST_PICTURE_HEIGHT);
  context.restore();
}

/** A canvas holding what a draw function paints, at `scale` times the design size. */
function canvasFromDraw(draw, scale = 1) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(TEST_PICTURE_WIDTH * scale); canvas.height = Math.round(TEST_PICTURE_HEIGHT * scale);
  paintDrawFunction(canvas, draw);
  return canvas;
}

/** A draw function for a canvas that already holds a picture (black on white); it is stretched over the whole design canvas. */
function canvasDrawFunction(canvas) {
  return (context) => { context.drawImage(canvas, 0, 0, TEST_PICTURE_WIDTH, TEST_PICTURE_HEIGHT); };
}

/** Renders a draw function at `scale` and returns { width, height, ink: Uint8Array } with 1 = ink. */
function renderInkMask(draw, scale) {
  const canvas = canvasFromDraw(draw, scale);
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const ink = new Uint8Array(canvas.width * canvas.height);
  for (let index = 0; index < ink.length; index++) ink[index] = pixels[index * 4] < MASK_INK_MAX_CHANNEL_VALUE ? 1 : 0;
  return { width: canvas.width, height: canvas.height, ink };
}

/** Keeps only the ink of `lookCanvas` that is also ink in `shadowCanvas` (both black on white, same size). Returns a new canvas. */
function intersectInk(lookCanvas, shadowCanvas) {
  const width = lookCanvas.width, height = lookCanvas.height;
  const look = lookCanvas.getContext('2d').getImageData(0, 0, width, height);
  const shadow = shadowCanvas.getContext('2d').getImageData(0, 0, width, height).data;
  for (let index = 0; index < width * height; index++) {
    if (look.data[index * 4] < MASK_INK_MAX_CHANNEL_VALUE && shadow[index * 4] >= MASK_INK_MAX_CHANNEL_VALUE) look.data[index * 4] = look.data[index * 4 + 1] = look.data[index * 4 + 2] = 255;
  }
  const result = document.createElement('canvas');
  result.width = width; result.height = height;
  result.getContext('2d').putImageData(look, 0, 0);
  return result;
}

/** Distance (in pixels, chamfer approximation) from each pixel to the nearest pixel where `isTarget` is 1. */
function distanceToNearest(isTarget, width, height) {
  const distance = new Float32Array(width * height);
  const far = width + height;
  for (let index = 0; index < distance.length; index++) distance[index] = isTarget[index] ? 0 : far;
  const orthogonal = 1, diagonal = Math.SQRT2;
  const relax = (x, y, neighbourX, neighbourY, cost) => {
    if (neighbourX < 0 || neighbourY < 0 || neighbourX >= width || neighbourY >= height) return;
    const candidate = distance[neighbourY * width + neighbourX] + cost;
    if (candidate < distance[y * width + x]) distance[y * width + x] = candidate;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    relax(x, y, x - 1, y, orthogonal); relax(x, y, x, y - 1, orthogonal); relax(x, y, x - 1, y - 1, diagonal); relax(x, y, x + 1, y - 1, diagonal);
  }
  for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
    relax(x, y, x + 1, y, orthogonal); relax(x, y, x, y + 1, orthogonal); relax(x, y, x + 1, y + 1, diagonal); relax(x, y, x - 1, y + 1, diagonal);
  }
  return distance;
}

/** The distance to the nearest ink-free pixel for every pixel, i.e. how deep inside the ink each pixel lies (0 outside). */
const depthInsideInk = (ink, width, height) => distanceToNearest(ink.map((value) => 1 - value), width, height);
