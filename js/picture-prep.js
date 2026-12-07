/* Picture prep: turns any ordinary photo (a selfie, a pet, an object) into a clean black shape, then lets simple effects
 * reshape it. Used for BOTH pictures: the wanted shadow and the hidden lamp-off look.
 *
 * Two strategy lists, so new ideas are new entries, not rewrites:
 *   PICTURE_CUTOUT_STRATEGIES  how the shape is found in the photo        (async, canvas -> subject mask)
 *   PICTURE_EFFECTS            what is done to the shape afterwards        (mask -> mask, in this order)
 * A mask is a Uint8Array, 1 = shape (black), 0 = background, row by row.
 *
 * Pure logic, no page state. The window that drives it is in js/picture-prep-dialog.js.
 * Uses helpers from js/picture-cleanup.js (boxBlur, growOrShrinkMask, forEachRegion, buildDarkMask)
 * and js/name-in-silhouette.js (keepLargestComponent, majorityFilter, medianOf).
 */
'use strict';

const PREP_WORKING_SIDE_PX = 480;            // cut-outs and effects run at this size; plenty for a silhouette
const PREP_DEFAULT_TOLERANCE = 60;           // plain background: colour distance (0..441) that still counts as background

/* Colour method ("main subject") */
const PREP_MODEL_SIDE_PX = 160;              // the colour model is fitted on a small copy
const PREP_COLOUR_CLUSTERS = 4;              // colours remembered for the subject and for the background
const PREP_KMEANS_ROUNDS = 6;
const PREP_MAX_SAMPLES = 2500;               // pixels used to fit one colour model
const PREP_REFINE_ROUNDS = 5;
const PREP_CENTRE_SEED_RADIUS = 0.25;        // the middle of the picture (this share of half-width / half-height) starts as subject
const PREP_BORDER_SEED_SHARE = 0.06;         // the outer rim of the picture starts as background
const PREP_CENTRE_BIAS = 18;                 // colour-distance units of preference for the middle (and against the rim)
const PREP_CENTRE_BIAS_RADIUS = 0.7;         // beyond this share of the way to the rim the bias turns against the subject
const PREP_SMOOTHING_PASSES = 2;

/* AI person method (MediaPipe selfie segmenter, loaded on demand from public CDNs) */
const PREP_MEDIAPIPE_VERSION = '0.10.14';
const PREP_MEDIAPIPE_BUNDLE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${PREP_MEDIAPIPE_VERSION}/vision_bundle.mjs`;
const PREP_MEDIAPIPE_WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${PREP_MEDIAPIPE_VERSION}/wasm`;
const PREP_SELFIE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';
const PREP_AI_LOAD_TIMEOUT_MS = 30000;
const PREP_AI_PERSON_CONFIDENCE = 0.5;

/* Ink method (drawings and prints: dark on light) */
const PREP_INK_LIGHTING_PX = 30;

const prepAi = { segmenterPromise: null };

