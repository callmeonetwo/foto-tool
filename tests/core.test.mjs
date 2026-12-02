import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const Core = new Function(readFileSync(new URL('../core.js', import.meta.url), 'utf8') + ';return Core')();

const W = 640, H = 480;
function rng(seed) { return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }
const ROOM_RECTS = [[-.55, -.1, -.3, .5, 120], [-.1, -.35, .25, .1, 240], [.0, -.35, .015, .1, 150], [.4, -.3, .62, .5, 95], [-.9, -.6, -.62, .6, 170], [.7, -.6, .72, .6, 110]];
/* Стена с дверью, окном и рамами, снятая камерой с заданным наклоном */
function room(roll, pitch, { cast = [1, 1, 1], clutter = 0, seed = 7, f35 = 26, rects = ROOM_RECTS } = {}) {
  const f = Core.focalPx(W, H, f35), M = Core.uprightRotation(roll, pitch), d = new Uint8ClampedArray(W * H * 4), rnd = rng(seed);
  const tex = (X, Y) => { let v = Y > .45 ? 140 : 205; for (const [a, b, c, e, g] of rects) if (X > a && X < c && Y > b && Y < e) v = g; return v; };
  const lines = Array.from({ length: clutter }, () => [rnd() * W, rnd() * H, (rnd() - .5) * 1.2, 40 + rnd() * 120]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (const [ox, oy] of [[.25, .25], [.75, .25], [.25, .75], [.75, .75]]) {
      const c = [(x + ox - W / 2) / f, (y + oy - H / 2) / f, 1];
      const X = M[0] * c[0] + M[3] * c[1] + M[6], Y = M[1] * c[0] + M[4] * c[1] + M[7], Z = M[2] * c[0] + M[5] * c[1] + M[8];
      v += tex(X / Z, Y / Z) / 4;
    }
    for (const [lx, ly, k, len] of lines) if (y > ly && y < ly + len && Math.abs(x - lx - k * (y - ly)) < 1.5) v = 60;
    v += (rnd() - .5) * 8;
    const i = (y * W + x) * 4; d[i] = v * cast[0]; d[i + 1] = v * cast[1]; d[i + 2] = v * cast[2]; d[i + 3] = 255;
  }
  return d;
}
for (const [r, p] of [[0, 0], [2, 0], [-3, 0], [0, 6], [0, -8], [2.5, 7], [-4, -10], [5, 3]])
  test(`наклон roll=${r} pitch=${p} находится с точностью 0.5°/1°`, () => {
    const t = Core.estimateTilt(room(r, p), W, H, 26);
    assert.ok(Math.abs(t.roll - r) < .5 && Math.abs(t.pitch - p) < 1, JSON.stringify(t));
  });
