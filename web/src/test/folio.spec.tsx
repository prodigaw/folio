import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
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
import { fmtDate, fmtMoney, fmtPct, fmtPrice, fmtQty, maskMoneyInText } from '../utils/format';
import { escapeXml, safeDecodeURIComponent, safeExternalUrl, safeInternalRoute } from '../utils/url';
import { fuzzyMatchScore } from '../utils/fuzzySearch';
import { AnimatedNumber, EmptyState, Button, SelectPopover } from '../components/ui/Primitives';
import { CompareSymbolsDrawer, CompareTrayBar } from '../components/portfolio/CompareSymbolsDrawer';
import { DividendTimelinePanel } from '../components/portfolio/DividendTimelinePanel';
import { useTableKeyboardNav } from '../hooks/useTableKeyboardNav';
import { DailyPnlAttributionCard } from '../components/workspace/DailyPnlAttributionCard';
import { EquityCurveChart } from '../components/charts/EquityCurveChart';
import { resetTickerLogoCacheForTest, TickerBadge } from '../components/ui/TickerBadge';
import { HoldingsHeatmap } from '../components/charts/HoldingsHeatmap';
import { PreferencesProvider } from '../context/PreferencesContext';
import { buildPresetPages, LAYOUT_PRESETS, useWorkspaceLayout, WorkspaceLayoutProvider, type PageKey } from '../context/WorkspaceLayoutContext';
import { WorkspaceGrid } from '../components/workspace/WorkspaceGrid';
import { CustomWidgetRenderer } from '../components/workspace/CustomWidgets';
import { WorkspaceStudioModals } from '../components/workspace/WorkspaceStudioModals';
import { ResearchPage } from '../pages/ResearchPage';
import { ResearchHeroHeader } from '../components/research/ResearchHeroHeader';
import { CockpitPage } from '../pages/CockpitPage';
import { WorkstationShell } from '../components/layout/WorkstationShell';
import { PortfolioPage } from '../pages/PortfolioPage';
import { LedgerPage } from '../pages/LedgerPage';
import { DividendBarChart } from '../components/charts/DividendBarChart';
import { RadarPage } from '../pages/RadarPage';
import { LabPage } from '../pages/LabPage';
import { LoginPage } from '../pages/LoginPage';
import { SettingsPage } from '../pages/SettingsPage';
import { MfaSecurityCard } from '../components/settings/MfaSecurityCard';
import { OrderTicketDrawer } from '../components/drawers/OrderTicketDrawer';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { applyLiveQuotesToState } from '../hooks/useLiveStream';
import { api } from '../api/client';
import type { EquityMetrics, EquitySnapshot, StateResponse, TradeAccount } from '../types/api';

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

describe('Formatting, fractional shares & privacy masking', () => {
  it('formats integer and fractional quantities cleanly without trailing zeroes', () => {
    expect(fmtQty(40)).toBe('40');
    expect(fmtQty(180.425)).toBe('180.425');
    expect(fmtQty(0.1234)).toBe('0.1234');
    expect(fmtQty(1250)).toBe('1,250');
    expect(fmtDate('2026-11-23T15:30:00Z')).toBe('2026-11-23');
    expect(fmtMoney(12345.67, false)).toBe('$12,345.67');
    expect(fmtMoney(12345.67, true)).toBe('••••');
    expect(fmtPrice(0.4521)).toBe('$0.4521');
    expect(fmtPrice(234.5)).toBe('$234.50');
    expect(fmtPct(2.345)).toBe('+2.35%');
  });

  it('distinguishes Schwab whole-share rules vs IBKR fractional/dollar capabilities', () => {
    const schwab: TradeAccount = {
      account_id: 's1',
      account_hash: 's1',
      broker: 'schwab',
      broker_label: 'Charles Schwab',
      account: 'Schwab · …4402',
      type: 'MARGIN',
      buying_power: 50000,
      cash_available: 10000,
      liquidation_value: 90000,
      positions: { NVDA: 100 },
      capabilities: { fractional_shares: false, dollar_orders: false, extended_hours: true, transactions: true, margin_metrics: true, live_stream: true },
    };
    const ibkr: TradeAccount = {
      account_id: 'i1',
      account_hash: 'i1',
      broker: 'ibkr',
      broker_label: 'Interactive Brokers',
      account: 'IBKR · U***8801',
      type: 'MARGIN',
      buying_power: 30000,
      cash_available: 6000,
      liquidation_value: 60000,
      positions: { NVDA: 60.75 },
      capabilities: { fractional_shares: true, dollar_orders: true, extended_hours: true, transactions: true, margin_metrics: true, live_stream: false },
    };
    expect(schwab.capabilities.fractional_shares).toBe(false);
    expect(schwab.capabilities.dollar_orders).toBe(false);
    expect(ibkr.capabilities.fractional_shares).toBe(true);
    expect(ibkr.capabilities.dollar_orders).toBe(true);
  });
});

