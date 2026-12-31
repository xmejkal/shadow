# Shadow art maker: notes for Claude

## What this is
A browser-only tool that turns a black-and-white picture into printable shadow-casting geometry around a small lamp. The owner, Petr, builds DIY embedded and 3D-printing projects. This repository is its own project.

## Hard rules
- **Browser only, no build step.** Plain classic `<script>` files loaded in the order listed in `index.html` (the order matters, see below). No ES modules, so it works from `file://` and as a published Claude artifact. Libraries come only from public CDNs (cdnjs, jsdelivr): three.js r128 and JSZip 3.10.1. Free, reusable libraries only.
  - Order: `shared.js`, `sliced-run.js`, engines (`cylinder-stencil`, `standing-blocks`, `scattered-placement`, `terrain-board`; `lamp-off-looks.js` before the blocks engine), `picture-cleanup.js`, `test-pictures.js`, `mask-tools.js`, `presets.js`, hidden-shape data (`hidden-pairs`, `name-in-silhouette`, `custom-pairs`, `prompt-pictures`), `picture-prep`, `picture-prep-dialog`, then `app.js`, then the layers that use app.js functions behind `typeof` checks: `preview-tools`, `picture-editor`, `hidden-shape-ui`, `learning-strategies`, `learning-sources`, `learning`, `guided-flow`, then `hook-tools` and the UX layer `ux-layout`, `build-setup`, `effect-dials`, `makeability`, and finally `parameter-search`, `lamp-spot-search`, `lamp-spot-ui`, `sculpture-lab-core`, `sculpture-lab-ui`, `photo-score`, `photo-score-ui`, `page-modes`, `first-run-guide`.
  - Top-level `const` names clash across classic scripts and blank a feature: wrap a new module in an IIFE with one global namespace.
  - The add-on files wrap globals with `wrapGlobal` (`js/hook-tools.js`): `renderStats` and `renderSliders` (ux-layout.js), `drawWall` and `rebuildTargetMask` (lamp-spot-ui.js). The UX layer also wraps `standingBlocksEngine.plan` and `planSteps` (build-setup.js) and `standingBlocksEngine.extraFiles` (makeability.js). Keep the wrap order. The dials, wood stock and makeability card only understand the standing-blocks engine; they must stay inactive for other engines (terrain board, cylinder stencil).
  - Features: hidden-shape mode (lamp-off look vs shadow), terrain board engine, guided photo flow, UX layer (build setup, five effect dials, makeability card), best lamp spot search, sculpture lab (two or three lamps, one object, smooth one-piece mesh), scoring a photo of the real shadow.
- **One mode at a time** (`js/page-modes.js`, `css/page-modes.css`): `<body data-mode>` shows one mode's card (Photo, Hidden shape, Name in a face, Sculpture lab). The step cards are `<details class="page-step" name="page-step">`, so the browser keeps one open. A new mode is one entry in `PAGE_MODES`, a card, and its CSS line.
- **Hidden parts do no heavy work.** Wrap work whose result sits in a fold or a mode in `whenShown(selector, work)`, or `deferWhileHidden(globalName, selector)` (both in `js/hook-tools.js`); it then waits until that part is shown.
- **Long calculations are sliced** so the page never freezes: write them as a generator that yields `{ progress, label }` and run it with `SlicedRun.runInSlices` (`js/sliced-run.js`). An engine offers this as `planSteps`; `plan` runs the same generator to the end.
- **Searches share one toolkit** (`js/parameter-search.js`, genes plus swappable search strategies); the lamp spot search and the sculpture lab use it.
- **Learning strategies are a strategy pattern too** (`js/learning-strategies.js`, ask/tell on genomes in [0, 1)).
- **Engines are a strategy pattern.** New geometry ideas go in a new file under `js/engines/`, registered in `SHADE_ENGINES` in `js/app.js`. The engine interface is documented in `js/shared.js` and `README.md`. `app.js` stays engine-agnostic.
- **Coding style:** clear, descriptive names (no cryptic abbreviations or single letters), named constants instead of magic numbers, small focused functions, and doc comments on anything non-obvious.
- Discuss the plan and architecture before big changes.

## Conventions
- Units are millimetres. Geometry coordinates put the lamp axis at the origin, with z = height above the surface the shadow falls on (the wall, or the ground). The image's pixel y points down; the surface's y points up.
- Engine-specific settings get `engines: [ENGINE_ID]` in `SETTINGS_SCHEMA`. `slider: [min, max]` adds a live slider; `panel: true` puts a checkbox or select in the slider panel; `affectsPicture: true` re-runs the picture cleanup.
- `essential: true` puts a setting in Simple mode. `impactNotMeasured: true` keeps it out of the impact measurement (use it when the quick point-light preview can't see its effect).
- Blocks placement: `settings.placementStrategy` is 'rings' (detail and layout strategies) or 'scattered' (`js/engines/scattered-placement.js`: greedy random placement plus simulated annealing on a coarse scoring grid).
- Block detail strategies live in `BLOCK_DETAIL_STRATEGIES` (makeRings), in `js/engines/standing-blocks.js`. Any obstacle with a `triangles` list (Float32Array, 9 floats per triangle) gets exact shadows through `doesRayHitObstacle`, so new shapes need no new ray test.
- Block layout styles live in `BLOCK_LAYOUT_STYLES` in `js/engines/standing-blocks.js` (strategy: makeSlices / splitRun / blockDepth / angleJitter / randomTurnLimitDeg).
- New test pictures go in `js/test-pictures.js` (drawn in code on 1200 x 800; no image files). New suggested versions go in `js/presets.js`.
- Judge changes by the "Run on all test pictures" scores (match / missing / extra), not by a single picture.
- Downloads go through the artifact `downloads` capability, which allows only certain extensions, not `.stl`. That's why the STL ships inside a `.zip`.
- When publishing as a Claude artifact, publish all files (index.html plus js/**) and declare the `downloads` capability.

## Checking work
- Before publishing the artifact or merging, run `tests/pre-publish.sh` (node --check on every script, then the smoke test). A stray trailing `//` comment once blanked the live page. Re-read the live artifact version first and merge onto it (three-way, not a copy): publishing older files once silently undid two merged changes.
- `node tests/smoke-test.js` (needs Playwright) loads the page headlessly, runs both engines and checks the meshes. Set `SHADOW_ART_LOCAL_LIBS=/path/to/node_modules` to serve three and jszip locally when offline.
- Feature tests, each a separate headless run built on `tests/test-helpers.js`: `parameter-search-test` and `sculpture-lab-core-test` (no browser), `hidden-shape-test`, `custom-pairs-test`, `prompt-answers-test` (reads saved Claude drawings and bad answers), `look-readability-test` (are hidden letters readable with the lamp off), `look-upload-test` (thin and bold uploads after each other), `lamp-spot-test`, `sculpture-lab-test`, `page-modes-test` and `first-run-guide-test` (argument: phone, ipad or desktop), `lamp-drag-test` (argument: mouse or touch), `photo-score-test` (synthetic photos; argument: phone), `freeze-test`. A test that uses a mode's controls clicks its tab first (`[data-mode-id="hidden-shape"]`). Run the ones your change touches.
- Check meshes with `trimesh` (Python): every body should be watertight. Separate overlapping bodies, such as blocks on a plate, are fine, because slicers merge them.
