/* Unit test of the sculpture lab core, no browser: the object must be one watertight body whose shadows fit the pictures.
 * Usage: node tests/sculpture-lab-core-test.js */
'use strict';
const SculptureLab = require('../js/sculpture-lab-core.js');
const { runToCompletion } = require('../js/sliced-run.js');
const { pictureColumns: COLUMNS, pictureRows: ROWS } = SculptureLab.DEFAULTS;
const TRIES = 60, SEED = 1;

const draw = (isInk) => Uint8Array.from({ length: COLUMNS * ROWS }, (_, index) => (isInk(index % COLUMNS, Math.floor(index / COLUMNS)) ? 1 : 0));
const triangle = draw((x, y) => Math.abs(x - 80) < y / 2.4);
const disc = draw((x, y) => Math.hypot(x - 80, y - 60) < 45);
const bar = draw((x) => Math.abs(x - 80) < 20);
const barWithIsland = draw((x, y) => Math.abs(x - 60) < 15 || Math.hypot(x - 115, y - 30) < 13);   // the round island cannot stand by itself

/** Edges used more than once in one direction, or without a partner in the other direction (0 = watertight). */
function openEdges(triangles) {
  const uses = new Map(), key = (corner) => `${triangles[corner]},${triangles[corner + 1]},${triangles[corner + 2]}`;
  for (let t = 0; t < triangles.length; t += 9) for (const [a, b] of [[0, 3], [3, 6], [6, 0]]) { const edge = `${key(t + a)}|${key(t + b)}`; uses.set(edge, (uses.get(edge) || 0) + 1); }
  let open = 0;
  for (const [edge, count] of uses) if (count !== 1 || !uses.has(edge.split('|').reverse().join('|'))) open++;
  return open;
}
/** Number of separate bodies (triangles that share corners belong together). */
function countBodies(triangles) {
  const parent = new Map(), find = (id) => { while (parent.get(id) !== id) { parent.set(id, parent.get(parent.get(id))); id = parent.get(id); } return id; };
  for (let t = 0; t < triangles.length; t += 9) {
    const corners = [0, 3, 6].map((offset) => triangles.slice(t + offset, t + offset + 3).join());
    for (const corner of corners) if (!parent.has(corner)) parent.set(corner, corner);
    parent.set(find(corners[1]), find(corners[0])); parent.set(find(corners[2]), find(corners[0]));
  }
  return [...parent.keys()].filter((id) => find(id) === id).length;
}

let failures = 0;
const check = (ok, text) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`); };
for (const { name, pictures, minMatch, needsStrut = false, lampHeightMm = 0 } of [
  { name: 'triangle + disc', pictures: [triangle, disc], minMatch: 0.95 },
  { name: 'triangle + disc, lamps 40 mm up', pictures: [triangle, disc], minMatch: 0.93, lampHeightMm: 40 },
  { name: 'bar with a loose island + bar', pictures: [barWithIsland, bar], minMatch: 0.8, needsStrut: true },
  { name: 'three lamps: triangle + disc + bar', pictures: [triangle, disc, bar], minMatch: 0.75 },
]) {
  const problem = SculptureLab.makeProblem(pictures, 'stretch-rows', { lampHeightMm });
  const { best } = SculptureLab.createSearch(problem, { seed: SEED }).step(TRIES);
  const object = runToCompletion(SculptureLab.buildObject(best, problem));
  const open = openEdges(object.triangles), bodies = countBodies(object.triangles);
  check(object.worst >= minMatch, `${name}: worst shadow ${Math.round(object.worst * 100)} % (at least ${minMatch * 100})`);
  check(open === 0 && bodies === 1, `${name}: ${open} open edges, ${bodies} body`);
  if (needsStrut) check(object.strutCount > 0, `${name}: ${object.strutCount} strut(s) hold the island`);
}
process.exit(failures ? 1 : 0);
