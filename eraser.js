/* Ластик: мазок пальцем → MI-GAN в worker. Вставляется в index.html командой: node build.mjs */
const Eraser = (() => {
  const $ = id => document.getElementById(id);
  const PARTS = ['vendor/migan.part1.bin', 'vendor/migan.part2.bin'], WASM = 'vendor/ort-wasm.bin';
  const MAX_SIDE = 4000, MIN_CROP = 512, CONTEXT = 1.1, MAX_UNDO = 12, MAX_ZOOM = 8;
  let worker = null, ready = null, waiting = null;
  let st = null; // состояние открытого редактора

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
      s.undo = [...s.undo, patches].slice(-MAX_UNDO); s.strokes = [];
      msg('Проверьте место. Осталось пятно: закрасьте его ещё раз.');
    } catch (e) {
      msg(location.protocol === 'file:' ? 'Ластик работает только по ссылке, не из файла.' : 'Ластик не запустился: ' + (e && e.message || e));
    }
    s.busy = false; if (st === s) { syncButtons(); redraw(); }
  }
  function undo() {
    if (st.strokes.length) st.strokes.pop();
    else { const p = st.undo.pop(); if (p) p.forEach(q => st.img.getContext('2d').putImageData(q.before, q.x, q.y)); }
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
      st = { img, strokes: [], undo: [], live: null, ptr: new Map(), pinch: null, busy: false, done };
      $('eraserView').hidden = false; document.body.style.overflow = 'hidden';
      msg('Закрасьте вещь целиком, вместе с тенью. Двумя пальцами: приблизить.');
      fit(); syncButtons(); redraw();
    });
  }
  const v = $('erView');
  v.addEventListener('pointerdown', down); v.addEventListener('pointermove', move);
  v.addEventListener('pointerup', up); v.addEventListener('pointercancel', up);
  v.addEventListener('wheel', e => { if (!st) return; e.preventDefault(); zoomAt(...at(e), e.deltaY < 0 ? 1.15 : 1 / 1.15); redraw(); }, { passive: false });
  addEventListener('resize', () => { if (st) { fit(); redraw(); } });
  $('erGo').addEventListener('click', erase); $('erUndo').addEventListener('click', undo);
  $('erSave').addEventListener('click', save); $('erClose').addEventListener('click', () => close(null));
  return { open, cluster, cropFor };
})();
