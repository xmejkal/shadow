/* One mode at a time: the tabs at the top choose what you want to make, and only that mode's card is on the page
 * (css/page-modes.css hides the rest by <body data-mode>). The photo, hidden-shape and name modes feed the same object, so its
 * preview and its cards stay; the Sculpture lab replaces them. Hidden cards start no heavy work: see whenShown in js/hook-tools.js.
 *
 * A new mode = one entry here, a card, and its line in css/page-modes.css.
 *   PageModes.show(modeId)     switches the mode and opens its card
 *   PageModes.openStep(cardId) opens one step card (the browser folds the others) and brings it into view; without an id, the mode's own card
 */
(function () {
  'use strict';

  const PAGE_MODES = [
    { id: 'photo', label: 'Photo', hint: 'A photo or drawing becomes a shadow', cardId: 'guided-flow' },
    { id: 'hidden-shape', label: 'Hidden shape', hint: 'One picture with the lamp off, another with it on', cardId: 'hiddenShapes' },
    { id: 'name-in-face', label: 'Name in a face', hint: 'Blocks spell a name, the shadow is a face', cardId: 'nameFaceBuilder' },
    { id: 'sculpture', label: 'Sculpture lab', hint: 'Two lamps, two shadows, one object', cardId: 'sculptureLab' },
  ];
  const tabs = document.getElementById('modeTabs');

  function show(modeId) {
    const mode = PAGE_MODES.find((entry) => entry.id === modeId);
    document.body.dataset.mode = mode.id;
    for (const button of tabs.children) button.setAttribute('aria-pressed', String(button.dataset.modeId === mode.id));
    const card = document.getElementById(mode.cardId);
    if (card) card.open = true;
    runWaitingWork();
  }

  /** Opening a card folds a taller one above it, which can push the title you just pressed off the screen. */
  function keepInView(card) {
    requestAnimationFrame(() => {
      const top = card.getBoundingClientRect().top;
      const hiddenAbove = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      if (top < hiddenAbove || top > window.innerHeight / 2) card.scrollIntoView({ block: 'start' });
    });
  }
  function openStep(cardId = PAGE_MODES.find((mode) => mode.id === document.body.dataset.mode).cardId) {
    const card = document.getElementById(cardId);
    card.open = true;
    keepInView(card);
  }

  tabs.innerHTML = PAGE_MODES.map((mode) => `<button type="button" data-mode-id="${mode.id}"><b>${mode.label}</b><span>${mode.hint}</span></button>`).join('');
  tabs.addEventListener('click', (event) => { const button = event.target.closest('[data-mode-id]'); if (button) show(button.dataset.modeId); });
  document.addEventListener('click', (event) => {
    const summary = event.target.closest('.page-step>summary');
    if (summary && !summary.parentElement.open) keepInView(summary.parentElement);
  });

  document.getElementById('makeabilityCard').append(document.querySelector('.below'));   // 3D model and block layout belong to "the thing you will make"

  // "Remove the hidden look" lives in the Hidden shape mode, so the Photo card says when one is still on.
  wrapGlobal('setLookTarget', ([lookTarget]) => { document.getElementById('lookStillOn').hidden = !lookTarget; });
  document.getElementById('lookStillOnRemove').addEventListener('click', clearHiddenLook);

  deferWhileHidden('schedulePresetPreviews', '#presetGallery');
  deferWhileHidden('scheduleImpactMeasurement', '#sliders');
  deferWhileHidden('scheduleEffortEstimate', '#guided-effort');

  show(document.body.dataset.mode);
  window.PageModes = { show, openStep };
})();
