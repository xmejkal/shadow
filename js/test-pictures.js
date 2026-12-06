/* Built-in test pictures, drawn procedurally (no image files) on a 1200 x 800 canvas.
 * Each has a suggested lamp position `ledAt` as fractions of width and height. */
'use strict';

const TEST_PICTURE_WIDTH = 1200;
const TEST_PICTURE_HEIGHT = 800;
const INK = '#000';
const PAPER = '#fff';

/** Small deterministic random generator so "hand-drawn" wobble looks the same every time. */
function createSeededRandom(seed) {
  let value = seed >>> 0;
  return () => { value = (value * 1664525 + 1013904223) >>> 0; return value / 4294967296; };
}

/** Polyline through points with a slight hand-drawn wobble. */
function strokeWobblyPath(context, points, lineWidth, random, wobble = 4) {
  context.lineWidth = lineWidth; context.lineCap = 'round'; context.lineJoin = 'round';
  context.beginPath();
  points.forEach(([x, y], index) => {
    const jitterX = (random() - 0.5) * wobble, jitterY = (random() - 0.5) * wobble;
    if (index) context.lineTo(x + jitterX, y + jitterY); else context.moveTo(x + jitterX, y + jitterY);
  });
  context.stroke();
}

function starPath(centerX, centerY, outerRadius, innerRatio = 0.42, points = 5) {
  const path = new Path2D();
  for (let point = 0; point < points * 2; point++) {
    const angle = -Math.PI / 2 + point * Math.PI / points, distance = point % 2 ? outerRadius * innerRatio : outerRadius;
    const x = centerX + distance * Math.cos(angle), y = centerY + distance * Math.sin(angle);
    if (point) path.lineTo(x, y); else path.moveTo(x, y);
  }
  path.closePath();
  return path;
}

function heartPath(centerX, centerY, size) {
  const path = new Path2D();
  path.moveTo(centerX, centerY + size * 0.9);
  path.bezierCurveTo(centerX - size * 1.4, centerY + size * 0.1, centerX - size * 0.9, centerY - size * 0.9, centerX, centerY - size * 0.35);
  path.bezierCurveTo(centerX + size * 0.9, centerY - size * 0.9, centerX + size * 1.4, centerY + size * 0.1, centerX, centerY + size * 0.9);
  path.closePath();
  return path;
}

