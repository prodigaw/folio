import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { usePreferencesActions } from '../context/PreferencesContext';
import { invalidatePortfolioQueries } from './useAppQueries';
import type { AlertEvent, PulseItem, StateResponse } from '../types/api';

interface LiveStreamState {
  connected: boolean;
}

// Isolated external store for live market pulse ticks so SSE pulse frames only re-render
// the small MarketPulseStrip instead of the entire App/WorkstationShell/Page tree.
let livePulseSnapshot: PulseItem[] | null = null;
const livePulseListeners = new Set<() => void>();

function setLivePulseStore(next: PulseItem[] | null): void {
  if (livePulseSnapshot === next) return;
  livePulseSnapshot = next;
  for (const fn of livePulseListeners) fn();
}

function subscribeLivePulse(fn: () => void): () => void {
  livePulseListeners.add(fn);
  return () => {
    livePulseListeners.delete(fn);
  };
}

function getLivePulseSnapshot(): PulseItem[] | null {
  return livePulseSnapshot;
}

export function useLivePulseStore(): PulseItem[] | null {
  return useSyncExternalStore(subscribeLivePulse, getLivePulseSnapshot, getLivePulseSnapshot);
}

interface QuoteUpdate {
  symbol: string;
  last_price: number;
  source?: string;
}

type LiveQuoteListener = (tick: { symbol: string; last_price: number; ts: number; source?: string }) => void;

const liveQuoteListeners = new Map<string, Set<LiveQuoteListener>>();

/**
 * Lightweight in-memory subscription for real-time SSE ticks by symbol,
 * enabling zero-re-render incremental candlestick updates inside KlineChart.
 */
export function subscribeLiveQuote(symbol: string, fn: LiveQuoteListener): () => void {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return () => {};
  let set = liveQuoteListeners.get(sym);
  if (!set) {
    set = new Set();
    liveQuoteListeners.set(sym, set);
  }
  set.add(fn);
  return () => {
    const cur = liveQuoteListeners.get(sym);
    if (!cur) return;
    cur.delete(fn);
    if (cur.size === 0) liveQuoteListeners.delete(sym);
  };
}

export function emitLiveQuoteTicks(updates: QuoteUpdate[]): void {
  if (updates.length === 0 || liveQuoteListeners.size === 0) return;
  const ts = Date.now();
  for (const u of updates) {
    const sym = u.symbol?.trim().toUpperCase();
    if (!sym || !Number.isFinite(u.last_price) || u.last_price <= 0) continue;
    const listeners = liveQuoteListeners.get(sym);
    if (!listeners || listeners.size === 0) continue;
    for (const fn of listeners) {
      try {
        fn({ symbol: sym, last_price: u.last_price, ts, source: u.source });
      } catch {
        // isolate listener failures
      }
    }
  }
}

/**
 * Applies a single tick or batch of live quotes to the cached StateResponse,
 * atomically recalculating position P&L, day change, weights, and top-level portfolio NAV totals.
 */
