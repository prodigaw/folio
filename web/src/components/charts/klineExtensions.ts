import { registerIndicator, registerOverlay, type KLineData } from 'klinecharts';
import type { KlineBar, SymbolExecutionsResponse } from '../../types/api';
import { fmtCompactNumber } from '../../utils/format';
import { colorWithAlpha } from '../../utils/themeTokens';

let registered = false;

export interface CostLineExtendData {
  label: string;
  priceText: string;
  deltaText?: string;
  color: string;
  textColor?: string;
  labelBg?: string;
  labelBorder?: string;
  dashedValue?: number[];
  kind?: 'cost' | 'target' | 'order' | 'alert' | 'prev_close';
}

export interface ExecMarkerExtendData {
  side: 'BUY' | 'SELL';
  text: string;
  color: string;
  textColor?: string;
  count?: number;
  avgPrice?: number;
  totalQty?: number;
}

export interface EventMarkerExtendData {
  kind: 'earnings' | 'dividend' | 'split';
  badge: string;
  label: string;
  color: string;
  textColor?: string;
}

export interface SessionBandExtendData {
  session: 'pre' | 'post' | 'overnight';
  fillColor: string;
  label?: string;
  labelColor?: string;
}

export interface MeasureExtendData {
  upColor: string;
  downColor: string;
  textColor: string;
  bgColor: string;
  borderColor: string;
  fontFamily?: string;
}

export interface CompareExtendData {
  symbol: string;
  bars: KlineBar[];
  color: string;
}

export interface AggregatedExecMarker {
  barIndex: number;
  barTime: number;
  anchorPrice: number;
  side: 'BUY' | 'SELL';
  count: number;
  totalQty: number;
  avgPrice: number;
  text: string;
}

// Cached US Eastern Time date formatter for accurate trading-day VWAP reset & session detection
const nyDateFmt =
  typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
    : null;

const nyDateTimeFmt =
  typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
    : null;

