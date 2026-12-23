import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from './context/PreferencesContext';
import { WorkspaceLayoutProvider } from './context/WorkspaceLayoutContext';
import { App } from './App';
import { prefetchRoute } from './utils/routePrefetch';
import './styles/fonts.css';
import './styles/index.css';

// Start downloading the active route chunk immediately in parallel with bootstrap API calls.
if (typeof window !== 'undefined') {
  prefetchRoute(window.location.pathname);
}

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

declare global {
  interface Window {
    __folioDeferredPrompt?: BeforeInstallPromptEvent | null;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    window.__folioDeferredPrompt = e as BeforeInstallPromptEvent;
    window.dispatchEvent(new Event('folio:pwa-ready'));
  });

  window.addEventListener('appinstalled', () => {
    window.__folioDeferredPrompt = null;
    window.dispatchEvent(new Event('folio:pwa-installed'));
  });

  // Auto-recover once if a stale cached HTML shell tries to load a superseded hashed chunk after deploy.
  window.addEventListener('vite:preloadError', (event) => {
    try {
      const key = 'folio.chunk_reload_at';
      const last = Number(sessionStorage.getItem(key) || '0');
      if (Date.now() - last > 15_000) {
        event.preventDefault();
        sessionStorage.setItem(key, String(Date.now()));
        const reloadOnce = (() => {
          let done = false;
          return () => {
            if (!done) {
              done = true;
              window.location.reload();
            }
          };
        })();
        if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
          const purge = caches
            .keys()
            .then((keys) =>
              Promise.all(keys.filter((k) => k.startsWith('folio-shell-')).map((k) => caches.delete(k)))
            )
            .catch(() => undefined);
          const timeout = new Promise<void>((resolve) => window.setTimeout(resolve, 500));
          void Promise.race([purge, timeout]).finally(reloadOnce);
        } else {
          reloadOnce();
        }
      }
    } catch {
      // ignore storage errors
    }
  });

  if ('serviceWorker' in navigator) {
    const hasAndroidLocalBundle = (() => {
      try {
        return Boolean(window.FolioApp?.hasLocalBundle?.());
      } catch {
        return false;
      }
    })();

    if (hasAndroidLocalBundle) {
      // Android Shell v1.3+ serves bundled + OTA local assets directly via shouldInterceptRequest
      // (<1ms, zero V8 worker boot). Unregister any legacy SW from older APKs to avoid 80-250ms startup overhead.
      window.addEventListener('load', () => {
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => Promise.all(regs.map((r) => r.unregister())))
          .catch(() => {});
      });
    } else {
      navigator.serviceWorker.addEventListener('message', (event) => {
        const data = event.data as { type?: string; entry?: string } | null;
        if (data?.type === 'FOLIO_APP_UPDATED') {
          window.dispatchEvent(new CustomEvent('folio:app-updated', { detail: data }));
        }
      });
      window.addEventListener('load', () => {
        navigator.serviceWorker
          .register('/sw.js', { updateViaCache: 'none' })
          .then((reg) => {
            reg.addEventListener('updatefound', () => {
              const installing = reg.installing;
              if (!installing) return;
              installing.addEventListener('statechange', () => {
                if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                  window.dispatchEvent(new CustomEvent('folio:app-updated', { detail: { type: 'SW_UPDATED' } }));
                }
              });
            });
          })
          .catch(() => {});
      });
    }
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      gcTime: 15 * 60 * 1000,
      refetchOnWindowFocus: false,
    },
  },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <PreferencesProvider>
        <WorkspaceLayoutProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </WorkspaceLayoutProvider>
      </PreferencesProvider>
    </QueryClientProvider>
  </React.StrictMode>
);
