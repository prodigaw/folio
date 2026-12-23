import { useSyncExternalStore } from 'react';

const DESKTOP_BREAKPOINT = 768;

type Listener = () => void;
const listeners = new Set<Listener>();
let subscribed = false;
let mq: MediaQueryList | null = null;

function readNarrowScreen(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < DESKTOP_BREAKPOINT;
}

function readDesktopMedia(): boolean {
  if (typeof window === 'undefined') return true;
  if (typeof window.matchMedia === 'function') {
    if (!mq) {
      mq = window.matchMedia(`(min-width: ${DESKTOP_BREAKPOINT}px)`);
    }
    return Boolean(mq.matches);
  }
  return window.innerWidth >= DESKTOP_BREAKPOINT;
}

let cachedNarrow = readNarrowScreen();
let cachedDesktopMedia = readDesktopMedia();

function notifyIfChanged() {
  const nextNarrow = readNarrowScreen();
  const nextDesktopMedia = readDesktopMedia();
  if (nextNarrow !== cachedNarrow || nextDesktopMedia !== cachedDesktopMedia) {
    cachedNarrow = nextNarrow;
    cachedDesktopMedia = nextDesktopMedia;
    listeners.forEach((fn) => fn());
  }
}

function ensureGlobalListeners() {
  if (subscribed || typeof window === 'undefined') return;
  subscribed = true;
  if (typeof window.matchMedia === 'function') {
    mq = window.matchMedia(`(min-width: ${DESKTOP_BREAKPOINT}px)`);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', notifyIfChanged);
    }
  }
  window.addEventListener('resize', notifyIfChanged, { passive: true });
}

function subscribe(listener: Listener): () => void {
  ensureGlobalListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getNarrowSnapshot(): boolean {
  const cur = readNarrowScreen();
  if (cur !== cachedNarrow) cachedNarrow = cur;
  return cachedNarrow;
}

function getDesktopMediaSnapshot(): boolean {
  const cur = readDesktopMedia();
  if (cur !== cachedDesktopMedia) cachedDesktopMedia = cur;
  return cachedDesktopMedia;
}

/** Shared single-listener narrow viewport check (`window.innerWidth < 768`). */
export function useIsNarrowScreen(): boolean {
  return useSyncExternalStore(subscribe, getNarrowSnapshot, () => false);
}

/** Shared single-listener desktop check (`window.innerWidth >= 768`). */
export function useIsDesktop(): boolean {
  return !useIsNarrowScreen();
}

/** Shared single-listener CSS media query check (`matchMedia('(min-width: 768px)')`). */
export function useIsDesktopMedia(): boolean {
  return useSyncExternalStore(subscribe, getDesktopMediaSnapshot, () => true);
}
