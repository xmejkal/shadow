/* Picture cleanup: turns a photo or drawing into a clean black-and-white "wanted shadow" mask.
 *
 * Pipeline (each step optional, driven by settings):
 *   1. smooth noise          (box blur)
 *   2. even out lighting     (divide by the paper's local brightness, estimated from paper-like pixels only)
 *   3. threshold             (manual, or automatic with Otsu's method)
 *   4. invert
 *   5. grow / shrink shapes  (thicken thin marker lines, or thin bold ones)
 *   6. fill enclosed areas   (outline drawing -> solid shape)
 *   7. remove specks and pinholes
 */
'use strict';

const LIGHTING_FLOOR = 0.05;          // avoids dividing by ~0 in very dark corners
const HISTOGRAM_BINS = 256;

/** Box blur of a w*h float image using an integral image; O(pixels) for any radius. */
function boxBlur(values, width, height, radius) {
  if (radius < 1) return values;
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    for (let x = 0; x < width; x++) {
      rowSum += values[y * width + x];
      integral[(y + 1) * (width + 1) + x + 1] = integral[y * (width + 1) + x + 1] + rowSum;
    }
  }
  const blurred = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius), bottom = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius), right = Math.min(width, x + radius + 1);
      const sum = integral[bottom * (width + 1) + right] - integral[top * (width + 1) + right] - integral[bottom * (width + 1) + left] + integral[top * (width + 1) + left];
      blurred[y * width + x] = sum / ((bottom - top) * (right - left));
    }
  }
  return blurred;
}

/** Otsu's method: the luminance that best separates ink from paper. Returns 0..1. */
function findOtsuThreshold(luminance) {
  const histogram = new Float64Array(HISTOGRAM_BINS);
  for (const value of luminance) histogram[Math.min(HISTOGRAM_BINS - 1, Math.floor(value * HISTOGRAM_BINS))]++;
  const total = luminance.length;
  let weightedTotal = 0;
  for (let bin = 0; bin < HISTOGRAM_BINS; bin++) weightedTotal += bin * histogram[bin];
  let backgroundCount = 0, backgroundWeighted = 0, bestVariance = -1, bestBin = HISTOGRAM_BINS / 2;
  for (let bin = 0; bin < HISTOGRAM_BINS; bin++) {
    backgroundCount += histogram[bin];
    if (!backgroundCount) continue;
    const foregroundCount = total - backgroundCount;
    if (!foregroundCount) break;
    backgroundWeighted += bin * histogram[bin];
    const backgroundMean = backgroundWeighted / backgroundCount;
    const foregroundMean = (weightedTotal - backgroundWeighted) / foregroundCount;
    const betweenClassVariance = backgroundCount * foregroundCount * (backgroundMean - foregroundMean) ** 2;
    if (betweenClassVariance > bestVariance) { bestVariance = betweenClassVariance; bestBin = bin; }
  }
  return (bestBin + 1) / HISTOGRAM_BINS;
}

/** Grows (positive) or shrinks (negative) the dark areas by a square of the given radius. */
function growOrShrinkMask(mask, width, height, radius) {
  if (!radius) return mask;
  const windowRadius = Math.abs(radius);
  const darkShare = boxBlur(Float32Array.from(mask), width, height, windowRadius);
  const result = new Uint8Array(mask.length);
  for (let index = 0; index < mask.length; index++) {
    result[index] = radius > 0 ? (darkShare[index] > 1e-6 ? 1 : 0) : (darkShare[index] > 1 - 1e-6 ? 1 : 0);
  }
  return result;
}

const MIN_PAPER_WEIGHT = 0.05;        // below this share of paper pixels nearby the local estimate is not trusted

/**
 * How bright the paper is around each pixel. Averages only the pixels that look like paper (brighter than the
 * Otsu cut), so big dark shapes do not drag the estimate down and turn into hollow rings. Where almost no paper
 * is nearby (shaded areas, deep inside a big shape) it falls back to a plain blur of everything.
 */
