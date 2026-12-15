import type { UpDownMode } from '../context/PreferencesContext';

/**
 * Converts a hex (`#rgb` / `#rrggbb`) or CSS `rgb(...)` / `rgba(...)` string
 * into an `rgba(...)` string with the requested alpha opacity.
 */
export function colorWithAlpha(color: string, alpha: number): string {
  const c = (color || '').trim();
  if (c.startsWith('#')) {
    const raw = c.slice(1);
    const full =
      raw.length === 3
        ? raw
            .split('')
            .map((ch) => ch + ch)
            .join('')
        : raw;
    if (full.length === 6) {
      const r = parseInt(full.slice(0, 2), 16);
      const g = parseInt(full.slice(2, 4), 16);
      const b = parseInt(full.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    }
  }
  const m = c.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/);
  if (m) {
    return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})`;
  }
  return c || `rgba(138, 93, 36, ${alpha})`;
}

export type OverlayIndicatorSwatchKey =
  | 'ma5'
  | 'ma10'
  | 'ma20'
  | 'ma50'
  | 'ma120'
  | 'ma200'
  | 'ema12'
  | 'ema26'
  | 'boll'
  | 'vwap';

export const INDICATOR_SWATCH_PALETTE: Record<'light' | 'dark', Record<OverlayIndicatorSwatchKey, string>> = {
  light: {
    ma5: '#b26a00',
    ma10: '#0891b2',
    ma20: '#8a5d24',
    ma50: '#2457a6',
    ma120: '#9d446e',
    ma200: '#4e4a44',
    ema12: '#0f766e',
    ema26: '#c2590a',
    boll: '#2b5b84',
    vwap: '#a16207',
  },
  dark: {
    ma5: '#ffb224',
    ma10: '#22d3ee',
    ma20: '#d9a760',
    ma50: '#6ca6d9',
    ma120: '#e879a9',
    ma200: '#b7b1a6',
    ema12: '#2dd4bf',
    ema26: '#fb923c',
    boll: '#5eb0ff',
    vwap: '#eab308',
  },
};

export interface NovaChartPalette {
  isDark: boolean;
  upColor: string;
  downColor: string;
  lastBadgeText: string;
  downBadgeText: string;
  textColor: string;
  textMuted: string;
  textSecondary: string;
  surfaceRaised: string;
  borderStrong: string;
  crosshairLine: string;
  crosshairBadgeBg: string;
  crosshairBadgeBorder: string;
  crosshairBadgeText: string;
  ma5Color: string;
  ma10Color: string;
  ma20Color: string;
  ma50Color: string;
  ma120Color: string;
  ma200Color: string;
  ema12Color: string;
  ema26Color: string;
  bollColor: string;
  vwapColor: string;
  atrColor: string;
  rsi6Color: string;
  rsi12Color: string;
  rsi24Color: string;
  kdjKColor: string;
  kdjDColor: string;
  kdjJColor: string;
  avgCostColor: string;
  avgCostText: string;
  avgCostLabelBg: string;
  avgCostLabelBorder: string;
  hifoCostColor: string;
  hifoCostText: string;
  hifoCostLabelBg: string;
  hifoCostLabelBorder: string;
  targetColor: string;
  targetText: string;
  targetLabelBg: string;
  targetLabelBorder: string;
  accentColor: string;
  warningColor: string;
  infoColor: string;
  compareColor: string;
  sessionPreBg: string;
  sessionPostBg: string;
  sessionNightBg: string;
  fontFamily: string;
  gridColor: string;
  axisBorderColor: string;
  sepColor: string;
}

function readCssToken(styles: CSSStyleDeclaration | null, name: string, fallback: string): string {
  if (!styles) return fallback;
  const val = styles.getPropertyValue(name).trim();
  return val || fallback;
}

/**
 * Resolves Folio "Nova" chart/canvas palette from CSS custom properties with
 * deterministic fallbacks calibrated identically to `styles/index.css`.
 */
export function readNovaChartPalette(resolvedTheme: 'light' | 'dark', updown: UpDownMode): NovaChartPalette {
  const isDark = resolvedTheme === 'dark';
  const isCN = updown === 'cn';
  const rootStyles =
    typeof window !== 'undefined' && typeof document !== 'undefined'
      ? window.getComputedStyle(document.documentElement)
      : null;

  const fallbackGreen = isDark ? '#22d39a' : '#087046';
  const fallbackRed = isDark ? '#ff5c6c' : '#c2272d';
  const fallbackUp = isCN ? fallbackRed : fallbackGreen;
  const fallbackDown = isCN ? fallbackGreen : fallbackRed;

  const upColor = readCssToken(rootStyles, '--market-up', fallbackUp);
  const downColor = readCssToken(rootStyles, '--market-down', fallbackDown);
  const accentColor = readCssToken(rootStyles, '--accent', isDark ? '#d9a760' : '#8a5d24');
  const warningColor = readCssToken(rootStyles, '--status-warning', isDark ? '#ffb224' : '#8f5400');
  const infoColor = readCssToken(rootStyles, '--status-info', isDark ? '#6ca6d9' : '#2457a6');
  const textColor = readCssToken(rootStyles, '--text', isDark ? '#f4f1ea' : '#181715');
  const textSecondary = readCssToken(rootStyles, '--text-secondary', isDark ? '#b7b1a6' : '#4e4a44');
  const textMuted = readCssToken(rootStyles, '--text-muted', isDark ? '#878177' : '#635e55');
  const surfaceRaised = readCssToken(rootStyles, '--surface-raised', isDark ? '#1b1a17' : '#ffffff');
  const surfaceHover = readCssToken(rootStyles, '--surface-hover', isDark ? '#25231f' : '#eae6dc');
  const ctaBg = readCssToken(rootStyles, '--cta-bg', isDark ? '#f4f1ea' : '#1c1917');
  const borderBase = readCssToken(
    rootStyles,
    '--border',
    isDark ? 'rgba(245, 240, 232, 0.08)' : 'rgba(28, 25, 23, 0.085)'
  );
  const borderStrong = readCssToken(
    rootStyles,
    '--border-strong',
    isDark ? 'rgba(245, 240, 232, 0.15)' : 'rgba(28, 25, 23, 0.16)'
  );
  const swatches = INDICATOR_SWATCH_PALETTE[isDark ? 'dark' : 'light'];

  return {
    isDark,
    upColor,
    downColor,
    lastBadgeText: readCssToken(rootStyles, '--market-up-contrast', isDark ? '#061b12' : '#ffffff'),
    downBadgeText: readCssToken(rootStyles, '--market-down-contrast', isDark ? '#14120f' : '#ffffff'),
    textColor,
    textMuted,
    textSecondary,
    surfaceRaised,
    borderStrong,
    crosshairLine: colorWithAlpha(textSecondary, isDark ? 0.56 : 0.48),
    crosshairBadgeBg: isDark ? surfaceHover : ctaBg,
    crosshairBadgeBorder: isDark ? borderStrong : ctaBg,
    crosshairBadgeText: isDark ? textColor : readCssToken(rootStyles, '--cta-text', '#faf9f6'),
    ma5Color: warningColor,
    ma10Color: swatches.ma10,
    ma20Color: accentColor,
    ma50Color: infoColor,
    ma120Color: swatches.ma120,
    ma200Color: colorWithAlpha(textSecondary, 0.88),
    ema12Color: swatches.ema12,
    ema26Color: swatches.ema26,
    bollColor: swatches.boll,
    vwapColor: swatches.vwap,
    atrColor: swatches.ema12,
    rsi6Color: swatches.vwap,
    rsi12Color: infoColor,
    rsi24Color: accentColor,
    kdjKColor: warningColor,
    kdjDColor: infoColor,
    kdjJColor: swatches.ma120,
    avgCostColor: infoColor,
    avgCostText: isDark ? '#0b0d12' : '#ffffff',
    avgCostLabelBg: colorWithAlpha(infoColor, isDark ? 0.16 : 0.11),
    avgCostLabelBorder: colorWithAlpha(infoColor, isDark ? 0.42 : 0.32),
    hifoCostColor: warningColor,
    hifoCostText: isDark ? '#0b0d12' : '#ffffff',
    hifoCostLabelBg: colorWithAlpha(warningColor, isDark ? 0.16 : 0.11),
    hifoCostLabelBorder: colorWithAlpha(warningColor, isDark ? 0.42 : 0.32),
    targetColor: accentColor,
    targetText: readCssToken(rootStyles, '--accent-contrast', '#ffffff'),
    targetLabelBg: colorWithAlpha(accentColor, isDark ? 0.18 : 0.11),
    targetLabelBorder: colorWithAlpha(accentColor, isDark ? 0.44 : 0.32),
    accentColor,
    warningColor,
    infoColor,
    compareColor: swatches.boll,
    sessionPreBg: colorWithAlpha(infoColor, isDark ? 0.08 : 0.06),
    sessionPostBg: colorWithAlpha(accentColor, isDark ? 0.085 : 0.055),
    sessionNightBg: isDark ? 'rgba(148, 163, 184, 0.06)' : 'rgba(15, 23, 42, 0.038)',
    fontFamily: readCssToken(
      rootStyles,
      '--font-num',
      '"Plus Jakarta Sans Variable", "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", "PingFang SC", sans-serif'
    ),
    gridColor: colorWithAlpha(borderBase, isDark ? 0.06 : 0.065),
    axisBorderColor: colorWithAlpha(borderStrong, isDark ? 0.12 : 0.12),
    sepColor: borderBase,
  };
}
