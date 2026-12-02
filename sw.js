// Offline app shell. Bump VERSION on every release so devices pick up the update.
const VERSION = 'stair-inspect-v2.0.0';
const SHELL = [
  '/', '/styles.css', '/manifest.webmanifest',
  '/js/app.js', '/js/db.js', '/js/model.js', '/js/export.js', '/js/sync.js',
  '/vendor/exceljs.min.js', '/vendor/jszip.min.js',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // cache:'reload' bypasses the HTTP cache so we never store a stale file.
    await Promise.all(SHELL.map(async url => {
      const res = await fetch(new Request(url, { cache: 'reload', credentials: 'same-origin' }));
      if (!res.ok || res.redirected) throw new Error(`Precache failed for ${url}: ${res.status}`);
      // Guard against caching Netlify's password screen instead of the app.
      if (url === '/' && !(await res.clone().text()).includes('data-app="vwi-stair-inspect"')) throw new Error('Not signed in');
      await cache.put(url, res);
    }));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => { if (event.data === 'skipWaiting') self.skipWaiting(); });

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return; // sync traffic: always network

  // Page loads: serve the cached app instantly (works with zero signal).
  // We never replace the cached page with Netlify's password screen.
  // "?signin=1" deliberately goes to the network so Netlify's password page can appear.
  if (req.mode === 'navigate' && url.searchParams.has('signin')) return;
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const cached = await cache.match('/');
      if (cached) return cached;
      try { return await fetch(req); } catch (e) { return new Response('Offline and the app is not installed yet. Open it once while online.', { status: 503, headers: { 'content-type': 'text/plain' } }); }
    })());
    return;
  }

  // Static files: cache first, network fallback.
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const cached = await cache.match(url.pathname);
    if (cached) return cached;
    return fetch(req);
  })());
});
