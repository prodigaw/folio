import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  aggregateExecutionsByBar,
  computeCompareSeries,
  computeKLineATR,
  computeKLineKDJ,
  computeKLineRSI,
  computeKLineVWAP,
  computeSessionBands,
  ensureKLineExtensionsRegistered,
  findNearestBarIndex,
  getEasternSession,
  isNYSEHalfDay,
} from '../components/charts/klineExtensions';
import {
  DEFAULT_KLINE_TIMEZONE,
  fmtBarTimestamp,
  KlineChart,
  resolveChartViewportPlan,
  resolveDefaultVisibleBars,
  resolveTimezoneLabel,
} from '../components/charts/KlineChart';
import { MiniSparklineChart } from '../components/charts/MiniSparklineChart';
import { layoutTreemap } from '../utils/treemap';
import { HoldingsHeatmap } from '../components/charts/HoldingsHeatmap';
import { PreferencesProvider } from '../context/PreferencesContext';
import { WorkspaceLayoutProvider } from '../context/WorkspaceLayoutContext';
import { SettingsPage } from '../pages/SettingsPage';
import { api } from '../api/client';

function makeKLineData(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const close = 100 + i * 0.8 + Math.sin(i * 0.4) * 3;
    return {
      timestamp: (1700000000 + i * 86400) * 1000,
      open: close - 0.5,
      high: close + 1.5,
      low: close - 1.5,
      close,
      volume: 1_000_000,
    };
  });
}

