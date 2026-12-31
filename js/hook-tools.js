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
