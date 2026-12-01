// Сервер кнопки «Убрать с ИИ»: проверяет код доступа и передаёт кусок фото модели FLUX.2 klein (Workers AI).
// Фото нигде не сохраняются и не пишутся в лог.
const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const MAX_BYTES = 2.5e6, FORM_OVERHEAD = 1e5, MIN_SIDE = 256, MAX_SIDE = 1024, SIDE_STEP = 16, MAX_SEED = 2 ** 31;
export const ITEMS = {
  flaschen: 'all bottles, soap, cosmetics, the electric toothbrush with its charger stand, and tubes',
  kabel: 'all cables, chargers and plugs (the empty wall socket stays)',
  textil: 'all hanging towels, cloths, clothes and bathrobes (bare rails, radiator bars or hooks behind them)',
  matte: 'the mat or rug (the same floor continues underneath)',
  schwamm: 'sponges and bath puffs (keep the hooks)',
  kueche: 'dishes, food, kitchen bottles and small things on the counter',
  klein: 'papers, bags, shoes, toys, personal photos and small clutter',
};
const KEEP = 'Keep faucets, wall sockets, switches, hooks, lamps, furniture and all built-in fixtures. Fill with the same surface that is already there. Add nothing new, put no other object in their place. Same camera view and framing, everything else unchanged. Photo.';

export const promptFor = ids => `Remove ${ids.map(i => ITEMS[i]).join('; ')}. ${KEEP}`;

async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [x, y] = (await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', enc.encode(s))))).map(d => new Uint8Array(d));
  return x.reduce((acc, v, i) => acc | (v ^ y[i]), 0) === 0;
}
const side = v => { const n = Number(v); return Number.isInteger(n) && n >= MIN_SIDE && n <= MAX_SIDE && n % SIDE_STEP === 0 ? n : 0; };

/** Разбор формы. Возвращает { image, width, height, seed, ids } или null */
export function parseForm(form) {
  const image = form.get('image'), width = side(form.get('width')), height = side(form.get('height')), seed = Number(form.get('seed'));
  const ids = String(form.get('items') || '').split(',');
  const okImage = image && typeof image === 'object' && image.type === 'image/jpeg' && image.size > 0 && image.size <= MAX_BYTES;
  const okIds = ids.length <= Object.keys(ITEMS).length && ids.every(i => Object.hasOwn(ITEMS, i));
  if (!okImage || !width || !height || !okIds || !Number.isInteger(seed) || seed < 0 || seed >= MAX_SEED) return null;
  return { image, width, height, seed, ids };
}
const isQuota = e => /4006|neurons|daily free/i.test(String(e && e.message || e));

async function runModel(env, p) {
  const form = new FormData();
  form.append('prompt', promptFor(p.ids)); form.append('input_image_0', p.image, 'in.jpg');
  for (const k of ['width', 'height', 'seed']) form.append(k, String(p[k]));
  const r = new Response(form);
  const out = await env.AI.run(MODEL, { multipart: { body: r.body, contentType: r.headers.get('content-type') } });
  return Uint8Array.from(atob(out.image), c => c.charCodeAt(0));
}

/** Кому отказать до чтения тела. Возвращает [статус, код] или null */
async function refuse(req, env) {
  if (req.method !== 'POST') return [405, 'method'];
  if (!env.ACCESS_CODE || !env.LIMIT) return [500, 'config'];
  if (!(await env.LIMIT.limit({ key: req.headers.get('cf-connecting-ip') || 'local' })).success) return [429, 'rate'];
  if (!await sameSecret(req.headers.get('x-code') || '', env.ACCESS_CODE)) return [401, 'code'];
  if (!(Number(req.headers.get('content-length')) <= MAX_BYTES + FORM_OVERHEAD)) return [413, 'size'];
  return null;
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('origin') || '', allowed = (env.ALLOWED_ORIGINS || '').split(',').filter(Boolean).includes(origin);
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', vary: 'Origin', ...(allowed ? { 'access-control-allow-origin': origin } : {}) };
    const fail = (status, error) => Response.json({ error }, { status, headers });
    if (!allowed) return fail(403, 'origin');
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...headers, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'x-code', 'access-control-max-age': '86400' } });
    }
    const no = await refuse(req, env);
    if (no) return fail(...no);
    let parsed;
    try { parsed = parseForm(await req.formData()); } catch (e) { return fail(400, 'input'); }
    if (!parsed) return fail(400, 'input');
    try {
      return new Response(await runModel(env, parsed), { headers: { ...headers, 'content-type': 'application/octet-stream' } });
    } catch (e) {
      console.error('model', String(e && e.message || e).slice(0, 300));
      return isQuota(e) ? fail(429, 'quota') : fail(502, 'model');
    }
  },
};
