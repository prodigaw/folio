import type { Chart, DeepPartial, Styles } from 'klinecharts';
import type { KlineBar } from '../../types/api';
import type { KlineCandleStyle, KlineChartSettings, KlineCompareSymbol, KlineIndicatorParams, KlineRange, SubIndicator } from '../../context/PreferencesContext';
import type { CompareExtendData } from './klineExtensions';
import { fmtCompactNumber, fmtPrice } from '../../utils/format';
import { colorWithAlpha, type NovaChartPalette } from '../../utils/themeTokens';
import { CANDLE_PANE_ID, SUB_PANE_2_ID, SUB_PANE_ID, VOL_PANE_ID, fmtBarTimestamp } from './klineUtils';

export interface BuildKlineStylesParams {
  palette: NovaChartPalette;
  isTimeShare: boolean;
  klineStyle: KlineCandleStyle;
  latestClose: number;
  prevClose?: number | null;
  fixedYAxisWidth: number;
  getRange: () => KlineRange;
  getTimezone: () => string;
}

export function buildKlineChartStyles({
  palette,
  isTimeShare,
  klineStyle,
  latestClose,
  prevClose,
  fixedYAxisWidth,
  getRange,
  getTimezone,
}: BuildKlineStylesParams): DeepPartial<Styles> {
    const p = palette;
    const resolvedCandleType = isTimeShare ? 'area' : klineStyle;
    const areaLineColor = isTimeShare
      ? latestClose >= (prevClose ?? latestClose)
        ? p.upColor
        : p.downColor
      : p.accentColor;
    const reducedMotion =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;

    return {
      grid: {
        show: true,
        horizontal: { show: true, size: 1, color: p.gridColor, style: 'solid' },
        vertical: { show: true, size: 1, color: p.gridColor, style: 'solid' },
      },
      candle: {
        type: resolvedCandleType,
        bar: {
          compareRule: 'current_open',
          upColor: p.upColor,
          downColor: p.downColor,
          noChangeColor: p.textMuted,
          upBorderColor: p.upColor,
          downBorderColor: p.downColor,
          noChangeBorderColor: p.textMuted,
          upWickColor: p.upColor,
          downWickColor: p.downColor,
          noChangeWickColor: p.textMuted,
        },
        area: {
          lineSize: 1.8,
          lineColor: areaLineColor,
          value: 'close',
          smooth: false,
          backgroundColor: [
            { offset: 0, color: colorWithAlpha(areaLineColor, 0.02) },
            { offset: 1, color: colorWithAlpha(areaLineColor, p.isDark ? 0.24 : 0.18) },
          ],
          point: {
            show: true,
            color: areaLineColor,
            radius: 3.5,
            rippleColor: colorWithAlpha(areaLineColor, 0.28),
            rippleRadius: 7,
            animation: !reducedMotion,
            animationDuration: 1200,
          },
        },
        priceMark: {
          show: true,
          high: { show: !isTimeShare, color: p.textSecondary, textSize: 10, textFamily: p.fontFamily },
          low: { show: !isTimeShare, color: p.textSecondary, textSize: 10, textFamily: p.fontFamily },
          last: {
            show: true,
            upColor: p.upColor,
            downColor: p.downColor,
            noChangeColor: p.textMuted,
            line: { show: true, style: 'dashed', dashedValue: [4, 4], size: 1 },
            text: {
              show: true,
              size: 10.5,
              paddingLeft: 5,
              paddingTop: 2,
              paddingRight: 5,
              paddingBottom: 2,
              color: p.lastBadgeText,
              family: p.fontFamily,
              weight: 700,
              borderRadius: 3,
            },
          },
        },
        // Floating detail card on crosshair hover (enriched with Δ$ & Amplitude%)
        tooltip: {
          showRule: 'follow_cross',
          showType: 'rect',
          offsetLeft: 8,
          offsetTop: 24,
          rect: {
            position: 'pointer',
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 6,
            paddingBottom: 6,
            offsetLeft: 10,
            offsetTop: 22,
            offsetRight: 10,
            offsetBottom: 8,
            borderRadius: 8,
            borderSize: 1,
            borderColor: p.borderStrong,
            color: colorWithAlpha(p.surfaceRaised, p.isDark ? 0.94 : 0.96),
          },
          title: { show: false, template: '' },
          legend: {
            size: 11,
            family: p.fontFamily,
            weight: 600,
            color: p.textColor,
            marginLeft: 0,
            marginTop: 2.5,
            marginRight: 0,
            marginBottom: 2.5,
            defaultValue: '—',
            template: ({ prev, current }) => {
              if (!current) return [];
              const refPrev = prev?.close ?? current.open;
              const chgAmt = current.close - refPrev;
              const chgPct = refPrev > 0 ? (chgAmt / refPrev) * 100 : 0;
              const ampPct = refPrev > 0 ? ((current.high - current.low) / refPrev) * 100 : 0;
              const chgColor = chgAmt >= 0 ? p.upColor : p.downColor;
              const chgSign = chgAmt >= 0 ? '+' : '';
              return [
                {
                  title: { text: '时间 ', color: p.textMuted },
                  value: {
                    text: fmtBarTimestamp(current.timestamp, getRange(), getTimezone()),
                    color: p.textColor,
                  },
                },
                {
                  title: { text: '开盘 ', color: p.textMuted },
                  value: { text: fmtPrice(current.open), color: p.textColor },
                },
                {
                  title: { text: '最高 ', color: p.textMuted },
                  value: { text: fmtPrice(current.high), color: p.upColor },
                },
                {
                  title: { text: '最低 ', color: p.textMuted },
                  value: { text: fmtPrice(current.low), color: p.downColor },
                },
                {
                  title: { text: '收盘 ', color: p.textMuted },
                  value: { text: fmtPrice(current.close), color: chgColor },
                },
                {
                  title: { text: '涨跌 ', color: p.textMuted },
                  value: {
                    text: `${chgSign}${chgAmt.toFixed(2)} (${chgSign}${chgPct.toFixed(2)}%)`,
                    color: chgColor,
                  },
                },
                {
                  title: { text: '振幅 ', color: p.textMuted },
                  value: { text: `${ampPct.toFixed(2)}%`, color: p.textSecondary },
                },
                {
                  title: { text: '成交 ', color: p.textMuted },
                  value: {
                    text: current.volume ? fmtCompactNumber(current.volume) : '—',
                    color: p.textSecondary,
                  },
                },
              ];
            },
          },
        },
      },
      indicator: {
        ohlc: { upColor: p.upColor, downColor: p.downColor, noChangeColor: p.textMuted },
        bars: [
          {
            style: 'fill',
            borderStyle: 'solid',
            borderSize: 1,
            borderDashedValue: [2, 2],
            upColor: colorWithAlpha(p.upColor, 0.8),
            downColor: colorWithAlpha(p.downColor, 0.8),
            noChangeColor: colorWithAlpha(p.textMuted, 0.45),
          },
        ],
        lines: [
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ma5Color },
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ma20Color },
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ma50Color },
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ma120Color },
          { style: 'solid', smooth: false, size: 1.3, dashedValue: [2, 2], color: p.ema12Color },
        ],
        tooltip: {
          showRule: 'always',
          showType: 'standard',
          offsetLeft: 6,
          offsetTop: 4,
          title: { show: true, showName: true, showParams: true, color: p.textMuted, size: 10.5, family: p.fontFamily },
          legend: { size: 10.5, family: p.fontFamily, weight: 600, color: p.textSecondary, defaultValue: '—' },
        },
      },
      xAxis: {
        show: true,
        axisLine: { show: true, color: p.axisBorderColor, size: 1 },
        tickLine: { show: true, size: 1, length: 3, color: p.axisBorderColor },
        tickText: { show: true, color: p.textMuted, size: 10.5, family: p.fontFamily },
      },
      yAxis: {
        show: true,
        size: fixedYAxisWidth,
        axisLine: { show: true, color: p.axisBorderColor, size: 1 },
        tickLine: { show: true, size: 1, length: 3, color: p.axisBorderColor },
        tickText: { show: true, color: p.textMuted, size: 10.5, family: p.fontFamily },
      },
      separator: {
        size: 1,
        color: p.sepColor,
        fill: true,
        activeBackgroundColor: colorWithAlpha(p.accentColor, 0.2),
      },
      crosshair: {
        show: true,
        horizontal: {
          show: true,
          line: { show: true, style: 'dashed', dashedValue: [4, 4], size: 1, color: p.crosshairLine },
          text: {
            show: true,
            size: 10.5,
            family: p.fontFamily,
            weight: 600,
            color: p.crosshairBadgeText,
            backgroundColor: p.crosshairBadgeBg,
            borderColor: p.crosshairBadgeBorder,
            borderSize: 1,
            borderRadius: 4,
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 2,
            paddingBottom: 2,
          },
        },
        vertical: {
          show: true,
          line: { show: true, style: 'dashed', dashedValue: [4, 4], size: 1, color: p.crosshairLine },
          text: {
            show: true,
            size: 10.5,
            family: p.fontFamily,
            weight: 600,
            color: p.crosshairBadgeText,
            backgroundColor: p.crosshairBadgeBg,
            borderColor: p.crosshairBadgeBorder,
            borderSize: 1,
            borderRadius: 4,
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 2,
            paddingBottom: 2,
          },
        },
      },
      overlay: {
        line: { style: 'solid', smooth: false, color: p.infoColor, size: 1.4, dashedValue: [4, 3] },
        point: {
          color: p.infoColor,
          borderColor: colorWithAlpha(p.infoColor, 0.35),
          borderSize: 2,
          radius: 4,
          activeColor: p.accentColor,
          activeBorderColor: colorWithAlpha(p.accentColor, 0.35),
          activeBorderSize: 2,
          activeRadius: 5,
        },
        text: {
          color: p.textColor,
          backgroundColor: colorWithAlpha(p.surfaceRaised, 0.92),
          borderColor: p.infoColor,
          borderSize: 1,
          borderRadius: 4,
          size: 10.5,
          family: p.fontFamily,
        },
      },
    };
}

