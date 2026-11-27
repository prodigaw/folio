// Folio Workstation v4 · High-Performance Hybrid Service Worker
// - Immutable content-hashed /assets/*: Bypass SW interception so native HTTP immutable cache
//   serves modulepreload & ES chunks directly without cross-world preload mismatch warnings.
// - Navigation / HTML shell: Network-First with cached shell offline fallback
// - /api/* and /static/download/*: Never intercepted (live data & SSE always direct)

const SHELL_CACHE = 'folio-shell-v4.10';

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

  // Only handle page navigations with Network-First + offline shell fallback
  if (req.mode !== 'navigate') {
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res && res.status === 200 && res.type === 'basic' && ct.includes('text/html')) {
          const copy = res.clone();
          event.waitUntil(
            caches
              .open(SHELL_CACHE)
              .then((c) => c.put('/index.html', copy))
              .catch(() => {})
          );
        }
        return res;
      })
      .catch(async () => {
        const shell = await caches.match('/index.html');
        if (shell) return shell;
        return new Response(
          '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Folio 离线中</title></head><body style="font-family:system-ui;background:#0b1120;color:#e2e8f0;padding:48px 24px;text-align:center"><h2>当前处于离线状态</h2><p>网络连接恢复后请刷新页面重新加载 Folio Workstation。</p></body></html>',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      })
  );
});
