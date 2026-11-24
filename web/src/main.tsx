import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from './context/PreferencesContext';
import { WorkspaceLayoutProvider } from './context/WorkspaceLayoutContext';
import { App } from './App';
import './styles/index.css';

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

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true,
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
