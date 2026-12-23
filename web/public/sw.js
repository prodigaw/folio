// Folio Workstation v4 · Ultra-Fast Hybrid Service Worker
// - Immutable content-hashed /assets/*: Bypass SW interception so native HTTP immutable cache
//   serves modulepreload & ES chunks directly without cross-world preload mismatch warnings.
// - Navigation / HTML shell (Web, PWA WebAPK, and Android WebView /me/ & /cockpit):
//   * Instant Cache-First Stale-While-Revalidate (~2-5ms local shell paint, zero network wait!)
//     backed by rolling zero-404 previous-release /assets/* retention on the server + vite:preloadError guard.
//   * Revalidates in background via Navigation Preload, pre-warms updated entry JS/CSS into HTTP cache,
//     and broadcasts FOLIO_APP_UPDATED when a new release deploys.
// - Ticker raster logos (/api/v1/logo/*): Bounded Cache-First (max 180 entries) so stock icons
//   render at 0ms across Web, PWA WebAPK, and Android WebView cold starts.
// - Static brand icons: Cache-First / SWR with background refresh.
// - Other /api/*, /mcp, and /static/download/*: Never intercepted (live data & SSE always direct).

const SHELL_CACHE = 'folio-shell-v4.29';
const LOGO_CACHE = 'folio-logos-v1';
const LOGO_CACHE_MAX = 180;
const ICON_PATHS = new Set([
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/favicon-32.png',
]);
const ENTRY_SCRIPT_RE = /\/assets\/index-[^"'\s>]+\.js/;
const ENTRY_ASSETS_RE = /\/assets\/[^"'\s>]+\.(?:js|css)/g;

function warmEntryAssets(htmlText) {
  if (!htmlText) return Promise.resolve();
  const matches = htmlText.match(ENTRY_ASSETS_RE);
  if (!matches || matches.length === 0) return Promise.resolve();
  const unique = Array.from(new Set(matches)).slice(0, 6);
  return Promise.allSettled(
    unique.map((href) => fetch(href, { cache: 'force-cache', credentials: 'same-origin' }))
  );
}

async function stripLinkHeader(res) {
  try {
    const body = await res.clone().arrayBuffer();
    const headers = new Headers(res.headers);
    headers.delete('link');
    return new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  } catch {
    return res.clone();
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled([
          fetch('/', { cache: 'no-cache' }).then(async (res) => {
            const ct = (res.headers.get('content-type') || '').toLowerCase();
            if (res.status === 200 && res.type === 'basic' && ct.includes('text/html')) {
              const htmlCopy = res.clone();
              const cleanRes = await stripLinkHeader(res);
              await cache.put('/index.html', cleanRes);
              const htmlText = await htmlCopy.text().catch(() => '');
              await warmEntryAssets(htmlText);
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
    Promise.all([
      caches
        .keys()
        .then((keys) => Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k)))),
      self.registration.navigationPreload
        ? self.registration.navigationPreload.enable().catch(() => {})
        : Promise.resolve(),
    ]).then(() => self.clients.claim())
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

function isValidHtmlResponse(res) {
  if (!res || res.status !== 200 || res.type !== 'basic') return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return ct.includes('text/html');
}

async function revalidateShell(req, previousHtmlPromise, preloadPromise, waitUntil) {
  try {
    const reqUrl = new URL(req.url);
    const isLegacyRedirect =
      reqUrl.pathname === '/me' ||
      reqUrl.pathname === '/me/' ||
      reqUrl.pathname === '/m' ||
      reqUrl.pathname === '/m/';

    let netRes = null;
    if (preloadPromise) {
      try {
        const preloaded = await preloadPromise;
        if (!isLegacyRedirect && isValidHtmlResponse(preloaded)) {
          netRes = preloaded;
        }
      } catch {
        netRes = null;
      }
    }
    if (!netRes) {
      const fetchTarget = isLegacyRedirect ? '/' : req;
      netRes = await fetch(fetchTarget, { cache: 'no-cache' });
    }
    if (!isValidHtmlResponse(netRes)) {
      return netRes;
    }

    // Clone before returning immediately so first-visit TTFB never blocks on Cache Storage I/O.
    const copyForCache = netRes.clone();
    const copyForDiff = netRes.clone();
    const persistTask = (async () => {
      try {
        const [cache, previousHtml, freshHtml] = await Promise.all([
          caches.open(SHELL_CACHE),
          previousHtmlPromise,
          copyForDiff.text(),
        ]);
        await cache.put('/index.html', await stripLinkHeader(copyForCache));
        if (previousHtml) {
          const prevMatch = previousHtml.match(ENTRY_SCRIPT_RE);
          const nextMatch = freshHtml.match(ENTRY_SCRIPT_RE);
          if (prevMatch && nextMatch && prevMatch[0] !== nextMatch[0]) {
            // Pre-warm updated hashed JS/CSS chunks in HTTP cache BEFORE prompting user to refresh.
            await warmEntryAssets(freshHtml);
            const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
            for (const client of clients) {
              client.postMessage({ type: 'FOLIO_APP_UPDATED', entry: nextMatch[0] });
            }
          }
        }
      } catch {
        // ignore background cache write / broadcast errors
      }
    })();
    if (typeof waitUntil === 'function') {
      waitUntil(persistTask);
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
          const cc = (netRes.headers.get('cache-control') || '').toLowerCase();
          const vary = (netRes.headers.get('vary') || '').toLowerCase();
          const cacheable =
            !cc.includes('private') && !cc.includes('no-store') && !vary.includes('cookie');
          if (netRes && netRes.status === 200 && resTypeOk(netRes) && ct.startsWith('image/') && cacheable) {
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
  // (server/Caddy sends Cache-Control: public, max-age=31536000, immutable for /assets/* with Brotli/Gzip)
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/assets/') ||
    url.pathname === '/mcp' ||
    url.pathname.startsWith('/mcp/') ||
    url.pathname.startsWith('/static/download/') ||
    url.pathname === '/llms.txt' ||
    url.pathname === '/robots.txt' ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/sw.js' ||
    url.pathname.startsWith('/.well-known/')
  ) {
    return;
  }

  // Cache-First for versioned PWA brand icons (cache busts on SHELL_CACHE version bump or ?v= query)
  if (ICON_PATHS.has(url.pathname)) {
    const iconCacheKey = url.pathname + url.search;
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const hit = (await cache.match(iconCacheKey)) || (await cache.match(url.pathname));
        if (hit) {
          return hit;
        }
        try {
          const res = await fetch(req);
          if (res && res.status === 200 && resTypeOk(res)) {
            event.waitUntil(cache.put(iconCacheKey, res.clone()));
          }
          return res;
        } catch {
          return new Response('', { status: 404 });
        }
      })
    );
    return;
  }

  // Page navigations: Instant Cache-First Stale-While-Revalidate!
  // Serves cached shell in ~2-5ms (eliminating 600-1800ms cold network RTT on Web/PWA/Android WebView)
  // while revalidating fresh HTML in background via Navigation Preload.
  if (req.mode !== 'navigate') {
    return;
  }

  event.respondWith(
    (async () => {
      const cached = await caches
        .open(SHELL_CACHE)
        .then((cache) => cache.match('/index.html'))
        .catch(() => undefined);
      const cachedHtmlPromise = cached ? cached.clone().text().catch(() => '') : Promise.resolve('');
      const netPromise = revalidateShell(
        req,
        cachedHtmlPromise,
        event.preloadResponse,
        (p) => event.waitUntil(p)
      );

      if (cached) {
        event.waitUntil(netPromise.catch(() => null));
        return cached;
      }

      const fresh = await netPromise;
      if (fresh) return fresh;

      return new Response(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Folio 离线中</title></head><body style="font-family:system-ui;background:#0b1120;color:#e2e8f0;padding:48px 24px;text-align:center"><h2>当前处于离线状态</h2><p>网络连接恢复后请刷新页面重新加载 Folio Workstation。</p></body></html>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    })()
  );
});

function resTypeOk(res) {
  return res.type === 'basic' || res.type === 'default';
}
