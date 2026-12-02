/* Интерфейс. Вставляется в index.html командой: node build.mjs */
{
const $ = id => document.getElementById(id);
const PRESETS = {
  soft: { bright: 4, shadows: 25, windows: 30, temp: 0, sat: 2, wb: 55, sharp: 35 },
  std: { bright: 8, shadows: 45, windows: 45, temp: 0, sat: 6, wb: 75, sharp: 50 },
  strong: { bright: 16, shadows: 70, windows: 60, temp: 0, sat: 12, wb: 90, sharp: 65 },
};
const DEFS = [
  ['bright', 'Яркость', '', -30, 40], ['shadows', 'Тёмные углы', '(высветлить)', 0, 100], ['windows', 'Окна', '(притушить пересвет)', 0, 100],
  ['temp', 'Холод ↔ тепло', '', -30, 30], ['sat', 'Насыщенность', '', -30, 40], ['wb', 'Авто-баланс белого', '', 0, 100],
  ['sharp', 'Резкость', '(чёткость деталей)', 0, 100],
];
/* id, подпись, имя файла (по-немецки, для экспозе), что убирать в ChatGPT */
const ROOMS = [
  ['', 'Не указана', 'Foto', ''],
  ['aussen', 'Дом снаружи', 'Aussen', 'trash bins, bicycles, parked clutter'],
  ['wohn', 'Гостиная', 'Wohnzimmer', 'clothes, bags, cables and chargers, papers, personal photos, toys, laundry and small clutter on tables, shelves and the floor'],
  ['kueche', 'Кухня', 'Kueche', 'dishes, food, bottles, kitchen towels, sponges, dish soap, magnets and notes on the fridge, small clutter on the counters'],
  ['schlaf', 'Спальня', 'Schlafzimmer', 'clothes, bags, shoes, cables and chargers, papers, personal photos, laundry and small clutter'],
  ['zimmer', 'Другая комната', 'Zimmer', 'clothes, bags, cables and chargers, papers, personal photos, toys and small clutter'],
  ['bad', 'Ванная / туалет', 'Bad', 'toiletries, soap, shampoo and shower gel bottles, toothbrushes, sponges, razors, towels, bathrobes, laundry, small trash bins, items on the window sill, sink and bathtub edge'],
  ['flur', 'Коридор', 'Flur', 'shoes, jackets on hooks, bags, umbrellas, keys, mail and small clutter'],
  ['balkon', 'Балкон / терраса', 'Balkon', 'laundry racks, boxes, tools, ashtrays and small clutter'],
];
const ANY_CLUTTER = 'toiletries, soap and shampoo bottles, toothbrushes, sponges, towels, laundry, clothes, bags, shoes, cables and chargers, papers, toys, personal photos, dishes and small clutter';
const SMALL_SIDE = 1700; // короче этого по длинной стороне: фото прошло через мессенджер или это скриншот
const PREVIEW_SIDE = 1200, THUMB_SIDE = 220, DL_PAUSE = 700, CONFIRM_MS = 4000;
const IOS = Files.isIOS(navigator), DESKTOP = !IOS && !/Android/i.test(navigator.userAgent);
const HEIC_HELP = ' На iPhone: Настройки → Камера → Форматы → «Наиболее совместимый».';
const PHOTO_UI = ['before', 'after', 'divider', 'tagL', 'tagR', 'wipe'];
const roomOf = id => ROOMS.find(r => r[0] === id) || ROOMS[0];
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* хранилище недоступно: работаем без запоминания */ } };
const say = t => { $('status').textContent = t; };