test('камера смотрит круто вниз: сходящиеся стены не принимаются за завал горизонта', () => {
  /* лестница сверху: левая стена идёт под 5°, правая круче 8°, настоящий наклон горизонта равен нулю */
  const scenes = [
    [-45, [[-.10, -2, .40, 2, 110], [-.14, -2, -.10, 2, 60]]],
    [-38, [[-.15, -2, .6, 2, 90]]],
    [-38, [[-.08, -2, .5, 2, 100], [-.2, -2, -.08, 2, 150]]],
  ];
  for (const [pitch, rects] of scenes) {
    const t = Core.estimateTilt(room(0, pitch, { rects }), W, H, 26);
    assert.ok(Math.abs(t.roll) < 1 && Math.abs(t.pitch) < 1, `pitch=${pitch}: ${JSON.stringify(t)}`);
  }
});
test('косой мусор в кадре не сбивает оценку', () => {
  for (let seed = 1; seed < 6; seed++) {
    const t = Core.estimateTilt(room(2, 5, { clutter: 25, seed }), W, H, 26);
    assert.ok(Math.abs(t.roll - 2) < .8 && Math.abs(t.pitch - 5) < 1.6, JSON.stringify(t));
  }
});
test('после коррекции вертикали вертикальны', () => {
  const tilt = { roll: 2.5, pitch: 7 }, geo = Core.planGeometry(W, H, tilt, 26);
  assert.ok(geo.strength > .99);
  const { w, h } = Core.outSize(W, H, geo.rect), t = Core.estimateTilt(Core.warp(room(2.5, 7), W, H, geo), w, h, 26);
  assert.ok(Math.abs(t.roll) < .5 && Math.abs(t.pitch) < 1, JSON.stringify(t));
});
test('кроп не съедает больше допустимого', () => {
  for (const [r, p] of [[8, 16], [-8, -16], [0, 12]]) { const g = Core.planGeometry(W, H, { roll: r, pitch: p }, 26); assert.ok(g.rect.w * g.rect.h >= .62 * W * H); }
});
test('пустой кадр и шум: ничего не крутим', () => {
  const flat = new Uint8ClampedArray(W * H * 4).fill(180), rnd = rng(3), noise = flat.map(() => rnd() * 255);
  for (const d of [flat, noise]) { const t = Core.estimateTilt(d, W, H, 26); assert.ok(Math.abs(t.roll) < .5 && Math.abs(t.pitch) < 1, JSON.stringify(t)); }
});
test('ручной поворот + крутит по часовой (верх уходит вправо)', () => {
  const o = { straighten: false, wb: 0, temp: 0, sat: 0, bright: 0, shadows: 0, windows: 0 };
  const { px, w, h } = Core.process(room(0, 0), W, H, o, null, { rot: 3, key: 0 }, 26);
  assert.equal(px.length, w * h * 4);
  assert.ok(Math.abs(Core.estimateTilt(px, w, h, 26).roll - 3) < .6);
});
test('тёплая лампа убирается, серая стена становится серой', () => {
  const g = Core.whiteBalance(room(0, 0, { cast: [1, .88, .72] }));
  assert.ok(Math.abs(g[0] * 1 / .88 - 1) < .06 && Math.abs(g[2] * .72 / .88 - 1) < .06, g.join());
});
test('тёплый деревянный пол не красит белую стену в синий', () => {
  const d = room(0, 0);
  for (let y = 270; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; d[i] = 170; d[i + 1] = 115; d[i + 2] = 65; }
  const g = Core.whiteBalance(d);
  assert.ok(Math.abs(g[0] - 1) < .05 && Math.abs(g[2] - 1) < .05, g.join());
});
test('нейтральное окно не мешает убрать тёплый свет со стен', () => {
  const d = room(0, 0, { cast: [.6, .53, .42] });
  for (let y = 100; y < 250; y++) for (let x = 280; x < 420; x++) { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = 225; }
  const g = Core.whiteBalance(d);
  assert.ok(Math.abs(g[2] * .42 / .53 - 1) < .08, g.join());
});
test('нейтральное окно не синеет при тёплых стенах', () => {
  const d = room(0, 0, { cast: [.6, .53, .42] });
  for (let y = 100; y < 250; y++) for (let x = 280; x < 420; x++) { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = 225; }
  Core.tone(d, W, H, { wb: 100, temp: 0, sat: 0, bright: 8, shadows: 45, windows: 45 });
  const i = (170 * W + 350) * 4, j = (60 * W + 350) * 4;
  assert.ok(Math.abs(d[i] - d[i + 2]) < 8, `окно ${d[i]},${d[i + 2]}`);
  assert.ok(Math.abs(d[j] - d[j + 2]) < 14, `стена ${d[j]},${d[j + 2]}`);
});
const STD = { straighten: true, wb: 75, temp: 0, sat: 6, bright: 8, shadows: 45, windows: 45 };
test('тёмный угол светлеет сильнее окна, порядок яркостей сохраняется', () => {
  const d = new Uint8ClampedArray(W * H * 4).fill(255), val = x => x < 213 ? 35 : x < 426 ? 110 : 225;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = val(x); }
  Core.tone(d, W, H, STD);
  const at = x => d[(240 * W + x) * 4], [a, b, c] = [at(100), at(320), at(540)];
  assert.ok(a > 45 && a < b && b > 120 && b < c && c <= 255, [a, b, c].join());
});
test('клиппинг белого остаётся нейтральным', () => {
  const d = room(0, 0, { cast: [1, .88, .72] });
  for (let i = 0; i < 4 * W * 60; i++) d[i] = 255;
  Core.tone(d, W, H, STD);
  const i = (20 * W + 300) * 4; assert.ok(Math.abs(d[i] - d[i + 2]) < 6);
});
test('битый EXIF не роняет', () => { assert.equal(Core.readF35(new ArrayBuffer(3)), 0); assert.equal(Core.readF35(new Uint8Array([255, 216, 255, 225, 0, 20, 69, 120, 105, 102, 0, 0]).buffer), 0); });
test('скорость: 5 МП укладывается в разумное время', () => {
  const w = 2560, h = 1920, d = new Uint8ClampedArray(w * h * 4).fill(120), t = performance.now();
  Core.process(d, w, h, STD, { roll: 2, pitch: 5 }, null, 26);
  assert.ok(performance.now() - t < 3000, String(performance.now() - t));
});

