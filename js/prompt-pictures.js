/* "Describe both pictures": the person types what the blocks should look like with the lamp off and what the
 * shadow should show; Claude draws both as simple SVG silhouettes, which are cleaned and turned into masks.
 *
 * Only works where the page can ask Claude (the artifact "sample" capability); everywhere else the page hides
 * the feature and the built-in pairs, face builder and picture uploads still work.
 * Claude's SVG is untrusted text: it is parsed, reduced to a short list of harmless shapes and attributes,
 * and drawn through an <img>, which never runs scripts. */
'use strict';

const PROMPT_SVG_ALLOWED_ELEMENTS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'polygon', 'polyline', 'line']);
const PROMPT_SVG_ALLOWED_ATTRIBUTES = new Set(['viewBox', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'points', 'transform',
  'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'x1', 'y1', 'x2', 'y2', 'fill-rule', 'opacity']);
const PROMPT_SVG_COLOUR_PROPERTIES = ['fill', 'stroke', 'stroke-width'];   // read from a style="..." too, which is otherwise dropped
const PROMPT_SVG_ROOT_LAYOUT_ATTRIBUTES = ['x', 'y', 'width', 'height'];    // set by this page, never by the answer
const PROMPT_SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const PROMPT_MAX_PROMPT_CHARS = 300;
const PROMPT_MAX_SVG_CHARS = 60000;
const PROMPT_MIN_LOOK_INSIDE_SHARE_WARNING = 0.9;
const PROMPT_MIN_LOOK_INSIDE_SHARE = 0.5;        // with less of it inside the shadow, trimming leaves a stump
const PROMPT_MAX_SHADOW_SHARE = 0.92;            // a shadow this big has no outline left
const PROMPT_MAX_LOOK_SHARE_OF_SHADOW = 0.9;     // a look this big leaves no room for the lamp
const PROMPT_MAX_QUOTED_CHARS = 200;
const PROMPT_TIMEOUT_MS = 180000;

/** The instructions sent to Claude. The person's two descriptions are data inside it. */
function buildPicturePrompt(shadowDescription, lookDescription) {
  return [
    'You draw two simple black-and-white pictures as SVG for a shadow-art tool.',
    'A small lamp hangs above wooden blocks standing on a table. Switched on, the blocks throw the SHADOW picture on the table.',
    'Switched off, the blocks themselves form the LOOK picture seen from above. Blocks can only stand inside the dark part of the shadow picture,',
    'so the LOOK must sit completely inside the SHADOW picture, with at least 30 units of margin to its edge.',
    '',
    `SHADOW picture (what the shadow shows): ${shadowDescription}`,
    `LOOK picture (what the blocks look like): ${lookDescription}`,
    '',
    'Rules for both SVGs:',
    '- viewBox="0 0 1200 800"; shapes centred and as big as sensible.',
    '- Bold, simple silhouettes. Solid black (#000) shapes on a transparent background. Use white (#fff) only for small cut-outs such as eyes.',
    '- Every detail at least 30 units wide: thin lines get lost because the blocks are chunky. Prefer filled shapes to outlines.',
    '- Allowed elements: path, circle, ellipse, rect, polygon, polyline, line, g. No text, gradients, filters, images, masks, clip paths, use, style or script.',
    '- The SHADOW should be one big solid shape (or a few) covering roughly 30 to 70 percent of the canvas.',
    '',
    'Answer with exactly two blocks and nothing else:',
    '<shadow><svg ...>...</svg></shadow>',
    '<look><svg ...>...</svg></look>',
  ].join('\n');
}

/** Pulls the two SVG texts out of Claude's answer; returns { shadowSvg, lookSvg } (either may be null). */
function extractPictureSvgs(answerText) {
  const pick = (tag) => { const match = new RegExp(`<${tag}>[\\s\\S]*?(<svg[\\s\\S]*</svg>)[\\s\\S]*?</${tag}>`, 'i').exec(answerText); return match ? match[1] : null; };
  return { shadowSvg: pick('shadow'), lookSvg: pick('look') };
}

/** Reduces untrusted SVG text to harmless shapes. Returns a clean SVG string sized 1200 x 800, or null when it cannot be read. */
function sanitizeSvg(svgText) {
  if (!svgText || svgText.length > PROMPT_MAX_SVG_CHARS) return null;
  const namespacedText = /^<svg[^>]*\sxmlns=/i.test(svgText) ? svgText : svgText.replace(/^<svg/i, `<svg xmlns="${PROMPT_SVG_NAMESPACE}"`);
  const document_ = new DOMParser().parseFromString(namespacedText, 'image/svg+xml');
  const root = document_.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg' || document_.querySelector('parsererror')) return null;
  const cleanAttributes = (element) => {
    for (const property of PROMPT_SVG_COLOUR_PROPERTIES) {
      const value = element.style && element.style.getPropertyValue(property);
      if (value) element.setAttribute(property, value);
    }
    for (const attribute of [...element.attributes]) {
      const value = attribute.value.toLowerCase();
      if (!PROMPT_SVG_ALLOWED_ATTRIBUTES.has(attribute.name) || value.includes('url(') || value.includes('javascript') || value.includes('data:')) element.removeAttribute(attribute.name);
    }
  };
  const clean = (element) => {
    for (const child of [...element.children]) {
      if (!PROMPT_SVG_ALLOWED_ELEMENTS.has(child.localName)) { child.remove(); continue; }
      cleanAttributes(child);
      clean(child);
    }
  };
  cleanAttributes(root);
  clean(root);
  for (const name of PROMPT_SVG_ROOT_LAYOUT_ATTRIBUTES) root.removeAttribute(name);
  if (!root.hasAttribute('viewBox')) root.setAttribute('viewBox', `0 0 ${TEST_PICTURE_WIDTH} ${TEST_PICTURE_HEIGHT}`);
  root.setAttribute('width', String(TEST_PICTURE_WIDTH)); root.setAttribute('height', String(TEST_PICTURE_HEIGHT));
  return new XMLSerializer().serializeToString(root);
}

/** Draws clean SVG text onto a white 1200 x 800 canvas (black on white). Rejects when the browser cannot read it. */
function rasterizeSvg(cleanSvgText) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([cleanSvgText], { type: 'image/svg+xml' }));
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = TEST_PICTURE_WIDTH; canvas.height = TEST_PICTURE_HEIGHT;
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas);
    };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('The drawing could not be read as a picture.')); };
    image.src = url;
  });
}