const SAVED = load('foto-s3', {});
/* настройки, сохранённые до появления «Резкости», берут её из своего пресета */
let S = { ...PRESETS.std, straighten: true, force: 100, size: 2560, q: .9, preset: 'std', ...(PRESETS[SAVED.preset] || {}), ...SAVED };
let META = load('foto-meta', {});
let items = [], cur = 0, results = new Map(), busy = false, stopAsked = false;
const tilt = new Map(), failed = new Set(), cleaned = new Map(), fullSide = new Map();
const EMPTY = { rot: 0, key: 0, room: '', star: false, cover: false };
const meta = k => ({ ...EMPTY, ...META[k] });
const setMeta = (k, patch) => { META = { ...META, [k]: { ...meta(k), ...patch } }; store('foto-meta', META); };
const adj = k => { const m = meta(k); return { rot: m.rot, key: m.key }; };
const opts = () => ({ bright: S.bright, shadows: S.shadows, windows: S.windows, temp: S.temp, sat: S.sat, wb: S.wb, sharp: S.sharp, straighten: S.straighten, force: S.force });
const verOf = k => { const c = cleaned.get(k); return c ? c.ver : 0; };
const sig = k => JSON.stringify([opts(), adj(k), S.size, S.q, verOf(k)]);
/* что отправлять на обработку: очищенное ластиком фото или оригинал */
const source = it => { const c = cleaned.get(it.key); return c ? { file: c.blob, key: `${it.key}#${c.ver}`, f35: c.f35 } : { file: it.file, key: it.key }; };

/* ---------- Настройки ---------- */
$('sliders').innerHTML = DEFS.map(([k, t, h, mn, mx]) => `<div class="row"><label for="s-${k}">${t}${h ? ` <span>${h}</span>` : ''}</label><input type="range" id="s-${k}" min="${mn}" max="${mx}" step="1"><output class="val" id="v-${k}"></output></div>`).join('');
$('p-room').innerHTML = ROOMS.map(r => `<option value="${r[0]}">${r[1]}</option>`).join('');
const signed = v => (v > 0 ? '+' : '') + v;
function syncSettings() {
  DEFS.forEach(([k]) => { $('s-' + k).value = S[k]; $('v-' + k).textContent = ['bright', 'temp', 'sat'].includes(k) ? signed(S[k]) : S[k]; });
  $('straighten').checked = S.straighten; $('force').value = S.force; $('v-force').textContent = S.force + '%'; $('size').value = String(S.size); $('q').value = String(S.q);
  document.querySelectorAll('#presets .btn').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.p === S.preset)));
}
function change(patch) { S = { ...S, ...patch }; store('foto-s3', S); syncSettings(); syncRun(); schedule(); }

