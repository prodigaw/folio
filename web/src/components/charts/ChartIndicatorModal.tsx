import React from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  EyeOff,
  Layers,
  RotateCcw,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import {
  KLINE_INDICATOR_PRESETS,
  usePreferences,
  type KlineChartSettings,
  type KlineIndicatorPreset,
  type KlineRange,
  type SubIndicator,
} from '../../context/PreferencesContext';
import { fmtPrice } from '../../utils/format';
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
    desc: '结合成交量的真实持仓成本锚点（分时按日重置）',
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
  { value: 'rsi', label: 'RSI (14)', shortLabel: 'RSI(14)', desc: '相对强弱指标，含 70 / 30 超买超卖线' },
  { value: 'kdj', label: 'KDJ (9, 3, 3)', shortLabel: 'KDJ', desc: '随机震荡 K / D / J 线，含 80 / 20 参考线' },
  { value: 'atr', label: 'ATR (14)', shortLabel: 'ATR(14)', desc: '平均真实波幅，衡量近期价格波动剧烈程度' },
];

export function countActiveKlineIndicators(settings: KlineChartSettings, subInd: SubIndicator): number {
  let count = 0;
  const keys = Object.keys(settings) as Array<keyof KlineChartSettings>;
  for (const k of keys) {
    if (settings[k]) count++;
  }
  if (subInd !== 'none') count++;
  return count;
}

export const ChartIndicatorModal: React.FC<{
  open: boolean;
  onClose: () => void;
  avgCost?: number | null;
  hifoNextCost?: number | null;
  analystTargetAvg?: number | null;
  executionsCount?: number;
  extendedHours?: boolean;
  onToggleExtendedHours?: () => void;
}> = ({
  open,
  onClose,
  avgCost,
  hifoNextCost,
  analystTargetAvg,
  executionsCount = 0,
  extendedHours = false,
  onToggleExtendedHours,
}) => {
  const {
    privacy,
    klineRange,
    setKlineRange,
    klineSettings,
    updateKlineSettings,
    resetKlineSettings,
    applyKlinePreset,
    subInd,
    setSubInd,
  } = usePreferences();

  const isIntraday = klineRange === '5m';
  const enabledCount = countActiveKlineIndicators(klineSettings, subInd);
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

  return (
    <Modal open={open} onClose={onClose} title="K 线图表指标与参考线管理" maxWidth="max-w-2xl">
      <div className="space-y-5">
        {/* K-Line Period / Timeframe */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              <Clock className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span>K 线周期</span>
            </div>
            <Badge tone="accent">已启用 {enabledCount} 项</Badge>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl<KlineRange>
              size="sm"
              value={klineRange}
              onChange={setKlineRange}
              options={[
                { value: 'day', label: '日' },
                { value: 'week', label: '周' },
                { value: 'month', label: '月' },
                { value: 'quarter', label: '季' },
                { value: 'year', label: '年' },
                { value: '5m', label: '5分' },
              ]}
            />
            {isIntraday && onToggleExtendedHours && (
              <div
                className="inline-flex items-center gap-2 rounded-full px-3 h-8 text-xs font-medium"
                style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                <span style={{ color: 'var(--text-secondary)' }}>盘前盘后</span>
                <Switch checked={extendedHours} onChange={() => onToggleExtendedHours()} label="盘前盘后" />
              </div>
            )}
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

        {/* Position Cost Basis & Reference Overlays */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              <Target className="h-3.5 w-3.5" style={{ color: 'var(--status-info)' }} />
              <span>持仓成本线与图面标注</span>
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
                  {avgCost && avgCost > 0 ? '当前持仓跨账户综合持仓均价' : '买入建仓后自动在主图显示'}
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
                  华尔街卖方分析师平均目标价水平线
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
                  在对应 K 线位置标记历史买入 (B) / 卖出 (S) 箭头
                </p>
              </div>
              <Switch
                checked={klineSettings.executions}
                onChange={(v) => updateKlineSettings({ executions: v })}
                label="历史买卖点标注"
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
                  在主图底部 22% 区域叠加涨跌配色成交量柱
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

        {/* Sub-Pane Technical Indicator */}
        <section className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
            <Activity className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            <span>副图技术指标</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {SUB_INDICATOR_OPTIONS.map((opt) => {
              const active = subInd === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setSubInd(opt.value)}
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
