// Packs public/ into src/static.gen.js, so the Worker serves its own files and needs no separate asset upload.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', png: 'image/png', svg: 'image/svg+xml', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8' };
const files = {};
for (const f of readdirSync(root, { recursive: true, withFileTypes: true }).filter(f => f.isFile())) {
  const path = relative(root, join(f.parentPath, f.name)).replaceAll('\\', '/'), type = TYPES[path.split('.').pop()];
  if (!type) throw new Error('Unknown file type: ' + path);
  const b = readFileSync(join(root, path));
  files['/' + path] = [type, '"' + createHash('sha256').update(b).digest('base64url').slice(0, 20) + '"', b.toString('base64')];
}
writeFileSync(new URL('../src/static.gen.js', import.meta.url), 'export default ' + JSON.stringify(files) + ';\n');