/* ---------- Текущее фото ---------- */
const curItem = () => items[cur];
const starredItems = () => items.filter(i => meta(i.key).star);
const targets = () => { const s = starredItems(); return s.length ? s : items; };
const pending = () => targets().filter(i => !failed.has(i.key) && (!results.has(i.key) || results.get(i.key).sig !== sig(i.key)));
function syncRun() {
  if (busy) return;
  const p = pending(), n = starredItems().length;
  $('run').disabled = !p.length;
  $('run').textContent = !items.length ? 'Обработать' : !p.length ? 'Всё обработано' : `Обработать${n ? ' отмеченные' : ''} (${p.length})`;
  $('count').textContent = !items.length ? 'Фото не выбраны' : `${items.length} фото` + (n ? `, ★ ${n}` : '');
  $('clear').hidden = !items.length && !results.size;
}
function syncPhoto() {
  const it = curItem(), m = it ? meta(it.key) : EMPTY;
  $('p-rot').value = m.rot; $('pv-rot').textContent = signed(+m.rot.toFixed(1)) + '°';
  $('p-key').value = m.key; $('pv-key').textContent = signed(m.key) + '°';
  $('p-room').value = m.room;
  $('star').setAttribute('aria-pressed', String(m.star)); $('star').textContent = m.star ? '★ В экспозе' : '☆ В экспозе';
  $('cover').setAttribute('aria-pressed', String(m.cover));
  ['p-rot', 'p-key', 'p-room', 'star', 'cover', 'resetPhoto', 'nextPhoto'].forEach(id => { $(id).disabled = !it; });
  $('dlOne').disabled = !it || busy;
  $('erOpen').disabled = !it || busy; $('erReset').hidden = !it || !cleaned.has(it.key);
  $('sumPhoto').textContent = it ? `${cur + 1} из ${items.length}` : '';
  [...$('strip').children].forEach((b, j) => {
    const q = meta(items[j].key);
    b.classList.toggle('sel', j === cur); b.classList.toggle('edited', !!(q.rot || q.key)); b.classList.toggle('star', q.star);
    b.setAttribute('aria-label', `Фото ${j + 1}${q.star ? ', в экспозе' : ''}`);
  });
  syncRun();
}
function paint(id, px, w, h) { const c = $(id); c.width = w; c.height = h; c.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0); }
const showPhoto = on => { PHOTO_UI.forEach(id => { $(id).hidden = !on; }); $('empty').hidden = on; };
let pv = 0, tmr;
const schedule = () => { clearTimeout(tmr); tmr = setTimeout(preview, 90); };
async function preview() {
  const it = curItem(), my = ++pv; if (!it) return;
  syncPhoto();
  $('info').textContent = infoText(it); $('angleInfo').textContent = '…';
  let r;
  try { r = await Foto.job({ kind: 'preview', ...source(it), side: PREVIEW_SIDE, o: opts(), adj: adj(it.key), auto: tilt.get(it.key) }); }
  catch (e) {
    failed.add(it.key); syncRun();
    if (my === pv) { showPhoto(false); $('angleInfo').textContent = 'Это фото не открылось.'; }
    return;
  }
  tilt.set(it.key, r.auto); fullSide.set(it.key, r.full);
  if (my !== pv) return;
  paint('before', r.before, r.bw, r.bh); paint('after', r.after, r.w, r.h);
  showPhoto(true); $('angleInfo').textContent = tiltText(r);
  $('info').textContent = infoText(it);
}
/* маленькое фото резкостью не спасти: подсказываем взять оригинал */
function infoText(it) {
  const side = fullSide.get(it.key), small = side < SMALL_SIDE ? ` · маленькое (${side} px): берите оригинал, а не копию из мессенджера` : '';
  return `Фото ${cur + 1} из ${items.length}` + small;
}
function tiltText(r) {
  if (!S.straighten) return 'авто выкл.';
  const { roll, pitch } = r.auto, p = [];
  if (Math.abs(roll) > .1) p.push(`наклон ${Math.abs(roll).toFixed(1)}°`);
  if (Math.abs(pitch) > .1) p.push(`стены ${Math.abs(pitch).toFixed(1)}°`);
  if (!p.length) return r.auto.support ? 'уже ровно' : 'авто не уверено: поправьте «Поворот» сами';
  return `исправлено: ${p.join(', ')}` + (r.strength < .99 ? ' (частично, иначе срежет кадр)' : '');
}
function goTo(i) {
  if (!items.length) return;
  cur = (i + items.length) % items.length; syncPhoto(); setPrompt();
  const b = $('strip').children[cur]; if (b) b.scrollIntoView({ inline: 'center', block: 'nearest' });
  preview();
}
const editMeta = patch => { const it = curItem(); if (!it) return; setMeta(it.key, patch); syncPhoto(); };

