/* Dragging the lamp on the preview with a mouse and a finger, and hold-to-compare. Usage: node tests/lamp-drag-test.js [mouse|touch] */
'use strict';
const assert = require('assert');
const { chromium, devices } = require('playwright');
const { openPage, waitForLayout, routeLibrariesLocally } = require('./test-helpers');
const path = require('path');
const isTouch = process.argv[2] === 'touch';

async function openTouchPage() {
  const browser = await chromium.launch({ executablePath: process.env.SHADOW_ART_CHROME || undefined, args: ['--no-sandbox'] });
  const context = await browser.newContext(devices['iPhone 14']), page = await context.newPage(), pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await routeLibrariesLocally(page);
  await page.goto('file://' + path.resolve(__dirname, '..', 'index.html'));
  await page.waitForFunction(() => window.shadeTool);
  const session = await context.newCDPSession(page);
  const send = (type, points) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y]) => ({ x, y })) });
  return { browser, page, pageErrors, pointer: { down: (x, y) => send('touchStart', [[x, y]]), move: (x, y) => send('touchMove', [[x, y]]), up: () => send('touchEnd', []) } };
}
async function openMousePage() {
  const opened = await openPage(), { mouse } = opened.page;
  return { ...opened, pointer: { down: async (x, y) => { await mouse.move(x, y); await mouse.down(); }, move: (x, y) => mouse.move(x, y, { steps: 3 }), up: () => mouse.up() } };
}

(async () => {
  const { browser, page, pageErrors, pointer } = await (isTouch ? openTouchPage() : openMousePage());
  const lamp = () => page.evaluate(() => {
    const canvas = elements.wallCanvas, rect = canvas.getBoundingClientRect(), { xPx, yPx } = state.ledPosition;
    return { x: rect.left + xPx / canvas.width * rect.width, y: rect.top + yPx / canvas.height * rect.height, scale: previewZoom.scale };
  });
  const near = (first, second, limit = 3) => Math.hypot(first.x - second.x, first.y - second.y) <= limit;
  await waitForLayout(page);
  // Stop the automatic lamp search, which would redraw during the test, and bring the lamp to the middle of the screen.
  const centreLamp = () => page.evaluate(() => { lampSpot.searchToken++; elements.wallCanvas.scrollIntoView({ block: 'center', behavior: 'instant' }); });
  await centreLamp();
  await page.waitForTimeout(400);

  // Drag: the marker follows at once, the shadow previews when the pointer rests, the full result comes after letting go.
  const start = await lamp(), end = { x: start.x + 60, y: start.y - 50 }, scrollBefore = await page.evaluate(() => scrollY);
  await pointer.down(start.x, start.y);
  await pointer.move(start.x + 30, start.y - 25); await pointer.move(end.x, end.y);
  assert.ok(near(await lamp(), end), 'the lamp follows the pointer');
  await page.waitForFunction(() => /Previewing/.test(document.getElementById('status').textContent), null, { timeout: 10000 });
  await pointer.up();
  await page.waitForTimeout(300); await waitForLayout(page);
  assert.ok(near(await lamp(), end), 'the lamp stays where it was dropped');
  assert.ok(await page.evaluate(() => state.design.ledPosition.xPx === state.ledPosition.xPx), 'the design uses the new spot');
  assert.strictEqual(await page.evaluate(() => scrollY), scrollBefore, 'dragging the lamp does not scroll the page');

  // Moving over the picture away from the lamp leaves it alone.
  await pointer.down(end.x - 100, end.y + 5); await pointer.move(end.x - 80, end.y + 40); await pointer.move(end.x - 60, end.y + 70);
  assert.ok(await page.evaluate((before) => state.ledPosition.xPx === before, await page.evaluate(() => state.design.ledPosition.xPx)), 'only the lamp itself can be dragged');
  await pointer.up();
  await page.waitForTimeout(500); await waitForLayout(page);

  // Zoomed in, the lamp still follows and the picture does not pan with it.
  await centreLamp();
  await page.evaluate(() => { const spot = elements.wallCanvas.getBoundingClientRect(); zoomAt(2, spot.left + state.ledPosition.xPx / elements.wallCanvas.width * spot.width, spot.top + state.ledPosition.yPx / elements.wallCanvas.height * spot.height); });
  await page.waitForTimeout(900);
  const zoomed = await lamp(), offset = await page.evaluate(() => previewZoom.offsetX);
  await pointer.down(zoomed.x, zoomed.y); await pointer.move(zoomed.x + 10, zoomed.y + 10); await pointer.move(zoomed.x + 30, zoomed.y + 20);
  assert.ok(near(await lamp(), { x: zoomed.x + 30, y: zoomed.y + 20 }), 'drag while zoomed');
  assert.strictEqual(await page.evaluate(() => previewZoom.offsetX), offset);
  await pointer.up();

  // Hold to compare.
  await page.waitForTimeout(300); await waitForLayout(page);
  const view = () => page.evaluate(() => state.view);
  await page.evaluate(() => document.querySelector('#compareButton').scrollIntoView({ block: 'center' }));
  await waitForLayout(page);
  const button = await page.locator('#compareButton').boundingBox();
  assert.strictEqual(await view(), 'shadow');
  await pointer.down(button.x + 10, button.y + 10); await page.waitForTimeout(100);
  assert.strictEqual(await view(), 'target', 'holding shows the wanted shadow');
  await pointer.up(); await page.waitForTimeout(100);
  assert.strictEqual(await view(), 'shadow', 'letting go brings the simulated shadow back');
  if (!isTouch) {
    await page.focus('#compareButton');
    await page.keyboard.down('Space'); assert.strictEqual(await view(), 'target');
    await page.keyboard.up('Space'); assert.strictEqual(await view(), 'shadow');
  }
  assert.deepStrictEqual(pageErrors, []);
  console.log(`PASS lamp drag and compare, ${isTouch ? 'touch' : 'mouse'}`);
  await browser.close();
})().catch((error) => { console.error('FAIL', isTouch ? 'touch' : 'mouse', error.message); process.exit(1); });
