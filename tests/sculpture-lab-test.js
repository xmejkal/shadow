/* Headless check of the sculpture lab card: short searches with two and three lamps, the longest freeze while searching, a raised
 * lamp, and the zip download.
 * Usage: node tests/sculpture-lab-test.js   (env as in tests/test-helpers.js) */
'use strict';
const { openPage, SHOTS_DIR } = require('./test-helpers');
const TRIES = 300;
const SEARCH_TIMEOUT_MS = 120000;
const MIN_WORST_MATCH_PERCENT = { 'star + cat': 93, 'heart + hello': 90, 'moon + house': 60, 'star + cat + heart': 80 };
const MAX_FREEZE_MS = 800;   // 200 to 420 ms measured with software 3D drawing

const percentIn = (text) => Number((text.match(/(\d+) % match/) || [])[1]);
async function searchPair(page) {
  await page.click('#lab-learn');
  await page.waitForFunction(() => /^Done in/.test(document.getElementById('lab-status').textContent), null, { timeout: SEARCH_TIMEOUT_MS });
  return Promise.all((await page.locator('.lab-wall:not([hidden]) figcaption').all()).map(async (caption) => percentIn(await caption.innerText())));
}

(async () => {
  // The lab draws a new random seed for every search, so the page gets a repeatable Math.random.
  const { browser, page, pageErrors } = await openPage((newPage) => newPage.addInitScript(() => { let value = 1; Math.random = () => { value = (value * 1664525 + 1013904223) >>> 0; return value / 4294967296; }; }));
  let failures = 0;
  const check = (ok, text) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`); };
  await page.click('[data-mode-id="sculpture"]');
  await page.waitForFunction(() => /^Done in/.test(document.getElementById('lab-status').textContent), null, { timeout: SEARCH_TIMEOUT_MS });
  await page.evaluate((tries) => { const range = document.getElementById('lab-tries'); range.value = tries; range.dispatchEvent(new Event('input')); }, TRIES);
  await page.evaluate(() => { window.longestGapMs = 0; let last = performance.now(); setInterval(() => { const now = performance.now(); window.longestGapMs = Math.max(window.longestGapMs, now - last); last = now; }, 10); });
  for (const ids of [['star', 'cat'], ['heart', 'hello'], ['moon', 'house'], ['star', 'cat', 'heart']]) {
    await page.selectOption('#lab-lampCount', String(ids.length));
    for (const [index, id] of ids.entries()) await page.selectOption(`#lab-pick${'ABC'[index]}`, id);
    const matches = await searchPair(page), name = ids.join(' + ');
    check(matches.length === ids.length && Math.min(...matches) >= MIN_WORST_MATCH_PERCENT[name], `${name}: ${matches.join(' / ')} %`);
    if (SHOTS_DIR) await page.locator('#sculptureLab').screenshot({ path: `${SHOTS_DIR}/lab-${ids.join('-')}.png` });
  }
  const freeze = await page.evaluate(() => window.longestGapMs);
  check(freeze <= MAX_FREEZE_MS, `longest freeze ${Math.round(freeze)} ms (at most ${MAX_FREEZE_MS})`);
  await page.evaluate(() => { const range = document.getElementById('lab-lampHeight'); range.value = 40; range.dispatchEvent(new Event('input')); range.dispatchEvent(new Event('change')); });
  await page.waitForFunction(() => { const { object, isBuilding } = window.sculptureLab.state; return !isBuilding && object.lamps[0].heightMm === 40; }, null, { timeout: SEARCH_TIMEOUT_MS });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }).catch(() => null), page.click('#lab-download')]);
  check(Boolean(download), `download: ${download ? download.suggestedFilename() : 'none'}`);
  if (pageErrors.length) { failures++; console.log('Page errors:', pageErrors); }
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
