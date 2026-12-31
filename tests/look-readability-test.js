/* How readable is hidden text with the lamp off? Compares the block footprints, seen from above and slightly blurred
 * (as from across a room), with every letter A to Z drawn in the plain font. The reference never changes with the look settings,
 * so scores of different settings can be compared (the page's own "look match" cannot: its reference moves with density).
 * Prints per case: the best matching letters and how many are right, the weakest letter's likeness (0..1), the average lead
 * over the best wrong letter, and what an OCR program reads when `tesseract` is installed.
 * Usage: node tests/look-readability-test.js                      checks the shipped settings, fails when a letter is not recognised
 *        node tests/look-readability-test.js '{"lookCellMm":3}'   adds one more run per case with these settings
 * Env as in tests/test-helpers.js. Cases run side by side, each in its own browser. */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { openPage, waitForLayout, readScores, pct, saveViews, writeDataUrl, SHOTS_DIR } = require('./test-helpers');

const SETTLE_MS = 600;
const PARALLEL_BROWSERS = 3;
const WORDS = (process.env.SHADOW_ART_WORDS || 'LOVE,ALEX,PETR').split(',');   // LOVE is the built-in pair, the others go through "a name hidden in a face"
const VARIANTS = [{ label: 'shipped', settings: null }, ...process.argv.slice(2).map((text) => ({ label: text, settings: JSON.parse(text) }))];

/** Runs in the page: loads the word as a hidden pair, optionally with other settings. */
function loadWordInPage([word, settings]) {
  if (word === 'LOVE') loadHiddenPair('heart-love');
  else loadHiddenPairDefinition(buildCustomPair({ name: `${word} hidden in a face`, drawShadow: SHADOW_SHAPES.faceProfile, drawLook: fitNameInSilhouette(word, SHADOW_SHAPES.faceProfile).draw }).pair);
  if (settings) { Object.assign(state.settings, settings); scheduleRegenerate(0); }
}

/** Runs in the page: scores each letter of the word against A to Z. Returns { letters, picture (data URL of the word seen from above) }. */
function measureReadabilityInPage(word) {
  const BLUR_MM = 2.5, WINDOW_MARGIN_MM = 3, SCALE = 0.5, ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', CAP_HEIGHT_SHARE = 0.72;
  const designPxPerMm = TEST_PICTURE_WIDTH / state.settings.wallImageWidthMm;
  const paint = (draw) => {
    const canvas = document.createElement('canvas');
    canvas.width = TEST_PICTURE_WIDTH * SCALE; canvas.height = TEST_PICTURE_HEIGHT * SCALE;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.scale(SCALE, SCALE); context.fillStyle = '#000';
    draw(context);
    return canvas;
  };
  const blur = (canvas) => { const result = document.createElement('canvas'); result.width = canvas.width; result.height = canvas.height; const context = result.getContext('2d', { willReadFrequently: true }); context.filter = `blur(${BLUR_MM * designPxPerMm * SCALE}px)`; context.drawImage(canvas, 0, 0); return context; };
  const ledAt = [state.ledPosition.xPx / state.target.widthPx * TEST_PICTURE_WIDTH, state.ledPosition.yPx / state.target.heightPx * TEST_PICTURE_HEIGHT];
  const footprints = paint((context) => {
    for (const block of state.design.blocks) {
      context.beginPath();
      block.footprint.forEach(([x, y], index) => context[index ? 'lineTo' : 'moveTo'](ledAt[0] + x * designPxPerMm, ledAt[1] - y * designPxPerMm));
      context.closePath(); context.fill();
    }
  });
  // Where the plain font puts each letter: the same layout the pair used.
  const layout = word === 'LOVE' ? { fontSize: 230, centreX: 600, centreY: 340, maxWidth: 620 } : { ...fitNameInSilhouette(word, SHADOW_SHAPES.faceProfile), maxWidth: Infinity };
  const measure = document.createElement('canvas').getContext('2d');
  const font = NAME_FACE_FONT.replace('{size}', String(layout.fontSize));
  measure.font = font;
  const wordWidth = measure.measureText(word).width, squeeze = Math.min(1, layout.maxWidth / wordWidth);
  const seen = blur(footprints);
  const correlate = (first, second) => {
    let sumFirst = 0, sumSecond = 0; const count = first.length / 4;
    for (let index = 0; index < first.length; index += 4) { sumFirst += first[index]; sumSecond += second[index]; }
    const meanFirst = sumFirst / count, meanSecond = sumSecond / count;
    let cross = 0, squareFirst = 0, squareSecond = 0;
    for (let index = 0; index < first.length; index += 4) { const a = first[index] - meanFirst, b = second[index] - meanSecond; cross += a * b; squareFirst += a * a; squareSecond += b * b; }
    return cross / Math.sqrt(squareFirst * squareSecond || 1);
  };
  const letters = [...word].map((letter, index) => {
    const advance = measure.measureText(letter).width;
    const centreX = layout.centreX + squeeze * (measure.measureText(word.slice(0, index)).width + advance / 2 - wordWidth / 2);
    const halfWidth = squeeze * advance / 2 + WINDOW_MARGIN_MM * designPxPerMm, halfHeight = layout.fontSize * CAP_HEIGHT_SHARE / 2 + WINDOW_MARGIN_MM * designPxPerMm;
    const window_ = [centreX - halfWidth, layout.centreY - halfHeight, 2 * halfWidth, 2 * halfHeight].map((value) => Math.round(value * SCALE));
    const seenPixels = seen.getImageData(...window_).data;
    const scores = [...ALPHABET].map((candidate) => {
      const template = blur(paint((context) => { context.font = font; context.textAlign = 'center'; context.textBaseline = 'middle'; context.translate(centreX, layout.centreY); context.scale(squeeze, 1); context.fillText(candidate, 0, 0); }));
      return { candidate, score: correlate(seenPixels, template.getImageData(...window_).data) };
    }).sort((first, second) => second.score - first.score);
    const own = scores.find((entry) => entry.candidate === letter).score, rival = scores.find((entry) => entry.candidate !== letter);
    return { letter, own, readAs: scores[0].candidate, rival: rival.candidate, lead: own - rival.score };
  });
  const halfWord = squeeze * wordWidth / 2 + 20, halfTall = layout.fontSize / 2;
  const crop = document.createElement('canvas'); crop.width = 2 * halfWord; crop.height = 2 * halfTall;
  const cropContext = crop.getContext('2d'); cropContext.fillStyle = '#fff'; cropContext.fillRect(0, 0, crop.width, crop.height);
  cropContext.filter = `blur(${BLUR_MM * designPxPerMm}px)`;
  cropContext.drawImage(footprints, (layout.centreX - halfWord) * SCALE, (layout.centreY - halfTall) * SCALE, crop.width * SCALE, crop.height * SCALE, 0, 0, crop.width, crop.height);
  return { letters, picture: crop.toDataURL('image/png') };
}

