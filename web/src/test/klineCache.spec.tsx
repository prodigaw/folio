import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import {
  KLINE_CACHE_MAX_ENTRIES,
  aggregateKlineBars,
  clearCachedKlines,
  flushPendingPersist,
  readCachedKlines,
  resetKlineCacheForTest,
  writeCachedKlines,
} from '../utils/klineCache';
import { api } from '../api/client';
import type { KlineBar, KlineResponse } from '../types/api';

const mockInit = vi.fn();
const mockDispose = vi.fn();
const mockGetBarsCalls = vi.fn();

vi.mock('klinecharts', () => {
  const createChartMock = () => {
    let loader: {
      getBars?: (p: { type: string; callback: (bars: unknown[], more?: boolean) => void }) => void;
    } | null = null;
    const triggerInit = () => {
      loader?.getBars?.({
        type: 'init',
        callback: (bars) => {
          mockGetBarsCalls(Array.isArray(bars) ? bars.length : 0);
        },
      });
    };
    return {
      setDataLoader: vi.fn((l) => {
        loader = l;
      }),
      subscribeAction: vi.fn(),
      unsubscribeAction: vi.fn(),
      setScrollEnabled: vi.fn(),
      setSymbol: vi.fn(() => triggerInit()),
      setPeriod: vi.fn(() => triggerInit()),
      resetData: vi.fn(() => triggerInit()),
      setBarSpace: vi.fn(),
      setOffsetRightDistance: vi.fn(),
      scrollToRealTime: vi.fn(),
      scrollToDataIndex: vi.fn(),
      getBarSpace: () => ({ bar: 8 }),
      getVisibleRange: () => ({ from: 0, to: 100 }),
      getSize: () => ({ width: 800, height: 360 }),
      setTimezone: vi.fn(),
      setStyles: vi.fn(),
      overrideYAxis: vi.fn(),
      removeIndicator: vi.fn(),
      createIndicator: vi.fn(),
      setPaneOptions: vi.fn(),
      resize: vi.fn(),
      removeOverlay: vi.fn(),
      createOverlay: vi.fn(),
      overrideOverlay: vi.fn(),
      getOverlays: () => [],
      zoomAtCoordinate: vi.fn(),
    };
  };
  return {
    init: (...args: unknown[]) => {
      mockInit(...args);
      return createChartMock();
    },
    dispose: (...args: unknown[]) => mockDispose(...args),
    registerIndicator: vi.fn(),
    registerOverlay: vi.fn(),
  };
});

import { KlineChart } from '../components/charts/KlineChart';
import { PreferencesProvider } from '../context/PreferencesContext';

function makeBars(count: number, start = 1700000000): KlineBar[] {
  return Array.from({ length: count }, (_, i) => ({
    t: start + i * 86400,
    o: 100 + i * 0.5,
    h: 101 + i * 0.5,
    l: 99 + i * 0.5,
    c: 100.5 + i * 0.5,
    v: 100000 + i * 100,
  }));
}

