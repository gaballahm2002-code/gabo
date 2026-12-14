/* MG Fleet — service worker: keeps the app's files on the device so it opens without internet.
 * Pages and scripts: network first (fresh version when online), cached copy when offline.
 * Data never goes through this cache; it is stored encrypted by the app itself. */
const VERSION = 'mg-fleet-v2';
const SHELL = ['/', '/login', '/driver', '/owner', '/manifest.webmanifest',
  '/css/app.css', '/css/cloud.css', '/js/cloud.js', '/js/store.js', '/js/bridge.js', '/js/post.js',
  '/js/app.js', '/js/portal.js', '/css/portal.css', '/js/vendor-jszip.js', '/js/vendor-pdflib.js', '/icons/icon-192.png', '/icons/icon-512.png',
  '/fonts/cairo-arabic-400-normal.woff2', '/fonts/cairo-arabic-600-normal.woff2', '/fonts/cairo-arabic-700-normal.woff2',
  '/fonts/cairo-latin-400-normal.woff2', '/fonts/cairo-latin-700-normal.woff2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(u =>
    fetch(u, { cache: 'reload' }).then(r => r.ok && c.put(u, r.redirected ? new Response(r.body, r) : r)).catch(() => {})))));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
const clean = url => { const u = new URL(url); let p = u.pathname.replace(/\.html$/, ''); if (p === '/index') p = '/'; return p; };
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; // API calls go straight to the server
  const key = req.mode === 'navigate' ? clean(req.url) : url.pathname;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const r = await Promise.race([fetch(req), new Promise((_, rej) => setTimeout(() => rej(Error('slow')), 6000))]);
      if (r && r.ok && !r.redirected) cache.put(key, r.clone());
      return r;
    } catch {
      const hit = await cache.match(key);
      if (hit) return hit;
      if (req.mode === 'navigate') return (await cache.match('/')) || Response.error();
      return Response.error();
    }
  })());
});