/* ---------- Выбор файлов ---------- */
const io = new IntersectionObserver(es => es.forEach(e => {
  if (!e.isIntersecting) return;
  io.unobserve(e.target);
  const it = items.find(i => i.key === e.target.dataset.key); if (!it) return;
  Foto.job({ kind: 'thumb', file: source(it).file, side: THUMB_SIDE }).then(
    r => { const url = URL.createObjectURL(r.blob), img = e.target.querySelector('img'); img.onload = () => URL.revokeObjectURL(url); img.src = url; },
    () => e.target.classList.add('bad'));
}), { root: $('strip'), rootMargin: '0px 400px' });
function stripButton(it) {
  const b = document.createElement('button'), img = document.createElement('img');
  b.dataset.key = it.key; img.alt = ''; b.append(img);
  b.addEventListener('click', () => goTo(items.indexOf(it)));
  io.observe(b);
  return b;
}
/* HEIC с iPhone: если браузер не открывает его сам, фото становится JPG. Ключ остаётся от исходного файла. */
async function openable(fresh, cancelled) {
  const total = fresh.filter(i => Files.isHeic(i.file)).length;
  let ready = [], n = 0, bad = 0;
  for (const it of fresh) {
    if (cancelled()) break;
    if (!Files.isHeic(it.file)) { ready = [...ready, it]; continue; }
    say(`Открываю фото с iPhone (HEIC): ${++n} из ${total}…`);
    try { ready = [...ready, { ...it, file: await Files.readable(it.file) }]; } catch (e) { bad++; }
  }
  return { ready, bad };
}
async function addNow(list) {
  const have = new Set(items.map(i => i.key));
  const fresh = list.filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|hei[cf])$/i.test(f.name))
    .map(file => ({ file, key: `${file.name}|${file.size}|${file.lastModified}` })).filter(i => !have.has(i.key) && have.add(i.key));
  if (!fresh.length) { if (list.length) say('Эти фото уже добавлены или это не картинки.'); return; }
  const my = epoch, { ready, bad } = await openable(fresh, () => my !== epoch);
  if (my !== epoch) return; /* пока шла конвертация, нажали «Очистить» */
  const note = bad ? `Не открылись: ${bad}.${HEIC_HELP}` : '';
  if (!ready.length) { say(note); return; }
  const first = items.length;
  items = [...items, ...ready];
  $('strip').append(...ready.map(stripButton));
  if (busy) return; /* идёт обработка: не трогаем её статус и текущее фото */
  say(note); goTo(first);
}
/* пачки добавляются по очереди: конвертация HEIC идёт несколько секунд */
let adding = Promise.resolve(), epoch = 0;
function addFiles(list) { adding = adding.then(() => addNow(list)).catch(() => say('Не удалось добавить фото.')); }
async function clearAll() {
  Foto.dropThumbs(); pv++; epoch++; io.disconnect();
  results.forEach(r => URL.revokeObjectURL(r.url));
  items = []; cur = 0; results = new Map(); tilt.clear(); failed.clear(); cleaned.clear(); fullSide.clear(); META = {}; store('foto-meta', META);
  $('strip').replaceChildren(); $('info').textContent = $('angleInfo').textContent = ''; say('');
  showPhoto(false); showResults(); syncPhoto();
  try { await Foto.db.clear(); } catch (e) { say('Не удалось очистить память браузера.'); }
}

/* ---------- Ластик ---------- */
function afterCleaning(it) {
  const b = [...$('strip').children].find(x => x.dataset.key === it.key); if (b) io.observe(b);
  syncPhoto(); showResults(); preview();
}
async function openEraser() {
  const it = curItem(); if (!it || busy) return;
  let blob;
  try { blob = await Eraser.open(source(it).file); } catch (e) { say('Это фото не открылось.'); return; }
  if (!blob) return;
  const f35 = Core.readF35(await it.file.slice(0, 131072).arrayBuffer());
  const rec = { key: it.key, blob, f35, ver: Date.now() };
  cleaned.set(it.key, rec); afterCleaning(it);
  try { await Foto.db.putSource(rec); } catch (e) { say('Фото очищено, но не сохранено на случай закрытия вкладки.'); }
}
async function resetEraser() {
  const it = curItem(); if (!it) return;
  cleaned.delete(it.key); afterCleaning(it);
  try { await Foto.db.dropSource(it.key); } catch (e) { say('Не удалось удалить очищенную копию.'); }
}

/* ---------- Пакет ---------- */
async function processOne(it) {
  const s = sig(it.key);
  const r = await Foto.job({ kind: 'export', ...source(it), side: S.size, q: S.q, o: opts(), adj: adj(it.key), auto: tilt.get(it.key) });
  tilt.set(it.key, r.auto); fullSide.set(it.key, r.full);
  const rec = { key: it.key, name: it.file.name, sig: s, n: items.indexOf(it), blob: r.blob, thumb: r.thumb };
  const old = results.get(it.key); if (old) URL.revokeObjectURL(old.url);
  results.set(it.key, { ...rec, url: URL.createObjectURL(r.thumb) });
  try { return (await Foto.db.put(rec)) !== null; } catch (e) { return false; }
}
function setBusy(on) {
  busy = on;
  ['pickInput', 'clear', 'size', 'q', 'straighten', 'force', 'erOpen', 'erReset', 'dlOne'].forEach(id => { $(id).disabled = on; });
  document.querySelectorAll('#sliders input, #presets button').forEach(e => { e.disabled = on; });
}
async function runAll() {
  if (busy) { stopAsked = true; $('run').disabled = true; return; }
  const list = pending(); if (!list.length) return;
  setBusy(true); stopAsked = false; $('run').textContent = 'Остановить'; $('prog').style.display = 'block';
  let lock = null, bad = 0, persisted = true, done = 0;
  try { lock = await navigator.wakeLock.request('screen'); } catch (e) { /* экран может погаснуть, это не ошибка */ }
  for (const it of list) {
    if (stopAsked) break;
    say(`Обработка ${done + 1} из ${list.length}…`); $('bar').style.width = done / list.length * 100 + '%';
    try { persisted = await processOne(it) && persisted; } catch (e) { bad++; failed.add(it.key); }
    done++;
  }
  if (lock) lock.release();
  $('bar').style.width = done / list.length * 100 + '%';
  setBusy(false);
  say((stopAsked ? `Остановлено, готово: ${done - bad}.` : `Готово: ${done - bad}. Скачайте нужные по одному (⬇) или «Скачать все фото».`) + (bad ? ` Не открылись: ${bad}.` : '') + (persisted ? '' : ' Память браузера недоступна, скачайте сейчас.'));
  showResults(); syncRun();
  if (!stopAsked) $('results').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
}

