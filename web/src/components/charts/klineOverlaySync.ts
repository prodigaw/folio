import type { Chart } from 'klinecharts';
import type { AlertRule, KlineBar, SymbolExecutionsResponse, TradeOrder } from '../../types/api';
import type { KlineChartSettings } from '../../context/PreferencesContext';
import { fmtPrice } from '../../utils/format';
import { colorWithAlpha, type NovaChartPalette } from '../../utils/themeTokens';
import {
  aggregateExecutionsByBar,
  computeSessionBands,
  findNearestBarIndex,
  type CostLineExtendData,
  type EventMarkerExtendData,
  type ExecMarkerExtendData,
  type SessionBandExtendData,
} from './klineExtensions';
import {
  CANDLE_PANE_ID,
  EVENT_OVERLAY_GROUP,
  EXEC_OVERLAY_GROUP,
  REF_OVERLAY_GROUP,
  SESSION_OVERLAY_GROUP,
  fmtSignedPct,
  type KlineCorporateEvent,
} from './klineUtils';

export interface SyncKlineOverlaysParams {
  chart: Chart;
  palette: NovaChartPalette;
  bars: KlineBar[];
  isIntraday: boolean;
  isTimeShare: boolean;
  extendedHours?: boolean;
  prevClose?: number | null;
  avgCost?: number | null;
  hifoNextCost?: number | null;
  analystTargetAvg?: number | null;
  executions?: SymbolExecutionsResponse['markers'];
  activeOrders?: TradeOrder[];
  priceAlerts?: AlertRule[];
  corporateEvents?: KlineCorporateEvent[];
  privacy?: boolean;
  klineSettings: KlineChartSettings;
}

