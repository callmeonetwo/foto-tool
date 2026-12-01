/* Ластик: мазок пальцем → MI-GAN в worker. Вставляется в index.html командой: node build.mjs */
const Eraser = (() => {
  const $ = id => document.getElementById(id);
  const PARTS = ['vendor/migan.part1.bin', 'vendor/migan.part2.bin'], WASM = 'vendor/ort-wasm.bin';
  const MAX_SIDE = 4000, MIN_CROP = 512, CONTEXT = 1.1, MAX_UNDO = 12, MAX_ZOOM = 8;
  let worker = null, ready = null, waiting = null;
  let st = null; // состояние открытого редактора

  /* ---------- Сервер ИИ ---------- */
  const LOCAL = ['127.0.0.1', 'localhost'].includes(location.hostname);
  const AI_URL = LOCAL ? 'http://127.0.0.1:8787/' : 'https://foto.mira-foto.workers.dev/', AI_TIMEOUT = 60000, AI_JPEG = .95, SEEDS = [4, 2, 3, 33, 21, 7, 11, 5];
  const AI_ITEMS = [['flaschen', 'Флаконы, мыло'], ['kabel', 'Шнуры'], ['textil', 'Полотенца, одежда'], ['matte', 'Коврик'], ['schwamm', 'Мочалки'], ['kueche', 'Посуда, кухня'], ['klein', 'Бумаги, мелочи']];
  const AI_ERR = { code: 'Код не подошёл. Проверьте его и нажмите ещё раз.', quota: 'Бесплатный лимит на сегодня кончился. Завтра снова заработает, пока есть «Стереть на телефоне».', rate: 'Слишком часто. Подождите минуту.', net: 'Нет связи с сервером. Проверьте интернет.', model: 'ИИ сейчас не отвечает. Попробуйте ещё раз.' };
  const chosen = new Set();
  let code = '';
  try { code = localStorage.getItem('foto-kod') || ''; } catch (e) { /* хранилище недоступно */ }
  function setCode(v) { code = v.trim(); try { localStorage.setItem('foto-kod', code); } catch (e) { /* хранилище недоступно */ } }
  const fromLink = /^#kod=([\w-]{6,64})$/.exec(location.hash);
  if (fromLink) { setCode(fromLink[1]); history.replaceState(null, '', location.pathname + location.search); }
  async function askAI(jpeg, size, items, seed) {
    const form = new FormData();
    form.append('image', jpeg, 'in.jpg');
    for (const [k, v] of Object.entries({ width: size.w, height: size.h, items: items.join(','), seed })) form.append(k, String(v));
    let r;
    try { r = await fetch(AI_URL, { method: 'POST', headers: { 'x-code': code }, body: form, signal: AbortSignal.timeout(AI_TIMEOUT) }); } catch (e) { throw new Error('net'); }
    if (r.ok) return createImageBitmap(await r.blob()).catch(() => { throw new Error('model'); });
    const j = await r.json().catch(() => ({}));
    throw new Error(AI_ERR[j.error] ? j.error : 'model');
  }

  /* ---------- Модель ---------- */
  async function fetchParts(onProgress) {
    const urls = [WASM, ...PARTS], out = [];
    for (const [i, u] of urls.entries()) {
      onProgress(i / urls.length);
      const r = await fetch(u);
      if (!r.ok) throw new Error('Не загрузился файл модели');
      out.push(await r.arrayBuffer());
    }
    const total = out.slice(1).reduce((s, b) => s + b.byteLength, 0), model = new Uint8Array(total);
    let at = 0;
    for (const b of out.slice(1)) { model.set(new Uint8Array(b), at); at += b.byteLength; }
    return { wasm: out[0], model: model.buffer };
  }
  function call(msg, transfer) {
    return new Promise((ok, no) => { waiting = { ok, no }; worker.postMessage(msg, transfer); });
  }
  function boot(onProgress) {
    if (ready) return ready;
    ready = (async () => {
      const { wasm, model } = await fetchParts(onProgress);
      worker = new Worker('vendor/eraser-worker.js', { type: 'module' });
      worker.onmessage = e => { const w = waiting; waiting = null; if (w) e.data.err ? w.no(new Error(e.data.err)) : w.ok(e.data); };
      worker.onerror = e => { const w = waiting; waiting = null; if (w) w.no(new Error(e.message || 'worker')); };
      await call({ kind: 'init', wasm, model }, [wasm, model]);
    })();
    ready.catch(() => { if (worker) worker.terminate(); worker = null; ready = null; });
    return ready;
  }

  /* ---------- Геометрия мазков (координаты фото) ---------- */
  const bounds = s => {
    const xs = s.pts.map(p => p[0]), ys = s.pts.map(p => p[1]), r = s.w / 2;
    return [Math.min(...xs) - r, Math.min(...ys) - r, Math.max(...xs) + r, Math.max(...ys) + r];
  };
  const touch = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
  const join = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  function cluster(strokes) {
    let groups = strokes.map(s => ({ strokes: [s], box: bounds(s) }));
    for (let merged = true; merged;) {
      merged = false;
      for (let i = 0; i < groups.length && !merged; i++) for (let j = i + 1; j < groups.length && !merged; j++) {
        if (!touch(groups[i].box, groups[j].box)) continue;
        const g = { strokes: [...groups[i].strokes, ...groups[j].strokes], box: join(groups[i].box, groups[j].box) };
        groups = [...groups.filter((_, k) => k !== i && k !== j), g]; merged = true;
      }
    }
    return groups;
  }
  function cropFor([x0, y0, x1, y1], W, H) {
    const side = Math.max(MIN_CROP, Math.max(x1 - x0, y1 - y0) * (1 + CONTEXT));
    const w = Math.min(W, Math.round(side)), h = Math.min(H, Math.round(side));
    const x = Math.round(Math.max(0, Math.min(W - w, (x0 + x1 - w) / 2))), y = Math.round(Math.max(0, Math.min(H - h, (y0 + y1 - h) / 2)));
    return { x, y, w, h };
  }
  function drawStrokes(ctx, strokes) {
    ctx.lineCap = ctx.lineJoin = 'round';
    for (const s of strokes) {
      ctx.lineWidth = s.w; ctx.beginPath();
      s.pts.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p));
      if (s.pts.length === 1) ctx.lineTo(s.pts[0][0] + .01, s.pts[0][1]);
      ctx.stroke();
    }
  }
  function maskOf(strokes, c) {
    const m = Object.assign(document.createElement('canvas'), { width: c.w, height: c.h }), x = m.getContext('2d');
    x.translate(-c.x, -c.y); x.strokeStyle = '#fff'; drawStrokes(x, strokes);
    const d = x.getImageData(0, 0, c.w, c.h).data, out = new Uint8Array(c.w * c.h);
    for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3] > 60 ? 0 : 255;
    return out;
  }

  /* ---------- Редактор ---------- */
  const msg = t => { $('erMsg').textContent = t; };
  function redraw() {
    if (!st) return;
    const v = $('erView'), dpr = Math.min(2, devicePixelRatio || 1), bw = v.clientWidth, bh = v.clientHeight;
    if (v.width !== Math.round(bw * dpr) || v.height !== Math.round(bh * dpr)) { v.width = Math.round(bw * dpr); v.height = Math.round(bh * dpr); }
    const x = v.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, v.width, v.height);
    x.setTransform(st.k * dpr, 0, 0, st.k * dpr, st.tx * dpr, st.ty * dpr);
    x.imageSmoothingQuality = 'high'; x.drawImage(st.img, 0, 0);
    x.strokeStyle = 'rgba(255,60,60,.55)'; drawStrokes(x, st.live ? [...st.strokes, st.live] : st.strokes);
  }
  function fit() {
    const v = $('erView'); st.fit = Math.min(v.clientWidth / st.img.width, v.clientHeight / st.img.height);
    st.k = st.fit; st.tx = (v.clientWidth - st.img.width * st.k) / 2; st.ty = (v.clientHeight - st.img.height * st.k) / 2;
  }
  function syncButtons() {
    $('erUndo').disabled = st.busy || !(st.strokes.length || st.undo.length);
    $('erGo').disabled = st.busy || !st.strokes.length;
    $('erSave').disabled = st.busy || !st.undo.length;
    $('erClose').disabled = st.busy;
    $('aiGo').disabled = st.busy || !st.strokes.length; $('aiAgain').disabled = st.busy; $('aiAgain').hidden = !st.last || !!st.strokes.length;
    for (const b of $('aiItems').children) b.disabled = st.busy;
  }
  const at = e => { const r = $('erView').getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const toPhoto = ([x, y]) => [(x - st.tx) / st.k, (y - st.ty) / st.k];
  function down(e) {
    if (!st || st.busy) return;
    $('erView').setPointerCapture(e.pointerId); st.ptr.set(e.pointerId, at(e));
    if (st.ptr.size === 1) st.live = { w: +$('erBrush').value / st.k, pts: [toPhoto(at(e))] };
    else { st.live = null; st.pinch = pinchOf(); }
    redraw();
  }
  function pinchOf() {
    const [a, b] = [...st.ptr.values()];
    return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 };
  }
  function zoomAt(x, y, f) {
    const k = Math.max(st.fit, Math.min(st.fit * MAX_ZOOM, st.k * f)), r = k / st.k;
    st.tx = x - (x - st.tx) * r; st.ty = y - (y - st.ty) * r; st.k = k;
    if (k === st.fit) fit();
  }
  function move(e) {
    if (!st || !st.ptr.has(e.pointerId)) return;
    st.ptr.set(e.pointerId, at(e));
    if (st.ptr.size >= 2 && st.pinch) {
      const p = pinchOf(); st.tx += p.x - st.pinch.x; st.ty += p.y - st.pinch.y; zoomAt(p.x, p.y, p.d / st.pinch.d); st.pinch = p;
    } else if (st.live) st.live.pts.push(toPhoto(at(e)));
    redraw();
  }
  function up(e) {
    if (!st || !st.ptr.delete(e.pointerId)) return;
    if (st.live && !st.ptr.size) { st.strokes.push(st.live); st.live = null; syncButtons(); }
    if (!st.ptr.size) st.pinch = null;
    redraw();
  }
  async function erase() {
    const s = st; s.busy = true; syncButtons();
    try {
      msg('Загружаю ластик (первый раз около 40 МБ)…');
      await boot(f => msg(`Загружаю ластик: ${Math.round(f * 100)}%`));
      const groups = cluster(s.strokes), ctx = s.img.getContext('2d', { willReadFrequently: true }), patches = [];
      for (const [i, g] of groups.entries()) {
        msg(`Стираю ${i + 1} из ${groups.length}…`);
        const c = cropFor(g.box, s.img.width, s.img.height), before = ctx.getImageData(c.x, c.y, c.w, c.h);
        const rgba = new Uint8ClampedArray(before.data), mask = maskOf(g.strokes, c);
        const r = await call({ kind: 'run', w: c.w, h: c.h, rgba, mask }, [rgba.buffer, mask.buffer]);
        ctx.putImageData(new ImageData(r.rgba, c.w, c.h), c.x, c.y);
        patches.unshift({ x: c.x, y: c.y, before });
      }
      s.undo = [...s.undo, patches].slice(-MAX_UNDO); s.strokes = []; s.last = null;
      msg('Проверьте место. Осталось пятно: закрасьте его ещё раз.');
    } catch (e) {
      msg(location.protocol === 'file:' ? 'Ластик работает только по ссылке, не из файла.' : 'Ластик не запустился: ' + (e && e.message || e));
    }
    s.busy = false; if (st === s) { syncButtons(); redraw(); }
  }
  const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  async function cleanGroup(ctx, g, W, H, items) {
    const c = Patch.cropFor(g.box, W, H), size = Patch.modelSize(c.w, c.h), small = canvas(size.w, size.h), x = small.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high'; x.drawImage(ctx.canvas, c.x, c.y, c.w, c.h, 0, 0, size.w, size.h);
    const jpeg = await new Promise(r => small.toBlob(r, 'image/jpeg', AI_JPEG));
    if (!jpeg) throw new Error('model');
    const bmp = await askAI(jpeg, size, items, SEEDS[st.tries % SEEDS.length]);
    x.drawImage(bmp, 0, 0, size.w, size.h); bmp.close();
    const gen = x.getImageData(0, 0, size.w, size.h).data, before = ctx.getImageData(c.x, c.y, c.w, c.h), mask = maskOf(g.strokes, c).map(v => 255 - v);
    ctx.putImageData(new ImageData(Patch.apply(before.data, c.w, c.h, gen, size.w, size.h, mask), c.w, c.h), c.x, c.y);
    return { x: c.x, y: c.y, before };
  }
  const restore = (s, patches) => patches.forEach(q => s.img.getContext('2d').putImageData(q.before, q.x, q.y));
  function readyForAI() {
    if ($('aiCode').value) setCode($('aiCode').value);
    if (!chosen.size) { msg('Отметьте, что вы закрасили: флаконы, шнуры…'); return false; }
    if (!code) { $('aiCodeRow').hidden = false; $('aiCode').focus(); msg('Введите код доступа.'); return false; }
    return true;
  }
  async function cleanAI(strokes) {
    if (!readyForAI()) return;
    const s = st, groups = cluster(strokes), ctx = s.img.getContext('2d', { willReadFrequently: true }), patches = [];
    s.busy = true; s.strokes = strokes; syncButtons();
    try {
      for (const [i, g] of groups.entries()) {
        msg(`ИИ убирает ${i + 1} из ${groups.length}, около 5 секунд…`);
        patches.unshift(await cleanGroup(ctx, g, s.img.width, s.img.height, [...chosen]));
      }
      s.undo = [...s.undo, patches].slice(-MAX_UNDO); s.strokes = []; s.last = strokes;
      $('aiCodeRow').hidden = true; $('aiCode').value = '';
      msg('Проверьте: не изменились ли розетка, кран, плитка. Плохо: «Другой вариант» или «Отменить».');
    } catch (e) {
      restore(s, patches); s.last = null;
      if (e.message === 'code') $('aiCodeRow').hidden = false;
      msg(AI_ERR[e.message] || AI_ERR.model);
    }
    s.busy = false; syncButtons(); redraw();
  }
  function cleanAgain() {
    if (!readyForAI()) return;
    const strokes = st.last; restore(st, st.undo.pop()); st.last = null; st.tries++; cleanAI(strokes);
  }
  function undo() {
    if (st.strokes.length) st.strokes.pop();
    else { const p = st.undo.pop(); st.last = null; if (p) restore(st, p); }
    syncButtons(); redraw();
  }
  function close(result) {
    const s = st; st = null; $('eraserView').hidden = true; document.body.style.overflow = '';
    s.img.width = s.img.height = 0; s.done(result);
  }
  async function save() {
    st.busy = true; syncButtons();
    const blob = await new Promise(r => st.img.toBlob(r, 'image/jpeg', .95));
    if (!blob) { st.busy = false; syncButtons(); msg('Не хватило памяти, чтобы сохранить.'); return; }
    close(blob);
  }
  /* Возвращает Blob с очищенным фото или null */
  async function open(file) {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const img = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    const x = img.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, img.width, img.height); bmp.close();
    return new Promise(done => {
      st = { img, strokes: [], undo: [], live: null, ptr: new Map(), pinch: null, busy: false, last: null, tries: 0, done };
      $('eraserView').hidden = false; document.body.style.overflow = 'hidden';
      chosen.clear(); syncItems(); $('aiCodeRow').hidden = !!code;
      msg('Закрасьте вещь целиком, вместе с тенью, и отметьте, что это. Двумя пальцами: приблизить. «Убрать с ИИ» отправит этот кусок на сервер Cloudflare.');
      fit(); syncButtons(); redraw();
    });
  }
  function syncItems() { [...$('aiItems').children].forEach(b => b.setAttribute('aria-pressed', String(chosen.has(b.dataset.id)))); }
  $('aiItems').append(...AI_ITEMS.map(([id, name]) => {
    const b = Object.assign(document.createElement('button'), { className: 'btn ghost small', textContent: name });
    b.dataset.id = id; b.addEventListener('click', () => { if (!chosen.delete(id)) chosen.add(id); syncItems(); });
    return b;
  }));
  const v = $('erView');
  v.addEventListener('pointerdown', down); v.addEventListener('pointermove', move);
  v.addEventListener('pointerup', up); v.addEventListener('pointercancel', up);
  v.addEventListener('wheel', e => { if (!st) return; e.preventDefault(); zoomAt(...at(e), e.deltaY < 0 ? 1.15 : 1 / 1.15); redraw(); }, { passive: false });
  addEventListener('resize', () => { if (st) { fit(); redraw(); } });
  $('erGo').addEventListener('click', erase); $('aiGo').addEventListener('click', () => cleanAI(st.strokes)); $('aiAgain').addEventListener('click', cleanAgain); $('erUndo').addEventListener('click', undo);
  $('erSave').addEventListener('click', save); $('erClose').addEventListener('click', () => close(null));
  return { open, cluster, cropFor };
})();
