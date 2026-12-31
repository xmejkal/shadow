/* Headless smoke test: loads index.html, runs every engine on the built-in samples,
 * and fails on page errors or empty meshes.
 * Usage: node tests/smoke-test.js   (needs `playwright`; env as in tests/test-helpers.js) */
'use strict';
const { openPage } = require('./test-helpers');

const ENGINE_IDS = ['standing-blocks', 'cylinder-stencil', 'terrain-board'];
const SAMPLE_NAMES = ['bird', 'moon'];
const RESULT_TIMEOUT_MS = 60000;
const REGENERATE_SETTLE_MS = 800;

async function waitForResult(page) {
  await page.waitForTimeout(REGENERATE_SETTLE_MS);
  await page.waitForFunction(() => !/Calculating/.test(document.querySelector('#status').textContent), null, { timeout: RESULT_TIMEOUT_MS });
  return page.evaluate(() => ({
    status: document.querySelector('#status').textContent,
    isError: document.querySelector('#status').classList.contains('error'),
    triangleCount: window.shadeTool.state.triangles ? window.shadeTool.state.triangles.length / 9 : 0,
  }));
}
(async () => {
  const { browser, page, pageErrors } = await openPage();
  // The classic controls live behind the Advanced toggle since the UX rework.
  await page.evaluate(() => document.body.classList.add('show-advanced'));

  let failures = 0;
  for (const engineId of ENGINE_IDS) {
    await page.selectOption('#setting-engineId', engineId);
    for (const sampleName of SAMPLE_NAMES) {
      await page.selectOption('#testPictureSelect', sampleName);
      const result = await waitForResult(page);
      const passed = !result.isError && result.triangleCount > 0;
      if (!passed) failures++;
      console.log(`${passed ? 'PASS' : 'FAIL'}  ${engineId} / ${sampleName}: ${result.status}`);
    }
  }

  // Terrain guard: the block-only dials must never switch the engine away from terrain.
  await page.selectOption('#setting-engineId', 'terrain-board');
  await waitForResult(page);
  await page.evaluate(() => { const find = document.getElementById('suggestButton'); if (find) find.click(); });
  await page.waitForTimeout(REGENERATE_SETTLE_MS);
  const engineAfterFind = await page.evaluate(() => window.shadeTool.state.settings.engineId);
  const guardPassed = engineAfterFind === 'terrain-board';
  if (!guardPassed) failures++;
  console.log(`${guardPassed ? 'PASS' : 'FAIL'}  terrain stays selected after the Find button (${engineAfterFind})`);

  // A failing design listener must not stop the ones registered after it. Its logged error is expected, so it is taken out again.
  const errorCountBefore = pageErrors.length;
  const laterListenerRan = await page.evaluate(() => {
    let ran = false;
    UX.onDesign(() => { throw new Error('test listener'); });
    UX.onDesign(() => { ran = true; });
    renderStats(state.design);
    return ran;
  });
  const listenerPassed = laterListenerRan && pageErrors.splice(errorCountBefore, 1).length === 1;
  if (!listenerPassed) failures++;
  console.log(`${listenerPassed ? 'PASS' : 'FAIL'}  a failing design listener is logged and does not stop the next one`);
  if (pageErrors.length) { failures++; console.log('Page errors:', pageErrors); }
  await browser.close();
  process.exit(failures ? 1 : 0);
})();