export function applyKlineSubIndicator(
  chart: Chart,
  paneId: string,
  ind: SubIndicator,
  height: number,
  minHeight: number,
  palette: NovaChartPalette,
  klineParams: KlineIndicatorParams
): void {
    const p = palette;
    const guideColor = p.isDark ? 'rgba(163, 169, 182, 0.36)' : 'rgba(74, 81, 98, 0.34)';
    const bandFill = p.isDark ? 'rgba(139, 125, 255, 0.055)' : 'rgba(91, 77, 255, 0.045)';

    if (ind === 'macd') {
      chart.createIndicator(
        {
          name: 'MACD',
          paneId,
          calcParams: [...klineParams.macd],
          styles: {
            lines: [
              { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.warningColor },
              { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.accentColor },
            ],
          },
        },
        false
      );
    } else if (ind === 'rsi') {
      chart.createIndicator(
        {
          name: 'FOLIO_RSI',
          paneId,
          calcParams: [klineParams.rsi],
          extendData: { guideColor, bandFill },
          styles: {
            lines: [{ style: 'solid', smooth: false, size: 1.5, dashedValue: [2, 2], color: p.accentColor }],
          },
        },
        false
      );
    } else if (ind === 'kdj') {
      chart.createIndicator(
        {
          name: 'FOLIO_KDJ',
          paneId,
          calcParams: [...klineParams.kdj],
          extendData: { guideColor, bandFill },
          styles: {
            lines: [
              { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.warningColor },
              { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.infoColor },
              { style: 'solid', smooth: false, size: 1.2, dashedValue: [2, 2], color: p.accentColor },
            ],
          },
        },
        false
      );
    } else if (ind === 'atr') {
      chart.createIndicator(
        {
          name: 'ATR',
          paneId,
          calcParams: [klineParams.atr],
          styles: {
            lines: [{ style: 'solid', smooth: false, size: 1.5, dashedValue: [2, 2], color: p.atrColor }],
          },
        },
        false
      );
    }
    chart.setPaneOptions({ id: paneId, height, minHeight, dragEnabled: true });
}

