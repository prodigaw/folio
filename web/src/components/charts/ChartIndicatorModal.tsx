import React, { useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  EyeOff,
  GitCompare,
  Globe,
  Layers,
  Receipt,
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
import { Badge, Button, Modal, Switch } from '../ui/Primitives';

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
  desc: string;
  color: string;
  cssColor: string;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  defaultHint?: string;
}

export const OVERLAY_INDICATORS: OverlayIndicatorMeta[] = [
  {
    key: 'ma5',
    label: 'MA5 短期均线',
    shortLabel: 'MA5',
    desc: '5 周期简单移动均线，捕捉超短线节奏',
    color: '#ffb224',
    cssColor: 'var(--status-warning)',
    defaultHint: '原默认黄线',
  },
  {
    key: 'ma10',
    label: 'MA10 均线',
    shortLabel: 'MA10',
    desc: '10 周期简单移动均线，短线强弱分界',
    color: '#06b6d4',
    cssColor: '#06b6d4',
  },
  {
    key: 'ma20',
    label: 'MA20 月均线',
    shortLabel: 'MA20',
    desc: '20 周期简单移动均线，波段趋势中枢',
    color: '#8b7dff',
    cssColor: 'var(--accent)',
    defaultHint: '原默认紫线',
  },
  {
    key: 'ma50',
    label: 'MA50 季均线',
    shortLabel: 'MA50',
    desc: '50 周期机构常用中期趋势支撑/阻力线',
    color: '#5eb0ff',
    cssColor: 'var(--status-info)',
  },
  {
    key: 'ma120',
    label: 'MA120 半年线',
    shortLabel: 'MA120',
    desc: '120 周期中长期多空趋势生命线',
    color: '#ec4899',
    cssColor: '#ec4899',
  },
  {
    key: 'ma200',
    label: 'MA200 年线',
    shortLabel: 'MA200',
    desc: '200 周期经典牛熊分界线',
    color: '#a3a9b6',
    cssColor: 'var(--text-secondary)',
  },
  {
    key: 'ema12',
    label: 'EMA12 指数均线',
    shortLabel: 'EMA12',
    desc: '对近期价格更敏感的 12 周期快线',
    color: '#14b8a6',
    cssColor: '#14b8a6',
  },
  {
    key: 'ema26',
    label: 'EMA26 指数均线',
    shortLabel: 'EMA26',
    desc: 'MACD 基准 26 周期指数移动均线',
    color: '#f97316',
    cssColor: '#f97316',
  },
  {
    key: 'boll',
    label: 'BOLL (20, 2) 布林带',
    shortLabel: 'BOLL',
    desc: '上轨 / 中轨 / 下轨波动通道，判断超买超卖与收口',
    color: '#38bdf8',
    cssColor: '#38bdf8',
    lineStyle: 'dashed',
  },
  {
    key: 'vwap',
    label: 'VWAP 成交量加权均价',
    shortLabel: 'VWAP',
    desc: '结合成交量的真实持仓成本锚点（分时按美东交易日重置）',
    color: '#eab308',
    cssColor: '#eab308',
    lineStyle: 'dotted',
  },
];

export const SUB_INDICATOR_OPTIONS: Array<{
  value: SubIndicator;
  label: string;
  shortLabel: string;
  desc: string;
}> = [
  { value: 'none', label: '无副图', shortLabel: '无副图', desc: '最大化主图 K 线可视面积' },
  { value: 'macd', label: 'MACD (12, 26, 9)', shortLabel: 'MACD', desc: 'DIF / DEA 与多空动能柱' },
  { value: 'rsi', label: 'RSI (14)', shortLabel: 'RSI(14)', desc: '相对强弱指标，含 70 / 30 超买超卖参考线' },
  { value: 'kdj', label: 'KDJ (9, 3, 3)', shortLabel: 'KDJ', desc: '随机震荡 K / D / J 线，含 80 / 20 参考线' },
  { value: 'atr', label: 'ATR (14)', shortLabel: 'ATR(14)', desc: '平均真实波幅，衡量近期价格波动剧烈程度' },
];

const SCALE_OPTIONS: Array<{ value: KlineScaleType; label: string }> = [
  { value: 'normal', label: '线性坐标' },
  { value: 'logarithm', label: '对数坐标' },
  { value: 'percentage', label: '百分比' },
];

