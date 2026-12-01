import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { parseForm, promptFor, ITEMS } from '../server/worker.js';

const ORIGIN = 'https://callmeonetwo.github.io';
const form = (over = {}) => {
  const f = new FormData(), v = { items: 'kabel', width: '512', height: '256', seed: '7', image: new Blob(['x'], { type: 'image/jpeg' }), ...over };
  for (const [k, x] of Object.entries(v)) if (x !== null) f.append(k, x);
  return f;
};
const env = (over = {}) => ({ ACCESS_CODE: 'geheim', ALLOWED_ORIGINS: ORIGIN, LIMIT: { limit: async () => ({ success: true }) }, AI: { run: async () => ({ image: btoa('ok') }) }, ...over });
const post = (headers = {}, e = env()) => worker.fetch(new Request('https://s/', { method: 'POST', body: form(), headers: { origin: ORIGIN, 'x-code': 'geheim', 'content-length': '500', ...headers } }), e);
const err = async r => [r.status, (await r.json()).error];

test('сервер: возвращает картинку при верном коде', async () => {
  const r = await post();
  assert.equal(r.status, 200); assert.equal(await r.text(), 'ok'); assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
});
test('сервер: не пускает с чужого сайта, с чужим кодом и без кода', async () => {
  assert.deepEqual(await err(await post({ origin: 'https://evil.example' })), [403, 'origin']);
  assert.deepEqual(await err(await post({ 'x-code': 'falsch' })), [401, 'code']);
  assert.deepEqual(await err(await post({ 'x-code': '' })), [401, 'code']);
});
test('сервер: без секрета закрыт', async () => {
  assert.deepEqual(await err(await post({}, env({ ACCESS_CODE: '' }))), [500, 'config']);
});
test('сервер: ограничивает частоту до проверки кода', async () => {
  const e = env({ LIMIT: { limit: async () => ({ success: false }) } });
  assert.deepEqual(await err(await post({ 'x-code': 'falsch' }, e)), [429, 'rate']);
});
test('сервер: отличает дневной лимит от сбоя и не выдаёт подробности', async () => {
  const boom = m => env({ AI: { run: async () => { throw new Error(m); } } });
  assert.deepEqual(await err(await post({}, boom('4006: you have used up your daily free allocation of 10,000 neurons'))), [429, 'quota']);
  assert.deepEqual(await err(await post({}, boom('secret detail'))), [502, 'model']);
});
test('сервер: отвергает слишком большой запрос', async () => {
  assert.deepEqual(await err(await post({ 'content-length': '9000000' })), [413, 'size']);
});
test('сервер: проверяет поля формы', () => {
  assert.ok(parseForm(form()));
  const jpgText = 'text', png = new Blob(['x'], { type: 'image/png' });
  for (const bad of [{ items: '' }, { items: 'kabel,toString' }, { width: '500' }, { width: '2048' }, { height: '0' }, { seed: '-1' }, { seed: 'x' }, { image: jpgText }, { image: png }, { image: null }]) {
    assert.equal(parseForm(form(bad)), null, JSON.stringify(bad));
  }
});
test('сервер: промпт собирается из выбранных вещей', () => {
  const p = promptFor(['kabel', 'matte']);
  assert.ok(p.includes(ITEMS.kabel) && p.includes(ITEMS.matte) && !p.includes(ITEMS.textil));
});
test('сервер: отвечает на предварительный запрос браузера', async () => {
  const r = await worker.fetch(new Request('https://s/', { method: 'OPTIONS', headers: { origin: ORIGIN } }), env());
  assert.equal(r.status, 204); assert.equal(r.headers.get('access-control-allow-headers'), 'x-code');
});
