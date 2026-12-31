/* UX layout layer: builds the panel that holds the build setup, the effect dials and the makeability card,
 * folds the older controls under "Advanced", and applies the accessibility and phone fixes that need script.
 * It talks to app.js only through its globals (state, elements, setView, ...) and wraps renderStats and
 * renderSliders so other modules can react to a finished design. Nothing in app.js has to change.
 *
 * Other modules use:
 *   UX.onDesign(listener)      called with (design, isFullResult) after every plan the app renders
 *   UX.panel(id, title)        returns the container for a card, creating it in the effect panel
 *   UX.setFoldedNote(id, text) the one-line summary shown in the card's title row
 *   UX.applySettingsPatch(patch, statusMessage)   change settings the way a preset does
 */
(function () {
  'use strict';

  const MEDIA_WIDE_LANDSCAPE = '(min-width:1100px) and (min-aspect-ratio:1/1)';
  const SUMMARY_ANNOUNCE_DELAY_MS = 800;
  const DOCK_OFFSET_GAP_PX = 8;
  /** Page sections that belong to the old, fully manual screen. They move behind "Advanced settings". */
  const ADVANCED_SELECTORS = ['.main', 'section[aria-label="Suggested versions"]', 'details[aria-label="Try settings on all test pictures"]', 'details[aria-label="Self-learning"]', 'section[aria-label="Result summary"]'];
  /** Cards that share this <details> name fold each other: the browser keeps only one of them open. */
  const PAGE_STEP_GROUP = 'page-step';

  const designListeners = [];
  const UX = window.UX = {
    onDesign(listener) { designListeners.push(listener); },
    panel,
    setFoldedNote,
    applySettingsPatch,
    isAdvancedOpen: () => document.body.classList.contains('show-advanced'),
  };

  /* ---------- Panel and cards ---------- */
  let effectPanel = null;
  function getEffectPanel() {
    if (effectPanel) return effectPanel;
    effectPanel = document.createElement('div');
    effectPanel.id = 'effectPanel';
    effectPanel.setAttribute('aria-label', 'Build the object');
    const anchor = document.querySelector('.main');
    anchor.parentNode.insertBefore(effectPanel, anchor);
    return effectPanel;
  }
  function panel(id, title, lede) {
    const existing = document.getElementById(id);
    if (existing) return existing;
    const card = document.createElement('details');
    card.className = 'ux-card page-step';
    card.id = id;
    card.name = PAGE_STEP_GROUP;
    card.innerHTML = `<summary><h2 id="${id}-title">${title}</h2><span class="step-note"></span></summary>${lede ? `<p class="lede">${lede}</p>` : ''}<div class="ux-body"></div>`;
    getEffectPanel().appendChild(card);
    return card.querySelector('.ux-body');
  }

  /** The short line next to a card's title that says how things stand while the card is folded. */
  function setFoldedNote(id, text) { document.querySelector(`#${id} .step-note`).textContent = text; }

  /** Changes settings the same way applyPreset does, so undo, the sliders and the preview all follow. */
  function applySettingsPatch(patch, statusMessage) {
    state.settings = { ...state.settings, ...patch };
    saveSettings();
    if (typeof clearActivePreset === 'function') clearActivePreset();
    renderSettingsForm();
    renderSliders();
    setView('shadow');
    if (statusMessage) setStatus(statusMessage);
    scheduleRegenerate(0);
  }

  /* ---------- Advanced fold ---------- */
  function foldOldControls() {
    for (const selector of ADVANCED_SELECTORS) for (const element of document.querySelectorAll(selector)) element.classList.add('adv-only');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn advanced-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.innerHTML = '<span><b>Advanced settings</b><br><small>All sliders, suggested versions, learning and test pictures</small></span><span aria-hidden="true">▾</span>';
    toggle.addEventListener('click', () => {
      const open = document.body.classList.toggle('show-advanced');
      toggle.setAttribute('aria-expanded', String(open));
      toggle.lastElementChild.textContent = open ? '▴' : '▾';
      runWaitingWork();
    });
    getEffectPanel().after(toggle);
    UX.advancedToggle = toggle;
  }

  /* ---------- Hooks on app.js ---------- */
  // wrapGlobal comes from js/hook-tools.js (shared with the other add-on files).
  function installHooks() {
    wrapGlobal('renderStats', ([design]) => {
      if (!design) return;
      const isFullResult = Boolean(state.triangles);
      for (const listener of designListeners) {
        try { listener(design, isFullResult); } catch (error) { console.error('UX: a design listener failed, the others still run', error); }
      }
      announceSummarySoon();
    });
    wrapGlobal('renderSliders', nameSliders);
  }

  /* ---------- Accessibility: slider names, one calm live sentence ---------- */
  /** Sliders sit inside a label that also holds an <output>, which steals the label. Name each one explicitly. */
  function nameSliders() {
    for (const label of document.querySelectorAll('.slider')) {
      const input = label.querySelector('input[type=range]');
      const text = label.querySelector('span');
      if (!input || !text) continue;
      const name = Array.from(text.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(' ').trim() || (text.firstChild && text.firstChild.textContent.trim());
      if (name) input.setAttribute('aria-label', name);
      const output = label.querySelector('output');
      if (output) input.setAttribute('aria-valuetext', output.textContent);
    }
  }
  function refreshSliderValueText() {
    for (const label of document.querySelectorAll('.slider')) {
      const input = label.querySelector('input[type=range]'), output = label.querySelector('output');
      if (input && output) input.setAttribute('aria-valuetext', output.textContent);
    }
  }
  let summaryTimer = 0;
  function announceSummarySoon() {
    clearTimeout(summaryTimer);
    summaryTimer = setTimeout(() => {
      const target = document.getElementById('liveSummary');
      const comparison = state.lastComparison;
      if (!target || !comparison || !state.design) return;
      const percent = (fraction) => Math.round(fraction * 100);
      target.textContent = `Predicted shadow: ${percent(comparison.match)} percent match, ${percent(comparison.missing)} percent missing, ${percent(comparison.extra)} percent stray.`;
    }, SUMMARY_ANNOUNCE_DELAY_MS);
  }

  /* ---------- Phone: three main views, the rest under a "more" button ---------- */
  function addMoreViewsButton() {
    const tabs = document.querySelector('.preview-dock .tabs');
    if (!tabs) return;
    tabs.setAttribute('aria-label', 'What to show');
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'tabs-more';
    more.textContent = 'More views';
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', () => { const open = tabs.classList.toggle('more-open'); more.setAttribute('aria-expanded', String(open)); more.textContent = open ? 'Fewer views' : 'More views'; });
    const match = tabs.querySelector('.dock-match');
    tabs.insertBefore(more, match);
  }

  /* ---------- Pinned preview: keep focused fields from hiding under it ---------- */
  function trackDockHeight() {
    const dock = document.getElementById('previewDock');
    if (!dock || typeof ResizeObserver === 'undefined') return;
    const wide = window.matchMedia(MEDIA_WIDE_LANDSCAPE);
    const update = () => document.documentElement.style.setProperty('--dock-offset', wide.matches ? '0px' : `${Math.round(dock.getBoundingClientRect().height + DOCK_OFFSET_GAP_PX)}px`);
    new ResizeObserver(update).observe(dock);
    wide.addEventListener('change', update);
    update();
  }

  /* ---------- Open on the simulated shadow ---------- */
  let lastTargetShown = null;
  /** The predicted shadow is the main thing, so every new picture opens on it. */
  function showSimulatedForNewPicture(design, isFullResult) {
    if (!isFullResult || !state.target || state.target === lastTargetShown) return;
    lastTargetShown = state.target;
    if (state.view !== 'shadow') setView('shadow');
  }

  /* ---------- Start ---------- */
  function start() {
    if (typeof state === 'undefined' || !document.querySelector('.main')) { console.warn('UX layout: app.js or the page markup is missing, layer not started'); return; }
    getEffectPanel();
    foldOldControls();
    addMoreViewsButton();
    trackDockHeight();
    const live = document.createElement('p');
    live.id = 'liveSummary'; live.className = 'sr-only'; live.setAttribute('role', 'status');
    document.body.appendChild(live);
    const dockMatch = document.getElementById('dockMatch');
    if (dockMatch) dockMatch.setAttribute('aria-live', 'off');
    document.getElementById('sliders').addEventListener('input', refreshSliderValueText);
    installHooks();
    UX.onDesign(showSimulatedForNewPicture);
    nameSliders();
  }
  start();
})();