/* ---------- Helpers ---------- */
/** A copy of the picture scaled so its long side is at most PREP_WORKING_SIDE_PX. */
function prepWorkingCanvas(source) {
  const sourceWidth = source.naturalWidth || source.width, sourceHeight = source.naturalHeight || source.height;
  const scale = Math.min(1, PREP_WORKING_SIDE_PX / Math.max(sourceWidth, sourceHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, Math.round(sourceWidth * scale)); canvas.height = Math.max(2, Math.round(sourceHeight * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
const prepPixels = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;

/** Black shape on white as a canvas. */
function prepMaskToCanvas(mask, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  const image = context.createImageData(width, height);
  for (let index = 0; index < mask.length; index++) {
    const value = mask[index] ? 0 : 255;
    image.data[index * 4] = image.data[index * 4 + 1] = image.data[index * 4 + 2] = value; image.data[index * 4 + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

/** Share of the picture that is shape (0..1). */
function prepShapeShare(mask) {
  let count = 0;
  for (const value of mask) count += value;
  return count / Math.max(1, mask.length);
}

/* ---------- Cut-out strategies ---------- */
/**
 * Plain background: whatever is not connected to the photo's border through border-coloured pixels is the subject.
 */
function cutOutPlainBackground({ canvas, tolerance }) {
  const { width, height } = canvas;
  const pixels = prepPixels(canvas);
  const borderIndexes = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) borderIndexes.push(y * width + x);
  const backgroundColour = [0, 1, 2].map((channel) => medianOf(borderIndexes.map((index) => pixels[index * 4 + channel])));
  const toleranceSquared = tolerance * tolerance;
  const looksLikeBackground = (index) => {
    const red = pixels[index * 4] - backgroundColour[0], green = pixels[index * 4 + 1] - backgroundColour[1], blue = pixels[index * 4 + 2] - backgroundColour[2];
    return red * red + green * green + blue * blue <= toleranceSquared;
  };
  const isBackground = new Uint8Array(width * height);
  const stack = [];
  const visit = (index) => { if (!isBackground[index] && looksLikeBackground(index)) { isBackground[index] = 1; stack.push(index); } };
  for (const index of borderIndexes) visit(index);
  while (stack.length) {
    const index = stack.pop(), x = index % width;
    if (x > 0) visit(index - 1);
    if (x < width - 1) visit(index + 1);
    if (index >= width) visit(index - width);
    if (index < width * (height - 1)) visit(index + width);
  }
  return { mask: Uint8Array.from(isBackground, (value) => 1 - value), width, height };
}

/** k-means on a list of [r, g, b]; returns the cluster centres. Starts from colours spread along brightness. */
function prepKMeans(colours, clusterCount) {
  const count = Math.min(clusterCount, colours.length);
  const sorted = [...colours].sort((first, second) => (first[0] + first[1] + first[2]) - (second[0] + second[1] + second[2]));
  let centres = Array.from({ length: count }, (_, index) => [...sorted[Math.floor((index + 0.5) * sorted.length / count)]]);
  for (let round = 0; round < PREP_KMEANS_ROUNDS; round++) {
    const sums = centres.map(() => [0, 0, 0, 0]);
    for (const colour of colours) {
      let best = 0, bestDistance = Infinity;
      centres.forEach((centre, index) => {
        const distance = (colour[0] - centre[0]) ** 2 + (colour[1] - centre[1]) ** 2 + (colour[2] - centre[2]) ** 2;
        if (distance < bestDistance) { bestDistance = distance; best = index; }
      });
      sums[best][0] += colour[0]; sums[best][1] += colour[1]; sums[best][2] += colour[2]; sums[best][3]++;
    }
    centres = centres.map((centre, index) => (sums[index][3] ? [sums[index][0] / sums[index][3], sums[index][1] / sums[index][3], sums[index][2] / sums[index][3]] : centre));
  }
  return centres;
}
const prepDistanceToNearest = (colour, centres) => Math.sqrt(Math.min(...centres.map((centre) => (colour[0] - centre[0]) ** 2 + (colour[1] - centre[1]) ** 2 + (colour[2] - centre[2]) ** 2)));

/** Evenly thinned list of the colours at pixels where `pick(index)` is true. */
function prepSampleColours(colourAt, pixelCount, pick) {
  const indexes = [];
  for (let index = 0; index < pixelCount; index++) if (pick(index)) indexes.push(index);
  const stride = Math.max(1, Math.ceil(indexes.length / PREP_MAX_SAMPLES));
  return indexes.filter((_, position) => position % stride === 0).map(colourAt);
}

/**
 * Main subject by colour (works for any photo, no internet): the middle of the picture starts as "subject", the rim as
 * "background". Each side learns its handful of colours, every pixel goes to the side whose colours it resembles
 * (with a small preference for the middle), the result is smoothed, and the colours are learned again from it.
 */
function cutOutMainSubjectByColour({ canvas }) {
  const { width, height } = canvas;
  const modelScale = Math.min(1, PREP_MODEL_SIDE_PX / Math.max(width, height));
  const small = document.createElement('canvas');
  small.width = Math.max(8, Math.round(width * modelScale)); small.height = Math.max(8, Math.round(height * modelScale));
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  const smallPixels = prepPixels(small);
  const colourAtSmall = (index) => [smallPixels[index * 4], smallPixels[index * 4 + 1], smallPixels[index * 4 + 2]];
  const radiusAt = (x, y, w, h) => Math.hypot((x + 0.5 - w / 2) / (w / 2), (y + 0.5 - h / 2) / (h / 2));
  const smallCount = small.width * small.height;
  const centreBias = (radius) => PREP_CENTRE_BIAS * (PREP_CENTRE_BIAS_RADIUS - radius);

  const seedRadius = (index) => radiusAt(index % small.width, Math.floor(index / small.width), small.width, small.height);
  const isRim = (index) => {
    const x = index % small.width, y = Math.floor(index / small.width);
    return x < small.width * PREP_BORDER_SEED_SHARE || y < small.height * PREP_BORDER_SEED_SHARE || x >= small.width * (1 - PREP_BORDER_SEED_SHARE) || y >= small.height * (1 - PREP_BORDER_SEED_SHARE);
  };
  let labels = Uint8Array.from({ length: smallCount }, (_, index) => (seedRadius(index) < PREP_CENTRE_SEED_RADIUS ? 1 : 0));
  let subjectCentres, backgroundCentres;
  for (let round = 0; round < PREP_REFINE_ROUNDS; round++) {
    const subjectColours = prepSampleColours(colourAtSmall, smallCount, (index) => labels[index] === 1 && seedRadius(index) < 0.9);
    const backgroundColours = prepSampleColours(colourAtSmall, smallCount, (index) => labels[index] === 0 || isRim(index));
    if (!subjectColours.length || !backgroundColours.length) break;
    subjectCentres = prepKMeans(subjectColours, PREP_COLOUR_CLUSTERS);
    backgroundCentres = prepKMeans(backgroundColours, PREP_COLOUR_CLUSTERS);
    let next = new Uint8Array(smallCount);
    for (let index = 0; index < smallCount; index++) {
      const colour = colourAtSmall(index);
      const score = prepDistanceToNearest(colour, backgroundCentres) - prepDistanceToNearest(colour, subjectCentres) + centreBias(seedRadius(index));
      next[index] = score > 0 && !isRim(index) ? 1 : 0;
    }
    for (let pass = 0; pass < PREP_SMOOTHING_PASSES; pass++) next = majorityFilter(next, small.width, small.height);
    labels = keepLargestComponent(next, small.width, small.height);
  }
  if (!subjectCentres) return { mask: new Uint8Array(width * height), width, height };

  // Final pass at working size with the learned colours.
  const pixels = prepPixels(canvas);
  let mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = y * width + x;
    const colour = [pixels[index * 4], pixels[index * 4 + 1], pixels[index * 4 + 2]];
    const score = prepDistanceToNearest(colour, backgroundCentres) - prepDistanceToNearest(colour, subjectCentres) + centreBias(radiusAt(x, y, width, height));
    mask[index] = score > 0 ? 1 : 0;
  }
  for (let pass = 0; pass < PREP_SMOOTHING_PASSES; pass++) mask = majorityFilter(mask, width, height);
  return { mask: keepLargestComponent(mask, width, height), width, height };
}

/** Loads the person model once (cached). Rejects with a readable reason when the download is not possible. */
function loadPersonSegmenter() {
  if (prepAi.segmenterPromise) return prepAi.segmenterPromise;
  const load = (async () => {
    const vision = await import(PREP_MEDIAPIPE_BUNDLE_URL);
    const files = await vision.FilesetResolver.forVisionTasks(PREP_MEDIAPIPE_WASM_URL);
    return vision.ImageSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: PREP_SELFIE_MODEL_URL, delegate: 'CPU' },
      runningMode: 'IMAGE', outputCategoryMask: false, outputConfidenceMasks: true,
    });
  })();
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('the model download took too long')), PREP_AI_LOAD_TIMEOUT_MS));
  prepAi.segmenterPromise = Promise.race([load, timeout]).catch((error) => { prepAi.segmenterPromise = null; throw error; });
  return prepAi.segmenterPromise;
}

