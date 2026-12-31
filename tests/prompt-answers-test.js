/* "Describe both pictures": checks how the page reads Claude's answer, without asking Claude.
 * Good answers are real ones, saved in tests/fixtures/claude-drawings.json; the bad ones are made up. Every bad answer must end in a
 * message that tells the person what went wrong. Usage: node tests/prompt-answers-test.js   (env as in tests/test-helpers.js) */
'use strict';
const { openPage, pct } = require('./test-helpers');
const REAL_ANSWERS = require('./fixtures/claude-drawings.json');

const svg = (content, attributes = '') => `<svg viewBox="0 0 1200 800" ${attributes}>${content}</svg>`;
const answer = (shadow, look) => `<shadow>${shadow}</shadow>\n<look>${look}</look>`;
const DISC = svg('<circle cx="600" cy="400" r="330"/>'), SMALL_DISC = svg('<circle cx="600" cy="300" r="120"/>');
const RING_SHARE_MAX = 0.03;          // a ring or a disc with a cut-out covers less than this; a filled one covers more

/** Each case: the answer (or a function that acts as `sample`) and the message it must end in, or `isOk` for a usable answer. */
const CASES = [
  ...REAL_ANSWERS.map(({ shadow, look, answer: text }) => ({ name: `real: ${look} in ${shadow}`, text, isOk: (result) => result.inside > 0.98 && result.clearance >= 1 })),
  { name: 'drawings in code fences', text: answer('```svg\n' + DISC + '\n```', 'Here it is:\n```xml\n<?xml version="1.0"?>\n' + SMALL_DISC + '\n```'), isOk: () => true },
  { name: 'white cut-out given as style', text: answer(DISC, svg('<circle cx="600" cy="300" r="120"/><circle style="fill:#fff" cx="600" cy="300" r="90"/>')), isOk: (result) => result.look < RING_SHARE_MAX },
  { name: 'colours set on the svg element', text: answer(DISC, svg('<circle cx="600" cy="300" r="110"/>', 'fill="none" stroke="#000" stroke-width="30"')), isOk: (result) => result.look < RING_SHARE_MAX },
  { name: 'scripts and links are removed', text: answer(DISC, svg('<script>alert(1)</script><circle cx="600" cy="300" r="120" onclick="alert(1)" fill="url(http://example.com/x)" style="fill:url(http://example.com/x)"/>')), isOk: (result) => !/script|onclick|example/.test(result.cleanLook) },
  { name: 'Claude declines', text: 'I would rather not draw that person. Could you describe something else?', message: /answered in words.*rather not draw that person/ },
  { name: 'empty answer', text: '', message: /empty answer/ },
  { name: 'cut off answer', text: '<shadow><svg viewBox="0 0 1200 800"><path d="M600', isTruncated: true, message: /cut off/ },
  { name: 'only one drawing', text: `<shadow>${DISC}</shadow>`, message: /two usable drawings/ },
  { name: 'broken drawing', text: answer(DISC, '<svg viewBox="0 0 1200 800"><circle cx="600"</svg>'), message: /two usable drawings/ },
  { name: 'empty shadow', text: answer(svg(''), SMALL_DISC), message: /shadow drawing came out nearly empty/ },
  { name: 'shadow fills the picture', text: answer(svg('<rect width="1200" height="800"/>'), SMALL_DISC), message: /shadow drawing fills nearly the whole picture/ },
  { name: 'empty hidden picture', text: answer(DISC, svg('')), message: /hidden-picture drawing came out nearly empty/ },
  { name: 'hidden picture beside the shadow', text: answer(svg('<circle cx="300" cy="400" r="250"/>'), svg('<circle cx="600" cy="400" r="200"/>')), message: /Only \d+ % of the hidden picture fits/ },
  { name: 'both drawings the same', text: answer(DISC, DISC), message: /no room for the lamp/ },
  { name: 'too many requests', failure: { code: 'rate_limited' }, message: /Wait a minute/ },
  { name: 'not allowed', failure: { code: 'not_granted' }, message: /may not ask Claude/ },
  { name: 'no answer in time', failure: { code: 'aborted' }, isTimedOut: true, message: /took too long/ },
];

(async () => {
  const { browser, page, pageErrors } = await openPage();
  let failures = 0;
  for (const testCase of CASES) {
    const result = await page.evaluate(async ({ text, isTruncated, failure, isTimedOut }) => {
      const sample = async () => { if (failure) throw Object.assign(new Error('raw text'), failure); return { text, truncated: Boolean(isTruncated) }; };
      try {
        const built = await generatePairFromPrompts(sample, 'shadow', 'look', isTimedOut ? AbortSignal.abort() : undefined);
        return { inside: built.rawFit.lookInsideShare, look: built.rawFit.lookShare, clearance: built.lampClearanceRatio, cleanLook: sanitizeSvg(extractPictureSvgs(text).lookSvg) };
      } catch (error) { return { message: error.message }; }
    }, { text: testCase.text, isTruncated: testCase.isTruncated, failure: testCase.failure, isTimedOut: testCase.isTimedOut });
    const isPass = testCase.message ? testCase.message.test(result.message || '') : !result.message && testCase.isOk(result);
    if (!isPass) failures++;
    console.log(`${isPass ? 'PASS' : 'FAIL'}  ${testCase.name}: ${result.message || `usable, ${pct(result.inside).trim()} of the hidden picture inside the shadow`}`);
  }
  if (pageErrors.length) { failures++; console.log('Page errors:', pageErrors); }
  await browser.close();
  process.exit(failures ? 1 : 0);
})();
