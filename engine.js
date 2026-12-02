/* Декодирование и рендер: worker, а без OffscreenCanvas — тот же код в странице.
   Плюс хранилище готовых фото. Вставляется в index.html командой: node build.mjs */
const Foto = (() => {
  function makeEngine(canvas, toBlob) {
    let cache = null;
    async function open(file, key, f35known) {
      if (cache && cache.key === key) return cache;
      if (cache) { cache.bmp.close(); cache = null; }
      const f35 = f35known || Core.readF35(await file.slice(0, 131072).arrayBuffer());
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return cache = { key, bmp, f35 };
    }
    function pixels(bmp, side) {
      const k = Math.min(1, side / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
      const c = canvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
      x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, w, h);
      return { img: x.getImageData(0, 0, w, h), w, h };
    }
    function shrink(src, w, h, side) {
      const k = Math.min(1, side / Math.max(w, h)), t = canvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))), x = t.getContext('2d');
      x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, t.width, t.height);
      return toBlob(t, .8);
    }
    function tiltOf(c) { const { img, w, h } = pixels(c.bmp, 640); return Core.analyze(img.data, w, h, c.f35); }
    return async m => {
      if (m.kind === 'thumb') {
        const bmp = await createImageBitmap(m.file, { imageOrientation: 'from-image' });
        try { return { blob: await shrink(bmp, bmp.width, bmp.height, m.side) }; } finally { bmp.close(); }
      }
      const c = await open(m.file, m.key, m.f35), auto = m.auto || tiltOf(c), { img, w, h } = pixels(c.bmp, m.side);
      const before = m.kind === 'preview' ? new Uint8ClampedArray(img.data) : null;
      const r = Core.process(img.data, w, h, m.o, auto, m.adj, c.f35);
      const info = { auto, w: r.w, h: r.h, bw: w, bh: h, full: Math.max(c.bmp.width, c.bmp.height), strength: r.strength, keep: r.keep };
      if (before) return { ...info, before, after: r.px };
      c.bmp.close(); cache = null;
      const out = canvas(r.w, r.h); out.getContext('2d').putImageData(new ImageData(r.px, r.w, r.h), 0, 0);
      return { ...info, blob: await toBlob(out, m.q), thumb: await shrink(out, r.w, r.h, 300) };
    };
  }

  const PRI = { preview: 0, export: 1, thumb: 2 };
  const queue = [];
  let active = null, worker = null, local = null, seq = 0;
  function bootWorker() {
    if (typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') return;
    const src = document.getElementById('core').textContent + ';const run=(' + makeEngine + ')((w,h)=>new OffscreenCanvas(w,h),(c,q)=>c.convertToBlob({type:"image/jpeg",quality:q}));' +
      'onmessage=async e=>{try{const r=await run(e.data);postMessage({r},r.before?[r.before.buffer,r.after.buffer]:[])}catch(x){postMessage({err:String(x&&x.message||x)})}}';
    try { worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))); } catch (e) { worker = null; return; }
    worker.onmessage = e => finish(e.data.err ? new Error(e.data.err) : null, e.data.r);
    worker.onerror = () => { worker.terminate(); worker = null; if (active) { queue.unshift(active); active = null; } pump(); };
  }
  function makeLocal() {
    return makeEngine((w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }),
      (c, q) => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('encode')), 'image/jpeg', q)));
  }
  function finish(err, r) { const a = active; active = null; if (a) (err ? a.no(err) : a.ok(r)); pump(); }
  function pump() {
    if (active || !queue.length) return;
    queue.sort((a, b) => a.pri - b.pri || a.id - b.id);
    active = queue.shift();
    if (worker) { worker.postMessage(active.msg); return; }
    local = local || makeLocal();
    local(active.msg).then(r => finish(null, r), e => finish(e));
  }
  function job(msg) {
    return new Promise((ok, no) => { queue.push({ msg, id: ++seq, pri: PRI[msg.kind], ok, no }); pump(); });
  }
  function dropThumbs() { for (let i = queue.length - 1; i >= 0; i--) if (queue[i].msg.kind === 'thumb') queue.splice(i, 1); }
  bootWorker();

  /* Готовые фото в IndexedDB: падение вкладки не теряет работу */
  const opened = new Promise(ok => {
    try {
      const r = indexedDB.open('foto', 2);
      r.onupgradeneeded = () => { for (const s of ['out', 'src']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'key' }); };
      r.onblocked = () => ok(null);
      r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
    } catch (e) { ok(null); }
  });
  async function tx(store, mode, fn) {
    const d = await opened; if (!d) return null;
    return new Promise((ok, no) => {
      const t = d.transaction(store, mode), q = fn(t.objectStore(store));
      t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error);
    });
  }
  const db = {
    all: () => tx('out', 'readonly', s => s.getAll()), put: v => tx('out', 'readwrite', s => s.put(v)),
    sources: () => tx('src', 'readonly', s => s.getAll()), putSource: v => tx('src', 'readwrite', s => s.put(v)), dropSource: k => tx('src', 'readwrite', s => s.delete(k)),
    clear: async () => { await tx('out', 'readwrite', s => s.clear()); await tx('src', 'readwrite', s => s.clear()); },
  };
  return { job, dropThumbs, db };
})();
