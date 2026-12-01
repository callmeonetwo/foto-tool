/* Вклейка ответа модели: совмещение, подгонка света, только закрашенные пиксели.
   Чистые функции над RGBA. Вставляется в index.html командой: node build.mjs */
const Patch = (() => {
  const MIN_CROP = 256, CONTEXT = .8, MAX_SIDE = 1024, MIN_SIDE = 256, STEP = 16;
  const GRID = 512, BLOCK = 40, STRIDE = 32, SEARCH = 7, MIN_TEXTURE = 60, MIN_BLOCKS = 6;
  const FIELD = 128, MAX_DIFF = 60, OUTLIER = 28;

  /** Кусок фото вокруг закрашенного: box = [x0,y0,x1,y1] */
  function cropFor([x0, y0, x1, y1], W, H) {
    const s = Math.max(MIN_CROP, W * .18, Math.max(x1 - x0, y1 - y0) * (1 + CONTEXT));
    const w = Math.min(W, Math.round(s)), h = Math.min(H, Math.round(s));
    const at = (a, b, len, max) => Math.round(Math.max(0, Math.min(max - len, (a + b - len) / 2)));
    return { x: at(x0, x1, w, W), y: at(y0, y1, h, H), w, h };
  }
  /** Размер для модели: длинная сторона 1024, кратно 16 */
  function modelSize(w, h) {
    const k = MAX_SIDE / Math.max(w, h), f = v => Math.max(MIN_SIDE, Math.min(MAX_SIDE, Math.round(v * k / STEP) * STEP));
    return { w: f(w), h: f(h) };
  }

  /* ---------- Вспомогательное ---------- */
  function shrink(px, w, h, gw, gh, ch) { // усреднение по клеткам
    const out = new Float32Array(gw * gh * ch), n = new Float32Array(gw * gh), stride = px.length / (w * h);
    if (gw > w || gh > h) { // кусок меньше сетки: растягиваем, иначе в клетках будут дыры
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let c = 0; c < ch; c++) out[(y * gw + x) * ch + c] = sample(px, w, h, (x + .5) * w / gw - .5, (y + .5) * h / gh - .5, c, stride);
      return out;
    }
    for (let y = 0; y < h; y++) {
      const gy = Math.min(gh - 1, y * gh / h | 0);
      for (let x = 0; x < w; x++) {
        const g = gy * gw + Math.min(gw - 1, x * gw / w | 0), i = (y * w + x) * stride;
        n[g]++; for (let c = 0; c < ch; c++) out[g * ch + c] += px[i + c];
      }
    }
    for (let g = 0; g < n.length; g++) if (n[g]) for (let c = 0; c < ch; c++) out[g * ch + c] /= n[g];
    return out;
  }
  function blur(src, w, h, r) { // два прохода box-размытия, края повторяются
    let a = src;
    for (let pass = 0; pass < 2; pass++) for (const vertical of [false, true]) {
      const b = new Float32Array(w * h), len = vertical ? h : w, lines = vertical ? w : h, st = vertical ? w : 1, ln = vertical ? 1 : w;
      for (let l = 0; l < lines; l++) {
        const at = i => a[l * ln + Math.max(0, Math.min(len - 1, i)) * st];
        let s = 0; for (let i = -r; i <= r; i++) s += at(i);
        for (let i = 0; i < len; i++) { b[l * ln + i * st] = s / (2 * r + 1); s += at(i + r + 1) - at(i - r); }
      }
      a = b;
    }
    return a;
  }
  function sample(f, w, h, x, y, c, stride) {
    const X = Math.max(0, Math.min(w - 1, x)), Y = Math.max(0, Math.min(h - 1, y)), x0 = X | 0, y0 = Y | 0, x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), u = X - x0, v = Y - y0;
    const g = (a, b) => f[(b * w + a) * stride + c];
    return (g(x0, y0) * (1 - u) + g(x1, y0) * u) * (1 - v) + (g(x0, y1) * (1 - u) + g(x1, y1) * u) * v;
  }
  const IDENTITY = [1, 0, 0, 0, 1, 0];
  function solve3(A, b) { // 3×3, Крамер
    const d = m => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]), D = d(A);
    if (Math.abs(D) < 1e-9) return null;
    return [0, 1, 2].map(k => d(A.map((v, i) => i % 3 === k ? b[i / 3 | 0] : v)) / D);
  }

  /* ---------- Совмещение ---------- */
  function detail(px, w, h, gw, gh) { // яркость без плавной части
    const s = shrink(px, w, h, gw, gh, 3), g = new Float32Array(gw * gh);
    for (let i = 0; i < g.length; i++) g[i] = .3 * s[i * 3] + .59 * s[i * 3 + 1] + .11 * s[i * 3 + 2];
    const b = blur(g, gw, gh, 8);
    return g.map((v, i) => Math.max(-40, Math.min(40, v - b[i])));
  }
  function blockShift(A, B, gw, gh, bx, by) {
    let tex = 0;
    for (let y = by; y < by + BLOCK; y += 2) for (let x = bx; x < bx + BLOCK; x += 2) tex += A[y * gw + x] ** 2;
    if (tex / (BLOCK * BLOCK / 4) < MIN_TEXTURE) return null;
    const cost = (dx, dy) => {
      let s = 0;
      for (let y = by; y < by + BLOCK; y += 2) for (let x = bx; x < bx + BLOCK; x += 2) s += Math.abs(A[y * gw + x] - B[(y + dy) * gw + x + dx]);
      return s;
    };
    let best = [0, 0, Infinity];
    for (let dy = -SEARCH; dy <= SEARCH; dy++) for (let dx = -SEARCH; dx <= SEARCH; dx++) { const c = cost(dx, dy); if (c < best[2]) best = [dx, dy, c]; }
    const [dx, dy, c] = best;
    if (Math.abs(dx) === SEARCH || Math.abs(dy) === SEARCH) return null;
    const sub = (l, r) => { const q = l + r - 2 * c; return q > 0 ? (l - r) / (2 * q) : 0; };
    return [bx + BLOCK / 2, by + BLOCK / 2, dx + sub(cost(dx - 1, dy), cost(dx + 1, dy)), dy + sub(cost(dx, dy - 1), cost(dx, dy + 1))];
  }
  function fitAffine(pts) {
    let keep = pts, M = null;
    for (let it = 0; it < 6; it++) {
      if (keep.length < MIN_BLOCKS) return null;
      const A = new Array(9).fill(0), bx = [0, 0, 0], by = [0, 0, 0];
      for (const [x, y, dx, dy] of keep) { const v = [x, y, 1]; for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) A[i * 3 + j] += v[i] * v[j]; bx[i] += v[i] * (x + dx); by[i] += v[i] * (y + dy); } }
      const p = solve3(A, bx), q = solve3(A, by);
      if (!p || !q) return null;
      M = [...p, ...q];
      const errs = pts.map(([x, y, dx, dy]) => Math.hypot(M[0] * x + M[1] * y + M[2] - x - dx, M[3] * x + M[4] * y + M[5] - y - dy));
      const med = [...errs].sort((a, b) => a - b)[errs.length >> 1], lim = Math.max(.8, 2 * med);
      keep = pts.filter((_, i) => errs[i] <= lim);
    }
    return M;
  }
  /** Куда сместилась точка исходника в ответе модели: [a,b,c,d,e,f] в долях кадра */
  function align(orig, w, h, gen, gwid, ghei, mask) {
    const k = GRID / Math.max(w, h), gw = Math.round(w * k), gh = Math.round(h * k);
    const A = detail(orig, w, h, gw, gh), B = detail(gen, gwid, ghei, gw, gh), m = shrink(mask, w, h, gw, gh, 1), pts = [];
    for (let y = SEARCH + 1; y + BLOCK + SEARCH + 1 < gh; y += STRIDE) for (let x = SEARCH + 1; x + BLOCK + SEARCH + 1 < gw; x += STRIDE) {
      let hit = false;
      for (let j = y; j < y + BLOCK && !hit; j += 4) for (let i = x; i < x + BLOCK && !hit; i += 4) hit = m[j * gw + i] > 8;
      const s = hit ? null : blockShift(A, B, gw, gh, x, y);
      if (s) pts.push(s);
    }
    const M = fitAffine(pts);
    if (!M) return IDENTITY;
    return [M[0], M[1] * gh / gw, M[2] / gw, M[3] * gw / gh, M[4], M[5] / gh];
  }

  /* ---------- Свет ---------- */
  /** Плавная поправка цвета по незакрашенным местам: поле FIELD×… из 3 каналов */
  function lightField(orig, w, h, gen, gwid, ghei, mask, M) {
    const k = FIELD / Math.max(w, h), gw = Math.max(8, Math.round(w * k)), gh = Math.max(8, Math.round(h * k));
    const a = shrink(orig, w, h, gw, gh, 3), m = shrink(mask, w, h, gw, gh, 1), sm = shrink(gen, gwid, ghei, gw, gh, 3), d = new Float32Array(gw * gh * 3), ok = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const u = (x + .5) / gw, v = (y + .5) / gh, sx = (M[0] * u + M[1] * v + M[2]) * gw - .5, sy = (M[3] * u + M[4] * v + M[5]) * gh - .5, i = y * gw + x;
      for (let c = 0; c < 3; c++) d[i * 3 + c] = a[i * 3 + c] - sample(sm, gw, gh, sx, sy, c, 3);
    }
    const near = blur(m, gw, gh, 1), free = [];
    for (let i = 0; i < ok.length; i++) if (near[i] < 2) free.push(i);
    const med = [0, 1, 2].map(c => { const v = free.map(i => d[i * 3 + c]).sort((p, q) => p - q); return v.length ? v[v.length >> 1] : 0; });
    for (const i of free) if ([0, 1, 2].every(c => Math.abs(d[i * 3 + c] - med[c]) < OUTLIER)) ok[i] = 1;
    const [nN, wide] = [6, 24].map(r => blur(ok, gw, gh, r)), out = new Float32Array(gw * gh * 3);
    for (let c = 0; c < 3; c++) {
      const v = ok.map((o, i) => o * Math.max(-MAX_DIFF, Math.min(MAX_DIFF, d[i * 3 + c]))), [vN, vW] = [6, 24].map(r => blur(v, gw, gh, r));
      for (let i = 0; i < ok.length; i++) {
        const t = nN[i] / (nN[i] + .1), far = wide[i] > 1e-3 ? vW[i] / wide[i] : med[c];
        out[i * 3 + c] = t * (nN[i] > 1e-3 ? vN[i] / nN[i] : far) + (1 - t) * far;
      }
    }
    return { f: out, w: gw, h: gh };
  }

  /** orig: RGBA куска w×h, gen: RGBA ответа gw×gh, mask: 255 = закрашено. Возвращает новый RGBA */
  function apply(orig, w, h, gen, gw, gh, mask) {
    const M = align(orig, w, h, gen, gw, gh, mask), L = lightField(orig, w, h, gen, gw, gh, mask, M);
    const r = Math.max(1, Math.round(Math.max(w, h) / 320)), alpha = blur(Float32Array.from(mask), w, h, r), out = new Uint8ClampedArray(orig);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, al = Math.min(1, alpha[i] / 255);
      if (al < .004) continue;
      const u = (x + .5) / w, v = (y + .5) / h, sx = (M[0] * u + M[1] * v + M[2]) * gw - .5, sy = (M[3] * u + M[4] * v + M[5]) * gh - .5;
      for (let c = 0; c < 3; c++) {
        const g = sample(gen, gw, gh, sx, sy, c, 4) + sample(L.f, L.w, L.h, u * L.w - .5, v * L.h - .5, c, 3);
        out[i * 4 + c] = orig[i * 4 + c] * (1 - al) + g * al;
      }
    }
    return out;
  }
  return { cropFor, modelSize, align, apply };
})();