/** Person cut-out with a small AI model that runs in the browser (the photo is not uploaded anywhere). */
async function cutOutPersonWithAi({ canvas }) {
  const segmenter = await loadPersonSegmenter();
  const result = segmenter.segment(canvas);
  try {
    const masks = result.confidenceMasks || [];
    // Two masks: background first, person second. One mask: person confidence.
    const personMask = masks.length > 1 ? masks[1] : masks[0];
    if (!personMask) throw new Error('the model returned no mask');
    const confidence = personMask.getAsFloat32Array();
    const { width, height } = canvas;
    const mask = new Uint8Array(width * height);
    if (personMask.width === width && personMask.height === height) {
      for (let index = 0; index < mask.length; index++) mask[index] = confidence[index] >= PREP_AI_PERSON_CONFIDENCE ? 1 : 0;
    } else {
      for (let y = 0; y < height; y++) {
        const sourceY = Math.min(personMask.height - 1, Math.floor(y * personMask.height / height));
        for (let x = 0; x < width; x++) mask[y * width + x] = confidence[sourceY * personMask.width + Math.min(personMask.width - 1, Math.floor(x * personMask.width / width))] >= PREP_AI_PERSON_CONFIDENCE ? 1 : 0;
      }
    }
    return { mask, width, height };
  } finally {
    if (result.close) result.close();
  }
}