export function applyLiveQuotesToState(old: StateResponse | undefined, updates: QuoteUpdate[]): StateResponse | undefined {
  if (!old?.portfolio?.positions || updates.length === 0) return old;

  const priceMap = new Map<string, QuoteUpdate>();
  for (const u of updates) {
    const sym = u.symbol?.trim().toUpperCase();
    if (sym && Number.isFinite(u.last_price) && u.last_price > 0) {
      priceMap.set(sym, { symbol: sym, last_price: u.last_price, source: u.source });
    }
  }
  if (priceMap.size === 0) return old;

  let changed = false;
  const nextPositions = old.portfolio.positions.map((cur) => {
    const upd = priceMap.get(cur.symbol.toUpperCase());
    if (!upd) return cur;
    const px = upd.last_price;
    const nextSource = upd.source || cur.quote_source || 'schwab-wss';
    if (
      cur.last_price !== null &&
      cur.last_price !== undefined &&
      Math.abs(px - cur.last_price) < 1e-6 &&
      nextSource === cur.quote_source
    ) {
      return cur;
    }
    changed = true;
    const mv = Math.round(cur.quantity * px * 100) / 100;
    const pl = Math.round((mv - cur.cost_basis) * 100) / 100;
    const plPct = cur.cost_basis > 0 ? Math.round((pl / cur.cost_basis) * 10000) / 100 : cur.unrealized_pct;
    const prev = cur.prev_close;
    const dayChg = prev && prev > 0 ? Math.round((px - prev) * cur.quantity * 100) / 100 : cur.day_change;
    const dayPct = prev && prev > 0 ? Math.round(((px - prev) / prev) * 10000) / 100 : cur.day_change_pct;
    const updatedLots = (cur.lots ?? []).map((lot) => ({
      ...lot,
      market_value: Math.round(lot.quantity * px * 100) / 100,
    }));
    return {
      ...cur,
      last_price: px,
      market_value: mv,
      unrealized_pl: pl,
      unrealized_pct: plPct,
      day_change: dayChg,
      day_change_pct: dayPct,
      lots: updatedLots,
      quote_source: nextSource,
    };
  });

  if (!changed) return old;

  let totalMV = 0;
  let totalDayChg = 0;
  let prevDayMV = 0;
  let pricedCostBasis = 0;
  for (const p of nextPositions) {
    const mv = p.market_value ?? 0;
    totalMV += mv;
    totalDayChg += p.day_change ?? 0;
    if (p.last_price !== null && p.last_price !== undefined && p.last_price > 0) {
      pricedCostBasis += p.cost_basis ?? 0;
    }
    if (p.prev_close && p.prev_close > 0) {
      prevDayMV += p.prev_close * p.quantity;
    } else {
      prevDayMV += mv - (p.day_change ?? 0);
    }
  }
  totalMV = Math.round(totalMV * 100) / 100;
  totalDayChg = Math.round(totalDayChg * 100) / 100;
  pricedCostBasis = Math.round(pricedCostBasis * 100) / 100;

  const cash = old.portfolio.cash ?? 0;
  const totalAssets = Math.round((totalMV + cash) * 100) / 100;
  const effCost = pricedCostBasis > 0 ? pricedCostBasis : (old.portfolio.cost_basis ?? 0);
  const totalUnPL = Math.round((totalMV - effCost) * 100) / 100;
  const totalUnPct = effCost > 0 ? Math.round((totalUnPL / effCost) * 10000) / 100 : old.portfolio.unrealized_pct;
  const totalDayPct = prevDayMV > 0 ? Math.round((totalDayChg / prevDayMV) * 10000) / 100 : old.portfolio.day_change_pct;

  // Recompute weights against updated totalMV, preserving object identity for unchanged rows
  const weightedPositions = nextPositions.map((p) => {
    const nextWeight =
      totalMV > 0 && p.market_value != null ? Math.round((p.market_value / totalMV) * 10000) / 100 : p.weight;
    return nextWeight === p.weight ? p : { ...p, weight: nextWeight };
  });

  return {
    ...old,
    portfolio: {
      ...old.portfolio,
      market_value: totalMV,
      priced_cost_basis: pricedCostBasis,
      total_assets: totalAssets,
      unrealized_pl: totalUnPL,
      unrealized_pct: totalUnPct,
      day_change: totalDayChg,
      day_change_pct: totalDayPct,
      positions: weightedPositions,
    },
  };
}

