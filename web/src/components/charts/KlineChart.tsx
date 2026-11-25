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
import { directionColor, fmtCompactMoney, fmtPct, fmtPrice } from '../../utils/format';
import { computeBOLL, computeMACD, computeRSI, computeSMA } from '../../utils/indicators';

export const KLINE_RANGE_MAP: Record<KlineRange, { ktype: number; label: string }> = {
  day: { ktype: 2, label: '日K' },
  week: { ktype: 3, label: '周K' },
  '60m': { ktype: 8, label: '60分' },
  '5m': { ktype: 6, label: '5分' },
};

/**
 * Converts a resolved CSS color (hex or rgb/rgba) into an rgba() string with custom alpha.
 * Falls back cleanly to the original string if unparseable.
 */
function colorWithAlpha(rawColor: string, alpha: number): string {
  const c = rawColor.trim();
  if (c.startsWith('#')) {
    const hex = c.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  const rgbMatch = c.match(/rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/i);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${alpha})`;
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
    const readVar = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;

    const upColor = readVar('--market-up', 'rgb(34, 211, 154)');
    const downColor = readVar('--market-down', 'rgb(255, 92, 108)');
    const textColor = readVar('--text-muted', 'rgb(108, 115, 131)');
    const textSecondary = readVar('--text-secondary', 'rgb(163, 169, 182)');
    const borderColor = readVar('--border', 'rgba(255, 255, 255, 0.07)');
    const borderStrong = readVar('--border-strong', 'rgba(255, 255, 255, 0.14)');
    const surfaceRaised = readVar('--surface-raised', 'rgb(21, 24, 32)');
    const accentColor = readVar('--accent', 'rgb(139, 125, 255)');
    const warningColor = readVar('--status-warning', 'rgb(255, 178, 36)');
    const infoColor = readVar('--status-info', 'rgb(94, 176, 255)');
    const fontFamily = readVar('--font-num', 'Inter, system-ui, sans-serif');

    const ma5Color = warningColor;
    const ma20Color = accentColor;
    const ma50Color = infoColor;
    const ma200Color = colorWithAlpha(textSecondary, 0.85);
    const gridLineColor = colorWithAlpha(borderColor, 0.7);
    const crosshairColor = colorWithAlpha(borderStrong, 0.9);

    const isMobileViewport = typeof window !== 'undefined' && window.innerWidth <= 640;
    const mainHeight = isMobileViewport
      ? 268
      : customMainHeight
      ? Math.max(220, Math.min(680, customMainHeight))
      : 372;

    const chart: IChartApi = createChart(el, {
      width: el.clientWidth,
      height: mainHeight,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor,
        fontFamily,
        fontSize: 11,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: gridLineColor, style: LineStyle.Dashed },
      },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: {
          top: 0.06,
          bottom: showVolume ? 0.24 : 0.06,
        },
      },
      timeScale: {
        borderVisible: false,
        timeVisible: isIntraday,
        rightOffset: 3,
      },
      crosshair: {
        mode: 1,
        vertLine: {
          color: crosshairColor,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: surfaceRaised,
        },
        horzLine: {
          color: crosshairColor,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: surfaceRaised,
        },
      },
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
        scaleMargins: { top: 0.79, bottom: 0 },
      });
      volSeries.setData(
        bars.map((b) => ({
          time: b.t as Time,
          value: b.v || 0,
          color: colorWithAlpha(b.c >= b.o ? upColor : downColor, 0.26),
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
      const s5 = chart.addSeries(LineSeries, {
        color: ma5Color,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      s5.setData(ma5.map((p) => ({ time: p.t as Time, value: p.v })));
    }
    if (ma20.length > 0) {
      const s20 = chart.addSeries(LineSeries, {
        color: ma20Color,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      s20.setData(ma20.map((p) => ({ time: p.t as Time, value: p.v })));
    }

    // Optional MA50 & MA200 (Institutional Bull/Bear dividing lines)
    if (showLongMA) {
      const ma50 = computeSMA(bars, 50);
      const ma200 = computeSMA(bars, 200);
      if (ma50.length > 0) {
        const s50 = chart.addSeries(LineSeries, {
          color: ma50Color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        s50.setData(ma50.map((p) => ({ time: p.t as Time, value: p.v })));
      }
      if (ma200.length > 0) {
        const s200 = chart.addSeries(LineSeries, {
          color: ma200Color,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        s200.setData(ma200.map((p) => ({ time: p.t as Time, value: p.v })));
      }
    }

    // Optional BOLL(20, 2)
    if (showBoll) {
      const boll = computeBOLL(bars, 20, 2);
      if (boll.upper.length > 0) {
        const bollColor = colorWithAlpha(infoColor, 0.75);
        const upS = chart.addSeries(LineSeries, {
          color: bollColor,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const loS = chart.addSeries(LineSeries, {
          color: bollColor,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        upS.setData(boll.upper.map((p) => ({ time: p.t as Time, value: p.v })));
        loS.setData(boll.lower.map((p) => ({ time: p.t as Time, value: p.v })));
      }
    }

    // Private cost basis & HIFO next sell lot cost lines
    if (!privacy && avgCost && avgCost > 0) {
      candleSeries.createPriceLine({
        price: avgCost,
        color: infoColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: '均价成本',
      });
    }
    if (!privacy && hifoNextCost && hifoNextCost > 0 && (!avgCost || Math.abs(hifoNextCost - avgCost) > 0.05)) {
      candleSeries.createPriceLine({
        price: hifoNextCost,
        color: warningColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'HIFO首抵成本',
      });
    }
    if (showTargetLine && analystTargetAvg && analystTargetAvg > 0) {
      candleSeries.createPriceLine({
        price: analystTargetAvg,
        color: accentColor,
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
        height: 116,
        layout: {
          background: { type: ColorType.Solid, color: 'transparent' },
          textColor,
          fontFamily,
          fontSize: 10,
        },
        grid: {
          vertLines: { visible: false },
          horzLines: { color: gridLineColor, style: LineStyle.Dashed },
        },
        rightPriceScale: { borderVisible: false },
        timeScale: { borderVisible: false, visible: false },
      });

      if (subInd === 'macd') {
        const m = computeMACD(bars);
        const hist = subChart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false });
        hist.setData(
          m.hist.map((p) => ({
            time: p.t as Time,
            value: p.v,
            color: colorWithAlpha(p.v >= 0 ? upColor : downColor, 0.8),
          }))
        );
        const dif = subChart.addSeries(LineSeries, {
          color: ma5Color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const dea = subChart.addSeries(LineSeries, {
          color: ma20Color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        dif.setData(m.dif.map((p) => ({ time: p.t as Time, value: p.v })));
        dea.setData(m.dea.map((p) => ({ time: p.t as Time, value: p.v })));
      } else if (subInd === 'rsi') {
        const rsi = computeRSI(bars, 14);
        const rs = subChart.addSeries(LineSeries, {
          color: accentColor,
          lineWidth: 2,
          priceLineVisible: false,
        });
        rs.setData(rsi.map((p) => ({ time: p.t as Time, value: p.v })));
        rs.createPriceLine({
          price: 70,
          color: colorWithAlpha(downColor, 0.65),
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: '',
        });
        rs.createPriceLine({
          price: 30,
          color: colorWithAlpha(upColor, 0.65),
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: '',
        });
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

  const chipStyle = (active: boolean): React.CSSProperties =>
    active
      ? {
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--accent)',
          boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 38%, transparent)',
        }
      : {
          backgroundColor: 'var(--surface-subtle)',
          color: 'var(--text-secondary)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        };

  const barChgPct = legend && legend.o > 0 ? ((legend.c - legend.o) / legend.o) * 100 : null;

  return (
    <div className="space-y-3">
      {/* Robinhood-style pill timeframe + indicator controls */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 overflow-x-auto no-scrollbar pb-0.5">
          <div className="flex items-center gap-2 shrink-0">
            {/* Primary Timeframe Segmented Pill */}
            <div
              className="inline-flex shrink-0 items-center rounded-full p-[3px] gap-[2px]"
              style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              {(Object.keys(KLINE_RANGE_MAP) as KlineRange[]).map((rk) => {
                const active = klineRange === rk;
                return (
                  <button
                    key={rk}
                    type="button"
                    onClick={() => setKlineRange(rk)}
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--surface-raised)',
                            color: 'var(--text)',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.2), inset 0 0 0 1px var(--border-strong)',
                          }
                        : { color: 'var(--text-muted)' }
                    }
                    className="press h-8 rounded-full px-3.5 text-[12.5px] font-semibold whitespace-nowrap cursor-pointer transition-colors hover:text-[var(--text)]"
                  >
                    {KLINE_RANGE_MAP[rk].label}
                  </button>
                );
              })}
            </div>

            {isIntraday && onToggleExtendedHours && (
              <button
                type="button"
                onClick={onToggleExtendedHours}
                style={chipStyle(extendedHours)}
                className="press shrink-0 inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                {extendedHours && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
                盘前盘后
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowVolume(!showVolume)}
              style={chipStyle(showVolume)}
              className="press shrink-0 inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-xs font-semibold whitespace-nowrap cursor-pointer"
            >
              {showVolume && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
              成交量
            </button>

            <button
              type="button"
              onClick={() => setShowLongMA(!showLongMA)}
              style={chipStyle(showLongMA)}
              className="press shrink-0 inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-xs font-semibold whitespace-nowrap cursor-pointer"
            >
              {showLongMA && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
              MA50/200
            </button>

            <button
              type="button"
              onClick={() => setShowBoll(!showBoll)}
              style={chipStyle(showBoll)}
              className="press shrink-0 inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-xs font-semibold whitespace-nowrap cursor-pointer"
            >
              {showBoll && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
              BOLL
            </button>

            {analystTargetAvg && analystTargetAvg > 0 && (
              <button
                type="button"
                onClick={() => setShowTargetLine(!showTargetLine)}
                style={chipStyle(showTargetLine)}
                className="press shrink-0 inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                {showTargetLine && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
                目标价线
              </button>
            )}

            {executions && executions.length > 0 && (
              <button
                type="button"
                onClick={() => setShowExecs(!showExecs)}
                style={chipStyle(showExecs)}
                className="press shrink-0 inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                {showExecs && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
                买卖点 ({executions.length})
              </button>
            )}
          </div>

          {/* Sub-Indicator Segmented Pill */}
          <div
            className="inline-flex shrink-0 items-center rounded-full p-[3px] gap-[2px]"
            style={{ backgroundColor: 'var(--surface-inset)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            {(
              [
                ['none', '无副图'],
                ['macd', 'MACD'],
                ['rsi', 'RSI(14)'],
              ] as Array<[SubIndicator, string]>
            ).map(([k, lbl]) => {
              const active = subInd === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSubInd(k)}
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--surface-raised)',
                          color: 'var(--text)',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.2), inset 0 0 0 1px var(--border-strong)',
                        }
                      : { color: 'var(--text-muted)' }
                  }
                  className="press h-8 rounded-full px-3 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors hover:text-[var(--text)]"
                >
                  {lbl}
                </button>
              );
            })}
          </div>
        </div>

        {/* Live Crosshair OHLCV + Moving Average Readout Bar */}
        {legend && (
          <div
            className="num flex items-center justify-between gap-3 overflow-x-auto no-scrollbar whitespace-nowrap rounded-xl px-3 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
          >
            <div className="flex items-center gap-3">
              <span>
                <span style={{ color: 'var(--text-muted)' }}>开 </span>
                <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                  {fmtPrice(legend.o)}
                </strong>
              </span>
              <span>
                <span style={{ color: 'var(--text-muted)' }}>高 </span>
                <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                  {fmtPrice(legend.h)}
                </strong>
              </span>
              <span>
                <span style={{ color: 'var(--text-muted)' }}>低 </span>
                <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                  {fmtPrice(legend.l)}
                </strong>
              </span>
              <span>
                <span style={{ color: 'var(--text-muted)' }}>收 </span>
                <strong className="font-semibold" style={{ color: directionColor(barChgPct) }}>
                  {fmtPrice(legend.c)}
                </strong>
              </span>
              {barChgPct !== null && (
                <span className="font-semibold" style={{ color: directionColor(barChgPct) }}>
                  {fmtPct(barChgPct)}
                </span>
              )}
              {legend.v > 0 && (
                <span>
                  <span style={{ color: 'var(--text-muted)' }}>量 </span>
                  <strong className="font-semibold" style={{ color: 'var(--text)' }}>
                    {fmtCompactMoney(legend.v, false).replace(/^\$/, '')}
                  </strong>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2.5 text-[11px] font-semibold">
              <span className="inline-flex items-center gap-1" style={{ color: 'var(--status-warning)' }}>
                <span className="h-1.5 w-1.5 rounded-full bg-current" />
                MA5
              </span>
              <span className="inline-flex items-center gap-1" style={{ color: 'var(--accent)' }}>
                <span className="h-1.5 w-1.5 rounded-full bg-current" />
                MA20
              </span>
              {showLongMA && (
                <>
                  <span className="inline-flex items-center gap-1" style={{ color: 'var(--status-info)' }}>
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    MA50
                  </span>
                  <span className="inline-flex items-center gap-1" style={{ color: 'var(--text-secondary)' }}>
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    MA200
                  </span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {loading && bars.length === 0 ? (
        <div
          className="h-[280px] sm:h-[372px] animate-pulse rounded-2xl"
          style={{ backgroundColor: 'var(--surface-subtle)' }}
        />
      ) : bars.length === 0 ? (
        <div
          className="flex h-[260px] sm:h-[300px] items-center justify-center rounded-2xl px-4 text-center text-[13px]"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            color: 'var(--text-muted)',
            boxShadow: 'inset 0 0 0 1px var(--border)',
          }}
        >
          当前通道暂无历史 K 线数据（需启用 moomoo / Schwab 行情通道或在演示模式下查看）
        </div>
      ) : (
        <div className="space-y-3">
          <div ref={mainRef} className="w-full" />
          {subInd !== 'none' && (
            <div
              className="rounded-2xl px-2 pt-2 pb-1"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="eyebrow px-2 mb-1">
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
