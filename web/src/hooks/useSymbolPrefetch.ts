import { useCallback, useContext, useMemo } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { usePreferences } from '../context/PreferencesContext';
import {
  cancelSymbolHoverPrefetch,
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
  const {
    accountScope,
    curveRange,
    benchmark,
    ledgerMethod,
    klineRange,
    klineExtendedHours,
  } = usePreferences();

  const ctx = useMemo<RoutePrefetchContext | null>(
    () =>
      qc
        ? {
            qc,
            enabled,
            accountScope,
            curveRange,
            benchmark,
            ledgerMethod,
            klineRange,
            klineExtendedHours,
            canTrade,
            defaultSymbol: 'NVDA',
          }
        : null,
    [qc, enabled, accountScope, curveRange, benchmark, ledgerMethod, klineRange, klineExtendedHours, canTrade]
  );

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