const TEST_PICTURES = [
  // ---------- Basic shapes ----------
  { id: 'circle', group: 'Basic shapes', name: 'Circle', ledAt: [0.5, 0.5],
    draw(context) { context.fillStyle = INK; context.beginPath(); context.arc(780, 400, 170, 0, 2 * Math.PI); context.fill(); } },
  { id: 'star', group: 'Basic shapes', name: 'Star', ledAt: [0.5, 0.5],
    draw(context) { context.fillStyle = INK; context.fill(starPath(600, 420, 330)); } },
  { id: 'heart', group: 'Basic shapes', name: 'Heart', ledAt: [0.5, 0.62],
    draw(context) { context.fillStyle = INK; context.fill(heartPath(600, 380, 300)); } },
  { id: 'triangle', group: 'Basic shapes', name: 'Triangle', ledAt: [0.5, 0.6],
    draw(context) { context.fillStyle = INK; context.beginPath(); context.moveTo(600, 80); context.lineTo(980, 720); context.lineTo(220, 720); context.closePath(); context.fill(); } },
  { id: 'ring', group: 'Basic shapes', name: 'Ring around the lamp', ledAt: [0.5, 0.5],
    draw(context) { context.strokeStyle = INK; context.lineWidth = 70; context.beginPath(); context.arc(600, 400, 250, 0, 2 * Math.PI); context.stroke(); } },
  { id: 'sun-rays', group: 'Basic shapes', name: 'Sun rays', ledAt: [0.5, 0.5],
    draw(context) {
      context.fillStyle = INK;
      for (let ray = 0; ray < 12; ray++) {
        const angle = ray * Math.PI / 6;
        context.save(); context.translate(600, 400); context.rotate(angle);
        context.beginPath(); context.moveTo(110, -18); context.lineTo(380, -45); context.lineTo(380, 45); context.lineTo(110, 18); context.closePath(); context.fill();
        context.restore();
      }
    } },

  // ---------- Silhouettes ----------
  { id: 'bird', group: 'Silhouettes', name: 'Flying bird', ledAt: [0.45, 0.75],
    draw(context) {
      context.fillStyle = INK;
      context.fill(new Path2D('M300 470 C380 420 470 400 560 410 C640 418 700 440 760 430 C800 424 830 400 860 392 C890 386 915 398 930 414 C950 420 975 418 1000 424 C975 436 952 444 930 452 C905 480 860 500 800 508 C720 520 640 520 560 512 C470 504 380 500 300 470 Z'));
      context.fill(new Path2D('M560 420 C560 330 600 220 690 140 C760 80 860 50 960 60 C890 100 820 160 770 240 C730 300 700 360 690 430 Z'));
      context.fill(new Path2D('M600 500 C560 560 500 610 420 640 C470 590 500 550 520 505 Z'));
      context.fill(new Path2D('M310 470 C250 440 190 440 130 420 C170 470 200 480 230 500 C190 520 150 560 120 600 C200 580 260 540 320 492 Z'));
      context.fillStyle = PAPER; context.beginPath(); context.arc(905, 418, 7, 0, 2 * Math.PI); context.fill();
    } },
  { id: 'moon', group: 'Silhouettes', name: 'Moon and stars', ledAt: [0.5, 0.5],
    draw(context) {
      context.fillStyle = INK; context.beginPath(); context.arc(330, 300, 170, 0, 2 * Math.PI); context.fill();
      context.fillStyle = PAPER; context.beginPath(); context.arc(400, 250, 160, 0, 2 * Math.PI); context.fill();
      context.fillStyle = INK;
      for (const [x, y, radius] of [[820, 200, 70], [980, 420, 45], [760, 560, 55], [1080, 160, 30], [560, 640, 35], [200, 620, 40]]) context.fill(starPath(x, y, radius));
    } },
  { id: 'cat', group: 'Silhouettes', name: 'Sitting cat', ledAt: [0.3, 0.8],
    draw(context) {
      context.fillStyle = INK;
      context.beginPath(); context.ellipse(640, 540, 170, 210, 0, 0, 2 * Math.PI); context.fill();
      context.beginPath(); context.arc(640, 270, 115, 0, 2 * Math.PI); context.fill();
      context.beginPath(); context.moveTo(545, 215); context.lineTo(560, 95); context.lineTo(625, 170); context.closePath(); context.fill();
      context.beginPath(); context.moveTo(735, 215); context.lineTo(720, 95); context.lineTo(655, 170); context.closePath(); context.fill();
      context.strokeStyle = INK; context.lineWidth = 42; context.lineCap = 'round';
      context.beginPath(); context.moveTo(790, 690); context.bezierCurveTo(960, 720, 1010, 560, 930, 470); context.stroke();
    } },
  { id: 'tree', group: 'Silhouettes', name: 'Tree', ledAt: [0.5, 0.85],
    draw(context) {
      context.fillStyle = INK;
      context.fillRect(570, 430, 60, 330);
      for (const [x, y, radius] of [[600, 230, 150], [470, 320, 120], [730, 320, 120], [520, 170, 100], [690, 170, 100], [600, 380, 110]]) { context.beginPath(); context.arc(x, y, radius, 0, 2 * Math.PI); context.fill(); }
    } },
  { id: 'house', group: 'Silhouettes', name: 'House with window', ledAt: [0.5, 0.88],
    draw(context) {
      context.fillStyle = INK;
      context.fillRect(380, 360, 440, 340);
      context.beginPath(); context.moveTo(330, 380); context.lineTo(600, 130); context.lineTo(870, 380); context.closePath(); context.fill();
      context.fillStyle = PAPER; context.fillRect(450, 430, 110, 100); context.fillRect(640, 500, 100, 200);
    } },

  // ---------- Hand-drawn style ----------
  { id: 'spiral', group: 'Hand-drawn style', name: 'Wobbly spiral', ledAt: [0.5, 0.5],
    draw(context) {
      const random = createSeededRandom(7);
      const points = [];
      for (let step = 0; step < 260; step++) { const angle = step * 0.09, radius = 40 + step * 1.3; points.push([600 + radius * Math.cos(angle), 400 + radius * Math.sin(angle) * 0.9]); }
      context.strokeStyle = INK; strokeWobblyPath(context, points, 34, random, 6);
    } },
  { id: 'scribble-heart', group: 'Hand-drawn style', name: 'Marker heart outline', ledAt: [0.5, 0.55],
    draw(context) {
      const random = createSeededRandom(21);
      const points = [];
      for (let step = 0; step <= 120; step++) {
        const t = step / 120 * 2 * Math.PI;
        points.push([600 + 18 * 16 * Math.sin(t) ** 3, 380 - 18 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))]);
      }
      context.strokeStyle = INK; strokeWobblyPath(context, points, 16, random, 8);
    } },
  { id: 'stick-figure', group: 'Hand-drawn style', name: 'Stick figure waving', ledAt: [0.35, 0.82],
    draw(context) {
      const random = createSeededRandom(3);
      context.strokeStyle = INK;
      context.lineWidth = 26; context.beginPath(); context.arc(640, 210, 80, 0, 2 * Math.PI); context.stroke();
      strokeWobblyPath(context, [[640, 290], [640, 520]], 30, random);
      strokeWobblyPath(context, [[640, 360], [520, 460]], 26, random);
      strokeWobblyPath(context, [[640, 360], [760, 270], [800, 160]], 26, random);
      strokeWobblyPath(context, [[640, 520], [550, 720]], 30, random);
      strokeWobblyPath(context, [[640, 520], [730, 720]], 30, random);
    } },
  { id: 'hello', group: 'Hand-drawn style', name: 'Word "HELLO"', ledAt: [0.5, 0.85],
    draw(context) { context.fillStyle = INK; context.font = '900 250px Arial Black, Arial, sans-serif'; context.textAlign = 'center'; context.textBaseline = 'middle'; context.fillText('HELLO', 600, 380); } },

  // ---------- Tricky tests ----------
  { id: 'photo-smiley', group: 'Tricky tests', name: 'Phone photo of a marker smiley', ledAt: [0.5, 0.5],
    draw(context, width, height) {
      // Uneven grey paper: light from the top left, darker corner bottom right.
      const lighting = context.createLinearGradient(0, 0, width, height);
      lighting.addColorStop(0, '#e9e6df'); lighting.addColorStop(1, '#8f8b84');
      context.fillStyle = lighting; context.fillRect(0, 0, width, height);
      const random = createSeededRandom(42);
      context.strokeStyle = '#3a3a40';
      const face = []; for (let step = 0; step <= 90; step++) { const angle = step / 90 * 2 * Math.PI; face.push([600 + 280 * Math.cos(angle), 400 + 280 * Math.sin(angle)]); }
      strokeWobblyPath(context, face, 14, random, 6);
      const smile = []; for (let step = 0; step <= 30; step++) { const angle = Math.PI * (0.15 + 0.7 * step / 30); smile.push([600 + 170 * Math.cos(angle), 430 + 150 * Math.sin(angle)]); }
      strokeWobblyPath(context, smile, 14, random, 5);
      context.fillStyle = '#3a3a40';
      context.beginPath(); context.arc(500, 320, 30, 0, 2 * Math.PI); context.fill();
      context.beginPath(); context.arc(700, 320, 30, 0, 2 * Math.PI); context.fill();
      // Sensor noise and paper grain.
      const image = context.getImageData(0, 0, width, height);
      for (let index = 0; index < image.data.length; index += 4) {
        const grain = (random() - 0.5) * 40;
        image.data[index] += grain; image.data[index + 1] += grain; image.data[index + 2] += grain;
      }
      context.putImageData(image, 0, 0);
    } },
  { id: 'thin-lines', group: 'Tricky tests', name: 'Thin lines and fine detail', ledAt: [0.5, 0.5],
    draw(context) {
      context.strokeStyle = INK;
      for (let line = 0; line < 9; line++) { context.lineWidth = 2 + line * 2; context.beginPath(); context.moveTo(150 + line * 110, 120); context.lineTo(150 + line * 110, 680); context.stroke(); }
    } },
  { id: 'outline-house', group: 'Tricky tests', name: 'Outline only (try "fill outlines")', ledAt: [0.5, 0.9],
    draw(context) {
      const random = createSeededRandom(11);
      context.strokeStyle = INK;
      strokeWobblyPath(context, [[380, 700], [380, 360], [600, 150], [820, 360], [820, 700], [380, 700]], 12, random, 5);
    } },
  { id: 'checker', group: 'Tricky tests', name: 'Checkerboard', ledAt: [0.5, 0.5],
    draw(context) { context.fillStyle = INK; for (let row = 0; row < 8; row++) for (let column = 0; column < 12; column++) if ((row + column) % 2) context.fillRect(column * 100, row * 100, 100, 100); } },
];