/** Dark drawing or print on light paper: lighting evened out, threshold picked automatically. */
function cutOutDarkInk({ canvas }) {
  const { width, height } = canvas;
  const pixels = prepPixels(canvas);
  const luminance = new Float32Array(width * height);
  for (let index = 0; index < luminance.length; index++) luminance[index] = (0.2126 * pixels[index * 4] + 0.7152 * pixels[index * 4 + 1] + 0.0722 * pixels[index * 4 + 2]) / 255;
  const { darkMask } = buildDarkMask({ widthPx: width, heightPx: height, luminance }, {
    pictureBlurPx: 1, lightingCorrectionPx: PREP_INK_LIGHTING_PX, autoThreshold: true, darknessThreshold: 0.5, invertImage: false,
    growShrinkPx: 0, fillEnclosedAreas: false, removeSpecksPx: 0,
  });
  return { mask: darkMask, width, height };
}

/**
 * Cut-out strategies. Interface: { id, label, description, needsInternet, hasTolerance, defaultEffects, run({ canvas, tolerance }) -> Promise|{ mask, width, height } }.
 * defaultEffects lists the effect ids switched on at first (with optional starting values).
 */
const PICTURE_CUTOUT_STRATEGIES = [
  {
    id: 'person-ai', label: 'Person (AI)', needsInternet: true, hasTolerance: false,
    description: 'Finds a person in an ordinary photo, any background. A small free AI model runs in your browser; it is downloaded once. Best for selfies and portraits.',
    defaultEffects: { keepBiggest: {}, fillHoles: {}, smooth: { value: 2 } },
    run: cutOutPersonWithAi,
  },
  {
    id: 'main-subject', label: 'Main subject', needsInternet: false, hasTolerance: false,
    description: 'Learns the colours of the middle and of the edges of the photo and splits them. Works for any photo, no internet. Rougher than the AI, best when the subject differs in colour from its surroundings.',
    defaultEffects: { keepBiggest: {}, fillHoles: {}, smooth: { value: 3 } },
    run: cutOutMainSubjectByColour,
  },
  {
    id: 'plain-background', label: 'Plain background', needsInternet: false, hasTolerance: true,
    description: 'For a subject in front of a plain wall or sheet: everything that looks like the edge colour is background. Use the slider if it cuts too much or too little.',
    defaultEffects: { keepBiggest: {}, fillHoles: {}, smooth: { value: 3 } },
    run: cutOutPlainBackground,
  },
  {
    id: 'dark-ink', label: 'Drawing (dark on light)', needsInternet: false, hasTolerance: false,
    description: 'For a drawing, print or logo: dark lines on light paper, uneven lighting evened out.',
    defaultEffects: { removeSpecks: { value: 4 } },
    run: cutOutDarkInk,
  },
];
const findCutoutStrategy = (strategyId) => PICTURE_CUTOUT_STRATEGIES.find((strategy) => strategy.id === strategyId) || PICTURE_CUTOUT_STRATEGIES[0];

