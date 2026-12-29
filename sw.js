// Keeps the app itself on the phone so it opens without internet. Change VERSION after editing files.
const VERSION = 'brigotta-v10';
const LIBRARY = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
const FILES = ['./', 'index.html', 'styles.css', 'config.js', 'js/app.js', 'js/calc.js', 'js/db.js', 'js/offline.js',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'nexus4lab-logo.svg', 'manifest.webmanifest', 'guide/index.html',
  ...['home', 'customers', 'add', 'bills', 'person', 'pay', 'receipt', 'settings', 'offline', 'bill'].map((n) => `guide/${n}.png`), LIBRARY];

self.addEventListener('install', (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
  .then(() => self.clients.claim())));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const own = url.origin === location.origin;
  const asset = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname);
  if (e.request.method !== 'GET' || !(own || asset)) return; // database requests are never cached here
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const saved = await cache.match(e.request, { ignoreSearch: own });
    if (saved && asset) return saved;
    const fresh = fetch(e.request).then((res) => {
      if (res.ok || res.type === 'opaque') cache.put(own ? url.pathname : e.request, res.clone());
      return res;
    });
    if (!saved) return fresh;
    // Own files: newest version if the network answers quickly, otherwise the saved one.
    const slow = new Promise((done) => setTimeout(() => done(saved), 3000));
    return Promise.race([fresh.then((r) => (r.ok ? r : saved), () => saved), slow]);
  })());
});