/** Why an answer without two readable drawings failed, in words for the person. */
function describeUnusableAnswer({ text, truncated }) {
  const words = (text || '').trim();
  if (truncated) return 'The answer was cut off. Try simpler descriptions.';
  if (!words) return 'Claude sent an empty answer. Try again.';
  if (!/<svg/i.test(words)) return `Claude answered in words instead of drawing: "${words.length > PROMPT_MAX_QUOTED_CHARS ? `${words.slice(0, PROMPT_MAX_QUOTED_CHARS)}…` : words}"`;
  return 'Claude did not return two usable drawings. Try again or describe them more simply.';
}

/** Throws an Error for the person when the two drawings cannot make a hidden pair. `fit` comes from measureLookFit. */
function rejectUnusableDrawings(fit) {
  if (fit.shadowShare < CUSTOM_MIN_SHADOW_SHARE) throw new Error('The shadow drawing came out nearly empty. Try again.');
  if (fit.shadowShare > PROMPT_MAX_SHADOW_SHARE) throw new Error('The shadow drawing fills nearly the whole picture, so it has no shape. Try again, or describe a clearer shape for the shadow.');
  if (fit.lookShare < CUSTOM_MIN_LOOK_SHARE) throw new Error('The hidden-picture drawing came out nearly empty. Try again.');
  if (fit.lookInsideShare < PROMPT_MIN_LOOK_INSIDE_SHARE) throw new Error(`Only ${formatPercent(fit.lookInsideShare)} of the hidden picture fits inside the shadow. Try again, or describe a bigger shadow.`);
  if (fit.lookShare * fit.lookInsideShare > PROMPT_MAX_LOOK_SHARE_OF_SHADOW * fit.shadowShare) throw new Error('The hidden picture fills the whole shadow, so there is no room for the lamp. Describe two different pictures, the shadow bigger than the hidden one.');
}

/**
 * Asks Claude for both pictures and builds a pair from them. `sample` is the artifact's ask-Claude function.
 * Resolves { pair, fit, rawFit (before trimming), wasTrimmed, strokeMm, lampClearanceRatio, shadowCanvas, lookCanvas }; rejects with an Error whose message is for the person.
 */
async function generatePairFromPrompts(sample, shadowDescription, lookDescription, abortSignal) {
  const prompt = buildPicturePrompt(shadowDescription.slice(0, PROMPT_MAX_PROMPT_CHARS), lookDescription.slice(0, PROMPT_MAX_PROMPT_CHARS));
  let answer;
  try { answer = await sample(prompt, { cache: false, signal: abortSignal, modelTier: 'default' }); }
  catch (error) {
    if (abortSignal && abortSignal.aborted) throw new Error('Claude took too long. Try again.');
    if (error && error.code === 'rate_limited') throw new Error('Too many requests just now. Wait a minute and try again.');
    if (error && error.code === 'not_granted') throw new Error('This page may not ask Claude here.');
    throw new Error((error && error.message) || 'Claude could not answer. Try again.');
  }
  const { shadowSvg, lookSvg } = extractPictureSvgs(answer.text || '');
  const cleanShadow = sanitizeSvg(shadowSvg), cleanLook = sanitizeSvg(lookSvg);
  if (!cleanShadow || !cleanLook) throw new Error(describeUnusableAnswer(answer));
  const [shadowCanvas, rawLookCanvas] = await Promise.all([rasterizeSvg(cleanShadow), rasterizeSvg(cleanLook)]);
  const drawShadow = canvasDrawFunction(shadowCanvas);
  const fit = measureLookFit(drawShadow, canvasDrawFunction(rawLookCanvas));
  rejectUnusableDrawings(fit);
  const lookCanvas = intersectInk(rawLookCanvas, shadowCanvas);     // blocks can only stand where the shadow is dark: trim the rest
  const built = buildCustomPair({ name: `${lookDescription.slice(0, 40)} → ${shadowDescription.slice(0, 40)}`, drawShadow, drawLook: canvasDrawFunction(lookCanvas) });
  return { ...built, rawFit: fit, shadowCanvas, lookCanvas, wasTrimmed: fit.lookInsideShare < PROMPT_MIN_LOOK_INSIDE_SHARE_WARNING };
}