describe('KLineChart custom extensions (ATR, VWAP, RSI, KDJ, Execution Aggregation, Session Bands, Compare)', () => {
  it('computes Wilder ATR(14), RSI(14), KDJ(9,3,3) and US Eastern daily-reset VWAP accurately', () => {
    ensureKLineExtensionsRegistered();
    ensureKLineExtensionsRegistered();

    const data = makeKLineData(60);
    const atr = computeKLineATR(data, 14);
    expect(atr.length).toBe(60);
    expect(atr[0].atr).toBeUndefined();
    expect(atr[13].atr).toBeUndefined();
    expect(atr[14].atr).toBeGreaterThan(0);

    const rsi = computeKLineRSI(data, 14);
    expect(rsi).toHaveLength(60);
    expect(rsi[13].rsi).toBeUndefined();
    expect(rsi[14].rsi).toBeGreaterThanOrEqual(0);
    expect(rsi[14].rsi).toBeLessThanOrEqual(100);

    const kdj = computeKLineKDJ(data, 9, 3, 3);
    expect(kdj).toHaveLength(60);
    expect(kdj[7].k).toBeUndefined();
    expect(kdj[8].k).toBeDefined();
    expect(kdj[8].d).toBeDefined();
    expect(kdj[8].j).toBeDefined();

    const vwapCum = computeKLineVWAP(data, false);
    expect(vwapCum.length).toBe(60);
    expect(vwapCum[59].vwap).toBeGreaterThan(100);

    // US Eastern trading-day reset: 19:30 EST (= 00:30 UTC next day!) MUST stay in the same US trading day as 15:30 EST!
    const sameESTDayAfterHours = [
      { timestamp: Date.UTC(2026, 10, 25, 20, 30), open: 100, high: 100, low: 100, close: 100, volume: 1000 }, // Nov 25 15:30 EST
      { timestamp: Date.UTC(2026, 10, 26, 0, 30), open: 200, high: 200, low: 200, close: 200, volume: 1000 },  // Nov 25 19:30 EST (post-market)
      { timestamp: Date.UTC(2026, 10, 26, 14, 30), open: 300, high: 300, low: 300, close: 300, volume: 1000 }, // Nov 26 09:30 EST (new day!)
    ];
    const vwapDaily = computeKLineVWAP(sameESTDayAfterHours, true);
    expect(vwapDaily[0].vwap).toBeCloseTo(100, 4);
    expect(vwapDaily[1].vwap).toBeCloseTo(150, 4); // Did NOT wrongly reset at UTC midnight
    expect(vwapDaily[2].vwap).toBeCloseTo(300, 4); // Reset cleanly on next Eastern day
  });

  it('aggregates same-bar executions via binary search, detects pre/post session bands, and normalizes compare series', () => {
    const bars = [
      { t: Math.floor(Date.UTC(2026, 10, 25, 13, 0) / 1000), o: 100, h: 102, l: 99, c: 101, v: 5000 },   // 08:00 EST (pre)
      { t: Math.floor(Date.UTC(2026, 10, 25, 14, 30) / 1000), o: 101, h: 105, l: 100, c: 104, v: 20000 }, // 09:30 EST (regular)
      { t: Math.floor(Date.UTC(2026, 10, 25, 21, 30) / 1000), o: 104, h: 106, l: 103, c: 105, v: 3000 },  // 16:30 EST (post)
    ];
    expect(findNearestBarIndex(bars, bars[1].t + 10)).toBe(1);

    const grouped = aggregateExecutionsByBar(bars, [
      { tx_id: '1', ts: bars[1].t, date: '2026-11-25', side: 'BUY', quantity: 10, price: 100, account_label: 'A', broker: 'schwab' },
      { tx_id: '2', ts: bars[1].t + 60, date: '2026-11-25', side: 'BUY', quantity: 10, price: 104, account_label: 'A', broker: 'schwab' },
      { tx_id: '3', ts: bars[2].t, date: '2026-11-25', side: 'SELL', quantity: 5, price: 106, account_label: 'A', broker: 'schwab' },
    ]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].count).toBe(2);
    expect(grouped[0].avgPrice).toBeCloseTo(102, 4);
    expect(grouped[0].text).toBe('B×2 $102');
    expect(grouped[1].text).toBe('S $106');

    const bands = computeSessionBands(bars);
    expect(bands.map((b) => b.session)).toEqual(['pre', 'post']);

    // Verify EST (winter, UTC-5 = CST-13h), EDT (summer, UTC-4 = CST-12h), Overnight, and NYSE Half-Day sessions
    expect(isNYSEHalfDay(2026, 11, 27)).toBe(true);  // Black Friday 2026
    expect(isNYSEHalfDay(2026, 11, 25)).toBe(false); // Regular Wednesday
    expect(isNYSEHalfDay(2026, 7, 3)).toBe(false);   // July 3, 2026 is Friday (July 4 observed holiday)
    expect(isNYSEHalfDay(2026, 12, 24)).toBe(true);  // Christmas Eve Thursday

    // EST winter regular day (2026-11-25):
    // 17:00 CST = 04:00 EST (pre), 22:30 CST = 09:30 EST (regular),
    // 05:00 CST = 16:00 EST (post), 09:00 CST = 20:00 EST (overnight), 16:59 CST = 03:59 EST (overnight)
    expect(getEasternSession(Date.UTC(2026, 10, 25, 9, 0))).toBe('pre');        // 17:00 CST -> 04:00 EST
    expect(getEasternSession(Date.UTC(2026, 10, 25, 14, 30))).toBe('regular');  // 22:30 CST -> 09:30 EST
    expect(getEasternSession(Date.UTC(2026, 10, 25, 21, 0))).toBe('post');      // 05:00 CST -> 16:00 EST
    expect(getEasternSession(Date.UTC(2026, 10, 26, 1, 0))).toBe('overnight');  // 09:00 CST -> 20:00 EST
    expect(getEasternSession(Date.UTC(2026, 10, 26, 8, 59))).toBe('overnight'); // 16:59 CST -> 03:59 EST

    // Black Friday half-day (2026-11-27): regular ends 13:00 EST (02:00 CST), post 13:00-17:00 EST (02:00-06:00 CST)
    expect(getEasternSession(Date.UTC(2026, 10, 27, 17, 59))).toBe('regular');  // 01:59 CST -> 12:59 EST
    expect(getEasternSession(Date.UTC(2026, 10, 27, 18, 0))).toBe('post');      // 02:00 CST -> 13:00 EST
    expect(getEasternSession(Date.UTC(2026, 10, 27, 21, 59))).toBe('post');     // 05:59 CST -> 16:59 EST
    expect(getEasternSession(Date.UTC(2026, 10, 27, 22, 0))).toBe('overnight'); // 06:00 CST -> 17:00 EST

    // EDT summer regular day (2026-07-15): 16:00 CST = 04:00 EDT (pre), 04:00 CST = 16:00 EDT (post), 08:00 CST = 20:00 EDT (overnight)
    expect(getEasternSession(Date.UTC(2026, 6, 15, 8, 0))).toBe('pre');         // 16:00 CST -> 04:00 EDT
    expect(getEasternSession(Date.UTC(2026, 6, 15, 20, 0))).toBe('post');       // 04:00 CST -> 16:00 EDT
    expect(getEasternSession(Date.UTC(2026, 6, 16, 0, 0))).toBe('overnight');   // 08:00 CST -> 20:00 EDT

    // Contiguous overnight bars crossing ET midnight merge into a single 'overnight' band
    const overnightBars = [
      { t: Math.floor(Date.UTC(2026, 10, 26, 2, 0) / 1000), o: 100, h: 101, l: 99, c: 100.5, v: 500 }, // 21:00 EST Nov 25
      { t: Math.floor(Date.UTC(2026, 10, 26, 5, 30) / 1000), o: 100.5, h: 102, l: 100, c: 101, v: 600 }, // 00:30 EST Nov 26
    ];
    const overnightBands = computeSessionBands(overnightBars);
    expect(overnightBands).toHaveLength(1);
    expect(overnightBands[0].session).toBe('overnight');

    const mainList = bars.map((b) => ({ timestamp: b.t * 1000, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
    const cmpBars = [
      { t: bars[0].t, o: 500, h: 500, l: 500, c: 500, v: 1000 },
      { t: bars[1].t, o: 510, h: 510, l: 510, c: 525, v: 1000 }, // +5%
      { t: bars[2].t, o: 525, h: 525, l: 525, c: 550, v: 1000 }, // +10%
    ];
    const cmp = computeCompareSeries(mainList, cmpBars);
    expect(cmp[0].cmp).toBeCloseTo(101, 4);
    expect(cmp[0].cmpPct).toBeCloseTo(0, 4);
    expect(cmp[1].cmpPct).toBeCloseTo(5, 4);
    expect(cmp[2].cmpPct).toBeCloseTo(10, 4);
  });
});

describe('KlineChart dedicated indicator manager & streamlined toolbar', () => {
  it('manages timeframes (including 分时 & 1m/15m/30m/60m), scale toggle, measure ruler, presets, and indicator modal', async () => {
    localStorage.clear();
    const onToggleExtendedHours = vi.fn();
    render(
      <PreferencesProvider>
        <KlineChart
          bars={[]}
          avgCost={125.5}
          hifoNextCost={141.2}
          analystTargetAvg={168.0}
          extendedHours={false}
          onToggleExtendedHours={onToggleExtendedHours}
        />
      </PreferencesProvider>
    );

    // Sub-pane strip and timezone label are moved inside the indicator manager modal (not below the chart canvas)
    expect(screen.queryByTestId('kline-bottom-strip')).not.toBeInTheDocument();
    expect(screen.queryByTestId('kline-timezone-label')).not.toBeInTheDocument();

    // 分时/日/周/月/季/年 timeframe buttons + responsive minute selector strip (5分 lives inside 分钟 strip)
    for (const label of ['分时', '日', '周', '月', '季', '年']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: '5分' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('kline-more-minutes-btn'));
    const minuteStrip = screen.getByTestId('kline-minute-dropdown');
    expect(minuteStrip).toBeInTheDocument();
    for (const label of ['1分', '5分', '15分', '30分', '60分']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: '60分' }));
    expect(screen.queryByTestId('kline-minute-dropdown')).not.toBeInTheDocument();
    // Intraday timeframes expose the direct 盘前/夜盘 toggle chip right in the period toolbar
    const directExtBtn = screen.getByTestId('kline-extended-hours-btn');
    expect(directExtBtn).toHaveTextContent('仅盘中');
    fireEvent.click(directExtBtn);
    expect(onToggleExtendedHours).toHaveBeenCalledTimes(1);

    // Scale button cycles 线性 -> 对数 -> % -> 线性
    const scaleBtn = screen.getByTestId('kline-scale-toggle-btn');
    expect(scaleBtn).toHaveTextContent('线性');
    fireEvent.click(scaleBtn);
    expect(scaleBtn).toHaveTextContent('对数');
    fireEvent.click(scaleBtn);
    expect(scaleBtn).toHaveTextContent('%');
    fireEvent.click(scaleBtn);
    expect(scaleBtn).toHaveTextContent('线性');

    // Drawing toolbar includes 趋势线, 斐波那契, and 测距尺
    expect(screen.queryByTestId('kline-draw-toolbar')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('kline-draw-toggle-btn'));
    expect(screen.getByTestId('kline-draw-toolbar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '趋势线' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '斐波那契' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '测距尺' })).toBeInTheDocument();

    // Open dedicated indicator manager modal — timezone hint & 盘前/盘后/夜盘 live inside modal, K 线周期 stays absent
    fireEvent.click(screen.getByTestId('kline-indicator-manager-btn'));
    expect(await screen.findByText('K 线图表指标与参考线管理')).toBeInTheDocument();
    expect(screen.getByTestId('kline-timezone-label')).toHaveTextContent('北京时间 (UTC+8)');
    expect(screen.queryByText('K 线周期')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '季' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '年' })).not.toBeInTheDocument();
    const extendedHoursSwitch = screen.getByRole('switch', { name: '盘前/盘后/夜盘' });
    expect(extendedHoursSwitch).toBeInTheDocument();
    fireEvent.click(extendedHoursSwitch);
    expect(onToggleExtendedHours).toHaveBeenCalledTimes(2);

    // Default MA5 & MA20 + avgCost + hifoCost + orders + alerts + events are toggleable switches;
    // prevCloseLine & VWAP start off to keep 分时 clean and avoid Y-axis compression
    const ma5Switch = screen.getByRole('switch', { name: 'MA5 短期均线' });
    const ma20Switch = screen.getByRole('switch', { name: 'MA20 月均线' });
    const avgCostSwitch = screen.getByRole('switch', { name: '均价成本线' });
    const hifoCostSwitch = screen.getByRole('switch', { name: 'HIFO 首抵成本线' });
    const prevCloseSwitch = screen.getByRole('switch', { name: '分时昨收参考线' });
    const vwapSwitch = screen.getByRole('switch', { name: 'VWAP 均价' });
    expect(ma5Switch).toHaveAttribute('aria-checked', 'true');
    expect(ma20Switch).toHaveAttribute('aria-checked', 'true');
    expect(avgCostSwitch).toHaveAttribute('aria-checked', 'true');
    expect(hifoCostSwitch).toHaveAttribute('aria-checked', 'true');
    expect(prevCloseSwitch).toHaveAttribute('aria-checked', 'false');
    expect(vwapSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(prevCloseSwitch);
    expect(prevCloseSwitch).toHaveAttribute('aria-checked', 'true');

    // Toggle off MA5, MA20, avgCost, hifoCost individually
    fireEvent.click(ma5Switch);
    fireEvent.click(ma20Switch);
    fireEvent.click(avgCostSwitch);
    fireEvent.click(hifoCostSwitch);
    expect(ma5Switch).toHaveAttribute('aria-checked', 'false');
    expect(ma20Switch).toHaveAttribute('aria-checked', 'false');
    expect(avgCostSwitch).toHaveAttribute('aria-checked', 'false');
    expect(hifoCostSwitch).toHaveAttribute('aria-checked', 'false');

    // Enable EMA12 & switch sub-indicator to KDJ (using compact sub-pane pill)
    const ema12Switch = screen.getByRole('switch', { name: 'EMA12 指数均线' });
    fireEvent.click(ema12Switch);
    expect(ema12Switch).toHaveAttribute('aria-checked', 'true');
    const kdjButtons = screen.getAllByRole('button', { name: 'KDJ' });
    fireEvent.click(kdjButtons[0]);

    // Switch to 样式与参数 tab and verify scale/style/compare/parameter controls exist cleanly separated
    fireEvent.click(screen.getByRole('radio', { name: '样式与参数' }));
    expect(screen.getByText('Y 轴坐标')).toBeInTheDocument();
    expect(screen.getByText('自动保留上次缩放比例')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '自动保留上次缩放比例' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('指标周期参数')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '指标与标注' }));

    // Apply 极简裸K preset turns off every indicator and sets enabled count to 0
    fireEvent.click(screen.getByRole('button', { name: '极简裸K' }));
    expect(screen.getByRole('switch', { name: 'EMA12 指数均线' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('已启用 0 项')).toBeInTheDocument();
  });

  it('renders QuickPeek MiniSparklineChart with 5m/day toggle cleanly', () => {
    const onModeChange = vi.fn();
    const bars = [
      { t: 1700000000, o: 100, h: 102, l: 99, c: 100, v: 1000 },
      { t: 1700086400, o: 100, h: 108, l: 99, c: 106, v: 2000 },
    ];
    render(
      <MiniSparklineChart bars={bars} mode="day" onModeChange={onModeChange} avgCost={102} />
    );
    expect(screen.getByTestId('quick-peek-mini-chart')).toBeInTheDocument();
    expect(screen.getByText('+6.00%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '5分' }));
    expect(onModeChange).toHaveBeenCalledWith('5m');
  });

  it('uses moomoo/TradingView-style comfortable initial visible windows per timeframe', () => {
    expect(resolveDefaultVisibleBars('intraday', false)).toBe(390);
    expect(resolveDefaultVisibleBars('day', false)).toBe(120);
    expect(resolveDefaultVisibleBars('day', true)).toBe(72);
    expect(resolveDefaultVisibleBars('week', false)).toBe(104);
    expect(resolveDefaultVisibleBars('month', false)).toBe(84);
    expect(resolveDefaultVisibleBars('quarter', false)).toBe(48);
    expect(resolveDefaultVisibleBars('year', false)).toBeNull();
    expect(resolveDefaultVisibleBars('5m', false)).toBe(96);
    expect(resolveDefaultVisibleBars('60m', false)).toBe(96);
  });

  it('resolves saved per-timeframe zoom scale when enabled, requests Stage-2 history when needed, and guards short tickers', () => {
    const restored = resolveChartViewportPlan({
      period: 'day',
      barCount: 360,
      plotWidth: 720,
      isMobile: false,
      rememberZoom: true,
      savedBarSpace: 3.2,
      hasMoreHistory: true,
    });
    expect(restored.usedSavedZoom).toBe(true);
    expect(restored.barSpace).toBe(3.2);
    expect(restored.shouldRequestFullHistory).toBe(false);

    // Wide zoomed-out daily scale (e.g. 5Y) should request Stage-2 full history immediately
    const wideDay = resolveChartViewportPlan({
      period: 'day',
      barCount: 360,
      plotWidth: 720,
      isMobile: false,
      rememberZoom: true,
      savedBarSpace: 0.7,
      hasMoreHistory: true,
    });
    expect(wideDay.usedSavedZoom).toBe(true);
    expect(wideDay.barSpace).toBe(0.7);
    expect(wideDay.shouldRequestFullHistory).toBe(true);

    // Tiny barSpace from a 40-year 全景 stock expands cleanly on a 30-bar IPO without mutating saved state
    const shortIpo = resolveChartViewportPlan({
      period: 'day',
      barCount: 30,
      plotWidth: 720,
      isMobile: false,
      rememberZoom: true,
      savedBarSpace: 0.1,
      hasMoreHistory: false,
    });
    expect(shortIpo.usedSavedZoom).toBe(true);
    expect(shortIpo.barSpace).toBeCloseTo((720 - 48) / 30, 3);

    // When rememberZoom is disabled, always falls back to default visible bars
    const disabled = resolveChartViewportPlan({
      period: 'day',
      barCount: 360,
      plotWidth: 720,
      isMobile: false,
      rememberZoom: false,
      savedBarSpace: 3.2,
      hasMoreHistory: true,
    });
    expect(disabled.usedSavedZoom).toBe(false);
    expect(disabled.barSpace).toBeCloseTo((720 - 48) / 120, 3);
  });

  it('exposes automatic chart zoom memory toggle and reset action in SettingsPage preferences tab', async () => {
    localStorage.clear();
    localStorage.setItem('folio.klineZoomScales.v1', JSON.stringify({ day: 3.5 }));
    vi.spyOn(api, 'settings').mockResolvedValue({
      readonly: true,
      values: {} as never,
      defaults: {} as never,
      overrides: {},
      limits: {},
      options: {
        quotes_provider: [],
        cost_basis_method: [],
        manage_mode: [],
        prune_scope: [],
        display_timezone: [],
        moomoo_groups: [],
      },
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter initialEntries={['/settings']}>
              <SettingsPage
                isDemo={true}
                sseConnected={false}
                onSync={async () => {}}
                onExportCsv={() => {}}
                onOpenImportCsv={() => {}}
                onLogout={() => {}}
              />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    const toggle = screen.getByRole('switch', { name: '自动保留上次图表缩放比例' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(localStorage.getItem('folio.klineRememberZoom')).toBe('0');

    const resetBtn = screen.getByRole('button', { name: /重置缩放/ });
    fireEvent.click(resetBtn);
    expect(localStorage.getItem('folio.klineZoomScales.v1')).toBeNull();

    unmount();
    vi.restoreAllMocks();
  });

  it('formats K-line timestamps consistently in Beijing Time (Asia/Shanghai) by default', () => {
    // 2026-11-27 09:30 ET (EST, UTC-5) = 2026-11-27 14:30 UTC = 2026-11-27 22:30 Beijing Time
    const openTsMs = Date.UTC(2026, 10, 27, 14, 30, 0);
    expect(DEFAULT_KLINE_TIMEZONE).toBe('Asia/Shanghai');
    expect(fmtBarTimestamp(openTsMs, '5m')).toBe('2026-11-27 22:30');
    expect(fmtBarTimestamp(openTsMs, 'intraday')).toBe('2026-11-27 22:30');
    expect(fmtBarTimestamp(openTsMs, 'day')).toBe('2026-11-27');
    expect(fmtBarTimestamp(openTsMs, '5m', 'America/New_York')).toBe('2026-11-27 09:30');
    expect(resolveTimezoneLabel('Asia/Shanghai')).toBe('北京时间 (UTC+8)');
  });
});

describe('Squarified Treemap layout', () => {
  it('fills bounding box without NaN or negative dimensions', () => {
    const rects = layoutTreemap(
      [
        { id: 'NVDA', value: 45000, data: null },
        { id: 'VOO', value: 35000, data: null },
        { id: 'AAPL', value: 20000, data: null },
        { id: 'MSFT', value: 12000, data: null },
      ],
      600,
      300
    );
    expect(rects).toHaveLength(4);
    const areaSum = rects.reduce((acc, r) => acc + r.w * r.h, 0);
    expect(areaSum).toBeCloseTo(600 * 300, 0);
    for (const r of rects) {
      expect(r.w).toBeGreaterThan(0);
      expect(r.h).toBeGreaterThan(0);
    }
  });

  it('preserves trailing order when preserveOrder is enabled so tail buckets stay at bottom-right', () => {
    const rects = layoutTreemap(
      [
        { id: 'BIG1', value: 12000, data: null },
        { id: 'BIG2', value: 10000, data: null },
        { id: 'SMALL1', value: 5000, data: null },
        { id: '__OTHER__', value: 25000, data: null },
      ],
      600,
      300,
      { preserveOrder: true }
    );
    expect(rects.map((r) => r.id)).toEqual(['BIG1', 'BIG2', 'SMALL1', '__OTHER__']);
    const first = rects[0];
    const other = rects[rects.length - 1];
    expect(first.x).toBe(0);
    expect(first.y).toBe(0);
    expect(other.x + other.w).toBeCloseTo(600, 1);
    expect(other.y + other.h).toBeCloseTo(300, 1);
  });
});

describe('HoldingsHeatmap rendering & fixed module bounds', () => {
  const makePos = (symbol: string, marketValue: number, weight: number, dayPct: number) => ({
    symbol,
    asset_type: 'EQUITY',
    description: symbol,
    currency: 'USD',
    account: 'IBKR',
    quantity: 10,
    quantity_text: '10',
    avg_cost: 100,
    cost_basis: marketValue,
    last_price: marketValue / 10,
    prev_close: (marketValue / 10) / (1 + dayPct / 100),
    market_value: marketValue,
    unrealized_pl: 0,
    unrealized_pct: 0,
    day_change: marketValue - marketValue / (1 + dayPct / 100),
    day_change_pct: dayPct,
    weight,
    annual_dividend: 0,
    dividend_yield: 0,
    quote_source: 'test',
    quote_as_of: '2026-11-25T15:00:00Z',
    position_as_of: '2026-11-25T15:00:00Z',
    last_verified_at: '2026-11-25T15:00:00Z',
    lots: [],
    fund: {},
  });

  it('keeps the original module height and renders all 42 holdings without any 其他 bucket', () => {
    const positions = Array.from({ length: 42 }, (_, i) => {
      const mv = 5000 - i * 80;
      return makePos(`SYM${i + 1}`, mv, (mv / 141120) * 100, i % 2 === 0 ? -1.5 : 1.8);
    });

    const { container } = render(
      <MemoryRouter>
        <PreferencesProvider>
          <HoldingsHeatmap positions={positions} height={300} />
        </PreferencesProvider>
      </MemoryRouter>
    );

    const canvas = container.querySelector('.relative.w-full') as HTMLElement;
    expect(canvas).not.toBeNull();
    expect(canvas.style.height).toBe('300px');
    expect(screen.queryByText(/^其他/)).not.toBeInTheDocument();
    expect(screen.getByText('SYM1')).toBeInTheDocument();
    expect(screen.getByText('SYM25')).toBeInTheDocument();
    expect(screen.getByText('SYM42')).toBeInTheDocument();
    expect(screen.getByText(/共 42 只持仓/)).toBeInTheDocument();
  });

  it('renders tiny low-value positions as color-only tiles or omits sub-4px slivers without grouping into 其他', () => {
    const main = Array.from({ length: 12 }, (_, i) => makePos(`CORE${i + 1}`, 10000 - i * 500, 7, -1.2));
    // Multiple small tail positions forming a compact bottom-right corner (~18x18 color-only tiles) + 1 ultra-tiny dust (<4px omitted)
    const small = Array.from({ length: 8 }, (_, i) => makePos(`SMALL${i + 1}`, 180, 0.2, 2.5));
    const tiny = makePos('DUST_TINY', 1, 0.001, 1.5);

    render(
      <MemoryRouter>
        <PreferencesProvider>
          <HoldingsHeatmap positions={[...main, ...small, tiny]} height={300} />
        </PreferencesProvider>
      </MemoryRouter>
    );

    expect(screen.queryByText(/^其他/)).not.toBeInTheDocument();
    const colorTile = screen.getByTitle(/SMALL1/);
    expect(colorTile).toBeInTheDocument();
    expect(colorTile.textContent).toBe('');
    expect(screen.queryByTitle(/DUST_TINY/)).not.toBeInTheDocument();
  });
});