describe('UI Primitives regression fixes', () => {
  it('renders EmptyState action buttons', () => {
    render(
      <EmptyState
        title="暂无委托"
        description="测试空态操作渲染"
        action={<Button variant="primary">新建下单</Button>}
      />
    );
    expect(screen.getByText('暂无委托')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建下单' })).toBeInTheDocument();
  });

  it('supports Chinese, Pinyin, subsequence, and typo-tolerant fuzzy stock search', () => {
    expect(fuzzyMatchScore('爱奇艺', 'IQ', '爱奇艺', 'iQIYI, Inc.')).toBeGreaterThan(900);
    expect(fuzzyMatchScore('aiqiyi', 'IQ', '爱奇艺', 'iQIYI, Inc.')).toBeGreaterThan(800);
    expect(fuzzyMatchScore('aqy', 'IQ', '爱奇艺', 'iQIYI, Inc.')).toBeGreaterThan(800);
    expect(fuzzyMatchScore('爱艺', 'IQ', '爱奇艺', 'iQIYI, Inc.')).toBeGreaterThan(600);
    expect(fuzzyMatchScore('nvida', 'NVDA', '英伟达', 'NVIDIA Corporation')).toBeGreaterThan(550);
    expect(fuzzyMatchScore('tesal', 'TSLA', '特斯拉', 'Tesla, Inc.')).toBeGreaterThan(550);
    expect(fuzzyMatchScore('b站', 'BILI', '哔哩哔哩', 'Bilibili Inc.')).toBeGreaterThan(800);
    expect(fuzzyMatchScore('标普500', 'VOO', '标普500 ETF', 'Vanguard S&P 500 ETF')).toBeGreaterThan(800);
  });

  it('renders Total Assets (including Cash) EquityCurveChart with composition breakdown and attribution cards', () => {
    const snapshots: EquitySnapshot[] = [
      {
        granularity: 'daily',
        bucket_key: '2026-10-24',
        day: '2026-10-24',
        ts: 1792800000,
        market_value: 145000,
        cost_basis: 110000,
        unrealized_pl: 35000,
        day_change: 1200,
        cash: 15420.5,
        total: 160420.5,
        priced_count: 9,
        total_count: 9,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
      {
        granularity: 'daily',
        bucket_key: '2026-11-23',
        day: '2026-11-23',
        ts: 1795392000,
        market_value: 158200,
        cost_basis: 110000,
        unrealized_pl: 48200,
        day_change: 2150,
        cash: 15420.5,
        total: 173620.5,
        priced_count: 9,
        total_count: 9,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
    ];
    const metrics: EquityMetrics = {
      range: '1m',
      start_total: 160420.5,
      end_total: 173620.5,
      total_return_amt: 13200,
      total_return_pct: 8.23,
      twr_pct: 8.23,
      max_drawdown_pct: -2.15,
      current_drawdown_pct: 0,
      peak_day: '2026-11-23',
      trough_day: '2026-11-02',
      recovered_day: '2026-11-18',
      annualized_volatility: 14.6,
      win_rate_pct: 63.6,
      winning_days: 14,
      losing_days: 8,
      best_day: { day: '2026-11-10', pct: 2.45, amt: 3980 },
      worst_day: { day: '2026-11-02', pct: -1.62, amt: -2640 },
      underwater: [
        { day: '2026-10-24', pct: 0 },
        { day: '2026-11-23', pct: 0 },
      ],
      monthly: [
        { month: '2026-10', pct: 3.12 },
        { month: '2026-11', pct: 4.95 },
      ],
      benchmark_symbol: 'SPY',
      benchmark_return_pct: 5.1,
      alpha_pct: 3.13,
      benchmark_series: [
        { day: '2026-10-24', portfolio_pct: 0, benchmark_pct: 0 },
        { day: '2026-11-23', portfolio_pct: 8.23, benchmark_pct: 5.1 },
      ],
    };

    render(
      <EquityCurveChart
        rows={snapshots}
        metrics={metrics}
        range="1m"
        onRangeChange={() => {}}
        benchmark=""
        onBenchmarkChange={() => {}}
        privacy={false}
        liveSummary={{
          total: 173620.5,
          mv: 158200,
          cash: 15420.5,
          cost: 110000,
          dayChg: 2150,
          dayPct: 1.38,
          unPl: 48200,
          unPct: 43.82,
          accountScope: 'ALL',
          cashByAccount: { 'Schwab · …4402': 9420.5, 'IBKR · U***8801': 6000 },
        }}
      />
    );

    expect(screen.getByText('含现金总资产 (Total NAV)')).toBeInTheDocument();
    expect(screen.getAllByText('$173,620.50').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$158,200.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$15,420.50').length).toBeGreaterThan(0);
    expect(screen.getByText('区间高 / 低净值')).toBeInTheDocument();
    expect(screen.getByText('最大回撤')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1日' })).toHaveAttribute('title', expect.stringContaining('10 分钟'));
    expect(screen.getByRole('button', { name: '1周' })).toHaveAttribute('title', expect.stringContaining('1 小时'));
    expect(screen.getByRole('button', { name: '1月' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '6月' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '今年' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '3月' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '1年' })).not.toBeInTheDocument();
  });

  it('renders 1D EquityCurveChart as initial-point-anchored percentage curve with amplified intraday contrast', () => {
    const intradayRows: EquitySnapshot[] = [
      {
        granularity: 'intraday',
        bucket_key: '1795600000',
        day: '2026-11-26',
        ts: 1795600000,
        market_value: 85,
        cost_basis: 80,
        unrealized_pl: 5,
        day_change: 0,
        cash: 15,
        total: 100,
        priced_count: 10,
        total_count: 10,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
      {
        granularity: 'intraday',
        bucket_key: '1795600600',
        day: '2026-11-26',
        ts: 1795600600,
        market_value: 86.5,
        cost_basis: 80,
        unrealized_pl: 6.5,
        day_change: 1.5,
        cash: 15,
        total: 101.5,
        priced_count: 10,
        total_count: 10,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
      {
        granularity: 'intraday',
        bucket_key: '1795601200',
        day: '2026-11-26',
        ts: 1795601200,
        market_value: 84.5,
        cost_basis: 80,
        unrealized_pl: 4.5,
        day_change: -0.5,
        cash: 15,
        total: 99.5,
        priced_count: 10,
        total_count: 10,
        coverage_ratio: 1,
        net_cash_flow: 0,
      },
    ];

    const { container } = render(
      <EquityCurveChart
        rows={intradayRows}
        metrics={null}
        range="1d"
        onRangeChange={() => {}}
        benchmark=""
        onBenchmarkChange={() => {}}
        privacy={false}
      />
    );

    expect(screen.getByText('日内涨跌幅 (%)')).toBeInTheDocument();
    expect(screen.getByText('日内涨跌 (%)')).toBeInTheDocument();
    expect(screen.getByText('0.00%')).toBeInTheDocument();
    expect(screen.getByText('最高 +1.50%')).toBeInTheDocument();
    expect(screen.getByText('最低 -0.50%')).toBeInTheDocument();
    expect(screen.queryByText('持仓/现金')).not.toBeInTheDocument();
    expect(screen.queryByText('成本线')).not.toBeInTheDocument();
    expect(screen.getByText('极值')).toBeInTheDocument();
    // Dual-zone clip paths split above/below 0.00%
    expect(container.querySelectorAll('clipPath').length).toBe(2);
  });
});

const StudioTestHarness: React.FC = () => {
  const {
    layout,
    editMode,
    setEditMode,
    addWidget,
    updateWidget,
    removeWidget,
    applyPreset,
    toggleNavItem,
    renameNavItem,
    exportConfigJson,
    importConfigJson,
  } = useWorkspaceLayout();

  return (
    <div>
      <div data-testid="widget-count">{layout.pages.cockpit.length}</div>
      <div data-testid="density">{layout.appearance.density}</div>
      <div data-testid="nav-cockpit-label">{layout.features.navItems.find((n) => n.id === 'cockpit')?.label}</div>
      <div data-testid="nav-enabled-count">{layout.features.navItems.filter((n) => n.enabled).length}</div>

      <button type="button" onClick={() => setEditMode(!editMode)}>
        toggle-edit
      </button>
      <button
        type="button"
        onClick={() => addWidget('cockpit', 'custom_goal', { title: '百万美金目标', span: 6, config: { metric: 'total_assets', target: 1000000 } })}
      >
        add-goal
      </button>
      <button
        type="button"
        onClick={() => {
          const first = layout.pages.cockpit[0];
          if (first) updateWidget('cockpit', first.id, { span: 6, customHeight: 340, title: '已修改标题' });
        }}
      >
        modify-first
      </button>
      <button
        type="button"
        onClick={() => {
          const last = layout.pages.cockpit[layout.pages.cockpit.length - 1];
          if (last) removeWidget('cockpit', last.id);
        }}
      >
        remove-last
      </button>
      <button type="button" onClick={() => applyPreset('compact_trader')}>
        preset-trader
      </button>
      <button type="button" onClick={() => toggleNavItem('radar')}>
        toggle-radar-nav
      </button>
      <button type="button" onClick={() => renameNavItem('cockpit', '主控台')}>
        rename-cockpit
      </button>
      <button
        type="button"
        onClick={() => {
          const raw = exportConfigJson();
          importConfigJson(raw);
        }}
      >
        roundtrip-json
      </button>

      <WorkspaceGrid
        page="cockpit"
        renderWidget={(w) =>
          w.type.startsWith('custom_') ? (
            <CustomWidgetRenderer page="cockpit" widget={w} canTrade={false} />
          ) : (
            <div>{w.title || w.type}</div>
          )
        }
      />
      <WorkspaceStudioModals />
    </div>
  );
};

describe('Modular Workspace Layout & Component Studio', () => {
  it('supports adding, resizing, modifying, deleting widgets, toggling/renaming features, and presets', () => {
    localStorage.clear();
    render(
      <MemoryRouter>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <StudioTestHarness />
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </MemoryRouter>
    );

    const initialCount = Number(screen.getByTestId('widget-count').textContent);
    expect(initialCount).toBeGreaterThanOrEqual(6);

    // Enable layout edit mode and verify Studio Toolbar appears
    fireEvent.click(screen.getByText('toggle-edit'));
    expect(screen.getByTestId('layout-studio-toolbar')).toBeInTheDocument();

    // Add custom goal widget
    fireEvent.click(screen.getByText('add-goal'));
    expect(Number(screen.getByTestId('widget-count').textContent)).toBe(initialCount + 1);
    expect(screen.getAllByText('百万美金目标').length).toBeGreaterThan(0);

    // Modify first widget title, span & height
    fireEvent.click(screen.getByText('modify-first'));
    expect(screen.getAllByText('已修改标题').length).toBeGreaterThan(0);

    // Delete last widget (the newly added goal)
    fireEvent.click(screen.getByText('remove-last'));
    expect(Number(screen.getByTestId('widget-count').textContent)).toBe(initialCount);

    // Apply preset & verify density update
    fireEvent.click(screen.getByText('preset-trader'));
    expect(screen.getByTestId('density').textContent).toBe('compact');

    // Toggle & rename navigation features
    fireEvent.click(screen.getByText('toggle-radar-nav'));
    expect(Number(screen.getByTestId('nav-enabled-count').textContent)).toBe(4);
    fireEvent.click(screen.getByText('rename-cockpit'));
    expect(screen.getByTestId('nav-cockpit-label').textContent).toBe('主控台');

    // JSON round-trip export/import preserves state
    fireEvent.click(screen.getByText('roundtrip-json'));
    expect(screen.getByTestId('nav-cockpit-label').textContent).toBe('主控台');
  });

  it('heals stale narrow custom spans for wide tables and keeps Portfolio holdings matrix full 12-column width', () => {
    localStorage.clear();
    localStorage.setItem(
      'folio.workspace.layout.v1',
      JSON.stringify({
        version: 2,
        activePreset: 'custom',
        pages: {
          cockpit: [{ id: 'ck-curve', type: 'equity_curve', span: 3, size: 'md' }],
          portfolio: [
            { id: 'pf-holdings', type: 'portfolio_holdings', span: 3, size: 'auto' },
            { id: 'pf-alloc', type: 'portfolio_allocation', span: 4, size: 'auto' },
          ],
          research: [{ id: 'res-chart', type: 'research_chart', span: 3, size: 'lg' }],
          ledger: [{ id: 'led-tx', type: 'ledger_transactions', span: 3, size: 'auto' }],
          radar: [{ id: 'rad-watch', type: 'radar_watchlist', span: 3, size: 'auto' }],
        },
      })
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let capturedLayout: ReturnType<typeof useWorkspaceLayout>['layout'] | null = null;
    const Probe: React.FC = () => {
      capturedLayout = useWorkspaceLayout().layout;
      return null;
    };

    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/portfolio']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <Probe />
              <PortfolioPage canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Corrupted narrow spans are healed to readable minimums on hydration
    expect(capturedLayout!.pages.portfolio[0].span).toBe(12);
    expect(capturedLayout!.pages.cockpit[0].span).toBe(8);
    expect(capturedLayout!.pages.research[0].span).toBe(6);
    expect(capturedLayout!.pages.ledger[0].span).toBe(12);
    expect(capturedLayout!.pages.radar[0].span).toBe(12);

    const holdingsFrame = container.querySelector('[data-widget-type="portfolio_holdings"]');
    expect(holdingsFrame?.className).toContain('col-span-12');
    expect(holdingsFrame?.className).not.toContain('lg:col-span-3');
  });

  it('supports Portfolio quick filter chips, 52W range bars, and PortfolioPulseCard widget', () => {
    localStorage.clear();
    const state = {
      is_demo: false,
      portfolio: {
        count: 2,
        priced_count: 2,
        coverage_ratio: 1,
        market_value: 15000,
        cost_basis: 14000,
        priced_cost_basis: 14000,
        unrealized_pl: 1000,
        unrealized_pct: 7.14,
        day_change: 150,
        day_change_pct: 1.01,
        cash: 3000,
        cash_detail: { total: 3000, by_account: {}, source: 'mock', as_of: '', stale: false },
        total_assets: 18000,
        annual_dividend: 360,
        portfolio_yield: 2.4,
        monthly_dividend: 30,
        top5_concentration: 100,
        accounts: ['IBKR'],
        positions: [
          {
            symbol: 'NVDA',
            asset_type: 'EQUITY',
            description: 'NVIDIA Corp',
            cn_name: '英伟达',
            currency: 'USD',
            account: 'IBKR',
            brokers: ['ibkr'],
            quantity: 10,
            quantity_text: '10',
            avg_cost: 120,
            cost_basis: 1200,
            last_price: 150,
            prev_close: 145,
            market_value: 10000,
            unrealized_pl: 300,
            unrealized_pct: 25,
            day_change: 50,
            day_change_pct: 3.45,
            weight: 66.7,
            annual_dividend: 10,
            dividend_yield: 0.1,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'ib1', broker: 'ibkr', account: 'IBKR', quantity: 10, quantity_text: '10', avg_cost: 120, cost_basis: 1200, market_value: 10000, share_pct: 100 }],
            fund: { w52l: 100, w52h: 200 },
          },
          {
            symbol: 'SCHD',
            asset_type: 'ETF',
            description: 'Schwab US Dividend Equity ETF',
            currency: 'USD',
            account: 'IBKR',
            brokers: ['ibkr'],
            quantity: 50,
            quantity_text: '50',
            avg_cost: 90,
            cost_basis: 4500,
            last_price: 80,
            prev_close: 82,
            market_value: 5000,
            unrealized_pl: -500,
            unrealized_pct: -11.1,
            day_change: -100,
            day_change_pct: -2.44,
            weight: 33.3,
            annual_dividend: 350,
            dividend_yield: 3.8,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'ib1', broker: 'ibkr', account: 'IBKR', quantity: 50, quantity_text: '50', avg_cost: 90, cost_basis: 4500, market_value: 5000, share_pct: 100 }],
            fund: { w52l: 70, w52h: 90 },
          },
        ],
      },
      status: { market_label: '盘中', market_session: 'regular' } as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/portfolio']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <PortfolioPage state={state} canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const chips = screen.getByTestId('portfolio-filter-chips');
    expect(chips).toBeInTheDocument();
    expect(screen.getAllByTitle(/52W 区间: \$100\.00/).length).toBeGreaterThan(0);

    // Filter to ETF only -> SCHD remains, NVDA hidden
    fireEvent.click(screen.getByRole('button', { name: /仅 ETF/ }));
    expect(screen.getAllByText('SCHD').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('NVIDIA Corp').length).toBe(0);

    // Filter to high dividend -> SCHD remains
    fireEvent.click(screen.getByRole('button', { name: /高股息/ }));
    expect(screen.getAllByText('SCHD').length).toBeGreaterThan(0);

    // Reset filter -> both visible again
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.getAllByText('英伟达').length).toBeGreaterThan(0);
    unmount();

    // Verify Cockpit renders the new PortfolioPulseCard widget
    vi.spyOn(api, 'equityCurve').mockResolvedValue({ range: '1m', rows: [], metrics: null });
    vi.spyOn(api, 'ledgerTaxLots').mockResolvedValue({
      method: 'hifo',
      open_lots: [],
      realized_trades: [],
      summary: {
        method: 'hifo',
        total_realized_pl: 0,
        short_term_pl: 0,
        long_term_pl: 0,
        total_trades: 0,
        win_count: 0,
        loss_count: 0,
        win_rate_pct: null,
        profit_factor: null,
        avg_win: 0,
        avg_loss: 0,
        total_fees: 0,
        net_deposits: 0,
        dividends_cash: 0,
        margin_interest: 0,
        monthly: [],
        by_symbol: [],
      },
    });
    vi.spyOn(api, 'calendar').mockResolvedValue({ window_days: 14, updated_at: '', count: 0, days: [], macro: [], errors: [] });
    vi.spyOn(api, 'movers').mockResolvedValue({
      session: 'regular',
      label: '盘中',
      board: [],
      top: [],
      by_session: { pre: [], regular: [], post: [], overnight: [] },
      checked: 0,
      updated_at: '',
      errors: [],
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/cockpit']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <CockpitPage state={state} canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByText('组合健康与现金流脉搏')).toBeInTheDocument();
    expect(screen.getByText('前五大仓位集中度')).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('keeps all layout presets aligned to complete 12-column rows without orphan slots', () => {
    const pageKeys: PageKey[] = ['cockpit', 'portfolio', 'research', 'ledger', 'radar'];
    for (const preset of LAYOUT_PRESETS) {
      const pages = buildPresetPages(preset.id);
      for (const pk of pageKeys) {
        let rowSum = 0;
        for (const w of pages[pk]) {
          rowSum += w.span;
          expect(rowSum).toBeLessThanOrEqual(12);
          if (rowSum === 12) rowSum = 0;
        }
        expect(rowSum).toBe(0);
      }
    }
  });
});

describe('ResearchPage tabbed stock view', () => {
  it('defaults to focused market view and switches cleanly across fundamentals, capital, news, company, and position tabs', async () => {
    localStorage.clear();
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'NVDA',
      code: 'US.NVDA',
      quote: { last: 142.5, prev_close: 139.0, pre: null, post: null, night: null, session: 'regular', source: 'mock', as_of: '', error: '' },
      fund: { mv: 3.4e12, pe: 48.2, vol: 45_000_000, divy: 0.03, plates: ['AI 算力', '半导体'] },
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'NVIDIA Corporation', sector: 'Technology', industry: 'Semiconductors', description: 'AI computing leader.' },
      flow: null,
      errors: [],
      fetched_at: '',
    });
    vi.spyOn(api, 'klines').mockResolvedValue({ symbol: 'NVDA', ktype: 2, source: 'mock', bars: [] });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({ symbol: 'NVDA', bids: [], asks: [], source: 'mock', updated_at: '' });
    vi.spyOn(api, 'researchExecutions').mockResolvedValue({ symbol: 'NVDA', method: 'hifo', markers: [], open_lots: [], hifo_next_cost: null });
    vi.spyOn(api, 'researchFinancials').mockResolvedValue({
      symbol: 'NVDA',
      currency: 'USD',
      estimates: { historical: [], future: [] },
      revenue_breakdown: [],
      statements: [],
      source: 'mock',
    });
    vi.spyOn(api, 'researchSmartMoney').mockResolvedValue({
      symbol: 'NVDA',
      history_flow: [],
      insiders: [],
      institutions: [],
      source: 'mock',
    });
    vi.spyOn(api, 'researchSignals').mockResolvedValue({
      symbol: 'NVDA',
      shape: null,
      backtest: null,
      chains: [],
      source: 'mock',
    });
    vi.spyOn(api, 'researchNews').mockResolvedValue({
      symbol: 'NVDA',
      items: [{ id: 'n1', symbol: 'NVDA', title: 'NVDA Data Center Demand Accelerates', source: 'Reuters', time: '2026-11-24', url: 'https://example.com' }],
      source: 'mock',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/research/NVDA']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <Routes>
                <Route path="/research/:symbol" element={<ResearchPage canTrade={true} onOpenTrade={() => {}} />} />
              </Routes>
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Default tab is 行情: shows chart + orderbook, does NOT dump company/news/financials
    expect(screen.getByRole('tab', { name: '行情' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('交互 K 线与盘中动量')).toBeInTheDocument();
    const klineHeaderRow = screen.getByTestId('kline-header-row');
    const mobileDrawBtn = screen.getByTestId('kline-mobile-draw-toggle-btn');
    const mobileIndicatorBtn = screen.getByTestId('kline-mobile-indicator-manager-btn');
    expect(klineHeaderRow.contains(mobileDrawBtn)).toBe(true);
    expect(klineHeaderRow.contains(mobileIndicatorBtn)).toBe(true);
    expect(mobileDrawBtn.textContent).toBe('');
    expect(mobileIndicatorBtn.textContent).toBe('指标');
    expect(mobileDrawBtn.nextElementSibling).toBe(mobileIndicatorBtn);
    fireEvent.click(mobileDrawBtn);
    expect(screen.getByTestId('kline-draw-toolbar')).toBeInTheDocument();
    fireEvent.click(mobileDrawBtn);
    expect(screen.queryByTestId('kline-draw-toolbar')).not.toBeInTheDocument();
    fireEvent.click(mobileIndicatorBtn);
    expect(screen.getByText('K 线图表指标与参考线管理')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '完成并应用' }));
    expect(screen.getByText('实时十档盘口 / NBBO 深度阶梯')).toBeInTheDocument();
    // Proposal B Research Right Dock Panel switches seamlessly across 盘口 / 持仓 / 估值
    fireEvent.click(screen.getByRole('radio', { name: '估值' }));
    expect(screen.getByText('NVDA 估值与动量快照')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '持仓' }));
    expect(screen.getByText('NVDA 持仓与 HIFO')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '盘口' }));
    expect(screen.getByText('实时十档盘口 / NBBO 深度阶梯')).toBeInTheDocument();
    expect(screen.queryByText('公司与证券基本档案')).not.toBeInTheDocument();
    expect(screen.queryByText('NVDA 实时舆情与资讯快讯')).not.toBeInTheDocument();

    // Switch to 资讯
    fireEvent.click(screen.getByRole('tab', { name: '资讯' }));
    expect(await screen.findByText('NVDA Data Center Demand Accelerates')).toBeInTheDocument();
    expect(screen.queryByText('实时十档盘口 / NBBO 深度阶梯')).not.toBeInTheDocument();

    // Switch to 公司
    fireEvent.click(screen.getByRole('tab', { name: '公司' }));
    expect(await screen.findByText('公司与证券基本档案')).toBeInTheDocument();
    expect(await screen.findByText('分红派息与拆股记录 (公司行动)')).toBeInTheDocument();

    // Switch to 财报估值
    fireEvent.click(screen.getByRole('tab', { name: '财报估值' }));
    expect(await screen.findByText('华尔街分析师评级与目标价空间')).toBeInTheDocument();

    // Switch to 资金技术
    fireEvent.click(screen.getByRole('tab', { name: '资金技术' }));
    expect(await screen.findByText('近 30 日主力大单与总资金净流入趋势')).toBeInTheDocument();

    // Switch to 持仓
    fireEvent.click(screen.getByRole('tab', { name: '持仓' }));
    expect(await screen.findByText('我的持仓与 HIFO 税批成本')).toBeInTheDocument();
    expect(await screen.findByText('NVDA 未平仓 HIFO 税批明细')).toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('adapts tab labels cleanly for ETF symbols', () => {
    localStorage.clear();
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'VOO',
      code: 'US.VOO',
      quote: { last: 540, prev_close: 538, pre: null, post: null, night: null, session: 'regular', source: 'mock', as_of: '', error: '' },
      fund: { style: '大盘核心' },
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'Vanguard S&P 500 ETF' },
      flow: null,
      errors: [],
      fetched_at: '',
    });
    vi.spyOn(api, 'klines').mockResolvedValue({ symbol: 'VOO', ktype: 2, source: 'mock', bars: [] });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({ symbol: 'VOO', bids: [], asks: [], source: 'mock', updated_at: '' });
    vi.spyOn(api, 'researchExecutions').mockResolvedValue({ symbol: 'VOO', method: 'hifo', markers: [], open_lots: [], hifo_next_cost: null });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/research/VOO']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <Routes>
                <Route path="/research/:symbol" element={<ResearchPage canTrade={false} onOpenTrade={() => {}} />} />
              </Routes>
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByRole('tab', { name: 'ETF穿透' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '基金档案' })).toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('renders Nova Bento panoramic Cockpit on desktop with mobile tab switching and focused RadarPage tabs', () => {
    localStorage.clear();
    vi.spyOn(api, 'equityCurve').mockResolvedValue({ range: '1m', rows: [], metrics: null });
    vi.spyOn(api, 'ledgerTaxLots').mockResolvedValue({
      method: 'hifo',
      open_lots: [],
      realized_trades: [],
      summary: {
        method: 'hifo',
        total_realized_pl: 0,
        short_term_pl: 0,
        long_term_pl: 0,
        total_trades: 0,
        win_count: 0,
        loss_count: 0,
        win_rate_pct: null,
        profit_factor: null,
        avg_win: 0,
        avg_loss: 0,
        total_fees: 0,
        net_deposits: 0,
        dividends_cash: 0,
        margin_interest: 0,
        monthly: [],
        by_symbol: [],
      },
    });
    vi.spyOn(api, 'calendar').mockResolvedValue({ window_days: 14, updated_at: '', count: 0, days: [], macro: [], errors: [] });
    const mockMovers = {
      session: 'regular' as const,
      label: '盘中',
      board: [],
      top: [],
      by_session: { pre: [], regular: [], post: [], overnight: [] },
      checked: 0,
      updated_at: '',
      errors: [],
    };
    vi.spyOn(api, 'movers').mockResolvedValue(mockMovers);
    vi.spyOn(api, 'radarFeed').mockResolvedValue({
      news: [],
      smart_money: [],
      macro_focus: [],
      movers: mockMovers,
      symbols: [],
      updated_at: '',
    });
    vi.spyOn(api, 'usWatchlist').mockResolvedValue({ count: 0, items: [], updated_at: '' });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container, unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/cockpit']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <CockpitPage canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Desktop Bento panoramic grid mounts the clean Total NAV EquityCurveCard (without extra unified KPI strip/subcharts) AND heatmap together,
    // while mobile tab state controls responsive visibility (`hidden md:flex`) on small viewports.
    expect(screen.getByRole('tab', { name: '净值总览' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('cockpit-unified-hero')).not.toBeInTheDocument();
    expect(screen.getByText('含现金总资产曲线与净值归因')).toBeInTheDocument();
    expect(screen.queryByText('回撤深度')).not.toBeInTheDocument();
    expect(screen.queryByText('区间高 / 低净值')).not.toBeInTheDocument();
    expect(screen.getByText('持仓市值热力图')).toBeInTheDocument();
    const heatmapFrame = container.querySelector('[data-widget-type="heatmap"]');
    const curveFrame = container.querySelector('[data-widget-type="equity_curve"]');
    expect(heatmapFrame?.className).toContain('hidden md:flex');
    expect(curveFrame?.className).not.toContain('hidden md:flex');

    fireEvent.click(screen.getByRole('tab', { name: '持仓热度' }));
    expect(heatmapFrame?.className).not.toContain('hidden md:flex');
    expect(curveFrame?.className).toContain('hidden md:flex');
    unmount();

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/radar']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <RadarPage canTrade={false} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByRole('tab', { name: '异动广度' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText('美股与 ETF 专精自选池 (US-Only)')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '自选监控' }));
    expect(screen.getByText('美股与 ETF 专精自选池 (US-Only)')).toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('recomputes full portfolio NAV, day change, and weights on SSE quote_batch updates', () => {
    const baseState = {
      is_demo: false,
      portfolio: {
        count: 2,
        priced_count: 2,
        coverage_ratio: 1,
        market_value: 2000,
        cost_basis: 1500,
        priced_cost_basis: 1500,
        unrealized_pl: 500,
        unrealized_pct: 33.33,
        day_change: 0,
        day_change_pct: 0,
        cash: 500,
        cash_detail: { total: 500, by_account: {}, source: 'mock', as_of: '', stale: false },
        total_assets: 2500,
        annual_dividend: 0,
        portfolio_yield: 0,
        monthly_dividend: 0,
        top5_concentration: 100,
        accounts: ['a1'],
        positions: [
          {
            symbol: 'NVDA',
            asset_type: 'EQUITY',
            description: 'NVIDIA',
            currency: 'USD',
            account: 'a1',
            quantity: 10,
            quantity_text: '10',
            avg_cost: 100,
            cost_basis: 1000,
            last_price: 100,
            prev_close: 100,
            market_value: 1000,
            unrealized_pl: 0,
            unrealized_pct: 0,
            day_change: 0,
            day_change_pct: 0,
            weight: 50,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'moomoo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [],
            fund: {},
          },
          {
            symbol: 'AAPL',
            asset_type: 'EQUITY',
            description: 'Apple',
            currency: 'USD',
            account: 'a1',
            quantity: 5,
            quantity_text: '5',
            avg_cost: 100,
            cost_basis: 500,
            last_price: 200,
            prev_close: 200,
            market_value: 1000,
            unrealized_pl: 500,
            unrealized_pct: 100,
            day_change: 0,
            day_change_pct: 0,
            weight: 50,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'moomoo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [],
            fund: {},
          },
        ],
      },
      status: {} as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
    } as StateResponse;

    const updated = applyLiveQuotesToState(baseState, [{ symbol: 'NVDA', last_price: 120, source: 'schwab-wss' }]);
    expect(updated?.portfolio.market_value).toBe(2200);
    expect(updated?.portfolio.total_assets).toBe(2700);
    expect(updated?.portfolio.day_change).toBe(200);
    expect(updated?.portfolio.unrealized_pl).toBe(700);
    expect(updated?.portfolio.positions[0].weight).toBeCloseTo(54.55, 1);
  });

  it('catches widget crashes cleanly inside compact ErrorBoundary and renders Strategy Lab tabs', () => {
    const Boom: React.FC = () => {
      throw new Error('simulated chart crash');
    };
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary compact title="净值曲线">
        <Boom />
      </ErrorBoundary>
    );
    expect(screen.getByText('净值曲线 渲染异常')).toBeInTheDocument();
    errSpy.mockRestore();

    vi.spyOn(api, 'labTaxHarvest').mockResolvedValue({
      short_term_rate_pct: 35,
      long_term_rate_pct: 15,
      total_harvest_loss: 0,
      total_est_savings: 0,
      clean_est_savings: 0,
      wash_sale_flagged: 0,
      candidate_count: 0,
      candidates: [],
      note: 'test',
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/lab']}>
          <PreferencesProvider>
            <LabPage isDemo={true} canTrade={false} onOpenTrade={() => {}} />
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByText('策略、风控与诊断实验室')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '税损收割' })).toHaveAttribute('aria-selected', 'true');
    vi.restoreAllMocks();
  });

  it('blocks XSS URL schemes, open redirects, SVG XML injection, and malicious shortcut imports', () => {
    // 1. URL & Route sanitization
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeExternalUrl('vbscript:msgbox(1)')).toBeNull();
    expect(safeExternalUrl('https://user:pass@evil.example/path')).toBeNull();
    expect(safeExternalUrl('https://finance.yahoo.com/quote/NVDA')).toBe('https://finance.yahoo.com/quote/NVDA');
    expect(safeExternalUrl('www.nvidia.com', true)).toBe('https://www.nvidia.com/');
    expect(safeExternalUrl('javascript:alert(1)', true)).toBeNull();

    expect(safeInternalRoute('//evil.com/phish')).toBe('/cockpit');
    expect(safeInternalRoute('/\\evil.com')).toBe('/cockpit');
    expect(safeInternalRoute('/research/NVDA')).toBe('/research/NVDA');

    // 2. Malformed percent-encoding does not crash
    expect(safeDecodeURIComponent('%E0%A4%A', 'NVDA')).toBe('NVDA');

    // 3. SVG XML escaping prevents markup injection
    expect(escapeXml('<script>alert("x")</script>&\'')).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;');

    // 4. Malicious JSON layout import strips unsafe javascript: shortcuts & rejects >128KB payloads
    localStorage.clear();
    let importFn: ((json: string) => { ok: boolean; error?: string }) | null = null;
    let latestLayout: ReturnType<typeof useWorkspaceLayout>['layout'] | null = null;

    const SecHarness: React.FC = () => {
      const ctx = useWorkspaceLayout();
      importFn = ctx.importConfigJson;
      latestLayout = ctx.layout;
      return null;
    };

    const { rerender } = render(
      <MemoryRouter>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <SecHarness />
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </MemoryRouter>
    );

    expect(importFn!('x'.repeat(140 * 1024)).ok).toBe(false);

    const maliciousPayload = JSON.stringify({
      version: 4,
      activePreset: 'custom',
      pages: {
        cockpit: [
          {
            id: 'w1',
            type: 'custom_shortcuts',
            span: 6,
            size: 'auto',
            config: {
              links: [
                { id: 'bad1', label: 'XSS', kind: 'external', target: 'javascript:alert(1)' },
                { id: 'bad2', label: 'Redirect', kind: 'route', target: '//evil.example' },
                { id: 'good1', label: 'Safe', kind: 'external', target: 'https://www.sec.gov/' },
                { id: 'good2', label: 'NVDA', kind: 'route', target: '/research/NVDA' },
              ],
            },
          },
        ],
      },
    });
    let importRes: { ok: boolean; error?: string } = { ok: false };
    act(() => {
      importRes = importFn!(maliciousPayload);
    });
    expect(importRes.ok).toBe(true);
    rerender(
      <MemoryRouter>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <SecHarness />
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </MemoryRouter>
    );
    const links = (latestLayout!.pages.cockpit[0]?.config?.links ?? []) as Array<{ id: string; target: string }>;
    expect(links.map((l) => l.id)).toEqual(['good1', 'good2']);
  });

  it('renders Scheme A mobile cockpit stream, Scheme C portfolio matrix + QuickPeek sheet, and Scheme A research trade bar', async () => {
    localStorage.clear();
    vi.spyOn(api, 'equityCurve').mockResolvedValue({ range: '1m', rows: [], metrics: null });
    vi.spyOn(api, 'ledgerTaxLots').mockResolvedValue({
      method: 'hifo',
      open_lots: [],
      realized_trades: [],
      summary: {
        method: 'hifo',
        total_realized_pl: 8120,
        short_term_pl: 5120,
        long_term_pl: 3000,
        total_trades: 12,
        win_count: 9,
        loss_count: 3,
        win_rate_pct: 75,
        profit_factor: 2.4,
        avg_win: 1100,
        avg_loss: -350,
        total_fees: 18,
        net_deposits: 0,
        dividends_cash: 450,
        margin_interest: 0,
        monthly: [],
        by_symbol: [],
      },
    });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({ symbol: 'NVDA', bids: [], asks: [], source: 'mock', updated_at: '' });
    vi.spyOn(api, 'researchExecutions').mockResolvedValue({ symbol: 'NVDA', method: 'hifo', markers: [], open_lots: [], hifo_next_cost: 121.5 });
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'NVDA',
      code: 'US.NVDA',
      quote: { last: 138.4, prev_close: 133.8, pre: null, post: null, night: null, session: 'regular', source: 'mock', as_of: '', error: '' },
      fund: { mv: 3.39e12, pe: 54.2 },
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'NVIDIA Corp' },
      flow: null,
      errors: [],
      fetched_at: '',
    });
    vi.spyOn(api, 'klines').mockResolvedValue({ symbol: 'NVDA', ktype: 2, source: 'mock', bars: [] });

    const sampleState = {
      is_demo: false,
      portfolio: {
        count: 1,
        priced_count: 1,
        coverage_ratio: 1,
        market_value: 44288,
        cost_basis: 29568,
        priced_cost_basis: 29568,
        unrealized_pl: 14720,
        unrealized_pct: 49.78,
        day_change: 1472,
        day_change_pct: 3.44,
        cash: 15000,
        cash_detail: { total: 15000, by_account: {}, source: 'mock', as_of: '', stale: false },
        total_assets: 59288,
        annual_dividend: 120,
        portfolio_yield: 0.27,
        monthly_dividend: 10,
        top5_concentration: 100,
        accounts: ['IBKR · U***8801', 'Schwab · …4402'],
        positions: [
          {
            symbol: 'NVDA',
            cn_name: '英伟达',
            asset_type: 'EQUITY',
            description: 'NVIDIA Corp',
            currency: 'USD',
            account: 'IBKR · U***8801',
            brokers: ['ibkr', 'schwab'],
            quantity: 320,
            quantity_text: '320',
            avg_cost: 92.4,
            hifo_next_cost: 121.5,
            cost_basis: 29568,
            last_price: 138.4,
            prev_close: 133.8,
            market_value: 44288,
            unrealized_pl: 14720,
            unrealized_pct: 49.78,
            day_change: 1472,
            day_change_pct: 3.44,
            weight: 100,
            annual_dividend: 120,
            dividend_yield: 0.27,
            momentum: { '5d': 5.2, '20d': 11.8, ytd: 42.1 },
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [
              { account: 'IBKR · U***8801', account_id: 'ib1', broker: 'ibkr', quantity: 200, quantity_text: '200', avg_cost: 90, cost_basis: 18000, market_value: 27680, share_pct: 62.5 },
              { account: 'Schwab · …4402', account_id: 'sc1', broker: 'schwab', quantity: 120, quantity_text: '120', avg_cost: 96.4, cost_basis: 11568, market_value: 16608, share_pct: 37.5 },
            ],
            fund: { pe: 54.2 },
          },
        ],
      },
      status: { market_label: '盘中', market_session: 'regular' } as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    // 1. Scheme A Mobile Cockpit Stream
    const c1 = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/cockpit']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <CockpitPage state={sampleState} canTrade={true} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const stream = screen.getByTestId('mobile-cockpit-stream');
    expect(stream).toBeInTheDocument();
    expect(stream.querySelector('img[src="/api/v1/logo/NVDA?v=3"]')).not.toBeNull();
    const cycleBtn = screen.getByText('涨跌幅 ⇅');
    fireEvent.click(cycleBtn);
    expect(screen.getByText('今日盈亏 ⇅')).toBeInTheDocument();
    c1.unmount();

    // 2. Scheme C Mobile Portfolio Matrix + QuickPeek Half-Sheet
    const c2 = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/portfolio']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <PortfolioPage state={sampleState} canTrade={true} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const matrix = screen.getByTestId('mobile-portfolio-matrix');
    const scroller = screen.getByTestId('mobile-portfolio-scroller');
    const pageTabList = screen.getByRole('tablist', { name: '持仓组合视图切换' });
    // Regression guard: sticky page tabs must layer above mobile sticky symbol column
    // and account for safe-area-inset-top on mobile/Android WebView.
    expect(pageTabList.className).toContain('z-20');
    expect(pageTabList.className).toContain('env(safe-area-inset-top)');
    const holdingsTabBtn = pageTabList.querySelector('[data-page-tab="holdings"]');
    expect(holdingsTabBtn?.className).toContain('h-[42px]');
    expect(holdingsTabBtn?.className).toContain('text-[14px]');
    expect(scroller.className).toContain('isolate');
    expect(scroller.style.backgroundColor).toBe('var(--bg)');
    for (const stickyCell of Array.from(scroller.querySelectorAll('.sticky.left-0'))) {
      expect(stickyCell.className).toContain('z-[1]');
      expect(stickyCell.className).not.toContain('z-10');
    }
    expect(matrix).toBeInTheDocument();
    expect(matrix.querySelector('img[src="/api/v1/logo/NVDA?v=3"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'HIFO成本' }));
    expect(screen.getByText('HIFO批')).toBeInTheDocument();
    const nvdaRow = matrix.querySelector('.row-hover');
    expect(nvdaRow).not.toBeNull();
    fireEvent.click(nvdaRow!);
    expect(await screen.findByTestId('quick-peek-drawer')).toBeInTheDocument();
    expect(screen.getByText('多券商分户 (2户)')).toBeInTheDocument();
    c2.unmount();

    // 3. Scheme A Mobile Research Header + Bottom Trade Bar
    const c3 = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/research/NVDA']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <Routes>
                <Route
                  path="/research/:symbol"
                  element={<ResearchPage state={sampleState} canTrade={true} onOpenTrade={() => {}} />}
                />
              </Routes>
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const researchHeader = screen.getByTestId('mobile-research-header');
    expect(researchHeader).toBeInTheDocument();
    expect(researchHeader.querySelector('img[src="/api/v1/logo/NVDA?v=3"]')).not.toBeNull();
    expect(screen.getByTestId('mobile-research-tradebar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '买入 NVDA' })).toBeInTheDocument();
    c3.unmount();

    vi.restoreAllMocks();
  });

  it('supports mobile portfolio Chinese name + shares/weight, dedicated market value column, column sorting, and portal trade entry', async () => {
    const onOpenTrade = vi.fn();
    const state = {
      is_demo: false,
      portfolio: {
        count: 2,
        priced_count: 2,
        coverage_ratio: 1,
        market_value: 15000,
        cost_basis: 14000,
        priced_cost_basis: 14000,
        unrealized_pl: 1000,
        unrealized_pct: 7.14,
        day_change: 150,
        day_change_pct: 1.01,
        cash: 1000,
        total_assets: 16000,
        annual_dividend: 100,
        portfolio_yield: 0.67,
        top5_concentration: 100,
        positions: [
          {
            symbol: 'NVDA',
            asset_type: 'EQUITY',
            description: 'NVIDIA Corp',
            cn_name: '英伟达',
            currency: 'USD',
            account: 'IBKR',
            brokers: ['ibkr'],
            quantity: 10,
            quantity_text: '10',
            avg_cost: 120,
            cost_basis: 1200,
            last_price: 150,
            prev_close: 145,
            market_value: 10000,
            unrealized_pl: 200,
            unrealized_pct: 2.0,
            day_change: 50,
            day_change_pct: 3.45,
            weight: 66.7,
            annual_dividend: 10,
            dividend_yield: 0.1,
            hifo_next_cost: 130,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'ibkr:1', broker: 'ibkr', account: 'IBKR', quantity: 10, quantity_text: '10', avg_cost: 120, cost_basis: 1200, market_value: 10000, share_pct: 100 }],
            fund: { pe: 45 },
          },
          {
            symbol: 'AAPL',
            asset_type: 'EQUITY',
            description: 'Apple Inc',
            cn_name: '苹果',
            currency: 'USD',
            account: 'Schwab',
            brokers: ['schwab'],
            quantity: 5,
            quantity_text: '5',
            avg_cost: 200,
            cost_basis: 1000,
            last_price: 250,
            prev_close: 255,
            market_value: 5000,
            unrealized_pl: 800,
            unrealized_pct: 19.0,
            day_change: -25,
            day_change_pct: -1.96,
            weight: 33.3,
            annual_dividend: 20,
            dividend_yield: 0.4,
            hifo_next_cost: 200,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'schwab:1', broker: 'schwab', account: 'Schwab', quantity: 5, quantity_text: '5', avg_cost: 200, cost_basis: 1000, market_value: 5000, share_pct: 100 }],
            fund: { pe: 30 },
          },
        ],
      },
      status: { market_label: '盘中', market_session: 'regular' } as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 5, time: '' },
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container, unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/portfolio']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <PortfolioPage state={state} canTrade={true} onQuickPeek={() => {}} onOpenTrade={onOpenTrade} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const matrix = screen.getByTestId('mobile-portfolio-matrix');
    const scroller = screen.getByTestId('mobile-portfolio-scroller');
    const pageTabList = screen.getByRole('tablist', { name: '持仓组合视图切换' });
    // Regression guard: sticky page tabs must layer above mobile sticky symbol column
    // and account for safe-area-inset-top on mobile/Android WebView.
    expect(pageTabList.className).toContain('z-20');
    expect(pageTabList.className).toContain('env(safe-area-inset-top)');
    const holdingsTabBtn = pageTabList.querySelector('[data-page-tab="holdings"]');
    expect(holdingsTabBtn?.className).toContain('h-[42px]');
    expect(holdingsTabBtn?.className).toContain('text-[14px]');
    expect(scroller.className).toContain('isolate');
    expect(scroller.style.backgroundColor).toBe('var(--bg)');
    for (const stickyCell of Array.from(scroller.querySelectorAll('.sticky.left-0'))) {
      expect(stickyCell.className).toContain('z-[1]');
      expect(stickyCell.className).not.toContain('z-10');
    }
    const rowSymbols = () =>
      Array.from(matrix.querySelectorAll('.row-hover')).map((el) =>
        el.querySelector('span.font-bold')?.textContent?.trim()
      );
    const headerLabels = () =>
      Array.from(screen.getByTestId('mobile-portfolio-header').querySelectorAll('button')).map((btn) =>
        btn.querySelector('span')?.textContent?.trim()
      );

    // Default column order: sticky 标的 + 3 default visible (现价, 今日, 浮盈) + swipe-to-reveal (市值, 成本价)
    expect(headerLabels()).toEqual(['标的', '现价', '今日', '浮盈', '市值', '成本价']);

    // Custom column reordering: open 列序 panel and move 市值 up into the first 3 columns
    fireEvent.click(screen.getByRole('button', { name: '自定义列顺序' }));
    expect(screen.getByTestId('mobile-col-order-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '上移市值' }));
    expect(headerLabels()).toEqual(['标的', '现价', '今日', '市值', '浮盈', '成本价']);
    // Restore default order
    fireEvent.click(screen.getByText('恢复默认'));
    expect(headerLabels()).toEqual(['标的', '现价', '今日', '浮盈', '市值', '成本价']);

    // Average cost values are displayed and sortable by 成本价
    expect(matrix.textContent).toContain('$120.00');
    expect(matrix.textContent).toContain('$200.00');
    const costBtn = matrix.querySelector('button[aria-label="按成本价排序"]') as HTMLButtonElement;
    fireEvent.click(costBtn);
    expect(rowSymbols()).toEqual(['AAPL', 'NVDA']);
    // Restore 市值 desc before remaining checks
    const resetMvBtn = matrix.querySelector('button[aria-label="按市值排序"]') as HTMLButtonElement;
    fireEvent.click(resetMvBtn);
    expect(rowSymbols()).toEqual(['NVDA', 'AAPL']);

    // Default sort: 市值 desc -> NVDA ($10K) before AAPL ($5K)
    expect(rowSymbols()).toEqual(['NVDA', 'AAPL']);
    // Chinese name shown under symbol; shares & weight line removed
    expect(matrix.textContent).toContain('英伟达');
    expect(matrix.textContent).toContain('苹果');
    expect(matrix.textContent).not.toContain('10股 · 66.7%');
    expect(matrix.textContent).not.toContain('5股 · 33.3%');

    // Click 市值 header -> toggles to asc (AAPL before NVDA)
    const mvBtn = matrix.querySelector('button[aria-label="按市值排序"]') as HTMLButtonElement;
    fireEvent.click(mvBtn);
    expect(rowSymbols()).toEqual(['AAPL', 'NVDA']);

    // Click 现价 header -> desc (AAPL $250 before NVDA $150), click again -> asc
    const priceBtn = matrix.querySelector('button[aria-label="按现价排序"]') as HTMLButtonElement;
    fireEvent.click(priceBtn);
    expect(rowSymbols()).toEqual(['AAPL', 'NVDA']);
    fireEvent.click(priceBtn);
    expect(rowSymbols()).toEqual(['NVDA', 'AAPL']);

    // Click 浮盈 header -> desc (AAPL +$800 before NVDA +$200)
    const plBtn = matrix.querySelector('button[aria-label="按浮盈排序"]') as HTMLButtonElement;
    fireEvent.click(plBtn);
    expect(rowSymbols()).toEqual(['AAPL', 'NVDA']);

    // Tap first row (AAPL) -> QuickPeekDrawer mounts as a portal directly under document.body (outside container)
    const firstRow = matrix.querySelector('.row-hover') as HTMLElement;
    fireEvent.click(firstRow);
    const drawer = await screen.findByTestId('quick-peek-drawer');
    expect(drawer).toBeInTheDocument();
    expect(container.contains(drawer)).toBe(false);
    expect(document.body.contains(drawer)).toBe(true);

    // Clicking 买入 inside QuickPeekDrawer invokes onOpenTrade
    fireEvent.click(screen.getByRole('button', { name: '买入' }));
    expect(onOpenTrade).toHaveBeenCalledWith({ symbol: 'AAPL', side: 'BUY' });

    unmount();
  });

  it('defaults to light mode on first visit and toggles to dark mode only when switched manually', () => {
    window.localStorage.removeItem('folio.theme');
    const setSystemBars = vi.fn();
    window.FolioApp = { setSystemBars };
    const { unmount } = render(
      <MemoryRouter initialEntries={['/cockpit']}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <WorkstationShell
              sseConnected={true}
              isDemo={false}
              syncing={false}
              onSync={() => {}}
              onOpenPalette={() => {}}
              onOpenTrade={() => {}}
              onLogout={() => {}}
            >
              <div>content</div>
            </WorkstationShell>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </MemoryRouter>
    );

    const btn = screen.getByTestId('topbar-theme-toggle');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(btn).toHaveAttribute('aria-label', '切换到夜晚模式');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute('content', '#f7f6f2');
    expect(setSystemBars).toHaveBeenLastCalledWith('#f7f6f2', true);

    fireEvent.click(btn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(btn).toHaveAttribute('aria-label', '切换到日间模式');
    expect(window.localStorage.getItem('folio.theme')).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute('content', '#0e0e0d');
    expect(setSystemBars).toHaveBeenLastCalledWith('#0e0e0d', false);

    fireEvent.click(btn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(btn).toHaveAttribute('aria-label', '切换到夜晚模式');
    expect(window.localStorage.getItem('folio.theme')).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute('content', '#f7f6f2');
    expect(setSystemBars).toHaveBeenLastCalledWith('#f7f6f2', true);

    delete window.FolioApp;
    unmount();
  });

  it('shows mobile topbar only on Cockpit and hides it on all other routes while preserving desktop topbar and safe-top spacer', () => {
    const renderRoute = (path: string) =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <WorkstationShell
                sseConnected={true}
                isDemo={false}
                syncing={false}
                onSync={() => {}}
                onOpenPalette={() => {}}
                onOpenTrade={() => {}}
                onLogout={() => {}}
              >
                <div>content</div>
              </WorkstationShell>
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      );

    // Cockpit keeps mobile topbar visible
    const cockpit = renderRoute('/cockpit');
    const cockpitTopbar = screen.getByTestId('workstation-topbar');
    expect(cockpitTopbar.className).toContain('block');
    expect(cockpitTopbar.className).not.toContain('hidden');
    expect(cockpit.container.querySelector('[data-mobile-topbar="visible"]')).not.toBeNull();
    expect(screen.queryByTestId('mobile-safe-top-spacer')).not.toBeInTheDocument();
    cockpit.unmount();

    // All non-cockpit pages hide topbar on mobile (< md) while keeping it on desktop (md:block)
    for (const path of ['/portfolio', '/research/NVDA', '/ledger', '/radar', '/lab', '/settings']) {
      const view = renderRoute(path);
      const topbar = screen.getByTestId('workstation-topbar');
      expect(topbar.className).toContain('hidden');
      expect(topbar.className).toContain('md:block');
      expect(view.container.querySelector('[data-mobile-topbar="hidden"]')).not.toBeNull();
      const spacer = screen.getByTestId('mobile-safe-top-spacer');
      expect(spacer.className).toContain('md:hidden');
      expect(spacer.className).toContain('safe-top');
      const mainEl = view.container.querySelector('main');
      expect(mainEl?.className).toContain('pt-0');
      expect(mainEl?.className).toContain('md:pt-5');
      view.unmount();
    }
  });

  it('renders stock logo via /api/v1/logo and falls back to ticker text on error', () => {
    resetTickerLogoCacheForTest();
    const { rerender, unmount } = render(<TickerBadge symbol="PDD" />);
    const img = screen.getByRole('img', { name: 'PDD' });
    expect(img).toHaveAttribute('src', '/api/v1/logo/PDD?v=3');
    expect(screen.getByText('PDD')).toBeInTheDocument();

    fireEvent.load(img);
    expect(screen.queryByText('PDD')).not.toBeInTheDocument();

    rerender(<TickerBadge symbol="ZZZZ" />);
    const missImg = screen.getByRole('img', { name: 'ZZZZ' });
    expect(missImg).toHaveAttribute('src', '/api/v1/logo/ZZZZ?v=3');
    fireEvent.error(missImg);
    expect(screen.queryByRole('img', { name: 'ZZZZ' })).not.toBeInTheDocument();
    expect(screen.getByText('ZZZZ')).toBeInTheDocument();
    unmount();
  });

  it('enforces LabPage total-asset rebalance weights, query error states, strict form validation, seller Theta, alert formatting, and privacy redaction', async () => {
    const harvestSpy = vi.spyOn(api, 'labTaxHarvest').mockRejectedValueOnce(new Error('后端 500 模拟故障'));
    vi.spyOn(api, 'alertsList').mockResolvedValue({
      readonly: true,
      rules: [
        {
          id: 'r-1',
          symbol: 'VOO',
          kind: 'PRICE_ABOVE',
          threshold: 550,
          channel: 'in_app',
          enabled: true,
          cooldown_sec: 1800,
          note: '突破阻力位',
        },
      ],
      events: [],
    });
    const optSpy = vi.spyOn(api, 'labOptionOverlay').mockResolvedValue({
      symbol: 'VOO',
      strategy: 'COVERED_CALL',
      spot_price: 500,
      strike: 535,
      dte_days: 30,
      iv_pct: 20,
      contracts: 1,
      option_price: 2.5,
      total_premium: 250,
      collateral_required: 50000,
      period_return_pct: 0.5,
      annualized_yield_pct: 6.08,
      breakeven_price: 497.5,
      cost_basis_breakeven: 447.5,
      max_profit: 8750,
      incremental_max_profit: 3750,
      upside_cap_price: 535,
      delta: 0.22,
      gamma: 0.012,
      theta_per_day: 0.08,
      theta_total_per_day: 8.0,
      assignment_prob_pct: 19.4,
    });
    vi.spyOn(api, 'labBriefing').mockResolvedValue({
      generated_at: '2026-11-26T00:00:00Z',
      market_session: 'closed',
      headline: 'Folio 组合简报',
      ai_provider: 'deterministic-engine',
      sections: [
        {
          title: '组合核心画像',
          severity: 'info',
          bullets: ['总资产 $100,000.00（股票市值 $90,000.00 + 现金 $10,000.00），组合 Beta 1.05。'],
        },
      ],
      fx_exposure: [],
      mcp_context: {},
    });

    const labState = {
      is_demo: true,
      portfolio: {
        count: 2,
        priced_count: 2,
        coverage_ratio: 1,
        market_value: 90000,
        cost_basis: 80000,
        priced_cost_basis: 80000,
        unrealized_pl: 10000,
        unrealized_pct: 12.5,
        day_change: 0,
        day_change_pct: 0,
        cash: 10000,
        cash_detail: { total: 10000, by_account: {}, source: 'demo', as_of: '', stale: false },
        total_assets: 100000,
        annual_dividend: 0,
        portfolio_yield: 0,
        monthly_dividend: 0,
        top5_concentration: 100,
        accounts: ['IBKR'],
        positions: [
          {
            symbol: 'VOO',
            asset_type: 'ETF',
            description: 'Vanguard S&P 500 ETF',
            currency: 'USD',
            account: 'IBKR',
            quantity: 120,
            quantity_text: '120',
            avg_cost: 450,
            cost_basis: 54000,
            last_price: 500,
            prev_close: 500,
            market_value: 60000,
            unrealized_pl: 6000,
            unrealized_pct: 11.11,
            day_change: 0,
            day_change_pct: 0,
            weight: 66.67,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'demo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [],
            fund: {},
          },
          {
            symbol: 'QQQ',
            asset_type: 'ETF',
            description: 'Invesco QQQ',
            currency: 'USD',
            account: 'IBKR',
            quantity: 60,
            quantity_text: '60',
            avg_cost: 433.33,
            cost_basis: 26000,
            last_price: 500,
            prev_close: 500,
            market_value: 30000,
            unrealized_pl: 4000,
            unrealized_pct: 15.38,
            day_change: 0,
            day_change_pct: 0,
            weight: 33.33,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'demo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [],
            fund: {},
          },
        ],
      },
      status: { market_label: '休市', market_session: 'closed' } as StateResponse['status'],
      events: [],
      server: { version: '4.0.0', display_tz: 'Asia/Shanghai', refresh_seconds: 10, time: '' },
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/lab']}>
          <PreferencesProvider>
            <LabPage state={labState} isDemo={true} canTrade={false} onOpenTrade={() => {}} />
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // 1. Query error renders error card + retry instead of fake empty state
    expect(await screen.findByText('无法加载税损收割扫描结果')).toBeInTheDocument();
    expect(screen.queryByText(/暂无需要收割的浮亏税批/)).not.toBeInTheDocument();

    // 2. Clearing tax rate input allows empty string and displays inline validation error
    const stInput = screen.getByLabelText('短期税率') as HTMLInputElement;
    fireEvent.change(stInput, { target: { value: '' } });
    expect(stInput.value).toBe('');
    expect(screen.getByText('短期税率须在 0%–55% 之间')).toBeInTheDocument();

    // 3. Keyboard ArrowRight switches from harvest tab to rebalance tab
    const harvestTab = screen.getByRole('tab', { name: /税损收割/ });
    fireEvent.keyDown(harvestTab, { key: 'ArrowRight' });
    expect(screen.getByText('目标权重与新入金设定（占总资产口径）')).toBeInTheDocument();

    // 4. Total-asset weight basis: VOO = 60%, QQQ = 30%, sum = 90.0%, target cash = 10.0% (NOT 100.1%!)
    expect(screen.getByText(/目标股票 90\.0% · 目标现金 10\.0%/)).toBeInTheDocument();
    expect(screen.getByText(/占总资产 60\.0%/)).toBeInTheDocument();
    expect((screen.getByLabelText('VOO 目标权重') as HTMLInputElement).value).toBe('60');

    // 4b. Alerts tab displays localized Chinese labels and formatted units (P2-06)
    fireEvent.click(screen.getByRole('tab', { name: /实时告警/ }));
    expect(await screen.findByText('股价上破 ≥')).toBeInTheDocument();
    expect(screen.getByText('$550.00')).toBeInTheDocument();
    expect(screen.getByText('站内提醒')).toBeInTheDocument();

    // 5. Switch to copilot tab and verify option calculator rejects empty spot without silent fallback
    fireEvent.click(screen.getByRole('tab', { name: /简报与测算/ }));
    const spotInput = screen.getByLabelText('现价 ($)') as HTMLInputElement;
    fireEvent.change(spotInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /计算权利金与希腊字母/ }));
    expect(screen.getByText('现价不能为空且必须大于 0')).toBeInTheDocument();
    expect(optSpy).not.toHaveBeenCalled();

    // Covered Call shortfall warning when contracts * 100 > held quantity (VOO holds 120 shares -> 2 contracts needs 200)
    const contractsInput = screen.getByLabelText(/合约张数/) as HTMLInputElement;
    fireEvent.change(contractsInput, { target: { value: '2' } });
    expect(screen.getByText(/存在 80 股未覆盖缺口/)).toBeInTheDocument();
    fireEvent.change(contractsInput, { target: { value: '1' } });

    // Valid option calc renders positive seller Theta & incremental max profit
    fireEvent.change(spotInput, { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /计算权利金与希腊字母/ }));
    expect(await screen.findByText(/按成本价真实保本: \$447\.50/)).toBeInTheDocument();
    expect(screen.getByText(/合计 \+\$8\.00\/日/)).toBeInTheDocument();
    expect(screen.getByText('$3,750.00')).toBeInTheDocument();
    expect(screen.getByText(/含浮盈总收益 \$8,750\.00/)).toBeInTheDocument();

    // Verify SegmentedControl uses ARIA radiogroup/radio instead of tablist
    expect(screen.getAllByRole('radiogroup').length).toBeGreaterThan(0);

    expect(harvestSpy).toHaveBeenCalled();
    unmount();
    vi.restoreAllMocks();
  });

  it('redacts dollar amounts in LabPage briefing and option cost basis when privacy mode is enabled', async () => {
    window.localStorage.setItem('folio.privacy', '1');
    try {
      vi.spyOn(api, 'alertsList').mockResolvedValue({ readonly: true, rules: [], events: [] });
      vi.spyOn(api, 'labBriefing').mockResolvedValue({
        generated_at: '2026-11-26T00:00:00Z',
        market_session: 'closed',
        headline: 'Folio 组合简报',
        ai_provider: 'deterministic-engine',
        sections: [
          {
            title: '组合核心画像',
            severity: 'info',
            bullets: ['总资产 $418,450.25（现金 $38,200.00），组合 Beta 1.32，集中度 58.1%。'],
          },
        ],
        fx_exposure: [],
        mcp_context: { total_assets: 418450.25 },
      });

      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { unmount } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/lab?tab=copilot']}>
            <PreferencesProvider>
              <LabPage state={undefined} isDemo={true} canTrade={false} onOpenTrade={() => {}} />
            </PreferencesProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );

      expect(await screen.findByText('隐私遮罩')).toBeInTheDocument();
      expect(await screen.findByText(/总资产 ••••（现金 ••••），组合 Beta 1\.32，集中度 58\.1%。/)).toBeInTheDocument();
      expect(screen.queryByText(/418,450/)).not.toBeInTheDocument();

      unmount();
    } finally {
      window.localStorage.removeItem('folio.privacy');
      vi.restoreAllMocks();
    }
  });
});

describe('OrderTicketDrawer sub-dollar precision & non-held quote fallback', () => {
  it('displays 4-decimal sub-dollar prices for FFAI and preserves sub-penny limit pricing', async () => {
    vi.spyOn(api, 'tradeAccounts').mockResolvedValue({
      mode: 'live',
      accounts: [
        {
          account_id: 's-hash',
          account_hash: 's-hash',
          broker: 'schwab',
          broker_label: 'Charles Schwab',
          account: '…2777',
          type: 'MARGIN',
          buying_power: 11.8,
          cash_available: 11.8,
          liquidation_value: 120.29,
          positions: {},
          capabilities: {
            fractional_shares: false,
            dollar_orders: false,
            extended_hours: true,
            transactions: true,
            margin_metrics: true,
            live_stream: true,
            note: '嘉信 Trader API 仅接受整股委托',
          },
        },
      ],
    });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({
      symbol: 'FFAI',
      bids: [{ price: 0.099, volume: 10000, orders: 1 }],
      asks: [{ price: 0.1025, volume: 200, orders: 1 }],
      source: 'moomoo-lv2',
      updated_at: '2026-11-27T00:00:00Z',
    });
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'FFAI',
      code: 'US.FFAI',
      quote: { last: 0.1072, prev_close: 0.093, pre: null, post: null, night: null, session: 'holiday', source: 'moomoo', as_of: '', error: '' },
      fund: {},
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'Faraday Future Intelligent Electric', sector: 'Consumer Cyclical', industry: 'Auto', description: '' },
      flow: null,
      errors: [],
      fetched_at: '',
    });
    const previewSpy = vi.spyOn(api, 'tradePreview').mockResolvedValue({
      preview_token: 'tok-ffai-1',
      expires_at: '2026-11-27T01:00:00Z',
      expires_in_seconds: 180,
      account_hash: 's-hash',
      account: '…2777',
      broker: 'schwab',
      broker_label: 'Charles Schwab',
      capabilities: {
        fractional_shares: false,
        dollar_orders: false,
        extended_hours: true,
        transactions: true,
        margin_metrics: true,
        live_stream: true,
      },
      spec: {
        account_hash: 's-hash',
        symbol: 'FFAI',
        side: 'BUY',
        order_mode: 'SHARES',
        quantity: 1,
        order_type: 'LIMIT',
        session: 'NORMAL',
        duration: 'DAY',
        price: 0.1008,
      },
      reference_price: 0.1008,
      estimated_shares: 1,
      estimated_notional: 0.1,
      estimated_commission: 0,
      estimated_fees: 0,
      buying_power_before: 11.8,
      buying_power_after: 11.7,
      warnings: [],
      rejects: [],
      mode: 'live',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <PreferencesProvider>
            <OrderTicketDrawer
              open={true}
              draft={{ symbol: 'FFAI', side: 'BUY', order_type: 'LIMIT', quantity: 1 }}
              onClose={() => {}}
            />
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Displays non-held FFAI 4dp quote from researchOverview fallback
    expect(await screen.findByText('$0.1072')).toBeInTheDocument();
    expect(await screen.findByText('Faraday Future Intelligent Electric')).toBeInTheDocument();

    // Quick-fill mid button preserves 4dp sub-penny precision (0.0990 + 0.1025) / 2 = 0.1008
    const midBtn = await screen.findByRole('button', { name: /中间 \$0\.1008/ });
    fireEvent.click(midBtn);

    const priceInput = document.querySelector('input[min="0.0001"][step="any"]') as HTMLInputElement;
    expect(priceInput).not.toBeNull();
    expect(priceInput.value).toBe('0.1008');

    // Submit preview form and verify exact sub-penny price is sent
    fireEvent.click(screen.getByRole('button', { name: /1\. 执行预检 Preview/ }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(previewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: 'FFAI',
        order_type: 'LIMIT',
        price: 0.1008,
      })
    );

    unmount();
    vi.restoreAllMocks();
  });
});

describe('TOTP Multi-Factor Authentication (Login & Settings Enrollment)', () => {
  it('completes two-step MFA login challenge with TOTP or recovery code', async () => {
    const loginSpy = vi.spyOn(api, 'login').mockResolvedValue({
      mfa_required: true,
      mfa_challenge: 'chal-token-123',
      mfa_methods: ['totp', 'recovery_code'],
      expires_in: 300,
    });
    const verifySpy = vi.spyOn(api, 'verifyMfa').mockResolvedValue({
      user: 'owner',
      auth_on: true,
      expires_at: '2027-01-01T00:00:00Z',
      ttl_days: 30,
      mfa_used_recovery: false,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/login']}>
          <PreferencesProvider>
            <Routes>
              <Route path="/login" element={<LoginPage publicDemo={true} />} />
              <Route path="/cockpit" element={<div>COCKPIT_OK</div>} />
            </Routes>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'owner' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'secret-pass' } });
    fireEvent.click(screen.getByRole('button', { name: /登录进入驾驶舱/ }));

    expect(await screen.findByText('输入二次验证码')).toBeInTheDocument();
    expect(loginSpy).toHaveBeenCalledWith('owner', 'secret-pass');

    // Toggle recovery code mode and back
    fireEvent.click(screen.getByText(/丢失验证器？使用一次性恢复码/));
    expect(screen.getByLabelText('一次性恢复码')).toBeInTheDocument();
    fireEvent.click(screen.getByText(/改用 6 位验证器动态码/));

    const otpInput = screen.getByLabelText('6 位动态验证码') as HTMLInputElement;
    fireEvent.change(otpInput, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: /完成验证并登录/ }));

    expect(await screen.findByText('COCKPIT_OK')).toBeInTheDocument();
    expect(verifySpy).toHaveBeenCalledWith('chal-token-123', '654321');

    unmount();
    vi.restoreAllMocks();
  });

  it('enrolls TOTP MFA in Settings and displays one-time recovery codes', async () => {
    vi.spyOn(api, 'mfaStatus').mockResolvedValue({
      auth_enabled: true,
      enabled: false,
      method: 'totp',
      recovery_codes_remaining: 0,
    });
    vi.spyOn(api, 'mfaSetup').mockResolvedValue({
      secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
      otpauth_uri: 'otpauth://totp/Folio:owner?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Folio',
      issuer: 'Folio Workstation',
      account: 'owner',
    });
    const enableSpy = vi.spyOn(api, 'mfaEnable').mockResolvedValue({
      enabled: true,
      recovery_codes: ['ABCD-2345', 'EFGH-6789', 'JKLM-2345', 'NPQR-6789', 'STUV-2345', 'WXYZ-6789', 'A2B3-C4D5', 'E6F7-G8H9'],
      recovery_codes_remaining: 8,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <MfaSecurityCard
            isDemo={false}
            session={{
              authenticated: true,
              mode: 'owner',
              user: 'owner',
              auth_enabled: true,
              is_demo: false,
              has_auth_hint: true,
              public_demo: true,
              mock: false,
              display_tz: 'Asia/Shanghai',
              refresh_seconds: 5,
              version: '4.0.0',
            }}
          />
        </PreferencesProvider>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: /开启双因素认证/ }));
    expect(await screen.findByText('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('输入当前登录密码'), { target: { value: 'my-pass' } });
    fireEvent.change(screen.getByPlaceholderText('例如 123456'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /验证并启用 MFA/ }));

    expect(await screen.findByText('ABCD-2345')).toBeInTheDocument();
    expect(screen.getByText('E6F7-G8H9')).toBeInTheDocument();
    expect(enableSpy).toHaveBeenCalledWith('my-pass', '123456');

    unmount();
    vi.restoreAllMocks();
  });

  it('redacts currency magnitudes, HKD/CNY, quantities, and avg costs in privacy mode', () => {
    expect(maskMoneyInText('组合净值 $1.25M，可用 HK$ 50,000 与 ¥12,300（1,500 USD / 800 CNY），Beta 1.15，涨 +3.2%')).toBe(
      '组合净值 ••••，可用 •••• 与 ••••（•••• / ••••），Beta 1.15，涨 +3.2%'
    );
    expect(fmtQty(125.5, false)).toBe('125.5');
    expect(fmtQty(125.5, true)).toBe('••••');
    expect(fmtPrice(120.5, false)).toBe('$120.50');
    expect(fmtPrice(120.5, true)).toBe('••••');
  });

  it('updates lots[].market_value and uses priced_cost_basis in applyLiveQuotesToState', () => {
    const baseState = {
      is_demo: false,
      portfolio: {
        count: 2,
        priced_count: 1,
        coverage_ratio: 0.5,
        market_value: 1000,
        cost_basis: 2000,
        priced_cost_basis: 800,
        unrealized_pl: 200,
        unrealized_pct: 25,
        day_change: 0,
        day_change_pct: 0,
        cash: 500,
        cash_detail: { total: 500, by_account: { A1: 500 }, source: 'test', as_of: '', stale: false },
        total_assets: 1500,
        annual_dividend: 0,
        portfolio_yield: 0,
        monthly_dividend: 0,
        top5_concentration: 100,
        accounts: ['A1', 'A2'],
        positions: [
          {
            symbol: 'NVDA',
            asset_type: 'EQUITY',
            description: 'NVIDIA',
            currency: 'USD',
            account: 'A1',
            quantity: 10,
            quantity_text: '10',
            avg_cost: 80,
            cost_basis: 800,
            last_price: 100,
            prev_close: 95,
            market_value: 1000,
            unrealized_pl: 200,
            unrealized_pct: 25,
            day_change: 50,
            day_change_pct: 5.26,
            weight: 100,
            annual_dividend: 0,
            dividend_yield: 0,
            quote_source: 'moomoo',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [
              { account_id: 'a1', broker: 'schwab', account: 'A1', quantity: 4, quantity_text: '4', avg_cost: 80, cost_basis: 320, market_value: 400, share_pct: 40 },
              { account_id: 'a2', broker: 'ibkr', account: 'A2', quantity: 6, quantity_text: '6', avg_cost: 80, cost_basis: 480, market_value: 600, share_pct: 60 },
            ],
            fund: {},
          },
          {
            symbol: 'UNPRICED',
            asset_type: 'EQUITY',
            description: 'Unpriced',
            currency: 'USD',
            account: 'A1',
            quantity: 10,
            quantity_text: '10',
            avg_cost: 120,
            cost_basis: 1200,
            last_price: null,
            prev_close: null,
            market_value: null,
            unrealized_pl: null,
            unrealized_pct: null,
            day_change: null,
            day_change_pct: null,
            weight: null,
            annual_dividend: 0,
            dividend_yield: null,
            quote_source: '',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [{ account_id: 'a1', broker: 'schwab', account: 'A1', quantity: 10, quantity_text: '10', avg_cost: 120, cost_basis: 1200, market_value: null, share_pct: 100 }],
            fund: {},
          },
        ],
      },
      status: {
        mode: 'live',
        mock: false,
        health: 'healthy',
        health_reason: 'ok',
        market_session: 'regular',
        market_label: '盘中',
        display_tz: 'Asia/Shanghai',
        schwab: { enabled: true, mode: 'api' },
        moomoo: { enabled: true, group: 'US', manage_mode: 'append', prune_scope: 'system', dry_run: false, present: 1 },
        quotes: { source: 'moomoo', priced: 1, total: 2 },
        insights: { provider: 'moomoo' },
        updated_at: '',
      },
      events: [],
    } as unknown as StateResponse;

    const updated = applyLiveQuotesToState(baseState, [{ symbol: 'NVDA', last_price: 120, source: 'schwab-wss' }])!;
    expect(updated.portfolio.positions[0].lots[0].market_value).toBe(480);
    expect(updated.portfolio.positions[0].lots[1].market_value).toBe(720);
    // Only priced_cost_basis (800) should be deducted, NOT unpriced 1200: 1200 - 800 = 400
    expect(updated.portfolio.priced_cost_basis).toBe(800);
    expect(updated.portfolio.unrealized_pl).toBe(400);
  });

  it('blocks order submission when OrderTicketDrawer preview contains rejects', async () => {
    const accounts: TradeAccount[] = [
      {
        account_id: 'h-schwab',
        account_hash: 'h-schwab',
        account: '…1234',
        broker: 'schwab',
        broker_label: 'Schwab',
        type: 'MARGIN',
        cash_available: 1000,
        buying_power: 1000,
        liquidation_value: 5000,
        positions: { NVDA: 5 },
        capabilities: {
          fractional_shares: false,
          dollar_orders: false,
          extended_hours: true,
          transactions: true,
          margin_metrics: true,
          live_stream: true,
        },
      },
    ];
    vi.spyOn(api, 'tradeAccounts').mockResolvedValue({ accounts, mode: 'live' });
    vi.spyOn(api, 'researchOrderBook').mockResolvedValue({ symbol: 'NVDA', bids: [], asks: [], source: 'mock', updated_at: '' });
    vi.spyOn(api, 'researchOverview').mockResolvedValue({
      symbol: 'NVDA',
      quote: { last: 100, prev_close: 98, pre: null, post: null, night: null, session: 'regular', source: 'mock', as_of: '', error: '', name: 'NVIDIA' },
      profile: { name: 'NVIDIA' },
      dividends: {},
    } as never);
    vi.spyOn(api, 'tradePreview').mockResolvedValue({
      preview_token: 'tok-123',
      expires_at: new Date(Date.now() + 180_000).toISOString(),
      expires_in_seconds: 180,
      account_hash: 'h-schwab',
      account: '…1234',
      broker: 'schwab',
      broker_label: 'Schwab',
      capabilities: accounts[0].capabilities,
      spec: {
        account_hash: 'h-schwab',
        symbol: 'NVDA',
        side: 'BUY',
        order_mode: 'SHARES',
        quantity: 100,
        cash_amount: null,
        order_type: 'MARKET',
        session: 'NORMAL',
        duration: 'DAY',
      },
      reference_price: 100,
      estimated_shares: 100,
      estimated_notional: 10000,
      estimated_commission: 0,
      estimated_fees: 0,
      buying_power_before: 1000,
      buying_power_after: -9000,
      warnings: [],
      rejects: ['可用购买力不足'],
      mode: 'live',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <OrderTicketDrawer
            open={true}
            draft={{ symbol: 'NVDA', side: 'BUY', quantity: 100, account_hash: 'h-schwab' }}
            onClose={() => {}}
          />
        </PreferencesProvider>
      </QueryClientProvider>
    );

    await screen.findByText(/…1234/);
    const previewBtn = screen.getByRole('button', { name: /执行预检 Preview/ });
    fireEvent.click(previewBtn);

    expect(await screen.findByText('可用购买力不足')).toBeInTheDocument();
    const submitBtn = screen.getByRole('button', { name: /确认提交 买入/ });
    expect(submitBtn).toBeDisabled();

    unmount();
    vi.restoreAllMocks();
  });

  it('slices lots and cash per broker/account on PortfolioPage', async () => {
    window.localStorage.removeItem('folio.privacy');
    const mockState = {
      is_demo: true,
      portfolio: {
        count: 1,
        priced_count: 1,
        coverage_ratio: 1,
        market_value: 2000,
        cost_basis: 1500,
        priced_cost_basis: 1500,
        unrealized_pl: 500,
        unrealized_pct: 33.33,
        day_change: 40,
        day_change_pct: 2.04,
        cash: 3000,
        cash_detail: { total: 3000, by_account: { '…1111': 1000, 'U***8801': 2000 }, source: 'mock', as_of: '', stale: false },
        total_assets: 5000,
        annual_dividend: 20,
        portfolio_yield: 1,
        monthly_dividend: 1.67,
        top5_concentration: 100,
        accounts: ['…1111', 'U***8801'],
        account_details: [
          {
            account_id: 'schwab:1111',
            broker: 'schwab',
            broker_label: 'Schwab',
            account_label: '…1111',
            display_name: 'MARGIN',
            cash: 1000,
            buying_power: 2000,
            liquidation_value: 1500,
            capabilities: { fractional_shares: false, dollar_orders: false, extended_hours: true, transactions: true, margin_metrics: true, live_stream: true },
          },
          {
            account_id: 'ibkr:8801',
            broker: 'ibkr',
            broker_label: 'IBKR',
            account_label: 'U***8801',
            display_name: 'IBKR',
            cash: 2000,
            buying_power: 2000,
            liquidation_value: 3500,
            capabilities: { fractional_shares: true, dollar_orders: true, extended_hours: true, transactions: true, margin_metrics: true, live_stream: true },
          },
        ],
        positions: [
          {
            symbol: 'AAPL',
            asset_type: 'EQUITY',
            description: 'Apple Inc.',
            currency: 'USD',
            account: '…1111, U***8801',
            brokers: ['schwab', 'ibkr'],
            quantity: 10,
            quantity_text: '10',
            avg_cost: 150,
            cost_basis: 1500,
            last_price: 200,
            prev_close: 196,
            market_value: 2000,
            unrealized_pl: 500,
            unrealized_pct: 33.33,
            day_change: 40,
            day_change_pct: 2.04,
            weight: 100,
            annual_dividend: 20,
            dividend_yield: 1,
            quote_source: 'mock',
            quote_as_of: '',
            position_as_of: '',
            last_verified_at: '',
            lots: [
              { account_id: 'schwab:1111', broker: 'schwab', account: '…1111', quantity: 2.5, quantity_text: '2.5', avg_cost: 150, cost_basis: 375, market_value: 500, share_pct: 25 },
              { account_id: 'ibkr:8801', broker: 'ibkr', account: 'U***8801', quantity: 7.5, quantity_text: '7.5', avg_cost: 150, cost_basis: 1125, market_value: 1500, share_pct: 75 },
            ],
            fund: {},
          },
        ],
      },
      status: {
        mode: 'mock',
        mock: true,
        health: 'healthy',
        health_reason: 'ok',
        market_session: 'regular',
        market_label: '盘中',
        display_tz: 'Asia/Shanghai',
        schwab: { enabled: false, mode: 'mock' },
        moomoo: { enabled: false, group: 'US', manage_mode: 'append', prune_scope: 'system', dry_run: true, present: 0 },
        quotes: { source: 'mock', priced: 1, total: 1 },
        insights: { provider: 'mock' },
        updated_at: '',
      },
      events: [],
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter initialEntries={['/portfolio?acct=%E2%80%A61111']}>
              <PortfolioPage state={mockState} canTrade={true} onQuickPeek={() => {}} onOpenTrade={() => {}} />
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    // Sliced to Schwab account …1111 ONLY: 2.5 shares ($500 MV) + $1,000 cash (not full $2,000 / $3,000)
    expect(screen.getAllByText('$500.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$1,000.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('$3,000.00')).not.toBeInTheDocument();

    unmount();
  });
});

describe('ResearchHeroHeader scrollable desktop symbol strip', () => {
  it('supports wheel horizontal scroll, drag-to-slide without accidental clicks, and left/right chevron controls', () => {
    const symbols = ['QQQE', 'GOOG', 'VOO', 'SKHY', 'HSBC', 'JD', 'EWS', 'PDD', 'TSM', 'SPCX', 'DAX', 'IBKR', 'EWJ', 'LRCX', 'XMA'];
    const positions = symbols.map((sym, idx) => ({
      symbol: sym,
      asset_type: 'EQUITY',
      description: sym,
      currency: 'USD',
      account: 'IBKR',
      quantity: 10 + idx,
      quantity_text: String(10 + idx),
      avg_cost: 100,
      cost_basis: 1000,
      last_price: 110,
      prev_close: 108,
      market_value: 1100,
      unrealized_pl: 100,
      unrealized_pct: 10,
      day_change: 20,
      day_change_pct: 1.85,
      weight: 100 / symbols.length,
      annual_dividend: 0,
      dividend_yield: 0,
      quote_source: 'mock',
      quote_as_of: '',
      position_as_of: '',
      last_verified_at: '',
      lots: [],
      fund: {},
    }));

    const onSelectSymbol = vi.fn();
    render(
      <MemoryRouter>
        <ResearchHeroHeader
          symbol="QQQE"
          isETF={true}
          positions={positions}
          heldPos={positions[0]}
          lastPx={110}
          dayPct={1.85}
          w52L={80}
          w52H={120}
          w52Pct={75}
          privacy={false}
          canTrade={true}
          section="market"
          onChangeSection={() => {}}
          jumpInput=""
          onJumpInputChange={() => {}}
          onSelectSymbol={onSelectSymbol}
          onOpenTrade={() => {}}
        />
      </MemoryRouter>
    );

    const strip = screen.getByTestId('desktop-symbol-strip');
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 1200 });
    strip.scrollLeft = 0;

    // Trigger resize so overflow indicators update
    fireEvent(window, new Event('resize'));

    // Initially can scroll right, cannot scroll left
    expect(screen.queryByRole('button', { name: '向左滑动标的' })).not.toBeInTheDocument();
    const rightBtn = screen.getByRole('button', { name: '向右滑动标的' });
    expect(rightBtn).toBeInTheDocument();

    // Clicking right chevron slides strip right and reveals left chevron
    fireEvent.click(rightBtn);
    expect(strip.scrollLeft).toBeGreaterThan(0);
    const leftBtn = screen.getByRole('button', { name: '向左滑动标的' });
    expect(leftBtn).toBeInTheDocument();

    // Vertical mouse wheel scrolls strip horizontally and prevents default page scroll
    const beforeWheel = strip.scrollLeft;
    const wheelEv = new WheelEvent('wheel', { deltaY: 120, cancelable: true, bubbles: true });
    act(() => {
      strip.dispatchEvent(wheelEv);
    });
    expect(wheelEv.defaultPrevented).toBe(true);
    expect(strip.scrollLeft).toBe(beforeWheel + 120);

    // Dragging slides horizontally and suppresses accidental symbol click
    const beforeDrag = strip.scrollLeft;
    fireEvent.mouseDown(strip, { button: 0, clientX: 300 });
    fireEvent.mouseMove(window, { clientX: 220 });
    fireEvent.mouseUp(window);
    expect(strip.scrollLeft).toBe(beforeDrag + 80);

    const googBtn = strip.querySelector<HTMLButtonElement>('button[data-symbol="GOOG"]')!;
    fireEvent.click(googBtn);
    expect(onSelectSymbol).not.toHaveBeenCalled();

    // Normal click without drag still selects symbol cleanly
    fireEvent.click(googBtn);
    expect(onSelectSymbol).toHaveBeenCalledWith('GOOG');
  });

  it('shows headline session badge, keeps only active/latest extended session visible by default, and omits HIFO cost from quote header', () => {
    const mockOverview = {
      symbol: 'NVDA',
      code: 'US.NVDA',
      quote: {
        last: 150.49,
        prev_close: 149.3,
        pre: 151.63,
        post: 149.8,
        night: 156.12,
        session: 'closed',
        source: 'moomoo',
        as_of: '2026-11-28T08:00:00Z',
        error: '',
        name: 'NVIDIA',
        cn_name: '英伟达',
      },
      fund: {
        mcap: 3.63e12,
        pe: 16.2,
        pre_chg: 1.56,
        post_chg: -0.46,
        night_chg: 3.74,
      },
      valuation: null,
      analyst: null,
      short: null,
      profile: { name: 'NVIDIA' },
      flow: null,
      errors: [],
      fetched_at: '2026-11-28T08:00:00Z',
    } as never;

    render(
      <MemoryRouter>
        <ResearchHeroHeader
          symbol="NVDA"
          isETF={false}
          positions={[]}
          overview={mockOverview}
          marketSession="closed"
          lastPx={150.49}
          dayPct={0.8}
          w52L={100}
          w52H={180}
          w52Pct={63}
          privacy={false}
          canTrade={true}
          section="market"
          onChangeSection={() => {}}
          jumpInput=""
          onJumpInputChange={() => {}}
          onSelectSymbol={() => {}}
          onOpenTrade={() => {}}
        />
      </MemoryRouter>
    );

    // Headline session label clarifies regular close
    expect(screen.getByTestId('headline-session-badge-mobile')).toHaveTextContent('收盘');
    expect(screen.getByTestId('headline-session-badge-desktop')).toHaveTextContent('收盘');

    // Quote header shows pure market metrics (52W range) and never mixes HIFO cost basis
    expect(screen.queryByText(/HIFO 首卖/)).not.toBeInTheDocument();
    expect(screen.getByText(/52W 区间/)).toBeInTheDocument();

    // Closed session shows only 盘后 by default; stale 夜盘 & old 盘前 stay collapsed under 其他时段
    const mobileExt = screen.getByTestId('mobile-extended-sessions');
    expect(mobileExt).toHaveTextContent('盘后');
    expect(mobileExt).toHaveTextContent('$149.80');
    expect(mobileExt).not.toHaveTextContent('$151.63');
    expect(mobileExt).not.toHaveTextContent('$156.12');

    // Expanding 其他时段 reveals 盘前 and 夜盘 on demand
    const expandBtns = screen.getAllByRole('button', { name: '其他时段' });
    fireEvent.click(expandBtns[0]);
    expect(mobileExt).toHaveTextContent('$151.63');
    expect(mobileExt).toHaveTextContent('$156.12');
    fireEvent.click(screen.getAllByRole('button', { name: '收起' })[0]);
    expect(mobileExt).not.toHaveTextContent('$156.12');
  });

  it('provides Schwab OAuth re-authorization flow in SettingsPage brokers tab when token expires', async () => {
    vi.spyOn(api, 'settings').mockResolvedValue({
      readonly: false,
      values: {
        group: 'Schwab',
        manage_mode: 'mirror',
        prune_scope: 'managed_only',
        quotes_provider: 'auto',
        display_timezone: 'Asia/Shanghai',
        cost_basis_method: 'hifo',
        poll_seconds_market: 30,
        poll_seconds_offhours: 300,
        orders_poll_seconds: 10,
        quote_seconds: 15,
        reconcile_seconds: 600,
        debounce_seconds: 5,
        sync_dry_run: false,
      },
      defaults: {} as never,
      overrides: {},
      limits: {} as never,
      options: {
        moomoo_groups: ['Schwab'],
        quotes_provider: ['auto'],
        display_timezone: ['Asia/Shanghai'],
        cost_basis_method: ['hifo'],
        manage_mode: ['mirror', 'additive'],
        prune_scope: ['managed_only', 'all'],
      },
    });
    const startSpy = vi.spyOn(api, 'schwabOAuthStart').mockResolvedValue({
      auth_url: 'https://api.schwabapi.com/v1/oauth/authorize?state=st-123',
      state: 'st-123',
      redirect_uri: 'https://127.0.0.1:8443/callback',
      is_loopback_callback: true,
    });
    const completeSpy = vi.spyOn(api, 'schwabOAuthComplete').mockResolvedValue({
      ok: true,
      token: { refresh_valid: true, access_valid: true, refresh_days_left: 7 },
      status: { enabled: true, mode: 'api' },
    });

    const expiredState = {
      is_demo: false,
      portfolio: { count: 0, positions: [], accounts: [] },
      status: {
        mode: 'api',
        mock: false,
        health: 'error',
        health_reason: 'Charles Schwab 同步失败: invalid_grant',
        market_session: 'closed',
        market_label: '已收盘',
        display_tz: 'Asia/Shanghai',
        schwab: {
          enabled: true,
          mode: 'api',
          token: {
            authorized: true,
            access_valid: false,
            refresh_valid: false,
            needs_reauth: true,
            expiring_soon: true,
            refresh_days_left: 0,
            access_seconds_left: 0,
          },
        },
        brokers: {},
        moomoo: { enabled: true, group: 'Schwab', manage_mode: 'mirror', prune_scope: 'managed_only', dry_run: false, present: 0 },
        quotes: { source: 'moomoo', priced: 0, total: 0 },
        insights: { provider: 'moomoo' },
        updated_at: '',
      },
      events: [],
    } as unknown as StateResponse;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter initialEntries={['/settings?tab=brokers']}>
              <SettingsPage
                isDemo={false}
                sseConnected={true}
                state={expiredState}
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

    const schwabCard = await screen.findByTestId('schwab-broker-card');
    expect(schwabCard).toHaveTextContent('需重新授权');

    // Click 重新授权 Schwab -> reveals 2-step loopback guide panel
    fireEvent.click(screen.getByRole('button', { name: /重新授权 Schwab/ }));
    expect(startSpy).toHaveBeenCalledTimes(1);
    const panel = await screen.findByTestId('schwab-oauth-panel');
    expect(panel).toHaveTextContent('打开嘉信登录页');

    // Paste callback URL and submit
    const input = screen.getByLabelText('嘉信回调链接或授权码');
    fireEvent.change(input, { target: { value: 'https://127.0.0.1:8443/callback?code=CODE999&state=st-123' } });
    fireEvent.click(screen.getByRole('button', { name: '提交完成授权' }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(completeSpy).toHaveBeenCalledWith('https://127.0.0.1:8443/callback?code=CODE999&state=st-123', 'st-123');

    unmount();
    vi.restoreAllMocks();
  });
});

describe('Startup waterfall, hover-intent prefetch, and ephemeral session snapshot optimizations', () => {
  it('consumes inline window.__FOLIO_BOOT_PREFETCH__ without duplicate fetch and wipes owner sessionStorage snapshot on clearCachedState', async () => {
    const { clearCachedState } = await import('../hooks/useAppQueries');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const mockBoot = {
      session: {
        authenticated: true,
        mode: 'owner' as const,
        user: 'admin',
        auth_enabled: true,
        is_demo: false,
        has_auth_hint: true,
        public_demo: true,
        mock: false,
        display_tz: 'Asia/Shanghai',
        refresh_seconds: 5,
        ledger_method: 'hifo' as const,
        version: '4.0.0',
      },
      state: null,
      workspace_layout: null,
      equity_curve: { range: '1m' as const, benchmark: 'SPY', rows: [], metrics: null },
    };
    window.__FOLIO_BOOT_PREFETCH__ = {
      cr: '1m',
      cb: 'SPY',
      p: Promise.resolve({ ok: true, data: mockBoot }),
    };

    const res = await api.bootstrap(true, '1m', 'SPY');
    expect(res.session.mode).toBe('owner');
    expect(res.equity_curve?.range).toBe('1m');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.__FOLIO_BOOT_PREFETCH__).toBeUndefined();

    sessionStorage.setItem('folio.owner.snapshot.v4', JSON.stringify({ savedAt: Date.now(), isDemo: false, data: {} }));
    clearCachedState();
    expect(sessionStorage.getItem('folio.owner.snapshot.v4')).toBeNull();
    expect(localStorage.getItem('folio.snapshot.v4')).toBeNull();

    vi.restoreAllMocks();
  });

  it('debounces hover prefetch by 80ms so quick mouse sweeps trigger zero data calls, and prefetches after 80ms dwell', async () => {
    vi.useFakeTimers();
    const { scheduleHoverPrefetch, cancelHoverPrefetch } = await import('../utils/routePrefetch');
    const xraySpy = vi.spyOn(api, 'xray').mockResolvedValue({
      as_of: '',
      total_value: 0,
      sectors: [],
      underlying_stocks: [],
      overlap_warnings: [],
      etf_breakdown: [],
    } as never);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ctx = {
      qc,
      enabled: true,
      accountScope: 'ALL',
      curveRange: '1m' as const,
      benchmark: '' as const,
      ledgerMethod: 'hifo' as const,
      klineRange: 'day' as const,
      klineExtendedHours: false,
      canTrade: false,
      defaultSymbol: 'NVDA',
    };

    // Quick sweep: leave after 40ms -> must NOT fetch
    scheduleHoverPrefetch('/portfolio', ctx, 80);
    vi.advanceTimersByTime(40);
    cancelHoverPrefetch('/portfolio');
    vi.advanceTimersByTime(100);
    expect(xraySpy).not.toHaveBeenCalled();

    // Dwell >= 80ms -> prefetches /portfolio X-Ray data
    scheduleHoverPrefetch('/portfolio', ctx, 80);
    vi.advanceTimersByTime(90);
    expect(xraySpy).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});

describe('DividendBarChart sub-dollar precision & LedgerPage dividend symbol fallback', () => {
  it('renders accurate fractional monthly dividend bars and totals without clamping below $1 to $0', () => {
    const now = new Date();
    const prevMo = new Date(now.getFullYear(), now.getMonth() - 1, 15);
    const payDate = `${prevMo.getFullYear()}-${String(prevMo.getMonth() + 1).padStart(2, '0')}-15`;

    const positions = [
      {
        symbol: 'AVGO',
        asset_type: 'EQUITY',
        description: 'Broadcom Inc.',
        quantity: 0.25,
        avg_cost: 180,
        cost_basis: 45,
        last_price: 200,
        prev_close: 198,
        market_value: 50,
        unrealized_pl: 5,
        unrealized_pct: 11.1,
        day_change: 0.5,
        day_change_pct: 1.01,
        weight_pct: 100,
        annual_dividend: 0.65,
        dividend_yield: 1.3,
        lots: [],
        fund: {
          div_history: [{ ex: payDate, pay: payDate, ps: 1.52, cur: 'USD' }],
        },
      },
    ];

    const { unmount } = render(<DividendBarChart positions={positions as never} privacy={false} height={184} />);
    expect(screen.getAllByText('$0.38').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('$0')).not.toBeInTheDocument();
    const peakBarBtn = screen.getByTitle(`${payDate.slice(0, 7)}: $0.38`);
    expect(peakBarBtn.innerHTML).toContain('height: 100%');
    unmount();
  });

  it('displays resolved symbol and gracefully falls back to description when symbol is empty in received dividends', async () => {
    const divSpy = vi.spyOn(api, 'ledgerDividends').mockResolvedValue({
      received_total: 0.02,
      projected_annual: 0,
      projected_45d: 0,
      portfolio_yield: 0,
      received: [
        {
          tx_id: 'schwab:135940144831',
          broker: 'schwab',
          account_id: 'acct-1',
          account_label: '…E7D8',
          symbol: 'TXN',
          date: '2026-11-10',
          net_amount: 0.01,
          description: 'TEXAS INSTRS INC',
        },
        {
          tx_id: 'schwab:unknown-1',
          broker: 'schwab',
          account_id: 'acct-1',
          account_label: '…E7D8',
          symbol: '',
          date: '2026-11-08',
          net_amount: 0.01,
          description: 'MYSTERY CO INC',
        },
      ],
      upcoming_45d: [],
      monthly: [],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PreferencesProvider>
          <WorkspaceLayoutProvider>
            <MemoryRouter initialEntries={['/ledger?tab=dividends']}>
              <Routes>
                <Route path="/ledger" element={<LedgerPage isDemo={false} />} />
              </Routes>
            </MemoryRouter>
          </WorkspaceLayoutProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    );

    expect(await screen.findAllByText('TXN')).not.toHaveLength(0);
    expect(await screen.findAllByText('MYSTERY CO INC')).not.toHaveLength(0);
    expect(divSpy).toHaveBeenCalled();

    unmount();
    vi.restoreAllMocks();
  });
});

describe('Meridian Private Bank UI upgrades', () => {
  it('renders DailyPnlAttributionCard contributors/detractors, switches day/total modes, and triggers QuickPeek', () => {
    const onQuickPeek = vi.fn();
    const positions = [
      {
        symbol: 'NVDA',
        asset_type: 'EQUITY',
        description: 'NVIDIA Corp',
        cn_name: '英伟达',
        currency: 'USD',
        account: 'Schwab',
        brokers: ['schwab'],
        quantity: 50,
        quantity_text: '50',
        avg_cost: 100,
        cost_basis: 5000,
        last_price: 140,
        prev_close: 132,
        market_value: 7000,
        day_change: 400,
        day_change_pct: 6.06,
        unrealized_pl: 2000,
        unrealized_pct: 40,
        weight: 60,
        annual_dividend: 0,
        dividend_yield: 0,
        quote_source: 'test',
        quote_as_of: '',
        position_as_of: '',
        last_verified_at: '',
        fund: {},
        lots: [],
      },
      {
        symbol: 'MSFT',
        asset_type: 'EQUITY',
        description: 'Microsoft Corp',
        cn_name: '微软',
        currency: 'USD',
        account: 'IBKR',
        brokers: ['ibkr'],
        quantity: 10,
        quantity_text: '10',
        avg_cost: 440,
        cost_basis: 4400,
        last_price: 420,
        prev_close: 432,
        market_value: 4200,
        day_change: -120,
        day_change_pct: -2.78,
        unrealized_pl: -200,
        unrealized_pct: -4.55,
        weight: 40,
        annual_dividend: 30,
        dividend_yield: 0.71,
        quote_source: 'test',
        quote_as_of: '',
        position_as_of: '',
        last_verified_at: '',
        fund: {},
        lots: [],
      },
    ];

    const { unmount } = render(
      <DailyPnlAttributionCard
        positions={positions}
        totalDayChange={280}
        totalUnrealizedPl={1800}
        privacy={false}
        onQuickPeek={onQuickPeek}
      />
    );

    expect(screen.getByTestId('pnl-attribution-card')).toBeInTheDocument();
    expect(screen.getAllByText('NVDA').length).toBeGreaterThan(0);
    expect(screen.getAllByText('MSFT').length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByText('NVDA')[0]);
    expect(onQuickPeek).toHaveBeenCalledWith('NVDA');

    // Switch to cumulative unrealized P&L mode
    fireEvent.click(screen.getByRole('radio', { name: '累计浮盈' }));
    expect(screen.getByText('持仓累计净浮盈')).toBeInTheDocument();

    unmount();
  });

  it('supports accessible SelectPopover selection and keyboard closing', () => {
    const onChange = vi.fn();
    const { unmount } = render(
      <SelectPopover
        ariaLabel="测试下拉选择"
        value="ALL"
        onChange={onChange}
        options={[
          { value: 'ALL', label: '全部账户' },
          { value: 'Schwab', label: 'Schwab Main', badge: '整股' },
          { value: 'IBKR', label: 'IBKR Margin', badge: '碎股' },
        ]}
      />
    );

    const trigger = screen.getByRole('combobox', { name: '测试下拉选择' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('option', { name: /IBKR Margin/ }));
    expect(onChange).toHaveBeenCalledWith('IBKR');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    unmount();
  });

  it('persists Meridian accent preset and editorial serif toggle in SettingsPage', async () => {
    window.localStorage.clear();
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
        <MemoryRouter initialEntries={['/settings']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <SettingsPage
                isDemo={false}
                sseConnected={true}
                onSync={async () => {}}
                onExportCsv={() => {}}
                onOpenImportCsv={() => {}}
                onLogout={() => {}}
              />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(document.documentElement.getAttribute('data-accent')).toBe('bronze');
    expect(document.documentElement.getAttribute('data-editorial-serif')).toBe('1');
    fireEvent.click(screen.getByRole('radio', { name: '钴蓝' }));
    expect(document.documentElement.getAttribute('data-accent')).toBe('cobalt');
    expect(window.localStorage.getItem('folio.accent')).toBe('cobalt');

    const serifSwitch = screen.getByRole('switch', { name: '私人银行衬线标题' });
    fireEvent.click(serifSwitch);
    expect(document.documentElement.getAttribute('data-editorial-serif')).toBe('0');
    expect(window.localStorage.getItem('folio.editorialSerif')).toBe('0');

    // AI integration card is present inside Settings
    expect(screen.getByText('Folio AI OpenAPI & MCP Server')).toBeInTheDocument();

    // 4 surface skins picker updates data-skin, data-theme, and meta theme-color
    expect(document.documentElement.getAttribute('data-skin')).toBe('paper');
    fireEvent.click(screen.getByRole('radio', { name: /瓷白 Porcelain/ }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-skin')).toBe('porcelain');
    expect(window.localStorage.getItem('folio.lightSkin')).toBe('porcelain');

    fireEvent.click(screen.getByRole('radio', { name: /午夜蓝 Midnight/ }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-skin')).toBe('midnight');
    expect(window.localStorage.getItem('folio.darkSkin')).toBe('midnight');

    unmount();
    vi.restoreAllMocks();
  });

  it('renders AnimatedNumber cleanly and respects disabled privacy mode', () => {
    const { rerender, unmount } = render(
      <AnimatedNumber value={12345.67} format={(v) => fmtMoney(v, false)} />
    );
    expect(screen.getByText('$12,345.67')).toBeInTheDocument();

    rerender(<AnimatedNumber value={12345.67} format={(v) => fmtMoney(v, true)} disabled />);
    expect(screen.getByText('••••')).toBeInTheDocument();

    rerender(<AnimatedNumber value={null} format={(v) => fmtMoney(v, false)} fallback="—" />);
    expect(screen.getByText('—')).toBeInTheDocument();
    unmount();
  });

  it('supports CompareTrayBar, CompareSymbolsDrawer, and DividendTimelinePanel views', async () => {
    const onOpenDrawer = vi.fn();
    const onRemove = vi.fn();
    const onClear = vi.fn();
    const onSelectSymbol = vi.fn();

    vi.spyOn(api, 'klines').mockImplementation(async (symbol: string) => ({
      symbol,
      ktype: 2,
      source: 'mock',
      bars: [
        { t: 1764000000, o: 100, h: 102, l: 99, c: 100, v: 1000 },
        { t: 1764086400, o: 101, h: 106, l: 100, c: symbol === 'NVDA' ? 110 : 104, v: 1200 },
      ],
    }));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <CompareTrayBar
            symbols={['NVDA', 'AAPL']}
            onRemove={onRemove}
            onClear={onClear}
            onOpenDrawer={onOpenDrawer}
          />
          <CompareSymbolsDrawer
            open
            symbols={['NVDA', 'AAPL']}
            snapshots={{
              NVDA: { symbol: 'NVDA', lastPrice: 138.5, dayPct: 2.5, chg5d: 4.1, chg20d: 9.8, chgYtd: 42.1, pe: 48.2 },
              AAPL: { symbol: 'AAPL', lastPrice: 232.0, dayPct: 0.4, chg5d: 1.2, chg20d: 3.1, chgYtd: 18.5, pe: 33.4 },
            }}
            privacy={false}
            canTrade={false}
            onClose={() => {}}
            onRemoveSymbol={onRemove}
            onOpenTrade={() => {}}
          />
          <DividendTimelinePanel
            privacy={false}
            onSelectSymbol={onSelectSymbol}
            data={{
              received_total: 120,
              projected_annual: 640,
              projected_45d: 85,
              portfolio_yield: 1.85,
              monthly: [],
              received: [
                {
                  tx_id: 'div-1',
                  broker: 'schwab',
                  account_id: 'acct-1',
                  account_label: 'Schwab Main',
                  symbol: 'SCHD',
                  date: '2026-12-03',
                  net_amount: 120,
                  description: 'SCHD Cash Dividend',
                },
              ],
              upcoming_45d: [
                {
                  symbol: 'VOO',
                  ex_date: '2026-12-20',
                  shares_held: 50,
                  per_share: 1.7,
                  projected_cash: 85,
                  estimated: false,
                },
              ],
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByTestId('compare-tray-bar')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('compare-tray-open-btn'));
    expect(onOpenDrawer).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('compare-symbols-drawer')).toBeInTheDocument();
    expect(await screen.findByText('48.2x')).toBeInTheDocument();

    // Dividend timeline calendar -> timeline toggle
    expect(screen.getByTestId('dividend-timeline-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '现金流时间轴' }));
    expect(screen.getByText(/小计/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'SCHD' })[0]);
    expect(onSelectSymbol).toHaveBeenCalledWith('SCHD');

    unmount();
    vi.restoreAllMocks();
  });

  it('handles J/K/Space/Enter/B/S keyboard navigation in useTableKeyboardNav while ignoring typing inputs', () => {
    const onQuickPeek = vi.fn();
    const onOpenResearch = vi.fn();
    const onBuy = vi.fn();
    const onSell = vi.fn();
    const rows = [{ symbol: 'NVDA' }, { symbol: 'AAPL' }];

    const Harness = () => {
      const kb = useTableKeyboardNav({
        items: rows,
        getKey: (r) => r.symbol,
        enabled: true,
        onQuickPeek,
        onOpenResearch,
        onBuy,
        onSell,
      });
      return (
        <div>
          <input aria-label="search-box" />
          <div data-testid="active-key">{kb.activeKey ?? 'none'}</div>
        </div>
      );
    };

    const { unmount } = render(<Harness />);
    expect(screen.getByTestId('active-key').textContent).toBe('none');

    fireEvent.keyDown(window, { key: 'j' });
    expect(screen.getByTestId('active-key').textContent).toBe('NVDA');
    fireEvent.keyDown(window, { key: 'j' });
    expect(screen.getByTestId('active-key').textContent).toBe('AAPL');
    fireEvent.keyDown(window, { key: ' ' });
    expect(onQuickPeek).toHaveBeenCalledWith({ symbol: 'AAPL' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onOpenResearch).toHaveBeenCalledWith({ symbol: 'AAPL' });
    fireEvent.keyDown(window, { key: 'b' });
    expect(onBuy).toHaveBeenCalledWith({ symbol: 'AAPL' });
    fireEvent.keyDown(window, { key: 's' });
    expect(onSell).toHaveBeenCalledWith({ symbol: 'AAPL' });

    // Typing inside input must NOT trigger navigation or buy/sell
    const input = screen.getByLabelText('search-box');
    fireEvent.keyDown(input, { key: 'k' });
    expect(screen.getByTestId('active-key').textContent).toBe('AAPL');

    unmount();
  });

  it('embeds TaxHarvestPanel directly inside LedgerPage harvest tab', async () => {
    vi.spyOn(api, 'ledgerTaxLots').mockResolvedValue({
      method: 'hifo',
      open_lots: [],
      realized_trades: [],
      summary: {
        method: 'hifo',
        total_realized_pl: 0,
        short_term_pl: 0,
        long_term_pl: 0,
        total_trades: 0,
        win_count: 0,
        loss_count: 0,
        win_rate_pct: null,
        profit_factor: null,
        avg_win: 0,
        avg_loss: 0,
        total_fees: 0,
        net_deposits: 0,
        dividends_cash: 0,
        margin_interest: 0,
        monthly: [],
        by_symbol: [],
      },
    });
    vi.spyOn(api, 'labTaxHarvest').mockResolvedValue({
      short_term_rate_pct: 35,
      long_term_rate_pct: 15,
      candidate_count: 0,
      wash_sale_flagged: 0,
      total_harvest_loss: 0,
      total_est_savings: 0,
      clean_est_savings: 0,
      candidates: [],
      note: 'HIFO 扫描完成',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/ledger?tab=harvest']}>
          <PreferencesProvider>
            <WorkspaceLayoutProvider>
              <LedgerPage isDemo={true} canTrade={false} />
            </WorkspaceLayoutProvider>
          </PreferencesProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByRole('tab', { name: '税损收割' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('tax-harvest-panel')).toBeInTheDocument();
    expect(await screen.findByText('已确认：暂无需要收割的浮亏税批')).toBeInTheDocument();

    unmount();
    vi.restoreAllMocks();
  });
});