export function getEasternDayKey(tsMs: number): string {
  if (nyDateFmt) {
    try {
      return nyDateFmt.format(new Date(tsMs));
    } catch {
      // fallback below
    }
  }
  const d = new Date(tsMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Matches backend domain.IsNYSEHalfDay: standard NYSE 13:00 ET early-close days
 * (Black Friday, July 3 when Mon-Thu, Dec 24 when Mon-Fri).
 */
export function isNYSEHalfDay(year: number, month: number, day: number): boolean {
  const dt = new Date(Date.UTC(year, month - 1, day));
  const wd = dt.getUTCDay(); // 0=Sun..6=Sat
  if (wd === 0 || wd === 6) return false;
  // Day after US Thanksgiving (4th Thursday of November -> Black Friday)
  if (month === 11) {
    const nov1Wd = new Date(Date.UTC(year, 10, 1)).getUTCDay();
    const firstThu = 1 + ((4 - nov1Wd + 7) % 7);
    const blackFriday = firstThu + 21 + 1;
    if (day === blackFriday) return true;
  }
  // July 3 when July 4 falls on Tue-Fri
  if (month === 7 && day === 3 && wd >= 1 && wd <= 4) return true;
  // Christmas Eve when weekday
  if (month === 12 && day === 24 && wd >= 1 && wd <= 5) return true;
  return false;
}

/**
 * Classifies a bar timestamp into US Eastern trading sessions (auto EST/EDT + NYSE half-days):
 * - Pre-market: 04:00–09:30 ET (EST winter: 17:00–22:30 CST, EDT summer: 16:00–21:30 CST)
 * - Regular:    09:30–16:00 ET (half-day: 09:30–13:00 ET)
 * - Post-market:16:00–20:00 ET (EST winter: 05:00–09:00 CST; half-day: 13:00–17:00 ET / 02:00–06:00 CST)
 * - Overnight:  20:00–04:00 ET (EST winter: 09:00–17:00 CST, EDT summer: 08:00–16:00 CST)
 */
function getEasternSessionAndDay(tsMs: number): {
  session: 'pre' | 'regular' | 'post' | 'overnight';
  dayKey: string;
} {
  if (nyDateTimeFmt) {
    try {
      const parts = nyDateTimeFmt.formatToParts(new Date(tsMs));
      let yearStr = '2026';
      let monthStr = '01';
      let dayStr = '01';
      let hh = 12;
      let mm = 0;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        switch (p.type) {
          case 'year':
            yearStr = p.value;
            break;
          case 'month':
            monthStr = p.value;
            break;
          case 'day':
            dayStr = p.value;
            break;
          case 'hour':
            hh = Number(p.value);
            break;
          case 'minute':
            mm = Number(p.value);
            break;
        }
      }
      const year = Number(yearStr);
      const month = Number(monthStr);
      const day = Number(dayStr);
      const mins = (hh === 24 ? 0 : hh) * 60 + mm;
      const halfDay = isNYSEHalfDay(year, month, day);
      const closeMin = halfDay ? 13 * 60 : 16 * 60;
      const postEndMin = halfDay ? 17 * 60 : 20 * 60;
      let session: 'pre' | 'regular' | 'post' | 'overnight';
      if (mins >= 4 * 60 && mins < 9 * 60 + 30) session = 'pre';
      else if (mins >= 9 * 60 + 30 && mins < closeMin) session = 'regular';
      else if (mins >= closeMin && mins < postEndMin) session = 'post';
      else session = 'overnight';
      return { session, dayKey: `${yearStr}-${monthStr}-${dayStr}` };
    } catch {
      // fallback below
    }
  }
  return { session: 'regular', dayKey: getEasternDayKey(tsMs) };
}

export function getEasternSession(tsMs: number): 'pre' | 'regular' | 'post' | 'overnight' {
  if (nyDateTimeFmt) {
    return getEasternSessionAndDay(tsMs).session;
  }
  return 'regular';
}

/**
 * O(log N) binary search for the bar index whose timestamp (seconds) is closest to targetSec.
 */
export function findNearestBarIndex(bars: ReadonlyArray<{ t: number }>, targetSec: number): number {
  const n = bars.length;
  if (n === 0) return -1;
  if (targetSec <= bars[0].t) return 0;
  if (targetSec >= bars[n - 1].t) return n - 1;
  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = bars[mid].t;
    if (t === targetSec) return mid;
    if (t < targetSec) lo = mid + 1;
    else hi = mid - 1;
  }
  // lo is the first index with bars[lo].t > targetSec, hi = lo - 1
  if (hi < 0) return lo;
  if (lo >= n) return hi;
  return Math.abs(bars[lo].t - targetSec) < Math.abs(targetSec - bars[hi].t) ? lo : hi;
}

/**
 * Aggregates multiple executions falling onto the same candlestick bar & side
 * so badges never stack/overlap on top of each other.
 */
export function aggregateExecutionsByBar(
  bars: KlineBar[],
  executions: SymbolExecutionsResponse['markers'] | undefined
): AggregatedExecMarker[] {
  if (!bars.length || !executions || executions.length === 0) return [];
  const firstT = bars[0].t - 7 * 86400;
  const lastT = bars[bars.length - 1].t + 7 * 86400;

  const grouped = new Map<
    string,
    { barIndex: number; side: 'BUY' | 'SELL'; count: number; totalQty: number; weightedSum: number; priceSum: number }
  >();

  for (const ex of executions) {
    if (ex.ts < firstT || ex.ts > lastT) continue;
    const idx = findNearestBarIndex(bars, ex.ts);
    if (idx < 0) continue;
    const side: 'BUY' | 'SELL' = ex.side === 'BUY' ? 'BUY' : 'SELL';
    const key = `${idx}:${side}`;
    const qty = Number.isFinite(ex.quantity) && ex.quantity > 0 ? ex.quantity : 0;
    const cur = grouped.get(key);
    if (!cur) {
      grouped.set(key, {
        barIndex: idx,
        side,
        count: 1,
        totalQty: qty,
        weightedSum: qty > 0 ? ex.price * qty : 0,
        priceSum: ex.price,
      });
    } else {
      cur.count += 1;
      cur.totalQty += qty;
      cur.weightedSum += qty > 0 ? ex.price * qty : 0;
      cur.priceSum += ex.price;
    }
  }

  const out: AggregatedExecMarker[] = [];
  for (const g of grouped.values()) {
    const bar = bars[g.barIndex];
    const avgPrice = g.totalQty > 0 ? g.weightedSum / g.totalQty : g.priceSum / g.count;
    const prefix = g.side === 'BUY' ? 'B' : 'S';
    const priceLabel = avgPrice >= 10 ? avgPrice.toFixed(0) : avgPrice.toFixed(2);
    const text = g.count > 1 ? `${prefix}×${g.count} $${priceLabel}` : `${prefix} $${priceLabel}`;
    out.push({
      barIndex: g.barIndex,
      barTime: bar.t,
      anchorPrice: g.side === 'BUY' ? bar.l : bar.h,
      side: g.side,
      count: g.count,
      totalQty: g.totalQty,
      avgPrice,
      text,
    });
  }
  out.sort((a, b) => a.barIndex - b.barIndex);
  return out;
}

