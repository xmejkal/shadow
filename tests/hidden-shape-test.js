/* Headless check of the hidden-shape mode: loads each hidden pair, waits for the layout,
 * and prints the shadow match, the look match and the block count. Optionally saves screenshots.
 * Usage: node tests/hidden-shape-test.js [pairId ...]   (needs `playwright`; env as in tests/test-helpers.js)
 * Extra env: SHADOW_ART_SETTINGS='{"lookStrength":5}' overrides settings after a pair is loaded. */
'use strict';
const { openPage, waitForLayout, readScores, pct, saveViews } = require('./test-helpers');

const SETTINGS_OVERRIDE = process.env.SHADOW_ART_SETTINGS ? JSON.parse(process.env.SHADOW_ART_SETTINGS) : null;
const PAIR_START_SETTLE_MS = 500;

(async () => {
  const { browser, page, pageErrors } = await openPage();
  const requested = process.argv.slice(2);
  const pairIds = await page.evaluate(() => HIDDEN_PAIRS.map((pair) => pair.id));
  let failures = 0;
  for (const pairId of pairIds.filter((id) => !requested.length || requested.includes(id))) {
    await page.evaluate(([id, override]) => { loadHiddenPair(id); if (override) { Object.assign(state.settings, override); scheduleRegenerate(0); } }, [pairId, SETTINGS_OVERRIDE]);
    await page.waitForTimeout(PAIR_START_SETTLE_MS);
    const startedAt = Date.now();
    await waitForLayout(page);
    const result = await readScores(page);
    const look = result.look || {};
    const relief = look.reliefErrorMm === undefined ? '' : `  relief error ${look.reliefErrorMm.toFixed(1)} mm, allowed ${pct(look.reachableReliefShare)}`;
    console.log(`${pairId.padEnd(16)} blocks ${String(result.blocks).padStart(4)}  shadow ${pct(result.shadow)} (missing ${pct(result.missing)}, extra ${pct(result.extra)})  look ${pct(look.match)}  look fits ${pct(look.reachableShare)}${relief}  ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
    if (look.match === undefined && !SETTINGS_OVERRIDE) failures++;
    await saveViews(page, pairId);
  }
  if (pageErrors.length) { failures++; console.log('Page errors:', pageErrors); }
  await browser.close();
  process.exit(failures ? 1 : 0);
})();
