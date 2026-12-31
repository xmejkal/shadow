/* First-run guide: a small card next to the preview that walks through the four steps from a picture to the files.
 * It moves on with "Next", and by itself when a new picture is ready or the build card's "Done" is pressed.
 * Closing or finishing it is remembered in this browser; "Show me how it works" at the top brings it back. */
(function () {
  'use strict';

  const STORAGE_KEY = 'shadow-art:guide-closed';
  const GUIDE_STEPS = [
    { label: 'Picture', text: 'Pick a picture: take a photo, choose a file or try an example. The dark parts become the shadow.', openLabel: 'Pick a picture', open: () => PageModes.openStep() },
    { label: 'Shadow', text: 'The big picture is the shadow you would get, and "Match" says how close it is. Drag the yellow dot to move the lamp, and hold the ◐ button to see what you wanted.', open: () => card.scrollIntoView({ block: 'start' }) },
    { label: 'Build', text: 'Choose 3D print or wood, and the largest size you can make. The shapes change to fit.', openLabel: 'Choose how to build', open: () => PageModes.openStep('buildSetupCard') },
    { label: 'Download', text: 'Happy with it? Download the zip: it holds the model and the building steps.', openLabel: 'Go to the download', open: () => PageModes.openStep('makeabilityCard') },
  ];
  const PICTURE = 0, BUILD = 2, DOWNLOAD = 3;   // positions in GUIDE_STEPS

  const card = document.getElementById('firstRunGuide'), showButton = document.getElementById('guideShowButton');
  let currentStep = PICTURE;

  const readClosed = () => { try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; } };
  function setClosed(isClosed) {
    card.hidden = isClosed; showButton.hidden = !isClosed;
    try { localStorage.setItem(STORAGE_KEY, isClosed ? '1' : '0'); } catch { /* storage blocked: lasts for this visit */ }
  }

  function render() {
    const { text, openLabel } = GUIDE_STEPS[currentStep], isLast = currentStep === DOWNLOAD;
    card.innerHTML = `
      <ol class="guide-steps">${GUIDE_STEPS.map((step, index) => `<li${index === currentStep ? ' aria-current="step"' : ''}><button type="button" data-guide-step="${index}"><span class="ux-step" aria-hidden="true">${index < currentStep ? '✓' : index + 1}</span>${step.label}</button></li>`).join('')}</ol>
      <p class="guide-text" role="status">${text}</p>
      <div class="btns">${openLabel ? `<button type="button" class="btn primary small" data-guide-step="${currentStep}">${openLabel}</button>` : ''}${isLast ? '' : `<button type="button" class="btn small${openLabel ? '' : ' primary'}" data-guide-step="${currentStep + 1}">Next: ${GUIDE_STEPS[currentStep + 1].label.toLowerCase()}</button>`}<button type="button" class="btn small" data-guide-close>${isLast ? 'Done' : 'Close'}</button></div>`;
  }
  function moveTo(stepIndex) { currentStep = stepIndex; render(); }
  const isWaitingFor = (stepIndex) => !card.hidden && currentStep === stepIndex;

  card.addEventListener('click', (event) => {
    if (event.target.closest('[data-guide-close]')) { setClosed(true); return; }
    const button = event.target.closest('[data-guide-step]');
    if (!button) return;
    moveTo(Number(button.dataset.guideStep));
    GUIDE_STEPS[currentStep].open();
    card.querySelector(`.guide-steps [data-guide-step="${currentStep}"]`).focus({ preventScroll: true });   // the pressed button was redrawn
  });
  showButton.addEventListener('click', () => { moveTo(PICTURE); setClosed(false); });

  const firstPicture = state.sourceCanvas;
  UX.onDesign((design, isFullResult) => { if (isFullResult && state.sourceCanvas !== firstPicture && isWaitingFor(PICTURE)) moveTo(PICTURE + 1); });
  document.getElementById('buildSetupCard').addEventListener('click', (event) => {
    if (event.target.id === 'build-done' && isWaitingFor(BUILD)) { moveTo(DOWNLOAD); GUIDE_STEPS[DOWNLOAD].open(); }
  });

  render();
  setClosed(readClosed());
})();
