/* Block width across hidden looks: a thin look narrows the blocks, the next bold one must give the normal width back,
 * and a width the person set by hand must stay. Usage: node tests/look-upload-test.js   (env as in tests/test-helpers.js) */
'use strict';
const { openPage } = require('./test-helpers');

const NORMAL = [5, 6];   // block width and depth of PAIR_BASE_SETTINGS
/** Each case: steps to run in the page, then the block width and depth (mm) that must be left. */
const CASES = [
  { name: 'thin look narrows the blocks', steps: ['thin'], expected: [3, 4] },
  { name: 'thin look narrows a width set by hand too', steps: [{ pegWidthMm: 4, blockDepthMm: 5 }, 'thin'], expected: [3, 4] },
  { name: 'bold after thin', steps: ['thin', 'bold'], expected: NORMAL },
  { name: 'bold after two thin ones', steps: ['thin', 'thin', 'bold'], expected: NORMAL },
  { name: 'bold after a thin name in a face', steps: ['thinPair', 'bold'], expected: NORMAL },
  { name: 'removing a thin look', steps: ['thin', 'remove'], expected: NORMAL },
  { name: 'width set by hand before the thin look', steps: [{ pegWidthMm: 4, blockDepthMm: 5 }, 'thin', 'bold'], expected: [4, 5] },
  { name: 'width set by hand during the thin look', steps: ['thin', { pegWidthMm: 7 }, 'bold'], expected: [7, 6] },
  { name: 'width set by hand, no thin look', steps: [{ pegWidthMm: 3, blockDepthMm: 3.5 }, 'bold'], expected: [3, 3.5] },
];

(async () => {
  const { browser, page, pageErrors } = await openPage();
  let failures = 0;
  for (const { name, steps, expected } of CASES) {
    const result = await page.evaluate((stepList) => {
      const line = (lineWidth) => (context) => { context.fillStyle = INK; context.fillRect(300, 300, 600, lineWidth); };
      const thin = line(12), bold = line(200);
      const actions = {
        thin: () => applyLookCanvas(canvasFromDraw(thin), 'thin'), bold: () => applyLookCanvas(canvasFromDraw(bold), 'bold'), remove: clearHiddenLook,
        thinPair: () => loadHiddenPairDefinition(buildCustomPair({ name: 'thin pair', drawShadow: SHADOW_SHAPES.disc, drawLook: thin }).pair),
      };
      loadHiddenPair('disc-cat');
      for (const step of stepList) if (typeof step === 'string') actions[step](); else Object.assign(state.settings, step);
      return [state.settings.pegWidthMm, state.settings.blockDepthMm];
    }, steps);
    const isPass = String(result) === String(expected);
    if (!isPass) failures++;
    console.log(`${isPass ? 'PASS' : 'FAIL'}  ${name}: ${result.join(' x ')} mm${isPass ? '' : `, expected ${expected.join(' x ')} mm`}`);
  }
  if (pageErrors.length) { failures++; console.log('Page errors:', pageErrors); }
  await browser.close();
  process.exit(failures ? 1 : 0);
})();
