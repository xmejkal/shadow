/* Offers the best lamp spot for the current picture (search logic: lamp-spot-search.js).
 *
 * What the person sees: a "Best lamp" button in the preview toolbar, a green dashed ring on the wall where the
 * search says the lamp works best, and a line under the toolbar with "Move the lamp there" / "Keep mine".
 * The lamp is never moved without asking, unless the person ticks "Move the lamp automatically".
 * A new picture starts a search by itself a moment after it is loaded.
 *
 * Talks to app.js only through its globals (state, elements, engine plans, drawWall, ...). */
(function () {
  'use strict';

  const { SEARCH_EFFORT, findParameterSearchStrategy, runParameterSearch } = ParameterSearch;
  const { LAMP_SPOT_SCORE_TERMS, combineScoreTerms, lampSpotGenes, spotOfVector, vectorOfSpot, summariseLampSpot } = LampSpotSearch;

  const SCREENING_LEARNING_STEPS = 300;
  const CAREFUL_LEARNING_STEPS = 700;
  const SEARCH_SIMULATION_LONG_SIDE_PX = 220;
  const AUTO_SEARCH_DELAY_MS = 2500;
  const AUTO_MOVE_STORAGE_KEY = 'shadow-art:auto-lamp-spot';
  const MARKER_COLOUR = '#5fd38d';
  const STRATEGY_ID = 'grid-then-refine';
  const HIDDEN_VIEWS = ['daylight', 'look'];       // views where the lamp marker is not drawn, so the ring is not either

  const lampSpot = { suggestion: null, isSearching: false, searchToken: 0, searchedSource: null, autoTimer: 0, elements: {} };
  window.lampSpot = lampSpot;

  const readAutoMove = () => { try { return localStorage.getItem(AUTO_MOVE_STORAGE_KEY) === '1'; } catch { return false; } };
  const saveAutoMove = (isOn) => { try { localStorage.setItem(AUTO_MOVE_STORAGE_KEY, isOn ? '1' : '0'); } catch { /* storage blocked: lasts for this visit */ } };
  const percent = (fraction) => `${Math.round(fraction * 100)} %`;

  const shadowCornersCache = new WeakMap();
  /** Distance (px) from `spot` to the farthest corner of the box around the wanted shadow. */
  function farthestShadowPx(target, spot) {
    if (!shadowCornersCache.has(target)) {
      let minX = target.widthPx, maxX = 0, minY = target.heightPx, maxY = 0;
      for (let index = 0; index < target.darkMask.length; index++) {
        if (!target.darkMask[index]) continue;
        const x = index % target.widthPx, y = Math.floor(index / target.widthPx);
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      shadowCornersCache.set(target, [[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]]);
    }
    return Math.max(...shadowCornersCache.get(target).map(([x, y]) => Math.hypot(x - spot.xPx, y - spot.yPx)));
  }

  /** Score of a lamp spot for the current picture and settings: the terms of lamp-spot-search.js on a quick plan. */
  function scoreSpot({ vector, effort }) {
    const spot = spotOfVector(vector);
    const engine = findEngine(state.settings.engineId), target = state.target;
    const learningSteps = effort === SEARCH_EFFORT.screening ? SCREENING_LEARNING_STEPS : CAREFUL_LEARNING_STEPS;
    const settings = { ...backgroundSettings(state.settings), learningSteps: Math.min(state.settings.learningSteps, learningSteps) };
    const design = engine.plan(settings, target, spot);
    const simulation = simulateShadow(design, target, true, SEARCH_SIMULATION_LONG_SIDE_PX);
    const context = {
      target, spot, shadowMatch: compareShadowWithPicture(simulation, target).match,
      keepOutRadiusPx: (state.settings.lampKeepOutRadiusMm || 0) * design.pixelsPerMm,
      farthestShadowMm: farthestShadowPx(target, spot) / design.pixelsPerMm, ledHeightMm: design.settings.ledDistanceMm,
    };
    return combineScoreTerms(LAMP_SPOT_SCORE_TERMS, context);
  }

  /* ---------- Search ---------- */
  async function searchBestSpot() {
    if (!state.target || !state.ledPosition || lampSpot.isSearching) return;
    const token = ++lampSpot.searchToken;
    lampSpot.isSearching = true; lampSpot.suggestion = null; lampSpot.searchedSource = state.sourceLuminance;
    const current = state.ledPosition;
    const genes = lampSpotGenes(state.target.widthPx, state.target.heightPx);
    const search = findParameterSearchStrategy(STRATEGY_ID).createSearch({ genes, start: vectorOfSpot(current) });
    showMessage('Looking for the best lamp spot…', { progress: 0, canStop: true });
    const searchResult = await runParameterSearch(search, scoreSpot, {
      isCancelled: () => token !== lampSpot.searchToken,
      onProgress: (share) => showMessage('Looking for the best lamp spot…', { progress: share, canStop: true }),
    });
    if (token !== lampSpot.searchToken) return;   // stopped or replaced
    lampSpot.isSearching = false;
    if (!searchResult) { showMessage(''); return; }
    const result = summariseLampSpot(searchResult, current);
    lampSpot.suggestion = result;
    if (result.isWorthMoving && readAutoMove()) { useSuggestedSpot(); return; }
    showSuggestion(result);
    drawWall();
  }

  function stopSearch() {
    lampSpot.searchToken++;
    lampSpot.isSearching = false;
    showMessage('Search stopped.');
  }

  function useSuggestedSpot() {
    if (!lampSpot.suggestion) return;
    const { spot, gain } = lampSpot.suggestion;
    state.ledPosition = { xPx: spot.xPx, yPx: spot.yPx };
    lampSpot.suggestion = null;
    showMessage(`Lamp moved to the suggested spot (about ${percent(gain)} more of the shadow in the quick estimate). Click on the picture to move it anywhere else.`);
    scheduleRegenerate(0);
  }

  function dismissSuggestion() {
    lampSpot.suggestion = null;
    showMessage('Keeping your lamp spot. Press "Best lamp" any time to search again.');
    drawWall();
  }

  /* ---------- Page pieces ---------- */
  function showMessage(text, { progress = null, canStop = false, actions = [] } = {}) {
    const { box, message, bar, stop, useButton, keepButton } = lampSpot.elements;
    box.hidden = text === '';
    message.textContent = text;
    bar.hidden = progress === null; if (progress !== null) bar.value = progress;
    stop.hidden = !canStop;
    useButton.hidden = !actions.includes('use'); keepButton.hidden = !actions.includes('keep');
  }

  function showSuggestion({ gain, currentScore, score, isWorthMoving }) {
    if (!isWorthMoving) { showMessage(`Your lamp spot is already about the best one (${percent(Math.max(currentScore, 0))} match in the quick estimate).`); return; }
    showMessage(`A better lamp spot is marked in green: about ${percent(gain)} more of the shadow in the quick estimate (${percent(currentScore)} now, ${percent(score)} there).`, { actions: ['use', 'keep'] });
  }

  function buildControls() {
    const toolbar = document.querySelector('.toolbar[aria-label="Preview tools"]');
    if (!toolbar) { console.warn('lamp-spot-ui: preview toolbar not found'); return false; }
    const button = document.createElement('button');
    button.type = 'button'; button.id = 'lampSpotButton'; button.title = 'Search for the best place for the lamp';
    button.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg><span>Best lamp</span>';
    button.addEventListener('click', searchBestSpot);
    const gap = document.createElement('span'); gap.className = 'toolbar-gap';
    toolbar.insertBefore(gap, toolbar.querySelector('.toolbar-button'));
    toolbar.insertBefore(button, gap);

    const box = document.createElement('div');
    box.className = 'lamp-spot-box'; box.hidden = true; box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite');
    box.innerHTML = `<span class="lamp-spot-message"></span> <progress class="lamp-spot-bar" max="1" value="0" hidden></progress>
      <span class="lamp-spot-actions"><button type="button" class="btn small primary" data-lamp="use" hidden>Move the lamp there</button>
      <button type="button" class="btn small" data-lamp="keep" hidden>Keep mine</button>
      <button type="button" class="btn small" data-lamp="stop" hidden>Stop</button></span>
      <label class="lamp-spot-auto"><input type="checkbox" id="lampSpotAuto"> Move the lamp automatically for new pictures</label>`;
    toolbar.after(box);
    const query = (selector) => box.querySelector(selector);
    Object.assign(lampSpot.elements, { box, message: query('.lamp-spot-message'), bar: query('.lamp-spot-bar'), stop: query('[data-lamp=stop]'), useButton: query('[data-lamp=use]'), keepButton: query('[data-lamp=keep]') });
    lampSpot.elements.useButton.addEventListener('click', useSuggestedSpot);
    lampSpot.elements.keepButton.addEventListener('click', dismissSuggestion);
    lampSpot.elements.stop.addEventListener('click', stopSearch);
    const autoBox = query('#lampSpotAuto');
    autoBox.checked = readAutoMove();
    autoBox.addEventListener('change', () => saveAutoMove(autoBox.checked));
    return true;
  }

  /** The green dashed ring on the wall where the search wants the lamp. */
  function drawSuggestionRing() {
    const { suggestion } = lampSpot;
    if (!suggestion || !suggestion.isWorthMoving || !state.target || HIDDEN_VIEWS.includes(state.view)) return;
    const canvas = elements.wallCanvas, context = canvas.getContext('2d');
    const markerScale = Math.max(canvas.width, canvas.height) / 800;
    context.save();
    context.strokeStyle = MARKER_COLOUR; context.lineWidth = 3 * markerScale; context.setLineDash([6 * markerScale, 4 * markerScale]);
    context.beginPath(); context.arc(suggestion.spot.xPx, suggestion.spot.yPx, 12 * markerScale, 0, 2 * Math.PI); context.stroke();
    context.restore();
  }

  /** A new picture arrives: search for its best lamp spot after a short pause (not on every slider move). */
  function scheduleAutoSearch() {
    if (!state.sourceLuminance || state.sourceLuminance === lampSpot.searchedSource) return;
    clearTimeout(lampSpot.autoTimer);
    lampSpot.autoTimer = setTimeout(() => {
      if (lampSpot.isSearching) { scheduleAutoSearch(); return; }
      searchBestSpot();
    }, AUTO_SEARCH_DELAY_MS);
  }

  function install() {
    if (!buildControls()) return;
    wrapGlobal('drawWall', drawSuggestionRing);
    wrapGlobal('rebuildTargetMask', scheduleAutoSearch);
    lampSpot.isInstalled = true;
  }
  install();
})();