test('шумоподавление: ровная стена чище, контраст шва цел', () => {
  const rnd = rng(5), d = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = (x % 80 < 2 ? 120 : 180) + (rnd() - .5) * 16, i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = v; }
  const sd = a => { let s = 0, q = 0, n = 0; for (let y = 50; y < 400; y++) for (let x = 90; x < 150; x++) { const v = a[(y * W + x) * 4]; s += v; q += v * v; n++; } return Math.sqrt(q / n - (s / n) ** 2); };
  const before = sd(d); Core.denoise(d, W, H);
  const seam = y => d[(y * W + 120) * 4] - d[(y * W + 161) * 4];
  assert.ok(sd(d) < before * .6, `${before} → ${sd(d)}`);
  assert.ok(seam(100) > 38 && seam(250) > 38, String(seam(100)));
});
test('почти белое становится белым, цветное остаётся цветным', () => {
  const d = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let i = 0; i < d.length; i += 4) { const c = i > d.length * .8; d[i] = c ? 40 : 176; d[i + 1] = c ? 90 : 172; d[i + 2] = c ? 190 : 166; }
  Core.tone(d, W, H, STD);
  const e = d.length - 400; assert.ok(Math.abs(d[4000] - d[4002]) < 6, `${d[4000]} ${d[4002]}`); assert.ok(d[e + 2] - d[e] > 110, `${d[e]} ${d[e + 2]}`);
});

/* белая комната: яркие нейтральные стены и пол темнее */
function whiteRoom() {
  const d = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = y < 340 ? 190 : 95; }
  return d;
}
const warmth = (d, y) => { const i = (y * W + 320) * 4; return d[i] / d[i + 2]; };
test('«Холод ↔ тепло» красит и белые стены, а не только тёмный пол', () => {
  const warm = Core.tone(whiteRoom(), W, H, { ...STD, temp: 30 }), cold = Core.tone(whiteRoom(), W, H, { ...STD, temp: -30 });
  assert.ok(warmth(warm, 100) > 1.2, `стена тепло ${warmth(warm, 100)}`);
  assert.ok(warmth(cold, 100) < .84, `стена холод ${warmth(cold, 100)}`);
  assert.ok(Math.abs(warmth(warm, 100) / warmth(warm, 420) - 1) < .12, `стена ${warmth(warm, 100)} пол ${warmth(warm, 420)}`);
});
test('малый сдвиг «Холод ↔ тепло» не гасится доводкой белого', () => {
  const d = Core.tone(whiteRoom(), W, H, { ...STD, temp: 8 });
  assert.ok(warmth(d, 100) > 1.05, String(warmth(d, 100)));
});