export function useLiveStream(enabled: boolean, isDemo: boolean): LiveStreamState {
  const qc = useQueryClient();
  const { toast } = usePreferencesActions();
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    setLivePulseStore(null);
  }, [enabled, isDemo]);

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') {
      setConnected(false);
      return;
    }

    const stateKey = ['state', isDemo ? 'demo' : 'live'];
    const pulseKey = ['pulse', isDemo ? 'demo' : 'live'];
    let es: EventSource | null = null;
    let lastSessionCheckAt = 0;
    const pendingTicks = new Map<string, QuoteUpdate>();
    let tickFlushTimer: number | null = null;

    const flushPendingTicks = () => {
      if (tickFlushTimer !== null) {
        window.clearTimeout(tickFlushTimer);
        tickFlushTimer = null;
      }
      if (pendingTicks.size === 0) return;
      const batch = Array.from(pendingTicks.values());
      pendingTicks.clear();
      qc.setQueryData<StateResponse>(stateKey, (old) => applyLiveQuotesToState(old, batch));
    };

    const enqueueStateTick = (u: QuoteUpdate) => {
      pendingTicks.set(u.symbol.trim().toUpperCase(), u);
      if (tickFlushTimer === null) {
        tickFlushTimer = window.setTimeout(flushPendingTicks, 120);
      }
    };

    const onPulse = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as { data?: PulseItem[] };
        if (Array.isArray(parsed.data)) {
          setLivePulseStore(parsed.data);
          qc.setQueryData(pulseKey, (prev: { items?: PulseItem[]; is_demo?: boolean } | undefined) => ({
            items: parsed.data!,
            is_demo: prev?.is_demo ?? isDemo,
          }));
        }
      } catch {
        // ignore malformed frame
      }
    };

    const onQuoteTick = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as { data?: { symbol?: string; last_price?: number } };
        if (!parsed.data?.symbol || !parsed.data?.last_price) return;
        const tickUpdate = {
          symbol: parsed.data.symbol,
          last_price: parsed.data.last_price,
          source: 'schwab-wss',
        };
        // Immediate zero-re-render tick forwarding to active KlineChart canvas
        emitLiveQuoteTicks([tickUpdate]);
        // Coalesce high-frequency ticks into a 120ms micro-batch before updating React Query state
        enqueueStateTick(tickUpdate);
      } catch {
        // ignore malformed tick
      }
    };

    const onQuoteBatch = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as { data?: QuoteUpdate[] };
        if (!Array.isArray(parsed.data) || parsed.data.length === 0) return;
        emitLiveQuoteTicks(parsed.data);
        if (tickFlushTimer !== null) {
          window.clearTimeout(tickFlushTimer);
          tickFlushTimer = null;
        }
        const merged = [...Array.from(pendingTicks.values()), ...parsed.data];
        pendingTicks.clear();
        qc.setQueryData<StateResponse>(stateKey, (old) => applyLiveQuotesToState(old, merged));
      } catch {
        // ignore malformed batch
      }
    };

    const onOrderUpdate = () => {
      void qc.invalidateQueries({ queryKey: ['trade-orders'] });
      void qc.invalidateQueries({ queryKey: ['trade-accounts'] });
    };

    const onSyncComplete = () => {
      invalidatePortfolioQueries(qc);
    };

    const onAlertTriggered = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as { data?: AlertEvent };
        if (parsed.data?.message) {
          toast(parsed.data.message, 'warning');
          void qc.invalidateQueries({ queryKey: ['alerts'] });
        }
      } catch {
        // ignore malformed alert
      }
    };

    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const closeStream = () => {
      clearReconnectTimer();
      if (tickFlushTimer !== null) {
        window.clearTimeout(tickFlushTimer);
        tickFlushTimer = null;
      }
      pendingTicks.clear();
      if (!es) return;
      es.removeEventListener('pulse', onPulse);
      es.removeEventListener('quote_tick', onQuoteTick);
      es.removeEventListener('quote_batch', onQuoteBatch);
      es.removeEventListener('order_update', onOrderUpdate);
      es.removeEventListener('sync_complete', onSyncComplete);
      es.removeEventListener('alert_triggered', onAlertTriggered);
      es.close();
      es = null;
      setConnected(false);
    };

    const openStream = () => {
      if (es || (typeof document !== 'undefined' && document.hidden)) return;
      clearReconnectTimer();
      const cur = new EventSource('/api/v1/stream');
      cur.onopen = () => {
        if (es !== cur) return;
        reconnectAttempt = 0;
        setConnected(true);
      };
      cur.onerror = () => {
        if (es !== cur) return;
        setConnected(false);
        if (cur.readyState === EventSource.CLOSED) {
          const now = Date.now();
          if (now - lastSessionCheckAt > 10_000) {
            lastSessionCheckAt = now;
            void qc
              .fetchQuery({
                queryKey: ['session'],
                queryFn: () => api.session(),
                staleTime: 0,
              })
              .then((sess) => {
                if (sess && (sess.mode === 'expired' || sess.mode === 'anonymous')) {
                  void qc.invalidateQueries({ queryKey: ['bootstrap'] });
                }
              })
              .catch(() => {});
          }
          // Close permanent CLOSED handle and schedule jittered exponential backoff reconnect while tab is visible
          closeStream();
          if (typeof document === 'undefined' || !document.hidden) {
            const baseDelay = Math.min(30_000, 3_000 * Math.pow(2, Math.min(4, reconnectAttempt)));
            const jitter = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
            reconnectAttempt += 1;
            reconnectTimer = window.setTimeout(() => {
              reconnectTimer = null;
              openStream();
            }, jitter);
          }
        }
      };
      cur.addEventListener('pulse', onPulse);
      cur.addEventListener('quote_tick', onQuoteTick);
      cur.addEventListener('quote_batch', onQuoteBatch);
      cur.addEventListener('order_update', onOrderUpdate);
      cur.addEventListener('sync_complete', onSyncComplete);
      cur.addEventListener('alert_triggered', onAlertTriggered);
      es = cur;
    };

    openStream();

    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        closeStream();
      } else {
        reconnectAttempt = 0;
        openStream();
        if (hiddenAt > 0 && Date.now() - hiddenAt > 30_000) {
          void qc.invalidateQueries({ queryKey: stateKey });
        }
        hiddenAt = 0;
      }
    };
    const onOnline = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      reconnectAttempt = 0;
      openStream();
      void qc.invalidateQueries({ queryKey: stateKey });
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
      closeStream();
    };
  }, [enabled, isDemo, qc, toast]);

  return { connected };
}
