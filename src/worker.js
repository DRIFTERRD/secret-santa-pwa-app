import app from './index.js';
import files from './static.gen.js';

const SECURITY = {
  'content-security-policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex',
};
const decoded = new Map();
const ASSETS = {
  fetch(req) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('', { status: 405 });
    let path = new URL(req.url).pathname;
    if (!Object.hasOwn(files, path)) {
      if (/\.\w+$/.test(path)) return new Response('', { status: 404, headers: SECURITY });
      path = '/index.html';
    }
    const [type, etag, data] = files[path];
    const headers = { ...SECURITY, 'content-type': type, etag, 'cache-control': path.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'no-cache' };
    if ((req.headers.get('if-none-match') || '').includes(etag)) return new Response(null, { status: 304, headers });
    if (!decoded.has(path)) decoded.set(path, Uint8Array.from(atob(data), c => c.charCodeAt(0)));
    return new Response(req.method === 'HEAD' ? null : decoded.get(path), { headers });
  },
};
export default {
  fetch: (req, env, ctx) => app.fetch(req, { DB: env.DB, ASSETS }, ctx),
  scheduled: (ev, env, ctx) => app.scheduled(ev, env, ctx),
};
