// Folio Workstation v4 · High-Performance Hybrid Service Worker
// - Immutable content-hashed /assets/*: Bypass SW interception so native HTTP immutable cache
//   serves modulepreload & ES chunks directly without cross-world preload mismatch warnings.
// - Navigation / HTML shell: Stale-While-Revalidate for instant 0ms repeat-visit shell paint,
//   revalidating in background and notifying tabs when a newer release hash is deployed.
// - Static brand icons: Cache-First with background refresh.
// - /api/* and /static/download/*: Never intercepted (live data & SSE always direct).

const SHELL_CACHE = 'folio-shell-v4.12';
const ICON_PATHS = new Set(['/icon.svg', '/icon-192.png', '/icon-512.png']);
const ENTRY_SCRIPT_RE = /\/assets\/index-[^"'\s>]+\.js/;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const valid = new Set([SHELL_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function revalidateShell(req, previousHtml) {
  try {
    const netRes = await fetch(req, { cache: 'no-cache' });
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

  // Never intercept API calls, MCP endpoints, SSE streams, APK downloads, or immutable hashed assets
  // (server sends Cache-Control: public, max-age=31536000, immutable for /assets/*)
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/assets/') ||
    url.pathname === '/mcp' ||
    url.pathname.startsWith('/mcp/') ||
    url.pathname.startsWith('/static/download/')
  ) {
    return;
  }

  // Cache-First for lightweight PWA brand icons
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

  // Page navigations: Stale-While-Revalidate for instant shell startup + offline fallback
  if (req.mode !== 'navigate') {
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match('/index.html');
      if (cached) {
        const cachedText = await cached.clone().text().catch(() => '');
        event.waitUntil(revalidateShell(req, cachedText));
        return cached;
      }

      const fresh = await revalidateShell(req, '');
      if (fresh) return fresh;

      return new Response(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Folio 离线中</title></head><body style="font-family:system-ui;background:#0b1120;color:#e2e8f0;padding:48px 24px;text-align:center"><h2>当前处于离线状态</h2><p>网络连接恢复后请刷新页面重新加载 Folio Workstation。</p></body></html>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    })()
  );
});
