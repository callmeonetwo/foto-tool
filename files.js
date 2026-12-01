/* Файлы с iPhone: HEIC → JPG и сохранение в «Фото» через «Поделиться».
   Вставляется в index.html командой: node build.mjs */
const Files = (() => {
  const HEIC_LIB = 'vendor/heic-to.js', JPG_QUALITY = .92, CONVERT_TIMEOUT_MS = 60000;
  const isHeic = file => /^image\/hei[cf]/i.test(file.type || '') || /\.hei[cf]$/i.test(file.name || '');
  const jpgName = name => name.replace(/\.[^.]+$/, '') + '.jpg';
  /* iPad представляется как Mac, его выдаёт сенсорный экран */
  const isIOS = nav => /iP(hone|ad|od)/.test(nav.userAgent || '') || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);

  /* shared | cancelled | blocked (нет нажатия пользователя) | failed | unsupported */
  async function share(nav, files) {
    if (!nav.share || !nav.canShare || !nav.canShare({ files })) return 'unsupported';
    try { await nav.share({ files }); return 'shared'; }
    catch (e) {
      const name = e && e.name;
      return name === 'AbortError' ? 'cancelled' : name === 'NotAllowedError' ? 'blocked' : 'failed';
    }
  }

  /* зависший конвертер не должен держать очередь добавления вечно */
  function withTimeout(promise, ms) {
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('слишком долго')), ms); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
  }

  /* у настоящего HEIC в байтах 4–7 стоит «ftyp»; JPG, переименованный в .heic, сюда не попадает */
  async function isHeif(file) {
    const head = new Uint8Array(await file.slice(4, 8).arrayBuffer());
    return String.fromCharCode(...head) === 'ftyp';
  }
  async function decodes(file) {
    try { (await createImageBitmap(file)).close(); return true; } catch (e) { return false; }
  }
  let lib = null;
  /* конвертер весит 3 МБ и нужен редко: грузится при первом HEIC */
  function loadLib() {
    if (lib) return lib;
    lib = new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = HEIC_LIB;
      s.onload = () => (window.HeicTo ? ok(window.HeicTo) : no(new Error('конвертер HEIC не загрузился')));
      s.onerror = () => no(new Error('конвертер HEIC не загрузился: нет сети'));
      document.head.append(s);
    });
    lib.catch(() => { lib = null; }); /* при следующем HEIC попробуем ещё раз */
    return lib;
  }
  async function convert(file) {
    const heicTo = await loadLib();
    return withTimeout(heicTo({ blob: file, type: 'image/jpeg', quality: JPG_QUALITY }), CONVERT_TIMEOUT_MS);
  }

  /* Возвращает функцию «файл → фото, которое откроет этот браузер».
     Умеет ли браузер HEIC сам (Safari 17+), запоминается по первому настоящему HEIC:
     «да» после удачного открытия, «нет» только после удачной конвертации. */
  function makeReader(deps) {
    let native;
    return async file => {
      if (!isHeic(file) || !(await deps.isHeif(file))) return file;
      if (native === undefined ? await deps.decodes(file) : native) { native = true; return file; }
      const jpeg = await deps.convert(file);
      native = false;
      return new File([jpeg], jpgName(file.name), { type: 'image/jpeg', lastModified: file.lastModified });
    };
  }

  return { isHeic, jpgName, isIOS, share, withTimeout, isHeif, makeReader, readable: makeReader({ isHeif, decodes, convert }) };
})();