/* ---------- Имена и скачивание ---------- */
function exportList() {
  const all = [...results.values()], starred = all.filter(r => meta(r.key).star), list = starred.length ? starred : all;
  const rank = r => { const m = meta(r.key), i = ROOMS.findIndex(x => x[0] === m.room); return m.cover ? -1 : i <= 0 ? ROOMS.length : i; };
  const sorted = [...list].sort((a, b) => rank(a) - rank(b) || a.n - b.n), pad = Math.max(2, String(sorted.length).length), cnt = {};
  return sorted.map((r, i) => {
    const m = meta(r.key), label = roomOf(m.room)[2], no = String(i + 1).padStart(pad, '0');
    cnt[label] = (cnt[label] || 0) + 1;
    const tail = m.room ? `${label}_${cnt[label]}` : r.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '_');
    return { ...r, out: `${no}_${tail}.jpg`, stale: items.some(x => x.key === r.key) && r.sig !== sig(r.key) };
  });
}
let dl;
async function getDl() { if (dl !== undefined) return dl; try { dl = window.claude && window.claude.use ? await window.claude.use('downloads') : null; } catch (e) { dl = null; } return dl; }
setTimeout(getDl, 50);
const DL_ERR = { declined: 'Скачивание отменено.', host_unavailable: 'Приложение не умеет сохранять файлы. Откройте страницу в Chrome.', rate_limited: 'Подождите пару секунд и нажмите ещё раз.', too_large: 'Файл слишком большой: уменьшите размер или качество.' };
/* На iPhone обычное скачивание кладёт файлы в «Файлы», а «Поделиться» сохраняет их в «Фото».
   Вызывается сразу по нажатию, без await перед этим: иначе Safari не откроет меню. true: скачивать не нужно. */
