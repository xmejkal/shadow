/* "A name hidden in a face": the lamp-off look is a typed name, the shadow is a face silhouette (a profile).
 *
 * Three pure helpers, no page state:
 *   silhouetteFromPhoto(image, options)  -> a black-on-white silhouette canvas, cut out of a photo on a plain background
 *   fitNameInSilhouette(name, drawSilhouette) -> the biggest layout of the name that fits inside the silhouette
 *   findLampSpot(...)                    -> where the lamp can hang: inside the silhouette, as far from the name as possible
 * All pictures use the 1200 x 800 design space of the test pictures (js/test-pictures.js). */
'use strict';

const NAME_FACE_DESIGN_WIDTH = 1200;
const NAME_FACE_DESIGN_HEIGHT = 800;
const NAME_FACE_PHOTO_MAX_SIDE_PX = 360;       // photos are cut out at this size: plenty for a silhouette
const NAME_FACE_SILHOUETTE_MARGIN = 0.04;      // empty border kept around the cut-out
const NAME_FACE_FIT_SCALE = 0.25;              // the fitting search runs on a quarter-size picture
const NAME_FACE_FIT_MARGIN_DESIGN_PX = 14;     // the name keeps this far from the silhouette's edge
const NAME_FACE_MIN_FONT_PX = 40, NAME_FACE_MAX_FONT_PX = 520;
const NAME_FACE_FIT_STEPS = 9;                 // bisection steps on the font size
const NAME_FACE_POSITION_STEP_PX = 4;          // position search step, in quarter-size pixels
const NAME_FACE_INK_SAMPLE_STRIDE = 3;
const NAME_FACE_ALLOWED_OUTSIDE_SHARE = 0.004; // share of the name's ink allowed to poke out of the silhouette
const NAME_FACE_FONT = '900 {size}px "Arial Black", Impact, Arial, sans-serif';
const NAME_FACE_LINE_HEIGHT = 1.0;
const NAME_FACE_STROKE_SHARE = 0.2;            // bold letters: stroke thickness as a share of the font size
const NAME_FACE_BACKGROUND_BORDER_PX = 2;
const NAME_FACE_SMOOTHING_PASSES = 2;
const NAME_FACE_MIN_SUBJECT_SHARE = 0.03, NAME_FACE_MAX_SUBJECT_SHARE = 0.9;

/* ---------- Silhouette from a photo ---------- */

/** Median of a list of numbers (the list is changed). */
function medianOf(values) { values.sort((first, second) => first - second); return values[Math.floor(values.length / 2)]; }

/**
 * Cuts the person out of a photo that has a fairly plain background: whatever is not connected to the photo's
 * border through background-coloured pixels is the subject. Transparent pixels count as background.
 * options: { tolerance (colour distance 0..441, bigger = more counts as background) }.
 * Returns { canvas, subjectShare } where the canvas is black subject on white, cropped to the subject.
 */
