/* Headless check of the sculpture lab card: runs a short search for two picture pairs, moves a slider and downloads the zip.
 * Usage: node tests/sculpture-lab-test.js   (env as in tests/test-helpers.js) */
'use strict';
const { openPage } = require('./test-helpers');
const TRIES = 300;
const SEARCH_TIMEOUT_MS = 120000;
const MIN_WORST_MATCH_PERCENT = { 'star + cat': 85, 'heart + hello': 70 };

const percentIn = (text) => Number((text.match(/(\d+) % match/) || [])[1]);
async function searchPair(page) {
  await page.click('#lab-learn');
  await page.waitForFunction(() => /^Done in/.test(document.getElementById('lab-status').textContent), null, { timeout: SEARCH_TIMEOUT_MS });
  return Promise.all(['#lab-captionA', '#lab-captionB'].map(async (selector) => percentIn(await page.locator(selector).innerText())));
}

(async () => {
  // The lab draws a new random seed for every search and an unlucky one can end at 0 %, so the page gets a repeatable Math.random.
  const { browser, page, pageErrors } = await openPage((newPage) => newPage.addInitScript(() => { let value = 1; Math.random = () => { value = (value * 1664525 + 1013904223) >>> 0; return value / 4294967296; }; }));
  let failures = 0;
  const check = (ok, text) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`); };
  await page.locator('#sculptureLab').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => /^Done in/.test(document.getElementById('lab-status').textContent), null, { timeout: SEARCH_TIMEOUT_MS });
  await page.evaluate((tries) => { const range = document.getElementById('lab-tries'); range.value = tries; range.dispatchEvent(new Event('input')); }, TRIES);
  for (const [first, second] of [['star', 'cat'], ['heart', 'hello']]) {
    await page.selectOption('#lab-pickA', first); await page.selectOption('#lab-pickB', second);
    const matches = await searchPair(page), pair = `${first} + ${second}`;
    check(Math.min(...matches) >= MIN_WORST_MATCH_PERCENT[pair], `${pair}: ${matches.join(' / ')} %`);
  }
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }).catch(() => null), page.click('#lab-download')]);
  check(Boolean(download), `download: ${download ? download.suggestedFilename() : 'none'}`);
  if (pageErrors.length) { failures++; console.log('Page errors:', pageErrors); }
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
