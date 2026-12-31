/* Small helper for the add-on files (UX layer, lamp spot, ...) that extend app.js without editing it. */
'use strict';

/**
 * Replaces the global function `name` with a version that calls the original, then `afterCall(args, result)`.
 * A failing `afterCall` is logged and never breaks the original function. Does nothing if the function is missing.
 */
function wrapGlobal(name, afterCall) {
  const original = window[name];
  if (typeof original !== 'function') { console.warn(`wrapGlobal: ${name} is not a function, hook skipped`); return; }
  window[name] = function (...args) {
    const result = original.apply(this, args);
    try { afterCall(args, result); } catch (error) { console.error(`Hook after ${name} failed`, error); }
    return result;
  };
}

/* ---------- Work that only matters while its part of the page is on screen ---------- */
const waitingWork = new Map();   // work function -> selector of the element that shows its result

/** Runs `work` now if the element is shown; inside a closed fold or another mode it waits for `runWaitingWork`, and only the last request counts. */
function whenShown(selector, work) {
  const element = document.querySelector(selector);
  waitingWork.delete(work);
  if (element && element.checkVisibility && !element.checkVisibility()) waitingWork.set(work, selector);
  else work();
}
/** Called whenever a part of the page may have appeared: a fold opened, the mode or the Advanced switch changed. */
function runWaitingWork() { for (const [work, selector] of [...waitingWork]) whenShown(selector, work); }
document.addEventListener('toggle', runWaitingWork, true);

/** Makes the global function `name` (called without arguments) wait until `selector` is shown. */
function deferWhileHidden(name, selector) {
  const original = window[name];
  if (typeof original !== 'function') { console.warn(`deferWhileHidden: ${name} is not a function, hook skipped`); return; }
  const work = () => original();
  window[name] = () => whenShown(selector, work);
}
