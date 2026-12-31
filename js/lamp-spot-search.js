/* Finds a good place for the lamp. The lamp position changes the shadow (and the keep-clear circle around it
 * removes part of the picture), so the best spot is worth searching for instead of guessing.
 *
 * Pure logic, no page access. It describes the lamp spot as two genes (x, y) and lets js/parameter-search.js do the
 * searching; the page supplies the scoring (see lamp-spot-ui.js).
 *   LAMP_SPOT_SCORE_TERMS  parts of a spot's score, each { id, weight, measure(context) } (context comes from the page)
 *   combineScoreTerms      weighted sum of the terms
 *   lampSpotGenes          the two genes (x, y in picture pixels, kept away from the picture border)
 *   summariseLampSpot      turns a parameter search result into { spot, score, currentScore, gain, isWorthMoving }
 * All reached through the one global `LampSpotSearch`.
 */
(function (root) {
'use strict';

const LAMP_SPOT_MIN_GAIN = 0.015;            // below this the current spot counts as "already about the best"
const LAMP_SPOT_LOOK_PENALTY_WEIGHT = 1;     // lamp circle hiding all of the hidden look costs a full point
const LAMP_SPOT_COMFORT_ANGLE_DEG = 60;      // the pages warn above this "LED must light up to ... off axis"
const LAMP_SPOT_WIDE_ANGLE_PENALTY_WEIGHT = 0.3;  // lighting out to 90 degrees off axis costs 0.3 points
const LAMP_SPOT_EDGE_MARGIN_SHARE = 0.04;    // spots keep this share of the picture size away from its border

/** How much of the wanted shadow comes out right (0..1): the main thing. */
const shadowMatchTerm = { id: 'shadow-match', weight: 1, measure: (context) => context.shadowMatch };

/** Penalty for a lamp keep-clear circle that sits on top of the hidden look picture (it would show as a hole). */
const lookKeepOutTerm = {
  id: 'look-keep-out', weight: -LAMP_SPOT_LOOK_PENALTY_WEIGHT,
  measure: ({ target, spot, keepOutRadiusPx }) => {
    const look = target.lookTarget;
    if (!look || !look.darkMask || keepOutRadiusPx <= 0) return 0;
    const scaleX = look.widthPx / target.widthPx, scaleY = look.heightPx / target.heightPx;
    let inkTotal = 0, inkInside = 0;
    const radiusSquared = keepOutRadiusPx * keepOutRadiusPx;
    for (let row = 0; row < look.heightPx; row++) {
      for (let column = 0; column < look.widthPx; column++) {
        if (look.darkMask[row * look.widthPx + column] !== 1) continue;
        inkTotal++;
        const deltaX = (column + 0.5) / scaleX - spot.xPx, deltaY = (row + 0.5) / scaleY - spot.yPx;
        if (deltaX * deltaX + deltaY * deltaY <= radiusSquared) inkInside++;
      }
    }
    return inkTotal === 0 ? 0 : inkInside / inkTotal;
  },
};

/** Penalty for a lamp so far from the farthest wanted shadow that the LED would have to light at a very wide angle. */
const wideLightTerm = {
  id: 'wide-light', weight: -LAMP_SPOT_WIDE_ANGLE_PENALTY_WEIGHT,
  measure: ({ farthestShadowMm, ledHeightMm }) => {
    const angleDeg = Math.atan2(farthestShadowMm, ledHeightMm) * 180 / Math.PI;
    return Math.min(1, Math.max(0, (angleDeg - LAMP_SPOT_COMFORT_ANGLE_DEG) / (90 - LAMP_SPOT_COMFORT_ANGLE_DEG)));
  },
};

const LAMP_SPOT_SCORE_TERMS = [shadowMatchTerm, lookKeepOutTerm, wideLightTerm];

const combineScoreTerms = (terms, context) => terms.reduce((sum, term) => sum + term.weight * term.measure(context), 0);

const lampSpotGenes = (widthPx, heightPx) => [
  { name: 'xPx', label: 'Lamp sideways', min: widthPx * LAMP_SPOT_EDGE_MARGIN_SHARE, max: widthPx * (1 - LAMP_SPOT_EDGE_MARGIN_SHARE), start: widthPx / 2 },
  { name: 'yPx', label: 'Lamp up or down', min: heightPx * LAMP_SPOT_EDGE_MARGIN_SHARE, max: heightPx * (1 - LAMP_SPOT_EDGE_MARGIN_SHARE), start: heightPx / 2 },
];
const spotOfVector = ([xPx, yPx]) => ({ xPx, yPx });
const vectorOfSpot = ({ xPx, yPx }) => [xPx, yPx];

/** { spot, score, currentScore, gain, isWorthMoving } from a parameter search result whose start vector was the current lamp spot. */
function summariseLampSpot(result, current) {
  const spot = spotOfVector(result.vector);
  const isMoved = spot.xPx !== current.xPx || spot.yPx !== current.yPx;
  return { spot, score: result.score, currentScore: result.startScore, gain: result.gain, isWorthMoving: isMoved && result.gain >= LAMP_SPOT_MIN_GAIN };
}

root.LampSpotSearch = { LAMP_SPOT_SCORE_TERMS, combineScoreTerms, lampSpotGenes, spotOfVector, vectorOfSpot, summariseLampSpot };
})(typeof window !== 'undefined' ? window : globalThis);