function estimatePaperBrightness(luminance, width, height, radius) {
  const plainBlur = boxBlur(luminance, width, height, radius);
  const paperCut = findOtsuThreshold(luminance);
  const isPaper = new Float32Array(luminance.length), paperOnly = new Float32Array(luminance.length);
  for (let index = 0; index < luminance.length; index++) {
    if (luminance[index] >= paperCut) { isPaper[index] = 1; paperOnly[index] = luminance[index]; }
  }
  const paperShare = boxBlur(isPaper, width, height, radius), paperSum = boxBlur(paperOnly, width, height, radius);
  const estimate = new Float32Array(luminance.length);
  for (let index = 0; index < estimate.length; index++) {
    estimate[index] = paperShare[index] >= MIN_PAPER_WEIGHT ? paperSum[index] / paperShare[index] : plainBlur[index];
  }
  return estimate;
}

/**
 * Visits 4-connected regions of pixels equal to `value`; calls onRegion(pixelIndices, touchesBorder).
 */
function forEachRegion(mask, width, height, value, onRegion) {
  const seen = new Uint8Array(mask.length);
  const stack = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (seen[start] || mask[start] !== value) continue;
    const pixels = [];
    let touchesBorder = false, top = 0;
    stack[top++] = start; seen[start] = 1;
    while (top > 0) {
      const index = stack[--top];
      pixels.push(index);
      const x = index % width, y = (index - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;
      const neighbours = [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, y > 0 ? index - width : -1, y < height - 1 ? index + width : -1];
      for (const next of neighbours) if (next >= 0 && !seen[next] && mask[next] === value) { seen[next] = 1; stack[top++] = next; }
    }
    onRegion(pixels, touchesBorder);
  }
}

/**
 * Builds the dark mask (1 = wanted shadow) from the source luminance and cleanup settings.
 * Returns { darkMask, thresholdUsed } where thresholdUsed is the darkness threshold (0..1) applied.
 */
function buildDarkMask(source, settings) {
  const { widthPx: width, heightPx: height } = source;
  let luminance = source.luminance;
  if (settings.pictureBlurPx > 0) luminance = boxBlur(luminance, width, height, Math.round(settings.pictureBlurPx));
  if (settings.lightingCorrectionPx > 0) {
    const paperBrightness = estimatePaperBrightness(luminance, width, height, Math.round(settings.lightingCorrectionPx));
    const corrected = new Float32Array(luminance.length);
    for (let index = 0; index < corrected.length; index++) corrected[index] = Math.min(1, luminance[index] / Math.max(LIGHTING_FLOOR, paperBrightness[index]));
    luminance = corrected;
  }
  const darknessThreshold = settings.autoThreshold ? 1 - findOtsuThreshold(luminance) : settings.darknessThreshold;

  let mask = new Uint8Array(luminance.length);
  for (let index = 0; index < mask.length; index++) {
    const isDark = 1 - luminance[index] >= darknessThreshold;
    mask[index] = isDark !== settings.invertImage ? 1 : 0;
  }
  mask = growOrShrinkMask(mask, width, height, Math.round(settings.growShrinkPx || 0));

  if (settings.fillEnclosedAreas) {
    forEachRegion(mask, width, height, 0, (pixels, touchesBorder) => { if (!touchesBorder) for (const index of pixels) mask[index] = 1; });
  }
  if (settings.removeSpecksPx > 0) {
    const smallestKeptArea = settings.removeSpecksPx ** 2;
    forEachRegion(mask, width, height, 1, (pixels) => { if (pixels.length < smallestKeptArea) for (const index of pixels) mask[index] = 0; });
    forEachRegion(mask, width, height, 0, (pixels, touchesBorder) => { if (!touchesBorder && pixels.length < smallestKeptArea) for (const index of pixels) mask[index] = 1; });
  }
  return { darkMask: mask, thresholdUsed: darknessThreshold };
}
