/* Build setup: how the object will be made (3D print or wood) and the largest size it may have.
 * The choice constrains generation in three ways:
 *   1. constrainSettings(): shapes the method cannot make are switched off, pieces are never thinner than the method allows.
 *   2. a design post-processor (wood): every piece is snapped to a stock size the person ticked, and its height to a whole millimetre.
 *      The shadow is then simulated from the snapped pieces, so the match number is honest.
 *   3. fit-to-size: if the base is larger than the limit, everything is scaled down together (same shape, smaller object).
 *
 * Build methods are a strategy list (BUILD_METHODS): add another way of making things by adding one entry.
 * Public API: window.BuildSetup.
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'shadow-art:build-setup';
  const DEFAULT_NOZZLE_MM = 0.4;
  const MIN_PIECE_NOZZLE_MULTIPLE = 3;        // a standing piece should be at least 3 nozzle widths thick to print reliably
  const STOCK_FIT_TOLERANCE = 1.04;           // a stick up to 4 % wider than the wanted piece still counts as fitting
  const CUT_LENGTH_STEP_MM = 1;
  const SAW_KERF_MM = 2;                      // wood lost at every cut when working out how much to buy
  const FIT_SAFETY_FACTOR = 0.985;
  const MAX_FIT_ATTEMPTS = 3;
  const PRINTER_PRESETS = [
    { label: 'Small 180', sizeMm: 180 }, { label: 'Ender-class 220', sizeMm: 220 },
    { label: 'Prusa or Bambu 250', sizeMm: 250 }, { label: 'Large 350', sizeMm: 350 },
  ];
  /** Stock people can buy off the shelf. kind 'round' = dowel (diameter a), 'rect' = stick or strip (a by b). */
  const WOOD_STOCK_CATALOG = [
    { id: 'round-3', kind: 'round', a: 3 }, { id: 'round-4', kind: 'round', a: 4 }, { id: 'round-5', kind: 'round', a: 5 },
    { id: 'round-6', kind: 'round', a: 6 }, { id: 'round-8', kind: 'round', a: 8 }, { id: 'round-10', kind: 'round', a: 10 },
    { id: 'rect-5x5', kind: 'rect', a: 5, b: 5 }, { id: 'rect-6x6', kind: 'rect', a: 6, b: 6 }, { id: 'rect-8x8', kind: 'rect', a: 8, b: 8 },
    { id: 'rect-10x10', kind: 'rect', a: 10, b: 10 }, { id: 'rect-5x10', kind: 'rect', a: 5, b: 10 }, { id: 'rect-5x20', kind: 'rect', a: 5, b: 20 },
  ];
  const DEFAULT_ENABLED_STOCK = ['round-4', 'round-6', 'round-8', 'rect-6x6', 'rect-10x10'];
  const SCALED_SETTING_KEYS = ['wallImageWidthMm', 'ledDistanceMm', 'maxBlockHeightMm', 'lampKeepOutRadiusMm', 'blockDepthMm', 'minBlockHeightMm', 'pegWidthMm'];

  const describeStock = (stock) => (stock.kind === 'round' ? `Round rod Ø${stock.a} mm` : `Stick ${stock.a} × ${stock.b} mm`);
  const stockLabel = (stock) => (stock.kind === 'round' ? `Ø${stock.a}` : `${stock.a}×${stock.b}`);

  /* ---------- Build methods (strategy list) ---------- */
  const BUILD_METHODS = [
    {
      id: 'print3d', label: '3D print',
      allowedShapes: () => ['box', 'cylinder', 'freeform'],
      minPieceWidthMm: (setup) => Math.max(0.4, setup.nozzleMm * MIN_PIECE_NOZZLE_MULTIPLE),
      postProcessDesign: null,
      note: 'Any piece shape is possible, including sloped free-form pieces. Pieces thinner than three nozzle widths are avoided.',
    },
    {
      id: 'wood', label: 'Wood',
      allowedShapes: (setup) => {
        const stock = enabledStock(setup);
        const shapes = [];
        if (stock.some((entry) => entry.kind === 'rect')) shapes.push('box');
        if (stock.some((entry) => entry.kind === 'round')) shapes.push('cylinder');
        return shapes.length ? shapes : ['box'];
      },
      minPieceWidthMm: (setup) => {
        const stock = enabledStock(setup);
        return stock.length ? Math.min(...stock.map((entry) => (entry.kind === 'round' ? entry.a : Math.min(entry.a, entry.b)))) : 3;
      },
      postProcessDesign: snapDesignToStock,
      note: 'Every piece is cut from the sticks you ticked. Sloped free-form pieces are 3D print only. Thin details are limited by your thinnest stick.',
    },
  ];
  const findMethod = (id) => BUILD_METHODS.find((method) => method.id === id) || BUILD_METHODS[0];

  /* ---------- Stored setup ---------- */
  const defaultSetup = () => ({ method: 'print3d', nozzleMm: DEFAULT_NOZZLE_MM, maxOverallMm: 0, autoFit: true, confirmed: false, stockEnabled: DEFAULT_ENABLED_STOCK.slice(), customStock: [] });
  let setup = loadSetup();
  const changeListeners = [];

  function loadSetup() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && typeof saved === 'object') return { ...defaultSetup(), ...saved };
    } catch (error) { /* an unreadable saved setup just means defaults */ }
    return defaultSetup();
  }
  function saveSetup() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(setup)); } catch (error) { /* storage can be blocked; the setup then lasts for this visit */ } }
  function allStock(current = setup) {
    return [...WOOD_STOCK_CATALOG.map((entry) => ({ ...entry, label: describeStock(entry) })), ...current.customStock.map((entry) => ({ ...entry, label: describeStock(entry) }))];
  }
  function enabledStock(current = setup) {
    return allStock(current).filter((entry) => current.stockEnabled.includes(entry.id) || entry.custom);
  }

  /* ---------- Constraints on settings ---------- */
  const settingField = (key) => SETTINGS_SCHEMA.find((field) => field.key === key);
  function clampToSchema(key, value) {
    const field = settingField(key);
    if (!field) return value;
    return Math.min(field.max, Math.max(field.min, value));
  }

  /** Returns a copy of `settings` that the chosen build method can actually make. */
  function constrainSettings(settings) {
    const method = findMethod(setup.method);
    const result = { ...settings };
    const shapes = method.allowedShapes(setup);
    if (!shapes.includes(result.blockShape)) result.blockShape = shapes[0];
    const minimumPiece = method.minPieceWidthMm(setup);
    result.pegWidthMm = clampToSchema('pegWidthMm', Math.max(result.pegWidthMm, minimumPiece));
    return result;
  }

  /** Same object, smaller: every length scales together so the shadow keeps its shape. */
  function scaleSettings(settings, factor) {
    const scaled = { ...settings };
    for (const key of SCALED_SETTING_KEYS) scaled[key] = clampToSchema(key, Math.round(settings[key] * factor * 100) / 100);
    return scaled;
  }

  const plateWidthMm = (design) => (design.groundPlate ? 2 * design.groundPlate.radius : 2 * design.viewRadiusMm);

  /* ---------- Wood: snap pieces to stock ---------- */
  function polygonRadius(block) {
    return Math.max(...block.footprint.map(([x, y]) => Math.hypot(x - block.centerX, y - block.centerY)));
  }

  /** Re-seats a piece after its width or depth changed: the foot (where its shadow starts) stays put. */
  function reseatPiece(block, newWidth, newDepth, ledHeightMm, minHeightMm, maxHeightMm) {
    const footRadius = block.footRadius;
    const centerRadius = footRadius + newDepth / 2;
    block.width = newWidth; block.depth = newDepth;
    block.centerX = centerRadius * Math.cos(block.centerAngle); block.centerY = centerRadius * Math.sin(block.centerAngle);
    block.backRadius = footRadius + newDepth;
    if (block.shadowEnd > block.backRadius) {
      const keptReachHeight = ledHeightMm * (1 - block.backRadius / block.shadowEnd);
      block.height = Math.min(maxHeightMm, Math.max(minHeightMm, keptReachHeight));
    }
    block.height = Math.max(minHeightMm, Math.round(block.height / CUT_LENGTH_STEP_MM) * CUT_LENGTH_STEP_MM);
    setBlockFacing(block, block.facingAngle);
  }

  function chooseRoundStock(diameterWanted, stock) {
    const rods = stock.filter((entry) => entry.kind === 'round').sort((first, second) => first.a - second.a);
    if (!rods.length) return null;
    const fitting = rods.filter((rod) => rod.a <= diameterWanted * STOCK_FIT_TOLERANCE);
    return { stock: fitting.length ? fitting[fitting.length - 1] : rods[0], isOversize: !fitting.length };
  }
  function chooseRectStock(widthWanted, depthWanted, stock) {
    const options = [];
    for (const entry of stock.filter((candidate) => candidate.kind === 'rect')) {
      options.push({ stock: entry, width: entry.a, depth: entry.b });
      if (entry.a !== entry.b) options.push({ stock: entry, width: entry.b, depth: entry.a });
    }
    if (!options.length) return null;
    const fitting = options.filter((option) => option.width <= widthWanted * STOCK_FIT_TOLERANCE && option.depth <= depthWanted * STOCK_FIT_TOLERANCE);
    if (fitting.length) return { ...fitting.reduce((best, option) => (option.width * option.depth > best.width * best.depth ? option : best)), isOversize: false };
    return { ...options.reduce((best, option) => (option.width * option.depth < best.width * best.depth ? option : best)), isOversize: true };
  }

  /** Wood post-processor: snaps every piece of a standing-blocks design to the ticked stock. Mutates and returns the design. */
  function snapDesignToStock(design, currentSetup) {
    const stock = enabledStock(currentSetup);
    const settings = design.settings;
    let oversizeCount = 0;
    for (const block of design.blocks) {
      if (block.triangles) continue;                                           // free-form pieces cannot be cut from sticks
      let choice;
      if (block.shape === 'cylinder') {
        const picked = chooseRoundStock(block.width, stock);
        if (!picked) continue;
        choice = { stock: picked.stock, width: picked.stock.a, depth: picked.stock.a, isOversize: picked.isOversize };
      } else {
        choice = chooseRectStock(block.width, block.depth, stock);
        if (!choice) continue;
      }
      reseatPiece(block, choice.width, choice.depth, design.ledHeight, settings.minBlockHeightMm, settings.maxBlockHeightMm);
      block.stock = choice.stock;
      block.cutLengthMm = block.height;
      block.isOversizeForStock = choice.isOversize;
      if (choice.isOversize) oversizeCount++;
    }
    design.tallestBlock = Math.max(0, ...design.blocks.map((block) => block.height));
    design.thinnestBlock = Math.min(...design.blocks.map((block) => Math.min(block.width, block.depth)));
    design.oversizeForStockCount = oversizeCount;
    design.isSnappedToStock = true;
    return design;
  }

  /** Cut list for a wood design: how many pieces of each stock and length, and how much stick to buy. */
  function buildCutList(design) {
    const groups = new Map();
    for (const block of design.blocks) {
      if (!block.stock) continue;
      const key = `${block.stock.id}|${block.cutLengthMm}`;
      const group = groups.get(key) || { stock: block.stock, lengthMm: block.cutLengthMm, count: 0 };
      group.count++;
      groups.set(key, group);
    }
    const rows = Array.from(groups.values()).sort((first, second) => first.stock.id.localeCompare(second.stock.id) || first.lengthMm - second.lengthMm);
    const totals = new Map();
    for (const row of rows) totals.set(row.stock.id, { stock: row.stock, totalMm: (totals.get(row.stock.id) || { totalMm: 0 }).totalMm + row.count * (row.lengthMm + SAW_KERF_MM), pieces: ((totals.get(row.stock.id) || { pieces: 0 }).pieces) + row.count });
    return { rows, totals: Array.from(totals.values()) };
  }

  /* ---------- Install around the blocks engine's plan() ---------- */
  function installPlanWrapper() {
    const engine = standingBlocksEngine;
    if (engine.isBuildSetupWrapped) return;
    const originalPlan = engine.plan, originalPlanSteps = engine.planSteps;
    const finishDesign = (design) => {
      const method = findMethod(setup.method);
      return method.postProcessDesign ? method.postProcessDesign(design, setup) : design;
    };
    engine.plan = function planWithBuildSetup(settings, target, ledPosition) {
      return finishDesign(originalPlan.call(engine, constrainSettings(settings), target, ledPosition));
    };
    // The stepwise version (for SlicedRun) gets the same treatment, so both ways of planning agree.
    if (originalPlanSteps) {
      engine.planSteps = function* planStepsWithBuildSetup(settings, target, ledPosition) {
        return finishDesign(yield* originalPlanSteps.call(engine, constrainSettings(settings), target, ledPosition));
      };
    }
    engine.isBuildSetupWrapped = true;
  }

  /* ---------- Fit to the largest size ---------- */
  let fitAttempts = 0;
  /** If the base is wider than the limit, scale the object down and rebuild. Returns true when it started a rebuild. */
  function fitToSizeIfNeeded(design) {
    if (!setup.maxOverallMm || !setup.autoFit) { fitAttempts = 0; return false; }
    const plate = plateWidthMm(design);
    if (plate <= setup.maxOverallMm * 1.005) { fitAttempts = 0; return false; }
    if (fitAttempts >= MAX_FIT_ATTEMPTS) return false;
    fitAttempts++;
    const factor = (setup.maxOverallMm / plate) * FIT_SAFETY_FACTOR;
    UX.applySettingsPatch(scaleSettings(state.settings, factor), `Scaled to ${Math.round(factor * 100)} % to fit your ${setup.maxOverallMm} mm limit.`);
    return true;
  }

  /* ---------- Changing the setup ---------- */
  function update(patch, { rebuild = true } = {}) {
    setup = { ...setup, confirmed: true, ...patch };
    saveSetup();
    fitAttempts = 0;
    for (const listener of changeListeners) listener(setup);
    if (rebuild && typeof state !== 'undefined' && state.target) {
      state.settings = constrainSettings(state.settings);
      saveSettings(); renderSettingsForm(); renderSliders();
      scheduleRegenerate(0);
    }
    renderCard();
  }

  /* ---------- UI ---------- */
  let body = null;
  let isCardOpen = !setup.confirmed;       // open on first visit, then folded to one summary line until you press Change
  function renderCard() {
    if (!body) return;
    const method = findMethod(setup.method);
    const isWood = method.id === 'wood';
    const methodButtons = BUILD_METHODS.map((entry) => `<button type="button" data-method="${entry.id}" aria-pressed="${entry.id === method.id}">${entry.label}</button>`).join('');
    const printFields = `
      <div class="field-row">
        <label for="build-nozzle">Nozzle width<small>mm</small><input type="number" id="build-nozzle" min="0.2" max="1.2" step="0.1" value="${setup.nozzleMm}" inputmode="decimal"></label>
      </div>
      <div class="chips" role="group" aria-label="Printer sizes">${PRINTER_PRESETS.map((preset) => `<button type="button" class="chip" data-preset-size="${preset.sizeMm}" aria-pressed="${setup.maxOverallMm === preset.sizeMm}">${preset.label} mm</button>`).join('')}</div>`;
    const stockChips = allStock().map((entry) => {
      const checked = entry.custom || setup.stockEnabled.includes(entry.id);
      return `<label class="chip"><input type="checkbox" data-stock="${entry.id}" ${checked ? 'checked' : ''} ${entry.custom ? 'disabled' : ''}>${stockLabel(entry)} mm${entry.kind === 'round' ? ' rod' : ''}</label>`;
    }).join('');
    const woodFields = `
      <p class="build-note" style="margin-top:0">Tick the sticks you can buy. The generator only uses these.</p>
      <div class="chips" role="group" aria-label="Wood stock you can buy">${stockChips}</div>
      <div class="field-row"><label for="build-custom-stock">Add another size<small>round: 7, stick: 7x12 (mm)</small><input type="text" id="build-custom-stock" placeholder="7 or 7x12" style="width:130px" autocomplete="off"></label><button type="button" class="btn small" id="build-add-stock">Add</button></div>`;
    body.innerHTML = `
      <details class="build-details" ${isCardOpen ? 'open' : ''}>
      <summary><span class="build-summary">${escapeText(summaryText())}</span><span class="link-button" aria-hidden="true">Change</span></summary>
      <div class="seg" role="group" aria-label="How you will make it">${methodButtons}</div>
      ${isWood ? woodFields : printFields}
      <div class="field-row">
        <label for="build-max-size">Largest size allowed<small>base width in mm, 0 means no limit</small><input type="number" id="build-max-size" min="0" max="2000" step="5" value="${setup.maxOverallMm}" inputmode="numeric"></label>
        <label class="chip" for="build-autofit"><input type="checkbox" id="build-autofit" ${setup.autoFit ? 'checked' : ''}>Shrink to fit automatically</label>
      </div>
      <p class="build-note">${method.note}</p>
      <div class="btns" style="margin-top:8px"><button type="button" class="btn small" id="build-done">Done</button></div>
      </details>`;
  }
  const escapeText = (text) => String(text).replace(/[&<>"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[character]));
  /** One line that says what the object is being made for, shown when the card is folded. */
  function summaryText() {
    const method = findMethod(setup.method);
    const limit = setup.maxOverallMm ? `up to ${setup.maxOverallMm} mm wide` : 'no size limit';
    if (method.id === 'wood') return `Wood: ${enabledStock().length} stick sizes, ${limit}`;
    return `3D print: ${setup.nozzleMm} mm nozzle, ${limit}`;
  }

  function parseCustomStock(text) {
    const match = String(text).trim().toLowerCase().replace(',', '.').match(/^(\d+(?:\.\d+)?)(?:\s*[x×]\s*(\d+(?:\.\d+)?))?$/);
    if (!match) return null;
    const first = Number(match[1]), second = match[2] ? Number(match[2]) : null;
    if (!(first > 0) || first > 100 || (second !== null && (!(second > 0) || second > 100))) return null;
    return second === null ? { id: `custom-round-${first}`, kind: 'round', a: first, custom: true } : { id: `custom-rect-${first}x${second}`, kind: 'rect', a: first, b: second, custom: true };
  }

  function wireCard() {
    body.addEventListener('click', (event) => {
      const methodButton = event.target.closest('[data-method]');
      if (methodButton) return update({ method: methodButton.dataset.method });
      const presetButton = event.target.closest('[data-preset-size]');
      if (presetButton) return update({ maxOverallMm: Number(presetButton.dataset.presetSize) });
      if (event.target.id === 'build-done') { isCardOpen = false; setup = { ...setup, confirmed: true }; saveSetup(); return renderCard(); }
      if (event.target.id === 'build-add-stock') {
        const entry = parseCustomStock(document.getElementById('build-custom-stock').value);
        if (!entry || setup.customStock.some((existing) => existing.id === entry.id)) return;
        update({ customStock: [...setup.customStock, entry] });
      }
    });
    body.addEventListener('toggle', (event) => { if (event.target.classList && event.target.classList.contains('build-details')) isCardOpen = event.target.open; }, true);
    body.addEventListener('change', (event) => {
      const target = event.target;
      if (target.id === 'build-nozzle') return update({ nozzleMm: Math.min(1.2, Math.max(0.2, Number(target.value) || DEFAULT_NOZZLE_MM)) });
      if (target.id === 'build-max-size') return update({ maxOverallMm: Math.max(0, Number(target.value) || 0) });
      if (target.id === 'build-autofit') return update({ autoFit: target.checked });
      if (target.dataset.stock) {
        const enabled = new Set(setup.stockEnabled);
        if (target.checked) enabled.add(target.dataset.stock); else enabled.delete(target.dataset.stock);
        update({ stockEnabled: Array.from(enabled) });
      }
    });
    body.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target.id === 'build-custom-stock') { event.preventDefault(); document.getElementById('build-add-stock').click(); } });
  }

  window.BuildSetup = {
    get: () => setup,
    methods: BUILD_METHODS,
    method: () => findMethod(setup.method),
    update,
    onChange(listener) { changeListeners.push(listener); },
    constrainSettings,
    scaleSettings,
    plateWidthMm,
    buildCutList,
    enabledStock: () => enabledStock(),
    fitToSizeIfNeeded,
    maxOverallMm: () => setup.maxOverallMm,
    minPieceWidthMm: () => findMethod(setup.method).minPieceWidthMm(setup),
    stockLabel,
    /** A stable text key for the setup, used to know when cached previews are stale. */
    cacheKey: () => JSON.stringify([setup.method, setup.nozzleMm, setup.maxOverallMm, setup.stockEnabled, setup.customStock.map((entry) => entry.id)]),
  };

  function start() {
    if (typeof standingBlocksEngine === 'undefined' || typeof UX === 'undefined') return;
    installPlanWrapper();
    body = UX.panel('buildSetupCard', 'How will you make it?', 'This decides which pieces are possible, so everything below stays makeable.');
    renderCard();
    wireCard();
    UX.onDesign((design, isFullResult) => { if (isFullResult) fitToSizeIfNeeded(design); });
    if (typeof state !== 'undefined' && state.settings) { state.settings = constrainSettings(state.settings); }
  }
  start();
})();