function silhouetteFromPhoto(image, { tolerance }) {
  const scale = Math.min(1, NAME_FACE_PHOTO_MAX_SIDE_PX / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
  const width = Math.max(2, Math.round((image.naturalWidth || image.width) * scale)), height = Math.max(2, Math.round((image.naturalHeight || image.height) * scale));
  const photoCanvas = document.createElement('canvas');
  photoCanvas.width = width; photoCanvas.height = height;
  const photoContext = photoCanvas.getContext('2d');
  photoContext.drawImage(image, 0, 0, width, height);
  const pixels = photoContext.getImageData(0, 0, width, height).data;

  const borderPixelIndexes = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (x < NAME_FACE_BACKGROUND_BORDER_PX || y < NAME_FACE_BACKGROUND_BORDER_PX || x >= width - NAME_FACE_BACKGROUND_BORDER_PX || y >= height - NAME_FACE_BACKGROUND_BORDER_PX) borderPixelIndexes.push(y * width + x);
  }
  const backgroundColour = [0, 1, 2].map((channel) => medianOf(borderPixelIndexes.map((index) => pixels[index * 4 + channel])));
  const toleranceSquared = tolerance * tolerance;
  const looksLikeBackground = (index) => {
    if (pixels[index * 4 + 3] < 128) return true;
    const red = pixels[index * 4] - backgroundColour[0], green = pixels[index * 4 + 1] - backgroundColour[1], blue = pixels[index * 4 + 2] - backgroundColour[2];
    return red * red + green * green + blue * blue <= toleranceSquared;
  };

  // Flood fill the background inwards from the border.
  const isBackground = new Uint8Array(width * height);
  const stack = [];
  const visit = (index) => { if (!isBackground[index] && looksLikeBackground(index)) { isBackground[index] = 1; stack.push(index); } };
  for (const index of borderPixelIndexes) visit(index);
  while (stack.length) {
    const index = stack.pop(), x = index % width, y = Math.floor(index / width);
    if (x > 0) visit(index - 1);
    if (x < width - 1) visit(index + 1);
    if (y > 0) visit(index - width);
    if (y < height - 1) visit(index + width);
  }
  let subject = Uint8Array.from(isBackground, (value) => 1 - value);
  subject = keepLargestComponent(subject, width, height);
  for (let pass = 0; pass < NAME_FACE_SMOOTHING_PASSES; pass++) subject = majorityFilter(subject, width, height);

  let minX = width, minY = height, maxX = -1, maxY = -1, subjectCount = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!subject[y * width + x]) continue;
    subjectCount++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const subjectShare = subjectCount / (width * height);
  if (!subjectCount) return { canvas: null, subjectShare };
  const marginX = Math.round((maxX - minX + 1) * NAME_FACE_SILHOUETTE_MARGIN), marginY = Math.round((maxY - minY + 1) * NAME_FACE_SILHOUETTE_MARGIN);
  const outWidth = maxX - minX + 1 + 2 * marginX, outHeight = maxY - minY + 1 + 2 * marginY;
  const canvas = document.createElement('canvas');
  canvas.width = outWidth; canvas.height = outHeight;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; context.fillRect(0, 0, outWidth, outHeight);
  const image2d = context.getImageData(0, 0, outWidth, outHeight);
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    if (!subject[y * width + x]) continue;
    const outX = x - minX + marginX, outIndex = ((y - minY + marginY) * outWidth + outX) * 4;
    image2d.data[outIndex] = image2d.data[outIndex + 1] = image2d.data[outIndex + 2] = 0;
  }
  context.putImageData(image2d, 0, 0);
  return { canvas, subjectShare };
}

/** Keeps only the biggest connected blob of 1s (4-connected). */
function keepLargestComponent(mask, width, height) {
  const label = new Int32Array(width * height);
  let bestLabel = 0, bestSize = 0, nextLabel = 1;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start]) continue;
    const stack = [start]; label[start] = nextLabel; let size = 0;
    while (stack.length) {
      const index = stack.pop(); size++;
      const x = index % width, y = Math.floor(index / width);
      for (const neighbour of [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, y > 0 ? index - width : -1, y < height - 1 ? index + width : -1]) {
        if (neighbour >= 0 && mask[neighbour] && !label[neighbour]) { label[neighbour] = nextLabel; stack.push(neighbour); }
      }
    }
    if (size > bestSize) { bestSize = size; bestLabel = nextLabel; }
    nextLabel++;
  }
  return Uint8Array.from(label, (value) => (value === bestLabel ? 1 : 0));
}

/** 3 x 3 majority vote: smooths ragged edges and drops single-pixel specks. */
function majorityFilter(mask, width, height) {
  const result = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let votes = 0, total = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const neighbourX = x + dx, neighbourY = y + dy;
      if (neighbourX < 0 || neighbourY < 0 || neighbourX >= width || neighbourY >= height) continue;
      total++; votes += mask[neighbourY * width + neighbourX];
    }
    result[y * width + x] = votes * 2 > total ? 1 : 0;
  }
  return result;
}

