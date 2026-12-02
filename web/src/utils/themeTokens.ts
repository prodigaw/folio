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
  return c || `rgba(91, 77, 255, ${alpha})`;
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
    ma20: '#5b4dff',
    ma50: '#2563eb',
    ma120: '#db2777',
    ma200: '#434a5a',
    ema12: '#0d9488',
    ema26: '#ea580c',
    boll: '#0284c7',
    vwap: '#ca8a04',
  },
  dark: {
    ma5: '#ffb224',
    ma10: '#22d3ee',
    ma20: '#8b7dff',
    ma50: '#5eb0ff',
    ma120: '#f472b6',
    ma200: '#adb3c0',
    ema12: '#14b8a6',
    ema26: '#fb923c',
    boll: '#38bdf8',
    vwap: '#eab308',
  },
};

export interface NovaChartPalette {
  isDark: boolean;
  upColor: string;
  downColor: string;
  lastBadgeText: string;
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

  const fallbackGreen = isDark ? '#22d39a' : '#0b8756';
  const fallbackRed = isDark ? '#ff5c6c' : '#d9383e';
  const fallbackUp = isCN ? fallbackRed : fallbackGreen;
  const fallbackDown = isCN ? fallbackGreen : fallbackRed;

  const upColor = readCssToken(rootStyles, '--market-up', fallbackUp);
  const downColor = readCssToken(rootStyles, '--market-down', fallbackDown);
  const accentColor = readCssToken(rootStyles, '--accent', isDark ? '#8b7dff' : '#5b4dff');
  const warningColor = readCssToken(rootStyles, '--status-warning', isDark ? '#ffb224' : '#b26a00');
  const infoColor = readCssToken(rootStyles, '--status-info', isDark ? '#5eb0ff' : '#2563eb');
  const textColor = readCssToken(rootStyles, '--text', isDark ? '#f4f5f7' : '#0b0d12');
  const textSecondary = readCssToken(rootStyles, '--text-secondary', isDark ? '#adb3c0' : '#434a5a');
  const textMuted = readCssToken(rootStyles, '--text-muted', isDark ? '#8790a2' : '#5e6573');
  const surfaceRaised = readCssToken(rootStyles, '--surface-raised', isDark ? '#151820' : '#ffffff');
  const borderStrong = readCssToken(
    rootStyles,
    '--border-strong',
    isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 18, 30, 0.15)'
  );
  const swatches = INDICATOR_SWATCH_PALETTE[isDark ? 'dark' : 'light'];

  return {
    isDark,
    upColor,
    downColor,
    lastBadgeText: readCssToken(rootStyles, '--market-up-contrast', isDark ? '#061b12' : '#ffffff'),
    textColor,
    textMuted,
    textSecondary,
    surfaceRaised,
    borderStrong,
    crosshairLine: colorWithAlpha(textSecondary, isDark ? 0.58 : 0.5),
    crosshairBadgeBg: isDark ? '#232836' : '#1f2430',
    crosshairBadgeBorder: isDark ? 'rgba(255, 255, 255, 0.14)' : '#1f2430',
    crosshairBadgeText: '#f4f5f7',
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
      '"Inter", "SF Pro Display", -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", "PingFang SC", sans-serif'
    ),
    gridColor: isDark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(15, 23, 42, 0.075)',
    axisBorderColor: isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.12)',
    sepColor: isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.1)',
  };
}
