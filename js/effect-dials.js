/* Effect dials: a handful of controls named by what they do to the object and its shadow, not by the settings behind them.
 *
 * Each dial has a few positions. A position is a patch of real settings, computed for THIS picture and build setup
 * (so "Fine" means finer than your picture's own strokes, never thinner than your nozzle or thinnest stick).
 * Every position is shown as a live thumbnail: the predicted shadow plus a tiny plan of the pieces.
 *
 * It adapts and learns in three ways:
 *   - positions are computed from the picture (its feature size) and the build setup (nozzle, stock, size limit);
 *   - "Find the best combination" searches dial positions with the quick simulator and scores the result with a
 *     weighted objective (match, piece count, size, spacing, height);
 *   - every pick teaches the weights (pairwise perceptron on the options you saw), kept in this browser.
 *
 * New dials or positions are new entries in DIALS. Public API: window.EffectDials.
 */
(function () {
  'use strict';

  const BLOCKS_ENGINE_ID = 'standing-blocks';
  const THUMBNAIL_LONG_SIDE_PX = 150;
  const REFRESH_DELAY_MS = 450;
  const CACHE_LIMIT = 240;
  const FEATURE_ROW_SAMPLES = 60;
  const FEATURE_DIVISOR = 10;                  // a "fine" piece is about a tenth of the picture's typical dark stroke
  const FEATURE_PEG_RANGE_MM = [2, 5];
  const REFERENCE_BASE_MM = 450;               // size scale when no size limit is set
  const GOOD_MATCH = 0.85, FAIR_MATCH = 0.7;
  const NEIGHBOUR_SEARCH_MARGIN_MM = 30;
  const PREFERENCE_KEY = 'shadow-art:dial-preferences';
  const LEARNING_RATE = 0.35, LEARNING_MARGIN = 0.03, WEIGHT_LIMIT = 2, MIN_PICKS_TO_REPORT = 3, USUAL_PICKS = 3;
  const SEARCH_SWEEPS = 2;
  const MIN_SCORE_GAIN = 0.004;

  /** Starting weights of the objective. match is the anchor; the others are what picks teach. */
  const DEFAULT_WEIGHTS = { match: 1, pieces: -0.05, plate: -0.05, gap: 0, tallest: -0.03, thin: -1.5, over: -3 };
  const LEARNABLE_WEIGHTS = ['pieces', 'plate', 'gap', 'tallest'];

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  /* ---------- Picture feature size (adapts the Detail dial to the picture) ---------- */
  const featureCache = new WeakMap();
  /** Median length of dark runs along sampled rows, in picture pixels. */
  function medianDarkRunPx(target) {
    if (featureCache.has(target)) return featureCache.get(target);
    const lengths = [];
    const step = Math.max(1, Math.floor(target.heightPx / FEATURE_ROW_SAMPLES));
    for (let row = 0; row < target.heightPx; row += step) {
      let run = 0;
      for (let column = 0; column < target.widthPx; column++) {
        if (target.darkMask[row * target.widthPx + column] === 1) run++;
        else if (run) { lengths.push(run); run = 0; }
      }
      if (run) lengths.push(run);
    }
    lengths.sort((first, second) => first - second);
    const median = lengths.length ? lengths[lengths.length >> 1] : target.widthPx / 20;
    featureCache.set(target, median);
    return median;
  }
  const featureSizeMm = (settings) => medianDarkRunPx(state.target) * settings.wallImageWidthMm / state.target.widthPx;
  const basePegMm = (settings) => clamp(featureSizeMm(settings) / FEATURE_DIVISOR, FEATURE_PEG_RANGE_MM[0], FEATURE_PEG_RANGE_MM[1]);

  /* ---------- Dials (strategy list) ---------- */
  /**
   * A dial: { id, title, question, appliesTo(settings), positions(context) -> [{ id, label, hint, patch, unavailable? }], detect?(settings, context) }
   * `context` = { settings, plateMm, limitMm }.  patch is an object of settings, or a function (context) -> object.
   */
  const DIALS = [
    {
      id: 'detail', title: 'How detailed?', question: 'Few chunky pieces, or many fine ones.',
      appliesTo: () => true,
      positions: ({ settings }) => {
        const base = basePegMm(settings);
        return [
          { id: 'coarse', label: 'Coarse', hint: 'Few, chunky pieces', patch: { pegWidthMm: round1(base * 2.2), blockSectorCount: 60 } },
          { id: 'medium', label: 'Medium', hint: 'A good balance', patch: { pegWidthMm: round1(base * 1.5), blockSectorCount: 90 } },
          { id: 'fine', label: 'Fine', hint: 'Follows the picture closely', patch: { pegWidthMm: round1(base), blockSectorCount: 120 } },
          { id: 'veryfine', label: 'Very fine', hint: 'Many thin pieces', patch: { pegWidthMm: round1(base * 0.6), blockSectorCount: 180 } },
        ];
      },
    },
    {
      id: 'coverage', title: 'Crisp or complete?', question: 'Clean edges with gaps, or every dark part covered.',
      appliesTo: () => true,
      positions: () => [
        { id: 'crisp', label: 'Crisp edges', hint: 'No stray shadow, some gaps', patch: { shadowBias: 0.2 } },
        { id: 'balanced', label: 'Balanced', hint: 'Gaps and stray shadow even', patch: { shadowBias: 0.5 } },
        { id: 'covers', label: 'Covers more', hint: 'Fewer gaps, some stray shadow', patch: { shadowBias: 0.75 } },
        { id: 'full', label: 'Cover it all', hint: 'No gaps, more stray shadow', patch: { shadowBias: 0.92 } },
      ],
    },
    {
      id: 'compact', title: 'How compact?', question: 'Spread out, or all the pieces close together on a small base.',
      appliesTo: () => true,
      positions: ({ plateMm, limitMm, settings }) => {
        const reference = limitMm ? limitMm * 0.97 : REFERENCE_BASE_MM;
        const scaleTo = (targetPlateMm) => () => (plateMm > 0 ? BuildSetup.scaleSettings(settings, targetPlateMm / plateMm) : {});
        return [
          { id: 'spread', label: 'Spread out', hint: limitMm ? 'Fills your size limit' : 'Large and airy', patch: scaleTo(reference), targetPlateMm: reference },
          { id: 'compact', label: 'Compact', hint: 'About 70 % of that', patch: scaleTo(reference * 0.7), targetPlateMm: reference * 0.7 },
          { id: 'tight', label: 'Tight cluster', hint: 'About half', patch: scaleTo(reference * 0.5), targetPlateMm: reference * 0.5 },
          { id: 'tiny', label: 'Tiny', hint: 'About a third', patch: scaleTo(reference * 0.35), targetPlateMm: reference * 0.35 },
        ];
      },
      detect: (settings, context, positions) => {
        if (!(context.plateMm > 0)) return -1;
        let bestIndex = -1, bestGap = Infinity;
        positions.forEach((position, index) => { const gap = Math.abs(context.plateMm - position.targetPlateMm) / position.targetPlateMm; if (gap < bestGap) { bestGap = gap; bestIndex = index; } });
        return bestGap < 0.12 ? bestIndex : -1;
      },
    },
    {
      id: 'effort', title: 'Good enough, or the best?', question: 'How long the generator polishes the layout.',
      appliesTo: (settings) => settings.placementStrategy === 'scattered',
      inactiveReason: 'Neat rings are exact already, so this does not change them.',
      positions: () => [
        { id: 'sketch', label: 'Quick sketch', hint: 'Instant, rougher', patch: { learningSteps: 0 } },
        { id: 'recognisable', label: 'Recognisable', hint: 'Good enough to see it', patch: { learningSteps: 800 } },
        { id: 'polished', label: 'Polished', hint: 'The usual', patch: { learningSteps: 3000 } },
        { id: 'best', label: 'Best I can get', hint: 'Slowest, highest match', patch: { learningSteps: 12000 } },
      ],
    },
    {
      id: 'look', title: 'What should it look like?', question: 'The character of the object itself.',
      appliesTo: () => true,
      positions: ({ settings }) => {
        const shapes = BuildSetup.method().allowedShapes(BuildSetup.get());
        const boxOrPost = shapes.includes('box') ? 'box' : 'cylinder';
        return [
          { id: 'organic', label: 'Organic scatter', hint: 'Fewest pieces, natural look', patch: { placementStrategy: 'scattered', blockLayoutStyle: 'organic', blockShape: boxOrPost } },
          { id: 'rings', label: 'Neat rings', hint: 'Regular, very exact', patch: { placementStrategy: 'rings', blockLayoutStyle: 'regular', blockShape: boxOrPost } },
          { id: 'posts', label: 'Round pegs', hint: 'Like dowels', patch: { placementStrategy: 'scattered', blockLayoutStyle: 'organic', blockShape: 'cylinder' }, unavailable: shapes.includes('cylinder') ? '' : 'Needs round rods ticked' },
          { id: 'sculpted', label: 'Sculpted', hint: 'Sloped pieces, most exact', patch: { placementStrategy: 'rings', blockLayoutStyle: 'regular', blockShape: 'freeform' }, unavailable: shapes.includes('freeform') ? '' : '3D print only' },
        ];
      },
    },
  ];

  const round1 = (value) => Math.round(value * 10) / 10;
  const resolvePatch = (position, context) => (typeof position.patch === 'function' ? position.patch(context) : position.patch);

  /* ---------- Measuring a candidate ---------- */
  function polygonRadius(block) { return Math.max(...block.footprint.map(([x, y]) => Math.hypot(x - block.centerX, y - block.centerY))); }
  function pointSegmentDistance(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, lengthSquared = dx * dx + dy * dy;
    const along = lengthSquared ? clamp(((px - ax) * dx + (py - ay) * dy) / lengthSquared, 0, 1) : 0;
    return Math.hypot(px - ax - dx * along, py - ay - dy * along);
  }
  /** Shortest distance between two convex footprints (0 when they touch or overlap). */
  function footprintDistance(first, second) {
    let best = Infinity;
    for (const [polygonA, polygonB] of [[first, second], [second, first]]) {
      for (const [px, py] of polygonA) {
        for (let index = 0; index < polygonB.length; index++) {
          const [ax, ay] = polygonB[index], [bx, by] = polygonB[(index + 1) % polygonB.length];
          best = Math.min(best, pointSegmentDistance(px, py, ax, ay, bx, by));
        }
      }
    }
    return best;
  }
  /** Median over pieces of the gap to the nearest neighbour, and how many pieces nearly touch another. */
  function measureSpacing(blocks) {
    const radii = blocks.map(polygonRadius);
    const gaps = blocks.map((block, index) => {
      let nearest = Infinity;
      for (let other = 0; other < blocks.length; other++) {
        if (other === index) continue;
        const centreDistance = Math.hypot(block.centerX - blocks[other].centerX, block.centerY - blocks[other].centerY);
        if (centreDistance - radii[index] - radii[other] > Math.min(nearest, NEIGHBOUR_SEARCH_MARGIN_MM)) continue;
        nearest = Math.min(nearest, footprintDistance(block.footprint, blocks[other].footprint));
      }
      return nearest;
    });
    const finite = gaps.filter(Number.isFinite).sort((first, second) => first - second);
    return { medianGapMm: finite.length ? finite[finite.length >> 1] : 0, closePieces: finite.filter((gap) => gap < 1).length };
  }
  function measureDesign(design, comparison) {
    const blocks = design.blocks;
    const limit = BuildSetup.maxOverallMm();
    const plateMm = BuildSetup.plateWidthMm(design);
    const minimumPiece = BuildSetup.minPieceWidthMm();
    const spacing = measureSpacing(blocks);
    const thinnest = Math.min(...blocks.map((block) => Math.min(block.width, block.depth)));
    const tooThin = blocks.filter((block) => Math.min(block.width, block.depth) < minimumPiece - 0.05).length;
    return {
      match: comparison.match, missing: comparison.missing, extra: comparison.extra,
      pieces: blocks.length, plateMm, tallestMm: design.tallestBlock, thinnestMm: thinnest,
      medianGapMm: spacing.medianGapMm, closePieces: spacing.closePieces,
      tooThinShare: blocks.length ? tooThin / blocks.length : 0, tooThinCount: tooThin,
      oversizeCount: design.oversizeForStockCount || 0,
      overLimit: limit ? Math.max(0, plateMm / limit - 1) : 0,
    };
  }

  const evaluationCache = new Map();
  const targetIds = new WeakMap();
  let nextTargetId = 1;
  const targetId = (target) => { if (!targetIds.has(target)) targetIds.set(target, nextTargetId++); return targetIds.get(target); };

  const evaluationKey = (settings) => JSON.stringify([settings, state.ledPosition, targetId(state.target), BuildSetup.cacheKey()]);
  /** Simulates a planned design on a small picture and measures it. */
  function outcomeOfDesign(design) {
    const simulation = simulateShadow(design, state.target, true, THUMBNAIL_LONG_SIDE_PX);
    const comparison = compareShadowWithPicture(simulation, state.target);
    return { ok: true, design, simulation, metrics: measureDesign(design, comparison) };
  }
  function rememberOutcome(key, outcome) {
    evaluationCache.set(key, outcome);
    if (evaluationCache.size > CACHE_LIMIT) evaluationCache.delete(evaluationCache.keys().next().value);
    return outcome;
  }
  const failedOutcome = (error) => ({ ok: false, error: error.message || String(error) });

  /** Plans one candidate and simulates a small shadow. Returns { ok, design, simulation, metrics } or { ok: false, error }. Blocks the page until done. */
  function evaluate(settings) {
    const key = evaluationKey(settings);
    if (evaluationCache.has(key)) return evaluationCache.get(key);
    try { return rememberOutcome(key, outcomeOfDesign(findEngine(BLOCKS_ENGINE_ID).plan(settings, state.target, state.ledPosition))); }
    catch (error) { return rememberOutcome(key, failedOutcome(error)); }
  }
  /** Same as evaluate, planning in slices so the page stays usable. Resolves to null when isCancelled() turns true. */
  async function evaluateAsync(settings, isCancelled) {
    const key = evaluationKey(settings);
    if (evaluationCache.has(key)) return evaluationCache.get(key);
    try {
      const design = await SlicedRun.runInSlices(findEngine(BLOCKS_ENGINE_ID).planSteps(settings, state.target, state.ledPosition), { isCancelled });
      return design === null ? null : rememberOutcome(key, outcomeOfDesign(design));
    } catch (error) { return rememberOutcome(key, failedOutcome(error)); }
  }

  /* ---------- Objective and learning ---------- */
  let model = loadModel();
  function loadModel() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFERENCE_KEY) || 'null');
      if (saved && saved.weights) return { weights: { ...DEFAULT_WEIGHTS, ...saved.weights }, picks: saved.picks || 0, usual: saved.usual || {} };
    } catch (error) { /* start fresh */ }
    return { weights: { ...DEFAULT_WEIGHTS }, picks: 0, usual: {} };
  }
  function saveModel() { try { localStorage.setItem(PREFERENCE_KEY, JSON.stringify(model)); } catch (error) { /* storage blocked: learning lasts for this visit */ } }

  const featuresOf = (metrics) => ({
    match: metrics.match, pieces: metrics.pieces / 100, plate: metrics.plateMm / 400,
    gap: clamp(metrics.medianGapMm / 10, 0, 2), tallest: metrics.tallestMm / 100, thin: metrics.tooThinShare, over: metrics.overLimit,
  });
  function scoreMetrics(metrics, weights = model.weights) {
    const features = featuresOf(metrics);
    return Object.keys(features).reduce((sum, name) => sum + weights[name] * features[name], 0);
  }
  /** One perceptron step: the option you picked should outscore each option you passed over, by a small margin. */
  function learnFromChoice(dialId, chosenId, siblings) {
    const chosen = siblings.find((entry) => entry.positionId === chosenId);
    if (!chosen || !chosen.metrics) return;
    model.picks++;
    model.usual[dialId] = model.usual[dialId] || {};
    model.usual[dialId][chosenId] = (model.usual[dialId][chosenId] || 0) + 1;
    const chosenFeatures = featuresOf(chosen.metrics);
    for (const other of siblings) {
      if (other.positionId === chosenId || !other.metrics) continue;
      if (scoreMetrics(chosen.metrics) - scoreMetrics(other.metrics) >= LEARNING_MARGIN) continue;
      const otherFeatures = featuresOf(other.metrics);
      for (const name of LEARNABLE_WEIGHTS) model.weights[name] = clamp(model.weights[name] + LEARNING_RATE * (chosenFeatures[name] - otherFeatures[name]), -WEIGHT_LIMIT, WEIGHT_LIMIT);
    }
    saveModel();
  }
  function describeLearning() {
    if (model.picks < MIN_PICKS_TO_REPORT) return model.picks ? `Learning from your picks (${model.picks} so far).` : 'It learns what you like from the options you pick.';
    const traits = [];
    const shift = (name) => model.weights[name] - DEFAULT_WEIGHTS[name];
    if (shift('pieces') < -0.05) traits.push('fewer pieces'); else if (shift('pieces') > 0.05) traits.push('more pieces');
    if (shift('plate') < -0.05) traits.push('smaller objects'); else if (shift('plate') > 0.05) traits.push('bigger objects');
    if (shift('gap') > 0.05) traits.push('pieces further apart'); else if (shift('gap') < -0.05) traits.push('pieces close together');
    if (shift('tallest') < -0.05) traits.push('lower pieces'); else if (shift('tallest') > 0.05) traits.push('taller pieces');
    return traits.length ? `From ${model.picks} picks, you tend to prefer ${traits.join(', ')}.` : `Learned from ${model.picks} picks: you favour the best match.`;
  }

  /* ---------- Context and current position ---------- */
  function contextFor(settings) {
    const design = state.design;
    return { settings, plateMm: design ? BuildSetup.plateWidthMm(design) : 0, limitMm: BuildSetup.maxOverallMm() };
  }
  /** Average relative distance between a position's patch and the current settings (0 = identical). */
  function patchDistance(patch, settings) {
    const keys = Object.keys(patch);
    if (!keys.length) return Infinity;
    const total = keys.reduce((sum, key) => {
      const wanted = patch[key], current = settings[key];
      if (typeof wanted === 'number' && typeof current === 'number') return sum + Math.min(1, Math.abs(wanted - current) / Math.max(0.5, Math.abs(wanted), Math.abs(current)));
      return sum + (wanted === current ? 0 : 1);
    }, 0);
    return total / keys.length;
  }
  const NEAR_POSITION_DISTANCE = 0.25;
  function detectPosition(dial, settings, context, positions) {
    if (dial.detect) return dial.detect(settings, context, positions);
    let bestIndex = -1, bestDistance = NEAR_POSITION_DISTANCE;
    positions.forEach((position, index) => {
      if (position.unavailable) return;
      const distance = patchDistance(resolvePatch(position, context), settings);
      if (distance < bestDistance) { bestDistance = distance; bestIndex = index; }
    });
    return bestIndex;
  }

  /* ---------- Drawing ---------- */
  function drawOptionThumbnail(outcome, canvas) { drawShadowThumbnail(outcome.simulation, outcome.design, canvas); }

  /* ---------- Panel ---------- */
  let body = null, refreshTimer = 0, refreshToken = 0;
  const optionState = new Map();          // `${dialId}:${positionId}` -> { positionId, metrics }

  function renderSkeleton() {
    const context = contextFor(state.settings);
    body.innerHTML = DIALS.map((dial) => {
      const positions = dial.positions({ ...context, settings: state.settings });
      return `<div class="dial" data-dial="${dial.id}" role="group" aria-labelledby="dial-${dial.id}-title">
        <div class="dial-head"><h3 id="dial-${dial.id}-title">${dial.title}</h3><p>${dial.question}</p></div>
        <div class="dial-options">${positions.map((position) => `
          <button type="button" class="dial-option" data-dial="${dial.id}" data-position="${position.id}" aria-pressed="false" ${position.unavailable ? 'disabled' : ''}>
            <canvas width="${THUMBNAIL_LONG_SIDE_PX}" height="${Math.round(THUMBNAIL_LONG_SIDE_PX * 2 / 3)}" aria-hidden="true"></canvas>
            <span class="option-name">${position.label}</span>
            <span class="option-facts">${position.unavailable || position.hint}</span>
          </button>`).join('')}</div>
        <p class="status dial-note" hidden></p>
      </div>`;
    }).join('') + `
      <div class="suggest-box" id="suggestBox">
        <div class="btns"><button type="button" class="btn primary" id="suggestButton">Quick find: best combination</button><button type="button" class="btn" id="resetLearningButton">Forget what it learned</button></div>
        <p class="suggest-line" id="suggestLine" role="status"></p>
        <div id="suggestResult" hidden></div>
      </div>
      <p class="learn-line" id="learnLine"></p>`;
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshToken++;   // thumbnails still being drawn are out of date
    whenShown('#effectDialsCard .ux-body', refreshSoon);
  }
  function refreshSoon() { refreshTimer = setTimeout(refreshAll, REFRESH_DELAY_MS); }

  /** Computes every option's thumbnail, one per tick so the page stays responsive. A newer refresh cancels an older one. */
  function refreshAll() {
    if (!body || !state.target || state.settings.engineId !== BLOCKS_ENGINE_ID) { renderEnginePrompt(); return; }
    const token = ++refreshToken;
    const settings = state.settings;
    const context = contextFor(settings);
    const jobs = [];
    for (const dial of DIALS) {
      const positions = dial.positions({ ...context, settings });
      const active = dial.appliesTo(settings);
      const row = body.querySelector(`.dial[data-dial="${dial.id}"]`);
      row.classList.toggle('is-inactive', !active);
      const note = row.querySelector('.dial-note');
      note.hidden = active; note.textContent = active ? '' : dial.inactiveReason || '';
      const selected = active ? detectPosition(dial, settings, context, positions) : -1;
      positions.forEach((position, index) => {
        const button = row.querySelector(`[data-position="${position.id}"]`);
        button.setAttribute('aria-pressed', String(index === selected));
        button.disabled = Boolean(position.unavailable);
        button.querySelector('.option-facts').textContent = position.unavailable || position.hint;
        button.querySelectorAll('.option-badge').forEach((badge) => badge.remove());
        if (!position.unavailable) jobs.push({ dial, position, button, patch: resolvePatch(position, context), active });
      });
    }
    let index = 0;
    const results = [];
    const step = async () => {
      if (token !== refreshToken) return;
      if (index >= jobs.length) { markBest(results); renderLearnLine(); return; }
      const job = jobs[index++];
      const candidate = { ...settings, ...job.patch };
      const outcome = await evaluateAsync(candidate, () => token !== refreshToken);
      if (outcome === null) return;   // a newer refresh took over
      const facts = job.button.querySelector('.option-facts');
      if (outcome.ok) {
        drawOptionThumbnail(outcome, job.button.querySelector('canvas'));
        facts.innerHTML = `${formatPercent(outcome.metrics.match)} match<br>${outcome.metrics.pieces} pieces · ${Math.round(outcome.metrics.plateMm)} mm`;
        optionState.set(`${job.dial.id}:${job.position.id}`, { positionId: job.position.id, metrics: outcome.metrics });
        results.push({ job, outcome });
      } else {
        facts.textContent = `Not possible: ${outcome.error}`;
        optionState.delete(`${job.dial.id}:${job.position.id}`);
      }
      setTimeout(step, 0);
    };
    step();
  }

  function renderEnginePrompt() {
    if (!body) return;
    const prompt = body.querySelector('.engine-prompt');
    const needed = state.settings && state.settings.engineId !== BLOCKS_ENGINE_ID;
    if (!needed) { if (prompt) prompt.remove(); return; }
    if (prompt) return;
    body.insertAdjacentHTML('afterbegin', '<p class="engine-prompt status">These dials shape the standing blocks. <button type="button" class="link-button" id="useBlocksButton">Switch to standing blocks</button></p>');
    document.getElementById('useBlocksButton').addEventListener('click', () => UX.applySettingsPatch({ engineId: BLOCKS_ENGINE_ID }, 'Switched to standing blocks.'));
  }

  /** Marks the best option of each dial for the current weights, and the option you usually pick. */
  function markBest(results) {
    const currentOutcome = state.design ? null : null;
    for (const dial of DIALS) {
      const rowResults = results.filter((entry) => entry.job.dial.id === dial.id && entry.job.active);
      if (rowResults.length < 2) continue;
      const scored = rowResults.map((entry) => ({ entry, score: scoreMetrics(entry.outcome.metrics) }));
      const best = scored.reduce((top, item) => (item.score > top.score ? item : top));
      const selected = rowResults.find((entry) => entry.job.button.getAttribute('aria-pressed') === 'true');
      const selectedScore = selected ? scoreMetrics(selected.outcome.metrics) : -Infinity;
      if (best.score > selectedScore + MIN_SCORE_GAIN) best.entry.job.button.insertAdjacentHTML('afterbegin', '<span class="option-badge">Best for you</span>');
      const usualCounts = model.usual[dial.id] || {};
      const usualId = Object.keys(usualCounts).filter((id) => usualCounts[id] >= USUAL_PICKS).sort((first, second) => usualCounts[second] - usualCounts[first])[0];
      const usualButton = usualId && rowResults.find((entry) => entry.job.position.id === usualId);
      if (usualButton) usualButton.job.button.insertAdjacentHTML('afterbegin', '<span class="option-badge usual">Your usual</span>');
    }
    void currentOutcome;
  }

  function renderLearnLine() {
    const line = document.getElementById('learnLine');
    if (line) line.textContent = describeLearning();
  }

  /* ---------- Picking ---------- */
  function pickPosition(dialId, positionId) {
    const dial = DIALS.find((entry) => entry.id === dialId);
    const settings = state.settings;
    const context = contextFor(settings);
    const position = dial.positions({ ...context, settings }).find((entry) => entry.id === positionId);
    if (!position || position.unavailable) return;
    const siblings = Array.from(optionState.entries()).filter(([key]) => key.startsWith(`${dialId}:`)).map(([, value]) => value);
    learnFromChoice(dialId, positionId, siblings);
    renderLearnLine();
    UX.applySettingsPatch(BuildSetup.constrainSettings({ ...settings, ...resolvePatch(position, context) }), `${dial.title} ${position.label}.`);
  }

  /* ---------- Find the best combination ---------- */
  let searchToken = 0;
  async function findBestCombination() {
    const button = document.getElementById('suggestButton');
    const line = document.getElementById('suggestLine');
    const resultBox = document.getElementById('suggestResult');
    if (!state.target || !state.design) return;
    const token = ++searchToken;
    button.disabled = true; resultBox.hidden = true;
    let working = { ...state.settings, engineId: BLOCKS_ENGINE_ID };
    const isStale = () => token !== searchToken;
    const startOutcome = await evaluateAsync(working, isStale);
    if (startOutcome === null) return;
    if (!startOutcome.ok) { line.textContent = `Cannot start: ${startOutcome.error}`; button.disabled = false; return; }
    let bestScore = scoreMetrics(startOutcome.metrics);
    const steps = [];
    for (let sweep = 0; sweep < SEARCH_SWEEPS; sweep++) for (const dial of DIALS) steps.push(dial);
    let stepIndex = 0;
    const picked = {};
    const run = async () => {
      if (token !== searchToken) return;
      if (stepIndex >= steps.length) { finishSearch(startOutcome, working, picked); button.disabled = false; return; }
      const dial = steps[stepIndex++];
      line.textContent = `Trying ${dial.title.toLowerCase()} (${stepIndex} of ${steps.length})…`;
      if (dial.appliesTo(working)) {
        const workingOutcome = await evaluateAsync(working, isStale);
        if (workingOutcome === null) return;
        const context = { settings: working, plateMm: workingOutcome.ok ? workingOutcome.metrics.plateMm : 0, limitMm: BuildSetup.maxOverallMm() };
        let bestCandidate = null;
        for (const position of dial.positions(context)) {
          if (position.unavailable) continue;
          const candidate = BuildSetup.constrainSettings({ ...working, ...resolvePatch(position, context) });
          const outcome = await evaluateAsync(candidate, isStale);
          if (outcome === null) return;
          if (!outcome.ok) continue;
          const score = scoreMetrics(outcome.metrics);
          if (score > bestScore + MIN_SCORE_GAIN) { bestScore = score; bestCandidate = { candidate, position }; }
        }
        if (bestCandidate) { working = bestCandidate.candidate; picked[dial.id] = bestCandidate.position.label; }
      }
      setTimeout(run, 0);
    };
    run();
  }

  function finishSearch(startOutcome, working, picked) {
    const line = document.getElementById('suggestLine');
    const resultBox = document.getElementById('suggestResult');
    const outcome = evaluate(working);
    const labels = Object.entries(picked).map(([dialId, label]) => `${DIALS.find((dial) => dial.id === dialId).title.replace('?', '')}: ${label}`);
    if (!outcome.ok || !labels.length) { line.textContent = 'Your current choices already look like the best combination for this picture.'; return; }
    const before = startOutcome.metrics, after = outcome.metrics;
    line.textContent = `Found a better balance for you: ${labels.join(' · ')}.`;
    resultBox.hidden = false;
    resultBox.innerHTML = `<div class="dial-options" style="grid-template-columns:minmax(130px,200px) 1fr;align-items:center"><canvas width="${THUMBNAIL_LONG_SIDE_PX}" height="${Math.round(THUMBNAIL_LONG_SIDE_PX * 2 / 3)}" style="width:100%;border-radius:8px" aria-hidden="true"></canvas>
      <div><p class="suggest-line"><b>${formatPercent(after.match)}</b> match (now ${formatPercent(before.match)}) · <b>${after.pieces}</b> pieces (now ${before.pieces}) · <b>${Math.round(after.plateMm)} mm</b> wide (now ${Math.round(before.plateMm)})</p>
      <div class="btns"><button type="button" class="btn primary" id="useSuggestionButton">Use this</button></div></div></div>`;
    drawOptionThumbnail(outcome, resultBox.querySelector('canvas'));
    document.getElementById('useSuggestionButton').addEventListener('click', () => {
      resultBox.hidden = true;
      UX.applySettingsPatch(working, 'Applied the best combination found for this picture.');
    });
  }

  /* ---------- Start ---------- */
  window.EffectDials = { DIALS, evaluate, scoreMetrics, measureDesign, measureSpacing, model: () => model, refresh: scheduleRefresh, findBestCombination };

  function start() {
    if (typeof UX === 'undefined' || typeof BuildSetup === 'undefined' || typeof state === 'undefined') { console.warn('Effect dials: ux-layout.js, build-setup.js or app.js is missing, card not added'); return; }
    body = UX.panel('effectDialsCard', 'Shape the result', 'Pick what matters. Every picture is a live preview of the shadow you would get.');
    renderSkeleton();
    body.addEventListener('click', (event) => {
      const option = event.target.closest('.dial-option');
      if (option && !option.disabled) return pickPosition(option.dataset.dial, option.dataset.position);
      if (event.target.id === 'suggestButton') return findBestCombination();
      if (event.target.id === 'resetLearningButton') { model = { weights: { ...DEFAULT_WEIGHTS }, picks: 0, usual: {} }; saveModel(); renderLearnLine(); scheduleRefresh(); }
    });
    UX.onDesign((design, isFullResult) => { if (isFullResult) scheduleRefresh(); });
    BuildSetup.onChange(() => { evaluationCache.clear(); renderSkeleton(); scheduleRefresh(); });
    renderLearnLine();
  }
  start();
})();
