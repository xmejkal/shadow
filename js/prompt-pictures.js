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
const PROMPT_SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const PROMPT_MAX_PROMPT_CHARS = 300;
const PROMPT_MAX_SVG_CHARS = 60000;
const PROMPT_MIN_LOOK_INSIDE_SHARE_WARNING = 0.9;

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
  const pick = (tag) => { const match = new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`, 'i').exec(answerText); return match ? match[1] : null; };
  return { shadowSvg: pick('shadow'), lookSvg: pick('look') };
}

/** Reduces untrusted SVG text to harmless shapes. Returns a clean SVG string sized 1200 x 800, or null when it cannot be read. */
function sanitizeSvg(svgText) {
  if (!svgText || svgText.length > PROMPT_MAX_SVG_CHARS) return null;
  const document_ = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const root = document_.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg' || document_.querySelector('parsererror')) return null;
  const clean = (element) => {
    for (const child of [...element.children]) {
      if (!PROMPT_SVG_ALLOWED_ELEMENTS.has(child.localName)) { child.remove(); continue; }
      for (const attribute of [...child.attributes]) {
        const value = attribute.value.toLowerCase();
        if (!PROMPT_SVG_ALLOWED_ATTRIBUTES.has(attribute.name) || value.includes('url(') || value.includes('javascript') || value.includes('data:')) child.removeAttribute(attribute.name);
      }
      clean(child);
    }
  };
  clean(root);
  const viewBox = root.getAttribute('viewBox') || `0 0 ${NAME_FACE_DESIGN_WIDTH} ${NAME_FACE_DESIGN_HEIGHT}`;
  for (const attribute of [...root.attributes]) root.removeAttribute(attribute.name);
  root.setAttribute('xmlns', PROMPT_SVG_NAMESPACE);
  root.setAttribute('viewBox', viewBox);
  root.setAttribute('width', String(NAME_FACE_DESIGN_WIDTH)); root.setAttribute('height', String(NAME_FACE_DESIGN_HEIGHT));
  return new XMLSerializer().serializeToString(root);
}

/** Draws clean SVG text onto a white 1200 x 800 canvas (black on white). Rejects when the browser cannot read it. */
function rasterizeSvg(cleanSvgText) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([cleanSvgText], { type: 'image/svg+xml' }));
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = NAME_FACE_DESIGN_WIDTH; canvas.height = NAME_FACE_DESIGN_HEIGHT;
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

/**
 * Asks Claude for both pictures and builds a pair from them. `sample` is the artifact's ask-Claude function.
 * Resolves { pair, fit, rawFit (before trimming), wasTrimmed, lampClearanceRatio, shadowCanvas, lookCanvas }; rejects with an Error whose message is for the person.
 */
async function generatePairFromPrompts(sample, shadowDescription, lookDescription, abortSignal) {
  const prompt = buildPicturePrompt(shadowDescription.slice(0, PROMPT_MAX_PROMPT_CHARS), lookDescription.slice(0, PROMPT_MAX_PROMPT_CHARS));
  let answer;
  try { answer = await sample(prompt, { cache: false, signal: abortSignal, modelTier: 'default' }); }
  catch (error) {
    if (error && error.code === 'rate_limited') throw new Error('Too many requests just now. Wait a minute and try again.');
    if (error && error.code === 'not_granted') throw new Error('This page may not ask Claude here.');
    throw new Error((error && error.message) || 'Claude could not answer. Try again.');
  }
  const { shadowSvg, lookSvg } = extractPictureSvgs(answer.text || '');
  const cleanShadow = sanitizeSvg(shadowSvg), cleanLook = sanitizeSvg(lookSvg);
  if (!cleanShadow || !cleanLook) throw new Error(answer.truncated ? 'The answer was cut off. Try simpler descriptions.' : 'Claude did not return two usable drawings. Try again or describe them more simply.');
  const [shadowCanvas, rawLookCanvas] = await Promise.all([rasterizeSvg(cleanShadow), rasterizeSvg(cleanLook)]);
  const drawShadow = canvasDrawFunction(shadowCanvas);
  const fit = measureLookFit(drawShadow, canvasDrawFunction(rawLookCanvas));
  if (fit.shadowShare < CUSTOM_MIN_SHADOW_SHARE) throw new Error('The shadow drawing came out nearly empty. Try again.');
  if (fit.lookShare < CUSTOM_MIN_LOOK_SHARE) throw new Error('The hidden-picture drawing came out nearly empty. Try again.');
  const lookCanvas = intersectInk(rawLookCanvas, shadowCanvas);     // blocks can only stand where the shadow is dark: trim the rest
  const built = buildCustomPair({ name: `${lookDescription.slice(0, 40)} → ${shadowDescription.slice(0, 40)}`, drawShadow, drawLook: canvasDrawFunction(lookCanvas) });
  return { ...built, rawFit: fit, shadowCanvas, lookCanvas, wasTrimmed: fit.lookInsideShare < PROMPT_MIN_LOOK_INSIDE_SHARE_WARNING };
}
