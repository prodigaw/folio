import React, { useState } from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  EyeOff,
  Globe,
  RotateCcw,
  Sliders,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import {
  DEFAULT_KLINE_PARAMS,
  KLINE_INDICATOR_PRESETS,
  usePreferences,
  type KlineCandleStyle,
  type KlineChartSettings,
  type KlineCompareSymbol,
  type KlineIndicatorPreset,
  type KlineScaleType,
  type SubIndicator,
} from '../../context/PreferencesContext';
import { fmtPrice } from '../../utils/format';
import { INDICATOR_SWATCH_PALETTE } from '../../utils/themeTokens';
import { Badge, Button, Modal, SegmentedControl, Switch } from '../ui/Primitives';

export type OverlayLineKey =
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

export interface OverlayIndicatorMeta {
  key: OverlayLineKey;
  label: string;
  shortLabel: string;
  cssColor: string;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
}

export const OVERLAY_INDICATORS: OverlayIndicatorMeta[] = [
  { key: 'ma5', label: 'MA5 短期均线', shortLabel: 'MA5', cssColor: 'var(--status-warning)' },
  { key: 'ma10', label: 'MA10 均线', shortLabel: 'MA10', cssColor: '#06b6d4' },
  { key: 'ma20', label: 'MA20 月均线', shortLabel: 'MA20', cssColor: 'var(--accent)' },
  { key: 'ma50', label: 'MA50 季均线', shortLabel: 'MA50', cssColor: 'var(--status-info)' },
  { key: 'ma120', label: 'MA120 半年线', shortLabel: 'MA120', cssColor: '#ec4899' },
  { key: 'ma200', label: 'MA200 年线', shortLabel: 'MA200', cssColor: 'var(--text-secondary)' },
  { key: 'ema12', label: 'EMA12 指数均线', shortLabel: 'EMA12', cssColor: '#14b8a6' },
  { key: 'ema26', label: 'EMA26 指数均线', shortLabel: 'EMA26', cssColor: '#f97316' },
  { key: 'boll', label: 'BOLL 布林带', shortLabel: 'BOLL', cssColor: '#38bdf8', lineStyle: 'dashed' },
  { key: 'vwap', label: 'VWAP 均价', shortLabel: 'VWAP', cssColor: '#eab308', lineStyle: 'dotted' },
];

export const SUB_INDICATOR_OPTIONS: Array<{
  value: SubIndicator;
  label: string;
  shortLabel: string;
}> = [
  { value: 'none', label: '无', shortLabel: '无' },
  { value: 'macd', label: 'MACD', shortLabel: 'MACD' },
  { value: 'rsi', label: 'RSI', shortLabel: 'RSI' },
  { value: 'kdj', label: 'KDJ', shortLabel: 'KDJ' },
  { value: 'atr', label: 'ATR', shortLabel: 'ATR' },
];

const SCALE_OPTIONS: Array<{ value: KlineScaleType; label: string }> = [
  { value: 'normal', label: '线性' },
  { value: 'logarithm', label: '对数' },
  { value: 'percentage', label: '百分比' },
];

const STYLE_OPTIONS: Array<{ value: KlineCandleStyle; label: string }> = [
  { value: 'candle_solid', label: '实心K' },
  { value: 'candle_up_stroke', label: '空心阳线' },
  { value: 'ohlc', label: '美国线' },
  { value: 'area', label: '面积线' },
];

const COMPARE_OPTIONS: Array<{ value: KlineCompareSymbol; label: string }> = [
  { value: '', label: '不叠加' },
  { value: 'SPY', label: 'SPY' },
  { value: 'QQQ', label: 'QQQ' },
];

type ModalTab = 'indicators' | 'display';

export function countActiveKlineIndicators(
  settings: KlineChartSettings,
  subInd: SubIndicator,
  subInd2: SubIndicator = 'none'
): number {
  let count = 0;
  const keys = Object.keys(settings) as Array<keyof KlineChartSettings>;
  for (const k of keys) {
    if (settings[k]) count++;
  }
  if (subInd !== 'none') count++;
  if (subInd2 !== 'none' && subInd2 !== subInd) count++;
  return count;
}