describe('Client K-line SWR cache & HTML prefetch consumption', () => {
  beforeEach(() => {
    localStorage.clear();
    resetKlineCacheForTest();
    delete window.__FOLIO_KLINE_PREFETCH__;
    delete window.__FOLIO_OVERVIEW_PREFETCH__;
    mockInit.mockClear();
    mockDispose.mockClear();
    mockGetBarsCalls.mockClear();
  });

  it('persists bounded OHLCV slices, isolates demo vs live, and enforces LRU cap', () => {
    const bigBars = makeBars(500);
    const liveRes: KlineResponse = { symbol: 'NVDA', ktype: 2, source: 'schwab', bars: bigBars };
    writeCachedKlines(liveRes, false, false);

    // Must cap persisted slice to 360 recent bars and isolate demo from live
    const hitLive = readCachedKlines('nvda', 2, false, false);
    expect(hitLive?.bars.length).toBe(360);
    expect(hitLive?.bars[0].t).toBe(bigBars[140].t);
    expect(readCachedKlines('NVDA', 2, false, true)).toBeUndefined();

    // Slicing to smaller num returns tail cleanly
    const sliced = readCachedKlines('NVDA', 2, false, false, 60);
    expect(sliced?.bars.length).toBe(60);
    expect(sliced?.bars[59].t).toBe(bigBars[499].t);

    // LRU cap: write KLINE_CACHE_MAX_ENTRIES + 4 distinct symbols -> keeps at most KLINE_CACHE_MAX_ENTRIES most recent
    const total = KLINE_CACHE_MAX_ENTRIES + 4;
    for (let i = 0; i < total; i++) {
      writeCachedKlines({ symbol: `SYM${i}`, ktype: 2, source: 'schwab', bars: makeBars(30) }, false, false);
    }
    expect(readCachedKlines('SYM0', 2, false, false)).toBeUndefined();
    expect(readCachedKlines(`SYM${total - 1}`, 2, false, false)?.bars.length).toBe(30);

    clearCachedKlines();
    expect(readCachedKlines(`SYM${total - 1}`, 2, false, false)).toBeUndefined();
  });

  it('derives weekly/monthly/quarterly/yearly bars from daily and 5m/15m/60m bars from 1m accurately', () => {
    // 5 trading days in the same ISO week (Mon Dec 1 .. Fri Dec 5, 2025)
    const mon = Math.floor(Date.UTC(2025, 11, 1, 6, 0, 0) / 1000);
    const daily: KlineBar[] = [
      { t: mon, o: 100, h: 105, l: 98, c: 104, v: 1000 },
      { t: mon + 86400, o: 104, h: 110, l: 103, c: 108, v: 1500 },
      { t: mon + 2 * 86400, o: 108, h: 109, l: 95, c: 97, v: 2000 },
      { t: mon + 3 * 86400, o: 97, h: 112, l: 96, c: 111, v: 2500 },
      { t: mon + 4 * 86400, o: 111, h: 115, l: 110, c: 114, v: 3000 },
    ];
    const weekly = aggregateKlineBars(daily, 3);
    expect(weekly).toHaveLength(1);
    expect(weekly[0]).toEqual({ t: mon, o: 100, h: 115, l: 95, c: 114, v: 10000 });

    const monthly = aggregateKlineBars(daily, 4);
    expect(monthly).toHaveLength(1);
    expect(monthly[0].c).toBe(114);

    // 10 consecutive 1m bars -> 2 exact 5m bars
    const baseMin = 1764600000; // divisible by 300
    const intra1m: KlineBar[] = Array.from({ length: 10 }, (_, i) => ({
      t: baseMin + i * 60,
      o: 200 + i,
      h: 202 + i,
      l: 199 + i,
      c: 201 + i,
      v: 500,
    }));
    const intra5m = aggregateKlineBars(intra1m, 6);
    expect(intra5m).toHaveLength(2);
    expect(intra5m[0]).toEqual({ t: baseMin, o: 200, h: 206, l: 199, c: 205, v: 2500 });
    expect(intra5m[1]).toEqual({ t: baseMin + 300, o: 205, h: 211, l: 204, c: 210, v: 2500 });
  });

  it('consumes inline HTML __FOLIO_KLINE_PREFETCH__ without duplicate network fetch', async () => {
    const preBars = makeBars(12);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    window.__FOLIO_KLINE_PREFETCH__ = {
      sym: 'NVDA',
      kt: 2,
      ext: false,
      num: 360,
      p: Promise.resolve({
        ok: true,
        data: { symbol: 'NVDA', ktype: 2, source: 'schwab', bars: preBars },
      }),
    };

    const res = await api.klines('nvda', 2, 360, false, '');
    expect(res.symbol).toBe('NVDA');
    expect(res.bars.length).toBe(12);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.__FOLIO_KLINE_PREFETCH__).toBeUndefined();
    fetchSpy.mockRestore();
  });

  it('keeps KLineChart instance alive across transient empty bars during symbol switch', () => {
    const barsA = makeBars(60);
    const barsB = makeBars(60, 1705000000);

    const { rerender, unmount } = render(
      <PreferencesProvider>
        <KlineChart symbol="NVDA" bars={barsA} />
      </PreferencesProvider>
    );
    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(mockDispose).toHaveBeenCalledTimes(0);

    // Transient loading state while switching to AAPL (bars = [])
    rerender(
      <PreferencesProvider>
        <KlineChart symbol="AAPL" bars={[]} loading={true} />
      </PreferencesProvider>
    );
    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(mockDispose).toHaveBeenCalledTimes(0);

    // AAPL bars arrive -> reuses exact same live chart instance!
    rerender(
      <PreferencesProvider>
        <KlineChart symbol="AAPL" bars={barsB} loading={false} />
      </PreferencesProvider>
    );
    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(mockDispose).toHaveBeenCalledTimes(0);
    // Initial NVDA mount + AAPL switch must each trigger exactly ONE getBars('init') ingestion (not 3x!)
    expect(mockGetBarsCalls).toHaveBeenCalledTimes(2);

    unmount();
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });

  it('persists sharded per-symbol K-line entries and lazy-hydrates only the requested symbol on cold reload', () => {
    writeCachedKlines({ symbol: 'NVDA', ktype: 2, source: 'schwab', bars: makeBars(45) }, false, false);
    writeCachedKlines({ symbol: 'AAPL', ktype: 2, source: 'schwab', bars: makeBars(50) }, false, false);
    flushPendingPersist();

    // Simulate cold reload (empty in-memory map, sharded localStorage intact)
    resetKlineCacheForTest();
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');
    const hit = readCachedKlines('NVDA', 2, false, false);
    expect(hit?.bars.length).toBe(45);
    const readKeys = getItemSpy.mock.calls.map((c) => c[0]);
    expect(readKeys).toContain('folio.klineCache.item.v2.l:NVDA:2:0');
    expect(readKeys).not.toContain('folio.klineCache.item.v2.l:AAPL:2:0');
    getItemSpy.mockRestore();
  });

  it('deduplicates same-day dual-timestamp candles on both write and cold localStorage hydration', () => {
    const nov30 = Math.floor(Date.UTC(2026, 10, 30, 6, 0, 0) / 1000);
    const dec1EST = Math.floor(Date.UTC(2026, 11, 1, 5, 0, 0) / 1000);
    const dec1CST = Math.floor(Date.UTC(2026, 11, 1, 6, 0, 0) / 1000);
    const dec2EST = Math.floor(Date.UTC(2026, 11, 2, 5, 0, 0) / 1000);
    const dec2CST = Math.floor(Date.UTC(2026, 11, 2, 6, 0, 0) / 1000);

    // Simulate pre-fix stale localStorage shard containing duplicate Dec 1 & Dec 2 candles
    const key = 'l:GOOG:2:0';
    const now = Date.now();
    localStorage.setItem('folio.klineCache.idx.v2', JSON.stringify([{ key, ktype: 2, savedAt: now }]));
    localStorage.setItem(
      `folio.klineCache.item.v2.${key}`,
      JSON.stringify({
        key,
        symbol: 'GOOG',
        ktype: 2,
        extended: false,
        isDemo: false,
        source: 'schwab',
        savedAt: now,
        bars: [
          { t: nov30, o: 275.95, h: 292.46, l: 275.95, c: 291.78, v: 45000263 },
          { t: dec1EST, o: 291.77, h: 298.15, l: 291.25, c: 296.6, v: 30496154 },
          { t: dec1CST, o: 291.77, h: 298.15, l: 291.25, c: 296.6, v: 30750530 },
          { t: dec2EST, o: 295.32, h: 296.38, l: 287.55, c: 288.49, v: 20889101 },
          { t: dec2CST, o: 295.32, h: 296.38, l: 287.55, c: 288.49, v: 21050862 },
        ],
      })
    );

    resetKlineCacheForTest();
    const hydrated = readCachedKlines('GOOG', 2, false, false);
    expect(hydrated?.bars.length).toBe(3);
    expect(hydrated?.bars.map((b) => b.t)).toEqual([nov30, dec1CST, dec2CST]);
    expect(hydrated?.bars[1].v).toBe(30750530);
    expect(hydrated?.bars[2].v).toBe(21050862);
  });
});
