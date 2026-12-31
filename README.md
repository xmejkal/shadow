# Shadow art maker

Turn a black-and-white picture into printable shapes that cast that picture as a shadow around a small lamp.

Load a picture (PNG, JPG or SVG), click where the light sits, and the tool works out the geometry. It shows:

- a simulated shadow,
- a view of where the shadow differs from your picture,
- a 3D preview.

Live sliders under the preview change the light height, number of blocks and other key values. While you drag, a fast preview updates; when you let go, the full-quality result and the 3D model rebuild. A setting gets a slider when its entry in `SETTINGS_SCHEMA` has `slider: [min, max]`.

You download the STL, plus any engine-specific files, as a zip.

Also included:

- **Missing vs. extra shadow slider.** Choose between never leaving a gap and never spilling shadow; the results show both percentages.
- **Photo cleanup** for phone photos of drawings: evens out lighting, smooths noise, picks the threshold automatically, thickens or thins lines, fills outlines, removes specks. One click with "Auto-clean photo".
- **Test picture library:** 19 built-in pictures, drawn in code: shapes, silhouettes, hand-drawn style, and tricky cases such as a noisy fake phone photo.
- **Try on every test picture.** Runs the current settings on all of them and scores each.
- **Suggested versions.** Ten ready-made setups previewed with your picture; the best match is marked.
- **Saved setups.** Name and save combinations of settings in the browser; export or import them as JSON.
- **Self-learning.** Searches for the settings that work best across chosen test pictures, with settings you can lock. The search method is a swappable strategy (`js/learning-strategies.js`): genetic algorithm, (1+λ) evolution strategy, random search as a baseline. It shows a live score chart and a top-5 table with Use and Save buttons.
- **Pinned preview** that stays at the top while the settings scroll underneath, with **zoom and pan** (buttons, Ctrl + scroll, pinch, drag) and a toolbar: undo/redo (Ctrl+Z), zoom, fit, load picture, quick save, download STL.
- **Picture editor:** crop, rotate (90° steps and fine straightening), mirror and zoom. It opens automatically for loaded photos and always works from the full-resolution original.
- **Placement strategies for the blocks** (swappable). *Scattered (learned)*, the default: random spots and random pegs, kept greedily when they add wanted shadow, then improved by simulated annealing (move, turn, resize, taller or shorter, add, remove). No rings or slices. *Rings around the lamp*: the slice-based strategies below. Across the 19 test pictures: rings 85.0 %; scattered 79.1 % before learning, 82.1 % after 3,000 steps and 83.7 % after 10,000, with about 85 instead of 220 pegs.
- **Detail strategies for the blocks** (swappable): *Same slices everywhere*, or *Finer further out*, where rings get more slices further out so every piece stays about one peg width wide. Pegs can be as small as 0.8 mm.
- **Free-form obstacle shape** for 3D printing: wedge pieces that fill their slice exactly, with front edges following the picture and sloped tops ending each shadow edge where the picture does. Across the 19 test pictures: boxes 85.4 %, free-form with finer rings (2.5 mm pegs) 90.7 %; on the fine-detail pictures 65 % vs 79 %.
- **Lamp off view.** The printed piece in soft daylight (three.js with shadows), tilted or straight from above, with an adjustable sun direction: how it looks on a shelf during the day.
- **Simple / All settings.** Simple shows only the essentials; All shows every setting in folding groups. The sliders under the preview are sorted by measured impact: each setting is nudged ±20 % and the change in shadow is shown as an orange bar.
- **Layout styles for the blocks** (swappable strategy): *Regular rings*, the most exact; or *Organic*, which uses uneven slices, mixed block sizes and heights, long shadows split over several blocks, and random turns only where the fit allows. It has randomness and pattern-number sliders. Across the 19 test pictures: regular 85 %, organic at 0.6 randomness 84 %.
- **Blocks options:** rectangular blocks or round posts, block thickness, and a turn limit. With a turn limit, each block may turn away from the lamp if its shadow then fits its own slice of the picture clearly better.

Everything runs in the browser. There is no build step and no server code.

## Run it

- Open `index.html` in a browser, **or**
- serve the folder, e.g. `python3 -m http.server` and open <http://localhost:8000>.

Three.js (r128) and JSZip load from public CDNs.

## Engines (strategy pattern)

The geometry comes from a swappable **engine**. Each engine lives in its own file in `js/engines/` and is registered in `SHADE_ENGINES` at the top of `js/app.js`.

