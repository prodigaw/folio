import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KlineBar } from '../types/api';

// Stateful mock of klinecharts so KlineChart's full zoom persistence lifecycle runs in jsdom
const mockChartHarness = vi.hoisted(() => {
  type ActionCb = (data?: unknown) => void;

  interface MockChartState {
    barSpace: number;
    offsetRight: number;
    dataLen: number;
    setBarSpaceHistory: number[];
    actions: Map<string, Set<ActionCb>>;
    dataLoader: {
      getBars?: (p: { type: string; callback: (bars: unknown[], more?: boolean) => void }) => void;
    } | null;
  }

  let current: MockChartState | null = null;

  function makeChart() {
    const state: MockChartState = {
      barSpace: 6,
      offsetRight: 48,
      dataLen: 0,
      setBarSpaceHistory: [],
      actions: new Map(),
      dataLoader: null,
    };
    current = state;

    const triggerInit = () => {
      if (!state.dataLoader?.getBars) return;
      state.dataLoader.getBars({
        type: 'init',
        callback: (bars) => {
          state.dataLen = Array.isArray(bars) ? bars.length : 0;
        },
      });
    };

    const chart = {
      setDataLoader: (loader: MockChartState['dataLoader']) => {
        state.dataLoader = loader;
      },
      subscribeAction: (type: string, cb: ActionCb) => {
        if (!state.actions.has(type)) state.actions.set(type, new Set());
        state.actions.get(type)!.add(cb);
      },
      unsubscribeAction: (type: string, cb?: ActionCb) => {
        if (!cb) state.actions.delete(type);
        else state.actions.get(type)?.delete(cb);
      },
      getSize: () => ({ width: 720, height: 368 }),
      setBarSpace: (space: number) => {
        state.barSpace = space;
        state.setBarSpaceHistory.push(space);
      },
      getBarSpace: () => ({
        bar: state.barSpace,
        halfBar: state.barSpace / 2,
        gapBar: 1,
        halfGapBar: 0,
      }),
      setOffsetRightDistance: (d: number) => {
        state.offsetRight = d;
      },
      getOffsetRightDistance: () => state.offsetRight,
      scrollToRealTime: () => {},
      scrollToDataIndex: () => {},
      getVisibleRange: () => {
        const visibleBars = Math.max(1, Math.round((720 - state.offsetRight) / Math.max(0.05, state.barSpace)));
        const to = state.dataLen;
        const from = Math.max(0, to - visibleBars);
        return { from, to, realFrom: from, realTo: to };
      },
      setSymbol: () => triggerInit(),
      setPeriod: () => triggerInit(),
      resetData: () => triggerInit(),
      setTimezone: () => {},
      setStyles: () => {},
      overrideYAxis: () => {},
      removeIndicator: () => true,
      createIndicator: () => 'ind',
      setPaneOptions: () => {},
      resize: () => {},
      removeOverlay: () => true,
      createOverlay: () => 'ov',
      getOverlays: () => [],
      overrideOverlay: () => true,
      setScrollEnabled: () => {},
      zoomAtCoordinate: (scale: number) => {
        state.barSpace = Math.max(0.05, Math.min(40, state.barSpace * scale));
        state.actions.get('onZoom')?.forEach((cb) => cb({ scale }));
      },
    };
    return chart;
  }

  return {
    makeChart,
    getState: () => current,
    emitZoom: (newBarSpace: number) => {
      if (!current) return;
      current.barSpace = newBarSpace;
      current.actions.get('onZoom')?.forEach((cb) => cb({ scale: 1 }));
    },
  };
});

vi.mock('klinecharts', () => ({
  init: () => mockChartHarness.makeChart(),
  dispose: () => {},
  registerIndicator: () => {},
  registerOverlay: () => {},
}));

import { KlineChart } from '../components/charts/KlineChart';
import { PreferencesProvider, useKlinePreferences, type KlineRange } from '../context/PreferencesContext';

function makeDailyBars(count: number, startSec = 1700000000): KlineBar[] {
  return Array.from({ length: count }, (_, i) => {
    const c = 100 + i * 0.5;
    return { t: startSec + i * 86400, o: c - 0.5, h: c + 1, l: c - 1, c, v: 10000 };
  });
}

const RangeSwitcher: React.FC = () => {
  const { klineRange, setKlineRange, klineRememberZoom, setKlineRememberZoom } = useKlinePreferences();
  return (
    <div>
      <span data-testid="active-range">{klineRange}</span>
      <button type="button" onClick={() => setKlineRange('day')}>
        switch-day
      </button>
      <button type="button" onClick={() => setKlineRange('week')}>
        switch-week
      </button>
      <button
        type="button"
        data-testid="toggle-remember-zoom"
        onClick={() => setKlineRememberZoom(!klineRememberZoom)}
      >
        {klineRememberZoom ? 'remember-on' : 'remember-off'}
      </button>
    </div>
  );
};

