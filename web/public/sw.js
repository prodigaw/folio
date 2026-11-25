// Folio Workstation v4 · High-Performance Hybrid Service Worker
// - Immutable content-hashed /assets/*: Cache-First with bounded eviction (instant repeat loads!)
// - Navigation / HTML shell: Network-First with cached shell offline fallback
// - /api/* and /static/download/*: Never intercepted (live data & SSE always direct)

const SHELL_CACHE = 'folio-shell-v4.3';
const ASSETS_CACHE = 'folio-assets-v4.3';
const MAX_ASSET_ENTRIES = 60;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const valid = new Set([SHELL_CACHE, ASSETS_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function pruneAssetCache(cache) {
  const keys = await cache.keys();
  if (keys.length > MAX_ASSET_ENTRIES) {
    const excess = keys.slice(0, keys.length - MAX_ASSET_ENTRIES);
    await Promise.all(excess.map((k) => cache.delete(k)));
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API calls, MCP endpoints, SSE streams, or APK downloads
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/mcp' ||
    url.pathname.startsWith('/mcp/') ||
    url.pathname.startsWith('/static/download/')
  ) {
    return;
  }

  // Immutable content-hashed Vite bundles: Cache-First for instant startup
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(ASSETS_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res && res.status === 200 && res.type === 'basic') {
          cache.put(req, res.clone()).then(() => pruneAssetCache(cache)).catch(() => {});
        }
        return res;
      })
    );
    return;
  }

  // Navigation / HTML shell: Network-First with offline shell fallback
  event.respondWith(
    fetch(req)
      .then((res) => {
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res && res.status === 200 && res.type === 'basic' && req.mode === 'navigate' && ct.includes('text/html')) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put('/index.html', copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const shell = await caches.match('/index.html');
          if (shell) return shell;
        }
        return Response.error();
      })
  );
});
