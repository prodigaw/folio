import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KlineBar } from '../types/api';

const mockChartHarness = vi.hoisted(() => {
  type ActionCb = (data?: unknown) => void;

  interface MockChartState {
    actions: Map<string, Set<ActionCb>>;
    dataLoader: {
      getBars?: (p: { type: string; callback: (bars: unknown[], more?: boolean) => void }) => void;
      subscribeBar?: (p: { callback: (bar: unknown) => void }) => void;
    } | null;
    priceAtY: (y: number) => number;
    mainWidth: number;
    mainHeight: number;
    yAxisWidth: number;
  }

  let current: MockChartState | null = null;

  function makeChart() {
    const state: MockChartState = {
      actions: new Map(),
      dataLoader: null,
      // Linear mapping across 368px height: y=0 -> 120, y=184 -> 100, y=368 -> 80
      priceAtY: (y: number) => 120 - (y / 368) * 40,
      mainWidth: 656,
      mainHeight: 368,
      yAxisWidth: 64,
    };
    current = state;

    const triggerInit = () => {
      state.dataLoader?.getBars?.({
        type: 'init',
        callback: () => {},
      });
    };

    return {
      setDataLoader: (loader: MockChartState['dataLoader']) => {
        state.dataLoader = loader;
        loader?.subscribeBar?.({ callback: () => {} });
      },
      subscribeAction: (type: string, cb: ActionCb) => {
        if (!state.actions.has(type)) state.actions.set(type, new Set());
        state.actions.get(type)!.add(cb);
      },
      unsubscribeAction: (type: string, cb?: ActionCb) => {
        if (!cb) state.actions.delete(type);
        else state.actions.get(type)?.delete(cb);
      },
      getSize: (_paneId?: string, position?: string) => {
        if (position === 'yAxis') {
          return { left: state.mainWidth, top: 0, width: state.yAxisWidth, height: state.mainHeight };
        }
        if (position === 'root') {
          return { left: 0, top: 0, width: state.mainWidth + state.yAxisWidth, height: state.mainHeight };
        }
        return { left: 0, top: 0, width: state.mainWidth, height: state.mainHeight };
      },
      convertFromPixel: (coords: Array<{ x?: number; y?: number }>) =>
        coords.map((c) => ({
          value: typeof c.y === 'number' ? state.priceAtY(c.y) : undefined,
        })),
      setBarSpace: () => {},
      getBarSpace: () => ({ bar: 6, halfBar: 3, gapBar: 1, halfGapBar: 0 }),
      setOffsetRightDistance: () => {},
      getOffsetRightDistance: () => 48,
      scrollToRealTime: () => {},
      scrollToDataIndex: () => {},
      getVisibleRange: () => ({ from: 0, to: 30, realFrom: 0, realTo: 30 }),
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
      zoomAtCoordinate: () => {},
    };
  }

  return {
    makeChart,
    getState: () => current,
    emitCrosshair: (payload: unknown) => {
      current?.actions.get('onCrosshairChange')?.forEach((cb) => cb(payload));
    },
  };
});

vi.mock('klinecharts', () => ({
  init: () => mockChartHarness.makeChart(),
  dispose: () => {},
  registerIndicator: () => {},
  registerOverlay: () => {},
}));

import { computeCrosshairPctFromLatest, KlineChart } from '../components/charts/KlineChart';
import { PreferencesProvider } from '../context/PreferencesContext';

function makeBars(latestClose = 100): KlineBar[] {
  return Array.from({ length: 30 }, (_, i) => {
    const c = i === 29 ? latestClose : 95 + i * 0.15;
    return { t: 1700000000 + i * 86400, o: c - 0.5, h: c + 1, l: c - 1, c, v: 5000 };
  });
}