/**
 * Computes contiguous pre-market (04:00-09:30 ET), post-market (16:00-20:00 ET; 13:00-17:00 ET on half-days),
 * and overnight (20:00-04:00 ET) timestamp ranges for intraday charts so background shading separates sessions cleanly.
 */
export function computeSessionBands(
  bars: KlineBar[]
): Array<{ session: 'pre' | 'post' | 'overnight'; startMs: number; endMs: number }> {
  if (bars.length < 2) return [];
  const bands: Array<{ session: 'pre' | 'post' | 'overnight'; startMs: number; endMs: number }> = [];
  let activeSession: 'pre' | 'post' | 'overnight' | null = null;
  let activeDay = '';
  let startMs = 0;
  let endMs = 0;

  const flush = () => {
    if (activeSession && endMs >= startMs) {
      bands.push({ session: activeSession, startMs, endMs });
    }
    activeSession = null;
  };

  for (const b of bars) {
    const ms = b.t * 1000;
    const { session: sess, dayKey: day } = getEasternSessionAndDay(ms);
    if (sess === 'regular') {
      flush();
      continue;
    }
    // Overnight spans midnight ET (20:00-23:59 D -> 00:00-03:59 D+1); merge contiguous overnight bars across ET midnight.
    const canContinue =
      activeSession === sess &&
      (activeDay === day || (sess === 'overnight' && ms - endMs <= 4 * 3600 * 1000));
    if (canContinue) {
      endMs = ms;
      activeDay = day;
    } else {
      flush();
      activeSession = sess;
      activeDay = day;
      startMs = ms;
      endMs = ms;
    }
  }
  flush();
  return bands;
}

/**
 * Aligns a comparison symbol's bars onto the main KLineData timestamps and normalizes its price
 * to the main series' anchor close so both curves start cleanly from the same origin (exact % return comparison).
 */
