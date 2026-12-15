import { useCallback, useContext, useMemo } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import {
  cancelSymbolHoverPrefetch,
  isConstrainedNetwork,
  prefetchSymbolResearch,
  scheduleSymbolHoverPrefetch,
  type RoutePrefetchContext,
} from '../utils/routePrefetch';

/**
 * Returns hover/touch intent handlers that warm ResearchPage + klinecharts engine + K-line/overview APIs
 * ~100ms before a click or tap completes, making symbol K-line navigation feel instant on Web & App.
 */
export function useSymbolPrefetch(enabled = true, canTrade = false) {
  const qc = useContext(QueryClientContext);

  const ctx = useMemo<RoutePrefetchContext | null>(() => {
    if (!qc || !enabled || isConstrainedNetwork()) return null;
    // Deliberately omit `isDemo`, `klineRange`, and `klineExtendedHours` so routePrefetch always
    // reads fresh session & K-line preferences at prefetch time without subscribing callers to context churn.
    return {
      qc,
      enabled,
      accountScope: 'ALL',
      curveRange: '1m',
      benchmark: '',
      ledgerMethod: 'hifo',
      canTrade,
      defaultSymbol: 'NVDA',
    };
  }, [qc, enabled, canTrade]);

  const getPrefetchHandlers = useCallback(
    (symbol: string) => ({
      onMouseEnter: () => scheduleSymbolHoverPrefetch(symbol, ctx, 85),
      onMouseLeave: () => cancelSymbolHoverPrefetch(symbol),
      onTouchStart: () => prefetchSymbolResearch(symbol, ctx),
    }),
    [ctx]
  );

  const prefetchNow = useCallback(
    (symbol: string) => {
      prefetchSymbolResearch(symbol, ctx);
    },
    [ctx]
  );

  return { getPrefetchHandlers, prefetchNow };
}
