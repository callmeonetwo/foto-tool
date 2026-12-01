import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const Files = new Function(readFileSync(new URL('../files.js', import.meta.url), 'utf8') + ';return Files')();

const photo = (name, type = '') => new File(['x'], name, { type, lastModified: 5 });
const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 };
const IPAD = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 };
const MAC = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 };
const ANDROID = { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8)', platform: 'Linux armv81', maxTouchPoints: 5 };
const IPHONE_CHROME = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/130.0 Mobile/15E148 Safari/604.1', platform: 'iPhone', maxTouchPoints: 5 };
const fail = name => () => Promise.reject(Object.assign(new Error(name), { name }));

test('HEIC узнаётся по типу и по расширению', () => {
  assert.ok(Files.isHeic(photo('IMG_1.HEIC')));
  assert.ok(Files.isHeic(photo('a.heif')));
  assert.ok(Files.isHeic(photo('a', 'image/heic')));
  assert.ok(Files.isHeic(photo('a', 'image/heic-sequence')));
  assert.ok(!Files.isHeic(photo('a.jpg', 'image/jpeg')));
});

test('имя после конвертации получает расширение jpg', () => {
  assert.equal(Files.jpgName('IMG_1.HEIC'), 'IMG_1.jpg');
  assert.equal(Files.jpgName('bez_tochki'), 'bez_tochki.jpg');
});

test('iPhone и iPad отличаются от Mac и Android', () => {
  assert.ok(Files.isIOS(IPHONE) && Files.isIOS(IPAD) && Files.isIOS(IPHONE_CHROME));
  assert.ok(!Files.isIOS(MAC) && !Files.isIOS(ANDROID));
});

const heicFile = name => new File(['\0\0\0\x18ftypheic'], name, { lastModified: 5 });
const reader = over => Files.makeReader({ isHeif: Files.isHeif, decodes: async () => false, convert: async () => new Blob(['jpeg']), ...over });

test('обычное фото не трогается', async () => {
  const jpg = photo('a.jpg', 'image/jpeg');
  assert.equal(await reader({ decodes: fail('x'), convert: fail('x') })(jpg), jpg);
});

test('JPG, переименованный в .heic, не конвертируется и не сбивает память о браузере', async () => {
  const fake = photo('a.heic'), read = reader({ decodes: async () => true });
  assert.equal(await read(fake), fake);
  const read2 = reader({});
  await read2(fake);
  assert.equal((await read2(heicFile('b.heic'))).name, 'b.jpg');
});

test('HEIC остаётся как есть, если браузер открывает его сам, и проверка идёт один раз', async () => {
  let probes = 0;
  const read = reader({ decodes: async () => { probes++; return true; }, convert: fail('x') });
  const a = heicFile('a.heic'), b = heicFile('b.heic');
  assert.equal(await read(a), a);
  assert.equal(await read(b), b);
  assert.equal(probes, 1);
});

test('HEIC превращается в JPG, если браузер его не открывает', async () => {
  const out = await reader({})(heicFile('IMG_7.HEIC'));
  assert.equal(out.name, 'IMG_7.jpg');
  assert.equal(out.type, 'image/jpeg');
  assert.equal(out.lastModified, 5);
  assert.equal(await out.text(), 'jpeg');
});

test('битый первый HEIC не решает за остальные', async () => {
  let probes = 0, broken = true;
  const read = reader({ decodes: async () => { probes++; return !broken; }, convert: fail('broken') });
  await assert.rejects(read(heicFile('bad.heic')));
  broken = false;
  const good = heicFile('good.heic');
  assert.equal(await read(good), good);
  assert.equal(probes, 2);
});

test('настоящий HEIC узнаётся по заголовку', async () => {
  assert.ok(await Files.isHeif(heicFile('a.heic')));
  assert.ok(!(await Files.isHeif(photo('a.heic'))));
});

test('зависшая конвертация обрывается по времени, быстрая проходит', async () => {
  await assert.rejects(Files.withTimeout(new Promise(() => {}), 20));
  assert.equal(await Files.withTimeout(Promise.resolve(7), 20), 7);
});

test('сохранение через «Поделиться»: все исходы', async () => {
  const files = [photo('a.jpg', 'image/jpeg')];
  const nav = share => ({ canShare: () => true, share });
  assert.equal(await Files.share({}, files), 'unsupported');
  assert.equal(await Files.share({ canShare: () => false, share: async () => {} }, files), 'unsupported');
  assert.equal(await Files.share(nav(async () => {}), files), 'shared');
  assert.equal(await Files.share(nav(fail('AbortError')), files), 'cancelled');
  assert.equal(await Files.share(nav(fail('NotAllowedError')), files), 'blocked');
  assert.equal(await Files.share(nav(fail('DataError')), files), 'failed');
});

test('в «Поделиться» уходят именно переданные файлы', async () => {
  const files = [photo('a.jpg', 'image/jpeg')];
  let sent = null;
  await Files.share({ canShare: () => true, share: async data => { sent = data; } }, files);
  assert.deepEqual(sent, { files });
});
