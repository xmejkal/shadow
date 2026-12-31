/* Shared helpers for the headless page tests (Playwright). Not a test by itself.
 * Env: SHADOW_ART_LOCAL_LIBS=/path/to/node_modules serves three and jszip from disk (offline runs),
 *      SHADOW_ART_CHROME=/path/to/chrome picks the browser, SHADOW_ART_SHOTS=/dir saves screenshots. */
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const PAGE_URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
const LOCAL_LIBS = process.env.SHADOW_ART_LOCAL_LIBS;
const SHOTS_DIR = process.env.SHADOW_ART_SHOTS;
const PAGE_READY_TIMEOUT_MS = 60000;
const RESULT_TIMEOUT_MS = 180000;
const VIEWPORT = { width: 1300, height: 900 };
const VIEW_SETTLE_MS = 700;

async function routeLibrariesLocally(page) {
  if (!LOCAL_LIBS) return;
  const serve = (pattern, file) => page.route(pattern, (route) => route.fulfill({ path: path.join(LOCAL_LIBS, file), contentType: 'text/javascript' }));
  await serve('**/three.min.js', 'three/build/three.min.js');
  await serve('**/OrbitControls.js', 'three/examples/js/controls/OrbitControls.js');
  await serve('**/jszip.min.js', 'jszip/dist/jszip.min.js');
  await page.route('**/fonts.googleapis.com/**', (route) => route.abort());
}

/** Opens the page; `beforeLoad(page)` may add init scripts. Returns { browser, page, pageErrors }. */
async function openPage(beforeLoad) {
  const browser = await chromium.launch({ executablePath: process.env.SHADOW_ART_CHROME || undefined, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: VIEWPORT });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) pageErrors.push('console.error: ' + message.text()); });
  await routeLibrariesLocally(page);
  if (beforeLoad) await beforeLoad(page);
  await page.goto(PAGE_URL);
  await page.waitForFunction(() => window.shadeTool, null, { timeout: PAGE_READY_TIMEOUT_MS });
  return { browser, page, pageErrors };
}

/** Waits until the layout is calculated and the mesh exists. */
const waitForLayout = (page) => page.waitForFunction(() => !/Calculating|Learning/.test(document.querySelector('#status').textContent) && window.shadeTool.state.triangles, null, { timeout: RESULT_TIMEOUT_MS });

/** Scores of the current design: block count, shadow match, and the hidden-look summary when there is one. */
const readScores = (page) => page.evaluate(() => {
  const { design, lastComparison } = window.shadeTool.state, look = design.scatterSummary && design.scatterSummary.look;
  return { blocks: design.blocks.length, shadow: lastComparison.match, missing: lastComparison.missing, extra: lastComparison.extra, look };
});

const pct = (value) => (value === null || value === undefined ? '  n/a' : `${Math.round(value * 100)}`.padStart(4) + '%');

/** Saves a data URL (image/png) from the page as a file. */
function writeDataUrl(fileName, dataUrl) { fs.writeFileSync(path.join(SHOTS_DIR, fileName), Buffer.from(dataUrl.split(',')[1], 'base64')); }

/** Saves the wall canvas in several views (and the lamp-off view tilted) as `<name>-<view>.png`; does nothing without SHADOW_ART_SHOTS. */
async function saveViews(page, name, views = ['shadow', 'look', 'daylight', 'daylight-tilted']) {
  if (!SHOTS_DIR) return;
  for (const view of views) {
    await page.evaluate((viewName) => { daylightView.isTilted = viewName.endsWith('-tilted'); setView(viewName.replace('-tilted', '')); }, view);
    await page.waitForTimeout(VIEW_SETTLE_MS);
    writeDataUrl(`${name}-${view}.png`, await page.evaluate(() => document.getElementById('wallCanvas').toDataURL('image/png')));
  }
  await page.evaluate(() => { daylightView.isTilted = false; });
}

module.exports = { routeLibrariesLocally, openPage, waitForLayout, readScores, pct, saveViews, writeDataUrl, SHOTS_DIR, RESULT_TIMEOUT_MS };