describe('KlineChart crosshair percentage relative to latest price', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('formats crosshair percentage accurately across up, down, flat, extreme, and invalid inputs', () => {
    expect(computeCrosshairPctFromLatest(110, 100)).toEqual({
      pct: 10,
      text: '+10.00%',
      direction: 'up',
    });
    expect(computeCrosshairPctFromLatest(93.75, 100)).toEqual({
      pct: -6.25,
      text: '-6.25%',
      direction: 'down',
    });
    expect(computeCrosshairPctFromLatest(100.002, 100)).toEqual({
      pct: 0,
      text: '0.00%',
      direction: 'flat',
    });
    expect(computeCrosshairPctFromLatest(99.998, 100)).toEqual({
      pct: 0,
      text: '0.00%',
      direction: 'flat',
    });
    expect(computeCrosshairPctFromLatest(250, 100)).toEqual({
      pct: 150,
      text: '+150.0%',
      direction: 'up',
    });
    expect(computeCrosshairPctFromLatest(1300, 100)).toEqual({
      pct: 1200,
      text: '+1200%',
      direction: 'up',
    });
    expect(computeCrosshairPctFromLatest(100, 0)).toBeNull();
    expect(computeCrosshairPctFromLatest(Number.NaN, 100)).toBeNull();
  });

  it('renders crosshair % badge directly underneath the Y-axis price pill, flips above near bottom edge, and hides on pane/axis exit', () => {
    const { container, rerender } = render(
      <PreferencesProvider>
        <KlineChart symbol="NVDA" bars={makeBars(100)} />
      </PreferencesProvider>
    );

    // Initially hidden when crosshair is inactive
    expect(screen.queryByTestId('kline-crosshair-pct-badge')).toBeNull();

    // Crosshair above latest price: y = 92 -> price = 110 -> +10.00%, placed directly below price pill (top = 92 + 10 = 102px)
    act(() => {
      mockChartHarness.emitCrosshair({ x: 300, y: 92, paneId: 'candle_pane' });
    });
    const badgeUp = screen.getByTestId('kline-crosshair-pct-badge');
    expect(badgeUp).toHaveTextContent('+10.00%');
    expect(badgeUp).toHaveAttribute('data-direction', 'up');
    expect(badgeUp).toHaveAttribute('data-placement', 'below');
    expect(badgeUp.style.top).toBe('102px');
    expect(badgeUp.style.left).toBe('656px'); // flush-left with Y-axis price pill

    // Crosshair below latest price: y = 276 -> price = 90 -> -10.00%
    act(() => {
      mockChartHarness.emitCrosshair({ x: 300, y: 276, paneId: 'candle_pane' });
    });
    const badgeDown = screen.getByTestId('kline-crosshair-pct-badge');
    expect(badgeDown).toHaveTextContent('-10.00%');
    expect(badgeDown).toHaveAttribute('data-direction', 'down');
    expect(badgeDown).toHaveAttribute('data-placement', 'below');
    expect(badgeDown.style.top).toBe('286px');

    // Crosshair at exact latest price: y = 184 -> price = 100 -> 0.00%
    act(() => {
      mockChartHarness.emitCrosshair({ x: 300, y: 184, paneId: 'candle_pane' });
    });
    const badgeFlat = screen.getByTestId('kline-crosshair-pct-badge');
    expect(badgeFlat).toHaveTextContent('0.00%');
    expect(badgeFlat).toHaveAttribute('data-direction', 'flat');

    // Near top of candle pane stays below price pill cleanly (y = 2 -> top = 12px)
    act(() => {
      mockChartHarness.emitCrosshair({ x: 300, y: 2, paneId: 'candle_pane' });
    });
    const badgeNearTop = screen.getByTestId('kline-crosshair-pct-badge');
    expect(badgeNearTop).toHaveAttribute('data-placement', 'below');
    expect(badgeNearTop.style.top).toBe('12px');

    // Near bottom of candle pane flips cleanly above price pill so it never bleeds into volume pane (y = 360 -> 360 - 10 - 17 = 333px)
    act(() => {
      mockChartHarness.emitCrosshair({ x: 300, y: 360, paneId: 'candle_pane' });
    });
    const badgeNearBottom = screen.getByTestId('kline-crosshair-pct-badge');
    expect(badgeNearBottom).toHaveAttribute('data-placement', 'above');
    expect(badgeNearBottom.style.top).toBe('333px');

    // Moving crosshair into volume sub-pane hides the candle % badge
    act(() => {
      mockChartHarness.emitCrosshair({ x: 300, y: 30, paneId: 'folio_vol_pane' });
    });
    expect(screen.queryByTestId('kline-crosshair-pct-badge')).toBeNull();

    // Show again, then move mouse onto right Y-axis (relX >= mainWidth) -> hides badge
    act(() => {
      mockChartHarness.emitCrosshair({ x: 300, y: 92, paneId: 'candle_pane' });
    });
    expect(screen.getByTestId('kline-crosshair-pct-badge')).toBeInTheDocument();

    const chartCanvasHost = container.querySelector('.relative.w-full > div') as HTMLDivElement;
    vi.spyOn(chartCanvasHost, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 720,
      bottom: 368,
      width: 720,
      height: 368,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.mouseMove(chartCanvasHost, { clientX: 680, clientY: 92 });
    expect(screen.queryByTestId('kline-crosshair-pct-badge')).toBeNull();

    // Show again, then mouseleave hides badge
    act(() => {
      mockChartHarness.emitCrosshair({ x: 300, y: 92, paneId: 'candle_pane' });
    });
    expect(screen.getByTestId('kline-crosshair-pct-badge')).toBeInTheDocument();
    fireEvent.mouseLeave(chartCanvasHost);
    expect(screen.queryByTestId('kline-crosshair-pct-badge')).toBeNull();

    // Switching symbol clears active crosshair badge cleanly
    act(() => {
      mockChartHarness.emitCrosshair({ x: 300, y: 92, paneId: 'candle_pane' });
    });
    expect(screen.getByTestId('kline-crosshair-pct-badge')).toBeInTheDocument();
    rerender(
      <PreferencesProvider>
        <KlineChart symbol="AAPL" bars={makeBars(200)} />
      </PreferencesProvider>
    );
    expect(screen.queryByTestId('kline-crosshair-pct-badge')).toBeNull();
  });
});
