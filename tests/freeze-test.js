/* Measures how long the page is unresponsive while a hidden-shape pair is calculated: a timer ticking every 10 ms in the
 * page records its longest gap. Usage: node tests/freeze-test.js [pairId,...] */
'use strict';
const { openPage, waitForLayout, readScores, pct } = require('./test-helpers');
const PAIRS = (process.argv[2] || 'heart-hill').split(',');
(async () => {
  const { browser, page, pageErrors } = await openPage();
  let failures = 0;
  for (const id of PAIRS) {
    await page.evaluate(() => { window.longestGapMs = 0; let last = performance.now(); window.gapTimer = setInterval(() => { const now = performance.now(); window.longestGapMs = Math.max(window.longestGapMs, now - last); last = now; }, 10); });
    const started = Date.now();
    await page.evaluate((pairId) => { window.longestGapMs = 0; loadHiddenPair(pairId); }, id);
    await page.waitForTimeout(300);
    await waitForLayout(page);
    const seconds = (Date.now() - started) / 1000;
    const gap = await page.evaluate(() => window.longestGapMs);
    const scores = await readScores(page);
    const ok = gap < 1500;
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${seconds.toFixed(1)} s total, longest freeze ${Math.round(gap)} ms, shadow ${pct(scores.shadow)}, look ${scores.look ? pct(scores.look.match) : 'n/a'}`);
  }
  console.log('page errors:', pageErrors.length ? pageErrors : 'none');
  await browser.close(); process.exit(failures || pageErrors.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
