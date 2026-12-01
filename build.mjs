// Вставляет core.js, engine.js, patch.js, eraser.js, files.js и app.js в index.html (страница остаётся одним файлом)
import { readFileSync, writeFileSync } from 'node:fs';
const at = f => new URL(f, import.meta.url);
const put = (html, id) => {
  const re = new RegExp(`(<script id="${id}">)[\\s\\S]*?(</script>)`);
  if (!re.test(html)) throw new Error(`В index.html нет <script id="${id}">`);
  return html.replace(re, (_, a, b) => `${a}\n${readFileSync(at(id + '.js'), 'utf8')}${b}`);
};
writeFileSync(at('index.html'), ['core', 'engine', 'patch', 'eraser', 'files', 'app'].reduce(put, readFileSync(at('index.html'), 'utf8')));
