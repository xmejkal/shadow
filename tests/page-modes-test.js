/* One mode at a time: each mode shows only its own card, step cards fold each other, and hidden parts start no heavy work.
 * Usage: node tests/page-modes-test.js [phone|ipad|desktop] */
'use strict';
const assert = require('assert');
const { openPage, waitForLayout } = require('./test-helpers');
const SCREENS = { phone: { width: 390, height: 844 }, ipad: { width: 820, height: 1180 }, desktop: { width: 1440, height: 900 } };
const MODE_CARDS = { photo: 'guided-flow', 'hidden-shape': 'hiddenShapes', 'name-in-face': 'nameFaceBuilder', sculpture: 'sculptureLab' };
const STEP_CARDS = ['buildSetupCard', 'effectDialsCard', 'makeabilityCard'];
const QUIET_MS = 1500;
const screenName = process.argv[2] || 'phone';

/** Counts the heavy calculations; every one of them goes through one of these. */
const countWork = (page) => page.evaluate(() => {
  window.work = { presets: 0, impacts: 0, dials: 0, estimate: 0, renders: 0 };
  const count = (owner, name, key) => { const original = owner[name]; owner[name] = function (...args) { window.work[key]++; return original.apply(this, args); }; };
  count(window, 'computePresetPreviews', 'presets'); count(window, 'measureSettingImpacts', 'impacts');
  count(window, 'measureSecondsPerSetup', 'estimate'); count(viewer.renderer, 'render', 'renders');
  count(EffectDials.DIALS[0], 'appliesTo', 'dials');
});
const work = (page) => page.evaluate(() => ({ ...window.work, labSearch: Boolean(window.sculptureLab.state.search) }));
const reset = (page) => page.evaluate(() => { for (const key of Object.keys(window.work)) window.work[key] = 0; });

(async () => {
  const { browser, page, pageErrors } = await openPage((newPage) => newPage.setViewportSize(SCREENS[screenName]));
  const visible = (id) => page.evaluate((cardId) => document.getElementById(cardId).checkVisibility(), id);
  const openCards = () => page.evaluate(() => [...document.querySelectorAll('.page-step[open]')].filter((card) => card.checkVisibility()).map((card) => card.id));
  const titleOnScreen = (id) => page.evaluate((cardId) => {
    const title = document.querySelector(`#${cardId}>summary`).getBoundingClientRect();
    const hit = document.elementFromPoint(title.left + 20, title.top + title.height / 2);
    return Boolean(hit && hit.closest(`#${cardId}`));
  }, id);
  await countWork(page);
  await waitForLayout(page);

  // A new picture in Photo mode: nothing behind a closed fold is calculated.
  await reset(page);
  await page.evaluate(() => loadTestPicture('moon'));
  await page.waitForTimeout(QUIET_MS); await waitForLayout(page); await page.waitForTimeout(QUIET_MS);
  const idle = await work(page);
  assert.deepStrictEqual([idle.presets, idle.impacts, idle.dials, idle.renders, idle.labSearch], [0, 0, 0, 0, false], `closed parts worked: ${JSON.stringify(idle)}`);
  assert.ok(idle.estimate > 0, 'the open Photo card still times one setup');
  assert.ok(await visible('status'), 'the status line shows without Advanced');

  // Step cards: one open at a time, its title stays on screen, and its work starts when it opens.
  for (const id of STEP_CARDS) {
    await page.click(`#${id}>summary`);
    await page.waitForTimeout(400);
    assert.deepStrictEqual(await openCards(), [id]);
    assert.ok(await titleOnScreen(id), `${id}: title is hidden after opening`);
  }
  await page.waitForTimeout(QUIET_MS);
  const opened = await work(page);
  assert.ok(opened.dials > 0, 'dial previews start when their card opens');
  assert.ok(opened.renders > 0, 'the 3D model draws when its card is open');
  await page.click('.advanced-toggle');
  await page.waitForTimeout(QUIET_MS);
  assert.ok((await work(page)).presets > 0, 'suggested versions start when Advanced opens');
  await page.click('.advanced-toggle');

  // Modes: only the chosen card, no sideways scrolling.
  for (const [mode, cardId] of Object.entries(MODE_CARDS)) {
    await page.click(`[data-mode-id="${mode}"]`);
    for (const otherId of Object.values(MODE_CARDS)) assert.strictEqual(await visible(otherId), otherId === cardId, `${mode}: ${otherId}`);
    assert.deepStrictEqual(await openCards(), mode === 'sculpture' ? [] : [cardId]);
    assert.strictEqual(await visible('previewDock'), mode !== 'sculpture');
    const [height, overflow] = await page.evaluate(() => [document.documentElement.scrollHeight, document.documentElement.scrollWidth - innerWidth]);
    assert.ok(overflow <= 0, `${mode}: ${overflow} px too wide`);
    console.log(`${screenName} ${mode}: ${height} px tall`);
  }
  await page.waitForFunction(() => window.sculptureLab.state.search, null, { timeout: 10000 });

  // A hidden look left on is announced in Photo mode and can be removed there.
  await page.click('[data-mode-id="hidden-shape"]');
  await page.click('[data-hidden-pair="heart-hill"]');
  await page.click('[data-mode-id="photo"]');
  await page.click('#lookStillOnRemove');
  assert.strictEqual(await visible('lookStillOn'), false);
  assert.strictEqual(await page.evaluate(() => state.lookTarget), null);

  assert.deepStrictEqual(pageErrors, []);
  console.log(`PASS page modes, ${screenName}`);
  await browser.close();
})().catch((error) => { console.error('FAIL', screenName, error.message); process.exit(1); });
