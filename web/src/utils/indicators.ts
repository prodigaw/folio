import type { KlineBar } from '../types/api';

export interface LinePoint {
  t: number;
  v: number;
}

export interface BollResult {
  mid: LinePoint[];
  upper: LinePoint[];
  lower: LinePoint[];
}

export interface MacdResult {
  dif: LinePoint[];
  dea: LinePoint[];
  hist: LinePoint[];
}

export interface KdjResult {
  k: LinePoint[];
  d: LinePoint[];
  j: LinePoint[];
}

export function computeSMA(bars: KlineBar[], period: number): LinePoint[] {
  if (bars.length < period || period <= 0) return [];
  const out: LinePoint[] = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].c;
    if (i >= period) sum -= bars[i - period].c;
    if (i >= period - 1) {
      out.push({ t: bars[i].t, v: Number((sum / period).toFixed(4)) });
    }
  }
  return out;
}

export function computeEMA(bars: KlineBar[], period: number): LinePoint[] {
  if (bars.length < period || period <= 0) return [];
  const out: LinePoint[] = [];
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += bars[i].c;
  let ema = sum / period;
  out.push({ t: bars[period - 1].t, v: Number(ema.toFixed(4)) });
  for (let i = period; i < bars.length; i++) {
    ema = bars[i].c * k + ema * (1 - k);
    out.push({ t: bars[i].t, v: Number(ema.toFixed(4)) });
  }
  return out;
}

export function computeVWAP(bars: KlineBar[], resetDaily = false): LinePoint[] {
  if (bars.length === 0) return [];
  const out: LinePoint[] = [];
  let cumPV = 0;
  let cumV = 0;
  let lastDayKey = '';

  for (const b of bars) {
    if (resetDaily) {
      const d = new Date(b.t * 1000);
      const dayKey = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
      if (dayKey !== lastDayKey) {
        cumPV = 0;
        cumV = 0;
        lastDayKey = dayKey;
      }
    }
    const typical = (b.h + b.l + b.c) / 3;
    const vol = b.v > 0 ? b.v : 0;
    cumPV += typical * vol;
    cumV += vol;
    const val = cumV > 0 ? cumPV / cumV : typical;
    out.push({ t: b.t, v: Number(val.toFixed(4)) });
  }
  return out;
}

export function computeBOLL(bars: KlineBar[], period = 20, mult = 2): BollResult {
  const mid: LinePoint[] = [];
  const upper: LinePoint[] = [];
  const lower: LinePoint[] = [];
  if (bars.length < period) return { mid, upper, lower };

  for (let i = period - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += bars[j].c;
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = bars[j].c - mean;
      sq += d * d;
    }
    const std = Math.sqrt(sq / period);
    const t = bars[i].t;
    mid.push({ t, v: Number(mean.toFixed(4)) });
    upper.push({ t, v: Number((mean + mult * std).toFixed(4)) });
    lower.push({ t, v: Number((mean - mult * std).toFixed(4)) });
  }
  return { mid, upper, lower };
}

export function computeMACD(bars: KlineBar[], fast = 12, slow = 26, signal = 9): MacdResult {
  const dif: LinePoint[] = [];
  const dea: LinePoint[] = [];
  const hist: LinePoint[] = [];
  if (bars.length === 0) return { dif, dea, hist };

  const kFast = 2 / (fast + 1);
  const kSlow = 2 / (slow + 1);
  const kSig = 2 / (signal + 1);

  let emaFast = bars[0].c;
  let emaSlow = bars[0].c;
  let emaDea = 0;

  for (let i = 0; i < bars.length; i++) {
    const c = bars[i].c;
    if (i > 0) {
      emaFast = c * kFast + emaFast * (1 - kFast);
      emaSlow = c * kSlow + emaSlow * (1 - kSlow);
    }
    const d = emaFast - emaSlow;
    emaDea = i === 0 ? d : d * kSig + emaDea * (1 - kSig);
    const h = (d - emaDea) * 2;
    const t = bars[i].t;
    dif.push({ t, v: Number(d.toFixed(4)) });
    dea.push({ t, v: Number(emaDea.toFixed(4)) });
    hist.push({ t, v: Number(h.toFixed(4)) });
  }
  return { dif, dea, hist };
}

export function computeRSI(bars: KlineBar[], period = 14): LinePoint[] {
  if (bars.length <= period) return [];
  const out: LinePoint[] = [];
  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 1; i <= period; i++) {
    const diff = bars[i].c - bars[i - 1].c;
    if (diff >= 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;

  const pushRSI = (t: number) => {
    const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    out.push({ t, v: Number(rsi.toFixed(2)) });
  };
  pushRSI(bars[period].t);

  for (let i = period + 1; i < bars.length; i++) {
    const diff = bars[i].c - bars[i - 1].c;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    pushRSI(bars[i].t);
  }
  return out;
}

export function computeKDJ(bars: KlineBar[], period = 9, m1 = 3, m2 = 3): KdjResult {
  const k: LinePoint[] = [];
  const d: LinePoint[] = [];
  const j: LinePoint[] = [];
  if (bars.length < period || period <= 0) return { k, d, j };

  let prevK = 50;
  let prevD = 50;

  for (let i = period - 1; i < bars.length; i++) {
    let lowN = Infinity;
    let highN = -Infinity;
    for (let idx = i - period + 1; idx <= i; idx++) {
      if (bars[idx].l < lowN) lowN = bars[idx].l;
      if (bars[idx].h > highN) highN = bars[idx].h;
    }
    const span = highN - lowN;
    const rsv = span > 0 ? ((bars[i].c - lowN) / span) * 100 : 50;
    const curK = ((m1 - 1) / m1) * prevK + (1 / m1) * rsv;
    const curD = ((m2 - 1) / m2) * prevD + (1 / m2) * curK;
    const curJ = 3 * curK - 2 * curD;
    const t = bars[i].t;
    k.push({ t, v: Number(curK.toFixed(2)) });
    d.push({ t, v: Number(curD.toFixed(2)) });
    j.push({ t, v: Number(curJ.toFixed(2)) });
    prevK = curK;
    prevD = curD;
  }
  return { k, d, j };
}

export function computeATR(bars: KlineBar[], period = 14): LinePoint[] {
  if (bars.length <= period || period <= 0) return [];
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].h;
    const l = bars[i].l;
    const prevC = bars[i - 1].c;
    const tr = Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
    trs.push(tr);
  }
  if (trs.length < period) return [];
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let atr = sum / period;
  const out: LinePoint[] = [{ t: bars[period].t, v: Number(atr.toFixed(4)) }];
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    out.push({ t: bars[i + 1].t, v: Number(atr.toFixed(4)) });
  }
  return out;
}