let blockedInRow = 0;
async function shareToPhotos(list) {
  if (!IOS || window.claude) return false;
  const res = await Files.share(navigator, list.map(r => new File([r.blob], r.out, { type: 'image/jpeg' })));
  blockedInRow = res === 'blocked' ? blockedInRow + 1 : 0;
  /* второй отказ подряд: меню здесь не откроется, скачиваем по-старому */
  if (res === 'unsupported' || res === 'failed' || blockedInRow > 1) return false;
  say(res === 'shared' ? `Готово: ${list.length} фото.` : res === 'blocked' ? 'Нажмите ещё раз, чтобы сохранить.' : 'Не сохранено. В меню нужно выбрать «Сохранить изображение».');
  return true;
}
async function saveFile(name, data, viaShare = true) {
  if (viaShare && await shareToPhotos([{ out: name, blob: data }])) return;
  const d = await getDl();
  if (d) {
    try { await d.save({ filename: name, data }); say('Сохранено: ' + name); } catch (e) { say(DL_ERR[e && e.code] || `Не получилось сохранить (${e && e.code || 'ошибка'}).`); }
    return;
  }
  if (window.claude) { say('Скачивание недоступно в этом окне. Откройте страницу в Chrome.'); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000); say('Сохранено: ' + name);
}
let downloading = false;
async function saveMany(list, before = '') {
  if (downloading || !list.length) return;
  downloading = true; $('dlAll').disabled = true;
  try {
    if (await shareToPhotos(list)) return;
    for (const [i, r] of list.entries()) {
      await saveFile(r.out, r.blob, false);
      say(`Скачиваю ${i + 1} из ${list.length}…`);
      if (i + 1 < list.length) await new Promise(ok => setTimeout(ok, DL_PAUSE));
    }
    say(`${before} Скачано: ${list.length}.${list.length > 1 ? ' Если браузер спросит про несколько файлов, нажмите «Разрешить».' : ''}`.trim());
  } finally { downloading = false; $('dlAll').disabled = false; }
}
async function downloadOne() {
  const it = curItem(); if (!it || busy) return;
  const ready = results.get(it.key);
  if (!ready || ready.sig !== sig(it.key)) {
    setBusy(true); $('run').disabled = true; say('Обрабатываю это фото…');
    let ok = true;
    try { await processOne(it); } catch (e) { ok = false; }
    setBusy(false); showResults(); syncPhoto();
    if (!ok) { say('Это фото не открылось.'); return; }
  }
  const named = exportList().find(r => r.key === it.key);
  await saveFile(named ? named.out : it.file.name.replace(/\.[^.]+$/, '') + '_fertig.jpg', results.get(it.key).blob);
}
function resultFigure(r) {
  const [fig, img, cap, sp, row, btn, gpt] = ['figure', 'img', 'figcaption', 'span', 'div', 'button', 'a'].map(t => document.createElement(t));
  img.alt = ''; img.loading = 'lazy'; img.src = r.url; sp.textContent = r.out;
  btn.textContent = '⬇'; btn.setAttribute('aria-label', 'Скачать ' + r.out); btn.addEventListener('click', () => saveFile(r.out, r.blob));
  Object.assign(gpt, { textContent: 'GPT', href: 'https://chatgpt.com/', target: '_blank', rel: 'noopener' }); gpt.setAttribute('aria-label', 'Скопировать текст и открыть ChatGPT: ' + r.out);
  gpt.addEventListener('click', () => copyPrompt(mkPrompt(meta(r.key).room)));
  row.append(btn, gpt); cap.append(sp, row); fig.append(img, cap);
  return fig;
}
function showResults() {
  const list = exportList(), stale = list.filter(r => r.stale).length;
  $('results').style.display = list.length ? 'block' : 'none';
  $('sumRes').textContent = `${list.length} шт.`;
  $('staleNote').hidden = !stale; $('staleNote').textContent = `Изменены после обработки: ${stale}. Нажмите «Обработать» ещё раз.`;
  const old = list.filter(r => !items.some(x => x.key === r.key)).length;
  $('oldNote').hidden = !old; $('oldNote').textContent = `С прошлого раза здесь осталось фото: ${old}. Новая квартира? Нажмите «Очистить» вверху, иначе старые скачаются вместе с новыми.`;
  $('dlAll').textContent = `Скачать все фото (${list.length})`;
  $('thumbs').replaceChildren(...list.map(resultFigure));
}

/* ---------- ChatGPT ---------- */
const mkPrompt = room => `Edit this ONE attached photo for an honest real estate listing (Exposé). Make exactly one result image. Same aspect ratio, camera viewpoint and crop, highest resolution.
REMOVE only loose personal belongings: ${roomOf(room)[3] || ANY_CLUTTER}. Remove them from mirror reflections too. Rebuild the plain surface behind them.
KEEP EXACTLY: room size and proportions, tiles and joints, walls, floor, sink, taps, toilet, bathtub, glass, mirrors, radiators, wall sockets and switches (same number, position and shape; only unplug chargers), hooks (remove only what hangs on them), rails, the toilet paper holder with its roll, doors, handles, windows and the view outside, ceiling and floor lamps, furniture, desks, chairs, pictures, carpets, rugs and bath mats. If unsure whether an item is fixed, keep it.
NEVER add, move or replace anything. Never repair or hide damage. Natural brightness, real textures, not overly white or glossy.`;
let promptEdited = false;
function setPrompt() { const it = curItem(); if (!promptEdited) $('gptPrompt').value = mkPrompt(it ? meta(it.key).room : ''); }
const COPIED = 'Текст скопирован. В новом чате ChatGPT прикрепите ОДНО фото и вставьте текст.';
async function copyPrompt(text) {
  try { await navigator.clipboard.writeText(text); say(COPIED); }
  catch (e) {
    /* запасной путь: старый Safari и страницы без доступа к буферу */
    const was = $('dGpt').open, kept = $('gptPrompt').value;
    $('dGpt').open = true; $('gptPrompt').value = text; $('gptPrompt').select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    if (!ok) { say('Не скопировалось: текст выделен, скопируйте вручную.'); return; }
    $('gptPrompt').value = kept; $('dGpt').open = was; say(COPIED);
  }
}

