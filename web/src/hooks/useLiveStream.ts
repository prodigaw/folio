import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PulseItem, StateResponse } from '../types/api';

interface LiveStreamState {
  connected: boolean;
  livePulse: PulseItem[] | null;
  lastTickAt: number | null;
}

export function useLiveStream(enabled: boolean, isDemo: boolean): LiveStreamState {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [livePulse, setLivePulse] = useState<PulseItem[] | null>(null);
  const [lastTickAt, setLastTickAt] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') {
      setConnected(false);
      return;
    }

    const es = new EventSource('/api/v1/stream');

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    const onPulse = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as { data?: PulseItem[] };
        if (Array.isArray(parsed.data)) {
          setLivePulse(parsed.data);
          setLastTickAt(Date.now());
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
        const sym = parsed.data?.symbol?.toUpperCase();
        const px = parsed.data?.last_price;
        if (!sym || !px || px <= 0) return;
        setLastTickAt(Date.now());
        qc.setQueryData<StateResponse>(['state', isDemo ? 'demo' : 'live'], (old) => {
          if (!old?.portfolio?.positions) return old;
          const idx = old.portfolio.positions.findIndex((p) => p.symbol === sym);
          if (idx < 0) return old;
          const nextPositions = [...old.portfolio.positions];
          const cur = nextPositions[idx];
          const mv = Math.round(cur.quantity * px * 100) / 100;
          const pl = Math.round((mv - cur.cost_basis) * 100) / 100;
          const plPct = cur.cost_basis > 0 ? Math.round((pl / cur.cost_basis) * 10000) / 100 : cur.unrealized_pct;
          nextPositions[idx] = {
            ...cur,
            last_price: px,
            market_value: mv,
            unrealized_pl: pl,
            unrealized_pct: plPct,
            quote_source: 'schwab-wss',
          };
          return {
            ...old,
            portfolio: {
              ...old.portfolio,
              positions: nextPositions,
            },
          };
        });
      } catch {
        // ignore malformed tick
      }
    };

    const onOrderUpdate = () => {
      setLastTickAt(Date.now());
      void qc.invalidateQueries({ queryKey: ['trade-orders'] });
      void qc.invalidateQueries({ queryKey: ['trade-accounts'] });
    };

    const onSyncComplete = () => {
      setLastTickAt(Date.now());
      void qc.invalidateQueries({ queryKey: ['state'] });
      void qc.invalidateQueries({ queryKey: ['ledger-tax-lots'] });
      void qc.invalidateQueries({ queryKey: ['equity-curve'] });
    };

    es.addEventListener('pulse', onPulse);
    es.addEventListener('quote_tick', onQuoteTick);
    es.addEventListener('order_update', onOrderUpdate);
    es.addEventListener('sync_complete', onSyncComplete);

    return () => {
      es.removeEventListener('pulse', onPulse);
      es.removeEventListener('quote_tick', onQuoteTick);
      es.removeEventListener('order_update', onOrderUpdate);
      es.removeEventListener('sync_complete', onSyncComplete);
      es.close();
      setConnected(false);
    };
  }, [enabled, isDemo, qc]);

  return { connected, livePulse, lastTickAt };
}
