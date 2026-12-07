/* Learning picture sources (strategy pattern): where the pictures that the self-learning scores come from.
 *
 * Interface:
 *   { id, label, description, canPreview,
 *     prepare(settings, context) -> [{ name, target: { widthPx, heightPx, darkMask }, ledPosition: { xPx, yPx } }] }
 *   canPreview: true when the result is ONE picture the user can look at, so result cards can show its shadow.
 *   context: { testPictureIds: Set of built-in test picture ids ticked in the learning panel }
 * Register new sources (e.g. "pictures I saved earlier") in LEARNING_PICTURE_SOURCES at the bottom.
 * Loaded before learning.js; uses `state`, `rasterizeTestPicture` and `buildDarkMask` from app.js / picture-cleanup.js.
 */
'use strict';

const DEFAULT_PICTURE_NAME = 'your picture';

/** Best-effort name of the picture on screen: the guided flow's file name, a test picture's name, or a default. */
function describeCurrentPicture() {
  if (typeof guidedFlow !== 'undefined' && guidedFlow.pictureName) return guidedFlow.pictureName;
  const select = document.getElementById('testPictureSelect');
  const selectedOption = select && select.value ? select.options[select.selectedIndex] : null;
  return selectedOption ? selectedOption.textContent : DEFAULT_PICTURE_NAME;
}

/** The picture the user is working on: cleaned mask and lamp position exactly as on screen. */
const currentPictureSource = {
  id: 'current-picture',
  label: 'This picture',
  description: 'Learns on the picture you have loaded, with your cleanup and your lamp position. Fastest, and best for this picture.',
  canPreview: true,
  prepare() {
    if (!state.target || !state.ledPosition) return [];
    return [{ name: describeCurrentPicture(), target: state.target, ledPosition: { ...state.ledPosition } }];
  },
};

/** Several built-in test pictures at once: slower, but finds settings that work for any picture. */
const testPicturesSource = {
  id: 'test-pictures',
  label: 'Test pictures (tick them below)',
  description: 'Learns on the built-in test pictures you tick. Slower: every setup is tried on every picture. Finds settings that suit pictures in general.',
  canPreview: false,
  prepare(settings, context) {
    return TEST_PICTURES.filter((picture) => context.testPictureIds.has(picture.id)).map((picture) => {
      const raster = rasterizeTestPicture(picture);
      return {
        name: picture.name,
        target: { widthPx: raster.widthPx, heightPx: raster.heightPx, darkMask: buildDarkMask(raster, settings).darkMask },
        ledPosition: { xPx: raster.widthPx * picture.ledAt[0], yPx: raster.heightPx * picture.ledAt[1] },
      };
    });
  },
};

const LEARNING_PICTURE_SOURCES = [currentPictureSource, testPicturesSource];
const findLearningSource = (sourceId) => LEARNING_PICTURE_SOURCES.find((source) => source.id === sourceId) || LEARNING_PICTURE_SOURCES[0];