const stripes = (lo, hi, noise = 0, seed = 3) => {
  const rnd = rng(seed), d = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = clamp01((x % 160 - 78) / 4), v = lo + (hi - lo) * t + (rnd() - .5) * noise, i = (y * W + x) * 4;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  return d;
};
const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
const rowStats = (d, x0, x1) => {
  let s = 0, q = 0, n = 0, lo = 255, hi = 0, step = 0;
  for (let y = 40; y < 440; y += 7) for (let x = x0; x < x1; x++) {
    const v = d[(y * W + x) * 4]; s += v; q += v * v; n++; lo = Math.min(lo, v); hi = Math.max(hi, v);
    step = Math.max(step, Math.abs(v - d[(y * W + x + 1) * 4]));
  }
  return { sd: Math.sqrt(q / n - (s / n) ** 2), lo, hi, step };
};
const FLAT = { ...STD, straighten: false, clean: false }, LEVEL = { roll: 0, pitch: 0 };
test('резкость: размытый край становится круче', () => {
  const d = stripes(100, 160), before = rowStats(d, 60, 100).step;
  Core.sharpen(d, W, H, 1.5);
  assert.ok(rowStats(d, 60, 100).step > before * 1.1, `${before} → ${rowStats(d, 60, 100).step}`);
});
test('резкость: заметный шум ровной стены почти не усиливается', () => {
  const d = stripes(150, 150, 12), before = rowStats(d, 10, 60).sd;
  Core.sharpen(d, W, H, 1.5);
  assert.ok(before > 3 && rowStats(d, 10, 60).sd < before * 1.15, `${before} → ${rowStats(d, 10, 60).sd}`);
});
test('резкость на максимуме: у контрастного края нет заметной каёмки', () => {
  const d = stripes(40, 220);
  Core.sharpen(d, W, H, 3);
  const s = rowStats(d, 40, 120);
  assert.ok(s.lo >= 40 - 14 && s.hi <= 220 + 14, `${s.lo}..${s.hi}`);
});
test('резкость из настроек доходит до готового фото, а при 0 его не трогает', () => {
  const plain = Core.tone(stripes(100, 160, 6), W, H, FLAT);
  const off = Core.process(stripes(100, 160, 6), W, H, { ...FLAT, sharp: 0 }, LEVEL, null, 26).px;
  const on = Core.process(stripes(100, 160, 6), W, H, { ...FLAT, sharp: 50 }, LEVEL, null, 26).px;
  const max = Core.process(stripes(100, 160, 6), W, H, { ...FLAT, sharp: 100 }, LEVEL, null, 26).px;
  const steps = [off, on, max].map(d => rowStats(stripes(100, 160), 60, 100) && rowStats(d, 60, 100).step);
  assert.deepEqual(off, plain);
  assert.ok(steps[0] < steps[1] && steps[1] < steps[2], steps.join());
  assert.ok(steps[2] < steps[0] * 2, steps.join());
});
test('резкость: радиус растёт с размером кадра', () => {
  const edge = (w, h, blur) => { const d = new Uint8ClampedArray(w * h * 4).fill(255); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = 100 + 60 * clamp01((x - w / 2) / blur + .5), i = (y * w + x) * 4; d[i] = d[i + 1] = d[i + 2] = v; } return d; };
  const reach = (w, h, blur) => { const a = edge(w, h, blur), b = Core.sharpen(edge(w, h, blur), w, h, 2); let n = 0; for (let x = 0; x < w; x++) if (a[(8 * w + x) * 4] !== b[(8 * w + x) * 4]) n++; return n; };
  const small = reach(1200, 16, 1), big = reach(2400, 16, 1);
  assert.ok(small > 0 && big > small * 1.4, `${small} → ${big}`);
});