export interface SyncKlineIndicatorsParams {
  chart: Chart;
  palette: NovaChartPalette;
  klineSettings: KlineChartSettings;
  klineParams: KlineIndicatorParams;
  isIntraday: boolean;
  isTimeShare: boolean;
  activeCompareSymbol: KlineCompareSymbol | '';
  compareBars?: KlineBar[];
  volPaneH: number;
  subInd: SubIndicator;
  subPaneH: number;
  effectiveSubInd2: SubIndicator;
  subPane2H: number;
}

export function syncKlineIndicators({
  chart,
  palette,
  klineSettings,
  klineParams,
  isIntraday,
  isTimeShare,
  activeCompareSymbol,
  compareBars,
  volPaneH,
  subInd,
  subPaneH,
  effectiveSubInd2,
  subPane2H,
}: SyncKlineIndicatorsParams): void {
    const p = palette;

    chart.removeIndicator({ paneId: CANDLE_PANE_ID });
    chart.removeIndicator({ paneId: VOL_PANE_ID });
    chart.removeIndicator({ paneId: SUB_PANE_ID });
    chart.removeIndicator({ paneId: SUB_PANE_2_ID });

    // Main pane: Moving Averages (hidden on Time-sharing to keep intraday curve clean)
    if (!isTimeShare) {
      const maSpecs: Array<{ on: boolean; period: number; color: string }> = [
        { on: klineSettings.ma5, period: klineParams.ma[0], color: p.ma5Color },
        { on: klineSettings.ma10, period: klineParams.ma[1], color: p.ma10Color },
        { on: klineSettings.ma20, period: klineParams.ma[2], color: p.ma20Color },
        { on: klineSettings.ma50, period: klineParams.ma[3], color: p.ma50Color },
        { on: klineSettings.ma120, period: klineParams.ma[4], color: p.ma120Color },
        { on: klineSettings.ma200, period: klineParams.ma[5], color: p.ma200Color },
      ];
      const activeMa = maSpecs.filter((m) => m.on);
      if (activeMa.length > 0) {
        chart.createIndicator(
          {
            name: 'MA',
            paneId: CANDLE_PANE_ID,
            calcParams: activeMa.map((m) => m.period),
            styles: {
              lines: activeMa.map((m) => ({
                style: 'solid' as const,
                smooth: false,
                size: m.period >= 200 ? 1.8 : 1.35,
                dashedValue: [2, 2],
                color: m.color,
              })),
            },
          },
          true
        );
      }

      const emaSpecs: Array<{ on: boolean; period: number; color: string }> = [
        { on: klineSettings.ema12, period: klineParams.ema[0], color: p.ema12Color },
        { on: klineSettings.ema26, period: klineParams.ema[1], color: p.ema26Color },
      ];
      const activeEma = emaSpecs.filter((e) => e.on);
      if (activeEma.length > 0) {
        chart.createIndicator(
          {
            name: 'EMA',
            paneId: CANDLE_PANE_ID,
            calcParams: activeEma.map((e) => e.period),
            styles: {
              lines: activeEma.map((e) => ({
                style: 'solid' as const,
                smooth: false,
                size: 1.2,
                dashedValue: [2, 2],
                color: e.color,
              })),
            },
          },
          true
        );
      }

      if (klineSettings.boll) {
        chart.createIndicator(
          {
            name: 'BOLL',
            paneId: CANDLE_PANE_ID,
            calcParams: [...klineParams.boll],
            styles: {
              lines: [
                { style: 'dashed', smooth: false, size: 1.1, dashedValue: [4, 3], color: colorWithAlpha(p.bollColor, 0.8) },
                { style: 'dashed', smooth: false, size: 1, dashedValue: [2, 3], color: colorWithAlpha(p.bollColor, 0.45) },
                { style: 'dashed', smooth: false, size: 1.1, dashedValue: [4, 3], color: colorWithAlpha(p.bollColor, 0.8) },
              ],
            },
          },
          true
        );
      }
    }

    // VWAP: strictly follows user's indicator toggle (keeps 分时 Y-axis uncluttered unless explicitly enabled)
    if (klineSettings.vwap) {
      chart.createIndicator(
        {
          name: 'VWAP',
          paneId: CANDLE_PANE_ID,
          extendData: isIntraday,
          styles: {
            lines: [
              {
                style: isTimeShare ? 'solid' : 'dashed',
                smooth: false,
                size: isTimeShare ? 1.3 : 1.2,
                dashedValue: [2, 3],
                color: p.vwapColor,
              },
            ],
          },
        },
        true
      );
    }

    // Main pane: Optional Benchmark Overlay Comparison (SPY / QQQ)
    if (activeCompareSymbol && compareBars && compareBars.length > 1) {
      const cmpExt: CompareExtendData = {
        symbol: activeCompareSymbol,
        bars: compareBars,
        color: p.compareColor,
      };
      chart.createIndicator(
        {
          name: 'FOLIO_COMPARE',
          paneId: CANDLE_PANE_ID,
          extendData: cmpExt,
          styles: {
            lines: [{ style: 'solid', smooth: false, size: 1.5, dashedValue: [2, 2], color: p.compareColor }],
          },
        },
        true
      );
    }

    // Dedicated Volume Pane
    if (klineSettings.volume) {
      chart.createIndicator(
        {
          name: 'VOL',
          paneId: VOL_PANE_ID,
          calcParams: [5, 10],
          styles: {
            bars: [
              {
                style: 'fill',
                borderStyle: 'solid',
                borderSize: 1,
                borderDashedValue: [2, 2],
                upColor: colorWithAlpha(p.upColor, p.isDark ? 0.5 : 0.46),
                downColor: colorWithAlpha(p.downColor, p.isDark ? 0.5 : 0.46),
                noChangeColor: colorWithAlpha(p.textMuted, 0.35),
              },
            ],
            lines: [
              { style: 'solid', smooth: false, size: 1.1, dashedValue: [2, 2], color: colorWithAlpha(p.ma5Color, 0.88) },
              { style: 'solid', smooth: false, size: 1.1, dashedValue: [2, 2], color: colorWithAlpha(p.ma10Color, 0.88) },
            ],
          },
        },
        false
      );
      chart.setPaneOptions({ id: VOL_PANE_ID, height: volPaneH, minHeight: 54, dragEnabled: true });
    }

    // Sub-Pane 1
    if (subInd !== 'none') {
      applyKlineSubIndicator(chart, SUB_PANE_ID, subInd, subPaneH, 70, palette, klineParams);
    }

    // Sub-Pane 2 (optional dual sub-pane)
    if (effectiveSubInd2 !== 'none') {
      applyKlineSubIndicator(chart, SUB_PANE_2_ID, effectiveSubInd2, subPane2H, 68, palette, klineParams);
    }

    chart.resize();
}
