'use strict';
const { openPage, waitForLayout } = require('./test-helpers');
const PICTURES = (process.argv[2] || 'bird,moon,heart').split(',');
const STEPS = Number(process.env.STEPS || 400), GRID = Number(process.env.GRID || 6);
(async () => {
  const { browser, page, pageErrors } = await openPage();
  for (const id of PICTURES) {
    await page.evaluate((pictureId) => loadTestPicture(pictureId), id);
    await waitForLayout(page);
    const result = await page.evaluate(({ STEPS, GRID }) => {
      const { state } = window.shadeTool, target = state.target, engine = findEngine(state.settings.engineId);
      const settings = { ...backgroundSettings(state.settings), learningSteps: STEPS };
      const score = (xPx, yPx) => { const design = engine.plan(settings, target, { xPx, yPx }); return compareShadowWithPicture(simulateShadow(design, target, true, 220), target).match; };
      const started = performance.now(), rows = [];
      for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
        const xPx = target.widthPx * (i + 0.5) / GRID, yPx = target.heightPx * (j + 0.5) / GRID;
        let match; try { match = score(xPx, yPx); } catch { match = null; }
        rows.push({ i, j, match });
      }
      const elapsed = performance.now() - started;
      const current = state.ledPosition, currentScore = score(current.xPx, current.yPx);
      return { rows, elapsed, currentScore, current };
    }, { STEPS, GRID });
    const valid = result.rows.filter((r) => r.match !== null).sort((a, b) => b.match - a.match);
    const grid = [];
    for (let j = 0; j < GRID; j++) grid.push(result.rows.filter((r) => r.j === j).map((r) => r.match === null ? '  -- ' : (r.match * 100).toFixed(0).padStart(4) + ' ').join(''));
    console.log(`${id}: ${GRID * GRID} spots in ${(result.elapsed / 1000).toFixed(1)} s; current lamp ${(result.currentScore * 100).toFixed(0)} %; best ${(valid[0].match * 100).toFixed(0)} % at cell ${valid[0].i},${valid[0].j}; worst ${(valid[valid.length - 1].match * 100).toFixed(0)} %\n${grid.join('\n')}`);
  }
  console.log('page errors:', pageErrors.length ? pageErrors : 'none');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
