import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const Patch = new Function(readFileSync(new URL('../patch.js', import.meta.url), 'utf8') + ';return Patch')();

const W = 300, H = 240;
/* Плавная текстура: линии и пятна, сдвиг и добавка цвета по желанию */
function scene(dx = 0, dy = 0, add = [0, 0, 0], box = null) {
  const p = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = x + dx, Y = y + dy, i = (y * W + x) * 4, v = 130 + 30 * Math.sin(X / 5) * Math.cos(Y / 7) + 25 * Math.sin((X + 2 * Y) / 11);
    const inBox = box && x >= box[0] && y >= box[1] && x < box[2] && y < box[3];
    for (let c = 0; c < 3; c++) p[i + c] = inBox ? 10 : v + add[c];
    p[i + 3] = 255;
  }
  return p;
}
const maskOf = ([x0, y0, x1, y1]) => { const m = new Uint8Array(W * H); for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * W + x] = 255; return m; };
const BOX = [120, 90, 170, 140];
function meanErr(a, b, [x0, y0, x1, y1]) {
  let s = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let c = 0; c < 3; c++) { s += Math.abs(a[(y * W + x) * 4 + c] - b[(y * W + x) * 4 + c]); n++; }
  return s / n;
}

test('вклейка: кусок внутри фото и вокруг вещи', () => {
  const c = Patch.cropFor([0, 0, 40, 40], 4000, 3000);
  assert.deepEqual([c.x, c.y], [0, 0]); assert.equal(c.w, 720);
  const big = Patch.cropFor([0, 0, 4000, 3000], 4000, 3000);
  assert.deepEqual(big, { x: 0, y: 0, w: 4000, h: 3000 });
});
test('вклейка: размер для модели кратен 16 и в пределах', () => {
  for (const [w, h] of [[500, 500], [4000, 3000], [3000, 200], [257, 900]]) {
    const s = Patch.modelSize(w, h);
    for (const v of [s.w, s.h]) assert.ok(v % 16 === 0 && v >= 256 && v <= 1024, `${w}x${h} → ${v}`);
  }
});
test('вклейка: вещь исчезает, остальное не меняется', () => {
  const orig = scene(0, 0, [0, 0, 0], BOX), gen = scene(), out = Patch.apply(orig, W, H, gen, W, H, maskOf([114, 84, 176, 146]));
  assert.ok(meanErr(out, gen, BOX) < 3);
  assert.equal(meanErr(out, orig, [0, 0, 100, H]), 0);
});
test('вклейка: исправляет сдвиг кадра', () => {
  const orig = scene(0, 0, [0, 0, 0], BOX), out = Patch.apply(orig, W, H, scene(3, -2), W, H, maskOf([114, 84, 176, 146]));
  assert.ok(meanErr(out, scene(), BOX) < 5, String(meanErr(out, scene(), BOX)));
});
test('вклейка: подгоняет свет и оттенок', () => {
  const orig = scene(0, 0, [0, 0, 0], BOX), out = Patch.apply(orig, W, H, scene(0, 0, [22, 10, -18]), W, H, maskOf([114, 84, 176, 146]));
  assert.ok(meanErr(out, scene(), BOX) < 4, String(meanErr(out, scene(), BOX)));
});
test('вклейка: гладкая стена без деталей не сдвигается', () => {
  const flat = new Uint8ClampedArray(W * H * 4).fill(200);
  assert.deepEqual(Patch.align(flat, W, H, flat, W, H, new Uint8Array(W * H)), [1, 0, 0, 0, 1, 0]);
});
test('вклейка: всё закрашено — без NaN', () => {
  const out = Patch.apply(scene(), W, H, scene(), W, H, new Uint8Array(W * H).fill(255));
  assert.ok(meanErr(out, scene(), [0, 0, W, H]) < 2);
});
