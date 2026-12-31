/* Loads a picture, runs the lamp spot search in the page, and checks the suggestion and the "Move the lamp there" button.
 * Usage: node tests/lamp-spot-test.js [pictureId,...] */
'use strict';
const { openPage, waitForLayout } = require('./test-helpers');
const PICTURES = (process.argv[2] || 'bird,cat,hello').split(',');
const SEARCH_TIMEOUT_MS = 120000;
(async () => {
  const { browser, page, pageErrors } = await openPage();
  let failures = 0;
  for (const id of PICTURES) {
    await page.evaluate((pictureId) => loadTestPicture(pictureId), id);
    await waitForLayout(page);
    await page.waitForTimeout(8000); // let the page's own background measurements finish first
    const before = await page.evaluate(() => ({ ...window.shadeTool.state.ledPosition, match: window.shadeTool.state.lastComparison.match }));
    const started = Date.now();
    await page.click('#lampSpotButton');
    await page.waitForFunction(() => !window.lampSpot.isSearching && window.lampSpot.suggestion, null, { timeout: SEARCH_TIMEOUT_MS });
    const seconds = (Date.now() - started) / 1000;
    const suggestion = await page.evaluate(() => window.lampSpot.suggestion);
    let after = null;
    if (suggestion.isWorthMoving) {
      await page.click('[data-lamp=use]');
      await waitForLayout(page);
      after = await page.evaluate(() => ({ ...window.shadeTool.state.ledPosition, match: window.shadeTool.state.lastComparison.match }));
    }
    const ok = !suggestion.isWorthMoving || after.match >= before.match - 0.005;
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${seconds.toFixed(1)} s; quick estimate ${(suggestion.currentScore * 100).toFixed(0)} -> ${(suggestion.score * 100).toFixed(0)} %; real match ${(before.match * 100).toFixed(0)} -> ${after ? (after.match * 100).toFixed(0) : 'kept'} %`);
  }
  console.log('page errors:', pageErrors.length ? pageErrors : 'none');
  await browser.close();
  process.exit(failures || pageErrors.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
