/* Measures the page height and saves a full-page screenshot at phone, iPad and desktop width.
 * Usage: node tests/page-shots.js <page-dir> <name-prefix> [mode,...]   (SHADOW_ART_SHOTS=/dir, SHADOW_ART_LOCAL_LIBS=/path) */
'use strict';
const path = require('path');
const { chromium } = require('playwright');
const { routeLibrariesLocally } = require('./test-helpers');
const DEVICES = { phone: { width: 390, height: 844, hasTouch: true, isMobile: true }, ipad: { width: 820, height: 1180, hasTouch: true, isMobile: true }, desktop: { width: 1440, height: 900 } };
const [pageDir, prefix, modes] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  await Promise.all(Object.entries(DEVICES).map(async ([device, { width, height, ...options }]) => {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, ...options });
    const page = await context.newPage();
    page.on('pageerror', (error) => console.log('PAGE ERROR', error.message));
    await routeLibrariesLocally(page);
    await page.goto('file://' + path.resolve(pageDir, 'index.html'));
    await page.waitForFunction(() => window.shadeTool && window.shadeTool.state.triangles, null, { timeout: 90000 });
    for (const mode of (modes ? modes.split(',') : [''])) {
      if (mode) await page.evaluate((id) => PageModes.show(id), mode);
      await page.waitForTimeout(2500);
      const size = await page.evaluate(() => [document.documentElement.scrollHeight, document.documentElement.scrollWidth]);
      console.log(`${device} ${mode || 'whole page'}: ${size[0]} px tall, ${size[1]} px wide (screen ${width})`);
      await page.screenshot({ path: path.join(process.env.SHADOW_ART_SHOTS, `${prefix}${mode ? '-' + mode : ''}-${device}.png`), fullPage: true });
    }
    await context.close();
  }));
  await browser.close();
})().catch((error) => { console.error(error); process.exit(1); });
