/* Headless smoke test: loads index.html, runs every engine on the built-in samples,
 * and fails on page errors or empty meshes.
 * Usage: node tests/smoke-test.js   (needs `playwright`)
 * Offline: SHADOW_ART_LOCAL_LIBS=/path/to/node_modules serves three and jszip from disk. */
'use strict';
const path = require('path');
const { chromium } = require('playwright');

const PAGE_URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
const LOCAL_LIBS = process.env.SHADOW_ART_LOCAL_LIBS;
const ENGINE_IDS = ['standing-blocks', 'cylinder-stencil', 'terrain-board'];
const SAMPLE_NAMES = ['bird', 'moon'];
const RESULT_TIMEOUT_MS = 60000;
const REGENERATE_SETTLE_MS = 800;

async function routeLibrariesLocally(page) {
  if (!LOCAL_LIBS) return;
  const serve = (pattern, file) => page.route(pattern, (route) => route.fulfill({ path: path.join(LOCAL_LIBS, file), contentType: 'text/javascript' }));
  await serve('**/three.min.js', 'three/build/three.min.js');
  await serve('**/OrbitControls.js', 'three/examples/js/controls/OrbitControls.js');
  await serve('**/jszip.min.js', 'jszip/dist/jszip.min.js');
  await page.route('**/fonts.googleapis.com/**', (route) => route.abort());
}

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
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) pageErrors.push('console.error: ' + message.text()); });
  await routeLibrariesLocally(page);
  await page.goto(PAGE_URL);
  await page.waitForFunction(() => window.shadeTool, null, { timeout: RESULT_TIMEOUT_MS });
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
  if (pageErrors.length) { failures++; console.log('Page errors:', pageErrors); }
  await browser.close();
  process.exit(failures ? 1 : 0);
})();
