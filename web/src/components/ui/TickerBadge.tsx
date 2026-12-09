import React, { useState } from 'react';

const failedLogoCache = new Set<string>();
const loadedLogoCache = new Set<string>();

export type TickerBadgeSize = 'xs' | 'sm' | 'md' | 'lg';

const SIZE_CLASSES: Record<TickerBadgeSize, string> = {
  xs: 'h-6 w-6 rounded-lg text-[9.5px]',
  sm: 'h-7 w-7 rounded-lg text-[10px]',
  md: 'h-9 w-9 rounded-xl text-[11.5px]',
  lg: 'h-10 w-10 rounded-2xl text-xs',
};

const IMG_PADDING: Record<TickerBadgeSize, string> = {
  xs: 'p-0.5',
  sm: 'p-0.5',
  md: 'p-1',
  lg: 'p-1',
};

export function clearLogoMemoryCache(): void {
  failedLogoCache.clear();
  loadedLogoCache.clear();
}

export function resetTickerLogoCacheForTest(): void {
  clearLogoMemoryCache();
}

export const TickerBadge: React.FC<{
  symbol: string;
  isEtf?: boolean;
  size?: TickerBadgeSize;
  className?: string;
}> = React.memo(({ symbol, isEtf = false, size = 'md', className = '' }) => {
  const sym = symbol.trim().toUpperCase();
  const [prevSym, setPrevSym] = useState(sym);
  const [failed, setFailed] = useState<boolean>(() => !sym || failedLogoCache.has(sym));
  const [loaded, setLoaded] = useState<boolean>(() => Boolean(sym && loadedLogoCache.has(sym)));

  // Synchronously align state on symbol change before paint to prevent a 1-frame stale logo flash.
  if (prevSym !== sym) {
    setPrevSym(sym);
    setFailed(!sym || failedLogoCache.has(sym));
    setLoaded(Boolean(sym && loadedLogoCache.has(sym)));
  }

  const showImage = Boolean(sym) && !failed;
  const src = `/api/v1/logo/${encodeURIComponent(sym)}?v=3`;

  return (
    <span
      data-testid={`ticker-badge-${sym}`}
      className={`num relative inline-flex shrink-0 items-center justify-center overflow-hidden tracking-tight select-none ${SIZE_CLASSES[size]} ${className}`}
      style={
        loaded
          ? {
              fontWeight: 700,
              backgroundColor: 'var(--logo-plate)',
              boxShadow: 'inset 0 0 0 1px var(--border-strong)',
            }
          : isEtf
          ? {
              fontWeight: 700,
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent)',
              boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 24%, transparent)',
            }
          : {
              fontWeight: 700,
              backgroundColor: 'var(--surface-inset)',
              color: 'var(--text)',
              boxShadow: 'inset 0 0 0 1px var(--border-strong)',
            }
      }
    >
      {!loaded && <span>{sym.slice(0, 4)}</span>}
      {showImage && (
        <img
          src={src}
          alt={sym}
          loading="lazy"
          decoding="async"
          fetchPriority="low"
          onLoad={() => {
            loadedLogoCache.add(sym);
            setLoaded(true);
          }}
          onError={() => {
            failedLogoCache.add(sym);
            setFailed(true);
            setLoaded(false);
          }}
          className={`absolute inset-0 h-full w-full object-contain ${IMG_PADDING[size]} transition-opacity duration-150 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </span>
  );
});