| Engine | File | Idea |
| --- | --- | --- |
| Cylinder stencil | `js/engines/cylinder-stencil.js` | A tube stands on the wall around the LED. Its cut-outs are traced straight from the LED, and the cut-out walls follow the light rays. Finds floating islands, adds support ribs and an LED bridge. |
| Standing blocks | `js/engines/standing-blocks.js` | Rectangular blocks stand on the ground around a lamp hanging above, each turned to face it. A block's shadow starts at its foot, and its height sets how far it reaches: `height = ledHeight * (1 - backRadius / shadowEnd)`. Also exports a CSV cut list and a 1:1 SVG placement template. |

### Engine interface

An engine is a plain object:

```js
{
  id, label, description,
  plan(settings, target, ledPosition)   // -> design (throw Error with a friendly message on bad input)
  shadowCoverageAt(design, groundX, groundY, ledOffsetX, ledOffsetY) // -> 0..1 for one LED sample point
  buildTriangles(design)                 // -> Float32Array, 9 floats per triangle, mm, z = height above the surface
  drawMap(design, canvas)                // engine-specific flat view (stencil / top view)
  drawWallOverlay(design, context, markerScale, view)
  summarize(design)                      // -> [{ label, value, isWarning }]
  extraFiles(design)                     // -> [{ name, content }] added to the download zip
  mapInfo: { title, caption, legendHtml }, viewNote, targetLegendHtml, limitsHtml, meshColor
}
```

The `design` an engine returns must include `engine`, `settings`, `ledPosition`, `pixelsPerMm`, `viewRadiusMm` and `totalHeightMm`. It can also include `groundPlaneZ`.

The shadow simulation in `app.js` doesn't depend on the engine. It shoots rays from several points spread over the LED's emitter to every surface pixel and asks the engine whether each ray is blocked, so a soft LED gives a soft shadow.

Settings live in `SETTINGS_SCHEMA` in `js/shared.js`. A field with `engines: [...]` only shows for those engines.

### Learning strategy interface

```js
{ id, label, description,
  create({ dimensionCount, populationSize, seeds, random }) -> {
    ask(),                 // -> genomes to try next (arrays of numbers in [0, 1))
    tell(genomes, scores)  // scores for those genomes, higher is better
  } }
```

`learning.js` maps each genome to settings: numeric sliders map to their slider range and step, dropdowns map to an option. Each setup is scored as its average match over the chosen pictures, minus 0.02 per warning (optional). Plug in CMA-ES, Bayesian optimisation and so on by adding to `LEARNING_STRATEGIES`.

### Ideas for next engines

- Dome shade (sphere around the LED instead of a tube)
- Free-form blocks: an optimiser (or AI) that picks positions, turns and heights freely
- Script exporters: emit an OpenSCAD or build123d script instead of building the mesh in the browser
- Kinetic: servo-driven sliders (ESP32), with the engine giving slider positions per frame

## Files

```
index.html                    markup and styles
js/shared.js                  shared constants, settings schema, TriangleBuffer and geometry helpers
js/picture-cleanup.js         photo / drawing -> black-and-white "wanted shadow" mask
js/test-pictures.js           built-in test pictures, drawn in code
js/presets.js                 the ten suggested versions
js/preview-tools.js           zoom/pan on the pinned preview, dragging the lamp, hold to compare, toolbar, undo/redo history
js/picture-editor.js          crop / rotate / mirror dialog working from the full-resolution original
js/learning-strategies.js     learning strategies (ask/tell interface on genomes in [0, 1))
js/learning.js                self-learning runner and UI
js/sliced-run.js              runs long calculations in short slices so the page stays usable
js/lamp-spot-*.js             suggests the best lamp spot for the picture
js/parameter-search.js        search strategies shared by the lamp spot search and the sculpture lab
js/sculpture-lab-*.js         sculpture for two or three lamps: each lamp casts its own picture on its own wall
js/hidden-*.js, js/lamp-off-looks.js   hidden shape: a second picture seen with the lamp off
js/photo-score*.js            match score from a photo of the real shadow (corners, camera angle, ridge height, lamp brightness)
js/page-modes.js              tabs: one mode (Photo, Hidden shape, Name in a face, Sculpture lab) at a time
js/first-run-guide.js         four-step guide for a first visit, brought back with "Show me how it works"
js/engines/*.js               one file per engine; scattered-placement.js is the blocks engine's learned placement
js/app.js                     UI, simulation, 3D view (three.js), STL and zip export
tests/smoke-test.js           headless check: loads the page, runs every engine, checks the output
tests/*-test.js               one headless check per feature
```

## Test

```
npm install --no-save playwright
node tests/smoke-test.js
```

The test opens the page with Chromium, runs every engine on the built-in samples, and fails on any page error or empty mesh.