const STYLE_OPTIONS: Array<{ value: KlineCandleStyle; label: string }> = [
  { value: 'candle_solid', label: '实心K线' },
  { value: 'candle_up_stroke', label: '空心阳线' },
  { value: 'ohlc', label: '美国线' },
  { value: 'area', label: '面积线' },
];

const COMPARE_OPTIONS: Array<{ value: KlineCompareSymbol; label: string }> = [
  { value: '', label: '不叠加' },
  { value: 'SPY', label: '叠加 SPY' },
  { value: 'QQQ', label: '叠加 QQQ' },
];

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
    privacy,
    klineRange,
    klineExtendedHours,
    setKlineExtendedHours,
    klineScale,
    setKlineScale,
    klineStyle,
    setKlineStyle,
    klineCompare,
    setKlineCompare,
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

  const [paramsOpen, setParamsOpen] = useState(false);

  const isIntraday =
    klineRange === 'intraday' ||
    klineRange === '1m' ||
    klineRange === '5m' ||
    klineRange === '15m' ||
    klineRange === '30m' ||
    klineRange === '60m';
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
      sessionBands: false,
    });
  };

  const renderLineSwatch = (color: string, lineStyle?: 'solid' | 'dashed' | 'dotted') => (
    <span
      aria-hidden="true"
      className="inline-block w-5 shrink-0"
      style={{
        borderTop: `2.5px ${lineStyle || 'solid'} ${color}`,
      }}
    />
  );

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

  return (
    <Modal open={open} onClose={onClose} title="K 线图表指标与参考线管理" maxWidth="max-w-2xl">
      <div className="space-y-5">
        {/* Extended Hours Toggle, Timezone Hint & Active Count */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center gap-2 rounded-full px-3 h-8 text-xs font-medium"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <Clock className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span style={{ color: 'var(--text-secondary)' }}>盘前盘后</span>
              {!isIntraday && (
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  分钟/分时生效
                </span>
              )}
              <Switch checked={resolvedExtendedHours} onChange={handleToggleExtendedHours} label="盘前盘后" />
            </div>
            <div
              data-testid="kline-timezone-label"
              className="inline-flex items-center gap-1.5 rounded-full px-3 h-8 text-[11.5px] font-medium"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                color: 'var(--text-secondary)',
                boxShadow: 'inset 0 0 0 1px var(--border)',
              }}
            >
              <Globe className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <span>图表时间：{timezoneLabel}</span>
            </div>
            {degradedSourceHint && (
              <span
                data-testid="kline-degraded-hint"
                className="inline-flex items-center rounded-full px-2.5 h-8 text-[11px] font-semibold"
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

        {/* Scale, Style & Benchmark Compare */}
        <section className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
            <GitCompare className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            <span>坐标轴、蜡烛形态与大盘对比</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div
              className="rounded-2xl p-3 space-y-2"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                Y 轴坐标刻度
              </div>
              <div className="flex flex-wrap gap-1.5">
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
              className="rounded-2xl p-3 space-y-2"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                K 线绘制形态
              </div>
              <div className="flex flex-wrap gap-1.5">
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
              className="rounded-2xl p-3 space-y-2"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                主图大盘叠加
              </div>
              <div className="flex flex-wrap gap-1.5">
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
          </div>
        </section>

        {/* Preset Quick Schemes */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span>一键预设方案</span>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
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
                  className="press text-left rounded-2xl p-2.5 transition-all cursor-pointer"
                  style={
                    isMatch
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          boxShadow: 'inset 0 0 0 1.5px var(--accent)',
                        }
                      : {
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }
                  }
                >
                  <div
                    className="text-xs font-semibold"
                    style={{ color: isMatch ? 'var(--accent)' : 'var(--text)' }}
                  >
                    {preset.label}
                  </div>
                  <div
                    className="text-[11px] mt-0.5 leading-snug line-clamp-2"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {preset.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Position Cost Basis, Active Orders, Price Alerts & Corporate Events */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              <Target className="h-3.5 w-3.5" style={{ color: 'var(--status-info)' }} />
              <span>持仓成本线、挂单预警与图面标注</span>
            </div>
            <button
              type="button"
              onClick={clearAllRefs}
              className="text-[11px] font-medium cursor-pointer hover:underline"
              style={{ color: 'var(--text-muted)' }}
            >
              关闭参考线
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div
              className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  {renderLineSwatch('var(--status-info)', 'dashed')}
                  <span>均价成本线</span>
                  {!privacy && avgCost && avgCost > 0 ? (
                    <Badge tone="info">{fmtPrice(avgCost)}</Badge>
                  ) : null}
                </div>
                <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  {avgCost && avgCost > 0 ? '跨账户综合持仓均价（含相对现价偏离%）' : '买入建仓后自动在主图显示'}
                </p>
              </div>
              <Switch
                checked={klineSettings.avgCost}
                onChange={(v) => updateKlineSettings({ avgCost: v })}
                label="均价成本线"
              />
            </div>

            <div
              className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  {renderLineSwatch('var(--status-warning)', 'dotted')}
                  <span>HIFO 首抵成本线</span>
                  {!privacy && hifoNextCost && hifoNextCost > 0 ? (
                    <Badge tone="warning">{fmtPrice(hifoNextCost)}</Badge>
                  ) : null}
                </div>
                <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  {hifoNextCost && hifoNextCost > 0
                    ? 'HIFO 规则下优先抵扣的高成本税批'
                    : '多批次持仓时显示首卖税务成本'}
                </p>
              </div>
              <Switch
                checked={klineSettings.hifoCost}
                onChange={(v) => updateKlineSettings({ hifoCost: v })}
                label="HIFO 首抵成本线"
              />
            </div>

            <div
              className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  {renderLineSwatch('var(--accent)', 'dashed')}
                  <span>一致目标价线</span>
                  {analystTargetAvg && analystTargetAvg > 0 ? (
                    <Badge tone="accent">{fmtPrice(analystTargetAvg)}</Badge>
                  ) : null}
                </div>
                <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  华尔街卖方分析师平均目标价及潜在空间
                </p>
              </div>
              <Switch
                checked={klineSettings.targetLine}
                onChange={(v) => updateKlineSettings({ targetLine: v })}
                label="一致目标价线"
              />
            </div>

            <div
              className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <Layers className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--market-up)' }} />
                  <span>历史买卖点标注</span>
                  {executionsCount > 0 && <Badge tone="neutral">{executionsCount} 笔</Badge>}
                </div>
                <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  按 K 线智能聚合标记买入 (B) / 卖出 (S) 价位
                </p>
              </div>
              <Switch
                checked={klineSettings.executions}
                onChange={(v) => updateKlineSettings({ executions: v })}
                label="历史买卖点标注"
              />
            </div>

            <div
              className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <Receipt className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--market-up)' }} />
                  <span>活跃挂单线</span>
                  {activeOrdersCount > 0 && <Badge tone="info">{activeOrdersCount} 笔</Badge>}
                </div>
                <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  在主图标注当前标的未成交的限价 / 止损挂单
                </p>
              </div>
              <Switch
                checked={klineSettings.orders}
                onChange={(v) => updateKlineSettings({ orders: v })}
                label="活跃挂单线"
              />
            </div>

            <div
              className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <Bell className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
                  <span>价格预警线</span>
                  {priceAlertsCount > 0 && <Badge tone="warning">{priceAlertsCount} 条</Badge>}
                </div>
                <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  展示当前标的已启用的高/低价预警触发线
                </p>
              </div>
              <Switch
                checked={klineSettings.alerts}
                onChange={(v) => updateKlineSettings({ alerts: v })}
                label="价格预警线"
              />
            </div>

            <div
              className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <CalendarClock className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                  <span>财报 / 除息 / 拆股标记</span>
                  {eventsCount > 0 && <Badge tone="neutral">{eventsCount} 项</Badge>}
                </div>
                <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  在日/周/月 K 底部标注 E(财报) / D(除息) / S(拆股)
                </p>
              </div>
              <Switch
                checked={klineSettings.events}
                onChange={(v) => updateKlineSettings({ events: v })}
                label="财报 / 除息 / 拆股标记"
              />
            </div>

            <div
              className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <Clock className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                  <span>盘前盘后时段色带</span>
                </div>
                <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  分钟级开启盘前盘后时以淡色背景区分常规盘
                </p>
              </div>
              <Switch
                checked={klineSettings.sessionBands}
                onChange={(v) => updateKlineSettings({ sessionBands: v })}
                label="盘前盘后时段色带"
              />
            </div>

            <div
              className="sm:col-span-2 flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <BarChart3 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                  <span>成交量柱状图 (Volume)</span>
                </div>
                <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  在独立 VOL 副图区域展示涨跌配色成交量柱与均量线（支持拖拽调高）
                </p>
              </div>
              <Switch
                checked={klineSettings.volume}
                onChange={(v) => updateKlineSettings({ volume: v })}
                label="成交量柱状图"
              />
            </div>
          </div>
        </section>

        {/* Main Pane Moving Averages & Channels */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              <TrendingUp className="h-3.5 w-3.5" style={{ color: 'var(--status-warning)' }} />
              <span>主图均线与通道指标</span>
            </div>
            {anyOverlayOn && (
              <button
                type="button"
                onClick={clearAllOverlays}
                className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer hover:underline"
                style={{ color: 'var(--text-muted)' }}
              >
                <EyeOff className="h-3 w-3" /> 全部隐藏均线
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {OVERLAY_INDICATORS.map((ind) => {
              const checked = klineSettings[ind.key];
              return (
                <div
                  key={ind.key}
                  className="flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 transition-colors"
                  style={{
                    backgroundColor: checked ? 'var(--surface-raised)' : 'var(--surface-subtle)',
                    boxShadow: checked
                      ? 'inset 0 0 0 1px var(--border-strong)'
                      : 'inset 0 0 0 1px var(--border)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[13px] font-semibold">
                      {renderLineSwatch(ind.cssColor, ind.lineStyle)}
                      <span className="truncate">{ind.label}</span>
                      {ind.defaultHint && <Badge tone="neutral">{ind.defaultHint}</Badge>}
                    </div>
                    <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                      {ind.desc}
                    </p>
                  </div>
                  <Switch
                    checked={checked}
                    onChange={(v) => updateKlineSettings({ [ind.key]: v })}
                    label={ind.label}
                  />
                </div>
              );
            })}
          </div>
        </section>

        {/* Sub-Pane Technical Indicator (Primary + Optional Secondary) */}
        <section className="space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
            <Activity className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            <span>副图技术指标（支持双副图叠加）</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {SUB_INDICATOR_OPTIONS.map((opt) => {
              const active = subInd === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setSubInd(opt.value);
                    if (opt.value !== 'none' && subInd2 === opt.value) {
                      setSubInd2('none');
                    }
                  }}
                  className="press text-left rounded-2xl px-3.5 py-2.5 cursor-pointer transition-all"
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          boxShadow: 'inset 0 0 0 1.5px var(--accent)',
                        }
                      : {
                          backgroundColor: 'var(--surface-subtle)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }
                  }
                >
                  <div
                    className="text-[12.5px] font-semibold"
                    style={{ color: active ? 'var(--accent)' : 'var(--text)' }}
                  >
                    {opt.label}
                  </div>
                  <div className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--text-muted)' }}>
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              第二副图叠加
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {SUB_INDICATOR_OPTIONS.filter((opt) => opt.value === 'none' || opt.value !== subInd).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setSubInd2(opt.value)}
                  style={pillBtnStyle(subInd2 === opt.value)}
                  className="press h-7 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer"
                >
                  {opt.shortLabel}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Collapsible Custom Indicator Parameters */}
        <section className="space-y-2">
          <button
            type="button"
            onClick={() => setParamsOpen((v) => !v)}
            className="w-full flex items-center justify-between rounded-2xl px-3.5 py-2.5 text-xs font-semibold cursor-pointer hover:bg-[var(--surface-hover)]"
            style={{
              backgroundColor: 'var(--surface-subtle)',
              color: 'var(--text-secondary)',
              boxShadow: 'inset 0 0 0 1px var(--border)',
            }}
          >
            <span className="inline-flex items-center gap-1.5">
              <Sliders className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              自定义指标周期参数（MA / EMA / BOLL / MACD / RSI / KDJ / ATR）
            </span>
            {paramsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>

          {paramsOpen && (
            <div
              className="rounded-2xl p-3.5 space-y-3 text-xs anim-fade"
              style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 num">
                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    MA 均线周期（6 条）
                  </div>
                  <div className="grid grid-cols-6 gap-1">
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
                          next[idx] = Math.max(2, Math.min(500, Math.round(Number(e.target.value) || DEFAULT_KLINE_PARAMS.ma[idx])));
                          updateKlineParams({ ma: next });
                        }}
                        className="h-7 w-full rounded-lg px-1.5 text-center text-xs font-semibold outline-none"
                        style={{
                          backgroundColor: 'var(--surface-raised)',
                          color: 'var(--text)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      />
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    EMA 快/慢线 · BOLL (周期, 倍数)
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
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
                          next[idx] = Math.max(2, Math.min(200, Math.round(Number(e.target.value) || DEFAULT_KLINE_PARAMS.ema[idx])));
                          updateKlineParams({ ema: next });
                        }}
                        className="h-7 w-full rounded-lg px-1.5 text-center text-xs font-semibold outline-none"
                        style={{
                          backgroundColor: 'var(--surface-raised)',
                          color: 'var(--text)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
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
                      className="h-7 w-full rounded-lg px-1.5 text-center text-xs font-semibold outline-none"
                      style={{
                        backgroundColor: 'var(--surface-raised)',
                        color: 'var(--text)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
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
                          boll: [
                            klineParams.boll[0],
                            Math.max(1, Math.min(5, Number(e.target.value) || 2)),
                          ],
                        })
                      }
                      className="h-7 w-full rounded-lg px-1.5 text-center text-xs font-semibold outline-none"
                      style={{
                        backgroundColor: 'var(--surface-raised)',
                        color: 'var(--text)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    MACD (快线, 慢线, 信号)
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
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
                          next[idx] = Math.max(2, Math.min(200, Math.round(Number(e.target.value) || DEFAULT_KLINE_PARAMS.macd[idx])));
                          updateKlineParams({ macd: next });
                        }}
                        className="h-7 w-full rounded-lg px-1.5 text-center text-xs font-semibold outline-none"
                        style={{
                          backgroundColor: 'var(--surface-raised)',
                          color: 'var(--text)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      />
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    RSI · ATR · KDJ (N, M1, M2)
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    <input
                      type="number"
                      min={2}
                      max={100}
                      aria-label="RSI周期"
                      value={klineParams.rsi}
                      onChange={(e) =>
                        updateKlineParams({ rsi: Math.max(2, Math.min(100, Math.round(Number(e.target.value) || 14))) })
                      }
                      className="h-7 w-full rounded-lg px-1 text-center text-xs font-semibold outline-none"
                      style={{
                        backgroundColor: 'var(--surface-raised)',
                        color: 'var(--text)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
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
                      className="h-7 w-full rounded-lg px-1 text-center text-xs font-semibold outline-none"
                      style={{
                        backgroundColor: 'var(--surface-raised)',
                        color: 'var(--text)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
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
                          next[idx] = Math.max(1, Math.min(100, Math.round(Number(e.target.value) || DEFAULT_KLINE_PARAMS.kdj[idx])));
                          updateKlineParams({ kdj: next });
                        }}
                        className="h-7 w-full rounded-lg px-1 text-center text-xs font-semibold outline-none"
                        style={{
                          backgroundColor: 'var(--surface-raised)',
                          color: 'var(--text)',
                          boxShadow: 'inset 0 0 0 1px var(--border)',
                        }}
                      />
                    ))}
                  </div>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={resetKlineParams}
                  className="text-[11px] font-medium cursor-pointer hover:underline"
                  style={{ color: 'var(--text-muted)' }}
                >
                  恢复默认参数
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Footer Actions */}
        <div
          className="pt-3 flex items-center justify-between gap-3"
          style={{ borderTop: '1px solid var(--border)' }}
        >
          <Button variant="ghost" size="sm" onClick={resetKlineSettings}>
            <RotateCcw className="h-3.5 w-3.5" />
            恢复默认配置
          </Button>
          <Button variant="primary" size="sm" onClick={onClose}>
            完成并应用
          </Button>
        </div>
      </div>
    </Modal>
  );
};
