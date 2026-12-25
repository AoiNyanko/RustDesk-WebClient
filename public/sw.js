const CACHE_NAME = 'rustdesk-webclient2-shell-v1';
const APP_SHELL_URLS = [
  '/webclient2/',
  '/webclient2/index.html',
  '/webclient2/manifest.webmanifest',
  '/webclient2/favicon.svg',
  '/webclient2/icon-192.png',
  '/webclient2/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_URLS).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Strictly bypass API, WebSocket signaling/relay, and dynamic server config endpoints
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/ws/') ||
    url.pathname.startsWith('/webclient-config/') ||
    !url.pathname.startsWith('/webclient2/')
  ) {
    return;
  }

  // Network-first for HTML navigation so deployments update immediately
  if (req.mode === 'navigate' || url.pathname === '/webclient2/' || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/webclient2/index.html'))),
    );
    return;
  }

  // Cache-first with background refresh for hashed static assets and icons
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    }),
  );
});