export function syncKlineChartOverlays({
  chart,
  palette,
  bars,
  isIntraday,
  isTimeShare,
  extendedHours,
  prevClose,
  avgCost,
  hifoNextCost,
  analystTargetAvg,
  executions,
  activeOrders,
  priceAlerts,
  corporateEvents,
  privacy,
  klineSettings,
}: SyncKlineOverlaysParams): void {
    const p = palette;
    chart.removeOverlay({ groupId: REF_OVERLAY_GROUP });
    chart.removeOverlay({ groupId: EXEC_OVERLAY_GROUP });
    chart.removeOverlay({ groupId: EVENT_OVERLAY_GROUP });
    chart.removeOverlay({ groupId: SESSION_OVERLAY_GROUP });

    const refPrice = bars[bars.length - 1]?.c ?? 0;
    const refOverlays: Array<{
      name: string;
      paneId: string;
      groupId: string;
      lock: boolean;
      points: Array<{ value: number }>;
      extendData: CostLineExtendData;
    }> = [];

    // Time-sharing: optional yesterday's close reference line (controlled via indicator modal)
    if (isTimeShare && klineSettings.prevCloseLine && prevClose && prevClose > 0) {
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: prevClose }],
        extendData: {
          label: '昨收',
          priceText: fmtPrice(prevClose),
          color: p.textMuted,
          textColor: p.lastBadgeText,
          labelBg: colorWithAlpha(p.surfaceRaised, 0.9),
          labelBorder: p.borderStrong,
          dashedValue: [3, 3],
          kind: 'prev_close',
        },
      });
    }

    // Avg Cost line with relative % distance
    if (klineSettings.avgCost && !privacy && avgCost && avgCost > 0) {
      const deltaText = refPrice > 0 ? fmtSignedPct(((refPrice - avgCost) / avgCost) * 100) : undefined;
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: avgCost }],
        extendData: {
          label: '均价成本',
          priceText: fmtPrice(avgCost),
          deltaText,
          color: p.avgCostColor,
          textColor: p.avgCostText,
          labelBg: p.avgCostLabelBg,
          labelBorder: p.avgCostLabelBorder,
          dashedValue: [5, 4],
          kind: 'cost',
        },
      });
    }

    // HIFO Next Lot Cost line
    if (
      klineSettings.hifoCost &&
      !privacy &&
      hifoNextCost &&
      hifoNextCost > 0 &&
      (!klineSettings.avgCost || !avgCost || Math.abs(hifoNextCost - avgCost) > 0.05)
    ) {
      const deltaText = refPrice > 0 ? fmtSignedPct(((refPrice - hifoNextCost) / hifoNextCost) * 100) : undefined;
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: hifoNextCost }],
        extendData: {
          label: 'HIFO首抵',
          priceText: fmtPrice(hifoNextCost),
          deltaText,
          color: p.hifoCostColor,
          textColor: p.hifoCostText,
          labelBg: p.hifoCostLabelBg,
          labelBorder: p.hifoCostLabelBorder,
          dashedValue: [2, 3],
          kind: 'cost',
        },
      });
    }

    // Analyst Consensus Target line with upside/downside %
    if (klineSettings.targetLine && analystTargetAvg && analystTargetAvg > 0) {
      const deltaText = refPrice > 0 ? fmtSignedPct(((analystTargetAvg - refPrice) / refPrice) * 100) : undefined;
      refOverlays.push({
        name: 'folioCostLine',
        paneId: CANDLE_PANE_ID,
        groupId: REF_OVERLAY_GROUP,
        lock: true,
        points: [{ value: analystTargetAvg }],
        extendData: {
          label: '一致目标',
          priceText: fmtPrice(analystTargetAvg),
          deltaText,
          color: p.targetColor,
          textColor: p.targetText,
          labelBg: p.targetLabelBg,
          labelBorder: p.targetLabelBorder,
          dashedValue: [5, 4],
          kind: 'target',
        },
      });
    }

    // Active Limit / Stop Orders on this symbol
    if (klineSettings.orders && !privacy && activeOrders && activeOrders.length > 0) {
      for (const ord of activeOrders.slice(0, 6)) {
        const ordPx = ord.price && ord.price > 0 ? ord.price : ord.stop_price && ord.stop_price > 0 ? ord.stop_price : 0;
        if (ordPx <= 0) continue;
        const isBuy = ord.side === 'BUY';
        const clr = isBuy ? p.upColor : p.downColor;
        const kindLabel = ord.order_type === 'STOP' || ord.order_type === 'STOP_LIMIT' ? '止损' : '限价';
        const qtyTag = ord.quantity > 0 ? ` · ${ord.quantity}股` : '';
        refOverlays.push({
          name: 'folioCostLine',
          paneId: CANDLE_PANE_ID,
          groupId: REF_OVERLAY_GROUP,
          lock: true,
          points: [{ value: ordPx }],
          extendData: {
            label: `${isBuy ? '买' : '卖'}${kindLabel}${qtyTag}`,
            priceText: fmtPrice(ordPx),
            color: clr,
            textColor: isBuy ? p.lastBadgeText : p.downBadgeText,
            labelBg: colorWithAlpha(clr, p.isDark ? 0.16 : 0.1),
            labelBorder: colorWithAlpha(clr, 0.45),
            dashedValue: [6, 3],
            kind: 'order',
          },
        });
      }
    }

    // Enabled Price Alerts on this symbol
    if (klineSettings.alerts && priceAlerts && priceAlerts.length > 0) {
      for (const al of priceAlerts.slice(0, 6)) {
        if (!al.enabled || al.threshold <= 0) continue;
        const arrow = al.kind === 'PRICE_BELOW' ? '≤' : '≥';
        refOverlays.push({
          name: 'folioCostLine',
          paneId: CANDLE_PANE_ID,
          groupId: REF_OVERLAY_GROUP,
          lock: true,
          points: [{ value: al.threshold }],
          extendData: {
            label: `预警 ${arrow}`,
            priceText: fmtPrice(al.threshold),
            color: p.warningColor,
            textColor: p.hifoCostText,
            labelBg: p.hifoCostLabelBg,
            labelBorder: p.hifoCostLabelBorder,
            dashedValue: [3, 3],
            kind: 'alert',
          },
        });
      }
    }

    if (refOverlays.length > 0) {
      chart.createOverlay(refOverlays);
    }

    // Aggregated Execution BUY / SELL markers (O(M log N) + deduplicated per candlestick)
    if (klineSettings.executions && !privacy && executions && executions.length > 0) {
      const grouped = aggregateExecutionsByBar(bars, executions);
      if (grouped.length > 0) {
        const execOverlays = grouped.map((g) => ({
          name: 'folioExecMarker',
          paneId: CANDLE_PANE_ID,
          groupId: EXEC_OVERLAY_GROUP,
          lock: true,
          points: [{ timestamp: g.barTime * 1000, value: g.anchorPrice }],
          extendData: {
            side: g.side,
            text: g.text,
            color: g.side === 'BUY' ? p.upColor : p.downColor,
            textColor: g.side === 'BUY' ? p.lastBadgeText : p.downBadgeText,
            count: g.count,
            avgPrice: g.avgPrice,
            totalQty: g.totalQty,
          } satisfies ExecMarkerExtendData,
        }));
        chart.createOverlay(execOverlays);
      }
    }

    // Corporate Action Event Markers (Earnings / Ex-Dividend / Split) on daily/weekly/monthly charts
    if (
      klineSettings.events &&
      !isIntraday &&
      corporateEvents &&
      corporateEvents.length > 0
    ) {
      const firstT = bars[0].t - 7 * 86400;
      const lastT = bars[bars.length - 1].t + 7 * 86400;
      const seenEventKeys = new Set<string>();
      const eventOverlays: Array<{
        name: string;
        paneId: string;
        groupId: string;
        lock: boolean;
        points: Array<{ timestamp: number; value: number }>;
        extendData: EventMarkerExtendData;
      }> = [];

      for (const ev of corporateEvents) {
        const parsedMs = Date.parse(`${ev.date}T16:00:00Z`);
        if (!Number.isFinite(parsedMs)) continue;
        const sec = Math.floor(parsedMs / 1000);
        if (sec < firstT || sec > lastT) continue;
        const idx = findNearestBarIndex(bars, sec);
        if (idx < 0) continue;
        const dedupeKey = `${idx}:${ev.kind}`;
        if (seenEventKeys.has(dedupeKey)) continue;
        seenEventKeys.add(dedupeKey);

        const bar = bars[idx];
        const badge = ev.kind === 'earnings' ? 'E' : ev.kind === 'dividend' ? 'D' : 'S';
        const color =
          ev.kind === 'earnings'
            ? p.accentColor
            : ev.kind === 'dividend'
            ? p.infoColor
            : p.warningColor;
        eventOverlays.push({
          name: 'folioEventMarker',
          paneId: CANDLE_PANE_ID,
          groupId: EVENT_OVERLAY_GROUP,
          lock: true,
          points: [{ timestamp: bar.t * 1000, value: bar.l }],
          extendData: {
            kind: ev.kind,
            badge,
            label: ev.label,
            color,
            textColor: p.isDark ? '#0e0e0d' : '#ffffff',
          },
        });
      }
      if (eventOverlays.length > 0) {
        chart.createOverlay(eventOverlays);
      }
    }

    // Extended-Hours Background Session Bands (Pre-market / After-hours / Overnight visual shading)
    if (isIntraday && extendedHours && klineSettings.sessionBands) {
      const bands = computeSessionBands(bars);
      if (bands.length > 0) {
        const bandOverlays = bands.map((b) => ({
          name: 'folioSessionBand',
          paneId: CANDLE_PANE_ID,
          groupId: SESSION_OVERLAY_GROUP,
          lock: true,
          points: [{ timestamp: b.startMs }, { timestamp: b.endMs }],
          extendData: {
            session: b.session,
            fillColor:
              b.session === 'pre'
                ? p.sessionPreBg
                : b.session === 'overnight'
                ? p.sessionNightBg
                : p.sessionPostBg,
            label: b.session === 'pre' ? '盘前' : b.session === 'overnight' ? '夜盘' : '盘后',
            labelColor: p.textMuted,
          } satisfies SessionBandExtendData,
        }));
        chart.createOverlay(bandOverlays);
      }
    }
}
