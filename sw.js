/* XTRA STUDY service worker.

   The one job: let a student open the app when the network is gone, without
   ever standing between a deploy and the student. Four rules do that, and each
   one is checked in README.md under «PWA»:

   1. VERSION is bumped on every release. The cache name carries it, so a new
      worker activates under a new cache and deletes every other one. A stale
      cache cannot survive a deploy.
   2. Every request is network first. The cache answers only when the network
      failed, so a page that is online always shows what the server has now.
   3. /api is never touched. No summary, exam, grade or payment goes through
      this file.
   4. If this file itself is the problem, /kill-sw.html removes it without
      loading index.html, so a broken page can still be repaired from a phone.

   Registration lives in index.html with updateViaCache:'none', so the browser
   never checks the HTTP cache for a newer worker. */

const VERSION='2026-12-26.118';
const CACHE = 'xtra-study-' + VERSION;

/* The shell that is worth having offline. A missing file must not fail the
   whole install: each one is added on its own. */
const SHELL = ['/', '/index.html', '/manifest.webmanifest',
  '/assets/icon-192.png', '/assets/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.map((n) => (n === CACHE ? null : caches.delete(n))));
    await self.clients.claim();
  })());
});

/* A page can ask which version is in charge. The answer comes from the worker
   itself, so it is proof of what is actually running on that device. */
self.addEventListener('message', (e) => {
  const data = e.data || {};
  if (data.type === 'version' && e.ports && e.ports[0]) {
    e.ports[0].postMessage({ version: VERSION, cache: CACHE });
  }
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // the model and Pi are not ours to cache
  if (url.pathname.indexOf('/api/') === 0) return;    // never
  if (url.pathname === '/sw.js') return;              // never serve the worker from a cache
  /* صفحة المالك باب خاص: متخزّنش ولا تخدم من الكاش أبدًا. نسخة قديمة منها
     بتخلي صاحبها يشوف خانة مفتاح بدل بابه. */
  if (url.pathname === '/owner' || url.pathname === '/owner.html' || url.pathname === '/o') return;
  e.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  try {
    const fresh = await fetch(req);
    if (fresh && fresh.ok && fresh.type === 'basic') {
      const cache = await caches.open(CACHE);
      cache.put(req, fresh.clone()).catch(() => {});
    }
    return fresh;
  } catch (err) {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const shell = await caches.match('/index.html');
      if (shell) return shell;
    }
    throw err;
  }
}
