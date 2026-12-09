import type { AggregatedPosition, AlertRuleKind } from '../../types/api';
import { fmtPrice, maskMoneyInText } from '../../utils/format';

export const ETF_TICKERS = new Set(['VOO', 'SPY', 'IVV', 'VTI', 'QQQ', 'QQQM', 'SCHD', 'VYM', 'DGRO', 'HDV', 'SGOV', 'TLT', 'DIA', 'IWM']);

export const ALERT_KIND_LABEL: Record<string, string> = {
  PRICE_ABOVE: '股价上破 ≥',
  PRICE_BELOW: '股价下破 ≤',
  DAY_CHG_ABOVE: '日涨幅 ≥',
  DAY_CHG_BELOW: '日跌幅 ≥',
  DRAWDOWN_EXCEEDS: '组合回撤 ≥',
  MARGIN_BUFFER_BELOW: '保证金缓冲 ≤',
};

export const ALERT_CHANNEL_LABEL: Record<string, string> = {
  in_app: '站内提醒',
  telegram: 'Telegram',
  bark: 'Bark iOS',
  webhook: 'Webhook',
};

export function fmtAlertThreshold(kind: string, val: number): string {
  if (kind === 'PRICE_ABOVE' || kind === 'PRICE_BELOW') return fmtPrice(val);
  if (kind === 'DAY_CHG_BELOW' || kind === 'DRAWDOWN_EXCEEDS') return `-${Math.abs(val).toFixed(1)}%`;
  if (kind === 'DAY_CHG_ABOVE') return `+${Math.abs(val).toFixed(1)}%`;
  if (kind === 'MARGIN_BUFFER_BELOW') return `${val.toFixed(0)}%`;
  return String(val);
}

export function defaultIvForSymbol(sym: string, assetType?: string): string {
  const up = sym.trim().toUpperCase();
  if (assetType === 'ETF' || ETF_TICKERS.has(up)) return '18';
  return '38';
}

export function defaultAlertThreshold(kind: AlertRuleKind, price?: number | null): string {
  if (kind === 'PRICE_ABOVE') return price && price > 0 ? String(Math.round(price * 1.05)) : '150';
  if (kind === 'PRICE_BELOW') return price && price > 0 ? String(Math.round(price * 0.95)) : '100';
  if (kind === 'MARGIN_BUFFER_BELOW') return '35';
  return '3.5';
}

export function redactMcpDollarFields(val: unknown): unknown {
  const secretKeyRe = /(nav|cash|value|cost|loss|gain|(^|_)pl($|_)|buying_power|notional|savings|dollar|amount|dividend|equity|margin|var_|cvar_|quantity|shares|basis|liquidity|interest|debt)/i;
  if (Array.isArray(val)) return val.map(redactMcpDollarFields);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (secretKeyRe.test(k)) {
        out[k] = '[REDACTED_PRIVACY_MODE]';
      } else {
        out[k] = redactMcpDollarFields(v);
      }
    }
    return out;
  }
  if (typeof val === 'string') {
    return maskMoneyInText(val);
  }
  return val;
}

export function parseStrictNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function formatWeightDraft(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function assetWeightPct(p: AggregatedPosition, totalAssets: number): number {
  if (totalAssets > 0 && p.market_value != null && p.market_value >= 0) {
    return (p.market_value / totalAssets) * 100;
  }
  return p.weight ?? 0;
}

export function buildAssetWeightDrafts(positions: AggregatedPosition[], totalAssets: number): Record<string, string> {
  if (positions.length === 0) return {};
  const entries = positions.map((p) => ({
    symbol: p.symbol,
    w: Math.max(0, Math.round(assetWeightPct(p, totalAssets) * 10) / 10),
  }));
  const sum = Math.round(entries.reduce((acc, item) => acc + item.w, 0) * 10) / 10;
  if (sum > 100) {
    let maxIdx = 0;
    for (let i = 1; i < entries.length; i++) {
      if (entries[i].w > entries[maxIdx].w) maxIdx = i;
    }
    const excess = Math.round((sum - 100) * 10) / 10;
    entries[maxIdx].w = Math.max(0, Math.round((entries[maxIdx].w - excess) * 10) / 10);
  }
  const out: Record<string, string> = {};
  for (const item of entries) {
    out[item.symbol] = formatWeightDraft(item.w);
  }
  return out;
}