describe('KlineChart per-timeframe zoom scale persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  it('auto-saves daily zoom scale on zoom/quick-zoom and restores it across symbols, timeframes, and reloads', () => {
    const barsNVDA = makeDailyBars(260);
    const barsAAPL = makeDailyBars(260);

    const { rerender, unmount } = render(
      <PreferencesProvider>
        <RangeSwitcher />
        <KlineChart symbol="NVDA" bars={barsNVDA} />
      </PreferencesProvider>
    );

    const st1 = mockChartHarness.getState()!;
    // Default daily barSpace on 720px desktop: (720 - 48) / 120 = 5.6
    expect(st1.barSpace).toBeCloseTo(5.6, 3);

    // 1. User zooms daily chart via mouse wheel / pinch (e.g. zoomed out to barSpace = 2.8)
    act(() => {
      mockChartHarness.emitZoom(2.8);
      vi.advanceTimersByTime(220);
    });
    expect(JSON.parse(localStorage.getItem('folio.klineZoomScales.v1') || '{}')).toEqual({
      day: 2.8,
    });
    expect(screen.getByTestId('kline-reset-zoom-btn')).toBeInTheDocument();

    // 2. Switch timeframe to week -> week has no saved scale, uses default 104 bars ((720 - 48) / 104 = 6.4615)
    fireEvent.click(screen.getByRole('button', { name: 'switch-week' }));
    expect(mockChartHarness.getState()!.barSpace).toBeCloseTo((720 - 48) / 104, 3);

    // 3. Switch back to day -> restores saved daily barSpace 2.8 (NOT default 5.6!)
    fireEvent.click(screen.getByRole('button', { name: 'switch-day' }));
    expect(mockChartHarness.getState()!.barSpace).toBeCloseTo(2.8, 3);

    // 4. Switch symbol NVDA -> AAPL on day -> restores saved daily barSpace 2.8
    rerender(
      <PreferencesProvider>
        <RangeSwitcher />
        <KlineChart symbol="AAPL" bars={barsAAPL} />
      </PreferencesProvider>
    );
    expect(mockChartHarness.getState()!.barSpace).toBeCloseTo(2.8, 3);

    // 5. Simulate zoom immediately followed by unmount (within 180ms debounce) -> flushes synchronously!
    act(() => {
      mockChartHarness.emitZoom(9.5);
    });
    unmount();
    expect(JSON.parse(localStorage.getItem('folio.klineZoomScales.v1') || '{}')).toEqual({
      day: 9.5,
    });

    // 6. Fresh mount (browser reload) -> restores 9.5 on day immediately!
    const { unmount: unmount2 } = render(
      <PreferencesProvider>
        <KlineChart symbol="MSFT" bars={makeDailyBars(260)} />
      </PreferencesProvider>
    );
    expect(mockChartHarness.getState()!.barSpace).toBeCloseTo(9.5, 3);

    // 7. Clicking 默认缩放 resets day back to default 5.6 and removes day from storage
    fireEvent.click(screen.getByTestId('kline-reset-zoom-btn'));
    expect(mockChartHarness.getState()!.barSpace).toBeCloseTo(5.6, 3);
    expect(localStorage.getItem('folio.klineZoomScales.v1')).toBeNull();
    unmount2();
    vi.useRealTimers();
  });

  it('persists Stage-2 backfill quick-zoom (5Y) and respects remember-zoom toggle off', () => {
    const stage1 = makeDailyBars(360, 1700000000);
    const fullHistory = makeDailyBars(1500, 1700000000 - 1140 * 86400);
    const onRequestFullHistory = vi.fn();

    const { rerender, unmount } = render(
      <PreferencesProvider>
        <RangeSwitcher />
        <KlineChart
          symbol="NVDA"
          bars={stage1}
          hasMoreHistory={true}
          onRequestFullHistory={onRequestFullHistory}
        />
      </PreferencesProvider>
    );

    // Click 5Y quick zoom while in Stage 1 -> requests full history, then Stage 2 resolves
    fireEvent.click(screen.getByRole('button', { name: '5Y' }));
    expect(onRequestFullHistory).toHaveBeenCalledTimes(1);

    rerender(
      <PreferencesProvider>
        <RangeSwitcher />
        <KlineChart
          symbol="NVDA"
          bars={fullHistory}
          hasMoreHistory={false}
          onRequestFullHistory={onRequestFullHistory}
        />
      </PreferencesProvider>
    );

    const savedAfter5Y = JSON.parse(localStorage.getItem('folio.klineZoomScales.v1') || '{}') as Partial<
      Record<KlineRange, number>
    >;
    expect(savedAfter5Y.day).toBeDefined();
    expect(savedAfter5Y.day!).toBeLessThan(1.5);

    // Turning off remember-zoom prevents new zooms from overwriting and restores default on symbol switch
    fireEvent.click(screen.getByTestId('toggle-remember-zoom'));
    expect(screen.getByTestId('toggle-remember-zoom')).toHaveTextContent('remember-off');

    act(() => {
      mockChartHarness.emitZoom(18);
      vi.advanceTimersByTime(250);
    });
    const savedUnchanged = JSON.parse(localStorage.getItem('folio.klineZoomScales.v1') || '{}') as Partial<
      Record<KlineRange, number>
    >;
    expect(savedUnchanged.day).toBe(savedAfter5Y.day);

    rerender(
      <PreferencesProvider>
        <RangeSwitcher />
        <KlineChart symbol="QQQ" bars={fullHistory} hasMoreHistory={false} />
      </PreferencesProvider>
    );
    expect(mockChartHarness.getState()!.barSpace).toBeCloseTo(5.6, 3);

    unmount();
    vi.useRealTimers();
  });
});