/** What an OCR program reads in the word picture, or null when tesseract is not installed. */
function readWithOcr(pictureDataUrl, name) {
  const file = path.join(os.tmpdir(), `look-readability-${process.pid}-${name}.png`);
  fs.writeFileSync(file, Buffer.from(pictureDataUrl.split(',')[1], 'base64'));
  try { return execFileSync('tesseract', [file, '-', '--psm', '8', '-c', 'tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); }
  catch { return null; }
  finally { fs.unlinkSync(file); }
}

async function runCase({ word, variant, index }) {
  const { browser, page, pageErrors } = await openPage();
  try {
    await page.evaluate(loadWordInPage, [word, variant.settings]);
    await page.waitForTimeout(SETTLE_MS);
    await waitForLayout(page);
    const scores = await readScores(page), { letters, picture } = await page.evaluate(measureReadabilityInPage, word);
    const recognised = letters.filter((letter) => letter.readAs === letter.letter).length;
    const weakest = Math.min(...letters.map((letter) => letter.own)), lead = letters.reduce((sum, letter) => sum + letter.lead, 0) / letters.length;
    if (SHOTS_DIR) { writeDataUrl(`read-${word}-${index}-blurred.png`, picture); await saveViews(page, `read-${word}-${index}`, ['shadow', 'look', 'daylight']); }
    const ocr = readWithOcr(picture, `${word}-${index}`);
    console.log(`${word.padEnd(6)} read as ${letters.map((letter) => letter.readAs).join('')} (${recognised}/${letters.length})  weakest ${weakest.toFixed(2)}  lead ${lead.toFixed(2)}  OCR ${String(ocr).padEnd(6)}  shadow ${pct(scores.shadow)}  blocks ${String(scores.blocks).padStart(3)}  look ${pct(scores.look.match)}  ${variant.label}`);
    if (pageErrors.length) console.log('Page errors:', pageErrors);
    return !pageErrors.length && (variant.settings !== null || recognised === letters.length);
  } finally { await browser.close(); }
}

(async () => {
  const cases = VARIANTS.flatMap((variant, index) => WORDS.map((word) => ({ word, variant, index })));
  let isOk = true;
  await Promise.all(Array.from({ length: PARALLEL_BROWSERS }, async () => { while (cases.length) isOk = (await runCase(cases.shift())) && isOk; }));
  process.exit(isOk ? 0 : 1);
})();