export const ChartIndicatorModal: React.FC<{
  open: boolean;
  onClose: () => void;
  prevClose?: number | null;
  avgCost?: number | null;
  hifoNextCost?: number | null;
  analystTargetAvg?: number | null;
  executionsCount?: number;
  activeOrdersCount?: number;
  priceAlertsCount?: number;
  eventsCount?: number;
  extendedHours?: boolean;
  onToggleExtendedHours?: () => void;
  timezoneLabel?: string;
  degradedSourceHint?: string | null;
}> = ({
  open,
  onClose,
  prevClose,
  avgCost,
  hifoNextCost,
  analystTargetAvg,
  executionsCount = 0,
  activeOrdersCount = 0,
  priceAlertsCount = 0,
  eventsCount = 0,
  extendedHours,
  onToggleExtendedHours,
  timezoneLabel = '北京时间 (UTC+8)',
  degradedSourceHint,
}) => {
  const {
    resolvedTheme,
    privacy,
    klineExtendedHours,
    setKlineExtendedHours,
    klineScale,
    setKlineScale,
    klineStyle,
    setKlineStyle,
    klineCompare,
    setKlineCompare,
    klineRememberZoom,
    setKlineRememberZoom,
    klineZoomScales,
    resetKlineZoomScales,
    klineParams,
    updateKlineParams,
    resetKlineParams,
    klineSettings,
    updateKlineSettings,
    resetKlineSettings,
    applyKlinePreset,
    subInd,
    setSubInd,
    subInd2,
    setSubInd2,
  } = usePreferences();

  const [tab, setTab] = useState<ModalTab>('indicators');
  const savedZoomCount = Object.keys(klineZoomScales).length;

  const resolvedExtendedHours = extendedHours ?? klineExtendedHours;
  const handleToggleExtendedHours = () => {
    if (onToggleExtendedHours) {
      onToggleExtendedHours();
    } else {
      setKlineExtendedHours(!klineExtendedHours);
    }
  };

  const enabledCount = countActiveKlineIndicators(klineSettings, subInd, subInd2);
  const anyOverlayOn = OVERLAY_INDICATORS.some((item) => klineSettings[item.key]);
  const anyRefOn =
    klineSettings.avgCost ||
    klineSettings.hifoCost ||
    klineSettings.targetLine ||
    klineSettings.executions ||
    klineSettings.orders ||
    klineSettings.alerts ||
    klineSettings.events ||
    klineSettings.prevCloseLine;

  const clearAllOverlays = () => {
    updateKlineSettings({
      ma5: false,
      ma10: false,
      ma20: false,
      ma50: false,
      ma120: false,
      ma200: false,
      ema12: false,
      ema26: false,
      boll: false,
      vwap: false,
    });
  };

  const clearAllRefs = () => {
    updateKlineSettings({
      avgCost: false,
      hifoCost: false,
      targetLine: false,
      executions: false,
      orders: false,
      alerts: false,
      events: false,
      prevCloseLine: false,
    });
  };

  const pillBtnStyle = (active: boolean): React.CSSProperties =>
    active
      ? {
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--accent)',
          boxShadow: 'inset 0 0 0 1.5px var(--accent)',
        }
      : {
          backgroundColor: 'var(--surface-subtle)',
          color: 'var(--text-secondary)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        };

  const toggleChipStyle = (checked: boolean): React.CSSProperties =>
    checked
      ? {
          backgroundColor: 'var(--surface-raised)',
          color: 'var(--text)',
          boxShadow: 'inset 0 0 0 1.5px color-mix(in srgb, var(--accent) 55%, var(--border-strong))',
        }
      : {
          backgroundColor: 'var(--surface-subtle)',
          color: 'var(--text-secondary)',
          boxShadow: 'inset 0 0 0 1px var(--border)',
        };

  const renderLineSwatch = (color: string, lineStyle?: 'solid' | 'dashed' | 'dotted') => (
    <span
      aria-hidden="true"
      className="inline-block w-3.5 shrink-0"
      style={{ borderTop: `2.5px ${lineStyle || 'solid'} ${color}` }}
    />
  );

  // Compact dynamic short label reflecting custom MA/EMA/BOLL periods
  const resolveOverlayLabel = (item: OverlayIndicatorMeta): string => {
    switch (item.key) {
      case 'ma5':
        return `MA${klineParams.ma[0]}`;
      case 'ma10':
        return `MA${klineParams.ma[1]}`;
      case 'ma20':
        return `MA${klineParams.ma[2]}`;
      case 'ma50':
        return `MA${klineParams.ma[3]}`;
      case 'ma120':
        return `MA${klineParams.ma[4]}`;
      case 'ma200':
        return `MA${klineParams.ma[5]}`;
      case 'ema12':
        return `EMA${klineParams.ema[0]}`;
      case 'ema26':
        return `EMA${klineParams.ema[1]}`;
      case 'boll':
        return `BOLL(${klineParams.boll[0]})`;
      default:
        return item.shortLabel;
    }
  };

  const refItems: Array<{
    key: 'avgCost' | 'hifoCost' | 'targetLine' | 'executions' | 'orders' | 'alerts' | 'events' | 'prevCloseLine';
    label: string;
    shortLabel: string;
    swatchColor: string;
    swatchStyle?: 'solid' | 'dashed' | 'dotted';
    meta?: string | null;
  }> = [
    {
      key: 'avgCost',
      label: '均价成本线',
      shortLabel: '均价成本',
      swatchColor: 'var(--status-info)',
      swatchStyle: 'dashed',
      meta: !privacy && avgCost && avgCost > 0 ? fmtPrice(avgCost) : null,
    },
    {
      key: 'hifoCost',
      label: 'HIFO 首抵成本线',
      shortLabel: 'HIFO 首抵',
      swatchColor: 'var(--status-warning)',
      swatchStyle: 'dotted',
      meta: !privacy && hifoNextCost && hifoNextCost > 0 ? fmtPrice(hifoNextCost) : null,
    },
    {
      key: 'targetLine',
      label: '一致目标价线',
      shortLabel: '一致目标价',
      swatchColor: 'var(--accent)',
      swatchStyle: 'dashed',
      meta: analystTargetAvg && analystTargetAvg > 0 ? fmtPrice(analystTargetAvg) : null,
    },
    {
      key: 'prevCloseLine',
      label: '分时昨收参考线',
      shortLabel: '分时昨收',
      swatchColor: 'var(--text-muted)',
      swatchStyle: 'dashed',
      meta: prevClose && prevClose > 0 ? fmtPrice(prevClose) : null,
    },
    {
      key: 'executions',
      label: '历史买卖点标注',
      shortLabel: '买卖点 B/S',
      swatchColor: 'var(--market-up)',
      meta: executionsCount > 0 ? `${executionsCount}笔` : null,
    },
    {
      key: 'orders',
      label: '活跃挂单线',
      shortLabel: '活跃挂单',
      swatchColor: 'var(--market-up)',
      swatchStyle: 'dashed',
      meta: activeOrdersCount > 0 ? `${activeOrdersCount}笔` : null,
    },
    {
      key: 'alerts',
      label: '价格预警线',
      shortLabel: '价格预警',
      swatchColor: 'var(--status-warning)',
      swatchStyle: 'dotted',
      meta: priceAlertsCount > 0 ? `${priceAlertsCount}条` : null,
    },
    {
      key: 'events',
      label: '财报 / 除息 / 拆股标记',
      shortLabel: '财报/除息/拆股',
      swatchColor: 'var(--accent)',
      meta: eventsCount > 0 ? `${eventsCount}项` : null,
    },
  ];

  const paramInputClass =
    'h-7 w-full rounded-lg px-1 text-center text-xs font-semibold outline-none num';
  const paramInputStyle: React.CSSProperties = {
    backgroundColor: 'var(--surface-raised)',
    color: 'var(--text)',
    boxShadow: 'inset 0 0 0 1px var(--border)',
  };

  return (
    <Modal open={open} onClose={onClose} title="K 线图表指标与参考线管理" maxWidth="max-w-xl">
      <div className="space-y-4">
        {/* Compact Status Row: Extended Hours + Timezone + Active Count */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 h-7 text-[11.5px] font-medium"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <Clock className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
              <span style={{ color: 'var(--text-secondary)' }}>盘前/盘后/夜盘</span>
              <Switch checked={resolvedExtendedHours} onChange={handleToggleExtendedHours} label="盘前/盘后/夜盘" />
            </div>
            <span
              data-testid="kline-timezone-label"
              className="inline-flex items-center gap-1 rounded-full px-2.5 h-7 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                color: 'var(--text-muted)',
                boxShadow: 'inset 0 0 0 1px var(--border)',
              }}
            >
              <Globe className="h-3 w-3 shrink-0" />
              {timezoneLabel}
            </span>
            {degradedSourceHint && (
              <span
                data-testid="kline-degraded-hint"
                className="inline-flex items-center rounded-full px-2 h-7 text-[10.5px] font-semibold"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--status-warning) 16%, transparent)',
                  color: 'var(--status-warning)',
                }}
              >
                {degradedSourceHint}
              </span>
            )}
          </div>
          <Badge tone="accent">已启用 {enabledCount} 项</Badge>
        </div>

        {/* Clean 2-Tab Navigation: Daily Indicators vs Display & Parameters */}
        <SegmentedControl<ModalTab>
          size="sm"
          block
          value={tab}
          onChange={setTab}
          options={[
            { value: 'indicators', label: '指标与标注' },
            { value: 'display', label: '样式与参数' },
          ]}
        />

        {tab === 'indicators' ? (
          <div className="space-y-4 anim-fade">
            {/* 1. One-Tap Presets (single compact row) */}
            <section className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                <span>快捷方案</span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {(Object.keys(KLINE_INDICATOR_PRESETS) as KlineIndicatorPreset[]).map((presetKey) => {
                  const preset = KLINE_INDICATOR_PRESETS[presetKey];
                  const isMatch =
                    subInd === preset.subInd &&
                    (Object.keys(preset.settings) as Array<keyof KlineChartSettings>).every(
                      (k) => klineSettings[k] === preset.settings[k]
                    );
                  return (
                    <button
                      key={presetKey}
                      type="button"
                      onClick={() => applyKlinePreset(presetKey)}
                      title={preset.desc}
                      style={pillBtnStyle(isMatch)}
                      className="press h-8 rounded-xl px-2 text-xs font-semibold cursor-pointer truncate"
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 2. Main Pane Overlays (compact 2-col/5-col toggle chips) */}
            <section className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  <TrendingUp className="h-3.5 w-3.5" style={{ color: 'var(--status-warning)' }} />
                  <span>主图均线与通道</span>
                </div>
                {anyOverlayOn && (
                  <button
                    type="button"
                    onClick={clearAllOverlays}
                    className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer hover:underline"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <EyeOff className="h-3 w-3" /> 隐藏均线
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                {OVERLAY_INDICATORS.map((ind) => {
                  const checked = klineSettings[ind.key];
                  const swatchColor = INDICATOR_SWATCH_PALETTE[resolvedTheme]?.[ind.key] ?? ind.cssColor;
                  return (
                    <button
                      key={ind.key}
                      type="button"
                      role="switch"
                      aria-checked={checked}
                      aria-label={ind.label}
                      onClick={() => updateKlineSettings({ [ind.key]: !checked })}
                      style={toggleChipStyle(checked)}
                      className="press flex items-center justify-between gap-1.5 h-8 rounded-xl px-2.5 text-xs font-semibold cursor-pointer transition-colors"
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                        {renderLineSwatch(swatchColor, ind.lineStyle)}
                        <span className="truncate">{resolveOverlayLabel(ind)}</span>
                      </span>
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 rounded-full shrink-0"
                        style={{
                          backgroundColor: checked ? 'var(--accent)' : 'var(--border-strong)',
                        }}
                      />
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 3. Sub-Panes (VOL + Sub 1 + Optional Sub 2 unified together) */}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  <Activity className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                  <span>副图指标</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={klineSettings.volume}
                  aria-label="成交量柱状图"
                  onClick={() => updateKlineSettings({ volume: !klineSettings.volume })}
                  style={pillBtnStyle(klineSettings.volume)}
                  className="press inline-flex items-center gap-1.5 h-6 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer"
                >
                  <BarChart3 className="h-3 w-3" />
                  <span>VOL 成交量</span>
                </button>
              </div>
              <div
                className="rounded-2xl p-2.5 space-y-2"
                style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold shrink-0" style={{ color: 'var(--text-secondary)' }}>
                    主副图
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {SUB_INDICATOR_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setSubInd(opt.value);
                          if (opt.value !== 'none' && subInd2 === opt.value) {
                            setSubInd2('none');
                          }
                        }}
                        style={pillBtnStyle(subInd === opt.value)}
                        className="press h-7 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer"
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div
                  className="flex items-center justify-between gap-2 pt-2"
                  style={{ borderTop: '1px solid var(--border)' }}
                >
                  <span className="text-[11.5px] font-semibold shrink-0" style={{ color: 'var(--text-muted)' }}>
                    叠加副图
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {SUB_INDICATOR_OPTIONS.filter((opt) => opt.value === 'none' || opt.value !== subInd).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setSubInd2(opt.value)}
                        style={pillBtnStyle(subInd2 === opt.value)}
                        className="press h-6 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer"
                      >
                        {opt.shortLabel}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            {/* 4. Position Cost, Orders, Alerts & Corporate Event Overlays (compact 2-col chips) */}
            <section className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  <Target className="h-3.5 w-3.5" style={{ color: 'var(--status-info)' }} />
                  <span>持仓参考线与图面标注</span>
                </div>
                {anyRefOn && (
                  <button
                    type="button"
                    onClick={clearAllRefs}
                    className="text-[11px] font-medium cursor-pointer hover:underline"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    全部关闭
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {refItems.map((item) => {
                  const checked = klineSettings[item.key];
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="switch"
                      aria-checked={checked}
                      aria-label={item.label}
                      onClick={() => updateKlineSettings({ [item.key]: !checked })}
                      style={toggleChipStyle(checked)}
                      className="press flex items-center justify-between gap-2 h-9 rounded-xl px-3 text-xs font-semibold cursor-pointer transition-colors"
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                        {renderLineSwatch(item.swatchColor, item.swatchStyle)}
                        <span className="truncate">{item.shortLabel}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 shrink-0 num">
                        {item.meta && (
                          <span className="text-[10.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                            {item.meta}
                          </span>
                        )}
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 rounded-full"
                          style={{
                            backgroundColor: checked ? 'var(--accent)' : 'var(--border-strong)',
                          }}
                        />
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        ) : (
          <div className="space-y-4 anim-fade">
            {/* Display Settings: Scale, Style, Compare & Extended-Hours Shading */}
            <section
              className="rounded-2xl p-3 space-y-2.5 text-xs"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  Y 轴坐标
                </span>
                <div className="flex items-center gap-1">
                  {SCALE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setKlineScale(opt.value)}
                      style={pillBtnStyle(klineScale === opt.value)}
                      className="press h-7 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="flex flex-wrap items-center justify-between gap-2 pt-2.5"
                style={{ borderTop: '1px solid var(--border)' }}
              >
                <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  K 线形态
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  {STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setKlineStyle(opt.value)}
                      style={pillBtnStyle(klineStyle === opt.value)}
                      className="press h-7 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="flex flex-wrap items-center justify-between gap-2 pt-2.5"
                style={{ borderTop: '1px solid var(--border)' }}
              >
                <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  主图叠加对比
                </span>
                <div className="flex items-center gap-1">
                  {COMPARE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value || 'none'}
                      type="button"
                      onClick={() => setKlineCompare(opt.value)}
                      style={pillBtnStyle(klineCompare === opt.value)}
                      className="press h-7 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="flex items-center justify-between gap-2 pt-2.5"
                style={{ borderTop: '1px solid var(--border)' }}
              >
                <div>
                  <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    盘前/盘后/夜盘背景色带
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    开启全时段时以淡色区分盘前、盘后与夜盘时段
                  </div>
                </div>
                <Switch
                  checked={klineSettings.sessionBands}
                  onChange={(v) => updateKlineSettings({ sessionBands: v })}
                  label="盘前盘后夜盘时段色带"
                />
              </div>

              <div
                className="flex items-center justify-between gap-2 pt-2.5"
                style={{ borderTop: '1px solid var(--border)' }}
              >
                <div className="min-w-0">
                  <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    自动保留上次缩放比例
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    按周期（日线、周线、分时等）记住上次缩放比例，切换标的和刷新后自动还原
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {savedZoomCount > 0 && (
                    <button
                      type="button"
                      onClick={resetKlineZoomScales}
                      className="text-[11px] font-medium cursor-pointer hover:underline"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      重置缩放 ({savedZoomCount})
                    </button>
                  )}
                  <Switch
                    checked={klineRememberZoom}
                    onChange={setKlineRememberZoom}
                    label="自动保留上次缩放比例"
                  />
                </div>
              </div>
            </section>

            {/* Custom Indicator Parameters */}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  <Sliders className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                  指标周期参数
                </span>
                <button
                  type="button"
                  onClick={resetKlineParams}
                  className="text-[11px] font-medium cursor-pointer hover:underline"
                  style={{ color: 'var(--text-muted)' }}
                >
                  重置参数
                </button>
              </div>
              <div
                className="rounded-2xl p-3 space-y-2.5 text-xs"
                style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    MA 均线（6 条周期）
                  </div>
                  <div className="grid grid-cols-6 gap-1.5">
                    {klineParams.ma.map((v, idx) => (
                      <input
                        key={`ma-${idx}`}
                        type="number"
                        min={2}
                        max={500}
                        aria-label={`MA周期${idx + 1}`}
                        value={v}
                        onChange={(e) => {
                          const next = [...klineParams.ma] as typeof klineParams.ma;
                          next[idx] = Math.max(
                            2,
                            Math.min(500, Math.round(Number(e.target.value) || DEFAULT_KLINE_PARAMS.ma[idx]))
                          );
                          updateKlineParams({ ma: next });
                        }}
                        className={paramInputClass}
                        style={paramInputStyle}
                      />
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      EMA (快, 慢) · BOLL (N, K)
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {([0, 1] as const).map((idx) => (
                        <input
                          key={`ema-${idx}`}
                          type="number"
                          min={2}
                          max={200}
                          aria-label={`EMA${idx + 1}`}
                          value={klineParams.ema[idx]}
                          onChange={(e) => {
                            const next = [...klineParams.ema] as [number, number];
                            next[idx] = Math.max(
                              2,
                              Math.min(200, Math.round(Number(e.target.value) || DEFAULT_KLINE_PARAMS.ema[idx]))
                            );
                            updateKlineParams({ ema: next });
                          }}
                          className={paramInputClass}
                          style={paramInputStyle}
                        />
                      ))}
                      <input
                        type="number"
                        min={5}
                        max={100}
                        aria-label="BOLL周期"
                        value={klineParams.boll[0]}
                        onChange={(e) =>
                          updateKlineParams({
                            boll: [
                              Math.max(5, Math.min(100, Math.round(Number(e.target.value) || 20))),
                              klineParams.boll[1],
                            ],
                          })
                        }
                        className={paramInputClass}
                        style={paramInputStyle}
                      />
                      <input
                        type="number"
                        step="0.5"
                        min={1}
                        max={5}
                        aria-label="BOLL标准差"
                        value={klineParams.boll[1]}
                        onChange={(e) =>
                          updateKlineParams({
                            boll: [klineParams.boll[0], Math.max(1, Math.min(5, Number(e.target.value) || 2))],
                          })
                        }
                        className={paramInputClass}
                        style={paramInputStyle}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      MACD (快, 慢, 信号)
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {([0, 1, 2] as const).map((idx) => (
                        <input
                          key={`macd-${idx}`}
                          type="number"
                          min={2}
                          max={200}
                          aria-label={`MACD参数${idx + 1}`}
                          value={klineParams.macd[idx]}
                          onChange={(e) => {
                            const next = [...klineParams.macd] as [number, number, number];
                            next[idx] = Math.max(
                              2,
                              Math.min(200, Math.round(Number(e.target.value) || DEFAULT_KLINE_PARAMS.macd[idx]))
                            );
                            updateKlineParams({ macd: next });
                          }}
                          className={paramInputClass}
                          style={paramInputStyle}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    RSI · ATR · KDJ (N, M1, M2)
                  </div>
                  <div className="grid grid-cols-5 gap-1.5">
                    <input
                      type="number"
                      min={2}
                      max={100}
                      aria-label="RSI周期"
                      value={klineParams.rsi}
                      onChange={(e) =>
                        updateKlineParams({ rsi: Math.max(2, Math.min(100, Math.round(Number(e.target.value) || 14))) })
                      }
                      className={paramInputClass}
                      style={paramInputStyle}
                    />
                    <input
                      type="number"
                      min={2}
                      max={100}
                      aria-label="ATR周期"
                      value={klineParams.atr}
                      onChange={(e) =>
                        updateKlineParams({ atr: Math.max(2, Math.min(100, Math.round(Number(e.target.value) || 14))) })
                      }
                      className={paramInputClass}
                      style={paramInputStyle}
                    />
                    {([0, 1, 2] as const).map((idx) => (
                      <input
                        key={`kdj-${idx}`}
                        type="number"
                        min={1}
                        max={100}
                        aria-label={`KDJ参数${idx + 1}`}
                        value={klineParams.kdj[idx]}
                        onChange={(e) => {
                          const next = [...klineParams.kdj] as [number, number, number];
                          next[idx] = Math.max(
                            1,
                            Math.min(100, Math.round(Number(e.target.value) || DEFAULT_KLINE_PARAMS.kdj[idx]))
                          );
                          updateKlineParams({ kdj: next });
                        }}
                        className={paramInputClass}
                        style={paramInputStyle}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* Footer Actions */}
        <div
          className="pt-3 flex items-center justify-between gap-3"
          style={{ borderTop: '1px solid var(--border)' }}
        >
          <Button variant="ghost" size="sm" onClick={resetKlineSettings}>
            <RotateCcw className="h-3.5 w-3.5" />
            恢复默认
          </Button>
          <Button variant="primary" size="sm" onClick={onClose}>
            完成并应用
          </Button>
        </div>
      </div>
    </Modal>
  );
};
