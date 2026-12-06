# Shadow art maker: notes for Claude

## What this is
A browser-only tool that turns a black-and-white picture into printable shadow-casting geometry around a small lamp. The owner, Petr, builds DIY embedded and 3D-printing projects. This repository is its own project.

## Hard rules
- **Browser only, no build step.** Plain classic `<script>` files loaded in order from `index.html`: `shared.js`, then the engines, then `app.js`. No ES modules, so it works from `file://` and as a published Claude artifact. Libraries come only from public CDNs (cdnjs, jsdelivr): three.js r128 and JSZip 3.10.1. Free, reusable libraries only.
- **Engines are a strategy pattern.** New geometry ideas go in a new file under `js/engines/`, registered in `SHADE_ENGINES` in `js/app.js`. The engine interface is documented in `js/shared.js` and `README.md`. `app.js` stays engine-agnostic.
- **Coding style:** clear, descriptive names (no cryptic abbreviations or single letters), named constants instead of magic numbers, small focused functions, and doc comments on anything non-obvious.
- Discuss the plan and architecture before big changes.

## Conventions
- Units are millimetres. Geometry coordinates put the lamp axis at the origin, with z = height above the surface the shadow falls on (the wall, or the ground). The image's pixel y points down; the surface's y points up.
- Engine-specific settings get `engines: [ENGINE_ID]` in `SETTINGS_SCHEMA`.
- Downloads go through the artifact `downloads` capability, which allows only certain extensions, not `.stl`. That's why the STL ships inside a `.zip`.
- When publishing as a Claude artifact, publish all files (index.html plus js/**) and declare the `downloads` capability.

## Checking work
- `node tests/smoke-test.js` (needs Playwright) loads the page headlessly, runs both engines and checks the meshes. Set `SHADOW_ART_LOCAL_LIBS=/path/to/node_modules` to serve three and jszip locally when offline.
- Check meshes with `trimesh` (Python): every body should be watertight. Separate overlapping bodies, such as blocks on a plate, are fine, because slicers merge them.
