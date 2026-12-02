/* Ядро обработки: чистые функции над пикселями, без DOM.
   Источник правды. В index.html вставляется командой: node build.mjs */
const Core = (() => {
  const DEG = Math.PI / 180;
  const MAX_ROLL = 8, MAX_PITCH = 16;      // градусы: больше — считаем, что так задумано
  const MIN_KEEP = 0.62;                   // минимум площади кадра после кропа
  const MIN_SPREAD = 0.12;                 // доля ширины кадра между линиями: соседние линии не отличают завал от схождения
  const MIN_SHARE = 0.35;                  // доля длины линий, согласных с найденным наклоном; меньше — не крутим
  const CLARITY = .18;                     // лёгкий локальный контраст
  const NOISE_MAX = .0008;                 // потолок шумоподавления, чтобы не съесть швы плитки
  const SHARP_MAX = 3;                     // усиление мелких деталей при «Резкости» 100
  const SHARP_FLOOR = .02;                 // перепад яркости, ниже которого это шум или блоки JPEG
  const SHARP_LIMIT = .06;                 // потолок добавки у контрастного края: без каёмок
  const SHARP_SIDE = 1200;                 // на каждые столько пикселей длинной стороны радиус растёт на 1
  const DEFAULT_F35 = 26;                 // основная камера телефона
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

  /* ---------- EXIF: фокусное в 35 мм (0xA405) ---------- */
  function readF35(buf) {
    try {
      const v = new DataView(buf);
      if (v.getUint16(0) !== 0xFFD8) return 0;
      for (let p = 2; p + 4 < v.byteLength;) {
        const marker = v.getUint16(p), len = v.getUint16(p + 2);
        if (marker === 0xFFE1 && v.getUint32(p + 4) === 0x45786966) return f35FromTiff(v, p + 10);
        if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA) return 0;
        p += 2 + len;
      }
    } catch (e) { /* битый или обрезанный EXIF — берём значение по умолчанию */ }
    return 0;
  }
  function f35FromTiff(v, t) {
    const le = v.getUint16(t) === 0x4949;
    const u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
    const find = (ifd, tag) => {
      const n = u16(ifd);
      for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (u16(e) === tag) return e + 8; }
      return 0;
    };
    const sub = find(u32(4), 0x8769);
    if (!sub) return 0;
    const at = find(u32(sub), 0xA405);
    return at ? u16(at) : 0;
  }

  /* ---------- Отрезки, близкие к вертикали ---------- */
  function grayOf(d, w, h) {
    const g = new Float32Array(w * h);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2];
    return g;
  }
  function verticalEdges(g, w, h) {
    const ang = new Float32Array(w * h), mag = new Float32Array(w * h), keep = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      let gx = (g[p - w + 1] + 2 * g[p + 1] + g[p + w + 1]) - (g[p - w - 1] + 2 * g[p - 1] + g[p + w - 1]);
      let gy = (g[p + w - 1] + 2 * g[p + w] + g[p + w + 1]) - (g[p - w - 1] + 2 * g[p - w] + g[p - w + 1]);
      const m = Math.hypot(gx, gy);
      if (m < 40 || Math.abs(gy) > Math.abs(gx) * .5) continue;
      if (gx < 0) { gx = -gx; gy = -gy; }
      ang[p] = Math.atan2(gy, gx); mag[p] = m;
    }
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (mag[p] && mag[p] >= mag[p - 1] && mag[p] > mag[p + 1]) keep[p] = 1;
    }
    return { ang, keep };
  }
  function growRegion(p0, w, ang, keep, used) {
    const q = [p0]; used[p0] = 1;
    let mean = ang[p0];
    for (let i = 0; i < q.length; i++) {
      const p = q[i];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -1; dx <= 1; dx++) {
        const n = p + dy * w + dx;
        if (n < 0 || n >= keep.length || !keep[n] || used[n] || Math.abs(ang[n] - mean) > 10 * DEG) continue;
        used[n] = 1; q.push(n); mean += (ang[n] - mean) / Math.min(q.length, 40);
      }
    }
    return q;
  }
  function fitSegment(q, w) {
    let sx = 0, sy = 0, sxy = 0, syy = 0, y0 = 1e9, y1 = -1e9;
    for (const p of q) { const y = (p / w) | 0, x = p - y * w; sx += x; sy += y; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const n = q.length, mx = sx / n, my = sy / n;
    for (const p of q) { const y = (p / w) | 0, x = p - y * w; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
    if (!syy) return null;
    const k = sxy / syy;
    let err = 0;
    for (const p of q) { const y = (p / w) | 0, x = p - y * w; err += (x - mx - k * (y - my)) ** 2; }
    return { x: mx, y: my, k, len: y1 - y0, rms: Math.sqrt(err / n) };
  }
  function findSegments(d, w, h) {
    const { ang, keep } = verticalEdges(grayOf(d, w, h), w, h), used = new Uint8Array(w * h), out = [];
    const minLen = Math.max(18, h * .07);
    for (let p = 0; p < keep.length; p++) {
      if (!keep[p] || used[p]) continue;
      const q = growRegion(p, w, ang, keep, used);
      if (q.length < minLen * .6) continue;
      const s = fitSegment(q, w);
      if (s && s.len >= minLen && s.rms < 1.2 && Math.abs(s.k) < .45) out.push(s);
    }
    return out.sort((a, b) => b.len - a.len).slice(0, 160);
  }

  /* ---------- Наклон камеры по вертикалям ----------
     Направление «вверх» d=(a,-1,c) в координатах камеры. Точка схода (f*a/c, -f/c);
     наклон линии в точке (x,y): dx/dy = (x*c - f*a) / (y*c + f). */
  const predicted = (s, f, a, c) => (s.X * c - f * a) / (s.Y * c + f);
  function solve2(segs, f, wts) {
    let A = 0, B = 0, C = 0, U = 0, V = 0;
    segs.forEach((s, i) => {
      // k*(Y*c+f) = X*c - f*a  →  f*a + (k*Y - X)*c = -k*f
      const p = f, q = s.k * s.Y - s.X, r = -s.k * f, t = wts[i];
      A += t * p * p; B += t * p * q; C += t * q * q; U += t * p * r; V += t * q * r;
    });
    const det = A * C - B * B;
    if (Math.abs(det) < 1e-9 * A * C) return null;
    return { a: (U * C - V * B) / det, c: (A * V - B * U) / det };
  }
  function estimateTilt(d, w, h, f35) {
    const f = focalPx(w, h, f35), none = { roll: 0, pitch: 0, support: 0 };
    const segs = findSegments(d, w, h).map(s => ({ ...s, X: s.x - w / 2, Y: s.y - h / 2 }));
    if (segs.length < 3) return none;
    const TOL = .02, all = segs.reduce((t, s) => t + s.len, 0);
    const top = segs.slice(0, 60);
    let best = null, bestScore = 0;
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) {
      if (Math.abs(top[i].X - top[j].X) < w * MIN_SPREAD) continue;
      const m = solve2([top[i], top[j]], f, [1, 1]);
      if (!m || !plausible(m)) continue;
      let sc = 0;
      for (const s of segs) { const e = Math.abs(predicted(s, f, m.a, m.c) - s.k); if (e < TOL) sc += s.len * (1 - e / TOL); }
      sc *= 1 - .25 * Math.hypot(m.a, m.c);
      if (sc > bestScore) { bestScore = sc; best = m; }
    }
    /* мало линий или они спорят друг с другом (лестница сверху, скошенные стены): лучше не трогать, чем завалить кадр */
    if (!best || bestScore < h * .5 || bestScore < all * MIN_SHARE) return rollOnly(segs, w, h, all);
    for (let it = 0; it < 6; it++) {
      const wts = segs.map(s => { const e = (predicted(s, f, best.a, best.c) - s.k) / TOL; return Math.abs(e) < 1.5 ? s.len / (1 + e * e * 4) : 0; });
      const n = solve2(segs, f, wts);
      if (!n || !plausible(n)) break;
      best = n;
    }
    const roll = Math.atan(best.a) / DEG, pitch = Math.atan(best.c) / DEG;
    return { roll, pitch, support: bestScore / h };
  }
  const plausible = m => Math.abs(m.a) < Math.tan(MAX_ROLL * DEG) && Math.abs(m.c) < Math.tan(MAX_PITCH * DEG);
  /* Запасной путь, когда точка схода не нашлась: общий наклон почти параллельных вертикалей.
     Крутим, только если согласных линий больше половины от ВСЕХ найденных (включая крутые) и они
     разнесены по ширине кадра. Если камера смотрит круто вниз или вверх, стены расходятся веером,
     и пучок линий у одной стены не означает завал горизонта. */
  function rollOnly(segs, w, h, all) {
    const none = { roll: 0, pitch: 0, support: 0 };
    const ks = segs.filter(s => Math.abs(s.k) < Math.tan(MAX_ROLL * DEG)).sort((p, q) => p.k - q.k);
    if (ks.length < 3) return none;
    const med = ks[ks.length >> 1].k, agree = ks.filter(s => Math.abs(s.k - med) < .03);
    const sw = agree.reduce((t, s) => t + s.len, 0), sk = agree.reduce((t, s) => t + s.k * s.len, 0);
    const xs = agree.map(s => s.x), spread = Math.max(...xs) - Math.min(...xs);
    if (sw < h * .5 || sw < all * .5 || spread < w * MIN_SPREAD) return none;
    return { roll: -Math.atan(sk / sw) / DEG, pitch: 0, support: sw / h };
  }
  const focalPx = (w, h, f35) => (f35 || DEFAULT_F35) / 36 * Math.max(w, h);

  /* ---------- Гомография H: выходной пиксель → исходный ---------- */
  const mul = (A, B) => { const r = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[j + 3] + A[i * 3 + 2] * B[j + 6]; return r; };
  function uprightRotation(roll, pitch) {
    // строки R: оси выровненной камеры в координатах исходной; R^T переводит выход → исходник
    const down = norm([-Math.tan(roll * DEG), 1, -Math.tan(pitch * DEG)]);
    const z = norm(cross([1, 0, 0], down)), x = cross(down, z);
    return [x[0], down[0], z[0], x[1], down[1], z[1], x[2], down[2], z[2]];
  }
  const norm = v => { const l = Math.hypot(...v); return v.map(t => t / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

  function planGeometry(W, H, tilt, f35) {
    const f = focalPx(W, H, f35);
    for (let s = 1; s > 0; s -= .1) {
      const M = uprightRotation(tilt.roll * s, tilt.pitch * s);
      const T = mul(M, [1 / f, 0, -W / 2 / f, 0, 1 / f, -H / 2 / f, 0, 0, 1]);
      const map = mul([f, 0, W / 2, 0, f, H / 2, 0, 0, 1], T);
      const rect = cropRect(map, W, H);
      if (rect && rect.w * rect.h >= MIN_KEEP * W * H) return { map, rect, strength: s };
    }
    return { map: [1, 0, 0, 0, 1, 0, 0, 0, 1], rect: { x: 0, y: 0, w: W, h: H }, strength: 0 };
  }
  function inside(m, x, y, W, H) {
    const z = m[6] * x + m[7] * y + m[8];
    if (z <= .05) return false;
    const u = (m[0] * x + m[1] * y + m[2]) / z, v = (m[3] * x + m[4] * y + m[5]) / z;
    return u >= -.01 && v >= -.01 && u <= W + .01 && v <= H + .01;
  }
  /* наибольший прямоугольник; пропорции могут уйти до ±14%, чтобы срезать меньше комнаты */
  const ASPECTS = [1, .93, 1.07, .88, 1.14];
  function cropRect(m, W, H) {
    const fits = (cx, cy, w, h) => [[-1, -1], [1, -1], [-1, 1], [1, 1]].every(([a, b]) => inside(m, cx + a * w / 2, cy + b * h / 2, W, H));
    let best = null;
    const scan = (x0, y0, step, n, aspects) => {
      for (const t of aspects) {
        const w = W * Math.sqrt(t), h = H / Math.sqrt(t);
        for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
          const cx = x0 + i * step * W, cy = y0 + j * step * H;
          let lo = 0, hi = 1.25;
          for (let q = 0; q < 12; q++) { const mid = (lo + hi) / 2; if (fits(cx, cy, w * mid, h * mid)) lo = mid; else hi = mid; }
          if (lo > 0 && (!best || lo > best.k)) best = { cx, cy, k: lo, t };
        }
      }
    };
    scan(W / 2, H / 2, .04, 6, ASPECTS);
    if (!best) return null;
    const t0 = best.t;
    scan(best.cx, best.cy, .008, 5, [t0, t0 * .98, t0 * 1.02].map(v => clamp(v, .86, 1.16)));
    const w = best.k * W * Math.sqrt(best.t), h = best.k * H / Math.sqrt(best.t);
    return { x: best.cx - w / 2, y: best.cy - h / 2, w, h };
  }
  function outSize(W, H, r) { const k = Math.min(W / r.w, H / r.h); return { w: Math.round(r.w * k), h: Math.round(r.h * k) }; }
  function warp(src, W, H, geo) {
    const { map: m, rect: r } = geo, { w: ow, h: oh } = outSize(W, H, r), out = new Uint8ClampedArray(ow * oh * 4), kx = r.w / ow, ky = r.h / oh;
    for (let y = 0, o = 0; y < oh; y++) {
      const Y = r.y + (y + .5) * ky;
      for (let x = 0; x < ow; x++, o += 4) {
        const X = r.x + (x + .5) * kx, z = 1 / (m[6] * X + m[7] * Y + m[8]);
        const u = clamp((m[0] * X + m[1] * Y + m[2]) * z - .5, 0, W - 1.001), v = clamp((m[3] * X + m[4] * Y + m[5]) * z - .5, 0, H - 1.001);
        const iu = u | 0, iv = v | 0, a = u - iu, b = v - iv, p = (iv * W + iu) * 4, q = p + W * 4;
        const w00 = (1 - a) * (1 - b), w10 = a * (1 - b), w01 = (1 - a) * b, w11 = a * b;
        out[o] = src[p] * w00 + src[p + 4] * w10 + src[q] * w01 + src[q + 4] * w11 + .5;
        out[o + 1] = src[p + 1] * w00 + src[p + 5] * w10 + src[q + 1] * w01 + src[q + 5] * w11 + .5;
        out[o + 2] = src[p + 2] * w00 + src[p + 6] * w10 + src[q + 2] * w01 + src[q + 6] * w11 + .5;
        out[o + 3] = 255;
      }
    }
    return out;
  }

  /* ---------- Баланс белого: самый частый почти-нейтральный оттенок (стены, потолок) ---------- */
  function whiteBalance(d) {
    const N = 33, R = .5, hist = new Float64Array(N * N), bin = v => Math.round((v + R) / (2 * R) * (N - 1));
    const step = Math.max(1, Math.floor(d.length / 4 / 60000)) * 4, samples = [];
    for (let i = 0; i < d.length; i += step) {
      const r = d[i], g = d[i + 1], b = d[i + 2], Y = .299 * r + .587 * g + .114 * b;
      if (Y < 40 || Math.max(r, g, b) > 250 || Math.min(r, g, b) < 8) continue;
      const u = Math.log(r / g), v = Math.log(b / g);
      if (Math.abs(u) >= R || Math.abs(v) >= R) continue;
      const green = u + v; // отклонение от линии «тёплый — холодный»
      // вес почти не зависит от яркости: иначе маленькое окно перевешивает стены
      const w = Math.sqrt(Y / 255) * Math.exp(-((u * u + v * v) / .16)) * Math.exp(-(green * green) / .04);
      hist[bin(v) * N + bin(u)] += w; samples.push(u, v, w);
    }
    let bi = -1, bv = 0;
    for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
      let s = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += hist[(y + j) * N + x + i];
      if (s > bv) { bv = s; bi = y * N + x; }
    }
    if (bi < 0 || samples.length < 300) return [1, 1, 1];
    const u0 = (bi % N) / (N - 1) * 2 * R - R, v0 = ((bi / N) | 0) / (N - 1) * 2 * R - R;
    let su = 0, sv = 0, sw = 0;
    for (let i = 0; i < samples.length; i += 3) {
      if (Math.hypot(samples[i] - u0, samples[i + 1] - v0) > .06) continue;
      su += samples[i] * samples[i + 2]; sv += samples[i + 1] * samples[i + 2]; sw += samples[i + 2];
    }
    if (!sw) return [1, 1, 1];
    return [clamp(Math.exp(-su / sw), .72, 1.35), 1, clamp(Math.exp(-sv / sw), .72, 1.5)];
  }

  /* ---------- Карта освещённости: fast guided filter ---------- */
  function boxBlur(a, w, h, r) {
    const t = new Float32Array(w * h), o = new Float32Array(w * h), col = new Float32Array(w);
    for (let y = 0; y < h; y++) for (let x = 0, s = 0, n = 0; x < w + r; x++) {
      if (x < w) { s += a[y * w + x]; n++; }
      if (x - 2 * r - 1 >= 0) { s -= a[y * w + x - 2 * r - 1]; n--; }
      if (x - r >= 0) t[y * w + x - r] = s / n;
    }
    // по строкам, а не по столбцам: так быстрее на больших фото
    for (let y = 0, n = 0; y < h + r; y++) {
      if (y < h) { n++; for (let x = 0, p = y * w; x < w; x++) col[x] += t[p + x]; }
      if (y - 2 * r - 1 >= 0) { n--; for (let x = 0, p = (y - 2 * r - 1) * w; x < w; x++) col[x] -= t[p + x]; }
      if (y - r >= 0) for (let x = 0, p = (y - r) * w; x < w; x++) o[p + x] = col[x] / n;
    }
    return o;
  }
  /* Шумоподавление яркости: сила по самому фото (медиана дисперсии ровных мест) */
  function denoise(d, W, H) {
    const n = W * H, Y = new Float32Array(n);
    for (let i = 0, j = 0; j < n; i += 4, j++) Y[j] = (.299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]) / 255;
    const R = 2, v = new Float32Array(n);
    let m = boxBlur(Y, W, H, R);
    for (let j = 0; j < n; j++) v[j] = Y[j] * Y[j];
    const mm = boxBlur(v, W, H, R), smp = [];
    for (let j = 0; j < n; j++) v[j] = Math.max(0, mm[j] - m[j] * m[j]);
    for (let j = 0, st = Math.max(1, (n / 20000) | 0); j < n; j += st) if (m[j] > .08 && m[j] < .92) smp.push(v[j]);
    smp.sort((a, b) => a - b);
    const eps = smp.length ? clamp(smp[smp.length >> 1] * 3, 0, NOISE_MAX) : 0;
    if (eps < 1e-5) return d;
    const a = v;
    for (let j = 0; j < n; j++) { a[j] = v[j] / (v[j] + eps); m[j] *= 1 - a[j]; }
    const A = boxBlur(a, W, H, R), B = boxBlur(m, W, H, R);
    for (let i = 0, j = 0; j < n; i += 4, j++) {
      const dy = (A[j] * Y[j] + B[j] - Y[j]) * 255;
      d[i] += dy; d[i + 1] += dy; d[i + 2] += dy;
    }
    return d;
  }
  function lightMap(d, W, H) {
    const k = Math.min(1, 240 / Math.max(W, H)), w = Math.max(4, Math.round(W * k)), h = Math.max(4, Math.round(H * k));
    const Y = new Float32Array(w * h), n = new Uint16Array(w * h), st = Math.max(1, Math.floor(.5 / k));
    for (let y = 0; y < H; y += st) { const sy = Math.min(h - 1, (y * h / H) | 0); for (let x = 0; x < W; x += st) {
      const i = (y * W + x) * 4, j = sy * w + Math.min(w - 1, (x * w / W) | 0);
      Y[j] += .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]; n[j]++;
    } }
    for (let j = 0; j < Y.length; j++) Y[j] = n[j] ? Y[j] / n[j] / 255 : .5;
    const r = Math.max(3, Math.round(Math.max(w, h) / 14)), EPS = .012;
    const m = boxBlur(Y, w, h, r), mm = boxBlur(Y.map(v => v * v), w, h, r);
    const a = new Float32Array(w * h), b = new Float32Array(w * h);
    for (let i = 0; i < a.length; i++) { const va = Math.max(0, mm[i] - m[i] * m[i]); a[i] = va / (va + EPS); b[i] = m[i] * (1 - a[i]); }
    return { w, h, a: boxBlur(a, w, h, r), b: boxBlur(b, w, h, r), Y };
  }

  /* ---------- Кривая по освещённости зоны ---------- */
  function levels(Y) {
    const s = Float32Array.from(Y).sort(), at = p => s[Math.min(s.length - 1, (s.length * p) | 0)];
    return { lo: Math.min(at(.005) * .6, .06), hi: Math.max(at(.985), .7), med: at(.5) };
  }
  function buildCurve(lv, o) {
    const lut = new Float32Array(1025), sh = o.shadows / 100, hl = o.windows / 100;
    const med = clamp((lv.med - lv.lo) / (lv.hi - lv.lo), .08, .92);
    const target = clamp(.69 + o.bright / 120, .3, .88);
    // авто-экспозиция: тянем медиану к цели, но не более чем наполовину и без затемнения светлых кадров
    const auto = clamp(Math.log(med + (target - med) * .8) / Math.log(med), .55, o.bright < 0 ? 1.5 : 1.02);
    for (let i = 0; i <= 1024; i++) {
      let L = clamp((i / 1024 - lv.lo) / (lv.hi - lv.lo), 0, 1.15);
      L = Math.pow(L, auto);
      L += sh * .95 * L * Math.pow(Math.max(0, 1 - L), 1.75) * clamp(L / .12, .35, 1);
      const knee = .72;
      if (L > knee) { const t = L - knee; L = knee + t * (1 - hl * .45) / (1 + t * hl * .6); }
      lut[i] = Math.min(L, 1);
    }
    return lut;
  }
  function tone(d, W, H, o) {
    const wb = whiteBalance(d), f = o.wb / 100;
    const gr = 1 + (wb[0] - 1) * f, gb = 1 + (wb[2] - 1) * f;
    const nl = 1 / (.299 * gr + .587 + .114 * gb), R = gr * nl, G = nl, B = gb * nl;
    // «Холод ↔ тепло» — выбор человека: ложится на весь кадр после автобаланса, мимо защиты окон и доводки белого
    const tr = 1 + o.temp / 200, tb = 1 - o.temp / 200, tn = o.temp ? 1 / (.299 * tr + .587 + .114 * tb) : 1, TR = tr * tn, TG = tn, TB = tb * tn;
    const lm = lightMap(d, W, H), lut = buildCurve(levels(lm.Y), o), sat = 1 + o.sat / 100;
    const sx = lm.w / W, sy = lm.h / H;
    for (let y = 0, i = 0; y < H; y++) {
      const fy = clamp((y + .5) * sy - .5, 0, lm.h - 1.001), y0 = fy | 0, ty = fy - y0;
      for (let x = 0; x < W; x++, i += 4) {
        const fx = clamp((x + .5) * sx - .5, 0, lm.w - 1.001), x0 = fx | 0, tx = fx - x0, p = y0 * lm.w + x0, q = p + lm.w;
        const w0 = (1 - tx) * (1 - ty), w1 = tx * (1 - ty), w2 = (1 - tx) * ty, w3 = tx * ty;
        const Y0 = (.299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]) / 255;
        const base = clamp((lm.a[p] * w0 + lm.a[p + 1] * w1 + lm.a[q] * w2 + lm.a[q + 1] * w3) * Y0 + lm.b[p] * w0 + lm.b[p + 1] * w1 + lm.b[q] * w2 + lm.b[q + 1] * w3, .004, 1);
        const li = Math.min(base * 1024, 1023.99), l0 = li | 0, lit = lut[l0] + (lut[l0 + 1] - lut[l0]) * (li - l0);
        const gain = clamp(lit / base, .3, 3.2) * clamp(1 + CLARITY * (Y0 - base) / (base + .1), .8, 1.2);
        // окно в комнате с тёплой лампой уже нейтральное: баланс стен сделал бы его синим
        const bright = clamp((base - .45) / .2, 0, 1);
        const neutral = bright ? clamp(1.6 - 10 * (Math.abs(d[i] - d[i + 1]) + Math.abs(d[i + 2] - d[i + 1])) / (d[i + 1] + 1), 0, 1) : 0;
        const keep = bright * neutral, R1 = R + (1 - R) * keep, G1 = G + (1 - G) * keep, B1 = B + (1 - B) * keep;
        let r = d[i] * R1 * gain, g = d[i + 1] * G1 * gain, b = d[i + 2] * B1 * gain;
        // пересвет не должен окрашиваться от баланса белого
        const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
        const Yn = .299 * r + .587 * g + .114 * b, keepWhite = mn > 235 ? (mn - 235) / 20 : 0;
        // почти серое доводим до серого: белая плитка белая, а цветное не трогаем
        const top = Math.max(r, g, b), ch = top > 1 ? (top - Math.min(r, g, b)) / top : 0, cq = clamp((ch - .045) / .11, 0, 1);
        const pure = 1 - f * .85 * (1 - cq * cq * (3 - 2 * cq));
        const s = sat * pure * (1 - keepWhite) * (mx > 0 && mx < 24 ? mx / 24 : 1);
        d[i] = (Yn + (r - Yn) * s) * TR; d[i + 1] = (Yn + (g - Yn) * s) * TG; d[i + 2] = (Yn + (b - Yn) * s) * TB;
      }
    }
    return d;
  }

  /* ---------- Резкость: нерезкая маска по яркости ----------
     Перепады слабее SHARP_FLOOR (шум, блоки JPEG) не трогаются, добавка у края не больше SHARP_LIMIT: без каёмок.
     Радиус растёт с размером кадра, чтобы превью и готовое фото выглядели одинаково. */
  function sharpen(d, W, H, amount) {
    if (!(amount > 0)) return d;
    const n = W * H, Y = new Float32Array(n), r = Math.max(1, Math.round(Math.max(W, H) / SHARP_SIDE));
    for (let i = 0, j = 0; j < n; i += 4, j++) Y[j] = (.299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]) / 255;
    const soft = boxBlur(boxBlur(Y, W, H, r), W, H, r);
    for (let i = 0, j = 0; j < n; i += 4, j++) {
      const det = Y[j] - soft[j], over = Math.abs(det) - SHARP_FLOOR;
      if (over <= 0) continue;
      const push = amount * over, dy = (det < 0 ? -255 : 255) * push / (1 + push / SHARP_LIMIT);
      d[i] += dy; d[i + 1] += dy; d[i + 2] += dy;
    }
    return d;
  }

  /* ---------- Всё вместе ---------- */
  function analyze(d, w, h, f35) {
    const t = estimateTilt(d, w, h, f35), tiny = Math.abs(t.roll) < .2 && Math.abs(t.pitch) < .4;
    return tiny ? { roll: 0, pitch: 0, support: t.support } : t;
  }
  /* force: доля автоисправления «падающих» стен, наклон исправляется всегда полностью */
  function totalTilt(auto, adj, straighten, force) {
    const a = straighten ? { roll: auto.roll, pitch: auto.pitch * force } : { roll: 0, pitch: 0 };
    return { roll: a.roll - (adj ? adj.rot : 0), pitch: a.pitch + (adj ? adj.key : 0) };
  }
  function process(d, W, H, o, auto, adj, f35) {
    const t = totalTilt(auto, adj, o.straighten, o.force === undefined ? 1 : o.force / 100);
    const moved = Math.abs(t.roll) > .05 || Math.abs(t.pitch) > .05;
    const geo = moved ? planGeometry(W, H, t, f35) : null;
    const moving = geo && geo.strength, px = moving ? warp(d, W, H, geo) : d, { w, h } = moving ? outSize(W, H, geo.rect) : { w: W, h: H };
    if (o.clean !== false) denoise(px, w, h);
    tone(px, w, h, o);
    sharpen(px, w, h, (o.sharp || 0) / 100 * SHARP_MAX);
    return { px, w, h, strength: geo ? geo.strength : 1, keep: geo ? geo.rect.w * geo.rect.h / (W * H) : 1 };
  }
  return { readF35, findSegments, estimateTilt, analyze, planGeometry, outSize, warp, whiteBalance, denoise, tone, sharpen, process, focalPx, uprightRotation };
})();
