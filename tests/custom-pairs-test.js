/* Headless check of the custom pairs: "a name hidden in a face" and "describe both pictures" (with a canned Claude answer).
 * Usage: node tests/custom-pairs-test.js   Env: SHADOW_ART_LOCAL_LIBS, SHADOW_ART_CHROME, SHADOW_ART_SHOTS as in tests/test-helpers.js. */
'use strict';
const { openPage, waitForLayout, readScores, pct, saveViews, writeDataUrl, SHOTS_DIR } = require('./test-helpers');

const NAMES = (process.env.SHADOW_ART_NAMES || 'ALEX,Sam Lee').split(',');
const SETTINGS_OVERRIDE = process.env.SHADOW_ART_SETTINGS ? JSON.parse(process.env.SHADOW_ART_SETTINGS) : null;

/** A canned Claude answer: a big moon-like disc, and a cat-like blob inside it. */
const CANNED_ANSWER = `<shadow><svg viewBox="0 0 1200 800"><circle cx="600" cy="400" r="330" fill="#000"/></svg></shadow>
<look><svg viewBox="0 0 1200 800"><ellipse cx="600" cy="440" rx="200" ry="170" fill="#000"/><polygon points="430,330 440,170 560,270" fill="#000"/><polygon points="770,330 760,170 640,270" fill="#000"/><circle cx="530" cy="420" r="35" fill="#fff"/><circle cx="670" cy="420" r="35" fill="#fff"/><script>alert(1)</script><circle cx="1500" cy="400" r="50" fill="url(#x)"/></svg></look>`;

async function shot(page, name) {
  if (!SHOTS_DIR) return;
  await saveViews(page, name, ['shadow', 'look', 'daylight']);
  writeDataUrl(`${name}-preview.png`, await page.evaluate(() => document.getElementById('nameFacePreview').toDataURL('image/png')));
}
const describe = ({ blocks, shadow, look }) => `blocks ${blocks}, shadow ${pct(shadow)}, look ${pct(look && look.match)}, look fits ${pct(look && look.reachableShare)}`;

(async () => {
  // Pretend to be a Claude artifact that can answer.
  const { browser, page, pageErrors } = await openPage((newPage) => newPage.addInitScript((answer) => { window.claude = { use: async (name) => (name === 'sample' ? async () => ({ text: answer, truncated: false }) : null) }; }, CANNED_ANSWER));
  await page.waitForTimeout(2500);
  let failures = 0;

  await page.click('[data-mode-id="name-in-face"]');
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
    const result = await readScores(page);
    console.log(`name-face "${name}": ${describe(result)}  ${await page.textContent('#nameFaceNote')}`);
    await shot(page, `name-${name.replace(/\W/g, '')}`);
  }

  if (process.env.SHADOW_ART_SKIP_PROMPT) { await browser.close(); process.exit(failures ? 1 : 0); }
  await page.click('[data-mode-id="hidden-shape"]');
  await page.fill('#promptLook', 'a cat'); await page.fill('#promptShadow', 'a full moon');
  await page.waitForFunction(() => !document.getElementById('promptMakeButton').disabled, null, { timeout: 15000 });
  await page.click('#promptMakeButton');
  await page.waitForTimeout(1500);
  await waitForLayout(page);
  const promptResult = await readScores(page);
  console.log(`prompt pair: ${describe(promptResult)}  ${await page.textContent('#promptNote')}`);
  await shot(page, 'prompt-cat-moon');
  if (pageErrors.length) { failures++; console.log('Page errors:', pageErrors); }
  await browser.close();
  process.exit(failures ? 1 : 0);
})();