/** A draw function (design space) that paints a silhouette canvas as big as it fits, centred. */
function silhouetteDrawFunction(silhouetteCanvas) {
  return (context) => {
    const margin = NAME_FACE_DESIGN_HEIGHT * NAME_FACE_SILHOUETTE_MARGIN;
    const scale = Math.min((NAME_FACE_DESIGN_WIDTH - 2 * margin) / silhouetteCanvas.width, (NAME_FACE_DESIGN_HEIGHT - 2 * margin) / silhouetteCanvas.height);
    const drawWidth = silhouetteCanvas.width * scale, drawHeight = silhouetteCanvas.height * scale;
    context.imageSmoothingEnabled = true;
    context.drawImage(silhouetteCanvas, (NAME_FACE_DESIGN_WIDTH - drawWidth) / 2, (NAME_FACE_DESIGN_HEIGHT - drawHeight) / 2, drawWidth, drawHeight);
  };
}

/* ---------- Fitting the name inside the silhouette ---------- */

/** Renders `draw` (design space) onto a small canvas; returns { width, height, ink: Uint8Array } with 1 = dark. */
function renderInkMask(draw, scale) {
  const width = Math.round(NAME_FACE_DESIGN_WIDTH * scale), height = Math.round(NAME_FACE_DESIGN_HEIGHT * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; context.fillRect(0, 0, width, height);
  context.save(); context.scale(scale, scale); draw(context); context.restore();
  const pixels = context.getImageData(0, 0, width, height).data;
  const ink = new Uint8Array(width * height);
  for (let index = 0; index < ink.length; index++) ink[index] = pixels[index * 4] < 128 ? 1 : 0;
  return { width, height, ink };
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

/** The lines the name may be broken into: all on one line, or one word per line. */
function nameLayouts(name) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const layouts = [[words.join(' ')]];
  if (words.length > 1) layouts.push(words);
  return layouts;
}

/** Draws centred lines of text at (centreX, centreY) in design space. */
function drawNameLines(context, lines, fontSize, centreX, centreY, colour = INK) {
  context.fillStyle = colour; context.textAlign = 'center'; context.textBaseline = 'middle';
  context.font = NAME_FACE_FONT.replace('{size}', String(fontSize));
  const lineHeight = fontSize * NAME_FACE_LINE_HEIGHT;
  lines.forEach((line, index) => context.fillText(line, centreX, centreY + (index - (lines.length - 1) / 2) * lineHeight));
}

/**
 * Finds the biggest placement of `name` whose ink stays inside the silhouette (with a small margin).
 * Tries one line and one word per line; for each, bisects the font size and scans positions.
 * Returns { draw, lines, fontSize, centreX, centreY, strokeMm } in design space, or null when nothing fits.
 */
function fitNameInSilhouette(name, drawSilhouette) {
  if (!name.trim()) return null;
  const scale = NAME_FACE_FIT_SCALE;
  const silhouette = renderInkMask(drawSilhouette, scale);
  const width = silhouette.width, height = silhouette.height;
  const distanceToOutside = distanceToNearest(silhouette.ink.map((value) => 1 - value), width, height);
  const allowed = Uint8Array.from(distanceToOutside, (distance) => (distance >= NAME_FACE_FIT_MARGIN_DESIGN_PX * scale ? 1 : 0));
  let centreOfMassX = 0, centreOfMassY = 0, silhouetteCount = 0;
  for (let index = 0; index < silhouette.ink.length; index++) if (silhouette.ink[index]) { centreOfMassX += index % width; centreOfMassY += Math.floor(index / width); silhouetteCount++; }
  if (!silhouetteCount) return null;
  centreOfMassX /= silhouetteCount; centreOfMassY /= silhouetteCount;

  /** Best centre for the layout at this font size, or null when it does not fit anywhere. */
  const bestPositionFor = (lines, fontSize) => {
    const sample = renderInkMask((context) => drawNameLines(context, lines, fontSize, NAME_FACE_DESIGN_WIDTH / 2, NAME_FACE_DESIGN_HEIGHT / 2), scale);
    const offsets = [];
    let inkCount = 0;
    for (let index = 0; index < sample.ink.length; index++) {
      if (!sample.ink[index]) continue;
      if (inkCount++ % NAME_FACE_INK_SAMPLE_STRIDE === 0) offsets.push([index % width - width / 2, Math.floor(index / width) - height / 2]);
    }
    if (!offsets.length) return null;
    const allowedOutside = Math.floor(offsets.length * NAME_FACE_ALLOWED_OUTSIDE_SHARE);
    let best = null, bestDistance = Infinity;
    for (let centreY = 0; centreY < height; centreY += NAME_FACE_POSITION_STEP_PX) {
      for (let centreX = 0; centreX < width; centreX += NAME_FACE_POSITION_STEP_PX) {
        let outside = 0;
        for (const [offsetX, offsetY] of offsets) {
          const x = Math.round(centreX + offsetX), y = Math.round(centreY + offsetY);
          if (x < 0 || y < 0 || x >= width || y >= height || !allowed[y * width + x]) { if (++outside > allowedOutside) break; }
        }
        if (outside > allowedOutside) continue;
        const distance = Math.hypot(centreX - centreOfMassX, centreY - centreOfMassY);
        if (distance < bestDistance) { bestDistance = distance; best = [centreX / scale, centreY / scale]; }
      }
    }
    return best;
  };

  let bestFit = null;
  for (const lines of nameLayouts(name)) {
    let low = NAME_FACE_MIN_FONT_PX, high = NAME_FACE_MAX_FONT_PX, found = null;
    for (let step = 0; step < NAME_FACE_FIT_STEPS; step++) {
      const fontSize = Math.round((low + high) / 2);
      const position = bestPositionFor(lines, fontSize);
      if (position) { found = { lines, fontSize, centreX: position[0], centreY: position[1] }; low = fontSize; } else high = fontSize;
    }
    // Compare layouts by the area their letters cover (font size squared times the number of letters).
    const area = (fit) => fit.fontSize * fit.fontSize * fit.lines.join('').length;
    if (found && (!bestFit || area(found) > area(bestFit))) bestFit = found;
  }
  if (!bestFit) return null;
  return { ...bestFit, strokeDesignPx: bestFit.fontSize * NAME_FACE_STROKE_SHARE, draw: (context, colour) => drawNameLines(context, bestFit.lines, bestFit.fontSize, bestFit.centreX, bestFit.centreY, typeof colour === 'string' ? colour : INK) };
}

/**
 * Where the lamp can hang: inside the silhouette, with room for the keep-clear circle, as far from the name as possible.
 * `keepOutDesignPx` is the keep-clear radius in design pixels. Returns { ledAt: [x, y] as fractions, clearanceRatio }
 * where clearanceRatio is the distance to the nearest name ink divided by the keep-clear radius (1 or more is good).
 */
function findLampSpot(drawSilhouette, drawName, keepOutDesignPx) {
  const scale = NAME_FACE_FIT_SCALE;
  const silhouette = renderInkMask(drawSilhouette, scale), name = renderInkMask(drawName, scale);
  const width = silhouette.width, height = silhouette.height;
  const distanceToName = distanceToNearest(name.ink, width, height);
  const distanceToOutside = distanceToNearest(silhouette.ink.map((value) => 1 - value), width, height);
  let best = null, bestScore = -Infinity;
  for (let index = 0; index < silhouette.ink.length; index++) {
    if (!silhouette.ink[index]) continue;
    const roomToEdge = Math.min(distanceToOutside[index] / scale, keepOutDesignPx * 1.5);
    const roomToName = distanceToName[index] / scale;
    const score = Math.min(roomToName, keepOutDesignPx * 3) + 0.5 * roomToEdge;
    if (score > bestScore) { bestScore = score; best = index; }
  }
  if (best === null) return null;
  return { ledAt: [(best % width + 0.5) / width, (Math.floor(best / width) + 0.5) / height], clearanceRatio: distanceToName[best] / scale / keepOutDesignPx };
}
