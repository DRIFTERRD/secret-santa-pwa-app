const C = 'mosul-7', SHELL = ['/', '/app.js', '/style.css', '/icon-192.png', '/fonts/baloo-2-latin-wght-normal.woff2', '/fonts/baloo-2-latin-ext-wght-normal.woff2', '/img/cap.svg', '/img/brazi.svg',
  ...['acadea', 'caciula', 'cadou', 'clopotei', 'coronita', 'felicitare', 'glob', 'globzapada', 'ilice', 'soseta', 'stea', 'turta'].map(x => `/img/${x}.png`)];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C && x !== 'poze').map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname === '/manifest.webmanifest') return;
  if (u.pathname.startsWith('/p/')) return e.respondWith(caches.open('poze').then(async c => await c.match(e.request) || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; })));
  const key = e.request.mode === 'navigate' ? '/' : e.request;
  // Newest version when online, saved copy when not (or when the network hangs).
  e.respondWith((async () => {
    const c = await caches.open(C), saved = await c.match(key);
    const net = fetch(e.request).then(r => { if (r.ok) c.put(key, r.clone()); return r; });
    if (!saved) return net;
    net.catch(() => {});
    return Promise.race([net.catch(() => saved), new Promise(r => setTimeout(r, 3500, saved))]);
  })());
});
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'Moșul Secret', { body: d.body || 'Ai o noutate.', icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data.url, location.origin).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async l => { const w = l[0]; if (w) { await w.focus(); w.postMessage({ url }); } else await clients.openWindow(url); }));
});
