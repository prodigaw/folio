import { registerIndicator, registerOverlay, type KLineData } from 'klinecharts';

let registered = false;

export interface CostLineExtendData {
  label: string;
  priceText: string;
  color: string;
  textColor?: string;
  labelBg?: string;
  labelBorder?: string;
  dashedValue?: number[];
}

export interface ExecMarkerExtendData {
  side: 'BUY' | 'SELL';
  text: string;
  color: string;
  textColor?: string;
}

export function computeKLineATR(dataList: KLineData[], period = 14): Array<{ atr?: number }> {
  const out: Array<{ atr?: number }> = [];
  if (dataList.length === 0 || period <= 0) return out;
  const trs: number[] = [0];
  out.push({});
  for (let i = 1; i < dataList.length; i++) {
    const cur = dataList[i];
    const prevClose = dataList[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
    if (i < period) {
      out.push({});
    } else if (i === period) {
      let sum = 0;
      for (let j = 1; j <= period; j++) sum += trs[j];
      out.push({ atr: sum / period });
    } else {
      const prevAtr = out[i - 1].atr ?? tr;
      out.push({ atr: (prevAtr * (period - 1) + tr) / period });
    }
  }
  return out;
}

export function computeKLineVWAP(dataList: KLineData[], resetDaily = false): Array<{ vwap?: number }> {
  const out: Array<{ vwap?: number }> = [];
  let cumPV = 0;
  let cumV = 0;
  let lastDayKey = '';
  for (const bar of dataList) {
    if (resetDaily) {
      const d = new Date(bar.timestamp);
      const dayKey = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
      if (dayKey !== lastDayKey) {
        cumPV = 0;
        cumV = 0;
        lastDayKey = dayKey;
      }
    }
    const typical = (bar.high + bar.low + bar.close) / 3;
    const vol = bar.volume && bar.volume > 0 ? bar.volume : 0;
    cumPV += typical * vol;
    cumV += vol;
    out.push({ vwap: cumV > 0 ? cumPV / cumV : typical });
  }
  return out;
}

/**
 * Registers Folio's custom KLineChart v10 indicators (ATR, VWAP) and locked overlays
 * (position cost lines, HIFO next-lot cost, analyst target, and BUY/SELL execution markers).
 * Safe to invoke repeatedly; registration runs once per browser session.
 */
export function ensureKLineExtensionsRegistered(): void {
  if (registered) return;
  registered = true;

  // 1. Custom ATR(14) sub-pane indicator
  registerIndicator<{ atr?: number }, number>({
    name: 'ATR',
    shortName: 'ATR',
    precision: 2,
    calcParams: [14],
    figures: [{ key: 'atr', title: 'ATR: ', type: 'line' }],
    calc: (dataList: KLineData[], indicator) => computeKLineATR(dataList, Number(indicator.calcParams[0] ?? 14)),
  });

  // 2. Custom VWAP main-pane overlay (resets daily when extendData === true for intraday charts)
  registerIndicator<{ vwap?: number }, number, boolean>({
    name: 'VWAP',
    shortName: 'VWAP',
    series: 'price',
    precision: 2,
    calcParams: [],
    figures: [{ key: 'vwap', title: 'VWAP: ', type: 'line' }],
    calc: (dataList: KLineData[], indicator) => computeKLineVWAP(dataList, Boolean(indicator.extendData)),
  });

  // 3. Locked horizontal cost / target line with right-axis price badge & left pill label
  registerOverlay<CostLineExtendData>({
    name: 'folioCostLine',
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      if (!coordinates[0]) return [];
      const y = coordinates[0].y;
      const ext = overlay.extendData;
      const color = ext?.color || '#5eb0ff';
      const textColor = ext?.textColor || '#0b0d12';
      const dashedValue = ext?.dashedValue || [5, 4];
      const hasTintedPill = Boolean(ext?.labelBg);
      return [
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x: 0, y },
              { x: bounding.width, y },
            ],
          },
          styles: {
            style: 'dashed',
            color,
            size: 1.2,
            dashedValue,
          },
          ignoreEvent: true,
        },
        {
          type: 'text',
          attrs: {
            x: 8,
            y: y - 4,
            text: ext ? `${ext.label} ${ext.priceText}` : '',
            align: 'left',
            baseline: 'bottom',
          },
          styles: hasTintedPill
            ? {
                style: 'stroke_fill',
                color,
                backgroundColor: ext?.labelBg,
                borderSize: 1,
                borderColor: ext?.labelBorder || color,
                borderRadius: 4,
                paddingLeft: 6,
                paddingRight: 6,
                paddingTop: 1.5,
                paddingBottom: 1.5,
                size: 10.5,
                weight: 600,
              }
            : {
                style: 'fill',
                color: textColor,
                backgroundColor: color,
                borderSize: 0,
                borderColor: 'transparent',
                borderRadius: 4,
                paddingLeft: 6,
                paddingRight: 6,
                paddingTop: 2,
                paddingBottom: 2,
                size: 10.5,
                weight: 700,
              },
          ignoreEvent: true,
        },
      ];
    },
    createYAxisFigures: ({ coordinates, bounding, yAxis, overlay }) => {
      if (!coordinates[0]) return [];
      const ext = overlay.extendData;
      const color = ext?.color || '#5eb0ff';
      const textColor = ext?.textColor || '#0b0d12';
      const isFromZero = yAxis?.isFromZero() ?? false;
      return [
        {
          type: 'text',
          attrs: {
            x: isFromZero ? 0 : bounding.width,
            y: coordinates[0].y,
            text: ext?.priceText || '',
            align: isFromZero ? 'left' : 'right',
            baseline: 'middle',
          },
          styles: {
            style: 'fill',
            color: textColor,
            backgroundColor: color,
            borderSize: 0,
            borderColor: 'transparent',
            borderRadius: 3,
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 2,
            paddingBottom: 2,
            size: 10.5,
            weight: 700,
          },
          ignoreEvent: true,
        },
      ];
    },
  });

  // 4. Locked BUY / SELL execution badge anchored onto the matching candlestick
  registerOverlay<ExecMarkerExtendData>({
    name: 'folioExecMarker',
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, overlay }) => {
      if (!coordinates[0]) return [];
      const { x, y } = coordinates[0];
      const ext = overlay.extendData;
      const isBuy = ext?.side === 'BUY';
      const color = ext?.color || (isBuy ? '#22d39a' : '#ff5c6c');
      const textColor = ext?.textColor || '#0b0d12';
      return [
        {
          type: 'text',
          attrs: {
            x,
            y: isBuy ? y + 10 : y - 10,
            text: ext?.text || (isBuy ? 'B' : 'S'),
            align: 'center',
            baseline: isBuy ? 'top' : 'bottom',
          },
          styles: {
            style: 'fill',
            color: textColor,
            backgroundColor: color,
            borderSize: 0,
            borderColor: 'transparent',
            borderRadius: 4,
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 2,
            paddingBottom: 2,
            size: 10,
            weight: 700,
          },
          ignoreEvent: true,
        },
      ];
    },
  });
}
