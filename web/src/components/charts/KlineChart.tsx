import React, { useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import type { KlineBar, SymbolExecutionsResponse } from '../../types/api';
import { usePreferences, type KlineRange, type SubIndicator } from '../../context/PreferencesContext';
import { computeBOLL, computeMACD, computeRSI, computeSMA } from '../../utils/indicators';
import { fmtCompactMoney, fmtPrice } from '../../utils/format';

export const KLINE_RANGE_MAP: Record<KlineRange, { ktype: number; label: string }> = {
  day: { ktype: 2, label: '日K' },
  week: { ktype: 3, label: '周K' },
  '60m': { ktype: 8, label: '60分' },
  '5m': { ktype: 6, label: '5分' },
};

function withAlpha(hexOrColor: string, alphaHex = '40'): string {
  const c = hexOrColor.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(c)) {
    return `${c}${alphaHex}`;
  }
  return c;
}

export const KlineChart: React.FC<{
  bars: KlineBar[];
  avgCost?: number | null;
  hifoNextCost?: number | null;
  analystTargetAvg?: number | null;
  executions?: SymbolExecutionsResponse['markers'];
  loading?: boolean;
  extendedHours?: boolean;
  onToggleExtendedHours?: () => void;
  mainHeight?: number;
}> = ({
  bars,
  avgCost,
  hifoNextCost,
  analystTargetAvg,
  executions,
  loading,
  extendedHours = false,
  onToggleExtendedHours,
  mainHeight: customMainHeight,
}) => {
  const { resolvedTheme, updown, privacy, klineRange, setKlineRange, subInd, setSubInd, showBoll, setShowBoll } =
    usePreferences();
  const mainRef = useRef<HTMLDivElement | null>(null);
  const subRef = useRef<HTMLDivElement | null>(null);
  const [legend, setLegend] = useState<KlineBar | null>(null);
  const [showExecs, setShowExecs] = useState(true);
  const [showVolume, setShowVolume] = useState(true);
  const [showLongMA, setShowLongMA] = useState(false);
  const [showTargetLine, setShowTargetLine] = useState(true);

  const isIntraday = klineRange === '60m' || klineRange === '5m';

  useEffect(() => {
    const el = mainRef.current;
    if (!el || bars.length === 0) return;

    const cs = getComputedStyle(document.documentElement);
    const upColor = cs.getPropertyValue('--market-up').trim() || '#059669';
    const downColor = cs.getPropertyValue('--market-down').trim() || '#dc2626';
    const textColor = cs.getPropertyValue('--text-muted').trim() || '#7b8494';
    const borderColor = cs.getPropertyValue('--border').trim() || '#e3e5de';

    const isMobileViewport = typeof window !== 'undefined' && window.innerWidth <= 640;
    const mainHeight = isMobileViewport
      ? 250
      : customMainHeight
      ? Math.max(200, Math.min(680, customMainHeight))
      : 360;
    const chart: IChartApi = createChart(el, {
      width: el.clientWidth,
      height: mainHeight,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor,
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: borderColor, style: LineStyle.Dotted },
        horzLines: { color: borderColor, style: LineStyle.Dotted },
      },
      rightPriceScale: {
        borderColor,
        scaleMargins: {
          top: 0.06,
          bottom: showVolume ? 0.24 : 0.06,
        },
      },
      timeScale: { borderColor, timeVisible: isIntraday },
      crosshair: { mode: 1 },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor,
      downColor,
      borderVisible: false,
      wickUpColor: upColor,
      wickDownColor: downColor,
    });

    const candleData = bars.map((b) => ({
      time: b.t as Time,
      open: b.o,
      high: b.h,
      low: b.l,
      close: b.c,
    }));
    candleSeries.setData(candleData);

    // Volume histogram overlay in the bottom 22% of the main chart pane
    if (showVolume) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'vol_overlay',
        priceLineVisible: false,
        lastValueVisible: false,
      });
      chart.priceScale('vol_overlay').applyOptions({
        scaleMargins: { top: 0.78, bottom: 0 },
      });
      volSeries.setData(
        bars.map((b) => ({
          time: b.t as Time,
          value: b.v || 0,
          color: withAlpha(b.c >= b.o ? upColor : downColor, '45'),
        }))
      );
    }

    // Map BUY / SELL executions onto nearest visible candlestick using lightweight-charts v5 createSeriesMarkers
    if (showExecs && !privacy && executions && executions.length > 0 && bars.length > 0) {
      const firstT = bars[0].t - 7 * 86400;
      const lastT = bars[bars.length - 1].t + 7 * 86400;
      const markers: SeriesMarker<Time>[] = [];
      for (const ex of executions) {
        if (ex.ts < firstT || ex.ts > lastT) continue;
        let bestBar = bars[0];
        let minDiff = Math.abs(bars[0].t - ex.ts);
        for (const b of bars) {
          const d = Math.abs(b.t - ex.ts);
          if (d < minDiff) {
            minDiff = d;
            bestBar = b;
          }
        }
        const isBuy = ex.side === 'BUY';
        markers.push({
          time: bestBar.t as Time,
          position: isBuy ? 'belowBar' : 'aboveBar',
          color: isBuy ? upColor : downColor,
          shape: isBuy ? 'arrowUp' : 'arrowDown',
          text: `${isBuy ? 'B' : 'S'} $${ex.price.toFixed(0)}`,
        });
      }
      markers.sort((a, b) => Number(a.time) - Number(b.time));
      if (markers.length > 0) {
        createSeriesMarkers(candleSeries, markers);
      }
    }

    // MA5 & MA20
    const ma5 = computeSMA(bars, 5);
    const ma20 = computeSMA(bars, 20);
    if (ma5.length > 0) {
      const s5 = chart.addSeries(LineSeries, { color: '#f59e0b', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      s5.setData(ma5.map((p) => ({ time: p.t as Time, value: p.v })));
    }
    if (ma20.length > 0) {
      const s20 = chart.addSeries(LineSeries, { color: '#6366f1', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      s20.setData(ma20.map((p) => ({ time: p.t as Time, value: p.v })));
    }

    // Optional MA50 & MA200 (Institutional Bull/Bear dividing lines)
    if (showLongMA) {
      const ma50 = computeSMA(bars, 50);
      const ma200 = computeSMA(bars, 200);
      if (ma50.length > 0) {
        const s50 = chart.addSeries(LineSeries, { color: '#06b6d4', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
        s50.setData(ma50.map((p) => ({ time: p.t as Time, value: p.v })));
      }
      if (ma200.length > 0) {
        const s200 = chart.addSeries(LineSeries, { color: '#ec4899', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
        s200.setData(ma200.map((p) => ({ time: p.t as Time, value: p.v })));
      }
    }

    // Optional BOLL(20, 2)
    if (showBoll) {
      const boll = computeBOLL(bars, 20, 2);
      if (boll.upper.length > 0) {
        const upS = chart.addSeries(LineSeries, { color: '#38bdf8', lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false });
        const loS = chart.addSeries(LineSeries, { color: '#38bdf8', lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false });
        upS.setData(boll.upper.map((p) => ({ time: p.t as Time, value: p.v })));
        loS.setData(boll.lower.map((p) => ({ time: p.t as Time, value: p.v })));
      }
    }

    // Private cost basis & HIFO next sell lot cost lines
    if (!privacy && avgCost && avgCost > 0) {
      candleSeries.createPriceLine({
        price: avgCost,
        color: '#2563eb',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: '均价成本',
      });
    }
    if (!privacy && hifoNextCost && hifoNextCost > 0 && (!avgCost || Math.abs(hifoNextCost - avgCost) > 0.05)) {
      candleSeries.createPriceLine({
        price: hifoNextCost,
        color: '#d97706',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'HIFO首抵成本',
      });
    }
    if (showTargetLine && analystTargetAvg && analystTargetAvg > 0) {
      candleSeries.createPriceLine({
        price: analystTargetAvg,
        color: '#10b981',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: '一致目标价',
      });
    }

    chart.timeScale().fitContent();

    const byTime = new Map(bars.map((b) => [b.t, b]));
    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setLegend(bars[bars.length - 1] ?? null);
        return;
      }
      const hit = byTime.get(Number(param.time));
      if (hit) setLegend(hit);
    });
    setLegend(bars[bars.length - 1] ?? null);

    // Optional Sub-Pane (MACD or RSI)
    let subChart: IChartApi | null = null;
    if (subInd !== 'none' && subRef.current) {
      const subEl = subRef.current;
      subChart = createChart(subEl, {
        width: subEl.clientWidth,
        height: 112,
        layout: {
          background: { type: ColorType.Solid, color: 'transparent' },
          textColor,
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 10,
        },
        grid: {
          vertLines: { color: borderColor, style: LineStyle.Dotted },
          horzLines: { color: borderColor, style: LineStyle.Dotted },
        },
        rightPriceScale: { borderColor },
        timeScale: { borderColor, visible: false },
      });

      if (subInd === 'macd') {
        const m = computeMACD(bars);
        const hist = subChart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false });
        hist.setData(
          m.hist.map((p) => ({
            time: p.t as Time,
            value: p.v,
            color: p.v >= 0 ? upColor : downColor,
          }))
        );
        const dif = subChart.addSeries(LineSeries, { color: '#f59e0b', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
        const dea = subChart.addSeries(LineSeries, { color: '#6366f1', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
        dif.setData(m.dif.map((p) => ({ time: p.t as Time, value: p.v })));
        dea.setData(m.dea.map((p) => ({ time: p.t as Time, value: p.v })));
      } else if (subInd === 'rsi') {
        const rsi = computeRSI(bars, 14);
        const rs = subChart.addSeries(LineSeries, { color: '#8b5cf6', lineWidth: 2, priceLineVisible: false });
        rs.setData(rsi.map((p) => ({ time: p.t as Time, value: p.v })));
        rs.createPriceLine({ price: 70, color: downColor, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
        rs.createPriceLine({ price: 30, color: upColor, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
      }
      subChart.timeScale().fitContent();
    }

    const ro = new ResizeObserver(() => {
      if (mainRef.current) chart.applyOptions({ width: mainRef.current.clientWidth });
      if (subChart && subRef.current) subChart.applyOptions({ width: subRef.current.clientWidth });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      subChart?.remove();
    };
  }, [
    bars,
    avgCost,
    hifoNextCost,
    analystTargetAvg,
    executions,
    showExecs,
    showVolume,
    showLongMA,
    showTargetLine,
    resolvedTheme,
    updown,
    privacy,
    klineRange,
    isIntraday,
    subInd,
    showBoll,
    customMainHeight,
  ]);

  return (
    <div>
      <div className="mb-2.5 space-y-1.5">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          <div className="inline-flex shrink-0 rounded-xl p-0.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            {(Object.keys(KLINE_RANGE_MAP) as KlineRange[]).map((rk) => (
              <button
                key={rk}
                type="button"
                onClick={() => setKlineRange(rk)}
                style={
                  klineRange === rk
                    ? { backgroundColor: 'var(--surface)', color: 'var(--text)' }
                    : { color: 'var(--text-muted)' }
                }
                className="rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                {KLINE_RANGE_MAP[rk].label}
              </button>
            ))}
          </div>

          {isIntraday && onToggleExtendedHours && (
            <button
              type="button"
              onClick={onToggleExtendedHours}
              style={
                extendedHours
                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                  : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)', border: '1px solid transparent' }
              }
              className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              盘前盘后
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowVolume(!showVolume)}
            style={
              showVolume
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)', border: '1px solid transparent' }
            }
            className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            成交量
          </button>

          <button
            type="button"
            onClick={() => setShowLongMA(!showLongMA)}
            style={
              showLongMA
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)', border: '1px solid transparent' }
            }
            className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            MA50/200
          </button>

          <button
            type="button"
            onClick={() => setShowBoll(!showBoll)}
            style={
              showBoll
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)', border: '1px solid transparent' }
            }
            className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            BOLL
          </button>

          {analystTargetAvg && analystTargetAvg > 0 && (
            <button
              type="button"
              onClick={() => setShowTargetLine(!showTargetLine)}
              style={
                showTargetLine
                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                  : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)', border: '1px solid transparent' }
              }
              className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              目标价线
            </button>
          )}

          {executions && executions.length > 0 && (
            <button
              type="button"
              onClick={() => setShowExecs(!showExecs)}
              style={
                showExecs
                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                  : { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)', border: '1px solid transparent' }
              }
              className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              买卖点 ({executions.length})
            </button>
          )}

          <div className="inline-flex shrink-0 rounded-xl p-0.5" style={{ backgroundColor: 'var(--surface-subtle)' }}>
            {(
              [
                ['none', '无副图'],
                ['macd', 'MACD'],
                ['rsi', 'RSI(14)'],
              ] as Array<[SubIndicator, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setSubInd(k)}
                style={
                  subInd === k
                    ? { backgroundColor: 'var(--surface)', color: 'var(--text)' }
                    : { color: 'var(--text-muted)' }
                }
                className="rounded-lg px-2 py-1 text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {legend && (
          <div className="num flex items-center gap-2.5 overflow-x-auto no-scrollbar whitespace-nowrap text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <span>开 {fmtPrice(legend.o)}</span>
            <span>高 {fmtPrice(legend.h)}</span>
            <span>低 {fmtPrice(legend.l)}</span>
            <span className="font-semibold" style={{ color: 'var(--text)' }}>
              收 {fmtPrice(legend.c)}
            </span>
            {legend.v > 0 && <span>量 {fmtCompactMoney(legend.v, false).replace(/^\$/, '')}</span>}
            <span className="text-[#f59e0b]">MA5</span>
            <span className="text-[#6366f1]">MA20</span>
            {showLongMA && (
              <>
                <span className="text-[#06b6d4]">MA50</span>
                <span className="text-[#ec4899]">MA200</span>
              </>
            )}
          </div>
        )}
      </div>

      {loading && bars.length === 0 ? (
        <div className="h-[365px] animate-pulse rounded-xl" style={{ backgroundColor: 'var(--surface-subtle)' }} />
      ) : bars.length === 0 ? (
        <div
          className="flex h-[280px] items-center justify-center rounded-xl text-xs"
          style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-muted)' }}
        >
          当前通道暂无历史 K 线数据（需启用 moomoo / Schwab 行情通道或在演示模式下查看）
        </div>
      ) : (
        <div className="space-y-2">
          <div ref={mainRef} className="w-full" />
          {subInd !== 'none' && (
            <div className="pt-1" style={{ borderTop: '1px solid var(--border)' }}>
              <div className="text-[10px] font-medium mb-1 uppercase" style={{ color: 'var(--text-muted)' }}>
                {subInd === 'macd' ? 'MACD (12, 26, 9)' : 'RSI (14)'}
              </div>
              <div ref={subRef} className="w-full" />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
