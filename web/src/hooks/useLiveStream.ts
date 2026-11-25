import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePreferences } from '../context/PreferencesContext';
import type { AlertEvent, PulseItem, StateResponse } from '../types/api';

interface LiveStreamState {
  connected: boolean;
  livePulse: PulseItem[] | null;
}

interface QuoteUpdate {
  symbol: string;
  last_price: number;
  source?: string;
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
    changed = true;
    const px = upd.last_price;
    const mv = Math.round(cur.quantity * px * 100) / 100;
    const pl = Math.round((mv - cur.cost_basis) * 100) / 100;
    const plPct = cur.cost_basis > 0 ? Math.round((pl / cur.cost_basis) * 10000) / 100 : cur.unrealized_pct;
    const prev = cur.prev_close;
    const dayChg = prev && prev > 0 ? Math.round((px - prev) * cur.quantity * 100) / 100 : cur.day_change;
    const dayPct = prev && prev > 0 ? Math.round(((px - prev) / prev) * 10000) / 100 : cur.day_change_pct;
    return {
      ...cur,
      last_price: px,
      market_value: mv,
      unrealized_pl: pl,
      unrealized_pct: plPct,
      day_change: dayChg,
      day_change_pct: dayPct,
      quote_source: upd.source || cur.quote_source || 'schwab-wss',
    };
  });

  if (!changed) return old;

  let totalMV = 0;
  let totalDayChg = 0;
  let prevDayMV = 0;
  for (const p of nextPositions) {
    const mv = p.market_value ?? 0;
    totalMV += mv;
    totalDayChg += p.day_change ?? 0;
    if (p.prev_close && p.prev_close > 0) {
      prevDayMV += p.prev_close * p.quantity;
    } else {
      prevDayMV += mv - (p.day_change ?? 0);
    }
  }
  totalMV = Math.round(totalMV * 100) / 100;
  totalDayChg = Math.round(totalDayChg * 100) / 100;

  const cash = old.portfolio.cash ?? 0;
  const totalAssets = Math.round((totalMV + cash) * 100) / 100;
  const costBasis = old.portfolio.cost_basis ?? 0;
  const totalUnPL = Math.round((totalMV - costBasis) * 100) / 100;
  const totalUnPct = costBasis > 0 ? Math.round((totalUnPL / costBasis) * 10000) / 100 : old.portfolio.unrealized_pct;
  const totalDayPct = prevDayMV > 0 ? Math.round((totalDayChg / prevDayMV) * 10000) / 100 : old.portfolio.day_change_pct;

  // Recompute weights against updated totalMV
  const weightedPositions = nextPositions.map((p) => ({
    ...p,
    weight: totalMV > 0 && p.market_value != null ? Math.round((p.market_value / totalMV) * 10000) / 100 : p.weight,
  }));

  return {
    ...old,
    portfolio: {
      ...old.portfolio,
      market_value: totalMV,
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
  const { toast } = usePreferences();
  const [connected, setConnected] = useState(false);
  const [livePulse, setLivePulse] = useState<PulseItem[] | null>(null);

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') {
      setConnected(false);
      return;
    }

    const es = new EventSource('/api/v1/stream');

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    const stateKey = ['state', isDemo ? 'demo' : 'live'];

    const onPulse = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as { data?: PulseItem[] };
        if (Array.isArray(parsed.data)) {
          setLivePulse(parsed.data);
          qc.setQueryData(['pulse'], (prev: { items?: PulseItem[]; is_demo?: boolean } | undefined) => ({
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
        qc.setQueryData<StateResponse>(stateKey, (old) =>
          applyLiveQuotesToState(old, [
            { symbol: parsed.data!.symbol!, last_price: parsed.data!.last_price!, source: 'schwab-wss' },
          ])
        );
      } catch {
        // ignore malformed tick
      }
    };

    const onQuoteBatch = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as { data?: QuoteUpdate[] };
        if (!Array.isArray(parsed.data) || parsed.data.length === 0) return;
        qc.setQueryData<StateResponse>(stateKey, (old) => applyLiveQuotesToState(old, parsed.data!));
      } catch {
        // ignore malformed batch
      }
    };

    const onOrderUpdate = () => {
      void qc.invalidateQueries({ queryKey: ['trade-orders'] });
      void qc.invalidateQueries({ queryKey: ['trade-accounts'] });
    };

    const onSyncComplete = () => {
      void qc.invalidateQueries({ queryKey: ['state'] });
      void qc.invalidateQueries({ queryKey: ['ledger-tax-lots'] });
      void qc.invalidateQueries({ queryKey: ['equity-curve'] });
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

    es.addEventListener('pulse', onPulse);
    es.addEventListener('quote_tick', onQuoteTick);
    es.addEventListener('quote_batch', onQuoteBatch);
    es.addEventListener('order_update', onOrderUpdate);
    es.addEventListener('sync_complete', onSyncComplete);
    es.addEventListener('alert_triggered', onAlertTriggered);

    return () => {
      es.removeEventListener('pulse', onPulse);
      es.removeEventListener('quote_tick', onQuoteTick);
      es.removeEventListener('quote_batch', onQuoteBatch);
      es.removeEventListener('order_update', onOrderUpdate);
      es.removeEventListener('sync_complete', onSyncComplete);
      es.removeEventListener('alert_triggered', onAlertTriggered);
      es.close();
      setConnected(false);
    };
  }, [enabled, isDemo, qc, toast]);

  return { connected, livePulse };
}
