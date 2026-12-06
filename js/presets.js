/* Suggested versions: hand-picked setting combinations shown as a gallery.
 * Each preset only sets the keys it lists; the picture, threshold and LED position stay as they are. */
'use strict';

const SHADE_PRESETS = [
  {
    id: 'fine-mosaic', name: 'Fine mosaic', engineId: BLOCKS_ENGINE_ID,
    description: 'Many thin blocks; smooth edges, delicate print.',
    settings: { blockSectorCount: 240, blockDepthMm: 4, ledDistanceMm: 150, maxBlockHeightMm: 120, lampKeepOutRadiusMm: 20, ledEmitterSizeMm: 1 },
  },
  {
    id: 'chunky-wood', name: 'Chunky wooden blocks', engineId: BLOCKS_ENGINE_ID,
    description: 'Few big blocks you could cut from real wood.',
    settings: { blockSectorCount: 48, blockDepthMm: 15, ledDistanceMm: 200, maxBlockHeightMm: 150, lampKeepOutRadiusMm: 30, ledEmitterSizeMm: 1.5 },
  },
  {
    id: 'low-lamp', name: 'Low lamp, long shadows', engineId: BLOCKS_ENGINE_ID,
    description: 'Short blocks under a low light; shadows stretch far.',
    settings: { blockSectorCount: 120, blockDepthMm: 5, ledDistanceMm: 60, maxBlockHeightMm: 50, lampKeepOutRadiusMm: 15, ledEmitterSizeMm: 1 },
  },
  {
    id: 'high-lamp', name: 'High lamp, tall towers', engineId: BLOCKS_ENGINE_ID,
    description: 'Light high above, tall blocks; softer angles, easier on the LED.',
    settings: { blockSectorCount: 160, blockDepthMm: 6, ledDistanceMm: 350, maxBlockHeightMm: 280, lampKeepOutRadiusMm: 25, ledEmitterSizeMm: 2 },
  },
  {
    id: 'desk-size', name: 'Desk-size, fits a print bed', engineId: BLOCKS_ENGINE_ID,
    description: 'Small picture so the plate prints in one piece.',
    settings: { wallImageWidthMm: 200, blockSectorCount: 140, blockDepthMm: 4, ledDistanceMm: 90, maxBlockHeightMm: 70, lampKeepOutRadiusMm: 12, ledEmitterSizeMm: 0.8, includeGroundPlate: true },
  },
  {
    id: 'soft-dreamy', name: 'Soft and dreamy', engineId: BLOCKS_ENGINE_ID,
    description: 'A bigger, softer light blurs the edges on purpose.',
    settings: { blockSectorCount: 120, blockDepthMm: 6, ledDistanceMm: 140, maxBlockHeightMm: 110, lampKeepOutRadiusMm: 20, ledEmitterSizeMm: 6 },
  },
  {
    id: 'wide-centre', name: 'Room for a real bulb', engineId: BLOCKS_ENGINE_ID,
    description: 'Wide clear circle in the middle for a bigger lamp.',
    settings: { blockSectorCount: 140, blockDepthMm: 6, ledDistanceMm: 180, maxBlockHeightMm: 150, lampKeepOutRadiusMm: 50, ledEmitterSizeMm: 3 },
  },
  {
    id: 'exact-freeform', name: 'Exact free-form print', engineId: BLOCKS_ENGINE_ID,
    description: 'Sloped, wedge-shaped pieces that follow the picture closely. Best detail; 3D print only.',
    settings: { blockShape: 'freeform', detailStrategy: 'finer-outside', pegWidthMm: 2.5, blockLayoutStyle: 'regular', ledDistanceMm: 150, maxBlockHeightMm: 120, lampKeepOutRadiusMm: 20, ledEmitterSizeMm: 1 },
  },
  {
    id: 'terrain-hills', name: 'Terrain: rolling hills', engineId: TERRAIN_ENGINE_ID,
    description: 'One printed landscape. The picture appears as shadows on the hills, seen from above. No holes, so text works.',
    settings: { terrainFloorStyle: 'rolling-hills', terrainHillHeightMm: 8, terrainHillSizeMm: 60, terrainCellMm: 1, terrainMaxReliefMm: 60, ledDistanceMm: 150, lampKeepOutRadiusMm: 10, ledEmitterSizeMm: 1 },
  },
  {
    id: 'terrain-tall-ridges', name: 'Terrain: high lamp, tall ridges', engineId: TERRAIN_ENGINE_ID,
    description: 'Lamp high above, tall ridges: fewer ridges in a row, so fewer thin light lines in big dark areas.',
    settings: { terrainFloorStyle: 'rolling-hills', terrainHillHeightMm: 10, terrainHillSizeMm: 80, terrainCellMm: 1, terrainMaxReliefMm: 120, ledDistanceMm: 250, lampKeepOutRadiusMm: 10, ledEmitterSizeMm: 1.5 },
  },
  {
    id: 'terrain-flat-sharp', name: 'Terrain: flat floor, sharpest', engineId: TERRAIN_ENGINE_ID,
    description: 'Level floor and fine 0.8 mm surface cells for the crispest edges. Bigger file.',
    settings: { terrainFloorStyle: 'flat', terrainCellMm: 0.8, terrainMaxReliefMm: 80, ledDistanceMm: 200, lampKeepOutRadiusMm: 8, ledEmitterSizeMm: 0.8 },
  },
  {
    id: 'classic-wall-lamp', name: 'Classic wall lamp', engineId: CYLINDER_ENGINE_ID,
    description: 'Cut-out tube on the wall, like the Instagram lamps.',
    settings: { tubeRadiusMm: 35, ledDistanceMm: 120, cellSizeMm: 0.6, wallThicknessMm: 1.2, rimHeightMm: 2, ledEmitterSizeMm: 1.5, islandMode: 'skin' },
  },
  {
    id: 'slim-crisp', name: 'Slim tube, crisp edges', engineId: CYLINDER_ENGINE_ID,
    description: 'Thin tube and tiny LED for the sharpest shadow.',
    settings: { tubeRadiusMm: 20, ledDistanceMm: 150, cellSizeMm: 0.4, wallThicknessMm: 1, rimHeightMm: 1.5, ledEmitterSizeMm: 0.8, islandMode: 'skin' },
  },
  {
    id: 'big-shade', name: 'Big shade, big picture', engineId: CYLINDER_ENGINE_ID,
    description: 'Wider tube throwing a picture across a whole wall.',
    settings: { wallImageWidthMm: 900, tubeRadiusMm: 60, ledDistanceMm: 200, cellSizeMm: 0.6, wallThicknessMm: 1.6, rimHeightMm: 3, ledEmitterSizeMm: 1.5, islandMode: 'skin' },
  },
];
