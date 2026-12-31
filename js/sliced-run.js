/* Runs long calculations without freezing the page.
 *
 * A long calculation is written as a generator function: it does its work and every so often `yield`s a progress
 * report { progress: 0..1, label? }. Its `return` value is the result.
 *   SlicedRun.runToCompletion(generator)         runs it to the end at once (the old, blocking way), returns the result
 *   SlicedRun.runInSlices(generator, options)    runs it in short slices between browser turns; resolves with the result,
 *                                                or null if cancelled. Options: { sliceMs, onProgress(report), isCancelled(), stats }
 *                                                `stats` (an object you pass) gets `workMs`: time spent calculating, without the pauses
 * One global, `SlicedRun`, so its names cannot clash with other files. */
(function (root) {
  'use strict';

  const DEFAULT_SLICE_MS = 20;     // work per slice: well under one 60 Hz frame plus slack, so the page keeps responding

  function runToCompletion(generator) {
    let step = generator.next();
    while (!step.done) step = generator.next();
    return step.value;
  }

  const addWork = (stats, sliceStarted) => { if (stats) stats.workMs = (stats.workMs || 0) + performance.now() - sliceStarted; };

  function runInSlices(generator, { sliceMs = DEFAULT_SLICE_MS, onProgress = () => {}, isCancelled = () => false, stats = null } = {}) {
    return new Promise((resolve, reject) => {
      const work = () => {
        try {
          const sliceStarted = performance.now();
          let lastReport = null;
          while (performance.now() - sliceStarted < sliceMs) {
            if (isCancelled()) { addWork(stats, sliceStarted); resolve(null); return; }
            const step = generator.next();
            if (step.done) { addWork(stats, sliceStarted); resolve(step.value); return; }
            lastReport = step.value;
          }
          addWork(stats, sliceStarted);
          if (lastReport) onProgress(lastReport);
          setTimeout(work, 0);
        } catch (error) { reject(error); }
      };
      work();
    });
  }

  const api = { runToCompletion, runInSlices };
  root.SlicedRun = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
