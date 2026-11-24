// Folio Workstation v4 · Zero-Maintenance Network-First Service Worker
// Enables Android WebAPK native installation while guaranteeing instant live updates (never serves stale API/SSE).

const CACHE_NAME = 'folio-shell-v4';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API calls, SSE streams, or APK downloads
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/static/download/')) {
    return;
  }

  // Network-first with offline fallback for navigation & static assets so web deployments take effect immediately
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic' && url.pathname.startsWith('/assets/')) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
