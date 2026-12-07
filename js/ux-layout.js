/* UX layout layer: builds the panel that holds the build setup, the effect dials and the makeability card,
 * folds the older controls under "Advanced", and applies the accessibility and phone fixes that need script.
 * It talks to app.js only through its globals (state, elements, setView, ...) and wraps renderStats and
 * renderSliders so other modules can react to a finished design. Nothing in app.js has to change.
 *
 * Other modules use:
 *   UX.onDesign(listener)      called with (design, isFullResult) after every plan the app renders
 *   UX.panel(id, title)        returns the container for a card, creating it in the effect panel
 *   UX.applySettingsPatch(patch, statusMessage)   change settings the way a preset does
 */
(function () {
  'use strict';

  const MEDIA_WIDE_LANDSCAPE = '(min-width:1100px) and (min-aspect-ratio:1/1)';
  const SUMMARY_ANNOUNCE_DELAY_MS = 800;
  const DOCK_OFFSET_GAP_PX = 8;
  /** Page sections that belong to the old, fully manual screen. They move behind "Advanced settings". */
  const ADVANCED_SELECTORS = ['.main', 'section[aria-label="Suggested versions"]', 'details[aria-label="Try settings on all test pictures"]', 'details[aria-label="Self-learning"]', 'section[aria-label="Result summary"]'];
  const BELOW_SELECTOR = '.below';

  const designListeners = [];
  const UX = window.UX = {
    onDesign(listener) { designListeners.push(listener); },
    panel,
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
    const card = document.createElement('section');
    card.className = 'ux-card';
    card.id = id;
    card.setAttribute('aria-labelledby', `${id}-title`);
    card.innerHTML = `<h2 id="${id}-title">${title}</h2>${lede ? `<p class="lede">${lede}</p>` : ''}<div class="ux-body"></div>`;
    getEffectPanel().appendChild(card);
    return card.querySelector('.ux-body');
  }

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
    const below = document.querySelector(BELOW_SELECTOR);
    if (below) getEffectPanel().after(below);
    const hiddenShapes = document.getElementById('hiddenShapes');          // the hidden-shape mode keeps its own card, right under the object
    if (hiddenShapes && below) below.after(hiddenShapes);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn advanced-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.innerHTML = '<span><b>Advanced settings</b><br><small>All sliders, suggested versions, learning and test pictures</small></span><span aria-hidden="true">▾</span>';
    toggle.addEventListener('click', () => {
      const open = document.body.classList.toggle('show-advanced');
      toggle.setAttribute('aria-expanded', String(open));
      toggle.lastElementChild.textContent = open ? '▴' : '▾';
    });
    (document.getElementById('hiddenShapes') || below || getEffectPanel()).after(toggle);
    UX.advancedToggle = toggle;
  }

  /* ---------- Hooks on app.js ---------- */
  function wrapGlobal(name, afterCall) {
    const original = window[name];
    if (typeof original !== 'function') return;
    window[name] = function (...args) { const result = original.apply(this, args); try { afterCall(args, result); } catch (error) { console.error(`UX hook after ${name} failed`, error); } return result; };
  }
  function installHooks() {
    wrapGlobal('renderStats', ([design]) => {
      if (!design) return;
      const isFullResult = Boolean(state.triangles);
      for (const listener of designListeners) listener(design, isFullResult);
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
    if (typeof state === 'undefined' || !document.querySelector('.main')) return;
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
