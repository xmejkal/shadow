/* Makeability card: the object you will make, in plain words.
 * Replaces the old grid of technical statistics with a verdict, a handful of facts that matter when you build it,
 * warnings written as sentences, the build steps for your method (3D print or wood), a cut list for wood,
 * and a download that works in a Claude artifact, from a plain file, and in Safari.
 *
 * It also adds a README.txt (and for wood a cut-list.csv) to the downloaded zip by wrapping the engine's extraFiles().
 */
(function () {
  'use strict';

  const GOOD_MATCH = 0.85, FAIR_MATCH = 0.7;
  const FALLBACK_DOWNLOAD_DELAY_MS = 6000;     // app.js waits up to 5 s for the artifact download service
  const BLOB_URL_LIFETIME_MS = 4000;
  const LED_BODY_ALLOWANCE_MM = 3;
  const SOFT_EDGE_WARNING_MM = 3;
  const LOST_PICTURE_WARNING = 0.02;

  const millimetres = (value) => `${Math.round(value)} mm`;

  /* ---------- Verdict ---------- */
  function judge(metrics) {
    if (metrics.match >= GOOD_MATCH) return { level: 'good', text: 'Recognisable', sub: 'The shadow should read clearly as your picture.' };
    if (metrics.match >= FAIR_MATCH) return { level: 'fair', text: 'Readable, but rough', sub: 'You can see what it is, with gaps or stray shadow. Try more detail or Cover more.' };
    return { level: 'poor', text: 'Hard to read', sub: 'Much of the picture is missing or smudged. Try Fine detail, a higher lamp, or a simpler picture.' };
  }

  /* ---------- Facts and warnings ---------- */
  function summaryRow(design, labelPart) {
    return design.engine.summarize(design).find((row) => row.label.toLowerCase().includes(labelPart));
  }
  function buildFacts(design, metrics) {
    const limit = BuildSetup.maxOverallMm();
    const isWood = BuildSetup.get().method === 'wood';
    const overLimit = limit && metrics.plateMm > limit * 1.005;
    const baseWord = limit ? (overLimit ? `wider than your ${limit} mm limit` : `fits your ${limit} mm limit`) : 'no size limit set';
    const clearance = design.ledHeight - design.tallestBlock;
    const facts = [
      { label: 'Match with the picture', value: formatPercent(metrics.match), word: `${formatPercent(metrics.missing)} missing, ${formatPercent(metrics.extra)} stray` },
      { label: 'Pieces', value: String(metrics.pieces), word: isWood ? (() => { const kinds = BuildSetup.buildCutList(design).totals.length; return `${kinds} ${kinds === 1 ? 'kind' : 'kinds'} of stick`; })() : 'one printed part with a base' },
      { label: 'Base width', value: millimetres(metrics.plateMm), word: baseWord, bad: overLimit },
      { label: 'Tallest piece', value: millimetres(metrics.tallestMm), word: `lamp hangs ${millimetres(clearance)} above it`, bad: clearance < LED_BODY_ALLOWANCE_MM },
      { label: 'Thinnest piece', value: `${metrics.thinnestMm.toFixed(1)} mm`, word: metrics.tooThinCount ? `${metrics.tooThinCount} thinner than your ${isWood ? 'thinnest stick' : 'printer manages'}` : metrics.oversizeCount ? `${metrics.oversizeCount} pieces are your thinnest stick` : 'all strong enough', bad: metrics.tooThinCount > 0 },
      { label: 'Closest pieces', value: `${metrics.medianGapMm.toFixed(1)} mm apart`, word: metrics.closePieces ? `${metrics.closePieces} nearly touch a neighbour` : 'nothing touching', bad: false },
    ];
    return facts;
  }
  function buildWarnings(design, metrics) {
    const warnings = [];
    const limit = BuildSetup.maxOverallMm();
    if (limit && metrics.plateMm > limit * 1.005) warnings.push(`The base is ${millimetres(metrics.plateMm)} wide, more than your ${limit} mm limit. Turn on "Shrink to fit" or pick a more compact option.`);
    if (metrics.tooThinCount) warnings.push(`${metrics.tooThinCount} pieces are thinner than you can make. Pick Coarse or Medium detail.`);
    if (metrics.oversizeCount) warnings.push(`${metrics.oversizeCount} pieces are thinner than your thinnest stick, so they are cut from it and cast slightly more shadow than wanted. Tick a thinner stick to fix that.`);
    const lost = summaryRow(design, 'keep-clear');
    if (lost && lost.isWarning) warnings.push(`Part of the picture (${lost.value}) falls inside the clear circle around the lamp and is lost. Move the lamp or make the circle smaller in Advanced settings.`);
    const blur = summaryRow(design, 'edge blur');
    if (blur && parseFloat(blur.value) > SOFT_EDGE_WARNING_MM) warnings.push(`Some edges will look soft (about ${blur.value}). A smaller LED or a lower lamp makes them crisper.`);
    const angle = summaryRow(design, 'led must');
    if (angle && angle.isWarning) warnings.push(`The lamp must light ${angle.value}. Use a wide-angle LED, or the outer pieces stay dark.`);
    if (design.islandCount) warnings.push(`${design.islandCount} loose pieces would float. Choose how to handle them in Advanced settings.`);
    return warnings;
  }

  /* ---------- Build steps (strategy per method) ---------- */
  const ledHangText = (design) => `Hang a tiny wide-angle LED facing down ${millimetres(design.ledHeight)} above the surface, exactly over the lamp spot marked on the template. Anything above the LED casts no shadow.`;
  const BUILD_STEPS = {
    print3d: (design) => [
      'Download the zip and print shadow-art.stl. The base and the pieces are one part, so it prints in one go.',
      ledHangText(design),
      'Switch off the room lights and turn the LED on. The picture appears around the base, on the surface or wall.',
    ],
    wood: (design) => [
      'Buy the sticks in the shopping list below and saw each piece to the length in the cut list (allow 2 mm for every saw cut).',
      'Print placement-template-1to1.svg at 100 % and glue each piece on a flat base board where the template shows it. Pieces face the lamp spot.',
      ledHangText(design),
    ],
  };

  /* ---------- Cut list (wood) ---------- */
  function cutListHtml(design) {
    const { rows, totals } = BuildSetup.buildCutList(design);
    if (!rows.length) return '';
    const shopping = totals.map((entry) => `<tr><td>${escapeHtml(entry.stock.label)}</td><td>${entry.pieces} pieces</td><td>${(entry.totalMm / 1000).toFixed(2)} m</td></tr>`).join('');
    const cuts = rows.map((row) => `<tr><td>${escapeHtml(row.stock.label)}</td><td>${row.count} × ${row.lengthMm} mm</td><td>${(row.count * row.lengthMm / 10).toFixed(0)} cm</td></tr>`).join('');
    return `<h3 style="font:600 16px Archivo,Inter,sans-serif;margin:12px 0 0">Shopping list</h3>
      <table class="cut-table"><thead><tr><th>Stick</th><th>Pieces</th><th>Buy at least</th></tr></thead><tbody>${shopping}</tbody></table>
      <h3 style="font:600 16px Archivo,Inter,sans-serif;margin:12px 0 0">Cut list</h3>
      <table class="cut-table"><thead><tr><th>Stick</th><th>Cut</th><th>Total</th></tr></thead><tbody>${cuts}</tbody></table>`;
  }

  /* ---------- Card ---------- */
  let body = null;
  function renderCard(design) {
    if (!body) return;
    const comparison = state.lastComparison;
    if (!design || !comparison) { body.innerHTML = '<p class="note">Waiting for a picture.</p>'; return; }
    if (!design.blocks) { body.innerHTML = '<p class="note">This card describes the standing-blocks object. Switch the engine to standing blocks in Advanced settings or with the dials above.</p>'; return; }
    const metrics = EffectDials.measureDesign(design, comparison);
    const verdict = judge(metrics);
    const isWood = BuildSetup.get().method === 'wood';
    const facts = buildFacts(design, metrics);
    const warnings = buildWarnings(design, metrics);
    const steps = BUILD_STEPS[isWood ? 'wood' : 'print3d'](design);
    UX.setFoldedNote('makeabilityCard', `${verdict.text}, ${formatPercent(metrics.match)} match`);
    body.setAttribute('aria-busy', 'false');
    body.style.opacity = '';
    body.innerHTML = `
      <div class="verdict"><span class="verdict-light ${verdict.level}" aria-hidden="true"></span><div><div class="verdict-text">${verdict.text}, ${formatPercent(metrics.match)} match</div><div class="verdict-sub">${verdict.sub}</div><div class="verdict-sub">${describeSimulationLimits(design)}</div></div></div>
      <dl class="make-facts">${facts.map((fact) => `<div><dt>${fact.label}</dt><dd class="${fact.bad ? 'bad' : ''}">${fact.value}<span class="word">${fact.word}</span></dd></div>`).join('')}</dl>
      ${warnings.length ? `<ul class="make-warnings">${warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>` : ''}
      ${isWood ? cutListHtml(design) : ''}
      <h3 style="font:600 16px Archivo,Inter,sans-serif;margin:12px 0 0">Now make it</h3>
      <ol class="make-steps">${steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}</ol>
      <div class="btns"><button type="button" class="btn primary" id="makeDownloadButton">Download the files (zip)</button></div>
      <p class="note" id="makeDownloadNote">The zip holds ${isWood ? 'the model, a cut list, ' : 'the STL to print, '}a 1:1 placement template, the piece list and a short README.</p>`;
  }
  /** Reminds the reader that the percentage comes from the simulation, which includes the lamp's soft edge. */
  function describeSimulationLimits(design) {
    const ledSize = design.settings.ledEmitterSizeMm;
    const lampPart = Number.isFinite(ledSize) ? `, with a ${ledSize} mm LED and its soft edge` : '';
    return `Simulation only${lampPart}. Compare with a real print before trusting the last few points.`;
  }
  function markUpdating() { if (body) { body.setAttribute('aria-busy', 'true'); body.style.opacity = '0.55'; } }

  /* ---------- Download that always works ---------- */
  const blobDownloads = {
    async save({ filename, data }) {
      const url = URL.createObjectURL(data);
      const link = document.createElement('a');
      link.href = url; link.download = filename;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_LIFETIME_MS);
    },
  };
  function ensureDownloads() {
    if (state.downloads) return;
    state.downloads = blobDownloads;
    if (elements.downloadNote) elements.downloadNote.textContent = 'Saved to your browser downloads.';
    if (typeof updateDownloadButton === 'function') updateDownloadButton();
  }
  async function download() {
    ensureDownloads();
    if (typeof downloadStl !== 'function') return;
    await downloadStl();
    const note = document.getElementById('makeDownloadNote');
    if (note && elements.downloadNote) note.textContent = elements.downloadNote.textContent;
  }

  /* ---------- README and cut list inside the zip ---------- */
  function readmeText(design) {
    const isWood = BuildSetup.get().method === 'wood';
    const comparison = state.lastComparison;
    const metrics = comparison ? EffectDials.measureDesign(design, comparison) : null;
    const lines = [
      'SHADOW ART: what is in this zip',
      '',
      isWood ? 'Make it from wood sticks (see cut-list.csv).' : 'Print it (see shadow-art.stl).',
      ...(metrics ? [`Predicted match with your picture: ${formatPercent(metrics.match)} (computer simulation, not yet compared with a real print). Pieces: ${metrics.pieces}. Base width: ${millimetres(metrics.plateMm)}. Tallest piece: ${millimetres(metrics.tallestMm)}.`] : []),
      '',
      'Files',
      '  shadow-art.stl                 the 3D model (millimetres)',
      '  blocks.csv                     every piece: position, size, height',
      '  placement-template-1to1.svg    print at 100 % to place the pieces',
      ...(isWood ? ['  cut-list.csv                   what to cut from which stick'] : []),
      '  shadow-art-settings.json       the settings used, to reproduce this',
      '',
      'Build steps',
      ...BUILD_STEPS[isWood ? 'wood' : 'print3d'](design).map((step, index) => `  ${index + 1}. ${step}`),
    ];
    return lines.filter((line, index, all) => line !== '' || all[index - 1] !== '').join('\n') + '\n';
  }
  function cutListCsv(design) {
    const { rows } = BuildSetup.buildCutList(design);
    return ['stick,cut_length_mm,count', ...rows.map((row) => `${row.stock.label},${row.lengthMm},${row.count}`)].join('\n') + '\n';
  }
  function wrapExtraFiles() {
    const engine = standingBlocksEngine;
    if (engine.isMakeabilityWrapped) return;
    const original = engine.extraFiles;
    engine.extraFiles = function extraFilesWithReadme(design) {
      const files = original.call(engine, design);
      files.push({ name: 'README.txt', content: readmeText(design) });
      if (BuildSetup.get().method === 'wood') files.push({ name: 'cut-list.csv', content: cutListCsv(design) });
      return files;
    };
    engine.isMakeabilityWrapped = true;
  }

  /* ---------- Start ---------- */
  function start() {
    if (typeof UX === 'undefined' || typeof BuildSetup === 'undefined' || typeof EffectDials === 'undefined') { console.warn('Makeability: ux-layout.js, build-setup.js or effect-dials.js is missing, card not added'); return; }
    body = UX.panel('makeabilityCard', 'The thing you will make', 'The shadow is how you judge it. This is what you build.');
    body.addEventListener('click', (event) => { if (event.target.id === 'makeDownloadButton') download(); });
    wrapExtraFiles();
    UX.onDesign((design, isFullResult) => { if (isFullResult) renderCard(design); else markUpdating(); });
    setTimeout(ensureDownloads, FALLBACK_DOWNLOAD_DELAY_MS);
    renderCard(null);
  }
  start();
})();
