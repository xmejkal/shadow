/* Headless check of the custom pairs: "a name hidden in a face" and "describe both pictures" (with a canned Claude answer).
 * Usage: node tests/custom-pairs-test.js   Env: SHADOW_ART_LOCAL_LIBS, SHADOW_ART_CHROME, SHADOW_ART_SHOTS as in hidden-shape-test.js. */
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const PAGE_URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
const LOCAL_LIBS = process.env.SHADOW_ART_LOCAL_LIBS;
const SHOTS_DIR = process.env.SHADOW_ART_SHOTS;
const NAMES = (process.env.SHADOW_ART_NAMES || 'ALEX,Sam Lee').split(',');
const RESULT_TIMEOUT_MS = 180000;
const SETTINGS_OVERRIDE = process.env.SHADOW_ART_SETTINGS ? JSON.parse(process.env.SHADOW_ART_SETTINGS) : null;

/** A canned Claude answer: a big moon-like disc, and a cat-like blob inside it. */
const CANNED_ANSWER = `<shadow><svg viewBox="0 0 1200 800"><circle cx="600" cy="400" r="330" fill="#000"/></svg></shadow>
<look><svg viewBox="0 0 1200 800"><ellipse cx="600" cy="440" rx="200" ry="170" fill="#000"/><polygon points="430,330 440,170 560,270" fill="#000"/><polygon points="770,330 760,170 640,270" fill="#000"/><circle cx="530" cy="420" r="35" fill="#fff"/><circle cx="670" cy="420" r="35" fill="#fff"/><script>alert(1)</script><circle cx="1500" cy="400" r="50" fill="url(#x)"/></svg></look>`;

async function routeLibrariesLocally(page) {
  if (!LOCAL_LIBS) return;
  const serve = (pattern, file) => page.route(pattern, (route) => route.fulfill({ path: path.join(LOCAL_LIBS, file), contentType: 'text/javascript' }));
  await serve('**/three.min.js', 'three/build/three.min.js');
  await serve('**/OrbitControls.js', 'three/examples/js/controls/OrbitControls.js');
  await serve('**/jszip.min.js', 'jszip/dist/jszip.min.js');
  await page.route('**/fonts.googleapis.com/**', (route) => route.abort());
}
const waitForLayout = (page) => page.waitForFunction(() => !/Calculating|Learning/.test(document.querySelector('#status').textContent) && window.shadeTool.state.triangles, null, { timeout: RESULT_TIMEOUT_MS });
const summary = (page) => page.evaluate(() => {
  const { design, lastComparison } = window.shadeTool.state, look = design.scatterSummary.look;
  return { blocks: design.blocks.length, shadow: lastComparison.match, look: look && look.match, fits: look && look.reachableShare };
});
const pct = (value) => `${Math.round(value * 100)}%`;
async function shot(page, name) {
  if (!SHOTS_DIR) return;
  for (const view of ['shadow', 'look', 'daylight']) {
    await page.evaluate((viewName) => setView(viewName), view);
    await page.waitForTimeout(700);
    const dataUrl = await page.evaluate(() => document.getElementById('wallCanvas').toDataURL('image/png'));
    fs.writeFileSync(path.join(SHOTS_DIR, `${name}-${view}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'));
  }
  const previewUrl = await page.evaluate(() => document.getElementById('nameFacePreview').toDataURL('image/png'));
  fs.writeFileSync(path.join(SHOTS_DIR, `${name}-preview.png`), Buffer.from(previewUrl.split(',')[1], 'base64'));
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.SHADOW_ART_CHROME || undefined, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await routeLibrariesLocally(page);
  // Pretend to be a Claude artifact that can answer.
  await page.addInitScript((answer) => { window.claude = { use: async (name) => (name === 'sample' ? async () => ({ text: answer, truncated: false }) : null) }; }, CANNED_ANSWER);
  await page.goto(PAGE_URL);
  await page.waitForFunction(() => window.shadeTool, null, { timeout: 60000 });
  await page.waitForTimeout(2500);
  let failures = 0;

  for (const name of NAMES) {
    await page.fill('#nameFaceName', name);
    await page.waitForTimeout(2500);
    const note = await page.textContent('#nameFaceNote');
    const disabled = await page.evaluate(() => document.getElementById('nameFaceMake').disabled);
    if (disabled) { failures++; console.log(`FAIL name "${name}": ${note}`); continue; }
    await page.click('#nameFaceMake');
    if (SETTINGS_OVERRIDE) await page.evaluate((override) => { Object.assign(state.settings, override); scheduleRegenerate(0); }, SETTINGS_OVERRIDE);
    await page.waitForTimeout(600);
    await waitForLayout(page);
    const result = await summary(page);
    console.log(`name-face "${name}": blocks ${result.blocks}, shadow ${pct(result.shadow)}, look ${pct(result.look)}, look fits ${pct(result.fits)}  ${await page.textContent('#nameFaceNote')}`);
    await shot(page, `name-${name.replace(/\W/g, '')}`);
  }

  if (process.env.SHADOW_ART_SKIP_PROMPT) { await browser.close(); process.exit(failures ? 1 : 0); }
  await page.fill('#promptLook', 'a cat'); await page.fill('#promptShadow', 'a full moon');
  await page.waitForFunction(() => !document.getElementById('promptMakeButton').disabled, null, { timeout: 15000 });
  await page.click('#promptMakeButton');
  await page.waitForTimeout(1500);
  await waitForLayout(page);
  const promptResult = await summary(page);
  console.log(`prompt pair: blocks ${promptResult.blocks}, shadow ${pct(promptResult.shadow)}, look ${pct(promptResult.look)}, look fits ${pct(promptResult.fits)}  ${await page.textContent('#promptNote')}`);
  await shot(page, 'prompt-cat-moon');
  const scriptRan = await page.evaluate(() => typeof window.__x !== 'undefined');
  if (pageErrors.length) { failures++; console.log('Page errors:', pageErrors); }
  void scriptRan;
  await browser.close();
  process.exit(failures ? 1 : 0);
})();