/* ---------- События ---------- */
DEFS.forEach(([k]) => $('s-' + k).addEventListener('input', e => change({ [k]: +e.target.value, preset: '' })));
$('straighten').addEventListener('change', e => change({ straighten: e.target.checked }));
$('force').addEventListener('input', e => change({ force: +e.target.value }));
$('size').addEventListener('change', e => change({ size: +e.target.value }));
$('q').addEventListener('change', e => change({ q: +e.target.value }));
$('presets').addEventListener('click', e => { const p = e.target.closest('[data-p]'); if (p) change({ ...PRESETS[p.dataset.p], preset: p.dataset.p }); });
$('wipe').addEventListener('input', e => $('stage').style.setProperty('--cut', e.target.value + '%'));
['rot', 'key'].forEach(k => $('p-' + k).addEventListener('input', e => { editMeta({ [k]: +e.target.value }); schedule(); }));
$('p-room').addEventListener('change', e => { editMeta({ room: e.target.value }); promptEdited = false; setPrompt(); showResults(); });
$('star').addEventListener('click', () => { const it = curItem(); if (it) { editMeta({ star: !meta(it.key).star }); showResults(); } });
$('cover').addEventListener('click', () => {
  const it = curItem(); if (!it) return;
  const on = !meta(it.key).cover;
  META = Object.fromEntries(Object.entries(META).map(([k, m]) => [k, { ...m, cover: false }]));
  editMeta({ cover: on, star: on || meta(it.key).star }); showResults();
});
$('resetPhoto').addEventListener('click', () => { editMeta({ rot: 0, key: 0 }); schedule(); });
$('nextPhoto').addEventListener('click', () => goTo(cur + 1));
$('gptPrompt').addEventListener('input', () => { promptEdited = true; });
['gptGo', 'gptCopy'].forEach(id => $(id).addEventListener('click', () => copyPrompt($('gptPrompt').value)));
/* общий текст: подходит к любому скачанному фото, комната не важна */
$('gptAny').addEventListener('click', () => copyPrompt(mkPrompt('')));
$('dlOne').addEventListener('click', downloadOne); $('dlAll').addEventListener('click', () => saveMany(exportList()));
$('pickInput').addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); if (!busy && e.dataTransfer) addFiles([...e.dataTransfer.files]); });
$('run').addEventListener('click', runAll);
$('erOpen').addEventListener('click', openEraser); $('erReset').addEventListener('click', resetEraser);
let armedTimer = 0;
function disarm() { clearTimeout(armedTimer); armedTimer = 0; $('clear').textContent = 'Очистить'; }
$('clear').addEventListener('click', () => {
  if (armedTimer) { disarm(); clearAll(); return; }
  $('clear').textContent = 'Точно удалить?'; armedTimer = setTimeout(disarm, CONFIRM_MS);
});

/* на iPhone оставляем image/*: система сама отдаёт JPG вместо HEIC; на Android расширения ломают выбор из галереи */
if (DESKTOP) $('pickInput').accept = 'image/*,.heic,.heif';
syncSettings(); syncPhoto(); setPrompt();
Foto.db.sources().then(l => { (l || []).forEach(c => { if (!cleaned.has(c.key)) cleaned.set(c.key, c); }); if (items.length) { syncPhoto(); preview(); } }, () => { /* нет хранилища */ });
Foto.db.all().then(list => {
  if (!list || !list.length) return;
  list.forEach(r => { if (!results.has(r.key)) results.set(r.key, { ...r, url: URL.createObjectURL(r.thumb) }); });
  showResults(); syncRun(); say(`С прошлого раза сохранены готовые фото: ${list.length}. Они внизу. Новая квартира: нажмите «Очистить».`);
}, () => { /* нет доступа к хранилищу: начинаем с пустого списка */ });
}
