export const DRAWINGS_LS_PREFIX = 'folio.klineDrawings.v1.';
export const LOGO_CACHE_NAME = 'folio-logos-v1';

let sparklineCleaner: (() => void) | null = null;

export function registerSparklineCleaner(fn: () => void): void {
  sparklineCleaner = fn;
}

export function clearSparklineMemoryCache(): void {
  sparklineCleaner?.();
}

export function clearPersistedDrawings(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(DRAWINGS_LS_PREFIX)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors
  }
}