export function computeCompareSeries(
  mainList: KLineData[],
  compareBars: KlineBar[]
): Array<{ cmp?: number; cmpPct?: number }> {
  const n = mainList.length;
  if (n === 0 || !compareBars || compareBars.length === 0) {
    return Array.from({ length: n }, () => ({}));
  }
  const out: Array<{ cmp?: number; cmpPct?: number }> = new Array(n);
  let j = 0;
  const m = compareBars.length;
  let baseMainClose = 0;
  let baseCmpClose = 0;

  for (let i = 0; i < n; i++) {
    const mainSec = Math.floor(mainList[i].timestamp / 1000);
    while (j + 1 < m && compareBars[j + 1].t <= mainSec) {
      j++;
    }
    // Allow matching within 4 days for daily/weekly/monthly alignment, or exact preceding intraday bar
    const cBar = compareBars[j];
    const diff = Math.abs(mainSec - cBar.t);
    if (!cBar || cBar.c <= 0 || (cBar.t > mainSec && diff > 4 * 86400)) {
      out[i] = {};
      continue;
    }
    if (baseMainClose <= 0 && mainList[i].close > 0) {
      baseMainClose = mainList[i].close;
      baseCmpClose = cBar.c;
    }
    if (baseMainClose > 0 && baseCmpClose > 0) {
      const ratio = cBar.c / baseCmpClose;
      out[i] = {
        cmp: baseMainClose * ratio,
        cmpPct: (ratio - 1) * 100,
      };
    } else {
      out[i] = {};
    }
  }
  return out;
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

/**
 * Computes VWAP. When resetDaily is true (intraday / time-sharing), resets cleanly on
 * US Eastern (America/New_York) trading day boundaries instead of UTC midnight, preventing
 * false resets during post-market hours (19:00-20:00 EST).
 */
export function computeKLineVWAP(dataList: KLineData[], resetDaily = false): Array<{ vwap?: number }> {
  const out: Array<{ vwap?: number }> = [];
  let cumPV = 0;
  let cumV = 0;
  let lastDayKey = '';
  for (const bar of dataList) {
    if (resetDaily) {
      const dayKey = getEasternDayKey(bar.timestamp);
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

export function computeKLineRSI(dataList: KLineData[], period = 14): Array<{ rsi?: number }> {
  const n = dataList.length;
  const out: Array<{ rsi?: number }> = new Array(n);
  if (n === 0 || period <= 0) return [];
  out[0] = {};
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < n; i++) {
    const diff = dataList[i].close - dataList[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (i < period) {
      avgGain += gain;
      avgLoss += loss;
      out[i] = {};
    } else if (i === period) {
      avgGain = (avgGain + gain) / period;
      avgLoss = (avgLoss + loss) / period;
      const rsi = avgGain === 0 && avgLoss === 0 ? 50 : avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      out[i] = { rsi };
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      const rsi = avgGain === 0 && avgLoss === 0 ? 50 : avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      out[i] = { rsi };
    }
  }
  return out;
}

export function computeKLineKDJ(
  dataList: KLineData[],
  nPeriod = 9,
  m1 = 3,
  m2 = 3
): Array<{ k?: number; d?: number; j?: number }> {
  const n = dataList.length;
  const out: Array<{ k?: number; d?: number; j?: number }> = new Array(n);
  if (n === 0) return [];
  const p = Math.max(2, nPeriod);
  const s1 = Math.max(1, m1);
  const s2 = Math.max(1, m2);
  let prevK = 50;
  let prevD = 50;
  for (let i = 0; i < n; i++) {
    if (i < p - 1) {
      out[i] = {};
      continue;
    }
    let hh = -Infinity;
    let ll = Infinity;
    for (let k = i - p + 1; k <= i; k++) {
      if (dataList[k].high > hh) hh = dataList[k].high;
      if (dataList[k].low < ll) ll = dataList[k].low;
    }
    const rsv = hh === ll ? 50 : ((dataList[i].close - ll) / (hh - ll)) * 100;
    const curK = ((s1 - 1) * prevK + rsv) / s1;
    const curD = ((s2 - 1) * prevD + curK) / s2;
    const curJ = 3 * curK - 2 * curD;
    prevK = curK;
    prevD = curD;
    out[i] = { k: curK, d: curD, j: curJ };
  }
  return out;
}

function drawRefGuideLines(
  ctx: CanvasRenderingContext2D,
  bounding: { left: number; width: number; top: number; height: number },
  yAxis: { convertToPixel: (val: number) => number },
  levels: Array<{ value: number; color: string; label: string }>,
  bandFill?: string
) {
  ctx.save();
  if (bandFill && levels.length >= 2) {
    const yHigh = yAxis.convertToPixel(levels[0].value);
    const yLow = yAxis.convertToPixel(levels[1].value);
    const top = Math.min(yHigh, yLow);
    const h = Math.abs(yLow - yHigh);
    if (Number.isFinite(top) && Number.isFinite(h) && h > 0) {
      ctx.fillStyle = bandFill;
      ctx.fillRect(bounding.left, top, bounding.width, h);
    }
  }
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.font = '600 9.5px "Inter", "SF Pro Display", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  for (const lv of levels) {
    const y = Math.round(yAxis.convertToPixel(lv.value)) + 0.5;
    if (!Number.isFinite(y) || y < bounding.top || y > bounding.top + bounding.height) continue;
    ctx.strokeStyle = lv.color;
    ctx.beginPath();
    ctx.moveTo(bounding.left, y);
    ctx.lineTo(bounding.left + bounding.width, y);
    ctx.stroke();
    ctx.fillStyle = lv.color;
    ctx.fillText(lv.label, bounding.left + bounding.width - 4, y - 2);
  }
  ctx.restore();
}

/**
 * Registers Folio's custom KLineChart v10 indicators (ATR, VWAP, FOLIO_RSI w/ 70/30 guides,
 * FOLIO_KDJ w/ 80/20 guides, FOLIO_COMPARE benchmark overlay) and overlays (cost/order/alert lines,
 * aggregated execution markers, corporate event markers, extended-hours bands, and measure ruler).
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

  // 2. Custom VWAP main-pane overlay (resets on US Eastern trading day when extendData === true)
  registerIndicator<{ vwap?: number }, number, boolean>({
    name: 'VWAP',
    shortName: 'VWAP',
    series: 'price',
    precision: 2,
    calcParams: [],
    figures: [{ key: 'vwap', title: 'VWAP: ', type: 'line' }],
    calc: (dataList: KLineData[], indicator) => computeKLineVWAP(dataList, Boolean(indicator.extendData)),
  });

  // 3. Custom FOLIO_RSI with 70 / 30 overbought / oversold reference dashed lines & subtle channel
  registerIndicator<{ rsi?: number }, number, { guideColor?: string; bandFill?: string }>({
    name: 'FOLIO_RSI',
    shortName: 'RSI',
    precision: 2,
    minValue: 0,
    maxValue: 100,
    calcParams: [14],
    figures: [{ key: 'rsi', title: 'RSI: ', type: 'line' }],
    calc: (dataList: KLineData[], indicator) => computeKLineRSI(dataList, Number(indicator.calcParams[0] ?? 14)),
    draw: ({ ctx, bounding, yAxis, indicator }) => {
      const ext = indicator.extendData;
      const guideColor = ext?.guideColor || 'rgba(139, 125, 255, 0.42)';
      const bandFill = ext?.bandFill || 'rgba(139, 125, 255, 0.05)';
      drawRefGuideLines(
        ctx,
        bounding,
        yAxis,
        [
          { value: 70, color: guideColor, label: '70' },
          { value: 30, color: guideColor, label: '30' },
        ],
        bandFill
      );
      return false; // let KLineChart draw the RSI line on top
    },
  });

  // 4. Custom FOLIO_KDJ with 80 / 20 overbought / oversold reference dashed lines
  registerIndicator<{ k?: number; d?: number; j?: number }, number, { guideColor?: string; bandFill?: string }>({
    name: 'FOLIO_KDJ',
    shortName: 'KDJ',
    precision: 2,
    calcParams: [9, 3, 3],
    figures: [
      { key: 'k', title: 'K: ', type: 'line' },
      { key: 'd', title: 'D: ', type: 'line' },
      { key: 'j', title: 'J: ', type: 'line' },
    ],
    calc: (dataList: KLineData[], indicator) =>
      computeKLineKDJ(
        dataList,
        Number(indicator.calcParams[0] ?? 9),
        Number(indicator.calcParams[1] ?? 3),
        Number(indicator.calcParams[2] ?? 3)
      ),
    draw: ({ ctx, bounding, yAxis, indicator }) => {
      const ext = indicator.extendData;
      const guideColor = ext?.guideColor || 'rgba(94, 176, 255, 0.4)';
      const bandFill = ext?.bandFill || 'rgba(94, 176, 255, 0.045)';
      drawRefGuideLines(
        ctx,
        bounding,
        yAxis,
        [
          { value: 80, color: guideColor, label: '80' },
          { value: 20, color: guideColor, label: '20' },
        ],
        bandFill
      );
      return false;
    },
  });

  // 5. Custom Benchmark Overlay Comparison (e.g. SPY / QQQ normalized onto main chart)
  registerIndicator<{ cmp?: number; cmpPct?: number }, number, CompareExtendData>({
    name: 'FOLIO_COMPARE',
    shortName: '对比',
    series: 'price',
    precision: 2,
    calcParams: [],
    figures: [{ key: 'cmp', title: '对比: ', type: 'line' }],
    calc: (dataList: KLineData[], indicator) => {
      const ext = indicator.extendData;
      return computeCompareSeries(dataList, ext?.bars ?? []);
    },
    createTooltipDataSource: ({ indicator, crosshair }) => {
      const ext = indicator.extendData as CompareExtendData | undefined;
      const sym = ext?.symbol || '对比';
      const idx = crosshair.dataIndex ?? indicator.result.length - 1;
      const item = indicator.result[idx];
      const pct = item?.cmpPct;
      const pctText =
        pct !== undefined && Number.isFinite(pct) ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : '—';
      return {
        name: sym,
        calcParamsText: '',
        features: [],
        legends: [
          {
            title: { text: `${sym} 区间: `, color: ext?.color || '#38bdf8' },
            value: { text: pctText, color: ext?.color || '#38bdf8' },
          },
        ],
      };
    },
  });

  // 6. Locked horizontal cost / target / active order / alert / prev-close line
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
      const labelBody = ext
        ? `${ext.label} ${ext.priceText}${ext.deltaText ? ` (${ext.deltaText})` : ''}`
        : '';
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
            size: ext?.kind === 'prev_close' ? 1 : 1.2,
            dashedValue,
          },
          ignoreEvent: true,
        },
        ...(labelBody
          ? [
              {
                type: 'text',
                attrs: {
                  x: 8,
                  y: y - 4,
                  text: labelBody,
                  align: 'left' as const,
                  baseline: 'bottom' as const,
                },
                styles: hasTintedPill
                  ? {
                      style: 'stroke_fill' as const,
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
                      style: 'fill' as const,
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
            ]
          : []),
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

  // 7. Locked BUY / SELL aggregated execution badge anchored onto matching candlestick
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

  // 8. Locked corporate action marker (E = Earnings, D = Ex-Dividend, S = Split) pinned near bottom of candle pane
  registerOverlay<EventMarkerExtendData>({
    name: 'folioEventMarker',
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      if (!coordinates[0]) return [];
      const x = coordinates[0].x;
      const y = Math.max(18, bounding.height - 14);
      const ext = overlay.extendData;
      const color = ext?.color || '#8b7dff';
      const textColor = ext?.textColor || '#ffffff';
      return [
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x, y: Math.max(0, bounding.height - 28) },
              { x, y: bounding.height },
            ],
          },
          styles: {
            style: 'dashed',
            color,
            size: 1,
            dashedValue: [2, 2],
          },
          ignoreEvent: true,
        },
        {
          type: 'text',
          attrs: {
            x,
            y,
            text: ext?.badge || 'E',
            align: 'center',
            baseline: 'middle',
          },
          styles: {
            style: 'fill',
            color: textColor,
            backgroundColor: color,
            borderSize: 0,
            borderColor: 'transparent',
            borderRadius: 9,
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 1.5,
            paddingBottom: 1.5,
            size: 9.5,
            weight: 700,
          },
          ignoreEvent: true,
        },
      ];
    },
  });

  // 9. Locked pre-market / after-hours background shading band for intraday charts
  registerOverlay<SessionBandExtendData>({
    name: 'folioSessionBand',
    totalStep: 3,
    lock: true,
    zLevel: -2,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      if (coordinates.length < 2) return [];
      const x1 = Math.min(coordinates[0].x, coordinates[1].x);
      const x2 = Math.max(coordinates[0].x, coordinates[1].x);
      const width = Math.max(4, x2 - x1);
      const ext = overlay.extendData;
      const fillColor = ext?.fillColor || 'rgba(139, 125, 255, 0.06)';
      const figs: Array<{
        type: string;
        attrs: Record<string, unknown>;
        styles: Record<string, unknown>;
        ignoreEvent: boolean;
      }> = [
        {
          type: 'rect',
          attrs: { x: x1, y: 0, width, height: bounding.height },
          styles: { style: 'fill', color: fillColor, borderSize: 0 },
          ignoreEvent: true,
        },
      ];
      if (ext?.label && width >= 28) {
        figs.push({
          type: 'text',
          attrs: {
            x: x1 + width / 2,
            y: 12,
            text: ext.label,
            align: 'center',
            baseline: 'top',
          },
          styles: {
            style: 'fill',
            color: ext.labelColor || 'rgba(163, 169, 182, 0.72)',
            backgroundColor: 'transparent',
            size: 9.5,
            weight: 600,
          },
          ignoreEvent: true,
        });
      }
      return figs;
    },
  });

  // 10. Interactive Price & Range Measure Ruler (Δ$, Δ%, bars, days, cumulative volume)
  registerOverlay<MeasureExtendData>({
    name: 'folioMeasure',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, overlay, chart }) => {
      if (coordinates.length < 2) return [];
      const [c0, c1] = coordinates;
      const p0 = overlay.points[0];
      const p1 = overlay.points[1];
      if (!p0 || !p1 || p0.value === undefined || p1.value === undefined) return [];

      const ext = overlay.extendData;
      const delta = p1.value - p0.value;
      const pct = p0.value !== 0 ? (delta / p0.value) * 100 : 0;
      const isUp = delta >= 0;
      const accent = isUp ? ext?.upColor || '#22d39a' : ext?.downColor || '#ff5c6c';
      const fillTint = colorWithAlpha(accent, 0.11);

      const dataList = chart.getDataList();
      const idx0 = p0.dataIndex ?? 0;
      const idx1 = p1.dataIndex ?? idx0;
      const startIdx = Math.max(0, Math.min(idx0, idx1));
      const endIdx = Math.min(dataList.length - 1, Math.max(idx0, idx1));
      const barSpan = Math.abs(idx1 - idx0);
      let volSum = 0;
      for (let i = startIdx; i <= endIdx; i++) {
        volSum += dataList[i]?.volume ?? 0;
      }
      const ts0 = p0.timestamp ?? dataList[startIdx]?.timestamp ?? 0;
      const ts1 = p1.timestamp ?? dataList[endIdx]?.timestamp ?? ts0;
      const daySpan = Math.max(0, Math.round(Math.abs(ts1 - ts0) / 86_400_000));

      const sign = delta >= 0 ? '+' : '';
      const line1 = `${sign}${delta.toFixed(2)} (${sign}${pct.toFixed(2)}%)`;
      const line2 = `${barSpan}根${daySpan > 0 ? ` · ${daySpan}天` : ''}${volSum > 0 ? ` · 量 ${fmtCompactNumber(volSum)}` : ''}`;

      const rectX = Math.min(c0.x, c1.x);
      const rectY = Math.min(c0.y, c1.y);
      const rectW = Math.max(1, Math.abs(c1.x - c0.x));
      const rectH = Math.max(1, Math.abs(c1.y - c0.y));
      const labelX = (c0.x + c1.x) / 2;
      const labelY = isUp ? Math.max(18, rectY - 8) : rectY + rectH + 8;

      return [
        {
          type: 'rect',
          attrs: { x: rectX, y: rectY, width: rectW, height: rectH },
          styles: {
            style: 'stroke_fill',
            color: fillTint,
            borderColor: accent,
            borderSize: 1,
            borderStyle: 'dashed',
            borderDashedValue: [4, 3],
          },
        },
        {
          type: 'line',
          attrs: { coordinates: [c0, c1] },
          styles: { style: 'solid', color: accent, size: 1.4 },
        },
        {
          type: 'text',
          attrs: {
            x: labelX,
            y: labelY,
            text: `${line1}  |  ${line2}`,
            align: 'center',
            baseline: isUp ? 'bottom' : 'top',
          },
          styles: {
            style: 'stroke_fill',
            color: ext?.textColor || '#f4f5f7',
            backgroundColor: ext?.bgColor || 'rgba(21, 24, 32, 0.94)',
            borderColor: accent,
            borderSize: 1,
            borderRadius: 6,
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 4,
            paddingBottom: 4,
            family: ext?.fontFamily || '"Inter", "SF Pro Display", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
            size: 10.5,
            weight: 600,
          },
        },
      ];
    },
  });
}
