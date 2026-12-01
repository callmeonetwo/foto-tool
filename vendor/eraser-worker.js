// MI-GAN (MIT, Picsart) через onnxruntime-web (MIT). Маска: 255 = оставить, 0 = стереть.
import * as ort from './ort.wasm.js';

let session = null;
async function init({ wasm, model }) {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { mjs: new URL('./ort-glue.js', import.meta.url).href };
  ort.env.wasm.wasmBinary = wasm;
  session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  return { ok: true };
}
async function run({ w, h, rgba, mask }) {
  const n = w * h, chw = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) { chw[i] = rgba[i * 4]; chw[n + i] = rgba[i * 4 + 1]; chw[2 * n + i] = rgba[i * 4 + 2]; }
  const r = (await session.run({ image: new ort.Tensor('uint8', chw, [1, 3, h, w]), mask: new ort.Tensor('uint8', mask, [1, 1, h, w]) })).result.data;
  for (let i = 0; i < n; i++) {
    if (mask[i]) continue;
    rgba[i * 4] = r[i]; rgba[i * 4 + 1] = r[n + i]; rgba[i * 4 + 2] = r[2 * n + i];
  }
  return { rgba };
}
onmessage = async e => {
  try {
    const r = e.data.kind === 'init' ? await init(e.data) : await run(e.data);
    postMessage(r, r.rgba ? [r.rgba.buffer] : []);
  } catch (x) { postMessage({ err: String(x && x.message || x) }); }
};
