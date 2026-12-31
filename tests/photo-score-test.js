/* Photo scoring: camera geometry alone, then the card "Check the real shadow" with two SYNTHETIC photos of the heart test board
 * (rendered from the print file by separate code: real irradiance, tilted camera, JPEG). Usage: node tests/photo-score-test.js [phone] */
'use strict';
const assert = require('assert');
const path = require('path');
const PhotoScore = require('../js/photo-score.js');
const { openPage, waitForLayout, SHOTS_DIR } = require('./test-helpers');
const PHOTOS = [   // expected: the match measured on the 3D model itself, without any camera
  { file: 'heart-board-synthetic.jpg', expected: 0.942 },
  { file: 'heart-board-synthetic-lamp-10mm-high.jpg', expected: 0.829 },
];
const ALLOWED_ERROR = 0.015;

/** A known camera must be found again from the four corners and its distance alone. */
function testCamera() {
  const focal = 3000, size = [2016, 1512], tilt = 0.2, distance = 600;
  const position = [Math.sin(tilt) * distance, 0, Math.cos(tilt) * distance];
  const seen = (x, y, z) => {   // camera right = board y, looking at 0, 0, 0 along the tilted line
    const relative = [x - position[0], y, z - position[2]], depth = -(relative[0] * Math.sin(tilt) + relative[2] * Math.cos(tilt));
    return [size[0] / 2 + focal * relative[1] / depth, size[1] / 2 + focal * (relative[0] * Math.cos(tilt) - relative[2] * Math.sin(tilt)) / depth];
  };
  const corners = [[-50, -75], [-50, 75], [50, 75], [50, -75]];
  const camera = PhotoScore.findCamera({ boardCornersMm: corners, photoCornersPx: corners.map(([x, y]) => seen(x, y, 0)), photoWidthPx: size[0], photoHeightPx: size[1], cameraDistanceMm: distance });
  position.forEach((value, axis) => assert(Math.abs(camera.positionMm[axis] - value) < 0.5, `camera position ${camera.positionMm}`));
  const [found, wanted] = [camera.project(20, 30, 45), seen(20, 30, 45)];
  assert(Math.hypot(found[0] - wanted[0], found[1] - wanted[1]) < 0.1, `a 45 mm high point lands at ${found}, should be ${wanted}`);
}

(async () => {
  testCamera();
  console.log('PASS  camera found from four corners and its distance');
  const { browser, page, pageErrors } = await openPage((newPage) => (process.argv[2] === 'phone' ? newPage.setViewportSize({ width: 390, height: 844 }) : null));
  await waitForLayout(page);
  await page.evaluate(() => { document.getElementById('photoScoreCard').open = true; });
  await page.click('[data-photo="first-print"]');
  await page.waitForFunction(() => state.design && state.design.engine.id === 'terrain-board' && state.triangles, null, { timeout: 60000 });
  const simulated = await page.evaluate(() => state.lastComparison.match);
  assert(simulated > 0.94, `first print simulates at ${simulated}`);
  const readMatch = async () => {
    await page.waitForFunction(() => window.photoScore.comparison && document.querySelector('[data-photo="message"]').textContent === '', null, { timeout: 60000 });
    return page.evaluate(() => window.photoScore.comparison.match);
  };
  const checkMatch = (label, match, expected) => { assert(Math.abs(match - expected) < ALLOWED_ERROR, `${label}: ${match}, expected ${expected}`); console.log(`PASS  ${label}: ${(match * 100).toFixed(1)} %, model says ${(expected * 100).toFixed(1)} %`); };
  for (const { file, expected } of PHOTOS) {
    await page.evaluate(() => { window.photoScore.comparison = null; });
    await page.setInputFiles('[data-photo="file"]', path.join(__dirname, 'fixtures', file));
    checkMatch(file, await readMatch(), expected);
    if (SHOTS_DIR) await (await page.$('#photoScoreCard')).screenshot({ path: path.join(SHOTS_DIR, `photo-score-${process.argv[2] || 'wide'}-${file.replace('.jpg', '.png')}`) });
  }
  // A corner dragged a little off by hand snaps back onto the edge.
  await page.setInputFiles('[data-photo="file"]', []); await page.setInputFiles('[data-photo="file"]', path.join(__dirname, 'fixtures', PHOTOS[0].file));
  await page.waitForFunction(() => window.photoScore.comparison.match > 0.9, null, { timeout: 60000 });
  await page.evaluate(() => { window.photoScore.comparison = null; });
  const handle = await page.$('[data-photo="corner-2"]'); await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + 22, box.y + 22); await page.mouse.down(); await page.mouse.move(box.x + 24, box.y + 23, { steps: 3 }); await page.mouse.up();
  checkMatch('dragged corner snaps back', await readMatch(), PHOTOS[0].expected);
  assert.deepStrictEqual(pageErrors, []);
  await browser.close();
})().catch((error) => { console.error('FAIL ', error.message); process.exit(1); });
