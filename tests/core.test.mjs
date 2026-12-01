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
