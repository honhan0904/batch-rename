// Offline support. App files: network first, so a deploy shows up at once.
// vendor/: cache first, since it is large and changes rarely.
const APP_CACHE = 'batch-rename-app-v1';
const VENDOR_CACHE = 'batch-rename-vendor-v1'; // bump after rebuilding vendor/

const APP = [
  './', 'styles.css', 'script.js', 'js/disk.js', 'js/i18n.js', 'js/mapping.js', 'js/metadata.js', 'js/names.js',
  'js/rules.js', 'icon.svg', 'manifest.webmanifest',
];
const VENDOR = [
  'theme.css', 'icons.svg', 'fonts/roboto-latin.woff2', 'fonts/roboto-vietnamese.woff2', 'fflate.js', 'xlsx.js',
].map((f) => `vendor/${f}`);

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(Promise.all([
    caches.open(APP_CACHE).then((c) => c.addAll(APP)),
    caches.open(VENDOR_CACHE).then((c) => c.addAll(VENDOR)),
  ]));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      // Other sites on the same github.io origin have caches too.
      if (key.startsWith('batch-rename-') && key !== APP_CACHE && key !== VENDOR_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  const vendor = url.href.startsWith(`${self.registration.scope}vendor/`);

  event.respondWith((async () => {
    const cache = await caches.open(vendor ? VENDOR_CACHE : APP_CACHE);
    const cached = () => cache.match(request, { ignoreSearch: true });
    if (vendor) {
      const hit = await cached();
      if (hit) return hit;
    }
    try {
      const response = await fetch(request);
      if (response.ok) event.waitUntil(cache.put(request, response.clone()));
      return response;
    } catch (error) {
      const hit = await cached();
      if (hit) return hit;
      throw error;
    }
  })());
});