/* ---------- Effects ---------- */
/** Removes shape pieces and enclosed holes smaller than `minimumSide` squared pixels. */
function removeSmallPieces(mask, width, height, minimumSide) {
  const result = Uint8Array.from(mask);
  const smallestArea = minimumSide * minimumSide;
  forEachRegion(result, width, height, 1, (pixels) => { if (pixels.length < smallestArea) for (const index of pixels) result[index] = 0; });
  forEachRegion(result, width, height, 0, (pixels, touchesBorder) => { if (!touchesBorder && pixels.length < smallestArea) for (const index of pixels) result[index] = 1; });
  return result;
}
function fillEnclosedHoles(mask, width, height) {
  const result = Uint8Array.from(mask);
  forEachRegion(result, width, height, 0, (pixels, touchesBorder) => { if (!touchesBorder) for (const index of pixels) result[index] = 1; });
  return result;
}
/** Rounds corners and drops thin whiskers: blur the shape twice, keep what is more than half covered. */
function smoothMask(mask, width, height, radius) {
  let values = Float32Array.from(mask);
  values = boxBlur(boxBlur(values, width, height, radius), width, height, radius);
  return Uint8Array.from(values, (value) => (value > 0.5 ? 1 : 0));
}
/** Only the edge band of the shape, `thickness` pixels wide. */
function outlineOnly(mask, width, height, thickness) {
  const inside = growOrShrinkMask(mask, width, height, -Math.max(1, Math.round(thickness)));
  return Uint8Array.from(mask, (value, index) => (value && !inside[index] ? 1 : 0));
}

/**
 * Effects, applied in this order. Interface: { id, label, description, slider?: { min, max, step, start, unit }, apply(mask, width, height, value) -> mask }.
 */
const PICTURE_EFFECTS = [
  { id: 'keepBiggest', label: 'Keep only the biggest piece', description: 'Drops stray bits such as a hand at the edge or a lamp behind you.',
    apply: (mask, width, height) => keepLargestComponent(mask, width, height) },
  { id: 'removeSpecks', label: 'Remove small specks', description: 'Deletes little islands and pinholes.', slider: { min: 1, max: 40, step: 1, start: 6, unit: 'px' },
    apply: (mask, width, height, value) => removeSmallPieces(mask, width, height, value) },
  { id: 'fillHoles', label: 'Fill holes inside the shape', description: 'Glasses, teeth or a dark patch inside the face become solid.',
    apply: (mask, width, height) => fillEnclosedHoles(mask, width, height) },
  { id: 'smooth', label: 'Smoother, simpler edges', description: 'Rounds corners and drops thin details that would make fragile blocks.', slider: { min: 1, max: 12, step: 1, start: 3, unit: 'px' },
    apply: (mask, width, height, value) => smoothMask(mask, width, height, value) },
  { id: 'thicken', label: 'Thicker (+) or thinner (−)', description: 'Grows or shrinks the shape. Thin lines print better thicker.', slider: { min: -20, max: 20, step: 1, start: 3, unit: 'px' },
    apply: (mask, width, height, value) => growOrShrinkMask(mask, width, height, value) },
  { id: 'outline', label: 'Outline only', description: 'Keeps only a line around the shape, so the shadow is a contour, not a filled shape.', slider: { min: 2, max: 30, step: 1, start: 8, unit: 'px' },
    apply: (mask, width, height, value) => outlineOnly(mask, width, height, value) },
  { id: 'invert', label: 'Swap black and white', description: 'The background becomes the shape.',
    apply: (mask) => Uint8Array.from(mask, (value) => 1 - value) },
];

/**
 * Applies the switched-on effects to a subject mask. `settings` maps effect id -> { enabled, value }.
 * Returns a new mask.
 */
function applyPictureEffects(subject, width, height, settings) {
  let mask = subject;
  for (const effect of PICTURE_EFFECTS) {
    const setting = settings[effect.id];
    if (setting && setting.enabled) mask = effect.apply(mask, width, height, setting.value);
  }
  return mask;
}

/** Starting effect settings for a cut-out strategy: its default effects on, everything else off at the slider's start value. */
function defaultEffectSettings(strategy) {
  return Object.fromEntries(PICTURE_EFFECTS.map((effect) => {
    const preset = strategy.defaultEffects[effect.id];
    return [effect.id, { enabled: Boolean(preset), value: preset && preset.value !== undefined ? preset.value : (effect.slider ? effect.slider.start : 0) }];
  }));
}
