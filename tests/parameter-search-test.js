/* Unit test of js/parameter-search.js without a browser: both strategies find the peak of a simple score. */
'use strict';
const { PARAMETER_SEARCH_STRATEGIES, runParameterSearch, SEARCH_EFFORT } = require('../js/parameter-search.js');
const GENES = [{ name: 'x', min: 0, max: 100, start: 50 }, { name: 'y', min: 0, max: 100, start: 50 }];
const PEAK = [80, 20];
const score = ({ vector }) => -Math.hypot(vector[0] - PEAK[0], vector[1] - PEAK[1]) / 100;
(async () => {
  let failures = 0;
  for (const strategy of PARAMETER_SEARCH_STRATEGIES) {
    let requests = 0;
    const search = strategy.createSearch({ genes: GENES });
    const result = await runParameterSearch(search, (request) => { requests++; return score(request); }, { pauseMs: 0 });
    const distance = Math.hypot(result.vector[0] - PEAK[0], result.vector[1] - PEAK[1]);
    const ok = result.gain > 0 && distance < 15 && result.startScore === score({ vector: [50, 50] });
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${strategy.id}: ${requests} requests, best ${result.vector.map((v) => v.toFixed(0))}, gain ${result.gain.toFixed(2)}`);
  }
  // A throwing score counts as a failure score and must not stop the search.
  const search = PARAMETER_SEARCH_STRATEGIES[0].createSearch({ genes: GENES });
  const result = await runParameterSearch(search, ({ vector }) => { if (vector[0] < 30) throw new Error('breaks'); return score({ vector }); }, { pauseMs: 0 });
  const survived = result.score > -1;
  if (!survived) failures++;
  console.log(`${survived ? 'PASS' : 'FAIL'} survives a score that throws`);
  // Cancelling resolves with null.
  const cancelled = await runParameterSearch(PARAMETER_SEARCH_STRATEGIES[1].createSearch({ genes: GENES }), score, { pauseMs: 0, isCancelled: () => true });
  if (cancelled !== null) failures++;
  console.log(`${cancelled === null ? 'PASS' : 'FAIL'} cancel gives null`);
  process.exit(failures ? 1 : 0);
})();
