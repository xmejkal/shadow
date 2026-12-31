/* Custom hidden pairs: turns any two pictures (a shadow and a lamp-off look, both as design-space draw functions)
 * into a pair the app can load like the built-in ones, with a lamp spot and settings that suit them.
 * Used by "a name hidden in a face" (js/name-in-silhouette.js) and "describe both pictures" (js/prompt-pictures.js). */
'use strict';

const CUSTOM_PAIR_ID = 'custom';
const CUSTOM_DESIGN_PX_PER_MM = TEST_PICTURE_WIDTH / PAIR_BASE_SETTINGS.wallImageWidthMm;
const CUSTOM_KEEP_OUT_MAX_MM = 20, CUSTOM_KEEP_OUT_MIN_MM = 6;
const CUSTOM_CLEARANCE_TARGET = 1.15;        // the lamp's keep-clear circle should be at least this much smaller than the gap to the look
const CUSTOM_LOOK_CELL_MIN_MM = 4, CUSTOM_LOOK_CELL_MAX_MM = 10;
const CUSTOM_LOOK_CELL_SHARE_OF_STROKE = 0.8; // detail size of the hidden picture, relative to its stroke thickness
const CUSTOM_LEARNING_STEPS = 30000;
const CUSTOM_LOOK_DENSITY_PERCENT = 65, CUSTOM_LOOK_STRENGTH = 12;   // bold: custom looks are often letters or thin shapes
const CUSTOM_MIN_SHADOW_SHARE = 0.05;
const CUSTOM_MIN_LOOK_SHARE = 0.004;

/** Share of the picture that is ink, and how much of the look's ink lies inside the shadow (0..1). */
function measureLookFit(drawShadow, drawLook) {
  const scale = NAME_FACE_FIT_SCALE;
  const shadow = renderInkMask(drawShadow, scale), look = renderInkMask(drawLook, scale);
  let shadowCount = 0, lookCount = 0, lookInside = 0;
  for (let index = 0; index < shadow.ink.length; index++) {
    if (shadow.ink[index]) shadowCount++;
    if (look.ink[index]) { lookCount++; if (shadow.ink[index]) lookInside++; }
  }
  return { shadowShare: shadowCount / shadow.ink.length, lookShare: lookCount / look.ink.length, lookInsideShare: lookCount ? lookInside / lookCount : 0 };
}

/** Typical stroke thickness of a picture in mm (about four times the mean distance from its ink to its nearest edge). */
function estimateStrokeThicknessMm(drawPicture) {
  const scale = NAME_FACE_FIT_SCALE;
  const picture = renderInkMask(drawPicture, scale);
  const distanceToEdge = depthInsideInk(picture.ink, picture.width, picture.height);
  let total = 0, count = 0;
  for (let index = 0; index < picture.ink.length; index++) if (picture.ink[index]) { total += distanceToEdge[index]; count++; }
  return count ? 4 * (total / count) / scale / CUSTOM_DESIGN_PX_PER_MM : 0;
}

/**
 * Builds a pair from two draw functions. The lamp goes inside the shadow, as far from the look as possible,
 * and the keep-clear circle shrinks to fit the gap. Returns the pair plus { fit } for the messages.
 */
function buildCustomPair({ name, description, drawShadow, drawLook }) {
  const fit = measureLookFit(drawShadow, drawLook);
  const spot = findLampSpot(drawShadow, drawLook, CUSTOM_KEEP_OUT_MAX_MM * CUSTOM_DESIGN_PX_PER_MM);
  const keepOutMm = spot ? Math.max(CUSTOM_KEEP_OUT_MIN_MM, Math.min(CUSTOM_KEEP_OUT_MAX_MM, spot.clearanceRatio * CUSTOM_KEEP_OUT_MAX_MM / CUSTOM_CLEARANCE_TARGET)) : CUSTOM_KEEP_OUT_MAX_MM;
  const lookCellMm = Math.max(CUSTOM_LOOK_CELL_MIN_MM, Math.min(CUSTOM_LOOK_CELL_MAX_MM, estimateStrokeThicknessMm(drawLook) * CUSTOM_LOOK_CELL_SHARE_OF_STROKE));
  const pair = {
    id: CUSTOM_PAIR_ID, level: 'Yours', name, description: description || '', shadow: drawShadow, look: drawLook,
    ledAt: spot ? spot.ledAt : [0.5, 0.5],
    settings: { learningSteps: CUSTOM_LEARNING_STEPS, lookDensityPercent: CUSTOM_LOOK_DENSITY_PERCENT, lookStrength: CUSTOM_LOOK_STRENGTH, lampKeepOutRadiusMm: Math.round(keepOutMm * 2) / 2, lookCellMm: Math.round(lookCellMm * 2) / 2 },
  };
  return { pair, fit, lampClearanceRatio: spot ? spot.clearanceRatio * CUSTOM_KEEP_OUT_MAX_MM / keepOutMm : 0 };
}
