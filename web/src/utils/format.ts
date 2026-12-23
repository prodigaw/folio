const NF_INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const NF_DECIMALS = new Map<number, Intl.NumberFormat>([
  [0, NF_INT],
  [2, new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })],
  [4, new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 })],
]);

function getNumberFormatter(decimals: number): Intl.NumberFormat {
  const dp = Math.max(0, Math.min(8, Math.trunc(decimals)));
  let nf = NF_DECIMALS.get(dp);
  if (!nf) {
    nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
    NF_DECIMALS.set(dp, nf);
  }
  return nf;
}

export function fmtMoney(val: number | null | undefined, privacy = false, signed = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (privacy) return '••••';
  const sign = signed && val > 0 ? '+' : val < 0 ? '-' : '';
  const abs = Math.abs(val);
  return `${sign}$${getNumberFormatter(2).format(abs)}`;
}

export function fmtCompactMoney(val: number | null | undefined, privacy = false, signed = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (privacy) return '••••';
  const abs = Math.abs(val);
  const sign = signed && val > 0 ? '+' : val < 0 ? '-' : '';
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

export function fmtPrice(val: number | null | undefined, privacy = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (privacy) return '••••';
  const dp = Math.abs(val) < 1 && val !== 0 ? 4 : 2;
  const sign = val < 0 ? '-' : '';
  return `${sign}$${getNumberFormatter(dp).format(Math.abs(val))}`;
}

export function fmtSignedDollar(val: number | null | undefined, decimals = 2, privacy = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (privacy) return '••••';
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}$${getNumberFormatter(decimals).format(Math.abs(val))}`;
}

/**
 * Redacts absolute currency / USD amounts inside free-form briefing narrative text
 * when global privacy mode is enabled, while preserving percentages, Beta, and structure.
 */
export function maskMoneyInText(text: string, privacy = true): string {
  if (!privacy || !text) return text;
  return text
    .replace(/(?:[+-]\s*)?(?:US|HK|CN)?[$¥￥]\s*[+-]?\d[\d,]*(?:\.\d+)?(?:\s*(?:[KMBT]|万|亿))?/gi, '••••')
    .replace(/[+-]?\d[\d,]*(?:\.\d+)?\s*(?:USD|HKD|CNY|RMB)\b/gi, '••••');
}

export function fmtPct(val: number | null | undefined, signed = true, decimals = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const sign = signed && val > 0 ? '+' : '';
  return `${sign}${val.toFixed(decimals)}%`;
}

export function fmtInt(val: number | null | undefined, privacy = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (privacy) return '••••';
  return NF_INT.format(Math.round(val));
}

export function fmtCompactNumber(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${NF_INT.format(Math.round(abs))}`;
}

export function fmtQty(val: number | null | undefined, privacy = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (privacy) return '••••';
  const rounded = Math.round(val * 10000) / 10000;
  if (Math.abs(rounded - Math.round(rounded)) < 1e-6) {
    return NF_INT.format(Math.round(rounded));
  }
  return rounded.toFixed(4).replace(/\.?0+$/, '');
}

const DT_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getDateTimeFormatter(timeZone?: string): Intl.DateTimeFormat {
  const key = timeZone?.trim() || '__local__';
  let fmt = DT_FORMATTERS.get(key);
  if (!fmt) {
    const opts: Intl.DateTimeFormatOptions = {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    };
    if (key !== '__local__') {
      opts.timeZone = key;
    }
    try {
      fmt = new Intl.DateTimeFormat('en-CA', opts);
    } catch {
      delete opts.timeZone;
      fmt = new Intl.DateTimeFormat('en-CA', opts);
    }
    if (DT_FORMATTERS.size > 16) {
      DT_FORMATTERS.clear();
    }
    DT_FORMATTERS.set(key, fmt);
  }
  return fmt;
}

export function fmtDate(iso?: string): string {
  if (!iso) return '—';
  if (/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso.slice(0, 10);
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toISOString().slice(0, 10);
}

export function resolveTimezoneLabel(timezone: string): string {
  const tz = timezone.trim();
  if (!tz || tz === 'Asia/Shanghai' || tz === 'Asia/Hong_Kong' || tz === 'Asia/Chongqing') {
    return '北京时间 (UTC+8)';
  }
  if (tz === 'America/New_York' || tz === 'US/Eastern') {
    return '美东时间 (ET)';
  }
  return tz;
}

export function fmtDateTime(iso?: string | null, timeZone?: string): string {
  const raw = iso?.trim();
  if (!raw) return '—';
  // Normalize compact timezone offsets like "+0000" -> "+00:00" for cross-engine ISO parsing.
  const normalized = raw.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) return raw;
  const parts = getDateTimeFormatter(timeZone).formatToParts(new Date(ms));
  let y = '';
  let m = '';
  let d = '';
  let h = '';
  let min = '';
  let s = '';
  for (const p of parts) {
    if (p.type === 'year') y = p.value;
    else if (p.type === 'month') m = p.value;
    else if (p.type === 'day') d = p.value;
    else if (p.type === 'hour') h = p.value === '24' ? '00' : p.value;
    else if (p.type === 'minute') min = p.value;
    else if (p.type === 'second') s = p.value;
  }
  if (!y || !m || !d) return raw;
  return `${y}-${m}-${d} ${h}:${min}:${s}`;
}

export function fmtRelativeTime(isoStr: string | null | undefined): string {
  if (!isoStr) return '尚未同步';
  const t = Date.parse(isoStr);
  if (Number.isNaN(t)) return isoStr;
  const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (diffSec < 15) return '刚刚';
  if (diffSec < 60) return `${diffSec} 秒前`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  return `${Math.floor(hr / 24)} 天前`;
}

export function directionColor(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val === 0) {
    return 'var(--text-secondary)';
  }
  return val > 0 ? 'var(--market-up)' : 'var(--market-down)';
}

export function directionBg(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val === 0) {
    return 'var(--surface-subtle)';
  }
  return val > 0 ? 'var(--market-up-soft)' : 'var(--market-down-soft)';
}
