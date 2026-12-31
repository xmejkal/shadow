/* First-run guide: walks picture, shadow, build, download the way a new visitor would, then checks that closing it is remembered.
 * Usage: node tests/first-run-guide-test.js [phone|ipad|desktop] */
'use strict';
const assert = require('assert');
const path = require('path');
const { openPage, waitForLayout, SHOTS_DIR } = require('./test-helpers');
const SCREENS = { phone: { width: 390, height: 844 }, ipad: { width: 820, height: 1180 }, desktop: { width: 1440, height: 900 } };
const screenName = process.argv[2] || 'phone';

(async () => {
  const { browser, page, pageErrors } = await openPage((newPage) => newPage.setViewportSize(SCREENS[screenName]));
  const current = () => page.evaluate(() => document.querySelector('.guide-steps [aria-current]').textContent.replace(/^[\d✓]/, ''));
  const inView = (selector) => page.evaluate((query) => {
    const box = document.querySelector(query).getBoundingClientRect(), hit = document.elementFromPoint(box.left + 10, box.top + box.height / 2);
    return Boolean(hit && hit.closest(query));
  }, selector);
  const shot = async (name) => { if (SHOTS_DIR) await page.screenshot({ path: path.join(SHOTS_DIR, `guide-${screenName}-${name}.png`) }); };
  await waitForLayout(page);
  assert.strictEqual(await current(), 'Picture');
  await shot('1-picture');

  await page.click('text="Pick a picture"');
  await page.waitForTimeout(300);   // the card scrolls into view on the next frame
  assert.ok(await inView('#guided-title'), 'step 1 brings the picture card into view');
  await page.selectOption('#guided-exampleSelect', 'moon');
  await page.waitForFunction(() => /Shadow/.test(document.querySelector('.guide-steps [aria-current]').textContent), null, { timeout: 60000 });
  await page.click('.guide-steps button >> nth=1');
  await page.waitForTimeout(400);
  assert.ok(await inView('#wallCanvas'), 'step 2 shows the shadow');
  await shot('2-shadow');

  await page.click('text="Next: build"');
  await page.waitForTimeout(400);
  assert.strictEqual(await current(), 'Build');
  assert.ok(await inView('#buildSetupCard>summary'), 'step 3 opens the build card');
  await shot('3-build');
  await page.click('[data-method="wood"]');
  assert.strictEqual(await current(), 'Build', 'changing one build option does not hurry on');
  await page.click('#build-done');
  await waitForLayout(page); await page.waitForTimeout(400);
  assert.strictEqual(await current(), 'Download');
  assert.ok(await page.evaluate(() => document.getElementById('makeabilityCard').open), 'step 4 opens the download card');
  await shot('4-download');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#makeDownloadButton')]);
  assert.match(download.suggestedFilename(), /\.zip$/);

  await page.click('[data-guide-close]');
  await page.reload();
  await page.waitForFunction(() => window.shadeTool);
  assert.strictEqual(await page.isVisible('#firstRunGuide'), false, 'a closed guide stays closed');
  await page.click('#guideShowButton');
  assert.strictEqual(await current(), 'Picture');
  await page.click('[data-mode-id="sculpture"]');
  assert.strictEqual(await page.isVisible('#firstRunGuide'), false, 'the guide is about the single-lamp object');
  assert.deepStrictEqual(pageErrors, []);
  console.log(`PASS first-run guide, ${screenName}`);
  await browser.close();
})().catch((error) => { console.error('FAIL', screenName, error.message); process.exit(1); });
