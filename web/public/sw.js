// Folio Workstation v4 · High-Performance Hybrid Service Worker
// - Immutable content-hashed /assets/*: Bypass SW interception so native HTTP immutable cache
//   serves modulepreload & ES chunks directly without cross-world preload mismatch warnings.
// - Navigation / HTML shell (including Android WebView /me/): Network-First with offline cache
//   fallback so every deploy immediately serves matching HTML + content-hashed JS/CSS chunks
//   (never trapping WebView/PWA on a stale index.html pointing to 404 hashed assets).
// - Ticker raster logos (/api/v1/logo/*): Bounded Cache-First (max 180 entries) so stock icons
//   render at 0ms across Web, PWA WebAPK, and Android WebView cold starts.
// - Static brand icons & manifest: Cache-First / SWR with background refresh.
// - Other /api/*, /mcp, and /static/download/*: Never intercepted (live data & SSE always direct).

const SHELL_CACHE = 'folio-shell-v4.14';
const LOGO_CACHE = 'folio-logos-v1';
const LOGO_CACHE_MAX = 180;
const ICON_PATHS = new Set(['/icon.svg', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest']);
const ENTRY_SCRIPT_RE = /\/assets\/index-[^"'\s>]+\.js/;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled([
          fetch('/', { cache: 'no-cache' }).then((res) => {
            const ct = (res.headers.get('content-type') || '').toLowerCase();
            if (res.status === 200 && res.type === 'basic' && ct.includes('text/html')) {
              return cache.put('/index.html', res.clone());
            }
          }),
          cache.add('/icon.svg'),
          cache.add('/icon-192.png'),
        ])
      )
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const valid = new Set([SHELL_CACHE, LOGO_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function pruneLogoCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= LOGO_CACHE_MAX) return;
    const excess = keys.length - LOGO_CACHE_MAX;
    for (let i = 0; i < excess; i++) {
      await cache.delete(keys[i]);
    }
  } catch {
    // ignore cache pruning errors
  }
}

async function revalidateShell(req, previousHtml) {
  try {
    // Normalize legacy /me/ or deep SPA routes to root shell fetch so redirects never break caching
    const reqUrl = new URL(req.url);
    const fetchTarget =
      reqUrl.pathname === '/me' || reqUrl.pathname === '/m' || reqUrl.pathname === '/m/'
        ? '/'
        : req;
    const netRes = await fetch(fetchTarget, { cache: 'no-cache' });
    const ct = (netRes.headers.get('content-type') || '').toLowerCase();
    if (!netRes || netRes.status !== 200 || netRes.type !== 'basic' || !ct.includes('text/html')) {
      return netRes;
    }
    const copyForCache = netRes.clone();
    const freshHtml = await netRes.clone().text();
    const cache = await caches.open(SHELL_CACHE);
    await cache.put('/index.html', copyForCache);

    if (previousHtml) {
      const prevMatch = previousHtml.match(ENTRY_SCRIPT_RE);
      const nextMatch = freshHtml.match(ENTRY_SCRIPT_RE);
      if (prevMatch && nextMatch && prevMatch[0] !== nextMatch[0]) {
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clients) {
          client.postMessage({ type: 'FOLIO_APP_UPDATED', entry: nextMatch[0] });
        }
      }
    }
    return netRes;
  } catch {
    return null;
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Bounded Cache-First for public same-origin stock raster logos (/api/v1/logo/*)
  if (url.pathname.startsWith('/api/v1/logo/')) {
    const cacheKey = url.pathname + url.search;
    event.respondWith(
      caches.open(LOGO_CACHE).then(async (cache) => {
        const hit = await cache.match(cacheKey);
        if (hit) {
          return hit;
        }
        try {
          const netRes = await fetch(req);
          const ct = (netRes.headers.get('content-type') || '').toLowerCase();
          if (netRes && netRes.status === 200 && netRes.type === 'basic' && ct.startsWith('image/')) {
            event.waitUntil(cache.put(cacheKey, netRes.clone()).then(() => pruneLogoCache(cache)));
          }
          return netRes;
        } catch {
          return new Response('', { status: 504 });
        }
      })
    );
    return;
  }

  // Never intercept live API calls, MCP endpoints, SSE streams, APK downloads, or immutable hashed assets
  // (server sends Cache-Control: public, max-age=31536000, immutable for /assets/* with Brotli/Gzip)
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/assets/') ||
    url.pathname === '/mcp' ||
    url.pathname.startsWith('/mcp/') ||
    url.pathname.startsWith('/static/download/')
  ) {
    return;
  }

  // Cache-First with background refresh for lightweight PWA brand icons & manifest
  if (ICON_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const hit = await cache.match(url.pathname);
        const bgFetch = fetch(req)
          .then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              void cache.put(url.pathname, res.clone());
            }
            return res;
          })
          .catch(() => null);
        if (hit) {
          event.waitUntil(bgFetch);
          return hit;
        }
        const net = await bgFetch;
        return net || new Response('', { status: 404 });
      })
    );
    return;
  }

  // Page navigations: Network-First so new deploys always serve matching HTML + hashed JS/CSS
  // without 404 blank screens on Android WebView/PWA; fall back to cached shell only when offline.
  if (req.mode !== 'navigate') {
    return;
  }

  event.respondWith(
    (async () => {
      const fresh = await revalidateShell(req, '');
      if (fresh) return fresh;

      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match('/index.html');
      if (cached) return cached;

      return new Response(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Folio 离线中</title></head><body style="font-family:system-ui;background:#0b1120;color:#e2e8f0;padding:48px 24px;text-align:center"><h2>当前处于离线状态</h2><p>网络连接恢复后请刷新页面重新加载 Folio Workstation。</p></body></html>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    })()
  );
});
